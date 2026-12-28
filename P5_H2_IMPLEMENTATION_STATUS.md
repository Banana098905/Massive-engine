> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# P5-H2 IMPLEMENTATION STATUS

| 項目 | 状態 |
|---|---|
| GPU Contact Solver（Normal / Restitution / Friction / Iterations） | Implemented（WebGPU Compute、実 GPU 検証） |
| Angular Impulse / Angular Velocity Update | Implemented（等方逆慣性の近似） |
| 並列安全性（Jacobi + 固定小数点 Atomic） | Implemented |
| `stepAsync` 統合 | Implemented（GPU Solver 使用時は CPU Solver をスキップ） |
| GPU Contact Overflow 時の CPU フォールバック | Implemented（GPU Solver を実行しない） |
| Warm Starting | Unsupported（フレーム内の累積のみ） |
| Sleeping | Unsupported |
- GPU Position Correction（Baumgarte） | Unsupported |
| OBB / Capsule / Mesh | Unsupported |
| GPU / CPU Solver の系統的性能比較 | Not Run（機能一致のみ） |
| Device Lost 自動復帰 / 間接 Dispatch | Unsupported |
| P5-E | Not Tested（納品物がこの環境に無い） |
| Studio | Not Tested（リポジトリに実体が無い） |

## テスト（実 GPU / Metal）

- GPU Solver が stepAsync 内で実行: PASS（210 contacts、64 bodies が速度更新、readback 1.9 ms）
- GPU vs CPU Solver の速度差: max 0（同一の対称配置）
- Contact Overflow: PASS（overflow 119、GPU Solver を実行せず CPU で 127 contacts）
- Device Lost / Dispose: PASS（Registry 0）
- 既存単体テスト: 528 / 528 PASS
