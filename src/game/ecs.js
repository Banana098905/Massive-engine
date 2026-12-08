/*
 * Entity & Component System（ECS）。
 *
 *   const world = new World({ capacity: 4096 });
 *   const Position = world.defineComponent('Position', { x: 0, y: 0, z: 0 });          // 数値フィールド → 型付き配列（SoA）
 *   const Health   = world.defineComponent('Health',   { hp: { type: 'i32', default: 100 } });
 *   const Enemy    = world.defineComponent('Enemy');                                  // タグ（データなし）
 *   const Inv      = world.defineComponent('Inventory', { object: true, create: () => ({ items: [] }), reset: o => { o.items.length = 0; } });
 *
 *   const e = world.create({ name: 'goblin', tags: ['enemy'], components: { Position: { x: 1 }, Health: null, Enemy: null } });
 *   world.addSystem({ name: 'move', phase: 'update', query: [Position], update(dt, q, w) {
 *     const x = Position.x;                                        // ← 配列参照は update の中で取る（成長で差し替わるため）
 *     for (let k = 0; k < q.count; k++) { const i = q.dense[k]; x[i] += dt; }   // i = エンティティの index（ハンドルではない）
 *   } });
 *   world.runPhase('update', dt);
 *
 * 設計:
 *  - エンティティの公開 ID は「世代つきハンドル」（HandleAllocator）。削除済みハンドルは isAlive() が false。
 *    システム内ループでは index（dense 配列の値）を使い、必要なときだけ world.handle(index) でハンドルに戻す。
 *  - クエリは「疎集合（sparse set）」。コンポーネントの追加・削除・有効/無効で増分更新するので、毎フレームの走査は
 *    該当エンティティだけ。ループ中に配列・オブジェクトを確保しない。
 *  - 構造変更（destroy / removeComponent / setEnabled）はシステム実行中は保留され、システム終了時にまとめて適用される。
 *  - 無効（enabled=false）のエンティティはクエリから外れる。親が無効なら子も実効的に無効。
 */
import { HandleAllocator, HANDLE_INDEX_LIMIT } from '../handles.js';
import { MassiveEngineError, Pool } from '../util.js';
import { mat4 } from '../math.js';

const TYPES = { f64: Float64Array, f32: Float32Array, i32: Int32Array, u32: Uint32Array, i16: Int16Array, u16: Uint16Array, i8: Int8Array, u8: Uint8Array };
const TRS_FIELDS = ['x', 'y', 'z', 'qx', 'qy', 'qz', 'qw', 'sx', 'sy', 'sz'];
const OP_DESTROY = 1, OP_REMOVE = 2, OP_ENABLE = 3, OP_DISABLE = 4;
export const PHASES = ['fixed', 'update', 'late'];

/** 疎集合: O(1) の追加・削除・包含判定と、密配列での高速走査。 */
export class SparseSet {
  constructor(cap = 64) { this.dense = new Int32Array(cap); this.sparse = new Int32Array(cap).fill(-1); this.count = 0; }
  _grow(n) {
    if (n > this.sparse.length) { const c = Math.max(n, this.sparse.length * 2), s = new Int32Array(c).fill(-1); s.set(this.sparse); this.sparse = s; }
    if (this.count >= this.dense.length) { const d = new Int32Array(this.dense.length * 2); d.set(this.dense); this.dense = d; }
  }
  has(i) { return i < this.sparse.length && this.sparse[i] >= 0; }
  add(i) { this._grow(i + 1); if (this.sparse[i] >= 0) return false; this.sparse[i] = this.count; this.dense[this.count++] = i; return true; }
  remove(i) {
    if (i >= this.sparse.length) return false; const p = this.sparse[i]; if (p < 0) return false;
    const last = this.dense[--this.count]; this.dense[p] = last; this.sparse[last] = p; this.sparse[i] = -1; return true;
  }
  clear() { for (let k = 0; k < this.count; k++) this.sparse[this.dense[k]] = -1; this.count = 0; }
}

/** クエリ（結果は dense[0..count) の index 列）。World.query() で取得する。 */
export class Query extends SparseSet {
  constructor(world, all, none) { super(64); this.world = world; this.all = all; this.none = none; this.key = ''; }
}

