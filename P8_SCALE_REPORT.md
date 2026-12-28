# P8 大規模検証レポート

最終更新: 2026-12-23（P8・最終段階）
目的: 「限界を実測で知る」。速く見せることではなく、測れた範囲と測れなかった範囲を正確に残す。

## 1. 環境

| 項目 | 値 |
|---|---|
| OS / CPU | macOS 26.7.2（25G332）/ Apple M2（arm64） |
| GPU / アダプタ | Apple M2 / WebGPU Metal（`apple` / `metal-3`、実 GPU） |
| ブラウザ | Playwright 1.65.2 の Chromium（headless、`--enable-unsafe-webgpu --use-angle=metal`） |
| Node.js | v24.21.0 |
| WebGPU limits | maxBufferSize / maxStorageBufferBindingSize = 4,294,967,292 B、maxComputeWorkgroupsPerDimension = 65,535 |
| 描画 API | 計測は WebGPU Compute（GPU SPH）。WebGL2 は COMPUTE 非対応のため対象外 |

他 GPU・他 OS・他ブラウザは **NOT VERIFIED**（この環境のみ）。

## 2. 方法と再実行手順

- 段階計測: `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-scale.js` → `tests/browser/report-scale.json`
- 1 時間連続稼働: `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-soak.mjs 3700` → `tests/browser/soak-log.json`
- どちらも Playwright + WebGPU（Metal）。`caffeinate` でスリープを防いで実行した。
- 共通条件: `smoothingRadius = 0.5`、粒子間隔 0.3、`substeps = 1`、`bucketCount = 131072`、`bucketCapacity = 64`、箱は粒子雲に合わせて拡大。ウォームアップ 5 ステップ後、10 ステップを 1 ステップずつ `queue.onSubmittedWorkDone()` で完了を待って計測（GPU 時間の timestamp query ではない）。
- 中央値・p95 は 10 ステップの分布から算出。fps は中央値の換算。

## 3. 段階計測（100K / 250K / 500K / 1M）

| 粒子数 | 到達 | 計測 step | 中央値 ms/step | p95 ms | 換算 fps | overflow セル | maxNeighbors | NaN/発散 | readback |
|---|---|---|---|---|---|---|---|---|---|
| 100K | 到達 | 10 | **9.1** | 9.8 | 109.9 | 0 | 27 | なし | 7.63 MB / 9.7 ms |
| 250K | 到達 | 10 | **49.4** | 50.3 | 20.2 | 859 | 136 | なし | 19.07 MB / 14.5 ms |
| 500K | 到達 | 10 | **165.3** | 180.7 | 6.0 | 5,312 | 192 | なし | 38.15 MB / 31.5 ms |
| 1M | 到達 | 10 | **791.7** | 810 | 1.3 | 35,222 | 222 | なし | 76.29 MB / 76.1 ms |

- 全 4 段階に到達した。OOM・デバイス喪失は無かった。
- **同一条件の 2 回の計測で差がある**（1 回目: 100K 8.2 / 250K 53.0 / 500K 219.7 / 1M 1,039.4 ms。2 回目＝上表・保存値: 9.1 / 49.4 / 165.3 / 791.7）。熱・他プロセスの影響を含むため、単一の値として扱わない。
- **overflow がある段階は「性能値のみ有効」。近傍バケット容量（64）を超えた粒子があり、密度は過小評価される。物理精度は保証しない。** 250K 以降は overflow が単調に増える。
- NaN/発散は各段階の終了時 readback で位置・速度の有限性を確認した範囲では無し。
- readback のコストは粒子数にほぼ比例（100K 9.2 ms → 1M 201.6 ms）。描画同期では毎フレーム行わない設計だが、この計測には含まれる（計測は step のみ、readback は別掲）。

### P2 の 100K 記録との比較

| 項目 | P2（2026-12-23 前半） | P8 | 条件差 |
|---|---|---|---|
| 100K GPU | 7.58 ms/step（131.9 fps） | 8.2 ms/step（122 fps） | P2 は箱 10×10 で高密度（overflow 74,767、maxNeighbors 262）。P8 は箱を粒子雲に合わせて拡大し低密度（overflow 0、maxNeighbors 27）。**同じ「100K」でも密度条件が違う** |
| 100K CPU | 110.1 ms/step（P2） | 409 ms/step（P8 1回目）/ 238.75 ms/step（P8 保存値） | 別セッション・別負荷・箱サイズ違い。ブラウザ内の 2 step 計測で分散が大きい。**単一の値として扱わない** |
| readback | 7.63 MB / 4.9 ms | 7.63 MB / 9.2 ms | 同サイズ、時間はセッション差 |

