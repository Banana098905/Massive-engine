# MASSIVE ENGINE 3.0 — テストレポート

最終更新: 引き継ぎ時点
このファイルには**実際に実行した**テストと結果だけを記録しています。実行していないものは「未検証」と明記します。

## 1. 実行環境

| 項目 | 内容 |
|---|---|
| OS | macOS（Apple Silicon） |
| Node.js | v24.21.0 |
| npm | 11.19.0 |
| ブラウザ | Chromium（Playwright 1.65.2、ヘッドレス） |
| GL | SwiftShader（ソフトウェア描画、`--use-angle=swiftshader --enable-unsafe-swiftshader`） |
| 実 GPU / Firefox / Safari / モバイル | **未検証** |

## 2. 結果サマリ

| スイート | コマンド | 結果 |
|---|---|---|
| 単体（P1 最終） | `npm test` | **426/426 PASS**（P1 の最終実行）。以前の 418 件時代は 416〜417 PASS / 1〜2 FAIL と変動あり |
| ブラウザ本体（P1） | `node tests/browser/run.mjs` | **58 件中 57 PASS / 1 FAIL**（失敗は既知の間欠的 GL エラー。当該 Game テストは単独実行で 10/10 成功）。それ以前に 57 PASS / 0 FAIL の実行もあり |
| ブラウザ 1.5 用 | `node tests/browser/run15.mjs` | **13 PASS / 0 FAIL** |
| ビルド | `npm run build` | **成功** |

単体テストの失敗はすべて既存のタイミング依存ストリーミングテストで、機能の失敗ではありません（7 節参照）。

## 3. ベースライン（受領直後）

受領した 3.0.0 ソースをそのまま実行:

- **370 件中 367 PASS / 3 FAIL**
- 失敗:
  1. `Fog, water, and sky expose serializable environment state...` — `ReferenceError: smoothstep is not defined`（`SkySystem`）
  2. `J スリープ: Sleeping中も最後に確認した接触のStayを配送する` — Stay が途切れる
  3. `Engine 統合: enableRigidBodyPhysics は既存 enablePhysics と共存できる` — `'3.0.0' !== '2.0.0'`（テストが旧バージョンを期待）
- 対応: 1・2 は製品コードを修正、3 はテストの期待値を 3.0.0 へ更新。修正後 **370/370 PASS**。

## 4. 単体テスト（P1 前の記録・418 件）

追加したテストファイル:

| ファイル | 内容 |
|---|---|
| `tests/unit/core.test.js` | ModuleManager（順序・依存失敗・循環・ライフサイクル・ファサード・プラグイン）、Config、Logger |
| `tests/unit/formats.test.js` | STL（ASCII/バイナリ/往復/weld）、PLY（ASCII/バイナリ）、glTF（accessor/indices/法線/UV/ノード変換/非変換）、GLB コンテナ、HDR（フラット/RLE） |
| `tests/unit/geometry-extra.test.js` | torus/capsule/cone/circle/ring の形状、`fromParams`、`applyMatrix`、`weldVertices`、`toNonIndexed`、`flipWinding`、全プリミティブの巻き順 |
| `tests/unit/ik.test.js` | CCD の到達・ボーン長保持、weight/maxAngle、Two-Bone の pole、Skeleton 統合・リミット、quat オイラー往復 |
| `tests/unit/occlusion.test.js` | 壁の後ろ/横/手前/はみ出し/巨大、カメラ内部、半透明の除外、InstancedMesh AABB、画面外、ランダムシーンでの誤除外なし検証 |
| `tests/unit/api-surface.test.js` | 新規公開名の存在、named export と default 名前空間の完全一致、Geometry/IK の公開 |
| `tests/unit/resource-formats.test.js` | ResourceManager の STL/HDR/glTF 読み込み・キャッシュ・参照カウント |

既存テストへの追加:
- `tests/unit/collision-world.test.js`: 広域探索の対象に **SAP** を追加（7 シーン × 移動/追加/削除/無効化、イベント、レイキャスト/クエリ、連続衝突）。
- `tests/unit/rigid.test.js`: ブロードフェーズ一致テストに **SAP** を追加。バージョン期待値を更新。

### 実行ごとの変動

複数回の実行で **416〜417 PASS / 1〜2 FAIL**。失敗するのは次の 2 件のみ:

- `長時間移動: 100km 走ってもメモリ見積り・チャンク数・キャッシュは上限内で増え続けない`
- `[5] 高速移動（150 m/s）でもプレイヤーの足元と前方のチャンクが追いつく（Worker / 同期の比較）。先読みが働く`

