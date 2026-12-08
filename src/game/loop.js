/*
 * ゲームループ: Update / FixedUpdate / LateUpdate / Render を、描画 FPS と切り離して回す。
 *
 *   フレーム 1 回の流れ（start() 後は requestAnimationFrame、テストでは tick(ms) を手動で呼ぶ）:
 *     1. 実時間 dt を計算し、maxFrameDt で切り詰める（タブ復帰・ブレークポイント停止後の巨大 dt 対策）
 *     2. onFrameStart()
 *     3. （一時停止中でなければ）固定刻みで onFixedUpdate(fixedDt) を 0〜maxSubSteps 回
 *     4. onUpdate(dt) → onLateUpdate(dt)       dt = 実時間 × timeScale
 *     5. onRender(alpha, dt)                    alpha = 次の固定ステップまでの進み具合 0..1（補間用）
 *     6. onFrameEnd()
 *
 *   一時停止（pause）はゲーム内時間だけを止め、描画は続ける（ポーズ画面を描けるように）。
 *   停止（stop）はループそのものを止める。
 *   時間の扱い: Update の dt は可変、FixedUpdate は常に fixedTimeStep（整数ステップ数で進む）。物理は FixedUpdate 側だけで進める。
 */
import { FixedTimestep } from '../timestep.js';
import { RingStat, now as perfNow } from '../util.js';

export class GameLoop {
  /**
   * @param {object} o
   *  fixedTimeStep(1/60) maxSubSteps(8) maxFrameDt(0.1 秒) timeScale(1) targetFps(0=制限なし/vsync) stepBudgetMs(0=無制限)
   *  pauseWhenHidden(true) scheduler({request(cb)->id, cancel(id), now()->ms}。省略時 rAF/performance) document
   *  onFrameStart onFixedUpdate onUpdate onLateUpdate onRender onFrameEnd onPausedFrame onError
   */
  constructor(o = {}) {
    if (!(o.fixedTimeStep === undefined || o.fixedTimeStep > 0)) throw new RangeError('GameLoop: fixedTimeStep は正の数が必要です。');
    this.maxFrameDt = o.maxFrameDt === undefined ? 0.1 : o.maxFrameDt;
    if (!(this.maxFrameDt > 0)) throw new RangeError('GameLoop: maxFrameDt は正の数が必要です。');
    this.timestep = new FixedTimestep({ fixedDt: o.fixedTimeStep || 1 / 60, maxSubSteps: o.maxSubSteps === undefined ? 8 : o.maxSubSteps, maxFrameDt: 1e9, timeScale: o.timeScale === undefined ? 1 : o.timeScale });
    this.targetFps = o.targetFps || 0; this.stepBudgetMs = o.stepBudgetMs || 0; this.pauseWhenHidden = o.pauseWhenHidden !== false;
    this.cb = { frameStart: o.onFrameStart || null, fixed: o.onFixedUpdate || null, update: o.onUpdate || null, late: o.onLateUpdate || null, render: o.onRender || null, frameEnd: o.onFrameEnd || null, paused: o.onPausedFrame || null, error: o.onError || null };
    const sch = o.scheduler || {}; this._request = sch.request || (typeof requestAnimationFrame === 'function' ? cb => requestAnimationFrame(cb) : cb => setTimeout(() => cb(perfNow()), 16));
    this._cancel = sch.cancel || (typeof cancelAnimationFrame === 'function' ? id => cancelAnimationFrame(id) : id => clearTimeout(id)); this._now = sch.now || perfNow;
    this.document = o.document !== undefined ? o.document : (typeof document !== 'undefined' ? document : null);
    this.running = false; this.paused = false; this.hidden = false; this._resumeAfterHidden = false; this._raf = 0; this._last = -1; this._lastFrame = -1; this._started = false; this._disposed = false;
    // ゲーム内時間
    this.time = 0; this.unscaledTime = 0; this.frame = 0; this.dt = 0; this.unscaledDt = 0; this.alpha = 0;
    this.stats = { fps: 0, frameMs: 0, cpuMs: 0, cpuLoad: 0, updateMs: 0, fixedMs: 0, lateMs: 0, renderMs: 0, fixedSteps: 0, clampedFrames: 0, droppedTime: 0, skippedFrames: 0, longestFrameMs: 0, frames: 0, errors: 0 };
    this._frameStat = new RingStat(240); this._cpuStat = new RingStat(240); this._fpsFrames = 0; this._fpsStart = -1;
    this._fixedCb = (fdt, idx) => this._fixedStep(fdt, idx); this._fixedStart = 0; this._fixedElapsed = 0; this._stepIndexInFrame = 0;
    this._onVis = null;
    if (this.pauseWhenHidden && this.document && this.document.addEventListener) { this._onVis = () => this.handleVisibility(!!this.document.hidden); this.document.addEventListener('visibilitychange', this._onVis); }
    this._tickBound = ts => this.tick(ts);
  }
  get fixedTimeStep() { return this.timestep.fixedDt; }
  set fixedTimeStep(v) { if (!(v > 0)) throw new RangeError('fixedTimeStep は正の数'); this.timestep.fixedDt = v; this.timestep.acc = 0; }
  get timeScale() { return this.timestep.timeScale; }
  setTimeScale(v) { if (!(v >= 0) || !isFinite(v)) throw new RangeError('timeScale は 0 以上の有限数が必要です。'); this.timestep.timeScale = v; return this; }
  get maxSubSteps() { return this.timestep.maxSubSteps; }
  set maxSubSteps(v) { this.timestep.maxSubSteps = Math.max(1, v | 0); }
  get fixedSteps() { return this.timestep.steps; }
  /** 固定ステップで進んだシミュレーション時間（秒）= steps × fixedDt。 */
  get fixedTime() { return this.timestep.simTime; }
  setTargetFps(v) { this.targetFps = v > 0 ? v : 0; return this; }

