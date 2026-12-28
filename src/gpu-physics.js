/*
 * GPU Physics Architecture（P5-A）。
 *
 * 既存の CPU PhysicsWorld / RigidBodyWorld はそのまま維持し、GPU 上の状態バッファと
 * 固定ステップのシミュレーション基盤を追加する。
 *
 *   const world = await engine.gpuPhysics.create({ maxBodies: 1024, gravity: [0, -9.81, 0] });
 *   world.addBody({ position: [0, 3, 0], radius: 0.5, mass: 1 });
 *   world.bindInstanceOutput(instancedMesh);   // GPU が直接 instance matrix を書く（readback なし）
 *   world.step(dt);                            // 固定ステップ + accumulator
 *
 * - 状態は 1 つの storage buffer（192 B/body）に SoA ではなく AoS の vec4 ブロックで保持。
 * - WebGPU: Compute で Force → Velocity → Position → Orientation → Ground → AABB → instance 出力。
 * - WebGL2 / Compute 非対応: 同じレイアウトの CPU ミラーで実行（effectiveMode = 'cpu'）。
 * - Constraint / Collision の本格処理は P5-B 以降。P5-A は地面平面のみ。
 */
import { MassiveEngineError, now } from './util.js';
import { FixedTimestep } from './timestep.js';
import { gpuPhysicsShader } from './gpu-physics-shaders.js';
import { GPUCollisionSolver, GPUConstraintSystem, GPUComputeBroadphase, GPUComputeContacts, pairKey, SHAPE_SPHERE, SHAPE_BOX } from './gpu-collision.js';

export const PHYSICS_MODES = Object.freeze(['cpu', 'gpu', 'auto']);
export const GPU_PHYSICS_STRIDE = 192;export const GPU_PHYSICS_FLOATS = 48;
export const GPU_PHYSICS_PARAMS_BYTES = 96;

/** 1 body = 192 bytes のレイアウト（float index）。 */
export const GPU_PHYSICS_LAYOUT = Object.freeze({
  position: 0, orientation: 4, velocity: 8, angularVelocity: 12,
  force: 16, torque: 20, inertia: 24, id: 28,
  aabbMin: 32, aabbMax: 36, prevPosition: 40, reserved: 44
});

export const GPU_PHYSICS_PIPELINE_STAGES = Object.freeze([
  'state-update', 'force-integration', 'velocity-integration', 'position-integration',
  'constraint-processing', 'collision-processing', 'state-synchronization', 'physics-result-application'
]);

/**
 * P5: ワールド空間の逆慣性を適用する（WGSL の invInertiaWorld と同じ式の CPU 参照）。
 * q = 姿勢クォータニオン (x,y,z,w)、invInertiaDiag = 局所逆慣性の対角成分。
 * I_world⁻¹ = R · diag(invI) · Rᵀ を、行列を作らずクォータニオン回転で計算する。
 */
export function inverseInertiaWorld(q, invInertiaDiag, v, out = [0, 0, 0]) {
  const rot = (quat, x, y, z) => { // v' = v + 2w(q×v) + 2q×(q×v)
    const qx = quat[0], qy = quat[1], qz = quat[2], qw = quat[3];
    const cx = qy * z - qz * y, cy = qz * x - qx * z, cz = qx * y - qy * x;
    const c2x = qy * cz - qz * cy, c2y = qz * cx - qx * cz, c2z = qx * cy - qy * cx;
    return [x + 2 * (qw * cx + c2x), y + 2 * (qw * cy + c2y), z + 2 * (qw * cz + c2z)];
  };
  const conj = [-q[0], -q[1], -q[2], q[3]];
  const [lx, ly, lz] = rot(conj, v[0], v[1], v[2]); // world → local（q* v q）
  const [wx, wy, wz] = rot(q, lx * invInertiaDiag[0], ly * invInertiaDiag[1], lz * invInertiaDiag[2]);
  out[0] = wx; out[1] = wy; out[2] = wz; return out;
}

const U = () => (typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage : {});

/* ================================================================ CPU ミラー */
/**
 * WGSL と同じ積分（半暗黙 Euler + 地面平面 + 簡易回転）。state は GPU と同じ 192 B/body。
 * 戻り値は更新した動的 body 数。
 */
