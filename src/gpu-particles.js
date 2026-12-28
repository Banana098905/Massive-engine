/*
 * GPU Particle System（P3-B）。P3-A の Compute Core（ComputePipeline / StorageBuffer /
 * BindGroup / Dispatch）の上に構築する。
 *
 *   const particles = await engine.particles.create({
 *     maxParticles: 10000,
 *     preset: 'fire',
 *     emitter: { shape: 'sphere', emissionRate: 500 }
 *   });
 *   particles.play(); particles.pause(); particles.reset(); particles.dispose();
 *
 * 設計:
 *  - 粒子状態（position/velocity/acceleration/lifetime/size/color/rotation/active/rng）は
 *    GPU の storage buffer に保持する。毎フレーム CPU から全状態を送らない。
 *  - WGSL Compute が発生・更新・寿命・リサイクルを行う（src/gpu-particle-shaders.js）。
 *  - 描画は同じ storage buffer を vertex stage で読み、インスタンシング billboard として
 *    WebGPU の既存 RenderPass 内で行う（CPU readback なし）。
 *  - WebGL2 は Compute 非対応なので E_BACKEND_UNSUPPORTED。既存 CPU ParticleSystem は別実装として共存。
 *  - 乱数は PCG。同じ seed・同じ入力条件なら同じ初期状態になる（WGSL と JS のミラーを用意）。
 */
import { MassiveEngineError, parseColor } from './util.js';
import { PARTICLE_STRUCT_BYTES, PARTICLE_FLOATS, simulationShader, clearShader, renderShader } from './gpu-particle-shaders.js';
import { getParticlePreset, PARTICLE_PRESETS, PARTICLE_PRESET_NAMES } from './gpu-particle-presets.js';

export const PARTICLE_STRIDE = PARTICLE_STRUCT_BYTES;
export const PARTICLE_SHAPES = Object.freeze(['point', 'sphere', 'box', 'cone']);
const SHAPE_INDEX = Object.freeze({ point: 0, sphere: 1, box: 2, cone: 3 });
const TAU = Math.PI * 2;
const CONTROL_BYTES = 16;
const SIM_PARAMS_BYTES = 192;
const RENDER_PARAMS_BYTES = 112;

export const PARTICLE_DEFAULTS = Object.freeze({
  maxParticles: 1024,
  emitter: {
    shape: 'point', position: [0, 0, 0], direction: [0, 1, 0], radius: 1, extents: [1, 1, 1], height: 1, angle: 0,
    emissionRate: 100, burstCount: 0, speed: [1, 2], lifetime: [1, 2], size: [0.05, 0.1], color: [1, 1, 1, 1],
    acceleration: [0, 0, 0], rotationSpeed: [-1, 1], seed: 12345
  },
  simulation: { gravity: [0, -9.81, 0], drag: 0, workgroupSize: 64, maxDelta: 0.05, fixedTimeStep: 0, maxSubSteps: 4 },
  material: { texture: null, blending: 'alpha', depthTest: true, depthWrite: false }
});

/* ================================================================ 検証ユーティリティ */
const isNum = v => typeof v === 'number' && Number.isFinite(v);
function num(v, name, { min = -Infinity, max = Infinity, integer = false } = {}) {
  if (!isNum(v) || v < min || v > max || (integer && !Number.isInteger(v))) throw new RangeError(`${name}: ${integer ? '整数' : '数値'} ${min}〜${max} が必要です（受信: ${String(v)}）。`);
  return v;
}
function vec3(v, name) {
  if (!v || v.length !== 3) throw new TypeError(name + ': [x, y, z] が必要です。');
  return [num(v[0], name + '[0]'), num(v[1], name + '[1]'), num(v[2], name + '[2]')];
}
function range2(v, name, { min = 0, positive = false } = {}) {
  if (!v || v.length !== 2) throw new TypeError(name + ': [min, max] が必要です。');
  const a = num(v[0], name + '[0]', { min }), b = num(v[1], name + '[1]', { min });
  if (b < a) throw new RangeError(name + ': max は min 以上が必要です（' + a + ' > ' + b + '）。');
  if (positive && !(b > 0)) throw new RangeError(name + ': 正の値が必要です。');
  return [a, b];
}
function color4(v, name) {
  if (typeof v === 'number' || typeof v === 'string') { const c = parseColor(v); return [c[0], c[1], c[2], 1]; }
  if (!v || v.length < 3) throw new TypeError(name + ': 色（数値 / hex / [r,g,b(,a)]）が必要です。');
  const c = [num(v[0], name + '[0]'), num(v[1], name + '[1]'), num(v[2], name + '[2]'), v.length > 3 ? num(v[3], name + '[3]') : 1];
  return c;
}
function bool(v, name) { if (typeof v !== 'boolean') throw new TypeError(name + ': boolean が必要です。'); return v; }

