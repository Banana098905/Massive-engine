// GPU Skinning の実ブラウザ E2E テスト（P3-D）。
// Chromium + --enable-unsafe-webgpu。MASSIVE_WEBGPU_ADAPTER=metal なら Apple Silicon の実 GPU（Metal）。
// 使い方: MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-skinning.mjs [--only 名前]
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

const PAGE_HELPERS = `window.CH = (() => {
  const { ME } = H;
  const mkEngine = async (w = 360, h = 260) => {
    const adapter = navigator.gpu ? await navigator.gpu.requestAdapter() : null;
    const ts = !!(adapter && adapter.features && adapter.features.has('timestamp-query'));
    const e = new ME.Engine({ canvas: H.mk(w, h), controls: false, backend: 'webgpu', background: 0x0b111c, requiredFeatures: ts ? ['timestamp-query'] : [] });
    await e.initializeAsync(); e.stop(); e.renderer.skinningTiming = ts; e._ts = ts;
    return e;
  };
  const tube = (rings = 14, sides = 8, height = 3) => {
    const positions = [], normals = [], indices = [];
    for (let i = 0; i < rings; i++) { const y = i / (rings - 1) * height; for (let s = 0; s < sides; s++) { const a = s / sides * Math.PI * 2; positions.push(Math.cos(a) * 0.5, y, Math.sin(a) * 0.5); normals.push(Math.cos(a), 0, Math.sin(a)); } }
    for (let i = 0; i < rings - 1; i++) for (let s = 0; s < sides; s++) { const a = i * sides + s, b = i * sides + (s + 1) % sides, c = (i + 1) * sides + s, d = (i + 1) * sides + (s + 1) % sides; indices.push(a, c, b, b, c, d); }
    return new ME.Geometry({ positions, normals, indices });
  };
  const mkCharacter = ({ position = [0, 0, 0], rings = 14, sides = 8 } = {}) => {
    const root = new ME.Bone('root');
    let parent = root;
    const bones = [root];
    for (let i = 1; i < 4; i++) { const b = new ME.Bone('bone' + i); b.setPosition(0, 1, 0); parent.add(b); bones.push(b); parent = b; }
    const skeleton = new ME.Skeleton(root);
    const geo = tube(rings, sides, 3);
    const mesh = new ME.Mesh(geo, new ME.Material({ color: 0x66ccff }));
    mesh.setPosition(position[0], position[1], position[2]);
    mesh.name = 'character';
    const vc = geo.vertexCount;
    const indices = new Uint32Array(vc * 4), weights = new Float32Array(vc * 4);
    for (let v = 0; v < vc; v++) {
      const y = geo.positions[v * 3 + 1];
      const seg = Math.max(0, Math.min(2, Math.floor(y)));
      const t = Math.max(0, Math.min(1, y - seg));
      indices[v * 4] = seg; indices[v * 4 + 1] = seg + 1;
      weights[v * 4] = 1 - t; weights[v * 4 + 1] = t;
    }
    const bind = skeleton.bindMesh(mesh, { indices, weights });
    return { root, bones, skeleton, mesh, bind, geometry: bind.binding.geometry, indices, weights };
  };
  const mkSkin = async (e, ch, mode = 'gpu') => e.skinning.create({ mesh: ch.mesh, skeleton: ch.skeleton, binding: ch.bind.binding, mode });
  const pose = (ch, t = 1) => { ch.bones[0].setRotationEuler(0, 0, Math.sin(t) * 0.5); ch.bones[1].setRotationEuler(Math.sin(t * 1.3) * 0.4, 0, 0); ch.bones[2].setRotationEuler(0, Math.cos(t) * 0.5, 0); ch.skeleton.updateHierarchy?.(); };
  return { mkEngine, tube, mkCharacter, mkSkin, pose };
})();`;

