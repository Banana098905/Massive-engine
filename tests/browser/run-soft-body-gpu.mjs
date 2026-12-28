// P5-I: GPU XPBD Soft Body Solver の実ブラウザ E2E。
// 使い方: MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-soft-body-gpu.mjs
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
const results = []; let page, pageErrors = [];
async function fresh() {
  if (page) await page.close();
  page = await browser.newPage({ viewport: { width: 800, height: 600 } }); pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message)); page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
  await page.goto(base + '/tests/browser/harness.html'); await page.waitForFunction(() => window.H && window.H.ME);
}
async function T(name, fn, { timeout = 180000 } = {}) {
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

await T('P5-I: GPU XPBD Solver が WebGPU Compute で実行され、CPU と概ね一致する', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const mk = () => { const g = ME.Geometry.plane(2, 2, 12, 12); const sb = new ME.SoftBody(null, { geometry: g, iterations: 4, substeps: 1 }); sb.pin([0, 12]); return { sb, g }; };
  const cpu = mk(), gpu = mk();
  gpu.sb.backend = e.renderer;
  const mode = await gpu.sb.enableGPU({ groundY: null });
  H.assert(mode === 'gpu', 'enableGPU: ' + mode);
  for (let i = 0; i < 20; i++) { cpu.sb.step(1 / 60); gpu.sb.step(1 / 60); }
  await gpu.sb.syncGeometryGPU();
  let maxErr = 0;
  for (let i = 0; i < cpu.sb.positions.length; i++) maxErr = Math.max(maxErr, Math.abs(cpu.sb.positions[i] - gpu.sb.positions[i]));
  const st = gpu.sb.statsSnapshot();
  H.assert(st.effectiveMode === 'gpu', 'effective: ' + st.effectiveMode);
  H.assert(st.gpuDispatches > 0 && st.colors > 0, 'dispatches/colors: ' + st.gpuDispatches + '/' + st.colors);
  H.assert(maxErr < 0.5, 'CPU/GPU 誤差が大きすぎる: ' + maxErr);
  H.assert(Number.isFinite(maxErr), 'NaN');
  gpu.sb.dispose(); cpu.sb.dispose(); e.dispose();
  return { nodes: st.nodes, constraints: st.constraints, colors: st.colors, dispatches: st.gpuDispatches, maxErr: +maxErr.toFixed(5), readbackBytes: gpu.sb.gpuSolver ? gpu.sb.gpuSolver.stats.readbackBytes : 0 };
}), { timeout: 120000 });

await T('P5-I: Compute 非対応では CPU Solver へフォールバック（偽装しない）', p => ev(p, async () => {
  const { ME } = H;
  const sb = new ME.SoftBody({ computeSupported: false }, { geometry: ME.Geometry.plane(1, 1, 6, 6) });
  const mode = await sb.enableGPU();
  H.assert(mode === 'cpu', 'effective: ' + mode);
  H.assert(sb.gpuSolver === null, 'GPU Solver を作っている');
  sb.step(1 / 60);
  H.assert(sb.positions.every(Number.isFinite), 'NaN');
  return { requested: sb.requestedMode, effective: sb.effectiveMode };
}), { timeout: 60000 });

const pass = results.filter(r => r.ok).length, fail = results.length - pass;
writeFileSync(path.join(ROOT, 'tests/browser/report-soft-body-gpu.json'), JSON.stringify({
  when: new Date().toISOString(), suite: 'P5-I GPU XPBD Soft Body', adapterMode,
  note: adapterMode === 'metal' ? 'Chromium + Metal（Apple Silicon 実 GPU）。' : 'Chromium + SwiftShader。実 GPU の結果ではない。',
  pass, fail, results
}, null, 2));
console.log(`\nadapter=${adapterMode}  結果: ${pass} PASS / ${fail} FAIL`);
await browser.close(); server.close(); process.exit(fail ? 1 : 0);
