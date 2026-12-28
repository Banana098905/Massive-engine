// GPU Occlusion Culling / HZB の実ブラウザ E2E テスト（P4-A）。
// 使い方: MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-occlusion.mjs [--only 名前]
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
  await page.evaluate(SETUP);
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

/* 各テストで共通のシーン構築（window.HC / HR として注入） */
const SETUP = `window.HC = async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu', background: 0x000000 });
  await e.initializeAsync(); e.stop();
  e.camera.setPosition(0, 0, 15); e.camera.lookAt(0, 0, 0);
  e.addBox({ size: [40, 40, 1], position: [0, 0, 0], color: 0x334455 });
  const im = new ME.InstancedMesh(ME.Geometry.box(0.3, 0.3, 0.3), new ME.Material({ color: 0x66ccff }), { count: 2048 });
  for (let i = 0; i < 2048; i++) im.setPositionAt(i, (i % 16) / 15 * 16 - 8, (Math.floor(i / 16) % 8) / 7 * 10 - 5, -5 - Math.floor(i / 128) * 0.5);
  e.add(im);
  e.renderer.cullingTiming = true; e.renderer.occlusionTiming = true;
  return { e, im };
};
window.HR = async (e, im) => {
  const st = await e.renderer.readInstancedCullingStats(im);
  const hzbMs = await e.renderer.readHZBTiming();
  return { st, hzbMs, hzb: e.renderer._hzb };
};`;

await T('Occlusion: HZB を生成し、遮蔽物の後ろのインスタンスを GPU で除外', p => ev(p, async () => {
  const { ME } = H;
  const { e, im } = await window.HC();
  e.culling.setMode('gpu'); e.culling.setOcclusionMode('gpu'); await e.culling.ready();
  for (let k = 0; k < 5; k++) e.renderOnce();
  const { st, hzbMs, hzb } = await window.HR(e, im);
  H.assert(hzb && hzb.mipCount > 1, 'HZB が無い/階層が 1: ' + (hzb && hzb.mipCount));
  H.assert(st, 'stats が無い');
  H.assert(st.occluded > 0, 'Occluded が 0: ' + JSON.stringify(st));
  H.assert(st.visible + st.culled + st.occluded === im.count, '合計が一致しない: ' + JSON.stringify(st));
  H.assert(st.visible < im.count, '可視数が減っていない: ' + st.visible);
  const px = await e.captureAsync(); H.assert(H.nonBg(px) > 100, '描画が空: ' + H.nonBg(px));
  im.dispose(); e.dispose(); H.assert(e.renderer._hzb === null, 'dispose 後も HZB が残る');
  return { ...st, hzbLevels: hzb.mipCount, hzbMs, pixels: H.nonBg(px) };
}), { timeout: 60000 });

await T('Occlusion: OFF にすると従来の Frustum のみに戻る', p => ev(p, async () => {
  const { ME } = H;
  const { e, im } = await window.HC();
  e.culling.setMode('gpu'); e.culling.setOcclusionMode('gpu'); await e.culling.ready();
  for (let k = 0; k < 4; k++) e.renderOnce();
  const on = await e.renderer.readInstancedCullingStats(im);
  e.culling.setOcclusionMode('off');
  for (let k = 0; k < 2; k++) e.renderOnce();
  const off = await e.renderer.readInstancedCullingStats(im);
  const fr = new ME.Frustum().setFromMatrix(e.camera.viewProjection);
  const cpu = ME.cullInstancesCPU({ matrices: im.matrices, colors: im.colors, count: im.count, world: im._world, localCenter: im.geometry.bounds.center, localRadius: im.geometry.bounds.radius, frustum: fr });
  H.assert(on.occluded > 0, 'ON で Occluded が 0');
  H.assert(off.occluded === 0, 'OFF で Occluded が残る: ' + off.occluded);
  H.assert(off.visible === cpu, `OFF の可視数 ${off.visible} != CPU ${cpu}`);
  H.assert(on.visible <= off.visible, 'ON の可視数が OFF より多い');
  im.dispose(); e.dispose();
  return { on: { visible: on.visible, occluded: on.occluded }, off: { visible: off.visible, occluded: off.occluded }, cpu };
}), { timeout: 60000 });

