> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# P5-J GPU SPH Fluid Solver — IMPLEMENTATION STATUS

## 分類
| 項目 | 状態 |
|---|---|
| GPU SPH シェーダ（buildCells / densityPressure / forces / integrate） | Implemented（コード） |
| GPU SPH の実 GPU 検証 | **PASS（P5-J1 で修正）**。近傍探索・統計・Overflow を実 GPU で確認 |
| Neighbor Overflow の検出 | **Verified**（127 件検出 → CPU 再実行） |
| CPU SPH Solver（P5-F） | Implemented（フォールバックとして動作） |
| CPU フォールバック（Compute 非対応） | Verified（effectiveMode = cpu、NaN なし） |
| Fluid Lab の GPU トグル | Not implemented |
| Surface Reconstruction / 屈折 | Unsupported |
| Fluid × Rigid 双方向連成 | Unsupported |

## 正直な結論
WebGPU Compute の SPH コードは追加したが、**実 GPU テストで近傍数・オーバーフロー統計が期待値を返さず、CPU との結果一致を確認できていない**。
そのため「GPU SPH Solver が完成した」とは報告しない。CPU Solver は従来どおり動作する。

## 次のデバッグ手順
1. GPU の cellCounts / stats を readback して buildCells の書き込みを確認する。
2. 近傍セル走査の hash と clamp を CPU 参照と比較する。
3. 各 Compute Pass の後に queue.onSubmittedWorkDone() を置いて依存関係を確認する。
4. 修正後に CPU/GPU の密度・位置一致テストを再実行する。
