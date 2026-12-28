// P3 描画品質 E2E: PBR / 法線マップ / HDR / Tone Mapping / Bloom / IBL の実描画確認とスクリーンショット。
// 使い方: node tests/browser/run-rendering.mjs [--only 名前]
// 注意: WebGL2 は SwiftShader（ソフトウェア GL）。実 GPU の結果ではない。
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { startServer } from '../../tools/serve.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHOTS = path.join(ROOT, 'screenshots'); mkdirSync(SHOTS, { recursive: true });
const req = createRequire(import.meta.url);
const { chromium } = req('playwright');
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
const server = await startServer(0, ROOT); const port = server.address().port, base = `http://localhost:${port}`;
const browser = await chromium.launch({ headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const results = []; let page, pageErrors = [];
async function fresh() {
  if (page) await page.close();
  page = await browser.newPage({ viewport: { width: 800, height: 600 } }); pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message)); page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
  await page.goto(base + '/tests/browser/harness.html'); await page.waitForFunction(() => window.H && window.H.ME);
}
async function T(name, fn, { timeout = 120000, shot = null } = {}) {
  if (only && !name.includes(only)) return;
  const t0 = Date.now(); let r;
  try {
    await fresh();
    const detail = await Promise.race([fn(page), new Promise((_, rej) => setTimeout(() => rej(new Error('タイムアウト ' + timeout + 'ms')), timeout))]);
    if (pageErrors.length) throw new Error('ページエラー: ' + pageErrors.join(' | '));
    if (shot) await page.locator('canvas').first().screenshot({ path: path.join(SHOTS, shot) });
    r = { name, ok: true, ms: Date.now() - t0, detail: detail === undefined ? '' : JSON.stringify(detail), shot: shot || null };
  } catch (e) { r = { name, ok: false, ms: Date.now() - t0, detail: String(e.message || e).split('\n')[0], shot: null }; }
  results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name} (${r.ms}ms) ${r.detail}`);
}
const ev = (p, fn) => p.evaluate(fn);

await T('P3: PBR と Blinn-Phong が同一シーンで描き分けられる（材質比較）', p => ev(p, async () => {
  const { ME } = H, c = H.mk(480, 320), e = ME.create({ canvas: c, controls: false, background: 0x101018 });
  e.addDefaultLights?.(); e.addPlane({ width: 12, depth: 12, color: 0x333333 });
  const g = ME.Geometry.sphere(1, 32, 20);
  const m1 = new ME.Mesh(g, new ME.Material({ color: 0xff7755, pbr: true, metallic: 0.85, roughness: 0.25 })); m1.setPosition(-1.6, 1, 0); e.add(m1);
  const m2 = new ME.Mesh(g, new ME.Material({ color: 0xff7755, shininess: 24 })); m2.setPosition(1.6, 1, 0); e.add(m2);
  e.camera.setPosition(0, 3.2, 7); e.camera.lookAt(0, 0.8, 0); e.start(); await H.sleep(400);
  const px = e.capture(), err = e.gl.getError(), n = H.nonBg(px);
  H.assert(err === 0, 'GLエラー ' + err); H.assert(n > 2000, '描画が少ない ' + n);
  e.stop(); e.dispose();
  return { nonBg: n, glError: err, note: '左=PBR(metallic 0.85 / roughness 0.25), 右=Blinn-Phong' };
}), { shot: '01-pbr-vs-blinn-phong.png' });

await T('P3: 法線マップ（TANGENT 属性あり/なし両方）が描画を変える', p => ev(p, async () => {
  const { ME } = H, c = H.mk(480, 320), e = ME.create({ canvas: c, controls: false, background: 0x101018 });
  e.addDefaultLights?.();
  const size = 64, data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const nx = Math.sin(x / size * Math.PI * 6) * 0.8, ny = Math.cos(y / size * Math.PI * 6) * 0.8, l = Math.hypot(nx, ny, 1), i = (y * size + x) * 4;
    data[i] = (nx / l * 0.5 + 0.5) * 255; data[i + 1] = (ny / l * 0.5 + 0.5) * 255; data[i + 2] = (1 / l * 0.5 + 0.5) * 255; data[i + 3] = 255;
  }
  const ntex = new ME.Texture({ data, width: size, height: size }, { minFilter: 'linear', magFilter: 'linear' });
  const g = ME.Geometry.plane(3, 3, 4, 4); g.computeTangents();
  const g2 = ME.Geometry.plane(3, 3, 4, 4); // TANGENT なし → 微分フォールバック
  const m = new ME.Mesh(g, new ME.Material({ color: 0xcccccc })); m.setPosition(0, 1, 0); e.add(m);
  e.camera.setPosition(0, 8, 0.01); e.camera.lookAt(0, 1, 0); e.start(); await H.sleep(300);
  const A = e.capture().slice();
  m.material = new ME.Material({ color: 0xcccccc, normalMap: ntex, normalScale: 1.5 }); await H.sleep(150);
  const B = e.capture().slice();
  const m2 = new ME.Mesh(g2, m.material); m2.setPosition(0, 1, 0); m.removeFromParent ? m.removeFromParent() : e.remove(m); e.add(m2); await H.sleep(150);
  const C = e.capture().slice();
  const dAB = H.diff(A, B), dAC = H.diff(A, C);
  H.assert(e.gl.getError() === 0, 'GLエラー');
  H.assert(dAB > 500, 'TANGENT 法線マップで画像が変わらない: ' + dAB);
  H.assert(dAC > 500, '微分フォールバック法線マップで画像が変わらない: ' + dAC);
  // スクリーンショット用に 3 バリエーションを並べる
  e.remove(m2);
  const a = new ME.Mesh(g, new ME.Material({ color: 0xcccccc, normalMap: ntex, normalScale: 1.5 })); a.setPosition(-3.2, 1, 0); e.add(a);
  const b = new ME.Mesh(g2, new ME.Material({ color: 0xcccccc, normalMap: ntex, normalScale: 1.5 })); b.setPosition(3.2, 1, 0); e.add(b);
  const d = new ME.Mesh(ME.Geometry.plane(3, 3, 4, 4), new ME.Material({ color: 0xcccccc })); d.setPosition(0, 1, 0); e.add(d);
  await H.sleep(200);
  const comp = e.capture(); const n = H.nonBg(comp);
  const W = c.width; const third = k => { let cnt = 0; for (let y = 0; y < c.height; y++) for (let x = Math.floor(W * k / 3); x < Math.floor(W * (k + 1) / 3); x++) { const i = (y * W + x) * 4; if (comp[i] + comp[i + 1] + comp[i + 2] > 30) cnt++; } return cnt; };
  const thirds = [third(0), third(1), third(2)];
  H.assert(thirds.every(v => v > 1000), '3 つの平面が画面内で読める: ' + thirds);
  e.stop(); e.dispose();
  return { diffTangent: dAB, diffDerivative: dAC, nonBg: n, thirds, note: '左=TANGENT 属性, 右=微分フォールバック, 中央=法線マップなし' };
}), { shot: '02-normal-map.png' });

await T('P3: HDR + トーンマッピング + ブルームが実描画に適用される', p => ev(p, async () => {
  const { ME } = H, c = H.mk(480, 320), e = ME.create({ canvas: c, controls: false, background: 0x05060a, hdr: true });
  e.addDefaultLights?.();
  e.addPlane({ width: 14, depth: 14, color: 0x222226 });
  const mk = (geo, mat, x, y, z) => { const m = new ME.Mesh(geo, mat); m.setPosition(x, y, z); e.add(m); return m; };
  const g = ME.Geometry.sphere(0.9, 32, 20);
  mk(g, new ME.Material({ color: 0xffcc66, unlit: true, emissive: [3.5, 1.8, 0.4] }), -1.8, 1.2, 0);
  mk(g, new ME.Material({ color: 0x66ccff, unlit: true, emissive: [0.4, 1.6, 3.5] }), 1.8, 1.2, 0);
  mk(g, new ME.Material({ color: 0xffffff, pbr: true, metallic: 0.9, roughness: 0.2 }), 0, 1.2, -2.2);
  e.camera.setPosition(0, 2.6, 7); e.camera.lookAt(0, 1, 0); e.start(); await H.sleep(350);
  const A = e.capture().slice();
  e.postProcessing.setEffect('toneMapping', { enabled: true, mode: 'aces', exposure: 1.2 });
  e.postProcessing.setEffect('bloom', { enabled: true, threshold: 0.7, intensity: 0.9, iterations: 3 });
  await H.sleep(250);
  const B = e.capture().slice(), err = e.gl.getError(), d = H.diff(A, B);
  const hdr = e.renderer.stats.hdr, supported = e.renderer.hdrSupported;
  H.assert(err === 0, 'GLエラー ' + err);
  H.assert(supported, 'HDR 非対応環境（理由: ' + e.renderer.hdrFallbackReason + '）');
  H.assert(hdr === 'on', 'HDR が有効でない: ' + hdr);
  H.assert(d > 500, 'トーンマップ+ブルームで画像が変わらない: ' + d);
  e.stop(); e.dispose();
  return { hdr, hdrSupported: supported, diff: d, glError: err, note: 'HDR(RGBA16F) + ACES tone mapping + bloom' };
}), { shot: '03-hdr-tonemap-bloom.png' });

await T('P3: IBL（環境マップ）が PBR 描画に反映される', p => ev(p, async () => {
  const { ME } = H, c = H.mk(480, 320), e = ME.create({ canvas: c, controls: false, background: 0x05060a });
  // 空→地平線→地面の合成 HDR 環境（照明なしで IBL だけを見る）
  const w = 64, h = 32, data = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = 1 - (y + 0.5) / h, o = (y * w + x) * 3;
    const sky = Math.max(0, v), horizon = Math.exp(-Math.pow((v - 0.05) * 8, 2));
    data[o] = 0.4 * sky + 3.0 * horizon; data[o + 1] = 0.6 * sky + 1.5 * horizon; data[o + 2] = 1.2 * sky + 0.4 * horizon;
    if (v < 0.02) { data[o] = 0.15; data[o + 1] = 0.13; data[o + 2] = 0.1; }
  }
  const env = new ME.EnvironmentMap({ width: w, height: h, data });
  const g = ME.Geometry.sphere(1, 32, 20);
  const add = (mat, x) => { const m = new ME.Mesh(g, mat); m.setPosition(x, 1, 0); e.add(m); return m; };
  add(new ME.Material({ color: 0xffffff, pbr: true, metallic: 0.1, roughness: 0.35 }), -2.2);
  add(new ME.Material({ color: 0xffffff, pbr: true, metallic: 0.9, roughness: 0.15 }), 0);
  add(new ME.Material({ color: 0xffffff, pbr: true, metallic: 0.0, roughness: 0.9 }), 2.2);
  e.camera.setPosition(0, 2.4, 7); e.camera.lookAt(0, 1, 0); e.start(); await H.sleep(300);
  const A = e.capture().slice();
  e.setEnvironment(env); await H.sleep(250);
  const B = e.capture().slice(), err = e.gl.getError(), d = H.diff(A, B);
  H.assert(err === 0, 'GLエラー ' + err);
  H.assert(d > 500, 'IBL で画像が変わらない: ' + d);
  H.assert(H.nonBg(B) > 1000, '描画が少ない: ' + H.nonBg(B));
  e.stop(); e.dispose();
  return { diff: d, nonBg: H.nonBg(B), mipCount: env.mipCount, glError: err };
}), { shot: '04-ibl.png' });

const pass = results.filter(r => r.ok).length, fail = results.length - pass;
const outIdx = process.argv.indexOf('--out');
const outRel = outIdx >= 0 ? process.argv[outIdx + 1] : only ? 'tests/browser/report-rendering-partial.json' : 'tests/browser/report-rendering.json';
writeFileSync(path.join(ROOT, outRel), JSON.stringify({
  when: new Date().toISOString(), suite: 'P3 Rendering Quality', adapterMode: 'swiftshader',
  note: 'Chromium + SwiftShader（WebGL2 ソフトウェア描画）。実 GPU の結果ではない。',
  env: { platform: process.platform, arch: process.arch, node: process.version },
  pass, fail, partial: !!only, results
}, null, 2));
console.log(`\n結果: ${pass} PASS / ${fail} FAIL`);
await browser.close(); server.close(); process.exit(fail ? 1 : 0);
