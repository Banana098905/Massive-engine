> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU COLLISION BENCHMARKS（P5-C）

結果: `bench/results/gpu-collision-metal.json`
実行: `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-collision-bench.mjs`

## 1. 環境

macOS 26.7.2 / Apple M2（10-core GPU）/ Chromium headless（Playwright 1.65.2）/
WebGPU Metal `apple / metal-3`。

## 2. 条件

- 一様ランダム配置（立方体）、球 radius 0.5、同じ初期状態を各方式の前に復元。
- SAP / Hash / BVH は CPU の Broad+Narrow+Solver 時間。
- GPU Broad Phase は encode + submit + pair readback の CPU 壁時計（timestamp ではない）。
- Narrow Phase / Solver は全方式で CPU 共通。

## 3. 結果

| Bodies | SAP ms | Hash ms | BVH ms | Candidate pairs | Contacts | GPU BP ms | GPU pairs | GPU overflow |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | 1.8 | 0.9 | 1.2 | 100 | 56 | 3.2 | 100 | 0 |
| 1,000 | 3.2 | 2.9 | 3.7 | 1,335 | 699 | 1.9 | 1,334 | 26 |
| 10,000 | 33.1 | 14.5 | 36.5 | 13,008 | 6,870 | 2.9 | 12,666 | 2,090 |
| 50,000 | 568 | 98.4 | 284.4 | 70,049 | 36,981 | 9.1 | 34,360 | 61,966 |

メモリ（World buffers）: 0.0 / 0.2 / 1.8 / 9.2 MB。GPU Broad Phase のバッファは別途。

## 4. 解釈

- CPU では Spatial Hash が最も速い（50K で 98 ms、SAP 568 ms、BVH 284 ms）。
- GPU Broad Phase は 100 body（overflow 0）では正しい完全なペアを返す。
- 1,000 body 以上ではバケット容量不足で **overflow** した。その場合 World は CPU Broad Phase へ
  フォールバックするため、GPU pairs は完全な結果としては使わない。
- GPU Broad Phase 自体は 50K で 9.1 ms と高速だが、この密度では overflow のため実運用では CPU に戻る。
- 100 万 body・他 GPU・他 OS は未測定。
