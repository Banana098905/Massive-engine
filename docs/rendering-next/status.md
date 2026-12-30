# 状態・納品メモ（PHASE E 形式、段階ごとに更新）


## 全部採用14件（2026-12-30、本人が「全部採用でやって」）

1物体速度バッファ 2HDRプローブ+キューブIBL 3本物Caustics 4点/スポット体積光+PCSS
5動的GI 6多重散乱 7異方性反射+UVタイリング 8WebGPU移植(PBR/影/IBL/ポスト最小限)
9地形浸食+自動塗り分け 10植物の風と生え方 11音3D(遮蔽/ドップラー/反響/空気吸収)
12物理CCD形状 13描画の速さ(GL呼び出し約1/4.5、Nodeモック計測) 14色空間リニア既定化の準備
（既定はlegacyのまま、本人の実画面評価後に切替）。版クエリ20261230l。
実描画・実音・実GPU・スマホ実機は未確認（NOT VERIFIED）。詳細は各節。

最終更新: 2026-12-30（14番: 色空間既定リニア化の準備。既定はlegacyのまま）

## 14番: 色空間の既定をリニアに（準備のみ、2026-12-30）

**既定は legacy のまま。本人の実画面評価後に切替する。勝手に既定を
変えていない。** 今回やったのは準備と比較できる形まで。

- 点検結果（リニア経路 R3）: 作者指定色（マテリアル・ライト・背景・
  霧・表面設定色・解析環境色）は CPU で、頂点色とカラーテクスチャ
  （map/emissiveMap）はシェーダで sRGB→リニアへデコードし、ポストの
  トーンマッピング直後に sRGB へエンコードする。本パス・MSAA・
  ブルーム・SSR・TAA・ボリュメトリクス・水/鏡の補助ターゲットは
  linear 時 HDR（RGBA16F）。水・ガラス・鏡の固定色定数は `surfCol()`
  で変換済み（R4）。色調整・ビネット・ポスタライズ・輪郭色は
  エンコード後の表示空間で効く（意図どおり）。
- 今回直した残り: (1) linear 時の反射プローブ捕捉を自動で HDR
  （RGBA16F）化（従来は `captureHdr` 明示時のみで、linear でも
  RGBA8 に潰れていた。HDR不可環境は LDR へ落ち理由を公開）。
  (2) 色空間を切り替えたフレームで TAA 履歴を破棄し、プローブを
  再捕捉させる（前の空間の値が混ざる/残るのを防ぐ。解析環境は
  キーに色が入っているため自動で焼き直される）。
  (3) 既定値を `DEFAULT_COLOR_SPACE`（src/color-space.js、公開API）に
  集約。現在 'legacy' で、テストで固定した。
- 比較ページ: `lab/color.html`（色だけ。灰色5段階＋彩度の高い5色）。
  既定 legacy から始まり、同じシーン・同じ露出・同じ太陽のまま
  legacy ⇄ linear を切り替える。露出・太陽の強さ・ACES入切あり。
  個別枠・スマホ対応維持。見る点: 中間調の締まり、赤・青の濁り、
  明るい所の色残り、暗い球の潰れ。
- 既定化の手順（本人が良しと言った後）: (1) `DEFAULT_COLOR_SPACE` を
  'linear' へ（1行）。(2) それを固定するテスト
  （tests/unit/color-space.test.js「14番準備: 既定は legacy」）と
  lab/color.html の開始モード・文言、本文書と delivery.md を更新。
  (3) 版クエリを上げて実験場へ push し、本人が実画面で最終確認。
  (4) Studio（Banana098905/3D）への昇格は別途、本人の承認後。
  明示指定（`colorSpace:'legacy'` / `setColorSpace('legacy')`）は
  既定化後も従来どおり効くので、シーン単位の戻し方が残る。
  全体を戻す場合は `DEFAULT_COLOR_SPACE` を 'legacy' に戻すだけ。
- 影響範囲（既存シーンの見た目）: 中間調は締まって暗めに、彩度の
  高い色は濁りが減る。ライト色・背景・霧も変換されるため、同じ
  数値でも明るさの感じが変わり、露出・ライト強さ・ブルーム閾値の
  再調整が要る場面がある。発光（emissive）は表示色として変換される。
  金属プリセットの測定F0（Material.colorSpace='linear'）と
  データテクスチャ（法線・roughness・metallic・AO）は変換されず不変。
  linear は HDR 描画先を要求するため、ポスト経路が常時有効になり
  描画コストが少し増える（HDR不可環境は LDR フォールバックし
  `stats.colorSpace='linear-ldr-fallback'` と理由を公開）。
- 既定化に残る条件（正直な一覧）:
  - 本人の実画面評価（lab/color.html と既存シーン数点）。未実施。
  - WebGPU バックエンドは色空間未対応で、指定しても従来経路のまま
    （黙って legacy 相当）。既定化するなら WebGPU 側の対応か、
    少なくとも stats での明示が先に要る。
  - テクスチャ補間・ミップ生成は sRGB 値のまま（シェーダでデコード
    するため）。SRGB8_ALPHA8 化は、環境/BRDF等のデータテクスチャと
    役割を区別する配線が要るため今回は入れていない（PARTIAL）。
  - 手動設定した scene.environment（LDR equirect 等）は変換されない。
    HDR 環境はリニア前提で正しいが、legacy 時代に焼いた LDR 環境は
    見え方が変わる（焼き直しが要る場合がある）。
  - AO/Gバッファ/速度/大気LUT の RGBA8 は色でない量（遮蔽率・法線・
    速度・透過率）なので対象外。AO間接光の深度補助ターゲットの
    色アタッチメントは読まれないため LDR のまま。
  - dist/ 配布物の再生成（src のみ更新。lab は src 直読みで影響なし）。
- 検証: `npm test` 全件 860 pass / 1 skip / 0 fail（861件、新規4件:
  既定legacy固定・往復の密走査・レンダラ配線・labページ）。
  シェーダ文字列は無変更のため Mesa 実コンパイルは再実行なし。
  全labページ（22枚）使用API機械走査: 欠落0。実描画・実GPU・
  スマホ実機は NOT VERIFIED。版クエリは 20261230k 据え置き、pushなし。

## 実装済み（WebGPU移植＋描画高速化、2026-12-30）

- WebGPU PBR直接光: GGX+Smith相関可視性+Schlickフレネル+クリアコート
  （GLSL `pbrLight` と同式、CPU参照 `pbrDirectLightCPU`）。法線マップ
  （接線属性 location9、無ければ画面微分 cotangent frame）、材質マップ
  （roughness G / metallic B / ao R / emissive RGB）、UV変換
  （repeat/offset/rotation）。方向光2・点光源8・スポット4（新規）。
  点光源の減衰は GLSL 式 `(1-(d/range)^2)^2` に統一した
  （旧WebGPUの `(1-d/range)^2` から見た目が変わる）。
- WebGPU 方向光の影: 単一シャドウマップ（depth32float）+ 3x3 PCF、
  bias/normalBias/softness/darkness は WebGL2 と同じ設定を読む。
  サイズは `min(light.shadow.mapSize, 品質段 shadowMapSize)`。
  透明物・alphaTest>0 は影に描かない（WebGL2と同一）。CSM・PCSS・
  点/スポット影は未移植。`shadowSupported=true` になったため品質段の
  影入切が WebGPU でも効く。
- WebGPU IBL: equirect 事前フィルタ（事前計算ミップ全段転送）+ SH
  irradiance + BRDF LUT/解析近似。`scene.environment` >
  `environmentAuto`（解析環境を量子化キーでキャッシュ）> 解析近似、
  優先順位は WebGL2 と同じ。キューブ環境は equirect 経路で描く
  （キューブ直接サンプル未移植、`stats.ibl` に明記）。
- WebGPU ポスト最小限: トーンマッピング（aces/reinhard/filmic、
  `toneMapRGB` と同式）+ ブルーム（明部抽出+ぼかし、反復は品質段上限）。
  有効時はオフスクリーンを rgba16float（HDR）にし、読み戻しは
  half float→8bit 変換して返す。他の有効効果は
  `stats.postUnsupported` に名前を列挙する（黙って無視しない）。
  GPUパーティクル+HDRポスト併用は形式不一致のため未対応として列挙。
- フォールバック理由公開: 同期生成失敗・非同期初期化失敗
  （adapter/device 取得失敗。キャンバス未消費時のみ）とも
  `allowBackendFallback` の範囲で WebGL2 へ落とし、理由を
  `backendManager.fallbackReason` / `engine.backendFallbackReason` /
  warning イベント / stats に出す。既定バックエンド優先順
  （WebGL2優先）は変えていない。
- 能力表: `capabilities.rendering` に実装状況を正直に公開
  （pbrDirectLight/normalMap/materialMaps/spotLight/
  directionalShadow/iblEquirect/tonemapping/bloom=true、
  shadowCascades/pcss/pointSpotShadow/anisotropy/reflectionProbes/
  iblCube/otherPostEffects=false）。
- 実験ページ: `lab/webgpu.html` 新規（WebGPUだけ。PBR球/箱+地面、
  影、バックエンド表示、フォールバック理由表示、stats表示。
  個別枠・スマホ対応、版20261230k据え置き）。
- 制限（PARTIAL）: 異方性・反射プローブ・CSM/PCSS・点/スポット影・
  SSR/TAA/AO等の他ポスト・モーフ・ライン・風・水/ガラス/鏡の表面
  シェーダは WebGPU 未移植。WGSL 実コンパイル検証器（tint/naga）が
  環境に無く、Node では構造テストのみ。実ブラウザでは
  `getCompilationInfo` のエラーを `stats.wgslErrors` に記録する。
  実GPU・実ブラウザ・スマホ実機は NOT VERIFIED。

