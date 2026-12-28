/*
 * チャンクごとの Entity 管理（ECS・物理との統合）。
 *
 *   world.entities.track(handle, { freezeUntilGround: true, dormantLogic(h, dt, game) { ... } })
 *   world.entities.registerSpawner((chunk, rng) => [handle, ...])   // チャンクが「初めて」有効になったときに 1 回だけ呼ばれる
 *
 * 状態（エンティティごと）
 *   active  : チャンクが読み込み済みで、地形の物理も登録済み → 通常どおり物理・ロジックが動く（遠いほど Behavior.onUpdate を間引く）
 *   frozen  : チャンクは読み込み済みだが物理半径の外 / 地面がまだ無い → 剛体だけを外して状態を保持。見た目は残り、ロジックは低頻度で動く
 *   dormant : チャンクが解放されている → 剛体を外し Node を隠して状態を保持。dormantLogic だけが低頻度で動く（NPC の予定表など）
 * どの状態でもエンティティ自体は破棄しない。active に戻るとき、位置・姿勢・速度・剛体の定義を復元する（動的物体や NPC は消えない）。
 * 剛体を外すのは「地面の無い所へ落ちる」のを防ぐため。物理半径 < 読み込み半径なので、active なエンティティの足元には必ず地形がある。
 */
import { now } from '../util.js';
import { mulberry32, hashInts } from './noise.js';

const TYPES = ['static', 'dynamic', 'kinematic'], SHAPES = ['sphere', 'obb', 'obb', 'capsule'];
/** 剛体の定義を現在の状態から読み取る（再登録用）。 */
export function captureBodyDef(rb, bh) {
  const i = rb._idx(bh); if (i < 0) return null; const par = rb.par, q = i * 4, t = rb.type[i];
  const def = { type: TYPES[rb.btype[i]], shape: SHAPES[t], restitution: rb.rest[i], staticFriction: rb.fs[i], dynamicFriction: rb.fk[i], linearDamping: rb.ld[i], angularDamping: rb.ad[i], gravityScale: rb.gs[i], group: rb.group[i], mask: rb.mask[i], sensor: (rb.extra[i] & 1) !== 0, lockRotation: rb.lockRot[i] === 1, allowSleep: rb.allowSleep[i] === 1 };
  if (t === 0) def.radius = par[q]; else if (t === 1 || t === 2) def.halfExtents = [par[q], par[q + 1], par[q + 2]]; else if (t === 3) { def.radius = par[q]; def.halfLength = par[q + 1]; } else return null; // 平面・高さ場は対象外
  if (rb.btype[i] === 1) def.mass = rb.mass[i]; if (rb.ccdMode[i] === 1) def.ccd = true; else if (rb.ccdMode[i] === 2) def.ccd = false;
  return def;
}

