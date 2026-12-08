/*
 * シーン管理とゲーム状態。
 *
 *   game.scenes.register('title', { onEnter(ctx) { ... }, onUpdate(ctx, dt) { ... }, onExit(ctx) { ... } });
 *   game.scenes.register('level', class extends GameScene { async onLoad(ctx) { this.map = await ctx.loadJSON(ctx.params.url); } onEnter(ctx) { ... } });
 *   await game.scenes.load('level', { url: 'maps/1.json', difficulty: 2 });      // 切り替え（読み込み → 入場）
 *
 * ライフサイクル（フックはすべて省略可。ctx はこのシーン専用のコンテキスト）:
 *   onLoad(ctx)        非同期可。アセットの読み込み・データ準備。ctx.params に渡されたデータ。
 *   onEnter(ctx)       読み込み完了後に 1 回。ここでオブジェクトを生成する。
 *   onFixedUpdate / onUpdate / onLateUpdate (ctx, dt)
 *   onExit(ctx)        シーンを離れる直前（まだオブジェクトは残っている）
 *   onUnload(ctx)      解放の後
 *
 * 解放の保証: ctx 経由で作ったもの（ctx.spawn / addNode / addBody / addCollider / loadTexture / loadOBJ / own / on / addSystem）と、
 *   シーン有効中に生成されたエンティティ（persistent を除く）は、シーンを離れるときにすべて解放される:
 *   エンティティ破棄 → 剛体削除 → Node をシーンから外して GPU バッファ解放 → 参照カウント解放 → リスナー解除。
 *
 * 切り替えは「旧シーンを完全に解放してから新シーンを読み込む」方式（メモリが少ない端末向け）。読み込み中はシーンなし（描画は継続）。
 * load() は必ずマイクロタスク境界の後で破壊的な操作を始めるので、Update の途中から呼んでも安全。
 */
import { Emitter, MassiveEngineError } from '../util.js';

/** クラスでシーンを書くための基底。フックは (ctx, ...) を受け取る。this.ctx にも入る。 */
export class GameScene { }

/** シーンをまたいで保持するゲーム状態（セーブデータ・スコア・所持品など）。値は JSON 化できるもの推奨。 */
export class GameState extends Emitter {
  constructor(initial = {}) { super(); this.data = Object.assign({}, initial); this._initial = JSON.parse(JSON.stringify(initial)); }
  get(key, fallback) { return key in this.data ? this.data[key] : fallback; }
  has(key) { return key in this.data; }
  set(key, value) { const old = this.data[key]; this.data[key] = value; if (old !== value) this.emit('change', { key, value, old }); return this; }
  patch(obj) { for (const k of Object.keys(obj)) this.set(k, obj[k]); return this; }
  delete(key) { if (!(key in this.data)) return false; const old = this.data[key]; delete this.data[key]; this.emit('change', { key, value: undefined, old }); return true; }
  /** JSON へ書き出せるコピー。 */
  snapshot() { return JSON.parse(JSON.stringify(this.data)); }
  restore(snap, { merge = false } = {}) { const o = typeof snap === 'string' ? JSON.parse(snap) : snap; if (!merge) for (const k of Object.keys(this.data)) delete this.data[k]; Object.assign(this.data, JSON.parse(JSON.stringify(o))); this.emit('restore', this.data); return this; }
  reset() { for (const k of Object.keys(this.data)) delete this.data[k]; Object.assign(this.data, JSON.parse(JSON.stringify(this._initial))); this.emit('restore', this.data); return this; }
}

let _sceneId = 0;

export class SceneContext {
  constructor(manager, name, params, from, { preload = false } = {}) {
    this.manager = manager; this.game = manager.game; this.name = name; this.id = ++_sceneId; this.params = params || {}; this.from = from || null;
    this.cancelled = false; this.progress = 0; this.preloading = !!preload; this.preloadData = undefined;
    this._cleanups = []; this._nodes = []; this._bodies = []; this._colliders = []; this._released = []; this._listeners = [];
  }
  get world() { return this.game.world; }
  get objects() { return this.game.objects; }
  get input() { return this.game.input; }
  get state() { return this.game.state; }
  get resources() { return this.game.resources; }
  get engine() { return this.game.engine; }
  /** 破棄済み・読み込み中に取り消されたシーンか（非同期処理の途中で確認する）。 */
  get alive() { return !this.cancelled; }
  _check() { if (this.cancelled) throw new MassiveEngineError('このシーン（' + this.name + '）は既に解放されています。', 'E_SCENE_GONE'); }
  _checkMutable() { this._check(); if (this.preloading) throw new MassiveEngineError('プリロード中はリソースの準備だけ行えます。ゲームオブジェクト等は onLoad / onEnter で作成してください。', 'E_SCENE_PRELOAD_MUTATION'); }

