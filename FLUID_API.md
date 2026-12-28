> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# FLUID API（P5-F）

## 1. クイックスタート

```js
const fluid = engine.fluids.create({
  maxParticles: 4096, smoothingRadius: 0.5, substeps: 2, iterations: 1,
  material: { viscosity: 0.08, restDensity: 1000, particleRadius: 0.12 },
  gravity: [0, -9.81, 0]
});
fluid.addBoundary({ type: 'box', min: [-4, 0, -4], max: [4, 8, 4] });
fluid.addEmitter({ position: [0, 6, 0], rate: 400, velocity: [0, -1, 0] });
fluid.step(dt);
fluid.syncInstances(instancedMesh);
```

## 2. FluidSimulationManager（`engine.fluids`）

`create(config)`, `step(dt)`, `worlds`, `effectiveMode`（常に cpu）, `gpuSupported`, `dispose()`。

## 3. FluidWorld

| メンバ | 説明 |
|---|---|
| `addParticle({position, velocity})` | 追加（容量超過は -1） |
| `removeParticle(i)` | swap-remove |
| `clearParticles()` | 全削除 |
| `getParticle(i)` | `FluidParticle` ビュー |
| `addBoundary(b)` / `addCollider(c)` / `addEmitter(e)` | 形状・発生器 |
| `step(dt)` | 固定ステップ実行 |
| `syncInstances(im)` | InstancedMesh へ CPU 同期 |
| `statsSnapshot()` | 粒子数・平均密度・平均速度・近傍数・各フェーズ時間・メモリ |
| `positions` / `velocities` / `densities` / `pressures` / `neighborCounts` | SoA 配列 |
| `dispose()` | 解放 |

## 4. 形状・設定

- `FluidMaterial`: density, restDensity, viscosity, pressure, surfaceTension, particleRadius, stiffness, damping, temperature。
- `FluidBoundary`: plane（y）, box（min/max）, sphere（center/radius）, restitution, friction。
- `FluidEmitter`: position, rate, velocity, radius, max, enabled。
- `FluidField`: gravity, wind, damping。
- `FluidGrid`: Uniform Grid / nested Map の近傍探索。

## 5. 定数

`FLUID_MODES`（`['cpu']`）, `FLUID_DEFAULTS`。

## 6. エラー

`E_DISPOSED`, `RangeError`, `TypeError`。

## 7. 制限

- GPU ソルバ未実装（effectiveMode は常に cpu）。
- 水面再構築・屈折・双方向連成・自己衝突は未実装。
