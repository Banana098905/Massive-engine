// GPU Driven Rendering の実ブラウザ E2E テスト（P4-C）。
// 使い方: MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-gpu-driven.mjs [--only 名前]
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
const HELPERS = `window.GD = {
  mkEngine: async (w = 360, h = 260) => {
    const adapter = navigator.gpu ? await navigator.gpu.requestAdapter() : null;
    const ts = !!(adapter && adapter.features && adapter.features.has('timestamp-query'));
    const e = new H.ME.Engine({ canvas: H.mk(w, h), controls: false, backend: 'webgpu', background: 0x101820, requiredFeatures: ts ? ['timestamp-query'] : [] });
    await e.initializeAsync(); e.stop(); e.camera.setPosition(0, 3, 14); e.camera.lookAt(0, 0, 0); e.addDefaultLights();
    e.renderer.gpuDrivenTiming = ts; e._ts = ts;
    return e;
  },
  setup: async (e, { instances = 200, lods = 1 } = {}) => {
    const ME = H.ME;
    const geo = ME.Geometry.sphere(1.5, 24, 16);
    const levels = lods > 1 ? [{ geometry: geo, maxDistance: 0 }, { geometry: geo, maxDistance: 40 }] : [{ geometry: geo, maxDistance: Infinity }];
    const h = ME.MeshletBuilder.buildLODs(levels, { maxVertices: 64, maxTriangles: 64, clusterSize: 16 });
    await e.gpuDriven.initialize();
    e.gpuDriven.addBlock(h, geo);
    const side = Math.max(1, Math.round(Math.cbrt(instances))), mats = new Float32Array(instances * 16);
    for (let i = 0; i < instances; i++) {
      const o = i * 16; mats[o] = mats[o + 5] = mats[o + 10] = mats[o + 15] = 1;
      mats[o + 12] = (i % side) / side * 30 - 15; mats[o + 13] = (Math.floor(i / side) % side) / side * 20 - 10; mats[o + 14] = (Math.floor(i / (side * side)) / side) * 20 - 10;
    }
    e.gpuDriven.addInstances(h, mats, { material: new ME.Material({ color: 0x66ccff }) });
    e.gpuDriven.commit();
    return { h, mats };
  }
};`;
async function fresh() {
  if (page) await page.close();
  page = await browser.newPage({ viewport: { width: 800, height: 600 } }); pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message)); page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
  await page.goto(base + '/tests/browser/harness.html'); await page.waitForFunction(() => window.H && window.H.ME);
  await page.evaluate(HELPERS);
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

await T('GPU Driven: 実 GPU で Command 生成 → Indirect Draw → 描画', p => ev(p, async () => {
  const { ME } = H, e = await GD.mkEngine(), { h } = await GD.setup(e, { instances: 200 });
  e.gpuDriven.setMode('gpu');
  e.renderOnce();
  const st = await e.gpuDriven.readStats();
  const fr = new ME.Frustum().setFromMatrix(e.camera.viewProjection);
  const cpu = ME.generateDrawCommandsCPU(e.gpuDriven.scene, { frustum: fr, cameraPosition: [0, 3, 14] });
  H.assert(st.overflow === 0, 'overflow');
  H.assert(st.visibleMeshlets > 0, 'visible 0');
  H.assert(st.visibleMeshlets === cpu.stats.visible, `GPU ${st.visibleMeshlets} != CPU ${cpu.stats.visible}`);
  H.assert(st.args[0].instanceCount === st.visibleMeshlets, `args ${st.args[0].instanceCount}`);
  const px = await e.captureAsync();
  H.assert(H.nonBg(px) > 100, '描画が空: ' + H.nonBg(px));
  H.assert(e.renderer.stats.gpuDrivenDraws === 1 && e.renderer.stats.indirectDraws >= 1, 'draw stats: ' + JSON.stringify({ gd: e.renderer.stats.gpuDrivenDraws, ind: e.renderer.stats.indirectDraws }));
  const ts = await e.renderer.readGPUDrivenTiming();
  e.dispose();
  return { objects: 200, meshlets: h.meshletCount, gpuVisible: st.visibleMeshlets, cpuVisible: cpu.stats.visible, tested: st.tested, pixels: H.nonBg(px), gpuTimeMs: ts };
}), { timeout: 60000 });

