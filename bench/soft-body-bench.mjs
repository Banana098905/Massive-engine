// Soft Body（CPU XPBD）ベンチマーク。GPU ソルバは未実装のため CPU のみ。
// 使い方: node bench/soft-body-bench.mjs [--out bench/results/soft-body-cpu.json]
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Geometry } from '../src/geometry.js';
import { SoftBody } from '../src/soft-body.js';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : 'bench/results/soft-body-cpu.json';
const cases = [{ seg: 10 }, { seg: 20 }, { seg: 32 }, { seg: 45 }];
const results = [];
for (const c of cases) {
  const geo = Geometry.plane(2, 2, c.seg, c.seg);
  const b = new SoftBody(null, { geometry: geo, iterations: 8, substeps: 2 });
  b.pin([0, c.seg]);
  for (let i = 0; i < 5; i++) b.step(1 / 60); // warmup
  const t = performance.now();
  const frames = 30;
  for (let i = 0; i < frames; i++) b.step(1 / 60);
  const ms = (performance.now() - t) / frames;
  results.push({ segments: c.seg, nodes: b.nodeCount, constraints: b.constraintCount, iterations: b.solver.iterations, substeps: b.solver.substeps, stepMs: +ms.toFixed(3), memoryBytes: b.memoryBytes });
  b.dispose();
}
const report = { when: new Date().toISOString(), kind: 'soft-body-cpu-benchmark', mode: 'cpu', note: 'CPU XPBD。GPU ソルバは未実装（effectiveMode は常に cpu）。', results };
writeFileSync(path.join(ROOT, out), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
