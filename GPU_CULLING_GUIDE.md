> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU CULLING GUIDE（P3-C）

GPU Frustum Culling の使い方です。詳細は `GPU_CULLING_API_REFERENCE.md`、
内部設計は `GPU_CULLING_ARCHITECTURE.md`、数学は `FRUSTUM_MATHEMATICS.md` を参照してください。

## 1. 前提

- **WebGPU バックエンド**で GPU Culling が動きます。
- WebGL2 では GPU Compute が無いため、`gpu` を要求しても **CPU Frustum Culling** に落ちます
  （`effectiveMode === 'cpu'`）。GPU で実行したようには表示されません。
- 既存の CPU カリング（通常メッシュ・InstancedMesh のチャンク）はそのまま動きます。

## 2. InstancedMesh の GPU カリング（Renderer 統合）

```js
const engine = new MassiveEngine.Engine({ canvas, backend: 'webgpu' });
await engine.initializeAsync();

const im = new MassiveEngine.InstancedMesh(geometry, material, { count: 20000 });
// ... setPositionAt / setMatrixAt ...
engine.add(im);

engine.culling.setMode('gpu');
await engine.culling.ready();   // パイプライン準備

// 以降、毎フレーム:
//   GPU Compute が可視インスタンスを compaction
//   drawIndirect / drawIndexedIndirect で描画
```

- `disabled`: 全インスタンスを 1 draw。
- `cpu`: CPU で可視判定し、可視分だけアップロードして直接 draw。
- `gpu`: GPU 判定 + Indirect Draw。
- `auto`: オブジェクト数で選択（`AUTO_GPU_THRESHOLD = 4096` 以上で GPU）。

モードは `engine.culling.describe()` で確認できます。

```js
engine.culling.describe();
// { requested: 'gpu', effective: 'gpu', gpuSupported: true, backend: 'webgpu' }
```

## 3. 可視数の取得

GPU の instanceCount は GPU が書くため、必要なときだけ明示的に読み戻します。

```js
const st = await engine.renderer.readInstancedCullingStats(im);
// { total, visible, culled, gpuTimeMs }
```

- これは 16 bytes（+ timestamp 16 bytes）の統計 readback で、描画には使いません。
- 毎フレーム呼ぶと同期コストになります。UI 表示は 0.5 秒間隔程度に。
- `gpuTimeMs` は `engine.renderer.cullingTiming = true` かつ `timestamp-query` 対応時のみ。

## 4. 汎用 CullingSystem

InstancedMesh 以外の任意オブジェクト群を GPU で判定する場合:

```js
const sys = await engine.culling.create({ maxObjects: 1024, mode: 'sphere' });
for (let i = 0; i < 1024; i++) sys.setObject(i, { sphere: { center: [i, 0, 0], radius: 1 } });
sys.updateCamera(engine.camera);
sys.dispatch();
const flags = await sys.readVisibility();   // VisibilityResult
console.log(flags.visible, flags.ratio);
const indices = await sys.readVisibleIndices();
sys.dispose();
```

`mode: 'aabb'` なら `{ box: { min, max } }` を渡します。

## 5. デモ

```sh
npm run build
node tools/serve.mjs 8080
```

`http://localhost:8080/examples/gpu-culling-demo.html`

- Culling Mode（Disabled / CPU / GPU / Auto）
- Object Count（1K / 4K / 16K / 64K）
- GPU Culling Enable、Bounding Volume Display、Reset Camera
- 表示: Total / Visible / Culled / Visibility Ratio / CPU Culling Time /
  GPU Dispatch Time（timestamp）/ Rendering Time / FPS / Backend / Mode /
  GPU vs CPU 一致 / Indirect Draws / カメラ位置・回転
- 右側のミニマップは XZ 平面の境界球（緑=可視 / 赤=不可視）とカメラ視野。

マウスドラッグでカメラ回転、ホイールでズームできます。

## 6. ベンチマーク

```sh
MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-culling-bench.mjs
```

結果は `bench/results/gpu-culling-metal.json`、解釈は `GPU_CULLING_BENCHMARKS.md`。

## 7. 性能のコツ

- `InstancedMesh.count` を必要以上に大きくしない。
- 大量オブジェクトでは GPU モード、少数（数百）では disabled/CPU の方が速いことがある
  （実測は `GPU_CULLING_BENCHMARKS.md`）。
- GPU 可視数の readback は表示用に間引く。
- `cullingTiming` は計測時だけ true にする（timestamp の resolve にはコストがある）。

## 8. テスト

| 種類 | コマンド |
|---|---|
| 単体（CPU/モック） | `npm test`（`tests/unit/gpu-culling.test.js`） |
| 実 GPU Culling | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-culling.mjs` |
| ベンチ | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-culling-bench.mjs` |

`adapterMode` が `swiftshader` の場合、それはソフトウェア実装であり実 GPU の結果ではありません。

## 9. トラブルシューティング

| 症状 | 対処 |
|---|---|
| GPU モードにならない | WebGPU か確認。`await engine.culling.ready()` を待つ |
| `readInstancedCullingStats` が null | まだ GPU カリングで描画していない（モード/フレーム） |
| Visible が 0 | カメラの向き・インスタンス位置・`frustumCulled` を確認 |
| GPU と CPU の数が違う | 境界球のローカル中心/半径とワールド行列を確認。通常は一致する |
| WebGL2 で GPU を要求 | 仕様どおり CPU に落ちる（`effectiveMode`） |
| Device Lost | Engine を作り直す（自動復帰なし） |

## 10. P3-E 統合アップデート
- CPU カリングのホットループから 1 インスタンスごとの一時配列確保を除去（約 3.7 倍高速化）。
- 大規模計測を追加: 1K / 4K / 16K / 64K / 100K。
  100K で CPU カリング 50.3 ms、GPU timestamp 0.25 ms、GPU 描画 5.9 ms、描画なし 4.9 ms
  （Apple M2 / Metal）。GPU と CPU の可視数は全件一致。
- GPU Particle / GPU Skinning と同じ Scene で同時に動作する。
- WebGL2 では従来どおり CPU カリング（`effectiveMode='cpu'`）。
- 数値は `GPU_BENCHMARKS.md`。最大 100K までで、それ以上は未計測。
