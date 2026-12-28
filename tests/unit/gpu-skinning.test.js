/*
 * GPU Skinning の単体テスト（P3-D）。
 * 偽 GPUDevice による CPU 側ロジック・Joint Matrix・バッファ管理の検証であり、
 * 実 GPU の頂点変形ではない。実 GPU は tests/browser/run-skinning.mjs で検証する。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebGPUBackend } from '../../src/render/backends/webgpu.js';
import { Mesh } from '../../src/node.js';
import { Geometry } from '../../src/geometry.js';
import { Material } from '../../src/material.js';
import { Bone, Skeleton } from '../../src/skeleton.js';
import {
  GPUSkinningSystem, GPUSkinningBuffer, JointMatrixBuffer, SkinWeightBuffer, JointIndexBuffer,
  SkinningManager, skinVertexCPU, SKINNING_MODES, SKIN_DEFAULT_AUTO_THRESHOLD
} from '../../src/gpu-skinning.js';

globalThis.GPUBufferUsage = { MAP_READ: 1, COPY_DST: 2, UNIFORM: 4, VERTEX: 8, INDEX: 16, STORAGE: 32, COPY_SRC: 64, INDIRECT: 128, QUERY_RESOLVE: 512 };
globalThis.GPUTextureUsage = { TEXTURE_BINDING: 1, RENDER_ATTACHMENT: 2, COPY_DST: 4, COPY_SRC: 8, STORAGE_BINDING: 16 };
globalThis.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
globalThis.GPUMapMode = { READ: 1, WRITE: 2 };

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
    createTexture(desc) { const t = { desc, destroyed: false, createView: () => ({ texture: t }), destroy() { t.destroyed = true; } }; return t; },
    createSampler: d => ({ sampler: d }),
    createShaderModule: ({ code, label }) => ({ code, label, getCompilationInfo: async () => ({ messages: compilationMessages }) }),
    createBindGroupLayout: d => ({ bgl: d }),
    createPipelineLayout: d => ({ layout: d }),
    createBindGroup: d => ({ bindGroup: d }),
    createRenderPipeline: d => ({ pipeline: d, getBindGroupLayout: () => ({ renderLayout: true }) }),
    createComputePipeline: d => ({ pipeline: d, getBindGroupLayout: group => ({ group, layout: d.layout }) }),
    async createComputePipelineAsync(d) { return { pipeline: d, getBindGroupLayout: group => ({ group, layout: d.layout }) }; },
    createCommandEncoder() {
      const pass = { setPipeline(p) { this.pipeline = p; }, setBindGroup(i, bg) { this.bg = [i, bg]; }, dispatchWorkgroups(x, y, z) { records.push({ kind: 'compute', workgroups: [x, y, z] }); }, end() { } };
      return {
        beginComputePass: () => pass,
        beginRenderPass: () => ({ setPipeline() { }, setBindGroup() { }, setVertexBuffer() { }, setIndexBuffer() { }, draw() { }, drawIndexed() { }, end() { } }),
        copyBufferToBuffer(src, srcOffset, dst, dstOffset, size) { dst._data.set(src._data.subarray(srcOffset, srcOffset + size), dstOffset); },
        copyTextureToBuffer() { }, resolveQuerySet() { }, finish: () => ({ finished: true })
      };
    },
    queue: { writeBuffer(buffer, offset, src) { buffer._data.set(new Uint8Array(src.buffer, src.byteOffset, src.byteLength), offset); records.push({ kind: 'write', bytes: src.byteLength, offset }); }, writeTexture() { }, copyExternalImageToTexture() { }, submit() { } },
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
function mkEngine(backend) {
  const systems = [];
  const engine = { renderer: backend, isBackendReady: true, _systems: systems, addSystem(sys) { systems.push(sys); return () => { const i = systems.indexOf(sys); if (i >= 0) systems.splice(i, 1); }; } };
  engine.skinning = new SkinningManager(engine);
  return engine;
}
/** 4 頂点（2 三角形）の板 + 2 ボーン。 */
function mkSkinnedMesh({ boneX = 0 } = {}) {
  const root = new Bone('root');
  const child = new Bone('child'); child.setPosition(1, 0, 0); root.add(child);
  if (boneX) root.setPosition(boneX, 0, 0);
  const skeleton = new Skeleton(root);
  const geo = new Geometry({
    positions: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2, 0, 2, 3]
  });
  const mesh = new Mesh(geo, new Material());
  const indices = [0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0];
  const weights = [1, 0, 0, 0, 1, 0, 0, 0, 0.5, 0.5, 0, 0, 1, 0, 0, 0];
  const bind = skeleton.bindMesh(mesh, { indices, weights });
  return { root, child, skeleton, mesh, bind, indices, weights };
}

