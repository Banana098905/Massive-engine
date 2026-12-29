# PHASE A 現状分析 — Backend / API互換 / テスト・品質基盤 / パフォーマンス・品質設定

- 対象: `~/workspace/proactivity/engine-improve-2026-12-28`（実験場 Massive-engine の先行版、git なし）。`Banana098905/3D` は対象外・未変更。
- 調査日: 2026-12-29。実コード（`src/render/`、`src/engine.js`、`src/index.js`、`src/quality.js`、`src/texture.js`、`src/renderer.js`）、`tests/unit/` 一覧、`FEATURE_MATRIX.md`、`package.json` を読んだ。
- 本書は現状分析のみ。コード変更はしていない（本ファイルの新規作成のみ）。
- 推測は書かない。数値は「今回実測」「保存済み記録（再実行していない）」「コード上の定数」を区別する。

## 結論の要約

1. 描画バックエンドは WebGL2（既定・本命）と WebGPU（Compute と GPU 駆動系が本命、通常描画は部分実装）の2本立てで、共通契約 `RendererBackend` の上に載っている。Native は予約のみで未実装。
2. 「無い機能は偽装しない」は方針文だけでなく実装パターンとして存在する（明示エラー `E_BACKEND_UNSUPPORTED`／`effectiveMode='cpu'` の公開／理由付きフォールバック）。ただし一部に「黙って落とす」箇所が残る（§2.4）。
3. 公開 API は src で 497 名（named export 497 + default 名前空間 497 キー、完全一致をテストが保証）まで膨らんでいるが、`dist/` とルートコピーは 460 名で **37 名古い**。型定義 `index.d.ts` にも Backend 系の名前が無い。互換の最大リスクは API 本体より配布物のずれ。
4. テストは Node 単体 655 件（今回実測 654 pass / 1 skip / 0 fail）が主基盤。実 GPU の記録は Apple M2 / Metal の保存レポートのみで、今回再実行していない。実 GPU の WebGL2、Firefox、Safari、スマホ実機は未検証（`FEATURE_MATRIX.md` §10）。
5. 品質プリセットは 4 段階 × 4 項目（renderScale / shadows / shadowMapSize / lodBias）だけを束ねる薄い層で、AA・ポスト・テクスチャ品質等は別系統。適応品質は既定 OFF。
6. 性能数値は Apple M2 / Metal の GPU timestamp と SwiftShader の CPU 発行時間が中心で、「実 GPU で通常シーンが何 fps か」を示す数値は無い。1M 規模・他 GPU・モバイルは未測定。

---

## 1. WebGL2 Backend

### 1.1 構成

- 実体は `src/renderer.js` の `WebGL2Renderer extends RendererBackend`（1,146 行）。`src/render/backends/webgl2.js` の `WebGL2Backend extends WebGL2Renderer`（162 行）は描画パスを持たず、共通インターフェース用のリソース生成・能力情報・統計・Compute 非対応の明示だけを追加する薄い層。
- 共通契約は `src/render/interface.js` の `RENDERER_INTERFACE`: 必須 10 メソッド（`initialize / dispose / beginFrame / endFrame / render / resize / createBuffer / createTexture / createShader / createRenderTarget`）、任意 8（`createProgram / readPixels / uploadGeometry / createComputePipeline / createComputeBindGroup / dispatchCompute / createStorageBuffer / readStorageBuffer`）、プロパティ 2（`capabilities / statistics`）。`assertRendererBackend()` が構造的に検証する。
- ただし Engine のメインループ（`src/engine.js` `_tick` / `_renderFrame`）は `beginFrame()` / `endFrame()` を呼ばない（呼ぶのは Profiler の `endFrame` のみ）。フレーム境界の契約は定義だけで、実ループには未接続。
- コンテキスト生成: `canvas.getContext('webgl2', { antialias: 既定true, alpha:false, powerPreference:'high-performance', stencil:false, preserveDrawingBuffer: 既定false })`。失敗は `E_WEBGL2_UNAVAILABLE`。`isSupported()`（`src/engine.js`）も WebGL2 の有無だけを見る。
- コンテキスト喪失: `handleContextLost()` で GPU ハンドルを無効化し CPU データは保持、復元時にジオメトリ/テクスチャ/プログラムを次の描画で自動再生成する（`src/renderer.js`）。ユーザー生成リソース（`createBuffer` 等）は復元されず `markLost` のみ（`src/render/backends/webgl2.js`、`src/render/resources.js` の `BackendResource.valid`）。
- リソース抽象: `ResourceRegistry` が生存リソース・バイト数・作成/破棄数を追跡し、`statistics` に `resources / resourceBytes / resourceStats` を出す。`dispose()` は冪等。