- 描画高速化（見た目不変）: 計測してから直した。Nodeモック計測
  （1000メッシュ・影あり・1フレーム平均、`bench/render-cpu-bench.mjs`）:
  同一PBR材質+全マップ GL呼び出し 23049→5049、uniform1f 10007→17。
  2材質交互 16049→5085、素のBlinn-Phong 11036→5049。
  材質が全部違う場合は従来どおり 23049（悪化なし）。
  手段: 材質uniformキャッシュ（直前と同一 program/material/値不変なら
  再送省略。PROBE/AO_INDIRECT/SURFACE/PHYSKY/SUNDISC は対象外）、
  プログラムキーのビットマスク化、`_flagsFor` 高速路
  （異方性なし+恒等UV・風なしで正規化省略）、法線行列キャッシュ
  （`_worldVersion` 不変なら再利用）、深度パスで風なしなら即return、
  WebGPU側の描画状態キャッシュ（pipeline/材質BG/頂点・インデックス
  バッファの set 省略）。
- stats公開: WebGL2/WebGPU とも `stateChanges`（実変化のみ）、
  WebGL2 は `programSwitches/textureBinds/uniformUploads`
  （材質+オブジェクト分。フレーム uniform は含まない）/
  `materialCacheHits/Misses`、WebGPU は `pipelineSets/bindGroupSets/
  vertexBufferSets/indexBufferSets/materialBindGroupCacheHits/
  pbrDrawCalls/shadowMapSize/ibl/post/postUnsupported`。
  Engine stats にも backend/フォールバック理由と合わせて公開。
- 検証: `npm test` 856合格/1スキップ/失敗0（857件、新規10件）。
  新規テストは `tests/unit/webgpu-pbr-speed.test.js`。
  純粋関数・レイアウト・WGSL構造・モック描画・フォールバック・
  高速化の数値）。起動スモーク5フレーム（WebGPU/WebGL2モック、
  lab相当シーン）。全lab 22ページ API走査欠落0。
  GLSLは変更なし（Mesa実コンパイル対象なし）。WGSL実コンパイル未検証。

## 実装済み（本物のCaustics＋多重散乱、2026-12-30）

- 本物のCaustics: 水設定 `causticsMode: 'off'|'pattern'|'physical'`
  （既定 pattern=従来の代替模様で従来同一）、`causticsResolution`
  （64〜1024、品質段 `causticsResolution` low128/medium256/high512/
  ultra1024 が上限）、強さは既存 `causticsStrength`。physical は細波
  12波の高さ場 h(x,z) の勾配・ヘッセ行列（解析式）から法線を作り、
  太陽光をスネルの法則（ior 1.33）で屈折させ、シーンデプスの水深の
  水底平面へ投影した写像のヤコビアン行列式から光密度 1/|det| を
  求める（平均約1で明暗が再配分され、暗い筋も出る）。太陽方向・
  水深・波の強さで網目が変わる。解像度は投影に使う細波本数
  （4〜12波）へ変換される。`stats.caustics` に方式を公開。
  純粋関数 `refractDirection` / `causticsSlopeHessian` /
  `causticsProjectPoint` / `causticsJacobian` / `causticsDensityAt` /
  `buildCausticsDensityBuffer`（水面格子の光エネルギーを屈折投影先へ
  蓄積するCPU参照。総エネルギー保存・平均約1をテスト）/
  `causticsWaveCountForResolution`（`src/water.js`）。
- 制限（PARTIAL）: 高さ場は細波のみで Gerstner 大波・波紋は入らない。
  水底は「その画素の水深の平面」近似で、傾いた水底・壁への投影、
  水底で反射して戻る光、多重屈折はしない。焦点（det→0）の密度は
  4でクランプ。屈折色（シーンカラー）が無いフレームでは出ない。
  detailWaves=0 では平らな水面として密度1（無地）になる。
- 大気の多重散乱: 単一散乱+一様項を二重散乱へ。高度×太陽天頂角の
  事前計算 LUT（`buildMultiScatterLut`、32×16）に「1回散乱した光が
  全方向から届くフルーエンス F=∫L1 dω」を方向求積＋光線積分で求め、
  視線積分の中で βscat·F/(4π) として2回目の散乱を足す（太陽・月
  両方）。設定 `multiScatter`（0..2、既定1=物理量、0で単一散乱のみ）
  と `multiScatterOrder`（1=単一のみ、2=二重、3=3次以上を幾何級数
  閉包 1/(1-r) で近似。r はチャンネルごとの閉包比）。物理大気自体が
  既定OFFなので従来互換。朝夕の反太陽側・天頂が単一散乱より
  明るく青くなる。GPUは LUT を unit13 の RGBA8（0.5倍格納）で引く。
  純粋関数 `buildMultiScatterLut` / `sampleMultiScatterLut` /
  `multiScatterClosureFactor`（`src/atmosphere.js`）。
- 制限（PARTIAL）: 2回目の位相は等方近似（Mie前方散乱の偏りは
  2回目で均される）。3次以上は閉包近似で厳密な高次散乱ではない。
  LUT は RGBA8 で階調が粗く、方向求積は粗い格子（収束は数%〜1割
  程度の誤差）。濁り等を変えると LUT 再計算（約0.1秒）で引っかかる。
- ボリュメトリクスの多重散乱: 設定 `multiScatter`（0..2、既定0で
  従来の単一散乱と同一）と `multiScatterOrder`（1/2/3、low段では
  品質上限で2次まで）。層の光学的厚さ（消散係数×特性厚さ。霧は
  スケールハイト×3、雲はスラブ厚×2、水中は8m・アルベド0.55）から
  再散乱率 albedo·(1-exp(-tau)) を求め、等方化した直接光（太陽+
  点/スポット）を二重散乱として足す。影は再散乱率に応じて部分的に
  埋まり、光の筋が柔らかくなる。3次以上は幾何級数閉包。
  純粋関数 `volumetricMultiScatterFactor` /
  `volumetricMultiScatterSource`（`src/volumetric.js`、CPU積分と
  GLSL同式）。
- 制限（PARTIAL）: 層を一様なスラブとみなす近似で、雲内部の
  位置ごとの光輸送・方向依存の再散乱はしない。ambientIntensity の
  環境散乱とは併用すると拡散光が二重に数えられ得る（既定は
  multiScatter=0 なので従来どおり）。
- 実験ページ: `lab/water.html`（コースティクス方式切替・細かさ・
  強さ。初期は physical）、`lab/sky.html`（多重散乱スライダー+
  次数）、`lab/volumetric.html`（多重散乱スライダー、初期0.6）。
  個別枠・スマホ対応維持、版20261230k据え置き。
- 検証: ユニット823合格/1スキップ/失敗0（824件、新規12件）。
  シェーダ実コンパイル1276件・失敗0、リンク638件・失敗0
  （Mesa llvmpipe GL4.5、フラグ単体・全ペア・代表+ボリュメトリクス
  フルスクリーン）。起動スモーク5フレーム（physicalコースティクス
  密度場+二重散乱の空+多重散乱レイ）と全lab使用API走査
  （17ページ、欠落0）、labモジュール構文確認3ページ。
  **実描画・実GPU・スマホ実機は未確認（NOT VERIFIED）**。
  pushは親がまとめて行う（未push）。

## 実装済み（HDRプローブ捕捉+キューブマップIBL＋動的GI、2026-12-30）

- HDRプローブ捕捉: `ReflectionProbe({captureHdr:true})`（既定OFF）で
  6方向を RGBA16F へ描き、`IMPLEMENTATION_COLOR_READ_TYPE` が
  HALF_FLOAT/FLOAT の環境ではそのまま読み戻すため、太陽や発光物の
  明点（1.0超え）が潰れない。拡張が無い・読み戻し形式が無い・
  readPixels が失敗した環境では LDR へ落ち、理由を
  `probe.captureFallbackReason` と `stats.probeCaptureFallbackReason`
  に公開する（偽装しない）。`stats.probeCaptureMode` は
  `hdr/ldr + cube/equirect`。既定は従来の LDR 読み戻しと同一。
- キューブマップIBL: `EnvironmentMap({cubeMap:true, cubeResolution,
  cubeFormat:'rgbe8'|'rgba16f'})` / `ReflectionProbe({cubeMap:true,
  cubeFormat:'auto'|'rgbe8'|'rgba16f'})` / `environmentAuto:{cubeMap:true}`
  （すべて既定OFF）。6面へ GGX 事前フィルタのミップを焼き
  （roughness→mip は従来式）、既存 split-sum BRDF LUT と接続。
  シェーダは `samplerCube` で方向を直接引くため equirect の極の
  歪みが無い。拡散は従来どおり SH。equirect 経路は互換として残る。
  純粋関数 `directionToCubeFaceUV` / `cubeFaceUVToDirection` /
  `cubeLodForRoughness` / `halfToFloat` / `floatToHalf` /
  `cameraFacesToCubeFaces` / `equirectToCubeFaces` /
  `sampleCubeFaces` / `prefilterCubeEnvironmentGGX` /
  `blendEnvironmentData`（`src/ibl.js`）。
- 制限（PARTIAL）: 選ばれた2プローブの片方だけキューブの場合は
  サンプラー型を混ぜられないため両方 equirect 経路で描く（絵は正しい）。
  事前フィルタのソースサンプルは面内クランプで継ぎ目が近似。
  捕捉時に PBR材質と水・ガラス・鏡を描かない従来制限はそのまま。
  CPU焼き込みのため高解像度・毎フレーム捕捉では重い。WebGPU未対応。
- 動的GI: `scene.gi = {dynamic:true, budget:1, sensitivity:1,
  blend:0.35, minInterval:0.2, threshold:0.1, maxAge:0}`（既定OFF。
  `createProbeGrid({dynamic:{...}})` / `probe.dynamicGi` でも可）。
  光・非PBR物・背景の変化を前フレームと比較し、変化量×距離減衰で
  各プローブのスコアを蓄積、閾値を超えたものを影響の大きい順に
  予算内（品質段 `probeCapturesPerFrame` も上限）で再捕捉する。
  再捕捉結果は前回と時間方向ブレンド（`blend`）してちらつきを抑える。
  `stats.dynamicGi` / `giRecaptures` / `giRecaptureReasons` /
  `giLastRecaptureReason` / `giPendingProbes` に状態と理由を公開。
  OFFでは検出自体が走らず従来の静的近似と同一。
  純粋関数 `normalizeDynamicGiSettings` / `dynamicGiChangeMagnitude` /
  `dynamicGiScoreForChange` / `selectDynamicGiRecaptures`（`src/gi.js`）。