function mergeSection(base, extra) {
  if (!extra) return base;
  return Object.assign({}, base, extra);
}

/** プリセット・既定値・ユーザー設定をマージして検証済みの設定を返す。 */
export function normalizeParticleConfig(input = {}, base = null) {
  const src = input || {};
  let merged = {
    maxParticles: base && base.maxParticles !== undefined ? base.maxParticles : PARTICLE_DEFAULTS.maxParticles,
    emitter: mergeSection(base && base.emitter ? base.emitter : PARTICLE_DEFAULTS.emitter),
    simulation: mergeSection(base && base.simulation ? base.simulation : PARTICLE_DEFAULTS.simulation),
    material: mergeSection(base && base.material ? base.material : PARTICLE_DEFAULTS.material)
  };
  if (src.preset) {
    const p = getParticlePreset(src.preset);
    merged = {
      maxParticles: p.maxParticles || merged.maxParticles,
      emitter: mergeSection(merged.emitter, p.emitter),
      simulation: mergeSection(merged.simulation, p.simulation),
      material: mergeSection(merged.material, p.material)
    };
  }
  merged = {
    maxParticles: src.maxParticles === undefined ? merged.maxParticles : src.maxParticles,
    emitter: mergeSection(merged.emitter, src.emitter),
    simulation: mergeSection(merged.simulation, src.simulation),
    material: mergeSection(merged.material, src.material)
  };
  const e = merged.emitter, s = merged.simulation, m = merged.material;
  const shape = String(e.shape || 'point');
  if (!PARTICLE_SHAPES.includes(shape)) throw new RangeError('emitter.shape: ' + shape + ' は未対応です（' + PARTICLE_SHAPES.join(', ') + '）。');
  const out = {
    maxParticles: num(merged.maxParticles, 'maxParticles', { min: 1, max: 0x7fffffff, integer: true }),
    emitter: {
      shape,
      position: vec3(e.position, 'emitter.position'),
      direction: vec3(e.direction, 'emitter.direction'),
      radius: num(e.radius, 'emitter.radius', { min: 0 }),
      extents: vec3(e.extents, 'emitter.extents'),
      height: num(e.height, 'emitter.height', { min: 0 }),
      angle: num(e.angle, 'emitter.angle', { min: 0, max: Math.PI / 2 }),
      emissionRate: num(e.emissionRate, 'emitter.emissionRate', { min: 0 }),
      burstCount: num(e.burstCount, 'emitter.burstCount', { min: 0, integer: true }),
      speed: range2(e.speed, 'emitter.speed', { min: 0 }),
      lifetime: range2(e.lifetime, 'emitter.lifetime', { positive: true }),
      size: range2(e.size, 'emitter.size', { min: 0 }),
      color: color4(e.color, 'emitter.color'),
      acceleration: vec3(e.acceleration, 'emitter.acceleration'),
      rotationSpeed: range2(e.rotationSpeed, 'emitter.rotationSpeed', { min: -Infinity }),
      seed: num(e.seed, 'emitter.seed', { min: 0, max: 0xffffffff, integer: true })
    },
    simulation: {
      gravity: vec3(s.gravity, 'simulation.gravity'),
      drag: num(s.drag, 'simulation.drag', { min: 0 }),
      workgroupSize: num(s.workgroupSize, 'simulation.workgroupSize', { min: 1, max: 1024, integer: true }),
      maxDelta: num(s.maxDelta, 'simulation.maxDelta', { min: 1e-4, max: 1 }),
      fixedTimeStep: num(s.fixedTimeStep, 'simulation.fixedTimeStep', { min: 0, max: 1 }),
      maxSubSteps: num(s.maxSubSteps, 'simulation.maxSubSteps', { min: 1, max: 64, integer: true })
    },
    material: {
      texture: m.texture || null,
      blending: m.blending === 'additive' ? 'additive' : (m.blending === 'alpha' || m.blending === 'normal' ? 'alpha' : (() => { throw new RangeError("material.blending は 'alpha' | 'additive'。"); })()),
      depthTest: bool(m.depthTest, 'material.depthTest'),
      depthWrite: bool(m.depthWrite, 'material.depthWrite')
    }
  };
  if (e.direction.every(v => v === 0)) throw new RangeError('emitter.direction は 0 ベクトルにできません。');
  return out;
}

