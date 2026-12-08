import test from 'node:test';
import assert from 'node:assert/strict';
import { validateGameSave, stringifyGameSave, parseGameSave, loadGameSave, GameSaveStore } from '../../src/save-load.js';

const save = () => ({
  format: 'MASSIVE_GAME_SAVE', version: 1, scene: null,
  entities: [{ name: 'player', kind: 'character', layer: 0, enabled: true, tags: ['player'], transform: { position: [1, 2, 3], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, body: { position: [1, 2, 3], orientation: [0, 0, 0, 1], linearVelocity: [0, 0, 0], angularVelocity: [0, 0, 0], sleeping: false } }],
  clock: { time: 4, fixedTime: 3, unscaledTime: 5, timeScale: 0, paused: true },
  environment: null, worlds: [{ seed: 'map-a', terrainEdits: { version: 1, edits: [] }, origin: [0, 0] }], warnings: []
});

test('Save/Load: JSON文字列化と解析でバージョン付き状態を保つ', () => {
  const source = save(), text = stringifyGameSave(source), parsed = parseGameSave(text);
  assert.deepEqual(parsed, source); assert.equal(validateGameSave(parsed), parsed);
});

test('Save/Load: 不正な状態は適用前に拒否する', () => {
  const badTransform = save(); badTransform.entities[0].transform.position[1] = NaN;
  assert.throws(() => validateGameSave(badTransform), /entities\[0\]\.transform/);
  assert.throws(() => parseGameSave('{'), /Invalid game save JSON/);
  assert.throws(() => loadGameSave({ format: 'MASSIVE_GAME_SAVE', version: 999 }), /version/);
});

test('Save/Load: ストアはスロットを名前空間内に保存・列挙・削除する', () => {
  const values = new Map([['other:keep', 'untouched']]);
  const storage = {
    get length() { return values.size; },
    key(i) { return [...values.keys()][i] ?? null; },
    getItem(k) { return values.has(k) ? values.get(k) : null; },
    setItem(k, v) { values.set(k, String(v)); },
    removeItem(k) { values.delete(k); }
  };
  const store = new GameSaveStore(storage, { prefix: 'demo:' }), a = save(), b = save(); b.clock.time = 12;
  store.save('quick', a); store.save('autosave', b);
  assert.deepEqual(store.list(), ['autosave', 'quick']); assert.equal(store.has('quick'), true); assert.deepEqual(store.load('autosave'), b);
  assert.equal(store.delete('quick'), true); assert.equal(store.delete('quick'), false); assert.equal(store.clear(), 1); assert.equal(values.get('other:keep'), 'untouched');
  assert.throws(() => store.save(' ', a), /slot/i);
});
