/*
 * GPU Culling（P3-C）。P3-A Compute Core の上に、Frustum / BoundingVolume /
 * Visibility buffer / Indirect args を実装する。
 *
 *   engine.culling.setMode('gpu');                 // InstancedMesh の描画へ反映（WebGPU）
 *   const sys = await engine.culling.create({ maxObjects: 4096, mode: 'sphere' });
 *   sys.setObjects([{ sphere: { center: [0,0,0], radius: 1 } }, ...]);
 *   sys.updateCamera(engine.camera);
 *   sys.dispatch();
 *   const st = await sys.readStats();
 *
 * - Frustum 平面は既存 math.js の Frustum（GL 規約の射影行列）と同じ式を使う。
 * - WebGPU は Compute で可視判定し、InstancedMesh では可視インスタンスの compaction と
 *   Indirect Draw まで行う。WebGL2 は Compute 非対応なので GPU Culling を偽装せず CPU へ落とす。
 */
import { MassiveEngineError } from './util.js';
import { Frustum } from './math.js';
import { cullingShader, CULL_WORKGROUP_SIZE } from './gpu-culling-shaders.js';
import { OCCLUSION_MODES } from './hzb.js';

export const CULLING_MODES = Object.freeze(['disabled', 'cpu', 'gpu', 'auto']);
export const CULL_OBJECT_BYTES = 64;
export const CULL_DEFAULT_WORKGROUP = CULL_WORKGROUP_SIZE;
/** auto の既定しきい値。実測（GPU_CULLING_BENCHMARKS.md）に基づき調整する。 */
export const AUTO_GPU_THRESHOLD = 4096;
export const AUTO_CPU_THRESHOLD = 128;

const U = () => (typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage : {});
const finite3 = v => Array.isArray(v) || ArrayBuffer.isView(v) ? v.length === 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]) : false;

/* ================================================================ Frustum / Bounding Volume */
export class FrustumPlane {
  constructor(normal = [0, 0, 1], constant = 0) {
    if (!finite3(normal)) throw new TypeError('FrustumPlane: normal は [x,y,z] が必要です。');
    const len = Math.hypot(normal[0], normal[1], normal[2]);
    if (!(len > 0)) throw new RangeError('FrustumPlane: normal が 0 ベクトルです。');
    if (!Number.isFinite(constant)) throw new TypeError('FrustumPlane: constant は有限数が必要です。');
    this.normal = [normal[0] / len, normal[1] / len, normal[2] / len];
    this.constant = constant / len;
  }
  static fromArray(a, offset = 0) { return new FrustumPlane([a[offset], a[offset + 1], a[offset + 2]], a[offset + 3]); }
  distanceToPoint(x, y, z) { return this.normal[0] * x + this.normal[1] * y + this.normal[2] * z + this.constant; }
  intersectsSphere(center, radius) { return this.distanceToPoint(center[0], center[1], center[2]) >= -radius; }
  intersectsAABB(min, max) {
    const n = this.normal;
    const x = n[0] >= 0 ? max[0] : min[0], y = n[1] >= 0 ? max[1] : min[1], z = n[2] >= 0 ? max[2] : min[2];
    return n[0] * x + n[1] * y + n[2] * z + this.constant >= 0;
  }
  toArray(out = [0, 0, 0, 0]) { out[0] = this.normal[0]; out[1] = this.normal[1]; out[2] = this.normal[2]; out[3] = this.constant; return out; }
}

/** view-projection から 6 平面（left,right,bottom,top,near,far）を取り出す。 */
export function extractFrustumPlanes(viewProjection) {
  const f = new Frustum().setFromMatrix(viewProjection), p = f.planes;
  return Array.from({ length: 6 }, (_, i) => FrustumPlane.fromArray(p, i * 4));
}
/** GPU uniform 用の Float32Array(24)。 */
export function frustumPlaneArray(viewProjection, out = new Float32Array(24)) {
  const f = new Frustum().setFromMatrix(viewProjection), p = f.planes;
  for (let i = 0; i < 24; i++) out[i] = p[i];
  return out;
}
export function planesFromArray(a) { const out = []; for (let i = 0; i < 6; i++) out.push(FrustumPlane.fromArray(a, i * 4)); return out; }

