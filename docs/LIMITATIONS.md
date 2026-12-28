# 既知の制限・対応ブラウザ（要約）

> これは要約です。詳細・重大度・未検証範囲はルートの [`KNOWN_ISSUES.md`](../KNOWN_ISSUES.md)、
> 機能ごとの状態は [`FEATURE_MATRIX.md`](../FEATURE_MATRIX.md) を参照してください。
> 最終更新: P5-J1 時点（P0 で要約化、2026-12-23）

## 対応ブラウザ（要約）
- **必須**: WebGL 2（`canvas.getContext('webgl2')`、`isSupported()` で判定）。WebGPU は任意で、使える環境では WebGPU バックエンドも選べる。
- **動作確認済み**: Chromium（Playwright 同梱）+ SwiftShader（WebGL2 のソフトウェア描画）、および Apple M2 / Metal の WebGPU（保存済み E2E レポート）。
- **未確認**: 実 GPU の WebGL2、Firefox、Safari、iOS/Android 実機。これらは「動くはず」であって確認したとは言えない。確認手順は [TESTING.md](TESTING.md)。
- **動かないもの**: `file://` から開く ES モジュール、WebGL 2 非対応環境、Blob Worker を禁止する CSP 下での Worker 物理（メインスレッドへフォールバック）。

## 主要な制限（要約）
- **描画**: Blinn-Phong のみ（PBR・法線マップ・SSAO/SSR/ブルーム・トーンマッピング・MRT・デファードは未実装）。影は方向光 1 灯。WebGPU は基本フォワード描画のみ。
- **GPU Compute 系**: WebGPU のみ。WebGL2 では `E_BACKEND_UNSUPPORTED` か CPU フォールバック（`effectiveMode` で明示）。統合は InstancedMesh など限定的。HZB は前フレーム深度。
- **物理**: `PhysicsWorld` は球と AABB（回転なし）。`CollisionWorld` は検出専用。拘束は実験的。GPU 物理は積分・Broad Phase・Narrow Phase の一部で、Solver は段階による。Warm Starting・Sleeping は未実装。
- **Soft Body / Fluid**: GPU ソルバは WebGPU のみ。Soft Body の Normal/Mesh 同期は CPU。表面再構築・自己衝突・双方向連成は未実装。ファサードの `effectiveMode` は `'cpu'` 固定の残存不一致がある。
- **アセット**: glTF は部分対応。FBX・Draco/KTX2/meshopt は未対応。
- **ワールド**: Floating Origin は既定 X/Z のみ。天候・雲・大気散乱・水面反射は未実装。メモリ量は見積り。
- **入力・音声**: タッチ・ゲームパッド・ポインタロックは実機未確認。音声出力は未確認。
- **大規模数・長期稼働**: 100 万規模や数時間連続稼働は未測定・未検証。
- **ライセンス**: 未設定（`UNLICENSED`）。

## その他
- 1 つの canvas に同時に 1 エンジン。
- `position.set(x,y,z)` は TypedArray の `set` で意図通りに動きません。`setPosition()` を使ってください。
