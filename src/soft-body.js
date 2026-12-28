/*
 * Soft Body Simulation（P5-D）。
 *
 * XPBD（Extended Position Based Dynamics）による柔軟体。
 * CPU 実装に加え、WebGPU では enableGPU() で GPU Compute の XPBD ソルバ
 * （src/soft-body-gpu.js、P5-I）を使える。Normal Update と Mesh 同期は CPU（readback 経由）のまま。
 * 非対応環境では effectiveMode='cpu' を返す（GPU で解いたようには表示しない）。
 * なお SoftBodyWorld / SoftBodyManager の effectiveMode getter は 'cpu' 固定のまま（挙動は変更していない）。
 *
 *   const sb = engine.softBodies.create({ geometry, material: { stiffness: 0.8 }, iterations: 8, substeps: 2 });
 *   sb.pin([0, 1]);          // invMass = 0
 *   sb.addCollider({ type: 'sphere', center: [0, 0, 0], radius: 1 });
 *   sb.step(dt);            // 固定ステップ + XPBD
 *   sb.syncGeometry();      // 描画メッシュへ反映
 *
 * Node layout（GPU 用に 96 B で設計）:
 *   position vec4 (xyz, invMass) / prevPosition vec4 / velocity vec4 /
 *   force vec4 / normal vec4 / restPosition vec4
 */
import { MassiveEngineError, now } from './util.js';
import { FixedTimestep } from './timestep.js';
import { SoftBodyGPUSolver } from './soft-body-gpu.js';

export const SOFT_NODE_STRIDE = 96;
export const SOFT_NODE_FLOATS = 24;
export const SOFT_CONSTRAINT_BYTES = 16;
export const SOFT_BODY_MODES = Object.freeze(['cpu']); // 定数は 'cpu' のみ。SoftBody.enableGPU() は別途存在する（定数の更新は挙動変更のため未実施）

export class SoftBodyMaterial {
  constructor({ stiffness = 0.8, damping = 0.02, compliance = 0, density = 1, friction = 0.4, restitution = 0.1, volumePreservation = 0 } = {}) {
    const chk = (v, name, min, max) => { if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new RangeError('SoftBodyMaterial.' + name + ' は ' + min + '〜' + max + '。'); return v; };
    this.stiffness = chk(stiffness, 'stiffness', 0, 1); this.damping = chk(damping, 'damping', 0, 1); this.compliance = chk(compliance, 'compliance', 0, 1e6);
    this.density = chk(density, 'density', 1e-6, 1e6); this.friction = chk(friction, 'friction', 0, 1); this.restitution = chk(restitution, 'restitution', 0, 1);
    this.volumePreservation = chk(volumePreservation, 'volumePreservation', 0, 1);
  }
  clone() { return new SoftBodyMaterial(this); }
}

export class SoftBodyConstraint {
  constructor({ a, b, restLength, type = 'structural', compliance = 0 } = {}) {
    if (!Number.isInteger(a) || !Number.isInteger(b) || a === b) throw new RangeError('SoftBodyConstraint: 異なる 2 つの node index が必要です。');
    this.a = a; this.b = b; this.restLength = restLength; this.type = type; this.compliance = compliance; this.lambda = 0;
  }
}

/** Soft Body の 1 ノード（SoftBody の配列へのビュー）。 */
export class SoftBodyNode {
  constructor(body, index) { this.body = body; this.index = index; }
  get position() { const o = this.index * SOFT_NODE_FLOATS; return [this.body.positions[o], this.body.positions[o + 1], this.body.positions[o + 2]]; }
  get velocity() { const o = this.index * SOFT_NODE_FLOATS; return [this.body.velocities[o], this.body.velocities[o + 1], this.body.velocities[o + 2]]; }
  get normal() { const o = this.index * SOFT_NODE_FLOATS; return [this.body.normals[o], this.body.normals[o + 1], this.body.normals[o + 2]]; }
  get invMass() { return this.body.invMass[this.index]; }
  get restPosition() { const o = this.index * SOFT_NODE_FLOATS; return [this.body.restPositions[o], this.body.restPositions[o + 1], this.body.restPositions[o + 2]]; }
}

/** ノード配列のラッパー（GPU 化する場合の Buffer 単位）。 */
export class SoftBodyBuffer {
  constructor(capacity) { this.capacity = capacity; this.data = new Float32Array(capacity * SOFT_NODE_FLOATS); }
  get bytes() { return this.data.byteLength; }
}

