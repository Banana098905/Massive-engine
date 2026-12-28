/*
 * WebGL2 バックエンド。既存の WebGL2Renderer をそのまま継承し、共通インターフェース
 * （リソース生成・能力情報・統計）を追加する。描画パス自体は WebGL2Renderer の実装を使う。
 *
 *   const backend = new WebGL2Backend(canvas, { antialias: true });
 *   backend.capabilities.limits.maxTextureSize;
 *   const buf = backend.createBuffer({ data: new Float32Array([...]) });
 *   buf.dispose();
 */
import { WebGL2Renderer } from '../../renderer.js';
import { MassiveEngineError } from '../../util.js';
import { detectWebGL2Capabilities } from '../capabilities.js';
import { ResourceRegistry, BufferResource, TextureResource, ShaderResource, RenderTargetResource } from '../resources.js';

const WRAP = { clamp: 'CLAMP_TO_EDGE', repeat: 'REPEAT', mirror: 'MIRRORED_REPEAT' };
const FILTER = { nearest: 'NEAREST', linear: 'LINEAR', mipmap: 'LINEAR_MIPMAP_LINEAR' };
/** コンテキスト喪失中は削除呼び出しを避ける（仕様上 no-op だが、エラーを出さない）。 */
const safeDelete = (gl, fn) => { try { if (!(gl.isContextLost && gl.isContextLost())) fn(); } catch (_) { /* 無効ハンドルは無視 */ } };

export class WebGL2Backend extends WebGL2Renderer {
  static backendName = 'webgl2';
  static implemented = true;

  constructor(canvas, options = {}) {
    super(canvas, options);
    this._registry = new ResourceRegistry();
    this._capabilities = detectWebGL2Capabilities(this.gl);
    this.initialize({ canvas, options });
  }

  initialize(context = {}) {
    if (this.disposed) throw new MassiveEngineError('描画バックエンドは破棄済みです。', 'E_DISPOSED');
    return super.initialize(context);
  }

  get capabilities() { return this._capabilities; }
  get statistics() {
    return Object.assign({}, this.stats, { backend: 'webgl2', resources: this._registry.size, resourceBytes: this._registry.bytes, resourceStats: this._registry.stats() });
  }
  _checkAlive() {
    if (this.disposed) throw new MassiveEngineError('描画バックエンドは破棄済みです。', 'E_DISPOSED');
    if (this.lost || (this.gl.isContextLost && this.gl.isContextLost())) throw new MassiveEngineError('WebGL コンテキストが失われています。', 'E_CONTEXT_LOST');
  }

  /* ---------------- リソース生成 ---------------- */
  createBuffer({ data = null, target = 'array', usage = 'static', byteLength = 0 } = {}) {
    this._checkAlive();
    const gl = this.gl;
    const t = target === 'index' ? gl.ELEMENT_ARRAY_BUFFER : target === 'uniform' ? gl.UNIFORM_BUFFER : target === 'pixel' ? gl.PIXEL_PACK_BUFFER : gl.ARRAY_BUFFER;
    const u = usage === 'dynamic' ? gl.DYNAMIC_DRAW : usage === 'stream' ? gl.STREAM_DRAW : gl.STATIC_DRAW;
    const binding = target === 'index' ? gl.ELEMENT_ARRAY_BUFFER_BINDING : target === 'uniform' ? gl.UNIFORM_BUFFER_BINDING : target === 'pixel' ? gl.PIXEL_PACK_BUFFER_BINDING : gl.ARRAY_BUFFER_BINDING;
    const prev = gl.getParameter(binding);
    const handle = gl.createBuffer(); if (!handle) throw new MassiveEngineError('GPU バッファを作成できません。', 'E_GPU_RESOURCE');
    gl.bindBuffer(t, handle);
    if (data) gl.bufferData(t, data, u); else gl.bufferData(t, Math.max(0, byteLength | 0), u);
    gl.bindBuffer(t, prev);
    const bytes = data ? (data.byteLength !== undefined ? data.byteLength : (data.length || 0) * 4) : byteLength;
    return this._registry.add(new BufferResource(handle, { backend: this, bytes, target: t, usage: u, release: res => safeDelete(gl, () => gl.deleteBuffer(res.handle)) }));
  }

