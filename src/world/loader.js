/*
 * チャンク読み込みスケジューラ（非同期・時間予算つき・優先順位つき・キャンセル可能）。
 *
 * 1 チャンクの読み込みは「ジェネレータ関数」で、yield のたびに 1 ステップが終わる（生成 → メッシュ → 配置物 …）。
 * スケジューラは 1 フレームあたり budgetMs ミリ秒だけステップを実行し、残りは次のフレームへ回す。
 * 大量のチャンクを一度に要求してもメインスレッドは budgetMs（+ 1 ステップぶん）以上は止まらない。
 *
 *  - maxConcurrent: 同時に「読み込み中」にできるチャンク数（残りは優先順位順にキューで待つ）
 *  - priority: 小さいほど先（距離 - 進行方向ボーナス）。reprioritize() でキューを並べ替える
 *  - cancel(chunk): 待機中ならキューから外す／読み込み中ならジェネレータを return() して finally を実行（途中の資源は後始末される）
 *
 * 1.5: yield { wait: () => boolean } で「Worker の結果待ち」を表せる（待機中のジョブは CPU を使わず、他のジョブが進む）。
 */
import { now } from '../util.js';

export class ChunkScheduler {
  constructor({ budgetMs = 4, maxConcurrent = 4 } = {}) {
    this.budgetMs = budgetMs; this.maxConcurrent = Math.max(1, maxConcurrent | 0);
    this.queue = []; this.active = []; this._rr = 0; this.stats = { started: 0, completed: 0, cancelled: 0, failed: 0, stepsRun: 0, peakActive: 0, lastRunMs: 0, lastSteps: 0, budgetOverrunMs: 0, waitSkips: 0 };
  }
  get queued() { return this.queue.length; }
  get loading() { return this.active.length; }
  get idle() { return !this.queue.length && !this.active.length; }
  /** 実行中ジョブの待機（wait）をすべて解除する（flush などで同期生成へ切り替えるとき）。 */
  releaseWaits() { for (const e of this.active) e.wait = null; }
  /** @param {object} chunk @param {number} priority @param {() => Generator} make  読み込み処理（ジェネレータ関数） @param {{onDone, onCancel, onError}} cb */
  enqueue(chunk, priority, make, cb = {}) { const e = { chunk, priority, make, cb, gen: null, startedAt: 0, cancelled: false }; chunk._job = e; this.queue.push(e); return e; }
  /** priorityOf(chunk) → number で全待機ジョブの優先度を付け直して並べ替える。 */
  reprioritize(priorityOf) { for (const e of this.queue) e.priority = priorityOf(e.chunk); this.queue.sort((a, b) => a.priority - b.priority); }
  /** 待機中・読み込み中のジョブを取り消す。取り消せたら true。 */
  cancel(chunk) {
    const e = chunk._job; if (!e) return false;
    const q = this.queue.indexOf(e); if (q >= 0) { this.queue.splice(q, 1); chunk._job = null; this.stats.cancelled++; if (e.cb.onCancel) e.cb.onCancel(chunk, false); return true; }
    const a = this.active.indexOf(e); if (a >= 0) {
      this.active.splice(a, 1); e.cancelled = true; try { e.gen.return(); } catch (err) { /* finally 内の例外は握りつぶさず報告 */ if (e.cb.onError) e.cb.onError(chunk, err); }
      chunk._job = null; this.stats.cancelled++; if (e.cb.onCancel) e.cb.onCancel(chunk, true); return true;
    }
    return false;
  }
  /**
   * 時間予算つきで進める。budgetMs が Infinity なら全部終わるまで（テスト・ロード画面用）。最低 1 ステップは必ず進む（飢餓防止）。
   * @returns {number} 実行したステップ数
   */
  run(budgetMs = this.budgetMs) {
    const t0 = now(); let steps = 0;
    const fill = () => { while (this.active.length < this.maxConcurrent && this.queue.length) { const e = this.queue.shift(); e.gen = e.make(); e.startedAt = now(); this.active.push(e); this.stats.started++; if (this.active.length > this.stats.peakActive) this.stats.peakActive = this.active.length; } };
    fill();
    while (this.active.length) {
      if (steps > 0 && now() - t0 >= budgetMs) break;
      // 1.5: ジェネレータが `yield { wait: () => boolean }` を返したら、wait() が true になるまでそのジョブは飛ばす（Worker の結果待ち。CPU を使わない）
      let e = null; for (let k = 0, n = this.active.length; k < n; k++) { this._rr = (this._rr + 1) % this.active.length; const c = this.active[this._rr]; if (c.wait) { if (c.wait()) c.wait = null; else { this.stats.waitSkips++; continue; } } e = c; break; }
      if (!e) break; // 全ジョブが待機中
      let r; try { r = e.gen.next(); } catch (err) { this._finish(e); this.stats.failed++; if (e.cb.onError) e.cb.onError(e.chunk, err); fill(); steps++; continue; }
      steps++; this.stats.stepsRun++; if (!r.done && r.value && typeof r.value.wait === 'function') e.wait = r.value.wait;
      if (r.done) { this._finish(e); this.stats.completed++; if (e.cb.onDone) e.cb.onDone(e.chunk, now() - e.startedAt); fill(); }
    }
    const el = now() - t0; this.stats.lastRunMs = el; this.stats.lastSteps = steps; if (isFinite(budgetMs) && el > budgetMs) this.stats.budgetOverrunMs = Math.max(this.stats.budgetOverrunMs, el - budgetMs);
    return steps;
  }
  _finish(e) { const a = this.active.indexOf(e); if (a >= 0) this.active.splice(a, 1); e.chunk._job = null; }
}
