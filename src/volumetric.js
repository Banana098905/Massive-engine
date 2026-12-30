/**
 * R8: ボリュメトリクス（レイマーチ霧・雲・水中）の設定と CPU 参照計算。
 *
 * ここは純粋関数だけ。実際の描画は renderer.js が同じ式を GLSL で実行する
 * （深度からレイを伸ばし、解像度を落としたフルスクリーンパスで積分して、
 * トーンマップ前に scene * transmittance + inscatter で合成する）。
 * 式を変えるときは両方を同時に変えること。
 *
 * 仕組み:
 * - 高度フォグ: 密度は fogDensity * exp(-max(y - fogBaseHeight, 0) / fogHeight)。
 *   地面近くで濃く、上へ行くほど薄くなる（朝霧・谷霧の形）。
 * - 雲スラブ: cloudBase 〜 cloudBase+cloudThickness の層の中で、3D ノイズ
 *   （GLSL 側の値ノイズ FBM。CPU 参照は noiseValue を受け取る）で形を作る。
 *   平面雲（CloudSystem）と違い、層の中へ入れる。
 * - 水中: waterLevel より下は水の媒質として扱い、波長ごとの吸収
 *   （赤が先に消える）と水中色の散乱で積分する。カメラが水面下でも、
 *   水面下へ潜る視線でも同じ式で効く（水面そのものの描画は RealisticWater）。
 * - 光の筋（ゴッドレイ）: 方向光（太陽）からの散乱に Henyey-Greenstein
 *   位相関数を掛け、各ステップで影マップを引いて遮蔽を判定する。
 *   影マップが無いフレームは遮蔽なしで積分し、stats.volumetric に出す。
 * - 点光源・スポットの散乱: 距離減衰（表面シェーダと同じ
 *   (1-(d/range)^2)^2）とスポット円錐（penumbra の smoothstep）を
 *   掛け、位相関数は光源ごとの向きで計算する。遮蔽はローカル影
 *   アトラス（点6面+スポット）がある光源だけ。影を持たない光源は
 *   遮蔽なしで散乱する（stats に出す。PARTIAL）。
 *   localLightIntensity 0 で従来（太陽だけ）と同一。
 *
 * 既存の代替表現との関係（置き換えの入口）:
 * - FogVolumeSystem（局所霧シェル + 加算シャフト）と FogSystem（距離・高さ霧）
 *   は消していない。ただし本レイマーチと同時に有効化すると霧が二重に
 *   濃くなる。レイマーチ有効時はそちらを切るのが正しい使い方で、
 *   将来の置き換えはこの入口（postProcessing 'volumetric'）へ寄せる。
 *
 * 正直な制限（偽装しない。PARTIAL）:
 * - 多重散乱は二重散乱までの近似（multiScatter、既定0=単一散乱のみで
 *   従来と同一）。1回散乱した光が層の中で再散乱する分を、層の光学的
 *   厚さから求める再散乱率と等方化した光源で足す。影で欠けた光の筋が
 *   柔らかく埋まり、厚い雲・霧ほど明るくなる。3次以上は幾何級数閉包
 *   （multiScatterOrder=3）。雲内部の完全な光輸送ではない（PARTIAL）。
 * - 太陽の遮蔽は方向光の影マップ1枚（CSM 時は先頭カスケード）だけ。
 *   影マップの範囲外は遮蔽なし（光が漏れる）。点・スポットの遮蔽は
 *   ローカル影アトラスに載った光源（点最大2・スポット最大2）だけ。
 * - 解像度を落として積分するため、細い遮蔽物の縁で光の筋がにじむ。
 *   時間方向の蓄積は無い（TAA の履歴にも入らない。静止時の粒状感は
 *   画面空間ハッシュのジッタで抑える近似）。
 * - ブルームはボリュメトリクス合成前の色から抽出するため、光の筋の
 *   明点は滲まない。DOF / モーションブラー / FXAA も合成前の色を見る。
 * - 透明物の奥の霧は、深度が不透明面のものになるため近似になる。
 * - WebGPU バックエンドは未対応。
 */
import { clampRange } from './transparent.js';

export const VOLUMETRIC_QUALITIES = Object.freeze(['low', 'medium', 'high', 'ultra']);