export class ComponentType {
  constructor(world, id, name, schema, opts) {
    this.world = world; this.id = id; this.name = name; this.word = id >>> 5; this.bit = (1 << (id & 31)) >>> 0;
    this.queries = []; this.fields = []; this.defaults = []; this.data = {}; this.storage = 'tag'; this.store = null; this.pool = null; this.hooks = opts || {};
    if (opts && opts.object) {
      this.storage = 'object'; this.store = []; const create = opts.create || (() => ({}));
      this.pool = new Pool(create, opts.reset || null, opts.maxPool || 1 << 20); this.onRemove = opts.onRemove || null;
    } else if (schema && Object.keys(schema).length) {
      this.storage = 'soa';
      for (const k of Object.keys(schema)) {
        let d = schema[k], type = 'f64', def = 0;
        if (typeof d === 'number') def = d; else if (d && typeof d === 'object') { type = d.type || 'f64'; def = d.default === undefined ? 0 : d.default; } else throw new TypeError('コンポーネント ' + name + '.' + k + ': 数値か {type, default} が必要です（文字列や配列は object:true のコンポーネントを使う）。');
        if (!TYPES[type]) throw new RangeError('コンポーネント ' + name + '.' + k + ': 未知の型 ' + type + '（' + Object.keys(TYPES).join('/') + '）');
        if (k in this) throw new RangeError('コンポーネント ' + name + ': フィールド名 ' + k + ' は予約語です（別名にしてください）。');
        this.fields.push(k); this.defaults.push(def); this._types = this._types || []; this._types.push(type);
        this.data[k] = new TYPES[type](world.capacity); if (def !== 0) this.data[k].fill(def);
        Object.defineProperty(this, k, { get: () => this.data[k], enumerable: true });
      }
    }
  }
  _grow(cap) { for (let f = 0; f < this.fields.length; f++) { const k = this.fields[f], a = new TYPES[this._types[f]](cap); a.set(this.data[k]); this.data[k] = a; } }
  /** index i のフィールドを既定値へ戻す。 */
  reset(i) { for (let f = 0; f < this.fields.length; f++) this.data[this.fields[f]][i] = this.defaults[f]; }
  /** オブジェクト型コンポーネントの実体（無ければ undefined）。 */
  get(i) { return this.store ? this.store[i] : undefined; }
}

export class World {
  /**
   * @param {object} [o]  capacity(初期エンティティ数 1024)  maxComponents(最大コンポーネント種数 64)  onError(fn)
   */
  constructor(o = {}) {
    this.capacity = 0; this.maxComponents = Math.max(32, Math.ceil((o.maxComponents || 64) / 32) * 32); this.W = this.maxComponents >>> 5;
    this.alloc = new HandleAllocator(Math.max(16, o.capacity || 1024)); this.components = []; this.componentsByName = new Map(); this.queries = []; this._queryByKey = new Map();
    this.systems = { fixed: [], update: [], late: [] }; this.tags = new Map(); this.tagOf = []; this.layerNames = ['default']; this.layerSets = [];
    this.nameIndex = new Map(); this.prefabs = new Map(); this.pools = []; this.onError = o.onError || null;
    this.defaultOwner = 0; this.count = 0; this._iter = 0; this._ops = new Float64Array(256); this._nOps = 0; this._stack = new Int32Array(64);
    this._transformChain = []; this._transformLocal = mat4.create(); this._transformA = mat4.create(); this._transformB = mat4.create();
    this._transformPosition = new Float64Array(3); this._transformRotation = new Float64Array(4); this._transformScale = new Float64Array(3);
    this._destroyHooks = []; this._createHooks = []; this.stats = { created: 0, destroyed: 0, systemMs: 0 };
    this._grow(Math.max(16, o.capacity || 1024));
  }
  get entityCount() { return this.alloc.liveCount; }

  /* ---------------- 記憶域 ---------------- */
  _grow(n) {
    if (n <= this.capacity) return; const cap = Math.max(n, this.capacity * 2, 16), W = this.W;
    const g = (old, T, k = 1, fill) => { const a = new T(cap * k); if (fill !== undefined) a.fill(fill); if (old) a.set(old); return a; };
    this.masks = g(this.masks, Uint32Array, W);
    this.alive = g(this.alive, Uint8Array); this.selfOn = g(this.selfOn, Uint8Array); this.active = g(this.active, Uint8Array); this.dying = g(this.dying, Uint8Array);
    this.parent = g(this.parent, Int32Array, 1, -1); this.firstChild = g(this.firstChild, Int32Array, 1, -1); this.nextSib = g(this.nextSib, Int32Array, 1, -1); this.prevSib = g(this.prevSib, Int32Array, 1, -1);
    this.layer = g(this.layer, Uint8Array); this.poolFree = g(this.poolFree, Uint8Array); this.tagBits = g(this.tagBits, Uint32Array); this.owner = g(this.owner, Int32Array);
    if (!this.names) { this.names = []; this.poolOf = []; }
    this.capacity = cap; for (const c of this.components) if (c.storage === 'soa') c._grow(cap);
  }
  /** 想定する最大エンティティ数を先に確保する（実行中の再確保と、配列参照の差し替えを避ける）。 */
  reserve(n) { this._grow(n); return this; }

