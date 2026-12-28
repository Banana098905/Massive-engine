#!/usr/bin/env node
/*
 * P6: 公開 API（src/index.js の export 名）を棚卸しし、docs/API_EXPORTS.md を生成する。
 * docs/API.md は 1.0 の歴史的ドキュメントなので、名前が載っているかを比較して
 * 「未文書」を明示する（未文書 API は API_EXPORTS.md で文書化する方針）。
 *
 * 使い方: npm run api:inventory
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as API from '../src/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const names = Object.keys(API).sort();
const apiMd = readFileSync(path.join(ROOT, 'docs/API.md'), 'utf8');
const escape = n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isDocumented = n => new RegExp('(^|[^A-Za-z0-9_$])' + escape(n) + '([^A-Za-z0-9_$]|$)').test(apiMd);
const documented = names.filter(isDocumented), undocumented = names.filter(n => !isDocumented(n));
const classes = names.filter(n => typeof API[n] === 'function' && /^[A-Z]/.test(n) && /^class/.test(Function.prototype.toString.call(API[n])));
const primary = names.filter(n => typeof API[n] === 'function' && /^[a-z]/.test(n));
const constants = names.filter(n => typeof API[n] !== 'function');

const lines = [];
lines.push('# 公開 API エクスポート一覧（P6 生成）', '');
lines.push('> このファイルは `npm run api:inventory`（`scripts/api-inventory.mjs`）で `src/index.js` の実 export から生成する。手で編集しない。');
lines.push('> `docs/API.md` は 1.0 の歴史的ドキュメントで、現在の一覧ではない。');
lines.push('');
lines.push('## 集計', '');
lines.push('| 項目 | 数 |', '|---|---|');
lines.push('| 公開 export 合計 | ' + names.length + ' |');
lines.push('| うち `docs/API.md` に名前があるもの | ' + documented.length + ' |');
lines.push('| うち `docs/API.md` に無いもの（この文書で文書化） | ' + undocumented.length + ' |');
lines.push('| クラス（大文字始まりの class） | ' + classes.length + ' |');
lines.push('| 関数（小文字始まり） | ' + primary.length + ' |');
lines.push('| 定数・オブジェクト・その他 | ' + constants.length + ' |');
lines.push('');
lines.push('## 判定', '');
lines.push('- 未文書 API は**非公開化せず、この一覧で文書化する**（名前・種別・所在は `src/index.js` の export が正）。既存利用者を壊さないため。');
lines.push('- 内部サブパス（`src/*`）は公開 API ではなく、互換保証は無い。');
lines.push('');
for (const [title, list] of [['クラス', classes], ['関数', primary], ['定数・オブジェクト他', constants]]) {
  lines.push('## ' + title + '（' + list.length + '）', '');
  lines.push(list.map(n => '`' + n + '`').join(', '), '');
}
writeFileSync(path.join(ROOT, 'docs/API_EXPORTS.md'), lines.join('\n'));
console.log(JSON.stringify({ total: names.length, documented: documented.length, undocumented: undocumented.length, classes: classes.length, functions: primary.length, constants: constants.length }));
