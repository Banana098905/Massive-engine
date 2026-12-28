> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# COMPATIBILITY REPORT（P3-E）

詳細は `GPU_COMPATIBILITY.md`。

## 1. 検証環境

| 項目 | 値 |
|---|---|
| ハードウェア | Apple M2（10-core GPU, MacBook Air） |
| OS | macOS 26.7.2 |
| ブラウザ | Chromium（Playwright 1.65.2, headless） |
| WebGPU アダプタ | `apple / metal-3`（実 GPU、timestamp-query 利用可） |
| WebGL2 | 同 Chromium で動作確認 |
| Node.js | v24.21.0 |

## 2. 確認済み

| 環境 | 結果 |
|---|---|
| Chromium / WebGPU / Metal | P3-A〜E の全 GPU 機能が動作。Compute・Particle・Culling・Skinning・共存 |
| Chromium / WebGL2 | 既存 WebGL2 スイート **58/58 PASS**（P3-E 最終実行）。過去には既知の間欠的 GL エラーで 57/58 の回もあった。GPU Compute は非対応を明示 |
| Chromium / WebGPU なし環境 | `E_WEBGPU_UNAVAILABLE` を明示 |

## 3. 未検証（環境が無いため）

- Firefox（WebGPU / WebGL2）
- Safari / WebKit
- Windows / Linux GPU
- iOS / Android / モバイル
- SwiftShader での P3-E 再実行（過去フェーズで使用。実 GPU ではない）

**上記を検証済みとして扱わない。**

## 4. WebGL2 の扱い

| 機能 | WebGL2 |
|---|---|
| Compute / StorageBuffer | `E_BACKEND_UNSUPPORTED` |
| GPU Particle | `E_BACKEND_UNSUPPORTED`（既存 CPU `ParticleSystem` は利用可） |
| GPU Culling | CPU Frustum Culling（`effectiveMode='cpu'`） |
| GPU Skinning | CPU Skinning（`effectiveMode='cpu'`） |

GPU Compute を CPU 実装で代用して「GPU で実行した」と表示しない。
`effectiveMode` / `gpuSupported` / `backendName` で確認できる。

## 5. 既知の非互換・制限

- WebGL2 は Compute Shader / SSBO / Indirect Compute を持たない（仕様）。
- 既存 WebGL2 ブラウザスイートの間欠的な `GL INVALID_OPERATION (1282)`（P2.1 ベースラインでも再現）。
- WebGPU の NDC z は [0,1] だが既存射影は GL 規約。カリングは保守的。
- 8 influence 超、tangent skinning、glTF の完全な animation 再現は未対応（`KNOWN_ISSUES.md`）。

## 6. 推奨

- WebGPU を使う場合は Chromium（macOS は Metal）で、`navigator.gpu` とアダプタを確認する。
- WebGL2 しか無い環境では GPU Particle / GPU Culling / GPU Skinning を前提にしない。
- 他ブラウザ・他 GPU で使う前に、`tests/browser/run.mjs` と各 GPU E2E をその環境で実行する。

## 7. P4-A Occlusion / HZB（追記）

| 環境 | GPU HZB / Occlusion | 備考 |
|---|---|---|
| macOS / Apple M2 / Chromium / WebGPU (Metal) | ✅ 検証済み | `effectiveOcclusionMode = 'gpu'` |
| macOS / Apple M2 / Chromium / WebGL2 | ❌ | `'off'`。Frustum Culling のみ。CPU HZB は standalone |
| Firefox / Safari / Windows / Linux / モバイル | 未検証 | 環境なし |

- WebGPU の NDC z は [0,1] だが既存射影は GL 規約。HZB は既存深度をそのまま最大集約し、
  保守的判定を行う（`HZB_IMPLEMENTATION.md`）。
- Reversed-Z は CPU `HierarchicalZBuffer` のみ対応。GPU は既存 Renderer の標準 Z に合わせる。

## 8. P4-C GPU Driven Rendering（追記）

| 環境 | GPU Driven 描画 | 備考 |
|---|---|---|
| macOS / Apple M2 / Chromium / WebGPU (Metal) | ✅ 検証済み | Indirect Draw・GPU Command 生成 |
| macOS / Apple M2 / Chromium / WebGL2 | ❌ | `effectiveMode='cpu'`、通常 Mesh 描画を維持 |
| Firefox / Safari / Windows / Linux / モバイル | 未検証 | 環境なし |

- WebGPU core には multi-draw indirect が無いため、Draw Call は Material group 数。
- 間接 dispatch は未実装。
- 1,000,000 Objects は未測定（100,000 まで）。
- SwiftShader は実 GPU ではない（`adapterMode` で区別）。

## 9. P4-D 最終 QA（追記）

| 項目 | 結果 |
|---|---|
| macOS / Apple M2 / Chromium / WebGPU (Metal) | ✅ Advanced Rendering Lab 全機能 + 300 フレーム + Resize + Camera + Device Lost |
| macOS / Apple M2 / Chromium / WebGL2 | ✅ Compute 依存機能は off / CPU 代替を明示。既存描画は動作 |
| MASSIVE ENGINE STUDIO | ❌ リポジトリに実体が無く未検証（接続面のみ提供） |
| Firefox / Safari / Windows / Linux / モバイル | ❌ 未検証 |

- WebGPU の NDC z は [0,1]、既存射影は GL 規約。HZB は既存深度をそのまま最大集約する。
- 単体テストは直列実行に変更（並列時の Worker ハング回避）。
- Device Lost の自動復帰は無い。
