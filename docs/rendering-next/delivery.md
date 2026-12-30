# 納品文書（PHASE E）— MASSIVE ENGINE 次世代レンダリング R1〜R13＋追加

最終更新: 2026-12-30（R1〜R13完了＋追加各種＋WebGPU移植/描画高速化）
場所: 実験場 `Banana098905/Massive-engine` のみ。Studio（`Banana098905/3D`）は
凍結のまま未変更。昇格は本人が実画面で「良し」と言ったものだけを別途行う。

## 実装済み（段階ごと。詳細は status.md / phase-b-design.md）

| 段階 | 内容 | 状態 |
|---|---|---|
| R1 | GGX事前フィルタIBL、split-sum BRDF LUT、材質マップ、クリアコート、濡れ近似 | IMPLEMENTED（equirect極の歪みはPARTIAL） |
| R2 | 反射プローブ（箱投影、最大2個ブレンド） | PARTIAL（LDR捕捉） |
| R3 | リニア色空間（切替付き、既定legacy） | PARTIAL（テクスチャ補間・WebGPU未対応。補助ターゲットはHDR化済み） |
| R4 | Gerstner波、シーンデプス水深、Beer-Lambert吸収、海/湖/川/池 | PARTIAL（屈折は画面内、Caustics代替） |
| R5 | SSR（深度レイマーチ、濡れた地面） | PARTIAL（画面外は映らない） |
| R6 | PCSS（遮蔽距離で変わる影のぼけ、CSM対応） | PARTIAL（点/スポットも対応、透視深度換算は近似） |
| R7 | TAA（ジッタ+履歴+再投影、分散クリッピング） | PARTIAL（物体速度は剛体のみ・既定OFF） |
| R8 | ボリュメトリクス（高度霧・雲スラブ・水中、影遮蔽の光の筋） | PARTIAL（単一散乱、点/スポット散乱あり） |
| R9 | プローブ格子GI、SSAO間接光化 | PARTIAL（静的近似） |
| R10 | 物理大気（Rayleigh/Mie+透過率LUT、月光、季節・天候） | PARTIAL（単一散乱） |
| R11 | 材質プリセット9種（手続き生成、R1マップ接続） | PARTIAL（写真素材でない） |
| R12 | 品質段の一括制御、自動最適化、fps計測、端末推奨 | PARTIAL（実GPU fpsは端末依存） |
| 追加 | 実験場スマホ対応（下シート・44px・軽い既定） | 実機表示はNOT VERIFIED |
| R13 | 異方性反射（ブラッシュドメタル）、UVタイリング変換（repeat/offset/rotation） | PARTIAL（IBLは近似、接線なしは微分フレーム依存） |
| 追加 | 水の質改善（方向性細波・反射ぼかし・GGX太陽反射・岸際フェード） | PARTIAL（屈折は画面内、Caustics代替） |
| 追加 | 物体速度バッファ（TAA再投影・モーションブラー接続） | PARTIAL（剛体のみ、透明/モーフ/spin対象外） |
| 追加 | 点・スポットの体積光とPCSS | PARTIAL（遮蔽は影アトラスに載った光源のみ） |
| 追加 | HDRプローブ捕捉＋キューブマップIBL | PARTIAL（既定OFF、HDR不可環境はLDRへ落ち理由を公開、混在プローブはequirect経路） |
| 追加 | 動的GI（変化検出・予算内優先再捕捉・時間ブレンド） | PARTIAL（既定OFF、追従に遅れあり） |
| 追加 | 本物のCaustics（屈折投影のヤコビアン密度、pattern/off切替） | PARTIAL（細波のみ、水底は平面近似、焦点クランプ。既定は従来pattern） |
| 追加 | 地形浸食（雨滴水力+安息角熱浸食、D8湿り、レイヤー自動塗り分け） | PARTIAL（既定OFF、頂点色ブレンド、チャンク継ぎ目対策なし） |
| 追加 | 植物の配置と風揺れ（決定的配置、幹曲がり+葉位相差+突風） | PARTIAL（windStrength既定0、法線再計算なし、速度バッファ対象外） |
| 追加 | 多重散乱（大気は二重散乱LUT、霧・雲は再散乱率。3次以上は閉包近似） | PARTIAL（2回目の位相は等方近似、ボリュメトリクス既定0=単一散乱） |
| 追加 | WebGPU移植（PBR直接光GGX・法線/材質マップ・スポット・方向光影・IBL equirect・トーンマッピング/ブルーム・フォールバック理由公開） | PARTIAL（CSM/PCSS/点スポット影/異方性/プローブ/SSR/TAA等未移植、WGSL実コンパイル未検証） |
| 追加 | 描画高速化（材質uniformキャッシュ・プログラムキー数値化・状態キャッシュ・stats公開） | IMPLEMENTED（見た目不変。同一材質1000個でGL呼び出し23049→5049、Nodeモック実測） |

