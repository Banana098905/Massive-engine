> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# NORMAL CONE CULLING（P4-B）

対象: `MeshletBuilder`（Cone 生成）、`cullMeshlets`（WGSL）、`cullMeshletsCPU`。

## 1. 考え方

Meshlet の全三角形の法線が、軸 `A` と半角 θ の円錐に収まるとする:

```
for all triangle normals n_i:  dot(A, n_i) >= cos(θ) = cutoff
```

カメラ方向（Meshlet 中心 → カメラ）を `V` とすると、円錐内の法線がすべて背面になる条件は

```
dot(A, V) < -sin(θ)
```

である。これは「カメラが円錐の裏側の半球に完全に入っている」場合だけで、
少しでも見える可能性があればカリングしない。

## 2. 実装

WGSL / CPU 共通:

```
if (cutoff <= -1) return false;            // 無効な Cone
sinT = sqrt(max(0, 1 - cutoff^2))
dot = dot(normalize(camera - center), axis)
cull = dot < -sinT - 0.02                  // 0.02 の安全マージン
```

- `axis` はワールド行列の回転を適用して正規化（非一様スケールは近似）。
- カメラが境界球の内部にある場合は判定しない（`distance > radius` のときだけ）。
- `0.02` のマージンで境界付近の誤判定を避ける。

## 3. 安全に無効化する条件

| 条件 | 動作 |
|---|---|
| `material.doubleSided` | Cone カリングを行わない（両面なので背面が無い） |
| `coneCutoff <= -1` | 法線が縮退。判定しない |
| カメラが境界球の内側 | 判定しない |
| オプション `normalCone: false` | 判定しない |
| Meshlet に三角形が無い | cutoff = -1 として無効 |

デモでは UI の「Normal Cone Culling」で ON/OFF できる。
テストでは ON で `coneCulled > 0`、OFF で `coneCulled === 0`・可視数が減らないことを確認。

## 4. 制限

- Cone は平均法線と最小 dot による単純な近似で、厳密な最小包含円錐ではない。
- 非一様スケールでは軸の変換が近似になる。
- 変形（Skinning / Morph）後の法線は考慮しない（Meshlet は静的 Geometry 前提）。
- 両面マテリアルでは常に無効。

## 5. 統計

`readMeshletCullingStats()` の `coneCulled` で、Cone によって除外された Meshlet 数を取得できる。
