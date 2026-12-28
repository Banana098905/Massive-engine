/*
 * 地形生成ワーカープール（1.5）。
 *
 *   const pool = new TerrainWorkerPool({ terrain: {seed:'x'}, workers: 4 });
 *   const task = pool.submit({ cx, cz, chunkSize, cells, steps:[1,2,4,8] }, priority, tag);
 *   // 毎フレーム: task.state が 'done' になったら task.result = { data, lods, genMs, meshMs }
 *
 * 設計
 *  - Worker 数の上限 = workers。1 ワーカーが同時に持つ仕事は 1 件だけ → 優先順位はプール側のキューで決まり、後から付け直せる（reprioritize）。
 *  - 待機中の仕事は cancel() で即座に取り消せる。実行中の仕事は途中で止められない（同期計算のため）ので、結果を捨てる（stats.discarded）。
 *  - 結果は Transferable ArrayBuffer（コピーなし）で戻る。
 *  - 異常終了（onerror / 応答なし timeoutMs）→ そのワーカーを破棄して新しく起動し、仕事は retries 回まで再投入する。
 *    再起動が maxRestarts を超える、または Worker を作れない環境（CSP 等）では pool.disabled = true となり、呼び出し側が同期生成へ切り替える。
 *  - Web Worker が無い環境（Node 22+ の worker_threads は自動で使う）では available=false。
 */
import workerSource from '../generated/terrain-worker-source.js';
import { unpackJobResult } from './terrain-job.js';
import { MassiveEngineError, now } from '../util.js';

const NODE_SHIM = "const {parentPort}=require('node:worker_threads');globalThis.self={postMessage:(m,t)=>parentPort.postMessage(m,t),set onmessage(f){parentPort.on('message',d=>f({data:d}))}};\n";

/** 既定のワーカー生成。ブラウザ: Blob URL の Web Worker / Node: worker_threads。使えなければ null。 */
export function defaultWorkerFactory() {
  if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined' && URL.createObjectURL) {
    return () => { const url = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' })); const w = new Worker(url); w._blobUrl = url; w._free = () => { try { URL.revokeObjectURL(url); } catch (_) { /* 無視 */ } }; return w; };
  }
  const gb = typeof process !== 'undefined' && process.getBuiltinModule;
  const wt = gb ? process.getBuiltinModule('node:worker_threads') : null;
  if (wt && wt.Worker) {
    return () => {
      const nw = new wt.Worker(NODE_SHIM + workerSource, { eval: true }); if (nw.unref) nw.unref();
      const w = { onmessage: null, onerror: null, _dead: false, postMessage: (m, t) => nw.postMessage(m, t), terminate: () => { w._dead = true; nw.terminate(); }, _free() { } };
      nw.on('message', d => { if (!w._dead && w.onmessage) w.onmessage({ data: d }); });
      nw.on('error', e => { if (!w._dead && w.onerror) w.onerror({ message: e && e.message || 'worker error' }); });
      nw.on('exit', code => { if (!w._dead && code !== 0 && w.onerror) w.onerror({ message: 'worker exit ' + code }); });
      return w;
    };
  }
  return null;
}

let TASK_ID = 1;

export class TerrainWorkerPool {
  /**
   * @param {{terrain:(object|undefined), workers:(number|undefined), timeoutMs:(number|undefined), maxRetries:(number|undefined), maxRestarts:(number|undefined), factory:(Function|undefined)}} o
   *  workers(既定: ブラウザ = min(4, hardwareConcurrency-1) 以上 1 / Node = 2)  timeoutMs(15000)  maxRetries(2)  maxRestarts(8)  factory(テスト用: () => Worker 互換)
   */
  constructor(o = {}) {
    this.terrain = o.terrain || {}; this.factory = o.factory === false ? null : (o.factory || defaultWorkerFactory()); // factory:false = Worker なし（テスト用）
    const hc = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 4;
    this.size = Math.max(1, Math.min(16, o.workers | 0 || (typeof navigator !== 'undefined' ? Math.max(1, Math.min(4, hc - 1)) : 2)));
    this.timeoutMs = o.timeoutMs || 15000; this.maxRetries = o.maxRetries === undefined ? 2 : o.maxRetries; this.maxRestarts = o.maxRestarts === undefined ? 8 : o.maxRestarts;
    this.slots = []; this.queue = []; this.disposed = false; this.disabled = !this.factory; this.disabledReason = this.factory ? '' : 'Worker が利用できない環境です。';
    this.stats = { submitted: 0, completed: 0, failed: 0, cancelled: 0, discarded: 0, crashes: 0, restarts: 0, timeouts: 0, retried: 0, peakBusy: 0, workerGenMs: 0, workerMeshMs: 0, roundTripMs: 0, transferredBytes: 0 };
  }
  get available() { return !this.disposed && !this.disabled; }
  get busy() { let n = 0; for (const s of this.slots) if (s.task) n++; return n; }
  get queued() { return this.queue.length; }
  get idle() { return !this.queue.length && this.busy === 0; }

