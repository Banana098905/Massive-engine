> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# WEBGPU GUIDE

最終更新: P3-A Compute Core
対象: `src/render/backends/webgpu.js`, `webgpu-shaders.js`, `src/render/compute.js`, `tests/browser/run-webgpu.mjs`, `tests/browser/run-compute.mjs`

## 1. 現在の状態

| 項目 | 状態 |
|---|---|
| WebGPU バックエンド | **実装済み**（基本フォワード描画） |
| 実 GPU での確認 | **Apple M2 / Metal（`apple/metal-3`）で確認済み**（P2.1 / P3-A）。他 GPU・他 OS は未検証 |
| WebGL2 バックエンド | 従来どおり。WebGPU と併存 |
| Native GPU バックエンド | **未実装**（予約） |
| 影・ポストプロセス・GPU スキニング・モーフ・ライン描画 | **未実装**（v1） |
| コンピュートパイプライン / ストレージバッファ | **実装済み**（P3-A Compute Core。WebGL2 は非対応） |
| GPU Particle System | **実装済み**（P3-B。Compute 更新 + インスタンシング描画。WebGL2 は非対応） |
| GPU Frustum Culling | **実装済み**（P3-C。Compute 判定 + Indirect Draw。WebGL2 は CPU へ） |
| GPU Skinning | **実装済み**（P3-D。頂点 LBS を Compute。WebGL2 は CPU Skinning） |
| GPU Compute Integration | **実装済み**（P3-E。Particle + Culling + Skinning の同一 Scene 共存） |
| GPU Driven Rendering | **実装済み**（P4-C。GPU で LOD/Culling/Command 生成 → Indirect Draw） |
| Advanced Rendering Integration | **実装済み**（P4-D。`engine.advanced` で統合設定・能力・統計） |
| GPU Physics Architecture | **実装済み**（P5-A。`engine.gpuPhysics`。WebGL2 は CPU ミラー） |
| GPU Rigid Body Simulation | **実装済み**（P5-B。GPU 積分 + CPU Collision/Constraint の Hybrid） |
| Occlusion Culling / HZB | **実装済み**（P4-A。GPU HZB + Occlusion。WebGL2 は `off`） |
| Meshlet / Cluster Culling | **実装済み**（P4-B。Compute + Meshlet Render。WebGL2 は通常 Mesh へ） |

