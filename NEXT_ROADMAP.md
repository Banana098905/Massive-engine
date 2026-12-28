> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# MASSIVE ENGINE 3.0 — 次の開発ロードマップ

最終更新: P5-C GPU Collision Detection
前提: Node 単体テストと Chromium（Playwright）のブラウザテストを実施。WebGPU / Compute は macOS 26.7.2・Apple M2 の Metal アダプタ（`apple/metal-3`）で検証済み。他 GPU・他 OS・実機・Studio・BLOCKCRAFT は未検証。

優先度は「利用者の価値 × リスク低減」で並べています。各項目に完了条件を付けました。

> **P1 Renderer Architecture は完了**: 共通インターフェース、`BackendManager`、WebGL2 バックエンド統合、能力検出（3 段階）、リソース抽象、Engine 統合、テスト、ドキュメントを実装済み。WebGPU / Native バックエンドの実装は下記 P4-23 のまま。

## P0: 引き継ぎ直後にやる（安定性・検証基盤）

1. **実 GPU でのベースライン計測**
   - Chrome/Edge（実 GPU）で `tests/browser/run.mjs` と `bench/` を実行し、FPS・フレーム時間・ドローコール・GPU メモリを記録する。
   - 完了条件: `docs/PERFORMANCE.md` に実 GPU の数値が追記され、SwiftShader の値と区別されている。
2. **CI の整備**
   - Node 単体テスト、ビルド、Chromium（ヘッドレス）ブラウザテストを自動実行する。
   - 完了条件: push ごとにビルド＋単体テストが走り、失敗が可視化される。ブラウザは任意ジョブでよい。
3. **フレーキーなストリーミングテストの安定化**
   - `100km 移動` と `[5] 高速移動` を、固定件数・固定フレーム率の閾値から、実測スループット/相対比較へ変更する。乱数は固定シードのまま。
   - 完了条件: 10 回連続で全 426 件が成功し、性能退行時には失敗する。
4. **ライセンスの決定**
   - 所有者が `LICENSE` を追加し、`package.json` の `license` を更新する。
   - 完了条件: README の「ライセンス未設定」記述が実態に置き換わる。
5. **Studio / BLOCKCRAFT の実体受け取りと統合検証**
   - リポジトリに無いため未実施。受け取り次第、公開 API 経由の動作確認とスモークテストを行う。
   - 完了条件: 統合ガイド（`docs/BLOCKCRAFT統合ガイド.md`）に沿った実機確認。

## P1: 描画品質の中核（Three.js との比較で最大の差）

6. **PBR マテリアル + 法線マップ**
   - Cook-Torrance（GGX）をフォワードシェーダへ追加。`Material` に `metallic/roughness/normalMap/aoMap` を追加し、既存 Blinn-Phong は既定として維持。
   - `Geometry.computeTangents()` とレンダラのタンジェント属性転送を実装。
   - 完了条件: 既存の描画テストが全 PASS。PBR 球のスクリーンショット比較と、法線マップ ON/OFF の画像差をブラウザテストで確認。
7. **HDR 描画パイプライン + トーンマッピング + ブルーム**
   - 浮動小数点レンダーターゲット、ACES トーンマップ、ブルーム、ポストプロセスの HDR 対応。
   - 完了条件: HDR 値がクリップせず、トーンマップの有無で画像が変わることをテスト。
8. **環境マップ / IBL**
   - `parseHDR` のデータから PMREM 相当の前計算を行い、`Scene.environment` として適用。ライトプローブはその後。
   - 完了条件: HDR 環境光の ON/OFF で画像が変わり、GL エラーなし。
9. **glTF 完全対応**
   - テクスチャ（images/samplers）、スキニング、アニメーション、モーフ、sparse accessor、Draco は任意。
   - 完了条件: 公開サンプル glTF を読み込み、メッシュ・材質・アニメが再生される。パーサの単体テストを拡充。
10. **GPU スキニング / GPU パーティクル**
    - スキン行列をテクスチャ/ユニフォームでシェーダへ。パーティクルは transform feedback か頂点シェーダ更新。
    - 完了条件: CPU 版と同じ見た目になることを画像比較で確認。10 万パーティクルでフレーム時間改善を計測。
11. **ライト拡張**
    - スポットライト、エリアライト近似、点光源の影（または影の優先度管理）、ライト上限の動的化。
    - 完了条件: 各ライトのテストシーンと画像確認。

