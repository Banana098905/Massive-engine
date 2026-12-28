> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# P5 BENCHMARKS（P5-G 集約）

詳細は各ベンチ文書・`bench/results/*.json` を参照。すべて **Apple M2 / macOS 26.7.2 /
Chromium headless（Metal, timestamp-query 可）** または CPU（Node.js v24.21.0）で実測した値。
測定していない規模は記載しない。

| システム | 規模 | 主な実測値 | ソース |
|---|---|---|---|
| Particle | 100,000 | CPU 1.487 ms / GPU timestamp 0.107 ms | `GPU_PARTICLE_BENCHMARKS.md` |
| Culling | 100,000 | CPU 50.26 ms / GPU 0.253 ms | `GPU_CULLING_BENCHMARKS.md` |
| Skinning | 120,000 頂点 | CPU 58.72 ms / GPU 0.275 ms | `GPU_SKINNING_BENCHMARKS.md` |
| Occlusion | 100,000 | CPU HZB+判定 32.4 ms / GPU HZB 0.054 ms / cull 0.176 ms | `OCCLUSION_CULLING_BENCHMARKS.md` |
| Meshlet | 16,928 | CPU 21.8 ms / GPU 0.151 ms / 通常描画 5.82 ms / Meshlet 2.18 ms | `MESHLET_BENCHMARKS.md` |
| GPU Driven | 100,000 Object | CPU 生成 1,039 ms / GPU timestamp 2.006 ms / 通常 Instanced 180.08 ms / GPU Driven 31.64 ms | `GPU_DRIVEN_BENCHMARKS.md` |
| Rigid Body | 50,000 | GPU Hybrid frame 282.9 ms / GPU 積分 timestamp 0.247 ms / CPU 181.2 ms | `GPU_RIGID_BODY_BENCHMARKS.md` |
| Soft Body | 2,116 nodes | CPU 6.898 ms | `SOFT_BODY_BENCHMARKS.md` |
| Fluid | 50,000 | CPU 56.32 ms | `FLUID_BENCHMARKS.md` |

## 注意

- GPU timestamp は Compute の実 GPU 時間。CPU 値・GPU wall・Readback・Render は CPU 計測で別物。
- CPU 値はシステム負荷で変動する。
- Frame time は vsync 依存のため指標にしない。
- 1,000,000 規模、50K/100K Meshlet 等は未測定。
- SwiftShader は実 GPU と比較できない。
