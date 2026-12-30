# PHASE B 技術設計 — 次世代レンダリング

作成: 2026-12-29。土台は PHASE A 3文書（実コード調査）。推測は「設計判断」と明記する。

## 1. 設計原則

1. **フォワード描画を維持する。** デファード/MRT化は全シェーダ・全パス
   （影・Surface補助・ポスト）の書き換えになり、既存API互換と検証済み
   テスト663件を壊す。WebGL2の帯域でもフォワード+選択的補助パスが妥当。
   SSR/TAA等は「深度+色の補助テクスチャ」方式でフォワードのまま足す。
2. **既定OFF・互換維持。** 新表現は明示的に有効化したときだけ効く。
   既存シーンの見た目を変えない（段階1〜5の合格条件を継承）。
3. **代替は代替と書く。** 6区分（IMPLEMENTED/PARTIAL/NOT IMPLEMENTED/
   NOT VERIFIED/EXPERIMENTAL/DEPRECATED）で状態を管理する。
4. **個別の枠で検証する。** 水だけ・金属だけ・ガラスだけの実験ページで
   本人が実画面判断してから次へ進む。全部入りデモでごまかさない。
5. **色空間の非リニア問題を先送りしないが、一度に直さない。**
   現状はsRGB変換なしの表示値系でPBR/IBL/トーンマップが動いている。
   リニア化は全素材・全ライト・空・水の色が変わるため、専用段階
   （下記 R3）で切替フラグ付きで入れる。

## 2. 段階計画（依存順）

| 段階 | 内容 | 依存 | 状態 |
|---|---|---|---|
| R1 | GGX事前フィルタIBL + split-sum BRDF LUT + 材質マップ各スロット + クリアコート + envMapIntensity + 濡れ近似 | 既存IBL/PBR | **今回実装** |
| R2 | 反射プローブ（場所ごとの環境、箱投影ブレンド） | R1 | **実装済み（2026-12-29）** |
| R3 | リニア色空間（sRGB入出力、切替フラグ、素材色の変換） | R1 | **実装済み（2026-12-29）** |
| R4 | 水の本物化: Gerstner波（頂点変位+法線解析）、シーンデプスによる水深色・岸泡、屈折のHDR化 | 深度テクスチャ配線 | **実装済み（2026-12-29）** |
| R5 | SSR（画面空間反射、深度レイマーチ）+ 濡れた地面への適用 | R3/R4の深度 | **実装済み（2026-12-29）** |
| R6 | PCSS（遮蔽距離で影半径可変）+ CSMブレンド改善 | 既存CSM | **実装済み（2026-12-29）** |
| R7 | TAA（ジッタ+履歴+速度再構成、物体速度は段階分け） | ポスト再構成 | **実装済み（2026-12-29）** |
| R8 | ボリュメトリクス本物化: レイマーチ霧・雲（品質段で切替）、水中フォグ+光芒 | R3 | **実装済み（2026-12-30）** |
| R9 | GI近似の拡張: プローブ格子（R2の発展）/ SSAO改善（直接光を暗くしない） | R2 | **実装済み（2026-12-30）** |
| R10 | 大気の物理化: Rayleigh/Mie積分（事前計算LUT）、月光、季節・天候連動の1本化 | R3 | **実装済み（2026-12-30）** |
| R11 | 材質プリセット拡充: 木/石/コンクリート/土/砂/雪/氷/プラスチック/濡れた地面（手続きテクスチャ生成） | R1マップ | **実装済み（2026-12-30）** |
| R12 | 品質・性能: 品質段で反射/影/雲/ポストを一括制御、実GPU計測、スマホ実機 | 全体 | **実装済み（2026-12-30）** |

順番の理由: 映り込み（R1/R2）が金属・ガラス・水・濡れ地面すべての
説得力を決める。色空間（R3）はそれらの色の正しさを決めるが影響範囲が
最大なので、R1で土台を固めてから切替付きで入れる。水（R4）は参考画像の
中心だが、深度配線がSSR（R5）と共通なのでまとめて設計する。

## 3. R1 設計詳細（今回実装）

### 3.1 GGX事前フィルタIBL

- 従来: SH拡散 + 箱フィルタmip近似スペキュラ + 解析envBRDF（Karis）。
  太陽のような小さい強い光が、粗い金属で正しい広がり方をしなかった。
