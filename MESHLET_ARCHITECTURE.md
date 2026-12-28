> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# MESHLET ARCHITECTURE（P4-B）

最終更新: P4-B Meshlet / Cluster Culling
対象: `src/meshlet.js`, `src/meshlet-shaders.js`, `src/render/backends/webgpu.js`, `src/engine.js`

## 1. スコープ

P4-B は P4-A の HZB / Occlusion Culling と P3 の Compute Core を再利用し、
**Meshlet / Cluster 単位の可視性判定**を既存 Renderer に統合する。

- 実装: Meshlet 生成・Cluster 階層・Frustum / AABB / Normal Cone / HZB Occlusion / LOD /
  GPU compaction / Indirect Draw / デモ / ベンチ / テスト。
- 未実装: P4-C の GPU Driven Rendering（間接 dispatch、GPU での描画リスト完全生成、
  cluster 単位の細かい LOD 選択、HLOD）、Meshlet の GPU Skinning 適用。
- WebGL2: Compute 非対応のため GPU Meshlet 描画は行わない。通常 Mesh 描画へフォールバックし、
  CPU の Meshlet データ・カリングは利用できる（`rendererIntegrated = false`）。

## 2. 全体像

```
MeshletBuilder（CPU）
  Geometry → Meshlet + Cluster + packed indices + bounds + cone + LOD
      ↓
MeshletHierarchy（CPU）
      ↓ attach
MeshletManager（engine.meshlets）
      ↓
WebGPUBackend
  ├─ Meshlet buffers（descriptor / vertices / packed triangles / clusters）
  ├─ MeshletVisibilityBuffer（visibility / visible list / stats / args / params）
  ├─ MeshletCullingPipeline（cullClusters + cullMeshlets）
  └─ Meshlet Render Pipeline（vertex shader が storage buffer から頂点を取得）
      ↓
  ComputePass（cluster → meshlet、HZB は P4-A を再利用）
  RenderPass（drawIndirect / draw）
```

## 3. CPU / GPU の責任

| 処理 | CPU | GPU |
|---|---|---|
| Meshlet 生成・Cluster 化・LOD 構築 | ✅ | — |
| 境界（Sphere / AABB）・Normal Cone | ✅（生成時） | — |
| LOD 選択（距離 + ヒステリシス） | ✅ | — |
| Frustum / AABB / Cone / HZB 判定 | ✅（参照・フォールバック） | ✅（WebGPU） |
| 可視 Meshlet compaction | ✅（CPU モード） | ✅（GPU モード） |
| InstanceCount の決定 | ✅（CPU モード） | ✅（Indirect args） |
| 頂点フェッチ・描画 | — | ✅ |

CPU カリングは GPU と同じ規則で実装し、テスト・比較・WebGL2 の参照になる。

## 4. データ構造

### Meshlet descriptor（96 bytes / GPU）

| offset | フィールド | 内容 |
|---|---|---|
| 0 | vertexOffset | `meshletVertices` 内の開始位置 |
| 4 | vertexCount | ユニーク頂点数（≤ maxVertices） |
| 8 | triangleOffset | packed triangle corners の開始（4 の倍数） |
| 12 | triangleCount | 三角形数 |
| 16 | sphere | ローカル境界球 (xyz, radius) |
| 32 | aabbMin | ローカル AABB |
| 48 | aabbMax | ローカル AABB |
| 64 | cone | 平均法線 (xyz) と cos(半角) |
| 80 | info | clusterId, lod, flags, reserved |

### MeshletCluster descriptor（64 bytes / GPU）

sphere / aabbMin / aabbMax / info（meshletOffset, meshletCount, lod, index）。

### 頂点・三角形

- `vertices: Uint32Array` … Meshlet ごとのグローバル頂点 index。
- `triangleIndices: Uint32Array` … ローカル頂点 index を 4 個ずつ u8 パック。
- Render 時: `corner → word → local index → global vertex → position/normal`。

## 5. Culling

1. **Cluster pass**: Cluster の LOD 一致・Frustum（球）・HZB Occlusion → `clusterVisibility`。
2. **Meshlet pass**: Cluster 可視・LOD 一致・Frustum（球 + AABB）・Normal Cone・HZB Occlusion。
3. 可視 Meshlet を `visibleMeshlets` へ atomic compaction。
4. `args.instanceCount` を GPU が書き、`drawIndirect` で描画。

詳細は `CLUSTER_CULLING.md`, `NORMAL_CONE_CULLING.md`。

## 6. HZB 連携

- P4-A の HZB（深度の mip チェーン、最大深度）をそのまま再利用する。二重生成しない。
- HZB は前フレームの深度から作られ、カメラが大きく動いたフレームは自動無効化される。
- Meshlet の Occlusion 判定は P4-A と同じ射影・LOD 選択・保守的条件を使う。
- Meshlet Occlusion が有効なら、`occlusionMode` が off でも HZB を生成する（`_hzbWanted()`）。

## 7. LOD

- `MeshletHierarchy` は複数 LOD の Meshlet / Cluster を持てる。
- `MeshletLODSelector` が距離で LOD を選び、ヒステリシスでちらつきを抑える。
- Cluster と Meshlet の両方に `lod` があり、選択 LOD 以外はカリングされる。
- Screen Space Error は推定値として公開（表示・将来の LOD 判断用）。
- 詳細は `MESHLET_LOD.md`。

## 8. Renderer 統合

- `WebGPUBackend.render()` の RenderPass 前に Meshlet Compute をエンコード。
- 描画時は通常 Mesh の代わりに Meshlet Render Pipeline を使用。
- 頂点バッファは使わず、storage buffer（Meshlet / triangle / vertex / visible list /
  geometry attributes）から頂点を取得する。
- 既存 Fragment Shader（ライティング・テクスチャ・フォグ）を再利用する。
- Meshlet が無効・未準備・WebGL2 の場合は既存 Mesh 描画へ戻る。

## 9. 既存機能との共存

| 機能 | 同一 Scene での共存 |
|---|---|
| GPU Particle | ✅ |
| GPU Culling（Instanced） | ✅（Indirect Draw を共有フレームで使用） |
| GPU Skinning | ✅（別 Mesh として。Meshlet + Skinning の同時適用は未対応） |
| HZB / Occlusion | ✅（HZB を共有） |
| 通常 Mesh / InstancedMesh | ✅ |

## 10. 将来拡張（未実装）

- P4-C GPU Driven Rendering（間接 dispatch、GPU 生成の描画リスト、複数 Meshlet Mesh の統合）
- Meshlet 単位の GPU Skinning / Morph
- Cluster 単位 LOD / HLOD
- Meshlet の圧縮（頂点・インデックスの量子化）
- GPU での Meshlet 生成
- Occlusion の同フレーム HZB（depth prepass）
- 大規模ワールド向けカメラ相対座標