- 制限（PARTIAL）: 追従は予算とブレンドのため遅れる。PBR材質と
  水・ガラス・鏡は捕捉に入らないため変化検出の対象外。インスタンス
  個別の移動は検出しない。速い変化では保留プローブが溜まる
  （`giPendingProbes` で見える）。
- 実験ページ: `lab/probe.html`（HDR捕捉・キューブ切替、明るい点の
  強さ。個別枠・飾りなし）、`lab/gi.html`（動く色付き物と光、
  動的GI切替・予算・感度）。スマホ対応維持、版20261230k据え置き。
- 検証: ユニット811合格/1スキップ/失敗0（812件、新規12件）。
  シェーダ実コンパイル1264件・失敗0（Mesa llvmpipe GL4.5、
  フラグ単体・全ペア・代表、ENV_CUBE/PROBE_CUBE含む。リンク6件）。
  起動スモーク5フレーム（動的GI再捕捉4回）と全lab使用API走査
  （17ページ、欠落0）。**実描画・実GPU・スマホ実機は未確認
  （NOT VERIFIED）**。pushは親がまとめて行う（未push）。

## 実装済み（物体速度バッファ＋点/スポットの体積光・PCSS、2026-12-30）

- 物体速度バッファ: 前フレームのモデル行列（WeakMap）とカメラ行列を
  保持し、不透明物を専用パスで描いて画面空間速度（UV/フレーム）を
  RGBA16F（RG=速度、B=有効）へ書く。RGBA16F不可の環境は RGBA8
  符号化（±0.5 UV/frameで飽和、階調は粗い）。
  `taa.velocityBuffer` / `motionBlur.velocityBuffer`（既定OFF）で
  有効化し、有効な画素ではTAA再投影とモーションブラーが物体速度を
  使う。OFFのフレームは速度パス自体を描かず従来と同一。
  純粋関数 `encodeVelocity` / `decodeVelocity` / `velocityFromClip` /
  `reprojectUv` / `velocityPx` / `clipPosition`（`src/velocity.js`）。
- 制限（PARTIAL）: 剛体変換のみ。スキニング・モーフ（対象メッシュは
  書かない）・インスタンスのspin/個別行列・透明物・alphaTest・線は
  対象外でカメラ再投影へ戻る。新規出現物は初回速度無効。
- 点・スポットの体積光: R8レイマーチへ距離減衰（表面と同じ
  `(1-(d/range)^2)^2`）・スポット円錐・光源ごとの位相関数で散乱を
  追加。遮蔽はローカル影アトラスに載った光源（点最大2・スポット
  最大2）だけ、載っていない光源は遮蔽なし（statsに出す）。
  設定 `localLightIntensity`（0で従来）/ `localLightRadiusScale` /
  `maxLocalLights`（0=品質段上限。品質段 `volumetricLocalLights`
  low2/medium4/high8/ultra12、自動最適化でも下がる）。
  純粋関数 `localLightAttenuation` / `spotConeFactor` /
  `localLightScatter`、CPU積分 `integrateVolumetricRay` にも接続。
- 点・スポットのPCSS: ローカル影アトラスを生深度で読み、透視深度を
  距離へ戻して遮蔽物との分離で半影半径を決める（接触で最小、
  浮くほど広い）。`scene.shadowSettings.pcss` が全光源へ効き、
  `light.shadow.pcss`（点・スポット含む）が優先。既定OFFで従来PCF。
  純粋関数 `pcssPerspectiveDepthToDistance` /
  `localShadowFrustumWidth` / `pcssLocalPenumbraRadiusTexels`。
  制限（PARTIAL）: 距離は光源正面方向の近似、探索はタイル内のみ、
  PCSS有効時に他光源のPCFは手動比較（ハードウェアPCFと僅かに違う）。
- 実験ページ: `lab/taa.html`（動く棒・速度ON/OFF・モーションブラー
  切替）、`lab/volumetric.html`（点・スポットの体積光切替と強さ）、
  `lab/shadow.html`（太陽/点/スポット切替）。個別枠・スマホ対応維持。
  import map版は上げていない（20261230kのまま、`src/velocity.js`
  だけ全labへ追加。版上げは親が最後に行う）。
- 検証: ユニット799合格/1スキップ/失敗0（800件、新規13件）。
  シェーダ実コンパイル1160件・失敗0（Mesa llvmpipe GL4.5、
  フラグ単体・全ペア・代表・rendererテンプレート12件、リンク17件）。
  起動スモーク5フレームと全lab使用API走査（17ページ、欠落0）。
  **実描画・実GPU・スマホ実機は未確認（NOT VERIFIED）**。

## 実装済み（R13 異方性反射＋UVタイリング変換）

- 異方性反射: `Material` に `anisotropy`（0..1、既定0）/
  `anisotropyRotation`（ラジアン、既定0）を追加。PBR直接光
  （方向光・点光源・スポット共通の `pbrLight`）で異方性GGXの
  D（alphaTangent/alphaBitangent）とSmith相関Vを計算する。
  接線Tは筋の方向で、alphaTangent<alphaBitangent のため
  ハイライトは筋に直交する方向へ伸びる。接線はジオメトリ接線
  （normalMap無しでも anisotropy>0 かつ接線があれば使う）、
  無ければ画面微分cotangent frame、退化したら法線に直交する
  安定軸。法線マップ併用時は摂動後のNで直交化する。
  クリアコートは等方のまま。
- UV変換: `mapRepeat`（既定[1,1]、0近傍は最小絶対値へ、負値は
  反転）/ `mapOffset`（既定[0,0]）/ `mapRotation`（ラジアン）を
  追加。変換式は `uv' = mapOffset + R(mapRotation) * (mapRepeat * uv)`
  で、map/normalMap/roughnessMap/metallicMap/aoMap/emissiveMap
  全部とSSR Gバッファの粗さサンプルに同じ変換が掛かる。
- 既定OFF互換: anisotropy=0 / 恒等UVでは ANISO / UVTRANSFORM
  フラグが立たず、生成シェーダは従来とバイト同一（468組み合わせで
  照合）。テクスチャユニットは増やしていない。
- 純粋関数: `normalizeAnisotropySettings` / `anisotropicAlphas` /
  `transformUv` / `isIdentityUvTransform`（`src/anisotropy.js`、
  CPUとシェーダ同式）。cloneとシーンJSON往復にも追随。
- 実験ページ: `lab/anisotropy.html`（ブラッシュドメタルの円盤1つ
  だけ。異方性・筋の向き・粗さ・光の角度・UV繰り返し・UV回転、
  スマホ対応維持）。全labページの import map 版を `20261230k` へ
  上げ、`src/anisotropy.js` を追加した。
- 制限（PARTIAL）: IBL/反射プローブ/解析環境は bent reflection＋
  実効粗さ（roughness/sqrt(aspect)）の近似で、異方性IBLではない。
  接線が無い形状は画面微分フレーム依存。スロットごとの個別UV変換
  は無い。WebGPU未対応。実描画・実GPU・スマホ実機は未確認。
- 検証: ユニット786合格/1スキップ/失敗0（787件、新規11件）。
  シェーダ実コンパイル1068件・失敗0（Mesa llvmpipe、フラグ単体・
  全ペア・代表、代表5件はリンクも確認）。起動スモーク（円盤相当
  シーン5フレーム）と全lab使用API走査（17ページ、欠落0）。
  **実描画・実GPU・スマホ実機は未確認（NOT VERIFIED）**。

## 水の質改善（2026-12-30、本人の実画面評価を受けて）

- 方向性細波12波: 値ノイズ4階層の等方的なまだらを、流れ方向中心に
  散らした方向波の解析勾配へ置換（波長約2.8m→0.16m、ω=sqrt(gk)の
  分散関係）。細かい波は遠くで法線から消えるが斜面分散は残り、
  反射の粗さとして効く。`detailWaves=0` で従来ノイズ法線へ戻る。
  CPU `waterDetailWaves` / `waterDetailSlope` とシェーダ同式。
- 反射ぼかし: 斜面分散と距離から半径を決める5タップぼかし
  （縦へ伸ばす）。反射歪みは上限付き。`reflectionBlur=0` で鋭い従来反射。
- 太陽反射をGGX化: 斜面分散が粗さになり、光の道が広がって弱まる
  （`waterSunSpecular` と同式。detailWaves=0 では従来きらめき）。
- 岸際: 水深0.09mで柔らかく消えるアルファ（交線隠し）、寄せては返す
  泡の帯、傾きで崩す泡模様。屈折は水深でずれ量を変え上限付き＋
  わずかな色分離。コースティクスは傾きで網目を歪め太陽高度で弱める。
  浅瀬・波頭の散乱（`scatterStrength`、0で従来寄り）。
- 設定: `detailWaves` / `reflectionBlur` / `scatterStrength`（各0〜2）。
  プリセットにも性質差（海は強く池は弱い）。水だけページに
  スライダー3本追加、スマホ対応維持。全lab import map版 `20261230g`。
- 検証: ユニット775合格/1スキップ/失敗0（新規7件）。シェーダ実
  コンパイル936件・失敗0（Mesa llvmpipe、フラグ単体・全ペア・代表）。
  起動スモークと全lab使用API走査欠落0。
  **実描画・実GPU・スマホ実機は未確認（NOT VERIFIED）**。
  見た目の判断は本人の実画面。屈折は画面内のみ、コースティクスは
  代替模様（EXPERIMENTAL）のまま。

## 実装済み（今回 R12）

