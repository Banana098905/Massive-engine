> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# FRUSTUM MATHEMATICS（P3-C）

対象: `src/gpu-culling.js`（`FrustumPlane`, `extractFrustumPlanes`, `BoundingSphere`, `BoundingBox`）と
`src/math.js` の既存 `Frustum`。

## 1. 座標系と行列の規約（既存エンジン）

- 行列は **列優先（column-major）** の 4×4。`m[column * 4 + row]`。
- 右手系、カメラは **-Z 方向**を見る。
- `PerspectiveCamera` / `OrthographicCamera` の射影行列は既存 `math.js` の
  OpenGL 規約（クリップ空間 z ∈ [-1, 1]）。
- WebGPU の NDC は z ∈ [0, 1] だが、**既存 Renderer はこの GL 規約の行列をそのまま WGSL に渡している**
  （P2 からの既存挙動）。Culling は CPU と GPU で同じ 6 平面を使い、WebGPU が実際にクリップする範囲を
  含む**保守的**な判定になる（見えている物を取りこぼさない）。この違いは既知の制約として
  `KNOWN_ISSUES.md` に記録している。

## 2. 平面抽出（Gribb–Hartmann）

`M = projection * view`（エンジンの `camera.viewProjection`）とすると、クリップ条件は
`-w <= x,y,z <= w`（GL 規約）。6 平面は M の行の和・差:

| plane | 係数 (a,b,c,d) |
|---|---|
| left | `row3 + row0` |
| right | `row3 - row0` |
| bottom | `row3 + row1` |
| top | `row3 - row1` |
| near | `row3 + row2` |
| far | `row3 - row2` |

列優先配列では `row0 = (m[0], m[4], m[8], m[12])` など。既存 `math.js` の `Frustum.setFromMatrix()`
と同じ式で、`FrustumPlane` は各平面を `(a,b,c,d)/|(a,b,c)|` に正規化する。

正規化後は `distanceToPoint(p) = n·p + d` が符号付きユークリッド距離になる。

## 3. 交差判定

### Sphere（center c, radius r）

球は平面の外側へ最大 r はみ出せる:

```
n·c + d >= -r   （全 6 平面で成立 → 可視）
```

平面の内側にある 1 点でもあれば交差とみなす保守的判定。

### AABB（min, max）

平面ごとに AABB の「最も平面方向へ寄った頂点」（positive vertex）を選ぶ:

```
p_i = (n_i >= 0) ? max_i : min_i
n·p + d >= 0   （全 6 平面で成立 → 可視）
```

AABB 全体が平面の外側にある場合だけ棄却する。

## 4. ワールド変換

### BoundingSphere

ローカル球 `(c0, r0)` と行列 `W`:

```
c = W * (c0, 1)
r = r0 * max(|W.col0|, |W.col1|, |W.col2|)
```

3×3 部分の最大列長は、回転・非一様スケールに対する最大ストレッチ。
回転しても半径を過小評価しない。

### BoundingBox

8 隅を `W` で変換し、その min/max をワールド AABB とする。
回転すると AABB は大きくなるが、元の OBB を必ず含む（保守的）。

## 5. カメラ状態との同期

- `camera.updateCamera(aspect)` が `view` と `viewProjection` を更新する。
- `PerspectiveCamera`: `fov`, `aspect`, `near`, `far` を変更したら再計算。
- `OrthographicCamera`: `height`, `aspect`, `near`, `far`。
- 移動・回転は `Node` のワールド行列に反映され、次の `updateCamera` で平面に反映される。
- WebGPU バックエンドは描画のたびに `camera.updateCamera(W/H)` を呼ぶため、
  Culling の平面は常にそのフレームのカメラと一致する。
- 単体テスト `Culling: Sphere / AABB の交差判定とカメラ更新` で、移動・回転・fov 変更後に
  平面が変わること、near/far の境界球が正しく判定されることを確認している。

## 6. 検証済みの性質（単体テスト）

- `extractFrustumPlanes()` の 6 平面が既存 `Frustum` の係数と一致し、正規化されている。
- Perspective / Orthographic の両方。
- 球が平面を跨ぐ場合（far 境界）は可視。
- カメラ後方・far より遠方は不可視。
- 回転 AABB は元の AABB より広がる。
- スケールは境界球の半径に反映され、平行移動はスケールに影響しない。
- `min > max`, 負の半径, NaN は拒否される。
