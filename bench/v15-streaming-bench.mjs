// 1.5 ストリーミング比較ベンチ（Node・描画なし）。1.4.0 / 1.5(同期) / 1.5(Worker) を「同じ条件」で交互に反復して中央値を出す。
// 実行: node --expose-gc bench/v15-streaming-bench.mjs [--reps 3] [--sec 8] [--out bench/results/streaming-v1.5-node.json]
// 注意: GPU/描画は含まない（CPU・メインスレッド時間のみ）。GPU 時間は測れないので null。値はこの環境の Node 上の実測で、他環境では変わる。
import { writeFileSync } from 'node:fs';
import os from 'node:os';
const arg = (k, d) => process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d;
const REPS = +arg('--reps', 3), SEC = +arg('--sec', 8), out = arg('--out', null);
const V15 = await import('../src/index.js'), V14 = await import('file:///home/claude/me14/massive-engine-1.4/src/index.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pct = (a, p) => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil(s.length * p) - 1)]; };
const med = a => pct(a, 0.5);
const MODES = { 'v1.4.0 同期': { lib: V14, opt: {} }, 'v1.5 同期': { lib: V15, opt: { workers: false } }, 'v1.5 Worker(3)': { lib: V15, opt: { workers: 3 } } };
const SCEN = { '徒歩 8m/s': 8, '車 40m/s': 40, '高速 150m/s': 150, '超高速 400m/s': 400 };
async function run(mode, speed) {
  const { lib, opt } = MODES[mode]; const game = new lib.Game({ document: null, scheduler: { request() { return 1; }, cancel() { }, now: () => 0 } });
  const world = game.createStreamingWorld(Object.assign({ chunkSize: 64, loadRadius: 5, unloadRadius: 7, physicsRadius: 1, maxLoadedChunks: 160, terrain: { seed: 'bench' } }, opt));
  world.setCenter([0, 0, 0]); const tc = performance.now(); world.flush(); const cold = performance.now() - tc;   // 初期ロード（ロード画面相当）
  await sleep(50); const ms = [], N = Math.round(SEC * 60); let x = 0, ready = 0, near = 0, nearN = 0; const t0 = performance.now(); if (global.gc) global.gc(); const h0 = process.memoryUsage().heapUsed;
  for (let f = 0; f < N; f++) {
    const fs = performance.now(); x += speed / 60; world.setCenter([x, 0, Math.sin(f / 90) * 40]); world.update({ force: true, dt: 1 / 60 }); ms.push(performance.now() - fs);
    const cx = Math.floor(x / 64); if (world.isChunkLoaded(cx, 0)) ready++; for (let k = 0; k <= 2; k++) { nearN++; if (world.isChunkLoaded(cx + k, 0)) near++; }
    await sleep(Math.max(0, 16.67 - (performance.now() - fs)));
  }
  const wall = performance.now() - t0; const s = world.getStats(), tm = s.timings, c = s.counters; const lods = {}; for (const ch of world.loadedChunks) lods[ch.lod] = (lods[ch.lod] || 0) + 1;
  const hd = process.memoryUsage().heapUsed - h0, ws = world.getWorkerStats ? world.getWorkerStats() : null;
  const r = { coldLoadMs: cold, frames: N, updateMsMean: ms.reduce((a, b) => a + b, 0) / N, updateMsP95: pct(ms, 0.95), updateMsP99: pct(ms, 0.99), updateMsMax: Math.max(...ms), over8ms: ms.filter(v => v > 8).length, over16ms: ms.filter(v => v > 16.7).length,
    footReady: ready / N, aheadReady: near / nearN, chunksLoaded: c.chunksLoaded, chunksUnloaded: c.chunksUnloaded, cancelled: c.loadsCancelled || 0, loadedNow: s.chunks.loaded, lodCounts: lods,
    genMsMean: tm.genMs ? tm.genMs.mean : null, loadMsMean: tm.loadMs ? tm.loadMs.mean : null, unloadMsMean: tm.unloadMs ? tm.unloadMs.mean : null, loadMsP95: tm.loadMs ? tm.loadMs.p95 : null,
    workerGenMsMean: ws && ws.completed ? ws.workerGenMs / ws.completed : null, workerMeshMsMean: ws && ws.completed ? ws.workerMeshMs / ws.completed : null, workerRoundTripMsMean: ws && ws.completed ? ws.roundTripMs / ws.completed : null, workerPeakBusy: ws ? ws.peakBusy : null,
    heapDeltaMB: hd / 1048576, wallSec: wall / 1000, gpuMs: null };
  world.dispose(); game.dispose(); await sleep(30); return r;
}
const raw = {}; for (const sc of Object.keys(SCEN)) raw[sc] = Object.fromEntries(Object.keys(MODES).map(m => [m, []]));
for (let rep = 0; rep < REPS; rep++) for (const sc of Object.keys(SCEN)) for (const m of Object.keys(MODES)) { const r = await run(m, SCEN[sc]); raw[sc][m].push(r); process.stderr.write(`rep${rep + 1} ${sc} ${m}: p95=${r.updateMsP95.toFixed(2)} max=${r.updateMsMax.toFixed(1)} foot=${(r.footReady * 100).toFixed(1)}% ahead=${(r.aheadReady * 100).toFixed(1)}%\n`); }
const keys = ['coldLoadMs', 'updateMsMean', 'updateMsP95', 'updateMsP99', 'updateMsMax', 'over16ms', 'footReady', 'aheadReady', 'chunksLoaded', 'chunksUnloaded', 'cancelled', 'loadedNow', 'genMsMean', 'loadMsMean', 'unloadMsMean', 'workerGenMsMean', 'workerMeshMsMean', 'workerRoundTripMsMean', 'heapDeltaMB'];
const summary = {}; for (const sc of Object.keys(raw)) { summary[sc] = {}; for (const m of Object.keys(raw[sc])) { const rs = raw[sc][m]; summary[sc][m] = Object.fromEntries(keys.map(k => { const v = rs.map(r => r[k]).filter(v => v !== null && v !== undefined); return [k, v.length ? med(v) : null]; })); summary[sc][m].lodCounts = rs[rs.length - 1].lodCounts; } }
const res = { when: new Date().toISOString(), node: process.version, cpus: os.cpus().length, cpuModel: os.cpus()[0].model, reps: REPS, secPerRun: SEC, method: '60Hz 実時間ペース（setTimeout で 16.7ms 待機）、同一シード・同一経路・3 構成を交互に反復し中央値。1.4.0 は /home/claude/me14 の元ソースを import。', limits: ['描画なし（GPU 時間・ドローコールは Node では測れない: gpuMs=null）', 'Node の worker_threads での値。ブラウザ Web Worker とは起動・転送コストが異なる', 'この環境の CPU コア数が少ない場合 Worker の並列効果は小さい', '反復は少数。差が小さい項目は誤差の範囲'], summary, raw };
console.log(JSON.stringify(summary, null, 1)); if (out) writeFileSync(out, JSON.stringify(res, null, 2));
