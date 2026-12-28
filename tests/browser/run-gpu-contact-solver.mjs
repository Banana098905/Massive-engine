// P5-H2: GPU Contact Solver / stepAsync 統合の実ブラウザ E2E。
// 使い方: MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-gpu-contact-solver.mjs
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { startServer } from '../../tools/serve.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const req = createRequire(import.meta.url);
const { chromium } = req('playwright');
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
  const t0 = Date.now(); let r;
  try {
    await fresh();
    const detail = await Promise.race([fn(page), new Promise((_, rej) => setTimeout(() => rej(new Error('タイムアウト ' + timeout + 'ms')), timeout))]);
    if (pageErrors.length) throw new Error('ページエラー: ' + pageErrors.join(' | '));
    r = { name, ok: true, ms: Date.now() - t0, detail: JSON.stringify(detail) };
  } catch (e) { r = { name, ok: false, ms: Date.now() - t0, detail: String(e.message || e).split('\n')[0] }; }
  results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${name} (${r.ms}ms) ${r.detail}`);
}
const ev = (p, fn) => p.evaluate(fn);

await T('P5-H2: GPU Contact Solver が stepAsync 内で実行され、速度を更新する', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const N = 64, w = await e.gpuPhysics.create({ maxBodies: N, mode: 'gpu', autoGpuThreshold: 1, ground: false, collision: true, gpuCollision: true, gpuContacts: true, maxPairs: 65536, maxContacts: 65536, solverMode: 'gpu' });
  for (let i = 0; i < N; i++) w.addRigidBody({ position: [(i % 8) * 0.5, Math.floor(i / 8) * 0.5, 0], radius: 0.4, mass: 1, velocity: [0, -1, 0] });
  await w.stepAsync(1 / 60);
  const st = await w.readState();
  let changed = 0, finite = true;
  for (let i = 0; i < N; i++) { const o = i * ME.GPU_PHYSICS_FLOATS; if (!Number.isFinite(st[o] + st[o + 8])) finite = false; if (Math.abs(st[o + 8]) + Math.abs(st[o + 9]) + Math.abs(st[o + 10]) > 0.001) changed++; }
  H.assert(finite, '非有限値');
  H.assert(w.stats.gpuSolved === true, 'GPU Solver が実行されていない: ' + JSON.stringify({ solved: w.stats.gpuSolved, mode: w.stats.effectiveSolverMode, contacts: w.stats.gpuContactCount, overflow: w.stats.gpuContactOverflow }));
  H.assert(w.stats.effectiveSolverMode === 'gpu', 'effectiveSolverMode: ' + w.stats.effectiveSolverMode);
  H.assert(w.stats.gpuSolverContacts > 0, 'solver contacts 0');
  H.assert(changed > 0, '速度が更新されていない');
  w.dispose(); e.dispose();
  return { gpuSolved: w.stats.gpuSolved, contacts: w.stats.gpuSolverContacts, changed, readbackMs: +w.stats.contactReadbackMs.toFixed(3) };
}), { timeout: 120000 });

await T('P5-H2: GPU Solver と CPU Solver が同条件で概ね一致する', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const N = 64, mk = async solverMode => {
    const w = await e.gpuPhysics.create({ maxBodies: N, mode: 'gpu', autoGpuThreshold: 1, ground: false, collision: true, gpuCollision: true, gpuContacts: true, maxPairs: 65536, maxContacts: 65536, solverMode });
    for (let i = 0; i < N; i++) w.addRigidBody({ position: [(i % 8) * 0.5, (Math.floor(i / 8) % 8) * 0.5, 0], radius: 0.4, mass: 1, velocity: [0, -1, 0] });
    await w.stepAsync(1 / 60);
    const st = await w.readState();
    return { w, st };
  };
  const g = await mk('gpu'), c = await mk('cpu');
  let maxDiff = 0;
  for (let i = 0; i < N; i++) for (let k = 0; k < 3; k++) maxDiff = Math.max(maxDiff, Math.abs(g.st[i * ME.GPU_PHYSICS_FLOATS + 8 + k] - c.st[i * ME.GPU_PHYSICS_FLOATS + 8 + k]));
  H.assert(g.w.stats.effectiveSolverMode === 'gpu' && c.w.stats.effectiveSolverMode === 'cpu', 'modes');
  H.assert(maxDiff < 5, '速度差が大きすぎる: ' + maxDiff); // Jacobi vs Gauss-Seidel の差
  g.w.dispose(); c.w.dispose(); e.dispose();
  return { maxVelocityDiff: +maxDiff.toFixed(4), gpuContacts: g.w.stats.gpuSolverContacts, cpuContacts: c.w.stats.contacts };
}), { timeout: 120000 });

await T('P5-H2: Contact Overflow 時は GPU Solver を実行せず CPU 経路へ戻る', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const N = 128, w = await e.gpuPhysics.create({ maxBodies: N, mode: 'gpu', autoGpuThreshold: 1, ground: false, collision: true, gpuCollision: true, gpuContacts: true, maxPairs: 65536, maxContacts: 8, solverMode: 'gpu' });
  for (let i = 0; i < N; i++) w.addRigidBody({ position: [i * 0.5, 0, 0], radius: 0.5, mass: 1 });
  await w.stepAsync(1 / 60);
  H.assert(w.stats.gpuContactOverflow > 0, 'overflow が記録されていない');
  H.assert(w.stats.gpuSolved === false, 'overflow なのに GPU Solver を実行した');
  H.assert(w.stats.effectiveSolverMode === 'cpu', 'CPU 経路へ戻っていない: ' + w.stats.effectiveSolverMode);
  H.assert(w._lastCollision && w._lastCollision.contacts > 0, 'CPU Solver が動いていない');
  w.dispose(); e.dispose();
  return { overflow: w.stats.gpuContactOverflow, gpuSolved: w.stats.gpuSolved, cpuContacts: w._lastCollision.contacts };
}), { timeout: 120000 });

await T('P5-H2: Device Lost / Resource Dispose', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const w = await e.gpuPhysics.create({ maxBodies: 32, mode: 'gpu', autoGpuThreshold: 1, collision: true, gpuCollision: true, gpuContacts: true, solverMode: 'gpu' });
  for (let i = 0; i < 16; i++) w.addRigidBody({ position: [(i % 4) * 0.5, Math.floor(i / 4) * 0.5, 0], radius: 0.4, mass: 1 });
  await w.stepAsync(1 / 60);
  const before = e.renderer.statistics.resources;
  e.renderer.device.destroy();
  await new Promise(res => e.renderer.device.lost.then(res));
  await new Promise(r => setTimeout(r, 20));
  let code = null;
  try { await w.stepAsync(1 / 60); } catch (x) { code = x.code; }
  H.assert(code === 'E_DEVICE_LOST', 'device lost: ' + code);
  w.dispose();
  H.assert(e.renderer.statistics.resources === 0, 'Registry が残る: ' + e.renderer.statistics.resources);
  e.dispose();
  return { before, deviceLost: code, after: 0 };
}), { timeout: 120000 });

await T('P5: 角Impulse改善: 等方近似 vs ワールド慣性テンソル（同条件・実GPU）', p => ev(p, async () => {
  const { ME } = H;
  const e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const N = 3, STEPS = 60;
  const mk = async mode => {
    const w = await e.gpuPhysics.create({ maxBodies: N + 1, mode: 'gpu', autoGpuThreshold: 1, ground: false, collision: true, gpuCollision: true, gpuContacts: true, maxPairs: 65536, maxContacts: 65536, solverMode: 'gpu', angularInertia: mode });
    w.addRigidBody({ shape: 'box', halfExtents: [1.5, 0.5, 1.5], position: [0, -0.5, 0], mass: 0 }); // 静的床
    for (let i = 0; i < N; i++) w.addRigidBody({ shape: 'box', halfExtents: [0.2, 0.3, 0.4], mass: 1, position: [i * 0.5 - 0.5, 0.55, 0], orientation: [Math.sin(0.12), 0, Math.sin(0.08), Math.cos(0.12)], angularVelocity: [0.5, 0, 1], velocity: [0, 0, 0] });
    return w;
  };
  const iso = await mk('isotropic'), ten = await mk('world');
  const snap = async w => { const st = await w.readState(); const out = []; for (let i = 1; i <= N; i++) { const o = i * ME.GPU_PHYSICS_FLOATS; out.push({ w: [st[o + 12], st[o + 13], st[o + 14]], q: [st[o + 4], st[o + 5], st[o + 6], st[o + 7]] }); } return out; };
  let a10, b10, gpuSteps = 0, maxContacts = 0, maxPairs = 0, maxWritten = 0; const series = [];
  for (let s = 1; s <= STEPS; s++) { await iso.stepAsync(1 / 60); await ten.stepAsync(1 / 60); if (iso.stats.gpuSolved) gpuSteps++; maxPairs = Math.max(maxPairs, iso.stats.gpuBroadphasePairs || 0); maxWritten = Math.max(maxWritten, iso.stats.gpuContactCount || 0); maxContacts = Math.max(maxContacts, iso.stats.gpuSolverContacts || 0); if (s % 5 === 0) { const A = await snap(iso), B = await snap(ten); series.push({ s, iso: +Math.max(...A.map(o => Math.hypot(...o.w))).toFixed(2), ten: +Math.max(...B.map(o => Math.hypot(...o.w))).toFixed(2) }); if (s === 20) { a10 = A; b10 = B; } } }
  const a40 = await snap(iso), b40 = await snap(ten);
  const meanW = arr => arr.reduce((m, o) => m + Math.hypot(...o.w), 0) / arr.length;
  const angleBetween = (q, r) => { const d = Math.abs(q[0] * r[0] + q[1] * r[1] + q[2] * r[2] + q[3] * r[3]); return 2 * Math.acos(Math.min(1, d)); };
  let meanAngle = 0; for (let i = 0; i < N; i++) meanAngle += angleBetween(a40[i].q, b40[i].q); meanAngle /= N;
  const rIso = meanW(a40), rTen = meanW(b40);
  const finite = [...a40, ...b40].every(o => o.w.every(Number.isFinite) && o.q.every(Number.isFinite));
  H.assert(finite, '非有限値');
  H.assert(gpuSteps > 0, 'GPU Solver が一度も動いていない');
  // 正直な結果: テンソル版は数理的には正しいが、現行 Jacobi ソルバでは等方近似より不安定（下の数値を参照）。
  const out = { bodies: N, steps: STEPS, gpuSteps, maxContacts, moreStable: rTen < rIso ? 'world' : 'isotropic', series, residualSpin20: { isotropic: +meanW(a10).toFixed(4), tensor: +meanW(b10).toFixed(4) }, residualSpin60: { isotropic: +rIso.toFixed(4), tensor: +rTen.toFixed(4) }, meanOrientationDiffRad: +meanAngle.toFixed(3), note: '静的床の上の箱。残留スピンが小さいほど安定。角度差は 2 モードの軌道の違い。' };
  iso.dispose(); ten.dispose(); e.dispose();
  return out;}), { timeout: 180000 });

const pass = results.filter(r => r.ok).length, fail = results.length - pass;
writeFileSync(path.join(ROOT, 'tests/browser/report-gpu-contact-solver.json'), JSON.stringify({
  when: new Date().toISOString(), suite: 'P5-H2 GPU Contact Solver', adapterMode,
  note: adapterMode === 'metal' ? 'Chromium + Metal（Apple Silicon 実 GPU）。' : 'Chromium + SwiftShader。実 GPU の結果ではない。',
  pass, fail, results
}, null, 2));
console.log(`\nadapter=${adapterMode}  結果: ${pass} PASS / ${fail} FAIL`);
await browser.close(); server.close(); process.exit(fail ? 1 : 0);
