// P5-G 最終 QA: Unified Physics Lab + WebGL2 フォールバック（Chromium + WebGPU）。
// 使い方: MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-p5-final-qa.mjs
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
async function open(url) {
  if (page) await page.close();
  page = await browser.newPage({ viewport: { width: 1100, height: 700 } }); pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message)); page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
  await page.goto(base + url);
}
async function T(name, fn, { timeout = 180000 } = {}) {
  const t0 = Date.now(); let r;
  try {
    const detail = await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error('タイムアウト ' + timeout + 'ms')), timeout))]);
    if (pageErrors.length) throw new Error('ページエラー: ' + pageErrors.join(' | '));
    r = { name, ok: true, ms: Date.now() - t0, detail: JSON.stringify(detail) };
  } catch (e) { r = { name, ok: false, ms: Date.now() - t0, detail: String(e.message || e).split('\n')[0] }; }
  results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${name} (${r.ms}ms) ${r.detail}`);
}

await T('P5-G: Unified Physics Lab が全システムを 1 つの Simulation で駆動する', async () => {
  await open('/examples/unified-physics-lab.html');
  await page.waitForFunction(() => window.__unifiedLab && window.__unifiedLab.sim, null, { timeout: 30000 });
  return page.evaluate(async () => {
    const A = (c, m) => { if (!c) throw new Error(m); };
    const d = window.__unifiedLab, st = await (async () => { for (let i = 0; i < 3; i++) await new Promise(r => requestAnimationFrame(r)); return d.frames(10); })();
    A(st.activeBodies > 0, 'activeBodies: ' + st.activeBodies);
    A(st.softBodyNodes > 0, 'softBodyNodes: ' + st.softBodyNodes);
    A(st.particleCount > 0, 'particleCount: ' + st.particleCount);
    A(st.fluidParticleCount > 0, 'fluidParticleCount: ' + st.fluidParticleCount);
    A(st.pipelineMs >= 0 && st.tick > 0, 'pipeline/tick: ' + st.pipelineMs + '/' + st.tick);
    d.setEnabled('fluid', false);
    const off = d.sim.stats().backends.systems.fluid.effective;
    d.setEnabled('fluid', true);
    A(off === 'disabled', 'fluid disable: ' + off);
    return { activeBodies: st.activeBodies, softNodes: st.softBodyNodes, particles: st.particleCount, fluid: st.fluidParticleCount, pipelineMs: st.pipelineMs, tick: st.tick, fluidWhenDisabled: off };
  });
});

await T('P5-G: Device Lost で Simulation が停止・E_DEVICE_LOST', async () => {
  await open('/examples/unified-physics-lab.html');
  await page.waitForFunction(() => window.__unifiedLab && window.__unifiedLab.sim, null, { timeout: 30000 });
  return page.evaluate(async () => {
    const A = (c, m) => { if (!c) throw new Error(m); };
    const d = window.__unifiedLab, e = d.engine;
    d.frames(3);
    e.renderer.device.destroy();
    await new Promise(res => e.renderer.device.lost.then(res));
    await new Promise(r => setTimeout(r, 20));
    A(e.renderer.lost === true, 'lost flag');
    let code = null;
    try { d.sim.step(1 / 60); } catch (x) { code = x.code; }
    A(code === 'E_DEVICE_LOST', 'step: ' + code);
    A(e.renderer.render(e.scene, e.camera, {}) === false, '描画が止まらない');
    return { step: code, renderStopped: true };
  });
});

await T('P5-G: WebGL2 は Compute 依存システムを偽装しない', async () => {
  await open('/tests/browser/harness.html');
  await page.waitForFunction(() => window.H && window.H.ME);
  return page.evaluate(() => {
    const { ME } = H;
    const e = new ME.Engine({ canvas: H.mk(240, 180), controls: false, backend: 'webgl2' });
    const sim = e.physicsSimulation, caps = sim.backends.describe();
    H.assert(caps.compute === false, 'compute');
    H.assert(caps.systems.particle.effective === 'unsupported', 'particle: ' + caps.systems.particle.effective);
    H.assert(caps.systems.rigid.effective === 'cpu', 'rigid: ' + caps.systems.rigid.effective);
    H.assert(caps.systems.softBody.effective === 'cpu' && caps.systems.fluid.effective === 'cpu', 'soft/fluid');
    const box = e.addBox({ size: [2, 2, 2], color: 0x66ccff }), px = e.capture();
    H.assert(H.nonBg(px) > 100, '描画が空');
    e.dispose();
    return { backend: 'webgl2', compute: false, particle: 'unsupported', pixels: H.nonBg(px), box: box.type };
  });
});

const pass = results.filter(r => r.ok).length, fail = results.length - pass;
writeFileSync(path.join(ROOT, 'tests/browser/report-p5-final-qa.json'), JSON.stringify({
  when: new Date().toISOString(), suite: 'P5-G GPU Physics Final QA', adapterMode,
  note: adapterMode === 'metal' ? 'Chromium + Metal（Apple Silicon 実 GPU）。' : 'Chromium + SwiftShader。実 GPU の結果ではない。',
  pass, fail, results
}, null, 2));
console.log(`\nadapter=${adapterMode}  結果: ${pass} PASS / ${fail} FAIL （tests/browser/report-p5-final-qa.json に保存）`);
await browser.close(); server.close(); process.exit(fail ? 1 : 0);
