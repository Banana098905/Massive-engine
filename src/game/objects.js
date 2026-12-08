/*
 * ゲームオブジェクト管理: キャラクター・NPC・アイテム・オブジェクト・エフェクト・トリガー・当たり判定・インタラクション対象。
 * ECS（World）の上に、既存の剛体物理（RigidBodyWorld）と Node（描画）を結び付ける層。
 *
 *   const hero = game.objects.character({ name: 'hero', tags: ['player'], position: [0, 2, 0], node: heroMesh, layer: 'player' });
 *   game.objects.trigger({ position: [5, 1, 0], halfExtents: [2, 2, 2], behavior: { onTriggerEnter(self, other) { ... } } });
 *   game.objects.npc({ name: 'merchant', position: [3, 1, 0], interact: { radius: 2, prompt: '話す', onInteract(self, actor) { ... } } });
 *   const target = game.objects.interact(hero);                    // E キーなどで、いちばん近い対象を起動
 *   const hit = game.objects.raycast([0, 1, 0], [0, 0, -1], 50);   // → { entity, distance, point, normal }
 *
 * 組み込みコンポーネント: Transform(x,y,z, qx,qy,qz,qw, sx,sy,sz) / GameObject(kind, flags) / Body(handle) / NodeRef(node) /
 *   Behavior(コールバック一式) / Interactable(radius, prompt, cooldown) / Lifetime(remaining)
 * 種別（kind）は自動でタグにもなる: 'object' 'character' 'npc' 'item' 'effect' 'trigger' → world.findByTag('npc')
 *
 * 位置の持ち主:
 *   - 剛体あり: 物理が持ち主。Transform は固定ステップごとに物理から書き戻される（読み取り用）。動かすときは setPosition/setVelocity 等。
 *     Node は RigidBodyWorld の補間つき同期で描画される（FixedUpdate の回数に関係なく滑らか）。
 *   - 剛体なし: Transform が持ち主。LateUpdate で Node へ反映される。
 */
import { MassiveEngineError } from '../util.js';

export const KIND = { object: 0, character: 1, npc: 2, item: 3, effect: 4, trigger: 5 };
export const KIND_NAMES = ['object', 'character', 'npc', 'item', 'effect', 'trigger'];
const FLAG_SENSOR = 1;
const BODY_STATIC = 0;
const COLLISION_EVENT_TYPES = Object.freeze({ collisionstart: 1, collisionstay: 3, collisionend: 2, triggerenter: 1, triggerstay: 3, triggerexit: 2 });

/** 組み込みコンポーネントを World に定義して返す。 */
export function defineBuiltins(world) {
  const C = {};
  C.Transform = world.defineComponent('Transform', { x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, sx: 1, sy: 1, sz: 1 });
  C.GameObject = world.defineComponent('GameObject', { kind: { type: 'u8', default: 0 }, flags: { type: 'u8', default: 0 } });
  C.Body = world.defineComponent('Body', { handle: { type: 'f64', default: 0 } });
  C.NodeRef = world.defineComponent('NodeRef', null, { object: true, create: () => ({ node: null }), reset: o => { o.node = null; } });
  C.Behavior = world.defineComponent('Behavior', null, { object: true, create: () => ({ onUpdate: null, onFixedUpdate: null, onCollisionBegin: null, onCollisionStay: null, onCollisionEnd: null, onTriggerEnter: null, onTriggerStay: null, onTriggerExit: null, onInteract: null, onDestroy: null, data: null }), reset: o => { for (const k in o) o[k] = null; } });
  C.Interactable = world.defineComponent('Interactable', null, { object: true, create: () => ({ radius: 2, prompt: '', cooldown: 0, onInteract: null, enabled: true, _t: 0 }), reset: o => { o.radius = 2; o.prompt = ''; o.cooldown = 0; o.onInteract = null; o.enabled = true; o._t = 0; } });
  C.Lifetime = world.defineComponent('Lifetime', { remaining: { type: 'f32', default: 0 } });
  return C;
}

