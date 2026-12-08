/*
 * メモリ管理: 生成済みチャンクデータの LRU キャッシュと、使用量の段階的な解放ポリシー。
 *
 * ChunkCache  : 解放済みのチャンクの「CPU 側データ」（高さ・法線・色・配置物）を最大 maxEntries / maxBytes まで保持。
 *               再び読み込むときは生成をスキップできる（GPU 資源は解放済みなので、メッシュだけ作り直す）。
 * MemoryBudget: 使用量 / 上限 の比（ratio）から段階を決める。
 *   stage 0: ratio < 0.70                     通常
 *   stage 1: 0.70 <= ratio < 0.85  キャッシュを縮小（常駐していないデータから捨てる）
 *   stage 2: 0.85 <= ratio < 1.00  遠方チャンクの LOD を粗く固定し、配置物（木・岩）の GPU バッファを遠方から解放
 *   stage 3: ratio >= 1.00         読み込み半径を縮めて、いちばん遠いチャンクから解放（最小半径 minRadius までは守る）
 * 上限は「ストリーミングが管理する資源の見積り」（CPU データ + 見積り GPU バイト）。ブラウザ全体のメモリではない。
 */
export class ChunkCache {
  constructor({ maxEntries = 64, maxBytes = 64 * 1048576 } = {}) { this.map = new Map(); this.maxEntries = maxEntries; this.maxBytes = maxBytes; this.bytes = 0; this.hits = 0; this.misses = 0; this.evictions = 0; }
  get size() { return this.map.size; }
  has(key) { return this.map.has(key); }
  get(key) { const e = this.map.get(key); if (!e) { this.misses++; return null; } this.map.delete(key); this.map.set(key, e); this.hits++; return e.data; } // 最近使った順に並べ替える
  peek(key) { const e = this.map.get(key); return e ? e.data : null; }
  put(key, data) { const old = this.map.get(key); if (old) { this.bytes -= old.bytes; this.map.delete(key); } const bytes = data.byteSize || 0; this.map.set(key, { data, bytes }); this.bytes += bytes; this._trim(); }
  delete(key) { const e = this.map.get(key); if (!e) return false; this.bytes -= e.bytes; this.map.delete(key); return true; }
  /** isResident(key) が true のものは捨てない（読み込み中・常駐中のデータ）。 */
  _trim(isResident = null) { for (const [k, e] of this.map) { if (this.map.size <= this.maxEntries && this.bytes <= this.maxBytes) break; if (isResident && isResident(k)) continue; this.map.delete(k); this.bytes -= e.bytes; this.evictions++; } }
  trimTo(entries, isResident = null) { const m = this.maxEntries; this.maxEntries = Math.max(0, entries); this._trim(isResident); this.maxEntries = m; }
  clear() { this.map.clear(); this.bytes = 0; }
}

export class MemoryBudget {
  constructor({ limitBytes = 256 * 1048576, stage1 = 0.70, stage2 = 0.85, stage3 = 1.0, margin = 0.08 } = {}) { this.limitBytes = limitBytes; this.t = [stage1, stage2, stage3]; this.margin = margin; this.stage = 0; this.ratio = 0; this.peakRatio = 0; }
  /** 使用量から段階を更新して返す。上がるときは即時、下がるときは 1 段ずつ・境界より margin 下回ってから（ちらつき防止）。 */
  evaluate(usedBytes) {
    const r = this.ratio = usedBytes / this.limitBytes; if (r > this.peakRatio) this.peakRatio = r;
    let s = this.stage; while (s < 3 && r >= this.t[s]) s++;
    if (s === this.stage && s > 0 && r < this.t[s - 1] - this.margin) s--;
    const changed = s !== this.stage; this.stage = s; return { stage: s, ratio: r, changed };
  }
}