/** 品質段: レイマーチのステップ数と解像度倍率。 */
export const VOLUMETRIC_QUALITY_PRESETS = Object.freeze({
  low: Object.freeze({ steps: 16, resolutionScale: 0.25 }),
  medium: Object.freeze({ steps: 32, resolutionScale: 0.5 }),
  high: Object.freeze({ steps: 48, resolutionScale: 0.5 }),
  ultra: Object.freeze({ steps: 64, resolutionScale: 1 })
});

export const DEFAULT_VOLUMETRIC_SETTINGS = Object.freeze({
  enabled: false,
  quality: 'medium',
  // 0 = 品質段の値を使う。明示すると品質段より優先する。
  steps: 0,
  resolutionScale: 0,
  // 高度フォグ: 地面付近の消散係数（1/m）と、密度が 1/e になる高さ（m）。
  fogDensity: 0.02,
  fogHeight: 12,
  fogBaseHeight: 0,
  fogColor: Object.freeze([0.75, 0.82, 0.9]),
  // 環境散乱（空からの回り込み）の強さ。単一散乱の多重散乱代用。
  ambientIntensity: 0.35,
  // 太陽散乱の倍率と Henyey-Greenstein の非対称パラメータ g（-0.9..0.9）。
  // g > 0 で太陽方向（前方散乱）が強くなり、光の筋が見える。
  // 位相関数は等方で1になる規約（物理式の4π倍）なので、既定は控えめに0.35。
  sunIntensity: 0.35,
  anisotropy: 0.35,
  // 雲スラブ。coverage 0 で雲なし。
  cloudCoverage: 0,
  cloudBase: 60,
  cloudThickness: 18,
  cloudDensity: 0.08,
  cloudColor: Object.freeze([1, 1, 1]),
  // 水中媒質。waterLevel より下が水。既定は水面 y=0。
  waterLevel: 0,
  underwaterDensity: 0.12,
  underwaterColor: Object.freeze([0.05, 0.25, 0.3]),
  // レイマーチの最大距離（m）。これより遠くは霧の積分を打ち切る。
  maxDistance: 220,
  // 影マップ比較のバイアス（深度 0..1 単位）。
  shadowBias: 0.002,
  // 点光源・スポットの散乱の倍率。0 で従来（太陽だけ）と同一。
  localLightIntensity: 0.35,
  // 点・スポットの届く半径への倍率（light.range * この値）。
  localLightRadiusScale: 1,
  // 散乱に使う点+スポットの上限。0 は品質段の上限（quality.js）に従う。
  maxLocalLights: 0,
  // 二重散乱の強さ。0（既定）で従来の単一散乱と同一。1 が目安の物理量。
  multiScatter: 0,
  // 1=単一のみ 2=二重散乱 3=3次以上を幾何級数閉包で近似。
  // 品質段 low では capPostEffectSettings が2次までに抑える。
  multiScatterOrder: 2
});

/** ボリュメトリクス散乱に使える点+スポットの絶対上限（MAX_POINT 8 + MAX_SPOT 4）。 */
export const MAX_VOLUMETRIC_LOCAL_LIGHTS = 12;

export const VOLUMETRIC_STATUS = Object.freeze({
  implementation: 'PARTIAL',
  verified: 'NOT VERIFIED',
  note: '深度レイマーチの単一散乱+二重散乱近似（高度霧+雲スラブ+水中、太陽+点/スポット散乱、影遮蔽付き光の筋）。multiScatter=0で単一散乱のみ。3次以上は幾何級数閉包、点/スポット遮蔽は影アトラスに載った光源のみ、低解像度積分。実描画・実GPUは未確認。'
});

/** 水中の波長別吸収の相対係数（赤・緑・青）。赤が先に消える。GLSL と同じ値。 */
export const VOLUMETRIC_WATER_ABSORPTION = Object.freeze([1.8, 0.75, 0.45]);

function colorOf(v, d) {
  if (!Array.isArray(v) || v.length !== 3) return [d[0], d[1], d[2]];
  return [clampRange(v[0], 0, 4, d[0]), clampRange(v[1], 0, 4, d[1]), clampRange(v[2], 0, 4, d[2])];
}

export function volumetricQualityPreset(quality) {
  return VOLUMETRIC_QUALITY_PRESETS[quality] || VOLUMETRIC_QUALITY_PRESETS.medium;
}

/**
 * 範囲外はクランプ、非有限は既定値へ戻す（例外は投げない）。
 * steps / resolutionScale は 0（または未指定）で品質段の値へ解決する。
 */
