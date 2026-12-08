/*
 * ソフトウェア・オクルージョンカリング（CPU・WebGL 不要）。
 *
 *   const oc = new SoftwareOcclusionCuller({ width: 160, height: 120 });
 *   oc.addOccluder(wallMesh);
 *   oc.update(camera);                 // 低解像度の深度バッファを構築
 *   if (!oc.isVisible(someMesh)) ...    // 完全に隠れている場合だけ false（保守的）
 *   oc.attach(engine);                 // 既存の renderer.visibilityFilter フックへ自動接続
 *
 * 仕組み: オクルーダ（不透明な AABB）を低解像度の画面へレイキャストし、各ピクセルに
 * 「最も手前のオクルーダまでの距離」を深度バッファとして書く。オクルーディ（対象物）の
 * 画面バウンディングボックス内の全ピクセルでバッファが対象物の最短距離より手前なら、
 * 対象物は完全に隠れていると判定する。1 ピクセルでも手前に何も無ければ可視。
 * 保守性: あるピクセルを「被覆」と数えるのは、その四隅の全レイが同じオクルーダに入る場合だけ。
 * オクルーダは凸（AABB）なので、四隅が入ればピクセル全体が入る。深度にはその AABB の
 * カメラからの最大距離を書く（ピクセル内のどのレイの入射距離もこれ以下）。したがって
 * 「全ピクセルの深度 ≤ 対象物の最短距離」で隠れと判定すれば、連続的なレイに対しても誤除外しない。
 *
 * 制限: 透視カメラのみ（正投影・カメラの後ろに跨る物は常に可視扱い）。半透明はオクルーダにしない。
 * スキニング/モーフで AABB が変わる物は可視扱い。深度上界が AABB の最大距離なので、
 * 大きなオクルーダほど控えめ（遠くの物しか隠せない）。
 */
import { mat4 } from './math.js';

const CORNERS = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
const PIXEL_CORNERS = [[0, 0], [1, 0], [0, 1], [1, 1]];

function pointBoxDistance(px, py, pz, min, max) {
  const dx = px < min[0] ? min[0] - px : px > max[0] ? px - max[0] : 0;
  const dy = py < min[1] ? min[1] - py : py > max[1] ? py - max[1] : 0;
  const dz = pz < min[2] ? min[2] - pz : pz > max[2] ? pz - max[2] : 0;
  return Math.hypot(dx, dy, dz);
}

/** レイと AABB の近接距離（内部始点は 0、交差なしは Infinity）。 */
function rayBox(ox, oy, oz, dx, dy, dz, min, max) {
  let t0 = 0, t1 = Infinity;
  const o = [ox, oy, oz], d = [dx, dy, dz];
  for (let k = 0; k < 3; k++) {
    if (Math.abs(d[k]) < 1e-12) { if (o[k] < min[k] || o[k] > max[k]) return Infinity; continue; }
    let a = (min[k] - o[k]) / d[k], b = (max[k] - o[k]) / d[k];
    if (a > b) { const t = a; a = b; b = t; }
    if (a > t0) t0 = a; if (b < t1) t1 = b; if (t0 > t1) return Infinity;
  }
  return t1 < 0 ? Infinity : t0;
}

function unproject(out, x, y, z, inv) {
  const w = inv[3] * x + inv[7] * y + inv[11] * z + inv[15];
  if (Math.abs(w) < 1e-12) return false;
  out[0] = (inv[0] * x + inv[4] * y + inv[8] * z + inv[12]) / w;
  out[1] = (inv[1] * x + inv[5] * y + inv[9] * z + inv[13]) / w;
  out[2] = (inv[2] * x + inv[6] * y + inv[10] * z + inv[14]) / w;
  return true;
}

export class SoftwareOcclusionCuller {
  /**
   * @param {object} o  width/height (低解像度バッファ, 既定 160x120)  minPixels (対象物の最小画面面積の目安)
   */
  constructor({ width = 160, height = 120, minPixels = 0, marginPixels = 1 } = {}) {
    this.width = Math.max(8, Math.floor(width)); this.height = Math.max(8, Math.floor(height));
    this.minPixels = minPixels; this.marginPixels = Math.max(0, marginPixels | 0);
    this.depth = new Float32Array(this.width * this.height).fill(Infinity);
    this.occluders = new Set();
    this.stats = { occluders: 0, tested: 0, culled: 0, pixels: 0, updateMs: 0 };
    this._invVP = mat4.create(); this._camPos = new Float64Array(3); this._ready = false;
    this._f = new Float64Array(3); this._vp = null;
    this._attached = null;
  }
  addOccluder(o) { if (o) this.occluders.add(o); return this; }
  removeOccluder(o) { this.occluders.delete(o); return this; }
  setOccluders(list) { this.occluders.clear(); for (const o of list || []) this.addOccluder(o); return this; }
  clearOccluders() { this.occluders.clear(); return this; }

