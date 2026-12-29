/** 段階3: 透明描画の共通数学（水・ガラス・鏡）。外部ライブラリ不使用。 */
export const clamp01 = v => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
export const clampRange = (v, lo, hi, d) => Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d;
/** Schlick フレネル。cosTheta=視線と法線の内積、f0=正面反射率。 */
export function fresnelSchlick(cosTheta, f0 = 0.02) {
  const c = clamp01(cosTheta), f = clamp01(f0);
  return f + (1 - f) * Math.pow(1 - c, 5);
}
/** 屈折率から正面反射率 F0=((ior-1)/(ior+1))^2。水1.33→約0.020、ガラス1.5→0.04。 */
export function fresnelF0FromIOR(ior) {
  const n = Number.isFinite(ior) ? Math.max(1, ior) : 1;
  const r = (n - 1) / (n + 1);
  return r * r;
}
/** 屈折率指定の Schlick フレネル（シェーダ側 surfFresnel と同じ式）。 */
export function fresnelFromIOR(cosTheta, ior) {
  return fresnelSchlick(cosTheta, fresnelF0FromIOR(ior));
}
/**
 * 板状メッシュの平面法線（ワールド）。ワールド行列の基底ベクトルの長さは
 * スケールでしかなく、ジオメトリ自体の厚み（plane は Y 方向 0）を含まない。
 * そのため「基底が一番短い軸」を法線とみなすと、スケール (1,1,1) の鏡板・
 * 水面では常に X 軸が選ばれて反射平面が狂う（鏡が黒い板になる原因）。
 * ここではローカル寸法（extents）×基底長で実際の厚みを比べる。
 * world: 列優先 4x4、localExtents: [x,y,z] のローカル寸法。
 */
export function surfacePlaneNormal(world, localExtents = [1, 0, 1]) {
  const axes = [[world[0], world[1], world[2]], [world[4], world[5], world[6]], [world[8], world[9], world[10]]];
  const lens = axes.map(a => Math.hypot(a[0], a[1], a[2]) || 1e-6);
  const thick = lens.map((l, i) => l * Math.abs(Number.isFinite(localExtents[i]) ? localExtents[i] : 0));
  const thin = thick.indexOf(Math.min(thick[0], thick[1], thick[2]));
  return axes[thin].map(v => v / lens[thin]);
}
/** メッシュ（geometry.bounds と _world を持つ物）の反射平面 {point, normal}。 */
export function reflectionPlaneForMesh(mesh) {
  if (mesh && typeof mesh.updateWorldMatrix === 'function') mesh.updateWorldMatrix();
  const w = (mesh && mesh._world) || [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
  const b = mesh && mesh.geometry && mesh.geometry.bounds;
  const ext = b ? [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]] : [1, 0, 1];
  return { point: [w[12], w[13], w[14]], normal: surfacePlaneNormal(w, ext) };
}
/**
 * 斜め近平面クリッピング（Lengyel 法）。反射カメラの射影行列の近平面を
 * 鏡平面そのものに置き換え、鏡の裏側（反射カメラと鏡の間）にある物を
 * 反射テクスチャへ映り込ませない。
 * projection: 列優先 4x4。clipPlane: 反射カメラのビュー空間での平面
 * [nx,ny,nz,d]（n·p + d = 0、n はカメラ側を向く）。戻り値は新しい行列。
 * renderer.js の反射パスが配線済み（ビュー空間平面・法線はカメラ側）。
 */
export function obliqueClipProjection(projection, clipPlane) {
  const P = projection, C = clipPlane;
  const q = [
    (Math.sign(C[0]) + P[8]) / P[0],
    (Math.sign(C[1]) + P[9]) / P[5],
    -1,
    (1 + P[10]) / P[14]
  ];
  const denom = C[0] * q[0] + C[1] * q[1] + C[2] * q[2] + C[3] * q[3];
  const s = denom !== 0 ? 2 / denom : 0;
  const c = [C[0] * s, C[1] * s, C[2] * s, C[3] * s];
  const out = Float64Array.from(P);
  out[2] = c[0] - P[3]; out[6] = c[1] - P[7]; out[10] = c[2] - P[11]; out[14] = c[3] - P[15];
  return out;
}
/**
 * 板（パネル）の縁の強さ 0..1。uv の端から width 以内で立ち上がる。
 * ガラスの切り口・鏡の面取りの見え方に使う（シェーダと同式）。
 */
export function panelEdgeFactor(u, v, width = 0.04) {
  const d = Math.min(u, 1 - u, v, 1 - v);
  const t = clamp01(1 - d / Math.max(width, 1e-6));
  return t * t;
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
export const TRANSPARENT_MODES = Object.freeze({ status: 'IMPLEMENTED', sorting: 'renderOrder then bounds-center distance (far to near)', depthWrite: 'surface materials default depthWrite=false', planeNormal: 'surfacePlaneNormal/reflectionPlaneForMesh (geometry extents x basis length)', obliqueClipping: 'IMPLEMENTED (obliqueClipProjection wired into renderer reflection pass)' });
