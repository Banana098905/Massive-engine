// Meshlet / Cluster Culling の実ブラウザ E2E テスト（P4-B）。
// 使い方: MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-meshlets.mjs [--only 名前]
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

await T('Meshlet: 実 GPU で Culling し GPU/CPU の可視 Meshlet が一致・描画される', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(360, 260), controls: false, backend: 'webgpu', background: 0x101820 });

  await e.initializeAsync(); e.stop();
  e.camera.setPosition(0, 2, 10); e.camera.lookAt(0, 0, 0); e.addDefaultLights();
  const geo = ME.Geometry.sphere(3, 32, 20), mesh = new ME.Mesh(geo, new ME.Material({ color: 0x66ccff }));
  e.add(mesh);
  const before = geo.positions.slice();
  const h = ME.MeshletBuilder.build(geo, { maxVertices: 64, maxTriangles: 124, clusterSize: 16 });
  await e.meshlets.attach(mesh, h, { mode: 'gpu', lod: false });
  e.renderOnce();
  const gs = await e.renderer.readMeshletCullingStats(mesh);
  const gpuList = Array.from(await e.renderer.readMeshletVisibleList(mesh)).sort((a, b) => a - b);
  const cpu = ME.cullMeshletsCPU(h, { frustum: new ME.Frustum().setFromMatrix(e.camera.viewProjection), cameraPosition: [0, 2, 10], selectedLod: 0, normalCone: true, doubleSided: false, world: mesh._world });
  const cpuList = Array.from(cpu.visibleMeshlets).sort((a, b) => a - b);
  H.assert(gs, 'stats が無い');
  H.assert(gs.visible === cpu.stats.visibleMeshlets, `GPU ${gs.visible} != CPU ${cpu.stats.visibleMeshlets}`);
  H.assert(JSON.stringify(gpuList) === JSON.stringify(cpuList), 'visible list 不一致');
  H.assert(gs.coneCulled === cpu.stats.coneCulled, `cone ${gs.coneCulled} != ${cpu.stats.coneCulled}`);
  H.assert(e.renderer.stats.meshletDraws === 1 && e.renderer.stats.indirectDraws >= 1, 'draw stats');
  const px = await e.captureAsync(); H.assert(H.nonBg(px) > 100, '描画が空: ' + H.nonBg(px));
  H.assert(JSON.stringify(Array.from(geo.positions.slice(0, 30))) === JSON.stringify(Array.from(before.slice(0, 30))), 'Geometry が書き換えられた');
  mesh.dispose(); e.dispose();
  return { meshlets: h.meshletCount, clusters: h.clusterCount, gpuVisible: gs.visible, cpuVisible: cpu.stats.visibleMeshlets, coneCulled: gs.coneCulled, pixels: H.nonBg(px) };
}), { timeout: 60000 });

await T('Meshlet: Normal Cone ON/OFF が描画対象数に反映される', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(360, 260), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop(); e.camera.setPosition(0, 0, 10); e.camera.lookAt(0, 0, 0);
  const geo = ME.Geometry.sphere(3, 32, 20), mesh = new ME.Mesh(geo, new ME.Material({ color: 0x66ccff })); e.add(mesh);
  const h = ME.MeshletBuilder.build(geo, { maxVertices: 64, maxTriangles: 124, clusterSize: 16 });
  await e.meshlets.attach(mesh, h, { mode: 'gpu', lod: false, normalCone: true, occlusion: false });
  e.renderOnce(); const on = await e.renderer.readMeshletCullingStats(mesh);
  mesh.meshletOptions.normalCone = false;
  e.renderOnce(); const off = await e.renderer.readMeshletCullingStats(mesh);
  H.assert(on.coneCulled > 0, 'cone ON で 0: ' + JSON.stringify(on));
  H.assert(off.coneCulled === 0, 'cone OFF で >0: ' + JSON.stringify(off));
  H.assert(off.visible >= on.visible, `OFF ${off.visible} < ON ${on.visible}`);
  mesh.dispose(); e.dispose();
  return { on: { visible: on.visible, cone: on.coneCulled }, off: { visible: off.visible, cone: off.coneCulled } };
}), { timeout: 60000 });

await T('Meshlet: HZB Occlusion と連携する（ON/OFF）', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(360, 260), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop(); e.camera.setPosition(0, 0, 15); e.camera.lookAt(0, 0, 0);
  e.addBox({ size: [60, 60, 1], position: [0, 0, 5], color: 0x334455 });
  const geo = ME.Geometry.sphere(2, 24, 16), mesh = new ME.Mesh(geo, new ME.Material({ color: 0x66ccff })); mesh.setPosition(0, 0, -5); e.add(mesh);
  const h = ME.MeshletBuilder.build(geo, { maxVertices: 64, maxTriangles: 124, clusterSize: 16 });
  await e.meshlets.attach(mesh, h, { mode: 'gpu', lod: false, occlusion: true });
  for (let k = 0; k < 5; k++) e.renderOnce();
  const on = await e.renderer.readMeshletCullingStats(mesh);
  mesh.meshletOptions.occlusion = false;
  e.renderOnce();
  const off = await e.renderer.readMeshletCullingStats(mesh);
  H.assert(on, 'stats 無し');
  H.assert(on.occluded > 0, 'Occlusion が効いていない: ' + JSON.stringify(on));
  H.assert(off.occluded === 0, 'OFF で occluded: ' + JSON.stringify(off));
  H.assert(off.visible > on.visible, `OFF ${off.visible} <= ON ${on.visible}`);
  mesh.dispose(); e.dispose();
  return { on: { visible: on.visible, occluded: on.occluded }, off: { visible: off.visible, occluded: off.occluded } };
}), { timeout: 60000 });

