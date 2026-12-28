// P8: 100K → 1M の段階計測（GPU SPH・Apple M2 / Metal）。
// 使い方: node tests/browser/run-scale.mjs
// 各段階: ウォームアップ 5 ステップ → 10 ステップを個別に計測（中央値・p95）。
// 到達できない段階は症状を記録して停止する。overflow は性能値のみ有効の注記に使う。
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
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
const pageErrors = []; page.on('pageerror', e => pageErrors.push(e.message)); page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
await page.goto(base + '/tests/browser/harness.html'); await page.waitForFunction(() => window.H && window.H.ME);

const stages = [100000, 250000, 500000, 1000000];
const report = { when: new Date().toISOString(), kind: 'p8-scale-stages', adapterMode, env: { platform: process.platform, arch: process.arch, node: process.version }, config: { smoothingRadius: 0.5, spacing: 0.3, substeps: 1, bucketCount: 131072, bucketCapacity: 64, warmup: 5, measured: 10, note: 'P2 の 100K と同じ h=0.5・bucket 設定。箱は粒子雲に合わせて拡大。' }, stages: [] };

for (const N of (process.env.P8_CPU_ONLY === '1' ? [] : stages)) {
  const t0 = Date.now();
  let res;
  try {
    res = await page.evaluate(async N => {
      const { ME } = H;
      const e = ME.create({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
      await e.initializeAsync(); e.stop();
      const adapter = await navigator.gpu.requestAdapter();
      const limits = adapter.limits ? { maxBufferSize: adapter.limits.maxBufferSize, maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize, maxComputeWorkgroupsPerDimension: adapter.limits.maxComputeWorkgroupsPerDimension } : null;
      const info = adapter.info ? { vendor: adapter.info.vendor, architecture: adapter.info.architecture, device: adapter.info.device } : null;
      const h = 0.5, spacing = 0.3, s = Math.ceil(Math.cbrt(N)), side = s * spacing, half = side / 2 + 2;
      const w = new ME.FluidWorld({ renderer: e.renderer }, { maxParticles: N, smoothingRadius: h, substeps: 1 });
      w.addBoundary({ type: 'box', min: [-half, 0, -half], max: [half, side + 4, half] });
      for (let i = 0; i < N; i++) w.addParticle({ position: [(i % s) * spacing - half / 2, 1 + Math.floor(i / s) % s * spacing, Math.floor(i / (s * s)) * spacing - half / 2] });
      const tEnable = performance.now();
      await w.enableGPU({ bucketCount: 131072, bucketCapacity: 64 });
      const enableMs = performance.now() - tEnable;
      if (w.effectiveMode !== 'gpu') throw new Error('enableGPU failed: ' + w.effectiveMode + ' ' + (w.gpuFallbackReason || ''));
      const gpu = w.gpuSolver; gpu.ensureUploaded();
      for (let i = 0; i < 5; i++) gpu.step(1 / 60);
      await e.renderer.device.queue.onSubmittedWorkDone();
      const times = [];
      for (let i = 0; i < 10; i++) { const t = performance.now(); gpu.step(1 / 60); await e.renderer.device.queue.onSubmittedWorkDone(); times.push(performance.now() - t); }
      const rb0 = performance.now(); await gpu.readback(); const readbackMs = performance.now() - rb0;
      const gstats = await gpu.readStats();
      let finite = true; for (let i = 0; i < w.count * 3; i++) if (!Number.isFinite(w.positions[i] + w.velocities[i])) { finite = false; break; }
      const sorted = times.slice().sort((a, b) => a - b), median = sorted[Math.floor(sorted.length / 2)], p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
      const mem = performance.memory ? { jsHeapUsedMB: +(performance.memory.usedJSHeapSize / 1048576).toFixed(1), jsHeapTotalMB: +(performance.memory.totalJSHeapSize / 1048576).toFixed(1) } : { jsHeapUsedMB: null, note: 'performance.memory が無い' };
      const out = { particles: N, steps: 10, warmup: 5, timesMs: times.map(t => +t.toFixed(3)), medianMs: +median.toFixed(3), p95Ms: +p95.toFixed(3), fps: +(1000 / median).toFixed(1), readbackMs: +readbackMs.toFixed(2), readbackMB: +(w.count * 80 / 1048576).toFixed(2), overflowCells: gstats.overflowCells, maxNeighbors: gstats.maxNeighbors, finite, enableMs: +enableMs.toFixed(1), gpuBufferMB: +(gpu.bytes / 1048576).toFixed(2), cpuBufferMB: +(w.memoryBytes / 1048576).toFixed(2), mem, limits, adapterInfo: info };
      w.dispose(); e.dispose();
      return out;
    }, N);
    res.status = 'reached';
  } catch (err) {
    res = { particles: N, status: 'failed', error: String(err && err.message || err).split('\n')[0] };
    report.stages.push(res);
    console.error(`FAIL ${N}: ${res.error}`);
    break;
  }
  res.wallSeconds = +((Date.now() - t0) / 1000).toFixed(1);
  report.stages.push(res);
  console.log(`PASS ${N}: median ${res.medianMs} ms/step (p95 ${res.p95Ms}), overflow ${res.overflowCells}, maxNeighbors ${res.maxNeighbors}, finite ${res.finite}, heap ${res.mem.jsHeapUsedMB} MB, gpuBuf ${res.gpuBufferMB} MB`);
}
// CPU 比較（100K のみ・同条件）
try {
  const cpu = await page.evaluate(async () => {
    const { ME } = H;
    const N = 100000, s = Math.ceil(Math.cbrt(N)), spacing = 0.3, side = s * spacing, half = side / 2 + 2;
    const w = new ME.FluidWorld(null, { maxParticles: N, smoothingRadius: 0.5, substeps: 1 });
    w.addBoundary({ type: 'box', min: [-half, 0, -half], max: [half, side + 4, half] });
    for (let i = 0; i < N; i++) w.addParticle({ position: [(i % s) * spacing - half / 2, 1 + Math.floor(i / s) % s * spacing, Math.floor(i / (s * s)) * spacing - half / 2] });
    w.step(1 / 60);
    const t = performance.now(); w.step(1 / 60); w.step(1 / 60); const ms = (performance.now() - t) / 2;
    let finite = true; for (let i = 0; i < w.count * 3; i++) if (!Number.isFinite(w.positions[i] + w.velocities[i])) { finite = false; break; }
    w.dispose();
    return { particles: N, steps: 2, msPerStep: +ms.toFixed(2), fps: +(1000 / ms).toFixed(1), finite };
  });
  report.cpuComparison = cpu;
  console.log(`CPU 100K: ${cpu.msPerStep} ms/step (${cpu.fps} fps), finite ${cpu.finite}`);
} catch (err) { report.cpuComparison = { error: String(err && err.message || err).split('\n')[0] }; }

report.pageErrors = pageErrors;
writeFileSync(path.join(ROOT, process.env.P8_CPU_ONLY === '1' ? 'tests/browser/report-scale-cpu.json' : 'tests/browser/report-scale.json'), JSON.stringify(report, null, 2));
console.log('\nadapter=' + adapterMode + '  stages reached: ' + report.stages.filter(s => s.status === 'reached').length + '/' + stages.length);
await browser.close(); server.close();
