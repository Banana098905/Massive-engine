> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# P5 INTEGRATION ARCHITECTURE（P5-G）

最終更新: P5-G GPU Physics & Simulation Integration / Final QA
対象: `src/physics-integration.js`, `src/engine.js`

## 1. 統合モデル

```
Engine
 ├─ physicsSimulation (PhysicsSimulation)  ← P5-G の統一ファサード
 │    ├─ backends  (PhysicsBackendManager) … システムごとの実方式
 │    ├─ scheduler (PhysicsScheduler)      … 固定ステップ / tick
 │    ├─ pipeline  (PhysicsPipeline)       … 12 段階と計測
 │    ├─ resources (PhysicsResourceManager)… 各システムの Buffer 集計
 │    └─ debug     (PhysicsDebugRenderer)  … Contact / Node / Particle の可視化データ
 ├─ gpuPhysics  (P5-A/B/C)
 ├─ softBodies  (P5-D)
 ├─ particles   (P3-B)
 ├─ fluids      (P5-F)
 ├─ culling / meshlets / gpuDriven / skinning (P3/P4)
 └─ physics / rigid (既存 CPU Physics)
```

## 2. 既存 API との関係

- `PhysicsSimulation` は各システムを**置き換えない**。`attach(kind, object)` で参照し、
  パイプラインから駆動する。
- 既存の `engine.physics`（CPU PhysicsWorld）と `engine.rigid` は変更しない。
- 各サブシステムの API（`step`, `update`, `dispose` 等）はそのまま使える。
- 二重更新を避けるため、Engine の自動更新に登録済みのシステムを Simulation でも駆動する場合は
  自動更新から外す（`_unsubscribe()`）。Lab では Particle に対して行う。

## 3. 処理順序（12 段階）

`input-collection → force-application → broad-phase → narrow-phase →
collision-resolution → rigid-body → soft-body → particle-interaction → fluid →
transform-synchronization → event-dispatch → render-synchronization`

- Broad/Narrow Phase は Rigid/Collision の内部で実行されるため、統一パイプラインの該当段階は
  フック（現状は集計のみ）。
- 実際の依存関係: Rigid の衝突解決 → Soft → Particle → Fluid → Transform 同期 → イベント。
- 各段階の時間は `pipeline.timings` に記録する。

## 4. 固定ステップ

`PhysicsScheduler` は既存 `FixedTimestep` を再利用する。
`step(dt)` は同期、`stepAsync(dt)` は GPU Hybrid（Rigid の readback 等）を await する。
描画フレームと simulation tick は分離される。

## 5. リソース管理

`PhysicsResourceManager` に各システムの Buffer サイズ・件数の provider を登録し、
`stats().resources` で合計を取得する。所有権は各 Manager（Particle / Culling / Skinning /
Meshlet / GPU Driven / GPU Physics / Soft Body / Fluid）にあり、Simulation は集計のみ。

## 6. Debug Renderer

`PhysicsDebugRenderer` は GPU デバッグ描画そのものではなく、Contact / Node / Particle / Line の
データを収集する。実際の可視化は各 Lab の InstancedMesh / 2D Canvas が行う。

## 7. STUDIO 統合

**MASSIVE ENGINE STUDIO のソースはこのリポジトリに存在しない**ため、Studio の UI・Renderer 接続・
Debug Visualization を統合したとは報告できない。接続面は `engine.physicsSimulation` と
`engine.advanced` に用意した。Studio 実体の受領後に最小接続を行う（未実施）。

## 8. 制限

- システム間の双方向連成は限定的（Rigid × Soft / Fluid は一方通行の Collider）。
- Soft Body / Fluid のソルバは CPU（GPU ソルバ未実装）。
- GPU で実行していない機能は `backends.describe()` で cpu / unsupported と表示する。
