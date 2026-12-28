// GPU Compute Core の実ブラウザ E2E テスト（P3-A）。
// Chromium + --enable-unsafe-webgpu。MASSIVE_WEBGPU_ADAPTER=metal なら Apple Silicon の実 GPU（Metal）、
// swiftshader ならソフトウェア実装。レポートには必ずどちらで実行したかを記録する。
// 使い方: MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-compute.mjs [--only 名前]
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

await T('Compute: Adapter 情報・compute 対応・workgroup 上限', p => ev(p, async () => {
  const { ME } = H, c = H.mk(160, 120);
  const e = new ME.Engine({ canvas: c, controls: false, backend: 'webgpu' });
  await e.initializeAsync();
  const r = e.renderer, caps = r.capabilities, info = caps.adapterInfo || {};
  H.assert(e.isComputeSupported === true, 'isComputeSupported が false');
  H.assert(r.computeSupported === true, 'computeSupported が false');
  H.assert(caps.features.enhanced.computeShaders === true, 'computeShaders 能力が無い');
  H.assert(caps.limits.maxComputeWorkgroupSizeX >= 64, 'workgroup X 上限: ' + caps.limits.maxComputeWorkgroupSizeX);
  H.assert(caps.limits.maxComputeInvocationsPerWorkgroup >= 64, 'invocations 上限');
  H.assert(caps.limits.maxStorageBufferBindingSize > 0, 'storage binding 上限');
  const out = { adapter: [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join('/'), maxWorkgroup: [caps.limits.maxComputeWorkgroupSizeX, caps.limits.maxComputeWorkgroupSizeY, caps.limits.maxComputeWorkgroupSizeZ], maxInvocations: caps.limits.maxComputeInvocationsPerWorkgroup, maxStorageBinding: caps.limits.maxStorageBufferBindingSize };
  e.dispose(); return out;
}), { timeout: 60000 });

await T('Compute: u32 StorageBuffer を GPU で計算し Readback が一致する', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(160, 120), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); const r = e.renderer;
  const input = new Uint32Array(64); for (let i = 0; i < 64; i++) input[i] = i;
  const sb = r.createStorageBuffer({ data: input, label: 'squares' });
  const code = `@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i < arrayLength(&data)) { data[i] = data[i] * data[i] + 7u; }
}`;
  const pipe = await r.createComputePipeline({ code, label: 'squares' });
  H.assert(pipe.workgroupSize.join('x') === '64x1x1', 'workgroupSize: ' + pipe.workgroupSize);
  const bg = pipe.createBindGroup([{ binding: 0, resource: sb }]);
  const d = pipe.dispatchFor(64, { bindGroups: [bg] });
  H.assert(d.workgroups[0] === 1 && d.invocations === 64, 'dispatch: ' + JSON.stringify(d));
  const out = await sb.readAs(Uint32Array);
  for (let i = 0; i < 64; i++) H.assert(out[i] === i * i + 7, `out[${i}]=${out[i]} 期待 ${i * i + 7}`);
  H.assert(out[3] !== input[3], '入力と出力が同じ（計算されていない）');
  H.assert(r.stats.computeDispatches === 1 && r.stats.computeInvocations === 64, 'compute stats: ' + JSON.stringify({ d: r.stats.computeDispatches, i: r.stats.computeInvocations }));
  bg.dispose(); pipe.dispose(); sb.dispose();
  H.assert(r.statistics.resources === 0, 'Registry に残存: ' + r.statistics.resources);
  e.dispose(); return { first4: Array.from(out.slice(0, 4)) };
}), { timeout: 60000 });

await T('Compute: 2 パス dispatch（f32）と途中/最終 Readback', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(160, 120), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); const r = e.renderer;
  const n = 256, input = new Float32Array(n); for (let i = 0; i < n; i++) input[i] = i * 0.125 - 4;
  const sb = r.createStorageBuffer({ data: input });
  const mk = async (body, label) => r.createComputePipeline({
    label,
    code: `@group(0) @binding(0) var<storage, read_write> v: array<f32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) { let i = gid.x; if (i >= arrayLength(&v)) { return; } ${body} }`
  });
  const p1 = await mk('v[i] = v[i] * 2.0 + 1.0;', 'pass1');
  const p2 = await mk('v[i] = v[i] * 0.5 + f32(i);', 'pass2');
  const bg1 = p1.createBindGroup([{ binding: 0, resource: sb }]);
  const bg2 = p2.createBindGroup([{ binding: 0, resource: sb }]);
  p1.dispatchFor(n, { bindGroups: [bg1] });
  const mid = await sb.readAs(Float32Array);
  for (let i = 0; i < n; i++) H.assert(Math.abs(mid[i] - (input[i] * 2 + 1)) < 1e-5, `pass1[${i}]=${mid[i]}`);
  p2.dispatchFor(n, { bindGroups: [bg2] });
  const out = await sb.readAs(Float32Array);
  for (let i = 0; i < n; i++) H.assert(Math.abs(out[i] - (mid[i] * 0.5 + i)) < 1e-5, `pass2[${i}]=${out[i]}`);
  H.assert(r.stats.computeDispatches === 2, 'dispatches: ' + r.stats.computeDispatches);
  H.assert(r.stats.computeInvocations === 2 * n, 'invocations: ' + r.stats.computeInvocations);
  bg1.dispose(); bg2.dispose(); p1.dispose(); p2.dispose(); sb.dispose(); e.dispose();
  return { mid0: mid[0], out0: out[0], out255: out[255] };
}), { timeout: 60000 });

