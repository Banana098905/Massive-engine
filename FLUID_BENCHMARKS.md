> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# FLUID BENCHMARKS（P5-F）

結果: `bench/results/fluid-cpu.json`
実行: `node bench/fluid-bench.mjs`（ブラウザ不要・CPU のみ）

## 環境

macOS 26.7.2 / Apple M2（10-core GPU）/ Node.js v24.21.0。

## 条件

- 格子配置、`smoothingRadius = 0.5`、1 substep、1 iteration、box 境界。
- 3 フレーム平均（warmup 後）。
- **GPU ソルバは未実装のため GPU の数値は存在しない**。

## 結果

| Particles | Total ms | Density ms | Pressure ms | Neighbor ms | Integrate ms | Avg density | Avg neighbors | Memory KB |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1,000 | 2.99 | 1.57 | 0.01 | 0.05 | 2.52 | 28.23 | 60.4 | 44.9 |
| 5,000 | 15.45 | 7.82 | 0.05 | 0.20 | 11.45 | 27.91 | 61.0 | 224.6 |
| 10,000 | 48.01 | 14.28 | 0.10 | 0.51 | 22.58 | 34.91 | 63.5 | 449.2 |
| 50,000 | 56.32 | 27.91 | 0.04 | 1.70 | 25.98 | 34.68 | 63.9 | 2246.1 |

- 平均近傍数が上限 64 に近く、密度が過小評価されている（`maxNeighbors` の制限）。
- CPU の単一実行値で、システム負荷により変動する。
- 100,000 粒子は未測定。GPU との比較データは無い（未実装）。
