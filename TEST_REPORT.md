# MASSIVE ENGINE 3.0 — テストレポート

## P8 大規模検証（2026-12-23・最新・最終段階）

### 環境
| 項目 | 値 |
|---|---|
| OS / CPU | macOS 26.7.2（25G332）/ Apple M2（arm64） |
| GPU | Apple M2 / WebGPU Metal（`metal-3`、実 GPU） |
| ブラウザ | Playwright 1.65.2 の Chromium（headless） |
| Node.js / npm | v24.21.0 / 11.19.0 |

### 段階計測（`node tests/browser/run-scale.mjs` → `report-scale.json`）
| 粒子数 | 中央値 ms/step | p95 | fps | overflow | maxNeighbors | 有限性 | GPU バッファ（計算値） |
|---|---|---|---|---|---|---|---|
| 100K | 9.1 | 9.8 | 109.9 | 0 | 27 | OK | 40.13 MB |
| 250K | 49.4 | 50.3 | 20.2 | 859 | 136 | OK | 51.57 MB |
| 500K | 165.3 | 180.7 | 6.0 | 5,312 | 192 | OK | 70.65 MB |
| 1M | 791.7 | 810 | 1.3 | 35,222 | 222 | OK | 108.79 MB |

- 全 4 段階に到達（OOM・デバイス喪失なし）。overflow のある段階は**性能値のみ有効**で物理精度は保証しない。
- CPU 100K 比較: 238.75 ms/step（4.2 fps、2 step 平均。別実行では 409、P2 は 110.1）。セッション・負荷で大きく変動する。
- 同一条件の再計測で 100K 8.2 / 250K 53.0 / 500K 219.7 / 1M 1,039.4 ms の回もあり、熱・負荷の影響を含む。

### 1 時間連続稼働（`node tests/browser/run-soak.mjs 3700` → `soak-log.json`）
- 開始 / 終了: 2026-12-23T12:27:17Z / 2026-12-23T13:29:26Z、**3,730 秒**（3,600 秒以上）、60 サンプル。
- クラッシュ・デバイス喪失なし、NaN なし、JS ヒープは 18.4 → 17.4 MB（単調増加なし）。
- ms/step の中央値 5.313（全 60 分）。最初の 10 分 6.992 → 最後の 10 分 9.098 で、既定の基準では**性能劣化あり**。ただし分 58〜60 は 4〜5 ms 台に戻っており、**熱による劣化とは断定できない**（原因未確定）。
- overflow は 99,744 セル（粒子の堆積による。物理精度の評価には使わない）。

### メモリ
- 実測: JS ヒープ 18.4 MB（全段階、`performance.memory`）。
- 計算値: GPU バッファ 40.13 → 108.79 MB / CPU 粒子バッファ 4.39 → 43.87 MB。
- NOT VERIFIED: GPU 実確保量、プロセス RSS、external memory。

### 最終チェック
| コマンド | 結果 |
|---|---|
| `npm test` | **558 / 558 成功**（件数は減っていない） |
| `npm run build` | 成功 |
| `npm run types:check` | 成功（終了コード 0） |
| `npm run docs:api` | **終了コード 1**（HTML は `docs/api-generated/` に 204 エントリ生成。32 件の型注釈解析エラー） |
| リンク切れ | **116 リンク / 切れ 0**（140 Markdown ファイル、P8 で再計測） |

- `docs:api` の終了コードは P6 検証側の「0」と P7 報告の「1」が食い違っていた。P8 で同一環境において再実行した結果は **1**。P6 の「0」は `npm run docs:api | tail` のパイプで `$?` が `tail` の終了コードを見ていた計測ミスと判断する（環境差ではない）。警告 32 件は型注釈の書き方によるもので、握りつぶしていない。

### 未検証の範囲
- 他 GPU・OS・ブラウザ。
- 1M の物理精度（overflow）。
- GPU メモリの実測。

---

## P7 配布基盤（前段階・履歴）

### 環境
| 項目 | 値 |
|---|---|
| OS / CPU | macOS 26.7.2（25G332）/ Apple M2（arm64） |
| Node.js / npm | v24.21.0 / 11.19.0 |
| TypeScript / JSDoc | 7.1.2 / 4.0.5（開発依存） |

