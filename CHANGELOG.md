> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# 変更履歴

## 3.0.0 — ECS ワールド変換 APIとシーン先読み（ソース版）
- 追加（P5-G Physics Integration / Final QA）: `engine.physicsSimulation`（`PhysicsSimulation`）と `PhysicsBackendManager` / `PhysicsScheduler` / `PhysicsPipeline` / `PhysicsResourceManager` / `PhysicsDebugRenderer` / `PHYSICS_SYSTEMS` / `PHYSICS_PIPELINE_STAGES` / `SIMULATION_MODES`。Rigid / Soft Body / Particle / Fluid を 1 つの固定ステップパイプラインで駆動し、12 段階の計測・能力表示・リソース集計・デバッグ情報を提供。Unified Physics Lab、単体 5 + 実 GPU 3 テスト。P5-E はこの環境に実体が無いため未統合。
- 追加（P5-F Fluid Foundation）: `engine.fluids`（`FluidSimulationManager`）と `FluidWorld` / `FluidSolver` / `FluidParticle` / `FluidMaterial` / `FluidField` / `FluidGrid` / `FluidBoundary` / `FluidEmitter` / `FluidCollider` / `FluidRendererBridge` / `FluidBuffer`。CPU SPH（密度・圧力・圧力力・粘性・表面張力基盤・重力・境界・積分・固定ステップ・substeps）、Uniform Grid 近傍探索、Fluid Lab、単体 5 テスト、CPU ベンチ。**GPU ソルバは未実装**で effectiveMode は常に cpu。
- 追加（P5-D Soft Body）: `engine.softBodies`（`SoftBodyManager`）と `SoftBody` / `SoftBodyWorld` / `SoftBodyNode` / `SoftBodyConstraint` / `SoftBodyMaterial` / `SoftBodySolver` / `SoftBodyBuffer`。CPU XPBD（構造・曲げ Distance 拘束、固定ステップ、substeps、反復、stiffness/compliance、Plane/Sphere/Box Collider、法線再計算、Geometry 反映）。Soft Body Lab、単体 5 テスト、CPU ベンチ。**GPU ソルバは未実装**で effectiveMode は常に cpu。
- 追加（P5-C GPU Collision Detection）: `broadphasePairs`（SAP / Spatial Hash / BVH / AUTO）、`GPUComputeBroadphase`（WebGPU Spatial Hash）、`pairKey` / `canCollide` / `BROADPHASE_MODES`。Narrow Phase（Sphere / AABB / Plane）、Contact 生成、Layer / Mask / Trigger、Begin / Stay / End イベント、GPU Collision Detection Lab、ベンチ、単体 3 + 実 GPU 3 テスト。GPU は Broad Phase のみで、Narrow Phase / Solver は CPU。
- 追加（P5-B GPU Rigid Body）: `GPURigidBody` ハンドル、Sphere / AABB Box / Plane、CPU Broadphase（SAP）/ Narrowphase / Impulse 応答（反発・摩擦・位置補正）、CPU Constraint（Distance / Fixed / Hinge 近似）、`stepAsync()` による GPU 積分 + CPU Collision/Constraint の Hybrid、Lab、単体 6 + 実 GPU 5 テスト、100〜50,000 body ベンチ。GPU は積分のみで、衝突を GPU で解いたとは報告しない。WebGL2 は CPU Solver。
- 追加（P5-A GPU Physics Architecture）: `engine.gpuPhysics`（`GPUPhysicsManager`）と `GPUPhysicsWorld` / `GPUStateBuffer` / `GPUPhysicsBuffer` / `GPUPhysicsScheduler` / `GPUPhysicsPipeline` / `GPUPhysicsResourceManager`。WebGPU Compute による剛体状態の積分（force/velocity/position/rotation、地面平面、AABB）、固定ステップ・accumulator・substeps、CPU ミラーとのハイブリッド実行、既存 PhysicsWorld との import/export、InstancedMesh matrix への GPU 直接出力（描画 readback なし）。Physics Lab、単体 8 + 実 GPU 5 テスト。WebGL2 は CPU ミラーで effectiveMode を明示。
- 追加（P4-D Advanced Rendering Integration & Final QA）: `engine.advanced`（`AdvancedRenderingManager`）と `ADVANCED_RENDERING_MODES` / `ADVANCED_RENDERING_FEATURES` / `ADVANCED_RENDERING_PIPELINE`。P4-A〜C と P3 系の設定・能力・統計を一元化。Advanced Rendering Lab、12 段階パイプライン文書、統合 QA（Resize/HZB 参照順序の修正、300 フレーム連続動作、Device Lost、WebGL2 フォールバック）。Studio はリポジトリに実体が無いため未検証と明記。
- 追加（P4-C GPU Driven Rendering）: `engine.gpuDriven`（`GPUDrivenManager`）と `GPUSceneData` / `GPUObjectBuffer` / `GPUInstanceBuffer` / `GPUMeshletBuffer` / `GPUVisibilityBuffer` / `GPUDrawCommandBuffer` / `GPUDrivenPipeline`。WebGPU で Object ごとの LOD 選択、Cluster/Meshlet の Frustum/AABB/Cone/HZB 判定、Material group ごとの Draw Command 生成、Indirect Draw までを GPU で実行。Command overflow 対策、CPU コマンド生成フォールバック、動的 Transform の差分更新。GPU Driven Lab・ベンチ・単体 6 + 実 GPU 9 テスト。WebGL2 は通常描画を維持。
- 追加（P4-B Meshlet / Cluster Culling）: `MeshletBuilder` / `Meshlet` / `MeshletCluster` / `MeshletHierarchy` / `MeshletLODSelector` / `MeshletVisibilityBuffer` / `MeshletCullingPipeline` / `MeshletManager`（`engine.meshlets`）。Geometry から Meshlet を生成し、Cluster 階層・境界球/AABB・Normal Cone・複数 LOD を管理。WebGPU では Cluster → Meshlet の 2 段 Compute で Frustum / AABB / Cone / HZB を判定し、可視 Meshlet を compaction して Indirect Draw。Meshlet Render Pipeline は storage buffer から頂点を取得し既存 Fragment Shader を再利用。WebGL2 は通常 Mesh 描画へフォールバック。Meshlet Lab・ベンチ・単体 7 + 実 GPU 8 テスト。
- 追加（P4-A Occlusion Culling / HZB）: `engine.culling.setOcclusionMode()` / `setFrustumCulling()` と `HierarchicalZBuffer` / `OCCLUSION_MODES`。WebGPU で深度から HZB mip チェーンを生成し、InstancedMesh の Compute 判定で Occlusion を適用、可視インスタンスの compaction と Indirect Draw へ統合。カメラ変化時の自動無効化・マージン・バイアス・画面サイズ制限で保守的に判定。CPU HZB とベンチ、Occlusion Culling Lab、単体 6 + 実 GPU 7 テスト。WebGL2 は `off` を明示。
- 追加（P3-E GPU Compute Integration）: Particle + Culling + Skinning を同一 Scene で統合（統合デモ・統合テスト 5 件）。Skinning の法線を逆転置へ改善、動的 Bounds（ボーン AABB 変換）を追加、glTF animation channel を clip 化、CPU カリングを最適化（100K で約 3.7 倍）。大規模ベンチ（Particle/Culling 100K、Skinning 120K + 4 キャラ）、Device Lost 中の readback 中断、`GPU_RESOURCE_MANAGEMENT.md` / `GPU_BENCHMARKS.md` / `GPU_COMPATIBILITY.md` / `COMPATIBILITY_REPORT.md` を追加。
- 追加（P3-D GPU Skinning）: `engine.skinning`（`SkinningManager`）と `GPUSkinningSystem`。既存 Skeleton の Joint Matrix を `computeJointMatrices()` で共通化し、頂点の Linear Blend Skinning（position/normal）を WebGPU Compute で実行。GPU 出力バッファを Renderer が直接頂点入力に使う（readback なし）。`JointMatrixBuffer` は変更行列範囲のみ upload。CPU/GPU/Auto モード、WebGL2 は CPU へ明示フォールバック。glTF の JOINTS_0/WEIGHTS_0 と skin 階層を取り込み。デモ A/B・ベンチ・単体 7 + 実 GPU 9 テスト。
- 追加（P3-C GPU Frustum Culling）: `engine.culling`（`CullingManager`）と `GPUCullingSystem`。`FrustumPlane` / `BoundingSphere` / `BoundingBox`、`CullingBuffer` / `CullingPipeline` / `VisibilityResult`。WGSL Compute で Sphere/AABB を可視判定し、`InstancedMesh` では可視インスタンスを compaction して `drawIndirect` / `drawIndexedIndirect` の instanceCount を GPU が書く。モードは disabled/cpu/gpu/auto。WebGL2 は GPU を偽装せず CPU へフォールバック。デモ・ベンチ・単体 8 + 実 GPU 7 テスト。
- 追加（P3-B GPU Particle）: `engine.particles.create()` と `GPUParticleSystem`。WGSL Compute による粒子の発生・更新・寿命・リサイクルを GPU storage buffer 上で実行し、同じバッファをインスタンシング billboard として既存 WebGPU RenderPass で描画（描画時の CPU readback なし）。Point/Sphere/Box/Cone emitter、6 プリセット（fire/smoke/sparks/magic/dust/rain）、デモ、ベンチマーク、モック 11 + 実 GPU 11 テスト。WebGL2 は `E_BACKEND_UNSUPPORTED`。
- 追加（P3-A Compute Core）: `ComputePipeline` / `ComputeBindGroup` / `StorageBuffer` と WebGPU の Compute API（`createComputePipeline`, `createStorageBuffer`, `dispatchCompute`, `readStorageBuffer`, `copyStorageBuffer`, `resizeStorageBuffer`）。WebGL2 は `E_BACKEND_UNSUPPORTED`（CPU で偽装しない）。`Engine.isComputeSupported`。
- 追加（P1 Renderer Architecture）: 共通描画インターフェース `RendererBackend` / `assertRendererBackend` / `RENDERER_INTERFACE`。`BackendManager` によるバックエンド選択（auto/webgl2/webgpu/native）と状態管理。WebGL2 は `WebGL2Backend` として統合し、既存 `WebGL2Renderer` の描画をそのまま継承。能力検出 `detectWebGL2Capabilities` / `detectEnvironmentCapabilities`（core/enhanced/optional の 3 段階）。リソース抽象 `BufferResource` / `TextureResource` / `ShaderResource` / `RenderTargetResource` と `ResourceRegistry`。WebGPU / Native は未実装として明示エラー（WebGL2 への偽装なし、明示許可時のみフォールバック）。
- 追加（P1）: `Engine` に `backend` / `allowBackendFallback` オプション、`backendManager` / `backendName` / `capabilities` を追加。既存の `engine.renderer` API は維持。
- 追加（P1）: ドキュメント `RENDERER_ARCHITECTURE.md` / `BACKEND_GUIDE.md` / `CAPABILITY_SYSTEM.md`。
- 追加（3.0 拡張）: Core Foundation。`ModuleManager`（依存解決・初期化順・start/stop/dispose・エラー集約）、プラグイン機構（`use`）、`Config`（スキーマ検証・変更通知・freeze）、`Logger`（レベル/スコープ/履歴/sink）、`API_VERSION` と `isApiCompatible()`。`Engine` に `modules` / `config` / `log` / `initialize()` / `use()` / `getModule()` / `setScene()` / `setCamera()` / `disposeAsync()` を追加。
- 追加（3.0 拡張）: アセット形式。STL（ASCII/バイナリ・読み書き）、PLY（ASCII/バイナリ LE/BE）、glTF 2.0/GLB（メッシュ部分集合・ノード変換・マテリアル参照）、Radiance HDR（RGBE/フラット/RLE）。`ResourceManager.loadSTL/loadPLY/loadGLTF/loadHDR` と解放 API。
- 追加（3.0 拡張）: `Geometry.torus/cone/capsule/circle/ring` と `applyMatrix()` / `weldVertices()` / `toNonIndexed()` / `flipWinding()`。`fromParams` が新プリミティブに対応。
- 追加（3.0 拡張）: IK。`CCDSolver`（任意チェーン・maxAngle・weight・limits）、`TwoBoneIK`（poleTarget）、`Skeleton.solveIK()`。`quat.conjugate/invert/toEuler` を追加。
- 追加（3.0 拡張）: `SAPBroadphase`。`CollisionWorld` / `RigidBodyWorld` で `broadphase: 'sap'` を指定可能。
- 追加（3.0 拡張）: `SoftwareOcclusionCuller` と `Engine.enableOcclusionCulling()` / `disableOcclusionCulling()`。既存の `renderer.visibilityFilter` フックへ合成。
- 修正: `SkySystem` の `smoothstep` 未定義参照。Sleeping 中の接触 Stay イベントが数ステップで途切れる問題（永続ペア管理）。
- 確認: P1 最終実行で単体テスト 426/426 成功、ブラウザテストは `run.mjs` 58 件中 57 成功・1 失敗（既知の間欠的 GL エラー。当該テストは単独で 10/10 成功）と `run15.mjs` 13 件全成功（Chromium + SwiftShader）。以前の実行では既存のタイミング依存ストリーミングテスト 2 件が環境負荷で落ちることがあった（ベースラインでも再現）。
- 互換性: 既存 API・既定挙動は維持。`VERSION` は 3.0.0 のまま（API_VERSION は '3.0'）。

