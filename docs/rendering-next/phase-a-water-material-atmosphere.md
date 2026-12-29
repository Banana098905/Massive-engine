# PHASE A 現状分析: Water / Material / Texture / Atmosphere

- 対象: `~/workspace/proactivity/engine-improve-2026-12-28`（実験場 Massive-engine の先行版）
- 調査日: 2026-12-29。コード変更はしていない（本ファイルの新規作成のみ）。
- 読んだ実コード: `src/water.js` `src/glass.js` `src/mirror.js` `src/transparent.js`
  `src/material.js` `src/texture.js` `src/ibl.js` `src/sky-atmosphere.js` `src/cloud.js`
  `src/fog-volume.js` `src/rain.js` `src/environment.js`、加えて配線確認のため
  `src/shaders.js` `src/renderer.js` `src/sun.js` `src/index.js` `src/formats/gltf.js`
  `src/scene-io.js` `src/world/terrain.js` と関連単体テスト。
- 注意（並行変更）: 本書の本文は調査開始時点（2026-12-29 10:42 JST に最初に
  読んだ版）を PHASE A の基準として書いた。調査中に別作業が
  `src/texture.js` / `src/renderer.js` / `src/ibl.js` / `src/material.js` /
  `src/shaders.js` / `src/index.js` を更新し続けており（GGX 事前フィルタ、
  BRDF LUT 配線、PBR マップスロット、clearcoat 等の追加を観測）、
  本文の記述と現在のファイルが食い違う箇所が出始めている。
  観測した差分は末尾「8. 調査中の並行変更」に分けて記した。
  統合担当は最終状態を再確認すること。追加分は実描画未確認として扱う。

## 区分の定義

| 区分 | 意味 |
|---|---|
| IMPLEMENTED | コードが存在し、描画経路まで配線されている |
| PARTIAL | 動くが、プロキシ・画面内限定・手動配線など明確な制約がある |
| NOT IMPLEMENTED | コードが無い（代替がある場合は代替を併記） |
| NOT VERIFIED | コードはあるが、この調査では実描画・実機・性能を確認していない |
| EXPERIMENTAL | コード自体が「代替・近似」と明記している実験的表現 |
| DEPRECATED | 旧仕様として残るもの／古くなった記述 |

検証の範囲: 関連単体テスト8ファイル
（`water-glass-mirror` / `water-glass-mirror-improve` / `sky-cloud-rain` / `pbr` /
`ibl` / `metal-env` / `rain-streaks` / `realism-fix`）を 2026-12-29 に実行し
**84件全合格**。ただしこれは CPU 純粋関数・シェーダ文字列・設定クランプの検証であり、
実 GPU 描画の見た目・重さの合格ではない。見た目は全般に NOT VERIFIED
（`docs/SKY_CLOUD_RAIN.md` も実描画未実施と明記。`lab/` と `examples/` に
確認用ページはあるが、本調査ではブラウザ実行していない）。

---

## 1. Water（水）

土台は2層。旧 `WaterSystem`（`src/environment.js`）が CPU で頂点を上下させる
平面メッシュを作り、`RealisticWater`（`src/water.js`）がそれを継承して
`material.surface = {type:'water', settings, ripples}` を付け、
`src/renderer.js` の SURFACE 補助パス＋ `src/shaders.js` の `u_surfType==1`
分岐で反射・屈折・泡等を描く。