export class GameObjects {
  constructor(game) {
    this.game = game; this.world = game.world; this.C = game.C; this._disposeGPU = false;
    this._q = new Float64Array(256); this._nq = 0; this._ev = { a: 0, b: 0, sensor: false, trigger: 0, other: 0 }; this._hits = [];
    this.qBody = this.world.query([this.C.Body, this.C.Transform]); this.qBehavior = this.world.query([this.C.Behavior]); this.qLife = this.world.query([this.C.Lifetime]);
    this.qSync = this.world.query({ all: [this.C.Transform, this.C.NodeRef], none: [this.C.Body] }); this.qInter = this.world.query([this.C.Interactable, this.C.Transform]);
    this._nodeHierarchyLinks = new Map(); this._nodeHierarchyFailures = new WeakMap(); this._nodeHierarchySystem = null;
    this.stats = { contacts: 0, dispatched: 0, interactions: 0 };
    this._unDestroy = this.world.onDestroy((h, i) => this._onDestroy(h, i));
  }

  /* ---------------- 破棄時の後始末（剛体・Node） ---------------- */
  _onDestroy(h, i) {
    const w = this.world, C = this.C;
    if (w.hasIndex(i, C.Behavior)) { const b = C.Behavior.store[i]; if (b && b.onDestroy) { try { b.onDestroy(h, this.game); } catch (e) { this.game._reportError(e, 'behavior-destroy'); } } }
    if (w.hasIndex(i, C.Body)) { const bh = C.Body.handle[i], rb = this.game.rigid; if (bh && rb && rb.isValid(bh)) rb.removeBody(bh); C.Body.handle[i] = 0; }
    if (w.hasIndex(i, C.NodeRef)) {
      const r = C.NodeRef.store[i], n = r && r.node;
      if (n) { this._nodeHierarchyLinks.delete(n); if (this._disposeGPU) n.traverse(x => { if (x.disposeResources) x.disposeResources(); }); n.removeFromParent(); r.node = null; }
    }
  }

  /* ---------------- 生成 ---------------- */
  /**
   * @param {object} o
   *  persistent(true: シーンを離れても残る)  kind('object'|'character'|'npc'|'item'|'effect'|'trigger')  name  tags[]  layer(名前|0〜31)  parent(ハンドル)  owner(シーン ID。省略=現在のシーン)  enabled
   *  position[x,y,z]  rotation[qx,qy,qz,qw]  scale(数|[x,y,z])
   *  node(Node)  addNode(既定 true: 親のない Node をシーングラフへ追加)  disposeNode(true で破棄時に GPU バッファも解放)
   *  body(RigidBodyWorld.addBody の定義)  collidesWith(レイヤー名の配列)  sensor(true: 当たり判定だけ)
   *  interact: { radius, prompt, cooldown, onInteract(self, actor) }  lifetime(秒)  behavior: { onUpdate, onFixedUpdate, onCollisionBegin/Stay/End, onTriggerEnter/Stay/Exit, onInteract, onDestroy, data }
   *  components: { 名前: 初期値 }（追加のコンポーネント）
   * @returns {number} エンティティのハンドル
   */
  create(o = {}) {
    const w = this.world, C = this.C, kindName = o.kind || 'object', kind = KIND[kindName];
    if (kind === undefined) throw new RangeError('kind は ' + KIND_NAMES.join('/') + ' のいずれか: ' + kindName);
    const comps = Object.assign({}, o.components); comps.Transform = Object.assign({}, comps.Transform); comps.GameObject = { kind, flags: 0 };
    const t = comps.Transform;
    if (o.position) { t.x = o.position[0]; t.y = o.position[1]; t.z = o.position[2]; }
    if (o.rotation) { t.qx = o.rotation[0]; t.qy = o.rotation[1]; t.qz = o.rotation[2]; t.qw = o.rotation[3]; }
    if (o.scale !== undefined) { if (typeof o.scale === 'number') { t.sx = t.sy = t.sz = o.scale; } else { t.sx = o.scale[0]; t.sy = o.scale[1]; t.sz = o.scale[2]; } }
    if (o.lifetime !== undefined || kind === KIND.effect) comps.Lifetime = { remaining: o.lifetime === undefined ? 1 : o.lifetime };
    if (o.interact) comps.Interactable = Object.assign({}, o.interact);
    if (o.behavior) comps.Behavior = Object.assign({}, o.behavior);
    if (o.node) comps.NodeRef = { node: o.node };
    const tags = (o.tags || []).slice(); if (tags.indexOf(kindName) < 0) tags.push(kindName);
    const h = w.create({ name: o.name, tags, layer: o.layer, parent: o.parent, owner: o.persistent ? 0 : o.owner, enabled: o.enabled, components: comps });
    const i = w.indexOf(h);
    if (o.node) { // 初期姿勢を Node へ（静的・キネマティック剛体は物理側から Node が書かれないため、ここで置く）
      const T = C.Transform, n = o.node; n.position[0] = T.x[i]; n.position[1] = T.y[i]; n.position[2] = T.z[i]; n.quaternion[0] = T.qx[i]; n.quaternion[1] = T.qy[i]; n.quaternion[2] = T.qz[i]; n.quaternion[3] = T.qw[i]; n.scale[0] = T.sx[i]; n.scale[1] = T.sy[i]; n.scale[2] = T.sz[i]; if (n.markDirty) n.markDirty();
      if (!n.parent && o.addNode !== false) this.game.sceneGraph.add(n);
    }
    if (o.body) this._makeBody(h, i, o, t);
    return h;
  }
  _makeBody(h, i, o, t) {
    const rb = this.game._needPhysics(), C = this.C, w = this.world, def = Object.assign({}, o.body);
    def.position = def.position || [C.Transform.x[i], C.Transform.y[i], C.Transform.z[i]]; def.orientation = def.orientation || [C.Transform.qx[i], C.Transform.qy[i], C.Transform.qz[i], C.Transform.qw[i]];
    def.userData = h; const li = w.layer[i]; if (def.group === undefined) def.group = (1 << li) >>> 0;
    if (def.mask === undefined && o.collidesWith) def.mask = w.layerMask(o.collidesWith);
    if (o.sensor !== undefined) def.sensor = !!o.sensor; if (def.sensor) C.GameObject.flags[i] |= FLAG_SENSOR;
    const nr = w.hasIndex(i, C.NodeRef) ? C.NodeRef.store[i].node : null; if (nr) def.node = nr;
    const bh = rb.addBody(def); w.add(h, 'Body', { handle: bh });
    return bh;
  }
  /** 既存エンティティへ後から剛体を付ける。 */
  attachBody(h, def, { collidesWith } = {}) { const i = this.world.indexOf(h); if (i < 0) throw new MassiveEngineError('無効なエンティティ', 'E_ENTITY'); if (this.world.hasIndex(i, this.C.Body)) throw new MassiveEngineError('既に剛体があります。', 'E_ENTITY'); return this._makeBody(h, i, { body: def, sensor: def.sensor, collidesWith }, null); }

