> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# MESHLET API REFERENCE（P4-B）

対象: `src/meshlet.js`, `src/meshlet-shaders.js`。公開名は `MassiveEngine.*`。

## 1. クイックスタート

```js
const engine = new MassiveEngine.Engine({ canvas, backend: 'webgpu' });
await engine.initializeAsync();

const mesh = new MassiveEngine.Mesh(geometry, material);
engine.add(mesh);

const hierarchy = MassiveEngine.MeshletBuilder.build(geometry, {
  maxVertices: 64, maxTriangles: 124, clusterSize: 32
});
await engine.meshlets.attach(mesh, hierarchy, { mode: 'gpu', lod: false });

// 統計（明示 readback）
const st = await engine.renderer.readMeshletCullingStats(mesh);
// { total, visible, culled, occluded, coneCulled, clustersVisible, selectedLod,
//   visibleTriangles, gpuTimeMs, lodMs, lodSwitches, sse }
```

## 2. MeshletBuilder（static）

| メソッド | 説明 |
|---|---|
| `build(geometry, options)` | 1 LOD の `MeshletHierarchy` |
| `buildLODs(levels, options)` | `[{geometry, maxDistance}]` から複数 LOD |

options: `maxVertices`（3〜255、既定 64）、`maxTriangles`（既定 124）、`clusterSize`（既定 32）。

## 3. MeshletHierarchy

| メンバ | 内容 |
|---|---|
| `meshlets` / `clusters` | `Meshlet[]` / `MeshletCluster[]` |
| `vertices` | `Uint32Array`（グローバル頂点 index） |
| `triangleIndices` | `Uint32Array`（u8×4 packed） |
| `lodLevels` | LOD メタデータ |
| `meshletCount` / `clusterCount` / `lodCount` / `triangleCount` | 集計 |
| `maxTrianglesPerMeshlet` / `maxVerticesPerMeshlet` | 描画バッファ設計用 |
| `descriptorData()` / `clusterData()` | GPU アップロード用 `Uint8Array` |
| `stats` | デバッグ用サマリ |
| `dispose()` | CPU データ解放 |

## 4. Meshlet

| フィールド | 内容 |
|---|---|
| `vertexOffset` / `vertexCount` | `vertices` 内の範囲 |
| `triangleOffset` / `triangleCount` | packed corners の範囲 |
| `sphere` | `[x,y,z,radius]` |
| `aabbMin` / `aabbMax` | ローカル AABB |
| `coneAxis` / `coneCutoff` | Normal Cone |
| `clusterId` / `lod` / `flags` | メタデータ |
| `writeDescriptor(target, offset)` | 96 bytes を書く |

## 5. MeshletCluster

`index`, `meshletOffset`, `meshletCount`, `sphere`, `aabbMin`, `aabbMax`, `lod`, `maxDistance`,
`writeDescriptor(target, offset)`（64 bytes）。

## 6. MeshletLODSelector

`select(distance)`, `screenSpaceError(radius, distance)`, `reset()`,
`current`, `switches`, `lastSse`, `distances`, `hysteresis`。

## 7. cullMeshletsCPU

```js
cullMeshletsCPU(hierarchy, {
  frustum, cameraPosition, selectedLod,
  normalCone: true, doubleSided: false,
  hzb, viewProjection, margin, bias, screenLimit,
  world
});
// → { visibleClusters, clusterVisibility, visibleMeshlets, stats }
```

## 8. GPU クラス

### MeshletVisibilityBuffer

`new MeshletVisibilityBuffer(backend, { meshletCount, clusterCount, label })`

- `clusterVisibility` / `meshletVisibility` / `visibleMeshlets` / `stats` / `args` / `params`
- `readStats()`, `readArgs()`, `readVisibleMeshlets(count)`, `readClusterVisibility()`,
  `readMeshletVisibility()`, `bytes`, `dispose()`

### MeshletCullingPipeline

`new MeshletCullingPipeline(backend, visibility, { meshletBuffer, vertexBuffer, triangleBuffer, clusterBuffer, workgroupSize })`

- `initialize()` … ComputePipeline を自作
- `setPipelines(cluster, meshlet)` … Backend 共有の Pipeline を使う
- `writeParams({...})` … 288 bytes uniform
- `encode(encoder, timing)` … cluster → meshlet の 2 pass
- `enableTiming()` / `dispose()`

## 9. MeshletManager（`engine.meshlets`）

| メンバ | 説明 |
|---|---|
| `attach(mesh, hierarchy, options)` → `Promise<Mesh>` | Meshlet を描画に接続 |
| `detach(mesh)` | 解除・GPU リソース解放 |
| `setMode('cpu'|'gpu'|'auto')` | 実行モード |
| `setOptions({ frustum, occlusion, normalCone, lod })` | 既定オプション |
| `ready()` | Compute パイプライン準備待ち |
| `supported` / `effectiveMode` / `rendererIntegrated` | 状態 |
| `dispose()` | 全解除（冪等） |

Mesh 側のオプション: `mesh.meshletHierarchy`, `mesh.meshletEnabled`, `mesh.meshletOptions`
（`backend._freeMeshlet()` は `detach` から呼ばれる）。

## 10. WebGPUBackend の Meshlet API

| メソッド | 説明 |
|---|---|
| `prepareMeshletSupport()` | Culling Pipeline 準備 |
| `readMeshletCullingStats(mesh)` | args / stats / timestamp の readback |
| `readMeshletVisibleList(mesh)` | 可視 Meshlet index の readback |
| `meshletMode`, `meshletOptions`, `meshletTiming` | 設定 |

## 11. エラーコード

| コード | 意味 |
|---|---|
| `E_BACKEND_UNSUPPORTED` | WebGL2 など GPU Compute 非対応 |
| `E_BACKEND_NOT_READY` | 初期化前 |
| `E_BUFFER_LIMIT` | GPU バッファ上限 |
| `E_DEVICE_LOST` | デバイスロスト後の readback |
| `RangeError` / `TypeError` | 不正な上限・引数・データ |

## 12. 制限

- WebGL2 は GPU Meshlet 描画を行わない（通常 Mesh 描画へフォールバック）。
- Meshlet + GPU Skinning の同時適用は未対応。
- Meshlet 数・LOD・Cluster は GPU メモリと `maxStorageBufferBindingSize` に依存。
- P4-C の GPU Driven Rendering は先取りしていない。
