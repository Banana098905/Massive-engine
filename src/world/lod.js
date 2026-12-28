/*
 * LOD（詳細度）管理。
 *
 *  - selectLod(): 距離のしきい値 + ヒステリシスで段階を決める（境界付近でのちらつき対策）
 *  - LODGroup / LODManager: 個々の Mesh（動的物体・静的物体）をカメラ距離で切り替える。
 *      静的物体: カメラが一定距離動いたときだけ再評価（既定 2m）。動的物体: 近いものは毎フレーム、遠いものは間引いて評価。
 *      最後のレベルを geometry: null にすると「遠くでは非表示」にできる。
 *
 * 切り替えのちらつき対策（このエンジンで実装しているもの）
 *   1. ヒステリシス: 上げる境界と下げる境界をずらす（lodHysteresis）。境界の上を行き来しても切り替えが連発しない。
 *   2. 最短保持時間: 切り替え後 minDwellMs の間は再切り替えしない（ストリーミング地形のチャンク。LODGroup は dwellFrames）。
 *   3. 先に作ってから差し替え: 新しい LOD のメッシュが用意できてから 1 フレームで入れ替える（空白フレームが出ない）。
 *   4. 法線・色は LOD0 の値を間引いて使う（陰影が変わらない）。
 * 1.5: クロスフェード（LODGroup の crossfadeFrames: 切り替え中は旧メッシュと新メッシュを互いに補完する 4x4 ベイヤーのディザで重ねて描く。半透明合成ではないので並べ替え不要・深度書き込みも正しい）。
 *       地形チャンクのジオモーフィングは streaming-world.js / terrain.js（頂点シェーダで粗い LOD の高さへ連続的に寄せる）。
 * 未対応: InstancedMesh のクロスフェード（インスタンスの LOD は描画器がチャンク単位で選ぶため）。
 */
import { now } from '../util.js';
import { Mesh } from '../node.js';

/**
 * @param {number} dist  距離
 * @param {number[]} thresholds 昇順の境界（長さ n → レベル 0..n）。dist < thresholds[0] → 0
 * @param {number} current 現在のレベル（-1 なら初回でヒステリシスなし）
 * @param {number} hysteresis 境界の ±割合（0.1 = ±10%）
 */
export function selectLod(dist, thresholds, current = -1, hysteresis = 0.1) {
  const n = thresholds.length;
  if (current < 0 || current > n) { let l = 0; while (l < n && dist >= thresholds[l]) l++; return l; }
  let l = current;
  while (l < n && dist >= thresholds[l] * (1 + hysteresis)) l++;      // 離れるときは境界の少し先まで待つ
  while (l > 0 && dist < thresholds[l - 1] * (1 - hysteresis)) l--;   // 近づくときも境界の少し手前まで待つ
  return l;
}

/** 1 つの Mesh の LOD 設定。levels = [{ geometry|null, distance }]（distance 昇順、先頭は 0）。 */
export class LODGroup {
  constructor(mesh, levels, { dynamic = false, hysteresis = 0.1, dwellFrames = 8, crossfadeFrames = 0 } = {}) {
    if (!levels || !levels.length) throw new RangeError('LODGroup: levels が必要です。');
    this.mesh = mesh; this.levels = levels.map(l => ({ geometry: l.geometry || null, distance: l.distance || 0 })).sort((a, b) => a.distance - b.distance);
    this.thresholds = this.levels.slice(1).map(l => l.distance); this.dynamic = dynamic; this.hysteresis = hysteresis; this.dwellFrames = dwellFrames;
    this.crossfadeFrames = crossfadeFrames | 0; this.ghost = null; this.fadeT = 1; this.current = -1; this.lastSwitch = -1e9; this.nextEval = 0; this.lastDist = 0; this.baseGeometry = mesh.geometry;
  }
  get level() { return this.current; }
  _startFade(prevGeo, mgr) {
    this._endFade(mgr); const m = this.mesh, g = new Mesh(prevGeo, m.material, { frustumCulled: m.frustumCulled, name: (m.name || 'lod') + '#fade' });
    g.castShadow = false; g.receiveShadow = m.receiveShadow; g.renderOrder = m.renderOrder; g.fadeOut = true; g.fade = 0; g.userData.lodGhost = true; this._syncGhost(g);
    m.parent.add(g); this.ghost = g; this.fadeT = 0; m.fade = 0; m.fadeOut = false; if (mgr) mgr.fading.add(this);
  }
  _syncGhost(g = this.ghost) { const m = this.mesh; g.position.set(m.position); g.quaternion.set(m.quaternion); g.scale.set(m.scale); g.markDirty(); }
  /** クロスフェードを 1 フレーム進める。終わったら true。 */
  _stepFade(mgr) { this.fadeT += 1 / this.crossfadeFrames; if (this.fadeT >= 1) { this._endFade(mgr); return true; } this.mesh.fade = this.fadeT; this.ghost.fade = this.fadeT; this._syncGhost(); return false; }
  _endFade(mgr) { if (this.ghost) { this.ghost.removeFromParent(); this.ghost = null; } this.mesh.fade = null; this.fadeT = 1; if (mgr) mgr.fading.delete(this); }
  apply(level, mgr = null) {
    const L = this.levels[level], prev = this.current >= 0 ? this.levels[this.current] : null; this.current = level;
    if (this.crossfadeFrames > 0 && prev && prev.geometry && L.geometry && prev.geometry !== L.geometry && this.mesh.parent && !this.mesh.material.transparent) this._startFade(prev.geometry, mgr);
    if (!L.geometry) { this.mesh.visible = false; return; }
    this.mesh.visible = true; if (this.mesh.geometry !== L.geometry) this.mesh.geometry = L.geometry;
  }
}