性能は未計測です。SwiftShader の WebGPU はソフトウェア実装で、実 GPU の性能値ではありません。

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
- GPU Particle の間接描画・透明ソート・衝突・外力場（基本の GPU Particle は P3-B で実装済み。`GPU_PARTICLE_ARCHITECTURE.md`）
- GPU Culling の LOD / Meshlet / Cluster / 間接 dispatch（Frustum Culling は P3-C、Occlusion / HZB は P4-A で実装済み。`GPU_CULLING_ARCHITECTURE.md`, `OCCLUSION_CULLING_ARCHITECTURE.md`）
- Occlusion の Depth prepass（同フレーム HZB）、通常 Mesh への適用、Reversed-Z GPU 対応
- Meshlet の 50K/100K 規模、Cluster 単位 LOD、HLOD、Meshlet + GPU Skinning 同時適用（基本の Meshlet Culling は P4-B で実装済み）
- GPU Skinning の Tangent・厳密な逆転置法線・動的 bounds（基本の GPU Skinning は P3-D で実装済み。`GPU_SKINNING_ARCHITECTURE.md`）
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
| モック（実 GPU ではない） | `npm test`（`tests/unit/webgpu-backend.test.js`, `tests/unit/compute-core.test.js`） | 初期化・能力・リソース解放・WGSL エラー・RenderPass エンコード・デバイスロスト・Compute の検証/キャッシュ/参照カウント |
| 実ブラウザ E2E（描画） | `node tests/browser/run-webgpu.mjs` | 実際の WebGPU アダプタで複数オブジェクト・深度・テクスチャ・ライティング・インスタンス・WebGL2 併存・dispose |
| 実ブラウザ E2E（Compute） | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-compute.mjs` | 実 GPU で dispatch → readback を JS 参照と比較。Resize/Copy、入力検証、WebGL2 非対応、Device Lost、デモ |
| 実ブラウザ E2E（Particle） | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-particles.mjs` | GPU Spawn の JS ミラー一致、位置/速度/寿命、リサイクル、決定性、描画、6 プリセット、WebGL2 非対応、Device Lost、デモ |
| Particle Benchmark | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-particle-bench.mjs` | CPU 参照 vs GPU。timestamp-query があれば GPU 時間も記録 |
| 実ブラウザ E2E（Culling） | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-culling.mjs` | GPU/CPU 可視数一致、Indirect Draw、モード切替、WebGL2 フォールバック、デモ |
| Culling Benchmark | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-culling-bench.mjs` | Disabled / CPU / GPU の比較 |
| 実ブラウザ E2E（Skinning） | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-skinning.mjs` | CPU/GPU パリティ、Animator、Renderer、Culling 併用、複数キャラ、WebGL2、デモ A/B |
| Skinning Benchmark | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-skinning-bench.mjs` | CPU vs GPU（timestamp-query） |
| GPU Integration E2E | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-integration.mjs` | Particle + Culling + Skinning 共存、リソース破棄、Device Lost、WebGL2、API 共存 |
| GPU Driven E2E | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-gpu-driven.mjs` | Command 生成、Indirect Draw、LOD、HZB、Overflow、動的更新、Device Lost、WebGL2、解放、デモ |
| Final QA E2E | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-final-qa.mjs` | Advanced Lab 統合、トグル伝播、300 フレーム、Resize/Camera、Device Lost、WebGL2 |
| GPU Physics E2E | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-gpu-physics.mjs` | GPU/CPU 積分一致、instance 出力、Buffer 再利用、Device Lost、WebGL2、デモ |
| GPU Rigid Body E2E | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-gpu-rigid-body.mjs` | Hybrid 落下、Constraint、Renderer、body 管理、WebGL2 |
| Rigid Body Benchmark | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-rigid-body-bench.mjs` | 100〜50,000 body、GPU Hybrid vs CPU |
| GPU Driven Benchmark | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-gpu-driven-bench.mjs` | 1K〜100K Object、通常描画 / GPU Driven / Occlusion |
| GPU Occlusion E2E | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-occlusion.mjs` | HZB 生成、Occlusion ON/OFF、Frustum OFF、カメラ移動、Resize、WebGL2、デモ |
| Occlusion Benchmark | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-occlusion-bench.mjs` | OFF / Frustum / Frustum+HZB、CPU HZB 比較 |
| GPU Meshlet E2E | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-meshlets.mjs` | GPU/CPU 可視一致、Cone、HZB、LOD、共存、WebGL2、解放、デモ |
| Meshlet Benchmark | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-meshlet-bench.mjs` | 通常描画 / Meshlet / Meshlet+HZB |
| WebGL2 回帰 | `node tests/browser/run.mjs` | 既存スイート |

モックテストの成功は実 GPU の動作確認ではありません。E2E のレポートには `adapterMode`（`metal` / `swiftshader`）が記録され、実 GPU とソフトウェア実装を区別できます。性能測定ではありません。

## 10. デモ

`examples/webgpu-demo.html`（`node tools/serve.mjs 8080` → `http://localhost:8080/examples/webgpu-demo.html`）:
- 三角形 / 複数オブジェクト / テクスチャ / ライティング の 4 シーン
- WebGPU と WebGL2 を左右に並べて比較
- 使用バックエンド、GPU 情報（取得できた場合のみ）、解像度、ドローコール、三角形数、フレーム時間、バックエンド機能を表示

WebGPU が無い環境では WebGL2 側だけが動作し、理由を表示します。