  /* ---------------- コンポーネント定義 ---------------- */
  defineComponent(name, schema, opts) {
    if (this.componentsByName.has(name)) throw new MassiveEngineError('コンポーネントは既に定義されています: ' + name, 'E_ECS');
    if (this.components.length >= this.maxComponents) throw new MassiveEngineError('コンポーネント種数の上限 ' + this.maxComponents + ' に達しました（new World({maxComponents}) で増やせます）。', 'E_ECS');
    if (schema && schema.object === true) { opts = schema; schema = null; } // defineComponent(name, { object:true, ... }) の省略記法
    const c = new ComponentType(this, this.components.length, name, schema, opts); this.components.push(c); this.componentsByName.set(name, c); return c;
  }
  component(nameOrType) {
    const c = typeof nameOrType === 'string' ? this.componentsByName.get(nameOrType) : nameOrType;
    if (!c || c.world !== this) throw new MassiveEngineError('未定義のコンポーネント: ' + (c && c.name || nameOrType), 'E_ECS');
    return c;
  }

  /* ---------------- エンティティ ---------------- */
  /**
   * @param {object} [d] name / tags[] / layer / parent(ハンドル) / enabled(既定 true) / owner / components: { 名前or型: 初期値 | null }
   * @returns {number} ハンドル
   */
  create(d = {}) {
    const h = this.alloc.alloc(), i = h % HANDLE_INDEX_LIMIT; this._grow(i + 1);
    if (i >= this.count) this.count = i + 1;
    this.alive[i] = 1; this.dying[i] = 0; this.selfOn[i] = d.enabled === false ? 0 : 1; this.active[i] = 0; this.parent[i] = -1; this.firstChild[i] = -1; this.nextSib[i] = -1; this.prevSib[i] = -1;
    this.layer[i] = 0; this.poolFree[i] = 0; (this.layerSets[0] || (this.layerSets[0] = new SparseSet(64))).add(i); this.tagBits[i] = 0; this.owner[i] = d.owner === undefined ? this.defaultOwner : d.owner; this.names[i] = undefined; this.poolOf[i] = null;
    this.masks.fill(0, i * this.W, i * this.W + this.W);
    this.stats.created++;
    if (d.name) this.setName(h, d.name);
    if (d.layer !== undefined) this.setLayer(h, d.layer);
    if (d.parent) this.setParent(h, d.parent);
    else this.active[i] = this.selfOn[i];
    if (d.components) for (const k of Object.keys(d.components)) this.add(h, k, d.components[k]);
    if (d.tags) for (const t of d.tags) this.addTag(h, t);
    for (const f of this._createHooks) f(h, i);
    this._refreshAll(i);
    return h;
  }
  isAlive(h) { const i = this.alloc.indexOf(h); return i >= 0 && !this.dying[i]; }
  /** ハンドル → index（無効なら -1）。 */
  indexOf(h) { const i = this.alloc.indexOf(h); return i >= 0 && !this.dying[i] ? i : -1; }
  /** index → ハンドル（生きていなければ 0）。 */
  handle(i) { return this.alloc.handleAt(i); }
  isActive(h) { const i = this.indexOf(h); return i >= 0 && this.active[i] === 1; }
  setName(h, name) {
    const i = this._need(h), old = this.names[i];
    if (old !== undefined) this._unname(i, old);
    this.names[i] = name; let a = this.nameIndex.get(name); if (!a) this.nameIndex.set(name, (a = [])); a.push(i); return this;
  }
  _unname(i, name) { const a = this.nameIndex.get(name); if (a) { const k = a.indexOf(i); if (k >= 0) a.splice(k, 1); if (!a.length) this.nameIndex.delete(name); } }
  getName(h) { const i = this.indexOf(h); return i < 0 ? undefined : this.names[i]; }
  _need(h) { const i = this.indexOf(h); if (i < 0) throw new MassiveEngineError('無効または削除済みのエンティティです: ' + h, 'E_ENTITY'); return i; }

  /* ---------------- コンポーネント操作 ---------------- */
  /** コンポーネントを追加（既にあれば値だけ上書き）。init は { フィールド: 値 }（object 型は reset 後に Object.assign）。 */
  add(h, comp, init) {
    const i = this._need(h), c = this.component(comp), m = this.masks, o = i * this.W + c.word;
    const had = (m[o] & c.bit) !== 0;
    if (c.storage === 'soa') { if (!had) c.reset(i); if (init) for (const k in init) { const a = c.data[k]; if (a === undefined) throw new RangeError(c.name + ' に未知のフィールド: ' + k); a[i] = init[k]; } }
    else if (c.storage === 'object') { if (!had) c.store[i] = c.pool.acquire(); if (init) Object.assign(c.store[i], init); }
    if (!had) { m[o] |= c.bit; for (let q = 0; q < c.queries.length; q++) this._eval(c.queries[q], i); if (c.hooks.onAdd) c.hooks.onAdd(h, i, c); }
    return this;
  }
  /** 構造変更（システム実行中は保留）。 */
  remove(h, comp) {
    const i = this.indexOf(h); if (i < 0) return this; const c = this.component(comp);
    if (this._iter > 0) { this._push(OP_REMOVE, h, c.id); return this; }
    this._removeNow(i, c); return this;
  }
  _removeNow(i, c) {
    const o = i * this.W + c.word; if (!(this.masks[o] & c.bit)) return;
    if (c.hooks.onRemove && c.storage !== 'object') c.hooks.onRemove(this.alloc.handleAt(i), i, c);
    this.masks[o] &= ~c.bit; for (let q = 0; q < c.queries.length; q++) this._eval(c.queries[q], i);
    if (c.storage === 'object') { const obj = c.store[i]; c.store[i] = undefined; if (c.onRemove) c.onRemove(obj, this.alloc.handleAt(i)); c.pool.release(obj); }
  }
  has(h, comp) { const i = this.indexOf(h); if (i < 0) return false; const c = this.component(comp); return (this.masks[i * this.W + c.word] & c.bit) !== 0; }
  hasIndex(i, c) { return (this.masks[i * this.W + c.word] & c.bit) !== 0; }
  /** object 型コンポーネントの実体 / SOA 型は { index } を返さず undefined（SoA は c.field[index] で直接アクセス）。 */
  get(h, comp) { const i = this.indexOf(h), c = this.component(comp); if (i < 0 || !this.hasIndex(i, c)) return undefined; return c.storage === 'object' ? c.store[i] : undefined; }

