# 既知の制限・対応ブラウザ

## MASSIVE ENGINE 2.0 progress additions

- `NavigationGrid` is 2D grid A*; it is not a baked 3D NavMesh and has no dynamic obstacle avoidance.
- `CharacterController` drives a capsule rigid body and offers optional ray-based step assistance. Ground refresh must be called each simulation tick; complex ledges, moving platforms, and robust stair traversal across arbitrary geometry are not implemented.
- `Bone` / `Skeleton` / `SkeletalAnimator` support hierarchy animation, clip crossfades/events, and CPU skinning with four weights per vertex. GPU skinning, IK, and root motion are not implemented; CPU skinning updates geometry buffers each animator tick and does not use inverse-transpose normal transforms for non-uniform bone scales.
- `WaterSystem` CPU-deforms a tessellated surface and provides height queries; reflection/refraction, underwater rendering, and collision are not implemented. `SkySystem` draws a camera-following gradient dome and optional night stars; clouds and atmospheric scattering are not implemented.
- `FogSystem` applies camera-distance and height-dependent fog to regular mesh shading. Local and volumetric fog are not implemented.
- `createDecal()` clips a static mesh snapshot into a planar patch; it does not update when the target deforms or moves. `createText3D()` is updateable multiline canvas text on a plane, not extruded glyph geometry.
- Fixed, Spring, Slider, Cone, and axis-bounded Generic 6-DOF constraints are available experimentally. They use the existing iterative solver and have not been characterized as a production-grade constraint solver.
- `saveGame()` stores scene JSON, clock state, named GameObject transforms/tags/layers/enabled flags, rigid-body pose/velocities/sleep state, environment serialization, and terrain edit journals. `GameSaveStore` writes versioned JSON slots to an injected synchronous Storage-compatible adapter; storage quota and permissions remain the host application's responsibility. Restore matches GameObjects by name and does not recreate missing object/body definitions, arbitrary script/behavior state, or scene transitions. External assets that cannot be embedded remain unresolved.

## P1 Renderer Architecture の制限
- 実装済みバックエンドは **WebGL2 のみ**。WebGPU と Native GPU は未実装（予約）。`navigator.gpu` があっても WebGPU バックエンドとしては使えない。
- `auto` は実装済み・利用可能なバックエンドだけを選ぶ。WebGPU を WebGL2 で偽装しない。
- 実行中のバックエンド切り替えはできない（初期化時に 1 つ選ぶ）。
- 能力検出は環境依存で、実 GPU 性能や実機検証ではない。SwiftShader の limits は取得できるが性能値は実 GPU のものではない。
- リソース生成 API は初期化/フレーム外での利用を想定。描画ループ中の頻繁な生成は推奨しない。
- WebGPU 用の compute / storage buffer / render bundle は分類上 `enhanced` にあるが、WebGL2 では false。
- 実 GPU・Firefox・Safari・モバイルでのバックエンド検証は未実施。

## 3.0 ソース拡張の制限（Core Foundation・形式・応用 API）
- `ModuleManager` はホットリロード・サンドボックス分離・バージョン競合の自動解決をしない。組み込みサブシステムはファサード登録のみで、マネージャ経由で生成されるわけではない。
- `Engine.dispose()` は同期のまま。プラグインの非同期 `dispose` は `disposeAsync()` で待つ。
- glTF はメッシュ部分集合のみ: アニメーション、スキニング、モーフ、テクスチャ、sparse accessor、KHR 拡張は未対応。FBX は未対応。
- HDR は読み込みのみ。環境マップ（PMREM/IBL）への変換は未実装。
- `weldVertices` は属性が完全一致する頂点だけを統合する。頂点の属性レイアウト変更や最適化（頂点キャッシュ順序の並べ替え）はしない。
- IK は非一様スケールで近似。リミットはローカル XYZ オイラー角のクランプで、特異点付近は不安定。物理拘束と同時には解かない。GPU スキニングは未実装。
- SAP は `auto` では選ばれない（明示指定のみ）。毎ステップの整列は挿入ソートで、全物体が大きく動く場面では `hash` より遅くなり得る。
- オクルージョンカリングは透視カメラのみ。正投影・スキニング/モーフ変形物・カメラの後ろに跨る物は常に可視扱い。深度上界が AABB 最大距離なので大きなオクルーダほど控えめ。実 GPU での FPS 改善は未計測。
- 追加分のブラウザ確認は Playwright + Chromium（SwiftShader）の範囲に限る。実 GPU・Firefox・Safari・スマートフォンは未検証。

