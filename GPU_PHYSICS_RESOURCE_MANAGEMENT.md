> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU PHYSICS RESOURCE MANAGEMENT（P5-A）

対象: `GPUPhysicsManager`, `GPUPhysicsResourceManager`, `GPUPhysicsBuffer`, `GPUStateBuffer`, `GPUPhysicsPipeline`。

## 1. リソース

| リソース | 所有 | usage | 解放 |
|---|---|---|---|
| State buffer（192 B × maxBodies） | `GPUStateBuffer` | STORAGE \| COPY_DST \| COPY_SRC | `dispose()` / World.dispose |
| Params uniform（96 B） | `GPUPhysicsBuffer` | UNIFORM \| COPY_DST \| COPY_SRC | 同上 |
| Instance 出力 | InstancedMesh の matrix buffer | VERTEX \| COPY_DST \| STORAGE \| COPY_SRC | InstancedMesh.dispose |
| Compute Pipeline / BindGroup | `GPUPhysicsPipeline` | — | World.dispose |
| Timestamp query / resolve | `GPUPhysicsPipeline` | QUERY_RESOLVE \| COPY_SRC | World.dispose |

すべて既存 `ResourceRegistry`（`backend.createBuffer`）経由で追跡される。

## 2. ライフサイクル

- `create()` … World 生成 + `initialize()`。
- 容量は `maxBodies` で固定。`ensureCapacity` は body 数が capacity を超えた場合のみ再確保。
- step ごとに Buffer を作り直さない（実 GPU テストで容量不変を確認）。
- `destroy(world)` / `dispose()` は冪等。
- `resetState()` は Buffer を保持したまま状態だけ戻す。

## 3. Device Lost

- `GPUDevice.lost` は既存 WebGPU バックエンドが監視する。
- `step` / `readState` / `readTiming` は `E_DEVICE_LOST`（または readback 中断時 null）。
- 自動復帰は無い。新しい Engine を作る。
- 復帰可能なのは再生成可能な内部リソースのみで、World の状態は再作成が必要。

## 4. CPU / GPU 同期

- 初期状態・変更時のみ upload（`_stateDirty`）。
- GPU → CPU は `readState()` の明示 readback のみ。描画経路では使わない。
- instance 出力は GPU 内で完結し、描画のための readback をしない。
- `readTiming()` は 16 bytes の明示 readback（統計用）。

## 5. メモリ

- state: `maxBodies × 192` bytes。
- params: 96 bytes。
- instance 出力: `maxBodies × 64` bytes（InstancedMesh 側）。
- 512 body で state 98,304 bytes + params 96。

## 6. 検証

- 単体: 容量拡張、instance 出力上限、dispose、Device Lost。
- 実 GPU: Buffer 再利用（容量不変）、instance 出力、Device Lost。
