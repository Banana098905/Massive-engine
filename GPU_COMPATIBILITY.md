> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU COMPATIBILITY（P3-E）

実際に確認した環境だけを「検証済み」とし、それ以外は未検証と明記する。

## 1. 環境マトリクス

| 環境 | WebGL2 | WebGPU | GPU Compute | 検証 |
|---|---|---|---|---|
| macOS 26.7.2 / Apple M2 / Chromium headless（Metal） | ✅ | ✅ | ✅ | **P3-E で実測**（`apple/metal-3`） |
| macOS / Apple M2 / Chromium / WebGL2 | ✅ | — | ❌（Compute 非対応） | **実測**（P3-E 最終実行はブラウザスイート 58/58。過去に間欠的な GL エラーあり） |
| Chromium + SwiftShader（ソフトウェア WebGPU） | ✅ | ✅ | ✅（低速） | P2/P3 の一部で使用。P3-E では未再実行。実 GPU ではない |
| Firefox | 未検証 | 未検証 | 未検証 | Playwright の Firefox バイナリが無いため未検証 |
| Safari / WebKit | 未検証 | 未検証 | 未検証 | Playwright の WebKit バイナリが無いため未検証 |
| Windows / Linux GPU | 未検証 | 未検証 | 未検証 | 実機なし |
| iOS / Android | 未検証 | 未検証 | 未検証 | 実機なし |

「Chromium + Metal の Apple M2」以外は、性能・描画・Compute を保証しない。

## 2. 機能 × バックエンド

| 機能 | WebGPU | WebGL2 |
|---|---|---|
| ComputePipeline / StorageBuffer | ✅ | ❌ `E_BACKEND_UNSUPPORTED` |
| GPU Particle | ✅（Compute + billboard） | ❌（既存 CPU `ParticleSystem` は使える） |
| GPU Frustum Culling | ✅（Compute + Indirect Draw） | CPU Frustum Culling のみ（`effectiveMode='cpu'`） |
| GPU Skinning | ✅（Compute + 出力頂点を描画） | CPU Skinning（`effectiveMode='cpu'`） |
| GPU Culling + Skinning 併用 | ✅ | ❌（GPU 機能なし） |
| GPU Particle + Culling + Skinning 同一 Scene | ✅ | ❌（CPU 代替のみ） |

WebGL2 で GPU Compute を実行したようには表示しない。`effectiveMode` / `gpuSupported` で確認できる。

## 3. ブラウザ API の前提

- WebGPU: `navigator.gpu`、`requestAdapter()`、`requestDevice()`、セキュアコンテキスト（https / localhost）。
- WebGL2: `canvas.getContext('webgl2')`。
- timestamp-query はアダプタの features に依存（Apple M2 / Metal では利用可）。
- 実 GPU の判別はアダプタ情報（`apple/metal-3`）とベンチレポートの `adapterMode` で行う。
  `swiftshader` はソフトウェア実装。

## 4. 既知の非互換・制限

- WebGL2 は Compute 非対応（仕様）。
- 既存 WebGL2 ブラウザスイートには間欠的な `GL INVALID_OPERATION (1282)` がある
  （P2.1 ベースラインでも再現。P3-E の回帰ではない）。
- WebGPU の NDC z は [0,1] だが、既存射影行列は GL 規約（z [-1,1]）。カリングは保守的。
- 実機・他ブラウザの確認はハードウェアが無いため未実施。

## 5. P4-A Occlusion / HZB

| 機能 | WebGPU | WebGL2 |
|---|---|---|
| GPU HZB 生成 | ✅（実 GPU で確認） | ❌ Compute 非対応 |
| GPU Occlusion 判定 | ✅（InstancedMesh + Indirect Draw） | ❌ |
| CPU HZB（`HierarchicalZBuffer`） | ✅（standalone・全環境） | ✅（standalone） |
| Renderer への CPU Occlusion 統合 | ❌ 未実装（深度 readback が無い） | ❌ 未実装 |
| `effectiveOcclusionMode` | `gpu` または `off` | 常に `off` |

WebGL2 で `setOcclusionMode('gpu')` を呼んでも `occlusionEffective` は `off` で、
`occlusionFallbackReason` に理由が表示される。GPU で判定したようには見せない。

## 6. P4-B Meshlet / Cluster Culling

| 機能 | WebGPU | WebGL2 |
|---|---|---|
| Meshlet 生成・Cluster・LOD・境界・Cone | ✅（CPU） | ✅（CPU） |
| GPU Meshlet / Cluster Culling | ✅（実 GPU で確認） | ❌ Compute 非対応 |
| Meshlet Renderer 統合（Vertex Shader + Indirect Draw） | ✅ | ❌ 通常 Mesh 描画へフォールバック |
| HZB Occlusion 連携 | ✅（P4-A を再利用） | ❌ |
| `effectiveMode` | `cpu` / `gpu` / `auto` | `cpu`（`rendererIntegrated = false`） |

WebGL2 では Meshlet のデータ構造と CPU カリングは使えるが、GPU Compute / Storage Buffer が
無いため Meshlet 描画は行わず、通常 Mesh として描画する。GPU で実行したようには表示しない。

## 7. P4-C GPU Driven Rendering

| 機能 | WebGPU | WebGL2 |
|---|---|---|
| GPU Scene Data / Draw Command / Indirect Draw | ✅（実 GPU で確認） | ❌ Compute / Storage / Indirect 無し |
| GPU LOD Selection | ✅ | ❌（CPU は LOD 0 固定の参照のみ） |
| GPU Driven 描画の Renderer 統合 | ✅ | ❌ 通常 Mesh 描画を維持 |
| CPU コマンド生成（`generateDrawCommandsCPU`） | ✅ | ✅（データレベル） |
| `effectiveMode` | `gpu` / `cpu` / `auto` | `cpu`（`rendererIntegrated = false`） |

WebGL2 で GPU Driven を実行したようには表示しない。`engine.gpuDriven.effectiveMode` と
`rendererIntegrated` で確認できる。

## 8. P4-D 最終 QA

| 項目 | 結果 |
|---|---|
| macOS / Apple M2 / Chromium / WebGPU (Metal) | ✅ Advanced Lab 全機能 + 300 フレーム + Resize + Camera + Device Lost |
| macOS / Apple M2 / Chromium / WebGL2 | ✅ Compute 依存機能は off / CPU 代替を明示。既存描画は維持 |
| MASSIVE ENGINE STUDIO | ❌ リポジトリに実体が無く未検証（接続面のみ提示） |
| Firefox / Safari / Windows / Linux / モバイル | ❌ 未検証 |

## 9. P5-H
GPU Narrow Phase は WebGPU のみ（実 GPU 検証済み）。WebGL2 は CPU Narrow Phase。GPU Contact Solver は未実装で、Solver は CPU。`effectiveMode` で実際の方式を公開する。

## 10. P5-H2
GPU Contact Solver は WebGPU のみ（実 GPU 検証済み）。WebGL2 は CPU Solver。`effectiveSolverMode` で実際の経路を公開し、GPU を偽装しない。

## 11. P5-I
GPU XPBD は WebGPU のみ（実 GPU 検証済み）。WebGL2 は CPU XPBD。`requestedMode` / `effectiveMode` で実際の方式を公開し、GPU を偽装しない。Normal Update と Mesh 同期は CPU。
