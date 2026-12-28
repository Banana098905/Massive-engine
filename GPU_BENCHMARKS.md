> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU BENCHMARKS（P3-E 集約）

個別の詳細は以下:
- Particle: `GPU_PARTICLE_BENCHMARKS.md`（`bench/results/gpu-particle-metal.json`）
- Culling: `GPU_CULLING_BENCHMARKS.md`（`bench/results/gpu-culling-metal.json`）
- Skinning: `GPU_SKINNING_BENCHMARKS.md`（`bench/results/gpu-skinning-metal.json`）

## 1. 環境

macOS 26.7.2 / Apple M2（10-core GPU）/ Chromium headless（Playwright 1.65.2）/
WebGPU Metal アダプタ `apple / metal-3`、timestamp-query 利用可、Node.js v24.21.0。

## 2. 指標の区別

| 指標 | 意味 |
|---|---|
| GPU timestamp ms | timestamp-query による Compute の実 GPU 時間 |
| GPU wall ms | dispatch の提出〜完了待ちを含む CPU 壁時計（timestamp ではない） |
| CPU update/skin/cull ms | JS の実行時間（描画なし） |
| Readback ms | `mapAsync` の待ち |
| Render ms | RenderPass のエンコード + 提出 + 完了待ち（CPU 壁時計） |
| Frame ms | rAF のフレーム時間（vsync 込み） |

**GPU timestamp と CPU 壁時計を混同しない。** 同一マシンでも CPU 値はシステム負荷で変動する。

## 3. GPU Particle（CPU 参照 vs GPU Compute）

| Count | CPU update ms | GPU wall ms | GPU timestamp ms | Render ms | Parity |
|---:|---:|---:|---:|---:|---|
| 1,024 | 0.123 | 0.087 | 0.0057 | 0.42 | OK |
| 4,096 | 0.143 | 0.113 | 0.0098 | 0.33 | OK |
| 16,384 | 0.447 | 0.190 | 0.0264 | 0.75 | OK |
| 50,000 | 0.867 | 0.327 | 0.0707 | 2.29 | OK |
| 100,000 | 1.487 | 0.207 | 0.1072 | 1.63 | OK |

毎フレームのアップロードは 304 bytes（uniform のみ）。粒子状態の全転送なし。

## 4. GPU Culling（Disabled / CPU / GPU）

| Count | Visible | CPU cull ms | GPU timestamp ms | Render GPU ms | Render CPU ms | Render disabled ms | GPU=CPU |
|---:|---:|---:|---:|---:|---:|---:|---|
| 1,024 | 794 | 1.21 | 0.0325 | 2.25 | 2.26 | 2.05 | ✅ |
| 4,096 | 3,131 | 1.98 | 0.0340 | 2.86 | 4.41 | 2.10 | ✅ |
| 16,384 | 12,849 | 9.30 | 0.0978 | 2.00 | 13.68 | 2.36 | ✅ |
| 65,536 | 52,815 | 31.76 | 0.2199 | 3.55 | 47.19 | 3.56 | ✅ |
| 100,000 | 79,865 | 50.26 | 0.2525 | 5.88 | 64.96 | 4.88 | ✅ |

CPU カリングは P3-E で割り当てを削減（約 3.7 倍高速化）。GPU は 100K で約 0.25 ms。

## 5. GPU Skinning（CPU vs GPU）

| Vertices | Characters | CPU skin ms | GPU joint+upload ms | GPU timestamp ms | Parity |
|---:|---:|---:|---:|---:|---|
| 1,000 | 1 | 3.74 | 0.87 | 0.0450 | OK (2.1e-6) |
| 5,000 | 1 | 4.99 | 0.32 | 0.0522 | OK (3.2e-6) |
| 20,000 | 1 | 8.84 | 0.27 | 0.1196 | OK (2.9e-6) |
| 80,000 | 1 | 36.75 | 0.26 | 0.1740 | OK (3.2e-6) |
| 120,000 | 1 | 58.72 | 0.70 | 0.2747 | OK (3.3e-6) |
| 20,000 | 4 | 12.44 | 1.04 | 0.1822 | 未計測 |

Parity の許容値は 1e-4。CPU 値は負荷で変動する。小規模 Mesh では readback や提出コストを含めると
CPU が有利な場合がある（`GPU_SKINNING_BENCHMARKS.md`）。

## 6. 測定できた / できなかった条件

| 項目 | 状態 |
|---|---|
| Particle 1K–100K | ✅ 実測 |
| Culling 1K–100K | ✅ 実測 |
| Skinning 1K–120K、4 キャラ | ✅ 実測 |
| 1,000,000 粒子 / オブジェクト | ❌ 未測定 |
| Firefox / Safari / モバイル / 他 GPU | ❌ 環境が無く未測定 |
| WebGL2 の GPU Compute | ❌ 仕様上不可 |

## 7. 注意

- Frame time は vsync で 16.6〜16.7 ms に張り付き、スケーリングの指標にならない。
- Readback は毎フレーム行わない（統計表示のみ）。
- 「数百万粒子対応」など、実測していない性能を断定しない。
- SwiftShader の結果は実 GPU と比較できない（`adapterMode` で区別）。
