// R10: 物理大気（Rayleigh / Mie 単一散乱 + オゾン吸収 + 多重散乱近似）。
//
// 既存との関係（既存を壊さない）:
// - AtmosphereSky（sky-atmosphere.js）の近似パレットはそのまま残す。
//   physical.enabled=true のときだけ、空ドームをこの物理計算で描く。
// - DayNightCycle / sunLighting（キーフレーム近似）も残す。物理側は
//   atmosphereLighting() が同じ形の値（太陽色・強さ・環境光・霧色）を
//   透過率から計算して返すので、呼び出し側はどちらでも使える。
// - 天候は WEATHER_PRESETS / resolveWeather() が1つの状態にまとめ、
//   applyWeatherToSystems() が既存 CloudSystem / RainSystem / FogSystem /
//   AtmosphereSky の setOptions 系へ配る。各システム自体は変更しない。
//
// 物理モデル（Bruneton & Neyret 系の単一散乱。単位は km）:
// - Rayleigh 散乱係数 (5.8, 13.5, 33.1)e-3 /km、スケールハイト 8km。
//   波長依存は係数そのもの（青が赤の約5.7倍散る）で、空が青い理由。
// - Mie 散乱係数 3.9e-3 /km × turbidity、スケールハイト 1.2km、
//   消散は散乱/0.9（吸収分）。位相は Henyey-Greenstein（前方散乱）。
// - オゾン吸収 (0.650, 1.881, 0.085)e-3 /km、密度は高度25km中心の
//   三角プロファイル。薄明の深い青に効く。
// - 地球半径 6360km、大気上端 6460km。視線・太陽光線とも球殻を積分し、
//   地面に当たる光線は透過率0（地球の影）になる。
// - 透過率 LUT（高度 × 太陽天頂角余弦）を事前計算し、CPU の空放射・
//   照明計算と GPU シェーダ（shaders.js PHYSKY、RGBA8 テクスチャ）の
//   両方がそれを引く。視線方向の積分は画素ごと（16ステップ）。
// - 多重散乱: 二重散乱（2次散乱）までを事前計算 LUT で入れる。
//   高度×太陽天頂角ごとに「1回散乱した光が全方向から届く量（フルーエンス）」
//   を方向求積＋光線積分で求め、視線積分の中で2回目の散乱として足す。
//   2回目の位相は等方近似、3次以上は幾何級数の閉包近似（PARTIAL）。
//   multiScatter=0 または multiScatterOrder=1 で単一散乱のみ（従来）。
import { clamp, parseColor } from './util.js';
import { sunVector, sunAnglesFromVector } from './sun.js';

const clamp01 = v => clamp(v, 0, 1);
const finite = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const smoothstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const D = Math.PI / 180;

export const ATMOSPHERE_PHYSICS = Object.freeze({
  groundRadiusKm: 6360,
  topRadiusKm: 6460,
  rayleighBeta: Object.freeze([0.0058, 0.0135, 0.0331]), // /km
  rayleighScaleHeightKm: 8,
  mieBeta: 0.0039,          // /km（turbidity=1 のとき）
  mieScaleHeightKm: 1.2,
  mieSingleScatterAlbedo: 0.9,
  ozoneAbsorption: Object.freeze([0.00065, 0.001881, 0.000085]), // /km
  ozoneCenterKm: 25,
  ozoneHalfWidthKm: 15,
  sunAngularRadiusDeg: 0.2665,
  moonAngularRadiusDeg: 0.259,
});

export const PHYSICAL_ATMOSPHERE_STATUS = Object.freeze({
  singleScattering: 'IMPLEMENTED',
  transmittanceLut: 'IMPLEMENTED',
  multipleScattering: 'PARTIAL', // 二重散乱LUT（2回目の位相は等方近似、3次以上は幾何級数閉包）
  shaderLutTexture: 'PARTIAL', // RGBA8（透過率の暗部階調が粗い）
  moon: 'PARTIAL', // 円盤+位相の近似。月面模様なし
  weatherCoupling: 'IMPLEMENTED',
  season: 'PARTIAL', // 太陽軌道（赤緯・緯度）と濁り/地面色の季節差のみ
  webgpu: 'NOT IMPLEMENTED',
});

/** 物理大気の既定値。enabled:false（既定）では従来の空と完全同一。 */
export const PHYSICAL_ATMOSPHERE_DEFAULTS = Object.freeze({
  enabled: false,
  turbidity: 2,        // 1..10 濁り（Mie 量の倍率）。1=澄んだ空気、10=霞・黄砂級
  rayleighScale: 1,    // 0..3 Rayleigh 量の倍率（芸術調整用）
  mieG: 0.76,          // 0..0.95 Mie 前方散乱の偏り
  sunIntensity: 22,    // 0..60 太陽の放射強度（単一散乱積分の単位合わせ）
  moonIntensity: 0.55, // 0..5 月光の強さ（満月で空がほのかに青くなる程度）
  moonPhase: 0.5,      // 0=新月 0.5=満月 1=新月（月齢の割合）
  altitude: 0,         // m 観測高度 0..30000（雲海の上・山頂の空気の色）
  multiScatter: 1,     // 0..2 二重散乱の強さ（1=物理量そのまま、0=単一散乱のみ）
  multiScatterOrder: 2, // 1=単一のみ 2=二重散乱 3=3次以上を幾何級数閉包で近似
  groundAlbedo: [0.25, 0.28, 0.3],
  exposure: 1,         // 0.1..4 空放射への倍率（トーンマップ前の調整）
  steps: 24,           // CPU 積分ステップ数 4..64
});

