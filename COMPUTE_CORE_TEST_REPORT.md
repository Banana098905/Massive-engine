> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# COMPUTE CORE TEST REPORT（P3-A）

実行日: 2026-12-08
対象: Compute Core（ComputePipeline / StorageBuffer / Dispatch / Readback）

## 1. 実行環境

| 項目 | 値 |
|---|---|
| OS | macOS 26.7.2（Build 25G332） |
| GPU | Apple M2（8-core CPU / 10-core GPU, MacBook Air） |
| Node.js | v24.21.0 |
| ブラウザ | Chromium（Playwright 1.65.2, headless） |
| WebGPU 起動 | `--enable-unsafe-webgpu --use-angle=metal --ignore-gpu-blocklist` |
| アダプタ | `apple / metal-3`（実 GPU・Metal） |

## 2. 単体テスト（モック）

コマンド: `npm test`

| 項目 | 結果 |
|---|---|
| 全テスト数 | **445** |
| PASS | **445** |
| FAIL | **0** |
| うち Compute Core 新規 | **11** |

Compute Core の 11 件（`tests/unit/compute-core.test.js`）は偽の `GPUDevice` による
**CPU 側ロジックの検証**です。WGSL は実行せず、コマンド記録とバッファのバイトコピーのみを行います。
**実 GPU の Compute 実行を確認するものではありません。**

検証内容:

1. WGSL の workgroupSize 解析・正規化・パイプラインキャッシュ（同一キーはハンドル共有）
2. 不正 WGSL → `E_WGSL`（行・列付き）、空 code / entryPoint → `TypeError`
3. BindGroup 検証（binding 重複・offset 整列・size 上限・範囲・空 entries・破棄済み）
4. Dispatch 検証（0・非整数・上限超過・別パイプラインの BindGroup・破棄後）
5. StorageBuffer Upload / Readback（`Uint32Array`・部分 read・範囲/整列エラー・readOnly）
6. Buffer Resize（内容保持・旧バッファ解放・縮小・サイズ検証）
7. Buffer Copy / Disposal（冪等・Registry 整合）
8. Device Lost（dispatch / readback が `E_DEVICE_LOST`、リソース無効化）
9. GPU Device Limit（maxBufferSize・invocations・workgroup X 上限）
10. WebGL2 は `E_BACKEND_UNSUPPORTED`（ベースインターフェースも同じ）
11. Resource Cleanup（Pipeline / BindGroup / Buffer / Registry が 0 になる）

## 3. 実 GPU テスト（WebGPU / Metal）

コマンド: `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-compute.mjs`
レポート: `tests/browser/report-compute.json`

| 項目 | 結果 |
|---|---|
| テスト数 | **9** |
| PASS | **9** |
| FAIL | **0** |
| アダプタ | `apple / metal-3` |
| max workgroup | `256 x 256 x 64` |
| max invocations | `256` |
| max storage binding | `134217728` bytes |

| # | テスト | 確認したこと |
|---|---|---|
| 1 | Adapter 情報・compute 対応・workgroup 上限 | `isComputeSupported=true`、能力分類、実 limits |
| 2 | u32 StorageBuffer を GPU で計算し Readback が一致 | 64 要素の二乗+7。全要素一致、`[7,8,11,16]`、入力と出力が異なる |
| 3 | 2 パス dispatch（f32）と途中/最終 Readback | pass1 後 `mid0=-7`、pass2 後 `out0=-3.5, out255=283.375` を JS 参照と比較 |
| 4 | Buffer Resize / Copy / Readback | 16→32 bytes で内容保持、8 要素コピー `1..8`、32→8 bytes に縮小 |
| 5 | 不正 WGSL / 不正 entryPoint | 不正 WGSL=`E_WGSL`、存在しない entryPoint=`E_COMPUTE_PIPELINE` |
| 6 | BindGroup / Dispatch の入力検証 | 重複 `E_COMPUTE_BIND_GROUP`、整列 `E_COMPUTE_BIND_GROUP`、範囲 `E_BUFFER_LIMIT`、group 番号 `E_COMPUTE_BIND_GROUP`、0 workgroups=`RangeError`、別パイプライン=`E_COMPUTE_DISPATCH` |
| 7 | WebGL2 では `E_BACKEND_UNSUPPORTED` | pipeline / storage / dispatch すべて。`computeShaders=false` |
| 8 | Device Lost | `device.destroy()` 後、dispatch と readback が `E_DEVICE_LOST`、storage が無効 |
| 9 | デモ `compute-core-demo.html` | GPU 出力と JS 参照が一致（mismatch 0, max err 2.38e-7）、入力から変化 |

実 GPU 結果は Metal アダプタで取得しました。SwiftShader（ソフトウェア実装）は今回使用しておらず、
上記の数値を SwiftShader の結果と混同していません。SwiftShader で実行する場合、
レポートには `adapterMode: "swiftshader"` と記録されます。

## 4. WebGL2 既存ブラウザスイートの回帰確認

コマンド: `node tests/browser/run.mjs`

| 項目 | 結果 |
|---|---|
| テスト数 | 58 |
| PASS | 57 |
| FAIL | 1 |

失敗は `Game: 実ブラウザで起動・描画・停止/再開・一時停止中も描画が続く` の `GLエラー` で、
KNOWN_ISSUES B-3 に記録済みの間欠的な `GL INVALID_OPERATION (1282)` です。
**P2.1 のベースライン ZIP を展開して同じテストを実行しても同じ失敗**を確認したため、P3-A の回帰ではありません。
既存テストは削除・無効化・スキップしていません。

## 5. 未検証

- 性能（スループット・レイテンシ）の計測。機能確認のみ。
- Windows / Linux / Android / iOS、Firefox、Safari の WebGPU。
- 大容量バッファ（maxStorageBufferBindingSize 近辺）の実 GPU 動作。
- GPU Particle / GPU Culling / GPU Skinning（P3-B 以降。本次単位では未着手）。
- 間接 dispatch・複数パス統合・GPU タイマー（未実装）。

## 6. 再現方法

```sh
npm install
npm run build
npm test
MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-compute.mjs
```

Demo: `node tools/serve.mjs 8080` → `http://localhost:8080/examples/compute-core-demo.html`