await T('Skinning: 実 GPU で頂点を変形し CPU 参照と一致（position / normal）', p => ev(p, async () => {
  const { ME } = H, { mkEngine, mkCharacter, mkSkin, pose } = window.CH;
  const e = await mkEngine(); e.camera.setPosition(4, 2, 8); e.camera.lookAt(0, 1.5, 0);
  const ch = await mkCharacter({ position: [1, 0, 0] }); e.add(ch.mesh);
  pose(ch, 1);
  const skin = await mkSkin(e, ch, 'gpu');
  H.assert(skin.effectiveMode === 'gpu', 'mode: ' + skin.effectiveMode);
  skin.update(); e.renderOnce();
  const gpu = await skin.readSkinnedData();
  const { matrices, jointCount } = ch.skeleton.computeJointMatrices(ch.bind.binding);
  const base = ch.bind.binding.basePositions, bn = ch.bind.binding.baseNormals;
  let maxP = 0, maxN = 0;
  const out = { position: [0, 0, 0], normal: [0, 0, 0] };
  for (let v = 0; v < base.length / 3; v++) {
    const o = v * 3;
    ME.skinVertexCPU([base[o], base[o + 1], base[o + 2]], [bn[o], bn[o + 1], bn[o + 2]], Array.from(ch.indices.subarray(v * 4, v * 4 + 4)), Array.from(ch.weights.subarray(v * 4, v * 4 + 4)), matrices, jointCount, out);
    maxP = Math.max(maxP, Math.abs(out.position[0] - gpu.positions[o]), Math.abs(out.position[1] - gpu.positions[o + 1]), Math.abs(out.position[2] - gpu.positions[o + 2]));
    maxN = Math.max(maxN, Math.abs(out.normal[0] - gpu.normals[o]), Math.abs(out.normal[1] - gpu.normals[o + 1]), Math.abs(out.normal[2] - gpu.normals[o + 2]));
  }
  H.assert(maxP < 1e-4, 'position 最大誤差: ' + maxP);
  H.assert(maxN < 1e-4, 'normal 最大誤差: ' + maxN);
  // 動的 Bounds: readback せずに更新され、GPU 出力をすべて含む（保守的）
  const sb = ch.mesh.skinnedBounds;
  H.assert(sb, 'skinnedBounds が無い');
  for (let v = 0; v < base.length / 3; v++) for (let k = 0; k < 3; k++) {
    const val = gpu.positions[v * 3 + k];
    H.assert(val >= sb.min[k] - 1e-3 && val <= sb.max[k] + 1e-3, `bounds が頂点を含まない v=${v} k=${k} ${val} in ${sb.min[k]}..${sb.max[k]}`);
  }
  let changed = 0;
  for (let i = 0; i < base.length; i++) if (Math.abs(base[i] - gpu.positions[i]) > 1e-5) changed++;
  H.assert(changed > 10, 'GPU 出力がベースと変わらない: ' + changed);
  H.assert(ch.geometry.positions[0] === base[0] && ch.geometry.positions[1] === base[1], 'GPU モードで CPU が頂点を書き換えている');
  const st = await skin.readStats();
  e.dispose();
  return { maxPosError: maxP, maxNormalError: maxN, changedComponents: changed, gpuTimeMs: st.gpuTimeMs, timestamp: e._ts };
}), { timeout: 60000 });

