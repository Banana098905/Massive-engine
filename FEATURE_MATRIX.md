# MASSIVE ENGINE 3.0 — 機能マトリクス

> **この文書が機能状態の正式情報源（single source of truth）。**
> 他の Markdown は歴史的記録で、現在の状態はこの表を参照する。
> 最終更新: **P5-J1 時点のコードを P0（2026-12-23）で棚卸し、P1〜P8（CI / GPU統合 / 描画 / アセット / 物理 / DX / 配布 / 大規模検証）の結果を反映**。

## 状態の 6 分類

| 状態 | 意味 |
|---|---|
| **IMPLEMENTED** | 実装済み。コードと、Node 単体テストまたは実ブラウザ E2E の根拠がある。 |
| **PARTIAL** | 一部実装。使えるが制限があり、制限は「根拠」欄か `KNOWN_ISSUES.md` に書かれている。 |
| **NOT IMPLEMENTED** | 未実装。コードが無い、または明示的なエラー / CPU 代替を返す。 |
| **NOT VERIFIED** | 実装はあるが、この環境・実機で確認していない（実装済みと検証済みは別）。 |
| **EXPERIMENTAL** | 実装はあるが、安定性・性能が保証されない（拘束ソルバなど）。 |
| **DEPRECATED** | 旧 API。互換モードで残っているが、新規利用は推奨しない。 |

旧記号（✅ / 🟡 / ⚠️ / ❌）の意味は次のとおり対応する: ✅→IMPLEMENTED、🟡→PARTIAL、⚠️→NOT VERIFIED、❌→NOT IMPLEMENTED、実験的→EXPERIMENTAL。

## 検証環境の表記

| 表記 | 内容 |
|---|---|
| `Node 24.21.0` | Node.js v24.21.0 の単体テスト（GPU なし）。P0 実行: **529/529 成功**。 |
| `Chromium + SwiftShader` | Playwright の Chromium、WebGL2 をソフトウェア描画。過去の `run.mjs` は 57/58（1 件は既知の間欠的 GL エラー）、`run15.mjs` は 13/13。 |
| `Apple M2 / Metal` | WebGPU 実 GPU（`apple/metal-3`）。`tests/browser/report*.json` に保存された過去の E2E 記録（P0 では再実行していない）。 |
| `未検証` | 環境が無い、または確認していない。 |
| `—` | 未実装のため検証対象が無い。 |

補足:
- ブラウザ E2E の数値は保存済みレポートの記録であり、P0 で再実行したものではない。P0 で実行したのは `npm test`（Node 529/529）と `npm run build` のみ。
- 実 GPU で確認していない機能を「GPU 検証済み」とは書かない。保存レポートに記録がある場合のみ `Apple M2 / Metal` と表記し、P0 未再実行であることは上記のとおり。

---

## 1. Core Foundation

| 機能 | 状態 | 根拠（src / test / report） | 検証環境 |
|---|---|---|---|
| ModuleManager（依存解決・循環検出・ライフサイクル・エラー集約） | IMPLEMENTED | `src/core/module-manager.js` / `tests/unit/core.test.js` | Node 24.21.0 |
| プラグイン機構（`use`・idempotent・`install()`） | IMPLEMENTED | `src/engine.js` / `core.test.js` | Node 24.21.0 |
| Config（既定値・通知・スキーマ検証・freeze） | IMPLEMENTED | `src/core/config.js` / `core.test.js` | Node 24.21.0 |
| Logger（レベル・スコープ・履歴・sink） | IMPLEMENTED | `src/core/logger.js` / `core.test.js` | Node 24.21.0 |
| API バージョン管理（`API_VERSION='3.0'`・`isApiCompatible`） | IMPLEMENTED | `src/core/version.js` / `core.test.js`, `api-surface.test.js` | Node 24.21.0 |
| ホットリロード・サンドボックス・バージョン競合解決 | NOT IMPLEMENTED | 該当 src なし | — |
| ハンドル / 世代管理（Handles） | IMPLEMENTED | `src/handles.js` / `collision-world.test.js` | Node 24.21.0 |
| ResourceManager（読み込み・解放・参照カウント） | IMPLEMENTED | `src/resources.js` / `modules-1.1.test.js`, `resource-formats.test.js` | Node 24.21.0 |
| 数学ライブラリ（vec3 / quat / mat4 / Frustum 等） | IMPLEMENTED | `src/math.js` / `modules-1.1.test.js`, `geometry-extra.test.js`, `ik.test.js`, `gpu-culling.test.js`, `meshlet.test.js` | Node 24.21.0 |
| Node / Scene グラフ（親子変換・static 最適化） | IMPLEMENTED | `src/node.js` / `scene.test.js`, `engine2-additions.test.js` | Node 24.21.0 |
| シーン JSON 入出力 | IMPLEMENTED | `src/scene-io.js` / `scene.test.js` | Node 24.21.0 |
| Save / Load（JSON・ストレージ） | PARTIAL | `src/save-load.js` / `save-load.test.js`。任意 behavior 状態・外部アセットは保存しない | Node 24.21.0 |
| 固定タイムステップ（FixedTimestep） | IMPLEMENTED | `src/timestep.js` / `modules-1.1.test.js` | Node 24.21.0 |
| 適応品質（AdaptiveQuality） | IMPLEMENTED | `src/quality.js` / `util.test.js` | Node 24.21.0 |
| プロファイラ（CPU 時間・統計） | IMPLEMENTED | `src/profiler.js` / `modules-1.1.test.js` | Node 24.21.0 |
| デバッグ描画 | PARTIAL | `src/debug.js` / `modules-1.1.test.js`。深度テストなし・カリング統計の可視化なし | Node 24.21.0 |
| Engine ファサード（`engine.*` 公開 API） | IMPLEMENTED | `src/engine.js`, `src/index.js` / `api-surface.test.js` | Node 24.21.0 |
| 入力: キーボード・マウス | IMPLEMENTED | `src/input.js` / `modules-1.1.test.js` | Chromium（既存ブラウザテスト） |
| 入力: タッチ・ゲームパッド・ポインタロック | NOT VERIFIED | `src/input.js` / `modules-1.1.test.js`（偽入力） | 実機未検証 |
| 音声 API（SFX/BGM/バス/3D 定位/発音上限） | IMPLEMENTED | `src/audio.js` / `modules-1.1.test.js`（偽 AudioContext） | Node 24.21.0 |
| 実ブラウザでの音声出力 | NOT VERIFIED | `src/audio.js` | 未検証 |
| 空間音響（遮蔽/ドップラー/反響/空気吸収） | PARTIAL | 既定OFF。遮蔽=AABB/球の線分判定+ローパス/減衰（回折なし、外部レイキャスト出口あり）、ドップラー=視線速度から厳密比、反響=Sabine RT60の手続きIR+Convolver（位置依存の像音源法ではない）、空気吸収=α∝f^1.7近似。`src/audio.js` / `audio-physics-2026-12-30.test.js` | Node 24.21.0（実音未確認） |
| ナビゲーション（2D グリッド A*） | IMPLEMENTED | `src/navigation.js` / `engine2-additions.test.js`。3D NavMesh・動的回避なし | Node 24.21.0 |
| キャラクタコントローラ | IMPLEMENTED | `src/character-controller.js` / `game-runtime.test.js`。複雑な段差は限定的 | Node 24.21.0 |
| レイキャスト | IMPLEMENTED | `src/raycast.js` / `scene.test.js` | Node 24.21.0 |
| VoxelWorld（ボクセル・DDA レイキャスト・メッシュ） | IMPLEMENTED | `src/voxel.js` / `voxel.test.js` | Node 24.21.0 |
| プリセット集 | IMPLEMENTED | `src/presets.js` / `modules-1.1.test.js` | Node 24.21.0 |
| カメラ操作（オービット） | IMPLEMENTED | `src/controls.js` / ブラウザテスト | Chromium（既存ブラウザテスト） |
| 共通ユーティリティ（エラー・Emitter・色） | IMPLEMENTED | `src/util.js` / `util.test.js` | Node 24.21.0 |
| TypeScript 型定義（`index.d.ts`） | IMPLEMENTED（主要 API） | P6: 手書き。`npm run types:check`（tsc）で `tests/types/sample.ts` を検証 | Node 24.21.0 |
| JSDoc → `.d.ts` declaration emit | PARTIAL | P6: `npm run types:emit` が `types-generated/` に 120 ファイル（トップ階層 62 + サブディレクトリ 58。`ls` の表示は 70 エントリ = 62 ファイル + 8 ディレクトリ）を生成（ルート `index.d.ts` は手書きで上書きされない） | Node 24.21.0 |
| JSDoc → API ドキュメント | PARTIAL | P6: `npm run docs:api`（jsdoc 4.0.5）が `docs/api-generated/` に HTML を生成。TS 風型注釈で警告あり | Node 24.21.0 |
| `position.set(x,y,z)` の罠対策 | IMPLEMENTED | P6: `Node.position` の `set` が数値3引数を処理して `markDirty`。`TypedArray.set(arrayLike,offset)` 互換は維持 / `dx.test.js` | Node 24.21.0 |
| 公開 API 棚卸し | IMPLEMENTED | P6: `npm run api:inventory` → `docs/API_EXPORTS.md`（373 exports、`docs/API.md` 未記載 296 を文書化） | Node 24.21.0 |

