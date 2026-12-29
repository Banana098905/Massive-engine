# PHASE A 現状分析: Renderer / Shader / Lighting / Shadow / Post / Framebuffer / Pipeline

> 対象: 実験場先行版 `~/workspace/proactivity/engine-improve-2026-12-28`（git なし）。
> `Banana098905/3D` は対象外・未接触。コードは変更していない（本書の新規作成のみ）。
> 読んだ実コード: `src/renderer.js`（WebGL2Renderer）、`src/shaders.js`、`src/postprocessing.js`、
> `src/camera-finish.js`、`src/advanced-rendering.js`、`src/sun.js`、`src/environment.js`、
> `FEATURE_MATRIX.md` §3・付録D/E。補助として `src/ibl.js`・`src/material.js`・`src/fog-volume.js` の
> 関連部と `docs/PBR_AND_IBL.md`・`docs/LIGHT_FOUNDATION.md`・`docs/CAMERA_FINISH.md` を確認した。
> 分類は FEATURE_MATRIX の6区分（IMPLEMENTED / PARTIAL / NOT IMPLEMENTED / NOT VERIFIED /
> EXPERIMENTAL / DEPRECATED）。推測は書かない。確認できなかったものは「未確認」と明記する。

## 0. 結論（先に要点）

- 本体は **WebGL2 フォワード・単一パス**（`renderer.js: render()`）。デファード / MRT / G-buffer は無い
  （FEATURE_MATRIX §3「デファード / MRT: NOT IMPLEMENTED」）。深度テクスチャはポスト用に1枚だけ持つ。
- PBR（GGX/Smith/Schlick）、CSM（最大4）、点/スポット影、IBL 近似、HDR RGBA16F、Bloom、
  トーンマップ、画面空間 AO、FXAA/MSAA/DOF/モーションブラー近似までは実コードがある。
- **TAA / SSR / PCSS / 本格 GI / レイマーチ式ボリュメトリクス / 物体速度バッファは無い**
  （`src/` 全体 grep で該当実装なし。SSR は `src/mirror.js` の status 文字列でも NOT IMPLEMENTED）。
- 色空間はリニアではない（`docs/LIGHT_FOUNDATION.md` 明記）。sRGB テクスチャ形式・ガンマ変換は
  対象コード内に無い（grep で `SRGB` なし）。トーンマップは非リニア値への圧縮として効いている。
- 実 GPU での描画・性能数値は本担当範囲では **NOT VERIFIED**。既知の検証は Chromium + SwiftShader
  （ソフトウェア描画）と Node 単体テストのみ（FEATURE_MATRIX / 各 docs の記載）。

## 1. Render Pipeline（1フレームの順序）

`src/renderer.js: render(scene, camera, ctx)` が全てを直列に実行する。パスは条件付きで増える。

1. ライト整理: Ambient 合算 / Directional（影キャスターを先頭へ）/ Point / Spot を上限で切り捨て、
   超過は `stats.lightWarnings` + `console.warn`（1回だけ）。
2. 環境決定 `_updateAutoEnvironment()`: `scene.environment`（IBL）> `scene.environmentAuto`
   （解析環境を焼いて IBL 経路へ）> シェーダ内解析近似。`stats.environment` に
   `'ibl' | 'analytic-auto' | 'analytic-shader'` を公開。
3. ローカル影 `_renderLocalShadows()`: 点光源（6面）+ スポット（1面）を 4×4 アトラスへ深度描画。
4. 方向光影: CSM なら `_renderCascades()`（テクスチャ配列の各層）、そうでなければ単一シャドウマップ。
   CSM 確保失敗時は単一へフォールバック（`_csmFailed`）。
5. 本パス描画先の決定: ポスト有効 or HDR 要求時のみ FBO（`_ensurePostTarget`）、
   HDR 時は既定で MSAA4 レンダーバッファ、AA 設定 msaa/both 時は指定サンプル数（`_ensureMsaa`）。
   どちらも無ければデフォルトフレームバッファへ直接描画。