  /* ---------------- 破棄・有効/無効（システム中は保留） ---------------- */
  destroy(h) {
    const i = this.alloc.indexOf(h); if (i < 0 || this.dying[i]) return false;
    if (this._iter > 0) { this.dying[i] = 1; this._push(OP_DESTROY, h, 0); return true; }
    this._destroyNow(i); return true;
  }
  _destroyNow(i) {
    // 子を先に（再帰を避けるため明示スタック）
    if (this.firstChild[i] < 0) { this._free(i); return 1; } // 子なし（大半）: 配列を作らない
    const order = []; this._stackReset(); this._stackPush(i);
    while (this._sp > 0) { const x = this._stack[--this._sp]; order.push(x); for (let c = this.firstChild[x]; c >= 0; c = this.nextSib[c]) this._stackPush(c); }
    for (let k = order.length - 1; k >= 0; k--) this._free(order[k]);
    return order.length;
  }
  _free(i) {
    const h = this.alloc.handleAt(i); if (!h) return;
    for (const f of this._destroyHooks) { try { f(h, i); } catch (e) { this._err(e, 'destroy-hook'); } }
    // 親子リンクの解除
    const p = this.parent[i]; if (p >= 0) this._unlink(i);
    for (let c = this.firstChild[i]; c >= 0;) { const nx = this.nextSib[c]; this.parent[c] = -1; this.prevSib[c] = -1; this.nextSib[c] = -1; c = nx; }
    this.firstChild[i] = -1;
    // クエリ・タグ・レイヤー・名前から外す
    for (let q = 0; q < this.queries.length; q++) this.queries[q].remove(i);
    for (let b = 0; b < 32; b++) if (this.tagBits[i] & (1 << b)) this.tagSet(b).remove(i);
    this.layerSets[this.layer[i]] && this.layerSets[this.layer[i]].remove(i); this.tagBits[i] = 0;
    if (this.names[i] !== undefined) { this._unname(i, this.names[i]); this.names[i] = undefined; }
    for (const c of this.components) if (this.hasIndex(i, c)) { if (c.hooks.onRemove && c.storage !== 'object') c.hooks.onRemove(h, i, c); if (c.storage === 'object') { const obj = c.store[i]; c.store[i] = undefined; if (c.onRemove) c.onRemove(obj, h); c.pool.release(obj); } }
    this.masks.fill(0, i * this.W, i * this.W + this.W);
    this.alive[i] = 0; this.active[i] = 0; this.dying[i] = 0; this.poolOf[i] = null; this.alloc.free(h); this.stats.destroyed++;
  }
  /** 指定オーナー（シーン ID）のエンティティをすべて破棄する。 */
  destroyOwnedBy(owner) {
    let n = 0; const hs = []; for (let i = 0; i < this.count; i++) if (this.alive[i] && !this.dying[i] && this.owner[i] === owner && this.parent[i] < 0) hs.push(this.alloc.handleAt(i));
    for (const h of hs) if (this.destroy(h)) n++;
    this.flush();
    // 親がオーナー違いで残った子（persistent の親の下にいたシーン所有の子）
    const rest = []; for (let i = 0; i < this.count; i++) if (this.alive[i] && !this.dying[i] && this.owner[i] === owner) rest.push(this.alloc.handleAt(i));
    for (const h of rest) if (this.destroy(h)) n++;
    this.flush(); return n;
  }
  setEnabled(h, on) {
    const i = this.indexOf(h); if (i < 0) return this;
    if (this._iter > 0) { this._push(on ? OP_ENABLE : OP_DISABLE, h, 0); return this; }
    this._setEnabledNow(i, on); return this;
  }
  _setEnabledNow(i, on) {
    const v = on ? 1 : 0; if (this.selfOn[i] === v && this.active[i] === (v && (this.parent[i] < 0 || this.active[this.parent[i]]) ? 1 : 0)) return;
    this.selfOn[i] = v; this._propagate(i);
  }
  _propagate(root) {
    const st = this._stackReset(); this._stackPush(root);
    while (this._sp > 0) {
      const x = this._stack[--this._sp], p = this.parent[x], a = (this.selfOn[x] && (p < 0 || this.active[p])) ? 1 : 0;
      if (x !== root && this.active[x] === a) continue; // 変化なし → 子孫も変わらない
      this.active[x] = a; this._refreshAll(x);
      for (let c = this.firstChild[x]; c >= 0; c = this.nextSib[c]) this._stackPush(c);
    }
  }
  _stackReset() { this._sp = 0; return this._stack; }
  _stackPush(v) { if (this._sp >= this._stack.length) { const s = new Int32Array(this._stack.length * 2); s.set(this._stack); this._stack = s; } this._stack[this._sp++] = v; }

