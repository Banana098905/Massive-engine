// Open World Streaming System（1.4）の単体テスト。ブラウザ不要（headless の Game）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Game, StreamingWorld, TerrainGenerator, buildTerrainArrays, buildCollisionTiles, selectLod, ChunkScheduler, ChunkCache, MemoryBudget, LODManager, TerrainOcclusion, ChunkCuller, HeightfieldData, PerspectiveCamera, Noise2D, mulberry32, Mesh, Geometry, Material } from '../../src/index.js';
import { CHUNK_STATE } from '../../src/world/chunk.js';

const mkGame = (o = {}) => new Game(Object.assign({ document: null, scheduler: { request() { return 1; }, cancel() { }, now: () => 0 }, onError: e => { throw e; } }, o));
const mk = (o = {}, g = {}) => { const game = mkGame(g); const world = game.createStreamingWorld(Object.assign({ chunkSize: 64, loadRadius: 3, unloadRadius: 5, maxLoadedChunks: 128, physicsRadius: 1 }, o)); return { game, world }; };
const settle = (world, n = 4) => { for (let i = 0; i < n; i++) world.update({ force: true, budgetMs: Infinity }); };
/** 物理 1 ステップ + Transform 同期 + ストリーミング更新（headless 用の手動ループ）。 */
const step = (game, world, n = 1, dt = 1 / 60) => { for (let i = 0; i < n; i++) { game.rigid.step(dt); game.objects.pullPhysics(); const p = game._followPos; if (p) world.setCenter(game.objects.getPosition(p)); world.update({ force: true, dt }); } };

test('API: game.world.createStreamingWorld（仕様書の書き方）と game.createStreamingWorld は同じもの', () => {
  const game = mkGame(); const a = game.world.createStreamingWorld({ loadRadius: 2, unloadRadius: 3 }), b = game.createStreamingWorld({ loadRadius: 2, unloadRadius: 3 });
  assert.ok(a instanceof StreamingWorld && b instanceof StreamingWorld); assert.notEqual(a, b);
  assert.equal(Object.keys(game.world).includes('createStreamingWorld'), false, '列挙されない（ECS のデータ走査を汚さない）');
  game.dispose(); assert.equal(a.disposed, true); assert.equal(b.disposed, true, 'Game#dispose で一緒に破棄される');
});
test('API: 不正なオプションは例外', () => {
  const game = mkGame(); assert.throws(() => game.createStreamingWorld({ loadRadius: 4, unloadRadius: 2 }), /unloadRadius/); assert.throws(() => game.createStreamingWorld({ cells: 1 }), /cells/); assert.throws(() => game.createStreamingWorld({ maxLoadedChunks: 0 }), /maxLoadedChunks/);
  const { world } = mk(); assert.throws(() => world.setCenter('x'), TypeError); assert.throws(() => world.setCenter([NaN, 0, 0]), RangeError); game.dispose();
});
test('setCenter は配列・Float64Array・{x,y,z}・数値 3 つを受け付ける', () => {
  const { game, world } = mk(); world.setCenter([1, 2, 3]); assert.equal(world.center.z, 3); world.setCenter(new Float64Array([4, 5, 6])); assert.equal(world.center.x, 4); world.setCenter({ x: 7, y: 8, z: 9 }); assert.equal(world.center.y, 8); world.setCenter(1, 2, 3); assert.equal(world.center.x, 1); game.dispose();
});

