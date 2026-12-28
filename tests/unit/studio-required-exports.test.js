/*
 * 再発防止（2026-12-28）: Studio が ME_.xxx / ME().xxx で使う名前が
 * エンジンに無く、起動エラーになった。Studio 側の全使用名を走査し、
 * (1) engine-loader の REQUIRED_EXPORTS に載っていること
 * (2) エンジンが実際に export していること
 * を機械的に全数チェックする。Studio が見つからない配置では skip。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ME from '../../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const candidates = [
  path.join(here, '../../../studio/js'), // zip 配置: engine/ と studio/ が兄弟
  path.join(here, '../../studio/js')     // リポジトリ配置: 直下に studio/
];
const studioJs = candidates.find(d => fs.existsSync(path.join(d, 'core/engine-loader.js')));

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

test('Studio が使う ME_ 名は全て REQUIRED_EXPORTS にあり、エンジンが export している', t => {
  if (!studioJs) { t.skip('studio/js が見つからない配置'); return; }
  const used = new Set();
  for (const f of walk(studioJs)) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\bME_(?:\(\))?\.([A-Za-z_$][A-Za-z0-9_$]*)/g)) used.add(m[1]);
    for (const m of src.matchAll(/\bME\(\)\.([A-Za-z_$][A-Za-z0-9_$]*)/g)) used.add(m[1]);
  }
  assert.ok(used.size >= 30, '使用名の走査が少なすぎる: ' + used.size);
  assert.ok(used.has('sunAnglesFromVector'), 'sunAnglesFromVector の使用が見つからない');
  const loader = fs.readFileSync(path.join(studioJs, 'core/engine-loader.js'), 'utf8');
  const m = loader.match(/REQUIRED_EXPORTS = \[([^\]]*)\]/);
  assert.ok(m, 'REQUIRED_EXPORTS が engine-loader に無い');
  const required = new Set([...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]));
  const notListed = [...used].filter(k => !required.has(k));
  assert.deepEqual(notListed, [], 'REQUIRED_EXPORTS 未掲載: ' + notListed.join(', '));
  const missing = [...required].filter(k => ME[k] === undefined);
  assert.deepEqual(missing, [], 'エンジンに無い export: ' + missing.join(', '));
});
