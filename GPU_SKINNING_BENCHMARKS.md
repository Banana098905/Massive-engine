> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU SKINNING BENCHMARKS（P3-D）

結果: `bench/results/gpu-skinning-metal.json`
実行: `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-skinning-bench.mjs`
ページ: `bench/skinning.html`（ロジック `bench/skinning-benchmark.mjs`）

## 1. 環境

| 項目 | 値 |
|---|---|
| OS | macOS 26.7.2 |
| GPU | Apple M2（10-core GPU, MacBook Air） |
| Node.js | v24.21.0 |
| ブラウザ | Chromium（Playwright 1.65.2, headless） |
| WebGPU | `--enable-unsafe-webgpu --use-angle=metal` |
| アダプタ | `apple / metal-3`（実 GPU） |
| timestamp-query | **利用可** |

## 2. 比較条件

- 同一 Mesh・同一 Skeleton（32 Joint の鎖）・同一初期ポーズ・同一アニメーション入力
- 1 キャラクター、10 フレーム、dt = 1/60
- CPU: 既存 `Skeleton.updateSkins()`（Joint Matrix + 全頂点 LBS）
- GPU: `Skeleton.computeJointMatrices()` + 変更分 upload + Compute dispatch
- Parity: 同じポーズで GPU 出力と CPU 参照（`skinVertexCPU`）を全頂点比較（許容 1e-4）

## 3. 結果（Apple M2 / Metal）

| Vertices | Joints | CPU skin ms | GPU joint+upload ms | GPU timestamp ms | GPU wall ms | Readback ms | Render ms | Frame ms | Buffer MB | Parity max err |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1,000 | 32 | 0.55 | 0.20 | 0.0142 | 1.19 | 0.74 | 0.22 | 16.7 | 0.08 | 2.09e-6 |
| 5,000 | 32 | 1.69 | 0.11 | 0.0163 | 0.95 | 0.75 | 0.19 | 16.7 | 0.40 | 3.19e-6 |
| 20,000 | 32 | 3.98 | 0.06 | 0.0336 | 1.05 | 0.87 | 0.26 | 16.6 | 1.60 | 2.88e-6 |
| 80,000 | 32 | 13.66 | 0.07 | 0.1282 | 1.34 | 1.18 | 0.35 | 16.6 | 6.40 | 3.21e-6 |

- `speedupVsCpu` = `cpuSkinMs / (gpuJointUpdateMs + gpuTimestampMs)`: 2.57x / 13.38x / 42.5x / 68.9x。
- 毎フレームの Joint upload は変更範囲のみ（10 フレーム累計 24,576 bytes）。
- 初期アップロードは 56 KB / 280 KB / 1.12 MB / 4.48 MB（source + joint index + weight）。

## 4. 解釈（誇張しない）

- **1,000 頂点では CPU の方が有利になり得る**。GPU wall（提出 + readback 込み）は 1.19 ms で
  CPU 0.55 ms より遅い。上の speedup は readback を含めない計算なので、両方を併記する。
- 5,000 頂点以上では GPU の Compute 時間が非常に小さく、Joint 更新を含めても CPU より明確に速い。
- **GPU timestamp は Compute の実 GPU 時間**。`gpuJointUpdateMs` は CPU、`gpuWallMs` は
  CPU 壁時計（提出・待ち込み）、`readbackMs` は mapAsync 待ちで、すべて別物。
- Frame ms は vsync で 16.6〜16.7 ms に張り付き、スケーリングの指標にならない。
- 計測は最大 80,000 頂点・32 Joint・1 キャラクターのみ。それ以上・複数キャラ同時・他 GPU は未検証。

## 5. 再現

```sh
npm install
npm run build
MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-skinning-bench.mjs
```

SwiftShader の場合は `adapterMode: "swiftshader"` となり、この数値と比較できません。

## 6. P3-E 再計測（120K 頂点・複数キャラ・正確な法線）

| Vertices | Characters | CPU skin ms | GPU joint+upload ms | GPU timestamp ms | Parity max err |
|---:|---:|---:|---:|---:|---:|
| 1,000 | 1 | 3.74 | 0.87 | 0.0450 | 2.1e-6 |
| 5,000 | 1 | 4.99 | 0.32 | 0.0522 | 3.2e-6 |
| 20,000 | 1 | 8.84 | 0.27 | 0.1196 | 2.9e-6 |
| 80,000 | 1 | 36.75 | 0.26 | 0.1740 | 3.2e-6 |
| 120,000 | 1 | 58.72 | 0.70 | 0.2747 | 3.3e-6 |
| 20,000 | 4 | 12.44 | 1.04 | 0.1822 | 未計測 |

- 法線は逆転置に改善済み。CPU ミラー（`skinVertexCPU`）と同じ式。
- 動的 Bounds はボーン AABB 変換で更新（readback なし）。
- CPU 値はシステム負荷で変動する。Frame time は vsync 依存。
- 100K 頂点超・複数キャラは計測したが、それ以上の規模は未測定。