  /** キャラクター: カプセル剛体（回転しない・スリープしない）。body で上書き。 */
  character(o = {}) { return this.create(Object.assign({ kind: 'character' }, o, { body: o.body === null ? null : Object.assign({ shape: 'capsule', radius: 0.4, halfLength: 0.5, mass: 70, lockRotation: true, allowSleep: false, friction: 0.2, linearDamping: 0.1 }, o.body) })); }
  /** NPC: キャラクターと同じ剛体。interact を渡すと話しかけられる対象になる。 */
  npc(o = {}) { return this.create(Object.assign({ kind: 'npc' }, o, { body: o.body === null ? null : Object.assign({ shape: 'capsule', radius: 0.4, halfLength: 0.5, mass: 70, lockRotation: true, allowSleep: false, friction: 0.2, linearDamping: 0.1 }, o.body) })); }
  /** アイテム: 触れると onTriggerEnter が呼ばれる静的なセンサー球（拾う用）。 */
  item(o = {}) { return this.create(Object.assign({ kind: 'item' }, o, { sensor: true, body: o.body === null ? null : Object.assign({ type: 'static', shape: 'sphere', radius: 0.5, sensor: true }, o.body) })); }
  /** トリガー領域: 入った/出たで onTriggerEnter / onTriggerExit（箱形。halfExtents 既定 [1,1,1]、球にするなら body:{shape:'sphere',radius}）。 */
  trigger(o = {}) { return this.create(Object.assign({ kind: 'trigger' }, o, { sensor: true, body: Object.assign({ type: 'static', shape: 'box', halfExtents: o.halfExtents || [1, 1, 1], sensor: true }, o.body) })); }
  /** エフェクト: 寿命（既定 1 秒）が尽きると自動で despawn（プール由来ならプールへ返却）。 */
  effect(o = {}) { return this.create(Object.assign({ kind: 'effect' }, o)); }
  /** 汎用オブジェクト。body を渡せば物理を持つ。 */
  prop(o = {}) { return this.create(Object.assign({ kind: 'object' }, o)); }