## 2. Renderer Architecture / Compute

| 機能 | 状態 | 根拠（src / test / report） | 検証環境 |
|---|---|---|---|
| 共通描画インターフェース（`RendererBackend` / `assertRendererBackend`） | IMPLEMENTED | `src/render/interface.js` / `renderer-architecture.test.js` | Node 24.21.0 |
| WebGL2 バックエンド（`WebGL2Backend`） | IMPLEMENTED | `src/render/backends/webgl2.js` / `renderer-architecture.test.js`, `compute-core.test.js`, `gpu-culling.test.js` | Chromium + SwiftShader |
| WebGPU バックエンド（フォワード描画+PBR/影/IBL/ポスト） | PARTIAL | `src/render/backends/webgpu.js` / `webgpu-backend.test.js`+`webgpu-pbr-speed.test.js`（モック）。PBR直接光・法線/材質マップ・スポット・方向光影（単一マップPCF）・IBL equirect・トーンマッピング/ブルーム移植済み。CSM/PCSS/点スポット影/異方性/プローブ/SSR/TAA/モーフ/ライン未実装。WGSL実コンパイル未検証 | Nodeモック（実GPU NOT VERIFIED） |
| BackendManager（auto / 明示 / 二重初期化防止 / 状態管理） | IMPLEMENTED | `src/render/backend-manager.js` / `renderer-architecture.test.js` | Node 24.21.0 |
| 能力検出（limits / extensions / core・enhanced・optional） | IMPLEMENTED | `src/render/capabilities.js` / `renderer-architecture.test.js` | Node 24.21.0 + Chromium |
| リソース抽象（Buffer / Texture / Shader / Program / RenderTarget / Registry） | IMPLEMENTED | `src/render/resources.js` / `renderer-architecture.test.js` | Node 24.21.0 |
| Compute Core（WGSL / BindGroup / Dispatch / StorageBuffer / Device Lost） | IMPLEMENTED | `src/render/compute.js` / `compute-core.test.js` + `report-compute.json` 9/9 | Apple M2 / Metal（記録） |
| WebGL2 での Compute | NOT IMPLEMENTED | `src/render/backends/webgl2.js`。`E_BACKEND_UNSUPPORTED`（CPU 偽装なし） | Chromium + SwiftShader |
| 実行中バックエンド切り替え | NOT IMPLEMENTED | `src/render/backend-manager.js`（初期化時に 1 つ） | — |
| Native GPU バックエンド | NOT IMPLEMENTED | `src/render/backend-manager.js`（明示エラー） | — |
| WebGPU の影・ポストプロセス | PARTIAL | 方向光影（単一マップ+3x3PCF）とトーンマッピング/ブルームのみ。他ポストは `stats.postUnsupported` に列挙。モーフ・ライン描画は未実装 | Nodeモック |
| WebGPU の実 GPU 描画（基本） | IMPLEMENTED | `README.md` / `report-webgpu.json` 9/9 | Apple M2 / Metal（記録） |

## 3. Rendering

