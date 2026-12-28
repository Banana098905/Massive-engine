// GPU Rigid Body（Hybrid: GPU 積分 + CPU Collision/Constraint）の実ブラウザ E2E（P5-B）。
// 使い方: MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-gpu-rigid-body.mjs [--only 名前]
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
async function T(name, fn, { timeout = 180000 } = {}) {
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

await T('Rigid: 実 GPU 積分 + CPU Collision の Hybrid で地面に安定して落下する', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const N = 128, w = await e.gpuPhysics.create({ maxBodies: N, mode: 'gpu', autoGpuThreshold: 1, ground: true, groundY: 0, restitution: 0.15, friction: 0.6, collision: true, solverIterations: 4 });
  for (let i = 0; i < N; i++) w.addRigidBody({ position: [(i % 8) * 0.9 - 3.6, 0.7 + Math.floor(i / 8) * 0.9, 0], radius: 0.55, mass: 1 });
  let contacts = 0;
  for (let i = 0; i < 60; i++) { await w.stepAsync(1 / 60); if (w._lastCollision) contacts = Math.max(contacts, w._lastCollision.contacts); }
  const state = await w.readState();
  let minY = Infinity, bad = 0;
  for (let i = 0; i < N; i++) { const y = state[i * ME.GPU_PHYSICS_FLOATS + 1]; minY = Math.min(minY, y); if (!Number.isFinite(y) || y < -0.35) bad++; }
  H.assert(bad === 0, '地面を突き抜けた body: ' + bad + ' minY=' + minY);
  H.assert(w.tick === 60, 'tick: ' + w.tick);
  H.assert(contacts > 0, '衝突が起きていない');
  H.assert(w.stats.activeBodies === N, 'active: ' + w.stats.activeBodies);
  w.dispose(); e.dispose();
  return { bodies: N, tick: 60, minY: +minY.toFixed(3), maxContacts: contacts, active: N };
}), { timeout: 90000 });

await T('Rigid: Constraint（Distance / Hinge）が Hybrid で解ける', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const w = await e.gpuPhysics.create({ maxBodies: 8, mode: 'gpu', autoGpuThreshold: 1, ground: false, collision: false, constraints: true });
  const a = w.addRigidBody({ position: [0, 5, 0], radius: 0.3, mass: 1 });
  const b = w.addRigidBody({ position: [3, 5, 0], radius: 0.3, mass: 1 });
  w.constraintSystem.addDistance(a.index, b.index, 1);
  for (let i = 0; i < 30; i++) await w.stepAsync(1 / 60);
  const d = Math.hypot(...[0, 1, 2].map(k => w.cpuState[b.index * ME.GPU_PHYSICS_FLOATS + k] - w.cpuState[a.index * ME.GPU_PHYSICS_FLOATS + k]));
  H.assert(Math.abs(d - 1) < 0.4, 'distance: ' + d);
  H.assert(w.stats.constraintCount === 1, 'constraintCount');
  w.dispose(); e.dispose();
  return { distance: +d.toFixed(3), target: 1, constraints: 1 };
}), { timeout: 60000 });

