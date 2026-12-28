> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# Open World Streaming API リファレンス（1.4）

## Runtime terrain editing (2.0 progress)

`world.editTerrain({x,z,radius,mode,strength,targetHeight})` modifies terrain vertices in loaded chunks. `mode` is `raise`, `lower`, or `flatten`; coordinates are render-space world coordinates. Loaded heightfield colliders are rebuilt, and the returned object reports changed vertex and chunk counts. The edit journal can be saved with `serializeTerrainEdits()` and restored with `restoreTerrainEdits(snapshot)`. Edits are replayed when later chunks are generated.

`StreamingWorld` は、プレイヤー位置に応じて地形チャンクを自動で読み込み・解放し、LOD・カリング・物理登録・Entity 管理・メモリ管理・計測をまとめて行う層です。既存の Game Runtime・描画器・剛体物理・ECS の上に載っており、**使わなければ既存機能には影響しません**。

## 1. 最小例

```js
const game = new MassiveEngine.Game({ canvas });
const world = game.createStreamingWorld({ chunkSize: 64, loadRadius: 4, unloadRadius: 6, maxLoadedChunks: 128 });
// 仕様書どおりの書き方も使えます（game.world は ECS の World なので、別名として用意）:
//   const world = game.world.createStreamingWorld({ ... });

game.onUpdate(() => {
  world.setCenter(player.position);   // [x,y,z] または (x,y,z)
  world.update();                     // 毎フレーム 1 回。時間予算内で少しずつ進める
});
const chunk = world.getChunkAt(x, z); // Chunk | null
game.start();
```

`autoUpdate: true` を渡すと Game の Update で自動的に `update()` が呼ばれます。`game` を渡さない（ヘッドレス）使い方もでき、その場合は描画・ECS・物理なしでデータ生成と読み込みだけが動きます（テスト・ベンチはこの形）。

## 2. 作成オプション `createStreamingWorld(options)`

| オプション | 既定 | 意味 |
|---|---|---|
| `chunkSize` | 64 | 1 チャンクの一辺（m） |
| `cells` | 32 | LOD0 の分割数（頂点は (cells+1)²） |
| `loadRadius` | 4 | 読み込む半径（チャンク単位） |
| `unloadRadius` | 6 | 解放する半径。`loadRadius` 以上が必須（差がヒステリシスになり、境界の出入りで読み込み・解放が連発しない） |
| `maxLoadedChunks` | 128 | 同時に読み込み済みにするチャンク数の上限（超えると遠い順に解放） |
| `physicsRadius` | 2 | 物理（高さ場・木・岩）を登録する半径 |
| `lodDistances` | `[80,160,260]`×`chunkSize/64` | LOD 切替距離（m）。レベル 0..3 |
| `lodHysteresis` | 0.12 | LOD 境界の±割合 |
| `lodMinDwellFrames` | 30 | LOD 切替後に再切替しない最小フレーム数 |
| `maxLodRebuildsPerFrame` | 2 | 1 フレームの LOD 再構築数の上限 |
| `propMaxLod` | 2 | これより粗い LOD のチャンクでは木・岩を描かない |
| `frameBudgetMs` | 4 | `update()` が使う時間予算（ms） |
| `maxConcurrentLoads` | 4 | 同時に進行する読み込みジョブ数 |
| `maxUnloadsPerFrame` / `maxPhysicsPerFrame` | 4 / 2 | 1 フレームの解放数・物理登録数 |
| `cacheChunks` / `cacheMB` | 64 / 48 | 解放したチャンクの CPU データのキャッシュ（LRU）。再訪時は生成を省略 |
| `memoryBudgetMB` | 256 | ストリーミング管理資源の見積り上限（段階的解放の基準） |
| `terrain` | `{}` | 地形生成オプション（下記） |
| `generator` | なし | 自前の生成器。`generateChunk(cx,cz,{chunkSize,cells})` を持つもの |
| `props` | true | 木・岩の散布と描画 |
| `culling` | true | チャンク単位のフラスタムカリング |
| `occlusion` | false | **実験的**な地形オクルージョン（§8） |
| `lookAhead` | 1.0 | 進行方向のチャンクを優先する度合い |
| `simulation` | `{nearRadius:1, midInterval:0.05, farInterval:0.25, dormantInterval:1.0}` | 距離別の更新間隔（秒） |
| `autoUpdate` | false | true なら Game の Update で自動 `update()` |
| `game` / `ecs` / `rigid` / `sceneRoot` / `camera` | Game から自動 | 個別に差し替え可能。省略した機能は無効 |

