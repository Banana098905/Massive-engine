> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU PHYSICS COMPATIBILITY（P5-A）

| 環境 | GPU Compute 物理 | CPU ミラー | 検証 |
|---|---|---|---|
| macOS 26.7.2 / Apple M2 / Chromium / WebGPU (Metal) | ✅ | ✅ | **実測**（実 GPU E2E 5/5） |
| 同 / WebGL2 | ❌（Compute 非対応） | ✅ | **実測**（CPU フォールバック） |
| Firefox | 未検証 | 未検証 | 環境なし |
| Safari / WebKit | 未検証 | 未検証 | 環境なし |
| Windows / Linux GPU | 未検証 | 未検証 | 環境なし |
| iOS / Android | 未検証 | 未検証 | 環境なし |

## 機能差

| 機能 | WebGPU | WebGL2 |
|---|---|---|
| GPU 積分（Compute） | ✅ | ❌ |
| CPU ミラー積分 | ✅ | ✅ |
| 固定ステップ / accumulator | ✅ | ✅ |
| InstancedMesh への GPU 直接出力 | ✅ | ❌ |
| 既存 PhysicsWorld との互換 | ✅ | ✅ |
| GPU 時間（timestamp-query） | ✅（対応アダプタ） | ❌ |

WebGL2 で `mode:'gpu'` を指定しても `effectiveMode` は `'cpu'` で、GPU で実行したようには表示しない。
`engine.gpuPhysics.supported` と `world.gpuSupported` で判定できる。

SwiftShader はソフトウェア実装であり、実 GPU の性能値ではない（レポートの `adapterMode` で区別）。

## 6. P5-B GPU Rigid Body

| 機能 | WebGPU | WebGL2 |
|---|---|---|
| GPU 積分 | ✅ | ❌ |
| CPU ミラー積分 | ✅ | ✅ |
| Collision Solver（Sphere / AABB / Plane） | ✅（CPU） | ✅（CPU） |
| Constraint Solver（Distance / Fixed / Hinge 近似） | ✅（CPU） | ✅（CPU） |
| Instance Matrix 出力 | ✅ | ❌ |
| Hybrid `stepAsync` | ✅ | ✅（CPU のみ） |
| GPU timestamp（積分） | ✅（対応時） | ❌ |

Collision / Constraint は CPU で実行される。WebGPU でも「GPU で衝突を解いた」とは表示しない。
`world.stats.lastSolveMs` が CPU Solver の時間、`readTiming()` が GPU 積分の時間。

## 7. P5-C GPU Collision Detection

| 機能 | WebGPU | WebGL2 |
|---|---|---|
| GPU Broad Phase（Spatial Hash） | ✅ | ❌ |
| CPU Broad Phase（SAP / Hash / BVH / AUTO） | ✅ | ✅ |
| CPU Narrow Phase（Sphere / AABB / Plane） | ✅ | ✅ |
| GPU Narrow Phase / Contact / Solver | ❌ 未実装 | ❌ |
| Layer / Mask / Trigger / Begin-Stay-End | ✅ | ✅ |
| `effectiveMode` | cpu / gpu / auto | cpu |

GPU Broad Phase が overflow した場合は CPU Broad Phase へ戻る。GPU で実行していない処理を
GPU 対応とは表示しない。

## 8. P5-D Soft Body

| 機能 | WebGPU | WebGL2 |
|---|---|---|
| CPU XPBD ソルバ | ✅（effectiveMode='cpu'） | ✅（cpu） |
| GPU Compute ソルバ | ❌ 未実装 | ❌ |
| Plane / Sphere / Box Collider | ✅（CPU） | ✅（CPU） |
| 自己衝突 | ❌ | ❌ |
| 体積保存 | ❌ | ❌ |
| Rigid Body との双方向連成 | ❌（一方通行 Collider） | ❌ |
| Geometry 反映 | ✅（CPU 同期） | ✅ |
| GPU バッファ直接更新 | ❌ | ❌ |

WebGPU でも Soft Body は CPU で解く。`engine.softBodies.effectiveMode` は常に `'cpu'`。
GPU で実行したようには表示しない。

## 9. P5-F Fluid

| 機能 | WebGPU | WebGL2 |
|---|---|---|
| SPH ソルバ（CPU） | ✅（effectiveMode='cpu'） | ✅（cpu） |
| GPU Compute ソルバ | ❌ 未実装 | ❌ |
| Neighbor Search / Grid | ✅（CPU） | ✅ |
| Boundary（plane / box / sphere） | ✅（CPU） | ✅ |
| InstancedMesh 描画同期 | ✅（CPU） | ✅ |
| 水面再構築・屈折・双方向連成 | ❌ | ❌ |

WebGPU でも Fluid は CPU で解く。`engine.fluids.effectiveMode` は常に `'cpu'`。
