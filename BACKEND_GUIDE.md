> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# Backend Guide（バックエンドの使い方・追加手順）

最終更新: P1 Renderer Architecture
対象: `src/render/`

## 1. 使う

### 既定（auto）
```js
const engine = new MassiveEngine.Engine({ canvas });
engine.backendName;              // 'webgl2'
```

### 明示
```js
new MassiveEngine.Engine({ canvas, backend: 'webgl2' });
```

### WebGPU（非同期初期化）
```js
const engine = new MassiveEngine.Engine({ canvas, backend: 'webgpu' });
await engine.initializeAsync();   // adapter/device 取得。無ければ reject
```
`navigator.gpu` が無ければ構築時に `E_WEBGPU_UNAVAILABLE`。API はあってもアダプタが取れなければ `initializeAsync()` が `E_WEBGPU_ADAPTER` で reject します。WebGL2 へのフォールバックは `allowBackendFallback: true` の明示時のみ。

### 未実装・不正なバックエンド
```js
new MassiveEngine.Engine({ canvas, backend: 'native' });  // E_BACKEND_UNAVAILABLE（未実装）
new MassiveEngine.Engine({ canvas, backend: 'metal' });   // E_BACKEND_INVALID
```

**フォールバックは明示許可があるときだけ**です。`auto` の既定優先順は `['webgl2','webgpu','native']` で、`backendPreference` により変更できます。

## 2. 状態を見る

```js
engine.backendManager.list();
// [{ name:'webgl2', implemented:true, available:true, status:'available', selected:true, ... },
//  { name:'webgpu', implemented:true, available:true/false, status:'available'|'unavailable', ... },
//  { name:'native', implemented:false, status:'not-implemented', ... }]

engine.backendManager.capabilities.environment;
// { webgpuApi: true/false, webgpuBackend: false, webgl2Backend: true, nativeBackend: false, ... }
```

`webgpuApi` はブラウザ API の有無、`webgpuBackend` は「現在 WebGPU バックエンドを使っているか」です。`backends` 配列の `implemented` は実装の有無、`available` はその環境で生成可能か（API があるか）を表します。混同しないでください。

## 3. リソースを作る

描画用の内部リソースとは別に、ユーザー/拡張が明示的に GPU リソースを作れます。

```js
const buf = engine.renderer.createBuffer({ data: new Float32Array([...]), usage: 'static' });
const tex = engine.renderer.createTexture({ width: 256, height: 256, data: pixels, wrapS: 'repeat', generateMipmaps: true });
const prog = engine.renderer.createProgram({ vertexSource, fragmentSource });
const rt  = engine.renderer.createRenderTarget({ width: 512, height: 512, depth: true });

buf.dispose();                      // 冪等
engine.renderer.statistics.resources; // 残り
```

すべて `WebGL2Backend.dispose()` でも解放されます。

## 4. バックエンドを追加する

### 4.1 実装
```js
import { RendererBackend } from './interface.js';

export class MyBackend extends RendererBackend {
  static backendName = 'my-backend';
  static implemented = true;
  initialize(ctx) { /* ... */ return super.initialize(ctx); }
  dispose() { /* ... */ super.dispose(); }
  beginFrame(f) { return super.beginFrame(f); }
  endFrame() { return super.endFrame(); }
  render(scene, camera, ctx) { /* 描画 */ return true; }
  resize(w, h, dpr) { /* ... */ return { width: w, height: h }; }
  createBuffer(d) { /* ... */ }
  createTexture(d) { /* ... */ }
  createShader(d) { /* ... */ }
  createRenderTarget(d) { /* ... */ }
  get capabilities() { return { backend: 'my-backend', limits: {}, extensions: {}, features: { core: {}, enhanced: {}, optional: {} }, tiers: { core: [], enhanced: [], optional: [] } }; }
  get statistics() { return { backend: 'my-backend' }; }
}
```

### 4.2 登録
```js
const manager = engine.backendManager;
manager.register('my-backend', (canvas, options) => new MyBackend(canvas, options), {
  implemented: true,
  description: 'My GPU backend',
  probe: () => true,        // 利用可能か（省略時はファクトリがあれば可）
});
```
`auto` の選択順は既定で `webgl2 → webgpu → native`（`backendPreference` で変更可能）です。新しい名前を auto の候補にしたい場合は `BackendManager` の `preference` に追加するか、`create({ backend:'my-backend' })` で明示してください。

### 4.3 フォールバック
`create({ backend:'my-backend', allowFallback:true })` は利用不可時に、利用可能な既存バックエンドへ切り替え、`fallback` イベントを出します。

## 5. 契約とエラー

| エラー | 意味 |
|---|---|
| `E_BACKEND_UNAVAILABLE` | バックエンドが未実装、またはこの環境で利用不可（フォールバック未許可） |
| `E_BACKEND_INVALID` | 未知のバックエンド名 |
| `E_BACKEND_STATE` | 初期化済みで別バックエンドを要求、`beginFrame` の二重呼び出し等 |
| `E_BACKEND_UNSUPPORTED` | そのバックエンドが未対応のメソッド |
| `E_CONTEXT_LOST` | GPU コンテキスト消失中のリソース操作 |
| `E_GPU_RESOURCE` / `E_SHADER` / `E_RENDER_TARGET` | 生成失敗 |

`assertRendererBackend(instance)` が必須メソッド・プロパティを検証します。バックエンドは `initialize()` を冪等にし、`dispose()` で保有リソースをすべて解放してください。

## 6. テスト

- 単体: `tests/unit/renderer-architecture.test.js`（インターフェース・選択・未実装エラー・不正名・能力検出・リソース解放）
- ブラウザ: `tests/browser/run.mjs --only "Renderer:"`（実 WebGL2 でのインターフェース・能力・リソース生成/解放、auto 選択、未実装エラー）

新しいバックエンドを追加したら、同じテストをバックエンド別に実行してください。

## 7. 現状

- WebGL2: 実装済み（`WebGL2Backend`）
- WebGPU: **実装済み（基本描画 v1）**（`WebGPUBackend`）。影・ポストプロセス・GPU スキニング等は未対応。実 GPU は未検証
- Native GPU: 未実装（予約のみ）

WebGPU の初期化・対応状況・制限は [WEBGPU_GUIDE.md](WEBGPU_GUIDE.md)。
