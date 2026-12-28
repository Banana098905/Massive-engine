> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# MASSIVE ENGINE 3.0 — アーキテクチャ

最終更新: 引き継ぎ時点（VERSION 3.0.0 / API_VERSION 3.0）
対象: `MASSIVE-ENGINE-3.0 2/src/`（88 モジュール・約 12,200 行）

## 1. 設計原則

- **外部 3D エンジンに依存しない**。実行時依存はゼロ（ビルド時のみ esbuild）。
- **WebGL2 を描画バックエンド**とし、レンダラを `renderer.js` に隔離して将来の WebGPU 差し替え余地を残す（WebGPU 自体は未実装）。
- **CPU 側に真実のデータを持つ**。Geometry / Texture / シーンは CPU に保持し、GPU バッファは遅延生成・コンテキスト喪失後に再生成できる。
- **opt-in 拡張**。既存挙動を変えず、必要なときだけ有効化する（物理・衝突・プロファイラ・オクルージョン等）。
- **後方互換**。公開 API は追加のみ。`API_VERSION` の major が同じ間は互換という規約。
- **正直な文書化**。未実装・未検証を実装済みと書かない。

## 2. レイヤー構成

```
┌────────────────────────────────────────────────────────────────────┐
│ アプリケーション / Studio / ゲーム / デモ (examples/, index.html)   │
├────────────────────────────────────────────────────────────────────┤
│ 公開 API: src/index.js → MassiveEngine 名前空間 / named exports      │
│           dist/massive-engine.js (IIFE) / .esm.js (ESM)             │
├────────────────────────────────────────────────────────────────────┤
│ 高レベル: Game Runtime (game/)   World Streaming (world/)            │
├────────────────────────────────────────────────────────────────────┤
│ 機能層: Physics / Collision / Rigid / Animation / Audio / Input /    │
│         Particles / Environment / IK / Occlusion / Navigation /     │
│         Character / Skeleton / PostProcess / Voxel / SaveLoad        │
├────────────────────────────────────────────────────────────────────┤
│ 描画層: Renderer / Shaders / Quality / DebugDraw                     │
├────────────────────────────────────────────────────────────────────┤
│ シーン層: Node / Scene / Mesh / InstancedMesh / Camera / Light       │
├────────────────────────────────────────────────────────────────────┤
│ リソース層: Geometry / Material / Texture / AssetManager /           │
│             ResourceManager / formats (OBJ/STL/PLY/glTF/HDR)        │
├────────────────────────────────────────────────────────────────────┤
│ 基盤層: ModuleManager / Config / Logger / Versioning                 │
│         Math (vec3/quat/mat4/Frustum) / Util (Emitter/Pool/Queue…)   │
├────────────────────────────────────────────────────────────────────┤
│ プラットフォーム: WebGL2 / DOM / Web Worker / WebAudio / Node (テスト)│
└────────────────────────────────────────────────────────────────────┘
```

## 3. ディレクトリ構成