## P2: 物理・ワールド・オーディオ

12. **剛体拘束の安定化**
    - 拘束ソルバの収束改善、ジョイント別テスト（モーター・リミット・ドリフト）、転がり/ねじり摩擦。
    - 完了条件: 既存の Node/ブラウザ物理テストが全て安定して成功し、ヒンジのドリフトが < 0.02 になる。
13. **CCD の形状拡張・凸包/複合形状**
    - 全形状の連続判定、凸包コライダ、複合形状、重心オフセット。
    - 完了条件: 高速弾が薄い壁をすり抜けないテストを球以外でも追加。
14. **SAP を `auto` 選択へ組み込む**
    - 物体サイズのばらつき・静的比率・移動量から hash/tree/sap を選ぶ。実 GPU 環境でベンチ比較してから。
    - 完了条件: 各シーンで選択根拠と性能差が `docs/PERFORMANCE.md` に出る。
15. **ソフトボディ / 布 / 車両**
    - 位置ベース・ダイナミクスの布、車両用レイキャスト車輪など。段階的に。
    - 完了条件: デモと単体テスト（安定性・エネルギー保存の目安）。
16. **ワールド環境**
    - 植生の風、天候（雨/雪のパーティクル）、水面の反射/屈折と水中、体積フォグ、雲。
    - 完了条件: 各デモと ON/OFF 画像差、性能計測。
17. **音声エフェクト / 環境音**
    - Biquad フィルタ、ディレイ、リバーブ、ゾーン別環境音。
    - 完了条件: 偽 AudioContext の単体テスト＋実ブラウザでの聴取確認（実機）。

## P3: 開発者体験・エコシステム

18. **TypeScript 型定義**
    - `index.d.ts` を手書きまたは JSDoc から生成。公開 API 197 名を網羅。
    - 完了条件: `tsc --noEmit` のサンプルが通る。
19. **API リファレンス自動生成**
    - JSDoc から `docs/API.md` を生成し、実装との乖離を CI で検出。
20. **エディタ / Studio 連携**
    - Studio の実体が来たら、シーン編集・マテリアル編集・プロファイラ表示・アセットブラウザを接続。
21. **アセットパイプライン CLI**
    - 形式変換（OBJ/STL/PLY/glTF）、検証、圧縮、サムネイル生成。
22. **AI 統合（仕様が来た場合のみ）**
    - 現状 AI システムの実体・API 仕様が無いため、架空の API は作らない。仕様とバックエンドが提供されたら、シーンヘルパーやアセット生成の形で統合する。

## P4: 研究・将来

23. **WebGPU バックエンド（P2 で完了 / P2.1 で品質確認）**
    - `src/render/backends/webgpu.js` の `WebGPUBackend extends RendererBackend` として実装済み。`BackendManager` に登録され、既定優先は WebGL2 のまま（`backendPreference` で WebGPU 優先にできる）。
    - `capabilities` に adapter limits / features を写像。`environment.webgpuBackend` は使用中のみ true。
    - 実 GPU（Apple M2 / Metal）で E2E を確認済み。WebGPU が使えない環境では明示エラーまたは `allowFallback:true` で WebGL2 に落ちる。
24. **Native GPU バックエンド**
    - 実行環境（Web/Native）の境界を定義してから追加する。現時点では未実装の予約。
25. **バックエンド実行時切り替え（必要になった場合）**
    - シーンを止めた境界でだけ切り替える API。描画ループ中には切り替えない。
    - 完了条件: リソースの再生成と状態移行がテストされる。
26. **GI / ライトプローブ / 大域照明**
    - ライトプローブ、簡易 GI、スクリーンスペース GI の順。
27. **クロスプラットフォーム決定性**
    - 物理の浮動小数点差を許容しつつ、保存/再生で一致する方式（固定刻み＋状態ハッシュ）を検証。
28. **ECS / ストリーミングの性能チューニング**
    - 実 GPU・大規模シーンでのプロファイルに基づく最適化。

## やらない方がよいこと（現時点）
- 仕様の無い AI API を推測で実装すること。
- 実 GPU 未検証のまま PBR/WebGPU を「完成」とすること。
- フレーキーなテストの閾値を根拠なく下げること（スループット基準へ変更する）。
- ライセンス未設定のまま公開すること。

