import test from 'node:test';
import assert from 'node:assert/strict';
import { ModuleManager, MODULE_STATE, Config, Logger, LOG_LEVELS } from '../../src/core/index.js';

/* ============================================================ ModuleManager */
test('Core: 依存関係を解決して初期化順を決める', async () => {
  const order = [], mm = new ModuleManager({ tag: 'ctx' });
  mm.register('b', ctx => { order.push('b'); assert.equal(ctx.tag, 'ctx'); return { name: 'b' }; });
  mm.register('a', async ctx => { order.push('a'); assert.ok(ctx.dependencies.b); return { name: 'a' }; }, { dependencies: ['b'] });
  mm.register('c', ctx => { order.push('c'); assert.ok(ctx.dependencies.a); return { name: 'c' }; }, { dependencies: ['a'] });
  assert.deepEqual(mm.order(), ['b', 'a', 'c']);
  await mm.initialize();
  assert.deepEqual(order, ['b', 'a', 'c']);
  assert.equal(mm.state('a'), MODULE_STATE.READY);
  assert.equal(mm.get('c').name, 'c');
  assert.equal(mm.require('b').name, 'b');
});

test('Core: 未登録依存は E_MODULE_DEPENDENCY、独立モジュールは初期化を続ける', async () => {
  const mm = new ModuleManager(); const errs = [];
  mm.register('bad', () => ({}), { dependencies: ['missing'] });
  mm.register('good', () => ({ ok: true }));
  await assert.rejects(() => mm.initialize(), e => { errs.push(e.code); return true; });
  assert.deepEqual(errs, ['E_MODULE_INIT']); // 失敗をまとめて E_MODULE_INIT で通知
  assert.equal(mm.state('bad'), MODULE_STATE.FAILED);
  assert.equal(mm.state('good'), MODULE_STATE.READY);
  assert.equal(mm.get('good').ok, true);
  assert.throws(() => mm.require('bad'), e => e.code === 'E_MODULE_DEPENDENCY');
});

test('Core: 循環依存は E_MODULE_CYCLE', async () => {
  const mm = new ModuleManager();
  mm.register('a', () => ({}), { dependencies: ['b'] });
  mm.register('b', () => ({}), { dependencies: ['a'] });
  assert.throws(() => mm.order(), e => e.code === 'E_MODULE_CYCLE');
  await assert.rejects(() => mm.initialize(), e => e.code === 'E_MODULE_INIT');
});

test('Core: init/start/stop/dispose のライフサイクルが順序どおり呼ばれる', async () => {
  const calls = [], mm = new ModuleManager();
  const mod = name => ({ init: () => calls.push('init:' + name), start: () => calls.push('start:' + name), stop: () => calls.push('stop:' + name), dispose: () => calls.push('dispose:' + name) });
  mm.register('base', mod('base'));
  mm.register('child', mod('child'), { dependencies: ['base'] });
  await mm.initialize(); assert.deepEqual(calls, ['init:base', 'init:child']);
  await mm.start(); assert.deepEqual(calls.slice(2), ['start:base', 'start:child']);
  await mm.stop(); assert.deepEqual(calls.slice(4), ['stop:child', 'stop:base']);
  await mm.dispose(); assert.deepEqual(calls.slice(6), ['dispose:child', 'dispose:base']);
  assert.equal(mm.state('base'), MODULE_STATE.DISPOSED);
});

test('Core: lifecycle:false ファサードは init/start/dispose されず即 READY、同インスタンスで置換可能', async () => {
  const calls = [], mm = new ModuleManager(), inst = { dispose: () => calls.push('dispose') };
  mm.register('renderer', inst, { lifecycle: false });
  assert.equal(mm.state('renderer'), MODULE_STATE.READY);
  assert.equal(mm.get('renderer'), inst);
  await mm.initialize(); await mm.start(); await mm.dispose();
  assert.deepEqual(calls, []);
  mm.register('renderer', inst, { lifecycle: false, replace: true }); // 同じインスタンスなら置換可
  assert.equal(mm.require('renderer'), inst);
});

test('Core: プラグイン導入は install を1回だけ呼び、モジュールを登録する', async () => {
  const mm = new ModuleManager(); let installed = 0;
  const plugin = { name: 'demo', install(m, opts) { installed++; m.register('extra', () => ({ v: opts.v })); } };
  mm.use(plugin, { v: 42 }); mm.use(plugin, { v: 99 }); // 二重導入しない
  assert.equal(installed, 1);
  assert.deepEqual(mm.plugins, ['demo']);
  await mm.initialize();
  assert.equal(mm.require('extra').v, 42);
  let fnCalls = 0; mm.use((m, o) => { fnCalls += o.n || 1; }); mm.use((m, o) => { fnCalls += o.n || 1; }); // 無名関数は毎回別プラグイン
  assert.equal(fnCalls, 2);
});

/* ============================================================ Config */
test('Core: Config は既定値・上書き・変更通知・スナップショットを持つ', () => {
  const cfg = new Config({ a: 1, b: 'x' }), seen = [];
  assert.equal(cfg.get('a'), 1); assert.equal(cfg.get('missing', 7), 7);
  cfg.onChange('a', (v, old) => seen.push([v, old])); cfg.onChange('*', (v, old, k) => seen.push(['*', k, v]));
  cfg.set('a', 2); cfg.set('a', 2); cfg.set('b', 'y');
  assert.deepEqual(seen, [[2, 1], ['*', 'a', 2], ['*', 'b', 'y']]);
  assert.deepEqual(cfg.snapshot(), { a: 2, b: 'y' });
  cfg.freeze(); assert.throws(() => cfg.set('a', 3), e => e.code === 'E_CONFIG_FROZEN'); cfg.unfreeze(); cfg.set('a', 3);
});

test('Core: Config.validate はスキーマ違反をまとめて E_CONFIG_INVALID', () => {
  const cfg = new Config({ n: 5, mode: 'fast' });
  cfg.validate({ n: { type: 'number', min: 0, max: 10 }, mode: { oneOf: ['fast', 'slow'] }, extra: { type: 'string', default: 'ok' } });
  assert.equal(cfg.get('extra'), 'ok');
  cfg.set('n', 11); cfg.set('mode', 'bad');
  assert.throws(() => cfg.validate({ n: { type: 'number', max: 10 }, mode: { oneOf: ['fast', 'slow'] } }), e => e.code === 'E_CONFIG_INVALID' && e.message.includes('n:') && e.message.includes('mode:'));
  assert.throws(() => cfg.set(1, 2), TypeError);
});

/* ============================================================ Logger */
test('Core: Logger はレベルで絞り込み、履歴と子スコープを持つ', () => {
  const entries = [], log = new Logger({ level: 'warn', sink: e => entries.push(e), scope: 'engine' });
  log.debug('d'); log.info('i'); log.warn('w'); log.error('e', { code: 1 });
  assert.deepEqual(entries.map(e => e.level), ['warn', 'error']);
  assert.equal(entries[0].scope, 'engine');
  assert.equal(log.history.length, 2);
  const childEntries = [], child = log.child('physics', { level: 'debug', sink: e => childEntries.push(e) });
  child.debug('deep'); assert.equal(childEntries.at(-1).scope, 'engine:physics');
  log.setLevel('silent'); log.error('muted'); assert.equal(entries.length, 2);
  assert.throws(() => new Logger({ level: 'nope' }), RangeError);
  assert.ok(LOG_LEVELS.debug < LOG_LEVELS.warn);
});