  /** GameObjects.create のショートカット（このシーンの所有になる）。 */
  spawn(def) { this._checkMutable(); return this.game.objects.create(Object.assign({}, def, def && def.persistent ? {} : { owner: this.id })); }
  /** 種別ヘルパー（既定の剛体つき）。GameObjects.character/npc/item/trigger/effect/prop のシーン所有版。 */
  character(def) { this._checkMutable(); return this.game.objects.character(Object.assign({}, def, def && def.persistent ? {} : { owner: this.id })); }
  npc(def) { this._checkMutable(); return this.game.objects.npc(Object.assign({}, def, def && def.persistent ? {} : { owner: this.id })); }
  item(def) { this._checkMutable(); return this.game.objects.item(Object.assign({}, def, def && def.persistent ? {} : { owner: this.id })); }
  trigger(def) { this._checkMutable(); return this.game.objects.trigger(Object.assign({}, def, def && def.persistent ? {} : { owner: this.id })); }
  effect(def) { this._checkMutable(); return this.game.objects.effect(Object.assign({}, def, def && def.persistent ? {} : { owner: this.id })); }
  prop(def) { this._checkMutable(); return this.game.objects.prop(Object.assign({}, def, def && def.persistent ? {} : { owner: this.id })); }
  /** ECS のエンティティをこのシーン所有にする（既に作ったものを後から登録）。 */
  adopt(h) { this._checkMutable(); const i = this.game.world.indexOf(h); if (i >= 0) this.game.world.owner[i] = this.id; return h; }
  /** Node をシーングラフへ追加し、離れるときに外して GPU リソースを解放する。 */
  addNode(node, { parent = null, dispose = true } = {}) { this._checkMutable(); (parent || this.game.sceneGraph).add(node); this._nodes.push({ node, dispose }); return node; }
  /** 剛体を追加し、離れるときに削除する。ハンドルを返す。 */
  addBody(def) { this._checkMutable(); const h = this.game._needPhysics().addBody(def); this._bodies.push(h); return h; }
  addCollider(def) { this._checkMutable(); const w = this.game.collision; if (!w) throw new MassiveEngineError('衝突ワールドが有効ではありません（new Game({ collision: true })）。', 'E_NO_COLLISION'); const h = w.add(def); this._colliders.push(h); return h; }
  /** 解放時に呼ぶ処理を登録する（関数、または dispose() を持つオブジェクト）。解放は登録の逆順。 */
  own(x) { this._checkMutable(); if (typeof x !== 'function' && !(x && typeof x.dispose === 'function')) throw new TypeError('own: 関数または dispose() を持つオブジェクトが必要です。'); this._cleanups.push(x); return x; }
  /** イベントエミッタ（Emitter 互換: on が解除関数を返す）へリスナーを登録し、解放時に外す。 */
  on(target, type, fn) { this._checkMutable(); const off = target.on(type, fn); this._cleanups.push(typeof off === 'function' ? off : () => target.off(type, fn)); return off; }
  /** このシーン専用の ECS システム（離れると自動で外れる）。 */
  addSystem(sys) { this._checkMutable(); return this.game.world.addSystem(Object.assign({}, sys, { owner: this.id })); }
  /** 読み込み進捗 0..1 を報告する（'progress' イベントが出る）。 */
  setProgress(p) { this.progress = Math.max(0, Math.min(1, p)); this.manager.emit('progress', { scene: this.name, progress: this.progress }); return this; }
  /** 参照カウント付きで読み込み、シーンを離れるときに参照を解放する。 */
  loadTexture(url, options) { this._check(); const t = this.game.resources.loadTexture(url, options); this._released.push(() => this.game.resources.releaseTexture(url)); return t; }
  async loadOBJ(url) { this._check(); const g = await this.game.resources.loadOBJ(url); if (this.cancelled) { this.game.resources.releaseOBJ(url); throw new MassiveEngineError('読み込み中にシーンが取り消されました: ' + url, 'E_SCENE_GONE'); } this._released.push(() => this.game.resources.releaseOBJ(url)); return g; }
  loadJSON(url) { this._check(); return this.game.resources.loadJSON(url); }
  loadText(url) { this._check(); return this.game.resources.loadText(url); }

