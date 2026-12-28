/**
 * 太陽の角度と、高度に連動する光の色・強さ（すべて純粋関数）。
 *
 * 方位の基準（ワールド座標は Y が上）:
 *   方位 0 度 = -Z（北）、+90 度 = +X（東）、180/-180 度 = +Z（南）、-90 度 = -X（西）。
 *   上から見て時計回りが正。高度 0 度 = 地平線、90 度 = 真上。
 */
export const SUN_AZIMUTH_RANGE = Object.freeze([-180, 180]);
export const SUN_ELEVATION_RANGE = Object.freeze([-10, 90]);
const D = Math.PI / 180;
const num = (v, d) => (Number.isFinite(v) ? v : d);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const wrap180 = a => (a > 180 || a < -180 ? ((((a + 180) % 360) + 360) % 360) - 180 : a);

/** 角度 → 「太陽のある向き」の単位ベクトル。NaN は 0 度 / 45 度として扱う。 */
export function sunVector(azimuthDeg, elevationDeg) {
  const a = wrap180(num(azimuthDeg, 0)) * D, e = clamp(num(elevationDeg, 45), -90, 90) * D, c = Math.cos(e);
  return [c * Math.sin(a), Math.sin(e), -c * Math.cos(a)];
}
/** 「太陽のある向き」→ 角度。 */
export function sunAnglesFromVector(x, y, z) {
  const l = Math.hypot(x, y, z) || 1;
  return { azimuthDeg: Math.atan2(x, -z) / D, elevationDeg: Math.asin(clamp(y / l, -1, 1)) / D };
}
/** 時刻(0-24) → 角度。DayNightCycle の時刻駆動と同じ軌道（高度は -10 度で打ち切らない）。 */
export function sunAnglesFromTime(hours) {
  const a = (num(hours, 12) / 24) * Math.PI * 2 - Math.PI / 2;
  return sunAnglesFromVector(Math.cos(a), Math.sin(a), 0.25);
}

/* 高度(度)ごとのキーフレーム。間は線形補間。 */
const KEYS = [
  //  高度  太陽色              強さ  環境光色            強さ  天頂                 地平線               霧
  [-10, [0.45, 0.55, 0.85], 0.00, [0.40, 0.50, 0.82], 0.30, [0.006, 0.012, 0.050], [0.030, 0.060, 0.150], [0.030, 0.056, 0.135]],
  [-4, [0.95, 0.40, 0.25], 0.00, [0.46, 0.52, 0.82], 0.31, [0.040, 0.070, 0.220], [0.420, 0.180, 0.260], [0.280, 0.160, 0.280]],
  [0, [1.00, 0.45, 0.22], 0.25, [0.60, 0.62, 0.82], 0.33, [0.120, 0.200, 0.500], [0.950, 0.400, 0.260], [0.720, 0.360, 0.360]],
  [8, [1.00, 0.60, 0.30], 0.90, [0.64, 0.74, 0.90], 0.36, [0.170, 0.340, 0.700], [1.000, 0.540, 0.380], [0.880, 0.540, 0.460]],
  [20, [1.00, 0.82, 0.58], 1.00, [0.78, 0.87, 0.98], 0.40, [0.150, 0.420, 0.800], [0.820, 0.760, 0.740], [0.740, 0.720, 0.760]],
  [45, [1.00, 0.95, 0.87], 1.05, [0.86, 0.94, 1.00], 0.42, [0.050, 0.290, 0.760], [0.480, 0.730, 0.980], [0.480, 0.700, 0.930]],
  [90, [1.00, 0.98, 0.94], 1.10, [0.88, 0.95, 1.00], 0.43, [0.030, 0.240, 0.720], [0.440, 0.700, 0.980], [0.440, 0.680, 0.930]],
];
const mix = (a, b, t) => (Array.isArray(a) ? a.map((v, i) => v + (b[i] - v) * t) : a + (b - a) * t);
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/**
 * 太陽の高度と方位から、空・霧・環境光・方向光の値を返す。
 * 太陽が高度 -2 度より下では方向光は「月明かり」(反対方位・高度35度・青く弱い光) になる。
 * 戻り値の強さは基準値（昼 ≒ 1.0）。利用側で倍率を掛ける。
 */
export function sunLighting(elevationDeg, azimuthDeg = 0) {
  const e = clamp(num(elevationDeg, 45), -10, 90), az = wrap180(num(azimuthDeg, 0));
  let i = 0; while (i < KEYS.length - 2 && e > KEYS[i + 1][0]) i++;
  const A = KEYS[i], B = KEYS[i + 1], t = clamp((e - A[0]) / (B[0] - A[0]), 0, 1);
  const k = A.map((v, j) => (j === 0 ? e : mix(v, B[j], t)));
  const moon = e < -2;
  const moonAmount = moon ? 0.22 * (1 - smooth(-7, -2, e)) : 0;
  const lightElevation = moon ? 35 : Math.max(e, 1.5), lightAzimuth = moon ? wrap180(az + 180) : az;
  return {
    elevationDeg: e, azimuthDeg: az, moon,
    lightAzimuthDeg: lightAzimuth, lightElevationDeg: lightElevation,
    sunColor: moon ? [0.55, 0.68, 1.0] : k[1], sunIntensity: moon ? moonAmount : k[2] * smooth(-2, 0, e),
    ambientColor: k[3], ambientIntensity: k[4],
    skyTop: k[5], skyHorizon: k[6], fogColor: k[7],
    daylight: smooth(-6, 12, e), starOpacity: 1 - smooth(-8, 2, e), discVisibility: smooth(-1.5, 1.5, e),
  };
}