/** 列優先 mat4 で点を変換する。 */
export function transformPoint(m, p, out = [0, 0, 0]) {
  out[0] = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
  out[1] = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
  out[2] = m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14];
  return out;
}
/** 3x3 部分の最大スケール（列ベクトルの長さの最大）。回転・非一様スケールに対応。 */
export function maxScale(m) {
  const a = Math.hypot(m[0], m[1], m[2]), b = Math.hypot(m[4], m[5], m[6]), c = Math.hypot(m[8], m[9], m[10]);
  return Math.max(a, b, c);
}
/** 列優先 mat4 の積 out = a * b。 */
export function multiply4(out, a, b) {
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return out;
}

export class BoundingSphere {
  constructor(center = [0, 0, 0], radius = 0) { this.center = [0, 0, 0]; this.radius = 0; this.set(center, radius); }
  set(center, radius) {
    if (!finite3(center)) throw new TypeError('BoundingSphere: center は [x,y,z] が必要です。');
    if (!Number.isFinite(radius) || radius < 0) throw new RangeError('BoundingSphere: radius は 0 以上の有限数が必要です。');
    this.center = [center[0], center[1], center[2]]; this.radius = radius; return this;
  }
  static fromAABB(min, max) {
    if (!finite3(min) || !finite3(max)) throw new TypeError('BoundingSphere.fromAABB: min/max は [x,y,z] が必要です。');
    for (let i = 0; i < 3; i++) if (min[i] > max[i]) throw new RangeError('BoundingSphere.fromAABB: min > max。');
    const c = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
    return new BoundingSphere(c, Math.hypot(max[0] - c[0], max[1] - c[1], max[2] - c[2]));
  }
  transform(matrix) {
    const c = transformPoint(matrix, this.center);
    return new BoundingSphere(c, this.radius * maxScale(matrix));
  }
  intersectsFrustum(frustum) {
    if (frustum instanceof Frustum) return frustum.intersectsSphere(this.center[0], this.center[1], this.center[2], this.radius);
    for (const pl of frustum) if (!pl.intersectsSphere(this.center, this.radius)) return false;
    return true;
  }
  toArray(out = [0, 0, 0, 0]) { out[0] = this.center[0]; out[1] = this.center[1]; out[2] = this.center[2]; out[3] = this.radius; return out; }
}

export class BoundingBox {
  constructor(min = [0, 0, 0], max = [0, 0, 0]) { this.min = [0, 0, 0]; this.max = [0, 0, 0]; this.set(min, max); }
  set(min, max) {
    if (!finite3(min) || !finite3(max)) throw new TypeError('BoundingBox: min/max は [x,y,z] が必要です。');
    for (let i = 0; i < 3; i++) if (min[i] > max[i]) throw new RangeError('BoundingBox: min[' + i + '] > max[' + i + ']。');
    this.min = [min[0], min[1], min[2]]; this.max = [max[0], max[1], max[2]]; return this;
  }
  get center() { return [(this.min[0] + this.max[0]) / 2, (this.min[1] + this.max[1]) / 2, (this.min[2] + this.max[2]) / 2]; }
  get size() { return [this.max[0] - this.min[0], this.max[1] - this.min[1], this.max[2] - this.min[2]]; }
  static fromSphere(center, radius) { return new BoundingBox([center[0] - radius, center[1] - radius, center[2] - radius], [center[0] + radius, center[1] + radius, center[2] + radius]); }
  /** 8 隅を変換した保守的なワールド AABB。回転しても取りこぼさない。 */
  transform(matrix) {
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity], p = [0, 0, 0];
    for (let i = 0; i < 8; i++) {
      p[0] = i & 1 ? this.max[0] : this.min[0]; p[1] = i & 2 ? this.max[1] : this.min[1]; p[2] = i & 4 ? this.max[2] : this.min[2];
      const q = transformPoint(matrix, p);
      for (let k = 0; k < 3; k++) { if (q[k] < mn[k]) mn[k] = q[k]; if (q[k] > mx[k]) mx[k] = q[k]; }
    }
    return new BoundingBox(mn, mx);
  }
  intersectsFrustum(frustum) {
    if (frustum instanceof Frustum) return frustum.intersectsAABB(this.min, this.max);
    for (const pl of frustum) if (!pl.intersectsAABB(this.min, this.max)) return false;
    return true;
  }
}

