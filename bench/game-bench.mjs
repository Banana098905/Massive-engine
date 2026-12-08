// Game Runtime Core ベンチマーク（Node・headless・描画なし）。実行: node --expose-gc bench/game-bench.mjs [--quick]
// 値はこの実行環境での実測。他の環境では異なる。結果は bench/results/game-v1.3-node.json に保存される。
import { writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import { Game, GameWorld } from '../src/index.js';
import { Node } from '../src/node.js';
const quick = process.argv.includes('--quick'); const gc = globalThis.gc || (() => {});
const now = () => performance.now();
const stats = a => { const s = Float64Array.from(a).sort(); const p = q => s[Math.min(s.length - 1, Math.ceil(s.length * q) - 1)]; return { median: p(0.5), p95: p(0.95), min: s[0], max: s[s.length - 1], mean: a.reduce((x, y) => x + y, 0) / a.length }; };
const round = o => JSON.parse(JSON.stringify(o, (k, v) => typeof v === 'number' ? Math.round(v * 1000) / 1000 : v));
const out = { when: new Date().toISOString(), node: process.version, cpu: os.cpus()[0].model + ' x' + os.cpus().length, quick, results: {} };
const log = (name, v) => { out.results[name] = round(v); console.log(name.padEnd(46), JSON.stringify(round(v))); };

/* 1. ECS 一括更新（SoA + 疎集合クエリ）と、素朴な「オブジェクト配列」実装の比較 */
for (const N of quick ? [1000, 100000] : [1000, 10000, 100000, 500000]) {
  const w = new GameWorld({ capacity: N }); const P = w.defineComponent('P', { x: 0, y: 0, z: 0, vx: 1, vy: 2, vz: 3 }), H = w.defineComponent('H', { hp: { type: 'i32', default: 10 } });
  for (let i = 0; i < N; i++) w.create({ components: { P: null, H: null } });
  w.addSystem({ name: 'move', phase: 'update', query: [P], update(dt, q) { const x = P.x, y = P.y, z = P.z, vx = P.vx, vy = P.vy, vz = P.vz; for (let k = 0; k < q.count; k++) { const i = q.dense[k]; x[i] += vx[i] * dt; y[i] += vy[i] * dt; z[i] += vz[i] * dt; } } });
  w.addSystem({ name: 'hp', phase: 'update', query: [H], update(dt, q) { const h = H.hp; for (let k = 0; k < q.count; k++) { const i = q.dense[k]; if (h[i] > 0) h[i] -= 0; } } });
  const objs = Array.from({ length: N }, () => ({ x: 0, y: 0, z: 0, vx: 1, vy: 2, vz: 3, hp: 10 }));
  const frames = N >= 500000 ? 40 : 120, t = [], tb = []; for (let i = 0; i < 20; i++) { w.runPhase('update', 1 / 60); for (const o of objs) { o.x += o.vx / 60; } }
  for (let f = 0; f < frames; f++) { const a = now(); w.runPhase('update', 1 / 60); t.push(now() - a); }
  for (let f = 0; f < frames; f++) { const a = now(); const dt = 1 / 60; for (let i = 0; i < objs.length; i++) { const o = objs[i]; o.x += o.vx * dt; o.y += o.vy * dt; o.z += o.vz * dt; if (o.hp > 0) o.hp -= 0; } tb.push(now() - a); }
  log('ecs.update.' + N, { ecsMs: stats(t), plainObjectsMs: stats(tb), perEntityNs: stats(t).median * 1e6 / N });
}

/* 2. 確保量: 更新ループ中のヒープ増加（GC 強制後） */
{
  const N = 100000, w = new GameWorld({ capacity: N }); const P = w.defineComponent('P', { x: 0, v: 1 }); for (let i = 0; i < N; i++) w.create({ components: { P: null } });
  w.addSystem({ name: 'm', phase: 'update', query: [P], update(dt, q) { const x = P.x, v = P.v; for (let k = 0; k < q.count; k++) { const i = q.dense[k]; x[i] += v[i] * dt; } } });
  for (let i = 0; i < 50; i++) w.runPhase('update', 1 / 60); gc(); const h0 = process.memoryUsage().heapUsed; for (let i = 0; i < 1000; i++) w.runPhase('update', 1 / 60); gc(); const dh = process.memoryUsage().heapUsed - h0;
  log('ecs.alloc.100k.1000frames', { heapGrowthBytes: dh, ecsArrayMB: w.memoryBytes() / 1048576, gcExposed: !!globalThis.gc });
}

/* 3. 生成・破棄とプール */
{
  const N = quick ? 50000 : 200000, w = new GameWorld({ capacity: 1024 }); const P = w.defineComponent('P', { x: 0, y: 0 }), O = w.defineComponent('O', { object: true, create: () => ({ a: 0 }), reset: o => { o.a = 0; } }); w.definePrefab('b', { components: { P: null, O: null }, tags: ['b'] });
  const hs = new Array(N); let a = now(); for (let i = 0; i < N; i++) hs[i] = w.spawn('b'); const tCreate = now() - a; a = now(); for (let i = 0; i < N; i++) w.destroy(hs[i]); const tDestroy = now() - a;
  const pool = w.createPool('b', { initial: 1000 }); const ops = N * 5; a = now(); for (let i = 0; i < ops; i += 1000) { for (let k = 0; k < 1000; k++) hs[k] = pool.acquire(); for (let k = 0; k < 1000; k++) pool.release(hs[k]); } const tPool = now() - a;
  a = now(); for (let i = 0; i < ops; i += 1000) { for (let k = 0; k < 1000; k++) hs[k] = w.spawn('b'); for (let k = 0; k < 1000; k++) w.destroy(hs[k]); } const tSpawn = now() - a;
  log('ecs.lifecycle', { createPerSec: N / tCreate * 1000, destroyPerSec: N / tDestroy * 1000, poolCyclesPerSec: ops / tPool * 1000, spawnDestroyCyclesPerSec: ops / tSpawn * 1000, poolCreatedTotal: pool.created, poolSpeedup: tSpawn / tPool });
}

/* 4. ゲームループ全体（headless）: 剛体 N 個 + エンティティ。手動クロックで 60Hz 600 フレーム */
for (const N of quick ? [100, 1000] : [100, 500, 1000, 2000]) {
  let ts = 0, cb = null; const sched = { request: f => { cb = f; return 1; }, cancel: () => { cb = null; }, now: () => performance.now() };
  const g = new Game({ scheduler: sched, document: null, physics: { onWarning: () => {} }, input: false }); g.rigid.addBody({ type: 'static', shape: 'box', halfExtents: [40, 0.5, 40], position: [0, -0.5, 0] });
  for (let i = 0; i < N; i++) g.objects.prop({ node: new Node(), position: [(i % 20) * 1.1 - 11, 0.5 + Math.floor(i / 400) * 1.1 + (Math.floor(i / 20) % 20) * 1.1, (Math.floor(i / 20) % 20) * 0.0 + (i % 3) * 0.2], body: { shape: i % 2 ? 'sphere' : 'box', halfExtents: [0.5, 0.5, 0.5], radius: 0.5 } });
  g.start(); const fr = 600, cpu = [], fixed = [], steps = []; for (let f = 0; f < fr; f++) { ts += 1000 / 60; const f0 = cb; cb = null; f0(ts); if (f > 60) { cpu.push(g.loop.stats.cpuMs); fixed.push(g.loop.stats.fixedMs); steps.push(g.loop.stats.fixedSteps); } }
  const st = g.getStats(); log('loop.headless.bodies.' + N, { cpuMs: stats(cpu), fixedMs: stats(fixed), avgFixedStepsPerFrame: steps.reduce((x, y) => x + y, 0) / steps.length, activeBodies: st.physics.active, sleeping: st.physics.sleeping, droppedTime: st.droppedTime, frameBudgetUsedMedian: stats(cpu).median / (1000 / 60) }); g.dispose();
}

/* 5. シーン切り替え時間（解放 + 生成）。オブジェクト 500 個 */
{
  const g = new Game({ document: null, input: false, physics: { onWarning: () => {} } }); const mk = () => ({ onEnter(ctx) { ctx.addBody({ type: 'static', shape: 'box', halfExtents: [20, 0.5, 20], position: [0, -0.5, 0] }); for (let i = 0; i < 500; i++) ctx.spawn({ node: new Node(), position: [(i % 20) - 10, 1 + (i / 20 | 0) * 0.3, 0], body: { shape: 'sphere', radius: 0.3 } }); } });
  g.scenes.register('a', mk()); g.scenes.register('b', mk()); await g.scenes.load('a'); const t = [], n = quick ? 10 : 40;
  for (let i = 0; i < n; i++) { const a = now(); await g.scenes.load(i % 2 ? 'a' : 'b'); t.push(now() - a); } const r = g.getResourceStats();
  log('scene.switch.500objects', { switchMs: stats(t), remainingBodies: r.rigidBodies, remainingEntities: r.entities, remainingNodes: r.sceneGraphNodes }); g.dispose();
}
mkdirSync(new URL('./results/', import.meta.url), { recursive: true }); writeFileSync(new URL('./results/game-v1.3-node.json', import.meta.url), JSON.stringify(out, null, 2));
console.log('\n保存: bench/results/game-v1.3-node.json');
