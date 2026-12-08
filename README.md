# MASSIVE ENGINE 3.0（汎用3Dゲームエンジン）

外部ライブラリ（Three.js 等）に依存しない汎用3Dゲームエンジンです。P2でWebGPUバックエンドを追加し、トップページは開いてすぐ触れる液体デモになりました（WebGPU優先、使えない環境ではWebGL2へ自動フォールバック）。
`<script>` タグ 1 本、または ES モジュールとして既存ページへ埋め込めます。旧試作版のAPIは互換モードで引き続き使えます。

> **配布バンドルについて:** `dist/` とルートの生成済みJavaScriptバンドルは `npm run build` で3.0.0ソースから再生成済みです（`esbuild` が必要）。
> **3.0の確認状況:** P1 の最終実行では単体テスト **426/426 成功**、ブラウザテスト（Chromium + SwiftShader）は `run.mjs` が 58 件中 **57件成功・1件失敗**（既知の間欠的 GL エラー。当該テストは単独実行で 10/10 成功）、`run15.mjs` は **13件** すべて成功。以前の実行では既存のタイミング依存ストリーミングテストが環境負荷で1〜2件落ちることがありました（ベースラインでも再現）。詳細は [TEST_REPORT.md](TEST_REPORT.md) と [docs/TESTING.md](docs/TESTING.md) を参照してください。

> **最初に読んでください（正直な到達点）**
> - 実ブラウザテストは **Chromium + ソフトウェア描画（SwiftShader）** でのみ実施しました。Firefox / Safari / 実 GPU / スマートフォンでは**未検証**です。手順は [docs/TESTING.md](docs/TESTING.md) の「あなたの環境で確認する」にあります。
> - **BLOCKCRAFT のファイルは受け取っていないため、実ゲームとの統合テストは未実施**です。代わりに並行導入のための部品（`VoxelWorld`）と手順書 [docs/BLOCKCRAFT統合ガイド.md](docs/BLOCKCRAFT統合ガイド.md) を用意しました。
> - 1.1 で検出専用の `CollisionWorld`（球/AABB/OBB/カプセル/平面、CCD は球のみ）を追加しました。`PhysicsWorld` は従来どおり「球と軸平行箱（回転なし）」の簡易エンジンです。フルの剛体物理エンジンではありません（[docs/LIMITATIONS.md](docs/LIMITATIONS.md)）。
> - WebGPUバックエンドはP2で実装済みです。ただし実GPUでの見た目・性能は未検証で、確認はChromium + SwiftShader中心です。詳細は [WEBGPU_GUIDE.md](WEBGPU_GUIDE.md)。
> - **1.3 の Game Runtime Core**（ゲームループ・ECS・入力・シーン・ゲームオブジェクト）は既存エンジンの上に追加した層です。親子Transform行列は3.0の `World.getWorldMatrix()` で取得でき、`GameObjects.enableNodeHierarchySync()` でNode付き非剛体の直接親子を任意同期できます。物理座標のローカル化やNodeなし親Entityを挟む同期は行いません。`SceneManager.preload()` はデータ/アセットを先読みしますが、シーンオブジェクトの完全な裏生成や複数シーン同時実行には対応しません。その他の制限: 範囲検索は AABB 近似／ゲームパッド・タッチ・ポインターロックは実機未確認（旧版の確認範囲）／ECS は全規模で素の配列より速いわけではない（[docs/PERFORMANCE.md](docs/PERFORMANCE.md)）。詳細は [docs/LIMITATIONS.md](docs/LIMITATIONS.md)。
> - **1.5 の Open World Performance & Stability** は 1.4.0 の上に追加した層です（書き直しなし・1.4.0 の API とテストは維持）。地形生成の **Web Worker 化**、**Floating Origin**、LOD の改善（ジオモーフィング・クロスフェード）、ストリーミングの安定化（先読み等）、**Cascaded Shadow Maps** を追加しました。**検証は Node と Chromium + SwiftShader のみ**で、実 GPU・Firefox・Safari・スマートフォン実機は未検証です。Worker のブラウザでの性能優位は未実証（Node ではメインスレッド負荷の低下を実測）、1.5 同期モードは先読みのため 1.4.0 よりメインスレッド時間が増えます（`lookAhead: 0` で戻せます）。詳細は [TEST_REPORT_1.5](docs/TEST_REPORT_1.5.md) / [PERFORMANCE](docs/PERFORMANCE.md) / [LIMITATIONS](docs/LIMITATIONS.md)。
> - **2.0 の汎用エンジン拡張**では、物理拘束、キャラクター/ナビゲーション、環境描画、CPUスキニング、投影デカール、更新可能な3D文字、Save/Load を追加・拡張しました。未実装範囲と既知の制限は [docs/LIMITATIONS.md](docs/LIMITATIONS.md)、変更内容は [CHANGELOG.md](CHANGELOG.md) を参照してください。
> - **1.4 の Open World Streaming**（`StreamingWorld`）は 1.3 の上に追加した層です。地形チャンクの自動読み込み/解放・LOD・カリング・高さ場物理・Entity 休眠/復元・メモリ段階解放・計測を備えます。後続版でWorker生成、LOD改善、Fog、Floating Originを追加しました。一般のオクルージョンカリングと実 GPU・Firefox・Safari・スマートフォンでの性能検証は未対応/未検証です。詳細は [docs/STREAMING_API.md](docs/STREAMING_API.md) と [docs/LIMITATIONS.md](docs/LIMITATIONS.md)。
> - **ライセンスは未設定**です（`package.json` は `UNLICENSED`）。公開する場合は所有者が選んで `LICENSE` を追加してください。

