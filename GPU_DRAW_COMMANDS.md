> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU DRAW COMMANDS（P4-C）

対象: `src/gpu-driven.js` の `GPUDrawCommandBuffer`、`src/gpu-driven-shaders.js` の `cullMeshlets` / `finalizeCommands`。

## 1. Command 構造

16 bytes（4 × u32）:

| field | 内容 |
|---|---|
| objectIndex | Object descriptor の index |
| meshletIndex | グローバル Meshlet descriptor の index |
| groupId | Material group |
| lod | 選択 LOD（統計用） |

## 2. 生成

`cullMeshlets` は (Object × Meshlet slot) ごとに判定し、可視なら:

```
idx = atomicAdd(&args[group].instanceCount, 1)
if (idx < maxCommandsPerGroup) {
  commands[group * max + idx] = Command(...)
  stats.visible++
  stats.visibleTriangles += meshlet.triangleCount
} else {
  stats.overflow++
}
```

- group ごとに独立した command 領域を持つ。
- `args[group].vertexCount` は CPU が最大頂点シェーダ invocation 数として設定する。
- `args[group].instanceCount` は GPU が更新する。

## 3. Overflow 対策

- `instanceCount` は上限を超えて増える可能性があるため、`finalizeCommands` が
  `instanceCount = min(instanceCount, maxCommandsPerGroup)` に clamp する。
- Render vertex shader も `instance_index >= arrayLength(&commands)` を縮退させる二重防御。
- `stats.overflow` で取りこぼし数を確認できる。
- 上限は `max(1024, objects × maxMeshletsPerObject)` を 16 の倍数に丸め、最大 1,048,576。
  `GPUDrivenManager.setCommandLimit(n)` でテスト用に下げられる。

## 4. 読み戻し

```js
const st = await engine.gpuDriven.readStats();
// { overflow, tested, visibleMeshlets, clustersVisible, lodSwitches, groupCount,
//   occluded, visibleTriangles, args: [{vertexCount,instanceCount,...}], lods, stats }
```

- 32 bytes stats + groups × 16 bytes args + objects × 4 bytes LOD + timestamp 16 bytes。
- 描画経路では呼ばない（統計表示のみ）。

## 5. Indirect Draw

- GPU モード: `drawIndirect(args, group * 16)`。
- CPU モード（`indirect: false` または `mode: 'cpu'`）: CPU が command を生成し、
  `draw(vertexCount, instanceCount)` で直接描画する。
- Indirect ON/OFF の違いは「command 生成と instanceCount の決定を GPU が行うか」で、
  どちらも同じ command buffer / vertex shader を使う。
