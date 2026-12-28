/*
 * GPU Physics & Simulation Integration（P5-G）。
 *
 * P5-A〜F の各システム（Rigid / Soft Body / Particle / Fluid）を 1 つの
 * PhysicsSimulation で駆動し、Backend 能力・固定ステップ・パイプライン計測・
 * リソース集計・デバッグ情報を統一する。
 *
 *   const sim = engine.physicsSimulation;
 *   sim.attach('rigid', world);
 *   sim.attach('softBody', softBody);
 *   sim.attach('particle', particleSystem);
 *   sim.attach('fluid', fluidWorld);
 *   sim.step(dt);                 // 同期
 *   await sim.stepAsync(dt);      // GPU Hybrid（Rigid の readback を含む場合）
 *   sim.stats();
 *
 * 各システムの実装を置き換えない。GPU / CPU / 未対応は BackendManager が正直に返す。
 */
import { MassiveEngineError, now } from './util.js';
import { FixedTimestep } from './timestep.js';

export const PHYSICS_SYSTEMS = Object.freeze(['rigid', 'softBody', 'particle', 'fluid']);
export const SIMULATION_MODES = Object.freeze(['auto', 'gpu', 'cpu']);
export const PHYSICS_PIPELINE_STAGES = Object.freeze([
  'input-collection', 'force-application', 'broad-phase', 'narrow-phase', 'collision-resolution',
  'rigid-body', 'soft-body', 'particle-interaction', 'fluid', 'transform-synchronization',
  'event-dispatch', 'render-synchronization'
]);

/* ================================================================ Backend */
export class PhysicsBackendManager {
  constructor(engine) {
    this.engine = engine;
    this._modes = new Map(PHYSICS_SYSTEMS.map(s => [s, 'auto']));
    this._enabled = new Map(PHYSICS_SYSTEMS.map(s => [s, true]));
  }
  get renderer() { return this.engine && this.engine.renderer; }
  get backendName() { const e = this.engine; return e && e.backendName ? e.backendName : (this.renderer && this.renderer.backendName) || 'unknown'; }
  get computeSupported() { const r = this.renderer; return !!(r && r.computeSupported); }
  setMode(system, mode) {
    if (!PHYSICS_SYSTEMS.includes(system)) throw new RangeError('PhysicsBackendManager.setMode: 未知の system ' + system + '。');
    if (!SIMULATION_MODES.includes(mode)) throw new RangeError('PhysicsBackendManager.setMode: 未知の mode ' + mode + '。');
    this._modes.set(system, mode); return this;
  }
  getMode(system) { return this._modes.get(system); }
  setEnabled(system, enabled) { if (!PHYSICS_SYSTEMS.includes(system)) throw new RangeError('setEnabled: 未知の system ' + system); this._enabled.set(system, !!enabled); return this; }
  isEnabled(system) { return !!this._enabled.get(system); }
  /** 実際の実行方式。未対応を gpu と偽らない。 */
  capabilitiesFor(system) {
    if (!PHYSICS_SYSTEMS.includes(system)) throw new RangeError('capabilitiesFor: 未知の system ' + system);
    const req = this._modes.get(system), gpu = this.computeSupported;
    let effective, reason = null;
    if (!this._enabled.get(system)) { effective = 'disabled'; reason = 'system disabled'; }
    else if (system === 'rigid') { effective = gpu ? (req === 'cpu' ? 'cpu' : 'gpu') : 'cpu'; if (!gpu) reason = 'Compute unsupported: CPU mirror'; }
    else if (system === 'particle') { effective = gpu ? 'gpu' : 'unsupported'; if (!gpu) reason = 'Compute unsupported'; }
    else if (system === 'softBody' || system === 'fluid') {
      // ファサードの effectiveMode は 'cpu' 固定（World / Body 単位では enableGPU() で GPU になり得る）。
      effective = 'cpu';
      reason = gpu ? 'CPU facade: GPU solver is opt-in per object via enableGPU()' : 'Compute unsupported: CPU fallback';
    }
    else effective = 'cpu';
    return { system, requested: req, effective, gpu: effective === 'gpu', cpu: effective === 'cpu' || effective === 'disabled', enabled: this._enabled.get(system), reason };
  }
  describe() {
    const systems = {};
    for (const s of PHYSICS_SYSTEMS) systems[s] = this.capabilitiesFor(s);
    return { backend: this.backendName, compute: this.computeSupported, systems };
  }
}

