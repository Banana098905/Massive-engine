/*
 * GPU Compute Core（バックエンド非依存の記述子）。
 *
 * GPU ハンドルを作るのは各バックエンド（現在は WebGPU のみ）。ここでは
 * 「パイプライン + バインドグループ + ストレージバッファ」を共通の契約で扱う。
 * WebGL2 は GPU Compute に対応しないため、バックエンド側が E_BACKEND_UNSUPPORTED を投げる
 * （CPU 実装で代用して GPU Compute と偽ることはしない）。
 *
 *   const storage = backend.createStorageBuffer({ data: new Uint32Array([1, 2, 3]) });
 *   const pipeline = await backend.createComputePipeline({ code: wgsl, entryPoint: 'main' });
 *   const bg = pipeline.createBindGroup([{ binding: 0, resource: storage }]);
 *   pipeline.dispatch({ bindGroups: [bg], workgroups: [1, 1, 1] });
 *   const bytes = await storage.read();          // 非同期 readback
 *   storage.dispose();
 */
import { MassiveEngineError } from '../util.js';

export const COMPUTE_DEFAULT_ENTRY_POINT = 'main';
export const COMPUTE_DEFAULT_WORKGROUP_SIZE = Object.freeze([64, 1, 1]);

/** WGSL の `@workgroup_size(x, y, z)` を読み取る（数値リテラルのみ・無ければ null）。 */
export function parseWorkgroupSize(code) {
  if (typeof code !== 'string') return null;
  const m = /@workgroup_size\s*\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?(?:,\s*(\d+)\s*)?\)/.exec(code);
  if (!m) return null;
  return [Number(m[1]), Number(m[2] || 1), Number(m[3] || 1)];
}

/** number | [x,y,z] を検証済みの [x,y,z] に正規化する。 */
export function normalizeWorkgroupSize(size, { name = 'workgroupSize' } = {}) {
  if (size === null || size === undefined) return null;
  const v = typeof size === 'number' ? [size, 1, 1] : Array.from(size);
  if (v.length < 1 || v.length > 3) throw new RangeError(name + ': 要素数は 1〜3（x, y, z）です。');
  const out = [v[0], v[1] === undefined ? 1 : v[1], v[2] === undefined ? 1 : v[2]];
  for (let i = 0; i < 3; i++) if (!Number.isInteger(out[i]) || out[i] < 1) throw new RangeError(name + ': 各要素は 1 以上の整数が必要です。');
  return out;
}

/** 文字列の FNV-1a 32bit ハッシュ（パイプラインキャッシュのキー用）。 */
export function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** デスクリプタの共通検証（バックエンド非依存）。 */
export function validateComputeDescriptor({ code, entryPoint = COMPUTE_DEFAULT_ENTRY_POINT } = {}) {
  if (typeof code !== 'string' || !code.trim()) throw new TypeError('createComputePipeline: WGSL の code 文字列が必要です。');
  if (typeof entryPoint !== 'string' || !entryPoint.trim()) throw new TypeError('createComputePipeline: entryPoint は空でない文字列が必要です。');
  return true;
}

/** パイプラインが共有する GPU 側エントリ。複数の ComputePipeline ラッパーが参照する。 */
export class ComputePipelineEntry {
  constructor(backend, key, handle, info = {}) {
    this.backend = backend;
    this.key = key;
    this.handle = handle;
    this.layout = info.layout || null;
    this.code = info.code || '';
    this.entryPoint = info.entryPoint || COMPUTE_DEFAULT_ENTRY_POINT;
    this.workgroupSize = info.workgroupSize || COMPUTE_DEFAULT_WORKGROUP_SIZE;
    this.constants = info.constants || null;
    this.refs = 1;
    this.disposed = false;
  }
}

/** コンピュートパイプラインの公開ラッパー。dispose() は参照カウントを減らす。 */
export class ComputePipeline {
  constructor(backend, entry) {
    this.backend = backend;
    this._entry = entry;
    this.entryPoint = entry.entryPoint;
    this.workgroupSize = entry.workgroupSize.slice();
    this.constants = entry.constants;
    this.disposed = false;
    this._bindGroups = new Set();
    this.stats = { dispatches: 0, invocations: 0 };
  }
  get handle() { return this._entry.handle; }
  get key() { return this._entry.key; }
  get valid() { return !this.disposed && !this._entry.disposed && !this.backend.lost && !this.backend.disposed; }
  get bindGroupCount() { return this._bindGroups.size; }

  /** ストレージバッファ等からバインドグループを作る。entries: [{ binding, resource, offset?, size? }] */
  createBindGroup(entries, options = {}) {
    if (this.disposed) throw new MassiveEngineError('ComputePipeline は破棄済みです。', 'E_DISPOSED');
    return this.backend.createComputeBindGroup(this, entries, options);
  }

