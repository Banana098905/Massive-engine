# 状態・納品メモ（PHASE E 形式、段階ごとに更新）

最終更新: 2026-12-29（R1実装直後、実験場push前）

## 実装済み（今回 R1）

- GGX事前フィルタIBL: `prefilterEnvironmentGGX`（重要度サンプリング、
  決定的）。`EnvironmentMap({prefilter:true})`、`EnvironmentMap.analytic()`
  と `scene.environmentAuto` は既定ON（7レベル・48サンプル）。
- split-sum BRDF LUT: `computeBrdfLut` / `getSharedBrdfLutTexture`。
  シェーダ `BRDFLUT` フラグで使用、無ければ従来の解析近似。
- 材質マップ: `roughnessMap` / `metallicMap` / `aoMap` / `emissiveMap`、
  `envMapIntensity`、`clearcoat` / `clearcoatRoughness`（直接光+IBL）。
- `Material.applyWetness(w)` 濡れ近似。
- `Texture.setMipLevels()` 事前計算ミップチェーンのアップロード。
- 金属実験ページにクリアコートスライダー追加。ついでに同ページの
  未定義変数 `metals` バグ（起動不能）を修正。

## 検証

- `npm test` 全件: **662 pass / 1 skip / 0 fail**（663件、従来654+新規8）。
  新規 `tests/unit/ibl-ggx.test.js` 8件: 一定環境のエネルギー保存、
  明点の広がり、BRDF LUTの範囲・単調性、互換既定、Texture検証、
  Material、シェーダ組み合わせ構造、サンプル列。
- 起動スモーク: NodeでScene構築（金属球+環境自動生成）を確認。
  labページの使用API機械走査: 欠落0。
- **実描画・GLSL実コンパイル・実GPU・スマホは未確認（NOT VERIFIED）。**
  見た目の判断は本人の実画面。

## 未実装（次段階）

R2反射プローブ / R3リニア色空間 / R4水の本物化（Gerstner・深度水深）/
R5 SSR / R6 PCSS / R7 TAA / R8ボリュメトリクス本物化 / R9 GI近似拡張 /
R10物理大気 / R11材質プリセット / R12品質・性能。詳細は `phase-b-design.md`。

## 制約・既知の問題

- equirect事前フィルタは極付近で歪む（PARTIAL）。キューブ化はR2。
- CPU焼き込み: 解析環境の再生成 約140ms（実測、Node）。大きいHDRでは
  `prefilterSamples` を下げるか `prefilter:false`。
- 色空間は非リニアのまま（R3で切替付き対応）。
- dist/ルートコピーはsrcより古い（既知）。今回はsrcのみ更新。
  labページはsrc直読みなので影響なし。
- テクスチャユニット9〜13は状態キャッシュ対象外（毎回bind）。

## 動作確認方法（本人用、個別の枠）

push後:
- 金属だけ: https://banana098905.github.io/Massive-engine/lab/metal.html
  粗さスライダーを上げたとき、太陽の映り込みが「点のまま薄くなる」
  のではなく「広がってぼやける」か。クリアコートを上げたとき、
  下の金属の上に鋭い艶が乗るか。解析環境OFFとの比較。
- 水だけ / ガラスだけ / 鏡だけ / 雨だけ / 光だけ: lab/ 配下の各ページ
  （今回は変更なし。後退していないかの確認用）。

## 変更ファイル（今回）

src/ibl.js, src/material.js, src/texture.js, src/shaders.js,
src/renderer.js, src/index.js, lab/metal.html,
tests/unit/ibl-ggx.test.js（新規）, tests/unit/metal-env.test.js（期待値更新）,
docs/rendering-next/（新規7文書）
