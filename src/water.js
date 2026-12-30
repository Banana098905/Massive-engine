import { Material } from './material.js';
import { WaterSystem } from './environment.js';
import { clamp01, clampRange, fresnelSchlick, fresnelFromIOR } from './transparent.js';
import { parseColor } from './util.js';

/**
 * R4: 水の本物化。
 * - Gerstner波（頂点シェーダで変位＋解析法線。CPUの gerstnerSample と同式）
 * - シーンデプスによる水深色・岸泡（renderer が深度テクスチャを渡す。
 *   無い場合は従来の岸距離プロキシへ戻る = PARTIAL）
 * - Beer-Lambert 吸収（波長ごとの減衰）で水底の見え方を決める
 * - 海/湖/川/池プリセット（性質の違いを設定値として持つ）
 * 数値はすべて直接入力可能（範囲でクランプ）。既定は従来互換寄りで、
 * プリセットや gerstnerStrength=0 で従来の法線波だけにも戻せる。
 */
export const WATER_PRESETS = Object.freeze({
  sea: Object.freeze({
    label: '海', gerstnerStrength: 1, steepness: 0.85, waveAmplitude: 0.16, waveLength: 14,
    flowSpeed: 0.5, normalStrength: 1.1, normalScale: 0.8, depthDistance: 9,
    shallowColor: '#5fc6d8', deepColor: '#073d5c', skyColor: '#bfe3f2',
    foamWidth: 1.4, foamStrength: 0.9, causticsStrength: 0.35, sunGlitter: 1.2,
    absorption: 0.55, clarity: 0.75, shoreFoamDepth: 0.55, detailWaves: 1.15, reflectionBlur: 1.1, scatterStrength: 0.85,
  }),
  lake: Object.freeze({
    label: '湖', gerstnerStrength: 0.55, steepness: 0.45, waveAmplitude: 0.05, waveLength: 9,
    flowSpeed: 0.22, normalStrength: 0.8, normalScale: 1.1, depthDistance: 6,
    shallowColor: '#7fd4e8', deepColor: '#0b4a63', skyColor: '#bfe3f2',
    foamWidth: 0.7, foamStrength: 0.55, causticsStrength: 0.5, sunGlitter: 1,
    absorption: 0.7, clarity: 0.85, shoreFoamDepth: 0.35, detailWaves: 0.8, reflectionBlur: 0.75, scatterStrength: 1,
  }),
  river: Object.freeze({
    label: '川', gerstnerStrength: 0.35, steepness: 0.35, waveAmplitude: 0.04, waveLength: 5,
    flowSpeed: 1.1, normalStrength: 0.9, normalScale: 1.6, depthDistance: 2.5,
    shallowColor: '#8fd8c8', deepColor: '#14524a', skyColor: '#cfe8dd',
    foamWidth: 0.5, foamStrength: 0.8, causticsStrength: 0.65, sunGlitter: 0.8,
    absorption: 0.9, clarity: 0.7, shoreFoamDepth: 0.3, detailWaves: 1, reflectionBlur: 0.9, scatterStrength: 0.9,
  }),
  pond: Object.freeze({
    label: '池', gerstnerStrength: 0.25, steepness: 0.25, waveAmplitude: 0.02, waveLength: 4,
    flowSpeed: 0.1, normalStrength: 0.55, normalScale: 1.4, depthDistance: 1.8,
    shallowColor: '#9fd8b0', deepColor: '#1d4a33', skyColor: '#d8ecd8',
    foamWidth: 0.35, foamStrength: 0.35, causticsStrength: 0.55, sunGlitter: 0.7,
    absorption: 1.25, clarity: 0.55, shoreFoamDepth: 0.22, detailWaves: 0.55, reflectionBlur: 0.55, scatterStrength: 0.7,
  }),
});
export const WATER_PRESET_NAMES = Object.freeze(Object.keys(WATER_PRESETS));
export function waterPreset(name) {
  const p = WATER_PRESETS[name];
  if (!p) throw new RangeError(`unknown water preset: ${name} (sea|lake|river|pond)`);
  return { ...p };
}

