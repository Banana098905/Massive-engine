// 1.5 実ブラウザ(Chromium/Playwright)テスト。使い方: node tests/browser/run15.mjs [--only 名前] [--angle <swiftshader|default>]
// 注意: 既定は SwiftShader(ソフトウェアGL)。これは「実GPUでの結果」ではない。性能値は参考外（機能・正しさの検証のみ）。
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { startServer } from '../../tools/serve.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const req = createRequire(import.meta.url);
let chromium; try { ({ chromium } = req('playwright')); } catch { ({ chromium } = createRequire('/opt/npm-tools/package.json')('playwright')); }
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
const server = await startServer(0, ROOT); const base = `http://localhost:${server.address().port}`;
const browser = await chromium.launch({ headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const results = []; let page, errs = [];
async function fresh(mobile) {
  if (page) await page.close();
  page = mobile ? await (await browser.newContext({ viewport: { width: 390, height: 700 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true })).newPage() : await browser.newPage({ viewport: { width: 800, height: 600 } });
  errs = []; page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  await page.goto(base + '/tests/browser/harness.html'); await page.waitForFunction(() => window.H && window.H.ME);
}
async function T(name, fn, { timeout = 120000, mobile = false } = {}) {
  if (only && !name.includes(only)) return; const t0 = Date.now(); let r;
  try { await fresh(mobile); const d = await Promise.race([fn(page), new Promise((_, j) => setTimeout(() => j(new Error('タイムアウト')), timeout))]);
    if (errs.length) throw new Error('ページエラー: ' + errs.join(' | '));
    r = { name, ok: true, ms: Date.now() - t0, detail: typeof d === 'string' ? d : JSON.stringify(d ?? '') };
  } catch (e) { r = { name, ok: false, ms: Date.now() - t0, detail: String(e.message || e).split('\n')[0] }; }
  results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${name} (${r.ms}ms) ${r.detail}`);
}
const ev = (p, f, a) => p.evaluate(f, a);
// 共通: Game を作る（canvas 付き）
const GAME = `const mkG=(o={})=>{const c=H.mk(320,240);return new H.ME.Game(Object.assign({canvas:c,engineOptions:{background:0x8fc3ee,shadows:false,autoStart:false}},o));};`;

await T('実 Web Worker で地形ストリーミング（Worker 生成・同期と同一結果）', p => ev(p, async () => {
  eval(GAME.replace('const mkG', 'window.mkG = ('));
}).catch(() => 0).then(() => ev(p, async () => {
  const mkG = (o = {}) => new H.ME.Game(Object.assign({ canvas: H.mk(320, 240), engineOptions: { background: 0x8fc3ee, shadows: false, autoStart: false } }, o));
  H.assert(typeof Worker !== 'undefined', 'Worker なし');
  const g1 = mkG(), w1 = g1.createStreamingWorld({ chunkSize: 64, loadRadius: 3, unloadRadius: 5, workers: 3, terrain: { seed: 'br' } });
  const g2 = mkG(), w2 = g2.createStreamingWorld({ chunkSize: 64, loadRadius: 3, unloadRadius: 5, workers: false, terrain: { seed: 'br' } });
  w1.setCenter([0, 0, 0]); w2.setCenter([0, 0, 0]); w2.flush();
  const t0 = performance.now(); while (!w1.isIdle() && performance.now() - t0 < 20000) { w1.update({ force: true }); await H.sleep(5); }
  H.assert(w1.isIdle(), 'Worker 版が完了しない'); const ws = w1.getWorkerStats();
  H.assert(ws && ws.completed > 0 && ws.crashes === 0, 'Worker 統計: ' + JSON.stringify(ws));
  let bad = 0, n = 0; for (const c of w2.loadedChunks) { const d = w1.getChunk(c.cx, c.cz); n++; if (!d || !d.data) { bad++; continue; } const a = c.data.heights, b = d.data.heights; if (a.length !== b.length) { bad++; continue; } for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { bad++; break; } }
  H.assert(n > 20 && bad === 0, `同期/Worker 不一致 ${bad}/${n}`);
  g1.engine.render && g1.engine.render(); H.assert(g1.engine.gl.getError() === 0, 'GLエラー');
  const r = { chunks: n, completed: ws.completed, peakBusy: ws.peakBusy, transferredKB: Math.round(ws.transferredBytes / 1024) }; w1.dispose(); w2.dispose(); g1.dispose(); g2.dispose(); return r;
})));

await T('Worker クラッシュ→自動再起動→生成継続（実ブラウザ）', p => ev(p, async () => {
  const g = new H.ME.Game({ canvas: H.mk(), engineOptions: { shadows: false, autoStart: false } }), w = g.createStreamingWorld({ chunkSize: 64, loadRadius: 3, unloadRadius: 5, workers: 2, terrain: { seed: 'crash' } });
  w.setCenter([0, 0, 0]); w.update({ force: true }); w.pool.debugCrash(0); w.pool.debugCrash(1);
  const t0 = performance.now(); while (!w.isIdle() && performance.now() - t0 < 25000) { w.update({ force: true }); await H.sleep(5); }
  const ws = w.getWorkerStats(); H.assert(w.isIdle(), '復旧後も完了しない ' + JSON.stringify(ws)); H.assert(w.loadedChunks.length >= 25, 'ロード数 ' + w.loadedChunks.length);
  const r = { crashes: ws.crashes, restarts: ws.restarts, loaded: w.loadedChunks.length, disabled: !!ws.disabled }; w.dispose(); g.dispose(); return r;
}));

await T('CSM（3 カスケード）描画・GLエラー無し・フォールバック', p => ev(p, async () => {
  const { ME } = H, e = ME.create({ canvas: H.mk(400, 300), background: 0x9ec8ee, controls: false, shadows: true });
  e.addDefaultLights();
  e.addBox({ size: [200, 1, 200], position: [0, -0.5, 0], color: 0x88aa66, receiveShadow: true }); for (let i = 0; i < 30; i++) e.addBox({ size: [2, 4 + i % 3, 2], position: [-60 + i * 4, 2, -5 - (i % 5) * 10], color: 0xcc8855, castShadow: true, receiveShadow: true });
  e.camera.setPosition(0, 6, 25); e.camera.lookAt(0, 1, -40); e.stop();
  const lt = e._defaultLights[1]; H.assert(lt && lt.shadow, 'ライトなし'); lt.castShadow = true; lt.shadow.cascades = 3; lt.shadow.distance = 120;
  lt.shadow.extent = 40; const off = (lt.castShadow = false, e.capture().slice()); lt.castShadow = true; const a = e.capture().slice(); e.renderOnce(); const s = e.getStats(); const err = e.gl.getError();
  H.assert(err === 0, 'GL エラー ' + err); H.assert(s.shadowCascades === 3 || s.shadowCascades === 1, 'shadowCascades=' + s.shadowCascades);
  lt.shadow.cascades = 1; const b = e.capture().slice(); const d = H.diff(a, b); H.assert(H.nonBg(a) > 3000, '描画が空'); const dOff = H.diff(a, off); H.assert(s.shadowDrawCalls > 0 && dOff > 200, '影が描かれていない shadowDrawCalls=' + s.shadowDrawCalls + ' diffVsNoShadow=' + dOff);
  const r = { cascades: s.shadowCascades, shadowDrawCalls: s.shadowDrawCalls, diffVsSingle: d, diffVsNoShadow: dOff, nonBg: H.nonBg(a) }; e.dispose(); return r;
}));

await T('LOD ジオモーフ／ディザ・クロスフェード シェーダのコンパイルと描画（GLエラー無し）', p => ev(p, async () => {
  const g = new H.ME.Game({ canvas: H.mk(400, 300), engineOptions: { background: 0x8fc3ee, shadows: false, autoStart: false } });
  const w = g.createStreamingWorld({ chunkSize: 64, loadRadius: 5, unloadRadius: 7, workers: 2, terrain: { seed: 'lodb' }, lod: { geomorph: true } });
  w.setCenter([0, 0, 0]); const t0 = performance.now(); while (!w.isIdle() && performance.now() - t0 < 25000) { w.update({ force: true }); await H.sleep(5); }
  g.engine.camera.setPosition(0, 40, 0); g.engine.camera.lookAt(80, 0, 80);
  let counts = {}; for (const c of w.loadedChunks) counts[c.lod] = (counts[c.lod] || 0) + 1;
  g.engine.stop(); const a = g.engine.capture().slice(); H.assert(g.engine.gl.getError() === 0, 'GLエラー'); H.assert(H.nonBg(a) > 20000, '地形が描画されていない ' + H.nonBg(a));
  // カメラを動かして LOD 切替を起こしても GL エラー無し
  for (let i = 0; i < 20; i++) { g.engine.camera.setPosition(i * 10, 40, 0); w.setCenter([i * 10, 0, 0]); w.update({ force: true }); g.engine.capture(); await H.sleep(10); }
  H.assert(g.engine.gl.getError() === 0, '移動後 GLエラー'); const r = { lodCounts: counts, nonBg: H.nonBg(a) }; w.dispose(); g.dispose(); return r;
}));

await T('遠方座標の描画精度: 5,000,000m でカメラ/箱を 5cm ずつ動かす（Floating Origin 無し vs 有り）', p => ev(p, async () => {
  const { ME } = H, FAR = 5000000;
  async function run(useOrigin) {
    const e = ME.create({ canvas: H.mk(240, 160), background: 0x000000, controls: false }); e.addDefaultLights(); e.stop();
    const origin = useOrigin ? new ME.FloatingOrigin({ x: FAR, z: 0, threshold: 1024, snap: 512 }) : null; const ox = origin ? origin.x : 0;
    const box = e.addBox({ size: [0.5, 0.5, 0.5], color: 0xffffff }); let prev = null, changed = 0; const N = 20;
    for (let i = 0; i < N; i++) { const wx = FAR + i * 0.05; box.setPosition(wx - ox, 1, 0);
      e.camera.setPosition(FAR + 0.0 - ox, 1.5, 4); e.camera.lookAt(FAR + 0.5 - ox, 1, 0); const px = e.capture().slice(); if (prev && H.diff(prev, px) > 0) changed++; prev = px; }
    const r = { changed, of: N - 1 }; e.dispose(); return r;
  }
  const without = await run(false), withO = await run(true);
  H.assert(withO.changed >= 16, 'Floating Origin 有りで動きが描画に反映されない ' + JSON.stringify(withO));
  return { without_FloatingOrigin: without, with_FloatingOrigin: withO, note: '「無し」は Float32 の刻み(約0.5m)で動きが量子化される想定。値は参考' };
}));

await T('Floating Origin 再配置: 描画位置の連続性（再配置の前後で画像が一致）', p => ev(p, async () => {
  const { ME } = H, g = new ME.Game({ canvas: H.mk(240, 160), engineOptions: { background: 0x000000, shadows: false, autoStart: false } });
  const o = new ME.FloatingOrigin({ threshold: 100, snap: 100 }); o.attachGame(g); const e = g.engine; e.addDefaultLights(); const box = e.addBox({ size: [2, 2, 2], color: 0xff8040, position: [120, 1, 0] });
  e.camera.setPosition(110, 3, 8); e.camera.lookAt(120, 1, 0); e.stop(); const a = e.capture().slice();
  const wb = o.toWorld(box.position[0], box.position[1], box.position[2]); o.update(e.camera.position[0], 0, e.camera.position[2]);
  const b = e.capture().slice(), wa = o.toWorld(box.position[0], box.position[1], box.position[2]);
  H.assert(o.shifts >= 1, '再配置が起きない'); H.assert(Math.abs(wa[0] - wb[0]) < 1e-9 && Math.abs(wa[2] - wb[2]) < 1e-9, '絶対座標が変化'); const d = H.diff(a, b); H.assert(d === 0, '再配置の前後で画像が変わった: ' + d);
  const r = { shifts: o.shifts, origin: [o.x, o.y, o.z], pixelDiff: d, camX: e.camera.position[0] }; g.dispose(); return r;
}));

await T('長時間ストリーミング: GPU/CPU 資源が一定範囲に収まる（往復移動 × 繰り返し）', p => ev(p, async () => {
  const g = new H.ME.Game({ canvas: H.mk(240, 160), engineOptions: { background: 0x8fc3ee, shadows: false, autoStart: false } });
  const w = g.createStreamingWorld({ chunkSize: 64, loadRadius: 3, unloadRadius: 5, maxLoadedChunks: 60, workers: 2, terrain: { seed: 'long' } }); const gpu = [], loaded = [];
  for (let lap = 0; lap < 6; lap++) { for (let k = 0; k <= 40; k++) { const x = (lap % 2 ? 40 - k : k) * 25; w.setCenter([x, 0, 0]); w.update({ force: true }); g.engine.camera.setPosition(x, 30, 0); g.engine.capture(); await H.sleep(4); }
    const t0 = performance.now(); while (!w.isIdle() && performance.now() - t0 < 10000) { w.update({ force: true }); await H.sleep(5); } const s = g.engine.getStats(); gpu.push(s.geometries); loaded.push(w.loadedChunks.length); }
  const mx = Math.max(...gpu), mn = Math.min(...gpu); H.assert(g.engine.gl.getError() === 0, 'GLエラー'); H.assert(mx - mn <= Math.max(40, mx * 0.5), 'GPU ジオメトリ数が増え続けている ' + gpu.join(','));
  const r = { geometriesPerLap: gpu, loadedPerLap: loaded }; w.dispose(); g.dispose(); return r;
}), { timeout: 180000 });

await T('モバイルエミュレーション（390x700 DPR3・タッチ）で Worker ストリーミング描画 ※エミュレーションであり実機ではない', p => ev(p, async () => {
  const g = new H.ME.Game({ canvas: H.mk(390, 500), engineOptions: { background: 0x8fc3ee, shadows: false, autoStart: false } }); const w = g.createStreamingWorld({ chunkSize: 64, loadRadius: 3, unloadRadius: 5, workers: 2, terrain: { seed: 'mob' } });
  w.setCenter([0, 0, 0]); const t0 = performance.now(); while (!w.isIdle() && performance.now() - t0 < 25000) { w.update({ force: true }); await H.sleep(5); }
  g.engine.camera.setPosition(0, 30, 0); g.engine.camera.lookAt(60, 0, 60); g.engine.stop(); const px = g.engine.capture(); H.assert(H.nonBg(px) > 5000, '描画なし'); H.assert(g.engine.gl.getError() === 0, 'GLエラー');
  const r = { dpr: devicePixelRatio, touch: 'ontouchstart' in window, chunks: w.loadedChunks.length }; w.dispose(); g.dispose(); return r;
}), { mobile: true });

// 新デモページがエラーなく起動して描画する（実行時エラーゼロ・canvas 有効）
for (const url of ['/examples/worker-terrain-demo.html', '/examples/floating-origin-demo.html', '/examples/lod-compare-demo.html', '/examples/large-world-demo.html', '/bench/worker-compare.html']) {
  if (only && !url.includes(only) && !'ページ'.includes(only)) continue; const t0 = Date.now(); let r;
  try { if (page) await page.close(); page = await browser.newPage({ viewport: { width: 900, height: 700 } }); errs = []; page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
    await page.goto(base + url); await page.waitForTimeout(4000); const ok = await page.evaluate(() => { const c = document.querySelector('canvas'); return !!c && c.width > 0 && c.height > 0; });
    if (errs.length) throw new Error(errs.join(' | ')); if (!ok) throw new Error('canvas が不正'); r = { name: 'ページ起動 ' + url, ok: true, ms: Date.now() - t0, detail: '' };
  } catch (e) { r = { name: 'ページ起動 ' + url, ok: false, ms: Date.now() - t0, detail: String(e.message).split('\n')[0] }; }
  results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name} (${r.ms}ms) ${r.detail}`);
}

const pass = results.filter(r => r.ok).length, fail = results.length - pass;
const ua = page ? await page.evaluate(() => navigator.userAgent) : '';
writeFileSync(path.join(ROOT, 'tests/browser/report15.json'), JSON.stringify({ when: new Date().toISOString(), userAgent: ua, renderer: 'SwiftShader(ソフトウェアGL)。実GPUではない', pass, fail, results }, null, 2));
console.log(`\n結果: ${pass} PASS / ${fail} FAIL （tests/browser/report15.json）`); await browser.close(); server.close(); process.exit(fail ? 1 : 0);
