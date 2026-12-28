/* P6: 開発者体験（position.set の罠対策・API 整理）の単体テスト。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Node } from '../../src/node.js';
import { Group } from '../../src/node.js';

test('P6: position.set(x,y,z) が意図通り動き、markDirty も呼ばれる', () => {
  const n = new Node('n');
  n.static = true; // static でも set 経由なら markDirty される
  n.updateWorldMatrix();
  const r = n.position.set(1, 2, 3);
  assert.deepEqual(Array.from(n.position), [1, 2, 3]);
  assert.equal(r, n.position, '戻り値は自身');
  assert.equal(n._dirty, true, 'markDirty される');
  n.position.set(4, 5, 6);
  assert.deepEqual(Array.from(n.position), [4, 5, 6]);
});

test('P6: position.set(arrayLike[, offset]) は TypedArray の従来動作を壊さない', () => {
  const n = new Group('g');
  n.position.set([7, 8, 9]);
  assert.deepEqual(Array.from(n.position), [7, 8, 9]);
  n.position.set([1, 2], 1);
  assert.deepEqual(Array.from(n.position), [7, 1, 2]);
  n.position.set(new Float32Array([3, 3, 3]));
  assert.deepEqual(Array.from(n.position), [3, 3, 3]);
});

test('P6: 罠の再現（素の TypedArray では set(1,2,3) が無言で何もしない）', () => {
  const raw = new Float64Array(3);
  raw.set(1, 2, 3); // 数値は arrayLike として扱われ、offset=2 で長さ 0 と解釈される
  assert.deepEqual(Array.from(raw), [0, 0, 0], '例外も警告も無く無視される = 無言で壊れる');
  // Node の position は上の罠を踏まない
  const n = new Node('n');
  n.position.set(1, 2, 3);
  assert.deepEqual(Array.from(n.position), [1, 2, 3]);
});

test('P6: scale は TypedArray のまま（罠は position のみ対策、既知として文書化）', () => {
  const n = new Node('n');
  n.scale.set(1, 2, 3);
  assert.deepEqual(Array.from(n.scale), [1, 1, 1], 'scale.set(1,2,3) は従来どおり無言で無視される');
  n.setScale(1, 2, 3);
  assert.deepEqual(Array.from(n.scale), [1, 2, 3], 'setScale を使う');
});