export const DEFAULT_WATER_SETTINGS = Object.freeze({
  normalStrength: 1, normalScale: 1, flowSpeed: 0.35, flowDirectionDeg: 35,
  reflectionStrength: 0.85, reflectionResolution: 512,
  refractionStrength: 0.7, depthDistance: 6,
  shallowColor: '#7fd4e8', deepColor: '#0b4a63', skyColor: '#bfe3f2',
  foamWidth: 0.6, foamStrength: 0.7, causticsStrength: 0.35,
  rippleSize: 1.2, rippleLife: 2.2, sunGlitter: 1,
  // R4 追加。gerstnerStrength=0 で従来の法線波のみ（互換の逃げ道）。
  preset: null, gerstnerStrength: 1, steepness: 0.7,
  waveAmplitude: 0.08, waveLength: 12,
  absorption: 0.7, clarity: 0.8, shoreFoamDepth: 0.4,
  // 水質改善（2026-12-30）: 方向性細波・反射ぼかし・散乱。
  // detailWaves=0 / reflectionBlur=0 / scatterStrength=0 で従来寄りに戻せる。
  detailWaves: 1, reflectionBlur: 1, scatterStrength: 1,
  // 本物のコースティクス（2026-12-30）: 既定は従来の代替模様（pattern）。
  // 'physical' は細波の高さ場で太陽光を屈折させ、水底平面への投影の
  // ヤコビアン（光線の集まり具合）から明暗を作る。'off' で消える。
  // causticsResolution は投影に使う細波の本数（空間解像度）を決め、
  // 品質段の上限（quality.js causticsResolution）でも抑えられる。
  causticsMode: 'pattern', causticsResolution: 256,
});
export const CAUSTICS_MODES = Object.freeze(['off', 'pattern', 'physical']);
export const CAUSTICS_RESOLUTIONS = Object.freeze([64, 128, 256, 512, 1024]);
/** 水の屈折率（コースティクスの屈折計算用）。 */
export const CAUSTICS_IOR = 1.33;
/** 細波勾配→水面法線の倍率。シェーダの slope = grad * 1.35 と同じ値。 */
export const CAUSTICS_SLOPE_SCALE = 1.35;
/** 密度（1/|det|）の上限。焦点で発散させないためのクランプ（PARTIAL）。 */
export const CAUSTICS_MAX_DENSITY = 4;
export function normalizeWaterSettings(o = {}) {
  const preset = o.preset && WATER_PRESETS[o.preset] ? o.preset : null;
  const base = preset ? { ...DEFAULT_WATER_SETTINGS, ...WATER_PRESETS[preset] } : DEFAULT_WATER_SETTINGS;
  const d = base, res = [0, 256, 512, 1024, 2048].includes(o.reflectionResolution) ? o.reflectionResolution : d.reflectionResolution;
  const pick = (key) => (o[key] === undefined ? d[key] : o[key]);
  return {
    preset,
    normalStrength: clampRange(pick('normalStrength'), 0, 2, d.normalStrength),
    normalScale: clampRange(pick('normalScale'), 0.05, 8, d.normalScale),
    flowSpeed: clampRange(pick('flowSpeed'), 0, 2, d.flowSpeed),
    flowDirectionDeg: ((Number.isFinite(o.flowDirectionDeg) ? o.flowDirectionDeg : d.flowDirectionDeg) % 360 + 360) % 360,
    reflectionStrength: clamp01(pick('reflectionStrength')),
    reflectionResolution: res,
    refractionStrength: clamp01(pick('refractionStrength')),
    depthDistance: clampRange(pick('depthDistance'), 0.1, 200, d.depthDistance),
    shallowColor: o.shallowColor || d.shallowColor, deepColor: o.deepColor || d.deepColor, skyColor: o.skyColor || d.skyColor,
    foamWidth: clampRange(pick('foamWidth'), 0, 20, d.foamWidth),
    foamStrength: clamp01(pick('foamStrength')),
    causticsStrength: clamp01(pick('causticsStrength')),
    rippleSize: clampRange(pick('rippleSize'), 0.05, 20, d.rippleSize),
    rippleLife: clampRange(pick('rippleLife'), 0.1, 30, d.rippleLife),
    sunGlitter: clampRange(pick('sunGlitter'), 0, 4, d.sunGlitter),
    gerstnerStrength: clampRange(pick('gerstnerStrength'), 0, 2, d.gerstnerStrength),
    steepness: clampRange(pick('steepness'), 0, 1.5, d.steepness),
    waveAmplitude: clampRange(pick('waveAmplitude'), 0, 5, d.waveAmplitude),
    waveLength: clampRange(pick('waveLength'), 0.5, 500, d.waveLength),
    absorption: clampRange(pick('absorption'), 0, 4, d.absorption),
    clarity: clamp01(pick('clarity')),
    shoreFoamDepth: clampRange(pick('shoreFoamDepth'), 0.01, 10, d.shoreFoamDepth),
    detailWaves: clampRange(pick('detailWaves'), 0, 2, d.detailWaves),
    reflectionBlur: clampRange(pick('reflectionBlur'), 0, 2, d.reflectionBlur),
    scatterStrength: clampRange(pick('scatterStrength'), 0, 2, d.scatterStrength),
    causticsMode: CAUSTICS_MODES.includes(o.causticsMode) ? o.causticsMode : d.causticsMode,
    causticsResolution: CAUSTICS_RESOLUTIONS.includes(o.causticsResolution) ? o.causticsResolution : d.causticsResolution,
  };
}

/**
 * Gerstner波の組（4波）。方向は流れ方向を中心に散らし、波長・振幅を
 * 幾何的に落とす。頂点シェーダ（u_gerstner）と CPU が同じ組を使う。
 * 戻り値: [{dir:[x,z], wavelength, amplitude, steepness, speed}]
 * speed は位相速度（深水波の分散関係 c = sqrt(g/k) に流れを足したもの）。
 */
