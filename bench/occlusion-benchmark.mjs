/*
 * Occlusion Culling ベンチマーク（ブラウザ / WebGPU）。
 *
 * 同一 Scene・同一 Camera・同一 InstancedMesh で:
 *   Culling OFF / Frustum のみ / Frustum + Occlusion
 * を比較し、さらに GPU が作った HZB level 0 を読み戻して
 *   CPU HZB 構築時間 / CPU Occlusion 判定時間
 * を同じデータで計測する。
 *
 * GPU timestamp は Compute の実 GPU 時間、CPU 値は JS 実行時間、readback は mapAsync 待ちで別物。
 */
export const OCCLUSION_BENCH_COUNTS = Object.freeze([1024, 4096, 16384, 65536, 100000]);

const settle = async device => { if (device.queue.onSubmittedWorkDone) await device.queue.onSubmittedWorkDone(); };

function buildScene(ME, engine, count) {
  const mesh = new ME.InstancedMesh(ME.Geometry.box(0.5, 0.5, 0.5), new ME.Material({ color: 0x66ccff }), { count });
  const side = Math.max(1, Math.round(Math.cbrt(count)));
  for (let i = 0; i < count; i++) {
    const x = (i % side) / Math.max(1, side - 1) - 0.5, y = (Math.floor(i / side) % side) / Math.max(1, side - 1) - 0.5, z = (Math.floor(i / (side * side)) % side) / Math.max(1, side - 1) - 0.5;
    mesh.setPositionAt(i, x * 90, y * 60, z * 90);
  }
  engine.add(mesh);
  return mesh;
}