| 項目 | 区分 | 根拠（ファイル・関数） | 現状・代替・制約 |
|---|---|---|---|
| Gerstner 波 | NOT IMPLEMENTED | `src/` 全体に Gerstner の語・式なし | 代替: CPU の正弦2波の重ね合わせ（下行）とシェーダ法線ノイズ。頂点の水平変位（波の尖り・巻き）は無い |
| 頂点波（うねり） | PARTIAL | `environment.js: WaterSystem._updateGeometry()` / `heightAt()` | `sin(k(x+z)) + 0.5 sin(0.7k(x−z))` の2波のみ。方向・波長・振幅は単一設定（`waveLength` 等）。毎フレーム CPU で全頂点＋法線を書き換える。セグメント上限256 |
| 法線波（さざ波） | IMPLEMENTED | `shaders.js` SURFACE 水分岐、`water.js: normalizeWaterSettings()` | 手続きノイズ勾配（`surfGrad`）を4階層（うねり→細波）重ね、階層ごとに回転・流れ方向を変え、遠方で細部を減衰。`normalStrength` / `normalScale` / `flowSpeed` / `flowDirectionDeg` 設定可。法線マップ・フローマップは使わない（全面手続き） |
| 平面反射 | IMPLEMENTED | `renderer.js: render()` の `reflMeshes`、`transparent.js: reflectionPlaneForMesh()` / `reflectionMatrix()` / `obliqueClipProjection()` | 反射カメラでシーンを再描画し `u_reflectTex` を法線で歪めてサンプル。斜め近平面クリッピング配線済み。制約: **1フレームに水1平面＋鏡1平面まで**（`surfaceMeshes.find()` で先頭のみ）。2枚目以降の水面は解析空反射（`skyRef`）に落ちる |
| 反射解像度 | PARTIAL | `water.js: DEFAULT_WATER_SETTINGS.reflectionResolution`（0/256/512/1024）、`renderer.js` の `surfRes` | 設定値はあるが、実際の補助ターゲット寸法は全 surface の最大値を 256〜2048 にクランプした**共通1サイズ**（水・鏡・屈折用シーン色で共有）。水だけ低解像度、といった個別制御は効かない |
| 屈折 | PARTIAL | `shaders.js` 水分岐（`u_sceneColor`）、`renderer.js` の `needRefraction` | 画面内シーン色（surface を除いて描いた補助テクスチャ）の歪みサンプル。画面外・遮蔽された水底は映らない。補助テクスチャは RGBA8（LDR）。本物の透過・体積吸収ではない |
| Fresnel | IMPLEMENTED | `transparent.js: fresnelSchlick()` / `fresnelFromIOR()`、`water.js: waterPhysicalFresnel`（ior=1.33）/ `waterReflectionWeight()`、`shaders.js: surfFresnel()` | 物理式はあるが、反射の混ぜ具合は正面0.05→斜め1の `(1−cos)^3` 持ち上げ式（見た目調整）。物理フレネルそのものではない |
| 水深・深さ色 | PARTIAL | `water.js: waterDepthColor()`、`shaders.js` の `shore` / `depthT` | シーンデプステクスチャは使わない。**岸距離プロキシ**: UV 端からの距離×サイズ＋ノイズで崩し、`depthDistance` で浅色→深色へ指数遷移。任意形状の水底・実際の水深とは無関係。円形池・川・水底地形では破綻しうる |
| 泡（岸泡・白波） | PARTIAL | `water.js: foamFactor()`、`shaders.js` の `foamBand` / `lace` / `crest` | 岸泡は上記 UV 端プロキシの帯×レースノイズ。波頭泡は法線勾配の大きさ（`crest`）由来。衝突・砕波・航跡の泡は無い |
| Caustics | EXPERIMENTAL | `water.js: causticsPattern()`（「代替」と明記）、`shaders.js` の `ca1*ca2` | 稜線ノイズ干渉模様を浅瀬の屈折色へ加算する近似。光輸送計算ではない。水底オブジェクト自体への投影は無い（水面ピクセル内だけ） |
| 岸（Shore） | PARTIAL | 同上 `shore` 計算 | 岸線検出は無く、水面メッシュの UV 端が岸とみなされる。矩形平面前提。濡れた砂・岸際の水際アニメーションは無い |
| 太陽の光の道 | IMPLEMENTED | `water.js: sunGlitterFactor()`、`shaders.js` の `glitter` | 反射ベクトルと太陽方向の内積に 720/140/18 乗の3成分＋ノイズきらめき。方向光0番（`u_dirDir[0]`）のみ参照 |
| 波紋 | IMPLEMENTED | `water.js: RippleField`（`addRipple` / `sample` / `toUniformArray`）、`RealisticWater.addRipple()` | シェーダ uniform は `u_ripples[8]` 固定。`RippleField` は最大32保持できるが描画に渡るのは先頭8個。CPU `sample()` は物理連携用の高さ寄与 |
| 雨と水面の連携 | PARTIAL | `water.js: RealisticWater.addRainRipples()` | 手動 API（seed 固定ランダム発生）はある。`RainSystem`（`src/rain.js`）側は `RealisticWater` を参照しておらず、**雨を降らせても水面波紋は自動では出ない**。雨の波紋は地面クアッドの別表現（後述） |
| 水中・水面下 | NOT IMPLEMENTED | — | 水中フォグ、水面下からの見え方、体積散乱は無い。材質は `doubleSided:true` だが裏面も同じ水シェーダ |
| FFT 海洋・大規模水面 | NOT IMPLEMENTED | — | 単一平面メッシュ（既定 size=1000、segments 既定48）。LOD・タイル分割・遠景用表現は無い |
| 浮力等の物理連携 | PARTIAL | `environment.js: WaterSystem.heightAt()` | 高さ取得のみ。水面高さは CPU 正弦波で、シェーダ法線波・波紋とは一致しない |

