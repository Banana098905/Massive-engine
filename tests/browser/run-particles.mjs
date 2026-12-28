// GPU Particle System の実ブラウザ E2E テスト（P3-B）。
// Chromium + --enable-unsafe-webgpu。MASSIVE_WEBGPU_ADAPTER=metal なら Apple Silicon の実 GPU（Metal）。
// 使い方: MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-particles.mjs [--only 名前]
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

await T('Particle: 実 GPU で生成・既定値・プリセット・上限', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  H.assert(e.isComputeSupported === true, 'isComputeSupported');
  H.assert(e.particles.supported === true, 'particles.supported');
  const sys = await e.particles.create({ maxParticles: 128, preset: 'fire' });
  H.assert(sys.capacity === 128, 'capacity');
  H.assert(sys.emitter.shape === 'sphere' && sys.emitter.emissionRate > 0, 'preset emitter');
  H.assert(sys.buffer.bytes === 128 * 80 + 16, 'buffer bytes: ' + sys.buffer.bytes);
  H.assert(e.renderer.particleSystemCount === 1, 'registered');
  const names = ME.PARTICLE_PRESET_NAMES;
  H.assert(names.length === 6 && names.includes('rain'), 'presets: ' + names);
  const caps = e.renderer.capabilities.limits;
  const maxByStorage = Math.floor(caps.maxStorageBufferBindingSize / 80);
  H.assert(maxByStorage > 0, 'storage limit');
  const bad = await e.particles.create({ maxParticles: 0x7fffffff }).then(() => null, x => x);
  H.assert(bad && bad.code === 'E_BUFFER_LIMIT', 'limit error: ' + (bad && bad.code));
  sys.dispose(); e.dispose();
  return { capacity: 128, presets: names, maxByStorage };
}), { timeout: 60000 });

await T('Particle: GPU の Spawn が JS ミラー（同じ PCG）と一致する', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const sys = await e.particles.create({ maxParticles: 64, emitter: { shape: 'sphere', radius: 1.5, emissionRate: 1000, angle: 0.4, seed: 4242, speed: [1, 2], lifetime: [1, 2], size: [0.1, 0.2] }, simulation: { gravity: [0, 0, 0] } });
  sys.play();
  sys.update(0.001); // spawnCount = 1 → slot 0 だけ spawn
  const bytes = await sys.readParticles({ offset: 0, size: 80 });
  const f = new Float32Array(bytes.buffer, bytes.byteOffset, 20), u = new Uint32Array(bytes.buffer, bytes.byteOffset, 20);
  const ref = sys.emitter.sampleSpawn(0, 0), dt = 0.001;
  H.assert(u[19] === ref.rng, 'rng gpu=' + u[19] + ' js=' + ref.rng);
  // GPU は spawn 後に同じ dispatch 内で 1 ステップ積分する（速度 → 位置の順）。
  const vel = ref.velocity.map((v, k) => v + ref.acceleration[k] * dt);
  const pos = ref.position.map((v, k) => v + vel[k] * dt);
  const close = (a, b, tol = 1e-5) => Math.abs(a - b) <= tol;
  for (let k = 0; k < 3; k++) { H.assert(close(f[k], pos[k]), `position[${k}] gpu=${f[k]} js=${pos[k]}`); H.assert(close(f[4 + k], vel[k]), `velocity[${k}] gpu=${f[4 + k]} js=${vel[k]}`); }
  // 新規 spawn は同じフレーム内で寿命を減らさない（減算は既存粒子のみ）。積分だけが 1 回入る。
  H.assert(close(f[3], ref.life, 1e-5) && close(f[7], ref.maxLife, 1e-5), 'life gpu=' + f[3] + ' js=' + ref.life);
  H.assert(close(f[11], ref.size, 1e-5), 'size');
  H.assert(close(f[16], ref.rotation + ref.angularVelocity * dt, 1e-4), 'rotation gpu=' + f[16] + ' js=' + (ref.rotation + ref.angularVelocity * dt));
  H.assert(u[18] === 1, 'active');
  const st = await sys.readStats();
  H.assert(st.active === 1 && st.emitted === 1, 'control: ' + JSON.stringify(st));
  sys.dispose(); e.dispose();
  return { gpuPos: [f[0], f[1], f[2]].map(v => +v.toFixed(4)), jsPos: ref.position.map(v => +v.toFixed(4)), active: st.active };
}), { timeout: 60000 });