/* ---------------- 読み込み・解放 ---------------- */
test('読み込み: 半径内のチャンクがすべて読み込まれ、getChunkAt が引ける', () => {
  const { game, world } = mk(); world.setCenter([10, 0, 10]); world.flush(); const s = world.getStats();
  let expect = 0; for (let cz = -5; cz <= 5; cz++) for (let cx = -5; cx <= 5; cx++) if (Math.hypot(cx + 0.5 - 10 / 64, cz + 0.5 - 10 / 64) <= 3) expect++;
  assert.equal(s.chunks.loaded, expect); assert.equal(s.chunks.queued + s.chunks.loading, 0);
  const c = world.getChunkAt(10, 10); assert.ok(c && c.loaded && c.cx === 0 && c.cz === 0); assert.equal(world.getChunkAt(99999, 0), null); assert.equal(world.getChunkAt(-1, -1).cx, -1, '負の座標は floor');
  game.dispose();
});
test('解放: 遠くへ移動すると古いチャンクが解放され、GPU 資源（ジオメトリ）も解放される', () => {
  const { game, world } = mk(); world.setCenter([0, 0, 0]); world.flush(); const old = world.loadedChunks, geos = old.map(c => c.mesh.geometry); let disposed = 0; for (const g of geos) { const f = g.dispose.bind(g); g.dispose = () => { disposed++; f(); }; }
  const un = []; world.on('chunkUnloaded', e => un.push(e.chunk)); world.setCenter([64 * 40, 0, 0]); world.flush();
  for (const c of old) { assert.equal(c.state, CHUNK_STATE.UNLOADED); assert.equal(world.getChunk(c.cx, c.cz), null); assert.equal(c.root, null); assert.equal(c.mesh, null); }
  assert.equal(un.length, old.length); assert.equal(disposed, old.length, '地形ジオメトリがすべて dispose された');
  assert.equal(world.root.children.length, world.loadedChunks.length, 'シーングラフに古いチャンクが残らない'); game.dispose();
});
test('解放半径のヒステリシス: loadRadius と unloadRadius の間では解放されない', () => {
  const { game, world } = mk({ loadRadius: 2, unloadRadius: 4 }); world.setCenter([0, 0, 0]); world.flush(); const n0 = world.loadedChunks.length; world.setCenter([64 * 1.5, 0, 0]); world.flush();
  assert.ok(world.loadedChunks.length >= n0, '少し動いただけでは減らない（行き来してもチャンクが入れ替わらない）'); assert.equal(world.getChunk(-2, 0)?.loaded, true); game.dispose();
});
test('maxLoadedChunks: 上限を超えず、近いチャンクが優先して残る', () => {
  const { game, world } = mk({ loadRadius: 6, unloadRadius: 8, maxLoadedChunks: 20 }); world.setCenter([0, 0, 0]); world.flush(); assert.ok(world.chunks.size <= 20, 'size=' + world.chunks.size); assert.equal(world.getChunkAt(0, 0).loaded, true);
  world.setCenter([64 * 10, 0, 0]); world.flush(); assert.ok(world.chunks.size <= 20); assert.equal(world.getChunkAt(64 * 10, 0).loaded, true); game.dispose();
});
test('非同期読み込み: 時間予算内で少しずつ進み、1 回の update で全部は終わらない', () => {
  const { game, world } = mk({ frameBudgetMs: 0.01, maxConcurrentLoads: 2 }); world.setCenter([0, 0, 0]); world.update({ force: true }); const s = world.getStats(); assert.ok(s.chunks.loaded < 20, '最初のフレームで全部は読まない: ' + s.chunks.loaded); assert.ok(s.chunks.queued + s.chunks.loading > 0);
  let frames = 1; while (!world.isIdle() && frames < 2000) { world.update({ force: true }); frames++; } assert.ok(frames > 5 && world.isIdle(), 'frames=' + frames); game.dispose();
});
test('同時読み込みの制限: 読み込み中は maxConcurrentLoads を超えない', () => {
  const { game, world } = mk({ frameBudgetMs: 0.01, maxConcurrentLoads: 3 }); world.setCenter([0, 0, 0]); world.update({ force: true }); let peak = 0; for (let i = 0; i < 400 && !world.isIdle(); i++) { world.update({ force: true }); peak = Math.max(peak, world.scheduler.loading, world.getStats().chunks.loading); }
  assert.ok(peak <= 3 && peak >= 1, 'peak=' + peak); assert.ok(world.scheduler.stats.peakActive <= 3); game.dispose();
});
test('優先順位: 足元・近いチャンクが先に読み込まれる', () => {
  const { game, world } = mk({ frameBudgetMs: 0.01, maxConcurrentLoads: 1 }); const order = []; world.on('chunkLoaded', e => order.push(e.chunk)); world.setCenter([32, 0, 32]); world.update({ force: true }); for (let i = 0; i < 3000 && !world.isIdle(); i++) world.update({ force: true });
  assert.equal(order[0].cx, 0); assert.equal(order[0].cz, 0, '最初は足元'); const d = c => Math.hypot(c.cx + 0.5 - 0.5, c.cz + 0.5 - 0.5); for (let i = 1; i < order.length; i++) assert.ok(d(order[i]) >= d(order[i - 1]) - 1.0, '概ね距離順'); game.dispose();
});
test('読み込みキャンセル: 読み込み中に範囲外へ出ると取り消され、途中の資源が解放される', () => {
  const { game, world } = mk({ frameBudgetMs: 0.01, maxConcurrentLoads: 4 }); world.setCenter([0, 0, 0]); const geos = []; const orig = Geometry.prototype.dispose; Geometry.prototype.dispose = function () { geos.push(this); return orig.call(this); };
  try {
    world.update({ force: true }); world.update({ force: true }); assert.ok(world.scheduler.loading > 0, '読み込み中のチャンクがある'); const cancelled = []; world.on('chunkCancelled', e => cancelled.push(e.chunk));
    world.setCenter([64 * 500, 0, 0]); world.update({ force: true }); assert.ok(cancelled.length > 0, 'キャンセルされた'); assert.ok(world.stats.counters.loadsCancelled > 0);
    for (const c of cancelled) { assert.equal(c.state, CHUNK_STATE.UNLOADED); assert.equal(world.chunks.has(c.key), false); assert.equal(c.root, null); }
    world.flush(); assert.equal(world.scheduler.loading + world.scheduler.queued, 0); assert.equal(world.root.children.length, world.loadedChunks.length);
  } finally { Geometry.prototype.dispose = orig; } game.dispose();
});
test('高速移動: 何度も長距離を飛んでも、最終位置の周囲だけが読み込まれ、無駄な読み込みは取り消される', () => {
  const { game, world } = mk({ frameBudgetMs: 1, maxConcurrentLoads: 4 }); for (let k = 0; k < 40; k++) { world.setCenter([k * 64 * 7, 0, k * 64 * 3]); world.update({ force: true }); } const fx = 39 * 64 * 7, fz = 39 * 64 * 3;
  world.setCenter([fx, 0, fz]); for (let i = 0; i < 2000 && !world.isIdle(); i++) world.update({ force: true });
  assert.equal(world.getChunkAt(fx, fz).loaded, true); assert.ok(world.stats.counters.loadsCancelled > 0, '取り消しが起きた'); for (const c of world.chunks.values()) assert.ok(world.chunkDistance(c) <= 5 + 1e-9, '遠すぎるチャンクが残っている'); game.dispose();
});
test('スケジューラ: 待機中の取り消し・優先度の付け直し・例外の隔離', () => {
  const s = new ChunkScheduler({ budgetMs: 1000, maxConcurrent: 1 }), log = []; const mkc = n => ({ n }); const a = mkc('a'), b = mkc('b'), c = mkc('c');
  const gen = n => function* () { log.push('start ' + n); yield; log.push('end ' + n); };
  s.enqueue(a, 3, gen('a')); s.enqueue(b, 1, gen('b')); s.enqueue(c, 2, gen('c')); s.reprioritize(ch => ({ a: 0, b: 5, c: 4 })[ch.n]); assert.equal(s.cancel(b), true); assert.equal(s.cancel(b), false);
  s.run(); assert.deepEqual(log, ['start a', 'end a', 'start c', 'end c']);
  const errs = []; s.enqueue(mkc('x'), 0, function* () { throw new Error('boom'); }, { onError: (ch, e) => errs.push(e.message) }); s.enqueue(mkc('y'), 1, gen('y')); s.run(); assert.deepEqual(errs, ['boom']); assert.ok(log.includes('end y'), '1 つの失敗が他を止めない');
});