/* ================================================================ CPU 参照カリング */
/**
 * InstancedMesh の CPU フラスタムカリング（GPU との比較基準）。
 * 各インスタンスのワールド境界球を計算し、可視なら out に詰める。
 */
export function cullInstancesCPU({ matrices, colors = null, count, world, localCenter, localRadius, frustum, outMatrices = null, outColors = null }) {
  if (!matrices || !world) throw new TypeError('cullInstancesCPU: matrices と world が必要です。');
  if (!Number.isInteger(count) || count < 0) throw new RangeError('cullInstancesCPU: count は 0 以上の整数です。');
  const f = frustum instanceof Frustum ? frustum : null;
  const planes = f ? null : (frustum || []);
  const lc = localCenter || ZERO3;
  const prod = new Float64Array(16);
  let visible = 0;
  for (let i = 0; i < count; i++) {
    const o = i * 16;
    // prod = world * instance（列優先 4x4、割り当てなし）
    for (let col = 0; col < 4; col++) {
      const b = o + col * 4;
      for (let row = 0; row < 4; row++) {
        prod[col * 4 + row] = world[row] * matrices[b] + world[4 + row] * matrices[b + 1] + world[8 + row] * matrices[b + 2] + world[12 + row] * matrices[b + 3];
      }
    }
    const cx = prod[0] * lc[0] + prod[4] * lc[1] + prod[8] * lc[2] + prod[12];
    const cy = prod[1] * lc[0] + prod[5] * lc[1] + prod[9] * lc[2] + prod[13];
    const cz = prod[2] * lc[0] + prod[6] * lc[1] + prod[10] * lc[2] + prod[14];
    const a = Math.hypot(prod[0], prod[1], prod[2]), b = Math.hypot(prod[4], prod[5], prod[6]), c = Math.hypot(prod[8], prod[9], prod[10]);
    const radius = localRadius * Math.max(a, b, c);
    let vis;
    if (f) vis = f.intersectsSphere(cx, cy, cz, radius);
    else {
      vis = true;
      for (const pl of planes) if (!pl.intersectsSphere([cx, cy, cz], radius)) { vis = false; break; }
    }
    if (vis) {
      if (outMatrices) { const d = visible * 16; for (let k = 0; k < 16; k++) outMatrices[d + k] = matrices[o + k]; }
      if (outColors && colors) { const d = visible * 4; for (let k = 0; k < 4; k++) outColors[d + k] = colors[i * 4 + k]; }
      visible++;
    }
  }
  return visible;
}
const ZERO3 = Object.freeze([0, 0, 0]);

/** 汎用オブジェクト列の CPU カリング（テスト・比較用）。 */
export function cullObjectsCPU(objects, frustum, mode = 'sphere') {
  const out = [];
  for (let i = 0; i < objects.length; i++) {
    const o = objects[i];
    let vis;
    if (mode === 'aabb') { const b = o.box || (o.aabbMin ? { min: o.aabbMin, max: o.aabbMax } : null); vis = b ? (frustum instanceof Frustum ? frustum.intersectsAABB(b.min, b.max) : new BoundingBox(b.min, b.max).intersectsFrustum(frustum)) : false; }
    else { const s = o.sphere || (o.center ? { center: o.center, radius: o.radius } : null); vis = s ? (frustum instanceof Frustum ? frustum.intersectsSphere(s.center[0], s.center[1], s.center[2], s.radius) : new BoundingSphere(s.center, s.radius).intersectsFrustum(frustum)) : false; }
    if (vis) out.push(i);
  }
  return out;
}

