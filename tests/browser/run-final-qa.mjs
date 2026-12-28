// P4-D 最終統合 QA（Advanced Rendering Lab + WebGL2 フォールバック）。
// 使い方: MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-final-qa.mjs [--only 名前]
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
async function fresh(url) {
  if (page) await page.close();
  page = await browser.newPage({ viewport: { width: 1100, height: 700 } }); pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message)); page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
  await page.goto(base + url);
  if (url.includes('harness')) await page.waitForFunction(() => window.H && window.H.ME);
}
async function T(name, url, ready, fn, { timeout = 180000, check = null } = {}) {
  if (only && !name.includes(only)) return;
  const t0 = Date.now(); let r;
  try {
    await fresh(url);
    if (ready) await page.waitForFunction(ready, null, { timeout: 30000 });
    const detail = await Promise.race([fn(page), new Promise((_, rej) => setTimeout(() => rej(new Error('タイムアウト ' + timeout + 'ms')), timeout))]);
    if (pageErrors.length) throw new Error('ページエラー: ' + pageErrors.join(' | '));
    if (check) check(detail);
    r = { name, ok: true, ms: Date.now() - t0, detail: JSON.stringify(detail) };
  } catch (e) { r = { name, ok: false, ms: Date.now() - t0, detail: String(e.message || e).split('\n')[0] }; }
  results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${name} (${r.ms}ms) ${r.detail}`);
}
const LAB = '/examples/advanced-rendering-lab.html', HARNESS = '/tests/browser/harness.html';
const LAB_READY = () => window.__advancedLab && window.__advancedLab.engine;
const ev = (p, fn) => p.evaluate(fn);

await T('P4-D: Advanced Rendering Lab が全 GPU 機能を同一 Scene で描画', LAB, LAB_READY, p => ev(p, async () => {
  const A = (c, m) => { if (!c) throw new Error(m); };
  const d = window.__advancedLab, s = await d.frames(20);
  A(s.particles && s.particles.active > 0, 'particles: ' + JSON.stringify(s.particles));
  A(s.meshlets && s.meshlets.visible > 0, 'meshlets: ' + JSON.stringify(s.meshlets));
  A(s.gpuDriven && s.gpuDriven.visibleMeshlets > 0, 'gpuDriven: ' + JSON.stringify(s.gpuDriven));
  A(s.culling && s.culling.occlusionEffective === 'gpu', 'occlusion: ' + JSON.stringify(s.culling));
  A(s.rendering.drawCalls > 0, 'drawCalls');
  A(s.capabilities.compute === true, 'compute');
  return { backend: s.backend, mode: s.effectiveMode, particles: s.particles.active, meshlets: s.meshlets.visible, gpuDriven: s.gpuDriven.visibleMeshlets, occlusion: s.culling.occlusionEffective, drawCalls: s.rendering.drawCalls };
}), { check: d => { if (!(d.particles > 0 && d.meshlets > 0 && d.gpuDriven > 0 && d.occlusion === 'gpu')) throw new Error('lab: ' + JSON.stringify(d)); } });

await T('P4-D: 機能トグルと Mode が各 Manager の effectiveMode へ伝播', LAB, LAB_READY, p => ev(p, async () => {
  const A = (c, m) => { if (!c) throw new Error(m); };
  const d = window.__advancedLab, e = d.engine, out = {};
  e.advanced.setFeatures({ occlusion: false }); out.occlusionOff = e.culling.describe().occlusionEffective;
  e.advanced.setFeatures({ occlusion: true }); out.occlusionOn = e.culling.describe().occlusionEffective;
  e.advanced.setFeatures({ frustum: false }); out.frustumOff = e.culling.frustumCullingEnabled;
  e.advanced.setFeatures({ frustum: true }); out.frustumOn = e.culling.frustumCullingEnabled;
  e.advanced.setMode('cpu'); out.modeCpu = e.gpuDriven.effectiveMode;
  e.advanced.setMode('gpu'); out.modeGpu = e.gpuDriven.effectiveMode;
  A(out.occlusionOff === 'off' && out.occlusionOn === 'gpu', 'occlusion: ' + JSON.stringify(out));
  A(out.frustumOff === false && out.frustumOn === true, 'frustum');
  A(out.modeCpu === 'cpu' && out.modeGpu === 'gpu', 'mode: ' + JSON.stringify(out));
  return out;
}), { check: d => { if (!(d.occlusionOff === 'off' && d.occlusionOn === 'gpu' && d.frustumOff === false && d.frustumOn === true && d.modeCpu === 'cpu' && d.modeGpu === 'gpu')) throw new Error(JSON.stringify(d)); } });

await T('P4-D: 300 フレーム連続動作 + トグル + リソース数が増えない', LAB, LAB_READY, p => ev(p, async () => {
  const A = (c, m) => { if (!c) throw new Error(m); };
  const d = window.__advancedLab, e = d.engine; e.stop();
  const before = e.renderer.statistics.resources;
  for (let i = 0; i < 300; i++) {
    if (i % 30 === 0) { const on = (i / 30) % 2 === 0; e.advanced.setFeatures({ occlusion: on, lod: on, meshlet: on }); }
    for (const c of d.characters) { c.anim.update(1 / 60); c.skin.update(); }
    if (d.particles) d.particles.update(1 / 60);
    e.renderOnce();
    if (e.renderer.lost) throw new Error('device lost at frame ' + i);
  }
  const after = e.renderer.statistics.resources;
  A(before === after, `resources ${before} -> ${after}`);
  A(e.renderer.lost === false, 'lost');
  return { frames: 300, resourcesBefore: before, resourcesAfter: after, toggles: 10 };
}), { timeout: 240000 });

await T('P4-D: Resize と Camera 切替後も HZB / 描画が整合', LAB, LAB_READY, p => ev(p, async () => {
  const A = (c, m) => { if (!c) throw new Error(m); };
  const d = window.__advancedLab, e = d.engine;
  e.canvas.style.width = '640px'; e.canvas.style.height = '400px'; e.resize();
  await d.frames(3);
  const afterResize = { w: e.renderer._hzb ? e.renderer._hzb.width : 0, h: e.renderer._hzb ? e.renderer._hzb.height : 0 };
  A(afterResize.w === 640 && afterResize.h === 400, 'HZB resize: ' + JSON.stringify(afterResize));
  e.camera.setPosition(20, 15, 20); e.camera.lookAt(0, 2, 0);
  await new Promise(r => setTimeout(r, 120));
  await d.frames(4);
  A(e.renderer.lost === false, 'lost');
  return { afterResize, camera: [20, 15, 20] };
}), { timeout: 120000 });

await T('P4-D: Device Lost で描画停止・各 GPU 機能が無効化', LAB, LAB_READY, p => ev(p, async () => {
  const A = (c, m) => { if (!c) throw new Error(m); };
  const d = window.__advancedLab, e = d.engine; e.stop();
  e.renderer.device.destroy();
  await new Promise(res => e.renderer.device.lost.then(res));
  await new Promise(r => setTimeout(r, 20));
  A(e.renderer.lost === true, 'lost flag');
  let particle = null, skin = null;
  try { d.particles.update(0.016); } catch (x) { particle = x.code; }
  try { for (const c of d.characters) c.skin.update(); } catch (x) { skin = x.code; }
  A(particle === 'E_DEVICE_LOST' && skin === 'E_DEVICE_LOST', `particle=${particle} skin=${skin}`);
  A(e.renderer.render(e.scene, e.camera, {}) === false, '描画が止まらない');
  return { particle, skin, renderStopped: true };
}), { timeout: 60000 });

await T('P4-D: WebGL2 は Compute 依存機能を偽装せず CPU / 既存描画へ', HARNESS, null, p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(240, 180), controls: false, backend: 'webgl2', background: 0x101820 });
  e.camera.setPosition(0, 0, 8); e.camera.lookAt(0, 0, 0); e.addDefaultLights();
  const caps = e.advanced.capabilities;
  H.assert(caps.compute === false && caps.particles === 'unsupported' && caps.gpuDrivenRendering === 'unsupported', 'caps: ' + JSON.stringify(caps));
  H.assert(e.advanced.effectiveMode === 'cpu', 'mode');
  const pe = await e.particles.create({ maxParticles: 8 }).then(() => 'ok', x => x.code);
  H.assert(pe === 'E_BACKEND_UNSUPPORTED', 'particles: ' + pe);
  e.culling.setMode('gpu'); H.assert(e.culling.effectiveMode === 'cpu', 'culling');
  e.culling.setOcclusionMode('gpu'); H.assert(e.culling.effectiveOcclusionMode === 'off', 'occlusion');
  const box = e.addBox({ size: [2, 2, 2], color: 0x66ccff });
  const px = e.capture(); H.assert(H.nonBg(px) > 100, '描画が空');
  e.dispose();
  return { caps: { compute: caps.compute, particles: caps.particles, gpuDriven: caps.gpuDrivenRendering }, particleError: pe, pixels: H.nonBg(px), box: box.type };
}), { timeout: 60000, check: d => { if (!(d.particleError === 'E_BACKEND_UNSUPPORTED' && d.pixels > 100)) throw new Error(JSON.stringify(d)); } });

const pass = results.filter(r => r.ok).length, fail = results.length - pass;
const outIdx = process.argv.indexOf('--out');
const outRel = outIdx >= 0 ? process.argv[outIdx + 1] : only ? 'tests/browser/report-final-qa-partial.json' : 'tests/browser/report-final-qa.json';
writeFileSync(path.join(ROOT, outRel), JSON.stringify({
  when: new Date().toISOString(), suite: 'P4-D Advanced Rendering Final QA', adapterMode,
  note: adapterMode === 'metal' ? 'Chromium + Metal（Apple Silicon 実 GPU）。' : 'Chromium + SwiftShader（ソフトウェア実装）。実 GPU の結果ではない。',
  pass, fail, results
}, null, 2));
console.log(`\nadapter=${adapterMode}  結果: ${pass} PASS / ${fail} FAIL （tests/browser/report-final-qa.json に保存）`);
await browser.close(); server.close(); process.exit(fail ? 1 : 0);
