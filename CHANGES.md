# CHANGES

## P8 大規模検証（2026-12-23・最新・最終段階）

日付: 2026-12-23
土台: `MASSIVE-ENGINE-3.0-P7-DISTRIBUTION-RETURN.zip`
（SHA-256 `14b2620ffe0eb7af0df4bbe89518bdf85d82d7cb72c4ef1a577f2454516edaaa`、P7 検証合格済み）

### 1. 方針
限界を実測で知る。速く見せることより、測れた範囲・測れなかった範囲を正確に残す。エンジン既定は変えていない。

### 2. 段階計測（100K / 250K / 500K / 1M）
- `tests/browser/run-scale.mjs` を追加（再実行可能）。結果は `tests/browser/report-scale.json`。
- Apple M2 / Metal で全 4 段階に到達: 100K 9.1 / 250K 49.4 / 500K 165.3 / **1M 791.7 ms/step**（中央値・保存値）、NaN なし。再計測では 1M 1,039.4 で、熱・負荷による変動を含む。
- 250K 以降は近傍バケット容量超過（1M で 35,117 セル、maxNeighbors 222）。**性能値のみ有効で物理精度は保証しない。**
- 100K の CPU 比較は 238.75 ms/step（2 step 平均。別実行 409、P2 は 110.1）。条件・セッションで大きく変動する。
- 詳細・メモリ・考察は `P8_SCALE_REPORT.md`。

### 3. 1 時間連続稼働（100K）
- `tests/browser/run-soak.mjs` を追加。`caffeinate` でスリープを防ぎ 3,700 秒を実行し、1 分ごとのサンプルを `tests/browser/soak-log.json` に保存。
- 結果: **3,730 秒（>3,600）**、クラッシュ・デバイス喪失なし、NaN なし、JS ヒープ 18.4 → 17.4 MB（リーク疑いなし）。ms/step 中央値 5.313。最初の 10 分 6.992 → 最後の 10 分 9.098 で既定の基準では**性能劣化あり**だが、終盤は 4〜5 ms 台へ戻っており、熱か負荷かは**未確定**。
- overflow は 99,744 セル（堆積による。物理精度の評価には使わない）。

### 4. メモリ
- 実測: JS ヒープ（Chromium `performance.memory`）は全段階で 18.4 MB。
- 計算値: GPU バッファ 40.13 → 108.79 MB（100K あたり約 7.6 MB 増）、CPU 粒子バッファ 4.39 → 43.87 MB。
- GPU の実確保量・プロセス RSS・external memory は **NOT VERIFIED**（取得手段なし）。

### 5. P7 からの持ち越し（4 件）
1. **JSDoc 型注釈の書き換え（P7 で CHANGES 未記載）**: `src/world/` の 8 ファイル（entities / lod / origin / physics / streaming-world / terrain-job / terrain / worker-pool）のコメントのみの変更を P7 の成果としてここに明記する。P6 返却との diff を再確認し、**実行コードの変更は 0 行**（差分はすべてコメント行）。
2. **`docs:api` の終了コードの食い違い**: P6 の「0」は `npm run docs:api | tail` のパイプで `$?` が `tail` の終了コードを見ていた計測ミス。P7 の「1」が正しい。残る JSDoc の型注釈警告により jsdoc は終了コード 1 を返すが HTML は生成される。P8 で同一環境で再実行し、結果を `TEST_REPORT.md` に記録した（環境差ではなく、警告の残数によるもの）。
3. **リンク切れの再計測**: P8 で再計測し **116 リンク / 切れ 0**（140 Markdown ファイル）。
4. **FEATURE_MATRIX 11 節（ライセンス）に `P7_DISTRIBUTION_REPORT.md` への参照を追加**。

### 6. 検証
- `npm test`: **558/558 成功**／ `npm run build`: 成功／ `npm run types:check`: 成功（終了コード 0）。
- `npm run docs:api`: 終了コード 1（HTML は生成。32 件の型注釈警告。上記持ち越し 2）。
- 新規の単体テストは無し（計測スクリプトと文書のみ。既存 558 件の回帰なしを確認）。

### 7. 未対応・制限
- 1M は到達したが overflow により物理精度は未保証。GPU メモリ実測なし。
- 他 GPU・OS・ブラウザは未検証。
- ライセンスは未決定のまま（`UNLICENSED`、`LICENSE` 未作成）、公開なし。

---

## P7 配布基盤（前段階・履歴）

日付: 2026-12-23
土台: `MASSIVE-ENGINE-3.0-P6-DX-RETURN.zip`
（SHA-256 `15fbb704aaa8f13170d0a62a653fe9e6032e3650fe9c887df2c182845c90f9f1`、P6 検証合格済み）