- 追加: `World.getWorldMatrix(entity, transformComponent, out)` で ECS 親階層の TRS 変換を合成。親に Transform がない場合は単位変換として扱い、既存のローカル Transform データと親子APIは変更しない。
- 互換性: 既存APIは維持。生成済みの `dist/` とルートバンドルは更新していないため、バンドル版は1.5.0、ソース版は3.0.0。
- 制限: ECS行列は問い合わせ時に計算する。Node連携は任意で、Node付き非剛体親子だけを同期する。物理座標をローカル化する用途には使わない。
- 確認: テストコードを追加したが、テスト・ビルド・実行・ブラウザ確認は行っていない。
- 追加: `SceneManager.preload()` / `unpreload()` / `clearPreloads()` と制限付き `ScenePreloadContext`。`onPreload` でデータ/アセットを準備し、同じJSON paramsの `load()` へ結果とアセット参照を引き継ぐ。シーンオブジェクト生成や同時実行は対象外。
- 追加: `GameObjects.enableNodeHierarchySync()` による任意のECS→Node親子同期。Nodeを持つ非剛体の直接の親子を late-update で接続し、解除時はブリッジが作った接続のみシーン直下へ戻す。
- 追加: 剛体物理と `CollisionWorld` の `onTriggerStay` / `onCollisionStay` および Game イベント配送。Stayは固定ステップ後に配信し、CollisionWorldでは `userData` をGameObjectハンドルに対応させる。
- 改善: Sleeping中の通常剛体も直近の有効接触ペアを使って `onContactStay` を継続配送する。形状の再判定が必要な場合は `wakeUp(handle)` を呼ぶ。
- 修正: `CollisionWorld` のイベントにペアごとの `triggerA` / `triggerB` を含め、Collider削除時のExitでもTrigger側を特定可能にする。

