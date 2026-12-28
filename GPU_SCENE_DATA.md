> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU SCENE DATA（P4-C）

対象: `src/gpu-driven.js` の `GPUSceneData` / `GPUObjectBuffer` / `GPUInstanceBuffer` / `GPUMeshletBuffer` / `GPUVisibilityBuffer`。

## 1. 役割

Scene の描画に必要な情報を GPU 上に保持し、毎フレームの全転送を避ける。

| データ | GPU Buffer | 更新頻度 |
|---|---|---|
| Object descriptor | `GPUObjectBuffer`（112 B × objects） | 追加・設定変更時 |
| World matrix | `GPUInstanceBuffer`（64 B × objects） | 動的 Object の Transform 変更時のみ差分 |
| Meshlet / Cluster / 頂点属性 | `GPUMeshletBuffer` | Block 追加時 |
| Mesh LOD | `GPUVisibilityBuffer` | 毎フレーム（GPU が書く） |
| Draw Command / Args / Stats | `GPUDrawCommandBuffer` | 毎フレーム（GPU が書く） |

## 2. Block

`addBlock(hierarchy, geometry)` が 1 つの共有データブロックを作る。

- Meshlet / Cluster / packed triangle / Meshlet vertex の各配列
- position / normal / uv / color を **11 float に interleave** した属性配列
  `[px,py,pz, nx,ny,nz, u,v, r,g,b]`
- 各配列の先頭 offset（`meshletBase`, `clusterBase`, `attributeVertexBase`,
  `meshletVertexBase`, `triangleWordBase`）

同じ Hierarchy を参照する Object は同じ Block を共有する（メモリ 1 コピー）。

## 3. Object

`addInstances(hierarchy, matrices, { material })` または `addMesh(mesh, hierarchy)`。

- Object descriptor は Material group、LOD メタデータ、Block の offset、属性フラグを持つ。
- `addMesh` は Node を関連付け、`update()` で Transform の差分を検出する。
- `addInstances` は Node を持たない仮想インスタンス（大量配置用）。

## 4. 動的更新

`update()`:

1. Node の `updateWorldMatrix()` を呼ぶ。
2. 実際の 16 要素を前回値と比較する（`_worldVersion` は毎回増えるため使わない）。
3. 変化した場合だけ 64 bytes を `queue.writeBuffer` する。

戻り値は更新した Object 数。全 Object の再転送は行わない。

## 5. LOD

- `meshLod: u32` を Object ごとに保持。
- `selectLod` Compute が距離と `lodDistances` から選択（ヒステリシス付き）。
- 選択 LOD は次の Culling パスが読む。

## 6. Material group

- `registerMaterial(material)` が group index を返す。
- group ごとに Command 領域と Indirect Args を持つ。
- 描画時に Material の色・テクスチャ・ブレンドを適用。

## 7. メモリ

`scene.stats.memoryBytes` に GPU バッファ合計を返す。100K Object・18 Meshlet/Object で約 31 MB
（Object 11.2 MB + Instance 6.4 MB + Command 16 MB + 共有 Meshlet データ）。
上限は GPU の `maxBufferSize` / `maxStorageBufferBindingSize` に依存する。
