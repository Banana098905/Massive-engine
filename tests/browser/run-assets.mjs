// P4 アセット E2E: glTF テクスチャ表示とノードアニメーション再生を実ブラウザで確認し、スクリーンショットを撮る。
// 使い方: node tests/browser/run-assets.mjs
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
const server = await startServer(0, ROOT); const port = server.address().port, base = `http://localhost:${port}`;
const browser = await chromium.launch({ headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
const pageErrors = []; page.on('pageerror', e => pageErrors.push(e.message)); page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
const results = [];
const rec = (name, ok, detail) => { results.push({ name, ok, detail: JSON.stringify(detail) }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(detail)}`); };

await page.goto(base + '/examples/gltf-demo.html');
await page.waitForFunction(() => window.__demo && window.__demo.ready !== undefined, null, { timeout: 30000 });
const ready = await page.evaluate(() => window.__demo.ready);
if (!ready) {
  const err = await page.evaluate(() => window.__demo.error);
  rec('glTF デモの起動', false, { error: err, pageErrors });
} else {
  rec('glTF デモの起動', pageErrors.length === 0, { pageErrors });
  const shot = async name => page.locator('canvas').screenshot({ path: path.join(SHOTS, name) });
  // 1) BoxTextured（テクスチャ付き表示）
  await page.evaluate(() => { window.__demo.pause(); window.__demo.setTime(0); });
  await page.waitForTimeout(300);
  const texInfo = await page.evaluate(() => { const px = window.__demo.engine.capture(); let colors = new Set(); for (let i = 0; i < px.length; i += 4) colors.add(px[i] + ',' + px[i + 1] + ',' + px[i + 2]); return { pixels: px.length / 4, distinctColors: colors.size }; });
  await shot('06-gltf-boxtextured.png');
  rec('BoxTextured が描画される（色の多様性 = テクスチャ）', texInfo.distinctColors > 50 && pageErrors.length === 0, texInfo);
  // 2) BoxAnimated のアニメーション: 2 時点の画像が異なる
  const pose = await page.evaluate(() => { const f = t => { window.__demo.setTime(t); return window.__demo.player.animators.map(a => [a.target.name, Array.from(a.target.position).map(v => +v.toFixed(3)), Array.from(a.target.quaternion).map(v => +v.toFixed(3))]); }; return { a: f(0.15), b: f(0.65) }; });
  const cap = async t => page.evaluate(t => { window.__demo.setTime(t); return Array.from(window.__demo.engine.capture()); }, t);
  const A = await cap(0.15); await page.waitForTimeout(100); await shot('07-gltf-boxanimated-a.png');
  const B = await cap(0.65); await page.waitForTimeout(100); await shot('08-gltf-boxanimated-b.png');
  let diff = 0; for (let i = 0; i < A.length; i += 4) if (Math.abs(A[i] - B[i]) + Math.abs(A[i + 1] - B[i + 1]) + Math.abs(A[i + 2] - B[i + 2]) > 12) diff++;
  rec('BoxAnimated の 2 時点で描画が変わる（アニメーション再生）', diff > 200, { timeA: 0.15, timeB: 0.65, diffPixels: diff, pose });
}
writeFileSync(path.join(ROOT, 'tests/browser/report-assets.json'), JSON.stringify({
  when: new Date().toISOString(), suite: 'P4 glTF assets', adapterMode: 'swiftshader',
  note: 'Chromium + SwiftShader（WebGL2 ソフトウェア描画）。実 GPU の結果ではない。',
  env: { platform: process.platform, arch: process.arch, node: process.version },
  pass: results.filter(r => r.ok).length, fail: results.filter(r => !r.ok).length, results, pageErrors
}, null, 2));
console.log(`\n結果: ${results.filter(r => r.ok).length} PASS / ${results.filter(r => !r.ok).length} FAIL`);
await browser.close(); server.close();
process.exit(results.some(r => !r.ok) ? 1 : 0);