### 1.2 描画の範囲（コードと FEATURE_MATRIX §3 の一致範囲）

- フォワード描画、フラスタムカリング、インスタンシング（チャンク・差分転送）、LOD、影（方向光カスケード 1〜4、点光源影 最大2灯・スポット影 最大2灯の 6面アトラス方式）、透明ソート（インスタンス間は未ソート = PARTIAL）、ポストプロセス、トーンマッピング、ブルーム、SSAO（近似 = PARTIAL）、PBR、法線マップ。
- ライト上限はシェーダ定数で固定: 方向光 2・点光源 8・スポット 4（`src/shaders.js` の `MAX_DIR / MAX_POINT / MAX_SPOT`）。超過分は近い順に残し、`stats.lightWarnings` に警告を出して console にも 1 回出す（黙って落とさない実装例）。
- HDR（RGBA16F）は `EXT_color_buffer_half_float` / `EXT_color_buffer_float` がある環境のみ。無ければ LDR に落ち、`stats.hdr='unsupported'` と `hdrReason` / `hdrFallbackReason` で理由を公開する（`src/renderer.js`、`src/engine.js` の `hdr` オプション）。
- GPU 時間は `EXT_disjoint_timer_query_webgl2` がある時だけ。無ければ `gpuMs=null` / `gpuTimer=false`、Profiler でも `unsupported` と明示する。
- 異方性フィルタは拡張があれば使うが上限 4 にキャップ（`src/renderer.js` のテクスチャアップロード部）。
- テクスチャ: `src/texture.js` の `Texture` は CPU 側 source（Image / Canvas / ImageBitmap / RGBA8 の `{data,width,height}`）を保持する RGBA8 前提。`createTexture` の format は `'rgba' | 'depth'` のみで、それ以外は `RangeError`。float / 圧縮テクスチャの生成 API は無い（能力検出では圧縮拡張の有無を報告するだけ）。
- デファード / MRT、SSR は NOT IMPLEMENTED（`FEATURE_MATRIX.md` §3）。

### 1.3 WebGL2 で無い機能の扱い（偽装禁止の実装例）

方針は `src/render/interface.js` 冒頭と `src/render/compute.js` 冒頭に明記され、次の3パターンで実装されている。

| パターン | 実例 | 根拠 |
|---|---|---|
| 明示エラー（代用しない） | Compute 系5メソッド（`createComputePipeline / createComputeBindGroup / dispatchCompute / createStorageBuffer / readStorageBuffer`）は全て `E_BACKEND_UNSUPPORTED`。「WebGPU バックエンドを使用してください」と誘導する。`computeSupported=false` | `src/render/backends/webgl2.js` |
| 同上（上位機能） | GPU Particle の `create()`、GPU Culling の GPU モード要求は `E_BACKEND_UNSUPPORTED`。既存 CPU `ParticleSystem` は別実装として共存し、GPU と名乗らない | `src/gpu-particles.js`、`src/gpu-culling.js`、`src/engine.js` |
| CPU 代替 + 実効モード公開 | GPU Physics は CPU ミラー、`gpu-culling / gpu-skinning / meshlet / gpu-driven / fluid / soft-body` は `effectiveMode='cpu'` を公開。要求モード（`mode`）と実効モードを分けて stats に出す | `src/gpu-physics.js`、`src/gpu-culling.js`、`src/gpu-skinning.js`、`src/meshlet.js`、`src/gpu-driven.js`、`src/fluid.js`、`src/soft-body.js` |
| 理由付きフォールバック | HDR 不可 → LDR + `stats.hdrReason`。MSAA ターゲット作成不可 → null（MSAA なし）。流体 GPU の overflow → CPU へ戻し `effectiveMode='cpu'` + `gpuFallbackReason` + `stats.overflowFallback` | `src/renderer.js`、`src/fluid.js` |
| 能力の正直な報告 | `detectWebGL2Capabilities()` は `computeShaders / storageBuffers / renderBundles = false`、`transformFeedback = true` と明記。取れない limit は 0/false の既定値で、推測で埋めない。拡張は 16 種を実問い合わせ | `src/render/capabilities.js`（`WEBGL2_EXTENSIONS`） |