### 1. ライセンス（決定しない・材料のみ）
- `package.json` は `UNLICENSED` のまま。**`LICENSE` は作成していない**（所有者の承認待ち）。
- `P7_DISTRIBUTION_REPORT.md` に候補（MIT / Apache-2.0 / ISC / CC0 / GPL-3.0 / 現状）の比較表と決定待ち事項を記載。
- `docs/LICENSE-MIT.draft.txt` に MIT の下書き（`<YEAR> <COPYRIGHT HOLDER>` 未記入）。承認後に `LICENSE` へリネームする前提。

### 2. 実体の有無
- Studio / BLOCKCRAFT / P5-E は**この ZIP 内に無い**。Studio は外部（GitHub `Banana098905/3D` の `studio/`）に実在することを確認（HTTP 200）。ZIP 内実体と外部実在を区別して `P7_DISTRIBUTION_REPORT.md` に記載。統合済みとは扱わない。

### 3. 配布物
- `package.json` の `files` に **`index.d.ts` を追加**（`npm pack --dry-run` で未同梱を実測したため）。パッケージは 130 → **131 ファイル**。
- **`exports` を追加**: `.`（types / import / default）、`./src/*`、`./dist/*`、`./massive-engine.js`、`./massive-engine.mjs`、`./package.json`。深い import を壊さないためワイルドカードを残した。
- Tarball を一時プロジェクトへ install し、`import('massive-engine')` とサブパス import、`index.d.ts` の同梱を確認。
- `types:emit` の出力先を `dist/types` → `types-generated/`、`docs:api` の出力先を `dist/docs` → `docs/api-generated/` に変更（生成物が npm パッケージや dist に混入しないため）。

### 4. P6 からの持ち越し（3 件）
1. types:emit の生成数を確定: **`.d.ts` 120 個**（トップ階層 62 + サブディレクトリ 58）。`ls` の 70 はトップ階層エントリ数（62 ファイル + 8 ディレクトリ）。全ドキュメントの表記を統一。
2. `KNOWN_ISSUES.md` B 節の「TypeScript 型定義は未提供」を「`index.d.ts` を提供（主要 API のみ）」に修正。
3. `files` へ `index.d.ts` を追加（上記）。

### 5. 検証
- `npm test`: 558/558 成功。`npm run build`: 成功。
- `npm run types:check`: 成功。`npm run types:emit`: 120 ファイル生成。
- `npm run docs:api`: HTML は生成されるが、TS 風型注釈の解析警告により jsdoc の終了コードは 1（正直に記録）。

### 6. 未検証・制限
- ライセンスは未決定（所有者が決める）。
- Studio / BLOCKCRAFT / P5-E の統合は未実施。
- GitHub Actions の実 CI は未実行。
- JSDoc の警告は残っている。

---

## P6 開発者体験（前段階・履歴）

日付: 2026-12-23
土台: `MASSIVE-ENGINE-3.0-P5-PHYSICS-RETURN.zip`
（SHA-256 `d2cc2213a127ce99edd6d18f6b1fac5cb03d2d2bc16e10258e055846c56f903e`、P5 検証合格済み）

### 1. 型定義・API ドキュメント
| 成果物 | 内容 |
|---|---|
| `index.d.ts`（手書き） | 主要 API の型定義。`package.json` の `types` に指定。**手書きで、生成物に上書きされない**。 |
| `tsconfig.types.json` + `tests/types/sample.ts` | `npm run types:check`（tsc）でサンプルコードを型チェック。終了コード 0。 |
| `npm run types:emit` | JSDoc から `types-generated/` へ `.d.ts` を生成（120 ファイル（トップ階層 62 + サブディレクトリ 58。`ls` の表示は 70 エントリ = 62 ファイル + 8 ディレクトリ））。**上書き範囲は `types-generated` のみ**。 |
| `jsdoc.json` + `npm run docs:api` | JSDoc HTML を `docs/api-generated/` へ生成。 |
| `npm run api:inventory` | `docs/API_EXPORTS.md` を実 export から生成。 |

- `types-generated` と `docs/api-generated` は生成物のため返却 ZIP には含めない（コマンドで再生成）。
- 開発依存を 2 つ追加: `typescript`（型チェックの証拠に必要。代替は「型チェックなし＝未検証」）と `jsdoc`（API ドキュメント生成。代替は `npx jsdoc` の都度実行）。どちらも配布物には含まれない。

### 2. position.set() の罠対策
- `Node.position` に own property の `set` を定義（`src/node.js`）。
  - 数値 3 引数 `set(x,y,z)`: 値を代入して `markDirty()`（意図どおり動く）。
  - それ以外 `set(arrayLike[, offset])`: `Float64Array.prototype.set` へ委譲（**従来動作を維持**）。
- 罠の再現: 素の `Float64Array.set(1,2,3)` は例外も警告も無く値を無視する（テストで明示）。
- `scale` は変更していない（挙動は `KNOWN_ISSUES.md` A-7）。
- 移行手順: 破壊的変更なし。`position.set(x,y,z)` を既に別目的で使っていたコードは無い（従来は無言で無視されていた）。

