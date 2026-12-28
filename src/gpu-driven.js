/*
 * GPU Driven Rendering（P4-C）。
 *
 * P4-A の HZB、P4-B の Meshlet を統合し、GPU 上で
 *   1. Object ごとの LOD 選択
 *   2. Cluster / Meshlet の可視判定（Frustum / AABB / Normal Cone / HZB）
 *   3. Material group ごとの Draw Command 生成（atomic compaction）
 *   4. Indirect Draw の instanceCount 更新
 * を行う。CPU は毎フレーム「小さな uniform とカウンタのクリア」だけを行い、
 * 全 Object の状態を転送しない。
 *
 *   await engine.gpuDriven.ready();
 *   engine.gpuDriven.addMesh(mesh, hierarchy);
 *   engine.gpuDriven.addInstances(hierarchy, matrices, { material });
 *   engine.gpuDriven.commit();
 *   engine.gpuDriven.setMode('gpu');
 *
 * WebGL2 は Compute / Storage Buffer が無いため GPU Driven 描画を行わない（effectiveMode = 'cpu'、
 * rendererIntegrated = false）。既存 Mesh 描画はそのまま動く。
 */
import { MassiveEngineError, now } from './util.js';
import { cullMeshletsCPU } from './meshlet.js';

export const GPU_DRIVEN_MODES = Object.freeze(['cpu', 'gpu', 'auto']);
export const GPU_OBJECT_BYTES = 112;
export const GPU_COMMAND_BYTES = 16;
export const GPU_DRIVEN_AUTO_THRESHOLD = 64;

const U = () => (typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage : {});

/* ================================================================ Object / Instance */
export class GPUObjectBuffer {
  constructor(backend, capacity = 0) { this.backend = backend; this.capacity = 0; this.buffer = null; if (capacity) this._ensure(capacity); }
  _ensure(n) {
    if (this.buffer && n <= this.capacity) return false;
    if (this.buffer) this.buffer.dispose();
    this.capacity = Math.max(16, n);
    this.buffer = this.backend.createBuffer({ size: this.capacity * GPU_OBJECT_BYTES, usage: ['storage', 'copy-dst', 'copy-src'], label: 'gpu-objects' });
    return true;
  }
  upload(data, offset = 0) { this.backend.device.queue.writeBuffer(this.buffer.handle, offset, data); return this; }
  get handle() { return this.buffer ? this.buffer.handle : null; }
  get bytes() { return this.buffer ? this.buffer.bytes : 0; }
  dispose() { if (this.buffer) { this.buffer.dispose(); this.buffer = null; } this.capacity = 0; }
}
export class GPUInstanceBuffer {
  constructor(backend, capacity = 0) { this.backend = backend; this.capacity = 0; this.buffer = null; if (capacity) this._ensure(capacity); }
  _ensure(n) {
    if (this.buffer && n <= this.capacity) return false;
    if (this.buffer) this.buffer.dispose();
    this.capacity = Math.max(16, n);
    this.buffer = this.backend.createBuffer({ size: this.capacity * 64, usage: ['storage', 'copy-dst', 'copy-src'], label: 'gpu-instances' });
    return true;
  }
  upload(data, offset = 0) { this.backend.device.queue.writeBuffer(this.buffer.handle, offset, data); return this; }
  get handle() { return this.buffer ? this.buffer.handle : null; }
  get bytes() { return this.buffer ? this.buffer.bytes : 0; }
  dispose() { if (this.buffer) { this.buffer.dispose(); this.buffer = null; } this.capacity = 0; }
}

