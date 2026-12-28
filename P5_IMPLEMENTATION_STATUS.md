> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# P5 IMPLEMENTATION STATUS（P5-G）

分類: **Implemented / Partially Implemented / CPU Fallback / Experimental / Unsupported / Not Tested**。
すべて実測・実装に基づく。SwiftShader は実 GPU とは区別する。

## 1. システム別

| システム | 状態 | GPU 実行 | CPU フォールバック | 備考 |
|---|---|---|---|---|
| GPU Physics Architecture（P5-A） | Implemented | 積分 | ✅ ミラー | 192 B/body、固定ステップ |
| GPU Rigid Body（P5-B） | Implemented（Hybrid） | 積分のみ | ✅ Collision/Constraint | 接触は CPU |
| GPU Collision Detection（P5-C） | Partially Implemented | GPU Broad Phase | ✅ CPU Broad/Narrow/Solver | GPU Narrow/Solver 未実装 |
| GPU Soft Body（P5-D） | CPU Fallback | ❌ | ✅ XPBD | GPU ソルバ未実装 |
| GPU Fluid（P5-F） | CPU Fallback | ❌ | ✅ SPH | GPU ソルバ未実装、P5-E 不在のため P5-D ベース |
| Unified Physics Simulation（P5-G） | Implemented | 各システムに委譲 | ✅ | `engine.physicsSimulation` |

## 2. 機能別

| 機能 | 状態 |
|---|---|
| 固定ステップ / accumulator / substeps | Implemented |
| WebGPU Compute 積分・カリング・Broad Phase・Command 生成 | Implemented |
| HZB / Occlusion（前フレーム） | Implemented（Experimental: 時間的誤判定対策あり） |
| Meshlet / Cluster Culling | Implemented |
| GPU Driven Rendering | Implemented（Draw Call は group 数） |
| GPU Narrow Phase / Contact 生成 / Solver | Unsupported（P5-C で未実装） |
| GPU Soft Body / Fluid Solver | Unsupported（CPU Fallback） |
| 間接 dispatch | Unsupported |
| Device Lost 自動復帰 | Unsupported |
| Firefox / Safari / モバイル / 他 GPU | Not Tested |
| MASSIVE ENGINE STUDIO 統合 | Not Tested（Studio の実体が無い） |
| P5-E | Not Tested（納品物がこの環境に無い） |

## 3. ブラウザ/Backend

| Backend | 状態 |
|---|---|
| Chromium + WebGPU + Metal（Apple M2） | Implemented / 実測 |
| Chromium + WebGL2 | Implemented（CPU 代替） / 実測 |
| Chromium + SwiftShader | Experimental（実 GPU ではない） |
| Firefox / Safari / モバイル | Not Tested |

## 4. テスト内訳

- 単体（直列）: 528 件（P5-G の 5 件を含む）
- 実 GPU E2E: 既存 93 件 + P5-G 最終 QA 3 件
- WebGL2 ブラウザスイート: 既知の間欠的 GL エラーあり

## 4. P5-H 追記
GPU Narrow Phase / Contact Generation / Overflow Detection は Implemented（WebGPU Compute、実 GPU 検証）。GPU Contact Solver と World Solver 接続は未実装。詳細は `P5_H_IMPLEMENTATION_STATUS.md`。

## 5. P5-H2 追記
GPU Contact Solver（Jacobi + 固定小数点 Atomic、Angular Impulse）と `stepAsync` 統合は Implemented（実 GPU 検証）。CPU Solver は残存し、Overflow 時は CPU 経路へ戻る。Warm Starting・Sleeping・GPU 位置補正は Unsupported。詳細は `P5_H2_IMPLEMENTATION_STATUS.md` と `GPU_CONTACT_SOLVER.md`。

## 6. P5-I 追記
GPU XPBD の主要計算（Prediction / Solve / Velocity / Collision）は Implemented（Constraint Coloring, WebGPU）。Normal Update と Mesh 同期は CPU Fallback。詳細は `P5_I_IMPLEMENTATION_STATUS.md` と `SOFT_BODY_GPU.md`。