await T('Meshlet: LOD 選択（近距離=高詳細 / 遠距離=低詳細・ヒステリシス）', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(360, 260), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop(); e.camera.setPosition(0, 0, 8); e.camera.lookAt(0, 0, 0);
  const hi = ME.Geometry.sphere(2, 32, 20), lo = ME.Geometry.sphere(2, 8, 6), mesh = new ME.Mesh(hi, new ME.Material({ color: 0x66ccff })); e.add(mesh);
  const h = ME.MeshletBuilder.buildLODs([{ geometry: hi, maxDistance: 0 }, { geometry: lo, maxDistance: 30 }], { maxVertices: 64, maxTriangles: 124, clusterSize: 16 });
  await e.meshlets.attach(mesh, h, { mode: 'gpu', lod: true, lodHysteresis: 2 });
  e.renderOnce(); const near = await e.renderer.readMeshletCullingStats(mesh);
  e.camera.setPosition(0, 0, 100); e.camera.lookAt(0, 0, 0);
  e.renderOnce(); const far = await e.renderer.readMeshletCullingStats(mesh);
  H.assert(near.selectedLod === 0, 'near LOD: ' + near.selectedLod);
  H.assert(far.selectedLod === 1, 'far LOD: ' + far.selectedLod);
  H.assert(h.lodLevels[0].meshletCount > h.lodLevels[1].meshletCount, 'LOD の Meshlet 数');
  mesh.dispose(); e.dispose();
  return { nearLod: near.selectedLod, farLod: far.selectedLod, nearVisible: near.visible, farVisible: far.visible, lodMeshlets: h.lodLevels.map(l => l.meshletCount) };
}), { timeout: 60000 });

await T('Meshlet: GPU Skinning / GPU Culling と同一 Scene で共存する', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(360, 260), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop(); e.camera.setPosition(0, 4, 20); e.camera.lookAt(0, 2, 0); e.addDefaultLights();
  // Meshlet sphere
  const mg = ME.Geometry.sphere(1.5, 24, 16), mm = new ME.Mesh(mg, new ME.Material({ color: 0x66ccff })); mm.setPosition(-4, 2, 0); e.add(mm);
  const mh = ME.MeshletBuilder.build(mg, { maxVertices: 64, maxTriangles: 124 }); await e.meshlets.attach(mm, mh, { mode: 'gpu', lod: false });
  // Skinned character
  const root = new ME.Bone('root'); const b1 = new ME.Bone('b1'); b1.setPosition(0, 1, 0); root.add(b1);
  const skel = new ME.Skeleton(root);
  const sg = new ME.Geometry({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2] });
  const sm = new ME.Mesh(sg, new ME.Material({ color: 0xff8040 })); sm.setPosition(2, 0, 0); e.add(sm);
  const bind = skel.bindMesh(sm, { indices: [0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0], weights: [1, 0, 0, 0, 0.5, 0.5, 0, 0, 0.5, 0.5, 0, 0] });
  const skin = await e.skinning.create({ mesh: sm, skeleton: skel, binding: bind.binding, mode: 'gpu' });
  // Instanced culling
  const im = new ME.InstancedMesh(ME.Geometry.box(0.4, 0.4, 0.4), new ME.Material({ color: 0x44aa88 }), { count: 1024 });
  for (let i = 0; i < 1024; i++) im.setPositionAt(i, (i % 16 - 8) * 1.5, (Math.floor(i / 16) % 8) * 1.5, (Math.floor(i / 128) - 4) * 2);
  e.add(im);
  e.culling.setMode('gpu'); await e.culling.ready();
  b1.setRotationEuler(0.4, 0, 0); skin.update();
  e.renderOnce();
  const st = e.renderer.stats, ms = await e.renderer.readMeshletCullingStats(mm), cs = await e.renderer.readInstancedCullingStats(im);
  H.assert(st.meshletDraws >= 1, 'meshletDraws: ' + st.meshletDraws);
  H.assert(st.skinnedMeshes >= 1, 'skinnedMeshes: ' + st.skinnedMeshes);
  H.assert(st.indirectDraws >= 1, 'indirectDraws: ' + st.indirectDraws);
  H.assert(ms && ms.visible > 0, 'meshlet visible');
  H.assert(cs && cs.visible > 0, 'culling visible');
  const snap = { meshletVisible: ms.visible, cullingVisible: cs.visible, skinnedMeshes: st.skinnedMeshes, indirectDraws: st.indirectDraws };
  const px = await e.captureAsync(); H.assert(H.nonBg(px) > 100, 'pixels');
  skin.dispose(); bind.dispose(); sm.dispose(); mm.dispose(); im.dispose(); e.dispose();
  return { ...snap, pixels: H.nonBg(px) };
}), { timeout: 60000 });