/* ================================================================ Meshlet data（全 Object 共有） */
export class GPUMeshletBuffer {
  constructor(backend) {
    this.backend = backend; this.capacityUsers = 0;
    this.meshlets = null; this.clusters = null; this.vertices = null; this.triangles = null;
    this.attributes = null;
    this.stats = { meshlets: 0, clusters: 0, vertices: 0, triangles: 0 };
  }
  rebuild(blocks) {
    if (this.attributes) this.attributes.dispose();
    let meshletCount = 0, clusterCount = 0, attrVertices = 0, meshletVertexCount = 0, triWords = 0;
    for (const b of blocks) { meshletCount += b.hierarchy.meshletCount; clusterCount += b.hierarchy.clusterCount; attrVertices += b.geometry.vertexCount; meshletVertexCount += b.hierarchy.vertices.length; triWords += b.hierarchy.triangleIndices.length; }
    const mk = (data, label) => data && data.length ? this.backend.createBuffer({ data, usage: ['storage', 'copy-dst'], label }) : null;
    const meshletBytes = new Uint8Array(meshletCount * 96), clusterBytes = new Uint8Array(clusterCount * 64);
    const vertices = new Uint32Array(meshletVertexCount), triangles = new Uint32Array(triWords);
    const attributes = new Float32Array(attrVertices * 11);
    let mo = 0, co = 0, vo = 0, to = 0, mvo = 0, two = 0;
    for (const b of blocks) {
      const h = b.hierarchy, g = b.geometry;
      meshletBytes.set(h.descriptorData(), mo); clusterBytes.set(h.clusterData(), co);
      vertices.set(h.vertices, mvo); triangles.set(h.triangleIndices, two);
      for (let v = 0; v < g.vertexCount; v++) {
        const a = (vo + v) * 11, p = v * 3;
        attributes[a] = g.positions[p]; attributes[a + 1] = g.positions[p + 1]; attributes[a + 2] = g.positions[p + 2];
        if (g.normals) { attributes[a + 3] = g.normals[p]; attributes[a + 4] = g.normals[p + 1]; attributes[a + 5] = g.normals[p + 2]; }
        if (g.uvs) { attributes[a + 6] = g.uvs[v * 2]; attributes[a + 7] = g.uvs[v * 2 + 1]; }
        if (g.colors) { attributes[a + 8] = g.colors[p]; attributes[a + 9] = g.colors[p + 1]; attributes[a + 10] = g.colors[p + 2]; }
      }
      b.meshletBase = mo / 96; b.clusterBase = co / 64; b.attributeVertexBase = vo;
      b.meshletVertexBase = mvo; b.triangleWordBase = two;
      mo += h.meshletCount * 96; co += h.clusterCount * 64; vo += g.vertexCount; mvo += h.vertices.length; two += h.triangleIndices.length;
    }
    this.meshlets = mk(meshletBytes, 'gpu-meshlet-desc');
    this.clusters = mk(clusterBytes, 'gpu-cluster-desc');
    this.vertices = mk(vertices, 'gpu-meshlet-vertices');
    this.triangles = mk(triangles, 'gpu-meshlet-triangles');
    this.attributes = mk(attributes, 'gpu-attributes');
    this.stats = { meshlets: meshletCount, clusters: clusterCount, vertices: attrVertices, meshletVertices: meshletVertexCount, triangles: triangles.length };
    return this;
  }
  get bytes() { let n = 0; for (const b of [this.meshlets, this.clusters, this.vertices, this.triangles, this.attributes]) if (b) n += b.bytes; return n; }
  dispose() { for (const b of [this.meshlets, this.clusters, this.vertices, this.triangles, this.attributes]) if (b) b.dispose(); this.meshlets = this.clusters = this.vertices = this.triangles = this.attributes = null; }
}

