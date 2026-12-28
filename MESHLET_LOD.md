> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# MESHLET LOD（P4-B）

対象: `MeshletBuilder.buildLODs`, `MeshletLODSelector`, `WebGPUBackend._prepareMeshlets`。

## 1. 目的

Meshlet / Cluster 単位で描画詳細度を切り替え、遠距離の負荷を下げる。
P4-B では **Mesh 単位の LOD 選択 + Meshlet / Cluster の LOD タグ** を実装する。
Cluster 単位の細かい LOD 選択や HLOD は将来。

## 2. LOD の生成

```js
const hierarchy = MeshletBuilder.buildLODs([
  { geometry: highDetail, maxDistance: 0 },
  { geometry: midDetail,  maxDistance: 30 },
  { geometry: lowDetail,  maxDistance: 80 }
], { maxVertices: 64, maxTriangles: 124, clusterSize: 32 });
```

- 各 LOD の Meshlet / Cluster に `lod` が付く。
- `hierarchy.lodLevels[i] = { lod, maxDistance, meshletStart, meshletCount, clusterStart, clusterCount, triangleCount }`。
- LOD は距離の昇順で渡す。

## 3. 選択

`MeshletLODSelector`:

```js
const sel = new MeshletLODSelector({ distances: [0, 30, 80], hysteresis: 5 });
sel.select(distance);        // LOD index
sel.screenSpaceError(radius, distance); // 推定ピクセル誤差
sel.switches;                // 切替回数
```

- `distance >= distances[i]` で i を選ぶ。
- 境界付近（`hysteresis` 内）では現在の LOD を維持し、ちらつきを抑える。
- 距離は Mesh のワールド位置とカメラ位置の間で計算する。

## 4. Screen Space Error（SSE）

推定式:

```
SSE(px) = (radius / distance) * (screenHeight / (2 * tan(fov / 2)))
```

- 表示・将来の LOD 判断用の**推定値**で、実測ピクセル誤差ではない。
- デモでは `LOD / SSE / Switches` として表示する。

## 5. Culling との連携

- Cluster pass: `cluster.lod == selectedLod` のみ。
- Meshlet pass: `meshlet.lod == selectedLod` のみ。
- これにより選択 LOD の Meshlet だけが可視リストへ入る。

## 6. テスト

- 2 LOD の Hierarchy で `lodLevels` の Meshlet 数が異なる。
- 近距離で LOD 0、遠距離で LOD 1。
- ヒステリシスにより境界付近で維持。
- `cullMeshletsCPU` が選択 LOD の Meshlet だけを返す。
- 実 GPU で `readMeshletCullingStats().selectedLod` が距離に応じて変わる。

## 7. 制限

- LOD 選択は Mesh 単位。Cluster / Meshlet ごとの独立した LOD 選択は未実装。
- LOD のクロスフェードは無い（ヒステリシスのみ）。
- HLOD / Impostor は未実装。
- SSE は推定値で、LOD の自動決定には使っていない（距離ベース）。
- LOD の正しさ（形状の差）は目視・画像比較を自動化していない。
