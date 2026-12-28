> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# CONTACT GENERATION（P5-C）

対象: `GPUCollisionSolver.solve()` の Contact 配列と `GPUPhysicsWorld._processContactEvents()`。

## 1. Contact

```
{ a, b, nx, ny, nz, pen, px, py, pz, key, trigger }
```

- `key = pairKey(a.i, b.i)`（Plane は body と固定 ID）。
- `pen` は貫通深さ、`p` は接触点。
- 1 ペア 1 接触。

## 2. 生成順

1. Broad Phase の候補ペア
2. Layer / Mask / Static-Static フィルタ
3. Narrow Phase
4. Plane 接触
5. Solver（反発・摩擦・位置補正、反復）

## 3. イベント（Begin / Stay / End）

- フレームごとに `key` を比較。
- 新規 → `begin`、継続 → `stay`、消滅 → `end`。
- `world.collisionEvents` にそのフレームの配列、`world.onCollisionEvent` にコールバック。
- Trigger（sensor）もイベントを出すが、Solver は応答しない。
- 既存の `PhysicsWorld` のイベント API は変更しない（GPU World 側の独立したイベント）。

## 4. 重複処理の防止

- Broad Phase の出力は重複除去済み。
- Contact は 1 ペア 1 件。
- イベントは key で管理。

## 5. Solver 分離

- Contact 生成 → `lastContacts` に保存。
- Solver はその配列を反復処理（将来の並列 Solver に拡張可能）。
- 統計: `pairs`, `contacts`, `broadphaseMs`, `narrowphaseMs`, `solveMs`, `maxPenetration`。

## 6. 制限

- Manifold は 1 点。
- Warm starting は無い。
- 角 Impulse は無い。
- Trigger の Enter/Exit は Begin/End と同義（`trigger` フラグで区別）。
