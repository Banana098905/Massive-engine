/**
 * R5: 画面空間反射（SSR）の設定と CPU 参照計算。
 *
 * ここは純粋関数だけ。実際の描画は renderer.js が同じ式を GLSL で実行する
 * （_renderSSR の深度レイマーチ + _postPass の合成）。式を変えるときは
 * 両方を同時に変えること。
 *
 * 仕組み:
 * - 本パスで MRT の第2出力（Gバッファ）に「世界法線（八面体符号化）/
 *   粗さ / 反射マスク（Material.ssr）」を書く。既定OFFのときは書かない。
 * - SSR パスが深度から世界座標を復元し、反射方向へ深度レイマーチして
 *   画面内の色を拾う。粗さは SSR テクスチャのミップでぼかす。
 * - 合成はトーンマッピング前（HDR/リニアのまま）に行う。
 *
 * 正直な制限（偽装しない。PARTIAL）:
 * - 画面外・遮蔽の裏側は映らない（画面空間反射の宿命）。画面端は
 *   edgeFade でなめらかに消し、IBL/プローブの映り込みへ戻す。
 * - 法線はジオメトリ法線（法線マップの凹凸は Gバッファに含めない）。
 * - 粗さマップは PBR 材質のときだけ Gバッファへ反映する。
 * - 合成は加算近似。IBL の映り込みと二重になる分は Material.ssr と
 *   intensity で作者が調整する（自動で差し引かない）。
 * - 透明材質は反射を受ける側として安定しない（描画順でマスクが上書き
 *   される）。水・ガラス・鏡は専用反射を持つためマスク0。
 * - WebGPU バックエンドは未対応。
 */
import { clampRange } from './transparent.js';

export const DEFAULT_SSR_SETTINGS = Object.freeze({
  enabled: false,
  intensity: 1,
  maxDistance: 30,
  thickness: 0.6,
  steps: 40,
  maxRoughness: 0.65,
  edgeFade: 0.12,
  resolutionScale: 0.5
});

export const SSR_STATUS = Object.freeze({
  implementation: 'PARTIAL',
  verified: 'NOT VERIFIED',
  note: '画面内の深度レイマーチ反射。画面外・遮蔽裏は映らない。法線はジオメトリ法線、合成は加算近似。実描画・実GPUは未確認。'
});

/** 範囲外はクランプ、非有限は既定値へ戻す（例外は投げない）。 */
export function normalizeSsrSettings(o = {}) {
  const d = DEFAULT_SSR_SETTINGS;
  const src = o && typeof o === 'object' ? o : {};
  return {
    enabled: src.enabled === undefined ? d.enabled : !!src.enabled,
    intensity: clampRange(src.intensity, 0, 2, d.intensity),
    maxDistance: clampRange(src.maxDistance, 1, 200, d.maxDistance),
    thickness: clampRange(src.thickness, 0.01, 5, d.thickness),
    steps: Math.round(clampRange(src.steps, 8, 128, d.steps)),
    maxRoughness: clampRange(src.maxRoughness, 0, 1, d.maxRoughness),
    edgeFade: clampRange(src.edgeFade, 0, 0.5, d.edgeFade),
    resolutionScale: clampRange(src.resolutionScale, 0.25, 1, d.resolutionScale)
  };
}

/**
 * 法線の八面体符号化。単位ベクトル → [0,1] の2成分。
 * GLSL 側 octEncode/octDecode と同じ式。
 */
export function octEncodeNormal(n) {
  const l = Math.hypot(n[0], n[1], n[2]) || 1;
  let x = n[0] / l, y = n[1] / l;
  const z = n[2] / l;
  const s = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
  x /= s; y /= s;
  if (z < 0) {
    const ox = x, oy = y;
    x = (1 - Math.abs(oy)) * (ox >= 0 ? 1 : -1);
    y = (1 - Math.abs(ox)) * (oy >= 0 ? 1 : -1);
  }
  return [x * 0.5 + 0.5, y * 0.5 + 0.5];
}

export function octDecodeNormal(e) {
  const x = e[0] * 2 - 1, y = e[1] * 2 - 1;
  let nx = x, ny = y;
  const nz = 1 - Math.abs(x) - Math.abs(y);
  if (nz < 0) {
    nx = (1 - Math.abs(y)) * (x >= 0 ? 1 : -1);
    ny = (1 - Math.abs(x)) * (y >= 0 ? 1 : -1);
  }
  const l = Math.hypot(nx, ny, nz) || 1;
  return [nx / l, ny / l, nz / l];
}

/** 画面端フェード: uv が端から edgeFade 以内なら 0 へ落とす（GLSL と同じ式）。 */
export function ssrEdgeFade(uv, edgeFade) {
  const f = clampRange(edgeFade, 0, 0.5, DEFAULT_SSR_SETTINGS.edgeFade);
  if (f <= 0) return (uv[0] >= 0 && uv[0] <= 1 && uv[1] >= 0 && uv[1] <= 1) ? 1 : 0;
  const smooth = t => { const c = Math.max(0, Math.min(1, t)); return c * c * (3 - 2 * c); };
  const fx = smooth(Math.min(uv[0], 1 - uv[0]) / f);
  const fy = smooth(Math.min(uv[1], 1 - uv[1]) / f);
  return fx * fy;
}

/** 粗さフェード: maxRoughness を超えたら反射しない（GLSL と同じ式）。 */
export function ssrRoughnessFade(roughness, maxRoughness) {
  const r = clampRange(roughness, 0, 1, 0.5);
  const m = clampRange(maxRoughness, 0, 1, DEFAULT_SSR_SETTINGS.maxRoughness);
  if (m <= 0) return r <= 0 ? 1 : 0;
  const t = Math.max(0, Math.min(1, 1 - r / m));
  return t * t * (3 - 2 * t);
}

/** フレネル重み（誘電体 F0=0.04）。浅い角度ほど強い（GLSL と同じ式）。 */
export function ssrFresnelWeight(noV) {
  const c = Math.max(0, Math.min(1, Number.isFinite(noV) ? noV : 0));
  return 0.04 + 0.96 * Math.pow(1 - c, 5);
}

/** 距離フェード: maxDistance に近づくほど消す（GLSL と同じ式）。 */
export function ssrDistanceFade(hitDistance, maxDistance) {
  const d = Number.isFinite(hitDistance) ? Math.max(0, hitDistance) : 0;
  const m = clampRange(maxDistance, 1, 200, DEFAULT_SSR_SETTINGS.maxDistance);
  const t = Math.max(0, Math.min(1, 1 - d / m));
  return t * t * (3 - 2 * t);
}

/** 粗さ → SSR テクスチャのミップ段（粗いほどぼける。GLSL 合成と同じ式）。 */
export function ssrRoughnessLod(roughness, maxLod = 4) {
  const r = clampRange(roughness, 0, 1, 0.5);
  const m = Number.isFinite(maxLod) ? Math.max(0, maxLod) : 4;
  return r * r * m;
}
