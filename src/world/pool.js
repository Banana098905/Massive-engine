/*
 * 再利用プール（1.5）。長時間プレイでの GC 負荷とメモリ断片化を減らすための小さな部品。
 *   const pool = new ArrayPool({ maxBytes: 4 * 1048576 });
 *   const a = pool.acquire(Float32Array, 81);   // 同じ型・長さの返却済み配列があれば再利用（中身は不定。必要なら fill する）
 *   pool.release(a);                            // 上限（maxBytes）を超える分は捨てる（= 無制限には増えない）
 *   const objs = new ObjectPool(() => ({...}), o => reset(o), { max: 256 });
 */
export class ArrayPool {
  constructor({ maxBytes = 8 * 1048576 } = {}) { this.maxBytes = maxBytes; this.free = new Map(); this.bytes = 0; this.stats = { acquired: 0, reused: 0, released: 0, dropped: 0 }; }
  acquire(Type, length) {
    this.stats.acquired++; const l = this.free.get(Type.name + ':' + length);
    if (l && l.length) { const a = l.pop(); this.bytes -= a.byteLength; this.stats.reused++; return a; }
    return new Type(length);
  }
  release(a) {
    if (!a || !a.buffer || a.byteLength === 0) return false;
    if (this.bytes + a.byteLength > this.maxBytes) { this.stats.dropped++; return false; }
    const k = a.constructor.name + ':' + a.length; let l = this.free.get(k); if (!l) this.free.set(k, l = []); l.push(a); this.bytes += a.byteLength; this.stats.released++; return true;
  }
  clear() { this.free.clear(); this.bytes = 0; }
}

export class ObjectPool {
  constructor(create, reset = null, { max = 1024 } = {}) { this.create = create; this.reset = reset; this.max = max; this.items = []; this.stats = { created: 0, reused: 0, dropped: 0 }; }
  acquire() { if (this.items.length) { this.stats.reused++; return this.items.pop(); } this.stats.created++; return this.create(); }
  release(o) { if (this.items.length >= this.max) { this.stats.dropped++; return; } if (this.reset) this.reset(o); this.items.push(o); }
  get size() { return this.items.length; }
  clear() { this.items.length = 0; }
}