await T('GPU Driven: LOD を GPU で選択する（近距離 0 / 遠距離 1）', p => ev(p, async () => {
  const e = await GD.mkEngine();
  await GD.setup(e, { instances: 64, lods: 2 });
  e.gpuDriven.setMode('gpu');
  e.renderOnce();
  let st = await e.gpuDriven.readStats();
  const nearLods = Array.from(new Set(st.lods));
  e.camera.setPosition(0, 0, 100); e.camera.lookAt(0, 0, 0);
  e.renderOnce();
  st = await e.gpuDriven.readStats();
  const farLods = Array.from(new Set(st.lods));
  H.assert(nearLods.length === 1 && nearLods[0] === 0, 'near: ' + nearLods);
  H.assert(farLods.length === 1 && farLods[0] === 1, 'far: ' + farLods);
  H.assert(st.lodSwitches > 0, 'lodSwitches: ' + st.lodSwitches);
  e.dispose();
  return { nearLods, farLods, lodSwitches: st.lodSwitches };
}), { timeout: 60000 });

await T('GPU Driven: HZB Occlusion を統合する（ON/OFF）', p => ev(p, async () => {
  const { ME } = H, e = await GD.mkEngine();
  await GD.setup(e, { instances: 256 });
  e.addBox({ size: [40, 40, 1], position: [0, 0, 5], color: 0x334455 });
  e.gpuDriven.setMode('gpu');
  for (let k = 0; k < 6; k++) e.renderOnce();
  const on = await e.gpuDriven.readStats();
  const dbg = { hzb: !!e.renderer._hzb, allowed: e.renderer._occlusionAllowed(e.camera), occlusionMode: e.renderer.occlusionMode, wanted: e.renderer._hzbWanted(), mip: e.renderer._hzb ? e.renderer._hzb.mipCount : 0, flags: e.renderer._gpuDrivenFlags, hzbAvailable: e.renderer._gpuDrivenHZBAvailable, occluded: on.occluded, visible: on.visibleMeshlets, tested: on.tested };
  e.gpuDriven.setOptions({ occlusion: false });
  e.renderOnce();
  const off = await e.gpuDriven.readStats();
  H.assert(on.visibleMeshlets < off.visibleMeshlets, `ON ${on.visibleMeshlets} >= OFF ${off.visibleMeshlets} dbg=${JSON.stringify(dbg)}`);
  e.dispose();
  return { onVisible: on.visibleMeshlets, offVisible: off.visibleMeshlets, occludedDelta: off.visibleMeshlets - on.visibleMeshlets, dbg };
}), { timeout: 60000 });

await T('GPU Driven: Command Buffer Overflow を検出して描画を壊さない', p => ev(p, async () => {
  const { ME } = H, e = await GD.mkEngine();
  e.gpuDriven.setCommandLimit(16);
  await GD.setup(e, { instances: 200 });
  e.gpuDriven.setMode('gpu');
  e.renderOnce();
  const st = await e.gpuDriven.readStats();
  H.assert(st.overflow > 0, 'overflow: ' + st.overflow);
  H.assert(st.args[0].instanceCount <= 16, 'args が上限を超える: ' + st.args[0].instanceCount);
  const px = await e.captureAsync(); H.assert(H.nonBg(px) > 0, '描画が空');
  e.dispose();
  return { overflow: st.overflow, instanceCount: st.args[0].instanceCount, max: 16, pixels: H.nonBg(px) };
}), { timeout: 60000 });

await T('GPU Driven: 動的 Object は変更分だけ Buffer 更新する', p => ev(p, async () => {
  const { ME } = H, e = await GD.mkEngine();
  const { h } = await GD.setup(e, { instances: 1 });
  const mesh = new ME.Mesh(ME.Geometry.sphere(1, 12, 8), new ME.Material({ color: 0xff8040 }));
  e.add(mesh); e.gpuDriven.addMesh(mesh, h); e.gpuDriven.addInstances(h, new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]));
  e.gpuDriven.commit();
  e.gpuDriven.scene.update(); // 初回の dirty を消費
  const a = e.gpuDriven.scene.update();
  mesh.setPosition(5, 0, 0);
  const b = e.gpuDriven.scene.update();
  const c = e.gpuDriven.scene.update();
  H.assert(a === 0, '初期更新: ' + a); H.assert(b === 1, '変更更新: ' + b); H.assert(c === 0, '再更新: ' + c);
  e.dispose();
  return { initial: a, changed: b, unchanged: c };
}), { timeout: 60000 });

await T('GPU Driven: Device Lost で readback が E_DEVICE_LOST・描画停止', p => ev(p, async () => {
  const e = await GD.mkEngine();
  await GD.setup(e, { instances: 16 });
  e.gpuDriven.setMode('gpu'); e.renderOnce();
  e.renderer.device.destroy();
  await new Promise(res => e.renderer.device.lost.then(res));
  await new Promise(r => setTimeout(r, 20));
  H.assert(e.renderer.lost === true, 'lost flag');
  const err = await e.gpuDriven.readStats().then(() => null, x => x);
  H.assert(err && err.code === 'E_DEVICE_LOST', 'readStats: ' + (err && err.code));
  H.assert(e.renderer.render(e.scene, e.camera, {}) === false, '描画が止まらない');
  e.dispose();
  return { readback: 'E_DEVICE_LOST', renderStopped: true };
}), { timeout: 60000 });