### 実行結果
| コマンド | 結果 | 備考 |
|---|---|---|
| `npm test` | **558 / 558 成功、失敗 0** | 回帰なし。 |
| `npm run build` | 成功 | |
| `npm run types:check` | 成功（終了コード 0） | |
| `npm run types:emit` | 成功 | `types-generated/` に `.d.ts` **120 個**（トップ階層 62 + 8 サブディレクトリ内 58）。 |
| `npm run docs:api` | HTML 生成（jsdoc の終了コードは **1**） | `docs/api-generated/` に 204 エントリ。TS 風型注釈の解析警告が残る。 |
| `npm pack --dry-run` | **131 ファイル**、2.8 MB（packed）/ 10.3 MB（unpacked） | `index.d.ts` を含む。 |
| Tarball install テスト | **成功** | `import('massive-engine')`・`import('massive-engine/src/math.js')`・`index.d.ts` の同梱を確認。 |

### ライセンス
- 決定していない。`UNLICENSED` のまま、`LICENSE` は未作成。比較表と下書きは `P7_DISTRIBUTION_REPORT.md` / `docs/LICENSE-MIT.draft.txt`。

### 未検証の範囲
- 所有者によるライセンス決定と `LICENSE` 追加。
- Studio / BLOCKCRAFT / P5-E の統合（ZIP 内に実体が無い）。
- npm レジストリへの公開（ライセンス未決定のため実施しない）。
- GitHub Actions の実 CI、他ブラウザ・他 GPU。
- JSDoc の解析警告の完全解消。

---

## P6 開発者体験（前段階・履歴）

### 環境
| 項目 | 値 |
|---|---|
| OS / CPU | macOS 26.7.2（25G332）/ Apple M2（arm64） |
| Node.js / npm | v24.21.0 / 11.19.0 |
| TypeScript / JSDoc | 7.1.2 / 4.0.5（開発依存） |
| ブラウザ | Playwright 1.65.2 の Chromium（WebGL2 は SwiftShader、WebGPU は Metal） |

### 実行結果
| コマンド | 結果 | 備考 |
|---|---|---|
| `npm test` | **558 / 558 成功、失敗 0** | position 罠 4 件を追加。 |
| `npm run build` | 成功 | |
| `npm run types:check`（tsc） | **成功（終了コード 0）** | `index.d.ts` + `tests/types/sample.ts` を strict でチェック。 |
| `npm run types:emit`（tsc） | 成功 | `types-generated/` に 120 個の `.d.ts`（トップ階層 62 + サブディレクトリ 58）。ルート `index.d.ts` は対象外（手書き）。 |
| `npm run docs:api`（jsdoc） | 成功（警告あり） | `docs/api-generated/` に HTML。TS 風型注釈の解析警告。 |
| `npm run api:inventory` | 成功 | 373 exports / `docs/API.md` 記載 77 / 未記載 296。 |
| `node tests/browser/run-gpu-contact-solver.mjs`（Metal） | **5 / 5 成功** | 角 Impulse 比較は動的 3 箱のみを対象。 |

### position の罠（テスト結果）
| 操作 | 結果 |
|---|---|
| 素の `Float64Array.set(1,2,3)` | 例外も警告も無く値は `[0,0,0]` のまま（無言で壊れる） |
| `Node.position.set(1,2,3)`（P6 後） | `[1,2,3]` になり `markDirty()` される |
| `Node.position.set([7,8,9])` / `set([1,2],1)` | 従来の TypedArray 動作を維持 |
| `Node.scale.set(1,2,3)` | 従来どおり無言で無視（未対策・文書化） |

### 未検証の範囲
- 全公開 API の型は定義していない（主要 API のみ）。
- JSDoc の警告解消、生成ドキュメントの内容レビュー。
- GitHub Actions の実 CI。
- 他ブラウザ・他 GPU。

---

## P5 物理の実用化（前段階・履歴）

### 環境
| 項目 | 値 |
|---|---|
| OS / CPU | macOS 26.7.2（25G332）/ Apple M2（arm64） |
| Node.js / npm | v24.21.0 / 11.19.0 |
| ブラウザ | Playwright 1.65.2 の Chromium。WebGL2 は SwiftShader、WebGPU は Metal（`apple/metal-3`、実 GPU） |
| esbuild | 0.28.2 |

### 実行結果
| コマンド | 結果 | 備考 |
|---|---|---|
| `npm test` | **554 / 554 成功、失敗 0** | 剛体 5 件 + 逆慣性 1 件を追加。 |
| `npm run build` | 成功 | |
| `node tests/browser/run-gpu-contact-solver.mjs`（Metal） | **5 / 5 成功** | 角 Impulse の前後比較を追加。 |
| `node tests/browser/run-gpu-physics.mjs`（Metal） | **5 / 5 成功** | 回帰なし。 |
| `node tests/browser/run-gpu-rigid-body.mjs`（Metal） | **9 / 9 成功** | 回帰なし。 |
| `node tests/browser/run-rendering.mjs`（SwiftShader） | **4 / 4 成功** | `report-rendering.json` をフル実行で復元。 |

