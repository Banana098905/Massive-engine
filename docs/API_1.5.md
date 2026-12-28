> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# API 仕様（1.5 で追加・変更されたもの）

1.4.0 の API はすべてそのまま使えます（互換性は [MIGRATION.md](MIGRATION.md)）。ここには **1.5 で増えたものだけ**を載せます。既存 API は [API.md](API.md) / [GAME_API.md](GAME_API.md) / [STREAMING_API.md](STREAMING_API.md) / [RIGID_BODY.md](RIGID_BODY.md)。

## 1. `StreamingWorld` の新オプション（`game.createStreamingWorld(opts)`）

| オプション | 既定 | 説明 |
|---|---|---|
| `workers` | `'auto'` | 地形生成 Worker。`'auto'` = Web Worker がある環境（ブラウザ）のみ使用／`true`・数値 = 使う（数値は Worker 数）／`false` = 同期。**Node では明示が必要**。自前の `generator` を渡すと常に同期 |
| `workerCount` | 0（自動） | Worker 数の上限（`workers` が数値ならそちらが優先） |
| `workerTimeoutMs` | 15000 | 応答なし検出の時間 |
| `workerFactory` | `null` | `() => Worker 互換`。テスト・独自 Worker 用 |
| `origin` | `null` | `FloatingOrigin`。`Game` に `origin` があれば自動で使う |
| `geomorph` | `true` | LOD 切り替えの頂点ジオモーフィング（シェーダ側で補間） |
| `gpuPreupload` | `true` | 読み込み完了時に `renderer.uploadGeometry` で GPU へ事前アップロード（描画時の初回アップロードでの引っかかりを避ける） |
| `castShadow` | `false` | 地形チャンクと木・岩が影を**落とす**（地形は従来から影を**受ける**）。影つき方向光（`cascades` 含む）で影を出したいときに `true`。影パスの描画コストが増える |
| `lookAhead` | `1.0` | 進行方向の先読み量（0 で無効 = 1.4.0 相当）。速いほど前方へ広げ、後方を狭める。メモリ逼迫（段階 2 以上）では自動で止まる |
| `lodSpeedFactor` / `lodSpeedRef` | `0.5` / `40` | カメラ速度（m/s）が `lodSpeedRef` に近いほど LOD 距離を縮める（最大 `lodSpeedFactor` 割）。0 で無効 |
| `neighborLodLimit` | `true` | 隣り合うチャンクの LOD 差を 1 以内に抑える（継ぎ目のずれ防止） |
| `lodMinDwellFrames` | 30 | LOD を切り替えた後の最短保持フレーム（ちらつき防止） |
| `maxLodRebuildsPerFrame` | 2 | 1 フレームあたりの LOD メッシュ作り直し上限 |

### 座標系（Floating Origin 使用時）
`setCenter` / `getHeightAt` / `getNormalAt` / `getChunkAt` / `isGroundReady` / `worldToChunk` などの **x, z は描画座標**。チャンク座標（`cx, cz`）・キャッシュ・生成は**絶対座標**基準です。`world.originX / originZ` で現在の原点を取得できます。

### 追加メソッド・プロパティ
| 名前 | 説明 |
|---|---|
| `flush(maxRounds = 64)` | 待ち行列を**同期で**全部処理する（ロード画面用。Worker 使用中でも同期生成に切り替えて完了させ、終了後は Worker へ戻る） |
| `getWorkerStats()` | `{ mode, size, busy, queued, available, disabled, reason, submitted, completed, failed, cancelled, discarded, crashes, restarts, timeouts, retried, peakBusy, workerGenMs, workerMeshMs, roundTripMs, transferredBytes }`（Worker なしなら `{ mode, size: 0 }`） |
| `workerMode` | `'worker'` / `'sync'` / `'sync-fallback'`（Worker を使えなくなって同期へ切り替えた） |
| `aheadChunks` | 現在の先読み量（チャンク数） |
| `lodScale` | 速度連動で縮められた LOD 距離の倍率 |
| `pool` | 内部の `TerrainWorkerPool`（テスト用の `debugCrash(i)` / `debugHang(i)` を含む） |

### 追加イベント
`workerFallback { reason }`（1 回だけ）／`originShift { origin }`／`chunkFailed { chunk, error, retryInMs }`（失敗チャンクは指数バックオフで再試行。世界は止まらない）。

### `getStats()` の追加項目
`workers`（= `getWorkerStats()`）、`origin`（`{x,y,z,shifts}` または `null`）、`timings.*`（生成・読み込み・解放・物理登録・LOD 再構築の平均/P95/最大）、`counters.workerChunks / syncChunks / workerFallbacks / loadFailures ほか`。取得できない値は `null`。