## 2.0.0 — 汎用エンジン拡張（ソース版）
- 追加: 実験的な `HingeConstraint`（ローカルアンカー/軸、角度制限、トルク制限モーター）。メインモジュールからも公開。
- 追加: `PostProcessPipeline` と WebGL2 の画面合成パス。Posterization / ordered dithering / outline / pixelation の切替、調整可能な解像度スケールを提供。
- 追加: `StreamingWorld.editTerrain()` の raise/lower/flatten ブラシ、編集中の表示・高さ場コライダー更新、編集ジャーナルの保存/復元。
- 追加: `NavigationGrid` のA*経路探索、capsuleベース `CharacterController`、`FixedConstraint` / `SpringConstraint`、階層Bone/Skeleton/SkeletalAnimator API。
- 追加: `WaterSystem`、`SkySystem`、Fog shader、`DayNightCycle`、`createDecal()` / `createText3D()`、Game save containerと環境/地形ジャーナル保存。
- 改善: `SkySystem` がカメラ追従する頂点カラーのグラデーションドームを描画し、通常メッシュ用Fogから除外。Day/Nightサイクルの太陽位相を補正。
- 改善: Save/Load が時計状態、名前付きGameObjectの有効状態・タグ・Transform、既存剛体の速度/睡眠状態まで記録・復元。既存剛体の照合と再生成制限は文書化。
- 修正: CharacterControllerの接地レイが自身の剛体を無視。NavigationGridが不正なセル座標とA*ヒューリスティックを壊す低コスト値を拒否。
- 追加: 実験的な `SliderConstraint`（軸移動・移動範囲・力制限速度モーター）と `ConeConstraint`（アンカーと円錐角度制限）を公開APIへ追加。
- 追加: 実験的な `GenericConstraint` で、アンカー座標系の線形上下限と相対Euler角の上下限を3軸ずつ設定可能。
- 改善: `FogSystem.heightFalloff` / `baseHeight` がシェーダへ反映され、地面付近で濃くなる高さフォグを設定可能。SkySystemの `stars` オプションで夜間の星を描画。
- 改善: WaterSystemの分割面を2方向の波で変形し、`heightAt()` / `setHeight()` / `serialize()` / `restore()` を追加。NavigationGridへ円形障害物、経路平滑化、検証付き保存/復元を追加。
- 改善: CharacterControllerへジャンプバッファとcoyote timeを追加。`createDecal()`が任意の静的Meshから投影パッチを切り出し、`createText3D()`は複数行表示と`setText()`更新に対応。
- 改善: `CharacterController({stepHeight})`に低い障害物のレイ判定補助を追加。上方の空き、着地点の傾斜と段差高を調べてから移動します（複雑な段差は対象外）。
- 追加: `Skeleton.bindMesh(mesh,{indices,weights})` に4ウェイトCPUスキニングを追加。`SkeletalAnimator.update(dt)`でCPU頂点/法線を更新し、bindingを解除可能。
- 改善: `SkeletalAnimator.play(name,{fade})` にボーンポーズのクリップ間フェードを追加。
- 追加: `SkeletalAnimator` の `clip.events` と `onEvent` コールバックでタイムラインイベントを通知。
- 修正: Day/Night のライト方向を正規化し、昼夜の即時設定が更新間隔設定時も直ちに反映されるよう変更。
- 改善: Save/Load が0のゲーム速度を維持し、既存エンティティのレイヤーとタグ集合を正確に復元。
- 追加: `validateGameSave()` / `parseGameSave()` / `stringifyGameSave()` を公開し、復元前の構造・数値検証と外部ストレージ用JSON変換を追加。固定シミュレーション時計の復元先も修正。
- 追加: `GameSaveStore` が名前空間付きセーブスロットの保存・読込・列挙・削除を提供。Storage互換オブジェクトを注入する方式で、保存先の選択は呼び出し側に委ねる。
- 改善: `SkySystem.serialize()` / `restore()` で色、時刻、星の構成も保存/復元可能に。
- 追加: `examples/hinge-tree-demo.html`、`examples/postprocess-demo.html`、`examples/terrain-edit-demo.html`、`examples/environment-demo.html`。

