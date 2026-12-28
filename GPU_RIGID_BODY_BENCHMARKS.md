> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU RIGID BODY BENCHMARKS（P5-B）

結果: `bench/results/gpu-rigid-body-metal.json`
実行: `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-rigid-body-bench.mjs`
ページ: `bench/rigid-body.html`

## 1. 環境

| 項目 | 値 |
|---|---|
| OS | macOS 26.7.2 |
| GPU | Apple M2（10-core GPU, MacBook Air） |
| ブラウザ | Chromium headless（Playwright 1.65.2） |
| WebGPU | `--enable-unsafe-webgpu --use-angle=metal`、`apple / metal-3` |
| timestamp-query | 利用可 |

## 2. 条件

- 同じ Body 数・同じ初期配置（球、地面 y=0）。
- 2 フレーム計測、Solver 反復 2、固定ステップ 1/60、Substeps 1。
- **GPU Hybrid** = GPU 積分 + CPU Collision/Constraint + readback/upload。
- **CPU** = CPU 積分 + CPU Collision/Constraint。
- GPU timestamp は積分 Compute のみ。frame 時間は CPU 壁時計で別物。

## 3. 結果（Apple M2 / Metal）

| Bodies | GPU frame ms | GPU timestamp ms | GPU solve ms | GPU readback ms | CPU frame ms | CPU solve ms | Contacts | minY | CPU/GPU |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | 5.05 | 0.0082 | 0.5 | 2.7 | 0.45 | 0.3 | 0 | 0.984 | 0.09 |
| 1,000 | 5.20 | 0.0199 | 1.5 | 4.1 | 1.30 | 0.7 | 0 | 0.984 | 0.25 |
| 10,000 | 31.55 | 0.0286 | 21.0 | 5.1 | 20.80 | 14.7 | 0 | 0.984 | 0.66 |
| 50,000 | 282.9 | 0.2472 | 101.4 | 99.0 | 181.2 | 167.4 | 0 | 0.984 | 0.64 |

- `nonFinite = 0`、`minY = 0.984`（地面へのめり込みなし）。
- Contacts は短い計測中に衝突が起きていないため 0。Solver のコスト自体は計測されている。

## 4. 解釈（正直に）

- **GPU Hybrid はこの規模では CPU より遅い**（CPU/GPU 比 < 1）。理由は
  readback（2.7〜99 ms）+ CPU Solver + upload のオーバーヘッドが、
  GPU 積分の速さ（0.008〜0.247 ms）を上回るため。
- GPU 積分自体は 50,000 body でも 0.25 ms と非常に速い。
- したがって P5-B の Hybrid は「GPU の積分 + CPU の衝突」を正しく動かすが、
  現時点で性能向上を主張しない。GPU 上の衝突ソルバ（P5-C）が次の鍵。
- 1,000,000 body は未測定。他 GPU / OS / ブラウザも未検証。
- SwiftShader の場合は `adapterMode: "swiftshader"` で、この数値と比較できない。