### 地形オプション `terrain: {…}`
`seed`（文字列/数値。同じ seed なら完全に同じ地形）、`heightScale`(70)、`frequency`(1/700)、`seaLevel`(0)、`octaves`(5)、`treeDensity`(1)、`rockDensity`(1)、`warp`(true)。

## 3. StreamingWorld のメソッド

| メソッド | 説明 |
|---|---|
| `setCenter(p)` / `setCenter(x,y,z)` | 中心（プレイヤー）位置。ここを基準に読み込み・解放・優先度が決まる |
| `update({budgetMs, dt, force})` | 毎フレーム 1 回。計画 → 読み込み → LOD → 物理登録 → 解放 → メモリ → カリング → Entity 更新を時間予算内で進める。`force:true` は位置が変わっていなくても再計画 |
| `flush()` | 予算なしで完了まで進める（起動時・テスト用。**ゲーム中は使わない**。メインスレッドを止める） |
| `isIdle()` / `whenIdle()` | 進行中の仕事が無いか / 無くなったら解決する Promise |
| `getChunkAt(x,z)` / `getChunk(cx,cz)` | `Chunk` または `null` |
| `loadedChunks()` | 読み込み済みチャンクの配列 |
| `isChunkLoaded(cx,cz)` | 読み込み完了か |
| `worldToChunk(x,z)` / `keyOf(cx,cz)` / `chunkDistance(c)` | 座標変換・キー・中心からの距離（チャンク単位） |
| `getHeightAt(x,z)` / `getNormalAt(x,z,out)` | 地形の高さ・法線。**読み込み済みなら描画メッシュ LOD0・物理と同一の値**。未読み込みでも生成関数から同じ値が返る |
| `isGroundReady(x,z)` | その場所に物理の地面があるか |
| `unloadChunk(c)` | 手動で解放 |
| `setCamera(camera)` / `updateVisibility()` | カリング用カメラ指定 / 手動でカリング再評価 |
| `setOcclusion(bool)` | 実験的オクルージョンの切替 |
| `getStats()` / `getMemoryStats()` | 計測値（§6） |
| `dispose()` | すべて解放（GPU・物理・Entity の登録解除）。Game 破棄時にも自動 |

### プロパティ
`terrain`（生成器）、`entities`（`ChunkEntityManager`）、`lod`（`LODManager`）、`scheduler`、`cache`、`memory`、`root`（Node のグループ）、`stats`。

### イベント（`world.on(name, fn)`）
`chunkQueued` / `chunkLoaded` / `chunkUnloaded` / `chunkCancelled` / `lodChanged` / `memoryPressure` / `chunkPhysics` / `entityMoved` / `entityState` / `error` / `dispose`。

## 4. Chunk

`chunk.cx, cz, key, state`（`CHUNK_STATE`: UNLOADED 0 / QUEUED 1 / LOADING 2 / LOADED 3）、`lod`、`visible`、`physicsActive`、`data`（`TerrainChunkData`: `heights` `normals` `colors` `materials` `trees` `rocks`）、`mesh`、`root`、`gpuBytes`、`cpuBytes`、`loadMs`。

## 5. Entity とチャンクの連携 `world.entities`

```js
const h = game.objects.npc({ position: [x, world.getHeightAt(x,z) + 1, z], ... });
world.entities.track(h, {
  freezeUntilGround: true,            // 地面が無いうちは落とさない
  dormantLogic(h, dt, game) { /* チャンク解放中も低頻度で動く処理（予定表など） */ },
  throttle: true                      // 遠いほど Behavior.onUpdate の頻度を下げる
});
world.entities.registerSpawner((chunk, world) => { /* チャンクが初めて読み込まれたときに 1 回だけ配置 */ });
world.entities.getState(h);           // 'active' | 'frozen' | 'dormant' | null
world.entities.untrack(h);
```