## 対応ブラウザ
- **必須**: WebGL 2（`canvas.getContext('webgl2')`）。`isSupported()` で判定できます。
- **動作確認済み**: Chromium（Playwright 同梱）+ SwiftShader（ソフトウェア描画）のみ。
- **未確認**: Chrome/Edge（GPU）、Firefox、Safari（15 以降は WebGL 2 対応のはず）、iOS/Android。これらは「動くはず」であって、確認したとは言えません。確認手順は [TESTING.md](TESTING.md)。
- 動かないもの: `file://` から開く ES モジュール、WebGL 2 非対応環境、Blob Worker を禁止する CSP 下での Worker 物理（メインスレッドへフォールバック）。

## 物理
- 球と軸平行箱のみ。**物体は回転しません**（箱は常に軸に揃う）。
- 箱の積み上げは安定しません（スリープ・接触の継続情報がないため揺れます）。球の山や、床・壁への衝突は用途に合います。
- `PhysicsWorld` には連続衝突判定（CCD）がありません。高速で薄い物体はすり抜けます。`maxSpeed`（既定 100）と固定ステップで緩和しているだけです。CCD は検出専用の `CollisionWorld` の球にだけあります。
- ジョイント・拘束・凸形状・トリガー専用形状は未実装。
- 反発係数は 2 物体の小さい方、摩擦は単純なクーロン近似です。
- 物理の `raycast` は O(N)（総当たり）です。
- Worker 版は 1 フレーム遅れます。物体の追加は非同期（Promise）です。
- セル幅を物体より小さくすると総当たりになり急に遅くなります（Node 実測: 1 万個でセル幅 0.45 → 約 600 ms/ステップ、0.6 → 約 3 ms。警告が出ます）。

## 描画
- 影は先頭の影つき方向光 1 灯のみ。透明物体と `alphaTest` 物体は影を落としません。影の範囲は固定半径（`shadow.extent`）で、広い世界ではカメラ追従またはカスケードが必要です。
- 透明なインスタンスはメッシュ全体で 1 回ソートされ、インスタンス間のソートはされません。
- `static` サブツリーの内側を `markDirty()` なしで書き換えても反映されません。
- 点光源は影を落としません。
- GPU 時間は `EXT_disjoint_timer_query_webgl2` が使える環境のみ。SwiftShader では値が出ますがソフトウェア描画の時間で、実 GPU の値ではありません。`gpuMs` は取得が数フレーム遅れて届きます。
- `gpuBytes` はエンジンが作った GPU リソースの概算で、ブラウザが実際に確保した量ではありません。

## シーン JSON
- 物理状態は含みません（`world.toJSON()` を別途）。URL 由来のテクスチャは保存できず白で置換し警告します。

## その他
- 1 つの canvas に同時に 1 エンジン。
- `position.set(x,y,z)` は TypedArray の `set` で意図通りに動きません。`setPosition()` を使ってください。
- ライセンス未設定。

## 1.1 追加分の制限（CollisionWorld ほか）
- `CollisionWorld` は**検出専用**です。位置補正・反発・摩擦は行いません（`PhysicsWorld` とは別物で、自動連携もしません）。
- 接触点は 1 点だけ（面と面の接触の複数点は出ません）。カプセル×箱の深い貫入では深さが最小とは限りません。
- CCD: `continuous` は球のみ。掃引の相手は「現在位置にある静止物」として扱い、相手も高速で動く場合の正確な衝突時刻は出ません。`teleport()` は掃引しません。
- ブロードフェーズは `hash` / `tree` / `brute`。`tree` は全員が動き続ける大群には遅い（10 万体で約 1.2 秒/step）。`auto` は作成時点の内容で 1 回だけ選びます。
- ハンドルの index 上限は 4,194,304（2^22）。世代が 2^30 に達したスロットは退役し再利用しません。
- パーティクルは CPU 更新。容量を超える発生は捨てられ `overflow` に数えられます。
- 差分転送はチャンク内の「最小〜最大の変更範囲」を 1 本の連続範囲で送ります。離れた 2 箇所だけ更新すると間も送ります。
- オクルージョンカリングはフックのみ。デバッグ描画は 2D オーバーレイで深度テストがなく、物体の裏の線も見えます。
- 音声・タッチ・ゲームパッドは実機確認をしていません（偽のオブジェクトによる単体テストのみ）。
- GPU 時間はこの環境では SwiftShader のものしか見ておらず、実 GPU での値は未測定です。