export async function runOcclusionBenchmark(ME, { engine, counts = OCCLUSION_BENCH_COUNTS, frames = 5 } = {}) {
  const backend = engine.renderer, device = backend.device;
  engine.stop();
  engine.camera.setPosition(55, 35, 55); engine.camera.lookAt(0, 0, 0);
  engine.camera.updateCamera(engine.canvas.width / Math.max(1, engine.canvas.height));
  // 遮蔽物（大きな壁）
  const wallMat = new ME.Material({ color: 0x2b3d52 });
  const walls = [];
  const wall = (x, y, z, sx, sy, sz) => { const m = new ME.Mesh(ME.Geometry.box(sx, sy, sz), wallMat); m.setPosition(x, y, z); engine.add(m); walls.push(m); };
  wall(0, 0, 0, 36, 24, 2); wall(-18, 0, -18, 2, 24, 36); wall(18, 0, -18, 2, 24, 36); wall(0, 0, -34, 36, 24, 2);

  const measureRender = async (n = frames) => { const t = performance.now(); for (let i = 0; i < n; i++) engine.renderOnce(); await settle(device); return (performance.now() - t) / n; };
  const results = [];
  for (const count of counts) {
    const mesh = buildScene(ME, engine, count);
    const g = mesh.geometry.bounds;
    const fr = new ME.Frustum().setFromMatrix(engine.camera.viewProjection);
    backend.cullingTiming = true; backend.occlusionTiming = true;

    // Culling OFF
    engine.culling.setMode('disabled'); engine.culling.setOcclusionMode('off'); await engine.culling.ready();
    engine.renderOnce(); await settle(device);
    const disabledRenderMs = await measureRender();

    // Frustum のみ
    engine.culling.setMode('gpu'); engine.culling.setOcclusionMode('off'); await engine.culling.ready();
    engine.renderOnce(); await settle(device);
    const frustumRenderMs = await measureRender();
    engine.renderOnce();
    const fStats = await backend.readInstancedCullingStats(mesh);

    // Frustum + Occlusion（HZB は 1 フレーム遅れるので warmup）
    engine.culling.setOcclusionMode('gpu'); await engine.culling.ready();
    for (let k = 0; k < 4; k++) engine.renderOnce();
    await settle(device);
    const occlusionRenderMs = await measureRender();
    let gpuCullMs = 0, gpuHZBMss = 0, cullSamples = 0, hzbSamples = 0, readbackMs = 0;
    for (let k = 0; k < frames; k++) {
      engine.renderOnce();
      const t = performance.now();
      const st = await backend.readInstancedCullingStats(mesh);
      const hm = await backend.readHZBTiming();
      readbackMs += performance.now() - t;
      if (st && st.gpuTimeMs !== null) { gpuCullMs += st.gpuTimeMs; cullSamples++; }
      if (hm !== null) { gpuHZBMss += hm; hzbSamples++; }
    }
    await settle(device);
    const oStats = await backend.readInstancedCullingStats(mesh);
    readbackMs /= frames;

    // GPU HZB level0 を読み戻し、同じデータで CPU HZB 構築 + CPU Occlusion 判定
    const t0 = performance.now();
    const l0 = await backend.readHZBLevel0();
    const hzbReadbackMs = performance.now() - t0;
    const cpuHzb = new ME.HierarchicalZBuffer(l0.width * 2, l0.height * 2);
    const tb = performance.now();
    cpuHzb.buildFromLevel0(l0.width, l0.height, l0.data);
    const cpuHZBBuildMs = performance.now() - tb;
    const margin = 0.5, bias = 0.0005, screenLimit = 0.4;
    let cpuVisible = 0, cpuOccluded = 0;
    const tc = performance.now();
    for (let i = 0; i < mesh.count; i++) {
      const o = i * 16, cx = mesh.matrices[o + 12], cy = mesh.matrices[o + 13], cz = mesh.matrices[o + 14], r = g.radius;
      if (!fr.intersectsSphere(cx, cy, cz, r)) continue;
      if (cpuHzb.isSphereOccluded([cx, cy, cz], r, engine.camera.viewProjection, { margin, bias, screenLimit })) cpuOccluded++;
      else cpuVisible++;
    }
    const cpuOcclusionMs = performance.now() - tc;

    const hzbBytes = backend._hzb ? backend._hzb.levels.reduce((a, l) => a + l.width * l.height * 4, 0) : 0;
    results.push({
      count, gpuVisible: oStats ? oStats.visible : null, gpuOccluded: oStats ? oStats.occluded : null, gpuFrustumCulled: oStats ? oStats.culled : null,
      frustumOnlyVisible: fStats ? fStats.visible : null,
      cpuVisible, cpuOccluded,
      matchVisible: oStats ? oStats.visible === cpuVisible : null, matchOccluded: oStats ? oStats.occluded === cpuOccluded : null,
      cpuHZBBuildMs: +cpuHZBBuildMs.toFixed(4), cpuOcclusionMs: +cpuOcclusionMs.toFixed(4),
      gpuCullTimestampMs: cullSamples ? +(gpuCullMs / cullSamples).toFixed(4) : null,
      gpuHZBTimestampMs: hzbSamples ? +(gpuHZBMss / hzbSamples).toFixed(4) : null,
      readbackMs: +readbackMs.toFixed(4), hzbReadbackMs: +hzbReadbackMs.toFixed(4),
      disabledRenderMs: +disabledRenderMs.toFixed(4), frustumRenderMs: +frustumRenderMs.toFixed(4), occlusionRenderMs: +occlusionRenderMs.toFixed(4),
      hzbBytes, cullingBytes: mesh.capacity * 164 + 288 + 20 + 32 + 16,
      cpuHzbMs: +(cpuHZBBuildMs + cpuOcclusionMs).toFixed(4)
    });
    // CPU フラスタムのみの時間
    const tc2 = performance.now();
    ME.cullInstancesCPU({ matrices: mesh.matrices, colors: mesh.colors, count: mesh.count, world: mesh._world, localCenter: g.center, localRadius: g.radius, frustum: fr });
    results[results.length - 1].cpuFrustumMs = +(performance.now() - tc2).toFixed(4);
    cpuHzb.dispose();
    mesh.dispose();
  }
  for (const w of walls) w.dispose();
  const caps = backend.capabilities || {};
  return {
    when: new Date().toISOString(), kind: 'gpu-occlusion-benchmark', backend: engine.backendName, adapter: caps.adapterInfo || null,
    note: 'gpuCullTimestampMs / gpuHZBTimestampMs は実 GPU 時間。CPU 値・readback・render は CPU 計測で別物。HZB は前フレーム深度由来。',
    results
  };
}
