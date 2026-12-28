# P0 「未実装」grep 突き合わせ表

最終更新: 2026-12-23（P0）

対象: プロジェクト内の全 Markdown（`node_modules` / `.git` / `dist` を除く）と `src/*.js` のコメント。「未実装」を含む行を 1 行 1 件で列挙し、判定を付けた。

## 判定の意味

| 判定 | 意味 |
|---|---|
| HISTORICAL | 冒頭に「歴史的記録」注記がある文書。作成時点の記述で、現在の状態の主張ではない（FEATURE_MATRIX との矛盾として扱わない）。 |
| CURRENT | 現行の正式文書（FEATURE_MATRIX / KNOWN_ISSUES / LIMITATIONS / CHANGES / TEST_REPORT / P0_DOC_AUDIT）。各行が FEATURE_MATRIX の状態と一致することを確認した。 |
| SRC（整合） | `src/*.js` のコメント。現行記述、または「P5-C では」等の段階限定の記述で、FEATURE_MATRIX と整合。誤解を招く現在形は P0 で修正済み。 |

## 集計

| 区分 | 件数 |
|---|---|
| Markdown: HISTORICAL | 183 |
| Markdown: CURRENT | 31 |
| src コメント: SRC（整合） | 14 |
| **合計** | **228** |

矛盾の残存: **0 件**。HISTORICAL は冒頭注記により現在の主張ではない。CURRENT と src コメントは全件を FEATURE_MATRIX と照合した。

## 対象外（P0 では変更しないもの）

- テストファイル内のコメント（例: `tests/unit/fluid.test.js` / `tests/unit/soft-body.test.js` 冒頭の「GPU ソルバは未実装」は P5-F/P5-D 当時の記述で、現在の実装と一致しない）。P0 の許可は「src コメント修正のみ」のため変更していない。次段階で修正すべき文書負債として記録する。
- 生成バンドル `massive-engine.js` / `massive-engine.mjs` / `dist/*` 内のコメント。ビルド生成物であり、情報源ではない。

## Markdown 全件