await T('Meshlet: リソース破棄で Registry が空になる', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(200, 150), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const geo = ME.Geometry.sphere(1, 16, 10), mesh = new ME.Mesh(geo, new ME.Material()); e.add(mesh);
  const h = ME.MeshletBuilder.build(geo, { maxVertices: 32, maxTriangles: 60 });
  await e.meshlets.attach(mesh, h, { mode: 'gpu', lod: false });
  e.renderOnce();
  const before = e.renderer.statistics.resources;
  H.assert(before > 0, 'resources: ' + before);
  e.meshlets.detach(mesh);
  H.assert(e.renderer.statistics.resources === 0, 'detach 後: ' + e.renderer.statistics.resources);
  H.assert(mesh.meshletHierarchy === null, 'hierarchy が残る');
  e.dispose();
  return { before, after: 0 };
}), { timeout: 60000 });

await T('Meshlet: WebGL2 は GPU Meshlet を偽装せず通常 Mesh 描画へフォールバック', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(240, 180), controls: false, backend: 'webgl2', background: 0x101820 });
  e.camera.setPosition(0, 0, 8); e.camera.lookAt(0, 0, 0); e.addDefaultLights();
  const geo = ME.Geometry.sphere(2, 20, 12), mesh = new ME.Mesh(geo, new ME.Material({ color: 0x66ccff })); e.add(mesh);
  const h = ME.MeshletBuilder.build(geo, { maxVertices: 32, maxTriangles: 60 });
  await e.meshlets.attach(mesh, h, { mode: 'gpu', lod: false });
  H.assert(e.meshlets.effectiveMode === 'cpu', 'effective: ' + e.meshlets.effectiveMode);
  H.assert(e.meshlets.rendererIntegrated === false, 'rendererIntegrated');
  const px = e.capture(); H.assert(px.length > 0 && px.some((v, i) => i % 4 !== 3 && v > 0), '描画が空');
  e.dispose();
  return { effectiveMode: 'cpu', rendererIntegrated: false, note: '通常 Mesh 描画' };
}), { timeout: 60000 });

{ // Meshlet Lab デモのスモーク
  const t0 = Date.now(); let r;
  try {
    if (page) await page.close();
    page = await browser.newPage({ viewport: { width: 1100, height: 700 } }); pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message)); page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
    await page.goto(base + '/examples/meshlet-culling-demo.html');
    await page.waitForFunction(() => window.__meshletDemo && window.__meshletDemo.mesh, null, { timeout: 30000 });
    const st = await page.evaluate(async () => {
      const d = window.__meshletDemo;
      const s = await d.frames(10);
      return { visible: s.visible, total: s.total, clusters: s.clustersVisible, lod: s.selectedLod, triangles: s.visibleTriangles, lodMs: s.lodMs, drawCalls: d.engine.getStats().drawCalls, meshlets: d.hierarchy.meshletCount, clustersTotal: d.hierarchy.clusterCount };
    });
    if (pageErrors.length) throw new Error(pageErrors.join(' | '));
    if (!(st.visible > 0 && st.visible < st.total && st.clusters > 0 && st.drawCalls > 0)) throw new Error('デモ状態: ' + JSON.stringify(st));
    r = { name: 'デモ meshlet-culling-demo.html（Meshlet/Cluster/LOD/境界表示）', ok: true, ms: Date.now() - t0, detail: JSON.stringify(st) };
  } catch (e) { r = { name: 'デモ meshlet-culling-demo.html', ok: false, ms: Date.now() - t0, detail: String(e.message || e).split('\n')[0] }; }
  results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name} (${r.ms}ms) ${r.detail}`);
}

const pass = results.filter(r => r.ok).length, fail = results.length - pass;
const outIdx = process.argv.indexOf('--out');
const outRel = outIdx >= 0 ? process.argv[outIdx + 1] : only ? 'tests/browser/report-meshlets-partial.json' : 'tests/browser/report-meshlets.json';
writeFileSync(path.join(ROOT, outRel), JSON.stringify({
  when: new Date().toISOString(), suite: 'P4-B Meshlet / Cluster Culling real-browser E2E', adapterMode,
  note: adapterMode === 'metal' ? 'Chromium + Metal（Apple Silicon 実 GPU）。' : 'Chromium + SwiftShader（ソフトウェア実装）。実 GPU の結果ではない。',
  pass, fail, results
}, null, 2));
console.log(`\nadapter=${adapterMode}  結果: ${pass} PASS / ${fail} FAIL （tests/browser/report-meshlets.json に保存）`);
await browser.close(); server.close(); process.exit(fail ? 1 : 0);