- `examples/gpu-particle-demo.html` — GPU Particle Lab（P3-B。Count / Rate / Gravity / Speed / Lifetime / Size / Color / Play-Pause / Reset / Preset）
- `bench/particles.html` — CPU 参照 vs GPU Particle のベンチマーク（`tests/browser/run-particle-bench.mjs`）
- `examples/gpu-culling-demo.html` — GPU Culling Lab（P3-C。モード / オブジェクト数 / 境界表示 / カメラ / 統計）
- `bench/culling.html` — Disabled / CPU / GPU Culling のベンチマーク（`tests/browser/run-culling-bench.mjs`）
- `examples/gpu-skinning-demo.html` / `gpu-skinning-multi-demo.html` — GPU Skinning Lab と複数キャラ + Culling（P3-D）
- `bench/skinning.html` — CPU vs GPU Skinning のベンチマーク（`tests/browser/run-skinning-bench.mjs`）
- `examples/gpu-compute-integration-demo.html` — Particle + Culling + Skinning を同一 Scene で動かす統合デモ（P3-E）
- `examples/occlusion-culling-demo.html` — Occlusion Culling Lab（P4-A。Occlusion/Frustum ON/OFF、CPU/GPU/AUTO、HZB 時間）
- `bench/occlusion.html` — Occlusion の CPU/GPU 比較ベンチマーク（`tests/browser/run-occlusion-bench.mjs`）
- `examples/gpu-physics-lab.html` — GPU Physics Architecture Lab（P5-A。GPU/CPU 切替・固定ステップ・統計）
- `examples/advanced-rendering-lab.html` — Advanced Rendering Lab（P4-D。全機能トグルと実測統計）
- `examples/gpu-driven-rendering-demo.html` — GPU Driven Rendering Lab（P4-C。機能トグルと実測統計）
- `bench/gpu-driven.html` — GPU Driven のベンチマーク（`tests/browser/run-gpu-driven-bench.mjs`）
- `examples/meshlet-culling-demo.html` — Meshlet / Cluster Culling Lab（P4-B。境界・Cone・LOD・可視/不可視の表示）
- `bench/meshlets.html` — Meshlet / Cluster Culling のベンチマーク（`tests/browser/run-meshlet-bench.mjs`）

## 11. 実 GPU 検証（P2.1 / P3-A / P3-B）
- 環境: macOS 26.7.2 / Apple M2 (10-core GPU) / Metal 4 / Chromium headless / Playwright 1.65.2。
- 描画: `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-webgpu.mjs` → **9 PASS / 0 FAIL**。adapter は `apple/metal-3`（実 GPU）、maxTexture 8192。
- Compute: `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-compute.mjs` → **9 PASS / 0 FAIL**（dispatch → readback、Resize/Copy、入力検証、WebGL2 非対応、Device Lost、デモ）。詳細は `COMPUTE_CORE_TEST_REPORT.md`。
- Particle: `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-particles.mjs` → **11 PASS / 0 FAIL**（Spawn ミラー一致、更新、リサイクル、決定性、描画、プリセット、WebGL2 非対応、解放、Device Lost、デモ）。詳細は `TEST_REPORT.md` と `GPU_PARTICLE_BENCHMARKS.md`。
- Culling: `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-culling.mjs` → **7 PASS / 0 FAIL**（GPU/CPU 可視数一致、Indirect Draw、モード別描画、リソース解放、WebGL2 フォールバック、デモ）。詳細は `GPU_CULLING_BENCHMARKS.md`。
- Meshlet: `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-meshlets.mjs` → **8 PASS / 0 FAIL**（GPU/CPU 可視一致、Cone、HZB、LOD、共存、WebGL2、解放、デモ）。詳細は `MESHLET_BENCHMARKS.md`。
- Skinning: `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-skinning.mjs` → **9 PASS / 0 FAIL**（CPU/GPU パリティ、Animator、Renderer、Culling 併用、複数キャラ、WebGL2、リソース解放、デモ A/B）。詳細は `GPU_SKINNING_BENCHMARKS.md`。
- 確認範囲: 初期化、複数オブジェクト、深度、テクスチャ、ライティング、インスタンシング、WebGL2 併存、優先順位、dispose、デモ、Compute Core。
- 未検証: 性能測定、影/ポストプロセス等の未実装機能、Windows/Linux GPU、Firefox/Safari。