const colorOf = (c, d) => {
  if (c === undefined || c === null) return d.slice();
  const out = parseColor(c, [0, 0, 0]);
  return [clamp01(finite(out[0], d[0])), clamp01(finite(out[1], d[1])), clamp01(finite(out[2], d[2]))];
};

/** 設定を範囲クランプして正規化する（純粋関数）。不正値は既定へ寄せる。 */
export function normalizePhysicalAtmosphereSettings(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const d = PHYSICAL_ATMOSPHERE_DEFAULTS;
  return {
    enabled: o.enabled === undefined ? d.enabled : !!o.enabled,
    turbidity: clamp(finite(o.turbidity, d.turbidity), 1, 10),
    rayleighScale: clamp(finite(o.rayleighScale, d.rayleighScale), 0, 3),
    mieG: clamp(finite(o.mieG, d.mieG), 0, 0.95),
    sunIntensity: clamp(finite(o.sunIntensity, d.sunIntensity), 0, 60),
    moonIntensity: clamp(finite(o.moonIntensity, d.moonIntensity), 0, 5),
    moonPhase: ((finite(o.moonPhase, d.moonPhase) % 1) + 1) % 1,
    altitude: clamp(finite(o.altitude, d.altitude), 0, 30000),
    multiScatter: clamp(finite(o.multiScatter, d.multiScatter), 0, 2),
    multiScatterOrder: Math.round(clamp(finite(o.multiScatterOrder, d.multiScatterOrder), 1, 3)),
    groundAlbedo: colorOf(o.groundAlbedo, d.groundAlbedo),
    exposure: clamp(finite(o.exposure, d.exposure), 0.1, 4),
    steps: Math.round(clamp(finite(o.steps, d.steps), 4, 64)),
  };
}

/** Rayleigh 位相関数（等方=1 規約ではなく 3/(16π)(1+cos²θ) の物理規約）。 */
export function rayleighPhase(cosTheta) {
  const c = clamp(finite(cosTheta, 0), -1, 1);
  return 3 / (16 * Math.PI) * (1 + c * c);
}

/** Henyey-Greenstein 位相関数（Mie 用、物理規約）。g=0 で 1/(4π)。 */
export function miePhase(cosTheta, g = 0.76) {
  const c = clamp(finite(cosTheta, 0), -1, 1);
  const gg = clamp(finite(g, 0.76), 0, 0.95);
  const denom = 1 + gg * gg - 2 * gg * c;
  return (1 - gg * gg) / (4 * Math.PI * Math.pow(Math.max(denom, 1e-6), 1.5));
}

/** 高度 h(km) の密度比（Rayleigh / Mie / オゾン）。 */
export function atmosphereDensityAt(altitudeKm) {
  const h = Math.max(0, finite(altitudeKm, 0));
  const P = ATMOSPHERE_PHYSICS;
  return {
    rayleigh: Math.exp(-h / P.rayleighScaleHeightKm),
    mie: Math.exp(-h / P.mieScaleHeightKm),
    ozone: clamp01(1 - Math.abs(h - P.ozoneCenterKm) / P.ozoneHalfWidthKm),
  };
}

function coefficients(s) {
  const P = ATMOSPHERE_PHYSICS;
  const mieScat = P.mieBeta * s.turbidity;
  return {
    rayleigh: P.rayleighBeta.map(b => b * s.rayleighScale),
    mieScat,
    mieExt: mieScat / P.mieSingleScatterAlbedo,
    ozone: P.ozoneAbsorption,
  };
}

/** 原点（地球中心）から半径 r の点、方向 dir の光線が半径 R の球殻へ出る距離。
 *  当たらない/後ろなら -1。 */
function raySphereExit(r, mu, R) {
  // |p + t d|² = R², |p|=r, p·d = r*mu
  const b = r * mu;
  const c = r * r - R * R;
  const disc = b * b - c;
  if (disc < 0) return -1;
  const t = -b + Math.sqrt(disc);
  return t > 0 ? t : -1;
}

/**
 * 高度 altitudeKm の点から、天頂角余弦 mu の方向へ大気上端まで進む
 * 光学深度 [r,g,b]。地面に当たる方向は Infinity（透過率0）。
 * 数値積分（中点法）。LUT の生成と、LUT が無いときの直接計算に使う。
 */
