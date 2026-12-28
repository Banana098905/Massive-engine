> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU RESOURCE MANAGEMENT（P3-E）

対象: P3-A Compute Core / P3-B GPU Particle / P3-C GPU Culling / P3-D GPU Skinning。

## 1. 所有権の原則

| レイヤ | 所有するもの | 解放 |
|---|---|---|
| `ResourceRegistry`（`backend._registry`） | `createBuffer()` / `createTexture()` で作られた `BufferResource` / `TextureResource` 等 | `resource.dispose()` または `registry.disposeAll()`（backend.dispose） |
| Compute Core | `ComputePipeline`（参照カウント）、`ComputeBindGroup`、`StorageBuffer`（BufferResource のラッパー） | `dispose()` は冪等。Pipeline は参照 0 でキャッシュから削除 |
| GPU Particle | 粒子 StorageBuffer・Control・params uniform・render params・query set | `GPUParticleSystem.dispose()` |
| GPU Culling | 汎用: `CullingBuffer` の各 BufferResource・params。Instanced: InstancedMesh の `_gpu` エントリ内の raw buffer | `GPUCullingSystem.dispose()` / `InstancedMesh.dispose()` / backend.dispose |
| GPU Skinning | Source / JointIndex / Weight / Skinned / params / JointMatrix / timestamp | `GPUSkinningSystem.dispose()` |

- すべての `dispose()` は**冪等**（2 回目は `false`）。
- 同じリソースを二重に解放しない（`ResourceRegistry.remove()` が管理）。
- Engine の `dispose()` は `particles` / `culling` / `skinning` の Manager を先に破棄し、その後 Renderer を破棄する。

## 2. ライフサイクル

```
create:
  backend 初期化 → Resource 生成（Registry に add）→ Pipeline/BindGroup → system を backend に登録

毎フレーム:
  buffer は再利用（resize は容量が増えたときだけ）
  Joint Matrix は変更範囲のみ upload
  Compute → Render の順に同じ encoder で submit

dispose:
  登録解除 → BindGroup/Pipeline → Buffer → Registry から remove
```

- `maxParticles` / `workgroupSize` のように GPU リソース構成が変わる設定は再作成が必要。
- `StorageBuffer.resize()` は新しい BufferResource に差し替えるため、既存 BindGroup は無効（再作成が必要）。
- Pipeline はバックエンドのキャッシュで共有され、参照カウントで管理される。

## 3. デバイスロスト

`GPUDevice.lost` を WebGPU バックエンドが監視し、以下を行う:

- `backend.lost = true`、描画停止
- `ResourceRegistry.markLost()` で全リソースを `valid = false`
- `onDeviceLost(info)` 通知、Engine は `devicelost` イベントを出してループ停止

ロスト後の操作:

| 機能 | 結果 |
|---|---|
| Compute / StorageBuffer | `E_DEVICE_LOST` |
| GPU Particle update / readStats | `E_DEVICE_LOST` |
| GPU Culling dispatch / readStats | `E_DEVICE_LOST` |
| GPU Skinning update / readSkinnedData | `E_DEVICE_LOST` |
| Renderer.render | `false` |

## 4. 復帰（Recovery）

**自動復帰は実装していない。** 復帰できるのは「再生成可能なもの」だけ:

| リソース | 復帰 |
|---|---|
| GPU Device / Adapter | ❌ 新しい Engine を作る |
| エンジン内部の描画リソース（frame UBO、深度、カラーテクスチャ等） | ✅ 新しい Engine で再生成 |
| ユーザーが作った Buffer / Texture | ❌ CPU 側データが無いため復元不可（再作成が必要） |
| GPU Particle の状態 | ❌ 再作成（プリセット/設定から） |
| GPU Culling の可視性・InstancedMesh の culling buffer | ❌ 再作成 |
| GPU Skinning の出力・Joint Matrix | ❌ 再作成（Skeleton のポーズから再計算可能） |

存在しないリソースを「復帰した」と報告しない。WebGL2 のコンテキスト復元は既存の WebGL2 実装が行う
（ユーザー生成リソースは再生成されない）。

## 5. メモリ

- 1 粒子: 80 bytes + Control 16 bytes。
- Skinning: 頂点あたり source 24 B + joint index 16 B + weight 16 B + output 24 B = 80 B、
  加えて Joint 行列（64 B × Joint 数）と uniform。
