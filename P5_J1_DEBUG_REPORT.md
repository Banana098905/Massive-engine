> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# P5-J1 DEBUG REPORT（GPU SPH Neighbor Search）

## 1. 症状
- `maxNeighbors = 0`, `overflow = 0`。
- GPU と CPU の密度・位置が一致しない。

## 2. 調査と切り分け
GPU の中間 Buffer を読み戻す `GPUSPHFluid.readDiagnostics()` を追加して確認した。

- Params: `h = 0.5`, `h2 = 0.25`, `poly6K = 802.14`, `particleCount = 200`,
  `bucketCount = 4096`, `bucketCapacity = 64` … **正しい**。
- `cellCounts`: 合計 0、非ゼロセル 0 … **buildCells が実行されていない**。
- `stats`: overflow / neighbors とも 0。

切り分けの結果、エラーは「近傍探索の式」ではなく **Compute Pass が 1 つも実行されていない**こと。

## 3. 根本原因
`forces` エントリポイントは WGSL 上で `stats` を静的に参照しないため、auto layout には
binding 0〜3 しか含まれない。ところが JS 側は `forces` の BindGroup に binding 4（stats）も
渡していた。これが WebGPU の検証エラーになり、**その CommandBuffer 全体が無効化**されて
buildCells / density / forces / integrate のすべてが実行されなかった。

- 統計値 0 は「統計 readback の不具合」ではなく「全パス未実行」の結果だった。
- 近傍探索そのものの数式・セル計算・Hash は正しかった。

## 4. 修正
`src/fluid-gpu.js`:
- `forces` の BindGroup を binding 0〜3 のみに修正。
- `readDiagnostics()` を追加（開発用。params / cellCounts / stats の読み戻し）。

これ以外の WGSL、Buffer レイアウト、Hash、Pass 順序は変更していない。

## 5. 修正後の実測（Apple M2 / Metal）
| 項目 | 値 |
|---|---|
| Particle Count | 200 |
| Non-zero Cells | 50 |
| Max Cell Occupancy | 8 |
| Cell Entry 合計 | 200（全粒子） |
| Average Neighbors | 12.47 |
| Maximum Neighbors | 19 |
| Neighbor Overflow | 0 |
| GPU vs CPU 最大位置誤差 | **0.0007** |

## 6. Overflow 検証
`bucketCount=16`, `bucketCapacity=1`, 128 粒子を密集配置:
- overflow **127** を検出
- GPU Solver を採用せず CPU で再実行
- `effectiveMode = 'cpu'`、理由 `neighbor bucket overflow`
- NaN / Infinity なし

## 7. テスト
- GPU E2E: **3 / 3 PASS**（GPU vs CPU、Overflow → CPU フォールバック、Compute 非対応フォールバック）。
- 単体: **529 / 529 PASS**。

## 8. 残る制限
- 要求された全 E2E（各 Pass 単独、Buffer Resize、長時間安定性、100K ベンチ）は未実施。
- GPU / CPU の性能比較は未測定。
- Surface Reconstruction、Fluid × Rigid 双方向連成、Lab の GPU トグルは未実装。
- P5-E はこの環境に存在せず、P5-I をベースにしている。
- Device Lost 自動復帰、間接 Dispatch、他 GPU / OS / ブラウザ / モバイルは未検証。
- MASSIVE ENGINE STUDIO の実体がリポジトリに無く未検証。