  /* ---------------- ライフサイクル ---------------- */
  start() {
    if (this._disposed || this.running) return this;
    if (this.pauseWhenHidden && this.document && this.document.hidden) { this.hidden = true; this._resumeAfterHidden = true; this._started = true; return this; }
    this.running = true; this._started = true; this._last = -1; this._lastFrame = -1; this._fpsStart = -1; this._fpsFrames = 0; this._raf = this._request(this._tickBound); return this;
  }
  stop() { this._resumeAfterHidden = false; this._halt(); return this; }
  _halt() { this.running = false; if (this._raf) { this._cancel(this._raf); this._raf = 0; } }
  get isRunning() { return this.running; }
  /** ゲーム内時間を止める（描画は続く）。 */
  pause() { this.paused = true; this.timestep.paused = true; return this; }
  /** 再開。停止中の実時間は「経過時間」として加算されない（最初のフレームの dt は通常の 1 フレーム分）。 */
  resume() { this.paused = false; this.timestep.paused = false; return this; }
  /** タブの可視状態が変わったとき（visibilitychange から自動で呼ばれる。テストでは直接呼べる）。 */
  handleVisibility(hidden) {
    if (this._disposed || !this.pauseWhenHidden) return;
    if (hidden) { this.hidden = true; this._resumeAfterHidden = this.running; this._halt(); }
    else { this.hidden = false; if (this._resumeAfterHidden) { this._resumeAfterHidden = false; this.start(); } }
  }
  dispose() { if (this._disposed) return; this._halt(); this._disposed = true; if (this._onVis && this.document) this.document.removeEventListener('visibilitychange', this._onVis); this.cb = {}; }

  /** 一時停止中に 1 フレームぶんだけゲーム内時間を進める（デバッグのコマ送り）。FixedUpdate は 1 ステップ、Update は fixedTimeStep 秒。 */
  stepFrame() {
    if (this._disposed) return this; const f = this.timestep.fixedDt, c = this.cb;
    this._safe(c.frameStart, f); this._fixedStep(f, this.timestep.steps++); this.dt = f; this.time += f; this.frame++;
    this._safe(c.update, f); this._safe(c.late, f); this._safe(c.render, this.timestep.alpha, f); this._safe(c.frameEnd, f); return this;
  }
  _safe(fn, a, b) { if (!fn) return; try { fn(a, b); } catch (e) { this.stats.errors++; if (this.cb.error) this.cb.error(e); else if (typeof console !== 'undefined') console.error('GameLoop error:', e); } }