export function opticalDepthToTop(altitudeKm, mu, settings = {}, steps = 40) {
  const s = normalizePhysicalAtmosphereSettings(settings);
  const P = ATMOSPHERE_PHYSICS;
  const r = P.groundRadiusKm + clamp(finite(altitudeKm, 0), 0, 100);
  const m = clamp(finite(mu, 1), -1, 1);
  const tTop = raySphereExit(r, m, P.topRadiusKm);
  if (tTop < 0) return [Infinity, Infinity, Infinity];
  // 地平線の伏角より下を向く光線は地面に当たる（地球の影）。
  // 伏角の余弦 = -sqrt(1-(Rg/r)^2)。地表では0（水平より下は全部影）、
  // 高度があるほど地平線が下がり、薄明で高層だけ照らされる。
  const horizonMu = -Math.sqrt(Math.max(0, 1 - (P.groundRadiusKm / r) ** 2));
  if (m < horizonMu) return [Infinity, Infinity, Infinity];
  const coef = coefficients(s);
  const n = Math.max(4, Math.round(finite(steps, 40)));
  const dt = tTop / n;
  let dR = 0, dM = 0, dO = 0;
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) * dt;
    const rr = Math.sqrt(r * r + 2 * r * m * t + t * t);
    const den = atmosphereDensityAt(rr - P.groundRadiusKm);
    dR += den.rayleigh * dt; dM += den.mie * dt; dO += den.ozone * dt;
  }
  return [0, 1, 2].map(k => coef.rayleigh[k] * dR + coef.mieExt * dM + coef.ozone[k] * dO);
}

/** 高度・天頂角余弦に対する大気透過率 [r,g,b]（直接積分）。 */
export function atmosphereTransmittance(altitudeKm, mu, settings = {}) {
  return opticalDepthToTop(altitudeKm, mu, settings).map(tau => (tau >= 50 ? 0 : Math.exp(-tau)));
}

/**
 * 透過率 LUT を事前計算する。軸: u=天頂角余弦（-1..1 を非線形に）、
 * v=高度（0..100km を sqrt で地表側を密に）。data は RGB Float32。
 * 設定が変わったら作り直す（key で比較できる）。
 */
export function buildTransmittanceLut(settings = {}, width = 64, height = 32) {
  const s = normalizePhysicalAtmosphereSettings(settings);
  const w = Math.round(clamp(finite(width, 64), 8, 256));
  const h = Math.round(clamp(finite(height, 32), 8, 128));
  const data = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    const v = y / (h - 1);
    const altitudeKm = 100 * v * v;
    for (let x = 0; x < w; x++) {
      const u = x / (w - 1);
      // 地平線（mu=0）付近を密に: mu = sign * |2u-1|^1.5
      const q = 2 * u - 1;
      const mu = Math.sign(q) * Math.pow(Math.abs(q), 1.5);
      const T = atmosphereTransmittance(altitudeKm, mu, s);
      const i = (y * w + x) * 3;
      data[i] = T[0]; data[i + 1] = T[1]; data[i + 2] = T[2];
    }
  }
  return {
    width: w, height: h, data,
    key: [s.turbidity, s.rayleighScale].join('/'),
    settings: s,
  };
}

/** LUT から透過率を引く（双線形補間）。 */
export function sampleTransmittanceLut(lut, altitudeKm, mu) {
  if (!lut || !lut.data) return atmosphereTransmittance(altitudeKm, mu);
  const { width: w, height: h, data } = lut;
  const m = clamp(finite(mu, 1), -1, 1);
  const q = Math.sign(m) * Math.pow(Math.abs(m), 2 / 3);
  const u = clamp01((q + 1) / 2) * (w - 1);
  const v = clamp01(Math.sqrt(clamp(finite(altitudeKm, 0), 0, 100) / 100)) * (h - 1);
  const x0 = Math.floor(u), y0 = Math.floor(v);
  const x1 = Math.min(x0 + 1, w - 1), y1 = Math.min(y0 + 1, h - 1);
  const fx = u - x0, fy = v - y0;
  const out = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const a = data[(y0 * w + x0) * 3 + k], b = data[(y0 * w + x1) * 3 + k];
    const c = data[(y1 * w + x0) * 3 + k], d = data[(y1 * w + x1) * 3 + k];
    out[k] = (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
  }
  return out;
}

/**
 * 二重散乱 LUT。軸は透過率 LUT と同じ（u=太陽天頂角余弦の非線形写像、
 * v=高度の sqrt 写像）。値は「その点へ全方向から届く1回散乱光の
 * フルーエンス F = ∫ L1(ω) dω」（太陽強度1あたり、[r,g,b]）。
 * 各格子点で方向求積（天頂角×方位角）し、各方向へ光線を伸ばして
 * 単一散乱（太陽→散乱→点）と地面反射を積分する。2回目の散乱は
 * skyRadiance / シェーダ側で βscat * F / (4π) として足す
 * （2回目の位相は等方近似。PARTIAL）。
 * closure は3次以上の幾何級数閉包の比 r（チャンネルごと）:
 * r = 単一散乱アルベド × (1 - exp(-垂直光学深度))。order=3 のとき
 * 二重散乱項へ 1/(1-r) を掛けて3次以上をまとめて近似する。
 */
