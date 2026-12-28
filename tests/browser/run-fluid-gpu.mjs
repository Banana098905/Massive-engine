// P5-J: GPU SPH Fluid Solver の実ブラウザ E2E。
// 使い方: MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-fluid-gpu.mjs
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { startServer } from '../../tools/serve.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const req = createRequire(import.meta.url);
const { chromium } = req('playwright');
const server = await startServer(0, ROOT), port = server.address().port, base = `http://localhost:${port}`;
const adapterMode = process.env.MASSIVE_WEBGPU_ADAPTER || 'metal';
const launchArgs = adapterMode === 'metal'
  ? ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist']
  : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'];
const browser = await chromium.launch({ headless: true, args: launchArgs });
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
const results = []; let page, pageErrors = [];
async function fresh() {
  if (page) await page.close();
  page = await browser.newPage({ viewport: { width: 800, height: 600 } }); pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message)); page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
  await page.goto(base + '/tests/browser/harness.html'); await page.waitForFunction(() => window.H && window.H.ME);
}
async function T(name, fn, { timeout = 180000 } = {}) {
  if (only && !name.includes(only)) return;
  const t0 = Date.now(); let r;
  try {
    await fresh();
    const detail = await Promise.race([fn(page), new Promise((_, rej) => setTimeout(() => rej(new Error('タイムアウト ' + timeout + 'ms')), timeout))]);
    if (pageErrors.length) throw new Error('ページエラー: ' + pageErrors.join(' | '));
    r = { name, ok: true, ms: Date.now() - t0, detail: JSON.stringify(detail) };
  } catch (e) { r = { name, ok: false, ms: Date.now() - t0, detail: String(e.message || e).split('\n')[0] }; }
  results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${name} (${r.ms}ms) ${r.detail}`);
}
const ev = (p, fn) => p.evaluate(fn);

await T('P5-J: GPU SPH が WebGPU Compute で実行され、CPU と概ね一致する', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const mk = () => { const w = new ME.FluidWorld({ renderer: e.renderer }, { maxParticles: 512, smoothingRadius: 0.5, substeps: 1 }); w.addBoundary({ type: 'box', min: [-3, 0, -3], max: [3, 6, 3] }); for (let i = 0; i < 200; i++) w.addParticle({ position: [(i % 8) * 0.3, 1 + Math.floor(i / 8) % 8 * 0.3, Math.floor(i / 64) * 0.3], velocity: [0, 0, 0] }); return w; };
  const gpu = mk(), cpu = mk();
  const mode = await gpu.enableGPU({ bucketCount: 4096, bucketCapacity: 64 });
  H.assert(mode === 'gpu', 'enableGPU: ' + mode);
  for (let i = 0; i < 10; i++) { await gpu.stepAsync(1 / 60); cpu.step(1 / 60); }
  const st = gpu.statsSnapshot();
  let maxErr = 0, finite = true;
  for (let i = 0; i < gpu.count * 3; i++) { const d = Math.abs(gpu.positions[i] - cpu.positions[i]); if (!Number.isFinite(gpu.positions[i] + gpu.velocities[i])) finite = false; maxErr = Math.max(maxErr, d); }
  H.assert(finite, '非有限値');
  H.assert(st.effectiveMode === 'gpu', 'effective: ' + st.effectiveMode);
  H.assert(st.gpuPasses >= 40, 'passes: ' + st.gpuPasses);
  H.assert(st.gpuMaxNeighbors > 0, 'maxNeighbors: ' + st.gpuMaxNeighbors);
  H.assert(maxErr < 1.5, 'CPU/GPU 誤差: ' + maxErr);
  gpu.dispose(); cpu.dispose(); e.dispose();
  return { particles: gpu.count, mode, passes: st.gpuPasses, maxNeighbors: st.gpuMaxNeighbors, overflow: st.gpuOverflowCells, maxErr: +maxErr.toFixed(4) };
}), { timeout: 120000 });

await T('P5-J: Neighbor Overflow 時は CPU へ安全にフォールバックする', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const w = new ME.FluidWorld({ renderer: e.renderer }, { maxParticles: 256, smoothingRadius: 0.8, substeps: 1 });
  for (let i = 0; i < 128; i++) w.addParticle({ position: [(i % 4) * 0.1, (Math.floor(i / 4) % 4) * 0.1, Math.floor(i / 16) * 0.1] });
  const mode = await w.enableGPU({ bucketCount: 16, bucketCapacity: 1 });
  H.assert(mode === 'gpu', 'enable: ' + mode);
  await w.stepAsync(1 / 60);
  const st = w.statsSnapshot();
  H.assert(st.gpuOverflowCells > 0, 'overflow が記録されていない');
  H.assert(st.effectiveMode === 'cpu', 'CPU に戻っていない: ' + st.effectiveMode);
  H.assert(/overflow/.test(st.gpuFallbackReason || ''), '理由: ' + st.gpuFallbackReason);
  H.assert(w.positions.every(Number.isFinite), 'NaN');
  w.dispose(); e.dispose();
  return { overflow: st.gpuOverflowCells, effectiveMode: st.effectiveMode, reason: st.gpuFallbackReason };
}), { timeout: 120000 });

await T('P5-J: Compute 非対応（WebGL2 相当）は CPU Solver で effectiveMode=cpu', p => ev(p, async () => {
  const { ME } = H;
  const w = new ME.FluidWorld({ renderer: { computeSupported: false } }, { maxParticles: 64, smoothingRadius: 0.5 });
  for (let i = 0; i < 32; i++) w.addParticle({ position: [i * 0.1, 1, 0] });
  const mode = await w.enableGPU();
  H.assert(mode === 'cpu', 'mode: ' + mode);
  H.assert(w.gpuSolver === null, 'GPU Solver を作っている');
  w.step(1 / 60);
  H.assert(w.positions.every(Number.isFinite), 'NaN');
  w.dispose();
  return { requested: w.requestedMode, effective: w.effectiveMode };
}), { timeout: 60000 });

/* ---------------- P2: 各 Pass 単独・resize・長時間・100K ---------------- */

await T('P2: GPU SPH の各 Pass を単独実行し、中間状態を検証する', p => ev(p, async () => {
  const { ME } = H;
  const mkFluid = (e, n, maxParticles = n, extra = {}) => { const w = new ME.FluidWorld({ renderer: e ? e.renderer : null }, Object.assign({ maxParticles, smoothingRadius: 0.5, substeps: 1 }, extra)); const s = Math.ceil(Math.cbrt(n)); for (let i = 0; i < n; i++) w.addParticle({ position: [(i % s) * 0.3, 1 + Math.floor(i / s) % s * 0.3, Math.floor(i / (s * s)) * 0.3] }); w.addBoundary({ type: 'box', min: [-5, 0, -5], max: [5, 10, 5] }); return w; };
  const finiteParticles = w => { for (let i = 0; i < w.count * 3; i++) if (!Number.isFinite(w.positions[i] + w.velocities[i])) return false; for (let i = 0; i < w.count; i++) if (!Number.isFinite(w.densities[i] + w.pressures[i])) return false; return true; };
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' }); await e.initializeAsync(); e.stop();
  const w = mkFluid(e, 128, 256); await w.enableGPU({ bucketCount: 4096, bucketCapacity: 64 }); const gpu = w.gpuSolver, h = 1 / 60;
  H.assert(w.effectiveMode === 'gpu', 'enable: ' + w.effectiveMode);
  const out = {};
  gpu.step(h, ['buildCells']); out.cells = await gpu.readDiagnostics();
  H.assert(out.cells.cellSum === w.count, 'セル挿入数 ' + out.cells.cellSum + ' != 粒子数 ' + w.count);
  H.assert(out.cells.nonZeroCells > 0 && out.cells.cellMax <= 64, 'セル ' + out.cells.nonZeroCells + ' max ' + out.cells.cellMax);
  gpu.step(h, ['densityPressure']); await gpu.readback();
  let minDensity = Infinity; for (let i = 0; i < w.count; i++) minDensity = Math.min(minDensity, w.densities[i]);
  H.assert(minDensity > 0, '密度 ' + minDensity); out.minDensity = +minDensity.toFixed(3);
  gpu.step(h, ['forces']);
  gpu.step(h, ['integrate']); await gpu.readback();
  H.assert(finiteParticles(w), 'Pass 後に非有限値');
  H.assert(Math.abs(w.velocities[1]) > 0, '重力で速度が変わっていない');
  out.velY = +w.velocities[1].toFixed(4);
  w.dispose(); e.dispose();
  return out;
}), { timeout: 120000 });

await T('P2: 粒子数の変更（追加・削除・clear）と容量再確保でクラッシュ・NaN・消失が無い', p => ev(p, async () => {
  const { ME } = H;
  const mkFluid = (e, n, maxParticles = n, extra = {}) => { const w = new ME.FluidWorld({ renderer: e ? e.renderer : null }, Object.assign({ maxParticles, smoothingRadius: 0.5, substeps: 1 }, extra)); const s = Math.ceil(Math.cbrt(n)); for (let i = 0; i < n; i++) w.addParticle({ position: [(i % s) * 0.3, 1 + Math.floor(i / s) % s * 0.3, Math.floor(i / (s * s)) * 0.3] }); w.addBoundary({ type: 'box', min: [-5, 0, -5], max: [5, 10, 5] }); return w; };
  const finiteParticles = w => { for (let i = 0; i < w.count * 3; i++) if (!Number.isFinite(w.positions[i] + w.velocities[i])) return false; for (let i = 0; i < w.count; i++) if (!Number.isFinite(w.densities[i] + w.pressures[i])) return false; return true; };
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' }); await e.initializeAsync(); e.stop();
  const w = mkFluid(e, 200, 512); await w.enableGPU({ bucketCount: 8192, bucketCapacity: 64 }); const gpu = w.gpuSolver;
  for (let i = 0; i < 5; i++) await w.stepAsync(1 / 60);
  const bytes512 = gpu.bytes;
  for (let i = 0; i < 100; i++) w.addParticle({ position: [i % 5 * 0.3, 2, Math.floor(i / 5) % 5 * 0.3] });
  H.assert(w.count === 300, 'count ' + w.count);
  for (let i = 0; i < 5; i++) await w.stepAsync(1 / 60);
  H.assert(w.count === 300 && finiteParticles(w), '追加後に ' + w.count + ' 粒子 / 非有限値');
  for (let i = 0; i < 50; i++) w.removeParticle(i === 0 ? 0 : w.count - 1); // swap-remove を含む
  H.assert(w.count === 250, 'count ' + w.count);
  for (let i = 0; i < 5; i++) await w.stepAsync(1 / 60);
  H.assert(w.count === 250 && finiteParticles(w), '削除後に ' + w.count + ' 粒子 / 非有限値');
  w.clearParticles(); H.assert(w.count === 0, 'clear');
  await w.stepAsync(1 / 60); // 0 粒子は CPU 経路へ安全に落ちる
  w.dispose();
  const w2 = mkFluid(e, 400, 1024); await w2.enableGPU({ bucketCount: 8192, bucketCapacity: 64 }); const gpu2 = w2.gpuSolver;
  H.assert(gpu2.bytes > bytes512, '容量再確保で GPU バッファが増えない: ' + gpu2.bytes + ' vs ' + bytes512);
  for (let i = 0; i < 5; i++) await w2.stepAsync(1 / 60);
  H.assert(w2.count === 400 && finiteParticles(w2), '再確保後に非有限値');
  const out = { bytes512, bytes1024: gpu2.bytes, count: w2.count };
  w2.dispose(); e.dispose();
  return out;
}), { timeout: 180000 });

await T('P2: GPU 長時間安定性（1024 粒子 × 600 ステップ = 10 秒、NaN/発散なし）', p => ev(p, async () => {
  const { ME } = H;
  const mkFluid = (e, n, maxParticles = n, extra = {}) => { const w = new ME.FluidWorld({ renderer: e ? e.renderer : null }, Object.assign({ maxParticles, smoothingRadius: 0.5, substeps: 1 }, extra)); const s = Math.ceil(Math.cbrt(n)); for (let i = 0; i < n; i++) w.addParticle({ position: [(i % s) * 0.3, 1 + Math.floor(i / s) % s * 0.3, Math.floor(i / (s * s)) * 0.3] }); w.addBoundary({ type: 'box', min: [-5, 0, -5], max: [5, 10, 5] }); return w; };
  const finiteParticles = w => { for (let i = 0; i < w.count * 3; i++) if (!Number.isFinite(w.positions[i] + w.velocities[i])) return false; for (let i = 0; i < w.count; i++) if (!Number.isFinite(w.densities[i] + w.pressures[i])) return false; return true; };
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' }); await e.initializeAsync(); e.stop();
  const w = mkFluid(e, 1024, 1024); await w.enableGPU({ bucketCount: 65536, bucketCapacity: 64 }); const gpu = w.gpuSolver; gpu.ensureUploaded();
  const t0 = performance.now(); const checkpoints = []; let maxOverflow = 0;
  for (let s = 1; s <= 600; s++) {
    gpu.step(1 / 60);
    if (s % 100 === 0) {
      await gpu.readback(); const gstats = await gpu.readStats(); maxOverflow = Math.max(maxOverflow, gstats.overflowCells);
      H.assert(finiteParticles(w), 'ステップ ' + s + ' で非有限値');
      let sum = 0, maxSpeed = 0; for (let i = 0; i < w.count; i++) sum += w.densities[i]; for (let i = 0; i < w.count * 3; i++) maxSpeed = Math.max(maxSpeed, Math.abs(w.velocities[i]));
      checkpoints.push({ step: s, avgDensity: +(sum / w.count).toFixed(2), maxSpeed: +maxSpeed.toFixed(2), overflowCells: gstats.overflowCells });
    }
  }
  const ms = performance.now() - t0, st = w.statsSnapshot();
  H.assert(st.effectiveMode === 'gpu', 'effective ' + st.effectiveMode);
  const out = { particles: w.count, steps: 600, simSeconds: 10, wallMs: +ms.toFixed(1), msPerStep: +(ms / 600).toFixed(3), maxOverflowCells: maxOverflow, checkpoints };
  w.dispose(); e.dispose();
  return out;
}), { timeout: 180000 });

await T('P2: 100K 粒子ベンチマーク（GPU）と CPU 比較', p => ev(p, async () => {
  const { ME } = H;
  const mkFluid = (e, n, maxParticles = n, extra = {}) => { const w = new ME.FluidWorld({ renderer: e ? e.renderer : null }, Object.assign({ maxParticles, smoothingRadius: 0.5, substeps: 1 }, extra)); const s = Math.ceil(Math.cbrt(n)); for (let i = 0; i < n; i++) w.addParticle({ position: [(i % s) * 0.3, 1 + Math.floor(i / s) % s * 0.3, Math.floor(i / (s * s)) * 0.3] }); w.addBoundary({ type: 'box', min: [-5, 0, -5], max: [5, 10, 5] }); return w; };
  const finiteParticles = w => { for (let i = 0; i < w.count * 3; i++) if (!Number.isFinite(w.positions[i] + w.velocities[i])) return false; for (let i = 0; i < w.count; i++) if (!Number.isFinite(w.densities[i] + w.pressures[i])) return false; return true; };
  const N = 100000;
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' }); await e.initializeAsync(); e.stop();
  const adapter = await (navigator.gpu ? navigator.gpu.requestAdapter() : null);
  const info = adapter && adapter.info ? { vendor: adapter.info.vendor, architecture: adapter.info.architecture, device: adapter.info.device, description: adapter.info.description } : null;
  const w = mkFluid(e, N, N); await w.enableGPU({ bucketCount: 131072, bucketCapacity: 64 }); const gpu = w.gpuSolver;
  H.assert(w.effectiveMode === 'gpu', 'enable: ' + w.effectiveMode);
  gpu.ensureUploaded();
  for (let i = 0; i < 5; i++) gpu.step(1 / 60);
  await e.renderer.device.queue.onSubmittedWorkDone();
  const steps = 20, t0 = performance.now();
  for (let i = 0; i < steps; i++) gpu.step(1 / 60);
  await e.renderer.device.queue.onSubmittedWorkDone();
  const gpuMs = (performance.now() - t0) / steps;
  const rb0 = performance.now(); await gpu.readback(); const readbackMs = performance.now() - rb0; H.assert(finiteParticles(w), '100K GPU で非有限値');
  const gstats = await gpu.readStats();
  const stG = w.statsSnapshot();
  // CPU: 同一初期状態・同一環境。1 ステップずつ計測（100K は重いため 2 ステップ）。
  const wc = mkFluid(null, N, N); wc.step(1 / 60);
  const c0 = performance.now(); const cSteps = 2; for (let i = 0; i < cSteps; i++) wc.step(1 / 60); const cpuMs = (performance.now() - c0) / cSteps;
  H.assert(finiteParticles(wc), '100K CPU で非有限値');
  const out = { adapter: info ? (info.description || info.device || info.architecture || 'webgpu') : 'webgpu', adapterInfo: info, particles: N, gpu: { steps, msPerStep: +gpuMs.toFixed(3), fps: +(1000 / gpuMs).toFixed(1), overflowCells: gstats.overflowCells, maxNeighbors: gstats.maxNeighbors }, cpu: { steps: cSteps, msPerStep: +cpuMs.toFixed(2), fps: +(1000 / cpuMs).toFixed(1) }, readbackMs: +readbackMs.toFixed(2), readbackMB: +(w.count * 80 / 1048576).toFixed(2), speedup: +(cpuMs / gpuMs).toFixed(1) };
  w.dispose(); wc.dispose(); e.dispose();
  return out;
}), { timeout: 300000 });

await T('P2: GPU / CPU 性能比較（4096 粒子・同一初期状態・10 ステップ）', p => ev(p, async () => {
  const { ME } = H;
  const mkFluid = (e, n, maxParticles = n, extra = {}) => { const w = new ME.FluidWorld({ renderer: e ? e.renderer : null }, Object.assign({ maxParticles, smoothingRadius: 0.5, substeps: 1 }, extra)); const s = Math.ceil(Math.cbrt(n)); for (let i = 0; i < n; i++) w.addParticle({ position: [(i % s) * 0.3, 1 + Math.floor(i / s) % s * 0.3, Math.floor(i / (s * s)) * 0.3] }); w.addBoundary({ type: 'box', min: [-5, 0, -5], max: [5, 10, 5] }); return w; };
  const finiteParticles = w => { for (let i = 0; i < w.count * 3; i++) if (!Number.isFinite(w.positions[i] + w.velocities[i])) return false; for (let i = 0; i < w.count; i++) if (!Number.isFinite(w.densities[i] + w.pressures[i])) return false; return true; };
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' }); await e.initializeAsync(); e.stop();
  const wg = mkFluid(e, 4096, 4096), wc = mkFluid(null, 4096, 4096);
  await wg.enableGPU({ bucketCount: 16384, bucketCapacity: 64 }); const gpu = wg.gpuSolver; gpu.ensureUploaded();
  for (let i = 0; i < 3; i++) gpu.step(1 / 60);
  await e.renderer.device.queue.onSubmittedWorkDone();
  const steps = 10, t0 = performance.now();
  for (let i = 0; i < steps; i++) gpu.step(1 / 60);
  await e.renderer.device.queue.onSubmittedWorkDone();
  const gpuMs = (performance.now() - t0) / steps;
  await gpu.readback();
  const t1 = performance.now(); for (let i = 0; i < steps; i++) wc.step(1 / 60); const cpuMs = (performance.now() - t1) / steps;
  let maxErr = 0; for (let i = 0; i < wg.count * 3; i++) maxErr = Math.max(maxErr, Math.abs(wg.positions[i] - wc.positions[i]));
  H.assert(finiteParticles(wg) && finiteParticles(wc), '非有限値');
  const out = { particles: 4096, steps, gpuMsPerStep: +gpuMs.toFixed(3), cpuMsPerStep: +cpuMs.toFixed(2), speedup: +(cpuMs / gpuMs).toFixed(1), maxErr: +maxErr.toFixed(3) };
  wg.dispose(); wc.dispose(); e.dispose();
  return out;
}), { timeout: 180000 });

const pass = results.filter(r => r.ok).length, fail = results.length - pass;
const bench = results.find(r => r.name.includes('100K'));
if (bench) writeFileSync(path.join(ROOT, 'tests/browser/report-fluid-100k.json'), JSON.stringify({
  when: new Date().toISOString(), kind: 'gpu-fluid-100k-benchmark', adapterMode,
  env: { platform: process.platform, arch: process.arch, node: process.version, note: 'Chromium (Playwright) + WebGPU ' + adapterMode + '. GPU 時間は queue.onSubmittedWorkDone で完了を待って計測（timestamp query ではない）。' },
  pass: bench && bench.ok ? 1 : 0, fail: bench && bench.ok ? 0 : 1,
  result: bench && bench.ok ? JSON.parse(bench.detail) : null
}, null, 2));
const outIdx = process.argv.indexOf('--out');
const outRel = outIdx >= 0 ? process.argv[outIdx + 1] : only ? 'tests/browser/report-fluid-gpu-partial.json' : 'tests/browser/report-fluid-gpu.json';
writeFileSync(path.join(ROOT, outRel), JSON.stringify({
  when: new Date().toISOString(), suite: 'P5-J GPU SPH Fluid + P2 integration', adapterMode,
  note: adapterMode === 'metal' ? 'Chromium + Metal（Apple Silicon 実 GPU）。' : 'Chromium + SwiftShader。実 GPU の結果ではない。',
  pass, fail, partial: !!only, results
}, null, 2));
console.log(`\nadapter=${adapterMode}  結果: ${pass} PASS / ${fail} FAIL`);
await browser.close(); server.close(); process.exit(fail ? 1 : 0);