`WATER_STATUS`（`src/water.js` 末尾）の自己申告と実コードは一致する。

## 2. Glass / Mirror / Transparent（ガラス・鏡・透明）

| 項目 | 区分 | 根拠 | 現状・代替・制約 |
|---|---|---|---|
| ガラス屈折 | PARTIAL | `glass.js: refractionOffset()`、`shaders.js` `u_surfType==2` | 水と同じ画面内シーン色サンプル。ずれ量は `(ior−1)×thickness×refractionStrength` 目安で、水滴・すり・縁でのみ大きく曲がる。画面外は屈折しない |
| ガラス反射 | PARTIAL | `glass.js: GLASS_STATUS.reflection`、`shaders.js` ガラス分岐 | 平面反射テクスチャは使わず（平面が違うため意図的）、解析的な空グラデーション＋太陽グリント。周囲の物体は映り込まない |
| ガラス色・厚み | IMPLEMENTED | `glass.js: glassTintFactor()` | Beer-Lambert 風 `exp(−(1−tint)×k)`。厚みは設定値1個で、実際の形状厚み・視線経路長ではない |
| すりガラス | EXPERIMENTAL | `glass.js: frostBlurRadius()` | 代替9タップぼかし（シェーダ内）。粗さに応じた物理的ぼけではない |
| 水滴 | EXPERIMENTAL | `glass.js: GLASS_STATUS.droplet`、`shaders.js` の `drop` | UV 空間の手続きノイズ粒。粒の中だけ屈折を強める。流れ・合体・実形状は無い。UV 前提なので形状により粒の大きさが変わる |
| ガラスの縁 | IMPLEMENTED | `glass.js: glassEdgeFactor()`、`transparent.js: panelEdgeFactor()` | UV 端で切り口が光る。板ガラス前提（`GLASS_STATUS.panelEdge` に明記） |
| 鏡（平面反射） | IMPLEMENTED | `mirror.js: createMirrorMesh()` / `MIRROR_STATUS`、`renderer.js` 反射パス | 解像度 256/512/1024/2048（ただし実ターゲットは水と共通サイズ、前項参照）。斜め近平面クリッピング配線済み。**1フレーム1枚まで**。曲面鏡・複数鏡の相互反射は無い |
| SSR | NOT IMPLEMENTED | `mirror.js: MIRROR_STATUS.ssr` | 平面反射で代替。粗い面の反射（ぼけた映り込み）も無い |
| 透明ソート | PARTIAL | `transparent.js: sortTransparent()`、`renderer.js: render()` | `renderOrder` → 境界中心距離の遠い順。オブジェクト単位のみで、ピクセル単位の順序独立透明（OIT）は無い。交差する透明物・大きな水面とガラスの重なりは破綻しうる |
| 補助パスの制約 | PARTIAL | `renderer.js` の `drawLists(excludeSurface)` / `renderAux()` | 反射・屈折用の補助描画では **surface 材質（水・ガラス・鏡）を全部除外**し、影も無効（`base.shadowOn=false`）。鏡に水面やガラスは映らず、補助画像に影は無い。surface があるフレームは最大で屈折1＋反射2の追加描画が走る |

注: `docs/WATER_GLASS_MIRROR.md` は「斜め近平面クリッピングは NOT IMPLEMENTED」と
書くが、現行コード（`transparent.js: obliqueClipProjection()`＋`renderer.js` 配線、
`MIRROR_STATUS.obliqueClipping: IMPLEMENTED`）では実装済み。同ドキュメントの
その行は DEPRECATED（古い）。

## 3. Material（材質）

`src/material.js` の `Material` は単一クラスで、既定は Blinn-Phong 互換
（`specular` / `shininess`）、`pbr:true` で metallic-roughness PBR になる。
PBR の直接光は Cook-Torrance（GGX `D_GGX` / Smith-GGX 相関 `V_SmithGGXCorrelated` /
Schlick `F_Schlick`、`src/shaders.js`）＋ Lambert 拡散。

### 3.1 マップスロット

