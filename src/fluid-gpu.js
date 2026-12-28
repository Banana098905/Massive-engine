/*
 * GPU SPH Fluid Solver（P5-J）。
 *
 * WebGPU Compute で Particle Prediction / Spatial Hash Neighbor Search / Density /
 * Pressure / Pressure Force / Viscosity / Gravity / Integration / Boundary を実行する。
 *
 * 競合対策: 近傍探索は「セルへ挿入 → 各粒子が 27 セルを走査」する読み取り専用方式。
 * 密度・力・積分は粒子ごとに独立して書き込む（同じ粒子を複数 invocation が更新しない）。
 * セルバケットの容量超過は stats に記録し、FluidWorld はそのフレームを CPU で再実行する。
 *
 * CPU: Neighbor Grid のクリア、統計 readback、描画用 state readback、CPU Solver フォールバック。
 */
import { MassiveEngineError } from './util.js';

export const FLUID_GPU_WORKGROUP = 64;
export const FLUID_GPU_PARTICLE_BYTES = 80; // 5 vec4

export function fluidSPHShader(workgroupSize = FLUID_GPU_WORKGROUP) {
  return `
struct Particle {
  position: vec4f,   // xyz, radius
  prev: vec4f,
  velocity: vec4f,
  density: vec4f,    // x=density, y=pressure, z=neighbors, w=speed
  force: vec4f,
};
struct Params {
  kernel: vec4f,     // x=h, y=h2, z=poly6K, w=spikyK
  material: vec4f,   // x=restDensity, y=stiffness, z=viscosity, w=surfaceTension
  gravity: vec4f,    // xyz, w=dt
  counts: vec4u,     // x=particleCount, y=bucketCount, z=bucketCapacity, w=flags
  grid: vec4f,       // x=cellSize, y=maxCoord, z=damping, w=maxSpeed
  boxMin: vec4f,
  boxMax: vec4f,
  bounds: vec4f,     // x=groundY, y=groundEnabled, z=restitution, w=friction
  reserved0: vec4f,
  reserved1: vec4f,
  reserved2: vec4f,
  reserved3: vec4f,
};
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> particles: array<Particle>;
@group(0) @binding(2) var<storage, read_write> cellCounts: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> cellEntries: array<u32>;
@group(0) @binding(4) var<storage, read_write> stats: array<atomic<u32>>;

fn hashCell(c: vec3i) -> u32 {
  return ((u32(c.x) * 73856093u) ^ (u32(c.y) * 19349663u) ^ (u32(c.z) * 83492791u)) % params.counts.y;
}
fn cellOf(p: vec3f) -> vec3i { return vec3i(floor(p / params.grid.x)); }
fn clamped(c: vec3i) -> vec3i { let m = i32(params.grid.y); return clamp(c, vec3i(-m), vec3i(m)); }
fn poly6(r2: f32) -> f32 { let h2 = params.kernel.y; if (r2 >= h2) { return 0.0; } let d = h2 - r2; return params.kernel.z * d * d * d; }
fn spikyGrad(r: f32) -> f32 { if (r <= 1e-9 || r >= params.kernel.x) { return 0.0; } let d = params.kernel.x - r; return params.kernel.w * d * d / r; }
fn viscLap(r: f32) -> f32 { if (r >= params.kernel.x) { return 0.0; } return 45.0 / (3.14159265 * pow(params.kernel.x, 6.0)) * (params.kernel.x - r); }

@compute @workgroup_size(${workgroupSize})
fn buildCells(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.x) { return; }
  let c = clamped(cellOf(particles[i].position.xyz));
  let h = hashCell(c);
  let slot = atomicAdd(&cellCounts[h], 1u);
  if (slot < params.counts.z) { cellEntries[h * params.counts.z + slot] = i; }
  else { atomicAdd(&stats[0], 1u); }
}
@compute @workgroup_size(${workgroupSize})
fn densityPressure(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.x) { return; }
  var p = particles[i];
  let ci = clamped(cellOf(p.position.xyz));
  var rho = poly6(0.0);
  var neigh = 0u;
  for (var x = -1; x <= 1; x++) {
    for (var y = -1; y <= 1; y++) {
      for (var z = -1; z <= 1; z++) {
        let h = hashCell(clamped(ci + vec3i(x, y, z)));
        let cnt = min(atomicLoad(&cellCounts[h]), params.counts.z);
        for (var s = 0u; s < cnt; s++) {
          let j = cellEntries[h * params.counts.z + s];
          if (j == i) { continue; }
          let d = p.position.xyz - particles[j].position.xyz;
          let r2 = dot(d, d);
          if (r2 < params.kernel.y) { rho += poly6(r2); neigh++; }
        }
      }
    }
  }
  p.density = vec4f(rho, max(0.0, params.material.y * (rho - params.material.x)), f32(neigh), 0.0);
  particles[i] = p;
  atomicAdd(&stats[1], neigh);
  atomicMax(&stats[2], neigh);
}
@compute @workgroup_size(${workgroupSize})
fn forces(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.x) { return; }
  var p = particles[i];
  let ci = clamped(cellOf(p.position.xyz));
  var f = params.gravity.xyz;
  for (var x = -1; x <= 1; x++) {
    for (var y = -1; y <= 1; y++) {
      for (var z = -1; z <= 1; z++) {
        let h = hashCell(clamped(ci + vec3i(x, y, z)));
        let cnt = min(atomicLoad(&cellCounts[h]), params.counts.z);
        for (var s = 0u; s < cnt; s++) {
          let j = cellEntries[h * params.counts.z + s];
          if (j == i) { continue; }
          let q = particles[j];
          let d = p.position.xyz - q.position.xyz;
          let r2 = dot(d, d);
          if (r2 >= params.kernel.y) { continue; }
          let r = sqrt(r2);
          let gw = spikyGrad(r);
          let pf = -(p.density.y + q.density.y) / (2.0 * max(1e-6, q.density.x)) * gw;
          f += pf * d;
          let lw = viscLap(r) * params.material.z / max(1e-6, q.density.x);
          f += lw * (q.velocity.xyz - p.velocity.xyz);
          let cw = poly6(r2) * params.material.w;
          f -= cw * d;
        }
      }
    }
  }
  let fl = length(f);
  let maxF = 1e6;
  if (fl > maxF) { f *= maxF / fl; }
  p.force = vec4f(f, 0.0);
  particles[i] = p;
}
@compute @workgroup_size(${workgroupSize})
fn integrate(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.x) { return; }
  var p = particles[i];
  let h = params.gravity.w;
  var v = p.velocity.xyz + p.force.xyz * h;
  v *= max(0.0, 1.0 - params.grid.z * h);
  let sp = length(v);
  if (sp > params.grid.w) { v *= params.grid.w / sp; }
  var pos = p.position.xyz + v * h;
  let r = p.position.w;
  // Box container
  if ((params.counts.w & 2u) != 0u) {
    for (var k = 0; k < 3; k++) {
      if (pos[k] < params.boxMin[k] + r) { pos[k] = params.boxMin[k] + r; if (v[k] < 0.0) { v[k] = -v[k] * params.bounds.z; } }
      else if (pos[k] > params.boxMax[k] - r) { pos[k] = params.boxMax[k] - r; if (v[k] > 0.0) { v[k] = -v[k] * params.bounds.z; } }
    }
  }
  // Ground plane
  if ((params.counts.w & 1u) != 0u && pos.y < params.bounds.x + r) {
    pos.y = params.bounds.x + r;
    if (v.y < 0.0) { v.y = -v.y * params.bounds.z; }
    v.x *= 1.0 - params.bounds.w;
    v.z *= 1.0 - params.bounds.w;
  }
  p.prev = p.position;
  p.position = vec4f(pos, r);
  p.velocity = vec4f(v, 0.0);
  p.density = vec4f(p.density.x, p.density.y, p.density.z, length(v));
  particles[i] = p;
}
`;
}

