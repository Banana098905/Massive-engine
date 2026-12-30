import { RingStat } from './util.js';

/**
 * R12: 品質・性能。
 *
 * 品質段（low/medium/high/ultra）は「上限」として効く。作者が手動で
 * 設定した値（SSR の steps、ボリュメトリクスの品質、反射解像度など）を
 * 品質段より重い側へは上書きせず、軽い側だけへ抑える。手動設定そのものは
 * 書き換えないので、品質段を上げ直せば手動値がそのまま戻る（手動制御の出口）。
 * 既定は従来どおり high で、renderScale / shadows / shadowMapSize / lodBias の
 * 既存4項目の値は変更していない（既定互換）。
 */
export const QUALITY_NAMES = Object.freeze(['low', 'medium', 'high', 'ultra']);

export const QUALITY_STATUS = Object.freeze({
  implementation: 'PARTIAL',
  note: '品質段は反射/影/雲/ポストの上限として効く。実GPUのfpsは端末依存で、計測表示は本人の実機が判断材料。WebGPU未対応。'
});

export const QUALITY_PRESETS = {
  low: {
    renderScale: 0.6, shadows: false, shadowMapSize: 1024, lodBias: 2,
    maxPixelRatio: 1, reflectionResolution: 256, probeResolution: 128, probeCapturesPerFrame: 1,
    cloudQuality: 'low', rainQuality: 'low', fogQuality: 'low',
    postResolutionScale: 0.75, ssrSteps: 16, ssrResolutionScale: 0.25,
    volumetricQuality: 'low', volumetricLocalLights: 2, causticsResolution: 128, bloomIterations: 2, aoEnabled: false,
    motionBlurSamples: 4, antialiasSamples: 2
  },
  medium: {
    renderScale: 0.8, shadows: true, shadowMapSize: 1024, lodBias: 1.25,
    maxPixelRatio: 1.5, reflectionResolution: 512, probeResolution: 256, probeCapturesPerFrame: 2,
    cloudQuality: 'medium', rainQuality: 'medium', fogQuality: 'medium',
    postResolutionScale: 1, ssrSteps: 32, ssrResolutionScale: 0.5,
    volumetricQuality: 'medium', volumetricLocalLights: 4, causticsResolution: 256, bloomIterations: 3, aoEnabled: true,
    motionBlurSamples: 8, antialiasSamples: 4
  },
  high: {
    renderScale: 1, shadows: true, shadowMapSize: 2048, lodBias: 1,
    maxPixelRatio: 2, reflectionResolution: 2048, probeResolution: 512, probeCapturesPerFrame: 2,
    cloudQuality: 'high', rainQuality: 'high', fogQuality: 'high',
    postResolutionScale: 1, ssrSteps: 64, ssrResolutionScale: 0.5,
    volumetricQuality: 'high', volumetricLocalLights: 8, causticsResolution: 512, bloomIterations: 4, aoEnabled: true,
    motionBlurSamples: 12, antialiasSamples: 4
  },
  ultra: {
    renderScale: 1, shadows: true, shadowMapSize: 4096, lodBias: 0.8,
    maxPixelRatio: 2, reflectionResolution: 2048, probeResolution: 512, probeCapturesPerFrame: 2,
    cloudQuality: 'high', rainQuality: 'high', fogQuality: 'high',
    postResolutionScale: 1, ssrSteps: 96, ssrResolutionScale: 1,
    volumetricQuality: 'ultra', volumetricLocalLights: 12, causticsResolution: 1024, bloomIterations: 6, aoEnabled: true,
    motionBlurSamples: 16, antialiasSamples: 8
  }
};

const SYSTEM_QUALITIES = ['low', 'medium', 'high'];
const VOLUMETRIC_QUALITIES_LOCAL = ['low', 'medium', 'high', 'ultra'];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const finite = (v, fallback) => (Number.isFinite(v) ? v : fallback);

