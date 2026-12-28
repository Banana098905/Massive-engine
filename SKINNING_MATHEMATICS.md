> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# SKINNING MATHEMATICS（P3-D）

対象: `src/gpu-skinning.js` の `skinVertexCPU` / `skinningShader`、`src/skeleton.js` の
`computeJointMatrices` / `updateSkins`。

## 1. 規約

- 行列は列優先（column-major）4×4、右手系、カメラは -Z を見る。
- ベクトルは列ベクトルとして `M * v` で変換する。
- Joint Matrix は **mesh ローカル空間**。Renderer の `obj.model`（メッシュのワールド行列）が最後に適用される。

## 2. Inverse Bind Matrix

バインド時のボーン／メッシュ相対行列を `R_bind = inverse(meshWorld_bind) * boneWorld_bind` とすると、

```
inverseBind_i = inverse(R_bind_i)
```

`Skeleton.bindMesh()` はこの `boneInv` を保存する（既存実装）。

## 3. Joint Matrix

任意のポーズで:

```
rel_i   = inverse(meshWorld) * boneWorld_i
joint_i = rel_i * inverseBind_i
```

`Skeleton.computeJointMatrices()` がこれを `Float32Array`（16 float / joint）へ書く。
メッシュとボーンを同じだけ動かした場合は `joint_i = I`（変形しない）。

## 4. Linear Blend Skinning

頂点 `P`、法線 `N`、4 influence `(w_k, j_k)`:

```
P' = (Σ_k w_k * (joint_{j_k} * P)) / (Σ_k w_k)
N' = normalize(Σ_k w_k * (joint_{j_k} * (N, 0)).xyz)
```

実装上の扱い:

- `w_k <= 0` は無視。
- `j_k` が範囲外（負・非整数・jointCount 以上）は無視。
- `Σ w = 0` なら `P' = P`, `N' = N`。
- 重みは合計で正規化する。`[2,2]` と `[0.5,0.5]` は同じ結果。
- Normal は平行移動を含めない（`w=0` の同次座標）。

## 5. 非一様スケール

Joint Matrix の線形部分 `L_i` を使い、法線は `Σ w L_i N` を正規化する。
厳密な法線変換は逆転置 `(Σ w L_i)^{-T}` だが、CPU 実装と GPU 実装で同じ近似を使い、
両者の一致を優先している。逆転置は将来の改善項目（`KNOWN_ISSUES.md`）。

## 6. 数値精度

- Joint Matrix は CPU で f64 計算 → `Float32Array` へ格納して GPU へ送る。
- Shader は f32 で計算する。
- 実 GPU での CPU 参照との差は最大 **位置 1.98e-7 / 法線 7.10e-8**（Apple M2 / Metal、許容 1e-4）。
- ベンチマークでも最大誤差 2〜3e-6（許容 1e-4）。

## 7. テスト

- `skinVertexCPU`: identity / translation / 重み正規化 / 0 weight / 範囲外 index / 非一様スケール。
- `computeJointMatrices`: bind 直後は identity、ボーン移動、メッシュ移動との相殺。
- 実 GPU: CPU 参照との全頂点比較（position / normal）。
