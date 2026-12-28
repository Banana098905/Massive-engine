// GPU Physics Architecture の実ブラウザ E2E テスト（P5-A）。
// 使い方: MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-gpu-physics.mjs [--only 名前]
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { startServer } from '../../tools/serve.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const req = createRequire(import.meta.url);
const { chromium } = req('playwright');
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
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
async function T(name, fn, { timeout = 120000 } = {}) {
  if (only && !name.includes(only)) return;
  const t0 = Date.now(); let r;
  try {
    await fresh();
    const detail = await Promise.race([fn(page), new Promise((_, rej) => setTimeout(() => rej(new Error('タイムアウト ' + timeout + 'ms')), timeout))]);
    if (pageErrors.length) throw new Error('ページエラー: ' + pageErrors.join(' | '));
    r = { name, ok: true, ms: Date.now() - t0, detail: detail === undefined ? '' : JSON.stringify(detail) };
  } catch (e) { r = { name, ok: false, ms: Date.now() - t0, detail: String(e.message || e).split('\n')[0] }; }
  results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${name} (${r.ms}ms) ${r.detail}`);
}
const ev = (p, fn) => p.evaluate(fn);

await T('Physics: 実 GPU の積分が CPU ミラーと一致し、固定ステップが動く', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const w = await e.gpuPhysics.create({ maxBodies: 64, mode: 'gpu', autoGpuThreshold: 1, gravity: [0, -9.81, 0], ground: false });
  H.assert(w.effectiveMode === 'gpu', 'mode: ' + w.effectiveMode);
  for (let i = 0; i < 32; i++) w.addBody({ position: [(i % 8) - 4, 10 + Math.floor(i / 8), 0], radius: 0.5, mass: 1, velocity: [0.1 * i, 0, -0.05 * i] });
  const cpu = w.cpuState.slice(0, 32 * ME.GPU_PHYSICS_FLOATS);
  for (let i = 0; i < 10; i++) { w.step(1 / 60); ME.integrateBodiesCPU(cpu, 32, 1 / 60, { gravity: [0, -9.81, 0], ground: false }); }
  const gpu = await w.readState();
  let maxErr = 0;
  for (let i = 0; i < 32; i++) {
    const o = i * ME.GPU_PHYSICS_FLOATS;
    for (let k = 0; k < 3; k++) maxErr = Math.max(maxErr, Math.abs(gpu[o + k] - cpu[o + k]), Math.abs(gpu[o + 8 + k] - cpu[o + 8 + k]));
  }
  H.assert(w.tick === 10, 'tick: ' + w.tick);
  H.assert(maxErr < 1e-3, 'CPU/GPU 最大誤差: ' + maxErr);
  w.reset(); H.assert(w.step(1 / 30) === 2, 'substeps: ' + w.step(1 / 30));
  w.pause(); H.assert(w.step(1 / 60) === 0, 'pause'); w.resume();
  const gpuMs = await w.readTiming();
  w.dispose(); e.dispose();
  return { bodies: 32, maxErr, tick: 10, gpuTimeMs: gpuMs };
}), { timeout: 60000 });

await T('Physics: instance 出力を GPU が書き、Renderer が readback なしで描画', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  e.camera.setPosition(0, 5, 16); e.camera.lookAt(0, 2, 0); e.addDefaultLights();
  const N = 64, w = await e.gpuPhysics.create({ maxBodies: N, mode: 'gpu', autoGpuThreshold: 1, ground: true, groundY: -1 });
  for (let i = 0; i < N; i++) w.addBody({ position: [(i % 8) * 1.2 - 4, 3 + Math.floor(i / 8) * 1.1, 0], radius: 0.4, mass: 1 });
  const im = new ME.InstancedMesh(ME.Geometry.sphere(1, 12, 8), new ME.Material({ color: 0x66ccff }), { count: N });
  for (let i = 0; i < N; i++) im.setColorAt(i, 0.4, 0.7, 1);
  e.add(im);
  w.bindInstanceOutput(im);
  for (let k = 0; k < 10; k++) w.step(1 / 60);
  const state = await w.readState();
  const ig = im._gpu.get(e.renderer);
  const m = new Float32Array((await e.renderer.readStorageBuffer({ handle: ig.matrix, size: ig.matrix.size }, { offset: 0, size: 64 })).buffer);
  H.assert(Math.abs(m[12] - state[0]) < 1e-4 && Math.abs(m[13] - state[1]) < 1e-4 && Math.abs(m[14] - state[2]) < 1e-4, `matrix 位置が state と違う m=[${m[12]},${m[13]},${m[14]}] state=[${state[0]},${state[1]},${state[2]}]`);
  H.assert(Math.abs(Math.hypot(m[0], m[1], m[2]) - state[3]) < 1e-4, 'matrix scale != radius');
  H.assert(ig.dirty === false, 'Renderer が再アップロードしようとしている');
  const px = await e.captureAsync();
  H.assert(H.nonBg(px) > 100, '描画が空: ' + H.nonBg(px));
  w.dispose(); im.dispose(); e.dispose();
  return { bodies: N, pixels: H.nonBg(px), firstPosition: [state[0], state[1], state[2]].map(v => +v.toFixed(3)) };
}), { timeout: 60000 });

await T('Physics: Buffer 再利用・Device Lost', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const w = await e.gpuPhysics.create({ maxBodies: 128, mode: 'gpu', autoGpuThreshold: 1 });
  for (let i = 0; i < 100; i++) w.addBody({ position: [0, i, 0], radius: 0.3, mass: 1 });
  w.step(1 / 60);
  const cap = w.buffer.state.capacity;
  for (let i = 0; i < 50; i++) w.step(1 / 60);
  H.assert(w.buffer.state.capacity === cap, 'Buffer が再確保された');
  e.renderer.device.destroy();
  await new Promise(res => e.renderer.device.lost.then(res));
  await new Promise(r => setTimeout(r, 20));
  let code = null;
  try { w.step(1 / 60); } catch (x) { code = x.code; }
  H.assert(code === 'E_DEVICE_LOST', 'step: ' + code);
  w.dispose(); e.dispose();
  return { capacity: cap, deviceLost: code };
}), { timeout: 60000 });

await T('Physics: WebGL2 は CPU ミラーで動作し GPU を偽装しない', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(240, 180), controls: false, backend: 'webgl2', background: 0x101820 });
  e.camera.setPosition(0, 0, 8); e.camera.lookAt(0, 0, 0); e.addDefaultLights();
  const w = await e.gpuPhysics.create({ maxBodies: 8, mode: 'gpu' });
  H.assert(w.effectiveMode === 'cpu', 'effective: ' + w.effectiveMode);
  H.assert(w.buffer === null && w.pipeline === null, 'GPU リソースを作っている');
  w.addBody({ position: [0, 5, 0], radius: 0.5, mass: 1 });
  w.step(1 / 60); w.step(1 / 60);
  H.assert(w.cpuState[1] < 5, '落下していない: ' + w.cpuState[1]);
  let bindCode = null;
  try { w.bindInstanceOutput(e.addBox({})); } catch (x) { bindCode = x.code; }
  H.assert(bindCode === 'E_BACKEND_UNSUPPORTED', 'bind: ' + bindCode);
  const box = e.addBox({ size: [2, 2, 2], color: 0x66ccff });
  const px = e.capture(); H.assert(H.nonBg(px) > 100, '既存描画が空');
  w.dispose(); e.dispose();
  return { effectiveMode: 'cpu', y: +w.cpuState[1].toFixed(3), bindCode, pixels: H.nonBg(px), box: box.type };
}), { timeout: 60000 });

{ // GPU Physics Lab デモのスモーク
  const t0 = Date.now(); let r;
  try {
    if (page) await page.close();
    page = await browser.newPage({ viewport: { width: 1100, height: 700 } }); pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message)); page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
    await page.goto(base + '/examples/gpu-physics-lab.html');
    await page.waitForFunction(() => window.__gpuPhysicsLab && window.__gpuPhysicsLab.world, null, { timeout: 30000 });
    const st = await page.evaluate(async () => {
      const d = window.__gpuPhysicsLab;
      await new Promise(r => setTimeout(r, 400));
      const gpu = await d.frames(10);
      d.setMode('cpu');
      const cpu = await d.frames(5);
      d.setMode('gpu');
      await d.frames(3);
      d.reset();
      return { gpu, cpu, bodies: d.world.bodyCount, bufferBytes: d.world.stats.bufferBytes };
    });
    if (pageErrors.length) throw new Error(pageErrors.join(' | '));
    if (!(st.gpu.tick > 0 && st.gpu.bufferBytes > 0 && st.cpu.mode === 'cpu')) throw new Error('デモ状態: ' + JSON.stringify(st));
    r = { name: 'デモ gpu-physics-lab.html（GPU/CPU 切替・固定ステップ）', ok: true, ms: Date.now() - t0, detail: JSON.stringify(st) };
  } catch (e) { r = { name: 'デモ gpu-physics-lab.html', ok: false, ms: Date.now() - t0, detail: String(e.message || e).split('\n')[0] }; }
  results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name} (${r.ms}ms) ${r.detail}`);
}

const pass = results.filter(x => x.ok).length, fail = results.length - pass;
const outIdx = process.argv.indexOf('--out');
const outRel = outIdx >= 0 ? process.argv[outIdx + 1] : only ? 'tests/browser/report-gpu-physics-partial.json' : 'tests/browser/report-gpu-physics.json';
writeFileSync(path.join(ROOT, outRel), JSON.stringify({
  when: new Date().toISOString(), suite: 'P5-A GPU Physics Architecture real-browser E2E', adapterMode,
  note: adapterMode === 'metal' ? 'Chromium + Metal（Apple Silicon 実 GPU）。' : 'Chromium + SwiftShader（ソフトウェア実装）。実 GPU の結果ではない。',
  pass, fail, results
}, null, 2));
console.log(`\nadapter=${adapterMode}  結果: ${pass} PASS / ${fail} FAIL （tests/browser/report-gpu-physics.json に保存）`);
await browser.close(); server.close(); process.exit(fail ? 1 : 0);
