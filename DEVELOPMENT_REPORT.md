> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# MASSIVE ENGINE 3.0 — 開発引き継ぎレポート

引き継ぎ時点のバージョン: **3.0.0**（`API_VERSION` 3.0）
作業対象: `MASSIVE-ENGINE-3.0 2/`
関連資料: [ARCHITECTURE.md](ARCHITECTURE.md) / [API_INVENTORY.md](API_INVENTORY.md) / [FEATURE_MATRIX.md](FEATURE_MATRIX.md) / [TEST_REPORT.md](TEST_REPORT.md) / [KNOWN_ISSUES.md](KNOWN_ISSUES.md) / [NEXT_ROADMAP.md](NEXT_ROADMAP.md) / [RENDERER_ARCHITECTURE.md](RENDERER_ARCHITECTURE.md) / [BACKEND_GUIDE.md](BACKEND_GUIDE.md) / [CAPABILITY_SYSTEM.md](CAPABILITY_SYSTEM.md)

> **P1 Renderer Architecture 追記**: 共通描画インターフェース、`BackendManager`、WebGL2 バックエンド統合、能力検出、リソース抽象を実装しました。WebGPU / Native は未実装です。詳細は本レポートの 3.4 節と [RENDERER_ARCHITECTURE.md](RENDERER_ARCHITECTURE.md)。

---

## 1. 概要

受領時は「3.0 ソースは未ビルド・未テスト」の状態でした。今回の作業で以下を行いました。

1. 全ソースの現状解析（88 モジュール、約 12,200 行）
2. 受領時に失敗していた 3 件のテスト修正
3. Core Foundation・アセット形式・Geometry ツール・IK・SAP・オクルージョンカリングの追加
4. 公開 API とドキュメントの整備
5. 配布用ビルドの生成
6. 単体テスト・実ブラウザテストの実行と結果記録

**現在の状態**: ビルド成功。P1 の最終実行で単体 **426/426 成功**、ブラウザ本体は 58 件中 **57 成功・1 失敗**（既知の間欠的 GL エラーで、当該テストは単独実行で 10/10 成功）、1.5 用は **13/13 成功**。以前の実行では既存ストリーミングテスト 2 件が環境負荷で落ちることがあった（ベースラインでも再現）。実 GPU・Firefox・Safari・モバイル・Studio・BLOCKCRAFT との統合は**未検証**です。

## 2. 現状解析の要点

- 外部実行時依存ゼロ。WebGL2 のフォワードレンダラ、シーングラフ、インスタンシング、LOD、影（CSM）、ポストプロセス、衝突判定、剛体物理、ゲームランタイム、オープンワールドのストリーミング、地形 Worker、Floating Origin を既に持つ成熟したコードベース。
- 物理は 3 系統（`PhysicsWorld` / `CollisionWorld` / `RigidBodyWorld`）。
- 描画は Blinn-Phong。PBR・法線マップ・GPU スキニング/パーティクル・WebGPU は無い。
- 公開 API は `src/index.js` に集約（197 名）。内部モジュールは `src/` のサブパス。
- 受領時点で単体 370 件中 3 件失敗（バグ 2・陳腐化したテスト 1）。

## 3. 実施した変更と理由

### 3.1 バグ修正
| 変更 | 理由 |
|---|---|
| `src/environment.js`: `smoothstep` を定義 | `SkySystem` が未定義関数を呼び、生成時例外になっていた |
| `src/rigid/world.js`: スリープ接触ペアを永続管理（`_sleepPairs`） | Sleeping 中の `onContactStay` が数ステップで途切れていた |
| `tests/unit/rigid.test.js`: バージョン期待値を 3.0.0 へ | テストが旧版 2.0.0 のままだった |
| `tests/browser/run.mjs`: ヒンジの支点計算を修正 | ボディ中心を支点と比較しており、正しい回転（0.3 rad）でも失敗していた。エンジンは正常 |
| `src/geometry.js`: トーラスの巻き順を反転 | 全三角形が内向きで、背面カリング時に正しく見えなかった |
| `src/geometry.js`: 円錐を専用生成へ | 円柱流用では頂点に縮退三角形ができていた |
| `src/index.js`: 既定名前空間へ 9 名を追加 | named export と `MassiveEngine.*` の不一致（公開漏れ） |

