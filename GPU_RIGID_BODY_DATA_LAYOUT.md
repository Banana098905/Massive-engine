> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU RIGID BODY DATA LAYOUT（P5-B）

基本レイアウトは P5-A の `GPU_PHYSICS_DATA_LAYOUT.md`（192 B / 48 floats）を継承する。
P5-B で意味を追加したフィールド:

| offset | フィールド | P5-B での内容 |
|---|---|---|
| 28 (u32) | id.x / id.y / id.z / id.w | ID / **shape（0=sphere, 1=box）** / alive / sleep |
| 44 | reserved.x/y/z | **box の halfExtents**（sphere は未使用） |
| 3 | position.w | sphere radius（box は最大半径） |
| 19 | force.w | inverse mass |
| 23 | torque.w | mass |
| 24–26 | inertia.xyz | inverse inertia |

## 1. 形状

- **Sphere**: `position.w` を半径として使用。
- **AABB Box**: `reserved.xyz` を half extents として使用。`position.w` は可視化・カリング用の
  最大半径。Collider は軸平行（回転は描画のみ）。
- **Plane**: body ではなく World の `groundY`。

## 2. AABB

`aabbMin` / `aabbMax` は GPU シェーダが毎ステップ更新する。
Sphere は `position ± radius`、Box は `position ± halfExtents`。

## 3. CPU ミラー

`world.cpuState` は同じ `Float32Array` レイアウト。
`GPURigidBody` ハンドルはこの配列へのアクセサを提供する。

## 4. Collision / Constraint

- Collision Solver は同じレイアウトを読み書きする（位置・速度・AABB）。
- Constraint Solver も同じレイアウト（位置・速度・クォータニオン）を読み書きする。
- 追加の接触バッファは永続化しない（毎フレームのローカル配列）。

## 5. 拡張

- `reserved.w` は将来のフラグ用。
- OBB・Capsule・メッシュ衝突を追加する場合は `reserved` と別バッファを使う。
- Sleeping は `id.w` を使う予定（未実装）。
