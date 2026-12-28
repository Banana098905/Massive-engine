> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# ADVANCED RENDERING ARCHITECTURE（P4-D）

最終更新: P4-D Advanced Rendering Integration & Final QA
対象: `src/advanced-rendering.js` と P4-A〜P4-C の各 Manager。

## 1. レイヤ

```
Engine
 ├─ advanced  (AdvancedRenderingManager)   … 統合設定・能力・統計
 ├─ particles (ParticleManager, P3-B)
 ├─ culling   (CullingManager, P3-C / P4-A)
 ├─ skinning  (SkinningManager, P3-D)
 ├─ meshlets  (MeshletManager, P4-B)
 └─ gpuDriven (GPUDrivenManager, P4-C)

WebGPUBackend
 ├─ HZB / Occlusion
 ├─ Meshlet / Cluster Culling
 ├─ GPU Driven Command Generation / Indirect Draw
 ├─ GPU Particle
 └─ GPU Skinning
WebGL2Backend
 └─ 既存描画 + CPU 代替（対応範囲のみ）
```

`advanced` は各 Manager の実装を置き換えず、設定を伝播し、能力と effectiveMode を集約する。

## 2. 能力（Capabilities）

`engine.advanced.capabilities`:

| 機能 | WebGPU | WebGL2 |
|---|---|---|
| compute | true | false |
| particles | gpu | unsupported |
| skinning | gpu | cpu |
| frustumCulling | cpu（常に可） | cpu |
| occlusionCulling | gpu | off |
| meshletCulling | gpu | cpu-data-only |
| clusterCulling | gpu | cpu |
| normalConeCulling | gpu | cpu |
| lodSelection | gpu | cpu |
| gpuDrivenRendering | gpu | unsupported |
| indirectDrawing | true | false |
| hzb | gpu | off |

未対応を対応済みとして返さない。

## 3. 統合設定

```js
engine.advanced.setMode('auto');       // 'auto' | 'gpu' | 'cpu'
engine.advanced.setFeatures({
  frustum: true, occlusion: true, meshlet: true, cluster: true,
  normalCone: true, lod: true, indirect: true, particles: true, skinning: true
});
await engine.advanced.ready();
const stats = await engine.advanced.stats();
```

- `setMode` は culling / gpuDriven / meshlets / skinning の既定モードへ伝播する。
- `setFeatures` は Culling の Frustum / Occlusion、Meshlet と GPU Driven のオプションへ伝播する。
- `particles` / `skinning` のトグルは各 Manager の動作には直接影響しない（生成済みシステムの制御は各 API）。
- `stats()` は明示的な readback を含むため毎フレーム呼ばない。

## 4. 処理パイプライン

12 段階は `ADVANCED_RENDERING_PIPELINE` として固定:

`scene-update → gpu-scene-data-update → frustum-culling → meshlet-cluster-culling →
normal-cone-culling → hzb-generation → occlusion-culling → lod-selection →
visibility-buffer → draw-command-generation → indirect-drawing → final-rendering`

実際のパス順序と依存関係は `ADVANCED_RENDERING_PIPELINE.md`。

## 5. 共存

- GPU Particle / Meshlet / GPU Driven / Skinning / HZB は同じ Scene で共存する（P4-D QA で確認）。
- 各機能は独立した Buffer / BindGroup / Pipeline を持つ。
- HZB は 1 つを共有し、二重生成しない。
- GPU Driven と Meshlet は同じ Meshlet データ構造を共有できる。

## 6. MASSIVE ENGINE STUDIO 統合

**このリポジトリには Studio のソースコードが含まれていない**（ドキュメント内の言及のみ）。
そのため Studio の Renderer 接続・Backend 選択・設定 UI・Debug Visualization を変更・検証したとは報告できない。

Studio 側が接続するための最小面:

- `engine.advanced.capabilities` … 対応機能の表示
- `engine.advanced.setMode()` / `setFeatures()` … 設定 UI
- `engine.advanced.stats()` … パフォーマンスモニタ
- `engine.renderer.capabilities` … Backend / Limits
- `engine.backendName` / `effectiveMode` … 状態表示

Studio の実体を受け取り次第、上記の接続を最小限で追加する（未実施）。

## 7. 制限

- WebGL2 は GPU Compute 依存の描画機能を持たない。
- Occlusion / Meshlet / GPU Driven の CPU 経路は Renderer 統合が限定的（各ドキュメント参照）。
- Device Lost の自動復帰は無い。
- Studio 統合は未検証。
- 他 GPU / OS / ブラウザ / モバイルは未検証。
