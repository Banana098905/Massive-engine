/*
 * モジュールマネージャ: 依存関係の解決・初期化順序・ライフサイクル・プラグインを統一する。
 *
 *   const mm = new ModuleManager({ engine });
 *   mm.register('assets', ctx => new Assets(ctx), { version: '1.0.0' });
 *   mm.register('world', ctx => new World(ctx), { dependencies: ['assets'] });
 *   await mm.initialize();   // assets → world の順に初期化（依存が無ければ並行ではないが決定的）
 *   await mm.start();        // 初期化順に start()
 *   await mm.stop();         // 逆順に stop()
 *   mm.use(plugin, { ... });  // plugin.install(manager, options) か関数
 *
 * モジュールは次のいずれか:
 *   - ファクトリ関数 (context) => instance（async 可）
 *   - インスタンスオブジェクト（そのまま登録）
 * instance に init/start/stop/dispose があればライフサイクルで呼ばれる。
 * 依存の失敗は E_MODULE_DEPENDENCY、循環は E_MODULE_CYCLE、未登録は E_MODULE_MISSING。
 */
import { Emitter, MassiveEngineError } from '../util.js';

export const MODULE_STATE = Object.freeze({
  REGISTERED: 'registered', INITIALIZING: 'initializing', READY: 'ready',
  STARTED: 'started', STOPPED: 'stopped', FAILED: 'failed', DISPOSED: 'disposed'
});

