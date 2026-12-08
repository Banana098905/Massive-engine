# MASSIVE ENGINE 3.0 — 機能マトリクス

最終更新: 引き継ぎ時点
凡例: ✅ 実装済み＋自動テストあり ／ 🟡 部分実装（制限は備考） ／ ⚠️ 実装済みだが実環境では未検証 ／ ❌ 未実装

> 「✅」は単体テスト（Node）または実ブラウザテストで確認したものだけに付けています。実 GPU・実機でしか確認できないものは ⚠️ です。

## Core Foundation
| 機能 | 状態 | 備考 |
|---|---|---|
| ModuleManager（依存解決・循環検出・ライフサイクル・エラー集約） | ✅ | `tests/unit/core.test.js` |
| プラグイン機構（`use`・idempotent） | ✅ | 関数 / `install()` オブジェクト |
| Config（既定値・通知・スキーマ検証・freeze） | ✅ | `E_CONFIG_INVALID` / `E_CONFIG_FROZEN` |
| Logger（レベル・スコープ・履歴・sink） | ✅ | |
| API バージョン管理 | ✅ | `API_VERSION='3.0'`、`isApiCompatible` |
| ホットリロード・サンドボックス・バージョン競合解決 | ❌ | |

## Renderer Architecture（P1）
| 機能 | 状態 | 備考 |
|---|---|---|
| 共通描画インターフェース（`RendererBackend` / `assertRendererBackend`） | ✅ | 必須メソッド・プロパティを単体テストで検証 |
| WebGL2 バックエンド（`WebGL2Backend extends WebGL2Renderer`） | ✅ | 既存描画を継承。実ブラウザで描画確認 |
| BackendManager（auto / 明示 / 二重初期化防止 / 状態管理） | ✅ | auto は実装済み・利用可能なものだけ |
| 能力検出（limits / extensions / core・enhanced・optional） | ✅ | WebGL2 の実測値。実ブラウザで maxTextureSize 8192 を確認 |
| リソース抽象（Buffer / Texture / Shader / Program / RenderTarget / Registry） | ✅ | 実 WebGL2 で生成・解放を確認 |
| Engine 統合（`backendManager` / `backendName` / `capabilities`） | ✅ | 既存 `engine.renderer` API は維持 |
| WebGPU バックエンド | ❌ | 未実装。`navigator.gpu` の有無は報告するが偽装しない |
| Native GPU バックエンド | ❌ | 未実装 |
| 実行中バックエンド切り替え | ❌ | 初期化時に 1 つ選択 |
| 実 GPU / Firefox / Safari / モバイルでのバックエンド検証 | ⚠️ | 未検証（Chromium + SwiftShader のみ） |

## Math / Scene Graph
| 機能 | 状態 | 備考 |
|---|---|---|
| vec3 / quat / mat4 / Frustum | ✅ | 既存テスト |
| quat の共役・逆・オイラー分解 | ✅ | `ik.test.js` |
| 親子変換・static 最適化 | ✅ | |
| Scene / Group / Mesh / InstancedMesh | ✅ | |
| 複数カメラ（`setCamera` で切替） | ✅ | ブラウザテストで確認 |
| Bone / Skeleton / CPU スキニング（4 ウェイト） | ✅ | |
| GPU スキニング・ルートモーション | ❌ | |
| 投影デカール / 3D テキスト / ビルボード | 🟡 | 静的パッチ・canvas 平面 |

## Rendering
| 機能 | 状態 | 備考 |
|---|---|---|
| WebGL2 フォワード描画 | ✅ | 実ブラウザ（SwiftShader）で確認 |
| フラスタムカリング | ✅ | 総当たり参照と一致 |
| インスタンシング（チャンク・差分転送） | ✅ | 10 万インスタンスを実ブラウザで確認 |
| LOD（インスタンス・地形・LODGroup クロスフェード） | ✅ | 地形はジオモーフ |
| 影（1 方向光・PCF） | ✅ | 影 ON/OFF の画像差を確認 |
| カスケードシャドウ（1〜4） | 🟡 | 境界ブレンドなし・簡易 PCF |
| 透明ソート | ✅ | インスタンス間は未ソート |
| ポストプロセス（ポスタリゼーション・ディザ・輪郭・ピクセレーション） | ✅ | ブルーム/SSAO/SSR は未実装 |
| オクルージョンカリング（ソフトウェア・保守的） | 🟡 | 透視カメラのみ・CPU・実 GPU 効果は未計測。`occlusion.test.js` |
| PBR シェーディング | ❌ | 現在は Blinn-Phong |
| 法線マップ | ❌ | タンジェント属性も未使用 |
| デファード / MRT | ❌ | |
| ブルーム / SSAO / SSR / トーンマッピング | ❌ | |
| GPU パーティクル | ❌ | CPU のみ |
| WebGPU バックエンド | ❌ | P1 で共通インターフェースと管理構造を用意。WebGPU 実装自体は無い |

