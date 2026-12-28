> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU SKINNING API REFERENCE（P3-D）

対象: `src/gpu-skinning.js`, `src/skeleton.js`。公開名は `MassiveEngine.*` から利用できます。

## 1. クイックスタート

```js
const engine = new MassiveEngine.Engine({ canvas, backend: 'webgpu' });
await engine.initializeAsync();

// 既存の Skeleton / Mesh / bindMesh を使う
const binding = skeleton.bindMesh(mesh, { indices: JOINTS_0, weights: WEIGHTS_0 });

const skin = await engine.skinning.create({
  mesh, skeleton, binding: binding.binding,
  mode: 'gpu'          // 'cpu' | 'gpu' | 'auto'
});

skin.effectiveMode;    // 'gpu'（WebGL2 では 'cpu'）
skin.update();         // Joint Matrix 計算 + 変更分 upload（通常は engine が毎フレーム呼ぶ）
skin.dispose();
```

`bindMesh()` は mesh.geometry をスキン用コピーに差し替えます。GPU モードでは CPU はその頂点を
書き換えません（`updateSkins()` が skip）。`binding.dispose()` で元に戻ります。

## 2. SkinningManager（`engine.skinning`）

| メンバ | 説明 |
|---|---|
| `create(config)` → `Promise<GPUSkinningSystem>` | システム作成。WebGL2 でも `cpu` に落ちて成功する |
| `supported` | バックエンドが GPU Compute に対応しているか |
| `count` / `systems` | 生存システム |
| `defaultMode` | 新規システムの既定モード（`auto`） |
| `autoGpuThreshold` | auto の頂点しきい値（既定 512） |
| `setAutoGpuThreshold(n)` | しきい値変更 |
| `dispose()` | 全システム破棄（冪等） |

### create の config

| キー | 既定 | 説明 |
|---|---|---|
| `mesh` | 必須 | `bindMesh` した Mesh |
| `skeleton` | 必須 | `Skeleton` |
| `binding` | 必須 | `bindMesh()` が返した `binding` |
| `mode` | manager.defaultMode | `cpu` / `gpu` / `auto` |
| `workgroupSize` | 64 | Compute の workgroup size |
| `autoThreshold` | manager.autoGpuThreshold | auto のしきい値 |
| `label` | `''` | ラベル |

## 3. GPUSkinningSystem

### プロパティ

| 名前 | 内容 |
|---|---|
| `vertexCount` / `jointCount` | 頂点数 / Joint 数 |
| `mode` / `effectiveMode` | 要求モード / 実際のモード |
| `gpuSupported` | WebGPU Compute が使えるか |
| `bufferBytes` | GPU バッファ合計 |
| `stats` | 累計 dispatch、invocation、upload、Joint 更新時間、lastError |
| `statsSnapshot` | stats + bufferBytes + gpuReady |

### メソッド

| メソッド | 説明 |
|---|---|
| `setMode(mode)` → `Promise` | モード切替。`gpu` なら GPU リソースを遅延初期化 |
| `update()` | Joint Matrix を計算し、変更分だけ upload。変化があれば次回 dispatch 対象 |
| `readStats()` → `Promise` | `{ vertexCount, jointCount, dispatches, invocations, jointUploads, uploadBytes, jointUpdateMs, gpuTimeMs }` |
| `readSkinnedData()` → `Promise<{positions, normals}>` | デバッグ用 readback（描画経路では使わない） |
| `enableGpuTiming()` | timestamp-query 対応時のみ |
| `dispose()` | 冪等。binding を CPU モードへ戻す |

`gpuTimeMs` は `engine.renderer.skinningTiming = true` かつ timestamp-query 対応時のみ。

## 4. 低レベルクラス

| クラス | 役割 |
|---|---|
| `GPUSkinningBuffer` | Source / JointIndex / SkinWeight / Skinned / params の集約 |
| `SourceVertexBuffer` | バインドポーズの position / normal（storage） |
| `JointIndexBuffer` | JOINTS_0（u32 × 4 / 頂点） |
| `SkinWeightBuffer` | WEIGHTS_0（f32 × 4 / 頂点） |
| `SkinnedVertexBuffer` | Compute 出力（VERTEX \| STORAGE \| COPY_DST \| COPY_SRC） |
| `JointMatrixBuffer` | Joint 行列。可変容量・変更範囲 upload・差分比較 |
| `GPUSkinningPipeline` | ComputePipeline と BindGroup |
| `SkinningMaterialIntegration` | Renderer へ position/normal を bind |

### 純関数

```js
MassiveEngine.skinVertexCPU(position, normal, joints, weights, jointMatrices, jointCount);
// → { position: [x,y,z], normal: [x,y,z] }
```

WGSL と同じ順序・同じ正規化の JS ミラー（テスト・ベンチ用）。

## 5. Skeleton の追加 API

| メソッド | 説明 |
|---|---|
| `computeJointMatrices(binding, out?)` | `{ matrices: Float32Array, jointCount }`。CPU/GPU 共通 |
| `updateSkins()` | 既存 CPU LBS。`binding.gpuSkinning` がある binding は skip |

`binding.gpuSkinning` は GPU システムが設定する内部フィールドです。

## 6. glTF

```js
const doc = MassiveEngine.parseGLTF(json, bin);
const prim = doc.meshes[0].primitives[0];
prim.joints;   // Uint32Array（JOINTS_0）
prim.weights;  // Float32Array（WEIGHTS_0）
doc.skinDefinitions; // [{ index, name, joints, skeleton, inverseBindMatrices }]

const { skeleton, inverseBindMatrices } = MassiveEngine.gltfSkinToSkeleton(json, 0);
```

## 7. エラーコード

| コード | 意味 |
|---|---|
| `E_SKINNING` | GPU Skinning の初期化・法線不足など |
| `E_BACKEND_NOT_READY` | バックエンド初期化前 |
| `E_DISPOSED` | 破棄済みシステム / binding |
| `E_BUFFER_LIMIT` | Joint / 頂点バッファが GPU 上限超過 |
| `E_DEVICE_LOST` | デバイスロスト後の操作 |
| `RangeError` / `TypeError` | 設定・引数の不正 |

## 8. 制限

- WebGL2 は常に CPU モード（`effectiveMode === 'cpu'`）。
- Tangent は未対応（Geometry に属性が無い）。
- Skinned Mesh の bounds はバインドポーズのまま。
- `mode: 'gpu'` でも描画されないメッシュ（フラスタム外）は dispatch しない。
- Non-uniform scale の法線は CPU と同じ近似。