### 3. 公開 API の棚卸し
- `src/index.js` の実 export は **373**（クラス 209・関数 82・定数等 82）。
- `docs/API.md`（1.0 の歴史的ドキュメント）に名前があるのは **77**。残り **296** は非公開化せず `docs/API_EXPORTS.md` で文書化する（既存利用者を壊さないため）。
- `docs/API.md` は歴史的記録としてそのまま。

### 4. API 差分（P6）
| 種別 | 内容 |
|---|---|
| **追加** | `index.d.ts`（型定義）、`Vec3Array` 型。実行時 API の追加は無し。 |
| **変更** | `Node.position.set(x,y,z)` が意図どおり動く（後方互換のオーバーロード）。`GPUComputeContacts.solve()` の `angularInertia` 既定を 1 → **0**（通常経路の等方と統一）。 |
| **削除** | `GPUComputeContacts.solve()` の `threshold` オプション（`params.w` を角慣性フラグに転用したため無効だった。`gpu-physics.js` の呼び出しも更新）。 |
| **改名** | なし。 |
| **非推奨** | なし。 |

- `docs/API.md` との差分の全量は `docs/API_EXPORTS.md` の集計を参照（追加 296、削除・改名は無し）。

### 5. P5 からの持ち越し（4 件）
1. `GPUComputeContacts.solve()` の既定を等方（0）に統一し、無効な `threshold` を削除（上記 API 差分）。
2. GPU 角 Impulse E2E の snap を静的床（index 0）から**動的 3 箱（index 1..3）**へ修正。`gpuSteps=0` は早期 return ではなく**失敗**にした。
3. `--only` を持つ残りのブラウザランナー 12 本を、部分実行時に `*-partial.json`（`--out` 指定可）へ書くよう修正。`report-rendering.json` はフル実行で 4/4 に復元済み。`report-fluid-gpu.json` は 8/8。100K レポートはベンチが実行された場合のみ書き出す。
4. 積み上げの最大変位は**水平方向 `hypot(x,z)`** の定義であることを明記し、**鉛直ずれ**も計測・表示するようにした（実測: 水平 0.0183 m、鉛直 0.0195 m、Warm ON）。

### 6. テスト
- 単体テスト: **558/558 成功**（+4: position 罠）。
- `npm run types:check`: 成功（tsc 7.1.2）。
- GPU Contact Solver E2E: **5/5**（Apple M2 / Metal）。
- `npm run build`: 成功。

### 7. 未検証・制限
- `index.d.ts` は主要 API のみ。全 API の型検証ではない（`KNOWN_ISSUES.md` A-7）。
- JSDoc の TS 風型注釈で警告が出る。
- GitHub Actions の実 CI は未実行。

---

## P5 物理の実用化（前段階・履歴）

日付: 2026-12-23
土台: `MASSIVE-ENGINE-3.0-P4-ASSETS-RETURN.zip`
（SHA-256 `8ae8b1b84754e423b7cf7e0c23c20422373820f70e064a874b2a6eb59c34f328`、P4 検証合格済み）

### 1. 方針
Capsule / OBB / 複数接触点 / Warm Starting / Sleeping / GPU 角 Impulse。既存 API と既定挙動は維持。
**重要な発見**: 形状・多点接触・Warm Starting・Sleeping は既存の `RigidBodyWorld`（`src/rigid/*`）に実装済みだった。P5 ではそれらを数値付きで検証するテストを追加し、GPU 側の角 Impulse を改善した。

### 2. 形状・接触・安定性（検証とテスト追加）
- 追加テスト（`tests/unit/rigid.test.js`、5 件）:
  - Capsule × 箱（上に乗る / 横から押す）で貫通しない。
  - OBB × OBB（両方回転）で深い貫通が残らない。
  - 箱を平面に寝かせると接触点 >= 3（`forEachContact` で点数を公開）。
  - 眠っている物体が落下球の衝突・`applyForce`・`applyTorque` で起床する。
  - 10 段積みの数値: 300 ステップで **Warm ON 最大変位 0.0183 m / 最大速度 0.0222 m/s**、**OFF は 5.3585 m（崩壊）**。
- 形状は `RigidBodyWorld` に属する（`PhysicsWorld` は球と AABB のみの旧来実装）。API 変更なし。

### 3. GPU 角 Impulse の改善
- `GPUPhysicsWorld.addBody`: 箱の**異方性逆慣性**（対角）を計算して保存（従来は全軸同じスカラー）。球は従来どおり等方。
- `src/gpu-physics-shaders.js`: 角速度の積分を **I_world⁻¹ = R·diag(invI)·Rᵀ** に修正（従来はワールドのトルクに局所慣性を成分ごとに掛けていた）。
- `src/gpu-contact-shaders.js`: `invInertiaWorld()` を追加し、接触 Impulse と有効質量の計算に使用。`angularInertia:'world'` は opt-in（既定 `'isotropic'`）。テンソル版は Jacobi の過剰補正を避けるため角 Impulse を 0.5 緩和。
- `inverseInertiaWorld()`（CPU 参照）を公開し、R·diag·Rᵀ との一致を単体テストで検証。
- **実 GPU（Apple M2 / Metal）での前後比較**: 残留スピンは等方 8.70 に対しテンソル 1,830.70（3 箱・60 ステップ）。数理的には正しいが現行 Jacobi ソルバでは不安定なため、既定は等方のまま。この結果は `KNOWN_ISSUES.md` A-6 に記録した（改善とは言えない、という正直な結果）。

