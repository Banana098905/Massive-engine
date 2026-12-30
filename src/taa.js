/**
 * R7: 時間的アンチエイリアス（TAA）の設定と CPU 参照計算。
 *
 * ここは純粋関数だけ。実際の描画は renderer.js が同じ式を GLSL で実行する
 * （投影ジッタ + 履歴バッファ2枚のピンポン + 深度からのカメラ再投影 +
 * 近傍分散クリッピング）。式を変えるときは両方を同時に変えること。
 *
 * 仕組み:
 * - 毎フレーム投影を Halton(2,3) 列でサブピクセルずらして描く（ジッタ）。
 * - 前フレームの蓄積結果（履歴）を深度から復元したワールド座標で
 *   再投影し、現在の色と混ぜる。静止時は最大 historyWeight まで履歴を使う。
 * - ゴースト対策: 現在フレーム近傍3x3の平均±gamma*標準偏差へ履歴を
 *   クリッピング（分散クリッピング）し、画面速度が大きい画素ほど
 *   履歴の重みを下げる。再投影先が画面外なら履歴を使わない。
 * - 解決（resolve）はトーンマッピング前のシーン色に対して行う。
 *   SSR 合成・ブルーム・DOF・FXAA 等は解決後の色から計算する
 *   （SSR 自体のノイズは蓄積されない。PARTIAL）。
 *
 * 正直な制限（偽装しない。PARTIAL）:
 * - velocityBuffer（既定OFF）を有効にすると物体速度バッファ
 *   （src/velocity.js、剛体変換のみ）で再投影する。OFF のときは
 *   カメラ運動のみで、動く物体は分散クリッピングと速度重みで
 *   残像を抑える近似（完全には消えない）。
 * - 透明物・水面・パーティクルは深度が背景のものになるため、
 *   再投影がずれて残像が出る場合がある。
 * - MSAA とは併用しない（TAA 有効フレームは MSAA を止める。
 *   ジッタ+履歴がその代替。FXAA との併用は可能だが二重にぼける）。
 * - 履歴は HDR 描画先なら RGBA16F、そうでなければ RGBA8（階調が粗い）。
 * - WebGPU バックエンドは未対応。
 */
import { clampRange } from './transparent.js';

export const DEFAULT_TAA_SETTINGS = Object.freeze({
  enabled: false,
  // 静止時の履歴の重み（0..0.97）。高いほど滑らかだが残像も出やすい。
  historyWeight: 0.9,
  // ジッタの大きさ（1 = ±0.5px の Halton 列そのまま）。
  jitterScale: 1,
  // 分散クリッピングの幅（平均 ± gamma*標準偏差）。
  clampGamma: 1.25,
  // 画面速度（px/frame）がこの値を超えると履歴をほぼ捨てる。
  maxVelocity: 32,
  // 物体速度バッファで再投影する（既定OFFで従来のカメラ再投影と同一）。
  velocityBuffer: false
});

export const TAA_STATUS = Object.freeze({
  implementation: 'PARTIAL',
  verified: 'NOT VERIFIED',
  note: 'ジッタ+履歴+再投影+分散クリッピング。velocityBuffer有効時は剛体のみ物体速度で再投影（既定OFFはカメラ再投影）、MSAAとは併用しない。実描画・実GPUは未確認。'
});

/** 範囲外はクランプ、非有限は既定値へ戻す（例外は投げない）。 */
export function normalizeTaaSettings(o = {}) {
  const d = DEFAULT_TAA_SETTINGS;
  const src = o && typeof o === 'object' ? o : {};
  return {
    enabled: src.enabled === undefined ? d.enabled : !!src.enabled,
    historyWeight: clampRange(src.historyWeight, 0, 0.97, d.historyWeight),
    jitterScale: clampRange(src.jitterScale, 0, 1, d.jitterScale),
    clampGamma: clampRange(src.clampGamma, 0.25, 4, d.clampGamma),
    maxVelocity: clampRange(src.maxVelocity, 1, 256, d.maxVelocity),
    velocityBuffer: src.velocityBuffer === undefined ? d.velocityBuffer : !!src.velocityBuffer
  };
}