| 状態 | 条件 | 動作 |
|---|---|---|
| `active` | チャンクが読み込み済みで物理半径内 | 通常どおり物理・ロジックが動く |
| `frozen` | 読み込み済みだが物理半径の外／地面がまだ無い | 剛体だけを外し、位置・回転・速度を保持。見た目は残り、ロジックは低頻度 |
| `dormant` | チャンクが解放されている | 剛体を外し Node を隠す。**Entity 自体は削除しない**。`dormantLogic` のみ低頻度で動く |

プレイヤーが戻る・近づく・チャンクが読み込まれると、保持した状態（速度含む）から剛体を再生成して `active` に戻ります。Entity がチャンクの境界を越えて動くと所属チャンクが更新され `entityMoved` が発火します。NPC・動的オブジェクトを**消すことはありません**。

## 6. 計測 `world.getStats()`

| 項目 | 内容 |
|---|---|
| `chunks` | `loaded` `loading` `queued` `physics` `visible` `culled` `occluded` `cached` `effLoadRadius` |
| `lod.counts` | LOD ごとのチャンク数（`lod.switches` は切替回数、`lod.objectGroups` は個別メッシュ LOD の統計） |
| `render` | 描画された/カリングされたオブジェクト数、`drawCalls` `triangles` `gpuBytes` `geometries` `textures`（Engine がある時のみ。無ければ `null`） |
| `timings` | `genMs` `loadMs` `loadLatencyMs` `unloadMs` `physicsRegMs` `lodRebuildMs` `updateMs` `frameMs` 各 `{count,last,mean,median,p95,p99,max,min}` |
| `fps` / `frameP95Ms` / `cpuFrameMs` | Game のループがある場合のみ値あり（なければ `null`） |
| `counters` | `chunksLoaded` `chunksUnloaded` `loadsCancelled` `cacheHits` `cacheEvictions` `lodSwitches` ほか |
| `scheduler` | キュー数・進行数・キャンセル数・最大同時数 |
| `memory` | `stage`(0–3) `ratio` `usedBytes` `limitBytes` `cacheBytes` `jsHeapMB`(Chromium/Node のみ、他は `null`) `gpuBytes`（Engine がある時のみ） |
| `entities` | `tracked` `active` `frozen` `dormant` `moved` ほか |

取得できない値は 0 ではなく `null` を返します（「測れていない」と「ゼロ」を区別するため）。`usedBytes` は管理資源の**見積り**であり、ブラウザの実 GPU メモリではありません。

## 7. 設計メモ

### 7.1 チャンク境界のつなぎ目（シーム）
- 高さ・法線・色は**ワールド座標のノイズ**から計算し、チャンクの局所座標を使いません。隣接チャンクの境界頂点は同じ入力から同じ値になります。
- 法線は中心差分で、境界では隣のチャンクの外側 1 周ぶんの高さを使うため、陰影の継ぎ目が出ません（テストで高さ・法線・色の差が 0 であることを確認）。
- **LOD が隣と異なる場合**は頂点数が違うので亀裂が生じ得ます。各チャンクのメッシュの縁に**スカート**（下向きの垂れ壁）を付けて隠しています。スカートは見た目の対策で、物理には影響しません。
- 描画・衝突・高さ問い合わせは**同じ三角形分割（00–11 の対角）**を使うので、見た目と当たりのずれがありません。

### 7.2 LOD のちらつき対策（実装したもの）
1. ヒステリシス（`lodHysteresis`）　2. 切替後の最短保持（`lodMinDwellFrames`）　3. 新しい LOD を先に作ってから 1 回で差し替え　4. 法線・色は LOD0 の値を間引いて使い陰影を保つ　5. 1 フレームの再構築数を制限。
**未実装**: クロスフェード（距離ディザ）、ジオモーフィング。このエンジンのシェーダーに該当機能がないためです。LOD の切替は瞬時で、境界で「ポッピング」が見える場合があります。

