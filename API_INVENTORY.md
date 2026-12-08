# MASSIVE ENGINE 3.0 — API インベントリ

最終更新: 引き継ぎ時点（VERSION 3.0.0 / API_VERSION 3.0）
このファイルは `src/index.js` と各モジュールの実装から機械的に抽出した一覧です。

## 1. エントリポイント

| 種類 | パス | 内容 |
|---|---|---|
| ES モジュール | `src/index.js` / `dist/massive-engine.esm.js` | named exports 218 名 + `default`（MassiveEngine 名前空間） |
| IIFE | `dist/massive-engine.js` | グローバル `MassiveEngine` |
| ルートコピー | `massive-engine.js` / `massive-engine.mjs` | 既存サイトの `<script src>` 互換 |
| サブパス | `src/<module>.js` | 内部モジュール。直接 import 可能だが互換保証はない（下記） |

`named exports` と `default` 名前空間のキーは **218 対 218 で一致**しています（`tests/unit/api-surface.test.js` が検証）。以前は 9 名（`Camera`, `Light`, `Frustum`, `AdaptiveQuality`, `RingStat`, `SCENE_FORMAT`, `SCENE_VERSION`, `SHAPE_BOX`, `SHAPE_SPHERE`）が named のみで既定名前空間に無かったため、追加して一致させました。P1 で描画アーキテクチャの 18 名を追加しています。

## 2. バージョン管理

| 名前 | 値 | 意味 |
|---|---|---|
| `version` / `ENGINE_VERSION` | `'3.0.0'` | 実装バージョン |
| `API_VERSION` | `'3.0'` | 公開 API の互換単位（major 一致で後方互換） |
| `isApiCompatible(required, provided?)` | boolean | major 一致かつ provided ≥ required |
| `parseVersion(v)` / `formatVersion(v)` | `[3,0,0]` / `'3.0.0'` | 変換 |

## 3. 公開 API（named exports / MassiveEngine 名前空間）

### 3.1 エンジン・コア
`create`, `Engine`, `isSupported`, `version`, `ENGINE_VERSION`, `API_VERSION`, `isApiCompatible`, `parseVersion`, `formatVersion`, `ModuleManager`, `MODULE_STATE`, `Config`, `Logger`, `LOG_LEVELS`, `MassiveEngineError`

### 3.2 数学
`vec3`, `quat`, `mat4`, `Frustum`

### 3.3 シーングラフ・カメラ・ライト
`Node`, `Group`, `Scene`, `Mesh`, `InstancedMesh`, `Light`, `AmbientLight`, `DirectionalLight`, `PointLight`, `Camera`, `PerspectiveCamera`, `OrthographicCamera`, `createGridHelper`

### 3.4 ジオメトリ・マテリアル・テクスチャ
`Geometry`, `Material`, `Texture`

### 3.5 入力・操作
`OrbitControls`, `InputManager`

### 3.6 物理（legacy）
`PhysicsWorld`, `SHAPE_SPHERE`, `SHAPE_BOX`

### 3.7 衝突判定
`CollisionWorld`, `Contact`, `RayHit`, `collide`, `rayShape`, `sweepSphere`, `pointDistance`, `EVENT_START`, `EVENT_STAY`, `EVENT_END`, `EVENT_TRIGGER_ENTER`, `EVENT_TRIGGER_STAY`, `EVENT_TRIGGER_EXIT`, `COLLIDER_SPHERE`, `COLLIDER_AABB`, `COLLIDER_OBB`, `COLLIDER_CAPSULE`, `COLLIDER_PLANE`, `BruteForceBroadphase`, `SpatialHashBroadphase`, `TreeBroadphase`, `SAPBroadphase`, `DynamicTree`

### 3.8 剛体物理
`RigidBodyWorld`, `BODY_STATIC`, `BODY_DYNAMIC`, `BODY_KINEMATIC`, `generateManifold`, `computeLocalInertia`, `DistanceConstraint`, `BallSocketConstraint`, `HingeConstraint`, `SpringConstraint`, `FixedConstraint`, `SliderConstraint`, `ConeConstraint`, `GenericConstraint`

### 3.9 アセット・形式
`AssetManager`, `ResourceManager`, `parseOBJ`, `validateGeometry`, `mergeGeometries`, `parseSTL`, `exportSTL`, `isBinarySTL`, `parsePLY`, `parseGLB`, `parseGLTF`, `gltfMaterialToOptions`, `parseHDR`

### 3.10 シーン入出力・保存
`serializeScene`, `deserializeScene`, `SCENE_FORMAT`, `SCENE_VERSION`, `saveGame`, `loadGameSave`, `validateGameSave`, `stringifyGameSave`, `parseGameSave`, `GameSaveStore`, `GAME_SAVE_VERSION`