- 品質段の一括制御: `QUALITY_PRESETS`（low/medium/high/ultra）を拡張し、
  既存4項目（renderScale/shadows/shadowMapSize/lodBias、値は従来どおり）に
  maxPixelRatio / reflectionResolution / probeResolution /
  probeCapturesPerFrame / cloudQuality / rainQuality / fogQuality /
  postResolutionScale / ssrSteps / ssrResolutionScale / volumetricQuality /
  bloomIterations / aoEnabled / motionBlurSamples / antialiasSamples を追加。
  品質段は「上限」として効き、手動設定は書き換えず重い側だけ抑える
  （段を上げ直せば手動値が戻る）。AOだけ low と自動最適化の深い段階で無効化。
- 配線: Engine が実効品質（自動最適化の段階まで合成）を ctx.quality で
  renderer へ渡し、SSR/ボリュメトリクス/ブルーム/AO/MSAA/モーションブラー/
  ポスト解像度/平面反射解像度/プローブ捕捉解像度と回数に上限が効く。
  雲・雨・霧は `engine.applyQualityToSystems({cloud, rain, fog, fogVolume})`
  で配る。`setQuality` / `setOptions` で個別項目も指定できる。
- 自動最適化: 既存 AdaptiveQuality の段階に反射/ポスト/雲/ボリュメトリクス
  の低下を追加（`effectiveQualitySettings` が純粋関数で合成）。
- fps計測: `engine.getPerformanceStats()`（fps/frameMs/p50/p95/cpu/描画/
  GPU時間/drawCalls/三角形数。GPUタイマーが無い環境は gpuMs=null で公開）。
  `getStats()` にも quality / frameP50Ms / adaptive 状態を追加。
- スマホ既定との整合: `recommendedQualityForDevice({mobile})` は
  medium / maxPixelRatio 1.5 / 自動最適化（目標30fps・下限0.5）で、
  実験場スマホ対応の既定と一致。品質段を明示したときだけ段の
  maxPixelRatio が効き、明示 maxPixelRatio が優先（既定 high は従来どおり2）。
- 実験ページ: `lab/quality.html`（品質だけ。fps大表示、品質段・自動最適化・
  目標fps・負荷・SSR/霧と光/ブルーム/AO切替、スマホ対応維持）。
  全labページの import map 版を `20261230f` へ上げた。
- 制限（PARTIAL）: 実GPUのfpsは端末依存で、こちらでは未計測。
  自動最適化はフレーム間隔とCPU時間で判断し、GPUタイマーが無い環境では
  GPU負荷を完全には検知できない。WebGPU未対応。実描画・スマホ実機は未確認。

## 実装済み（R11）

- 材質プリセット: `createMaterialPreset(name, opts)` で木/石/
  コンクリート/土/砂/雪/氷/プラスチック/濡れた地面の Material を作る。
  `generateMaterialPresetMaps()` でテクスチャ一式だけ、
  `sampleMaterialPreset()` で1点の場も取れる。既存の Material 生成は
  不変で、プリセットを使わなければ従来と完全同一。
- 手続き生成: 周期バリューノイズFBM・周期ボロノイ・粒ハッシュ・
  周期サイン波で、アルベド/高さ/粗さ倍率/AO/発光の場を作る。
  模様はすべて周期関数で継ぎ目なくタイルでき、同じ seed では同じ絵。
  生成条件は size（32〜512、既定256）/ seed / scale / contrast /
  normalStrength。同じ条件はキャッシュ共有。
- R1マップ接続: map（アルベド sRGB）、normalMap（高さ場Sobel）、
  ormMap（R=AO絶対値/G=粗さ倍率/B=金属度倍率）を roughnessMap・
  metallicMap・aoMap の3スロットへ共有、emissiveMap（雪のきらめき・
  氷のひびだけ弱く光る）。Material 側の roughness/metallic は上限値、
  color/emissive は倍率（glTF factor×texture と同じ約束）で、
  個別上書き・スロット外し・`maps:false` の出口がある。
- 濡れた地面は水たまり部分だけ粗さほぼ0＋SSRマスク0.9＋クリアコートで
  R5 SSRと組み合わさる。氷・プラスチックはクリアコート付き。
- 実験ページ: `lab/material.html`（材質だけ。球/箱/板、模様の細かさ・
  粗さ上限・凹凸・太陽の高さ、マップON/OFF、SSR、リニア切替、
  スマホ対応維持）。全labページの import map 版を `20261230e` へ上げ、
  新モジュール `src/material-presets.js` を追加した。
- 制限（PARTIAL）: 2D手続き模様で写真素材ではない。異方性反射なし。
  UVタイリング倍率が無いため模様の細かさは生成時 scale（整数段）で
  決める。生成は256pxで1材質約0.1秒（Node実測）。WebGPU未対応。
  実描画・実GPU・スマホ実機は未確認。

## 実装済み（R10）

- 物理大気: `AtmosphereSky` に `physical:{enabled, turbidity,
  rayleighScale, mieG, sunIntensity, moonIntensity, moonPhase, altitude,
  multiScatter, groundAlbedo, exposure}`（既定OFFで従来の近似パレットと
  完全同一）/ `sky.setPhysicalAtmosphere({...})`。Rayleigh散乱
  (5.8,13.5,33.1)e-3/km・Mie散乱（濁り×Henyey-Greenstein前方散乱）・
  オゾン吸収を、地球半径6360km・大気上端6460kmの球殻で単一散乱積分。
  地平線の伏角より下は地球の影で透過率0になり、朝夕の赤・反対側の
  青紫・薄明は幾何から出る。
- 透過率LUT（高度×天頂角余弦、64×32）を事前計算し、CPU
  （`skyRadiance` / `atmosphereLighting`）とGPUシェーダ（PHYSKY、
  RGBA8 unit3、視線16ステップ）の両方が引く。濁りが変わったときだけ
  作り直す。状態は `stats.atmosphere`。
- 太陽・月光・朝昼夕夜: 太陽円盤は既存 setSunDisc のまま。月は月齢で
  方向と欠けと月光散乱が変わる。`atmosphereLighting()` が透過率から
  太陽色・強さ・月光・環境光・霧色・星の濃さを返す（DayNightCycleと
  sunLighting近似は変更なし）。
- 高度による空気の色: `altitude`（m）で天頂の青の濃さが変わる。
- 天候連動の1本化: `WEATHER_PRESETS`（快晴/霞/曇り/どんより/雨/霧/雪）
  → `resolveWeather()` → `applyWeatherToSystems()` が既存
  AtmosphereSky / CloudSystem / RainSystem / FogSystem へ配る。
  季節は `sunDirectionFromTimeSeason()`（赤緯・時角・緯度）と
  `SEASON_PRESETS`。
- 実験ページ: `lab/sky.html`（空だけ。時刻・物理ON/OFF・濁り・高度・
  月齢・季節・天候、スマホ対応維持）。全labページの import map 版を
  `20261230d` へ上げ、新モジュール `src/atmosphere.js` を追加した。
- 制限（PARTIAL）: 単一散乱のみ（多重散乱は一様項の近似）。LUTは
  RGBA8で暗部階調が粗い。月面模様なし・月軌道は近似。雲自体の散乱は
  CloudSystem / R8の担当のままで未統合。季節は太陽軌道と濁り/地面色
  のみ。WebGPU未対応。実描画・実GPUは未確認。

## 実装済み（R9）

- GI近似: `ME.createProbeGrid({origin, counts, spacing, resolution,
  intensity, ...})` で反射プローブを格子状に並べ、場所ごとの間接光
  （SH irradiance）を持つ。`scene.add(grid)` で有効、捕捉は1フレーム
  最大2プローブずつ。`ME.invalidateProbeGrid(grid)` で全再捕捉。
  影響箱は既定で間隔の1.6倍・ブレンドは最大間隔の0.75倍で、継ぎ目で
  急に切り替わらない。総数上限96。
- 非PBR拡散にもプローブ間接光をブレンドするよう拡大（従来はPBRと
  ガラスだけ）。赤い壁・青い壁の色が白い床・球へ移る。水・鏡は対象外。
- SSAO間接光化: `ao` 効果に `mode:'indirect'|'final'`（既定OFF、
  mode既定indirect）。indirect は深度プリパスで AO を先に計算し、
  間接光（IBL・環境光・aoMap）だけに掛ける。直接光は暗くしない。
  final は従来の最終色掛け（互換）。状態は `stats.ao` / `stats.giProbes`。
- 実験ページ: `lab/gi.html`（間接光だけ。格子・AO・太陽の切替、
  スマホ対応維持）。全labページの import map 版を `20261230c` へ上げ、
  新モジュール `src/gi.js` を追加した。
- 制限（PARTIAL）: 静的近似（再捕捉まで動く物・光に追従しない）、
  LDR捕捉、PBR・水・ガラス・鏡は捕捉に描かれない、最大2プローブ/
  オブジェクト、SSAOは画面空間近似で透明物対象外、深度プリパス分の
  描画増、ボリュメトリクス環境散乱は一様値のまま、WebGPU未対応。

## 実験場スマホ対応（2026-12-30、本人の指示）

- トップ: スマホ幅で1列、リンクは44px以上のタッチ対象。
- 全lab 12ページ: canvas は 100dvh＋touch-action:none（1本指回転・
  2本指ピンチ/パンは OrbitControls の既存ポインタ処理。attach 時にも
  touchAction を設定）。調整パネルはスマホ幅/横向き低高さで下シート
  （最大46dvh・スクロール可）になり、最初は閉じて「調整を開く」
  ボタンで開閉。スライダー・ボタン・選択・チェックは指で触れる大きさ。
- 重さのスマホ既定: quality medium（renderScale 0.8・影1024）、
  maxPixelRatio 1.5、adaptiveQuality（目標30fps・下限0.5）。
  PC既定は従来どおり high / 2 / 自動調整OFF。
- import map 版を `20261230b` へ上げた。
- 実機表示・実GPUは未確認（NOT VERIFIED）。見た目と操作感は本人の
  スマホ実画面が判断材料。

## ポストシェーダ宣言漏れ修正（2026-12-29、本人の実画面エラー）