/* ================================================================ GPU リソース */
/** 汎用 Culling の GPU バッファ群。すべて既存 ResourceRegistry 経由で解放される。 */
export class CullingBuffer {
  constructor(backend, capacity, { label = 'culling' } = {}) {
    if (!backend || !backend.device) throw new TypeError('CullingBuffer: WebGPU バックエンドが必要です。');
    if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError('CullingBuffer: capacity は 1 以上の整数です。');
    this.backend = backend; this.capacity = capacity; this.label = label;
    this.objects = backend.createBuffer({ size: capacity * CULL_OBJECT_BYTES, usage: ['storage', 'copy-dst', 'copy-src'], label: label + ':objects' });
    this.visibility = backend.createBuffer({ size: capacity * 4, usage: ['storage', 'copy-dst', 'copy-src'], label: label + ':visibility' });
    this.visibleIndices = backend.createBuffer({ size: capacity * 4, usage: ['storage', 'copy-dst', 'copy-src'], label: label + ':visible' });
    this.stats = backend.createBuffer({ size: 16, usage: ['storage', 'copy-dst', 'copy-src'], label: label + ':stats' });
    this.args = backend.createBuffer({ size: 16, usage: ['storage', 'copy-dst', 'copy-src', 'indirect'], label: label + ':args' });
    this._staging = null;
  }
  get bytes() { return this.objects.bytes + this.visibility.bytes + this.visibleIndices.bytes + this.stats.bytes + this.args.bytes; }
  uploadObjects(data, offset = 0) {
    if (!data || data.byteLength === undefined) throw new TypeError('CullingBuffer.uploadObjects: TypedArray が必要です。');
    if (offset + data.byteLength > this.objects.bytes) throw new MassiveEngineError('CullingBuffer: objects の範囲超過。', 'E_BUFFER_LIMIT');
    this.backend.device.queue.writeBuffer(this.objects.handle, offset, data);
    return this;
  }
  _read(resource, size, offset = 0) {
    const device = this.backend.device, UU = U();
    const staging = device.createBuffer({ size: Math.max(4, size), usage: (UU.MAP_READ || 1) | (UU.COPY_DST || 2), label: this.label + ':readback' });
    const encoder = device.createCommandEncoder({ label: this.label + ':readback' });
    encoder.copyBufferToBuffer(resource.handle, offset, staging, 0, size);
    device.queue.submit([encoder.finish()]);
    return (async () => {
      try {
        try { await staging.mapAsync(typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1); }
        catch (e) { if (e && e.name === 'AbortError') throw new MassiveEngineError('読み戻し中に GPU デバイスが失われました。', 'E_DEVICE_LOST'); throw e; }
        const out = new Uint8Array(staging.getMappedRange()).slice();
        staging.unmap();
        return out;
      } finally { try { staging.destroy(); } catch (_) { /* noop */ } }
    })();
  }
  async readStats() { const u = new Uint32Array((await this._read(this.stats, 16)).buffer); return { visible: u[0], culled: u[1], total: u[2] }; }
  async readVisibility() { return new Uint32Array((await this._read(this.visibility, this.capacity * 4)).buffer); }
  async readVisibleIndices() {
    const st = await this.readStats();
    if (!st.visible) return new Uint32Array(0);
    const bytes = await this._read(this.visibleIndices, st.visible * 4);
    return new Uint32Array(bytes.buffer, 0, st.visible);
  }
  async readArgs() { const u = new Uint32Array((await this._read(this.args, 16)).buffer); return { vertexCount: u[0], instanceCount: u[1], firstVertex: u[2], firstInstance: u[3] }; }
  dispose() {
    for (const r of [this.objects, this.visibility, this.visibleIndices, this.stats, this.args]) r.dispose();
    this.objects = this.visibility = this.visibleIndices = this.stats = this.args = null;
    return true;
  }
}

