/*
 * 設定ストア。既定値・実行時の上書き・変更通知・スキーマ検証を持つ。
 * freeze() 後は set できない（スタートアップ後に設定を固定したいとき）。
 *
 *   const cfg = new Config({ shadows: true, renderScale: 1 });
 *   cfg.set('renderScale', 0.75);
 *   cfg.onChange('renderScale', (v, old) => ...);
 *   cfg.validate({ renderScale: { type: 'number', min: 0.25, max: 2 } });
 */
import { MassiveEngineError } from '../util.js';

export class Config {
  constructor(defaults = {}) {
    if (defaults === null || typeof defaults !== 'object') throw new TypeError('Config: defaults はオブジェクトが必要です。');
    this._defaults = Object.assign(Object.create(null), defaults);
    this._values = new Map();
    this._listeners = new Map();
    this._frozen = false;
  }
  has(key) { return this._values.has(key) || Object.prototype.hasOwnProperty.call(this._defaults, key); }
  /** 現在値（未設定なら既定値）。 */
  get(key, fallback) {
    if (this._values.has(key)) return this._values.get(key);
    if (Object.prototype.hasOwnProperty.call(this._defaults, key)) return this._defaults[key];
    return fallback;
  }
  /** 全キーの現在値を平坦なオブジェクトで返す。 */
  snapshot() {
    const out = Object.assign({}, this._defaults);
    for (const [k, v] of this._values) out[k] = v;
    return out;
  }
  set(key, value) {
    if (typeof key !== 'string' || !key) throw new TypeError('Config: key は空でない文字列が必要です。');
    if (this._frozen) throw new MassiveEngineError('Config は freeze() 済みのため変更できません: ' + key, 'E_CONFIG_FROZEN');
    const old = this.get(key), had = this.has(key);
    if (had && Object.is(old, value)) return this;
    this._values.set(key, value);
    const a = this._listeners.get(key); if (a) for (const fn of a.slice()) fn(value, old, key);
    const any = this._listeners.get('*'); if (any) for (const fn of any.slice()) fn(value, old, key);
    return this;
  }
  update(values = {}) { for (const k of Object.keys(values)) this.set(k, values[k]); return this; }
  delete(key) { const had = this._values.delete(key); if (had) { const a = this._listeners.get(key); if (a) for (const fn of a.slice()) fn(this.get(key), undefined, key); } return had; }
  reset(key) { if (key === undefined) { this._values.clear(); return this; } return this.delete(key); }
  /** 変更監視。戻り値で解除。key に '*' を渡すと全変更。 */
  onChange(key, fn) {
    if (typeof fn !== 'function') throw new TypeError('Config.onChange: 関数が必要です。');
    let a = this._listeners.get(key); if (!a) this._listeners.set(key, (a = [])); a.push(fn);
    return () => { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); };
  }
  freeze() { this._frozen = true; return this; }
  unfreeze() { this._frozen = false; return this; }
  get frozen() { return this._frozen; }
  /**
   * スキーマ検証。schema: { key: { type:'number'|'string'|'boolean'|'object'|'array'|'function', required, min, max, oneOf, default, validate(v) } }
   * default は未設定キーにだけ適用する。問題があれば全件を errors にまとめて MassiveEngineError(E_CONFIG_INVALID)。
   */
  validate(schema = {}) {
    const errors = [];
    for (const key of Object.keys(schema)) {
      const rule = schema[key] || {};
      if (rule.default !== undefined && !this.has(key)) this.set(key, rule.default);
      const v = this.get(key);
      if (v === undefined) { if (rule.required) errors.push(key + ': 必須です'); continue; }
      if (rule.type) {
        const t = Array.isArray(v) ? 'array' : typeof v;
        const ok = rule.type === 'array' ? Array.isArray(v) : t === rule.type;
        if (!ok) { errors.push(key + ': ' + rule.type + ' が必要（実際 ' + t + '）'); continue; }
      }
      if (rule.min !== undefined && v < rule.min) errors.push(key + ': ' + rule.min + ' 以上が必要（実際 ' + v + '）');
      if (rule.max !== undefined && v > rule.max) errors.push(key + ': ' + rule.max + ' 以下が必要（実際 ' + v + '）');
      if (rule.oneOf && !rule.oneOf.includes(v)) errors.push(key + ': ' + rule.oneOf.join('/') + ' のいずれかが必要（実際 ' + v + '）');
      if (typeof rule.validate === 'function') { const r = rule.validate(v); if (r !== true && r !== undefined) errors.push(key + ': ' + (typeof r === 'string' ? r : 'カスタム検証に失敗')); }
    }
    if (errors.length) throw new MassiveEngineError('設定が不正です: ' + errors.join('; '), 'E_CONFIG_INVALID');
    return this;
  }
}
