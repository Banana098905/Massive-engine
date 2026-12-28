/*
 * GPU Driven Rendering の CPU/モック単体テスト（P4-C）。
 * 実 GPU の Compute / Indirect Draw は tests/browser/run-gpu-driven.mjs で検証する。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebGPUBackend } from '../../src/render/backends/webgpu.js';
import { Geometry } from '../../src/geometry.js';
import { Frustum } from '../../src/math.js';
import { PerspectiveCamera } from '../../src/node.js';
import { MeshletBuilder } from '../../src/meshlet.js';
import {
  GPUDrivenManager, GPUSceneData, GPUObjectBuffer, GPUInstanceBuffer, GPUVisibilityBuffer,
  GPUDrawCommandBuffer, GPUDrivenPipeline, GPU_DRIVEN_MODES, GPU_OBJECT_BYTES, GPU_COMMAND_BYTES,
  generateDrawCommandsCPU
} from '../../src/gpu-driven.js';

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
      const pass = { setPipeline(p) { this.pipeline = p; }, setBindGroup() { }, dispatchWorkgroups() { }, end() { } };
      return { beginComputePass: () => pass, beginRenderPass: () => ({ setPipeline() { }, setBindGroup() { }, setVertexBuffer() { }, setIndexBuffer() { }, draw() { }, drawIndexed() { }, drawIndirect() { }, drawIndexedIndirect() { }, end() { } }), copyBufferToBuffer(src, so, dst, dof, size) { dst._data.set(src._data.subarray(so, so + size), dof); }, copyTextureToBuffer() { }, resolveQuerySet() { }, finish: () => ({}) };
    },
    queue: { writeBuffer(buffer, offset, src) { buffer._data.set(new Uint8Array(src.buffer ?? src, src.byteOffset ?? 0, src.byteLength ?? src.length), offset); }, writeTexture() { }, submit() { } },
    destroy() { this.destroyed = true; }
  };
}
function makeCanvas() { const ctx = { configure() { }, getCurrentTexture: () => ({ createView: () => ({}) }) }; return { width: 320, height: 240, getContext: t => t === 'webgpu' ? ctx : null }; }
async function mkBackend(opts = {}) {
  const device = makeDevice(opts), canvas = makeCanvas();
  const adapter = { features: new Set(), limits: device.limits, info: { vendor: 'mock', architecture: 'mock' }, requestDevice: async () => device };
  const backend = new WebGPUBackend(canvas, { gpu: { requestAdapter: async () => adapter, getPreferredCanvasFormat: () => 'bgra8unorm' } });
  await backend.initializeAsync();
  return { backend, device };
}
function mkEngine(backend) { return { renderer: backend, isBackendReady: true, addSystem() { return () => { }; } }; }
function mkHierarchy() { return MeshletBuilder.build(Geometry.sphere(1, 16, 10), { maxVertices: 32, maxTriangles: 60, clusterSize: 8 }); }
function mkMatrices(n, offset = 0) { const m = new Float32Array(n * 16); for (let i = 0; i < n; i++) { const o = i * 16; m[o] = m[o + 5] = m[o + 10] = m[o + 15] = 1; m[o + 12] = offset + (i % 10) * 2; m[o + 13] = (Math.floor(i / 10) % 10) * 2; m[o + 14] = -Math.floor(i / 100) * 2; } return m; }

test('GPU Driven: Scene の Block / Instance / Material group と Object descriptor', async () => {
  const { backend } = await mkBackend();
  const h = mkHierarchy();
  const scene = new GPUSceneData(backend);
  const matA = { id: 1, color: [1, 0, 0], opacity: 1 }, matB = { id: 2, color: [0, 1, 0], opacity: 1 };
  scene.addBlock(h, Geometry.sphere(1, 16, 10));
  scene.addInstances(h, mkMatrices(5), { material: matA });
  scene.addInstances(h, mkMatrices(5, 100), { material: matB });
  assert.equal(scene.objectCount, 10);
  assert.equal(scene.groupCount, 2);
  assert.equal(scene.materials.length, 2);
  assert.equal(scene.maxMeshletsPerObject, Math.max(...h.lodLevels.map(l => l.meshletCount)));
  scene.commit();
  const u = new Uint32Array(scene.objectsGpu.buffer.handle._data.buffer, 0, 28);
  const f = new Float32Array(scene.objectsGpu.buffer.handle._data.buffer, 0, 28);
  assert.equal(u[0], 0, 'dataBlockId');
  assert.equal(u[1], 0, 'material group');
  assert.equal(u[2], 0, 'object id');
  assert.equal(u[4], 0, 'meshletBase');
  assert.equal(u[6], 0, 'attributeVertexBase');
  assert.equal(u[7], 0, 'meshletVertexBase');
  assert.equal(u[8], 0, 'triangleWordBase');
  assert.equal(u[9], 1, 'lodCount');
  assert.equal(u[12], h.lodLevels[0].meshletStart);
  assert.equal(u[16], h.lodLevels[0].meshletCount);
  assert.equal(u[20], h.lodLevels[0].clusterStart);
  assert.equal(f[24], h.lodLevels[0].maxDistance === Infinity ? 1e9 : h.lodLevels[0].maxDistance);
  const inst = new Float32Array(scene.instancesGpu.buffer.handle._data.buffer, 0, 16);
  assert.equal(inst[12], 0); assert.equal(inst[15], 1);
  assert.ok(scene.stats.meshlets > 0 && scene.stats.memoryBytes > 0, JSON.stringify(scene.stats));
  scene.dispose(); backend.dispose();
});

test('GPU Driven: Draw Command buffer（clear / args / stats / capacity）', async () => {
  const { backend } = await mkBackend();
  const cb = new GPUDrawCommandBuffer(backend, { groupCount: 2, maxCommandsPerGroup: 32, maxDrawVertices: 192 });
  cb.clear();
  assert.deepEqual(await cb.readArgs(0), { vertexCount: 192, instanceCount: 0, firstVertex: 0, firstInstance: 0 });
  assert.deepEqual(await cb.readArgs(1), { vertexCount: 192, instanceCount: 0, firstVertex: 0, firstInstance: 0 });
  const st = await cb.readStats();
  assert.equal(st.groupCount, 2);
  assert.equal(cb.commands.bytes, 2 * 32 * GPU_COMMAND_BYTES);
  cb.dispose(); backend.dispose();
});

test('GPU Driven: command limit は 16 の倍数に整列し、再 commit で Buffer を再利用', async () => {
  const { backend } = await mkBackend();
  const h = mkHierarchy(), scene = new GPUSceneData(backend);
  scene.addBlock(h, Geometry.sphere(1, 16, 10));
  scene.addInstances(h, mkMatrices(4));
  scene.commandLimit = 17;
  scene.commit();
  assert.equal(scene.maxCommandsPerGroup, 32, 'offset alignment のため 16 の倍数');
  const first = scene.commands;
  scene.commit();
  assert.equal(scene.commands, first, '同じ構成なら再作成しない');
  scene.dispose(); backend.dispose();
});

test('GPU Driven: CPU コマンド生成が P4-B の Culling と一致する', async () => {
  const { backend } = await mkBackend();
  const h = mkHierarchy(), scene = new GPUSceneData(backend);
  scene.addBlock(h, Geometry.sphere(1, 16, 10));
  scene.addInstances(h, mkMatrices(12));
  const cam = new PerspectiveCamera(60, 0.1, 200); cam.setPosition(0, 0, 10); cam.lookAt(0, 0, 0); cam.updateCamera(1);
  const fr = new Frustum().setFromMatrix(cam.viewProjection);
  const r = generateDrawCommandsCPU(scene, { frustum: fr, cameraPosition: [0, 0, 10] });
  assert.ok(r.commands.length > 0);
  assert.equal(r.commands.length / 4, r.stats.visible);
  assert.equal(r.commands.length / 4, r.groupCounts[0]);
  assert.equal(r.perObject.length, 12);
  for (let i = 0; i < r.commands.length; i += 4) { assert.equal(r.commands[i + 2], 0, 'group'); assert.ok(r.commands[i + 1] < scene.meshletData.stats.meshlets + 100); }
  const far = generateDrawCommandsCPU(scene, { frustum: fr, cameraPosition: [0, 0, 10], selectedLods: new Array(12).fill(0), margin: 0 });
  assert.ok(far.stats.tested > 0);
  scene.dispose(); backend.dispose();
});

test('GPU Driven: Manager のモード・初期化・破棄', async () => {
  const { backend } = await mkBackend();
  const engine = mkEngine(backend), mgr = new GPUDrivenManager(engine);
  assert.deepEqual(GPU_DRIVEN_MODES, ['cpu', 'gpu', 'auto']);
  assert.equal(mgr.effectiveMode, 'cpu', 'scene が無い/or 小規模');
  await mgr.initialize();
  assert.equal(mgr.rendererIntegrated, true);
  const h = mkHierarchy();
  mgr.addBlock(h, Geometry.sphere(1, 16, 10));
  mgr.addInstances(h, mkMatrices(70));
  mgr.commit();
  mgr.setMode('gpu');
  assert.equal(mgr.effectiveMode, 'gpu');
  mgr.setMode('auto');
  assert.equal(mgr.effectiveMode, 'gpu', '70 >= auto threshold');
  mgr.setMode('cpu');
  assert.equal(mgr.effectiveMode, 'cpu');
  assert.equal(GPU_OBJECT_BYTES % 16, 0);
  const pipe = new GPUDrivenPipeline(backend);
  await pipe.initialize();
  assert.equal(pipe.ready, true);
  mgr.dispose(); backend.dispose();
});

test('GPU Driven: WebGL2 では GPU リソースを作らず CPU データのみ', async () => {
  const glLike = { computeSupported: false };
  const engine = { renderer: glLike };
  const mgr = new GPUDrivenManager(engine);
  await mgr.initialize();
  const h = mkHierarchy();
  mgr.addBlock(h, Geometry.sphere(1, 16, 10));
  mgr.addInstances(h, mkMatrices(10));
  mgr.commit();
  assert.equal(mgr.effectiveMode, 'cpu');
  assert.equal(mgr.rendererIntegrated, false);
  assert.equal(mgr.scene.commands, null, 'WebGL2 では command buffer を作らない');
  assert.equal(mgr.scene.objectCount, 10);
  mgr.dispose();
});
