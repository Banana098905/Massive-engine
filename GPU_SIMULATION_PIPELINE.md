> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU SIMULATION PIPELINE（P5-A）

対象: `GPUPhysicsWorld._substep()` / `gpuPhysicsShader()`。

## 1. 段階

`GPU_PHYSICS_PIPELINE_STAGES`:

1. `state-update` … 状態バッファ（初回 / 変更時のみ upload）
2. `force-integration` … 重力 + 外力 → 速度
3. `velocity-integration` … damping・速度上限
4. `position-integration` … 位置
5. `constraint-processing` … P5-A は地面平面のみ（拘束ソルバは未実装）
6. `collision-processing` … P5-A は地面平面のみ（本格衝突は未実装）
7. `state-synchronization` … AABB 更新・instance 出力
8. `physics-result-application` … InstancedMesh matrix / 既存 PhysicsWorld への反映

## 2. 順序と依存関係

```
params（dt, gravity, ground, bodyCount, flags）
  ↓
state buffer（read_write）
  ↓  force → velocity → position → orientation
ground plane（position と velocity の両方を補正）
  ↓
AABB
  ↓
instance matrix（任意、readback なし）
  ↓
state buffer へ書き戻し
```

- 1 invocation = 1 body。body 間の相互作用は P5-A には無い（衝突・拘束が未実装のため）。
- したがって dispatch 間の順序依存は無く、1 回の dispatch で完結する。
- 固定ステップの各 substep は独立した dispatch。

## 3. CPU ミラー

`integrateBodiesCPU()` は同じ順序で同じ式を実行する:

```
invMass > 0:
  v += (gravity * invMass + force * invMass) * dt
  v *= max(0, 1 - linearDamping * dt)
  v を maxSpeed で clamp
  p += v * dt
  地面 clamp + restitution
  w += torque * invInertia * dt; w *= angular damping
  q = normalize(q + 0.5 * dt * (w,0) * q)
  AABB 更新
  force / torque クリア
```

CPU と GPU の最大誤差は実測 **7.15e-7**（32 body × 10 step、Apple M2 / Metal）。

## 4. 将来の段階（P5-B 以降）

- broadphase / narrowphase / contact solver
- 拘束（hinge 等）の GPU ソルバ
- 流体（SPH / PBD）
- Soft Body / Cloth
- 間接 dispatch と GPU ワークグラフ
- GPU 上の broadphase のためのソート

P5-A ではこれらを先取りしない。
