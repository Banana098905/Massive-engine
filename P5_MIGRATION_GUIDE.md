> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# P5 MIGRATION GUIDE（P5-G）

## 1. 互換性の原則
P5-A〜F は追加のみで、既存 API の削除・改名は行っていない。`Engine` の既存プロパティ
（`physics`, `rigid`, `particles`（CPU）等）は維持される。

## 2. 新しい入口
| 用途 | API |
|---|---|
| 統一シミュレーション | `engine.physicsSimulation`（`PhysicsSimulation`） |
| 統合描画設定 | `engine.advanced`（`AdvancedRenderingManager`, P4-D） |
| GPU 剛体 | `engine.gpuPhysics.create()` |
| 軟体 | `engine.softBodies.create()` |
| 流体 | `engine.fluids.create()` |
| Meshlet | `engine.meshlets.attach()` |
| GPU Driven | `engine.gpuDriven.initialize()` |

## 3. 統合の使い方
```js
const sim = engine.physicsSimulation;
sim.attach('rigid', rigidWorld);
sim.attach('softBody', softBody);
sim.attach('particle', particleSystem);
sim.attach('fluid', fluidWorld);
sim.setMode('gpu');
sim.step(dt);            // 同期
await sim.stepAsync(dt);  // GPU Hybrid
const stats = sim.stats();
```
Engine の自動更新と二重に動かさないこと。必要な場合は `_unsubscribe()` で自動更新から外す。

## 4. 非互換・注意
- WebGL2 では Compute 依存機能は動かない（`backends.describe()` を確認）。
- Soft Body / Fluid は GPU ソルバ未実装で常に CPU。
- GPU Rigid の Collision は CPU で、`stepAsync()` が必要。
- P5-E の納品物がこの環境に無いため、P5-E の変更との統合は未実施。

## 5. 既存プロジェクトの移行
既存の `PhysicsWorld` を使い続けてよい。GPU 機能は必要なものだけを追加する。
`engine.physicsSimulation` を使わなくても各 Manager を直接利用できる。