export function integrateBodiesCPU(state, bodyCount, dt, {
  gravity = [0, -9.81, 0], groundY = -1, ground = true, restitution = 0.4, maxSpeed = 1000
} = {}) {
  if (!(state instanceof Float32Array)) throw new TypeError('integrateBodiesCPU: Float32Array が必要です。');
  if (state.length < bodyCount * GPU_PHYSICS_FLOATS) throw new RangeError('integrateBodiesCPU: state が bodyCount に足りません。');
  if (!(dt > 0)) throw new RangeError('integrateBodiesCPU: dt は正の数が必要です。');
  const u = new Uint32Array(state.buffer, state.byteOffset, state.length);
  let moved = 0;
  for (let i = 0; i < bodyCount; i++) {
    const o = i * GPU_PHYSICS_FLOATS;
    if (u[o + 30] === 0) continue; // alive
    const invMass = state[o + 19];
    if (invMass > 0) {
      const radius = state[o + 3];
      const linDamp = state[o + 11], angDamp = state[o + 15];
      let vx = state[o + 8], vy = state[o + 9], vz = state[o + 10];
      vx += (gravity[0] * invMass + state[o + 16] * invMass) * dt;
      vy += (gravity[1] * invMass + state[o + 17] * invMass) * dt;
      vz += (gravity[2] * invMass + state[o + 18] * invMass) * dt;
      const ld = Math.max(0, 1 - linDamp * dt), ad = Math.max(0, 1 - angDamp * dt);
      vx *= ld; vy *= ld; vz *= ld;
      const sp = Math.hypot(vx, vy, vz);
      if (sp > maxSpeed) { const k = maxSpeed / sp; vx *= k; vy *= k; vz *= k; }
      let px = state[o] + vx * dt, py = state[o + 1] + vy * dt, pz = state[o + 2] + vz * dt;
      if (ground && py < groundY + radius) { py = groundY + radius; if (vy < 0) vy = -vy * restitution; }
      state[o] = px; state[o + 1] = py; state[o + 2] = pz;
      state[o + 8] = vx; state[o + 9] = vy; state[o + 10] = vz;
      // angular: I_world⁻¹ = R diag(invI) Rᵀ をトルクに適用（WGSL と同じ式）
      const qx0 = state[o + 4], qy0 = state[o + 5], qz0 = state[o + 6], qw0 = state[o + 7];
      const xx = qx0 * qx0, yy = qy0 * qy0, zz = qz0 * qz0, xy = qx0 * qy0, xz = qx0 * qz0, yz = qy0 * qz0, wx0 = qw0 * qx0, wy0 = qw0 * qy0, wz0 = qw0 * qz0;
      const R00 = 1 - 2 * (yy + zz), R10 = 2 * (xy + wz0), R20 = 2 * (xz - wy0);
      const R01 = 2 * (xy - wz0), R11 = 1 - 2 * (xx + zz), R21 = 2 * (yz + wx0);
      const R02 = 2 * (xz + wy0), R12 = 2 * (yz - wx0), R22 = 1 - 2 * (xx + yy);
      const tx0 = state[o + 20], ty0 = state[o + 21], tz0 = state[o + 22];
      const ltx = R00 * tx0 + R10 * ty0 + R20 * tz0, lty = R01 * tx0 + R11 * ty0 + R21 * tz0, ltz = R02 * tx0 + R12 * ty0 + R22 * tz0;
      const lax = ltx * state[o + 24], lay = lty * state[o + 25], laz = ltz * state[o + 26];
      let wx = state[o + 12] + (R00 * lax + R01 * lay + R02 * laz) * dt;
      let wy = state[o + 13] + (R10 * lax + R11 * lay + R12 * laz) * dt;
      let wz = state[o + 14] + (R20 * lax + R21 * lay + R22 * laz) * dt;
      wx *= ad; wy *= ad; wz *= ad;
      state[o + 12] = wx; state[o + 13] = wy; state[o + 14] = wz;
      // q += 0.5 * (w,0) * q * dt
      const qx = state[o + 4], qy = state[o + 5], qz = state[o + 6], qw = state[o + 7];
      const hx = wx * 0.5 * dt, hy = wy * 0.5 * dt, hz = wz * 0.5 * dt;
      let nx = qx + hx * qw + (hy * qz - hz * qy);
      let ny = qy + hy * qw + (hz * qx - hx * qz);
      let nz = qz + hz * qw + (hx * qy - hy * qx);
      let nw = qw - (hx * qx + hy * qy + hz * qz);
      const ql = Math.hypot(nx, ny, nz, nw) || 1;
      state[o + 4] = nx / ql; state[o + 5] = ny / ql; state[o + 6] = nz / ql; state[o + 7] = nw / ql;
      state[o + 32] = px - radius; state[o + 33] = py - radius; state[o + 34] = pz - radius;
      state[o + 36] = px + radius; state[o + 37] = py + radius; state[o + 38] = pz + radius;
      state[o + 16] = state[o + 17] = state[o + 18] = 0;
      state[o + 20] = state[o + 21] = state[o + 22] = 0;
      moved++;
    }
  }
  return moved;
}

/* ================================================================ GPU バッファ */
export class GPUStateBuffer {
  constructor(backend, capacity) {
    this.backend = backend; this.capacity = 0; this.buffer = null;
    this._ensure(capacity);
  }
  _ensure(n) {
    if (this.buffer && n <= this.capacity) return false;
    if (this.buffer) this.buffer.dispose();
    this.capacity = Math.max(1, n);
    this.buffer = this.backend.createBuffer({ size: this.capacity * GPU_PHYSICS_STRIDE, usage: ['storage', 'copy-dst', 'copy-src'], label: 'gpu-physics-state' });
    return true;
  }
  get handle() { return this.buffer.handle; }
  get bytes() { return this.buffer.bytes; }
  upload(data, offset = 0) { this.backend.device.queue.writeBuffer(this.buffer.handle, offset, data); return this; }
  dispose() { if (this.buffer) { this.buffer.dispose(); this.buffer = null; } this.capacity = 0; }
}

/** state + params + 任意の instance 出力をまとめた GPU Physics のリソース束。 */
export class GPUPhysicsBuffer {
  constructor(backend, capacity) {
    this.backend = backend;
    this.state = new GPUStateBuffer(backend, capacity);
    this.params = backend.createBuffer({ size: GPU_PHYSICS_PARAMS_BYTES, usage: ['uniform', 'copy-dst', 'copy-src'], label: 'gpu-physics-params' });
    this.instanceOutput = null; this.instanceCapacity = 0;
  }
  ensureCapacity(n) { return this.state._ensure(n); }
  bindInstanceOutput(buffer, count) {
    if (!buffer) throw new TypeError('GPUPhysicsBuffer.bindInstanceOutput: GPUBuffer が必要です。');
    if (buffer.size < count * 64) throw new MassiveEngineError('instance 出力バッファが小さすぎます（' + buffer.size + ' < ' + count * 64 + '）。', 'E_BUFFER_LIMIT');
    this.instanceOutput = buffer; this.instanceCapacity = count; return this;
  }
  get bytes() { return this.state.bytes + this.params.bytes; }
  dispose() { this.state.dispose(); this.params.dispose(); this.instanceOutput = null; }
}

/* ================================================================ Scheduler */
/** Fixed Timestep + accumulator + substeps + pause/resume + tick 分離。既存 FixedTimestep を再利用。 */
export class GPUPhysicsScheduler {
  constructor({ fixedTimeStep = 1 / 60, maxSubSteps = 4, maxDelta = 0.1, timeScale = 1, deterministic = true } = {}) {
    this.fixed = new FixedTimestep({ fixedDt: fixedTimeStep, maxSubSteps, maxFrameDt: maxDelta, timeScale });
    this.deterministic = !!deterministic;
    this.lastSteps = 0; this.totalTicks = 0;
  }
  get fixedTimeStep() { return this.fixed.fixedDt; }
  get tick() { return this.totalTicks; }
  get alpha() { return this.fixed.alpha; }
  get paused() { return this.fixed.paused; }
  pause() { this.fixed.pause(); return this; }
  resume() { this.fixed.resume(); return this; }
  reset() { this.fixed.reset(); this.totalTicks = 0; this.lastSteps = 0; return this; }
  setTimeScale(v) { this.fixed.setTimeScale(v); return this; }
  advance(dt, stepFn) {
    this.lastSteps = this.fixed.update(dt, (h, i) => { stepFn(h, i); this.totalTicks++; });
    return this.lastSteps;
  }
}