const U = () => (typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage : {});

export class GPUSPHFluid {
  constructor(backend, fluidWorld, { workgroupSize = FLUID_GPU_WORKGROUP, bucketCount = 8192, bucketCapacity = 64, maxCoord = 512, cellSize = 0 } = {}) {
    if (!backend || !backend.device) throw new TypeError('GPUSPHFluid: WebGPU バックエンドが必要です。');
    if (!fluidWorld) throw new TypeError('GPUSPHFluid: FluidWorld が必要です。');
    this.backend = backend; this.fluid = fluidWorld; this.workgroupSize = workgroupSize;
    this.bucketCount = bucketCount; this.bucketCapacity = bucketCapacity; this.maxCoord = maxCoord;
    this.cellSize = cellSize || fluidWorld.solver.h;
    this.particleBuffer = null; this.paramsBuffer = null; this.cellCounts = null; this.cellEntries = null; this.statsBuffer = null;
    this.pipelines = {}; this.bindGroups = {};
    this._zeroBuckets = new Uint32Array(bucketCount); this._zeroStats = new Uint32Array(4);
    this.uploadedCount = 0; this.dirty = false; this._uploadScratch = null;
    this.stats = { passes: 0, particles: 0, overflowCells: 0, avgNeighbors: 0, maxNeighbors: 0, readbackBytes: 0 };
  }
  async initialize() {
    const b = this.backend, f = this.fluid, n = f.count;
    if (n < 1) throw new MassiveEngineError('GPUSPHFluid: 粒子がありません。', 'E_FLUID_EMPTY');
    const data = new Float32Array(f.capacity * 20);
    for (let i = 0; i < f.count; i++) {
      const o = i * 20, p = i * 3;
      data[o] = f.positions[p]; data[o + 1] = f.positions[p + 1]; data[o + 2] = f.positions[p + 2]; data[o + 3] = f.material.particleRadius;
      data[o + 4] = f.positions[p]; data[o + 5] = f.positions[p + 1]; data[o + 6] = f.positions[p + 2];
      data[o + 8] = f.velocities[p]; data[o + 9] = f.velocities[p + 1]; data[o + 10] = f.velocities[p + 2];
    }
    this.particleBuffer = b.createBuffer({ data, usage: ['storage', 'copy-src', 'copy-dst'], label: 'sph-particles' });
    this.uploadedCount = n; this.dirty = false;
    this.cellCounts = b.createBuffer({ size: this.bucketCount * 4, usage: ['storage', 'copy-dst', 'copy-src'], label: 'sph-cells' });
    this.cellEntries = b.createBuffer({ size: this.bucketCount * this.bucketCapacity * 4, usage: ['storage', 'copy-dst', 'copy-src'], label: 'sph-entries' });
    this.statsBuffer = b.createBuffer({ size: 16, usage: ['storage', 'copy-dst', 'copy-src'], label: 'sph-stats' });
    this.paramsBuffer = b.createBuffer({ size: 192, usage: ['uniform', 'copy-dst', 'copy-src'], label: 'sph-params' });
    const code = fluidSPHShader(this.workgroupSize), wg = [this.workgroupSize, 1, 1];
    for (const entry of ['buildCells', 'densityPressure', 'forces', 'integrate']) this.pipelines[entry] = await b.createComputePipeline({ code, entryPoint: entry, workgroupSize: wg, label: 'sph-' + entry });
    const R = (binding, resource) => ({ binding, resource });
    this.bindGroups.buildCells = this.pipelines.buildCells.createBindGroup([R(0, this.paramsBuffer), R(1, this.particleBuffer), R(2, this.cellCounts), R(3, this.cellEntries), R(4, this.statsBuffer)]);
    this.bindGroups.densityPressure = this.pipelines.densityPressure.createBindGroup([R(0, this.paramsBuffer), R(1, this.particleBuffer), R(2, this.cellCounts), R(3, this.cellEntries), R(4, this.statsBuffer)]);
    this.bindGroups.forces = this.pipelines.forces.createBindGroup([R(0, this.paramsBuffer), R(1, this.particleBuffer), R(2, this.cellCounts), R(3, this.cellEntries)]); // forces は stats を静的に使わない
    this.bindGroups.integrate = this.pipelines.integrate.createBindGroup([R(0, this.paramsBuffer), R(1, this.particleBuffer)]);
    return this;
  }
  _writeParams(h) {
    const f = this.fluid, m = f.material, s = f.solver, ab = new ArrayBuffer(192), fv = new Float32Array(ab), uv = new Uint32Array(ab);
    const H = s.h;
    fv[0] = H; fv[1] = H * H; fv[2] = 315 / (64 * Math.PI * Math.pow(H, 9)); fv[3] = -45 / (Math.PI * Math.pow(H, 6));
    fv[4] = m.restDensity; fv[5] = m.pressure; fv[6] = m.viscosity; fv[7] = m.surfaceTension;
    fv[8] = f.field.gravity[0]; fv[9] = f.field.gravity[1]; fv[10] = f.field.gravity[2]; fv[11] = h;
    uv[12] = f.count; uv[13] = this.bucketCount; uv[14] = this.bucketCapacity; uv[15] = (f.groundEnabled ? 1 : 0) | (f.boxEnabled ? 2 : 0);
    fv[16] = this.cellSize; fv[17] = this.maxCoord; fv[18] = m.damping; fv[19] = 5000;
    fv[20] = f.boxMin[0]; fv[21] = f.boxMin[1]; fv[22] = f.boxMin[2]; fv[23] = 0;
    fv[24] = f.boxMax[0]; fv[25] = f.boxMax[1]; fv[26] = f.boxMax[2]; fv[27] = 0;
    // 境界の反発・摩擦は FluidBoundary が持つ（FluidMaterial には無い）。
    // GPU は box / ground を 1 つのスカラー対で扱うため、有効な境界の値を代表として使う（制限は docs に記載）。
    const boxB = f.boundaries.find(b => b.type === 'box'), planeB = f.boundaries.find(b => b.type === 'plane');
    const bound = (f.boxEnabled && boxB) || (f.groundEnabled && planeB) || null;
    fv[28] = f.groundY; fv[29] = f.groundEnabled ? 1 : 0; fv[30] = bound ? bound.restitution : 0; fv[31] = bound ? bound.friction : 0;
    this.backend.device.queue.writeBuffer(this.paramsBuffer.handle, 0, ab);
  }
  /** 粒子状態を GPU バッファへ（再）アップロードする。粒子の追加・削除・clear 後に必要。 */
  upload() {
    const f = this.fluid, n = f.count;
    if (!this.particleBuffer) throw new MassiveEngineError('GPUSPHFluid: initialize() が先に必要です。', 'E_FLUID_NOT_INITIALIZED');
    if (n < 0 || n > f.capacity) throw new MassiveEngineError('GPUSPHFluid.upload: 粒子数が容量外です。', 'E_FLUID_CAPACITY');
    if (n < 1) { this.uploadedCount = 0; this.dirty = false; return 0; }
    const floats = f.capacity * 20;
    if (!this._uploadScratch || this._uploadScratch.length !== floats) this._uploadScratch = new Float32Array(floats);
    const data = this._uploadScratch; data.fill(0);
    for (let i = 0; i < n; i++) {
      const o = i * 20, p = i * 3;
      data[o] = f.positions[p]; data[o + 1] = f.positions[p + 1]; data[o + 2] = f.positions[p + 2]; data[o + 3] = f.material.particleRadius;
      data[o + 4] = f.positions[p]; data[o + 5] = f.positions[p + 1]; data[o + 6] = f.positions[p + 2];
      data[o + 8] = f.velocities[p]; data[o + 9] = f.velocities[p + 1]; data[o + 10] = f.velocities[p + 2];
    }
    this.backend.device.queue.writeBuffer(this.particleBuffer.handle, 0, data);
    this.uploadedCount = n; this.dirty = false;
    return n;
  }
  /** 粒子配列が変わったことを記録する（次の stepAsync で再アップロード）。 */
  markDirty() { this.dirty = true; return this; }
  /** CPU 側の粒子数・内容と GPU バッファの同期を保証する。 */
  ensureUploaded() { if (this.dirty || this.uploadedCount !== this.fluid.count) return this.upload(); return this.uploadedCount; }
  /**
   * substep を GPU で実行する。
   * passes を渡すとその Pass だけを実行する（E2E・切り分け用）。省略時は全 Pass。
   * Pass 名: 'buildCells' | 'densityPressure' | 'forces' | 'integrate'
   */
  step(h, passes = null) {
    const d = this.backend.device, n = this.fluid.count;
    const names = passes || ['buildCells', 'densityPressure', 'forces', 'integrate'];
    this._writeParams(h);
    if (names.includes('buildCells')) { d.queue.writeBuffer(this.cellCounts.handle, 0, this._zeroBuckets); d.queue.writeBuffer(this.statsBuffer.handle, 0, this._zeroStats); }
    const encoder = d.createCommandEncoder({ label: 'sph-step' });
    const run = (name, count) => { const pass = encoder.beginComputePass(); pass.setPipeline(this.pipelines[name].handle); pass.setBindGroup(0, this.bindGroups[name].handle); pass.dispatchWorkgroups(Math.max(1, Math.ceil(count / this.workgroupSize)), 1, 1); pass.end(); this.stats.passes++; };
    for (const name of names) run(name, n);
    d.queue.submit([encoder.finish()]);
    this.stats.particles = n;
    return this;
  }
  /** 開発用: 中間 Buffer を読み戻して原因を切り分ける（通常ループでは使わない）。 */
  async readDiagnostics() {
    const pb = new Uint32Array((await this.backend.readStorageBuffer(this.paramsBuffer, { offset: 0, size: 128 })).buffer);
    const pf = new Float32Array(pb.buffer);
    const cb = new Uint32Array((await this.backend.readStorageBuffer(this.cellCounts, { offset: 0, size: this.bucketCount * 4 })).buffer);
    let sum = 0, max = 0, nonZero = 0;
    for (const v of cb) { sum += v; if (v > max) max = v; if (v > 0) nonZero++; }
    const stats = await this.readStats();
    return { h: pf[0], h2: pf[1], poly6K: pf[2], particleCount: pb[12], bucketCount: pb[13], bucketCapacity: pb[14], cellSum: sum, cellMax: max, nonZeroCells: nonZero, stats };
  }
  async readStats() {
    const u = new Uint32Array((await this.backend.readStorageBuffer(this.statsBuffer, { offset: 0, size: 16 })).buffer);
    this.stats.overflowCells = u[0]; this.stats.avgNeighbors = this.stats.particles ? u[1] / this.stats.particles : 0; this.stats.maxNeighbors = u[2];
    return { overflowCells: u[0], avgNeighbors: this.stats.avgNeighbors, maxNeighbors: u[2] };
  }
  /** 粒子状態を CPU へ読み戻す（描画・統計用。シミュレーションループの最���化は未実装）。 */
  async readback() {
    const f = this.fluid, n = f.count;
    const data = await this.backend.readStorageBuffer(this.particleBuffer, { offset: 0, size: n * FLUID_GPU_PARTICLE_BYTES });
    const v = new Float32Array(data.buffer, data.byteOffset, n * 20);
    for (let i = 0; i < n; i++) {
      const o = i * 20, p = i * 3;
      f.buffer.positions[p] = v[o]; f.buffer.positions[p + 1] = v[o + 1]; f.buffer.positions[p + 2] = v[o + 2];
      f.buffer.velocities[p] = v[o + 8]; f.buffer.velocities[p + 1] = v[o + 9]; f.buffer.velocities[p + 2] = v[o + 10];
      f.buffer.densities[i] = v[o + 12]; f.buffer.pressures[i] = v[o + 13]; f.buffer.neighborCounts[i] = v[o + 14];
    }
    this.stats.readbackBytes += data.byteLength;
    return data.byteLength;
  }
  get bytes() { return (this.particleBuffer ? this.particleBuffer.bytes : 0) + (this.cellCounts ? this.cellCounts.bytes : 0) + (this.cellEntries ? this.cellEntries.bytes : 0) + (this.statsBuffer ? this.statsBuffer.bytes : 0) + (this.paramsBuffer ? this.paramsBuffer.bytes : 0); }
  dispose() {
    for (const r of [this.particleBuffer, this.cellCounts, this.cellEntries, this.statsBuffer, this.paramsBuffer]) if (r) r.dispose();
    for (const k of Object.keys(this.bindGroups)) if (this.bindGroups[k]) this.bindGroups[k].dispose();
    for (const k of Object.keys(this.pipelines)) if (this.pipelines[k]) this.pipelines[k].dispose();
    this.particleBuffer = this.cellCounts = this.cellEntries = this.statsBuffer = this.paramsBuffer = null;
    this.bindGroups = {}; this.pipelines = {}; this.uploadedCount = 0; this.dirty = false; this._uploadScratch = null;
    return true;
  }
}