test('Skinning: skinVertexCPU の基本・正規化・0 weight・不正 index・非一様スケール', () => {
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  let r = skinVertexCPU([1, 2, 3], [0, 0, 1], [0, 0, 0, 0], [1, 0, 0, 0], I, 1);
  assert.deepEqual(r.position, [1, 2, 3]); assert.deepEqual(r.normal, [0, 0, 1]);
  const T = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1];
  r = skinVertexCPU([1, 2, 3], [0, 0, 1], [0, 0, 0, 0], [1, 0, 0, 0], T, 1);
  assert.deepEqual(r.position, [6, 8, 10]);
  // 重み [2,2] は [0.5,0.5] と同じ（正規化）
  const A = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1], B = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 0, 0, 1];
  const J = new Float32Array(32); J.set(A, 0); J.set(B, 16);
  const r1 = skinVertexCPU([0, 0, 0], [0, 0, 1], [0, 1, 0, 0], [2, 2, 0, 0], J, 2);
  const r2 = skinVertexCPU([0, 0, 0], [0, 0, 1], [0, 1, 0, 0], [0.5, 0.5, 0, 0], J, 2);
  assert.deepEqual(r1.position, r2.position); assert.deepEqual(r1.position, [2, 0, 0]);
  // 0 weight / 範囲外 index は入力を返す
  r = skinVertexCPU([4, 5, 6], [0, 1, 0], [9, 9, 9, 9], [0, 0, 0, 0], J, 2);
  assert.deepEqual(r.position, [4, 5, 6]);
  r = skinVertexCPU([4, 5, 6], [0, 1, 0], [5, 6, 7, 8], [1, 1, 1, 1], J, 2);
  assert.deepEqual(r.position, [4, 5, 6]);
  // 非一様スケール: 逆転置により (1,1,0) 法線は (0.5,1,0) を正規化した向きになる
  const S = [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  r = skinVertexCPU([0, 0, 0], [1, 1, 0], [0, 0, 0, 0], [1, 0, 0, 0], S, 1);
  const l = Math.hypot(0.5, 1); assert.ok(Math.abs(r.normal[0] - 0.5 / l) < 1e-6 && Math.abs(r.normal[1] - 1 / l) < 1e-6, 'normal: ' + r.normal);
  // 特異行列は安全にフォールバックする（NaN を出さない）
  const singular = [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  r = skinVertexCPU([1, 2, 3], [1, 0, 0], [0, 0, 0, 0], [1, 0, 0, 0], singular, 1);
  assert.ok(r.normal.every(Number.isFinite), 'singular normal: ' + r.normal);
});

test('Skinning: Joint Matrix（inverse bind・ボーン移動・メッシュ移動）', () => {
  const { root, skeleton, mesh, bind } = mkSkinnedMesh();
  mesh.updateWorldMatrix();
  let { matrices, jointCount } = skeleton.computeJointMatrices(bind.binding);
  assert.equal(jointCount, 2);
  // bind 直後は全ボーンで identity
  for (let i = 0; i < jointCount; i++) for (let k = 0; k < 16; k++) assert.ok(Math.abs(matrices[i * 16 + k] - (k % 5 === 0 ? 1 : 0)) < 1e-6, `bind[${i}][${k}]=${matrices[i * 16 + k]}`);
  root.setPosition(2, 0, 0);
  ({ matrices } = skeleton.computeJointMatrices(bind.binding));
  assert.ok(Math.abs(matrices[12] - 2) < 1e-6, 'root x: ' + matrices[12]);
  assert.ok(Math.abs(matrices[16 + 12] - 2) < 1e-6, 'child も親の移動を受ける: ' + matrices[16 + 12]);
  // メッシュも同じだけ動けば変形しない
  mesh.setPosition(2, 0, 0);
  ({ matrices } = skeleton.computeJointMatrices(bind.binding));
  assert.ok(Math.abs(matrices[12]) < 1e-6 && Math.abs(matrices[13]) < 1e-6, 'メッシュとボーンが同じ移動なら identity: ' + matrices[12]);
});