  /** 破棄（子も一緒に。システム実行中は保留されて終了時に適用）。 */
  destroy(h) { return this.world.destroy(h); }
  despawn(h) { return this.world.despawn(h); }

  /* ---------------- 取得・操作 ---------------- */
  body(h) { const i = this.world.indexOf(h); return i < 0 || !this.world.hasIndex(i, this.C.Body) ? 0 : this.C.Body.handle[i]; }
  getPosition(h, out = [0, 0, 0]) { const i = this.world.indexOf(h); if (i < 0) return null; const T = this.C.Transform; out[0] = T.x[i]; out[1] = T.y[i]; out[2] = T.z[i]; return out; }
  /** 位置を設定（剛体があれば物理へも反映して起こす。Node は次の描画で追従）。 */
  setPosition(h, x, y, z) {
    const i = this.world.indexOf(h); if (i < 0) return false; const T = this.C.Transform; T.x[i] = x; T.y[i] = y; T.z[i] = z;
    const bh = this.body(h); if (bh) { const rb = this.game.rigid; rb.setPosition(bh, x, y, z); rb.wakeUp(bh); const n = rb.getNode(bh) || this.getNode(h); if (n) { n.position[0] = x; n.position[1] = y; n.position[2] = z; if (n.markDirty) n.markDirty(); } }
    return true;
  }
  setVelocity(h, x, y, z) { const bh = this.body(h); return bh ? this.game.rigid.setLinearVelocity(bh, x, y, z) : false; }
  getVelocity(h, out = [0, 0, 0]) { const bh = this.body(h); return bh ? this.game.rigid.getLinearVelocity(bh, out) : null; }
  applyImpulse(h, x, y, z) { const bh = this.body(h); return bh ? this.game.rigid.applyImpulse(bh, x, y, z) : false; }
  getKind(h) { const i = this.world.indexOf(h); return i < 0 ? null : KIND_NAMES[this.C.GameObject.kind[i]]; }
  isTrigger(h) { const i = this.world.indexOf(h); return i >= 0 && (this.C.GameObject.flags[i] & FLAG_SENSOR) !== 0; }
  getNode(h) { const i = this.world.indexOf(h); if (i < 0 || !this.world.hasIndex(i, this.C.NodeRef)) return null; return this.C.NodeRef.store[i].node; }
  /**
   * Opt in to mirroring direct ECS parent links into the Node scene graph for non-rigid GameObjects.
   * Parent and child must both have Nodes; rigid-body entities are kept in world-space and are not linked.
   * Returns an idempotent disposer. Calling it again after disabling re-enables the bridge.
   */
  enableNodeHierarchySync() {
    if (this._nodeHierarchySystem) return this._nodeHierarchySystem.dispose;
    const remove = this.world.addSystem({ name: 'objects.node-hierarchy-sync', phase: 'late', order: 999, query: this.qSync, update: (dt, q) => this._syncNodeHierarchy(q) });
    let active = true;
    const dispose = () => { if (!active) return false; active = false; remove(); this._nodeHierarchySystem = null; this._clearNodeHierarchyLinks(); return true; };
    this._nodeHierarchySystem = { dispose };
    return dispose;
  }
  /** Explicitly stop the optional ECS-to-Node hierarchy bridge and detach its links. */
  disableNodeHierarchySync() { return this._nodeHierarchySystem ? this._nodeHierarchySystem.dispose() : false; }
  _syncNodeHierarchy(q) {
    const w = this.world, C = this.C, refs = C.NodeRef.store, linked = this._nodeHierarchyLinks;
    for (let k = 0; k < q.count; k++) {
      const i = q.dense[k], node = refs[i] && refs[i].node; if (!node) continue;
      const pi = w.parent[i];
      const parentNode = pi >= 0 && !w.hasIndex(pi, C.Body) && w.hasIndex(pi, C.NodeRef) && refs[pi] ? refs[pi].node : null;
      const previous = linked.get(node);
      if (!parentNode || parentNode === node) {
        if (previous) {
          if (node.parent === previous.parentNode) { node.removeFromParent(); this.game.sceneGraph.add(node); }
          linked.delete(node);
        }
        continue;
      }
      if (node.parent !== parentNode) {
        try { parentNode.add(node); linked.set(node, { parentNode, handle: w.handle(i) }); this._nodeHierarchyFailures.delete(node); }
        catch (e) { if (this._nodeHierarchyFailures.get(node) !== parentNode) this.game._reportError(e, 'node-hierarchy-sync'); this._nodeHierarchyFailures.set(node, parentNode); }
      } else linked.set(node, { parentNode, handle: w.handle(i) });
    }
    for (const [node, link] of linked) {
      const i = w.indexOf(link.handle);
      if (i >= 0 && w.hasIndex(i, C.Transform) && w.hasIndex(i, C.NodeRef) && !w.hasIndex(i, C.Body) && refs[i] && refs[i].node === node) continue;
      if (node.parent === link.parentNode) { node.removeFromParent(); this.game.sceneGraph.add(node); }
      linked.delete(node);
    }
  }
  _clearNodeHierarchyLinks() {
    for (const [node, link] of this._nodeHierarchyLinks) {
      if (node.parent === link.parentNode) { node.removeFromParent(); this.game.sceneGraph.add(node); }
    }
    this._nodeHierarchyLinks.clear();
  }
  getBehavior(h) { return this.world.get(h, this.C.Behavior); }
  /** 種別・タグ・レイヤー・名前での検索。 */
  find({ tag, kind, layer, name } = {}, out = []) {
    const w = this.world; out.length = 0;
    if (name !== undefined) { const h = w.findByName(name); if (h) out.push(h); return out; }
    const C = this.C; let src = tag !== undefined ? w.findByTag(tag, this._tmpFind || (this._tmpFind = [])) : layer !== undefined ? w.findByLayer(layer, this._tmpFind || (this._tmpFind = [])) : null;
    if (!src) { src = this._tmpFind || (this._tmpFind = []); src.length = 0; const q = w.query([C.GameObject]); for (let k = 0; k < q.count; k++) src.push(w.handle(q.dense[k])); }
    const lk = layer !== undefined ? w.layerIndex(layer) : -1, kk = kind !== undefined ? KIND[kind] : -1;
    for (let k = 0; k < src.length; k++) { const h = src[k], i = w.indexOf(h); if (i < 0) continue; if (lk >= 0 && w.layer[i] !== lk) continue; if (kk >= 0 && C.GameObject.kind[i] !== kk) continue; out.push(h); }
    return out;
  }

