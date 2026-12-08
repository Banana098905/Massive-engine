/*
 * WebGPU バックエンド。P1 の共通インターフェース（RendererBackend）を実装する。
 *
 *   const engine = new MassiveEngine.Engine({ canvas, backend: 'webgpu' });
 *   await engine.initializeAsync();
 *
 * - 既存の Scene / Camera / Geometry / Material / Light を使ってフォワード描画する。
 * - パイプライン・シェーダモジュール・バインドグループ・ジオメトリ/テクスチャの GPU 版をキャッシュする。
 * - 非同期初期化（initializeAsync）。同期 initialize() は開始だけして this を返す。
 * - デバイスロストは検出して描画を止め、onDeviceLost に通知する（自動復帰はしない）。
 *
 * 未対応（v1・明示）: 影、ポストプロセス、GPU スキニング、モーフ、ライン描画、LOD/チャンクカリング、
 * コンピュートパイプライン（構造のみ）、テクスチャミップマップ生成。詳細は WEBGPU_GUIDE.md。
 */
import { RendererBackend } from '../interface.js';
import { MassiveEngineError, now } from '../../util.js';
import { mat4, Frustum } from '../../math.js';
import { detectWebGPUCapabilities } from '../capabilities.js';
import { ResourceRegistry, BufferResource, TextureResource, ShaderResource, RenderTargetResource } from '../resources.js';
import { wgslModule } from './webgpu-shaders.js';

const MAX_DIR = 2, MAX_POINT = 8;
const FRAME_BYTES = 512;
const OBJECT_BYTES = 176;
const INITIAL_OBJECT_SLOTS = 1024;
const COLUMN_CORNER = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
const _n9 = new Float64Array(9);
const _bmin = new Float64Array(3), _bmax = new Float64Array(3);

const BLIT_WGSL = `
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var tex: texture_2d<f32>;
struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex
fn vsMain(@builtin(vertex_index) vi: u32) -> VSOut {
  let p = vec2<f32>(f32((vi << 1u) & 2u), f32(vi & 2u));
  var o: VSOut;
  o.pos = vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2<f32>(p.x, 1.0 - p.y);
  return o;
}
@fragment
fn fsMain(in: VSOut) -> @location(0) vec4<f32> { return textureSample(tex, samp, in.uv); }
`;

const align4 = n => Math.ceil(n / 4) * 4;
const U = () => (typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage : {});
const TEX = () => (typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage : {});
const SH = () => (typeof GPUShaderStage !== 'undefined' ? GPUShaderStage : {});

function emptyStats() {
  return {
    backend: 'webgpu', drawCalls: 0, triangles: 0, instances: 0, visibleObjects: 0, culledObjects: 0, visibleChunks: 0, culledChunks: 0,
    shadowDrawCalls: 0, uploadMs: 0, uploadBytes: 0, vertices: 0, textureBytes: 0, visibilityCulled: 0, programs: 0, pipelines: 0, bindGroups: 0,
    geometries: 0, textures: 0, gpuBytes: 0, shadows: false, shadowCascades: 0, gpuMs: null, gpuTimer: false, uniformBytes: 0, skipped: 0, lastError: null
  };
}

export class WebGPUBackend extends RendererBackend {
  static backendName = 'webgpu';
  static implemented = true;

  constructor(canvas, options = {}) {
    super();
    this.canvas = canvas; this.opts = options || {};
    this.gpu = this.opts.gpu || (typeof navigator !== 'undefined' ? navigator.gpu : null);
    if (!this.gpu) throw new MassiveEngineError('WebGPU は利用できません（navigator.gpu がありません）。WebGL2 を使うか、WebGPU 対応ブラウザで実行してください。', 'E_WEBGPU_UNAVAILABLE');
    this.adapter = null; this.device = null; this.context = null; this.format = null;
    this.ready = false; this.lost = false; this.deviceLostInfo = null;
    this.gl = null; // WebGPU には WebGL コンテキストが無い
    this.disposed = false;
    this.stats = emptyStats();
    this.visibilityFilter = null;
    this.frustum = new Frustum();
    this._lists = { lights: [], meshes: [], instanced: [] };
    this._resources = new Set();
    this._registry = new ResourceRegistry();
    this._initPromise = null; this._capabilities = null;
    this._size = { width: canvas ? canvas.width || 1 : 1, height: canvas ? canvas.height || 1 : 1 };
    this._frameData = new Float32Array(FRAME_BYTES / 4);
    this._objectSlots = INITIAL_OBJECT_SLOTS; this._objectStride = 256;
    this._pipelines = new Map(); this._shaderModules = new Map(); this._samplers = new Map(); this._textureBGs = new Map();
    this.onDeviceLost = this.opts.onDeviceLost || null;
    this._disposedHandles = new Set();
  }

  /* ================================================================ 初期化 */
  get initialized() { return this.ready; }
  get capabilities() { return this._capabilities || { backend: 'webgpu', pending: true, limits: {}, extensions: {}, features: { core: {}, enhanced: {}, optional: {} }, tiers: { core: [], enhanced: [], optional: [] } }; }
  get statistics() { return Object.assign({}, this.stats, { backend: 'webgpu', resources: this._registry.size, resourceBytes: this._registry.bytes, resourceStats: this._registry.stats() }); }
  get shadowSupported() { return false; }