### 3.11 レイキャスト
`Ray`, `raycast`, `rayFromCamera`

### 3.12 ボクセル・パーティクル
`VoxelWorld`, `ParticleField`, `ParticleSystem`

### 3.13 アニメーション・スケルトン・IK
`Easing`, `Track`, `AnimationClip`, `Animator`, `Bone`, `Skeleton`, `SkeletalAnimator`, `CCDSolver`, `TwoBoneIK`

### 3.14 時間・ハンドル・計測・ユーティリティ
`HandleAllocator`, `HandlePool`, `FixedTimestep`, `Interpolator`, `Profiler`, `StatWindow`, `Pool`, `JobQueue`, `Emitter`, `RingStat`

### 3.15 品質・デバッグ・ポストプロセス
`AdaptiveQuality`, `QUALITY_PRESETS`, `DebugDraw`, `PostProcessPipeline`

### 3.16 音声
`AudioSystem`

### 3.17 環境
`DayNightCycle`, `SkySystem`, `FogSystem`, `WaterSystem`

### 3.18 ナビゲーション・キャラクタ
`NavigationGrid`, `CharacterController`

### 3.19 シーンヘルパー
`createDecal`, `createText3D`, `BillboardSystem`

### 3.20 オクルージョン
`SoftwareOcclusionCuller`

### 3.21 ゲームランタイム
`Game`, `GameLoop`, `GameWorld`, `SparseSet`, `GameInput`, `normalizeSource`, `SceneManager`, `SceneContext`, `ScenePreloadContext`, `GameScene`, `GameState`, `GameObjects`, `GAME_OBJECT_KIND`

### 3.22 Renderer Architecture（P1）
`RendererBackend`, `RENDERER_INTERFACE`, `assertRendererBackend`, `BackendManager`, `BACKEND_STATUS`, `BACKEND_ORDER`, `WebGL2Backend`, `CAPABILITY_TIER`, `WEBGL2_EXTENSIONS`, `detectWebGL2Capabilities`, `detectEnvironmentCapabilities`, `summarizeCapabilities`, `ResourceRegistry`, `BackendResource`, `BufferResource`, `TextureResource`, `ShaderResource`, `RenderTargetResource`

### 3.23 ワールドストリーミング（`export * from './world/index.js'`）
`StreamingWorld`, `TerrainGenerator`, `TerrainChunkData`, `buildTerrainArrays`, `buildTerrainGeometry`, `buildCollisionTiles`, `makeDetailTextureData`, `MATERIALS`, `MATERIAL_INFO`, `Noise2D`, `mulberry32`, `hashInts`, `seedToInt`, `Chunk`, `CHUNK_STATE`, `chunkKey`, `ChunkScheduler`, `ChunkCache`, `MemoryBudget`, `selectLod`, `LODGroup`, `LODManager`, `ChunkCuller`, `TerrainOcclusion`, `ChunkPhysics`, `ChunkEntityManager`, `captureBodyDef`, `StreamingStats`, `jsHeapMB`, `PropLibrary`, `makeTreeGeometry`, `makeRockGeometry`, `HeightfieldData`, `sampleHeightfield`, `TerrainWorkerPool`, `defaultWorkerFactory`, `runTerrainJob`, `packJobResult`, `unpackJobResult`, `FloatingOrigin`, `ArrayPool`, `ObjectPool`, `MainThreadMonitor`

## 4. Engine インスタンスの主要サーフェス

`src/engine.js` の `Engine` が公開するもの（抜粋）:

- ライフサイクル: `start()`, `stop()`, `resume()`, `dispose()`, `disposeAsync()`, `initialize()`, `renderOnce()`, `stepFrame(dt)`, `resize(force?)`
- 設定: `setQuality()`, `getQuality()`, `setOptions()`, `quality`, `qualityName`, `adaptive`
- 描画バックエンド: `backendManager`, `backendName`, `capabilities`（P1）。オプション `backend` / `allowBackendFallback`
- シーン: `scene`, `camera`, `setScene()`, `setCamera()`, `add()`, `remove()`, `setBackground()`, `addDefaultLights()`
- メッシュ生成: `addBox()`, `addSphere()`, `addPlane()`, `addCylinder()`, `addGrid()`
- 更新: `addUpdate(fn)`, `animate()`, `tween()`, `addAnimator()`, `addSystem()`
- ピッキング: `screenRay()`, `raycast()`, `pick()`
- 物理: `enablePhysics()`, `disablePhysics()`, `enableCollision()`, `disableCollision()`, `enableRigidBodyPhysics()`, `disableRigidBodyPhysics()`, `physics`, `collision`, `rigid`
- 追加機能: `enableProfiler()`, `enableInput()`, `enableAudio()`, `enableDebugDraw()`, `enableOcclusionCulling()`, `disableOcclusionCulling()`, `resources`
- 互換: `setCount()`, `setSpeed()`, `setGridCellSize()`, `reset()`, `count`, `gridCellSize`, `cubeRotation`
- イベント: `on/once/off/emit`（`start`, `stop`, `update`, `beforeRender`, `afterRender`, `resize`, `error`, `dispose`, `pointerdown`, `keydown` 等）
- 統計: `getStats()`, `stats`, `isRunning`, `modules`, `config`, `log`

