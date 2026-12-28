> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU PHYSICS DATA LAYOUT（P5-A）

対象: `GPU_PHYSICS_LAYOUT`, `GPU_PHYSICS_STRIDE = 192`, `GPU_PHYSICS_FLOATS = 48`。

## 1. Body（192 bytes / 48 floats）

| float offset | WGSL field | 内容 |
|---|---|---|
| 0 | position | xyz=位置, w=半径 |
| 4 | orientation | クォータニオン xyzw |
| 8 | velocity | xyz=線速度, w=線形減衰 |
| 12 | angularVelocity | xyz=角速度, w=角減衰 |
| 16 | force | xyz=外力, w=逆質量 |
| 20 | torque | xyz=トルク, w=質量 |
| 24 | inertia | xyz=逆慣性, w=フラグ |
| 28 | id (vec4u) | x=ID, y=形状, z=生存, w=スリープ |
| 32 | aabbMin | xyz=境界最小 |
| 36 | aabbMax | xyz=境界最大 |
| 40 | prevPosition | 前位置（将来の補間・CCD 用） |
| 44 | reserved | 将来拡張 |

## 2. Params（96 bytes）

| vec4 | 内容 |
|---|---|
| gravity | xyz=重力, w=dt |
| settings | x=反発, y=地面 Y, z=地面有効, w=body 数 |
| boundsMin | 将来のワールド境界 |
| boundsMax | 将来のワールド境界 |
| flags (vec4u) | x=instanceCount, y=フラグ（bit0 地面, bit1 instance 出力）, z=tick, w=substep |

## 3. 拡張方針

- 剛体の形状・慣性テンソル・拘束・接触キャッシュを追加する場合は `reserved` と
  別バッファ（contact buffer 等）を使う。
- 配列は body ごとの AoS で、vec4 単位に揃えている（WGSL の alignment と一致）。
- CPU ミラーは同じ `Float32Array` を共有する。
- `id` は `vec4u` なので `Uint32Array` ビューで読み書きする。

## 4. 検証

- `GPU_PHYSICS_STRIDE === GPU_PHYSICS_FLOATS * 4 === 192`。
- 単体テストで各オフセットと CPU/GPU の一致を確認。
- `readState()` は同じレイアウトの `Float32Array` を返す。
