/*
 * バックエンド非依存の GPU リソース記述子。
 *
 * 実際の GPU ハンドルを作るのは各バックエンド（現在は WebGL2Backend）で、ここでは
 * 「ハンドル + 解放処理 + サイズ + 状態」を共通に持ち、ResourceRegistry で一括解放する。
 * WebGL2 固有の gl.delete* はバックエンドが release コールバックとして渡す。
 *
 *   const buf = backend.createBuffer({ data: new Float32Array([...]) });
 *   buf.dispose();                    // 冪等
 *   backend._registry.disposeAll();   // 残りをまとめて解放
 */

let _resourceId = 1;

export class BackendResource {
  /**
   * @param {string} kind 'buffer'|'texture'|'shader'|'program'|'renderTarget' など
   * @param {any} handle ネイティブハンドル（WebGLBuffer 等）
   * @param {{release?:Function, bytes?:number, backend?:object, [k:string]:any}} info
   */
  constructor(kind, handle, info = {}) {
    this.id = _resourceId++;
    this.kind = kind;
    this.handle = handle;
    this.backend = info.backend || null;
    this.bytes = info.bytes || 0;
    this.disposed = false;
    this.lost = false; this.lostReason = null;
    this._release = typeof info.release === 'function' ? info.release : null;
    this._registry = null;
    this.info = info;
  }
  get alive() { return !this.disposed; }
  /** コンテキスト喪失などで GPU ハンドルが無効になった（CPU 側データが無いので自動復元不可）。 */
  get valid() { return !this.disposed && !this.lost; }
  markLost(reason = 'context lost') { if (!this.disposed) { this.lost = true; this.lostReason = reason; } return this; }
  /** 冪等。2 回目以降は false。 */
  dispose() {
    if (this.disposed) return false;
    this.disposed = true;
    try { if (this._release) this._release(this); }
    finally { const reg = this._registry || (this.backend && this.backend._registry); if (reg) reg.remove(this); }
    return true;
  }
  get statistics() { return { id: this.id, kind: this.kind, bytes: this.bytes, disposed: this.disposed }; }
}

export class BufferResource extends BackendResource { constructor(handle, info = {}) { super('buffer', handle, info); } }
export class TextureResource extends BackendResource { constructor(handle, info = {}) { super('texture', handle, info); } }
export class ShaderResource extends BackendResource { constructor(handle, info = {}) { super(info.kind || 'shader', handle, info); } }
export class RenderTargetResource extends BackendResource { constructor(handle, info = {}) { super('renderTarget', handle, info); } }

/** 生存リソースを追跡し、まとめて解放する。 */
export class ResourceRegistry {
  constructor() { this.items = new Set(); this.disposedCount = 0; this.createdCount = 0; }
  add(r) { if (!r || typeof r.dispose !== 'function') throw new TypeError('ResourceRegistry.add: dispose() を持つリソースが必要です。'); this.items.add(r); if (!r._registry) r._registry = this; this.createdCount++; return r; }
  remove(r) { if (this.items.delete(r)) { this.disposedCount++; return true; } return false; }
  has(r) { return this.items.has(r); }
  get size() { return this.items.size; }
  get bytes() { let b = 0; for (const r of this.items) b += r.bytes || 0; return b; }
  /** 全リソースを解放し、解放した数を返す。 */
  disposeAll() { const items = Array.from(this.items); for (const r of items) r.dispose(); this.items.clear(); return items.length; }
  /** コンテキスト喪失時: ハンドルを無効として印を付ける（CPU 側データが無いので再生成はできない）。 */
  markLost(reason = 'context lost') { let n = 0; for (const r of this.items) if (r.markLost) { r.markLost(reason); n++; } return n; }
  stats() { return { alive: this.items.size, created: this.createdCount, disposed: this.disposedCount, bytes: this.bytes }; }
}
