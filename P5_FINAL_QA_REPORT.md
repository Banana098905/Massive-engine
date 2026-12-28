> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# P5 FINAL QA REPORT（P5-G）

## 1. 統合した物理システム
GPU Physics（P5-A）、Rigid Body（P5-B）、Collision Detection（P5-C）、Soft Body（P5-D）、Particle（P3-B）、Fluid（P5-F）。P5-E は納品物が存在しないため未統合。

## 2. 各システムの実装状況
`P5_IMPLEMENTATION_STATUS.md` を参照。要約:
- Implemented: GPU Physics 積分、Meshlet、GPU Driven、Advanced Rendering 統合、Physics Simulation ファサード。
- Partially Implemented: Collision Detection（GPU Broad Phase のみ）。
- CPU Fallback: Soft Body、Fluid、Rigid の Collision/Constraint。
- Unsupported: GPU Narrow Phase/Solver、間接 dispatch、Device Lost 自動復帰。
- Not Tested: Studio、P5-E、Firefox/Safari/モバイル/他 GPU。

## 3. GPU で実際に処理する機能
- 剛体の Force/Velocity/Position/Rotation 積分
- インスタンス境界球の Frustum/Instanced Culling
- HZB 生成（深度の mip 集約）
- Meshlet/Cluster の Frustum/AABB/Cone/HZB 判定と compaction
- GPU Driven の LOD 選択・Culling・Draw Command 生成・Indirect args
- Collision の Spatial Hash Broad Phase
- InstancedMesh matrix への物理出力

## 4. CPU フォールバック
Collision Narrow Phase / Contact / Solver、Constraint、Soft Body XPBD、Fluid SPH、glTF/アニメーション、LOD の一部、イベント処理。

## 5. システム間相互作用の対応状況
| 組み合わせ | 状態 |
|---|---|
| Rigid × Rigid | ✅（CPU Collision） |
| Rigid × Static Collider | ✅ |
| Rigid × Soft | ⚠️ 一方通行 Collider |
| Rigid × Particle | ❌ 未実装 |
| Rigid × Fluid | ⚠️ 境界 Collider のみ |
| Soft × Particle | ❌ 未実装 |
| Soft × Fluid | ❌ 未実装 |
| Particle × Particle | ✅（既存 Particle） |
| Particle × Fluid | ❌ 未実装 |
| Fluid × Static Collider | ✅（境界） |

## 6. テスト総数・成功数・失敗数
- 単体（直列）: **528 件 / 528 成功 / 0 失敗**
- P5-G 最終 QA 実 GPU: **3 件 / 3 成功 / 0 失敗**
- 既存 GPU E2E: 93 件成功（前回まで）
- WebGL2 ブラウザスイート: 58 件中 57 成功 / 1 失敗（既知の間欠的 GL エラー。P2.1 ベースラインでも再現）

## 7. ベンチマーク結果
`P5_BENCHMARKS.md` を参照。100K 規模の GPU Driven / Culling / Particle、120K 頂点 Skinning 等を実測。

## 8. 既知の問題
- GPU Hybrid は readback のため CPU より遅い場合がある（Rigid 50K 等）。
- CPU カリング・Soft/Fluid のスケーリングは限定的。
- HZB は前フレーム深度。
- `npm test` は直列実行（並列時の Worker ハング回避）。
- WebGL2 の間欠的 GL エラー。
- 詳細は `KNOWN_ISSUES.md`。

## 9. 未実装・未検証機能
- P5-E の統合（実体が無い）
- GPU Narrow Phase / Contact / Solver、GPU Soft Body / Fluid Solver、間接 dispatch
- Studio 統合
- Firefox / Safari / モバイル / 他 GPU
- 1,000,000 規模

## 10. ZIP 保存場所
`/Users/funaimamoru/Desktop/Massive engine!!!!!/MASSIVE-ENGINE-3.0-P5-G-GPU-PHYSICS-FINAL.zip`

## 11. P5 全体の完成度と残課題
- 基盤・統合・実 GPU 検証可能な範囲は完了し、各機能の境界を `effectiveMode` とドキュメントで明示している。
- 最大の残課題は **GPU 上での Collision/Soft/Fluid ソルバ** と **Studio 統合**、**他 GPU/OS 検証**、**P5-E の再統合**。
- 「GPU で解いた」と表示しない方針を全機能で維持している。