## 未実装（正直な一覧）

- WebGPUバックエンドへの残り移植（CSM/PCSS・点/スポット影・異方性・反射プローブ・SSR/TAA/AO等の他ポスト・表面シェーダ）。PBR/影/IBL/トーンマッピング/ブルームは移植済み（PARTIAL）。
- Causticsの完全な光輸送（Gerstner大波・波紋の寄与、非平面の水底・壁への投影、水底反射の戻り）。
- 3次以上の厳密な多重散乱（大気・ボリュメトリクスとも幾何級数閉包の近似まで）。
- dist/配布物の再生成（srcのみ更新。labはsrc直読みで影響なし）。
- 実GPU・実ブラウザ・スマホ実機での見た目とfpsの検証（NOT VERIFIED）。
  最終確認は本人の実画面。

## 制約・既知の問題

- 色空間は既定 legacy（非リニア）のまま。linear は切替時のみ有効で、
  既定化は本人の実画面評価後に切替する（14番準備済み: 既定値は
  `DEFAULT_COLOR_SPACE` 1行に集約、linear時のプローブ捕捉HDR化、
  切替時のTAA履歴/プローブ破棄、比較ページ lab/color.html は
  legacy開始。手順・影響・戻し方・残る条件は status.md「14番」節）。
  戻し方: シーン単位は `setColorSpace('legacy')`、全体は
  `DEFAULT_COLOR_SPACE` を 'legacy' に戻す。WebGPUは色空間未対応で
  従来経路のまま（既定化前の条件）。
- 品質段は「上限」として効く。手動設定は書き換えず、段より重い側だけ
  抑える。AOだけは low と自動最適化の深い段階で無効化される。
- 自動最適化はフレーム間隔とCPU時間で判断する。GPUタイマー拡張が
  無い環境ではGPU負荷を完全には検知できない（gpuMs は null で公開）。
- 既存の代替（局所霧シェル・加算シャフト・距離霧）は残っており、
  R8レイマーチと同時有効化すると霧が二重になる。
- テクスチャユニット9〜13は状態キャッシュ対象外（毎回bind）。

## API（R12で追加・拡張したもの）

- `new Engine({ quality: 'low'|'medium'|'high'|'ultra', adaptiveQuality })`
  既定 high。品質段を明示したときだけ段の maxPixelRatio が効く
  （medium=1.5 でスマホ既定と一致、明示 maxPixelRatio が優先）。
- `engine.setQuality(nameOrObject)` / `engine.getQuality()` /
  `engine.getEffectiveQuality()`（自動最適化の段階まで合成した実効品質）。
- `engine.applyQualityToSystems({ cloud, rain, fog, fogVolume })`
  雲・雨・霧システムへ品質段を配る。
- `engine.getPerformanceStats()` fps・frameMs・p50/p95・cpu/描画/GPU時間・
  drawCalls・三角形数。`engine.getStats()` にも quality / frameP50Ms 等を追加。
