> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# BENCHMARK REPORT

## P5-F Fluid（CPU / Apple M2）

| Particles | Total ms | Density ms | Pressure ms | Neighbor ms | Integrate ms | Memory KB |
|---:|---:|---:|---:|---:|---:|---:|
| 1,000 | 2.99 | 1.57 | 0.01 | 0.05 | 2.52 | 44.9 |
| 5,000 | 15.45 | 7.82 | 0.05 | 0.20 | 11.45 | 224.6 |
| 10,000 | 48.01 | 14.28 | 0.10 | 0.51 | 22.58 | 449.2 |
| 50,000 | 56.32 | 27.91 | 0.04 | 1.70 | 25.98 | 2246.1 |

CPU SPH の 3 フレーム平均。**GPU ソルバは未実装**のため GPU の数値は無い。


## P5-D Soft Body（CPU / Apple M2）

| Segments | Nodes | Constraints | Step ms | Memory KB |
|---:|---:|---:|---:|---:|
| 10 | 121 | 600 | 0.808 | 18.4 |
| 20 | 441 | 2,400 | 1.366 | 70.2 |
| 32 | 1,089 | 6,144 | 3.522 | 176.9 |
| 45 | 2,116 | 12,150 | 6.898 | 346.9 |

CPU XPBD の 30 フレーム平均。**GPU ソルバは未実装**のため GPU の数値は無い。システム負荷で変動する。


## P5-C GPU Collision Detection（Apple M2 / Metal）

| Bodies | SAP ms | Hash ms | BVH ms | Pairs | Contacts | GPU BP ms | GPU pairs | overflow |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | 1.8 | 0.9 | 1.2 | 100 | 56 | 3.2 | 100 | 0 |
| 1,000 | 3.2 | 2.9 | 3.7 | 1,335 | 699 | 1.9 | 1,334 | 26 |
| 10,000 | 33.1 | 14.5 | 36.5 | 13,008 | 6,870 | 2.9 | 12,666 | 2,090 |
| 50,000 | 568 | 98.4 | 284.4 | 70,049 | 36,981 | 9.1 | 34,360 | 61,966 |

CPU は Hash が最速。GPU Broad Phase は 100 body では完全一致し、1K 以上は overflow のため CPU へフォールバックする。GPU の時間は encode + readback の CPU 壁時計で timestamp ではない。


## P5-B GPU Rigid Body（Apple M2 / Metal）

| Bodies | GPU Hybrid frame ms | GPU 積分 timestamp ms | GPU Solver ms | GPU readback ms | CPU frame ms | CPU Solver ms | Contacts | minY |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | 5.05 | 0.0082 | 0.5 | 2.7 | 0.45 | 0.3 | 0 | 0.984 |
| 1,000 | 5.20 | 0.0199 | 1.5 | 4.1 | 1.30 | 0.7 | 0 | 0.984 |
| 10,000 | 31.55 | 0.0286 | 21.0 | 5.1 | 20.80 | 14.7 | 0 | 0.984 |
| 50,000 | 282.9 | 0.2472 | 101.4 | 99.0 | 181.2 | 167.4 | 0 | 0.984 |

- GPU Hybrid は readback + CPU Solver のため **CPU より遅い**（この規模）。GPU 積分自体は 0.008〜0.247 ms。
- GPU timestamp は積分 Compute のみ。frame / solve / readback は CPU 計測で別物。
- 1,000,000 body・他 GPU・他 OS は未測定。SwiftShader は実 GPU と比較できない。


## P5-A の実測値（Physics Lab / E2E、Apple M2 / Metal）

| 項目 | 値 | 種別 |
|---|---|---|
| Body 数 | 512 | 条件 |
| State buffer | 98,400 bytes（512 × 192 + params 96） | 実測（構成値） |
| GPU step 時間 | 約 0.09 ms | timestamp（実測、単発・ばらつきあり） |
| CPU step 時間 | 約 0.1〜0.5 ms | CPU 計測 |
| 同期（timestamp readback） | 約 7〜9 ms | CPU 壁時計（統計 readback） |
| CPU/GPU 積分の最大誤差 | 7.15e-7（32 body × 10 step） | 実測 |

- GPU step は Compute の実 GPU 時間、同期時間は 16 bytes の readback 待ちで別物。
- 1 回の実行の値で、系統的な性能測定ではない。Frame time は vsync の影響を受ける。
- 512 body の小規模では GPU の固定オーバーヘッドが大きく、CPU が有利な場合がある。
- 1,000,000 body・他 GPU・他 OS は未測定。

## P4-D Advanced Rendering Final QA

集約: `ADVANCED_RENDERING_BENCHMARKS.md` / `GPU_BENCHMARKS.md`。
生データ: `bench/results/gpu-{particle,culling,skinning,occlusion,meshlets,driven}-metal.json`。

## 環境

Apple M2（10-core GPU）/ macOS 26.7.2 / Chromium headless（Playwright 1.65.2）/
WebGPU Metal `apple / metal-3`、timestamp-query 利用可。設定は各ベンチページと
`bench/` のランナーに記録。

## 結果サマリ（実測）

| 機能 | 規模 | CPU ms | GPU timestamp ms | 比較 |
|---|---:|---:|---:|---|
| Particle | 1,000 / 100,000 | 0.123 / 1.487 | 0.0057 / 0.107 | CPU は JS ミラー |
| Culling | 1,000 / 100,000 | 1.21 / 50.26 | 0.033 / 0.253 | GPU=CPU 可視数 |
| Skinning | 1,000 / 120,000 頂点 | 3.74 / 58.72 | 0.045 / 0.275 | Parity 1e-6 台 |
| Occlusion | 1,024 / 100,000 | 4.6 / 32.4 | HZB 0.060/0.054, cull 0.017/0.176 | CPU は同一 HZB で判定 |
| Meshlet | 1,061 / 16,928 | 3.2 / 21.8 | 0.047 / 0.151 | 通常描画 2.38/5.82 ms |
| GPU Driven | 1,000 / 100,000 Object | 33.1 / 1,039（CPU 生成） | 0.198 / 2.006 | 通常 Instanced 10.36/180.08 ms |

## 注意

- GPU timestamp は Compute の実 GPU 時間。CPU 値・GPU wall・Readback・Render は CPU 計測で別物。
- CPU 値はシステム負荷で変動する。同一実行内で比較する。
- Frame time は vsync 依存のため指標にしない。
- 1,000,000 規模、50K/100K Meshlet、他 GPU / OS / ブラウザは未測定。
- SwiftShader は実 GPU と比較できない（`adapterMode`）。