## P2 完了の追記
WebGPU Backend v1（基本描画・WGSL・能力検出・リソース・デバイスロスト・デモ・E2E）は完了。次は:
1. WebGPU の影・ポストプロセス・HDR
2. GPU スキニング／パーティクル／コンピュート基盤
3. 実 GPU（Metal/Windows/Linux）での WebGPU 検証とベンチマーク
4. WebGPU のチャンク LOD・カリング・ミップマップ・sRGB
5. Native GPU バックエンドの設計

## P3-A 完了の追記（Compute Core）
ComputePipeline（WGSL / entryPoint / workgroupSize / キャッシュ / BindGroup / Dispatch / 検証 / コンパイルエラー / Device Lost / 破棄）と
StorageBuffer（read-only / read-write / upload / readback / copy / resize / dispose / サイズ・GPU 上限検証）を WebGPU で実装。
WebGL2 は `E_BACKEND_UNSUPPORTED` を返し、CPU 実装で偽装しない。
モック 11 件 + 実 GPU（Apple M2 / Metal）9 件が PASS。確認用に `GPU_COMPUTE_ARCHITECTURE.md`,
`COMPUTE_API_REFERENCE.md`, `COMPUTE_CORE_TEST_REPORT.md` を追加。

次（P3-B 以降・今回は未着手）:
1. GPU Particle（storage buffer + compute + instanced draw）
2. GPU Culling（frustum / occlusion を compute で）
3. GPU Skinning（skin matrix を storage buffer で）
4. 間接 dispatch・複数パスの一括エンコード・Compute の GPU タイマー
5. Compute 結果を直接描画へ渡すゼロコピー経路

## P3-B 完了の追記（GPU Particle System）
WGSL Compute による粒子シミュレーション（発生・更新・寿命・リサイクル）、
Point/Sphere/Box/Cone emitter、インスタンシング billboard 描画、6 プリセット、
`engine.particles` 公開 API、GPU Particle Lab デモ、CPU 参照 vs GPU のベンチマーク、
モック 11 + 実 GPU 11 テストを実装。WebGL2 は `E_BACKEND_UNSUPPORTED`。
詳細: `GPU_PARTICLE_ARCHITECTURE.md`, `GPU_PARTICLE_API_REFERENCE.md`, `GPU_PARTICLE_GUIDE.md`,
`PARTICLE_PRESETS.md`, `GPU_PARTICLE_BENCHMARKS.md`。

次:
1. **GPU Culling（P3-C）**: frustum / occlusion を compute で行い、間接描画へ。
2. **GPU Skinning（P3-D）**: skin matrix を storage buffer に置き、頂点シェーダで適用。
3. Particle の間接 draw・透明ソート・衝突・外力場（カールノイズ / SDF）。
4. Compute → 描画のゼロコピー経路の汎用化。
5. GPU タイマーの常設化と CI での性能回帰検出。
6. 大粒子数（100 万以上）・他 GPU・他 OS での計測。

## P3-C 完了の追記（GPU Frustum Culling）
Frustum 平面抽出（Perspective/Orthographic）、BoundingSphere/AABB、WGSL Compute による可視判定、
visibility buffer と可視 index compaction、`InstancedMesh` の Indirect Draw 統合、
Disabled/CPU/GPU/Auto モード、GPU Culling Lab、CPU vs GPU ベンチ、単体 8 + 実 GPU 7 テストを実装。
WebGL2 は GPU を偽装せず CPU へフォールバック。
詳細: `GPU_CULLING_ARCHITECTURE.md`, `GPU_CULLING_API_REFERENCE.md`, `GPU_CULLING_GUIDE.md`,
`FRUSTUM_MATHEMATICS.md`, `RENDERER_INTEGRATION.md`, `GPU_CULLING_BENCHMARKS.md`。

次:
1. **P3-D GPU Skinning**: skin matrix を storage buffer に置き、頂点シェーダで適用。
2. Occlusion Culling + HZB: depth pyramid を CullingPipeline に追加。
3. LOD 選択・Meshlet / Cluster Culling。
4. 間接 dispatch と GPU 駆動パイプラインの一般化。
5. 大規模ワールド向けカメラ相対座標カリング。
6. 他 GPU / OS での検証と CI 性能回帰。