### 4. 見つけた既存問題（記録のみ・修正は範囲外）
- GPU の箱 vs 地面平面: `integrate` のクランプは球半径 `position.w` を使い、平面コンタクトは `halfExtents.y` を使うため、箱は平面に届かず接触しないことがある（E2E で pairs=0 / contacts=0）。回避策は静的箱の床。`KNOWN_ISSUES.md` A-6。

### 5. テスト・レポート
- 単体テスト: **554/554 成功**（+6）。
- GPU Contact Solver E2E: **5/5**（角 Impulse 比較を追加）。GPU Physics: **5/5**、GPU Rigid Body: **9/9**（回帰なし）。
- `tests/browser/run-gpu-contact-solver.mjs` の比較結果は `report-gpu-contact-solver.json`。

### 6. P4 からの持ち越し
- `run-rendering.mjs` / `run-fluid-gpu.mjs` も `--only` 時は `*-partial.json` へ書くようにし（`--out` で明示指定も可）、`report-rendering.json` はフル実行（4/4）で復元した。他のブラウザレポートも同様の上書きを確認し、`--only` を持つランナーを修正。

### 7. 未対応・制限
- GPU の箱 vs 地面平面（上記）、GPU テンソルモードの安定性。
- CCD など既存の物理制限は `KNOWN_ISSUES.md` B 節のまま。
- 実 GPU は Apple M2 / Metal のみ。他 GPU・OS・ブラウザは未検証。

---

## P4 アセット対応（前段階・履歴）

日付: 2026-12-23
土台: `MASSIVE-ENGINE-3.0-P3-RENDERING-RETURN.zip`
（SHA-256 `a5cce3126053fd55a600c30d2f037e3ea21983a17beba9320224084ecfe9981c`、P3 検証合格済み）

### 1. 方針
glTF のテクスチャとアニメーション再生。未対応項目はエラーか明示的スキップにし、黙って壊れた表示にしない。
既定の Blinn-Phong と既存 API は維持。

### 2. 実装
| 項目 | 主なファイル | 内容 |
|---|---|---|
| 画像・sampler・テクスチャ参照 | `src/formats/gltf.js` | `doc.images`（bufferView / data URI / 外部 URI のバイト列・MIME）、`doc.textures`（source・sampler・Texture オプション）、`doc.samplers`。外部 URI は呼び出し側が取得する。 |
| マテリアル接続 | `src/formats/gltf.js` | `gltfMaterialToOptions(m, { pbr, textureResolver })`。baseColor → `map`、normal → `normalMap` + `normalScale`、metallic/roughness 係数、alphaMode MASK → `alphaTest`、`textureRefs` に未接続スロットを保持。`pbr: true` で P3 の PBR へ接続。 |
| ノードアニメーション再生 | `src/formats/gltf.js` | `GLTFAnimationPlayer`。既存 `Animator` / `AnimationClip` / `Track` を再利用し、`resolveNode(nodeIndex, nodeName)` が返した Node / Bone を TRS で駆動。STEP 補間は easing 'step'。 |
| ノード階層 | `src/formats/gltf.js` | `doc.nodes` に `parent`（従来は常に null）と `localMatrix` を追加し、`decomposeNodeMatrix` を公開。 |
| 未対応の明示 | `src/formats/gltf.js` | `extensionsRequired` → `E_GLTF_UNSUPPORTED`、任意拡張は `doc.warnings`、モーフターゲットは警告してスキップ、sparse / Draco はエラー。 |
| 公開 API | `src/formats/index.js`, `src/index.js` | `GLTFAnimationPlayer` / `samplerOptions` / `decomposeNodeMatrix` を追加。 |

### 3. サンプルモデル
- `examples/assets/gltf/` に Khronos glTF-Sample-Models の `BoxTextured.glb`（CC-BY 4.0 / Cesium）、`BoxAnimated.glb`（CC-BY 4.0 / Cesium）、`Fox.glb`（CC0 + CC-BY 4.0）を同梱。出所・取得手順・帰属は同ディレクトリの `README.md`。
- 再配布可能なライセンスのため同梱した。CC-BY の帰属は README に記載。

