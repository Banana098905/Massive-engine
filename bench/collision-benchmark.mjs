/*
 * Collision Detection ベンチマーク（ブラウザ / WebGPU）。
 *
 * 同じ初期状態で Broad Phase 方式（SAP / Spatial Hash / BVH）と GPU Broad Phase を比較する。
 * 各方式の前に state を復元するので、入力条件は同一。Narrow Phase / Solver は CPU 共通。
 * GPU 時間は timestamp ではなく CPU 壁時計（encode + submit + pair readback）で、区別して記録する。
 */
export const COLLISION_BENCH_COUNTS = Object.freeze([100, 1000, 10000, 50000]);

export async function runCollisionBenchmark(ME, { engine, counts = COLLISION_BENCH_COUNTS } = {}) {
  engine.stop();
  const results = [];
  for (const count of counts) {
    const w = await engine.gpuPhysics.create({ maxBodies: count, mode: 'cpu', ground: false, collision: true, gpuCollision: true, maxPairs: 1 << 20 });
    const side = Math.max(1, Math.round(Math.cbrt(count))), span = side * 1.4;
    let seed = 12345; const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < count; i++) w.addRigidBody({ position: [rnd() * span - span / 2, rnd() * span - span / 2, rnd() * span - span / 2], radius: 0.5, mass: 1 });
    const snapshot = w.cpuState.slice(0, count * ME.GPU_PHYSICS_FLOATS);
    const row = { count, memoryBytes: w.stats.bufferBytes };
    for (const mode of ['sap', 'hash', 'bvh']) {
      w.cpuState.set(snapshot);
      const t = performance.now();
      const st = w.collisionSolver.solve(w.cpuState, count, 1 / 60, { broadphase: mode, groundY: null });
      row[mode] = { totalMs: +(performance.now() - t).toFixed(2), broadMs: +st.broadphaseMs.toFixed(2), narrowMs: +st.narrowphaseMs.toFixed(2), pairMs: +(st.broadphaseMs + st.narrowphaseMs).toFixed(2), pairs: st.pairs, contacts: st.contacts };
    }
    if (w.gpuBroadphase) {
      w.cpuState.set(snapshot); w._stateDirty = true; w.uploadState();
      const t = performance.now();
      const enc = engine.renderer.device.createCommandEncoder();
      w.gpuBroadphase.encode(enc, count);
      engine.renderer.device.queue.submit([enc.finish()]);
      const gs = await w.gpuBroadphase.readStats();
      const pairs = await w.gpuBroadphase.readPairs();
      row.gpu = { totalMs: +(performance.now() - t).toFixed(2), pairs: pairs.count, rawPairs: pairs.rawCount, overflowCells: gs.overflowCells, overflowPairs: gs.overflowPairs, inserts: gs.inserts, memoryBytes: w.gpuBroadphase.bytes };
    }
    row.matchSapHash = row.sap && row.hash ? row.sap.pairs <= row.hash.pairs : null;
    w.dispose();
    results.push(row);
  }
  const caps = engine.renderer.capabilities || {};
  return {
    when: new Date().toISOString(), kind: 'gpu-collision-detection-benchmark', backend: engine.backendName, adapter: caps.adapterInfo || null,
    note: 'GPU の totalMs は encode + submit + pair readback の CPU 壁時計（timestamp ではない）。SAP/Hash/BVH は CPU 時間。Narrow Phase / Solver は全方式で CPU 共通。',
    results
  };
}