## 1.5.0 — Open World Performance & Stability
1.4.0 の上に追加した層です（書き直しなし。1.4.0 の公開 API とテストは維持）。**変更の理由**を併記します。
- 追加: **Terrain Generation Worker System**（`TerrainWorkerPool` / `runTerrainJob` / `StreamingWorld({workers})`）。理由: 高速移動時にメインスレッドで地形を作ると P95 が数 ms 悪化するため。Transferable ArrayBuffer、優先度・キャンセル、クラッシュ復旧・タイムアウト・自動フォールバック、同期生成とビット単位で同一（シード再現性）。生成 / メッシュ構築 / GPU 登録を分離。→ [docs/WORKER_TERRAIN.md](docs/WORKER_TERRAIN.md)
- 追加: **Floating Origin**（`FloatingOrigin`、`RigidBodyWorld.shiftOrigin`、`Game({origin})`）。理由: 数千 km 先では Float32 の刻みが 0.1〜0.5 m になり描画・物理が揺れるため。チャンク・ECS・剛体・ノード・カメラを同期、絶対座標は Float64 のまま。→ [docs/FLOATING_ORIGIN.md](docs/FLOATING_ORIGIN.md)
- 追加: **LOD 改善**: 頂点ジオモーフィング、隣接 LOD 差 ≤ 1、速度連動 LOD、最短保持フレーム、`LODGroup` のディザ・クロスフェード。LOD は描画のみに影響しコリジョンは常に最高精細。理由: 切替時のポップと境界の継ぎ目・ちらつきの抑制。
- 追加: **ストリーミング安定化**: 進行方向の先読み、速度適応、生成失敗の指数バックオフ、解放と再要求の競合対策、GPU 事前アップロード、`flush()` / `whenIdle()`。理由: 高速移動での読み込み遅れと引っかかりの低減。**同期モードでは先読みでメインスレッド時間が増える**（[docs/PERFORMANCE.md](docs/PERFORMANCE.md)。`lookAhead: 0` で 1.4.0 相当）。
- 追加: **Cascaded Shadow Maps**（`light.shadow.cascades` 2〜4、`distance`、`cascadeSplits`。配列深度テクスチャ。非対応時は単一マップへ自動フォールバック）。
- 追加: `StreamingWorld({castShadow})`（既定 false。地形・木・岩が影を落とす。CSM を地形で使うため）。
- 追加: メモリ/負荷: `ArrayPool` / `ObjectPool` / `MainThreadMonitor`、Worker・原点・先読みを含む `getStats()` / `getWorkerStats()`。
- 追加: デモ（Worker 地形 / Floating Origin / LOD 比較 / 大規模探索）、`bench/v15-streaming-bench.mjs`、`bench/worker-compare.html`、`tests/browser/run15.mjs`、単体テスト 41 件・実ブラウザテスト 13 件、ドキュメント（WORKER_TERRAIN / FLOATING_ORIGIN / API_1.5 / TEST_REPORT_1.5 / MIGRATION の 1.5 節 / LIMITATIONS の 1.5 節）。
- 修正（テスト中に発見）: CSM→単一影への切替時の GL 例外、影なしフレームでの古い CSM 状態、Worker 無効化がタスクなしのとき通知されない、`Engine.getStats()` に `shadowCascades` が無い。詳細は [docs/TEST_REPORT_1.5.md](docs/TEST_REPORT_1.5.md)。
- 変更: `VERSION` を `1.5.0` に（これに伴い 1.4.0 のテスト 1 行の期待値を更新）。
- 未検証: 実 GPU・Firefox・Safari・スマートフォン実機・数時間の連続稼働。Worker のブラウザでの性能優位は未実証（Node では実測）。→ [docs/LIMITATIONS.md](docs/LIMITATIONS.md)

