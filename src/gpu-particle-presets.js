/*
 * GPU Particle のプリセット。すべて ParticleConfiguration のデータで、
 * 描画側に個別のハードコード演出は無い（emitter / simulation / material の設定だけ）。
 *
 *   const cfg = getParticlePreset('fire');
 *   engine.particles.create(cfg);
 *
 * 値は 1 つの目安で、デモの UI から変更できる。
 */

const PRESETS = {
  fire: {
    emitter: {
      shape: 'sphere', radius: 0.18, direction: [0, 1, 0], angle: 0.35,
      emissionRate: 320, speed: [0.6, 1.6], lifetime: [0.5, 1.2], size: [0.05, 0.12],
      color: [1.0, 0.52, 0.12, 1.0], acceleration: [0, 1.5, 0], rotationSpeed: [-4, 4], seed: 101
    },
    simulation: { gravity: [0, 1.2, 0], drag: 0.4, workgroupSize: 64 },
    material: { blending: 'additive', depthWrite: false }
  },
  smoke: {
    emitter: {
      shape: 'sphere', radius: 0.3, direction: [0, 1, 0], angle: 0.5,
      emissionRate: 120, speed: [0.2, 0.6], lifetime: [2.0, 4.0], size: [0.18, 0.45],
      color: [0.36, 0.37, 0.4, 0.35], acceleration: [0, 0.15, 0], rotationSpeed: [-0.6, 0.6], seed: 202
    },
    simulation: { gravity: [0, 0.35, 0], drag: 0.55, workgroupSize: 64 },
    material: { blending: 'alpha', depthWrite: false }
  },
  sparks: {
    emitter: {
      shape: 'point', direction: [0, 1, 0], angle: 1.2,
      emissionRate: 420, speed: [3, 7], lifetime: [0.3, 0.9], size: [0.02, 0.05],
      color: [1.0, 0.85, 0.3, 1.0], rotationSpeed: [-8, 8], seed: 303
    },
    simulation: { gravity: [0, -9.81, 0], drag: 0.15, workgroupSize: 64 },
    material: { blending: 'additive', depthWrite: false }
  },
  magic: {
    emitter: {
      shape: 'sphere', radius: 0.45, direction: [0, 1, 0], angle: 0.8,
      emissionRate: 260, speed: [0.3, 1.2], lifetime: [1.0, 2.5], size: [0.04, 0.1],
      color: [0.55, 0.35, 1.0, 1.0], acceleration: [0, 0.6, 0], rotationSpeed: [-2, 2], seed: 404
    },
    simulation: { gravity: [0, 0.2, 0], drag: 0.2, workgroupSize: 64 },
    material: { blending: 'additive', depthWrite: false }
  },
  dust: {
    emitter: {
      shape: 'box', extents: [2, 0.2, 2], direction: [0, 1, 0], angle: 0.6,
      emissionRate: 80, speed: [0.05, 0.3], lifetime: [3, 6], size: [0.02, 0.06],
      color: [0.8, 0.75, 0.6, 0.5], rotationSpeed: [-0.5, 0.5], seed: 505
    },
    simulation: { gravity: [0, -0.05, 0], drag: 0.3, workgroupSize: 64 },
    material: { blending: 'alpha', depthWrite: false }
  },
  rain: {
    emitter: {
      shape: 'box', extents: [3, 0.2, 3], position: [0, 3, 0], direction: [0, -1, 0], angle: 0.05,
      emissionRate: 800, speed: [6, 10], lifetime: [1.0, 2.0], size: [0.02, 0.04],
      color: [0.5, 0.7, 1.0, 0.6], rotationSpeed: [0, 0], seed: 606
    },
    simulation: { gravity: [0, -12, 0], drag: 0.05, workgroupSize: 64 },
    material: { blending: 'alpha', depthWrite: false }
  }
};

function deepFreeze(o) {
  if (o && typeof o === 'object') { for (const v of Object.values(o)) deepFreeze(v); Object.freeze(o); }
  return o;
}
function clone(o) {
  if (Array.isArray(o)) return o.slice();
  if (o && typeof o === 'object') { const r = {}; for (const [k, v] of Object.entries(o)) r[k] = clone(v); return r; }
  return o;
}

export const PARTICLE_PRESET_NAMES = Object.freeze(Object.keys(PRESETS));
export const PARTICLE_PRESETS = deepFreeze(PRESETS);

/** 名前のプリセットを複製して返す（不明な名前は RangeError）。 */
export function getParticlePreset(name) {
  if (!Object.prototype.hasOwnProperty.call(PRESETS, name)) throw new RangeError('未知の Particle プリセット: ' + name + '（' + PARTICLE_PRESET_NAMES.join(', ') + '）');
  return clone(PRESETS[name]);
}
