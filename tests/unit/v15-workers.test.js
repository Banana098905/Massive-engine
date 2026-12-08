// 1.5: Terrain Generation Worker System のテスト（Node の worker_threads 上で実 Worker を動かす）
import test from 'node:test';
import assert from 'node:assert/strict';
import { TerrainWorkerPool, TerrainGenerator, runTerrainJob, StreamingWorld, ChunkScheduler } from '../../src/index.js';
import { mkGame, pump, sleep, eqArr } from '../helpers/v15.js';

const JOB = { cx: 3, cz: -2, chunkSize: 64, cells: 32, steps: [1, 2, 4, 8] };
const waitTask = async (t, ms = 10000) => { const t0 = Date.now(); while (t.state === 'queued' || t.state === 'running') { if (Date.now() - t0 > ms) throw new Error('task timeout'); await sleep(2); } return t; };

test('[1] Worker 地形生成: 同期生成とビット単位で一致（高さ・法線・色・配置物・全 LOD メッシュ）', async () => {
  const terrain = { seed: 'reproducible', heightScale: 90 }; const pool = new TerrainWorkerPool({ terrain, workers: 2 });
  const t = await waitTask(pool.submit(JOB, 0)); assert.equal(t.state, 'done', String(t.error));
  const ref = runTerrainJob(new TerrainGenerator(terrain), JOB), r = t.result;
  for (const k of ['heights', 'normals', 'colors', 'materials', 'trees', 'rocks']) assert.ok(eqArr(r.data[k], ref.data[k]), k + ' が一致しない');
  assert.equal(r.data.minY, ref.data.minY); assert.equal(r.data.maxY, ref.data.maxY);
  assert.equal(r.lods.length, 4);
  for (let l = 0; l < 4; l++) for (const k of ['positions', 'normals', 'colors', 'uvs', 'indices']) assert.ok(eqArr(r.lods[l][k], ref.lods[l][k]), 'LOD' + l + ' ' + k);
  assert.ok(r.lods[0].morph && r.lods[2].morph && !r.lods[3].morph, '最も粗い LOD 以外は morph を持つ');
  assert.ok(eqArr(r.lods[0].morph, ref.lods[0].morph));
  assert.ok(r.data.hf.heights === r.data.heights, 'HeightfieldData は同じ配列を共有（コピーなし）');
  assert.ok(pool.stats.transferredBytes > 0); pool.dispose();
});
test('[1] 別の seed は別の地形・同じ seed は何度でも同じ（再現性）', async () => {
  const a = new TerrainWorkerPool({ terrain: { seed: 'A' }, workers: 1 }), b = new TerrainWorkerPool({ terrain: { seed: 'B' }, workers: 1 });
  const ta = await waitTask(a.submit(JOB, 0)), ta2 = await waitTask(a.submit(JOB, 0)), tb = await waitTask(b.submit(JOB, 0));
  assert.ok(eqArr(ta.result.data.heights, ta2.result.data.heights)); assert.ok(!eqArr(ta.result.data.heights, tb.result.data.heights)); a.dispose(); b.dispose();
});
test('[1] StreamingWorld（workers）: 読み込み結果が同期版と完全一致し、メインは Worker の結果待ちで止まらない', async () => {
  const opt = { chunkSize: 64, loadRadius: 3, unloadRadius: 5, physicsRadius: 1, terrain: { seed: 'w' } };
  const g1 = mkGame(), w1 = g1.createStreamingWorld(Object.assign({ workers: 2 }, opt)); w1.setCenter([10, 0, 10]);
  const g2 = mkGame(), w2 = g2.createStreamingWorld(Object.assign({ workers: false }, opt)); w2.setCenter([10, 0, 10]); w2.flush();
  let maxUpdate = 0; await pump(w1, () => { maxUpdate = Math.max(maxUpdate, w1.stats.win.updateMs.max || 0); return w1.isIdle(); });
  assert.equal(w1.loadedChunks.length, w2.loadedChunks.length); assert.equal(w1.workerMode, 'worker'); assert.equal(w2.workerMode, 'sync');
  for (const c of w1.loadedChunks) { const d = w2.getChunk(c.cx, c.cz).data; assert.ok(eqArr(c.data.heights, d.heights)); assert.ok(eqArr(c.mesh.geometry.positions, w2.getChunk(c.cx, c.cz).mesh.geometry.positions)); assert.equal(c.viaWorker, true); }
  const s = w1.getStats(); assert.equal(s.workers.completed, s.counters.workerChunks); assert.equal(s.counters.syncChunks, 0); assert.ok(s.workers.peakBusy >= 1 && s.workers.peakBusy <= 2, 'Worker 数の上限: ' + s.workers.peakBusy);
  w1.dispose(); w2.dispose(); g1.dispose(); g2.dispose();
});
test('[2] Worker の異常終了: ワーカーを再起動し、仕事を再投入して完了する', async () => {
  const pool = new TerrainWorkerPool({ terrain: { seed: 'c' }, workers: 2 });
  await waitTask(pool.submit(JOB, 0)); pool.debugCrash(0); await sleep(300);
  assert.ok(pool.stats.crashes >= 1 && pool.stats.restarts >= 1, 'クラッシュを検知');
  const ts = []; for (let i = 0; i < 6; i++) ts.push(pool.submit(Object.assign({}, JOB, { cx: i }), i)); for (const t of ts) await waitTask(t);
  assert.ok(ts.every(t => t.state === 'done'), '再起動後も全部完了'); assert.equal(pool.disabled, false); pool.dispose();
});
test('[2] 実行中にクラッシュ: 仕事は再投入（retries）され、最終的に結果が出る', async () => {
  const pool = new TerrainWorkerPool({ terrain: { seed: 'c2' }, workers: 1 });
  await waitTask(pool.submit(JOB, 0)); // ワーカーを起動しておく
  pool.debugCrash(0); const t = pool.submit(Object.assign({}, JOB, { cx: 9 }), 0); // クラッシュ指示の直後に仕事を投入（ワーカーは先に落ちる）
  await waitTask(t, 15000); assert.equal(t.state, 'done', String(t.error)); assert.ok(pool.stats.crashes >= 1); pool.dispose();
});
test('[2] 応答なしワーカーはタイムアウトで検出して再起動する', async () => {
  const pool = new TerrainWorkerPool({ terrain: { seed: 'h' }, workers: 1, timeoutMs: 300 });
  await waitTask(pool.submit(JOB, 0)); pool.debugHang(0); const t = pool.submit(Object.assign({}, JOB, { cx: 4 }), 0);
  const t0 = Date.now(); while (t.state !== 'done' && Date.now() - t0 < 10000) { pool.tick(); await sleep(20); }
  assert.equal(t.state, 'done', String(t.error)); assert.ok(pool.stats.timeouts >= 1); pool.dispose();
});
test('[2] 再起動が上限を超えたら Worker を無効化 → StreamingWorld は同期生成へ自動フォールバックして読み込みを完了する', async () => {
  const g = mkGame(), w = g.createStreamingWorld({ chunkSize: 64, loadRadius: 2, unloadRadius: 4, workers: 1, terrain: { seed: 'fb' } }); const ev = []; w.on('workerFallback', e => ev.push(e));
  w.pool.maxRestarts = 0; w.pool.maxRetries = 0; w.setCenter([0, 0, 0]); w.update({ force: true }); await sleep(100); w.update({ force: true }); w.pool.debugCrash(0); await sleep(300);
  await pump(w, () => w.isIdle(), { ms: 20000 }); assert.equal(w.pool.disabled, true); assert.equal(w.workerMode, 'sync-fallback'); assert.equal(ev.length, 1, 'フォールバックのイベントは 1 回だけ');
  const n = w.loadedChunks.length; assert.ok(n >= 8, '読み込み完了: ' + n); assert.ok(w.getStats().counters.syncChunks > 0);
  w.setCenter([64 * 8, 0, 0]); await pump(w, () => w.isIdle(), { ms: 20000 }); assert.ok(w.isChunkLoaded(8, 0), '無効化後も新しい場所を読み込める'); w.dispose(); g.dispose();
});
test('[2] Worker を作れない環境（factory が例外）→ 無効化されて同期のまま動く / Worker 無し（workers:false）', async () => {
  const g = mkGame(), w = g.createStreamingWorld({ chunkSize: 64, loadRadius: 2, unloadRadius: 4, workers: 2, workerFactory: () => { throw new Error('SecurityError: blocked'); } });
  w.setCenter([0, 0, 0]); await pump(w, () => w.isIdle(), { ms: 10000 }); assert.ok(w.loadedChunks.length >= 8); assert.equal(w.pool.disabled, true); assert.match(w.pool.disabledReason, /Worker を起動できません/); w.dispose(); g.dispose();
  const none = new TerrainWorkerPool({ factory: false, workers: 1 }); assert.equal(none.available, false); assert.throws(() => none.submit(JOB), /利用できません|Worker/);
});
test('[1][2] 自前の generator（Worker に渡せない）は同期のまま動く', async () => {
  const gen = new TerrainGenerator({ seed: 'custom' }); const g = mkGame(), w = g.createStreamingWorld({ chunkSize: 64, loadRadius: 2, unloadRadius: 4, generator: gen, workers: true });
  assert.equal(w.pool, null); w.setCenter([0, 0, 0]); w.flush(); assert.ok(w.loadedChunks.length >= 8); w.dispose(); g.dispose();
});
test('[3] 生成のキャンセル: 待機中は即取り消し・実行中は結果を捨てる・優先順位の付け直し', async () => {
  const pool = new TerrainWorkerPool({ terrain: { seed: 'x' }, workers: 1 });
  const a = pool.submit(JOB, 5, 'a'), b = pool.submit(Object.assign({}, JOB, { cx: 1 }), 5, 'b'), c = pool.submit(Object.assign({}, JOB, { cx: 2 }), 5, 'c');
  assert.equal(a.state, 'running'); assert.equal(b.state, 'queued'); assert.equal(pool.cancel(b), true); assert.equal(b.state, 'cancelled'); assert.equal(pool.cancel(b), false, '二重の取り消しは false');
  pool.cancel(a); assert.equal(a.state, 'cancelled'); assert.ok(pool.stats.discarded >= 1);
  pool.reprioritize(t => t.tag === 'c' ? -1 : 0); await waitTask(c); assert.equal(c.state, 'done'); assert.equal(a.result, null, '取り消した仕事に結果は付かない');
  const d = await waitTask(pool.submit(JOB, 0)); assert.equal(d.state, 'done', '破棄した結果の後も次の仕事は正しく処理される'); assert.ok(eqArr(d.result.data.heights, runTerrainJob(new TerrainGenerator({ seed: 'x' }), JOB).data.heights)); pool.dispose();
});
test('[3] 優先順位: 近い（priority が小さい）チャンクが先に完了する', async () => {
  const pool = new TerrainWorkerPool({ terrain: { seed: 'p' }, workers: 1 }); const order = [];
  const first = pool.submit(JOB, 0); const ts = [9, 3, 7, 1, 5].map(p => { const t = pool.submit(Object.assign({}, JOB, { cx: p }), p, p); return t; });
  const t0 = Date.now(); const seen = new Set(); while (ts.some(t => t.state !== 'done') && Date.now() - t0 < 15000) { for (const t of ts) if (t.state === 'done' && !seen.has(t)) { seen.add(t); order.push(t.tag); } await sleep(1); }
  for (const t of ts) if (t.state === 'done' && !seen.has(t)) { seen.add(t); order.push(t.tag); }
  await waitTask(first); try { assert.deepEqual(order, [1, 3, 5, 7, 9]); } finally { pool.dispose(); }
});
test('[3] StreamingWorld: 範囲外へ出たチャンクの生成を取り消す（高速移動で無駄な生成を溜めない）', async () => {
  const g = mkGame(), w = g.createStreamingWorld({ chunkSize: 64, loadRadius: 4, unloadRadius: 6, workers: 1, maxConcurrentLoads: 4 }); w.setCenter([0, 0, 0]); w.update({ force: true });
  const queued0 = w.chunks.size; assert.ok(queued0 > 20); w.setCenter([64 * 60, 0, 0]); w.update({ force: true }); await pump(w, () => w.isIdle(), { ms: 20000 });
  const s = w.getStats(); assert.ok(s.counters.loadsCancelled > 10, '古い場所のチャンク生成が取り消された: ' + s.counters.loadsCancelled); assert.ok(w.isChunkLoaded(60, 0));
  assert.ok(s.workers.completed < queued0 + s.chunks.loaded, '生成数は要求数より少ない'); w.dispose(); g.dispose();
});
test('[4] 大量チャンクの同時読み込み: 上限（同時数・Worker 数・maxLoadedChunks）を守って全部読み込む', async () => {
  const g = mkGame(), w = g.createStreamingWorld({ chunkSize: 64, loadRadius: 9, unloadRadius: 11, maxLoadedChunks: 400, workers: 3, physicsRadius: 1, maxConcurrentLoads: 6 }); w.setCenter([0, 0, 0]);
  const t0 = Date.now(); const n = await pump(w, () => w.isIdle(), { ms: 60000 }); const ms = Date.now() - t0; const s = w.getStats();
  assert.ok(s.chunks.loaded > 250, '読み込み数 ' + s.chunks.loaded); assert.ok(s.scheduler.peakActive <= 6, '同時読み込み上限: ' + s.scheduler.peakActive); assert.ok(s.workers.peakBusy <= 3, 'Worker 上限: ' + s.workers.peakBusy);
  assert.equal(s.workers.failed, 0); assert.ok(w.chunks.size <= 400); assert.ok(w.getChunkAt(0, 0).loaded);
  console.log('    [情報] ' + s.chunks.loaded + ' チャンクを ' + ms + 'ms / ' + n + ' フレームで読み込み, updateMs max ' + (s.timings.updateMs.max || 0).toFixed(2)); w.dispose(); g.dispose();
});
test('[4] ChunkScheduler: wait（Worker 待ち）中のジョブは CPU を使わず、他のジョブが進む', () => {
  const sch = new ChunkScheduler({ budgetMs: 4, maxConcurrent: 4 }); let ready = false, done = []; const mk = id => ({ id, _job: null });
  const a = mk('a'), b = mk('b'); sch.enqueue(a, 0, function* () { yield { wait: () => ready }; done.push('a'); }, {}); sch.enqueue(b, 1, function* () { yield; done.push('b'); }, {});
  sch.run(50); assert.deepEqual(done, ['b'], '待機中の a を飛ばして b が完了'); const before = sch.stats.stepsRun; sch.run(50); assert.equal(sch.stats.stepsRun, before, '待機中は何も実行しない');
  ready = true; sch.run(50); assert.deepEqual(done, ['b', 'a']); assert.ok(sch.idle);
});
test('flush(): Worker 使用時でも同期で全部読み込める（ロード画面用）。完了後は再び Worker を使う', async () => {
  const g = mkGame(), w = g.createStreamingWorld({ chunkSize: 64, loadRadius: 3, unloadRadius: 5, workers: 2 }); w.setCenter([0, 0, 0]); w.update({ force: true }); await sleep(10); w.flush();
  assert.ok(w.isIdle()); assert.ok(w.loadedChunks.length >= 25); w.setCenter([64 * 20, 0, 0]); await pump(w, () => w.isIdle(), { ms: 20000 }); assert.ok(w.getStats().counters.workerChunks > 0); w.dispose(); g.dispose();
});
test('後始末: dispose 後に生きたハンドルが残らない', async () => {
  await sleep(100); const h = process._getActiveHandles().filter(x => x && x.constructor && /Worker|MessagePort|ChildProcess/.test(x.constructor.name) && !(x.hasRef && !x.hasRef())); assert.equal(h.length, 0, '残ったハンドル: ' + h.map(x => x.constructor.name).join(','));
});
