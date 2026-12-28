/* 統一 Physics Simulation の単体テスト（P5-G）。実 GPU 統合は run-p5-final-qa で検証する。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { PhysicsSimulation, PhysicsBackendManager, PhysicsScheduler, PhysicsPipeline, PhysicsResourceManager, PhysicsDebugRenderer, PHYSICS_SYSTEMS, PHYSICS_PIPELINE_STAGES, SIMULATION_MODES } from '../../src/physics-integration.js';

function mkEngine(gpu = true) {
  const calls = [];
  return {
    calls, backendName: gpu ? 'webgpu' : 'webgl2', renderer: { computeSupported: gpu },
    culling: { setMode: m => calls.push(['culling', m]) }, gpuDriven: { setMode: m => calls.push(['gpuDriven', m]) },
    meshlets: { setMode: m => calls.push(['meshlets', m]) }, skinning: { defaultMode: 'auto' }
  };
}
function mkSystems() {
  const calls = [];
  return {
    calls,
    rigid: { bodyCount: 3, activeBodyCount: 2, stats: { bufferBytes: 100 }, step: h => calls.push(['rigid', h]), collisionSolver: { stats: { contacts: 1 } }, collisionEvents: [{ type: 'begin', key: 1 }] },
    soft: { nodeCount: 10, memoryBytes: 50, step: h => calls.push(['soft', h]), syncGeometry: () => calls.push(['sync']) },
    part: { capacity: 20, bufferBytes: 30, update: h => calls.push(['part', h]) },
    fluid: { count: 5, memoryBytes: 40, step: h => calls.push(['fluid', h]) }
  };
}

test('P5-G: Backend capabilities は WebGPU / WebGL2 の実状を返す', () => {
  const a = new PhysicsBackendManager(mkEngine(true));
  assert.equal(a.computeSupported, true);
  assert.equal(a.capabilitiesFor('rigid').effective, 'gpu');
  assert.equal(a.capabilitiesFor('particle').effective, 'gpu');
  assert.equal(a.capabilitiesFor('softBody').effective, 'cpu');
  assert.match(a.capabilitiesFor('softBody').reason, /enableGPU/);
  assert.equal(a.capabilitiesFor('fluid').effective, 'cpu');
  const b = new PhysicsBackendManager(mkEngine(false));
  assert.equal(b.capabilitiesFor('rigid').effective, 'cpu');
  assert.equal(b.capabilitiesFor('particle').effective, 'unsupported');
  assert.equal(b.capabilitiesFor('softBody').effective, 'cpu');
  assert.throws(() => b.capabilitiesFor('nope'), RangeError);
  assert.deepEqual(PHYSICS_SYSTEMS, ['rigid', 'softBody', 'particle', 'fluid']);
  assert.deepEqual(SIMULATION_MODES, ['auto', 'gpu', 'cpu']);
});

test('P5-G: Scheduler は固定ステップ・substeps・pause を管理', () => {
  const s = new PhysicsScheduler({ fixedTimeStep: 1 / 60, maxSubSteps: 4 });
  let n = 0;
  assert.equal(s.advance(1 / 30, () => n++), 2);
  assert.equal(n, 2); assert.equal(s.tick, 2);
  assert.equal(s.advance(1 / 120, () => n++), 0);
  assert.equal(s.advance(1 / 120, () => n++), 1);
  s.pause(); assert.equal(s.advance(1 / 60, () => n++), 0);
  s.resume(); assert.equal(s.advance(1 / 60, () => n++), 1);
  s.reset(); assert.equal(s.tick, 0);
  assert.throws(() => s.setTimeScale(-1), RangeError);
});

test('P5-G: Pipeline は 12 段階を順序どおり実行し時間を記録する', () => {
  const p = new PhysicsPipeline(), order = [];
  for (const st of PHYSICS_PIPELINE_STAGES) p.register(st, () => order.push(st));
  p.run({});
  assert.deepEqual(order, Array.from(PHYSICS_PIPELINE_STAGES));
  assert.equal(Object.keys(p.timings).length, 12);
  assert.ok(p.totalMs >= 0 && p.runs === 1);
  assert.throws(() => p.register('nope', () => { }), RangeError);
  assert.throws(() => p.register('rigid-body', 1), TypeError);
});

test('P5-G: ResourceManager / DebugRenderer', () => {
  const r = new PhysicsResourceManager();
  r.register('a', () => ({ bytes: 10, count: 1 })); r.register('b', () => 5);
  const snap = r.snapshot(); assert.equal(snap.totalBytes, 15); assert.equal(snap.totalCount, 1);
  assert.equal(r.unregister('a'), true); assert.equal(r.snapshot().totalBytes, 5);
  const d = new PhysicsDebugRenderer();
  d.pushContact({}); assert.equal(d.snapshot().counts.contacts, 0, '既定は無効');
  d.setEnabled(true); d.pushContact({ a: 0 }); d.pushNode({ i: 0 }); d.pushParticle({}); d.pushLine([0, 0, 0], [1, 1, 1]);
  const s = d.snapshot(); assert.equal(s.counts.contacts, 1); assert.equal(s.counts.nodes, 1); assert.equal(s.counts.particles, 1); assert.equal(s.counts.lines, 1);
  d.clear(); assert.equal(d.snapshot().counts.contacts, 0);
  r.dispose(); assert.equal(r.snapshot().totalBytes, 0);
});

test('P5-G: Simulation が全システムを統合し、無効化・モード・stats・dispose を扱う', () => {
  const engine = mkEngine(true), sim = new PhysicsSimulation(engine), sys = mkSystems();
  assert.deepEqual(PHYSICS_PIPELINE_STAGES.length, 12);
  sim.attach('rigid', sys.rigid); sim.attach('softBody', sys.soft); sim.attach('particle', sys.part); sim.attach('fluid', sys.fluid);
  const n = sim.step(1 / 30);
  assert.equal(n, 2, 'substeps');
  assert.ok(sys.calls.filter(c => c[0] === 'rigid').length === 2, 'rigid');
  assert.ok(sys.calls.filter(c => c[0] === 'soft').length === 2, 'soft');
  assert.ok(sys.calls.filter(c => c[0] === 'part').length === 2, 'particle');
  assert.ok(sys.calls.filter(c => c[0] === 'fluid').length === 2, 'fluid');
  assert.ok(sys.calls.some(c => c[0] === 'sync'), 'transform sync');
  const st = sim.stats();
  assert.equal(st.activeBodies, 2); assert.equal(st.softBodyNodes, 10); assert.equal(st.particleCount, 20); assert.equal(st.fluidParticleCount, 5);
  assert.equal(st.contactCount, 1); assert.equal(st.events, 1); assert.ok(st.pipelineMs >= 0);
  assert.equal(st.resources.totalBytes, 100 + 50 + 30 + 40);
  assert.equal(st.backends.systems.rigid.effective, 'gpu');
  // disable
  sim.setEnabled('rigid', false);
  sys.calls.length = 0; sim.step(1 / 60);
  assert.equal(sys.calls.filter(c => c[0] === 'rigid').length, 0, '無効化');
  assert.equal(sim.stats().backends.systems.rigid.effective, 'disabled');
  sim.setEnabled('rigid', true);
  // mode
  sim.setMode('cpu');
  assert.equal(engine.skinning.defaultMode, 'cpu');
  assert.ok(engine.calls.some(c => c[0] === 'culling' && c[1] === 'cpu'));
  sim.setMode('gpu');
  assert.ok(engine.calls.some(c => c[0] === 'gpuDriven' && c[1] === 'gpu'));
  assert.throws(() => sim.setMode('nope'), RangeError);
  assert.equal(sim.dispose(), true); assert.equal(sim.dispose(), false);
  assert.throws(() => sim.step(1 / 60), e => e.code === 'E_DISPOSED');
});

test('P2: stepAsync は Fluid の stepAsync と Soft Body の syncGeometryGPU に接続する', async () => {
  const engine = mkEngine(true), sim = new PhysicsSimulation(engine), calls = [];
  const fluid = { count: 10, memoryBytes: 0, effectiveMode: 'gpu', step: h => calls.push(['fluid-step', h]), stepAsync: async h => calls.push(['fluid-async', h]) };
  const soft = { nodeCount: 4, memoryBytes: 0, step: h => calls.push(['soft-step', h]), syncGeometry: () => calls.push(['sync']), syncGeometryGPU: async () => calls.push(['sync-gpu']) };
  sim.attach('fluid', fluid); sim.attach('softBody', soft);
  const n = await sim.stepAsync(1 / 60);
  assert.equal(n, 1);
  assert.ok(calls.some(c => c[0] === 'fluid-async'), 'Fluid は stepAsync 経由');
  assert.ok(!calls.some(c => c[0] === 'fluid-step'), '同期 step は呼ばない');
  assert.ok(calls.some(c => c[0] === 'sync-gpu'), 'Soft Body は GPU readback 付き同期');
  assert.equal(sim.stats().backends.systems.fluid.effective, 'cpu', 'ファサードの effectiveMode は cpu 固定');
  sim.dispose();
});
