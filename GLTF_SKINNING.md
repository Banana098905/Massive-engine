> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GLTF SKINNING（P3-D）

対象: `src/formats/gltf.js` の `parseGLTF` / `gltfSkinToSkeleton`。

## 1. 対応範囲

| glTF 項目 | 状態 | 備考 |
|---|---|---|
| `JOINTS_0` | ✅ | primitive の `joints`（Uint32Array）として返す |
| `WEIGHTS_0` | ✅ | primitive の `weights`（Float32Array）として返す |
| `skins[].joints` | ✅ | `skinDefinitions` に保持 |
| `skins[].inverseBindMatrices` | ✅（読み込みのみ） | `Float32Array` として返す。`bindMesh` はバインド時ポーズから再計算する |
| joint ノード階層 | ✅ | `gltfSkinToSkeleton()` が Bone 階層へ変換 |
| ノードの TRS / matrix | ✅ | Bone のローカル変換へ反映 |
| 複数 skin | ✅（データ） | `skinDefinitions` に全件。Skeleton は 1 skin ずつ生成 |
| `JOINTS_1` / `WEIGHTS_1`（8 influence 以上） | ❌ | 4 influence まで |
| glTF animation channel | ❌ | SkeletonAnimator の clip への変換は未実装 |
| morph target / sparse accessor | ❌ | 既存 glTF 制限と同じ |
| KHR 拡張（texture transform 等） | ❌ | 既存どおり無視/エラー |

## 2. 使い方

```js
const doc = MassiveEngine.parseGLTF(json, bin);
const prim = doc.meshes[0].primitives[0];
const { skeleton, root, inverseBindMatrices } = MassiveEngine.gltfSkinToSkeleton(json, 0);

const mesh = new MassiveEngine.Mesh(
  new MassiveEngine.Geometry({ positions: prim.geometry.positions, normals: prim.geometry.normals, indices: prim.geometry.indices }),
  new MassiveEngine.Material()
);
const binding = skeleton.bindMesh(mesh, { indices: prim.joints, weights: prim.weights });
const skin = await engine.skinning.create({ mesh, skeleton, binding: binding.binding, mode: 'gpu' });
```

## 3. 注意

- **バインドポーズで `bindMesh` すること。** `Skeleton.bindMesh()` は現在のボーン／メッシュの
  ワールド変換から inverse bind を計算する。glTF の `inverseBindMatrices` は返り値に含めるが、
  そのまま使う API は現時点で無い。
- `gltfSkinToSkeleton()` は joint 以外の祖先ノードを無視し、最も近い joint 祖先へ接続する。
  joint が複数ルートの場合は合成 `skin-root` Bone を作る。
- glTF の `applyTransforms`（メッシュへノード変換を焼き込む）は skin の階層とは独立。
  メッシュと Skeleton のワールド位置が同じになるように配置する。
- animation channel は未変換なので、既存の `SkeletalAnimator.addClip()` に手動で変換するか、
  ボーンのポーズを直接設定する。
- 8 influence 以上、複数 skin の同時描画、glTF の完全な skin 再現は未対応。