## 1.4.0 — Open World Streaming
- 追加: `StreamingWorld`（`src/world/`）。`game.createStreamingWorld(opts)`（別名 `game.world.createStreamingWorld`）、`setCenter` / `update` / `getChunkAt` ほか
  - チャンクグリッド、半径による自動読み込み/解放（ヒステリシス）、上限数、優先度（足元・進行方向）、時間予算付きの非同期（協調的）読み込み、同時数制限、途中キャンセル、LRU キャッシュ
  - 地形生成は独立モジュール（`TerrainGenerator`。シード再現性、高さ・法線・色・マテリアル ID、木と岩の散布）。チャンク境界は高さ・法線・色とも完全一致、LOD 差はスカートで隠蔽
  - LOD 4 段（ヒステリシス・最短保持・先作り差し替え）、個別メッシュ用 `LODManager`、木は 3 段の InstancedMesh
  - フラスタムカリング（描画のみ。ロジックは止めない）、実験的な地形オクルージョン（既定 OFF）
  - メモリ予算の 4 段階解放、物理のチャンク単位登録/解除、Entity の active/frozen/dormant（削除しない・状態保持・復元）、距離別の更新頻度
  - 計測 `getStats()`（生成/読み込み/解放時間、アクティブ数、LOD 別数、描画数、FPS/P95、メモリ。測れない値は `null`）