await T('Particle: Position / Velocity / Lifetime 更新（GPU Compute）', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const sys = await e.particles.create({ maxParticles: 8, emitter: { emissionRate: 0 }, simulation: { gravity: [0, -2, 0], maxDelta: 1 } });
  sys.play();
  const pack = ({ pos = [0, 0, 0], vel = [0, 0, 0], life = 10, maxLife = 10, size = 0.1, active = 1 }) => {
    const b = new Uint8Array(80), f = new Float32Array(b.buffer), u = new Uint32Array(b.buffer);
    f[0] = pos[0]; f[1] = pos[1]; f[2] = pos[2]; f[3] = life; f[4] = vel[0]; f[5] = vel[1]; f[6] = vel[2]; f[7] = maxLife;
    f[11] = size; f[12] = 1; f[13] = 1; f[14] = 1; f[15] = 1; u[18] = active; u[19] = 123;
    return b;
  };
  // 位置 = p + v*dt、速度 = v + g*dt
  sys.uploadParticles(pack({ pos: [0, 0, 0], vel: [2, 0, 0] }));
  sys.update(0.5);
  let f = new Float32Array((await sys.readParticles({ offset: 0, size: 80 })).buffer, 0, 20);
  H.assert(Math.abs(f[0] - 1) < 1e-5, 'position x=' + f[0]);
  H.assert(Math.abs(f[5] + 1) < 1e-5, 'velocity y=' + f[5]);
  H.assert(Math.abs(f[1] + 0.5) < 1e-5, 'position y=' + f[1]); // v を先に更新するため p = v_new*dt
  // 寿命切れ（Control の active も 1 にしておき、atomicSub で 0 になることを見る）
  sys.uploadParticles(pack({ life: 0.1, maxLife: 0.1 }));
  sys.buffer.control.write(new Uint32Array([1, 1, 0, 0]));
  sys.update(0.2);
  const u = new Uint32Array((await sys.readParticles({ offset: 0, size: 80 })).buffer, 0, 20);
  H.assert(u[18] === 0, '寿命切れで active=0');
  H.assert((await sys.readStats()).active === 0, 'active count');
  sys.dispose(); e.dispose();
  return { posX: +f[0].toFixed(4), posY: +f[1].toFixed(4), velY: +f[5].toFixed(4) };
}), { timeout: 60000 });

await T('Particle: リサイクル（容量上限・emitted 増加・active <= capacity）', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const sys = await e.particles.create({ maxParticles: 32, emitter: { emissionRate: 100000, lifetime: [0.05, 0.1], speed: [0, 0] }, simulation: { gravity: [0, 0, 0] } });
  sys.play();
  for (let i = 0; i < 20; i++) sys.update(0.01);
  const a = await sys.readStats();
  H.assert(a.active === 32, 'active: ' + a.active);
  H.assert(a.emitted >= 32, 'emitted: ' + a.emitted);
  for (let i = 0; i < 200; i++) sys.update(0.01);
  const b = await sys.readStats();
  H.assert(b.active <= 32 && b.active > 0, 'active after recycle: ' + b.active);
  H.assert(b.emitted > a.emitted, 'emitted が増えない: ' + a.emitted + ' -> ' + b.emitted);
  sys.dispose(); e.dispose();
  return { active: a.active, emitted: a.emitted, recycledEmitted: b.emitted };
}), { timeout: 60000 });