| パス | 役割 |
|---|---|
| `src/index.js` | 公開 API の集約。named exports と `MassiveEngine` 名前空間（197 名、両者一致） |
| `src/engine.js` | `Engine`（ライフサイクル、ループ、入力、統計、シーン操作、各サブシステムの有効化） |
| `src/core/` | ModuleManager / Config / Logger / API バージョン |
| `src/node.js` | シーングラフ（Node/Group/Scene/Mesh/InstancedMesh/Light/Camera） |
| `src/renderer.js`, `src/shaders.js` | WebGL2 描画、シェーダ、影、ポストプロセス合成 |
| `src/render/` | バックエンド抽象（共通インターフェース、`BackendManager`、WebGL2 バックエンド、能力検出、リソース管理）。WebGPU / Native は未実装の予約 |
| `src/geometry.js`, `src/material.js`, `src/texture.js` | 頂点/マテリアル/テクスチャ |
| `src/physics.js` | 旧来の球・AABB 物理（Worker 対応） |
| `src/collision/` | 検出専用 `CollisionWorld`、形状、狭域、広域（brute/hash/tree/sap）、高さ場 |
| `src/rigid/` | 剛体 `RigidBodyWorld`、マニフォールド、慣性、拘束 |
| `src/world/` | オープンワールドのストリーミング、地形、LOD、カリング、Worker |
| `src/game/` | ゲームループ、ECS、入力、シーン管理、GameObject |
| `src/formats/` | STL / PLY / glTF・GLB / HDR パーサ |
| `src/resources.js`, `src/assets.js` | アセット管理・重複排除・参照カウント |
| `src/ik.js`, `src/occlusion.js` | IK ソルバ、ソフトウェア・オクルージョンカリング |
| `src/generated/` | ビルド時に生成される Worker ソース文字列（手で編集しない） |
| `tests/unit/` | Node 単体テスト（23 ファイル） |
| `tests/browser/` | Playwright + Chromium の実ブラウザテスト |
| `tools/build.mjs`, `tools/serve.mjs` | ビルドと静的サーバ |
| `bench/` | Node / ブラウザのベンチマーク |

## 4. 実行時アーキテクチャ

### 4.1 Engine のライフサイクル

`new Engine(options)` / `create(options)` は canvas を検証し、WebGL2 コンテキスト、シーン、カメラ、コントロール、アセット、ジョブキュー、品質、Core Foundation（`modules` / `config` / `log`）を構築します。既定では `start()` が `requestAnimationFrame` を開始します。

1 フレーム（`_tick`）:

```
dt 計算（maxFrameDt で上限）
  ↓
_step(dt)
  ├─ JobQueue.run(jobBudgetMs)
  ├─ addUpdate コールバック
  ├─ tween
  ├─ PhysicsWorld / RigidBodyWorld / CollisionWorld
  ├─ Animator / addSystem
  └─ emit('update')
  ↓
_renderFrame()
  ├─ resize
  ├─ emit('beforeRender')   ← オクルージョンカリングはここで深度バッファ更新
  ├─ renderer.render(scene, camera, ctx)
  └─ emit('afterRender')
  ↓
統計・適応品質・プロファイラ → 次フレーム要求
```

`start/stop/resume`、`dispose()`、`disposeAsync()`（プラグインの非同期 teardown を待つ）、ページ非表示時の自動停止、コンテキスト喪失からの自動復帰を持ちます。

### 4.2 描画バックエンド構造（P1）

```
Engine
  └─ BackendManager
       ├─ backend 定義: webgl2（実装済み）/ webgpu（未実装）/ native（未実装）
       ├─ 選択: auto は実装済みかつ利用可能なものだけ
       └─ WebGL2Backend
            ├─ WebGL2Renderer（既存の描画実装）
            ├─ capabilities（limits / extensions / core・enhanced・optional）
            ├─ statistics（描画統計 + リソース数）
            └─ ResourceRegistry（Buffer / Texture / Shader / Program / RenderTarget）
```

`Engine.renderer` は `WebGL2Backend` を指し、`WebGL2Renderer` のサブクラスなので既存コードとサンプルはそのまま動きます。バックエンドの選択は初期化時のみで、描画ループ中には切り替えません。能力検出も初期化時の 1 回だけです。

### 4.3 描画パイプライン

`WebGL2Renderer.render()` はシーンを走査してメッシュ・インスタンス・ライトを収集し、各段階でカリングします。

1. シーングラフのワールド行列更新（static ノードは変更時のみ）
2. ライト収集（方向光・点光源・環境光）
3. 方向光の影パス（1 灯。カスケードは 1〜4）
4. 不透明メッシュ: フラスタムカリング → `visibilityFilter`（オクルージョン）→ チャンク LOD → 描画
5. 透明メッシュ: 奥から手前へソートして描画
6. ポストプロセス（`PostProcessPipeline`）を画面へ合成

