/*
 * GPU Fluid Simulation Foundation（P5-F）。
 *
 * SPH（Smoothed Particle Hydrodynamics）による流体基盤。
 * 近傍探索は Uniform Grid / Spatial Hash を再利用した実装。
 *
 * CPU SPH が基本。WebGPU では enableGPU() で GPU Compute の SPH ソルバ
 * （src/fluid-gpu.js、P5-J）を有効化でき、effectiveMode は 'gpu' になり得る。
 * 非対応環境・overflow 時は CPU へ戻し、effectiveMode='cpu' を明示する（GPU を偽装しない）。
 * なお FluidSimulationManager の effectiveMode getter は 'cpu' 固定のまま（挙動は変更していない）。
 *
 *   const fluid = engine.fluids.create({ maxParticles: 4096, material: { viscosity: 0.1 } });
 *   fluid.addBoundary({ type: 'box', min: [-2,0,-2], max: [2,4,2] });
 *   fluid.addEmitter({ position: [0,3,0], rate: 500, velocity: [0,-1,0] });
 *   fluid.step(dt);
 *   fluid.syncInstances(instancedMesh);
 */
import { MassiveEngineError, now } from './util.js';
import { FixedTimestep } from './timestep.js';
import { GPUSPHFluid } from './fluid-gpu.js';

export const FLUID_MODES = Object.freeze(['cpu']); // 定数は 'cpu' のみ。FluidWorld.enableGPU() は別途存在する（定数の更新は挙動変更のため未実施）
export const FLUID_DEFAULTS = Object.freeze({
  maxParticles: 4096, smoothingRadius: 0.25, particleRadius: 0.1, iterations: 1, substeps: 2,
  fixedTimeStep: 1 / 60, maxSubSteps: 4, gravity: [0, -9.81, 0], maxNeighbors: 64
});

export class FluidMaterial {
  constructor({ density = 1000, restDensity = 1000, viscosity = 0.08, pressure = 120, surfaceTension = 0.02, particleRadius = 0.1, stiffness = 1, damping = 0.01, temperature = 20 } = {}) {
    const chk = (v, n, min, max) => { if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new RangeError('FluidMaterial.' + n + ' は ' + min + '〜' + max + '。'); return v; };
    this.density = chk(density, 'density', 1e-6, 1e9); this.restDensity = chk(restDensity, 'restDensity', 1e-6, 1e9);
    this.viscosity = chk(viscosity, 'viscosity', 0, 1e6); this.pressure = chk(pressure, 'pressure', 0, 1e9);
    this.surfaceTension = chk(surfaceTension, 'surfaceTension', 0, 1e6); this.particleRadius = chk(particleRadius, 'particleRadius', 1e-4, 1e3);
    this.stiffness = chk(stiffness, 'stiffness', 0, 1e6); this.damping = chk(damping, 'damping', 0, 1); this.temperature = temperature;
  }
  clone() { return new FluidMaterial(this); }
}

export class FluidParticle {
  constructor(world, index) { this.world = world; this.index = index; }
  get position() { const o = this.index * 3; return [this.world.positions[o], this.world.positions[o + 1], this.world.positions[o + 2]]; }
  get velocity() { const o = this.index * 3; return [this.world.velocities[o], this.world.velocities[o + 1], this.world.velocities[o + 2]]; }
  get density() { return this.world.densities[this.index]; }
  get pressure() { return this.world.pressures[this.index]; }
  get neighbors() { return this.world.neighborCounts[this.index]; }
  get alive() { return this.index < this.world.count; }
}