## 5. 内部 API（サブパス）

以下は `src/` 内のモジュールが export する名前です。**エンジンの内部 API であり、バージョン間の互換性は保証しません**（公開 API は `src/index.js` 経由のみ）。必要なものは公開 API へ昇格させてください。

| モジュール | export |
|---|---|
| `animation.js` | `Easing`, `Track`, `AnimationClip`, `Animator` |
| `assets.js` | `AssetManager` |
| `audio.js` | `AudioSystem` |
| `character-controller.js` | `CharacterController` |
| `collision/broadphase.js` | `rayAABB`, `BruteForceBroadphase`, `SpatialHashBroadphase`, `DynamicTree`, `SAPBroadphase`, `TreeBroadphase` |
| `collision/flags.js` | `F_ENABLED`（ほか内部フラグ定数） |
| `collision/heightfield.js` | `HeightfieldData`, `_S`, `sampleHeightfield`, `rayHeightfield`, `sphereHeightfield`, `capsuleHeightfield`, `boxHeightfield` |
| `collision/narrowphase.js` | `Contact`, `collide`, `pointDistance`, `RayHit`, `rayShape`, `sweepSphere` |
| `collision/shapes.js` | `SHAPE_SPHERE`, `SHAPE_HEIGHTFIELD`, `SHAPE_NAMES`, `SHAPE_BY_NAME`, `quatToAxes`, `HUGE`, `computeAABB` |
| `collision/world.js` | `EVENT_START`, `EVENT_TRIGGER_ENTER`, `CollisionEvent`, `CollisionWorld` |
| `controls.js` | `OrbitControls` |
| `core/*` | セクション 3.1 のとおり |
| `debug.js` | `DebugDraw` |
| `engine.js` | `VERSION`, `isSupported`, `Engine` |
| `environment.js` | `DayNightCycle`, `SkySystem`, `FogSystem`, `WaterSystem` |
| `formats/*` | セクション 3.9 のとおり |
| `game/ecs.js` | `PHASES`, `SparseSet`, `Query`, `ComponentType`, `World` |
| `game/game.js` | `Game` |
| `game/index.js` | `Game`, `GameLoop`, `World`, `ComponentType`, `Query`, `SparseSet`, `PHASES`, `GameInput`, `normalizeSource`, `SceneManager`, `SceneContext`, `ScenePreloadContext`, `GameScene`, `GameState`, `GameObjects`, `defineBuiltins`, `installSystems`, `KIND`, `KIND_NAMES` |
| `game/input.js` | `normalizeSource`, `GameInput` |
| `game/loop.js` | `GameLoop` |
| `game/objects.js` | `KIND`, `KIND_NAMES`, `defineBuiltins`, `GameObjects`, `installSystems` |
| `game/scene.js` | `GameScene`, `GameState`, `SceneContext`, `ScenePreloadContext`, `SceneManager` |
| `geometry.js` | `Geometry` |
| `handles.js` | `HANDLE_INDEX_BITS`, `HANDLE_INDEX_LIMIT`, `handleIndex`, `handleGeneration`, `HandleAllocator`, `HandlePool` |
| `ik.js` | `CCDSolver`, `TwoBoneIK` |
| `input.js` | `InputManager` |
| `material.js` | `Material` |
| `math.js` | `vec3`, `quat`, `mat4`, `Frustum` |
| `navigation.js` | `NavigationGrid` |
| `node.js` | `Node`, `Group`, `Scene`, `Mesh`, `InstancedMesh`, `Light`, `AmbientLight`, `DirectionalLight`, `PointLight`, `Camera`, `PerspectiveCamera`, `OrthographicCamera`, `createGridHelper` |
| `occlusion.js` | `SoftwareOcclusionCuller` |
| `particles.js` | `ParticleSystem` |
| `physics-worker-client.js` | `PhysicsWorkerClient` |
| `physics.js` | `SHAPE_SPHERE`, `PhysicsWorld`, `createPhysicsHost` |
| `postprocessing.js` | `PostProcessPipeline` |
| `presets.js` | `ParticleField` |
| `profiler.js` | `StatWindow`, `Profiler` |
| `quality.js` | `QUALITY_PRESETS`, `ADAPTIVE_STEPS`, `AdaptiveQuality` |
| `raycast.js` | `Ray`, `rayFromCamera`, `intersectAABB`, `intersectTriangle`, `raycast` |
| `renderer.js` | `WebGL2Renderer`（`RendererBackend` を継承） |
| `render/interface.js` | `RendererBackend`, `RENDERER_INTERFACE`, `assertRendererBackend` |
| `render/backend-manager.js` | `BackendManager`, `BACKEND_STATUS`, `BACKEND_ORDER` |
| `render/backends/webgl2.js` | `WebGL2Backend` |
| `render/capabilities.js` | `CAPABILITY_TIER`, `WEBGL2_EXTENSIONS`, `detectWebGL2Capabilities`, `detectEnvironmentCapabilities`, `summarizeCapabilities` |
| `render/resources.js` | `ResourceRegistry`, `BackendResource`, `BufferResource`, `TextureResource`, `ShaderResource`, `RenderTargetResource` |
| `resources.js` | `parseOBJ`, `validateGeometry`, `mergeGeometries`, `ResourceManager` |
| `rigid/constraints.js` | `DistanceConstraint`, `BallSocketConstraint`, `HingeConstraint`, `SpringConstraint`, `FixedConstraint`, `SliderConstraint`, `ConeConstraint`, `GenericConstraint` |
| `rigid/index.js` | `RigidBodyWorld`, `RIGID_DEFAULTS`, `BODY_STATIC`, `BODY_DYNAMIC`, `BODY_KINEMATIC`, `generateManifold`, `ContactOut`, `isPairSupported`, `MAX_MANIFOLD_POINTS`, `computeLocalInertia`, `shapeVolume`, `worldInvInertia`, 各拘束 |
| `rigid/inertia.js` | `shapeVolume`, `computeLocalInertia`, `worldInvInertia` |
| `rigid/manifold.js` | `MAX_MANIFOLD_POINTS`, `ContactOut`, `isPairSupported`, `generateManifold` |
| `rigid/world.js` | `BODY_STATIC`, `RIGID_DEFAULTS`, `RigidBodyWorld`, `angK`, `applyImpulse` |
| `save-load.js` | `GAME_SAVE_VERSION`, `validateGameSave`, `stringifyGameSave`, `parseGameSave`, `GameSaveStore`, `saveGame`, `loadGameSave` |
| `scene-helpers.js` | `createDecal`, `createText3D`, `BillboardSystem` |
| `scene-io.js` | `SCENE_FORMAT`, `serializeScene`, `deserializeScene` |
| `shaders.js` | `MAX_DIR`, `vertexSource`, `fragmentSource` |
| `skeleton.js` | `Bone`, `Skeleton`, `SkeletalAnimator` |
| `texture.js` | `Texture` |
| `timestep.js` | `FixedTimestep`, `Interpolator` |
| `util.js` | `uid`, `now`, `clamp`, `MassiveEngineError`, `Emitter`, `Pool`, `JobQueue`, `RingStat`, `percentileOf`, `f32ToBase64`, `base64ToBytes`, `base64ToF32`, `base64ToU32`, `u32ToBase64`, `parseColor`, `hsl`, `rng`, `hashRandom` |
| `voxel.js` | `VoxelWorld` |
| `world/*` | セクション 3.22 のとおり（`world/index.js` が集約） |
| `generated/worker-source.js` | physics Worker のバンドル文字列（ビルド生成） |
| `generated/terrain-worker-source.js` | 地形 Worker のバンドル文字列（ビルド生成） |
| `physics-worker-entry.js` / `world/terrain-worker-entry.js` | Worker エントリ（export なし） |

## 6. 互換性ポリシー

- **公開 API**: `src/index.js` の named exports / `MassiveEngine` 名前空間。`API_VERSION` の major が同じ間は追加のみで後方互換。
- **内部 API**: `src/` のサブパス。予告なく変更され得る。長期利用するなら公開 API へ昇格させるか、利用側でバージョンを固定する。
- 旧試作版 API（`create({ count })` 等）は互換モードとして維持。

### 3.24 WebGPU Backend（P2）
`WebGPUBackend`, `detectWebGPUCapabilities`, `DEFAULT_BACKEND_PREFERENCE`

P2 完了時点の合計: **218 名**（named と default は一致）。`Engine` には `initializeAsync()`, `captureAsync()`, `isBackendReady`, オプション `backendPreference` / `gpu` が加わった。
