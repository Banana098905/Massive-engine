> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU CONTACT SOLVER（P5-H2）

対象: `GPUComputeContacts.solve()`（`src/gpu-collision.js`）、`src/gpu-contact-shaders.js`。

## 1. 方式: Jacobi + 固定小数点 Atomic 蓄積

- Contact ごとに 1 invocation（`solveNormal` / `solveFriction`）。
- 各 body への Impulse は **i32 の delta buffer**（linear 3 + angular 3）へ `atomicAdd` で蓄積する。
- `applyDelta` が delta を velocity / angularVelocity に反映し、0 に戻す。
- 同じ body を複数の Contact が更新しても、書き込みは atomic 加算のみで競合しない。
- Contact ごとの累積 Impulse（`jn` / `jt`）は 1 invocation だけが書くため、atomic store で安全。

## 2. 物理

- Normal: `j = -(1+e) vn / k`、`k = imA + imB + dot(rnA,rnA) iiA + dot(rnB,rnB) iiB`。
- Restitution threshold: `|vn| < threshold` なら `e = 0`。
- Friction: 接線方向 `jt = -vt / kt`、`maxF = mu * jn` で clamp。
- Accumulated impulse の clamp（法線は >= 0、摩擦は ±mu*jn）。
- Angular impulse: `r = contactPoint - center`、`dω = invI * cross(r, impulse)`。
- Inertia は現在スカラー近似（`inertia.xyz` に同じ逆慣性）。

## 3. 精度

- 固定小数点スケール `1e5`。Impulse は ±21,000 程度まで表現可能（i32 範囲）。
- 量子化誤差は `1e-5` 程度。蓄積により線形に増える。
- Race は無いが、Jacobi のため CPU の逐次 Gauss-Seidel とは収束が異なる。

## 4. stepAsync 統合

`GPUPhysicsWorld._solveHybrid()`:

1. GPU 状態を readback（イベント・フォールバック用）
2. GPU Broad Phase
3. GPU Narrow Phase / Contact Generation
4. `solverMode` が gpu、または auto かつ contact 数がしきい値以上なら GPU Solver
5. イベントは GPU Contact の readback から生成
6. GPU Solver を実行した場合は CPU Solver をスキップ（二重 Impulse 防止）
7. overflow 時は CPU 経路で解き直す（GPU Solver は未実行）

## 5. モード

`world.solverMode = 'gpu' | 'cpu' | 'auto'`。`stats.effectiveSolverMode` が実際の方式。
`auto` は Contact 数 >= `gpuSolverThreshold`（既定 64）で GPU を選ぶ。

## 6. 制限

- Warm Starting は未実装（累積 Impulse はフレーム内のみ）。
- Sleeping は未実装。
- Position correction（Baumgarte）は GPU Solver に未実装（速度のみ）。
- Inertia は等方スカラーのみ。
- GPU / CPU の系統的な性能比較ベンチマークは未実施（機能テストのみ）。
- 回転付き Box（OBB）は未対応。