  /** Worker を先に全部起動しておく（最初のフレームで起動コストが出ないように）。起動できなければ無効化される。 */
  prewarm() { while (this.available && this.slots.length < this.size) if (!this._spawn()) break; return this; }
  /** 仕事を投入する。priority は小さいほど先。tag は呼び出し側の目印（reprioritize で使う）。 */
  submit(job, priority = 0, tag = null) {
    if (!this.available) throw new MassiveEngineError('TerrainWorkerPool: ' + (this.disabledReason || '利用できません'), 'E_WORKER_UNAVAILABLE');
    const t = { id: TASK_ID++, job, priority, tag, state: 'queued', result: null, error: null, retries: 0, submittedAt: now(), startedAt: 0, doneAt: 0, workerId: -1 };
    this._insert(t); this.stats.submitted++; this._pump(); return t;
  }
  _insert(t) { const q = this.queue; let i = q.length; while (i > 0 && q[i - 1].priority > t.priority) i--; q.splice(i, 0, t); } // 優先度順（同じ優先度は投入順）
  /** 待機中なら取り消し、実行中なら結果を捨てる。 */
  cancel(t) {
    if (!t || t.state === 'done' || t.state === 'failed' || t.state === 'cancelled') return false;
    const q = this.queue.indexOf(t); if (q >= 0) this.queue.splice(q, 1);
    else { for (const s of this.slots) if (s.task === t) { s.task = null; s.discard = true; this.stats.discarded++; } } // 実行中: ワーカーは計算を続けるが結果は無視（次の結果で解除）
    t.state = 'cancelled'; this.stats.cancelled++; this._pump(); return true;
  }
  reprioritize(fn) { for (const t of this.queue) t.priority = fn(t); this.queue.sort((a, b) => a.priority - b.priority); }