| スロット | 区分 | 根拠 | 制約 |
|---|---|---|---|
| Albedo（`map`） | IMPLEMENTED | `material.js: this.map`、`shaders.js` `u_map`（unit 0） | `color × vertexColors × map` の乗算。sRGB デコードは無い（後述） |
| Normal（`normalMap`） | IMPLEMENTED | `material.js: this.normalMap` / `normalScale`、`shaders.js: perturbNormal()` | TANGENT 属性があれば TBN、無ければ画面微分 cotangent frame。`pbr` でなくても効く（`renderer.js: _flagsFor` の `NORMALMAP` は unlit 以外で有効） |
| Roughness（スカラー） | IMPLEMENTED | `material.js: this.roughness`（0..1 クランプ）、`shaders.js` `u_roughness` | 内部で `a = max(0.04, roughness²)` |
| Metallic（スカラー） | IMPLEMENTED | `material.js: this.metallic`、`u_metallic` | F0 は `mix(vec3(0.04), base.rgb, metallic)`。誘電体の F0 は 0.04 固定で、材質ごとの IOR 指定は無い |
| Roughness マップ | NOT IMPLEMENTED | `Material` にスロットなし。`formats/gltf.js: gltfMaterialToOptions()` が「スロットが無いため `textureRefs` に参照だけ残す」と明記 | 代替: スカラーのみ。glTF の metallicRoughness テクスチャは読み捨て（参照保持のみ） |
| Metallic マップ | NOT IMPLEMENTED | 同上 | 同上 |
| AO マップ（occlusion） | NOT IMPLEMENTED | 同上（glTF occlusion も `textureRefs` のみ） | 材質単位の AO は無い。画面空間の AO は別担当範囲のため本書では判定しない |
| Emission（スカラー） | IMPLEMENTED | `material.js: this.emissive`、`u_emissive` | 色の加算のみ。強度パラメータは無く、HDR 的に 1 を超える発光は色値自体では作れない（`parseColor` の範囲内） |
| Emission マップ | NOT IMPLEMENTED | スロットなし（glTF emissive も `textureRefs` のみ） | 代替なし |
| Height / Displacement / Parallax | NOT IMPLEMENTED | スロット・シェーダ分岐なし | 代替: normalMap のみ |
| Clearcoat / Sheen / Anisotropy / SSS / Transmission | NOT IMPLEMENTED | スロット・シェーダ分岐なし | ガラス的透過は surface 材質（第2節）で代替。布・髪・肌・車塗装向けの専用項は無い |
| 頂点カラー | IMPLEMENTED | `material.js: this.vertexColors` | 地形・雲影等の色付けに使用 |

保存の制約: `src/scene-io.js` の材質シリアライズは
`color/emissive/opacity/map/specular/shininess` 等の旧項目のみで、
**`pbr` / `metallic` / `roughness` / `normalMap` / `surface` / `metalPreset` は保存されない**。
シーン JSON 経由では PBR・水・ガラス・鏡の設定が落ちる（PARTIAL）。

### 3.2 材質プリセット（求められた材質ごと）

| 材質 | 区分 | 根拠 | 現状・代替 |
|---|---|---|---|
| 金属 | IMPLEMENTED | `material.js: METAL_PRESETS` / `Material.metal()` | 鉄・クローム・金・銅の4種。color を F0 として使う「見た目用」調整値（非リニア色パイプライン前提とコメント明記）。映り込みには環境（IBL か `environmentAuto`）が要る |
| ガラス | PARTIAL | `glass.js: createGlassMaterial()` | 第2節のとおり。PBR 材質としての transmission ではない |
| 木 | NOT IMPLEMENTED | プリセットなし | 代替: 利用者が `map`（木目画像）＋ `roughness` 高め＋ `normalMap` を手で組む。手続き木目生成も無い |
| 石 | NOT IMPLEMENTED（地形色のみ PARTIAL） | `world/terrain.js: MATERIALS` / `MATERIAL_DEFS` の rock | 地形頂点色＋摩擦係数のみ。PBR プリセット・石テクスチャは無い |
| コンクリート | NOT IMPLEMENTED | プリセットなし | 代替: 手組みのみ |
| 土 | PARTIAL | `world/terrain.js` の dirt（頂点色・摩擦） | 同上。濡れ・粗さ変化は無い |
| 砂 | PARTIAL | `world/terrain.js` の sand | 同上。きらめき・法線細部は無い |
| 雪 | PARTIAL | `world/terrain.js` の snow、`rain.js: SnowAccumulation` / `snowAccumulationColor()` | 地形頂点色と、積もり平面＋上向き面を白くする純粋関数。材質としての雪（SSS・きらめき）は無い。降雪（落ちる雪）も無い |
| 氷 | NOT IMPLEMENTED | プリセット・surface 種別なし | 代替: ガラス材質の流用のみ（コード上の案内も無い） |
| プラスチック | NOT IMPLEMENTED | プリセットなし | 代替: `pbr:true, metallic:0, roughness:低め` の手組み。clearcoat が無いため塗装・光沢プラスチックの二層反射は出ない |
| 濡れ | PARTIAL | `rain.js: wetnessStep()` / `RainSystem` の濡れ上乗せ平面 | 材質の roughness・色は変えず、暗い半透明平面（放射グラデーション）を地面に敷く代替。壁・任意面は呼び出し側が `wetness` を読む前提で、エンジン側の適用はない。水たまりも空色平面の代替（本物の反射ではない） |

