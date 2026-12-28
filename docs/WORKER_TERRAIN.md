> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# Terrain Generation Worker System（1.5）

地形チャンクの生成（高さ・法線・色・LOD メッシュ頂点・配置物）を **Web Worker で並列に**行い、メインスレッドを「結果の受け取りと GPU 登録」だけにします。
`StreamingWorld` が自動で使うので、通常は `workers` オプションを指定するだけです。

```js
const world = game.createStreamingWorld({
  chunkSize: 64, loadRadius: 5, unloadRadius: 7,
  terrain: { seed: 'my-world' },
  workers: 'auto',          // 既定。Web Worker がある環境（ブラウザ）だけ使う。true / 数値(Worker 数) / false(同期)
});
```

## 設計（何をどこで行うか）

| 段階 | 場所 | 内容 |
|---|---|---|
| 1. 生成 | Worker | シードから高さ・法線・色・マテリアル ID・木/岩の配置を計算（`runTerrainJob`） |
| 2. メッシュ構築 | Worker | LOD 別の頂点/インデックス配列・ジオモーフ用データを TypedArray に詰める |
| 3. 転送 | Transferable | `ArrayBuffer` を **コピーせず所有権移動**（`transferredBytes` で転送量を計測） |
| 4. 受け取り・検証 | メイン | `unpackJobResult` で配列を復元、`HeightfieldData` の整合性検査 |
| 5. GPU 登録 | メイン | `Geometry` 作成、`renderer.uploadGeometry` で事前アップロード（`gpuPreupload`）、物理タイル登録 |

生成関数 `runTerrainJob` は **Worker とメインスレッドで同一の純関数**です。同じシード・同じチャンクなら **ビット単位で同じ結果**になります（テストで Float32 配列を厳密比較）。

## 並列・優先度・キャンセル
- Worker 数: 既定は `min(4, hardwareConcurrency - 1)`（最低 1）。Node では 2。`workers: N` / `workerCount` で上限を指定。1 Worker につき同時に 1 ジョブ（キューはメイン側にあり、優先度順）。
- 優先度: 足元・進行方向のチャンクが先（`StreamingWorld` が距離と速度から計算）。`pool.reprioritize()` で待機中を付け直し。
- キャンセル: 待機中は即キューから削除。実行中のジョブは**結果を捨てる**（Worker 自体は止めない。完了後は次のジョブへ）。`stats.cancelled` / `discarded` で観測できます。

## 異常系（実装済み・テスト済み）
| 状況 | 動作 |
|---|---|
| Worker が異常終了（未捕捉例外・onerror） | Worker を再起動し、実行中だったジョブを再投入（`maxRetries` = 2） |
| 応答なし（既定 15 秒、`workerTimeoutMs`） | タイムアウト検出 → 再起動 → 再投入 |
| 再起動が `maxRestarts`（8）を超える／Worker を作れない（CSP など） | プールを **無効化** し、`StreamingWorld` は**同期生成へ自動フォールバック**（`workerFallback` イベント 1 回、`workerMode = 'sync-fallback'`） |
| 生成中の例外 | チャンク単位で失敗扱い（指数バックオフで再試行）。世界全体は止まらない |
| Worker が存在しない環境 | 初めから同期（`workers:'auto'`）。`workers:false` で明示的に同期 |
| 自前の `generator` を渡した | Worker へ関数を渡せないため同期のまま |

## API（`TerrainWorkerPool`：単体でも使えます）
```js
import { TerrainWorkerPool } from './massive-engine.esm.js';
const pool = new TerrainWorkerPool({ terrain: { seed: 'x' }, workers: 3 });
const task = pool.submit({ cx: 0, cz: 0, chunkSize: 64, cells: 32, steps: [1,2,4,8] }, /*priority*/ 0);   // task.state: queued → running → done | failed | cancelled
pool.cancel(task); pool.reprioritize(t => 距離(t)); pool.cancelAll(); pool.dispose();
pool.stats   // submitted/completed/failed/cancelled/discarded/crashes/restarts/timeouts/retried/peakBusy/workerGenMs/workerMeshMs/roundTripMs/transferredBytes
```
`world.getWorkerStats()` は `mode`・`size`・`busy`・`queued` と上記 `stats` を返します。

## 注意（正直な制約）
- Worker の効果は **メインスレッドの生成コストが大きいとき（高速移動・大半径）** に出ます。徒歩速度では差はほぼありません。実測は `docs/PERFORMANCE.md` を参照。
- Worker 起動と転送にコストがあります。`pool.prewarm()`（`StreamingWorld` が自動実行）で初回の遅延を減らしていますが、起動直後の数フレームは同期より遅いことがあります。
- 実ブラウザの Web Worker は Chromium でのみ検証しました（Firefox / Safari は未実施）。
- Worker の本体は `dist` に埋め込まれ、`Blob` URL から起動します。CSP が `worker-src blob:` を禁止するサイトでは起動に失敗し、自動で同期へフォールバックします。
