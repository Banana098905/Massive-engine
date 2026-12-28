# MASSIVE ENGINE 3.0 — 既知の問題と技術的制約

> 最終更新: **P6 開発者体験（2026-12-23）**。機能状態は P5-J1 時点のコードを P0 で棚卸し済み。
> 現在の機能状態は [`FEATURE_MATRIX.md`](FEATURE_MATRIX.md) が正式情報源。この文書は「問題・制約・未検証」の詳細。

重大度: **高** = 主要機能が使えない/誤動作、**中** = 制限付きで使える、**低** = 文書・使い勝手・テスト安定性。

## A. 未解決の問題（P2 時点）

| 問題 | 重大度 | 状態 | 内容 |
|---|---|---|---|
| Game 統合ブラウザテストの間欠的 `GL INVALID_OPERATION (1282)` | 中 | **未解決（P1 で再現）** | `Game: 実ブラウザで起動・描画・停止/再開…` が失敗する。P1（2026-12-23、macOS 26.7.2 / Apple M2 / Playwright 1.65.2 Chromium + SwiftShader）では単独実行 16 回中 6 回失敗（約 38%）。描画自体は非空。`gl.getError()` を途中で挿すと消える Heisenbug。P1 の探索: タイマークエリの begin/end 回数は全実行で一致（リークなし）、影を無効にしても 6 回中 2 回失敗、GPU タイマーを無効にすると 6 回中 0 回（サンプル少・因果は未確定）。KHR_debug はこの Chromium で利用不可。エラーは capture 直後にも pause/stop/start 後にも出る。過去には P2.1 ベースライン ZIP でも再現。未探索: 個々の GL 呼び出しの特定（getError が症状を消すため）、他 Chromium バージョン・実 GPU・他 OS。 |
| 実機・実 GPU・他ブラウザ・モバイルが未検証 | 中 | **未検証** | 確認済みは macOS 26.7.2 / Apple M2 の Chromium（WebGL2 は SwiftShader、WebGPU は Metal `apple/metal-3`）と Node.js。Firefox、Safari/WebKit、Windows/Linux、他 GPU、iOS/Android 実機、音声出力は未確認。 |
| Studio / BLOCKCRAFT との統合 | 中 | **未実施** | Studio と BLOCKCRAFT の実体がリポジトリに無い。統合と実ゲームでの動作確認はできない。 |
| ライセンス未設定 | 中 | **未解決** | `package.json` は `UNLICENSED`。公開・配布前に所有者が `LICENSE` を選定・追加する必要がある。 |
| P5-E の納品物が無い | 中 | **未受領** | P5-E はこの環境に存在せず、P5-F 以降は P5-D / P5-I をベースにしている。P5-E の変更がある場合は再統合が必要。 |
| Fluid / Soft Body のファサード `effectiveMode` 表示 | 低 | **未解決（意図的に据え置き）** | `FluidWorld` / `SoftBody` は `enableGPU()` で `effectiveMode='gpu'` になり得るが、`FluidSimulationManager` / `SoftBodyManager` の getter は `'cpu'` 固定。`FLUID_MODES` / `SOFT_BODY_MODES` 定数も `['cpu']` のまま。P0 では**コメントのみ**修正し、挙動は変えていない（P0 の範囲外）。 |
| GitHub Actions の実 CI | 低 | **未検証** | `.github/workflows/ci.yml`（push/PR: npm test + build）と `browser-e2e.yml`（手動）を追加したが、GitHub 上では未実行。ローカル相当（`npm ci` → `npm test` ×3 → `npm run build`）は成功。 |

### A-2. P1 で修正したもの（ストリーミングのフレーキー 2 件）
- `長時間移動: 100km …`: `budgetMs: 3` では 1 フレームの処理量が CPU 速度に依存し、「読込数 > 1000」の固定閾値がフレークしていた。`budgetMs: Infinity` にして 1 フレームの作業を完結させると、読込/解放数は経路と半径だけで決まる（実測 9,780〜9,877）。**閾値は下げていない**。代償は実行時間（約 6 s → 約 12 s）。
- `[5] 高速移動（150 m/s）…`: 未達は最初の 60 フレーム（空の世界からの初期生成 = ウォームアップ）に集中していた（実測: warmup は ready 0.90〜0.92 / near 0.88〜0.89、60 フレーム以降は全実行で 1.00 / 1.00）。**閾値はそのまま**で、評価区間を定常状態（61 フレーム目以降）に限定した。