/** 正規化済み設定のホルダー。with() は新しい設定を返す。 */
export class GPUParticleConfiguration {
  constructor(input = {}, base = null) {
    const n = normalizeParticleConfig(input, base);
    this.maxParticles = n.maxParticles;
    this.emitter = n.emitter;
    this.simulation = n.simulation;
    this.material = n.material;
  }
  with(partial) { return new GPUParticleConfiguration(partial, this); }
  toJSON() { return { maxParticles: this.maxParticles, emitter: this.emitter, simulation: this.simulation, material: this.material }; }
}

/* ================================================================ 乱数（WGSL と同一の PCG） */
export function pcgHash(v) {
  v >>>= 0;
  const state = (Math.imul(v, 747796405) + 2891336453) >>> 0;
  const word = Math.imul(((state >>> ((state >>> 28) + 4)) ^ state) >>> 0, 277803737) >>> 0;
  return ((word >>> 22) ^ word) >>> 0;
}

class ParticleRng {
  constructor(seed) { this.state = seed >>> 0; }
  nextU32() { this.state = pcgHash(this.state); return this.state; }
  next() { return this.nextU32() / 4294967296; }
  unitSphere() {
    const z = this.next() * 2 - 1, a = this.next() * TAU, r = Math.sqrt(Math.max(0, 1 - z * z));
    return [r * Math.cos(a), z, r * Math.sin(a)];
  }
}

