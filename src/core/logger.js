/*
 * ロガー。レベルで絞り込み、スコープ付きの子ロガーを作れる。
 * 既定の出力は console（debug/info → log、warn → warn、error → error）。sink で差し替え可能。
 * history は直近 maxHistory 件だけを保持する（既定 200）。
 */
export const LOG_LEVELS = Object.freeze({ debug: 10, info: 20, warn: 30, error: 40, silent: 100 });

export class Logger {
  /**
   * @param {object} o
   *  level ('debug'|'info'|'warn'|'error'|'silent', 既定 'warn')  sink ((entry) => void)  scope (string)
   *  timestamps (bool)  maxHistory (number)
   */
  constructor(o = {}) {
    this.level = o.level || 'warn';
    if (!(this.level in LOG_LEVELS)) throw new RangeError('Logger: level は ' + Object.keys(LOG_LEVELS).join('/') + ' のいずれか。');
    this.sink = typeof o.sink === 'function' ? o.sink : null;
    this.scope = o.scope || '';
    this.timestamps = !!o.timestamps;
    this.maxHistory = Math.max(0, o.maxHistory === undefined ? 200 : o.maxHistory | 0);
    this.history = [];
  }
  setLevel(level) { if (!(level in LOG_LEVELS)) throw new RangeError('Logger: 未知のレベル ' + level); this.level = level; return this; }
  enabled(level) { return LOG_LEVELS[level] >= LOG_LEVELS[this.level] && this.level !== 'silent'; }
  _write(level, message, data) {
    if (!this.enabled(level)) return false;
    const entry = { level, message: String(message), data, scope: this.scope, time: Date.now() };
    if (this.maxHistory > 0) { this.history.push(entry); if (this.history.length > this.maxHistory) this.history.shift(); }
    if (this.sink) this.sink(entry);
    else if (typeof console !== 'undefined') {
      const prefix = (this.scope ? '[' + this.scope + '] ' : '') + (this.timestamps ? new Date(entry.time).toISOString() + ' ' : '');
      const out = data === undefined ? [prefix + entry.message] : [prefix + entry.message, data];
      if (level === 'error') console.error(...out); else if (level === 'warn') console.warn(...out); else console.log(...out);
    }
    return true;
  }
  debug(m, d) { return this._write('debug', m, d); }
  info(m, d) { return this._write('info', m, d); }
  warn(m, d) { return this._write('warn', m, d); }
  error(m, d) { return this._write('error', m, d); }
  /** スコープを継承した子ロガー。level/sink は上書きできる。 */
  child(scope, o = {}) { return new Logger({ level: o.level || this.level, sink: o.sink || this.sink, scope: this.scope ? this.scope + ':' + scope : scope, timestamps: o.timestamps === undefined ? this.timestamps : o.timestamps, maxHistory: o.maxHistory === undefined ? this.maxHistory : o.maxHistory }); }
  clearHistory() { this.history.length = 0; return this; }
}