export function normalizeVolumetricSettings(o = {}) {
  const d = DEFAULT_VOLUMETRIC_SETTINGS;
  const src = o && typeof o === 'object' ? o : {};
  const quality = VOLUMETRIC_QUALITIES.includes(src.quality) ? src.quality : d.quality;
  const preset = volumetricQualityPreset(quality);
  const stepsIn = Number.isFinite(src.steps) ? Math.round(src.steps) : 0;
  const scaleIn = Number.isFinite(src.resolutionScale) ? src.resolutionScale : 0;
  return {
    enabled: src.enabled === undefined ? d.enabled : !!src.enabled,
    quality,
    steps: stepsIn > 0 ? Math.max(4, Math.min(128, stepsIn)) : preset.steps,
    resolutionScale: scaleIn > 0 ? clampRange(scaleIn, 0.125, 1, preset.resolutionScale) : preset.resolutionScale,
    fogDensity: clampRange(src.fogDensity, 0, 0.5, d.fogDensity),
    fogHeight: clampRange(src.fogHeight, 0.5, 500, d.fogHeight),
    fogBaseHeight: clampRange(src.fogBaseHeight, -1000, 5000, d.fogBaseHeight),
    fogColor: colorOf(src.fogColor, d.fogColor),
    ambientIntensity: clampRange(src.ambientIntensity, 0, 4, d.ambientIntensity),
    sunIntensity: clampRange(src.sunIntensity, 0, 8, d.sunIntensity),
    anisotropy: clampRange(src.anisotropy, -0.9, 0.9, d.anisotropy),
    cloudCoverage: clampRange(src.cloudCoverage, 0, 1, d.cloudCoverage),
    cloudBase: clampRange(src.cloudBase, -500, 5000, d.cloudBase),
    cloudThickness: clampRange(src.cloudThickness, 0.5, 1000, d.cloudThickness),
    cloudDensity: clampRange(src.cloudDensity, 0, 2, d.cloudDensity),
    cloudColor: colorOf(src.cloudColor, d.cloudColor),
    waterLevel: clampRange(src.waterLevel, -10000, 10000, d.waterLevel),
    underwaterDensity: clampRange(src.underwaterDensity, 0, 2, d.underwaterDensity),
    underwaterColor: colorOf(src.underwaterColor, d.underwaterColor),
    maxDistance: clampRange(src.maxDistance, 1, 5000, d.maxDistance),
    shadowBias: clampRange(src.shadowBias, 0, 0.05, d.shadowBias),
    localLightIntensity: clampRange(src.localLightIntensity, 0, 8, d.localLightIntensity),
    localLightRadiusScale: clampRange(src.localLightRadiusScale, 0, 4, d.localLightRadiusScale),
    maxLocalLights: Number.isFinite(src.maxLocalLights)
      ? Math.max(0, Math.min(MAX_VOLUMETRIC_LOCAL_LIGHTS, Math.round(src.maxLocalLights))) : d.maxLocalLights,
    multiScatter: clampRange(src.multiScatter, 0, 2, d.multiScatter),
    multiScatterOrder: Number.isFinite(src.multiScatterOrder)
      ? Math.max(1, Math.min(3, Math.round(src.multiScatterOrder))) : d.multiScatterOrder
  };
}

/**
 * Henyey-Greenstein 位相関数。慣例として 4π 倍し、等方散乱（g=0）で 1。
 * cosTheta は「視線方向」と「太陽へ向かう方向」の内積
 * （太陽を見るとき 1 = 前方散乱）。GLSL と同じ式。
 */
export function henyeyGreenstein(cosTheta, g) {
  const c = clampRange(cosTheta, -1, 1, 0);
  const gg = clampRange(g, -0.9, 0.9, 0);
  const denom = 1 + gg * gg - 2 * gg * c;
  return (1 - gg * gg) / Math.pow(Math.max(denom, 1e-6), 1.5);
}

/** 高度フォグの密度（消散係数 1/m）。fogBaseHeight 以下では一定。GLSL と同じ式。 */
export function heightFogDensity(y, settings = {}) {
  const s = normalizeVolumetricSettings(settings);
  const yy = Number.isFinite(y) ? y : 0;
  return s.fogDensity * Math.exp(-Math.max(yy - s.fogBaseHeight, 0) / s.fogHeight);
}

const smoothstep = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * 雲スラブの密度（消散係数 1/m）。noiseValue は 0..1 の 3D ノイズ値
 * （GLSL 側は値ノイズ FBM で作る。CPU 参照は値を受け取る）。
 * 縁は縦方向プロファイルと coverage のしきい値でなめらかに消す。GLSL と同じ式。
 */
