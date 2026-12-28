// SPH Fluid（CPU）ベンチマーク。GPU ソルバは未実装のため CPU のみ。
// 使い方: node bench/fluid-bench.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { FluidWorld } from '../src/fluid.js';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const counts = [1000, 5000, 10000, 50000];
const results = [];
for (const n of counts) {
  const w = new FluidWorld(null, { maxParticles: n, smoothingRadius: 0.5, substeps: 1, iterations: 1 });
  const s = Math.ceil(Math.cbrt(n));
  for (let i = 0; i < n; i++) w.addParticle({ position: [(i % s) * 0.3, 1 + Math.floor(i / s) % s * 0.3, Math.floor(i / (s * s)) * 0.3] });
  w.addBoundary({ type: 'box', min: [-5, 0, -5], max: [5, 10, 5] });
  w.step(1 / 60); // warmup
  const frames = 3, t = performance.now();
  for (let i = 0; i < frames; i++) w.step(1 / 60);
  const ms = (performance.now() - t) / frames, st = w.statsSnapshot();
  results.push({ particles: n, totalMs: +ms.toFixed(2), densityMs: +st.densityMs.toFixed(2), pressureMs: +st.pressureMs.toFixed(2), neighborMs: +st.neighborMs.toFixed(2), integrateMs: +st.integrateMs.toFixed(2), avgDensity: +st.avgDensity.toFixed(2), avgNeighbors: +st.avgNeighbors.toFixed(1), memoryBytes: st.memoryBytes });
  w.dispose();
}
const report = { when: new Date().toISOString(), kind: 'fluid-sph-cpu-benchmark', mode: 'cpu', note: 'CPU SPH。GPU ソルバは未実装（effectiveMode は常に cpu）。', results };
writeFileSync(path.join(ROOT, 'bench/results/fluid-cpu.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