### 3.3 IBL・環境反射

| 項目 | 区分 | 根拠 | 現状・制約 |
|---|---|---|---|
| HDR 環境マップ | IMPLEMENTED | `ibl.js: EnvironmentMap`、`formats/hdr.js: parseHDR()` | equirect HDR → RGBE（RGBA8）テクスチャ＋ SH 9係数 irradiance。キューブマップは無い |
| 拡散 IBL | IMPLEMENTED | `ibl.js: shBasis()` / `shConvolveIrradiance()`、`shaders.js: shEval()` | SH 射影＋畳み込み。数値は単体テスト済み |
| スペキュラ IBL（従来） | PARTIAL | `ibl.js` 冒頭コメント、`shaders.js: envSample()` / `envBRDF()` | roughness で mip を選ぶ近似＋解析 env BRDF（Karis 近似）。既定（`prefilter:false`）はこちら |
| GGX 事前フィルタ | PARTIAL / NOT VERIFIED | `ibl.js: prefilterEnvironmentGGX()` / `importanceSampleGGX()` / `hammersley()`、`EnvironmentMap` の `prefilter` オプション | 2026-12-29 追加。CPU 重要度サンプリングで equirect ミップチェーンへ焼き、`Texture.mipLevels` 経由でアップロードされ既存 `textureLod` で読まれる。`EnvironmentMap.analytic()` では既定有効（48サンプル・7レベル）。制約: equirect のため極付近が歪む、CPU 焼き込みコスト（`prefilterMs` 記録）、実 GPU の見た目・性能は未確認。`src/index.js` の公開 export にはまだ入っていない |
| BRDF LUT | PARTIAL | `ibl.js: computeBrdfLut()` / `getSharedBrdfLutTexture()` | 計算とテクスチャ生成はあるが、**シェーダはまだサンプルしておらず**解析 `envBRDF()` のまま。`EnvironmentMap.brdfLut` に保持されるだけ |
| 解析環境（代替） | PARTIAL | `ibl.js: EnvironmentMap.analytic()` / `analyticSkyColor()` / `deriveAnalyticEnvironment()`、`renderer.js: _updateAutoEnvironment()` | 空・地面・地平線・太陽を焼いた equirect を既存 IBL 経路に乗せる。優先順位は `scene.environment` > `scene.environmentAuto` > シェーダ内解析近似。太陽・背景変化時に量子化キーで焼き直す。実シーンの映り込みではない |
| 環境の局所性 | NOT IMPLEMENTED | — | 環境はシーン全体で1個。反射プローブ・室内外の切り替え・パララックス補正は無い |

## 4. Texture（テクスチャ）

