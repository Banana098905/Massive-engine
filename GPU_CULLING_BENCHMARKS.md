> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU CULLING BENCHMARKS（P3-C）

結果: `bench/results/gpu-culling-metal.json`
実行: `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-culling-bench.mjs`
ページ: `bench/culling.html`（ロジック `bench/culling-benchmark.mjs`）

## 1. 環境

| 項目 | 値 |
|---|---|
| OS | macOS 26.7.2 |
| GPU | Apple M2（10-core GPU, MacBook Air） |
| Node.js | v24.21.0 |
| ブラウザ | Chromium（Playwright 1.65.2, headless） |
| WebGPU | `--enable-unsafe-webgpu --use-angle=metal` |
| アダプタ | `apple / metal-3`（実 GPU） |
| timestamp-query | **利用可**（Compute の GPU 時間を計測） |

## 2. 比較条件

- 同一 `InstancedMesh`（ジオメトリ・インスタンス行列・ワールド変換）
- 同一カメラ（`[60,40,60]` → 原点、fov 既定、aspect は canvas）
- 同一 Bounding Volume（ジオメトリのローカル境界球 × ワールド行列の最大スケール）
- 同一フレーム数（8）
- Disabled / CPU Frustum / GPU Frustum を同じシーンで順に計測

計測の定義:

| 指標 | 定義 |
|---|---|
| CPU cull ms | `cullInstancesCPU()` の JS 実行時間 |
| GPU timestamp ms | timestamp-query による ComputePass の GPU 実行時間 |
| Readback ms | args + timestamp（32 bytes）の mapAsync を含む CPU 待ち |
| GPU/CPU Render ms | `renderOnce()` × 8 + `onSubmittedWorkDone()` の CPU 壁時計 |
| Disabled Render ms | カリングなしで全インスタンス描画 |

## 3. 結果（Apple M2 / Metal）

| Count | Visible | CPU cull ms | GPU timestamp ms | Readback ms | Render GPU ms | Render CPU ms | Render disabled ms | GPU=CPU |
|---:|---:|---:|---:|---:|---:|---:|---:|---|
| 1,024 | 794 | 1.10 | 0.108 | 10.63 | 3.15 | 2.10 | 1.58 | ✅ |
| 4,096 | 3,131 | 2.65 | 0.393 | 9.31 | 2.19 | 2.60 | 2.13 | ✅ |
| 16,384 | 12,849 | 7.01 | 0.144 | 9.34 | 1.48 | 6.63 | 1.88 | ✅ |
| 65,536 | 52,815 | 21.21 | 0.417 | 8.75 | 4.50 | 25.79 | 4.39 | ✅ |

メモリ（インスタンス + Culling バッファ）: 168 KB / 672 KB / 2.69 MB / 10.75 MB。
Workgroup 数: 16 / 64 / 256 / 1024。

## 4. 解釈

- **GPU は CPU カリングより桁違いに速い**: CPU 1.1〜21.2 ms に対し GPU timestamp は
  0.1〜0.4 ms。16K/64K では 1 桁以上。
- **GPU timestamp は 0.1〜0.4 ms と小さく、実行ごとのばらつきが大きい**。
  0.1 ms 級の値を過度に精密に扱わない。
- **Readback は約 9〜10 ms**。可視数を毎フレーム読むと GPU の利点を打ち消す。
  統計表示は間引くこと（デモは 0.5 秒）。
- **描画時間**は CPU 壁時計で、1K では GPU モードの固定オーバーヘッドが CPU/disabled より大きい。
  16K では GPU（1.48 ms）が CPU（6.63 ms）より明確に速い。64K では GPU（4.50）と
  disabled（4.39）が同程度で、CPU（25.79）より大幅に速い。
- `auto` の `AUTO_GPU_THRESHOLD = 4096` は「4K 付近で GPU と CPU の描画コストが同等、
  16K 以上で GPU が有利」という上記実測に基づくヒューリスティック。保証ではない。

## 5. 誇張しないこと

- この数値は Apple M2 / Metal / Chromium headless のもの。他 GPU・他 OS は未検証。
- 粒子数・インスタンス数は最大 65,536。それ以上のスケーリングは未計測。
- Frame time（rAF）は vsync に張り付くため、この表には使っていない。
- SwiftShader で実行した場合は `adapterMode: "swiftshader"` になり、この表と比較できない。

## 6. P3-E 大規模再計測（CPU 最適化後）

| Count | Visible | CPU cull ms | GPU timestamp ms | Render GPU ms | Render CPU ms | Render disabled ms | GPU=CPU |
|---:|---:|---:|---:|---:|---:|---:|---|
| 1,024 | 794 | 1.21 | 0.0325 | 2.25 | 2.26 | 2.05 | ✅ |
| 4,096 | 3,131 | 1.98 | 0.0340 | 2.86 | 4.41 | 2.10 | ✅ |
| 16,384 | 12,849 | 9.30 | 0.0978 | 2.00 | 13.68 | 2.36 | ✅ |
| 65,536 | 52,815 | 31.76 | 0.2199 | 3.55 | 47.19 | 3.56 | ✅ |
| 100,000 | 79,865 | 50.26 | 0.2525 | 5.88 | 64.96 | 4.88 | ✅ |

CPU カリングはホットループの割り当てを削除して約 3.7 倍高速化（同一環境）。
Readback は約 10〜12 ms で、毎フレーム行わない。100K 超は未測定。