/* ================================================================ Draw Commands */
export class GPUDrawCommandBuffer {
  constructor(backend, { groupCount = 1, maxCommandsPerGroup = 1024, maxDrawVertices = 372, label = 'gpu-draw' } = {}) {
    this.backend = backend; this.groupCount = groupCount; this.maxCommandsPerGroup = maxCommandsPerGroup; this.maxDrawVertices = maxDrawVertices; this.label = label;
    this.commands = backend.createBuffer({ size: groupCount * maxCommandsPerGroup * GPU_COMMAND_BYTES, usage: ['storage', 'copy-dst', 'copy-src'], label: label + ':commands' });
    this.args = backend.createBuffer({ size: groupCount * 16, usage: ['storage', 'copy-dst', 'copy-src', 'indirect'], label: label + ':args' });
    this.stats = backend.createBuffer({ size: 32, usage: ['storage', 'copy-dst', 'copy-src'], label: label + ':stats' });
  }
  /** フレーム開始: counter=0、args=[vertexCount,0,0,0]。 */
  clear() {
    const d = this.backend.device;
    const args = new Uint32Array(this.groupCount * 4);
    for (let i = 0; i < this.groupCount; i++) args[i * 4] = this.maxDrawVertices;
    d.queue.writeBuffer(this.args.handle, 0, args);
    d.queue.writeBuffer(this.stats.handle, 0, new Uint32Array([0, 0, 0, 0, 0, this.groupCount, 0, 0]));
    return this;
  }
  _read(resource, size, offset = 0) {
    const device = this.backend.device, staging = device.createBuffer({ size: Math.max(4, size), usage: U().MAP_READ | U().COPY_DST, label: this.label + ':readback' });
    const encoder = device.createCommandEncoder({ label: this.label + ':readback' });
    encoder.copyBufferToBuffer(resource.handle, offset, staging, 0, size);
    device.queue.submit([encoder.finish()]);
    return (async () => {
      try {
        try { await staging.mapAsync(typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1); }
        catch (e) { if (e && e.name === 'AbortError') throw new MassiveEngineError('読み戻し中に GPU デバイスが失われました。', 'E_DEVICE_LOST'); throw e; }
        const out = new Uint8Array(staging.getMappedRange()).slice(); staging.unmap(); return out;
      } finally { try { staging.destroy(); } catch (_) { /* noop */ } }
    })();
  }
  async readStats() { const u = new Uint32Array((await this._read(this.stats, 32)).buffer); return { overflow: u[0], tested: u[1], visibleMeshlets: u[2], clustersVisible: u[3], lodSwitches: u[4], groupCount: u[5], occluded: u[6], visibleTriangles: u[7] }; }
  async readArgs(group = 0) { const u = new Uint32Array((await this._read(this.args, 16, group * 16)).buffer); return { vertexCount: u[0], instanceCount: u[1], firstVertex: u[2], firstInstance: u[3] }; }
  async readAllArgs() { const u = new Uint32Array((await this._read(this.args, this.groupCount * 16)).buffer); return Array.from({ length: this.groupCount }, (_, i) => ({ vertexCount: u[i * 4], instanceCount: u[i * 4 + 1], firstVertex: u[i * 4 + 2], firstInstance: u[i * 4 + 3] })); }
  async readCommands(group = 0, count = null) { const n = count === null ? (await this.readArgs(group)).instanceCount : count; if (!n) return new Uint32Array(0); const u = new Uint32Array((await this._read(this.commands, n * GPU_COMMAND_BYTES, group * this.maxCommandsPerGroup * GPU_COMMAND_BYTES)).buffer); return u.subarray(0, n * 4); }
  get bytes() { return this.commands.bytes + this.args.bytes + this.stats.bytes; }
  dispose() { for (const b of [this.commands, this.args, this.stats]) if (b) b.dispose(); this.commands = this.args = this.stats = null; }
}

/* ================================================================ Visibility */
export class GPUVisibilityBuffer {
  constructor(backend, objectCount = 0) {
    this.backend = backend; this.capacity = 0; this.meshLod = null;
    if (objectCount) this.ensure(objectCount);
  }
  ensure(n) {
    if (this.meshLod && n <= this.capacity) return false;
    if (this.meshLod) this.meshLod.dispose();
    this.capacity = Math.max(16, n);
    this.meshLod = this.backend.createBuffer({ size: this.capacity * 4, usage: ['storage', 'copy-dst', 'copy-src'], label: 'gpu-mesh-lod' });
    // meshLod は 0 で初期化（最初の selectLod が正しく上書きする）
    this.backend.device.queue.writeBuffer(this.meshLod.handle, 0, new Uint32Array(this.capacity));
    return true;
  }
  async readMeshLod(objectCount) { const d = await readback(this.backend, this.meshLod, objectCount * 4); return new Uint32Array(d.buffer); }
  get bytes() { return this.meshLod ? this.meshLod.bytes : 0; }
  dispose() { if (this.meshLod) this.meshLod.dispose(); this.meshLod = null; }
}
async function readback(backend, resource, size) {
  const device = backend.device, staging = device.createBuffer({ size: Math.max(4, size), usage: U().MAP_READ | U().COPY_DST });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(resource.handle, 0, staging, 0, size);
  device.queue.submit([encoder.finish()]);
  try { await staging.mapAsync(typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1); const out = new Uint8Array(staging.getMappedRange()).slice(); staging.unmap(); return out; }
  finally { try { staging.destroy(); } catch (_) { /* noop */ } }
}