await T('Rigid: 衝突結果が InstancedMesh 描画へ反映される', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop(); e.camera.setPosition(0, 5, 16); e.camera.lookAt(0, 2, 0); e.addDefaultLights();
  const N = 64, w = await e.gpuPhysics.create({ maxBodies: N, mode: 'gpu', autoGpuThreshold: 1, ground: true, groundY: 0, collision: true });
  for (let i = 0; i < N; i++) w.addRigidBody({ position: [(i % 8) * 1.1 - 4, 2 + Math.floor(i / 8) * 1.2, 0], radius: 0.4, mass: 1 });
  const im = new ME.InstancedMesh(ME.Geometry.sphere(1, 12, 8), new ME.Material({ color: 0x66ccff }), { count: N });
  for (let i = 0; i < N; i++) im.setColorAt(i, 0.4, 0.7, 1);
  e.add(im); w.bindInstanceOutput(im);
  for (let i = 0; i < 20; i++) await w.stepAsync(1 / 60);
  const px = await e.captureAsync();
  H.assert(H.nonBg(px) > 100, '描画が空: ' + H.nonBg(px));
  const st = await w.readState();
  const ig = im._gpu.get(e.renderer);
  const m = new Float32Array((await e.renderer.readStorageBuffer({ handle: ig.matrix, size: ig.matrix.size }, { offset: 0, size: 64 })).buffer);
  H.assert(Math.abs(m[13] - st[1]) < 1e-3, `instance y ${m[13]} != state ${st[1]}`);
  w.dispose(); im.dispose(); e.dispose();
  return { pixels: H.nonBg(px), body0Y: +st[1].toFixed(3), instanceY: +m[13].toFixed(3) };
}), { timeout: 60000 });

await T('Rigid: body の追加・削除と active 数の管理', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const w = await e.gpuPhysics.create({ maxBodies: 4, mode: 'cpu' });
  const a = w.addRigidBody({ position: [0, 2, 0], radius: 0.5, mass: 1 });
  const b = w.addRigidBody({ position: [1, 2, 0], radius: 0.5, mass: 1 });
  H.assert(w.activeBodyCount === 2, 'active: ' + w.activeBodyCount);
  H.assert(a.remove() === true && a.remove() === false, 'remove 冪等');
  H.assert(w.activeBodyCount === 1, 'active after remove: ' + w.activeBodyCount);
  H.assert(a.alive === false, 'alive');
  w.dispose(); e.dispose();
  return { active: 1, removed: true };
}), { timeout: 60000 });

await T('Rigid: WebGL2 は CPU Solver で動作し GPU を偽装しない', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(240, 180), controls: false, backend: 'webgl2' });
  const w = await e.gpuPhysics.create({ maxBodies: 8, mode: 'gpu', ground: true, groundY: 0, collision: true });
  H.assert(w.effectiveMode === 'cpu', 'effective: ' + w.effectiveMode);
  H.assert(w.buffer === null, 'GPU Buffer を作っている');
  w.addRigidBody({ position: [0, 2, 0], radius: 0.5, mass: 1 });
  w.addRigidBody({ position: [0.2, 2.1, 0], radius: 0.5, mass: 1 });
  let maxContacts = 0;
  for (let i = 0; i < 90; i++) { w.step(1 / 60); if (w._lastCollision) maxContacts = Math.max(maxContacts, w._lastCollision.contacts); }
  H.assert(w._lastCollision !== null && maxContacts > 0, 'CPU Collision が動いていない: ' + maxContacts);
  H.assert(w.cpuState[1] > -0.2, 'y: ' + w.cpuState[1]);
  w.dispose(); e.dispose();
  return { effectiveMode: 'cpu', y: +w.cpuState[1].toFixed(3), maxContacts };
}), { timeout: 60000 });