### 4. テスト・デモ
- `tests/unit/gltf-assets.test.js`（5 件）: 埋め込み画像・sampler マッピング、マテリアル接続、data URI、アニメーション clip と再生、未対応の明示、公開サンプルの解析。
- `tests/browser/run-assets.mjs`（新規・3 件）: BoxTextured のテクスチャ描画、BoxAnimated の 2 時点差分（アニメーション）。`tests/browser/report-assets.json`。
- `examples/gltf-demo.html`（新規）: テクスチャ + アニメーションのデモ。
- `package.json` に `test:assets` / `test:rendering` を追加。
- 単体テスト: **548/548 成功**。

### 5. P3 からの持ち越し
- `screenshots/02-normal-map.png` を再撮影。3 平面を横並び（x = -3.2 / 0 / 3.2、3×3、カメラ真上 8）にし、画面を 3 分割して各領域に描画があることをテストで検証（各 51,200 px）。

### 6. 未対応・制限（正確な範囲）
- 画像のデコードはブラウザ依存（パーサはバイト列のみ）。外部 URI は呼び出し側で取得。
- metallicRoughness / emissive / occlusion テクスチャは `Material` にスロットが無いため未接続（参照のみ）。
- baseColor は sRGB だがリニアとしてサンプルする（色空間は未対応）。
- モーフ、sparse、KHR 拡張、Draco / KTX2 / meshopt は未対応（明示エラーまたは警告）。
- 実 GPU・他ブラウザは未検証。

---

## P3 描画品質向上（前段階・履歴）

日付: 2026-12-23
土台: `MASSIVE-ENGINE-3.0-P2-GPU-RETURN.zip`
（SHA-256 `80050907a21634b219b88a3438859210c19fb8613e2bc9cab35b820595cd84e7`、P2 検証合格済み）

### 1. 方針
SPEC の順序（PBR → computeTangents → Normal Mapping → HDR → Tone Mapping → Bloom → IBL）で実装。
既存の Blinn-Phong は**既定の互換モード**として維持し、既存 Material API は壊していない（追加は任意プロパティ）。

### 2. 実装
| 項目 | 主なファイル | 内容 |
|---|---|---|
| PBR | `src/material.js`, `src/shaders.js`, `src/renderer.js` | `pbr` / `metallic` / `roughness`。Cook-Torrance（GGX D、Smith-GGX 相関 V、Schlick F）+ Lambert。クリックで従来の Blinn-Phong と共存。 |
| computeTangents | `src/geometry.js` | UV・法線から vec4 接線。退化 UV 面積はスキップ、平行時は直交ベクトルで補完。weld / toNonIndexed / applyMatrix / byteSize も対応。 |
| Normal Mapping | `src/material.js`, `src/shaders.js`, `src/renderer.js` | `normalMap` / `normalScale`。TANGENT 属性があれば TBN、無ければ画面微分の cotangent frame。 |
| HDR | `src/renderer.js`, `src/engine.js` | `hdr: true` で RGBA16F の描画先。拡張が無ければ LDR + 理由（`stats.hdr='unsupported'`）。 |
| Tone Mapping | `src/postprocessing.js`, `src/renderer.js` | ACES / Reinhard / Filmic + 露出。`toneMapRGB()` の CPU 参照を単体テスト。 |
| Bloom | `src/postprocessing.js`, `src/renderer.js` | 明部抽出 → 半分の解像度で分離ガウス → 合成。しきい値・強さ・反復を検証。 |
| IBL | `src/ibl.js`（新規）, `src/renderer.js`, `src/engine.js` | HDR equirect から RGBE テクスチャ + SH irradiance。スペキュラは mip 近似 + 解析 env BRDF。`engine.setEnvironment(env)`。 |

`src/index.js` に新 API（`EnvironmentMap` / `shBasis` / `shIrradiance` / `shConvolveIrradiance` / `encodeRGBE` / `decodeRGBE` / `toneMapRGB` / `TONEMAP_MODES`）を追加。

### 3. テスト・デモ
- `tests/unit/pbr.test.js`（8 件）: Material のクランプ、接線（退化ケース含む）、トーンマップ、Bloom/Tone の設定検証。
- `tests/unit/ibl.test.js`（5 件）: RGBE 往復、SH 基底、一定環境で irradiance = π、方向性、入力検証。
- `tests/browser/run-rendering.mjs`（新規・4 件）: 実描画の差分確認 + スクリーンショット。
- `examples/pbr-demo.html`（新規）: Blinn-Phong 対 PBR、法線マップ ON/OFF、Bloom/IBL トグル。
- スクリーンショット: `screenshots/01-pbr-vs-blinn-phong.png`、`02-normal-map.png`、`03-hdr-tonemap-bloom.png`、`04-ibl.png`、`05-pbr-demo-example.png`（撮影環境は `TEST_REPORT.md`）。
- 単体テスト: **543/543 成功**。

### 4. P2 からの持ち越し
- `KNOWN_ISSUES.md` A-3 の 100K 数値を最終計測（`maxNeighbors=262` / `overflowCells=74,767` / `7.58 ms/step`）に統一。
- `FEATURE_MATRIX.md` の「Fluid × Rigid 双方向連成」の重複行を 1 行に整理。