export function gerstnerWaves(settings = {}) {
  const s = normalizeWaterSettings(settings);
  const baseAng = s.flowDirectionDeg * Math.PI / 180;
  const spread = [0, 0.62, -0.85, 1.65];
  const lenF = [1, 0.53, 0.29, 0.16];
  const ampF = [1, 0.55, 0.28, 0.14];
  const ampSum = ampF.reduce((a, b) => a + b, 0);
  return spread.map((off, i) => {
    const ang = baseAng + off;
    const wavelength = Math.max(0.4, s.waveLength * lenF[i]);
    const k = Math.PI * 2 / wavelength;
    return {
      dir: [Math.cos(ang), Math.sin(ang)],
      wavelength,
      amplitude: s.waveAmplitude * s.gerstnerStrength * ampF[i] / ampSum * 1.5,
      steepness: s.steepness,
      speed: Math.sqrt(9.81 / k) * (0.55 + s.flowSpeed * 0.7),
    };
  });
}
/**
 * Gerstner波のサンプル（CPU、シェーダと同式）。
 * 戻り値 { position:[x,y,z]（変位後）, normal:[x,y,z], crest:0..1 }
 * crest はヤコビアンの縮み（波頭の尖り）から作る白波の目安。
 * 注意: 水平変位があるため「変位後の x,z での高さ」は近似（PARTIAL）。
 */
export function gerstnerSample(x, z, time = 0, settings = {}) {
  const waves = Array.isArray(settings) ? settings : gerstnerWaves(settings);
  let px = x, py = 0, pz = z;
  let tx = 1, ty = 0, tz = 0, bx = 0, by = 0, bz = 1; // 接線（x方向 / z方向）
  const n = Math.max(1, waves.length);
  for (const w of waves) {
    const k = Math.PI * 2 / w.wavelength;
    const a = w.amplitude;
    if (a <= 0) continue;
    const q = Math.min(1, w.steepness) / (k * a * n + 1e-9);
    const f = k * (w.dir[0] * x + w.dir[1] * z - w.speed * time);
    const sf = Math.sin(f), cf = Math.cos(f);
    px += q * a * w.dir[0] * cf;
    pz += q * a * w.dir[1] * cf;
    py += a * sf;
    const wa = k * a;
    tx += -w.dir[0] * w.dir[0] * q * wa * sf;
    ty += w.dir[0] * wa * cf;
    tz += -w.dir[0] * w.dir[1] * q * wa * sf;
    bx += -w.dir[0] * w.dir[1] * q * wa * sf;
    by += w.dir[1] * wa * cf;
    bz += -w.dir[1] * w.dir[1] * q * wa * sf;
  }
  // normal = normalize(cross(binormal, tangent))（上向き）
  let nx = by * tz - bz * ty, ny = bz * tx - bx * tz, nz = bx * ty - by * tx;
  const l = Math.hypot(nx, ny, nz) || 1;
  nx /= l; ny /= l; nz /= l;
  if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
  const jacobian = tx * bz - tz * bx;
  const crest = clamp01((0.72 - jacobian) / 0.72);
  return { position: [px, py, pz], normal: [nx, ny, nz], crest, jacobian };
}


/**
 * 細波スペクトル（12波）。値ノイズの等方的なまだらではなく、流れ方向を
 * 中心に散らした方向波を解析勾配で重ねる。波長は約2.8m→0.16m、
 * 角周波数は深水波の分散関係 ω=sqrt(gk)。slopeAmplitude は勾配の振幅
 * （高さ振幅×k）で、遠景で細波が消えても slopeVariance が反射の
 * 粗さとして残る（シェーダ u_waterDetail と同式）。
 */
