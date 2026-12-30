/**
 * 段階5: カメラの仕上げ（アンチエイリアス / 被写界深度 / モーションブラー /
 * ビネット / 色調整 / ブルームの膝と半径）の設定と CPU 参照計算。
 *
 * ここは純粋関数だけ。実際の描画は renderer.js の _postPass が同じ式を
 * GLSL で実行する。式を変えるときは両方を同時に変えること。
 *
 * 正直な制限（偽装しない）:
 * - FXAA は HDR 輝度に対する近似（トーンマップ前の輝度でエッジ判定する）。
 * - 被写界深度は深度テクスチャからのギャザー近似。前景のにじみ
 *   （ピント面より手前の物が背景へ滲む表現）は不完全。
 * - モーションブラーは既定ではカメラの動きだけ。motionBlur.velocityBuffer
 *   有効時は物体速度バッファ（src/velocity.js、剛体のみ）がある画素で
 *   物体の速度を使う。
 * - MSAA は描画先のマルチサンプル解決。対応サンプル数は環境依存。
 */
import { clampRange } from './transparent.js';

export const ANTIALIAS_MODES = Object.freeze(['fxaa', 'msaa', 'both']);
export const COLOR_GRADE_PRESET_NAMES = Object.freeze(['custom', 'natural', 'warm', 'cool', 'vivid', 'mono']);

/** プリセットの実効値。preset が custom 以外のときはこちらが優先される。 */
export const COLOR_GRADE_PRESETS = Object.freeze({
  natural: Object.freeze({ saturation: 1.05, contrast: 1.03, temperature: 0.05, tint: 0 }),
  warm: Object.freeze({ saturation: 1.08, contrast: 1.02, temperature: 0.35, tint: 0.05 }),
  cool: Object.freeze({ saturation: 0.95, contrast: 1.04, temperature: -0.35, tint: -0.05 }),
  vivid: Object.freeze({ saturation: 1.35, contrast: 1.12, temperature: 0.1, tint: 0 }),
  mono: Object.freeze({ saturation: 0, contrast: 1.08, temperature: 0, tint: 0 })
});

export const DEFAULT_ANTIALIAS_SETTINGS = Object.freeze({ enabled: false, mode: 'fxaa', samples: 4, strength: 1 });
export const DEFAULT_DEPTH_OF_FIELD_SETTINGS = Object.freeze({ enabled: false, focusDistance: 10, focusRange: 6, aperture: 2.8, focalLength: 35, maxBlur: 12 });
export const DEFAULT_MOTION_BLUR_SETTINGS = Object.freeze({ enabled: false, strength: 0.5, shutter: 0.5, samples: 12, velocityBuffer: false });
export const DEFAULT_VIGNETTE_SETTINGS = Object.freeze({ enabled: false, strength: 0.35, radius: 0.75, softness: 0.45 });
export const DEFAULT_COLOR_GRADE_SETTINGS = Object.freeze({ enabled: false, preset: 'custom', saturation: 1, contrast: 1, temperature: 0, tint: 0 });
/** ブルームへ段階5で足した2項目の既定値（0 / 1 で従来と同一）。 */
export const DEFAULT_BLOOM_FINISH_SETTINGS = Object.freeze({ softKnee: 0, radius: 1 });

export const CAMERA_FINISH_DEFAULTS = Object.freeze({
  antialias: DEFAULT_ANTIALIAS_SETTINGS,
  depthOfField: DEFAULT_DEPTH_OF_FIELD_SETTINGS,
  motionBlur: DEFAULT_MOTION_BLUR_SETTINGS,
  vignette: DEFAULT_VIGNETTE_SETTINGS,
  colorGrade: DEFAULT_COLOR_GRADE_SETTINGS
});

const bool = (v, d) => (v === undefined ? d : !!v);
const intRange = (v, lo, hi, d) => Math.round(clampRange(v, lo, hi, d));