## 1.2 追加分の制限（RigidBodyWorld）
- `DistanceConstraint`, `BallSocketConstraint`, `HingeConstraint`, `FixedConstraint`, `SpringConstraint`, `SliderConstraint`, `ConeConstraint`, and `GenericConstraint` are implemented experimentally. Generic angular bounds use relative Euler angles and can be less stable near angle singularities. Constraint solving remains experimental; see [RIGID_BODY.md](RIGID_BODY.md).
- 転がり/ねじり摩擦は未実装。`contactAngularDamping`（既定 1.0）の近似で、球・カプセルは後期でも眠らない個体が残りうる。
- 重心オフセット・複合形状・メッシュ・凸包・ハイトフィールドは未対応。カプセル×箱は近似マニフォールド。
- CCD は芯球近似。回転による貫通・細長い箱の側面・同時 TOI は保証しない。
- 10,000 体の動的な剛体は Node(2コア Xeon) で 1 ステップ約 10〜100 ms で、60 fps に収まらない。眠れば大幅に軽くなる（箱の塔は全員睡眠で 0.002 ms）。
- 決定性は同一エンジン・環境・操作列のみ。ブラウザ/CPU 間の一致は保証しない。
- 力・トルクは毎ステップクリア。スリープ中は接触終了イベントが出ない。
- GPU 時間は測っていない（剛体は CPU のみ）。

## 1.3 追加分の制限（Game Runtime Core）
- `onPreload(ctx)` によるデータ/アセット先読みは実装済み。シーンオブジェクトを裏で作る完全なプリロード、レベルストリーミング、加算的シーン（複数同時実行）は未実装。通常の `load()` は切替前に旧シーンを解放する。
- ECS の親子ワールド行列は `World.getWorldMatrix()` で取得できる。任意のNode同期には `GameObjects.enableNodeHierarchySync()` を使う。同期対象はNode付きの非剛体親子のみで、Nodeのない中間Entityや剛体を通した階層変換、物理位置のローカル化は行わない。解除時はNodeのローカルTRSを保つため、ワールド位置が変わることがある。
- タグは 32 種まで、レイヤーは 32 まで。
- トリガー/接触のStayイベントを固定ステップごとに配送する。Sleeping中の通常剛体は最後に確認した接触ペアを使ってStayを続けるため、ナローフェーズで接触形状は再計算しない。Sleeping中に静的コライダー等を外部から動かした場合は、対象剛体を `wakeUp()` して再判定させる。センサーはスリープしない。
- `overlapAABB` / `overlapSphere` は剛体の AABB に基づく近似。厳密な形状判定ではない。
- 剛体付きエンティティのスケールは生成時に 1 回だけ Node へ反映（実行中のスケール変更は反映しない）。
- シーン解放は Node の GPU バッファを解放するため、ジオメトリを共有しているとシーン切替後の次の描画で再アップロードされる。
- ゲームパッド・タッチ・ポインターロックは実機/実ブラウザで未確認（偽の入力での単体テストと、実キーボードイベントの実ブラウザテストのみ）。仮想スティック等の UI は含まない。
- `getMemoryStats()` の JS ヒープは Chromium のみ（他では null）。
- ECS は規模によっては素のオブジェクト配列より遅い（10k/500k 体の実測は PERFORMANCE.md）。得意なのは増分クエリ・無効化・プール・ゼロアロケーション。
- 剛体 2,000 体を毎フレーム動かすヘッドレスのループは 1 フレーム約 19 ms（Node・2 コア）で 60fps の予算を超える。
- `saveGame()` / `loadGameSave()` は追加済みだが、任意の behavior/script 状態、音声再生状態、ネットワーク状態、UI 部品は保存しない。
- 検証環境は Chromium + SwiftShader のみ。Firefox / Safari / 実 GPU / スマートフォンは未検証。

