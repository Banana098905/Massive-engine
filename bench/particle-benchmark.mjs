/*
 * GPU Particle ベンチマーク（ブラウザ / WebGPU 必須）。
 *
 * CPU 参照（WGSL update の JS ミラー）と GPU Compute を、
 * 同じ初期バッファ・同じ dt・同じステップ数・同じ重力/抵抗で比較する。
 *
 * 計測の種類を混同しない:
 *  - cpuUpdateMs      : JS ミラーの更新時間（CPU、描画なし）
 *  - gpuUpdateWallMs  : dispatch + submit + onSubmittedWorkDone までの CPU 壁時計（GPU 待ちを含む）
 *  - gpuTimestampMs   : GPU timestamp query（timestamp-query が使える場合のみ。実際の GPU 時間）
 *  - renderMs         : RenderPass のエンコード + submit + 完了待ち（CPU 壁時計）
 *  - frameMs          : rAF のフレーム時間（vsync を含む。engine.stats）
 */
import { stepParticlesCPU } from '../src/gpu-particles.js';

export const PARTICLE_BENCH_COUNTS = Object.freeze([1024, 4096, 16384, 50000, 100000]);
export const PARTICLE_BENCH_STEPS = 30;

/** 同一初期状態を作る（80-byte Particle 構造）。 */
export function makeInitialParticles(count) {
  const bytes = new Uint8Array(count * 80), f = new Float32Array(bytes.buffer), u = new Uint32Array(bytes.buffer);
  let s = 123456789 >>> 0;
  const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  for (let i = 0; i < count; i++) {
    const o = i * 20;
    f[o] = (rnd() - 0.5) * 4; f[o + 1] = (rnd() - 0.5) * 4; f[o + 2] = (rnd() - 0.5) * 4;
    f[o + 3] = 100; f[o + 7] = 100;
    f[o + 4] = (rnd() - 0.5) * 2; f[o + 5] = (rnd() - 0.5) * 2; f[o + 6] = (rnd() - 0.5) * 2;
    f[o + 11] = 0.1;
    f[o + 12] = 1; f[o + 13] = 0.6; f[o + 14] = 0.2; f[o + 15] = 1;
    u[o + 18] = 1;
  }
  return bytes;
}

const wait = ms => new Promise(r => setTimeout(r, ms));
const settle = async device => { if (device.queue.onSubmittedWorkDone) await device.queue.onSubmittedWorkDone(); };

export async function runParticleBenchmark(ME, { engine, counts = PARTICLE_BENCH_COUNTS, steps = PARTICLE_BENCH_STEPS, dt = 1 / 60 } = {}) {
  const backend = engine.renderer, device = backend.device, simCfg = { gravity: [0, -9.81, 0], drag: 0.1, maxDelta: dt };
  engine.stop();
  const results = [];
  for (const count of counts) {
    const sys = await engine.particles.create({ maxParticles: count, emitter: { emissionRate: 0, lifetime: [1000, 1000], speed: [0, 0] }, simulation: simCfg });
    sys.play();
    const initial = makeInitialParticles(count);
    sys.uploadParticles(initial);
    const cpu = initial.slice();
    const cpuOpts = { gravity: simCfg.gravity, drag: simCfg.drag };
    // ウォームアップ（JIT / パイプライン）
    stepParticlesCPU(cpu, count, dt, cpuOpts); sys.update(dt); await settle(device);
    // CPU
    const t0 = performance.now();
    for (let i = 0; i < steps; i++) stepParticlesCPU(cpu, count, dt, cpuOpts);
    const cpuUpdateMs = (performance.now() - t0) / steps;
    // GPU（CPU 壁時計 + GPU 待ち）
    const t1 = performance.now();
    for (let i = 0; i < steps; i++) sys.update(dt);
    await settle(device);
    const gpuUpdateWallMs = (performance.now() - t1) / steps;
    // GPU timestamp（あれば）
    let gpuTimestampMs = null;
    if (sys.enableGpuTiming()) {
      const repeat = 10;
      sys.update(dt, { repeat, timestamps: true });
      await settle(device);
      const ms = await sys.readGpuTimeMs();
      if (ms !== null && ms > 0) gpuTimestampMs = ms / repeat;
    }
    // 一致確認: 同じ初期状態から同じステップ数だけ進めた CPU と GPU を比較
    sys.uploadParticles(initial);
    const cpu2 = initial.slice();
    const checkSteps = 10;
    for (let i = 0; i < checkSteps; i++) { stepParticlesCPU(cpu2, count, dt, cpuOpts); sys.update(dt); }
    await settle(device);
    const gpuBytes = await sys.readParticles();
    const cf = new Float32Array(cpu2.buffer), gf = new Float32Array(gpuBytes.buffer);
    let maxErr = 0, mismatched = 0;
    for (let i = 0; i < count; i++) {
      const o = i * 20;
      let err = 0;
      for (const k of [0, 1, 2, 4, 5, 6]) err = Math.max(err, Math.abs(cf[o + k] - gf[o + k]));
      maxErr = Math.max(maxErr, err);
      if (err > 1e-3) mismatched++;
    }
    // 描画（CPU 壁時計）
    const t2 = performance.now();
    for (let i = 0; i < 10; i++) backend.render(engine.scene, engine.camera, { time: i * dt });
    await settle(device);
    const renderMs = (performance.now() - t2) / 10;
    // フレーム時間（rAF / vsync 込み）
    engine.start(); await wait(700); const frameMs = engine.getStats().frameMs; engine.stop();
    results.push({
      count, steps, dt,
      workgroupSize: sys.simulation.stats.workgroupSize, workgroups: sys.simulation.stats.workgroups,
      cpuUpdateMs: +cpuUpdateMs.toFixed(4), gpuUpdateWallMs: +gpuUpdateWallMs.toFixed(4),
      gpuTimestampMs: gpuTimestampMs === null ? null : +gpuTimestampMs.toFixed(4),
      renderMs: +renderMs.toFixed(4), frameMs: +frameMs.toFixed(2),
      initialUploadBytes: count * 80, perFrameUploadBytes: 192 + 112, readbackBytes: count * 80 + (gpuTimestampMs !== null ? 16 : 0),
      gpuMemoryBytes: sys.bufferBytes, cpuMemoryBytes: cpu.byteLength,
      parityMaxError: +maxErr.toFixed(6), parityMismatched: mismatched, parityOk: mismatched === 0,
      speedupWall: cpuUpdateMs > 0 ? +(cpuUpdateMs / gpuUpdateWallMs).toFixed(2) : null,
      speedupTimestamp: gpuTimestampMs ? +(cpuUpdateMs / gpuTimestampMs).toFixed(2) : null
    });
    sys.dispose();
  }
  const caps = backend.capabilities || {};
  return {
    when: new Date().toISOString(), kind: 'gpu-particle-benchmark',
    adapter: caps.adapterInfo || null, backend: engine.backendName,
    note: '機能ベンチ。gpuUpdateWallMs は CPU 壁時計（GPU 待ち込み）で、gpuTimestampMs とは別物。frameMs は vsync 込み。',
    counts, results
  };
}