export function cloudSlabDensity(y, settings = {}, noiseValue = 0.5) {
  const s = normalizeVolumetricSettings(settings);
  if (s.cloudCoverage <= 0 || s.cloudDensity <= 0) return 0;
  const yy = Number.isFinite(y) ? y : 0;
  const h = (yy - s.cloudBase) / s.cloudThickness;
  if (h <= 0 || h >= 1) return 0;
  const profile = smoothstep(0, 0.25, h) * smoothstep(1, 0.75, h);
  const n = clampRange(noiseValue, 0, 1, 0.5);
  const shaped = smoothstep(1 - s.cloudCoverage - 0.2, 1 - s.cloudCoverage + 0.2, n);
  return s.cloudDensity * profile * shaped;
}

/** 水中媒質の密度（消散係数 1/m）。waterLevel より下だけ水。GLSL と同じ判定。 */
export function underwaterDensityAt(y, settings = {}) {
  const s = normalizeVolumetricSettings(settings);
  const yy = Number.isFinite(y) ? y : 0;
  return yy < s.waterLevel ? s.underwaterDensity : 0;
}

/**
 * その高さの媒質の消散係数（1/m）。水面下は水、それ以外は霧+雲。
 * noiseValue は雲の形用。GLSL のステップ内判定と同じ。
 */
export function volumetricDensityAt(y, settings = {}, noiseValue = 0.5) {
  const s = normalizeVolumetricSettings(settings);
  const yy = Number.isFinite(y) ? y : 0;
  if (yy < s.waterLevel) return s.underwaterDensity;
  return heightFogDensity(yy, s) + cloudSlabDensity(yy, s, noiseValue);
}

/** 光学的厚さ → 透過率（Beer-Lambert）。 */
export function volumetricTransmittance(opticalDepth) {
  const od = Number.isFinite(opticalDepth) ? Math.max(0, opticalDepth) : 0;
  return Math.exp(-od);
}

/** 水中を distance 進んだときの波長別透過率 [r,g,b]。赤が先に消える。GLSL と同じ式。 */
export function underwaterTransmittance(distance, density = DEFAULT_VOLUMETRIC_SETTINGS.underwaterDensity) {
  const dist = Number.isFinite(distance) ? Math.max(0, distance) : 0;
  const d = clampRange(density, 0, 2, DEFAULT_VOLUMETRIC_SETTINGS.underwaterDensity);
  return VOLUMETRIC_WATER_ABSORPTION.map(a => Math.exp(-d * a * dist));
}

/**
 * 点・スポットの距離減衰（表面シェーダと同じ式。GLSL と同じ）。
 * range の外は 0、光源位置で 1。
 */
export function localLightAttenuation(distance, range) {
  const d = Number.isFinite(distance) ? Math.max(0, distance) : 0;
  const r = Number.isFinite(range) && range > 0 ? range : 0;
  if (r <= 0) return 0;
  const w = clampRange(1 - (d * d) / (r * r), 0, 1, 0);
  return w * w;
}

/**
 * スポット円錐の係数（表面シェーダと同じ smoothstep。GLSL と同じ）。
 * cosAngle は「光源から点への向き」とスポット方向の内積。
 * cosOuter（外側半角の cos）以下で 0、cosInner 以上で 1。
 */
export function spotConeFactor(cosAngle, cosOuter, cosInner) {
  const c = clampRange(cosAngle, -1, 1, -1);
  const outer = clampRange(cosOuter, -1, 1, 0);
  const inner = Math.max(outer + 1e-4, clampRange(cosInner, -1, 1, 1));
  return smoothstep(outer, inner, c);
}

/**
 * 点・スポット1灯が点 p へ届ける散乱放射（位相関数込み、遮蔽は別）。
 * light: { position:[x,y,z], color:[r,g,b], range,
 *          direction?:[x,y,z]（スポットの進行方向）, cosOuter?, cosInner? }
 * viewDirection: カメラから p へ向かう単位方向。
 * 戻り値 [r,g,b]。localLightIntensity / radiusScale は settings から。
 * GLSL のローカル散乱と同じ式。
 */
