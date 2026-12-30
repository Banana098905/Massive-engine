# 夕方の山岳湖 — MASSIVE ENGINE リアルタイム3Dデモ

想定URL: https://banana098905.github.io/Massive-engine/landscape/
`landscape/` フォルダごと GitHub Pages に置くだけで動きます（外部ライブラリ・CDN・外部画像・外部アセットなし。すべてプロシージャル生成）。

## ファイル
- `index.html` … 画面・HUD・OGPメタ
- `landscape.js` … シーン構築（地形・木・草・岩・ライト・ポスト・カメラ・操作）
- `shaders.js` … GLSL（空・湖・地形・木・草・岩）
- `terrain-core.js` … 高さ関数（ノイズ・湖盆・山脈・森密度）
- `massive-engine.js` … **本デモ用に小パッチを当てた** MASSIVE ENGINE 3.0.0
- `ogp.png` … 1200×630（`?ogp=1` の構図）

## 操作
- ドラッグ: 視点回転 / ホイール・ピンチ: ズーム(FOV) / WASD・矢印: 移動 / 下部スライダー: 夕方→日没後・霧の量・水の細波 / 「シネマティック」: ゆっくりした自動カメラ ON/OFF（ドラッグで自動OFF）
- `?video=1` HUD非表示＋12秒カメラ（湖面近くから前進・上昇、急な回転なし）。`&caption=1` で最後にURL表示
- `?ogp=1` HUD非表示・静止構図
- `?q=low|mid|high|ultra` 品質固定（既定: スマホ low / PC high。ultra は地形・木・草の密度と反射レイマーチ段数・影解像度を上げた任意設定）。`?cam=x,y,z,yaw,pitch[,fov]` デバッグ用カメラ

## 使った MASSIVE ENGINE の機能
`create`（postProcessing, adaptiveQuality）、`Geometry`（独自生成＋computeNormals）、`Material`、`Texture`（データテクスチャ）、`Mesh`、`InstancedMesh`（チャンク別カリング・`addLOD`・`maxDistance`）、`AmbientLight` / `DirectionalLight`（影つき）、`engine.addUpdate`、`PostProcessPipeline.registerShader`（ブルーム・太陽グロー・FXAA・色調・ビネット）、`adaptiveQuality`。

使わなかった機能: `FogSystem` / `SkySystem` / `WaterSystem` / `TerrainGenerator`。理由: Fogは太陽方向の散乱色が出せず、Sky/Waterは雲・反射・フレネルが未実装（docs/LIMITATIONS.md 記載）。代わりに独自シェーダーで実装。

## エンジン本体の変更（理由と変更箇所）
`massive-engine.js` の `Material` に任意GLSLフック `custom: {common, fcommon, vertex, fragment, uniforms}` を追加。理由: 標準マテリアルは独自シェーダー不可で、湖の反射・空・雲・空気遠近を実現できないため。変更箇所: `Material` コンストラクタ、`vertexSource`/`fragmentSource`（フック挿入）、`_flagsFor`（プログラムキー）、`_setMaterial`（uniform送信）。`custom` 未指定のマテリアルの挙動は変わりません。

## 2026-12-30 改良（R1〜R12＋水改良の知見を独自シェーダへ移植）
エンジン本体と `massive-engine.js` バンドルは無変更。風景の独自シェーダ側だけを良くした。
- 水: 流れ方向を中心に集めた方向性細波（距離で帯域制限し、消えた細波は斜面分散として反射の縦ぼかしへ）、GGX的な太陽の光の道（粗さで広がって弱まる）、岸際フェード＋寄せては返す泡の帯、浅瀬の散乱（太陽側で透ける）、波長別の吸収（赤から消える）。
- 空: Rayleigh/Mie近似の散乱（太陽高度で色が変わる）、夕焼け帯、反対側の地球影＋ビーナスベルト、日没後の星、雲の縁の光（シルバーライニング）と雲底の陰。
- 霧: 解析的な高度霧＋湖面近くの霧層＋太陽方向の前方散乱。霧は単一の `applyFog` のみで二重にしていない。HUDの「霧」で量を調整できる。
- 地形・岩・木・草: 岸の濡れ（暗く艶）、雪のきらめき、岩上面の雪、草・木の逆光透過を少し強化。法線細部の距離フェードは維持。
- ポスト: ACES寄りのトーンカーブ、ブルームのソフトニー閾値。色収差は入れず、FXAA維持（TAAなし）。
- HUDに「霧」「細波」スライダーを追加（タッチ44px目安）。`?q=ultra` を追加。script の版クエリ `?v=20261230h` でキャッシュ混在を防ぐ。
- 検証: JS構文 `node --check`、使用API機械走査（欠落0）、シェーダ断片9件を Mesa（llvmpipe、#version 330 core 相当へ包んで）実コンパイル全合格、エンジン `npm test` 775 pass / 1 skip / 0 fail。**実描画・実GPU・スマホ実機は未確認**（見た目の最終判断は実画面）。

## 追加した描画技術
ノイズ高さ場（湖盆・山脈・太陽方向の谷・半島）／高度・斜度・森密度での地表ブレンド／湖: フレネル・波法線（距離で帯域制限）・ハイトマップのレイマーチによる山の反射・太陽の光の筋／空: 勾配・雲・太陽円盤／距離＋高さ霧＋太陽方向の散乱／針葉樹（幹＋多層の垂れ枝、LOD3段、風）／草（風で揺れる、逆光の透過）／岩（二十面体＋ノイズ＋平面カット、苔・ひび・濡れ）／ポスト処理。

## 確認状況（正直な報告）
- 確認環境: **Chromium（Playwright）+ SwiftShader（ソフトウェア描画）のみ**。800×450 / 1200×630 / 360×640 のスクリーンショット、コンソールエラー0、動画モード0秒・12秒フレームを確認。
- **FPSは未計測**（SwiftShaderの値は実機性能を表さない）。デスクトップ60fps・スマホ30fpsの目標は**未確認**。最大描画は約150万三角形（high）。スマホ向けに low（影オフ・密度減・反射ステップ減・pixelRatio 1.5）と adaptiveQuality を入れたが実機未検証。
- 実GPU、Firefox、Safari、実スマホ、WebGPU: 未検証・未対応（エンジンがWebGL2のみ）。
- 12秒動画の実録画は未実施（カメラ経路のみ確認）。視点回転は左右±110°に制限（後ろ向きは逆光側の森と草が暗く沈むため。±95°はスクリーンショットで確認）。
- 妥協: 近景の水中は不透明、木の反射なし、雲は2D層、影は先頭の方向光1灯・半径120m。