  /** 登録されたものをすべて解放する（何度呼んでも安全。取り消し後に増えた分も次の呼び出しで解放される）。 */
  _cleanup() {
    const g = this.game, errs = [];
    const safe = (fn) => { try { fn(); } catch (e) { errs.push(e); g._reportError(e, 'scene-cleanup'); } };
    for (let k = this._cleanups.length - 1; k >= 0; k--) { const c = this._cleanups[k]; safe(() => typeof c === 'function' ? c() : c.dispose()); } this._cleanups.length = 0;
    const rb = g.rigid; for (let k = this._bodies.length - 1; k >= 0; k--) { const h = this._bodies[k]; if (rb && rb.isValid(h)) safe(() => rb.removeBody(h)); } this._bodies.length = 0;
    const cw = g.collision; for (let k = this._colliders.length - 1; k >= 0; k--) { const h = this._colliders[k]; if (cw && cw.isValid(h)) safe(() => cw.remove(h)); } this._colliders.length = 0;
    for (let k = this._nodes.length - 1; k >= 0; k--) { const { node, dispose } = this._nodes[k]; safe(() => { if (dispose) node.traverse(n => { if (n.disposeResources) n.disposeResources(); }); node.removeFromParent(); }); } this._nodes.length = 0;
    for (let k = this._released.length - 1; k >= 0; k--) safe(this._released[k]); this._released.length = 0;
    return errs;
  }
  getStats() { return { id: this.id, name: this.name, nodes: this._nodes.length, bodies: this._bodies.length, colliders: this._colliders.length, resources: this._released.length, cleanups: this._cleanups.length }; }
}

/** 読み込み中シーンを変更せずにデータ・参照管理リソースだけ準備する制限付きコンテキスト。 */
export class ScenePreloadContext {
  constructor(manager, name, params, from) {
    this.manager = manager; this.name = name; this.params = params || {}; this.from = from || null;
    this.cancelled = false; this.progress = 0; this._released = [];
  }
  get alive() { return !this.cancelled; }
  _check() { if (this.cancelled) throw new MassiveEngineError('このプリロード（' + this.name + '）は既に解放されています。', 'E_SCENE_GONE'); }
  setProgress(p) { this._check(); this.progress = Math.max(0, Math.min(1, p)); this.manager.emit('progress', { scene: this.name, progress: this.progress }); return this; }
  loadTexture(url, options) { this._check(); const r = this.manager.game.resources, t = r.loadTexture(url, options); this._released.push(() => r.releaseTexture(url)); return t; }
  async loadOBJ(url) { this._check(); const r = this.manager.game.resources, g = await r.loadOBJ(url); if (this.cancelled) { r.releaseOBJ(url); throw new MassiveEngineError('プリロード中にシーン準備が取り消されました: ' + url, 'E_SCENE_GONE'); } this._released.push(() => r.releaseOBJ(url)); return g; }
  loadJSON(url) { this._check(); return this.manager.game.resources.loadJSON(url); }
  loadText(url) { this._check(); return this.manager.game.resources.loadText(url); }
  _cleanup() { const errors = []; for (let k = this._released.length - 1; k >= 0; k--) { try { this._released[k](); } catch (e) { errors.push(e); this.manager.game._reportError(e, 'scene-preload-cleanup'); } } this._released.length = 0; return errors; }
  getStats() { return { name: this.name, resources: this._released.length, progress: this.progress, cancelled: this.cancelled }; }
}