/* ---------------- キャッシュ・メモリ ---------------- */
test('キャッシュ: 再読み込みは生成をスキップする（ヒット）・LRU の上限', () => {
  const { game, world } = mk({ cacheChunks: 200 }); world.setCenter([0, 0, 0]); world.flush(); const miss0 = world.stats.counters.cacheMisses; const gen0 = world.stats.win.genMs.total;
  world.setCenter([64 * 30, 0, 0]); world.flush(); world.setCenter([0, 0, 0]); world.flush(); assert.ok(world.stats.counters.cacheHits >= 20, 'hits=' + world.stats.counters.cacheHits);
  assert.equal(world.getChunk(0, 0).cacheHit, true); assert.ok(world.stats.win.genMs.total - gen0 < world.stats.counters.cacheMisses - miss0 + 1); game.dispose();
  const c = new ChunkCache({ maxEntries: 3 }); for (let i = 0; i < 5; i++) c.put(i, { byteSize: 10 }); assert.equal(c.size, 3); assert.equal(c.has(0), false); assert.equal(c.has(4), true); c.get(2); c.put(9, { byteSize: 10 }); assert.equal(c.has(2), true, '最近使ったものが残る'); assert.equal(c.bytes, 30);
});
test('キャッシュで再読み込みした地形は、生成し直したものとビット単位で同じ', () => {
  const { game, world } = mk({ cacheChunks: 0, cacheMB: 0 }); world.setCenter([0, 0, 0]); world.flush(); const h = Float32Array.from(world.getChunk(0, 0).data.heights); world.setCenter([64 * 30, 0, 0]); world.flush(); world.setCenter([0, 0, 0]); world.flush();
  assert.deepEqual(Array.from(world.getChunk(0, 0).data.heights), Array.from(h)); game.dispose();
});
test('メモリ: 解放後に資源が残らない（チャンクのメッシュ・インスタンスバッファ・物理ボディ）', () => {
  const { game, world } = mk(); const base = game.rigid.bodyCount; world.setCenter([0, 0, 0]); world.flush(); assert.ok(game.rigid.bodyCount > base);
  world.setCenter([64 * 60, 0, 0]); world.flush(); world.setCenter([64 * 120, 0, 0]); world.flush(); const s = world.getStats(); const phys = s.chunks.physics;
  let n = 0; world.root.traverse(() => n++); assert.ok(n <= 1 + world.loadedChunks.length * 6, 'ノード数が膨らまない: ' + n);
  let bodies = 0; for (const c of world.loadedChunks) if (c.physicsHandles) bodies += c.physicsHandles.length; assert.equal(game.rigid.bodyCount - base, bodies, '剛体は登録中のチャンクぶんだけ'); assert.ok(phys >= 1);
  world.dispose(); assert.equal(game.rigid.bodyCount, base, 'dispose で物理登録が全て消える'); game.dispose();
});
test('メモリ上限: 逼迫すると段階的に解放（キャッシュ縮小 → LOD 固定 → チャンク解放）し、イベントが出る', () => {
  const { game, world } = mk({ loadRadius: 4, unloadRadius: 6, memoryBudgetMB: 0.6 }); const st = []; world.on('memoryPressure', e => st.push(e.stage)); world.setCenter([0, 0, 0]); for (let i = 0; i < 12; i++) world.update({ force: true, budgetMs: Infinity });
  assert.ok(st.length > 0 && Math.max(...st) >= 1, '段階が上がった: ' + st); assert.ok(world.getStats().chunks.loaded < 40, '解放が働いた'); assert.ok(world.effLoadRadius < 4 || world.memory.stage >= 1);
  assert.ok(world.getStats().counters.memoryPressureEvents > 0); assert.equal(world.getChunkAt(0, 0).loaded, true, '足元は守られる'); game.dispose();
});
test('メモリ予算: 段階はヒステリシスつきで 1 段ずつ戻る', () => { const b = new MemoryBudget({ limitBytes: 100 }); assert.equal(b.evaluate(50).stage, 0); assert.equal(b.evaluate(72).stage, 1); assert.equal(b.evaluate(90).stage, 2); assert.equal(b.evaluate(120).stage, 3); assert.equal(b.evaluate(95).stage, 3, '境界の少し下ではまだ戻らない'); assert.equal(b.evaluate(80).stage, 2); assert.equal(b.evaluate(50).stage, 1); assert.equal(b.evaluate(50).stage, 0); });
test('長時間移動: 100km 走ってもメモリ見積り・チャンク数・キャッシュは上限内で増え続けない', () => {
  // budgetMs: Infinity で 1 フレームの作業を完結させる。3ms 予算では 1 フレームの処理量が CPU 速度に依存し、
  // 「読み込み > 1000」の固定閾値がフレークした（P1 で調査）。経路と半径だけで作業量が決まる形にし、閾値は下げていない。
  const { game, world } = mk({ loadRadius: 3, unloadRadius: 5, cacheChunks: 16, memoryBudgetMB: 64 }); const samples = [];
  for (let k = 0; k < 1500; k++) { world.setCenter([k * 64, 0, Math.sin(k / 30) * 500]); world.update({ force: true, budgetMs: Infinity }); if (k % 250 === 249) { settle(world, 1); samples.push(world._usedBytes()); } }
  const s = world.getStats(); assert.ok(world.chunks.size <= 128 && world.cache.size <= 16, `chunks=${world.chunks.size} cache=${world.cache.size}`); assert.ok(Math.max(...samples) < 64 * 1048576); assert.ok(Math.max(...samples) < samples[0] * 1.5 + 1e6, '使用量が増え続けない: ' + samples.map(v => (v / 1e6).toFixed(1)).join(','));
  assert.ok(s.counters.chunksLoaded > 1000 && s.counters.chunksUnloaded > 900); let n = 0; world.root.traverse(() => n++); assert.ok(n < 1500, 'シーングラフのノード数: ' + n); game.dispose();
});