/** 汎用 Culling の Compute パイプライン（sphere / AABB）。 */
export class CullingPipeline {
  constructor(backend, buffer, { workgroupSize = CULL_DEFAULT_WORKGROUP, label = 'culling' } = {}) {
    this.backend = backend; this.buffer = buffer; this.workgroupSize = workgroupSize; this.label = label;
    this.pipeline = null; this.bindGroup = null; this.params = new Float32Array(32);
    this.paramsBuffer = null;
  }
  async initialize() {
    const b = this.backend;
    this.paramsBuffer = b.createBuffer({ size: 128, usage: ['uniform', 'copy-dst'], label: this.label + ':params' });
    this.pipeline = await b.createComputePipeline({ code: cullingShader(this.workgroupSize), entryPoint: 'main', label: this.label + ':cull', workgroupSize: [this.workgroupSize, 1, 1] });
    this.bindGroup = this.pipeline.createBindGroup([
      { binding: 0, resource: this.paramsBuffer },
      { binding: 1, resource: this.buffer.objects },
      { binding: 2, resource: this.buffer.visibility },
      { binding: 3, resource: this.buffer.visibleIndices },
      { binding: 4, resource: this.buffer.stats },
      { binding: 5, resource: this.buffer.args }
    ]);
    return this;
  }
  writeParams(planes, count, mode) {
    const p = this.params; p.fill(0);
    for (let i = 0; i < 24; i++) p[i] = planes[i];
    const u = new Uint32Array(p.buffer, p.byteOffset, 32);
    u[24] = count; u[25] = mode === 'aabb' ? 1 : 0;
    this.backend.device.queue.writeBuffer(this.paramsBuffer.handle, 0, p);
    return this;
  }
  dispatch(encoder, count) {
    const pass = encoder.beginComputePass({ label: this.label });
    pass.setPipeline(this.pipeline.handle);
    pass.setBindGroup(0, this.bindGroup.handle);
    pass.dispatchWorkgroups(Math.ceil(count / this.workgroupSize), 1, 1);
    pass.end();
    return Math.ceil(count / this.workgroupSize);
  }
  dispose() { if (this.bindGroup) this.bindGroup.dispose(); if (this.pipeline) this.pipeline.dispose(); if (this.paramsBuffer) this.paramsBuffer.dispose(); this.bindGroup = this.pipeline = this.paramsBuffer = null; }
}

/** 可視性のスナップショット。 */
export class VisibilityResult {
  constructor({ visible = 0, culled = 0, total = 0, indices = [], flags = null, gpuTimeMs = null } = {}) {
    this.visible = visible; this.culled = culled; this.total = total; this.indices = indices; this.flags = flags; this.gpuTimeMs = gpuTimeMs;
  }
  get ratio() { return this.total > 0 ? this.visible / this.total : 0; }
  toJSON() { return { visible: this.visible, culled: this.culled, total: this.total, ratio: this.ratio, gpuTimeMs: this.gpuTimeMs, indices: Array.from(this.indices) }; }
}

