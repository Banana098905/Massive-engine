> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# MASSIVE ENGINE 3.0 — テストレポート

最終更新: P5-B GPU Rigid Body Simulation
このファイルには**実際に実行した**テストと結果だけを記録しています。実行していないものは「未検証」と明記します。

## 0. P5-F 追記（最新）

| スイート | 結果 |
|---|---|
| 単体（直列） | **523 / 523 PASS**（Fluid 5 件を含む） |
| Fluid ブラウザ E2E | 未追加（Lab は手動確認用） |
| 既存 GPU 回帰 | 全スイート PASS |
| ビルド | 成功 |

Fluid は CPU SPH のみで、GPU ソルバは未実装。`effectiveMode` は常に `cpu`。以下は過去の記録。

## 0. P5-D 追記（最新）

| スイート | 結果 |
|---|---|
| 単体（直列） | **518 / 518 PASS**（Soft Body 5 件を含む） |
| Soft Body ブラウザ E2E | 未追加（Lab は手動確認用） |
| 既存 GPU 回帰 | 全スイート PASS |
| ビルド | 成功 |

Soft Body は CPU XPBD のみで、GPU ソルバは未実装。`effectiveMode` は常に `cpu`。以下は過去の記録。

## 0. P5-C 追記（最新）

環境: macOS 26.7.2 / Apple M2 / Chromium headless（Playwright 1.65.2）/ WebGPU Metal `apple / metal-3`。

| スイート | 結果 |
|---|---|
| 単体（直列） | **513 / 513 PASS** |
| 実 GPU Rigid/Collision E2E | **8 / 8 PASS**（GPU Broad Phase、overflow フォールバック、Lab を含む） |
| 既存 GPU 回帰 | 全スイート PASS |
| WebGL2 | 既知の間欠的 GL エラーあり（CPU Broad Phase で動作） |
| ビルド | 成功 |

GPU Broad Phase は 906 ペアを重複なしで生成（100 body 規模）。1K 以上は overflow 時に CPU へ戻る。
Narrow Phase / Solver は CPU である。以下は過去の記録。

## 0. P5-B 追記（最新）

環境: macOS 26.7.2 / Apple M2（10-core GPU）/ Chromium headless（Playwright 1.65.2）/
WebGPU Metal アダプタ `apple / metal-3`、Node.js v24.21.0。

| スイート | コマンド | 結果 |
|---|---|---|
| 単体（直列） | `npm test` | **510 / 510 PASS**（Rigid 6 件を含む） |
| GPU Rigid Body E2E | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-gpu-rigid-body.mjs` | **5 / 5 PASS** |
| 既存 GPU 回帰（11 スイート） | `run-*.mjs` | 全て PASS |
| WebGL2 ブラウザ | `node tests/browser/run.mjs` | 58 件中 57 PASS / 1 FAIL（既知の間欠的 GL エラー。過去に 58/58、P2.1 ベースラインでも再現） |
| ビルド | `npm run build` | **成功** |

P5-B の実 GPU 確認: 128 body × 60 step で minY 0.55・最大接触 232・非有限値 0、
Distance 拘束（距離 1.0）、衝突結果の InstancedMesh 反映（7,604 px、instance y = state y）、
body 削除、WebGL2 CPU Solver。レポート `tests/browser/report-gpu-rigid-body.json`。
Collision / Constraint は CPU で、GPU 積分との Hybrid である。以下は過去の記録。

## 0-H. P5-A 追記

環境: macOS 26.7.2 / Apple M2（10-core GPU）/ Chromium headless（Playwright 1.65.2）/
WebGPU Metal アダプタ `apple / metal-3`、Node.js v24.21.0。

| スイート | コマンド | 結果 |
|---|---|---|
| 単体（直列） | `npm test` | **504 / 504 PASS**（GPU Physics 8 件を含む） |
| GPU Physics E2E | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-gpu-physics.mjs` | **5 / 5 PASS** |
| 既存 GPU 回帰（11 スイート） | `run-*.mjs` | 全て PASS |
| WebGL2 ブラウザ | `node tests/browser/run.mjs` | 58 件中 57 PASS / 1 FAIL（既知の間欠的 GL エラー。過去に 58/58、P2.1 ベースラインでも再現） |
| ビルド | `npm run build` | **成功** |

