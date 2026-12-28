# 空・雲・霧・雨（段階4 エンジン側）

大気散乱らしい空、雲、局所霧・ボリュームフォグ代替・日差しの筋、雨・濡れ・
水たまり・雪の積もりのエンジン側実装。Studio 側の導線（UI・保存キー）は別担当。

共通の決まり:

- すべて既定 OFF。既存シーンの見た目は変わらない（後退なし）。
- 太陽方向・空の色は読むだけ。太陽位置の計算・影・露出・ブルーム（段階1）、
  素材・PBR・IBL（段階2）、水面・ガラス・鏡（段階3）は変更していない。
- 数値はすべて範囲クランプされる。範囲外・不正値は既定または境界値へ寄せる。
- 外部画像素材に依存しない（手続き生成のみ）。
- 実描画・実機での見た目確認は未実施（NOT VERIFIED）。数値テストの合格を
  見た目の合格とは扱わない。

## 実装状況（6区分）

| 機能 | 状態 | 根拠 | 備考 |
|---|---|---|---|
| 大気散乱らしい空（AtmosphereSky） | PARTIAL | `src/sky-atmosphere.js` / `tests/unit/sky-cloud-rain.test.js` | 物理積分ではなく近似。頂点色で表現 |
| 空気遠近（aerialPerspectiveFactor） | PARTIAL | 同上 | 効き量の計算のみ。描画への適用は呼び出し側 |
| 雲 3種（高い/低い/雨雲）・coverage・風・seed | PARTIAL | `src/cloud.js` | FBMアルファの水平レイヤー。ボリューム雲ではない |
| 雲の影 | PARTIAL | 同上 | 地面の暗がり平面による代替。shadow map ではない |
| 局所霧（球/箱・上限16） | PARTIAL | `src/fog-volume.js` | 入れ子シェルの代替。レイマーチングではない |
| ボリュームフォグ / 日差しの筋 | PARTIAL | 同上 | 加算半透明シャフトの代替。遮蔽による欠けは無い |
| 雨の筋・風の傾き・跳ね・波紋 | IMPLEMENTED | `src/rain.js` | 線ジオメトリ。波紋は段階3なしで単体動作 |
| 水たまり（空色の映り込み） | PARTIAL | 同上 | 空色平面の代替。本物の反射ではない |
| 濡れた表面（wetness・乾く） | PARTIAL | 同上 | 素材定義を変えない上乗せ平面＋状態。任意面は wetness を読む |
| 雨の視界かすみ量（rainHazeAmount） | PARTIAL | 同上 | 上限0.45。FogSystem への適用は呼び出し側 |
| 雪の積もり | PARTIAL | 同上 | 積もり平面の代替。面ごとは snowAccumulationColor |
| 屋根の下の雨遮蔽 | NOT IMPLEMENTED | `RAIN_ROOF_OCCLUSION` | 判定を行っていない。偽装しない |
| 実描画・スマホ実機での見た目 | NOT VERIFIED | — | スクリーンショット未取得 |

## 1. 大気散乱の空 `src/sky-atmosphere.js`

- `AtmosphereSky(scene, opts)`: 既存 `SkySystem` を拡張。`enabled:false`（既定）
  では従来のグラデーション空と同一。有効化すると頂点色を太陽方向から計算する。
  星（`stars`/`starCount`）は親クラス側でそのまま両立し、有効化しても消えない。
- `atmosphereColors(sunDirection, opts)` 純粋関数: `{top, horizon, sunSide,
  antiSun, night, daylight, twilight, sunElevation}` を返す。
  昼は天頂が濃い青・地平線が淡い青白、朝夕は太陽側地平線が赤〜橙、
  反対側が青紫に沈む。
- `aerialPerspectiveFactor(distance, opts)` 純粋関数: 空気遠近の効き 0..haze。
  `hazeNear` 以下で0、`hazeFar` 以上で `haze`。既存 `FogSystem`（距離・高さ霧）
  とは別物で、こちらは量の計算だけを提供する。併用時は二重に濃くならないよう
  どちらか一方を弱めること。
- opts: `enabled`（既定false）、`scattering` 0..2（既定1）、`haze` 0..1（既定0.3）、
  `hazeNear` m（既定60）、`hazeFar` m（既定900）、`redness` 0..2（既定1）、
  `topColor` / `horizonColor` / `nightColor`（上書きの出口）、
  `stars`、`starCount`、`size`。
- `setSunDirection(x,y,z)` / `setTime(hours)` / `setAtmosphere(opts)` /
  `colors()` / `aerialFactor(distance)` / `serialize()` / `restore()`。
  旧セーブ（atmosphere キー無し）も開ける。

## 2. 雲 `src/cloud.js`

- `CloudSystem(scene, opts)`: 手続き FBM ノイズのアルファテクスチャを水平
  レイヤーに貼る。外部画像依存なし。限界: 平面のため雲の中に入る・真下から
  近づくと平らに見える。
- 種類は `high`（薄く広がる）/ `low`（塊のある）/ `storm`（暗く厚い）を
  各 0..1 独立に調整。`coverage` 0..1 で全体の覆い具合（0=快晴、1=全面）。
- `windDirection` 度（0=+X、90=+Z）、`windSpeed` m/s 0..30（0で停止）、
  `seed` 整数で形を固定、`baseHeight` m（雲底）、`thickness` m（レイヤー上下幅）、
  `size` m（レイヤー一辺）。
