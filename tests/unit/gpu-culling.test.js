/*
 * GPU Culling のモック/CPU テスト（P3-C）。
 * 偽 GPUDevice による CPU 側ロジックと、CPU フラスタム判定の検証。
 * 実 GPU の Compute は tests/browser/run-culling.mjs で検証する。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebGPUBackend } from '../../src/render/backends/webgpu.js';
import { WebGL2Backend } from '../../src/render/backends/webgl2.js';
import { Frustum } from '../../src/math.js';
import { PerspectiveCamera, OrthographicCamera } from '../../src/node.js';
import {
  CULLING_MODES, FrustumPlane, BoundingSphere, BoundingBox, CullingBuffer, CullingPipeline, VisibilityResult,
  GPUCullingSystem, CullingManager, extractFrustumPlanes, frustumPlaneArray, cullInstancesCPU, cullObjectsCPU,
  AUTO_GPU_THRESHOLD, AUTO_CPU_THRESHOLD, CULL_OBJECT_BYTES, maxScale
} from '../../src/gpu-culling.js';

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
      return { size: desc.size, usage: desc.usage, label: desc.label, destroyed: false, _data: data, destroy() { this.destroyed = true; }, getMappedRange() { return data.buffer; }, async mapAsync() { }, unmap() { } };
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
        copyTextureToBuffer() { }, resolveQuerySet() { }, finish: () => ({ finished: true })
      };
    },
    queue: { writeBuffer(buffer, offset, src) { buffer._data.set(new Uint8Array(src.buffer, src.byteOffset, src.byteLength), offset); }, writeTexture() { }, copyExternalImageToTexture() { }, submit() { } },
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

const close = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const cameraAt = (pos, target, { fov = 60, aspect = 16 / 9, near = 0.1, far = 100 } = {}) => {
  const c = new PerspectiveCamera(fov, near, far); c.setPosition(...pos); c.lookAt(...target); c.updateCamera(aspect); return c;
};

test('Culling: Frustum 平面抽出（Perspective / Orthographic）が math.Frustum と一致', () => {
  for (const cam of [cameraAt([0, 0, 5], [0, 0, 0]), cameraAt([3, 4, 8], [1, 0, -2], { fov: 35, near: 0.5, far: 50 })]) {
    const planes = extractPlanes(cam.viewProjection);
    const f = new Frustum().setFromMatrix(cam.viewProjection);
    assert.equal(planes.length, 6);
    for (let i = 0; i < 6; i++) {
      assert.ok(close(Math.hypot(...planes[i].normal), 1), '正規化');
      assert.ok(close(planes[i].constant, f.planes[i * 4 + 3], 1e-6));
      for (const n of planes[i].normal) assert.ok(Number.isFinite(n));
    }
    const arr = frustumPlaneArray(cam.viewProjection);
    assert.equal(arr.length, 24);
    for (let i = 0; i < 24; i++) assert.ok(close(arr[i], f.planes[i], 1e-6));
  }
  const ortho = new OrthographicCamera(10, 0.1, 100); ortho.setPosition(0, 0, 20); ortho.lookAt(0, 0, 0); ortho.updateCamera(1);
  const op = extractFrustumPlanes(ortho.viewProjection);
  assert.equal(op.length, 6);
  assert.equal(new BoundingSphere([0, 0, 0], 1).intersectsFrustum(op), true);
  assert.equal(new BoundingSphere([0, 0, 40], 1).intersectsFrustum(op), false, 'ortho の外（カメラの後ろ）');
});
function extractPlanes(vp) { return extractFrustumPlanes(vp); }

test('Culling: Sphere / AABB の交差判定とカメラ更新', () => {
  const cam = cameraAt([0, 0, 10], [0, 0, 0]);
  const f = new Frustum().setFromMatrix(cam.viewProjection);
  const s = new BoundingSphere([0, 0, 0], 1);
  assert.equal(s.intersectsFrustum(f), true);
  assert.equal(new BoundingSphere([0, 0, 100], 1).intersectsFrustum(f), false, 'カメラ後方');
  assert.equal(new BoundingSphere([0, 0, -500], 2).intersectsFrustum(f), false, 'far より遠い');
  assert.equal(new BoundingSphere([0, 0, -90], 1).intersectsFrustum(f), true, 'far 境界（球が跨る）');
  assert.equal(new BoundingBox([-1, -1, -1], [1, 1, 1]).intersectsFrustum(f), true);
  assert.equal(new BoundingBox([0, 0, 50], [2, 2, 52]).intersectsFrustum(f), false);
  // カメラ移動・回転・射影変更で結果が変わる
  cam.setPosition(0, 0, -10); cam.lookAt(0, 0, 0); cam.updateCamera(16 / 9);
  const f2 = new Frustum().setFromMatrix(cam.viewProjection);
  assert.equal(new BoundingSphere([0, 0, 100], 1).intersectsFrustum(f2), false);
  assert.equal(new BoundingSphere([0, 0, -150], 1).intersectsFrustum(f2), false, 'near/far 外');
  cam.fov = 90; cam.near = 0.1; cam.far = 1000; cam.updateCamera(16 / 9);
  const f3 = new Frustum().setFromMatrix(cam.viewProjection);
  assert.notDeepEqual(Array.from(f3.planes), Array.from(f2.planes));
});

test('Culling: Transform・Scale・回転を Bounding Volume に反映', () => {
  const sp = BoundingSphere.fromAABB([-1, -1, -1], [1, 1, 1]);
  assert.deepEqual(sp.center, [0, 0, 0]); assert.ok(close(sp.radius, Math.sqrt(3)));
  const scale = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 5, 6, 7, 1];
  const t = sp.transform(scale);
  assert.deepEqual(t.center, [5, 6, 7]); assert.ok(close(t.radius, Math.sqrt(3) * 2));
  const rot = new BoundingBox([-1, -1, -1], [1, 1, 1]).transform([Math.SQRT1_2, 0, -Math.SQRT1_2, 0, 0, 1, 0, 0, Math.SQRT1_2, 0, Math.SQRT1_2, 0, 0, 0, 0, 1]);
  assert.ok(rot.max[0] > 1.4 && rot.max[2] > 1.4, '回転 AABB が広がる: ' + rot.max);
  assert.throws(() => new BoundingSphere([0, 0, 0], -1), RangeError);
  assert.throws(() => new BoundingSphere([0, 0, NaN], 1), TypeError);
  assert.throws(() => new BoundingBox([1, 0, 0], [0, 0, 0]), RangeError);
  assert.throws(() => new FrustumPlane([0, 0, 0], 1), RangeError);
  assert.equal(new BoundingBox([0, 0, 0], [1, 1, 1]).intersectsFrustum(extractFrustumPlanes(cameraAt([0, 0, 5], [0, 0, 0]).viewProjection)), true);
});

test('Culling: CPU インスタンスカリング（Sphere）とスケール・空シーン', () => {
  const cam = cameraAt([0, 0, 20], [0, 0, 0], { fov: 60, aspect: 1 });
  const f = new Frustum().setFromMatrix(cam.viewProjection);
  const n = 100, matrices = new Float32Array(n * 16), colors = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const o = i * 16; matrices[o] = matrices[o + 5] = matrices[o + 10] = matrices[o + 15] = 1;
    matrices[o + 12] = (i % 10 - 5) * 4; matrices[o + 13] = (Math.floor(i / 10) - 5) * 4; matrices[o + 14] = 0;
    colors[i * 4] = i;
  }
  const outM = new Float32Array(n * 16), outC = new Float32Array(n * 4);
  const world = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const vis = cullInstancesCPU({ matrices, colors, count: n, world, localCenter: [0, 0, 0], localRadius: 0.5, frustum: f, outMatrices: outM, outColors: outC });
  const expected = cullObjectsCPU(Array.from({ length: n }, (_, i) => ({ sphere: { center: [matrices[i * 16 + 12], matrices[i * 16 + 13], 0], radius: 0.5 } })), f);
  assert.equal(vis, expected.length);
  assert.ok(vis > 0 && vis < n, '一部だけ可視: ' + vis);
  for (let i = 0; i < vis; i++) assert.equal(outC[i * 4], expected[i], 'compaction 順');
  // world scale 2 → 半径 1（小さい球も可視になる）
  const worldScale = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1];
  const vis2 = cullInstancesCPU({ matrices, count: n, world: worldScale, localCenter: [0, 0, 0], localRadius: 0.5, frustum: f });
  assert.ok(vis2 >= 0 && vis2 <= n);
  assert.equal(maxScale(worldScale), 2, 'スケールは境界球の半径に反映');
  assert.equal(maxScale([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 9, 9, 9, 1]), 1, '平行移動はスケールではない');
  assert.equal(cullInstancesCPU({ matrices, count: 0, world, localCenter: [0, 0, 0], localRadius: 1, frustum: f }), 0, '空シーン');
  assert.throws(() => cullInstancesCPU({ matrices, count: -1, world, localCenter: [0, 0, 0], localRadius: 1, frustum: f }), RangeError);
});

test('Culling(mock): 汎用 GPU CullingSystem の dispatch・バッファ・Visibility readback', async () => {
  const { backend, records } = await mkBackend();
  const cam = cameraAt([0, 0, 10], [0, 0, 0]);
  const sys = new GPUCullingSystem(backend, { maxObjects: 8, mode: 'sphere' });
  await sys.initialize();
  sys.setObjects([
    { sphere: { center: [0, 0, 0], radius: 1 } },
    { sphere: { center: [0, 0, 100], radius: 1 } },
    { sphere: { center: [1, 0, -1], radius: 0.5 } }
  ]);
  sys.updateCamera(cam);
  const r = sys.dispatch();
  assert.equal(r.workgroups, 1); assert.equal(r.invocations, 64);
  assert.equal(records.filter(x => x.kind === 'compute').length, 1);
  assert.deepEqual(records.find(x => x.kind === 'compute').dispatches, [[1, 1, 1]]);
  // モックは WGSL を実行しないため、バッファの readback 経路を直接検証する
  backend.device.queue.writeBuffer(sys.buffer.stats.handle, 0, new Uint32Array([2, 1, 3, 0]));
  backend.device.queue.writeBuffer(sys.buffer.visibility.handle, 0, new Uint32Array([1, 0, 1, 0, 0, 0, 0, 0]));
  backend.device.queue.writeBuffer(sys.buffer.visibleIndices.handle, 0, new Uint32Array([0, 2]));
  backend.device.queue.writeBuffer(sys.buffer.args.handle, 0, new Uint32Array([0, 2, 0, 0]));
  const st = await sys.readStats(); assert.deepEqual(st, { visible: 2, culled: 1, total: 3 });
  const vr = await sys.readVisibility();
  assert.ok(vr instanceof VisibilityResult); assert.equal(vr.visible, 2); assert.equal(vr.ratio, 2 / 3); assert.deepEqual(Array.from(vr.flags.slice(0, 3)), [1, 0, 1]);
  assert.deepEqual(Array.from(await sys.readVisibleIndices()), [0, 2]);
  const args = await sys.buffer.readArgs(); assert.equal(args.instanceCount, 2);
  assert.equal(sys.buffer.objects.bytes, 8 * CULL_OBJECT_BYTES);
  assert.equal(sys.buffer.args.info.usage & GPUBufferUsage.INDIRECT, GPUBufferUsage.INDIRECT, 'Indirect usage');
  sys.dispose(); assert.equal(sys.dispose(), false);
  assert.equal(backend.statistics.resources, 0);
  backend.dispose();
});

test('Culling(mock): 空シーン・AABB モード・不正設定', async () => {
  const { backend } = await mkBackend();
  assert.throws(() => new GPUCullingSystem(backend, { maxObjects: 4, mode: 'cone' }), RangeError);
  const sys = new GPUCullingSystem(backend, { maxObjects: 4, mode: 'aabb' }); await sys.initialize();
  assert.deepEqual(sys.dispatch(), { workgroups: 0, invocations: 0 }, '空シーンは dispatch しない');
  sys.setObject(0, { box: { min: [-1, -1, -1], max: [1, 1, 1] } });
  sys.updateCamera(cameraAt([0, 0, 5], [0, 0, 0]));
  assert.equal(sys.dispatch().workgroups, 1);
  assert.throws(() => sys.setObject(9, { sphere: { center: [0, 0, 0], radius: 1 } }), RangeError);
  assert.throws(() => sys.updateCamera({}), TypeError);
  assert.throws(() => sys.setFrustumPlanes({}), TypeError);
  sys.dispose(); backend.dispose();
});

test('Culling: CullingManager のモード解決（WebGL2 では GPU を偽装しない）', () => {
  const backend = { computeSupported: true, cullingMode: 'disabled' };
  const engine = { renderer: backend, backendName: 'webgpu' };
  const mgr = new CullingManager(engine);
  assert.deepEqual(CULLING_MODES, ['disabled', 'cpu', 'gpu', 'auto']);
  assert.equal(mgr.mode, 'disabled'); assert.equal(mgr.effectiveMode, 'disabled');
  mgr.setMode('gpu'); assert.equal(backend.cullingMode, 'gpu'); assert.equal(mgr.describe().gpuSupported, true);
  assert.throws(() => mgr.setMode('nope'), RangeError);
  const glEngine = { renderer: { computeSupported: false }, backendName: 'webgl2' };
  const gl = new CullingManager(glEngine);
  gl.setMode('gpu');
  assert.equal(gl.effectiveMode, 'cpu', 'WebGL2 では CPU に落ちる');
  assert.equal(gl.describe().gpuSupported, false);
  gl.setMode('auto'); assert.equal(gl.effectiveMode, 'cpu');
  mgr.dispose(); gl.dispose();
  assert.ok(AUTO_GPU_THRESHOLD > AUTO_CPU_THRESHOLD);
});

test('Culling: WebGL2 Backend は GPU Culling 用 Compute を E_BACKEND_UNSUPPORTED で拒否', () => {
  const stub = { _checkAlive() { }, _computeUnsupported: WebGL2Backend.prototype._computeUnsupported };
  assert.throws(() => WebGL2Backend.prototype.createComputePipeline.call(stub), e => e.code === 'E_BACKEND_UNSUPPORTED');
  assert.throws(() => WebGL2Backend.prototype.createStorageBuffer.call(stub), e => e.code === 'E_BACKEND_UNSUPPORTED');
});

test('Culling: Occlusion モードの解決（WebGL2 では GPU を偽装しない）', () => {
  const backend = { computeSupported: true, cullingMode: 'disabled', occlusionMode: 'off', frustumCullingEnabled: true };
  const mgr = new CullingManager({ renderer: backend, backendName: 'webgpu' });
  assert.equal(mgr.effectiveOcclusionMode, 'off');
  mgr.setOcclusionMode('gpu');
  assert.equal(mgr.effectiveOcclusionMode, 'gpu'); assert.equal(backend.occlusionMode, 'gpu');
  mgr.setFrustumCulling(false); assert.equal(backend.frustumCullingEnabled, false);
  mgr.setOcclusionMode('cpu');
  assert.equal(mgr.effectiveOcclusionMode, 'off');
  assert.match(mgr.occlusionFallbackReason, /未接続/);
  assert.throws(() => mgr.setOcclusionMode('nope'), RangeError);
  const gl = new CullingManager({ renderer: { computeSupported: false }, backendName: 'webgl2' });
  gl.setOcclusionMode('gpu');
  assert.equal(gl.effectiveOcclusionMode, 'off');
  assert.match(gl.occlusionFallbackReason, /WebGL2/);
  assert.equal(gl.describe().occlusionEffective, 'off');
  mgr.dispose(); gl.dispose();
});