6. Surface 補助パス（水/ガラス/鏡があるフレームだけ）: 屈折用シーンカラー1回 +
   鏡平面反射1回 + 水平面反射1回（各最大1メッシュ。`find` で最初の1つだけ）。
   補助パスでは surface メッシュを除外し、影は無効（`base.shadowOn=false`）。
7. 本描画 `drawLists(false)`: 不透明（renderOrder→material.id→geometry.id ソート）→
   透明（境界中心距離で遠い順 `sortTransparent`）。フラスタムカリングはメッシュ単位 AABB、
   インスタンスはチャンク単位 + LOD 選択（`_drawInstanced`）。
8. MSAA 解決: `blitFramebuffer` で色+深度をポストターゲットへ。
9. ポスト `_postPass()`: AO 生成 → Bloom 生成 → 合成シェーダ1回で画面へ。
10. 前フレーム VP 保存（モーションブラー用）、GPU タイマ終了、stats 更新。

制約として重要な点:

- 影パス・補助パス・本パスで同じシーンを最大で
  「ローカル影14面 + CSM4層 + 補助3回 + 本1回」描き直す構造。カリングはパスごとに
  球/AABB の粗い判定のみ（影キャスターは透明・alphaTest>0・lines を除外）。
- `visibilityFilter` フック（オクルージョン等の外部接続口）はあるが、レンダラ自身は
  HZB/オクルージョン描画を行わない。それらは `advanced-rendering.js` 経由の別マネージャ側
  （本担当では未読・未確認）。

## 2. Shader System

- GLSL ES 3.00 を文字列生成。`shaders.js: vertexSource(f) / fragmentSource(f)`。
  フラグ19種: `INSTANCED MAP VCOLOR UNLIT ALPHATEST SHADOW_RECV CSM MORPH FADE FOG PBR
  NORMALMAP TANGENT IBL SURFACE SPOT LSHADOW SUNDISC DEPTH_ONLY`。
  `_flagsFor()` がメッシュ/マテリアル/フレーム状態から組み立て、`_program()` が
  フラグ集合キーで遅延コンパイル+キャッシュ（`stats.programs`）。コンパイル/リンク失敗は
  `MassiveEngineError('E_SHADER')` を投げる（黙って代替しない）。
- 頂点属性は固定ロケーション: 0 position / 1 normal / 2 uv / 3 color / 4-7 インスタンス行列 /
  8 インスタンス色 / 9 morph / 10 tangent。不足属性は定数既定値（法線 (0,1,0) 等）で補う。
- UBO は使わない。フレーム定数は `_setFrame()` がプログラム×パスで1回
  （`p.pass === this._pass` で重複回避）、マテリアル定数は `_setMaterial()` がドローごとに
  個別 uniform 設定。uniform ロケーションは `p.locs` にキャッシュ。
  ただし `_postPass()` の合成シェーダだけは毎フレーム `getUniformLocation` を引き直す
  （キャッシュなし。負荷の実測は未確認）。
- カスタムポストシェーダ（`postprocessing.js: registerShader`）は合成シェーダ本文へ
  文字列インライン展開され、`pipe.revision` 変化時に再コンパイル。uniform は float/vec2-4 のみ。
- シェーダのバリアント爆発対策（プリコンパイル、非同期コンパイル）は無い。初出フラグ組合せで
  その場コンパイルする（ヒッチの有無は未確認）。

## 3. Lighting

上限は `shaders.js` 定数: **方向光2 / 点光源8 / スポット4**（`MAX_DIR/MAX_POINT/MAX_SPOT`）。
超過分はカメラに近い順に残して切り捨て+警告。クラスタード/タイルドフォワードは無い
（全フラグメントが全ライトをループ。ループは `u_num*` で早期 break）。

- 減衰は物理的な逆二乗ではなく `w = clamp(1 - dist²/range²); att = w²`（点/スポット共通）。
  スポットは `smoothstep(cosOuter, cosInner, dot)` の penumbra。
- 非 PBR は Blinn-Phong 風（拡散 + `pow(max(dot(N,H),0), shininess) * specular`）。
  既定マテリアルはこちら（`material.js: pbr=false` 既定）。
