> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# HZB（Hierarchical Z-Buffer）

詳細: `HZB_IMPLEMENTATION.md`。

## 1. 形式

- 深度テクスチャ: `depth24plus`、`RENDER_ATTACHMENT | TEXTURE_BINDING`。
- HZB: `r32float` の mip チェーン（`STORAGE_BINDING | TEXTURE_BINDING | COPY_SRC`）。
- level 0 = 深度の半解像度（2×2 最大値）。以降 1/2 ずつ、1×1 まで（最大 12 階層）。
- 標準 Z（near=0, far=1, less-equal）を前提に**最大深度**を保存する。
  Reversed-Z は CPU `HierarchicalZBuffer` のみ対応。

## 2. 生成

- `depthToLevel`: `texture_depth_2d` → level 0。
- `downsample`: 前 level → 次 level。
- workgroup 8×8。境界は `textureDimensions` でガード。
- RenderPass の後に同一 CommandEncoder で実行し、次フレームの Occlusion に使う。
- Resize 時は参照を記録する前に再生成する（破棄済みテクスチャ参照の防止）。

## 3. 利用

- Instanced Culling / Meshlet Culling / GPU Driven Culling の各 Compute が
  `textureLoad(hzb, coord, level)` で参照する。
- 使用しない場合は 1×1 の far テクスチャを bind する。
- HZB は 1 つを共有し、二重生成しない。

## 4. CPU

`HierarchicalZBuffer` が同じ集約・同じ LOD 選択・同じ保守的条件を実装する。
`buildFromDepth()` / `buildFromLevel0()` / `isSphereOccluded()` / `isAABBOccluded()`。

## 5. 制限

- 前フレーム深度（1 フレーム遅延）。
- GPU は Reversed-Z 未対応。
- 読み戻しは検証・ベンチ用（`readHZBLevel0()`）。
- WebGL2 の描画ループには未接続。
