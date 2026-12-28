/*
 * GPU Skinning（P3-D）。既存 Skeleton / SkeletalAnimator / IK はそのまま使い、
 * 頂点変形だけを WebGPU Compute の実行バックエンドとして追加する。
 *
 *   const bind = skeleton.bindMesh(mesh, { indices, weights });
 *   const skin = await engine.skinning.create({ mesh, skeleton, binding: bind.binding, mode: 'gpu' });
 *   skin.setMode('cpu');   // CPU Skinning へ切替（既存 updateSkins）
 *   skin.setMode('auto');
 *   skin.dispose();
 *
 * CPU 側: Animation → Bone hierarchy → Joint Matrix 計算 → 小さい buffer の upload
 * GPU 側: 頂点ごとの Linear Blend Skinning（position / normal）
 * Renderer: GPU 出力の頂点バッファをそのまま vertex buffer として bind（readback なし）
 *
 * WebGL2 は Compute 非対応なので effectiveMode は常に 'cpu'（GPU で実行したように見せない）。
 */
import { MassiveEngineError, now } from './util.js';
import { skinningShader, SKIN_WORKGROUP_SIZE } from './gpu-skinning-shaders.js';

export const SKINNING_MODES = Object.freeze(['cpu', 'gpu', 'auto']);
export const SKIN_DEFAULT_AUTO_THRESHOLD = 512;
const JOINT_INITIAL_CAPACITY = 16;

const U = () => (typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage : {});
const nextPow2 = n => { let p = 1; while (p < n) p *= 2; return p; };

/* ================================================================ CPU 参照（WGSL と同じ式） */
/**
 * 1 頂点の Linear Blend Skinning。WGSL の main と同じ順序・同じ正規化。
 * joint index が範囲外/負/非整数なら無視し、weight 合計が 0 なら入力を返す。
 */
export function skinVertexCPU(position, normal, joints, weights, jointMatrices, jointCount, out = null) {
  let px = 0, py = 0, pz = 0, wsum = 0;
  let l0x = 0, l0y = 0, l0z = 0, l1x = 0, l1y = 0, l1z = 0, l2x = 0, l2y = 0, l2z = 0;
  for (let k = 0; k < 4; k++) {
    const w = weights[k];
    if (!(w > 0)) continue;
    const j = joints[k];
    if (!Number.isInteger(j) || j < 0 || j >= jointCount) continue;
    const o = j * 16, m = jointMatrices;
    px += w * (m[o] * position[0] + m[o + 4] * position[1] + m[o + 8] * position[2] + m[o + 12]);
    py += w * (m[o + 1] * position[0] + m[o + 5] * position[1] + m[o + 9] * position[2] + m[o + 13]);
    pz += w * (m[o + 2] * position[0] + m[o + 6] * position[1] + m[o + 10] * position[2] + m[o + 14]);
    l0x += w * m[o]; l0y += w * m[o + 1]; l0z += w * m[o + 2];
    l1x += w * m[o + 4]; l1y += w * m[o + 5]; l1z += w * m[o + 6];
    l2x += w * m[o + 8]; l2y += w * m[o + 9]; l2z += w * m[o + 10];
    wsum += w;
  }
  const r = out || { position: [0, 0, 0], normal: [0, 0, 0] };
  if (wsum > 1e-8) {
    r.position[0] = px / wsum; r.position[1] = py / wsum; r.position[2] = pz / wsum;
    const iw = 1 / wsum;
    const a = [l0x * iw, l0y * iw, l0z * iw], b = [l1x * iw, l1y * iw, l1z * iw], c = [l2x * iw, l2y * iw, l2z * iw];
    // 逆転置（= cofactor / det）で法線を変換する。特異行列は従来の線形変換へフォールバック。
    const c0 = [b[1] * c[2] - b[2] * c[1], b[2] * c[0] - b[0] * c[2], b[0] * c[1] - b[1] * c[0]];
    const c1 = [c[1] * a[2] - c[2] * a[1], c[2] * a[0] - c[0] * a[2], c[0] * a[1] - c[1] * a[0]];
    const c2 = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const det = a[0] * c0[0] + a[1] * c0[1] + a[2] * c0[2];
    let nx, ny, nz;
    if (Math.abs(det) > 1e-12) {
      nx = (c0[0] * normal[0] + c1[0] * normal[1] + c2[0] * normal[2]) / det;
      ny = (c0[1] * normal[0] + c1[1] * normal[1] + c2[1] * normal[2]) / det;
      nz = (c0[2] * normal[0] + c1[2] * normal[1] + c2[2] * normal[2]) / det;
    } else { nx = a[0] * normal[0] + b[0] * normal[1] + c[0] * normal[2]; ny = a[1] * normal[0] + b[1] * normal[1] + c[1] * normal[2]; nz = a[2] * normal[0] + b[2] * normal[1] + c[2] * normal[2]; }
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-8) { r.normal[0] = nx / len; r.normal[1] = ny / len; r.normal[2] = nz / len; }
    else { r.normal[0] = normal[0]; r.normal[1] = normal[1]; r.normal[2] = normal[2]; }
  } else {
    r.position[0] = position[0]; r.position[1] = position[1]; r.position[2] = position[2];
    r.normal[0] = normal[0]; r.normal[1] = normal[1]; r.normal[2] = normal[2];
  }
  return r;
}

