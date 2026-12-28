// GPU Particle ベンチマークのランナー（Chromium + WebGPU）。
// 使い方: MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-particle-bench.mjs
// 出力: bench/results/gpu-particle-metal.json（adapterMode を記録。SwiftShader なら実 GPU ではない）
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { startServer } from '../../tools/serve.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const req = createRequire(import.meta.url);
const { chromium } = req('playwright');
const server = await startServer(0, ROOT), port = server.address().port;
const adapterMode = process.env.MASSIVE_WEBGPU_ADAPTER || 'metal';
const launchArgs = adapterMode === 'metal'
  ? ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist']
  : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'];
const browser = await chromium.launch({ headless: true, args: launchArgs });
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
const errors = [];
page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
await page.goto(`http://localhost:${port}/bench/particles.html`);
await page.waitForFunction(() => window.__particleBench && window.__particleBench.engine, null, { timeout: 30000 });
const report = await page.evaluate(() => window.__particleBench.run());
if (errors.length) throw new Error('ページエラー: ' + errors.join(' | '));
report.adapterMode = adapterMode;
report.note += adapterMode === 'metal' ? ' adapter=metal（Apple Silicon 実 GPU）' : ' adapter=swiftshader（ソフトウェア実装。実 GPU の性能ではない）';
const out = path.join(ROOT, 'bench/results/gpu-particle-' + adapterMode + '.json');
writeFileSync(out, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ adapter: report.adapter, adapterMode, results: report.results }, null, 2));
console.log('\n保存: ' + path.relative(ROOT, out));
await browser.close(); server.close();
