> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU SKINNING ARCHITECTURE（P3-D）

最終更新: P3-D GPU Skinning
対象: `src/gpu-skinning.js`, `src/gpu-skinning-shaders.js`, `src/skeleton.js`, `src/render/backends/webgpu.js`, `src/formats/gltf.js`

## 1. スコープ

P3-D は P3-A Compute Core / P3-B GPU Particle / P3-C GPU Culling の上に、
**Linear Blend Skinning の頂点変形だけを GPU へ移す**実行バックエンドを追加する。

- 既存 `Skeleton` / `SkeletalAnimator` / IK はそのまま使う（作り直さない）。
- Animation、Bone 階層、Joint Matrix 計算、Animation 状態管理は CPU。
- 頂点ごとの Position / Normal 変形と重み付き Joint 変換は GPU Compute。
- 出力頂点バッファを Renderer が直接使う（CPU readback なし）。
- WebGL2 は Compute 非対応のため `effectiveMode = 'cpu'`（GPU で実行したように見せない）。

## 2. コンポーネント

```
SkinningManager (engine.skinning)
  └─ GPUSkinningSystem × N（1 binding = 1 Mesh + Skeleton）
       ├─ GPUSkinningBuffer
       │    ├─ SourceVertexBuffer   … base position / normal
       │    ├─ JointIndexBuffer     … JOINTS_0 (u32 × 4)
       │    ├─ SkinWeightBuffer     … WEIGHTS_0 (f32 × 4)
       │    └─ SkinnedVertexBuffer  … GPU 出力（VERTEX|STORAGE）
       ├─ JointMatrixBuffer         … 可変 Joint 数・変更範囲のみ upload
       ├─ GPUSkinningPipeline       … ComputePipeline + BindGroup
       └─ SkinningMaterialIntegration … Renderer へ頂点バッファを接続

WebGPUBackend
  ├─ _registerSkinning(system)
  ├─ _prepareSkinning(encoder, drawableMeshes)  … RenderPass 前に Compute をエンコード
  └─ render() の draw で skinPlan があれば出力バッファを bind
```

## 3. データフロー

```
SkeletalAnimator.update(dt)
  → Bone 階層の更新（既存 scene graph）
  → Skeleton.updateSkins()
       ├─ GPU binding がある場合はスキップ（CPU は頂点を触らない）
       └─ 無い場合は従来どおり CPU LBS

GPUSkinningSystem.update(dt)（engine のシステム更新）
  → Skeleton.computeJointMatrices(binding)
       skin_i = inverse(meshWorld) * boneWorld_i * inverseBind_i
  → JointMatrixBuffer.upload（変更された行列範囲だけ）

WebGPUBackend.render()
  → _prepareSkinning: 可視 Mesh の system ごとに ComputePass
       dst = Σ w_i * M_i * src   （weight 正規化）
  → RenderPass: 通常 Mesh と同じ pipeline で
       position/normal だけ SkinnedVertexBuffer に差し替え
  → blit
```

## 4. Joint Matrix

- `Skeleton.bindMesh()` がバインド時のボーン／メッシュ相対行列から `boneInv` を作る（既存）。
- `Skeleton.computeJointMatrices(binding, out)` は CPU Skinning と同じ式で `Float32Array` に書く。
- `JointMatrixBuffer` は GPU バッファを再利用し、前回と異なる行列の `[first,last]` だけを
  `queue.writeBuffer` で送る。
- Skeleton ごとに独立したバッファ。複数 Skeleton / 複数キャラクターを同時に扱える。
- ボーン数が増えた場合だけバッファを拡張し、BindGroup を再構築する。
- 上限は GPU の `maxStorageBufferBindingSize` / `maxBufferSize` に従う（作成時に検証）。

## 5. Compute Shader

`skinningShader(workgroupSize)`:

- 1 invocation = 1 頂点。
- Joint Matrix は `array<mat4x4f>`、indices は `array<u32>`、weights は `array<f32>`。
- 4 influence を走査し、`weight <= 0` と範囲外 index を無視。
- 位置 `Σ w M p`、法線 `Σ w (M * (n,0)).xyz`、weight 合計で正規化。
- 合計 0 の場合は入力をそのまま出力。
- workgroup size は既定 64（設定可能）。

Tangent は既存 Geometry に属性が無いため未対応（拡張点のみ）。

## 6. Renderer 統合

- `WebGPUBackend.render()` の RenderPass 前に Compute をエンコードする。
- 描画される可視メッシュだけを対象にする（`opaque + transparent`）。
- `entry.slots.position` / `slots.normal` を GPU 出力バッファへ差し替える。
  uv / color / index は既存ジオメトリのまま。
- 描画パイプラインは既存の通常メッシュ用をそのまま使う（新しい属性レイアウト不要）。
- `skinnedMeshes` / `skinningDispatches` をフレーム統計に追加。
- GPU Culling（P3-C）とは独立。同じシーンで同時に有効化できる。

## 7. モード

| mode | 挙動 |
|---|---|
| `cpu` | 既存 `Skeleton.updateSkins()`。GPU バッファは作らない |
| `gpu` | Compute で頂点変形。WebGL2 では `cpu` に落ちる |
| `auto` | 頂点数のしきい値（既定 512、`SKIN_DEFAULT_AUTO_THRESHOLD`）以上で GPU |

`auto` のしきい値は `engine.skinning.setAutoGpuThreshold(n)` で変更できる。
`GPUSkinningBenchmarks` の実測では 1,000 頂点から GPU が有利だが、固定オーバーヘッドがあるため
保守的な既定値にしている。`system.effectiveMode` で実際のモードを確認できる。

## 8. glTF

- `parseGLTF()` は JOINTS_0 / WEIGHTS_0 を primitive に保持し、`skinDefinitions` を返す。
- `gltfSkinToSkeleton(json, skinIndex)` が glTF の joint 階層を既存 `Skeleton` へ変換する。
- inverse bind matrices は返り値に含めるが、`bindMesh()` はバインド時のポーズから計算するため
  メッシュはバインドポーズで bind する。
- glTF animation channel の SkeletonAnimator clip への変換は未実装。
- 詳細は `GLTF_SKINNING.md`。

## 9. 制約

- Skinned Mesh の frustum bounds はバインドポーズのまま（CPU 版のように毎フレーム再計算しない）。
  アニメーションが大きく動く場合は bounds を広めに設定するか、カリングを無効にする。
- `bindMesh()` 後に Bone 階層を組み替えると joint index と `boneInv` がずれる（既存と同じ）。
- Non-uniform scale の法線は CPU と同じ「線形部分を blend して正規化」で、厳密な逆転置ではない。
- GPU 出力の readback はデバッグ/検証 API のみ（描画経路では使わない）。
- デバイスロストからの自動復帰なし。

## 10. テスト

- モック: `tests/unit/gpu-skinning.test.js`（7 件）。Joint Matrix、inverse bind、正規化、0 weight、
  不正 index、非一様スケール、複数 Skeleton、バッファ再利用、破棄、WebGL2 フォールバック、glTF。
- 実 GPU: `tests/browser/run-skinning.mjs`（9 件）。CPU/GPU パリティ、SkeletalAnimator 統合、
  Renderer 統合、GPU Culling 併用、複数キャラ、WebGL2、リソース解放、デモ A/B。
- ベンチ: `tests/browser/run-skinning-bench.mjs`。