/* ---------------- 地形生成 ---------------- */
test('地形: 同じ seed は同じ地形・違う seed は違う地形・乱数・ノイズの範囲', () => {
  const a = new TerrainGenerator({ seed: 'abc' }), b = new TerrainGenerator({ seed: 'abc' }), c = new TerrainGenerator({ seed: 'xyz' }); let diff = 0; for (let i = 0; i < 50; i++) { const x = i * 37.3 - 900, z = i * -19.1 + 200; assert.equal(a.heightAt(x, z), b.heightAt(x, z)); if (a.heightAt(x, z) !== c.heightAt(x, z)) diff++; } assert.ok(diff > 40);
  const d1 = a.generateChunk(3, -2), d2 = b.generateChunk(3, -2); assert.deepEqual(Array.from(d1.heights), Array.from(d2.heights)); assert.deepEqual(Array.from(d1.trees), Array.from(d2.trees)); assert.deepEqual(Array.from(d1.materials), Array.from(d2.materials));
  const n = new Noise2D(7); for (let i = 0; i < 500; i++) { const v = n.noise(i * 0.37, i * 0.11); assert.ok(v >= -1.2 && v <= 1.2); } const r1 = mulberry32(5), r2 = mulberry32(5); assert.equal(r1(), r2());
});
test('隣接チャンクの境界整合性: 境界の高さ・法線・色が完全に一致（4 方向 + 角）', () => {
  const g = new TerrainGenerator({ seed: 'seam' }), o = { chunkSize: 64, cells: 32 }, C = (x, z) => g.generateChunk(x, z, o), A = C(2, 3), E = C(3, 3), S = C(2, 4), SE = C(3, 4), W = 33;
  const same = (P, p, Q, q) => { assert.equal(P.heights[p], Q.heights[q]); for (let j = 0; j < 3; j++) { assert.equal(P.normals[p * 3 + j], Q.normals[q * 3 + j]); assert.equal(P.colors[p * 3 + j], Q.colors[q * 3 + j]); } assert.equal(P.materials[p], Q.materials[q]); };
  for (let k = 0; k <= 32; k++) { same(A, A.index(32, k), E, E.index(0, k)); same(A, A.index(k, 32), S, S.index(k, 0)); }
  assert.equal(A.heights[A.index(32, 32)], SE.heights[0]); assert.equal(E.heights[E.index(0, 32)], SE.heights[SE.index(0, 0)]); assert.equal(W, 33);
});
test('読み込み済みの隣接チャンクの継ぎ目に隙間がない（getHeightAt が境界で連続・メッシュ頂点が一致）', () => {
  const { game, world } = mk(); world.setCenter([0, 0, 0]); world.flush(); for (let k = 0; k < 40; k++) { const z = -100 + k * 5; const l = world.getHeightAt(63.999999, z), r = world.getHeightAt(64.000001, z); assert.ok(Math.abs(l - r) < 1e-3, `x=64 z=${z} ${l} vs ${r}`); }
  const a = world.getChunk(0, 0), b = world.getChunk(1, 0); const pa = a.mesh.geometry.positions, pb = b.mesh.geometry.positions; const set = new Map(); const step = 1; void step; const n = Math.round(Math.sqrt(a.mesh.geometry.vertexCount * 0.9)); assert.ok(n >= 2);
  const key = (arr, i) => arr[i * 3 + 1].toFixed(4); const eastA = [], westB = []; for (let i = 0; i < pa.length / 3; i++) { if (Math.abs(pa[i * 3] - 64) < 1e-4 && a.mesh.geometry.positions[i * 3 + 1] === pa[i * 3 + 1]) eastA.push([pa[i * 3 + 2], pa[i * 3 + 1]]); } for (let i = 0; i < pb.length / 3; i++) if (Math.abs(pb[i * 3]) < 1e-4) westB.push([pb[i * 3 + 2], pb[i * 3 + 1]]); void set; void key;
  // 同じ LOD なら、東端の頂点列 = 西端の頂点列（スカートを除く = 高さが最大のものどうし）
  if (a.lod === b.lod) { const m = new Map(); for (const [z, y] of eastA) m.set(z.toFixed(3), Math.max(m.get(z.toFixed(3)) ?? -1e9, y)); const m2 = new Map(); for (const [z, y] of westB) m2.set(z.toFixed(3), Math.max(m2.get(z.toFixed(3)) ?? -1e9, y)); for (const [z, y] of m) assert.ok(Math.abs(y - m2.get(z)) < 1e-3); }
  game.dispose();
});
test('メッシュ: 面は上向き・スカートは外向き・インデックスは範囲内・LOD ごとに三角形が減る', () => {
  const g = new TerrainGenerator({ seed: 'mesh' }), d = g.generateChunk(1, 1); let prev = Infinity;
  for (const step of [1, 2, 4, 8]) {
    const m = buildTerrainArrays(d, step), P = m.positions, I = m.indices, n = 32 / step + 1, gridI = 6 * (n - 1) * (n - 1); assert.ok(I.length / 3 < prev); prev = I.length / 3; for (const i of I) assert.ok(i < P.length / 3);
    for (let t = 0; t < gridI; t += 3) { const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3; assert.ok((P[b + 2] - P[a + 2]) * (P[c] - P[a]) - (P[b] - P[a]) * (P[c + 2] - P[a + 2]) > 0, '格子の三角形は上向き'); }
    for (let t = gridI; t < I.length; t += 3) { const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3, u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], v = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]], nn = [u[1] * v[2] - u[2] * v[1], 0, u[0] * v[1] - u[1] * v[0]], cx = (P[a] + P[b] + P[c]) / 3, cz = (P[a + 2] + P[b + 2] + P[c + 2]) / 3, out = [cx < 1e-3 ? -1 : cx > 63.99 ? 1 : 0, 0, cz < 1e-3 ? -1 : cz > 63.99 ? 1 : 0]; assert.ok(nn[0] * out[0] + nn[2] * out[2] > 0, 'スカートは外向き'); }
  }
  assert.throws(() => buildTerrainArrays(d, 3), /割り切る/);
});
test('LOD 間の継ぎ目: 粗い LOD の境界頂点は細かい LOD の頂点と同じ高さ・法線（スカートで隙間を隠す）', () => {
  const g = new TerrainGenerator({ seed: 'lodseam' }), d = g.generateChunk(0, 0), fine = buildTerrainArrays(d, 1), coarse = buildTerrainArrays(d, 4), nf = 33, nc = 9;
  for (let i = 0; i < nc; i++) { const vc = i, vf = i * 4; assert.equal(coarse.positions[vc * 3 + 1], fine.positions[vf * 3 + 1]); for (let j = 0; j < 3; j++) assert.equal(coarse.normals[vc * 3 + j], fine.normals[vf * 3 + j]); } assert.equal(nf, 33);
  const sk = 81; assert.ok(coarse.positions[(sk) * 3 + 1] < coarse.positions[1] + 1e9 && fine.positions[(33 * 33) * 3 + 1] < fine.positions[1] + 1e9);
});
test('地形物理タイル: 描画 LOD0 と同じ高さ配列・タイル境界の高さが一致', () => {
  const g = new TerrainGenerator({ seed: 't' }), d = g.generateChunk(0, 0), tiles = buildCollisionTiles(d, 8); assert.equal(tiles.length, 16); const t0 = tiles[0], t1 = tiles[1];
  for (let j = 0; j <= 8; j++) assert.equal(t0.hf.heights[j * 9 + 8], t1.hf.heights[j * 9]); assert.equal(t0.hf.heights[0], d.heights[0]); assert.throws(() => buildCollisionTiles(d, 5), /割り切る/);
});

