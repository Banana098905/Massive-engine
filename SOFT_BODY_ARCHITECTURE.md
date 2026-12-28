> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# SOFT BODY ARCHITECTURE（P5-D）

最終更新: P5-D GPU Soft Body Simulation
対象: `src/soft-body.js`, `src/engine.js`

## 1. スコープ

XPBD（Extended Position Based Dynamics）による柔軟体を既存 Engine に統合した。

- 実装: `SoftBody`, `SoftBodyWorld`, `SoftBodyNode`, `SoftBodyConstraint`, `SoftBodyMaterial`,
  `SoftBodySolver`, `SoftBodyBuffer`, `SoftBodyManager`、構造/せん断/曲げ Distance 拘束、重力、
  damping、stiffness、compliance、mass、反復、substeps、固定ステップ、Plane/Sphere/Box Collider、
  法線再計算、Geometry 反映、Lab、テスト、ベンチ。
- **GPU ソルバは未実装**。WebGPU でも CPU XPBD で実行し、`effectiveMode` は常に `'cpu'`。
- 自己衝突、体積保存、Soft Body と Rigid Body の双方向連成は未実装。

## 2. レイヤ

```
Engine
 └─ softBodies (SoftBodyManager)
      └─ SoftBodyWorld
           └─ SoftBody × N
                ├─ Node 状態（position / prev / velocity / force / normal / rest / invMass）
                ├─ SoftBodyConstraint[]
                ├─ SoftBodySolver（FixedTimestep + XPBD）
                ├─ SoftBodyMaterial
                └─ Collider[]（plane / sphere / box）
```

## 3. Node データ（96 B / GPU 用レイアウト）

| offset | 内容 |
|---|---|
| 0 | position (xyz) + invMass |
| 16 | prevPosition |
| 32 | velocity |
| 48 | force |
| 64 | normal |
| 80 | restPosition |

実装は SoA の `Float32Array` で、同じフィールドを GPU 化できるよう 96 B 単位で設計している。
現時点で GPU バッファは作らない。

## 4. ソルバ

- 固定ステップ + accumulator（既存 `FixedTimestep`）。
- substep ごとに predict → XPBD 反復 → collision → velocity update。
- XPBD: `alpha = compliance / dt²`、`dλ = (-C - alpha λ)/(w1+w2+alpha)`。
- stiffness は compliance に換算（`(1 - stiffness) * 1e-3`）。
- 曲げ拘束は stiffness を半分にし、compliance を加算。

## 5. Collider

- Plane（y）、Sphere、Box（AABB）。
- ノードを押し出し、法線方向の反発と接線摩擦を適用。
- Soft Body と Rigid Body の双方向連成は未対応（Collider は一方通行の静的形状）。

## 6. 描画

- CPU で `syncGeometry()` を呼び、`Geometry.positions/normals` を更新して `needsUpdate()`。
- WebGPU は version 変化で頂点バッファを再作成する（毎フレーム再アップロードになる）。
  GPU バッファへ直接書く最適化は未実装。
- 法線は隣接三角形の面積重み付き平均を再計算する。