export function waterDetailWaves(settings = {}) {
  const s = normalizeWaterSettings(settings);
  const baseAng = s.flowDirectionDeg * Math.PI / 180;
  const spread = [0, 0.45, -0.5, 0.95, -1.05, 0.25, -0.3, 1.35, -1.45, 0.7, -0.75, 1.8];
  const phase = [0, 1.7, 4.1, 2.6, 5.3, 0.9, 3.4, 5.9, 1.2, 4.7, 2.1, 0.4];
  return spread.map((off, i) => {
    const wavelength = Math.max(0.08, 2.8 * Math.pow(0.78, i) / Math.max(s.normalScale, 0.05));
    const k = Math.PI * 2 / wavelength;
    const slopeAmplitude = 0.085 * Math.pow(0.86, i) * s.detailWaves * s.normalStrength;
    return {
      dir: [Math.cos(baseAng + off), Math.sin(baseAng + off)],
      wavelength, k, slopeAmplitude,
      omega: Math.sqrt(9.81 * k) * (0.45 + s.flowSpeed * 0.65),
      phase: phase[i],
    };
  });
}
/** 細波の勾配サンプル（CPU、シェーダと同式）。distance で細波を弱める。 */
export function waterDetailSlope(x, z, time = 0, settings = {}, distance = 0) {
  const waves = Array.isArray(settings) ? settings : waterDetailWaves(settings);
  let gx = 0, gz = 0, variance = 0;
  for (const w of waves) {
    const fade = Math.exp(-Math.max(0, distance) * w.k * 0.012);
    const c = Math.cos(w.k * (w.dir[0] * x + w.dir[1] * z) - w.omega * time + w.phase);
    gx += w.dir[0] * w.slopeAmplitude * fade * c;
    gz += w.dir[1] * w.slopeAmplitude * fade * c;
    variance += 0.5 * w.slopeAmplitude * w.slopeAmplitude;
  }
  return { slope: [gx, gz], variance };
}
/** 反射のぼかし半径（UV単位）。斜面分散と距離で広がり、0で従来の鋭い反射。 */
export function waterReflectionBlurRadius(slopeVariance, distance = 0, settings = {}) {
  const s = normalizeWaterSettings(settings);
  const rough = Math.sqrt(Math.max(0, slopeVariance));
  return s.reflectionBlur * Math.min(0.02, (0.0015 + rough * 0.028) * (0.55 + Math.min(1, Math.max(0, distance) / 45)));
}
/**
 * 太陽のGGX反射（細波の斜面分散を粗さとして使う。シェーダと同式）。
 * 戻り値は放射輝度の倍率。粗いほど光の道が広がって弱くなる。
 */
export function waterSunSpecular({ noH = 1, noV = 1, noL = 1, slopeVariance = 0.01, sunGlitter = 1 } = {}) {
  const alpha = Math.min(0.55, Math.max(0.025, Math.sqrt(Math.max(0, slopeVariance)) * 1.15));
  const a2 = alpha * alpha;
  const d = Math.max(0, noH) ** 2 * (a2 - 1) + 1;
  const dist = a2 / (Math.PI * d * d);
  const fres = 0.0201 + (1 - 0.0201) * Math.pow(1 - Math.min(1, Math.max(0, noV)), 5);
  return Math.min(8, dist * fres * Math.max(0, noL) / Math.max(4 * Math.max(0, noV), 0.08)) * clampRange(sunGlitter, 0, 4, 1);
}
/** 岸際の柔らかい消え方 0..1（水底との交線を隠す。シェーダと同式）。 */
export function waterShoreFade(depthM) {
  const t = Math.min(1, Math.max(0, depthM / 0.09));
  return t * t * (3 - 2 * t);
}

