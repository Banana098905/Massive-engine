> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# FLUID ARCHITECTURE（P5-F）

最終更新: P5-F GPU Fluid Simulation Foundation
ベース: P5-D（**P5-E の納品物はこの環境に存在しないため、最新の実在ベースを使用**）
対象: `src/fluid.js`, `src/engine.js`

## 1. スコープ

SPH（Smoothed Particle Hydrodynamics）による流体基盤を既存 Engine に統合した。

- 実装: `FluidWorld`, `FluidSolver`, `FluidParticle`, `FluidMaterial`, `FluidField`, `FluidGrid`,
  `FluidBoundary`, `FluidEmitter`, `FluidCollider`, `FluidRendererBridge`, `FluidSimulationManager`,
  `FluidBuffer`。密度・圧力・圧力力・粘性・表面張力の基盤・重力・境界・速度/位置積分・固定ステップ・substeps。
- **GPU Compute ソルバは未実装**。WebGPU でも CPU で解き、`effectiveMode` は常に `'cpu'`。
- 本格的な水面再構築、屈折、双方向連成は未実装。

## 2. レイヤ

```
Engine
 └─ fluids (FluidSimulationManager)
      └─ FluidWorld × N
           ├─ FluidBuffer（positions / velocities / forces / densities / pressures / neighborCounts）
           ├─ FluidSolver（FixedTimestep + SPH）
           │    └─ FluidGrid（Uniform Grid / Nested Map）
           ├─ FluidBoundary / FluidCollider
           ├─ FluidEmitter
           ├─ FluidField（gravity / wind / damping）
           ├── FluidRendererBridge（InstancedMesh 同期）
           └─ FluidParticle views
```

## 3. CPU / GPU

| 処理 | GPU | CPU |
|---|---|---|
| Neighbor Search | ❌ | ✅ |
| Density / Pressure / Force | ❌ | ✅ |
| Integration / Boundary | ❌ | ✅ |
| Rendering 同期 | ❌ | ✅（InstancedMesh） |

`engine.fluids.effectiveMode` は常に `'cpu'`。`gpuSupported` はバックエンドが Compute 対応かを返すが、
それは Fluid ソルバを GPU で実行するという意味ではない。

## 4. モード

`FLUID_MODES = ['cpu']`。GPU モードは未実装のため存在しない。

## 5. 制限

- 自己衝突・表面メッシュ再構築・屈折・双方向 Rigid/Soft 連成は未実装。
- 近傍数は `maxNeighbors`（既定 64）で打ち切るため、高密度では密度が過小評価される。
- 50,000 粒子まで計測。100,000 は未測定。
- 他 GPU / OS / ブラウザ / モバイルは未検証。