- エラー: `uSourceAlphaOne : undeclared identifier`（_postPass）。
  R7で入れた使用箇所に対し、宣言がAOぼかし側のシェーダに
  誤って入っていた。宣言をポストシェーダへ移し、AO側の
  未使用宣言を削除。
- ついでに実コンパイルで見つけた2件も修正:
  CSM+PCSS の `sampler2DArray` に precision が無かった件、
  MAP_SRGB/EMISSIVE_SRGB 単独で sRGBデコード関数が
  入らなかった件（renderer経由では LINEAR と同時のみ）。
- 検証: メインシェーダ1204組み合わせ（単体・全ペア・代表フル・
  ランダム）+ renderer内テンプレート9件 = 2417件を
  Mesa（llvmpipe、GL 4.5 core）で実コンパイルし失敗0。
  ユニット718合格/1スキップ/失敗0（未宣言uniform回帰テスト追加）。
  全labページの import map 版を `20261229f` へ上げた。
  実ブラウザ（Safari/ANGLE）実描画は未確認。

## labキャッシュ混在修正（2026-12-29）

- 本人の実画面で `_renderState` 例外が再発。スタックの行番号
  （renderer.js:885 / drawLists:1369 / render:1459）は修正済み
  ファイルより1行少なく、修正前の `gl.disablei/colorMaski` 版が
  ブラウザキャッシュに残って新しいページと混ざったものと判断。
  現在の `_renderState` 本体に例外要因は無い（標準WebGL2呼び出しのみ）。
- 対策: 全labページに import map を入れ、全135モジュールを
  `?v=20261229c` 付きURLへ振り替えて古いキャッシュを踏まない形にした。
  import map 非対応ブラウザでは従来どおり相対読み込みに落ちる。
- エラー表示にメッセージ本体を追加（Safari の stack は本体を含まない）。
  エンジンの `_reportError` も本体を文字列側に出す。
- 検証: ユニット698合格/1スキップ/失敗0、全lab構文確認、
  シェーダ1024組み合わせ生成確認。実ブラウザ実描画は未確認。

## lab真っ黒修正（2026-12-29）

- SSR: WebGL2に無い `gl.disablei` / `gl.colorMaski` を呼んで例外停止していた。
  透明パスで `drawBuffers([COLOR_ATTACHMENT0])` に絞る方式へ変更。
- rain: 建物を消した残りの未定義変数（`h` / `i`）で例外停止していた。削除。
- probe / ガラス+プローブ: サンプラー配列の非定数索引と、非PBRへの
  IBLブロック適用でシェーダコンパイル失敗し得た。定数索引分岐と
  フラグ前提（IBLはPBRのみ、PROBEは単独可）へ修正。
- 全labページにエラー表示（画面下）を追加。真っ黒で原因不明を防ぐ。
- 検証: ユニット697合格/1スキップ/失敗0。全labページをモックGLで
  起動し生成シェーダ全件をMesaで実コンパイル確認。実ブラウザ実描画は未確認。

## 実装済み（今回 R8）

- ボリュメトリクス: `postProcessing.setEffect('volumetric', {enabled,
  quality, steps, resolutionScale, fogDensity, fogHeight, fogBaseHeight,
  fogColor, ambientIntensity, sunIntensity, anisotropy, cloudCoverage,
  cloudBase, cloudThickness, cloudDensity, cloudColor, waterLevel,
  underwaterDensity, underwaterColor, maxDistance, shadowBias})`
  （既定OFFで従来と完全同一）。深度からレイを伸ばし、解像度を落とした
  フルスクリーンパス（MRT 2出力: 散乱光 / 透過率）で単一散乱を積分し、
  トーンマップ前に scene * 透過率 + 散乱光 で合成する。
- 高度霧（地面近くで濃く上ほど薄い）、雲スラブ（3Dノイズの層。
  中へ入れる）、水中媒質（waterLevel より下。赤から吸収されて青緑に寄る。
  カメラが水面下でも視線が潜っても同じ式）。
- 光の筋: 太陽方向・色は既存の方向光から取り、Henyey-Greenstein
  位相関数（前方散乱）に影マップの遮蔽を掛ける。遮蔽は方向光の影1枚
  （CSM時は先頭カスケード）。影が無いフレームは遮蔽なしで動かし、
  `stats.volumetric` に理由を出す（偽装しない）。
- 品質段 low/medium/high/ultra でステップ数16/32/48/64と解像度
  0.25/0.5/0.5/1。steps / resolutionScale の明示指定（0以外）が優先。
- 既存の局所霧シェル（FogVolumeSystem）と加算シャフト、距離霧
  （FogSystem）は消していない。同時に有効化すると霧が二重になるため、
  レイマーチ有効時はそちらを切る。置き換えの入口はこの効果。
- 実験ページ: `lab/volumetric.html`（霧と光だけ。地面と遮蔽の箱最小限、
  霧の濃さ・高さ・太陽・前方散乱・雲・水中・品質）。全labページの
  import map 版を `20261230a` へ上げ、新モジュール `src/volumetric.js`
  を追加した。
- 制限（PARTIAL）: 単一散乱のみ（多重散乱は ambientIntensity の一様な
  環境散乱で代用）。遮蔽は方向光の影1枚だけで範囲外は光が漏れる。
  点光源・スポットの体積光なし。低解像度積分で細い遮蔽物の縁がにじむ。
  時間蓄積なし（TAA履歴にも入らない）。ブルーム・DOF・モーション
  ブラー・FXAAは合成前の色を見るため光の筋の明点は滲まない。
  WebGPU未対応。

## 実装済み（今回 R7）

- 時間的アンチエイリアス TAA: `postProcessing.setEffect('taa',
  {enabled, historyWeight, jitterScale, clampGamma, maxVelocity})`
  （既定OFFで従来と完全同一）。Halton(2,3) 16フレームの投影ジッタ
  （本パスだけ）+ 履歴バッファ2枚ピンポン（HDR時はRGBA16F）+
  深度からのカメラ再投影。解決はトーンマップ前のシーン色に対して
  行い、SSR合成・ブルーム・DOF・FXAAは解決後の色から計算する。
- ゴースト対策: 近傍3x3の分散クリッピング（平均±clampGamma*標準偏差）
  と画面速度による履歴重みの低下。再投影先が画面外・初回・解像度
  変更・ジッタ量変更時は履歴を使わない。`engine.resetTaaHistory()`
  で明示リセット（カメラカット・シーン切替時）。
- MSAAとは併用しない（TAA有効フレームは明示MSAAもHDR既定MSAAも
  止め、`stats.antialias` に 'taa (msaa disabled)' と出す）。
  状態は `stats.taa` で公開。
- 実験ページ: `lab/taa.html`（ギザギザだけ。斜めの細い棒と奥へ並ぶ
  細い柱、動かせる棒1本で残像確認）。全labページの import map 版を
  `20261229e` へ上げ、新モジュール `src/taa.js` を追加した。
- 制限（PARTIAL）: 物体速度バッファなし。再投影はカメラ運動のみで、
  動く物体・透明物・水面・パーティクルは残像が出得る（クリッピング
  で抑える近似）。SSR自体のノイズは蓄積されない。WebGPU未対応。

## 実装済み（R6）

- PCSS（遮蔽距離で変わる影のぼけ）: `scene.shadowSettings.pcss`
  または方向光 `shadow.pcss`（ライト優先）で
  `{enabled, lightSize, maxRadius, minRadius}`。既定OFFで従来の
  固定半径PCFと完全同一。`lightSize` は光源の見かけの直径
  （実太陽は約0.0093、既定0.18は芸術的設定）。softness は半径の倍率。
- 遮蔽物探索（生深度ポアソン16タップ、ピクセル回転付き）→
  半影半径 = 遮蔽物〜受け面距離 × lightSize / 2（ワールド単位）→
  可変半径の手動比較PCF。PCSS有効フレームだけ影テクスチャを
  比較モードNONE+NEARESTにして生深度を読む（追加パスなし）。
- CSM対応: カスケードごとのフラスタム幅・深度範囲を渡し、
  ぼけ幅をワールド単位で一定にする（境界で跳ばない）。
- 実験ページ: `lab/shadow.html`（影だけ。同じ球3個を接する/
  1.5m浮く/4m浮く高さに置き、縁のぼけの違いを見る）。
  全labページの import map 版を `20261229d` へ上げ、
  新モジュール `src/pcss.js` を追加した。
- 制限（PARTIAL）: 方向光の影だけ。点・スポット影は従来PCF。
  遮蔽物探索16タップの近似（小さい遮蔽物は光漏れし得る）、
  回転タップの粒状感（R7 TAAで緩和見込み）。WebGPU未対応。

## 実装済み（R5）

- 画面空間反射 SSR: `postProcessing.setEffect('ssr', {enabled:true})`
  （既定OFF）。反射を受ける面は `Material.ssr`（0..1、既定0）。
  `applyWetness` が濡れ具合に応じてマスクも上げる（乾かすと戻る）。
- 本パスだけ MRT 第2出力（Gバッファ RGBA8）に世界法線（八面体）/
  粗さ / マスクを書く。透明物は上書きしない。MSAA 時も解決する。
- 深度レイマーチ（等間隔+ジッタ、二分法で交点詰め）で画面内の色を
  拾い、画面端・距離・粗さ・フレネルで信頼度を決める。SSR パスは
  resolutionScale（既定0.5）、合成はトーンマップ前・粗さミップぼかし。
- 設定: intensity / maxDistance / thickness / steps / maxRoughness /
  edgeFade / resolutionScale。状態は `stats.ssr` で公開。
- 実験ページ: `lab/ssr.html`（濡れた地面だけ。赤・青・黄の形は
  映り込み確認の最小限）。
- 制限（PARTIAL）: 画面外・遮蔽裏は映らない。法線はジオメトリ法線。
  合成は加算近似（IBLと二重になる分は作者調整）。ブルームはSSR合成
  前の色から抽出。水・ガラス・鏡はマスク0。WebGPU未対応。