- 純粋関数: `normalizeQualitySettings` / `effectiveQualitySettings` /
  `capPostEffectSettings` / `recommendedQualityForDevice` /
  `summarizeFrameStats`、定数 `QUALITY_PRESETS` / `QUALITY_NAMES` /
  `ADAPTIVE_STEPS` / `QUALITY_STATUS`。
- 品質段の項目: renderScale / shadows / shadowMapSize / lodBias（既存4項目、
  値は従来どおり）+ maxPixelRatio / reflectionResolution / probeResolution /
  probeCapturesPerFrame / cloudQuality / rainQuality / fogQuality /
  postResolutionScale / ssrSteps / ssrResolutionScale / volumetricQuality /
  bloomIterations / aoEnabled / motionBlurSamples / antialiasSamples。
  `setOptions` でも個別に指定できる。

## API（物体速度＋ローカル光で追加したもの）

- `taa.velocityBuffer` / `motionBlur.velocityBuffer`（既定OFF）。
  有効な画素では物体速度（剛体のみ）で再投影・ぼかし、無い画素は
  従来のカメラ再投影へ戻る。`stats.velocityBuffer` /
  `stats.taa` / `stats.motionBlur` に状態が出る。
- 純粋関数: `encodeVelocity` / `decodeVelocity` / `velocityFromClip` /
  `reprojectUv` / `velocityPx` / `clipPosition`、定数
  `VELOCITY_STATUS` / `VELOCITY_ENCODE_MAX`。
- ボリュメトリクス: `localLightIntensity`（0で従来）/
  `localLightRadiusScale` / `maxLocalLights`（0=品質段上限
  `volumetricLocalLights` low2/medium4/high8/ultra12）。
  純粋関数 `localLightAttenuation` / `spotConeFactor` /
  `localLightScatter`。
- PCSS: `light.shadow.pcss` は点・スポットでも有効
  （`scene.shadowSettings.pcss` 共通、ライト優先）。
  純粋関数 `pcssPerspectiveDepthToDistance` /
  `localShadowFrustumWidth` / `pcssLocalPenumbraRadiusTexels`。

## API（HDRキューブ＋動的GIで追加したもの）

- `new ReflectionProbe({ captureHdr, cubeMap, cubeFormat })` 既定は
  すべてOFF/auto で従来のLDR+equirect捕捉と同一。`captureHdr:true` で
  RGBA16F捕捉（不可環境はLDRへ落ち `captureFallbackReason` /
  `stats.probeCaptureFallbackReason` に理由、`stats.probeCaptureMode`
  に実態）。`cubeMap:true` でキューブ直接サンプル（GGXミップ+
  BRDF LUT接続、格納は auto=HDR時rgba16f/それ以外rgbe8）。
- `new EnvironmentMap(hdr, { cubeMap, cubeResolution, cubeFormat })` /
  `EnvironmentMap.analytic({ cubeMap })` / `environmentAuto:{cubeMap:true}`
  も既定OFF。純粋関数 `directionToCubeFaceUV` /
  `cubeFaceUVToDirection` / `cubeLodForRoughness` / `halfToFloat` /
  `floatToHalf` / `cameraFacesToCubeFaces` / `equirectToCubeFaces` /
  `sampleCubeFaces` / `prefilterCubeEnvironmentGGX` /
  `blendEnvironmentData`、定数 `CUBE_FACE_NAMES` / `CUBE_ENV_FORMATS` /
  `REFLECTION_PROBE_CUBE_FORMATS`。
- 動的GI: `scene.gi = { dynamic:true, budget, sensitivity, blend,
  minInterval, threshold, maxAge }`（既定OFF。OFFでは検出も走らず
  従来の静的と同一）。`createProbeGrid({dynamic, captureHdr, cubeMap})`
  でも可。`stats.dynamicGi` / `giRecaptures` / `giRecaptureReasons` /
  `giLastRecaptureReason` / `giPendingProbes`。純粋関数
  `normalizeDynamicGiSettings` / `dynamicGiChangeMagnitude` /
  `dynamicGiScoreForChange` / `selectDynamicGiRecaptures`、定数
  `DEFAULT_DYNAMIC_GI_SETTINGS`。

