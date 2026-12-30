/*
 * 描画バックエンドの選択・初期化・管理。
 *
 *   const manager = new BackendManager({ canvas, options: { antialias: true } });
 *   const backend = manager.create();                    // auto → 利用可能なもの
 *   manager.create({ backend: 'webgl2' });               // 明示
 *   manager.create({ backend: 'webgpu' });               // 実装済み（利用可能な環境のみ）
 *   manager.create({ backend: 'webgpu', allowFallback: true }); // 利用不可時だけ webgl2 へ
 *
 * auto は「実装済み かつ 利用可能」なものだけを選ぶ。WebGPU は API が存在しても
 * 利用できなければ選ばれない（WebGL2 を WebGPU と偽装しない）。Native GPU は未実装。
 */
import { Emitter, MassiveEngineError } from '../util.js';
import { WebGL2Backend } from './backends/webgl2.js';
import { WebGPUBackend } from './backends/webgpu.js';
import { detectEnvironmentCapabilities } from './capabilities.js';
import { assertRendererBackend } from './interface.js';

export const BACKEND_STATUS = Object.freeze({ AVAILABLE: 'available', UNAVAILABLE: 'unavailable', NOT_IMPLEMENTED: 'not-implemented' });
/** 能力・表示用の順序。auto の既定優先順は DEFAULT_BACKEND_PREFERENCE（WebGL2 優先＝後方互換）。 */
export const BACKEND_ORDER = Object.freeze(['webgpu', 'webgl2', 'native']);
export const DEFAULT_BACKEND_PREFERENCE = Object.freeze(['webgl2', 'webgpu', 'native']);

const BUILTIN_BACKENDS = Object.freeze({
  webgl2: { implemented: true, description: 'WebGL 2 (WebGL2Backend)', reason: null },
  webgpu: { implemented: true, description: 'WebGPU (WebGPUBackend)', reason: null },
  native: { implemented: false, description: 'Native GPU（予約・未実装）', reason: 'Native GPU バックエンドは未実装です。' }
});

function defaultWebGL2Probe() {
  try {
    if (typeof document === 'undefined') return false;
    const c = document.createElement('canvas'), gl = c.getContext('webgl2');
    if (!gl) return false;
    const ext = gl.getExtension('WEBGL_lose_context'); if (ext) ext.loseContext();
    return true;
  } catch (_) { return false; }
}

