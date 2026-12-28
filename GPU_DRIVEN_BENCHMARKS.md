> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU DRIVEN BENCHMARKS（P4-C）

結果: `bench/results/gpu-driven-metal.json`
実行: `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-gpu-driven-bench.mjs`
ページ: `bench/gpu-driven.html`

## 1. 環境

macOS 26.7.2 / Apple M2（10-core GPU）/ Chromium headless（Playwright 1.65.2）/
WebGPU Metal `apple / metal-3`、timestamp-query 利用可。

## 2. 条件

- 同一 Meshlet Hierarchy（球体、18 Meshlet/Object、2 LOD）を N Object に共有。
- 同一カメラ `[0,20,110]` → 原点、同一の壁（遮蔽物）。
- 比較:
  - **通常 InstancedMesh 描画**（同じ Geometry を全インスタンス描画、1 draw）
  - **GPU Driven（Frustum + Cone + HZB）**
  - **GPU Driven（Occlusion OFF）**
- CPU コマンド生成（`generateDrawCommandsCPU`）も計測。
- GPU timestamp は Compute（LOD + Culling + finalize）の実 GPU 時間。
  Render は CPU 壁時計（GPU 完了待ち込み）で別物。

## 3. 結果（Apple M2 / Metal）

| Objects | Meshlets/obj | GPU Driven ms | 通常 Instanced ms | Occlusion OFF ms | GPU timestamp ms | Visible (occ) | Visible (no occ) | CPU 生成 ms | CPU visible | 一致 | メモリ MB |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|
| 1,000 | 18 | 8.58 | 10.36 | 5.16 | 0.198 | 7,748 | 8,167 | 33.1 | 8,167 | ✅ | 0.3 |
| 10,000 | 18 | 25.96 | 30.48 | 22.62 | 0.537 | 42,745 | 82,022 | 157.3 | 82,022 | ✅ | 3.1 |
| 50,000 | 18 | 31.28 | 104.2 | 87.62 | 1.564 | 90,328 | 409,535 | 658.1 | 409,535 | ✅ | 15.5 |
| 100,000 | 18 | 31.64 | 180.08 | 158.62 | 2.006 | 101,938 | 814,341 | 1,039.4 | 814,341 | ✅ | 30.9 |

- CPU 生成の可視数は GPU の Occlusion OFF と一致（同じ規則）。
- GPU Driven は 50K/100K で通常 Instanced 描画より明確に速い（31 ms vs 104/180 ms）。
- 1K では Occlusion の固定コストで OFF の方が速い（5.16 vs 8.58 ms）。Occlusion は規模が大きいほど効く。
- CPU コマンド生成は 100K で約 1 秒かかり、GPU（約 2 ms）の利点が大きい。

## 4. 測定できなかった条件

- 1,000,000 Objects: Object/Instance/Command バッファが数百 MB になり、今回の検証時間・メモリでは未測定。
  1M を「対応」と断定しない。
- 他 GPU・他 OS・モバイル。
- 複数 Material group を大量に持つケース。

## 5. 注意

- Frame time は vsync 依存のためこの表では使っていない。
- GPU timestamp は 2 ms 以下で小さく、ばらつく。
- SwiftShader の場合は `adapterMode: "swiftshader"` であり、この数値と比較できない。