export class SceneManager extends Emitter {
  constructor(game) {
    super(); this.game = game; this.defs = new Map(); this._current = null; this._loading = null; this._preloads = new Map(); this._token = 0; this.previousName = null; this.transitions = 0; this.resetInputOnChange = true;
    this._errorHandler = (e, s) => game._reportError(e, s);
  }
  /** シーンを登録（生成）。def: フックのオブジェクト / GameScene を継承したクラス / (ctx) => フック を返す関数。 */
  register(name, def) {
    if (typeof name !== 'string' || !name) throw new TypeError('シーン名が必要です。');
    if (!def || (typeof def !== 'object' && typeof def !== 'function')) throw new TypeError('シーン定義はオブジェクト・クラス・関数のいずれか。');
    if (this.defs.has(name)) throw new MassiveEngineError('同名のシーンが登録済みです: ' + name, 'E_SCENE_EXISTS'); this.defs.set(name, def); return this;
  }
  create(name, def) { return this.register(name, def); }
  has(name) { return this.defs.has(name); }
  /** 登録を外す（現在のシーンなら先に解放する）。 */
  unregister(name) { this.clearPreloads(name); if (this._current && this._current.name === name) this._teardown(this._current); return this.defs.delete(name); }
  get current() { return this._current ? this._current.name : null; }
  get currentContext() { return this._current ? this._current.ctx : null; }
  get loading() { return this._loading ? this._loading.name : null; }
  get isLoading() { return !!this._loading; }
  _paramsKey(params) {
    let key;
    try { key = JSON.stringify(params === undefined ? {} : params); } catch (_) { throw new TypeError('シーンのプリロード引数は JSON 化できる値にしてください。'); }
    if (typeof key !== 'string') throw new TypeError('シーンのプリロード引数は JSON 化できる値にしてください。');
    return key;
  }
  _preloadMap(name, create = false) {
    let map = this._preloads.get(name);
    if (!map && create) this._preloads.set(name, map = new Map());
    return map || null;
  }
  _forgetPreload(entry, cleanup = true) {
    const map = this._preloadMap(entry.name), key = entry.paramsKey;
    if (map && map.get(key) === entry) { map.delete(key); if (!map.size) this._preloads.delete(entry.name); }
    if (cleanup) { entry.ctx.cancelled = true; entry.ctx._cleanup(); }
  }
  /**
   * 現在のシーンを動かしたまま、次シーンの onPreload(ctx) を非同期実行する。
   * onPreload はデータとリソースの準備専用。結果は load() 時に ctx.preloadData として渡る。
   * params は JSON 化可能な値に限り、同じ内容の params を load() に渡すと準備結果が使われる。
   */
  preload(name, params = {}) {
    if (!this.defs.has(name)) return Promise.reject(new MassiveEngineError('未登録のシーン: ' + name, 'E_SCENE_MISSING'));
    const paramsKey = this._paramsKey(params), map = this._preloadMap(name, true), existing = map.get(paramsKey);
    if (existing) return existing.promise;
    const ctx = new ScenePreloadContext(this, name, params, this.current);
    const entry = { name, params, paramsKey, ctx, data: undefined, ready: false, promise: null };
    map.set(paramsKey, entry);
    entry.promise = Promise.resolve().then(async () => {
      try {
        if (ctx.cancelled) return false;
        const inst = this._instantiate(this.defs.get(name), ctx);
        if (!inst || typeof inst.onPreload !== 'function') throw new MassiveEngineError('プリロードにはシーンの onPreload(ctx) が必要です: ' + name, 'E_SCENE_PRELOAD_HOOK');
        entry.data = await inst.onPreload(ctx);
        if (ctx.cancelled) return false;
        entry.ready = true; this.emit('preloaded', { scene: name }); return true;
      } catch (e) {
        if (ctx.cancelled) { this._forgetPreload(entry); return false; }
        this._forgetPreload(entry);
        this.emit('preloadError', { scene: name, error: e });
        throw e;
      }
    });
    this.emit('preloading', { scene: name });
    return entry.promise;
  }
  /** 準備済み/処理中のプリロードを取り消し、保持したリソースを解放する。 */
  unpreload(name, params = {}) {
    const map = this._preloadMap(name), entry = map && map.get(this._paramsKey(params));
    if (!entry) return false;
    this._forgetPreload(entry); this.emit('preloadCancelled', { scene: name }); return true;
  }
  /** プリロードをすべて解放する。name を渡すとそのシーン分だけ解放する。 */
  clearPreloads(name = null) {
    const entries = name === null ? [...this._preloads.values()].flatMap(m => [...m.values()]) : [...(this._preloadMap(name)?.values() || [])];
    for (const entry of entries) this._forgetPreload(entry);
    return entries.length;
  }
  _instantiate(def, ctx) {
    if (typeof def === 'function') { if (def.prototype instanceof GameScene) { const o = new def(); o.ctx = ctx; return o; } return def(ctx) || {}; }
    return def;
  }
  /**
   * シーンを切り替える。旧シーンを解放 → 新シーンを読み込み（onLoad）→ 入場（onEnter）。
   * 読み込み中に別の load() が呼ばれたら、古い方は取り消されて false を返す。
   * @returns {Promise<boolean>} 入場できたら true
   */
  async load(name, params = {}) {
    if (!this.defs.has(name)) throw new MassiveEngineError('未登録のシーン: ' + name, 'E_SCENE_MISSING');
    const token = ++this._token;
    await Promise.resolve(); // フレーム処理の途中での破壊的操作を避ける
    if (token !== this._token) return false;
    let paramsKey = null; try { paramsKey = this._paramsKey(params); } catch (_) { /* load() は既存どおり任意の params を受け取る */ }
    let preload = paramsKey === null ? null : this._preloadMap(name)?.get(paramsKey) || null;
    if (preload) {
      const ready = await preload.promise;
      if (token !== this._token) return false;
      if (!ready || preload.ctx.cancelled || this._preloadMap(name)?.get(paramsKey) !== preload) preload = null;
    }
    if (token !== this._token) return false;
    const g = this.game, from = this._current ? this._current.name : null;
    if (this._loading) this._cancelLoading();
    if (this._current) this._teardown(this._current);
    const ctx = new SceneContext(this, name, params, from), entry = { name, ctx, inst: null }; this._loading = entry; g.world.defaultOwner = ctx.id;
    if (preload && preload.ready) {
      ctx.preloadData = preload.data; ctx._released.push(...preload.ctx._released); preload.ctx._released.length = 0;
      this._forgetPreload(preload, false); preload.ctx.cancelled = true;
    }
    this.emit('loading', { scene: name, from });
    try {
      entry.inst = this._instantiate(this.defs.get(name), ctx);
      if (entry.inst.onLoad) await entry.inst.onLoad(ctx, ctx.preloadData);
    } catch (e) {
      this._abort(entry); if (token === this._token || !ctx.cancelled) this._reportLoadError(e, name); throw e;
    }
    if (token !== this._token || ctx.cancelled) { this._abort(entry); return false; }
    this._loading = null; this._current = entry; this.transitions++; ctx.setProgress(1);
    if (this.resetInputOnChange && g.input) g.input.reset();
    try { if (entry.inst.onEnter) entry.inst.onEnter(ctx); } catch (e) { g._reportError(e, 'scene-enter'); }
    this.emit('enter', { scene: name, from }); g.emit('sceneChange', { scene: name, from });
    return true;
  }
  _reportLoadError(e, name) { this.emit('loadError', { scene: name, error: e }); }
  /** シーン所有のエンティティを破棄する。このとき Node の GPU バッファも解放する（通常の destroy では共有ジオメトリを守るため解放しない）。 */
  _destroyOwned(id) { const go = this.game.objects; const prev = go._disposeGPU; go._disposeGPU = true; try { return this.game.world.destroyOwnedBy(id); } finally { go._disposeGPU = prev; } }
  _cancelLoading() { const e = this._loading; if (!e) return; this._abort(e); }
  _abort(entry) {
    const ctx = entry.ctx; ctx.cancelled = true; const g = this.game;
    g.world.removeSystemsOwnedBy(ctx.id); this._destroyOwned(ctx.id); ctx._cleanup();
    if (this._loading === entry) { this._loading = null; g.world.defaultOwner = 0; }
  }
  /** 現在のシーンを解放して「シーンなし」にする。 */
  async unload() { ++this._token; await Promise.resolve(); if (this._loading) this._cancelLoading(); if (this._current) this._teardown(this._current); }
  _teardown(entry) {
    const g = this.game, ctx = entry.ctx, inst = entry.inst;
    if (this._current === entry) { this._current = null; this.previousName = entry.name; }
    try { if (inst.onExit) inst.onExit(ctx); } catch (e) { g._reportError(e, 'scene-exit'); }
    ctx.cancelled = true;
    g.world.removeSystemsOwnedBy(ctx.id); this._destroyOwned(ctx.id); ctx._cleanup();
    try { if (inst.onUnload) inst.onUnload(ctx); } catch (e) { g._reportError(e, 'scene-unload'); }
    ctx._cleanup(); g.world.defaultOwner = 0;
    this.emit('exit', { scene: entry.name });
  }
  /* フレームごとのフック（Game から呼ばれる。例外はシーン単位で捕捉して続行）。 */
  _fixed(dt) { const e = this._current; if (e && e.inst.onFixedUpdate) { try { e.inst.onFixedUpdate(e.ctx, dt); } catch (x) { this.game._reportError(x, 'scene-fixed'); } } }
  _update(dt) { const e = this._current; if (e && e.inst.onUpdate) { try { e.inst.onUpdate(e.ctx, dt); } catch (x) { this.game._reportError(x, 'scene-update'); } } }
  _late(dt) { const e = this._current; if (e && e.inst.onLateUpdate) { try { e.inst.onLateUpdate(e.ctx, dt); } catch (x) { this.game._reportError(x, 'scene-late'); } } }
  getStats() { let preloaded = 0, preloading = 0; for (const map of this._preloads.values()) for (const p of map.values()) p.ready ? preloaded++ : preloading++; return { current: this.current, loading: this.loading, preloading, preloaded, registered: this.defs.size, transitions: this.transitions, tracked: this._current ? this._current.ctx.getStats() : null }; }
  dispose() { ++this._token; this.clearPreloads(); if (this._loading) this._cancelLoading(); if (this._current) this._teardown(this._current); this.defs.clear(); this.clearListeners(); }
}