- 夕方は太陽高度に合わせて橙〜桃色に染まる（`cloudColor` 純粋関数）。
  雨雲が多いほど全体に灰色寄りになる。
- 雲の影は地面の暗がり平面（代替）。`shadowStrength` 0..1、0で消える。
  段階1の shadow map とは別物で、影の計算自体は変えていない。
- `quality` low/medium/high でテクスチャ解像度（128/256/512）と
  種類ごとの重ね枚数（1/2/3）を切り替える。既定 medium、既定 OFF。
- `update(dt, camera, sunDirection)`、`setSunDirection`、`setOptions`、
  `serialize()` / `restore()` / `dispose()`。
- `generateCloudTextureData({size, seed, kind, coverage})` と
  `cloudNoise(x, y, {seed, octaves, period})` を純粋関数として公開。

## 3. 局所霧・ボリュームフォグ・日差しの筋 `src/fog-volume.js`

- `LocalFogVolume(opts)`: 球/箱の入れ子シェルで縁をぼかす局所霧。
  `position` / `size`（m）/ `density` 0..1 / `color` / `softness` 0..1 /
  `quality`。`group`（位置・大きさの操作対象）と `mesh`（代表シェル）を公開し、
  Studio から通常の物と同じように動かせる。`setOptions` は group の現在位置を正とする。
- `FogVolumeSystem(scene, opts)`: 局所霧の集合＋光のシャフト。
  上限 `LOCAL_FOG_MAX = 16`。超えた `add` は `RangeError`（黙って捨てない）。
  `add` / `remove(id|volume)` / `clear` / `densityAt(point)`。
- ボリュームフォグ/ゴッドレイは太陽方向に沿った加算半透明シャフト（代替）。
  `strength` 0..1 と `godrayStrength` 0..1 の掛け合わせ、0で消える。
  `quality` でシャフト本数（4/8/14）とシェル枚数（3/5/8）を切り替える。
  段階1のブルームが無くても単体で動く（ブルーム連携は任意）。
- `fogVolumeDensityAt(point, volumes)` 純粋関数: 中心で density、縁で
  softness に応じて 0 へ。複数合成は 1 を超えない。
- 既存の距離霧・高さ霧（`FogSystem`）とは別物。既定 OFF。

## 4. 雨・濡れ・水たまり・雪 `src/rain.js`

- `RainSystem(scene, opts)`: 線ジオメトリの雨の筋。`rate` 0..1（量）、
  `speed` m/s、`streakLength` m、`windDirection` 度、`windStrength` m/s で
  筋が斜めになる。`area` m / `height` m の範囲をカメラ中心に追従する。
- 地面の跳ね `splash` 0..1（十字線分のしぶき、代替表現）。0で無効。
- 水たまり `puddleCoverage` 0..1、`seed` でまだら配置を固定。
  空色（`skyColor`）を映した風の半透明平面であり、本物の反射ではない（代替）。
  段階3の水面・鏡とは別物。
- 濡れ: `wetness` 0..1 の状態を保持し、雨で `wetnessTarget` へ増え、
  止むと `dryTime` 秒で乾く。表現は暗い上乗せ平面（代替）で、素材定義
  （段階2担当）は変えない。壁など任意面は `wetness` を読んで上乗せする。
  `wetnessStep(current, raining, dt, dryTime, target)` 純粋関数を公開。
- 波紋リングは単体で動く（段階3の波紋API連携は任意で、無くても見える）。
- 視界かすみ量 `rainHazeAmount(rate)` は上限 `RAIN_HAZE_MAX = 0.45`。
  `FogSystem` への上乗せは呼び出し側が行う（真っ灰色にならない上限付き）。
- 屋根の下で雨が当たらない遮蔽は NOT IMPLEMENTED（`RAIN_ROOF_OCCLUSION`）。
- `SnowAccumulation(scene, opts)`: 上向き面の白さ代替の積もり平面。
  `amount` 0..1、`color`、`size`、`seed`。面ごとの色は
  `snowAccumulationColor(normalY, amount, baseColor)` 純粋関数で計算できる。
- どちらも `update(dt, camera)` / `setOptions` / `serialize()` / `restore()` /
  `dispose()` を持つ。既定 OFF。

## 重さの目安（Node 実測、実描画ではない）

- 雲: テクスチャ生成は構築時と seed/coverage/quality 変更時のみ
  （medium: 256x256 を種類3x重ね2＋影1 = 7枚）。毎フレームは UV 更新のみ。
- 雨: medium で筋1600本・跳ね300・波紋90リングの頂点書き換えが毎フレーム。
  quality low で筋600本まで落とせる。
- 局所霧: 1個あたりシェル3..8枚の半透明メッシュ。上限16個。
- すべて `enabled:false` で描画対象から外れる（group 非表示）。

## マージ注意（段階1〜3との境界）

- 共通部への変更は `src/index.js` の export 追記（既存行の書き換えなし）、
  `index.d.ts` 末尾への型追記、本ドキュメントと `FEATURE_MATRIX.md` への追記のみ。
- renderer / シェーダ共通部への変更は無い。既存の `Material` / `Geometry` /
  `Texture` / `Mesh` の公開APIだけで構成している。
- 設定キーは sky / cloud / fog / rain 系の名前空間を使う想定
  （例: `environment.sky.atmosphere.*`、`environment.cloud.*`、
  `environment.fog.volumes`、`environment.rain.*`）。Studio 側は別担当。
