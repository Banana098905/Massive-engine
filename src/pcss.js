/**
 * R6: PCSS（Percentage-Closer Soft Shadows）の設定と CPU 参照計算。
 *
 * ここは純粋関数だけ。実際の描画は renderer.js / shaders.js が同じ式を
 * GLSL で実行する。式を変えるときは両方を同時に変えること。
 *
 * 仕組み（方向光＝太陽の影と、点光源・スポットのローカル影）:
 * 1. 遮蔽物探索: 影マップの生深度をポアソン円盤16タップで読み、
 *    受け面より手前にある遮蔽物の平均深度を求める。
 * 2. 半影半径: 遮蔽物から受け面までの距離（光方向、ワールド単位）に
 *    光源の見かけの大きさ（lightSize = 光源の角直径のタンジェント近似）を
 *    掛けて半影の半径を決める。物が地面に近いほど影の縁は鋭く、
 *    離れるほど広くぼける（接触影が締まる）。
 * 3. その半径で PCF を行う（手動深度比較）。
 *
 * 有効化（どちらか。ライト側が優先）:
 *   scene.shadowSettings = { softness: 1, darkness: 1,
 *                            pcss: { enabled: true, lightSize: 0.18, maxRadius: 28 } };
 *   new DirectionalLight(color, intensity,
 *     { castShadow: true, shadow: { pcss: { enabled: true, lightSize: 0.3 } } });
 * 点・スポットも同じ形（light.shadow.pcss）で個別に有効化できる。
 * scene.shadowSettings.pcss は影を持つ全光源へ効き、ライト側が優先。
 * 既定は OFF で、従来の固定半径 PCF と完全同一（互換維持）。
 *
 * 正直な制限（偽装しない。PARTIAL）:
 * - 点・スポットは透視投影の深度を距離へ戻して半影半径を決める近似。
 *   距離は光源の正面方向の距離で、面の端では斜め距離とずれる。
 *   遮蔽物探索はタイル内だけ（隣タイルへは出ない）で、半径は
 *   maxRadius（タイルのテクセル）で頭打ちになる。
 * - 遮蔽物探索は16タップの近似。小さい遮蔽物はタップの間を抜けて
 *   光が漏れることがある。半径は maxRadius（テクセル）で頭打ちになる。
 * - 深度は直交投影の線形深度として扱う（方向光なので正しい）。
 *   受け面位置は法線バイアス適用後の近似。
 * - WebGPU バックエンドは未対応。
 * - 実描画・実GPUは未確認（NOT VERIFIED）。
 */
import { clampRange } from './transparent.js';

export const DEFAULT_PCSS_SETTINGS = Object.freeze({
  enabled: false,
  // 光源の見かけの直径（角直径のタンジェント近似）。実際の太陽は約0.0093。
  // 既定0.18は見て分かる大きさの芸術的設定。0で点光源（鋭い影）。
  lightSize: 0.18,
  maxRadius: 28, // 半影半径の上限（影マップのテクセル数）
  minRadius: 1   // 半影半径の下限（テクセル）。接触部でも最低限なめらかにする
});

export const PCSS_STATUS = Object.freeze({
  implementation: 'PARTIAL',
  verified: 'NOT VERIFIED',
  note: '方向光+点/スポットの遮蔽距離依存PCSS（遮蔽物探索16タップ+可変半径PCF）。点/スポットは透視深度→距離換算の近似。実描画・実GPUは未確認。'
});

/** 範囲外はクランプ、非有限は既定値へ戻す（例外は投げない）。true は有効化の略記。 */
export function normalizePcssSettings(o = {}) {
  const d = DEFAULT_PCSS_SETTINGS;
  if (o === true) o = { enabled: true };
  const src = o && typeof o === 'object' ? o : {};
  return {
    enabled: src.enabled === undefined ? d.enabled : !!src.enabled,
    lightSize: clampRange(src.lightSize, 0, 1, d.lightSize),
    maxRadius: clampRange(src.maxRadius, 1, 64, d.maxRadius),
    minRadius: clampRange(src.minRadius, 0, 8, d.minRadius)
  };
}

/**
 * scene.shadowSettings.pcss と light.shadow.pcss を合成する（ライト側が優先）。
 * どちらも無ければ既定（OFF）。片方だけの指定でも有効化できる。
 */