export function buildMultiScatterLut(settings = {}, width = 32, height = 16, opts = {}) {
  const s = normalizePhysicalAtmosphereSettings(settings);
  const P = ATMOSPHERE_PHYSICS;
  const w = Math.round(clamp(finite(width, 32), 8, 128));
  const h = Math.round(clamp(finite(height, 16), 8, 64));
  const tLut = opts.transmittanceLut || buildTransmittanceLut(s);
  const coef = coefficients(s);
  const nMu = Math.round(clamp(finite(opts.muSteps, 6), 3, 16));
  const nPhi = Math.round(clamp(finite(opts.phiSteps, 8), 4, 24));
  const nStep = Math.round(clamp(finite(opts.raySteps, 20), 4, 32));
  const data = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    const v = y / (h - 1);
    const altKm = 100 * v * v;
    const r0 = P.groundRadiusKm + altKm;
    for (let x = 0; x < w; x++) {
      const u = x / (w - 1);
      const q = 2 * u - 1;
      const muSun = Math.sign(q) * Math.pow(Math.abs(q), 1.5);
      const sun = [Math.sqrt(Math.max(0, 1 - muSun * muSun)), muSun, 0];
      const F = [0, 0, 0];
      for (let im = 0; im < nMu; im++) {
        const muW = -1 + (2 * im + 1) / nMu;
        const sinW = Math.sqrt(Math.max(0, 1 - muW * muW));
        for (let ip = 0; ip < nPhi; ip++) {
          const phi = (ip + 0.5) / nPhi * Math.PI * 2;
          const dir = [sinW * Math.cos(phi), muW, sinW * Math.sin(phi)];
          const weight = (2 / nMu) * (Math.PI * 2 / nPhi);
          const cosSun = dir[0] * sun[0] + dir[1] * sun[1] + dir[2] * sun[2];
          const phR = rayleighPhase(cosSun), phM = miePhase(cosSun, s.mieG);
          // 光線の終端（大気上端 or 地面）
          const b = r0 * muW;
          let tEnd = -b + Math.sqrt(Math.max(b * b - (r0 * r0 - P.topRadiusKm ** 2), 0));
          let hitGround = false;
          if (muW < 0) {
            const disc = b * b - (r0 * r0 - P.groundRadiusKm ** 2);
            if (disc > 0) {
              const tN = -b - Math.sqrt(disc);
              if (tN > 0 && tN < tEnd) { tEnd = tN; hitGround = true; }
            }
          }
          if (tEnd <= 0) continue;
          const L1 = [0, 0, 0];
          const viewTau = [0, 0, 0];
          for (let i = 0; i < nStep; i++) {
            // 地表近く（密度が高い所）を細かくする二乗間隔
            const tA = tEnd * (i / nStep) ** 2, tB = tEnd * ((i + 1) / nStep) ** 2;
            const dt = tB - tA, t = (tA + tB) / 2;
            const px = dir[0] * t, py = r0 + dir[1] * t, pz = dir[2] * t;
            const rr = Math.hypot(px, py, pz);
            const alt = rr - P.groundRadiusKm;
            const den = atmosphereDensityAt(alt);
            const muS = (px * sun[0] + py * sun[1] + pz * sun[2]) / rr;
            const tSun = sampleTransmittanceLut(tLut, alt, muS);
            for (let k = 0; k < 3; k++) {
              const ext = coef.rayleigh[k] * den.rayleigh + coef.mieExt * den.mie + coef.ozone[k] * den.ozone;
              const Tview = Math.exp(-(viewTau[k] + ext * dt * 0.5));
              const scat = coef.rayleigh[k] * den.rayleigh * phR + coef.mieScat * den.mie * phM;
              L1[k] += Tview * tSun[k] * scat * dt;
              viewTau[k] += ext * dt;
            }
          }
          if (hitGround) {
            const px = dir[0] * tEnd, py = r0 + dir[1] * tEnd, pz = dir[2] * tEnd;
            const rr = Math.hypot(px, py, pz) || 1;
            const muS = (px * sun[0] + py * sun[1] + pz * sun[2]) / rr;
            const tSun = sampleTransmittanceLut(tLut, 0, muS);
            for (let k = 0; k < 3; k++) {
              L1[k] += Math.exp(-viewTau[k]) * s.groundAlbedo[k]
                * tSun[k] * Math.max(muS, 0) / Math.PI;
            }
          }
          for (let k = 0; k < 3; k++) F[k] += L1[k] * weight;
        }
      }
      const i = (y * w + x) * 3;
      data[i] = F[0]; data[i + 1] = F[1]; data[i + 2] = F[2];
    }
  }
  const closure = [0, 1, 2].map(k => {
    const scat = coef.rayleigh[k] + coef.mieScat;
    const ext = coef.rayleigh[k] + coef.mieExt + coef.ozone[k];
    const tauVertical = coef.rayleigh[k] * P.rayleighScaleHeightKm
      + coef.mieExt * P.mieScaleHeightKm + coef.ozone[k] * P.ozoneHalfWidthKm;
    return clamp((scat / Math.max(ext, 1e-9)) * (1 - Math.exp(-tauVertical)), 0, 0.85);
  });
  return {
    width: w, height: h, data, closure,
    key: [s.turbidity, s.rayleighScale, s.mieG, s.groundAlbedo.join(',')].join('/'),
    settings: s,
  };
}