  /** ノード/生 AABB からワールド AABB を求める。求まらなければ null。 */
  getAABB(object, out = { min: [0, 0, 0], max: [0, 0, 0] }) {
    if (!object) return null;
    if (Array.isArray(object) && object.length === 6) { for (let k = 0; k < 3; k++) { out.min[k] = object[k]; out.max[k] = object[k + 3]; } return out; }
    if (object.min && object.max && object.min.length === 3) { for (let k = 0; k < 3; k++) { out.min[k] = object.min[k]; out.max[k] = object.max[k]; } return out; }
    if (!object.geometry || !object.worldMatrix) return null;
    object.updateWorldMatrix();
    if (object.type === 'InstancedMesh') {
      const nch = Math.ceil(object.count / object.chunkSize);
      if (nch <= 0) return null;
      let first = true;
      const tmpMin = [0, 0, 0], tmpMax = [0, 0, 0];
      for (let c = 0; c < nch; c++) {
        if (object.chunks[c].boundsDirty) object.computeChunkBounds(c);
        const ch = object.chunks[c]; if (!(ch.radius >= 0) || ch.boundsDirty) continue;
        mat4.transformAABB(tmpMin, tmpMax, ch.min, ch.max, object.worldMatrix);
        if (first) { for (let k = 0; k < 3; k++) { out.min[k] = tmpMin[k]; out.max[k] = tmpMax[k]; } first = false; }
        else for (let k = 0; k < 3; k++) { if (tmpMin[k] < out.min[k]) out.min[k] = tmpMin[k]; if (tmpMax[k] > out.max[k]) out.max[k] = tmpMax[k]; }
      }
      return first ? null : out;
    }
    const b = object.geometry.bounds;
    mat4.transformAABB(out.min, out.max, b.min, b.max, object.worldMatrix);
    return out;
  }