  createTexture({ data = null, width = 1, height = 1, format = 'rgba', minFilter = 'linear', magFilter = 'linear', wrapS = 'clamp', wrapT = 'clamp', flipY = false, generateMipmaps = false } = {}) {
    this._checkAlive();
    const gl = this.gl, w = Math.max(1, width | 0), h = Math.max(1, height | 0);
    if (!['rgba', 'depth'].includes(format)) throw new RangeError("createTexture: format は 'rgba' | 'depth'。");
    const prev = gl.getParameter(gl.TEXTURE_BINDING_2D), handle = gl.createTexture();
    if (!handle) throw new MassiveEngineError('GPU テクスチャを作成できません。', 'E_GPU_RESOURCE');
    gl.bindTexture(gl.TEXTURE_2D, handle);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flipY ? 1 : 0);
    if (format === 'depth') gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, w, h, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data || null);
    const wrap = v => gl[WRAP[v] || 'CLAMP_TO_EDGE'];
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap(wrapS)); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap(wrapT));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl[FILTER[magFilter] || 'LINEAR']);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl[generateMipmaps ? 'LINEAR_MIPMAP_LINEAR' : (FILTER[minFilter] || 'LINEAR')]);
    if (generateMipmaps) gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindTexture(gl.TEXTURE_2D, prev);
    return this._registry.add(new TextureResource(handle, { backend: this, width: w, height: h, format, bytes: w * h * 4, release: res => safeDelete(gl, () => gl.deleteTexture(res.handle)) }));
  }

  createShader({ stage = 'vertex', source } = {}) {
    this._checkAlive();
    if (typeof source !== 'string' || !source) throw new TypeError('createShader: source 文字列が必要です。');
    const gl = this.gl, type = stage === 'fragment' ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER, handle = gl.createShader(type);
    if (!handle) throw new MassiveEngineError('シェーダを作成できません。', 'E_SHADER');
    gl.shaderSource(handle, source); gl.compileShader(handle);
    if (!gl.getShaderParameter(handle, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(handle) || ''; gl.deleteShader(handle);
      throw new MassiveEngineError('シェーダのコンパイルに失敗 [' + stage + ']: ' + log, 'E_SHADER');
    }
    return this._registry.add(new ShaderResource(handle, { backend: this, kind: 'shader', stage, release: res => safeDelete(gl, () => gl.deleteShader(res.handle)) }));
  }

  /** 頂点/フラグメントのソース（または作成済み ShaderResource）からプログラムを作る。 */
  createProgram({ vertexSource = null, fragmentSource = null, vertexShader = null, fragmentShader = null } = {}) {
    this._checkAlive();
    const gl = this.gl, temp = [];
    const shader = (src, stage, provided) => {
      if (provided) return provided.handle;
      if (typeof src !== 'string') throw new TypeError('createProgram: ' + stage + ' のソースまたは ShaderResource が必要です。');
      const s = gl.createShader(stage === 'fragment' ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER); temp.push(s);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { const log = gl.getShaderInfoLog(s) || ''; for (const x of temp) gl.deleteShader(x); throw new MassiveEngineError('シェーダのコンパイルに失敗 [' + stage + ']: ' + log, 'E_SHADER'); }
      return s;
    };
    const vs = shader(vertexSource, 'vertex', vertexShader), fs = shader(fragmentSource, 'fragment', fragmentShader);
    const handle = gl.createProgram(); gl.attachShader(handle, vs); gl.attachShader(handle, fs); gl.linkProgram(handle);
    for (const s of temp) gl.deleteShader(s);
    if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) { const log = gl.getProgramInfoLog(handle) || ''; gl.deleteProgram(handle); throw new MassiveEngineError('プログラムのリンクに失敗: ' + log, 'E_SHADER'); }
    return this._registry.add(new ShaderResource(handle, { backend: this, kind: 'program', release: res => safeDelete(gl, () => gl.deleteProgram(res.handle)) }));
  }

  createRenderTarget({ width = 256, height = 256, depth = true } = {}) {
    this._checkAlive();
    const gl = this.gl, w = Math.max(1, width | 0), h = Math.max(1, height | 0);
    const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING), prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D), prevRb = gl.getParameter(gl.RENDERBUFFER_BINDING);
    const tex = gl.createTexture(), fbo = gl.createFramebuffer(), rb = depth ? gl.createRenderbuffer() : null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (rb) { gl.bindRenderbuffer(gl.RENDERBUFFER, rb); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb); }
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo); gl.bindTexture(gl.TEXTURE_2D, prevTex); gl.bindRenderbuffer(gl.RENDERBUFFER, prevRb);
    if (!ok) { gl.deleteTexture(tex); gl.deleteFramebuffer(fbo); if (rb) gl.deleteRenderbuffer(rb); throw new MassiveEngineError('RenderTarget のフレームバッファが不完全です。', 'E_RENDER_TARGET'); }
    const res = new RenderTargetResource(fbo, {
      backend: this, width: w, height: h, depth: !!depth, texture: tex, depthBuffer: rb,
      bytes: w * h * 4 + (depth ? w * h * 4 : 0),
      release: r => safeDelete(gl, () => { gl.deleteFramebuffer(r.handle); gl.deleteTexture(r.texture); if (r.depthBuffer) gl.deleteRenderbuffer(r.depthBuffer); })
    });
    return this._registry.add(res);
  }

  /* ---------------- GPU Compute（P3-A）: WebGL2 は非対応（偽装しない） ---------------- */
  get computeSupported() { return false; }
  _computeUnsupported() {
    this._checkAlive();
    throw new MassiveEngineError('WebGL2 は GPU Compute（ストレージバッファ・コンピュートシェーダ）に対応していません。WebGPU バックエンドを使用してください。', 'E_BACKEND_UNSUPPORTED');
  }
  createComputePipeline() { return this._computeUnsupported(); }
  createComputeBindGroup() { return this._computeUnsupported(); }
  dispatchCompute() { return this._computeUnsupported(); }
  createStorageBuffer() { return this._computeUnsupported(); }
  readStorageBuffer() { return this._computeUnsupported(); }

  /** コンテキスト喪失: 既存描画リソースに加え、ユーザー生成リソースも「無効」として印を付ける。 */
  handleContextLost() {
    super.handleContextLost();
    this._registry.markLost('WebGL context lost');
  }
  /** コンテキスト復元: 描画リソースは自動再生成、能力は再検出する（ユーザー生成リソースは再生成されない）。 */
  handleContextRestored() {
    super.handleContextRestored();
    this._capabilities = detectWebGL2Capabilities(this.gl);
  }

  dispose() {
    if (this.disposed) return;
    this._registry.disposeAll();
    super.dispose();
  }
}