### 数値結果
| 検証 | 結果 |
|---|---|
| 10 段積み・300 ステップ（Warm Starting ON） | 最大変位 **0.0183 m**、最大速度 **0.0222 m/s** |
| 同（Warm Starting OFF） | 最大変位 **5.3585 m**（崩壊） |
| Capsule × 箱 | 箱上面 1.0 + 半長 0.5 + 半径 0.3 = 1.8 に ±0.06 で静止、貫通なし |
| OBB × OBB（両方回転） | 深い貫通なし（y > 0.7）、接触点数 1〜4、クォータニオン正規化を確認 |
| 箱 × 平面の接触点 | >= 3 |
| 起床条件 | 衝突・`applyForce`・`applyTorque` のすべてで起床 |
| GPU 角 Impulse（等方 vs ワールドテンソル、3 箱・60 ステップ） | 残留スピン **8.70 vs 1,830.70**。テンソル版は数理的に正しいが現行 Jacobi ソルバでは不安定 |

### 未検証の範囲
- 他 GPU・他 OS・他ブラウザでの GPU 物理。
- GPU の箱 vs 地面平面（既存の半径不一致）、GPU テンソルモードの安定化。
- CCD などの既存制限（`KNOWN_ISSUES.md`）。

---

## P4 アセット対応（前段階・履歴）

### 環境
| 項目 | 値 |
|---|---|
| OS / CPU | macOS 26.7.2（25G332）/ Apple M2（arm64） |
| Node.js | v24.21.0 |
| ブラウザ | Playwright 1.65.2 の Chromium（headless、WebGL2 は SwiftShader のソフトウェア描画） |
| 画面 | ビューポート 900×600（デモ） |

### 実行結果
| コマンド | 結果 | 備考 |
|---|---|---|
| `npm test` | **548 / 548 成功、失敗 0** | glTF アセット 5 件を追加。 |
| `npm run build` | 成功 | dist とルートバンドルを再生成。 |
| `node tests/browser/run-assets.mjs` | **3 / 3 成功** | `report-assets.json`。 |
| `node tests/browser/run-rendering.mjs --only "法線マップ"` | 成功 | 構図を直した `screenshots/02-normal-map.png` を再撮影（3 分割すべてに描画あり）。 |

### 実描画の確認内容
| スクリーンショット | 確認したこと |
|---|---|
| `screenshots/06-gltf-boxtextured.png` | BoxTextured がテクスチャ付きで描画される（ピクセル 540,000 中、662 色の多様性）。ページエラー 0。 |
| `screenshots/07-gltf-boxanimated-a.png` | BoxAnimated を t=0.15 s で描画。ノード位置 y=0.302（キー 0→1.25 s の線形補間と一致）。 |
| `screenshots/08-gltf-boxanimated-b.png` | 同じモデルを t=0.65 s で描画。位置 y=1.31。2 画像の差分は 3,716 px で、アニメーションが再生されている。 |
| `screenshots/02-normal-map.png` | P3 の持ち越し。3 平面（TANGENT / 法線マップ無し / 微分）が画面の各 3 分の 1 に描画される。 |

### 検証した glTF の機能
- 埋め込み画像（bufferView）・data URI 画像のバイト列、MIME、sampler の wrap/filter マッピング。
- マテリアルの baseColor / normal テクスチャ接続、metallic / roughness 係数、PBR 有効化。
- ノード TRS アニメーション（LINEAR / STEP）の clip 化と `GLTFAnimationPlayer` による再生。
- 公開サンプル（BoxTextured / BoxAnimated / Fox）の解析。Fox の skin と複数アニメーションも確認。
- 未対応の明示: `extensionsRequired` はエラー、任意拡張は警告、モーフは警告スキップ、sparse / Draco はエラー。

### 未検証の範囲
- 実 GPU・Firefox・Safari・モバイルでの描画。
- 外部 URI の画像・バッファの取得（呼び出し側の機能）。
- metallicRoughness / emissive / occlusion テクスチャの描画（Material にスロットが無いため未接続）。
- glTF の sRGB 色空間の正確な再現。
- Fox のスキニング付きアニメーション描画（skin 解析はテスト済み、描画は未実施）。

