> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU DRIVEN RENDERING ARCHITECTURE（P4-C）

最終更新: P4-C GPU Driven Rendering
対象: `src/gpu-driven.js`, `src/gpu-driven-shaders.js`, `src/render/backends/webgpu.js`, `src/engine.js`

## 1. スコープ

P4-C は P4-A の HZB / Occlusion、P4-B の Meshlet / Cluster を統合し、
**GPU が LOD 選択・可視判定・Draw Command 生成・Indirect Draw の instanceCount 決定まで行う**
アーキテクチャを既存 Renderer に統合する。

- 実装: GPU Scene Data、Object / Instance Buffer、Meshlet Buffer、Visibility Buffer、
  Draw Command Buffer、GPU LOD 選択、GPU Command 生成、Indirect Draw、Material group 分類、
  Command Overflow、CPU フォールバック、デモ、ベンチ、テスト。
- 未実装: 間接 dispatch（`dispatchWorkgroupsIndirect`）、GPU 上での完全な描画リスト生成の
  永続化、Meshlet 単位の GPU Skinning / Morph、複数フレームにまたがる GPU ワークスケジューリング。
- WebGL2: Compute / Storage Buffer が無いため GPU Driven 描画は行わない。CPU データ管理と
  `generateDrawCommandsCPU()` のみ提供し、描画は既存 Mesh 経路を維持する。

## 2. 全体像

```
GPUDrivenManager（engine.gpuDriven）
  └─ GPUSceneData
       ├─ GPUObjectBuffer      … Object descriptor（112 B）
       ├─ GPUInstanceBuffer    … world matrix（64 B）
       ├─ GPUMeshletBuffer     … Meshlet / Cluster / vertices / packed triangles / interleaved attributes
       ├─ GPUVisibilityBuffer  … meshLod（Object ごとの選択 LOD）
       └─ GPUDrawCommandBuffer … commands / args / stats
              ↓
WebGPUBackend
  ├─ selectLod      : Object ごとに距離 + ヒステリシスで LOD を書く
  ├─ cullMeshlets   : (Object × Meshlet slot) を並列判定し、可視なら command を atomic で追加
  ├─ finalizeCommands: args.instanceCount を上限へ clamp
  └─ RenderPass     : material group ごとに drawIndirect（または CPU 時は draw）
```

## 3. GPU Scene Data

- **静的データ**（Meshlet / Cluster / 頂点属性）は `addBlock()` 時に一度だけアップロードする。
- **Object / Instance** は `addMesh()` / `addInstances()` で追加し、`commit()` で一度アップロードする。
- 動的 Object（`addMesh`）は毎フレーム `update()` がワールド行列を比較し、**変更された行列だけ**を
  `queue.writeBuffer` する。全 Object の再転送はしない。
- 同じ `MeshletHierarchy` を多数の Object が共有できる（属性・Meshlet データは 1 コピー）。

## 4. Object descriptor（112 bytes）

| offset | フィールド |
|---|---|
| 0 | dataBlockId |
| 4 | materialGroup |
| 8 | objectId |
| 12 | flags（bit0 hasUv, bit1 hasColor, bit2 doubleSided） |
| 16 | meshletBase |
| 20 | clusterBase |
| 24 | attributeVertexBase（interleaved 属性の頂点先頭） |
| 28 | meshletVertexBase |
| 32 | triangleWordBase |
| 36 | lodCount |
| 40 | reserved |
| 44 | reserved |
| 48 | lodMeshletStart (vec4u) |
| 64 | lodMeshletCount (vec4u) |
| 80 | lodClusterStart (vec4u) |
| 96 | lodDistances (vec4f) |

## 5. 処理順序と依存関係

1. `GPUSceneData.update()` … 動的 Transform の差分更新
2. `commands.clear()` … args を `[vertexCount, 0, 0, 0]`、stats を 0 に
3. `selectLod` … Object ごとの LOD を `meshLod` へ（後続パスが読む）
4. `cullMeshlets` … `meshLod`・HZB・Frustum・Cone を読み、command と args.instanceCount を書く
5. `finalizeCommands` … overflow 分を args から除外（上限 clamp）
6. RenderPass … `drawIndirect`（または CPU 時は `draw`）

Compute パスは同一 CommandEncoder 内で順序付けされ、後続の RenderPass が args を読む。
CPU は描画前に可視数を読み戻さない。

## 6. Material group

- `registerMaterial(material)` が group index を割り当てる。
- 各 group は独立した command 領域と args を持ち、1 回の Indirect Draw で描画される。
- 描画時に group の Material（色・テクスチャ・ブレンド）を Object uniform / Texture BindGroup に設定。
- group 数だけ Draw Call が増える（通常は少数）。

## 7. Command Buffer Overflow

- group あたりの command 上限は `max(1024, objects × maxMeshletsPerObject)` を 16 の倍数に丸め、
  最大 1,048,576。`setCommandLimit()` でテスト用に下げられる。
- 上限超過時は `stats.overflow` を加算し、command を書かない。
- `finalizeCommands` が `args.instanceCount` を上限へ clamp するため、描画は壊れない。
- overflow はデモ/ベンチで表示される。

## 8. モード

| mode | 判定・描画 |
|---|---|
| `gpu` | GPU LOD + GPU Culling + Command 生成 + Indirect Draw |
| `cpu` | CPU で LOD 0 固定・`generateDrawCommandsCPU()` → 直接 Draw |
| `auto` | Object 数がしきい値（既定 64）以上なら GPU、未満は CPU |

GPU が使えない場合（WebGL2、device lost）は CPU または既存描画へフォールバックし、
`effectiveMode` で実際の方式を公開する。

## 9. 既存機能との統合

- HZB は P4-A と共有（`_hzbWanted()` が GPU Driven の Occlusion も考慮）。
- Meshlet は P4-B のデータ構造・`MeshletBuilder` を再利用。
- GPU Particle / GPU Skinning / Instanced Culling と同じ Scene で共存する。
- GPU Driven の Object は Scene Graph の Mesh に限らず、`addInstances()` で大量の
  仮想インスタンスを GPU 上に置ける。

## 10. 制限

- WebGPU core には multi-draw indirect が無いため、Draw Call は Material group 数まで。
- Command Buffer は material group ごとの固定領域で、group をまたぐ 1 draw にはできない。
- 間接 dispatch は未実装（dispatch 数は CPU が決める）。
- Meshlet + GPU Skinning の同時適用は未対応。
- GPU Driven の Occlusion は前フレーム HZB（カメラ移動時は無効）。
- WebGL2 は GPU Driven 描画を行わない。