  /* ---------------- 当たり判定の問い合わせ ---------------- */
  /** レイを飛ばし、最も近い剛体の持ち主を返す。{ entity, distance, point, normal } | null。ignore に自分自身を渡すと貫通して次を探す。 */
  raycast(origin, dir, maxDistance = Infinity, { ignore = 0, tag } = {}) {
    const rb = this.game.rigid; if (!rb) return null; let ox = origin[0], oy = origin[1], oz = origin[2], travelled = 0;
    const l = Math.hypot(dir[0], dir[1], dir[2]) || 1, dx = dir[0] / l, dy = dir[1] / l, dz = dir[2] / l;
    for (let n = 0; n < 16; n++) {
      const hit = rb.raycast([ox, oy, oz], [dx, dy, dz], maxDistance - travelled); if (!hit) return null;
      const ud = rb.getUserData(hit.handle), e = typeof ud === 'number' && this.world.isAlive(ud) ? ud : 0;
      if (e && (e === ignore || (tag !== undefined && !this.world.hasTag(e, tag)))) { // 無視する物体を貫通: その AABB からレイが出る位置まで進めて撃ち直す
        const bi = rb.alloc.indexOf(hit.handle), A = rb.aabb, o = bi * 6; let tx = Infinity;
        const slab = (p, d, lo, hi) => { if (Math.abs(d) < 1e-12) return Infinity; const a = (lo - p) / d, b = (hi - p) / d; return a > b ? a : b; };
        tx = Math.min(slab(ox, dx, A[o], A[o + 3]), slab(oy, dy, A[o + 1], A[o + 4]), slab(oz, dz, A[o + 2], A[o + 5]));
        const step = Math.max(hit.distance, isFinite(tx) ? tx : hit.distance) + 1e-3; ox += dx * step; oy += dy * step; oz += dz * step; travelled += step; continue; }
      return { entity: e, body: hit.handle, distance: hit.distance + travelled, point: hit.point, normal: hit.normal };
    }
    return null;
  }
  /** AABB と重なる剛体の持ち主を out へ（タグ・レイヤーで絞り込み可）。ブロードフェーズ判定なので「AABB 同士の重なり」。 */
  overlapAABB(min, max, out = [], { tag, layerMask = 0xffffffff, includeInactive = false } = {}) {
    out.length = 0; const rb = this.game.rigid; if (!rb) return out; const w = this.world;
    rb.queryAABB(min[0], min[1], min[2], max[0], max[1], max[2], bh => {
      const ud = rb.getUserData(bh); if (typeof ud !== 'number') return; const i = w.indexOf(ud); if (i < 0 || (!includeInactive && !w.active[i])) return;
      if (!((1 << w.layer[i]) & layerMask)) return; if (tag !== undefined && !w.hasTag(ud, tag)) return; out.push(ud);
    }); return out;
  }
  /** 球と重なる剛体の持ち主（各剛体の AABB への最近点距離で判定する近似。厳密な形状判定ではない）。 */
  overlapSphere(center, radius, out = [], opts = {}) {
    const rb = this.game.rigid; out.length = 0; if (!rb) return out; const c = this._tmpOv || (this._tmpOv = []);
    this.overlapAABB([center[0] - radius, center[1] - radius, center[2] - radius], [center[0] + radius, center[1] + radius, center[2] + radius], c, opts);
    const A = rb.aabb;
    for (let k = 0; k < c.length; k++) {
      const bh = this.body(c[k]); const bi = bh ? rb.alloc.indexOf(bh) : -1; if (bi < 0) continue; const o = bi * 6; let d2 = 0;
      for (let a = 0; a < 3; a++) { const v = center[a], lo = A[o + a], hi = A[o + 3 + a], q = v < lo ? lo - v : v > hi ? v - hi : 0; d2 += q * q; }
      if (d2 <= radius * radius) out.push(c[k]);
    } return out;
  }

