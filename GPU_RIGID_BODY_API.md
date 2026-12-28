> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU RIGID BODY API（P5-B）

対象: `src/gpu-physics.js`, `src/gpu-collision.js`。

## 1. World と Body

```js
const engine = new MassiveEngine.Engine({ canvas, backend: 'webgpu' });
await engine.initializeAsync();

const world = await engine.gpuPhysics.create({
  maxBodies: 1024, mode: 'gpu',          // 'cpu' | 'gpu' | 'auto'
  gravity: [0, -9.81, 0], ground: true, groundY: 0,
  restitution: 0.25, friction: 0.6,
  collision: true, solverIterations: 6, constraints: true,
  fixedTimeStep: 1 / 60, maxSubSteps: 4
});

const body = world.addRigidBody({ position: [0, 3, 0], radius: 0.5, mass: 1 });
world.addRigidBody({ shape: 'box', halfExtents: [0.5, 0.5, 0.5], position: [1, 3, 0], mass: 2 });

await world.stepAsync(dt);   // GPU 積分 + CPU Collision/Constraint（Hybrid）
world.step(dt);             // 同期（CPU モード or Collision 無効）
```

## 2. GPURigidBody

| メンバ | 説明 |
|---|---|
| `index` | body index |
| `alive` | 生存 |
| `position` / `setPosition(x,y,z)` | 位置 |
| `velocity` / `setVelocity(x,y,z)` | 速度 |
| `orientation` | クォータニオン |
| `mass` / `invMass` / `radius` | 質量・逆質量・半径 |
| `applyForce(x,y,z)` / `applyTorque(x,y,z)` | 力を加える |
| `remove()` | 無効化（冪等） |

## 3. GPUPhysicsWorld の追加

| メンバ | 説明 |
|---|---|
| `addRigidBody(opts)` | body を作りハンドルを返す |
| `getBody(index)` | ハンドル取得 |
| `removeBody(index)` | 無効化（alive フラグ方式） |
| `applyForce(index, [x,y,z])` / `applyTorque` | 外力 |
| `activeBodyCount` | 生存 body 数 |
| `stepAsync(dt)` | Hybrid ステップ |
| `collisionEnabled` / `collisionSolver` / `constraintSystem` | Collision / Constraint |
| `stats.contacts` / `pairs` / `constraintCount` / `lastSolveMs` / `lastReadbackMs` / `collisionSkipped` | 統計 |

`addBody` の形状オプション: `shape: 'sphere' | 'box'`, `halfExtents: [hx,hy,hz]`。

## 4. GPUCollisionSolver

```js
const solver = new MassiveEngine.GPUCollisionSolver({ restitution: 0.3, friction: 0.5, iterations: 4, slop: 0.01, correction: 0.6, groundY: 0 });
const stats = solver.solve(state, bodyCount, dt, { groundY, restitution, friction });
// stats: { pairs, contacts, iterations, maxPenetration }
```

## 5. GPUConstraintSystem

```js
const cs = new MassiveEngine.GPUConstraintSystem();
cs.addDistance(a, b, 1.0, { stiffness: 1 });
cs.addFixed(a, b);
cs.addHinge(a, b, { axis: [0, 1, 0], lower: -0.5, upper: 0.5 });
cs.solve(state, bodyCount, dt);
cs.remove(id); cs.clear();
```

## 6. 定数

`PHYSICS_MODES`, `GPU_PHYSICS_STRIDE`, `GPU_PHYSICS_FLOATS`, `GPU_PHYSICS_LAYOUT`, `GPU_PHYSICS_PIPELINE_STAGES`。

`src/gpu-collision.js` は `SHAPE_SPHERE` / `SHAPE_BOX` を公開する（名前空間直下では既存の
`SHAPE_SPHERE` / `SHAPE_BOX`（PhysicsWorld の形状）と衝突するため再エクスポートしない）。

## 7. エラー

`E_BACKEND_NOT_READY`, `E_BACKEND_UNSUPPORTED`, `E_BUFFER_LIMIT`, `E_DEVICE_LOST`,
`E_DISPOSED`, `RangeError`, `TypeError`。

## 8. 制限

- Collision / Constraint は CPU（GPU では未実装）。
- 接触 Impulse は線形のみ。Sleeping 未実装。
- GPU モードで `applyToPhysicsWorld()` を使う前に `readState()` が必要。
- WebGL2 は GPU を偽装しない。
