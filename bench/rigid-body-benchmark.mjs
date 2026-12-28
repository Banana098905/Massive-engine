/*
 * GPU Rigid Body ベンチマーク（ブラウザ / WebGPU）。
 *
 * 同じ Body 数・同じ初期配置で
 *   GPU Hybrid（GPU 積分 + CPU Collision/Constraint + readback）
 *   CPU（積分 + Collision/Constraint）
 * を比較する。GPU timestamp は積分 Compute の実 GPU 時間で、frame 時間とは別物。
 */
export const RIGID_BODY_BENCH_COUNTS = Object.freeze([100, 1000, 10000, 50000]);

export async function runRigidBodyBenchmark(ME, { engine, counts = RIGID_BODY_BENCH_COUNTS, frames = 2 } = {}) {
  engine.stop();
  engine.camera.setPosition(0, 10, 30); engine.camera.lookAt(0, 0, 0);
  const results = [];
  for (const count of counts) {
    const run = async mode => {
      const w = await engine.gpuPhysics.create({ maxBodies: count, mode, autoGpuThreshold: 1, collision: true, ground: true, groundY: 0, restitution: 0.2, friction: 0.5, solverIterations: 2, fixedTimeStep: 1 / 60, maxSubSteps: 1 });
      const side = Math.max(1, Math.round(Math.sqrt(count)));
      for (let i = 0; i < count; i++) w.addRigidBody({ position: [(i % side) * 0.8 - side * 0.4, 1 + Math.floor(i / side) * 0.8, ((i * 37) % 100) / 100 * 10 - 5], radius: 0.35, mass: 1 });
      await w.stepAsync(1 / 60);
      const t0 = performance.now();
      for (let i = 0; i < frames; i++) await w.stepAsync(1 / 60);
      const frameMs = (performance.now() - t0) / frames;
      const gpuMs = mode === 'gpu' ? await w.readTiming() : null;
      const state = await w.readState();
      let minY = Infinity, nan = 0;
      for (let i = 0; i < count; i++) { const y = state[i * ME.GPU_PHYSICS_FLOATS + 1]; if (!Number.isFinite(y)) nan++; minY = Math.min(minY, y); }
      const out = { mode, frameMs: +frameMs.toFixed(3), gpuTimestampMs: gpuMs === null ? null : +gpuMs.toFixed(4), cpuIntegrateMs: +w.stats.lastCpuMs.toFixed(3), cpuSolveMs: +w.stats.lastSolveMs.toFixed(3), readbackMs: +(w.stats.lastReadbackMs || 0).toFixed(3), contacts: w.stats.contacts, pairs: w.stats.pairs, tick: w.tick, minY: +minY.toFixed(3), nonFinite: nan, memoryBytes: w.stats.bufferBytes };
      w.dispose();
      return out;
    };
    const gpu = await run('gpu');
    const cpu = await run('cpu');
    results.push({ count, gpu, cpu, speedupCpuOverGpu: +(cpu.frameMs / gpu.frameMs).toFixed(2) });
  }
  const caps = engine.renderer.capabilities || {};
  return {
    when: new Date().toISOString(), kind: 'gpu-rigid-body-benchmark', backend: engine.backendName, adapter: caps.adapterInfo || null,
    note: 'GPU Hybrid の frameMs は GPU 積分 + CPU Collision/Constraint + readback/upload を含む。gpuTimestampMs は積分 Compute のみ。CPU は積分 + Solver。',
    results
  };
}