## 30 秒で動かす

```html
<canvas id="c" style="width:100%;height:60vh"></canvas>
<script src="massive-engine.js"></script>
<script>
  const engine = MassiveEngine.create({ canvas: document.getElementById('c') });
  engine.addPlane({ width: 20, depth: 20, color: 0x88aa88, receiveShadow: true });
  engine.addBox({ size: [2, 2, 2], position: [0, 1, 0], color: 0xff7755, castShadow: true });
  // マウスドラッグで回転・ホイールでズーム（既定で有効）
</script>
```

ローカルで確認するには（`file://` では動きません。HTTP サーバーが必要です）:

```
node tools/serve.mjs 8080      # → http://localhost:8080/
```

## 1.3: ゲームを動かす（最小例）

```html
<canvas id="c" style="width:100%;height:70vh"></canvas>
<script src="massive-engine.js"></script>
<script>
  const game = new MassiveEngine.Game({ canvas: document.getElementById('c'), fixedTimeStep: 1 / 60 });
  game.input.bind('jump', ['Space']);
  game.input.bindAxis('moveX', { negative: ['KeyA'], positive: ['KeyD'] });
  game.scenes.register('main', { onEnter(ctx) { /* ctx.character(...) など */ } });
  game.scenes.load('main').then(() => game.start());
</script>
```

使い方は [docs/GAME_RUNTIME.md](docs/GAME_RUNTIME.md)、API は [docs/GAME_API.md](docs/GAME_API.md)。サンプル: `examples/game-sample.html`（タイトル→ステージ→クリア）、`game-input-demo.html`、`game-entity-demo.html`、`game-scene-demo.html`。

## 1.4: オープンワールドを動かす（最小例）

```js
const game = new MassiveEngine.Game({ canvas });
const world = game.createStreamingWorld({ chunkSize: 64, loadRadius: 4, unloadRadius: 6, maxLoadedChunks: 128 });
// game.world.createStreamingWorld({...}) でも同じ（別名）
game.onUpdate(() => { world.setCenter(player.position); world.update(); });
world.getChunkAt(x, z);       // Chunk | null
world.getHeightAt(x, z);      // 描画・物理と同一の地形高さ
```

遊べるデモ: `examples/open-world-demo.html`（WASD 移動・Shift 走り・Space ジャンプ・マウスで視点・**F3 で開発者デバッグパネル**）。URL パラメータ `?seed=任意` `?radius=4` `?auto=1`（自動歩行）。API は [docs/STREAMING_API.md](docs/STREAMING_API.md)。

## 1.5: Worker 地形生成と Floating Origin（最小例）

```js
const game = new MassiveEngine.Game({ canvas, origin: { threshold: 1024, snap: 512 } });   // Floating Origin（広大なワールドのみ）
const world = game.createStreamingWorld({
  chunkSize: 64, loadRadius: 5, terrain: { seed: 'my-world' },
  workers: 'auto',        // ブラウザでは Web Worker で並列生成（使えなければ自動で同期）。Node は workers: 3 のように明示
});
// 毎フレーム: プレイヤー移動 → game.origin.update(x, y, z) → world.setCenter([x, y, z]) → world.update()
const absolute = game.origin.toWorld(x, y, z);   // セーブは絶対座標で
sun.shadow.cascades = 3;                          // カスケードシャドウ（既定 1 = 従来の単一マップ）
```
デモ: `examples/worker-terrain-demo.html`（Worker ON/OFF 比較）・`floating-origin-demo.html`（2,000 km 先で ON/OFF 比較）・`lod-compare-demo.html`・`large-world-demo.html`（Worker + Origin + CSM の探索）。比較ベンチ: `bench/worker-compare.html`。

## 3.0 ソース拡張（Core Foundation・形式・応用 API）

3.0 ソースに対して、公開 API から使える次の機能を追加しました（単体テスト済み）。

