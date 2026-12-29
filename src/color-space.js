/**
 * R3: リニア色空間（sRGB 入出力）。
 *
 * 従来（'legacy'、既定）は sRGB 表示値をそのまま照明計算に使う表示値系。
 * 'linear' では、作者が指定した色（マテリアル色・ライト色・背景・霧・
 * カラーテクスチャ・頂点色）を sRGB とみなしてリニアへデコードしてから
 * 照明し、最後にポストパスで sRGB へエンコードして出力する。
 * 光の足し算・反射・ブルーム・トーンマッピングが物理的に正しい空間で
 * 行われるため、中間調と彩度の高い色、映り込み（R1/R2）の色が変わる。
 *
 * 変換は IEC 61966-2-1 の区分線形関数（いわゆるガンマ2.2近似ではない）。
 */

export const COLOR_SPACE_MODES = Object.freeze(['legacy', 'linear']);

export const COLOR_SPACE_STATUS = Object.freeze({
  legacy: 'IMPLEMENTED（既定・従来互換。表示値のまま照明する）',
  linear: 'IMPLEMENTED（WebGL2。入力デコード + HDR経路 + 出力エンコード）',
  webgpu: 'NOT IMPLEMENTED（WebGPUバックエンドは従来経路のまま）',
  textureFiltering: 'PARTIAL（テクスチャはシェーダでデコードするため、補間とミップ生成はsRGB値のまま行われる）',
  surfaceConstants: 'PARTIAL（水・ガラス・鏡シェーダ内の固定色定数は未変換。R4で扱う）',
});

/**
 * 色空間指定を正規化する。
 * 'legacy' | 'linear' | true（=linear）| false/null/undefined（=legacy）。
 * 不明な文字列は RangeError（黙って legacy に落とさない）。
 */
export function normalizeColorSpace(value) {
  if (value === undefined || value === null || value === false || value === 'legacy') return 'legacy';
  if (value === true || value === 'linear') return 'linear';
  throw new RangeError(`colorSpace は ${COLOR_SPACE_MODES.join(' / ')} のいずれかです（受け取った値: ${String(value)}）`);
}

/** sRGB 1成分 → リニア。負値は符号を保って延長する（HDR色の安全側）。 */
export function srgbToLinearValue(c) {
  const a = Math.abs(c);
  const v = a <= 0.04045 ? a / 12.92 : Math.pow((a + 0.055) / 1.055, 2.4);
  return c < 0 ? -v : v;
}

/** リニア 1成分 → sRGB。負値は符号を保って延長する。 */
export function linearToSrgbValue(c) {
  const a = Math.abs(c);
  const v = a <= 0.0031308 ? a * 12.92 : 1.055 * Math.pow(a, 1 / 2.4) - 0.055;
  return c < 0 ? -v : v;
}

/** [r,g,b] sRGB → リニア。out を渡すとそこへ書く。 */
export function srgbToLinearRGB(rgb, out = [0, 0, 0]) {
  out[0] = srgbToLinearValue(rgb[0]);
  out[1] = srgbToLinearValue(rgb[1]);
  out[2] = srgbToLinearValue(rgb[2]);
  return out;
}

/** [r,g,b] リニア → sRGB。out を渡すとそこへ書く。 */
export function linearToSrgbRGB(rgb, out = [0, 0, 0]) {
  out[0] = linearToSrgbValue(rgb[0]);
  out[1] = linearToSrgbValue(rgb[1]);
  out[2] = linearToSrgbValue(rgb[2]);
  return out;
}

/**
 * シェーダ側の変換関数（CPU 側と同式）。
 * メインシェーダは入力デコード、ポストパスは出力エンコードに使う。
 */
export const SRGB_DECODE_GLSL = `
vec3 meSrgbToLinear(vec3 c){
  vec3 a = abs(c);
  vec3 v = mix(a / 12.92, pow((a + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), a));
  return sign(c) * v;
}`;

export const SRGB_ENCODE_GLSL = `
vec3 meLinearToSrgb(vec3 c){
  vec3 a = abs(c);
  vec3 v = mix(a * 12.92, 1.055 * pow(a, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), a));
  return sign(c) * v;
}`;