/** 範囲外はクランプ、非有限・不正な列挙値は既定値へ戻す（例外は投げない）。 */
export function normalizeAntialiasSettings(o = {}) {
  const d = DEFAULT_ANTIALIAS_SETTINGS;
  return {
    enabled: bool(o.enabled, d.enabled),
    mode: ANTIALIAS_MODES.includes(o.mode) ? o.mode : d.mode,
    samples: intRange(o.samples, 2, 8, d.samples),
    strength: clampRange(o.strength, 0, 1, d.strength)
  };
}
export function normalizeDepthOfFieldSettings(o = {}) {
  const d = DEFAULT_DEPTH_OF_FIELD_SETTINGS;
  return {
    enabled: bool(o.enabled, d.enabled),
    focusDistance: clampRange(o.focusDistance, 0.1, 500, d.focusDistance),
    focusRange: clampRange(o.focusRange, 0.1, 200, d.focusRange),
    aperture: clampRange(o.aperture, 0.7, 22, d.aperture),
    focalLength: clampRange(o.focalLength, 8, 200, d.focalLength),
    maxBlur: clampRange(o.maxBlur, 0, 32, d.maxBlur)
  };
}
export function normalizeMotionBlurSettings(o = {}) {
  const d = DEFAULT_MOTION_BLUR_SETTINGS;
  return {
    enabled: bool(o.enabled, d.enabled),
    strength: clampRange(o.strength, 0, 2, d.strength),
    shutter: clampRange(o.shutter, 0, 1, d.shutter),
    samples: intRange(o.samples, 4, 24, d.samples),
    velocityBuffer: bool(o.velocityBuffer, d.velocityBuffer)
  };
}
export function normalizeVignetteSettings(o = {}) {
  const d = DEFAULT_VIGNETTE_SETTINGS;
  return {
    enabled: bool(o.enabled, d.enabled),
    strength: clampRange(o.strength, 0, 1, d.strength),
    radius: clampRange(o.radius, 0, 1.5, d.radius),
    softness: clampRange(o.softness, 0.01, 1, d.softness)
  };
}
export function normalizeColorGradeSettings(o = {}) {
  const d = DEFAULT_COLOR_GRADE_SETTINGS;
  return {
    enabled: bool(o.enabled, d.enabled),
    preset: COLOR_GRADE_PRESET_NAMES.includes(o.preset) ? o.preset : d.preset,
    saturation: clampRange(o.saturation, 0, 2, d.saturation),
    contrast: clampRange(o.contrast, 0, 2, d.contrast),
    temperature: clampRange(o.temperature, -1, 1, d.temperature),
    tint: clampRange(o.tint, -1, 1, d.tint)
  };
}
export function normalizeBloomFinishSettings(o = {}) {
  const d = DEFAULT_BLOOM_FINISH_SETTINGS;
  return {
    softKnee: clampRange(o.softKnee, 0, 1, d.softKnee),
    radius: clampRange(o.radius, 0.25, 4, d.radius)
  };
}
/** 5効果まとめて正規化する。欠けた効果は既定値（すべて OFF）になる。 */
export function normalizeCameraFinishSettings(o = {}) {
  return {
    antialias: normalizeAntialiasSettings(o.antialias || {}),
    depthOfField: normalizeDepthOfFieldSettings(o.depthOfField || {}),
    motionBlur: normalizeMotionBlurSettings(o.motionBlur || {}),
    vignette: normalizeVignetteSettings(o.vignette || {}),
    colorGrade: normalizeColorGradeSettings(o.colorGrade || {})
  };
}
/** preset が custom 以外ならプリセット値、custom なら保存値を実効値として返す。 */
export function resolveColorGrade(settings = {}) {
  const s = normalizeColorGradeSettings(settings);
  if (s.preset !== 'custom') return { ...COLOR_GRADE_PRESETS[s.preset] };
  return { saturation: s.saturation, contrast: s.contrast, temperature: s.temperature, tint: s.tint };
}

/**
 * 錯乱円の半径（px）。焦点距離では 0、focusRange（全幅）の内側でも 0。
 * 絞りが小さい（aperture の数値が小さい）ほど、焦点距離が長いほど強い。
 * depth はカメラからの距離（ワールド単位）。非有限・0以下は遠景として maxBlur。
 */
export function circleOfConfusionPx(depth, settings = {}) {
  const s = normalizeDepthOfFieldSettings(settings);
  if (!Number.isFinite(depth) || depth <= 0) return s.maxBlur;
  const excess = Math.max(0, Math.abs(depth - s.focusDistance) - s.focusRange / 2);
  if (excess === 0) return 0;
  const strength = (2.8 / s.aperture) * (s.focalLength / 35);
  const rel = excess / Math.max(depth, s.focusDistance);
  return s.maxBlur * Math.min(1, rel * 2 * strength);
}

const clamp01 = v => Math.max(0, Math.min(1, v));
/**
 * 色調整（CPU 参照、GLSL と同じ式・同じ順序）。
 * 色温度/色被りのゲイン → コントラスト（0.5 中心）→ 彩度（輝度中心）。
 * temperature 正 = 暖色、tint 正 = マゼンタ寄り。出力は 0..1 にクランプ。
 */
