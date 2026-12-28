// GPU Frustum Culling の実ブラウザ E2E テスト（P3-C）。
// Chromium + --enable-unsafe-webgpu。MASSIVE_WEBGPU_ADAPTER=metal なら Apple Silicon の実 GPU（Metal）。
// 使い方: MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-culling.mjs [--only 名前]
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
  await page.evaluate(PAGE_HELPERS);
}
async function T(name, fn, { timeout = 120000, ignorePageErrors = null } = {}) {
  if (only && !name.includes(only)) return;
  const t0 = Date.now(); let r;
  try {
    await fresh();
    const detail = await Promise.race([fn(page), new Promise((_, rej) => setTimeout(() => rej(new Error('タイムアウト ' + timeout + 'ms')), timeout))]);
    const errors = ignorePageErrors ? pageErrors.filter(m => !ignorePageErrors.test(m)) : pageErrors;
    if (errors.length) throw new Error('ページエラー: ' + errors.join(' | '));
    r = { name, ok: true, ms: Date.now() - t0, detail: detail === undefined ? '' : JSON.stringify(detail) };
  } catch (e) { r = { name, ok: false, ms: Date.now() - t0, detail: String(e.message || e).split('\n')[0] }; }
  results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${name} (${r.ms}ms) ${r.detail}`);
}
const ev = (p, fn) => p.evaluate(fn);

/* ページ内で使う共通ヘルパー。fresh() で window.CH として注入する。 */
const PAGE_HELPERS = `window.CH = (() => {
  const { ME } = H;
  const mkEngine = async (w = 320, h = 240) => { const e = new ME.Engine({ canvas: H.mk(w, h), controls: false, backend: 'webgpu', background: 0x000000 }); await e.initializeAsync(); e.stop(); return e; };
  const mkGrid = (e, n, { span = 40, size = 0.6, position = [0, 0, 0] } = {}) => {
    const im = new ME.InstancedMesh(ME.Geometry.box(size, size, size), new ME.Material({ color: 0x66ccff }), { count: n });
    const side = Math.max(1, Math.round(Math.cbrt(n)));
    for (let i = 0; i < n; i++) {
      const x = (i % side) / Math.max(1, side - 1) - 0.5, y = (Math.floor(i / side) % side) / Math.max(1, side - 1) - 0.5, z = (Math.floor(i / (side * side)) % side) / Math.max(1, side - 1) - 0.5;
      im.setPositionAt(i, position[0] + x * span, position[1] + y * span, position[2] + z * span);
    }
    e.add(im); return im;
  };
  const cpuVisible = (e, im) => {
    const fr = new ME.Frustum().setFromMatrix(e.camera.viewProjection);
    const g = im.geometry.bounds;
    return ME.cullInstancesCPU({ matrices: im.matrices, colors: im.colors, count: im.count, world: im._world, localCenter: g.center, localRadius: g.radius, frustum: fr });
  };
  return { mkEngine, mkGrid, cpuVisible };
})();`;

await T('Culling: 実 GPU で InstancedMesh をカリングし Indirect Draw する', p => ev(p, async () => {
  const { ME } = H, { mkEngine, mkGrid, cpuVisible } = window.CH;
  const e = await mkEngine(); e.camera.setPosition(18, 14, 18); e.camera.lookAt(0, 0, 0);
  const N = 4096, im = mkGrid(e, N, { span: 40, size: 0.5 });
  e.culling.setMode('gpu'); await e.culling.ready();
  e.renderOnce();
  const st = await e.renderer.readInstancedCullingStats(im);
  H.assert(st, 'culling stats が無い');
  H.assert(st.visible > 0 && st.visible < N, `visible=${st.visible} / ${N}`);
  H.assert(e.renderer.stats.indirectDraws >= 1, 'indirectDraws: ' + e.renderer.stats.indirectDraws);
  H.assert(e.renderer.stats.gpuCulledMeshes >= 1, 'gpuCulledMeshes');
  const cpu = cpuVisible(e, im);
  H.assert(st.visible === cpu, `GPU ${st.visible} != CPU ${cpu}`);
  H.assert(e.culling.describe().gpuSupported === true, 'gpuSupported');
  const indirectDraws = e.renderer.stats.indirectDraws;
  im.dispose(); e.dispose();
  return { total: N, gpuVisible: st.visible, cpuVisible: cpu, indirectDraws, gpuTimeMs: st.gpuTimeMs };
}), { timeout: 60000 });

await T('Culling: 既知配置の Sphere 判定（前半=可視 / 後半=カメラ後方）', p => ev(p, async () => {
  const { ME } = H, { mkEngine, mkGrid, cpuVisible } = window.CH;
  const e = await mkEngine(); e.camera.setPosition(0, 0, 0); e.camera.lookAt(0, 0, -1);
  const N = 128, im = new ME.InstancedMesh(ME.Geometry.box(0.5, 0.5, 0.5), new ME.Material({ color: 0x66ccff }), { count: N });
  for (let i = 0; i < N; i++) im.setPositionAt(i, 0, 0, i < 64 ? -5 : 5);
  im.setPosition(1, 0, 0); // InstancedMesh 自体のワールド変換も考慮されること
  e.add(im);
  e.culling.setMode('gpu'); await e.culling.ready(); e.renderOnce();
  const st = await e.renderer.readInstancedCullingStats(im);
  const cpu = cpuVisible(e, im);
  H.assert(st.visible === 64, 'GPU 可視数: ' + st.visible);
  H.assert(cpu === st.visible, `CPU ${cpu} != GPU ${st.visible}`);
  H.assert(e.renderer.stats.indirectDraws === 1, 'indirect');
  im.dispose(); e.dispose();
  return { gpuVisible: st.visible, cpuVisible: cpu, total: N };
}), { timeout: 60000 });

await T('Culling: 汎用 GPU CullingSystem（Sphere / AABB）が CPU 判定と一致', p => ev(p, async () => {
  const { ME } = H, { mkEngine, mkGrid, cpuVisible } = window.CH;
  const e = await mkEngine(); e.camera.setPosition(0, 0, 10); e.camera.lookAt(0, 0, 0); e.camera.updateCamera(320 / 240);
  const fr = new ME.Frustum().setFromMatrix(e.camera.viewProjection);
  const spheres = [], boxes = [];
  for (let i = 0; i < 200; i++) {
    const x = (i % 10 - 5) * 3, y = (Math.floor(i / 10) % 10 - 5) * 2, z = (Math.floor(i / 100) - 0.5) * 40;
    spheres.push({ sphere: { center: [x, y, z], radius: 0.8 } });
    boxes.push({ box: { min: [x - 0.7, y - 0.5, z - 0.3], max: [x + 0.7, y + 0.5, z + 0.3] } });
  }
  const out = {};
  for (const mode of ['sphere', 'aabb']) {
    const sys = await e.culling.create({ maxObjects: 256, mode });
    sys.setObjects(mode === 'sphere' ? spheres : boxes);
    sys.updateCamera(e.camera); sys.dispatch();
    const st = await sys.readStats();
    const cpu = ME.cullObjectsCPU(mode === 'sphere' ? spheres : boxes, fr, mode);
    H.assert(st.visible === cpu.length, mode + ` GPU ${st.visible} != CPU ${cpu.length}`);
    H.assert(st.culled === 200 - cpu.length && st.total === 200, mode + ' stats: ' + JSON.stringify(st));
    const idx = Array.from(await sys.readVisibleIndices()).sort((a, b) => a - b);
    H.assert(JSON.stringify(idx) === JSON.stringify(cpu.slice().sort((a, b) => a - b)), mode + ' index 不一致');
    out[mode] = { visible: st.visible, culled: st.culled };
    sys.dispose();
  }
  e.dispose(); return out;
}), { timeout: 60000 });

await T('Culling: CPU / GPU / Disabled モードの描画と統計', p => ev(p, async () => {
  const { ME } = H, { mkEngine, mkGrid, cpuVisible } = window.CH;
  const e = await mkEngine(); e.camera.setPosition(18, 14, 18); e.camera.lookAt(0, 0, 0);
  const N = 2048, im = mkGrid(e, N, { span: 100, size: 0.7 });
  const shot = async () => { const px = await e.captureAsync(); return H.nonBg(px); };
  e.culling.setMode('disabled'); const a = await shot();
  e.culling.setMode('cpu'); await e.culling.ready(); const b = await shot();
  const cpuStats = { instances: e.renderer.stats.instances, culled: e.renderer.stats.culledInstances };
  e.culling.setMode('gpu'); await e.culling.ready(); const c = await shot();
  const gpuStats = await e.renderer.readInstancedCullingStats(im);
  H.assert(a > 0 && b > 0 && c > 0, `pixels disabled=${a} cpu=${b} gpu=${c}`);
  H.assert(cpuStats.instances > 0 && cpuStats.instances < N, 'CPU visible: ' + cpuStats.instances);
  H.assert(cpuStats.culled === N - cpuStats.instances, 'CPU culled');
  H.assert(gpuStats.visible === cpuStats.instances, `GPU ${gpuStats.visible} != CPU ${cpuStats.instances}`);
  H.assert(e.renderer.stats.indirectDraws >= 1, 'GPU は indirect draw');
  im.dispose(); e.dispose();
  return { pixels: { disabled: a, cpu: b, gpu: c }, cpuVisible: cpuStats.instances, gpuVisible: gpuStats.visible };
}), { timeout: 60000 });

await T('Culling: 空シーン・InstancedMesh 破棄でリソースが残らない', p => ev(p, async () => {
  const { ME } = H, { mkEngine, mkGrid, cpuVisible } = window.CH;
  const e = await mkEngine();
  e.culling.setMode('gpu'); await e.culling.ready();
  H.assert(e.renderOnce() === true, '空シーンの描画');
  const im = new ME.InstancedMesh(ME.Geometry.box(1, 1, 1), new ME.Material(), { count: 0 });
  e.add(im); e.renderOnce();
  H.assert(await e.renderer.readInstancedCullingStats(im) === null, 'count 0 は cull リソースを作らない');
  im.setCount(8); for (let i = 0; i < 8; i++) im.setPositionAt(i, i, 0, -5);
  e.renderOnce();
  const st = await e.renderer.readInstancedCullingStats(im);
  H.assert(st && st.total === 8, 'stats');
  im.dispose();
  H.assert(im._gpu.size === 0, 'GPU キャッシュが残る: ' + im._gpu.size);
  e.dispose();
  return { visible: st.visible };
}), { timeout: 60000 });

await T('Culling: WebGL2 は GPU Culling を偽装せず CPU に落ちる', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(200, 150), controls: false, backend: 'webgl2' });
  H.assert(e.culling.gpuSupported === false, 'gpuSupported');
  e.culling.setMode('gpu');
  H.assert(e.culling.describe().effective === 'cpu', 'effective: ' + e.culling.describe().effective);
  H.assert(e.culling.describe().requested === 'gpu', 'requested');
  const err = await e.culling.create({ maxObjects: 4 }).then(() => null, x => x);
  H.assert(err && err.code === 'E_BACKEND_UNSUPPORTED', 'create: ' + (err && err.code));
  e.addBox({}); e.renderOnce();
  e.dispose();
  return { requested: 'gpu', effective: 'cpu', gpuSupported: false };
}), { timeout: 60000 });

{ // GPU Culling Lab デモのスモーク（UI 状態 → 実際の GPU/Renderer）
  const t0 = Date.now(); let r;
  try {
    if (page) await page.close();
    page = await browser.newPage({ viewport: { width: 1100, height: 700 } }); pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message)); page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
    await page.goto(base + '/examples/gpu-culling-demo.html');
    await page.waitForFunction(() => window.__gpuCullingDemo && window.__gpuCullingDemo.mesh, null, { timeout: 30000 });
    const st = await page.evaluate(async () => {
      const d = window.__gpuCullingDemo;
      await d.setCount(4096);
      await d.setMode('gpu');
      const gpu = { visible: d.stats ? d.stats.visible : null, cpu: d.cpuCount, gpuTimeMs: d.stats ? d.stats.gpuTimeMs : null };
      await d.setMode('cpu');
      const cpuMode = { visible: d.cpuCount, effective: d.engine.culling.describe().effective };
      return { gpu, cpuMode, capacity: d.mesh.count, backend: d.engine.backendName };
    });
    if (pageErrors.length) throw new Error(pageErrors.join(' | '));
    if (!(st.gpu.visible > 0 && st.gpu.visible < st.capacity)) throw new Error('GPU 可視数: ' + JSON.stringify(st));
    if (st.gpu.visible !== st.gpu.cpu) throw new Error('GPU/CPU 不一致: ' + JSON.stringify(st));
    if (!(st.cpuMode.visible > 0)) throw new Error('CPU モード: ' + JSON.stringify(st));
    r = { name: 'デモ gpu-culling-demo.html（モード切替 → GPU 判定 → 描画）', ok: true, ms: Date.now() - t0, detail: JSON.stringify(st) };
  } catch (e) { r = { name: 'デモ gpu-culling-demo.html', ok: false, ms: Date.now() - t0, detail: String(e.message || e).split('\n')[0] }; }
  results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name} (${r.ms}ms) ${r.detail}`);
}

const pass = results.filter(r => r.ok).length, fail = results.length - pass;
const outIdx = process.argv.indexOf('--out');
const outRel = outIdx >= 0 ? process.argv[outIdx + 1] : only ? 'tests/browser/report-culling-partial.json' : 'tests/browser/report-culling.json';
writeFileSync(path.join(ROOT, outRel), JSON.stringify({
  when: new Date().toISOString(), suite: 'P3-C GPU Frustum Culling real-browser E2E', adapterMode,
  note: adapterMode === 'metal' ? 'Chromium + Metal（Apple Silicon 実 GPU）。機能確認であり性能測定ではない。' : 'Chromium + SwiftShader（ソフトウェア実装）。実 GPU の結果ではない。',
  pass, fail, results
}, null, 2));
console.log(`\nadapter=${adapterMode}  結果: ${pass} PASS / ${fail} FAIL （tests/browser/report-culling.json に保存）`);
await browser.close(); server.close(); process.exit(fail ? 1 : 0);