P5-A の実 GPU 確認: 32 body × 10 step で CPU ミラー最大誤差 7.15e-7、固定ステップ/substeps/pause、
InstancedMesh matrix への GPU 直接出力と描画（6,680 px）、Buffer 再利用、Device Lost、WebGL2 CPU ミラーと既存描画、
Physics Lab デモ。レポート `tests/browser/report-gpu-physics.json`。以下は過去の記録。

## 0-G. P4-D 追記

環境: macOS 26.7.2 / Apple M2（10-core GPU）/ Chromium headless（Playwright 1.65.2）/
WebGPU Metal アダプタ `apple / metal-3`、Node.js v24.21.0。

| スイート | コマンド | 結果 |
|---|---|---|
| 単体（直列） | `npm test` | **496 / 496 PASS**（約 104 秒） |
| Advanced Final QA E2E | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-final-qa.mjs` | **6 / 6 PASS** |
| GPU 全 E2E（10 スイート） | `run-compute` ほか | **80 / 80 PASS** |
| WebGL2 ブラウザ | `node tests/browser/run.mjs` | 58 件中 57 PASS / 1 FAIL（既知の間欠的 GL エラー。過去に 58/58、P2.1 ベースラインでも再現） |
| ビルド | `npm run build` | **成功** |

P4-D の Final QA 確認: Advanced Lab で全 GPU 機能が同一 Scene で描画、機能トグル/Mode の伝播、
300 フレーム連続 + トグルでリソース数 39 → 39、Resize（HZB 640×400）と Camera 切替、
Device Lost で描画停止・`E_DEVICE_LOST`、WebGL2 で Compute 非対応を明示し既存描画が動作。
レポート `tests/browser/report-final-qa.json`。
単体テストは Worker テストの並列ハングを避けるため P4-D から直列実行。以下は過去の記録。

## 0-F. P4-C 追記

環境: macOS 26.7.2 / Apple M2（10-core GPU）/ Chromium headless（Playwright 1.65.2）/
WebGPU Metal アダプタ `apple / metal-3`、Node.js v24.21.0。

| スイート | コマンド | 結果 |
|---|---|---|
| 単体（CPU/モック） | `npm test` | **491 件中 489 PASS / 2 FAIL**（並列実行時）。失敗は KNOWN_ISSUES B-1 のタイミング依存ストリーミング 2 件で、個別実行は PASS（`streaming.test.js` 57/57, `v15-streaming.test.js` 9/9）。GPU Driven 6 件は PASS |
| GPU Driven E2E | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-gpu-driven.mjs` | **9 / 9 PASS**（8 機能 + デモ） |
| 既存 GPU 回帰 | Compute 9 / Particle 11 / Culling 7 / Skinning 9 / Integration 5 / Occlusion 7 / Meshlet 8 / WebGPU 描画 9 | すべて PASS |
| WebGL2 ブラウザ | `node tests/browser/run.mjs` | 最新の実行結果は下記（過去に既知の間欠的 GL エラーあり） |
| ビルド | `npm run build` | **成功** |

P4-C の実 GPU 確認: GPU Command 生成 → Indirect Draw → 描画（91,617 px）、GPU/CPU 可視数一致、
GPU LOD、HZB Occlusion（ON 167 / OFF 1,554）、Command Overflow（1,455 件・描画は破綻しない）、
動的 Transform の差分更新、Device Lost、WebGL2 フォールバック、リソース解放、デモ。
レポート `tests/browser/report-gpu-driven.json`。以下は過去の記録。

## 0-E. P4-B 追記

