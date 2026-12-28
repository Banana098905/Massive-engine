/** 段階3: 透明描画の共通数学（水・ガラス・鏡）。外部ライブラリ不使用。 */
export const clamp01 = v => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
export const clampRange = (v, lo, hi, d) => Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d;
/** Schlick フレネル。cosTheta=視線と法線の内積、f0=正面反射率。 */
export function fresnelSchlick(cosTheta, f0 = 0.02) {
  const c = clamp01(cosTheta), f = clamp01(f0);
  return f + (1 - f) * Math.pow(1 - c, 5);
}
/** 平面 (point, normal) に対する反射行列（列優先 4x4、Float64Array(16)）。 */
export function reflectionMatrix(point, normal) {
  const l = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const n = [normal[0] / l, normal[1] / l, normal[2] / l];
  const d = n[0] * point[0] + n[1] * point[1] + n[2] * point[2];
  const m = new Float64Array(16);
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) m[c * 4 + r] = (r === c ? 1 : 0) - 2 * n[r] * n[c];
  m[12] = 2 * d * n[0]; m[13] = 2 * d * n[1]; m[14] = 2 * d * n[2]; m[15] = 1;
  return m;
}
export function reflectPoint(point, planePoint, normal) {
  const l = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const n = [normal[0] / l, normal[1] / l, normal[2] / l];
  const d = (point[0] - planePoint[0]) * n[0] + (point[1] - planePoint[1]) * n[1] + (point[2] - planePoint[2]) * n[2];
  return [point[0] - 2 * d * n[0], point[1] - 2 * d * n[1], point[2] - 2 * d * n[2]];
}
export function reflectDirection(dir, normal) {
  const l = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const n = [normal[0] / l, normal[1] / l, normal[2] / l];
  const d = dir[0] * n[0] + dir[1] * n[1] + dir[2] * n[2];
  return [dir[0] - 2 * d * n[0], dir[1] - 2 * d * n[1], dir[2] - 2 * d * n[2]];
}
/**
 * 透明オブジェクトを遠い順に並べる。距離はワールド境界中心で測る
 * （原点だけだと大きな水面・ガラス板で順番が逆転しやすいため）。
 * renderOrder が小さいものを先に描く既存規則は維持する。
 */
export function sortTransparent(objects, cam) {
  for (const o of objects) {
    let cx, cy, cz;
    if (o.wmin && o.wmax && Number.isFinite(o.wmin[0])) { cx = (o.wmin[0] + o.wmax[0]) / 2; cy = (o.wmin[1] + o.wmax[1]) / 2; cz = (o.wmin[2] + o.wmax[2]) / 2; }
    else { const w = o._world || [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1]; cx = w[12]; cy = w[13]; cz = w[14]; }
    o._sortKey = Math.hypot(cx - cam[0], cy - cam[1], cz - cam[2]);
  }
  return objects.sort((a, b) => ((a.renderOrder || 0) - (b.renderOrder || 0)) || (b._sortKey - a._sortKey));
}
export const TRANSPARENT_MODES = Object.freeze({ status: 'IMPLEMENTED', sorting: 'renderOrder then bounds-center distance (far to near)', depthWrite: 'surface materials default depthWrite=false' });