- 能力分類は core / enhanced / optional の3層（`CAPABILITY_TIER`）。「WebGPU API があるか（`webgpuApi`）」と「いまそのバックエンドを使っているか（`webgpuBackend`）」を分離し、未実装を available と偽らない設計（`detectEnvironmentCapabilities`）。
- BackendManager（`src/render/backend-manager.js`）: 既定優先順は `['webgl2','webgpu','native']`（後方互換で WebGL2 優先）。`auto` は実装済みかつ生成成功したものだけ選ぶ。明示指定が利用不可/未実装のときは、`allowFallback:true` を明示した場合だけ別バックエンドへ落とし、`fallback` イベントと Engine の `warning` で通知する。実行中の切り替えは `E_BACKEND_STATE` で禁止。Native は `implemented:false` で理由付きエラー。
- 注意点: `auto` の判定はプローブではなく実際の生成試行。WebGL2 が使えない場合は従来エラーコード `E_WEBGL2_UNAVAILABLE` を保つ互換処理がある。

---

## 2. WebGPU Backend

### 2.1 構成と初期化

- 実体は `src/render/backends/webgpu.js` の `WebGPUBackend extends RendererBackend`（1,563 行）+ WGSL 生成 `src/render/backends/webgpu-shaders.js`（171 行、GLSL と別管理。「GLSL を WGSL として扱わない」）。
- 非同期初期化が必須: `new Engine({canvas, backend:'webgpu'})` の後 `await engine.initializeAsync()`。同期 `initialize()` は開始だけして返る。未初期化で描画しようとすると Engine が `E_BACKEND_NOT_READY` を投げる。`navigator.gpu` が無ければ構築時に `E_WEBGPU_UNAVAILABLE`。
- アダプタ/デバイス取得、必須機能（`requiredFeatures`）・必須リミット（`requiredLimits`）の検証、デバイスロスト検出（描画停止 + リソース無効化 + `onDeviceLost` 通知、自動復帰なし）、`uncapturederror` の記録まで実装。
- 画面へ直接描かずオフスクリーンへ描いてブリットする構成（読み戻しがスワップチェーンの提示タイミングに依存しない）。読み戻しは非同期のみで、同期 `readPixels()` / `engine.capture()` は `E_BACKEND_UNSUPPORTED` を投げて `readPixelsAsync()` / `captureAsync()` へ誘導する。

### 2.2 描画の範囲

- 既存 Scene / Camera / Geometry / Material / Light でのフォワード描画。パイプライン・シェーダモジュール・バインドグループ・ジオメトリ/テクスチャの GPU 版をキャッシュ。頂点属性は position / normal / uv / vertexColor / インスタンス行列+色の組み合わせでシェーダを生成（`wgslModule(flags)`）。
- ライトは環境光・方向光 最大2・点光源 最大8、霧対応（`FRAME_STRUCT`）。影は `shadowSupported=false` で未実装。ポストプロセス、モーフ、ライン描画（`geometry.mode !== 'triangles'` は skip）、テクスチャミップマップ生成も未実装（`FEATURE_MATRIX.md` §2・§3 と一致）。
- 一方で GPU 駆動系の描画統合は WebGPU 側に集まっている: InstancedMesh の GPU フラスタムカリング + Indirect Draw、HZB オクルージョン（前フレーム HZB・1フレーム遅延、InstancedMesh のみ = PARTIAL）、Meshlet GPU カリング + Indirect Draw、GPU Driven（Scene Data / LOD / Draw Command / Indirect Draw）、GPU Particle の描画（Compute 済み storage buffer を CPU readback なしで描画）、GPU Skinning の接続。
- マルチサンプルは `multisample: {count: 1}` 固定（MSAA なし）。深度は `depth24plus`。

### 2.3 Compute の範囲

