> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU DRIVEN RENDERING API（P4-C）

対象: `src/gpu-driven.js`。公開名は `MassiveEngine.*`。

## 1. クイックスタート

```js
const engine = new MassiveEngine.Engine({ canvas, backend: 'webgpu' });
await engine.initializeAsync();

// 管理を初期化
await engine.gpuDriven.initialize();

// 共有 Meshlet データを登録
const hierarchy = MassiveEngine.MeshletBuilder.buildLODs([
  { geometry: hi, maxDistance: 0 },
  { geometry: hi, maxDistance: 40 }
], { maxVertices: 64, maxTriangles: 64, clusterSize: 16 });
engine.gpuDriven.addBlock(hierarchy, hi);

// 大量インスタンスを追加（1 回の commit で GPU へ）
const matrices = new Float32Array(n * 16);
// ... 配置 ...
engine.gpuDriven.addInstances(hierarchy, matrices, { material });
engine.gpuDriven.commit();

// モード
engine.gpuDriven.setMode('gpu'); // 'cpu' | 'gpu' | 'auto'
```

## 2. GPUDrivenManager（`engine.gpuDriven`）

| メンバ | 説明 |
|---|---|
| `initialize()` → `Promise` | Scene / Compute パイプラインを準備 |
| `ready()` | 準備完了待ち |
| `addBlock(hierarchy, geometry)` | 共有 Meshlet データを登録 |
| `addInstances(hierarchy, matrices, { material })` | 仮想インスタンスを追加 |
| `addMesh(mesh, hierarchy)` | Scene の Mesh を追加（Transform 自動追従） |
| `registerMaterial(material)` | Material group を割り当て |
| `commit()` | Object / Instance / Command 容量を確定してアップロード |
| `setMode('cpu'|'gpu'|'auto')` | 実行モード |
| `setOptions({ frustum, occlusion, normalCone, meshlet, lod, indirect })` | 機能トグル |
| `setCommandLimit(n)` | Command 上限（overflow テスト用） |
| `reset()` | Scene を作り直す（GPU バッファとキャッシュを破棄） |
| `readStats()` → `Promise` | GPU の統計を読み戻す |
| `effectiveMode` | 実際のモード |
| `supported` / `rendererIntegrated` | WebGPU で描画統合されているか |
| `lastCpuMs` / `lastCpuStats` | 直近フレームの CPU 処理時間・統計 |
| `dispose()` | 全リソース破棄（冪等） |

## 3. GPUSceneData

`engine.gpuDriven.scene`:

| メンバ | 内容 |
|---|---|
| `objects` | Object レコードの配列 |
| `blocks` | `Map<MeshletHierarchy, block>` |
| `materials` | Material group |
| `objectCount` / `groupCount` | 件数 |
| `commands` | `GPUDrawCommandBuffer` |
| `visibility` | `GPUVisibilityBuffer` |
| `meshletData` | `GPUMeshletBuffer` |
| `objectsGpu` / `instancesGpu` | `GPUObjectBuffer` / `GPUInstanceBuffer` |
| `update()` | 動的 Transform の差分更新（戻り値 = 更新数） |
| `commit()` | バッファ確定 |
| `stats` | メモリ・件数サマリ |
| `dispose()` | 解放 |

## 4. GPUDrawCommandBuffer

| メンバ | 説明 |
|---|---|
| `commands` / `args` / `stats` | GPU Buffer |
| `maxCommandsPerGroup` / `maxDrawVertices` | 上限 |
| `clear()` | args と stats を初期化 |
| `readStats()` / `readArgs(group)` / `readAllArgs()` / `readCommands(group, count)` | 明示 readback |
| `bytes` / `dispose()` | |

## 5. GPUVisibilityBuffer

`meshLod`（Object ごとの LOD）を保持。`ensure(n)`, `readMeshLod(n)`, `bytes`, `dispose()`。

## 6. GPUDrivenPipeline

| メンバ | 説明 |
|---|---|
| `initialize()` | バックエンドの GPU Driven Compute を準備 |
| `ready` | 準備済みか |
| `encode(encoder, camera)` | LOD + Culling + finalize をエンコード |

## 7. 純関数

```js
MassiveEngine.generateDrawCommandsCPU(scene, {
  frustum, cameraPosition, normalCone, hzb, viewProjection,
  margin, bias, screenLimit, selectedLods, maxCommandsPerGroup
});
// → { commands, packedCommands, groupCounts, perObject, stats }
```

GPU と同じ規則の CPU 参照。`maxCommandsPerGroup` を渡すと group 領域へ packed した
`packedCommands` も返す。

## 8. WebGPUBackend の API

| メンバ | 説明 |
|---|---|
| `prepareGPUDrivenSupport()` | Compute パイプライン準備 |
| `readGPUDrivenTiming()` | LOD + Culling の GPU 時間（timestamp 時） |
| `gpuDrivenTiming` | timestamp を有効化 |
| `stats.gpuDrivenDraws` / `indirectDraws` | フレーム統計 |

## 9. エラーコード

| コード | 意味 |
|---|---|
| `E_BACKEND_NOT_READY` | 初期化前 |
| `E_DISPOSED` | 破棄済み Manager |
| `E_DEVICE_LOST` | デバイスロスト後の readback |
| `E_GPU_DRIVEN_SCENE` | Block 未登録でインスタンス追加 |
| `E_BUFFER_LIMIT` | GPU バッファ上限 |
| `RangeError` / `TypeError` | 不正なモード・行列・設定 |

## 10. 制限

- WebGL2 は GPU Driven 描画を行わない（`effectiveMode='cpu'`, `rendererIntegrated=false`）。
- Draw Call は Material group 数。
- 間接 dispatch は未実装。
- Meshlet + GPU Skinning の同時適用は未対応。
- 最大 100,000 Object を実測。1,000,000 は未測定。