### A-3. P2 で分かった制限・未実装（GPU Fluid / Soft Body）
- **100K 粒子の GPU SPH は近傍バケット容量を超える**。実測 `maxNeighbors=262`、`overflowCells=74,767`（capacity 64、`report-fluid-100k.json`）。超過セルは近傍の一部が読まれず密度を過小評価する。性能値（GPU 7.58 ms/step）は有効だが物理精度は保証しない。`stepAsync` は overflow を検出するとそのフレームを CPU で再実行するが、ベンチマークは `gpu.step` を直接使うためフォールバックしていない。
- GPU の境界反発・摩擦は 1 対のスカラー。box / ground に異なる値を持つ複数境界を同時に使う場合、代表 1 つの値になる（CPU は境界ごと）。
- **描画はゼロコピーではない**。Fluid は GPU→CPU readback（100K で 7.63 MB / 約 5 ms）→ InstancedMesh 行列→ GPU upload。Soft Body は `syncGeometryGPU()` = readback + 頂点 upload。ゼロコピーには Renderer のバッファ所有権と頂点フェッチの変更が必要で、P2 の範囲外。
- **Fluid × Rigid / Soft × Rigid の双方向連成は未実装**。どちらも静的な Collider 境界への一方通行。
- `FluidSimulationManager` / `SoftBodyManager` の `effectiveMode` は `'cpu'` 固定のまま（World / Body 単位では `enableGPU()` で GPU になり得る）。

### A-4. P3 で分かった制限（描画品質）
- **PBR / 法線マップ / HDR / トーンマッピング / ブルーム / IBL は WebGL2 レンダラのみ**。WebGPU バックエンドは基本フォワード描画のままで、これらの新機能は未対応（`src/render/backends/webgpu.js` は別の WGSL パイプライン）。
- HDR（RGBA16F）は `EXT_color_buffer_half_float` または `EXT_color_buffer_float` が必要。無い環境は LDR に落ち、`stats.hdr='unsupported'` と理由を返す（偽装しない）。確認したのは SwiftShader のみで、実 GPU は未検証。
- Bloom は半分の解像度・5 タップの分離ガウス・反復 1〜6。物理的なレンズブルームではない。
- IBL は GGX で事前フィルタしたキューブマップではなく **mip 近似**。BRDF ルックアップテクスチャは使わず解析近似。拡散は SH 9 係数。ライトプローブや本格 GI ではない。環境は equirectangular（v=1 が +Y）を想定。
- 法線マップで TANGENT 属性が無い場合は画面微分の cotangent frame を使う（輪郭付近で不安定になり得る）。`computeTangents()` は triangles + UV が必須。
- PBR はフォワードの Blinn-Phong と共存する別モード（`Material.pbr`）。既定は従来の Blinn-Phong。

### A-5. P4 で分かった制限（glTF アセット）
- 画像は**エンコードされたバイト列**（PNG/JPEG）として返す。デコードはブラウザの `createImageBitmap` 等が必要で、Node には画像デコーダが無い。外部 URI の画像・バッファは呼び出し側が取得する。
- マテリアルへ接続できるのは **baseColor → `map`** と **normal → `normalMap`**。metallicRoughness / emissive / occlusion は `Material` にスロットが無いため参照（`textureRefs`）だけ残す。
- baseColor テクスチャは glTF では sRGB だが、シェーダは sRGB デコードしない（リニアとして扱う）。色味が仕様と一致しない可能性がある。
- アニメーションは**ノード TRS**。モーフ、KHR 拡張（animation pointer 等）は未対応。CUBICSPLINE は値のみ（接線は無視）。`GLTFAnimationPlayer` は解決できた Node / Bone だけを動かし、スキニングは既存 `SkeletalAnimator` の役割。
- 未対応は明示的: `extensionsRequired` は `E_GLTF_UNSUPPORTED`、任意拡張は警告、モーフは警告してスキップ、sparse / Draco はエラー。
- 同梱サンプルは Khronos glTF-Sample-Models（CC-BY 4.0 / CC0）。帰属は `examples/assets/gltf/README.md`。

