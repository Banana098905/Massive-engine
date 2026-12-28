// WebGPU 実ブラウザ E2E テスト（Chromium + --enable-unsafe-webgpu）。
// この環境の WebGPU は SwiftShader または Metal のいずれか。実 GPU の性能測定ではない。
// 使い方: node tests/browser/run-webgpu.mjs [--only 名前]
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
const adapterMode = process.env.MASSIVE_WEBGPU_ADAPTER || 'swiftshader';
const launchArgs = adapterMode === 'metal' ? ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'];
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

await T('WebGPU: API・Adapter・Device を取得し Engine が webgpu バックエンドで初期化される', p => ev(p, async () => {
  const { ME } = H, c = H.mk(320, 240);
  H.assert(!!navigator.gpu, 'navigator.gpu が無い');
  const e = new ME.Engine({ canvas: c, controls: false, backend: 'webgpu' });
  H.assert(e.backendName === 'webgpu', 'backendName: ' + e.backendName);
  await e.initializeAsync();
  H.assert(e.isBackendReady && e.renderer.ready, '初期化されていない');
  const caps = e.renderer.capabilities;
  H.assert(caps.backend === 'webgpu' && caps.limits.maxTextureSize >= 1024, 'capabilities: ' + JSON.stringify(caps.limits));
  H.assert(caps.features.core.textured2D === true && caps.features.enhanced.computeShaders === true, 'features');
  H.assert(caps.environment.webgpuBackend === true, 'environment.webgpuBackend');
  H.assert(ME.assertRendererBackend(e.renderer), 'interface');
  const info = caps.adapterInfo || {};
  e.dispose();
  return { backend: 'webgpu', adapter: info.vendor + '/' + info.architecture, maxTexture: caps.limits.maxTextureSize, format: caps.preferredCanvasFormat };
}), { timeout: 60000 });

await T('WebGPU: 複数オブジェクト・インデックス付きジオメトリ・深度テストを実際に描画する', p => ev(p, async () => {
  const { ME } = H, c = H.mk(320, 240);
  const e = new ME.Engine({ canvas: c, controls: false, backend: 'webgpu', background: 0x000000 });
  await e.initializeAsync(); e.addDefaultLights();
  e.addBox({ size: [1, 1, 1], position: [0, 0, 0], color: 0xff0000, unlit: true });      // 手前・赤
  e.addBox({ size: [2, 2, 2], position: [0, 0, -1], color: 0x0000ff, unlit: true });     // 奥・青
  const ball = e.addSphere({ radius: .6, position: [2.5, 0, 0], color: 0x00ff00, unlit: true });
  e.camera.setPosition(0, 0, 5); e.camera.lookAt(0, 0, 0);
  const px = await e.captureAsync(), s = e.getStats();
  const mid = ((c.height >> 1) * c.width + (c.width >> 1)) * 4;
  H.assert(px[mid] > 150 && px[mid + 2] < 80, `深度が効いていない: rgb=${px[mid]},${px[mid + 1]},${px[mid + 2]}`);
  H.assert(H.nonBg(px) > 300, '描画ピクセルが少ない: ' + H.nonBg(px));
  H.assert(s.drawCalls >= 3 && s.triangles > 20, 'stats: ' + s.drawCalls + '/' + s.triangles);
  H.assert(e.renderer.stats.lastError === null, 'WebGPU エラー: ' + e.renderer.stats.lastError);
  e.dispose(); return { drawCalls: s.drawCalls, triangles: s.triangles, ball: ball.geometry.triangleCount };
}), { timeout: 60000 });

await T('WebGPU: テクスチャマッピングが画像に反映される', p => ev(p, async () => {
  const { ME } = H, c = H.mk(320, 240);
  const e = new ME.Engine({ canvas: c, controls: false, backend: 'webgpu', background: 0x000000 });
  await e.initializeAsync(); e.addDefaultLights();
  const tex = ME.Texture.checker(64, 8, '#ffffff', '#000000');
  const box = e.addBox({ size: [3, 3, 3], position: [0, 0, 0], map: tex, unlit: true });
  e.camera.setPosition(0, 0, 6); e.camera.lookAt(0, 0, 0);
  const a = (await e.captureAsync()).slice();
  box.material.map = null; const b = (await e.captureAsync()).slice();
  const d = H.diff(a, b); H.assert(d > 200, 'テクスチャの有無で画像が変わらない: ' + d);
  H.assert(e.renderer.stats.lastError === null, 'WebGPU エラー'); e.dispose(); return { diffPixels: d };
}), { timeout: 60000 });

await T('WebGPU: ライティング（方向光+環境光）が unlit と異なる画像になる', p => ev(p, async () => {
  const { ME } = H, c = H.mk(320, 240);
  const e = new ME.Engine({ canvas: c, controls: false, backend: 'webgpu', background: 0x000000 });
  await e.initializeAsync(); e.addDefaultLights();
  const box = e.addBox({ size: [2, 2, 2], position: [0, 0, 0], color: 0x3388ff });
  e.camera.setPosition(3, 3, 5); e.camera.lookAt(0, 0, 0);
  const lit = (await e.captureAsync()).slice();
  box.material.unlit = true; const unlit = (await e.captureAsync()).slice();
  const d = H.diff(lit, unlit); H.assert(d > 100, 'ライティングの差が無い: ' + d);
  e.dispose(); return { diffPixels: d };
}), { timeout: 60000 });

