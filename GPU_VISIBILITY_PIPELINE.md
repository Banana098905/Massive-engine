> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU VISIBILITY PIPELINE（P4-C）

対象: `src/gpu-driven-shaders.js`（`selectLod` / `cullMeshlets`）、`src/gpu-driven.js`（`GPUVisibilityBuffer`）。

## 1. パイプライン

```
Object / Instance / Meshlet / Cluster（GPU Scene Data）
  ↓
selectLod
  ├─ カメラ距離
  ├─ lodDistances
  ├─ ヒステリシス
  └─ meshLod[object]  ← 次のパスが読む
  ↓
cullMeshlets（Object × Meshlet slot）
  ├─ LOD 一致
  ├─ Cluster: Frustum（球）+ HZB
  ├─ Meshlet: Frustum（球 + AABB）
  ├─ Normal Cone
  ├─ HZB Occlusion
  └─ 可視 → Draw Command / args.instanceCount
  ↓
finalizeCommands
  └─ args.instanceCount を上限へ clamp
  ↓
RenderPass
  └─ drawIndirect（vertex shader が command を読む）
```

## 2. Visibility の表現

- `meshLod`: Object ごとの選択 LOD。
- `commands`: 可視 Meshlet のリスト（objectIndex / meshletIndex / group / lod）。
- `args`: group ごとの instanceCount。
- `stats`: tested / visible / occluded / cone / overflow / clusters / lodSwitches / visibleTriangles。

「可視かどうか」のフラグ配列は持たず、**command buffer そのものが可視リスト**である。
これにより CPU readback なしで描画へ渡せる。

## 3. 保守的条件

- HZB は最大深度集約。オブジェクトが遮蔽物より奥にある場合だけ除外。
- 画面矩形が大きすぎる（既定 40%）、カメラの後ろ、深度が範囲外なら判定しない。
- ワールド半径にマージン（既定 0.5）と深度バイアス（既定 0.0005）。
- 前フレーム HZB を使い、カメラが大きく動いたフレームは Occlusion を無効化。
- Normal Cone は両面マテリアル・無効 Cone・カメラが球内の場合に無効。

## 4. 統計

`readStats()`:

| フィールド | 意味 | 実測/推定 |
|---|---|---|
| tested | 判定した (Object × slot) 数 | 実測（GPU atomic） |
| visibleMeshlets | command を書いた数 | 実測（GPU） |
| occluded | HZB で除外した数 | 実測（GPU） |
| visibleTriangles | 可視 Meshlet の三角形合計 | 実測（GPU atomic） |
| args[g].instanceCount | group ごとの描画数 | 実測（GPU） |
| lods | Object ごとの LOD | 実測（GPU） |
| overflow | 上限超過で落ちた数 | 実測（GPU） |

頂点シェーダ invocation 数は `instanceCount × maxTriangles × 3` の**上限推定**で、実測ではない。

## 5. 制限

- 前フレーム HZB の時間的誤判定（カメラ移動時は無効化、マージンで緩和）。
- 1 フレームに 1 回の culling。複数回の間接 dispatch はしない。
- Object 数は `maxComputeWorkgroupsPerDimension` × workgroup size に依存。
- WebGL2 はこのパイプラインを持たない（CPU データのみ）。