### 5. 未実装・制限（正確な範囲）
- **WebGPU バックエンドは P3 の描画機能に未対応**（WebGL2 レンダラのみ）。
- HDR は `EXT_color_buffer_half_float` / `EXT_color_buffer_float` 必須。実 GPU では未検証（SwiftShader のみ）。
- IBL は mip 近似で、GGX 事前フィルタや BRDF LUT は無い。Bloom は半分の解像度の近似。
- 実 GPU・他ブラウザ・モバイルでの描画は未検証。

---

## P2 P5 GPU Physics 統合（前段階・履歴）

日付: 2026-12-23
土台: `MASSIVE-ENGINE-3.0-P1-CI-RETURN.zip`
（SHA-256 `6e2bd844f6d3404041066082f356b7b1e02ebaa6d4076b14e1bb82be35564371`、P1 検証合格済み）

### 1. 方針
GPU Fluid / Soft Body の統合と検証。新規の別機能は増やさず、見つかった不具合の修正・接続・計測・文書化を行った。

### 2. 修正した不具合（GPU SPH の NaN）
- **原因**: `GPUSPHFluid._writeParams()` が `FluidMaterial.restitution` / `friction` を読んでいたが、`FluidMaterial` はこれらのフィールドを持たない → `Float32Array` に `undefined` が入り **NaN**。境界で速度の符号が反転する粒子だけが NaN になった（E2E で step 26、粒子 0 の `v.y` が最初）。
- **修正**: `FluidBoundary` が持つ `restitution` / `friction` を使う（有効な box / plane の代表値。GPU は 1 対のスカラーしか持てないため、複数境界で異なる値は表現できないことを明記）。
- **検証**: 修正前は 1024 粒子が 40 step 以内に NaN。修正後は 600 step（10 秒）で非有限値なし。
- ついでに `step()` の box clamp はそのまま（原因ではなかったため変更しない）。

### 3. GPU バッファ同期（粒子数の変更）
- `GPUSPHFluid.upload()` / `markDirty()` / `ensureUploaded()` を追加。
- `FluidWorld.addParticle` / `removeParticle` / `clearParticles` が GPU ソルバへ dirty を通知し、`stepAsync` の先頭で再アップロードする。従来は `enableGPU()` 後に粒子を追加・削除しても GPU バッファが古いままだった。
- 容量変更（より大きい `maxParticles` の World を作り直す）は新しいソルバ／バッファで動作することを E2E で確認。

### 4. 各 Pass 単独実行
- `GPUSPHFluid.step(h, passes)` に `passes` を追加（省略時は従来どおり全 Pass）。E2E が `buildCells` → `densityPressure` → `forces` → `integrate` を個別に検証し、セル挿入数 = 粒子数、密度 > 0、重力による速度変化、非有限値なしを確認。

### 5. 接続（棚卸しの結果）
- `PhysicsSimulation.stepAsync()` が Fluid は `FluidWorld.stepAsync()`、Soft Body は `syncGeometryGPU()`（GPU readback 付き）を呼ぶように接続。`physics-integration.test.js` にテストを追加。
- `PhysicsBackendManager.capabilitiesFor('fluid'|'softBody')` の理由文字列を実態に合わせた（「GPU solver not implemented」は誤り）。
- **未接続のまま明記**: Fluid × Rigid / Soft × Rigid の双方向連成（Collider 境界への一方通行のみ）。
- **ゼロコピー描画は未実装**: Fluid は GPU→CPU readback（100K で 7.63 MB / 約 5 ms）→ InstancedMesh 行列→ GPU。Soft Body は readback + 頂点 upload。理由: Renderer のバッファ所有権と頂点フェッチの変更が必要（別機能）。

### 6. テスト・成果物
- `tests/browser/run-fluid-gpu.mjs` に 5 つの E2E（各 Pass・resize・長時間・100K・CPU/GPU 比較）を追加し、`--only` を追加。結果は `report-fluid-gpu.json` **8/8**、`report-fluid-100k.json` に 100K の数値。
- `tests/browser/run.mjs` に `--out` を追加し、`--only`（部分実行）は既定で `report-partial.json` へ書くようにした。
- **report.json の復元**: P1 の部分実行で上書きされた `report.json`（0/1）を `report-partial-2026-12-23.json` に別名保存し、2026-12-10 のフルスイート記録（57/58）を P0 土台から復元して文書と一致させた。フルスイートは P2 では再実行していない。
- `physics-integration.test.js`: 理由文字列の期待値を更新し、`stepAsync` 接続テストを追加（単体 530 件）。