/* ================================================================ Emitter */
export class GPUParticleEmitter {
  constructor(config) { this.config = normalizeParticleConfig({ emitter: config }).emitter; }
  get shape() { return this.config.shape; }
  get emissionRate() { return this.config.emissionRate; }
  set emissionRate(v) { this.config.emissionRate = num(v, 'emissionRate', { min: 0 }); }
  configure(partial) { this.config = normalizeParticleConfig({ emitter: partial }, { emitter: this.config }).emitter; return this; }
  samplePosition(rng) {
    const c = this.config;
    if (c.shape === 'sphere') {
      const s = rng.unitSphere(), r = c.radius * Math.pow(rng.next(), 0.3333333);
      return [c.position[0] + s[0] * r, c.position[1] + s[1] * r, c.position[2] + s[2] * r];
    }
    if (c.shape === 'box') return [0, 1, 2].map(i => c.position[i] + (rng.next() * 2 - 1) * c.extents[i]);
    if (c.shape === 'cone') {
      const axis = normalize3(c.direction), up = Math.abs(axis[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0];
      const bx = normalize3(cross3(axis, up)), by = cross3(axis, bx);
      const t = rng.next(), rr = c.radius * t, a = rng.next() * TAU;
      return [0, 1, 2].map(i => c.position[i] + axis[i] * t * c.height + (bx[i] * Math.cos(a) + by[i] * Math.sin(a)) * rr);
    }
    return c.position.slice();
  }
  sampleDirection(rng) {
    const base = normalize3(this.config.direction), s = rng.unitSphere(), t = Math.tan(this.config.angle);
    return normalize3([base[0] + s[0] * t, base[1] + s[1] * t, base[2] + s[2] * t]);
  }
  /** WGSL と同じ順序・同じ PCG で 1 粒子分の初期状態を作る（決定性テスト用）。 */
  sampleSpawn(index, serial, seedBase = this.config.seed) {
    const c = this.config;
    const seed = (seedBase ^ Math.imul(serial, 747796405) ^ Math.imul(index, 2891336453) ^ 0x9e3779b9) >>> 0;
    const rng = new ParticleRng(pcgHash(seed));
    const position = this.samplePosition(rng);
    const direction = this.sampleDirection(rng);
    const speed = c.speed[0] + (c.speed[1] - c.speed[0]) * rng.next();
    const life = c.lifetime[0] + (c.lifetime[1] - c.lifetime[0]) * rng.next();
    const size = c.size[0] + (c.size[1] - c.size[0]) * rng.next();
    const rotation = rng.next() * TAU;
    const angularVelocity = c.rotationSpeed[0] + (c.rotationSpeed[1] - c.rotationSpeed[0]) * rng.next();
    return {
      position, velocity: [direction[0] * speed, direction[1] * speed, direction[2] * speed], acceleration: c.acceleration.slice(),
      life, maxLife: life, size, color: c.color.slice(), rotation, angularVelocity, active: 1, rng: rng.state
    };
  }
}
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize3 = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/* ================================================================ Buffer */
export class GPUParticleBuffer {
  constructor(backend, capacity, label = 'particles') {
    this.backend = backend;
    this.capacity = capacity;
    this.stride = PARTICLE_STRIDE;
    this.storage = backend.createStorageBuffer({ size: capacity * PARTICLE_STRIDE, label: label + ':state' });
    this.control = backend.createStorageBuffer({ size: CONTROL_BYTES, label: label + ':control' });
  }
  get bytes() { return this.storage.size + this.control.size; }
  upload(data, offset = 0) { return this.storage.write(data, { offset }); }
  read(options = {}) { return this.storage.read(options); }
  async readStats() { const u = await this.control.readAs(Uint32Array, { size: 8 }); return { active: u[0], emitted: u[1] }; }
  dispose() { const a = this.storage.dispose(), b = this.control.dispose(); return a || b; }
}

/* ================================================================ Simulation */
export class GPUParticleSimulation {
  constructor(backend, buffer, emitter, simulationConfig) {
    this.backend = backend; this.buffer = buffer; this.emitter = emitter;
    this.config = simulationConfig;
    this.device = backend.device;
    this.workgroupSize = simulationConfig.workgroupSize;
    this.workgroups = Math.ceil(buffer.capacity / this.workgroupSize);
    this._time = 0; this._dispatches = 0; this._invocations = 0;
    this._params = new ArrayBuffer(SIM_PARAMS_BYTES);
    this._f32 = new Float32Array(this._params); this._u32 = new Uint32Array(this._params);
    this._timing = null;
    this._pipeline = null; this._bindGroup = null; this._clearPipeline = null; this._clearBindGroup = null;
  }
  async initialize() {
    const b = this.backend, wg = this.workgroupSize;
    this._paramsBuffer = this.device.createBuffer({ size: SIM_PARAMS_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'particle-sim-params' });
    this._pipeline = await b.createComputePipeline({ code: simulationShader(wg), entryPoint: 'main', label: 'particle-simulate', workgroupSize: [wg, 1, 1] });
    this._bindGroup = this._pipeline.createBindGroup([
      { binding: 0, resource: this.buffer.storage },
      { binding: 1, resource: this.buffer.control },
      { binding: 2, resource: this._paramsBuffer }
    ]);
    this._clearPipeline = await b.createComputePipeline({ code: clearShader(wg), entryPoint: 'main', label: 'particle-clear', workgroupSize: [wg, 1, 1] });
    this._clearBindGroup = this._clearPipeline.createBindGroup([
      { binding: 0, resource: this.buffer.storage },
      { binding: 1, resource: this.buffer.control }
    ]);
    return this;
  }
  _writeParams(dt, spawnCount, spawnBase) {
    const e = this.emitter.config, s = this.config, f = this._f32, u = this._u32;
    f[0] = dt; f[1] = this._time; f[2] = this.buffer.capacity; f[3] = s.drag;
    u[4] = spawnCount; u[5] = spawnBase; u[6] = e.seed; u[7] = SHAPE_INDEX[e.shape];
    f[8] = s.gravity[0]; f[9] = s.gravity[1]; f[10] = s.gravity[2]; f[11] = 0;
    f[12] = e.position[0]; f[13] = e.position[1]; f[14] = e.position[2]; f[15] = 0;
    f[16] = e.direction[0]; f[17] = e.direction[1]; f[18] = e.direction[2]; f[19] = e.angle;
    f[20] = e.radius; f[21] = e.height; f[22] = 0; f[23] = 0;
    f[24] = e.extents[0]; f[25] = e.extents[1]; f[26] = e.extents[2]; f[27] = 0;
    f[28] = e.speed[0]; f[29] = e.speed[1]; f[30] = e.lifetime[0]; f[31] = e.lifetime[1];
    f[32] = e.size[0]; f[33] = e.size[1]; f[34] = e.rotationSpeed[0]; f[35] = e.rotationSpeed[1];
    f[36] = e.color[0]; f[37] = e.color[1]; f[38] = e.color[2]; f[39] = e.color[3];
    f[40] = e.acceleration[0]; f[41] = e.acceleration[1]; f[42] = e.acceleration[2]; f[43] = 0;
    f[44] = f[45] = f[46] = f[47] = 0;
    this.device.queue.writeBuffer(this._paramsBuffer, 0, this._params);
  }
  /** 1 フレーム分の更新。repeat は spawn なしの純粋な更新を同一パスで繰り返す（ベンチ用）。 */
  dispatch(dt, spawnCount = 0, spawnBase = 0, { repeat = 1, timestamps = false } = {}) {
    if (!Number.isInteger(repeat) || repeat < 1) throw new RangeError('dispatch: repeat は 1 以上の整数です。');
    if (repeat > 1 && spawnCount > 0) throw new RangeError('dispatch: repeat > 1 は spawnCount 0（純粋な更新）でのみ使えます。');
    if (this.backend.lost) throw new MassiveEngineError('WebGPU デバイスが失われました。', 'E_DEVICE_LOST');
    this._time += dt;
    this._writeParams(dt, spawnCount, spawnBase);
    const encoder = this.device.createCommandEncoder({ label: 'particle-simulate' });
    const desc = {};
    if (timestamps && this._timing) desc.timestampWrites = { querySet: this._timing.querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 };
    const pass = encoder.beginComputePass(desc);
    pass.setPipeline(this._pipeline.handle);
    pass.setBindGroup(0, this._bindGroup.handle);
    for (let i = 0; i < repeat; i++) pass.dispatchWorkgroups(this.workgroups, 1, 1);
    pass.end();
    if (timestamps && this._timing) {
      encoder.resolveQuerySet(this._timing.querySet, 0, 2, this._timing.resolveBuffer, 0);
      encoder.copyBufferToBuffer(this._timing.resolveBuffer, 0, this._timing.readBuffer, 0, 16);
    }
    this.device.queue.submit([encoder.finish()]);
    this._dispatches += repeat;
    this._invocations += repeat * this.workgroups * this.workgroupSize;
    return { workgroups: [this.workgroups, 1, 1], repeats: repeat, invocations: repeat * this.workgroups * this.workgroupSize };
  }
  /** reset: 全粒子を非アクティブにし Control を 0 にする。 */
  reset() {
    const encoder = this.device.createCommandEncoder({ label: 'particle-reset' });
    const pass = encoder.beginComputePass();
    pass.setPipeline(this._clearPipeline.handle);
    pass.setBindGroup(0, this._clearBindGroup.handle);
    pass.dispatchWorkgroups(this.workgroups, 1, 1);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    return this;
  }
  /** GPU timestamp query（device が timestamp-query 対応時のみ）。 */
  enableTiming() {
    if (this._timing) return true;
    if (!this.device.features || !this.device.features.has('timestamp-query')) return false;
    const QUERY_RESOLVE = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.QUERY_RESOLVE : 512;
    this._timing = {
      querySet: this.device.createQuerySet({ type: 'timestamp', count: 2 }),
      resolveBuffer: this.device.createBuffer({ size: 16, usage: QUERY_RESOLVE | GPUBufferUsage.COPY_SRC, label: 'particle-timestamp-resolve' }),
      readBuffer: this.device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST, label: 'particle-timestamp-read' })
    };
    return true;
  }
  get timingSupported() { return !!this._timing; }
  /** 直近の timestamp パスの GPU 時間（ms）。timestamp 非対応なら null。 */
  async readGpuTimeMs() {
    if (!this._timing) return null;
    await this._timing.readBuffer.mapAsync(GPUMapMode.READ);
    const t = new BigUint64Array(this._timing.readBuffer.getMappedRange());
    const begin = t[0], end = t[1];
    this._timing.readBuffer.unmap();
    if (end <= begin) return null;
    return Number(end - begin) / 1e6;
  }
  get stats() { return { dispatches: this._dispatches, invocations: this._invocations, workgroups: this.workgroups, workgroupSize: this.workgroupSize }; }
  get paramsBytes() { return SIM_PARAMS_BYTES; }
  get timingBytes() { return this._timing ? 32 : 0; }
  dispose() {
    if (this._paramsBuffer) this._paramsBuffer.destroy();
    if (this._timing) {
      this._timing.querySet.destroy(); this._timing.resolveBuffer.destroy(); this._timing.readBuffer.destroy();
    }
    if (this._bindGroup) this._bindGroup.dispose();
    if (this._clearBindGroup) this._clearBindGroup.dispose();
    if (this._pipeline) this._pipeline.dispose();
    if (this._clearPipeline) this._clearPipeline.dispose();
    this._timing = null; this._paramsBuffer = null;
  }
}