- 共通記述子は `src/render/compute.js`: `ComputePipeline / ComputeBindGroup / StorageBuffer`、WGSL の `@workgroup_size` 解析、参照カウント付きパイプラインキャッシュ、非同期 readback（`read()` / `readAs()`）、`dispatchFor()`。
- WebGPU 実装（`src/render/backends/webgpu.js` 後半）: `createStorageBuffer / writeStorageBuffer / readStorageBuffer / copyStorageBuffer / resizeStorageBuffer / createComputePipeline / createComputeBindGroup / dispatchCompute`。入力検証は厚い（4バイト整列、範囲、device limit、workgroup 上限、bind group 重複・別パイプライン混用、WGSL コンパイルエラーの行・列付き `E_WGSL`）。
- Compute を使う上位システム: `gpu-particles / gpu-culling / gpu-skinning / meshlet / gpu-driven / gpu-physics / gpu-collision / fluid-gpu / soft-body-gpu`（`createComputePipeline` の参照元）。
- 間接 dispatch（`dispatchWorkgroupsIndirect`）と Multi-draw indirect は NOT IMPLEMENTED（`FEATURE_MATRIX.md` §5。後者は WebGPU core に無いため）。

### 2.4 コードと文書のずれ・黙って落とす箇所（要修正候補、今回は未変更）

- `src/render/backends/webgpu.js` 冒頭コメントは古い。「未対応: GPU スキニング、コンピュートパイプライン（構造のみ）、LOD/チャンクカリング」とあるが、実コードには Compute 一式・GPU Skinning 接続・Meshlet/GPU Driven 統合がある。コメントを信じると現状を誤る。
- WebGPU `render()` は SpotLight を収集せず警告も出さない（WebGL2 側は上限超過を警告する）。`ctx.shadows / ctx.postProcessing / ctx.hdr` も受け取るだけで使わない。影が無いこと自体は `shadowSupported=false` で公開されているが、スポットライトの無言ドロップは §1.3 のパターンから外れる。
- `FEATURE_MATRIX.md` §2 は WebGPU 基本描画を PARTIAL としつつ「実 GPU 描画（基本）IMPLEMENTED（記録）」と併記する二重表記で、読み手が誤解しやすい。

---

## 3. API互換

### 3.1 公開 API の数（今回実測）

`node` で各エントリを import して数えた（2026-12-29 実測）。

| エントリ | named exports | default 名前空間キー |
|---|---:|---:|
| `src/index.js` | 498（default 自体を含む） | 497 |
| `dist/massive-engine.esm.js` | 461 | 460 |
| `massive-engine.mjs`（ルートコピー） | 461 | 460 |

- src では named（default 除く 497）と default 名前空間（497）が完全一致し、`tests/unit/api-surface.test.js` がそれを保証する（公開漏れ防止）。
- **dist とルートコピーは src より 37 名少ない。** `package.json` の `main / module / exports["."]` は dist を指すため、パッケージ経由の利用者は src の最新 API（段階3〜5・統合で追加された純粋関数群など）を使えない。ビルド（`npm run build`）とルートコピーの更新が追いついていない状態。
- 旧インベントリはさらに古い: `API_INVENTORY.md` は 218 名、`docs/API_EXPORTS.md`（P6 生成）は 373 名。どちらも現在の 497 名とは一致しない。`FEATURE_MATRIX.md` のテスト件数（付録Eで 619 件）も現在の 655 件より古い（§4）。
- 型定義 `index.d.ts`（589 行、手書き）は主要 API のみで、`WebGPUBackend / BackendManager / QUALITY_PRESETS` 等の Backend・品質系の名前を含まない（grep で 0 件）。`EngineOptions.backend` の型はあるが、戻り値の `renderer` 型は `WebGL2Renderer | WebGPURenderer` という実在しないクラス名（実クラスは `WebGL2Backend / WebGPUBackend`）を指している。

### 3.2 互換方針（コードに明記されているもの）

