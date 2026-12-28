# P0 ドキュメント整備 監査レポート

最終更新: 2026-12-23（P0）／対象コード: P5-J1 基準ZIP

このレポートは P0 の段階固有成果物。変更一覧は `CHANGES.md`、実行結果は `TEST_REPORT.md`。

## 1. 実施内容サマリ

- `FEATURE_MATRIX.md` を正式情報源として再構築（6 分類・根拠・検証環境を全行に付与）。
- `KNOWN_ISSUES.md` を P5-J1 時点へ現行化（フレーキー 2 件・GL 1282・ライセンス未設定・未検証環境を残した）。
- `docs/LIMITATIONS.md` を要約 + 参照に縮小（削除はしていない）。
- 残り 128 本の Markdown 冒頭に「歴史的記録。現在の状態は FEATURE_MATRIX.md を参照」の定型注記を追加。
- `src/fluid.js`、`src/soft-body.js`、`src/render/backend-manager.js`、`src/particles.js` の**古い冒頭コメントのみ**修正（コード挙動の変更なし）。
- 旧 `TEST_REPORT.md` は `TEST_REPORT_P5_J1_HISTORICAL.md` として保存し、新しい `TEST_REPORT.md` を書いた。

## 2. 矛盾の判定（ソース実体ベース）

| 論点 | 旧記述の矛盾 | ソース実体 | 判定 | 反映先 |
|---|---|---|---|---|
| WebGPU | `docs/LIMITATIONS.md` と旧 `FEATURE_MATRIX.md` は「未実装」、`KNOWN_ISSUES.md` は「実装済み」 | `src/render/backends/webgpu.js` が存在。`src/render/backend-manager.js` の `BUILTIN_BACKENDS.webgpu.implemented = true`。`webgpu-backend.test.js`（モック）と `report-webgpu.json` 9/9 | **実装済み（基本フォワード描画のみ = PARTIAL）**。影・ポストプロセス・モーフ・ライン描画は未実装。WebGL2 と併存し、偽装はしない | `FEATURE_MATRIX.md`、`KNOWN_ISSUES.md`、`docs/LIMITATIONS.md`、`src/render/backend-manager.js` コメント |
| Fluid の GPU | `src/fluid.js` 冒頭は「GPU Compute ソルバは未実装」。一方 `src/fluid-gpu.js`（GPU SPH）が存在 | `FluidWorld.enableGPU()` が `GPUSPHFluid` を初期化し `effectiveMode='gpu'` を設定。overflow 時は CPU 再実行。`report-fluid-gpu.json` 3/3（Apple M2 / Metal） | **GPU ソルバは実装済み（WebGPU・制限あり）**。ただし `FLUID_MODES` 定数と `FluidSimulationManager.effectiveMode` は `'cpu'` 固定のまま（コードは変更していない） | `FEATURE_MATRIX.md`、`KNOWN_ISSUES.md`、`src/fluid.js` コメント |
| Soft Body の GPU | `src/soft-body.js` 冒頭は「GPU Compute 版は未実装」。一方 `src/soft-body-gpu.js` が存在 | `SoftBody.enableGPU()` が `SoftBodyGPUSolver` を初期化。`report-soft-body-gpu.json` 2/2 | **GPU XPBD は実装済み（WebGPU・制限あり）**。Normal Update と Mesh 同期は CPU。`SOFT_BODY_MODES` と Manager getter は `'cpu'` 固定のまま | `FEATURE_MATRIX.md`、`KNOWN_ISSUES.md`、`src/soft-body.js` コメント |
| IK / GPU スキニング | 旧 `FEATURE_MATRIX.md` の基本行は「GPU スキニング ❌」、P3-D 追記は ✅ | `src/ik.js` + `ik.test.js`、`src/gpu-skinning.js` + `report-skinning.json` 9/9 | **IK は CPU 実装済み。GPU スキニングは WebGPU で実装済み**（WebGL2 は CPU フォールバック）。基本行が古かった | `FEATURE_MATRIX.md` |
| オクルージョン | 旧基本行は 🟡「ソフトウェア・CPU のみ」、P4-A 追記は GPU HZB ✅ | `src/occlusion.js`（CPU ソフトウェア）、`src/hzb.js` + `src/gpu-culling.js`（GPU HZB）、`report-occlusion.json` 7/7 | **二系統あり**。GPU は WebGPU + InstancedMesh 限定・前フレーム HZB。総合は **PARTIAL** | `FEATURE_MATRIX.md`、`KNOWN_ISSUES.md` |
| GPU パーティクル | 旧基本行は「❌ CPU のみ」、P3-B 追記は ✅ | `src/gpu-particles.js` + `gpu-particles.test.js`、`report-particles.json` 11/11 | **WebGPU の GPU パーティクルは実装済み**。CPU `ParticleSystem` は別 API として共存 | `FEATURE_MATRIX.md`、`src/particles.js` コメント |
| テスト件数 | 426 / 496 / 523 / 529 が混在 | P0 で `npm test` を実行 | **現行は 529 件（529/529 成功）**。他は各時点の歴史的記録 | `FEATURE_MATRIX.md` 付録 B、`KNOWN_ISSUES.md`、`TEST_REPORT.md` |

