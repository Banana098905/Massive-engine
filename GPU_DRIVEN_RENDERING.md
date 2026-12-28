> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU DRIVEN RENDERING（P4-C / P4-D 統合）

詳細: `GPU_DRIVEN_RENDERING_ARCHITECTURE.md`, `GPU_SCENE_DATA.md`, `GPU_DRAW_COMMANDS.md`,
`INDIRECT_DRAWING.md`, `GPU_VISIBILITY_PIPELINE.md`, `GPU_DRIVEN_RENDERING_API.md`。

## 1. 概要

`engine.gpuDriven`（`GPUDrivenManager`）が GPU 上に描画データを保持し、GPU が
LOD 選択・可視判定・Draw Command 生成・Indirect Draw の instanceCount 決定まで行う。

## 2. 構成

| クラス | 役割 |
|---|---|
| `GPUSceneData` | Object / Instance / Meshlet / Visibility / Command の集約 |
| `GPUObjectBuffer` | Object descriptor（112 B） |
| `GPUInstanceBuffer` | world matrix（64 B） |
| `GPUMeshletBuffer` | Meshlet / Cluster / packed triangles / interleaved attributes |
| `GPUVisibilityBuffer` | Object ごとの Mesh LOD |
| `GPUDrawCommandBuffer` | commands / indirect args / stats |
| `GPUDrivenPipeline` | Compute の準備・エンコードのファサード |

## 3. 使い方

```js
await engine.gpuDriven.initialize();
engine.gpuDriven.addBlock(hierarchy, geometry);
engine.gpuDriven.addInstances(hierarchy, matrices, { material });
engine.gpuDriven.commit();
engine.gpuDriven.setMode('gpu');       // 'cpu' | 'gpu' | 'auto'
engine.gpuDriven.setOptions({ frustum: true, occlusion: true, normalCone: true, lod: true, meshlet: true, indirect: true });
const st = await engine.gpuDriven.readStats();
```

## 4. 処理

1. `selectLod`（距離 + ヒステリシス）
2. `cullMeshlets`（Cluster 球 → Meshlet 球 + AABB → Cone → HZB、command compaction）
3. `finalizeCommands`（args.instanceCount の clamp）
4. RenderPass（Material group ごとに `drawIndirect`、Vertex Shader が command を解決）

## 5. 実測（Apple M2 / Metal）

| Objects | GPU Driven ms | 通常 Instanced ms | GPU timestamp ms |
|---:|---:|---:|---:|
| 1,000 | 8.58 | 10.36 | 0.198 |
| 10,000 | 25.96 | 30.48 | 0.537 |
| 50,000 | 31.28 | 104.2 | 1.564 |
| 100,000 | 31.64 | 180.08 | 2.006 |

1,000,000 Objects は未測定。詳細は `GPU_DRIVEN_BENCHMARKS.md`。

## 6. 制限

- WebGL2 は GPU Driven 描画を行わない（通常 Mesh 描画を維持）。
- Draw Call は Material group 数（WebGPU core に multi-draw indirect が無い）。
- 間接 dispatch は未実装。
- Meshlet + GPU Skinning の同時適用は未対応。
- Command overflow は取りこぼしを統計に記録する。