- Ambient は全 AmbientLight の合算を `u_ambient` として一律加算。半球ライトは無い（未確認ではなく
  対象コードに該当なし）。
- エリアライト: NOT IMPLEMENTED（FEATURE_MATRIX §3。ただし同表に古い
  「スポットライト / エリアライト NOT IMPLEMENTED」行が残っており、SpotLight 実装行と矛盾する。
  実コードでは SpotLight は実装済み。マトリクス側の stale 行として扱うべき）。
- 太陽: `sun.js: sunLighting()` は高度キーフレーム7点の線形補間（手調整値。大気散乱計算ではない）。
  高度 -2° 未満は月明かり（反対方位・高度35°・青）に切替。`environment.js: DayNightCycle` が
  時刻駆動 / `setSunAngles` 手動駆動で sun・moon・ambient・sky・背景色を更新する。
- 空: `environment.js: SkySystem` は頂点カラーのグラデーション球（unlit、depthTest/Write off、
  renderOrder -10000）+ 星メッシュ + 太陽円盤（`SUNDISC` フラグで円盤+ハロー2項を加算）。
  物理ベースの大気（Preetham/Hillaire 等）は無い。
- 霧: `FogSystem`（距離+高さ）→ シェーダで `min(linearFog, expHeightFog)` を最終色へ混合。
  ボリュメトリックフォグのレイマーチは無く、`src/fog-volume.js` は入れ子シェル+加算シャフトの
  代替表現であることが冒頭コメントに明記されている（PARTIAL 相当。本物の遮蔽筋は再現しない）。

## 4. PBR / GGX / IBL / GI

- PBR: IMPLEMENTED（FEATURE_MATRIX §3、SwiftShader 実描画比較あり）。
  `shaders.js: D_GGX / V_SmithGGXCorrelated / F_Schlick / pbrLight` の Cook-Torrance +
  Lambert 拡散 `diffCol/PI * (1-F)`。`a = max(0.04, roughness²)`、`F0 = mix(0.04, base, metallic)`。
- マテリアル入力は **metallic / roughness のスカラーのみ**。roughnessMap / metalnessMap /
  emissiveMap / aoMap のスロットは `material.js` に無い（glTF の metallicRoughness テクスチャも
  接続されない。FEATURE_MATRIX §4 PARTIAL）。法線マップのみテクスチャ対応
  （TANGENT 属性 or 画面微分 cotangent frame、`perturbNormal()`）。
  クリアコート / 異方性 / SSS / シーン（sheen）/ transmission は無い（grep 該当なし）。
- IBL: PARTIAL。`ibl.js: EnvironmentMap` が equirect HDR から
  (a) SH 9係数 irradiance（拡散）、(b) RGBE（RGBA8）テクスチャの mip チェーン（スペキュラ）を生成。
  シェーダは `textureLod(envMap, envUV(R), roughness*(mipCount-1))` + 解析 env BRDF（Karis 近似）。
  **GGX 事前フィルタ済みキューブマップではなく mip 近似、BRDF LUT なし**（`ibl.js` 冒頭に明記）。
  環境はシーンに1つ。ライトプローブ / 複数環境ブレンドは無い。
- IBL 無し PBR のフォールバックはシェーダ内解析環境（空グラデーション+太陽方向の pow 項）。
  さらに `environmentAuto` は空・地面・太陽から解析環境データを焼いて IBL 経路に乗せる
  （`ibl.js: EnvironmentMap.analytic / deriveAnalyticEnvironment`、量子化キーで再生成抑制）。
  なお IBL 有効時も `base * u_ambient * (1-metallic)` が別途加算される（二重加算の是非は未確認）。
- GI: NOT IMPLEMENTED（本格 GI・プローブ・ボクセル GI 等なし。FEATURE_MATRIX §3 PARTIAL 行の
  内訳でも「ライトプローブ・本格 GI は未実装」）。

## 5. Shadow（CSM / PCF / PCSS）

