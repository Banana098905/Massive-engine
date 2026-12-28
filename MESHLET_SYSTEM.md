> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# MESHLET SYSTEM（P4-B / P4-D 統合）

詳細: `MESHLET_ARCHITECTURE.md`, `MESHLET_GENERATION.md`, `CLUSTER_CULLING.md`,
`NORMAL_CONE_CULLING.md`, `MESHLET_LOD.md`, `MESHLET_API_REFERENCE.md`,
`MESHLET_RENDERER_INTEGRATION.md`。

## 1. 概要

Geometry から Meshlet を生成し、Cluster 階層・境界・Normal Cone・LOD を持たせる。
WebGPU では Cluster → Meshlet の 2 段 Compute でカリングし、可視 Meshlet を
Indirect Draw で描画する。

## 2. データ

- Meshlet descriptor 96 B（頂点/三角形範囲、球、AABB、Cone、cluster/LOD）
- Meshlet vertices（u32 グローバル index）
- Triangle indices（u8 ローカル index × 4 を u32 にパック）
- Cluster descriptor 64 B

## 3. 生成

`MeshletBuilder.build(geometry, { maxVertices, maxTriangles, clusterSize })`
`MeshletBuilder.buildLODs([{ geometry, maxDistance }], options)`

Greedy clustering。上限は引数で変更でき、決定論的。

## 4. カリング

- Cluster: LOD、Frustum 球、HZB
- Meshlet: LOD、Cluster 可視、Frustum 球 + AABB、Normal Cone、HZB
- 可視 Meshlet を compaction → args.instanceCount

## 5. LOD

`MeshletLODSelector` が距離で選択し、ヒステリシスでちらつきを抑える。SSE は推定値。

## 6. Renderer 統合

`engine.meshlets.attach(mesh, hierarchy, options)` で Mesh に接続。
Meshlet Render Pipeline は storage buffer から頂点を取得し、既存 Fragment Shader を再利用する。

## 7. 実測（Apple M2 / Metal）

| Scale | Meshlets | 通常描画 ms | Meshlet ms | GPU cull ms | CPU cull ms |
|---|---:|---:|---:|---:|---:|
| 256×128 | 1,061 | 2.38 | 0.90 | 0.047 | 3.2 |
| 512×256 | 4,236 | 1.68 | 1.26 | 0.056 | 3.8 |
| 1024×512 | 16,928 | 5.82 | 2.18 | 0.151 | 21.8 |

50K / 100K Meshlet は未測定。詳細は `MESHLET_BENCHMARKS.md`。

## 8. 制限

- WebGL2 は通常 Mesh 描画へフォールバック。
- Cluster 階層は 1 段。
- Meshlet + GPU Skinning の同時適用は未対応。
- 8 influence / tangent は未対応。