- 新: roughnessごとにGGX重要度サンプリング（Hammersley列、決定的）で
  equirect環境を畳み込み、RGBEミップチェーンに焼く（`prefilterEnvironmentGGX`）。
  シェーダは従来どおり `textureLod(env, R, roughness*(mipCount-1))`。
- split-sum BRDF LUT（128×128、NoV×roughness）を数値積分で事前計算し、
  共有テクスチャとして配る（`computeBrdfLut` / `getSharedBrdfLutTexture`）。
  シェーダは `BRDFLUT` フラグ時のみLUT経路、無ければ従来の解析近似。
- 有効化: `new EnvironmentMap(hdr, {prefilter:true})`。
  `EnvironmentMap.analytic()` と `scene.environmentAuto` は既定ON
  （7レベル・48サンプル、再生成コスト上限のため）。
  従来挙動に戻すには `prefilter:false`。
- 制限（PARTIAL）: equirectへの事前フィルタなので極付近で密度が偏る。
  キューブマップ化はR2。CPU焼き込み（`env.prefilterMs` に記録。
  解析環境256×128で実測 約140ms/再生成、初回はLUT計算込み）。
  WebGPU側は未対応（従来経路のまま）。

### 3.2 材質マップとクリアコート

- `Material` に `roughnessMap`(G) / `metallicMap`(B) / `aoMap`(R) /
  `emissiveMap`(RGB) / `envMapIntensity`(0..4) / `clearcoat`(0..1) /
  `clearcoatRoughness`(0..1) を追加。glTF metallicRoughnessテクスチャは
  同じTextureを roughnessMap と metallicMap の両方に渡せる。
- AOは間接光（IBL拡散・IBLスペキュラ・ambient）にのみ掛かる。
  直接光は暗くしない（従来SSAOの欠点と混同しない）。
- クリアコートは第2のGGXローブ（F0=0.04）。下層は
  `(1 - clearcoat*Fc)` で減衰。直接光とIBLの両方に適用。
- `applyWetness(w)` : 濡れた表面の近似（色を暗く・粗さを下げ・
  環境反射を上げる）。物理的な水膜モデルではない（PARTIAL）。
- テクスチャユニット割当（メイン描画）:
  0=map / 1=shadow / 2=normal / 4=env / 5=アップロード専用 /
  6=sceneColor / 7=reflect / 8=localShadow / 9=roughnessMap /
  10=metallicMap / 11=aoMap / 12=emissiveMap / 13=BRDF LUT。
  WebGL2仕様の最小保証は16ユニット。状態キャッシュはunit0〜4のみ
  （9〜13は毎回bind。材質切替が多いシーンでは負荷になる。R12で検討）。

### 3.3 Texture事前計算ミップ

- `Texture` に `mipLevels`（`setMipLevels`）を追加。rendererは
  `generateMipmap` の代わりに各レベルを直接アップロードし、
  `TEXTURE_MAX_LEVEL` を設定する。汎用機能としてIBL以外にも使える。

## 3.5 R2 設計詳細（実装済み）

- `ReflectionProbe`（Node）: `scene.add(probe)` で有効。renderer が
  `shouldCapture(time)` を見て、必要なときだけプローブ位置から6方向
  （90度FOV）を描画し、読み戻して equirect へ焼き直す
  （`cubeFacesToEquirect` → GGX事前フィルタ + SH）。
- 更新方式: `once`（初回のみ）/ `manual`（`invalidate()` のみ）/
  `interval`（秒間隔）/ `everyFrame`。1フレーム最大2プローブ捕捉。
- 影響範囲は箱（`size`）+ `blendDistance` のなめらかな減衰。
  オブジェクト位置で最大2プローブを選び、フラグメントごとに重みを
  計算して全体環境とブレンド。箱投影で反射方向を補正。
- 捕捉時は PBR材質と surface（水・ガラス・鏡）を描かない
  （自己映り込み・再帰防止）。LDR読み戻しのため HDR 明点は潰れる
  （PARTIAL）。テクスチャユニット14/15使用。
- 空からの環境自動更新の品質は R1 の解析環境のまま（変更なし）。

## 3.6 R3 設計詳細（実装済み）

