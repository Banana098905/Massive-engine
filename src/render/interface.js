/*
 * 描画バックエンドの共通インターフェース。
 *
 * WebGL2 / WebGPU / Native のどれでも同じ契約で扱えるようにする。実際に描画するのは
 * 各バックエンド（現在は WebGL2Backend）で、Engine は BackendManager 経由で 1 つだけ保持する。
 *
 *   class MyBackend extends RendererBackend {
 *     static backendName = 'my-backend';
 *     render(scene, camera, ctx) { ... }
 *     resize(width, height, pixelRatio) { ... }
 *     createBuffer(desc) { ... }
 *     get capabilities() { ... }
 *     get statistics() { ... }
 *   }
 *   assertRendererBackend(new MyBackend());
 *
 * すべてのメソッドを必須にはしない。リソース生成系は未対応なら E_BACKEND_UNSUPPORTED を投げる。
 */
import { MassiveEngineError } from '../util.js';

/** インターフェースの構成（ドキュメントとテストの単一の真実）。 */
export const RENDERER_INTERFACE = Object.freeze({
  required: Object.freeze(['initialize', 'dispose', 'beginFrame', 'endFrame', 'render', 'resize', 'createBuffer', 'createTexture', 'createShader', 'createRenderTarget']),
  optional: Object.freeze(['createProgram', 'readPixels', 'uploadGeometry', 'createComputePipeline', 'createComputeBindGroup', 'dispatchCompute', 'createStorageBuffer', 'readStorageBuffer']),
  properties: Object.freeze(['capabilities', 'statistics'])
});

export class RendererBackend {
  static backendName = 'abstract';
  static implemented = false;
  constructor() { this._backendInitialized = false; this._backendDisposed = false; this._frameOpen = false; }
  get backendName() { return this.constructor.backendName; }
  get initialized() { return this._backendInitialized; }
  get disposed() { return this._backendDisposed; }
  /** WebGL2Renderer など既存実装が `this.disposed = ...` と代入しても壊れないようにする。 */
  set disposed(v) { this._backendDisposed = !!v; }
  /** 冪等。2 回目は何もしない。 */
  initialize(context = {}) {
    if (this._backendDisposed) throw new MassiveEngineError('描画バックエンドは破棄済みです。', 'E_DISPOSED');
    if (this._backendInitialized) return this;
    this._backendInitialized = true; this.context = context;
    return this;
  }
  dispose() { this._backendDisposed = true; this._backendInitialized = false; this._frameOpen = false; }
  beginFrame(frame = {}) {
    if (this._backendDisposed) throw new MassiveEngineError('描画バックエンドは破棄済みです。', 'E_DISPOSED');
    if (this._frameOpen) throw new MassiveEngineError('beginFrame() が二重に呼ばれました。endFrame() を先に呼んでください。', 'E_BACKEND_STATE');
    this._frameOpen = true; this._frameInfo = frame; return this;
  }
  endFrame() { this._frameOpen = false; this._frameInfo = null; return this; }
  render() { throw new MassiveEngineError('render() はこのバックエンドで実装されていません。', 'E_BACKEND_UNSUPPORTED'); }
  resize() { throw new MassiveEngineError('resize() はこのバックエンドで実装されていません。', 'E_BACKEND_UNSUPPORTED'); }
  createBuffer() { throw new MassiveEngineError('createBuffer() はこのバックエンドで実装されていません。', 'E_BACKEND_UNSUPPORTED'); }
  createTexture() { throw new MassiveEngineError('createTexture() はこのバックエンドで実装されていません。', 'E_BACKEND_UNSUPPORTED'); }
  createShader() { throw new MassiveEngineError('createShader() はこのバックエンドで実装されていません。', 'E_BACKEND_UNSUPPORTED'); }
  createRenderTarget() { throw new MassiveEngineError('createRenderTarget() はこのバックエンドで実装されていません。', 'E_BACKEND_UNSUPPORTED'); }
  /* GPU Compute（P3-A）。対応バックエンドだけが実装する。CPU で代用して GPU Compute と偽らない。 */
  get computeSupported() { return false; }
  createComputePipeline() { throw new MassiveEngineError('GPU Compute はこのバックエンドで実装されていません。', 'E_BACKEND_UNSUPPORTED'); }
  createComputeBindGroup() { throw new MassiveEngineError('GPU Compute はこのバックエンドで実装されていません。', 'E_BACKEND_UNSUPPORTED'); }
  dispatchCompute() { throw new MassiveEngineError('GPU Compute はこのバックエンドで実装されていません。', 'E_BACKEND_UNSUPPORTED'); }
  createStorageBuffer() { throw new MassiveEngineError('GPU Compute はこのバックエンドで実装されていません。', 'E_BACKEND_UNSUPPORTED'); }
  readStorageBuffer() { throw new MassiveEngineError('GPU Compute はこのバックエンドで実装されていません。', 'E_BACKEND_UNSUPPORTED'); }
  /** バックエンド非依存の能力情報。 */
  get capabilities() { return Object.freeze({ backend: this.backendName, limits: {}, extensions: {}, features: { core: {}, enhanced: {}, optional: {} }, tiers: { core: [], enhanced: [], optional: [] } }); }
  /** バックエンドの統計（描画統計 + リソース数など）。 */
  get statistics() { return {}; }
}

/**
 * オブジェクトがバックエンド契約を満たすか検証する。満たせば true、無ければ TypeError（不足名を含む）。
 * 構造的型付け（WebGL2Backend は WebGL2Renderer を継承しているため）。
 */
export function assertRendererBackend(obj, { name = 'backend' } = {}) {
  if (!obj || typeof obj !== 'object') throw new TypeError(name + ': オブジェクトが必要です。');
  const missing = RENDERER_INTERFACE.required.filter(m => typeof obj[m] !== 'function');
  if (missing.length) throw new TypeError(name + ': Renderer インターフェースの必須メソッドがありません: ' + missing.join(', '));
  for (const p of RENDERER_INTERFACE.properties) if (!(p in obj)) throw new TypeError(name + ': プロパティ ' + p + ' がありません。');
  return true;
}