export function localLightScatter(point, viewDirection, light, settings = {}) {
  const s = normalizeVolumetricSettings(settings);
  if (s.localLightIntensity <= 0 || !light || !Array.isArray(light.position)) return [0, 0, 0];
  const dx = light.position[0] - point[0], dy = light.position[1] - point[1], dz = light.position[2] - point[2];
  const dist = Math.hypot(dx, dy, dz);
  const range = (Number.isFinite(light.range) ? light.range : 0) * s.localLightRadiusScale;
  const att = localLightAttenuation(dist, range);
  if (att <= 0 || dist <= 1e-6) return [0, 0, 0];
  const toLight = [dx / dist, dy / dist, dz / dist];
  let cone = 1;
  if (Array.isArray(light.direction)) {
    const dl = Math.hypot(light.direction[0], light.direction[1], light.direction[2]) || 1;
    const cosAngle = -(toLight[0] * light.direction[0] + toLight[1] * light.direction[1]
      + toLight[2] * light.direction[2]) / dl;
    cone = spotConeFactor(cosAngle, light.cosOuter ?? 0, light.cosInner ?? 1);
    if (cone <= 0) return [0, 0, 0];
  }
  const vl = Math.hypot(viewDirection[0], viewDirection[1], viewDirection[2]) || 1;
  const cosTheta = (viewDirection[0] * toLight[0] + viewDirection[1] * toLight[1]
    + viewDirection[2] * toLight[2]) / vl;
  const phase = henyeyGreenstein(cosTheta, s.anisotropy);
  const color = Array.isArray(light.color) ? light.color : [0, 0, 0];
  const k = s.localLightIntensity * att * cone * phase;
  return [color[0] * k, color[1] * k, color[2] * k];
}

/**
 * 二重散乱の再散乱率。層の光学的厚さ tau = 消散係数 × 特性厚さから、
 * 1回散乱した光が層を出る前にもう一度散る割合を
 * albedo * (1 - exp(-tau)) とする。薄い層では0に近づき、厚い層では
 * albedo に近づく。order=3 では幾何級数閉包 factor/(1-0.5*factor) で
 * 3次以上をまとめて近似する（PARTIAL）。order<2 では0。GLSL と同じ式。
 */
export function volumetricMultiScatterFactor(extinction, thickness, albedo = 0.92, order = 2) {
  if (order < 2) return 0;
  const ext = Number.isFinite(extinction) ? Math.max(0, extinction) : 0;
  const th = Number.isFinite(thickness) ? Math.max(0, thickness) : 0;
  const alb = clampRange(albedo, 0, 1, 0.92);
  const rescatter = alb * (1 - Math.exp(-ext * th));
  return order >= 3 ? rescatter / (1 - 0.5 * rescatter) : rescatter;
}

/**
 * 二重散乱の光源項 [r,g,b]（等方化した直接光 × 再散乱率 × 強さ）。
 * 太陽項は位相関数を等方（1）へ均し、影は再散乱率に応じて部分的に
 * 埋まる（shadowFill: 影の中にも周囲から散った光が回り込む）。
 * ambientIntensity の環境散乱は既に拡散光なので二重に数えない。
 * multiScatter=0 または order=1 では [0,0,0]（従来と同一）。GLSL と同式。
 */
export function volumetricMultiScatterSource({
  extinction = 0, thickness = 0, albedo = 0.92, shadow = 1,
  sunColor = [0, 0, 0], localRadiance = [0, 0, 0],
  settings = {},
} = {}) {
  const s = normalizeVolumetricSettings(settings);
  if (s.multiScatter <= 0 || s.multiScatterOrder < 2) return [0, 0, 0];
  const factor = volumetricMultiScatterFactor(extinction, thickness, albedo, s.multiScatterOrder);
  if (factor <= 0) return [0, 0, 0];
  const sh = clampRange(shadow, 0, 1, 1);
  const shadowFill = sh + (1 - sh) * 0.65 * Math.min(factor, 1);
  const k = s.multiScatter * factor;
  return [0, 1, 2].map(i => k * (sunColor[i] * s.sunIntensity * shadowFill + localRadiance[i]));
}

/**
 * 1本のレイの積分（CPU参照。GLSL のレイマーチと同じ式）。
 * origin / direction: ワールド座標と単位方向。distance: 表面までの距離
 * （maxDistance で打ち切る）。sunDirection: 太陽へ向かう単位ベクトル、
 * sunColor: 方向光の色×強さ。shadowAt(point) は 0（遮蔽）..1（日向）、
 * noiseAt(point) は雲用ノイズ 0..1。どちらも省略可。
 * sun.localLights は点・スポットの配列（localLightScatter 参照）。
 * localShadowAt(index, point) はその光源の遮蔽 0..1（省略時は遮蔽なし）。
 * 戻り値 { transmittance: [r,g,b], inscatter: [r,g,b] } で、
 * 合成は scene * transmittance + inscatter（トーンマップ前）。
 */