await T('Skinning: SkeletalAnimator と統合（速度・再生/停止・Joint 更新）', p => ev(p, async () => {
  const { ME } = H, { mkEngine, mkCharacter, mkSkin } = window.CH;
  const e = await mkEngine(); e.camera.setPosition(0, 2, 7); e.camera.lookAt(0, 1.5, 0);
  const ch = await mkCharacter();
  const anim = new ME.SkeletalAnimator(ch.skeleton);
  anim.addClip('wave', { duration: 2, tracks: [
    { bone: 'root', rotation: [{ time: 0, value: [0, 0, 0, 1] }, { time: 1, value: [0, 0, Math.sin(0.4), Math.cos(0.4)] }, { time: 2, value: [0, 0, 0, 1] }] },
    { bone: 'bone1', rotation: [{ time: 0, value: [0, 0, 0, 1] }, { time: 1, value: [Math.sin(0.3), 0, 0, Math.cos(0.3)] }, { time: 2, value: [0, 0, 0, 1] }] }
  ] });
  e.add(ch.mesh);
  const skin = await mkSkin(e, ch, 'gpu');
  anim.play('wave', { loop: true, speed: 2 });
  const frame = async dt => { anim.update(dt); skin.update(); e.renderOnce(); return skin.readSkinnedData(); };
  const a = await frame(0.1);
  const t = anim.time, upA = skin.stats.jointUploads;
  const b = await frame(0.3);
  H.assert(anim.time !== t, 'animator が進まない');
  H.assert(skin.stats.jointUploads > upA, 'Joint Matrix が更新されない');
  let diff = 0; for (let i = 0; i < a.positions.length; i++) if (Math.abs(a.positions[i] - b.positions[i]) > 1e-5) diff++;
  H.assert(diff > 10, 'アニメで頂点が変わらない: ' + diff);
  anim.stop(); const c = await frame(0.2); const d = await frame(0.2);
  let same = 0; for (let i = 0; i < c.positions.length; i++) if (Math.abs(c.positions[i] - d.positions[i]) < 1e-6) same++;
  H.assert(same === c.positions.length, '停止後も変わっている');
  H.assert(anim.speed === 2, 'speed 維持');
  e.dispose();
  return { diff, time: anim.time, speed: anim.speed, uploads: skin.stats.jointUploads };
}), { timeout: 60000 });

await T('Skinning: Renderer 統合（GPU 結果で描画・CPU/GPU 画像がほぼ一致）', p => ev(p, async () => {
  const { ME } = H, { mkEngine, mkCharacter, mkSkin, pose } = window.CH;
  const e = await mkEngine(320, 240); e.camera.setPosition(0, 2, 8); e.camera.lookAt(0, 1.5, 0);
  const ch = await mkCharacter(); ch.mesh.material = new ME.Material({ color: 0xffaa33, unlit: true }); e.add(ch.mesh);
  pose(ch, 1.2);
  const skin = await mkSkin(e, ch, 'gpu');
  skin.update();
  const gpuPx = await e.captureAsync(); const gpuN = H.nonBg(gpuPx);
  H.assert(gpuN > 100, 'GPU 描画ピクセル: ' + gpuN);
  H.assert(e.renderer.stats.skinnedMeshes === 1 && e.renderer.stats.skinningDispatches === 1, 'render stats: ' + JSON.stringify({ s: e.renderer.stats.skinnedMeshes, d: e.renderer.stats.skinningDispatches }));
  await skin.setMode('cpu');
  ch.skeleton.updateSkins();
  const cpuPx = await e.captureAsync(); const cpuN = H.nonBg(cpuPx);
  const diff = H.diff(gpuPx, cpuPx);
  H.assert(cpuN > 100, 'CPU 描画ピクセル: ' + cpuN);
  H.assert(diff < gpuN * 0.1, 'CPU/GPU 画像差が大きい: ' + diff + ' / ' + gpuN);
  e.dispose();
  return { gpuPixels: gpuN, cpuPixels: cpuN, diff };
}), { timeout: 60000 });