  /* ---------------- 親子関係 ---------------- */
  setParent(h, parent = 0) {
    const i = this._need(h); const p = parent ? this._need(parent) : -1;
    for (let a = p; a >= 0; a = this.parent[a]) if (a === i) throw new MassiveEngineError('循環する親子関係になります。', 'E_ENTITY');
    if (this.parent[i] === p) return this;
    if (this.parent[i] >= 0) this._unlink(i);
    if (p >= 0) { this.parent[i] = p; const f = this.firstChild[p]; this.nextSib[i] = f; this.prevSib[i] = -1; if (f >= 0) this.prevSib[f] = i; this.firstChild[p] = i; }
    this._propagate(i); return this;
  }
  _unlink(i) {
    const p = this.parent[i], pv = this.prevSib[i], nx = this.nextSib[i];
    if (pv >= 0) this.nextSib[pv] = nx; else if (p >= 0) this.firstChild[p] = nx; if (nx >= 0) this.prevSib[nx] = pv;
    this.parent[i] = -1; this.prevSib[i] = -1; this.nextSib[i] = -1;
  }
  getParent(h) { const i = this.indexOf(h); return i < 0 || this.parent[i] < 0 ? 0 : this.alloc.handleAt(this.parent[i]); }
  /** 直接の子のハンドルを out へ詰めて返す（out は length を 0 に戻して再利用される）。 */
  getChildren(h, out = []) { out.length = 0; const i = this.indexOf(h); if (i < 0) return out; for (let c = this.firstChild[i]; c >= 0; c = this.nextSib[c]) out.push(this.alloc.handleAt(c)); return out; }

  /**
   * 指定エンティティのローカル Transform と ECS の親階層を合成したワールド行列を out へ書く。
   * Transform は {x,y,z,qx,qy,qz,qw,sx,sy,sz} の SoA コンポーネント。親に同コンポーネントが
   * 無い場合、その親は単位変換として扱う。無効なエンティティまたは対象 Transform が無ければ null。
   * out は 16 要素以上の Float32Array / Float64Array 等を渡せる。既定では毎回 Float64Array を作る。
   */
  getWorldMatrix(h, transform = 'Transform', out = new Float64Array(16)) {
    const i = this.indexOf(h); if (i < 0) return null;
    const c = this.component(transform);
    if (c.storage !== 'soa') throw new TypeError('getWorldMatrix: TRS フィールドを持つ SoA コンポーネントが必要です。');
    for (let f = 0; f < TRS_FIELDS.length; f++) if (!c.data[TRS_FIELDS[f]]) throw new TypeError('getWorldMatrix: TRS フィールド x,y,z,qx,qy,qz,qw,sx,sy,sz を持つ SoA コンポーネントが必要です。');
    if (!out || out.length < 16) throw new RangeError('getWorldMatrix: out は 16 要素以上必要です。');
    if (!this.hasIndex(i, c)) return null;
    const chain = this._transformChain; chain.length = 0;
    for (let n = i; n >= 0; n = this.parent[n]) chain.push(n);
    let acc = this._transformA, next = this._transformB, first = true;
    for (let k = chain.length - 1; k >= 0; k--) {
      const n = chain[k]; if (!this.alive[n] || !this.hasIndex(n, c)) continue;
      const d = c.data, p = this._transformPosition, q = this._transformRotation, s = this._transformScale;
      p[0] = d.x[n]; p[1] = d.y[n]; p[2] = d.z[n]; q[0] = d.qx[n]; q[1] = d.qy[n]; q[2] = d.qz[n]; q[3] = d.qw[n]; s[0] = d.sx[n]; s[1] = d.sy[n]; s[2] = d.sz[n];
      mat4.compose(this._transformLocal, p, q, s);
      if (first) { mat4.copy(acc, this._transformLocal); first = false; }
      else { mat4.multiply(next, acc, this._transformLocal); const swap = acc; acc = next; next = swap; }
    }
    if (first) return null;
    for (let k = 0; k < 16; k++) out[k] = acc[k];
    return out;
  }

