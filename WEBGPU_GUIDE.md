# WEBGPU GUIDE

最終更新: P2 WebGPU Backend
対象: `src/render/backends/webgpu.js`, `webgpu-shaders.js`, `tests/browser/run-webgpu.mjs`

## 1. 現在の状態

| 項目 | 状態 |
|---|---|
| WebGPU バックエンド | **実装済み**（基本フォワード描画） |
| 実 GPU での確認 | **未検証**（確認は Chromium ヘッドレス + SwiftShader アダプタのみ） |
| WebGL2 バックエンド | 従来どおり。WebGPU と併存 |
| Native GPU バックエンド | **未実装**（予約） |
| 影・ポストプロセス・GPU スキニング・モーフ・ライン描画 | **未実装**（v1） |
| コンピュートパイプライン | **未実装**（構造と能力分類のみ） |

実 GPU での見た目・性能は未確認です。SwiftShader の WebGPU はソフトウェア実装で、実 GPU の性能値ではありません。

## 2. ブラウザ要件

- WebGPU API を持つブラウザ（`navigator.gpu`）。**セキュアコンテキスト**（https または localhost）が必要。
- `requestAdapter()` がアダプタを返し、`requestDevice()` が成功すること。API があってもアダプタが無い場合があります（例: ヘッドレスで `--enable-unsafe-webgpu` が無い）。
- このリポジトリの確認環境: Chromium（Playwright）+ `--enable-unsafe-webgpu`（SwiftShader アダプタ）。

API の有無とバックエンドの初期化可否は別物です:

```js
navigator.gpu;                                  // API があるか
engine.backendManager.capabilities.environment.webgpuApi;  // 同上
await engine.initializeAsync();                  // adapter/device 取得に成功するか
```

## 3. 使い方

```js
const engine = new MassiveEngine.Engine({ canvas, backend: 'webgpu' });
await engine.initializeAsync();          // 必須（非同期）
engine.addDefaultLights();
engine.addBox({ color: 0xff8040 });
engine.camera.setPosition(3, 3, 6);
engine.camera.lookAt(0, 0, 0);
// autoStart なら初期化後に自動でループ開始
```

- `initializeAsync()` を呼ぶまで描画は始まりません（`start()` は開始を予約）。
- `renderOnce()` を初期化前に呼ぶと `E_BACKEND_NOT_READY`。
- 読み戻しは非同期: `await engine.captureAsync()`。同期 `capture()` は `E_BACKEND_UNSUPPORTED`。

### 明示的な選択とフォールバック

```js
new Engine({ canvas, backend: 'auto' });                         // 既定: WebGL2 優先（後方互換）
new Engine({ canvas, backendPreference: ['webgpu', 'webgl2'] }); // WebGPU 優先
new Engine({ canvas, backend: 'webgpu' });                       // WebGPU 必須（無ければエラー）
new Engine({ canvas, backend: 'webgpu', allowBackendFallback: true }); // 明示許可時のみ WebGL2
new Engine({ canvas, backend: 'native' });                       // E_BACKEND_UNAVAILABLE（未実装）
new Engine({ canvas, backend: 'metal' });                        // E_BACKEND_INVALID
```

`auto` の既定優先順は `['webgl2','webgpu','native']` です。WebGPU を優先するには `backendPreference` を指定するか `backend:'webgpu'` を明示してください。`navigator.gpu` があっても WebGL2 を WebGPU と偽装することはありません。

## 4. 実装済みの描画機能（v1）

- クリア（シーン背景色）、三角形・インデックス付きジオメトリ
- 深度テスト/深度書き込み（`depth24plus`）
- モデル/ビュー/射影行列、複数オブジェクト
- Blinn-Phong 風ライティング: 環境光・方向光（最大 2）・点光源（最大 8、距離減衰）
- テクスチャマッピング（`rgba8unorm`、リニア/ニーアレスト、ラップ、`flipY`）
- マテリアル: 色・不透明度・発光・スペキュラ/シャイニネス・unlit・`alphaTest`・通常/加算合成・両面/裏面カリング・depthTest/depthWrite
- 頂点カラー（`COLOR_0` 相当）
- InstancedMesh（全インスタンスを 1 ドローで描画）
- フォグ（距離ベース）
- リサイズ、フレームループ、`engine.getStats()` の統計
- オフスクリーン描画 → スワップチェーンへブリット（読み戻しと将来のポストプロセス用）

