> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# FLUID SPH SOLVER（P5-F）

対象: `src/fluid.js` の `FluidSolver`。

## 1. SPH

- カーネル: Poly6（密度）、Spiky gradient（圧力）、Viscosity Laplacian（粘性）。
- 密度: `ρ_i = Σ_j W_poly6(r_ij) + W(0)`。
- 圧力: `p_i = clamp(k (ρ_i - ρ0), 0, maxP)`。
- 圧力力: `f_i = -Σ_j (p_i + p_j)/(2ρ_j) ∇W_spiky`。
- 粘性力: `f_i += μ Σ_j (v_j - v_i)/ρ_j ∇²W_visc`。
- 表面張力の基盤: Poly6 に比例する凝集力。
- 外力: gravity + wind。
- 積分: 半暗黙 Euler、damping、速度上限 10,000、力上限 1e6。
- 境界: plane / box / sphere で位置を押し出し、法線速度を反発、接線摩擦。

## 2. 数値安定性

- 密度は `[1e-6, 1e9]`、圧力は `[0, pressure*100]`、力・速度に上限。
- 非有限値になった粒子は位置・速度を 0 にリセット。
- 固定ステップ + substeps（既定 2）。
- 単体テストで 120 フレーム後に全値が有限・密度/圧力が範囲内であることを確認。

## 3. 近傍探索

`FluidGrid` は座標の **nested Map**（x → y → z）でセルを管理する。ハッシュ衝突が無いため
重複や誤近傍が発生しない。27 セルを走査し、`maxNeighbors` で打ち切る。
単体テストで「h 以内の全近傍が含まれる」ことを総当たりと比較。

## 4. 固定ステップ

`FixedTimestep` を再利用。`advance(dt, ...)` が substep を回し、`stats.substeps` に記録。

## 5. GPU 実装状況

**未実装。** 密度・圧力・力・積分・境界・状態更新のいずれも GPU Compute では実行していない。
`FluidSolver` は CPU のみ。

## 6. 制限

- 近傍数上限による密度の過小評価。
- 本格的な圧力ソルバ（PCISPH / DFSPH）ではない。
- 自己衝突なし。
- SPH のパラメータは物理単位の厳密な校正をしていない（基盤としての実装）。