  _spawn() {
    if (this.slots.length >= this.size || this.disabled) return null;
    const slot = { w: null, task: null, discard: false, id: this.slots.length, inc: 0, ready: false };
    try { this._start(slot); } catch (e) { this._disable('Worker を起動できません: ' + (e && e.message || e)); return null; }
    this.slots.push(slot); return slot;
  }
  _start(slot) {
    const inc = ++slot.inc, w = this.factory(); slot.w = w; slot.discard = false;
    w.onmessage = e => { if (slot.inc === inc) this._onMessage(slot, e.data); };
    w.onerror = e => { if (slot.inc === inc) this._onCrash(slot, e && e.message || 'worker error'); };
    w.postMessage({ type: 'init', terrain: this.terrain });
  }
  _pump() {
    if (this.disposed) return;
    while (this.queue.length && !this.disabled) {
      let slot = null; for (const s of this.slots) if (!s.task && !s.discard && s.w) { slot = s; break; }
      if (!slot) slot = this._spawn();
      if (!slot) break;
      const t = this.queue.shift(); t.state = 'running'; t.startedAt = now(); t.workerId = slot.id; slot.task = t;
      try { slot.w.postMessage({ type: 'gen', id: t.id, job: t.job, terrain: this.terrain }); } catch (e) { this._onCrash(slot, 'postMessage 失敗: ' + (e && e.message || e)); continue; }
      const b = this.busy; if (b > this.stats.peakBusy) this.stats.peakBusy = b;
    }
    // 破棄待ち（結果を捨てる予定）のワーカーしか空いていない場合は、そのワーカーの結果待ち → 結果到着後に再度 _pump される
  }
  _onMessage(slot, m) {
    if (m.type === 'ready') return;
    if (slot.discard && (!slot.task)) { slot.discard = false; this._pump(); return; } // 取り消された仕事の結果（捨てる）
    const t = slot.task; if (!t || m.id !== t.id) { return; }
    slot.task = null;
    if (m.type === 'fail') { this._fail(t, new MassiveEngineError('ワーカーの地形生成が失敗: ' + m.message, 'E_WORKER_JOB')); this._pump(); return; }
    if (m.type === 'result') {
      try {
        const r = unpackJobResult(m); t.result = r; t.state = 'done'; t.doneAt = now(); const st = this.stats;
        st.completed++; st.workerGenMs += m.genMs; st.workerMeshMs += m.meshMs; st.roundTripMs += t.doneAt - t.startedAt; st.transferredBytes += m.heights.byteLength + m.normals.byteLength + m.colors.byteLength;
      } catch (e) { this._requeueOrFail(t, e); }
    }
    this._pump();
  }
  _onCrash(slot, msg) {
    const t = slot.task; slot.task = null; this.stats.crashes++;
    try { slot.w.terminate(); if (slot.w._free) slot.w._free(); } catch (_) { /* 無視 */ }
    slot.w = null; slot.discard = false;
    if (this.disposed) return;
    this.stats.restarts++;
    if (this.stats.restarts > this.maxRestarts) { this._disable('Worker が繰り返し異常終了したため無効化しました（' + msg + '）'); if (t) this._fail(t, new MassiveEngineError(this.disabledReason, 'E_WORKER_DISABLED')); return; }
    try { this._start(slot); } catch (e) { const i = this.slots.indexOf(slot); if (i >= 0) this.slots.splice(i, 1); this._disable('Worker を再起動できません: ' + (e && e.message || e)); if (t) this._fail(t, new MassiveEngineError(this.disabledReason, 'E_WORKER_DISABLED')); return; }
    if (t) this._requeueOrFail(t, new MassiveEngineError('ワーカーが異常終了: ' + msg, 'E_WORKER'));
    this._pump();
  }
  _requeueOrFail(t, err) {
    if (t.retries < this.maxRetries && !this.disabled) { t.retries++; this.stats.retried++; t.state = 'queued'; t.priority -= 1000; this._insert(t); } else this._fail(t, err);
  }
  _fail(t, err) { t.state = 'failed'; t.error = err; t.doneAt = now(); this.stats.failed++; }
  _disable(reason) {
    this.disabled = true; this.disabledReason = reason;
    for (const t of this.queue.splice(0)) this._fail(t, new MassiveEngineError(reason, 'E_WORKER_DISABLED'));
    for (const s of this.slots) { if (s.task) { this._fail(s.task, new MassiveEngineError(reason, 'E_WORKER_DISABLED')); s.task = null; } if (s.w) { try { s.w.terminate(); } catch (_) { /* 無視 */ } s.w = null; } }
  }
  /** 毎フレーム呼ぶ: 応答のないワーカーをタイムアウトとして扱う。 */
  tick(t = now()) {
    for (const s of this.slots) if (s.task && t - s.task.startedAt > this.timeoutMs) { this.stats.timeouts++; this._onCrash(s, '応答なし（' + this.timeoutMs + 'ms）'); }
  }
  /** テスト用: ワーカー i を未捕捉例外で異常終了させる。 */
  debugCrash(i = 0) { const s = this.slots[i]; if (s && s.w) s.w.postMessage({ type: '__test_crash' }); }
  /** テスト用: ワーカー i を応答なしにする。 */
  debugHang(i = 0) { const s = this.slots[i]; if (s && s.w) s.w.postMessage({ type: '__test_hang' }); }
  /** 同期で結果を得たい（flush など）とき、待機中・実行中の仕事をすべて取り消す。 */
  cancelAll() { for (const t of this.queue.slice()) this.cancel(t); for (const s of this.slots) if (s.task) this.cancel(s.task); }
  dispose() {
    if (this.disposed) return; this.disposed = true;
    for (const t of this.queue.splice(0)) { t.state = 'cancelled'; }
    for (const s of this.slots) { if (s.task) s.task.state = 'cancelled'; s.task = null; if (s.w) { try { s.w.terminate(); if (s.w._free) s.w._free(); } catch (_) { /* 無視 */ } s.w = null; } }
    this.slots.length = 0;
  }
}