await T('Particle: 同じ Seed・同じ入力で決定的', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const cfg = { maxParticles: 64, emitter: { shape: 'box', emissionRate: 5000, seed: 777, speed: [0.5, 2], lifetime: [0.5, 1.5] }, simulation: { gravity: [0, -1, 0] } };
  const a = await e.particles.create(cfg), b = await e.particles.create(cfg);
  a.play(); b.play();
  for (let i = 0; i < 20; i++) { a.update(0.01); b.update(0.01); }
  const da = await a.readParticles(), db = await b.readParticles();
  let diff = 0, active = 0;
  const fa = new Float32Array(da.buffer, da.byteOffset, da.byteLength / 4), fb = new Float32Array(db.buffer, db.byteOffset, db.byteLength / 4);
  const ua = new Uint32Array(da.buffer, da.byteOffset, da.byteLength / 4);
  for (let i = 0; i < 64; i++) if (ua[i * 20 + 18] === 1) { active++; for (let k = 0; k < 20; k++) if (fa[i * 20 + k] !== fb[i * 20 + k]) diff++; }
  H.assert(active > 0, 'active 0');
  H.assert(diff === 0, '同一条件で差分: ' + diff);
  a.dispose(); b.dispose(); e.dispose();
  return { active, comparedFloats: active * 20, diff };
}), { timeout: 60000 });

await T('Particle: GPU 描画（CPU readback なしで画面に出る）', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu', background: 0x000000 });
  await e.initializeAsync();
  e.camera.setPosition(0, 0, 5); e.camera.lookAt(0, 0, 0);
  const sys = await e.particles.create({ maxParticles: 512, emitter: { shape: 'point', emissionRate: 4000, speed: [0, 0.2], lifetime: [5, 5], size: [0.25, 0.35], color: [1, 0.6, 0.2, 1] }, simulation: { gravity: [0, 0, 0] } });
  sys.play();
  for (let i = 0; i < 4; i++) sys.update(1 / 60);
  const px = await e.captureAsync();
  const n = H.nonBg(px);
  H.assert(n > 100, '描画ピクセルが少ない: ' + n);
  const s = e.renderer.stats;
  H.assert(s.particleSystems === 1 && s.particleInstances === 512, 'render stats: ' + JSON.stringify({ systems: s.particleSystems, instances: s.particleInstances }));
  H.assert(s.drawCalls >= 1, 'drawCalls');
  const st = await sys.readStats();
  H.assert(st.active > 0, 'active 0');
  sys.dispose(); e.dispose();
  return { nonBgPixels: n, active: st.active, drawCalls: s.drawCalls };
}), { timeout: 60000 });

await T('Particle: 6 プリセットがすべて生成・更新・描画できる', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(320, 240), controls: false, backend: 'webgpu', background: 0x000000 });
  await e.initializeAsync(); e.stop();
  e.camera.setPosition(0, 2, 8); e.camera.lookAt(0, 0, 0);
  const out = {};
  for (const name of ME.PARTICLE_PRESET_NAMES) {
    const sys = await e.particles.create({ maxParticles: 256, preset: name });
    sys.play();
    for (let i = 0; i < 6; i++) sys.update(1 / 60);
    const st = await sys.readStats();
    out[name] = st.active;
    H.assert(st.active > 0, name + ' の active が 0');
    sys.dispose();
  }
  H.assert(e.renderer.particleSystemCount === 0, '残存');
  e.dispose(); return out;
}), { timeout: 60000 });

await T('Particle: WebGL2 では E_BACKEND_UNSUPPORTED', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(160, 120), controls: false, backend: 'webgl2' });
  H.assert(e.isComputeSupported === false, 'isComputeSupported');
  H.assert(e.particles.supported === false, 'particles.supported');
  let code = null;
  try { await e.particles.create({ maxParticles: 8 }); } catch (x) { code = x.code; }
  H.assert(code === 'E_BACKEND_UNSUPPORTED', 'code: ' + code);
  e.dispose(); return { code };
}), { timeout: 60000 });

