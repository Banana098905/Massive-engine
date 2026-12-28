> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# INDIRECT DRAWING（P4-C）

対象: `WebGPUBackend._prepareGPUDriven()` / `_encodeGPUDrivenDraws()`、`GPUDrawCommandBuffer`。

## 1. WebGPU の制約

- `drawIndirect(indirectBuffer, indirectOffset)` と `drawIndexedIndirect` は利用できる。
- **multi-draw indirect は WebGPU core には無い**。1 回の draw で複数の command を実行するには、
  vertex shader が command buffer を読んで頂点を解決する方式（本実装）を使う。
- args buffer は `INDIRECT | STORAGE | COPY_DST | COPY_SRC` が必要。
- offset は 4 の倍数。group ごとに 16 bytes の args を持つ。
- Compute と Render は同じ CommandEncoder 内で順序付けされる。

## 2. 本実装の方式

1. Compute が group ごとの args.instanceCount を書く。
2. Render は group ごとに 1 回 `drawIndirect(args, group * 16)`。
3. Vertex shader は `instance_index` で command を引き、Object / Meshlet / 頂点を解決する。

この方式では Draw Call は Material group 数に比例し、Object 数・Meshlet 数には比例しない。

## 3. CPU モード

`indirect: false` または `mode: 'cpu'`:

- CPU で `generateDrawCommandsCPU()` を実行。
- packed command と group ごとの args をアップロード。
- `draw(vertexCount, instanceCount)` で直接描画。

GPU で計算した instanceCount を CPU が読む必要はない。

## 4. 制限

- group をまたぐ command を 1 draw にまとめることはできない。
- 間接 dispatch（`dispatchWorkgroupsIndirect`）は未使用。
- args の instanceCount は overflow 時に上限を超えるため、finalize で clamp + shader で防衛。
- WebGL2 には Indirect Drawing が無い（`drawArraysInstanced` 等の直接描画のみ）。