await T('GPU Driven: WebGL2 は GPU Driven を偽装せず通常描画を維持', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(240, 180), controls: false, backend: 'webgl2', background: 0x101820 });
  e.camera.setPosition(0, 0, 8); e.camera.lookAt(0, 0, 0); e.addDefaultLights();
  const box = e.addBox({ size: [2, 2, 2], color: 0x66ccff });
  H.assert(e.gpuDriven.effectiveMode === 'cpu', 'effective: ' + e.gpuDriven.effectiveMode);
  H.assert(e.gpuDriven.rendererIntegrated === false, 'rendererIntegrated');
  const px = e.capture(); H.assert(H.nonBg(px) > 100, '通常描画が空');
  e.dispose();
  return { effectiveMode: 'cpu', rendererIntegrated: false, pixels: H.nonBg(px), box: box.type };
}), { timeout: 60000 });

await T('GPU Driven: 全リソース破棄で Registry が空になる', p => ev(p, async () => {
  const e = await GD.mkEngine();
  await GD.setup(e, { instances: 50 });
  e.gpuDriven.setMode('gpu'); e.renderOnce();
  const before = e.renderer.statistics.resources;
  H.assert(before > 0, 'resources: ' + before);
  e.gpuDriven.dispose();
  H.assert(e.renderer.statistics.resources === 0, '破棄後: ' + e.renderer.statistics.resources);
  H.assert(e.renderer._gpuDriven === null, 'backend 参照が残る');
  e.dispose();
  return { before, after: 0 };
}), { timeout: 60000 });

{ // GPU Driven Rendering Lab デモのスモーク
  const t0 = Date.now(); let r;
  try {
    if (page) await page.close();
    page = await browser.newPage({ viewport: { width: 1100, height: 700 } }); pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message)); page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
    await page.goto(base + '/examples/gpu-driven-rendering-demo.html');
    await page.waitForFunction(() => window.__gpuDrivenDemo && window.__gpuDrivenDemo.manager && window.__gpuDrivenDemo.manager.scene && window.__gpuDrivenDemo.manager.scene.commands, null, { timeout: 30000 });
    const st = await page.evaluate(async () => {
      const d = window.__gpuDrivenDemo;
      await new Promise(r => setTimeout(r, 400));
      const gpu = await d.frames(8);
      d.setOptions({ indirect: false });
      const cpu = await d.frames(5);
      d.setOptions({ indirect: true });
      return { gpu: { objects: gpu.objects, visibleMeshlets: gpu.visibleMeshlets, drawCommands: gpu.drawCommands, mode: gpu.mode, triangles: gpu.triangles }, cpu: { visibleMeshlets: cpu.visibleMeshlets, drawCommands: cpu.drawCommands, mode: cpu.mode } };
    });
    if (pageErrors.length) throw new Error(pageErrors.join(' | '));
    if (!(st.gpu.visibleMeshlets > 0 && st.gpu.drawCommands > 0 && st.gpu.mode === 'gpu')) throw new Error('GPU: ' + JSON.stringify(st.gpu));
    if (!(st.cpu.drawCommands > 0)) throw new Error('CPU: ' + JSON.stringify(st.cpu));
    r = { name: 'デモ gpu-driven-rendering-demo.html（GPU / CPU / Indirect 切替）', ok: true, ms: Date.now() - t0, detail: JSON.stringify(st) };
  } catch (e) { r = { name: 'デモ gpu-driven-rendering-demo.html', ok: false, ms: Date.now() - t0, detail: String(e.message || e).split('\n')[0] }; }
  results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name} (${r.ms}ms) ${r.detail}`);
}

const pass = results.filter(r => r.ok).length, fail = results.length - pass;
const outIdx = process.argv.indexOf('--out');
const outRel = outIdx >= 0 ? process.argv[outIdx + 1] : only ? 'tests/browser/report-gpu-driven-partial.json' : 'tests/browser/report-gpu-driven.json';
writeFileSync(path.join(ROOT, outRel), JSON.stringify({
  when: new Date().toISOString(), suite: 'P4-C GPU Driven Rendering real-browser E2E', adapterMode,
  note: adapterMode === 'metal' ? 'Chromium + Metal（Apple Silicon 実 GPU）。' : 'Chromium + SwiftShader（ソフトウェア実装）。実 GPU の結果ではない。',
  pass, fail, results
}, null, 2));
console.log(`\nadapter=${adapterMode}  結果: ${pass} PASS / ${fail} FAIL （tests/browser/report-gpu-driven.json に保存）`);
await browser.close(); server.close(); process.exit(fail ? 1 : 0);