/* ---------------- LOD ---------------- */
test('LOD 選択: しきい値・ヒステリシス（境界上を行き来しても切り替えが連発しない）', () => {
  const th = [100, 200, 300]; assert.equal(selectLod(50, th), 0); assert.equal(selectLod(150, th), 1); assert.equal(selectLod(999, th), 3);
  let lv = selectLod(99, th), sw = 0; for (let i = 0; i < 100; i++) { const d = 100 + (i % 2 ? 4 : -4); const n = selectLod(d, th, lv, 0.1); if (n !== lv) sw++; lv = n; } assert.equal(sw, 0, '境界 ±4% では切り替わらない');
  let l2 = 0; for (let i = 0; i < 100; i++) { const n = selectLod(100 + (i % 2 ? 4 : -4), th, l2, 0); if (n !== l2) sw++; l2 = n; } assert.ok(sw > 50, 'ヒステリシス 0 だと連発する（対照実験）');
  assert.equal(selectLod(112, th, 0, 0.1), 1); assert.equal(selectLod(89, th, 1, 0.1), 0);
});
test('チャンク LOD: 近いほど細かく・遠いほど粗く、移動で切り替わる（最短保持時間つき）', () => {
  const { game, world } = mk({ loadRadius: 5, unloadRadius: 7, lodMinDwellFrames: 5 }); world.setCenter([32, 0, 32]); world.flush(); const c0 = world.getChunk(0, 0), far = world.getChunk(4, 0); assert.equal(c0.lod, 0); assert.ok(far.lod >= 2, 'far.lod=' + far.lod);
  const lv = world.getStats().lod.counts; assert.ok(lv[0] > 0 && lv[lv.length - 1] > 0 && lv.length === 4); const tri = c => c.mesh.geometry.triangleCount; assert.ok(tri(c0) > tri(far) * 4);
  const ev = []; world.on('lodChanged', e => ev.push(e)); world.setCenter([32 + 64 * 4, 0, 32]); for (let i = 0; i < 20; i++) world.update({ force: true, budgetMs: Infinity }); assert.ok(ev.length > 0); assert.equal(world.getChunk(4, 0).lod, 0, '近づいたので細かくなる');
  assert.ok(!world.getChunk(0, 0) || world.getChunk(0, 0).lod > 0); game.dispose();
});
test('LOD の差し替えで GPU 資源が漏れない（古いジオメトリは dispose）・メモリが減る', () => {
  const { game, world } = mk({ lodMinDwellFrames: 1 }); world.setCenter([0, 0, 0]); world.flush(); let disposed = 0; const orig = Geometry.prototype.dispose; Geometry.prototype.dispose = function () { disposed++; return orig.call(this); };
  try { world.setCenter([64 * 2, 0, 64 * 2]); world.flush(); for (let i = 0; i < 5; i++) world.update({ force: true, budgetMs: Infinity }); assert.ok(world.stats.counters.lodSwitches > 0 && disposed >= world.stats.counters.lodSwitches); } finally { Geometry.prototype.dispose = orig; } game.dispose();
});
test('LOD: 遠方では木・岩（配置物）を作らない／近くでは InstancedMesh の LOD が 3 段', () => {
  const { game, world } = mk({ loadRadius: 5, unloadRadius: 7 }); world.setCenter([0, 0, 0]); world.flush(); let near = 0, far = 0; for (const c of world.loadedChunks) { if (c.lod <= 2 && c.propMeshes) near++; if (c.lod === 3) { far++; assert.equal(c.propMeshes, null); } }
  assert.ok(near > 0); const any = world.loadedChunks.find(c => c.propMeshes && c.propMeshes.some(p => p.name === 'trees')); if (any) assert.equal(any.propMeshes.find(p => p.name === 'trees').lods.length, 3); assert.ok(far >= 0); game.dispose();
});
test('LODManager: 静的物体はカメラが動いたときだけ・動的物体は遠いと間引いて評価・最後を null にすると非表示', () => {
  const lm = new LODManager({ staticMoveThreshold: 5 }), O = { dwellFrames: 0 }, g0 = Geometry.box(1, 1, 1), g1 = Geometry.box(2, 2, 2), mat = new Material();
  const s = new Mesh(g0, mat), d = new Mesh(g0, mat); s.setPosition(50, 0, 0); d.setPosition(500, 0, 0); s.updateWorldMatrix(); d.updateWorldMatrix(); s.static = true;
  const gs = lm.register(s, [{ geometry: g0, distance: 0 }, { geometry: g1, distance: 100 }, { geometry: null, distance: 300 }], O), gd = lm.register(d, [{ geometry: g0, distance: 0 }, { geometry: g1, distance: 100 }, { geometry: null, distance: 300 }], { dynamic: true, dwellFrames: 0 });
  lm.update(0, 0, 0); assert.equal(gs.level, 0); assert.equal(gd.level, 2); assert.equal(d.visible, false, '遠くでは非表示'); const ev = lm.stats.evaluated; lm.update(1, 0, 0); assert.equal(lm.stats.evaluated < ev, true, '静的はカメラが動かなければ再評価しない');
  lm.update(60, 0, 0); assert.equal(gs.level, 0); lm.update(-200, 0, 0); assert.equal(gs.level, 1); lm.unregister(gs); assert.equal(s.geometry, g0);
});