/** Uniform Grid / Spatial Hash による近傍探索。 */
export class FluidGrid {
  constructor(cellSize = 0.25) { this.cellSize = cellSize; this.cells = new Map(); this.count = 0; this.queryCount = 0; }
  // ハッシュ衝突による重複・誤近傍を避けるため、座標の nested Map で厳密に管理する。
  build(positions, count) {
    this.cells.clear(); this.count = count; this._cellCount = 0; const inv = 1 / this.cellSize;
    for (let i = 0; i < count; i++) {
      const o = i * 3, x = Math.floor(positions[o] * inv), y = Math.floor(positions[o + 1] * inv), z = Math.floor(positions[o + 2] * inv);
      let mx = this.cells.get(x); if (!mx) this.cells.set(x, mx = new Map());
      let my = mx.get(y); if (!my) mx.set(y, my = new Map());
      let a = my.get(z); if (!a) { my.set(z, a = []); this._cellCount++; }
      a.push(i);
    }
    return this;
  }
  _cell(x, y, z) { const mx = this.cells.get(x); if (!mx) return undefined; const my = mx.get(y); return my ? my.get(z) : undefined; }
  /** i の近傍（自分以外）を out に書き込み、件数を返す。 */
  query(i, positions, maxNeighbors, out) {
    const inv = 1 / this.cellSize, o = i * 3, cx = Math.floor(positions[o] * inv), cy = Math.floor(positions[o + 1] * inv), cz = Math.floor(positions[o + 2] * inv);
    let n = 0;
    for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) for (let z = cz - 1; z <= cz + 1; z++) {
      const a = this._cell(x, y, z); if (!a) continue;
      for (const j of a) { if (j === i) continue; if (n >= maxNeighbors) { this.queryCount++; return n; } out[n++] = j; }
    }
    this.queryCount++;
    return n;
  }
  get cellCount() { return this._cellCount || 0; }
}

export class FluidBoundary {
  constructor({ type = 'plane', y = 0, min = [-1, -1, -1], max = [1, 1, 1], center = [0, 0, 0], radius = 1, restitution = 0, friction = 0.2 } = {}) {
    if (!['plane', 'box', 'sphere'].includes(type)) throw new RangeError("FluidBoundary: type は 'plane' | 'box' | 'sphere'。");
    this.type = type; this.y = y; this.min = Array.from(min); this.max = Array.from(max); this.center = Array.from(center); this.radius = radius;
    this.restitution = restitution; this.friction = friction;
  }
}
export class FluidCollider extends FluidBoundary { constructor(o = {}) { super(o); this.kind = o.kind || 'static'; } }
export class FluidEmitter {
  constructor({ position = [0, 0, 0], rate = 100, velocity = [0, 0, 0], radius = 0.2, max = 4096, enabled = true } = {}) { this.position = Array.from(position); this.rate = rate; this.velocity = Array.from(velocity); this.radius = radius; this.max = max; this.enabled = enabled; this.acc = 0; this.emitted = 0; }
}
export class FluidField {
  constructor({ gravity = [0, -9.81, 0], wind = [0, 0, 0], damping = 0 } = {}) { this.gravity = Array.from(gravity); this.wind = Array.from(wind); this.damping = damping; }
}
export class FluidBuffer {
  constructor(capacity) { this.capacity = capacity; this.positions = new Float32Array(capacity * 3); this.velocities = new Float32Array(capacity * 3); this.forces = new Float32Array(capacity * 3); this.densities = new Float32Array(capacity); this.pressures = new Float32Array(capacity); this.neighborCounts = new Uint16Array(capacity); }
  get bytes() { return this.positions.byteLength + this.velocities.byteLength + this.forces.byteLength + this.densities.byteLength + this.pressures.byteLength + this.neighborCounts.byteLength; }
}