## 2. `FloatingOrigin`
詳細は [FLOATING_ORIGIN.md](FLOATING_ORIGIN.md)。`new FloatingOrigin({threshold, snap, axes})`、`update(x,y,z)`、`shift(dx,dy,dz)`、`toWorld` / `toRender`、`onShift(fn)`、`registerNode(node)`、`serialize()` / `restore()`、`attachGame(game, opts)`、`dispose()`、プロパティ `x, y, z, shifts`。

## 3. `RigidBodyWorld.shiftOrigin(dx, dy, dz)`
剛体の位置・前回位置・平面・接触点を `-d` だけずらし、ブロードフェーズを作り直します。**速度・接触・スリープ状態は保持**されます。通常は `FloatingOrigin.attachGame` が自動で呼びます。

## 4. `TerrainWorkerPool` / `runTerrainJob` / `packJobResult` / `unpackJobResult`
詳細は [WORKER_TERRAIN.md](WORKER_TERRAIN.md)。`pool.submit(job, priority)` → `task`（`state`: `queued|running|done|failed|cancelled`、`result`、`error`）、`cancel(task)`、`cancelAll()`、`reprioritize(fn)`、`prewarm()`、`dispose()`。`TerrainChunkData.fromArrays(cx, cz, chunkSize, cells, arrays)` は Worker 結果から（検証つきで）チャンクデータを組み立てます。

## 5. LOD
- **ジオモーフィング**: 頂点属性 `a_morph`（1 段粗い LOD の三角形で補間した高さの差）をシェーダで `smoothstep(距離)` により 0→1。切り替え距離（ヒステリシス込み）で完全に粗い形になるため、切り替え時に形が飛びません。スカートは保険として残っています。`Geometry.morph` 属性と、メッシュに設定する `morphRange`（ジオモーフを始める/終える距離）をレンダラが読みます。
- **クロスフェード**（`LODGroup`）: `new LODGroup(mesh, levels, { crossfadeFrames: 12 })`。切り替え中は旧メッシュ（フェードアウト）と新メッシュ（フェードイン）を**互いに補完する 4×4 ベイヤーディザ**で重ねて描く（半透明合成ではないので並べ替え不要）。メッシュの `fade` プロパティ（0〜1。`null`/未設定で無効。`LODGroup` が自動設定）。`InstancedMesh` と半透明マテリアルは非対応。
- 距離はカメラ速度・`lodBias` で調整。LOD は描画だけに影響し、**コリジョン（高さ場）は常に最高精細**のまま（ゲームプレイに影響しない）。

## 6. 影（Cascaded Shadow Maps）
`DirectionalLight.shadow` に `cascades`（1〜4。2 以上で CSM）、`distance`（影を描く最大距離。既定 `extent × 1.5`）、`cascadeSplits`（各カスケードの遠端距離。既定は二乗配分）を追加。
```js
const sun = engine._defaultLights[1];   // または自分で作った DirectionalLight（castShadow: true）
sun.shadow.cascades = 3; sun.shadow.distance = 300;
```
`DEPTH_COMPONENT24` の `TEXTURE_2D_ARRAY` に各カスケードを描き、カスケード間は距離で選択（テクセルスナップで揺れを抑制）。WebGL2 で配列テクスチャが作れない場合は**単一シャドウマップへ自動フォールバック**。`getStats().shadowCascades` が実際に使われた数（影なしは 0）。**カスケード境界のブレンドはしていません**（境界で影の解像度が変わります）。

## 7. ユーティリティ
- `ArrayPool({maxBytes})`: `acquire(Type, length)` / `release(arr)` / `clear()` / `stats`。TypedArray の再利用（上限を超えて保持しない）。
- `ObjectPool(create, reset, {max})`: `acquire()` / `release(o)`。
- `MainThreadMonitor({windowSize, longFrameMs, hitchMs})`: `frame()` / `begin()` / `end()` / `getStats()`（フレーム間隔・CPU 区間・長フレーム/ヒッチ数。Long Tasks API があれば併用）。**GPU 時間ではありません**。`StreamingWorld` に自動接続はされていないので、自分のループで呼んでください。

## 8. その他
- `Game` に `origin` オプション（`true` または `{threshold, snap}` で自動作成して接続）/プロパティ（後から `new FloatingOrigin().attachGame(game)` でも可。`dispose()` で解除）。`Engine.getStats()` に `shadowCascades`。
- `renderer.uploadGeometry(geometry)`: GPU へ先に上げる（失敗時 `false`）。
- 描画の可視判定フック `renderer.visibilityFilter(mesh, camera)`（1.4 から）はそのまま。オクルージョンカリングは 1.5 でも**実験的な地形用のみ**（既定 OFF）。