/** Halton 列の1成分（底 base、index は1始まり）。決定的。 */
export function halton(index, base) {
  let f = 1, r = 0, i = Math.max(1, Math.floor(index) || 1);
  while (i > 0) { f /= base; r += f * (i % base); i = Math.floor(i / base); }
  return r;
}

export const TAA_JITTER_FRAMES = 16;

/**
 * フレーム frame（0始まり）のジッタ量（ピクセル単位、±0.5px）。
 * Halton(2,3) を16フレームで循環し、中心化する。GLSL ではなく
 * renderer が投影行列へ入れる値そのもの。
 */
export function taaJitter(frame, jitterScale = 1) {
  const s = clampRange(jitterScale, 0, 1, 1);
  const i = ((Math.floor(frame) || 0) % TAA_JITTER_FRAMES + TAA_JITTER_FRAMES) % TAA_JITTER_FRAMES;
  const jx = (halton(i + 1, 2) - 0.5) * s, jy = (halton(i + 1, 3) - 0.5) * s;
  return [jx === 0 ? 0 : jx, jy === 0 ? 0 : jy];
}

/**
 * ジッタを viewProjection 行列（列優先16要素）へ入れた新しい行列を返す。
 * clip.x += jx * clip.w / clip.y += jy * clip.w になるよう、
 * w 行（3,7,11,15）を x 行（0,4,8,12）/ y 行（1,5,9,13）へ足す。
 * jitterPx はピクセル単位、w/h は描画解像度。
 */
export function jitteredViewProjection(vp, jitterPx, w, h) {
  const out = Float64Array.from(vp);
  const jx = 2 * jitterPx[0] / Math.max(1, w), jy = 2 * jitterPx[1] / Math.max(1, h);
  for (let c = 0; c < 4; c++) {
    out[c * 4] += jx * vp[c * 4 + 3];
    out[c * 4 + 1] += jy * vp[c * 4 + 3];
  }
  return out;
}

/**
 * 画面速度（px/frame）に応じた履歴の重み。静止時は base、
 * maxVelocity でほぼ0になる。GLSL と同じ式。
 */
export function taaHistoryWeight(baseWeight, velocityPx, maxVelocity = DEFAULT_TAA_SETTINGS.maxVelocity) {
  const base = clampRange(baseWeight, 0, 0.97, DEFAULT_TAA_SETTINGS.historyWeight);
  const v = Number.isFinite(velocityPx) ? Math.max(0, velocityPx) : 0;
  const m = clampRange(maxVelocity, 1, 256, DEFAULT_TAA_SETTINGS.maxVelocity);
  const t = Math.max(0, Math.min(1, 1 - v / m));
  return base * t * t;
}

/**
 * 近傍サンプル（[r,g,b] の配列）から平均と標準偏差を求め、
 * 履歴色を 平均 ± gamma*標準偏差 へクリッピングする（分散クリッピング）。
 * GLSL と同じ式。
 */
export function taaClampHistory(history, neighbors, gamma = DEFAULT_TAA_SETTINGS.clampGamma) {
  const g = clampRange(gamma, 0.25, 4, DEFAULT_TAA_SETTINGS.clampGamma);
  const n = Math.max(1, neighbors.length);
  const mean = [0, 0, 0], sq = [0, 0, 0];
  for (const c of neighbors) for (let k = 0; k < 3; k++) { mean[k] += c[k]; sq[k] += c[k] * c[k]; }
  const out = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    mean[k] /= n;
    const sd = Math.sqrt(Math.max(0, sq[k] / n - mean[k] * mean[k]));
    out[k] = Math.max(mean[k] - g * sd, Math.min(mean[k] + g * sd, history[k]));
  }
  return out;
}

/**
 * 1画素分の解決（CPU参照）。current / history は [r,g,b]、
 * neighbors は現在フレーム近傍3x3（current を含む）。
 * historyValid が false なら current をそのまま返す。
 */
export function taaResolvePixel(current, history, neighbors, settings = {}, velocityPx = 0, historyValid = true) {
  const s = normalizeTaaSettings(settings);
  if (!historyValid || s.historyWeight <= 0) return [current[0], current[1], current[2]];
  const clamped = taaClampHistory(history, neighbors, s.clampGamma);
  const w = taaHistoryWeight(s.historyWeight, velocityPx, s.maxVelocity);
  return [0, 1, 2].map(k => current[k] * (1 - w) + clamped[k] * w);
}