### A-6. P5 で分かった制限（物理）
- **GPU の箱 vs 地面平面**: `integrate` の地面クランプは `position.w`（球の半径。箱では既定 0.5）を使い、平面コンタクト生成は `halfExtents.y` を使うため、箱は平面に届かず接触が生成されないことがある（P5 の E2E で pairs=0 / contacts=0 を確認）。回避策は静的箱を床にすること。根本修正は未実施。
- **GPU 角 Impulse のワールド慣性テンソル**: `angularInertia:'world'` は数理的に正しい（`inverseInertiaWorld` を R·diag·Rᵀ と照合）が、現行の Jacobi 固定小数点ソルバでは等方近似より不安定（実 GPU・3 箱・60 ステップで残留スピン 1,830 vs 8.7）。既定は `'isotropic'` のまま。ブラウザ E2E の箱シーン自体も両モードで発散し得る（ソルバの制約）。
- CPU 側の新形状・多点接触・Warm Starting・Sleeping は `rigid.test.js` で検証済み（10 段積み 300 ステップ: Warm ON 最大変位 0.018 m / 最大速度 0.022 m/s、OFF は 5.36 m）。
- CCD 等の既存制限は B 節を参照。

### A-7. P6 で分かった制限（開発者体験）
- `position.set(x,y,z)` は `Node.position` のみ対策した。`scale` や通常の TypedArray は従来どおり `set(1,2,3)` が**無言で無視**される（テストで明示）。
- `index.d.ts` は手書きで**主要 API のみ**。全 373 export を型付けしておらず、未定義のものは型エラーになるか `any` になる。型チェックは `tests/types/sample.ts` の範囲のみで、全 API の型検証ではない。
- JSDoc は全 API に書かれていない。`npm run docs:api` は HTML を生成できるが、TS 風の型注釈（`{a?:number}` 等）に JSDoc 4 が警告を出す。
- `types-generated`（JSDoc からの declaration emit）と `docs/api-generated`（JSDoc HTML）は生成物で、返却 ZIP には含めない（`npm run types:emit` / `npm run docs:api` で再生成）。ルートの `index.d.ts` は手書きで、これらの生成で上書きされない。
- GitHub Actions の実 CI は未実行のまま。

### A-8. P8 で分かった制限（大規模）
- GPU SPH は 1M 粒子まで到達したが、250K 以降は近傍バケット容量（64）を超え、密度は過小評価される。**1M でも物理精度は保証しない（性能値のみ有効）**。
- GPU バッファの実確保バイト・ブラウザプロセス RSS・external memory は取得できない（NOT VERIFIED）。記録できるのは JS ヒープ（実測）とバッファサイズ（計算値）のみ。
- readback は 1M で 76.29 MB / 約 76 ms。毎フレーム行う用途には向かない。
- 100K CPU は P2 の 110.1 ms/step に対し P8 は 238.75〜409 ms/step。同一マシンでもセッション・負荷で大きく変動する。
- 実 GPU は Apple M2 / Metal のみ。他 GPU・OS・ブラウザは未検証。
- 1 時間連続稼働（100K、3,730 秒）: クラッシュ・NaN・JS ヒープ増加は無し。ms/step は最初の 10 分の中央値 6.992 に対し最後の 10 分は 9.098（既定基準では性能劣化）だが、終盤は 4〜5 ms 台へ戻り、熱か負荷かは未確定。overflow は 99,744 セル。

## B. 実装上の制約（現行）