/** 二重散乱 LUT からフルーエンス F（太陽強度1あたり）を引く（双線形）。 */
export function sampleMultiScatterLut(lut, altitudeKm, muSun) {
  if (!lut || !lut.data) return [0, 0, 0];
  const { width: w, height: h, data } = lut;
  const m = clamp(finite(muSun, 1), -1, 1);
  const q = Math.sign(m) * Math.pow(Math.abs(m), 2 / 3);
  const u = clamp01((q + 1) / 2) * (w - 1);
  const v = clamp01(Math.sqrt(clamp(finite(altitudeKm, 0), 0, 100) / 100)) * (h - 1);
  const x0 = Math.floor(u), y0 = Math.floor(v);
  const x1 = Math.min(x0 + 1, w - 1), y1 = Math.min(y0 + 1, h - 1);
  const fx = u - x0, fy = v - y0;
  const out = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const a = data[(y0 * w + x0) * 3 + k], b = data[(y0 * w + x1) * 3 + k];
    const c = data[(y1 * w + x0) * 3 + k], d = data[(y1 * w + x1) * 3 + k];
    out[k] = (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
  }
  return out;
}

/** order=3 の閉包倍率 [r,g,b]（order<=2 では [1,1,1]）。 */
export function multiScatterClosureFactor(lut, order) {
  if (!lut || !lut.closure || order < 3) return [1, 1, 1];
  return lut.closure.map(r => 1 / (1 - clamp(r, 0, 0.85)));
}

// skyRadiance が msLut を渡されなかったときの内部キャッシュ（設定キーで再利用）
let _msLutCache = null;
function cachedMultiScatterLut(s, tLut) {
  const key = [s.turbidity, s.rayleighScale, s.mieG, s.groundAlbedo.join(',')].join('/');
  if (!_msLutCache || _msLutCache.key !== key) {
    _msLutCache = buildMultiScatterLut(s, 32, 16, { transmittanceLut: tLut || undefined });
  }
  return _msLutCache;
}

const norm3 = v => {
  const a = Array.isArray(v) || ArrayBuffer.isView(v) ? v : [0, 1, 0];
  const l = Math.hypot(finite(a[0], 0), finite(a[1], 1), finite(a[2], 0)) || 1;
  return [finite(a[0], 0) / l, finite(a[1], 1) / l, finite(a[2], 0) / l];
};

/** 月の方向。太陽方向から月齢分だけ軌道をずらす近似（黄道面は太陽軌道と同面）。
 *  phase 0=新月（太陽と同じ向き）、0.5=満月（反対向き）。 */
export function moonDirection(sunDir, phase = 0.5) {
  const sun = norm3(sunDir);
  const { azimuthDeg, elevationDeg } = sunAnglesFromVector(sun[0], sun[1], sun[2]);
  const p = ((finite(phase, 0.5) % 1) + 1) % 1;
  // 月は太陽から東へ離れていく。高度は太陽軌道を位相分ずらした近似。
  const az = azimuthDeg + p * 360;
  const el = Math.asin(clamp(Math.sin((elevationDeg) * D) * Math.cos(p * Math.PI * 2)
    - Math.cos(elevationDeg * D) * Math.sin(p * Math.PI * 2) * 0.9, -1, 1)) / D;
  return sunVector(az, clamp(el, -90, 90));
}

/** 月の照らされ具合 0..1（満月=1、新月=0）。 */
export function moonIllumination(phase = 0.5) {
  const p = ((finite(phase, 0.5) % 1) + 1) % 1;
  return 0.5 - 0.5 * Math.cos(p * Math.PI * 2);
}

/**
 * 視線方向 dir の空放射 [r,g,b]（トーンマップ前、1を超え得る）。
 * 単一散乱積分 + 二重散乱（LUT、multiScatterOrder>=2）+ 地面反射。
 * 太陽と月の両方から散乱する。lut を渡すと太陽/月への透過率を LUT で引く。
 * msLut 省略時は設定キーでキャッシュした二重散乱 LUT を使う。
 * multiScatter=0 または order=1 では単一散乱のみ（従来と同一）。
 */
