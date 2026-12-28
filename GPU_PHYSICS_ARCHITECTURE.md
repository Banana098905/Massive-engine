> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU PHYSICS ARCHITECTURE（P5-A）

最終更新: P5-A GPU Physics Architecture
対象: `src/gpu-physics.js`, `src/gpu-physics-shaders.js`, `src/engine.js`

## 1. スコープ

P5-A は既存の CPU Physics（`PhysicsWorld`, `RigidBodyWorld`）を置き換えず、
WebGPU Compute による **GPU Physics & Simulation の基盤**を追加する。

- 実装: GPU 状態バッファ、Compute 積分、固定ステップ、CPU/GPU ハイブリッド、
  CPU ミラー、InstancedMesh への直接出力、Lab、テスト。
- 未実装: 本格的な衝突検出・拘束ソルバ・流体・Soft Body（P5-B 以降）。
  地面平面のみ P5-A の最小 Collision として実装。

## 2. レイヤ

```
Engine
 ├─ gpuPhysics (GPUPhysicsManager)
 │    └─ GPUPhysicsWorld × N
 │         ├─ GPUPhysicsScheduler（FixedTimestep 再利用）
 │         ├─ GPUPhysicsBuffer
 │         │    ├─ GPUStateBuffer（192 B/body）
 │         │    └─ params（96 B uniform）
 │         ├─ GPUPhysicsPipeline（Compute + BindGroup）
 │         └─ instance output（任意の InstancedMesh matrix buffer）
 ├─ physics  (既存 CPU PhysicsWorld)
 └─ rigid    (既存 RigidBodyWorld)

WebGPUBackend … Compute / Storage / Indirect
WebGL2Backend … CPU ミラーへフォールバック
```

## 3. ハイブリッド実行

| mode | WebGPU | WebGL2 |
|---|---|---|
| `gpu` | Compute で積分 | CPU ミラー（`effectiveMode='cpu'`） |
| `cpu` | CPU ミラー | CPU ミラー |
| `auto` | body 数しきい値で選択 | CPU ミラー |

- `effectiveMode` で実際の方式を公開する。
- WebGL2 では Compute を偽装しない（GPU バッファも作らない）。
- CPU ミラーは WGSL と同じ式・同じデータレイアウト。

## 4. CPU / GPU の責任

| 処理 | CPU | GPU |
|---|---|---|
| body 追加・初期状態 | ✅ | — |
| 固定ステップ / accumulator | ✅ | — |
| Force / Velocity / Position / 回転積分 | ✅（CPU モード） | ✅（GPU モード） |
| 地面平面 / AABB | ✅（CPU） | ✅（GPU） |
| instance matrix 出力 | ✅（CPU モード） | ✅（GPU、readback なし） |
| 状態の readback | 明示 API のみ | — |

## 5. 既存 Physics との互換

- `fromPhysicsWorld(world)` … 既存 body の位置・速度・半径・質量を取り込む。
- `applyToPhysicsWorld(world)` … 結果を既存 `pos` / `vel` へ書き戻す。
  GPU モードでは先に `readState()` を呼ぶ（`_cpu` キャッシュを最新化する）。
- 既存 `PhysicsWorld` / `RigidBodyWorld` の API・挙動は変更しない。

## 6. Renderer 連携

- `bindInstanceOutput(instancedMesh)` で InstancedMesh の matrix buffer を Compute の出力先にする。
- 描画のための readback は行わない（GPU が行列を書く）。
- 色・初期行列は bind 時に 1 回同期し、以後 Renderer は再アップロードしない。
- 位置の検証・互換ブリッジ用に `readState()` を提供する（描画経路では使わない）。

## 7. 安定性

- `maxBodies` による容量固定。超過は `E_BUFFER_LIMIT`。
- Buffer は step ごとに再確保しない（容量が足りれば再利用）。
- `pause / resume / reset / resetState`。
- Device Lost: `step` / `readState` は `E_DEVICE_LOST`。
- 数値: 速度上限 1000、damping、クォータニオン正規化、invMass=0 の静的 body。

## 8. 制約

- Constraint ソルバ・本格衝突・流体・Soft Body は未実装。
- GPU モードの `applyToPhysicsWorld` は `readState()` 後に呼ぶ必要がある。
- instance 出力は WebGPU のみ。
- CPU と GPU は同じ式だが f32 の丸めで完全一致はしない（実測最大誤差 7.2e-7）。
- Device Lost の自動復帰は無い。
- 実 GPU 検証は Apple M2 / Metal のみ。