| 機能 | 状態 | 根拠（src / test / report） | 検証環境 |
|---|---|---|---|
| WebGL2 フォワード描画 | IMPLEMENTED | `src/renderer.js` / `report.json`（58 件中 57 成功） | Chromium + SwiftShader |
| フラスタムカリング | IMPLEMENTED | `src/renderer.js` / 既存ブラウザテスト | Chromium + SwiftShader |
| インスタンシング（チャンク・差分転送） | IMPLEMENTED | `src/renderer.js` / `bench`・ブラウザテスト | Chromium + SwiftShader |
| LOD（インスタンス・地形ジオモーフ・LODGroup クロスフェード） | IMPLEMENTED | `src/world/lod.js` / `v15-lod.test.js` | Node 24.21.0 + SwiftShader |
| 影（1 方向光・PCF） | IMPLEMENTED | `src/renderer.js` / ブラウザテスト | Chromium + SwiftShader |
| カスケードシャドウ（1〜4） | IMPLEMENTED | `src/renderer.js`。境界ブレンド、範囲外の光源側キャスターの取り込み、バイアス上限を追加 | Chromium + SwiftShader（実GPUは NOT VERIFIED） |
| 透明ソート | PARTIAL | `src/renderer.js`。インスタンス間は未ソート | Chromium + SwiftShader |
| ポストプロセス（ポスタリゼーション・ディザ・輪郭・ピクセレーション） | IMPLEMENTED | `src/postprocessing.js` / ブラウザテスト | Chromium + SwiftShader |
| トーンマッピング（ACES / Reinhard / Filmic） | IMPLEMENTED | `src/postprocessing.js` / `pbr.test.js`（CPU 参照）+ 実描画 | Chromium + SwiftShader |
| ブルーム（明部抽出 + 分離ガウスぼかし + 合成） | IMPLEMENTED | `src/renderer.js` / 実描画テスト（`report-rendering.json`） | Chromium + SwiftShader |
| SSAO（画面空間 AO） | PARTIAL | `src/renderer.js`。深度のみから計算し最終色に掛ける近似（直接光も暗くなる）。透視カメラのみ | Chromium + SwiftShader |
| SSR | NOT IMPLEMENTED | — | — |
| 影の柔らかさ・濃さ | PARTIAL | `scene.shadowSettings`。半径0〜4テクセル/濃さ0〜1。距離で柔らかさが変わる表現は無し | Chromium + SwiftShader |
| 点光源の影（6面アトラス、最大2灯） | IMPLEMENTED | 超過分は影なしで点灯し `stats.lightWarnings` に警告 | Chromium + SwiftShader |
| SpotLight（最大4灯、影は2灯） | IMPLEMENTED | `src/node.js`, `src/shaders.js`。Scene JSON 往復は単体テスト | Chromium + SwiftShader |
| 太陽の方位・高度指定、高度連動の光の値 | IMPLEMENTED | `src/sun.js` / `tests/unit/light-foundation.test.js`（手調整のキーフレーム。大気散乱ではない） | Node + Chromium |
| 空シェーダの太陽円盤とにじみ | IMPLEMENTED | `SkySystem.setSunDisc`。不透明物に隠れる。霧の影響は受けない | Chromium + SwiftShader |
| WebGPU の SpotLight | PARTIAL | 最大4灯（影なし）。点/スポット影・AO・太陽円盤は NOT IMPLEMENTED | Nodeモック |
| PBR シェーディング（metallic-roughness・GGX/Smith/Schlick） | IMPLEMENTED | `src/shaders.js` / `pbr.test.js` + 実描画比較（スクリーンショット） | Chromium + SwiftShader |
| 法線マップ（TANGENT 属性または画面微分 TBN） | IMPLEMENTED | `src/shaders.js`, `src/renderer.js` / `pbr.test.js` + 実描画差分 | Chromium + SwiftShader |
| `Geometry.computeTangents()` | IMPLEMENTED | `src/geometry.js` / `pbr.test.js`（退化 UV・UV 無し） | Node 24.21.0 |
| HDR レンダーターゲット（RGBA16F） | PARTIAL | `src/renderer.js`: `EXT_color_buffer_half_float` / `EXT_color_buffer_float` がある環境のみ。無ければ LDR + 理由（`stats.hdr='unsupported'`） | Chromium + SwiftShader（対応確認） |
| IBL（環境マップ） | PARTIAL | `src/ibl.js`: SH irradiance（拡散）+ mip 近似スペキュラ + 解析 env BRDF。GGX 事前フィルタや BRDF LUT は無い | Chromium + SwiftShader |
| デファード / MRT | NOT IMPLEMENTED | 該当 src なし | — |
| 標準マテリアル（色・テクスチャ・不透明/透明・加算・両面・頂点色） | IMPLEMENTED | `src/material.js` / `engine2-additions.test.js`, `scene.test.js` | Node 24.21.0 + SwiftShader |
| ライト: 方向光・点光源・環境光 | IMPLEMENTED | `src/renderer.js`。方向光 2・点光源 8 が上限 | Chromium + SwiftShader |
| スポットライト / エリアライト | NOT IMPLEMENTED | 該当 src なし | — |
| IBL / 環境マップ / ライトプローブ / GI | PARTIAL | `src/ibl.js`: SH 拡散 + スペキュラ近似まで。ライトプローブ・本格 GI は未実装 | Chromium + SwiftShader |
| 透視・正投影カメラ | IMPLEMENTED | `src/renderer.js`, `src/math.js` | Node 24.21.0 + SwiftShader |
| シネマティックカメラ | NOT IMPLEMENTED | 該当 src なし | — |
| 複数カメラ（`setCamera` で切替） | IMPLEMENTED | `src/engine.js` / ブラウザテスト | Chromium + SwiftShader |

## 4. Geometry / Assets / Animation

| 機能 | 状態 | 根拠（src / test / report） | 検証環境 |
|---|---|---|---|
| プリミティブ（box / sphere / plane / cylinder / grid / torus / cone / capsule / circle / ring） | IMPLEMENTED | `src/geometry.js` / `geometry-extra.test.js`, `formats.test.js` | Node 24.21.0 |
| カスタム BufferGeometry（UV・法線・色・morph・インデックス） | IMPLEMENTED | `src/geometry.js` / `formats.test.js` | Node 24.21.0 |
| `fromParams()`（シーン JSON 再生成） | IMPLEMENTED | `src/geometry.js` / `scene.test.js` | Node 24.21.0 |
| 静的バッチング `mergeGeometries` | IMPLEMENTED | `src/geometry.js` / ブラウザテスト | Chromium + SwiftShader |
| `applyMatrix` / `weldVertices` / `toNonIndexed` / `flipWinding` | IMPLEMENTED | `src/geometry.js` / `geometry-extra.test.js` | Node 24.21.0 |
| 頂点キャッシュ最適化・デシメーション | NOT IMPLEMENTED | 該当 src なし | — |
| OBJ | IMPLEMENTED | `src/formats/*` / `formats.test.js`。mtl は無視 | Node 24.21.0 |
| STL（ASCII/バイナリ・読み書き） | IMPLEMENTED | `src/formats/stl.js` / `formats.test.js`, `resource-formats.test.js` | Node 24.21.0 |
| PLY（ASCII/バイナリ LE/BE） | IMPLEMENTED | `src/formats/ply.js` / `formats.test.js` | Node 24.21.0 |
| glTF 2.0 / GLB（メッシュ + テクスチャ参照 + ノードアニメーション） | PARTIAL | `src/formats/gltf.js` / `formats.test.js`, `gltf-assets.test.js` + 実描画 E2E。テクスチャ画像はバイト列参照まで（デコードは呼び出し側）、モーフ・sparse・KHR 拡張は未対応（明示エラー/警告） | Node 24.21.0 + Chromium+SwiftShader |
| glTF JOINTS_0 / WEIGHTS_0 / skin 階層 | IMPLEMENTED | `src/formats/gltf.js` / `gpu-skinning.test.js`, `gltf-assets.test.js`（Fox） | Node 24.21.0 |
| glTF animation channel → clip / `GLTFAnimationPlayer` | IMPLEMENTED | `src/formats/gltf.js` / `gltf-assets.test.js` + 実描画 E2E。LINEAR / STEP、CUBICSPLINE は値のみ。ノード TRS を Animator で再生し、Bone を解決すれば SkeletalAnimator がスキニングする | Node 24.21.0 + Chromium+SwiftShader |
| glTF 画像・sampler（埋め込み / data URI / 外部 URI） | IMPLEMENTED | `src/formats/gltf.js` / `gltf-assets.test.js`。外部 URI は呼び出し側が取得 | Node 24.21.0 |
| glTF マテリアルのテクスチャ接続 | PARTIAL | baseColor → `map`、normal → `normalMap`。metallicRoughness / emissive / occlusion は Material にスロットが無く参照のみ | Node 24.21.0 + Chromium+SwiftShader |
| HDR（Radiance RGBE） | IMPLEMENTED | `src/formats/hdr.js` / `formats.test.js`。IBL 変換は未実装 | Node 24.21.0 |
| FBX | NOT IMPLEMENTED | 該当 src なし | — |
| テクスチャ（データ・canvas・URL） | IMPLEMENTED | `src/texture.js` / `util.test.js`, `scene.test.js` | Node 24.21.0 + SwiftShader |
| 圧縮（Draco / KTX2 / meshopt） | NOT IMPLEMENTED | 該当 src なし | — |
| アセット検証（`validateGeometry`） | IMPLEMENTED | `src/geometry.js` / `formats.test.js` | Node 24.21.0 |
| アセットのストリーミング / 参照カウント / 重複排除 | IMPLEMENTED | `src/resources.js` / `resource-formats.test.js` | Node 24.21.0 |
| キーフレームアニメーション（位置・回転 slerp・スケール・任意値） | IMPLEMENTED | `src/animation.js` / `modules-1.1.test.js` | Node 24.21.0 |
| イージング 15 種・クリップ・ブレンド・イベント | IMPLEMENTED | `src/animation.js` / `modules-1.1.test.js` | Node 24.21.0 |
| アニメーション状態（`addState` / `go`・クロスフェード） | PARTIAL | `src/animation.js`。遷移条件グラフなし | Node 24.21.0 |
| スケルトンクリップ・フェード・イベント | IMPLEMENTED | `src/skeleton.js` / `engine2-additions.test.js` | Node 24.21.0 |
| IK: CCD（任意チェーン）/ Two-Bone（pole） | IMPLEMENTED | `src/ik.js` / `ik.test.js` | Node 24.21.0 |
| IK の関節リミット・非一様スケール | PARTIAL | `src/ik.js`。オイラー角クランプ近似 | Node 24.21.0 |
| モーフターゲット | NOT IMPLEMENTED | `Geometry.morph` は LOD 用 | — |
| ルートモーション | NOT IMPLEMENTED | 該当 src なし | — |