切り分け:
- 単体で実行すると成功する場合がある（後者は 3 回連続成功、前者は 3 回中 1 回成功）。
- 変更前のベースライン commit でも同じ失敗を再現（前者は 3 回中 1 回成功、後者は単体 3/3 成功）。
- 固定閾値（フレーム率 0.95 に対し 0.9466、チャンク読込数 > 1000）が CPU 負荷に依存する。
- **結論: 環境依存のフレーキー。テストの閾値は変更していない。**

## 5. ブラウザテスト

### 5.1 本体（`tests/browser/run.mjs`）

| 実行 | 結果 | 備考 |
|---|---|---|
| ヒンジ修正前 | 52 PASS / 1 FAIL | ヒンジテストがボディ中心を支点と比較していた（テストの誤り）。エンジンは正常 |
| ヒンジ修正後（アイドル） | **54 PASS / 0 FAIL** | 新規 3 件（Core / 新 Geometry / Occlusion）と新サンプルページを含む |
| API 名前空間修正後の再実行 | 53 PASS / 1 FAIL | `Game: シーンを 12 回切り替えても GPU ジオメトリ/バイト・剛体・ Node が増えない` が「GPU オブジェクト数が増減: 0 vs 4」で失敗。単体で 3/3 成功（フレーキー） |

新規ブラウザテスト:
- `Core: modules・config・logger・プラグイン・setScene/setCamera・disposeAsync が公開APIで動く`
- `Geometry: 新プリミティブ（torus/capsule/cone/circle/ring）が描画でき GL エラーなし`
- `Occlusion: 壁の後ろのメッシュが visibilityFilter で除外され、無効化で戻る`
- ページ起動スモーク: `examples/core-modules-demo.html` を追加

### 5.2 1.5 用（`tests/browser/run15.mjs`）
- **13 PASS / 0 FAIL**（`tests/browser/report15.json`）

## 6. ビルド

`npm run build`（esbuild 0.28.2、ビルド時のみ）:

| 出力 | サイズ | gzip |
|---|---|---|
| `dist/massive-engine.js`（IIFE） | 1,056.5 KB | 282.3 KB |
| `dist/massive-engine.min.js` | 618.6 KB | 203.1 KB |
| `dist/massive-engine.esm.js` | 1,004.2 KB | 278.1 KB |
| `dist/massive-engine.esm.min.js` | 618.0 KB | 202.3 KB |
| ルート `massive-engine.js` / `massive-engine.mjs` | 上記のコピー | |

ビルドは成功。`src/generated/worker-source.js` と `terrain-worker-source.js` も再生成された。

## 7. 未検証（実行していない）

- 実 GPU（Chrome/Edge の GPU 描画）、Firefox、Safari/WebKit、iOS/Android 実機
- 実ブラウザでの音声再生（この環境に音声出力なし）
- オクルージョンカリング/SAP の実シーンでの FPS・フレーム時間改善量
- Studio との統合（Studio の実体が無い）
- BLOCKCRAFT 実ゲームとの統合（ファイル未受領）
- 数時間の連続稼働・メモリリークの長期検証
- WebGPU（未実装）

## 8. P1 Renderer Architecture（追加分）

### 8.1 単体テスト（8 件）
`tests/unit/renderer-architecture.test.js`:
- Renderer Interface の必須メソッド・プロパティ検証
- Node（WebGL2 なし）で auto / 明示 webgl2 が `E_BACKEND_UNAVAILABLE`
- webgpu / native が未実装として明示エラー、偽装しない（`mm.backend === null` も確認）、不正名は `E_BACKEND_INVALID`
- auto が WebGL2 を選択し、二重初期化しない。`dispose()` が冪等
- `allowFallback:true` のときだけフォールバックし `fallback` イベント
- Capability Detection の 3 段階分類・limits・extensions・WebGPU/Native の状態分離
- ResourceRegistry の追跡・冪等解放・一括解放
- `WebGL2Backend` が `WebGL2Renderer` を継承し共通インターフェースを満たす

全 8 件 PASS。全体は **426 件**（418 + 8）で、既知のフレーキーを除き成功。

### 8.2 ブラウザテスト（3 件）
`tests/browser/run.mjs --only "Renderer:"`:
- `Renderer: WebGL2 バックエンドの共通インターフェース・能力・リソース生成/解放` → **PASS**（maxTextureSize 8192、問い合わせた拡張 16、core 分類 7）
- `Renderer: auto は WebGL2 を選び、WebGPU/Native を実装済みと表示しない` → **PASS**（この Chromium では `navigator.gpu` は存在するが、WebGPU バックエンドは未実装と正しく表示）
- `Renderer: コンテキスト喪失でユーザー生成リソースは無効になり、復元後も自動再生成されない` → **PASS**
- `Renderer: 未実装バックエンドは明示エラー、不正名は E_BACKEND_INVALID` → **PASS**