test('Skinning(mock): GPU システムの生成・Joint Matrix upload・バッファ再利用', async () => {
  const { backend, records } = await mkBackend();
  const engine = mkEngine(backend), { skeleton, mesh, bind } = mkSkinnedMesh();
  const sys = await engine.skinning.create({ mesh, skeleton, binding: bind.binding, mode: 'gpu' });
  assert.ok(sys instanceof GPUSkinningSystem);
  assert.ok(sys.buffer instanceof GPUSkinningBuffer);
  assert.equal(sys.effectiveMode, 'gpu'); assert.equal(sys.gpuSupported, true);
  assert.equal(backend.skinningSystemCount, 1);
  assert.equal(bind.binding.gpuSkinning, sys);
  assert.equal(sys.buffer.vertexCount, 4);
  assert.equal(sys.buffer.jointIndices.bytes, 4 * 4 * 4);
  assert.equal(sys.buffer.jointWeights.bytes, 4 * 4 * 4);
  assert.equal(sys.buffer.skinned.bytes, 4 * 12 * 2);
  sys.update();
  assert.equal(sys.stats.jointUploads, 1);
  const writes = records.filter(r => r.kind === 'write').length;
  sys.update();
  assert.equal(sys.stats.jointUploads, 1, '変化なしなら再 upload しない');
  assert.equal(records.filter(r => r.kind === 'write').length, writes);
  skeleton.root.setPosition(1, 0, 0);
  sys.update();
  assert.equal(sys.stats.jointUploads, 2, '変化したら upload');
  // Compute encode は 1 回だけ（needsDispatch）
  const device = backend.device;
  let enc = device.createCommandEncoder();
  assert.equal(sys._encodeCompute(enc, backend), true);
  assert.equal(sys._encodeCompute(enc, backend), false);
  assert.equal(sys.stats.dispatches, 1);
  sys.dispose();
  assert.equal(bind.binding.gpuSkinning, null);
  assert.equal(backend.skinningSystemCount, 0);
  assert.equal(backend.statistics.resources, 0);
  backend.dispose();
});

test('Skinning(mock): CPU / GPU / Auto の切替と WebGL2 フォールバック', async () => {
  const { backend } = await mkBackend();
  const engine = mkEngine(backend), { skeleton, mesh, bind } = mkSkinnedMesh();
  const sys = await engine.skinning.create({ mesh, skeleton, binding: bind.binding, mode: 'cpu' });
  assert.equal(sys.effectiveMode, 'cpu');
  assert.equal(sys.buffer, null);
  await sys.setMode('gpu');
  assert.equal(sys.effectiveMode, 'gpu'); assert.ok(sys.buffer);
  await sys.setMode('cpu');
  assert.equal(sys.effectiveMode, 'cpu');
  assert.equal(bind.binding.gpuSkinning, null);
  // auto: しきい値未満は cpu
  const sys2 = await engine.skinning.create({ mesh, skeleton, binding: bind.binding, mode: 'auto', autoThreshold: 10000 });
  assert.equal(sys2.effectiveMode, 'cpu');
  assert.ok(SKIN_DEFAULT_AUTO_THRESHOLD > 0);
  await assert.rejects(() => sys.setMode('nope'), RangeError);
  // WebGL2 相当
  const glEngine = { renderer: { computeSupported: false }, isBackendReady: true };
  const glManager = new SkinningManager(glEngine);
  const glSys = await glManager.create({ mesh, skeleton, binding: bind.binding, mode: 'gpu' });
  assert.equal(glSys.effectiveMode, 'cpu', 'WebGL2 は CPU に落ちる');
  assert.equal(glSys.gpuSupported, false);
  glManager.dispose();
  sys.dispose(); sys2.dispose(); engine.skinning.dispose(); backend.dispose();
});

