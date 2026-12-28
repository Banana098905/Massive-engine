> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# RENDERING API REFERENCE（P4-D 統合索引）

各機能の完全な API は個別リファレンスを参照。ここは公開面の一覧。

## 1. Engine の入口

| API | 説明 | 詳細 |
|---|---|---|
| `engine.renderer` | 選択中の Backend（WebGPU / WebGL2） | `BACKEND_GUIDE.md` |
| `engine.backendName` | `'webgpu'` / `'webgl2'` | |
| `engine.capabilities` | Backend の能力レポート | `CAPABILITY_SYSTEM.md` |
| `engine.advanced` | Advanced Rendering 統合ファサード | `ADVANCED_RENDERING_ARCHITECTURE.md` |
| `engine.particles` | GPU Particle | `GPU_PARTICLE_API_REFERENCE.md` |
| `engine.culling` | Frustum / Occlusion Culling | `GPU_CULLING_API_REFERENCE.md`, `OCCLUSION_CULLING_API.md` |
| `engine.skinning` | GPU Skinning | `GPU_SKINNING_API_REFERENCE.md` |
| `engine.meshlets` | Meshlet / Cluster | `MESHLET_API_REFERENCE.md` |
| `engine.gpuDriven` | GPU Driven Rendering | `GPU_DRIVEN_RENDERING_API.md` |
| `engine.isComputeSupported` | Compute 可否 | |

## 2. AdvancedRenderingManager（`engine.advanced`）

| メンバ | 説明 |
|---|---|
| `capabilities` | 機能ごとの実方式（gpu / cpu / off / unsupported） |
| `mode` / `effectiveMode` | 要求 / 実際 |
| `setMode('auto'|'gpu'|'cpu')` | 各 Manager へ伝播 |
| `setFeatures({...})` | 機能トグル |
| `features` | 現在のトグル |
| `pipelineOrder` | 12 段階の処理順 |
| `ready()` | GPU パイプライン準備待ち |
| `stats()` | 各機能の実測統計を集約 |
| `dispose()` | 冪等 |

## 3. 各 Manager の主要 API

### Particle（`engine.particles`）
`create(config)` → `play/pause/stop/reset/burst/setEmissionRate/updateConfiguration/readStats/dispose`。

### Culling（`engine.culling`）
`setMode`, `setOcclusionMode`, `setFrustumCulling`, `describe`, `ready`, `create`。
Backend: `readInstancedCullingStats(mesh)`, `readHZBTiming()`, `readHZBLevel0()`。

### Skinning（`engine.skinning`）
`create({ mesh, skeleton, binding, mode })` → `setMode/update/readStats/readSkinnedData/dispose`。

### Meshlets（`engine.meshlets`）
`attach(mesh, hierarchy, options)`, `detach`, `setMode`, `setOptions`, `ready`。
Backend: `readMeshletCullingStats(mesh)`, `readMeshletVisibleList(mesh)`。

### GPU Driven（`engine.gpuDriven`）
`initialize`, `addBlock`, `addInstances`, `addMesh`, `commit`, `setMode`, `setOptions`,
`setCommandLimit`, `reset`, `readStats`, `dispose`。

## 4. データ・ユーティリティ

| 名前 | 説明 |
|---|---|
| `MeshletBuilder` / `MeshletHierarchy` | Meshlet 生成 |
| `HierarchicalZBuffer` | CPU HZB |
| `BoundingSphere` / `BoundingBox` / `FrustumPlane` | 境界・平面 |
| `generateDrawCommandsCPU(scene, opts)` | GPU Driven の CPU 参照 |
| `skinVertexCPU(...)` | Skinning の CPU 参照 |
| `cullInstancesCPU(...)` / `cullMeshletsCPU(...)` | CPU カリング |
| `PARTICLE_PRESETS` / `getParticlePreset(name)` | Particle プリセット |

## 5. 定数

`CULLING_MODES`, `OCCLUSION_MODES`, `MESHLET_MODES`, `SKINNING_MODES`, `GPU_DRIVEN_MODES`,
`ADVANCED_RENDERING_MODES`, `ADVANCED_RENDERING_FEATURES`, `ADVANCED_RENDERING_PIPELINE`。

## 6. エラーコード

`E_BACKEND_UNSUPPORTED`, `E_BACKEND_NOT_READY`, `E_WEBGPU_UNAVAILABLE`,
`E_WEBGPU_ADAPTER`, `E_WEBGPU_DEVICE`, `E_WEBGPU_FEATURE`, `E_WGSL`,
`E_COMPUTE_PIPELINE`, `E_COMPUTE_BIND_GROUP`, `E_COMPUTE_DISPATCH`,
`E_BUFFER_LIMIT`, `E_BUFFER_STATE`, `E_BUFFER_MAP`, `E_GPU_DRIVEN_SCENE`,
`E_PARTICLE_CONFIG`, `E_SKINNING`, `E_DEVICE_LOST`, `E_DISPOSED`。

`RangeError` / `TypeError` は引数の不正。