## 実装済み（R3）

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
- 制限（PARTIAL）: テクスチャ補間・ミップは sRGB 値のまま。
  水・ガラス・鏡の固定色定数は R4 で変換済み。平面反射・屈折の
  補助ターゲットは R4 で HDR 化、プローブ捕捉は 14番準備で linear 時
  自動HDR化（HDR不可環境は LDR へ落ち理由を公開）。
  WebGPU バックエンドは未対応。詳細は冒頭「14番」節。

## 実装済み（今回 R4）

- Gerstner波4波: 頂点シェーダで変位＋解析法線＋crest（波頭の尖り）。
  `gerstnerWaves()` / `gerstnerSample()` が CPU と同式で、
  `RealisticWater.heightAt()` も同じ波で答える。位相速度は深水波の
  分散関係。`gerstnerStrength=0` で従来の法線波のみに戻る。
- シーンデプス水深: 屈折補助ターゲットに深度テクスチャを保持し、
  逆VPで水底を復元して水深色・岸泡・吸収・コースティクス減衰を
  実測水深で決める。取れない場合は岸距離プロキシへ戻り
  `stats.waterDepth='proxy'` で公開。深度配線は R5 SSR と共通。
- 屈折・反射の補助ターゲットを RGBA16F（HDR）化。拡張が無ければ
  RGBA8 へ落ち `stats.surfaceHdr='unsupported'`。プローブ捕捉は
  LDR のまま（PARTIAL）。
- Beer-Lambert 吸収（`waterTransmittance`、赤から消える）と clarity。
  屈折先が前景の画素は未ずれへ戻してハロー防止。
- 海/湖/川/池プリセット（`WATER_PRESETS` / `setPreset()`）。
  serialize は version 3（v1/v2 も読める）。
- 表面シェーダの固定色定数を linear 時に変換（`surfCol()`、R3の残り）。
- 実験ページ: `lab/water.html`（水だけ。傾斜した水底1枚、性質切替、
  波の尖り・吸収・雨の波紋・リニア切替）。
- 制限（PARTIAL）: 屈折は画面空間のみ。コースティクスは代替模様
  （EXPERIMENTAL）。反射は水1平面。水中フォグ・光芒は R8。
  heightAt は水平変位のため近似。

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

- `npm test` 全件: **768 pass / 1 skip / 0 fail**（769件、R11時点759+新規9）。
  新規 `tests/unit/quality-r12.test.js` 9件: 既存4項目の互換・段の単調性・
  正規化クランプ・自動最適化の実効品質・ポスト上限（手動不変）・端末推奨・
  fps要約と段階遷移・エンジン/レンダラ配線・公開API。シェーダは無変更のため
  実コンパイル再実行なし（未宣言uniform回帰テストは全件に含まれ合格）。
  起動スモーク: 品質ページ相当シーンをNodeで構築し品質段ごとに配って5フレーム。
  （R11時点の記録）759 pass / 1 skip / 0 fail（760件）。
  新規 `tests/unit/material-presets-r11.test.js` 9件: 必須プリセットと
  不明名例外、生成オプションのクランプ、周期性（継ぎ目なし）と決定性、
  ORMパック共有と色空間、法線の単位性、材質ごとの性質差（粗さ・
  明るさ・濡れ・艶・AO）、個別上書きの出口、キャッシュ、シェーダ構造、
  公開API。シェーダ実コンパイル: フラグ単体・全ペア・代表フル＋
  R11代表（PBR+PBRMAPS+NORMALMAP+MAP）等497組み合わせ×頂点/断片=
  994件を Mesa（llvmpipe、GL 4.5）で実コンパイルし失敗0（シェーダ自体は
  無変更）。起動スモーク: 9材質の球をSceneへ構築し5フレーム相当。
  全labページ使用API機械走査: 欠落0。
  （R10時点の記録）750 pass / 1 skip / 0 fail（751件）。
  新規 `tests/unit/atmosphere-r10.test.js` 12件: 設定既定OFF・クランプ、
  位相関数、透過率（天頂は青から減る・地平線で赤だけ・地球の影で0）、
  LUTと直接積分の一致・単調性、空放射（昼の天頂の青・夕方の太陽側の赤・
  夜の暗さ・高度の色）、月（満月の向き・月光）、照明（太陽色の赤み・
  夜の月光と星）、季節（南中高度・日の出・方位）、天候解決と既存
  システムへの配布、AtmosphereSky物理の互換・LUT再生成・serialize往復、
  シェーダ構造（PHYSKYはフラグ時のみ・未宣言なし・renderer配線）、公開API。
  シェーダ実コンパイル: フラグ単体・全ペア・代表フル等468組み合わせ
  ×頂点/断片=936件を Mesa（llvmpipe、GL 4.5）で実コンパイルし失敗0。
  起動スモーク: lab/sky.html と同じ生成コードをNodeで構築し、時刻を
  進めながら5フレーム（天候配布込み）実行。全labページ使用API機械走査:
  欠落0。
  （R9時点の記録）738 pass / 1 skip / 0 fail（739件）。
  新規 `tests/unit/gi-r9.test.js` 8件: AO設定既定OFF・mode・クランプと
  パイプライン検証、直接光が暗くならない数値、格子位置・重なり・上限、
  Group/Scene.collect/invalidate、シェーダ構造（AOは間接光項だけ・
  非PBR+PROBE未宣言なし）、レンダラ配線、公開API・状態区分。
  シェーダ実コンパイル: フラグ単体・全ペア・代表フル等439組み合わせ
  ×頂点/断片=878件を Mesa（llvmpipe、GL 4.5）で実コンパイルし失敗0。
  （R8時点の記録）729 pass / 1 skip / 0 fail（730件、R7時点718+新規11）。
  新規 `tests/unit/volumetric-r8.test.js` 11件: 設定既定OFF・品質段・
  クランプ、位相関数（等方1・前方散乱の既知値）、高度霧の1/e点と単調性、
  雲スラブの内外・coverage/noise単調性、水中密度と赤優先吸収、
  レイ積分（無媒質は恒等・霧の透過率exp(-3)・遮蔽で光の筋が消える・
  水中の色寄り）、パイプライン登録・検証、レンダラ配線
  （トーンマップ前合成・影1枚・stats）、公開API。
  シェーダ実コンパイル: メイン1204組み合わせ（単体・全ペア・代表フル・
  ランダム）+ renderer内テンプレート10件 = 2418件を Mesa（llvmpipe、
  GL 4.5 core）で実コンパイルし失敗0。テンプレート8件はリンクも確認。
  未宣言uniform回帰テスト（post-shader-decls）の対象に新シェーダも
  入っている（テンプレート10件中1件がボリュメトリクス）。
  新規 `tests/unit/taa-r7.test.js` 9件: 設定既定OFF・クランプ、Halton
  ジッタ（±0.5px・16フレーム循環・全て異なる位置）、ジッタ投影の
  既知値、履歴重みの速度減衰、分散クリッピング、解決の収束、
  パイプライン登録、レンダラ配線（本パスだけジッタ・MSAA停止）、公開API。
  新規 `tests/unit/pcss-r6.test.js` 9件: 設定既定OFF・クランプ・合成
  （ライト優先）、遮蔽物平均、半影半径（接触で最小・距離と光源サイズで
  単調増加・上限・ワールド一定）、シェーダ構造（PCSSは生深度、
  従来は比較サンプラー）、レンダラ配線、scene io 往復、公開API。
  新規 `tests/unit/ssr-r5.test.js` 8件: 設定既定OFF・クランプ、八面体
  法線の往復、各種フェードの単調性、Material.ssr と濡れ連動・復元、
  ポストパイプライン登録・検証、シェーダ構造（Gバッファはフラグ時のみ）、
  レンダラ配線、公開API。
  新規 `tests/unit/water-r4.test.js` 9件: プリセットの性質差、設定
  クランプ、Gerstner波の分散・振幅予算、サンプルの法線・crest、
  吸収の波長順、岸泡の単調性、heightAt/serialize v3、シェーダ構造、
  レンダラ配線。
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

## 未実装（R1〜R12完了後）

納品文書 `delivery.md` に一覧。主なもの: WebGPU移植、多重散乱、
本物のCaustics、dist再生成、実GPU・スマホ実機検証（NOT VERIFIED）。
キューブマップIBL・HDRプローブ捕捉・動的GIは2026-12-30に
既定OFFの切替付きで実装済み（PARTIAL、上記）。

## 制約・既知の問題

- equirect事前フィルタは極付近で歪む（PARTIAL）。既定経路はそのまま。
  キューブマップ直接サンプル（cubeMap:true）では歪みが無いが、
  混在プローブ時は equirect 経路へ戻る。
- プローブ捕捉は既定LDR（RGBA8）読み戻し。captureHdr:true で
  RGBA16F捕捉になるが、拡張・読み戻し形式が無い環境ではLDRへ
  落ちて理由を公開する。
- CPU焼き込み: 解析環境の再生成 約140ms（実測、Node）。大きいHDRでは
  `prefilterSamples` を下げるか `prefilter:false`。
- 色空間は既定 legacy（非リニア）のまま。linear は切替時のみ有効で、
  見た目の評価後に既定化を判断する。
- dist/ルートコピーはsrcより古い（既知）。今回はsrcのみ更新。
  labページはsrc直読みなので影響なし。
- テクスチャユニット9〜13は状態キャッシュ対象外（毎回bind）。

## 動作確認方法（本人用、個別の枠）

push後:
- 反射プローブだけ: https://banana098905.github.io/Massive-engine/lab/probe.html?v=20261230l
  HDR捕捉を入れると明るい点の映り込みが強さに応じて鋭く光り、
  切ると白く潰れるか。キューブ切替で映り込みの歪みが変わるか。
  HDR不可の環境では理由が表示されるか。
- 間接光だけ: https://banana098905.github.io/Massive-engine/lab/gi.html?v=20261230l
  マゼンタの箱と光が回ると色移りが少し遅れて追従するか。
  動的GIを切ると色移りが止まるか。予算・感度で追従が変わるか。