| 項目 | 区分 | 根拠 | 現状・制約 |
|---|---|---|---|
| 基本テクスチャ | IMPLEMENTED | `texture.js: Texture`（`fromURL` / `fromCanvas` / `solid` / `checker`）、`renderer.js: _tex()` | RGBA8 のみ。wrap（repeat/clamp/mirror）・filter（nearest/linear/mipmap）・flipY。読み込み前は白テクスチャ。CPU source 保持でコンテキスト消失後に再アップロード可 |
| ミップマップ | IMPLEMENTED | `renderer.js: _tex()` の `generateMipmap` | NPOT でも WebGL2 前提で生成。異方性フィルタは拡張があれば最大4倍まで（mipmap 時のみ） |
| 事前計算ミップ | PARTIAL / NOT VERIFIED | `texture.js: setMipLevels()`、`renderer.js: _tex()` の `tex.mipLevels` 分岐 | 2026-12-29 追加。GGX 事前フィルタ用。実描画未確認 |
| 色空間（sRGB） | NOT IMPLEMENTED | `texture.js` / `renderer.js` / `shaders.js` に sRGB 変換なし。`material.js`・`ibl.js` コメントが「非リニア色パイプライン」「リニア変換なしの表示値系」と明記 | アルベド・法線・環境で色空間の区別が無く、全て表示値のまま計算する。PBR の物理的正確さはこの時点で崩れている（金属 F0 も見た目調整値） |
| UV 変換（offset/repeat/rotation） | NOT IMPLEMENTED | `Material` / `Texture` に変換パラメータなし | 代替: ジオメトリ UV を直接書き換える（`cloud.js` / `rain.js` が実際にそうしている）。材質共有時に個別タイリングできない |
| 圧縮テクスチャ | NOT IMPLEMENTED | `formats/gltf.js` が KTX2 等を未対応と明記 | RGBA8 非圧縮のみ。メモリ・帯域の節約手段が無い |
| キューブマップ / テクスチャ配列 | NOT IMPLEMENTED | `Texture` は 2D のみ | 環境は equirect で代替 |
| 手続きテクスチャ | PARTIAL | `texture.js: Texture.checker()`、`cloud.js: generateCloudTextureData()`、`rain.js` の各種マスク生成 | 汎用生成器はチェッカーのみ。雲・雨・水たまり用は各システム内部生成で、材質用（木目・石等）の生成器は無い |
| 動画テクスチャ | PARTIAL | `texture.js: setSource()` が `videoWidth` を読む | 受け付けはするが、毎フレーム更新の仕組みは無く `needsUpdate()` 手動 |

## 5. Atmosphere（空・雲・霧・雨）

前提: 大気・雲・局所霧・雨は**すべて既定 OFF**で、利用者が各システムを生成し
`update(dt, camera, sunDirection)` を毎フレーム呼ぶ手動配線
（`examples/sky-cloud-rain.html` が配線例）。`src/engine.js` にこれらを
自動更新する仕組みは無い。太陽方向は各システムが「読むだけ」で、
太陽位置計算は `src/sun.js` / `DayNightCycle` 側。