/* ================================================================ Material */
export class GPUParticleMaterial {
  constructor(config = {}) { this.config = normalizeParticleConfig({ material: config }).material; }
  update(partial = {}) { this.config = normalizeParticleConfig({ material: partial }, { material: this.config }).material; return this.config; }
}

/* ================================================================ Renderer */
export class GPUParticleRenderer {
  constructor(backend, buffer, material) {
    this.backend = backend; this.buffer = buffer; this.material = material;
    this.materialConfig = Object.assign({}, material.config);
    this.device = backend.device;
    this._params = new Float32Array(RENDER_PARAMS_BYTES / 4);
    this._pipeline = null; this._bindGroup = null; this._paramsBuffer = null; this._module = null;
  }
  initialize() {
    this._paramsBuffer = this.device.createBuffer({ size: RENDER_PARAMS_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'particle-render-params' });
    this._module = this.device.createShaderModule({ code: renderShader(), label: 'particle-render' });
    this._buildPipeline();
    return this;
  }
  _blendState() {
    const additive = this.material.config.blending === 'additive';
    return {
      color: { srcFactor: 'src-alpha', dstFactor: additive ? 'one' : 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: additive ? 'one' : 'one-minus-src-alpha', operation: 'add' }
    };
  }
  _buildPipeline() {
    const m = this.material.config;
    this._pipeline = this.device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: this._module, entryPoint: 'vsMain', buffers: [] },
      fragment: { module: this._module, entryPoint: 'fsMain', targets: [{ format: this.backend.format, blend: this._blendState() }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: !!m.depthWrite, depthCompare: m.depthTest ? 'less-equal' : 'always' },
      multisample: { count: 1 }
    });
    this._rebuildBindGroup();
  }
  _rebuildBindGroup() {
    const b = this.backend, tex = this.material.config.texture;
    let view = b._whiteView, sampler = b._sampler(null);
    if (tex) { const g = b._texture(tex); if (g) { view = g.view; sampler = b._sampler(tex); } }
    this._bindGroup = this.device.createBindGroup({
      layout: this._pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this._paramsBuffer } },
        { binding: 1, resource: { buffer: this.buffer.storage.handle } },
        { binding: 2, resource: sampler },
        { binding: 3, resource: view }
      ],
      label: 'particle-render-bg'
    });
  }
  setMaterial(material) {
    const before = this.materialConfig, after = material.config;
    this.material = material;
    this.materialConfig = Object.assign({}, after);
    if (before.blending !== after.blending || before.depthTest !== after.depthTest || before.depthWrite !== after.depthWrite) this._buildPipeline();
    else if (before.texture !== after.texture) this._rebuildBindGroup();
    return this;
  }
  _writeParams(camera) {
    const vp = camera.viewProjection, view = camera.view, d = this._params;
    for (let i = 0; i < 16; i++) d[i] = vp[i];
    d[16] = view[0]; d[17] = view[4]; d[18] = view[8]; d[19] = 0;
    d[20] = view[1]; d[21] = view[5]; d[22] = view[9]; d[23] = 0;
    d[24] = this.backend._size.width; d[25] = this.backend._size.height; d[26] = 1; d[27] = 1;
    this.device.queue.writeBuffer(this._paramsBuffer, 0, d);
  }
  /** 既存 RenderPass の内部で呼ばれる（CPU readback なし）。 */
  encode(pass, camera) {
    if (!this._pipeline || !this._bindGroup) return 0;
    this._writeParams(camera);
    pass.setPipeline(this._pipeline);
    pass.setBindGroup(0, this._bindGroup);
    pass.draw(6, this.buffer.capacity, 0, 0);
    return 1;
  }
  get paramsBytes() { return RENDER_PARAMS_BYTES; }
  dispose() {
    if (this._paramsBuffer) this._paramsBuffer.destroy();
    this._bindGroup = null; this._pipeline = null; this._module = null;
  }
}

