> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# P5-I IMPLEMENTATION STATUS

| 項目 | 状態 |
|---|---|
| GPU XPBD Node Prediction / Lambda Reset / Constraint Solve / Velocity / Plane-Sphere Collision | Implemented（WebGPU Compute、実 GPU 検証） |
| 並列安全性（Constraint Coloring） | Implemented |
| CPU XPBD Solver | Implemented（フォールバック維持） |
| requestedMode / effectiveMode | Implemented |
| GPU Normal Update | Unsupported（CPU） |
| ゼロコピー Mesh Deformation | Unsupported（readback 経由） |
| Box Collider の GPU 対応 | Unsupported（CPU 経路のみ） |
| Soft × Rigid 双方向連成 / 自己衝突 / 体積保存 | Unsupported |
| GPU / CPU 性能ベンチマーク | Not Run（機能一致のみ） |
| Soft Body Lab の GPU トグル | Implemented（ブラウザ自動テストは未追加） |
| P5-E / Studio | Not Tested（実体が無い） |

## テスト
- 実 GPU: GPU XPBD が動作し CPU と概ね一致（最大誤差 0.425）、Compute 非対応時の CPU フォールバック。
- 単体: 529 / 529 PASS（Coloring の競合なしを含む）。
