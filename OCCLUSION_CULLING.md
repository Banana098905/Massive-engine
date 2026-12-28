> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# OCCLUSION CULLING（P4-A / P4-D 統合）

詳細: `OCCLUSION_CULLING_ARCHITECTURE.md`, `OCCLUSION_CULLING_API.md`,
`OCCLUSION_CULLING_GUIDE.md`, `HZB_IMPLEMENTATION.md`。

## 1. 概要

P4-A は前フレームの深度から HZB を作り、InstancedMesh / Meshlet / GPU Driven の
Occlusion 判定に使う。WebGPU のみ GPU 実行、WebGL2 は `effectiveOcclusionMode = 'off'`。

## 2. 設定

```js
engine.culling.setMode('gpu');
engine.culling.setOcclusionMode('gpu');   // 'off' | 'gpu' | 'cpu' | 'auto'
engine.culling.setFrustumCulling(true);
await engine.culling.ready();
const st = await engine.renderer.readInstancedCullingStats(mesh);
// { total, visible, culled, occluded, gpuTimeMs }
```

## 3. 安全性

- HZB は最大深度集約（標準 Z）。
- ワールド半径マージン、深度バイアス、画面サイズ制限。
- カメラの viewProjection 変化が大きいフレームは Occlusion を無効化。
- カメラの後ろ・深度範囲外・HZB が far の場合は描画。

## 4. WebGL2 / CPU

- WebGL2 は GPU Occlusion を行わない（`off` を明示）。
- `HierarchicalZBuffer` は CPU の HZB 構築・Sphere/AABB 判定を提供する（standalone）。
  Renderer の深度 readback が無いため描画ループには未接続。

## 5. 実測（Apple M2 / Metal）

| Count | GPU visible | GPU occluded | CPU visible | CPU HZB+判定 ms | GPU HZB ms | GPU cull ms |
|---:|---:|---:|---:|---:|---:|---:|
| 1,024 | 813 | 113 | 813 | 4.6 | 0.060 | 0.017 |
| 16,384 | 13,170 | 2,074 | 13,170 | 7.4 | 0.073 | 0.041 |
| 100,000 | 41,563 | 51,993 | 41,563 | 32.4 | 0.054 | 0.176 |

65,536 では CPU 参照と 2 個差（境界の浮動小数点、描画する側に倒れる）。
詳細は `OCCLUSION_CULLING_BENCHMARKS.md`。

## 6. 制限

- HZB は 1 フレーム遅延。
- 通常 Mesh への Occlusion は未対応。
- Reversed-Z の GPU 対応は未実装（CPU は対応）。
- WebGL2 / CPU の描画統合は未実装。
