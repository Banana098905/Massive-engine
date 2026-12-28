> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# Renderer Architecture（P1）

最終更新: P1 Renderer Architecture 作業時点
対象: `src/render/`、`src/renderer.js`、`src/engine.js`

## 1. 目的

現在の **WebGL2 レンダラーを維持したまま**、WebGPU / Native GPU バックエンドを差し替えられる共通構造を作る。P1 で WebGL2 を共通構造へ統合し、P2 で **WebGPU バックエンド（基本描画 v1）** を追加した。Native GPU は「予約・未実装」として明示的に管理する。WebGPU の詳細は [WEBGPU_GUIDE.md](WEBGPU_GUIDE.md)。

## 2. レイヤー

```
MassiveEngine (公開名前空間)
  └─ Engine (src/engine.js)
       ├─ BackendManager (src/render/backend-manager.js)   … 選択・生成・保持・破棄
       │    └─ Backend (現在は WebGL2Backend)
       │         └─ WebGL2Renderer (src/renderer.js)       … 既存の描画実装
       │              └─ WebGL2 GPU (canvas.getContext('webgl2'))
       └─ renderer = backend（既存コードとの互換エイリアス）
```

- `Engine.renderer` は従来どおり描画オブジェクトを指す（`WebGL2Backend` は `WebGL2Renderer` のサブクラスなので既存コードが動く）。
- `Engine.backendManager` が選択・能力・状態を管理する。
- `Engine.backendName` / `Engine.capabilities` で現在のバックエンドと能力を取得できる。

## 3. 共通インターフェース

`src/render/interface.js`:

| 種別 | 名前 | 説明 |
|---|---|---|
| 必須メソッド | `initialize(context)` | 冪等。2 回目は何もしない |
| | `dispose()` | 冪等。保有リソースを解放 |
| | `beginFrame(frame)` / `endFrame()` | フレーム境界。二重 begin は `E_BACKEND_STATE` |
| | `render(scene, camera, ctx)` | 1 フレーム描画 |
| | `resize(width, height, pixelRatio)` | キャンバスサイズとビューポート |
| | `createBuffer(desc)` | バッファ生成 |
| | `createTexture(desc)` | テクスチャ生成 |
| | `createShader(desc)` | シェーダ生成 |
| | `createRenderTarget(desc)` | フレームバッファ生成 |
| 任意 | `createProgram(desc)` / `readPixels()` / `uploadGeometry()` | バックエンドが対応する場合 |
| プロパティ | `capabilities` | 能力情報（後述） |
| | `statistics` | 描画統計 + リソース数 |

`assertRendererBackend(obj)` が必須メソッド・プロパティを検証します。`RendererBackend` を継承すれば未対応メソッドは `E_BACKEND_UNSUPPORTED` を投げる既定実装が入ります。

## 4. WebGL2 バックエンド

`src/render/backends/webgl2.js` の `WebGL2Backend extends WebGL2Renderer`:

- **描画**: `WebGL2Renderer` の実装をそのまま使用（`render()` を上書きしない）。既存の描画品質・ドローコール数は変わらない。
- **能力**: 生成時に 1 回だけ `detectWebGL2Capabilities(gl)` を実行し、`capabilities` に保持する（毎フレーム判定しない）。
- **リソース**: `createBuffer` / `createTexture` / `createShader` / `createProgram` / `createRenderTarget` を実装。すべて `ResourceRegistry` に登録され、`dispose()` で一括解放、`backend.dispose()` でも解放される。
- **統計**: `statistics` は既存 `stats` に `backend`, `resources`, `resourceBytes` を加えたもの。

## 5. バックエンド選択

`BackendManager.create({ backend, allowFallback })`:

| 指定 | 動作 |
|---|---|
| `auto`（既定） | 優先順（既定 `['webgl2','webgpu','native']`、`backendPreference` で変更）に「**実装済み かつ 生成可能**」なものを選ぶ |
| `webgl2` | WebGL2 を明示。利用不可なら `E_WEBGL2_UNAVAILABLE` / `E_BACKEND_UNAVAILABLE` |
| `webgpu` | WebGPU を明示。`navigator.gpu` が無ければ `E_WEBGPU_UNAVAILABLE`、アダプタ取得失敗は `initializeAsync()` が reject。`allowFallback:true` のときだけ別バックエンドへ（`fallback` イベント） |
| `native` | **未実装**。`E_BACKEND_UNAVAILABLE` |
| その他 | `E_BACKEND_INVALID` |

