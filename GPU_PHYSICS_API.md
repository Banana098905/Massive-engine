> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU PHYSICS API（P5-A）

対象: `src/gpu-physics.js`。公開名は `MassiveEngine.*`。

## 1. クイックスタート

```js
const engine = new MassiveEngine.Engine({ canvas, backend: 'webgpu' });
await engine.initializeAsync();

const world = await engine.gpuPhysics.create({
  maxBodies: 1024,
  gravity: [0, -9.81, 0],
  fixedTimeStep: 1 / 60,
  maxSubSteps: 4,
  mode: 'auto',          // 'cpu' | 'gpu' | 'auto'
  ground: true, groundY: -1, restitution: 0.4
});
world.addBody({ position: [0, 3, 0], radius: 0.5, mass: 1 });
world.step(dt);          // 固定ステップ + accumulator
```

## 2. GPUPhysicsManager（`engine.gpuPhysics`）

| メンバ | 説明 |
|---|---|
| `create(config)` → `Promise<GPUPhysicsWorld>` | World を作成 |
| `destroy(world)` | 1 つ破棄 |
| `worlds` | 生存 World |
| `supported` | WebGPU Compute が使えるか |
| `mode` / `effectiveMode` | 既定モード / 実際 |
| `autoGpuThreshold` | auto の body 数しきい値 |
| `dispose()` | 全て破棄（冪等） |

## 3. GPUPhysicsWorld

### プロパティ

`bodyCount`, `maxBodies`, `gravity`, `groundY`, `ground`, `restitution`,
`linearDamping`, `angularDamping`, `effectiveMode`, `gpuSupported`, `scheduler`,
`buffer`, `pipeline`, `stats`, `tick`, `paused`, `cpuState`。

`stats`: `{ tick, substeps, bodies, gpuSteps, cpuSteps, lastCpuMs, lastGpuMs, bufferBytes, instanceOutput, lastReadbackBytes }`。

### メソッド

| メソッド | 説明 |
|---|---|
| `initialize()` | GPU リソース / パイプライン準備（WebGL2 は no-op） |
| `addBody({ position, radius, mass, velocity, angularVelocity, orientation, invInertia })` | body 追加。戻り値は index |
| `setMode('cpu'|'gpu'|'auto')` | モード変更 |
| `step(dt)` | 1 フレーム。実行した substep 数を返す |
| `pause()` / `resume()` | 一時停止 / 再開 |
| `reset()` | Scheduler と tick をリセット（状態は保持） |
| `resetState()` | 初期状態へ戻す（`captureInitialState()` 後） |
| `captureInitialState()` | 現在の状態を初期状態として保存 |
| `setFixedTimeStep(dt)` / `setMaxSubSteps(n)` | 時間設定 |
| `readState({offset,size})` → `Promise<Float32Array>` | GPU からの明示 readback |
| `uploadState()` | CPU 状態を GPU へ |
| `fromPhysicsWorld(world)` | 既存 PhysicsWorld から取り込み |
| `applyToPhysicsWorld(world)` | 結果を既存 PhysicsWorld へ書き戻す（GPU は `readState()` 後） |
| `bindInstanceOutput(instancedMesh)` | matrix buffer を Compute の出力先に（WebGPU のみ） |
| `readTiming()` → `Promise<number|null>` | 直近 dispatch の GPU 時間 |
| `dispose()` | 冪等 |

## 4. 低レベルクラス

| クラス | 役割 |
|---|---|
| `GPUStateBuffer` | 192 B/body の storage buffer（容量管理・upload） |
| `GPUPhysicsBuffer` | state + params + instance 出力 |
| `GPUPhysicsScheduler` | FixedTimestep のラッパー（tick・pause・reset） |
| `GPUPhysicsPipeline` | ComputePipeline / BindGroup / timestamp |
| `GPUPhysicsResourceManager` | World の GPU リソース集計 |
| `integrateBodiesCPU(state, count, dt, opts)` | WGSL と同じ CPU ミラー |

## 5. 定数

`PHYSICS_MODES`, `GPU_PHYSICS_STRIDE`, `GPU_PHYSICS_FLOATS`, `GPU_PHYSICS_PARAMS_BYTES`,
`GPU_PHYSICS_LAYOUT`, `GPU_PHYSICS_PIPELINE_STAGES`。

## 6. エラーコード

`E_BACKEND_NOT_READY`, `E_BACKEND_UNSUPPORTED`, `E_BUFFER_LIMIT`, `E_DEVICE_LOST`,
`E_DISPOSED`, `RangeError`, `TypeError`。

## 7. 制限

- Constraint / 本格 Collision / 流体 / Soft Body は未実装（P5-B 以降）。
- instance 出力は WebGPU のみ。
- GPU モードの `applyToPhysicsWorld` は `readState()` が必要。
- Device Lost の自動復帰は無い。