## API（R13で追加したもの）

- `new Material({ anisotropy, anisotropyRotation, mapRepeat,
  mapOffset, mapRotation, ... })` 既定は anisotropy=0・恒等UVで
  従来と完全同一。異方性はPBR直接光のみ（クリアコートは等方、
  IBL/プローブは bent reflection＋実効粗さの近似でPARTIAL）。
  筋は接線方向、ハイライトは筋に直交する方向へ伸びる。
  UV変換は `uv' = mapOffset + R(mapRotation) * (mapRepeat * uv)`
  で全マップ共通（SSR Gバッファの粗さ含む）。
- 純粋関数: `normalizeAnisotropySettings` / `anisotropicAlphas` /
  `transformUv` / `isIdentityUvTransform`、定数
  `ANISOTROPY_STATUS` / `DEFAULT_ANISOTROPY_SETTINGS`。

## API（本物のCaustics＋多重散乱で追加したもの）

- 水設定: `causticsMode: 'off'|'pattern'|'physical'`（既定 pattern）、
  `causticsResolution`（64〜1024、品質段上限あり）。純粋関数
  `refractDirection` / `causticsSlopeHessian` / `causticsProjectPoint` /
  `causticsJacobian` / `causticsDensityAt` / `buildCausticsDensityBuffer` /
  `causticsWaveCountForResolution`、`CAUSTICS_MODES` 等。
- 物理大気設定: `multiScatter`（0..2、既定1）、`multiScatterOrder`
  （1/2/3）。純粋関数 `buildMultiScatterLut` / `sampleMultiScatterLut` /
  `multiScatterClosureFactor`。`skyRadiance` / `atmosphereLighting` は
  末尾に msLut 引数追加（省略時は内部キャッシュ）。
- ボリュメトリクス設定: `multiScatter`（既定0=従来同一）、
  `multiScatterOrder`。純粋関数 `volumetricMultiScatterFactor` /
  `volumetricMultiScatterSource`。
- 品質段: `causticsResolution` 上限（low128〜ultra1024）。

## 動作確認方法（本人用、個別の枠）

- 反射プローブだけ: https://banana098905.github.io/Massive-engine/lab/probe.html?v=20261230l
  HDR捕捉ON/OFFで明るい点の映り込みが潰れる/鋭く光るか、
  キューブ切替で歪みが変わるか。
- 間接光だけ: https://banana098905.github.io/Massive-engine/lab/gi.html?v=20261230l
  動くマゼンタの箱と光に色移りが追従するか、動的GIを切ると
  止まるか。
- 動く物だけ: https://banana098905.github.io/Massive-engine/lab/taa.html
  ピンクの棒が動く状態で、物体速度バッファのON/OFFで残像の差、
  モーションブラーで棒に沿うぼけを見る。
- 霧と点/スポットだけ: https://banana098905.github.io/Massive-engine/lab/volumetric.html
  「点・スポットの体積光」を入れて、箱の間の暖色とスポットの筋が
  霧に散り影で欠けるか。
- 点/スポットの影だけ: https://banana098905.github.io/Massive-engine/lab/shadow.html
  光源を点・スポットへ切り替え、浮いた球の影だけが広くぼけるか。
- ブラッシュドメタルだけ: https://banana098905.github.io/Massive-engine/lab/anisotropy.html?v=20261230l
  光の筋が筋に直交して伸びるか、筋の向きを回すと光も回るか、
  異方性0で従来に戻るか、UV繰り返しで模様が細かくなるか。
