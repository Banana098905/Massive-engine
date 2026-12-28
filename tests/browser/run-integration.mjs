// P3-E: GPU Compute 統合テスト（Particle + Culling + Skinning）。
// Chromium + --enable-unsafe-webgpu。MASSIVE_WEBGPU_ADAPTER=metal なら Apple Silicon の実 GPU（Metal）。
// 使い方: MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-integration.mjs [--only 名前]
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
async function fresh(url = '/tests/browser/harness.html') {
  if (page) await page.close();
  page = await browser.newPage({ viewport: { width: 1100, height: 700 } }); pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message)); page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
  await page.goto(base + url);
  if (url.includes('harness')) await page.waitForFunction(() => window.H && window.H.ME);
}
async function T(name, fn, { timeout = 120000, url = '/tests/browser/harness.html' } = {}) {
  if (only && !name.includes(only)) return;
  const t0 = Date.now(); let r;
  try {
    await fresh(url);
    const detail = await Promise.race([fn(page), new Promise((_, rej) => setTimeout(() => rej(new Error('タイムアウト ' + timeout + 'ms')), timeout))]);
    if (pageErrors.length) throw new Error('ページエラー: ' + pageErrors.join(' | '));
    r = { name, ok: true, ms: Date.now() - t0, detail: detail === undefined ? '' : JSON.stringify(detail) };
  } catch (e) { r = { name, ok: false, ms: Date.now() - t0, detail: String(e.message || e).split('\n')[0] }; }
  results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${name} (${r.ms}ms) ${r.detail}`);
}
const ev = (p, fn) => p.evaluate(fn);

await T('Integration: Particle + Culling + Skinning が同一 Scene で共存', p => ev(p, async () => {
  const A = (c, m) => { if (!c) throw new Error(m); };
  await new Promise(r => { const t = setInterval(() => { if (window.__gpuComputeIntegrationDemo) { clearInterval(t); r(); } }, 20); });
  const d = window.__gpuComputeIntegrationDemo;
  const last = await d.frames(10);
  const r = d.engine.renderer.stats;
  A(last.active > 0, 'particle active: ' + last.active);
  A(last.visible > 0, 'culling visible: ' + last.visible);
  A(last.skinned === 3, 'skinned: ' + last.skinned);
  A(r.particleSystems === 1, 'particleSystems: ' + r.particleSystems);
  A(r.indirectDraws >= 1, 'indirectDraws: ' + r.indirectDraws);
  A(r.skinnedMeshes === 3, 'skinnedMeshes: ' + r.skinnedMeshes);
  A(last.particleDispatch > 0 && last.skinDispatch > 0, 'dispatches: ' + JSON.stringify(last));
  A(last.memory > 0, 'memory');
  const snap = { particleSystems: r.particleSystems, indirectDraws: r.indirectDraws, skinnedMeshes: r.skinnedMeshes };
  const px = await d.engine.captureAsync();
  let painted = 0; const r0 = px[0], g0 = px[1], b0 = px[2];
  for (let i = 0; i < px.length; i += 4) if (Math.abs(px[i] - r0) + Math.abs(px[i + 1] - g0) + Math.abs(px[i + 2] - b0) > 12) painted++;
  A(painted > 100, '描画ピクセル: ' + painted);
  return { last, painted, stats: snap };
}), { timeout: 60000, url: '/examples/gpu-compute-integration-demo.html' });

await T('Integration: 全 GPU 機能のリソースを破棄すると Registry が空になる', p => ev(p, async () => {
  const A = (c, m) => { if (!c) throw new Error(m); };
  await new Promise(r => { const t = setInterval(() => { if (window.__gpuComputeIntegrationDemo) { clearInterval(t); r(); } }, 20); });
  const d = window.__gpuComputeIntegrationDemo;
  d.engine.stop();
  d.particles.dispose();
  for (const c of d.characters) { c.skin.dispose(); c.bind.dispose(); c.mesh.dispose(); c.root.dispose(); }
  d.field.dispose();
  const out = { resources: d.engine.renderer.statistics.resources, particleSystems: d.engine.renderer.particleSystemCount, skinningSystems: d.engine.renderer.skinningSystemCount };
  A(out.resources === 0, 'Registry: ' + out.resources);
  A(out.particleSystems === 0 && out.skinningSystems === 0, JSON.stringify(out));
  return out;
}), { timeout: 60000, url: '/examples/gpu-compute-integration-demo.html' });

await T('Integration: Device Lost で全 GPU 機能が E_DEVICE_LOST / 描画停止', p => ev(p, async () => {
  const A = (c, m) => { if (!c) throw new Error(m); };
  await new Promise(r => { const t = setInterval(() => { if (window.__gpuComputeIntegrationDemo) { clearInterval(t); r(); } }, 20); });
  const d = window.__gpuComputeIntegrationDemo, e = d.engine;
  e.stop();
  const sys = await e.culling.create({ maxObjects: 8, mode: 'sphere' });
  sys.setObject(0, { sphere: { center: [0, 0, 0], radius: 1 } }); sys.updateCamera(e.camera);
  e.renderer.device.destroy();
  await new Promise(res => e.renderer.device.lost.then(res));
  await new Promise(r => setTimeout(r, 20));
  A(e.renderer.lost === true, 'loster でない');
  let a = null, b = null, c = null;
  try { d.particles.update(0.016); } catch (x) { a = x.code; }
  try { for (const ch of d.characters) ch.skin.update(); } catch (x) { b = x.code; }
  try { sys.dispatch(); } catch (x) { c = x.code; }
  A(a === 'E_DEVICE_LOST' && b === 'E_DEVICE_LOST' && c === 'E_DEVICE_LOST', `particle=${a} skin=${b} culling=${c}`);
  A(e.renderer.render(e.scene, e.camera, {}) === false, '描画が止まっていない');
  sys.dispose();
  return { particle: a, skin: b, culling: c, renderStopped: true };
}), { timeout: 60000, url: '/examples/gpu-compute-integration-demo.html' });

await T('Integration: WebGL2 では GPU 機能を偽装せず CPU 代替/SUnsupported', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(200, 150), controls: false, backend: 'webgl2' });
  const out = {};
  out.particles = await e.particles.create({ maxParticles: 8 }).then(() => 'ok', x => x.code);
  out.gpuCulling = await e.culling.create({ maxObjects: 4 }).then(() => 'ok', x => x.code);
  e.culling.setMode('gpu'); out.cullingEffective = e.culling.effectiveMode;
  const root = new ME.Bone('root'), skeleton = new ME.Skeleton(root), mesh = new ME.Mesh(new ME.Geometry({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }), new ME.Material());
  const bind = skeleton.bindMesh(mesh, { indices: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], weights: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] });
  const skin = await e.skinning.create({ mesh, skeleton, binding: bind.binding, mode: 'gpu' });
  out.skinningEffective = skin.effectiveMode;
  H.assert(out.particles === 'E_BACKEND_UNSUPPORTED' && out.gpuCulling === 'E_BACKEND_UNSUPPORTED', JSON.stringify(out));
  H.assert(out.cullingEffective === 'cpu' && out.skinningEffective === 'cpu', JSON.stringify(out));
  skin.dispose(); bind.dispose(); e.dispose();
  return out;
}), { timeout: 60000 });

await T('Integration: 既存 CPU Particle と GPU Particle の API が共存する', p => ev(p, async () => {
  const { ME } = H;
  H.assert(typeof ME.ParticleSystem === 'function' && typeof ME.GPUParticleSystem === 'function', 'particle classes');
  H.assert(ME.ParticleSystem !== ME.GPUParticleSystem, '同名衝突');
  H.assert(typeof ME.Frustum === 'function' && typeof ME.FrustumPlane === 'function' && ME.Frustum !== ME.FrustumPlane, 'frustum classes');
  const ps = new ME.ParticleSystem({ capacity: 16 });
  ps.emit({ x: 0, y: 0, z: 0, count: 4 }); ps.update(1 / 60);
  H.assert(ps.count > 0, 'CPU particle');
  H.assert(ME.PARTICLE_PRESET_NAMES.length === 6 && ME.PARTICLE_PRESETS.fire, 'GPU presets');
  ps.dispose();
  return { cpuCount: ps.count, gpuPresets: ME.PARTICLE_PRESET_NAMES.length };
}), { timeout: 60000 });

const pass = results.filter(r => r.ok).length, fail = results.length - pass;
const outIdx = process.argv.indexOf('--out');
const outRel = outIdx >= 0 ? process.argv[outIdx + 1] : only ? 'tests/browser/report-integration-partial.json' : 'tests/browser/report-integration.json';
writeFileSync(path.join(ROOT, outRel), JSON.stringify({
  when: new Date().toISOString(), suite: 'P3-E GPU Compute Integration', adapterMode,
  note: adapterMode === 'metal' ? 'Chromium + Metal（Apple Silicon 実 GPU）。' : 'Chromium + SwiftShader（ソフトウェア実装）。実 GPU の結果ではない。',
  pass, fail, results
}, null, 2));
console.log(`\nadapter=${adapterMode}  結果: ${pass} PASS / ${fail} FAIL （tests/browser/report-integration.json に保存）`);
await browser.close(); server.close(); process.exit(fail ? 1 : 0);
