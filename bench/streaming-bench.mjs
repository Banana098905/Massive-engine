// Open World Streaming ベンチ（Node・描画なし）。実行: node --expose-gc bench/streaming-bench.mjs [--out bench/results/streaming-v1.4-node.json]
// 測るもの: チャンク生成/読み込み/解放の時間、update() の CPU 時間（P95/最大）、徒歩・高速移動・長距離移動、メモリ見積りとヒープの推移。
// 描画（GPU）は含まない。ブラウザでの値はデモのデバッグパネル / tests/browser を参照。
import { writeFileSync } from 'node:fs';
import { Game, version } from '../src/index.js';
const out = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : null;
const mk = (o = {}) => { const game = new Game({ document: null, scheduler: { request() { return 1; }, cancel() { }, now: () => 0 } }); return { game, world: game.createStreamingWorld(Object.assign({ chunkSize: 64, loadRadius: 4, unloadRadius: 6, maxLoadedChunks: 128, physicsRadius: 2 }, o)) }; };
const pct = (a, p) => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil(s.length * p) - 1)]; };
const sum = a => ({ n: a.length, mean: a.reduce((x, y) => x + y, 0) / (a.length || 1), p95: pct(a, 0.95), max: Math.max(0, ...a) });
const heap = () => { if (global.gc) global.gc(); return process.memoryUsage().heapUsed / 1048576; };
const res = { version: version, node: process.version, when: new Date().toISOString(), note: '描画なしの CPU 計測。単一スレッド（Worker 生成は未実装）。' };

// 1) コールドスタート: 半径 4 の初回読み込み（予算なし）
{ const { game, world } = mk(); world.setCenter([0, 0, 0]); const t = performance.now(); world.flush(); const ms = performance.now() - t, s = world.getStats();
  res.coldLoad = { chunks: s.chunks.loaded, totalMs: ms, perChunkMs: ms / s.chunks.loaded, gen: s.timings.genMs, load: s.timings.loadMs, physicsReg: s.timings.physicsRegMs, bodies: game.rigid.bodyCount }; game.dispose(); }
// 2) 徒歩（8 m/s・60Hz・予算 4ms）: update() の 1 回あたり時間
{ const { game, world } = mk(); world.setCenter([0, 0, 0]); world.flush(); const ms = []; let maxLoading = 0;
  for (let k = 0; k < 3600; k++) { world.setCenter([k * 8 / 60, 0, 0]); const t = performance.now(); world.update({ force: true }); ms.push(performance.now() - t); maxLoading = Math.max(maxLoading, world.scheduler.loading); }
  const s = world.getStats(); res.walk = { frames: ms.length, updateMs: sum(ms), maxConcurrentLoading: maxLoading, chunksLoaded: s.counters.chunksLoaded, chunksUnloaded: s.counters.chunksUnloaded, unload: s.timings.unloadMs, lodRebuild: s.timings.lodRebuildMs, cancelled: s.counters.loadsCancelled }; game.dispose(); }
// 3) 高速移動（400 m/s: 1 秒に 6 チャンク）と取り消し
{ const { game, world } = mk(); world.setCenter([0, 0, 0]); world.flush(); const ms = [];
  for (let k = 0; k < 1200; k++) { world.setCenter([k * 400 / 60, 0, Math.sin(k / 50) * 300]); const t = performance.now(); world.update({ force: true }); ms.push(performance.now() - t); }
  const s = world.getStats(); res.fastTravel = { frames: ms.length, updateMs: sum(ms), cancelled: s.counters.loadsCancelled, chunksLoaded: s.counters.chunksLoaded, queuedAtEnd: s.chunks.queued + s.chunks.loading }; game.dispose(); }
// 4) 長距離移動（200km）でのメモリ: 使用量見積りと JS ヒープの推移
{ const { game, world } = mk({ cacheChunks: 32 }); world.setCenter([0, 0, 0]); world.flush(); const h0 = heap(), samples = [];
  for (let k = 0; k < 20000; k++) { world.setCenter([k * 10, 0, Math.sin(k / 300) * 800]); world.update({ force: true, budgetMs: 2 }); if (k % 2500 === 2499) samples.push({ step: k + 1, chunks: world.chunks.size, usedMB: world._usedBytes() / 1048576, heapMB: heap() }); }
  res.longTravel = { distanceKm: 200, heapStartMB: h0, samples, chunksLoaded: world.stats.counters.chunksLoaded }; game.dispose(); }
// 5) 物理: 地形上の動的ボディ 300 個 + ストリーミング
{ const { game, world } = mk(); world.setCenter([0, 0, 0]); world.flush(); for (let i = 0; i < 300; i++) { const x = (i % 20) * 3 - 30, z = Math.floor(i / 20) * 3 - 20; game.rigid.addBody({ shape: i % 2 ? 'sphere' : 'box', radius: 0.4, halfExtents: [0.4, 0.4, 0.4], position: [x, world.getHeightAt(x, z) + 2 + (i % 5), z] }); }
  const ms = []; for (let k = 0; k < 300; k++) { const t = performance.now(); game.rigid.step(1 / 60); ms.push(performance.now() - t); }
  res.physics300 = { stepMs: sum(ms), note: '静止（スリープ）後は軽くなる。前半 100 ステップの最大値が支配的。', first100Max: Math.max(...ms.slice(0, 100)) }; game.dispose(); }
console.log(JSON.stringify(res, null, 1)); if (out) writeFileSync(out, JSON.stringify(res, null, 2));