await T('Occlusion: Frustum OFF でも Occlusion 単独で描画対象を減らす', p => ev(p, async () => {
  const { ME } = H;
  const { e, im } = await window.HC();
  e.culling.setMode('gpu'); e.culling.setFrustumCulling(false); e.culling.setOcclusionMode('gpu'); await e.culling.ready();
  for (let k = 0; k < 5; k++) e.renderOnce();
  const st = await e.renderer.readInstancedCullingStats(im);
  H.assert(st.culled === 0, 'Frustum OFF なのに culled: ' + st.culled);
  H.assert(st.occluded > 0, 'Occluded が 0: ' + JSON.stringify(st));
  H.assert(st.visible + st.occluded === im.count, '合計: ' + JSON.stringify(st));
  im.dispose(); e.dispose();
  return st;
}), { timeout: 60000 });

await T('Occlusion: カメラ移動直後は時間的誤判定を避けて無効化し、静止後に再開', p => ev(p, async () => {
  const { ME } = H;
  const { e, im } = await window.HC();
  e.culling.setMode('gpu'); e.culling.setOcclusionMode('gpu'); await e.culling.ready();
  for (let k = 0; k < 5; k++) e.renderOnce();
  H.assert((await e.renderer.readInstancedCullingStats(im)).occluded > 0, '静的時に Occluded 0');
  e.camera.setPosition(8, 4, 15); e.camera.lookAt(0, 0, 0); e.renderOnce();
  const moved = await e.renderer.readInstancedCullingStats(im);
  H.assert(moved.occluded === 0, '移動直後に Occlusion が適用された: ' + moved.occluded);
  for (let k = 0; k < 6; k++) e.renderOnce();
  const settled = await e.renderer.readInstancedCullingStats(im);
  H.assert(settled.occluded > 0, '静止後も Occlusion が再開しない: ' + JSON.stringify(settled));
  im.dispose(); e.dispose();
  return { moved: moved.occluded, settled: settled.occluded };
}), { timeout: 60000 });

await T('Occlusion: Resize で HZB を再生成し、深度が無いシーンでも安全', p => ev(p, async () => {
  const { ME } = H;
  const { e, im } = await window.HC();
  e.culling.setMode('gpu'); e.culling.setOcclusionMode('gpu'); await e.culling.ready();
  e.renderOnce();
  const before = { w: e.renderer._hzb.width, h: e.renderer._hzb.height, l0: e.renderer._hzb.levels[0].width };
  e.canvas.style.width = '480px'; e.canvas.style.height = '360px'; e.resize(); e.renderOnce();
  const after = { w: e.renderer._hzb.width, h: e.renderer._hzb.height, l0: e.renderer._hzb.levels[0].width };
  H.assert(after.w === 480 && after.h === 360, 'Resize 後の HZB: ' + JSON.stringify(after));
  H.assert(after.l0 === 240, 'Resize 後の level0: ' + JSON.stringify(after));
  H.assert(before.w === 320 && before.h === 240, 'Resize 前: ' + JSON.stringify(before));
  im.dispose(); e.dispose();
  // 空シーン
  const e2 = new ME.Engine({ canvas: H.mk(160, 120), controls: false, backend: 'webgpu' });
  await e2.initializeAsync(); e2.stop();
  e2.culling.setMode('gpu'); e2.culling.setOcclusionMode('gpu'); await e2.culling.ready();
  H.assert(e2.renderOnce() === true, '空シーンで描画失敗');
  e2.dispose();
  return { before, after };
}), { timeout: 60000 });