export class ChunkEntityManager {
  constructor(sw) {
    this.sw = sw; this.recs = new Map(); this.byChunk = new Map(); this.spawners = []; this.visited = new Set(); this.stats = { tracked: 0, active: 0, frozen: 0, dormant: 0, moved: 0, thawed: 0, frozenCount: 0, spawned: 0, logicCalls: 0 };
    this.nearInterval = 0; this.midInterval = 0.05; this.farInterval = 0.25; this.dormantInterval = 1.0;
  }
  get game() { return this.sw.game; }
  /**
   * @param {number} h ECS ハンドル
   * @param {{freezeUntilGround:(boolean|undefined), dormantLogic:(Function|undefined), logicInterval:(number|undefined), throttle:(boolean|undefined)}} [o]
   */
  track(h, o = {}) {
    if (this.recs.has(h)) return h; const w = this.sw.ecs; if (!w || w.indexOf(h) < 0) throw new RangeError('track: 無効なエンティティです。');
    const rec = { h, cx: NaN, cz: NaN, key: -1, state: 'active', def: null, snap: null, opts: o, acc: 0, logicAcc: 0, interval: 0, orig: null, wrapped: null };
    this.recs.set(h, rec);
    const g = this.game; if (g && o.throttle !== false) { const b = w.get(h, g.C.Behavior); if (b && b.onUpdate) { const f = b.onUpdate; rec.orig = f; rec.wrapped = (self, dt, gm) => { rec.acc += dt; if (rec.acc >= rec.interval) { const a = rec.acc; rec.acc = 0; f(self, a, gm); } }; b.onUpdate = rec.wrapped; } }
    this._place(rec);
    // 登録した瞬間に状態を確定する（地面がまだ無い場所で 1 ステップでも落下させない）
    const ch = this.sw.chunks.get(rec.key), want = ch && ch.state === 3 ? (ch.physicsActive ? 'active' : 'frozen') : 'dormant';
    if (want !== 'active') { this._freeze(rec, want); this._setVisible(rec, want === 'frozen'); rec.state = want; }
    return h;
  }
  untrack(h) {
    const rec = this.recs.get(h); if (!rec) return false; const g = this.game;
    if (rec.wrapped && g && this.sw.ecs.indexOf(h) >= 0) { const b = this.sw.ecs.get(h, g.C.Behavior); if (b && b.onUpdate === rec.wrapped) b.onUpdate = rec.orig; }
    if (rec.state !== 'active') this._thaw(rec, true);
    this._leave(rec); this.recs.delete(h); return true;
  }
  isTracked(h) { return this.recs.has(h); }
  getState(h) { const r = this.recs.get(h); return r ? r.state : null; }
  getChunkOf(h) { const r = this.recs.get(h); return r ? this.sw.getChunk(r.cx, r.cz) : null; }
  entitiesInChunk(cx, cz) { const s = this.byChunk.get(this.sw.keyOf(cx, cz)); return s ? Array.from(s) : []; }
  /** チャンクが初めて有効になったとき spawn(chunk, rng) を呼ぶ。返したハンドルは自動で track される。rng はチャンクと seed で決まる乱数（再現可能）。 */
  registerSpawner(fn, trackOpts = {}) { this.spawners.push({ fn, trackOpts }); return () => { this.spawners = this.spawners.filter(s => s.fn !== fn); }; }
  _runSpawners(chunk) {
    if (this.visited.has(chunk.key) || !this.spawners.length) return; this.visited.add(chunk.key);
    for (const s of this.spawners) { const rng = mulberry32(hashInts(this.sw.terrain.seedInt ^ 0x51ed, chunk.cx, chunk.cz)); const list = s.fn(chunk, rng) || []; for (const h of list) { this.track(h, s.trackOpts); this.stats.spawned++; } }
  }
  _pos(rec) { const w = this.sw.ecs, i = w.indexOf(rec.h); if (i < 0) return null; const T = this.game.C.Transform; return [T.x[i] + this.sw.originX, T.y[i], T.z[i] + this.sw.originZ]; } // チャンクの判定は絶対座標
  _leave(rec) { const s = this.byChunk.get(rec.key); if (s) { s.delete(rec.h); if (!s.size) this.byChunk.delete(rec.key); } }
  _place(rec) {
    const p = this._pos(rec); if (!p) return false; const S = this.sw.chunkSize, cx = Math.floor(p[0] / S), cz = Math.floor(p[2] / S);
    if (cx === rec.cx && cz === rec.cz) return false; const old = rec.key; if (old >= 0) this._leave(rec);
    rec.cx = cx; rec.cz = cz; rec.key = this.sw.keyOf(cx, cz); let s = this.byChunk.get(rec.key); if (!s) this.byChunk.set(rec.key, s = new Set()); s.add(rec.h);
    if (old >= 0) { this.stats.moved++; this.sw.stats.counters.entitiesMoved++; this.sw.emit('entityMoved', { entity: rec.h, cx, cz }); } return true;
  }
  _freeze(rec, state) {
    const g = this.game, w = this.sw.ecs, rb = g && g.rigid, i = w.indexOf(rec.h); if (i < 0) return;
    const bh = g ? g.objects.body(rec.h) : 0;
    if (bh && rb && rb.isValid(bh)) {
      rec.def = captureBodyDef(rb, bh); const T = g.C.Transform;
      rec.snap = { p: rb.getPosition(bh), q: rb.getOrientation(bh), v: rb.getLinearVelocity(bh), w: rb.getAngularVelocity(bh), node: rb.getNode(bh), ud: rb.userData[rb._idx(bh)] };
      T.x[i] = rec.snap.p[0]; T.y[i] = rec.snap.p[1]; T.z[i] = rec.snap.p[2]; T.qx[i] = rec.snap.q[0]; T.qy[i] = rec.snap.q[1]; T.qz[i] = rec.snap.q[2]; T.qw[i] = rec.snap.q[3];
      rb.removeBody(bh); g.C.Body.handle[i] = 0; w.remove(rec.h, 'Body'); this.stats.frozenCount++;
    }
  }
  _thaw(rec, force) {
    const g = this.game, w = this.sw.ecs, rb = g && g.rigid, i = w.indexOf(rec.h); if (i < 0 || !rec.def || !rb) { rec.def = null; return; }
    const T = g.C.Transform, nr = w.hasIndex(i, g.C.NodeRef) ? g.C.NodeRef.store[i].node : null;
    let x = T.x[i], y = T.y[i], z = T.z[i]; const gh = this.sw.getHeightAt(x, z); if (gh === gh && y < gh - 0.5) y = gh + 1; // 地面の下に居たら地表へ
    const def = Object.assign({}, rec.def, { position: [x, y, z], orientation: [T.qx[i], T.qy[i], T.qz[i], T.qw[i]], userData: rec.h });
    if (rec.snap) { def.velocity = rec.snap.v; def.angularVelocity = rec.snap.w; } if (nr) def.node = nr;
    const bh = rb.addBody(def); w.add(rec.h, 'Body', { handle: bh }); T.y[i] = y; rec.def = null; rec.snap = null; this.stats.thawed++; void force;
  }
  _setVisible(rec, on) { const g = this.game, w = this.sw.ecs, i = w.indexOf(rec.h); if (i < 0) return; if (w.hasIndex(i, g.C.NodeRef)) { const n = g.C.NodeRef.store[i].node; if (n && n.visible !== on) n.visible = on; } }
  /** 毎フレーム: 所属チャンクの更新・状態遷移・間引き間隔の設定。 */
  update(dt) {
    const sw = this.sw, g = this.game; if (!g) return;
    if (this.spawners.length) { let n = 4; for (const ch of sw.chunks.values()) { if (ch.state === 3 && !this.visited.has(ch.key)) { this._runSpawners(ch); if (--n <= 0) break; } } } // 初めて読み込まれたチャンクで 1 度だけ
    const st = this.stats; st.active = st.frozen = st.dormant = 0; const t0 = now(); let removed = null;
    for (const rec of this.recs.values()) {
      const w = sw.ecs; if (w.indexOf(rec.h) < 0) { (removed || (removed = [])).push(rec); continue; }
      this._place(rec); const ch = sw.chunks.get(rec.key), loaded = ch && ch.state === 3;
      if (loaded) this._runSpawners(ch);
      const want = loaded ? (ch.physicsActive ? 'active' : 'frozen') : 'dormant';
      if (want !== rec.state) {
        if (want === 'active') { this._thaw(rec); this._setVisible(rec, true); } else { if (rec.state === 'active') this._freeze(rec, want); this._setVisible(rec, want === 'frozen'); }
        rec.state = want; sw.emit('entityState', { entity: rec.h, state: want });
      }
      st[want]++;
      if (want === 'dormant') { const o = rec.opts; if (o.dormantLogic) { rec.logicAcc += dt; const iv = o.logicInterval || this.dormantInterval; if (rec.logicAcc >= iv) { const a = rec.logicAcc; rec.logicAcc = 0; st.logicCalls++; try { o.dormantLogic(rec.h, a, g); } catch (e) { g._reportError(e, 'dormant-logic'); } } } }
      else { const d = sw.chunkDistance(ch); rec.interval = want === 'frozen' ? this.farInterval : d <= sw.simulation.nearRadius ? this.nearInterval : this.midInterval; }
    }
    if (removed) for (const r of removed) { this._leave(r); this.recs.delete(r.h); }
    st.tracked = this.recs.size; st.updateMs = now() - t0;
  }
  /** この位置の足元に物理（地面）があるか。プレイヤーの「読み込み中」表示に使う。 */
  isGroundReady(x, z) { const S = this.sw.chunkSize, c = this.sw.getChunk(Math.floor((x + this.sw.originX) / S), Math.floor((z + this.sw.originZ) / S)); return !!(c && c.state === 3 && c.physicsActive); }
}