## 5. GPU 機能（Particles / Culling / Skinning / HZB / Meshlets / GPU Driven）

| 機能 | 状態 | 根拠（src / test / report） | 検証環境 |
|---|---|---|---|
| CPU パーティクル（プール・SoA・swap 削除・発光） | IMPLEMENTED | `src/particles.js` / `modules-1.1.test.js` | Node 24.21.0 |
| GPU パーティクル（WGSL Compute・billboard 描画） | IMPLEMENTED | `src/gpu-particles.js` / `gpu-particles.test.js` + `report-particles.json` 11/11 | Apple M2 / Metal（記録） |
| GPU パーティクル: スプライトテクスチャ | PARTIAL | `src/gpu-particles.js`。API は実装済み、実 GPU の画像確認は未実施 | Apple M2 / Metal（API のみ） |
| GPU パーティクル: 透明ソート・衝突・外力場 | NOT IMPLEMENTED | `src/gpu-particles.js` | — |
| WebGL2 での GPU パーティクル | NOT IMPLEMENTED | `src/gpu-particles.js`。`E_BACKEND_UNSUPPORTED` | Chromium + SwiftShader |
| GPU フラスタムカリング（InstancedMesh・compaction・Indirect Draw） | IMPLEMENTED | `src/gpu-culling.js` / `gpu-culling.test.js` + `report-culling.json` 7/7 | Apple M2 / Metal（記録） |
| GPU カリング on WebGL2 | NOT IMPLEMENTED | `src/gpu-culling.js`。`effectiveMode='cpu'` | Chromium + SwiftShader |
| GPU オクルージョン（HZB 生成・Sphere 判定・Frustum 統合） | IMPLEMENTED | `src/hzb.js`, `src/hzb-shaders.js`, `src/gpu-culling.js` / `hzb.test.js` + `report-occlusion.json` 7/7 | Apple M2 / Metal（記録） |
| CPU HZB（`HierarchicalZBuffer`） | IMPLEMENTED | `src/hzb.js` / `hzb.test.js` | Node 24.21.0 |
| ソフトウェア・オクルージョンカリング（CPU） | IMPLEMENTED | `src/occlusion.js` / `occlusion.test.js` | Node 24.21.0 |
| オクルージョンの描画統合 | PARTIAL | InstancedMesh のみ・WebGPU のみ・前フレーム HZB・1 フレーム遅延 | Apple M2 / Metal（記録） |
| Depth prepass / 同フレーム HZB / Reversed-Z の GPU 対応 | NOT IMPLEMENTED | `src/hzb.js`, `src/gpu-culling.js` | — |
| Meshlet 生成・境界球/AABB/Normal Cone・階層 | IMPLEMENTED | `src/meshlet.js` / `meshlet.test.js` | Node 24.21.0 |
| Meshlet GPU カリング + 描画（Indirect Draw） | IMPLEMENTED | `src/meshlet-shaders.js` + `report-meshlets.json` 8/8 | Apple M2 / Metal（記録） |
| Meshlet on WebGL2 | NOT IMPLEMENTED | 通常 Mesh 描画へフォールバック（データ/CPU カリングは可） | Chromium + SwiftShader |
| Meshlet + GPU Skinning 同時適用 | NOT IMPLEMENTED | `src/meshlet.js` | — |
| Cluster 単位 LOD / HLOD / クロスフェード | NOT IMPLEMENTED | `src/meshlet.js`（Mesh 単位 LOD・ヒステリシスのみ） | — |
| GPU Driven Rendering（Scene Data・LOD・Draw Command・Indirect Draw） | IMPLEMENTED | `src/gpu-driven.js` / `gpu-driven.test.js` + `report-gpu-driven.json` 9/9 | Apple M2 / Metal（記録） |
| GPU Driven on WebGL2 | NOT IMPLEMENTED | 通常 Mesh 描画を維持（データ管理のみ） | Chromium + SwiftShader |
| 間接 dispatch（`dispatchWorkgroupsIndirect`） | NOT IMPLEMENTED | `src/gpu-driven.js` | — |
| Multi-draw indirect | NOT IMPLEMENTED | WebGPU core に無い | — |
| 1,000,000 オブジェクト | NOT VERIFIED | 100,000 まで実測 | 未検証 |
| GPU スキニング（LBS position/normal・Joint Matrix・差分 upload） | IMPLEMENTED | `src/gpu-skinning.js` / `gpu-skinning.test.js` + `report-skinning.json` 9/9 | Apple M2 / Metal（記録） |
| GPU スキニング on WebGL2 | NOT IMPLEMENTED | `src/gpu-skinning.js`。CPU スキニングへフォールバック（`effectiveMode='cpu'`） | Chromium + SwiftShader |
| Tangent Skinning | NOT IMPLEMENTED | Geometry に tangent 属性が無い | — |
| 8 influence 以上 | NOT IMPLEMENTED | 4 influence 前提 | — |
| GPU アニメーション / IK / モーフ | NOT IMPLEMENTED | アニメ・IK は CPU | — |
| Advanced Rendering 統合ファサード（`engine.advanced`） | IMPLEMENTED | `src/advanced-rendering.js` / `advanced-rendering.test.js` | Node 24.21.0 |
| Advanced Rendering 統合 QA（共存・トグル・300 フレーム・Device Lost） | IMPLEMENTED | `report-final-qa.json` 6/6 | Apple M2 / Metal（記録） |
| MASSIVE ENGINE STUDIO 統合 | NOT IMPLEMENTED | Studio の実体がリポジトリに無い | 未検証 |

