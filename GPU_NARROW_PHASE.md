> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU NARROW PHASE（P5-H）

対象: `src/gpu-contact-shaders.js`, `GPUComputeContacts`（`src/gpu-collision.js`）。

## 1. 実装状況（正直な分類）

| 処理 | バックエンド | 状態 |
|---|---|---|
| Candidate Pair からの Narrow Phase | **WebGPU Compute** | ✅ 実装・実 GPU 検証 |
| Contact Generation（Contact Buffer への atomic compaction） | **WebGPU Compute** | ✅ |
| Contact Filtering（Layer/Mask/Static） | CPU | ✅（Broad Phase 前段） |
| Contact Deduplication | GPU Broad Phase の所有者セル方式 | ✅ |
| Contact Overflow Detection | **WebGPU Compute** | ✅（上限超過を stats に計数） |
| Plane Contact | **WebGPU Compute** | ✅ |
| Contact Solver（Impulse 反復） | **CPU** | ✅ 既存 `GPUCollisionSolver` |
| GPU Contact Solver | GPU | ❌ **未実装** |
| World Solver への GPU Contact 接続 | — | ❌ **未接続**（クラスは公開 API として利用可能） |

## 2. 対応形状

Sphere × Sphere、Sphere × AABB、AABB × AABB、Sphere × Plane、AABB × Plane。
Box は AABB として判定し、回転付き Box（OBB）は未対応。

## 3. Contact Buffer

- 1 Contact = 64 bytes（vec4 alignment）: `a u32, b u32, pad, normal vec4f(xyz,pen), point vec4f(xyz,0), extra vec4u(shapeA,shapeB,flags,pair)`。
- `atomicAdd(&contactCount, 1)` で compaction。`idx < maxContacts` のときだけ書き、超過は `overflow` に計数。
- 読み戻しは count 4 bytes + contacts（検証・CPU Solver 用）。

## 4. CPU 参照

`generateContactsCPU(state, bodyCount, pairs, {groundY})` が GPU と同じ規則を JS で実装。
実 GPU テストで Contact 集合・Penetration・Normal を比較:

- pairs 1,249 / GPU contacts 989 / CPU contacts 989
- 最大 Penetration 誤差 5.9e-8、最大 Normal 誤差 7.0e-8

## 5. 制限

- GPU Contact Solver は未実装。Solver は CPU のまま。
- World の `stepAsync` への GPU Contact の接続は未完了（API として `GPUComputeContacts` を提供）。
- OBB・Capsule・Mesh は未対応。
- 1 ペア 1 接触。
