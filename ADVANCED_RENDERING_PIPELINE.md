> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# ADVANCED RENDERING PIPELINE（P4-D）

対象: `WebGPUBackend.render()` と各 Compute パス。

## 1. パス順序（1 フレーム）

同一 CommandEncoder 内。Compute は Render より前、HZB 生成は Render の後。

| # | 処理 | Pass | 主な入力 | 主な出力 |
|---|---|---|---|---|
| 1 | Scene Update | CPU | Scene Graph | world matrices |
| 2 | GPU Scene Data Update | CPU | 動的 Transform | Instance Buffer（差分） |
| 3 | Frustum Culling | Compute | camera VP | 可視リスト / args |
| 4 | Meshlet / Cluster Culling | Compute | Meshlet, Cluster | 可視 Meshlet |
| 5 | Normal Cone Culling | Compute | cone, camera | 可視 Meshlet |
| 6 | HZB Generation | Compute | 前フレーム深度 | HZB mip |
| 7 | Occlusion Culling | Compute | HZB（前フレーム） | 可視リスト |
| 8 | LOD Selection | Compute | distance, lodDistances | meshLod |
| 9 | Visibility Buffer | Compute | 上記の結果 | commands / args |
| 10 | Draw Command Generation | Compute | 可視 Meshlet | command buffer |
| 11 | Indirect Drawing | Render | args | 描画 |
| 12 | Final Rendering | Render | color / depth | 画面 |

実装上の順序:
- **Render 前**: Skinning → Meshlet → GPU Driven（LOD → Cull → finalize）→ Instanced Culling。
- **Render**: 通常 Mesh / Instanced / Particle / Meshlet / GPU Driven（Indirect）→ pass.end。
- **Render 後**: 現在の深度から HZB を生成（次フレームの Occlusion 用）→ blit → submit。

## 2. Buffer 依存関係

```
meshLod ──▶ cullMeshlets ──▶ commands ──▶ args ──▶ drawIndirect
                 ▲                │
HZB（前フレーム）─┘                ▼
                             visibleMeshlets ──▶ vertex shader
Object / Instance / Meshlet / Cluster ──────────▶ vertex shader
```

- `selectLod` は `cullMeshlets` より前に実行される（別 dispatch）。
- `finalizeCommands` は `cullMeshlets` の後に実行される。
- HZB は前フレームの深度なので、今フレームの Render とは独立。
- 深度テクスチャは HZB 生成の入力で、RenderPass の出力。

## 3. 同期点

- Compute → Render: 同じ CommandEncoder 内のコマンド順序。
- 深度 → HZB: RenderPass の後。
- CPU → GPU の uniform / args クリア: `queue.writeBuffer` は submit より前。
- Readback: 描画経路では行わない（統計表示のみ）。

## 4. フォールバック

| 状況 | 動作 |
|---|---|
| WebGPU Compute なし（WebGL2） | 既存 Mesh 描画。GPU 機能は effectiveMode で off を明示 |
| HZB 未生成 / カメラ移動直後 | Occlusion を無効化して描画 |
| Meshlet Pipeline 未準備 | 通常 Mesh 描画 |
| GPU Driven Pipeline 未準備 | 通常 Scene 描画（GPU Driven Object は描画されない） |
| Command Overflow | 上限まで描画し、残りを stats.overflow に記録 |
| Device Lost | 描画停止。各操作は E_DEVICE_LOST |

## 5. 検証

- `tests/browser/run-final-qa.mjs` が Advanced Lab で 12 段階の有効状態を確認。
- `run-integration.mjs` が Particle + Culling + Skinning の共存を確認。
- `run-gpu-driven.mjs` が Command 生成 → Indirect Draw → 描画を確認。
- `run-occlusion.mjs` / `run-meshlets.mjs` が HZB / Meshlet を個別に確認。