await T('WebGPU: InstancedMesh を描画できる', p => ev(p, async () => {
  const { ME } = H, c = H.mk(320, 240);
  const e = new ME.Engine({ canvas: c, controls: false, backend: 'webgpu', background: 0x000000 });
  await e.initializeAsync(); e.addDefaultLights();
  const im = new ME.InstancedMesh(ME.Geometry.box(0.4, 0.4, 0.4), new ME.Material({ color: 0xffaa33 }), { count: 64 });
  for (let i = 0; i < 64; i++) im.setPositionAt(i, (i % 8) - 3.5, Math.floor(i / 8) - 3.5, 0);
  e.add(im); e.camera.setPosition(0, 0, 10); e.camera.lookAt(0, 0, 0);
  const px = await e.captureAsync(), s = e.getStats();
  H.assert(s.instances === 64, 'instances: ' + s.instances); H.assert(H.nonBg(px) > 300, '描画されていない');
  e.dispose(); return { instances: s.instances, drawCalls: s.drawCalls };
}), { timeout: 60000 });

await T('WebGPU/WebGL2 併存: 同じページで両バックエンドが描画できる', p => ev(p, async () => {
  const { ME } = H;
  const cw = H.mk(200, 150), ew = new ME.Engine({ canvas: cw, controls: false, backend: 'webgpu', background: 0x000000 });
  await ew.initializeAsync(); ew.addDefaultLights(); ew.addBox({ unlit: true, color: 0xff8800 }); ew.camera.setPosition(2, 2, 4); ew.camera.lookAt(0, 0, 0);
  const pw = await ew.captureAsync();
  const cg = H.mk(200, 150), eg = new ME.Engine({ canvas: cg, controls: false, backend: 'webgl2', background: 0x000000 });
  eg.addDefaultLights(); eg.addBox({ unlit: true, color: 0x00ff88 }); eg.camera.setPosition(2, 2, 4); eg.camera.lookAt(0, 0, 0); eg.stop();
  const pg = eg.capture();
  H.assert(H.nonBg(pw) > 50 && H.nonBg(pg) > 50, 'webgpu=' + H.nonBg(pw) + ' webgl2=' + H.nonBg(pg));
  ew.dispose(); eg.dispose(); return { webgpuPixels: H.nonBg(pw), webgl2Pixels: H.nonBg(pg) };
}), { timeout: 60000 });

await T('WebGPU: backendPreference で WebGPU 優先を選べる', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(160, 120), controls: false, backendPreference: ['webgpu', 'webgl2'], backend: 'auto' });
  H.assert(e.backendName === 'webgpu', '選択: ' + e.backendName); await e.initializeAsync(); e.dispose(); return e.backendName;
}), { timeout: 60000 });

await T('WebGPU: dispose を繰り返してもリソースが残らない（Registry 経由）', p => ev(p, async () => {
  const { ME } = H; const counts = [];
  for (let k = 0; k < 5; k++) {
    const e = new ME.Engine({ canvas: H.mk(120, 90), controls: false, backend: 'webgpu' }); await e.initializeAsync();
    e.addDefaultLights(); e.addBox({}); e.camera.setPosition(2, 2, 4); e.camera.lookAt(0, 0, 0);
    const b = e.renderer.createBuffer({ data: new Float32Array([1, 2, 3]), usage: 'vertex' });
    await e.captureAsync(); b.dispose(); e.dispose(); counts.push(e.renderer.statistics.resources);
  }
  H.assert(counts.every(n => n === 0), 'Registry に残存: ' + counts.join(',')); return { counts };
}), { timeout: 60000 });

{ // デモページのスモーク（4 シーン + WebGL2 比較）
  const t0 = Date.now(); let r;
  try {
    if (page) await page.close();
    page = await browser.newPage({ viewport: { width: 900, height: 700 } }); pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message)); page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
    await page.goto(base + '/examples/webgpu-demo.html');
    await page.waitForFunction(() => window.__webgpuDemo, null, { timeout: 30000 });
    await page.waitForTimeout(2500);
    const st = await page.evaluate(() => { const d = window.__webgpuDemo; return { backend: d.gpuEngine && d.gpuEngine.backendName, ready: d.gpuEngine && d.gpuEngine.isBackendReady, scenes: Object.keys(d.groups.gpu).length, active: d.active }; });
    if (pageErrors.length) throw new Error(pageErrors.join(' | '));
    if (!st.ready || st.scenes !== 4) throw new Error('デモ状態: ' + JSON.stringify(st));
    r = { name: 'デモ webgpu-demo.html（4 シーン + WebGL2 比較）', ok: true, ms: Date.now() - t0, detail: JSON.stringify(st) };
  } catch (e) { r = { name: 'デモ webgpu-demo.html', ok: false, ms: Date.now() - t0, detail: String(e.message || e).split('\n')[0] }; }
  results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name} (${r.ms}ms) ${r.detail}`);
}

const pass = results.filter(r => r.ok).length, fail = results.length - pass;
const outIdx = process.argv.indexOf('--out');
const outRel = outIdx >= 0 ? process.argv[outIdx + 1] : only ? 'tests/browser/report-webgpu-partial.json' : 'tests/browser/report-webgpu.json';
writeFileSync(path.join(ROOT, outRel), JSON.stringify({ when: new Date().toISOString(), note: 'Chromium + --enable-unsafe-webgpu; adapter=' + adapterMode + ' (functional test, not a performance benchmark)', pass, fail, results }, null, 2));
console.log(`\n結果: ${pass} PASS / ${fail} FAIL （tests/browser/report-webgpu.json に保存）`);
await browser.close(); server.close(); process.exit(fail ? 1 : 0);
