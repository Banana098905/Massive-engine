> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU RIGID BODY ARCHITECTURE（P5-B）

最終更新: P5-B GPU Rigid Body Simulation
対象: `src/gpu-physics.js`, `src/gpu-collision.js`, `src/gpu-physics-shaders.js`

## 1. スコープ

P5-A の GPU Physics 基盤（状態バッファ・固定ステップ・CPU ミラー）の上に、
Rigid Body の形状・衝突応答・拘束・Scene/Renderer 連携を追加する。

- 実装: GPURigidBody ハンドル、Sphere / AABB Box / Plane、Sweep and Prune broadphase、
  Sphere-Sphere / Sphere-Box / Box-Box / Plane narrowphase、Impulse 応答（反発・摩擦・位置補正）、
  Distance / Fixed / Hinge 拘束（CPU）、Hybrid ステップ、Lab、テスト、ベンチ。
- 未実装: GPU 上の衝突検出・接触ソルバ、OBB、Capsule、メッシュ衝突、Sleeping、
  角運動を含む接触 Impulse、GPU 拘束ソルバ（P5-C 以降）。

## 2. レイヤ

```
Engine
 ├─ gpuPhysics (GPUPhysicsManager)
 │    └─ GPUPhysicsWorld
 │         ├─ GPUStateBuffer / GPUPhysicsBuffer / GPUPhysicsPipeline
 │         ├─ GPUCollisionSolver（CPU）
 │         ├─ GPUConstraintSystem（CPU）
 │         └─ GPURigidBody handles
 ├─ physics (既存 PhysicsWorld)
 └─ rigid   (既存 RigidBodyWorld)
```

## 3. CPU / GPU の責任

| 処理 | GPU | CPU |
|---|---|---|
| Gravity / Force / Torque | ✅（Compute） | ✅（ミラー） |
| Linear / Angular / Position / Rotation 積分 | ✅ | ✅ |
| Quaternion 正規化 | ✅ | ✅ |
| Plane クランプ | ✅ | ✅ |
| Broadphase / Narrowphase | ❌（P5-B では未実装） | ✅ |
| Contact 応答（反発・摩擦・補正） | ❌ | ✅ |
| Constraint ソルバ | ❌ | ✅ |
| Instance Matrix 出力 | ✅ | ✅（CPU モード / Solver 後） |
| Scene Transform 同期 | — | ✅（差分更新） |

**GPU で実行していない処理を GPU 対応とは報告しない。** P5-B は「GPU 積分 + CPU Collision/Constraint」の
Hybrid である。

## 4. Hybrid ステップ

`await world.stepAsync(dt)`:

1. Scheduler が固定ステップ数 n を決める。
2. 各 substep で GPU（または CPU）の積分 Compute。
3. n > 0 かつ Collision/Constraint 有効なら:
   - GPU モード: 状態を 1 回 readback → CPU Solver → 状態を upload → instance 行列を CPU で更新。
   - CPU モード: CPU ミラーのまま Solver。
4. tick / stats を更新。

`step(dt)`（同期）は積分のみ。GPU モードで Collision 有効時に呼ぶと `stats.collisionSkipped = true`。
Hybrid は `stepAsync` を使う。

## 5. 形状

| shape | data | 判定 |
|---|---|---|
| Sphere | `position.w` = radius | 球 |
| AABB Box | `reserved.xyz` = half extents、`position.w` = 最大半径 | 軸平行箱（回転は描画のみ） |
| Plane | `groundY`（body ではない） | 水平面 |

Box は回転しても Collider は AABB のまま（OBB は P5-C）。

## 6. 既存 API との互換

- `PhysicsWorld` / `RigidBodyWorld` は変更しない。
- `fromPhysicsWorld()` / `applyToPhysicsWorld()` で相互変換。
- GPU モードで `applyToPhysicsWorld()` を使う前に `readState()` が必要（`_cpu` キャッシュ更新のため）。

## 7. 安定性

- 速度上限・damping・クォータニオン正規化。
- Solver 反復（既定 4、Lab は 6）。
- 最終安全クランプで地面を突き抜けない。
- 位置補正（slop / correction）。
- 非有限値を検出（ベンチで `nonFinite` を記録）。

## 8. 制限

- Collision は CPU。GPU timestamp は積分のみ。
- 接触 Impulse は線形のみ（角速度への Impulse は未実装）。
- Constraint は近似（Hinge は軸周り角度のクランプのみ）。
- Sleeping は未実装。
- WebGL2 は CPU ミラー + CPU Solver（GPU を偽装しない）。
- Device Lost の自動復帰なし。