- GPU の 9.1 vs 7.58 ms は密度条件が違うため単純比較はできない。
- CPU は P2 と P8 で大きく異なる（110.1 / 238.75 / 409 ms/step）。同じマシンでも条件で変わるため、**単一の代表値にしない**。箱サイズ（境界ボリューム）が大きいほど遅くなる可能性があるが、これは計測からの推測で検証していない。

## 4. メモリ

| 粒子数 | JS ヒープ実測（MB, `performance.memory`） | GPU バッファ計算値（MB） | CPU 粒子バッファ計算値（MB） |
|---|---|---|---|
| 100K | 17.4 | 40.13 | 4.39 |
| 250K | 17.4 | 51.57 | 10.97 |
| 500K | 17.4 | 70.65 | 21.93 |
| 1M | 17.4 | 108.79 | 43.87 |

- **実測**: JS ヒープは Chromium の `performance.memory.usedJSHeapSize`。17.4 MB のまま増えていないが、これは **JS オブジェクトのみ**で、TypedArray のバッキングストア（external memory）は含まれない。
- **計算値**: GPU バッファは `GPUSPHFluid.bytes`（粒子 N×80 B + セル + エントリ 33.5 MB + 定数）の合計。ドライバが実際に確保した量の実測ではない。CPU 粒子バッファは `FluidWorld.memoryBytes` の算出値。
- **NOT VERIFIED**: GPU の実確保バイト、ブラウザプロセスの RSS、external memory。WebGPU は確保量を公開しない。
- 傾向: GPU バッファは 100K あたり約 **7.6 MB** 増（大半は粒子 N×80 B = 8 MB/100K）。CPU 粒子バッファは 100K あたり約 **4.4 MB** 増。JS ヒープの増加は観測されていない。

## 5. 1 時間連続稼働（100K）

| 項目 | 結果 |
|---|---|
| 開始 / 終了（UTC） | 2026-12-23T12:27:17.336Z / 2026-12-23T13:29:26.879Z |
| 実稼働時間 | **3,730 秒**（60 サンプル、1 分ごと）→ 3,600 秒以上を達成 |
| クラッシュ・デバイス喪失 | なし（ページエラー 0） |
| NaN / 発散 | なし（毎分の readback で位置・速度の有限性を確認） |
| JS ヒープ（実測） | 開始 18.4 MB → 中間 17.4 MB → 終了 17.4 MB（増加なし・リーク疑いなし） |
| overflow | あり（99,744 セル。時間とともに堆積した粒子がバケット容量を超える。密度は過小評価） |
| ms/step 中央値（全 60 分） | 5.313 ms/step（最小 3.091、最大 9.844、換算約 188 fps 相当） |
| 最初の 10 分の中央値 | 6.992 ms/step |
| 最後の 10 分の中央値 | 9.098 ms/step |
| 性能劣化の判定 | **あり（既定の基準: 最後が最初の 1.25 倍超）**。ただし生ログでは分 47〜57 に 7.6〜9.8 ms の遅い区間があり、分 58〜60 は 3.96〜5.37 ms へ戻った。**熱による劣化とは断定できない**（システム負荷等の可能性） |

- 生ログ: `tests/browser/soak-log.json`（1 分ごとの `steps` / `wallMs` / `msPerStep` / `fps` / `heapMB` / `overflowCells` / `finite` / `maxSpeed`）。
- 判定は「クラッシュなし・NaN なし・JS ヒープの単調増加なし」が明確で、「性能劣化」は基準上は該当するが原因は未確定（熱か負荷かを切り分けていない）。
- 連続稼働中の overflow は `stepAsync` の CPU フォールバックを通らない（生の `gpu.step` を回す計測のため）。物理精度の評価には使わない。

## 6. 律速の考察（実測と推測を分ける）

**実測から言えること**
- GPU SPH の 1 step は 100K 9.1 ms → 1M 791.7 ms で、粒子数 10 倍に対して約 87 倍。線形より悪い（近傍数とバケット衝突の増加、メモリ帯域の影響）。
- readback は 100K 9.7 ms → 1M 76.1 ms。毎フレーム readback すると step と同程度かそれ以上のコストになる。
- overflow は密度が上がるほど増える。1M では 35,117 セルが容量超過。

**推測（未検証）**
- 1M の 1 fps は主に近傍探索の総当たり（27 セル × バケット容量）と GPU メモリ帯域が律速と考えるが、プロファイルは取っていない。
- 実際のオープンワールドでは、流体の粒子数を増やすよりも、描画（インスタンシング・カリング）と readback の削減が先に効く可能性がある。これは計測ではなく推測。

## 7. 限界

- 実 GPU は Apple M2 / Metal のみ。他 GPU・OS・ブラウザは NOT VERIFIED。
- 1M は「動いた」が、overflow により物理精度は保証しない。
- GPU メモリの実測は取得できない（計算値のみ）。
- 計測は 10 ステップと短く、p95 は粗い。熱や他プロセスの影響を含む。
