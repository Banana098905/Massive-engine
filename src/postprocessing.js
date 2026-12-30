/** Configurable post-processing stack. Effects are evaluated in registration order. */
import {
  DEFAULT_ANTIALIAS_SETTINGS, DEFAULT_DEPTH_OF_FIELD_SETTINGS, DEFAULT_MOTION_BLUR_SETTINGS,
  DEFAULT_VIGNETTE_SETTINGS, DEFAULT_COLOR_GRADE_SETTINGS, DEFAULT_BLOOM_FINISH_SETTINGS,
  ANTIALIAS_MODES, COLOR_GRADE_PRESET_NAMES
} from './camera-finish.js';
import { DEFAULT_SSR_SETTINGS } from './ssr.js';
import { DEFAULT_TAA_SETTINGS } from './taa.js';
import { DEFAULT_VOLUMETRIC_SETTINGS, VOLUMETRIC_QUALITIES } from './volumetric.js';
import { DEFAULT_AO_SETTINGS, AO_MODES } from './gi.js';
const EFFECT_DEFAULTS = {
  posterize: { enabled: false, levels: 6 },
  dithering: { enabled: false, strength: 0.12 },
  outline: { enabled: false, threshold: 0.12, color: [0, 0, 0] },
  pixelation: { enabled: false, pixelSize: 3 },
  // P3: HDR の圧縮。mode は 'aces' | 'reinhard' | 'filmic'
  toneMapping: { enabled: false, mode: 'aces', exposure: 1 },
  // P3: 明部抽出 + ぼかし + 合成。段階5: softKnee（抽出の膝）/ radius（ぼかし半径倍率）
  bloom: { enabled: false, threshold: 0.8, intensity: 0.6, iterations: 3, ...DEFAULT_BLOOM_FINISH_SETTINGS },
  // R9: 画面空間 AO。mode:'indirect'（既定）は間接光だけを暗くし直接光は暗くしない。
  // mode:'final' は従来どおり最終色全体に掛ける。
  ao: { ...DEFAULT_AO_SETTINGS },
  // 段階5: カメラの仕上げ（既定はすべて OFF。設定の詳細は camera-finish.js）
  antialias: { ...DEFAULT_ANTIALIAS_SETTINGS },
  depthOfField: { ...DEFAULT_DEPTH_OF_FIELD_SETTINGS },
  motionBlur: { ...DEFAULT_MOTION_BLUR_SETTINGS },
  vignette: { ...DEFAULT_VIGNETTE_SETTINGS },
  colorGrade: { ...DEFAULT_COLOR_GRADE_SETTINGS },
  // R5: 画面空間反射（既定OFF。Material.ssr > 0 の面だけが反射を受ける）
  ssr: { ...DEFAULT_SSR_SETTINGS },
  // R7: 時間的アンチエイリアス（既定OFF。MSAAとは併用しない）
  taa: { ...DEFAULT_TAA_SETTINGS },
  // R8: ボリュメトリクス（既定OFF。レイマーチ霧・雲・水中。steps/resolutionScale の 0 は品質段の値）
  volumetric: { ...DEFAULT_VOLUMETRIC_SETTINGS }
};

export const TONEMAP_MODES = Object.freeze(['aces', 'reinhard', 'filmic']);

/**
 * P3: トーンマッピング（CPU 参照）。shader と同じ式。
 * 入力・出力は [r,g,b]（0..1 にクランプしない入力も可）。露出は入力に掛ける。
 */
export function toneMapRGB(rgb, mode = 'aces', exposure = 1) {
  const e = Number.isFinite(exposure) ? Math.max(0, exposure) : 1;
  const x = [rgb[0] * e, rgb[1] * e, rgb[2] * e];
  const clamp0 = v => (v < 0 ? 0 : v);
  if (mode === 'reinhard') return x.map(v => clamp0(v) / (1 + clamp0(v)));
  if (mode === 'filmic') return x.map(v => { const q = clamp0(v); const t = q / (q + 2.2); return t * (t * 1.4 + 0.1) / (t * 1.4 + 0.25); });
  // ACES (Narkowicz approximation)
  return x.map(v => { const q = clamp0(v) * 0.6; return Math.min(1, Math.max(0, (q * (2.51 * q + 0.03)) / (q * (2.43 * q + 0.59) + 0.14))); });
}