await T('Skinning: GPU Culling との同時利用（Indirect Draw + Skinning Dispatch）', p => ev(p, async () => {
  const { ME } = H, { mkEngine, mkCharacter, mkSkin, pose } = window.CH;
  const e = await mkEngine(); e.camera.setPosition(12, 8, 14); e.camera.lookAt(0, 1, 0);
  const ch = await mkCharacter(); e.add(ch.mesh); pose(ch, 1);
  const im = new ME.InstancedMesh(ME.Geometry.box(0.4, 0.4, 0.4), new ME.Material({ color: 0x44aa88 }), { count: 2048 });
  for (let i = 0; i < 2048; i++) im.setPositionAt(i, (i % 16 - 8) * 2, (Math.floor(i / 16) % 8) * 2, (Math.floor(i / 128) - 8) * 2);
  e.add(im);
  const skin = await mkSkin(e, ch, 'gpu');
  e.culling.setMode('gpu'); await e.culling.ready();
  skin.update(); e.renderOnce();
  const st = e.renderer.stats;
  H.assert(st.skinnedMeshes === 1 && st.skinningDispatches === 1, 'skinning: ' + JSON.stringify({ s: st.skinnedMeshes, d: st.skinningDispatches }));
  H.assert(st.indirectDraws >= 1, 'indirectDraws: ' + st.indirectDraws);
  const cs = await e.renderer.readInstancedCullingStats(im);
  H.assert(cs && cs.visible > 0, 'culling visible: ' + (cs && cs.visible));
  const d = await skin.readSkinnedData();
  H.assert(d.positions.some((v, i) => Math.abs(v - ch.bind.binding.basePositions[i]) > 1e-5), 'skinning 出力が変わっていない');
  e.dispose();
  return { indirectDraws: st.indirectDraws, cullingVisible: cs.visible, skinningDispatches: st.skinningDispatches };
}), { timeout: 60000 });

await T('Skinning: 複数キャラクター（複数 Skeleton）が独立して動く', p => ev(p, async () => {
  const { ME } = H, { mkEngine, mkCharacter, mkSkin } = window.CH;
  const e = await mkEngine(360, 260); e.camera.setPosition(0, 2, 12); e.camera.lookAt(0, 1, 0);
  const chars = [], skins = [];
  for (let i = 0; i < 3; i++) {
    const ch = await mkCharacter({ position: [(i - 1) * 3, 0, 0] });
    ch.bones[0].setRotationEuler(0, 0, 0.3 + i * 0.4); ch.mesh.material = new ME.Material({ color: [0xff8040, 0x66ccff, 0x88ff88][i], unlit: true });
    e.add(ch.mesh); chars.push(ch); skins.push(await mkSkin(e, ch, 'gpu'));
  }
  for (const s of skins) s.update();
  const px = await e.captureAsync();
  H.assert(H.nonBg(px) > 300, '描画: ' + H.nonBg(px));
  H.assert(e.renderer.stats.skinnedMeshes === 3 && e.renderer.stats.skinningDispatches === 3, 'stats: ' + JSON.stringify({ s: e.renderer.stats.skinnedMeshes, d: e.renderer.stats.skinningDispatches }));
  const outs = [];
  for (const s of skins) { const d = await s.readSkinnedData(); outs.push(Array.from(d.positions.slice(0, 12))); }
  H.assert(JSON.stringify(outs[0]) !== JSON.stringify(outs[1]) && JSON.stringify(outs[1]) !== JSON.stringify(outs[2]), '出力が同一');
  e.dispose();
  return { characters: 3, skinnedMeshes: 3, first: outs[0].slice(0, 3) };
}), { timeout: 60000 });

await T('Skinning: Auto モードと WebGL2 フォールバック', p => ev(p, async () => {
  const { ME } = H;
  const gl = new ME.Engine({ canvas: H.mk(160, 120), controls: false, backend: 'webgl2' });
  const { mkCharacter } = window.CH;
  const ch = await mkCharacter();
  const glSkin = await gl.skinning.create({ mesh: ch.mesh, skeleton: ch.skeleton, binding: ch.bind.binding, mode: 'gpu' });
  H.assert(glSkin.effectiveMode === 'cpu', 'WebGL2 effective: ' + glSkin.effectiveMode);
  H.assert(glSkin.gpuSupported === false, 'WebGL2 gpuSupported');
  H.assert(glSkin.buffer === null, 'WebGL2 で GPU buffer を作らない');
  gl.add(ch.mesh); ch.skeleton.updateSkins(); gl.renderOnce();
  gl.dispose();
  return { webgl2Effective: glSkin.effectiveMode };
}), { timeout: 60000 });

