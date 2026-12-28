> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# OCCLUSION CULLING BENCHMARKS（P4-A）

結果: `bench/results/gpu-occlusion-metal.json`
実行: `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-occlusion-bench.mjs`
ページ: `bench/occlusion.html`（ロジック `bench/occlusion-benchmark.mjs`）

## 1. 環境

| 項目 | 値 |
|---|---|
| OS | macOS 26.7.2 |
| GPU | Apple M2（10-core GPU, MacBook Air） |
| Node.js / ブラウザ | v24.21.0 / Chromium headless（Playwright 1.65.2） |
| WebGPU | `--enable-unsafe-webgpu --use-angle=metal`、`apple / metal-3` |
| timestamp-query | **利用可** |

## 2. 条件

- 同一 Scene（4 枚の大きな壁 + 90×60×90 に広がる InstancedMesh）、同一カメラ `[55,35,55]` → 原点。
- 同一境界球（ジオメトリのローカル bounds × ワールド行列の最大スケール）。
- フレーム数 5、warmup あり（HZB は前フレーム深度）。
- CPU HZB は **GPU が作った HZB level 0 を読み戻し**、同じデータから構築・判定。
- GPU 判定の margin / bias / screenLimit は CPU ミラーと同じ（0.5 / 0.0005 / 0.4）。

## 3. 結果（Apple M2 / Metal）

| Count | GPU visible | GPU occluded | CPU visible | CPU occluded | 一致 | CPU Frustum ms | CPU HZB ms | CPU Occ 判定 ms | GPU HZB ms | GPU Cull ms | Readback ms |
|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|
| 1,024 | 813 | 113 | 813 | 113 | ✅ | 1.7 | 2.2 | 2.4 | 0.060 | 0.017 | 1.5 |
| 4,096 | 3,365 | 409 | 3,365 | 409 | ✅ | 0.8 | 0.2 | 2.5 | 0.065 | 0.021 | 1.6 |
| 16,384 | 13,170 | 2,074 | 13,170 | 2,074 | ✅ | 2.6 | 0.3 | 7.1 | 0.073 | 0.041 | 2.1 |
| 65,536 | 37,522 | 23,701 | 37,520 | 23,703 | 2 個差 | 10.2 | 0.3 | 21.3 | 0.047 | 0.113 | 2.6 |
| 100,000 | 41,563 | 51,993 | 41,563 | 51,993 | ✅ | 15.6 | 0.2 | 32.2 | 0.054 | 0.176 | 2.9 |

Frustum のみの可視数: 926 / 3,774 / 15,244 / 61,223 / 93,556。
Occlusion により 813 / 3,365 / 13,170 / 37,522 / 41,563 まで減少。

### 描画時間（CPU 壁時計、GPU 完了待ち込み）

| Count | Culling OFF ms | Frustum ms | Frustum + Occlusion ms |
|---:|---:|---:|---:|
| 1,024 | 0.38 | 0.50 | 0.76 |
| 4,096 | 0.40 | 1.10 | 0.96 |
| 16,384 | 1.08 | 1.14 | 1.40 |
| 65,536 | 3.46 | 1.92 | 1.78 |
| 100,000 | 2.48 | 2.96 | 2.22 |

### メモリ

- HZB ピラミッド: 171,472 bytes（320×240 深度時）。
- InstancedMesh culling バッファ: 168 KB / 672 KB / 2.69 MB / 10.75 MB / 16.79 MB。

## 4. 解釈

- GPU の HZB 生成 + Occlusion 判定は **0.1〜0.25 ms 程度**（timestamp、非常に小さいためばらつき大）。
  同じ HZB を使った CPU 判定は **2.4〜32 ms** で、規模に比例して増える。
- GPU / CPU の可視数はほぼ完全に一致。65,536 の 2 個差は境界の浮動小数点によるもので、
  保守的判定（描画する側）に倒れている。
- Readback（1.5〜2.9 ms）は毎フレーム行わない。統計表示だけに使う。
- 描画時間は規模・GPU 負荷・vsync の影響を受け、Occlusion が常に速いとは限らない。
  1K では固定オーバーヘッドで遅い。65K では Occlusion が最も速い。
- **GPU timestamp と CPU 壁時計・Readback を混同しない。**
- 最大 100,000 インスタンスのみ。それ以上のスケーリングは未計測。
- SwiftShader で実行した場合は `adapterMode: "swiftshader"` であり、この数値と比較できない。