**WebGPU が利用できないときに WebGL2 を WebGPU として返すことはありません。** `navigator.gpu` が存在してもアダプタが取れなければ WebGPU 初期化は明確に失敗します。`auto` は既定で WebGL2 を優先します（後方互換）。WebGPU 優先は `backendPreference: ['webgpu','webgl2']` を指定します。

## 6. リソース抽象

`src/render/resources.js`:

- `BackendResource`（基底）: `handle`, `kind`, `bytes`, `disposed`, 冪等 `dispose()`。
- `BufferResource` / `TextureResource` / `ShaderResource` / `RenderTargetResource`: 種類ごとの薄いラッパー。
- `ResourceRegistry`: 生存リソースの追跡、バイト数、一括解放。

**共通化するもの**: ライフサイクル（生成・追跡・冪等解放・一括解放）、統計、エラー時の解放。
**バックエンド固有**: 実際の `gl.createBuffer` / `gl.deleteBuffer` 等。`release` コールバックとしてバックエンドが渡す。

Geometry / Material は既存の CPU 側クラス（`src/geometry.js` / `src/material.js`）をそのまま使い、GPU ハンドルは各オブジェクトの `_gpu` マップと `ResourceRegistry` の両方で管理する。過剰な抽象化はしていない。

## 7. Capability Detection

`src/render/capabilities.js`。詳細は [CAPABILITY_SYSTEM.md](CAPABILITY_SYSTEM.md)。

- `detectWebGL2Capabilities(gl)`: limits / extensions / features を実測。
- `detectEnvironmentCapabilities({webgl2, backend})`: WebGL2 の利用可否、WebGPU **API** の有無、現在のバックエンド（`webgl2Backend` / `webgpuBackend` / `nativeBackend`）を別々に報告。
- `detectWebGPUCapabilities(adapter, device, gpu, format)`: WebGPU の limits / features / adapter 情報。
- 3 段階分類: `core` / `enhanced` / `optional`。

## 8. Engine 統合

```js
const engine = new MassiveEngine.Engine({ canvas });       // auto → webgl2
engine.backendName;                                        // 'webgl2'
engine.capabilities.backend.limits.maxTextureSize;
engine.backendManager.list();                              // 各バックエンドの状態
engine.renderer.createBuffer({ data: new Float32Array([1,2,3]) });
```

既存コードは `engine.renderer` をそのまま使えます。`backend` オプションを指定しない限り従来と同じ WebGL2 が選ばれます。

## 9. 性能への配慮

- 能力検出はバックエンド生成時の 1 回だけ。
- バックエンド選択は初期化時のみ。描画ループ中に切り替えない。
- `render()` は継承した既存実装を直接呼ぶ。ラッパーによる毎フレームのオブジェクト生成はない。
- リソース生成はオンデマンドで、既存の GPU キャッシュを二重に作らない（描画用リソースは従来どおり `_gpu` マップ、ユーザー生成リソースは `ResourceRegistry`）。

## 10. 現在の状態

| バックエンド | 状態 |
|---|---|
| WebGL2 | **実装済み**（`WebGL2Backend`、既存描画を継承） |
| WebGPU | **実装済み（基本描画 v1）**。影・ポストプロセス・GPU スキニング・モーフ・ラインは未対応。確認は SwiftShader アダプタのみで実 GPU は未検証 |
| Native GPU | **未実装** |

## 11. WebGPU バックエンド（P2）

- `src/render/backends/webgpu.js`: `WebGPUBackend extends RendererBackend`。`initializeAsync()` で `navigator.gpu` → adapter → device → canvas context を取得する。
- `src/render/backends/webgpu-shaders.js`: GLSL とは別管理の WGSL テンプレート（頂点/フラグメント、インスタンス・UV・頂点カラーのバリエーション）。
- 描画はオフスクリーンのカラータゲットへ行い、スワップチェーンへブリットする（読み戻しと将来のポストプロセス用）。
- パイプライン・シェーダモジュール・バインドグループ・ジオメトリ/テクスチャの GPU 版をキャッシュする。
- 非同期初期化のため `Engine.initializeAsync()` を追加。既存の同期 API（WebGL2）はそのまま。
- デバイスロストは検出して描画を止め、`onDeviceLost` / Engine の `devicelost` イベントへ通知する（自動復帰なし）。

詳細と制限は [WEBGPU_GUIDE.md](WEBGPU_GUIDE.md)、バックエンド追加手順は [BACKEND_GUIDE.md](BACKEND_GUIDE.md)。