### 3.2 新機能
| 変更 | 理由 |
|---|---|
| `src/core/`（version / config / logger / module-manager） | 統一されたモジュール登録・依存解決・ライフサイクル・プラグイン・設定・ログ基盤 |
| `src/engine.js`: `modules` / `config` / `log` / `initialize()` / `use()` / `getModule()` / `setScene()` / `setCamera()` / `disposeAsync()` | 上記の Engine 統合と公開 API 拡張 |
| `src/formats/`（STL / PLY / glTF-GLB / HDR） | 形式名だけではなく実際に解析できるアセットパイプライン |
| `src/resources.js`: `loadSTL/loadPLY/loadGLTF/loadHDR` と解放 API | URL キャッシュ・参照カウント・読み込み中共有への統合 |
| `src/geometry.js`: torus/cone/capsule/circle/ring、`applyMatrix` / `weldVertices` / `toNonIndexed` / `flipWinding` | プリミティブとメッシュ処理の拡充 |
| `src/ik.js` + `src/skeleton.js`: `CCDSolver` / `TwoBoneIK` / `Skeleton.solveIK()` | IK の実装とスケルトン統合 |
| `src/math.js`: `quat.conjugate/invert/toEuler` | IK と回転分解に必要 |
| `src/collision/broadphase.js`: `SAPBroadphase`（+ collision/index, collision/world, rigid/world へ接続） | 明示指定可能な 4 つ目の広域探索 |
| `src/occlusion.js` + `engine.enableOcclusionCulling()` | 既存 `visibilityFilter` フックへ接続する、保守的なソフトウェア・オクルージョンカリング |
| `examples/core-modules-demo.html` | 新機能の統合サンプル |

### 3.4 P1 Renderer Architecture
| 変更 | 理由 |
|---|---|
| `src/render/interface.js` | バックエンド非依存の共通契約（initialize/dispose/beginFrame/endFrame/render/resize/createBuffer/createTexture/createShader/createRenderTarget、capabilities/statistics）と検証関数 |
| `src/render/backends/webgl2.js` | 既存 `WebGL2Renderer` を継承した WebGL2 バックエンド。能力検出・リソース生成・一括解放を追加 |
| `src/render/backend-manager.js` | バックエンド選択（auto/webgl2/webgpu/native）、状態管理、二重初期化防止、明示フォールバック |
| `src/render/capabilities.js` | limits / extensions / core・enhanced・optional の 3 段階分類。WebGPU は「API の有無」と「バックエンド実装の有無」を分離 |
| `src/render/resources.js` | Buffer / Texture / Shader / RenderTarget の共通記述子と `ResourceRegistry` |
| `src/render/index.js` | 公開 API の集約 |
| `src/renderer.js` | `RendererBackend` を継承。`resize()` と `statistics` を追加（既存描画は不変） |
| `src/engine.js` | `BackendManager` 経由でレンダラを生成。`backend` / `allowBackendFallback` オプション、`backendManager` / `backendName` / `capabilities` を追加 |
| `src/index.js` | 18 名の描画アーキテクチャ API を公開（197 → 215 名） |
| `tests/unit/renderer-architecture.test.js` | インターフェース・選択・未実装エラー・不正名・能力検出・リソース解放の 8 件 |
| `tests/browser/run.mjs` | 実 WebGL2 でのインターフェース・能力・リソース生成/解放、auto 選択、未実装エラーの 3 件 |
| `RENDERER_ARCHITECTURE.md` / `BACKEND_GUIDE.md` / `CAPABILITY_SYSTEM.md` | 新規ドキュメント |

