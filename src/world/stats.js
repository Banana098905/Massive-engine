/*
 * ストリーミングの性能計測。値を捏造しない: 取得できない指標（GPU 時間・JS ヒープなど）は null と理由を返す。
 * 時間は performance.now()（ミリ秒）。ウィンドウ統計は StatWindow（平均・中央値・P95・P99・最大）。
 */
import { StatWindow } from '../profiler.js';
import { now } from '../util.js';

export class StreamingStats {
  constructor(windowSize = 240) {
    this.windowSize = windowSize;
    this.win = {
      genMs: new StatWindow(windowSize),        // チャンク生成（地形データ）の時間（1 チャンクあたり）
      meshMs: new StatWindow(windowSize),       // メッシュ・配置物の構築時間
      loadMs: new StatWindow(windowSize),       // 1 チャンクの読み込みに使った CPU 時間の合計（生成+メッシュ+配置）
      loadLatencyMs: new StatWindow(windowSize),// キューに入ってから使用可能になるまでの実時間
      unloadMs: new StatWindow(windowSize),     // 解放の時間
      physicsRegMs: new StatWindow(windowSize), // 物理登録の時間
      lodRebuildMs: new StatWindow(windowSize), // LOD 切り替え（再メッシュ）の時間
      updateMs: new StatWindow(windowSize),     // world.update() 1 回の CPU 時間
      uploadMs: new StatWindow(windowSize),     // GPU への事前アップロード（1 チャンク）
      workerRoundTripMs: new StatWindow(windowSize), // Worker へ投入してから結果を受け取るまで
      workerQueueMs: new StatWindow(windowSize),     // Worker に割り当てられるまでの待ち
      frameMs: new StatWindow(windowSize),      // フレーム間隔（update の呼び出し間隔）
      cpuMs: new StatWindow(windowSize)         // ゲームの CPU フレーム時間（Game を使っていれば Game の値）
    };
    this.counters = { chunksLoaded: 0, chunksUnloaded: 0, loadsCancelled: 0, cacheHits: 0, cacheMisses: 0, cacheEvictions: 0, lodSwitches: 0, entitiesMoved: 0, memoryPressureEvents: 0, physicsRegistered: 0, physicsUnregistered: 0, workerChunks: 0, syncChunks: 0, workerFallbacks: 0, originShifts: 0, lodNeighborClamps: 0, loadFailures: 0, staleUnloadsSkipped: 0, longFrames: 0, hitches: 0 };
    this._lastUpdate = 0;
  }
  push(name, v) { const w = this.win[name]; if (w && isFinite(v)) w.push(v); }
  /** update() の呼び出し間隔をフレーム時間として記録。 */
  frame(t = now()) { if (this._lastUpdate) { const d = t - this._lastUpdate; if (d > 0 && d < 5000) { this.win.frameMs.push(d); if (d > 33.4) this.counters.longFrames++; if (d > 100) this.counters.hitches++; } } this._lastUpdate = t; }
  /** 1 つの窓の要約。 */
  summary(name) { return this.win[name].summary(); }
  all() { const o = {}; for (const k of Object.keys(this.win)) o[k] = this.win[k].summary(); return o; }
  /** FPS = 1000 / frameMs（平均）、P95 のフレーム時間は「遅い 5% の境目」。 */
  fps() { const m = this.win.frameMs.mean(); return m > 0 ? 1000 / m : 0; }
  reset() { for (const k of Object.keys(this.win)) this.win[k].clear(); for (const k of Object.keys(this.counters)) this.counters[k] = 0; this._lastUpdate = 0; }
}

/** JS ヒープ（MB）。performance.memory がある環境（Chromium）か Node の process.memoryUsage のみ。無ければ null。 */
export function jsHeapMB() {
  if (typeof performance !== 'undefined' && performance.memory) return performance.memory.usedJSHeapSize / 1048576;
  if (typeof process !== 'undefined' && process.memoryUsage) return process.memoryUsage().heapUsed / 1048576;
  return null;
}