- 切替: `new Engine({colorSpace:'linear'})` / `engine.setColorSpace('linear'|'legacy')` /
  `setOptions({colorSpace})`。既定は `'legacy'` で従来と完全同一（見た目・経路とも）。
- 入力デコード（linear時のみ）: マテリアル色・emissive（`Material.colorSpace`、
  金属プリセットの測定F0は `'linear'` として変換しない）、ライト色（方向/点/スポット/
  環境光）、背景・霧・水/ガラス/鏡の設定色・太陽円盤、解析環境の空/地面/太陽色は
  CPU側で変換。頂点色・インスタンス色とカラーテクスチャ（map/emissiveMap、
  `Texture.colorSpace`）はシェーダでデコード。法線・roughness等のデータ
  テクスチャとHDR環境（もともとリニア）は変換しない。
- 照明・IBL・プローブ・ブルーム・トーンマッピングはリニア値のまま行い、
  ポストパスのトーンマッピング直後に sRGB エンコードする（色調整・ビネット・
  ポスタライズ等の表示側効果はエンコード後）。カスタムシェーダもエンコード後。
- linear は HDR 描画先（RGBA16F）を要求する。無い環境では LDR へ落ちて
  1.0超えが潰れるため、`stats.colorSpace='linear-ldr-fallback'` と理由を公開する。
- 制限（PARTIAL）: テクスチャ補間・ミップ生成は sRGB 値のまま（ハードウェア
  SRGB8 形式は切替と同一テクスチャ共有のため使わない）。水・ガラス・鏡
  シェーダ内の固定色定数は未変換（R4）。プローブ捕捉・平面反射・屈折の
  補助ターゲットは RGBA8 のまま（リニア値を格納するので色は合うが
  1.0超えと暗部の階調が潰れる）。WebGPU バックエンドは未対応。

## 4. GPU負荷・メモリ（設計見積り、実測ではない）

- R1: 描画時の追加は材質マップ最大4サンプル + BRDF LUT 1サンプル。
  事前フィルタはCPU焼き込みでGPU負荷なし。メモリは環境256×128 RGBE
  ミップチェーン約175KB + LUT 64KB。
- R4/R5: 深度テクスチャ常時保持（画面解像度×4B）+ SSRレイマーチ
  （品質段でステップ数制御）。Surface補助ターゲットのHDR化は
  RGBA16Fで帯域2倍。品質段（R12）で切れる形にする。
- R7 TAA: 履歴バッファ2枚（HDR）+ ジッタ。MSAAとの併用は原則しない。
- R8: レイマーチは解像度を落として合成（1/2〜1/4）し、品質段で切替。

## 5. 互換性

- 公開APIは追加のみ（`hammersley` 等6名、Material/Texture/EnvironmentMap
  の任意オプション）。既存の呼び方は不変。
- `stats.environment` の値が `analytic-auto`→`analytic-auto-ggx`、
  `ibl`→`ibl-ggx` に変わる場合がある（事前フィルタ有効時）。
  文字列で分岐している利用者は注意（現時点でエンジン内利用なし）。
- `EnvironmentMap.analytic()` の `mipCount` は既定7（従来9）。
  `lodForRoughness` の結果が変わる。
- dist/ルートコピーはsrcより古い既知問題（PHASE A backend §）があり、
  今回もsrcのみ更新。配布物の再生成はesbuild環境が要るため別作業。

## 3.7 R4 設計詳細（実装済み）

- Gerstner波4波を頂点シェーダで変位し、解析法線とヤコビアン由来の
  crest（波頭の尖り）を varying で渡す。波の組は `gerstnerWaves()` が
  決め、CPU `gerstnerSample()` / `RealisticWater.heightAt()` と同式。
  位相速度は深水波の分散関係 c=sqrt(g/k)。`gerstnerStrength=0` で
  従来の法線波のみに戻る（互換の逃げ道）。
- シーンデプス: 屈折補助ターゲットに深度テクスチャ（DEPTH_COMPONENT24）
  を保持し、逆VPで水底の世界座標を復元して垂直水深と視線方向の
  水中距離を測る。水深色・岸泡・吸収・コースティクスの減衰はこの
  実測水深で決まる。深度が取れないフレームは岸距離プロキシへ戻り、
  `stats.waterDepth='proxy'` で公開する（偽装しない）。この深度配線は
  R5 SSR と共通で使う。