### Rendering / Renderer Architecture
- 実装済みバックエンドは **WebGL2 と WebGPU**。Native GPU は未実装（予約）。`navigator.gpu` が無い環境では WebGPU は使えない。
- `auto` は実装済み・利用可能なものだけを選ぶ。WebGPU を WebGL2 で偽装しない。`allowFallback:true` のときだけ明示的に WebGL2 へ落ちる。
- 実行中のバックエンド切り替えはできない（初期化時に 1 つ）。
- WebGPU は基本フォワード描画のみ。影・ポストプロセス・モーフ・ライン描画・ミップマップ生成・sRGB/圧縮テクスチャは未対応。
- 能力情報は環境依存で、実 GPU の性能値ではない。SwiftShader でも limits は取得できるが性能は異なる。
- リソース生成 API（`createBuffer` 等）は初期化/フレーム外での利用を想定。描画ループ中の頻繁な生成は推奨しない。
- シェーディングは Blinn-Phong。**PBR・法線マップ・SSAO/SSR・ブルーム・トーンマッピング・MRT・デファードは未実装**。
- 影を落とせるのは方向光 1 灯のみ。点光源は影なし。透明・alphaTest 物体は影を落とさない。カスケード境界のブレンドはなし。
- 透明インスタンスはメッシュ全体で 1 回ソート。インスタンス間は未ソート。
- `static` サブツリーの内部を `markDirty()` なしで書き換えても反映されない。
- GPU 時間は `EXT_disjoint_timer_query_webgl2` がある環境のみ。SwiftShader の値は実 GPU の値ではない。
- 1 canvas に 1 Engine（`E_CANVAS_IN_USE`）。
- WebGPU の Device Lost は検出・停止・通知のみ。自動復帰はしない。

### GPU Compute 系（Particles / Culling / Skinning / HZB / Meshlet / GPU Driven / Physics）
- WebGPU のみ。WebGL2 では各機能が `E_BACKEND_UNSUPPORTED` または CPU フォールバック（`effectiveMode` で明示）。
- 描画統合は InstancedMesh / Meshlet / GPU Driven の範囲。通常メッシュの multi-draw は WebGPU core に無い。
- HZB は前フレーム深度（1 フレーム遅延）。カメラ変化時は Occlusion を無効化。判定は保守的（マージン・バイアス・画面サイズ制限）。
- GPU の可視数は明示的な readback が必要（毎フレーム呼ぶと利点を打ち消す）。
- Meshlet + GPU Skinning の同時適用、間接 dispatch、multi-draw indirect、8 influence 超、tangent skinning は未対応。
- 実 GPU 検証は Apple M2 / Metal のみ（保存済みレポート）。他 GPU・他 OS・他ブラウザは未検証。

### Physics / Collision
- `PhysicsWorld` は球と軸平行箱のみで、物体は回転しない。箱の積み上げは不安定。CCD なし。
- `CollisionWorld` は**検出専用**で、位置補正・反発・摩擦を行わない。接触点は 1 点のみ。
- CCD は芯球近似（剛体）/ 球のみ（検出）。回転による貫通は保証しない。
- `RigidBodyWorld` の拘束は実験的。転がり/ねじり摩擦は接触時角減衰で近似。重心オフセット・複合形状・凸包・メッシュ形状は未対応。
- SAP は `auto` では選ばれない。毎ステップ挿入ソートなので、全物体が大きく動くと `hash` より遅くなり得る。
- 高さ場は静的専用。孔・洞窟・多層地形は表現できない。箱は 8 隅のみサンプル。
- 決定性は同一エンジン・環境・操作列のみ。
- GPU 物理は積分・Broad Phase・Narrow Phase・Contact の一部。Solver は段階により CPU / Jacobi GPU。Warm Starting・Sleeping・GPU 位置補正は未実装。Hybrid は 1 フレーム 1 回の readback があり、実測では CPU より遅い。
- GPU 物理の shape は Sphere / AABB Box / Plane のみ。
- 物理 Worker は `PhysicsWorkerClient` として実装（Node のホスト関数テスト）。実ブラウザ Worker E2E は未検証。

### Animation / IK / Skinning
- GPU スキニングは **WebGPU のみ**。WebGL2 は CPU（`effectiveMode='cpu'`）。
- IK の limits はローカル XYZ オイラー角クランプで、特異点付近は不安定。物理と同時に解かない。
- ルートモーション・モーフターゲット・GPU アニメーション/IK/モーフは未実装。
- CPU スキニングは毎ティック頂点バッファを更新し、非一様スケールの法線変換は正確でない（GPU も線形近似）。

### Assets
- FBX は未対応。glTF はメッシュ部分集合 + JOINTS/WEIGHTS/skin 階層 + animation channel（LINEAR/STEP、CUBICSPLINE は値のみ）。テクスチャ・モーフ・sparse・KHR 拡張は未対応。
- Draco / KTX2 / meshopt 圧縮は未対応。
- HDR は読み込みのみで、PMREM/IBL への変換は未実装。
- OBJ の mtl は無視。STL/PLY はマテリアルを持たない。