  /* ---------------- タグ・レイヤー・検索 ---------------- */
  tagSet(bit) { let s = this._tagSets && this._tagSets[bit]; if (!s) { this._tagSets = this._tagSets || []; s = this._tagSets[bit] = new SparseSet(64); } return s; }
  _tagBit(tag, create) {
    let b = this.tags.get(tag); if (b === undefined) { if (!create) return -1; if (this.tags.size >= 32) throw new MassiveEngineError('タグは 32 種まで（' + tag + '）。', 'E_ECS'); b = this.tags.size; this.tags.set(tag, b); }
    return b;
  }
  addTag(h, tag) { const i = this._need(h), b = this._tagBit(tag, true); this.tagBits[i] |= (1 << b) >>> 0; this.tagSet(b).add(i); return this; }
  removeTag(h, tag) { const i = this.indexOf(h); if (i < 0) return this; const b = this._tagBit(tag, false); if (b < 0) return this; this.tagBits[i] &= ~(1 << b); this.tagSet(b).remove(i); return this; }
  hasTag(h, tag) { const i = this.indexOf(h); if (i < 0) return false; const b = this._tagBit(tag, false); return b >= 0 && (this.tagBits[i] & (1 << b)) !== 0; }
  /** レイヤーは 0〜31。名前を渡すと defineLayers 済みの番号に変換する。 */
  defineLayers(names) { this.layerNames = names.slice(); if (names.length > 32) throw new RangeError('レイヤーは 32 個まで。'); return this; }
  layerIndex(l) { if (typeof l === 'number') { if (!(l >= 0 && l < 32)) throw new RangeError('レイヤー番号は 0〜31。'); return l | 0; } const k = this.layerNames.indexOf(l); if (k < 0) throw new RangeError('未定義のレイヤー: ' + l); return k; }
  /** レイヤー名の列 → ビットマスク。 */
  layerMask(...ls) { let m = 0; for (const l of ls.flat()) m |= (1 << this.layerIndex(l)); return m >>> 0; }
  setLayer(h, l) {
    const i = this._need(h), n = this.layerIndex(l), old = this.layer[i];
    if (this.layerSets[old]) this.layerSets[old].remove(i); this.layer[i] = n; (this.layerSets[n] || (this.layerSets[n] = new SparseSet(64))).add(i); return this;
  }
  getLayer(h) { const i = this.indexOf(h); return i < 0 ? -1 : this.layer[i]; }
  /** タグで検索（有効なものだけ。includeInactive で無効も）。out に追記せず上書きして返す。 */
  findByTag(tag, out = [], includeInactive = false) {
    out.length = 0; const b = this._tagBit(tag, false); if (b < 0) return out; const s = this.tagSet(b);
    for (let k = 0; k < s.count; k++) { const i = s.dense[k]; if (includeInactive || this.active[i]) out.push(this.alloc.handleAt(i)); } return out;
  }
  findByLayer(l, out = [], includeInactive = false) {
    out.length = 0; const s = this.layerSets[this.layerIndex(l)]; if (!s) return out;
    for (let k = 0; k < s.count; k++) { const i = s.dense[k]; if (includeInactive || this.active[i]) out.push(this.alloc.handleAt(i)); } return out;
  }
  /** 名前で最初の 1 件（無ければ 0）。 */
  findByName(name) { const a = this.nameIndex.get(name); return a && a.length ? this.alloc.handleAt(a[0]) : 0; }
  findAllByName(name, out = []) { out.length = 0; const a = this.nameIndex.get(name); if (a) for (const i of a) out.push(this.alloc.handleAt(i)); return out; }

  /* ---------------- クエリ ---------------- */
  /** query([A, B]) または query({ all: [A, B], none: [C] })。同じ条件は同じ Query を返す（キャッシュ）。 */
  query(spec) {
    const all = (Array.isArray(spec) ? spec : spec.all || []).map(c => this.component(c)), none = (Array.isArray(spec) ? [] : spec.none || []).map(c => this.component(c));
    const key = all.map(c => c.id).sort((a, b) => a - b).join(',') + '|' + none.map(c => c.id).sort((a, b) => a - b).join(',');
    let q = this._queryByKey.get(key); if (q) return q;
    q = new Query(this, all, none); q.key = key; this._queryByKey.set(key, q); this.queries.push(q);
    for (const c of all) c.queries.push(q); for (const c of none) c.queries.push(q);
    for (let i = 0; i < this.count; i++) if (this.alive[i]) this._eval(q, i);
    return q;
  }
  _match(q, i) {
    if (!this.alive[i] || !this.active[i]) return false; const m = this.masks, o = i * this.W;
    for (let k = 0; k < q.all.length; k++) { const c = q.all[k]; if (!(m[o + c.word] & c.bit)) return false; }
    for (let k = 0; k < q.none.length; k++) { const c = q.none[k]; if (m[o + c.word] & c.bit) return false; }
    return true;
  }
  _eval(q, i) { if (this._match(q, i)) q.add(i); else q.remove(i); }
  _refreshAll(i) { for (let q = 0; q < this.queries.length; q++) this._eval(this.queries[q], i); }