/* ================================================================ Joint Matrix Buffer */
/** Joint Matrix（mat4 の配列）を保持し、変更された行列範囲だけを再アップロードする。 */
export class JointMatrixBuffer {
  constructor(backend, jointCapacity = JOINT_INITIAL_CAPACITY) {
    this.backend = backend; this.capacity = 0; this.buffer = null;
    this._last = null; this.uploads = 0; this.uploadBytes = 0;
    this._ensure(Math.max(1, jointCapacity));
  }
  _ensure(jointCount) {
    if (this.buffer && jointCount <= this.capacity) return false;
    const cap = nextPow2(Math.max(jointCount, JOINT_INITIAL_CAPACITY));
    if (this.buffer) this.buffer.dispose();
    this.capacity = cap;
    this.buffer = this.backend.createBuffer({ size: cap * 64, usage: ['storage', 'copy-dst'], label: 'joint-matrices' });
    this._last = new Float32Array(cap * 16);
    return true;
  }
  get handle() { return this.buffer.handle; }
  get bytes() { return this.buffer.bytes; }
  /** 変更された行列の [first,last] だけを書く。 */
  upload(matrices, jointCount) {
    if (!Number.isInteger(jointCount) || jointCount < 0) throw new RangeError('JointMatrixBuffer.upload: jointCount が不正です。');
    const resized = this._ensure(jointCount);
    let first = -1, last = -1;
    for (let i = 0; i < jointCount; i++) {
      let diff = false;
      for (let k = 0; k < 16; k++) if (matrices[i * 16 + k] !== this._last[i * 16 + k]) { diff = true; break; }
      if (diff) { if (first < 0) first = i; last = i; }
    }
    if (first < 0) return { uploaded: false, resized, first: -1, last: -1, bytes: 0 };
    const src = matrices.subarray(first * 16, (last + 1) * 16);
    this.backend.device.queue.writeBuffer(this.handle, first * 64, src);
    this._last.set(matrices.subarray(0, jointCount * 16));
    this.uploads++; this.uploadBytes += src.byteLength;
    return { uploaded: true, resized, first, last, bytes: src.byteLength };
  }
  dispose() { if (this.buffer) { this.buffer.dispose(); this.buffer = null; } this._last = null; }
}

/* ================================================================ Skin Attribute Buffers */
export class JointIndexBuffer {
  constructor(backend, indices, label = 'skin-joints') {
    if (!indices) throw new TypeError('JointIndexBuffer: indices が必要です。');
    this.data = Uint32Array.from(indices);
    this.buffer = backend.createBuffer({ data: this.data, usage: ['storage', 'copy-dst'], label });
  }
  get handle() { return this.buffer.handle; }
  get bytes() { return this.buffer.bytes; }
  get count() { return this.data.length / 4; }
  dispose() { return this.buffer.dispose(); }
}
export class SkinWeightBuffer {
  constructor(backend, weights, label = 'skin-weights') {
    if (!weights) throw new TypeError('SkinWeightBuffer: weights が必要です。');
    this.data = Float32Array.from(weights);
    this.buffer = backend.createBuffer({ data: this.data, usage: ['storage', 'copy-dst'], label });
  }
  get handle() { return this.buffer.handle; }
  get bytes() { return this.buffer.bytes; }
  get count() { return this.data.length / 4; }
  dispose() { return this.buffer.dispose(); }
}