## 3. 返却物

| 種別 | ファイル |
|---|---|
| プロジェクト全体 | このディレクトリ一式（ZIP に梱包） |
| 変更一覧 | `CHANGES.md` |
| テスト結果 | `TEST_REPORT.md` |
| 段階固有成果物 | `P0_DOC_AUDIT.md`（本文書）、`P0_UNIMPLEMENTED_GREP.md`（未実装 grep 全件の突き合わせ表） |

## 4. リンク切れチェック

- 対象: プロジェクト内の全 Markdown 132 本（`node_modules` 等を除く）。
- 相対リンク 116 件を検査（`http(s)`、`mailto:`、ページ内アンカーは対象外）。
- 結果: **116/116 解決。リンク切れ 0 件。**
- 外部 URL はネットワーク依存のため検査していない（リンク先の存在は保証しない）。

## 5. 「未実装」grep の突き合わせ

- Markdown 全体の「未実装」出現を全件抽出し、`P0_UNIMPLEMENTED_GREP.md` に 1 行 1 件で判定を付けた。集計: **Markdown 214 件（HISTORICAL 183 / CURRENT 31）+ src コメント 14 件 = 228 件**。
- 判定の規則:
  - **HISTORICAL**: 冒頭注記付きの文書。作成時点の記述であり、現在の状態の主張として扱わない（矛盾の対象外）。
  - **CURRENT**: `FEATURE_MATRIX.md` / `KNOWN_ISSUES.md` / `docs/LIMITATIONS.md` / `TEST_REPORT.md` / `CHANGES.md` / `P0_DOC_AUDIT.md`。すべて `FEATURE_MATRIX.md` の状態と一致することを確認。
  - **SRC（整合）**: `src/*.js` のコメント。現行の記述、または「P5-C では」のような段階を限定した記述。誤解を招く現在形は修正済み。
- 矛盾の残存: **0 件**（詳細は同ファイル）。テストファイル内の古いコメント 2 件は、P0 の許可が「src コメント修正のみ」のため変更せず、同ファイルの「対象外」に文書負債として記録した。

## 6. コード挙動の変更ゼロ

- `src/` の変更はコメントのみ（4 ファイル）。基準ZIPと展開後のソースを diff し、コメント行以外に差分が無いことを確認した（結果は `CHANGES.md` に記載）。
- `npm test`（529/529）と `npm run build` は成功。詳しくは `TEST_REPORT.md`。

## 7. 未確定・未検証として残した点

- `FLUID_MODES` / `SOFT_BODY_MODES` 定数と Manager の `effectiveMode` getter が、World 単位の GPU 対応と一致していない。P0 は「effectiveMode 等の挙動変更は禁止（別判断）」のため、コメントで明示するだけにした。
- ブラウザ E2E は P0 では再実行していない（文書のみの変更）。保存済みレポートの数値を環境付きで引用している。
- P5-E の納品物はこの環境に無く、未統合のまま。
- 実 GPU（WebGL2）、Firefox、Safari、モバイル、音声出力は未検証のまま。

---

## 付録 A: src ファイル棚卸し（機能 × src × 直接の単体テスト）

対象: `src/` 配下の JavaScript 121 ファイル。右列はそのファイルを直接 import している単体テスト（`tests/unit/*.test.js`）。「直接参照なし」は `src/index.js` 経由の統合テストか、ブラウザ E2E のみで確認しているファイル。機能ごとの状態と検証環境は `FEATURE_MATRIX.md` を参照。