- 追加: 高さ場コライダ `shape:'heightfield'`（静的専用。球・カプセル・箱・レイ。描画メッシュと同一の三角形分割）
- 追加: `examples/open-world-demo.html`（三人称視点・開発者デバッグパネル別枠・5 km テレポート・20 秒ベンチ）、`bench/streaming-bench.mjs`、`docs/STREAMING_API.md`
- 既存コードの変更: `src/game/game.js`（`createStreamingWorld` と統計・破棄）、`src/rigid/world.js` / `manifold.js` / `collision/shapes.js` / `narrowphase.js`（高さ場の追加。既存形状の挙動は変更なし）、`src/index.js`（エクスポート）、VERSION を '1.4.0' へ
- **不具合修正**: `InstancedMesh` のコンストラクタで `_gpu` を LOD 初期化より後に作っていたため、LOD 付き InstancedMesh の生成で例外になる問題を修正（`src/node.js`）
- 既存テストの変更は**バージョン文字列の期待値 1 か所のみ**（1.3.0 → 1.4.0）
- テスト: 単体 266 → 314（48 件追加）、実ブラウザ 44 → 49（デモのページ起動を含む）
- 未実装・未検証は docs/LIMITATIONS.md の「1.4 追加分」

## 1.3.0 — Game Runtime Core
- 追加: `Game`（`src/game/`）。ゲームループ（Update/FixedUpdate/LateUpdate/Render、固定刻み、FPS 上限、一時停止/再開、ゲーム速度、タブ非表示、暴走防止、描画 FPS と物理の分離）
- 追加: ECS（ハンドル世代、SoA 型付き配列、増分クエリ、システム、有効/無効、親子、タグ/レイヤー、プレハブ、オブジェクトプール、構造変更の保留）
- 追加: `GameInput`（アクション/軸/アクションマップ、pressed/down/released、FixedUpdate 用ラッチ、視点、ポインター/タッチ/ゲームパッド、ポインターロック、FPS/TPS プリセット）
- 追加: `SceneManager`（非同期読み込み、切替、取消、解放保証、状態引き継ぎ `GameState`）
- 追加: `GameObjects`（character/npc/item/trigger/effect/prop、剛体連携、接触イベントの遅延配信、レイキャスト、範囲検索、インタラクション）
- 追加: サンプル 4 本、`bench/game-bench.mjs`、`docs/GAME_RUNTIME.md`、`docs/GAME_API.md`
- 既存コードの変更: `Engine#stepFrame(dt)` と `RigidBodyWorld#prepareKinematicNodes()` の追加、VERSION を '1.3.0' へ。既存テストの変更は**バージョン文字列の期待値 1 か所のみ**（それ以外の既存 194 件は無変更で通過）
- テスト: 単体 194 → 266（72 件追加）、実ブラウザ 34 → 44
- 既知の制限は docs/LIMITATIONS.md の「1.3 追加分」