/** Base（バインドポーズ）の位置と法線。CPU スキニング結果とは独立。 */
export class SourceVertexBuffer {
  constructor(backend, positions, normals) {
    if (!positions || positions.length % 3) throw new TypeError('SourceVertexBuffer: positions は 3 の倍数長が必要です。');
    if (!normals || normals.length !== positions.length) throw new MassiveEngineError('GPU Skinning には頂点法線が必要です。', 'E_SKINNING');
    this.positions = backend.createBuffer({ data: positions, usage: ['storage', 'copy-dst'], label: 'skin-src-pos' });
    this.normals = backend.createBuffer({ data: normals, usage: ['storage', 'copy-dst'], label: 'skin-src-nrm' });
  }
  get bytes() { return this.positions.bytes + this.normals.bytes; }
  dispose() { this.positions.dispose(); this.normals.dispose(); }
}

/** Compute の出力。Renderer がそのまま vertex buffer として bind する。 */
export class SkinnedVertexBuffer {
  constructor(backend, vertexCount) {
    this.vertexCount = vertexCount;
    this.position = backend.createBuffer({ size: vertexCount * 12, usage: ['vertex', 'storage', 'copy-dst', 'copy-src'], label: 'skin-out-pos' });
    this.normal = backend.createBuffer({ size: vertexCount * 12, usage: ['vertex', 'storage', 'copy-dst', 'copy-src'], label: 'skin-out-nrm' });
  }
  get bytes() { return this.position.bytes + this.normal.bytes; }
  dispose() { this.position.dispose(); this.normal.dispose(); }
}

/** Skinning に必要な GPU バッファ一式。 */
export class GPUSkinningBuffer {
  constructor(backend, { basePositions, baseNormals, jointIndices, jointWeights, vertexCount }) {
    if (!Number.isInteger(vertexCount) || vertexCount < 1) throw new RangeError('GPUSkinningBuffer: vertexCount が不正です。');
    if (jointIndices.length !== vertexCount * 4) throw new RangeError('GPUSkinningBuffer: jointIndices は頂点×4 が必要です。');
    if (jointWeights.length !== vertexCount * 4) throw new RangeError('GPUSkinningBuffer: jointWeights は頂点×4 が必要です。');
    this.backend = backend; this.vertexCount = vertexCount;
    this.source = new SourceVertexBuffer(backend, basePositions, baseNormals);
    this.jointIndices = new JointIndexBuffer(backend, jointIndices);
    this.jointWeights = new SkinWeightBuffer(backend, jointWeights);
    this.skinned = new SkinnedVertexBuffer(backend, vertexCount);
    this.params = backend.createBuffer({ size: 16, usage: ['uniform', 'copy-dst'], label: 'skin-params' });
    this._params = new Uint32Array(4);
  }
  writeParams(jointCount) { this._params[0] = this.vertexCount; this._params[1] = jointCount; this._params[2] = 1; this._params[3] = 0; this.backend.device.queue.writeBuffer(this.params.handle, 0, this._params); return this; }
  get bytes() { return this.source.bytes + this.jointIndices.bytes + this.jointWeights.bytes + this.skinned.bytes + this.params.bytes; }
  dispose() { this.source.dispose(); this.jointIndices.dispose(); this.jointWeights.dispose(); this.skinned.dispose(); this.params.dispose(); }
}

/* ================================================================ Pipeline */
export class GPUSkinningPipeline {
  constructor(backend, system, { workgroupSize = SKIN_WORKGROUP_SIZE } = {}) {
    this.backend = backend; this.system = system; this.workgroupSize = workgroupSize;
    this.pipeline = null; this.bindGroup = null;
  }
  async initialize() {
    this.pipeline = await this.backend.createComputePipeline({
      code: skinningShader(this.workgroupSize), entryPoint: 'main',
      label: 'gpu-skinning', workgroupSize: [this.workgroupSize, 1, 1]
    });
    this.rebuildBindGroup();
    return this;
  }
  rebuildBindGroup() {
    if (!this.pipeline) return;
    if (this.bindGroup) this.bindGroup.dispose();
    const s = this.system, b = s.buffer;
    this.bindGroup = this.pipeline.createBindGroup([
      { binding: 0, resource: s.jointMatrices.buffer },
      { binding: 1, resource: b.jointIndices.buffer },
      { binding: 2, resource: b.jointWeights.buffer },
      { binding: 3, resource: b.source.positions },
      { binding: 4, resource: b.source.normals },
      { binding: 5, resource: b.skinned.position },
      { binding: 6, resource: b.skinned.normal },
      { binding: 7, resource: b.params }
    ]);
  }
  dispose() { if (this.bindGroup) this.bindGroup.dispose(); if (this.pipeline) this.pipeline.dispose(); this.bindGroup = this.pipeline = null; }
}