- 屈折・反射の補助ターゲットは RGBA16F（HDR）。拡張が無ければ
  RGBA8 へ落ち `stats.surfaceHdr='unsupported'`。プローブ捕捉は
  readPixels の都合で LDR のまま（PARTIAL）。
- Beer-Lambert 吸収（赤0.42/緑0.13/青0.07 per m × absorption）と
  clarity で水底の見え方を決める。屈折先が前景の画素は未ずれ画素へ
  戻してハローを防ぐ。
- 海/湖/川/池プリセット（`WATER_PRESETS`、`setPreset()`）。性質の
  違いは設定値として持ち、個別上書きできる。
- 表面シェーダの固定色定数は表示色として書き、linear 時は
  `surfCol()` でリニアへ変換する（R3 の残り）。
- 制限（PARTIAL）: 屈折は画面空間のみ。コースティクスは代替模様
  （EXPERIMENTAL）。水面は1平面の反射のみ。水中カメラ・水中フォグは
  R8。heightAt は水平変位のため近似。

## 3.8 R5 設計詳細（実装済み）

- 有効化: `postProcessing.setEffect('ssr', {enabled:true, ...})`（既定OFF）。
  反射を受ける面は `Material.ssr`（0..1、既定0）で指定する。
  `applyWetness(w)` は濡れ具合に応じてマスクも上げる（乾かすと戻る）。
- Gバッファ: 本パスだけ MRT 第2出力（RGBA8）に世界法線（八面体符号化）/
  粗さ（PBR材質は roughnessMap 反映）/ SSRマスクを書く。補助パス・
  プローブ捕捉では書かない。透明物は Gバッファを上書きしない
  （colorMaski で保護）。MSAA 時は第2レンダーバッファも解決する。
- レイマーチ: 深度から世界座標を復元し、反射方向へ等間隔ステップ+
  ジッタで進み、深度差が thickness 内で二分法により交点を詰める。
  画面端フェード・距離フェード・粗さフェード・フレネル（F0=0.04）で
  信頼度を決める。SSR パスは resolutionScale（既定0.5）で描き、
  合成時に粗さでミップを引いてぼかす。合成はトーンマップ前。
- 設定API: intensity / maxDistance / thickness / steps / maxRoughness /
  edgeFade / resolutionScale（`normalizeSsrSettings` でクランプ）。
  状態は `stats.ssr`（off/on/unsupported 理由）で公開する。
- 制限（PARTIAL）: 画面外・遮蔽裏は映らない。法線はジオメトリ法線
  （法線マップなし）。合成は加算近似で IBL と二重になる分は作者調整。
  ブルームは SSR 合成前の色から抽出するため反射の明点は滲まない。
  水・ガラス・鏡は専用反射のためマスク0。WebGPU 未対応。

## 3.9 R6 設計詳細（実装済み）

- 有効化: `scene.shadowSettings.pcss` または方向光 `shadow.pcss`
  （ライト優先）で `{enabled, lightSize, maxRadius, minRadius}`。
  既定OFFで従来の固定半径PCFと完全同一。`lightSize` は光源の
  見かけの直径（角直径のタンジェント近似。実太陽は約0.0093、
  既定0.18は芸術的設定）。`scene.shadowSettings.softness` は
  半径全体の倍率として効く。状態は `stats.pcss` で公開。
- 遮蔽物探索: 影マップの生深度をポアソン円盤16タップ
  （ピクセルごとの回転付き）で読み、受け面より手前の平均深度を
  求める。半影半径 = 遮蔽物〜受け面の光方向距離 × lightSize / 2
  （ワールド単位）をテクセルへ換算し、min/maxRadius でクランプ。
  その半径で16タップの手動比較PCFを行う。式は `src/pcss.js` の
  CPU参照計算（`pcssBlockerAverage` / `pcssPenumbraRadiusTexels`）と同じ。
- 生深度の読み方: PCSS有効フレームだけ影テクスチャの
  `TEXTURE_COMPARE_MODE` を NONE にしフィルタを NEAREST に切り替えて
  `sampler2D` / `sampler2DArray` で読む。従来経路は比較モード+
  LINEAR（ハードウェアPCF）のまま。追加の描画パスやテクスチャは無い。