---

## P3 描画品質向上（前段階・履歴）

### 撮影・実行環境（スクリーンショット共通）
| 項目 | 値 |
|---|---|
| OS / CPU | macOS 26.7.2（25G332）/ Apple M2（arm64） |
| 描画 | Chromium（Playwright 1.65.2）+ **SwiftShader**（WebGL2 ソフトウェア描画）。実 GPU ではない |
| 画面 | ビューポート 800×600、描画キャンバス 480×320（デモは 900×600） |
| Node.js | v24.21.0 |

### 実行結果
| コマンド | 結果 | 備考 |
|---|---|---|
| `npm test` | **543 / 543 成功、失敗 0** | PBR/接線 8 件 + IBL 5 件を追加。 |
| `npm run build` | 成功 | dist とルートバンドルを再生成。 |
| `node tests/browser/run-rendering.mjs` | **4 / 4 成功** | `report-rendering.json`。PBR 比較、法線マップ、HDR+Bloom+Tone、IBL。 |
| `examples/pbr-demo.html` の起動確認 | 成功 | ページエラー 0、canvas 900×600、`screenshots/05-pbr-demo-example.png`。 |
| 相対リンク切れチェック | 全件解決 | 新しい `docs/PBR_AND_IBL.md` 等を含む。 |

### 実描画の確認内容
| スクリーンショット | 確認したこと |
|---|---|
| `screenshots/01-pbr-vs-blinn-phong.png` | 同じ色・同じ球で PBR（metallic 0.85 / roughness 0.25）と Blinn-Phong が描き分けられる。GL エラー 0。 |
| `screenshots/02-normal-map.png` | 法線マップ有り/無しで画像が変わる（差分 90,655 px）。TANGENT 属性あり・微分フォールバックの両方が動く。中央は法線マップ無し。 |
| `screenshots/03-hdr-tonemap-bloom.png` | `hdr:true` で `stats.hdr='on'`（RGBA16F が SwiftShader で renderable）。ACES トーンマップ + Bloom の ON/OFF で差分 23,841 px。GL エラー 0。 |
| `screenshots/04-ibl.png` | 合成 HDR 環境を `setEnvironment` したとき PBR 球の描画が変わる（差分 23,014 px）。mip 7 段。GL エラー 0。 |
| `screenshots/05-pbr-demo-example.png` | 比較デモページがエラー無く起動し描画される。 |

### 未検証の範囲
- **実 GPU** での PBR / 法線マップ / HDR / Bloom / IBL の見た目と性能（確認は SwiftShader のみ）。
- HDR 拡張を持たないブラウザでの LDR フォールバック（コードパスはあるが、拡張を外した実環境では未確認）。
- WebGPU バックエンドでの P3 描画機能（未実装）。
- Firefox / Safari / モバイル。
- IBL の見た目の正しさの数値的な基準（SH の数学は単体テストで確認、見た目は目視）。

---

## P2 P5 GPU Physics 統合（前段階・履歴）

このセクションは P2 で実際に実行した結果。実行していないものは「未検証」と明記する。

### 環境
| 項目 | 値 |
|---|---|
| OS | macOS 26.7.2（Build 25G332） |
| CPU / GPU | Apple M2（arm64）。WebGPU アダプタは `apple/metal-3`（Metal） |
| Node.js / npm | v24.21.0 / 11.19.0 |
| ブラウザ | Playwright 1.65.2 の Chromium（headless、`--enable-unsafe-webgpu --use-angle=metal`） |
| esbuild | 0.28.2 |

### 実行結果
| コマンド | 結果 | 備考 |
|---|---|---|
| `npm test` | **530 / 530 成功、失敗 0** | `stepAsync` 接続テストを 1 件追加。 |
| `npm run build` | 成功 | dist 4 ファイル + ルートバンドルを再生成。 |
| `node tests/browser/run-fluid-gpu.mjs`（`MASSIVE_WEBGPU_ADAPTER=metal`） | **8 / 8 成功** | 各 Pass・resize・長時間・100K・CPU/GPU 比較を含む。 |
| `node tests/browser/run-soft-body-gpu.mjs` | **2 / 2 成功** | 169 nodes、CPU との最大誤差 0.425。 |
| ブラウザ WebGL2 フルスイート | **未実行（P2）** | `report.json` は 2026-12-10 の記録 57/58 を復元（P1 の部分実行 0/1 は別名保存）。 |
| GitHub Actions | **未検証** | 実行していない。 |

