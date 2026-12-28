> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU SKINNING GUIDE（P3-D）

GPU Skinning を既存の Skeleton で使うための手引きです。
詳細は `GPU_SKINNING_API_REFERENCE.md`、設計は `GPU_SKINNING_ARCHITECTURE.md`、
数学は `SKINNING_MATHEMATICS.md`、アニメーション統合は `ANIMATION_INTEGRATION.md` を参照してください。

## 1. 前提

- **WebGPU バックエンド**で GPU Skinning が動きます。
- WebGL2 では `effectiveMode = 'cpu'` になり、既存の CPU Skinning が使われます
  （GPU で実行したようには表示されません）。
- 既存の `Skeleton` / `SkeletalAnimator` / IK / `bindMesh` をそのまま使います。

## 2. 最小例

```js
const engine = new MassiveEngine.Engine({ canvas, backend: 'webgpu' });
await engine.initializeAsync();

const skeleton = new MassiveEngine.Skeleton(rootBone);
const mesh = new MassiveEngine.Mesh(geometry, material);
const bind = skeleton.bindMesh(mesh, { indices, weights });

engine.add(mesh);
const anim = new MassiveEngine.SkeletalAnimator(skeleton);
anim.addClip('walk', clip);
anim.play('walk', { loop: true });
engine.addAnimator(anim);

const skin = await engine.skinning.create({ mesh, skeleton, binding: bind.binding, mode: 'gpu' });
```

`skin.update()` は `engine.addSystem()` 経由で毎フレーム呼ばれます。
描画は通常のメッシュと同じシーンに追加するだけで、Renderer が GPU 出力を頂点入力に使います。

## 3. モード

```js
await skin.setMode('gpu');   // Compute
await skin.setMode('cpu');   // 既存 updateSkins
await skin.setMode('auto');  // 頂点数しきい値

skin.mode;          // 要求
skin.effectiveMode; // 実際（WebGL2 では常に cpu）
engine.skinning.supported;
```

- `auto` のしきい値: `engine.skinning.setAutoGpuThreshold(1000)`（既定 512）。
- WebGL2 では `gpu` を要求しても `cpu`。`skin.buffer === null` で GPU リソースが無いことを確認できる。

## 4. デモ

```sh
npm run build
node tools/serve.mjs 8080
```

- `http://localhost:8080/examples/gpu-skinning-demo.html`（Demo A: GPU Skinning Lab）
  - Bone 階層の可視化、Animation 再生、Speed、CPU/GPU/Auto、Reset、Joint/Vertex 数、
    Buffer Memory、CPU Update Time、GPU Skinning Time、Rendering Time
- `http://localhost:8080/examples/gpu-skinning-multi-demo.html`（Demo B: 複数キャラクター）
  - 3 / 6 / 12 キャラクター、独立 Skeleton / Animator / Skinning
  - GPU Culling（InstancedMesh + Indirect Draw）を同時に有効化
  - Visible Instances、Indirect Draws、Skinning Dispatches、GPU 時間

## 5. 統計

```js
const st = await skin.readStats();
// { vertexCount, jointCount, dispatches, invocations, jointUploads, uploadBytes, jointUpdateMs, gpuTimeMs }

skin.stats;          // 累計（同期）
skin.bufferBytes;    // GPU メモリ
engine.renderer.stats.skinnedMeshes;
engine.renderer.stats.skinningDispatches;
```

`readStats()` は timestamp の readback を含むため、UI 表示は 0.5 秒間隔程度にしてください。
`gpuTimeMs` は `engine.renderer.skinningTiming = true` かつ timestamp-query 対応時のみ。

## 6. パフォーマンスのコツ

- 頂点数が少ない（数百）場合は CPU の方が速いことがある。`auto` か CPU を使う。
- Joint Matrix は変更分だけ upload される。Animation が止まれば dispatch も止まる。
- 不要に大きい Joint 数・頂点数を避ける。
- GPU 出力の readback（`readSkinnedData`）はテスト用。毎フレーム呼ばない。
- Skinned Mesh の bounds はバインドポーズ。大きく動く場合はカリングに注意。

## 7. glTF

```js
const doc = MassiveEngine.parseGLTF(json, bin);
const prim = doc.meshes[0].primitives[0];
const { skeleton } = MassiveEngine.gltfSkinToSkeleton(json, 0);
const bind = skeleton.bindMesh(mesh, { indices: prim.joints, weights: prim.weights });
```

JOINTS_0 / WEIGHTS_0 / joint 階層に対応。animation channel の自動変換は未対応。
詳細は `GLTF_SKINNING.md`。

## 8. テスト

| 種類 | コマンド |
|---|---|
| 単体（モック） | `npm test` |
| 実 GPU | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-skinning.mjs` |
| ベンチ | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-skinning-bench.mjs` |

`adapterMode` が `swiftshader` の場合はソフトウェア実装で、実 GPU の結果ではありません。

## 9. トラブルシューティング

| 症状 | 対処 |
|---|---|
| メッシュが動かない | `skin.update()` が毎フレーム呼ばれているか。`effectiveMode` が gpu か |
| CPU と見た目が違う | 同じ Joint Matrix か。bounds / カリングを確認 |
| `E_SKINNING` | 法線が無い Geometry。`computeNormals()` する |
| WebGL2 で GPU にならない | 仕様どおり。`effectiveMode === 'cpu'` を確認 |
| 頂点が 0 になる | bind 時のポーズが特異行列でないか。`computeJointMatrices` のエラーを確認 |
| デバイスロスト | Engine を作り直す（自動復帰なし） |

## 10. P3-E アップデート
- **法線変換**: 重み付き線形行列の逆転置（cofactor / det）へ改善。特異行列は安全にフォールバック。
  CPU ミラー（`skinVertexCPU`）と WGSL は同じ式で、実 GPU の最大誤差は位置 1.98e-7 / 法線 7.10e-8。
- **動的 Bounds**: ボーン単位のバインドポーズ AABB を Joint Matrix で変換して合成する保守的境界を
  `Mesh.skinnedBounds` に反映。頂点 readback なし・O(bones) で、フラスタムカリングがポーズに追従する。
- **glTF Animation**: `parseGLTF()` が `animationClips` を返す。translation / rotation / scale、
  LINEAR / STEP / CUBICSPLINE（値のみ・tangent 近似）。
- **大規模計測**: 1K〜120K 頂点 + 4 キャラクター（`GPU_BENCHMARKS.md`）。
- **統合**: GPU Particle / GPU Culling と同一 Scene で共存（`tests/browser/run-integration.mjs`）。
- Tangent Skinning と 8 influence は未対応（`KNOWN_ISSUES.md` に調査結果）。
