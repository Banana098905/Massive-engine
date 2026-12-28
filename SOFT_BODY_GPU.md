> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# SOFT BODY GPU XPBD（P5-I）

対象: `src/soft-body-gpu.js`, `SoftBody.enableGPU()`。

## 1. GPU で実行する処理
- Node Prediction（重力・damping・位置予測）
- Lambda Reset
- XPBD Distance Constraint Solve（Structural / Shear / Bend を同じ Distance 式で）
- Velocity Reconstruction
- Boundary Collision（Plane / Sphere）

## 2. CPU で実行する処理
- Constraint Coloring（構築時に 1 回）
- Normal Update（readback 後）
- Mesh / Geometry 同期（`syncGeometryGPU()`）
- CPU XPBD Solver（フォールバック）

## 3. 並列更新の安全性
**Constraint Coloring** を採用。同じ色の Constraint は Node を共有しないため、
1 dispatch 内で Node を直接更新しても競合しない。浮動小数点 Atomic は使わない。
12×12 cloth で 13 色。

## 4. XPBD
- `alpha = compliance / (dt*dt)`
- `dλ = (-C - alpha*λ) / (Σw + alpha)`
- `λ += dλ`、`p1 += n*dλ*w1`、`p2 -= n*dλ*w2`
- λ は substep ごとに GPU で 0 にリセット。

## 5. Mesh Deformation
GPU solve 後、`readNodes()` で Node Buffer を CPU へ読み戻し、法線を再計算して
Geometry を更新する（`needsUpdate()`）。**ゼロコピー描画は未実装**で、readback が必要。

## 6. Collision
Plane と Sphere は GPU の collide pass で処理。Box Collider は GPU パス未対応で、
CPU Solver 経路のみ。Soft × Rigid の双方向連成は未実装。

## 7. モード
`requestedMode` / `effectiveMode`。`enableGPU()` は WebGPU Compute が無ければ
`effectiveMode='cpu'` を返す（偽装しない）。

## 8. 制限
- Normal Update は GPU 未実装。
- Mesh 同期は readback 経由。
- Box Collider は GPU 未対応。
- 自己衝突・体積保存・双方向連成は未実装。
- GPU / CPU の系統的ベンチマークは未実施。
- 実測: 169 nodes / 864 constraints / 13 colors で 20 フレーム 1,120 dispatches。
  CPU との最大位置誤差 0.425（Gauss-Seidel の順序と f32/f64 の差）。
- Readback は 169 nodes × 96 B = 16,224 bytes / 同期。