/* ================================================================ System */
export class GPUParticleSystem {
  constructor(engine, configuration) {
    this.engine = engine; this.backend = engine.renderer; this.configuration = configuration;
    this.capacity = configuration.maxParticles;
    this.emitter = new GPUParticleEmitter(configuration.emitter);
    this.material = new GPUParticleMaterial(configuration.material);
    this.buffer = null; this.simulation = null; this.renderer = null;
    this.running = false; this.visible = true; this.disposed = false;
    this._spawnBase = 0; this._spawnAcc = 0; this._burst = 0; this._acc = 0; this._time = 0;
    this._unsubscribe = null;
    this.stats = {
      capacity: this.capacity, active: 0, emitted: 0, frames: 0, dispatches: 0, invocations: 0,
      uploadBytes: 0, readbackBytes: 0, gpuTimeMs: null, lastDt: 0, running: false, visible: true
    };
  }
  async _initialize() {
    const b = this.backend, limits = b.device.limits || {}, bytes = this.capacity * PARTICLE_STRIDE;
    if (limits.maxStorageBufferBindingSize && bytes > limits.maxStorageBufferBindingSize) throw new MassiveEngineError('maxParticles=' + this.capacity + ' は maxStorageBufferBindingSize (' + limits.maxStorageBufferBindingSize + ') を超えます。', 'E_BUFFER_LIMIT');
    if (limits.maxBufferSize && bytes > limits.maxBufferSize) throw new MassiveEngineError('maxParticles=' + this.capacity + ' は maxBufferSize (' + limits.maxBufferSize + ') を超えます。', 'E_BUFFER_LIMIT');
    try {
      this.buffer = new GPUParticleBuffer(b, this.capacity);
      this.simulation = new GPUParticleSimulation(b, this.buffer, this.emitter, this.configuration.simulation);
      await this.simulation.initialize();
      this.renderer = new GPUParticleRenderer(b, this.buffer, this.material);
      this.renderer.initialize();
      if (typeof b._registerParticleSystem !== 'function') throw new MassiveEngineError('バックエンドが GPU Particle 描画に対応していません。', 'E_BACKEND_UNSUPPORTED');
      b._registerParticleSystem(this);
    } catch (e) {
      this._releaseResources();
      throw e;
    }
    return this;
  }
  _releaseResources() {
    if (this.backend && typeof this.backend._unregisterParticleSystem === 'function') this.backend._unregisterParticleSystem(this);
    if (this.renderer) { this.renderer.dispose(); this.renderer = null; }
    if (this.simulation) { this.simulation.dispose(); this.simulation = null; }
    if (this.buffer) { this.buffer.dispose(); this.buffer = null; }
  }
  /* ---------------- 公開操作 ---------------- */
  play() { this._assertAlive(); this.running = true; this.visible = true; this.stats.running = true; this.stats.visible = true; return this; }
  pause() { this._assertAlive(); this.running = false; this.stats.running = false; return this; }
  stop() { this._assertAlive(); this.running = false; this.visible = false; this.stats.running = false; this.stats.visible = false; return this; }
  reset() {
    this._assertAlive();
    this.simulation.reset();
    this._spawnBase = 0; this._spawnAcc = 0; this._burst = 0; this._acc = 0;
    this.stats.active = 0; this.stats.emitted = 0;
    return this;
  }
  burst(count = 1) {
    this._assertAlive();
    if (!Number.isInteger(count) || count < 0) throw new RangeError('burst: count は 0 以上の整数です。');
    this._burst += count; return this;
  }
  setEmissionRate(rate) { this._assertAlive(); this.emitter.emissionRate = rate; this.configuration.emitter.emissionRate = rate; return this; }
  /** 設定の部分更新。maxParticles / workgroupSize は再作成が必要なため変更できない。 */
  updateConfiguration(partial = {}) {
    this._assertAlive();
    if (partial.maxParticles !== undefined && partial.maxParticles !== this.capacity) throw new MassiveEngineError('maxParticles の変更はシステムの再作成が必要です。', 'E_PARTICLE_CONFIG');
    if (partial.simulation && partial.simulation.workgroupSize !== undefined && partial.simulation.workgroupSize !== this.simulation.workgroupSize) throw new MassiveEngineError('workgroupSize の変更はシステムの再作成が必要です。', 'E_PARTICLE_CONFIG');
    const next = this.configuration.with(partial);
    const emitterChanged = JSON.stringify(next.emitter) !== JSON.stringify(this.configuration.emitter);
    const materialChanged = JSON.stringify(next.material) !== JSON.stringify(this.configuration.material);
    this.configuration = next;
    this.simulation.config = next.simulation;
    if (emitterChanged) this.emitter = new GPUParticleEmitter(next.emitter);
    if (materialChanged) { this.material.update(next.material); this.renderer.setMaterial(this.material); }
    return this;
  }
  /* ---------------- 毎フレーム ---------------- */
  update(dt, options = {}) {
    if (this.disposed || !this.running || !(dt > 0)) return 0;
    this.stats.frames++;
    const s = this.configuration.simulation;
    const clamped = Math.min(dt, s.maxDelta);
    let steps = 0;
    if (s.fixedTimeStep > 0) {
      this._acc += Math.min(clamped, s.fixedTimeStep * s.maxSubSteps);
      while (this._acc >= s.fixedTimeStep && steps < s.maxSubSteps) { this._stepOnce(s.fixedTimeStep, options); this._acc -= s.fixedTimeStep; steps++; }
      if (steps >= s.maxSubSteps) this._acc = 0;
    } else { this._stepOnce(clamped, options); steps = 1; }
    return steps;
  }
  _stepOnce(dt, options = {}) {
    this._time += dt; this.stats.lastDt = dt;
    this._spawnAcc += this.emitter.emissionRate * dt + this._burst; this._burst = 0;
    let spawnCount = Math.floor(this._spawnAcc); this._spawnAcc -= spawnCount;
    spawnCount = Math.min(spawnCount, this.capacity);
    const r = this.simulation.dispatch(dt, spawnCount, this._spawnBase, options);
    this._spawnBase += spawnCount;
    this.stats.dispatches = this.simulation.stats.dispatches;
    this.stats.invocations = this.simulation.stats.invocations;
    return r;
  }
  /** GPU 上の active / emitted を読み戻す（明示的な統計 readback。描画には使わない）。 */
  async readStats() {
    this._assertAlive();
    const s = await this.buffer.readStats();
    this.stats.active = s.active; this.stats.emitted = s.emitted;
    this.stats.readbackBytes += 8;
    return { active: s.active, emitted: s.emitted, capacity: this.capacity };
  }
  /** デバッグ/検証用の粒子データ読み戻し。描画経路では呼ばない。 */
  async readParticles({ offset = 0, size = 0 } = {}) {
    this._assertAlive();
    const bytes = await this.buffer.read({ offset, size });
    this.stats.readbackBytes += bytes.byteLength;
    return bytes;
  }
  /** 初期状態を直接アップロードする（テスト・ベンチマーク用）。 */
  uploadParticles(data, offset = 0) {
    this._assertAlive();
    this.buffer.upload(data, offset);
    this.stats.uploadBytes += data.byteLength;
    return this;
  }
  /** ベンチマーク用: 直近の GPU timestamp 時間（ms）。 */
  async readGpuTimeMs() { return this.simulation ? this.simulation.readGpuTimeMs() : null; }
  enableGpuTiming() { return this.simulation ? this.simulation.enableTiming() : false; }
  get bufferBytes() { return this.buffer ? this.buffer.bytes + this.simulation.paramsBytes + this.renderer.paramsBytes + this.simulation.timingBytes : 0; }
  get presetNames() { return PARTICLE_PRESET_NAMES; }
  _encodeRender(pass, camera) { if (!this.visible || this.disposed || !this.renderer) return 0; return this.renderer.encode(pass, camera); }
  _assertAlive() { if (this.disposed) throw new MassiveEngineError('GPUParticleSystem は破棄済みです。', 'E_DISPOSED'); }
  dispose() {
    if (this.disposed) return false;
    this.disposed = true; this.running = false; this.visible = false;
    if (this._unsubscribe) { this._unsubscribe(); this._unsubscribe = null; }
    this._releaseResources();
    return true;
  }
}