## Materials / Lighting / Camera
| 機能 | 状態 | 備考 |
|---|---|---|
| 標準マテリアル（色・テクスチャ・不透明/透明・加算・両面・頂点色） | ✅ | |
| PBR マテリアル / シェーダグラフ / マテリアルエディタ | ❌ | |
| 方向光・点光源・環境光 | ✅ | 方向光 2・点光源 8 が上限 |
| スポットライト / エリアライト | ❌ | |
| IBL / 環境マップ / ライトプローブ / GI | ❌ | HDR の読み込みは可能だが IBL 変換は未実装 |
| 透視・正投影カメラ | ✅ | |
| オービット操作 | ✅ | |
| シネマティックカメラ | ❌ | |

## Geometry
| 機能 | 状態 | 備考 |
|---|---|---|
| box / sphere / plane / cylinder / grid | ✅ | 面の向きを検証 |
| torus / cone / capsule / circle / ring | ✅ | 今回追加。巻き順も検証 |
| カスタム Buffer Geometry（UV・法線・色・morph・インデックス） | ✅ | |
| `fromParams()`（シーン JSON 再生成） | ✅ | 新プリミティブ対応 |
| 静的バッチング `mergeGeometries` | ✅ | 見た目の一致をブラウザで確認 |
| `applyMatrix` / `weldVertices` / `toNonIndexed` / `flipWinding` | ✅ | 今回追加 |
| 頂点キャッシュ最適化・簡略化（デシメーション） | ❌ | |

## Animation / Skeleton / IK
| 機能 | 状態 | 備考 |
|---|---|---|
| キーフレーム（位置・回転 slerp・スケール・任意値） | ✅ | |
| イージング 15 種・クリップ・ブレンド・イベント | ✅ | |
| 状態（`addState` / `go`・クロスフェード） | 🟡 | 遷移条件グラフは無い |
| スケルトンクリップ・フェード・イベント | ✅ | |
| IK: CCD（任意チェーン）/ Two-Bone（pole） | ✅ | 今回追加。`maxAngle`・`weight`・近似 limits |
| IK の関節リミット・非一様スケール | 🟡 | オイラー角クランプ近似 |
| モーフターゲット | ❌ | `Geometry.morph` は LOD 用 |
| ルートモーション | ❌ | |

## Physics / Collision
| 機能 | 状態 | 備考 |
|---|---|---|
| 旧来の球・AABB 物理（回転なし） | ✅ | Worker 対応・決定性 |
| 衝突判定（球/AABB/OBB/カプセル/平面/レイ） | ✅ | 独立実装と照合 |
| 接触イベント（Begin/Stay/End・トリガー） | ✅ | |
| 空間クエリ（レイ・AABB・半径・掃引球） | ✅ | |
| 広域探索: brute / hash / tree | ✅ | 総当たりと完全一致 |
| 広域探索: SAP | ✅ | 今回追加。7 シーンで総当たりと一致 |
| 広域探索: 静的 BVH の SAH 一括再構築 | ❌ | 動的ツリーの逐次挿入のみ |
| 剛体（回転・多点接触・摩擦・反発・スリープ・Node 同期） | ✅ | |
| 拘束・ジョイント・モーター | 🟡 | 実験的（Hinge はテストあり） |
| CCD | 🟡 | 芯球近似。検出専用は球のみ |
| ソフトボディ / 布 / 車両 | ❌ | |
| 高さ場コライダ | ✅ | 静的専用・孔/多層は不可 |

## World / Streaming
| 機能 | 状態 | 備考 |
|---|---|---|
| 手続き地形生成（シード再現・境界整合） | ✅ | |
| 地形編集（raise/lower/flatten・ジャーナル） | ✅ | |
| チャンクの自動読み込み・解放・キャッシュ | ✅ | |
| LOD（4 段・ヒステリシス・ジオモーフ） | ✅ | |
| 時間予算つき非同期読み込み | ✅ | |
| メモリ予算・段階解放 | ✅ | 使用量は見積り |
| 高さ場物理・Entity 休眠/復元 | ✅ | |
| 地形 Worker 生成 | ✅ | Node で効果を実測。ブラウザ性能優位は未実証 |
| Floating Origin | 🟡 | 既定 X/Z のみ。自前座標は `onShift` が必要 |
| 植生（木・岩） | 🟡 | 手続きプロップ。風・密度管理は限定的 |
| 天候 / 雲 / 大気散乱 | ❌ | |
| 水面 | 🟡 | CPU 波・高さ取得。反射/屈折・水中・衝突なし |
| 昼夜サイクル / 空 / フォグ | ✅ | 昼夜・星・距離/高さフォグ |
| 汎用オクルージョンカリング | 🟡 | ソフトウェア実装を追加。地形用は実験的 |

