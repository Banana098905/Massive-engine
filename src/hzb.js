/*
 * CPU Hierarchical Z-Buffer（P4-A の CPU 参照・フォールバック）。
 *
 * GPU 版（src/hzb-shaders.js）と同じ「2x2 の最大深度（標準 Z）/ 最小深度（Reversed-Z）」
 * 集約と、同じ保守的 Occlusion 判定を行う。Renderer の深度 readback が無い環境でも
 * 任意の深度画像から HZB を作って判定できる。
 *
 *   const hzb = new HierarchicalZBuffer(width, height);
 *   hzb.buildFromDepth(depthFloat32);              // 0..1, near=0 far=1
 *   hzb.isSphereOccluded(center, radius, camera.viewProjection);
 */
export const OCCLUSION_MODES = Object.freeze(['off', 'gpu', 'cpu', 'auto']);

const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;

export class HierarchicalZBuffer {
  constructor(width, height, { reversedZ = false, maxLevels = 12 } = {}) {
    if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) throw new RangeError('HierarchicalZBuffer: width/height は 1 以上の整数です。');
    this.reversedZ = !!reversedZ; this.maxLevels = maxLevels;
    this.width = width; this.height = height;
    this.levels = [];
    this.resize(width, height);
  }
  resize(width, height) {
    if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) throw new RangeError('HierarchicalZBuffer.resize: width/height は 1 以上の整数です。');
    this.width = width; this.height = height;
    this.levels = [];
    const baseW = Math.max(1, Math.ceil(width / 2)), baseH = Math.max(1, Math.ceil(height / 2));
    const mipCount = Math.min(this.maxLevels, Math.floor(Math.log2(Math.max(baseW, baseH))) + 1);
    for (let i = 0; i < mipCount; i++) {
      const w = Math.max(1, baseW >> i), h = Math.max(1, baseH >> i);
      this.levels.push({ width: w, height: h, data: new Float32Array(w * h).fill(this.reversedZ ? 0 : 1) });
    }
    return this;
  }
  get mipCount() { return this.levels.length; }
  get level0Width() { return this.levels[0].width; }
  get level0Height() { return this.levels[0].height; }
  /** 深度画像（0..1, near=0 far=1）からピラミッドを作る。level 0 は 2x2 集約。 */
  buildFromDepth(depth, width = this.width, height = this.height) {
    if (!depth || depth.length < width * height) throw new RangeError('HierarchicalZBuffer.buildFromDepth: depth が width*height に足りません。');
    if (width !== this.width || height !== this.height) this.resize(width, height);
    const l0 = this.levels[0], far = this.reversedZ ? 0 : 1;
    l0.data.fill(far);
    for (let y = 0; y < l0.height; y++) for (let x = 0; x < l0.width; x++) {
      let v = this.reversedZ ? 1 : 0;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const sx = x * 2 + dx, sy = y * 2 + dy;
        if (sx >= width || sy >= height) continue;
        const d = depth[sy * width + sx];
        v = this.reversedZ ? Math.min(v, clamp01(d)) : Math.max(v, clamp01(d));
      }
      l0.data[y * l0.width + x] = v;
    }
    this._buildUpperLevels();
    return this;
  }
  _buildUpperLevels() {
    for (let i = 1; i < this.levels.length; i++) {
      const src = this.levels[i - 1], dst = this.levels[i];
      for (let y = 0; y < dst.height; y++) for (let x = 0; x < dst.width; x++) {
        let v = this.reversedZ ? 1 : 0;
        for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
          const sx = x * 2 + dx, sy = y * 2 + dy;
          if (sx >= src.width || sy >= src.height) continue;
          const d = src.data[sy * src.width + sx];
          v = this.reversedZ ? Math.min(v, d) : Math.max(v, d);
        }
        dst.data[y * dst.width + x] = v;
      }
    }
  }
  /** 既に集約済みの level 0（GPU HZB の readback 等）から上位階層を作る。 */
  buildFromLevel0(width, height, data) {
    if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) throw new RangeError('HierarchicalZBuffer.buildFromLevel0: width/height が不正です。');
    if (!data || data.length < width * height) throw new RangeError('HierarchicalZBuffer.buildFromLevel0: data が足りません。');
    this.width = width * 2; this.height = height * 2;
    this.levels = [];
    const mipCount = Math.min(this.maxLevels, Math.floor(Math.log2(Math.max(width, height))) + 1);
    for (let i = 0; i < mipCount; i++) {
      const w = Math.max(1, width >> i), h = Math.max(1, height >> i);
      this.levels.push({ width: w, height: h, data: new Float32Array(w * h) });
    }
    this.levels[0].data.set(data.subarray ? data.subarray(0, width * height) : data.slice(0, width * height));
    this._buildUpperLevels();
    return this;
  }
  sample(level, x, y) {
    const l = this.levels[Math.max(0, Math.min(this.levels.length - 1, level | 0))];
    const cx = Math.max(0, Math.min(l.width - 1, x | 0)), cy = Math.max(0, Math.min(l.height - 1, y | 0));
    return l.data[cy * l.width + cx];
  }
  _projectCorners(corners, viewProjection) {
    let minUx = Infinity, minUy = Infinity, maxUx = -Infinity, maxUy = -Infinity, minDepth = Infinity;
    for (const c of corners) {
      const x = c[0], y = c[1], z = c[2];
      const cw = viewProjection[3] * x + viewProjection[7] * y + viewProjection[11] * z + viewProjection[15];
      if (!(cw > 0)) return null; // カメラの後ろは判定しない
      const cx = viewProjection[0] * x + viewProjection[4] * y + viewProjection[8] * z + viewProjection[12];
      const cy = viewProjection[1] * x + viewProjection[5] * y + viewProjection[9] * z + viewProjection[13];
      const cz = viewProjection[2] * x + viewProjection[6] * y + viewProjection[10] * z + viewProjection[14];
      const ndcX = cx / cw, ndcY = cy / cw, ndcZ = cz / cw;
      const ux = ndcX * 0.5 + 0.5, uy = 0.5 - ndcY * 0.5;
      if (ux < minUx) minUx = ux; if (ux > maxUx) maxUx = ux;
      if (uy < minUy) minUy = uy; if (uy > maxUy) maxUy = uy;
      if (ndcZ < minDepth) minDepth = ndcZ;
    }
    return { minUx, minUy, maxUx, maxUy, minDepth };
  }
  _test(corners, viewProjection, { bias = 0, screenLimit = 0.4 } = {}) {
    const pr = this._projectCorners(corners, viewProjection);
    if (!pr) return false;
    if (!(pr.minDepth > 0 && pr.minDepth < 1)) return false;
    const minUx = clamp01(pr.minUx), minUy = clamp01(pr.minUy), maxUx = clamp01(pr.maxUx), maxUy = clamp01(pr.maxUy);
    const rw = maxUx - minUx, rh = maxUy - minUy;
    if (rw <= 0 || rh <= 0 || Math.max(rw, rh) > screenLimit) return false;
    const sizePx = Math.max(rw * this.level0Width, rh * this.level0Height);
    let level = sizePx > 1 ? Math.floor(Math.log2(sizePx)) : 0;
    level = Math.min(level, this.mipCount - 1);
    const lv = this.levels[level];
    const x = Math.max(0, Math.min(lv.width - 1, Math.floor((minUx + maxUx) * 0.5 * lv.width)));
    const y = Math.max(0, Math.min(lv.height - 1, Math.floor((minUy + maxUy) * 0.5 * lv.height)));
    const occluder = lv.data[y * lv.width + x];
    if (this.reversedZ) return occluder > 0 && pr.minDepth < occluder - bias;
    return occluder < 1 && pr.minDepth > occluder + bias;
  }
  isSphereOccluded(center, radius, viewProjection, opts = {}) {
    const r = radius + (opts.margin || 0), corners = [];
    for (let k = 0; k < 8; k++) corners.push([center[0] + (k & 1 ? r : -r), center[1] + (k & 2 ? r : -r), center[2] + (k & 4 ? r : -r)]);
    return this._test(corners, viewProjection, opts);
  }
  isAABBOccluded(min, max, viewProjection, opts = {}) {
    const m = opts.margin || 0, corners = [];
    for (let k = 0; k < 8; k++) corners.push([(k & 1 ? max[0] : min[0]) + (k & 1 ? m : -m), (k & 2 ? max[1] : min[1]) + (k & 2 ? m : -m), (k & 4 ? max[2] : min[2]) + (k & 4 ? m : -m)]);
    return this._test(corners, viewProjection, opts);
  }
  dispose() { this.levels = []; return true; }
}