- CSM: カスケードごとに影フラスタム幅と深度範囲（ワールド）を
  uniform で渡し、半影半径をワールド単位で決める。カスケードが
  変わってもぼけ幅が跳ばない（従来の固定テクセル半径は
  カスケードごとに実寸が変わっていた）。ブレンド帯は従来どおり
  スプリットの85%〜100%。
- 制限（PARTIAL）: 方向光の影だけ。点光源・スポットの影は
  従来PCF。遮蔽物探索16タップの近似で小さい遮蔽物は光が
  漏れ得る。回転タップのため静止画では粒状感になり得る
  （時間方向の蓄積はR7 TAAで緩和できる見込み）。WebGPU未対応。

## 3.10 R7 設計詳細（実装済み）

- 有効化: `postProcessing.setEffect('taa', {enabled:true, historyWeight,
  jitterScale, clampGamma, maxVelocity})`（既定OFFで従来と完全同一）。
  状態は `stats.taa`、履歴リセットは `engine.resetTaaHistory()`。
- ジッタ: Halton(2,3) 16フレーム循環を投影へ入れる（本パスだけ。
  影・補助パス・プローブ捕捉は無ジッタ）。`jitterScale` で大きさ調整。
- 履歴: RGBA16F（HDR時）/RGBA8 の2枚ピンポン。解決はトーンマップ前の
  シーン色に対して行い、SSR合成・ブルーム・DOF・FXAA は解決後の色から
  計算する（SSR自体のノイズは蓄積されない。PARTIAL）。
- 再投影: 深度からワールド座標を復元し前フレームVPで投影（カメラ運動のみ。
  物体速度バッファは無い）。ゴースト対策は近傍3x3の分散クリッピング
  （平均±clampGamma*標準偏差）と、画面速度による履歴重みの低下。
  再投影先が画面外・初回・解像度変更・ジッタ量変更時は履歴を使わない。
- MSAAとは併用しない（TAA有効フレームは明示MSAAもHDR既定MSAAも止める。
  `stats.antialias` に 'taa (msaa disabled)' と出す）。FXAA併用は可能だが
  二重にぼけるため推奨しない。
- 制限（PARTIAL）: 動く物体・透明物・水面・パーティクルは深度が背景の
  ものになるため残像が出得る（クリッピングで抑える近似）。物体速度
  バッファは将来段階。WebGPU未対応。

## 3.11 R8 設計詳細（実装済み）

- 有効化: `postProcessing.setEffect('volumetric', {enabled, quality,
  steps, resolutionScale, fogDensity/fogHeight/fogBaseHeight/fogColor,
  ambientIntensity, sunIntensity/anisotropy, cloudCoverage/cloudBase/
  cloudThickness/cloudDensity/cloudColor, waterLevel/underwaterDensity/
  underwaterColor, maxDistance, shadowBias})`（既定OFFで従来と完全同一）。
  状態は `stats.volumetric`（影なし・方向光なし・水中は理由付き）。
- 積分: 深度から表面距離を求め、品質段の解像度（low 0.25 / medium・
  high 0.5 / ultra 1）でレイマーチ（16/32/48/64ステップ、明示指定優先）。
  MRT 2出力（散乱光 / 波長別透過率）へ書き、トーンマップ前に
  scene * 透過率 + 散乱光 で合成する。区間内は解析積分
  （L += T * R * (散乱/消散) * (1-exp(-消散*dt))）。
- 媒質: 高度霧 exp(-max(y-base,0)/fogHeight)、雲スラブ（縦プロファイル×
  3D値ノイズFBMのcoverageしきい値）、水中（waterLevelより下。
  吸収係数比 赤1.8/緑0.75/青0.45 で赤から消える）。
- 光の筋: 太陽は既存方向光（色×強さ・向き）から取り、
  Henyey-Greenstein位相関数（等方=1の規約、既定g=0.35・
  sunIntensity既定0.35）に影マップ遮蔽を掛ける。遮蔽は方向光の影1枚
  （CSM時は先頭カスケード、生深度を直接読む）。影が無いフレームは
  遮蔽なしで積分し stats に出す。