### World / Streaming
- メモリ使用量は見積りで、ブラウザの実 GPU メモリではない。
- Floating Origin は既定 X/Z のみ。自前座標は `onShift` で補正が必要。
- Worker で動くのは地形生成のみ（物理 Worker は別実装）。自前 generator は Worker に渡せない。
- ジオモーフは地形チャンクのみ。InstancedMesh・半透明の LOD はポップする。
- 天候・雲・大気散乱・水面反射/屈折・体積フォグは未実装。
- 長時間（数時間）連続稼働の検証は未実施。

### Soft Body / Fluid
- Soft Body GPU XPBD は WebGPU のみ。Normal Update と Mesh 同期は CPU（readback 経由）で、ゼロコピー描画は未実装。Box Collider は GPU パス未対応。自己衝突・体積保存・Soft × Rigid 双方向連成は未実装。
- Fluid GPU SPH は WebGPU のみ。近傍バケット容量超過時はそのフレームを CPU で再実行する（`overflowFallback`）。表面再構築・泡・Fluid × Rigid 双方向連成は未実装。
- 50,000 粒子 / 2,116 ノードまで計測。100,000 は未測定。

### Game Runtime / Audio / Input
- 加算シーン・完全なシーン裏読み込み・任意 behavior 状態の保存は未対応。
- タッチ・ゲームパッド・ポインタロックは実機未確認。
- 音声は偽 AudioContext の単体テストのみ。実出力は未確認。エフェクト・環境音は未実装。
- ECS は規模によっては素の配列より遅い。

### API / 開発者体験
- `position.set(x,y,z)` は TypedArray の `set` と衝突して意図通りに動かない。`setPosition()` を使う。
- シーン JSON に物理状態は含まれない（`world.toJSON()` を別途）。
- `Engine.dispose()` は同期。プラグインの非同期 teardown は `disposeAsync()` が必要。
- 内部サブパス API には互換保証がない。
- TypeScript 型定義はルートの `index.d.ts` を提供する（手書き・主要 API のみ。全 API は未定義）。

## C. テスト・検証の現状（P6 で確認）

- Node 単体テスト: **558/558 成功**（Node.js v24.21.0、`--test-concurrency=1`、2026-12-23 に P6 で実行）。
- TypeScript 型チェック: `npm run types:check`（tsc 7.1.2）が終了コード 0。
- JSDoc 生成: `npm run docs:api`（jsdoc 4.0.5）が HTML を生成（警告あり）。`npm run types:emit` が `types-generated` に 120 ファイル（トップ階層 62 + サブディレクトリ 58。`ls` の表示は 70 エントリ = 62 ファイル + 8 ディレクトリ）を生成。
- GPU Contact Solver E2E（Apple M2 / Metal、P6 で再実行）: **5/5 成功**。
- 描画 E2E（Chromium + SwiftShader）: **4/4**（`report-rendering.json`）。ブラウザ WebGL2 フルスイートの保存記録は **57/58**。
- テスト件数の変遷（426 / 496 / 523 / 529 / 530 / 543 / 548 / 554 / 558）は各時点の記録。現行値は **558**（`FEATURE_MATRIX.md` 付録 B）。

## D. 次に確認・修正すべき順序（推奨）

1. 実 GPU（Chrome/Edge）で WebGL2 のブラウザスイートとベンチを実行し、GL 1282 を再確認。
2. フレーキーなストリーミングテストを実測スループット基準へ安定化。
3. Firefox / Safari / モバイルの確認。
4. ライセンス決定。
5. Studio / BLOCKCRAFT の実体入手後の統合。
6. Fluid / Soft Body のファサード `effectiveMode` と `*_MODES` 定数の実態一致（挙動変更を伴うため別段階）。
7. glTF 完全対応・PBR/法線マップ・GPU 機能の拡張（`NEXT_ROADMAP.md`）。

## E. 文書の扱い

- この文書と `FEATURE_MATRIX.md`、`docs/LIMITATIONS.md`（要約）以外の Markdown は**歴史的記録**。冒頭に定型注記を付けた。
- 古いレポートを現在の状態として引用しない。現在の状態は `FEATURE_MATRIX.md`、問題はこの文書。
