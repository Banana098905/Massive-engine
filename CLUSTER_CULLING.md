> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# CLUSTER CULLING（P4-B）

対象: `src/meshlet-shaders.js` の `cullClusters` / `cullMeshlets`、`src/meshlet.js` の `cullMeshletsCPU`。

## 1. 階層

```
MeshletHierarchy
  └─ Cluster（既定 32 Meshlet ごと）
       └─ Meshlet
            └─ packed triangle corners → global vertices
```

- Cluster は LOD ごとに作られる。
- Cluster descriptor は 64 bytes（sphere / AABB / meshletOffset / meshletCount / lod / index）。
- Meshlet は `clusterId` で Cluster を参照する。

## 2. GPU の 2 パス

### Pass 1: `cullClusters`

1 invocation = 1 Cluster。

```
if (cluster.lod != selectedLod) → invisible
worldSphere = world * cluster.sphere
if (frustum flag) && !sphereInFrustum → invisible
if (occlusion flag) && HZB で遮蔽 → invisible
clusterVisibility[i] = visible ? 1 : 0
stats.clustersVisible += visible
```

### Pass 2: `cullMeshlets`

1 invocation = 1 Meshlet。

```
if (meshlet.lod != selectedLod) → invisible
if (clusterVisibility[meshlet.clusterId] == 0) → invisible
worldSphere = world * meshlet.sphere
if (frustum flag):
    sphere 判定
    world AABB（8 隅変換）判定
if (cone flag && !doubleSided):
    Normal Cone 判定
if (occlusion flag):
    HZB 判定
if visible:
    idx = atomicAdd(args.instanceCount, 1)
    visibleMeshlets[idx] = i
    stats.meshletsVisible++
    stats.visibleTriangles += meshlet.triangleCount
else:
    理由別に stats を加算（frustum / occlusion / cone）
```

- Cluster は粗い判定、Meshlet は詳細判定。両方を同じフレームで行う。
- 可視 Meshlet のリストは GPU 上で compaction され、CPU は読まない。

## 3. Indirect Draw

- `args.vertexCount = maxTrianglesPerMeshlet * 3`（CPU が設定）。
- `args.instanceCount` は GPU が atomic で書く。
- Render は `drawIndirect(args, 0)`。
- 不可視 Meshlet はリストに入らないため、頂点シェーダの無駄な実行が減る。

## 4. CPU 参照

`cullMeshletsCPU(hierarchy, options)` は GPU と同じ規則:

- Cluster の LOD / Frustum（球）/ HZB
- Meshlet の LOD / Cluster 可視 / Frustum（球 + ワールド AABB）/ Cone / HZB
- ワールド行列を境界球半径（最大列長）と Cone 軸に反映
- 戻り値: `{ visibleClusters, clusterVisibility, visibleMeshlets, stats }`

テストでは GPU の可視リストと CPU のリストをソートして一致を確認している
（compaction の順序は GPU では非決定的）。

## 5. モード

| mode | 判定 | 描画 |
|---|---|---|
| `gpu` | WGSL Compute | `drawIndirect` |
| `cpu` | JS `cullMeshletsCPU` | 可視数で `draw` |
| `auto` | Meshlet 数 ≥ 128 で GPU、未満は CPU | 上記 |

WebGL2 は Compute 非対応のため `cpu`。ただし Meshlet Render Pipeline も無いため、
描画は通常 Mesh にフォールバックする（`rendererIntegrated = false`）。

## 6. 制限

- Cluster は AABB ではなく球で判定（Meshlet は両方）。
- Cluster 階層は 1 段（Cluster → Meshlet）。より深い階層は未対応。
- GPU 可視数は `readMeshletCullingStats()` の明示 readback でのみ取得可能。
- Meshlet + GPU Skinning の同時適用は未対応。