- 既存代替との関係: FogVolumeSystem（局所霧シェル+加算シャフト）と
  FogSystem（距離・高さ霧）は残す。同時有効化は二重になるため
  レイマーチ有効時は切るのが正しい使い方。置き換えの入口はこの効果。
- 制限（PARTIAL）: 単一散乱のみ（多重散乱は一様な環境散乱で代用）。
  遮蔽範囲外は光漏れ。点・スポットの体積光なし。低解像度で縁がにじむ。
  時間蓄積なし。ブルーム/DOF/MB/FXAAは合成前の色を見る。WebGPU未対応。
- 次の入口（R9）: GI近似。反射プローブ格子（R2の発展）で場所ごとの
  間接光を持ち、ボリュメトリクスの環境散乱（ambientIntensity 一様値）も
  プローブ由来へ置き換えられる形にする。SSAOは直接光を暗くしない形へ。

## 3.12 R9 設計詳細（実装済み）

- プローブ格子: `createProbeGrid({origin, counts, spacing, size,
  blendDistance, resolution, updateMode, intensity, priority})` が
  ReflectionProbe を格子状に並べた Group を返す。`scene.add(grid)` で
  有効。影響箱は既定で間隔の1.6倍（隣と重なる）、ブレンド距離は
  最大間隔の0.75倍。総数は上限96（捕捉コストのため、超えたら例外）。
  捕捉は R2 の仕組みで1フレーム最大2プローブずつ進む。
  `invalidateProbeGrid(grid)` で全再捕捉。
- 間接光の適用範囲を拡大: 従来プローブは PBR とガラスだけだったが、
  非PBR拡散にも SH irradiance（piで割って環境光単位へ）をブレンドし、
  赤い壁・青い壁の色移りが白い床・球へ出る。水・鏡は専用反射のため
  対象外のまま。1オブジェクト最大2プローブは R2 と同じ。
- SSAO間接光化: `postProcessing.setEffect('ao', {enabled:true,
  mode:'indirect'|'final', strength, radius})`（既定OFF、mode既定は
  indirect）。indirect は深度プリパス（不透明物だけ）で AO を先に計算し、
  主シェーダで間接光（IBL拡散・IBLスペキュラ・環境光・aoMap）だけに
  掛ける。直接光（方向/点/スポット）は暗くしない。final は従来どおり
  最終色全体に掛ける互換経路。状態は `stats.ao`（on (indirect) /
  on (final) / unsupported 理由）、捕捉済みプローブ数は `stats.giProbes`。
- 実験ページ: `lab/gi.html`（間接光だけ。白い床と球、赤/青の壁は
  色の源の最小限、箱1個は隅のAO確認。格子切替・強さ・間隔、
  AO切替（切る/間接光だけ/全体）、太陽の強さ）。スマホ対応維持。
- 制限（PARTIAL）: 間接光は捕捉時点の静的近似で、動く物・光は
  再捕捉まで追従しない。捕捉は LDR で PBR・水・ガラス・鏡を描かない。
  SSAO は画面空間の近似で透明物は対象外、深度プリパス分だけ描画が増える。
  ボリュメトリクスの環境散乱は一様値のまま（プローブ由来化は未実装）。
  WebGPU未対応。
- 次の入口（R10）: 物理大気（Rayleigh/Mie積分の事前計算LUT、月光、
  季節・天候連動の1本化）。

## 3.13 R10 設計詳細（実装済み）

- 有効化: `new AtmosphereSky(scene, {physical:{enabled:true, turbidity,
  rayleighScale, mieG, sunIntensity, moonIntensity, moonPhase, altitude,
  multiScatter, groundAlbedo, exposure}})` または
  `sky.setPhysicalAtmosphere({...})`（既定OFFで従来の近似パレットと
  完全同一）。状態は `stats.atmosphere`。
- 物理モデル（`src/atmosphere.js`、単位km）: Rayleigh散乱係数
  (5.8,13.5,33.1)e-3/km・スケールハイト8km、Mie 3.9e-3/km×turbidity・
  1.2km・Henyey-Greenstein位相（g既定0.76）、オゾン吸収
  (0.650,1.881,0.085)e-3/km（高度25km中心の三角密度）。地球半径
  6360km・大気上端6460kmの球殻で単一散乱を積分し、地平線の伏角より
  下の光線は地球の影（透過率0）になる。薄明で高層だけ照らされるのは
  この幾何から出る。