- 品質だけ: https://banana098905.github.io/Massive-engine/lab/quality.html?v=20261230f
  品質段を low→ultra と切り替えて fps と解像度・影・SSR上限が変わるか。
  負荷（球の数）を上げて自動最適化を入れると、段階が下がって fps が
  目標へ寄るか。スマホでは最初から medium か。
- 水だけ: https://banana098905.github.io/Massive-engine/lab/water.html?v=20261230l
  コースティクス「本物」と「従来の模様」を切り替えて、水底の網目が
  水深・波で変わるか、明るい筋と暗い筋の両方が出るか。
- 空だけ: https://banana098905.github.io/Massive-engine/lab/sky.html?v=20261230l
  時刻を夕方へ寄せ、多重散乱スライダーを0と1で比べて反太陽側と
  天頂の明るさが変わるか。
- 霧と光だけ: https://banana098905.github.io/Massive-engine/lab/volumetric.html?v=20261230l
  多重散乱スライダーを0と上げた状態で、箱の影の光の筋の欠けが
  柔らかく埋まるか。
- 他の枠は status.md の「動作確認方法」一覧（金属・水・ガラス・鏡・
  濡れた地面・影・ギザギザ・霧と光・間接光・空・材質・色・プローブ）。

## 検証（HDRキューブ＋動的GI時点）

- `npm test` 全件: 811 pass / 1 skip / 0 fail（812件、新規12件）。
- 起動スモーク: HDRキューブプローブ格子+動的GI+動く物をNodeで
  構築し5フレーム実行（動的再捕捉4回）。全labページ使用API
  機械走査（17ページ）: 欠落0。
- シェーダ実コンパイル: 1264件・失敗0（Mesa llvmpipe GL4.5、
  ENV_CUBE/PROBE_CUBEを含むフラグ単体・全ペア・代表。リンク6件）。
- 実描画・実GPU・スマホ実機は未確認（NOT VERIFIED）。未push
  （親が最後にまとめて検証・push。版20261230k据え置き）。

## 検証（本物のCaustics＋多重散乱時点）

- `npm test` 全件: 823 pass / 1 skip / 0 fail（824件、新規12件）。
- 起動スモーク: physicalコースティクス密度場+二重散乱LUTの空+
  多重散乱ボリュメトリクスをNodeで5フレーム実行。全labページ
  使用API機械走査（17ページ）: 欠落0。labモジュール構文確認3ページ。
- シェーダ実コンパイル: 1276件・失敗0、リンク638件・失敗0
  （Mesa llvmpipe GL4.5、フラグ単体・全ペア・代表+
  ボリュメトリクスフルスクリーン）。
- 実描画・実GPU・スマホ実機は未確認（NOT VERIFIED）。未push
  （親が最後にまとめて検証・push。版20261230k据え置き）。

## API（地形の本物化＋植物の風と生え方で追加したもの）

- 地形: `erodeHeightfield` / `hydraulicErosionStep`（雨滴水力浸食）/
  `thermalErosionStep` / `talusHeightForAngle` / `maxSlopeTan`（安息角）/
  `computeFlowAccumulation`（D8）/ `computeMoisture` /
  `terrainLayerWeights` / `terrainLayerColor` / `paintHeightfield`
  （高さ・斜度・湿り・向きの頂点色レイヤーブレンド、R11プリセット色・
  詳細サンプル接続）/ `heightfieldNormals` /
  `sampleHeightfieldBilinear` / `normalizeErosionSettings`、定数
  `TERRAIN_EROSION_STATUS` 等。`TerrainGenerator` は
  `options.erosion` / `options.terrainPaint`（既定OFF・従来同一）。
- 植物: `scatterVegetation` / `scatterVegetationOnHeightfield`
  （決定的配置、最小間隔・森林限界・水際・斜度・湿り）/
  `makeVegetationGeometry`（uv.x=葉ウェイト）/
  `applyVegetationInstances` / `windDisplacement`（CPU参照式）/
  `normalizeWindSettings` / `vegetationMaterialOptions` /
  `applyWindToMaterial`、定数 `VEGETATION_STATUS` 等。Material は
  `windStrength`（既定0）/ `windDirection` / `windGust` /
  `windFrequency` / `windHeight` / `windLeafFlutter` を持ち、
  >0 で頂点シェーダ WIND（幹の曲がり+葉の位相差+突風、影も変位）。

