> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU COLLISION ARCHITECTURE（P5-C）

最終更新: P5-C GPU Collision Detection
対象: `src/gpu-collision.js`, `src/gpu-broadphase-shaders.js`, `src/gpu-physics.js`

## 1. スコープ

P5-B の Rigid Body（GPU 積分 + CPU Collision）を拡張し、複数の Broad Phase、Filtering、Trigger イベント、 GPU Broad Phase を追加した。

- 実装: SAP / Spatial Hash / BVH / AUTO の CPU Broad Phase、Sphere / AABB / Plane の Narrow Phase、Contact 生成、Layer / Mask / Trigger、Begin / Stay / End イベント、GPU Spatial Hash Broad Phase（WebGPU Compute）。
- 未実装: GPU Narrow Phase、GPU Contact 生成、GPU Solver、OBB / Capsule / Mesh Collider、Sleeping。

## 2. レイヤ

```
GPUPhysicsWorld
 ├─ GPU 積分（P5-A）
 ├─ GPUComputeBroadphase（WebGPU, P5-C）
 │    ├─ buildCells    … 各 body の AABB をセルへ登録
 │    └─ generatePairs … セル内ペア + AABB + 所有者セルで重複除去
 ├─ GPUCollisionSolver（CPU）
 │    ├─ broadphasePairs（SAP / Hash / BVH / AUTO）
 │    ├─ narrowphase（Sphere-Sphere / Sphere-Box / Box-Box / Plane）
 │    └─ Impulse 応答（反発・摩擦・位置補正）
 ├─ GPUConstraintSystem（CPU）
 └─ Contact Events（Begin / Stay / End）
```

## 3. GPU / CPU の境界

| 処理 | GPU | CPU |
|---|---|---|
| 積分 | ✅ | ✅（ミラー / WebGL2） |
| Broad Phase | ✅（Spatial Hash、WebGPU） | ✅（SAP / Hash / BVH） |
| Narrow Phase | ❌ | ✅ |
| Contact 生成 | ✅（Broad の候補から CPU で生成） | ✅ |
| Solver | ❌ | ✅ |
| Filtering / Trigger イベント | — | ✅ |

GPU Broad Phase が overflow した場合、または WebGL2 の場合は CPU Broad Phase へ戻る。
GPU で実行していない Narrow Phase / Solver を GPU 対応とは報告しない。

## 4. フロー

1. Body State Update（GPU 積分）
2. Collider Bounds Update（AABB は積分時に更新）
3. Broad Phase（GPU Spatial Hash or CPU SAP/Hash/BVH）
4. Candidate Pair Generation（重複除去済み）
5. Narrow Phase（CPU）
6. Contact Generation（Contact point / normal / penetration）
7. Collision Solver（CPU Impulse）
8. Transform Update（InstancedMesh matrix）
9. Collision Events（Begin / Stay / End）

## 5. 安全策

- GPU のセル容量・ペア上限を超えたら `overflow` に計測し、CPU Broad Phase へフォールバック。
- AABB 交差だけでは接触しないペアは Narrow Phase で棄却。
- Trigger はイベントのみで応答しない。
- Static-Static は除外。
- 最終安全クランプで地面を突き抜けない。

## 6. 制限

- GPU Narrow Phase / Contact 生成 / Solver は未実装（P5-D 以降）。
- GPU Broad Phase は固定容量のハッシュテーブル。
- 50,000 body を超える規模は未測定。
- 他 GPU / OS / ブラウザ / モバイルは未検証。
