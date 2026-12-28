> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# MESHLET BENCHMARKS（P4-B）

結果: `bench/results/gpu-meshlets-metal.json`
実行: `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-meshlet-bench.mjs`
ページ: `bench/meshlets.html`（ロジック `bench/meshlet-benchmark.mjs`）

## 1. 環境

| 項目 | 値 |
|---|---|
| OS | macOS 26.7.2 |
| GPU | Apple M2（10-core GPU, MacBook Air） |
| Node.js / ブラウザ | v24.21.0 / Chromium headless（Playwright 1.65.2） |
| WebGPU | `--enable-unsafe-webgpu --use-angle=metal`、`apple / metal-3` |
| timestamp-query | **利用可** |

## 2. 条件

- 同一の球体 Geometry（3 つの解像度）を、
  A) 通常 Mesh、B) Meshlet（Frustum + Normal Cone）、C) Meshlet + HZB Occlusion で描画。
- 同一カメラ `[0,0,12]` → 原点、`maxVertices 64` / `maxTriangles 64` / `clusterSize 32`。
- GPU timestamp は Compute の実 GPU 時間。Render は CPU 壁時計（GPU 完了待ち込み）。
- CPU cull は同じ境界・カメラでの JS 判定時間（HZB なし）。

## 3. 結果（Apple M2 / Metal）

| Scale | Meshlets | Clusters | 通常描画 ms | Meshlet 描画 ms | Meshlet+HZB 描画 ms | GPU cull ms | GPU HZB ms | CPU cull ms | Frustum 可視 | Occlusion 可視 | Occluded | Cone 除外 | GPU=CPU |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| 256×128 | 1,061 | 34 | 2.38 | 0.90 | 1.06 | 0.047 | 0.068 | 3.2 | 462 | 460 | 2 | 594 | ✅ |
| 512×256 | 4,236 | 133 | 1.68 | 1.26 | 1.44 | 0.056 | 0.063 | 3.8 | 1,597 | 1,597 | 0 | 2,435 | ✅ |
| 1024×512 | 16,928 | 529 | 5.82 | 2.18 | 2.58 | 0.151 | 0.067 | 21.8 | 5,895 | 5,895 | 0 | 9,945 | ✅ |

- 元三角形数: 65,024 / 261,120 / 1,046,528。
- メモリ（hierarchy + visibility）: 0.58 / 2.33 / 9.30 MB。

## 4. 解釈

- Meshlet 描画は通常 Mesh 描画より速い（1K: 0.90 vs 2.38 ms、17K: 2.18 vs 5.82 ms）。
  可視 Meshlet だけを頂点シェーダで処理するため。
- GPU Culling は 0.05〜0.15 ms に対し CPU 参照は 3.2〜21.8 ms。
  ただし CPU 値はシステム負荷で変動する。
- **HZB Occlusion はこのシーンでは効果が無かった**（4K/17K で Occluded 0、描画時間はむしろ増加）。
  球体自身の背面は Normal Cone で既に除外され、HZB の追加コストだけが残るため。
  遮蔽物が多くあるシーンでは効果が変わる可能性があるが、**この計測では改善を主張しない**。
- GPU と CPU の Frustum + Cone 可視数は一致。

## 5. 測定できなかった条件

- **50,000 / 100,000 Meshlets**: 1 Meshlet あたり最大 64 三角形として数百万三角形の Geometry が必要で、
  生成時間・メモリが大きいため今回の環境では測定していない。1K / 4K / 17K のみ実測。
- 複数 Meshlet Mesh の同時描画、GPU Skinning 併用時の Meshlet 描画。
- 他 GPU・他 OS・モバイル。

## 6. 注意

- Frame time は vsync に依存するため、この表では使っていない。
- GPU timestamp は 0.05 ms 級でばらつく。過度に精密に扱わない。
- SwiftShader の場合は `adapterMode: "swiftshader"` であり、この数値と比較できない。