export class PostProcessPipeline {
  constructor(options = {}) {
    this.enabled = options.enabled !== false;
    this.resolutionScale = options.resolutionScale === undefined ? 1 : clamp(options.resolutionScale, 0.25, 1);
    this.effects = new Map(Object.entries(EFFECT_DEFAULTS).map(([name, defaults]) => [name, { ...defaults, ...(options.effects && options.effects[name]) }]));
    this.customShaders = new Map();
    this.revision = 0;
  }
  setEnabled(enabled) { this.enabled = !!enabled; return this; }
  setEffect(name, options = {}) {
    const effect = this.effects.get(name);
    if (!effect) throw new RangeError(`Unknown post-process effect: ${name}`);
    const next = { ...effect, ...options };
    if (name === 'posterize') next.levels = Math.max(2, Math.min(32, Math.round(finite(next.levels, 'levels'))));
    if (name === 'dithering') next.strength = clamp(finite(next.strength, 'strength'), 0, 1);
    if (name === 'outline') { next.threshold = clamp(finite(next.threshold, 'threshold'), 0, 1); if (!Array.isArray(next.color) || next.color.length !== 3 || next.color.some(v => !Number.isFinite(v))) throw new TypeError('outline.color must be three finite values'); }
    if (name === 'pixelation') next.pixelSize = Math.max(1, Math.min(64, Math.round(finite(next.pixelSize, 'pixelSize'))));
    if (name === 'toneMapping') {
      if (!TONEMAP_MODES.includes(next.mode)) throw new RangeError('toneMapping.mode must be one of ' + TONEMAP_MODES.join(', '));
      next.exposure = clamp(finite(next.exposure, 'exposure'), 0, 16);
    }
    if (name === 'bloom') {
      next.threshold = clamp(finite(next.threshold, 'threshold'), 0, 10);
      next.intensity = clamp(finite(next.intensity, 'intensity'), 0, 5);
      next.iterations = Math.max(1, Math.min(6, Math.round(finite(next.iterations, 'iterations'))));
      next.softKnee = clamp(finite(next.softKnee === undefined ? DEFAULT_BLOOM_FINISH_SETTINGS.softKnee : next.softKnee, 'softKnee'), 0, 1);
      next.radius = clamp(finite(next.radius === undefined ? DEFAULT_BLOOM_FINISH_SETTINGS.radius : next.radius, 'radius'), 0.25, 4);
    }
    if (name === 'ao') { next.strength = clamp(finite(next.strength, 'strength'), 0, 3); next.radius = clamp(finite(next.radius, 'radius'), 0.05, 5);
      if (!AO_MODES.includes(next.mode)) throw new RangeError('ao.mode must be one of ' + AO_MODES.join(', ')); }
    if (name === 'antialias') {
      if (!ANTIALIAS_MODES.includes(next.mode)) throw new RangeError('antialias.mode must be one of ' + ANTIALIAS_MODES.join(', '));
      next.samples = Math.max(2, Math.min(8, Math.round(finite(next.samples, 'samples'))));
      next.strength = clamp(finite(next.strength, 'strength'), 0, 1);
    }
    if (name === 'depthOfField') {
      next.focusDistance = clamp(finite(next.focusDistance, 'focusDistance'), 0.1, 500);
      next.focusRange = clamp(finite(next.focusRange, 'focusRange'), 0.1, 200);
      next.aperture = clamp(finite(next.aperture, 'aperture'), 0.7, 22);
      next.focalLength = clamp(finite(next.focalLength, 'focalLength'), 8, 200);
      next.maxBlur = clamp(finite(next.maxBlur, 'maxBlur'), 0, 32);
    }
    if (name === 'motionBlur') {
      next.strength = clamp(finite(next.strength, 'strength'), 0, 2);
      next.shutter = clamp(finite(next.shutter, 'shutter'), 0, 1);
      next.samples = Math.max(4, Math.min(24, Math.round(finite(next.samples, 'samples'))));
    }
    if (name === 'vignette') {
      next.strength = clamp(finite(next.strength, 'strength'), 0, 1);
      next.radius = clamp(finite(next.radius, 'radius'), 0, 1.5);
      next.softness = clamp(finite(next.softness, 'softness'), 0.01, 1);
    }
    if (name === 'ssr') {
      next.intensity = clamp(finite(next.intensity, 'intensity'), 0, 2);
      next.maxDistance = clamp(finite(next.maxDistance, 'maxDistance'), 1, 200);
      next.thickness = clamp(finite(next.thickness, 'thickness'), 0.01, 5);
      next.steps = Math.max(8, Math.min(128, Math.round(finite(next.steps, 'steps'))));
      next.maxRoughness = clamp(finite(next.maxRoughness, 'maxRoughness'), 0, 1);
      next.edgeFade = clamp(finite(next.edgeFade, 'edgeFade'), 0, 0.5);
      next.resolutionScale = clamp(finite(next.resolutionScale, 'resolutionScale'), 0.25, 1);
    }
    if (name === 'taa') {
      next.historyWeight = clamp(finite(next.historyWeight, 'historyWeight'), 0, 0.97);
      next.jitterScale = clamp(finite(next.jitterScale, 'jitterScale'), 0, 1);
      next.clampGamma = clamp(finite(next.clampGamma, 'clampGamma'), 0.25, 4);
      next.maxVelocity = clamp(finite(next.maxVelocity, 'maxVelocity'), 1, 256);
    }
    if (name === 'volumetric') {
      if (!VOLUMETRIC_QUALITIES.includes(next.quality)) throw new RangeError('volumetric.quality must be one of ' + VOLUMETRIC_QUALITIES.join(', '));
      next.steps = Math.max(0, Math.min(128, Math.round(finite(next.steps, 'steps'))));
      next.resolutionScale = clamp(finite(next.resolutionScale, 'resolutionScale'), 0, 1);
      next.fogDensity = clamp(finite(next.fogDensity, 'fogDensity'), 0, 0.5);
      next.fogHeight = clamp(finite(next.fogHeight, 'fogHeight'), 0.5, 500);
      next.fogBaseHeight = clamp(finite(next.fogBaseHeight, 'fogBaseHeight'), -1000, 5000);
      next.ambientIntensity = clamp(finite(next.ambientIntensity, 'ambientIntensity'), 0, 4);
      next.sunIntensity = clamp(finite(next.sunIntensity, 'sunIntensity'), 0, 8);
      next.anisotropy = clamp(finite(next.anisotropy, 'anisotropy'), -0.9, 0.9);
      next.cloudCoverage = clamp(finite(next.cloudCoverage, 'cloudCoverage'), 0, 1);
      next.cloudBase = clamp(finite(next.cloudBase, 'cloudBase'), -500, 5000);
      next.cloudThickness = clamp(finite(next.cloudThickness, 'cloudThickness'), 0.5, 1000);
      next.cloudDensity = clamp(finite(next.cloudDensity, 'cloudDensity'), 0, 2);
      next.waterLevel = clamp(finite(next.waterLevel, 'waterLevel'), -10000, 10000);
      next.underwaterDensity = clamp(finite(next.underwaterDensity, 'underwaterDensity'), 0, 2);
      next.maxDistance = clamp(finite(next.maxDistance, 'maxDistance'), 1, 5000);
      next.shadowBias = clamp(finite(next.shadowBias, 'shadowBias'), 0, 0.05);
      next.localLightIntensity = clamp(finite(next.localLightIntensity === undefined ? DEFAULT_VOLUMETRIC_SETTINGS.localLightIntensity : next.localLightIntensity, 'localLightIntensity'), 0, 8);
      next.localLightRadiusScale = clamp(finite(next.localLightRadiusScale === undefined ? DEFAULT_VOLUMETRIC_SETTINGS.localLightRadiusScale : next.localLightRadiusScale, 'localLightRadiusScale'), 0, 4);
      next.maxLocalLights = Math.max(0, Math.min(12, Math.round(finite(next.maxLocalLights === undefined ? 0 : next.maxLocalLights, 'maxLocalLights'))));
      for (const key of ['fogColor', 'cloudColor', 'underwaterColor']) {
        if (!Array.isArray(next[key]) || next[key].length !== 3 || next[key].some(v => !Number.isFinite(v))) throw new TypeError('volumetric.' + key + ' must be three finite values');
        next[key] = next[key].map(v => clamp(v, 0, 4));
      }
    }
    if (name === 'colorGrade') {
      if (!COLOR_GRADE_PRESET_NAMES.includes(next.preset)) throw new RangeError('colorGrade.preset must be one of ' + COLOR_GRADE_PRESET_NAMES.join(', '));
      next.saturation = clamp(finite(next.saturation, 'saturation'), 0, 2);
      next.contrast = clamp(finite(next.contrast, 'contrast'), 0, 2);
      next.temperature = clamp(finite(next.temperature, 'temperature'), -1, 1);
      next.tint = clamp(finite(next.tint, 'tint'), -1, 1);
    }
    this.effects.set(name, next); this.revision++; return this;
  }
  /** Register a fragment shader body that transforms vec4 color using uv and uniforms. */
  registerShader(name, fragmentBody, uniforms = {}) {
    if (!/^[A-Za-z][\w-]{0,63}$/.test(name) || typeof fragmentBody !== 'string' || !fragmentBody.trim()) throw new TypeError('Custom shader requires a valid name and GLSL fragment body');
    this.customShaders.set(name, { fragmentBody, uniforms: { ...uniforms }, enabled: true }); this.revision++; return this;
  }
  setShaderEnabled(name, enabled) { const s=this.customShaders.get(name);if(!s)throw new RangeError(`Unknown shader: ${name}`);s.enabled=!!enabled;this.revision++;return this; }
  setShaderUniform(name, uniform, value) { const s=this.customShaders.get(name);if(!s||!(uniform in s.uniforms))throw new RangeError(`Unknown shader uniform: ${name}.${uniform}`);s.uniforms[uniform]=value;this.revision++;return this; }
  removeShader(name) { const ok=this.customShaders.delete(name);if(ok)this.revision++;return ok; }
  get active() { return this.enabled && ([...this.effects.values()].some(e => e.enabled) || this.customShaders.size > 0); }
}
function finite(v, name) { if (!Number.isFinite(v)) throw new TypeError(`${name} must be finite`); return v; }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