  /** 同期 API: 非同期初期化を開始するだけ。完了を待つには initializeAsync()。 */
  initialize(context = {}) {
    if (this.disposed) throw new MassiveEngineError('描画バックエンドは破棄済みです。', 'E_DISPOSED');
    this.initializeAsync(context).catch(err => { this.initError = err; });
    return this;
  }

  /** GPUAdapter/GPUDevice を取得して初期化する（冪等）。 */
  initializeAsync(context = {}) {
    if (this.disposed) return Promise.reject(new MassiveEngineError('描画バックエンドは破棄済みです。', 'E_DISPOSED'));
    if (this._initPromise) return this._initPromise;
    this._initPromise = this._init(context).catch(err => { this.initError = err; this._initPromise = null; throw err; });
    return this._initPromise;
  }

  async _init(context = {}) {
    const check = () => { if (this.disposed) throw new MassiveEngineError('初期化中に破棄されました。', 'E_DISPOSED'); };
    if (!this.gpu) throw new MassiveEngineError('WebGPU は利用できません（navigator.gpu がありません）。WebGL2 を使うか、WebGPU 対応ブラウザで実行してください。', 'E_WEBGPU_UNAVAILABLE');
    check();
    try { this.adapter = await this.gpu.requestAdapter({ powerPreference: this.opts.powerPreference || 'high-performance' }); }
    catch (e) { throw new MassiveEngineError('GPUAdapter の取得に失敗: ' + (e && e.message ? e.message : e), 'E_WEBGPU_ADAPTER', e); }
    check();
    if (!this.adapter) throw new MassiveEngineError('WebGPU の GPUAdapter を取得できません（この環境では WebGPU が使えない可能性があります）。', 'E_WEBGPU_ADAPTER');
    const wantFeatures = Array.isArray(this.opts.requiredFeatures) ? this.opts.requiredFeatures : [];
    for (const f of wantFeatures) if (!this.adapter.features.has(f)) throw new MassiveEngineError('WebGPU の機能 ' + f + ' がありません。', 'E_WEBGPU_FEATURE');
    try { this.device = await this.adapter.requestDevice({ requiredFeatures: wantFeatures, requiredLimits: this.opts.requiredLimits || {} }); }
    catch (e) { throw new MassiveEngineError('GPUDevice の取得に失敗: ' + (e && e.message ? e.message : e), 'E_WEBGPU_DEVICE', e); }
    check();
    if (!this.device) throw new MassiveEngineError('WebGPU の GPUDevice を取得できません。', 'E_WEBGPU_DEVICE');
    this.device.lost.then(info => {
      this.lost = true; this.ready = false; this.deviceLostInfo = { reason: info.reason, message: info.message || '' };
      this._registry.markLost('WebGPU device lost');
      if (this.onDeviceLost) { try { this.onDeviceLost(this.deviceLostInfo); } catch (_) { /* ユーザーコールバックの失敗は無視 */ } }
    });
    this.device.addEventListener('uncapturederror', ev => {
      this.stats.lastError = String(ev.error && ev.error.message || ev.error);
      if (typeof console !== 'undefined') console.error('WebGPU error: ' + this.stats.lastError);
    });
    if (!this.canvas || typeof this.canvas.getContext !== 'function') throw new MassiveEngineError('WebGPU: canvas が必要です。', 'E_WEBGPU_UNAVAILABLE');
    this.context = this.canvas.getContext('webgpu');
    if (!this.context) throw new MassiveEngineError('WebGPU コンテキストを取得できません（canvas.getContext("webgpu") が null）。', 'E_WEBGPU_UNAVAILABLE');
    this.format = this.gpu.getPreferredCanvasFormat ? this.gpu.getPreferredCanvasFormat() : 'bgra8unorm';
    this.context.configure({ device: this.device, format: this.format, alphaMode: 'opaque', usage: TEX().RENDER_ATTACHMENT | TEX().COPY_SRC });
    this._capabilities = detectWebGPUCapabilities(this.adapter, this.device, this.gpu, this.format);
    this._initCoreResources();
    this.ready = true; this._backendInitialized = true;
    return this;
  }