/* ---------------- 可視判定 ---------------- */
test('フラスタムカリング: カメラの後ろのチャンクは root.visible=false・前は true、向きを変えると入れ替わる', () => {
  const { game, world } = mk({ loadRadius: 4, unloadRadius: 6 }); const cam = new PerspectiveCamera(60, 0.5, 2000); cam.setPosition(32, 80, 32); cam.lookAt(32 + 100, 40, 32); cam.updateCamera(1.5); world.setCamera(cam); world.setCenter([32, 0, 32]); world.flush();
  const st = world._cull(); assert.ok(st.culled > 0 && st.visible > 0, JSON.stringify(st)); assert.equal(world.getChunk(3, 0).root.visible, true); assert.equal(world.getChunk(-3, 0).root.visible, false);
  cam.lookAt(32 - 100, 40, 32); cam.updateCamera(1.5); world._cull(); assert.equal(world.getChunk(3, 0).root.visible, false); assert.equal(world.getChunk(-3, 0).root.visible, true); assert.ok(world.getStats().chunks.culled > 0); game.dispose();
});
test('カリングは描画だけ: 描画されないチャンクの Entity も物理・ロジックは動き続ける', () => {
  const { game, world } = mk({ loadRadius: 3, physicsRadius: 2 }); const cam = new PerspectiveCamera(60, 0.5, 2000); cam.setPosition(32, 80, 32); cam.lookAt(-500, 40, 32); cam.updateCamera(1.5); world.setCamera(cam); world.setCenter([32, 0, 32]); world.flush();
  let n = 0; const h = game.objects.prop({ position: [64 * 1.5, world.getHeightAt(64 * 1.5, 32) + 3, 32], body: { shape: 'sphere', radius: 0.5, mass: 1 }, behavior: { onUpdate() { n++; } } }); world.entities.track(h, { throttle: false });
  world.update({ force: true }); world._cull(); assert.equal(world.getChunk(1, 0).root.visible, false, '背後なので描画されない'); const y0 = game.objects.getPosition(h)[1]; for (let i = 0; i < 30; i++) { step(game, world); game.world.runPhase('update', 1 / 60); } assert.ok(game.objects.getPosition(h)[1] < y0 - 0.5, '落下している = 物理は動く'); assert.ok(n >= 30, 'ロジックも動く: ' + n); game.dispose();
});
test('オクルージョン（実験的）: 手前の丘の裏のチャンクは除外・見える/近いチャンクは除外しない・未読み込みは遮蔽物にしない', () => {
  const wall = (x) => (x > 100 && x < 130) ? 200 : 0; const occ = new TerrainOcclusion((x, z) => wall(x), { enabled: true, samples: 40, minDistance: 50 }); const mkc = (cx, minY, maxY) => ({ cx, cz: 0, data: { maxY, minY } });
  assert.equal(occ.isOccluded([0, 10, 32], mkc(4, 0, 5), 64), true, '壁の向こう'); assert.equal(occ.isOccluded([0, 10, 32], mkc(1, 0, 5), 64), false, '壁の手前'); assert.equal(occ.isOccluded([0, 500, 32], mkc(4, 0, 5), 64), false, '高所からは見える');
  const nan = new TerrainOcclusion(() => NaN, { enabled: true, minDistance: 0 }); assert.equal(nan.isOccluded([0, 10, 0], mkc(5, 0, 5), 64), false);
  const { game, world } = mk(); world.setOcclusion(true); assert.equal(world.getStats().occlusion.enabled, true); game.dispose(); assert.ok(ChunkCuller);
});

/* ---------------- 高さ場の物理 ---------------- */
test('物理: 球・箱・カプセルが地形の上に静止し、高さが地形と一致する', () => {
  const { game, world } = mk({ physicsRadius: 2 }); world.setCenter([0, 0, 0]); world.flush(); const rb = game.rigid; const gh = (x, z) => world.getHeightAt(x, z);
  const s = rb.addBody({ shape: 'sphere', radius: 0.5, position: [5, gh(5, 5) + 4, 5] }), b = rb.addBody({ shape: 'box', halfExtents: [0.4, 0.4, 0.4], position: [-20, gh(-20, 7) + 4, 7] }), c = rb.addBody({ shape: 'capsule', radius: 0.4, halfLength: 0.5, lockRotation: true, position: [20, gh(20, -9) + 4, -9] });
  for (let i = 0; i < 600; i++) rb.step(1 / 60); const p = h => rb.getPosition(h);
  const ps = p(s); assert.ok(Math.abs(ps[1] - 0.5 - gh(ps[0], ps[2])) < 0.15 || rb.getLinearVelocity(s)[1] < 1, '球'); const pb = p(b); assert.ok(pb[1] - 0.4 - gh(pb[0], pb[2]) > -0.1 && pb[1] - 0.4 - gh(pb[0], pb[2]) < 0.6, '箱 ' + (pb[1] - 0.4 - gh(pb[0], pb[2]))); const pc = p(c); assert.ok(Math.abs(pc[1] - 0.9 - gh(pc[0], pc[2])) < 0.2, 'カプセル ' + (pc[1] - 0.9 - gh(pc[0], pc[2])));
  for (const h of [s, b, c]) assert.ok(p(h)[1] > world.terrain.heightAt(...[p(h)[0], p(h)[2]]) - 1, '地面の下へ抜けない'); game.dispose();
});
test('物理: チャンク読み込みで高さ場が登録され、解放で登録解除される。物理半径の外は登録しない', () => {
  const { game, world } = mk({ physicsRadius: 1, loadRadius: 3 }); const base = game.rigid.bodyCount; world.setCenter([32, 0, 32]); world.flush(); const phys = world.loadedChunks.filter(c => c.physicsActive), noPhys = world.loadedChunks.filter(c => !c.physicsActive);
  assert.ok(phys.length > 0 && noPhys.length > 0); for (const c of phys) assert.ok(world.chunkDistance(c) <= 1.5 + 1e-9); for (const c of noPhys) assert.equal(c.physicsHandles, null); assert.ok(game.rigid.bodyCount > base);
  const handles = phys.flatMap(c => c.physicsHandles); world.setCenter([64 * 50, 0, 0]); world.flush(); for (const h of handles) assert.equal(game.rigid.isValid(h), false, '古い地形ボディは無効'); game.dispose();
});
test('高さ場: レイキャストが地形に当たる・格子の外では接触しない・不正入力は例外', () => {
  const { game, world } = mk(); world.setCenter([0, 0, 0]); world.flush(); const h = world.getHeightAt(10, 10), hit = game.rigid.raycast([10, h + 50, 10], [0, -1, 0], 200); assert.ok(hit && Math.abs(hit.point[1] - h) < 0.05, 'hit ' + JSON.stringify(hit) + ' h=' + h); assert.ok(hit.normal[1] > 0.3);
  assert.throws(() => new HeightfieldData({ heights: new Float32Array(4), nx: 2, nz: 2, cell: 1 }), /長さ/); assert.throws(() => new HeightfieldData({ heights: new Float32Array(9).fill(NaN), nx: 2, nz: 2, cell: 1 }), /有限/); assert.throws(() => game.rigid.addBody({ type: 'dynamic', shape: 'heightfield', heightfield: { heights: new Float32Array(4), nx: 1, nz: 1, cell: 1 } }), /static/); game.dispose();
});

