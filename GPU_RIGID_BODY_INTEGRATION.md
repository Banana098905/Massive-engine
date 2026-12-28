> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU RIGID BODY INTEGRATION（P5-B）

対象: `GPUPhysicsWorld.bindInstanceOutput()` / `_writeInstanceOutputCPU()`、Lab。

## 1. Scene / Renderer 連携

| 項目 | 方式 |
|---|---|
| Body → 描画 | `bindInstanceOutput(instancedMesh)` で matrix buffer を Compute が直接更新 |
| CPU モード | 同じ matrix buffer へ `queue.writeBuffer` |
| Collision 後 | CPU Solver の結果を state へ書き、instance 行列を CPU で更新（Hybrid） |
| Body 生成 / 削除 | `addRigidBody` / `removeBody`。削除時は matrix を 0 にして残像を消す |
| Pause / Resume | Scheduler の pause / resume。描画は継続 |
| Reset | `resetState()` が初期状態へ戻し、instance 行列も更新 |
| Simulation Tick | `world.tick`（描画フレームとは独立） |
| Readback | Hybrid Solver で 1 フレーム 1 回。描画専用の readback はしない |

## 2. 描画の流れ（Hybrid GPU）

1. `stepAsync(dt)` が GPU で n substep 積分。
2. 状態を 1 回 readback。
3. CPU Collision / Constraint Solver。
4. 状態を upload。
5. instance matrix を CPU で更新（Solver 後の位置を反映）。
6. Engine の RenderPass が描画。

matrix の更新は CPU 書き込みだが、**Solver が CPU にある以上、その結果を反映するには必要**である。
GPU で Collision を解く P5-C 以降では Solver 結果も GPU に残せる。

## 3. Lab

`examples/gpu-rigid-body-lab.html`:

- Sphere / Box 生成、Plane（地面）
- 重力 ON/OFF、CPU / GPU / AUTO、Pause / Resume、Reset
- Fixed Timestep / Substeps / Body 数
- カメラ操作（OrbitControls）
- 統計: Total / Active / Sleeping（未実装表示）/ Collision / Contact / Tick /
  CPU 時間 / GPU 時間（timestamp）/ 同期時間 / Effective Mode

Box は半透明の AABB オーバーレイで表示する（球としても描画される）。
数値はすべて実システムから取得し、未実装は「n/a（未実装）」と表示する。

## 4. 制限

- Meshlet / GPU Driven との同時適用は未対応（既存の制限）。
- Box の回転は AABB 判定に反映されない。
- Sleeping は未実装。
- WebGL2 は CPU Solver のみ。