/* ================================================================ Scene data */
export class GPUSceneData {
  constructor(backend) {
    this.backend = backend;
    this.blocks = new Map();          // MeshletHierarchy -> block
    this.objects = [];                // { block, world, materialGroup, flags, node, worldVersion }
    this.materials = [];              // [{ material, id }]
    this._materialIndex = new Map();   // material.id -> group
    this.meshletData = new GPUMeshletBuffer(backend);
    this.objectsGpu = new GPUObjectBuffer(backend);
    this.instancesGpu = new GPUInstanceBuffer(backend);
    this.visibility = new GPUVisibilityBuffer(backend);
    this.commands = null;
    this.commandLimit = 0;
    this.maxCommandsPerGroup = 0;
    this._committed = false;
    this._objectsDirty = true;
    this._blocksDirty = true;
    this.maxMeshletsPerObject = 1;
    this.maxTrianglesPerMeshlet = 1;
  }
  registerMaterial(material) {
    const id = material && material.id !== undefined ? material.id : 0;
    if (this._materialIndex.has(id)) return this._materialIndex.get(id);
    const group = this.materials.length;
    this.materials.push({ material, id }); this._materialIndex.set(id, group);
    return group;
  }
  addBlock(hierarchy, geometry) {
    if (!hierarchy || !geometry) throw new TypeError('GPUSceneData.addBlock: hierarchy と geometry が必要です。');
    if (this.blocks.has(hierarchy)) return this.blocks.get(hierarchy);
    const lodLevels = hierarchy.lodLevels || [];
    const block = {
      id: this.blocks.size, hierarchy, geometry,
      meshletBase: 0, clusterBase: 0, attributeVertexBase: 0, meshletVertexBase: 0, triangleWordBase: 0,
      lodCount: Math.max(1, lodLevels.length),
      lodMeshletStart: [0, 0, 0, 0], lodMeshletCount: [0, 0, 0, 0], lodClusterStart: [0, 0, 0, 0], lodDistances: [0, 0, 0, 0],
      hasUv: !!geometry.uvs, hasColor: !!geometry.colors
    };
    for (let i = 0; i < Math.min(4, lodLevels.length); i++) {
      const l = lodLevels[i];
      block.lodMeshletStart[i] = l.meshletStart; block.lodMeshletCount[i] = l.meshletCount; block.lodClusterStart[i] = l.clusterStart;
      block.lodDistances[i] = Number.isFinite(l.maxDistance) ? l.maxDistance : 1e9;
    }
    const maxLodMeshlets = Math.max(...block.lodMeshletCount, 1);
    if (maxLodMeshlets > this.maxMeshletsPerObject) this.maxMeshletsPerObject = maxLodMeshlets;
    if (hierarchy.maxTrianglesPerMeshlet > this.maxTrianglesPerMeshlet) this.maxTrianglesPerMeshlet = hierarchy.maxTrianglesPerMeshlet;
    this.blocks.set(hierarchy, block); this._blocksDirty = true;
    return block;
  }
  addInstances(hierarchy, matrices, { material = null, world = null } = {}) {
    const block = this.blocks.get(hierarchy);
    if (!block) throw new MassiveEngineError('GPUSceneData.addInstances: 先に addBlock / addMesh で Hierarchy を登録してください。', 'E_GPU_DRIVEN_SCENE');
    if (!matrices || !matrices.length) throw new TypeError('GPUSceneData.addInstances: matrices が必要です。');
    const group = material ? this.registerMaterial(material) : 0;
    const n = matrices.length / 16, first = this.objects.length;
    for (let i = 0; i < n; i++) {
      const w = world ? world.slice() : Array.from(matrices.subarray(i * 16, i * 16 + 16));
      this.objects.push({ block, world: Float32Array.from(w), materialGroup: group, flags: (block.hasUv ? 1 : 0) | (block.hasColor ? 2 : 0) | (material && material.doubleSided ? 4 : 0), node: null, worldVersion: -1 });
    }
    this._objectsDirty = true;
    return { first, count: n };
  }
  addMesh(mesh, hierarchy) {
    if (!mesh || !mesh.geometry) throw new TypeError('GPUSceneData.addMesh: Mesh が必要です。');
    const block = this.addBlock(hierarchy, mesh.geometry);
    mesh.updateWorldMatrix();
    const group = this.registerMaterial(mesh.material);
    const index = this.objects.length;
    this.objects.push({ block, world: Float32Array.from(mesh._world), materialGroup: group, flags: (block.hasUv ? 1 : 0) | (block.hasColor ? 2 : 0) | (mesh.material && mesh.material.doubleSided ? 4 : 0), node: mesh, worldVersion: mesh._worldVersion });
    this._objectsDirty = true;
    return index;
  }
  /** 動的 Object の Transform だけを差分更新する（全データは送らない）。 */
  update() {
    let updated = 0;
    for (let i = 0; i < this.objects.length; i++) {
      const o = this.objects[i];
      if (!o.node) continue;
      // updateWorldMatrix() は毎回 _worldVersion を進めるため、実際の行列値を比較して差分更新する。
      o.node.updateWorldMatrix();
      let changed = false;
      for (let k = 0; k < 16; k++) if (o.node._world[k] !== o.world[k]) { changed = true; break; }
      if (changed) {
        for (let k = 0; k < 16; k++) o.world[k] = o.node._world[k];
        if (this._committed) this.instancesGpu.upload(o.world, i * 64);
        updated++;
      }
    }
    return updated;
  }
  commit() {
    if (!this.objects.length) return this;
    if (!this.backend.computeSupported) return this; // WebGL2: GPU Driven の GPU リソースは作らない
    if (this._blocksDirty) { this.meshletData.rebuild(Array.from(this.blocks.values())); this._blocksDirty = false; this._objectsDirty = true; }
    const n = this.objects.length;
    this.objectsGpu._ensure(n); this.instancesGpu._ensure(n); this.visibility.ensure(n);
    let maxCommands = Math.min(1 << 20, Math.max(1024, n * this.maxMeshletsPerObject));
    if (this.commandLimit > 0) maxCommands = Math.min(maxCommands, this.commandLimit);
    maxCommands = Math.max(16, Math.ceil(maxCommands / 16) * 16);
    const groups = Math.max(1, this.materials.length);
    if (!this.commands || this.commands.groupCount !== groups || this.commands.maxCommandsPerGroup !== maxCommands || this.commands.maxDrawVertices !== this.maxTrianglesPerMeshlet * 3) {
      if (this.commands) this.commands.dispose();
      this.commands = new GPUDrawCommandBuffer(this.backend, { groupCount: groups, maxCommandsPerGroup: maxCommands, maxDrawVertices: this.maxTrianglesPerMeshlet * 3, label: 'gpu-driven' });
      this.maxCommandsPerGroup = maxCommands;
    }
    const objBytes = new Uint8Array(n * GPU_OBJECT_BYTES), instBytes = new Float32Array(n * 16);
    for (let i = 0; i < n; i++) {
      const o = this.objects[i], u = new Uint32Array(objBytes.buffer, i * GPU_OBJECT_BYTES, 28), f = new Float32Array(objBytes.buffer, i * GPU_OBJECT_BYTES, 28);
      u[0] = o.block.id; u[1] = o.materialGroup; u[2] = i; u[3] = o.flags;
      u[4] = o.block.meshletBase; u[5] = o.block.clusterBase; u[6] = o.block.attributeVertexBase; u[7] = o.block.meshletVertexBase;
      u[8] = o.block.triangleWordBase; u[9] = o.block.lodCount; u[10] = 0; u[11] = 0;
      for (let j = 0; j < 4; j++) { u[12 + j] = o.block.lodMeshletStart[j]; u[16 + j] = o.block.lodMeshletCount[j]; u[20 + j] = o.block.lodClusterStart[j]; f[24 + j] = o.block.lodDistances[j]; }
      instBytes.set(o.world, i * 16);
    }
    this.objectsGpu.upload(objBytes); this.instancesGpu.upload(instBytes);
    this._objectsDirty = false; this._committed = true;
    return this;
  }
  get objectCount() { return this.objects.length; }
  get groupCount() { return Math.max(1, this.materials.length); }
  get stats() {
    const lodMeshlets = this.objects.reduce((a, o) => a + o.block.lodMeshletCount[0], 0);
    return {
      objects: this.objects.length, groups: this.groupCount, blocks: this.blocks.size,
      meshlets: this.meshletData.stats.meshlets, clusters: this.meshletData.stats.clusters,
      triangles: this.meshletData.stats.triangles, sourceVertices: this.meshletData.stats.vertices,
      maxMeshletsPerObject: this.maxMeshletsPerObject, maxTrianglesPerMeshlet: this.maxTrianglesPerMeshlet,
      maxCommandsPerGroup: this.maxCommandsPerGroup, lod0Meshlets: lodMeshlets,
      memoryBytes: this.meshletData.bytes + this.objectsGpu.bytes + this.instancesGpu.bytes + this.visibility.bytes + (this.commands ? this.commands.bytes : 0)
    };
  }
  dispose() {
    this.meshletData.dispose(); this.objectsGpu.dispose(); this.instancesGpu.dispose(); this.visibility.dispose();
    if (this.commands) this.commands.dispose();
    this.commands = null; this.blocks.clear(); this.objects = []; this.materials = []; this._materialIndex.clear();
    return true;
  }
}