await T('Compute: Buffer Resize / Copy / Readback', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(160, 120), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); const r = e.renderer;
  const sb = r.createStorageBuffer({ data: new Uint32Array([1, 2, 3, 4]) });
  const oldHandle = sb.handle;
  sb.resize(32);
  H.assert(sb.size === 32 && sb.handle !== oldHandle, 'resize されていない');
  let out = await sb.readAs(Uint32Array);
  H.assert(out.length === 8 && out[0] === 1 && out[3] === 4 && out[4] === 0, 'resize 内容: ' + Array.from(out));
  sb.write(new Uint32Array([5, 6, 7, 8]), { offset: 16 });
  const dst = r.createStorageBuffer({ size: 32 });
  sb.copyTo(dst);
  out = await dst.readAs(Uint32Array);
  H.assert(Array.from(out).join(',') === '1,2,3,4,5,6,7,8', 'copy: ' + Array.from(out));
  sb.resize(8);
  out = await sb.readAs(Uint32Array);
  H.assert(out.length === 2 && out[0] === 1 && out[1] === 2, 'shrink: ' + Array.from(out));
  sb.dispose(); dst.dispose(); e.dispose();
  return { afterCopy: [1, 2, 3, 4, 5, 6, 7, 8] };
}), { timeout: 60000 });

await T('Compute: 不正 WGSL / 不正 entryPoint はエラーになる', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(160, 120), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); const r = e.renderer;
  const bad = await r.createComputePipeline({ code: '@compute fn main() { let x: u32 = 1; }', label: 'bad' }).then(() => null, x => x);
  H.assert(bad, 'エラーにならなかった');
  H.assert(bad.code === 'E_WGSL' || bad.code === 'E_COMPUTE_PIPELINE', 'code: ' + bad.code);
  const good = `@group(0) @binding(0) var<storage, read_write> v: array<f32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3<u32>) { if (g.x < arrayLength(&v)) { v[g.x] = 1.0; } }`;
  const noEntry = await r.createComputePipeline({ code: good, entryPoint: 'nope' }).then(() => null, x => x);
  H.assert(noEntry && noEntry.code === 'E_COMPUTE_PIPELINE', 'entryPoint: ' + (noEntry && noEntry.code));
  e.dispose(); return { bad: bad.code, noEntry: noEntry.code };
}), { timeout: 60000, ignorePageErrors: /WebGPU error: .*(parsing WGSL|validating)/ });

await T('Compute: BindGroup / Dispatch の入力検証', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(160, 120), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); const r = e.renderer;
  const code = `@group(0) @binding(0) var<storage, read_write> v: array<u32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3<u32>) { if (g.x < arrayLength(&v)) { v[g.x] = v[g.x] + 1u; } }`;
  const p1 = await r.createComputePipeline({ code }), p2 = await r.createComputePipeline({ code: code + '\n// second pipeline' });
  const sb = r.createStorageBuffer({ size: 1024 });
  const align = r.device.limits.minStorageBufferOffsetAlignment || 256;
  const cases = {};
  try { p1.createBindGroup([{ binding: 0, resource: sb }, { binding: 0, resource: sb }]); } catch (x) { cases.duplicate = x.code; }
  try { p1.createBindGroup([{ binding: 0, resource: sb, offset: align / 2 }]); } catch (x) { cases.alignment = x.code; }
  try { p1.createBindGroup([{ binding: 0, resource: sb, offset: 0, size: sb.size + 4 }]); } catch (x) { cases.range = x.code; }
  try { p1.createBindGroup([{ binding: 0, resource: sb }], { group: 9 }); } catch (x) { cases.group = x.code; }
  H.assert(cases.duplicate === 'E_COMPUTE_BIND_GROUP' && cases.alignment === 'E_COMPUTE_BIND_GROUP' && cases.range === 'E_BUFFER_LIMIT' && cases.group === 'E_COMPUTE_BIND_GROUP', JSON.stringify(cases));
  const bg = p1.createBindGroup([{ binding: 0, resource: sb }]);
  try { p1.dispatch({ workgroups: [0, 1, 1], bindGroups: [bg] }); } catch (x) { cases.zero = x.name; }
  try { p2.dispatch({ bindGroups: [bg] }); } catch (x) { cases.foreignBg = x.code; }
  H.assert(cases.zero === 'RangeError' && cases.foreignBg === 'E_COMPUTE_DISPATCH', JSON.stringify(cases));
  p1.dispatch({ workgroups: [1, 1, 1], bindGroups: [bg] });
  const out = await sb.readAs(Uint32Array);
  H.assert(out[0] === 1 && out[10] === 1, 'dispatch 結果: ' + out[0] + ',' + out[10]);
  bg.dispose(); p1.dispose(); p2.dispose(); sb.dispose(); e.dispose(); return cases;
}), { timeout: 60000 });