export function resolvePcssSettings(sceneShadowSettings, lightShadow) {
  const a = sceneShadowSettings && typeof sceneShadowSettings === 'object' ? sceneShadowSettings.pcss : undefined;
  const b = lightShadow && typeof lightShadow === 'object' ? lightShadow.pcss : undefined;
  if (a === undefined && b === undefined) return normalizePcssSettings();
  const base = a === true ? { enabled: true } : (a && typeof a === 'object' ? a : {});
  const over = b === true ? { enabled: true } : (b && typeof b === 'object' ? b : {});
  return normalizePcssSettings({ ...base, ...over });
}

/**
 * 遮蔽物の平均深度（GLSL の遮蔽物探索と同じ判定）。
 * samples: 影マップ深度の配列（0..1、大きいほど光から遠い）。
 * 受け面より bias 以上手前のものだけを遮蔽物と数える。
 * 遮蔽物が無ければ null（＝完全に照らされている）。
 */
export function pcssBlockerAverage(samples, receiverDepth, bias = 0) {
  if (!samples || !samples.length || !Number.isFinite(receiverDepth)) return null;
  let sum = 0, count = 0;
  for (const d of samples) {
    if (Number.isFinite(d) && d < receiverDepth - bias) { sum += d; count++; }
  }
  return count ? sum / count : null;
}

/**
 * 半影半径（影マップのテクセル数。GLSL と同じ式）。
 * separationWorld: 遮蔽物から受け面までの光方向距離（ワールド単位）。
 * frustumWidthWorld: 影マップが覆うワールド幅（単一は extent*2、カスケードは半径*2）。
 * softness: scene.shadowSettings.softness（ぼけ全体の倍率、既定1）。
 */
export function pcssPenumbraRadiusTexels(o = {}) {
  const s = normalizePcssSettings(o);
  const sep = Number.isFinite(o.separationWorld) ? Math.max(0, o.separationWorld) : 0;
  const width = Number.isFinite(o.frustumWidthWorld) && o.frustumWidthWorld > 0 ? o.frustumWidthWorld : 1;
  const mapSize = Number.isFinite(o.mapSize) && o.mapSize > 0 ? o.mapSize : 2048;
  const softness = Number.isFinite(o.softness) ? Math.max(0, Math.min(4, o.softness)) : 1;
  const radiusWorld = sep * s.lightSize * 0.5;
  const radiusTexels = radiusWorld / width * mapSize * softness;
  return Math.max(Math.min(s.minRadius, s.maxRadius), Math.min(s.maxRadius, radiusTexels));
}

/** 深度差（0..1）→ ワールド距離。直交投影では線形（GLSL と同じ式）。 */
export function pcssSeparationWorld(receiverDepth, blockerDepth, depthRangeWorld) {
  if (![receiverDepth, blockerDepth, depthRangeWorld].every(Number.isFinite)) return 0;
  return Math.max(0, receiverDepth - blockerDepth) * Math.max(0, depthRangeWorld);
}

/**
 * 透視投影の影深度（0..1）→ 光源正面方向の距離（ワールド単位）。
 * 点・スポットのローカル影（near=0.05、far=light.range で描く）の
 * 遮蔽物・受け面距離を求める。GLSL と同じ式。
 */
export function pcssPerspectiveDepthToDistance(depth, near, far) {
  const n = Number.isFinite(near) && near > 0 ? near : 0.05;
  const f = Number.isFinite(far) && far > n ? far : n + 1;
  const d = clampRange(depth, 0, 1, 1);
  return 2 * n * f / (f + n - (d * 2 - 1) * (f - n));
}

/** 距離 distance の位置で影タイルが覆うワールド幅（透視投影）。GLSL と同じ式。 */
export function localShadowFrustumWidth(distance, fovDeg) {
  const dist = Number.isFinite(distance) ? Math.max(0, distance) : 0;
  const fov = clampRange(fovDeg, 1, 179, 90) * Math.PI / 180;
  return 2 * Math.tan(fov / 2) * dist;
}

/**
 * 点・スポットの半影半径（影タイルのテクセル数。GLSL と同じ式）。
 * separationWorld: 遮蔽物から受け面までの光方向距離、
 * receiverDistance: 光源から受け面までの正面距離、fovDeg: タイルの画角
 * （点は面ごと93度、スポットは min(165, angle*2+4) 度）、
 * tileSize: タイルのピクセル数。受け面が遠いほど同じ分離でも
 * テクセル半径は小さくなる（ワールド半径は一定）。
 */
export function pcssLocalPenumbraRadiusTexels(o = {}) {
  const width = localShadowFrustumWidth(o.receiverDistance, o.fovDeg);
  return pcssPenumbraRadiusTexels({
    ...o,
    frustumWidthWorld: width > 0 ? width : 1,
    mapSize: Number.isFinite(o.tileSize) && o.tileSize > 0 ? o.tileSize : 512
  });
}