### 7. ドキュメント
- `FEATURE_MATRIX.md`: Fluid / Soft の GPU 行、100K、描画連携、双方向連成、`stepAsync` 接続を反映。テスト件数を 530 に更新。
- `KNOWN_ISSUES.md`: P2 の制限（100K の近傍 overflow、境界値 1 対、readback、未接続の連成）と検証結果を追記。
- `TEST_REPORT.md`: P2 の実行結果を追記。

---

## P1 CI・テスト安定化（前段階・履歴）

日付: 2026-12-23
土台: `MASSIVE-ENGINE-3.0-P0-DOCS-RETURN.zip`
（SHA-256 `08d03c7604e982e1cda60a4c38dfdbf51a6a5d8dfb302f7506cf8b8873ddf008`、P0 検証合格済み）

### 1. 方針
P1 は CI 導入とテスト安定化。**製品コードの挙動は変えていない**（テストとドキュメントのみ）。
閾値の無根拠な緩和はしていない。

### 2. CI
| ファイル | 内容 |
|---|---|
| `.github/workflows/ci.yml` | push / PR で `npm ci` → `npm test` → `npm run build`。Node は検証済み環境に合わせて 24。`permissions: contents: read`、タイムアウト 30 分。 |
| `.github/workflows/browser-e2e.yml` | 手動実行（`workflow_dispatch`）専用。Chromium + SwiftShader の WebGL2 E2E（`run.mjs` / `run15.mjs`）を ubuntu-latest で実行し、レポートを artifact に保存。 |

ブラウザ E2E を push/PR の必須にしない理由（偽装しない）:
- WebGPU の E2E は実 GPU の WebGPU アダプタが必要で、GitHub hosted runner には GPU が無い（過去の記録は Apple M2 / Metal）。
- WebGL2 E2E は CPU（SwiftShader）で動くが長時間かかり、`GL INVALID_OPERATION (1282)` の間欠問題（`KNOWN_ISSUES.md`）があるため、赤で PR を止めない。
- **GitHub Actions 自体は未実行**。ワークフローは YAML 構文検証のみで、CI 上のグリーンは未検証。ローカル相当（`npm ci` → `npm test` ×3 → `npm run build`）は成功。

### 3. フレーキーなストリーミングテスト 2 件の修正
| テスト | 原因（調査結果） | 修正 | 閾値 |
|---|---|---|---|
| `長時間移動: 100km …`（`tests/unit/streaming.test.js`） | `budgetMs: 3` のため 1 フレームの処理量が CPU 速度に依存し、「読込数 > 1000」が遅い環境で失敗し得た。実測: 3ms 予算で loaded 3,747〜4,564（負荷で変動）、`Infinity` で 9,780〜9,877（安定）。 | 1 フレームの作業を完結させる `budgetMs: Infinity` に変更。読込/解放数は経路と半径だけで決まる。 | **変更なし**（> 1000 / > 900 のまま） |
| `[5] 高速移動（150 m/s）…`（`tests/unit/v15-streaming.test.js`） | 未達が最初の 60 フレーム（ウォームアップ）に集中。実測: warmup は ready 0.90〜0.92 / near 0.88〜0.89、60 フレーム以降は 1.00 / 1.00。全体平均が 0.95 をわずかに下回ることがあった。 | 評価区間を定常状態（61 フレーム目以降）に限定。全体値もログに残す。 | **変更なし**（0.95 / 0.9 / 0.5） |

代償: 100km テストの実行時間が約 6 s → 約 12 s。3 連続 `npm test` は 529/529 で成功。

### 4. GL INVALID_OPERATION (1282) の再現調査
- 再現: この環境（macOS 26.7.2 / Apple M2 / Playwright 1.65.2 Chromium + SwiftShader）で `run.mjs --only "Game: 実ブラウザ"` を単独実行し、16 回中 6 回失敗（約 38%）。
- 分かったこと: `beginQuery`/`endQuery` の回数は全実行で一致（クエリのリークなし）。影を無効にしても 6 回中 2 回失敗（影だけが原因ではない）。GPU タイマーを無効にすると 6 回中 0 回失敗（サンプルが少なく因果は未確定）。KHR_debug は利用不可。エラーは capture 直後にも pause/stop/start 後にも出る。
- Heisenbug: 途中で `gl.getError()` を呼ぶと症状が消えるため、個々の GL 呼び出しの特定はできていない。
- 未解決のまま `KNOWN_ISSUES.md` に記録。

### 5. P0 からの持ち越し
- `tests/unit/fluid.test.js` / `tests/unit/soft-body.test.js` の冒頭コメントを実態に合わせた（コメントのみ）。
- `docs/BLOCKCRAFT統合ガイド.md` を NFD → **NFC にリネーム**（macOS では APFS が正規化非依存のため一時名を経由する 2 段階リネームで実施）。README の NFC リンクが Linux でも解決する。理由: 全ファイル名を NFC に揃える方がリンク側の修正より再発しにくいため。