環境: macOS 26.7.2 / Apple M2（10-core GPU）/ Chromium headless（Playwright 1.65.2）/
WebGPU Metal アダプタ `apple / metal-3`、Node.js v24.21.0。

| スイート | コマンド | 結果 |
|---|---|---|
| 単体（CPU/モック） | `npm test` | **485 / 485 PASS**（Meshlet 7 件を含む） |
| GPU Meshlet E2E | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-meshlets.mjs` | **8 / 8 PASS**（7 機能 + デモ） |
| 既存 GPU 回帰（Compute / Particle / Culling / Skinning / Integration / Occlusion / 描画） | 各 `run-*.mjs` | 9 / 11 / 7 / 9 / 5 / 7 / 9 すべて PASS |
| WebGL2 ブラウザ | `node tests/browser/run.mjs` | 最新の実行結果は下記（過去に既知の間欠的 GL エラーあり） |
| ビルド | `npm run build` | **成功** |

P4-B の実 GPU 確認: GPU/CPU 可視 Meshlet 一致（18/18）、Normal Cone ON/OFF（cone 4→0）、
HZB ON/OFF（occluded 10→0）、LOD（22→1 Meshlet）、GPU Skinning / Culling との共存
（Skinned 1・Indirect 2）、WebGL2 フォールバック、リソース解放、デモ。
レポート `tests/browser/report-meshlets.json`。以下は過去の記録。

## 0-D. P4-A 追記

環境: macOS 26.7.2 / Apple M2（10-core GPU）/ Chromium headless（Playwright 1.65.2）/
WebGPU Metal アダプタ `apple / metal-3`、Node.js v24.21.0。

| スイート | コマンド | 結果 |
|---|---|---|
| 単体（CPU HZB・モック） | `npm test` | **478 / 478 PASS**（HZB 5 件、Occlusion モード 1 件を含む） |
| GPU Occlusion E2E | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-occlusion.mjs` | **7 / 7 PASS**（6 機能 + デモ） |
| GPU Compute（P3-A 回帰） | `... run-compute.mjs` | 9 / 9 PASS |
| GPU Particle（P3-B 回帰） | `... run-particles.mjs` | 11 / 11 PASS |
| GPU Culling（P3-C 回帰） | `... run-culling.mjs` | 7 / 7 PASS |
| GPU Skinning（P3-D 回帰） | `... run-skinning.mjs` | 9 / 9 PASS |
| GPU Integration（P3-E 回帰） | `... run-integration.mjs` | 5 / 5 PASS |
| WebGPU 描画（回帰） | `... run-webgpu.mjs` | 9 / 9 PASS |
| WebGL2 ブラウザ | `node tests/browser/run.mjs` | 58 件中 57 PASS / 1 FAIL（既知の間欠的 GL エラー。過去に 58/58 の回もあり、P2.1 ベースラインでも再現） |
| ビルド | `npm run build` | **成功** |

P4-A の実 GPU 確認: HZB 生成（9 階層）、遮蔽物の後ろ 2048 件を Occlusion で除外、
ON/OFF 切替、Frustum OFF でも Occlusion 単独で除外、カメラ移動直後の自動無効化と静止後の再開、
Resize、空シーン、WebGL2 非対応の明示、デモ。
レポート `tests/browser/report-occlusion.json`。以下は過去の記録。

## 0-C. P3-E 追記

環境: macOS 26.7.2 / Apple M2（10-core GPU）/ Chromium headless（Playwright 1.65.2）/
WebGPU Metal アダプタ `apple / metal-3`、Node.js v24.21.0。