await T('Collision: GPU Broad Phase が重複なしの候補ペアを生成する', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const N = 256, w = await e.gpuPhysics.create({ maxBodies: N, mode: 'gpu', autoGpuThreshold: 1, ground: false, collision: true, gpuCollision: true, maxPairs: 65536 });
  for (let i = 0; i < N; i++) w.addRigidBody({ position: [(i % 32) * 1.0, (Math.floor(i / 32) % 8) * 1.0, 0], radius: 0.6, mass: 1 });
  H.assert(w.gpuBroadphase, 'GPU Broad Phase が作られていない');
  w.uploadState();
  const enc = e.renderer.device.createCommandEncoder();
  w.gpuBroadphase.encode(enc, w.bodyCount);
  e.renderer.device.queue.submit([enc.finish()]);
  const r = await w.gpuBroadphase.readPairs(), state = w.cpuState, seen = new Set();
  const bstat = await w.gpuBroadphase.readStats();
  H.assert(bstat.overflowCells === 0 && bstat.overflowPairs === 0, 'overflow: ' + JSON.stringify(bstat));
  H.assert(r.count > 0, '候補ペア 0: ' + JSON.stringify(bstat));
  for (let k = 0; k < r.count; k++) {
    const a = r.pairs[k * 2], b = r.pairs[k * 2 + 1];
    H.assert(a < b, '順序');
    const key = a * 1000000 + b; H.assert(!seen.has(key), '重複ペア'); seen.add(key);
    const oa = a * ME.GPU_PHYSICS_FLOATS, ob = b * ME.GPU_PHYSICS_FLOATS;
    for (let ax = 0; ax < 3; ax++) H.assert(Math.abs(state[oa + ax] - state[ob + ax]) <= state[oa + 3] + state[ob + 3] + 1e-3, 'AABB 非重複ペア');
  }
  await w.stepAsync(1 / 60);
  const contacts = w._lastCollision ? w._lastCollision.contacts : 0;
  H.assert(contacts > 0, 'Solver へ接触が渡っていない: ' + contacts);
  w.dispose(); e.dispose();
  return { gpuPairs: r.count, contacts, overflow: 0 };
}), { timeout: 90000 });

await T('Collision: ペア上限超過時は overflow を記録し CPU Broad Phase へ安全に戻る', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const N = 128, w = await e.gpuPhysics.create({ maxBodies: N, mode: 'gpu', autoGpuThreshold: 1, ground: false, collision: true, gpuCollision: true, maxPairs: 8 });
  for (let i = 0; i < N; i++) w.addRigidBody({ position: [(i % 8) * 0.2, (Math.floor(i / 8) % 8) * 0.2, Math.floor(i / 64) * 0.2], radius: 0.6, mass: 1 });
  await w.stepAsync(1 / 60);
  H.assert(w.stats.gpuBroadphaseOverflow > 0, 'overflow が記録されていない');
  H.assert(w.stats.gpuBroadphasePairs === 0, 'overflow 時に GPU ペアを使ってしまった');
  H.assert(w._lastCollision && w._lastCollision.contacts > 0, 'CPU Broad Phase へフォールバックしていない');
  w.dispose(); e.dispose();
  return { overflow: w.stats.gpuBroadphaseOverflow, fallbackContacts: w._lastCollision ? w._lastCollision.contacts : 0 };
}), { timeout: 90000 });


