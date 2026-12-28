/*
 * Meshlet / Cluster Culling（P4-B）。
 *
 * 既存 Geometry から Meshlet を生成し、Cluster 階層・境界・Normal Cone・LOD を持つ。
 * CPU カリングは GPU Compute と同じ規則で実装し、テスト・比較・WebGL2 フォールバックの参照になる。
 *
 *   const hierarchy = MeshletBuilder.build(geometry, { maxVertices: 64, maxTriangles: 124 });
 *   const selector = new MeshletLODSelector({ distances: [0, 50] });
 *   const result = cullMeshletsCPU(hierarchy, { frustum, cameraPosition, selectedLod: selector.select(distance) });
 *   result.visibleMeshlets; // Uint32Array
 *
 * GPU 側（WebGPU）は MeshletCullingPipeline が Compute で同じ判定を行い、
 * MeshletVisibilityBuffer に可視 Meshlet を compaction する。Renderer はその結果を
 * Vertex Shader の間接描画に使う（P4-C の GPU Driven Rendering は先取りしない）。
 */
import { MassiveEngineError, now } from './util.js';
import { Frustum } from './math.js';

export const MESHLET_MODES = Object.freeze(['cpu', 'gpu', 'auto']);
export const MESHLET_DESCRIPTOR_BYTES = 96;
export const MESHLET_CLUSTER_BYTES = 64;
export const MESHLET_DEFAULT_MAX_VERTICES = 64;
export const MESHLET_DEFAULT_MAX_TRIANGLES = 124;
export const MESHLET_DEFAULT_CLUSTER_SIZE = 32;
export const MESHLET_AUTO_GPU_THRESHOLD = 128;
export const MESHLET_WORKGROUP_SIZE = 64;

/* ================================================================ データ構造 */
export class Meshlet {
  constructor({
    vertexOffset = 0, vertexCount = 0, triangleOffset = 0, triangleCount = 0,
    sphere = [0, 0, 0, 0], aabbMin = [0, 0, 0], aabbMax = [0, 0, 0],
    coneAxis = [0, 0, 1], coneCutoff = -1, clusterId = 0, lod = 0, flags = 0
  } = {}) {
    this.vertexOffset = vertexOffset; this.vertexCount = vertexCount;
    this.triangleOffset = triangleOffset; this.triangleCount = triangleCount;
    this.sphere = Array.from(sphere); this.aabbMin = Array.from(aabbMin); this.aabbMax = Array.from(aabbMax);
    this.coneAxis = Array.from(coneAxis); this.coneCutoff = coneCutoff;
    this.clusterId = clusterId; this.lod = lod; this.flags = flags;
  }
  get center() { return [this.sphere[0], this.sphere[1], this.sphere[2]]; }
  get radius() { return this.sphere[3]; }
  get validCone() { return this.coneCutoff > -1 && this.coneCutoff <= 1; }
  /** 96 bytes の descriptor を書き込む。 */
  writeDescriptor(target, offset = 0) {
    const ab = target.buffer, u = new Uint32Array(ab, target.byteOffset + offset, 24), f = new Float32Array(ab, target.byteOffset + offset, 24);
    u[0] = this.vertexOffset; u[1] = this.vertexCount; u[2] = this.triangleOffset; u[3] = this.triangleCount;
    f[4] = this.sphere[0]; f[5] = this.sphere[1]; f[6] = this.sphere[2]; f[7] = this.sphere[3];
    f[8] = this.aabbMin[0]; f[9] = this.aabbMin[1]; f[10] = this.aabbMin[2]; f[11] = 0;
    f[12] = this.aabbMax[0]; f[13] = this.aabbMax[1]; f[14] = this.aabbMax[2]; f[15] = 0;
    f[16] = this.coneAxis[0]; f[17] = this.coneAxis[1]; f[18] = this.coneAxis[2]; f[19] = this.coneCutoff;
    u[20] = this.clusterId; u[21] = this.lod; u[22] = 0; u[23] = this.flags;
    return this;
  }
}

