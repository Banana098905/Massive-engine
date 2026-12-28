/*
 * GPU Particle のモックテスト（P3-B）。
 *
 * 偽 GPUDevice による CPU 側ロジック・状態遷移・リソース管理の検証であり、実 GPU の Compute ではない。
 * WGSL は実行しない。実 GPU の Particle 更新・描画は tests/browser/run-particles.mjs で検証する。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebGPUBackend } from '../../src/render/backends/webgpu.js';
import {
  ParticleManager, GPUParticleSystem, GPUParticleEmitter, GPUParticleConfiguration, PARTICLE_SHAPES,
  normalizeParticleConfig, pcgHash, stepParticlesCPU, PARTICLE_STRIDE
} from '../../src/gpu-particles.js';
import { PARTICLE_PRESET_NAMES, getParticlePreset } from '../../src/gpu-particle-presets.js';

globalThis.GPUBufferUsage = { MAP_READ: 1, COPY_DST: 2, UNIFORM: 4, VERTEX: 8, INDEX: 16, STORAGE: 32, COPY_SRC: 64, INDIRECT: 128, QUERY_RESOLVE: 512 };
globalThis.GPUTextureUsage = { TEXTURE_BINDING: 1, RENDER_ATTACHMENT: 2, COPY_DST: 4, COPY_SRC: 8, STORAGE_BINDING: 16 };
globalThis.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
globalThis.GPUMapMode = { READ: 1, WRITE: 2 };

let texId = 0;
function makeDevice({ lost = new Promise(() => { }), compilationMessages = [], limits = {}, records = [] } = {}) {
  return {
    limits: {
      maxTextureDimension2D: 8192, maxTextureDimension1D: 8192, maxTextureDimension3D: 2048, maxTextureArrayLayers: 256,
      maxBufferSize: 1e9, maxStorageBufferBindingSize: 1e8, maxVertexBuffers: 8, maxVertexAttributes: 16,
      maxSampledTexturesPerShaderStage: 16, maxSamplersPerShaderStage: 16, maxBindGroups: 4, maxUniformBufferBindingSize: 65536,
      minUniformBufferOffsetAlignment: 256, minStorageBufferOffsetAlignment: 256,
      maxComputeWorkgroupSizeX: 256, maxComputeWorkgroupSizeY: 256, maxComputeWorkgroupSizeZ: 64,
      maxComputeInvocationsPerWorkgroup: 256, maxComputeWorkgroupStorageSize: 16384, maxComputeWorkgroupsPerDimension: 65535,
      ...limits
    },
    features: new Set(), lost,
    addEventListener() { },
    createBuffer(desc) {
      const data = new Uint8Array(desc.size);
      return {
        size: desc.size, usage: desc.usage, label: desc.label, destroyed: false, _data: data,
        destroy() { this.destroyed = true; },
        getMappedRange() { return data.buffer; },
        async mapAsync() { },
        unmap() { }
      };
    },
    createTexture(desc) { const t = { desc, destroyed: false, createView: () => ({ texture: t, viewId: ++texId }), destroy() { t.destroyed = true; } }; return t; },
    createSampler: d => ({ sampler: d }),
    createShaderModule: ({ code, label }) => ({ code, label, getCompilationInfo: async () => ({ messages: compilationMessages }) }),
    createBindGroupLayout: d => ({ bgl: d }),
    createPipelineLayout: d => ({ layout: d }),
    createBindGroup: d => ({ bindGroup: d }),
    createRenderPipeline: d => ({ pipeline: d, getBindGroupLayout: () => ({ renderLayout: true }) }),
    createComputePipeline: d => ({ pipeline: d, getBindGroupLayout: group => ({ group, layout: d.layout }) }),
    async createComputePipelineAsync(d) { return { pipeline: d, getBindGroupLayout: group => ({ group, layout: d.layout }) }; },
    createCommandEncoder() {
      const pass = {
        setPipeline(p) { this.pipeline = p; }, setBindGroup(i, bg) { (this.bindGroups || (this.bindGroups = [])).push([i, bg]); },
        dispatchWorkgroups(x, y, z) { (this.dispatches || (this.dispatches = [])).push([x, y, z]); }, end() { records.push({ kind: 'compute', dispatches: this.dispatches || [] }); }
      };
      return {
        beginComputePass: () => pass,
        beginRenderPass: () => ({ setPipeline() { }, setBindGroup() { }, setVertexBuffer() { }, setIndexBuffer() { }, draw() { }, drawIndexed() { }, end() { } }),
        copyBufferToBuffer(src, srcOffset, dst, dstOffset, size) { dst._data.set(src._data.subarray(srcOffset, srcOffset + size), dstOffset); },
        copyTextureToBuffer() { }, resolveQuerySet() { },
        finish: () => ({ finished: true })
      };
    },
    queue: {
      writeBuffer(buffer, offset, src) { buffer._data.set(new Uint8Array(src.buffer, src.byteOffset, src.byteLength), offset); },
      writeTexture() { }, copyExternalImageToTexture() { }, submit() { }
    },
    destroy() { this.destroyed = true; }
  };
}
function makeCanvas() {
  const context = { configure() { }, getCurrentTexture: () => ({ createView: () => ({ swap: true }) }) };
  return { width: 320, height: 240, getContext: t => t === 'webgpu' ? context : null };
}
async function mkBackend(deviceOptions = {}) {
  const records = deviceOptions.records || [];
  const device = makeDevice({ ...deviceOptions, records }), canvas = makeCanvas();
  const adapter = { features: new Set(), limits: device.limits, info: { vendor: 'mock', architecture: 'mock', device: 'mock', description: '' }, requestDevice: async () => device };
  const gpu = { requestAdapter: async () => adapter, getPreferredCanvasFormat: () => 'bgra8unorm' };
  const backend = new WebGPUBackend(canvas, { gpu });
  await backend.initializeAsync();
  return { backend, device, records };
}
function fakeEngine(backend) {
  const systems = [];
  return {
    renderer: backend, isBackendReady: true, _systems: systems,
    addSystem(sys) { systems.push(sys); return () => { const i = systems.indexOf(sys); if (i >= 0) systems.splice(i, 1); }; }
  };
}
async function mkManager(deviceOptions = {}) {
  const { backend, device, records } = await mkBackend(deviceOptions);
  const engine = fakeEngine(backend);
  return { manager: new ParticleManager(engine), engine, backend, device, records };
}

test('Particle(mock): 生成・既定値・設定の正規化', async () => {
  const { manager, backend, engine } = await mkManager();
  const sys = await manager.create({ maxParticles: 64, emitter: { shape: 'sphere', emissionRate: 50, radius: 2 } });
  assert.ok(sys instanceof GPUParticleSystem);
  assert.equal(sys.capacity, 64);
  assert.equal(sys.emitter.shape, 'sphere');
  assert.equal(sys.emitter.emissionRate, 50);
  assert.deepEqual(sys.configuration.simulation.gravity, [0, -9.81, 0]);
  assert.equal(sys.buffer.bytes, 64 * PARTICLE_STRIDE + 16);
  assert.equal(backend.particleSystemCount, 1);
  assert.equal(manager.count, 1);
  assert.equal(engine._systems.length, 1);
  assert.equal(manager.supported, true);
  const cfg = new GPUParticleConfiguration({ preset: 'fire' });
  assert.equal(cfg.material.blending, 'additive');
  assert.equal(cfg.emitter.shape, 'sphere');
  manager.dispose();
  assert.equal(backend.particleSystemCount, 0);
  assert.equal(backend.statistics.resources, 0);
  backend.dispose();
});

test('Particle(mock): 不正な設定は作成前に拒否される', async () => {
  const { manager, backend } = await mkManager();
  const bad = [
    { maxParticles: 0 }, { maxParticles: 1.5 }, { emitter: { shape: 'torus' } }, { emitter: { emissionRate: -1 } },
    { emitter: { lifetime: [2, 1] } }, { emitter: { lifetime: [0, 0] } }, { emitter: { color: 'not-a-color' } },
    { emitter: { direction: [0, 0, 0] } }, { emitter: { size: [-1, 2] } }, { simulation: { workgroupSize: 0 } },
    { simulation: { maxDelta: 0 } }, { material: { blending: 'weird' } }, { material: { depthTest: 'yes' } }
  ];
  for (const cfg of bad) await assert.rejects(() => manager.create(cfg), e => e instanceof RangeError || e instanceof TypeError, JSON.stringify(cfg));
  assert.equal(manager.count, 0);
  manager.dispose(); backend.dispose();
});

test('Particle(mock): GPU Device Limit（maxStorageBufferBindingSize）を検証する', async () => {
  const { manager, backend } = await mkManager({ limits: { maxStorageBufferBindingSize: 1024 } });
  await assert.rejects(() => manager.create({ maxParticles: 32 }), e => e.code === 'E_BUFFER_LIMIT');
  const ok = await manager.create({ maxParticles: 8 });
  assert.equal(ok.capacity, 8);
  manager.dispose(); backend.dispose();
});

test('Particle(mock): Emitter の形状と Seed の再現性', () => {
  for (const shape of PARTICLE_SHAPES) {
    const em = new GPUParticleEmitter({ shape, seed: 77, radius: 2, extents: [1, 2, 3], height: 4, direction: [0, 1, 0], angle: 0.3 });
    const a = em.sampleSpawn(3, 11, 99);
    assert.ok(a.position.every(Number.isFinite) && a.velocity.every(Number.isFinite), shape);
    assert.ok(a.life > 0 && a.maxLife === a.life && a.size >= 0.05 && a.active === 1, shape);
  }
  const a = new GPUParticleEmitter({ shape: 'sphere', seed: 5 }).sampleSpawn(1, 1);
  const b = new GPUParticleEmitter({ shape: 'sphere', seed: 5 }).sampleSpawn(1, 1);
  const c = new GPUParticleEmitter({ shape: 'sphere', seed: 6 }).sampleSpawn(1, 1);
  assert.deepEqual(a, b, '同じ seed は同じ初期状態');
  assert.notDeepEqual(a.position, c.position, 'seed が違えば別');
  assert.equal(pcgHash(1), pcgHash(1));
  assert.notEqual(pcgHash(1), pcgHash(2));
});

test('Particle(mock): プリセットはすべて設定データとして有効', () => {
  assert.deepEqual(PARTICLE_PRESET_NAMES, ['fire', 'smoke', 'sparks', 'magic', 'dust', 'rain']);
  for (const name of PARTICLE_PRESET_NAMES) {
    const p = getParticlePreset(name);
    const n = normalizeParticleConfig(p);
    assert.ok(n.emitter.emissionRate >= 0, name);
    assert.equal(p.emitter.shape, n.emitter.shape, name);
    p.emitter.emissionRate = 0; // 複製なので元のプリセットは変わらない
    assert.notEqual(getParticlePreset(name).emitter.emissionRate, 0, name);
  }
  assert.throws(() => getParticlePreset('nope'), RangeError);
});

test('Particle(mock): 寿命とリサイクル（CPU ミラー）', () => {
  const cap = 4, data = new Uint8Array(cap * PARTICLE_STRIDE), f = new Float32Array(data.buffer), u = new Uint32Array(data.buffer);
  for (let i = 0; i < cap; i++) { const o = i * 20; f[o + 3] = 0.1; f[o + 7] = 0.1; u[o + 18] = 1; f[o + 4] = 1; }
  assert.equal(stepParticlesCPU(data, cap, 0.05, { gravity: [0, -1, 0] }), 4);
  assert.ok(Math.abs(f[3] - 0.05) < 1e-6);
  assert.ok(f[5] < 0, '重力が速度に反映される');
  assert.equal(stepParticlesCPU(data, cap, 0.1, { gravity: [0, -1, 0] }), 0);
  for (let i = 0; i < cap; i++) assert.equal(u[i * 20 + 18], 0, '寿命切れは非アクティブ');
  assert.throws(() => stepParticlesCPU(data, cap + 1, 0.1), RangeError);
});

test('Particle(mock): Play / Pause / Stop / Reset / Burst の状態遷移', async () => {
  const { manager, backend, records } = await mkManager();
  const sys = await manager.create({ maxParticles: 8, emitter: { emissionRate: 60 } });
  const d0 = sys.stats.dispatches;
  sys.update(1 / 60);
  assert.equal(sys.stats.dispatches, d0, '停止中は dispatch しない');
  sys.play();
  sys.update(1 / 60);
  assert.equal(sys.stats.dispatches, 1);
  sys.pause(); sys.update(1 / 60);
  assert.equal(sys.stats.dispatches, 1, 'pause 中は dispatch しない');
  assert.equal(sys.visible, true, 'pause 中も描画は継続');
  sys.stop();
  assert.equal(sys.visible, false);
  sys.play();
  sys.burst(3);
  const before = sys.stats.dispatches;
  sys.update(1 / 60);
  assert.equal(sys.stats.dispatches, before + 1);
  sys.reset();
  assert.ok(records.some(r => r.kind === 'compute' && r.dispatches.length === 1), 'reset の clear dispatch');
  assert.equal(sys._spawnBase, 0);
  manager.dispose(); backend.dispose();
});

test('Particle(mock): 設定更新と再作成が必要な変更', async () => {
  const { manager, backend } = await mkManager();
  const sys = await manager.create({ maxParticles: 16, emitter: { emissionRate: 10 } });
  sys.setEmissionRate(999);
  assert.equal(sys.emitter.emissionRate, 999);
  assert.equal(sys.configuration.emitter.emissionRate, 999);
  sys.updateConfiguration({ simulation: { gravity: [0, -2, 0] }, material: { blending: 'additive' } });
  assert.deepEqual(sys.configuration.simulation.gravity, [0, -2, 0]);
  assert.equal(sys.configuration.material.blending, 'additive');
  assert.throws(() => sys.updateConfiguration({ maxParticles: 32 }), e => e.code === 'E_PARTICLE_CONFIG');
  assert.throws(() => sys.updateConfiguration({ simulation: { workgroupSize: 128 } }), e => e.code === 'E_PARTICLE_CONFIG');
  manager.dispose(); backend.dispose();
});

test('Particle(mock): Upload / Readback / Stats の往復', async () => {
  const { manager, backend } = await mkManager();
  const sys = await manager.create({ maxParticles: 4, emitter: { emissionRate: 0 } });
  const bytes = new Uint8Array(4 * PARTICLE_STRIDE).fill(7);
  sys.uploadParticles(bytes);
  const back = await sys.readParticles();
  assert.equal(back.length, bytes.length); assert.equal(back[0], 7); assert.equal(sys.stats.uploadBytes, bytes.length);
  sys.buffer.control.write(new Uint32Array([5, 9, 0, 0]));
  const st = await sys.readStats();
  assert.deepEqual({ active: st.active, emitted: st.emitted }, { active: 5, emitted: 9 });
  assert.equal(sys.stats.readbackBytes, bytes.length + 8);
  manager.dispose(); backend.dispose();
});

test('Particle(mock): 破棄は冪等で Registry を空にする', async () => {
  const { manager, backend } = await mkManager();
  const a = await manager.create({ maxParticles: 8 }), b = await manager.create({ maxParticles: 16 });
  assert.equal(backend.statistics.resources, 4, '各システム = 粒子バッファ + Control');
  assert.equal(a.dispose(), true);
  assert.equal(a.dispose(), false);
  assert.equal(backend.particleSystemCount, 1);
  assert.equal(backend.statistics.resources, 2);
  manager.dispose();
  assert.equal(backend.particleSystemCount, 0);
  assert.equal(backend.statistics.resources, 0);
  assert.equal(b.disposed, true);
  backend.dispose();
});

test('Particle: WebGL2（Compute 非対応）では E_BACKEND_UNSUPPORTED', async () => {
  const engine = { renderer: { computeSupported: false }, isBackendReady: true };
  const manager = new ParticleManager(engine);
  assert.equal(manager.supported, false);
  await assert.rejects(() => manager.create({ maxParticles: 8 }), e => e.code === 'E_BACKEND_UNSUPPORTED');
  const notReady = new ParticleManager({ renderer: { computeSupported: true }, isBackendReady: false });
  await assert.rejects(() => notReady.create({}), e => e.code === 'E_BACKEND_NOT_READY');
  manager.dispose(); notReady.dispose();
});