| 項目 | 区分 | 根拠 | 現状・代替・制約 |
|---|---|---|---|
| Rayleigh 散乱 | NOT IMPLEMENTED | `sky-atmosphere.js` 冒頭が「物理シミュレーションの完全再現ではなく近似」と明記 | 代替: `atmosphereColors()` のパレット補間。`scattering` 0..2 は天頂の濃さを変える演出パラメータで、散乱係数・波長依存・積分は無い |
| Mie 散乱 | NOT IMPLEMENTED | 同上 | 太陽周りの前方散乱・かすみの物理計算は無い。代替は太陽円盤のにじみ（`SkySystem.setSunDisc` の halo）と `haze` パラメータ |
| 空ドーム | PARTIAL | `environment.js: SkySystem`（頂点色グラデーション球）、`sky-atmosphere.js: AtmosphereSky._applyAtmosphere()` | 頂点色で表現するため解像度は球の分割（32×20）依存。ピクセル単位の大気シェーダではない。`AtmosphereSky` 既定 OFF では従来空と同一 |
| 朝・昼・夕・夜 | IMPLEMENTED | `sun.js: sunLighting()`（高度キーフレーム7点の補間）、`environment.js: DayNightCycle`、`sky-atmosphere.js: atmosphereColors()` | 太陽高度で太陽色・環境光・空色・霧色・星の濃さが連動。朝夕は太陽側地平線が赤く反対側が青紫。ただし時刻→太陽軌道は単純な円運動（`sunAnglesFromTime`）で、緯度・季節・実天文計算は無い |
| 太陽円盤 | IMPLEMENTED | `environment.js: SkySystem.setSunDisc()`、`shaders.js` SUNDISC 分岐 | 円盤＋にじみ。既定直径3度（実物0.53度より大きい演出値）。地平線下では消える |
| 月 | PARTIAL | `sun.js: sunLighting()` の moon 分岐、`environment.js: DayNightCycle` の moon ライト | 太陽が高度 −2度未満で方向光が「月明かり」（反対方位・高度35度・青く弱い）になる代替。**月の円盤・満ち欠け・テクスチャは無い** |
| 星 | IMPLEMENTED | `environment.js: createStars()` | 手続き配置の小さなクアッド。昼は消え夜に出る。実在の星座・天の川は無い |
| 雲（3種） | PARTIAL | `cloud.js: CloudSystem` / `generateCloudTextureData()` / `cloudNoise()` | FBM ノイズのアルファテクスチャを水平レイヤー（high/low/storm × 品質で1〜3枚）に貼る代替。coverage・風・seed・夕方色あり。**ボリューム雲ではない**: 雲の中に入る・真下から近づくと平ら。自己影・光の透過・厚み方向の散乱は無い。`thickness` はレイヤー上下幅の演出値 |
| 雲の影 | PARTIAL | `cloud.js` の `_shadow`（暗がり平面） | shadow map ではなく地面の暗い平面。地形・建物の高さに沿わない |
| 距離霧・高さ霧 | IMPLEMENTED | `environment.js: FogSystem`、`shaders.js` FOG 分岐 | 線形霧と指数霧（高さ減衰付き）の小さい方を取る式。`scene.fog` に置くと renderer が拾う。`skipFog` で除外可 |
| 空気遠近 | PARTIAL | `sky-atmosphere.js: aerialPerspectiveFactor()` | 効き量の計算のみ提供。描画への適用は呼び出し側で、エンジン描画経路には組み込まれていない。`FogSystem` との二重掛け注意がコメントにある |
| Volumetric Fog（本物） | NOT IMPLEMENTED | `fog-volume.js` 冒頭が「レイマーチングではない」と明記 | 代替2種: 局所霧シェルと光シャフト（下2行） |
| 局所霧 | PARTIAL | `fog-volume.js: LocalFogVolume` / `FogVolumeSystem.add()`（上限16）/ `fogVolumeDensityAt()` | 球/箱の入れ子半透明シェル（品質で3/5/8枚）。横切ると段差が見える場合があると明記。濃さの純粋関数あり |
| 日差しの筋（ゴッドレイ） | PARTIAL | `fog-volume.js: FogVolumeSystem._buildShafts()` | 加算半透明シャフト（品質で4/8/14本）を太陽方向へ傾ける代替。遮蔽物による筋の欠けは再現しない |
| 雨 | IMPLEMENTED | `rain.js: RainSystem` | カメラ向きクアッドの筋（品質で1500/2800/4400本）、距離フェード・突風・地面の跳ね・波紋・水たまり・濡れ・乾き。既定 OFF。地面は単一 `groundY` 平面前提 |
| 雨の屋根遮蔽 | NOT IMPLEMENTED | `rain.js: RAIN_ROOF_OCCLUSION = 'NOT IMPLEMENTED'` | 屋根の下でも雨が降る。跳ね・波紋も遮蔽判定なし |
| 雨のかすみ | PARTIAL | `rain.js: rainHazeAmount()`（上限0.45） | 量の計算のみ。`FogSystem` への適用は呼び出し側 |
| 雪 | PARTIAL | `rain.js: SnowAccumulation` | 積もり平面の代替のみ。降雪・吹雪は無い |
| 天候システム（統合） | NOT IMPLEMENTED | `src/` に Weather クラス・天候状態機械なし | 雲・雨・霧・濡れ・かすみは個別システムで、連動は利用者の手動配線。例: `cloud.js` の storm を増やしても雨は降らず、雨を降らせても雲・空色・霧は自動で変わらない。風も雲と雨で別パラメータ |
| 雷・稲妻・虹 | NOT IMPLEMENTED | コードなし | 代替なし |

## 6. 区分別まとめ

- **IMPLEMENTED**: 水の法線波・平面反射（1平面）・太陽の光の道・波紋、
  ガラス色/縁、鏡（1枚）、透明ソート、PBR 直接光（GGX）、
  albedo/normal マップ、roughness/metallic スカラー、金属プリセット4種、
  SH 拡散 IBL、基本テクスチャ＋ミップ、朝昼夕夜の色連動、太陽円盤、星、
  距離・高さ霧、雨の筋・跳ね・波紋。
- **PARTIAL**: 水の屈折・深さ色・岸泡・岸（いずれもプロキシ/画面内）、
  反射解像度の共通化、ガラス反射、補助パスの surface 除外・影なし、
  材質保存で PBR/surface が落ちる、石・土・砂・雪（地形頂点色のみ）、
  濡れ（上乗せ平面）、スペキュラ IBL 近似、GGX 事前フィルタ（極の歪み）、
  BRDF LUT（未配線）、解析環境、動画テクスチャ、空ドーム（頂点色）、
  月（光のみ）、雲レイヤーと雲影、空気遠近（計算のみ）、局所霧シェル、
  光シャフト、雨のかすみ（計算のみ）、雪の積もり。
