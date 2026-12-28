> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# SOFT BODY BENCHMARKS（P5-D）

結果: `bench/results/soft-body-cpu.json`
実行: `node bench/soft-body-bench.mjs`（ブラウザ不要。CPU のみ）

## 環境

macOS 26.7.2 / Apple M2（10-core GPU）/ Node.js v24.21.0。

## 条件

- 布グリッド（`Geometry.plane`）、2 頂点を pin。
- XPBD 8 iterations / 2 substeps、30 フレーム平均。
- **GPU ソルバは未実装のため CPU のみ**。GPU の数値は存在しない。

## 結果

| Segments | Nodes | Constraints | Step ms | Memory KB |
|---:|---:|---:|---:|---:|
| 10 | 121 | 600 | 0.808 | 18.4 |
| 20 | 441 | 2,400 | 1.366 | 70.2 |
| 32 | 1,089 | 6,144 | 3.522 | 176.9 |
| 45 | 2,116 | 12,150 | 6.898 | 346.9 |

- ノード・拘束数にほぼ比例して増加する。
- これは単一実行の CPU 計測で、システム負荷により変動する。
- WebGPU Compute による高速化は��実装で、比較データは無い。