/* ================================================================ Manager */
export class GPUDrivenManager {
  constructor(engine) {
    this.engine = engine;
    this.mode = 'auto';
    this.options = { frustum: true, occlusion: true, normalCone: true, lod: true, indirect: true };
    this.autoThreshold = GPU_DRIVEN_AUTO_THRESHOLD;
    this.scene = null;
    this.disposed = false;
    this._ready = null;
    this.last = null;
  }
  get supported() { const r = this.engine && this.engine.renderer; return !!(r && r.computeSupported); }
  get rendererIntegrated() { return this.supported; }
  get effectiveMode() {
    if (!this.supported) return 'cpu';
    if (this.mode === 'gpu') return 'gpu';
    if (this.mode === 'auto') return (this.scene && this.scene.objectCount >= this.autoThreshold) ? 'gpu' : 'cpu';
    return 'cpu';
  }
  async initialize() {
    if (this.disposed) throw new MassiveEngineError('GPUDrivenManager は破棄済みです。', 'E_DISPOSED');
    const r = this.engine && this.engine.renderer;
    if (!r) throw new MassiveEngineError('レンダラがありません。', 'E_BACKEND_NOT_READY');
    if (!this.scene) this.scene = new GPUSceneData(r);
    if (r._setGPUDriven) r._setGPUDriven(this);
    if (r.prepareGPUDrivenSupport) { this._ready = r.prepareGPUDrivenSupport(); await this._ready; }
    if (this.options.occlusion !== false && typeof r.prepareHZB === 'function') await r.prepareHZB();
    return this;
  }
  async ready() { if (this._ready) await this._ready; return this; }
  addMesh(mesh, hierarchy) { this._assertScene(); return this.scene.addMesh(mesh, hierarchy); }
  addBlock(hierarchy, geometry) { this._assertScene(); return this.scene.addBlock(hierarchy, geometry); }
  addInstances(hierarchy, matrices, options) { this._assertScene(); return this.scene.addInstances(hierarchy, matrices, options); }
  registerMaterial(material) { this._assertScene(); return this.scene.registerMaterial(material); }
  commit() { this._assertScene(); if (this.commandLimit) this.scene.commandLimit = this.commandLimit; this.scene.commit(); return this; }
  /** Scene を作り直す（古い GPU バッファと Renderer 側キャッシュを破棄）。 */
  reset() {
    if (this.scene) { this.scene.dispose(); this.scene = null; }
    const r = this.engine && this.engine.renderer;
    if (r && r._resetGPUDrivenCache) r._resetGPUDrivenCache();
    this.last = null;
    return this;
  }
  setMode(mode) { if (!GPU_DRIVEN_MODES.includes(mode)) throw new RangeError('GPUDrivenManager.setMode: ' + mode + ' は未対応です。'); this.mode = mode; return this; }
  setOptions(options = {}) {
    Object.assign(this.options, options);
    const r = this.engine && this.engine.renderer;
    if (options.occlusion && r && typeof r.prepareHZB === 'function') this._hzbReady = r.prepareHZB().catch(() => null);
    return this;
  }
  setCommandLimit(n) { if (!Number.isInteger(n) || n < 1) throw new RangeError('setCommandLimit: 1 以上の整数が必要です。'); if (this.scene) this.scene.commandLimit = n; this.commandLimit = n; return this; }
  async readStats() {
    if (!this.scene || !this.scene.commands) return null;
    const cmd = this.scene.commands;
    const [st, args, lods] = await Promise.all([cmd.readStats(), cmd.readAllArgs(), this.scene.visibility.readMeshLod(this.scene.objectCount)]);
    this.last = { ...st, args, lods: Array.from(lods), stats: this.scene.stats };
    return this.last;
  }
  _assertScene() { if (this.disposed) throw new MassiveEngineError('GPUDrivenManager は破棄済みです。', 'E_DISPOSED'); if (!this.scene) throw new MassiveEngineError('GPUDrivenManager は未初期化です。await engine.gpuDriven.initialize() を呼んでください。', 'E_BACKEND_NOT_READY'); }
  dispose() { if (this.disposed) return false; this.disposed = true; if (this.scene) { this.scene.dispose(); this.scene = null; } const r = this.engine && this.engine.renderer; if (r && r._clearGPUDriven) r._clearGPUDriven(); return true; }
}