**性能・安定性の修正**: 当初の `BackendManager` は `auto` 判定のたびに一時 WebGL2 コンテキストを生成しており、`create/dispose 50 回` のブラウザテストが 954 秒でタイムアウトしました。プローブを問い合わせ専用にし、生成時は実際の生成試行で判定するよう変更した結果、同じテストが **3.3 秒で PASS** しました。

### 3.3 テスト・ドキュメント
- 新規単体テスト 7 ファイル + SAP を既存の衝突/剛体テストへ追加。
- ブラウザテストへ 3 件 + 新サンプルページのスモークを追加。
- `docs/CORE_FOUNDATION.md` / `docs/ASSET_FORMATS.md` / `docs/ADVANCED_API.md` を新規作成。
- `README.md` / `docs/API.md` / `docs/FEATURES.md` / `docs/LIMITATIONS.md` / `docs/TESTING.md` / `CHANGELOG.md` を更新。
- 引き継ぎ資料 7 ファイルを追加。

## 4. 変更ファイル一覧（ベースライン commit との差分）

ベースライン: `e6e97db`（受領時点のソース）。以後の commit は `278a6d5` → `8feab83` → `93ed626` → `32a48e4`（+ 引き継ぎ資料）。

| ファイル | 理由 |
|---|---|
| `src/core/{version,config,logger,module-manager,index}.js` | 新規: Core Foundation |
| `src/formats/{stl,ply,gltf,hdr,index}.js` | 新規: アセット形式 |
| `src/ik.js` | 新規: IK |
| `src/occlusion.js` | 新規: オクルージョンカリング |
| `src/engine.js` | Core 統合、オクルージョン API |
| `src/index.js` | 新 API の公開、名前空間一致修正 |
| `src/geometry.js` | 新プリミティブ・メッシュ処理・巻き順/円錐修正 |
| `src/math.js` | 四元数ヘルパー |
| `src/resources.js` | 形式ローダ統合 |
| `src/skeleton.js` | `solveIK()` |
| `src/collision/{broadphase,index,world}.js` | SAP 実装と接続 |
| `src/rigid/world.js` | スリープ Stay 修正、SAP 接続 |
| `src/environment.js` | `smoothstep` 修正 |
| `src/render/`（6 ファイル） | 新規: 描画バックエンド抽象化（P1） |
| `src/renderer.js`, `src/engine.js`, `src/index.js` | 共通インターフェースへの統合、BackendManager、能力情報、公開 API 追加 |
| `src/generated/{worker-source,terrain-worker-source}.js` | `npm run build` による再生成 |
| `dist/*`、ルート `massive-engine.js` / `.mjs` | `npm run build` による再生成（dist は .gitignore 対象） |
| `package-lock.json` | `npm install` による生成 |
| `tests/unit/*`（7 新規 + 2 更新） | 新機能・SAP・バージョン・ヒンジ |
| `tests/browser/run.mjs` | 新規ブラウザテスト、ヒンジ修正、スモーク URL |
| `tests/browser/report*.json` | テスト実行による再生成 |
| `README.md`, `CHANGELOG.md`, `docs/*` | 実装に合わせた更新 |
| 引き継ぎ資料 7 ファイル | 本パッケージ |

**変更していないもの**: 既存の公開クラスの既定挙動、旧来の物理・ゲーム・ワールド API、既存 examples。

## 5. ビルドと配布物

`npm run build` は成功しています。

- `dist/massive-engine.js`（IIFE、グローバル `MassiveEngine`）
- `dist/massive-engine.min.js`
- `dist/massive-engine.esm.js` / `.esm.min.js`
- ルート `massive-engine.js` / `massive-engine.mjs`（既存 URL 互換コピー）

`dist/` は `.gitignore` の対象ですが、引き継ぎ ZIP には含めています。ビルドには `esbuild`（devDependency）が必要です。

## 6. できること（検証済み）