- **NOT IMPLEMENTED**: Gerstner 波、FFT 海洋、水中、SSR、複数水面/鏡の反射、
  roughness/metallic/AO/emission マップ、height/clearcoat/sheen/anisotropy/
  SSS/transmission、木・コンクリート・氷・プラスチックのプリセット、
  sRGB 色空間、UV 変換、圧縮テクスチャ、キューブマップ、反射プローブ、
  Rayleigh/Mie 物理散乱、ボリューム雲、レイマーチング式ボリュームフォグ、
  雨の屋根遮蔽、降雪、天候統合システム、雷・虹。
- **NOT VERIFIED**: 実 GPU での見た目・重さ全般（単体テスト84件は CPU 検証）。
  特に 2026-12-29 追加の GGX 事前フィルタ・BRDF LUT・`Texture.mipLevels`、
  補助パス3枚描画時のフレーム時間、スマホ実機。
- **EXPERIMENTAL**: コースティクス代替パターン、すりガラス9タップぼかし、
  水滴の手続き法線。いずれもコード内コメントで代替と明記されている。
- **DEPRECATED**: 担当範囲のコード内に非推奨宣言は無い。旧 `WaterSystem` /
  `SkySystem` / `FogSystem` と Blinn-Phong 既定は互換のため現役。
  古いのは `docs/WATER_GLASS_MIRROR.md` の斜め近平面クリッピングの行
  （実装済みなのに NOT IMPLEMENTED と記載）。

## 7. 次世代化で埋める穴（現状からの帰結）

推測ではなく、上記の制約から直接出る不足を挙げる。

1. 材質の器が足りない: roughness/metallic/AO/emission マップスロットが無く、
   glTF の標準テクスチャを捨てている。sRGB/リニア色空間の導入と合わせて
   材質モデル自体の拡張が前提になる。
2. 水の深さ・岸が UV プロキシで、任意形状の水域に使えない。
   シーンデプステクスチャの導入が深さ色・岸泡・屈折の質を同時に決める。
3. 反射は水1＋鏡1の平面反射のみで、補助描画から surface と影が除外される。
   複数反射面・粗い反射・映り込みの完全性は現方式の上限。
4. 大気はパレット補間＋頂点色で、雲・霧・光の筋は平面/シェル/シャフトの代替。
   物理散乱・ボリューム表現・天候連動は新規実装の領域。
5. 各システムが既定 OFF・手動配線で、天候としての一貫性（雲→雨→濡れ→かすみ→
   水面波紋）は利用者任せ。統合層が無い。
6. 保存（scene-io）が PBR/surface 設定を落とすため、作った見た目が
   シーン JSON を往復しない。

## 8. 調査中の並行変更（PHASE A 基準には含めない）

調査開始（10:42 JST）から本書作成（10:44 JST）の間に、別作業による
以下の追加を観測した。本文の判定はこれらが無い時点のものである。
いずれも NOT VERIFIED（実描画・テスト再実行はしていない）。

- `src/texture.js`: `Texture.mipLevels` / `setMipLevels()` 追加。
- `src/ibl.js`: `prefilterEnvironmentGGX()` / `computeBrdfLut()` /
  `getSharedBrdfLutTexture()` 追加、`EnvironmentMap` に `prefilter` オプション、
  `EnvironmentMap.analytic()` は事前フィルタ既定有効に変更。
  `src/index.js` の公開 export にも追加された。
- `src/renderer.js` / `src/shaders.js`: BRDF LUT のサンプル配線
  （`BRDFLUT` フラグ、`u_brdfLut`）が入り、本文 3.3 の
  「BRDF LUT は未配線」は既に古い。
- `src/material.js` / `src/shaders.js` / `src/renderer.js`:
  `roughnessMap` / `metallicMap` / `aoMap` / `emissiveMap` スロットと
  `clearcoat` / `clearcoatRoughness` / `envMapIntensity` が追加され、
  本文 3.1 の「マップスロット NOT IMPLEMENTED」も既に古くなりつつある。
  glTF 側（`formats/gltf.js`）と保存（`scene-io.js`）が追随したかは未確認。

つまり PHASE A の「穴」の一部は、分析と並行して既に埋められ始めている。
次段階の計画では、本文ではなく最終コードに対して差分を取り直すこと。