await T('Compute: WebGL2 では E_BACKEND_UNSUPPORTED（偽装しない）', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(160, 120), controls: false, backend: 'webgl2' });
  H.assert(e.isComputeSupported === false, 'isComputeSupported');
  const codes = {};
  for (const [name, fn] of [
    ['pipeline', () => e.renderer.createComputePipeline({ code: '@compute @workgroup_size(1) fn main() {}' })],
    ['storage', () => e.renderer.createStorageBuffer({ size: 16 })],
    ['dispatch', () => e.renderer.dispatchCompute({}, {})]
  ]) { try { await fn(); } catch (x) { codes[name] = x.code; } }
  H.assert(codes.pipeline === 'E_BACKEND_UNSUPPORTED' && codes.storage === 'E_BACKEND_UNSUPPORTED' && codes.dispatch === 'E_BACKEND_UNSUPPORTED', JSON.stringify(codes));
  H.assert(e.renderer.capabilities.features.enhanced.computeShaders === false, 'WebGL2 の computeShaders が true');
  e.dispose(); return codes;
}), { timeout: 60000 });

await T('Compute: Device Lost で dispatch / readback が E_DEVICE_LOST', p => ev(p, async () => {
  const { ME } = H, e = new ME.Engine({ canvas: H.mk(160, 120), controls: false, backend: 'webgpu' });
  await e.initializeAsync(); const r = e.renderer;
  const sb = r.createStorageBuffer({ data: new Uint32Array([1, 2, 3, 4]) });
  const pipe = await r.createComputePipeline({ code: `@group(0) @binding(0) var<storage, read_write> v: array<u32>;
@compute @workgroup_size(64) fn main() { v[0] = v[0] + 1u; }` });
  const bg = pipe.createBindGroup([{ binding: 0, resource: sb }]);
  r.device.destroy();
  await new Promise(res => r.device.lost.then(res));
  await H.sleep(20);
  H.assert(r.lost === true, 'backend.lost が false');
  H.assert(sb.valid === false, 'storage が無効になっていない');
  let d = null, rd = null;
  try { pipe.dispatch({ bindGroups: [bg] }); } catch (x) { d = x.code; }
  try { await sb.read(); } catch (x) { rd = x.code; }
  H.assert(d === 'E_DEVICE_LOST' && rd === 'E_DEVICE_LOST', `dispatch=${d} read=${rd}`);
  e.dispose(); return { dispatch: d, read: rd };
}), { timeout: 60000 });

{ // デモページのスモーク（実際に GPU で計算し、readback した値を表示しているか）
  const t0 = Date.now(); let r;
  try {
    if (page) await page.close();
    page = await browser.newPage({ viewport: { width: 1000, height: 700 } }); pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message)); page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
    await page.goto(base + '/examples/compute-core-demo.html');
    await page.waitForFunction(() => window.__computeDemo, null, { timeout: 30000 });
    const st = await page.evaluate(async () => {
      const d = window.__computeDemo;
      await d.run();
      const l = d.last;
      return { mismatches: l.mismatches, maxErr: l.maxErr, first: l.values.slice(0, 3), inputFirst: l.input.slice(0, 3), changed: l.values.some((v, i) => v !== l.input[i]), adapter: l.adapter, workgroup: l.workgroupSize, status: document.getElementById('status').textContent };
    });
    if (pageErrors.length) throw new Error(pageErrors.join(' | '));
    if (st.mismatches !== 0 || !st.changed) throw new Error('デモ結果: ' + JSON.stringify(st));
    r = { name: 'デモ compute-core-demo.html（GPU 計算 → Readback → 表示）', ok: true, ms: Date.now() - t0, detail: JSON.stringify(st) };
  } catch (e) { r = { name: 'デモ compute-core-demo.html', ok: false, ms: Date.now() - t0, detail: String(e.message || e).split('\n')[0] }; }
  results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name} (${r.ms}ms) ${r.detail}`);
}

const pass = results.filter(r => r.ok).length, fail = results.length - pass;
const report = {
  when: new Date().toISOString(),
  suite: 'P3-A Compute Core real-browser E2E',
  adapterMode,
  note: adapterMode === 'metal'
    ? 'Chromium + --enable-unsafe-webgpu + Metal (Apple Silicon 実 GPU)。機能確認であり性能測定ではない。'
    : 'Chromium + --enable-unsafe-webgpu + SwiftShader（ソフトウェア実装）。実 GPU の結果ではない。',
  pass, fail, results
};
const outIdx = process.argv.indexOf('--out');
const outRel = outIdx >= 0 ? process.argv[outIdx + 1] : only ? 'tests/browser/report-compute-partial.json' : 'tests/browser/report-compute.json';
writeFileSync(path.join(ROOT, outRel), JSON.stringify(report, null, 2));
console.log(`\nadapter=${adapterMode}  結果: ${pass} PASS / ${fail} FAIL （tests/browser/report-compute.json に保存）`);
await browser.close(); server.close(); process.exit(fail ? 1 : 0);