  /* ---------------- システム ---------------- */
  /**
   * @param {object} s  { name, phase: 'fixed'|'update'|'late'(既定 update), order(小さいほど先, 既定 0), query: [型…] | {all,none}, update(dt, query, world), init(world), enabled, owner }
   * @returns {() => void} 解除関数
   */
  addSystem(s) {
    if (!s || typeof s.update !== 'function') throw new TypeError('addSystem: update 関数が必要です。');
    const phase = s.phase || 'update'; if (!this.systems[phase]) throw new RangeError('phase は ' + PHASES.join('/') + ' のいずれか。');
    const sys = { name: s.name || 'system', phase, order: s.order || 0, query: s.query ? this.query(s.query) : null, update: s.update, enabled: s.enabled !== false, ms: 0, calls: 0, owner: s.owner || 0, seq: this._seq = (this._seq || 0) + 1 };
    if (typeof s.init === 'function') s.init(this);
    const list = this.systems[phase]; list.push(sys); list.sort((a, b) => a.order - b.order || a.seq - b.seq);
    return () => { const k = list.indexOf(sys); if (k >= 0) list.splice(k, 1); };
  }
  removeSystemsOwnedBy(owner) { for (const p of PHASES) { const l = this.systems[p]; for (let k = l.length - 1; k >= 0; k--) if (l[k].owner === owner) l.splice(k, 1); } }
  /** 1 フェーズ分のシステムを順に実行。例外はシステム単位で捕捉して onError へ（他のシステムは動き続ける）。 */
  runPhase(phase, dt) {
    const list = this.systems[phase], emptyQ = this._emptyQ || (this._emptyQ = new Query(this, [], []));
    for (let s = 0; s < list.length; s++) {
      const sys = list[s]; if (!sys.enabled) continue;
      this._iter++;
      try { sys.update(dt, sys.query || emptyQ, this); } catch (e) { this._err(e, sys.name); }
      this._iter--;
      if (this._iter === 0 && this._nOps) this.flush();
    }
  }
  _err(e, src) { if (this.onError) this.onError(e, src); else if (typeof console !== 'undefined') console.error('ECS error [' + src + ']:', e); }

  /* ---------------- 保留中の構造変更 ---------------- */
  _push(op, h, arg) { if (this._nOps * 3 + 3 > this._ops.length) { const a = new Float64Array(this._ops.length * 2); a.set(this._ops); this._ops = a; } const k = this._nOps++ * 3; this._ops[k] = op; this._ops[k + 1] = h; this._ops[k + 2] = arg; }
  /** 保留中の操作を適用する（システム外から呼ぶ。システム終了時は自動）。 */
  flush() {
    if (this._iter > 0) return; let guard = 0;
    while (this._nOps && guard++ < 1000) {
      const n = this._nOps, ops = this._ops; this._nOps = 0; // 適用中に増えた分は次の周回で
      for (let k = 0; k < n; k++) {
        const op = ops[k * 3], h = ops[k * 3 + 1], arg = ops[k * 3 + 2], i = this.alloc.indexOf(h); if (i < 0) continue;
        if (op === OP_DESTROY) { this._destroyNow(i); } else if (op === OP_REMOVE) this._removeNow(i, this.components[arg]);
        else if (op === OP_ENABLE) this._setEnabledNow(i, true); else if (op === OP_DISABLE) this._setEnabledNow(i, false);
      }
    }
  }
  onDestroy(fn) { this._destroyHooks.push(fn); return () => { const k = this._destroyHooks.indexOf(fn); if (k >= 0) this._destroyHooks.splice(k, 1); }; }
  onCreate(fn) { this._createHooks.push(fn); return () => { const k = this._createHooks.indexOf(fn); if (k >= 0) this._createHooks.splice(k, 1); }; }