export function integrateVolumetricRay(origin, direction, distance, settings = {}, sun = {}, shadowAt = null, noiseAt = null, localShadowAt = null) {
  const s = normalizeVolumetricSettings(settings);
  const dl = Math.hypot(direction[0], direction[1], direction[2]) || 1;
  const dir = [direction[0] / dl, direction[1] / dl, direction[2] / dl];
  const march = Math.min(Number.isFinite(distance) ? Math.max(0, distance) : 0, s.maxDistance);
  const sunDir = sun && Array.isArray(sun.direction) ? sun.direction : [0, 1, 0];
  const sl = Math.hypot(sunDir[0], sunDir[1], sunDir[2]) || 1;
  const sunColor = sun && Array.isArray(sun.color) ? sun.color : [0, 0, 0];
  const cosTheta = (dir[0] * sunDir[0] + dir[1] * sunDir[1] + dir[2] * sunDir[2]) / sl;
  const phase = henyeyGreenstein(cosTheta, s.anisotropy);
  const steps = s.steps, dt = march / steps;
  const T = [1, 1, 1], L = [0, 0, 0];
  if (march <= 0) return { transmittance: T, inscatter: L };
  for (let i = 0; i < steps; i++) {
    const t = (i + 0.5) * dt;
    const p = [origin[0] + dir[0] * t, origin[1] + dir[1] * t, origin[2] + dir[2] * t];
    const under = p[1] < s.waterLevel;
    let extinction, absorption, scatterColor, msThickness, msAlbedo;
    if (under) {
      extinction = s.underwaterDensity;
      absorption = VOLUMETRIC_WATER_ABSORPTION.map(a => extinction * a);
      scatterColor = s.underwaterColor;
      msThickness = 8; msAlbedo = 0.55; // 水中は吸収が強く再散乱は弱い
    } else {
      const fog = heightFogDensity(p[1], s);
      const cloud = cloudSlabDensity(p[1], s, noiseAt ? noiseAt(p) : 0.5);
      extinction = fog + cloud;
      absorption = [extinction, extinction, extinction];
      scatterColor = extinction > 0
        ? [0, 1, 2].map(k => (s.fogColor[k] * fog + s.cloudColor[k] * cloud) / extinction)
        : s.fogColor;
      // 特性厚さ: 層から脱出するまでの平均光路。等方方向では垂直厚より
      // 長くなるため、霧はスケールハイト×3、雲はスラブ厚×2を密度比で混ぜる
      msThickness = extinction > 0
        ? (fog * s.fogHeight * 3 + cloud * s.cloudThickness * 2) / extinction : s.fogHeight * 3;
      msAlbedo = 0.92;
    }
    if (extinction <= 0) continue;
    const shadow = shadowAt ? clampRange(shadowAt(p), 0, 1, 1) : 1;
    const local = [0, 0, 0];
    const localLights = sun && Array.isArray(sun.localLights) ? sun.localLights : [];
    const localCount = Math.min(localLights.length,
      s.maxLocalLights > 0 ? s.maxLocalLights : MAX_VOLUMETRIC_LOCAL_LIGHTS);
    for (let li = 0; li < localCount; li++) {
      const ls = localShadowAt ? clampRange(localShadowAt(li, p), 0, 1, 1) : 1;
      if (ls <= 0) continue;
      const scat = localLightScatter(p, dir, localLights[li], s);
      for (let k = 0; k < 3; k++) local[k] += scat[k] * ls;
    }
    const multi = volumetricMultiScatterSource({
      extinction, thickness: msThickness, albedo: msAlbedo, shadow,
      sunColor, localRadiance: local, settings: s,
    });
    for (let k = 0; k < 3; k++) {
      const radiance = scatterColor[k] * s.ambientIntensity
        + sunColor[k] * s.sunIntensity * phase * shadow + local[k] + multi[k];
      const segT = Math.exp(-absorption[k] * dt);
      // 区間内の解析積分: L += T * R * (散乱/消散) * (1 - segT)
      const ratio = absorption[k] > 0 ? extinction / absorption[k] : 1;
      L[k] += T[k] * radiance * ratio * (1 - segT);
      T[k] *= segT;
    }
    if (Math.max(T[0], T[1], T[2]) < 0.003) break;
  }
  return { transmittance: T, inscatter: L };
}