- バージョン: `ENGINE_VERSION='3.0.0'`、`API_VERSION='3.0'`（`src/core/version.js`、`package.json` の version も 3.0.0）。「同じ major の間は後方互換（追加のみ）」が規約。`isApiCompatible(required, provided)` は major 一致かつ minor 以上で true。
- 追加の作法: `src/index.js` の段階3〜5・統合の追記は「既存行は書き換えない」形で末尾に足し、`EXTRA` へ `Object.assign` して named と default の両方へ出す。既存シーンの既定挙動を変えない（新機能は既定 OFF）のが繰り返し明記されている。
- 試作版互換: `create({count, gridCellSize, speed, cubeRotation})` の粒子シーン自動生成、`setCount / setSpeed / setGridCellSize / reset`、`stats` の試作版互換キー（`count / fps / frameMs` 等）が Engine に残る。互換モード外で呼ぶと `E_NOT_PARTICLE_MODE`。
- エラーコード互換: BackendManager の auto 失敗時に従来の `E_WEBGL2_UNAVAILABLE` を保つ、等の配慮がコードにある。エラーは `MassiveEngineError` + コード文字列が基本形。
- サブパス `src/*` は `package.json` の exports で公開されているが、文書上は「内部モジュール、互換保証なし」（`API_INVENTORY.md`、`docs/API_EXPORTS.md`）。ただし Studio のような実利用者が `ME_.xxx` 名で依存しており、`tests/unit/studio-required-exports.test.js` が Studio の使用名全数チェックを用意している（この配置では Studio が無く skip、§4）。
- ライセンスは `UNLICENSED`（`package.json`）。販売可能な形にはしない方針が `FEATURE_MATRIX.md` §11 に明記。

### 3.3 互換リスクの所在

1. 配布物（dist / ルートコピー / 型定義 / インベントリ文書）が src に追いついていないこと自体が最大の互換リスク。「src では動くが配布物では名前が無い」型の起動エラーは過去に実際に起きている（`studio-required-exports.test.js` 冒頭の再発防止コメント）。
2. 公開名 497 は大きい。追加のみ規約の下では減らせないため、次世代でもこの表面を背負う前提で設計する必要がある。内部サブパス公開も含めると実質の表面はさらに広い。
3. Backend 間の非対称（影・ポスト・スポットライト・同期読み戻し・初期化の同期/非同期）は、同じ Engine API でもバックエンドで挙動が変わる。能力照会（`engine.capabilities`、`engine.isComputeSupported`、`renderer.shadowSupported`）で事前に分かる設計にはなっている。

---

## 4. テスト・品質基盤

### 4.1 今回実測（2026-12-29）

- `npm test`（= `node --test --test-concurrency=1 "tests/unit/*.test.js"`、`package.json`）をこのフォルダで実行: **tests 655 / pass 654 / fail 0 / skipped 1**、所要 約87秒、Node v24.22.1。
- skip の1件は `tests/unit/studio-required-exports.test.js`（Studio の `studio/js` がこの配置に無いため `t.skip`）。Studio 配置があれば使用名の全数チェックが走る。
- 単体テストファイルは 52 本（`tests/unit/*.test.js`）。GPU 系はモック中心: `webgpu-backend.test.js` 7件・`compute-core.test.js` 11件はモック adapter/device で「実GPUではない」と明記、`renderer-architecture.test.js` 9件は FakeBackend で契約・BackendManager・能力検出を検証、`api-surface.test.js` 2件が公開名の一致を保証。
- `FEATURE_MATRIX.md` の件数記録（P6: 558 → 段階5: 619）は現在の 655 より古い。付録の追記が段階5で止まっており、その後の追加（ibl-ggx、metal-env、realism-fix、rain-streaks、water-glass-mirror-improve 等）がマトリクス未反映。

### 4.2 ブラウザ E2E・ベンチの基盤（保存記録、今回未再実行）

- `tests/browser/run*.mjs` が 30 本、`tests/browser/report*.json` が 24 本。`package.json` に `test:browser / test:compute / test:particles / test:culling / test:skinning / test:integration / test:occlusion / test:meshlets / test:gpu-driven / test:rigid-body / test:assets / test:rendering` と各 `bench:gpu-*` が定義されている。Playwright は devDependency（`^1.65.2`）。
- 保存記録の内訳（`FEATURE_MATRIX.md` §10）: WebGPU 実 GPU E2E は report 16本合計 99/99（Apple M2 / Metal、P2〜P5-J1 の記録、P0 未再実行）。WebGL2 は Chromium + SwiftShader で `report.json` 57/58（1件は既知の間欠的 GL エラー 1282）、`report15.json` 13/13。
- レポート JSON には `adapterMode`（`metal` / `swiftshader`）と「実 GPU の結果ではない」等の注記が入り、ソフトウェア描画と実 GPU を混同しない作りになっている。
- 型チェックは `npm run types:check`（tsc + `tests/types/sample.ts`）、API 棚卸しは `npm run api:inventory`、JSDoc 生成は `npm run docs:api`。いずれも今回未実行（実行すると生成物が変わるため）。CI 設定ファイルはこのフォルダ直下には見当たらない（git なしの先行版のため、実験場側の有無は本調査範囲外）。