| スイート | コマンド | 結果 |
|---|---|---|
| 単体（モック） | `npm test` | **472 / 472 PASS** |
| GPU Compute E2E | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-compute.mjs` | **9 / 9 PASS** |
| GPU Particle E2E | `... run-particles.mjs` | **11 / 11 PASS** |
| GPU Culling E2E | `... run-culling.mjs` | **7 / 7 PASS** |
| GPU Skinning E2E | `... run-skinning.mjs` | **9 / 9 PASS** |
| GPU Integration E2E | `... run-integration.mjs` | **5 / 5 PASS** |
| WebGPU 描画 E2E（回帰） | `... run-webgpu.mjs` | **9 / 9 PASS** |
| WebGL2 ブラウザ | `node tests/browser/run.mjs` | **58 / 58 PASS**（P3-E 最終実行。過去に既知の間欠的 GL エラーで 57/58 の回あり） |
| ビルド | `npm run build` | **成功** |

P3-E の統合確認: 同一 Scene で Particle active 58 / Culling visible 2,039 / Skinned 3 /
Indirect Draw 1。全リソース破棄後 Registry 0。Device Lost で 3 機能すべて `E_DEVICE_LOST`。
WebGL2 では Particle / GPU Culling が `E_BACKEND_UNSUPPORTED`、Culling / Skinning は cpu。
レポート `tests/browser/report-integration.json`。以下は過去の記録。

## 0-B. P3-D 追記

環境: macOS 26.7.2 / Apple M2（10-core GPU）/ Chromium headless（Playwright 1.65.2）/
WebGPU Metal アダプタ `apple / metal-3`、Node.js v24.21.0。

| スイート | コマンド | 結果 |
|---|---|---|
| 単体（モック） | `npm test` | **471 / 471 PASS**（P3-D の Skinning 7 件を含む） |
| 実 GPU Skinning | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-skinning.mjs` | **9 / 9 PASS**（7 機能 + デモ A/B） |
| 実 GPU Compute（P3-A） | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-compute.mjs` | **9 / 9 PASS**（維持） |
| 実 GPU Particle（P3-B） | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-particles.mjs` | **11 / 11 PASS**（維持） |
| 実 GPU Culling（P3-C） | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-culling.mjs` | **7 / 7 PASS**（維持） |
| 実 GPU 描画（P2.1） | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-webgpu.mjs` | **9 / 9 PASS**（維持） |
| WebGL2 ブラウザ | `node tests/browser/run.mjs` | 58 件中 57 PASS / 1 FAIL（既知の間欠的 GL エラー。P2.1 ベースラインでも再現） |
| ビルド | `npm run build` | **成功** |

P3-D の実 GPU 確認: CPU/GPU パリティ（位置 1.98e-7 / 法線 7.10e-8）、SkeletalAnimator 連動、
Renderer 描画（CPU/GPU 画像差 0）、GPU Culling 併用（Indirect Draw + Skinning Dispatch）、
複数キャラ 3 体、WebGL2 フォールバック、リソース解放、デモ A/B。
レポート `tests/browser/report-skinning.json`。以下は過去の記録。

## 0-A. P3-C 追記

環境: macOS 26.7.2 / Apple M2（10-core GPU）/ Chromium headless（Playwright 1.65.2）/
WebGPU Metal アダプタ `apple / metal-3`、Node.js v24.21.0。

| スイート | コマンド | 結果 |
|---|---|---|
| 単体（モック/CPU） | `npm test` | **456 / 456 PASS**（P3-C の Culling 8 件を含む） |
| 実 GPU Culling | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-culling.mjs` | **7 / 7 PASS** |
| 実 GPU Compute（P3-A） | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-compute.mjs` | **9 / 9 PASS**（維持） |
| 実 GPU Particle（P3-B） | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-particles.mjs` | **11 / 11 PASS**（維持） |
| 実 GPU 描画（P2.1） | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-webgpu.mjs` | **9 / 9 PASS**（維持） |
| WebGL2 ブラウザ | `node tests/browser/run.mjs` | 58 件中 57 PASS / 1 FAIL（既知の間欠的 GL エラー。P2.1 ベースラインでも再現） |
| ビルド | `npm run build` | **成功** |

P3-C の実 GPU 確認: InstancedMesh の GPU/CPU 可視数一致（2084/2084）、Indirect Draw、
既知配置（64/64）、汎用 Sphere/AABB（100/100）、モード別描画（ピクセル 8262 で同一・CPU/GPU 445/445）、
空シーン、リソース解放、WebGL2 フォールバック、デモ。レポート `tests/browser/report-culling.json`。
モックと実 GPU は区別して記録している。以下は過去の記録。