- 透過率LUT: 高度（sqrt写像）×天頂角余弦（地平線付近を密にする
  非線形写像）の64×32を事前計算（`buildTransmittanceLut`）。
  CPUの `skyRadiance` / `atmosphereLighting` と、GPUシェーダ
  （`PHYSKY` フラグ、RGBA8テクスチャ unit3、視線16ステップ積分）の
  両方が引く。turbidity/rayleighScale が変わったときだけ作り直す。
- 太陽・月: 太陽円盤は既存 `setSunDisc` のまま物理空の上に描く。
  月は `moonDirection(sunDir, phase)`（月齢で軌道をずらす近似）+
  円盤の位相の欠け（太陽方向との幾何）+ 月光散乱。
  `atmosphereLighting()` が透過率から太陽色・強さ・月光・環境光・
  霧色・星の濃さを返す（`sunLighting` キーフレーム近似と同形。
  DayNightCycle 自体は変更しない）。
- 高度: `altitude`（m）で観測高度を変えると、天頂の青の濃さと
  地平線の見え方が変わる（雲海の上・山頂の空気）。
- 天候の1本化: `WEATHER_PRESETS`（快晴/霞/曇り/どんより/雨/霧/雪）→
  `resolveWeather()` が濁り・雲・雨・霧・減光を1つの状態にまとめ、
  `applyWeatherToSystems(state, {sky, cloud, rain, fogSystem})` が
  既存システムの `setOptions` 系へ配る。各システム自体は変更しない。
  物理OFFへ戻しても破綻しないよう近似パレット側（scattering/haze）も
  同時に寄せる。
- 季節: `sunDirectionFromTimeSeason(hours, dayOfYear, latitudeDeg)` が
  赤緯と時角から太陽方向を出す（既定緯度35.7）。`SEASON_PRESETS` は
  通日と濁り・地面色の季節差。DayNightCycle の固定軌道は残す。
- 実験ページ: `lab/sky.html`（空だけ。時刻・物理ON/OFF・濁り・高度・
  月齢・季節・天候、スマホ対応維持）。全labページの import map 版を
  `20261230d` へ上げ、新モジュール `src/atmosphere.js` を追加した。
- 制限（PARTIAL）: 単一散乱のみ（多重散乱は一様な環境散乱項
  `multiScatter` の近似）。LUTはRGBA8で透過率の暗部階調が粗い。
  月面模様なし・月軌道は近似。雲自体の散乱（雲海の明暗）は
  CloudSystem / R8ボリュメトリクスの担当のままで、物理大気と
  統合していない。季節は太陽軌道と濁り/地面色のみ。WebGPU未対応。
- 次の入口（R11）: 材質プリセット（木/石/コンクリート/土/砂/雪/氷/
  プラスチックの手続きテクスチャ生成、R1の材質マップへ接続）。

## 3.14 R11 設計詳細（実装済み）

- 入口: `createMaterialPreset(name, opts)`（木/石/コンクリート/土/砂/雪/
  氷/プラスチック/濡れた地面）。`generateMaterialPresetMaps(name, opts)` で
  テクスチャ一式だけ、`sampleMaterialPreset(name,u,v,opts)` で1点の場も
  取れる。既存の Material 生成は不変で、プリセットを使わなければ従来同一。
- 生成: 周期バリューノイズFBM・周期ボロノイ・粒ハッシュ・周期サイン波の
  組み合わせで、アルベド/高さ/粗さ倍率/AO/発光の場を作る。模様はすべて
  周期関数なので継ぎ目なくタイルできる。同じ seed では同じ絵（決定的）。
  生成条件は size（32〜512、既定256）/ seed / scale（模様の細かさ、整数へ
  丸めて周期を保つ）/ contrast / normalStrength。同じ条件はキャッシュ共有
  （`clearMaterialPresetCache()` で破棄）。
- マップ接続（R1スロット）: map（アルベド、sRGB）、normalMap（高さ場の
  Sobel、OpenGL形式）、ormMap（R=AO絶対値 / G=粗さ倍率 / B=金属度倍率）を
  roughnessMap・metallicMap・aoMap の3スロットへ共有、emissiveMap
  （雪のきらめき・氷のひびだけ弱く光り、他は黒）。Material 側の
  roughness/metallic は上限値、color/emissive は倍率（glTFの factor×texture
  と同じ約束）なので、作者の個別上書きがそのまま効く。`maps:false` で
  単色＋数値だけ、`map:null` 等でスロット単位の差し替えもできる。
