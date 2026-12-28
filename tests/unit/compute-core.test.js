/*
 * Compute Core のモックテスト（P3-A）。
 *
 * これは偽の GPUDevice による CPU 側ロジックの検証であり、実 GPU の Compute 実行ではない。
 * モックはコマンド記録・バッファのバイトコピーだけを行い、WGSL を実行しない。
 * 実 GPU の Compute / Readback は tests/browser/run-compute.mjs（別スイート）で検証する。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebGPUBackend } from '../../src/render/backends/webgpu.js';
import { WebGL2Backend } from '../../src/render/backends/webgl2.js';
import { RendererBackend } from '../../src/render/interface.js';
import { StorageBuffer, ComputePipeline, ComputeBindGroup, parseWorkgroupSize, normalizeWorkgroupSize, hashString } from '../../src/render/compute.js';

globalThis.GPUBufferUsage = { MAP_READ: 1, COPY_DST: 2, UNIFORM: 4, VERTEX: 8, INDEX: 16, STORAGE: 32, COPY_SRC: 64, INDIRECT: 128 };
globalThis.GPUTextureUsage = { TEXTURE_BINDING: 1, RENDER_ATTACHMENT: 2, COPY_DST: 4, COPY_SRC: 8, STORAGE_BINDING: 16 };
globalThis.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
globalThis.GPUMapMode = { READ: 1, WRITE: 2 };

let texId = 0;
function makeDevice({ lost = new Promise(() => { }), compilationMessages = [], limits = {}, records = [] } = {}) {
  const device = {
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
      const b = {
        size: desc.size, usage: desc.usage, label: desc.label, destroyed: false, _data: data,
        destroy() { this.destroyed = true; },
        getMappedRange() { return data.buffer; },
        async mapAsync() { },
        unmap() { this.unmapped = true; }
      };
      return b;
    },
    createTexture(desc) { const t = { desc, destroyed: false, createView: () => ({ texture: t, viewId: ++texId }), destroy() { t.destroyed = true; } }; return t; },
    createSampler: d => ({ sampler: d }),
    createShaderModule: ({ code, label }) => ({ code, label, getCompilationInfo: async () => ({ messages: compilationMessages }) }),
    createBindGroupLayout: d => ({ bgl: d }),
    createPipelineLayout: d => ({ layout: d }),
    createBindGroup: d => ({ bindGroup: d }),
    createRenderPipeline: d => ({ pipeline: d }),
    createComputePipeline: d => ({ pipeline: d, getBindGroupLayout: group => ({ group, layout: d.layout }) }),
    async createComputePipelineAsync(d) { return { pipeline: d, getBindGroupLayout: group => ({ group, layout: d.layout }) }; },
    createCommandEncoder() {
      const pass = {
        setPipeline(p) { this.pipeline = p; },
        setBindGroup(i, bg) { (this.bindGroups || (this.bindGroups = [])).push([i, bg]); },
        dispatchWorkgroups(x, y, z) { (this.dispatches || (this.dispatches = [])).push([x, y, z]); },
        end() { records.push({ kind: 'compute', pipeline: this.pipeline, bindGroups: this.bindGroups || [], dispatches: this.dispatches || [] }); }
      };
      const encoder = {
        beginComputePass: () => pass,
        beginRenderPass: () => ({ setPipeline() { }, setBindGroup() { }, setVertexBuffer() { }, setIndexBuffer() { }, draw() { }, drawIndexed() { }, end() { } }),
        copyBufferToBuffer(src, srcOffset, dst, dstOffset, size) { dst._data.set(src._data.subarray(srcOffset, srcOffset + size), dstOffset); records.push({ kind: 'copy', size, srcOffset, dstOffset }); },
        copyTextureToBuffer() { },
        finish: () => ({ finished: true })
      };
      return encoder;
    },
    queue: {
      writeBuffer(buffer, offset, src) { buffer._data.set(new Uint8Array(src.buffer, src.byteOffset, src.byteLength), offset); records.push({ kind: 'write', offset, bytes: src.byteLength }); },
      writeTexture() { }, copyExternalImageToTexture() { }, submit() { }
    },
    destroy() { this.destroyed = true; }
  };
  return device;
}
function makeCanvas() {
  const context = { configured: null, configure(d) { this.configured = d; }, getCurrentTexture: () => ({ createView: () => ({ swap: true }) }) };
  return { width: 320, height: 240, getContext: t => t === 'webgpu' ? context : null, _context: context };
}
async function mkBackend(deviceOptions = {}) {
  const records = deviceOptions.records || [];
  const device = makeDevice({ ...deviceOptions, records }), canvas = makeCanvas();
  const adapter = { features: new Set(), limits: device.limits, info: { vendor: 'mock', architecture: 'mock-arch', device: 'mock-device', description: '' }, requestDevice: async () => device };
  const gpu = { requestAdapter: async () => adapter, getPreferredCanvasFormat: () => 'bgra8unorm' };
  const backend = new WebGPUBackend(canvas, { gpu });
  await backend.initializeAsync();
  return { backend, device, canvas, adapter, gpu, records };
}

const SQUARE_WGSL = `@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@compute @workgroup_size(8, 4, 1)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i < arrayLength(&data)) { data[i] = data[i] * data[i] + 7u; }
}`;

test('Compute(mock): WGSL の workgroupSize を解析し、パイプラインをキャッシュする', async () => {
  const { backend } = await mkBackend();
  assert.equal(parseWorkgroupSize(SQUARE_WGSL).join('x'), '8x4x1');
  assert.equal(parseWorkgroupSize('@compute @workgroup_size(64) fn main() {}').join('x'), '64x1x1');
  assert.equal(parseWorkgroupSize('no workgroup'), null);
  assert.deepEqual(normalizeWorkgroupSize(32), [32, 1, 1]);
  assert.throws(() => normalizeWorkgroupSize([0, 1, 1]), RangeError);
  assert.equal(hashString('abc').length, 8);

  const a = await backend.createComputePipeline({ code: SQUARE_WGSL, label: 'square' });
  const b = await backend.createComputePipeline({ code: SQUARE_WGSL, label: 'square-again' });
  const c = await backend.createComputePipeline({ code: SQUARE_WGSL, entryPoint: 'other' });
  assert.ok(a instanceof ComputePipeline);
  assert.equal(a.entryPoint, 'main'); assert.deepEqual(a.workgroupSize, [8, 4, 1]);
  assert.equal(a.handle, b.handle, '同じキーは同じ GPU パイプラインを共有する');
  assert.notEqual(a.handle, c.handle, 'entryPoint が違えば別パイプライン');
  assert.equal(backend.statistics.computePipelines, 2);
  assert.equal(a.dispose(), true); assert.equal(backend.statistics.computePipelines, 2, '共有参照が残っている');
  assert.equal(a.dispose(), false);
  b.dispose(); c.dispose();
  assert.equal(backend.statistics.computePipelines, 0);
  backend.dispose();
});

test('Compute(mock): 不正 WGSL は E_WGSL（行・列つき）', async () => {
  const { backend } = await mkBackend({ compilationMessages: [{ type: 'error', message: 'unexpected token', lineNum: 2, linePos: 5 }] });
  await assert.rejects(() => backend.createComputePipeline({ code: 'bad wgsl', label: 'bad' }),
    e => e.code === 'E_WGSL' && /2:5/.test(e.message) && /unexpected token/.test(e.message));
  await assert.rejects(() => backend.createComputePipeline({ code: '' }), TypeError);
  await assert.rejects(() => backend.createComputePipeline({ code: SQUARE_WGSL, entryPoint: '' }), TypeError);
  backend.dispose();
});

test('Compute(mock): BindGroup の入力検証（重複・範囲・整列・上限・破棄済み）', async () => {
  const { backend } = await mkBackend({ limits: { maxStorageBufferBindingSize: 1024 } });
  const pipeline = await backend.createComputePipeline({ code: SQUARE_WGSL });
  const storage = backend.createStorageBuffer({ size: 512 });
  const bg = pipeline.createBindGroup([{ binding: 0, resource: storage }]);
  assert.ok(bg instanceof ComputeBindGroup); assert.equal(bg.group, 0); assert.equal(bg.valid, true);
  assert.throws(() => pipeline.createBindGroup([{ binding: 0, resource: storage }, { binding: 0, resource: storage }]), e => e.code === 'E_COMPUTE_BIND_GROUP');
  assert.throws(() => pipeline.createBindGroup([{ binding: 0, resource: storage, offset: 8 }]), e => e.code === 'E_COMPUTE_BIND_GROUP');
  assert.throws(() => pipeline.createBindGroup([{ binding: 0, resource: storage, offset: 0, size: 2048 }]), e => e.code === 'E_BUFFER_LIMIT');
  assert.throws(() => pipeline.createBindGroup([{ binding: 0, resource: storage, offset: 0, size: 6 }]), e => e.code === 'E_COMPUTE_BIND_GROUP');
  assert.throws(() => pipeline.createBindGroup([]), e => e.code === 'E_COMPUTE_BIND_GROUP');
  const disposed = backend.createStorageBuffer({ size: 16 }); disposed.dispose();
  assert.throws(() => pipeline.createBindGroup([{ binding: 0, resource: disposed }]), e => e.code === 'E_DISPOSED');
  assert.equal(bg.dispose(), true); assert.equal(bg.dispose(), false);
  pipeline.dispose(); storage.dispose(); backend.dispose();
});

test('Compute(mock): Dispatch の検証とコマンド記録', async () => {
  const { backend, records } = await mkBackend({ limits: { maxComputeWorkgroupsPerDimension: 8 } });
  const p1 = await backend.createComputePipeline({ code: SQUARE_WGSL });
  const p2 = await backend.createComputePipeline({ code: SQUARE_WGSL, entryPoint: 'other' });
  const storage = backend.createStorageBuffer({ size: 1024 });
  const bg = p1.createBindGroup([{ binding: 0, resource: storage }]);
  const r = p1.dispatch({ workgroups: [2, 3, 1], bindGroups: [bg] });
  assert.deepEqual(r.workgroups, [2, 3, 1]);
  assert.equal(r.invocations, 2 * 3 * 1 * 8 * 4 * 1);
  assert.equal(backend.stats.computeDispatches, 1); assert.equal(backend.stats.computeInvocations, r.invocations);
  assert.equal(p1.stats.dispatches, 1);
  const rec = records.find(x => x.kind === 'compute');
  assert.deepEqual(rec.dispatches, [[2, 3, 1]]); assert.equal(rec.bindGroups.length, 1);
  assert.throws(() => p1.dispatch({ workgroups: [0, 1, 1] }), RangeError);
  assert.throws(() => p1.dispatch({ workgroups: [1.5, 1, 1] }), RangeError);
  assert.throws(() => p1.dispatch({ workgroups: [9, 1, 1] }), RangeError);
  assert.throws(() => p2.dispatch({ bindGroups: [bg] }), e => e.code === 'E_COMPUTE_DISPATCH');
  p1.dispatchFor(17, { bindGroups: [bg] });
  assert.deepEqual(p1.stats.dispatches, 2);
  p1.dispose();
  assert.throws(() => p1.dispatch({}), e => e.code === 'E_DISPOSED');
  p2.dispose(); storage.dispose(); backend.dispose();
});

test('Compute(mock): StorageBuffer の Upload / Readback（CPU モック・実 GPU ではない）', async () => {
  const { backend } = await mkBackend();
  const data = new Uint32Array([1, 2, 3, 4]);
  const sb = backend.createStorageBuffer({ data, label: 'nums' });
  assert.ok(sb instanceof StorageBuffer);
  assert.equal(sb.size, 16); assert.equal(sb.readOnly, false); assert.equal(sb.valid, true);
  let out = await sb.readAs(Uint32Array);
  assert.deepEqual(Array.from(out), [1, 2, 3, 4]);
  sb.write(new Uint32Array([10, 20]), { offset: 8 });
  out = await sb.readAs(Uint32Array);
  assert.deepEqual(Array.from(out), [1, 2, 10, 20]);
  const partial = await sb.read({ offset: 8, size: 8 });
  assert.deepEqual(Array.from(new Uint32Array(partial.buffer, partial.byteOffset, 2)), [10, 20]);
  await assert.rejects(() => sb.read({ offset: 0, size: 32 }), e => e.code === 'E_BUFFER_LIMIT');
  await assert.rejects(() => sb.read({ offset: 2, size: 4 }), RangeError);
  assert.throws(() => sb.write(new Uint32Array([1]), { offset: 16 }), e => e.code === 'E_BUFFER_LIMIT');
  assert.throws(() => sb.write(new Uint32Array([1]), { offset: 2 }), RangeError);
  assert.throws(() => sb.write(new Uint8Array([1, 2, 3])), RangeError);
  const ro = backend.createStorageBuffer({ data: new Uint32Array([5]), readOnly: true });
  assert.throws(() => ro.write(new Uint32Array([6])), e => e.code === 'E_BUFFER_STATE');
  assert.deepEqual(Array.from(await ro.readAs(Uint32Array)), [5]);
  ro.dispose(); sb.dispose(); backend.dispose();
});

test('Compute(mock): Buffer Resize は内容を保持して旧バッファを解放する', async () => {
  const { backend } = await mkBackend();
  const sb = backend.createStorageBuffer({ data: new Uint32Array([1, 2, 3, 4]) });
  const oldId = sb.id, oldResource = sb.resource;
  sb.resize(32);
  assert.equal(sb.size, 32); assert.notEqual(sb.id, oldId); assert.equal(oldResource.disposed, true);
  assert.deepEqual(Array.from(await sb.readAs(Uint32Array)), [1, 2, 3, 4, 0, 0, 0, 0]);
  sb.resize(8);
  assert.equal(sb.size, 8);
  assert.deepEqual(Array.from(await sb.readAs(Uint32Array)), [1, 2]);
  assert.throws(() => sb.resize(6), RangeError);
  assert.equal(backend.statistics.resources, 1);
  sb.dispose(); backend.dispose();
});

test('Compute(mock): Buffer Copy と Buffer Disposal', async () => {
  const { backend } = await mkBackend();
  const src = backend.createStorageBuffer({ data: new Uint32Array([7, 8, 9, 10]) });
  const dst = backend.createStorageBuffer({ size: 16 });
  src.copyTo(dst);
  assert.deepEqual(Array.from(await dst.readAs(Uint32Array)), [7, 8, 9, 10]);
  src.copyTo(dst, { size: 4, srcOffset: 4, dstOffset: 8 });
  assert.deepEqual(Array.from(await dst.readAs(Uint32Array)), [7, 8, 8, 10]);
  const ro = backend.createStorageBuffer({ data: new Uint32Array([1]), readOnly: true });
  assert.throws(() => src.copyTo(ro), e => e.code === 'E_BUFFER_STATE');
  assert.equal(src.dispose(), true);
  assert.equal(src.dispose(), false);
  assert.equal(backend.statistics.storageBuffers, 2);
  dst.dispose(); ro.dispose();
  assert.equal(backend.statistics.storageBuffers, 0);
  backend.dispose();
});

test('Compute(mock): Device Lost で dispatch / readback が E_DEVICE_LOST になる', async () => {
  let resolveLost; const lost = new Promise(r => { resolveLost = r; });
  const { backend } = await mkBackend({ lost });
  const storage = backend.createStorageBuffer({ data: new Uint32Array([1, 2]) });
  const pipeline = await backend.createComputePipeline({ code: SQUARE_WGSL });
  const bg = pipeline.createBindGroup([{ binding: 0, resource: storage }]);
  resolveLost({ reason: 'destroyed', message: 'gone' });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(backend.lost, true);
  assert.equal(storage.valid, false);
  assert.equal(pipeline.valid, false);
  assert.throws(() => pipeline.dispatch({ bindGroups: [bg] }), e => e.code === 'E_DEVICE_LOST');
  await assert.rejects(() => storage.read(), e => e.code === 'E_DEVICE_LOST');
  backend.dispose();
});

test('Compute(mock): GPU Device Limit の検証', async () => {
  const { backend } = await mkBackend({ limits: { maxBufferSize: 64 } });
  assert.throws(() => backend.createStorageBuffer({ size: 128 }), e => e.code === 'E_BUFFER_LIMIT');
  const small = backend.createStorageBuffer({ size: 64 });
  const wg = await backend.createComputePipeline({ code: '@compute @workgroup_size(16, 16, 1) fn main() {}' });
  const inv = await backend.createComputePipeline({ code: '@compute @workgroup_size(64, 64, 1) fn main() {}' }).then(() => null, e => e);
  assert.equal(inv.code, 'E_COMPUTE_PIPELINE');
  assert.deepEqual(wg.workgroupSize, [16, 16, 1]);
  const x = await backend.createComputePipeline({ code: '@compute @workgroup_size(512) fn main() {}' }).then(() => null, e => e);
  assert.equal(x.code, 'E_COMPUTE_PIPELINE');
  wg.dispose(); small.dispose(); backend.dispose();
});

test('Compute: WebGL2 は E_BACKEND_UNSUPPORTED（CPU で偽装しない）', () => {
  const stub = { _checkAlive() { }, _computeUnsupported: WebGL2Backend.prototype._computeUnsupported };
  for (const m of ['createComputePipeline', 'createComputeBindGroup', 'dispatchCompute', 'createStorageBuffer', 'readStorageBuffer']) {
    assert.equal(typeof WebGL2Backend.prototype[m], 'function', m);
    assert.throws(() => WebGL2Backend.prototype[m].call(stub), e => e.code === 'E_BACKEND_UNSUPPORTED', m);
    assert.equal(typeof RendererBackend.prototype[m], 'function', m);
    assert.throws(() => RendererBackend.prototype[m].call(stub), e => e.code === 'E_BACKEND_UNSUPPORTED', m);
  }
  const webglCompute = Object.getOwnPropertyDescriptor(WebGL2Backend.prototype, 'computeSupported').get.call(stub);
  const baseCompute = Object.getOwnPropertyDescriptor(RendererBackend.prototype, 'computeSupported').get.call(stub);
  assert.equal(webglCompute, false); assert.equal(baseCompute, false);
});

test('Compute(mock): Resource Cleanup（pipeline / bind group / buffer / registry）', async () => {
  const { backend } = await mkBackend();
  const pipelines = await Promise.all([0, 1].map(i => backend.createComputePipeline({ code: SQUARE_WGSL, entryPoint: 'main' + i })));
  const buffers = [0, 1, 2].map(i => backend.createStorageBuffer({ size: 64 * (i + 1) }));
  const bgs = pipelines.map((p, i) => p.createBindGroup([{ binding: 0, resource: buffers[i] }]));
  assert.equal(backend.statistics.computePipelines, 2);
  assert.equal(backend.statistics.storageBuffers, 3);
  assert.equal(backend.statistics.resources, 3);
  for (const bg of bgs) bg.dispose();
  for (const p of pipelines) p.dispose();
  for (const b of buffers) b.dispose();
  assert.equal(backend.statistics.computePipelines, 0);
  assert.equal(backend.statistics.storageBuffers, 0);
  assert.equal(backend.statistics.resources, 0);
  backend.dispose(); backend.dispose();
  assert.equal(backend.disposed, true);
});