export function colorGradeRGB(rgb, settings = {}) {
  const g = resolveColorGrade(settings);
  const gains = [
    (1 + 0.15 * g.temperature) * (1 + 0.08 * g.tint),
    (1 + 0.03 * g.temperature) * (1 - 0.10 * g.tint),
    (1 - 0.15 * g.temperature) * (1 + 0.08 * g.tint)
  ];
  const c = [rgb[0] * gains[0], rgb[1] * gains[1], rgb[2] * gains[2]]
    .map(v => (v - 0.5) * g.contrast + 0.5);
  const l = c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
  return c.map(v => clamp01(l + (v - l) * g.saturation));
}

/**
 * ビネットの倍率（中心 1、四隅 1-strength）。
 * uv は 0..1。距離は四隅が sqrt(2) になるよう aspect で正規化する
 * （画面相対の楕円形ビネット）。radius の内側は 1、radius+softness で最暗。
 */
export function vignetteFactor(uv, settings = {}, aspect = 1) {
  const s = normalizeVignetteSettings(settings);
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const px = (uv[0] - 0.5) * 2 * a, py = (uv[1] - 0.5) * 2;
  const dist = Math.hypot(px, py) / Math.hypot(a, 1) * Math.SQRT2;
  const t = clamp01((dist - s.radius) / Math.max(s.softness, 1e-4));
  return 1 - s.strength * (t * t * (3 - 2 * t));
}

function transformVec4(m, x, y, z, w) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12] * w,
    m[1] * x + m[5] * y + m[9] * z + m[13] * w,
    m[2] * x + m[6] * y + m[10] * z + m[14] * w,
    m[3] * x + m[7] * y + m[11] * z + m[15] * w
  ];
}
/**
 * カメラの動きによる画面速度（CPU 参照）。uv 0..1、depth は深度バッファ値 0..1。
 * 現在の逆VPでワールド位置を復元し、前フレームVPで再投影して差を取る。
 * 戻り値は UV 単位/フレーム（現在位置 - 前フレーム位置）。
 * prevViewProjection が無い（初回フレーム）ときは [0, 0]。
 * settings を渡すと strength * shutter 倍した「ぼかしの広がり」を返す。
 * 物体自体の動きは含まない（速度バッファ側は src/velocity.js）。
 */
export function motionBlurVelocity(uv, depth, prevViewProjection, inverseViewProjection, settings) {
  if (!prevViewProjection || !inverseViewProjection) return [0, 0];
  const ndc = [uv[0] * 2 - 1, uv[1] * 2 - 1, clamp01(Number.isFinite(depth) ? depth : 1) * 2 - 1];
  const world = transformVec4(inverseViewProjection, ndc[0], ndc[1], ndc[2], 1);
  if (!world[3]) return [0, 0];
  const prev = transformVec4(prevViewProjection, world[0] / world[3], world[1] / world[3], world[2] / world[3], 1);
  if (!prev[3]) return [0, 0];
  let vx = uv[0] - (prev[0] / prev[3] * 0.5 + 0.5);
  let vy = uv[1] - (prev[1] / prev[3] * 0.5 + 0.5);
  if (settings) {
    const s = normalizeMotionBlurSettings(settings);
    vx *= s.strength * s.shutter; vy *= s.strength * s.shutter;
  }
  return [vx, vy];
}

/** 分類は FEATURE_MATRIX.md の6区分。実描画は未確認のため見た目は NOT VERIFIED。 */
export const CAMERA_FINISH_STATUS = Object.freeze({
  fxaa: 'PARTIAL (luminance-edge blur on HDR values before tonemap; approximation, not full FXAA 3.11)',
  msaa: 'PARTIAL (multisample render target resolve; sample count capped by MAX_SAMPLES and context antialias option)',
  depthOfField: 'PARTIAL (depth-texture gather; foreground bleed is incomplete, no bokeh shape)',
  motionBlur: 'PARTIAL (camera motion via previous view-projection; velocityBuffer opt-in uses rigid-object velocity where available)',
  vignette: 'IMPLEMENTED',
  colorGrade: 'IMPLEMENTED (applied after tonemap)',
  bloomSoftKneeRadius: 'IMPLEMENTED (softKnee 0 / radius 1 reproduce previous bloom)',
  objectVelocityBuffer: 'PARTIAL (rigid transforms only; skinning/morph/spin/transparent excluded, see src/velocity.js)',
  realGpuRendering: 'NOT VERIFIED'
});