- 材質ごとの性質: 濡れた地面は水たまり部分だけ粗さほぼ0＋SSRマスク0.9＋
  クリアコートで、R5 SSRと組み合わさる。氷・プラスチックはクリアコート、
  雪は明るいアルベドと低い粗さ、土・石は強い凹凸とAO。
- 実験ページ: `lab/material.html`（材質だけ。球/箱/板の切替、模様の
  細かさ・粗さ上限・凹凸・太陽の高さ、マップON/OFF、SSR、リニア切替。
  スマホ対応維持）。全labページの import map 版を `20261230e` へ上げ、
  新モジュール `src/material-presets.js` を追加した。
- 制限（PARTIAL）: 2D手続き模様で写真素材ではない。異方性反射
  （木目方向に伸びるハイライト）なし。UVタイリング倍率がエンジンに
  無いため模様の細かさは生成時 scale で決める（scale は整数段）。
  濡れた地面の水たまりは粗さマップ＋SSRマスクの近似で水面ではない。
  生成コストは256pxで1材質あたり約0.1秒（Node実測、9材質で約1.0秒）。
  WebGPU未対応。
- 次の入口（R12）: 品質・性能（品質段で反射/影/雲/ポストを一括制御、
  実GPU計測、スマホ実機）。

## 3.15 R12 設計詳細（実装済み）

- 品質段は「上限」として効く。`QUALITY_PRESETS`（low/medium/high/ultra）の
  既存4項目（renderScale/shadows/shadowMapSize/lodBias）は値を変えず、
  maxPixelRatio / reflectionResolution / probeResolution /
  probeCapturesPerFrame / cloudQuality / rainQuality / fogQuality /
  postResolutionScale / ssrSteps / ssrResolutionScale / volumetricQuality /
  bloomIterations / aoEnabled / motionBlurSamples / antialiasSamples を追加。
  手動設定は書き換えず、段より重い側だけ `capPostEffectSettings` で抑える
  （段を上げ直せば手動値が戻る手動制御の出口）。AOだけ low と自動最適化の
  深い段階で無効化する。
- 配線: Engine が `getEffectiveQuality()`（自動最適化の段階まで
  `effectiveQualitySettings` で合成）を ctx.quality で renderer へ渡す。
  renderer は SSR/ボリュメトリクス/ブルーム/AO/MSAA/モーションブラーの
  設定、ポスト解像度、平面反射解像度、プローブ捕捉解像度と1フレーム回数に
  上限を適用する。雲・雨・霧はエンジン所有でないため
  `engine.applyQualityToSystems({cloud, rain, fog, fogVolume})` で配る。
- 自動最適化: 既存 AdaptiveQuality の段階（ADAPTIVE_STEPS）に
  reflection/post の倍率と cloud/volumetric の段下げを追加。判断は
  フレーム間隔とCPU時間（GPUタイマーがあればGPU時間も）。
- fps計測: `engine.getPerformanceStats()` と `summarizeFrameStats`。
  GPUタイマー拡張が無い環境は gpuMs=null で公開する（偽装しない）。
- スマホ既定との整合: `recommendedQualityForDevice({mobile:true})` は
  medium / maxPixelRatio 1.5 / 自動最適化（目標30fps・下限0.5）。
  品質段を明示したときだけ段の maxPixelRatio が効き、明示指定が優先。
  既定 high は従来どおり maxPixelRatio 2 で互換維持。
- 実験ページ: `lab/quality.html`（品質だけ。fps大表示、品質段・自動最適化・
  目標fps・負荷・効果切替、スマホ対応維持）。全labページの import map 版を
  `20261230f` へ上げた。
- 制限（PARTIAL）: 実GPUのfpsは端末依存で未計測。自動最適化は
  GPUタイマーが無い環境ではGPU負荷を完全には検知できない。
  WebGPU未対応。実描画・スマホ実機は未確認。
- 納品: R1〜R12 の実装済み/未実装/制約/API は `delivery.md` にまとめた。