/** SPH ソルバ（CPU）。 */
export class FluidSolver {
  constructor({ material = new FluidMaterial(), smoothingRadius = 0.25, maxNeighbors = 64, iterations = 1, substeps = 2, fixedTimeStep = 1 / 60, maxSubSteps = 4 } = {}) {
    this.material = material instanceof FluidMaterial ? material : new FluidMaterial(material);
    this.h = smoothingRadius; this.maxNeighbors = maxNeighbors; this.iterations = Math.max(1, iterations | 0); this.substeps = Math.max(1, substeps | 0);
    this.fixed = new FixedTimestep({ fixedDt: fixedTimeStep, maxSubSteps });
    this.grid = new FluidGrid(this.h);
    this._nb = new Int32Array(maxNeighbors);
    this.stats = { densityMs: 0, pressureMs: 0, neighborMs: 0, integrateMs: 0, totalMs: 0, avgDensity: 0, avgSpeed: 0, avgNeighbors: 0, substeps: 0, steps: 0 };
  }
  get fixedTimeStep() { return this.fixed.fixedDt; }
  _kernelPoly6(r2) { const h2 = this.h * this.h; return r2 < h2 ? (315 / (64 * Math.PI * Math.pow(this.h, 9))) * Math.pow(h2 - r2, 3) : 0; }
  _kernelSpikyGrad(dist) { return dist > 1e-9 && dist < this.h ? (-45 / (Math.PI * Math.pow(this.h, 6))) * Math.pow(this.h - dist, 2) / dist : 0; }
  _kernelViscLap(dist) { return dist < this.h ? (45 / (Math.PI * Math.pow(this.h, 6))) * (this.h - dist) : 0; }
  /** 1 substep。particles: FluidBuffer。boundaries: FluidBoundary[]。 */
  substep(particles, count, h, boundaries, field) {
    const m = this.material, pos = particles.positions, vel = particles.velocities, frc = particles.forces, den = particles.densities, pre = particles.pressures, nb = this._nb;
    let t = now();
    this.grid.cellSize = this.h; this.grid.build(pos, count);
    this.stats.neighborMs = now() - t;
    t = now();
    for (let i = 0; i < count; i++) {
      const oi = i * 3; let rho = 0;
      const n = this.grid.query(i, pos, this.maxNeighbors, nb); particles.neighborCounts[i] = n;
      for (let k = 0; k < n; k++) { const j = nb[k], oj = j * 3; const dx = pos[oi] - pos[oj], dy = pos[oi + 1] - pos[oj + 1], dz = pos[oi + 2] - pos[oj + 2]; rho += this._kernelPoly6(dx * dx + dy * dy + dz * dz); }
      rho += this._kernelPoly6(0);
      den[i] = Math.min(1e9, Math.max(1e-6, rho));
    }
    let sumD = 0, sumN = 0;
    for (let i = 0; i < count; i++) { sumD += den[i]; sumN += particles.neighborCounts[i]; }
    this.stats.avgDensity = count ? sumD / count : 0; this.stats.avgNeighbors = count ? sumN / count : 0;
    this.stats.densityMs = now() - t;
    t = now();
    const maxP = m.pressure * 100;
    for (let i = 0; i < count; i++) { pre[i] = Math.min(maxP, Math.max(0, m.pressure * (den[i] - m.restDensity))); }
    this.stats.pressureMs = now() - t;
    t = now();
    for (let i = 0; i < count; i++) {
      const oi = i * 3; let fx = 0, fy = 0, fz = 0;
      const n = particles.neighborCounts[i];
      for (let k = 0; k < n; k++) {
        const j = nb[k], oj = j * 3;
        const dx = pos[oi] - pos[oj], dy = pos[oi + 1] - pos[oj + 1], dz = pos[oi + 2] - pos[oj + 2];
        const r2 = dx * dx + dy * dy + dz * dz, r = Math.sqrt(r2);
        const gw = this._kernelSpikyGrad(r);
        // 圧力
        const pf = -(pre[i] + pre[j]) / (2 * Math.max(1e-6, den[j])) * gw;
        fx += pf * dx; fy += pf * dy; fz += pf * dz;
        // 粘性
        const lw = this._kernelViscLap(r) * m.viscosity / Math.max(1e-6, den[j]);
        fx += lw * (vel[oj] - vel[oi]); fy += lw * (vel[oj + 1] - vel[oi + 1]); fz += lw * (vel[oj + 2] - vel[oi + 2]);
        // 表面張力の基盤（凝集）
        const cw = this._kernelPoly6(r2) * m.surfaceTension;
        fx -= cw * dx; fy -= cw * dy; fz -= cw * dz;
      }
      if (field) { fx += field.gravity[0] + field.wind[0]; fy += field.gravity[1] + field.wind[1]; fz += field.gravity[2] + field.wind[2]; }
      const l = Math.hypot(fx, fy, fz), maxF = 1e6;
      if (l > maxF) { fx *= maxF / l; fy *= maxF / l; fz *= maxF / l; }
      frc[oi] = fx; frc[oi + 1] = fy; frc[oi + 2] = fz;
    }
    this.stats.integrateMs = now() - t;
    t = now();
    const damp = Math.max(0, 1 - m.damping * h), maxV = 1e4;
    for (let i = 0; i < count; i++) {
      const oi = i * 3;
      let vx = (vel[oi] + frc[oi] * h) * damp, vy = (vel[oi + 1] + frc[oi + 1] * h) * damp, vz = (vel[oi + 2] + frc[oi + 2] * h) * damp;
      const sp = Math.hypot(vx, vy, vz); if (sp > maxV) { const k = maxV / sp; vx *= k; vy *= k; vz *= k; }
      let px = pos[oi] + vx * h, py = pos[oi + 1] + vy * h, pz = pos[oi + 2] + vz * h;
      for (const b of boundaries) {
        if (b.type === 'plane') { if (py < b.y) { py = b.y; if (vy < 0) vy = -vy * b.restitution; vx *= 1 - b.friction; vz *= 1 - b.friction; } }
        else if (b.type === 'box') {
          if (px < b.min[0]) { px = b.min[0]; if (vx < 0) vx = -vx * b.restitution; } else if (px > b.max[0]) { px = b.max[0]; if (vx > 0) vx = -vx * b.restitution; }
          if (py < b.min[1]) { py = b.min[1]; if (vy < 0) vy = -vy * b.restitution; } else if (py > b.max[1]) { py = b.max[1]; if (vy > 0) vy = -vy * b.restitution; }
          if (pz < b.min[2]) { pz = b.min[2]; if (vz < 0) vz = -vz * b.restitution; } else if (pz > b.max[2]) { pz = b.max[2]; if (vz > 0) vz = -vz * b.restitution; }
        } else {
          const dx = px - b.center[0], dy = py - b.center[1], dz = pz - b.center[2], d = Math.hypot(dx, dy, dz);
          if (d < b.radius && d > 1e-9) { const k = b.radius / d; px = b.center[0] + dx * k; py = b.center[1] + dy * k; pz = b.center[2] + dz * k; const vn = (vx * dx + vy * dy + vz * dz) / d; if (vn < 0) { vx -= (1 + b.restitution) * vn * dx / d; vy -= (1 + b.restitution) * vn * dy / d; vz -= (1 + b.restitution) * vn * dz / d; } }
        }
      }
      pos[oi] = px; pos[oi + 1] = py; pos[oi + 2] = pz; vel[oi] = vx; vel[oi + 1] = vy; vel[oi + 2] = vz;
      if (!Number.isFinite(px + py + pz + vx + vy + vz)) { pos[oi] = pos[oi + 1] = pos[oi + 2] = 0; vel[oi] = vel[oi + 1] = vel[oi + 2] = 0; }
    }
    let sp = 0; for (let i = 0; i < count; i++) sp += Math.hypot(vel[i * 3], vel[i * 3 + 1], vel[i * 3 + 2]);
    this.stats.avgSpeed = count ? sp / count : 0;
    this.stats.integrateMs += now() - t;
    this.stats.steps++;
  }
  /** 固定ステップで進める。 */
  advance(dt, particles, count, boundaries, field) {
    const t0 = now();
    const n = this.fixed.update(dt, h => { for (let s = 0; s < this.substeps; s++) this.substep(particles, count, h / this.substeps, boundaries, field); });
    this.stats.substeps = n; this.stats.totalMs = now() - t0;
    return n;
  }
}

