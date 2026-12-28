> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU COLLISION SYSTEM（P5-B）

対象: `src/gpu-collision.js` の `GPUCollisionSolver`。

## 1. 実行場所

**CPU** で実行する（WebGPU/WebGL2 のどちらでも同じ JS）。
GPU 積分の結果を readback して解き、再アップロードする Hybrid。
GPU 上で衝突を解いたとは報告しない。

## 2. Broad Phase

- Sweep and Prune（AABB の min.x でソート）。
- x が重なる間だけ y/z の重なりを確認。
- 総当たりと同じペア数を返すことを単体テストで検証。
- 計算量は並べ替え O(n log n) + 重なりペア数。

## 3. Narrow Phase

| 組 | 判定 |
|---|---|
| Sphere-Sphere | 中心距離と半径和。法線・貫通深さ・接触点 |
| Sphere-AABB | Box 上の最近点。中心が箱内なら最小面を選択 |
| AABB-AABB | 3 軸の重なりから最小貫通軸 |
| Plane | `min.y < groundY`。法線は body → plane（下向き） |

## 4. 応答

- Normal Impulse: `j = -(1+e) vn / (invMassA + invMassB)`、`j > 0` のみ。
- Restitution は衝突速度が小さい場合 0（静止時の跳ねを防ぐ）。
- Friction: 接線方向の相対速度を Coulomb 上限 `μ j` で減衰。
- Positional Correction: `correction * max(pen - slop, 0)` を質量比で分配。
- 反復回数（既定 4）で安定化。
- 角運動を含む接触 Impulse は未実装。

## 5. 最終安全クランプ

Solver 後に地面より下へ潜り込んだ body を `groundY + halfY` に戻し、
下向き速度を反発させる。積分側のクランプと合わせた二重の安全策。

## 6. 統計

`{ pairs, contacts, iterations, maxPenetration }`。

## 7. 制限

- Sphere / AABB Box / Plane のみ。OBB・Capsule・メッシュは未対応。
- Sleeping は無い。
- 角速度への Impulse は無い。
- 接触の保温（warm starting）は無い。
- GPU 実装は P5-C 以降。