await T('Occlusion: WebGL2 は GPU Occlusion を偽装しない', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(200, 150), controls: false, backend: 'webgl2' });
  e.culling.setOcclusionMode('gpu');
  const d = e.culling.describe();
  H.assert(d.occlusionEffective === 'off', 'effective: ' + d.occlusionEffective);
  H.assert(/WebGL2/.test(d.occlusionFallbackReason || ''), '理由: ' + d.occlusionFallbackReason);
  e.culling.setOcclusionMode('cpu');
  H.assert(e.culling.describe().occlusionEffective === 'off', 'CPU も Renderer 未接続');
  H.assert(/未接続/.test(e.culling.occlusionFallbackReason || ''), 'CPU 理由: ' + e.culling.occlusionFallbackReason);
  e.addBox({}); e.renderOnce(); e.dispose();
  return { gpu: 'off', cpu: 'off', note: 'CPU HZB は standalone コンポーネント' };
}), { timeout: 60000 });

{ // Occlusion Culling Lab デモのスモーク
  const t0 = Date.now(); let r;
  try {
    if (page) await page.close();
    page = await browser.newPage({ viewport: { width: 1100, height: 700 } }); pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message)); page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
    await page.goto(base + '/examples/occlusion-culling-demo.html');
    await page.waitForFunction(() => window.__occlusionDemo && window.__occlusionDemo.mesh, null, { timeout: 30000 });
    const st = await page.evaluate(async () => {
      const d = window.__occlusionDemo;
      await d.setCount(4096);
      await d.setMode('gpu');
      await new Promise(r => setTimeout(r, 700));
      await d.refresh();
      const on = { ...d.last, levels: d.engine.renderer._hzb ? d.engine.renderer._hzb.mipCount : 0 };
      await d.setOcclusion(false);
      await new Promise(r => setTimeout(r, 300));
      await d.refresh();
      const off = { ...d.last };
      return { on, off, mode: d.engine.culling.describe() };
    });
    if (pageErrors.length) throw new Error(pageErrors.join(' | '));
    if (!(st.on.occluded > 0 && st.on.gpuVisible !== null && st.on.levels > 1)) throw new Error('ON 状態: ' + JSON.stringify(st.on));
    if (st.off.occluded !== 0) throw new Error('OFF 状態: ' + JSON.stringify(st.off));
    r = { name: 'デモ occlusion-culling-demo.html（ON/OFF → GPU 判定）', ok: true, ms: Date.now() - t0, detail: JSON.stringify({ on: { visible: st.on.gpuVisible, occluded: st.on.occluded, hzbMs: st.on.hzbMs }, off: { visible: st.off.gpuVisible, occluded: st.off.occluded }, levels: st.on.levels }) };
  } catch (e) { r = { name: 'デモ occlusion-culling-demo.html', ok: false, ms: Date.now() - t0, detail: String(e.message || e).split('\n')[0] }; }
  results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name} (${r.ms}ms) ${r.detail}`);
}

const pass = results.filter(r => r.ok).length, fail = results.length - pass;
const outIdx = process.argv.indexOf('--out');
const outRel = outIdx >= 0 ? process.argv[outIdx + 1] : only ? 'tests/browser/report-occlusion-partial.json' : 'tests/browser/report-occlusion.json';
writeFileSync(path.join(ROOT, outRel), JSON.stringify({
  when: new Date().toISOString(), suite: 'P4-A Occlusion Culling / HZB real-browser E2E', adapterMode,
  note: adapterMode === 'metal' ? 'Chromium + Metal（Apple Silicon 実 GPU）。' : 'Chromium + SwiftShader（ソフトウェア実装）。実 GPU の結果ではない。',
  pass, fail, results
}, null, 2));
console.log(`\nadapter=${adapterMode}  結果: ${pass} PASS / ${fail} FAIL （tests/browser/report-occlusion.json に保存）`);
await browser.close(); server.close(); process.exit(fail ? 1 : 0);
