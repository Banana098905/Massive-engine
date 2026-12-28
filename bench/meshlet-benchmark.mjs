/*
 * Meshlet / Cluster Culling ベンチマーク（ブラウザ / WebGPU）。
 *
 * 同じ球体 Geometry を
 *   A) 通常 Mesh 描画
 *   B) Meshlet Culling（Frustum + Normal Cone）
 *   C) Meshlet + HZB Occlusion
 * で比較する。GPU timestamp は Culling Compute の実 GPU 時間、Render は CPU 壁時計（別物）。
 */
export const MESHLET_BENCH_SCALES = Object.freeze([
  { widthSegments: 256, heightSegments: 128 },
  { widthSegments: 512, heightSegments: 256 },
  { widthSegments: 1024, heightSegments: 512 }
]);

const settle = async device => { if (device.queue.onSubmittedWorkDone) await device.queue.onSubmittedWorkDone(); };

export async function runMeshletBenchmark(ME, { engine, scales = MESHLET_BENCH_SCALES, frames = 5 } = {}) {
  const backend = engine.renderer, device = backend.device;
  engine.stop();
  engine.camera.setPosition(0, 0, 12); engine.camera.lookAt(0, 0, 0);
  engine.camera.updateCamera(engine.canvas.width / Math.max(1, engine.canvas.height));
  const results = [];
  for (const sc of scales) {
    const geo = ME.Geometry.sphere(3, sc.widthSegments, sc.heightSegments);
    const mesh = new ME.Mesh(geo, new ME.Material({ color: 0x66ccff }));
    engine.add(mesh);
    const measure = async (n = frames) => { const t = performance.now(); for (let i = 0; i < n; i++) engine.renderOnce(); await settle(device); return (performance.now() - t) / n; };

    const normalRenderMs = await measure();
    const hierarchy = ME.MeshletBuilder.build(geo, { maxVertices: 64, maxTriangles: 64, clusterSize: 32 });
    await engine.meshlets.attach(mesh, hierarchy, { mode: 'gpu', lod: false, occlusion: false });
    backend.meshletTiming = true; backend.occlusionTiming = true;
    engine.renderOnce(); await settle(device);
    const meshletRenderMs = await measure();
    const frustumStats = await backend.readMeshletCullingStats(mesh);

    mesh.meshletOptions.occlusion = true;
    for (let k = 0; k < 4; k++) engine.renderOnce();
    await settle(device);
    const occlusionRenderMs = await measure();
    const occlusionStats = await backend.readMeshletCullingStats(mesh);
    const hzbMs = await backend.readHZBTiming();

    const fr = new ME.Frustum().setFromMatrix(engine.camera.viewProjection);
    const tc = performance.now();
    const cpu = ME.cullMeshletsCPU(hierarchy, { frustum: fr, cameraPosition: [0, 0, 12], selectedLod: 0, normalCone: true, doubleSided: false, world: mesh._world });
    const cpuCullMs = performance.now() - tc;

    results.push({
      scale: sc.widthSegments + 'x' + sc.heightSegments, sourceTriangles: geo.triangleCount, sourceVertices: geo.vertexCount,
      meshlets: hierarchy.meshletCount, clusters: hierarchy.clusterCount, maxTrianglesPerMeshlet: hierarchy.maxTrianglesPerMeshlet,
      normalRenderMs: +normalRenderMs.toFixed(4), meshletRenderMs: +meshletRenderMs.toFixed(4), occlusionRenderMs: +occlusionRenderMs.toFixed(4),
      frustumVisible: frustumStats ? frustumStats.visible : null, occlusionVisible: occlusionStats ? occlusionStats.visible : null,
      occlusionOccluded: occlusionStats ? occlusionStats.occluded : null, coneCulled: occlusionStats ? occlusionStats.coneCulled : null,
      gpuCullTimestampMs: occlusionStats && occlusionStats.gpuTimeMs !== null ? occlusionStats.gpuTimeMs : (frustumStats ? frustumStats.gpuTimeMs : null),
      gpuHZBTimestampMs: hzbMs, cpuCullMs: +cpuCullMs.toFixed(4), cpuVisible: cpu.stats.visibleMeshlets,
      gpuMatchCpu: frustumStats ? frustumStats.visible === cpu.stats.visibleMeshlets : null,
      memoryBytes: hierarchy.meshlets.length * 96 + hierarchy.clusters.length * 64 + hierarchy.vertices.byteLength + hierarchy.triangleIndices.byteLength + (engine.renderer._meshletCache.get(mesh)?.visibility.bytes || 0)
    });
    engine.meshlets.detach(mesh);
    mesh.dispose();
  }
  const caps = backend.capabilities || {};
  return {
    when: new Date().toISOString(), kind: 'meshlet-cluster-culling-benchmark', backend: engine.backendName, adapter: caps.adapterInfo || null,
    note: 'gpuCullTimestampMs / gpuHZBTimestampMs は実 GPU 時間。Render は CPU 壁時計（GPU 完了待ち込み）で別物。50K/100K Meshlet は Geometry 規模のため未測定。',
    results
  };
}