| src ファイル | 直接の単体テスト |
|---|---|
| `src/advanced-rendering.js` | `advanced-rendering` |
| `src/animation.js` | `modules-1.1` |
| `src/assets.js` | `util` |
| `src/audio.js` | `modules-1.1` |
| `src/character-controller.js` | （直接参照なし） |
| `src/collision/broadphase.js` | （直接参照なし） |
| `src/collision/flags.js` | （直接参照なし） |
| `src/collision/heightfield.js` | `v15-lod` |
| `src/collision/index.js` | `collision-narrow`, `collision-world`, `modules-1.1` |
| `src/collision/narrowphase.js` | （直接参照なし） |
| `src/collision/shapes.js` | `rigid` |
| `src/collision/world.js` | （直接参照なし） |
| `src/controls.js` | （直接参照なし） |
| `src/core/config.js` | （直接参照なし） |
| `src/core/index.js` | `core` |
| `src/core/logger.js` | （直接参照なし） |
| `src/core/module-manager.js` | （直接参照なし） |
| `src/core/version.js` | （直接参照なし） |
| `src/debug.js` | `modules-1.1` |
| `src/engine.js` | （直接参照なし） |
| `src/environment.js` | `engine2-additions` |
| `src/fluid-gpu.js` | （直接参照なし） |
| `src/fluid.js` | `fluid` |
| `src/formats/gltf.js` | `formats` |
| `src/formats/hdr.js` | `formats` |
| `src/formats/index.js` | （直接参照なし） |
| `src/formats/ply.js` | `formats` |
| `src/formats/stl.js` | `formats`, `resource-formats` |
| `src/game/ecs.js` | （直接参照なし） |
| `src/game/game.js` | （直接参照なし） |
| `src/game/index.js` | （直接参照なし） |
| `src/game/input.js` | （直接参照なし） |
| `src/game/loop.js` | （直接参照なし） |
| `src/game/objects.js` | （直接参照なし） |
| `src/game/scene.js` | （直接参照なし） |
| `src/generated/terrain-worker-source.js` | （直接参照なし） |
| `src/generated/worker-source.js` | （直接参照なし） |
| `src/geometry.js` | `engine2-additions`, `formats`, `game-runtime`, `geometry-extra`, `gpu-driven`, `gpu-skinning`, `meshlet`, `modules-1.1`, `occlusion`, `resource-formats`, `scene`, `soft-body`, `util`, `webgpu-backend` |
| `src/gpu-broadphase-shaders.js` | （直接参照なし） |
| `src/gpu-collision.js` | `gpu-rigid-body` |
| `src/gpu-contact-shaders.js` | （直接参照なし） |
| `src/gpu-culling-shaders.js` | （直接参照なし） |
| `src/gpu-culling.js` | `gpu-culling` |
| `src/gpu-driven-shaders.js` | （直接参照なし） |
| `src/gpu-driven.js` | `gpu-driven` |
| `src/gpu-particle-presets.js` | `gpu-particles` |
| `src/gpu-particle-shaders.js` | （直接参照なし） |
| `src/gpu-particles.js` | `gpu-particles` |
| `src/gpu-physics-shaders.js` | （直接参照なし） |
| `src/gpu-physics.js` | `gpu-physics`, `gpu-rigid-body` |
| `src/gpu-skinning-shaders.js` | （直接参照なし） |
| `src/gpu-skinning.js` | `gpu-skinning` |
| `src/handles.js` | `collision-world` |
| `src/hzb-shaders.js` | （直接参照なし） |
| `src/hzb.js` | `hzb`, `meshlet` |
| `src/ik.js` | `ik` |
| `src/index.js` | `api-surface`, `game-runtime`, `streaming`, `v15-lod`, `v15-origin`, `v15-streaming`, `v15-workers` |
| `src/input.js` | `modules-1.1` |
| `src/material.js` | `engine2-additions`, `game-runtime`, `gpu-skinning`, `modules-1.1`, `scene`, `webgpu-backend` |
| `src/math.js` | `geometry-extra`, `gpu-culling`, `gpu-driven`, `ik`, `meshlet`, `modules-1.1`, `scene` |
| `src/meshlet-shaders.js` | （直接参照なし） |
| `src/meshlet.js` | `gpu-driven`, `meshlet` |
| `src/navigation.js` | `engine2-additions` |
| `src/node.js` | `engine2-additions`, `game-runtime`, `gpu-culling`, `gpu-driven`, `gpu-skinning`, `hzb`, `meshlet`, `modules-1.1`, `occlusion`, `rigid`, `scene`, `webgpu-backend` |
| `src/occlusion.js` | `occlusion` |
| `src/particles.js` | `modules-1.1` |
| `src/physics-integration.js` | `physics-integration` |
| `src/physics-worker-client.js` | （直接参照なし） |
| `src/physics-worker-entry.js` | （直接参照なし） |
| `src/physics.js` | `gpu-physics`, `modules-1.1`, `physics` |
| `src/postprocessing.js` | （直接参照なし） |
| `src/presets.js` | （直接参照なし） |
| `src/profiler.js` | `modules-1.1` |
| `src/quality.js` | `util` |
| `src/raycast.js` | `scene` |
| `src/render/backend-manager.js` | `renderer-architecture` |
| `src/render/backends/webgl2.js` | `compute-core`, `gpu-culling`, `renderer-architecture` |
| `src/render/backends/webgpu-shaders.js` | （直接参照なし） |
| `src/render/backends/webgpu.js` | `compute-core`, `gpu-culling`, `gpu-driven`, `gpu-particles`, `gpu-physics`, `gpu-skinning`, `webgpu-backend` |
| `src/render/capabilities.js` | `renderer-architecture` |
| `src/render/compute.js` | `compute-core` |
| `src/render/index.js` | （直接参照なし） |
| `src/render/interface.js` | `compute-core`, `renderer-architecture` |
| `src/render/resources.js` | `renderer-architecture` |
| `src/renderer.js` | `renderer-architecture` |
| `src/resources.js` | `modules-1.1`, `resource-formats` |
| `src/rigid/constraints.js` | `engine2-additions`, `rigid` |
| `src/rigid/index.js` | （直接参照なし） |
| `src/rigid/inertia.js` | `rigid` |
| `src/rigid/manifold.js` | `rigid` |
| `src/rigid/world.js` | `engine2-additions`, `rigid` |
| `src/save-load.js` | `save-load` |
| `src/scene-helpers.js` | `engine2-additions` |
| `src/scene-io.js` | `scene` |
| `src/shaders.js` | （直接参照なし） |
| `src/skeleton.js` | `engine2-additions`, `gpu-skinning`, `ik` |
| `src/soft-body-gpu.js` | `soft-body` |
| `src/soft-body.js` | `soft-body` |
| `src/texture.js` | `scene`, `util` |
| `src/timestep.js` | `modules-1.1` |
| `src/util.js` | `collision-world`, `modules-1.1`, `physics`, `util`, `voxel` |
| `src/voxel.js` | `voxel` |
| `src/world/chunk.js` | `streaming` |
| `src/world/culling.js` | （直接参照なし） |
| `src/world/entities.js` | （直接参照なし） |
| `src/world/index.js` | （直接参照なし） |
| `src/world/loader.js` | （直接参照なし） |
| `src/world/lod.js` | （直接参照なし） |
| `src/world/memory.js` | （直接参照なし） |
| `src/world/monitor.js` | （直接参照なし） |
| `src/world/noise.js` | （直接参照なし） |
| `src/world/origin.js` | （直接参照なし） |
| `src/world/physics.js` | （直接参照なし） |
| `src/world/pool.js` | （直接参照なし） |
| `src/world/props.js` | （直接参照なし） |
| `src/world/stats.js` | （直接参照なし） |
| `src/world/streaming-world.js` | （直接参照なし） |
| `src/world/terrain-job.js` | （直接参照なし） |
| `src/world/terrain-worker-entry.js` | （直接参照なし） |
| `src/world/terrain.js` | （直接参照なし） |
| `src/world/worker-pool.js` | （直接参照なし） |

補足: 直接の単体テストが無いファイルも、`api-surface.test.js` やブラウザ E2E（`tests/browser/run*.mjs`）で間接的に確認されている場合がある。単体テスト・ブラウザ E2E のどちらも無い機能は `FEATURE_MATRIX.md` で NOT VERIFIED としている。
