import { Material } from './material.js';
import { WaterSystem } from './environment.js';
import { clamp01, clampRange, fresnelSchlick, fresnelFromIOR } from './transparent.js';
import { parseColor } from './util.js';

/** 段階3: リアル水面の設定。数値はすべて直接入力可能（SPEC の範囲でクランプ）。 */
export const DEFAULT_WATER_SETTINGS = Object.freeze({
  normalStrength: 1, normalScale: 1, flowSpeed: 0.35, flowDirectionDeg: 35,
  reflectionStrength: 0.85, reflectionResolution: 512,
  refractionStrength: 0.7, depthDistance: 6,
  shallowColor: '#7fd4e8', deepColor: '#0b4a63', skyColor: '#bfe3f2',
  foamWidth: 0.6, foamStrength: 0.7, causticsStrength: 0.35,
  rippleSize: 1.2, rippleLife: 2.2, sunGlitter: 1
});
export function normalizeWaterSettings(o = {}) {
  const d = DEFAULT_WATER_SETTINGS, res = [0, 256, 512, 1024].includes(o.reflectionResolution) ? o.reflectionResolution : d.reflectionResolution;
  return {
    normalStrength: clampRange(o.normalStrength, 0, 2, d.normalStrength),
    normalScale: clampRange(o.normalScale, 0.05, 8, d.normalScale),
    flowSpeed: clampRange(o.flowSpeed, 0, 2, d.flowSpeed),
    flowDirectionDeg: ((Number.isFinite(o.flowDirectionDeg) ? o.flowDirectionDeg : d.flowDirectionDeg) % 360 + 360) % 360,
    reflectionStrength: clamp01(o.reflectionStrength === undefined ? d.reflectionStrength : o.reflectionStrength),
    reflectionResolution: res,
    refractionStrength: clamp01(o.refractionStrength === undefined ? d.refractionStrength : o.refractionStrength),
    depthDistance: clampRange(o.depthDistance, 0.1, 200, d.depthDistance),
    shallowColor: o.shallowColor || d.shallowColor, deepColor: o.deepColor || d.deepColor, skyColor: o.skyColor || d.skyColor,
    foamWidth: clampRange(o.foamWidth, 0, 20, d.foamWidth),
    foamStrength: clamp01(o.foamStrength === undefined ? d.foamStrength : o.foamStrength),
    causticsStrength: clamp01(o.causticsStrength === undefined ? d.causticsStrength : o.causticsStrength),
    rippleSize: clampRange(o.rippleSize, 0.05, 20, d.rippleSize),
    rippleLife: clampRange(o.rippleLife, 0.1, 30, d.rippleLife),
    sunGlitter: clampRange(o.sunGlitter, 0, 4, d.sunGlitter)
  };
}
/** 深さ(m)から浅い色→深い色。戻り値は [r,g,b] 0..1。 */
export function waterDepthColor(depthM, settings = {}) {
  const s = normalizeWaterSettings(settings);
  const t = 1 - Math.exp(-Math.max(0, depthM) / s.depthDistance);
  const a = parseColor(s.shallowColor, [0,0,0]), b = parseColor(s.deepColor, [0,0,0]);
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
/** 岸からの距離(m)に対する泡の強さ 0..1。 */
export function foamFactor(shoreDistanceM, settings = {}) {
  const s = normalizeWaterSettings(settings);
  if (s.foamWidth <= 0) return 0;
  return clamp01(1 - Math.max(0, shoreDistanceM) / s.foamWidth) * s.foamStrength;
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
  const a = Math.sin(x * 2.1 + time * 1.3) + Math.sin(z * 1.7 - time * 1.1) + Math.sin((x + z) * 1.3 + time * 0.7);
  return Math.pow(clamp01(0.5 + a / 6), 3);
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
 * リアル水面。既存 WaterSystem（CPU 波面）を土台に、反射・屈折・深さ色・
 * 岸泡・太陽の光の道・波紋をシェーダ側（renderer の SURFACE パス）で描く。
 * 反射は平面反射テクスチャ、屈折は画面内シーン色の歪みサンプル（PARTIAL:
 * 画面外の水底は映らない）。深さは岸距離プロキシ（PARTIAL）。
 */
export class RealisticWater extends WaterSystem {
  constructor(scene, options = {}) {
    super(scene, options);
    this.settings = normalizeWaterSettings(options.water || options);
    this.rippleField = new RippleField();
    this.reflection = this.settings.reflectionStrength > 0 && this.settings.reflectionResolution > 0;
    this.refraction = this.settings.refractionStrength > 0;
    this.mesh.material = createWaterMaterial(this.settings, { opacity: options.opacity === undefined ? 0.82 : options.opacity });
    this.mesh.material.surface.size = this.size;
    this.mesh.renderOrder = 10;
    // 反射平面判定は reflectionPlaneForMesh（geometry 寸法×基底長）なので
    // Y スケールの細工は不要。波高は設定どおり（旧 0.8 倍から戻る）。
  }
  setSettings(patch = {}) { this.settings = normalizeWaterSettings({ ...this.settings, ...patch }); this.mesh.material.surface.settings = this.settings; this.reflection = this.settings.reflectionStrength > 0 && this.settings.reflectionResolution > 0; this.refraction = this.settings.refractionStrength > 0; return this; }
  addRipple(x, z, opts = {}) { return this.rippleField.addRipple(x, z, { size: this.settings.rippleSize, life: this.settings.rippleLife, ...opts }); }
  /** 雨の波紋を範囲内にランダム発生（seed 固定で再現可能）。 */
  addRainRipples(count = 4, radius = 8, seed = 1) {
    let st = seed >>> 0; const rand = () => ((st = (Math.imul(st, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < count; i++) this.addRipple((rand() * 2 - 1) * radius, (rand() * 2 - 1) * radius, { size: this.settings.rippleSize * 0.45, strength: 0.55 });
    return this;
  }
  update(dt) { super.update(dt); this.rippleField.update(dt); this.mesh.material.surface.ripples = this.rippleField.toUniformArray(); return this; }
  serialize() { return { ...super.serialize(), version: 2, water: { ...this.settings } }; }
  restore(s) { if (s && s.version === 2) { const { water, ...rest } = s; super.restore({ ...rest, version: 1 }); this.setSettings(water || {}); return this; } return super.restore(s); }
}
export const WATER_STATUS = Object.freeze({
  normalWaves: 'IMPLEMENTED', planarReflection: 'IMPLEMENTED', screenRefraction: 'PARTIAL',
  depthColor: 'PARTIAL (shore-distance proxy, no scene depth texture)', shoreFoam: 'PARTIAL (uv-edge shore proxy)',
  sunGlitterPath: 'IMPLEMENTED', ripples: 'IMPLEMENTED', reflectionPlane: 'IMPLEMENTED (reflectionPlaneForMesh: geometry extents x basis length; oblique near-plane clipping)', caustics: 'EXPERIMENTAL (alternative pattern, not light transport)'
});
export { fresnelSchlick as waterFresnel };
/** 水の物理フレネル（ior=1.33）。反射の混ぜ具合は waterReflectionWeight。 */
export const waterPhysicalFresnel = cosTheta => fresnelFromIOR(cosTheta, 1.33);
