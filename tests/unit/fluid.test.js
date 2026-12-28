/* SPH Fluid Foundation の単体テスト（P5-F）。既定は CPU 実装。GPU SPH（P5-J, src/fluid-gpu.js）は FluidWorld.enableGPU() 経由で、WebGPU 実機 E2E は別スイート（report-fluid-gpu.json）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { FluidWorld, FluidGrid, FluidMaterial, FluidSolver, FluidSimulationManager, FLUID_MODES, FLUID_DEFAULTS } from '../../src/fluid.js';

const mkWorld = (o = {}) => new FluidWorld({ renderer: { computeSupported: false } }, Object.assign({ maxParticles: 512, smoothingRadius: 0.4, substeps: 2 }, o));
const lattice = (w, n = 125, spacing = 0.2) => { const s = Math.ceil(Math.cbrt(n)); for (let i = 0; i < n; i++) w.addParticle({ position: [(i % s) * spacing, Math.floor(i / s) % s * spacing + 1, Math.floor(i / (s * s)) * spacing] }); return w; };
const finite = w => { for (let i = 0; i < w.count * 3; i++) if (!Number.isFinite(w.positions[i]) || !Number.isFinite(w.velocities[i])) return false; return true; };

test('Fluid: Neighbor Search は h 以内の近傍を取りこぼさない', () => {
  const n = 300, pos = new Float32Array(n * 3);
  let seed = 5; const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < n * 3; i++) pos[i] = rnd() * 6;
  const h = 0.5, grid = new FluidGrid(h); grid.build(pos, n);
  const out = new Int32Array(128);
  for (let i = 0; i < n; i++) {
    const cnt = grid.query(i, pos, 128, out), found = new Set(Array.from(out.slice(0, cnt)));
    assert.equal(found.size, cnt, '重複');
    assert.ok(!found.has(i), '自分を含む');
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const d = Math.hypot(pos[i * 3] - pos[j * 3], pos[i * 3 + 1] - pos[j * 3 + 1], pos[i * 3 + 2] - pos[j * 3 + 2]);
      if (d < h) assert.ok(found.has(j), `近傍 ${j} が漏れている d=${d}`);
    }
  }
  assert.ok(grid.cellCount > 0);
});

test('Fluid: Density / Pressure / Velocity が有限で発散しない', () => {
  const w = mkWorld(); lattice(w, 216, 0.2); w.addBoundary({ type: 'box', min: [-2, 0, -2], max: [2, 4, 2] });
  for (let i = 0; i < 120; i++) w.step(1 / 60);
  assert.ok(finite(w), '非有限値');
  for (let i = 0; i < w.count; i++) {
    assert.ok(w.densities[i] > 0 && w.densities[i] < 1e9, 'density: ' + w.densities[i]);
    assert.ok(w.pressures[i] >= 0 && w.pressures[i] <= w.material.pressure * 100 + 1e-3, 'pressure: ' + w.pressures[i]);
    assert.ok(w.neighborCounts[i] <= 64);
  }
  const st = w.statsSnapshot();
  assert.ok(Number.isFinite(st.avgDensity) && st.avgDensity > 0);
  assert.ok(Number.isFinite(st.avgSpeed));
});

test('Fluid: Boundary（plane / box / sphere）から出ない', () => {
  const w = mkWorld({ gravity: [0, -9.81, 0] });
  for (let i = 0; i < 60; i++) w.addParticle({ position: [Math.random() * 2 - 1, 1 + Math.random(), Math.random() * 2 - 1], velocity: [(Math.random() - 0.5) * 4, (Math.random() - 0.5) * 4, (Math.random() - 0.5) * 4] });
  w.addBoundary({ type: 'plane', y: 0 }); w.addBoundary({ type: 'box', min: [-5, 0, -5], max: [5, 6, 5] }); w.addBoundary({ type: 'sphere', center: [0, 3, 0], radius: 0.5 });
  for (let i = 0; i < 60; i++) w.step(1 / 60);
  assert.ok(finite(w));
  for (let i = 0; i < w.count; i++) {
    const y = w.positions[i * 3 + 1];
    assert.ok(y >= -1e-3, 'plane を下回る: ' + y);
    assert.ok(Math.abs(w.positions[i * 3]) <= 5.001 && Math.abs(w.positions[i * 3 + 2]) <= 5.001, 'box 外');
  }
});

test('Fluid: Fixed Timestep / Substeps / Iterations の安定性', () => {
  for (const [sub, it] of [[1, 1], [3, 4]]) {
    const w = mkWorld({ substeps: sub, iterations: it }); lattice(w, 64, 0.25);
    assert.equal(w.step(1 / 30), 2, 'substeps: ' + w.solver.stats.substeps);
    for (let i = 0; i < 60; i++) w.step(1 / 60);
    assert.ok(finite(w), `NaN sub=${sub} it=${it}`);
    assert.ok(w.solver.fixedTimeStep === 1 / 60);
  }
  assert.deepEqual(FLUID_MODES, ['cpu']);
  assert.ok(FLUID_DEFAULTS.maxParticles > 0);
});

test('Fluid: Particle 数変更・容量・Material 検証・Manager/Dispose', () => {
  const w = mkWorld({ maxParticles: 8 });
  for (let i = 0; i < 8; i++) assert.equal(w.addParticle({ position: [i, 1, 0] }), i);
  assert.equal(w.addParticle({ position: [9, 9, 9] }), -1, '容量超過');
  assert.equal(w.count, 8);
  w.removeParticle(0);
  assert.equal(w.count, 7);
  assert.equal(w.getParticle(0).alive, true);
  assert.throws(() => w.removeParticle(99), RangeError);
  w.addParticle({ position: [100, 1, 0] }); // swap-remove 後の再利用
  assert.equal(w.count, 8);
  assert.ok(w.memoryBytes > 0);
  assert.throws(() => new FluidMaterial({ viscosity: -1 }), RangeError);
  assert.throws(() => w.addBoundary({ type: 'nope' }), RangeError);
  const mgr = new FluidSimulationManager({ renderer: { computeSupported: true } });
  const f = mgr.create({ maxParticles: 16 });
  assert.equal(mgr.effectiveMode, 'cpu');
  assert.equal(f.effectiveMode, 'cpu');
  assert.equal(mgr.gpuSupported, true, 'GPU は使えるが Fluid ソルバは CPU のみ');
  f.step(1 / 60);
  assert.equal(mgr.dispose(), true); assert.equal(mgr.dispose(), false);
  assert.equal(w.dispose(), true);
});