インスタンスは `InstancedMesh` がチャンク単位で AABB を計算し、チャンク単位にカリング・LOD・差分 GPU 転送を行います。GPU リソースは初回描画時に生成し、`Geometry.dispose()` やコンテキスト喪失・復元で管理します。

### 4.4 物理スタック（3 系統・独立）

| システム | 対象 | 特徴 |
|---|---|---|
| `PhysicsWorld`（legacy） | 球・軸平行箱、回転なし | 空間グリッド、固定刻み、Worker 対応、決定性ハッシュ |
| `CollisionWorld` | 球/AABB/OBB/カプセル/平面/レイ | **検出専用**（応答なし）、イベント、トリガー、CCD（球のみ）、4 広域 |
| `RigidBodyWorld` | 剛体（回転あり） | 慣性、多点接触、逐次インパルス、摩擦、スリープ、拘束、Node 同期 |

`Engine` は 3 系統を同時に有効化できます（`enablePhysics` / `enableCollision` / `enableRigidBodyPhysics`）。`StreamingWorld` は高さ場コライダを `RigidBodyWorld` へ登録します。

### 4.5 ワールドストリーミング

`StreamingWorld` はチャンクグリッドを中心座標で管理し、読み込み半径・解放半径・キャッシュ・メモリ予算・時間予算に従って生成/解放します。地形生成は同期または Web Worker プール（`TerrainWorkerPool`）で実行し、LOD（4 段＋ヒステリシス＋ジオモーフ）、フラスタムカリング、高さ場物理、Entity の休眠/復元、Floating Origin（既定 X/Z）、統計を提供します。Worker の成果物は転送後にメインスレッドで GPU 登録・物理タイル登録を行います。

### 4.6 ゲームランタイム

`Game` は `Engine` を内包し、固定刻みループ（Update / FixedUpdate / LateUpdate / Render）、ECS（SparseSet ベースのコンポーネント・クエリ・システム・プレハブ・プール）、入力アクションマップ、シーン管理（非同期ロード・解放保証・先読み）、GameObject（character/npc/item/trigger/effect/prop）を提供します。`Game` は `RigidBodyWorld` と `CollisionWorld` も保持し、Entity と Node・物理ボディを対応付けます。

### 4.7 アセットと形式

`AssetManager`（名前登録・参照カウント・遅延生成）を `ResourceManager` が拡張し、URL キャッシュ、読み込み中 Promise の共有、マテリアル共有、形式ローダを持ちます。形式パーサは純粋関数として `src/formats/` に分離し、`Geometry` の生成は呼び出し側が行います。

### 4.8 Core Foundation

`ModuleManager` はモジュール定義を登録し、依存グラフをトポロジカル順に初期化します。モジュールはファクトリ関数または既存インスタンスで、`init/start/stop/dispose` の任意ライフサイクルを持ちます。`lifecycle:false` は既存サブシステムへのファサードで、二重破棄を避けるためにライフサイクルを呼びません。`Engine` は `renderer/scene/camera/assets/jobs` をファサード登録し、ユーザー/プラグインのモジュールを `engine.use()` / `engine.initialize()` で追加できます。

## 5. 依存関係のルール

- 依存は**下から上へ**。基盤（util/math）は何にも依存しない。`formats/` は util/math のみ。`core/` は util のみ。
- `node.js` は util/math/geometry/material に依存。`renderer.js` は math/util/shaders に依存。
- `engine.js` は各サブシステムを組み立てる**合成ルート**。サブシステム同士は直接依存しない（例: `occlusion.js` は math のみ、`ik.js` は math のみ）。
- `world/` は node/geometry/material/math/util と collision の高さ場に依存。`game/` は engine/node/rigid/collision/resources/world を組み合わせる。
- 循環は `git`/`grep` で検出可能（`from './'` の依存を追う）。

主要な依存グラフ（抜粋）:

```
index.js → engine.js → render/index.js → backend-manager.js → backends/webgl2.js → renderer.js → shaders.js
                    → node.js → geometry.js → math.js
                    → core/index.js
                    → rigid/world.js → collision/broadphase.js → collision/flags.js
                    → occlusion.js → math.js
formats/index.js → stl/ply/gltf/hdr → util/math
world/index.js → streaming-world.js → terrain.js → noise.js
game/index.js → game.js → engine.js, rigid/world.js, world/streaming-world.js
```

## 6. 拡張ポイント

| 拡張ポイント | 方法 |
|---|---|
| プラグイン / サービス | `engine.use(plugin)` → `ModuleManager.register()` |
| 毎フレーム処理 | `engine.addUpdate(fn)`、`engine.addSystem({update})` |
| カスタム描画判定 | `renderer.visibilityFilter(mesh, camera)`（オクルージョンが合成） |
| カスタムジオメトリ | `new Geometry({positions, normals, uvs, colors, indices, morph})` |
| カスタムマテリアル | `new Material({...})`、`ResourceManager.material()` で共有 |
| 物理形状 | `CollisionWorld.addX` / `RigidBodyWorld.addBody({shape})` |
| 地形生成 | `StreamingWorld` の generator / Worker プール |
| 保存形式 | `saveGame()` / `GameSaveStore` / `serializeScene()` |
| 計測 | `Profiler`、`engine.getStats()`、`bench/` |

## 7. スレッドモデル

| スレッド | 担当 |
|---|---|
| メインスレッド | 描画、シーン、入力、ゲームループ、衝突/剛体（既定）、地形の GPU/物理登録 |
| 物理 Worker | `PhysicsWorld`（legacy）を `{worker:true}` で実行（1 フレーム遅延、`PhysicsWorkerClient`） |
| 地形 Worker プール | 地形チャンクの高さ・メッシュ・LOD 頂点生成（`TerrainWorkerPool`、`workers:'auto'` または数値） |

Worker のソースはビルド時に `src/generated/*-source.js` へバンドルされます。`Blob` Worker を禁止する CSP 下では物理 Worker はメインスレッドへフォールバックします。

## 8. バージョンと互換性

- `VERSION` / `ENGINE_VERSION` = `3.0.0`、`API_VERSION` = `3.0`。
- 公開 API は追加のみ。破壊的変更をする場合は major を上げる。
- `dist/massive-engine.js`（IIFE グローバル `MassiveEngine`）と `dist/massive-engine.esm.js`（named exports）は同じ `src/index.js` から生成。
- 旧試作版 API（`create({count})`、`setCount/setSpeed/...`）は互換モードとして維持。

## 9. アーキテクチャ上の制約（要約）

- 描画は WebGL2 のみ（WebGPU なし）。シェーダは PBR ではなく Blinn-Phong。
- 影は方向光 1 灯。点光源の影なし。
- `CollisionWorld` は検出専用で応答しない。`PhysicsWorld` は回転しない。
- スキニングは CPU のみ。IK は近似。
- オクルージョンカリングは CPU・透視カメラのみ。
- 1 canvas に 1 Engine。
- Studio と BLOCKCRAFT の実体はこのリポジトリに含まれないため、統合は未検証。

詳細な制限は `KNOWN_ISSUES.md` と `docs/LIMITATIONS.md` を参照。

### 4.9 WebGPU バックエンド（P2）
`src/render/backends/webgpu.js` は `RendererBackend` を直接実装し、`WebGL2Renderer` には依存しません。`navigator.gpu` → adapter → device → canvas context を `initializeAsync()` で取得し、WGSL パイプライン（`webgpu-shaders.js`）、動的オフセットの uniform バッファ、テクスチャ/ジオメトリ/インスタンスの GPU キャッシュ、オフスクリーン・カラータゲット＋ブリット、非同期読み戻し、デバイスロスト監視を持ちます。`Engine` はバックエンドが未初期化なら開始を予約し、`initializeAsync()` で再開します。WebGL2 と WebGPU は同じ `BackendManager`／公開 API の下で併存します。
