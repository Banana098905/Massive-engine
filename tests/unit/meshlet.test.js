/*
 * Meshlet / Cluster Culling の CPU 単体テスト（P4-B）。
 * 実 GPU の Compute は tests/browser/run-meshlets.mjs で検証する。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Geometry } from '../../src/geometry.js';
import { Frustum } from '../../src/math.js';
import { PerspectiveCamera } from '../../src/node.js';
import { HierarchicalZBuffer } from '../../src/hzb.js';
import {
  MeshletBuilder, MeshletHierarchy, MeshletLODSelector, cullMeshletsCPU, MESHLET_MODES,
  MESHLET_DEFAULT_MAX_VERTICES, MESHLET_DEFAULT_MAX_TRIANGLES, MESHLET_DESCRIPTOR_BYTES, MESHLET_CLUSTER_BYTES
} from '../../src/meshlet.js';

const cam = (pos = [0, 0, 10], target = [0, 0, 0], aspect = 1) => { const c = new PerspectiveCamera(60, 0.1, 200); c.setPosition(...pos); c.lookAt(...target); c.updateCamera(aspect); return c; };
const frustumOf = c => new Frustum().setFromMatrix(c.viewProjection);

test('Meshlet: Geometry から生成し、上限・境界・index が正しい', () => {
  const g = Geometry.sphere(2, 24, 16);
  const h = MeshletBuilder.build(g, { maxVertices: 32, maxTriangles: 60, clusterSize: 8 });
  assert.ok(h instanceof MeshletHierarchy);
  assert.ok(h.meshletCount > 0 && h.clusterCount > 0);
  assert.equal(h.sourceVertexCount, g.vertexCount);
  for (const m of h.meshlets) {
    assert.ok(m.vertexCount <= 32 && m.triangleCount <= 60, `上限超過 v=${m.vertexCount} t=${m.triangleCount}`);
    assert.equal(m.triangleOffset % 4, 0, 'packed word 境界');
    for (let c = 0; c < m.triangleCount * 3; c++) {
      const word = h.triangleIndices[(m.triangleOffset + c) >> 2];
      const local = (word >>> ((c & 3) * 8)) & 255;
      assert.ok(local < m.vertexCount, `local index ${local} >= ${m.vertexCount}`);
    }
    for (let k = 0; k < m.vertexCount; k++) {
      const gv = h.vertices[m.vertexOffset + k];
      assert.ok(gv >= 0 && gv < g.vertexCount, 'global index');
      const dx = g.positions[gv * 3] - m.sphere[0], dy = g.positions[gv * 3 + 1] - m.sphere[1], dz = g.positions[gv * 3 + 2] - m.sphere[2];
      assert.ok(Math.hypot(dx, dy, dz) <= m.sphere[3] + 1e-4, 'sphere が頂点を含む');
      for (let a = 0; a < 3; a++) assert.ok(g.positions[gv * 3 + a] >= m.aabbMin[a] - 1e-4 && g.positions[gv * 3 + a] <= m.aabbMax[a] + 1e-4, 'AABB が頂点を含む');
    }
    assert.ok(m.coneCutoff >= -1 && m.coneCutoff <= 1);
  }
  assert.equal(h.descriptorData().byteLength, h.meshletCount * MESHLET_DESCRIPTOR_BYTES);
  assert.equal(h.clusterData().byteLength, h.clusterCount * MESHLET_CLUSTER_BYTES);
  const st = h.stats;
  assert.equal(st.meshlets, h.meshletCount); assert.equal(st.maxTrianglesPerMeshlet <= 60, true);
});

test('Meshlet: 上限パラメータの検証と小さい上限', () => {
  const g = Geometry.box(1, 1, 1);
  assert.throws(() => MeshletBuilder.build(g, { maxVertices: 2 }), RangeError);
  assert.throws(() => MeshletBuilder.build(g, { maxVertices: 300 }), RangeError);
  assert.throws(() => MeshletBuilder.build(g, { maxTriangles: 0 }), RangeError);
  assert.throws(() => MeshletBuilder.build(g, { clusterSize: 0 }), RangeError);
  assert.throws(() => MeshletBuilder.buildLODs([]), TypeError);
  const h = MeshletBuilder.build(g, { maxVertices: 8, maxTriangles: 4, clusterSize: 1 });
  for (const m of h.meshlets) { assert.ok(m.vertexCount <= 8 && m.triangleCount <= 4); }
  assert.ok(h.clusterCount === h.meshletCount, 'clusterSize 1');
});

test('Meshlet: Normal Cone が面の向きを表し、背面を安全にカリングする', () => {
  const plane = new Geometry({ positions: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2, 0, 2, 3] });
  const h = MeshletBuilder.build(plane, { maxVertices: 16, maxTriangles: 8 });
  const m = h.meshlets[0];
  assert.ok(Math.abs(m.coneAxis[2] - 1) < 1e-4, 'axis: ' + m.coneAxis);
  assert.ok(m.coneCutoff > 0.99, 'cutoff: ' + m.coneCutoff);
  const front = cullMeshletsCPU(h, { frustum: null, cameraPosition: [0, 0, 5], selectedLod: 0, normalCone: true });
  const back = cullMeshletsCPU(h, { frustum: null, cameraPosition: [0, 0, -5], selectedLod: 0, normalCone: true });
  assert.equal(front.stats.coneCulled, 0);
  assert.equal(back.stats.coneCulled, h.meshletCount, '背面は cone でカリング');
  const backDouble = cullMeshletsCPU(h, { frustum: null, cameraPosition: [0, 0, -5], selectedLod: 0, normalCone: true, doubleSided: true });
  assert.equal(backDouble.stats.coneCulled, 0, '両面は無効化');
});

test('Meshlet: Cluster 階層が全 Meshlet を覆い、境界が包含する', () => {
  const h = MeshletBuilder.build(Geometry.sphere(2, 20, 12), { maxVertices: 24, maxTriangles: 40, clusterSize: 4 });
  const covered = new Set();
  for (const c of h.clusters) {
    assert.ok(c.meshletCount > 0 && c.meshletCount <= 4);
    for (let i = c.meshletOffset; i < c.meshletOffset + c.meshletCount; i++) {
      covered.add(i); assert.equal(h.meshlets[i].clusterId, c.index);
      for (let k = 0; k < 3; k++) assert.ok(h.meshlets[i].aabbMin[k] >= c.aabbMin[k] - 1e-4 && h.meshlets[i].aabbMax[k] <= c.aabbMax[k] + 1e-4, 'cluster AABB');
    }
  }
  assert.equal(covered.size, h.meshletCount);
});

test('Meshlet: LOD 生成・距離選択・ヒステリシス', () => {
  const hi = Geometry.sphere(2, 24, 16), lo = Geometry.sphere(2, 8, 6);
  const h = MeshletBuilder.buildLODs([{ geometry: hi, maxDistance: 0 }, { geometry: lo, maxDistance: 50 }], { maxVertices: 32, maxTriangles: 60 });
  assert.equal(h.lodCount, 2);
  assert.ok(h.lodLevels[0].meshletCount > 0 && h.lodLevels[1].meshletCount > 0);
  const sel = new MeshletLODSelector({ distances: [0, 50], hysteresis: 5 });
  assert.equal(sel.select(10), 0); assert.equal(sel.select(100), 1);
  assert.equal(sel.select(50), 1, '境界では現状維持（ヒステリシス）');
  assert.equal(sel.select(48), 1, '境界付近は維持');
  assert.equal(sel.select(100), 1); assert.equal(sel.select(10), 0);
  const r0 = cullMeshletsCPU(h, { cameraPosition: [0, 0, 10], selectedLod: 0 });
  const r1 = cullMeshletsCPU(h, { cameraPosition: [0, 0, 10], selectedLod: 1 });
  assert.ok(r0.stats.totalMeshlets === h.lodLevels[0].meshletCount);
  assert.ok(r1.stats.totalMeshlets === h.lodLevels[1].meshletCount);
  assert.ok(r0.visibleMeshlets.every(i => h.meshlets[i].lod === 0));
  assert.ok(r1.visibleMeshlets.every(i => h.meshlets[i].lod === 1));
  const sse = sel.screenSpaceError(1, 10); assert.ok(sse > 0);
  assert.throws(() => sel.select(-1), RangeError);
});

test('Meshlet: CPU Frustum / World Transform / HZB Occlusion', () => {
  const h = MeshletBuilder.build(Geometry.sphere(1, 16, 10), { maxVertices: 24, maxTriangles: 40, clusterSize: 8 });
  const c = cam([0, 0, 10]);
  const fr = frustumOf(c);
  const near = cullMeshletsCPU(h, { frustum: fr, cameraPosition: [0, 0, 10], selectedLod: 0 });
  assert.ok(near.stats.visibleMeshlets > 0, '正面は可視');
  const worldFar = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 500, 0, 0, 1];
  const far = cullMeshletsCPU(h, { frustum: fr, cameraPosition: [0, 0, 10], selectedLod: 0, world: worldFar });
  assert.equal(far.stats.visibleMeshlets, 0, 'ワールド移動で不可視');
  // HZB: 全面が近い遮蔽物
  const hzb = new HierarchicalZBuffer(64, 64); hzb.buildFromDepth(new Float32Array(64 * 64).fill(0.05));
  const occ = cullMeshletsCPU(h, { frustum: fr, cameraPosition: [0, 0, 10], selectedLod: 0, hzb, viewProjection: c.viewProjection });
  assert.ok(occ.stats.occluded > 0, 'HZB で遮蔽: ' + JSON.stringify(occ.stats));
  const noOcc = cullMeshletsCPU(h, { frustum: fr, cameraPosition: [0, 0, 10], selectedLod: 0 });
  assert.ok(occ.stats.visibleMeshlets < noOcc.stats.visibleMeshlets);
  hzb.dispose();
});

test('Meshlet: モード定数と既定値', () => {
  assert.deepEqual(MESHLET_MODES, ['cpu', 'gpu', 'auto']);
  assert.ok(MESHLET_DEFAULT_MAX_VERTICES > 0 && MESHLET_DEFAULT_MAX_VERTICES <= 255);
  assert.ok(MESHLET_DEFAULT_MAX_TRIANGLES > 0);
});