export class BackendManager extends Emitter {
  /**
   * @param {object} o
   *  canvas  options（バックエンドへ渡す）  factories（テスト/拡張用: {name:(canvas,options)=>backend}）
   *  probe（{name:()=>boolean}）  apiProbe（{webgpu:()=>boolean} など将来の API 検出）
   */
  constructor({ canvas = null, options = {}, factories = null, probe = null, preference = null } = {}) {
    super();
    this.canvas = canvas; this.options = options || {};
    this.preference = Array.isArray(preference) && preference.length ? [...preference] : [...DEFAULT_BACKEND_PREFERENCE];
    this._defs = new Map();
    for (const [name, d] of Object.entries(BUILTIN_BACKENDS)) this._defs.set(name, { name, ...d });
    this._factories = new Map();
    this._probes = new Map();
    if (factories) for (const [name, fn] of Object.entries(factories)) if (typeof fn === 'function') this._factories.set(name, fn);
    if (probe) for (const [name, fn] of Object.entries(probe)) if (typeof fn === 'function') this._probes.set(name, fn);
    if (!this._factories.has('webgl2')) this._factories.set('webgl2', (canvas, opts) => new WebGL2Backend(canvas, opts));
    if (!this._factories.has('webgpu')) this._factories.set('webgpu', (canvas, opts) => new WebGPUBackend(canvas, opts));
    if (!this._probes.has('webgl2')) this._probes.set('webgl2', () => defaultWebGL2Probe());
    if (!this._probes.has('webgpu')) this._probes.set('webgpu', () => typeof navigator !== 'undefined' && !!navigator.gpu);
    this.backend = null; this.backendName = null; this.requestedBackend = null; this.fallbackUsed = false; this.fallbackReason = null; this._disposed = false;
  }
  /** 将来のバックエンドを登録する（実装済みなら implemented:true）。 */
  register(name, factory, { implemented = true, description = '', reason = null, probe = null } = {}) {
    if (typeof name !== 'string' || !name) throw new TypeError('BackendManager.register: name が必要です。');
    if (factory !== null && typeof factory !== 'function') throw new TypeError('BackendManager.register: factory は関数か null。');
    this._defs.set(name, { name, implemented: !!implemented, description, reason });
    if (factory) this._factories.set(name, factory);
    if (probe) this._probes.set(name, probe);
    this.emit('register', { name, implemented: !!implemented });
    return this;
  }
  has(name) { return this._defs.has(name); }
  isImplemented(name) { const d = this._defs.get(name); return !!(d && d.implemented); }
  isAvailable(name) {
    const d = this._defs.get(name); if (!d || !d.implemented) return false;
    try { const p = this._probes.get(name); return p ? !!p(this.canvas) : this._factories.has(name); } catch (_) { return false; }
  }
  status(name) {
    const d = this._defs.get(name); if (!d) return null;
    if (!d.implemented) return BACKEND_STATUS.NOT_IMPLEMENTED;
    return this.isAvailable(name) ? BACKEND_STATUS.AVAILABLE : BACKEND_STATUS.UNAVAILABLE;
  }
  list() {
    return Array.from(this._defs.values(), d => ({
      name: d.name, implemented: d.implemented, available: this.isAvailable(d.name), status: this.status(d.name),
      description: d.description, reason: d.reason || null, selected: this.backendName === d.name
    }));
  }
  /**
   * バックエンドを選択して生成する。既に生成済みなら同じものを返す（二重初期化しない）。
   * WebGPU は非同期初期化なので、生成だけして this を返し、完了は backend.initializeAsync() / createAsync() で待つ。
   * @param {{backend?:string, allowFallback?:boolean, preference?:string[]}} o
   */
  create({ backend = 'auto', allowFallback = false, preference = null } = {}) {
    if (this._disposed) throw new MassiveEngineError('BackendManager は破棄済みです。', 'E_DISPOSED');
    const requested = backend || 'auto';
    if (this.backend) {
      if (requested !== 'auto' && requested !== this.requestedBackend) throw new MassiveEngineError('バックエンドは既に ' + this.backendName + ' で初期化済みです。実行中の切り替えはできません。', 'E_BACKEND_STATE');
      return this.backend;
    }
    if (requested !== 'auto' && !this._defs.has(requested)) throw new MassiveEngineError("未知のバックエンド: " + requested + "（auto / webgl2 / webgpu / native）", 'E_BACKEND_INVALID');
    this.requestedBackend = requested;
    // 能力プローブは「問い合わせ」専用。実際の生成ではコンテキストを二重に作らず、生成を試して判定する。
    const tryCreate = name => {
      const factory = this._factories.get(name);
      if (!factory) return { error: new MassiveEngineError('バックエンド ' + name + ' のファクトリが登録されていません。', 'E_BACKEND_UNAVAILABLE') };
      try { return { inst: factory(this.canvas, this.options) }; }
      catch (error) { return { error }; }
    };
    const order = Array.isArray(preference) && preference.length ? preference : this.preference;
    let chosen = null, inst = null, lastError = null;
    const errors = new Map();
    if (requested === 'auto') {
      for (const name of order) {
        if (!this.isImplemented(name)) continue;
        const r = tryCreate(name);
        if (r.inst) { chosen = name; inst = r.inst; break; }
        errors.set(name, r.error); lastError = r.error;
      }
      if (!chosen) {
        // 既定の WebGL2 が使えない場合は従来のエラーコード（E_WEBGL2_UNAVAILABLE）を保つ
        const w2 = errors.get('webgl2');
        if (w2 instanceof MassiveEngineError) throw w2;
        throw new MassiveEngineError('利用可能な描画バックエンドがありません。', 'E_BACKEND_UNAVAILABLE', lastError);
      }
    } else if (!this.isImplemented(requested)) {
      const reason = this._defs.get(requested).reason || requested + ' は未実装です。';
      if (allowFallback) {
        const fbName = order.find(n => n !== requested && this.isImplemented(n)) || 'webgl2';
        const r = tryCreate(fbName);
        if (!r.inst) throw new MassiveEngineError(reason + ' フォールバック先の ' + fbName + ' も利用できません。', 'E_BACKEND_UNAVAILABLE', r.error);
        chosen = fbName; inst = r.inst; this.fallbackUsed = true; this.fallbackReason = reason;
        this.emit('fallback', { requested, used: fbName, reason });
      } else throw new MassiveEngineError(reason + ' 明示的に許可する場合だけ allowFallback:true を指定してください。', 'E_BACKEND_UNAVAILABLE');
    } else {
      const r = tryCreate(requested);
      if (r.inst) { chosen = requested; inst = r.inst; }
      else if (allowFallback) {
        const fbName = order.find(n => n !== requested && this.isImplemented(n)) || 'webgl2';
        const f = tryCreate(fbName);
        if (!f.inst) throw new MassiveEngineError('バックエンド ' + requested + ' も ' + fbName + ' も利用できません。', 'E_BACKEND_UNAVAILABLE', r.error);
        chosen = fbName; inst = f.inst; this.fallbackUsed = true;
        this.fallbackReason = 'バックエンド ' + requested + ' は利用できません: ' + (r.error && r.error.message ? r.error.message : r.error);
        this.emit('fallback', { requested, used: fbName, reason: this.fallbackReason });
      } else if (r.error instanceof MassiveEngineError) throw r.error;
      else throw new MassiveEngineError('バックエンド ' + requested + ' を初期化できません。', 'E_BACKEND_UNAVAILABLE', r.error);
    }
    assertRendererBackend(inst, { name: chosen });
    if (typeof inst.initialize === 'function') inst.initialize({ canvas: this.canvas, options: this.options });
    this.backend = inst; this.backendName = chosen;
    this.emit('backend', { name: chosen, requested, fallback: this.fallbackUsed });
    return inst;
  }
  /**
   * create() して、非同期初期化（WebGPU 等）が完了するまで待つ。
   * 非同期初期化が失敗し allowFallback かつキャンバスがまだ別種コンテキストで
   * 消費されていなければ WebGL2 へフォールバックし、理由を fallbackReason に残す。
   * キャンバス消費後（webgpu コンテキスト取得後）は同一キャンバスで落とせないので
   * 理由つきで例外を投げる（黙って壊れた画面にしない）。
   */
  async createAsync(opts = {}) {
    const inst = this.create(opts);
    if (inst && typeof inst.initializeAsync === 'function' && !inst.ready) {
      try {
        await inst.initializeAsync({ canvas: this.canvas, options: this.options });
      } catch (error) {
        const requested = opts.backend || 'auto';
        const canvasConsumed = !!(inst.gl || (inst.context && typeof inst.context.getCurrentTexture === 'function'));
        if (!opts.allowFallback || requested === 'auto' || canvasConsumed) throw error;
        const order = Array.isArray(opts.preference) && opts.preference.length ? opts.preference : this.preference;
        const fbName = order.find(n => n !== this.backendName && this.isImplemented(n)) || 'webgl2';
        const factory = this._factories.get(fbName);
        let fb = null;
        try { fb = factory(this.canvas, this.options); } catch (_) { fb = null; }
        if (!fb) throw error;
        this.fallbackUsed = true;
        this.fallbackReason = 'バックエンド ' + this.backendName + ' の非同期初期化に失敗: ' + (error && error.message ? error.message : error);
        const failedName = this.backendName;
        if (typeof inst.dispose === 'function') { try { inst.dispose(); } catch (_) { /* 破棄失敗は理由を隠さない */ } }
        assertRendererBackend(fb, { name: fbName });
        if (typeof fb.initialize === 'function') fb.initialize({ canvas: this.canvas, options: this.options });
        this.backend = fb; this.backendName = fbName;
        this.emit('fallback', { requested: failedName, used: fbName, reason: this.fallbackReason });
        this.emit('backend', { name: fbName, requested, fallback: true });
        return fb;
      }
    }
    return inst;
  }
  /** 環境とバックエンドの能力をまとめたレポート。 */
  get capabilities() {
    const env = detectEnvironmentCapabilities({ webgl2: this.isAvailable('webgl2'), backend: this.backendName });
    env.webgpuApi = typeof navigator !== 'undefined' && !!navigator.gpu;
    return { environment: env, backends: this.list(), backend: this.backend ? this.backend.capabilities : null, selected: this.backendName, preference: this.preference.slice(), fallbackUsed: this.fallbackUsed, fallbackReason: this.fallbackReason };
  }
  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    if (this.backend && typeof this.backend.dispose === 'function') this.backend.dispose();
    this.backend = null; this.clearListeners();
  }
}
