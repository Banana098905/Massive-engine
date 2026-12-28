> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# MESHLET RENDERER INTEGRATION（P4-B）

対象: `src/render/backends/webgpu.js` の `_prepareMeshlets()` / `_meshletRenderState()` / `render()`。

## 1. 描画フロー

```
Mesh を scene.collect() で取得（通常 Mesh と同じ）
  ↓
mesh.meshletHierarchy がある && meshletEnabled
  ↓
_prepareMeshlets(encoder, drawableMeshes, camera)
  ├─ LOD 選択（距離 + ヒステリシス）
  ├─ モード決定（cpu / gpu / auto）
  ├─ 前フレーム HZB による Occlusion（任意）
  ├─ GPU: params / args / stats を書き、Cluster → Meshlet の Compute
  └─ CPU: cullMeshletsCPU → visible list / args をアップロード
  ↓
RenderPass
  ├─ 通常 Mesh の代わりに Meshlet Render Pipeline を bind
  ├─ group0 frame / group1 object / group2 texture / group3 meshlet data
  ├─ GPU: drawIndirect(args)
  └─ CPU: draw(maxTriangles*3, visibleCount)
  ↓
HZB 生成（P4-A。次フレームの Occlusion 用）
```

## 2. 頂点シェーダ

`meshletRenderShader({ uv, vcolor })`:

```
mi = visibleMeshlets[instance_index]
m  = meshlets[mi]
if (vertex_index >= m.triangleCount * 3) → 縮退
corner = m.triangleOffset + vertex_index
word = triangleIndices[corner >> 2]
local = (word >> ((corner & 3) * 8)) & 255
gv = meshletVertices[m.vertexOffset + local]
position = positions[gv*3 ..]
normal   = normals[gv*3 ..]
world = obj.model * position
```

- `uv` / `color` は Geometry にある場合だけ binding を追加（シェーダバリアント）。
- Fragment は既存 `wgslFragmentBody()` をそのまま使用（ライティング・テクスチャ・フォグ）。

## 3. バインドグループ

| group | 内容 |
|---|---|
| 0 | Frame uniform（既存） |
| 1 | Object uniform（dynamic offset、既存） |
| 2 | Sampler + Texture（既存） |
| 3 | meshlet descriptor / packed triangles / meshlet vertices / visible meshlets / positions / normals / [uv] / [color] |

- group3 の BGL はフラグ（uv / vcolor）ごとに作成。
- Pipeline layout は既存の `_bgl0` / `_bgl1` / `_bgl2` + group3 の明示 BGL。
- Object uniform は dynamic offset のため、`layout:'auto'` では互換にならない。明示 BGL が必要。

## 4. バッファ

| バッファ | usage | 内容 |
|---|---|---|
| meshlet descriptors | STORAGE \| COPY_DST | 96 B × meshlets |
| meshlet vertices | STORAGE \| COPY_DST | u32 |
| triangle indices | STORAGE \| COPY_DST | packed u32 |
| clusters | STORAGE \| COPY_DST | 64 B × clusters |
| visibility | STORAGE \| COPY_DST \| COPY_SRC | cluster / meshlet / visible list |
| stats | STORAGE \| COPY_DST \| COPY_SRC | 8 u32 |
| args | INDIRECT \| STORAGE \| COPY_DST \| COPY_SRC | 4 u32 |
| params | UNIFORM \| COPY_DST | 288 B |

Geometry の position / normal / uv / color は `VERTEX | STORAGE` で作られ、
Meshlet Render Pipeline から storage として読める（既存の Mesh 描画にもそのまま使える）。

## 5. 統計

`backend.stats`（フレーム）:

- `meshletDraws`: Meshlet 描画した Mesh 数
- `indirectDraws`: Indirect Draw の回数（Culling と合算）
- `meshletClusters`: （未使用の予約）

`readMeshletCullingStats(mesh)`:

| フィールド | 意味 |
|---|---|
| `total` | 選択 LOD の Meshlet 総数 |
| `visible` | 可視 Meshlet 数（args.instanceCount） |
| `culled` | Frustum / Cluster で除外 |
| `occluded` | HZB で除外 |
| `coneCulled` | Normal Cone で除外 |
| `clustersVisible` | 可視 Cluster 数 |
| `selectedLod` | 選択 LOD |
| `visibleTriangles` | 可視 Meshlet の三角形数（GPU atomic、実測） |
| `gpuTimeMs` | Culling Compute の GPU 時間（timestamp 時） |
| `lodMs` / `lodSwitches` / `sse` | LOD 選択の CPU 時間・切替回数・推定 SSE |

`visibleTriangles` は GPU が加算した実測値。頂点シェーダの invocation 数は
`visible * maxTrianglesPerMeshlet * 3` の**上限推定**で、実測ではない。

## 6. 既存機能との共存

- 通常 Mesh / InstancedMesh / GPU Particle / GPU Skinning と同じ Scene で動作する。
- Meshlet 描画と Instanced Culling は同じ RenderPass で、それぞれ別の draw を使う。
- HZB は P4-A と共有（二重生成しない）。
- Meshlet と GPU Skinning を同じ Mesh に同時適用することは未対応。

## 7. フォールバック

以下の場合は通常 Mesh 描画に戻る:

- `meshletHierarchy` が無い / `meshletEnabled === false`
- Meshlet Pipeline が未準備（`prepareMeshletSupport()` 前）
- WebGL2（`_meshletPipelines` が無い）
- `mesh.type !== 'Mesh'`

エラーにはせず、見た目を壊さない。

## 8. 制約

- 1 Mesh につき 1 つの MeshletHierarchy（複数 LOD は内部に持てる）。
- 頂点属性は position / normal / uv / color のみ（tangent 等は未対応）。
- 透明マテリアルのソートは通常 Mesh と同じ（インスタンス内は未ソート）。
- Meshlet 描画は 1 draw / Mesh。複数 Mesh の統合描画は P4-C。
- GPU 可視数は readback でのみ取得。