## 1.2.0
- 追加: `RigidBodyWorld`（3D 剛体）。static/dynamic/kinematic/sensor/軽量(lockRotation)、クォータニオン・角速度・トルク・慣性（球/箱/カプセル）、多点接触マニフォールド（特徴ID・累積インパルス・ウォームスタート）、逐次インパルス+スプリットインパルス、静/動摩擦、反発しきい値、島単位スリープ、芯球 CCD（部分実装）、固定刻み（時間予算・破棄時間）、Node 同期+Slerp 補間、デバッグ描画（既定 OFF）、統計
- 追加: 拘束の基盤（`addConstraint`）と実験的な `DistanceConstraint` / `BallSocketConstraint`（**Hinge/Fixed は未実装**）
- 追加: `engine.enableRigidBodyPhysics(options)` / `disableRigidBodyPhysics()`、`DebugDraw.rigidBodyWorld`
- 追加: `docs/RIGID_BODY.md`、`bench/rigid-bench.mjs`、`bench/rigid-broadphase-threshold.mjs`
- テスト: 単体 134 → 194（剛体 60 件追加）。既存 134 件は変更なしで全通過
- 既存の `PhysicsWorld` / `CollisionWorld` は無変更。破壊的変更なし
- 既知: 転がり/ねじり摩擦は未実装（接触時角減衰 `contactAngularDamping` で近似）、カプセル×箱は近似、10k 動的体は 60fps に収まらない（docs/RIGID_BODY.md）

