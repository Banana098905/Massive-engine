# P7 配布基盤レポート

最終更新: 2026-12-23（P7）
このレポートは P7 の段階成果物。ライセンスは**決定していない**（所有者の承認待ち）。

## 1. ライセンス: 現状と候補の比較

現状: `package.json` の `license` は **`UNLICENSED`**、`LICENSE` ファイルは無い。これは「全権利留保」で、第三者への利用許諾が無い状態。

| 候補 | 主な条件 | このプロジェクトへの影響 | 決定 |
|---|---|---|---|
| `UNLICENSED`（現状） | 許諾なし | 利用・再配布・商用利用ができない。npm に出しても使えない | 保留 |
| **MIT** | 利用・改変・再配布・商用可。著作権と許諾表示の保持が必要。派生物のソース公開義務なし | 最も一般的で、ゲーム・ツールへの組み込みやすい。依存（esbuild MIT、playwright/TypeScript/jsdoc は Apache-2.0）と互換 | **保留（第一候補として下書きあり）** |
| Apache-2.0 | MIT に加えて特許許諾と変更表示。NOTICE の保持 | 企業利用に安心。GPL-2.0 と非互換 | 保留 |
| ISC | MIT とほぼ同等で簡潔 | 影響は MIT と同様 | 保留 |
| CC0 / パブリックドメイン | 権利放棄 | 帰属不要だが、特許許諾は無い | 保留 |
| GPL-3.0 | 派生物も GPL でソース公開が必要 | 商用プロプライエタリ製品に組み込みにくい | 保留 |

**決定待ち事項（所有者が決める）**:
1. どのライセンスにするか（`UNLICENSED` を外すか）。
2. 著作権者名と年（MIT 等の場合）。
3. `LICENSE` ファイルを追加し、`package.json` の `license` を更新するタイミング（公開前）。

下書き: `docs/LICENSE-MIT.draft.txt`（MIT の正文、`<YEAR> <COPYRIGHT HOLDER>` は未記入）。所有者の承認後に `LICENSE` へリネームしプレースホルダを置換する。**この段階では `LICENSE` を作成せず、公開もしない。**

## 2. 実体の有無（この ZIP 内 vs 外部実在）

| 対象 | この ZIP 内 | 外部実在 | 判定 |
|---|---|---|---|
| MASSIVE ENGINE STUDIO | **無い** | **有る**: GitHub `Banana098905/3D` の `studio/`（2026-12-23 に HTTP 200 を確認。所有者が動作確認済みと申告） | 未統合。`engine.advanced` の接続面のみ。統合済みとは書かない |
| BLOCKCRAFT | **無い** | 所在の提示なし | 未受領 |
| P5-E | **無い** | 所在の提示なし | 未受領。P5-F 以降は P5-D / P5-I 由来 |
| glTF サンプル | 有る（`examples/assets/gltf`） | Khronos リポジトリ | 同梱・帰属記載済み |

外部実在は「所有者が確認した事実」と「この環境から API で見えた事実（200）」を区別して記録する。ZIP 内に無いものを「統合済み」とは扱わない。

## 3. 配布物の整合性

`package.json` の要点:
- `main` / `module`: `dist/massive-engine.esm.js`、`browser`: `dist/massive-engine.js`、`types`: `index.d.ts`。
- `files`: `dist`, `massive-engine.js`, `massive-engine.mjs`, `src`, **`index.d.ts`（P7 で追加）**。
- `exports`（P7 で追加）: `.`（types / import / default）、`./src/*`、`./dist/*`、`./massive-engine.js`、`./massive-engine.mjs`、`./package.json`。
  - 深い import（`massive-engine/src/...`）を壊さないためワイルドカードを残した。
- `private: false`（公開可能な設定）だが、ライセンス未決定のため公開しない。

`npm pack --dry-run` の実測（2026-12-23）:
- **total files: 131**（P7 前は 130 で `index.d.ts` が欠落）
- package size 2.8 MB / unpacked 10.3 MB
- 内訳: `dist/`（4 ファイル）+ ルートバンドル 2 + `src/` 一式 + `index.d.ts`。

Tarball を一時プロジェクトへ `npm install` して確認:
- `import('massive-engine')` → `create` / `Engine` が解決。
- `import('massive-engine/src/math.js')` → サブパスが解決。
- `node_modules/massive-engine/index.d.ts` が存在。

不足・注意:
- `LICENSE` ファイルが無い（決定待ち）。
- `repository` / `homepage` / `bugs` / `author` / `engines` フィールドは未設定（公開時に検討）。
- `browser` は IIFE バンドルを指す（バンドラによっては ESM を期待する。既存設定で、P7 では変更していない）。
- `tests/` `bench/` `tools/` `docs/` は npm パッケージに含めない（`files` の範囲）。返却 ZIP には含む。

## 4. P6 からの持ち越し（3 件）

| # | 内容 | 対応 |
|---|---|---|
| 1 | types:emit の生成数が「70」と「120」で食い違い | 正: **`.d.ts` は 120 個**（トップ階層 62 ファイル + 8 サブディレクトリ内 58）。`ls` の 70 はトップ階層のエントリ数（62 ファイル + 8 ディレクトリ）。誤解を招く 70 の表記を全ドキュメントから除いた。出力先も `dist/types` → `types-generated/` に移し、npm パッケージへ混入しないようにした |
| 2 | KNOWN_ISSUES B 節の「TypeScript 型定義（.d.ts）は未提供」が古い | 「ルートの `index.d.ts` を提供（手書き・主要 API のみ）」に修正 |
| 3 | `files` に `index.d.ts` が無く、types 指定先が配布されない | `npm pack --dry-run` で欠落を実測 → `files` へ追加 → 131 ファイルに増え、tarball 内に存在することを確認 |

補足: JSDoc の HTML 生成は、TS 風型注釈の解析警告により jsdoc の終了コードが 1 になる（HTML 自体は `docs/api-generated/` に生成される）。生成物は配布物に含めない。