{ // GPU Collision Detection Lab のスモーク
  const t0 = Date.now(); let r;
  try {
    if (page) await page.close();
    page = await browser.newPage({ viewport: { width: 1100, height: 700 } }); pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message)); page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
    await page.goto(base + '/examples/gpu-collision-lab.html');
    await page.waitForFunction(() => window.__gpuCollisionLab && window.__gpuCollisionLab.world, null, { timeout: 30000 });
    const st = await page.evaluate(async () => {
      const d = window.__gpuCollisionLab;
      await new Promise(r => setTimeout(r, 400));
      const out = {};
      for (const bp of ['sap', 'hash', 'bvh']) { d.setBroadphase(bp); out[bp] = await d.frames(5); }
      return out;
    });
    if (pageErrors.length) throw new Error(pageErrors.join(' | '));
    for (const k of ['sap', 'hash', 'bvh']) if (!(st[k].pairs > 0 && st[k].contacts >= 0)) throw new Error(k + ': ' + JSON.stringify(st[k]));
    r = { name: 'デモ gpu-collision-lab.html（Broad Phase 切替・可視化）', ok: true, ms: Date.now() - t0, detail: JSON.stringify({ sap: st.sap.pairs, hash: st.hash.pairs, bvh: st.bvh.pairs, contacts: st.sap.contacts }) };
  } catch (e) { r = { name: 'デモ gpu-collision-lab.html', ok: false, ms: Date.now() - t0, detail: String(e.message || e).split('\n')[0] }; }
  results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name} (${r.ms}ms) ${r.detail}`);
}


await T('Contact: GPU Narrow Phase / Contact Generation が CPU 参照と一致', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const N = 192, w = await e.gpuPhysics.create({ maxBodies: N, mode: 'gpu', autoGpuThreshold: 1, ground: true, groundY: 0, collision: true, gpuCollision: true, maxPairs: 65536 });
  for (let i = 0; i < N; i++) w.addRigidBody({ position: [(i % 8) * 0.45, 0.5 + Math.floor(i / 8) % 8 * 0.45, Math.floor(i / 64) * 0.45], radius: 0.35, mass: 1 });
  w.uploadState();
  const enc = e.renderer.device.createCommandEncoder(); w.gpuBroadphase.encode(enc, N); e.renderer.device.queue.submit([enc.finish()]);
  const bp = await w.gpuBroadphase.readPairs();
  H.assert(bp.count > 0, 'pairs 0');
  const cc = new ME.GPUComputeContacts(e.renderer, w.buffer.state.buffer, w.gpuBroadphase.pairs, { maxBodies: N, maxContacts: 65536, groundY: 0 });
  await cc.initialize();
  const enc2 = e.renderer.device.createCommandEncoder(); cc.encode(enc2, bp.count, N); e.renderer.device.queue.submit([enc2.finish()]);
  const gpu = await cc.readContacts(), gs = await cc.readStats();
  const cpu = ME.generateContactsCPU(w.cpuState, N, bp.pairs, { groundY: 0 });
  H.assert(gs.overflow === 0, 'overflow: ' + gs.overflow);
  H.assert(gpu.count > 0, 'contacts 0');
  const key = c => c.a < c.b ? c.a * 1000000 + c.b : c.b * 1000000 + c.a;
  const g = new Map(gpu.contacts.map(c => [key(c), c])), cp = new Map(cpu.map(c => [key(c), c]));
  H.assert(g.size === cp.size, `count gpu=${g.size} cpu=${cp.size} gpuRaw=${gpu.count} gpuStats=${JSON.stringify(gs)}`);
  let maxPen = 0, maxN = 0;
  for (const [k, c] of cp) { const x = g.get(k); H.assert(x, 'missing ' + k); maxPen = Math.max(maxPen, Math.abs(x.pen - c.pen)); maxN = Math.max(maxN, Math.hypot(x.nx - c.nx, x.ny - c.ny, x.nz - c.nz)); }
  H.assert(maxPen < 1e-4 && maxN < 1e-3, `pen ${maxPen} normal ${maxN}`);
  cc.dispose(); w.dispose(); e.dispose();
  return { pairs: bp.count, gpuContacts: gpu.count, cpuContacts: cpu.length, maxPen, maxN, stats: gs };
}), { timeout: 90000 });

const pass = results.filter(x => x.ok).length, fail = results.length - pass;
const outIdx = process.argv.indexOf('--out');
const outRel = outIdx >= 0 ? process.argv[outIdx + 1] : only ? 'tests/browser/report-gpu-rigid-body-partial.json' : 'tests/browser/report-gpu-rigid-body.json';
writeFileSync(path.join(ROOT, outRel), JSON.stringify({
  when: new Date().toISOString(), suite: 'P5-B GPU Rigid Body real-browser E2E', adapterMode,
  note: adapterMode === 'metal' ? 'Chromium + Metal（Apple Silicon 実 GPU）。積分は GPU、Collision/Constraint は CPU の Hybrid。' : 'Chromium + SwiftShader。実 GPU の結果ではない。',
  pass, fail, results
}, null, 2));
console.log(`\nadapter=${adapterMode}  結果: ${pass} PASS / ${fail} FAIL （tests/browser/report-gpu-rigid-body.json に保存）`);
await browser.close(); server.close(); process.exit(fail ? 1 : 0);