export function skyRadiance(dir, sunDir, settings = {}, lut = null, moonDir = null, msLut = null) {
  const s = normalizePhysicalAtmosphereSettings(settings);
  const P = ATMOSPHERE_PHYSICS;
  const view = norm3(dir);
  const sun = norm3(sunDir);
  const moon = moonDir ? norm3(moonDir) : moonDirection(sun, s.moonPhase);
  const coef = coefficients(s);
  const altKm = s.altitude / 1000;
  const r0 = P.groundRadiusKm + altKm;
  const muView = view[1];
  // 視線の終端: 大気上端か地面か
  const tTop = raySphereExit(r0, muView, P.topRadiusKm);
  let tEnd = tTop > 0 ? tTop : 0;
  let hitGround = false;
  if (muView < 0) {
    const b = r0 * muView, c = r0 * r0 - P.groundRadiusKm ** 2;
    const disc = b * b - c;
    if (disc > 0) {
      const tNear = -b - Math.sqrt(disc);
      if (tNear > 0 && (tEnd === 0 || tNear < tEnd)) { tEnd = tNear; hitGround = true; }
    }
  }
  if (tEnd <= 0) return [0, 0, 0];
  const cosSun = view[0] * sun[0] + view[1] * sun[1] + view[2] * sun[2];
  const cosMoon = view[0] * moon[0] + view[1] * moon[1] + view[2] * moon[2];
  const phaseR = rayleighPhase(cosSun), phaseM = miePhase(cosSun, s.mieG);
  const phaseRMoon = rayleighPhase(cosMoon), phaseMMoon = miePhase(cosMoon, s.mieG);
  const moonI = s.moonIntensity * moonIllumination(s.moonPhase);
  const n = s.steps;
  const dt = tEnd / n;
  const L = [0, 0, 0];
  const viewTau = [0, 0, 0]; // カメラからサンプル点までの光学深度
  const msOn = s.multiScatter > 0 && s.multiScatterOrder >= 2;
  const ms = msOn ? (msLut || cachedMultiScatterLut(s, lut)) : null;
  const msClosure = ms ? multiScatterClosureFactor(ms, s.multiScatterOrder) : [1, 1, 1];
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) * dt;
    // サンプル点（地球中心座標系: カメラは (0, r0, 0)）
    const px = view[0] * t, py = r0 + view[1] * t, pz = view[2] * t;
    const rr = Math.hypot(px, py, pz);
    const alt = rr - P.groundRadiusKm;
    const den = atmosphereDensityAt(alt);
    const up = [px / rr, py / rr, pz / rr];
    const muSun = up[0] * sun[0] + up[1] * sun[1] + up[2] * sun[2];
    const muMoon = up[0] * moon[0] + up[1] * moon[1] + up[2] * moon[2];
    const tSun = lut ? sampleTransmittanceLut(lut, alt, muSun) : atmosphereTransmittance(alt, muSun, s);
    const tMoon = moonI > 0
      ? (lut ? sampleTransmittanceLut(lut, alt, muMoon) : atmosphereTransmittance(alt, muMoon, s))
      : [0, 0, 0];
    // 二重散乱: 1回散乱した光のフルーエンス F（LUT）がこの点へ届き、
    // 等方近似の位相 1/(4π) で視線方向へ散る。太陽・月それぞれの
    // 天頂角で LUT を引く。order=3 は閉包倍率で3次以上を近似。
    const fSun = ms ? sampleMultiScatterLut(ms, alt, muSun) : null;
    const fMoon = ms && moonI > 0 ? sampleMultiScatterLut(ms, alt, muMoon) : null;
    for (let k = 0; k < 3; k++) {
      const ext = coef.rayleigh[k] * den.rayleigh + coef.mieExt * den.mie + coef.ozone[k] * den.ozone;
      // 区間中央までの透過率（半区間分を足す）
      const Tview = Math.exp(-(viewTau[k] + ext * dt * 0.5));
      const scatSun = coef.rayleigh[k] * den.rayleigh * phaseR + coef.mieScat * den.mie * phaseM;
      const scatMoon = coef.rayleigh[k] * den.rayleigh * phaseRMoon + coef.mieScat * den.mie * phaseMMoon;
      L[k] += Tview * (tSun[k] * scatSun * s.sunIntensity + tMoon[k] * scatMoon * moonI) * dt;
      if (ms) {
        const betaScat = coef.rayleigh[k] * den.rayleigh + coef.mieScat * den.mie;
        const fluence = fSun[k] * s.sunIntensity + (fMoon ? fMoon[k] * moonI : 0);
        L[k] += Tview * betaScat * fluence / (4 * Math.PI)
          * s.multiScatter * msClosure[k] * dt;
      }
      viewTau[k] += ext * dt;
    }
  }
  if (hitGround) {
    // 地面: 太陽・月の直接光の拡散反射 × 視線透過率
    const px = view[0] * tEnd, py = r0 + view[1] * tEnd, pz = view[2] * tEnd;
    const rr = Math.hypot(px, py, pz) || 1;
    const up = [px / rr, py / rr, pz / rr];
    const muSun = up[0] * sun[0] + up[1] * sun[1] + up[2] * sun[2];
    const muMoon = up[0] * moon[0] + up[1] * moon[1] + up[2] * moon[2];
    const tSun = lut ? sampleTransmittanceLut(lut, 0, muSun) : atmosphereTransmittance(0, muSun, s);
    const tMoon = lut ? sampleTransmittanceLut(lut, 0, muMoon) : atmosphereTransmittance(0, muMoon, s);
    for (let k = 0; k < 3; k++) {
      const irr = tSun[k] * s.sunIntensity * Math.max(muSun, 0)
        + tMoon[k] * moonI * Math.max(muMoon, 0);
      L[k] += Math.exp(-viewTau[k]) * s.groundAlbedo[k] * irr / Math.PI;
    }
  }
  return L.map(v => Math.max(0, v) * s.exposure);
}

/**
 * 太陽方向から、照明に使う値を物理計算で返す。sunLighting() と同じ形 +
 * transmittance / moon 系。既存の DayNightCycle は変えず、物理を使いたい
 * 呼び出し側がこちらを選ぶ。
 */