  /** シーンから「不透明で十分大きい」メッシュをオクルーダとして集める。 */
  collectOccluders(scene, { minRadius = 2, includeDynamic = true } = {}) {
    if (!scene || typeof scene.traverse !== 'function') throw new TypeError('collectOccluders: Scene/Node が必要です。');
    const box = { min: [0, 0, 0], max: [0, 0, 0] };
    scene.traverse(n => {
      if (!n.visible || (n.type !== 'Mesh' && n.type !== 'InstancedMesh')) return;
      if (!includeDynamic && !n.static) return;
      const m = n.material;
      if (m && (m.transparent || (m.opacity !== undefined && m.opacity < 1) || m.blending === 'additive')) return;
      if (!this.getAABB(n, box)) return;
      const r = Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]) / 2;
      if (r >= minRadius) this.addOccluder(n);
    });
    return this;
  }

  /**
   * 深度バッファを構築する。camera は PerspectiveCamera（updateCamera 済みなら aspect はそのまま）。
   * @returns {this}
   */
  update(camera, { aspect } = {}) {
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    this.depth.fill(Infinity); this._ready = false; this.stats.occluders = 0; this.stats.pixels = 0;
    if (!camera || camera.type !== 'PerspectiveCamera' || this.occluders.size === 0) { this.stats.updateMs = 0; return this; }
    camera.updateCamera(aspect || camera.aspect || this.width / this.height);
    this._vp = camera.viewProjection;
    if (!mat4.invert(this._invVP, camera.viewProjection)) return this;
    camera.getWorldPosition(this._camPos);
    const cx = this._camPos[0], cy = this._camPos[1], cz = this._camPos[2], far = camera.far || Infinity, W = this.width, H = this.height, depth = this.depth;
    const f = this._f, box = { min: [0, 0, 0], max: [0, 0, 0] };
    for (const occ of this.occluders) {
      if (!this.getAABB(occ, box)) continue;
      // 8 隅を投影。1 つでもカメラの後ろ/近平面より手前なら安全側でスキップ。
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, valid = true;
      for (const c of CORNERS) {
        const x = c[0] ? box.max[0] : box.min[0], y = c[1] ? box.max[1] : box.min[1], z = c[2] ? box.max[2] : box.min[2];
        const vp = camera.viewProjection, w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
        if (w <= camera.near) { valid = false; break; }
        const nx = (vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / w, ny = (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / w;
        const px = (nx * 0.5 + 0.5) * W, py = (1 - (ny * 0.5 + 0.5)) * H;
        if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
      }
      if (!valid) continue;
      const ix0 = Math.max(0, Math.floor(x0)), iy0 = Math.max(0, Math.floor(y0)), ix1 = Math.min(W - 1, Math.ceil(x1)), iy1 = Math.min(H - 1, Math.ceil(y1));
      if (ix1 < ix0 || iy1 < iy0) continue;
      // この AABB 上の任意の点までの距離の上界（= 8 隅の最大距離）。ピクセル内の全レイの入射距離はこれ以下。
      let maxD2 = 0;
      for (const c of CORNERS) { const x = c[0] ? box.max[0] : box.min[0], y = c[1] ? box.max[1] : box.min[1], z = c[2] ? box.max[2] : box.min[2], ddx = x - cx, ddy = y - cy, ddz = z - cz, d2 = ddx * ddx + ddy * ddy + ddz * ddz; if (d2 > maxD2) maxD2 = d2; }
      const bound = Math.sqrt(maxD2);
      this.stats.occluders++; let covered = 0;
      for (let py = iy0; py <= iy1; py++) {
        for (let px = ix0; px <= ix1; px++) {
          let all = true;
          for (const sc of PIXEL_CORNERS) { // ピクセル四隅の全レイが入る場合のみ被覆（凸性によりピクセル全体が入る）
            const ndcX = ((px + sc[0]) / W) * 2 - 1, ndcY = 1 - ((py + sc[1]) / H) * 2;
            if (!unproject(f, ndcX, ndcY, 1, this._invVP)) { all = false; break; }
            const dx = f[0] - cx, dy = f[1] - cy, dz = f[2] - cz, l = Math.hypot(dx, dy, dz) || 1;
            const t = rayBox(cx, cy, cz, dx / l, dy / l, dz / l, box.min, box.max);
            if (!(t > 0 && t < far)) { all = false; break; }
          }
          if (all) { const q = py * W + px; if (bound < depth[q]) { if (depth[q] === Infinity) covered++; depth[q] = bound; } }
        }
      }
      this.stats.pixels += covered;
    }
    this._ready = this.stats.occluders > 0;
    const t1 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    this.stats.updateMs = t1 - t0;
    return this;
  }

  /** 対象が完全に隠れている場合だけ false を返す（保守的）。 */
  isVisible(object) {
    if (!this._ready) return true;
    if (object && this.occluders.has(object)) return true;
    if (!object || object.frustumCulled === false) return true;
    if (object.userData && object.userData.noOcclusionCull) return true;
    if (object.geometry && (object.geometry.morph || object.type === 'Bone')) return true;
    const box = this.getAABB(object, { min: [0, 0, 0], max: [0, 0, 0] });
    if (!box) return true;
    const cx = this._camPos[0], cy = this._camPos[1], cz = this._camPos[2];
    const minDist = pointBoxDistance(cx, cy, cz, box.min, box.max);
    if (!(minDist > 0)) return true; // カメラが対象物の内側
    const vp = this._vp;
    if (!vp) return true;
    // 画面バウンディングボックス（カメラの後ろに跨るなら可視扱い）
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const W = this.width, H = this.height;
    for (const c of CORNERS) {
      const x = c[0] ? box.max[0] : box.min[0], y = c[1] ? box.max[1] : box.min[1], z = c[2] ? box.max[2] : box.min[2];
      const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
      if (w <= 0) return true;
      const nx = (vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / w, ny = (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / w;
      const px = (nx * 0.5 + 0.5) * W, py = (1 - (ny * 0.5 + 0.5)) * H;
      if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
    }
    if (x1 < 0 || x0 > W || y1 < 0 || y0 > H) return false; // 画面外
    const mx = this.marginPixels;
    const ix0 = Math.max(0, Math.floor(x0) - mx), iy0 = Math.max(0, Math.floor(y0) - mx), ix1 = Math.min(W - 1, Math.ceil(x1) + mx), iy1 = Math.min(H - 1, Math.ceil(y1) + mx);
    if ((ix1 - ix0 + 1) * (iy1 - iy0 + 1) < this.minPixels) return true;
    this.stats.tested++;
    for (let py = iy0; py <= iy1; py++) for (let px = ix0; px <= ix1; px++) if (!(this.depth[py * W + px] <= minDist)) return true;
    this.stats.culled++;
    return false;
  }

  /** エンジンへ接続: beforeRender でバッファ更新、renderer.visibilityFilter で判定を合成する。 */
  attach(engine, { auto = true, occluders = null, minRadius = 2, includeDynamic = true, refreshEvery = 0 } = {}) {
    if (!engine || !engine.renderer || !engine.camera) throw new TypeError('attach: Engine が必要です。');
    if (this._attached) this.detach();
    if (occluders) this.setOccluders(occluders);
    else if (auto) this.collectOccluders(engine.scene, { minRadius, includeDynamic });
    const prev = engine.renderer.visibilityFilter || null;
    engine.renderer.visibilityFilter = (mesh, cam) => (!prev || prev(mesh, cam)) && this.isVisible(mesh);
    const off = engine.on('beforeRender', () => {
      const c = engine.canvas;
      this.update(engine.camera, { aspect: (c && c.width ? c.width : 1) / Math.max(1, c && c.height ? c.height : 1) });
      if (auto && refreshEvery > 0 && (++this._frame % refreshEvery) === 0) { this.occluders.clear(); this.collectOccluders(engine.scene, { minRadius, includeDynamic }); }
    });
    this._attached = { engine, off, prev };
    return this;
  }
  detach() {
    const a = this._attached; if (!a) return this;
    a.off(); if (a.engine.renderer) a.engine.renderer.visibilityFilter = a.prev || null;
    this._attached = null; return this;
  }
  getStats() { return Object.assign({ ready: this._ready, occluders: this.occluders.size }, this.stats); }
}