| 位置 | 抜粋 | 判定 |
|---|---|---|
| `ANIMATION_INTEGRATION.md:22` | 「GPU が書く storage」に変える拡張点がある。現時点では未実装。 | HISTORICAL |
| `ANIMATION_INTEGRATION.md:70` | glTF animation channel の自動変換は未実装。 | HISTORICAL |
| `ANIMATION_INTEGRATION.md:72` | GPU 上の clip 評価、GPU IK、GPU morph target は未実装。 | HISTORICAL |
| `ARCHITECTURE.md:11` | **WebGL2 を描画バックエンド**とし、レンダラを `renderer.js` に隔離して将来の WebGPU 差し替え余地を残す（WebGPU 自体は未実装）。 | HISTORICAL |
| `ARCHITECTURE.md:15` | **正直な文書化**。未実装・未検証を実装済みと書かない。 | HISTORICAL |
| `ARCHITECTURE.md:55` | \| `src/render/` \| バックエンド抽象（共通インターフェース、`BackendManager`、WebGL2 バックエンド、能力検出、リソース管理）。WebGPU / Native は未実装の予約 \| | HISTORICAL |
| `ARCHITECTURE.md:106` | ├─ backend 定義: webgl2（実装済み）/ webgpu（未実装）/ native（未実装） | HISTORICAL |
| `BACKEND_GUIDE.md:28` | ### 未実装・不正なバックエンド | HISTORICAL |
| `BACKEND_GUIDE.md:30` | new MassiveEngine.Engine({ canvas, backend: 'native' });  // E_BACKEND_UNAVAILABLE（未実装） | HISTORICAL |
| `BACKEND_GUIDE.md:108` | \| `E_BACKEND_UNAVAILABLE` \| バックエンドが未実装、またはこの環境で利用不可（フォールバック未許可） \| | HISTORICAL |
| `BACKEND_GUIDE.md:119` | 単体: `tests/unit/renderer-architecture.test.js`（インターフェース・選択・未実装エラー・不正名・能力検出・リソース解放） | HISTORICAL |
| `BACKEND_GUIDE.md:120` | ブラウザ: `tests/browser/run.mjs --only "Renderer:"`（実 WebGL2 でのインターフェース・能力・リソース生成/解放、auto 選択、未実装エラー） | HISTORICAL |
| `BACKEND_GUIDE.md:128` | Native GPU: 未実装（予約のみ） | HISTORICAL |
| `BENCHMARK_REPORT.md:14` | CPU SPH の 3 フレーム平均。**GPU ソルバは未実装**のため GPU の数値は無い。 | HISTORICAL |
| `BENCHMARK_REPORT.md:26` | CPU XPBD の 30 フレーム平均。**GPU ソルバは未実装**のため GPU の数値は無い。システム負荷で変動する。 | HISTORICAL |
| `BVH_IMPLEMENTATION.md:25` | 動的更新（refit / incremental）は未実装。毎フレーム再構築。 | HISTORICAL |
| `BVH_IMPLEMENTATION.md:26` | SAH 分割は未実装（中央値分割）。 | HISTORICAL |
| `BVH_IMPLEMENTATION.md:27` | GPU BVH は未実装。 | HISTORICAL |
| `CAPABILITY_SYSTEM.md:17` | nativeBackend: false,      // MASSIVE ENGINE の Native バックエンド（未実装） | HISTORICAL |
| `CHANGELOG.md:7` | 追加（P5-F Fluid Foundation）: `engine.fluids`（`FluidSimulationManager`）と `FluidWorld` / `FluidSolver` / `Fluid… | HISTORICAL |
| `CHANGELOG.md:8` | 追加（P5-D Soft Body）: `engine.softBodies`（`SoftBodyManager`）と `SoftBody` / `SoftBodyWorld` / `SoftBodyNode` /… | HISTORICAL |
| `CHANGELOG.md:21` | 追加（P1 Renderer Architecture）: 共通描画インターフェース `RendererBackend` / `assertRendererBackend` / `RENDERER_INTERFAC… | HISTORICAL |
| `CHANGELOG.md:97` | 未実装・未検証は docs/LIMITATIONS.md の「1.4 追加分」 | HISTORICAL |
| `CHANGELOG.md:112` | 追加: 拘束の基盤（`addConstraint`）と実験的な `DistanceConstraint` / `BallSocketConstraint`（**Hinge/Fixed は未実装**） | HISTORICAL |
| `CHANGELOG.md:117` | 既知: 転がり/ねじり摩擦は未実装（接触時角減衰 `contactAngularDamping` で近似）、カプセル×箱は近似、10k 動的体は 60fps に収まらない（docs/RIGID_BODY.md） | HISTORICAL |
| `CHANGES.md:17` | \| `KNOWN_ISSUES.md` \| P5-J1 時点へ現行化。未解決としてフレーキー 2 件、`GL INVALID_OPERATION (1282)`、実機・実 GPU 未検証、Studio / BL… | CURRENT |
| `CHANGES.md:26` | \| `src/fluid.js` \| 「GPU Compute ソルバは未実装」を実態（`enableGPU()` / `fluid-gpu.js` / overflow 時 CPU）に合わせた。`FLUID_… | CURRENT |
| `CHANGES.md:27` | \| `src/soft-body.js` \| 「GPU Compute 版は未実装」を実態（`enableGPU()` / `soft-body-gpu.js` / Normal・Mesh 同期は CPU）に合… | CURRENT |
| `CHANGES.md:28` | \| `src/render/backend-manager.js` \| 「WebGPU は未実装」の例示コメントを、実装済みかつ利用可能時のみ選択、に修正。Native GPU は未実装のまま。 \| | CURRENT |
| `CHANGES.md:38` | \| `P0_UNIMPLEMENTED_GREP.md` \| Markdown / src の「未実装」全件の突き合わせ表（判定付き）。 \| | CURRENT |
| `COMPATIBILITY_REPORT.md:82` | 間接 dispatch は未実装。 | HISTORICAL |
| `COMPUTE_API_REFERENCE.md:19` | \| Native \| （未実装） \| バックエンド自体が `E_BACKEND_UNAVAILABLE` \| | HISTORICAL |
| `COMPUTE_API_REFERENCE.md:211` | 間接 dispatch・複数パスをまとめる API・GPU タイマーは未実装（`NEXT_ROADMAP.md`）。 | HISTORICAL |
| `COMPUTE_CORE_TEST_REPORT.md:100` | 間接 dispatch・複数パス統合・GPU タイマー（未実装）。 | HISTORICAL |
| `DEVELOPMENT_REPORT.md:9` | **P1 Renderer Architecture 追記**: 共通描画インターフェース、`BackendManager`、WebGL2 バックエンド統合、能力検出、リソース抽象を実装しました。WebGPU / … | HISTORICAL |
| `DEVELOPMENT_REPORT.md:73` | \| `tests/unit/renderer-architecture.test.js` \| インターフェース・選択・未実装エラー・不正名・能力検出・リソース解放の 8 件 \| | HISTORICAL |
| `DEVELOPMENT_REPORT.md:74` | \| `tests/browser/run.mjs` \| 実 WebGL2 でのインターフェース・能力・リソース生成/解放、auto 選択、未実装エラーの 3 件 \| | HISTORICAL |
| `DEVELOPMENT_REPORT.md:137` | `backend: 'auto' \| 'webgl2'` の選択と、未実装の `webgpu` / `native` に対する明示エラー（ブラウザ） | HISTORICAL |
| `DEVELOPMENT_REPORT.md:179` | 未検証: 実 GPU の WebGPU、影/ポストプロセス/GPUスキニング等（未実装）、Native バックエンド。 | HISTORICAL |
| `FEATURE_MATRIX.md:13` | \| **NOT IMPLEMENTED** \| 未実装。コードが無い、または明示的なエラー / CPU 代替を返す。 \| | CURRENT |
| `FEATURE_MATRIX.md:28` | \| `—` \| 未実装のため検証対象が無い。 \| | CURRENT |
| `FEATURE_MATRIX.md:75` | \| WebGPU バックエンド（基本フォワード描画） \| PARTIAL \| `src/render/backends/webgpu.js` / `webgpu-backend.test.js`（モック）+ … | CURRENT |
| `FEATURE_MATRIX.md:126` | \| HDR（Radiance RGBE） \| IMPLEMENTED \| `src/formats/hdr.js` / `formats.test.js`。IBL 変換は未実装 \| Node 24.21.0 \| | CURRENT |
| `FEATURE_MATRIX.md:200` | \| GPU Contact Solver（Jacobi・固定小数点 Atomic） \| PARTIAL \| `src/gpu-contact-shaders.js`。Warm Starting・Sleepin… | CURRENT |
| `FEATURE_MATRIX.md:301` | \| P5-J / J1 \| GPU SPH Fluid / 近傍探索修正 \| IMPLEMENTED（表面再構築等は未実装） \| `FLUID_SPH_SOLVER.md`, `P5_J1_DEBUG_RE… | CURRENT |
| `FEATURE_MATRIX.md:303` | P5-E はこの環境に納品物が無いため未統合（各 P5 文書に記載）。これは「未実装」ではなく「未受領・未統合」として扱う。 | CURRENT |
| `FLUID_API.md:56` | GPU ソルバ未実装（effectiveMode は常に cpu）。 | HISTORICAL |
| `FLUID_API.md:57` | 水面再構築・屈折・双方向連成・自己衝突は未実装。 | HISTORICAL |
| `FLUID_ARCHITECTURE.md:16` | **GPU Compute ソルバは未実装**。WebGPU でも CPU で解き、`effectiveMode` は常に `'cpu'`。 | HISTORICAL |
| `FLUID_ARCHITECTURE.md:17` | 本格的な水面再構築、屈折、双方向連成は未実装。 | HISTORICAL |
| `FLUID_ARCHITECTURE.md:49` | `FLUID_MODES = ['cpu']`。GPU モードは未実装のため存在しない。 | HISTORICAL |
| `FLUID_ARCHITECTURE.md:53` | 自己衝突・表面メッシュ再構築・屈折・双方向 Rigid/Soft 連成は未実装。 | HISTORICAL |
| `FLUID_BENCHMARKS.md:16` | **GPU ソルバは未実装のため GPU の数値は存在しない**。 | HISTORICAL |
| `FLUID_BENCHMARKS.md:29` | 100,000 粒子は未測定。GPU との比較データは無い（未実装）。 | HISTORICAL |
| `FLUID_SPH_SOLVER.md:38` | *未実装。** 密度・圧力・力・積分・境界・状態更新のいずれも GPU Compute では実行していない。 | HISTORICAL |
| `GLTF_SKINNING.md:19` | \| glTF animation channel \| ❌ \| SkeletonAnimator の clip への変換は未実装 \| | HISTORICAL |
| `GPU_BROAD_PHASE.md:49` | 間接 dispatch / GPU ソートは未実装。 | HISTORICAL |
| `GPU_COLLISION_ARCHITECTURE.md:13` | 未実装: GPU Narrow Phase、GPU Contact 生成、GPU Solver、OBB / Capsule / Mesh Collider、Sleeping。 | HISTORICAL |
| `GPU_COLLISION_ARCHITECTURE.md:67` | GPU Narrow Phase / Contact 生成 / Solver は未実装（P5-D 以降）。 | HISTORICAL |
| `GPU_COLLISION_SYSTEM.md:36` | 角運動を含む接触 Impulse は未実装。 | HISTORICAL |
| `GPU_COMPATIBILITY.md:57` | \| Renderer への CPU Occlusion 統合 \| ❌ 未実装（深度 readback が無い） \| ❌ 未実装 \| | HISTORICAL |
| `GPU_COMPATIBILITY.md:99` | GPU Narrow Phase は WebGPU のみ（実 GPU 検証済み）。WebGL2 は CPU Narrow Phase。GPU Contact Solver は未実装で、Solver は CPU。`e… | HISTORICAL |
| `GPU_COMPUTE_ARCHITECTURE.md:160` | \| Native \| 未実装 \| `E_BACKEND_UNAVAILABLE`（バックエンド自体が未実装） \| | HISTORICAL |
| `GPU_CONSTRAINT_SYSTEM.md:45` | GPU ソルバは未実装（P5-C 以降）。 | HISTORICAL |
| `GPU_CONTACT_SOLVER.md:49` | Warm Starting は未実装（累積 Impulse はフレーム内のみ）。 | HISTORICAL |
| `GPU_CONTACT_SOLVER.md:50` | Sleeping は未実装。 | HISTORICAL |
| `GPU_CONTACT_SOLVER.md:51` | Position correction（Baumgarte）は GPU Solver に未実装（速度のみ）。 | HISTORICAL |
| `GPU_CULLING_API_REFERENCE.md:173` | Occlusion / HZB / LOD / Meshlet / Cluster は未実装。 | HISTORICAL |
| `GPU_CULLING_ARCHITECTURE.md:18` | Occlusion Culling / HZB / LOD / Meshlet / Cluster Culling は未実装（拡張点のみ）。 | HISTORICAL |
| `GPU_CULLING_ARCHITECTURE.md:135` | これらは未実装で、空 API だけを提供することはしていない。 | HISTORICAL |
| `GPU_DRIVEN_RENDERING.md:59` | 間接 dispatch は未実装。 | HISTORICAL |
| `GPU_DRIVEN_RENDERING_API.md:132` | 間接 dispatch は未実装。 | HISTORICAL |
| `GPU_DRIVEN_RENDERING_ARCHITECTURE.md:17` | 未実装: 間接 dispatch（`dispatchWorkgroupsIndirect`）、GPU 上での完全な描画リスト生成の | HISTORICAL |
| `GPU_DRIVEN_RENDERING_ARCHITECTURE.md:119` | 間接 dispatch は未実装（dispatch 数は CPU が決める）。 | HISTORICAL |
| `GPU_NARROW_PHASE.md:18` | \| GPU Contact Solver \| GPU \| ❌ **未実装** \| | HISTORICAL |
| `GPU_NARROW_PHASE.md:42` | GPU Contact Solver は未実装。Solver は CPU のまま。 | HISTORICAL |
| `GPU_PARTICLE_ARCHITECTURE.md:140` | 描画は `capacity` インスタンス分の頂点を常に実行する（非生存は縮退）。間接描画は未実装。 | HISTORICAL |
| `GPU_PARTICLE_ARCHITECTURE.md:142` | 衝突・外力場・カールノイズ・GPU スキニングとの連携は未実装。 | HISTORICAL |
| `GPU_PARTICLE_GUIDE.md:154` | 透明粒子のソートなし。間接描画・衝突・外力場は未実装。 | HISTORICAL |
| `GPU_PHYSICS_API.md:91` | Constraint / 本格 Collision / 流体 / Soft Body は未実装（P5-B 以降）。 | HISTORICAL |
| `GPU_PHYSICS_ARCHITECTURE.md:15` | 未実装: 本格的な衝突検出・拘束ソルバ・流体・Soft Body（P5-B 以降）。 | HISTORICAL |
| `GPU_PHYSICS_ARCHITECTURE.md:84` | Constraint ソルバ・本格衝突・流体・Soft Body は未実装。 | HISTORICAL |
| `GPU_PHYSICS_COMPATIBILITY.md:52` | \| GPU Narrow Phase / Contact / Solver \| ❌ 未実装 \| ❌ \| | HISTORICAL |
| `GPU_PHYSICS_COMPATIBILITY.md:64` | \| GPU Compute ソルバ \| ❌ 未実装 \| ❌ \| | HISTORICAL |
| `GPU_PHYSICS_COMPATIBILITY.md:80` | \| GPU Compute ソルバ \| ❌ 未実装 \| ❌ \| | HISTORICAL |
| `GPU_RIGID_BODY_API.md:89` | Collision / Constraint は CPU（GPU では未実装）。 | HISTORICAL |
| `GPU_RIGID_BODY_API.md:90` | 接触 Impulse は線形のみ。Sleeping 未実装。 | HISTORICAL |
| `GPU_RIGID_BODY_ARCHITECTURE.md:16` | 未実装: GPU 上の衝突検出・接触ソルバ、OBB、Capsule、メッシュ衝突、Sleeping、 | HISTORICAL |
| `GPU_RIGID_BODY_ARCHITECTURE.md:41` | \| Broadphase / Narrowphase \| ❌（P5-B では未実装） \| ✅ \| | HISTORICAL |
| `GPU_RIGID_BODY_ARCHITECTURE.md:91` | 接触 Impulse は線形のみ（角速度への Impulse は未実装）。 | HISTORICAL |
| `GPU_RIGID_BODY_ARCHITECTURE.md:93` | Sleeping は未実装。 | HISTORICAL |
| `GPU_RIGID_BODY_DATA_LAYOUT.md:44` | Sleeping は `id.w` を使う予定（未実装）。 | HISTORICAL |
| `GPU_RIGID_BODY_INTEGRATION.md:40` | 統計: Total / Active / Sleeping（未実装表示）/ Collision / Contact / Tick / | HISTORICAL |
| `GPU_RIGID_BODY_INTEGRATION.md:44` | 数値はすべて実システムから取得し、未実装は「n/a（未実装）」と表示する。 | HISTORICAL |
| `GPU_RIGID_BODY_INTEGRATION.md:50` | Sleeping は未実装。 | HISTORICAL |
| `GPU_SIMULATION_PIPELINE.md:15` | 5. `constraint-processing` … P5-A は地面平面のみ（拘束ソルバは未実装） | HISTORICAL |
| `GPU_SIMULATION_PIPELINE.md:16` | 6. `collision-processing` … P5-A は地面平面のみ（本格衝突は未実装） | HISTORICAL |
| `GPU_SIMULATION_PIPELINE.md:36` | 1 invocation = 1 body。body 間の相互作用は P5-A には無い（衝突・拘束が未実装のため）。 | HISTORICAL |
| `GPU_SKINNING_ARCHITECTURE.md:112` | glTF animation channel の SkeletonAnimator clip への変換は未実装。 | HISTORICAL |
| `IMPLEMENTATION_REPORT.md:12` | *なし。** WebGPU Compute ソルバは未実装。`effectiveMode` は常に `'cpu'`。 | HISTORICAL |
| `IMPLEMENTATION_REPORT.md:30` | GPU の数値は存在しない（未実装）。平均近傍数は上限 64 に近く、密度は過小評価されている。 | HISTORICAL |
| `IMPLEMENTATION_REPORT.md:32` | ## 6. 未実装・未検証機能 | HISTORICAL |
| `KNOWN_ISSUES.md:23` | 実装済みバックエンドは **WebGL2 と WebGPU**。Native GPU は未実装（予約）。`navigator.gpu` が無い環境では WebGPU は使えない。 | CURRENT |
| `KNOWN_ISSUES.md:29` | シェーディングは Blinn-Phong。**PBR・法線マップ・SSAO/SSR・ブルーム・トーンマッピング・MRT・デファードは未実装**。 | CURRENT |
| `KNOWN_ISSUES.md:53` | GPU 物理は積分・Broad Phase・Narrow Phase・Contact の一部。Solver は段階により CPU / Jacobi GPU。Warm Starting・Sleeping・GPU 位置… | CURRENT |
| `KNOWN_ISSUES.md:60` | ルートモーション・モーフターゲット・GPU アニメーション/IK/モーフは未実装。 | CURRENT |
| `KNOWN_ISSUES.md:66` | HDR は読み込みのみで、PMREM/IBL への変換は未実装。 | CURRENT |
| `KNOWN_ISSUES.md:74` | 天候・雲・大気散乱・水面反射/屈折・体積フォグは未実装。 | CURRENT |
| `KNOWN_ISSUES.md:78` | Soft Body GPU XPBD は WebGPU のみ。Normal Update と Mesh 同期は CPU（readback 経由）で、ゼロコピー描画は未実装。Box Collider は GPU パス… | CURRENT |
| `KNOWN_ISSUES.md:79` | Fluid GPU SPH は WebGPU のみ。近傍バケット容量超過時はそのフレームを CPU で再実行する（`overflowFallback`）。表面再構築・泡・Fluid × Rigid 双方向連成は未実装。 | CURRENT |
| `KNOWN_ISSUES.md:85` | 音声は偽 AudioContext の単体テストのみ。実出力は未確認。エフェクト・環境音は未実装。 | CURRENT |
| `MESHLET_ARCHITECTURE.md:15` | 未実装: P4-C の GPU Driven Rendering（間接 dispatch、GPU での描画リスト完全生成、 | HISTORICAL |
| `MESHLET_ARCHITECTURE.md:123` | ## 10. 将来拡張（未実装） | HISTORICAL |
| `MESHLET_LOD.md:69` | LOD 選択は Mesh 単位。Cluster / Meshlet ごとの独立した LOD 選択は未実装。 | HISTORICAL |
| `MESHLET_LOD.md:71` | HLOD / Impostor は未実装。 | HISTORICAL |
| `NEXT_ROADMAP.md:94` | 実行環境（Web/Native）の境界を定義してから追加する。現時点では未実装の予約。 | HISTORICAL |
| `NEXT_ROADMAP.md:257` | ## P5 設計提案（次段階・今回は未実装） | HISTORICAL |
| `NEXT_ROADMAP.md:317` | CPU ベンチを実装。**GPU ソルバは未実装**で effectiveMode は常に cpu。 | HISTORICAL |
| `NEXT_ROADMAP.md:330` | CPU ベンチを追加。**GPU ソルバは未実装**で effectiveMode は常に cpu。 | HISTORICAL |
| `OCCLUSION_CULLING.md:52` | Reversed-Z の GPU 対応は未実装（CPU は対応）。 | HISTORICAL |
| `OCCLUSION_CULLING.md:53` | WebGL2 / CPU の描画統合は未実装。 | HISTORICAL |
| `OCCLUSION_CULLING_ARCHITECTURE.md:14` | 未実装: WebGL2 / CPU の**描画ループへの** Occlusion 統合（深度 readback が無いため。理由を明記）。 | HISTORICAL |
| `OCCLUSION_CULLING_ARCHITECTURE.md:15` | 未実装: Occlusion を通常 Mesh の個別 draw に適用（WebGPU core に multi-draw が無い）。 | HISTORICAL |
| `OCCLUSION_CULLING_ARCHITECTURE.md:90` | ## 6. 将来拡張（未実装） | HISTORICAL |
| `P0_DOC_AUDIT.md:20` | \| WebGPU \| `docs/LIMITATIONS.md` と旧 `FEATURE_MATRIX.md` は「未実装」、`KNOWN_ISSUES.md` は「実装済み」 \| `src/render/b… | CURRENT |
| `P0_DOC_AUDIT.md:21` | \| Fluid の GPU \| `src/fluid.js` 冒頭は「GPU Compute ソルバは未実装」。一方 `src/fluid-gpu.js`（GPU SPH）が存在 \| `FluidWorld.… | CURRENT |
| `P0_DOC_AUDIT.md:22` | \| Soft Body の GPU \| `src/soft-body.js` 冒頭は「GPU Compute 版は未実装」。一方 `src/soft-body-gpu.js` が存在 \| `SoftBody.… | CURRENT |
| `P0_DOC_AUDIT.md:35` | \| 段階固有成果物 \| `P0_DOC_AUDIT.md`（本文書）、`P0_UNIMPLEMENTED_GREP.md`（未実装 grep 全件の突き合わせ表） \| | CURRENT |
| `P0_DOC_AUDIT.md:44` | ## 5. 「未実装」grep の突き合わせ | CURRENT |
| `P0_DOC_AUDIT.md:46` | Markdown 全体の「未実装」出現を全件抽出し、`P0_UNIMPLEMENTED_GREP.md` に 1 行 1 件で判定を付けた。集計: **Markdown 214 件（HISTORICAL 183 /… | CURRENT |
| `P5_FINAL_QA_REPORT.md:34` | \| Rigid × Particle \| ❌ 未実装 \| | HISTORICAL |
| `P5_FINAL_QA_REPORT.md:36` | \| Soft × Particle \| ❌ 未実装 \| | HISTORICAL |
| `P5_FINAL_QA_REPORT.md:37` | \| Soft × Fluid \| ❌ 未実装 \| | HISTORICAL |
| `P5_FINAL_QA_REPORT.md:39` | \| Particle × Fluid \| ❌ 未実装 \| | HISTORICAL |
| `P5_FINAL_QA_REPORT.md:59` | ## 9. 未実装・未検証機能 | HISTORICAL |
| `P5_H_IMPLEMENTATION_STATUS.md:10` | \| **GPU Contact Solver** \| **Unsupported（未実装）** \| | HISTORICAL |
| `P5_IMPLEMENTATION_STATUS.md:14` | \| GPU Collision Detection（P5-C） \| Partially Implemented \| GPU Broad Phase \| ✅ CPU Broad/Narrow/Solver \… | HISTORICAL |
| `P5_IMPLEMENTATION_STATUS.md:15` | \| GPU Soft Body（P5-D） \| CPU Fallback \| ❌ \| ✅ XPBD \| GPU ソルバ未実装 \| | HISTORICAL |
| `P5_IMPLEMENTATION_STATUS.md:16` | \| GPU Fluid（P5-F） \| CPU Fallback \| ❌ \| ✅ SPH \| GPU ソルバ未実装、P5-E 不在のため P5-D ベース \| | HISTORICAL |
| `P5_IMPLEMENTATION_STATUS.md:28` | \| GPU Narrow Phase / Contact 生成 / Solver \| Unsupported（P5-C で未実装） \| | HISTORICAL |
| `P5_IMPLEMENTATION_STATUS.md:52` | GPU Narrow Phase / Contact Generation / Overflow Detection は Implemented（WebGPU Compute、実 GPU 検証）。GPU Conta… | HISTORICAL |
| `P5_INTEGRATION_ARCHITECTURE.md:72` | Soft Body / Fluid のソルバは CPU（GPU ソルバ未実装）。 | HISTORICAL |
| `P5_J1_DEBUG_REPORT.md:61` | Surface Reconstruction、Fluid × Rigid 双方向連成、Lab の GPU トグルは未実装。 | HISTORICAL |
| `P5_MIGRATION_GUIDE.md:36` | Soft Body / Fluid は GPU ソルバ未実装で常に CPU。 | HISTORICAL |
| `README.md:9` | **3.0の確認状況:** P5-F 時点で単体テスト **523/523 成功**（直列実行。Fluid 5 件を含む）。ブラウザテストは `run.mjs`（WebGL2）が 58 件中 **57件成功・1件失… | HISTORICAL |
| `README.md:18` | - **2.0 の汎用エンジン拡張**では、物理拘束、キャラクター/ナビゲーション、環境描画、CPUスキニング、投影デカール、更新可能な3D文字、Save/Load を追加・拡張しました。未実装範囲と既知の制限は … | HISTORICAL |
| `README.md:99` | WebGPU は未検証の実 GPU があるほか、影・ポストプロセス・GPU スキニング等は未実装です。Native バックエンドは未実装。 | HISTORICAL |
| `README.md:182` | 実装済み／未実装の機能一覧 | HISTORICAL |
| `RENDERER_ARCHITECTURE.md:10` | 現在の **WebGL2 レンダラーを維持したまま**、WebGPU / Native GPU バックエンドを差し替えられる共通構造を作る。P1 で WebGL2 を共通構造へ統合し、P2 で **WebGPU バ… | HISTORICAL |
| `RENDERER_ARCHITECTURE.md:67` | \| `native` \| **未実装**。`E_BACKEND_UNAVAILABLE` \| | HISTORICAL |
| `RENDERER_ARCHITECTURE.md:119` | \| Native GPU \| **未実装** \| | HISTORICAL |
| `RENDERER_INTEGRATION.md:130` | Occlusion / HZB / LOD は未実装。拡張点は `GPU_CULLING_ARCHITECTURE.md`。 | HISTORICAL |
| `SOFT_BODY_API.md:29` | \| `effectiveMode` \| 常に `'cpu'`（GPU ソルバ未実装） \| | HISTORICAL |
| `SOFT_BODY_API.md:53` | `volumePreservation`（保存のみ。体積保存は未実装）。 | HISTORICAL |
| `SOFT_BODY_API.md:66` | GPU ソルバ未実装（常に CPU）。 | HISTORICAL |
| `SOFT_BODY_ARCHITECTURE.md:16` | **GPU ソルバは未実装**。WebGPU でも CPU XPBD で実行し、`effectiveMode` は常に `'cpu'`。 | HISTORICAL |
| `SOFT_BODY_ARCHITECTURE.md:17` | 自己衝突、体積保存、Soft Body と Rigid Body の双方向連成は未実装。 | HISTORICAL |
| `SOFT_BODY_ARCHITECTURE.md:65` | GPU バッファへ直接書く最適化は未実装。 | HISTORICAL |
| `SOFT_BODY_BENCHMARKS.md:16` | **GPU ソルバは未実装のため CPU のみ**。GPU の数値は存在しない。 | HISTORICAL |
| `SOFT_BODY_GPU.md:33` | Geometry を更新する（`needsUpdate()`）。**ゼロコピー描画は未実装**で、readback が必要。 | HISTORICAL |
| `SOFT_BODY_GPU.md:37` | CPU Solver 経路のみ。Soft × Rigid の双方向連成は未実装。 | HISTORICAL |
| `SOFT_BODY_GPU.md:44` | Normal Update は GPU 未実装。 | HISTORICAL |
| `SOFT_BODY_GPU.md:47` | 自己衝突・体積保存・双方向連成は未実装。 | HISTORICAL |
| `SOFT_BODY_SOLVER.md:44` | ソルバは逐次（Gauss-Seidel）。GPU 並列化は未実装。 | HISTORICAL |
| `TEST_REPORT_P5_J1_HISTORICAL.md:17` | Fluid は CPU SPH のみで、GPU ソルバは未実装。`effectiveMode` は常に `cpu`。以下は過去の記録。 | HISTORICAL |
| `TEST_REPORT_P5_J1_HISTORICAL.md:28` | Soft Body は CPU XPBD のみで、GPU ソルバは未実装。`effectiveMode` は常に `cpu`。以下は過去の記録。 | HISTORICAL |
| `TEST_REPORT_P5_J1_HISTORICAL.md:345` | WebGPU（未実装） | HISTORICAL |
| `TEST_REPORT_P5_J1_HISTORICAL.md:353` | webgpu / native が未実装として明示エラー、偽装しない（`mm.backend === null` も確認）、不正名は `E_BACKEND_INVALID` | HISTORICAL |
| `TEST_REPORT_P5_J1_HISTORICAL.md:365` | `Renderer: auto は WebGL2 を選び、WebGPU/Native を実装済みと表示しない` → **PASS**（この Chromium では `navigator.gpu` は存在するが、We… | HISTORICAL |
| `TEST_REPORT_P5_J1_HISTORICAL.md:367` | `Renderer: 未実装バックエンドは明示エラー、不正名は E_BACKEND_INVALID` → **PASS** | HISTORICAL |
| `WEBGPU_GUIDE.md:15` | \| Native GPU バックエンド \| **未実装**（予約） \| | HISTORICAL |
| `WEBGPU_GUIDE.md:16` | \| 影・ポストプロセス・GPU スキニング・モーフ・ライン描画 \| **未実装**（v1） \| | HISTORICAL |
| `WEBGPU_GUIDE.md:68` | new Engine({ canvas, backend: 'native' });                       // E_BACKEND_UNAVAILABLE（未実装） | HISTORICAL |
| `WEBGPU_GUIDE.md:198` | 未検証: 性能測定、影/ポストプロセス等の未実装機能、Windows/Linux GPU、Firefox/Safari。 | HISTORICAL |
| `docs/ADVANCED_API.md:59` | 制限: 非一様スケールは近似。リミットは特異点付近で不安定。物理拘束と同時に解くことはしません。GPU スキニングは未実装です。 | HISTORICAL |
| `docs/API.md:223` | **Environment**: `new FogSystem({color,density,near,far,heightFalloff,baseHeight}).apply(scene)`は距離と高さに応じたフ… | HISTORICAL |
| `docs/API.md:224` | **Scene helpers**: `createDecal({scene,target,position,normal,size,depth,normalOffset,...})`は対象メッシュの三角形を投影範… | HISTORICAL |
| `docs/ASSET_FORMATS.md:19` | \| FBX \| ❌ \| ❌ \| 未実装 \| | HISTORICAL |
| `docs/ASSET_FORMATS.md:22` | 凡例: ✅ 実装＋単体テスト済み ／ 🟡 部分実装（未対応範囲は上記）／ ❌ 未実装。 | HISTORICAL |
| `docs/ASSET_FORMATS.md:85` | FBX、Draco、KHR_KTX2、glTF アニメーション/スキニングは未実装です。 | HISTORICAL |
| `docs/ASSET_FORMATS.md:86` | HDR はデータの読み込みのみで、環境マップ（PMREM 等）への変換・IBL は未実装です。 | HISTORICAL |
| `docs/FEATURES.md:3` | # 実装済み／未実装の機能一覧 | HISTORICAL |
| `docs/FEATURES.md:5` | 凡例: ✅ 実装し、テストで確認済み ／ 🟡 実装済みだが確認範囲が限定的 ／ ❌ 未実装 | HISTORICAL |
| `docs/FEATURES.md:23` | \| WebGPU \| ❌ \| 未実装。将来のバックエンド分離のためレンダラーを `renderer.js` に隔離している**だけ**です \| | HISTORICAL |
| `docs/FEATURES.md:25` | \| Environment（水面波・昼夜・グラデーション空/星・距離/高さフォグ） \| 🟡 \| 水面反射/屈折、雲・大気散乱、体積フォグは未実装 \| | HISTORICAL |
| `docs/FEATURES.md:26` | \| ボーン階層アニメーション、クリップフェード/イベント、4ウェイトCPUスキニング \| 🟡 \| GPUスキニング、IK、ルートモーションは未実装 \| | HISTORICAL |
| `docs/FEATURES.md:27` | \| glTF 読み込み・GPUスキニング・WebGPU \| ❌ \| 未実装 \| | HISTORICAL |
| `docs/FEATURES.md:34` | \| 空間分割（物理は一様グリッド／ボクセルはチャンク） \| ✅ \| 描画側の八分木等は未実装 \| | HISTORICAL |
| `docs/FEATURES.md:66` | 凡例: ✅ 実装＋テスト済み ／ 🟡 部分実装（制限あり）／ ❌ 未実装 | HISTORICAL |
| `docs/FEATURES.md:74` | \| 広域: SAP（Sweep and Prune） \| ❌ \| 未実装 \| | HISTORICAL |
| `docs/FEATURES.md:93` | \| オクルージョンカリング \| 🟡 \| **構造のみ**: `renderer.visibilityFilter` フックで外部の判定を接続できる。判定アルゴリズム自体は未実装 \| | HISTORICAL |
| `docs/FEATURES.md:103` | \| パーティクル（プール、一括更新、swap 削除、発光、決定的乱数） \| 🟡 \| CPU シミュレーションのみ。GPU 上の更新・テクスチャ付きスプライト・ソートは未実装 \| | HISTORICAL |
| `docs/FEATURES.md:110` | \| リソース: 重複排除、読み込み中の共有、OBJ、テキスト/JSON/バイナリ、マテリアル共有 \| 🟡 \| glTF・シェーダ差し替え機能・音声デコードの重複排除は未実装。OBJ のマテリアル(mtl)は… | HISTORICAL |
| `docs/FEATURES.md:116` | \| デバッグ描画（別オーバーレイ、既定 OFF） \| 🟡 \| 形・OBB 回転・カプセル・平面・接触・ID。深度テストなし、空間セルの可視化は未実装 \| | HISTORICAL |
| `docs/FEATURES.md:119` | ## 未実装のまま（誇張しないために明記） | HISTORICAL |
| `docs/FEATURES.md:129` | 未実装: 転がり/ねじり摩擦（接触時角減衰で近似）、重心オフセット・複合形状・メッシュ・凸包 | HISTORICAL |
| `docs/FEATURES.md:133` | 未実装: シーンオブジェクトの完全な裏読み込み/ストリーミング、NodeのないEntityを挟むNode階層同期、物理座標のローカル化、厳密な形状の範囲検索、仮想スティック等の UI、任意のbehavior状態保存… | HISTORICAL |
| `docs/FEATURES.md:136` | 凡例: ✅ 実装＋テスト済み ／ 🟡 部分実装 ／ ❌ 未実装 | HISTORICAL |
| `docs/FEATURES.md:143` | \| WebGPU バックエンド \| ❌ \| 未実装。`navigator.gpu` の有無は報告するが偽装しない \| | HISTORICAL |
| `docs/FEATURES.md:144` | \| Native GPU バックエンド \| ❌ \| 未実装 \| | HISTORICAL |
| `docs/FEATURES.md:145` | \| 未実装バックエンドの明示エラー / 明示許可時のみフォールバック \| ✅ \| `E_BACKEND_UNAVAILABLE` / `E_BACKEND_INVALID` \| | HISTORICAL |
| `docs/FEATURES.md:151` | 凡例: ✅ 実装＋単体テスト済み ／ 🟡 部分実装 ／ ❌ 未実装 | HISTORICAL |
| `docs/FEATURES.md:163` | \| HDR（Radiance RGBE）読み込み \| ✅ \| フラット/RLE。IBL 変換は未実装 \| | HISTORICAL |
| `docs/FEATURES.md:164` | \| FBX \| ❌ \| 未実装 \| | HISTORICAL |
| `docs/FEATURES.md:170` | \| GPU パーティクル / GPU スキニング / 法線マップ / PBR シェーダ / WebGPU \| ❌ \| 従来どおり未実装 \| | HISTORICAL |
| `docs/FEATURES.md:174` | 実装済み: Web Worker 地形生成 / 地形LODジオモーフィング / 通常メッシュLODクロスフェード / FogSystem / Floating Origin（X/Z既定）。制限: Instance/… | HISTORICAL |
| `docs/GAME_RUNTIME.md:305` | LIMITATIONS.md の「1.3 追加分」を参照してください。主なもの: シーンオブジェクトの完全な裏生成・レベルストリーミングは未実装／Node階層同期はNode付きの非剛体親子に限定／Sleep中のSt… | HISTORICAL |
| `docs/LIMITATIONS.md:14` | **描画**: Blinn-Phong のみ（PBR・法線マップ・SSAO/SSR/ブルーム・トーンマッピング・MRT・デファードは未実装）。影は方向光 1 灯。WebGPU は基本フォワード描画のみ。 | CURRENT |
| `docs/LIMITATIONS.md:16` | **物理**: `PhysicsWorld` は球と AABB（回転なし）。`CollisionWorld` は検出専用。拘束は実験的。GPU 物理は積分・Broad Phase・Narrow Phase の一部で… | CURRENT |
| `docs/LIMITATIONS.md:17` | **Soft Body / Fluid**: GPU ソルバは WebGPU のみ。Soft Body の Normal/Mesh 同期は CPU。表面再構築・自己衝突・双方向連成は未実装。ファサードの `effe… | CURRENT |
| `docs/LIMITATIONS.md:19` | **ワールド**: Floating Origin は既定 X/Z のみ。天候・雲・大気散乱・水面反射は未実装。メモリ量は見積り。 | CURRENT |
| `docs/RIGID_BODY.md:77` | `contactAngularDamping`（既定 1.0）: 接触中の物体に角減衰を足す**転がり/ねじり抵抗の近似**。転がり/ねじり摩擦そのものは未実装で、これが無いと球が空転し続けて眠れない。純粋な転がり… | HISTORICAL |
| `docs/RIGID_BODY.md:130` | 転がり/ねじり摩擦、Generic 6-DOF constraint: 未実装。各拘束ソルバーは実験的で、製品向けの完全な拘束ソルバーではありません。 | HISTORICAL |
| `docs/STREAMING_API.md:140` | *未実装**: クロスフェード（距離ディザ）、ジオモーフィング。このエンジンのシェーダーに該当機能がないためです。LOD の切替は瞬時で、境界で「ポッピング」が見える場合があります。 | HISTORICAL |

## src コメント全件

| 位置 | 抜粋 | 判定 |
|---|---|---|
| `src/debug.js:11` | 未実装: 深度テスト（オーバーレイなので物体の裏側も見える）、カリング統計の可視化。 | SRC（整合） |
| `src/engine.js:58` | backend('auto'\|'webgl2'\|'webgpu'\|'native')  allowBackendFallback(false; true は未実装/利用不可時に別バックエンドへ明示フォールバック) | SRC（整合） |
| `src/engine.js:375` | /** 使用中のバックエンド名（'webgl2' \| 'webgpu'）。Native は未実装。 */ | SRC（整合） |
| `src/fluid-gpu.js:245` | /** 粒子状態を CPU へ読み戻す（描画・統計用。シミュレーションループの最���化は未実装）。 */ | SRC（整合） |
| `src/gpu-collision.js:123` | 線形速度のみの Impulse 応答（角速度への Impulse は P5-B では未実装）。 | SRC（整合） |
| `src/gpu-collision.js:263` | GPU ソルバは未実装。ヒンジは点拘束 + 軸周りの相対角の近似クランプ。 | SRC（整合） |
| `src/gpu-collision.js:334` | GPU Narrow Phase は P5-C では未実装。 | SRC（整合） |
| `src/gpu-culling.js:377` | if (mode === 'cpu') this._occlusionFallbackReason = 'CPU HZB（HierarchicalZBuffer）は利用できますが、Renderer の深度 read… | SRC（整合） |
| `src/render/backend-manager.js:11` | 利用できなければ選ばれない（WebGL2 を WebGPU と偽装しない）。Native GPU は未実装。 | SRC（整合） |
| `src/render/backend-manager.js:27` | native: { implemented: false, description: 'Native GPU（予約・未実装）', reason: 'Native GPU バックエンドは未実装です。' } | SRC（整合） |
| `src/render/backend-manager.js:127` | const reason = this._defs.get(requested).reason \|\| requested + ' は未実装です。'; | SRC（整合） |
| `src/render/capabilities.js:10` | 「API があるか」と「バックエンドが実装済みか」を別々に持つ（未実装を available と偽らない）。 | SRC（整合） |
| `src/resources.js:100` | /** シェーダ等のソース文字列（用途は呼び出し側。エンジンのシェーダ差し替え機能は未実装）。 */ | SRC（整合） |
| `src/soft-body.js:265` | /** CPU の結果を描画 Geometry へ反映する（GPU バッファ同期は未実装）。 */ | SRC（整合） |
