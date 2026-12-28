> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# ADVANCED RENDERING BENCHMARKS（P4-D 集約）

各機能の詳細・生データ:
- `GPU_BENCHMARKS.md`（Particle / Culling / Skinning）
- `OCCLUSION_CULLING_BENCHMARKS.md`
- `MESHLET_BENCHMARKS.md`
- `GPU_DRIVEN_BENCHMARKS.md`

## 1. 環境

| 項目 | 値 |
|---|---|
| ハードウェア | Apple M2（10-core GPU, MacBook Air） |
| OS | macOS 26.7.2 |
| ブラウザ | Chromium headless（Playwright 1.65.2） |
| WebGPU アダプタ | `apple / metal-3`（実 GPU） |
| timestamp-query | 利用可 |
| Node.js | v24.21.0 |
| 設定 | 起動引数 `--enable-unsafe-webgpu --use-angle=metal --ignore-gpu-blocklist` |

SwiftShader は実 GPU ではない（レポートの `adapterMode` で区別）。

## 2. 結果サマリ（実測）

| 機能 | 規模 | CPU ms | GPU timestamp ms | 備考 |
|---|---|---:|---:|---|
| Particle | 1,000 | 0.123 | 0.0057 | CPU は JS ミラー |
| Particle | 100,000 | 1.487 | 0.107 | 状態は GPU 常駐 |
| Culling | 1,000 | 1.21 | 0.033 | InstancedMesh |
| Culling | 100,000 | 50.26 | 0.253 | CPU 最適化後 |
| Skinning | 1,000 頂点 | 3.74 | 0.045 | 32 Joint |
| Skinning | 120,000 頂点 | 58.72 | 0.275 | 32 Joint |
| Skinning | 20,000 頂点 × 4 | 12.44 | 0.182 | 複数キャラ |
| Occlusion | 1,024 | 4.6 | HZB 0.060 / cull 0.017 | CPU HZB+判定 |
| Occlusion | 100,000 | 32.4 | HZB 0.054 / cull 0.176 | |
| Meshlet | 1,061 | 3.2 | 0.047 | 通常描画 2.38 ms / Meshlet 0.90 ms |
| Meshlet | 16,928 | 21.8 | 0.151 | 通常描画 5.82 ms / Meshlet 2.18 ms |
| GPU Driven | 1,000 Object | CPU 生成 33.1 | 0.198 | 通常 Instanced 10.36 ms / GPU Driven 8.58 ms |
| GPU Driven | 100,000 Object | CPU 生成 1,039 | 2.006 | 通常 Instanced 180.08 ms / GPU Driven 31.64 ms |

## 3. 解釈

- GPU timestamp は Compute の実 GPU 時間。CPU 値・GPU wall・Readback・Render は CPU 計測で別物。
- GPU が常に速いとは限らない。小規模では固定オーバーヘッドで CPU が有利な場合がある
  （Occlusion 1K、Skinning 1K、GPU Driven の Occlusion OFF など）。
- Frame time は vsync 依存のため、スケーリングの指標にしない。
- CPU 値はシステム負荷で変動する。同一実行内の相対比較に使う。

## 4. 測定していない条件

- 1,000,000 Particle / Object
- 50,000 / 100,000 Meshlet
- 他 GPU・他 OS・Firefox/Safari・モバイル
- 複数 Material group の大規模ケース

これらを「対応」と断定しない。

## 5. 再現

各ベンチのコマンドは個別ドキュメントに記載。共通で `npm run build` 後に
`MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-*-bench.mjs` を実行する。
