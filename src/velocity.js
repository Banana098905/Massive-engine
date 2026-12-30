/**
 * 物体速度バッファの設定と CPU 参照計算（TAA / モーションブラー用）。
 *
 * ここは純粋関数だけ。実際の描画は renderer.js が専用パスで同じ式を
 * GLSL で実行する。式を変えるときは両方を同時に変えること。
 *
 * 仕組み:
 * - 前フレームのモデル行列（剛体変換）と前フレームのカメラ行列
 *   （viewProjection）を保持し、不透明物をもう一度描いて、画素ごとに
 *   画面空間速度 velocity = 現在UV - 前フレームUV（UV/フレーム）を
 *   HDR ターゲット（RGBA16F。RG が速度、B が有効フラグ）へ書く。
 * - TAA の再投影とモーションブラーは、有効な速度がある画素では
 *   カメラ再投影の代わりにこの速度を使う。無い画素（背景・透明物・
 *   初回フレーム等）は従来のカメラ再投影へ戻る。
 * - 有効化は taa.velocityBuffer / motionBlur.velocityBuffer（既定OFF）。
 *   OFF のフレームは速度パス自体を描かず、従来と完全同一。
 * - RGBA16F へ描けない環境では RGBA8 へ符号化して書く
 *   （速度 ±0.5 UV/frame を 0..1 へ写す。階調は粗い。PARTIAL）。
 *
 * 正直な制限（偽装しない。PARTIAL）:
 * - 剛体変換のみ。スキニング・モーフ・Gerstner 波・インスタンスの
 *   spin / 個別行列の変化は速度に入らない（モーフ付きメッシュは
 *   速度を書かずカメラ再投影へ戻る。インスタンスは全体の移動だけ）。
 * - 透明物・alphaTest・線は速度を書かない（背景として扱われ、
 *   カメラ再投影へ戻るため残像が出る場合がある）。
 * - 新しく現れた物・前フレームに無かった物は速度無効（初回フレーム含む）。
 * - WebGPU バックエンドは未対応。
 * - 実描画・実GPUは未確認（NOT VERIFIED）。
 */
import { clampRange } from './transparent.js';

export const VELOCITY_STATUS = Object.freeze({
  implementation: 'PARTIAL',
  verified: 'NOT VERIFIED',
  note: '剛体変換のみの物体速度バッファ（RGBA16F、無ければRGBA8符号化）。スキニング/モーフ/spin/透明物は対象外でカメラ再投影へ戻る。実描画・実GPUは未確認。'
});

/** RGBA8 符号化で表せる速度の上限（UV/フレーム）。これを超えると飽和する。 */
export const VELOCITY_ENCODE_MAX = 0.5;

function finite2(v) {
  return Array.isArray(v) && v.length >= 2 && Number.isFinite(v[0]) && Number.isFinite(v[1])
    ? [v[0], v[1]] : [0, 0];
}

/**
 * 速度（UV/フレーム）をバッファへ書く値へ符号化する（GLSL と同じ式）。
 * float=true: [vx, vy, valid, 1] をそのまま。false: RGBA8 用に
 * vx,vy を ±VELOCITY_ENCODE_MAX → 0..1 へ写す。valid は 0/1。
 */
export function encodeVelocity(velocity, valid = true, float = true) {
  const [vx, vy] = finite2(velocity);
  const b = valid ? 1 : 0;
  if (float) return [vx, vy, b, 1];
  const enc = v => clampRange(v / (2 * VELOCITY_ENCODE_MAX) + 0.5, 0, 1, 0.5);
  return [enc(vx), enc(vy), b, 1];
}

/** バッファから読んだ値を速度へ復号する。戻り値 { velocity:[vx,vy], valid }。 */
export function decodeVelocity(stored, float = true) {
  const s = Array.isArray(stored) ? stored : [0, 0, 0, 1];
  const valid = Number.isFinite(s[2]) && s[2] > 0.5;
  if (float) {
    const [vx, vy] = finite2(s);
    return { velocity: valid ? [vx, vy] : [0, 0], valid };
  }
  const dec = v => (clampRange(v, 0, 1, 0.5) - 0.5) * 2 * VELOCITY_ENCODE_MAX;
  return { velocity: valid ? [dec(s[0]), dec(s[1])] : [0, 0], valid };
}

/**
 * クリップ座標（現在・前フレーム）から画面空間速度を求める（GLSL と同じ式）。
 * どちらかがカメラ後方（w<=0）なら null（速度無効）。
 */
export function velocityFromClip(currentClip, prevClip) {
  if (!currentClip || !prevClip) return null;
  const cw = currentClip[3], pw = prevClip[3];
  if (!Number.isFinite(cw) || !Number.isFinite(pw) || cw <= 0 || pw <= 0) return null;
  const cu = currentClip[0] / cw * 0.5 + 0.5, cv = currentClip[1] / cw * 0.5 + 0.5;
  const pu = prevClip[0] / pw * 0.5 + 0.5, pv = prevClip[1] / pw * 0.5 + 0.5;
  if (![cu, cv, pu, pv].every(Number.isFinite)) return null;
  return [cu - pu, cv - pv];
}

/** 現在UVと速度から前フレームUV（履歴の再投影先）を求める。 */
export function reprojectUv(uv, velocity) {
  const [u, v] = finite2(uv), [vx, vy] = finite2(velocity);
  return [u - vx, v - vy];
}

/** 速度（UV/フレーム）をピクセル/フレームへ換算する。 */
export function velocityPx(velocity, width, height) {
  const [vx, vy] = finite2(velocity);
  const w = Number.isFinite(width) && width > 0 ? width : 1;
  const h = Number.isFinite(height) && height > 0 ? height : 1;
  return Math.hypot(vx * w, vy * h);
}

/**
 * 行列（列優先16要素）で点 [x,y,z] を変換してクリップ座標を返す。
 * 速度パスの頂点計算（現在/前フレームのモデル行列 + VP）の CPU 参照。
 */
export function clipPosition(viewProjection, model, point) {
  const [x, y, z] = point;
  const wx = model[0] * x + model[4] * y + model[8] * z + model[12];
  const wy = model[1] * x + model[5] * y + model[9] * z + model[13];
  const wz = model[2] * x + model[6] * y + model[10] * z + model[14];
  const ww = model[3] * x + model[7] * y + model[11] * z + model[15];
  const m = viewProjection;
  return [
    m[0] * wx + m[4] * wy + m[8] * wz + m[12] * ww,
    m[1] * wx + m[5] * wy + m[9] * wz + m[13] * ww,
    m[2] * wx + m[6] * wy + m[10] * wz + m[14] * ww,
    m[3] * wx + m[7] * wy + m[11] * wz + m[15] * ww
  ];
}