  /* ---------------- プレハブ・オブジェクトプール ---------------- */
  /**
   * プレハブ（エンティティの雛形）を登録する。
   *  { components: { 名前: 初期値|null }, tags: [], layer, name, onSpawn(h, world, overrides), onDespawn(h, world) }
   */
  definePrefab(name, def) { this.prefabs.set(name, Object.assign({ components: {}, tags: [] }, def)); return this; }
  _prefab(p) { const d = typeof p === 'string' ? this.prefabs.get(p) : p; if (!d) throw new MassiveEngineError('未登録のプレハブ: ' + p, 'E_ECS'); return d; }
  /** プレハブから生成。overrides は { components: {...}, name, layer, parent, owner } で上書き。 */
  spawn(prefab, overrides) {
    const d = this._prefab(prefab), comps = Object.assign({}, d.components);
    if (overrides && overrides.components) for (const k of Object.keys(overrides.components)) comps[k] = Object.assign({}, comps[k], overrides.components[k]);
    const h = this.create({ enabled: overrides && overrides.enabled, name: overrides && overrides.name || d.name, tags: d.tags, layer: overrides && overrides.layer !== undefined ? overrides.layer : d.layer, parent: overrides && overrides.parent, owner: overrides && overrides.owner, components: comps });
    if (d.onSpawn) d.onSpawn(h, this, overrides); return h;
  }
  /** spawn で作ったエンティティを返却。プール由来ならプールへ戻し（無効化して再利用）、そうでなければ destroy する。 */
  despawn(h) {
    const i = this.indexOf(h); if (i < 0) return false; const p = this.poolOf[i];
    if (p) return p.release(h); return this.destroy(h);
  }
  /**
   * プレハブ専用のプール。prewarm 数ぶんを無効状態で事前生成し、acquire で有効化して使い回す（生成・破棄のコストと GC を避ける）。
   *  pool.acquire(overrides) / pool.release(h) / pool.available / pool.inUse
   */
  createPool(prefab, { initial = 0, max = Infinity, owner = 0 } = {}) {
    const d = this._prefab(prefab), self = this;
    const pool = {
      prefab: d, free: [], inUse: 0, created: 0, reused: 0, max, owner,
      get available() { return this.free.length; },
      _make() { const h = self.spawn(d, { owner: this.owner, enabled: false }), i = self.indexOf(h); self.poolOf[i] = this; self.poolFree[i] = 1; this.created++; return h; },
      prewarm(n) { for (let k = 0; k < n; k++) this.free.push(this._make()); return this; },
      acquire(overrides) {
        let h = 0;
        while (this.free.length) { const c = this.free.pop(); if (self.alloc.isValid(c)) { h = c; break; } } // 外部で destroy された個体は捨てる
        if (h) self.poolFree[self.indexOf(h)] = 0;
        if (!h) { if (this.inUse + this.free.length >= this.max) return 0; h = this._make(); self.poolFree[self.indexOf(h)] = 0; } else this.reused++;
        const i = self.indexOf(h);
        for (const k of Object.keys(d.components)) { const c = self.component(k); if (c.storage === 'soa') { c.reset(i); const init = d.components[k]; if (init) for (const f in init) c.data[f][i] = init[f]; } else if (c.storage === 'object') { const o = c.store[i]; if (c.pool._reset) c.pool._reset(o); const init = d.components[k]; if (init) Object.assign(o, init); } }
        if (overrides && overrides.components) for (const k of Object.keys(overrides.components)) self.add(h, k, overrides.components[k]);
        if (overrides && overrides.owner !== undefined) self.owner[i] = overrides.owner; else self.owner[i] = self.defaultOwner;
        self.setEnabled(h, true); this.inUse++;
        if (d.onSpawn) d.onSpawn(h, self, overrides); return h;
      },
      release(h) {
        const i = self.indexOf(h); if (i < 0 || self.poolOf[i] !== this) return false;
        if (self.poolFree[i]) return false; // 二重返却
        if (d.onDespawn) d.onDespawn(h, self);
        self.poolFree[i] = 1; self.setParent(h, 0); self.setEnabled(h, false); this.free.push(h); this.inUse = Math.max(0, this.inUse - 1); return true;
      },
      clear() { for (const h of this.free) self.destroy(h); self.flush(); this.free.length = 0; }
    };
    this.pools.push(pool); if (initial) pool.prewarm(initial); return pool;
  }

  /* ---------------- 統計・破棄 ---------------- */
  /** ECS が確保している型付き配列のおおよそのバイト数。 */
  memoryBytes() {
    let b = this.masks.byteLength + this.alive.byteLength * 4 + this.parent.byteLength * 4 + this.layer.byteLength + this.tagBits.byteLength + this.owner.byteLength;
    for (const c of this.components) if (c.storage === 'soa') for (const k of c.fields) b += c.data[k].byteLength;
    for (const q of this.queries) b += q.dense.byteLength + q.sparse.byteLength; return b;
  }
  getStats() { return { entities: this.entityCount, capacity: this.capacity, components: this.components.length, queries: this.queries.length, systems: this.systems.fixed.length + this.systems.update.length + this.systems.late.length, pools: this.pools.length, pooledFree: this.pools.reduce((a, p) => a + p.free.length, 0), memoryBytes: this.memoryBytes(), created: this.stats.created, destroyed: this.stats.destroyed }; }
  /** すべてのエンティティを破棄（ハンドルは無効になる）。定義・システム・プレハブは残す。 */
  clear() {
    this._iter = 0; this._nOps = 0; const hs = []; for (let i = 0; i < this.count; i++) if (this.alive[i] && this.parent[i] < 0) hs.push(this.alloc.handleAt(i));
    for (const h of hs) { const i = this.alloc.indexOf(h); if (i >= 0) this._destroyNow(i); }
    for (const p of this.pools) { p.free.length = 0; p.inUse = 0; }
  }
}