export class MeshletCluster {
  constructor({ index = 0, meshletOffset = 0, meshletCount = 0, sphere = [0, 0, 0, 0], aabbMin = [0, 0, 0], aabbMax = [0, 0, 0], lod = 0, maxDistance = Infinity } = {}) {
    this.index = index; this.meshletOffset = meshletOffset; this.meshletCount = meshletCount;
    this.sphere = Array.from(sphere); this.aabbMin = Array.from(aabbMin); this.aabbMax = Array.from(aabbMax);
    this.lod = lod; this.maxDistance = maxDistance;
  }
  writeDescriptor(target, offset = 0) {
    const ab = target.buffer, u = new Uint32Array(ab, target.byteOffset + offset, 16), f = new Float32Array(ab, target.byteOffset + offset, 16);
    f[0] = this.sphere[0]; f[1] = this.sphere[1]; f[2] = this.sphere[2]; f[3] = this.sphere[3];
    f[4] = this.aabbMin[0]; f[5] = this.aabbMin[1]; f[6] = this.aabbMin[2]; f[7] = 0;
    f[8] = this.aabbMax[0]; f[9] = this.aabbMax[1]; f[10] = this.aabbMax[2]; f[11] = 0;
    u[12] = this.meshletOffset; u[13] = this.meshletCount; u[14] = this.lod; u[15] = this.index;
    return this;
  }
}

/** 1 つの Geometry（または複数 LOD）から生成された Meshlet / Cluster の集合。 */
export class MeshletHierarchy {
  constructor({ meshlets = [], clusters = [], vertices = new Uint32Array(0), triangleIndices = new Uint32Array(0), lodLevels = [], sourceVertexCount = 0, maxVertices = MESHLET_DEFAULT_MAX_VERTICES, maxTriangles = MESHLET_DEFAULT_MAX_TRIANGLES, clusterSize = MESHLET_DEFAULT_CLUSTER_SIZE } = {}) {
    this.meshlets = meshlets; this.clusters = clusters; this.vertices = vertices; this.triangleIndices = triangleIndices;
    this.lodLevels = lodLevels; this.sourceVertexCount = sourceVertexCount;
    this.maxVertices = maxVertices; this.maxTriangles = maxTriangles; this.clusterSize = clusterSize;
    this._descriptorData = null; this._clusterData = null;
  }
  get meshletCount() { return this.meshlets.length; }
  get clusterCount() { return this.clusters.length; }
  get lodCount() { return this.lodLevels.length; }
  get triangleCount() { return this.meshlets.reduce((a, m) => a + m.triangleCount, 0); }
  get maxTrianglesPerMeshlet() { let n = 0; for (const m of this.meshlets) if (m.triangleCount > n) n = m.triangleCount; return n; }
  get maxVerticesPerMeshlet() { let n = 0; for (const m of this.meshlets) if (m.vertexCount > n) n = m.vertexCount; return n; }
  descriptorData() {
    if (this._descriptorData) return this._descriptorData;
    const data = new Uint8Array(this.meshletCount * MESHLET_DESCRIPTOR_BYTES);
    this.meshlets.forEach((m, i) => m.writeDescriptor(data, i * MESHLET_DESCRIPTOR_BYTES));
    this._descriptorData = data; return data;
  }
  clusterData() {
    if (this._clusterData) return this._clusterData;
    const data = new Uint8Array(this.clusterCount * MESHLET_CLUSTER_BYTES);
    this.clusters.forEach((c, i) => c.writeDescriptor(data, i * MESHLET_CLUSTER_BYTES));
    this._clusterData = data; return data;
  }
  get stats() {
    return {
      meshlets: this.meshletCount, clusters: this.clusterCount, triangles: this.triangleCount,
      sourceVertices: this.sourceVertexCount, meshletVertices: this.vertices.length, packedTriangleWords: this.triangleIndices.length,
      lodLevels: this.lodLevels.map(l => ({ lod: l.lod, maxDistance: l.maxDistance, meshlets: l.meshletCount, triangles: l.triangleCount })),
      maxVerticesPerMeshlet: this.maxVerticesPerMeshlet, maxTrianglesPerMeshlet: this.maxTrianglesPerMeshlet
    };
  }
  dispose() { this.meshlets = []; this.clusters = []; this.vertices = new Uint32Array(0); this.triangleIndices = new Uint32Array(0); this._descriptorData = null; this._clusterData = null; return true; }
}

/* ================================================================ 生成 */
const triNormal = (p, a, b, c, out = [0, 0, 0]) => {
  const ax = p[b * 3] - p[a * 3], ay = p[b * 3 + 1] - p[a * 3 + 1], az = p[b * 3 + 2] - p[a * 3 + 2];
  const bx = p[c * 3] - p[a * 3], by = p[c * 3 + 1] - p[a * 3 + 1], bz = p[c * 3 + 2] - p[a * 3 + 2];
  let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
  const l = Math.hypot(nx, ny, nz);
  if (l > 1e-12) { nx /= l; ny /= l; nz /= l; } else { nx = ny = nz = 0; }
  out[0] = nx; out[1] = ny; out[2] = nz; return out;
};