- **Core Foundation**: `ModuleManager`（依存解決・ライフサイクル・プラグイン）、`Config`、`Logger`、`API_VERSION`。`engine.modules` / `engine.config` / `engine.log` / `engine.initialize()` / `engine.use(plugin)`。→ [docs/CORE_FOUNDATION.md](docs/CORE_FOUNDATION.md)
- **アセット形式**: STL（ASCII/バイナリ・書き出し可）、PLY（ASCII/バイナリ）、GLB/glTF 2.0（メッシュ部分集合）、Radiance HDR。`ResourceManager.loadSTL/loadPLY/loadGLTF/loadHDR`。→ [docs/ASSET_FORMATS.md](docs/ASSET_FORMATS.md)
- **Geometry**: `torus` / `cone` / `capsule` / `circle` / `ring`、`applyMatrix` / `weldVertices` / `toNonIndexed` / `flipWinding`。
- **IK**: `CCDSolver` / `TwoBoneIK` / `Skeleton.solveIK()`。
- **物理**: `SAPBroadphase`（`CollisionWorld` / `RigidBodyWorld` で `broadphase: 'sap'`）。
- **オクルージョンカリング**: `SoftwareOcclusionCuller` と `engine.enableOcclusionCulling()`（既存 `visibilityFilter` フックへ接続）。
- **Renderer Architecture / WebGPU（P2）**: 共通バックエンドインターフェース、`BackendManager`、WebGL2 バックエンド、WebGPU バックエンド（基本描画 v1）、能力検出、リソース抽象。
  ```js
  const engine = new MassiveEngine.Engine({ canvas, backend: 'webgpu' });
  await engine.initializeAsync();
  ```
  WebGPU は未検証の実 GPU があるほか、影・ポストプロセス・GPU スキニング等は未実装です。Native バックエンドは未実装。
  詳細は [WEBGPU_GUIDE.md](WEBGPU_GUIDE.md) / [RENDERER_ARCHITECTURE.md](RENDERER_ARCHITECTURE.md) / [BACKEND_GUIDE.md](BACKEND_GUIDE.md) / [CAPABILITY_SYSTEM.md](CAPABILITY_SYSTEM.md)。
  デモ: `examples/webgpu-demo.html`。
- → 応用 API の詳細: [docs/ADVANCED_API.md](docs/ADVANCED_API.md)

## 同梱物

| パス | 内容 |
|---|---|
| `src/` | エンジンのソース（ES モジュール、依存なし） |
| `dist/massive-engine.js` / `.min.js` | 通常の `<script>` 用（グローバル `MassiveEngine`） |
| `dist/massive-engine.esm.js` / `.esm.min.js` | ES モジュール用 |
| `massive-engine.js`, `massive-engine.mjs`（ルート） | 試作版と同じ URL で差し替えられるコピー |
| `index.html` | 試作版互換の粒子デモ（10 秒ベンチ付き） |
| `examples/basic-scene.html` | 基本 3D デモ（メッシュ・テクスチャ・光・影・透明・インスタンス・ピッキング・シーン JSON・品質） |
| `examples/physics-demo.html` | 衝突・物理デモ（メインスレッド／Worker 切替） |
| `examples/resource-demo.html` | リソース管理デモ（参照カウント・stop/dispose/再生成・コンテキスト喪失） |
| `examples/voxel-demo.html` | ブロック追加/削除（BLOCKCRAFT 型の統合部品デモ） |
| `examples/embed-example.html` | HTML 埋め込み（エンジン 2 台同居） |
| `examples/module-example.html` | ES モジュール利用例 |
| `examples/external-site-example.html` | 別サイトから GitHub Pages 上のエンジンを読む雛形 |
| `bench/index.html` | ブラウザ用ベンチマーク／候補ペア正当性チェック（エンジン本体と独立） |
| `bench/physics-bench.mjs` | Node 用の物理ベンチマーク |
| `bench/collision-bench.mjs` / `load-tests.mjs` / `render-bench.mjs` | 1.1: 衝突ベンチ／負荷テスト C・F・G／描画ベンチ |
| `src/game/` | 1.3: ゲームループ・ECS・入力・シーン・ゲームオブジェクト・`Game` |
| `examples/game-*.html` | 1.3: ゲームサンプル／入力／Entity／シーン切替デモ |
| `bench/game-bench.mjs` | 1.3: Game Runtime ベンチ（Node・描画なし） |
| `src/world/` | 1.4: ストリーミング（地形生成・ローダ・LOD・カリング・メモリ・物理・Entity・計測） |
| `src/collision/heightfield.js` | 1.4: 高さ場コライダ（静的専用の新しい剛体形状） |
| `examples/open-world-demo.html` | 1.4: 遊べるオープンワールドデモ（デバッグパネル別枠） |
| `examples/core-modules-demo.html` | 3.0 拡張: Core Foundation・新 Geometry・IK・オクルージョンカリングの統合デモ |
| `bench/streaming-bench.mjs` | 1.4: ストリーミングベンチ（Node・描画なし） |
| `src/world/worker-pool.js` ほか | 1.5: Worker プール・地形ジョブ・Floating Origin・プール・負荷監視 |
| `examples/worker-terrain-demo.html` ほか 3 つ | 1.5: Worker 地形／Floating Origin／LOD 比較／大規模探索デモ |
| `bench/v15-streaming-bench.mjs` / `bench/worker-compare.html` | 1.5: 1.4.0・1.5 同期・1.5 Worker の比較ベンチ（Node / ブラウザ） |
| `tests/unit/` | 単体テスト（355 件。1.5 新規 41 件） |
| `tests/browser/run.mjs` / `run15.mjs` | 実ブラウザテスト（既存 49 件 + 1.5 新規 13 件） |
| `docs/` | API・機能一覧・制限・テスト・公開手順・移行・BLOCKCRAFT 統合 |