  /* ---------------- 1 フレーム ---------------- */
  /** rAF のコールバック。ts は DOMHighResTimeStamp（ミリ秒）。テストでは任意の増分で直接呼べる。 */
  tick(ts) {
    if (this._disposed || !this.running) return;
    const st = this.stats; if (!Number.isFinite(ts)) ts = this._now();
    // FPS 制限: 間隔に満たなければこのフレームは処理せず、時間を貯めたまま次を待つ
    if (this.targetFps > 0 && this._lastFrame >= 0) { const interval = 1000 / this.targetFps; if (ts - this._lastFrame < interval - 1) { st.skippedFrames++; this._raf = this._request(this._tickBound); return; } }
    const t0 = this._now(); let raw = this._last < 0 ? 0 : Math.max(0, (ts - this._last) / 1000);
    this._last = ts; this._lastFrame = ts;
    if (raw > this.maxFrameDt) { raw = this.maxFrameDt; st.clampedFrames++; } // 異常に長いフレーム: 物理・ゲーム時間の暴走を防ぐ
    const scaled = raw * this.timestep.timeScale; this.unscaledDt = raw; this.unscaledTime += raw; this.frame++;
    if (this._fpsStart < 0) this._fpsStart = ts; this._fpsFrames++; if (ts - this._fpsStart >= 500) { st.fps = this._fpsFrames * 1000 / (ts - this._fpsStart); this._fpsFrames = 0; this._fpsStart = ts; }
    st.frameMs = raw * 1000; if (this.frame > 2) { this._frameStat.push(st.frameMs); if (st.frameMs > st.longestFrameMs) st.longestFrameMs = st.frameMs; }
    const c = this.cb; this._safe(c.frameStart, raw);
    let tFixed = t0, tUpdate = t0, tLate = t0;
    if (!this.paused) {
      this._fixedElapsed = 0; this._stepIndexInFrame = 0; this._fixedStart = this._now(); const ts2 = this.timestep, dropBefore = ts2.droppedTime;
      st.fixedSteps = ts2.update(raw, this._fixedCb); st.droppedTime = ts2.droppedTime; if (ts2.droppedTime > dropBefore) st.stepsDropped = (st.stepsDropped || 0) + 1;
      this.alpha = ts2.alpha; tFixed = this._now();
      this.dt = scaled; this.time += scaled; this._safe(c.update, scaled); tUpdate = this._now();
      this._safe(c.late, scaled); tLate = this._now();
    } else { this.dt = 0; st.fixedSteps = 0; this._safe(c.paused, raw); tFixed = tUpdate = tLate = this._now(); }
    this._safe(c.render, this.alpha, raw); const t1 = this._now();
    this._safe(c.frameEnd, raw);
    st.fixedMs = tFixed - t0; st.updateMs = tUpdate - tFixed; st.lateMs = tLate - tUpdate; st.renderMs = t1 - tLate; st.cpuMs = t1 - t0;
    const budget = this.targetFps > 0 ? 1000 / this.targetFps : (st.frameMs > 0 ? st.frameMs : 1000 / 60);
    st.cpuLoad = st.cpuMs / budget; st.frames++; if (this.frame > 2) this._cpuStat.push(st.cpuMs);
    if (this.running && !this._disposed) this._raf = this._request(this._tickBound);
  }
  _fixedStep(fdt, idx) {
    this._stepIndexInFrame++;
    const c = this.cb; if (c.fixed) { try { c.fixed(fdt, idx); } catch (e) { this.stats.errors++; if (c.error) c.error(e); else if (typeof console !== 'undefined') console.error('GameLoop fixed error:', e); } }
    // 時間予算: 超えたら残りのステップを捨てる（死のスパイラル防止）
    if (this.stepBudgetMs > 0) {
      const ts = this.timestep, f = ts.fixedDt;
      if (this._now() - this._fixedStart > this.stepBudgetMs && ts.acc - f >= f) { const rest = ts.acc - f, whole = rest - (rest % f); ts.droppedTime += whole; ts.acc = f + (rest % f); }
    }
  }
  /** このフレームで次に実行される固定ステップ数の見込み（キネマティック補間などに使う）。 */
  plannedSteps(rawDt) { const ts = this.timestep; return Math.min(ts.maxSubSteps, Math.floor((ts.acc + Math.min(rawDt, this.maxFrameDt) * ts.timeScale) / ts.fixedDt + 1e-9)); }
  getStats() { const s = Object.assign({}, this.stats); s.frameP95Ms = this._frameStat.percentile(0.95); s.cpuP95Ms = this._cpuStat.percentile(0.95); s.cpuMeanMs = this._cpuStat.mean(); s.time = this.time; s.fixedTime = this.fixedTime; s.timeScale = this.timeScale; s.paused = this.paused; s.running = this.running; return s; }
}
