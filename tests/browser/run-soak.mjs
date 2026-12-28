// P8: 1時間連続稼働（100K GPU SPH、Apple M2 / Metal）。
// 使い方: node tests/browser/run-soak.mjs [秒数]   （既定 3700 秒 > 3600）
// 1 分ごとにサンプルを記録し、生ログを tests/browser/soak-log.json に書く。
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { startServer } from '../../tools/serve.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const req = createRequire(import.meta.url);
const { chromium } = req('playwright');
const DURATION = process.argv[2] ? +process.argv[2] : 3700;
const server = await startServer(0, ROOT), port = server.address().port, base = `http://localhost:${port}`;
const adapterMode = process.env.MASSIVE_WEBGPU_ADAPTER || 'metal';
const launchArgs = adapterMode === 'metal'
  ? ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist']
  : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'];
const browser = await chromium.launch({ headless: true, args: launchArgs });
const page = await browser.newPage({ viewport: { width: 320, height: 240 } });
const pageErrors = []; page.on('pageerror', e => pageErrors.push(e.message)); page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
await page.goto(base + '/tests/browser/harness.html'); await page.waitForFunction(() => window.H && window.H.ME);

const setup = await page.evaluate(async () => {
  const { ME } = H;
  const e = ME.create({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const N = 100000, h = 0.5, spacing = 0.3, s = Math.ceil(Math.cbrt(N)), side = s * spacing, half = side / 2 + 2;
  const w = new ME.FluidWorld({ renderer: e.renderer }, { maxParticles: N, smoothingRadius: h, substeps: 1 });
  w.addBoundary({ type: 'box', min: [-half, 0, -half], max: [half, side + 4, half] });
  for (let i = 0; i < N; i++) w.addParticle({ position: [(i % s) * spacing - half / 2, 1 + Math.floor(i / s) % s * spacing, Math.floor(i / (s * s)) * spacing - half / 2] });
  await w.enableGPU({ bucketCount: 131072, bucketCapacity: 64 });
  if (w.effectiveMode !== 'gpu') throw new Error('enableGPU failed: ' + w.effectiveMode);
  const gpu = w.gpuSolver; gpu.ensureUploaded();
  for (let i = 0; i < 5; i++) gpu.step(1 / 60);
  await e.renderer.device.queue.onSubmittedWorkDone();
  const adapter = await navigator.gpu.requestAdapter();
  window.__soak = {
    e, w, gpu, heap: () => (performance.memory ? performance.memory.usedJSHeapSize : null),
    async runMinute() {
      const t0 = performance.now(); let steps = 0;
      while (performance.now() - t0 < 60000) { gpu.step(1 / 60); steps++; }
      await e.renderer.device.queue.onSubmittedWorkDone();
      const wallMs = performance.now() - t0;
      const rb0 = performance.now(); await gpu.readback(); const readbackMs = performance.now() - rb0;
      const gstats = await gpu.readStats();
      let finite = true, maxSpeed = 0;
      for (let i = 0; i < w.count * 3; i++) { const v = w.velocities[i]; if (!Number.isFinite(v) || !Number.isFinite(w.positions[i])) { finite = false; break; } maxSpeed = Math.max(maxSpeed, Math.abs(v)); }
      return { steps, wallMs: +wallMs.toFixed(0), msPerStep: +(wallMs / steps).toFixed(3), fps: +(steps / wallMs * 1000).toFixed(1), readbackMs: +readbackMs.toFixed(2), heapMB: window.__soak.heap() === null ? null : +(window.__soak.heap() / 1048576).toFixed(1), overflowCells: gstats.overflowCells, maxNeighbors: gstats.maxNeighbors, finite, maxSpeed: +maxSpeed.toFixed(2), gpuBufferMB: +(gpu.bytes / 1048576).toFixed(2) };
    }
  };
  return { particles: N, adapter: adapter.info ? { vendor: adapter.info.vendor, architecture: adapter.info.architecture } : null, gpuBufferMB: +(gpu.bytes / 1048576).toFixed(2), heapMB: window.__soak.heap() === null ? null : +(window.__soak.heap() / 1048576).toFixed(1), hdr: 'performance.memory = JS ヒープのみ。GPU は計算値（バッファバイト）' };
});

const startedAt = new Date().toISOString();
const samples = []; let error = null;
const tStart = Date.now();
while ((Date.now() - tStart) / 1000 < DURATION) {
  try {
    const s = await page.evaluate(() => window.__soak.runMinute());
    s.minute = samples.length + 1; s.elapsedSec = +((Date.now() - tStart) / 1000).toFixed(0);
    samples.push(s);
    console.log(`min ${s.minute}: ${s.msPerStep} ms/step (${s.fps} fps), heap ${s.heapMB} MB, overflow ${s.overflowCells}, finite ${s.finite}`);
  } catch (err) {
    error = String(err && err.message || err).split('\n')[0];
    console.error('ABORT at minute ' + (samples.length + 1) + ': ' + error);
    break;
  }
}
const endedAt = new Date().toISOString();
const totalSec = +((Date.now() - tStart) / 1000).toFixed(0);
const msList = samples.map(s => s.msPerStep);
const median = arr => { const a = arr.slice().sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : null; };
const first10 = median(msList.slice(0, 10)), last10 = median(msList.slice(-10));
const heaps = samples.map(s => s.heapMB).filter(v => v !== null);
const log = {
  when: endedAt, kind: 'p8-soak', adapterMode, durationRequestedSec: DURATION, startedAt, endedAt, totalSeconds: totalSec,
  config: setup, samples,
  judgment: {
    reached3600: totalSec >= 3600,
    crashedOrDeviceLost: !!error, error,
    nanDetected: samples.some(s => s.finite === false),
    overflowSeen: samples.some(s => s.overflowCells > 0),
    heapMB: heaps.length ? { start: heaps[0], mid: heaps[Math.floor(heaps.length / 2)], end: heaps[heaps.length - 1], min: Math.min(...heaps), max: Math.max(...heaps) } : { note: 'performance.memory が無い' },
    memoryMonotonicSuspect: heaps.length > 2 ? (heaps[heaps.length - 1] > heaps[0] * 1.5 + 50) : null,
    medianMsFirst10Min: first10, medianMsLast10Min: last10,
    perfDegraded: first10 && last10 ? last10 > first10 * 1.25 : null,
    pageErrors
  }
};
writeFileSync(path.join(ROOT, 'tests/browser/soak-log.json'), JSON.stringify(log, null, 2));
console.log('\n' + JSON.stringify(log.judgment, null, 2));
await browser.close(); server.close();
