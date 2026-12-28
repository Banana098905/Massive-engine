> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# MESHLET GENERATION（P4-B）

対象: `src/meshlet.js` の `MeshletBuilder`。

## 1. API

```js
const h = MeshletBuilder.build(geometry, {
  maxVertices: 64,   // 3〜255（既定 64）
  maxTriangles: 124, // 既定 124
  clusterSize: 32    // 1 Cluster あたりの Meshlet 数
});
const h2 = MeshletBuilder.buildLODs([
  { geometry: hi, maxDistance: 0 },
  { geometry: lo, maxDistance: 50 }
], options);
```

- `maxVertices` は 255 以下（packed u8 index のため）。
- 上限は固定値ではなく引数で調整できる（GPU・描画方式に応じて変更可能）。
- 既存 Geometry は変更しない。Meshlet は独立したデータ構造。

## 2. アルゴリズム（greedy clustering）

1. Geometry の index 列（無ければ 0..vertexCount-1）を三角形順に走査。
2. 現在の Meshlet に三角形を追加したとき、
   - `triangleCount < maxTriangles`
   - `uniqueVertexCount + 新規頂点数 <= maxVertices`
   を満たせば追加。満たさなければ確定して新しい Meshlet を開始。
3. 各 Meshlet のユニーク頂点を `meshletVertices` に、三角形のローカル index を
   `triangleIndices` に u8 パックで格納。
4. 最後の Meshlet を確定。

三角形は入力順に処理するため決定的。同じ Geometry と上限からは常に同じ結果になる。

## 3. パッキング

- 1 三角形 = 3 corners。
- 4 corners を 1 つの u32 に little-endian で格納。
- Meshlet の開始は u32 境界（corner offset は 4 の倍数）。
- 参照: `word = triangleIndices[(triangleOffset + corner) >> 2]`、
  `local = (word >> ((corner & 3) * 8)) & 255`。

## 4. 境界と Normal Cone

各 Meshlet について:

- **AABB**: 参加頂点の min/max。
- **Bounding Sphere**: AABB 中心から最遠頂点までの距離（AABB の半対角よりタイト）。
- **Normal Cone**:
  - 三角形法線の平均（正規化）を軸とする。
  - `cos(半角) = min(axis · triangleNormal)`。
  - 法線が縮退している場合は軸 `(0,0,1)`・`cutoff = -1`（Cone カリング無効）。

## 5. Cluster 化

- `clusterSize` 個ずつ Meshlet をまとめる。
- Cluster の AABB = 含まれる Meshlet AABB の和。
- Cluster の Sphere = AABB 中心から各 Meshlet 球までの最大距離。
- 各 Meshlet の `clusterId` を設定。
- Cluster は LOD ごとに作られる。

## 6. LOD

- `buildLODs([{ geometry, maxDistance }])` は LOD ごとに上記を繰り返し、1 つの
  `MeshletHierarchy` にまとめる。
- `lodLevels[lod] = { lod, maxDistance, meshletStart, meshletCount, clusterStart, clusterCount, triangleCount }`。
- Meshlet / Cluster は自分の `lod` を持つ。

## 7. 検証

`MeshletBuilder` は以下を検証する:

- `maxVertices`: 3〜255 の整数
- `maxTriangles`: 1 以上の整数
- `clusterSize`: 1 以上の整数
- levels が空でない
- Geometry が positions を持つ

生成後は単体テストで以下を確認:

- 各 Meshlet の頂点数・三角形数が上限以下
- packed local index が `vertexCount` 未満
- グローバル頂点 index が範囲内
- Sphere / AABB が構成頂点を含む
- Cluster が全 Meshlet を覆い、AABB が包含する
- Cone の軸・cutoff が妥当

## 8. 制限

- 入力は三角形リストのみ（lines は対象外）。
- 三角形は分割しない（1 三角形は 1 Meshlet に属する）。
- 頂点属性は重複を許容する（同一位置でも index が異なれば別頂点）。
- 最適化（境界の最小化、クラスタの空間分割）は行わない。決定性と単純さを優先。
- GPU での生成は未対応（CPU のみ）。