/** 品質設定を正規化する。未知の段名は RangeError、数値は範囲へクランプ。 */
export function normalizeQualitySettings(input) {
  if (typeof input === 'string') {
    if (!QUALITY_PRESETS[input]) throw new RangeError('未知の品質プリセット: ' + input);
    return { name: input, ...QUALITY_PRESETS[input] };
  }
  const src = input && typeof input === 'object' ? input : {};
  const baseName = QUALITY_PRESETS[src.name] ? src.name : 'high';
  const base = QUALITY_PRESETS[baseName];
  const out = { name: src.name === undefined ? baseName : 'custom' };
  out.renderScale = clamp(finite(src.renderScale, base.renderScale), 0.25, 2);
  out.shadows = src.shadows === undefined ? base.shadows : !!src.shadows;
  out.shadowMapSize = clamp(Math.round(finite(src.shadowMapSize, base.shadowMapSize)), 256, 8192);
  out.lodBias = clamp(finite(src.lodBias, base.lodBias), 0.1, 8);
  out.maxPixelRatio = clamp(finite(src.maxPixelRatio, base.maxPixelRatio), 0.5, 4);
  out.reflectionResolution = clamp(Math.round(finite(src.reflectionResolution, base.reflectionResolution)), 64, 4096);
  out.probeResolution = clamp(Math.round(finite(src.probeResolution, base.probeResolution)), 32, 512);
  out.probeCapturesPerFrame = clamp(Math.round(finite(src.probeCapturesPerFrame, base.probeCapturesPerFrame)), 1, 2);
  for (const key of ['cloudQuality', 'rainQuality', 'fogQuality']) {
    out[key] = SYSTEM_QUALITIES.includes(src[key]) ? src[key] : base[key];
  }
  out.postResolutionScale = clamp(finite(src.postResolutionScale, base.postResolutionScale), 0.25, 1);
  out.ssrSteps = clamp(Math.round(finite(src.ssrSteps, base.ssrSteps)), 8, 128);
  out.ssrResolutionScale = clamp(finite(src.ssrResolutionScale, base.ssrResolutionScale), 0.25, 1);
  out.volumetricQuality = VOLUMETRIC_QUALITIES_LOCAL.includes(src.volumetricQuality) ? src.volumetricQuality : base.volumetricQuality;
  out.volumetricLocalLights = clamp(Math.round(finite(src.volumetricLocalLights, base.volumetricLocalLights)), 0, 12);
  out.causticsResolution = [64, 128, 256, 512, 1024].includes(src.causticsResolution) ? src.causticsResolution : base.causticsResolution;
  out.bloomIterations = clamp(Math.round(finite(src.bloomIterations, base.bloomIterations)), 1, 6);
  out.aoEnabled = src.aoEnabled === undefined ? base.aoEnabled : !!src.aoEnabled;
  out.motionBlurSamples = clamp(Math.round(finite(src.motionBlurSamples, base.motionBlurSamples)), 4, 24);
  out.antialiasSamples = clamp(Math.round(finite(src.antialiasSamples, base.antialiasSamples)), 2, 8);
  return out;
}

/**
 * 自動最適化の段階を品質設定へ合成した「実効品質」を返す（純粋関数）。
 * adaptiveLevel が上がるほど renderScale / 影 / 反射 / ポストの上限が下がる。
 */
export function effectiveQualitySettings(quality, adaptiveLevel = 0) {
  const q = normalizeQualitySettings(quality);
  const level = clamp(Math.round(finite(adaptiveLevel, 0)), 0, ADAPTIVE_STEPS.length - 1);
  const step = ADAPTIVE_STEPS[level];
  const out = { ...q, adaptiveLevel: level };
  out.renderScale = Math.max(0.25, q.renderScale * step.scale);
  out.shadows = q.shadows && step.shadow > 0;
  out.shadowMapSize = Math.max(256, Math.round(q.shadowMapSize * (step.shadow || 1)));
  out.lodBias = q.lodBias * step.lod;
  out.reflectionResolution = Math.max(64, Math.round(q.reflectionResolution * step.reflection));
  out.probeResolution = Math.max(32, Math.round(q.probeResolution * step.reflection));
  out.probeCapturesPerFrame = Math.min(q.probeCapturesPerFrame, step.probeCaptures);
  // コースティクス解像度も反射と同じ倍率で下げ、段（64..1024）へ丸める
  out.causticsResolution = [64, 128, 256, 512, 1024].reduce((best, r) =>
    (r <= Math.max(64, q.causticsResolution * step.reflection) ? r : best), 64);
  out.postResolutionScale = Math.max(0.25, q.postResolutionScale * step.post);
  out.ssrSteps = Math.max(8, Math.round(q.ssrSteps * step.post));
  out.ssrResolutionScale = Math.max(0.25, q.ssrResolutionScale * step.post);
  out.bloomIterations = Math.max(1, Math.round(q.bloomIterations * step.post));
  out.motionBlurSamples = Math.max(4, Math.round(q.motionBlurSamples * step.post));
  out.antialiasSamples = Math.max(2, Math.round(q.antialiasSamples * step.post));
  if (step.cloud) {
    const rank = SYSTEM_QUALITIES.indexOf(q.cloudQuality);
    out.cloudQuality = SYSTEM_QUALITIES[Math.max(0, rank - step.cloud)];
    out.rainQuality = SYSTEM_QUALITIES[Math.max(0, SYSTEM_QUALITIES.indexOf(q.rainQuality) - step.cloud)];
    out.fogQuality = SYSTEM_QUALITIES[Math.max(0, SYSTEM_QUALITIES.indexOf(q.fogQuality) - step.cloud)];
  }
  if (step.volumetric) {
    const rank = VOLUMETRIC_QUALITIES_LOCAL.indexOf(q.volumetricQuality);
    out.volumetricQuality = VOLUMETRIC_QUALITIES_LOCAL[Math.max(0, rank - step.volumetric)];
    out.volumetricLocalLights = Math.max(0, Math.round(q.volumetricLocalLights / (1 + step.volumetric)));
  }
  if (level >= 5) out.aoEnabled = false;
  return out;
}