## 1.4 追加分の制限（Open World Streaming）
- Terrain Worker と LOD 頂点ジオモーフィングは実装済み。Worker に自前の generator 関数は渡せず、GPU登録・物理タイル登録はメインスレッドに残る。ブラウザ性能優位は未検証。
- LOD クロスフェードは通常メッシュ用 `LODGroup` に実装済み。`InstancedMesh`・半透明材質・地形/植生の全描画物には適用されず、これらは切替時にポップする。
- **オクルージョンカリングは一般的には未実装**。実験的な地形の地平線判定のみ（既定 OFF、効果・誤判定の検証が不十分）。
- Fog / Sky / Water、影のカスケードは実装済み。水面反射/屈折、体積フォグ、雲・大気散乱、植生の風は未実装。
- Floating Origin は実装済み。既定では X/Z のみを移動し、独自に保持する絶対座標は `onShift` で更新する必要がある。実機描画精度は未検証。
- 高さ場: 静的専用・回転/スケールは無視（生成時の位置のみ）。箱は 8 つの角のみをサンプルするため、箱の辺の中央より高い突起には埋まり得る。高さ場同士・高さ場×平面の衝突は無し。
- 高さ場に孔（洞窟・トンネル）や複数層の地形は表現できない。
- 物理が登録されるのは `physicsRadius` 内のみ。それより遠い動的ボディは凍結（休眠）するため、**遠方で物理シミュレーションは進まない**（状態は保持され、近づくと再開する）。
- 休眠中の Entity は剛体を外すので、その間は接触・トリガーイベントが出ない。
- ストリーミング資源のメモリ量（`usedBytes`）は**見積り**。ブラウザの実 GPU メモリではない。`jsHeapMB` は Chromium / Node のみ、他は `null`。
- 検証環境は Node と Chromium + SwiftShader（ソフトウェア描画）のみ。**実 GPU、Firefox、Safari、スマートフォンでの FPS・メモリは未測定**。デモを 900×600 で動かすとソフトウェア描画で約 6 FPS になる（描画のコストでストリーミングとは別）。
- デモの操作はキーボード+マウスのみ。タッチ操作・ゲームパッドの専用 UI はない。
- 長時間（数時間）の連続走行テストは未実施。確認したのは Node での 200 km 相当の移動（ヒープ増加なし）とブラウザでの GPU 資源数の安定。

## 1.5 時点の制限・未実装・未検証（正直な一覧）
**未検証（環境がなく実施していない）**
- 実 GPU、Firefox、Safari（WebKit）、スマートフォン実機。ブラウザテストは Chromium + SwiftShader（ソフトウェア描画）のみ。Playwright の**モバイルエミュレーション**（画面サイズ・DPR・タッチ）は実施したが、実機の性能・メモリ・熱の検証ではない。
- **Worker のブラウザでの性能優位は未実証**（SwiftShader・2 コアでは描画が支配的でノイズが大きかった）。Node（`worker_threads`）ではメインスレッド負荷の低下を実測した。
- 数時間の連続稼働、メモリリークの長期検証（実施したのは約 25 km 相当の移動と 6 往復の GPU 資源数の安定確認まで）。
- 開発に使った BLOCKCRAFT など既存ゲームとの実統合は未実施。

**未実装 / 仕様上の制約**
- **Worker で動くのは地形生成（＋LOD メッシュ頂点の構築）のみ**。物理（`RigidBodyWorld`）、AI、描画は Worker 化していない。
- 自前の `generator` は Worker に渡せない（同期のみ）。
- Worker からメインへの転送でメインスレッドの `unpack`・GPU 登録・物理タイル登録は残る（これが「メイン側の負荷」の下限）。起動直後の数フレームは同期より遅いことがある。
- **ジオモーフ**は地形チャンクのみ。木・岩（InstancedMesh）は LOD 切り替え時にジオモーフもクロスフェードもしない（`propMaxLod` で粗い LOD では描かない）。
- **クロスフェード**は `LODGroup` の通常メッシュのみ。`InstancedMesh`・半透明マテリアルは非対応（即切り替え）。
- **CSM**: カスケード境界のブレンドなし、PCF は単一マップと同じ簡易版、カスケード数 ≤ 4。影の描画コストの実機計測は未実施。WebGL2 で配列深度テクスチャが作れない環境は単一シャドウマップに戻る。
- **Floating Origin**: 既定は X・Z のみ（Y は動かさない）。チャンクキーの限界 ±2,097 km（64 m チャンク）。自前に持つ座標は `onShift` で補正が必要。原点再配置のフレームは全ノードを走査する。
- **オクルージョンカリング**: 1.5 では新規実装していない（1.4 の実験的な地形用のみ、既定 OFF）。描画コール削減も新規の仕組みは追加していない（既存のチャンク単位フラスタムカリングと InstancedMesh による配置物のみ）。
- GPU 時間は `EXT_disjoint_timer_query_webgl2` が使える環境のみ（使えなければ `null`）。ソフトウェア描画での値は実 GPU の値ではない。
- ライト管理: 影つき方向光は先頭の 1 つのみ（従来どおり）。ライト数の上限や影距離の自動調整の新機能は追加していない（`shadow.distance` で手動指定）。
- `MainThreadMonitor` は `StreamingWorld` へ自動接続していない（自分のループで呼ぶ）。
