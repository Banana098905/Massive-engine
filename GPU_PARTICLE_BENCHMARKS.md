> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU PARTICLE BENCHMARKS（P3-B）

結果ファイル: `bench/results/gpu-particle-metal.json`
実行: `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-particle-bench.mjs`
ページ: `bench/particles.html`（ロジックは `bench/particle-benchmark.mjs`）

## 1. 環境

| 項目 | 値 |
|---|---|
| OS | macOS 26.7.2（Build 25G332） |
| GPU | Apple M2（10-core GPU, MacBook Air） |
| Node.js | v24.21.0 |
| ブラウザ | Chromium（Playwright 1.65.2, headless） |
| WebGPU | `--enable-unsafe-webgpu --use-angle=metal` |
| アダプタ | `apple / metal-3`（実 GPU） |
| timestamp-query | **利用可**（GPU 時間を計測） |

## 2. 比較条件

- 同一初期バッファ（80-byte Particle 構造、位置・速度・寿命・サイズ・色を同じ LCG で生成）
- 同一 dt（1/60 秒）、同一ステップ数（30）、同一の重力 `[0,-9.81,0]`・drag `0.1`
- CPU: `stepParticlesCPU()`（WGSL update の JS ミラー、描画なし）
- GPU: 同じ設定の `GPUParticleSystem.update(dt)` → `queue.onSubmittedWorkDone()` まで
- 一致確認: 同じ初期状態から 10 ステップ進め、位置・速度の最大誤差を比較

## 3. 結果（Apple M2 / Metal）

| Particle Count | CPU update ms | GPU wall ms | GPU timestamp ms | Render ms | Frame ms | Parity max err | Speedup (wall) | Speedup (GPU timestamp) |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1,024 | 0.0567 | 0.0800 | 0.0056 | 0.25 | 16.7 | 1e-6 | 0.71x | 10.1x |
| 4,096 | 0.1533 | 0.1133 | 0.0101 | 0.32 | 16.6 | 1e-6 | 1.35x | 15.2x |
| 16,384 | 0.3767 | 0.1000 | 0.0241 | 0.79 | 16.7 | 1e-6 | 3.77x | 15.6x |

Parity は全件 `mismatched = 0`。CPU と GPU が同じ計算をしている前提で比較しています。

### メモリ・転送

| Count | 初期アップロード | 毎フレームのアップロード | 検証 readback | GPU メモリ | CPU 参照メモリ |
|---:|---:|---:|---:|---:|---:|
| 1,024 | 81,920 B | 304 B | 81,936 B | 82,272 B | 81,920 B |
| 4,096 | 327,680 B | 304 B | 327,696 B | 328,032 B | 327,680 B |
| 16,384 | 1,310,720 B | 304 B | 1,310,736 B | 1,311,072 B | 1,310,720 B |

- 毎フレームのアップロードは uniform のみ（Simulation 192 B + Render 112 B）。粒子状態は送りません。
- 検証 readback はベンチの一致確認用で、通常の描画経路では行いません（+16 B は timestamp の readback）。
- Workgroup は 64、workgroup 数はそれぞれ 16 / 64 / 256。

## 4. 解釈（誇張しない）

- **GPU timestamp** は実際の GPU 実行時間で、16K では CPU ミラーの約 15.6 倍速い。
- **GPU wall** は dispatch の提出・完了待ちを含む CPU 壁時計。1K では固定オーバーヘッドのため
  CPU より遅い（0.71x）。この 2 つは別物として扱う。
- **Frame ms は vsync で 16.6〜16.7 ms に張り付いており**、粒子数のスケーリングを示さない。
- 計測は 1K / 4K / 16K のみ。**「数百万粒子対応」とは断定しない**。より大きい数や他 GPU は未検証。

## 5. 再現

```sh
npm install
npm run build
MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-particle-bench.mjs
```

`MASSIVE_WEBGPU_ADAPTER=swiftshader` にするとソフトウェア実装で実行され、
レポートの `adapterMode` が `swiftshader` になります。**実 GPU の数値と混同しないでください。**

## 6. P3-E 大規模再計測

| Count | CPU update ms | GPU wall ms | GPU timestamp ms | Render ms | Parity |
|---:|---:|---:|---:|---:|---|
| 1,024 | 0.123 | 0.087 | 0.0057 | 0.42 | OK |
| 4,096 | 0.143 | 0.113 | 0.0098 | 0.33 | OK |
| 16,384 | 0.447 | 0.190 | 0.0264 | 0.75 | OK |
| 50,000 | 0.867 | 0.327 | 0.0707 | 2.29 | OK |
| 100,000 | 1.487 | 0.207 | 0.1072 | 1.63 | OK |

100K まで計測。毎フレームのアップロードは 304 bytes（uniform のみ）で、粒子状態の全転送は無い。
CPU 値はシステム負荷で変動する。1M 以上は未測定で「対応」とは断定しない。