export class ModuleManager extends Emitter {
  constructor(context = {}) {
    super();
    this.context = context;
    this._defs = new Map();
    this._mods = new Map();
    this._plugins = new Map();
    this._pluginSeq = 0;
  }
  /**
   * モジュール定義を登録。
   * lifecycle:false は「既に存在するインスタンスへのファサード」で、init/start/stop/dispose を呼ばれず即 READY になる。
   * replace:true で同名を置き換え（未初期化、または同じインスタンスの lifecycle:false モジュールだけ）。
   */
  register(name, factory, { dependencies = [], optionalDependencies = [], version = '1.0.0', description = '', plugin = false, lifecycle = true, replace = false } = {}) {
    if (typeof name !== 'string' || !name) throw new TypeError('ModuleManager.register: name は空でない文字列が必要です。');
    if (factory === null || factory === undefined || (typeof factory !== 'function' && typeof factory !== 'object')) throw new TypeError('ModuleManager.register: factory は関数かオブジェクトが必要です。');
    const existing = this._mods.get(name);
    if (existing) {
      if (!replace) throw new MassiveEngineError('同名のモジュールが登録済みです: ' + name, 'E_MODULE_EXISTS');
      const swappable = existing.state === MODULE_STATE.REGISTERED || (!existing.def.lifecycle && existing.state === MODULE_STATE.READY && existing.instance === factory);
      if (!swappable) throw new MassiveEngineError('初期化済みのモジュールは置き換えできません: ' + name, 'E_MODULE_STATE');
    }
    const def = Object.freeze({ name, factory, dependencies: Object.freeze([...dependencies]), optionalDependencies: Object.freeze([...optionalDependencies]), version, description, plugin, lifecycle });
    this._defs.set(name, def);
    this._mods.set(name, { def, state: lifecycle ? MODULE_STATE.REGISTERED : MODULE_STATE.READY, instance: lifecycle ? null : factory, error: null });
    this.emit('register', { name, version, dependencies: def.dependencies, plugin, lifecycle });
    return this;
  }
  /** 未初期化（または lifecycle:false）のモジュールを外す。 */
  unregister(name) {
    const m = this._mods.get(name);
    if (!m) return false;
    if (m.state !== MODULE_STATE.REGISTERED && !(m.state === MODULE_STATE.READY && !m.def.lifecycle)) throw new MassiveEngineError('初期化済みのモジュールは解除できません: ' + name, 'E_MODULE_STATE');
    this._mods.delete(name); this._defs.delete(name); return true;
  }
  has(name) { return this._mods.has(name); }
  state(name) { const m = this._mods.get(name); return m ? m.state : null; }
  /** 初期化済みインスタンス（未初期化・失敗なら undefined）。 */
  get(name) { const m = this._mods.get(name); return m && (m.state === MODULE_STATE.READY || m.state === MODULE_STATE.STARTED || m.state === MODULE_STATE.STOPPED) ? m.instance : undefined; }
  /** 必ず取得。未登録/未初期化/失敗は例外。 */
  require(name) {
    const m = this._mods.get(name);
    if (!m) throw new MassiveEngineError('未登録のモジュール: ' + name, 'E_MODULE_MISSING');
    if (m.state === MODULE_STATE.FAILED) throw new MassiveEngineError('モジュール ' + name + ' は初期化に失敗しています。', 'E_MODULE_DEPENDENCY', m.error);
    const v = this.get(name);
    if (v === undefined) throw new MassiveEngineError('モジュール ' + name + ' は未初期化です。initialize() を先に呼んでください。', 'E_MODULE_NOT_READY');
    return v;
  }
  /** 登録済みモジュールの情報一覧。 */
  list() { return Array.from(this._mods.values(), m => ({ name: m.def.name, version: m.def.version, state: m.state, dependencies: m.def.dependencies.slice(), description: m.def.description, plugin: m.def.plugin, lifecycle: m.def.lifecycle, error: m.error ? String(m.error.message || m.error) : null })); }
  /** 依存関係を満たす初期化順（未初期化でも計算できる）。 */
  order(name) {
    const out = [], seen = new Map(); // 0=訪問中 1=完了
    const visit = n => {
      if (seen.get(n) === 1) return; if (seen.get(n) === 0) throw new MassiveEngineError('モジュール依存が循環しています: ' + [...out, n].join(' → '), 'E_MODULE_CYCLE');
      if (!this._mods.has(n)) throw new MassiveEngineError('未登録のモジュール: ' + n, 'E_MODULE_MISSING');
      seen.set(n, 0);
      for (const d of this._mods.get(n).def.dependencies) visit(d);
      seen.set(n, 1); out.push(n);
    };
    if (name) visit(name); else for (const n of this._mods.keys()) visit(n);
    return out;
  }
  _fail(m, err) { m.state = MODULE_STATE.FAILED; m.error = err; this.emit('failed', { name: m.def.name, error: err }); }
  async _initOne(name) {
    const m = this._mods.get(name);
    if (!m) throw new MassiveEngineError('未登録のモジュール: ' + name, 'E_MODULE_MISSING');
    if (m.state === MODULE_STATE.READY || m.state === MODULE_STATE.STARTED || m.state === MODULE_STATE.STOPPED) return m.instance;
    if (m.state === MODULE_STATE.INITIALIZING) throw new MassiveEngineError('モジュール依存が循環しています: ' + name, 'E_MODULE_CYCLE');
    if (m.state === MODULE_STATE.FAILED) throw new MassiveEngineError('モジュール ' + name + ' は初期化に失敗しています。', 'E_MODULE_DEPENDENCY', m.error);
    if (m.state === MODULE_STATE.DISPOSED) throw new MassiveEngineError('モジュール ' + name + ' は破棄済みです。', 'E_MODULE_STATE');
    m.state = MODULE_STATE.INITIALIZING;
    const deps = {};
    try {
      for (const d of m.def.dependencies) {
        if (!this._mods.has(d)) throw new MassiveEngineError('モジュール ' + name + ' が必要とする ' + d + ' が未登録です。', 'E_MODULE_MISSING');
        deps[d] = await this._initOne(d);
      }
      for (const d of m.def.optionalDependencies) {
        if (!this._mods.has(d)) continue;
        try { deps[d] = await this._initOne(d); } catch (_) { /* 任意依存の失敗は無視（本体は動かせる） */ }
      }
    } catch (err) {
      this._fail(m, err);
      if (err instanceof MassiveEngineError && err.code === 'E_MODULE_DEPENDENCY') throw err;
      throw new MassiveEngineError('モジュール ' + name + ' の依存解決に失敗: ' + (err && err.message ? err.message : err), 'E_MODULE_DEPENDENCY', err);
    }
    const ctx = Object.assign({}, this.context, { modules: this, moduleName: name, dependencies: deps });
    try {
      let inst = typeof m.def.factory === 'function' ? await m.def.factory(ctx) : m.def.factory;
      if (inst === undefined || inst === null) inst = {};
      if (m.def.lifecycle && typeof inst.init === 'function') await inst.init(ctx);
      m.instance = inst; m.state = MODULE_STATE.READY;
      this.emit('ready', { name, instance: inst });
      return inst;
    } catch (err) {
      this._fail(m, err);
      throw new MassiveEngineError('モジュール ' + name + ' の初期化に失敗: ' + (err && err.message ? err.message : err), 'E_MODULE_INIT', err);
    }
  }
  /**
   * 初期化。name 省略時は登録順（依存を先に）。
   * continueOnError（既定 true）なら独立モジュールの初期化を続け、最後に失敗をまとめて投げる。
   */
  async initialize(name = null, { continueOnError = name === null } = {}) {
    const targets = name ? [name] : Array.from(this._defs.keys());
    const errors = [];
    for (const t of targets) {
      try { await this._initOne(t); }
      catch (e) { errors.push(e); if (!continueOnError) throw e; }
    }
    if (errors.length) {
      const err = new MassiveEngineError(errors.length + ' 個のモジュールの初期化に失敗しました: ' + errors.map(e => e.message).join(' | '), 'E_MODULE_INIT', errors[0]);
      err.errors = errors; throw err;
    }
    this.emit('initialized', { count: targets.length });
    return this;
  }
  /** 初期化順に start()。name 省略時は全モジュール。 */
  async start(name = null) {
    for (const n of this.order(name)) {
      const m = this._mods.get(n);
      if (!m || !m.def.lifecycle || (m.state !== MODULE_STATE.READY && m.state !== MODULE_STATE.STOPPED)) continue;
      if (m.instance && typeof m.instance.start === 'function') await m.instance.start(this._ctx(n));
      m.state = MODULE_STATE.STARTED;
    }
    this.emit('start', {});
    return this;
  }
  /** 逆順に stop()。 */
  async stop() {
    for (const n of this.order().reverse()) {
      const m = this._mods.get(n);
      if (!m || !m.def.lifecycle || m.state !== MODULE_STATE.STARTED) continue;
      try { if (m.instance && typeof m.instance.stop === 'function') await m.instance.stop(this._ctx(n)); }
      finally { m.state = MODULE_STATE.STOPPED; }
    }
    this.emit('stop', {});
    return this;
  }
  /** 逆順に dispose()。以後このマネージャは使えない。 */
  async dispose() {
    for (const n of this.order().reverse()) {
      const m = this._mods.get(n);
      if (!m || !m.def.lifecycle || m.state === MODULE_STATE.DISPOSED) continue;
      try { if (m.instance && typeof m.instance.dispose === 'function') await m.instance.dispose(this._ctx(n)); }
      catch (e) { this.emit('warning', { name: n, error: e }); }
      m.state = MODULE_STATE.DISPOSED; m.instance = null;
    }
    this._plugins.clear();
    this.emit('dispose', {});
    this.clearListeners();
    return this;
  }
  /** モジュール用のコンテキストを組み立てる。
   * @param {string} n モジュール名
   * @returns {Record<string, any>} */
  _ctx(n) { return Object.assign({}, this.context, { modules: this, moduleName: n }); }
  /**
   * プラグインを導入する。plugin は { name, install(manager, options) } か関数(manager, options)。
   * 同じ name の二重導入はしない（idempotent）。
   */
  use(plugin, options = {}) {
    if (!plugin) throw new TypeError('ModuleManager.use: plugin が必要です。');
    const name = plugin.name || 'plugin-' + (++this._pluginSeq);
    if (this._plugins.has(name)) return this;
    if (typeof plugin === 'function') plugin(this, options);
    else if (typeof plugin.install === 'function') plugin.install(this, options);
    else throw new TypeError('ModuleManager.use: plugin は関数か install() を持つオブジェクトが必要です。');
    this._plugins.set(name, plugin);
    this.emit('plugin', { name, plugin });
    return this;
  }
  get plugins() { return Array.from(this._plugins.keys()); }
}