export function atmosphereLighting(sunDir, settings = {}, lut = null, msLut = null) {
  const s = normalizePhysicalAtmosphereSettings(settings);
  const sun = norm3(sunDir);
  const altKm = s.altitude / 1000;
  const T = lut ? sampleTransmittanceLut(lut, altKm, sun[1]) : atmosphereTransmittance(altKm, sun[1], s);
  const moon = moonDirection(sun, s.moonPhase);
  const Tm = lut ? sampleTransmittanceLut(lut, altKm, moon[1]) : atmosphereTransmittance(altKm, moon[1], s);
  const lum = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const sunLum = lum(T);
  const maxT = Math.max(T[0], T[1], T[2], 1e-6);
  const zenith = skyRadiance([0, 1, 0], sun, s, lut, moon, msLut);
  const horizonSun = skyRadiance(norm3([sun[0], 0.02, sun[2]]), sun, s, lut, moon, msLut);
  const horizonAnti = skyRadiance(norm3([-sun[0], 0.02, -sun[2]]), sun, s, lut, moon, msLut);
  const fog = horizonSun.map((v, k) => (v + horizonAnti[k]) / 2);
  const elevationDeg = Math.asin(clamp(sun[1], -1, 1)) / D;
  const moonI = s.moonIntensity * moonIllumination(s.moonPhase) * lum(Tm);
  return {
    elevationDeg,
    transmittance: T,
    // 太陽色は透過率そのもの（地平線で赤だけ残る）。強さは輝度で落とす。
    sunColor: T.map(v => v / maxT),
    sunIntensity: clamp(sunLum * 1.15, 0, 1.5),
    moonDirection: moon,
    moonColor: [0.62, 0.72, 1],
    moonIntensity: clamp(moonI * 0.35, 0, 0.6),
    ambientColor: zenith.map((v, k) => clamp01((v + fog[k]) / 2)),
    ambientIntensity: clamp(lum(zenith) * 1.6 + 0.02, 0, 1),
    skyTop: zenith.map(clamp01),
    skyHorizon: fog.map(clamp01),
    fogColor: fog.map(clamp01),
    daylight: smoothstep(-6, 12, elevationDeg),
    starOpacity: 1 - smoothstep(-8, 2, elevationDeg),
    discVisibility: smoothstep(-1.5, 1.5, elevationDeg),
  };
}

/** 季節プリセット。dayOfYear と、濁り・地面色の季節差（近似）。 */
export const SEASON_PRESETS = Object.freeze({
  spring: Object.freeze({ dayOfYear: 80, turbidity: 2.2, groundAlbedo: [0.22, 0.3, 0.2] }),
  summer: Object.freeze({ dayOfYear: 172, turbidity: 3, groundAlbedo: [0.2, 0.32, 0.18] }),
  autumn: Object.freeze({ dayOfYear: 266, turbidity: 1.8, groundAlbedo: [0.34, 0.26, 0.16] }),
  winter: Object.freeze({ dayOfYear: 355, turbidity: 1.4, groundAlbedo: [0.72, 0.76, 0.82] }),
});
export const SEASON_NAMES = Object.freeze(Object.keys(SEASON_PRESETS));

/**
 * 時刻・季節（通日）・緯度から太陽方向。赤緯と時角の標準式。
 * 既定緯度 35.7（東京付近）。DayNightCycle の固定軌道とは別物で、
 * 季節で日の出時刻・南中高度が変わる。
 */
export function sunDirectionFromTimeSeason(hours, dayOfYear = 172, latitudeDeg = 35.7) {
  const h = finite(hours, 12);
  const n = clamp(finite(dayOfYear, 172), 1, 365);
  const lat = clamp(finite(latitudeDeg, 35.7), -66.5, 66.5) * D;
  const decl = -23.44 * D * Math.cos(2 * Math.PI / 365 * (n + 10));
  const hourAngle = (h - 12) * 15 * D;
  const sinEl = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(hourAngle);
  const el = Math.asin(clamp(sinEl, -1, 1));
  const cosAz = (Math.sin(decl) - Math.sin(el) * Math.sin(lat)) / Math.max(Math.cos(el) * Math.cos(lat), 1e-9);
  let az = Math.acos(clamp(cosAz, -1, 1)) / D; // 北=0、東=90、南=180（時計回り）
  if (hourAngle > 0) az = 360 - az; // 午後は西側（180..360）
  // sunVector の方位規約も 0=北、+90=東、180=南。-180..180 へ畳むだけ。
  return sunVector(az > 180 ? az - 360 : az, el / D);
}

/**
 * 天候プリセット（1本化の入口）。各値は既存システムの設定へそのまま配れる形。
 * sunScale / ambientScale は雲による減光（物理大気の外側の近似）。
 */