export class SoftBodySolver {
  constructor({ iterations = 8, substeps = 2, gravity = [0, -9.81, 0], fixedTimeStep = 1 / 60, maxSubSteps = 4 } = {}) {
    this.iterations = Math.max(1, iterations | 0); this.substeps = Math.max(1, substeps | 0);
    this.gravity = Array.from(gravity); this.fixed = new FixedTimestep({ fixedDt: fixedTimeStep, maxSubSteps });
    this.stats = { iterations: this.iterations, substeps: this.substeps, constraints: 0, nodes: 0, contacts: 0, stepMs: 0, lastSubSteps: 0 };
  }
  get fixedTimeStep() { return this.fixed.fixedDt; }
  advance(dt, stepFn) { const n = this.fixed.update(dt, stepFn); this.stats.lastSubSteps = n; return n; }
}

export class SoftBody {
  constructor(backend, { geometry, material = new SoftBodyMaterial(), iterations = 8, substeps = 2, gravity = [0, -9.81, 0], fixedTimeStep = 1 / 60, maxSubSteps = 4, colliders = [], label = 'soft-body' } = {}) {
    if (!geometry || !geometry.positions) throw new TypeError('SoftBody: Geometry が必要です。');
    this.backend = backend || null; this.geometry = geometry; this.material = material instanceof SoftBodyMaterial ? material : new SoftBodyMaterial(material);
    this.label = label; this.mode = 'cpu'; this.effectiveMode = 'cpu'; // enableGPU() で 'gpu' になり得る
    const n = this.nodeCount = geometry.vertexCount;
    this.positions = Float32Array.from(geometry.positions);
    this.prevPositions = Float32Array.from(geometry.positions);
    this.velocities = new Float32Array(n * 3);
    this.forces = new Float32Array(n * 3);
    this.normals = geometry.normals ? Float32Array.from(geometry.normals) : new Float32Array(n * 3);
    this.restPositions = Float32Array.from(geometry.positions);
    this.invMass = new Float32Array(n).fill(1 / Math.max(1e-6, this.material.density));
    this.pinned = new Uint8Array(n);
    this.colliders = [];
    for (const c of colliders) this.addCollider(c);
    this.solver = new SoftBodySolver({ iterations, substeps, gravity, fixedTimeStep, maxSubSteps });
    this.constraints = this._buildConstraints();
    this.triangles = this._buildTriangles();
    this.adjacency = this._buildAdjacency();
    this.solver.stats.nodes = n; this.solver.stats.constraints = this.constraints.length;
    this.buffer = new SoftBodyBuffer(n);
    this.stats = this.solver.stats;
    this.gpuSolver = null; this.requestedMode = 'cpu'; this.effectiveMode = 'cpu';
  }
  _buildConstraints() {
    const idx = this.geometry.indices, pos = this.positions, edges = new Map();
    const key = (a, b) => a < b ? a * 0x1000000 + b : b * 0x1000000 + a;
    const add = (a, b, type, compliance) => {
      if (a === b) return;
      const k = key(a, b);
      if (edges.has(k)) { const e = edges.get(k); if (type === 'bend') e.adj.push([a, b]); return; }
      const dx = pos[a * 3] - pos[b * 3], dy = pos[a * 3 + 1] - pos[b * 3 + 1], dz = pos[a * 3 + 2] - pos[b * 3 + 2];
      edges.set(k, { a, b, restLength: Math.hypot(dx, dy, dz), type, compliance, adj: [] });
    };
    if (idx) for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t], b = idx[t + 1], c = idx[t + 2];
      add(a, b, 'structural', 0); add(b, c, 'structural', 0); add(c, a, 'structural', 0);
    } else for (let i = 0; i + 1 < this.nodeCount; i++) add(i, i + 1, 'structural', 0);
    // bend: 2 三角形に共有される edge の対向頂点
    if (idx) {
      const edgeTris = new Map();
      for (let t = 0; t < idx.length; t += 3) {
        const tri = [idx[t], idx[t + 1], idx[t + 2]];
        for (let k = 0; k < 3; k++) {
          const a = tri[k], b = tri[(k + 1) % 3], c = tri[(k + 2) % 3], key2 = key(a, b);
          if (!edgeTris.has(key2)) edgeTris.set(key2, []);
          edgeTris.get(key2).push([c, a, b]);
        }
      }
      for (const [, list] of edgeTris) if (list.length === 2) add(list[0][0], list[1][0], 'bend', 0.01);
    }
    const out = [];
    for (const e of edges.values()) out.push(new SoftBodyConstraint({ a: e.a, b: e.b, restLength: e.restLength, type: e.type, compliance: e.compliance }));
    return out;
  }
  _buildTriangles() {
    const idx = this.geometry.indices;
    if (idx) return Uint32Array.from(idx);
    const n = this.nodeCount, t = [];
    for (let i = 0; i + 2 < n; i += 3) t.push(i, i + 1, i + 2);
    return Uint32Array.from(t);
  }
  _buildAdjacency() {
    const n = this.nodeCount, list = Array.from({ length: n }, () => []);
    for (let t = 0; t < this.triangles.length; t += 3) for (let k = 0; k < 3; k++) { const v = this.triangles[t + k]; if (v < n) list[v].push(t / 3); }
    const K = Math.max(1, ...list.map(l => l.length)), data = new Int32Array(n * K).fill(-1), count = new Uint8Array(n);
    for (let i = 0; i < n; i++) { count[i] = Math.min(K, list[i].length); for (let k = 0; k < count[i]; k++) data[i * K + k] = list[i][k]; }
    return { K, data, count };
  }
  get nodeCountValue() { return this.nodeCount; }
  get constraintCount() { return this.constraints.length; }
  get memoryBytes() { return this.positions.byteLength + this.prevPositions.byteLength + this.velocities.byteLength + this.forces.byteLength + this.normals.byteLength + this.restPositions.byteLength + this.invMass.byteLength + this.constraints.length * SOFT_CONSTRAINT_BYTES; }
  getNode(i) { if (!Number.isInteger(i) || i < 0 || i >= this.nodeCount) throw new RangeError('getNode: index が範囲外です。'); return new SoftBodyNode(this, i); }
  pin(indices) { for (const i of indices) { if (i < 0 || i >= this.nodeCount) throw new RangeError('pin: index が範囲外です。'); this.pinned[i] = 1; this.invMass[i] = 0; } return this; }
  unpin(indices) { for (const i of indices) { this.pinned[i] = 0; this.invMass[i] = 1 / Math.max(1e-6, this.material.density); } return this; }
  addCollider(c) {
    const type = c.type || 'sphere';
    if (type === 'sphere') this.colliders.push({ type, center: Array.from(c.center || [0, 0, 0]), radius: c.radius || 1 });
    else if (type === 'box') this.colliders.push({ type, min: Array.from(c.min || [-1, -1, -1]), max: Array.from(c.max || [1, 1, 1]) });
    else if (type === 'plane') this.colliders.push({ type, y: c.y === undefined ? 0 : c.y });
    else throw new RangeError('addCollider: type は sphere | box | plane。');
    return this;
  }
  clearColliders() { this.colliders.length = 0; return this; }
  /** 1 substep 分の XPBD。 */
  _substep(h) {
    const n = this.nodeCount, pos = this.positions, prev = this.prevPositions, vel = this.velocities, g = this.solver.gravity, damp = Math.max(0, 1 - this.material.damping * h);
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      prev[o] = pos[o]; prev[o + 1] = pos[o + 1]; prev[o + 2] = pos[o + 2];
      if (this.invMass[i] === 0) continue;
      vel[o] = (vel[o] + g[0] * h) * damp; vel[o + 1] = (vel[o + 1] + g[1] * h) * damp; vel[o + 2] = (vel[o + 2] + g[2] * h) * damp;
      pos[o] += vel[o] * h; pos[o + 1] += vel[o + 1] * h; pos[o + 2] += vel[o + 2] * h;
    }
    for (const c of this.constraints) c.lambda = 0;
    const alphaBase = h * h;
    for (let it = 0; it < this.solver.iterations; it++) {
      for (const c of this.constraints) {
        const ia = c.a, ib = c.b, wa = this.invMass[ia], wb = this.invMass[ib];
        if (wa + wb === 0) continue;
        const oa = ia * 3, ob = ib * 3;
        let dx = pos[oa] - pos[ob], dy = pos[oa + 1] - pos[ob + 1], dz = pos[oa + 2] - pos[ob + 2];
        const len = Math.hypot(dx, dy, dz); if (len < 1e-9) continue;
        dx /= len; dy /= len; dz /= len;
        const C = len - c.restLength;
        const stiff = c.type === 'bend' ? this.material.stiffness * 0.5 : this.material.stiffness;
        const compliance = this.material.compliance + c.compliance + (1 - stiff) * 1e-3;
        const alpha = compliance / alphaBase;
        const dlambda = (-C - alpha * c.lambda) / (wa + wb + alpha);
        c.lambda += dlambda;
        pos[oa] += dx * dlambda * wa; pos[oa + 1] += dy * dlambda * wa; pos[oa + 2] += dz * dlambda * wa;
        pos[ob] -= dx * dlambda * wb; pos[ob + 1] -= dy * dlambda * wb; pos[ob + 2] -= dz * dlambda * wb;
      }
    }
    this._collide(h);
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      if (this.invMass[i] === 0) { vel[o] = vel[o + 1] = vel[o + 2] = 0; continue; }
      vel[o] = (pos[o] - prev[o]) / h; vel[o + 1] = (pos[o + 1] - prev[o + 1]) / h; vel[o + 2] = (pos[o + 2] - prev[o + 2]) / h;
    }
    this.solver.stats.contacts = 0;
    this._collide(h, true);
  }
  _collide(h, countOnly = false) {
    const pos = this.positions, vel = this.velocities, e = this.material.restitution, mu = this.material.friction;
    let contacts = 0;
    for (const c of this.colliders) {
      for (let i = 0; i < this.nodeCount; i++) {
        if (this.invMass[i] === 0) continue;
        const o = i * 3;
        let nx = 0, ny = 0, nz = 0, pen = 0;
        if (c.type === 'plane') { pen = c.y - pos[o + 1]; if (pen > 0) { nx = 0; ny = 1; nz = 0; } }
        else if (c.type === 'sphere') {
          const dx = pos[o] - c.center[0], dy = pos[o + 1] - c.center[1], dz = pos[o + 2] - c.center[2], d = Math.hypot(dx, dy, dz);
          if (d < c.radius && d > 1e-9) { pen = c.radius - d; nx = dx / d; ny = dy / d; nz = dz / d; }
        } else {
          const cx = Math.max(c.min[0], Math.min(pos[o], c.max[0])), cy = Math.max(c.min[1], Math.min(pos[o + 1], c.max[1])), cz = Math.max(c.min[2], Math.min(pos[o + 2], c.max[2]));
          const dx = pos[o] - cx, dy = pos[o + 1] - cy, dz = pos[o + 2] - cz, d = Math.hypot(dx, dy, dz);
          if (d > 1e-9 && d < 0.05) { pen = 0.05 - d; nx = dx / d; ny = dy / d; nz = dz / d; }
          else if (d <= 1e-9 && pos[o] >= c.min[0] && pos[o] <= c.max[0] && pos[o + 1] >= c.min[1] && pos[o + 1] <= c.max[1] && pos[o + 2] >= c.min[2] && pos[o + 2] <= c.max[2]) { pen = 0.05; ny = 1; }
        }
        if (pen > 0) {
          contacts++;
          if (countOnly) continue;
          pos[o] += nx * pen; pos[o + 1] += ny * pen; pos[o + 2] += nz * pen;
          const vn = vel[o] * nx + vel[o + 1] * ny + vel[o + 2] * nz;
          if (vn < 0) { vel[o] -= (1 + e) * vn * nx; vel[o + 1] -= (1 + e) * vn * ny; vel[o + 2] -= (1 + e) * vn * nz; }
          const tx = vel[o] - (vel[o] * nx + vel[o + 1] * ny + vel[o + 2] * nz) * nx, ty = vel[o + 1] - (vel[o] * nx + vel[o + 1] * ny + vel[o + 2] * nz) * ny, tz = vel[o + 2] - (vel[o] * nx + vel[o + 1] * ny + vel[o + 2] * nz) * nz;
          vel[o] -= tx * mu; vel[o + 1] -= ty * mu; vel[o + 2] -= tz * mu;
        }
      }
    }
    if (countOnly) this.solver.stats.contacts = contacts;
  }
  _updateNormals() {
    const nrm = this.normals, pos = this.positions, tri = this.triangles, adj = this.adjacency;
    nrm.fill(0);
    for (let i = 0; i < this.nodeCount; i++) {
      let nx = 0, ny = 0, nz = 0;
      for (let k = 0; k < adj.count[i]; k++) {
        const t = adj.data[i * adj.K + k] * 3;
        const a = tri[t] * 3, b = tri[t + 1] * 3, c = tri[t + 2] * 3;
        const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
        const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
        nx += uy * vz - uz * vy; ny += uz * vx - ux * vz; nz += ux * vy - uy * vx;
      }
      const l = Math.hypot(nx, ny, nz) || 1;
      nrm[i * 3] = nx / l; nrm[i * 3 + 1] = ny / l; nrm[i * 3 + 2] = nz / l;
    }
  }
  /** 固定ステップで進める。戻り値は実行した substep 数。 */
  /** WebGPU Compute の XPBD Solver を有効化する。失敗・非対応時は effectiveMode='cpu'。 */
  async enableGPU({ sphereCollider = null, groundY = null } = {}) {
    this.requestedMode = 'gpu';
    if (!this.backend || !this.backend.computeSupported) { this.effectiveMode = 'cpu'; return this.effectiveMode; }
    if (!this.gpuSolver) { this.gpuSolver = new SoftBodyGPUSolver(this.backend, this, { sphereCollider, groundY }); await this.gpuSolver.initialize(); }
    this.effectiveMode = 'gpu';
    return this.effectiveMode;
  }
  disableGPU() { this.requestedMode = 'cpu'; this.effectiveMode = 'cpu'; return this; }
  step(dt) {
    if (this.gpuSolver && this.effectiveMode === 'gpu') {
      const t0 = now();
      const n = this.solver.advance(dt, h => { for (let s = 0; s < this.solver.substeps; s++) this.gpuSolver.substep(h / this.solver.substeps); });
      this.solver.stats.stepMs = now() - t0;
      return n;
    }
    const t0 = now();
    const n = this.solver.advance(dt, h => { for (let s = 0; s < this.solver.substeps; s++) this._substep(h / this.solver.substeps); this._updateNormals(); });
    this.solver.stats.stepMs = now() - t0;
    return n;
  }
  /** CPU の結果を描画 Geometry へ反映する（GPU バッファ同期は未実装）。 */
  async syncGeometryGPU() { if (this.gpuSolver && this.effectiveMode === 'gpu') await this.gpuSolver.readNodes(); return this.syncGeometry(); }
  syncGeometry() {
    this.geometry.positions.set(this.positions);
    if (this.geometry.normals) this.geometry.normals.set(this.normals);
    this.geometry.needsUpdate();
    return this;
  }
  statsSnapshot() {
    return { ...this.solver.stats, mode: this.mode, requestedMode: this.requestedMode, effectiveMode: this.effectiveMode, nodes: this.nodeCount, memoryBytes: this.memoryBytes + (this.gpuSolver ? this.gpuSolver.bytes : 0), colliders: this.colliders.length, gpuDispatches: this.gpuSolver ? this.gpuSolver.stats.dispatches : 0, colors: this.gpuSolver ? this.gpuSolver.stats.colors : 0 };
  }
  dispose() { if (this.gpuSolver) { this.gpuSolver.dispose(); this.gpuSolver = null; } this.constraints.length = 0; this.colliders.length = 0; return true; }
}