### 7.3 非同期読み込み
- 読み込みは**ジェネレータ**で書かれ、`update()` の時間予算（`frameBudgetMs`）内で少しずつ進みます（協調的タイムスライス）。最大同時数は `maxConcurrentLoads`。
- 優先度は「中心からの距離 − 進行方向ボーナス」で、プレイヤーの足元のチャンクが最優先。範囲外になったジョブは途中でも**キャンセル**でき、`try/finally` で中間資源を解放します（GPU への登録は最後に一括で行うため、途中キャンセルで半端な状態が残りません）。
- Terrain Worker による組み込み地形生成とLOD頂点構築は追加済みです（詳細は [WORKER_TERRAIN.md](WORKER_TERRAIN.md)）。自前の generator 関数はWorkerへ転送できず、メインスレッドで実行されます。同期モードでは、1チャンクが時間予算を超えるとフレームも超過します。

### 7.4 メモリ
`MemoryBudget` が使用量見積りの比率で 4 段階に分けます。 0: 通常 → 1: キャッシュ縮小 → 2: 遠方チャンクの LOD を粗く固定・木岩を省く → 3: 読み込み半径を縮め遠いものから解放。下がるときはヒステリシスを置いて 1 段ずつ戻します。解放したチャンクの CPU データは LRU キャッシュに残り、戻ったときは再生成を省きます。

### 7.5 カリングと更新頻度
- カリングは `chunk.root.visible` を切り替える**描画だけ**の最適化です。ゲームロジック・物理・AI は止めません（Entity は距離に応じて更新頻度を下げるだけ）。
- 遠いチャンクの Entity は `simulation.midInterval` / `farInterval`、解放済みなら `dormantInterval` 秒ごとに更新します。

## 8. オクルージョンカリングの検討結果
- **採用していない（既定 OFF）**: ハードウェアオクルージョンクエリは WebGL2 の `ANY_SAMPLES_PASSED` で可能ですが、結果が 1〜数フレーム遅れて返り、ポッピングや再描画の複雑さが増します。ソフトウェアのラスタライズ（Hi-Z）は JS のメインスレッド負荷が大きく、Worker 化が前提です。
- **実装した実験機能**: `TerrainOcclusion`。カメラから各チャンクへの視線を地形の高さで簡易的にサンプリングし、尾根の裏のチャンクを非表示にします。`world.setOcclusion(true)` で有効。山が少ない地形では効果が小さく、**効果と誤判定（見えるものを消す）の検証は不十分**です。
- 結論: 地形が主体の現状では、フラスタム + 距離 + LOD で十分で、一般的なオクルージョンは費用対効果が低いと判断しました。**実測による裏付けはありません**。

## 9. 性能の実測値（Node・描画なし）
`bench/results/streaming-v1.4-node.json`（`npm run bench:streaming`、Node 22、2 コア相当）。**GPU 描画を含まず、実機ブラウザ・スマートフォンでは未測定**です。

| 項目 | 結果 |
|---|---|
| 初回読み込み（半径 4・52 チャンク・予算なし） | 合計 181 ms（1 チャンクあたり平均 3.5 ms、生成 P95 5.2 ms / 最大 27 ms） |
| 徒歩 8 m/s ×60 秒（update 1 回） | 平均 0.065 ms / P95 0.084 ms / 最大 8.7 ms、同時読み込み最大 2 |
| 高速移動 400 m/s ×20 秒 | update 平均 1.95 ms / P95 5.6 ms / 最大 10 ms、取り消し 1 回 |
| 200 km 長距離移動（20,000 ステップ） | 読み込み数 約 70 で一定、見積り 約 3 MB で一定、JS ヒープ 8.5〜8.6 MB で増加傾向なし |
| 地形上の剛体 300 個 | 1 ステップ平均 2.2 ms / P95 5.2 ms / 最大 23 ms（初期の接触で最大） |

ブラウザ（Chromium + SwiftShader=ソフトウェア描画、420×260）のデモ自動歩行: FPS 60、フレーム P95 約 20 ms、最大 約 30 ms（`tests/browser/report.json`）。**解像度を上げるとソフトウェア描画のため FPS は大きく下がります（900×600 で約 6 FPS）。これはストリーミングのコストではなく SwiftShader の描画コストです。実 GPU では未測定です。**