- 方向光影は **先頭のキャスター1灯のみ**（2灯目の方向光は影なし）。
  CSM: IMPLEMENTED（1〜4層、FEATURE_MATRIX §3。実 GPU は NOT VERIFIED と同表に明記）。
  `_renderCascades()`: 分割は二次式 `D*((i+1)/nC)²`（`shadow.cascadeSplits` で上書き可）、
  各カスケードはカメラ前方中心+半径の球近似で直交投影、テクセルスナップ、境界15%ブレンド、
  遠端12%フェード、polygonOffset(2,4)、バイアスはカスケードスケールで上限付き。
  深度は `DEPTH_COMPONENT24` の `TEXTURE_2D_ARRAY` + `sampler2DArrayShadow`（ハードウェア比較）。
- PCF: `shaders.js: pcf()`。softness（`scene.shadowSettings.softness` 0..4 テクセル）で切替:
  `<0.05` は1タップ、`=1` は 3×3=9タップ、それ以外は 7×7=49タップ重み付き。
  ローカル影は 5×5=25タップ固定（タイル境界へクランプ）。
- PCSS: NOT IMPLEMENTED。ブロッカー探索は無く、柔らかさは距離に依らない固定半径
  （FEATURE_MATRIX §3「影の柔らかさ・濃さ: PARTIAL。距離で柔らかさが変わる表現は無し」）。
- 点光源影: 最大2灯×6面（93°、継ぎ目対策）、スポット影: 最大2灯×1面。4×4 アトラス
  （タイル 256..1024、`shadowMapSize>>2` をクランプ）。超過分は影なしで点灯+警告。
- 影を受けるのは `receiveShadow && !unlit` のメッシュのみ。影を落とす側は透明・alphaTest・
  lines を除外（alphaTest の切り抜き影は無い）。深度のみシェーダは色を書かない
  （`DEPTH_ONLY`、colorMask off）。

## 6. Post Processing（個別判定）

設定は `postprocessing.js: PostProcessPipeline`（効果 Map + カスタムシェーダ）。
全効果既定 OFF。`resolutionScale` 0.25..1 でポスト解像度を下げられる。
合成は `_postPass()` の単一フルスクリーンシェーダ。適用順序（実コード）:

`DOF → MotionBlur → FXAA → AO乗算 → Bloom加算 → ToneMap → ColorGrade → Vignette →
Posterize → Dithering → Outline → カスタムシェーダ → clamp(0,1)`

注意: DOF / MotionBlur / FXAA はいずれも `uSource`（元画像）からサンプルして `c.rgb` を
上書きする。併用時は後の段が前の段の結果をほぼ捨てる（FXAA だけは `mix(c.rgb, fxaa, strength)`）。
段同士の合成は設計されていない。