P1 のフルブラウザスイート: 58 件中 **57 PASS / 1 FAIL**（最終実行）。失敗は `Game: 実ブラウザで起動…` の間欠的な `GL INVALID_OPERATION (1282)` で、当該テストは単独実行で 10/10 成功し、引き継ぎベースラインも同じ条件下で失敗したことがある。それ以前のフル実行では **57 PASS / 0 FAIL** も記録している。

### 8.3 P1 で発見・修正した性能問題
`auto` 判定のたびに一時 WebGL2 コンテキストを作っていたため、`create/dispose 50回` のブラウザテストが **954 秒でタイムアウト**。プローブを問い合わせ専用にして生成は実試行で判定するよう修正した結果、**3.3 秒で PASS**。

### 8.4 外部負荷の影響（P1 回帰ではない）
Roblox が CPU を約 90% 使用している状態では、`Profiler統合` と `Game: 実ブラウザで起動` が失敗。同じ負荷状態で引き継ぎ ZIP のベースラインをビルドして実行しても同じ 2 件が失敗したため、環境起因と判定。

さらに、`Game: 実ブラウザで起動` が `GL INVALID_OPERATION (1282)` で間欠的に失敗する現象を観測した。`gl.getError()` を挟むと症状が消える Heisenbug で、GPU タイマークエリ無効化・能力検出無効化でも完全には消えなかった。負荷が下がった後は **P1 10/10・ベースライン 10/10 で成功**し再現しない。未解決事項として [KNOWN_ISSUES.md](KNOWN_ISSUES.md) の B-3 に記録した（実 GPU での再確認が必要）。

### 8.5 性能比較（描画ベンチ、SwiftShader）
`bench/render-bench.mjs` を引き継ぎZIPのベースラインと P1 で各 1 回実行（同一マシン、Roblox 等の外部負荷あり）。

| シナリオ | ドローコール | 三角形 | 転送B/フレーム | CPU中央値 ms（base → P1） |
|---|---|---|---|---|
| 個別メッシュ 10,000 | 10000 → 10000 | 120000 → 120000 | 0 → 0 | 65.6 → 47.9 |
| InstancedMesh 10,000 静止 | 3 → 3 | 120000 → 120000 | 0 → 0 | 0.1 → 0.1 |
| InstancedMesh 10,000（1% 更新） | 3 → 3 | 120000 → 120000 | 8000 → 8000 | 0.4 → 0.4 |
| InstancedMesh 10,000（全更新） | 3 → 3 | 120000 → 120000 | 800000 → 800000 | 1.0 → 1.9 |
| 静的バッチング | 1 → 1 | 120000 → 120000 | 0 → 0 | 0.0 → 0.1 |
| InstancedMesh 100,000 | 16 → 16 | 786432 → 786432 | 0 → 0 | 0.1 → 0.1 |
| パーティクル 20,000 | 5 → 5 | 720000 → 720000 | 1600000 → 1600000 | 4.2 → 1.0 |

**結論**: ドローコール・三角形・転送バイト数は全シナリオで完全一致（描画内容は不変）。CPU 時間はソフトウェア描画と外部負荷のノイズで両方向に変動し、P1 による系統的な悪化は認められない。実 GPU での比較は未実施。

## 9. 再現コマンド

```bash
npm install                 # esbuild（ビルド用）
npm run build
npm test                    # 単体（ブラウザ不要）
npm install --no-save playwright && npx playwright install chromium
node tests/browser/run.mjs  # ブラウザ本体
node tests/browser/run15.mjs
node tools/serve.mjs 8080   # 手動確認
```

## 10. P2 WebGPU Backend（追加分）
- WebGPU モック単体テスト（`tests/unit/webgpu-backend.test.js`）: 7 件 PASS。初期化・能力・リソース解放・WGSL エラー・RenderPass エンコード・デバイスロスト・未対応環境のエラー。**実 GPU の確認ではない**。
- WebGPU 実ブラウザ E2E（`tests/browser/run-webgpu.mjs`、Chromium + `--enable-unsafe-webgpu`、SwiftShader アダプタ）: **8 PASS / 0 FAIL**。複数オブジェクト・深度・テクスチャ・ライティング・インスタンシング・WebGL2 併存・優先順位・dispose。
- WebGPU デモのスモーク: PASS（`examples/webgpu-demo.html`、4 シーン + WebGL2 比較）。
- 標準 WebGL2 ブラウザスイート（`run.mjs`）: 直近のフル実行は 53 PASS / 5 FAIL。内訳: WebGPU 追加による期待値の古い Renderer テスト 2 件（修正済み・個別 4/4 PASS）、外部 CPU 負荷依存の既存 Game/Profiler テスト 3 件（単独・低負荷時は成功、ベースラインでも再現）。
- WebGPU E2E は SwiftShader アダプタであり、**実 GPU の性能・描画確認ではない**。