- エンジン生成・描画・カメラ・影・透明・インスタンシング・ピッキング（ブラウザ）
- シーン JSON 保存/読込、ボクセル、物理（メイン/Worker）、剛体ヒンジ、ゲームランタイム、ストリーミング地形（ブラウザ）
- 衝突判定・剛体・SAP・IK・Geometry ツール・形式パーサ・Core Foundation（Node 単体）
- ModuleManager / Config / Logger / プラグイン / setScene / setCamera / disposeAsync（ブラウザ）
- オクルージョンカリングの可視判定（Node 単体）と visibilityFilter 接続（ブラウザ）
- 描画バックエンドの共通インターフェース・能力検出・リソース生成/解放（WebGL2。Node 単体とブラウザ）
- `backend: 'auto' | 'webgl2'` の選択と、未実装の `webgpu` / `native` に対する明示エラー（ブラウザ）

## 7. できないこと・制限（要約）

- WebGPU、PBR、法線マップ、GPU スキニング/パーティクル、FBX、glTF のアニメ/スキン/モーフ/テクスチャ
- 布・ソフトボディ・車両、天候・雲・水面反射
- 実 GPU / Firefox / Safari / モバイルでの検証
- Studio / BLOCKCRAFT との統合（実体が無い）
- AI 機能（仕様・実体が無いため実装していない）

詳細は [KNOWN_ISSUES.md](KNOWN_ISSUES.md)。

## 8. 既知の注意点

- 単体テストは以前の実行で 1〜2 件のフレーキーなストリーミングテストが落ちることがあった。ベースラインでも再現。P1 の最終実行は 426/426 成功。閾値は変更していない。
- ブラウザスイートは外部 CPU 負荷が高いとタイミング依存テストが落ちることがある（ベースラインでも同じ）。P1 のフル実行は 57/1（既知の間欠的 GL エラー）と 57/0 の両方を記録。1.5 用は 13/13。
- ライセンスは `UNLICENSED`。公開前に所有者が決定する必要がある。
- `dist/` は git 管理外（.gitignore）。ZIP には含める。

## 9. 引き継ぎの順序（推奨）

1. [ARCHITECTURE.md](ARCHITECTURE.md) で全体像
2. [FEATURE_MATRIX.md](FEATURE_MATRIX.md) でできること/できないこと
3. [API_INVENTORY.md](API_INVENTORY.md) で公開/内部 API
4. [TEST_REPORT.md](TEST_REPORT.md) で検証範囲
5. [KNOWN_ISSUES.md](KNOWN_ISSUES.md) → [NEXT_ROADMAP.md](NEXT_ROADMAP.md) で次の作業

再開コマンド:

```bash
npm install
npm run build
npm test
node tools/serve.mjs 8080   # http://localhost:8080/
```

## P2 WebGPU Backend（追記）
- 実装: `src/render/backends/webgpu.js`（非同期初期化・WGSLパイプライン・深度/テクスチャ/ライティング/インスタンシング・オフスクリーン描画→ブリット・読み戻し・デバイスロスト・リソース管理）と `webgpu-shaders.js`。
- 統合: `BackendManager` に WebGPU を登録（`backendPreference`・`createAsync`）、`Engine.initializeAsync()` / `captureAsync()` / `backendPreference` / `gpu` オプションを追加。既存の同期 WebGL2 API は維持。
- 公開API: `WebGPUBackend`, `detectWebGPUCapabilities`, `DEFAULT_BACKEND_PREFERENCE` を追加（215 → 218 名）。
- 修正: `background: 0x000000` が無視される既存バグ（falsy 判定）。
- 検証: WebGPU 実ブラウザ E2E 8/8 PASS（Chromium + `--enable-unsafe-webgpu`、SwiftShader アダプタ）+ デモ 1 PASS。WebGPU モックテスト 7 件 PASS。標準 WebGL2 ブラウザスイートは外部CPU負荷によりタイミング依存の既存テストが変動（下記 TEST_REPORT）。
- 未検証: 実 GPU の WebGPU、影/ポストプロセス/GPUスキニング等（未実装）、Native バックエンド。
