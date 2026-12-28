> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# OCCLUSION CULLING GUIDE（P4-A）

Occlusion Culling / HZB の使い方。API は `OCCLUSION_CULLING_API.md`、設計は
`OCCLUSION_CULLING_ARCHITECTURE.md`、数学は `HZB_IMPLEMENTATION.md` を参照。

## 1. 前提

- GPU Occlusion は **WebGPU バックエンドのみ**。
- WebGL2 は GPU Compute が無いため `effectiveOcclusionMode = 'off'`（CPU Frustum Culling のみ）。
  これは `describe().occlusionFallbackReason` に表示される。
- CPU HZB（`HierarchicalZBuffer`）は standalone コンポーネントとして全環境で利用できるが、
  現時点では描画ループに接続していない（深度 readback が無いため）。

## 2. 最小例

```js
const engine = new MassiveEngine.Engine({ canvas, backend: 'webgpu' });
await engine.initializeAsync();

const im = new MassiveEngine.InstancedMesh(geometry, material, { count: 20000 });
// ... インスタンス配置 ...
engine.add(im);

engine.culling.setMode('gpu');
engine.culling.setOcclusionMode('gpu');
await engine.culling.ready();
```

以降、毎フレーム:
1. Frustum 判定
2. 前フレーム HZB による Occlusion 判定
3. 可視インスタンスを compaction
4. `drawIndirect` / `drawIndexedIndirect`

## 3. ON / OFF とモード

```js
engine.culling.setOcclusionMode('off');   // Occlusion なし
engine.culling.setOcclusionMode('gpu');   // GPU HZB
engine.culling.setOcclusionMode('cpu');   // 要求のみ。effective は off（standalone HZB）
engine.culling.setOcclusionMode('auto');  // WebGPU なら gpu
engine.culling.setFrustumCulling(false);  // Frustum 判定を無効化
engine.culling.describe();
```

`auto` は Occlusion については「WebGPU なら GPU、それ以外は off」。
Frustum の `auto` はオブジェクト数しきい値（`AUTO_GPU_THRESHOLD` / `AUTO_CPU_THRESHOLD`）。

## 4. 統計

```js
const st = await engine.renderer.readInstancedCullingStats(im);
// { total, visible, culled, occluded, gpuTimeMs }

engine.renderer.cullingTiming = true;   // Culling の GPU 時間
engine.renderer.occlusionTiming = true; // HZB 生成の GPU 時間
const hzbMs = await engine.renderer.readHZBTiming();
```

- これらは 16〜32 bytes の明示 readback。毎フレーム呼ばない（デモは 0.5 秒間隔）。
- `visible + culled + occluded === total`。
- `gpuTimeMs` は timestamp-query 対応時のみ。

## 5. デモ

```sh
npm run build
node tools/serve.mjs 8080
```

`http://localhost:8080/examples/occlusion-culling-demo.html`

- Occlusion Culling ON/OFF
- Frustum Culling ON/OFF
- CPU / GPU / AUTO
- Object Count（1K〜100K）
- Reset Camera / Rebuild
- 表示: Total / Visible / Culled / Occluded / Ratio / CPU 比較 / Backend / Mode /
  HZB Levels・Size・生成時間 / CPU Culling Time / GPU Dispatch Time / Rendering Time

数値はすべて実状態から取得している。HZB 生成時間と GPU Dispatch 時間は timestamp、
CPU Culling Time は実測、Rendering Time はエンジン統計。

## 6. デモ / ベンチの見方

- Occlusion ON で `Occluded` が増え、`Visible` が減る。
- カメラを大きく動かした直後は安全のため Occlusion が無効化される（`Occluded = 0`）。
  静止後に再開する。
- GPU と CPU の可視数はほぼ一致する（境界の浮動小数点で数個差が出ることはある）。

## 7. 性能のヒント

- Occlusion は前フレーム深度を使うため、遮蔽物が毎フレーム大きく動くと効果が落ちる。
- 大きな遮蔽物（壁・地形）をカメラの手前に置くと効果が高い。
- 可視数の readback は間引く。
- timestamp は計測時だけ有効化する（resolve のコストがある）。
- 小規模なシーンでは GPU Occlusion の固定オーバーヘッドが勝つことがある（実測は `OCCLUSION_CULLING_BENCHMARKS.md`）。

## 8. テスト

| 種別 | コマンド |
|---|---|
| 単体（CPU HZB・モード） | `npm test` |
| 実 GPU Occlusion | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-occlusion.mjs` |
| ベンチ | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-occlusion-bench.mjs` |

`adapterMode` が `swiftshader` の場合はソフトウェア実装であり、実 GPU の結果ではない。

## 9. トラブルシューティング

| 症状 | 対処 |
|---|---|
| Occluded が 0 | HZB がまだ無い（数フレーム待つ）、カメラ移動直後、遮蔽物が無い |
| 物が消える | `screenLimit` / margin / bias を保守的にする。カメラ移動時は自動無効 |
| `effectiveOcclusionMode` が off | WebGL2、または CPU 要求。`occlusionFallbackReason` を確認 |
| Resize 後に描画が乱れる | HZB は次フレームで再生成される。BindGroup も再生成される |
| Device Lost | Engine を作り直す（自動復帰なし） |