## 6. Physics / Collision

| 機能 | 状態 | 根拠（src / test / report） | 検証環境 |
|---|---|---|---|
| 旧来の球・AABB 物理（回転なし） | IMPLEMENTED | `src/physics.js` / `physics.test.js`。箱の積み上げは不安定 | Node 24.21.0 |
| 衝突判定（球/AABB/OBB/カプセル/平面/レイ） | IMPLEMENTED | `src/collision/*` / `collision-narrow.test.js`, `collision-world.test.js` | Node 24.21.0 |
| CollisionWorld（検出専用） | IMPLEMENTED | `src/collision/world.js` / `collision-world.test.js`。位置補正・反発なし | Node 24.21.0 |
| 接触イベント（Begin/Stay/End・トリガー） | IMPLEMENTED | `src/collision/world.js` / `collision-world.test.js` | Node 24.21.0 |
| 空間クエリ（レイ・AABB・半径・掃引球） | IMPLEMENTED | `src/collision/world.js` / `collision-world.test.js` | Node 24.21.0 |
| 広域探索: brute / hash / tree | IMPLEMENTED | `src/collision/broadphase.js` / `collision-world.test.js` | Node 24.21.0 |
| 広域探索: SAP | IMPLEMENTED | `src/collision/broadphase.js` / `collision-world.test.js`, `rigid.test.js` | Node 24.21.0 |
| 静的 BVH の SAH 一括再構築 | NOT IMPLEMENTED | 動的ツリーの逐次挿入のみ | — |
| 剛体（回転・多点接触・摩擦・反発・スリープ・Node 同期） | IMPLEMENTED | `src/rigid/*` / `rigid.test.js` | Node 24.21.0 |
| Capsule × 箱 / OBB × OBB の接触 | IMPLEMENTED | P5: `src/rigid/manifold.js` / `rigid.test.js`（形状ペアの接触・貫通なしを数値検証） | Node 24.21.0 |
| 複数接触点（1 ペア最大 4 点） | IMPLEMENTED | P5: `rigid.test.js`（箱×平面で >= 3 点を確認）、`forEachContact` で点数を公開 | Node 24.21.0 |
| Warm Starting | IMPLEMENTED | P5 実測: 10 段積み 300 ステップで最大変位 0.018 m（OFF は 5.36 m 崩壊）、ジッタ 0.022 m/s | Node 24.21.0 |
| Sleeping の起床条件（衝突・力・トルク・インパルス） | IMPLEMENTED | P5: `rigid.test.js`（落下球の衝突で起床、`applyForce`/`applyTorque` で起床） | Node 24.21.0 |
| GPU 角 Impulse（ワールド慣性テンソル） | EXPERIMENTAL | P5: `src/gpu-contact-shaders.js` の `invInertiaWorld`（opt-in `angularInertia:'world'`）。数理は `inverseInertiaWorld` の単体テストで検証。実 GPU E2E では現行 Jacobi ソルバとの組み合わせで等方近似より不安定（残留スピン 1,830 vs 8.7）。既定は `'isotropic'` | Apple M2 / Metal |
| 拘束・ジョイント・モーター | EXPERIMENTAL | `src/rigid/constraints.js` / `rigid.test.js`。Hinge はテストあり | Node 24.21.0 |
| CCD（連続衝突判定） | PARTIAL | 既定は芯球近似。ccdShape:'convex' で形状そのまま（球/箱/カプセル/平面、GJK距離+保守的前進、回転込み、TOI速度応答）。高さ場相手は芯球へフォールバック。`src/rigid/ccd.js` / `audio-physics-2026-12-30.test.js` | Node 24.21.0 |
| 高さ場コライダ | IMPLEMENTED | `src/collision/heightfield.js` / `v15-lod.test.js`。静的専用・孔/多層は不可 | Node 24.21.0 |
| 物理 Worker（PhysicsWorkerClient） | IMPLEMENTED | `src/physics-worker-client.js`, `src/physics-worker-entry.js` / Node ホスト関数テスト | Node 24.21.0（実 Worker E2E は未検証） |
| 物理統合マネージャ（`engine.physicsSimulation`） | IMPLEMENTED | `src/physics-integration.js` / `physics-integration.test.js` | Node 24.21.0 |
| `stepAsync` の Fluid / Soft Body 接続 | IMPLEMENTED | P2: `stepAsync` が `FluidWorld.stepAsync` と `SoftBody.syncGeometryGPU` を駆動 / `physics-integration.test.js` | Node 24.21.0 |
| 統合パイプライン実 GPU QA | IMPLEMENTED | `report-p5-final-qa.json` 3/3 | Apple M2 / Metal（記録） |
| GPU 物理 State Buffer / Compute 積分 / 固定ステップ | IMPLEMENTED | `src/gpu-physics.js` / `gpu-physics.test.js` + `report-gpu-physics.json` 5/5 | Apple M2 / Metal（記録） |
| GPU 物理 on WebGL2 | NOT IMPLEMENTED | CPU ミラーで `effectiveMode='cpu'`（GPU を偽装しない） | Chromium + SwiftShader |
| GPU 剛体（Hybrid: GPU 積分 + CPU 衝突/拘束） | PARTIAL | `src/gpu-collision.js` / `gpu-rigid-body.test.js` + `report-gpu-rigid-body.json` 2/2。実測では GPU Hybrid は CPU より遅い | Apple M2 / Metal（記録） |
| GPU Broad Phase（Spatial Hash） | IMPLEMENTED | `src/gpu-broadphase-shaders.js`, `src/gpu-collision.js` | Apple M2 / Metal（記録） |
| GPU Narrow Phase / Contact 生成 | IMPLEMENTED | `src/gpu-collision.js` + `report-gpu-contact-solver.json` 4/4 | Apple M2 / Metal（記録） |
| GPU Contact Solver（Jacobi・固定小数点 Atomic） | PARTIAL | `src/gpu-contact-shaders.js`。Warm Starting・Sleeping・GPU 位置補正は未実装 | Apple M2 / Metal（記録） |
| OBB / Capsule / Mesh Collider（GPU World） | NOT IMPLEMENTED | `src/gpu-collision.js`（Sphere / AABB Box / Plane のみ） | — |
| 1,000,000 body | NOT VERIFIED | 50,000 まで計測 | 未検証 |
| 決定性 | PARTIAL | 同一エンジン・環境・操作列のみ保証 | Node 24.21.0 |