### GPU Fluid の計測値（Apple M2 / Metal、実 GPU）
| 計測 | 粒子数 | 結果 |
|---|---|---|
| 100K GPU | 100,000 | **7.58 ms/step（131.9 fps）**、20 step、overflow セル 74,767、maxNeighbors 262 |
| 100K CPU（比較） | 100,000 | **110.1 ms/step（9.1 fps）**、2 step |
| 速度比（GPU/CPU） | 100,000 | **約 14.5 倍** |
| readback（描画同期のコスト） | 100,000 | 7.63 MB / 4.9 ms |
| GPU / CPU 比較 | 4,096 | GPU 0.91 ms/step、CPU 7.22 ms/step（約 7.9 倍）、10 step 後の最大位置誤差 0.099 |
| 長時間安定性 | 1,024 | 600 step（10 秒）、0.298 ms/step、非有限値なし、最大 overflow 477 セル |

計測方法: GPU 時間は `queue.onSubmittedWorkDone()` で完了を待って計測（timestamp query ではない）。CPU は同じ初期配置・同じ環境で `FluidWorld.step` を実行。100K の GPU は近傍バケット容量（64）を超えるため密度は過小評価で、**性能値は有効だが物理精度は保証しない**。

### 発見・修正した不具合
- GPU SPH が `FluidMaterial.restitution`（存在しないフィールド）を params に書き、NaN になっていた。1024 粒子が 40 step 以内に NaN → 修正後は 600 step で非有限値なし。詳細は `CHANGES.md`。
- `enableGPU()` 後の粒子追加・削除が GPU バッファに反映されなかった → `upload` / `ensureUploaded` で同期。

### 未検証の範囲
- WebGL2 のフルスイート再実行、実 GPU の WebGL2、Firefox、Safari、モバイル。
- 100K の物理精度（overflow により密度が過小評価）、100 万粒子。
- ゼロコピー描画（未実装・readback 経由）、Fluid/Soft と Rigid の双方向連成（未実装）。
- GitHub Actions の実 CI。

---

## P1 CI・テスト安定化（前段階・履歴）

このセクションは P1 で実際に実行した結果。実行していないものは「未検証」と明記する。
製品コードの挙動変更は無い（テストとドキュメントのみ）。

### 環境
| 項目 | 値 |
|---|---|
| OS | macOS 26.7.2（Build 25G332） |
| CPU / GPU | Apple M2（arm64）。WebGPU アダプタは過去レポートで `apple/metal-3` |
| Node.js / npm | v24.21.0 / 11.19.0 |
| ブラウザ | Playwright 1.65.2 の Chromium（WebGL2 は SwiftShader、headless） |
| esbuild | 0.28.2 |

### 実行結果
| コマンド | 結果 | 備考 |
|---|---|---|
| `npm ci` | 成功 | CI と同じ導入コマンド。esbuild の postinstall 警告は出るが `npx esbuild --version` = 0.28.2 で動作確認。 |
| `npm test` × 3 連続 | **529/529 成功 × 3** | 失敗 0。P1 のテスト修正後。 |
| `npm run build` | 成功 | dist 4 ファイルを再生成。 |
| `node tests/browser/run.mjs --only "Game: 実ブラウザ"` | **16 回中 6 回失敗（GL 1282）** | GL 1282 を再現（下記）。 |
| `.github/workflows/*.yml` の YAML 構文 | 成功 | Ruby Psych でパース。 |
| GitHub Actions 上での CI | **未検証** | 実行していない。ローカル相当コマンドのみ確認。 |
| ブラウザ E2E フルスイート | **未実行（P1）** | 保存レコード: `report.json` 57/58、`report15.json` 13/13、WebGPU Metal 合計 99/99。 |

### テスト安定化の根拠
- **100km テスト**: `budgetMs: 3`（1 フレーム 3ms 予算）は CPU 速度で処理量が変わり、`chunksLoaded > 1000` がフレークし得る。実測は 3ms で 3,747〜4,564、`Infinity` で 9,780〜9,877。`Infinity` にして作業を完結させ、**閾値は変えずに**決定化した（実行時間 約 6 s → 約 12 s）。
- **[5] 150 m/s テスト**: 実測でウォームアップ（最初の 60 フレーム）だけ ready 0.90〜0.92 / near 0.88〜0.89、以降は全実行 1.00 / 1.00。既存閾値（0.95 / 0.9）のまま、評価区間を定常状態に限定した。全体平均もログに残す。