export const WEATHER_PRESETS = Object.freeze({
  clear: Object.freeze({
    label: '快晴', turbidity: 1.6, sunScale: 1, ambientScale: 1,
    cloud: { enabled: true, coverage: 0.18, high: 0.3, low: 0.25, storm: 0 },
    rain: { enabled: false, rate: 0 },
    fog: { density: 0.0015, near: 120, far: 2400 },
  }),
  haze: Object.freeze({
    label: '霞', turbidity: 5, sunScale: 0.85, ambientScale: 1.05,
    cloud: { enabled: true, coverage: 0.3, high: 0.55, low: 0.3, storm: 0 },
    rain: { enabled: false, rate: 0 },
    fog: { density: 0.004, near: 60, far: 1200 },
  }),
  cloudy: Object.freeze({
    label: '曇り', turbidity: 3.2, sunScale: 0.45, ambientScale: 0.9,
    cloud: { enabled: true, coverage: 0.75, high: 0.5, low: 0.8, storm: 0.15 },
    rain: { enabled: false, rate: 0 },
    fog: { density: 0.003, near: 80, far: 1600 },
  }),
  overcast: Object.freeze({
    label: 'どんより', turbidity: 4, sunScale: 0.22, ambientScale: 0.8,
    cloud: { enabled: true, coverage: 0.97, high: 0.4, low: 1, storm: 0.45 },
    rain: { enabled: false, rate: 0 },
    fog: { density: 0.005, near: 50, far: 1000 },
  }),
  rain: Object.freeze({
    label: '雨', turbidity: 4.5, sunScale: 0.3, ambientScale: 0.85,
    cloud: { enabled: true, coverage: 0.92, high: 0.3, low: 1, storm: 0.8 },
    rain: { enabled: true, rate: 0.65 },
    fog: { density: 0.007, near: 35, far: 800 },
  }),
  fog: Object.freeze({
    label: '霧', turbidity: 6, sunScale: 0.35, ambientScale: 0.95,
    cloud: { enabled: true, coverage: 0.5, high: 0.2, low: 0.6, storm: 0.1 },
    rain: { enabled: false, rate: 0 },
    fog: { density: 0.02, near: 8, far: 260 },
  }),
  snow: Object.freeze({
    label: '雪', turbidity: 3.6, sunScale: 0.4, ambientScale: 1.1,
    cloud: { enabled: true, coverage: 0.9, high: 0.3, low: 0.95, storm: 0.35 },
    rain: { enabled: false, rate: 0 },
    fog: { density: 0.009, near: 25, far: 600 },
  }),
});
export const WEATHER_NAMES = Object.freeze(Object.keys(WEATHER_PRESETS));

/**
 * 天候名（または部分上書きオブジェクト）を、配布可能な1つの状態へ解決する。
 * 返り値: { name, label, atmosphere, cloud, rain, fog, sunScale, ambientScale }
 * atmosphere は物理大気設定（enabled は呼び出し側の現在値を引き継ぐ想定で
 * ここでは触らない。turbidity だけ天候が決める）。
 */
export function resolveWeather(weather = 'clear', overrides = {}) {
  const name = typeof weather === 'string' && WEATHER_PRESETS[weather] ? weather : 'clear';
  const base = WEATHER_PRESETS[name];
  const o = overrides && typeof overrides === 'object' ? overrides : {};
  return {
    name,
    label: base.label,
    atmosphere: { turbidity: clamp(finite(o.turbidity, base.turbidity), 1, 10) },
    cloud: { ...base.cloud, ...(o.cloud || {}) },
    rain: { ...base.rain, ...(o.rain || {}) },
    fog: { ...base.fog, ...(o.fog || {}) },
    sunScale: clamp(finite(o.sunScale, base.sunScale), 0, 1.5),
    ambientScale: clamp(finite(o.ambientScale, base.ambientScale), 0, 1.5),
  };
}

/**
 * 解決済み天候を既存システムへ配る。渡されたものだけ触る（全部任意）。
 * systems: { sky, cloud, rain, fogSystem }。sky は AtmosphereSky 想定
 * （setPhysicalAtmosphere があれば物理へ、無ければ setAtmosphere の
 * scattering/haze 近似へ寄せる）。fogSystem は FogSystem（apply 済み想定）。
 */
export function applyWeatherToSystems(state, systems = {}) {
  const st = state && state.cloud ? state : resolveWeather(state);
  const { sky, cloud, rain, fogSystem } = systems || {};
  if (sky) {
    if (typeof sky.setPhysicalAtmosphere === 'function') {
      sky.setPhysicalAtmosphere({ turbidity: st.atmosphere.turbidity });
    }
    if (typeof sky.setAtmosphere === 'function') {
      // 近似パレット側も天候に寄せておく（物理OFFへ戻したとき破綻しない）
      sky.setAtmosphere({
        scattering: clamp(2.2 - st.atmosphere.turbidity * 0.18, 0.4, 2),
        haze: clamp(st.fog.density * 45, 0.05, 1),
      });
    }
  }
  if (cloud && typeof cloud.setOptions === 'function') cloud.setOptions(st.cloud);
  if (rain && typeof rain.setOptions === 'function') rain.setOptions(st.rain);
  if (fogSystem) {
    fogSystem.density = st.fog.density;
    fogSystem.near = st.fog.near;
    fogSystem.far = st.fog.far;
  }
  return st;
}
