> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# IMPLEMENTATION REPORT（P5-F GPU Fluid Simulation Foundation）

納品: `MASSIVE-ENGINE-3.0-P5-F-GPU-FLUID-SIMULATION-FOUNDATION.zip`
ベース: P5-D（**P5-E の納品物はこの環境に存在しない**ため。P5-E の変更があれば再統合が必要）

## 1. 実装した機能
FluidWorld / FluidSolver / FluidParticle / FluidMaterial / FluidField / FluidGrid / FluidBoundary / FluidEmitter / FluidCollider / FluidRendererBridge / FluidSimulationManager / FluidBuffer。SPH による密度・圧力・圧力力・粘性・表面張力基盤、重力、境界（plane/box/sphere）、速度・位置積分、固定ステップ、substeps、Uniform Grid（nested Map）近傍探索、InstancedMesh 同期、Fluid Lab、CPU ベンチ、単体 5 テスト。

## 2. GPU で実際に処理している機能
**なし。** WebGPU Compute ソルバは未実装。`effectiveMode` は常に `'cpu'`。

## 3. CPU フォールバックの機能
近傍探索、密度、圧力、力、積分、境界、状態更新、描画同期のすべて。WebGL2 / WebGPU とも同じ CPU 実装。

## 4. テスト結果
- 単体（`npm test`）: **523 / 523 PASS**（Fluid 5 件を含む）
- 既存 GPU E2E: 全スイート PASS
- Fluid のブラウザ E2E: 未追加（Lab は含むが自動テストなし）

## 5. ベンチマーク結果（CPU / Apple M2 / Node.js）
| Particles | Total ms | Density ms | Pressure ms | Neighbor ms | Integrate ms | Memory KB |
|---:|---:|---:|---:|---:|---:|---:|
| 1,000 | 2.99 | 1.57 | 0.01 | 0.05 | 2.52 | 44.9 |
| 5,000 | 15.45 | 7.82 | 0.05 | 0.20 | 11.45 | 224.6 |
| 10,000 | 48.01 | 14.28 | 0.10 | 0.51 | 22.58 | 449.2 |
| 50,000 | 56.32 | 27.91 | 0.04 | 1.70 | 25.98 | 2246.1 |

GPU の数値は存在しない（未実装）。平均近傍数は上限 64 に近く、密度は過小評価されている。

## 6. 未実装・未検証機能
- WebGPU Compute による SPH（全フェーズ）
- 水面再構築・屈折・泡・表面メッシュ
- Rigid / Soft Body との双方向連成、自己衝突
- 100,000 粒子、他 GPU / OS / ブラウザ / モバイル
- Fluid Lab のブラウザ自動テスト
- P5-E の実体との統合

## 7. ZIP 保存場所
`/Users/funaimamoru/Desktop/Massive engine!!!!!/MASSIVE-ENGINE-3.0-P5-F-GPU-FLUID-SIMULATION-FOUNDATION.zip`

## 8. 次工程への課題
1. WebGPU Compute による SPH（density / pressure / force / integrate / boundary）。
2. 水面再構築と屈折。
3. Rigid / Soft Body との双方向連成。
4. 自己衝突と表面張力の高度化。
5. 100,000 粒子以上の計測と最適化。
6. P5-E の実体との再統合、他 GPU / OS 検証。
