# 状態・納品メモ（PHASE E 形式、段階ごとに更新）

最終更新: 2026-12-29（R3実装直後、実験場push前）

## 実装済み（今回 R3）

- リニア色空間 `colorSpace: 'legacy' | 'linear'`（既定 legacy = 従来互換）。
  `new Engine({colorSpace:'linear'})` / `engine.setColorSpace()` /
  `setOptions({colorSpace})` で切替。linear では作者指定色（マテリアル・
  ライト・背景・霧・表面設定色・解析環境色）を CPU で、頂点色と
  カラーテクスチャ（map/emissiveMap）をシェーダで sRGB→リニアへ
  デコードして照明し、ポストパスのトーンマッピング直後に sRGB へ
  エンコードする。金属プリセットの測定F0は `Material.colorSpace='linear'`
  として二重変換しない。データテクスチャとHDR環境は変換しない。
- linear は HDR 描画先を要求。無い環境では LDR フォールバックし
  `stats.colorSpace='linear-ldr-fallback'` と理由を公開（偽装しない）。
- 実験ページ: `lab/color.html`（灰色5段階＋彩度の高い5色の球だけ、
  legacy/linear 切替・露出・太陽の強さ）。金属の枠にも切替を追加。
- 制限（PARTIAL）: テクスチャ補間・ミップは sRGB 値のまま。水・ガラス・
  鏡シェーダ内の固定色定数は未変換（R4）。プローブ捕捉・平面反射・
  屈折の補助ターゲットは RGBA8（リニア格納、1.0超えと暗部階調が潰れる）。
  WebGPU バックエンドは未対応。

## 実装済み（R2）

- 反射プローブ `ME.ReflectionProbe`: scene に置くと、その場所から6方向を
  描画して equirect 環境として焼き（GGX事前フィルタ + SH）、影響範囲内の
  PBR材質とガラスの映り込み・拡散間接光をその環境へブレンドする。
  設定: `size`（影響箱）/ `blendDistance` / `resolution`（32〜512）/
  `updateMode`（once/manual/interval/everyFrame）/ `intensity` /
  `priority` / `boxProjection` / `near` / `far`。`invalidate()` で再捕捉、
  `setEnvironment()` で手動環境も可。既定OFF互換（置かなければ従来どおり）。
- 箱投影（box projection）: 反射方向を影響箱の面まで伸ばしてから
  プローブ基準へ直す。最大2プローブを重み順にブレンド（ユニット14/15）。
- 実験ページ: `lab/probe.html`（金属球1個＋赤/青の壁で捕捉を確認）、
  金属・ガラスの枠にプローブ切替を追加（既定OFF）。
- 制限（PARTIAL）: 捕捉はLDR読み戻しでHDR明点が潰れる。捕捉時に
  PBR材質と水・ガラス・鏡は描かない。1フレームの捕捉は最大2プローブ。
  WebGPU側は未対応。

## 実装済み（R1）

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

- `npm test` 全件: **676 pass / 1 skip / 0 fail**（677件、R2時点671+新規5）。
  新規 `tests/unit/color-space.test.js` 5件: 変換の既知値・境界・往復、
  正規化（既定legacy・不明値はRangeError）、Material/Texture色空間と
  金属プリセットF0、シェーダ構造（LINEAR時のみデコード）、公開API。
  新規 `tests/unit/reflection-probe.test.js` 9件: 設定正規化、重み、
  箱投影、選択（最大2・環境なし除外）、更新方式、6面→equirectの方向
  （左右反転なし）、Scene.collect互換、シェーダ構造、setEnvironment。
  新規 `tests/unit/ibl-ggx.test.js` 8件: 一定環境のエネルギー保存、
  明点の広がり、BRDF LUTの範囲・単調性、互換既定、Texture検証、
  Material、シェーダ組み合わせ構造、サンプル列。
- 起動スモーク: NodeでScene構築（金属球+環境自動生成）を確認。
  labページの使用API機械走査: 欠落0。
- **実描画・GLSL実コンパイル・実GPU・スマホは未確認（NOT VERIFIED）。**
  見た目の判断は本人の実画面。

## 未実装（次段階）

R4水の本物化（Gerstner・深度水深）/
R5 SSR / R6 PCSS / R7 TAA / R8ボリュメトリクス本物化 / R9 GI近似拡張 /
R10物理大気 / R11材質プリセット / R12品質・性能。詳細は `phase-b-design.md`。

## 制約・既知の問題

- equirect事前フィルタは極付近で歪む（PARTIAL）。プローブ捕捉も
  equirectへ焼くため同じ歪みが残る。キューブマップ直接サンプルは未実装。
- プローブ捕捉はLDR（RGBA8）読み戻し。HDR捕捉（RGBA16F）は未実装。
- CPU焼き込み: 解析環境の再生成 約140ms（実測、Node）。大きいHDRでは
  `prefilterSamples` を下げるか `prefilter:false`。
- 色空間は既定 legacy（非リニア）のまま。linear は切替時のみ有効で、
  見た目の評価後に既定化を判断する。
- dist/ルートコピーはsrcより古い（既知）。今回はsrcのみ更新。
  labページはsrc直読みなので影響なし。
- テクスチャユニット9〜13は状態キャッシュ対象外（毎回bind）。

## 動作確認方法（本人用、個別の枠）

push後:
- 色だけ: https://banana098905.github.io/Massive-engine/lab/color.html
  legacy と linear を切り替えて、灰色の中間調が締まるか、赤・青が
  濁らないか、明るい所の色が残るか。露出を上げても白飛びの仕方が
  なめらかか。
- 反射プローブだけ: https://banana098905.github.io/Massive-engine/lab/probe.html
  金属球に左の赤・右の青が映るか。プローブを切ると空だけに戻るか。
  球を横へ動かして影響範囲を出ると、空の映り込みへなめらかに戻るか。
- 金属だけ: https://banana098905.github.io/Massive-engine/lab/metal.html
  粗さスライダーを上げたとき、太陽の映り込みが「点のまま薄くなる」
  のではなく「広がってぼやける」か。クリアコートを上げたとき、
  下の金属の上に鋭い艶が乗るか。解析環境OFFとの比較。
- 水だけ / ガラスだけ / 鏡だけ / 雨だけ / 光だけ: lab/ 配下の各ページ
  （今回は変更なし。後退していないかの確認用）。

## 変更ファイル（今回）

R3: src/color-space.js（新規）, src/engine.js, src/renderer.js,
src/shaders.js, src/material.js, src/texture.js, src/index.js,
lab/color.html（新規）, lab/metal.html, index.html,
tests/unit/color-space.test.js（新規）,
docs/rendering-next/（status/phase-b/reference-gap 更新）
R2: src/reflection-probe.js（新規）, src/node.js, src/shaders.js,
src/renderer.js, src/index.js, lab/probe.html（新規）, lab/metal.html,
lab/glass.html, index.html, tests/unit/reflection-probe.test.js（新規）,
docs/rendering-next/（status/phase-b/reference-gap 更新）
R1: src/ibl.js, src/material.js, src/texture.js, src/shaders.js,
src/renderer.js, src/index.js, lab/metal.html,
tests/unit/ibl-ggx.test.js（新規）, tests/unit/metal-env.test.js（期待値更新）,
docs/rendering-next/（新規7文書）