/** 深さ(m)から浅い色→深い色。戻り値は [r,g,b] 0..1。 */
export function waterDepthColor(depthM, settings = {}) {
  const s = normalizeWaterSettings(settings);
  const t = 1 - Math.exp(-Math.max(0, depthM) / s.depthDistance);
  const a = parseColor(s.shallowColor, [0,0,0]), b = parseColor(s.deepColor, [0,0,0]);
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
/**
 * Beer-Lambert 吸収: 水中を depthM 進んだ光の透過率 [r,g,b]。
 * 赤が先に消え、青緑が残る（純水の吸収係数の比を基準に absorption で倍率）。
 */
export function waterTransmittance(depthM, settings = {}) {
  const s = normalizeWaterSettings(settings);
  const sigma = [0.42, 0.13, 0.07]; // 1/m（赤・緑・青の順で強い）
  const d = Math.max(0, depthM) * s.absorption;
  return sigma.map(v => Math.exp(-v * d));
}
/** 岸からの距離(m)に対する泡の強さ 0..1（プロキシ用、従来互換）。 */
export function foamFactor(shoreDistanceM, settings = {}) {
  const s = normalizeWaterSettings(settings);
  if (s.foamWidth <= 0) return 0;
  return clamp01(1 - Math.max(0, shoreDistanceM) / s.foamWidth) * s.foamStrength;
}
/** 水深(m)に対する岸泡の強さ 0..1（シーンデプス用、R4）。 */
export function shoreFoamFromDepth(depthM, settings = {}) {
  const s = normalizeWaterSettings(settings);
  const t = clamp01(1 - Math.max(0, depthM) / s.shoreFoamDepth);
  return Math.pow(t, 1.6) * s.foamStrength;
}
/**
 * 反射と屈折（水底・深さ色）の混ぜ具合 0..1（シェーダと同式）。
 * 物理フレネルそのままだと中間の角度で反射が消えすぎるため、
 * 正面 0.05 → 斜め 1 へ (1-cos)^3 で持ち上げる。夕方の空色が
 * 水面全体を平らに塗らないよう、正面〜中角度では水の色が残る。
 */
export function waterReflectionWeight(cosTheta, reflectionStrength = 0.85) {
  const c = clamp01(cosTheta);
  return clamp01(reflectionStrength) * Math.min(1, 0.05 + 0.95 * Math.pow(1 - c, 3));
}
/**
 * 浅瀬の色。設定 shallowColor そのもの（renderer が u_waterShallow で
 * シェーダへ渡す値と一致）。空色は反射と光の道だけに効き、体の色には
 * 混ざらない。
 */
export function waterShallowColor(settings = {}) {
  const s = normalizeWaterSettings(settings);
  return parseColor(s.shallowColor, [0.5, 0.83, 0.91]);
}
/** 太陽の光の道の強さ（反射ベクトルと太陽方向の内積から。シェーダと同式）。 */
export function sunGlitterFactor(dotReflectSun, sunGlitter = 1) {
  const r = clamp01(dotReflectSun);
  return (Math.pow(r, 720) * 5 + Math.pow(r, 140) * 0.85 + Math.pow(r, 18) * 0.10) * clampRange(sunGlitter, 0, 4, 1);
}
/**
 * コースティクス代替パターン（代替: 本物の光輸送計算ではなく、
 * 干渉する波の模様を水底色へ加算する近似）。戻り値 0..1。
 */
export function causticsPattern(x, z, time = 0) {
  // 稜線3層の干渉（シェーダの caustic と同系統）。細い網目だけが光る。
  const ridge = (v) => 1 - Math.abs(Math.sin(v));
  const a = ridge(x * 2.3 + Math.sin(z * 1.4 + time * 0.7) * 1.2 + time * 0.9);
  const b = ridge(z * 2.7 + Math.sin(x * 1.2 - time * 0.6) * 1.1 - time * 0.8);
  const c = ridge((x - z) * 1.6 + time * 0.55);
  return clamp01(Math.pow(a * b, 3) * 0.85 + Math.pow(b * c, 4) * 0.5);
}

/**
 * ここから本物のコースティクス（光輸送）。代替模様と違い、細波の
 * 高さ場 h(x,z)（waterDetailWaves の方向波の和）の法線で太陽光を
 * スネルの法則で屈折させ、水深 depth の水底平面へ投影する。
 * 投影写像 (x,z) → 水底の到達点 のヤコビアン行列式 det は面積比で、
 * 光の密度は 1/|det|（det<1 で集まって明るく、det>1 で広がって暗い。
 * 平均はエネルギー保存で約1になる）。シェーダ（shaders.js 水分岐の
 * physical 経路）と同式。制限（PARTIAL）: 高さ場は細波のみで
 * Gerstner の大波・波紋は入らない。水底は「その画素の水深の平面」
 * 近似で、傾いた水底・壁への投影や多重反射はしない。焦点
 * （det→0）の密度は CAUSTICS_MAX_DENSITY でクランプする。
 */
/** causticsResolution → 投影に使う細波の本数（空間解像度の出口）。 */
export function causticsWaveCountForResolution(resolution) {
  const r = CAUSTICS_RESOLUTIONS.includes(resolution) ? resolution : 256;
  return { 64: 4, 128: 6, 256: 8, 512: 10, 1024: 12 }[r];
}
/**
 * 細波の高さ・勾配・ヘッセ行列（解析式）。slope / hessian はシェーダの
 * 法線と同じ CAUSTICS_SLOPE_SCALE 倍済み。waveCount 省略時は設定の
 * causticsResolution から決める。detailWaves=0 では全部0（平ら）。
 */
export function causticsSlopeHessian(x, z, time = 0, settings = {}, waveCount = null) {
  const s = normalizeWaterSettings(settings);
  const waves = waterDetailWaves(s);
  const n = waveCount === null ? causticsWaveCountForResolution(s.causticsResolution)
    : Math.max(0, Math.min(waves.length, Math.round(waveCount)));
  let h = 0, gx = 0, gz = 0, hxx = 0, hxz = 0, hzz = 0;
  for (let i = 0; i < n; i++) {
    const w = waves[i];
    const ph = w.k * (w.dir[0] * x + w.dir[1] * z) - w.omega * time + w.phase;
    const c = Math.cos(ph), sn = Math.sin(ph);
    h += (w.slopeAmplitude / w.k) * sn;
    gx += w.dir[0] * w.slopeAmplitude * c;
    gz += w.dir[1] * w.slopeAmplitude * c;
    const q = -w.slopeAmplitude * w.k * sn;
    hxx += w.dir[0] * w.dir[0] * q;
    hxz += w.dir[0] * w.dir[1] * q;
    hzz += w.dir[1] * w.dir[1] * q;
  }
  const m = CAUSTICS_SLOPE_SCALE;
  return { height: h * m, slope: [gx * m, gz * m], hessian: [hxx * m, hxz * m, hzz * m] };
}
/**
 * スネルの法則の屈折方向（GLSL refract と同式）。incident は進行方向、
 * normal は入射側を向く単位法線、eta = n1/n2。全反射では null。
 */
export function refractDirection(incident, normal, eta) {
  const il = Math.hypot(incident[0], incident[1], incident[2]) || 1;
  const nl = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const I = [incident[0] / il, incident[1] / il, incident[2] / il];
  const N = [normal[0] / nl, normal[1] / nl, normal[2] / nl];
  const cosI = -(I[0] * N[0] + I[1] * N[1] + I[2] * N[2]);
  const k = 1 - eta * eta * (1 - cosI * cosI);
  if (k < 0) return null;
  const f = eta * cosI - Math.sqrt(k);
  return [eta * I[0] + f * N[0], eta * I[1] + f * N[1], eta * I[2] + f * N[2]];
}
const causticsG = (sunDir, slope) => {
  // 屈折光線の水平成分 / 下向き成分。投影のずれ = (水深+高さ) * g。
  const r = refractDirection([-sunDir[0], -sunDir[1], -sunDir[2]],
    [-slope[0], 1, -slope[1]], 1 / CAUSTICS_IOR);
  if (!r || r[1] >= -1e-6) return null;
  return { g: [r[0] / -r[1], r[2] / -r[1]], refracted: r };
};
const normSun = (sunDirection) => {
  const a = Array.isArray(sunDirection) ? sunDirection : [0, 1, 0];
  const l = Math.hypot(a[0] || 0, a[1] || 0, a[2] || 0) || 1;
  return [(a[0] || 0) / l, (a[1] || 0) / l, (a[2] || 0) / l];
};
/**
 * 水面の点 (x,z) を通った太陽光が、水深 depth(m) の水底平面へ届く点。
 * sunDirection は太陽へ向かう単位ベクトル。太陽が地平線以下・全反射
 * では null。戻り値 { hit:[x,z], refracted:[x,y,z], height, slope }。
 */
export function causticsProjectPoint(x, z, { sunDirection = [0, 1, 0], depth = 1, time = 0, settings = {} } = {}) {
  const sun = normSun(sunDirection);
  if (sun[1] <= 0) return null;
  const sh = causticsSlopeHessian(x, z, time, settings);
  const c = causticsG(sun, sh.slope);
  if (!c) return null;
  const d = Math.max(0, depth) + sh.height;
  return { hit: [x + d * c.g[0], z + d * c.g[1]], refracted: c.refracted, height: sh.height, slope: sh.slope };
}
/**
 * 投影写像のヤコビアンと光密度。勾配の変化（ヘッセ行列の列）で
 * 屈折方向がどう変わるかを、slope を微小にずらした屈折の差分で
 * 正確に取る（シェーダと同式）。戻り値 { det, density, rawDensity }
 * density は上限クランプ済み。太陽が地平線以下では密度1（無地）。
 */
export function causticsJacobian(x, z, { sunDirection = [0, 1, 0], depth = 1, time = 0, settings = {} } = {}) {
  const sun = normSun(sunDirection);
  if (sun[1] <= 0) return { det: 1, density: 1, rawDensity: 1 };
  const sh = causticsSlopeHessian(x, z, time, settings);
  const c0 = causticsG(sun, sh.slope);
  if (!c0) return { det: 1, density: 1, rawDensity: 1 };
  const d = Math.max(0, depth) + sh.height;
  const [hxx, hxz, hzz] = sh.hessian;
  const eps = 1e-3;
  const cx = causticsG(sun, [sh.slope[0] + hxx * eps, sh.slope[1] + hxz * eps]);
  const cz = causticsG(sun, [sh.slope[0] + hxz * eps, sh.slope[1] + hzz * eps]);
  if (!cx || !cz) return { det: 1, density: 1, rawDensity: 1 };
  // J の列 = e_i + (高さの勾配)*g0 + d * dg/d(方向i)
  const j00 = 1 + sh.slope[0] * c0.g[0] + d * (cx.g[0] - c0.g[0]) / eps;
  const j10 = sh.slope[0] * c0.g[1] + d * (cx.g[1] - c0.g[1]) / eps;
  const j01 = sh.slope[1] * c0.g[0] + d * (cz.g[0] - c0.g[0]) / eps;
  const j11 = 1 + sh.slope[1] * c0.g[1] + d * (cz.g[1] - c0.g[1]) / eps;
  const det = j00 * j11 - j01 * j10;
  const rawDensity = 1 / Math.max(Math.abs(det), 1e-6);
  return { det, density: Math.min(rawDensity, CAUSTICS_MAX_DENSITY), rawDensity };
}
/** その水面点を通る光の密度（1が無地。causticsJacobian の density）。 */
export function causticsDensityAt(x, z, opts = {}) {
  return causticsJacobian(x, z, opts).density;
}
/**
 * コースティクス密度バッファ（CPU参照・検証用）。水面格子の各テクセル
 * が運ぶ光エネルギー（等量）を屈折投影先の水底テクセルへ双線形で
 * 蓄積する。総エネルギーは保存され（縁から出た分は energyKept に
 * 出る）、平均密度は約1、網目の明暗は密度の分散として現れる。
 * resolution は最大512（CPU計算量の上限。シェーダ側の解像度設定とは
 * 別で、こちらは検証・ツール用）。
 */
export function buildCausticsDensityBuffer({ size = 20, resolution = 128, sunDirection = [0, 1, 0], depth = 1, time = 0, settings = {} } = {}) {
  const res = Math.max(8, Math.min(512, Math.round(resolution) || 128));
  const extent = Math.max(0.1, size);
  const data = new Float32Array(res * res);
  const sun = normSun(sunDirection);
  let kept = 0;
  if (sun[1] > 0) {
    for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) {
      const x = ((i + 0.5) / res - 0.5) * extent;
      const z = ((j + 0.5) / res - 0.5) * extent;
      const p = causticsProjectPoint(x, z, { sunDirection: sun, depth, time, settings });
      if (!p) continue;
      const u = (p.hit[0] / extent + 0.5) * res - 0.5;
      const v = (p.hit[1] / extent + 0.5) * res - 0.5;
      const i0 = Math.floor(u), j0 = Math.floor(v);
      const fx = u - i0, fz = v - j0;
      for (const [ii, jj, w] of [[i0, j0, (1 - fx) * (1 - fz)], [i0 + 1, j0, fx * (1 - fz)],
        [i0, j0 + 1, (1 - fx) * fz], [i0 + 1, j0 + 1, fx * fz]]) {
        if (ii < 0 || jj < 0 || ii >= res || jj >= res) continue;
        data[jj * res + ii] += w;
        kept += w;
      }
    }
  } else {
    data.fill(1);
    kept = res * res;
  }
  let sum = 0, max = 0;
  for (const v of data) { sum += v; if (v > max) max = v; }
  return { width: res, height: res, data, mean: sum / data.length, max, energyKept: kept / (res * res) };
}
/** 波紋フィールド。addRipple で発生し、広がって消える。 */
export class RippleField {
  constructor({ maxRipples = 8 } = {}) { this.maxRipples = Math.max(1, Math.min(32, maxRipples | 0)); this.ripples = []; this.time = 0; }
  addRipple(x, z, { size = 1.2, life = 2.2, strength = 1 } = {}) {
    if (![x, z, size, life, strength].every(Number.isFinite) || size <= 0 || life <= 0) throw new RangeError('ripple requires finite x/z and positive size/life');
    const r = { x, z, size, life, strength: clamp01(strength), born: this.time };
    this.ripples.push(r); while (this.ripples.length > this.maxRipples) this.ripples.shift();
    return r;
  }
  update(dt) { if (!Number.isFinite(dt) || dt < 0) throw new RangeError('ripple dt must be non-negative'); this.time += dt; this.ripples = this.ripples.filter(r => this.time - r.born < r.life); return this; }
  /** 地点 (x,z) の波紋の高さ寄与（CPU 検証・物理連携用）。 */
  sample(x, z) {
    let h = 0;
    for (const r of this.ripples) {
      const age = this.time - r.born, radius = r.size * (0.25 + age / r.life);
      const d = Math.hypot(x - r.x, z - r.z);
      h += r.strength * Math.exp(-Math.pow((d - radius) * 3, 2)) * (1 - age / r.life) * Math.sin((d - radius) * 18 - age * 6);
    }
    return h;
  }
  /** シェーダ uniform 用 [x,z,age01,strength] × maxRipples。 */
  toUniformArray() {
    const out = new Float32Array(this.maxRipples * 4);
    this.ripples.slice(0, this.maxRipples).forEach((r, i) => { out.set([r.x, r.z, (this.time - r.born) / r.life, r.strength * r.size], i * 4); });
    return out;
  }
}
export function createWaterMaterial(settings = {}, base = {}) {
  const s = normalizeWaterSettings(settings);
  const m = new Material({ color: s.deepColor, opacity: base.opacity === undefined ? 0.82 : base.opacity, transparent: true, depthWrite: false, doubleSided: true, specular: 1, shininess: 220, name: 'water-surface', ...base });
  m.surface = { type: 'water', settings: s, ripples: new Float32Array(32) };
  return m;
}
/**
 * リアル水面。反射は平面反射テクスチャ、屈折は画面内シーン色の歪み
 * サンプル（PARTIAL: 画面外の水底は映らない）。R4 で Gerstner波
 * （頂点変位）とシーンデプスによる水深・岸泡が入った。深度が取れない
 * フレームでは岸距離プロキシへ戻る。
 */
