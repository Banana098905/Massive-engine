> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU CULLING ARCHITECTURE（P3-C）

最終更新: P3-C GPU Frustum Culling
対象: `src/gpu-culling.js`, `src/gpu-culling-shaders.js`, `src/render/backends/webgpu.js`, `src/engine.js`

## 1. スコープ

P3-C は P3-A Compute Core の上に **汎用 GPU Frustum Culling** を実装し、
P3-B の GPU Particle と同じ WebGPU バックエンドへ統合します。

- 汎用 `GPUCullingSystem`: 任意の Bounding Sphere / AABB を GPU で可視判定。
- `InstancedMesh` 統合: インスタンス境界球を GPU で判定し、可視インスタンスだけを
  描画バッファへ compaction し、**Indirect Draw** の instanceCount を GPU が書く。
- WebGL2 は Compute 非対応のため GPU Culling を偽装せず、CPU Frustum Culling へ明示的に落とす。

Occlusion Culling / HZB / LOD / Meshlet / Cluster Culling は未実装（拡張点のみ）。

## 2. コンポーネント

```
CullingManager (engine.culling)
  ├─ mode: disabled | cpu | gpu | auto
  ├─ effectiveMode（WebGL2 では gpu/auto → cpu）
  └─ GPUCullingSystem × N（任意の Bounding Volume）
        ├─ CullingBuffer
        │    ├─ objects         (64 B/object)
        │    ├─ visibility      (u32)
        │    ├─ visibleIndices  (u32 compaction)
        │    ├─ stats           (visible/culled/total)
        │    └─ args            (indirect draw args)
        ├─ CullingPipeline（sphere / AABB の Compute）
        └─ VisibilityResult（readback）

WebGPUBackend（Renderer Integration）
  └─ InstancedMesh
       ├─ source matrix / color（STORAGE|VERTEX）
       ├─ cull matrix / color（compaction 先、VERTEX|STORAGE）
       ├─ args（INDIRECT|STORAGE）
       ├─ visibility / stats
       └─ params（frustum 6 平面 + ローカル境界球 + world 行列）
```

Frustum / Bounding Volume の数学クラス:

- 既存 `Frustum`（`src/math.js`）: view-projection から 6 平面を抽出（GL 規約）。
- `FrustumPlane`: 正規化平面、点/球/AABB 判定。
- `BoundingSphere`: center + radius、`transform(matrix)` でワールド変換。
- `BoundingBox`: min/max、8 隅変換による保守的なワールド AABB。

## 3. 汎用 CullingSystem の流れ

1. `setObject(i, { sphere | box, id })` が 64-byte レコードを GPU へ書く。
2. `updateCamera(camera)` が `camera.viewProjection` から 6 平面を uniform へ。
3. `dispatch()` が ComputePass を 1 回発行。
   - 各 invocation = 1 object。
   - Sphere: 6 平面すべてで `dot(n, center) + d >= -radius`。
   - AABB: 平面ごとに正の頂点（positive vertex）を選んで判定。
   - 可視: `visibility[i] = 1`、`visibleIndices[atomicAdd] = i`、`args.instanceCount++`。
   - 不可視: `visibility[i] = 0`。
4. `readStats()` / `readVisibleIndices()` / `readVisibility()` は**明示的な readback**。
   毎フレームの自動 readback はしない。

## 4. InstancedMesh 統合

各インスタンスについて:

```
worldSphere.center = (meshWorld * instanceMatrix) * geometry.bounds.center
worldSphere.radius = geometry.bounds.radius * maxColumnLength(meshWorld * instanceMatrix)
```

- 回転・非一様スケールを含む行列から最大列長を半径に掛けるため、回転しても取りこぼさない。
- 可視インスタンスの**ローカル**行列・色を compaction 先へコピー。
  （描画時の `obj.model` が InstancedMesh のワールド行列を適用するため）
- `args.vertexCount`（または indexCount）は CPU が設定し、
  `args.instanceCount` だけを GPU が atomic で書く。
- 描画は `drawIndirect` / `drawIndexedIndirect`。CPU はインスタンス数を知らなくてよい。

## 5. Culling Modes

| mode | 挙動 |
|---|---|
| `disabled` | 従来どおり全インスタンスを 1 draw で描画 |
| `cpu` | CPU で各インスタンスの境界球を判定し、可視分だけアップロードして直接 draw |
| `gpu` | GPU Compute で判定・compaction・Indirect Draw |
| `auto` | `count >= AUTO_GPU_THRESHOLD` なら GPU、`>= AUTO_CPU_THRESHOLD` なら CPU、未満は disabled |

既定は `disabled`（後方互換）。`engine.culling.setMode('gpu')` で有効化し、
`await engine.culling.ready()` でパイプライン準備を待つ。

`AUTO_GPU_THRESHOLD = 4096`, `AUTO_CPU_THRESHOLD = 128`。これは
`GPU_CULLING_BENCHMARKS.md` の実測（4K 付近で GPU と CPU の描画コストが同等、16K 以上で GPU が有利）に
基づく**ヒューリスティック**で、性能を保証するものではない。`auto` の選択は
`effectiveCullingMode()` として統計・デモで確認できる。

## 6. WebGL2

- `computeSupported = false`。
- `CullingManager.setMode('gpu')` は要求を保持しつつ `effectiveMode = 'cpu'`。
- `GPUCullingSystem` の作成は `E_BACKEND_UNSUPPORTED`。
- デモ / 統計は「requested: gpu → effective: cpu」と表示し、GPU で実行したように見せない。
- 既存の CPU Frustum Culling（通常メッシュ・InstancedMesh のチャンク単位）はそのまま動く。

## 7. リソース管理

- 汎用 Culling のバッファ・uniform は既存 `ResourceRegistry` 経由（`BufferResource`）。
- InstancedMesh の culling バッファはメッシュの `_gpu` エントリに紐づき、
  `InstancedMesh.dispose()` / バックエンド破棄で解放。
- `CullingBuffer.dispose()` / `GPUCullingSystem.dispose()` / `CullingManager.dispose()` は冪等。
- デバイスロスト時は既存 P3-A の `ResourceRegistry.markLost()` に従い、
  dispatch / readback が `E_DEVICE_LOST`。

## 8. テスト

| 種別 | ファイル | 内容 |
|---|---|---|
| 単体（CPU/モック） | `tests/unit/gpu-culling.test.js` | 平面抽出（Perspective/Ortho）、Sphere/AABB 交差、Transform/Scale、CPU culling、空シーン、Visibility readback、モード解決、WebGL2 非対応 |
| 実 GPU | `tests/browser/run-culling.mjs` | GPU vs CPU の可視数一致、Indirect Draw、モード別描画、プリセット不要、リソース解放、WebGL2 フォールバック、デモ |
| ベンチ | `tests/browser/run-culling-bench.mjs` | Disabled / CPU / GPU の比較 |

## 9. 将来拡張

構造上の拡張点:

- **Occlusion / HZB**: depth pyramid を CullingPipeline の追加 binding として渡し、
  同じ compaction 経路へ。`CullingBuffer` はそのまま使える。
- **LOD**: object レコードの `payload` に LOD 距離・メッシュ ID を入れ、
  Compute で LOD 選択 → 別 args へ書く。
- **Meshlet / Cluster**: instance の代わりに meshlet レコードを流し、同じ indirect 経路で描画。
- **GPU Driven Rendering**: compaction 先を描画バッファとして直接使う（本実装で一部実施済み）。
- **Large World**: カメラ相対座標で境界球を計算する（現状はワールド座標 f32）。

これらは未実装で、空 API だけを提供することはしていない。
