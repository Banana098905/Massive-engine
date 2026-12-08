/*
 * WebGPU バックエンドのモックテスト。
 * これは偽の GPU オブジェクトによる CPU 側ロジックの検証であり、実 GPU 描画の確認ではない。
 * 実 GPU の E2E は tests/browser/run-webgpu.mjs（--enable-unsafe-webgpu）で行う。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebGPUBackend } from '../../src/render/backends/webgpu.js';
import { Scene, Mesh, PerspectiveCamera } from '../../src/node.js';
import { Geometry } from '../../src/geometry.js';
import { Material } from '../../src/material.js';

globalThis.GPUBufferUsage = { MAP_READ: 1, COPY_DST: 2, UNIFORM: 4, VERTEX: 8, INDEX: 16, STORAGE: 32, COPY_SRC: 64, INDIRECT: 128 };
globalThis.GPUTextureUsage = { TEXTURE_BINDING: 1, RENDER_ATTACHMENT: 2, COPY_DST: 4, COPY_SRC: 8, STORAGE_BINDING: 16 };
globalThis.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
globalThis.GPUMapMode = { READ: 1, WRITE: 2 };

let texId = 0;
function makeDevice({ lost = new Promise(() => { }), compilationMessages = [] } = {}) {
  return {
    limits: {
      maxTextureDimension2D: 8192, maxTextureDimension1D: 8192, maxTextureDimension3D: 2048, maxTextureArrayLayers: 256,
      maxBufferSize: 1e9, maxStorageBufferBindingSize: 1e8, maxVertexBuffers: 8, maxVertexAttributes: 16,
      maxSampledTexturesPerShaderStage: 16, maxSamplersPerShaderStage: 16, maxBindGroups: 4, maxUniformBufferBindingSize: 65536,
      minUniformBufferOffsetAlignment: 256, maxComputeWorkgroupSizeX: 256, maxComputeInvocationsPerWorkgroup: 256,
      maxComputeWorkgroupStorageSize: 16384, maxComputeWorkgroupsPerDimension: 65535
    },
    features: new Set(), lost,
    addEventListener() { },
    createBuffer(desc) {
      return { size: desc.size, usage: desc.usage, label: desc.label, destroyed: false, destroy() { this.destroyed = true; }, getMappedRange() { return new ArrayBuffer(desc.size); }, unmap() { } };
    },
    createTexture(desc) { const t = { desc, destroyed: false, createView: () => ({ texture: t, viewId: ++texId }), destroy() { t.destroyed = true; } }; return t; },
    createSampler: d => ({ sampler: d }),
    createShaderModule: ({ code, label }) => ({ code, label, getCompilationInfo: async () => ({ messages: compilationMessages }) }),
    createBindGroupLayout: d => ({ bgl: d }),
    createPipelineLayout: d => ({ layout: d }),
    createBindGroup: d => ({ bg: d }),
    createRenderPipeline: d => ({ pipeline: d }),
    createCommandEncoder() {
      const pass = { setPipeline() { }, setBindGroup() { }, setVertexBuffer() { }, setIndexBuffer() { }, draw() { }, drawIndexed() { }, end() { } };
      return { beginRenderPass: () => pass, copyTextureToBuffer() { }, finish: () => ({ finished: true }) };
    },
    queue: { writeBuffer() { }, writeTexture() { }, copyExternalImageToTexture() { }, submit() { } },
    destroy() { this.destroyed = true; }
  };
}
function makeCanvas() {
  const context = { configured: null, configure(d) { this.configured = d; }, getCurrentTexture: () => ({ createView: () => ({ swap: true }) }) };
  return { width: 320, height: 240, getContext: t => t === 'webgpu' ? context : null, _context: context };
}
async function mkBackend(deviceOptions = {}) {
  const device = makeDevice(deviceOptions), canvas = makeCanvas();
  const adapter = { features: new Set(), limits: device.limits, info: { vendor: 'mock', architecture: 'mock-arch', device: 'mock-device', description: '' }, requestDevice: async () => device };
  const gpu = { requestAdapter: async () => adapter, getPreferredCanvasFormat: () => 'bgra8unorm' };
  const backend = new WebGPUBackend(canvas, { gpu });
  await backend.initializeAsync();
  return { backend, device, canvas, adapter, gpu };
}

test('WebGPU(mock): 非同期初期化・能力検出・環境の区別', async () => {
  const { backend, canvas } = await mkBackend();
  assert.equal(backend.backendName, 'webgpu'); assert.equal(backend.ready, true);
  assert.equal(canvas._context.configured.format, 'bgra8unorm');
  const caps = backend.capabilities;
  assert.equal(caps.backend, 'webgpu'); assert.equal(caps.limits.maxTextureSize, 8192);
  assert.equal(caps.features.core.textured2D, true); assert.equal(caps.features.enhanced.computeShaders, true); assert.equal(caps.features.enhanced.transformFeedback, false);
  assert.deepEqual(caps.tiers.enhanced.filter(k => caps.features.enhanced[k]).sort(), ['computeShaders', 'indirectDrawing', 'renderBundles', 'storageBuffers']);
  assert.equal(caps.adapterInfo.vendor, 'mock'); assert.equal(caps.preferredCanvasFormat, 'bgra8unorm');
  assert.equal(caps.environment.webgpuBackend, true); assert.equal(caps.environment.webgl2Backend, false);
  backend.dispose();
});

test('WebGPU(mock): initializeAsync と dispose は冪等', async () => {
  const { backend } = await mkBackend();
  const a = backend.initializeAsync(), b = backend.initializeAsync(); assert.equal(a, b); await a;
  backend.dispose(); backend.dispose(); assert.equal(backend.disposed, true);
});

test('WebGPU(mock): リソース生成・Registry 追跡・二重解放防止', async () => {
  const { backend } = await mkBackend();
  const buf = backend.createBuffer({ data: new Float32Array([1, 2, 3]), usage: 'vertex' });
  const tex = backend.createTexture({ width: 2, height: 2, data: new Uint8Array(16) });
  const sh = backend.createShader({ stage: 'vertex', code: '@vertex fn vsMain() -> @builtin(position) vec4<f32> { return vec4<f32>(0.0); }' });
  const rt = backend.createRenderTarget({ width: 8, height: 8 });
  assert.equal(backend.statistics.resources, 4);
  assert.ok(buf.handle && tex.handle && sh.handle && rt.handle);
  assert.equal(buf.dispose(), true); assert.equal(buf.dispose(), false);
  tex.dispose(); sh.dispose(); rt.dispose();
  assert.equal(backend.statistics.resources, 0);
  backend.dispose();
});

test('WebGPU(mock): WGSL コンパイルエラーを行・列つきで返す', async () => {
  const { backend } = await mkBackend({ compilationMessages: [{ type: 'error', message: 'unexpected token', lineNum: 3, linePos: 7 }] });
  await assert.rejects(() => backend.validateShader('bad wgsl', { label: 'bad' }), e => e.code === 'E_WGSL' && /3:7/.test(e.message) && /unexpected token/.test(e.message));
  backend.dispose();
  const ok = await mkBackend();
  const r = await ok.backend.validateShader('@vertex fn vsMain() -> @builtin(position) vec4<f32> { return vec4<f32>(0.0); }');
  assert.equal(r.ok, true); ok.backend.dispose();
});

test('WebGPU(mock): RenderPass をエンコードして複数メッシュを描画（実GPUではない）', async () => {
  const { backend } = await mkBackend();
  const scene = new Scene();
  const box = new Mesh(Geometry.box(), new Material({ color: 0xff0000 })); scene.add(box);
  const ballGeo = Geometry.sphere(1, 8, 6), ball = new Mesh(ballGeo, new Material({ color: 0x00ff00 })); ball.setPosition(2, 0, 0); scene.add(ball);
  const cam = new PerspectiveCamera(50, 0.1, 100); cam.setPosition(0, 0, 8); cam.lookAt(0, 0, 0);
  const ok = backend.render(scene, cam, { time: 0.5 });
  assert.equal(ok, true);
  assert.equal(backend.stats.drawCalls, 2);
  assert.equal(backend.stats.triangles, box.geometry.triangleCount + ballGeo.triangleCount);
  assert.equal(backend.stats.visibleObjects, 2);
  backend.dispose();
});

test('WebGPU(mock): デバイスロストで描画停止・リソース無効化・onDeviceLost 通知', async () => {
  let resolveLost; const lost = new Promise(r => { resolveLost = r; });
  const { backend } = await mkBackend({ lost });
  const buf = backend.createBuffer({ data: new Float32Array([1]), usage: 'vertex' });
  let info = null; backend.onDeviceLost = x => { info = x; };
  resolveLost({ reason: 'destroyed', message: 'gone' });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(backend.lost, true); assert.deepEqual(info, { reason: 'destroyed', message: 'gone' });
  assert.equal(buf.valid, false); assert.equal(buf.lostReason, 'WebGPU device lost');
  assert.equal(backend.render(new Scene(), new PerspectiveCamera()), false);
  backend.dispose();
});

test('WebGPU: navigator.gpu が無ければ構築時に E_WEBGPU_UNAVAILABLE', () => {
  assert.throws(() => new WebGPUBackend(makeCanvas(), {}), e => e.code === 'E_WEBGPU_UNAVAILABLE');
});