/** CPU フォールバック: GPU と同じ規則で Object × Meshlet を判定し Draw Command を作る。 */
export function generateDrawCommandsCPU(scene, { frustum = null, cameraPosition = [0, 0, 0], normalCone = true, hzb = null, viewProjection = null, margin = 0.5, bias = 0.0005, screenLimit = 0.4, selectedLods = null, maxCommandsPerGroup = 0 } = {}) {
  const commands = [], perObject = [], groups = new Array(scene.groupCount).fill(0);
  const packed = maxCommandsPerGroup > 0 ? new Uint32Array(scene.groupCount * maxCommandsPerGroup * 4) : null;
  let tested = 0, coneCulled = 0, culled = 0, occluded = 0, triangles = 0;
  for (let oi = 0; oi < scene.objects.length; oi++) {
    const o = scene.objects[oi];
    const lod = selectedLods ? selectedLods[oi] : 0;
    const start = o.block.lodMeshletStart[lod], count = o.block.lodMeshletCount[lod];
    perObject.push(0);
    const sub = {
      meshlets: o.block.hierarchy.meshlets.slice(start, start + count),
      clusters: o.block.hierarchy.clusters
    };
    // CPU 参照は P4-B の cullMeshletsCPU と同じ規則を、Object のワールド行列付きで実行
    const local = { meshlets: sub.meshlets, clusters: sub.clusters, lodLevels: o.block.hierarchy.lodLevels };
    const r = cullMeshletsCPU(local, { frustum, cameraPosition, selectedLod: lod, normalCone, doubleSided: false, hzb, viewProjection, world: o.world, margin, bias, screenLimit });
    tested += count; culled += r.stats.culled; occluded += r.stats.occluded; coneCulled += r.stats.coneCulled;
    for (const mi of r.visibleMeshlets) {
      const globalMeshlet = o.block.meshletBase + start + mi;
      if (packed) {
        const idx = groups[o.materialGroup];
        if (idx < maxCommandsPerGroup) { const b = (o.materialGroup * maxCommandsPerGroup + idx) * 4; packed[b] = oi; packed[b + 1] = globalMeshlet; packed[b + 2] = o.materialGroup; packed[b + 3] = lod; }
      } else {
        commands.push(oi, globalMeshlet, o.materialGroup, lod);
      }
      groups[o.materialGroup]++; perObject[oi]++;
      triangles += o.block.hierarchy.meshlets[start + mi].triangleCount;
    }
  }
  return { commands: Uint32Array.from(commands), packedCommands: packed, groupCounts: groups, perObject, stats: { tested, culled, occluded, coneCulled, triangles, visible: perObject.reduce((a, b) => a + b, 0), objects: scene.objects.length } };
}

/* ================================================================ Pipeline facade */
/**
 * GPU Driven の Compute パイプラインを準備・エンコードするファサード。
 * 実体は WebGPUBackend が所有する（P3-A Compute Pipeline キャッシュを共有）。
 */
export class GPUDrivenPipeline {
  constructor(backend) {
    if (!backend) throw new TypeError('GPUDrivenPipeline: WebGPU バックエンドが必要です。');
    this.backend = backend;
  }
  async initialize() { await this.backend.prepareGPUDrivenSupport(); return this; }
  get ready() { return !!this.backend._gpuDrivenPipelines; }
  /** RenderPass の前に LOD 選択 + カリング/コマンド生成をエンコードする。 */
  encode(encoder, camera) { return this.backend._prepareGPUDriven(encoder, camera); }
}
