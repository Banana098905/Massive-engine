> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# COLLISION FILTERING（P5-C）

## 1. データ

- `layer`: `id.w`（u32、既定 1 = bit0）
- `mask`: `reserved.w`（u32、既定 0xffffffff）
- `trigger`: `inertia.w` bit0
- `static`: inverse mass 0

`world.addRigidBody({ ..., layer, mask, trigger })` または `world.setCollisionFilter(index, { layer, mask, trigger })`。

## 2. 判定

```
if (invMassA === 0 && invMassB === 0) false;       // Static-Static 除外
if ((layerA & maskB) === 0) false;
if ((layerB & maskA) === 0) false;
true;
```

Layer はビットフィールド（1, 2, 4, ...）。既定は layer 1 / mask all。

## 3. Group Filtering

Layer / Mask の組合せでグループを表現する。専用の group ID は持たない。

## 4. Trigger / Sensor

- `trigger: true` の body は Contact を生成してイベントを出すが、Impulse と位置補正を行わない。
- Begin / Stay / End は `collisionEvents` で取得。
- Trigger 同士はフィルタ次第で検出可能。

## 5. 既存 Event System との互換

- 既存 `PhysicsWorld` / `RigidBodyWorld` のイベント API は変更しない。
- GPU World のイベントは独立しており、必要ならアプリ側で既存イベントへ橋渡しする。
- `fromPhysicsWorld` は形状・位置・速度・質量を取り込み、layer/mask は既定値になる。

## 6. テスト

- Layer/Mask 不一致で接触 0、一致で接触 > 0。
- Trigger の Begin / Stay / End。
- Static-Static の除外。