/* ================================================================ Pipeline */
export class GPUPhysicsPipeline {
  constructor(backend, buffer, { workgroupSize = 64, label = 'gpu-physics' } = {}) {
    this.backend = backend; this.buffer = buffer; this.workgroupSize = workgroupSize; this.label = label;
    this.pipeline = null; this.bindGroup = null; this.querySet = null; this.resolveBuffer = null;
  }
  async initialize() {
    const b = this.backend;
    this.pipeline = await b.createComputePipeline({ code: gpuPhysicsShader(this.workgroupSize), entryPoint: 'main', workgroupSize: [this.workgroupSize, 1, 1], label: this.label });
    this._rebuildBindGroup();
    if (b.device.features && b.device.features.has('timestamp-query')) {
      this.querySet = b.device.createQuerySet({ type: 'timestamp', count: 2 });
      this.resolveBuffer = b.device.createBuffer({ size: 16, usage: (U().QUERY_RESOLVE || 512) | U().COPY_SRC, label: this.label + ':timestamps' });
    }
    return this;
  }
  _rebuildBindGroup() {
    if (!this.pipeline) return;
    if (this.bindGroup) this.bindGroup.dispose();
    const inst = this.buffer.instanceOutput;
    const entries = [
      { binding: 0, resource: this.buffer.params },
      { binding: 1, resource: this.buffer.state.buffer }
    ];
    if (inst) entries.push({ binding: 2, resource: inst });
    else entries.push({ binding: 2, resource: this.backend._gpuPhysicsDummy || (this.backend._gpuPhysicsDummy = this.backend.device.createBuffer({ size: 64, usage: U().STORAGE | U().COPY_DST, label: 'gpu-physics-dummy' })) });
    this.bindGroup = this.pipeline.createBindGroup(entries);
  }
  dispatch(encoder, bodyCount, { timing = false } = {}) {
    const pass = encoder.beginComputePass(timing && this.querySet ? { timestampWrites: { querySet: this.querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : {});
    pass.setPipeline(this.pipeline.handle); pass.setBindGroup(0, this.bindGroup.handle);
    pass.dispatchWorkgroups(Math.max(1, Math.ceil(bodyCount / this.workgroupSize)), 1, 1); pass.end();
    if (timing && this.querySet) encoder.resolveQuerySet(this.querySet, 0, 2, this.resolveBuffer, 0);
    return Math.max(1, Math.ceil(bodyCount / this.workgroupSize));
  }
  dispose() { if (this.bindGroup) this.bindGroup.dispose(); if (this.pipeline) this.pipeline.dispose(); if (this.querySet) this.querySet.destroy(); if (this.resolveBuffer) this.resolveBuffer.destroy(); this.bindGroup = this.pipeline = this.querySet = this.resolveBuffer = null; }
}

/* ================================================================ World */
export class GPUPhysicsWorld {
  constructor(backend, {
    maxBodies = 1024, gravity = [0, -9.81, 0], fixedTimeStep = 1 / 60, maxSubSteps = 4, maxDelta = 0.1,
    mode = 'auto', groundY = -1, ground = true, restitution = 0.4, linearDamping = 0.01, angularDamping = 0.05,
    autoGpuThreshold = 64, label = 'gpu-physics', collision = false, solverIterations = 4, friction = 0.5, constraints = true, gpuCollision = false, broadphase = 'auto', cellSize = 0, maxPairs = 65536, gpuContacts = false, maxContacts = 65536, solverMode = 'auto', gpuSolverThreshold = 64, angularInertia = 'isotropic'
  } = {}) {
    if (!backend) throw new TypeError('GPUPhysicsWorld: Backend が必要です。');
    if (!PHYSICS_MODES.includes(mode)) throw new RangeError('GPUPhysicsWorld: mode は ' + PHYSICS_MODES.join(' | ') + '。');
    if (!Number.isInteger(maxBodies) || maxBodies < 1) throw new RangeError('GPUPhysicsWorld: maxBodies は 1 以上。');
    this.backend = backend; this.label = label;
    this.maxBodies = maxBodies; this.bodyCount = 0;
    this.gravity = Array.from(gravity);
    this.groundY = groundY; this.ground = !!ground; this.restitution = restitution;
    this.linearDamping = linearDamping; this.angularDamping = angularDamping;
    this._mode = mode; this.autoGpuThreshold = autoGpuThreshold;
    this.scheduler = new GPUPhysicsScheduler({ fixedTimeStep, maxSubSteps, maxDelta });
    this.gpuSupported = !!backend.computeSupported;
    this.effectiveMode = this._resolveMode();
    this.buffer = null; this.pipeline = null; this.instancedMesh = null;
    this._cpu = new Float32Array(maxBodies * GPU_PHYSICS_FLOATS);
    this._initialized = false; this.disposed = false; this.lost = false; this._stateDirty = true;
    this.collisionEnabled = !!collision; this.friction = friction; this.gpuCollision = !!gpuCollision; this.broadphaseMode = broadphase; this.cellSize = cellSize; this.maxPairs = maxPairs; this.gpuBroadphase = null; this._bpMs = 0; this._pairReadbackMs = 0;
    this.gpuContacts = null; this.gpuContactsEnabled = !!gpuContacts; this.maxContacts = maxContacts; this.solverMode = solverMode; this.gpuSolverThreshold = gpuSolverThreshold; this.angularInertia = angularInertia === 'isotropic' ? 'isotropic' : 'world'; this._contactReadbackMs = 0;
    this.collisionSolver = new GPUCollisionSolver({ restitution, friction, iterations: solverIterations, groundY: ground ? groundY : null });
    this.constraintSystem = constraints ? new GPUConstraintSystem() : null;
    this.activeBodyCount = 0; this._lastCollision = null; this._lastConstraint = null;
    this.collisionEvents = []; this.onCollisionEvent = null; this._contactFrames = new Map(); this._eventFrame = 0;
    this.stats = { tick: 0, substeps: 0, bodies: 0, activeBodies: 0, gpuSteps: 0, cpuSteps: 0, lastCpuMs: 0, lastGpuMs: null, bufferBytes: 0, instanceOutput: false, contacts: 0, pairs: 0, constraintCount: 0, lastSolveMs: 0, collisionSkipped: false, gpuSolved: false, gpuSolverContacts: 0, gpuContactCount: 0, gpuContactOverflow: 0, contactReadbackMs: 0, solverMode: solverMode, effectiveSolverMode: 'cpu' };
  }
  _resolveMode() {
    if (!this.gpuSupported) return 'cpu';
    if (this._mode === 'gpu') return 'gpu';
    if (this._mode === 'auto') return this.bodyCount >= this.autoGpuThreshold ? 'gpu' : 'cpu';
    return 'cpu';
  }
  async initialize() {
    if (this.disposed) throw new MassiveEngineError('GPUPhysicsWorld は破棄済みです。', 'E_DISPOSED');
    if (this._initialized) return this;
    if (!this.gpuSupported) { this._initialized = true; this.stats.bufferBytes = 0; return this; } // WebGL2: CPU ミラーのみ
    this.buffer = new GPUPhysicsBuffer(this.backend, this.maxBodies);
    this.pipeline = new GPUPhysicsPipeline(this.backend, this.buffer, { label: this.label });
    await this.pipeline.initialize();
    if (this.gpuSupported && this.gpuCollision) {
      this.gpuBroadphase = new GPUComputeBroadphase(this.backend, this.buffer.state.buffer, { maxBodies: this.maxBodies, maxPairs: this.maxPairs, cellSize: this.cellSize || 2, label: this.label + ':broadphase' });
      await this.gpuBroadphase.initialize();
    }
    if (this.gpuSupported && this.gpuContactsEnabled && this.gpuBroadphase) {
      this.gpuContacts = new GPUComputeContacts(this.backend, this.buffer.state.buffer, this.gpuBroadphase.pairs, { maxBodies: this.maxBodies, maxContacts: this.maxContacts, groundY: this.ground ? this.groundY : null, label: this.label + ':contacts' });
      await this.gpuContacts.initialize();
    }
    this._initialized = true;
    this.stats.bufferBytes = this.buffer.bytes;
    return this;
  }
  setMode(mode) { if (!PHYSICS_MODES.includes(mode)) throw new RangeError('GPUPhysicsWorld.setMode: ' + mode); this._mode = mode; this.effectiveMode = this._resolveMode(); if (this.effectiveMode === 'gpu') this._stateDirty = true; return this; }
  pause() { this.scheduler.pause(); return this; }
  resume() { this.scheduler.resume(); return this; }
  reset() { this.scheduler.reset(); this.stats.tick = 0; this.stats.substeps = 0; return this; }
  setFixedTimeStep(dt) { if (!(dt > 0)) throw new RangeError('setFixedTimeStep: 正の数が必要です。'); this.scheduler.fixed.fixedDt = dt; return this; }
  setMaxSubSteps(n) { if (!Number.isInteger(n) || n < 1) throw new RangeError('setMaxSubSteps: 1 以上の整数。'); this.scheduler.fixed.maxSubSteps = n; return this; }
  captureInitialState() { this._initialState = this._cpu.slice(0, this.bodyCount * GPU_PHYSICS_FLOATS); return this; }
  /** Scheduler と tick をリセットし、captureInitialState() があれば初期状態へ戻す。 */
  resetState() {
    this.scheduler.reset(); this.stats.tick = 0; this.stats.substeps = 0;
    if (this._initialState) { this._cpu.set(this._initialState); this._stateDirty = true; if (this.effectiveMode === 'gpu' && this.buffer) this.uploadState(); if (this.stats.instanceOutput) this._writeInstanceOutputCPU(); }
    return this;
  }
  _assertReady() {
    if (this.disposed) throw new MassiveEngineError('GPUPhysicsWorld は破棄済みです。', 'E_DISPOSED');
    if (this.backend.lost) throw new MassiveEngineError('WebGPU デバイスが失われました。', 'E_DEVICE_LOST');
    if (!this._initialized) throw new MassiveEngineError('GPUPhysicsWorld は未初期化です。await initialize() を呼んでください。', 'E_BACKEND_NOT_READY');
  }
  addBody({ position = [0, 0, 0], radius = 0.5, mass = 1, velocity = [0, 0, 0], angularVelocity = [0, 0, 0], orientation = [0, 0, 0, 1], invInertia = null, shape = 'sphere', halfExtents = null, layer = 1, mask = 0xffffffff, trigger = false } = {}) {
    if (this.bodyCount >= this.maxBodies) throw new MassiveEngineError('GPUPhysicsWorld: maxBodies を超えました。', 'E_BUFFER_LIMIT');
    const i = this.bodyCount++, o = i * GPU_PHYSICS_FLOATS, s = this._cpu, u = new Uint32Array(s.buffer, s.byteOffset, s.length);
    s[o] = position[0]; s[o + 1] = position[1]; s[o + 2] = position[2]; s[o + 3] = radius;
    s[o + 4] = orientation[0]; s[o + 5] = orientation[1]; s[o + 6] = orientation[2]; s[o + 7] = orientation[3];
    s[o + 8] = velocity[0]; s[o + 9] = velocity[1]; s[o + 10] = velocity[2]; s[o + 11] = this.linearDamping;
    s[o + 12] = angularVelocity[0]; s[o + 13] = angularVelocity[1]; s[o + 14] = angularVelocity[2]; s[o + 15] = this.angularDamping;
    const invMass = mass > 0 ? 1 / mass : 0;
    s[o + 19] = invMass; s[o + 23] = mass;
    const isBox = shape === 'box';
    const hx = isBox ? Math.max(1e-4, halfExtents ? halfExtents[0] : radius) : radius;
    const hy = isBox ? Math.max(1e-4, halfExtents ? halfExtents[1] : radius) : radius;
    const hz = isBox ? Math.max(1e-4, halfExtents ? halfExtents[2] : radius) : radius;
    // 局所逆慣性: 箱は異方性（対角）、球は等方。ユーザー指定の invInertia は等方として扱う。
    if (invInertia !== null && invInertia !== undefined) { s[o + 24] = s[o + 25] = s[o + 26] = invInertia; }
    else if (mass > 0 && isBox) { s[o + 24] = 3 / (mass * (hy * hy + hz * hz)); s[o + 25] = 3 / (mass * (hx * hx + hz * hz)); s[o + 26] = 3 / (mass * (hx * hx + hy * hy)); }
    else { const inertia = mass > 0 ? 2.5 / (mass * radius * radius) : 0; s[o + 24] = s[o + 25] = s[o + 26] = inertia; }
    u[o + 28] = i; u[o + 29] = isBox ? SHAPE_BOX : SHAPE_SPHERE; u[o + 30] = 1; u[o + 31] = layer >>> 0;
    s[o + 44] = hx; s[o + 45] = hy; s[o + 46] = hz;
    u[o + 47] = mask >>> 0;
    if (trigger) u[o + 27] |= 1; else u[o + 27] &= ~1;
    s[o + 32] = position[0] - hx; s[o + 33] = position[1] - hy; s[o + 34] = position[2] - hz;
    s[o + 36] = position[0] + hx; s[o + 37] = position[1] + hy; s[o + 38] = position[2] + hz;
    s[o + 40] = position[0]; s[o + 41] = position[1]; s[o + 42] = position[2]; s[o + 43] = radius;
    this.activeBodyCount++;
    this.stats.bodies = this.bodyCount; this.stats.activeBodies = this.activeBodyCount;
    this._stateDirty = true;
    this.effectiveMode = this._resolveMode();
    return i;
  }
  /** body を無効化する（index は再利用しない。拘束の参照が壊れないように alive フラグ方式）。 */
  removeBody(index) {
    if (!Number.isInteger(index) || index < 0 || index >= this.bodyCount) throw new RangeError('GPUPhysicsWorld.removeBody: index が範囲外です。');
    const o = index * GPU_PHYSICS_FLOATS, u = new Uint32Array(this._cpu.buffer, this._cpu.byteOffset, this._cpu.length);
    if (u[o + 30] === 0) return false;
    u[o + 30] = 0; this.activeBodyCount--; this.stats.activeBodies = this.activeBodyCount;
    this._stateDirty = true;
    if (this.stats.instanceOutput && this.instancedMesh) {
      const ig = this.instancedMesh._gpu.get(this.backend);
      if (ig && this.buffer && this.buffer.instanceOutput && index * 64 + 64 <= this.buffer.instanceOutput.size) {
        this.backend.device.queue.writeBuffer(this.buffer.instanceOutput, index * 64, new Float32Array(16));
      }
    }
    return true;
  }
  /** 便利 API: body を作りハンドルを返す。 */
  addRigidBody(opts = {}) { return new GPURigidBody(this, this.addBody(opts)); }
  getBody(index) { return new GPURigidBody(this, index); }
  applyForce(index, force) { const o = index * GPU_PHYSICS_FLOATS; this._cpu[o + 16] += force[0]; this._cpu[o + 17] += force[1]; this._cpu[o + 18] += force[2]; this._stateDirty = true; return this; }
  applyTorque(index, torque) { const o = index * GPU_PHYSICS_FLOATS; this._cpu[o + 20] += torque[0]; this._cpu[o + 21] += torque[1]; this._cpu[o + 22] += torque[2]; this._stateDirty = true; return this; }

  /** 既存 PhysicsWorld から body（球/箱の中心・半径・質量・速度）を取り込む。 */
  fromPhysicsWorld(world) {
    if (!world || !world.pos || !world.vel) throw new TypeError('GPUPhysicsWorld.fromPhysicsWorld: PhysicsWorld が必要です。');
    const n = Math.min(world.count, this.maxBodies);
    for (let i = 0; i < n; i++) {
      if (world.alive && world.alive[i] === 0) continue;
      const ext = world.ext ? Math.max(world.ext[i * 3], world.ext[i * 3 + 1], world.ext[i * 3 + 2]) : 0.5;
      this.addBody({ position: [world.pos[i * 3], world.pos[i * 3 + 1], world.pos[i * 3 + 2]], velocity: world.vel ? [world.vel[i * 3], world.vel[i * 3 + 1], world.vel[i * 3 + 2]] : [0, 0, 0], radius: ext, mass: world.invMass && world.invMass[i] > 0 ? 1 / world.invMass[i] : 0 });
    }
    return this;
  }
  /** シミュレーション結果を既存 PhysicsWorld の pos / vel へ書き戻す（互換ブリッジ）。 */
  applyToPhysicsWorld(world) {
    if (!world || !world.pos) throw new TypeError('GPUPhysicsWorld.applyToPhysicsWorld: PhysicsWorld が必要です。');
    const n = Math.min(world.count, this.bodyCount);
    for (let i = 0; i < n; i++) {
      const o = i * GPU_PHYSICS_FLOATS;
      world.pos[i * 3] = this._cpu[o]; world.pos[i * 3 + 1] = this._cpu[o + 1]; world.pos[i * 3 + 2] = this._cpu[o + 2];
      if (world.vel) { world.vel[i * 3] = this._cpu[o + 8]; world.vel[i * 3 + 1] = this._cpu[o + 9]; world.vel[i * 3 + 2] = this._cpu[o + 10]; }
    }
    if (world._listsDirty !== undefined) world._listsDirty = true;
    return this;
  }
  /** InstancedMesh の matrix buffer を compute の出力先にする（描画のための readback をしない）。 */
  bindInstanceOutput(instancedMesh) {
    if (!this.gpuSupported || typeof this.backend._instanced !== 'function') throw new MassiveEngineError('bindInstanceOutput は WebGPU バックエンドが必要です。', 'E_BACKEND_UNSUPPORTED');
    if (!instancedMesh || instancedMesh.type !== 'InstancedMesh') throw new TypeError('bindInstanceOutput: InstancedMesh が必要です。');
    const ig = this.backend._instanced(instancedMesh);
    if (ig.capacity < this.maxBodies) throw new MassiveEngineError('InstancedMesh の capacity が maxBodies より小さいです。', 'E_BUFFER_LIMIT');
    // 初回だけ CPU 側の行列・色を同期し、以後は GPU が matrix を書く（Renderer は再アップロードしない）。
    ig.dirty = false;
    for (const chunk of instancedMesh.chunks) chunk.uploadDirty = false;
    this.instancedMesh = instancedMesh;
    this.buffer.bindInstanceOutput(ig.matrix, this.maxBodies);
    if (this.pipeline) this.pipeline._rebuildBindGroup();
    this.stats.instanceOutput = true;
    return this;
  }
  _writeParams(dt, subStep) {
    const ab = new ArrayBuffer(GPU_PHYSICS_PARAMS_BYTES), f = new Float32Array(ab), u = new Uint32Array(ab);
    f[0] = this.gravity[0]; f[1] = this.gravity[1]; f[2] = this.gravity[2]; f[3] = dt;
    f[4] = this.restitution; f[5] = this.groundY; f[6] = this.ground ? 1 : 0; f[7] = this.bodyCount;
    u[16] = this.bodyCount; u[17] = (this.ground ? 1 : 0) | (this.stats.instanceOutput ? 2 : 0); u[18] = this.stats.tick; u[19] = subStep;
    this.backend.device.queue.writeBuffer(this.buffer.params.handle, 0, ab);
  }
  _substep(h, subStep) {
    this._assertReady();
    const t0 = now();
    if (this.effectiveMode === 'gpu') {
      this.buffer.ensureCapacity(this.bodyCount);
      if (this._stateDirty) this.uploadState();
      this._writeParams(h, subStep);
      const encoder = this.backend.device.createCommandEncoder({ label: 'gpu-physics-step' });
      this.pipeline.dispatch(encoder, this.bodyCount, { timing: this.backend.gpuPhysicsTiming !== false });
      this.backend.device.queue.submit([encoder.finish()]);
      this.stats.gpuSteps++;
    } else {
      integrateBodiesCPU(this._cpu, this.bodyCount, h, { gravity: this.gravity, groundY: this.groundY, ground: this.ground, restitution: this.restitution });
      if (this.stats.instanceOutput && this.instancedMesh) this._writeInstanceOutputCPU();
      this.stats.cpuSteps++;
    }
    this.stats.tick++; this.stats.substeps = subStep + 1;
    this.stats.lastCpuMs = now() - t0;
  }
  _writeInstanceOutputCPU() {
    const ig = this.instancedMesh._gpu.get(this.backend); if (!ig || !this.buffer.instanceOutput) return;
    const out = new Float32Array(this.bodyCount * 16), s = this._cpu;
    for (let i = 0; i < this.bodyCount; i++) {
      const o = i * GPU_PHYSICS_FLOATS, m = i * 16, r = s[o + 3];
      const q = [s[o + 4], s[o + 5], s[o + 6], s[o + 7]];
      const x = q[0], y = q[1], z = q[2], w = q[3];
      const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
      out[m] = (1 - 2 * (yy + zz)) * r; out[m + 1] = 2 * (xy + wz) * r; out[m + 2] = 2 * (xz - wy) * r; out[m + 3] = 0;
      out[m + 4] = 2 * (xy - wz) * r; out[m + 5] = (1 - 2 * (xx + zz)) * r; out[m + 6] = 2 * (yz + wx) * r; out[m + 7] = 0;
      out[m + 8] = 2 * (xz + wy) * r; out[m + 9] = 2 * (yz - wx) * r; out[m + 10] = (1 - 2 * (xx + yy)) * r; out[m + 11] = 0;
      out[m + 12] = s[o]; out[m + 13] = s[o + 1]; out[m + 14] = s[o + 2]; out[m + 15] = 1;
    }
    this.backend.device.queue.writeBuffer(this.buffer.instanceOutput, 0, out);
    ig.dirty = false;
  }
  /** 1 フレーム分。固定ステップを回し、実際の substep 数を返す。 */
  step(dt) {
    this._assertReady();
    const n = this.scheduler.advance(dt, (h, i) => this._substep(h, i));
    this.stats.substeps = n;
    if (n && (this.collisionEnabled || (this.constraintSystem && this.constraintSystem.constraints.length))) {
      if (this.effectiveMode === 'gpu') this.stats.collisionSkipped = true; // GPU モードの Hybrid は stepAsync を使う
      else this._solveCPU();
    }
    return n;
  }
  /** GPU 積分 + CPU Collision/Constraint（Hybrid）。GPU モードでは 1 フレーム 1 回だけ readback する。 */
  async stepAsync(dt) {
    this._assertReady();
    const n = this.scheduler.advance(dt, (h, i) => this._substep(h, i));
    this.stats.substeps = n;
    if (n) await this._solveHybrid();
    return n;
  }
  _solveCPU(options = {}) {
    const t0 = now(), h = this.scheduler.fixedTimeStep;
    this._lastCollision = this.collisionEnabled ? this.collisionSolver.solve(this._cpu, this.bodyCount, h, { groundY: this.ground ? this.groundY : null, restitution: this.restitution, friction: this.friction, broadphase: this.broadphaseMode, cellSize: this.cellSize, pairs: options.pairs || null }) : null;
    this._lastConstraint = this.constraintSystem ? this.constraintSystem.solve(this._cpu, this.bodyCount, h) : null;
    this.stats.lastSolveMs = now() - t0;
    if (this._lastCollision) { this.stats.contacts = this._lastCollision.contacts; this.stats.pairs = this._lastCollision.pairs; }
    this.stats.constraintCount = this.constraintSystem ? this.constraintSystem.constraints.length : 0;
    if (this._lastCollision) this._processContactEvents(this.collisionSolver.lastContacts || []);
    if (this.stats.instanceOutput && this.instancedMesh) this._writeInstanceOutputCPU();
    return { collision: this._lastCollision, constraints: this._lastConstraint };
  }
  _processGPUContactEvents(list) {
    const mapped = list.map(c => ({ a: { i: c.a }, b: c.b === 0xFFFFFFFF ? null : { i: c.b }, nx: c.nx, ny: c.ny, nz: c.nz, pen: c.pen, px: c.px, py: c.py, pz: c.pz, key: pairKey(c.a, c.b === 0xFFFFFFFF ? 0xFFFFFF : c.b), trigger: false }));
    return this._processContactEvents(mapped);
  }
  /** Contact の Begin / Stay / End を前フレームと比較して生成する。 */
  _processContactEvents(contacts) {
    this._eventFrame++;
    const seen = new Set(), events = [];
    for (const c of contacts) {
      const key = c.key;
      const prev = this._contactFrames.get(key);
      const type = prev === undefined ? 'begin' : 'stay';
      events.push({ type, key, a: c.a ? c.a.i : -1, b: c.b ? c.b.i : -1, trigger: !!c.trigger, normal: [c.nx, c.ny, c.nz], penetration: c.pen, point: [c.px, c.py, c.pz], frame: this._eventFrame });
      this._contactFrames.set(key, { frame: this._eventFrame, a: c.a ? c.a.i : -1, b: c.b ? c.b.i : -1, trigger: !!c.trigger });
      seen.add(key);
    }
    for (const [key, v] of Array.from(this._contactFrames)) if (!seen.has(key)) { events.push({ type: 'end', key, a: v.a, b: v.b, trigger: v.trigger, frame: this._eventFrame }); this._contactFrames.delete(key); }
    this.collisionEvents = events;
    if (this.onCollisionEvent) for (const e of events) this.onCollisionEvent(e);
    return events;
  }
  /** Collision Layer / Mask / Trigger を設定する。 */
  setCollisionFilter(index, { layer, mask, trigger } = {}) {
    if (!Number.isInteger(index) || index < 0 || index >= this.bodyCount) throw new RangeError('setCollisionFilter: index が範囲外です。');
    const o = index * GPU_PHYSICS_FLOATS, u = new Uint32Array(this._cpu.buffer, this._cpu.byteOffset, this._cpu.length);
    if (layer !== undefined) u[o + 31] = layer >>> 0;
    if (mask !== undefined) u[o + 47] = mask >>> 0;
    if (trigger !== undefined) { if (trigger) u[o + 27] |= 1; else u[o + 27] &= ~1; }
    this._stateDirty = true;
    return this;
  }
  async _solveHybrid() {
    const hasC = this.collisionEnabled, hasK = this.constraintSystem && this.constraintSystem.constraints.length;
    if (!hasC && !hasK) return null;
    this.stats.collisionSkipped = false;
    const t0 = now();
    if (this.effectiveMode === 'gpu') await this.readState();
    const readbackMs = now() - t0;
    let pairs = null;
    this._bpMs = 0; this._pairReadbackMs = 0;
    if (this.gpuBroadphase && this.effectiveMode === 'gpu') {
      const tb = now();
      const encoder = this.backend.device.createCommandEncoder({ label: 'gpu-broadphase' });
      this.gpuBroadphase.encode(encoder, this.bodyCount);
      this.backend.device.queue.submit([encoder.finish()]);
      this._bpMs = now() - tb;
      const tpr = now();
      const bs = await this.gpuBroadphase.readStats();
      if (bs.overflowCells === 0 && bs.overflowPairs === 0) pairs = (await this.gpuBroadphase.readPairs()).pairs;
      this._pairReadbackMs = now() - tpr;
      this.stats.gpuBroadphasePairs = pairs ? pairs.length / 2 : 0;
      this.stats.gpuBroadphaseOverflow = bs.overflowCells + bs.overflowPairs;
    }
    // GPU Contact Generation + GPU Contact Solver
    if (this.gpuContacts && pairs) {
      const tc = now();
      const ce = this.backend.device.createCommandEncoder({ label: this.label + ':contacts' });
      this.gpuContacts.encode(ce, pairs.length / 2, this.bodyCount);
      this.backend.device.queue.submit([ce.finish()]);
      const cs = await this.gpuContacts.readStats();
      this.stats.gpuContactCount = cs.written; this.stats.gpuContactOverflow = cs.overflow;
      const useGpuSolver = cs.overflow === 0 && cs.written > 0 && (this.solverMode === 'gpu' || (this.solverMode === 'auto' && cs.written >= this.gpuSolverThreshold));
      if (useGpuSolver) {
        const se = this.backend.device.createCommandEncoder({ label: this.label + ':gpu-solver' });
        this.gpuContacts.solve(se, this.bodyCount, cs.written, { iterations: this.collisionSolver.iterations, restitution: this.restitution, friction: this.friction, angularInertia: this.angularInertia === 'world' ? 1 : 0 });
        this.backend.device.queue.submit([se.finish()]);
        const list = await this.gpuContacts.readContacts();
        this._processGPUContactEvents(list.contacts);
        this.stats.gpuSolved = true; this.stats.gpuSolverContacts = list.count;
        this.stats.effectiveSolverMode = 'gpu';
        this._contactReadbackMs = now() - tc;
        this.stats.contactReadbackMs = this._contactReadbackMs;
        return { gpuSolved: true, contacts: list.count };
      }
      this.stats.effectiveSolverMode = 'cpu';
      this._contactReadbackMs = now() - tc; this.stats.contactReadbackMs = this._contactReadbackMs;
    } else {
      this.stats.effectiveSolverMode = 'cpu';
    }
    const solved = this._solveCPU({ pairs });
    if (this.effectiveMode === 'gpu') this.uploadState();
    this.stats.lastReadbackMs = this.effectiveMode === 'gpu' ? readbackMs : 0;
    this.stats.broadphaseMs = this._bpMs;
    this.stats.pairReadbackMs = this._pairReadbackMs;
    return solved;
  }
  /** GPU 状態を CPU へ読み戻す（検証・互換ブリッジ用。描画経路では使わない）。 */
  async readState({ offset = 0, size = 0 } = {}) {
    this._assertReady();
    if (this.effectiveMode !== 'gpu') return this._cpu.slice(0, this.bodyCount * GPU_PHYSICS_FLOATS);
    const total = size || this.bodyCount * GPU_PHYSICS_STRIDE;
    const bytes = await this.backend.readStorageBuffer(this.buffer.state.buffer, { offset, size: total });
    const f = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    this._cpu.set(f, offset / 4);
    this._stateDirty = false;
    this.stats.lastReadbackBytes = (this.stats.lastReadbackBytes || 0) + bytes.byteLength;
    return this._cpu.slice(0, this.bodyCount * GPU_PHYSICS_FLOATS);
  }
  uploadState() {
    this._assertReady();
    if (!this.buffer) return this;
    this.backend.device.queue.writeBuffer(this.buffer.state.handle, 0, this._cpu.subarray(0, this.bodyCount * GPU_PHYSICS_FLOATS));
    this._stateDirty = false;
    return this;
  }
  get cpuState() { return this._cpu; }
  get tick() { return this.stats.tick; }
  get paused() { return this.scheduler.paused; }
  async readTiming() {
    const pl = this.pipeline; if (!pl || !pl.querySet) return null;
    const device = this.backend.device;
    const staging = device.createBuffer({ size: 16, usage: U().MAP_READ | U().COPY_DST });
    try {
      const encoder = device.createCommandEncoder();
      encoder.copyBufferToBuffer(pl.resolveBuffer, 0, staging, 0, 16);
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1);
      const t = new BigUint64Array(staging.getMappedRange());
      const ms = t[1] > t[0] ? Number(t[1] - t[0]) / 1e6 : null;
      staging.unmap(); this.stats.lastGpuMs = ms; return ms;
    } catch (e) { if (e && e.name === 'AbortError') return null; throw e; }
    finally { try { staging.destroy(); } catch (_) { /* noop */ } }
  }
  dispose() {
    if (this.disposed) return false;
    this.disposed = true;
    if (this.gpuContacts) { this.gpuContacts.dispose(); this.gpuContacts = null; }
    if (this.gpuBroadphase) { this.gpuBroadphase.dispose(); this.gpuBroadphase = null; }
    if (this.pipeline) this.pipeline.dispose();
    if (this.buffer) this.buffer.dispose();
    this.pipeline = null; this.buffer = null; this.instancedMesh = null;
    return true;
  }
}

/* ================================================================ Resource Manager / Manager */
export class GPUPhysicsResourceManager {
  constructor(backend) { this.backend = backend; this.worlds = new Set(); }
  register(world) { this.worlds.add(world); return world; }
  unregister(world) { return this.worlds.delete(world); }
  get bytes() { let b = 0; for (const w of this.worlds) if (w.buffer) b += w.buffer.bytes; return b; }
  dispose() { for (const w of Array.from(this.worlds)) w.dispose(); this.worlds.clear(); return true; }
}

export class GPUPhysicsManager {
  constructor(engine) {
    this.engine = engine; this.worlds = new Set(); this.disposed = false;
    this.mode = 'auto'; this.autoGpuThreshold = 64;
    this.resources = engine && engine.renderer ? new GPUPhysicsResourceManager(engine.renderer) : null;
  }
  get supported() { const r = this.engine && this.engine.renderer; return !!(r && r.computeSupported); }
  get effectiveMode() { return this.supported ? this.mode : 'cpu'; }
  async create(config = {}) {
    if (this.disposed) throw new MassiveEngineError('GPUPhysicsManager は破棄済みです。', 'E_DISPOSED');
    const engine = this.engine, backend = engine && engine.renderer;
    if (!backend) throw new MassiveEngineError('レンダラがありません。', 'E_BACKEND_NOT_READY');
    if (typeof engine.isBackendReady === 'boolean' && !engine.isBackendReady) throw new MassiveEngineError('バックエンドの初期化が完了していません。', 'E_BACKEND_NOT_READY');
    const world = new GPUPhysicsWorld(backend, Object.assign({ mode: this.mode, autoGpuThreshold: this.autoGpuThreshold }, config));
    await world.initialize();
    this.worlds.add(world); if (this.resources) this.resources.register(world);
    return world;
  }
  destroy(world) { if (!world) return false; world.dispose(); this.worlds.delete(world); if (this.resources) this.resources.unregister(world); return true; }
  dispose() { if (this.disposed) return false; this.disposed = true; for (const w of Array.from(this.worlds)) w.dispose(); this.worlds.clear(); if (this.resources) this.resources.dispose(); return true; }
}

/* ================================================================ Rigid body handle */
/** GPUPhysicsWorld の body への軽量ハンドル（生成・参照・削除用）。 */
export class GPURigidBody {
  constructor(world, index) { this.world = world; this.index = index; }
  get _o() { return this.index * GPU_PHYSICS_FLOATS; }
  get _u() { return new Uint32Array(this.world.cpuState.buffer, this.world.cpuState.byteOffset, this.world.cpuState.length); }
  get alive() { return this._u[this._o + 30] === 1; }
  get position() { const o = this._o, s = this.world.cpuState; return [s[o], s[o + 1], s[o + 2]]; }
  setPosition(x, y, z) { const o = this._o, s = this.world.cpuState; s[o] = x; s[o + 1] = y; s[o + 2] = z; this.world._stateDirty = true; return this; }
  get velocity() { const o = this._o, s = this.world.cpuState; return [s[o + 8], s[o + 9], s[o + 10]]; }
  setVelocity(x, y, z) { const o = this._o, s = this.world.cpuState; s[o + 8] = x; s[o + 9] = y; s[o + 10] = z; this.world._stateDirty = true; return this; }
  get orientation() { const o = this._o, s = this.world.cpuState; return [s[o + 4], s[o + 5], s[o + 6], s[o + 7]]; }
  get mass() { return this.world.cpuState[this._o + 23]; }
  get invMass() { return this.world.cpuState[this._o + 19]; }
  get radius() { return this.world.cpuState[this._o + 3]; }
  applyForce(x, y, z) { this.world.applyForce(this.index, [x, y, z]); return this; }
  applyTorque(x, y, z) { this.world.applyTorque(this.index, [x, y, z]); return this; }
  remove() { return this.world.removeBody(this.index); }
}
