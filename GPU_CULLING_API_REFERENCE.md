> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU CULLING API REFERENCE（P3-C）

対象: `src/gpu-culling.js`。公開名は `src/index.js` から `MassiveEngine.*` で利用できます。
GPU Compute は WebGPU のみ（WebGL2 は CPU へ明示フォールバック）。

## 1. クイックスタート

```js
const engine = new MassiveEngine.Engine({ canvas, backend: 'webgpu' });
await engine.initializeAsync();

// InstancedMesh の GPU カリングを有効化（Renderer 統合）
engine.culling.setMode('gpu');
await engine.culling.ready();

// 任意の Bounding Volume を GPU で判定
const sys = await engine.culling.create({ maxObjects: 4096, mode: 'sphere' });
sys.setObject(0, { sphere: { center: [0, 0, 0], radius: 1 }, id: 42 });
sys.updateCamera(engine.camera);
sys.dispatch();
const st = await sys.readStats();   // { visible, culled, total }
```

## 2. CullingManager（`engine.culling`）

| メンバ | 説明 |
|---|---|
| `mode` | 要求モード（`disabled` / `cpu` / `gpu` / `auto`） |
| `effectiveMode` | 実際のモード。WebGL2 で `gpu`/`auto` を要求すると `cpu` |
| `gpuSupported` | バックエンドが GPU Compute 対応か |
| `setMode(mode)` | モード変更。GPU 用パイプライン準備を開始 |
| `ready()` → `Promise` | 準備完了を待つ |
| `create(config)` → `Promise<GPUCullingSystem>` | 汎用システム作成（WebGPU のみ） |
| `describe()` | `{ requested, effective, gpuSupported, backend }` |
| `dispose()` | 全システム破棄（冪等） |

`CULLING_MODES = ['disabled','cpu','gpu','auto']`。

## 3. GPUCullingSystem

### 生成

```js
const sys = await engine.culling.create({
  maxObjects: 1024,
  mode: 'sphere',          // 'sphere' | 'aabb'
  workgroupSize: 64,
  label: 'my-culling'
});
```

### メソッド

| メソッド | 説明 |
|---|---|
| `setObject(i, { sphere?, box?, id? })` | 1 オブジェクト分の境界を設定 |
| `setObjects(list)` | まとめて設定（`count = list.length`） |
| `updateCamera(camera)` | `camera.viewProjection` から 6 平面を更新 |
| `setFrustumPlanes(source)` | `Frustum` / `Float32Array(24)` / `FrustumPlane[]` |
| `dispatch()` | Compute を 1 回発行。戻り値 `{ workgroups, invocations }` |
| `readStats()` → `Promise<{visible,culled,total}>` | 16 bytes readback |
| `readVisibility()` → `Promise<VisibilityResult>` | stats + 全 visibility flags |
| `readVisibleIndices()` → `Promise<Uint32Array>` | 可視 index（順序は非決定的） |
| `stats` | `{ dispatches, invocations, objects, mode, last }` |
| `dispose()` | 冪等 |

### 境界の指定

```js
sys.setObject(0, { sphere: { center: [0, 1, 0], radius: 2 } });
sys.setObject(1, { box: { min: [-1, -1, -1], max: [1, 1, 1] } });
sys.setObject(2, { sphere: new MassiveEngine.BoundingSphere([0, 0, 0], 1), id: 99 });
```

## 4. CullingBuffer

| メンバ | 内容 |
|---|---|
| `objects` | 64 B/object の `BufferResource` |
| `visibility` | u32 × capacity |
| `visibleIndices` | u32 × capacity（compaction） |
| `stats` | visible / culled / total |
| `args` | indirect draw args（INDIRECT usage） |
| `bytes` | 合計バイト数 |
| `uploadObjects(data, offset)` | GPU へ書く |
| `readStats()` / `readVisibility()` / `readVisibleIndices()` / `readArgs()` | 明示的 readback |
| `dispose()` | バッファ解放 |

## 5. CullingPipeline

| メンバ | 内容 |
|---|---|
| `initialize()` | パイプライン・BindGroup 作成（P3-A の ComputePipeline を使用） |
| `writeParams(planes, count, mode)` | 128-byte uniform |
| `dispatch(encoder, count)` | ComputePass をエンコード |
| `dispose()` | 解放 |

## 6. VisibilityResult

```js
const vr = await sys.readVisibility();
vr.visible; vr.culled; vr.total; vr.ratio; vr.flags; vr.indices; vr.gpuTimeMs;
vr.toJSON();
```

## 7. Frustum / Bounding Volume

### FrustumPlane

```js
const pl = new MassiveEngine.FrustumPlane([0, 0, -1], 10); // 正規化される
pl.distanceToPoint(0, 0, 0);
pl.intersectsSphere([0, 0, 0], 1);
pl.intersectsAABB([-1, -1, -1], [1, 1, 1]);
MassiveEngine.extractFrustumPlanes(camera.viewProjection); // FrustumPlane[6]
```

### BoundingSphere

```js
const s = new MassiveEngine.BoundingSphere([0, 0, 0], 1);
s.transform(worldMatrix);          // 新しい BoundingSphere
MassiveEngine.BoundingSphere.fromAABB(min, max);
s.intersectsFrustum(frustum);       // Frustum / FrustumPlane[]
```

### BoundingBox

```js
const b = new MassiveEngine.BoundingBox(min, max);
b.center; b.size;
b.transform(worldMatrix);          // 保守的なワールド AABB
MassiveEngine.BoundingBox.fromSphere(center, radius);
b.intersectsFrustum(frustum);
```

### CPU 参照

```js
MassiveEngine.cullInstancesCPU({ matrices, colors, count, world, localCenter, localRadius, frustum, outMatrices, outColors });
MassiveEngine.cullObjectsCPU(objects, frustum, 'sphere' | 'aabb');
```

`AUTO_GPU_THRESHOLD` / `AUTO_CPU_THRESHOLD` は `auto` モードのしきい値。

## 8. WebGPUBackend の統合 API

| メンバ | 説明 |
|---|---|
| `cullingMode` | `disabled` / `cpu` / `gpu` / `auto`（CullingManager が設定） |
| `cullingTiming` | timestamp query を使うか（既定 false） |
| `prepareInstancedCulling()` → `Promise` | GPU カリングパイプラインを準備 |
| `readInstancedCullingStats(mesh)` → `Promise<{total,visible,culled,gpuTimeMs}>` | args と timestamp の readback（描画経路では呼ばない） |
| `particleSystemCount` | （P3-B） |
| `stats.indirectDraws` / `gpuCulledMeshes` / `culledInstances` | フレーム統計 |

## 9. エラーコード

| コード | 意味 |
|---|---|
| `E_BACKEND_UNSUPPORTED` | WebGL2 で GPU Culling API を呼んだ |
| `E_BACKEND_NOT_READY` | バックエンド初期化前 |
| `E_BUFFER_LIMIT` | バッファ範囲・GPU 上限超過 |
| `E_DEVICE_LOST` | デバイスロスト後の操作 |
| `E_DISPOSED` | 破棄済みリソース |
| `RangeError` / `TypeError` | 不正な境界・引数・モード |

## 10. 制限

- 描画統合は `InstancedMesh` のみ（通常メッシュの multi-draw は WebGPU core に無い）。
- Occlusion / HZB / LOD / Meshlet / Cluster は未実装。
- `auto` のしきい値は実測に基づくヒューリスティックで、性能保証ではない。
- WebGL2 は GPU Culling を行わない（CPU へフォールバック）。