## 7. Soft Body / Fluid

> **CPU 版と GPU 版の関係**: Fluid は `FluidWorld` が CPU SPH ソルバと GPU SPH ソルバ（`src/fluid-gpu.js` の `GPUSPHFluid`）を同一 World 内で `enableGPU()` / `disableGPU()` により切り替える**統合構成**。Soft Body も `SoftBody` が CPU XPBD と GPU XPBD（`src/soft-body-gpu.js` の `SoftBodyGPUSolver`）を同じクラスで切り替える**統合構成**。どちらも描画・メッシュ同期は CPU 側で、`ParticleSystem`（CPU）と `GPUParticleSystem`（GPU）のような**別 API の併存ではない**。Manager ファサードの `effectiveMode` は `'cpu'` 固定のまま（上表のとおり）。

| 機能 | 状態 | 根拠（src / test / report） | 検証環境 |
|---|---|---|---|
| Soft Body CPU XPBD（構造/曲げ拘束・fixed step・substeps・反復・collider・法線・Geometry 反映） | IMPLEMENTED | `src/soft-body.js` / `soft-body.test.js` | Node 24.21.0 |
| Soft Body GPU XPBD（WebGPU Compute） | IMPLEMENTED | `src/soft-body-gpu.js` / `soft-body.test.js` + `report-soft-body-gpu.json` 2/2（P2 で再実行し 2/2） | Apple M2 / Metal |
| Soft Body GPU のうち Normal Update / Mesh 同期 | PARTIAL | `src/soft-body-gpu.js`: これらは CPU（`readback` + `syncGeometry`）。ゼロコピー描画なし | Apple M2 / Metal |
| Soft Body 描画連携のゼロコピー | NOT IMPLEMENTED | P2 調査: ノード storage buffer（96 B/頂点）を描画の頂点入力にするには Renderer 側のカスタム頂点フェッチが必要。現状は readback 経由（`syncGeometryGPU`） | Apple M2 / Metal |
| Soft Body × Rigid 双方向連成 | NOT IMPLEMENTED | P2 棚卸し: Collider として静的形状を渡す一方通行のみ | — |
| Soft Body on WebGL2 | NOT IMPLEMENTED | CPU 経路のみ（`effectiveMode='cpu'`） | Chromium + SwiftShader |
| 自己衝突・体積保存・Soft × Rigid 双方向連成 | NOT IMPLEMENTED | `src/soft-body.js`（体積保存はパラメータのみ） | — |
| Soft Body Manager の `effectiveMode` 表示 | PARTIAL | `src/soft-body.js`: `SoftBody` は GPU を返し得るが、`SoftBodyWorld` / `SoftBodyManager` は `'cpu'` 固定 | Node 24.21.0 |
| Fluid CPU SPH（密度・圧力・粘性・境界・固定ステップ） | IMPLEMENTED | `src/fluid.js` / `fluid.test.js` | Node 24.21.0 |
| Fluid GPU SPH（WebGPU Compute・空間ハッシュ近傍探索） | IMPLEMENTED | `src/fluid-gpu.js` / `fluid.test.js` + `report-fluid-gpu.json` 8/8（P2: 各Pass・resize・長時間・100K・CPU比較を含む）。P5-J1 で近傍探索・統計・Overflow を修正 | Apple M2 / Metal |
| Fluid GPU の各 Pass 単独実行 | IMPLEMENTED | P2: `GPUSPHFluid.step(h, passes)` で buildCells / densityPressure / forces / integrate を個別検証（`report-fluid-gpu.json`） | Apple M2 / Metal |
| Fluid 粒子数の変更・容量再確保 | IMPLEMENTED | P2: add / remove / clear 後の再アップロード（`upload` / `ensureUploaded`）と、容量変更時の新規ソルバ確保を E2E で確認 | Apple M2 / Metal |
| Fluid 描画連携のゼロコピー | NOT IMPLEMENTED | P2 調査: `FluidRendererBridge.sync` は CPU 配列→インスタンス行列。100K で readback 7.63 MB / 約 5 ms。ゼロコピーは Renderer のインスタンスバッファ所有権の変更が必要 | Apple M2 / Metal |
| Fluid × Rigid 双方向連成 | NOT IMPLEMENTED | P2 棚卸し: 境界 Collider による一方通行のみ（Rigid は Fluid の影響を受けない） | — |
| Fluid on WebGL2 | NOT IMPLEMENTED | CPU SPH で `effectiveMode='cpu'`（GPU を偽装しない） | Chromium + SwiftShader |
| Fluid Manager の `effectiveMode` 表示 | PARTIAL | `src/fluid.js`: `FluidWorld` は GPU を返し得るが、`FluidSimulationManager` は `'cpu'` 固定。`FLUID_MODES` 定数も `['cpu']` のまま | Node 24.21.0 |
| 表面再構築・泡・水面メッシュ | NOT IMPLEMENTED | `src/fluid.js` | — |
| 100,000 粒子 | IMPLEMENTED（精度は制限付き） | P2 実測: GPU 約 7.6 ms/step・CPU 約 110 ms/step（Apple M2 / Metal）。近傍バケット容量 64 を超える粒子があり密度は過小評価（`KNOWN_ISSUES.md`）。P8 の段階計測では 9.1 ms/step（箱を拡大した低密度条件・overflow 0）、CPU 238.75 ms/step（同一構成の別セッションでは 409。変動大） | Apple M2 / Metal |
| 250,000 / 500,000 / 1,000,000 粒子（GPU SPH） | IMPLEMENTED（精度は制限付き） | P8 実測: 250K 49.4 / 500K 165.3 / 1M 791.7 ms/step（中央値、p95 は `P8_SCALE_REPORT.md`)。1M は到達したが overflow 35,222 セルで密度は過小評価。NaN なし。同一条件の再計測では 1M 1,039.4 ms で、変動を含む | Apple M2 / Metal |

## 8. World / Streaming