- Culling: オブジェクトあたり 64 B + visibility 4 B + visible index 4 B。
  Instanced: インスタンスあたり source 80 B + cull 84 B（行列 64 + 色 16 + visibility 4）。
- 上限は GPU の `maxBufferSize` / `maxStorageBufferBindingSize` で検証し、超過は `E_BUFFER_LIMIT`。

## 6. 検証済みの項目（P3-E から）

- 全 GPU 機能の同一 Scene 実行後、手動破棄で `Registry` が 0 になる（実 GPU テスト）。
- `InstancedMesh.dispose()` で culling バッファが解放される。
- デバイスロストで Particle / Skinning / Culling がすべて `E_DEVICE_LOST`、描画が停止する。
- 各 `dispose()` の二重呼び出しが安全（単体テスト）。
- WebGL2 では Compute リソースを作らず CPU 代替 / `E_BACKEND_UNSUPPORTED`。

## 7. P4-A Occlusion / HZB のリソース

| リソース | 所有 | 解放 |
|---|---|---|
| Depth texture（TEXTURE_BINDING 追加） | WebGPUBackend | `_ensureDepth()` の再生成 / `dispose()` |
| HZB mip テクスチャ（r32float、STORAGE|TEXTURE|COPY_SRC） | WebGPUBackend `_hzb` | Resize で再生成、`_destroyHZB()` / `dispose()` |
| HZB timestamp query set / resolve buffer | WebGPUBackend `_hzb` | 同上 |
| Instanced culling: out matrix/color、args、visibility、stats、params、timestamp | InstancedMesh の `_gpu` エントリ | `InstancedMesh.dispose()` / backend.dispose |
| CPU HZB (`HierarchicalZBuffer`) | 利用者 | `dispose()`（配列を解放） |

- HZB は Resize で深度テクスチャが変わると再生成される。Culling の BindGroup は HZB view が
  変わったときだけ作り直す。
- Occlusion を使わない場合、HZB は作られない（`occlusionMode = 'off'`）。
- Device Lost 中の保留 readback は `AbortError` を安全に処理し、`E_DEVICE_LOST` または
  `null`（統計）として返す。存在しない復帰は行わない。
- 復帰可能/不能の分類はセクション 4 のまま（HZB と culling バッファは再作成が必要）。

## 8. P4-C GPU Driven Rendering のリソース

| リソース | 所有 | 解放 |
|---|---|---|
| Object / Instance Buffer | `GPUSceneData`（`GPUObjectBuffer` / `GPUInstanceBuffer`） | `scene.dispose()` / `gpuDriven.dispose()` |
| 共有 Meshlet / Cluster / 頂点属性 Buffer | `GPUMeshletBuffer` | 同上 |
| Mesh LOD Buffer | `GPUVisibilityBuffer` | 同上 |
| Draw Command / Indirect Args / Stats | `GPUDrawCommandBuffer` | 同上 |
| Compute Pipeline（selectLod / cull / finalize） | `WebGPUBackend`（P3-A キャッシュ） | `backend.dispose()` |
| Render Pipeline / BindGroup | `WebGPUBackend` のキャッシュ | `backend.dispose()` |

- `GPUDrivenManager.reset()` は古い Scene と Renderer 側キャッシュを破棄して作り直す。
- 動的 Object は Transform の差分（64 B）だけを更新し、全データを再送しない。
- Command overflow は描画を壊さず、`stats.overflow` に記録する。
- Device Lost 後の readback は `E_DEVICE_LOST`。復帰は新しい Engine が必要（セクション 4 の分類どおり）。
- WebGL2 では GPU Buffer を作らない（`commit()` が早期 return）。

## 9. P4-D 最終 QA での確認

- `AdvancedRenderingManager` は GPU リソースを所有しない（各 Manager の設定を伝播するだけ）。
- Advanced Rendering Lab で 300 フレーム連続動作 + 機能トグルを実行し、
  `ResourceRegistry` のリソース数が前後で変化しないことを確認（39 → 39）。
- Resize 時は深度テクスチャ再生成後、**HZB への参照を記録する前に** HZB を作り直す。
  これにより破棄済み HZB テクスチャの参照を防ぐ。
- Device Lost 後は Particle / Skinning / GPU Driven の各操作が `E_DEVICE_LOST`、描画は停止する。
- 自動復帰は実装していない（セクション 4 の分類どおり、新しい Engine が必要）。