## P3-D 完了の追記（GPU Skinning）
既存 Skeleton / SkeletalAnimator / IK を維持したまま、頂点の Linear Blend Skinning を
WebGPU Compute へ移した。Joint Matrix は CPU で計算し変更分だけ upload、
GPU 出力の頂点バッファを Renderer が直接描画に使う（readback なし）。
CPU/GPU/Auto モード、WebGL2 の CPU フォールバック、glTF の JOINTS_0/WEIGHTS_0 と skin 階層、
デモ A/B、CPU vs GPU ベンチ、単体 7 + 実 GPU 9 テストを追加。
詳細: `GPU_SKINNING_ARCHITECTURE.md`, `GPU_SKINNING_API_REFERENCE.md`, `GPU_SKINNING_GUIDE.md`,
`SKINNING_MATHEMATICS.md`, `GLTF_SKINNING.md`, `ANIMATION_INTEGRATION.md`, `GPU_SKINNING_BENCHMARKS.md`。

次:
1. Occlusion Culling / HZB（P3-C の拡張点）。
2. Meshlet / Cluster Culling と GPU Driven Rendering。
3. Tangent 属性の追加と厳密な法線変換（逆転置）。
4. glTF animation channel → SkeletalAnimator clip 変換。
5. 複数キャラクター・大規模 Skinning の最適化とベンチ。
6. 他 GPU / OS での検証と CI 性能回帰。

## P3-E 完了の追記（GPU Compute Integration & Final QA）
P3-A〜D を統合し、同一 Scene で Particle + Culling + Skinning を共存させた。
正確な逆転置法線、ボーン AABB ベースの動的 Bounds、glTF animation clip、CPU カリングの最適化、
大規模ベンチ（100K 級）、統合デモ、統合テスト 5 件を追加。
詳細: `GPU_COMPUTE_ARCHITECTURE.md`, `GPU_RESOURCE_MANAGEMENT.md`, `GPU_BENCHMARKS.md`, `GPU_COMPATIBILITY.md`。

次:
1. Occlusion Culling / HZB。
2. Meshlet / Cluster Culling と GPU Driven Rendering。
3. Tangent 属性 + Normal Mapping + Tangent Skinning。
4. 8 influence 対応（互換モード付き）。
5. glTF Animation の完全対応。
6. TypeScript 型定義と CI（単体 + ブラウザ + 性能回帰）。
7. 他 GPU / OS / ブラウザ / モバイルでの検証。

## P4-A 完了の追記（Occlusion Culling / HZB）
WebGPU で深度から HZB mip チェーンを生成し、InstancedMesh の Frustum + Occlusion 判定、
可視インスタンス compaction、Indirect Draw まで統合。カメラ移動時の自動無効化、
マージン/バイアス/画面サイズ制限で保守的に判定。CPU HZB（`HierarchicalZBuffer`）と
ON/OFF デモ、CPU/GPU 比較ベンチ、単体 6 + 実 GPU 7 テストを追加。
WebGL2 は GPU Occlusion を偽装せず `off` を明示。
詳細: `OCCLUSION_CULLING_ARCHITECTURE.md`, `HZB_IMPLEMENTATION.md`, `OCCLUSION_CULLING_API.md`,
`OCCLUSION_CULLING_GUIDE.md`, `OCCLUSION_CULLING_BENCHMARKS.md`。

次:
1. Depth prepass による同フレーム HZB。
2. 通常 Mesh / Meshlet への Occlusion と GPU Driven Rendering。
3. HZB を汎用 CullingSystem へ統合。
4. WebGL2 の CPU Occlusion（深度テクスチャ + readback）。
5. Reversed-Z の GPU 対応。
6. 大規模ワールド（カメラ相対座標）と他 GPU / OS 検証。

## P4-B 完了の追記（Meshlet / Cluster Culling）
Geometry から Meshlet を生成し、Cluster 階層・境界・Normal Cone・複数 LOD を持つデータ構造を追加。
WebGPU では Cluster → Meshlet の 2 段 Compute で Frustum / AABB / Cone / HZB を判定し、
可視 Meshlet を compaction して Indirect Draw。Meshlet Render Pipeline は storage buffer から
頂点を取得し、既存 Fragment Shader を再利用する。WebGL2 は通常 Mesh へフォールバック。
デモ・ベンチ・単体 7 + 実 GPU 8 テストを追加。
詳細: `MESHLET_ARCHITECTURE.md`, `MESHLET_GENERATION.md`, `CLUSTER_CULLING.md`,
`NORMAL_CONE_CULLING.md`, `MESHLET_LOD.md`, `MESHLET_API_REFERENCE.md`,
`MESHLET_RENDERER_INTEGRATION.md`, `MESHLET_BENCHMARKS.md`。

