/*
 * GPU Frustum Culling ベンチマーク（ブラウザ / WebGPU）。
 *
 * 同じ InstancedMesh・同じ Camera・同じ Bounding Volume で
 *   Disabled / CPU Frustum / GPU Frustum
 * を比較する。GPU timestamp が使える場合は Compute の実 GPU 時間を記録し、
 * 使えない場合は CPU 壁時計と明記する（混同しない）。
 */
export const CULLING_BENCH_COUNTS = Object.freeze([1024, 4096, 16384, 65536, 100000]);

const settle = async device => { if (device.queue.onSubmittedWorkDone) await device.queue.onSubmittedWorkDone(); };

function buildGrid(ME, engine, count, span = 100) {
  const mesh = new ME.InstancedMesh(ME.Geometry.box(1.2, 1.2, 1.2), new ME.Material({ color: 0x66ccff }), { count });
  const side = Math.max(1, Math.round(Math.cbrt(count)));
  for (let i = 0; i < count; i++) {
    const x = (i % side) / Math.max(1, side - 1) - 0.5, y = (Math.floor(i / side) % side) / Math.max(1, side - 1) - 0.5, z = (Math.floor(i / (side * side)) % side) / Math.max(1, side - 1) - 0.5;
    mesh.setPositionAt(i, x * span, y * span, z * span);
  }
  engine.add(mesh);
  return mesh;
}

export async function runCullingBenchmark(ME, { engine, counts = CULLING_BENCH_COUNTS, frames = 8 } = {}) {
  const backend = engine.renderer, device = backend.device;
  engine.stop();
  engine.camera.setPosition(60, 40, 60); engine.camera.lookAt(0, 0, 0);
  engine.camera.updateCamera(engine.canvas.width / Math.max(1, engine.canvas.height));
  const results = [];
  for (const count of counts) {
    const mesh = buildGrid(ME, engine, count);
    const g = mesh.geometry.bounds;
    const measureRender = async (n = frames) => { const t = performance.now(); for (let i = 0; i < n; i++) engine.renderOnce(); await settle(device); return (performance.now() - t) / n; };

    // GPU（timestamp は計測時だけ有効化し、描画時間の計測には含めない）
    engine.culling.setMode('gpu'); await engine.culling.ready();
    backend.cullingTiming = true;
    engine.renderOnce(); await settle(device);
    let gpuTimeSum = 0, gpuSamples = 0, readbackMs = 0, gpuVisible = null;
    for (let k = 0; k < frames; k++) {
      engine.renderOnce();
      const t = performance.now();
      const st = await backend.readInstancedCullingStats(mesh);
      readbackMs += performance.now() - t;
      if (st) { gpuVisible = st.visible; if (st.gpuTimeMs !== null) { gpuTimeSum += st.gpuTimeMs; gpuSamples++; } }
    }
    backend.cullingTiming = false;
    const gpuRenderMs = await measureRender();
    const gpuTimestampMs = gpuSamples ? gpuTimeSum / gpuSamples : null;
    readbackMs /= frames;

    // CPU
    engine.culling.setMode('cpu'); await engine.culling.ready();
    engine.renderOnce(); await settle(device);
    const fr = new ME.Frustum().setFromMatrix(engine.camera.viewProjection);
    let cpuVisible = 0;
    const tc = performance.now();
    for (let k = 0; k < frames; k++) cpuVisible = ME.cullInstancesCPU({ matrices: mesh.matrices, colors: mesh.colors, count: mesh.count, world: mesh._world, localCenter: g.center, localRadius: g.radius, frustum: fr });
    const cpuCullMs = (performance.now() - tc) / frames;
    const cpuRenderMs = await measureRender();

    // Disabled
    engine.culling.setMode('disabled');
    engine.renderOnce(); await settle(device);
    const disabledRenderMs = await measureRender();

    results.push({
      count, visible: gpuVisible, cpuVisible, culled: count - (gpuVisible || 0), visibilityRatio: gpuVisible === null ? null : gpuVisible / count,
      cpuCullMs: +cpuCullMs.toFixed(4), gpuTimestampMs: gpuTimestampMs === null ? null : +gpuTimestampMs.toFixed(4),
      readbackMs: +readbackMs.toFixed(4),
      gpuRenderMs: +gpuRenderMs.toFixed(4), cpuRenderMs: +cpuRenderMs.toFixed(4), disabledRenderMs: +disabledRenderMs.toFixed(4),
      gpuMatchCpu: gpuVisible === cpuVisible,
      memoryBytes: mesh.capacity * 80 + mesh.capacity * 84 + 20 + 16 + 192 + 16,
      workgroups: Math.ceil(count / 64)
    });
    mesh.dispose();
  }
  const caps = backend.capabilities || {};
  return {
    when: new Date().toISOString(), kind: 'gpu-frustum-culling-benchmark', backend: engine.backendName,
    adapter: caps.adapterInfo || null,
    note: 'gpuTimestampMs は timestamp-query による Compute 時間。CPU 壁時計（gpuRenderMs 等）とは別物。frame time は vsync の影響を受ける。',
    results
  };
}