export class MeshletBuilder {
  /** 1 LOD の Meshlet 階層を作る。 */
  static build(geometry, options = {}) {
    return MeshletBuilder.buildLODs([{ geometry, maxDistance: Infinity }], options);
  }
  /**
   * 複数 LOD の Geometry から 1 つの階層を作る。
   * levels: [{ geometry, maxDistance }]（距離の昇順）。
   */
  static buildLODs(levels, { maxVertices = MESHLET_DEFAULT_MAX_VERTICES, maxTriangles = MESHLET_DEFAULT_MAX_TRIANGLES, clusterSize = MESHLET_DEFAULT_CLUSTER_SIZE } = {}) {
    if (!Array.isArray(levels) || !levels.length) throw new TypeError('MeshletBuilder.buildLODs: levels が必要です。');
    if (!Number.isInteger(maxVertices) || maxVertices < 3 || maxVertices > 255) throw new RangeError('MeshletBuilder: maxVertices は 3〜255。');
    if (!Number.isInteger(maxTriangles) || maxTriangles < 1 || maxTriangles * 3 > 0x7fffffff) throw new RangeError('MeshletBuilder: maxTriangles が不正です。');
    if (!Number.isInteger(clusterSize) || clusterSize < 1) throw new RangeError('MeshletBuilder: clusterSize は 1 以上。');
    const meshlets = [], clusters = [], allVertices = [], allTriangles = [], lodLevels = [];
    let sourceVertexCount = 0;
    levels.forEach((entry, lod) => {
      const geometry = entry.geometry;
      if (!geometry || !geometry.positions) throw new TypeError('MeshletBuilder: Geometry が必要です。');
      sourceVertexCount = Math.max(sourceVertexCount, geometry.vertexCount);
      const pos = geometry.positions;
      const indexList = geometry.indices ? Array.from(geometry.indices) : Array.from({ length: geometry.vertexCount }, (_, i) => i);
      const triCount = Math.floor(indexList.length / 3);
      const lodMeshletStart = meshlets.length;
      let cur = new Map(), curTris = [], lodTriangles = 0;
      const packed = []; let word = 0, shift = 0;
      const pushCorner = v => { if (v > 255) throw new RangeError('Meshlet: local vertex index が 255 を超えました。'); word |= (v & 255) << shift; shift += 8; if (shift === 32) { packed.push(word >>> 0); word = 0; shift = 0; } };
      const alignPacked = () => { if (shift) { packed.push(word >>> 0); word = 0; shift = 0; } };
      const flush = () => {
        if (!curTris.length) return;
        const globals = Array.from(cur.keys());
        const local = new Map(globals.map((gv, i) => [gv, i]));
        const vertexOffset = allVertices.length;
        for (const gv of globals) allVertices.push(gv);
        const triangleOffset = packed.length * 4;
        let nx = 0, ny = 0, nz = 0, cutoff = 1;
        for (const [a, b, c] of curTris) {
          const n = triNormal(pos, a, b, c);
          for (let k = 0; k < 3; k++) pushCorner(local.get([a, b, c][k]));
          nx += n[0]; ny += n[1]; nz += n[2];
        }
        alignPacked();
        const nl = Math.hypot(nx, ny, nz);
        let axis = [0, 0, 1], coneCutoff = -1;
        if (nl > 1e-9) {
          axis = [nx / nl, ny / nl, nz / nl]; coneCutoff = 1;
          for (const [a, b, c] of curTris) { const n = triNormal(pos, a, b, c); const dd = axis[0] * n[0] + axis[1] * n[1] + axis[2] * n[2]; if (dd < coneCutoff) coneCutoff = dd; }
        }
        const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
        for (const gv of globals) for (let k = 0; k < 3; k++) { const v = pos[gv * 3 + k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
        const center = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
        let r2 = 0;
        for (const gv of globals) { const dx = pos[gv * 3] - center[0], dy = pos[gv * 3 + 1] - center[1], dz = pos[gv * 3 + 2] - center[2]; r2 = Math.max(r2, dx * dx + dy * dy + dz * dz); }
        const sphere = [center[0], center[1], center[2], Math.sqrt(r2)];
        meshlets.push(new Meshlet({ vertexOffset, vertexCount: globals.length, triangleOffset, triangleCount: curTris.length, sphere, aabbMin: min, aabbMax: max, coneAxis: axis, coneCutoff, clusterId: -1, lod }));
        lodTriangles += curTris.length;
        cur = new Map(); curTris = [];
      };
      for (let t = 0; t < triCount; t++) {
        const a = indexList[t * 3], b = indexList[t * 3 + 1], c = indexList[t * 3 + 2];
        let add = 0; for (const v of [a, b, c]) if (!cur.has(v)) add++;
        if (curTris.length >= maxTriangles || cur.size + add > maxVertices) flush();
        for (const v of [a, b, c]) if (!cur.has(v)) cur.set(v, cur.size);
        curTris.push([a, b, c]);
      }
      flush();
      alignPacked();
      for (let i = 0; i < packed.length; i++) allTriangles.push(packed[i]);
      // Cluster 化
      const lodMeshletEnd = meshlets.length;
      for (let s = lodMeshletStart; s < lodMeshletEnd; s += clusterSize) {
        const end = Math.min(lodMeshletEnd, s + clusterSize);
        const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
        for (let i = s; i < end; i++) { const m = meshlets[i]; for (let k = 0; k < 3; k++) { if (m.aabbMin[k] < min[k]) min[k] = m.aabbMin[k]; if (m.aabbMax[k] > max[k]) max[k] = m.aabbMax[k]; } }
        const center = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
        let radius = 0;
        for (let i = s; i < end; i++) { const m = meshlets[i]; radius = Math.max(radius, Math.hypot(m.sphere[0] - center[0], m.sphere[1] - center[1], m.sphere[2] - center[2]) + m.sphere[3]); meshlets[i].clusterId = clusters.length; }
        clusters.push(new MeshletCluster({ index: clusters.length, meshletOffset: s, meshletCount: end - s, sphere: [center[0], center[1], center[2], radius], aabbMin: min, aabbMax: max, lod, maxDistance: entry.maxDistance }));
      }
      lodLevels.push({ lod, maxDistance: entry.maxDistance, meshletStart: lodMeshletStart, meshletCount: lodMeshletEnd - lodMeshletStart, clusterStart: clusters.length - Math.ceil((lodMeshletEnd - lodMeshletStart) / clusterSize), clusterCount: Math.ceil((lodMeshletEnd - lodMeshletStart) / clusterSize), triangleCount: lodTriangles });
    });
    return new MeshletHierarchy({ meshlets, clusters, vertices: Uint32Array.from(allVertices), triangleIndices: Uint32Array.from(allTriangles), lodLevels, sourceVertexCount, maxVertices, maxTriangles, clusterSize });
  }
}

/* ================================================================ LOD */
export class MeshletLODSelector {
  constructor({ distances = [0], hysteresis = 5, screenHeight = 720, fov = 50 } = {}) {
    if (!Array.isArray(distances) || !distances.length) throw new TypeError('MeshletLODSelector: distances が必要です。');
    this.distances = distances.slice(); this.hysteresis = hysteresis; this.screenHeight = screenHeight; this.fov = fov;
    this.current = 0; this.switches = 0; this.lastSse = 0;
  }
  select(distance) {
    if (!(distance >= 0)) throw new RangeError('MeshletLODSelector.select: distance は 0 以上。');
    let target = 0;
    while (target + 1 < this.distances.length && distance >= this.distances[target + 1]) target++;
    if (target !== this.current) {
      const boundary = target > this.current ? this.distances[target] : this.distances[this.current];
      if (Math.abs(distance - boundary) < this.hysteresis) target = this.current;
    }
    if (target !== this.current) { this.current = target; this.switches++; }
    return this.current;
  }
  /** 画面上の誤差（ピクセル）の推定。LOD 判断の参考値。 */
  screenSpaceError(radius, distance) {
    const sse = (radius / Math.max(distance, 1e-5)) * (this.screenHeight / (2 * Math.tan(this.fov * Math.PI / 360)));
    this.lastSse = sse; return sse;
  }
  reset() { this.current = 0; this.switches = 0; this.lastSse = 0; }
}

/* ================================================================ CPU カリング */
/**
 * GPU Compute と同じ規則の CPU カリング。不確実な場合は可視（描画）に倒す。
 * options: { frustum, cameraPosition, selectedLod, normalCone=true, doubleSided=false,
 *            hzb=null, viewProjection=null, margin=0.5, bias=0.0005, screenLimit=0.4 }
 */
const maxScale3 = w => Math.max(Math.hypot(w[0], w[1], w[2]), Math.hypot(w[4], w[5], w[6]), Math.hypot(w[8], w[9], w[10]));
const xformPoint = (w, x, y, z) => [w[0] * x + w[4] * y + w[8] * z + w[12], w[1] * x + w[5] * y + w[9] * z + w[13], w[2] * x + w[6] * y + w[10] * z + w[14]];
const xformDir = (w, x, y, z) => { const a = w[0] * x + w[4] * y + w[8] * z, b = w[1] * x + w[5] * y + w[9] * z, c = w[2] * x + w[6] * y + w[10] * z, l = Math.hypot(a, b, c) || 1; return [a / l, b / l, c / l]; };

export function cullMeshletsCPU(hierarchy, { frustum = null, cameraPosition = [0, 0, 0], selectedLod = 0, normalCone = true, doubleSided = false, hzb = null, viewProjection = null, world = null, margin = 0.5, bias = 0.0005, screenLimit = 0.4 } = {}) {
  const clusters = hierarchy.clusters, meshlets = hierarchy.meshlets;
  const scale = world ? maxScale3(world) : 1;
  const ws = (center, radius) => {
    if (!world) return [center[0], center[1], center[2], radius];
    const p = xformPoint(world, center[0], center[1], center[2]);
    return [p[0], p[1], p[2], radius * scale];
  };
  const clusterVis = new Uint8Array(clusters.length);
  const visibleClusters = [];
  let clustersCulled = 0;
  for (let i = 0; i < clusters.length; i++) {
    const c = clusters[i];
    if (c.lod !== selectedLod) continue;
    const s = ws(c.sphere, c.sphere[3]);
    if (frustum && !frustum.intersectsSphere(s[0], s[1], s[2], s[3])) { clustersCulled++; continue; }
    if (hzb && viewProjection && hzb.isSphereOccluded([s[0], s[1], s[2]], s[3], viewProjection, { margin, bias, screenLimit })) { clustersCulled++; continue; }
    clusterVis[i] = 1; visibleClusters.push(i);
  }
  const visibleMeshlets = [];
  let culled = 0, occluded = 0, coneCulled = 0;
  for (let i = 0; i < meshlets.length; i++) {
    const m = meshlets[i];
    if (m.lod !== selectedLod || !clusterVis[m.clusterId]) continue;
    const s = ws(m.sphere, m.sphere[3]);
    const [cx, cy, cz, r] = s;
    if (frustum && !frustum.intersectsSphere(cx, cy, cz, r)) { culled++; continue; }
    if (frustum && world) {
      const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      for (let k = 0; k < 8; k++) {
        const q = xformPoint(world, k & 1 ? m.aabbMax[0] : m.aabbMin[0], k & 2 ? m.aabbMax[1] : m.aabbMin[1], k & 4 ? m.aabbMax[2] : m.aabbMin[2]);
        for (let j = 0; j < 3; j++) { if (q[j] < mn[j]) mn[j] = q[j]; if (q[j] > mx[j]) mx[j] = q[j]; }
      }
      if (!frustum.intersectsAABB(mn, mx)) { culled++; continue; }
    }
    if (hzb && viewProjection && hzb.isSphereOccluded([cx, cy, cz], r, viewProjection, { margin, bias, screenLimit })) { occluded++; continue; }
    if (normalCone && !doubleSided && m.validCone) {
      const axis = world ? xformDir(world, m.coneAxis[0], m.coneAxis[1], m.coneAxis[2]) : m.coneAxis;
      const dx = cameraPosition[0] - cx, dy = cameraPosition[1] - cy, dz = cameraPosition[2] - cz;
      const dl = Math.hypot(dx, dy, dz);
      if (dl > r) {
        const dot = (axis[0] * dx + axis[1] * dy + axis[2] * dz) / dl;
        const sinT = Math.sqrt(Math.max(0, 1 - m.coneCutoff * m.coneCutoff));
        if (dot < -sinT - 0.02) { coneCulled++; continue; }
      }
    }
    visibleMeshlets.push(i);
  }
  return {
    visibleClusters, clusterVisibility: clusterVis, visibleMeshlets,
    stats: { selectedLod, totalMeshlets: meshlets.filter(m => m.lod === selectedLod).length, visibleMeshlets: visibleMeshlets.length, culled, occluded, coneCulled, clustersVisible: visibleClusters.length, clustersCulled }
  };
}

/* ================================================================ GPU リソース（WebGPU） */
const UB = () => (typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage : {});

/** 可視 Meshlet の GPU バッファ群（visibility / compaction / stats / indirect args / params）。 */
export class MeshletVisibilityBuffer {
  constructor(backend, { meshletCount, clusterCount, label = 'meshlet' } = {}) {
    if (!backend || !backend.device) throw new TypeError('MeshletVisibilityBuffer: WebGPU バックエンドが必要です。');
    if (!Number.isInteger(meshletCount) || meshletCount < 1) throw new RangeError('MeshletVisibilityBuffer: meshletCount が不正です。');
    if (!Number.isInteger(clusterCount) || clusterCount < 0) throw new RangeError('MeshletVisibilityBuffer: clusterCount が不正です。');
    this.backend = backend; this.meshletCount = meshletCount; this.clusterCount = clusterCount; this.label = label;
    this.clusterVisibility = backend.createBuffer({ size: Math.max(4, clusterCount * 4), usage: ['storage', 'copy-dst', 'copy-src'], label: label + ':cluster-vis' });
    this.meshletVisibility = backend.createBuffer({ size: meshletCount * 4, usage: ['storage', 'copy-dst', 'copy-src'], label: label + ':meshlet-vis' });
    this.visibleMeshlets = backend.createBuffer({ size: meshletCount * 4, usage: ['storage', 'copy-dst', 'copy-src'], label: label + ':visible' });
    this.stats = backend.createBuffer({ size: 32, usage: ['storage', 'copy-dst', 'copy-src'], label: label + ':stats' });
    this.args = backend.createBuffer({ size: 16, usage: ['storage', 'copy-dst', 'copy-src', 'indirect'], label: label + ':args' });
    this.params = backend.createBuffer({ size: 288, usage: ['uniform', 'copy-dst'], label: label + ':params' });
  }
  get bytes() { return this.clusterVisibility.bytes + this.meshletVisibility.bytes + this.visibleMeshlets.bytes + this.stats.bytes + this.args.bytes + this.params.bytes; }
  _read(resource, size, offset = 0) {
    const device = this.backend.device, staging = device.createBuffer({ size: Math.max(4, size), usage: UB().MAP_READ | UB().COPY_DST, label: this.label + ':readback' });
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
  async readStats() { const u = new Uint32Array((await this._read(this.stats, 32)).buffer); return { clustersVisible: u[0], meshletsVisible: u[1], meshletsCulled: u[2], meshletsOccluded: u[3], coneCulled: u[4], totalMeshlets: u[5], selectedLod: u[6] }; }
  async readArgs() { const u = new Uint32Array((await this._read(this.args, 16)).buffer); return { vertexCount: u[0], instanceCount: u[1], firstVertex: u[2], firstInstance: u[3] }; }
  async readVisibleMeshlets(count) { const n = count === undefined ? (await this.readArgs()).instanceCount : count; if (!n) return new Uint32Array(0); const u = new Uint32Array((await this._read(this.visibleMeshlets, n * 4)).buffer); return u.subarray(0, n); }
  async readClusterVisibility() { return new Uint32Array((await this._read(this.clusterVisibility, this.clusterCount * 4)).buffer); }
  async readMeshletVisibility() { return new Uint32Array((await this._read(this.meshletVisibility, this.meshletCount * 4)).buffer); }
  dispose() { for (const r of [this.clusterVisibility, this.meshletVisibility, this.visibleMeshlets, this.stats, this.args, this.params]) if (r) r.dispose(); this.clusterVisibility = this.meshletVisibility = this.visibleMeshlets = this.stats = this.args = this.params = null; return true; }
}

/** Cluster / Meshlet の Compute パイプラインと BindGroup を管理する。 */
export class MeshletCullingPipeline {
  constructor(backend, visibility, { meshletBuffer = null, vertexBuffer = null, triangleBuffer = null, clusterBuffer = null, workgroupSize = MESHLET_WORKGROUP_SIZE, label = 'meshlet' } = {}) {
    this.backend = backend; this.visibility = visibility; this.workgroupSize = workgroupSize; this.label = label;
    this.meshletBuffer = meshletBuffer; this.vertexBuffer = vertexBuffer; this.triangleBuffer = triangleBuffer; this.clusterBuffer = clusterBuffer;
    this.clusterPipeline = null; this.meshletPipeline = null; this.clusterBindGroup = null; this.meshletBindGroup = null; this.hzbView = null;
    this.encodes = 0; this.ownsPipelines = true;
  }
  async initialize() {
    const code = meshletCullingShader(this.workgroupSize), wg = [this.workgroupSize, 1, 1];
    this.clusterPipeline = await this.backend.createComputePipeline({ code, entryPoint: 'cullClusters', workgroupSize: wg, label: this.label + ':clusters' });
    this.meshletPipeline = await this.backend.createComputePipeline({ code, entryPoint: 'cullMeshlets', workgroupSize: wg, label: this.label + ':meshlets' });
    this.rebuildBindGroups();
    return this;
  }
  /** Backend が共有パイプラインを用意した場合に使う（同期）。 */
  setPipelines(clusterPipeline, meshletPipeline) { this.clusterPipeline = clusterPipeline; this.meshletPipeline = meshletPipeline; this.ownsPipelines = false; this.rebuildBindGroups(); return this; }
  rebuildBindGroups() {
    if (!this.clusterPipeline || !this.meshletPipeline) return;
    const view = this.backend._hzb ? this.backend._hzb.fullView : this.backend._ensureHZBPlaceholder().view;
    if (this.hzbView === view && this.clusterBindGroup) return;
    if (this.clusterBindGroup) this.clusterBindGroup.dispose();
    if (this.meshletBindGroup) this.meshletBindGroup.dispose();
    const v = this.visibility;
    const res = { 0: v.params, 1: this.meshletBuffer, 2: this.clusterBuffer, 3: v.clusterVisibility, 4: v.meshletVisibility, 5: v.visibleMeshlets, 6: v.stats, 7: v.args, 8: view };
    // entry point ごとに実際に使う binding だけを渡す（auto layout は静的参照のみを含む）。
    this.clusterBindGroup = this.clusterPipeline.createBindGroup([0, 2, 3, 6, 8].map(binding => ({ binding, resource: res[binding] })));
    this.meshletBindGroup = this.meshletPipeline.createBindGroup([0, 1, 3, 4, 5, 6, 7, 8].map(binding => ({ binding, resource: res[binding] })));
    this.hzbView = view;
  }
  /** 6 平面 + カメラ + HZB + counts + world/viewProjection を uniform へ。 */
  writeParams({ planes, cameraPosition, hzb, meshletCount, clusterCount, selectedLod, flags, world, viewProjection, bias = 0.0005, margin = 0.5, screenLimit = 0.4 }) {
    const ab = new ArrayBuffer(288), f = new Float32Array(ab), u = new Uint32Array(ab);
    for (let i = 0; i < 24; i++) f[i] = planes[i];
    f[24] = cameraPosition[0]; f[25] = cameraPosition[1]; f[26] = cameraPosition[2]; f[27] = 0;
    f[28] = hzb ? hzb.level0Width : 1; f[29] = hzb ? hzb.level0Height : 1; f[30] = hzb ? hzb.mipCount : 1; f[31] = hzb && (flags & 1) ? 1 : 0;
    u[32] = meshletCount; u[33] = clusterCount; u[34] = selectedLod; u[35] = flags;
    f[36] = bias; f[37] = margin; f[38] = screenLimit; f[39] = 0;
    for (let k = 0; k < 16; k++) f[40 + k] = world[k];
    for (let k = 0; k < 16; k++) f[56 + k] = viewProjection[k];
    this.backend.device.queue.writeBuffer(this.visibility.params.handle, 0, ab);
    return this;
  }
  encode(encoder, timing = false) {
    const v = this.visibility, querySet = this.querySet;
    const cPass = encoder.beginComputePass(timing && querySet ? { timestampWrites: { querySet, beginningOfPassWriteIndex: 0 } } : {});
    cPass.setPipeline(this.clusterPipeline.handle); cPass.setBindGroup(0, this.clusterBindGroup.handle);
    cPass.dispatchWorkgroups(Math.max(1, Math.ceil(v.clusterCount / this.workgroupSize)), 1, 1); cPass.end();
    const mPass = encoder.beginComputePass(timing && querySet ? { timestampWrites: { querySet, endOfPassWriteIndex: 1 } } : {});
    mPass.setPipeline(this.meshletPipeline.handle); mPass.setBindGroup(0, this.meshletBindGroup.handle);
    mPass.dispatchWorkgroups(Math.max(1, Math.ceil(v.meshletCount / this.workgroupSize)), 1, 1); mPass.end();
    if (timing && querySet) encoder.resolveQuerySet(querySet, 0, 2, this.resolveBuffer, 0);
    this.encodes++;
    return { clusterWorkgroups: Math.max(1, Math.ceil(v.clusterCount / this.workgroupSize)), meshletWorkgroups: Math.max(1, Math.ceil(v.meshletCount / this.workgroupSize)) };
  }
  enableTiming() {
    if (this.querySet) return true;
    if (!this.backend.device.features || !this.backend.device.features.has('timestamp-query')) return false;
    this.querySet = this.backend.device.createQuerySet({ type: 'timestamp', count: 2 });
    this.resolveBuffer = this.backend.device.createBuffer({ size: 16, usage: (UB().QUERY_RESOLVE || 512) | UB().COPY_SRC, label: this.label + ':timestamps' });
    return true;
  }
  dispose() { if (this.clusterBindGroup) this.clusterBindGroup.dispose(); if (this.meshletBindGroup) this.meshletBindGroup.dispose(); if (this.ownsPipelines) { if (this.clusterPipeline) this.clusterPipeline.dispose(); if (this.meshletPipeline) this.meshletPipeline.dispose(); } if (this.querySet) this.querySet.destroy(); if (this.resolveBuffer) this.resolveBuffer.destroy(); this.clusterBindGroup = this.meshletBindGroup = this.clusterPipeline = this.meshletPipeline = this.querySet = this.resolveBuffer = null; }
}

/* ================================================================ Manager（engine.meshlets） */
export class MeshletManager {
  constructor(engine) {
    this.engine = engine; this.meshes = new Set(); this.disposed = false;
    this._mode = 'auto';
    this.options = { frustum: true, occlusion: true, normalCone: true, lod: true };
    this._ready = null;
  }
  get supported() { const r = this.engine && this.engine.renderer; return !!(r && r.computeSupported); }
  get mode() { return this._mode; }
  /** WebGL2 では CPU（データ/カリング）のみ。描画は通常 Mesh にフォールバックする。 */
  get effectiveMode() { return this.supported ? this._mode : 'cpu'; }
  get rendererIntegrated() { return this.supported; }
  setMode(mode) {
    if (!MESHLET_MODES.includes(mode)) throw new RangeError('MeshletManager.setMode: ' + mode + ' は未対応です（' + MESHLET_MODES.join(', ') + '）。');
    this._mode = mode;
    const r = this.engine && this.engine.renderer;
    if (r) r.meshletMode = this.effectiveMode;
    return this;
  }
  setOptions(options = {}) {
    Object.assign(this.options, options);
    const r = this.engine && this.engine.renderer;
    if (r) r.meshletOptions = Object.assign({}, r.meshletOptions, options);
    return this;
  }
  async ready() {
    const r = this.engine && this.engine.renderer, jobs = [];
    if (r && typeof r.prepareMeshletSupport === 'function') jobs.push(r.prepareMeshletSupport());
    if (r && this.options.occlusion !== false && typeof r.prepareHZB === 'function') jobs.push(r.prepareHZB());
    this._ready = jobs.length ? Promise.all(jobs) : Promise.resolve(null);
    await this._ready; return this;
  }
  /** Meshlet 階層を Mesh に接続する。描画は Renderer が自動で Meshlet 経路を使う。 */
  async attach(mesh, hierarchy, options = {}) {
    if (!mesh || !hierarchy) throw new TypeError('MeshletManager.attach: mesh と hierarchy が必要です。');
    if (!(hierarchy instanceof MeshletHierarchy)) throw new TypeError('MeshletManager.attach: hierarchy は MeshletHierarchy が必要です。');
    mesh.meshletHierarchy = hierarchy; mesh.meshletEnabled = true;
    mesh.meshletOptions = Object.assign({}, this.options, options);
    this.meshes.add(mesh);
    const r = this.engine && this.engine.renderer;
    if (r) { r.meshletMode = this.effectiveMode; r.meshletOptions = Object.assign({}, r.meshletOptions, this.options); }
    await this.ready();
    return mesh;
  }
  detach(mesh) {
    const r = this.engine && this.engine.renderer;
    if (r && typeof r._freeMeshlet === 'function') r._freeMeshlet(mesh);
    if (mesh) { mesh.meshletHierarchy = null; mesh.meshletEnabled = false; }
    this.meshes.delete(mesh);
    return this;
  }
  dispose() { if (this.disposed) return false; for (const m of Array.from(this.meshes)) this.detach(m); this.disposed = true; return true; }
}