次:
1. **P4-C GPU Driven Rendering**: 間接 dispatch、GPU 生成の描画リスト、複数 Meshlet Mesh の統合。
2. Meshlet 単位の GPU Skinning / Morph。
3. Cluster 単位 LOD / HLOD / Impostor。
4. Meshlet 圧縮（量子化）と GPU 生成。
5. Depth prepass による同フレーム HZB。
6. 大規模ワールド（カメラ相対座標）と他 GPU / OS 検証。

## P4-C 完了の追記（GPU Driven Rendering）
GPU Scene Data / Object・Instance Buffer / 共有 Meshlet Buffer / Visibility / Draw Command Buffer を実装し、
WebGPU で LOD 選択 → Cluster/Meshlet 判定 → Command 生成 → Indirect Draw までを GPU で実行。
Material group 分類、Command overflow 対策、CPU コマンド生成フォールバック、動的 Transform の差分更新、
HZB Occlusion 統合、GPU Driven Lab、100K Object ベンチ、単体 6 + 実 GPU 9 テストを追加。
WebGL2 は GPU Driven 描画を行わず通常描画を維持。
詳細: `GPU_DRIVEN_RENDERING_ARCHITECTURE.md`, `GPU_SCENE_DATA.md`, `GPU_DRAW_COMMANDS.md`,
`INDIRECT_DRAWING.md`, `GPU_VISIBILITY_PIPELINE.md`, `GPU_DRIVEN_RENDERING_API.md`,
`GPU_DRIVEN_BENCHMARKS.md`。

次:
1. P4-D 最終統合 QA（全機能の回帰・互換性・性能の最終確認）。
2. 間接 dispatch と永続的な GPU ワークスケジューリング。
3. Meshlet + GPU Skinning / Morph の同時適用。
4. 1M Object 規模のメモリ最適化と計測。
5. Multi-draw 相当の command 統合（より少ない Draw Call）。
6. 他 GPU / OS / ブラウザ検証。

## P4-D 完了の追記（Advanced Rendering Integration & Final QA）
P4-A〜P4-C を `engine.advanced` で統合し、能力・モード・機能トグル・統計を一元化。
Advanced Rendering Lab、Resize/HZB 参照順序の修正、300 フレーム連続動作、Device Lost、
WebGL2 フォールバックの最終 QA を追加。Studio はリポジトリに実体が無いため未検証と明記。
詳細: `ADVANCED_RENDERING_ARCHITECTURE.md`, `ADVANCED_RENDERING_PIPELINE.md`,
`ADVANCED_RENDERING_BENCHMARKS.md`, `GPU_RESOURCE_MANAGEMENT.md`, `GPU_COMPATIBILITY.md`。

## P5 設計提案（次段階・今回は未実装）
P5「GPU Physics & Simulation」を先取りせず、設計案のみ:

1. **GPU 剛体シミュレーション**: 既存 `RigidBodyWorld` のデータを storage buffer に置き、
   Compute で積分・衝突候補・拘束を解く。CPU との一致検証と決定性の方針が必要。
2. **GPU パーティクル物理 / 流体**: P3-B の粒子基盤を再利用し、SPH / PBD を Compute で。
3. **GPU クロス / ソフトボディ**: 位置ベースダイナミクス。固定ステップと制約反復。
4. **GPU 地形・破壊**: 既存 StreamingWorld との接続、差分更新。
5. **CPU / GPU の一致とフォールバック**: 物理は誤差が致命的なので、CPU 参照・許容誤差・
   Device Lost 時の停止を必須にする。
6. **必要な基盤**: 間接 dispatch、GPU ワークグラフ、永続バッファ、デバッグ可視化。

## P5-A 完了の追記（GPU Physics Architecture）
GPU state buffer（192 B/body）、Compute 積分、固定ステップ Scheduler、CPU ミラー、
CPU/GPU モード、InstancedMesh への GPU 直接出力、既存 PhysicsWorld との互換ブリッジ、
Physics Lab、単体 8 + 実 GPU 5 テストを追加。地面平面のみの最小 Collision で、
衝突・拘束・流体・Soft Body は P5-B 以降。
詳細: `GPU_PHYSICS_ARCHITECTURE.md`, `GPU_SIMULATION_PIPELINE.md`, `GPU_PHYSICS_DATA_LAYOUT.md`,
`GPU_PHYSICS_API.md`, `GPU_PHYSICS_TIME_STEP.md`, `GPU_PHYSICS_RESOURCE_MANAGEMENT.md`,
`GPU_PHYSICS_COMPATIBILITY.md`。