/* ================================================================ Scheduler */
export class PhysicsScheduler {
  constructor({ fixedTimeStep = 1 / 60, maxSubSteps = 4, maxDelta = 0.1, timeScale = 1 } = {}) {
    this.fixed = new FixedTimestep({ fixedDt: fixedTimeStep, maxSubSteps, maxFrameDt: maxDelta, timeScale });
    this.tick = 0; this.lastSubSteps = 0;
  }
  get fixedTimeStep() { return this.fixed.fixedDt; }
  get paused() { return this.fixed.paused; }
  get simTime() { return this.tick * this.fixed.fixedDt; }
  get alpha() { return this.fixed.alpha; }
  pause() { this.fixed.pause(); return this; }
  resume() { this.fixed.resume(); return this; }
  reset() { this.fixed.reset(); this.tick = 0; this.lastSubSteps = 0; return this; }
  setTimeScale(v) { this.fixed.setTimeScale(v); return this; }
  advance(dt, stepFn) { this.lastSubSteps = this.fixed.update(dt, (h) => { stepFn(h); this.tick++; }); return this.lastSubSteps; }
}

/* ================================================================ Pipeline */
export class PhysicsPipeline {
  constructor(stages = PHYSICS_PIPELINE_STAGES) { this.order = Array.from(stages); this.handlers = new Map(); this.timings = {}; this.totalMs = 0; this.runs = 0; }
  register(stage, fn) { if (!this.order.includes(stage)) throw new RangeError('PhysicsPipeline.register: 未知の stage ' + stage); if (typeof fn !== 'function') throw new TypeError('handler は関数が必要です。'); this.handlers.set(stage, fn); return this; }
  clear() { this.handlers.clear(); return this; }
  run(context) {
    const t0 = now();
    for (const stage of this.order) {
      const fn = this.handlers.get(stage); if (!fn) { this.timings[stage] = 0; continue; }
      const t = now(); fn(context); this.timings[stage] = now() - t;
    }
    this.totalMs = now() - t0; this.runs++;
    return this;
  }
  async runAsync(context) {
    const t0 = now();
    for (const stage of this.order) {
      const fn = this.handlers.get(stage); if (!fn) { this.timings[stage] = 0; continue; }
      const t = now(); await fn(context); this.timings[stage] = now() - t;
    }
    this.totalMs = now() - t0; this.runs++;
    return this;
  }
}

/* ================================================================ Resources */
export class PhysicsResourceManager {
  constructor() { this.providers = new Map(); this.snapshotData = null; }
  register(name, provider) { if (typeof provider !== 'function') throw new TypeError('provider は関数が必要です。'); this.providers.set(name, provider); return this; }
  unregister(name) { return this.providers.delete(name); }
  snapshot() {
    const systems = {}; let totalBytes = 0, totalCount = 0;
    for (const [name, fn] of this.providers) {
      let r; try { r = fn(); } catch (_) { r = null; }
      const bytes = r && typeof r === 'object' ? (r.bytes || 0) : (typeof r === 'number' ? r : 0);
      const count = r && typeof r === 'object' ? (r.count || 0) : 0;
      systems[name] = { bytes, count }; totalBytes += bytes; totalCount += count;
    }
    this.snapshotData = { systems, totalBytes, totalCount };
    return this.snapshotData;
  }
  dispose() { this.providers.clear(); this.snapshotData = null; return true; }
}

/* ================================================================ Debug */
export class PhysicsDebugRenderer {
  constructor() { this.enabled = false; this.contacts = []; this.nodes = []; this.particles = []; this.lines = []; }
  setEnabled(v) { this.enabled = !!v; return this; }
  pushContact(c) { if (this.enabled) this.contacts.push(c); }
  pushNode(n) { if (this.enabled) this.nodes.push(n); }
  pushParticle(pp) { if (this.enabled) this.particles.push(pp); }
  pushLine(a, b, color = null) { if (this.enabled) this.lines.push({ a: Array.from(a), b: Array.from(b), color }); }
  clear() { this.contacts.length = 0; this.nodes.length = 0; this.particles.length = 0; this.lines.length = 0; return this; }
  snapshot() { return { enabled: this.enabled, counts: { contacts: this.contacts.length, nodes: this.nodes.length, particles: this.particles.length, lines: this.lines.length }, contacts: this.contacts.slice(0, 256), nodes: this.nodes.slice(0, 256), particles: this.particles.slice(0, 256), lines: this.lines.slice(0, 256) }; }
}

