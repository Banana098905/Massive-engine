> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# SPATIAL HASH GRID（P5-C）

## 1. CPU（`hashPairs`）

- セルサイズ: 指定値、または body の平均半径 × 2。
- 各 body の AABB が重なるセルへ登録（セル数 > 64 の body は oversized として全 body と比較）。
- セル内の組合せを AABB で検査。
- セルキーは `(x*73856093) ^ (y*19349663) ^ (z*83492791)` の数値ハッシュ（衝突は候補が増えるだけ）。
- 出力を `pairKey` で dedupe。

## 2. GPU（`buildCells` / `generatePairs`）

- バケット数 4096、容量 32（既定）。
- 各 body のセルを `atomicAdd(&cellCounts[h], 1)` で登録。
- ペアの所有者セル方式で重複を除去。
- overflow は安全側に倒して CPU へフォールバック。

## 3. 選択の目安

実測（`GPU_COLLISION_BENCHMARKS.md`）では、この一様ランダム分布では CPU Hash が SAP / BVH より速い。
AUTO は 256 body 未満を SAP、以上を Hash にするヒューリスティック。

## 4. 制限

- セルサイズに敏感。極端に大きい body は oversized 扱い。
- GPU は固定容量で、密集時は overflow。
- GPU ハッシュの衝突は候補を増やすが、所有者セルで最終的な重複は除去される。