/** 任意の Bounding Volume 群を GPU でカリングする汎用システム。 */
export class GPUCullingSystem {
  constructor(backend, { maxObjects = 1024, mode = 'sphere', workgroupSize = CULL_DEFAULT_WORKGROUP, label = 'culling-system' } = {}) {
    if (mode !== 'sphere' && mode !== 'aabb') throw new RangeError("GPUCullingSystem: mode は 'sphere' | 'aabb'。");
    this.backend = backend; this.maxObjects = maxObjects; this.mode = mode; this.label = label; this.workgroupSize = workgroupSize;
    this.count = 0; this.buffer = null; this.pipeline = null; this.planes = new Float32Array(24);
    this.dispatches = 0; this.invocations = 0; this.disposed = false;
    this._staging = new Float32Array(maxObjects * 16);
    this._lastStats = null;
  }
  async initialize() {
    this.buffer = new CullingBuffer(this.backend, this.maxObjects, { label: this.label });
    this.pipeline = new CullingPipeline(this.backend, this.buffer, { workgroupSize: this.workgroupSize, label: this.label });
    await this.pipeline.initialize();
    return this;
  }
  _checkIndex(i) { if (!Number.isInteger(i) || i < 0 || i >= this.maxObjects) throw new RangeError('GPUCullingSystem: object index が範囲外です: ' + i); }
  /** sphere: {center, radius} / box: {min, max} / id: 任意のペイロード番号 */
  setObject(i, { sphere = null, box = null, id = i } = {}) {
    if (this.disposed) throw new MassiveEngineError('GPUCullingSystem は破棄済みです。', 'E_DISPOSED');
    this._checkIndex(i);
    const o = i * 16, s = this._staging;
    s.fill(0, o, o + 16);
    if (sphere) { const sp = sphere instanceof BoundingSphere ? sphere : new BoundingSphere(sphere.center, sphere.radius); s[o] = sp.center[0]; s[o + 1] = sp.center[1]; s[o + 2] = sp.center[2]; s[o + 3] = sp.radius; }
    if (box) { const b = box instanceof BoundingBox ? box : new BoundingBox(box.min, box.max); s[o + 4] = b.min[0]; s[o + 5] = b.min[1]; s[o + 6] = b.min[2]; s[o + 7] = 0; s[o + 8] = b.max[0]; s[o + 9] = b.max[1]; s[o + 10] = b.max[2]; s[o + 11] = 0; }
    s[o + 12] = id;
    this.count = Math.max(this.count, i + 1);
    this.buffer.uploadObjects(s.subarray(o, o + 16), o * 4);
    return this;
  }
  setObjects(list) { for (let i = 0; i < list.length; i++) this.setObject(i, list[i]); this.count = list.length; return this; }
  updateCamera(camera) {
    if (!camera || !camera.viewProjection) throw new TypeError('GPUCullingSystem.updateCamera: Camera が必要です。');
    return this.setFrustumPlanes(frustumPlaneArray(camera.viewProjection));
  }
  setFrustumPlanes(source) {
    if (source instanceof Frustum) { for (let i = 0; i < 24; i++) this.planes[i] = source.planes[i]; }
    else if (source && source.length === 24) { for (let i = 0; i < 24; i++) this.planes[i] = source[i]; }
    else if (Array.isArray(source)) { for (let i = 0; i < 6; i++) source[i].toArray(this.planes.subarray ? this.planes.subarray(i * 4, i * 4 + 4) : this.planes); }
    else throw new TypeError('GPUCullingSystem.setFrustumPlanes: Frustum / Float32Array(24) / FrustumPlane[] が必要です。');
    return this;
  }
  dispatch() {
    if (this.disposed) throw new MassiveEngineError('GPUCullingSystem は破棄済みです。', 'E_DISPOSED');
    if (!this.count) return { workgroups: 0, invocations: 0 };
    if (this.backend.lost) throw new MassiveEngineError('WebGPU デバイスが失われました。', 'E_DEVICE_LOST');
    this.pipeline.writeParams(this.planes, this.count, this.mode);
    this.backend.device.queue.writeBuffer(this.buffer.stats.handle, 0, new Uint32Array([0, 0, this.count, 0]));
    this.backend.device.queue.writeBuffer(this.buffer.args.handle, 0, new Uint32Array([0, 0, 0, 0]));
    const encoder = this.backend.device.createCommandEncoder({ label: this.label + ':dispatch' });
    const workgroups = this.pipeline.dispatch(encoder, this.count);
    this.backend.device.queue.submit([encoder.finish()]);
    this.dispatches++; this.invocations += workgroups * this.workgroupSize;
    return { workgroups, invocations: workgroups * this.workgroupSize };
  }
  async readStats() { this._lastStats = await this.buffer.readStats(); return this._lastStats; }
  async readVisibility() { return new VisibilityResult({ ...(await this.readStats()), flags: await this.buffer.readVisibility() }); }
  async readVisibleIndices() { return this.buffer.readVisibleIndices(); }
  get stats() { return { dispatches: this.dispatches, invocations: this.invocations, objects: this.count, mode: this.mode, last: this._lastStats }; }
  dispose() { if (this.disposed) return false; this.disposed = true; if (this.pipeline) this.pipeline.dispose(); if (this.buffer) this.buffer.dispose(); return true; }
}

