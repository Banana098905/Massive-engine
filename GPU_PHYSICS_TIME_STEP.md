> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU PHYSICS TIME STEP（P5-A）

対象: `GPUPhysicsScheduler`（`FixedTimestep` を再利用）。

## 1. 役割

描画フレームの可変 dt と、物理シミュレーションの固定ステップを分離する。

```js
const world = await engine.gpuPhysics.create({ fixedTimeStep: 1/60, maxSubSteps: 4 });
engine.addUpdate(dt => world.step(dt));
world.tick;       // シミュレーション tick（フレームとは別）
world.scheduler.alpha; // 補間用の端数
```

## 2. アルゴリズム

`FixedTimestep.update(realDt, stepFn)`:

1. 一時停止 / 非正 / 非有限なら 0。
2. `realDt > maxFrameDt` なら clamp（既定 0.25、P5-A の World は `maxDelta` 既定 0.1）。
3. `acc += realDt * timeScale`。
4. `acc >= fixedDt` かつ `substeps < maxSubSteps` の間、`stepFn(fixedDt, tick++)`。
5. 追いつけない端数は `droppedTime` に記録し、`acc` は 1 ステップ未満に。

`GPUPhysicsScheduler` は `totalTicks`・`lastSteps` を持ち、`pause/resume/reset/setTimeScale` を提供する。

## 3. 決定性の基盤

- 固定 `dt`・固定 substep 上限・単一の tick カウンタ。
- CPU ミラーと GPU は同じ順序で同じ式を実行する。
- GPU の f32 演算と CPU の f64 は完全一致しない（実測最大 7.15e-7）。
  ビット単位の再現が必要な場合は CPU モードを使う。
- body 間の相互作用（衝突・拘束）は P5-A には無いため、substep の並列順序に依存しない。

## 4. 設定

| 設定 | 既定 | 説明 |
|---|---|---|
| `fixedTimeStep` | 1/60 | 物理ステップ |
| `maxSubSteps` | 4 | 1 フレームの最大ステップ |
| `maxDelta` | 0.1 | フレーム dt の上限 |
| `timeScale` | 1 | 時間倍率 |
| `pause / resume` | — | 停止 / 再開 |

## 5. 検証

- 単体: 2 ステップ、accumulator の端数、pause/resume、maxSubSteps、reset、timeScale 検証。
- 実 GPU: 10 フレームで tick=10、`step(1/30)` が 2 substep、pause で 0。