export class RealisticWater extends WaterSystem {
  constructor(scene, options = {}) {
    super(scene, options);
    const waterOpts = { ...(options.water || options) };
    // WaterSystem 側の波パラメータが明示されていれば水設定へも反映する
    if (options.waveAmplitude !== undefined && waterOpts.waveAmplitude === undefined) waterOpts.waveAmplitude = options.waveAmplitude;
    if (options.waveLength !== undefined && waterOpts.waveLength === undefined) waterOpts.waveLength = options.waveLength;
    this.settings = normalizeWaterSettings(waterOpts);
    this.rippleField = new RippleField();
    this.reflection = this.settings.reflectionStrength > 0 && this.settings.reflectionResolution > 0;
    this.refraction = this.settings.refractionStrength > 0;
    this.mesh.material = createWaterMaterial(this.settings, { opacity: options.opacity === undefined ? 0.82 : options.opacity });
    this.mesh.material.surface.size = this.size;
    this.mesh.renderOrder = 10;
    this._flattenGeometry();
  }
  /** CPU 側の正弦波変位を消す（変位は頂点シェーダの Gerstner が行う）。 */
  _flattenGeometry() {
    const g = this.mesh.geometry, p = g.positions, n = g.normals;
    for (let i = 0; i < p.length; i += 3) { p[i + 1] = 0; n[i] = 0; n[i + 1] = 1; n[i + 2] = 0; }
    g.needsUpdate({ bounds: false });
  }
  _updateGeometry() {
    // WaterSystem コンストラクタからも呼ばれる。その時点では settings が
    // 無いので従来の CPU 波でよい（直後に _flattenGeometry で平らに戻す）。
    if (!this.settings) return super._updateGeometry();
  }
  setSettings(patch = {}) {
    this.settings = normalizeWaterSettings({ ...this.settings, ...patch });
    this.mesh.material.surface.settings = this.settings;
    this.reflection = this.settings.reflectionStrength > 0 && this.settings.reflectionResolution > 0;
    this.refraction = this.settings.refractionStrength > 0;
    return this;
  }
  /** プリセット適用（海/湖/川/池）。個別設定はその後の setSettings で上書きできる。 */
  setPreset(name) {
    const p = waterPreset(name);
    return this.setSettings({ preset: name, ...p });
  }
  addRipple(x, z, opts = {}) { return this.rippleField.addRipple(x, z, { size: this.settings.rippleSize, life: this.settings.rippleLife, ...opts }); }
  /** 雨の波紋を範囲内にランダム発生（seed 固定で再現可能）。 */
  addRainRipples(count = 4, radius = 8, seed = 1) {
    let st = seed >>> 0; const rand = () => ((st = (Math.imul(st, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < count; i++) this.addRipple((rand() * 2 - 1) * radius, (rand() * 2 - 1) * radius, { size: this.settings.rippleSize * 0.45, strength: 0.55 });
    return this;
  }
  /** 水面の高さ（Gerstner + 波紋）。水平変位のため近似（PARTIAL）。 */
  heightAt(x, z, time = this.time) {
    if (!this.settings) return super.heightAt(x, z, time);
    return this.height + gerstnerSample(x, z, time, this.settings).position[1] + this.rippleField.sample(x, z) * 0.02;
  }
  update(dt) {
    if (!Number.isFinite(dt) || dt < 0) throw new RangeError('water dt must be non-negative');
    this.time += dt;
    this.rippleField.update(dt);
    this.mesh.material.surface.ripples = this.rippleField.toUniformArray();
    this.mesh.material.surface.time = this.time;
    return this;
  }
  serialize() { return { ...super.serialize(), version: 3, water: { ...this.settings } }; }
  restore(s) {
    if (s && (s.version === 2 || s.version === 3)) {
      const { water, ...rest } = s;
      super.restore({ ...rest, version: 1 });
      this.setSettings(water || {});
      this._flattenGeometry();
      return this;
    }
    return super.restore(s);
  }
}
export const WATER_STATUS = Object.freeze({
  gerstnerWaves: 'IMPLEMENTED (4 waves, vertex displacement + analytic normal; CPU gerstnerSample matches)',
  normalWaves: 'IMPLEMENTED', planarReflection: 'IMPLEMENTED', screenRefraction: 'PARTIAL (screen-space only)',
  depthColor: 'IMPLEMENTED (scene depth texture; shore-distance proxy fallback when depth unavailable)',
  shoreFoam: 'IMPLEMENTED (from scene depth; uv-edge proxy fallback)',
  absorption: 'IMPLEMENTED (Beer-Lambert, per-channel)',
  presets: 'IMPLEMENTED (sea/lake/river/pond)',
  sunGlitterPath: 'IMPLEMENTED', ripples: 'IMPLEMENTED', reflectionPlane: 'IMPLEMENTED (reflectionPlaneForMesh: geometry extents x basis length; oblique near-plane clipping)', caustics: 'PARTIAL (physical mode: refracted-ray Jacobian of the detail-wave height field projected onto the bottom plane at scene depth; pattern mode: legacy ridged interference, default; off available. Gerstner/ripples excluded, focal density clamped)',
  detailWaves: 'IMPLEMENTED (12 directional waves, analytic slope; detailWaves=0 returns to legacy noise normals)',
  reflectionBlur: 'IMPLEMENTED (slope-variance multi-tap blur; reflectionBlur=0 is sharp legacy sampling)',
  scatter: 'IMPLEMENTED (backlit crest/shallow scattering approximation)',
  shoreFade: 'IMPLEMENTED (depth-based soft shoreline alpha)'
});
export { fresnelSchlick as waterFresnel };
/** 水の物理フレネル（ior=1.33）。反射の混ぜ具合は waterReflectionWeight。 */
export const waterPhysicalFresnel = cosTheta => fresnelFromIOR(cosTheta, 1.33);