## 動作確認方法（地形・植物）

- 地形だけ: https://banana098905.github.io/Massive-engine/lab/terrain.html?v=20261230l
  浸食反復0と上げた状態、熱浸食、自動塗り分けの入切、seed変更を見る。
- 植物だけ: https://banana098905.github.io/Massive-engine/lab/vegetation.html?v=20261230l
  風0で静止、風・突風・風向き、密度・seedで生え方を見る。

## 検証（地形・植物時点）

- `npm test` 全件: 835 pass / 1 skip / 0 fail（836件、新規12件）。
- シェーダ実コンパイル: 771件・失敗0、リンク13件・失敗0
  （Mesa llvmpipe GL4.5）。
- 起動スモーク5フレーム（浸食地形+植生800本+風）、全lab API走査
  （19ページ）欠落0、新規lab構文確認2ページ。
- 制限: 頂点色ブレンド（ピクセル単位材質合成でない）、チャンク境界
  継ぎ目対策なし、風の法線再計算なし・速度バッファ対象外。
  実描画・実GPU・スマホ実機は未確認（NOT VERIFIED）。未push
  （親が最後にまとめて検証・push。版20261230k据え置き）。

## API（音の3Dの本物化＋物理CCDの本物化で追加したもの）

- 音: `AudioSystem.setSpatialAudio` / `addOccluder` / `clearOccluders` /
  `setOcclusionProvider` / `updateVoice` / `makeTone`（既定すべてOFF、
  OFF時は従来構成と同一）。純粋関数 `dopplerRatio` / `occlusionFilter` /
  `segmentOcclusion` / `airAbsorptionDb` / `airAbsorptionCutoff` /
  `rt60FromRoom` / `generateImpulseResponse` / `spatialAudioParams` /
  `normalizeSpatialAudioSettings` / `toneSamples`、定数 `SPEED_OF_SOUND` /
  `SPATIAL_AUDIO_STATUS` / `DEFAULT_SPATIAL_AUDIO_SETTINGS`。
- 物理: `RigidBodyWorld` オプション `ccdShape:'core'|'convex'`（既定core=
  従来同一）。純粋関数 `sphereShape` / `boxShape` / `capsuleShape` /
  `supportPoint` / `supportRadius` / `convexDistance`（GJK距離）/
  `sweepConvex` / `sweepConvexPlane`（保守的前進法TOI）、定数 `CCD_STATUS`。

## 動作確認方法（音・物理）

- 音だけ: https://banana098905.github.io/Massive-engine/lab/audio.html?v=20261230l
  壁の向こうの遮蔽、高速通過のドップラー、反響と部屋の大きさを見る。
- 物理だけ: https://banana098905.github.io/Massive-engine/lab/physics.html?v=20261230l
  芯球CCDと形状CCDで細長い板のすり抜けを比べ、積み木の安定を見る。

## 検証（音・物理時点）

- `npm test` 全件: 846 pass / 1 skip / 0 fail（847件、新規11件）。
- シェーダ変更なし。起動スモーク5フレーム（空間音響再生＋convex CCD発射）、
  全lab API走査（21ページ）欠落0、新規lab構文確認2ページ。
- 制限: 遮蔽は回折なし・AABB/球のみ、反響は位置依存の像音源法ではない、
  CCD convexは高さ場相手だけ芯球へ戻る、TOI残り時間の滑りは次ステップ任せ。
  実描画・実音・実GPU・スマホ実機は未確認（NOT VERIFIED）。未push
  （親が最後にまとめて検証・push。版20261230k据え置き）。
