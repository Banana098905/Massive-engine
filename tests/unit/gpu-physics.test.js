/*
 * GPU Physics Architecture の単体テスト（P5-A）。
 * 偽 GPUDevice による CPU 側ロジック・スケジューラ・バッファ管理の検証で、
 * 実 GPU の Compute は tests/browser/run-gpu-physics.mjs で検証する。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebGPUBackend } from '../../src/render/backends/webgpu.js';
import { PhysicsWorld } from '../../src/physics.js';
import {
  GPUPhysicsScheduler, GPUPhysicsWorld, GPUPhysicsBuffer, GPUStateBuffer, GPUPhysicsManager,
  GPUPhysicsPipeline, integrateBodiesCPU, GPU_PHYSICS_STRIDE, GPU_PHYSICS_FLOATS, GPU_PHYSICS_LAYOUT,
  GPU_PHYSICS_PARAMS_BYTES, GPU_PHYSICS_PIPELINE_STAGES, PHYSICS_MODES, inverseInertiaWorld
} from '../../src/gpu-physics.js';

globalThis.GPUBufferUsage = { MAP_READ: 1, COPY_DST: 2, UNIFORM: 4, VERTEX: 8, INDEX: 16, STORAGE: 32, COPY_SRC: 64, INDIRECT: 128, QUERY_RESOLVE: 512 };
globalThis.GPUTextureUsage = { TEXTURE_BINDING: 1, RENDER_ATTACHMENT: 2, COPY_DST: 4, COPY_SRC: 8, STORAGE_BINDING: 16 };
globalThis.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
globalThis.GPUMapMode = { READ: 1, WRITE: 2 };

function makeDevice({ lost = new Promise(() => { }), limits = {} } = {}) {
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
    features: new Set(), lost, addEventListener() { },
    createBuffer(desc) {
      const data = new Uint8Array(desc.size);
      return { size: desc.size, usage: desc.usage, label: desc.label, destroyed: false, _data: data, destroy() { this.destroyed = true; }, getMappedRange() { return data.buffer; }, async mapAsync() { }, unmap() { } };
    },
    createTexture(desc) { const t = { desc, destroyed: false, createView: () => ({ texture: t }), destroy() { t.destroyed = true; } }; return t; },
    createSampler: d => ({ sampler: d }),
    createShaderModule: ({ code, label }) => ({ code, label, getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: d => ({ bgl: d }), createPipelineLayout: d => ({ layout: d }), createBindGroup: d => ({ bindGroup: d }),
    createRenderPipeline: d => ({ pipeline: d, getBindGroupLayout: () => ({ renderLayout: true }) }),
    createComputePipeline: d => ({ pipeline: d, getBindGroupLayout: group => ({ group, layout: d.layout }) }),
    async createComputePipelineAsync(d) { return { pipeline: d, getBindGroupLayout: group => ({ group, layout: d.layout }) }; },
    createCommandEncoder() {
      const pass = { setPipeline() { }, setBindGroup() { }, dispatchWorkgroups(x, y, z) { this.dispatch = [x, y, z]; }, end() { } };
      return { beginComputePass: () => pass, beginRenderPass: () => ({ setPipeline() { }, setBindGroup() { }, setVertexBuffer() { }, setIndexBuffer() { }, draw() { }, drawIndexed() { }, drawIndirect() { }, end() { } }), copyBufferToBuffer(src, so, dst, dof, size) { dst._data.set(src._data.subarray(so, so + size), dof); }, copyTextureToBuffer() { }, resolveQuerySet() { }, finish: () => ({}) };
    },
    queue: { writeBuffer(buffer, offset, src) { buffer._data.set(new Uint8Array(src.buffer ?? src, src.byteOffset ?? 0, src.byteLength ?? src.length), offset); }, writeTexture() { }, submit() { } },
    destroy() { this.destroyed = true; }
  };
}
function makeCanvas() { const ctx = { configure() { }, getCurrentTexture: () => ({ createView: () => ({}) }) }; return { width: 320, height: 240, getContext: t => t === 'webgpu' ? ctx : null }; }
async function mkBackend(opts = {}) {
  const device = makeDevice(opts);
  const adapter = { features: new Set(), limits: device.limits, info: { vendor: 'mock', architecture: 'mock' }, requestDevice: async () => device };
  const backend = new WebGPUBackend(makeCanvas(), { gpu: { requestAdapter: async () => adapter, getPreferredCanvasFormat: () => 'bgra8unorm' } });
  await backend.initializeAsync();
  return { backend, device };
}

test('Physics: Scheduler は固定ステップ・accumulator・substeps・pause/resume/reset を管理', () => {
  const s = new GPUPhysicsScheduler({ fixedTimeStep: 1 / 60, maxSubSteps: 3, maxDelta: 0.1 });
  let steps = 0;
  assert.equal(s.advance(1 / 30, () => steps++), 2);
  assert.equal(steps, 2); assert.equal(s.tick, 2);
  assert.equal(s.advance(1 / 120, () => steps++), 0, 'accumulator に端数');
  assert.equal(s.advance(1 / 120, () => steps++), 1);
  s.pause(); assert.equal(s.advance(1 / 60, () => steps++), 0);
  s.resume(); assert.equal(s.advance(1 / 60, () => steps++), 1);
  assert.equal(s.advance(1.0, () => steps++), 3, 'maxSubSteps で制限');
  assert.ok(s.fixed.droppedTime > 0 || s.fixed.acc < s.fixedTimeStep);
  s.reset(); assert.equal(s.tick, 0); assert.equal(s.alpha, 0);
  assert.equal(s.fixedTimeStep, 1 / 60);
  assert.throws(() => s.setTimeScale(-1), RangeError);
});

test('Physics: CPU 積分（重力・力・減衰・地面・静的 body・AABB・回転）', () => {
  const state = new Float32Array(2 * GPU_PHYSICS_FLOATS), u = new Uint32Array(state.buffer);
  const o = 0;
  state[o] = 0; state[o + 1] = 10; state[o + 3] = 0.5; state[o + 7] = 1; state[o + 11] = 0; state[o + 15] = 0;
  state[o + 19] = 1; state[o + 24] = state[o + 25] = state[o + 26] = 1; u[o + 30] = 1;
  state[o + 16] = 5; // force x
  const o2 = GPU_PHYSICS_FLOATS;
  state[o2 + 1] = 5; state[o2 + 3] = 0.5; u[o2 + 30] = 1; state[o2 + 19] = 0;
  const moved = integrateBodiesCPU(state, 2, 0.1, { gravity: [0, -10, 0], ground: false });
  assert.equal(moved, 1, '静的 body は更新しない');
  assert.ok(Math.abs(state[o + 8] - 0.5) < 1e-5, 'force -> velocity x: ' + state[o + 8]);
  assert.ok(Math.abs(state[o + 9] + 1) < 1e-5, 'gravity -> velocity y: ' + state[o + 9]);
  assert.ok(Math.abs(state[o + 1] - 9.9) < 1e-4, 'position y: ' + state[o + 1]);
  assert.equal(state[o2 + 1], 5, 'static は動かない');
  assert.ok(Math.abs(state[o + 32] - (state[o] - 0.5)) < 1e-5 && Math.abs(state[o + 37] - (state[o + 1] + 0.5)) < 1e-5, 'AABB');
  const ql = Math.hypot(state[o + 4], state[o + 5], state[o + 6], state[o + 7]);
  assert.ok(Math.abs(ql - 1) < 1e-5, 'quaternion 正規化: ' + ql);
  // 地面
  state[o + 1] = 0.2; state[o + 9] = -5; state[o + 19] = 1;
  integrateBodiesCPU(state, 1, 0.1, { gravity: [0, -10, 0], ground: true, groundY: 0, restitution: 0.5 });
  assert.ok(Math.abs(state[o + 1] - 0.5) < 1e-5, '地面で clamp: ' + state[o + 1]);
  assert.ok(state[o + 9] > 0, '反発: ' + state[o + 9]);
  assert.throws(() => integrateBodiesCPU(state, 1, 0), RangeError);
  assert.throws(() => integrateBodiesCPU(state, 99, 0.1), RangeError);
});

test('Physics: Buffer 管理（容量拡張・instance 出力の上限・破棄）', async () => {
  const { backend } = await mkBackend();
  const sb = new GPUStateBuffer(backend, 8);
  assert.equal(sb.capacity, 8); assert.equal(sb.bytes, 8 * GPU_PHYSICS_STRIDE);
  assert.equal(sb._ensure(8), false);
  assert.equal(sb._ensure(32), true);
  assert.equal(sb.capacity, 32);
  const buf = new GPUPhysicsBuffer(backend, 16);
  assert.equal(buf.bytes, 16 * GPU_PHYSICS_STRIDE + GPU_PHYSICS_PARAMS_BYTES);
  const inst = backend.device.createBuffer({ size: 8 * 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  buf.bindInstanceOutput(inst, 8);
  assert.equal(buf.instanceOutput, inst);
  assert.throws(() => buf.bindInstanceOutput(inst, 9), e => e.code === 'E_BUFFER_LIMIT');
  sb.dispose(); buf.dispose(); assert.equal(sb.capacity, 0);
  backend.dispose();
});

test('Physics(mock): GPU World の step・固定ステップ・Buffer 再利用・dispose', async () => {
  const { backend } = await mkBackend();
  const w = new GPUPhysicsWorld(backend, { maxBodies: 16, mode: 'gpu', autoGpuThreshold: 1 });
  await w.initialize();
  assert.equal(w.effectiveMode, 'gpu');
  assert.ok(w.pipeline && w.pipeline.pipeline, 'compute pipeline');
  for (let i = 0; i < 4; i++) w.addBody({ position: [i, 5, 0], radius: 0.5, mass: 1 });
  assert.equal(w.step(1 / 60), 1); assert.equal(w.tick, 1); assert.equal(w.stats.gpuSteps, 1);
  assert.equal(w.step(1 / 30), 2); assert.equal(w.tick, 3);
  const cap = w.buffer.state.capacity;
  w.step(1 / 60);
  assert.equal(w.buffer.state.capacity, cap, 'Buffer 再利用');
  w.pause(); assert.equal(w.step(1 / 60), 0); w.resume();
  assert.equal(w.step(1 / 60), 1);
  assert.equal(w.readTiming instanceof Function, true);
  assert.equal(await w.readTiming(), null, 'timestamp 非対応');
  assert.equal(w.dispose(), true); assert.equal(w.dispose(), false);
  assert.equal(backend.statistics.resources, 0);
  backend.dispose();
});

test('Physics: 既存 PhysicsWorld との互換（import / export）', async () => {
  const cpu = new PhysicsWorld({ gravity: [0, -9.81, 0], bounds: { min: [-10, -10, -10], max: [10, 10, 10] }, fixedTimeStep: 1 / 60 });
  cpu.addBody({ position: [0, 5, 0], radius: 0.5, mass: 1 });
  cpu.addBody({ position: [1, 3, 0], radius: 0.5, mass: 2 });
  const { backend } = await mkBackend();
  const w = new GPUPhysicsWorld(backend, { maxBodies: 8, mode: 'cpu' });
  await w.initialize();
  assert.equal(w.effectiveMode, 'cpu');
  w.fromPhysicsWorld(cpu);
  assert.equal(w.bodyCount, cpu.count);
  const y0 = cpu.pos[1];
  for (let i = 0; i < 10; i++) w.step(1 / 60);
  assert.ok(w.tick === 10);
  w.applyToPhysicsWorld(cpu);
  assert.ok(cpu.pos[1] < y0, '重力で落下: ' + cpu.pos[1] + ' < ' + y0);
  assert.ok(Math.abs(cpu.pos[3] - w.cpuState[GPU_PHYSICS_FLOATS]) < 1e-4, '2 体目の x 一致');
  w.dispose(); backend.dispose();
});

test('Physics: WebGL2 / Compute 非対応は CPU ミラーへフォールバック（偽装しない）', async () => {
  const w = new GPUPhysicsWorld({ computeSupported: false, lost: false }, { maxBodies: 4, mode: 'gpu' });
  await w.initialize();
  assert.equal(w.effectiveMode, 'cpu');
  assert.equal(w.gpuSupported, false);
  assert.equal(w.buffer, null); assert.equal(w.pipeline, null);
  w.addBody({ position: [0, 2, 0], radius: 0.5, mass: 1 });
  assert.equal(w.step(1 / 60), 1); assert.equal(w.tick, 1); assert.equal(w.stats.cpuSteps, 1);
  assert.throws(() => w.bindInstanceOutput({}), e => e.code === 'E_BACKEND_UNSUPPORTED');
  const mgr = new GPUPhysicsManager({ renderer: { computeSupported: false }, isBackendReady: true });
  const w2 = await mgr.create({ maxBodies: 4 });
  assert.equal(w2.effectiveMode, 'cpu');
  assert.equal(mgr.effectiveMode, 'cpu');
  mgr.dispose(); w.dispose();
});

test('Physics: Device Lost で step が E_DEVICE_LOST', async () => {
  const { backend } = await mkBackend();
  const w = new GPUPhysicsWorld(backend, { maxBodies: 4, mode: 'gpu' });
  await w.initialize(); w.addBody({ position: [0, 1, 0] });
  backend.lost = true;
  assert.throws(() => w.step(1 / 60), e => e.code === 'E_DEVICE_LOST');
  w.dispose(); backend.dispose();
});

test('Physics: レイアウト・定数・パイプライン段階', () => {
  assert.equal(GPU_PHYSICS_STRIDE, 192);
  assert.equal(GPU_PHYSICS_FLOATS, 48);
  assert.equal(GPU_PHYSICS_STRIDE, GPU_PHYSICS_FLOATS * 4);
  assert.equal(GPU_PHYSICS_LAYOUT.position, 0);
  assert.equal(GPU_PHYSICS_LAYOUT.id, 28);
  assert.deepEqual(PHYSICS_MODES, ['cpu', 'gpu', 'auto']);
  assert.equal(GPU_PHYSICS_PIPELINE_STAGES.length, 8);
  assert.equal(GPU_PHYSICS_PIPELINE_STAGES[0], 'state-update');
  assert.equal(GPU_PHYSICS_PIPELINE_STAGES[7], 'physics-result-application');
});

test('P5: inverseInertiaWorld は R·diag(invI)·Rᵀ·v と一致する', () => {
  const norm = q => { const l = Math.hypot(...q); return q.map(v => v / l); };
  const R = q => [1 - 2 * (q[1] * q[1] + q[2] * q[2]), 2 * (q[0] * q[1] - q[2] * q[3]), 2 * (q[0] * q[2] + q[1] * q[3]),
    2 * (q[0] * q[1] + q[2] * q[3]), 1 - 2 * (q[0] * q[0] + q[2] * q[2]), 2 * (q[1] * q[2] - q[0] * q[3]),
    2 * (q[0] * q[2] - q[1] * q[3]), 2 * (q[1] * q[2] + q[0] * q[3]), 1 - 2 * (q[0] * q[0] + q[1] * q[1])];
  let seed = 12345; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  for (let t = 0; t < 20; t++) {
    const q = norm([rnd() - 0.5, rnd() - 0.5, rnd() - 0.5, rnd() - 0.5]);
    const diag = [0.5 + rnd() * 3, 0.5 + rnd() * 3, 0.5 + rnd() * 3], v = [rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1];
    const got = inverseInertiaWorld(q, diag, v), m = R(q);
    // M = R diag Rᵀ
    const RD = [m[0] * diag[0], m[1] * diag[1], m[2] * diag[2], m[3] * diag[0], m[4] * diag[1], m[5] * diag[2], m[6] * diag[0], m[7] * diag[1], m[8] * diag[2]];
    const M = [0, 1, 2].map(r => [0, 1, 2].map(c => RD[r * 3] * m[c * 3] + RD[r * 3 + 1] * m[c * 3 + 1] + RD[r * 3 + 2] * m[c * 3 + 2]));
    const exp = [0, 1, 2].map(r => M[r][0] * v[0] + M[r][1] * v[1] + M[r][2] * v[2]);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(got[k] - exp[k]) < 1e-9, `t=${t} k=${k} ${got[k]} vs ${exp[k]}`);
  }
});
