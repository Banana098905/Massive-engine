> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# OCCLUSION CULLING ARCHITECTURE（P4-A）

最終更新: P4-A Occlusion Culling / HZB
対象: `src/hzb.js`, `src/hzb-shaders.js`, `src/gpu-culling.js`, `src/gpu-culling-shaders.js`, `src/render/backends/webgpu.js`

## 1. スコープ

P4-A は P3-C の GPU Frustum Culling を HZB（Hierarchical Z-Buffer）による Occlusion Culling へ拡張する。

- 実装: WebGPU の GPU HZB 生成 + GPU Occlusion 判定 + `InstancedMesh` の Indirect Draw への反映。
- 実装: CPU HZB（`HierarchicalZBuffer`）と CPU 遮蔽判定（テスト済み・standalone）。
- 未実装: WebGL2 / CPU の**描画ループへの** Occlusion 統合（深度 readback が無いため。理由を明記）。
- 未実装: Occlusion を通常 Mesh の個別 draw に適用（WebGPU core に multi-draw が無い）。

## 2. コンポーネント

```
CullingManager (engine.culling)
  ├─ mode            : disabled | cpu | gpu | auto      （Frustum 経路）
  ├─ occlusionMode   : off | gpu | cpu | auto           （Occlusion 要求）
  ├─ effectiveOcclusionMode : 実際に描画で使う方式（WebGPU gpu / それ以外 off）
  └─ GPUCullingSystem（任意の Bounding Volume）

WebGPUBackend
  ├─ HZB（r32float mip チェーン、depth → pyramid）
  ├─ InstancedMesh culling shader（Frustum + HZB、compaction、indirect args）
  └─ readback API（args / stats / timestamp / HZB level0）

HierarchicalZBuffer（CPU）
  └─ 深度画像 → mip 集約 → sphere/AABB 遮蔽判定（テスト・フォールバック用）
```

## 3. 1 フレームの流れ

```
render():
  1. Frustum 更新（camera.viewProjection）
  2. InstancedMesh ごとに ComputePass（前フレームの HZB を使用）
       - Frustum 判定（任意）
       - HZB Occlusion 判定（任意）
       - 可視インスタンスを compaction、args.instanceCount を GPU が書く
  3. RenderPass（drawIndirect / drawIndexedIndirect）
  4. このフレームの深度から HZB を生成（次フレーム用）
  5. blit
```

- HZB は**前フレームの深度**から作られる（1 フレーム遅延）。古典的な temporal HZB。
- 誤判定を避けるため、以下を守る:
  - HZB は各階層で **最大深度**（最も遠い遮蔽物）を保存する。
  - オブジェクトの画面矩形が大きすぎる場合は判定しない。
  - ワールド半径にマージン（既定 0.5）を加える。
  - 深度バイアス（既定 0.0005）を加える。
  - カメラの viewProjection が前回の HZB 生成時から変化しすぎた場合は、そのフレームの Occlusion を無効化する
    （`occlusionTemporalThreshold = 0.05`）。
- 「不確実なら描画する」側に倒す。

## 4. GPU 判定の詳細

インスタンスごとに:

```
world = meshWorld * instanceMatrix
center = world * localCenter
radius = localRadius * maxColumnLength(world)
project 8 corners of (center, radius + margin) by viewProjection
  → screen rect（clamp）、minDepth
if rect too large or behind camera or depth outside (0,1): not occluded
level = clamp(floor(log2(max(rectW, rectH) * level0Size)), 0, mipCount-1)
occluder = HZB[level] at rect center
occluded = occluder < 1 && minDepth > occluder + depthBias
```

- 球の 8 隅 AABB を使うため回転に依存しない。
- HZB のテクセルは画面矩形より大きいことがあり、その最大深度は矩形の最大深度以上 → 判定は保守的。
- HZB level 0 は深度の半解像度（2×2 最大集約）。

## 5. Modes

| Occlusion 要求 | WebGPU | WebGL2 |
|---|---|---|
| `off` | 無効 | 無効 |
| `gpu` | GPU HZB + GPU 判定 | `off`（理由を `occlusionFallbackReason` に表示） |
| `cpu` | `off`（CPU HZB は standalone のみ） | `off` |
| `auto` | GPU | `off` |

Frustum Culling は `setFrustumCulling(bool)` で独立に ON/OFF できる。

## 6. 将来拡張（未実装）

- 通常 Mesh への Occlusion（multi-draw / GPU driven が必要）。
- Depth prepass → 同フレーム HZB（遅延を無くす）。
- HZB の occlusion を compute で行う汎用 CullingSystem への統合。
- Hi-Z の保守的ラスタライズ（AABB ではなく実際の画面被覆）。
- Meshlet / Cluster Culling、LOD 選択。
- WebGL2 の CPU Occlusion（深度テクスチャ + readback の設計が必要）。
- カメラ相対座標での大規模ワールド対応。

空の API だけを提供することはしていない。
