> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU CONSTRAINT SYSTEM（P5-B）

対象: `src/gpu-collision.js` の `GPUConstraintSystem`。

## 1. 実行場所

**CPU**。既存の剛体拘束（`src/rigid/constraints.js`）は `RigidBodyWorld` 用で、
GPU Physics の状態バッファとはデータ形式が異なるため、同じ考え方の軽量ソルバを
GPU Physics 用に実装した。既存 API は変更しない。

## 2. 対応

| 拘束 | 実装 | 内容 |
|---|---|---|
| Distance | ✅ | 2 body 間の距離を目標へ（位置 + 速度投影、stiffness） |
| Fixed | ✅（近似） | 位置を一致させ、速度を平均化し、姿勢を A に合わせる |
| Hinge | ✅（近似） | 軸周りの相対角を lower/upper にクランプ。他の 2 軸は拘束しない |

## 3. API

```js
const cs = new MassiveEngine.GPUConstraintSystem();
const id = cs.addDistance(a, b, 1.0, { stiffness: 1 });
cs.addFixed(a, b);
cs.addHinge(a, b, { axis: [0, 1, 0], lower: -0.5, upper: 0.5 });
cs.solve(state, bodyCount, dt);
cs.remove(id); cs.clear();
```

`iterations`（既定 4）で反復。`solve` は `{ solved, constraints }` を返す。

## 4. 安全策

- 無効 / 破棄済み body（alive=0）や範囲外 index はスキップ。
- 静的 body（invMass=0）でも、もう一方が動的なら解く。
- クォータニオンはクランプ後に正規化される（`quatMul` の結果）。

## 5. 制限

- ヒンジは点拘束ではなく角度制限のみ（アンカーの位置拘束は Distance/Fixed と併用）。
- モーター・リミットの厳密なソルバではない。
- 角速度への Impulse は限定的。
- GPU ソルバは未実装（P5-C 以降）。
