> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU BROAD PHASE（P5-C）

対象: `broadphasePairs()`（CPU）、`GPUComputeBroadphase`（GPU）、`src/gpu-broadphase-shaders.js`。

## 1. 方式

| 方式 | 実装 | 特徴 |
|---|---|---|
| Sweep and Prune（SAP） | ✅ | min.x でソートして走査。小規模で安定 |
| Spatial Hash Grid | ✅ | セルに登録しセル内組合せ。大規模・一様分布で速い |
| BVH | ✅ | 中央値分割の AABB 木を構築し各 body をクエリ |
| AUTO | ✅ | 256 body 未満は SAP、以上は Hash（ヒューリスティック） |
| GPU Spatial Hash | ✅（WebGPU） | buildCells + generatePairs |

## 2. 共通仕様

- AABB 交差で候補を生成。
- `pairKey` で重複を除去（出力に重複ペアは無い）。
- Layer / Mask / Static-Static のフィルタは Narrow Phase の前段で適用。
- 各方式は同じ AABB ペア集合を含む（Hash はハッシュ衝突で余分な候補を出し得るが漏れない）。
- 単体テストで SAP = BVH、SAP ⊆ Hash を確認。

## 3. GPU Spatial Hash

1. CPU が `cellCounts` / `pairCount` / `stats` をゼロクリア（小さな書き込み）。
2. `buildCells`: body の AABB が重なるセルを `hashCell()` でバケットへ。`atomicAdd` でスロット確保。
   バケット容量超過は `overflowCells`。
3. `generatePairs`: 同じセル内で `i < j` かつ AABB 交差を検査。交差 AABB の最小 corner が属するセルを
   「所有者」とし、そのセルを処理しているときだけ pair を `atomicAdd(pairCount)` で compaction。
   これにより重複ペアが構造的に発生しない。
4. pair 上限超過は `overflowPairs`。

- バケット数 4096、容量 32、セル 2.0、body あたり最大 16 セル（既定）。
- 出力: body index の u32×2。
- 読み戻しは pairCount 4 B + pairs 8 B/pair。

## 4. Overflow 時の安全策

`overflowCells > 0` または `overflowPairs > 0` の場合、`GPUPhysicsWorld` は GPU ペアを使わず
CPU Broad Phase で解く。GPU の結果を「完全」として扱わない。

## 5. 制限

- GPU は候補ペア生成のみ。Narrow Phase は CPU。
- 固定容量ハッシュ。密集シーンでは overflow しやすい（実測は `GPU_COLLISION_BENCHMARKS.md`）。
- セル範囲は ±512 に clamp。
- 間接 dispatch / GPU ソートは未実装。