export class LODManager {
  /** @param {{staticMoveThreshold:(number|undefined), farEvalInterval:(number|undefined)}} [o] */
  constructor(o = {}) {
    this.groups = new Set(); this.fading = new Set(); this.frame = 0; this.staticMoveThreshold = o.staticMoveThreshold === undefined ? 2 : o.staticMoveThreshold; this.farEvalInterval = o.farEvalInterval || 8;
    this._lastCam = null; this.stats = { groups: 0, evaluated: 0, switched: 0, byLevel: [] }; Object.defineProperty(this.stats, 'fading', { get: () => this.fading.size, enumerable: true });
  }
  register(mesh, levels, opts) { const g = new LODGroup(mesh, levels, opts); this.groups.add(g); return g; }
  unregister(g) { if (g) g._endFade(this); if (g && this.groups.delete(g) && g.baseGeometry && g.levels[0] && g.mesh.geometry !== g.baseGeometry) { g.mesh.geometry = g.baseGeometry; g.mesh.visible = true; } }
  clear() { for (const g of Array.from(this.groups)) this.unregister(g); }
  /** カメラのワールド位置 (cx,cy,cz) で全グループを評価する。 */
  update(cx, cy, cz) {
    for (const g of Array.from(this.fading)) g._stepFade(this); // クロスフェードの進行（距離判定とは独立）
    this.frame++; const st = this.stats; st.evaluated = 0; st.switched = 0; st.groups = this.groups.size; for (let k = 0; k < st.byLevel.length; k++) st.byLevel[k] = 0;
    const moved = !this._lastCam || Math.hypot(cx - this._lastCam[0], cy - this._lastCam[1], cz - this._lastCam[2]) >= this.staticMoveThreshold;
    if (moved) { if (!this._lastCam) this._lastCam = [0, 0, 0]; this._lastCam[0] = cx; this._lastCam[1] = cy; this._lastCam[2] = cz; }
    for (const g of this.groups) {
      const m = g.mesh, w = m._world;
      if (!g.dynamic && !moved && g.current >= 0) { this._count(g); continue; }               // 静的: カメラが動いたときだけ
      if (g.dynamic && g.current >= 0 && g.lastDist > g.thresholds[0] * 1.5 && (this.frame + (m.id | 0)) % this.farEvalInterval !== 0) { this._count(g); continue; } // 動的で遠い: 間引く
      const x = w[12], y = w[13], z = w[14]; const d = Math.hypot(x - cx, y - cy, z - cz); g.lastDist = d; st.evaluated++;
      const next = selectLod(d, g.thresholds, g.current, g.hysteresis);
      if (next !== g.current && (g.current < 0 || this.frame - g.lastSwitch >= g.dwellFrames)) { g.apply(next, this); g.lastSwitch = this.frame; st.switched++; }
      this._count(g);
    }
  }
  _count(g) { const b = this.stats.byLevel; while (b.length <= g.current) b.push(0); if (g.current >= 0) b[g.current]++; }
}
void now;