await T('Particle: リソース破棄・Registry クリーンアップ', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(160, 120), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const a = await e.particles.create({ maxParticles: 32 }), b = await e.particles.create({ maxParticles: 64 });
  H.assert(e.renderer.statistics.resources === 4, 'resources: ' + e.renderer.statistics.resources);
  H.assert(a.dispose() === true && a.dispose() === false, 'dispose 冪等');
  H.assert(e.renderer.particleSystemCount === 1, 'unregister');
  e.particles.dispose();
  H.assert(e.renderer.particleSystemCount === 0 && e.renderer.statistics.resources === 0, '残存: ' + e.renderer.statistics.resources);
  H.assert(b.disposed === true, 'manager dispose');
  e.dispose(); return { resources: 0 };
}), { timeout: 60000 });

await T('Particle: Device Lost で update / readback が E_DEVICE_LOST', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(160, 120), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); e.stop();
  const sys = await e.particles.create({ maxParticles: 16 });
  sys.play();
  e.renderer.device.destroy();
  await new Promise(res => e.renderer.device.lost.then(res));
  await H.sleep(20);
  let a = null, b = null;
  try { sys.update(0.016); } catch (x) { a = x.code; }
  try { await sys.readParticles(); } catch (x) { b = x.code; }
  H.assert(a === 'E_DEVICE_LOST' && b === 'E_DEVICE_LOST', `update=${a} read=${b}`);
  e.dispose(); return { update: a, read: b };
}), { timeout: 60000 });

{ // GPU Particle Lab デモのスモーク（UI 操作 → 実際の GPU 状態）
  const t0 = Date.now(); let r;
  try {
    if (page) await page.close();
    page = await browser.newPage({ viewport: { width: 1100, height: 700 } }); pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message)); page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
    await page.goto(base + '/examples/gpu-particle-demo.html');
    await page.waitForFunction(() => window.__gpuParticleDemo && window.__gpuParticleDemo.system, null, { timeout: 30000 });
    const st = await page.evaluate(async () => {
      const demo = window.__gpuParticleDemo;
      await demo.applyPreset('sparks');
      const active = await demo.frames(12);
      const sys = demo.system;
      return { active, preset: demo.preset, capacity: sys.capacity, bufferKB: +(sys.bufferBytes / 1024).toFixed(1), dispatches: sys.simulation.stats.dispatches, backend: demo.engine.backendName };
    });
    if (pageErrors.length) throw new Error(pageErrors.join(' | '));
    if (!(st.active > 0)) throw new Error('デモの active が 0: ' + JSON.stringify(st));
    r = { name: 'デモ gpu-particle-demo.html（UI 操作 → GPU 計算 → 描画）', ok: true, ms: Date.now() - t0, detail: JSON.stringify(st) };
  } catch (e) { r = { name: 'デモ gpu-particle-demo.html', ok: false, ms: Date.now() - t0, detail: String(e.message || e).split('\n')[0] }; }
  results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name} (${r.ms}ms) ${r.detail}`);
}

const pass = results.filter(r => r.ok).length, fail = results.length - pass;
const outIdx = process.argv.indexOf('--out');
const outRel = outIdx >= 0 ? process.argv[outIdx + 1] : only ? 'tests/browser/report-particles-partial.json' : 'tests/browser/report-particles.json';
writeFileSync(path.join(ROOT, outRel), JSON.stringify({
  when: new Date().toISOString(), suite: 'P3-B GPU Particle real-browser E2E', adapterMode,
  note: adapterMode === 'metal' ? 'Chromium + Metal（Apple Silicon 実 GPU）。機能確認であり性能測定ではない。' : 'Chromium + SwiftShader（ソフトウェア実装）。実 GPU の結果ではない。',
  pass, fail, results
}, null, 2));
console.log(`\nadapter=${adapterMode}  結果: ${pass} PASS / ${fail} FAIL （tests/browser/report-particles.json に保存）`);
await browser.close(); server.close(); process.exit(fail ? 1 : 0);
