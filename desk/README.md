# DESK CORNER — 机の上のいじれる3Dコーナー

MASSIVE ENGINE 3.0 だけで動く（Three.js等の外部ライブラリなし）単体ページです。

## 置き方
`desk/` フォルダごと GitHub Pages のリポジトリに入れてください（例: `https://banana098905.github.io/Massive-engine/desk/`）。

| ファイル | 内容 |
|---|---|
| `index.html` | 本体（シーン・操作・OGP） |
| `massive-engine.min.js` | エンジン本体（3.0.0 の dist をそのまま同梱） |
| `ogp.png` | OGP画像 1200×630（実際のシーンを撮影して作成） |

## OGPのURLを変える場合
`index.html` の先頭付近、次の4か所の `https://banana098905.github.io/Massive-engine/desk/` を実際の公開URLに置き換えます。
`canonical` / `og:url` / `og:image` / `twitter:image`（OGPのURLは絶対URLが必須です）。

## 操作
- ドラッグ: 視点 / ホイール: ズーム
- トグルスイッチ(LAMP/FAN/NEON/ARM)・カラーボタン・赤いボタンのカバー: クリック
- DIMMERノブ・FAN SPEEDスライダー・ハンドスピナー: ドラッグ
- トイガン: ドラッグで狙う → クリックで発射（ARMがONのときのみ）
- キー: Space=発射 / R=的を積み直す / M=サウンド / V=視点リセット / 1〜4=スイッチ

## OGP画像の撮り直し
`index.html?ogp=1` を 1200×630 で開くとHUDが消え、自動で数発撃つ撮影モードになります。

## 改良版の追加要素
- トイガンの弾道ガイド
- ブロックを崩した数と発射数のスコア表示、全崩し時の演出
- 操作対象に合わせたヒント表示
- スマホ縦画面向けのカメラ距離・HUD配置・描画負荷調整
- 対応端末での振動フィードバック
- 共有ボタン（Web Share API、非対応時はURLコピー）