/**
 * ポスト効果の設定へ品質上限を適用したコピーを返す（元の設定は書き換えない）。
 * enabled は作者の指定を尊重する。ただし ao は品質段で無効化できる
 * （low と自動最適化の深い段階だけ。手動で戻すには品質段を上げる）。
 */
export function capPostEffectSettings(name, settings, quality) {
  const q = normalizeQualitySettings(quality);
  const out = { ...(settings || {}) };
  if (name === 'ssr') {
    if (Number.isFinite(out.steps)) out.steps = Math.min(out.steps, q.ssrSteps);
    if (Number.isFinite(out.resolutionScale)) out.resolutionScale = Math.min(out.resolutionScale, q.ssrResolutionScale);
  } else if (name === 'volumetric') {
    const rank = VOLUMETRIC_QUALITIES_LOCAL.indexOf(out.quality);
    const cap = VOLUMETRIC_QUALITIES_LOCAL.indexOf(q.volumetricQuality);
    if (rank > cap) { out.quality = q.volumetricQuality; out.steps = 0; out.resolutionScale = 0; }
    // 点・スポット散乱の灯数は品質段が上限（0=品質段に従う、を上限値へ解決）
    out.maxLocalLights = Number.isFinite(out.maxLocalLights) && out.maxLocalLights > 0
      ? Math.min(out.maxLocalLights, q.volumetricLocalLights) : q.volumetricLocalLights;
    // 多重散乱の次数は low 段で2次までに抑える（3次閉包は medium 以上）
    if (Number.isFinite(out.multiScatterOrder) && q.volumetricQuality === 'low')
      out.multiScatterOrder = Math.min(out.multiScatterOrder, 2);
  } else if (name === 'bloom') {
    if (Number.isFinite(out.iterations)) out.iterations = Math.min(out.iterations, q.bloomIterations);
  } else if (name === 'motionBlur') {
    if (Number.isFinite(out.samples)) out.samples = Math.min(out.samples, q.motionBlurSamples);
  } else if (name === 'antialias') {
    if (Number.isFinite(out.samples)) out.samples = Math.min(out.samples, q.antialiasSamples);
  } else if (name === 'ao') {
    if (!q.aoEnabled) out.enabled = false;
  }
  return out;
}

/**
 * 端末に応じた推奨品質（純粋関数）。スマホ既定は medium / maxPixelRatio 1.5 /
 * 自動最適化（目標30fps・下限0.5）で、実験場スマホ対応の既定と一致する。
 */
export function recommendedQualityForDevice(device = {}) {
  const mobile = !!device.mobile;
  const cores = finite(device.hardwareConcurrency, 0);
  const memory = finite(device.deviceMemory, 0);
  if (mobile) {
    const weak = (cores > 0 && cores <= 4) || (memory > 0 && memory <= 2);
    return {
      quality: weak ? 'low' : 'medium', maxPixelRatio: weak ? 1 : 1.5,
      adaptiveQuality: { targetFps: 30, minScale: 0.5 }, reason: weak ? 'mobile (weak)' : 'mobile'
    };
  }
  const strong = cores >= 8 && (memory === 0 || memory >= 8);
  return {
    quality: strong ? 'ultra' : 'high', maxPixelRatio: 2,
    adaptiveQuality: false, reason: strong ? 'desktop (strong)' : 'desktop'
  };
}

