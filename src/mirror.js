import { Material } from './material.js';
import { Geometry } from './geometry.js';
import { Mesh } from './node.js';
import { clamp01, reflectionMatrix, reflectPoint, reflectDirection, panelEdgeFactor } from './transparent.js';
/** 段階3: 鏡（平面反射）。renderer が反射カメラでシーンを描き直す。 */
export const MIRROR_RESOLUTIONS = Object.freeze([256, 512, 1024, 2048]);
export const DEFAULT_MIRROR_SETTINGS = Object.freeze({ resolution: 1024, strength: 1, tintColor: '#ffffff', opacity: 1 });
export function normalizeMirrorSettings(o = {}) {
  const d = DEFAULT_MIRROR_SETTINGS;
  return {
    resolution: MIRROR_RESOLUTIONS.includes(o.resolution) ? o.resolution : d.resolution,
    strength: clamp01(o.strength === undefined ? d.strength : o.strength),
    tintColor: o.tintColor || d.tintColor,
    opacity: clamp01(o.opacity === undefined ? d.opacity : o.opacity)
  };
}
export function createMirrorMaterial(settings = {}, base = {}) {
  const s = normalizeMirrorSettings(settings);
  const m = new Material({ color: s.tintColor, opacity: s.opacity, transparent: s.opacity < 1, depthWrite: s.opacity >= 1, doubleSided: true, specular: 1, shininess: 256, name: 'mirror-surface', ...base });
  m.surface = { type: 'mirror', settings: s };
  return m;
}
/** 鏡の板メッシュ。平面は XZ（法線 +Y）。立てるときは回転させる。 */
export function createMirrorMesh(width = 2, height = 3, settings = {}) {
  const mesh = new Mesh(Geometry.plane(width, height, 1, 1), createMirrorMaterial(settings), { name: 'Mirror', receiveShadow: false });
  mesh.renderOrder = 5;
  // 反射平面判定は reflectionPlaneForMesh（geometry 寸法×基底長）なので
  // Y スケールの細工は不要。スケール (1,1,1) のままで法線 +Y が取れる。
  return mesh;
}
/** 鏡の面取り（縁）の強さ。uv 端で立ち上がる（シェーダと同式）。 */
export const mirrorEdgeFactor = (u, v) => panelEdgeFactor(u, v, 0.025);
export const MIRROR_STATUS = Object.freeze({
  planarReflection: 'IMPLEMENTED (one mirror + one water plane per frame; reflectionPlaneForMesh plane detection)',
  obliqueClipping: 'IMPLEMENTED (obliqueClipProjection wired into renderer reflection pass; behind-mirror geometry clipped at the mirror plane)',
  ssr: 'NOT IMPLEMENTED (see CHANGES.md for measured cost and reason)'
});
export { reflectionMatrix, reflectPoint, reflectDirection };