| 機能 | 判定 | 根拠（ファイル・関数） | 制限 |
|---|---|---|---|
| Bloom | IMPLEMENTED | `renderer.js: _renderBloom`（明部抽出+分離ガウス5タップ、半解像度、iterations 1..6）/ `postprocessing.js` softKnee・radius | 単一スケールのぼかし（多段ミップピラミッドではない）。閾値は max(R,G,B) |
| ToneMapping | IMPLEMENTED | `postprocessing.js: toneMapRGB` + `_postPass` 内 `toneMap()`。ACES(Narkowicz近似, ×0.6)/Reinhard/Filmic近似、exposure 0..16 | 非リニア色への圧縮。ACES は中間調が暗めで露出1.1〜1.6目安（docs記載） |
| SSAO（画面空間AO） | PARTIAL | `renderer.js: _renderAO`（深度から法線復元、16サンプル、半解像度+深度考慮4×4ぼかし、60〜140mでフェード） | 最終色へ乗算するため直接光も暗くなる。透視カメラのみ。半透明の後ろ・画面外は無視 |
| SSR | NOT IMPLEMENTED | 該当コードなし。代替は平面反射（鏡/水、各1面、`render()` 補助パス+斜め近平面クリッピング） | 平面でない面の反射は解析環境のみ |
| TAA | NOT IMPLEMENTED | ジッタ・履歴蓄積・再投影合成なし（前フレームVPはモーションブラー専用） | — |
| MSAA | PARTIAL | `renderer.js: _ensureMsaa`（マルチサンプルRB 2..8、`MAX_SAMPLES` で頭打ち、blit解決） | `opts.antialias=false` で無効。HDR時は既定4が常時付く。実GPU未確認 |
| FXAA | PARTIAL | `_postPass` 内輝度エッジ方向ぼかし（近傍4+方向最大4タップ） | FXAA 3.11 ではない近似。トーンマップ前HDR輝度で判定（camera-finish.js 明記） |
| DOF | PARTIAL | `_postPass` + `camera-finish.js: circleOfConfusionPx`（16サンプル深度考慮ギャザー） | 前景のにじみ不完全、ボケ形状なし、透視カメラのみ |
| MotionBlur | PARTIAL | `_postPass: motionVelocity` + `camera-finish.js: motionBlurVelocity`（前VP再投影、4..24サンプル、最大64px） | カメラ運動のみ。物体速度バッファ NOT IMPLEMENTED。初回フレーム無効 |
| Vignette / ColorGrade | IMPLEMENTED | `camera-finish.js: vignetteFactor / colorGradeRGB`（プリセット5種、トーンマップ後） | 実描画の見た目は NOT VERIFIED（数値テストのみ） |
| Posterize/Dither/Outline/Pixelation | IMPLEMENTED | `_postPass` 内分岐 / `postprocessing.js` 既定値 | Outline は輝度差分のみ（深度・法線エッジではない） |
| Volumetric（光条・霧） | PARTIAL（代替） | `src/fog-volume.js` シェル+シャフト、`environment.js: FogSystem` 解析霧 | レイマーチなし。遮蔽による筋の欠けは再現しない |
| GI | NOT IMPLEMENTED | §4参照 | IBL近似のみ |

`camera-finish.js: CAMERA_FINISH_STATUS` 自体が FXAA/MSAA/DOF/MotionBlur=PARTIAL、
実GPU描画=NOT VERIFIED と明示している（自己申告と実コードは一致）。

## 7. Framebuffer / HDR 経路

| ターゲット | 形式 | 解像度 | 生成関数 |
|---|---|---|---|
| ポスト（色+深度テクスチャ） | RGBA16F or RGBA8 + DEPTH_COMPONENT24 | canvas × resolutionScale | `_ensurePostTarget` |
| MSAA | RGBA16F/RGBA8 RB + DEPTH24 RB（2..8サンプル） | 同上 | `_ensureMsaa` |
| Bloom A/B | HDR時は RGBA16F、他は RGBA8 | 半分 | `_ensureFxTarget('_bloomA/B')` |
| AO A/B | RGBA8 | 半分 | `_ensureFxTarget('_aoA/B')` |
| 方向光影 | DEPTH24（単体 or 2D配列 最大4層） | mapSize（品質プリセット 1024/2048/4096） | `_ensureShadow / _ensureShadowArray` |
| ローカル影アトラス | DEPTH24 | タイル×4（タイル256..1024） | `_ensureLocal` |
| Surface補助（屈折/反射） | **RGBA8** + DEPTH24 RB | 256..2048（アスペクト維持） | `_ensureSurfaceTarget` |

HDR 経路の条件（`render()`）: `ctx.hdr` 指定、または toneMapping / bloom 有効で要求。
`EXT_color_buffer_half_float` か `EXT_color_buffer_float` が無い、または RGBA16F FBO が
不完全なら LDR へ落とし、`stats.hdr='unsupported'` と `hdrFallbackReason` を公開する
（偽装しない設計。PARTIAL 判定の理由はこの環境依存性）。

制約:

- Surface 補助ターゲットは HDR 時でも RGBA8。屈折・平面反射の入力は LDR に切り捨てられる。
- ポスト深度は DEPTH_COMPONENT24 テクスチャ1枚。法線・速度・材質IDのバッファは無いため、
  DOF/AO/MotionBlur は深度再構成に依存する（法線は深度微分から復元）。
