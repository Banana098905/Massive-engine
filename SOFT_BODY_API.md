> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# SOFT BODY API（P5-D）

## 1. クイックスタート

```js
const sb = engine.softBodies.create({
  geometry,
  material: { stiffness: 0.8, damping: 0.02, compliance: 0, density: 1, friction: 0.4, restitution: 0.1 },
  iterations: 8, substeps: 2,
  gravity: [0, -9.81, 0],
  fixedTimeStep: 1 / 60,
  colliders: [{ type: 'plane', y: 0 }]
});
sb.pin([0, 1]);
sb.addCollider({ type: 'sphere', center: [0, 1, 0], radius: 1 });
sb.step(dt);          // 固定ステップ
sb.syncGeometry();    // 描画へ反映
sb.dispose();
```

## 2. SoftBodyManager（`engine.softBodies`）

| メンバ | 説明 |
|---|---|
| `create(config)` | SoftBody を作る |
| `step(dt)` | 全 Body を進める |
| `effectiveMode` | 常に `'cpu'`（GPU ソルバ未実装） |
| `gpuSupported` | バックエンドが Compute 対応か（実行方式とは別） |
| `dispose()` | 冪等 |

## 3. SoftBody

| メンバ | 説明 |
|---|---|
| `positions` / `prevPositions` / `velocities` / `normals` / `restPositions` / `invMass` | SoA 状態 |
| `constraints` / `colliders` / `triangles` | データ |
| `nodeCount` / `constraintCount` / `memoryBytes` | 集計 |
| `getNode(i)` | `SoftBodyNode` ビュー |
| `pin(indices)` / `unpin(indices)` | invMass 0 / 復帰 |
| `addCollider({type, ...})` / `clearColliders()` | plane / sphere / box |
| `step(dt)` | 実行した substep 数 |
| `syncGeometry()` | Geometry へ位置・法線を反映 |
| `statsSnapshot()` | nodes / constraints / contacts / memory / mode |
| `dispose()` | データ解放 |

`SoftBodyNode`: `position`, `velocity`, `normal`, `invMass`, `restPosition`。

## 4. SoftBodyMaterial

`stiffness`（0〜1）, `damping`, `compliance`, `density`, `friction`, `restitution`,
`volumePreservation`（保存のみ。体積保存は未実装）。

## 5. 定数

`SOFT_NODE_STRIDE`（96）, `SOFT_NODE_FLOATS`（24）, `SOFT_CONSTRAINT_BYTES`（16）,
`SOFT_BODY_MODES`（`['cpu']`）。

## 6. エラー

`E_DISPOSED`, `RangeError`, `TypeError`。

## 7. 制限

- GPU ソルバ未実装（常に CPU）。
- 自己衝突・体積保存・Rigid Body との双方向連成は未対応。
- WebGL2 でも CPU 実行。