/** 描画用ブリッジ（CPU で InstancedMesh を更新）。 */
export class FluidRendererBridge {
  constructor(instancedMesh = null, scale = 1) { this.instancedMesh = instancedMesh; this.scale = scale; this.updated = 0; }
  bind(instancedMesh) { this.instancedMesh = instancedMesh; return this; }
  sync(world) {
    if (!this.instancedMesh) return 0;
    const im = this.instancedMesh, n = Math.min(world.count, im.capacity), s = this.scale;
    for (let i = 0; i < n; i++) { const o = i * 3; im.setPositionAt(i, world.positions[o], world.positions[o + 1], world.positions[o + 2]); im.setMatrixAt(i, [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, world.positions[o], world.positions[o + 1], world.positions[o + 2], 1]); }
    im.markInstancesDirty(0, Math.max(1, n)); this.updated = n; return n;
  }
}

export class FluidWorld {
  constructor(engine, { maxParticles = FLUID_DEFAULTS.maxParticles, material = {}, smoothingRadius = FLUID_DEFAULTS.smoothingRadius, iterations = 1, substeps = 2, fixedTimeStep = 1 / 60, maxSubSteps = 4, gravity = [0, -9.81, 0], maxNeighbors = 64, field = null } = {}) {
    this.engine = engine; this.backend = engine ? engine.renderer : null;
    this.capacity = maxParticles; this.count = 0;
    this.material = new FluidMaterial(material);
    this.buffer = new FluidBuffer(maxParticles);
    this.solver = new FluidSolver({ material: this.material, smoothingRadius, iterations, substeps, fixedTimeStep, maxSubSteps, maxNeighbors });
    this.field = field || new FluidField({ gravity });
    this.boundaries = []; this.emitters = []; this.colliders = [];
    this.bridge = new FluidRendererBridge();
    this.mode = 'cpu'; this.requestedMode = 'cpu'; this.effectiveMode = 'cpu';
    this.gpuSolver = null; this.gpuFallbackReason = null;
    this.groundY = 0; this.groundEnabled = false; this.boxMin = [-1, -1, -1]; this.boxMax = [1, 1, 1]; this.boxEnabled = false;
    this.simTime = 0;
    this.stats = this.solver.stats;
  }
  get positions() { return this.buffer.positions; }
  get velocities() { return this.buffer.velocities; }
  get densities() { return this.buffer.densities; }
  get pressures() { return this.buffer.pressures; }
  get neighborCounts() { return this.buffer.neighborCounts; }
  get memoryBytes() { return this.buffer.bytes; }
  addBoundary(b) {
    const bb = b instanceof FluidBoundary ? b : new FluidBoundary(b);
    this.boundaries.push(bb);
    if (bb.type === 'plane') { this.groundY = bb.y; this.groundEnabled = true; }
    else if (bb.type === 'box') { this.boxMin = bb.min.slice(); this.boxMax = bb.max.slice(); this.boxEnabled = true; }
    return this;
  }
  addCollider(c) { this.colliders.push(c instanceof FluidCollider ? c : new FluidCollider(c)); this.boundaries.push(this.colliders[this.colliders.length - 1]); return this; }
  addEmitter(e) { this.emitters.push(e instanceof FluidEmitter ? e : new FluidEmitter(e)); return this; }
  addParticle({ position = [0, 0, 0], velocity = [0, 0, 0] } = {}) {
    if (this.count >= this.capacity) return -1;
    const i = this.count++, o = i * 3;
    this.buffer.positions[o] = position[0]; this.buffer.positions[o + 1] = position[1]; this.buffer.positions[o + 2] = position[2];
    this.buffer.velocities[o] = velocity[0]; this.buffer.velocities[o + 1] = velocity[1]; this.buffer.velocities[o + 2] = velocity[2];
    if (this.gpuSolver) this.gpuSolver.markDirty();
    return i;
  }
  /** swap-remove。 */
  removeParticle(i) {
    if (!Number.isInteger(i) || i < 0 || i >= this.count) throw new RangeError('removeParticle: index が範囲外です。');
    const last = --this.count;
    if (i !== last) {
      for (let k = 0; k < 3; k++) { this.buffer.positions[i * 3 + k] = this.buffer.positions[last * 3 + k]; this.buffer.velocities[i * 3 + k] = this.buffer.velocities[last * 3 + k]; }
      this.buffer.densities[i] = this.buffer.densities[last]; this.buffer.pressures[i] = this.buffer.pressures[last]; this.buffer.neighborCounts[i] = this.buffer.neighborCounts[last];
    }
    if (this.gpuSolver) this.gpuSolver.markDirty();
    return last;
  }
  clearParticles() { this.count = 0; if (this.gpuSolver) this.gpuSolver.markDirty(); return this; }
  getParticle(i) { return new FluidParticle(this, i); }
  _emit(dt) {
    for (const em of this.emitters) {
      if (!em.enabled) continue;
      em.acc += em.rate * dt;
      let n = Math.floor(em.acc); em.acc -= n;
      for (let k = 0; k < n && this.count < this.capacity && em.emitted < em.max; k++) {
        const a = Math.random() * 6.283185, r = Math.random() * em.radius;
        this.addParticle({ position: [em.position[0] + Math.cos(a) * r, em.position[1] + (Math.random() - 0.5) * em.radius, em.position[2] + Math.sin(a) * r], velocity: em.velocity.slice() });
        em.emitted++;
      }
    }
  }
  step(dt) {
    this._emit(dt);
    const n = this.solver.advance(dt, this.buffer, this.count, this.boundaries, this.field);
    this.simTime += n * this.solver.fixedTimeStep;
    return n;
  }
  syncInstances(instancedMesh) { if (instancedMesh) this.bridge.bind(instancedMesh); return this.bridge.sync(this); }
  /** WebGPU Compute の SPH Solver を有効化する。非対応なら effectiveMode='cpu'。 */
  async enableGPU(options = {}) {
    this.requestedMode = 'gpu';
    if (!this.backend || !this.backend.computeSupported || !this.count) { this.effectiveMode = 'cpu'; this.gpuFallbackReason = !this.backend || !this.backend.computeSupported ? 'Compute unsupported' : 'no particles'; return this.effectiveMode; }
    if (this.gpuSolver) this.gpuSolver.dispose();
    this.gpuSolver = new GPUSPHFluid(this.backend, this, options);
    await this.gpuSolver.initialize();
    this.effectiveMode = 'gpu'; this.gpuFallbackReason = null;
    return this.effectiveMode;
  }
  disableGPU() { if (this.gpuSolver) { this.gpuSolver.dispose(); this.gpuSolver = null; } this.requestedMode = 'cpu'; this.effectiveMode = 'cpu'; return this; }
  /** GPU モードでは GPU で SPH を回して readback（描画・統計用）。オーバーフロー時は CPU で再実行。 */
  async stepAsync(dt) {
    if (!this.gpuSolver || this.effectiveMode !== 'gpu' || !this.count) return this.step(dt);
    this.gpuSolver.ensureUploaded(); // 粒子の追加・削除・clear 後に GPU バッファを同期
    const beforePos = this.positions.slice(), beforeVel = this.velocities.slice();
    let steps = 0;
    steps = this.solver.fixed.update(dt, h => { for (let s = 0; s < this.solver.substeps; s++) this.gpuSolver.step(h / this.solver.substeps); });
    const gs = await this.gpuSolver.readStats();
    if (gs.overflowCells > 0) {
      this.positions.set(beforePos); this.velocities.set(beforeVel);
      this.gpuFallbackReason = 'neighbor bucket overflow'; this.effectiveMode = 'cpu'; this.stats.overflowFallback = true;
      for (let k = 0; k < steps * this.solver.substeps; k++) this.solver.substep(this.solver.fixedTimeStep / this.solver.substeps, this.buffer, this.count, this.boundaries, this.field);
      return steps;
    }
    await this.gpuSolver.readback();
    this.simTime += steps * this.solver.fixedTimeStep;
    return steps;
  }
  statsSnapshot() {
    const s = this.solver.stats;
    return { particles: this.count, capacity: this.capacity, mode: this.mode, requestedMode: this.requestedMode, effectiveMode: this.effectiveMode, gpuFallbackReason: this.gpuFallbackReason, gpuPasses: this.gpuSolver ? this.gpuSolver.stats.passes : 0, gpuOverflowCells: this.gpuSolver ? this.gpuSolver.stats.overflowCells : 0, gpuMaxNeighbors: this.gpuSolver ? this.gpuSolver.stats.maxNeighbors : 0, gpuBytes: this.gpuSolver ? this.gpuSolver.bytes : 0, avgDensity: s.avgDensity, avgSpeed: s.avgSpeed, avgNeighbors: s.avgNeighbors, densityMs: s.densityMs, pressureMs: s.pressureMs, neighborMs: s.neighborMs, integrateMs: s.integrateMs, totalMs: s.totalMs, substeps: s.substeps, cells: this.solver.grid.cellCount, memoryBytes: this.memoryBytes, simTime: this.simTime };
  }
  dispose() { if (this.gpuSolver) { this.gpuSolver.dispose(); this.gpuSolver = null; } this.boundaries.length = 0; this.emitters.length = 0; this.colliders.length = 0; this.count = 0; return true; }
}

export class FluidSimulationManager {
  constructor(engine) { this.engine = engine; this.worlds = new Set(); this.disposed = false; }
  get supported() { return true; }
  get gpuSupported() { const r = this.engine && this.engine.renderer; return !!(r && r.computeSupported); }
  get effectiveMode() { return 'cpu'; } // ファサードは 'cpu' 固定（FluidWorld は enableGPU() で 'gpu' になり得る）
  create(config = {}) { if (this.disposed) throw new MassiveEngineError('FluidSimulationManager は破棄済みです。', 'E_DISPOSED'); const w = new FluidWorld(this.engine, config); this.worlds.add(w); return w; }
  step(dt) { for (const w of this.worlds) w.step(dt); return this; }
  dispose() { if (this.disposed) return false; this.disposed = true; for (const w of this.worlds) w.dispose(); this.worlds.clear(); return true; }
}
