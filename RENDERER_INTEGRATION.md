> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# RENDERER INTEGRATION（P3-C GPU Culling）

対象: `src/render/backends/webgpu.js` の `render()` / `_instanced()` / `_prepareInstancedCulling()`。

## 1. 概要

GPU Culling の結果を「計算しただけ」で終わらせず、**同じフレームの描画コマンドへ反映**する。

- 描画前に ComputePass を 1 回エンコードし、可視インスタンスを compaction。
- その結果を `drawIndirect` / `drawIndexedIndirect` の instanceCount として使う。
- CPU はインスタンス数を読み戻さない（描画経路に readback が無い）。
- 通常描画との切替は `cullingMode`（既定 `disabled`）。

## 2. 1 フレームの流れ（WebGPUBackend.render）

```
scene.updateMatrices()
camera.updateCamera(W/H)
Frustum を camera.viewProjection から更新
scene.collect()
encoder = createCommandEncoder()
  ├─ [cullingMode != disabled] 各 InstancedMesh:
  │     _instanced(mesh)  … 必要なら matrix/color をアップロード
  │     params uniform を書く:
  │        6 平面, geometry.bounds.center/radius, count, mesh._world
  │     args = [vertexCount or indexCount, 0, 0, 0]
  │     stats = [0, 0, count, 0]
  │     ComputePass:
  │        frustum × ワールド境界球を判定
  │        可視: atomicAdd(args.instanceCount), outMatrix[idx]=m, outColor[idx]=c
  │     （timestamp 有効時のみ query resolve）
  │
  ├─ RenderPass（既存）
  │     シーン描画（不透明/透明）
  │     InstancedMesh:
  │       plan.mode === 'gpu' → setVertexBuffer(cull buffers) + drawIndirect
  │       plan.mode === 'cpu' → setVertexBuffer(cull buffers) + draw(visible)
  │       それ以外            → 既存の全インスタンス draw
  │     GPU Particle（P3-B）
  │
  └─ blit pass → submit
```

ComputePass と RenderPass は同じ `encoder` 内に順番に記録されるため、
WebGPU のコマンド順序で Compute の書き込みが draw に可視になる。

## 3. バッファ

`InstancedMesh` の GPU エントリ（`mesh._gpu.get(backend)`）に追加:

| buffer | usage | 役割 |
|---|---|---|
| 既存 matrix | VERTEX \| COPY_DST \| **STORAGE** | 入力インスタンス行列（ローカル） |
| 既存 color | VERTEX \| COPY_DST \| **STORAGE** | 入力色 |
| outMatrix | VERTEX \| STORAGE \| COPY_DST | 可視インスタンスの compaction 先 |
| outColor | VERTEX \| STORAGE \| COPY_DST | 同上（色） |
| args | INDIRECT \| STORAGE \| COPY_DST \| COPY_SRC | `[count, instanceCount, first, 0, 0]` |
| visibility | STORAGE \| COPY_DST \| COPY_SRC | インスタンスごとの 0/1 |
| stats | STORAGE \| COPY_DST \| COPY_SRC | visible / culled / total |
| params | UNIFORM \| COPY_DST | 192 bytes |
| timestamps | QUERY_RESOLVE \| COPY_SRC | timestamp-query 対応時のみ |

バッファは `InstancedMesh` の capacity に追従し、`dispose()` で解放される。

## 4. Compute シェーダ（`instancedCullingShader`）

インスタンスごとに:

```wgsl
world = params.world * matrices[i]
center = (world * vec4(params.sphere.xyz, 1)).xyz
radius = params.sphere.w * max(length(world[0].xyz), length(world[1].xyz), length(world[2].xyz))
if (6 平面すべてで dot(pl.xyz, center) + pl.w >= -radius) {
  idx = atomicAdd(&args.instanceCount, 1)
  outMatrices[idx] = matrices[i]
  outColors[idx] = colors[i]
  visibility[i] = 1
} else {
  visibility[i] = 0
}
```

`outMatrices` はローカル行列のまま。Render の `obj.model` が InstancedMesh のワールド行列を
適用するので、二重変換にならない。

## 5. モード別の描画

| mode | 判定 | 描画 |
|---|---|---|
| `disabled` | なし | `draw` / `drawIndexed`（全インスタンス） |
| `cpu` | `cullInstancesCPU()` | compacted バッファを `draw` / `drawIndexed`（可視数） |
| `gpu` | WGSL Compute | `drawIndirect` / `drawIndexedIndirect` |
| `auto` | オブジェクト数で選択 | 上記のいずれか |

`mesh.frustumCulled === false` の場合は常に `disabled`（ユーザーの意図を尊重）。

## 6. 統計

`backend.stats`（フレームごと）:

- `indirectDraws`: Indirect Draw の回数
- `gpuCulledMeshes`: GPU カリングした InstancedMesh 数
- `culledInstances`: CPU モードで除外したインスタンス数
- `instances`: 実際に draw したインスタンス数（GPU モードは未知のため加算しない）

GPU モードの可視数は `readInstancedCullingStats(mesh)` の明示的な readback で取得する。

## 7. 読み戻し API

```js
const st = await engine.renderer.readInstancedCullingStats(im);
// { total, visible, culled, gpuTimeMs }
```

- args 16 bytes（+ timestamp 16 bytes）を staging buffer へ copy → mapAsync。
- 描画経路ではなく、デモ/ベンチ/テストの表示用。
- `gpuTimeMs` は `cullingTiming = true` かつ timestamp-query 対応時のみ。既定 false。

## 8. 制約

- WebGPU core には multi-draw が無いため、通常メッシュの個別 draw を GPU で減らすことはできない。
  本統合は「同一ジオメトリのインスタンス集合」を対象とする。
- InstancedMesh の source バッファが `maxStorageBufferBindingSize` を超える場合は GPU/CPU カリングを
  行わず通常描画にフォールバックする（エラーにしない）。
- `outMatrix` / `outColor` の容量は `InstancedMesh` の capacity。可視数は capacity 以下。
- `resize`（InstancedMesh の容量拡張）時は culling バッファを作り直す。
- BindGroup の再生成が必要なのは capacity 変更時のみ（`_freeInstancedCulling` → `_ensureInstancedCulling`）。
- Occlusion / HZB / LOD は未実装。拡張点は `GPU_CULLING_ARCHITECTURE.md`。