/** fps 計測の要約（純粋関数）。表示用に丸める前の生値を返す。 */
export function summarizeFrameStats(samples = {}) {
  const frameMs = finite(samples.frameMs, 0);
  const fps = finite(samples.fps, frameMs > 0 ? 1000 / frameMs : 0);
  return {
    fps, frameMs,
    cpuMs: finite(samples.cpuMs, 0), updateMs: finite(samples.updateMs, 0),
    renderMs: finite(samples.renderMs, 0),
    gpuMs: samples.gpuMs === undefined ? null : samples.gpuMs,
    frameP50Ms: finite(samples.frameP50Ms, frameMs),
    frameP95Ms: finite(samples.frameP95Ms, frameMs),
    frameMaxMs: finite(samples.frameMaxMs, frameMs),
    drawCalls: finite(samples.drawCalls, 0), triangles: finite(samples.triangles, 0)
  };
}

/** 品質を下げる段階（level 0 = 設定そのまま）。scale は renderScale への倍率、shadow は影解像度の倍率(0=影なし)。
 *  R12: reflection / post は上限への倍率、cloud / volumetric は段を下げる数。 */
export const ADAPTIVE_STEPS = [
  { scale: 1, shadow: 1, lod: 1, reflection: 1, post: 1, cloud: 0, volumetric: 0, probeCaptures: 2 },
  { scale: 0.9, shadow: 1, lod: 1, reflection: 1, post: 1, cloud: 0, volumetric: 0, probeCaptures: 2 },
  { scale: 0.8, shadow: 1, lod: 1, reflection: 0.75, post: 0.85, cloud: 0, volumetric: 1, probeCaptures: 2 },
  { scale: 0.8, shadow: 0.5, lod: 1, reflection: 0.5, post: 0.75, cloud: 1, volumetric: 1, probeCaptures: 1 },
  { scale: 0.7, shadow: 0.5, lod: 1.5, reflection: 0.5, post: 0.6, cloud: 1, volumetric: 2, probeCaptures: 1 },
  { scale: 0.7, shadow: 0, lod: 1.5, reflection: 0.35, post: 0.5, cloud: 2, volumetric: 2, probeCaptures: 1 },
  { scale: 0.6, shadow: 0, lod: 2, reflection: 0.25, post: 0.5, cloud: 2, volumetric: 3, probeCaptures: 1 },
  { scale: 0.5, shadow: 0, lod: 3, reflection: 0.25, post: 0.4, cloud: 2, volumetric: 3, probeCaptures: 1 }
];

/**
 * フレーム時間に応じて動的解像度・影品質・LOD距離を調整する。
 * 注意: ブラウザのフレーム間隔は垂直同期の上限(例 60Hz→16.7ms)で頭打ちになる。
 * 品質を戻す判断には CPU 時間（と取得できれば GPU 時間）の余裕を使うため、GPU 負荷は完全には検知できない。
 */
export class AdaptiveQuality {
  constructor(o = {}) {
    this.enabled = o.enabled !== false; this.targetFps = o.targetFps || 60; this.minScale = o.minScale || 0.5;
    this.level = 0; this.maxLevel = ADAPTIVE_STEPS.length - 1; this.frames = new RingStat(30); this.cpu = new RingStat(30); this.gpu = new RingStat(30);
    this.lastChange = -1e9; this.upCooldown = o.upCooldownMs || 4000; this._lastUp = -1e9; this._since = 0; this.changes = 0;
  }
  get step() { return ADAPTIVE_STEPS[this.level]; }
  reset() { this.level = 0; this.frames.clear(); this.cpu.clear(); this.gpu.clear(); this._since = 0; }
  /** @returns {boolean} レベルが変わったか */
  tick(frameMs, cpuMs, gpuMs, nowMs) {
    if (!this.enabled) return false;
    this.frames.push(frameMs); this.cpu.push(cpuMs); if (gpuMs != null) this.gpu.push(gpuMs);
    if (++this._since < 15 || this.frames.n < 30) return false; this._since = 0;
    const target = 1000 / this.targetFps, avg = this.frames.mean();
    if (avg > target * 1.15 && this.level < this.maxLevel && nowMs - this.lastChange > 1000) {
      if (nowMs - this._lastUp < 6000) this.upCooldown = Math.min(30000, this.upCooldown * 2); // 上げ下げの振動を抑える
      this.level++; this.lastChange = nowMs; this.changes++; this.frames.clear(); return true;
    }
    const gpuOk = this.gpu.n === 0 || this.gpu.mean() < target * 0.7;
    if (avg < target * 1.08 && this.cpu.mean() < target * 0.6 && gpuOk && this.level > 0 && nowMs - this.lastChange > this.upCooldown) {
      this.level--; this.lastChange = nowMs; this._lastUp = nowMs; this.changes++; this.frames.clear(); return true;
    }
    return false;
  }
}