export class SoftBodyWorld {
  constructor(engine) { this.engine = engine; this.bodies = new Set(); this.disposed = false; this.mode = 'cpu'; }
  get supported() { return true; }
  get effectiveMode() { return 'cpu'; } // ファサードは 'cpu' 固定（SoftBody は enableGPU() で 'gpu' になり得る）
  get gpuSupported() { const r = this.engine && this.engine.renderer; return !!(r && r.computeSupported); }
  create(config = {}) {
    if (this.disposed) throw new MassiveEngineError('SoftBodyWorld は破棄済みです。', 'E_DISPOSED');
    const backend = this.engine && this.engine.renderer;
    const body = new SoftBody(backend, config);
    this.bodies.add(body);
    return body;
  }
  step(dt) { for (const b of this.bodies) b.step(dt); return this; }
  dispose() { if (this.disposed) return false; this.disposed = true; for (const b of this.bodies) b.dispose(); this.bodies.clear(); return true; }
}

export class SoftBodyManager {
  constructor(engine) { this.engine = engine; this.world = new SoftBodyWorld(engine); this.disposed = false; }
  get supported() { return true; }
  get gpuSupported() { return this.world.gpuSupported; }
  get effectiveMode() { return 'cpu'; }
  create(config) { return this.world.create(config); }
  step(dt) { return this.world.step(dt); }
  dispose() { if (this.disposed) return false; this.disposed = true; this.world.dispose(); return true; }
}
