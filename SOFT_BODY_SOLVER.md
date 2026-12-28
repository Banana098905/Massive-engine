> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# SOFT BODY SOLVER（P5-D）

## 1. XPBD

各 substep:

1. **Predict**: `prev = pos`、`v += g * dt`、`v *= (1 - damping * dt)`、`pos += v * dt`。
2. **Solve**（iterations 回）:
   - `C = |p1 - p2| - restLength`
   - `alpha = compliance / dt²`
   - `dλ = (-C - alpha * λ) / (w1 + w2 + alpha)`
   - `λ += dλ`
   - `p1 += n * dλ * w1`、`p2 -= n * dλ * w2`
3. **Collision**: Collider から押し出し、反発と摩擦。
4. **Velocity update**: `v = (pos - prev) / dt`（pin は 0）。

## 2. Constraint の種類

- Structural: 三角形の辺（プラトーでは対角線も含む）。
- Shear: 三角形メッシュの対角辺が structural に含まれる。
- Bend: 2 三角形に共有される辺の対向頂点ペア。compliance を加算。
- Distance: すべての拘束は Distance として解く（type で stiffness を変える）。

## 3. パラメータ

- `iterations`: 既定 8（1〜16 で Lab から変更）。
- `substeps`: 既定 2（1〜4）。
- `fixedTimeStep`: 既定 1/60、`maxSubSteps` 4。
- `stiffness`: 0〜1。高いほど硬い。
- `compliance`: XPBD のコンプライアンス。0 で剛に近い。
- `damping`: 速度減衰。

## 4. 安定性

- 固定ステップ + substeps。
- 距離拘束は反復で徐々に収束。
- Collider 後の速度更新で貫通を防ぐ。
- 実測: 600〜12,150 拘束で NaN なし・過度な伸びなし（単体テスト）。

## 5. 制限

- ソルバは逐次（Gauss-Seidel）。GPU 並列化は未実装。
- 自己衝突なし。
- 体積保存なし。
- 角運動・回転はノード単位の質点モデルのみ（剛体回転は持たない）。