## Particles
| 機能 | 状態 | 備考 |
|---|---|---|
| CPU パーティクル（プール・SoA・swap 削除・発光） | ✅ | |
| GPU パーティクル（transform feedback 等） | ❌ | |
| スプライトテクスチャ・ソート | ❌ | |
| 煙/火/火花/天候の専用システム | 🟡 | 汎用パラメータで表現可能。専用 API はない |
| パーティクル衝突 | ❌ | |

## Audio
| 機能 | 状態 | 備考 |
|---|---|---|
| SFX / BGM / 音量バス / 3D 定位 / 一時停止 / 発音上限 | ✅ | 偽 AudioContext で単体テスト |
| 実ブラウザでの音声出力 | ⚠️ | この環境では未確認 |
| エフェクト（フィルタ・リバーブ等） | ❌ | |
| 環境音 | ❌ | |

## Asset Pipeline
| 機能 | 状態 | 備考 |
|---|---|---|
| OBJ | ✅ | mtl は無視 |
| STL（ASCII/バイナリ・読み書き） | ✅ | 今回追加 |
| PLY（ASCII/バイナリ LE/BE） | ✅ | 今回追加 |
| glTF 2.0 / GLB（メッシュ部分集合） | 🟡 | 今回追加。アニメ/スキン/モーフ/テクスチャ/sparse は未対応 |
| HDR（Radiance RGBE） | ✅ | 今回追加。IBL 変換は未実装 |
| FBX | ❌ | |
| テクスチャ（データ・canvas・URL） | ✅ | ブラウザの decode に委譲 |
| 圧縮（Draco / KTX2 / meshopt） | ❌ | |
| 検証（`validateGeometry`） | ✅ | |
| ストリーミング / 参照カウント / 重複排除 | ✅ | 非同期ローダ |

## Game Runtime / Tools
| 機能 | 状態 | 備考 |
|---|---|---|
| ゲームループ（固定刻み・FPS 上限・一時停止・速度・可視性） | ✅ | 実ブラウザで確認 |
| ECS（クエリ・システム・親子・タグ・レイヤー・プレハブ・プール） | ✅ | 規模によっては素の配列より遅い |
| 入力（キーボード・マウス・タッチ・ゲームパッド・アクション・軸） | ✅ | タッチ/ゲームパッドは実機未確認（⚠️） |
| シーン管理（非同期・解放保証・先読み） | ✅ | 加算シーンは未対応 |
| GameObject（character/npc/item/trigger/effect/prop） | ✅ | |
| セーブ/ロード（JSON・ストレージ） | ✅ | 任意の behavior 状態等は保存しない |
| ナビゲーション（2D グリッド A*） | ✅ | 3D NavMesh・動的回避は無し |
| キャラクタコントローラ | ✅ | 複雑な段差は限定的 |
| ネットワーク / UI / AI システム | ❌ | |
| プロファイラ / 統計 / デバッグ描画 | ✅ | GPU 時間は環境依存 |

## Platform / Verification
| 項目 | 状態 | 備考 |
|---|---|---|
| Chromium + SwiftShader（ヘッドレス） | ✅ | `run.mjs` 57 件 / `run15.mjs` 13 件（P1 最終） |
| Node.js（ヘッドレス機能） | ✅ | 単体 426 件（P1 最終） |
| 実 GPU（Chrome / Edge） | ⚠️ | 未検証 |
| Firefox | ⚠️ | 未検証 |
| Safari / WebKit | ⚠️ | 未検証 |
| スマートフォン実機 | ⚠️ | 未検証 |
| WebGPU | ❌ | |
| Studio 統合 | ❌ | Studio の実体がリポジトリに無い |
| BLOCKCRAFT 実ゲーム統合 | ❌ | ファイル未受領 |

## ライセンス
`UNLICENSED`（所有者が選定・追加するまで）。`package.json` と README に記載。

## P2 WebGPU Backend（追記）
| 機能 | 状態 | 備考 |
|---|---|---|
| WebGPU Backend（基本フォワード描画） | ✅ | Chromium + `--enable-unsafe-webgpu`（SwiftShaderアダプタ）で E2E 8/8 |
| WGSL シェーダ管理・コンパイルエラー | ✅ | GLSLとは別管理。`validateShader()` |
| WebGPU 能力検出（limits/features/3段階） | ✅ | API の有無とバックエンド初期化可否を分離 |
| WebGPU リソース（Buffer/Texture/Shader/RenderTarget） | ✅ | Registry 追跡・冪等解放・デバイスロスト時の無効化 |
| 深度テスト・テクスチャ・基本ライティング・複数オブジェクト・インスタンシング | ✅ | 実ブラウザで画像差を確認 |
| `backendPreference` / 明示的フォールバック | ✅ | 単体テスト |
| 影・ポストプロセス・GPUスキニング・モーフ・ライン描画・コンピュート | ❌ | v1 の範囲外 |
| 実 GPU での WebGPU | ⚠️ | 未検証（SwiftShader のみ） |
| Native GPU Backend | ❌ | 未実装 |