| 機能 | 状態 | 根拠（src / test / report） | 検証環境 |
|---|---|---|---|
| 手続き地形生成（シード再現・境界整合） | IMPLEMENTED | `src/world/terrain.js` / `v15-*.test.js` | Node 24.21.0 |
| 地形編集（raise/lower/flatten・ジャーナル） | IMPLEMENTED | `src/world/terrain.js` / `streaming.test.js` | Node 24.21.0 |
| チャンク自動読み込み・解放・キャッシュ | IMPLEMENTED | `src/world/chunk.js`, `src/world/loader.js` / `streaming.test.js` | Node 24.21.0 |
| LOD（4 段・ヒステリシス・ジオモーフ） | IMPLEMENTED | `src/world/lod.js` / `v15-lod.test.js` | Node 24.21.0 |
| 時間予算つき非同期読み込み | IMPLEMENTED | `src/world/loader.js` / `streaming.test.js` | Node 24.21.0 |
| メモリ予算・段階解放 | IMPLEMENTED | `src/world/memory.js` / `streaming.test.js`。使用量は見積り | Node 24.21.0 |
| 高さ場物理・Entity 休眠/復元 | IMPLEMENTED | `src/world/physics.js`, `src/world/entities.js` / `streaming.test.js` | Node 24.21.0 |
| 地形 Worker 生成 | IMPLEMENTED | `src/world/terrain-worker-entry.js`, `src/world/worker-pool.js` / `v15-workers.test.js` | Node 24.21.0（ブラウザ性能優位は未検証） |
| Floating Origin | PARTIAL | `src/world/origin.js` / `v15-origin.test.js`。既定 X/Z のみ・自前座標は `onShift` が必要 | Node 24.21.0 |
| 植生（木・岩） | PARTIAL | `src/world/props.js`。手続きプロップ・風/密度管理は限定的 | Node 24.21.0 |
| 天候 / 雲 / 大気散乱 | NOT IMPLEMENTED | `src/environment.js` | — |
| 水面 | PARTIAL | `src/environment.js`。CPU 波・高さ取得のみ。反射/屈折・水中・衝突なし | Node 24.21.0 + SwiftShader |
| 昼夜サイクル / 空 / フォグ | IMPLEMENTED | `src/environment.js` / `engine2-additions.test.js` | Node 24.21.0 + SwiftShader |
| 汎用オクルージョンカリング（地形） | EXPERIMENTAL | `src/world/culling.js`。既定 OFF・効果/誤判定の検証が不十分 | Node 24.21.0 |
| 長時間連続稼働（数時間） | NOT VERIFIED | 200 km 相当の移動テストまでは実施 | 未検証 |

## 9. Game Runtime / Tools

| 機能 | 状態 | 根拠（src / test / report） | 検証環境 |
|---|---|---|---|
| ゲームループ（固定刻み・FPS 上限・一時停止・速度・可視性） | IMPLEMENTED | `src/game/loop.js` / `game-runtime.test.js` | Node 24.21.0 + Chromium |
| ECS（クエリ・システム・親子・タグ・レイヤー・プレハブ・プール） | IMPLEMENTED | `src/game/ecs.js` / `game-runtime.test.js`。規模により素の配列より遅い | Node 24.21.0 |
| シーン管理（非同期・解放保証・先読み） | IMPLEMENTED | `src/game/scene.js` / `game-runtime.test.js`。加算シーンは未対応 | Node 24.21.0 |
| GameObject（character/npc/item/trigger/effect/prop） | IMPLEMENTED | `src/game/objects.js` / `game-runtime.test.js` | Node 24.21.0 |
| プロファイラ / 統計 / デバッグ描画 | IMPLEMENTED | `src/profiler.js`, `src/debug.js` / `modules-1.1.test.js`。GPU 時間は環境依存 | Node 24.21.0 |
| ネットワーク / UI / AI システム | NOT IMPLEMENTED | 該当 src なし | — |

## 10. Platform / Verification

| 項目 | 状態 | 根拠 | 検証環境 |
|---|---|---|---|
| Node.js 単体テスト | IMPLEMENTED | `npm test` = `node --test --test-concurrency=1 tests/unit/*.test.js` | **Node 24.21.0: 529/529 成功（P0 で実行、2026-12-23）** |
| Chromium + SwiftShader（WebGL2） | PARTIAL | `report.json`: 57/58（1 件は既知の間欠的 GL エラー `1282`）/ `report15.json`: 13/13 | Chromium + SwiftShader（記録） |
| WebGPU 実 GPU E2E | IMPLEMENTED | `tests/browser/report-*.json` 16 本の合計 99/99 成功（P2〜P5-J1） | Apple M2 / Metal（記録、P0 未再実行） |
| 実 GPU（WebGL2 / Chrome・Edge） | NOT VERIFIED | WebGL2 の実 GPU 検証記録なし | 未検証 |
| Firefox | NOT VERIFIED | 環境なし | 未検証 |
| Safari / WebKit | NOT VERIFIED | 環境なし | 未検証 |
| スマートフォン実機 | NOT VERIFIED | 環境なし | 未検証 |
| WebGPU の他 GPU / 他 OS | NOT VERIFIED | Apple M2 / Metal のみ | 未検証 |
| Studio 統合 | NOT IMPLEMENTED | Studio の実体がリポジトリに無い | 未検証 |
| BLOCKCRAFT 実ゲーム統合 | NOT IMPLEMENTED | ファイル未受領 | 未検証 |

## 11. ライセンス

`UNLICENSED`（所有者が選定・追加するまで）。`package.json` と `README.md` に記載。詳細は `KNOWN_ISSUES.md`。
候補の比較・決定待ち事項・MIT 下書きは `P7_DISTRIBUTION_REPORT.md` と `docs/LICENSE-MIT.draft.txt` を参照（P8 で参照を追加）。ライセンスは未決定。

---

## 付録 A: P 段階の到達点（歴史的経緯の要約）

| 段階 | 主な成果 | 状態 | 詳細ドキュメント |
|---|---|---|---|
| P1 | Renderer Architecture / WebGL2 統合 / 能力検出 | IMPLEMENTED | `RENDERER_ARCHITECTURE.md` |
| P2 | WebGPU Backend（基本フォワード） | PARTIAL | `WEBGPU_GUIDE.md` |
| P2.1 | WebGPU 品質改善 | PARTIAL | `COMPATIBILITY_REPORT.md` |
| P3-A | Compute Core | IMPLEMENTED | `GPU_COMPUTE_ARCHITECTURE.md` |
| P3-B | GPU Particle | IMPLEMENTED | `GPU_PARTICLE_ARCHITECTURE.md` |
| P3-C | GPU Frustum Culling | IMPLEMENTED | `GPU_CULLING_ARCHITECTURE.md` |
| P3-D | GPU Skinning | IMPLEMENTED | `GPU_SKINNING_ARCHITECTURE.md` |
| P3-E | GPU Compute Integration | IMPLEMENTED | `GPU_BENCHMARKS.md` |
| P4-A | Occlusion Culling / HZB | IMPLEMENTED（統合は PARTIAL） | `OCCLUSION_CULLING_ARCHITECTURE.md` |
| P4-B | Meshlet / Cluster Culling | IMPLEMENTED | `MESHLET_ARCHITECTURE.md` |
| P4-C | GPU Driven Rendering | IMPLEMENTED | `GPU_DRIVEN_RENDERING_ARCHITECTURE.md` |
| P4-D | Advanced Rendering 統合・QA | IMPLEMENTED（Studio は未検証） | `ADVANCED_RENDERING_PIPELINE.md` |
| P5-A | GPU Physics Architecture | IMPLEMENTED | `GPU_PHYSICS_ARCHITECTURE.md` |
| P5-B | GPU Rigid Body（Hybrid） | PARTIAL | `GPU_RIGID_BODY_ARCHITECTURE.md` |
| P5-C | GPU Collision Detection | PARTIAL（GPU は Broad Phase） | `GPU_COLLISION_ARCHITECTURE.md` |
| P5-D | Soft Body（CPU XPBD） | IMPLEMENTED | `SOFT_BODY_ARCHITECTURE.md` |
| P5-F | Fluid Foundation（CPU SPH） | IMPLEMENTED | `FLUID_ARCHITECTURE.md` |
| P5-G | Physics Integration / Final QA | IMPLEMENTED | `P5_INTEGRATION_ARCHITECTURE.md` |
| P5-H / H2 | GPU Narrow Phase・Contact Solver | PARTIAL（Solver は Jacobi） | `GPU_CONTACT_SOLVER.md` |
| P5-I | GPU XPBD Soft Body | IMPLEMENTED（Normal/Mesh 同期は CPU） | `SOFT_BODY_GPU.md` |
| P5-J / J1 | GPU SPH Fluid / 近傍探索修正 | IMPLEMENTED（表面再構築等は未実装） | `FLUID_SPH_SOLVER.md`, `P5_J1_DEBUG_REPORT.md` |

