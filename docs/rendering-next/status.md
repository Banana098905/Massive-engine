# 状態・納品メモ（PHASE E 形式、段階ごとに更新）

最終更新: 2026-12-30（水の質改善。本人が「水があんまり納得してない」と評価）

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
- 制限（PARTIAL）: テクスチャ補間・ミップは sRGB 値のまま。水・ガラス・
  鏡シェーダ内の固定色定数は未変換（R4）。プローブ捕捉・平面反射・
  屈折の補助ターゲットは RGBA8（リニア格納、1.0超えと暗部階調が潰れる）。
  WebGPU バックエンドは未対応。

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

納品文書 `delivery.md` に一覧。主なもの: WebGPU移植、キューブマップIBL、
HDRプローブ捕捉、物体速度バッファ、動的GI、多重散乱、本物のCaustics、
dist再生成、実GPU・スマホ実機検証（NOT VERIFIED）。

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
  部分で光の筋が欠けるか。前方散乱を上げると太陽側だけ明るくなるか。
  雲の量を上げて頭上の層が見えるか。水中にすると赤から消えて
  青緑に寄るか。切ると霧も筋も消えて素の景色に戻るか。
- ギザギザだけ: https://banana098905.github.io/Massive-engine/lab/taa.html
  斜めの細い棒と奥の細い柱で、縁の階段とちらつきがTAAで抑えられるか。
  TAAを切ると階段が戻るか。履歴の重みを上げると滑らかになる代わり、
  棒を動かしたとき残像が増えるか。残像の抑えを小さくすると残像が減るか。
- 影だけ: https://banana098905.github.io/Massive-engine/lab/shadow.html
  同じ球3個の影で、地面に接した影の縁が鋭く、浮くほど広くぼけるか。
  PCSSを切ると全部同じぼけ方に戻るか。光源の大きさを上げると
  浮いた影だけが広くぼけるか（接した影は締まったままか）。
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
