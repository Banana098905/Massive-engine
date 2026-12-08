# GitHub Pages 公開手順

このフォルダは、リポジトリ直下へそのまま入れて公開できる構成です。

## 既存リポジトリへ入れる場合

1. ZIPを展開する。
2. 展開した中身をリポジトリ直下へコピーする（フォルダごとではなく、中身を入れる）。
3. `index.html`、`liquid/`、`.nojekyll`、`assets/`、`dist/` がリポジトリ直下にあることを確認する。
4. コミットして `main` ブランチへpushする。
5. GitHubの **Settings → Pages → Build and deployment** で、Sourceを **Deploy from a branch**、Branchを **main / (root)** にして保存する。
6. 数分後、公開URLを開く。トップページが表示され、そこから各デモへ移動できれば成功。

## URL構成

- トップページ: `/`（右側のFloating Liquidカード内で、奥行きのある3D歯車が回転）
- 液体デモ: `/liquid/`
- 物理デモ: `/examples/physics-demo.html`
- オープンワールド: `/examples/open-world-demo.html`
- 地形編集: `/examples/terrain-edit-demo.html`
- WebGPU: `/examples/webgpu-demo.html`
- API: `/docs/API.md`

投稿では、紹介したいデモやページのURLを直接貼る。トップページの各カードにもURLコピーボタンがある。

## 液体デモの動作

- WebGPU対応環境: WebGPUバックエンドで描画
- WebGPU非対応・初期化失敗環境: 新しいcanvasでWebGL2へ自動フォールバック
- 何もない空間に浮かぶ水をドラッグ: 波紋
- 球を落とす: 着水で波紋と水しぶき
- 視点を回す: OrbitControlsへ切り替え

## ローカル確認

```bash
node tools/serve.mjs 8080
```

`http://localhost:8080/` を開く。ES Modulesを使うため `file://` では開かない。

## 注意

- `dist/` は公開に必要なので、`.gitignore` で除外しない。
- ライセンスは未設定（`UNLICENSED`）。第三者に利用を許可する場合は、所有者がライセンスを選んで `LICENSE` を追加する。
- WebGPUの実GPU確認は未検証。公開後は実機ブラウザで表示とFPSを確認する。
