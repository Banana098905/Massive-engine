# 水・ガラス・鏡（段階3）

実装状況は6区分で記す。偽装しない。

| 機能 | 状態 | 備考 |
|---|---|---|
| 水の法線波（うねり＋さざ波、流れ向き/速さ） | IMPLEMENTED | 手続きノイズ法線 |
| 水の平面反射（空・太陽・建物） | IMPLEMENTED | 反射カメラで再描画。1フレーム1平面。解像度 0/256/512/1024 で切れる |
| 水・ガラスの屈折 | PARTIAL | 画面内シーン色の歪みサンプル。画面外は屈折しない |
| 深さの色 | PARTIAL | 岸距離（uv端）プロキシ。シーンデプステクスチャは未使用 |
| 岸の泡 | PARTIAL | uv端からの距離プロキシ。任意形状の岸検出は未実装 |
| 太陽の光の道 | IMPLEMENTED | 反射ベクトルと太陽方向の specular |
| 波紋 API / 雨波紋 | IMPLEMENTED | RippleField、最大8個をシェーダへ |
| コースティクス | EXPERIMENTAL | 代替パターン。本物の光輸送ではない |
| ガラス色・厚み | IMPLEMENTED | Beer-Lambert 風 |
| すりガラス | EXPERIMENTAL | 代替: 9タップぼかし |
| 水滴 | EXPERIMENTAL | 代替: 手続き法線パターン |
| 鏡の平面反射 | IMPLEMENTED | 解像度 256/512/1024/2048。斜め近平面クリッピングは NOT IMPLEMENTED（鏡の裏側の物が映り込む場合がある） |
| SSR | NOT IMPLEMENTED | 平面反射で代替。判断と測定は CHANGES.md |
| 透明ソート | IMPLEMENTED | renderOrder → 境界中心距離の遠い順 |

使い方: `new RealisticWater(scene, { size, height, water: { reflectionStrength: 0.85 } })`、
`createGlassMaterial({ ior: 1.5, thickness: 0.08 })` をメッシュの material に、
`createMirrorMesh(2, 3, { resolution: 1024 })` を scene に追加。
水・ガラス・鏡があるフレームだけ追加パスが走る（renderer.stats.surfacePasses）。