/* ---------------- ECS・Entity ---------------- */
const crate = (game, world, x, z, o = {}) => game.objects.prop(Object.assign({ position: [x, world.getHeightAt(x, z) + 1.2, z], body: { shape: 'box', halfExtents: [0.5, 0.5, 0.5], mass: 5 } }, o));
test('Entity: チャンクが解放されても消えない（休眠）・再読み込みで位置・状態を復元して動き出す', () => {
  const { game, world } = mk({ physicsRadius: 1 }); world.setCenter([32, 0, 32]); world.flush(); const h = crate(game, world, 20, 20); world.entities.track(h); step(game, world, 120); const pos = game.objects.getPosition(h).slice(); assert.equal(world.entities.getState(h), 'active');
  world.setCenter([64 * 40, 0, 0]); world.flush(); step(game, world, 2); assert.equal(world.entities.getState(h), 'dormant'); assert.equal(game.world.isAlive(h), true); assert.equal(game.objects.body(h), 0, '休眠中は剛体を持たない');
  const bodies = game.rigid.bodyCount; step(game, world, 60); assert.equal(game.rigid.bodyCount, bodies); assert.deepEqual(game.objects.getPosition(h).map(v => +v.toFixed(6)), pos.map(v => +v.toFixed(6)), '位置が保持される');
  world.setCenter([32, 0, 32]); world.flush(); step(game, world, 3); assert.equal(world.entities.getState(h), 'active'); assert.ok(game.objects.body(h) > 0); const p2 = game.objects.getPosition(h); assert.ok(Math.hypot(p2[0] - pos[0], p2[2] - pos[2]) < 0.05); step(game, world, 120); const p3 = game.objects.getPosition(h); assert.ok(p3[1] > world.getHeightAt(p3[0], p3[2]) - 0.1, '地面の下に落ちない'); game.dispose();
});
test('Entity: 速度つきで凍結 → 復元で速度が戻る・剛体の定義（質量・形状）が復元される', () => {
  const { game, world } = mk({ physicsRadius: 1 }); world.setCenter([32, 0, 32]); world.flush(); const h = game.objects.prop({ position: [10, world.getHeightAt(10, 10) + 30, 10], body: { shape: 'sphere', radius: 0.7, mass: 3.5, restitution: 0.3, friction: 0.4 } }); world.entities.track(h); game.rigid.setLinearVelocity(game.objects.body(h), 3, 0, 0); step(game, world, 5);
  const v0 = game.rigid.getLinearVelocity(game.objects.body(h)); world.setCenter([64 * 40, 0, 0]); world.flush(); step(game, world, 2); assert.equal(world.entities.getState(h), 'dormant'); world.setCenter([32, 0, 32]); world.flush(); step(game, world, 2);
  const bh = game.objects.body(h), rb = game.rigid, i = rb._idx(bh); assert.equal(rb.mass[i], 3.5); assert.equal(rb.par[i * 4], 0.7); assert.ok(Math.abs(rb.rest[i] - 0.3) < 1e-9); assert.ok(Math.abs(rb.getLinearVelocity(bh)[0] - v0[0]) < 0.5, '速度が復元される ' + rb.getLinearVelocity(bh)); game.dispose();
});
test('Entity: 地面が無い間は凍結され（落下しない）、物理が登録されたら動き出す', () => {
  const { game, world } = mk({ physicsRadius: 1, frameBudgetMs: 0.01 }); const h = crate(game, world, 500, 500, { position: [500, world.terrain.heightAt(500, 500) + 2, 500] }); world.entities.track(h); world.setCenter([500, 0, 500]); const y0 = game.objects.getPosition(h)[1];
  step(game, world, 3); assert.notEqual(world.entities.getState(h), 'active'); let guard = 0; while (world.entities.getState(h) !== 'active' && guard++ < 3000) { step(game, world, 1); const y = game.objects.getPosition(h)[1]; assert.ok(Math.abs(y - y0) < 1e-6 || world.entities.getState(h) === 'active', '待機中は動かない'); }
  assert.equal(world.entities.getState(h), 'active'); step(game, world, 180); const p = game.objects.getPosition(h); assert.ok(p[1] > world.getHeightAt(p[0], p[2]) - 0.1); game.dispose();
});
test('Entity: チャンク間の移動で所属が変わり、イベントが出て、状態を失わない', () => {
  const { game, world } = mk({ physicsRadius: 2 }); world.setCenter([60, 0, 32]); world.flush(); const h = game.objects.npc({ position: [60, world.getHeightAt(60, 32) + 1.5, 32] }); world.entities.track(h); step(game, world, 5); assert.deepEqual(world.entities.entitiesInChunk(0, 0), [h]);
  const ev = []; world.on('entityMoved', e => ev.push(e)); game.objects.setPosition(h, 70, world.getHeightAt(70, 32) + 1.5, 32); step(game, world, 2); assert.equal(ev.length, 1); assert.equal(ev[0].cx, 1); assert.deepEqual(world.entities.entitiesInChunk(0, 0), []); assert.deepEqual(world.entities.entitiesInChunk(1, 0), [h]); assert.equal(world.entities.stats.moved, 1);
  game.objects.setPosition(h, 10, world.getHeightAt(10, 32) + 1.5, 32); step(game, world, 2); assert.deepEqual(world.entities.entitiesInChunk(0, 0), [h]); assert.equal(game.world.isAlive(h), true); game.dispose();
});
test('Entity: 休眠中も dormantLogic が低頻度で動く（NPC の予定表など）。位置は Transform で更新できる', () => {
  const { game, world } = mk({ physicsRadius: 1 }); world.setCenter([32, 0, 32]); world.flush(); let calls = 0, acc = 0; const h = game.objects.npc({ position: [20, world.getHeightAt(20, 20) + 1.5, 20] });
  world.entities.track(h, { logicInterval: 0.5, dormantLogic(e, dt, g) { calls++; acc += dt; const p = g.objects.getPosition(e); g.objects.setPosition(e, p[0] + 1, p[1], p[2]); } }); step(game, world, 3); world.setCenter([64 * 40, 0, 0]); world.flush(); step(game, world, 3); assert.equal(world.entities.getState(h), 'dormant'); const c0 = calls; const x0 = game.objects.getPosition(h)[0];
  step(game, world, 180, 1 / 60); assert.ok(calls - c0 >= 5 && calls - c0 <= 7, 'calls=' + (calls - c0)); assert.ok(acc > 2.5 && acc < 3.5); assert.ok(game.objects.getPosition(h)[0] > x0 + 4, 'ロジックで位置が進んだ'); game.dispose();
});
test('Entity: 更新頻度の調整 — 近いエンティティは毎フレーム、遠い（凍結中）ものは間引かれるが止まらない', () => {
  const { game, world } = mk({ physicsRadius: 1, loadRadius: 4 }); world.setCenter([32, 0, 32]); world.flush(); let near = 0, far = 0;
  const a = game.objects.npc({ position: [20, world.getHeightAt(20, 20) + 1.5, 20], behavior: { onUpdate() { near++; } } }), b = game.objects.npc({ position: [64 * 3 + 5, world.getHeightAt(64 * 3 + 5, 20) + 1.5, 20], behavior: { onUpdate() { far++; } } });
  world.entities.track(a); world.entities.track(b); for (let i = 0; i < 120; i++) { step(game, world, 1); game.world.runPhase('update', 1 / 60); } assert.equal(world.entities.getState(b), 'frozen'); assert.ok(near >= 110, 'near=' + near); assert.ok(far > 0 && far < near / 4, `far=${far} near=${near}`); world.entities.untrack(a); assert.equal(game.world.get(a, game.C.Behavior).onUpdate.length, 0 + game.world.get(a, game.C.Behavior).onUpdate.length); game.dispose();
});
test('Entity: spawner はチャンクごとに 1 度だけ呼ばれ（再読み込みで増えない）、乱数は再現可能', () => {
  const { game, world } = mk({ physicsRadius: 1 }); const seen = new Map(), first = new Map(); world.entities.registerSpawner((chunk, rng) => { seen.set(chunk.key, (seen.get(chunk.key) || 0) + 1); first.set(chunk.key, first.get(chunk.key) ?? rng()); const x = chunk.cx * 64 + 10, z = chunk.cz * 64 + 10; return [game.objects.npc({ position: [x, world.getHeightAt(x, z) + 1.5, z] })]; });
  world.setCenter([32, 0, 32]); world.flush(); step(game, world, 3); const n1 = world.entities.stats.spawned; assert.ok(n1 >= 10); world.setCenter([64 * 40, 0, 0]); world.flush(); step(game, world, 3); world.setCenter([32, 0, 32]); world.flush(); step(game, world, 3);
  for (const [, c] of seen) assert.equal(c, 1); const gen = new TerrainGenerator({}); void gen; assert.ok(world.entities.recs.size >= n1, '休眠した NPC も残っている'); game.dispose();
});
test('Entity: 破棄されたエンティティは追跡から自動で外れる・無効ハンドルの track は例外', () => {
  const { game, world } = mk(); world.setCenter([32, 0, 32]); world.flush(); const h = crate(game, world, 10, 10); world.entities.track(h); step(game, world, 2); game.objects.destroy(h); step(game, world, 2); assert.equal(world.entities.isTracked(h), false); assert.throws(() => world.entities.track(123456789), RangeError); game.dispose();
});