### GL INVALID_OPERATION (1282) の再現調査
- 再現環境: macOS 26.7.2 / Apple M2 / Playwright 1.65.2 Chromium + SwiftShader。
- 再現率: 単独実行 16 回中 6 回（約 38%）。エラーは capture 直後にも pause/stop/start 後にも観測。
- 切り分け: `beginQuery`/`endQuery` 回数は全実行で一致（タイマークエリのリークなし）。影 OFF で 6 回中 2 回失敗。GPU タイマー OFF で 6 回中 0 回（サンプル少・因果未確定）。KHR_debug は利用不可。`gl.getError()` を挿すと症状が消える Heisenbug のため、GL 呼び出し単位の特定は未達。
- 未解決として `KNOWN_ISSUES.md` に記録。

### 未検証の範囲
- GitHub Actions の実 CI（ワークフローは追加したが未実行）。
- ブラウザ E2E のフルスイート、実 GPU の WebGL2、Firefox、Safari、モバイル、音声出力。
- GL 1282 の根本原因と修正。

---

## P0 ドキュメント整備（前段階・履歴）

最終更新: 2026-12-23（P0 ドキュメント整備）
このファイルには**実際に実行した**テストと結果だけを記録する。実行していないものは「未検証」と明記する。
旧レポートは `TEST_REPORT_P5_J1_HISTORICAL.md`（歴史的記録）。

## 1. 環境

| 項目 | 値 |
|---|---|
| OS | macOS 26.7.2（Build 25G332） |
| CPU / GPU | Apple M2（arm64）。WebGPU アダプタは過去レポートで `apple/metal-3` |
| Node.js | v24.21.0 |
| npm | 11.19.0 |
| esbuild | 0.28.2（devDependency） |
| Playwright | 1.65.2（devDependency。P0 ではブラウザテストを実行していない） |

## 2. 実行したコマンドと結果

| コマンド | 結果 | 備考 |
|---|---|---|
| `npm install` | 成功 | devDependencies（esbuild / playwright）を導入。 |
| `npm test`（`node --test --test-concurrency=1 "tests/unit/*.test.js"`） | **529 / 529 成功、失敗 0** | 38 テストファイル。所要 約 37 秒（`duration_ms` 36957）。P0 の変更後に再実行した最終結果。 |
| `npm run build`（`node tools/build.mjs`） | 成功 | `dist/massive-engine.js` 1593.5 KB / `.min.js` 979.8 KB / `.esm.js` 1517.7 KB / `.esm.min.js` 979.1 KB。 |
| 相対リンク切れチェック（Node スクリプト） | **116 / 116 解決、切れ 0** | 全 Markdown 132 本が対象。外部 URL は未検査。 |
| ブラウザ E2E（`tests/browser/run*.mjs`） | **P0 では未実行** | ドキュメントのみの変更のため。環境と過去記録は下記。 |

## 3. ブラウザ E2E の参照記録（P0 未再実行）

| 記録 | 結果 | 出所 |
|---|---|---|
| WebGL2 `run.mjs` | 57 / 58（1 件は既知の間欠的 `GL INVALID_OPERATION (1282)`） | `tests/browser/report.json`（2026-12-10、Chromium + SwiftShader） |
| WebGL2 `run15.mjs` | 13 / 13 | `tests/browser/report15.json`（2026-12-07） |
| WebGPU 各 E2E | 保存済み 16 レポート合計 **99 / 99** | `tests/browser/report-*.json`（P2〜P5-J1、Apple M2 / Metal） |

これらは過去の記録であり、P0 で確認した現在の結果ではない。件数の変遷（426 / 496 / 523 / 529）は `FEATURE_MATRIX.md` 付録 B を参照。

## 4. 未検証の範囲

- 実 GPU での WebGL2（Chrome / Edge）、Firefox、Safari / WebKit、スマートフォン実機。
- 音声の実出力。
- 実ブラウザでの Worker E2E、WebGPU の他 GPU / 他 OS。
- Studio / BLOCKCRAFT 実ゲームとの統合。
- 100 万規模の性能、数時間の連続稼働。

これらは「実装済み」と混同しない。状態は `FEATURE_MATRIX.md`、問題は `KNOWN_ISSUES.md` に分類を明記している。

## 5. 補足

- P0 の変更は Markdown と src コメントのみ。テストの閾値は変更していない。
- 単体テストのフレーキー 2 件（ストリーミング）は今回の実行では失敗しなかったが、CPU 負荷依存の問題として `KNOWN_ISSUES.md` に残している。
- `dist/` は `npm run build` の再生成物に更新済み。