/* ================================================================ Manager（engine.culling） */
export class CullingManager {
  constructor(engine) {
    this.engine = engine; this.systems = new Set(); this.disposed = false;
    this._mode = 'disabled'; this._occlusionMode = 'off'; this.frustumCullingEnabled = true;
    this.last = null; this._occlusionFallbackReason = null;
    this._hzbBuilds = 0;
    this._apply();
  }
  get gpuSupported() { const r = this.engine && this.engine.renderer; return !!(r && r.computeSupported); }
  get mode() { return this._mode; }
  get occlusionMode() { return this._occlusionMode; }
  /** 実際に描画で使われる Occlusion 方式。WebGL2 / CPU 要求では 'off'（偽装しない）。 */
  get effectiveOcclusionMode() {
    if (!this.gpuSupported) return 'off';
    return this._occlusionMode === 'gpu' || this._occlusionMode === 'auto' ? 'gpu' : 'off';
  }
  get occlusionFallbackReason() { return this._occlusionFallbackReason; }
  setOcclusionMode(mode) {
    if (!OCCLUSION_MODES.includes(mode)) throw new RangeError('CullingManager.setOcclusionMode: ' + mode + ' は未対応です（' + OCCLUSION_MODES.join(', ') + '）。');
    this._occlusionMode = mode;
    this._occlusionFallbackReason = null;
    if (mode === 'cpu') this._occlusionFallbackReason = 'CPU HZB（HierarchicalZBuffer）は利用できますが、Renderer の深度 readback が未実装のため描画には未接続です。';
    else if ((mode === 'gpu' || mode === 'auto') && !this.gpuSupported) this._occlusionFallbackReason = 'WebGL2 は GPU Compute 非対応のため Occlusion は無効です（CPU Frustum Culling のみ）。';
    this._apply(); this._prepare(); return this;
  }
  setFrustumCulling(enabled) { this.frustumCullingEnabled = !!enabled; this._apply(); return this; }
  /** 実際に使われるモード（WebGL2 で gpu を要求した場合は cpu へ落ちる）。 */
  get effectiveMode() {
    if (!this.gpuSupported) return this._mode === 'gpu' || this._mode === 'auto' ? 'cpu' : this._mode;
    return this._mode;
  }
  setMode(mode) {
    if (!CULLING_MODES.includes(mode)) throw new RangeError('CullingManager.setMode: ' + mode + ' は未対応です（' + CULLING_MODES.join(', ') + '）。');
    this._mode = mode; this._apply(); this._prepare(); return this;
  }
  _apply() {
    const r = this.engine && this.engine.renderer;
    if (!r) return;
    if ('cullingMode' in r) r.cullingMode = this.effectiveMode;
    if ('occlusionMode' in r) r.occlusionMode = this.effectiveOcclusionMode;
    if ('frustumCullingEnabled' in r) r.frustumCullingEnabled = this.frustumCullingEnabled;
  }
  _prepare() {
    const r = this.engine && this.engine.renderer;
    this._prepareError = null;
    if (!r || !r.computeSupported) { this._preparePromise = Promise.resolve(null); return; }
    const jobs = [];
    if (this.effectiveMode !== 'disabled' && typeof r.prepareInstancedCulling === 'function') jobs.push(r.prepareInstancedCulling());
    if (this.effectiveOcclusionMode === 'gpu' && typeof r.prepareHZB === 'function') jobs.push(r.prepareHZB());
    this._preparePromise = (jobs.length ? Promise.all(jobs) : Promise.resolve(null)).catch(e => { this._prepareError = e; return null; });
  }
  /** GPU Culling のパイプライン準備完了を待つ（モード設定後に使う）。 */
  async ready() { await (this._preparePromise || Promise.resolve()); if (this._prepareError) throw this._prepareError; return this; }
  async create(config = {}) {
    if (this.disposed) throw new MassiveEngineError('CullingManager は破棄済みです。', 'E_DISPOSED');
    const r = this.engine && this.engine.renderer;
    if (!r) throw new MassiveEngineError('レンダラがありません。', 'E_BACKEND_NOT_READY');
    if (!r.computeSupported) throw new MassiveEngineError('GPU Culling は WebGPU Compute が必要です。WebGL2 では利用できません（CPU Culling を使用してください）。', 'E_BACKEND_UNSUPPORTED');
    const sys = new GPUCullingSystem(r, config);
    await sys.initialize();
    this.systems.add(sys);
    return sys;
  }
  describe() {
    return {
      requested: this._mode, effective: this.effectiveMode, gpuSupported: this.gpuSupported, backend: this.engine && this.engine.backendName,
      occlusionRequested: this._occlusionMode, occlusionEffective: this.effectiveOcclusionMode,
      occlusionFallbackReason: this._occlusionFallbackReason, frustumCulling: this.frustumCullingEnabled
    };
  }
  dispose() { if (this.disposed) return false; this.disposed = true; for (const s of Array.from(this.systems)) s.dispose(); this.systems.clear(); return true; }
}