- ブラッシュドメタルだけ: https://banana098905.github.io/Massive-engine/lab/anisotropy.html?v=20261230l
  円盤の光の筋が筋に直交する方向へ伸びるか。「筋の向き」を回すと
  光の筋も回るか。異方性を0にすると丸いハイライトに戻るか。
  UV繰り返しを上げると模様が細かくなるか。光の角度を動かすと
  筋の出方が変わるか。
- 品質だけ: https://banana098905.github.io/Massive-engine/lab/quality.html?v=20261230f
  品質段を low→ultra と切り替えて fps と解像度・影・SSR上限が変わるか。
  負荷を上げて自動最適化を入れると段階が下がって fps が目標へ寄るか。
  スマホでは最初から medium・自動最適化ONか。
- 材質だけ: https://banana098905.github.io/Massive-engine/lab/material.html?v=20261230e
  木・石・コンクリート・土・砂・雪・氷・プラスチック・濡れた地面を
  切り替えて、模様・凹凸・艶の違いが見えるか。マップを切ると単色に
  戻るか。濡れた地面で水たまり部分に赤・青の形が映るか（SSRを切ると
  消えるか）。模様の細かさを上げても継ぎ目が出ないか。
- 空だけ: https://banana098905.github.io/Massive-engine/lab/sky.html?v=20261230d
  時刻を夕方（17〜18時）へ寄せると太陽側だけ赤く、反対側は青紫に沈むか。
  物理大気を切ると従来の近似パレットに戻るか。濁りを上げると太陽周りが
  白く霞むか。高度を10000mにすると天頂が濃い青になるか。夜（0時）で
  月齢0.5の月が見え、0にすると消えるか。季節を冬にすると同じ時刻でも
  太陽が低くなるか。
- 間接光だけ: https://banana098905.github.io/Massive-engine/lab/gi.html?v=20261230c
  白い床と球に、左の赤・右の青がうっすら移るか。格子を切ると色移りが
  消えるか。AO「間接光だけ」で箱の隅は暗くなるが太陽の当たる面は
  暗くならないか。「全体（従来）」だと直接光まで暗くなるか。
- 霧と光だけ: https://banana098905.github.io/Massive-engine/lab/volumetric.html?v=20261230a
  地面近くの霧が奥ほど濃く、上ほど薄いか。太陽を低くしたとき箱の影の
  部分で光の筋が欠けるか。「点・スポットの体積光」を入れると箱の間の
  暖色の点光源とスポットの筋が霧に散り、箱の影で欠けるか。
- ギザギザだけ: https://banana098905.github.io/Massive-engine/lab/taa.html
  斜めの細い棒と奥の細い柱で、縁の階段とちらつきがTAAで抑えられるか。
  動くピンクの棒で、物体速度バッファを切ると残像が増え、入れると
  減るか。モーションブラーを入れると棒の動きに沿ってぼけるか。
- 影だけ: https://banana098905.github.io/Massive-engine/lab/shadow.html
  同じ球3個の影で、地面に接した影の縁が鋭く、浮くほど広くぼけるか。
  光源を点・スポットへ切り替えても浮いた影だけが広くぼけるか。
  PCSSを切ると全部同じぼけ方に戻るか。
- 濡れた地面だけ: https://banana098905.github.io/Massive-engine/lab/ssr.html
  赤・青・黄の形が地面に映るか。SSRを切ると空の映り込みだけに戻るか。
  濡れ具合を下げると映り込みが弱まるか。画面端で映り込みが
  なめらかに消えるか（急に切れないか）。
- 水だけ: https://banana098905.github.io/Massive-engine/lab/water.html?v=20261230g
  海/湖/川/池の違い、細波・反射のぼかし・散乱スライダー（0で従来寄り）、
  岸際が柔らかく消えるか、太陽の光の道が広がって弱まるか、雨の波紋。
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
- ガラスだけ / 鏡だけ / 雨だけ / 光だけ: lab/ 配下の各ページ
  （今回は変更なし。後退していないかの確認用）。

## 変更ファイル（今回）