## ビルドとテスト

```
npm install            # esbuild（ビルド専用の開発依存）。テスト実行には playwright も必要
npm run build          # dist/ とルートのコピーを再生成
npm test               # 単体テスト 355 件（ブラウザ不要）
npm run test:browser   # Chromium で 49 件（playwright が必要）
npm run test:browser15 # 1.5 の実ブラウザテスト 13 件
npm run bench:physics  # Node で物理ベンチ
npm run bench:collision  # 衝突ベンチ（1k〜10 万）
npm run bench:load       # 負荷テスト C/F/G
npm run bench:render     # 描画ベンチ（SwiftShader）
npm run bench:game       # 1.3 Game Runtime ベンチ
npm run bench:streaming  # 1.4 ストリーミングベンチ（Node・描画なし）
npm run bench:v15        # 1.5: 1.4.0 / 1.5 同期 / 1.5 Worker の比較（Node・描画なし）
```

## ドキュメント

### 引き継ぎ資料（リポジトリ直下）
- [DEVELOPMENT_REPORT.md](DEVELOPMENT_REPORT.md) — 開発・変更の総括と現在の状態
- [API_INVENTORY.md](API_INVENTORY.md) — 公開 API / 内部 API の一覧
- [FEATURE_MATRIX.md](FEATURE_MATRIX.md) — 機能の実装状況マトリクス
- [TEST_REPORT.md](TEST_REPORT.md) — 実行したテストと結果
- [ARCHITECTURE.md](ARCHITECTURE.md) — アーキテクチャと依存関係
- [KNOWN_ISSUES.md](KNOWN_ISSUES.md) — 既知の問題と技術的制約
- [NEXT_ROADMAP.md](NEXT_ROADMAP.md) — 優先順位付きの次の作業
- [RENDERER_ARCHITECTURE.md](RENDERER_ARCHITECTURE.md) — マルチバックエンド描画アーキテクチャ（P1）
- [BACKEND_GUIDE.md](BACKEND_GUIDE.md) — バックエンドの使い方・追加手順
- [CAPABILITY_SYSTEM.md](CAPABILITY_SYSTEM.md) — GPU 能力検出と 3 段階分類

### API・ガイド
- [1.5 API 仕様（追加・変更分）](docs/API_1.5.md)
- [Worker 地形生成（1.5）](docs/WORKER_TERRAIN.md)
- [Floating Origin（1.5）](docs/FLOATING_ORIGIN.md)
- [1.5 テスト結果レポート](docs/TEST_REPORT_1.5.md)
- [1.4 → 1.5 移行ガイド](docs/MIGRATION.md)
- [Open World Streaming API リファレンス（1.4）](docs/STREAMING_API.md)
- [Game Runtime 使い方（1.3）](docs/GAME_RUNTIME.md)
- [Game Runtime API リファレンス（1.3）](docs/GAME_API.md)
- [剛体物理 RigidBodyWorld（1.2）](docs/RIGID_BODY.md)
- [API リファレンス（1.1/1.2 追加 API 含む）](docs/API.md)
- [性能の実測結果](docs/PERFORMANCE.md)
- [変更履歴](CHANGELOG.md)
- [実装済み／未実装の機能一覧](docs/FEATURES.md)
- [既知の制限と対応ブラウザ](docs/LIMITATIONS.md)
- [テスト手順と結果](docs/TESTING.md)
- [公開手順（GitHub Pages）](docs/DEPLOY.md)
- [試作版 2.0 からの移行](docs/MIGRATION.md)
- [BLOCKCRAFT 統合ガイド](docs/BLOCKCRAFT統合ガイド.md)
- [サードパーティ・ライセンス](THIRD_PARTY.md)