### 6. その他
- `KNOWN_ISSUES.md` を P1 時点へ更新（GL 1282 の再現結果、CI 未検証、フレーキー修正の記録）。
- `TEST_REPORT.md` に P1 の実行結果を追記。
- 製品コード（`src/`）の変更なし。テスト変更は上記 2 ファイルのロジックと 2 ファイルのコメントのみ。

---

# CHANGES — P0 ドキュメント整備（前段階・履歴）

日付: 2026-12-23
土台: `MASSIVE-ENGINE-3.0-P5-J1-GPU-SPH-NEIGHBOR-SEARCH-FIX.zip`
（SHA-256 `bf5193f0482a478d7162031339e7f3e0907c1b3bcd9b0275b2eca51e3ece446d`、469 エントリ）

## 1. 方針

P0 はドキュメント整備のみ。**コード挙動は変えていない**（`src` はコメントのみ修正）。
既存機能の削除・閾値の緩和・API 変更は無い。

## 2. 主要ドキュメント

| ファイル | 変更 |
|---|---|
| `FEATURE_MATRIX.md` | 全面改訂。全行に 6 分類（IMPLEMENTED / PARTIAL / NOT IMPLEMENTED / NOT VERIFIED / EXPERIMENTAL / DEPRECATED）・根拠（src / test / report）・検証環境（Node / Chromium+SwiftShader / Apple M2 Metal / 未検証）を付与。基本行と P 段階追記の矛盾を解消。付録 A に P 段階の到達点、付録 B にテスト件数の変遷（426 / 496 / 523 / **529**）を記載。 |
| `KNOWN_ISSUES.md` | P5-J1 時点へ現行化。未解決としてフレーキー 2 件、`GL INVALID_OPERATION (1282)`、実機・実 GPU 未検証、Studio / BLOCKCRAFT 未統合、ライセンス未設定、P5-E 未受領、ファサード `effectiveMode` の不一致を保持。古い「GPU スキニング未実装」「Fluid GPU 未実装」等をソース実体に合わせて修正。 |
| `docs/LIMITATIONS.md` | `KNOWN_ISSUES.md` との重複を避け、対応ブラウザと主要制限の要約 + 参照に縮小（削除はしていない）。 |
| `README.md` ほか 127 本 | 冒頭に定型注記「歴史的記録。現在の状態は FEATURE_MATRIX.md を参照」を追加。内容の削除はしない。合計 128 本。 |
| `TEST_REPORT.md` | 旧内容を `TEST_REPORT_P5_J1_HISTORICAL.md` として保存（注記付き）し、P0 の実行結果を新規作成。 |

## 3. src コメントの修正（挙動変更なし）

| ファイル | 内容 |
|---|---|
| `src/fluid.js` | 「GPU Compute ソルバは未実装」を実態（`enableGPU()` / `fluid-gpu.js` / overflow 時 CPU）に合わせた。`FLUID_MODES` と Manager getter が `'cpu'` 固定であることも明記（**コードは変更せず**）。 |
| `src/soft-body.js` | 「GPU Compute 版は未実装」を実態（`enableGPU()` / `soft-body-gpu.js` / Normal・Mesh 同期は CPU）に合わせた。`SOFT_BODY_MODES` と Manager getter の不一致も明記（**コードは変更せず**）。 |
| `src/render/backend-manager.js` | 「WebGPU は未実装」の例示コメントを、実装済みかつ利用可能時のみ選択、に修正。Native GPU は未実装のまま。 |
| `src/particles.js` | CPU ParticleSystem の説明に「GPU 版は別 API（`gpu-particles.js`、WebGPU のみ）」を追記。 |

確認: 基準ZIPと展開後の 4 ファイルを `diff -u` した結果、変更行はすべてブロックコメントまたは行末コメント。実行コードの変更は 0 行。

## 4. 追加ファイル

| ファイル | 内容 |
|---|---|
| `P0_DOC_AUDIT.md` | src 121 ファイルの棚卸し（機能 × src × 直接の単体テスト）、矛盾の判定表、リンク切れ結果、未確定点。 |
| `P0_UNIMPLEMENTED_GREP.md` | Markdown / src の「未実装」全件の突き合わせ表（判定付き）。 |
| `TEST_REPORT_P5_J1_HISTORICAL.md` | 旧 `TEST_REPORT.md` の保存版（歴史的記録）。 |

## 5. テスト結果の要約

- `npm test`: **529 / 529 成功**（Node.js v24.21.0、`--test-concurrency=1`、約 42 秒）。
- `npm run build`: 成功（esbuild）。
- ブラウザ E2E: P0 では未再実行（ドキュメントのみの変更）。保存済みレコードは WebGL2 `run.mjs` 57/58、`run15.mjs` 13/13、WebGPU Metal 16 レポート合計 99/99。
- 詳細と未検証範囲: `TEST_REPORT.md`。

## 6. 既存機能の後退

なし（コード挙動の変更が無いため）。ドキュメント上の後退は、古い記述を「歴史的記録」として明示したことのみ。