## 1.1.0
- 追加: `CollisionWorld`（球/AABB/OBB/カプセル/平面/レイ、空間ハッシュ・動的ツリー・総当たり、開始/継続/終了/トリガー、レイヤー、球の CCD、空間クエリ）
- 追加: 世代付きハンドル `HandleAllocator` / `HandlePool`、`FixedTimestep` / `Interpolator`
- 追加: `Profiler`（平均/中央値/P95/P99/最大、CSV、GPU 非対応の明示）、`DebugDraw`（別オーバーレイ・既定 OFF）
- 追加: アニメーション（キーフレーム・イージング・クリップ・状態・イベント）、`ParticleSystem`（プール・発光）
- 追加: `InputManager`（キーボード/マウス/タッチ/ゲームパッド/アクション）、`AudioSystem`、`ResourceManager`（重複排除・OBJ・マテリアル共有）、`mergeGeometries`
- 改善: InstancedMesh の GPU 転送を変更範囲のみに（1% 更新で転送量 1/100）
- 追加: `Material.blending:'additive'`、`renderer.visibilityFilter`、統計 `uploadBytes/vertices/textureBytes/visibilityCulled`
- 追加: `PhysicsWorld` の `interpolate` / `pause()` / `resume()` / `stateHash()`（既定は従来どおり）
- 追加: Engine の opt-in API（`enableCollision` `enableProfiler` `enableInput` `enableAudio` `enableDebugDraw` `resources` `addAnimator` `addSystem`）
- テスト: 単体 66 → 134、ブラウザ 28 → 34
- 破壊的変更なし

## 1.0.0
初版（試作版 2.0 からの汎用化）。


## 光の土台（段階1）
- 追加: sun.js、太陽円盤、SpotLight、点/スポット影、影の柔らかさ・濃さ、AO。詳細は docs/LIGHT_FOUNDATION.md
- 修正: カスケード影の欠け、星が手前の物を透ける、トーンマッピング/ブルームが LDR で処理される
