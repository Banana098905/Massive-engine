> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# HZB IMPLEMENTATION（P4-A）

対象: `src/hzb.js`（CPU）、`src/hzb-shaders.js`（GPU）、`WebGPUBackend._ensureHZB/_encodeHZB`。

## 1. 深度表現と規約

- 既存 WebGPU Renderer は `depth24plus`、深度比較は `less-equal`。
- 射影行列は既存 `math.js` の GL 規約（clip z ∈ [-1,1]）で、WebGPU が [0,1] にクリップする既存挙動。
- HZB は**標準 Z**（near = 0, far = 1）を前提とし、各階層で **最大深度**（最も遠い遮蔽物）を保存する。
  - 「遮蔽されている」= オブジェクトの最小深度 > その領域の最大遮蔽物深度 + bias。
  - 最大値集約は判定を保守的にし、誤って表示物を消さない。
- CPU `HierarchicalZBuffer` は `reversedZ: true` もサポート（最小集約・比較反転）。
  GPU 実装は既存 Renderer が標準 Z のため Reversed-Z 未対応（将来の拡張点）。

## 2. GPU ピラミッド

- 1 枚の `r32float` テクスチャに `mipLevelCount = N` の mip チェーンとして作る。
- 各 mip の storage view（`baseMipLevel: i, mipLevelCount: 1`）へ Compute が書き、
  判定時は full view を `textureLoad(tex, coord, level)` で読む。
- level 0 = `ceil(depthW/2) × ceil(depthH/2)`。
- 生成シェーダ:
  - `depthToLevel`: `texture_depth_2d` を読み、2×2 の最大値 → level 0。
  - `downsample`: 前 level を読み、2×2 の最大値 → 次 level。
  - workgroup 8×8。境界は `textureDimensions` でガード。
- mip 数は `min(12, floor(log2(max(baseW, baseH))) + 1)`。

## 3. リソース

| リソース | usage | 備考 |
|---|---|---|
| Depth texture | RENDER_ATTACHMENT \| TEXTURE_BINDING | HZB の入力 |
| HZB texture | STORAGE_BINDING \| TEXTURE_BINDING \| COPY_SRC | mip チェーン。COPY_SRC は readback 用 |
| Timestamp query set | — | timestamp-query 対応時のみ |
| Timestamp resolve buffer | QUERY_RESOLVE \| COPY_SRC | 16 bytes |

- Resize（深度テクスチャ再生成）で HZB も再生成する。
- `dispose()` で HZB テクスチャ・query set・resolve buffer を破棄する。
- Culling の BindGroup は HZB の view が変わったときだけ再生成する。

## 4. 判定

`instancedCullingShader` の `occlusionTest()`:

1. ワールド球の 8 隅を `viewProjection` で射影。
2. `clip.w <= 0` があれば「遮蔽されていない」。
3. 画面矩形（NDC → UV、y は上下反転）と最小深度。
4. 矩形が画面の 40% を超える、または深度が (0,1) 外なら判定しない。
5. `level = floor(log2(max(rectW, rectH)))` を mip 数で clamp。
6. 矩形中心のテクセルを読み、`occluder < 1 && minDepth > occluder + bias` なら遮蔽。

パラメータ（uniform 288 bytes）: 6 平面、ローカル境界球、インスタンス数、ワールド行列、
viewProjection、HZB 情報（level0 サイズ・mip 数・有効フラグ）、Occlusion 設定
（bias / margin / screenLimit / flags）。

## 5. 時間的整合性

- HZB は前フレームの深度から作る。
- カメラの viewProjection が HZB 生成時から `occlusionTemporalThreshold`（既定 0.05）以上
  変化した場合、そのフレームは Occlusion を無効化する。
- マージン・バイアス・画面サイズ制限で誤判定をさらに抑制する。
- 動的オブジェクトは常に現在の境界球で判定する（過去の位置ではない）。

## 6. CPU 実装

`HierarchicalZBuffer`:

```js
const hzb = new HierarchicalZBuffer(width, height);
hzb.buildFromDepth(depthFloat32);               // 0..1
hzb.buildFromLevel0(level0W, level0H, data);    // GPU HZB の readback から
hzb.isSphereOccluded(center, radius, viewProjection, { bias, margin, screenLimit });
hzb.isAABBOccluded(min, max, viewProjection, opts);
```

- GPU と同じ最大集約・同じ level 選択・同じ保守的条件。
- ベンチマークでは GPU が作った HZB level 0 を読み戻し、同一データで CPU 判定を計測する。
- 実 GPU との可視数比較: 大半の規模で完全一致、65,536 で 2 インスタンス差（境界の浮動小数点）。

## 7. テスト

- 単体: 集約、Reversed-Z、Sphere/AABB 遮蔽、境界、空深度、大きすぎる物、resize、dispose。
- 実 GPU: HZB 生成（mip 数）、Occlusion の ON/OFF、Frustum OFF、カメラ移動、Resize、WebGL2、デモ。
- ベンチ: OFF / Frustum / Frustum+Occlusion、CPU HZB 構築、CPU 判定、GPU timestamp。