/** Renderer への頂点バッファ接続。 */
export class SkinningMaterialIntegration {
  constructor(system) { this.system = system; }
  apply(pass, slots) {
    pass.setVertexBuffer(slots.position, this.system.buffer.skinned.position.handle);
    pass.setVertexBuffer(slots.normal, this.system.buffer.skinned.normal.handle);
    return this;
  }
  describe() { return { vertexCount: this.system.vertexCount, jointCount: this.system.jointCount, position: 'skin-out-pos', normal: 'skin-out-nrm' }; }
}

/* ================================================================ System */
export class GPUSkinningSystem {
  constructor(engine, { mesh, skeleton, binding, mode = 'auto', workgroupSize = SKIN_WORKGROUP_SIZE, autoThreshold = SKIN_DEFAULT_AUTO_THRESHOLD, label = '' } = {}) {
    if (!engine || !engine.renderer) throw new TypeError('GPUSkinningSystem: Engine が必要です。');
    if (!mesh || !mesh.geometry) throw new TypeError('GPUSkinningSystem: Mesh が必要です。');
    if (!skeleton || !Array.isArray(skeleton.bones)) throw new TypeError('GPUSkinningSystem: Skeleton が必要です。');
    if (!binding || binding.mesh !== mesh) throw new TypeError('GPUSkinningSystem: skeleton.bindMesh() の binding が必要です（mesh が一致しません）。');
    if (!SKINNING_MODES.includes(mode)) throw new RangeError('GPUSkinningSystem: mode は ' + SKINNING_MODES.join(' | ') + '。');
    this.engine = engine; this.backend = engine.renderer; this.mesh = mesh; this.skeleton = skeleton; this.binding = binding;
    this.mode = mode; this.workgroupSize = workgroupSize; this.autoThreshold = autoThreshold; this.label = label;
    this.vertexCount = binding.geometry.vertexCount; this.jointCount = skeleton.bones.length;
    this.buffer = null; this.jointMatrices = null; this.pipeline = null; this.integration = null;
    this.disposed = false; this.needsDispatch = false; this._gpuReady = false; this._unsubscribe = null;
    this._jointScratch = null; this._querySet = null; this._resolveBuffer = null;
    this.stats = { vertexCount: this.vertexCount, jointCount: this.jointCount, mode, effectiveMode: mode, dispatches: 0, invocations: 0, jointUploads: 0, uploadBytes: 0, jointUpdateMs: 0, boundsRadius: 0, lastError: null };
    this._resolveMode();
  }
  get gpuSupported() { return !!(this.backend && this.backend.computeSupported); }
  get effectiveMode() { return this._effectiveMode; }
  _resolveMode() {
    if (!this.gpuSupported) this._effectiveMode = 'cpu';
    else if (this.mode === 'gpu') this._effectiveMode = 'gpu';
    else if (this.mode === 'auto') this._effectiveMode = this.vertexCount >= this.autoThreshold ? 'gpu' : 'cpu';
    else this._effectiveMode = 'cpu';
    this.stats.effectiveMode = this._effectiveMode;
    return this._effectiveMode;
  }
  async initialize() {
    if (this._effectiveMode === 'gpu') await this._initGpu();
    else this.binding.gpuSkinning = null;
    return this;
  }
  async _initGpu() {
    if (this._gpuReady) { this.binding.gpuSkinning = this; return this; }
    const b = this.binding, backend = this.backend, device = backend.device;
    this.buffer = new GPUSkinningBuffer(backend, {
      basePositions: b.basePositions, baseNormals: b.baseNormals,
      jointIndices: b.indices, jointWeights: b.weights, vertexCount: this.vertexCount
    });
    this.jointMatrices = new JointMatrixBuffer(backend, Math.max(JOINT_INITIAL_CAPACITY, this.jointCount));
    this._jointScratch = new Float32Array(this.skeleton.bones.length * 16);
    this.pipeline = new GPUSkinningPipeline(backend, this, { workgroupSize: this.workgroupSize });
    await this.pipeline.initialize();
    this.integration = new SkinningMaterialIntegration(this);
    this.buffer.writeParams(this.jointCount);
    if (device.features && device.features.has('timestamp-query')) {
      this._querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
      this._resolveBuffer = device.createBuffer({ size: 16, usage: (U().QUERY_RESOLVE || 512) | U().COPY_SRC, label: 'skin-timestamps' });
    }
    backend._registerSkinning(this);
    b.gpuSkinning = this;
    this._gpuReady = true; this.needsDispatch = true;
    return this;
  }
  async setMode(mode) {
    this._assertAlive();
    if (!SKINNING_MODES.includes(mode)) throw new RangeError('GPUSkinningSystem.setMode: ' + mode + ' は未対応です。');
    this.mode = mode; this._resolveMode(); this.stats.mode = mode;
    if (this._effectiveMode === 'gpu') await this._initGpu();
    else { this.binding.gpuSkinning = null; this._clearBounds(); }
    return this;
  }
  _clearBounds() { if (this.mesh) { this.mesh.skinnedBounds = null; this.mesh._skinnedBoundsVersion++; } }
  /** 毎フレーム: Joint Matrix を計算し、変更分だけ upload する。 */
  update() {
    if (this.disposed || !this._gpuReady || this._effectiveMode !== 'gpu') return 0;
    if (this.backend.lost) throw new MassiveEngineError('WebGPU デバイスが失われました。', 'E_DEVICE_LOST');
    const t0 = now();
    try {
      const boneCount = this.skeleton.bones.length;
      if (this._jointScratch.length < boneCount * 16) this._jointScratch = new Float32Array(boneCount * 16);
      const { matrices, jointCount } = this.skeleton.computeJointMatrices(this.binding, this._jointScratch);
      if (jointCount !== this.jointCount) { this.jointCount = jointCount; this.stats.jointCount = jointCount; this.buffer.writeParams(jointCount); }
      const up = this.jointMatrices.upload(matrices, jointCount);
      if (up.resized) this.pipeline.rebuildBindGroup();
      if (up.uploaded) {
        this.needsDispatch = true; this.stats.jointUploads++; this.stats.uploadBytes += up.bytes;
        // 動的 Bounds: readback せず、ボーン単位 AABB の変換で保守的に更新する。
        const bb = this.skeleton.computeSkinnedBounds(this.binding, matrices);
        if (bb) {
          const sb = this.mesh.skinnedBounds || (this.mesh.skinnedBounds = { min: [0, 0, 0], max: [0, 0, 0] });
          sb.min = bb.min; sb.max = bb.max;
          this.mesh._skinnedBoundsVersion++;
          this.stats.boundsRadius = bb.radius;
        }
      }
      this.stats.jointUpdateMs = now() - t0;
      return up.uploaded ? 1 : 0;
    } catch (e) { this.stats.lastError = e && e.message ? e.message : String(e); this.stats.jointUpdateMs = now() - t0; return 0; }
  }
  /** WebGPUBackend.render() から呼ばれる Compute エンコード。 */
  _encodeCompute(encoder, backend) {
    if (this.disposed || !this._gpuReady || this._effectiveMode !== 'gpu' || !this.needsDispatch) return false;
    const timing = backend.skinningTiming && !!this._querySet;
    const pass = encoder.beginComputePass(timing ? { timestampWrites: { querySet: this._querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : {});
    pass.setPipeline(this.pipeline.pipeline.handle);
    pass.setBindGroup(0, this.pipeline.bindGroup.handle);
    const wg = Math.ceil(this.vertexCount / this.workgroupSize);
    pass.dispatchWorkgroups(wg, 1, 1);
    pass.end();
    if (timing) encoder.resolveQuerySet(this._querySet, 0, 2, this._resolveBuffer, 0);
    this.needsDispatch = false;
    this.stats.dispatches++; this.stats.invocations += wg * this.workgroupSize;
    return true;
  }
  /** timestamp（有効時）とカウンタを返す。描画経路では呼ばない。 */
  async readStats() {
    this._assertAlive();
    const out = { vertexCount: this.vertexCount, jointCount: this.jointCount, dispatches: this.stats.dispatches, invocations: this.stats.invocations, jointUploads: this.stats.jointUploads, uploadBytes: this.stats.uploadBytes, jointUpdateMs: this.stats.jointUpdateMs, gpuTimeMs: null };
    if (this._querySet && this.backend.skinningTiming) {
      const device = this.backend.device;
      const staging = device.createBuffer({ size: 16, usage: U().MAP_READ | U().COPY_DST, label: 'skin-timestamp-read' });
      try {
        const encoder = device.createCommandEncoder({ label: 'skin-timestamp' });
        encoder.copyBufferToBuffer(this._resolveBuffer, 0, staging, 0, 16);
        device.queue.submit([encoder.finish()]);
        try { await staging.mapAsync(typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1); }
        catch (e) { if (e && e.name === 'AbortError') return out; throw e; } // デバイスロスト中は静かに中断
        const t = new BigUint64Array(staging.getMappedRange());
        if (t[1] > t[0]) out.gpuTimeMs = Number(t[1] - t[0]) / 1e6;
        staging.unmap();
      } finally { try { staging.destroy(); } catch (_) { /* noop */ } }
    }
    return out;
  }
  /** デバッグ/検証用: GPU が書いた position / normal を読み戻す。 */
  async readSkinnedData() {
    this._assertAlive();
    if (!this._gpuReady) throw new MassiveEngineError('GPU Skinning が初期化されていません。', 'E_SKINNING');
    const device = this.backend.device, bytes = this.vertexCount * 12;
    const read = async resource => {
      const staging = device.createBuffer({ size: bytes, usage: U().MAP_READ | U().COPY_DST, label: 'skin-readback' });
      try {
        const encoder = device.createCommandEncoder({ label: 'skin-readback' });
        encoder.copyBufferToBuffer(resource.handle, 0, staging, 0, bytes);
        device.queue.submit([encoder.finish()]);
        await staging.mapAsync(typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1);
        const out = new Float32Array(new Uint8Array(staging.getMappedRange()).slice().buffer);
        staging.unmap();
        return out;
      } finally { try { staging.destroy(); } catch (_) { /* noop */ } }
    };
    return { positions: await read(this.buffer.skinned.position), normals: await read(this.buffer.skinned.normal) };
  }
  get bufferBytes() { return (this.buffer ? this.buffer.bytes : 0) + (this.jointMatrices ? this.jointMatrices.bytes : 0) + (this._resolveBuffer ? this._resolveBuffer.size : 0); }
  get statsSnapshot() { return Object.assign({}, this.stats, { bufferBytes: this.bufferBytes, gpuReady: this._gpuReady }); }
  _assertAlive() { if (this.disposed) throw new MassiveEngineError('GPUSkinningSystem は破棄済みです。', 'E_DISPOSED'); }
  dispose() {
    if (this.disposed) return false;
    this.disposed = true;
    if (this.binding && this.binding.gpuSkinning === this) this.binding.gpuSkinning = null;
    this._clearBounds();
    if (this._unsubscribe) { this._unsubscribe(); this._unsubscribe = null; }
    if (this.backend && typeof this.backend._unregisterSkinning === 'function') this.backend._unregisterSkinning(this);
    if (this.pipeline) this.pipeline.dispose();
    if (this.buffer) this.buffer.dispose();
    if (this.jointMatrices) this.jointMatrices.dispose();
    if (this._querySet) this._querySet.destroy();
    if (this._resolveBuffer) this._resolveBuffer.destroy();
    this.pipeline = this.buffer = this.jointMatrices = this.integration = null;
    this._querySet = this._resolveBuffer = null;
    return true;
  }
}

/* ================================================================ Manager（engine.skinning） */
export class SkinningManager {
  constructor(engine) {
    this.engine = engine; this.systems = new Set(); this.disposed = false;
    this.defaultMode = 'auto'; this.autoGpuThreshold = SKIN_DEFAULT_AUTO_THRESHOLD;
  }
  get supported() { const r = this.engine && this.engine.renderer; return !!(r && r.computeSupported); }
  get count() { return this.systems.size; }
  setAutoGpuThreshold(vertices) { if (!Number.isInteger(vertices) || vertices < 0) throw new RangeError('setAutoGpuThreshold: 0 以上の整数が必要です。'); this.autoGpuThreshold = vertices; return this; }
  async create(config = {}) {
    if (this.disposed) throw new MassiveEngineError('SkinningManager は破棄済みです。', 'E_DISPOSED');
    const engine = this.engine, backend = engine && engine.renderer;
    if (!backend) throw new MassiveEngineError('レンダラがありません。', 'E_BACKEND_NOT_READY');
    if (typeof engine.isBackendReady === 'boolean' && !engine.isBackendReady) throw new MassiveEngineError('バックエンドの初期化が完了していません。await engine.initializeAsync() を先に呼んでください。', 'E_BACKEND_NOT_READY');
    const sys = new GPUSkinningSystem(engine, Object.assign({ mode: this.defaultMode, autoThreshold: this.autoGpuThreshold }, config));
    await sys.initialize();
    this.systems.add(sys);
    if (typeof engine.addSystem === 'function') sys._unsubscribe = engine.addSystem(sys);
    return sys;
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