test('Skinning(mock): 複数 Skeleton・Joint 数上限・Buffer 拡張', async () => {
  const { backend } = await mkBackend();
  const engine = mkEngine(backend);
  const a = mkSkinnedMesh(), b = mkSkinnedMesh();
  const sa = await engine.skinning.create({ mesh: a.mesh, skeleton: a.skeleton, binding: a.bind.binding, mode: 'gpu' });
  const sb = await engine.skinning.create({ mesh: b.mesh, skeleton: b.skeleton, binding: b.bind.binding, mode: 'gpu' });
  assert.notEqual(sa.jointMatrices.handle, sb.jointMatrices.handle, 'Skeleton ごとに独立した Joint buffer');
  sa.update(); sb.update();
  assert.equal(sa.stats.jointUploads, 1); assert.equal(sb.stats.jointUploads, 1);
  const jm = new JointMatrixBuffer(backend, 2);
  const cap0 = jm.capacity;
  const m = new Float32Array(64 * 16).fill(1);
  const up = jm.upload(m, 64);
  assert.equal(up.uploaded, true); assert.equal(up.resized, true); assert.ok(jm.capacity >= 64 && jm.capacity > cap0);
  jm.dispose();
  sa.dispose(); sb.dispose(); engine.skinning.dispose(); backend.dispose();
});

test('Skinning(mock): 出力バッファの読み戻し経路（モックは WGSL を実行しない）', async () => {
  const { backend } = await mkBackend();
  const engine = mkEngine(backend), { skeleton, mesh, bind } = mkSkinnedMesh();
  const sys = await engine.skinning.create({ mesh, skeleton, binding: bind.binding, mode: 'gpu' });
  backend.device.queue.writeBuffer(sys.buffer.skinned.position.handle, 0, new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]));
  const d = await sys.readSkinnedData();
  assert.deepEqual(Array.from(d.positions.slice(0, 4)), [1, 2, 3, 4]);
  assert.equal(d.normals.length, 12);
  const st = await sys.readStats();
  assert.equal(st.vertexCount, 4); assert.equal(st.jointCount, 2); assert.equal(st.gpuTimeMs, null);
  sys.dispose(); engine.skinning.dispose(); backend.dispose();
});