- フレームバッファのプール/再利用管理は個別フィールド保持のみ。解像度変更時は作り直し。
  `dispose()` で全ターゲット解放、`handleContextLost/Restored` で再初期化（自動再作成）。
- `readPixels()` はデフォルトFB直読み前提（同一タスク内）。ポスト後の読み戻し API は未確認。

## 8. テクスチャユニット占有

メインパス（`_setFrame / _setMaterial / _setSurface`）:

| unit | 用途 | 備考 |
|---|---|---|
| 0 | `u_map`（アルベド） | `_bindTex` キャッシュ対象 |
| 1 | `u_shadowMap`（2D or 2D配列） | 配列時は直接バインドし `tex1=null` でキャッシュ無効化 |
| 2 | `u_normalMap` | 影テクスチャ生成も unit2 を使うが対象（2D/配列）が別 |
| 3 | （メインでは未使用） | ポストで bloom |
| 4 | `u_envMap`（IBL RGBE） | `_bindTex` キャッシュ対象 |
| 5 | アップロード/生成専用スクラッチ | `_tex / _whiteTex / _ensurePostTarget / _ensureFxTarget` |
| 6 | `u_sceneColor`（屈折入力） | 直接バインド（キャッシュ外） |
| 7 | `u_reflectTex`（平面反射） | 直接バインド。ローカル影生成も unit7 を使うが描画前に解除 |
| 8 | `u_localMap`（点/スポット影アトラス） | unit7 が反射で使用中のため 8 へ移した旨コメントあり |

ポストパス: 0=source / 1=depth / 3=bloom / 6=AO。AO生成パス: 0=depth / 1=AO元。Bloom生成: 0のみ。

- 状態キャッシュ `_st.tex0..tex4` は unit0〜4 のみ。unit6〜8 は毎回直接バインドする。
  `_invalidateTexState()` は unit0〜4 を null に戻す（次回強制再バインド）。
- 占有は最大 unit8 まで。WebGL2 の保証下限（16）以内だが、追加のマップ
  （roughnessMap 等）を足す場合は unit3（メイン未使用）からが自然。ただしポストと
  共用する場合はパス切替時の再バインド前提になる（現行も unit0/1/6 はパスごとに使い回し）。

## 9. GPU 負荷の既知数値

実 GPU の ms 数値は対象資料に無い（NOT VERIFIED）。以下はコードから数えられる上限・タップ数と、
資料に残る測定条件のみ。推測の ms は書かない。

- 測定基盤: `EXT_disjoint_timer_query_webgl2` があれば `stats.gpuMs`（`_timerBegin/_timerEnd`、
  pending 最大3）。無ければ `gpuMs=null`。SwiftShader の値はソフトウェア描画時間であり
  GPU 性能ではない（`docs/PERFORMANCE.md` 明記）。
- フラグメント負荷の上限（1ピクセルあたり、概算タップ数）:
  - ライト: 方向2 + 点8 + スポット4 の全ループ（PBR 時は各ライトで GGX 評価）。
  - 影: CSM は境界ブレンド時に PCF 2回分（最大 49×2=98タップ）、通常時最大49タップ。
    ローカル影は影付き点/スポットごとに25タップ。
  - ポスト合成: DOF16 + MotionBlur最大24 + FXAA最大8 + Outline4 の深度/色サンプルが
    1シェーダに同居（分岐で無効化されるが、プログラム自体は常時この形）。
  - AO: 半解像度で16サンプル + ぼかし16タップ。Bloom: 半解像度で
    明部抽出1 + ぼかし `2×iterations`（最大12）パス、各5タップ。
- パス数: 影（最大 CSM4 + ローカル14面）+ 補助（最大3）+ 本1 + ポスト
  （AO2 + Bloom最大13 + 合成1）。全て有効な最悪ケースの実測は未確認。
- 解像度系ノブ: `quality.js: QUALITY_PRESETS`（renderScale 0.6/0.8/1/1、影 1024/1024/2048/4096）、
  `AdaptiveQuality`（フレーム時間で動的解像度・影・LOD を8段階調整。GPU 時間は取得できた場合のみ
  判断に使う旨コメントあり）、ポスト `resolutionScale` 0.25..1。