/* ================================================================ Manager（engine.particles） */
export class ParticleManager {
  constructor(engine) { this.engine = engine; this.systems = new Set(); this.disposed = false; }
  get supported() { const r = this.engine && this.engine.renderer; return !!(r && r.computeSupported); }
  get count() { return this.systems.size; }
  async create(config = {}) {
    if (this.disposed) throw new MassiveEngineError('ParticleManager は破棄済みです。', 'E_DISPOSED');
    const engine = this.engine, backend = engine && engine.renderer;
    if (!backend) throw new MassiveEngineError('レンダラがありません。', 'E_BACKEND_NOT_READY');
    if (typeof engine.isBackendReady === 'boolean' && !engine.isBackendReady) throw new MassiveEngineError('バックエンドの初期化が完了していません。await engine.initializeAsync() を先に呼んでください。', 'E_BACKEND_NOT_READY');
    if (!backend.computeSupported) throw new MassiveEngineError('GPU Particle は WebGPU Compute が必要です。WebGL2 では利用できません。', 'E_BACKEND_UNSUPPORTED');
    const cfg = new GPUParticleConfiguration(config);
    const system = new GPUParticleSystem(engine, cfg);
    await system._initialize();
    this.systems.add(system);
    if (typeof engine.addSystem === 'function') system._unsubscribe = engine.addSystem(system);
    return system;
  }
  *[Symbol.iterator]() { yield* this.systems; }
  dispose() {
    if (this.disposed) return false;
    this.disposed = true;
    for (const s of Array.from(this.systems)) s.dispose();
    this.systems.clear();
    return true;
  }
}