test('Skinning: glTF の JOINTS_0 / WEIGHTS_0 / skin 階層を取り込める', async () => {
  const { parseGLTF } = await import('../../src/formats/gltf.js');
  const { gltfSkinToSkeleton } = await import('../../src/formats/gltf.js');
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, skin: 0 }, { name: 'hip', children: [2], translation: [0, 1, 0] }, { name: 'knee', translation: [0, 1, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 } }] }],
    skins: [{ joints: [1, 2] }],
    animations: [{ name: 'wave', samplers: [{ input: 3, output: 4, interpolation: 'LINEAR' }], channels: [{ sampler: 0, target: { node: 2, path: 'rotation' } }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5121, count: 3, type: 'VEC4' },
      { bufferView: 2, componentType: 5126, count: 3, type: 'VEC4' },
      { bufferView: 3, componentType: 5126, count: 2, type: 'SCALAR' },
      { bufferView: 4, componentType: 5126, count: 2, type: 'VEC4' }
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 12 }, { buffer: 0, byteOffset: 48, byteLength: 48 }, { buffer: 0, byteOffset: 96, byteLength: 8 }, { buffer: 0, byteOffset: 104, byteLength: 32 }],
    buffers: [{ byteLength: 136 }]
  };
  const bin = new Uint8Array(136), dv = new DataView(bin.buffer);
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((v, i) => dv.setFloat32(i * 4, v, true));
  [0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0].forEach((v, i) => dv.setUint8(36 + i, v));
  [1, 0, 0, 0, 0.5, 0.5, 0, 0, 0, 1, 0, 0].forEach((v, i) => dv.setFloat32(48 + i * 4, v, true));
  [0, 1].forEach((v, i) => dv.setFloat32(96 + i * 4, v, true));
  [0, 0, 0, 1, 0, 0, Math.SQRT1_2, Math.SQRT1_2].forEach((v, i) => dv.setFloat32(104 + i * 4, v, true));
  const doc = parseGLTF(json, bin);
  const prim = doc.meshes[0].primitives[0];
  assert.deepEqual(Array.from(prim.joints), [0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
  assert.deepEqual(Array.from(prim.weights), [1, 0, 0, 0, 0.5, 0.5, 0, 0, 0, 1, 0, 0]);
  assert.equal(doc.meshes[0].skin, 0);
  assert.equal(doc.skinDefinitions.length, 1);
  assert.deepEqual(doc.skinDefinitions[0].joints, [1, 2]);
  const { skeleton } = gltfSkinToSkeleton(json, 0);
  assert.equal(skeleton.bones.length, 2);
  assert.equal(skeleton.getBone('hip').children[0], skeleton.getBone('knee'));
  assert.equal(skeleton.getBone('knee').position[1], 1);
  // glTF animation channel → clip
  assert.equal(doc.animationClips.length, 1);
  const clip = doc.animationClips[0];
  assert.equal(clip.name, 'wave'); assert.equal(clip.duration, 1);
  assert.equal(clip.tracks.length, 1);
  assert.equal(clip.tracks[0].bone, 'knee');
  assert.deepEqual(clip.tracks[0].rotation.map(k => k.time), [0, 1]);
  for (const [i, v] of [0, 0, Math.SQRT1_2, Math.SQRT1_2].entries()) assert.ok(Math.abs(clip.tracks[0].rotation[1].value[i] - v) < 1e-6, 'rotation[' + i + ']=' + clip.tracks[0].rotation[1].value[i]);
  // SkeletalAnimator にそのまま渡せる
  const anim = new (await import('../../src/skeleton.js')).SkeletalAnimator(skeleton);
  anim.addClip(clip.name, clip); anim.play('wave'); anim.update(0.5);
  assert.ok(Math.abs(skeleton.getBone('knee').quaternion[3] - 0.9238795) < 1e-3, '補間結果: ' + skeleton.getBone('knee').quaternion);
});

test('Skinning: 動的 Bounds（readback なし・保守的・Mesh のワールド境界に反映）', () => {
  const { skeleton, root, mesh, bind, indices, weights } = mkSkinnedMesh();
  const { matrices, jointCount } = skeleton.computeJointMatrices(bind.binding);
  const bb = skeleton.computeSkinnedBounds(bind.binding, matrices);
  assert.ok(bb && bb.radius > 0 && bb.min.every(Number.isFinite));
  const base = bind.binding.basePositions, bn = bind.binding.baseNormals, out = { position: [0, 0, 0], normal: [0, 0, 0] };
  for (let v = 0; v < base.length / 3; v++) {
    const o = v * 3;
    skinVertexCPU([base[o], base[o + 1], base[o + 2]], [bn[o], bn[o + 1], bn[o + 2]], indices.slice(v * 4, v * 4 + 4), weights.slice(v * 4, v * 4 + 4), matrices, jointCount, out);
    for (let k = 0; k < 3; k++) assert.ok(out.position[k] >= bb.min[k] - 1e-5 && out.position[k] <= bb.max[k] + 1e-5, 'bounds が頂点を含まない: ' + out.position + ' in ' + JSON.stringify(bb));
  }
  root.setRotationEuler(0, 0, 1.2);
  const bb2 = skeleton.computeSkinnedBounds(bind.binding);
  assert.notDeepEqual([bb.min, bb.max], [bb2.min, bb2.max], 'ポーズ変更で bounds が更新されない');
  // Mesh.updateWorldBounds は skinnedBounds を優先する
  mesh.skinnedBounds = { min: bb2.min, max: bb2.max }; mesh._skinnedBoundsVersion++;
  mesh.updateWorldBounds();
  assert.ok(mesh.wmax[0] >= mesh.wmin[0] && mesh.wmax[1] >= mesh.wmin[1]);
});
