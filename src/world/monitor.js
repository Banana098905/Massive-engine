/*
 * メインスレッド負荷監視（1.5）。値は実測のみ（計測できない指標は null）。
 *   const mon = new MainThreadMonitor();
 *   // 毎フレーム: mon.frame();                    … フレーム間隔（rAF の間隔。GPU 時間ではない）
 *   // 処理の区間: mon.begin(); ...; mon.end();    … その区間の CPU 時間（メインスレッドが実際に使った時間）
 *   mon.getStats() → { frameMs:{mean,p95,p99,max}, busyMs:{...}, longFrames, hitches, longTasks }
 * longTasks はブラウザの Long Tasks API（PerformanceObserver 'longtask', 50ms 超）が使えるときだけ数える（無ければ null）。
 */
import { StatWindow } from '../profiler.js';
import { now } from '../util.js';

export class MainThreadMonitor {
  constructor({ windowSize = 600, longFrameMs = 33.4, hitchMs = 100 } = {}) {
    this.frameWin = new StatWindow(windowSize); this.busyWin = new StatWindow(windowSize); this.longFrameMs = longFrameMs; this.hitchMs = hitchMs;
    this.longFrames = 0; this.hitches = 0; this.frames = 0; this._last = 0; this._b = 0; this.longTasks = null; this._obs = null;
    if (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes && PerformanceObserver.supportedEntryTypes.includes('longtask')) {
      this.longTasks = 0; try { this._obs = new PerformanceObserver(l => { this.longTasks += l.getEntries().length; }); this._obs.observe({ entryTypes: ['longtask'] }); } catch (_) { this.longTasks = null; }
    }
  }
  frame(t = now()) { if (this._last) { const d = t - this._last; if (d > 0 && d < 5000) { this.frameWin.push(d); this.frames++; if (d > this.longFrameMs) this.longFrames++; if (d > this.hitchMs) this.hitches++; } } this._last = t; }
  begin() { this._b = now(); }
  end() { const d = now() - this._b; this.busyWin.push(d); return d; }
  getStats() { return { frames: this.frames, frameMs: this.frameWin.summary(), busyMs: this.busyWin.summary(), longFrames: this.longFrames, hitches: this.hitches, longTasks: this.longTasks }; }
  reset() { this.frameWin.clear(); this.busyWin.clear(); this.longFrames = this.hitches = this.frames = 0; this._last = 0; if (this.longTasks !== null) this.longTasks = 0; }
  dispose() { if (this._obs) { this._obs.disconnect(); this._obs = null; } }
}