/* ================================================================ Simulation facade */
export class PhysicsSimulation {
  constructor(engine, { fixedTimeStep = 1 / 60, maxSubSteps = 4, maxDelta = 0.1 } = {}) {
    if (!engine) throw new TypeError('PhysicsSimulation: Engine が必要です。');
    this.engine = engine;
    this.backends = new PhysicsBackendManager(engine);
    this.scheduler = new PhysicsScheduler({ fixedTimeStep, maxSubSteps, maxDelta });
    this.pipeline = new PhysicsPipeline();
    this.resources = new PhysicsResourceManager();
    this.debug = new PhysicsDebugRenderer();
    this.systems = new Map(PHYSICS_SYSTEMS.map(s => [s, new Set()]));
    this.events = [];
    this.disposed = false;
    this._registerDefaultStages();
  }
  _registerDefaultStages() {
    const p = this.pipeline;
    p.register('input-collection', ctx => { ctx.frame = { events: [] }; });
    p.register('force-application', () => { /* 各システムが内部で重力・外力を適用する */ });
    p.register('broad-phase', () => { /* Rigid/Collision の内部で実行 */ });
    p.register('narrow-phase', () => { /* Rigid/Collision の内部で実行 */ });
    p.register('collision-resolution', ctx => {
      let contacts = 0;
      for (const w of this.systems.get('rigid')) if (w.collisionSolver && w.collisionSolver.stats) contacts += w.collisionSolver.stats.contacts || 0;
      ctx.contacts = contacts;
    });
    p.register('rigid-body', (ctx, h = ctx.dt) => {
      const list = Array.from(this.systems.get('rigid')).filter(w => w && this.backends.isEnabled('rigid'));
      if (!ctx.asyncRigid) { for (const w of list) if (w.step) w.step(h); return; }
      return (async () => { for (const w of list) { if (w.stepAsync) await w.stepAsync(h); else if (w.step) w.step(h); } })();
    });
    p.register('soft-body', (ctx, h = ctx.dt) => { for (const b of this.systems.get('softBody')) if (this.backends.isEnabled('softBody') && b && b.step) b.step(h); });
    p.register('particle-interaction', (ctx, h = ctx.dt) => { for (const s of this.systems.get('particle')) if (this.backends.isEnabled('particle') && s && s.update) s.update(h); });
    p.register('fluid', (ctx, h = ctx.dt) => {
      const list = Array.from(this.systems.get('fluid')).filter(f => this.backends.isEnabled('fluid'));
      if (!ctx.async) { for (const f of list) if (f && f.step) f.step(h); return; }
      return (async () => { for (const f of list) { if (f.stepAsync) await f.stepAsync(h); else if (f.step) f.step(h); } })();
    });
    p.register('transform-synchronization', (ctx) => {
      const list = Array.from(this.systems.get('softBody'));
      if (!ctx.async) { for (const b of list) if (b.syncGeometry) b.syncGeometry(); return; }
      return (async () => { for (const b of list) { if (b.syncGeometryGPU) await b.syncGeometryGPU(); else if (b.syncGeometry) b.syncGeometry(); } })();
    });
    p.register('event-dispatch', ctx => {
      const evs = [];
      for (const w of this.systems.get('rigid')) if (w.collisionEvents && w.collisionEvents.length) evs.push(...w.collisionEvents.map(e => ({ ...e, source: 'rigid' })));
      this.events = evs; ctx.events = evs;
    });
    p.register('render-synchronization', () => { /* InstancedMesh / Geometry 同期は各システムが行う */ });
  }
  attach(system, object) {
    if (!PHYSICS_SYSTEMS.includes(system)) throw new RangeError('PhysicsSimulation.attach: 未知の system ' + system + '。');
    if (!object) throw new TypeError('attach: object が必要です。');
    this.systems.get(system).add(object);
    if (system === 'rigid') this.resources.register('rigid:' + this.systems.get('rigid').size, () => ({ bytes: object.stats ? object.stats.bufferBytes || 0 : 0, count: object.bodyCount || 0 }));
    if (system === 'softBody') this.resources.register('soft:' + this.systems.get('softBody').size, () => ({ bytes: object.memoryBytes || 0, count: object.nodeCount || 0 }));
    if (system === 'particle') this.resources.register('particle:' + this.systems.get('particle').size, () => ({ bytes: object.bufferBytes || 0, count: object.capacity || 0 }));
    if (system === 'fluid') this.resources.register('fluid:' + this.systems.get('fluid').size, () => ({ bytes: object.memoryBytes || 0, count: object.count || 0 }));
    return this;
  }
  detach(system, object) { return this.systems.get(system) ? this.systems.get(system).delete(object) : false; }
  setMode(mode) {
    if (!SIMULATION_MODES.includes(mode)) throw new RangeError('PhysicsSimulation.setMode: 未知の mode ' + mode);
    for (const s of PHYSICS_SYSTEMS) this.backends.setMode(s, mode);
    const e = this.engine;
    if (e.culling) e.culling.setMode(mode === 'cpu' ? 'cpu' : 'gpu');
    if (e.gpuDriven) e.gpuDriven.setMode(mode === 'cpu' ? 'cpu' : mode === 'gpu' ? 'gpu' : 'auto');
    if (e.meshlets) e.meshlets.setMode(mode === 'cpu' ? 'cpu' : mode === 'gpu' ? 'gpu' : 'auto');
    if (e.skinning) e.skinning.defaultMode = mode === 'cpu' ? 'cpu' : mode === 'gpu' ? 'gpu' : 'auto';
    return this;
  }
  setEnabled(system, enabled) { this.backends.setEnabled(system, enabled); return this; }
  step(dt) { this._assert(); return this.scheduler.advance(dt, h => this.pipeline.run({ dt: h, sim: this })); }
  /** GPU Hybrid（Rigid の stepAsync / readback）を含む非同期ステップ。 */
  async stepAsync(dt) {
    this._assert();
    const f = this.scheduler.fixed;
    if (f.paused || !(dt > 0) || !isFinite(dt)) return 0;
    f.acc += Math.min(dt, f.maxFrameDt) * f.timeScale;
    let n = 0;
    while (f.acc >= f.fixedDt && n < f.maxSubSteps) {
      await this.pipeline.runAsync({ dt: f.fixedDt, sim: this, async: true, asyncRigid: true });
      f.acc -= f.fixedDt; n++; this.scheduler.tick++;
    }
    if (f.acc >= f.fixedDt) { f.droppedTime += f.acc - (f.acc % f.fixedDt); f.acc %= f.fixedDt; }
    this.scheduler.lastSubSteps = n;
    return n;
  }
  stats() {
    let rigidBodies = 0, softNodes = 0, particleCount = 0, fluidCount = 0, contacts = 0;
    for (const w of this.systems.get('rigid')) { rigidBodies += w.activeBodyCount || 0; contacts += w.collisionSolver && w.collisionSolver.stats ? w.collisionSolver.stats.contacts || 0 : 0; }
    for (const b of this.systems.get('softBody')) softNodes += b.nodeCount || 0;
    for (const s of this.systems.get('particle')) particleCount += s.capacity || 0;
    for (const f of this.systems.get('fluid')) fluidCount += f.count || 0;
    return {
      activeBodies: rigidBodies, softBodyNodes: softNodes, particleCount, fluidParticleCount: fluidCount, contactCount: contacts,
      collisionPairs: 0, backends: this.backends.describe(), tick: this.scheduler.tick, simulationTime: this.scheduler.simTime,
      pipelineMs: this.pipeline.totalMs, pipelineTimings: { ...this.pipeline.timings }, resources: this.resources.snapshot(),
      debug: this.debug.snapshot(), events: this.events.length
    };
  }
  _assert() { if (this.disposed) throw new MassiveEngineError('PhysicsSimulation は破棄済みです。', 'E_DISPOSED'); }
  dispose() { if (this.disposed) return false; this.disposed = true; for (const set of this.systems.values()) set.clear(); this.pipeline.clear(); this.resources.dispose(); this.debug.clear(); this.events = []; return true; }
}