  /* ---------------- インタラクション ---------------- */
  /** 位置の近くにあるインタラクション対象のうち最も近いもの（無ければ 0）。UI の「E: 話す」表示に使う。 */
  nearestInteractable(x, y, z, maxDistance = Infinity, ignore = 0) {
    const w = this.world, C = this.C, q = this.qInter, T = C.Transform; let best = 0, bd = Infinity;
    for (let k = 0; k < q.count; k++) {
      const i = q.dense[k], it = C.Interactable.store[i]; if (!it.enabled || it._t > 0) continue;
      const dx = T.x[i] - x, dy = T.y[i] - y, dz = T.z[i] - z, d = Math.sqrt(dx * dx + dy * dy + dz * dz), lim = Math.min(it.radius, maxDistance);
      if (d <= lim && d < bd) { const h = w.handle(i); if (h !== ignore) { bd = d; best = h; } }
    } return best;
  }
  /** actor の位置から最も近い対象を起動する（onInteract を呼び、'interact' イベントを出す）。起動した対象を返す（無ければ 0）。 */
  interact(actor, { range = Infinity } = {}) {
    const i = this.world.indexOf(actor); if (i < 0) return 0; const T = this.C.Transform;
    const target = this.nearestInteractable(T.x[i], T.y[i], T.z[i], range, actor); if (!target) return 0;
    const ti = this.world.indexOf(target), it = this.C.Interactable.store[ti]; it._t = it.cooldown; this.stats.interactions++;
    try { if (it.onInteract) it.onInteract(target, actor, this.game); const b = this.world.hasIndex(ti, this.C.Behavior) ? this.C.Behavior.store[ti] : null; if (b && b.onInteract) b.onInteract(target, actor, this.game); } catch (e) { this.game._reportError(e, 'interact'); }
    this.game._emitEvent('interact', { target, actor }); return target;
  }

