import { Material } from './material.js';
import { clamp01, clampRange, fresnelFromIOR, panelEdgeFactor } from './transparent.js';
import { parseColor } from './util.js';
/** 段階3: ガラスの設定。屈折は画面内シーン色の歪みサンプル（PARTIAL）。 */
export const DEFAULT_GLASS_SETTINGS = Object.freeze({
  ior: 1.5, thickness: 0.12, tintColor: '#cfeef5', tintStrength: 0.35,
  frost: 0, droplet: 0, reflectionStrength: 0.85, refractionStrength: 0.8, opacity: 0.38
});
export function normalizeGlassSettings(o = {}) {
  const d = DEFAULT_GLASS_SETTINGS;
  return {
    ior: clampRange(o.ior, 1, 2, d.ior), thickness: clampRange(o.thickness, 0, 2, d.thickness),
    tintColor: o.tintColor || d.tintColor, tintStrength: clamp01(o.tintStrength === undefined ? d.tintStrength : o.tintStrength),
    frost: clamp01(o.frost === undefined ? d.frost : o.frost), droplet: clamp01(o.droplet === undefined ? d.droplet : o.droplet),
    reflectionStrength: clamp01(o.reflectionStrength === undefined ? d.reflectionStrength : o.reflectionStrength),
    refractionStrength: clamp01(o.refractionStrength === undefined ? d.refractionStrength : o.refractionStrength),
    opacity: clamp01(o.opacity === undefined ? d.opacity : o.opacity)
  };
}
/** Beer-Lambert 風の透過色倍率。厚いほど tint 色に寄る。 */
export function glassTintFactor(settings = {}) {
  const s = normalizeGlassSettings(settings), t = parseColor(s.tintColor, [1,1,1]);
  const k = s.tintStrength * Math.min(2.4, s.thickness * 3);
  return t.map(c => Math.exp(-(1 - c) * k));
}
/** 屈折による画面 UV のずれ量（目安）。ior=1 で 0。 */
export function refractionOffset(settings = {}, normalXY = [0, 0]) {
  const s = normalizeGlassSettings(settings);
  const k = (s.ior - 1) * s.thickness * s.refractionStrength;
  return [normalXY[0] * k, normalXY[1] * k];
}
/** すりガラスのぼかし半径（画面 UV 単位）。代替: 9タップぼかし。 */
export function frostBlurRadius(settings = {}) { return normalizeGlassSettings(settings).frost * 0.012; }

/** ガラスの物理フレネル（ior から F0 を決める。シェーダと同式）。 */
export function glassFresnel(cosTheta, settings = {}) {
  return fresnelFromIOR(cosTheta, normalizeGlassSettings(settings).ior);
}
/**
 * 反射の混ぜ具合 0..1（シェーダと同式）。正面でも環境の映り込みが
 * うっすら見え、斜めでは鏡に近づく。薄くて見えない問題は不透明度では
 * なく、この映り込み＋縁の光で解く。
 */
export function glassReflectionWeight(cosTheta, settings = {}) {
  const s = normalizeGlassSettings(settings);
  return s.reflectionStrength * Math.min(1, Math.max(0.04, glassFresnel(cosTheta, s) * 3.2));
}
/** 板ガラスの切り口（縁）の強さ。uv 端で立ち上がる。 */
export const glassEdgeFactor = (u, v) => panelEdgeFactor(u, v, 0.04);
export function createGlassMaterial(settings = {}, base = {}) {
  const s = normalizeGlassSettings(settings);
  const m = new Material({ color: s.tintColor, opacity: s.opacity, transparent: true, depthWrite: false, doubleSided: true, specular: 1, shininess: 240, name: 'glass-surface', ...base });
  m.surface = { type: 'glass', settings: s };
  return m;
}
export const GLASS_STATUS = Object.freeze({
  refraction: 'PARTIAL (screen-space scene color; off-screen background cannot refract)',
  tint: 'IMPLEMENTED (Beer-Lambert style)', frost: 'EXPERIMENTAL (alternative 9-tap blur)',
  droplet: 'EXPERIMENTAL (alternative procedural normal pattern)', fresnelEdge: 'IMPLEMENTED', panelEdge: 'IMPLEMENTED (uv-edge cut-glass rim; panel-shaped glass assumed)', reflection: 'IMPLEMENTED (analytic sky env + sun glint; planar reflection texture not sampled, wrong plane for glass)'
});