次:
1. P5-B: broadphase / narrowphase / contact solver の GPU 実装。
2. GPU 拘束ソルバ（hinge 等）。
3. GPU 流体（SPH / PBD）と Soft Body / Cloth。
4. 間接 dispatch と GPU ワークグラフ。
5. CPU/GPU の決定性・許容誤差の体系化。
6. 他 GPU / OS での検証と性能計測。

## P5-B 完了の追記（GPU Rigid Body）
Sphere / AABB Box / Plane の CPU Collision、Impulse 応答（反発・摩擦・位置補正）、
Distance / Fixed / Hinge の CPU Constraint、`GPURigidBody` ハンドル、`stepAsync`、Lab、
単体 6 + 実 GPU 5 テスト、ベンチ（100〜50,000 body）を追加。
GPU は積分のみで、Collision/Constraint は CPU。実測では Hybrid は CPU より遅く、
GPU 積分自体は 50K で 0.25 ms。

次:
1. **P5-C**: GPU broadphase / narrowphase / contact solver（readback を不要にする）。
2. 角運動を含む接触 Impulse、Warm starting、Sleeping。
3. OBB / Capsule / メッシュ衝突。
4. GPU 拘束ソルバとモーター。
5. 1,000,000 body の計測とメモリ最適化。
6. 他 GPU / OS 検証。

## P5-C 完了の追記（GPU Collision Detection）
SAP / Spatial Hash / BVH / AUTO の CPU Broad Phase、Sphere / AABB / Plane の Narrow Phase、
Contact 生成、Layer / Mask / Trigger、Begin / Stay / End イベント、WebGPU の Spatial Hash Broad Phase を追加。
GPU は Broad Phase のみで、Narrow Phase / Solver は CPU。overflow 時は CPU へフォールバックする。

次:
1. **P5-D**: GPU Narrow Phase / Contact 生成 / Solver、Soft Body Simulation。
2. GPU ソートと可変長バケットで Broad Phase の overflow を減らす。
3. OBB / Capsule / メッシュ Collider と複数接触点 Manifold。
4. Warm starting・角 Impulse・Sleeping。
5. 100 万 body の計測。
6. 他 GPU / OS 検証。

## P5-D 完了の追記（GPU Soft Body）
CPU XPBD による Soft Body を追加。7 クラス、構造/曲げ拘束、固定ステップ、substeps、反復、
stiffness/compliance、Plane/Sphere/Box Collider、法線再計算、Geometry 反映、Lab、単体 5 テスト、
CPU ベンチを実装。**GPU ソルバは未実装**で effectiveMode は常に cpu。

次:
1. WebGPU Compute による XPBD（predict / solve / collision / normal）。
2. 自己衝突と体積保存。
3. Rigid Body との双方向連成。
4. GPU バッファへの直接的な頂点出力。
5. 10 万ノード規模の計測。
6. 他 GPU / OS 検証。

## P5-F 完了の追記（Fluid Foundation）
SPH の CPU ソルバ、密度・圧力・粘性・表面張力基盤、nested Map の Uniform Grid 近傍探索、
境界（plane/box/sphere）、Emitter、Material、InstancedMesh 同期、Fluid Lab、単体 5 テスト、
CPU ベンチを追加。**GPU ソルバは未実装**で effectiveMode は常に cpu。

次:
1. WebGPU Compute による SPH（density / pressure / force / integrate / boundary）。
2. 水面再構築（Screen Space Fluid / Marching Cubes）と屈折。
3. Rigid / Soft Body との双方向連成。
4. 自己衝突と表面張力の高度化。
5. 100,000 粒子以上の計測と最適化。
6. P5-E の実体との再統合、他 GPU / OS 検証。

## P5-H 追記（GPU Narrow Phase / Contact Solver）
GPU Narrow Phase（Sphere/Sphere, Sphere/AABB, AABB/AABB, Plane）と Contact Generation・
Compaction・Overflow Detection を WebGPU Compute で実装し、CPU 参照と一致することを実 GPU で確認。
Contact Solver は CPU のまま。

次:
1. GPU Contact Solver（固定小数点 atomic 等による並列 Impulse）。
2. GPU Contact を World Solver へ接続。
3. OBB / Capsule / Mesh と Manifold。
4. GPU Narrow Phase のベンチマーク。
5. 他 GPU / OS 検証。