/* ================================================================ CPU reference（ベンチ・単体テスト用ミラー） */
/**
 * WGSL の更新部分（発生なし）の JS ミラー。80-byte 構造をその場で更新する。
 * GPU の代用ではなく、比較ベンチマークと寿命/リサイクルの単体検証用。
 */
export function stepParticlesCPU(data, capacity, dt, { gravity = [0, 0, 0], drag = 0 } = {}) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (bytes.byteLength < capacity * PARTICLE_STRIDE) throw new RangeError('stepParticlesCPU: データが capacity に足りません。');
  const f = new Float32Array(bytes.buffer, bytes.byteOffset, capacity * PARTICLE_FLOATS);
  const u = new Uint32Array(bytes.buffer, bytes.byteOffset, capacity * PARTICLE_FLOATS);
  const damp = Math.max(0, 1 - drag * dt);
  let active = 0;
  for (let i = 0; i < capacity; i++) {
    const o = i * PARTICLE_FLOATS;
    if (u[o + 18] !== 1) continue;
    const life = f[o + 3] - dt;
    if (life <= 0) { u[o + 18] = 0; continue; }
    f[o + 3] = life;
    for (let k = 0; k < 3; k++) {
      let v = f[o + 4 + k] + (gravity[k] + f[o + 8 + k]) * dt;
      v *= damp;
      f[o + 4 + k] = v;
      f[o + k] += v * dt;
    }
    f[o + 16] += f[o + 17] * dt;
    active++;
  }
  return active;
}