HDRキューブ+動的GI: src/ibl.js, src/texture.js,
src/reflection-probe.js, src/gi.js, src/shaders.js, src/renderer.js,
src/index.js, index.d.ts, lab/probe.html, lab/gi.html,
tests/unit/hdr-cube-dynamic-gi.test.js（新規）,
tests/unit/post-shader-decls.test.js（ENV_CUBE/PROBE_CUBE追加）,
docs/rendering-next/ 2文書
速度+ローカル光: src/velocity.js（新規）, src/taa.js,
src/camera-finish.js, src/volumetric.js, src/pcss.js, src/shaders.js,
src/renderer.js, src/quality.js, src/postprocessing.js, src/node.js,
src/scene-io.js, src/index.js, lab/taa.html, lab/volumetric.html,
lab/shadow.html, lab/*.html（import mapへvelocity.js追加、版は据え置き）,
tests/unit/velocity-local-light.test.js（新規）,
tests/unit/camera-finish.test.js（既定値・状態の期待値）,
tests/unit/post-shader-decls.test.js（LOCAL_PCSS追加）,
docs/rendering-next/ 2文書
R13: src/anisotropy.js（新規）, src/material.js, src/shaders.js,
src/renderer.js, src/scene-io.js, src/index.js,
lab/anisotropy.html（新規）, lab/*.html（import map版上げ+
anisotropy.js追加）, index.html,
tests/unit/anisotropy-uv-r13.test.js（新規）,
tests/unit/lab-pages.test.js（ページ一覧）,
tests/unit/post-shader-decls.test.js（ANISO/UVTRANSFORM追加）,
docs/rendering-next/ 2文書
水改善: src/water.js, src/shaders.js, src/renderer.js, src/index.js,
lab/water.html, lab/*.html（import map版上げ）,
tests/unit/water-improve-2026-12-30.test.js（新規）, docs/rendering-next/ 3文書
R12: src/quality.js, src/engine.js, src/renderer.js, src/index.js,
lab/quality.html（新規）, lab/*.html（import map版上げ）, index.html,
tests/unit/quality-r12.test.js（新規）, tests/unit/lab-pages.test.js（ページ一覧）,
tests/unit/volumetric-r8.test.js（配線期待値）, docs/rendering-next/ 4文書
（delivery.md 新規）
R11: src/material-presets.js（新規）, src/material.js, src/index.js,
lab/material.html（新規）, lab/*.html（import map版上げ+
material-presets.js追加）, index.html,
tests/unit/material-presets-r11.test.js（新規）,
tests/unit/lab-pages.test.js（ページ一覧）, docs/rendering-next/ 3文書
R10: src/atmosphere.js（新規）, src/sky-atmosphere.js, src/shaders.js,
src/renderer.js, src/index.js, lab/sky.html（新規）, lab/*.html
（import map版上げ+atmosphere.js追加）, index.html,
tests/unit/atmosphere-r10.test.js（新規）, tests/unit/lab-pages.test.js
（ページ一覧）, tests/unit/post-shader-decls.test.js（PHYSKY追加）,
docs/rendering-next/ 3文書
R9: src/gi.js（新規）, src/shaders.js, src/renderer.js,
src/postprocessing.js, src/index.js, lab/gi.html（新規）, lab/*.html
（import map版上げ+gi.js追加）, index.html,
tests/unit/gi-r9.test.js（新規）, tests/unit/lab-pages.test.js（ページ一覧）,
tests/unit/post-shader-decls.test.js（AO_INDIRECT追加）,
docs/rendering-next/ 3文書
R8: src/volumetric.js（新規）, src/postprocessing.js, src/renderer.js,
src/index.js, lab/volumetric.html（新規）, lab/*.html
（import map版上げ+volumetric.js追加）, index.html,
tests/unit/volumetric-r8.test.js（新規）, tests/unit/lab-pages.test.js（ページ一覧）,
docs/rendering-next/ 3文書
R7: src/taa.js（新規）, src/postprocessing.js, src/renderer.js,
src/engine.js, src/index.js, lab/taa.html（新規）, lab/*.html
（import map版上げ+taa.js追加）, index.html,
tests/unit/taa-r7.test.js（新規）, tests/unit/lab-pages.test.js（ページ一覧）,
docs/rendering-next/ 3文書
R6: src/pcss.js（新規）, src/shaders.js, src/renderer.js, src/node.js,
src/index.js, lab/shadow.html（新規）, lab/*.html（import map版上げ+
pcss.js追加）, index.html, tests/unit/pcss-r6.test.js（新規）,
tests/unit/lab-pages.test.js（ページ一覧）, docs/rendering-next/ 3文書
R5: src/ssr.js（新規）, src/material.js, src/postprocessing.js,
src/shaders.js, src/renderer.js, src/index.js, lab/ssr.html（新規）,
index.html, tests/unit/ssr-r5.test.js（新規）,
docs/rendering-next/（status/phase-b/reference-gap 更新）
R4: src/water.js, src/shaders.js, src/renderer.js, src/index.js,
lab/water.html, index.html, tests/unit/water-r4.test.js（新規）,
tests/unit/water-glass-mirror.test.js（版期待値）,
docs/rendering-next/（status/phase-b/reference-gap 更新）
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

## 実装済み（地形の本物化＋植物の風と生え方、2026-12-30）

- 地形浸食（`src/terrain-erosion.js` 新規、既定OFF）: 雨滴モデル水力浸食
  （勾配降下・運搬容量・削り/堆積を双線形配分、seed決定的、土砂総量は
  系外流出分を除き保存）＋安息角の熱浸食（Jacobi更新で総量厳密保存、
  斜面が安息角へ寄る）＋D8流量集計と湿り（流量log正規化+窪み+水際）。
  出口は反復数・雨滴数・強さ・堆積/削り率・容量係数・安息角・seed等
  （`normalizeErosionSettings`）。0回で従来同一。
- 材質自動塗り分け: 高さ・斜度・湿り・向き（南向きは乾き雪が残りにくい）
  で草/岩/砂/雪/土のレイヤー重みを作り頂点色でブレンド（方式明記:
  頂点色。ピクセル単位の法線・粗さレイヤー合成ではない）。色はR11
  プリセット（stone/sand/snow/soil）の baseColor 参照、`detail:'preset'`
  で `sampleMaterialPreset` のアルベドを頂点ごとに混ぜる。
  `TerrainGenerator` の `options.erosion` / `options.terrainPaint:'auto'`
  でチャンクへ接続（未指定は従来 `_shade` と完全同一をテスト）。
- 植物配置（`src/vegetation.js` 新規）: seed決定的、最小間隔（空間
  ハッシュのPoisson風棄却）、高さ（水際・森林限界）・斜度・湿り条件、
  湿りで濃さが変わる密度。高さ場入口 `scatterVegetationOnHeightfield`。
- 風揺れ: Material の `windStrength`（既定0=OFFで従来シェーダ同一）等。
  頂点シェーダ WIND フラグで幹は根元固定・高さ²で曲がり、葉
  （uv.x=葉ウェイト）は位相差の細かい揺れ、突風は低周波変調。
  インスタンス位相は colors.w、変位はインスタンス変換後なので回転に
  引きずられない。影（深度パス）も同じ変位。CPU参照式
  `windDisplacement` はGLSLと同式（根元・強さ0で厳密に0をテスト）。
- 個別枠: `lab/terrain.html`（地形だけ。浸食反復・熱浸食・強さ・seed・
  自動塗り分け切替・R11細部切替。木岩なし）、`lab/vegetation.html`
  （植物だけ。風・突風・風向き・密度・seed。地面は最小限1枚）。
  トップ index.html にリンクとカード追加。全lab import mapへ新2モジュール
  追加（版20261230k据え置き）。
- 制限（PARTIAL）: チャンク単位の浸食は境界継ぎ目対策なし（単一高さ場
  向け）。雨滴モデルは格子解像度依存で実河川の水理計算ではない。
  塗り分けは頂点色ブレンド。風は法線再計算なし、速度バッファに風の
  動きは入らない、uv.x葉ウェイト約束のため map と競合。landscape/ は
  ローカルに無く（トップからのリンクのみ）未参照・未変更。
  実描画・実GPU・スマホ実機は未確認（NOT VERIFIED）。未push
  （親が最後にまとめて検証・push）。

## 動作確認方法（地形・植物、本人用）

- 地形だけ: https://banana098905.github.io/Massive-engine/lab/terrain.html?v=20261230l
  浸食の反復を0→上げると谷が刻まれ土砂が下流へ積むか。熱浸食で急斜面が
  崩れて安息角へ寄るか。自動塗り分けを切ると従来の塗りに戻るか。
  seedで地形が変わるか。
- 植物だけ: https://banana098905.github.io/Massive-engine/lab/vegetation.html?v=20261230l
  風0で静止、上げると幹が根元固定で曲がり葉だけ細かく揺れるか。突風で
  うねりが来るか。密度とseedで生え方が変わり、湿った窪みに濃いか。

## 検証（地形・植物時点）

- `npm test` 全件: 835 pass / 1 skip / 0 fail（836件、新規12件）。
- シェーダ実コンパイル: 771件・失敗0、リンク13件・失敗0
  （Mesa llvmpipe GL4.5、頂点はフラグ単体・全ペア・代表+WIND組合せ、
  断片は単体・WINDペア・代表）。
- 起動スモーク: 浸食地形（96セル）+自動塗り+植生配置800本+
  インスタンス流し込み+風変位をNodeで5フレーム実行。
  全labページ使用API機械走査（19ページ）: 欠落0。新規lab構文確認2ページ。
- 実描画・実GPU・スマホ実機は未確認（NOT VERIFIED）。未push。

## 変更ファイル（地形・植物）

src/terrain-erosion.js（新規）, src/vegetation.js（新規）,
src/material.js（wind*フィールド）, src/shaders.js（WIND）,
src/renderer.js（WINDフラグ・uniform・深度パス）, src/world/terrain.js
（erosion/terrainPaint接続）, src/scene-io.js（wind保存）,
src/index.js, index.d.ts, lab/terrain.html（新規）,
lab/vegetation.html（新規）, lab/*.html（import mapへ新2モジュール追加、
版据え置き）, index.html,
tests/unit/terrain-vegetation-2026-12-30.test.js（新規）,
tests/unit/lab-pages.test.js（ページ一覧）,
tests/unit/post-shader-decls.test.js（WIND追加）, docs/rendering-next/ 2文書

## 実装済み（音の3Dの本物化＋物理CCDの本物化、2026-12-30）

- 音（`src/audio.js` 拡張、すべて既定OFFで従来のHRTF距離減衰と同一構成）:
  遮蔽（リスナー→音源の線分とAABB/球の交差から遮蔽量0..1、複数枚は透過率の積。
  ローパス20kHz→350Hz対数補間＋最大-18dB。外部レイキャスト用
  `setOcclusionProvider` 出口あり）、ドップラー（視線方向速度から
  f'=f(c-vL)/(c-vS)、c=343、playbackRate反映）、反響（ConvolverNode＋
  手続き生成IR。部屋寸法・吸音率からSabine RT60、指数減衰ノイズは高域ほど
  速く減衰、壁往復の初期反射タップ、ステレオ非相関、seed決定的）、
  空気吸収（ISO 9613系 α∝f^1.7 近似を距離→カットオフへ変換）。
  設定出口 `setSpatialAudio`（各ON/OFF・強さ・部屋・吸音・反響量）、
  `addOccluder` / `updateVoice`（位置・速度）/ `setListener` 速度 /
  `makeTone`（外部ファイルなしの倍音トーン）。純粋関数 `dopplerRatio` /
  `occlusionFilter` / `segmentOcclusion` / `airAbsorptionCutoff` /
  `rt60FromRoom` / `generateImpulseResponse` / `spatialAudioParams` をexport。
- 物理（`src/rigid/ccd.js` 新規＋`RigidBodyWorld` オプション
  `ccdShape:'convex'`、既定 `'core'` は従来の芯球近似と完全同一）:
  形状そのまま（球/箱/カプセル）の凸形状CCD。GJK距離（Minkowski差の単体への
  最近点、証拠点つき）＋保守的前進法で接触時刻TOIを求め、並進と回転
  （クォータニオン補間）・相手の運動を含む。平面は支持半径で厳密。
  TOI位置への変位・回転を固定し、法線方向の速度応答（反発込み）をその場で
  解く（速度を残すと次ステップでめり込むため）。細長い板（半長2m）が
  240m/sで薄い壁へ端から当たる実測: 芯球は端が壁の向こう9.85mまで出るが、
  convexは壁面7.95mで止まり接近速度0。カプセル端・反発（240→-120）・
  動く相手への運動量移動・平面高速落下も確認。積み木6段の安定と
  stateHash決定性はcoreと同等。純粋関数 `convexDistance` / `sweepConvex` /
  `sweepConvexPlane` / `supportPoint` 等をexport。
- 個別枠: `lab/audio.html`（音だけ。音源の球・壁1枚・聞く位置だけ。
  周回/壁の向こう/高速通過の切替、遮蔽・ドップラー・反響・部屋・空気吸収
  スライダー、数値表示。ユーザー操作で開始）、`lab/physics.html`
  （物理だけ。薄い壁・細長い板・球・積み木。CCDなし/芯球/形状の比較、
  撃つ速さ、すり抜け判定表示）。トップ index.html にリンクとカード追加。
  全lab import mapへ `rigid/ccd.js` 追加（版20261230k据え置き）。
- 制限（PARTIAL）: 遮蔽は回折（壁の端を回り込む音）と材質ごとの周波数特性
  なし、遮蔽物はAABB/球のみ（実メッシュはprovider出口）。反響は部屋全体で
  1つのIRで、音源/リスナー位置ごとの像音源法ではない。空間音響のノード構成は
  再生開始時に決まる（再生中のON切替では既存の声にフィルタは付かない）。
  CCD convexは高さ場相手だけ芯球へフォールバック。TOIで止めた残り時間の
  滑りは次ステップの接触ソルバー任せ（摩擦も同様）。実描画・実音・実GPU・
  スマホ実機は未確認（NOT VERIFIED）。未push（親が最後にまとめて検証・push）。

## 動作確認方法（音・物理、本人用）

- 音だけ: https://banana098905.github.io/Massive-engine/lab/audio.html?v=20261230l
  「音を鳴らす」を押して、「壁の向こう」でこもって小さくなるか、「高速で通過」で
  近づく時高く遠ざかる時低くなるか、反響と部屋の大きさで残響が伸びるか。
  各スライダー0でその効果だけ消えるか。
- 物理だけ: https://banana098905.github.io/Massive-engine/lab/physics.html?v=20261230l
  「芯球CCD（従来）」で細長い板が壁をすり抜け、「形状CCD（新）」で壁面で止まるか。
  球はどちらでも止まるか。積み木が安定して積もって眠るか。

## 検証（音・物理時点）

- `npm test` 全件: 846 pass / 1 skip / 0 fail（847件、新規11件）。
- シェーダ変更なし（実コンパイル対象なし）。
- 起動スモーク: 空間音響つき再生＋移動と convex CCD＋板の発射をNodeで
  5フレーム実行（その後60ステップで壁面停止を確認）。
  全labページ使用API機械走査（21ページ）: 欠落0。新規lab構文確認2ページ。
- 実描画・実音・実GPU・スマホ実機は未確認（NOT VERIFIED）。未push。

## 変更ファイル（音・物理）

src/audio.js（空間音響）, src/rigid/ccd.js（新規）, src/rigid/world.js
（ccdShape convex）, src/rigid/index.js, src/index.js, index.d.ts,
lab/audio.html（新規）, lab/physics.html（新規）, lab/*.html（import mapへ
rigid/ccd.js追加、版据え置き）, index.html,
tests/unit/audio-physics-2026-12-30.test.js（新規）,
tests/unit/lab-pages.test.js（ページ一覧）, FEATURE_MATRIX.md（CCD・空間音響の行）,
docs/rendering-next/ 2文書