### 4.3 品質基盤の弱点

- 実描画の見た目を機械判定する仕組みは無い（スクリーンショット比較は単体テストに含まれない）。「テスト合格」と「見た目合格」は別、という過去の教訓がそのまま残る構造。
- ブラウザ E2E は保存記録依存で、現在のコード（段階3〜5・統合後）に対する再実行記録が無い。単体 655 件は Node（GPU なし）であり、シェーダの実コンパイル・実描画は保証しない。
- dist / 型定義 / インベントリの鮮度をテストが守っていない（api-surface は src 同士の一致のみ）。§3.3 のずれはテストで検出できない。

---

## 5. 品質設定

### 5.1 プリセット（コード上の定数、`src/quality.js`）

| プリセット | renderScale | shadows | shadowMapSize | lodBias |
|---|---:|---|---:|---:|
| low | 0.6 | false | 1024 | 2 |
| medium | 0.8 | true | 1024 | 1.25 |
| high（既定） | 1 | true | 2048 | 1 |
| ultra | 1 | true | 4096 | 0.8 |

- Engine 既定は `quality:'high'`、`maxPixelRatio:2`、`antialias:true`。個別上書きは `renderScale`（0.25〜2 に clamp）/ `shadows` / `lodBias`。実行時は `setQuality(名前|部分オブジェクト)` / `setOptions()` で変更でき、未知の項目・設定は `RangeError`（黙って無視しない）。
- 実効解像度は `min(devicePixelRatio, maxPixelRatio) × renderScale × 適応ステップ倍率`。WebGL2 では `MAX_RENDERBUFFER_SIZE` で頭打ち。影は `quality.shadows && 適応ステップの shadow>0 && renderer.shadowSupported` の全てが真の時だけ有効で、影解像度は最低 256。
- プリセットが束ねるのは上記4項目だけ。AA（MSAA/FXAA）、ポストプロセス、HDR、テクスチャ品質・異方性、パーティクル数、カスケード数などは別系統の設定で、プリセットに連動しない。WebGPU では影・ポスト自体が無いため、プリセットの shadows / shadowMapSize は実質無効（エラーにはならない）。

### 5.2 適応品質（AdaptiveQuality）

- 既定 OFF（`adaptiveQuality` を明示した時だけ有効）。目標 60fps、8段階のステップ（scale 1→0.5、shadow 1→0、lod 1→3）で動的解像度・影・LOD を下げる。
- 判定はフレーム時間の平均（30フレームの RingStat、15フレームごと評価）。下げる条件は目標の1.15倍超が1秒以上、戻す条件は CPU 時間と GPU 時間（取れる場合）の余裕 + クールダウン（既定4秒、振動時は最大30秒まで倍増）。
- コード自身が限界を明記している: ブラウザのフレーム間隔は垂直同期で頭打ちになるため、GPU 負荷は完全には検知できない（`src/quality.js` 冒頭コメント）。
- 単体テストは `tests/unit/util.test.js` の1件（下げる/戻す/振動抑制/OFF）。実ブラウザ・実機での挙動記録は無い。

### 5.3 統計・プロファイラ（品質判断の材料）

- `engine.stats` / `getStats()`: fps、frameMs、cpu/update/render の内訳、frameP95、gpuMs（取れる環境のみ）、drawCalls、triangles、instances、visible/culled、shadows、programs、geometries、textures、gpuBytes、jsHeapMB（`performance.memory` がある環境のみ、無ければ null）、renderScale、qualityLevel 等。
- Profiler は GPU 時間・JS ヒープが取れない環境で `unsupported` と理由を出す（値を捏造しない）。

---

## 6. パフォーマンス・未検証範囲

### 6.1 既知の性能数値（保存記録。環境と指標の区別が必須）

GPU timestamp（実 GPU 時間）と CPU 壁時計・readback・フレーム時間を混同しないことが各ベンチ文書に明記されている。以下は代表値のみ。

Apple M2（10-core GPU）/ macOS / Chromium headless / WebGPU Metal（`GPU_BENCHMARKS.md`、`BENCHMARK_REPORT.md`、生データ `bench/results/gpu-*-metal.json`）:

| 機能 | 規模 | CPU ms | GPU timestamp ms | 備考 |
|---|---:|---:|---:|---|
| GPU Particle | 100,000 | 1.487（JS ミラー） | 0.107 | 毎フレーム転送 304 bytes |
| GPU Culling | 100,000（可視 79,865） | 50.26 | 0.253 | GPU=CPU 可視数 |
| GPU Skinning | 120,000 頂点 | 58.72 | 0.275 | parity 3.3e-6 |
| GPU Occlusion | 100,000 | 32.4 | HZB 0.054 + cull 0.176 | |
| Meshlet | 16,928 | 21.8 | 0.151 | 通常描画 5.82 ms（CPU 計測） |
| GPU Driven | 100,000 Object | 1,039（CPU 生成） | 2.006 | 通常 Instanced 180.08 ms（CPU 計測） |
| GPU SPH Fluid | 100K / 1M 粒子 | — | 9.1 / 791.7 ms/step（中央値） | 1M は約1.3fps。readback 別途 9.7 / 76.1 ms（`P8_SCALE_REPORT.md`） |

- GPU Rigid Body の Hybrid は readback + CPU Solver のため、この規模では CPU より遅い（1,000体: GPU Hybrid frame 5.20 ms vs CPU frame 1.30 ms。GPU 積分自体は 0.0199 ms）。「GPU 化 = 速い」ではない実例が記録されている。
- WebGL2 描画（Chromium + SwiftShader = ソフトウェア GL、GPU 性能ではない。`docs/PERFORMANCE.md` §6、1.1 時点の歴史的記録）: 箱10,000個で個別メッシュは drawCalls 10,000 / CPU 中央値 11.4 ms、InstancedMesh は drawCalls 3 / 0.1 ms、差分転送（1%更新）は全転送比 1/100 の転送量。CPU 側コマンド発行時間であり描画完了は待っていない。
- 長時間: 60分ソークで ms/step 中央値 5.313、後半に劣化判定ありだが熱と断定できないと明記（`P8_SCALE_REPORT.md`、`tests/browser/soak-log.json`）。数時間連続稼働は NOT VERIFIED。

### 6.2 未検証範囲（明記されているもの）

`FEATURE_MATRIX.md` §10・§5、`GPU_BENCHMARKS.md` §6 より:

| 項目 | 状態 |
|---|---|
| 実 GPU での WebGL2（Chrome / Edge） | NOT VERIFIED（記録は SwiftShader のみ） |
| WebGPU の他 GPU / 他 OS | NOT VERIFIED（Apple M2 / Metal のみ） |
| Firefox、Safari / WebKit | NOT VERIFIED（環境なし） |
| スマートフォン実機（描画・タッチ・性能） | NOT VERIFIED（環境なし） |
| 1,000,000 オブジェクト描画 | NOT VERIFIED（100,000 まで実測） |
| 1,000,000 body 物理 | NOT VERIFIED（50,000 まで計測） |
| 数時間の連続稼働 | NOT VERIFIED（60分ソークまで） |
| 段階3〜5・統合後の実描画・見た目 | NOT VERIFIED（数値テストのみ。付録C〜E） |
| 現在コードでのブラウザ E2E 再実行 | 記録なし（保存レポートは 2026-12-10〜23 のもの） |

### 6.3 次世代設計への引き継ぎ事項（現状からの帰結のみ）

1. Backend 契約はあるがフレーム境界（beginFrame/endFrame）が実ループ未接続、Backend 間の機能非対称が大きい。次世代では「共通で保証する描画範囲」と「バックエンド固有の拡張」の線引きを契約側に明文化する必要がある（現状は capabilities の3層分類がその芽）。
2. 偽装禁止のパターン（明示エラー / effectiveMode / 理由付きフォールバック）は資産として維持し、§2.4 の無言ドロップを潰すのが先。
3. 公開 API 497 名と配布物のずれ（dist 460 名・型定義の欠落・文書の古さ）は、機能追加より先に「src = dist = 型 = 文書」をテストで守る仕組みが要る。
4. 品質プリセットは4項目の薄い層で、AA/ポスト/HDR/テクスチャ品質と連動していない。次世代の品質設計はここを束ね直すか、意図的に分けたままにするかの判断が要る。
5. 性能の主張は現状「M2 / Metal の Compute timestamp」と「SwiftShader の CPU 発行」までしか根拠が無い。通常シーンの実 GPU fps、モバイル、他ブラウザは計測基盤ごと未整備。