  /* ---------------- 物理との連携（Game から呼ばれる） ---------------- */
  /** 剛体の接触コールバック（RigidBodyWorld の Begin/Stay/End）。ステップ中は積むだけで、ステップ後に配信する。 */
  _onContact(type, a, b, sensor) {
    if (this._nq * 4 + 4 > this._q.length) { const q = new Float64Array(this._q.length * 2); q.set(this._q); this._q = q; }
    const k = this._nq++ * 4; this._q[k] = type; this._q[k + 1] = a; this._q[k + 2] = b; this._q[k + 3] = sensor ? 1 : 0; this.stats.contacts++;
  }
  /** 溜めた接触イベントを持ち主エンティティへ配信する（物理ステップの外で呼ぶので、ここで破棄・生成をしても安全）。 */
  dispatchContacts() {
    const n = this._nq; if (!n) return; this._nq = 0; const rb = this.game.rigid, w = this.world, C = this.C, ev = this._ev, q = this._q;
    for (let k = 0; k < n; k++) {
      const type = q[k * 4], ba = q[k * 4 + 1], bb = q[k * 4 + 2], sensor = q[k * 4 + 3] === 1;
      const ua = rb.getUserData(ba), ub = rb.getUserData(bb); const ea = typeof ua === 'number' ? ua : 0, eb = typeof ub === 'number' ? ub : 0;
      if (!ea && !eb) continue; const ia = ea ? w.indexOf(ea) : -1, ib = eb ? w.indexOf(eb) : -1;
      ev.a = ia >= 0 ? ea : 0; ev.b = ib >= 0 ? eb : 0; ev.sensor = sensor; this.stats.dispatched++;
      if (sensor) {
        const sa = ia >= 0 && (C.GameObject.flags[ia] & FLAG_SENSOR) !== 0, sb = ib >= 0 && (C.GameObject.flags[ib] & FLAG_SENSOR) !== 0;
        ev.trigger = sa ? ev.a : sb ? ev.b : 0; ev.other = sa ? ev.b : ev.a; if (sa && sb) ev.other = ev.b;
        const name = type === 1 ? 'onTriggerEnter' : type === 3 ? 'onTriggerStay' : 'onTriggerExit';
        this._call(ia, ev.a, ev.b, name); this._call(ib, ev.b, ev.a, name);
        this.game._emitEvent(type === 1 ? 'triggerEnter' : type === 3 ? 'triggerStay' : 'triggerExit', ev);
      } else {
        const name = type === 1 ? 'onCollisionBegin' : type === 3 ? 'onCollisionStay' : 'onCollisionEnd';
        this._call(ia, ev.a, ev.b, name); this._call(ib, ev.b, ev.a, name);
        this.game._emitEvent(type === 1 ? 'collisionBegin' : type === 3 ? 'collisionStay' : 'collisionEnd', ev);
      }
    }
  }
  /** CollisionWorld の step 終了後にイベントを配送する。userData に GameObject ハンドルを設定して使う。 */
  dispatchCollisionWorldEvents(collision = this.game.collision) {
    if (!collision || !collision.eventCount) return;
    const events = collision.events, w = this.world, ev = this._ev;
    for (let k = 0; k < collision.eventCount; k++) {
      const e = events[k], type = COLLISION_EVENT_TYPES[e.type]; if (!type) continue;
      const ua = e.userA, ub = e.userB, ea = typeof ua === 'number' ? ua : 0, eb = typeof ub === 'number' ? ub : 0;
      const ia = ea ? w.indexOf(ea) : -1, ib = eb ? w.indexOf(eb) : -1;
      ev.a = ia >= 0 ? ea : 0; ev.b = ib >= 0 ? eb : 0; ev.sensor = e.type.indexOf('trigger') === 0;
      ev.trigger = ev.sensor ? (e.triggerA ? ev.a : e.triggerB ? ev.b : 0) : 0;
      ev.other = ev.trigger === ev.a ? ev.b : ev.a; this.stats.dispatched++;
      const name = ev.sensor ? (type === 1 ? 'onTriggerEnter' : type === 3 ? 'onTriggerStay' : 'onTriggerExit') : (type === 1 ? 'onCollisionBegin' : type === 3 ? 'onCollisionStay' : 'onCollisionEnd');
      this._call(ia, ev.a, ev.b, name); this._call(ib, ev.b, ev.a, name);
      const eventName = ev.sensor ? (type === 1 ? 'triggerEnter' : type === 3 ? 'triggerStay' : 'triggerExit') : (type === 1 ? 'collisionBegin' : type === 3 ? 'collisionStay' : 'collisionEnd');
      this.game._emitEvent(eventName, ev);
    }
  }
  _call(i, self, other, name) {
    if (i < 0 || !this.world.hasIndex(i, this.C.Behavior)) return; const b = this.C.Behavior.store[i], fn = b && b[name];
    if (fn) { try { fn(self, other, this.game); } catch (e) { this.game._reportError(e, 'behavior-' + name); } }
  }
  /** 固定ステップ後: 動いている剛体の位置・姿勢を Transform へ書き戻す（静的・スリープ中はスキップ）。 */
  pullPhysics() {
    const rb = this.game.rigid; if (!rb) return; const q = this.qBody, B = this.C.Body.handle, T = this.C.Transform, pos = rb.pos, quat = rb.quat;
    const X = T.x, Y = T.y, Z = T.z, QX = T.qx, QY = T.qy, QZ = T.qz, QW = T.qw, bt = rb.btype, sl = rb.sleepState, al = rb.alloc;
    for (let k = 0; k < q.count; k++) {
      const i = q.dense[k], bi = al.indexOf(B[i]); if (bi < 0 || bt[bi] === BODY_STATIC || sl[bi] === 1) continue;
      const p = bi * 3, r = bi * 4; X[i] = pos[p]; Y[i] = pos[p + 1]; Z[i] = pos[p + 2]; QX[i] = quat[r]; QY[i] = quat[r + 1]; QZ[i] = quat[r + 2]; QW[i] = quat[r + 3];
    }
  }
  dispose() { this.disableNodeHierarchySync(); if (this._unDestroy) this._unDestroy(); this._unDestroy = null; this._nq = 0; }
}