  _initCoreResources() {
    const device = this.device;
    this._objectStride = Math.max(OBJECT_BYTES, Math.ceil(OBJECT_BYTES / (device.limits.minUniformBufferOffsetAlignment || 256)) * (device.limits.minUniformBufferOffsetAlignment || 256));
    this._frameUBO = device.createBuffer({ size: FRAME_BYTES, usage: U().UNIFORM | U().COPY_DST, label: 'frame-uniforms' });
    this._objectUBO = device.createBuffer({ size: this._objectStride * this._objectSlots, usage: U().UNIFORM | U().COPY_DST, label: 'object-uniforms' });
    this._objectData = new Float32Array((this._objectStride / 4) * this._objectSlots);
    const bgl0 = this._bgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: SH().VERTEX | SH().FRAGMENT, buffer: { type: 'uniform' } }] });
    const bgl1 = this._bgl1 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: SH().VERTEX | SH().FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: OBJECT_BYTES } }] });
    const bgl2 = this._bgl2 = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: SH().FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 1, visibility: SH().FRAGMENT, texture: { sampleType: 'float' } }
    ] });
    this._pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, bgl2] });
    this._frameBG = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: this._frameUBO } }] });
    this._objectBG = device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: { buffer: this._objectUBO, offset: 0, size: this._objectStride } }] });
    this._whiteTexture = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: TEX().TEXTURE_BINDING | TEX().COPY_DST });
    device.queue.writeTexture({ texture: this._whiteTexture }, new Uint8Array([255, 255, 255, 255]), { bytesPerRow: 4 }, { width: 1, height: 1 });
    this._whiteView = this._whiteTexture.createView();
    this._depthTexture = null; this._depthView = null; this._depthSize = [0, 0];
    // 画面へ直接描かず、一度オフスクリーンへ描いてからブリットする。
    // 読み戻し（captureAsync）がスワップチェーンの提示タイミングに依存しなくなり、将来のポストプロセスにも使える。
    const blitModule = device.createShaderModule({ code: BLIT_WGSL, label: 'massive-blit' });
    const blitBGL = this._blitBGL = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: SH().FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 1, visibility: SH().FRAGMENT, texture: { sampleType: 'float' } }
    ] });
    const blitLayout = device.createPipelineLayout({ bindGroupLayouts: [blitBGL] });
    this._blitPipeline = device.createRenderPipeline({
      layout: blitLayout,
      vertex: { module: blitModule, entryPoint: 'vsMain' },
      fragment: { module: blitModule, entryPoint: 'fsMain', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: undefined
    });
    this._blitSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this._colorTexture = null; this._colorView = null; this._colorBindGroup = null; this._colorSize = [0, 0];
  }

  _ensureColorTarget(width, height) {
    if (this._colorTexture && this._colorSize[0] === width && this._colorSize[1] === height) return;
    if (this._colorTexture) this._colorTexture.destroy();
    this._colorTexture = this.device.createTexture({ size: [width, height], format: this.format, usage: TEX().RENDER_ATTACHMENT | TEX().TEXTURE_BINDING | TEX().COPY_SRC, label: 'offscreen-color' });
    this._colorView = this._colorTexture.createView();
    this._colorBindGroup = this.device.createBindGroup({ layout: this._blitBGL, entries: [{ binding: 0, resource: this._blitSampler }, { binding: 1, resource: this._colorView }] });
    this._colorSize = [width, height];
  }

  _ensureObjectCapacity(n) {
    if (n <= this._objectSlots) return;
    let slots = this._objectSlots; while (slots < n) slots *= 2;
    const device = this.device;
    if (this._objectUBO) this._objectUBO.destroy();
    this._objectSlots = slots;
    this._objectUBO = device.createBuffer({ size: this._objectStride * slots, usage: U().UNIFORM | U().COPY_DST, label: 'object-uniforms' });
    this._objectData = new Float32Array((this._objectStride / 4) * slots);
    this._objectBG = device.createBindGroup({ layout: this._bgl1, entries: [{ binding: 0, resource: { buffer: this._objectUBO, offset: 0, size: this._objectStride } }] });
  }

  resize(width, height, pixelRatio = 1) {
    const w = Math.max(1, Math.round(width * pixelRatio)), h = Math.max(1, Math.round(height * pixelRatio));
    if (this.canvas) { if (this.canvas.width !== w) this.canvas.width = w; if (this.canvas.height !== h) this.canvas.height = h; }
    this._size = { width: w, height: h };
    return { width: w, height: h, pixelRatio };
  }

  _ensureDepth(width, height) {
    if (this._depthTexture && this._depthSize[0] === width && this._depthSize[1] === height) return;
    if (this._depthTexture) this._depthTexture.destroy();
    this._depthTexture = this.device.createTexture({ size: [width, height], format: 'depth24plus', usage: TEX().RENDER_ATTACHMENT });
    this._depthView = this._depthTexture.createView();
    this._depthSize = [width, height];
  }

  /* ================================================================ リソース生成（共通 API） */
  _checkAlive() { if (this.disposed) throw new MassiveEngineError('描画バックエンドは破棄済みです。', 'E_DISPOSED'); if (this.lost) throw new MassiveEngineError('WebGPU デバイスが失われました。', 'E_DEVICE_LOST'); if (!this.ready) throw new MassiveEngineError('WebGPU バックエンドは未初期化です。initializeAsync() を先に呼んでください。', 'E_BACKEND_NOT_READY'); }
  _usage(usage, map) { const list = Array.isArray(usage) ? usage : [usage || Object.keys(map)[0]]; let f = 0; for (const u of list) { if (map[u] === undefined) throw new RangeError('未対応の usage: ' + u); f |= map[u]; } return f; }

  createBuffer({ data = null, size = 0, usage = 'vertex', label = '' } = {}) {
    this._checkAlive();
    const map = { vertex: U().VERTEX, index: U().INDEX, uniform: U().UNIFORM, storage: U().STORAGE, 'copy-dst': U().COPY_DST, 'copy-src': U().COPY_SRC, 'map-read': U().MAP_READ, indirect: U().INDIRECT };
    const flags = this._usage(usage, map) | (data ? U().COPY_DST : 0), bytes = align4(data ? data.byteLength : size);
    if (!(bytes > 0)) throw new RangeError('createBuffer: data か size が必要です。');
    const handle = this.device.createBuffer({ size: bytes, usage: flags, label });
    if (data) this.device.queue.writeBuffer(handle, 0, data);
    return this._registry.add(new BufferResource(handle, { backend: this, bytes, usage: flags, release: r => r.handle.destroy() }));
  }

  createTexture({ data = null, width = 1, height = 1, format = 'rgba8unorm', usage = 'texture', mipLevelCount = 1, label = '' } = {}) {
    this._checkAlive();
    const map = { texture: TEX().TEXTURE_BINDING, render: TEX().RENDER_ATTACHMENT, 'copy-dst': TEX().COPY_DST, 'copy-src': TEX().COPY_SRC, storage: TEX().STORAGE_BINDING };
    const w = Math.max(1, width | 0), h = Math.max(1, height | 0), flags = this._usage(usage, map) | TEX().COPY_DST;
    const handle = this.device.createTexture({ size: [w, h], format, usage: flags, mipLevelCount, label });
    if (data) this.device.queue.writeTexture({ texture: handle }, data, { bytesPerRow: w * 4, rowsPerImage: h }, { width: w, height: h });
    return this._registry.add(new TextureResource(handle, { backend: this, width: w, height: h, format, bytes: w * h * 4, release: r => r.handle.destroy() }));
  }

  /** WGSL の ShaderModule を作る。stage はメタデータ（WGSL はモジュール単位）。 */
  createShader({ stage = 'vertex', source = null, code = null, label = '' } = {}) {
    this._checkAlive();
    const src = code || source;
    if (typeof src !== 'string' || !src.trim()) throw new TypeError('createShader: WGSL の code/source 文字列が必要です。');
    let handle;
    try { handle = this.device.createShaderModule({ code: src, label }); }
    catch (e) { throw new MassiveEngineError('WGSL モジュールの作成に失敗: ' + (e && e.message ? e.message : e), 'E_WGSL', e); }
    return this._registry.add(new ShaderResource(handle, { backend: this, kind: 'shaderModule', stage, code: src, release: () => { /* GPUShaderModule は明示破棄不要 */ } }));
  }

  /** WGSL をコンパイル検証し、エラーを読みやすい形で返す（非同期）。 */
  async validateShader(code, { label = 'wgsl' } = {}) {
    if (!this.device) throw new MassiveEngineError('WebGPU バックエンドは未初期化です。', 'E_BACKEND_NOT_READY');
    const module = this.device.createShaderModule({ code, label });
    if (typeof module.getCompilationInfo !== 'function') return { ok: true, messages: [] };
    const info = await module.getCompilationInfo();
    const messages = Array.from(info.messages || [], m => ({ type: m.type, message: m.message, line: m.lineNum, column: m.linePos, offset: m.offset }));
    const errors = messages.filter(m => m.type === 'error');
    if (errors.length) throw new MassiveEngineError('WGSL コンパイルエラー [' + label + ']: ' + errors.map(m => `${m.line}:${m.column} ${m.message}`).join(' | '), 'E_WGSL');
    return { ok: true, messages };
  }

  createRenderTarget({ width = 256, height = 256, depth = true, format = 'rgba8unorm', label = '' } = {}) {
    this._checkAlive();
    const w = Math.max(1, width | 0), h = Math.max(1, height | 0), device = this.device;
    const color = device.createTexture({ size: [w, h], format, usage: TEX().RENDER_ATTACHMENT | TEX().TEXTURE_BINDING | TEX().COPY_SRC, label });
    const depthTex = depth ? device.createTexture({ size: [w, h], format: 'depth24plus', usage: TEX().RENDER_ATTACHMENT }) : null;
    const view = color.createView(), depthView = depthTex ? depthTex.createView() : null;
    const res = new RenderTargetResource({ color, depth: depthTex, view, depthView }, {
      backend: this, width: w, height: h, format, bytes: w * h * 4 + (depth ? w * h * 4 : 0),
      release: r => { r.handle.color.destroy(); if (r.handle.depth) r.handle.depth.destroy(); }
    });
    return this._registry.add(res);
  }

  /* ================================================================ GPU キャッシュ（Geometry / Texture / Instanced） */
  _makeBuffer(data, flags) {
    const size = align4(data.byteLength), buf = this.device.createBuffer({ size, usage: flags | U().COPY_DST, mappedAtCreation: true });
    new data.constructor(buf.getMappedRange()).set(data); buf.unmap(); return buf;
  }
  _geometry(geo) {
    let g = geo._gpu.get(this);
    if (g && g.version === geo.version) return g;
    if (g) this._freeGeometry(geo);
    g = {
      version: geo.version,
      position: this._makeBuffer(geo.positions, U().VERTEX),
      normal: geo.normals ? this._makeBuffer(geo.normals, U().VERTEX) : null,
      uv: geo.uvs ? this._makeBuffer(geo.uvs, U().VERTEX) : null,
      color: geo.colors ? this._makeBuffer(geo.colors, U().VERTEX) : null,
      index: geo.indices ? this._makeBuffer(geo.indices, U().INDEX) : null,
      indexFormat: geo.indices instanceof Uint32Array ? 'uint32' : 'uint16',
      indexCount: geo.indexCount, vertexCount: geo.vertexCount, triangleCount: geo.triangleCount
    };
    geo._gpu.set(this, g); this._resources.add(geo);
    return g;
  }
  _freeGeometry(geo) {
    const g = geo._gpu.get(this); if (!g) return;
    for (const b of [g.position, g.normal, g.uv, g.color, g.index]) if (b) b.destroy();
    geo._gpu.delete(this); this._resources.delete(geo);
  }
  _textureData(tex) {
    const w = tex.width, h = tex.height, src = tex.source;
    if (!(w > 0 && h > 0)) return null;
    const gpuTex = this.device.createTexture({ size: [w, h], format: 'rgba8unorm', usage: TEX().TEXTURE_BINDING | TEX().COPY_DST | TEX().RENDER_ATTACHMENT });
    if (src && src.data) {
      let data = src.data instanceof Uint8Array ? src.data : new Uint8Array(src.data.buffer, src.data.byteOffset, src.data.length);
      if (tex.flipY) { const flipped = new Uint8Array(data.length); for (let y = 0; y < h; y++) flipped.set(data.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4); data = flipped; }
      this.device.queue.writeTexture({ texture: gpuTex }, data, { bytesPerRow: w * 4, rowsPerImage: h }, { width: w, height: h });
    } else {
      try { this.device.queue.copyExternalImageToTexture({ source: src }, { texture: gpuTex, flipY: !!tex.flipY }, { width: w, height: h }); }
      catch (e) { gpuTex.destroy(); throw new MassiveEngineError('テクスチャの転送に失敗: ' + (e && e.message ? e.message : e), 'E_TEXTURE_UPLOAD', e); }
    }
    return gpuTex;
  }
  _texture(tex) {
    if (!tex || !tex.ready) return null;
    let g = tex._gpu.get(this);
    if (g && g.version === tex.version) return g;
    if (g) this._freeTexture(tex);
    const handle = this._textureData(tex); if (!handle) return null;
    g = { version: tex.version, texture: handle, view: handle.createView(), width: tex.width, height: tex.height };
    tex._gpu.set(this, g); this._resources.add(tex);
    return g;
  }
  _freeTexture(tex) {
    const g = tex._gpu.get(this); if (!g) return;
    g.texture.destroy(); tex._gpu.delete(this); this._resources.delete(tex);
    for (const k of Array.from(this._textureBGs.keys())) if (k.startsWith(tex.id + ':')) this._textureBGs.delete(k);
  }
  _instanced(mesh) {
    const need = Math.max(1, mesh.count);
    let ig = mesh._gpu.get(this);
    if (!ig || ig.capacity < need) {
      if (ig) this._freeInstanced(mesh);
      ig = {
        matrix: this.device.createBuffer({ size: align4(need * 64), usage: U().VERTEX | U().COPY_DST }),
        color: this.device.createBuffer({ size: align4(need * 16), usage: U().VERTEX | U().COPY_DST }),
        capacity: need, dirty: true
      };
      mesh._gpu.set(this, ig); this._resources.add(mesh);
    }
    let dirty = ig.dirty;
    for (let c = 0; c < mesh.chunkCount; c++) if (mesh.chunks[c] && mesh.chunks[c].uploadDirty) dirty = true;
    if (dirty) {
      this.device.queue.writeBuffer(ig.matrix, 0, mesh.matrices.subarray(0, mesh.count * 16));
      this.device.queue.writeBuffer(ig.color, 0, mesh.colors.subarray(0, mesh.count * 4));
      for (let c = 0; c < mesh.chunkCount; c++) if (mesh.chunks[c]) mesh.chunks[c].uploadDirty = false;
      ig.dirty = false;
    }
    return ig;
  }
  _freeInstanced(mesh) {
    const ig = mesh._gpu.get(this); if (!ig) return;
    ig.matrix.destroy(); ig.color.destroy(); mesh._gpu.delete(this); this._resources.delete(mesh);
  }

  /* ================================================================ パイプライン */
  _shaderModule(flags) {
    const key = `${flags.instanced ? 1 : 0}${flags.uv ? 1 : 0}${flags.vcolor ? 1 : 0}`;
    let m = this._shaderModules.get(key);
    if (!m) { m = this.device.createShaderModule({ code: wgslModule(flags), label: 'massive-wgsl-' + key }); this._shaderModules.set(key, m); }
    return m;
  }
  _pipeline(flags, { blend = 'none', doubleSided = false, depthWrite = true, depthTest = true } = {}) {
    const key = `${flags.instanced ? 1 : 0}${flags.uv ? 1 : 0}${flags.vcolor ? 1 : 0}|${blend}|${doubleSided ? 1 : 0}|${depthWrite ? 1 : 0}|${depthTest ? 1 : 0}`;
    let entry = this._pipelines.get(key);
    if (entry) return entry;
    const module = this._shaderModule(flags), buffers = [], slots = {};
    let slot = 0;
    slots.position = slot; buffers.push({ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }); slot++;
    slots.normal = slot; buffers.push({ arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] }); slot++;
    if (flags.uv) { slots.uv = slot; buffers.push({ arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x2' }] }); slot++; }
    if (flags.vcolor) { slots.color = slot; buffers.push({ arrayStride: 12, attributes: [{ shaderLocation: 3, offset: 0, format: 'float32x3' }] }); slot++; }
    if (flags.instanced) {
      slots.matrix = slot; buffers.push({ arrayStride: 64, stepMode: 'instance', attributes: [0, 1, 2, 3].map(k => ({ shaderLocation: 4 + k, offset: k * 16, format: 'float32x4' })) }); slot++;
      slots.instColor = slot; buffers.push({ arrayStride: 16, stepMode: 'instance', attributes: [{ shaderLocation: 8, offset: 0, format: 'float32x4' }] }); slot++;
    }
    const blendState = blend === 'additive'
      ? { color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' } }
      : blend === 'alpha'
        ? { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' } }
        : undefined;
    entry = {
      pipeline: this.device.createRenderPipeline({
        layout: this._pipelineLayout,
        vertex: { module, entryPoint: 'vsMain', buffers },
        fragment: { module, entryPoint: 'fsMain', targets: [{ format: this.format, blend: blendState }] },
        primitive: { topology: 'triangle-list', cullMode: doubleSided ? 'none' : 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: !!depthWrite, depthCompare: depthTest ? 'less-equal' : 'always' },
        multisample: { count: 1 }
      }),
      slots
    };
    this._pipelines.set(key, entry); this.stats.pipelines = this._pipelines.size;
    return entry;
  }
  _sampler(tex) {
    const minF = tex ? tex.minFilter : 'linear', magF = tex ? tex.magFilter : 'linear', ws = tex ? tex.wrapS : 'clamp', wt = tex ? tex.wrapT : 'clamp';
    const key = `${minF}|${magF}|${ws}|${wt}`;
    let s = this._samplers.get(key);
    if (!s) {
      const addr = v => v === 'repeat' ? 'repeat' : v === 'mirror' ? 'mirror-repeat' : 'clamp-to-edge';
      s = this.device.createSampler({ addressModeU: addr(ws), addressModeV: addr(wt), magFilter: magF === 'nearest' ? 'nearest' : 'linear', minFilter: minF === 'nearest' ? 'nearest' : 'linear' });
      this._samplers.set(key, s);
    }
    return s;
  }
  _textureBindGroup(tex) {
    const g = this._texture(tex), key = (tex ? tex.id : 'white') + ':' + (tex ? tex.minFilter + tex.magFilter + tex.wrapS + tex.wrapT : 'default');
    let bg = this._textureBGs.get(key);
    if (!bg) {
      bg = this.device.createBindGroup({ layout: this._bgl2, entries: [{ binding: 0, resource: this._sampler(tex) }, { binding: 1, resource: g ? g.view : this._whiteView }] });
      this._textureBGs.set(key, bg); this.stats.bindGroups = this._textureBGs.size;
    }
    return bg;
  }

  /* ================================================================ 描画 */
  _writeObject(mesh, slot) {
    const d = this._objectData, base = slot * (this._objectStride / 4), w = mesh._world;
    for (let i = 0; i < 16; i++) d[base + i] = w[i];
    mat4.normalMatrix(_n9, w);
    d[base + 16] = _n9[0]; d[base + 17] = _n9[1]; d[base + 18] = _n9[2]; d[base + 19] = 0;
    d[base + 20] = _n9[3]; d[base + 21] = _n9[4]; d[base + 22] = _n9[5]; d[base + 23] = 0;
    d[base + 24] = _n9[6]; d[base + 25] = _n9[7]; d[base + 26] = _n9[8]; d[base + 27] = 0;
    d[base + 28] = 0; d[base + 29] = 0; d[base + 30] = 0; d[base + 31] = 1;
    const mat = mesh.material;
    d[base + 32] = mat.color[0]; d[base + 33] = mat.color[1]; d[base + 34] = mat.color[2]; d[base + 35] = mat.opacity;
    d[base + 36] = mat.emissive[0]; d[base + 37] = mat.emissive[1]; d[base + 38] = mat.emissive[2]; d[base + 39] = mat.shininess;
    d[base + 40] = mat.specular; d[base + 41] = mat.alphaTest; d[base + 42] = mat.unlit ? 1 : 0; d[base + 43] = mat.map ? 1 : 0;
  }
  _writeFrame(camera, scene, dirs, pts, ambient, time) {
    const d = this._frameData, vp = camera.viewProjection;
    for (let i = 0; i < 16; i++) d[i] = vp[i];
    d[16] = camera._world[12]; d[17] = camera._world[13]; d[18] = camera._world[14]; d[19] = 0;
    d[20] = ambient[0]; d[21] = ambient[1]; d[22] = ambient[2]; d[23] = 0;
    for (let i = 0; i < MAX_DIR; i++) {
      const l = dirs[i], o = 24 + i * 4;
      if (l) { const dd = l.direction, len = Math.hypot(dd[0], dd[1], dd[2]) || 1; d[o] = dd[0] / len; d[o + 1] = dd[1] / len; d[o + 2] = dd[2] / len; d[o + 3] = 0; d[32 + i * 4] = l.color[0] * l.intensity; d[32 + i * 4 + 1] = l.color[1] * l.intensity; d[32 + i * 4 + 2] = l.color[2] * l.intensity; }
      else { d[o] = 0; d[o + 1] = -1; d[o + 2] = 0; d[o + 3] = 0; d[32 + i * 4] = d[32 + i * 4 + 1] = d[32 + i * 4 + 2] = 0; }
    }
    for (let i = 0; i < MAX_POINT; i++) {
      const l = pts[i], o = 40 + i * 4;
      if (l) { d[o] = l._world[12]; d[o + 1] = l._world[13]; d[o + 2] = l._world[14]; d[o + 3] = l.range; d[72 + i * 4] = l.color[0] * l.intensity; d[72 + i * 4 + 1] = l.color[1] * l.intensity; d[72 + i * 4 + 2] = l.color[2] * l.intensity; d[72 + i * 4 + 3] = 0; }
      else { d[o] = d[o + 1] = d[o + 2] = 0; d[o + 3] = 1; d[72 + i * 4] = d[72 + i * 4 + 1] = d[72 + i * 4 + 2] = 0; }
    }
    d[104] = dirs.length; d[105] = pts.length; d[106] = time || 0; d[107] = 0;
    const fog = scene.fog && scene.fog.enabled ? scene.fog : null;
    if (fog) { d[108] = fog.color[0]; d[109] = fog.color[1]; d[110] = fog.color[2]; d[111] = fog.near; d[112] = fog.far; d[113] = fog.heightFalloff || 0; d[114] = fog.baseHeight || 0; d[115] = 1; }
    else { d[108] = d[109] = d[110] = 0; d[111] = 0; d[112] = 1; d[113] = 0; d[114] = 0; d[115] = 0; }
    this.device.queue.writeBuffer(this._frameUBO, 0, d);
  }

  render(scene, camera, ctx = {}) {
    if (this.disposed) throw new MassiveEngineError('レンダラは破棄済みです。', 'E_DISPOSED');
    if (!this.ready || this.lost) return false;
    const W = this.canvas.width, H = this.canvas.height; if (!(W > 0 && H > 0)) return false;
    const st = this.stats; for (const k of Object.keys(st)) if (typeof st[k] === 'number' && k !== 'pipelines' && k !== 'bindGroups' && k !== 'programs') st[k] = 0;
    const t0 = now();
    scene.updateMatrices();
    camera.updateCamera(W / Math.max(1, H));
    this.frustum.setFromMatrix(camera.viewProjection);
    const lists = scene.collect(this._lists);
    const cam = [camera._world[12], camera._world[13], camera._world[14]];
    // ライト
    const ambient = [0, 0, 0], dirs = [], pts = [];
    for (const l of lists.lights) {
      if (l.type === 'AmbientLight') { ambient[0] += l.color[0] * l.intensity; ambient[1] += l.color[1] * l.intensity; ambient[2] += l.color[2] * l.intensity; }
      else if (l.type === 'DirectionalLight') dirs.push(l);
      else if (l.type === 'PointLight') { l.updateWorldMatrix(); pts.push(l); }
    }
    if (pts.length > MAX_POINT) pts.sort((a, b) => Math.hypot(a._world[12] - cam[0], a._world[13] - cam[1], a._world[14] - cam[2]) - Math.hypot(b._world[12] - cam[0], b._world[13] - cam[1], b._world[14] - cam[2]));
    dirs.length = Math.min(dirs.length, MAX_DIR); pts.length = Math.min(pts.length, MAX_POINT);
    // 可視物の収集
    const opaque = [], transp = [];
    for (const m of lists.meshes) {
      if (!m.visible || m.geometry.mode !== 'triangles') { st.skipped++; continue; }
      if (m.frustumCulled) { m.updateWorldBounds(); if (!this.frustum.intersectsAABB(m.wmin, m.wmax)) { st.culledObjects++; continue; } }
      if (this.visibilityFilter && !this.visibilityFilter(m, camera)) { st.visibilityCulled++; continue; }
      st.visibleObjects++; (m.material.transparent ? transp : opaque).push(m);
    }
    for (const m of lists.instanced) { if (m.geometry.mode !== 'triangles' || !m.count) { st.skipped++; continue; } st.visibleObjects++; (m.material.transparent ? transp : opaque).push(m); }
    const dist = o => { const w = o._world; return Math.hypot(w[12] - cam[0], w[13] - cam[1], w[14] - cam[2]); };
    opaque.sort((a, b) => ((a.renderOrder || 0) - (b.renderOrder || 0)) || (a.material.id - b.material.id) || (a.geometry.id - b.geometry.id));
    transp.sort((a, b) => ((a.renderOrder || 0) - (b.renderOrder || 0)) || (dist(b) - dist(a)));
    const total = opaque.length + transp.length;
    this._ensureObjectCapacity(Math.max(1, total));
    // コマンド
    let encoder, pass, swap;
    try {
      encoder = this.device.createCommandEncoder({ label: 'massive-frame' });
      swap = this.context.getCurrentTexture();
      this._ensureDepth(W, H); this._ensureColorTarget(W, H);
      pass = encoder.beginRenderPass({
        colorAttachments: [{ view: this._colorView, clearValue: { r: scene.background[0], g: scene.background[1], b: scene.background[2], a: 1 }, loadOp: 'clear', storeOp: 'store' }],
        depthStencilAttachment: { view: this._depthView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' }
      });
    } catch (e) { throw new MassiveEngineError('WebGPU のレンダーパス開始に失敗: ' + (e && e.message ? e.message : e), 'E_WEBGPU_RENDER', e); }
    this._writeFrame(camera, scene, dirs, pts, ambient, ctx.time || 0);
    pass.setBindGroup(0, this._frameBG);
    let slot = 0;
    const draw = (o, transparent) => {
      const mat = o.material, instanced = o.type === 'InstancedMesh';
      const g = this._geometry(o.geometry);
      const flags = { instanced, uv: !!g.uv, vcolor: !!(mat.vertexColors && g.color) };
      const entry = this._pipeline(flags, { blend: transparent ? (mat.blending === 'additive' ? 'additive' : 'alpha') : 'none', doubleSided: mat.doubleSided, depthWrite: mat.depthWrite, depthTest: mat.depthTest });
      pass.setPipeline(entry.pipeline);
      pass.setBindGroup(1, this._objectBG, [slot * this._objectStride]);
      pass.setBindGroup(2, this._textureBindGroup(mat.map));
      pass.setVertexBuffer(entry.slots.position, g.position);
      pass.setVertexBuffer(entry.slots.normal, g.normal);
      if (flags.uv) pass.setVertexBuffer(entry.slots.uv, g.uv);
      if (flags.vcolor) pass.setVertexBuffer(entry.slots.color, g.color);
      if (instanced) { const ig = this._instanced(o); pass.setVertexBuffer(entry.slots.matrix, ig.matrix); pass.setVertexBuffer(entry.slots.instColor, ig.color); }
      if (g.index) { pass.setIndexBuffer(g.index, g.indexFormat); if (instanced) pass.drawIndexed(g.indexCount, o.count); else pass.drawIndexed(g.indexCount); }
      else if (instanced) pass.draw(g.vertexCount, o.count); else pass.draw(g.vertexCount);
      this._writeObject(o, slot); slot++;
      st.drawCalls++; st.triangles += g.triangleCount * (instanced ? o.count : 1); st.vertices += g.vertexCount * (instanced ? o.count : 1); if (instanced) st.instances += o.count;
    };
    for (const o of opaque) draw(o, false);
    for (const o of transp) draw(o, true);
    pass.end();
    // オフスクリーン → スワップチェーンへブリット
    const blit = encoder.beginRenderPass({ colorAttachments: [{ view: swap.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }] });
    blit.setPipeline(this._blitPipeline); blit.setBindGroup(0, this._colorBindGroup); blit.draw(3); blit.end();
    const used = slot;
    if (used > 0) this.device.queue.writeBuffer(this._objectUBO, 0, this._objectData.subarray(0, used * (this._objectStride / 4)));
    this.device.queue.submit([encoder.finish()]);
    st.programs = this._shaderModules.size; st.pipelines = this._pipelines.size;
    st.uploadMs = now() - t0; st.uploadBytes = used * this._objectStride + FRAME_BYTES; st.uniformBytes = st.uploadBytes;
    st.geometries = this._countResources('geometry'); st.textures = this._countResources('texture');
    st.gpuBytes = this._estimateGpuBytes();
    return true;
  }
  _countResources(kind) { let n = 0; for (const r of this._resources) { if (kind === 'geometry' && r.positions) n++; else if (kind === 'texture' && r.wrapS !== undefined) n++; } return n; }
  _estimateGpuBytes() { let b = this._registry.bytes + FRAME_BYTES + this._objectStride * this._objectSlots; for (const r of this._resources) { if (r.positions) { const g = r._gpu.get(this); if (g) b += (g.position ? g.position.size : 0) + (g.index ? g.index.size : 0) + (g.normal ? g.normal.size : 0) + (g.uv ? g.uv.size : 0) + (g.color ? g.color.size : 0); } else if (r.wrapS !== undefined) { const g = r._gpu.get(this); if (g) b += g.width * g.height * 4; } else if (r.matrices) { const ig = r._gpu.get(this); if (ig) b += ig.capacity * 80; } } if (this._depthTexture) b += this._depthSize[0] * this._depthSize[1] * 4; return b; }

  /* ================================================================ 読み戻し */
  readPixels() { throw new MassiveEngineError('WebGPU の読み戻しは非同期です。readPixelsAsync() を使ってください。', 'E_BACKEND_UNSUPPORTED'); }
  async readPixelsAsync(x = 0, y = 0, w = this.canvas.width, h = this.canvas.height) {
    if (!this.ready || this.lost) throw new MassiveEngineError('WebGPU バックエンドが利用できません。', 'E_BACKEND_NOT_READY');
    const tex = this._colorTexture; // オフスクリーン（ブリット前）なので提示後も内容が保持される
    if (!tex) throw new MassiveEngineError('描画してから captureAsync() を呼んでください。', 'E_BACKEND_STATE');
    const bytesPerRow = Math.ceil(w * 4 / 256) * 256;
    const buffer = this.device.createBuffer({ size: bytesPerRow * h, usage: U().COPY_DST | U().MAP_READ });
    const encoder = this.device.createCommandEncoder({ label: 'readback' });
    encoder.copyTextureToBuffer({ texture: tex, origin: { x, y } }, { buffer, bytesPerRow }, { width: w, height: h });
    this.device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1);
    const src = new Uint8Array(buffer.getMappedRange()), out = new Uint8Array(w * h * 4);
    for (let row = 0; row < h; row++) out.set(src.subarray(row * bytesPerRow, row * bytesPerRow + w * 4), row * w * 4);
    buffer.unmap(); buffer.destroy();
    // WebGL の readPixels と同じ RGBA 順に揃える（キャンバスが BGRA の場合）
    if (this.format === 'bgra8unorm' || this.format === 'bgra8unorm-srgb') for (let i = 0; i < out.length; i += 4) { const t = out[i]; out[i] = out[i + 2]; out[i + 2] = t; }
    return out;
  }

  /* ================================================================ 破棄 */
  dispose() {
    if (this.disposed) return;
    this.disposed = true; this.ready = false;
    this._registry.disposeAll();
    for (const r of Array.from(this._resources)) { if (r.positions) this._freeGeometry(r); else if (r.matrices) this._freeInstanced(r); else if (r.wrapS !== undefined) this._freeTexture(r); }
    this._resources.clear();
    if (this._depthTexture) { this._depthTexture.destroy(); this._depthTexture = null; }
    if (this._colorTexture) { this._colorTexture.destroy(); this._colorTexture = null; }
    if (this._whiteTexture) { this._whiteTexture.destroy(); this._whiteTexture = null; }
    if (this._frameUBO) { this._frameUBO.destroy(); this._frameUBO = null; }
    if (this._objectUBO) { this._objectUBO.destroy(); this._objectUBO = null; }
    this._pipelines.clear(); this._shaderModules.clear(); this._samplers.clear(); this._textureBGs.clear();
    if (this.device) { try { this.device.destroy(); } catch (_) { /* 既に lost */ } }
    this.device = null; this.adapter = null; this.context = null;
    super.dispose();
  }
}