> P5-E はこの環境に納品物が無いため未統合（各 P5 文書に記載）。これは「未実装」ではなく「未受領・未統合」として扱う。

## 付録 B: テスト件数の変遷（混在の解消）

| 記録 | 件数 | 出所 |
|---|---|---|
| 引き継ぎ時点（P1 最終） | 426 | `ZIP_README.md` / 旧 `FEATURE_MATRIX.md` |
| P4-D 時点 | 496 | `KNOWN_ISSUES.md` の旧記述 |
| P5-F 時点 | 523 | `README.md` の旧記述 |
| **P5-J1 時点** | **529** | P0 で `npm test` を実行し 529/529 成功を確認（2026-12-23） |
| **P2 時点** | **530** | P2 で `npm test` を実行し 530/530 成功を確認（2026-12-23、`stepAsync` 接続テスト +1） |
| **P3 時点** | **543** | P3 で `npm test` を実行し 543/543 成功を確認（2026-12-23、PBR/接線 8 件 + IBL 5 件） |
| **P4 時点** | **548** | P4 で `npm test` を実行し 548/548 成功を確認（2026-12-23、glTF テクスチャ/アニメーション 5 件） |
| **P5 時点** | **554** | P5 で `npm test` を実行し 554/554 成功を確認（2026-12-23、剛体 5 件 + 逆慣性 1 件） |
| **P6 時点（現行）** | **558** | P6 で `npm test` を実行し 558/558 成功を確認（2026-12-23、position 罠 4 件） |

古い件数は当時の記録であり、現在の状態ではない。以降は「Node 単体テストは P6 時点で 558 件」を正式な値とする。

## 付録 C: 段階4 空・雲・霧・雨（エンジン側、2026-12-28 追記）

詳細は `docs/SKY_CLOUD_RAIN.md`。すべて既定 OFF で既存シーンの後退なし。
実描画・実機での見た目は NOT VERIFIED（数値テストのみ）。

| 機能 | 状態 | 根拠（src / test） | 検証環境 |
|---|---|---|---|
| 大気散乱らしい空（AtmosphereSky・近似） | PARTIAL | `src/sky-atmosphere.js` / `tests/unit/sky-cloud-rain.test.js` | Node |
| 空気遠近（aerialPerspectiveFactor・計算のみ） | PARTIAL | 同上 | Node |
| 雲3種・coverage・風・seed（FBMレイヤー） | PARTIAL | `src/cloud.js` / 同上 | Node |
| 雲の影（地面の暗がり平面・代替） | PARTIAL | 同上 | Node |
| 局所霧（球/箱・上限16・入れ子シェル代替） | PARTIAL | `src/fog-volume.js` / 同上 | Node |
| ボリュームフォグ/日差しの筋（加算シャフト代替） | PARTIAL | 同上 | Node |
| 雨の筋・跳ね・波紋（線ジオメトリ） | IMPLEMENTED | `src/rain.js` / 同上 | Node |
| 水たまり（空色映り込み風・代替）/ 濡れ上乗せ | PARTIAL | 同上 | Node |
| 雪の積もり（積もり平面・代替） | PARTIAL | 同上 | Node |
| 屋根の下の雨遮蔽 | NOT IMPLEMENTED | `RAIN_ROOF_OCCLUSION` | — |

テスト件数: 段階4で18件追加し、Node 単体テストは 558 → 576 件。

## 付録 D: 段階3 水・ガラス・鏡＋段階3+4統合（2026-12-28 追記）

詳細は `docs/WATER_GLASS_MIRROR.md` と統合zip直下の `MERGE_NOTES.md`。
実描画・実機での見た目は NOT VERIFIED（数値テストのみ）。

| 機能 | 状態 | 根拠（src / test） | 検証環境 |
|---|---|---|---|
| 水面（反射・屈折・深さ色・泡・波紋・光の道） | PARTIAL | `src/water.js` / `tests/unit/water-glass-mirror.test.js` | Node |
| ガラス（屈折・色・すり代替・水滴代替） | PARTIAL | `src/glass.js` / 同上 | Node |
| 鏡（平面反射・解像度切替、斜めクリッピングなし） | PARTIAL | `src/mirror.js` / 同上 | Node |
| 透明ソート（renderOrder優先→境界中心距離） | IMPLEMENTED | `src/transparent.js` / 同上 | Node |
| SSR | NOT IMPLEMENTED | 判断理由は統合zipの TEST_REPORT.md | — |

テスト件数: 段階3で18件、段階4で18件追加し、統合後は Node 単体テスト 594/594（2026-12-28 実測）。

## 付録 E: 段階5 カメラの仕上げ（エンジン側、2026-12-28 追記）

詳細は `docs/CAMERA_FINISH.md`。土台は段階1+3+4統合済み（602件）。
すべて既定 OFF で既存シーンの後退なし（OFF 時は従来経路、追加サンプルなし）。
実描画・実機での見た目は NOT VERIFIED（数値テストのみ）。

| 機能 | 状態 | 根拠（src / test） | 検証環境 |
|---|---|---|---|
| FXAA（輝度エッジ方向ぼかし、HDR輝度近似） | PARTIAL | `src/camera-finish.js`, `src/renderer.js` / `tests/unit/camera-finish.test.js` | Node |
| MSAA（samples 2-8、RGBA16F/RGBA8、HDRでなくても可） | PARTIAL | 同上（MAX_SAMPLES で頭打ち） | Node |
| 被写界深度（深度ギャザー16サンプル、前景にじみ近似） | PARTIAL | 同上 | Node |
| モーションブラー（前フレームVP再投影、カメラの動きのみ） | PARTIAL | 同上 | Node |
| 物体ごとの速度バッファ | NOT IMPLEMENTED | `CAMERA_FINISH_STATUS` | — |
| ビネット | IMPLEMENTED | 同上 | Node |
| 色調整（プリセット5種、トーンマップ後） | IMPLEMENTED | 同上 | Node |
| ブルーム softKnee / radius（既定 0/1 で従来と同一） | IMPLEMENTED | `src/postprocessing.js`, `src/renderer.js` / 同上 | Node |

テスト件数: 段階5で17件追加し、Node 単体テストは 602 → 619 件（2026-12-28 実測 619/619）。