await T('Skinning: リソース破棄・Registry クリーンアップ', p => ev(p, async () => {
  const { mkEngine, mkCharacter, mkSkin } = window.CH;
  const e = await mkEngine();
  const ch = await mkCharacter(); e.add(ch.mesh);
  const skin = await mkSkin(e, ch, 'gpu');
  H.assert(e.renderer.skinningSystemCount === 1, 'registered');
  H.assert(skin.dispose() === true && skin.dispose() === false, 'dispose 冪等');
  H.assert(e.renderer.skinningSystemCount === 0, 'unregistered');
  H.assert(ch.bind.binding.gpuSkinning === null, 'binding cleared');
  H.assert(e.renderer.statistics.resources === 0, 'registry: ' + e.renderer.statistics.resources);
  e.dispose(); return { resources: 0 };
}), { timeout: 60000 });

const DEMO = async (name, url, readyFn, fn, check = null) => {
  const t0 = Date.now(); let r;
  try {
    if (page) await page.close();
    page = await browser.newPage({ viewport: { width: 1100, height: 700 } }); pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message)); page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
    await page.goto(base + url);
    await page.waitForFunction(readyFn, null, { timeout: 30000 });
    const st = await page.evaluate(fn);
    if (pageErrors.length) throw new Error(pageErrors.join(' | '));
    if (check) check(st);
    r = { name, ok: true, ms: Date.now() - t0, detail: JSON.stringify(st) };
  } catch (e) { r = { name, ok: false, ms: Date.now() - t0, detail: String(e.message || e).split('\n')[0] }; }
  results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name} (${r.ms}ms) ${r.detail}`);
};
await DEMO('デモ gpu-skinning-demo.html（GPU Skinning Lab）', '/examples/gpu-skinning-demo.html',
  () => window.__gpuSkinningDemo && window.__gpuSkinningDemo.skin,
  async () => {
    const d = window.__gpuSkinningDemo;
    await d.setMode('gpu');
    const st = await d.frames(10);
    return { mode: d.skin.effectiveMode, dispatches: st.dispatches, gpuTimeMs: st.gpuTimeMs, vertices: d.skin.vertexCount, joints: d.skin.jointCount };
  }, st => { if (st.mode !== 'gpu' || !(st.dispatches > 0)) throw new Error('Demo A: ' + JSON.stringify(st)); });
await DEMO('デモ gpu-skinning-multi-demo.html（複数キャラ + GPU Culling）', '/examples/gpu-skinning-multi-demo.html',
  () => window.__gpuSkinningMultiDemo && window.__gpuSkinningMultiDemo.characters.length > 0,
  async () => {
    const d = window.__gpuSkinningMultiDemo;
    const r = await d.frames(8);
    return { ...r, characters: d.characters.length, cullingVisible: d.lastCull ? d.lastCull.visible : null, cullingMode: d.engine.culling.describe().effective };
  }, st => { if (!(st.skinnedMeshes >= 3) || !(st.indirectDraws >= 1) || !(st.cullingVisible > 0)) throw new Error('Demo B: ' + JSON.stringify(st)); });

const pass = results.filter(r => r.ok).length, fail = results.length - pass;
const outIdx = process.argv.indexOf('--out');
const outRel = outIdx >= 0 ? process.argv[outIdx + 1] : only ? 'tests/browser/report-skinning-partial.json' : 'tests/browser/report-skinning.json';
writeFileSync(path.join(ROOT, outRel), JSON.stringify({
  when: new Date().toISOString(), suite: 'P3-D GPU Skinning real-browser E2E', adapterMode,
  note: adapterMode === 'metal' ? 'Chromium + Metal（Apple Silicon 実 GPU）。機能確認であり性能測定ではない。' : 'Chromium + SwiftShader（ソフトウェア実装）。実 GPU の結果ではない。',
  pass, fail, results
}, null, 2));
console.log(`\nadapter=${adapterMode}  結果: ${pass} PASS / ${fail} FAIL （tests/browser/report-skinning.json に保存）`);
await browser.close(); server.close(); process.exit(fail ? 1 : 0);