## 5. 未対応・制限（v1）

- 影（シャドウマップ）、カスケードシャドウ
- ポストプロセス、HDR/トーンマッピング
- GPU スキニング、モーフ、ボーン、デカール
- ライン描画（`Geometry.mode = 'lines'` はスキップ）
- チャンク単位の LOD・フラスタムカリング（InstancedMesh は全体描画。通常メッシュはフラスタムカリングあり）
- ミップマップ生成、sRGB テクスチャ、圧縮テクスチャ
- コンピュートパイプライン、ストレージバッファの公開 API
- デバイスロストからの自動復帰（検出して停止・通知するのみ）
- 実行中のバックエンド切り替え（エンジン再初期化が必要）

## 6. WGSL

- WGSL は GLSL と**別管理**です（`src/render/backends/webgpu-shaders.js`）。既存 GLSL を WGSL として扱いません。
- 生成関数: `wgslModule(flags)`, `wgslVertex(flags)`, `wgslFragment()`。`flags` は `{ instanced, uv, vcolor }`。
- バインド: group0=Frame uniform、group1=Object uniform（dynamic offset）、group2=Sampler + Texture。
- コンパイル検証:
  ```js
  await engine.renderer.validateShader(wgslSource, { label: 'my-shader' });
  // 失敗時: MassiveEngineError code 'E_WGSL'、メッセージに「行:列 内容」
  ```
- パイプラインのキャッシュキーはシェーダ構成・ブレンド・カリング・深度状態の組合せです。

## 7. リソース管理

WebGL2 と同じ共通 API:

```js
const buf = engine.renderer.createBuffer({ data: new Float32Array([...]), usage: 'vertex' });
const tex = engine.renderer.createTexture({ width: 256, height: 256, data: rgba });
const sh  = engine.renderer.createShader({ code: wgsl });
const rt  = engine.renderer.createRenderTarget({ width: 512, height: 512 });
buf.dispose(); // 冪等。backend.dispose() でも一括解放
```

- `ResourceRegistry` が生存数・バイト数を追跡。二重解放はしません。
- デバイスロスト時は `resource.valid === false` になります。WebGPU のハンドルは復元できないため、自動再生成はしません（再生成可能なのはエンジン内部の描画リソースだけです）。
- Vertex/Index バッファに `data` を渡す場合、内部的に `COPY_DST` を付加します。

## 8. デバイスロスト

`GPUDevice.lost` を監視し、`lost = true`・描画停止・`onDeviceLost(info)` 通知・Registry の無効化を行います。`Engine` は `devicelost` イベントを出してループを止めます。復帰するには新しい Engine を作成してください。

## 9. テスト

| 種類 | コマンド | 内容 |
|---|---|---|
| モック（実 GPU ではない） | `npm test`（`tests/unit/webgpu-backend.test.js`） | 初期化・能力・リソース解放・WGSL エラー・RenderPass エンコード・デバイスロスト |
| 実ブラウザ E2E | `node tests/browser/run-webgpu.mjs` | 実際の WebGPU アダプタで複数オブジェクト・深度・テクスチャ・ライティング・インスタンス・WebGL2 併存・dispose |
| WebGL2 回帰 | `node tests/browser/run.mjs` | 既存スイート |

モックテストの成功は実 GPU の動作確認ではありません。E2E は SwiftShader（または Metal）アダプタで実行され、実 GPU の性能確認ではありません。

## 10. デモ

`examples/webgpu-demo.html`（`node tools/serve.mjs 8080` → `http://localhost:8080/examples/webgpu-demo.html`）:
- 三角形 / 複数オブジェクト / テクスチャ / ライティング の 4 シーン
- WebGPU と WebGL2 を左右に並べて比較
- 使用バックエンド、GPU 情報（取得できた場合のみ）、解像度、ドローコール、三角形数、フレーム時間、バックエンド機能を表示

WebGPU が無い環境では WebGL2 側だけが動作し、理由を表示します。