## 0-A. P3-B 追記

環境: macOS 26.7.2 / Apple M2（10-core GPU）/ Chromium headless（Playwright 1.65.2）/
WebGPU Metal アダプタ `apple / metal-3`、Node.js v24.21.0。

| スイート | コマンド | 結果 |
|---|---|---|
| 単体（モック含む） | `npm test` | **456 / 456 PASS**（P3-B の Particle モック 11 件を含む） |
| 実 GPU Particle | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-particles.mjs` | **11 / 11 PASS** |
| 実 GPU Compute（P3-A） | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-compute.mjs` | **9 / 9 PASS**（維持） |
| 実 GPU 描画（P2.1） | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-webgpu.mjs` | **9 / 9 PASS**（維持） |
| WebGL2 ブラウザ | `node tests/browser/run.mjs` | 58 件中 57 PASS / 1 FAIL（既知の間欠的 GL エラー。P2.1 ベースラインでも再現） |
| ビルド | `npm run build` | **成功** |

Particle の実 GPU 確認: GPU Spawn と JS ミラーの一致、位置/速度/寿命更新、リサイクル、決定性、
GPU 描画（1908 px / draw 1 / CPU readback なし）、6 プリセット、WebGL2 非対応、リソース解放、
Device Lost、デモ。レポートは `tests/browser/report-particles.json`（`adapterMode` を記録）。
モックは実 GPU の代用ではありません。以下の節は P1/P2 時点の履歴です。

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

## 11. P2.1 WebGPU QA（実GPU検証）
環境: macOS 26.7.2 (Apple Silicon), Apple M2 (10-core GPU), Metal 4, Node v24.21.0, Playwright 1.65.2, Chromium headless。
- **実GPU WebGPU E2E: 9/9 PASS**（`MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-webgpu.mjs`）。adapter は `apple/metal-3`、maxTexture 8192、format bgra8unorm。初期化・複数オブジェクト・深度・テクスチャ・ライティング・インスタンシング・WebGL2併存・優先順位・dispose・デモ。
- SwiftShader WebGPU E2E も 9/9 PASS（前回）。
- **クリーンインストール再現性**: node_modules を除いたコピーで `npm ci` → `npm run build` → `npm test` を実行。`npm ci` 成功、ビルド成功（ESM 1056.9 KB / min 654.9 KB）、テスト 434 件中 432 PASS・2 FAIL（既知のタイミング依存ストリーミング）。`package.json` の devDependencies に Playwright を追加。
- パフォーマンス比較（WebGL2 vs WebGPU の Frame Time 等）は**未測定**。今回の確認は機能E2Eで、同一条件の計測は次段階で実施する。SwiftShader と実GPUの数値を混同しない。

## 12. P2.1 性能比較（実GPU・Metal・同一シーン）
環境: Apple M2 / Metal 4 / Chromium headless。解像度 640×400、90フレーム、同一シーン（Mesh 200 + InstancedMesh 5,000）。CPU 時間は `renderOnce()` の submit までの時間で、**GPU 実行時間ではない**。
| 指標 | WebGL2 | WebGPU |
|---|---|---|
| 初期化時間 | 57.9 ms | 17.6 ms |
| CPU フレーム中央値 | 0.30 ms | 0.30 ms |
| CPU フレーム P95 | 0.90 ms | 0.50 ms |
| Draw Calls | 202 | 201 |
| Triangles | 62,400 | 62,400 |
| Instances | 5,000 | 5,000 |
| gpuBytes（エンジン概算） | 2,872,200 | 1,855,496 |
GPU 実行時間・バッファ/テクスチャ転送量・シーン読み込み時間は未測定。gpuBytes は確保量の概算で、ブラウザが実際に確保したメモリではない。SwiftShader の数値ではない。
