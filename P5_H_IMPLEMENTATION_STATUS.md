> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# P5-H IMPLEMENTATION STATUS

| 項目 | 状態 |
|---|---|
| GPU Narrow Phase（Sphere/Sphere, Sphere/AABB, AABB/AABB, Plane） | Implemented（WebGPU Compute, 実 GPU 検証） |
| GPU Contact Generation / Compaction / Overflow Detection | Implemented |
| CPU Contact Solver（既存） | Implemented |
| **GPU Contact Solver** | **Unsupported（未実装）** |
| World Solver への GPU Contact 接続 | Not implemented |
| WebGL2 | CPU Broad/Narrow/Solver（Compute 非対応を明示） |
| OBB / Capsule / Mesh | Unsupported |
| ベンチマーク（GPU Narrow Phase 単体） | Not run（機能検証のみ） |
| P5-E | Not Tested（納品物がこの環境に無い） |
| Studio | Not Tested（リポジトリに実体が無い） |
| Device Lost 自動復帰 / 間接 Dispatch | Unsupported |

## テスト

- GPU Narrow Phase vs CPU 参照: PASS（989 / 989、誤差 < 1e-4）
- 既存 GPU E2E・単体テスト: 維持
