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
 *
 * 既存の代替表現との関係（置き換えの入口）:
 * - FogVolumeSystem（局所霧シェル + 加算シャフト）と FogSystem（距離・高さ霧）
 *   は消していない。ただし本レイマーチと同時に有効化すると霧が二重に
 *   濃くなる。レイマーチ有効時はそちらを切るのが正しい使い方で、
 *   将来の置き換えはこの入口（postProcessing 'volumetric'）へ寄せる。
 *
 * 正直な制限（偽装しない。PARTIAL）:
 * - 単一散乱のみ。多重散乱・雲の中の光輸送は近似（ambientIntensity の
 *   一様な環境散乱で代用）で、厚い雲の底の暗さ等は再現しない。
 * - 遮蔽は方向光の影マップ1枚（CSM 時は先頭カスケード）だけ。
 *   影マップの範囲外は遮蔽なし（光が漏れる）。点光源・スポットの
 *   体積光は無い。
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
  shadowBias: 0.002
});

export const VOLUMETRIC_STATUS = Object.freeze({
  implementation: 'PARTIAL',
  verified: 'NOT VERIFIED',
  note: '深度レイマーチの単一散乱（高度霧+雲スラブ+水中、影マップ遮蔽付き光の筋）。多重散乱なし、遮蔽は方向光の影1枚のみ、低解像度積分。実描画・実GPUは未確認。'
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
    shadowBias: clampRange(src.shadowBias, 0, 0.05, d.shadowBias)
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
 * 1本のレイの積分（CPU参照。GLSL のレイマーチと同じ式）。
 * origin / direction: ワールド座標と単位方向。distance: 表面までの距離
 * （maxDistance で打ち切る）。sunDirection: 太陽へ向かう単位ベクトル、
 * sunColor: 方向光の色×強さ。shadowAt(point) は 0（遮蔽）..1（日向）、
 * noiseAt(point) は雲用ノイズ 0..1。どちらも省略可。
 * 戻り値 { transmittance: [r,g,b], inscatter: [r,g,b] } で、
 * 合成は scene * transmittance + inscatter（トーンマップ前）。
 */
export function integrateVolumetricRay(origin, direction, distance, settings = {}, sun = {}, shadowAt = null, noiseAt = null) {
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
    let extinction, absorption, scatterColor;
    if (under) {
      extinction = s.underwaterDensity;
      absorption = VOLUMETRIC_WATER_ABSORPTION.map(a => extinction * a);
      scatterColor = s.underwaterColor;
    } else {
      const fog = heightFogDensity(p[1], s);
      const cloud = cloudSlabDensity(p[1], s, noiseAt ? noiseAt(p) : 0.5);
      extinction = fog + cloud;
      absorption = [extinction, extinction, extinction];
      scatterColor = extinction > 0
        ? [0, 1, 2].map(k => (s.fogColor[k] * fog + s.cloudColor[k] * cloud) / extinction)
        : s.fogColor;
    }
    if (extinction <= 0) continue;
    const shadow = shadowAt ? clampRange(shadowAt(p), 0, 1, 1) : 1;
    for (let k = 0; k < 3; k++) {
      const radiance = scatterColor[k] * s.ambientIntensity
        + sunColor[k] * s.sunIntensity * phase * shadow;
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