  /** dispatch({ x, y, z, bindGroups }) または dispatch(x, y, z, bindGroups)。 */
  dispatch(options = {}, y = 1, z = 1, bindGroups = []) {
    if (this.disposed) throw new MassiveEngineError('ComputePipeline は破棄済みです。', 'E_DISPOSED');
    if (typeof options === 'object' && options !== null) return this.backend.dispatchCompute(this, options);
    return this.backend.dispatchCompute(this, { workgroups: [options, y, z], bindGroups });
  }

  /** 要素数から workgroup 数を計算して dispatch する（x 次元のみ。divisor は 1 要素あたりの処理数）。 */
  dispatchFor(elementCount, { bindGroups = [], divisor = 1, y = 1, z = 1 } = {}) {
    if (!Number.isInteger(elementCount) || elementCount < 0) throw new RangeError('dispatchFor: elementCount は 0 以上の整数が必要です。');
    if (!Number.isInteger(divisor) || divisor < 1) throw new RangeError('dispatchFor: divisor は 1 以上の整数が必要です。');
    const perGroup = this.workgroupSize[0] * this.workgroupSize[1] * this.workgroupSize[2] * divisor;
    const x = Math.max(1, Math.ceil(elementCount / perGroup));
    return this.dispatch({ workgroups: [x, y, z], bindGroups });
  }

  /** 冪等。同一パイプラインを共有する他ラッパーが残っている間は GPU パイプラインを保持する。 */
  dispose() {
    if (this.disposed) return false;
    this.disposed = true;
    for (const bg of Array.from(this._bindGroups)) bg.dispose();
    this._bindGroups.clear();
    this.backend._releaseComputePipeline(this._entry);
    return true;
  }
}

/** パイプラインから作られたバインドグループ。 */
export class ComputeBindGroup {
  constructor(pipeline, handle, { group = 0, entries = [], label = '' } = {}) {
    this.pipeline = pipeline;
    this.handle = handle;
    this.group = group;
    this.entries = entries;
    this.label = label;
    this.disposed = false;
  }
  get valid() { return !this.disposed && this.pipeline.valid; }
  dispose() {
    if (this.disposed) return false;
    this.disposed = true;
    this.pipeline._bindGroups.delete(this);
    return true;
  }
}

/** GPU ストレージバッファ。既存の BufferResource（createBuffer({usage:'storage'})）を包む。 */
export class StorageBuffer {
  constructor(backend, resource, { readOnly = false, label = '' } = {}) {
    this.backend = backend;
    this.resource = resource;
    this.readOnly = !!readOnly;
    this.label = label;
  }
  get id() { return this.resource.id; }
  get handle() { return this.resource.handle; }
  get size() { return this.resource.bytes; }
  get bytes() { return this.resource.bytes; }
  get disposed() { return this.resource.disposed; }
  get valid() { return this.resource.valid; }

  /** CPU → GPU アップロード（queue.writeBuffer）。offset は 4 の倍数。 */
  write(data, { offset = 0 } = {}) {
    if (this.readOnly) throw new MassiveEngineError('read-only StorageBuffer には書き込めません（readOnly:false で作成してください）。', 'E_BUFFER_STATE');
    if (this.resource.disposed) throw new MassiveEngineError('StorageBuffer は破棄済みです。', 'E_DISPOSED');
    return this.backend.writeStorageBuffer(this, data, offset);
  }

  /** GPU → CPU 読み戻し（非同期）。返り値は Uint8Array。 */
  read(options = {}) { return this.backend.readStorageBuffer(this, options); }

  /** 読み戻しを型付き配列として返す（要素境界に合わない場合は RangeError）。 */
  async readAs(Ctor, options = {}) {
    const bytes = await this.read(options);
    const bpe = Ctor.BYTES_PER_ELEMENT || 1;
    if (bytes.byteOffset % bpe !== 0 || bytes.byteLength % bpe !== 0) throw new RangeError('readAs: 読み戻し範囲が ' + Ctor.name + ' の要素境界に合いません。');
    return new Ctor(bytes.buffer, bytes.byteOffset, bytes.byteLength / bpe);
  }

  /** 別バッファへ GPU コピー。 */
  copyTo(dst, options = {}) { return this.backend.copyStorageBuffer(this, dst, options); }

  /** リサイズ（新しい GPU バッファを確保して内容をコピーし、旧バッファを破棄）。 */
  resize(newSize) { return this.backend.resizeStorageBuffer(this, newSize); }

  dispose() {
    const released = this.resource.dispose();
    if (released && this.backend && typeof this.backend._releaseStorageBuffer === 'function') this.backend._releaseStorageBuffer(this);
    return released;
  }
}