- メモリ会計: `stats.gpuBytes = geo + tex + inst + shadow + W*H*8`（概算式。
  ポスト/Bloom/AO/MSAA ターゲット分は含まれていない。実使用量とは一致しない）。

## 10. 6区分まとめ（本担当範囲）

- **IMPLEMENTED**: WebGL2フォワード描画、フラグ式シェーダ生成+キャッシュ、方向/点/スポット/
  環境光、CSM（1〜4）、点/スポット影、PCF、PBR(GGX/Smith/Schlick)、法線マップ、Bloom、
  トーンマップ3種、Vignette、ColorGrade、Posterize/Dither/Outline/Pixelation、
  太陽角度・高度連動ライティング、空+太陽円盤、解析霧、平面反射（鏡/水）+屈折入力、
  インスタンシング+チャンクLOD、コンテキスト消失復帰。
- **PARTIAL**: IBL（mip近似・LUTなし）、HDR（拡張依存でLDRフォールバック）、SSAO、
  FXAA、MSAA、DOF、MotionBlur、影の柔らかさ（固定半径）、透明ソート（インスタンス間未ソート）、
  ボリュメトリクス代替（シェル/シャフト）、水の深さ色（岸距離プロキシ、`shaders.js` 明記）。
- **NOT IMPLEMENTED**: TAA、SSR、PCSS、GI/ライトプローブ、デファード/MRT/G-buffer、
  物体速度バッファ、エリアライト、クリアコート等の拡張BRDF、roughness/metalness/emissive/AO
  マップ、物理大気散乱、レイマーチ式ボリューム、WebGPU側のPBR/影/ポスト
  （FEATURE_MATRIX §2/§3。WebGPU 本体は本担当未読）。
- **NOT VERIFIED**: 実GPU・実ブラウザ（Safari等）・スマホでの描画と性能、段階5カメラ仕上げの
  見た目、水/ガラス/鏡の見た目（FEATURE_MATRIX 付録D/E 明記）、CSM の実GPU挙動、
  シェーダ初回コンパイルのヒッチ、ポスト全効果併用時の負荷。
- **EXPERIMENTAL**: 本担当の対象ファイル内に EXPERIMENTAL と明示された描画機能は無かった。
  `advanced-rendering.js` の GPU 駆動系（meshlet/occlusion/indirect 等）は
  `capabilities` で WebGL2 時 `unsupported/off/cpu` と正直に公開するファサードであり、
  実体は別マネージャ（本担当範囲外・未確認）。
- **DEPRECATED**: 本担当範囲に該当なし。非PBRの Blinn-Phong は互換既定として現役
  （`material.js` コメント）。`environment.js: WaterSystem` は反射/屈折フラグが
  「将来用」と明記された旧来の水面で、段階3の surface 水とは別物（混同注意）。

## 11. 次世代化に向けた制約メモ（事実のみ、提案は PHASE B 以降）

- 色空間が非リニアなため、PBR/IBL/トーンマップの物理的整合は現状では保証されない。
  リニア化はテクスチャ形式・色指定・既存シーンの見た目に波及する。
- ライト上限（2/8/4）と全ライト全ピクセル評価がフォワードの天井。増やすなら
  クラスタード化かデファード化が前提になるが、現行にその土台（G-buffer/コンピュート）は無い。
- 深度以外の画面空間バッファ（法線・速度）が無いため、TAA/SSR/高品質DOF・モーションブラーは
  バッファ追加から必要になる。テクスチャユニットは unit8 まで使用中（空きは unit3 と 9以降）。
- ポスト合成が単一シェーダ+段の上書き構造のため、効果の併用品質（DOF×FXAA等）は現状保証外。
- 影は方向光1灯のみ。複数方向光影・PCSS・VSM 等はシャドウアトラス設計から見直しが要る。
- FEATURE_MATRIX に stale 行がある（SpotLight の NOT IMPLEMENTED 行、HDR行の
  「IBL変換は未実装」は `ibl.js` 実装と矛盾）。次フェーズでマトリクス側の是正が要る。