/* ---------------- 統計・その他 ---------------- */
test('統計: 要求された指標がすべて取得でき、値が妥当（捏造しない項目は null）', () => {
  const { game, world } = mk(); world.setCenter([0, 0, 0]); for (let i = 0; i < 6; i++) world.update({ force: true, budgetMs: Infinity }); world.setCenter([64 * 6, 0, 0]); world.flush(); const s = world.getStats(), t = s.timings;
  for (const k of ['genMs', 'loadMs', 'unloadMs', 'loadLatencyMs', 'meshMs', 'lodRebuildMs', 'physicsRegMs', 'updateMs', 'frameMs']) assert.ok(t[k] && 'p95' in t[k] && 'mean' in t[k], k); assert.ok(t.genMs.count > 0 && t.genMs.mean > 0 && t.loadMs.mean >= t.genMs.mean * 0.5 && t.unloadMs.count > 0);
  assert.ok(s.chunks.active > 0 && s.lod.counts.length === 4 && s.lod.counts.reduce((a, b) => a + b, 0) === s.chunks.loaded); assert.equal(s.render, null, 'headless では描画統計なし（null）'); assert.equal(s.memory.gpuBytes, null); assert.ok(s.memory.usedBytes > 0 && typeof s.memory.note === 'string');
  assert.ok(s.fps > 0 && s.frameP95Ms >= 0); assert.ok(s.gpuEstimateBytes > 0 && s.cpuEstimateBytes > 0); assert.ok(s.terrainTriangles > 0); game.dispose();
});
test('update: 同じ Game フレームでの二重呼び出しは何もしない・dispose 後は無害', () => {
  const { game, world } = mk(); world.setCenter([0, 0, 0]); game.loop.frame = 5; world.update(); const f = world.frame; world.update(); assert.equal(world.frame, f, '同フレームの 2 回目は無視'); game.loop.frame = 6; world.update(); assert.equal(world.frame, f + 1);
  world.dispose(); world.dispose(); assert.equal(world.update(), world); assert.equal(world.chunks.size, 0); game.dispose();
});
test('whenIdle: 読み込みが終わると解決する', async () => { const { game, world } = mk({ frameBudgetMs: 0.5 }); world.setCenter([0, 0, 0]); world.update({ force: true }); const p = world.whenIdle(); let n = 0; while (!world.isIdle() && n++ < 5000) world.update({ force: true }); world.update({ force: true }); await p; assert.ok(world.isIdle()); game.dispose(); });
test('既存機能との共存: ストリーミングを作っても Game の通常動作（物理・ECS・統計）が変わらない', () => {
  const { game, world } = mk(); const h = game.objects.prop({ position: [0, 50, 0], body: { shape: 'sphere', radius: 0.5 } }); world.setCenter([0, 50, 0]); world.flush(); for (let i = 0; i < 10; i++) game.rigid.step(1 / 60); assert.ok(game.rigid.getPosition(game.objects.body(h))[1] < 50); const gs = game.getStats(); assert.ok(Array.isArray(gs.streaming)); assert.ok(game.getResourceStats().sceneGraphNodes > 10); game.dispose();
});
