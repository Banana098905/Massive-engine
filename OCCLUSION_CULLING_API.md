> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# OCCLUSION CULLING API（P4-A）

対象: `src/gpu-culling.js`, `src/hzb.js`, `src/render/backends/webgpu.js`。
公開名は `MassiveEngine.*` から利用できます。

## 1. クイックスタート

```js
const engine = new MassiveEngine.Engine({ canvas, backend: 'webgpu' });
await engine.initializeAsync();

// InstancedMesh の GPU Occlusion Culling
engine.culling.setMode('gpu');              // Frustum 経路
engine.culling.setOcclusionMode('gpu');     // HZB Occlusion
await engine.culling.ready();

// 統計（描画経路外の明示 readback）
const st = await engine.renderer.readInstancedCullingStats(im);
// { total, visible, culled, occluded, gpuTimeMs }
```

## 2. CullingManager（`engine.culling`）

| メンバ | 説明 |
|---|---|
| `setMode(mode)` | `disabled` / `cpu` / `gpu` / `auto`（Frustum 経路） |
| `mode` / `effectiveMode` | 要求 / 実際 |
| `setOcclusionMode(mode)` | `off` / `gpu` / `cpu` / `auto` |
| `occlusionMode` / `effectiveOcclusionMode` | 要求 / 実際（WebGL2 は常に `off`） |
| `occlusionFallbackReason` | CPU 要求・WebGL2 の理由（正直に表示） |
| `setFrustumCulling(enabled)` | Frustum 判定の ON/OFF |
| `frustumCullingEnabled` | 現在値 |
| `describe()` | すべての状態をまとめたオブジェクト |
| `ready()` | GPU パイプライン（Frustum / Occlusion）の準備完了を待つ |
| `create(config)` | 汎用 `GPUCullingSystem`（WebGPU のみ） |

`OCCLUSION_MODES = ['off','gpu','cpu','auto']`。

## 3. WebGPUBackend の Occlusion API

| メンバ | 説明 |
|---|---|
| `occlusionMode` | `off` / `gpu`（CullingManager が設定） |
| `frustumCullingEnabled` | Frustum 判定 |
| `occlusionTiming` | HZB の timestamp を取るか（既定 false） |
| `occlusionTemporalThreshold` | カメラ変化で Occlusion を無効化するしきい値（既定 0.05） |
| `prepareHZB()` → `Promise` | HZB パイプラインを準備 |
| `readHZBTiming()` → `Promise<number|null>` | 直近 HZB 生成の GPU 時間（ms） |
| `readHZBLevel0()` → `Promise<{width,height,data}>` | HZB level 0 の readback（検証・ベンチ用） |
| `readInstancedCullingStats(mesh)` → `Promise<{total,visible,culled,occluded,gpuTimeMs}>` | args/stats/timestamp の readback |

## 4. HierarchicalZBuffer（CPU）

```js
const hzb = new MassiveEngine.HierarchicalZBuffer(width, height, { reversedZ: false });
hzb.buildFromDepth(depth);                  // Float32Array(width*height), 0..1
hzb.buildFromLevel0(level0W, level0H, data); // GPU HZB の level 0 から
hzb.sample(level, x, y);
hzb.isSphereOccluded(center, radius, viewProjection, { bias, margin, screenLimit });
hzb.isAABBOccluded(min, max, viewProjection, opts);
hzb.resize(w, h); hzb.dispose();
hzb.mipCount; hzb.level0Width; hzb.level0Height;
```

- `reversedZ: true` は最小集約。
- `isSphereOccluded` は「不確実なら false（描画）」を返す。

## 5. 統計フィールド

`readInstancedCullingStats()`:

| フィールド | 意味 |
|---|---|
| `total` | インスタンス総数 |
| `visible` | GPU が描画すると判定した数（args.instanceCount） |
| `culled` | Frustum で除外 |
| `occluded` | HZB で除外 |
| `gpuTimeMs` | Culling Compute の GPU 時間（`cullingTiming` 有効時） |

`visible + culled + occluded === total`（同一フレーム）。

## 6. エラーコード

| コード | 意味 |
|---|---|
| `E_BACKEND_UNSUPPORTED` | WebGL2 で GPU Culling / HZB を要求 |
| `E_BACKEND_NOT_READY` | 初期化前 |
| `E_BUFFER_LIMIT` | バッファ上限 |
| `E_DEVICE_LOST` | デバイスロスト後の操作 / readback |
| `E_DISPOSED` | 破棄済み |
| `RangeError` / `TypeError` | 不正なモード・境界・深度画像 |

## 7. 制限

- GPU Occlusion は WebGPU のみ。WebGL2 は `effectiveOcclusionMode = 'off'`。
- CPU HZB は standalone で、描画ループには未接続（`occlusionFallbackReason` に表示）。
- 通常 Mesh への Occlusion は未対応（multi-draw が無い）。
- HZB は前フレーム深度。カメラ移動直後は安全のため無効。
- Reversed-Z は CPU のみ。GPU は標準 Z。
