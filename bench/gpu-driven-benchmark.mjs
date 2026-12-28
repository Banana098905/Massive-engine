/*
 * GPU Driven Rendering ベンチマーク（ブラウザ / WebGPU）。
 *
 * 同じ Meshlet Hierarchy を N Object に共有させ、
 *   通常 InstancedMesh 描画 / GPU Driven（Frustum+Cone）/ GPU Driven（+HZB）
 * を比較する。CPU コマンド生成（generateDrawCommandsCPU）も計測する。
 *
 * GPU timestamp は Compute の実 GPU 時間、Render は CPU 壁時計（GPU 完了待ち込み）で別物。
 */
export const GPU_DRIVEN_BENCH_COUNTS = Object.freeze([1000, 10000, 50000, 100000]);

const settle = async device => { if (device.queue.onSubmittedWorkDone) await device.queue.onSubmittedWorkDone(); };

export async function runGPUDrivenBenchmark(ME, { engine, counts = GPU_DRIVEN_BENCH_COUNTS, frames = 5 } = {}) {
  const backend = engine.renderer, device = backend.device, mgr = engine.gpuDriven;
  engine.stop();
  engine.camera.setPosition(0, 20, 110); engine.camera.lookAt(0, 0, 0);
  engine.camera.updateCamera(engine.canvas.width / Math.max(1, engine.canvas.height));
  engine.addBox({ size: [140, 90, 2], position: [0, 0, -15], color: 0x223247 });
  const geo = ME.Geometry.sphere(1.2, 20, 14);
  const h = ME.MeshletBuilder.buildLODs([{ geometry: geo, maxDistance: 0 }, { geometry: geo, maxDistance: 45 }], { maxVertices: 64, maxTriangles: 64, clusterSize: 16 });
  const results = [];
  const measure = async (n = frames) => { const t = performance.now(); for (let i = 0; i < n; i++) engine.renderOnce(); await settle(device); return (performance.now() - t) / n; };
  for (const count of counts) {
    mgr.reset(); await mgr.initialize();
    mgr.addBlock(h, geo);
    const side = Math.max(1, Math.round(Math.cbrt(count))), mats = new Float32Array(count * 16);
    for (let i = 0; i < count; i++) {
      const o = i * 16; mats[o] = mats[o + 5] = mats[o + 10] = mats[o + 15] = 1;
      mats[o + 12] = (i % side) / side * 100 - 50; mats[o + 13] = (Math.floor(i / side) % side) / side * 50 - 25; mats[o + 14] = (Math.floor(i / (side * side)) / side) * 100 - 50;
    }
    mgr.addInstances(h, mats, { material: new ME.Material({ color: 0x66ccff }) });
    mgr.commit();
    mgr.setMode('gpu'); mgr.setOptions({ occlusion: true, indirect: true });
    backend.gpuDrivenTiming = !!backend._gpuDrivenQuerySet;
    engine.renderOnce(); await settle(device);
    const gdRenderMs = await measure();
    const gpuTimestampMs = await backend.readGPUDrivenTiming();
    const occ = await mgr.readStats();
    // Occlusion OFF
    mgr.setOptions({ occlusion: false });
    engine.renderOnce(); await settle(device);
    const noOccRenderMs = await measure();
    const noOcc = await mgr.readStats();
    // 通常 InstancedMesh 描画（同じ Geometry / 同じ配置）
    const im = new ME.InstancedMesh(geo, new ME.Material({ color: 0x66ccff }), { count });
    for (let i = 0; i < count; i++) im.setPositionAt(i, mats[i * 16 + 12], mats[i * 16 + 13], mats[i * 16 + 14]);
    engine.add(im);
    const normalRenderMs = await measure();
    im.dispose();
    // CPU コマンド生成
    const fr = new ME.Frustum().setFromMatrix(engine.camera.viewProjection);
    const t0 = performance.now();
    const cpu = ME.generateDrawCommandsCPU(mgr.scene, { frustum: fr, cameraPosition: [0, 20, 110] });
    const cpuGenerateMs = performance.now() - t0;
    const readbackBytes = 32 + occ.args.length * 16 + occ.lods.length * 4;
    results.push({
      objects: count, meshletsPerObject: h.meshletCount, totalMeshletSlots: count * h.meshletCount,
      gpuDrivenRenderMs: +gdRenderMs.toFixed(4), normalInstancedRenderMs: +normalRenderMs.toFixed(4), occlusionOffRenderMs: +noOccRenderMs.toFixed(4),
      gpuTimestampMs: gpuTimestampMs === null ? null : +gpuTimestampMs.toFixed(4),
      visibleMeshletsOcclusion: occ.visibleMeshlets, visibleMeshletsNoOcclusion: noOcc.visibleMeshlets,
      cpuGenerateMs: +cpuGenerateMs.toFixed(4), cpuVisibleMeshlets: cpu.stats.visible,
      matchCpuGpu: cpu.stats.visible === noOcc.visibleMeshlets,
      readbackBytes, memoryBytes: mgr.scene.stats.memoryBytes
    });
  }
  const caps = backend.capabilities || {};
  return {
    when: new Date().toISOString(), kind: 'gpu-driven-rendering-benchmark', backend: engine.backendName, adapter: caps.adapterInfo || null,
    note: 'gpuTimestampMs は実 GPU 時間。Render は CPU 壁時計（GPU 完了待ち込み）で別物。通常 InstancedMesh は同じ Geometry を全インスタンス描画。',
    results
  };
}