/** 組み込みのシステム（Game が登録する）。 */
export function installSystems(game) {
  const w = game.world, C = game.C, go = game.objects;
  w.addSystem({ name: 'behavior.fixed', phase: 'fixed', order: -1000, query: [C.Behavior], update(dt, q) { const S = C.Behavior.store; for (let k = 0; k < q.count; k++) { const i = q.dense[k], b = S[i]; if (b.onFixedUpdate) { try { b.onFixedUpdate(w.handle(i), dt, game); } catch (e) { game._reportError(e, 'behavior-fixed'); } } } } });
  w.addSystem({ name: 'behavior.update', phase: 'update', order: -1000, query: [C.Behavior], update(dt, q) { const S = C.Behavior.store; for (let k = 0; k < q.count; k++) { const i = q.dense[k], b = S[i]; if (b.onUpdate) { try { b.onUpdate(w.handle(i), dt, game); } catch (e) { game._reportError(e, 'behavior-update'); } } } } });
  w.addSystem({ name: 'lifetime', phase: 'update', order: 1000, query: [C.Lifetime], update(dt, q) { const R = C.Lifetime.remaining; for (let k = 0; k < q.count; k++) { const i = q.dense[k]; R[i] -= dt; if (R[i] <= 0) w.despawn(w.handle(i)); } } });
  w.addSystem({ name: 'interact.cooldown', phase: 'update', order: 1001, query: [C.Interactable], update(dt, q) { const S = C.Interactable.store; for (let k = 0; k < q.count; k++) { const it = S[q.dense[k]]; if (it._t > 0) it._t -= dt; } } });
  w.addSystem({ name: 'transform.sync', phase: 'late', order: 1000, query: go.qSync, update(dt, q) {
    const T = C.Transform, S = C.NodeRef.store, X = T.x, Y = T.y, Z = T.z, QX = T.qx, QY = T.qy, QZ = T.qz, QW = T.qw, SX = T.sx, SY = T.sy, SZ = T.sz;
    for (let k = 0; k < q.count; k++) {
      const i = q.dense[k], n = S[i].node; if (!n) continue; const p = n.position, r = n.quaternion, s = n.scale; let ch = false;
      if (p[0] !== X[i] || p[1] !== Y[i] || p[2] !== Z[i]) { p[0] = X[i]; p[1] = Y[i]; p[2] = Z[i]; ch = true; }
      if (r[0] !== QX[i] || r[1] !== QY[i] || r[2] !== QZ[i] || r[3] !== QW[i]) { r[0] = QX[i]; r[1] = QY[i]; r[2] = QZ[i]; r[3] = QW[i]; ch = true; }
      if (s[0] !== SX[i] || s[1] !== SY[i] || s[2] !== SZ[i]) { s[0] = SX[i]; s[1] = SY[i]; s[2] = SZ[i]; ch = true; }
      if (ch && n.markDirty) n.markDirty();
    }
  } });
}
