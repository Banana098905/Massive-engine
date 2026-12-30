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
 * 2026-12-30 移植: PBR 直接光（GGX）+ 法線/材質マップ + クリアコート + UV変換 +
 * スポットライト + 方向光シャドウマップ（単一・3x3 PCF）+ IBL（equirect+SH）+
 * トーンマッピング/ブルーム（HDR オフスクリーン）。品質段は影サイズ/ブルーム
 * 反復の上限として効く（ctx.quality）。既定バックエンドは WebGL2 のまま。
 *
 * 未対応（明示・PARTIAL）: CSM/PCSS、点/スポット影、異方性、反射プローブ、
 * キューブ直接サンプル、SSR/TAA/AO/DOF/モーションブラー等のポスト、
 * モーフ、ライン描画、水/ガラス/鏡の表面シェーダ、テクスチャミップ生成
 * （事前計算ミップは転送する）。未対応ポストは stats.postUnsupported に出す。
 * 実GPU・実ブラウザは未確認（NOT VERIFIED）。詳細は WEBGPU_GUIDE.md。
 */
import { RendererBackend } from '../interface.js';
import { MassiveEngineError, now } from '../../util.js';
import { mat4, Frustum } from '../../math.js';
import { detectWebGPUCapabilities } from '../capabilities.js';
import { ResourceRegistry, BufferResource, TextureResource, ShaderResource, RenderTargetResource } from '../resources.js';
import { ComputePipeline, ComputePipelineEntry, ComputeBindGroup, StorageBuffer, parseWorkgroupSize, normalizeWorkgroupSize, hashString, validateComputeDescriptor, COMPUTE_DEFAULT_ENTRY_POINT, COMPUTE_DEFAULT_WORKGROUP_SIZE } from '../compute.js';
import { frustumPlaneArray, cullInstancesCPU, AUTO_GPU_THRESHOLD, AUTO_CPU_THRESHOLD } from '../../gpu-culling.js';
import { instancedCullingShader, CULL_WORKGROUP_SIZE } from '../../gpu-culling-shaders.js';
import { hzbBuildShader, HZB_WORKGROUP_SIZE } from '../../hzb-shaders.js';
import { MeshletVisibilityBuffer, MeshletCullingPipeline, MeshletLODSelector, cullMeshletsCPU, MESHLET_WORKGROUP_SIZE, MESHLET_AUTO_GPU_THRESHOLD } from '../../meshlet.js';
import { meshletRenderShader, meshletCullingShader, MESHLET_CULL_WORKGROUP } from '../../meshlet-shaders.js';
import { gpuDrivenComputeShader, gpuDrivenRenderShader, GPU_DRIVEN_WORKGROUP } from '../../gpu-driven-shaders.js';
import { generateDrawCommandsCPU } from '../../gpu-driven.js';
import { wgslModule, wgslShadowVertex, wgslPostModule, wgslBloomModule, FRAME_LAYOUT, OBJECT_LAYOUT, FRAME_BYTES as WGSL_FRAME_BYTES, OBJECT_BYTES as WGSL_OBJECT_BYTES, applyWebGPUClipCorrection } from './webgpu-shaders.js';
import { EnvironmentMap, deriveAnalyticEnvironment, analyticEnvironmentKey } from '../../ibl.js';
import { capPostEffectSettings, normalizeQualitySettings } from '../../quality.js';
import { normalizeAnisotropySettings, isIdentityUvTransform } from '../../anisotropy.js';

const MAX_DIR = 2, MAX_POINT = 8, MAX_SPOT = 4;
const FRAME_BYTES = WGSL_FRAME_BYTES;
const OBJECT_BYTES = WGSL_OBJECT_BYTES;
const _lv = new Float64Array(16), _lp = new Float64Array(16), _lvp = new Float64Array(16);
const INITIAL_OBJECT_SLOTS = 1024;
const COLUMN_CORNER = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
const _n9 = new Float64Array(9);
const _bmin = new Float64Array(3), _bmax = new Float64Array(3);

const align4 = n => Math.ceil(n / 4) * 4;
const U = () => (typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage : {});
const TEX = () => (typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage : {});
const SH = () => (typeof GPUShaderStage !== 'undefined' ? GPUShaderStage : {});

function emptyStats() {
  return {
    backend: 'webgpu', drawCalls: 0, triangles: 0, instances: 0, visibleObjects: 0, culledObjects: 0, visibleChunks: 0, culledChunks: 0,
    shadowDrawCalls: 0, uploadMs: 0, uploadBytes: 0, vertices: 0, textureBytes: 0, visibilityCulled: 0, programs: 0, pipelines: 0, bindGroups: 0,
    geometries: 0, textures: 0, gpuBytes: 0, shadows: false, shadowCascades: 0, gpuMs: null, gpuTimer: false, uniformBytes: 0, skipped: 0, lastError: null,
    computePipelines: 0, computeDispatches: 0, computeInvocations: 0, computePasses: 0, storageBuffers: 0, storageBytes: 0,
    computeUploadBytes: 0, readbacks: 0, readbackBytes: 0, particleSystems: 0, particleInstances: 0,
    indirectDraws: 0, gpuCulledMeshes: 0, culledInstances: 0, skinnedMeshes: 0, skinningDispatches: 0, meshletDraws: 0, meshletClusters: 0, gpuDrivenDraws: 0,
    // 2026-12-30: PBR/影/IBL/ポスト + 描画状態の計測（速さの数値確認用）
    pbrDrawCalls: 0, shadowMapSize: 0, stateChanges: 0, pipelineSets: 0, bindGroupSets: 0,
    vertexBufferSets: 0, indexBufferSets: 0, materialBindGroupCacheHits: 0,
    ibl: 'off', post: 'off', postUnsupported: [], wgslErrors: []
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
    this._computePipelines = new Map(); this._storageBuffers = new Set();
    this._particleSystems = new Set();
    this._skinningSystems = new Set(); this.skinningTiming = false;
    this.cullingMode = 'disabled'; this.cullingTiming = false; this._cullingPipeline = null; this._cullingInitPromise = null;
    this.occlusionMode = 'off'; this.frustumCullingEnabled = true; this.occlusionTiming = false;
    this.occlusionTemporalThreshold = 0.05;
    this._hzb = null; this._hzbPipeline = null; this._hzbInitPromise = null; this._hzbCamera = null; this._hzbBuilds = 0;
    this.meshletMode = 'auto'; this.meshletOptions = { frustum: true, occlusion: true, normalCone: true, lod: true }; this.meshletTiming = false;
    this._meshletPipelines = null; this._meshletInitPromise = null; this._meshletCache = new Map();
    this._gpuDriven = null; this._gpuDrivenPipelines = null; this._gpuDrivenInitPromise = null; this._gpuDrivenBG = null;
    this._gpuDrivenRenderCache = new Map(); this.gpuDrivenTiming = false; this._hzbGeneration = 0; this._gpuDrivenDrawMode = 'indirect'; this._gpuDrivenCpuCounts = null; this._gpuDrivenQuerySet = null; this._gpuDrivenResolve = null; this._cameraRef = null;
    this.onDeviceLost = this.opts.onDeviceLost || null;
    this._disposedHandles = new Set();
    this._colorFormat = null; this._shadowTexture = null; this._shadowView = null; this._shadowSize = 0; this._shadowGen = 0;
    this._autoEnv = null; this._autoEnvKey = ''; this._env = null;
    this._bloomA = null; this._bloomB = null; this._bloomSize = [0, 0];
    this._lastPipelineKey = null; this._lastPipelineEntry = null;
  }

  /* ================================================================ 初期化 */
  get initialized() { return this.ready; }
  get capabilities() { return this._capabilities || { backend: 'webgpu', pending: true, limits: {}, extensions: {}, features: { core: {}, enhanced: {}, optional: {} }, tiers: { core: [], enhanced: [], optional: [] } }; }
  get statistics() { return Object.assign({}, this.stats, { backend: 'webgpu', resources: this._registry.size, resourceBytes: this._registry.bytes, resourceStats: this._registry.stats() }); }
  get shadowSupported() { return true; } // 方向光1灯の単一シャドウマップ（CSM/PCSS/点スポット影は未対応）
  /** WebGPU は GPU Compute を実行できる（実装可否はデバイス/アダプタに依存）。 */
  get computeSupported() { return true; }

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
    // group2: sampler + map/normal/rough/metal/ao/emissive/env/brdf + 影比較サンプラー/深度
    const texEntry = binding => ({ binding, visibility: SH().FRAGMENT, texture: { sampleType: 'float' } });
    const bgl2 = this._bgl2 = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: SH().FRAGMENT, sampler: { type: 'filtering' } },
      texEntry(1), texEntry(2), texEntry(3), texEntry(4), texEntry(5), texEntry(6), texEntry(7), texEntry(8),
      { binding: 9, visibility: SH().FRAGMENT, sampler: { type: 'comparison' } },
      { binding: 10, visibility: SH().FRAGMENT, texture: { sampleType: 'depth' } }
    ] });
    this._pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, bgl2] });
    this._frameBG = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: this._frameUBO } }] });
    this._objectBG = device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: { buffer: this._objectUBO, offset: 0, size: this._objectStride } }] });
    this._whiteTexture = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: TEX().TEXTURE_BINDING | TEX().COPY_DST });
    device.queue.writeTexture({ texture: this._whiteTexture }, new Uint8Array([255, 255, 255, 255]), { bytesPerRow: 4 }, { width: 1, height: 1 });
    this._whiteView = this._whiteTexture.createView();
    this._flatNormalTexture = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: TEX().TEXTURE_BINDING | TEX().COPY_DST });
    device.queue.writeTexture({ texture: this._flatNormalTexture }, new Uint8Array([128, 128, 255, 255]), { bytesPerRow: 4 }, { width: 1, height: 1 });
    this._flatNormalView = this._flatNormalTexture.createView();
    this._shadowSampler = device.createSampler({ compare: 'less-equal', magFilter: 'linear', minFilter: 'linear' });
    // 影が無いフレーム用のダミー深度（1.0 でクリア済み = 全部照らされる）
    this._dummyShadowTexture = device.createTexture({ size: [1, 1], format: 'depth32float', usage: TEX().RENDER_ATTACHMENT | TEX().TEXTURE_BINDING, label: 'dummy-shadow' });
    this._dummyShadowView = this._dummyShadowTexture.createView();
    {
      const enc = device.createCommandEncoder({ label: 'dummy-shadow-clear' });
      const pass = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: this._dummyShadowView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' } });
      pass.end();
      device.queue.submit([enc.finish()]);
    }
    this._shadowPipelines = new Map();
    this._depthTexture = null; this._depthView = null; this._depthSize = [0, 0];
    // 画面へ直接描かず、一度オフスクリーンへ描いてからポスト（トーンマッピング/
    // ブルーム合成、無効時は素通し）でスワップチェーンへ出す。読み戻し
    // （captureAsync）が提示タイミングに依存しない。HDR ポスト有効時は
    // オフスクリーンを rgba16float にする（1.0 超えを保持）。
    this._colorFormat = this.format;
    const postModule = this._shaderModuleChecked(wgslPostModule(), 'massive-post');
    this._postBGL = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: SH().FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 1, visibility: SH().FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 2, visibility: SH().FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 3, visibility: SH().FRAGMENT, buffer: { type: 'uniform' } }
    ] });
    this._postPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this._postBGL] }),
      vertex: { module: postModule, entryPoint: 'vsMain' },
      fragment: { module: postModule, entryPoint: 'fsMain', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: undefined
    });
    this._postUBO = device.createBuffer({ size: 32, usage: U().UNIFORM | U().COPY_DST, label: 'post-uniforms' });
    const bloomModule = this._shaderModuleChecked(wgslBloomModule(), 'massive-bloom');
    this._bloomBGL = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: SH().FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 1, visibility: SH().FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 2, visibility: SH().FRAGMENT, buffer: { type: 'uniform' } }
    ] });
    this._bloomPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this._bloomBGL] }),
      vertex: { module: bloomModule, entryPoint: 'vsMain' },
      fragment: { module: bloomModule, entryPoint: 'fsMain', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: undefined
    });
    this._bloomUBO = device.createBuffer({ size: 32, usage: U().UNIFORM | U().COPY_DST, label: 'bloom-uniforms' });
    this._blitSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this._colorTexture = null; this._colorView = null; this._colorSize = [0, 0];
  }

  _ensureColorTarget(width, height, format = this.format) {
    if (this._colorTexture && this._colorSize[0] === width && this._colorSize[1] === height && this._colorFormat === format) return;
    if (this._colorTexture) this._colorTexture.destroy();
    this._colorFormat = format;
    this._colorTexture = this.device.createTexture({ size: [width, height], format, usage: TEX().RENDER_ATTACHMENT | TEX().TEXTURE_BINDING | TEX().COPY_SRC, label: 'offscreen-color' });
    this._colorView = this._colorTexture.createView();
    this._colorSize = [width, height];
  }

  /** 方向光シャドウマップ（depth32float）。サイズ変更で材質バインドグループを無効化する。 */
  _ensureShadowMap(size) {
    const maxTex = (this.device.limits && this.device.limits.maxTextureDimension2D) || 8192;
    const s = Math.max(64, Math.min(4096, maxTex, Math.round(size) || 1024));
    if (this._shadowTexture && this._shadowSize === s) return s;
    if (this._shadowTexture) this._shadowTexture.destroy();
    this._shadowTexture = this.device.createTexture({ size: [s, s], format: 'depth32float', usage: TEX().RENDER_ATTACHMENT | TEX().TEXTURE_BINDING, label: 'directional-shadow' });
    this._shadowView = this._shadowTexture.createView();
    this._shadowSize = s; this._shadowGen++;
    this._textureBGs.clear();
    return s;
  }

  _ensureBloomTargets(width, height) {
    const w = Math.max(1, width >> 1), h = Math.max(1, height >> 1);
    if (this._bloomA && this._bloomSize[0] === w && this._bloomSize[1] === h) return;
    for (const t of [this._bloomA, this._bloomB]) if (t) t.texture.destroy();
    const mk = label => {
      const texture = this.device.createTexture({ size: [w, h], format: 'rgba16float', usage: TEX().RENDER_ATTACHMENT | TEX().TEXTURE_BINDING, label });
      return { texture, view: texture.createView() };
    };
    this._bloomA = mk('bloom-a'); this._bloomB = mk('bloom-b');
    this._bloomSize = [w, h];
  }

  /** WGSL モジュールを作り、コンパイル結果を非同期で stats.wgslErrors へ記録する（実ブラウザのみ意味を持つ）。 */
  _shaderModuleChecked(code, label) {
    const m = this.device.createShaderModule({ code, label });
    if (m && typeof m.getCompilationInfo === 'function') {
      m.getCompilationInfo().then(info => {
        for (const msg of (info && info.messages) || []) {
          if (msg.type === 'error') {
            const text = label + ' ' + (msg.lineNum || 0) + ':' + (msg.linePos || 0) + ' ' + msg.message;
            if (!this.stats.wgslErrors.includes(text)) this.stats.wgslErrors.push(text);
            this.stats.lastError = text;
            if (typeof console !== 'undefined') console.error('WebGPU WGSL error: ' + text);
          }
        }
      }).catch(() => { /* コンパイル情報が取れない環境では記録しない（偽らない） */ });
    }
    return m;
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
    this._depthTexture = this.device.createTexture({ size: [width, height], format: 'depth24plus', usage: TEX().RENDER_ATTACHMENT | TEX().TEXTURE_BINDING });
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
    const maxBufferSize = this.device.limits.maxBufferSize || 0;
    if (maxBufferSize && bytes > maxBufferSize) throw new MassiveEngineError('createBuffer: ' + bytes + ' bytes は GPU の maxBufferSize (' + maxBufferSize + ') を超えています。', 'E_BUFFER_LIMIT');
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
      position: this._makeBuffer(geo.positions, U().VERTEX | U().STORAGE),
      normal: geo.normals ? this._makeBuffer(geo.normals, U().VERTEX | U().STORAGE) : null,
      uv: geo.uvs ? this._makeBuffer(geo.uvs, U().VERTEX | U().STORAGE) : null,
      color: geo.colors ? this._makeBuffer(geo.colors, U().VERTEX | U().STORAGE) : null,
      tangent: geo.tangents ? this._makeBuffer(geo.tangents, U().VERTEX | U().STORAGE) : null,
      index: geo.indices ? this._makeBuffer(geo.indices, U().INDEX) : null,
      indexFormat: geo.indices instanceof Uint32Array ? 'uint32' : 'uint16',
      indexCount: geo.indexCount, vertexCount: geo.vertexCount, triangleCount: geo.triangleCount
    };
    geo._gpu.set(this, g); this._resources.add(geo);
    return g;
  }
  _freeGeometry(geo) {
    const g = geo._gpu.get(this); if (!g) return;
    for (const b of [g.position, g.normal, g.uv, g.color, g.tangent, g.index]) if (b) b.destroy();
    geo._gpu.delete(this); this._resources.delete(geo);
  }
  _textureData(tex) {
    const w = tex.width, h = tex.height, src = tex.source;
    if (!(w > 0 && h > 0)) return null;
    // 事前計算ミップ（IBL の GGX 事前フィルタ等）があれば全レベル転送する。
    // ミップ生成自体はしない（無いテクスチャはレベル0のみ。PARTIAL）。
    const mips = (tex.mipLevels && tex.mipLevels.length > 1) ? tex.mipLevels : null;
    const gpuTex = this.device.createTexture({ size: [w, h], format: 'rgba8unorm', mipLevelCount: mips ? mips.length : 1, usage: TEX().TEXTURE_BINDING | TEX().COPY_DST | TEX().RENDER_ATTACHMENT });
    if (src && src.data) {
      let data = src.data instanceof Uint8Array ? src.data : new Uint8Array(src.data.buffer, src.data.byteOffset, src.data.length);
      if (tex.flipY) { const flipped = new Uint8Array(data.length); for (let y = 0; y < h; y++) flipped.set(data.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4); data = flipped; }
      this.device.queue.writeTexture({ texture: gpuTex }, data, { bytesPerRow: w * 4, rowsPerImage: h }, { width: w, height: h });
      if (mips) for (let i = 1; i < mips.length; i++) {
        const lv = mips[i];
        this.device.queue.writeTexture({ texture: gpuTex, mipLevel: i }, lv.data, { bytesPerRow: lv.width * 4, rowsPerImage: lv.height }, { width: lv.width, height: lv.height });
      }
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
    this._textureBGs.clear(); // 破棄テクスチャを参照する材質バインドグループを残さない
  }
  _instanced(mesh) {
    const need = Math.max(1, mesh.count);
    let ig = mesh._gpu.get(this);
    if (!ig || ig.capacity < need) {
      if (ig) this._freeInstanced(mesh);
      ig = {
        matrix: this.device.createBuffer({ size: align4(need * 64), usage: U().VERTEX | U().COPY_DST | U().STORAGE | U().COPY_SRC }),
        color: this.device.createBuffer({ size: align4(need * 16), usage: U().VERTEX | U().COPY_DST | U().STORAGE | U().COPY_SRC }),
        capacity: need, dirty: true, cull: null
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
    this._freeInstancedCulling(ig);
    ig.matrix.destroy(); ig.color.destroy(); mesh._gpu.delete(this); this._resources.delete(mesh);
  }

  /* ================================================================ GPU Culling（P3-C） */
  /** GPU Culling を使う前に呼ぶ（CullingManager が自動で開始する）。未使用時はパイプラインを作らない。 */
  prepareInstancedCulling() {
    if (this._cullingPipeline) return Promise.resolve(this._cullingPipeline);
    if (this._cullingInitPromise) return this._cullingInitPromise;
    // Compute Pipeline を作れないデバイス（テスト用モック等）では Culling を無効のままにする。
    if (typeof this.device.createComputePipeline !== 'function' && typeof this.device.createComputePipelineAsync !== 'function') return Promise.resolve(null);
    this._cullingInitPromise = this.createComputePipeline({
      code: instancedCullingShader(CULL_WORKGROUP_SIZE), entryPoint: 'main',
      label: 'instanced-culling', workgroupSize: [CULL_WORKGROUP_SIZE, 1, 1]
    }).then(pl => { this._cullingPipeline = pl; this._cullingInitPromise = null; return pl; }, e => { this._cullingInitPromise = null; throw e; });
    return this._cullingInitPromise;
  }
  /* ---------------- HZB（P4-A） ---------------- */
  /** HZB 生成パイプラインを準備する（Occlusion 使用時のみ）。 */
  prepareHZB() {
    if (this._hzbPipeline) return Promise.resolve(this._hzbPipeline);
    if (this._hzbInitPromise) return this._hzbInitPromise;
    this._hzbInitPromise = (async () => {
      if (typeof this.device.createComputePipeline !== 'function' && typeof this.device.createComputePipelineAsync !== 'function') return null;
      const code = hzbBuildShader();
      const depthToLevel = await this.createComputePipeline({ code, entryPoint: 'depthToLevel', label: 'hzb-depth', workgroupSize: [HZB_WORKGROUP_SIZE, HZB_WORKGROUP_SIZE, 1] });
      const downsample = await this.createComputePipeline({ code, entryPoint: 'downsample', label: 'hzb-downsample', workgroupSize: [HZB_WORKGROUP_SIZE, HZB_WORKGROUP_SIZE, 1] });
      this._hzbPipeline = { depthToLevel, downsample };
      return this._hzbPipeline;
    })().finally(() => { this._hzbInitPromise = null; });
    return this._hzbInitPromise;
  }
  _destroyHZB() {
    if (!this._hzb) return false;
    this._hzb.texture.destroy();
    if (this._hzb.querySet) this._hzb.querySet.destroy();
    if (this._hzb.resolveBuffer) this._hzb.resolveBuffer.destroy();
    this._hzb = null; this._hzbCamera = null;
    return true;
  }
  _ensureHZB(width, height) {
    if (!this._hzbPipeline) return null;
    if (this._hzb && this._hzb.width === width && this._hzb.height === height) return this._hzb;
    this._destroyHZB();
    const UU = U(), TT = TEX();
    // 1 つの mip チェーンとして作る（書き込みは mip ごとの storage view、判定は full view を textureLoad(level)）。
    const levels = [];
    const baseW = Math.max(1, Math.ceil(width / 2)), baseH = Math.max(1, Math.ceil(height / 2));
    const mipCount = Math.min(12, Math.floor(Math.log2(Math.max(baseW, baseH))) + 1);
    for (let i = 0; i < mipCount; i++) levels.push({ width: Math.max(1, baseW >> i), height: Math.max(1, baseH >> i), view: null, bindGroup: null });
    const texture = this.device.createTexture({ size: [baseW, baseH], mipLevelCount: levels.length, format: 'r32float', usage: TT.STORAGE_BINDING | TT.TEXTURE_BINDING | TT.COPY_SRC, label: 'hzb-pyramid' });
    for (let i = 0; i < levels.length; i++) levels[i].view = texture.createView({ baseMipLevel: i, mipLevelCount: 1 });
    levels[0].bindGroup = this.device.createBindGroup({ layout: this._hzbPipeline.depthToLevel.handle.getBindGroupLayout(0), entries: [{ binding: 0, resource: this._depthView }, { binding: 1, resource: levels[0].view }] });
    for (let i = 1; i < levels.length; i++) levels[i].bindGroup = this.device.createBindGroup({ layout: this._hzbPipeline.downsample.handle.getBindGroupLayout(0), entries: [{ binding: 0, resource: levels[i - 1].view }, { binding: 1, resource: levels[i].view }] });
    let querySet = null, resolveBuffer = null;
    if (this.device.features && this.device.features.has('timestamp-query')) {
      querySet = this.device.createQuerySet({ type: 'timestamp', count: 2 });
      resolveBuffer = this.device.createBuffer({ size: 16, usage: (UU.QUERY_RESOLVE || 512) | UU.COPY_SRC, label: 'hzb-timestamps' });
    }
    this._hzbGeneration++;
    this._hzb = { width, height, levels, texture, fullView: texture.createView(), mipCount: levels.length, querySet, resolveBuffer };
    return this._hzb;
  }
  _encodeHZB(encoder) {
    const h = this._hzb; if (!h || !this._hzbPipeline) return false;
    const timing = this.occlusionTiming && !!h.querySet, last = h.levels.length - 1;
    for (let i = 0; i < h.levels.length; i++) {
      const lv = h.levels[i];
      let desc;
      if (timing && (i === 0 || i === last)) {
        const tw = { querySet: h.querySet };
        if (i === 0) tw.beginningOfPassWriteIndex = 0;
        if (i === last) tw.endOfPassWriteIndex = 1;
        desc = { timestampWrites: tw };
      }
      const pass = encoder.beginComputePass(desc);
      pass.setPipeline((i === 0 ? this._hzbPipeline.depthToLevel : this._hzbPipeline.downsample).handle);
      pass.setBindGroup(0, lv.bindGroup);
      pass.dispatchWorkgroups(Math.ceil(lv.width / HZB_WORKGROUP_SIZE), Math.ceil(lv.height / HZB_WORKGROUP_SIZE), 1);
      pass.end();
    }
    if (timing) encoder.resolveQuerySet(h.querySet, 0, 2, h.resolveBuffer, 0);
    this._hzbBuilds++;
    return true;
  }
  /** このフレームの深度から HZB を作る（次フレームの Occlusion 判定に使う）。 */
  _gpuDrivenOcclusionActive() { const m = this._gpuDriven; return !!(m && m.scene && m.scene.objectCount && m.effectiveMode === 'gpu' && m.options.occlusion !== false); }
  _hzbWanted() { return this.occlusionMode === 'gpu' || this._meshletOcclusionActive() || this._gpuDrivenOcclusionActive(); }
  _buildHZB(encoder, camera) {
    if (!this._hzbWanted() || !this._hzbPipeline) return false;
    if (!this._ensureHZB(this._depthSize[0], this._depthSize[1])) return false;
    const ok = this._encodeHZB(encoder);
    if (ok) this._hzbCamera = { viewProjection: Float32Array.from(camera.viewProjection), position: [camera._world[12], camera._world[13], camera._world[14]] };
    return ok;
  }
  /** 前フレーム HZB を今フレームのカメラで使ってよいか（時間的誤判定の防止）。 */
  _occlusionAllowed(camera) {
    if (!this._hzbWanted() || !this._hzb || !this._hzbCamera) return false;
    const a = this._hzbCamera.viewProjection, b = camera.viewProjection;
    let diff = 0;
    for (let i = 0; i < 16; i++) { const d = Math.abs(a[i] - b[i]); if (d > diff) diff = d; }
    return diff <= this.occlusionTemporalThreshold;
  }
  /** HZB level 0（最大深度の半解像度）を CPU へ読み戻す。ベンチ・検証用。 */
  async readHZBLevel0() {
    const h = this._hzb; if (!h) return null;
    const lv = h.levels[0], w = lv.width, ht = lv.height, device = this.device;
    const bytesPerRow = Math.ceil(w * 4 / 256) * 256;
    const staging = device.createBuffer({ size: bytesPerRow * ht, usage: U().MAP_READ | U().COPY_DST, label: 'hzb-readback' });
    try {
      const encoder = device.createCommandEncoder({ label: 'hzb-readback' });
      encoder.copyTextureToBuffer({ texture: h.texture, mipLevel: 0 }, { buffer: staging, bytesPerRow, rowsPerImage: ht }, { width: w, height: ht });
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1);
      const src = new Uint8Array(staging.getMappedRange()), out = new Float32Array(w * ht);
      for (let y = 0; y < ht; y++) out.set(new Float32Array(src.buffer, src.byteOffset + y * bytesPerRow, w), y * w);
      staging.unmap();
      return { width: w, height: ht, data: out };
    } finally { try { staging.destroy(); } catch (_) { /* noop */ } }
  }

  async readHZBTiming() {
    const h = this._hzb; if (!h || !h.querySet) return null;
    const staging = this.device.createBuffer({ size: 16, usage: U().MAP_READ | U().COPY_DST, label: 'hzb-timestamp-read' });
    try {
      const encoder = this.device.createCommandEncoder();
      encoder.copyBufferToBuffer(h.resolveBuffer, 0, staging, 0, 16);
      this.device.queue.submit([encoder.finish()]);
      await staging.mapAsync(typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1);
      const t = new BigUint64Array(staging.getMappedRange());
      const ms = t[1] > t[0] ? Number(t[1] - t[0]) / 1e6 : null;
      staging.unmap();
      return ms;
    } catch (e) { if (e && e.name === 'AbortError') return null; throw e; }
    finally { try { staging.destroy(); } catch (_) { /* noop */ } }
  }

  /* ---------------- GPU Driven Rendering（P4-C） ---------------- */
  _setGPUDriven(manager) { this._gpuDriven = manager; return manager; }
  _clearGPUDriven() { this._gpuDriven = null; this._resetGPUDrivenCache(); }
  _resetGPUDrivenCache() { this._gpuDrivenBG = null; this._gpuDrivenRenderCache.clear(); }
  prepareGPUDrivenSupport() {
    if (this._gpuDrivenPipelines) return Promise.resolve(this._gpuDrivenPipelines);
    if (this._gpuDrivenInitPromise) return this._gpuDrivenInitPromise;
    this._gpuDrivenInitPromise = (async () => {
      if (typeof this.device.createComputePipeline !== 'function' && typeof this.device.createComputePipelineAsync !== 'function') return null;
      const code = gpuDrivenComputeShader(GPU_DRIVEN_WORKGROUP), wg = [GPU_DRIVEN_WORKGROUP, 1, 1];
      this._gpuDrivenParams = this.device.createBuffer({ size: 256, usage: U().UNIFORM | U().COPY_DST, label: 'gpu-driven-params' });
      this._gpuDrivenPipelines = {
        lod: await this.createComputePipeline({ code, entryPoint: 'selectLod', workgroupSize: wg, label: 'gpu-driven-lod' }),
        cull: await this.createComputePipeline({ code, entryPoint: 'cullMeshlets', workgroupSize: wg, label: 'gpu-driven-cull' }),
        finalize: await this.createComputePipeline({ code, entryPoint: 'finalizeCommands', workgroupSize: wg, label: 'gpu-driven-finalize' })
      };
      if (this.device.features && this.device.features.has('timestamp-query')) {
        this._gpuDrivenQuerySet = this.device.createQuerySet({ type: 'timestamp', count: 2 });
        this._gpuDrivenResolve = this.device.createBuffer({ size: 16, usage: (U().QUERY_RESOLVE || 512) | U().COPY_SRC, label: 'gpu-driven-timestamps' });
      }
      return this._gpuDrivenPipelines;
    })().finally(() => { this._gpuDrivenInitPromise = null; });
    return this._gpuDrivenInitPromise;
  }
  _ensureGPUDrivenBindGroups(scene) {
    const view = (this._hzb && this._cameraRef && this._occlusionAllowed(this._cameraRef)) ? this._hzb.fullView : this._ensureHZBPlaceholder().view;
    const key = [scene.commands, scene.meshletData.meshlets, scene.objectsGpu.buffer, scene.instancesGpu.buffer, scene.visibility.meshLod].map(x => x && (x.id || x.gpuId || x)).join('|') + '|' + (this._hzb ? 'h' + this._hzbGeneration : 'p');
    if (this._gpuDrivenBG && this._gpuDrivenBG.key === key) return this._gpuDrivenBG;
    const res = {
      0: this._gpuDrivenParams,
      1: scene.objectsGpu.buffer, 2: scene.instancesGpu.buffer, 3: scene.meshletData.meshlets, 4: scene.meshletData.clusters,
      5: scene.visibility.meshLod, 6: scene.commands.commands, 7: scene.commands.args, 8: scene.commands.stats,
      9: view
    };
    const lodBG = this._gpuDrivenPipelines.lod.createBindGroup([0, 1, 2, 5, 8].map(binding => ({ binding, resource: res[binding] })));
    const cullBG = this._gpuDrivenPipelines.cull.createBindGroup([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(binding => ({ binding, resource: res[binding] })));
    const finalizeBG = this._gpuDrivenPipelines.finalize.createBindGroup([0, 7].map(binding => ({ binding, resource: res[binding] })));
    this._gpuDrivenBG = { key, lodBG, cullBG, finalizeBG, view };
    return this._gpuDrivenBG;
  }
  _writeGPUDrivenParams(scene, camera, occlusionOn) {
    const ab = new ArrayBuffer(256), f = new Float32Array(ab), u = new Uint32Array(ab);
    frustumPlaneArray(camera.viewProjection, f.subarray(0, 24));
    f[24] = camera._world[12]; f[25] = camera._world[13]; f[26] = camera._world[14]; f[27] = 0;
    const h = this._hzb;
    f[28] = h ? h.levels[0].width : 1; f[29] = h ? h.levels[0].height : 1; f[30] = h ? h.mipCount : 1; f[31] = h && occlusionOn ? 1 : 0;
    u[32] = scene.objectCount; u[33] = scene.groupCount; u[34] = scene.maxMeshletsPerObject; u[35] = scene.maxCommandsPerGroup;
    const mo = this._gpuDriven ? this._gpuDriven.options : {};
    u[36] = (occlusionOn ? 1 : 0) | (mo.frustum !== false ? 2 : 0) | (mo.normalCone !== false ? 4 : 0) | (mo.meshlet !== false ? 16 : 0) | (mo.lod !== false ? 32 : 0);
    u[37] = 0; u[38] = 0; u[39] = 0;
    f[40] = 0.0005; f[41] = 0.5; f[42] = 0.4; f[43] = 2.0;
    for (let k = 0; k < 16; k++) f[44 + k] = camera.viewProjection[k];
    f[60] = 0; f[61] = 0; f[62] = 0; f[63] = 0;
    this._gpuDrivenFlags = u[36]; this._gpuDrivenHZBAvailable = f[31];
    this.device.queue.writeBuffer(this._gpuDrivenParams, 0, ab);
  }
  /** RenderPass の前に GPU LOD 選択 + Meshlet カリング/コマンド生成をエンコードする。 */
  _prepareGPUDriven(encoder, camera) {
    const mgr = this._gpuDriven;
    if (!mgr || !mgr.scene || !this._gpuDrivenPipelines) return false;
    const scene = mgr.scene;
    if (!scene.objectCount || !scene.commands || !scene._committed) return false;
    const limit = this.device.limits.maxComputeWorkgroupsPerDimension || 65535;
    if (Math.ceil(scene.objectCount / GPU_DRIVEN_WORKGROUP) > limit || scene.maxMeshletsPerObject > limit) return false;
    this._cameraRef = camera;
    const t0 = now();
    scene.update();
    scene.commands.clear();
    const occlusionOn = mgr.options.occlusion !== false && !!this._hzb && this._occlusionAllowed(camera);
    const useGPU = mgr.effectiveMode === 'gpu' && mgr.options.indirect !== false;
    if (!useGPU) {
      // CPU フォールバック: 同じ規則で Draw Command を作り、直接描画する。
      const cpu = generateDrawCommandsCPU(scene, {
        frustum: this.frustum, cameraPosition: [camera._world[12], camera._world[13], camera._world[14]],
        normalCone: mgr.options.normalCone !== false, maxCommandsPerGroup: scene.maxCommandsPerGroup
      });
      if (cpu.packedCommands) this.device.queue.writeBuffer(scene.commands.commands.handle, 0, cpu.packedCommands);
      const args = new Uint32Array(scene.groupCount * 4);
      for (let g = 0; g < scene.groupCount; g++) { args[g * 4] = scene.commands.maxDrawVertices; args[g * 4 + 1] = Math.min(cpu.groupCounts[g], scene.maxCommandsPerGroup); }
      this.device.queue.writeBuffer(scene.commands.args.handle, 0, args);
      this._gpuDrivenCpuCounts = cpu.groupCounts;
      this._gpuDrivenDrawMode = 'cpu';
      this.device.queue.writeBuffer(scene.commands.stats.handle, 0, new Uint32Array([0, cpu.stats.tested, cpu.stats.visible, 0, 0, scene.groupCount, cpu.stats.occluded, cpu.stats.triangles]));
      mgr.lastCpuStats = cpu.stats;
      mgr.lastCpuMs = now() - t0;
      return true;
    }
    this._gpuDrivenDrawMode = 'indirect';
    this._writeGPUDrivenParams(scene, camera, occlusionOn);
    const bg = this._ensureGPUDrivenBindGroups(scene);
    const timing = this.gpuDrivenTiming && !!this._gpuDrivenQuerySet;
    const pass = encoder.beginComputePass(timing ? { timestampWrites: { querySet: this._gpuDrivenQuerySet, beginningOfPassWriteIndex: 0 } } : {});
    pass.setPipeline(this._gpuDrivenPipelines.lod.handle); pass.setBindGroup(0, bg.lodBG.handle);
    pass.dispatchWorkgroups(Math.ceil(scene.objectCount / GPU_DRIVEN_WORKGROUP), 1, 1); pass.end();
    const pass2 = encoder.beginComputePass();
    pass2.setPipeline(this._gpuDrivenPipelines.cull.handle); pass2.setBindGroup(0, bg.cullBG.handle);
    pass2.dispatchWorkgroups(Math.ceil(scene.objectCount / GPU_DRIVEN_WORKGROUP), scene.maxMeshletsPerObject, 1); pass2.end();
    const pass3 = encoder.beginComputePass(timing ? { timestampWrites: { querySet: this._gpuDrivenQuerySet, endOfPassWriteIndex: 1 } } : {});
    pass3.setPipeline(this._gpuDrivenPipelines.finalize.handle); pass3.setBindGroup(0, bg.finalizeBG.handle);
    pass3.dispatchWorkgroups(Math.max(1, Math.ceil(scene.groupCount / GPU_DRIVEN_WORKGROUP)), 1, 1); pass3.end();
    if (timing) encoder.resolveQuerySet(this._gpuDrivenQuerySet, 0, 2, this._gpuDrivenResolve, 0);
    mgr.lastCpuMs = now() - t0;
    return true;
  }
  /** GPU Driven の Compute 時間（timestamp-query 時のみ）。 */
  async readGPUDrivenTiming() {
    if (!this._gpuDrivenQuerySet) return null;
    const staging = this.device.createBuffer({ size: 16, usage: U().MAP_READ | U().COPY_DST, label: 'gpu-driven-timestamp-read' });
    try {
      const encoder = this.device.createCommandEncoder();
      encoder.copyBufferToBuffer(this._gpuDrivenResolve, 0, staging, 0, 16);
      this.device.queue.submit([encoder.finish()]);
      await staging.mapAsync(typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1);
      const t = new BigUint64Array(staging.getMappedRange());
      const ms = t[1] > t[0] ? Number(t[1] - t[0]) / 1e6 : null;
      staging.unmap();
      return ms;
    } catch (e) { if (e && e.name === 'AbortError') return null; throw e; }
    finally { try { staging.destroy(); } catch (_) { /* noop */ } }
  }
  _gpuDrivenRenderState(group) {
    const scene = this._gpuDriven.scene, material = scene.materials[group] ? scene.materials[group].material : null;
    const blend = material && material.transparent ? (material.blending === 'additive' ? 'additive' : 'alpha') : 'none';
    const key = [group, material ? material.id : 0, blend, material ? (material.depthWrite ? 1 : 0) : 1, material ? (material.depthTest ? 1 : 0) : 1, scene.commands].join('|');
    if (this._gpuDrivenRenderCache.has(key)) return this._gpuDrivenRenderCache.get(key);
    const device = this.device;
    if (!this._gpuDrivenBGL3) {
      const SH = () => (typeof GPUShaderStage !== 'undefined' ? GPUShaderStage : { VERTEX: 1 });
      this._gpuDrivenBGL3 = device.createBindGroupLayout({ entries: Array.from({ length: 7 }, (_, binding) => ({ binding, visibility: SH().VERTEX, buffer: { type: 'read-only-storage' } })), label: 'gpu-driven-bgl' });
      this._gpuDrivenLayout = device.createPipelineLayout({ bindGroupLayouts: [this._bgl0, this._bgl1, this._bgl2, this._gpuDrivenBGL3] });
    }
    const module = this._gpuDrivenRenderModule || (this._gpuDrivenRenderModule = device.createShaderModule({ code: gpuDrivenRenderShader(), label: 'gpu-driven-render' }));
    const blendState = blend === 'additive'
      ? { color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' } }
      : blend === 'alpha'
        ? { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' } }
        : undefined;
    const pipeline = device.createRenderPipeline({
      layout: this._gpuDrivenLayout,
      vertex: { module, entryPoint: 'vsMain', buffers: [] },
      fragment: { module, entryPoint: 'fsMain', targets: [{ format: this._colorFormat || this.format, blend: blendState }] },
      primitive: { topology: 'triangle-list', cullMode: material && material.doubleSided ? 'none' : 'back', frontFace: 'ccw' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: material ? !!material.depthWrite : true, depthCompare: material && material.depthTest === false ? 'always' : 'less-equal' },
      multisample: { count: 1 }
    });
    const max = scene.maxCommandsPerGroup;
    const bindGroup = device.createBindGroup({
      layout: this._gpuDrivenBGL3,
      entries: [
        { binding: 0, resource: { buffer: scene.commands.commands.handle, offset: group * max * 16, size: max * 16 } },
        { binding: 1, resource: { buffer: scene.objectsGpu.buffer.handle } },
        { binding: 2, resource: { buffer: scene.instancesGpu.buffer.handle } },
        { binding: 3, resource: { buffer: scene.meshletData.meshlets.handle } },
        { binding: 4, resource: { buffer: scene.meshletData.vertices.handle } },
        { binding: 5, resource: { buffer: scene.meshletData.triangles.handle } },
        { binding: 6, resource: { buffer: scene.meshletData.attributes.handle } }
      ],
      label: 'gpu-driven-render-bg'
    });
    const state = { pipeline, bindGroup, material };
    this._gpuDrivenRenderCache.set(key, state);
    return state;
  }
  _encodeGPUDrivenDraws(pass, baseSlot) {
    const mgr = this._gpuDriven;
    if (!mgr || !mgr.scene || !mgr.scene.commands) return 0;
    const scene = mgr.scene, groups = scene.groupCount;
    for (let g = 0; g < groups; g++) {
      const state = this._gpuDrivenRenderState(g);
      pass.setPipeline(state.pipeline);
      pass.setBindGroup(0, this._frameBG);
      pass.setBindGroup(1, this._objectBG, [(baseSlot + g) * this._objectStride]);
      pass.setBindGroup(2, this._materialBindGroup(state.material));
      pass.setBindGroup(3, state.bindGroup);
      if (this._gpuDrivenDrawMode === 'cpu') pass.draw(scene.commands.maxDrawVertices, Math.min((this._gpuDrivenCpuCounts || [])[g] || 0, scene.maxCommandsPerGroup));
      else pass.drawIndirect(scene.commands.args.handle, g * 16);
      this._writeMaterialObject(state.material, baseSlot + g);
      this.stats.drawCalls++; this.stats.indirectDraws++; this.stats.gpuDrivenDraws++;
    }
    return groups;
  }
  /** 材質フィールドを Object uniform へ（OBJECT_LAYOUT）。receiveShadow はメッシュ側の属性。 */
  _writeMaterialFields(mat, base, receiveShadow) {
    const d = this._objectData, L = OBJECT_LAYOUT;
    const m = mat || {};
    const color = m.color || [1, 1, 1], emissive = m.emissive || [0, 0, 0];
    d[base + L.color] = color[0]; d[base + L.color + 1] = color[1]; d[base + L.color + 2] = color[2];
    d[base + L.color + 3] = m.opacity === undefined ? 1 : m.opacity;
    d[base + L.emissive] = emissive[0]; d[base + L.emissive + 1] = emissive[1]; d[base + L.emissive + 2] = emissive[2];
    d[base + L.emissive + 3] = m.shininess === undefined ? 32 : m.shininess;
    d[base + L.params] = m.specular === undefined ? 0.15 : m.specular;
    d[base + L.params + 1] = m.alphaTest || 0;
    d[base + L.params + 2] = m.unlit ? 1 : 0;
    d[base + L.params + 3] = m.map ? 1 : 0;
    d[base + L.pbrParams] = m.pbr && !m.unlit ? 1 : 0;
    d[base + L.pbrParams + 1] = m.metallic || 0;
    d[base + L.pbrParams + 2] = m.roughness === undefined ? 0.5 : m.roughness;
    d[base + L.pbrParams + 3] = m.envMapIntensity === undefined ? 1 : m.envMapIntensity;
    d[base + L.pbrParams2] = m.clearcoat || 0;
    d[base + L.pbrParams2 + 1] = m.clearcoatRoughness === undefined ? 0.08 : m.clearcoatRoughness;
    d[base + L.pbrParams2 + 2] = m.normalScale === undefined ? 1 : m.normalScale;
    d[base + L.pbrParams2 + 3] = receiveShadow ? 1 : 0;
    d[base + L.mapFlags] = m.map ? 1 : 0;
    d[base + L.mapFlags + 1] = m.normalMap && !m.unlit ? 1 : 0;
    d[base + L.mapFlags + 2] = m.roughnessMap ? 1 : 0;
    d[base + L.mapFlags + 3] = m.metallicMap ? 1 : 0;
    d[base + L.mapFlags2] = m.aoMap ? 1 : 0;
    d[base + L.mapFlags2 + 1] = m.emissiveMap ? 1 : 0;
    // UV変換（R13）: 恒等ならフラグを立てない。異方性は WebGPU 未対応（PARTIAL）。
    const aniso = (m.mapRepeat || m.mapOffset || m.mapRotation) ? normalizeAnisotropySettings(m) : null;
    const uvOn = !!(aniso && !isIdentityUvTransform(aniso) && (m.map || m.normalMap || m.roughnessMap || m.metallicMap || m.aoMap || m.emissiveMap));
    d[base + L.mapFlags2 + 2] = uvOn ? 1 : 0;
    d[base + L.mapFlags2 + 3] = 0;
    if (uvOn) {
      d[base + L.uvTransform] = aniso.mapRepeat[0]; d[base + L.uvTransform + 1] = aniso.mapRepeat[1];
      d[base + L.uvTransform + 2] = aniso.mapOffset[0]; d[base + L.uvTransform + 3] = aniso.mapOffset[1];
      d[base + L.uvRot] = Math.cos(aniso.mapRotation); d[base + L.uvRot + 1] = Math.sin(aniso.mapRotation);
    } else {
      d[base + L.uvTransform] = 1; d[base + L.uvTransform + 1] = 1;
      d[base + L.uvTransform + 2] = 0; d[base + L.uvTransform + 3] = 0;
      d[base + L.uvRot] = 1; d[base + L.uvRot + 1] = 0;
    }
    d[base + L.uvRot + 2] = 0; d[base + L.uvRot + 3] = 0;
  }
  _writeMaterialObject(mat, slot) {
    const d = this._objectData, base = slot * (this._objectStride / 4);
    for (let i = 0; i < 16; i++) d[base + i] = (i % 5 === 0) ? 1 : 0;
    for (let i = 0; i < 16; i++) d[base + 16 + i] = (i % 5 === 0) ? 1 : 0;
    this._writeMaterialFields(mat, base, false);
  }

  /* ---------------- Meshlet / Cluster（P4-B） ---------------- */
  /** Meshlet 用 Compute パイプラインを準備する（使用時のみ）。 */
  prepareMeshletSupport() {
    if (this._meshletPipelines) return Promise.resolve(true);
    if (this._meshletInitPromise) return this._meshletInitPromise;
    this._meshletInitPromise = (async () => {
      if (typeof this.device.createComputePipeline !== 'function' && typeof this.device.createComputePipelineAsync !== 'function') return false;
      const code = meshletCullingShader(MESHLET_CULL_WORKGROUP), wg = [MESHLET_CULL_WORKGROUP, 1, 1];
      this._meshletPipelines = {
        cluster: await this.createComputePipeline({ code, entryPoint: 'cullClusters', workgroupSize: wg, label: 'meshlet-cluster-cull' }),
        meshlet: await this.createComputePipeline({ code, entryPoint: 'cullMeshlets', workgroupSize: wg, label: 'meshlet-cull' })
      };
      return true;
    })().finally(() => { this._meshletInitPromise = null; });
    return this._meshletInitPromise;
  }
  _meshletOptionsFor(mesh) { return Object.assign({}, this.meshletOptions, mesh.meshletOptions || {}); }
  _meshletModeFor(mesh, hierarchy) {
    const opt = this._meshletOptionsFor(mesh), mode = opt.mode || this.meshletMode;
    if (!this.computeSupported) return 'cpu';
    if (mode === 'gpu') return 'gpu';
    if (mode === 'cpu') return 'cpu';
    return hierarchy.meshletCount >= (opt.autoThreshold || MESHLET_AUTO_GPU_THRESHOLD) ? 'gpu' : 'cpu';
  }
  _meshletOcclusionActive() {
    if (!this._meshletCache.size) return false;
    for (const [mesh] of this._meshletCache) if (this._meshletOptionsFor(mesh).occlusion !== false) return true;
    return false;
  }
  _ensureMeshlet(mesh) {
    let entry = this._meshletCache.get(mesh);
    if (entry) return entry;
    const h = mesh.meshletHierarchy;
    if (!h || !this._meshletPipelines) return null;
    const meshletBuffer = this.createBuffer({ data: h.descriptorData(), usage: ['storage', 'copy-dst'], label: 'meshlet-descriptors' });
    const vertexBuffer = this.createBuffer({ data: h.vertices, usage: ['storage', 'copy-dst'], label: 'meshlet-vertices' });
    const triangleBuffer = this.createBuffer({ data: h.triangleIndices, usage: ['storage', 'copy-dst'], label: 'meshlet-triangles' });
    const clusterBuffer = this.createBuffer({ data: h.clusterData(), usage: ['storage', 'copy-dst'], label: 'meshlet-clusters' });
    const visibility = new MeshletVisibilityBuffer(this, { meshletCount: h.meshletCount, clusterCount: h.clusterCount, label: 'meshlet' });
    const cullPipeline = new MeshletCullingPipeline(this, visibility, { meshletBuffer, vertexBuffer, triangleBuffer, clusterBuffer, workgroupSize: MESHLET_WORKGROUP_SIZE, label: 'meshlet' });
    cullPipeline.setPipelines(this._meshletPipelines.cluster, this._meshletPipelines.meshlet);
    const distances = h.lodLevels.map(l => l.maxDistance === Infinity ? 1e9 : l.maxDistance);
    const lodSelector = new MeshletLODSelector({ distances: distances.length ? distances : [0], hysteresis: (mesh.meshletOptions && mesh.meshletOptions.lodHysteresis) || 5 });
    entry = { hierarchy: h, meshletBuffer, vertexBuffer, triangleBuffer, clusterBuffer, visibility, cullPipeline, lodSelector, renderCache: new Map(), lastStats: null, selectedLod: 0 };
    this._meshletCache.set(mesh, entry);
    return entry;
  }
  _meshletRenderState(entry, mesh, g, mat, transparent) {
    const flags = { uv: !!g.uv, vcolor: !!(mat.vertexColors && g.color) };
    const blend = transparent ? (mat.blending === 'additive' ? 'additive' : 'alpha') : 'none';
    const key = `${flags.uv ? 1 : 0}${flags.vcolor ? 1 : 0}|${blend}|${mat.depthWrite ? 1 : 0}|${mat.depthTest ? 1 : 0}|${mat.doubleSided ? 1 : 0}|${g.id}:${g.version}`;
    let st = entry.renderCache.get(key);
    if (st) return st;
    const device = this.device, SH = () => (typeof GPUShaderStage !== 'undefined' ? GPUShaderStage : { VERTEX: 1 });
    const bglEntries = [
      { binding: 0, visibility: SH().VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 1, visibility: SH().VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: SH().VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: SH().VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 4, visibility: SH().VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 5, visibility: SH().VERTEX, buffer: { type: 'read-only-storage' } }
    ];
    if (flags.uv) bglEntries.push({ binding: 6, visibility: SH().VERTEX, buffer: { type: 'read-only-storage' } });
    if (flags.vcolor) bglEntries.push({ binding: 7, visibility: SH().VERTEX, buffer: { type: 'read-only-storage' } });
    const bgl = device.createBindGroupLayout({ entries: bglEntries, label: 'meshlet-render-bgl' });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [this._bgl0, this._bgl1, this._bgl2, bgl] });
    const module = device.createShaderModule({ code: meshletRenderShader(flags), label: 'meshlet-render' });
    const blendState = blend === 'additive'
      ? { color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' } }
      : blend === 'alpha'
        ? { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' } }
        : undefined;
    const pipeline = device.createRenderPipeline({
      layout, vertex: { module, entryPoint: 'vsMain', buffers: [] },
      fragment: { module, entryPoint: 'fsMain', targets: [{ format: this._colorFormat || this.format, blend: blendState }] },
      primitive: { topology: 'triangle-list', cullMode: mat.doubleSided ? 'none' : 'back', frontFace: 'ccw' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: !!mat.depthWrite, depthCompare: mat.depthTest ? 'less-equal' : 'always' },
      multisample: { count: 1 }
    });
    const bgEntries = [
      { binding: 0, resource: { buffer: entry.meshletBuffer.handle } }, { binding: 1, resource: { buffer: entry.triangleBuffer.handle } },
      { binding: 2, resource: { buffer: entry.vertexBuffer.handle } }, { binding: 3, resource: { buffer: entry.visibility.visibleMeshlets.handle } },
      { binding: 4, resource: { buffer: g.position } }, { binding: 5, resource: { buffer: g.normal } }
    ];
    if (flags.uv) bgEntries.push({ binding: 6, resource: { buffer: g.uv } });
    if (flags.vcolor) bgEntries.push({ binding: 7, resource: { buffer: g.color } });
    st = { pipeline, bindGroup: device.createBindGroup({ layout: bgl, entries: bgEntries, label: 'meshlet-render-bg' }), flags };
    entry.renderCache.set(key, st);
    return st;
  }
  _prepareMeshlets(encoder, objects, camera) {
    const plan = new Map();
    if (!this._meshletPipelines) return plan;
    const camPos = [camera._world[12], camera._world[13], camera._world[14]];
    const planes = new Float32Array(24); frustumPlaneArray(camera.viewProjection, planes);
    const w32 = new Float32Array(16);
    for (const mesh of objects) {
      if (!mesh.meshletHierarchy || mesh.meshletEnabled === false || mesh.type !== 'Mesh') continue;
      const entry = this._ensureMeshlet(mesh); if (!entry) continue;
      const h = entry.hierarchy, opt = this._meshletOptionsFor(mesh), w = mesh._world;
      const distance = Math.hypot(camPos[0] - w[12], camPos[1] - w[13], camPos[2] - w[14]);
      const tl = now();
      const selectedLod = opt.lod === false ? 0 : entry.lodSelector.select(distance);
      entry.lodMs = now() - tl;
      entry.selectedLod = selectedLod;
      entry.lodSelector.screenSpaceError(h.clusters[0] ? h.clusters[0].sphere[3] : 1, distance);
      const mode = this._meshletModeFor(mesh, h);
      const occlusionOn = opt.occlusion !== false && this._occlusionAllowed(camera);
      const flags = (occlusionOn ? 1 : 0) | (opt.frustum !== false ? 2 : 0) | (opt.normalCone !== false ? 4 : 0) | (mesh.material && mesh.material.doubleSided ? 8 : 0);
      entry.cullPipeline.rebuildBindGroups();
      if (this.meshletTiming) entry.cullPipeline.enableTiming();
      const maxDraw = h.maxTrianglesPerMeshlet * 3;
      if (mode === 'gpu') {
        for (let k = 0; k < 16; k++) w32[k] = w[k];
        entry.cullPipeline.writeParams({ planes, cameraPosition: camPos, hzb: this._hzb, meshletCount: h.meshletCount, clusterCount: h.clusterCount, selectedLod, flags, world: w32, viewProjection: camera.viewProjection });
        this.device.queue.writeBuffer(entry.visibility.args.handle, 0, new Uint32Array([maxDraw, 0, 0, 0]));
        const total = (h.lodLevels[selectedLod] || {}).meshletCount || 0;
        this.device.queue.writeBuffer(entry.visibility.stats.handle, 0, new Uint32Array([0, 0, 0, 0, 0, total, selectedLod, 0]));
        entry.cullPipeline.encode(encoder, this.meshletTiming);
        plan.set(mesh, { mode: 'gpu', entry, selectedLod });
      } else {
        const r = cullMeshletsCPU(h, { frustum: this.frustum, cameraPosition: camPos, selectedLod, normalCone: opt.normalCone !== false, doubleSided: mesh.material && mesh.material.doubleSided, world: w });
        const visible = Uint32Array.from(r.visibleMeshlets);
        if (visible.length) this.device.queue.writeBuffer(entry.visibility.visibleMeshlets.handle, 0, visible);
        this.device.queue.writeBuffer(entry.visibility.args.handle, 0, new Uint32Array([maxDraw, visible.length, 0, 0]));
        plan.set(mesh, { mode: 'cpu', entry, selectedLod, visible: visible.length, stats: r.stats });
      }
    }
    return plan;
  }
  async readMeshletVisibleList(mesh) {
    const entry = this._meshletCache.get(mesh); if (!entry) return null;
    return entry.visibility.readVisibleMeshlets();
  }
  async readMeshletCullingStats(mesh) {
    const entry = this._meshletCache.get(mesh); if (!entry) return null;
    const device = this.device, withTiming = this.meshletTiming && !!entry.cullPipeline.querySet && !!entry.cullPipeline.resolveBuffer;
    const size = 48 + (withTiming ? 16 : 0);
    const staging = device.createBuffer({ size, usage: U().MAP_READ | U().COPY_DST, label: 'meshlet-readback' });
    try {
      const encoder = device.createCommandEncoder({ label: 'meshlet-readback' });
      encoder.copyBufferToBuffer(entry.visibility.args.handle, 0, staging, 0, 16);
      encoder.copyBufferToBuffer(entry.visibility.stats.handle, 0, staging, 16, 32);
      if (withTiming) encoder.copyBufferToBuffer(entry.cullPipeline.resolveBuffer, 0, staging, 48, 16);
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1);
      const all = new Uint8Array(staging.getMappedRange()), u = new Uint32Array(all.buffer, 0, 12);
      let gpuMs = null;
      if (withTiming) { const t = new BigUint64Array(all.buffer, 48, 2); if (t[1] > t[0]) gpuMs = Number(t[1] - t[0]) / 1e6; }
      const out = { total: u[9], visible: u[1], culled: u[6], occluded: u[7], coneCulled: u[8], clustersVisible: u[4], selectedLod: u[10], visibleTriangles: u[11], gpuTimeMs: gpuMs, lodMs: entry.lodMs || 0, lodSwitches: entry.lodSelector.switches, sse: entry.lodSelector.lastSse };
      entry.lastStats = out;
      staging.unmap();
      return out;
    } catch (e) { if (e && e.name === 'AbortError') return null; throw e; }
    finally { try { staging.destroy(); } catch (_) { /* noop */ } }
  }
  _freeMeshlet(mesh) {
    const entry = this._meshletCache.get(mesh); if (!entry) return false;
    entry.cullPipeline.dispose(); entry.visibility.dispose();
    for (const b of [entry.meshletBuffer, entry.vertexBuffer, entry.triangleBuffer, entry.clusterBuffer]) if (b) b.dispose();
    entry.renderCache.clear();
    this._meshletCache.delete(mesh);
    return true;
  }

  /** モードとメッシュから実際の方式を決める（auto のしきい値は実測に基づき調整）。 */
  _effectiveCullingMode(mesh) {
    if (!mesh || !mesh.frustumCulled || !this._cullingPipeline) return 'disabled';
    switch (this.cullingMode) {
      case 'gpu': return 'gpu';
      case 'cpu': return 'cpu';
      case 'auto': return mesh.count >= AUTO_GPU_THRESHOLD ? 'gpu' : mesh.count >= AUTO_CPU_THRESHOLD ? 'cpu' : 'disabled';
      default: return 'disabled';
    }
  }
  _ensureInstancedCulling(ig) {
    if (ig.cull && ig.cull.capacity >= ig.capacity) return ig.cull;
    if (ig.cull) this._freeInstancedCulling(ig);
    if (!this._cullingPipeline) return null;
    const device = this.device, cap = ig.capacity, UU = U();
    const maxStorage = device.limits.maxStorageBufferBindingSize || 0;
    if (maxStorage && cap * 64 > maxStorage) return null;
    const mk = (size, usage, label) => device.createBuffer({ size, usage, label });
    const outMatrix = mk(cap * 64, UU.VERTEX | UU.STORAGE | UU.COPY_DST, 'cull-matrix');
    const outColor = mk(cap * 16, UU.VERTEX | UU.STORAGE | UU.COPY_DST, 'cull-color');
    const args = mk(20, UU.INDIRECT | UU.STORAGE | UU.COPY_DST | UU.COPY_SRC, 'cull-args');
    const visibility = mk(cap * 4, UU.STORAGE | UU.COPY_DST | UU.COPY_SRC, 'cull-visibility');
    const stats = mk(32, UU.STORAGE | UU.COPY_DST | UU.COPY_SRC, 'cull-stats');
    const params = mk(288, UU.UNIFORM | UU.COPY_DST | UU.COPY_SRC, 'cull-params');
    let querySet = null, resolveBuffer = null;
    if (device.features && device.features.has('timestamp-query')) {
      querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
      resolveBuffer = mk(16, (UU.QUERY_RESOLVE || 512) | UU.COPY_SRC, 'cull-timestamps');
    }
    ig.cull = {
      capacity: cap, outMatrix, outColor, args, visibility, stats, params, bindGroup: null, hzbView: null, querySet, resolveBuffer,
      cpuMatrices: new Float32Array(cap * 16), cpuColors: new Float32Array(cap * 4), lastVisible: null, lastGpuMs: null
    };
    return ig.cull;
  }
  /** HZB の view は Resize で変わるため、BindGroup は変わったときだけ作り直す。 */
  _syncInstancedCullingBindGroup(ig, c) {
    const view = (this._hzb && this.occlusionMode === 'gpu') ? this._hzb.fullView : this._hzbPlaceholder.view;
    if (c.bindGroup && c.hzbView === view) return c.bindGroup;
    if (c.bindGroup) c.bindGroup.dispose();
    c.hzbView = view;
    c.bindGroup = this._cullingPipeline.createBindGroup([
      { binding: 0, resource: c.params },
      { binding: 1, resource: ig.matrix },
      { binding: 2, resource: ig.color },
      { binding: 3, resource: c.outMatrix },
      { binding: 4, resource: c.outColor },
      { binding: 5, resource: c.args },
      { binding: 6, resource: c.visibility },
      { binding: 7, resource: c.stats },
      { binding: 8, resource: view }
    ]);
    return c.bindGroup;
  }
  /** occlusion 無効時にも binding 8 が必要なので 1x1 の「far」テクスチャを用意する。 */
  _ensureHZBPlaceholder() {
    if (this._hzbPlaceholder) return this._hzbPlaceholder;
    const texture = this.device.createTexture({ size: [1, 1], format: 'r32float', usage: TEX().TEXTURE_BINDING | TEX().COPY_DST, label: 'hzb-placeholder' });
    this.device.queue.writeTexture({ texture }, new Float32Array([1]), { bytesPerRow: 4 }, { width: 1, height: 1 });
    this._hzbPlaceholder = { texture, view: texture.createView() };
    return this._hzbPlaceholder;
  }
  _freeInstancedCulling(ig) {
    const c = ig && ig.cull; if (!c) return;
    if (c.bindGroup) c.bindGroup.dispose();
    for (const b of [c.outMatrix, c.outColor, c.args, c.visibility, c.stats, c.params, c.resolveBuffer]) if (b) b.destroy();
    if (c.querySet) c.querySet.destroy();
    ig.cull = null;
  }
  _encodeInstancedCulling(encoder, mesh, ig, camera, flags = 3) {
    const c = this._ensureInstancedCulling(ig); if (!c) return null;
    this._ensureHZBPlaceholder();
    const bindGroup = this._syncInstancedCullingBindGroup(ig, c);
    const g = this._geometry(mesh.geometry);
    const ab = new ArrayBuffer(288), f = new Float32Array(ab), u = new Uint32Array(ab);
    frustumPlaneArray(camera.viewProjection, f.subarray(0, 24));
    f[24] = mesh.geometry.bounds.center[0]; f[25] = mesh.geometry.bounds.center[1]; f[26] = mesh.geometry.bounds.center[2]; f[27] = mesh.geometry.bounds.radius;
    u[28] = mesh.count; u[29] = 0; u[30] = 0; u[31] = 0;
    for (let k = 0; k < 16; k++) f[32 + k] = mesh._world[k];
    for (let k = 0; k < 16; k++) f[48 + k] = camera.viewProjection[k];
    const h = this._hzb;
    f[64] = h ? h.levels[0].width : 1; f[65] = h ? h.levels[0].height : 1; f[66] = h ? h.mipCount : 1; f[67] = h && (flags & 1) ? 1 : 0;
    f[68] = 0.0005; f[69] = 0.5; f[70] = 0.4; f[71] = flags; // f32 フィールドなので数値として書く
    this.device.queue.writeBuffer(c.params, 0, ab);
    this.device.queue.writeBuffer(c.args, 0, new Uint32Array([g.index ? g.indexCount : g.vertexCount, 0, 0, 0, 0]));
    this.device.queue.writeBuffer(c.stats, 0, new Uint32Array([0, 0, 0, mesh.count]));
    const timing = this.cullingTiming && !!c.querySet;
    const pass = encoder.beginComputePass(timing ? { timestampWrites: { querySet: c.querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : {});
    pass.setPipeline(this._cullingPipeline.handle);
    pass.setBindGroup(0, bindGroup.handle);
    pass.dispatchWorkgroups(Math.ceil(mesh.count / CULL_WORKGROUP_SIZE), 1, 1);
    pass.end();
    if (timing) encoder.resolveQuerySet(c.querySet, 0, 2, c.resolveBuffer, 0);
    return c;
  }
  /** RenderPass の前に GPU / CPU カリングを準備し、メッシュごとの描画計画を返す。 */
  _prepareInstancedCulling(encoder, list, camera) {
    const plan = new Map();
    if (!this._cullingPipeline) return plan;
    const occlusionAvailable = this.occlusionMode === 'gpu' && this._occlusionAllowed(camera);
    for (const m of list) {
      if (!m.count || m.geometry.mode !== 'triangles') continue;
      const mode = this._effectiveCullingMode(m);
      const frustumOn = this.frustumCullingEnabled && !!m.frustumCulled;
      const occlusionOn = occlusionAvailable && !!m.frustumCulled;
      if (mode === 'cpu' && frustumOn) {
        const ig = this._instanced(m);
        const c = this._ensureInstancedCulling(ig); if (!c) continue;
        const visible = cullInstancesCPU({
          matrices: m.matrices, colors: m.colors, count: m.count, world: m._world,
          localCenter: m.geometry.bounds.center, localRadius: m.geometry.bounds.radius, frustum: this.frustum,
          outMatrices: c.cpuMatrices, outColors: c.cpuColors
        });
        this.device.queue.writeBuffer(c.outMatrix, 0, c.cpuMatrices.subarray(0, visible * 16));
        this.device.queue.writeBuffer(c.outColor, 0, c.cpuColors.subarray(0, visible * 4));
        plan.set(m, { mode: 'cpu', cull: c, visible });
        continue;
      }
      if (mode !== 'gpu' && mode !== 'auto' && !occlusionOn) continue;
      const flags = (frustumOn ? 2 : 0) | (occlusionOn ? 1 : 0);
      if (!flags) continue;
      const ig = this._instanced(m);
      const c = this._encodeInstancedCulling(encoder, m, ig, camera, flags);
      if (c) plan.set(m, { mode: 'gpu', cull: c });
    }
    return plan;
  }
  /** GPU カリング結果（args の instanceCount と timestamp）を読み戻す。描画経路では呼ばない。 */
  async readInstancedCullingStats(mesh) {
    const ig = mesh && mesh._gpu ? mesh._gpu.get(this) : null;
    const c = ig && ig.cull; if (!c) return null;
    const device = this.device, withTiming = this.cullingTiming && !!c.querySet, size = 32 + (withTiming ? 16 : 0);
    const staging = device.createBuffer({ size, usage: U().MAP_READ | U().COPY_DST, label: 'cull-readback' });
    try {
      const encoder = device.createCommandEncoder({ label: 'cull-readback' });
      encoder.copyBufferToBuffer(c.args, 0, staging, 0, 16);
      encoder.copyBufferToBuffer(c.stats, 0, staging, 16, 16);
      if (withTiming) encoder.copyBufferToBuffer(c.resolveBuffer, 0, staging, 32, 16);
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1);
      const all = new Uint8Array(staging.getMappedRange());
      const u = new Uint32Array(all.buffer, 0, 8);
      let gpuMs = null;
      if (withTiming) { const t = new BigUint64Array(all.buffer, 32, 2); if (t[1] > t[0]) gpuMs = Number(t[1] - t[0]) / 1e6; }
      const visible = u[1];
      c.lastVisible = visible; c.lastGpuMs = gpuMs;
      return { total: mesh.count, visible, culled: u[5], occluded: u[6], gpuTimeMs: gpuMs };
    } catch (e) {
      if (e && e.name === 'AbortError') return null; // デバイスロスト中の保留 readback は静かに中断
      throw e;
    } finally {
      if (staging) { try { staging.unmap(); } catch (_) { /* noop */ } try { staging.destroy(); } catch (_) { /* noop */ } }
    }
  }

  /* ================================================================ パイプライン */
  _shaderModule(flags) {
    const key = `${flags.instanced ? 1 : 0}${flags.uv ? 1 : 0}${flags.vcolor ? 1 : 0}${flags.tangent ? 1 : 0}`;
    let m = this._shaderModules.get(key);
    if (!m) { m = this._shaderModuleChecked(wgslModule(flags), 'massive-wgsl-' + key); this._shaderModules.set(key, m); }
    return m;
  }
  _shadowPipeline(instanced) {
    let entry = this._shadowPipelines.get(instanced);
    if (entry) return entry;
    const module = this._shaderModuleChecked(wgslShadowVertex({ instanced }), 'massive-shadow-' + (instanced ? 'inst' : 'mesh'));
    const buffers = [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }];
    const slots = { position: 0 };
    if (instanced) {
      slots.matrix = 1;
      buffers.push({ arrayStride: 64, stepMode: 'instance', attributes: [0, 1, 2, 3].map(k => ({ shaderLocation: 4 + k, offset: k * 16, format: 'float32x4' })) });
    }
    entry = {
      pipeline: this.device.createRenderPipeline({
        layout: device0Layout(this),
        vertex: { module, entryPoint: 'vsMain', buffers },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less-equal', depthBias: 1, depthBiasSlopeScale: 1 },
        multisample: { count: 1 }
      }),
      slots
    };
    function device0Layout(self) {
      if (!self._shadowLayout) self._shadowLayout = self.device.createPipelineLayout({ bindGroupLayouts: [self._bgl0, self._bgl1] });
      return self._shadowLayout;
    }
    this._shadowPipelines.set(instanced, entry);
    return entry;
  }
  _pipeline(flags, { blend = 'none', doubleSided = false, depthWrite = true, depthTest = true } = {}) {
    const format = this._colorFormat || this.format;
    const key = `${flags.instanced ? 1 : 0}${flags.uv ? 1 : 0}${flags.vcolor ? 1 : 0}${flags.tangent ? 1 : 0}|${blend}|${doubleSided ? 1 : 0}|${depthWrite ? 1 : 0}|${depthTest ? 1 : 0}|${format}`;
    // 直前と同じ条件なら文字列キー生成後の Map 参照も省く（連続描画の高速化）
    if (this._lastPipelineKey === key && this._lastPipelineEntry) return this._lastPipelineEntry;
    let entry = this._pipelines.get(key);
    if (entry) { this._lastPipelineKey = key; this._lastPipelineEntry = entry; return entry; }
    const module = this._shaderModule(flags), buffers = [], slots = {};
    let slot = 0;
    slots.position = slot; buffers.push({ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }); slot++;
    slots.normal = slot; buffers.push({ arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] }); slot++;
    if (flags.uv) { slots.uv = slot; buffers.push({ arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x2' }] }); slot++; }
    if (flags.vcolor) { slots.color = slot; buffers.push({ arrayStride: 12, attributes: [{ shaderLocation: 3, offset: 0, format: 'float32x3' }] }); slot++; }
    if (flags.tangent) { slots.tangent = slot; buffers.push({ arrayStride: 16, attributes: [{ shaderLocation: 9, offset: 0, format: 'float32x4' }] }); slot++; }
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
        fragment: { module, entryPoint: 'fsMain', targets: [{ format, blend: blendState }] },
        primitive: { topology: 'triangle-list', cullMode: doubleSided ? 'none' : 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: !!depthWrite, depthCompare: depthTest ? 'less-equal' : 'always' },
        multisample: { count: 1 }
      }),
      slots
    };
    this._pipelines.set(key, entry); this.stats.pipelines = this._pipelines.size;
    this._lastPipelineKey = key; this._lastPipelineEntry = entry;
    return entry;
  }
  _sampler(tex) {
    const minF = tex ? tex.minFilter : 'linear', magF = tex ? tex.magFilter : 'linear', ws = tex ? tex.wrapS : 'clamp', wt = tex ? tex.wrapT : 'clamp';
    const key = `${minF}|${magF}|${ws}|${wt}`;
    let s = this._samplers.get(key);
    if (!s) {
      const addr = v => v === 'repeat' ? 'repeat' : v === 'mirror' ? 'mirror-repeat' : 'clamp-to-edge';
      s = this.device.createSampler({ addressModeU: addr(ws), addressModeV: addr(wt), magFilter: magF === 'nearest' ? 'nearest' : 'linear', minFilter: minF === 'nearest' ? 'nearest' : 'linear', mipmapFilter: minF === 'mipmap' ? 'linear' : 'nearest' });
      this._samplers.set(key, s);
    }
    return s;
  }
  /**
   * 材質バインドグループ（group2 全スロット）。マップが無いスロットは白/平坦法線、
   * env が無ければ白、影が無ければダミー深度を張る（シェーダ側フラグで無効化）。
   * キャッシュキーは各テクスチャ id+version と env/影世代。同じ材質の連続描画は
   * 描画ループ側の直前キャッシュでも当たる（stats.materialBindGroupCacheHits）。
   */
  _materialBindGroup(mat) {
    const env = this._env;
    const idv = t => t ? t.id + '.' + t.version : '-';
    const key = [mat ? idv(mat.map) : '-', mat ? idv(mat.normalMap) : '-', mat ? idv(mat.roughnessMap) : '-',
      mat ? idv(mat.metallicMap) : '-', mat ? idv(mat.aoMap) : '-', mat ? idv(mat.emissiveMap) : '-',
      env ? idv(env.texture) : '-', env && env.brdfLut ? idv(env.brdfLut) : '-',
      this._shadowGen, mat && mat.map ? mat.map.minFilter + mat.map.wrapS + mat.map.wrapT : ''].join('|');
    let bg = this._textureBGs.get(key);
    if (bg) return bg;
    const view = t => { const g = t ? this._texture(t) : null; return g ? g.view : this._whiteView; };
    bg = this.device.createBindGroup({ layout: this._bgl2, entries: [
      { binding: 0, resource: this._sampler(mat ? mat.map : null) },
      { binding: 1, resource: view(mat ? mat.map : null) },
      { binding: 2, resource: mat && mat.normalMap ? view(mat.normalMap) : this._flatNormalView },
      { binding: 3, resource: view(mat ? mat.roughnessMap : null) },
      { binding: 4, resource: view(mat ? mat.metallicMap : null) },
      { binding: 5, resource: view(mat ? mat.aoMap : null) },
      { binding: 6, resource: view(mat ? mat.emissiveMap : null) },
      { binding: 7, resource: view(env ? env.texture : null) },
      { binding: 8, resource: view(env ? env.brdfLut : null) },
      { binding: 9, resource: this._shadowSampler },
      { binding: 10, resource: this._shadowView || this._dummyShadowView }
    ] });
    this._textureBGs.set(key, bg); this.stats.bindGroups = this._textureBGs.size;
    return bg;
  }
  _textureBindGroup(tex) { return this._materialBindGroup(tex ? { map: tex } : null); }

  /* ================================================================ 描画 */
  _writeObject(mesh, slot) {
    const d = this._objectData, base = slot * (this._objectStride / 4), w = mesh._world;
    for (let i = 0; i < 16; i++) d[base + i] = w[i];
    mat4.normalMatrix(_n9, w);
    d[base + 16] = _n9[0]; d[base + 17] = _n9[1]; d[base + 18] = _n9[2]; d[base + 19] = 0;
    d[base + 20] = _n9[3]; d[base + 21] = _n9[4]; d[base + 22] = _n9[5]; d[base + 23] = 0;
    d[base + 24] = _n9[6]; d[base + 25] = _n9[7]; d[base + 26] = _n9[8]; d[base + 27] = 0;
    d[base + 28] = 0; d[base + 29] = 0; d[base + 30] = 0; d[base + 31] = 1;
    this._writeMaterialFields(mesh.material, base, !!mesh.receiveShadow);
  }
  _writeFrame(camera, scene, dirs, pts, ambient, time, spots = [], shadow = null) {
    const d = this._frameData, L = FRAME_LAYOUT;
    const vp = applyWebGPUClipCorrection(camera.viewProjection);
    for (let i = 0; i < 16; i++) d[L.viewProj + i] = vp[i];
    const sm = shadow ? applyWebGPUClipCorrection(shadow.mat) : null;
    for (let i = 0; i < 16; i++) d[L.shadowMat + i] = sm ? sm[i] : (i % 5 === 0 ? 1 : 0);
    d[L.camPos] = camera._world[12]; d[L.camPos + 1] = camera._world[13]; d[L.camPos + 2] = camera._world[14]; d[L.camPos + 3] = 0;
    d[L.ambient] = ambient[0]; d[L.ambient + 1] = ambient[1]; d[L.ambient + 2] = ambient[2]; d[L.ambient + 3] = 0;
    for (let i = 0; i < MAX_DIR; i++) {
      const l = dirs[i], o = L.dirDir + i * 4, c = L.dirColor + i * 4;
      if (l) { const dd = l.direction, len = Math.hypot(dd[0], dd[1], dd[2]) || 1; d[o] = dd[0] / len; d[o + 1] = dd[1] / len; d[o + 2] = dd[2] / len; d[o + 3] = 0; d[c] = l.color[0] * l.intensity; d[c + 1] = l.color[1] * l.intensity; d[c + 2] = l.color[2] * l.intensity; d[c + 3] = 0; }
      else { d[o] = 0; d[o + 1] = -1; d[o + 2] = 0; d[o + 3] = 0; d[c] = d[c + 1] = d[c + 2] = d[c + 3] = 0; }
    }
    for (let i = 0; i < MAX_POINT; i++) {
      const l = pts[i], o = L.pointPos + i * 4, c = L.pointColor + i * 4;
      if (l) { d[o] = l._world[12]; d[o + 1] = l._world[13]; d[o + 2] = l._world[14]; d[o + 3] = l.range; d[c] = l.color[0] * l.intensity; d[c + 1] = l.color[1] * l.intensity; d[c + 2] = l.color[2] * l.intensity; d[c + 3] = 0; }
      else { d[o] = d[o + 1] = d[o + 2] = 0; d[o + 3] = 1; d[c] = d[c + 1] = d[c + 2] = d[c + 3] = 0; }
    }
    for (let i = 0; i < MAX_SPOT; i++) {
      const l = spots[i], o = L.spotPos + i * 4, dir = L.spotDir + i * 4, c = L.spotColor + i * 4, prm = L.spotParam + i * 4;
      if (l) {
        const dd = l.direction, len = Math.hypot(dd[0], dd[1], dd[2]) || 1, outer = l.angle * Math.PI / 180;
        d[o] = l._world[12]; d[o + 1] = l._world[13]; d[o + 2] = l._world[14]; d[o + 3] = 0;
        d[dir] = dd[0] / len; d[dir + 1] = dd[1] / len; d[dir + 2] = dd[2] / len; d[dir + 3] = Math.cos(outer);
        d[c] = l.color[0] * l.intensity; d[c + 1] = l.color[1] * l.intensity; d[c + 2] = l.color[2] * l.intensity; d[c + 3] = Math.max(0.001, l.range);
        d[prm] = Math.max(Math.cos(outer * (1 - l.penumbra)), Math.cos(outer) + 1e-4); d[prm + 1] = d[prm + 2] = d[prm + 3] = 0;
      } else {
        d[o] = d[o + 1] = d[o + 2] = d[o + 3] = 0;
        d[dir] = 0; d[dir + 1] = -1; d[dir + 2] = 0; d[dir + 3] = 1;
        d[c] = d[c + 1] = d[c + 2] = 0; d[c + 3] = 1;
        d[prm] = 1; d[prm + 1] = d[prm + 2] = d[prm + 3] = 0;
      }
    }
    d[L.counts] = dirs.length; d[L.counts + 1] = pts.length; d[L.counts + 2] = spots.length; d[L.counts + 3] = time || 0;
    const fog = scene.fog && scene.fog.enabled ? scene.fog : null;
    if (fog) { d[L.fogColor] = fog.color[0]; d[L.fogColor + 1] = fog.color[1]; d[L.fogColor + 2] = fog.color[2]; d[L.fogColor + 3] = fog.near; d[L.fogParams] = fog.far; d[L.fogParams + 1] = fog.heightFalloff || 0; d[L.fogParams + 2] = fog.baseHeight || 0; d[L.fogParams + 3] = 1; }
    else { d[L.fogColor] = d[L.fogColor + 1] = d[L.fogColor + 2] = 0; d[L.fogColor + 3] = 0; d[L.fogParams] = 1; d[L.fogParams + 1] = d[L.fogParams + 2] = 0; d[L.fogParams + 3] = 0; }
    // IBL（equirect + SH）。env が無ければ無効フラグ（解析近似へ）。
    const env = this._env;
    for (let i = 0; i < 9; i++) {
      const o = L.envSh + i * 4;
      d[o] = env && env.sh ? env.sh[i * 3] : 0;
      d[o + 1] = env && env.sh ? env.sh[i * 3 + 1] : 0;
      d[o + 2] = env && env.sh ? env.sh[i * 3 + 2] : 0;
      d[o + 3] = 0;
    }
    d[L.envParams] = env ? env.intensity : 0;
    d[L.envParams + 1] = env ? Math.max(1, env.mipCount || 1) : 1;
    d[L.envParams + 2] = env ? 1 : 0;
    d[L.envParams + 3] = 1; // equirect は RGBE 格納（EnvironmentMap.texture）
    d[L.envParams2] = env && env.brdfLut ? 1 : 0;
    d[L.envParams2 + 1] = shadow ? 1 : 0;
    d[L.envParams2 + 2] = shadow ? 1 / shadow.size : 0;
    d[L.envParams2 + 3] = shadow ? shadow.darkness : 1;
    d[L.shadowParams] = shadow ? shadow.bias : 0;
    d[L.shadowParams + 1] = shadow ? shadow.normalBias : 0;
    d[L.shadowParams + 2] = shadow ? shadow.softness : 1;
    d[L.shadowParams + 3] = 0;
    this.device.queue.writeBuffer(this._frameUBO, 0, d);
  }

  /** 環境の決定（WebGL2 と同じ優先順位）: scene.environment > environmentAuto > 解析近似。 */
  _updateEnvironment(scene, sunLight) {
    if (scene.environment) {
      this._env = scene.environment;
      this.stats.ibl = 'equirect' + (scene.environment.cubeMap ? ' (cube env sampled as equirect)' : '');
      return;
    }
    const auto = scene.environmentAuto;
    if (!auto) { this._env = null; this.stats.ibl = 'analytic-approx'; return; }
    let sunDirection = null;
    if (sunLight) {
      const dd = sunLight.direction, l = Math.hypot(dd[0], dd[1], dd[2]) || 1;
      sunDirection = [-dd[0] / l, -dd[1] / l, -dd[2] / l];
    }
    const opts = deriveAnalyticEnvironment({
      background: scene.background, sunDirection,
      sunColor: sunLight ? sunLight.color : undefined,
      sunIntensity: sunLight ? sunLight.intensity : undefined,
      overrides: auto === true ? {} : auto,
    });
    const key = analyticEnvironmentKey(opts);
    if (!this._autoEnv || key !== this._autoEnvKey) {
      if (this._autoEnv) this._autoEnv.dispose();
      this._autoEnv = EnvironmentMap.analytic(opts);
      this._autoEnvKey = key;
      this._textureBGs.clear();
    }
    this._autoEnv.intensity = opts.intensity;
    this._env = this._autoEnv;
    this.stats.ibl = 'analytic-auto-equirect';
  }

  /**
   * ポスト設定の解決。対応は toneMapping / bloom のみ。他の有効効果は
   * stats.postUnsupported に名前を出す（黙って無視・偽装しない）。
   */
  _resolvePost(ctx) {
    const post = ctx.postProcessing && ctx.postProcessing.effects ? ctx.postProcessing : null;
    const unsupported = [];
    let tone = null, bloom = null;
    if (post && post.enabled !== false) {
      for (const [name, eff] of post.effects) {
        if (!eff || !eff.enabled) continue;
        if (name === 'toneMapping') tone = eff;
        else if (name === 'bloom') bloom = capPostEffectSettings('bloom', eff, ctx.quality || 'high');
        else unsupported.push(name);
      }
      if (post.customShaders && post.customShaders.size) unsupported.push('customShaders');
    }
    this.stats.postUnsupported = unsupported;
    this.stats.post = (tone || bloom)
      ? [tone ? 'tonemapping:' + tone.mode : null, bloom ? 'bloom' : null].filter(Boolean).join('+')
      : 'off';
    return { tone, bloom, hdr: !!(tone || bloom) };
  }

  render(scene, camera, ctx = {}) {
    if (this.disposed) throw new MassiveEngineError('レンダラは破棄済みです。', 'E_DISPOSED');
    if (!this.ready || this.lost) return false;
    const W = this.canvas.width, H = this.canvas.height; if (!(W > 0 && H > 0)) return false;
    const st = this.stats; for (const k of Object.keys(st)) if (typeof st[k] === 'number' && k !== 'pipelines' && k !== 'bindGroups' && k !== 'programs' && !k.startsWith('compute') && !k.startsWith('storage') && !k.startsWith('readback')) st[k] = 0;
    st.shadows = false; st.shadowCascades = 0;
    const t0 = now();
    scene.updateMatrices();
    camera.updateCamera(W / Math.max(1, H));
    this.frustum.setFromMatrix(camera.viewProjection);
    const lists = scene.collect(this._lists);
    const cam = [camera._world[12], camera._world[13], camera._world[14]];
    // ライト（影つき方向光を先頭へ。シェーダは dir[0] にだけ影を掛ける）
    const ambient = [0, 0, 0], dirs = [], pts = [], spots = [];
    let caster = null;
    for (const l of lists.lights) {
      if (l.type === 'AmbientLight') { ambient[0] += l.color[0] * l.intensity; ambient[1] += l.color[1] * l.intensity; ambient[2] += l.color[2] * l.intensity; }
      else if (l.type === 'DirectionalLight') { dirs.push(l); if (l.castShadow && !caster) caster = l; }
      else if (l.type === 'PointLight') { l.updateWorldMatrix(); pts.push(l); }
      else if (l.type === 'SpotLight') { l.updateWorldMatrix(); spots.push(l); }
    }
    if (caster) { dirs.splice(dirs.indexOf(caster), 1); dirs.unshift(caster); }
    const nearDist = l => Math.hypot(l._world[12] - cam[0], l._world[13] - cam[1], l._world[14] - cam[2]);
    if (pts.length > MAX_POINT) pts.sort((a, b) => nearDist(a) - nearDist(b));
    if (spots.length > MAX_SPOT) spots.sort((a, b) => nearDist(a) - nearDist(b));
    dirs.length = Math.min(dirs.length, MAX_DIR); pts.length = Math.min(pts.length, MAX_POINT); spots.length = Math.min(spots.length, MAX_SPOT);
    this._updateEnvironment(scene, dirs[0] || null);
    const post = this._resolvePost(ctx);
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
    const gpuGroupReserve = this._gpuDriven && this._gpuDriven.scene ? this._gpuDriven.scene.groupCount : 0;
    let casterCount = 0;
    for (const m of lists.meshes) if (m.castShadow && !m.material.transparent && m.material.alphaTest <= 0 && m.geometry.mode === 'triangles') casterCount++;
    for (const m of lists.instanced) if (m.castShadow && !m.material.transparent && m.material.alphaTest <= 0 && m.geometry.mode === 'triangles' && m.count) casterCount++;
    this._ensureObjectCapacity(Math.max(1, total + casterCount + gpuGroupReserve));
    // 方向光の影（単一マップ。品質段 shadowMapSize が上限、ctx.shadows が入切）
    let shadow = null;
    const quality = normalizeQualitySettings(ctx.quality || 'high');
    if (ctx.shadows && caster) {
      const sh = caster.shadow || {};
      const size = this._ensureShadowMap(Math.min(sh.mapSize || 2048, ctx.shadowMapSize || quality.shadowMapSize));
      const e = sh.extent || 30;
      const c = sh.target || ctx.shadowCenter || [cam[0] - camera._world[8] * e, cam[1] - camera._world[9] * e, cam[2] - camera._world[10] * e];
      const dd = caster.direction, dl = Math.hypot(dd[0], dd[1], dd[2]) || 1, Ld = [dd[0] / dl, dd[1] / dl, dd[2] / dl];
      mat4.lookAt(_lv, [c[0] - Ld[0] * e * 2, c[1] - Ld[1] * e * 2, c[2] - Ld[2] * e * 2], c, Math.abs(Ld[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0]);
      mat4.ortho(_lp, -e, e, -e, e, 0.01, e * 4.5); mat4.multiply(_lvp, _lp, _lv);
      const ss = scene.shadowSettings || {};
      shadow = {
        mat: Float64Array.from(_lvp), size,
        bias: sh.bias === undefined ? 0.0006 : sh.bias,
        normalBias: sh.normalBias === undefined ? 0.03 : sh.normalBias,
        softness: Number.isFinite(ss.softness) ? Math.max(0, Math.min(4, ss.softness)) : 1,
        darkness: Number.isFinite(ss.darkness) ? Math.max(0, Math.min(1, ss.darkness)) : 1,
      };
      st.shadows = true; st.shadowCascades = 1; st.shadowMapSize = size;
    }
    // コマンド
    let encoder, pass, swap, cullPlan = new Map(), skinPlan = new Map(), meshletPlan = new Map();
    try {
      encoder = this.device.createCommandEncoder({ label: 'massive-frame' });
      swap = this.context.getCurrentTexture();
      this._ensureDepth(W, H);
      this._ensureColorTarget(W, H, post.hdr ? 'rgba16float' : this.format);
      if (post.bloom) this._ensureBloomTargets(W, H);
      // Resize 時は HZB を「参照を記録する前」に作り直す（破棄済みテクスチャ参照を防ぐ）。
      if (this._hzb) this._ensureHZB(W, H);
      skinPlan = this._prepareSkinning(encoder, opaque.concat(transp));
      meshletPlan = this._prepareMeshlets(encoder, opaque.concat(transp), camera);
      this._prepareGPUDriven(encoder, camera);
      cullPlan = this._prepareInstancedCulling(encoder, lists.instanced, camera);
    } catch (e) { throw new MassiveEngineError('WebGPU のレンダーパス開始に失敗: ' + (e && e.message ? e.message : e), 'E_WEBGPU_RENDER', e); }
    this._writeFrame(camera, scene, dirs, pts, ambient, ctx.time || 0, spots, shadow);
    let slot = 0;
    // 影パス: castShadow の不透明物だけを深度へ（透明・alphaTest は WebGL2 と同じく除外）
    if (shadow) {
      const sp = encoder.beginRenderPass({
        colorAttachments: [],
        depthStencilAttachment: { view: this._shadowView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' }
      });
      sp.setBindGroup(0, this._frameBG);
      let lastShadowPipeline = null, lastShadowPos = null, lastShadowMatrix = null, lastShadowIndex = null;
      const drawShadow = o => {
        const instanced = o.type === 'InstancedMesh';
        const g = this._geometry(o.geometry);
        const entry = this._shadowPipeline(instanced);
        if (lastShadowPipeline !== entry.pipeline) { sp.setPipeline(entry.pipeline); lastShadowPipeline = entry.pipeline; st.pipelineSets++; st.stateChanges++; }
        sp.setBindGroup(1, this._objectBG, [slot * this._objectStride]); st.bindGroupSets++;
        if (lastShadowPos !== g.position) { sp.setVertexBuffer(entry.slots.position, g.position); lastShadowPos = g.position; st.vertexBufferSets++; st.stateChanges++; }
        if (instanced) {
          const ig = this._instanced(o);
          if (lastShadowMatrix !== ig.matrix) { sp.setVertexBuffer(entry.slots.matrix, ig.matrix); lastShadowMatrix = ig.matrix; st.vertexBufferSets++; st.stateChanges++; }
          if (g.index) { if (lastShadowIndex !== g.index) { sp.setIndexBuffer(g.index, g.indexFormat); lastShadowIndex = g.index; st.indexBufferSets++; st.stateChanges++; } sp.drawIndexed(g.indexCount, o.count); }
          else sp.draw(g.vertexCount, o.count);
        } else if (g.index) {
          if (lastShadowIndex !== g.index) { sp.setIndexBuffer(g.index, g.indexFormat); lastShadowIndex = g.index; st.indexBufferSets++; st.stateChanges++; }
          sp.drawIndexed(g.indexCount);
        } else sp.draw(g.vertexCount);
        this._writeObject(o, slot); slot++;
        st.shadowDrawCalls++;
      };
      for (const m of lists.meshes) {
        if (!m.castShadow || m.material.transparent || m.material.alphaTest > 0 || m.geometry.mode !== 'triangles') continue;
        drawShadow(m);
      }
      for (const m of lists.instanced) {
        if (!m.castShadow || m.material.transparent || m.material.alphaTest > 0 || m.geometry.mode !== 'triangles' || !m.count) continue;
        drawShadow(m);
      }
      sp.end();
    }
    try {
      pass = encoder.beginRenderPass({
        colorAttachments: [{ view: this._colorView, clearValue: { r: scene.background[0], g: scene.background[1], b: scene.background[2], a: 1 }, loadOp: 'clear', storeOp: 'store' }],
        depthStencilAttachment: { view: this._depthView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' }
      });
    } catch (e) { throw new MassiveEngineError('WebGPU のレンダーパス開始に失敗: ' + (e && e.message ? e.message : e), 'E_WEBGPU_RENDER', e); }
    pass.setBindGroup(0, this._frameBG); st.bindGroupSets++;
    // 描画状態キャッシュ: 同じパイプライン/材質BG/頂点・インデックスバッファの
    // 連続描画では set* を省く（不透明は材質・ジオメトリ順にソート済み）。
    // 見た目は変えない。省いた分は stats.stateChanges 等の実測で確認できる。
    const state = { pipeline: null, matBG: null, mat: null, vbuf: new Map(), index: null, indexFormat: null, group3: null };
    const setPipeline = p => { if (state.pipeline !== p) { pass.setPipeline(p); state.pipeline = p; st.pipelineSets++; st.stateChanges++; } };
    const setMatBG = mat => {
      if (state.mat === mat && state.matBG) { st.materialBindGroupCacheHits++; return; }
      const bg = this._materialBindGroup(mat);
      if (state.matBG !== bg) { pass.setBindGroup(2, bg); state.matBG = bg; st.bindGroupSets++; st.stateChanges++; }
      state.mat = mat;
    };
    const setVBuf = (slotIdx, buf) => {
      if (state.vbuf.get(slotIdx) !== buf) { pass.setVertexBuffer(slotIdx, buf); state.vbuf.set(slotIdx, buf); st.vertexBufferSets++; st.stateChanges++; }
    };
    const setIndex = g => {
      if (state.index !== g.index || state.indexFormat !== g.indexFormat) {
        pass.setIndexBuffer(g.index, g.indexFormat); state.index = g.index; state.indexFormat = g.indexFormat;
        st.indexBufferSets++; st.stateChanges++;
      }
    };
    const draw = (o, transparent) => {
      const mat = o.material, instanced = o.type === 'InstancedMesh';
      const g = this._geometry(o.geometry);
      if (mat.pbr && !mat.unlit) st.pbrDrawCalls++;
      const mp = !instanced ? meshletPlan.get(o) : null;
      if (mp) {
        const rs = this._meshletRenderState(mp.entry, o, g, mat, transparent);
        setPipeline(rs.pipeline);
        pass.setBindGroup(1, this._objectBG, [slot * this._objectStride]); st.bindGroupSets++;
        setMatBG(mat);
        if (state.group3 !== rs.bindGroup) { pass.setBindGroup(3, rs.bindGroup); state.group3 = rs.bindGroup; st.bindGroupSets++; st.stateChanges++; }
        if (mp.mode === 'gpu') pass.drawIndirect(mp.entry.visibility.args.handle, 0);
        else pass.draw(mp.entry.hierarchy.maxTrianglesPerMeshlet * 3, mp.visible);
        this._writeObject(o, slot); slot++;
        st.drawCalls++; st.meshletDraws++;
        if (mp.mode === 'gpu') st.indirectDraws++; else st.instances += mp.visible;
        return;
      }
      const flags = { instanced, uv: !!g.uv, vcolor: !!(mat.vertexColors && g.color), tangent: !!g.tangent };
      const entry = this._pipeline(flags, { blend: transparent ? (mat.blending === 'additive' ? 'additive' : 'alpha') : 'none', doubleSided: mat.doubleSided, depthWrite: mat.depthWrite, depthTest: mat.depthTest });
      setPipeline(entry.pipeline);
      pass.setBindGroup(1, this._objectBG, [slot * this._objectStride]); st.bindGroupSets++;
      setMatBG(mat);
      setVBuf(entry.slots.position, g.position);
      setVBuf(entry.slots.normal, g.normal);
      if (flags.uv) setVBuf(entry.slots.uv, g.uv);
      if (flags.vcolor) setVBuf(entry.slots.color, g.color);
      if (flags.tangent) setVBuf(entry.slots.tangent, g.tangent);
      const plan = instanced ? cullPlan.get(o) : null;
      if (instanced) {
        const src = plan ? plan.cull : this._instanced(o);
        setVBuf(entry.slots.matrix, plan ? src.outMatrix : src.matrix);
        setVBuf(entry.slots.instColor, plan ? src.outColor : src.color);
      }
      const skin = !instanced ? skinPlan.get(o) : null;
      if (skin) { skin.integration.apply(pass, entry.slots); state.vbuf.clear(); st.skinnedMeshes++; st.skinningDispatches++; }
      let drawn = instanced ? o.count : 1;
      if (g.index) {
        setIndex(g);
        if (instanced && plan && plan.mode === 'gpu') { pass.drawIndexedIndirect(plan.cull.args, 0); drawn = -1; }
        else if (instanced) { const n = plan ? plan.visible : o.count; pass.drawIndexed(g.indexCount, n); drawn = n; }
        else pass.drawIndexed(g.indexCount);
      } else if (instanced && plan && plan.mode === 'gpu') { pass.drawIndirect(plan.cull.args, 0); drawn = -1; }
      else if (instanced) { const n = plan ? plan.visible : o.count; pass.draw(g.vertexCount, n); drawn = n; }
      else pass.draw(g.vertexCount);
      this._writeObject(o, slot); slot++;
      st.drawCalls++;
      if (instanced) {
        if (drawn < 0) { st.indirectDraws++; st.gpuCulledMeshes++; }
        else { st.instances += drawn; st.triangles += g.triangleCount * drawn; st.vertices += g.vertexCount * drawn; if (plan) st.culledInstances += o.count - drawn; }
      } else { st.triangles += g.triangleCount; st.vertices += g.vertexCount; }
    };
    for (const o of opaque) draw(o, false);
    for (const o of transp) draw(o, true);
    // GPU Particle: Compute 済みの storage buffer をそのまま描画する（CPU readback なし）。
    // 注意: 粒子パイプラインはキャンバス形式前提。HDR ポスト併用時は形式不一致に
    // なり得るため、その組み合わせは未対応として stats に出す。
    for (const sys of this._particleSystems) {
      if (!sys.visible || sys.disposed) continue;
      if (post.hdr && !st.postUnsupported.includes('gpuParticlesWithHdrPost')) st.postUnsupported.push('gpuParticlesWithHdrPost');
      st.drawCalls += sys._encodeRender(pass, camera);
      st.particleSystems = (st.particleSystems || 0) + 1;
      st.particleInstances = (st.particleInstances || 0) + sys.capacity;
    }
    const gpuDrivenGroups = this._encodeGPUDrivenDraws(pass, slot);
    pass.end();
    // このフレームの深度から HZB を作る（次フレームの Occlusion 判定用）。
    if (this._hzbWanted()) this._buildHZB(encoder, camera);
    // ブルーム: 明部抽出 → 横/縦ぼかしを品質段上限の反復だけ
    let bloomView = this._whiteView;
    if (post.bloom) {
      const bw = this._bloomSize[0], bh = this._bloomSize[1];
      const bloomData = new Float32Array(8);
      const encodeBloom = (srcView, dstView, mode, dirX, dirY, radius) => {
        bloomData[0] = mode; bloomData[1] = post.bloom.threshold; bloomData[2] = post.bloom.softKnee || 0; bloomData[3] = radius;
        bloomData[4] = dirX; bloomData[5] = dirY; bloomData[6] = 1 / bw; bloomData[7] = 1 / bh;
        this.device.queue.writeBuffer(this._bloomUBO, 0, bloomData);
        const bp = encoder.beginRenderPass({ colorAttachments: [{ view: dstView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }] });
        bp.setPipeline(this._bloomPipeline);
        bp.setBindGroup(0, this.device.createBindGroup({ layout: this._bloomBGL, entries: [
          { binding: 0, resource: this._blitSampler }, { binding: 1, resource: srcView },
          { binding: 2, resource: { buffer: this._bloomUBO } }
        ] }));
        bp.draw(3); bp.end();
      };
      encodeBloom(this._colorView, this._bloomA.view, 0, 0, 0, 1);
      let src = this._bloomA, dst = this._bloomB;
      const iterations = Math.max(1, Math.min(6, post.bloom.iterations || 3));
      for (let i = 0; i < iterations; i++) {
        const radius = (post.bloom.radius || 1) * (1 + i * 0.75);
        encodeBloom(src.view, dst.view, 1, 1, 0, radius);
        encodeBloom(dst.view, src.view, 1, 0, 1, radius);
      }
      bloomView = src.view;
    }
    // ポスト合成（トーンマッピング/ブルーム、無効時は素通し）→ スワップチェーン
    const toneMode = post.tone ? ({ aces: 1, reinhard: 2, filmic: 3 }[post.tone.mode] || 1) : 0;
    this.device.queue.writeBuffer(this._postUBO, 0, new Float32Array([
      toneMode, post.tone ? post.tone.exposure : 1, post.bloom ? 1 : 0, post.bloom ? post.bloom.intensity : 0, 0, 0, 0, 0
    ]));
    const blit = encoder.beginRenderPass({ colorAttachments: [{ view: swap.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }] });
    blit.setPipeline(this._postPipeline);
    blit.setBindGroup(0, this.device.createBindGroup({ layout: this._postBGL, entries: [
      { binding: 0, resource: this._blitSampler }, { binding: 1, resource: this._colorView },
      { binding: 2, resource: bloomView }, { binding: 3, resource: { buffer: this._postUBO } }
    ] }));
    blit.draw(3); blit.end();
    const used = slot + gpuDrivenGroups;
    if (used > 0) this.device.queue.writeBuffer(this._objectUBO, 0, this._objectData.subarray(0, used * (this._objectStride / 4)));
    this.device.queue.submit([encoder.finish()]);
    st.programs = this._shaderModules.size; st.pipelines = this._pipelines.size;
    st.uploadMs = now() - t0; st.uploadBytes = used * this._objectStride + FRAME_BYTES; st.uniformBytes = st.uploadBytes;
    st.geometries = this._countResources('geometry'); st.textures = this._countResources('texture');
    st.gpuBytes = this._estimateGpuBytes();
    return true;
  }
  _countResources(kind) { let n = 0; for (const r of this._resources) { if (kind === 'geometry' && r.positions) n++; else if (kind === 'texture' && r.wrapS !== undefined) n++; } return n; }
  _estimateGpuBytes() { let b = this._registry.bytes + FRAME_BYTES + this._objectStride * this._objectSlots; for (const r of this._resources) { if (r.positions) { const g = r._gpu.get(this); if (g) b += (g.position ? g.position.size : 0) + (g.index ? g.index.size : 0) + (g.normal ? g.normal.size : 0) + (g.uv ? g.uv.size : 0) + (g.color ? g.color.size : 0); } else if (r.wrapS !== undefined) { const g = r._gpu.get(this); if (g) b += g.width * g.height * 4; } else if (r.matrices) { const ig = r._gpu.get(this); if (ig) b += ig.capacity * 80; } } if (this._depthTexture) b += this._depthSize[0] * this._depthSize[1] * 4; if (this._colorTexture) b += this._colorSize[0] * this._colorSize[1] * (this._colorFormat === 'rgba16float' ? 8 : 4); if (this._shadowTexture) b += this._shadowSize * this._shadowSize * 4; if (this._bloomA) b += this._bloomSize[0] * this._bloomSize[1] * 16; return b; }

  /* ================================================================ 読み戻し */
  readPixels() { throw new MassiveEngineError('WebGPU の読み戻しは非同期です。readPixelsAsync() を使ってください。', 'E_BACKEND_UNSUPPORTED'); }
  async readPixelsAsync(x = 0, y = 0, w = this.canvas.width, h = this.canvas.height) {
    if (!this.ready || this.lost) throw new MassiveEngineError('WebGPU バックエンドが利用できません。', 'E_BACKEND_NOT_READY');
    const tex = this._colorTexture; // オフスクリーン（ブリット前）なので提示後も内容が保持される
    if (!tex) throw new MassiveEngineError('描画してから captureAsync() を呼んでください。', 'E_BACKEND_STATE');
    const hdr = this._colorFormat === 'rgba16float';
    const bpp = hdr ? 8 : 4;
    const bytesPerRow = Math.ceil(w * bpp / 256) * 256;
    const buffer = this.device.createBuffer({ size: bytesPerRow * h, usage: U().COPY_DST | U().MAP_READ });
    const encoder = this.device.createCommandEncoder({ label: 'readback' });
    encoder.copyTextureToBuffer({ texture: tex, origin: { x, y } }, { buffer, bytesPerRow }, { width: w, height: h });
    this.device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1);
    const mapped = buffer.getMappedRange(), out = new Uint8Array(w * h * 4);
    if (hdr) {
      // rgba16float（HDR ポスト有効時）は half float を 0..255 へ変換して返す
      const src16 = new Uint16Array(mapped);
      const half = v => { const sgn = (v >> 15) & 1, exp = (v >> 10) & 31, frac = v & 1023;
        if (exp === 0) return (sgn ? -1 : 1) * (frac / 1024) * Math.pow(2, -14);
        if (exp === 31) return frac ? NaN : (sgn ? -Infinity : Infinity);
        return (sgn ? -1 : 1) * (1 + frac / 1024) * Math.pow(2, exp - 15); };
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const si = (y * bytesPerRow) / 2 + x * 4, di = (y * w + x) * 4;
        for (let c = 0; c < 4; c++) out[di + c] = Math.max(0, Math.min(255, Math.round(half(src16[si + c]) * 255)));
      }
    } else {
      const src = new Uint8Array(mapped);
      for (let row = 0; row < h; row++) out.set(src.subarray(row * bytesPerRow, row * bytesPerRow + w * 4), row * w * 4);
    }
    buffer.unmap(); buffer.destroy();
    // WebGL の readPixels と同じ RGBA 順に揃える（キャンバスが BGRA の場合）
    if (!hdr && (this.format === 'bgra8unorm' || this.format === 'bgra8unorm-srgb')) for (let i = 0; i < out.length; i += 4) { const t = out[i]; out[i] = out[i + 2]; out[i + 2] = t; }
    return out;
  }

  /* ================================================================ GPU Skinning 接続（P3-D） */
  _registerSkinning(system) {
    if (!system || typeof system._encodeCompute !== 'function') throw new TypeError('_registerSkinning: _encodeCompute を持つシステムが必要です。');
    this._skinningSystems.add(system); return system;
  }
  _unregisterSkinning(system) { return this._skinningSystems.delete(system); }
  get skinningSystemCount() { return this._skinningSystems.size; }
  /** RenderPass の前に GPU Skinning の Compute をエンコードし、mesh → system の計画を返す。 */
  _prepareSkinning(encoder, objects) {
    const plan = new Map();
    if (!this._skinningSystems.size) return plan;
    const drawable = new Set(objects);
    for (const sys of this._skinningSystems) {
      if (sys.disposed || sys.effectiveMode !== 'gpu' || !drawable.has(sys.mesh)) continue;
      if (sys._encodeCompute(encoder, this)) plan.set(sys.mesh, sys);
    }
    return plan;
  }

  /* ================================================================ GPU Particle 接続（P3-B） */
  /** GPU Particle System を描画対象として登録する（システム側が呼ぶ）。 */
  _registerParticleSystem(system) {
    if (!system || typeof system._encodeRender !== 'function') throw new TypeError('_registerParticleSystem: _encodeRender を持つシステムが必要です。');
    this._particleSystems.add(system);
    return system;
  }
  _unregisterParticleSystem(system) { return this._particleSystems.delete(system); }
  get particleSystemCount() { return this._particleSystems.size; }

  /* ================================================================ GPU Compute（P3-A） */
  _computeLimits() {
    const L = this.device.limits || {};
    return {
      maxX: L.maxComputeWorkgroupSizeX || 256, maxY: L.maxComputeWorkgroupSizeY || 256, maxZ: L.maxComputeWorkgroupSizeZ || 64,
      maxInvocations: L.maxComputeInvocationsPerWorkgroup || 256, maxWorkgroups: L.maxComputeWorkgroupsPerDimension || 65535,
      maxStorageBinding: L.maxStorageBufferBindingSize || 134217728, storageAlignment: L.minStorageBufferOffsetAlignment || 256,
      maxBindGroups: L.maxBindGroups || 4, maxBufferSize: L.maxBufferSize || 0
    };
  }
  _validateWorkgroupSize(size) {
    const l = this._computeLimits();
    if (!size.every(n => Number.isInteger(n) && n >= 1)) throw new MassiveEngineError('workgroupSize は 1 以上の整数 [x, y, z] が必要です: ' + size.join('x'), 'E_COMPUTE_PIPELINE');
    if (size[0] > l.maxX || size[1] > l.maxY || size[2] > l.maxZ) throw new MassiveEngineError('workgroupSize ' + size.join('x') + ' は GPU の上限 (' + l.maxX + 'x' + l.maxY + 'x' + l.maxZ + ') を超えています。', 'E_COMPUTE_PIPELINE');
    const invocations = size[0] * size[1] * size[2];
    if (invocations > l.maxInvocations) throw new MassiveEngineError('workgroupSize ' + size.join('x') + ' = ' + invocations + ' invocations は GPU の上限 (' + l.maxInvocations + ') を超えています。', 'E_COMPUTE_PIPELINE');
  }
  _refreshStorageStats() {
    let bytes = 0, count = 0;
    for (const b of this._storageBuffers) if (!b.disposed) { count++; bytes += b.size; }
    this.stats.storageBuffers = count; this.stats.storageBytes = bytes;
  }
  _releaseStorageBuffer(storage) { if (this._storageBuffers.delete(storage)) this._refreshStorageStats(); }

  /** 既存 createBuffer({usage:'storage'}) を包んだ StorageBuffer を作る（二重実装しない）。 */
  createStorageBuffer({ data = null, size = 0, readOnly = false, label = '' } = {}) {
    this._checkAlive();
    if (data && data.byteLength % 4 !== 0) throw new RangeError('createStorageBuffer: data の byteLength は 4 の倍数が必要です。');
    const bytes = align4(data ? data.byteLength : size);
    if (!(bytes > 0)) throw new RangeError('createStorageBuffer: data か size が必要です。');
    const resource = this.createBuffer({ data, size: bytes, usage: ['storage', 'copy-dst', 'copy-src'], label: label || 'storage-buffer' });
    const storage = new StorageBuffer(this, resource, { readOnly, label });
    this._storageBuffers.add(storage); this._refreshStorageStats();
    return storage;
  }

  writeStorageBuffer(storage, data, offset = 0) {
    this._checkAlive();
    if (!storage || storage.disposed) throw new MassiveEngineError('StorageBuffer は破棄済みです。', 'E_DISPOSED');
    if (!data || data.byteLength === undefined) throw new TypeError('writeStorageBuffer: ArrayBuffer / TypedArray が必要です。');
    const bytes = data.byteLength;
    if (!(bytes > 0) || bytes % 4 !== 0) throw new RangeError('writeStorageBuffer: 書き込みサイズは 4 の倍数である必要があります。');
    if (!Number.isInteger(offset) || offset < 0 || offset % 4 !== 0) throw new RangeError('writeStorageBuffer: offset は 4 の倍数である必要があります。');
    if (offset + bytes > storage.size) throw new MassiveEngineError('writeStorageBuffer: 書き込み範囲 (' + (offset + bytes) + ') がバッファサイズ (' + storage.size + ') を超えています。', 'E_BUFFER_LIMIT');
    this.device.queue.writeBuffer(storage.handle, offset, data);
    this.stats.computeUploadBytes += bytes;
    return storage;
  }

  async _mapRead(buffer) {
    let lostInfo = null;
    const lost = this.device.lost.then(info => { lostInfo = info; });
    try { await Promise.race([buffer.mapAsync(typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1), lost]); }
    catch (e) {
      if (lostInfo || this.lost || (e && e.name === 'AbortError')) throw new MassiveEngineError('WebGPU デバイスが失われたため読み戻しできません。', 'E_DEVICE_LOST');
      throw new MassiveEngineError('バッファの mapAsync に失敗: ' + (e && e.message ? e.message : e), 'E_BUFFER_MAP', e);
    }
    if (lostInfo || this.lost) throw new MassiveEngineError('WebGPU デバイスが失われたため読み戻しできません。', 'E_DEVICE_LOST');
  }

  async readStorageBuffer(storage, { offset = 0, size = 0 } = {}) {
    this._checkAlive();
    if (!storage || storage.disposed) throw new MassiveEngineError('StorageBuffer は破棄済みです。', 'E_DISPOSED');
    const total = size || (storage.size - offset);
    if (!Number.isInteger(offset) || offset < 0 || offset % 4 !== 0) throw new RangeError('readStorageBuffer: offset は 4 の倍数である必要があります。');
    if (!Number.isInteger(total) || total <= 0 || total % 4 !== 0) throw new RangeError('readStorageBuffer: 読み戻しサイズは 4 の倍数の正数である必要があります。');
    if (offset + total > storage.size) throw new MassiveEngineError('readStorageBuffer: 読み戻し範囲がバッファサイズを超えています。', 'E_BUFFER_LIMIT');
    const staging = this.device.createBuffer({ size: total, usage: U().MAP_READ | U().COPY_DST, label: 'compute-readback' });
    try {
      const encoder = this.device.createCommandEncoder({ label: 'compute-readback' });
      encoder.copyBufferToBuffer(storage.handle, offset, staging, 0, total);
      this.device.queue.submit([encoder.finish()]);
      await this._mapRead(staging);
      const out = new Uint8Array(staging.getMappedRange()).slice();
      staging.unmap();
      this.stats.readbacks++; this.stats.readbackBytes += total;
      return out;
    } finally { try { staging.destroy(); } catch (_) { /* 既に破棄 */ } }
  }

  copyStorageBuffer(src, dst, { size = 0, srcOffset = 0, dstOffset = 0 } = {}) {
    this._checkAlive();
    if (!src || src.disposed) throw new MassiveEngineError('コピー元 StorageBuffer は破棄済みです。', 'E_DISPOSED');
    if (!dst || dst.disposed) throw new MassiveEngineError('コピー先 StorageBuffer は破棄済みです。', 'E_DISPOSED');
    if (dst.readOnly) throw new MassiveEngineError('read-only StorageBuffer へはコピーできません。', 'E_BUFFER_STATE');
    const total = size || Math.min(src.size - srcOffset, dst.size - dstOffset);
    if (!Number.isInteger(srcOffset) || srcOffset < 0 || srcOffset % 4 !== 0) throw new RangeError('copyStorageBuffer: srcOffset は 4 の倍数である必要があります。');
    if (!Number.isInteger(dstOffset) || dstOffset < 0 || dstOffset % 4 !== 0) throw new RangeError('copyStorageBuffer: dstOffset は 4 の倍数である必要があります。');
    if (!Number.isInteger(total) || total <= 0 || total % 4 !== 0) throw new RangeError('copyStorageBuffer: コピーサイズは 4 の倍数の正数である必要があります。');
    if (srcOffset + total > src.size || dstOffset + total > dst.size) throw new MassiveEngineError('copyStorageBuffer: コピー範囲がバッファサイズを超えています。', 'E_BUFFER_LIMIT');
    const encoder = this.device.createCommandEncoder({ label: 'compute-copy' });
    encoder.copyBufferToBuffer(src.handle, srcOffset, dst.handle, dstOffset, total);
    this.device.queue.submit([encoder.finish()]);
    return dst;
  }

  resizeStorageBuffer(storage, newSize) {
    this._checkAlive();
    if (!storage || storage.disposed) throw new MassiveEngineError('StorageBuffer は破棄済みです。', 'E_DISPOSED');
    if (!Number.isInteger(newSize) || newSize <= 0 || newSize % 4 !== 0) throw new RangeError('resizeStorageBuffer: newSize は 4 の倍数の正数である必要があります。');
    const l = this._computeLimits();
    if (l.maxBufferSize && newSize > l.maxBufferSize) throw new MassiveEngineError('resizeStorageBuffer: ' + newSize + ' bytes は maxBufferSize (' + l.maxBufferSize + ') を超えています。', 'E_BUFFER_LIMIT');
    if (newSize === storage.size) return storage;
    const old = storage.resource;
    const resource = this.createBuffer({ size: newSize, usage: ['storage', 'copy-dst', 'copy-src'], label: (storage.label || 'storage') + ':resize' });
    const copySize = Math.min(old.bytes, newSize);
    const encoder = this.device.createCommandEncoder({ label: 'compute-resize' });
    encoder.copyBufferToBuffer(old.handle, 0, resource.handle, 0, copySize);
    this.device.queue.submit([encoder.finish()]);
    storage.resource = resource;
    old.dispose();
    this._refreshStorageStats();
    return storage;
  }

  async createComputePipeline({ code, entryPoint = COMPUTE_DEFAULT_ENTRY_POINT, workgroupSize = null, label = '', constants = null } = {}) {
    this._checkAlive();
    validateComputeDescriptor({ code, entryPoint });
    const declared = parseWorkgroupSize(code);
    const wg = normalizeWorkgroupSize(workgroupSize) || declared || COMPUTE_DEFAULT_WORKGROUP_SIZE.slice();
    this._validateWorkgroupSize(wg);
    const constantsKey = constants ? JSON.stringify(Object.keys(constants).sort().map(k => [k, constants[k]])) : '';
    const key = [hashString(code), code.length, entryPoint, wg.join('x'), constantsKey].join('|');
    const cached = this._computePipelines.get(key);
    if (cached && !cached.disposed) { cached.refs++; return new ComputePipeline(this, cached); }
    const module = this.device.createShaderModule({ code, label: label || 'compute-shader' });
    if (typeof module.getCompilationInfo === 'function') {
      const info = await module.getCompilationInfo();
      const messages = Array.from(info.messages || [], m => ({ type: m.type, message: m.message, line: m.lineNum, column: m.linePos }));
      const errors = messages.filter(m => m.type === 'error');
      if (errors.length) throw new MassiveEngineError('WGSL コンピュートシェーダのコンパイルエラー [' + (label || 'compute') + ']: ' + errors.map(m => m.line + ':' + m.column + ' ' + m.message).join(' | '), 'E_WGSL');
    }
    const desc = { layout: 'auto', compute: { module, entryPoint } };
    if (constants) desc.compute.constants = constants;
    let handle;
    try { handle = this.device.createComputePipelineAsync ? await this.device.createComputePipelineAsync(desc) : this.device.createComputePipeline(desc); }
    catch (e) {
      if (e instanceof MassiveEngineError) throw e;
      throw new MassiveEngineError('Compute pipeline の作成に失敗: ' + (e && e.message ? e.message : e), 'E_COMPUTE_PIPELINE', e);
    }
    if (!handle) throw new MassiveEngineError('Compute pipeline を取得できませんでした。', 'E_COMPUTE_PIPELINE');
    const entry = new ComputePipelineEntry(this, key, handle, { layout: handle.getBindGroupLayout ? handle.getBindGroupLayout(0) : null, code, entryPoint, workgroupSize: wg, constants });
    this._computePipelines.set(key, entry);
    this.stats.computePipelines = this._computePipelines.size;
    return new ComputePipeline(this, entry);
  }

  _releaseComputePipeline(entry) {
    if (!entry || entry.disposed) return false;
    entry.refs--;
    if (entry.refs > 0) return false;
    entry.disposed = true;
    this._computePipelines.delete(entry.key);
    this.stats.computePipelines = this._computePipelines.size;
    return true;
  }

  createComputeBindGroup(pipeline, entries, { group = 0, label = '' } = {}) {
    this._checkAlive();
    if (!pipeline || pipeline.disposed || !pipeline.valid) throw new MassiveEngineError('ComputePipeline が無効です。', 'E_COMPUTE_PIPELINE');
    if (pipeline.backend !== this) throw new MassiveEngineError('ComputePipeline は別のバックエンドのものです。', 'E_COMPUTE_PIPELINE');
    const l = this._computeLimits();
    if (!Number.isInteger(group) || group < 0 || group >= l.maxBindGroups) throw new MassiveEngineError('createComputeBindGroup: group は 0〜' + (l.maxBindGroups - 1) + ' です。', 'E_COMPUTE_BIND_GROUP');
    if (!Array.isArray(entries) || !entries.length) throw new MassiveEngineError('createComputeBindGroup: entries が必要です。', 'E_COMPUTE_BIND_GROUP');
    const seen = new Set(), out = [];
    for (const e of entries) {
      if (!e || !Number.isInteger(e.binding) || e.binding < 0) throw new MassiveEngineError('createComputeBindGroup: binding は 0 以上の整数が必要です。', 'E_COMPUTE_BIND_GROUP');
      if (seen.has(e.binding)) throw new MassiveEngineError('createComputeBindGroup: binding ' + e.binding + ' が重複しています。', 'E_COMPUTE_BIND_GROUP');
      seen.add(e.binding);
      const res = e.resource || e.buffer;
      if (!res) throw new MassiveEngineError('createComputeBindGroup: binding ' + e.binding + ' に resource がありません。', 'E_COMPUTE_BIND_GROUP');
      const wrapped = !!(res.resource && res.backend);
      const resource = wrapped ? res.resource : res;
      const bufferLike = wrapped || !!(resource && (resource.handle || resource.buffer || typeof resource.size === 'number' || resource.bytes !== undefined));
      if (!bufferLike) { out.push({ binding: e.binding, resource: res }); continue; } // texture view / sampler 等
      const handle = wrapped ? res.handle : (resource.handle || resource);
      if (!handle) throw new MassiveEngineError('createComputeBindGroup: binding ' + e.binding + ' の GPU ハンドルがありません。', 'E_COMPUTE_BIND_GROUP');
      if (resource.disposed) throw new MassiveEngineError('createComputeBindGroup: binding ' + e.binding + ' のバッファは破棄済みです。', 'E_DISPOSED');
      if (resource.lost) throw new MassiveEngineError('createComputeBindGroup: binding ' + e.binding + ' のバッファはデバイスロストで無効です。', 'E_DEVICE_LOST');
      const capacity = wrapped ? res.size : (resource.bytes !== undefined ? resource.bytes : resource.size);
      const offset = e.offset === undefined ? 0 : e.offset;
      if (!Number.isInteger(offset) || offset < 0 || offset % l.storageAlignment !== 0) throw new MassiveEngineError('createComputeBindGroup: binding ' + e.binding + ' の offset は ' + l.storageAlignment + ' の倍数が必要です。', 'E_COMPUTE_BIND_GROUP');
      const size = e.size === undefined ? (capacity !== undefined ? capacity - offset : undefined) : e.size;
      if (!Number.isInteger(size) || size <= 0 || size % 4 !== 0) throw new MassiveEngineError('createComputeBindGroup: binding ' + e.binding + ' の size は 4 の倍数の正数が必要です。', 'E_COMPUTE_BIND_GROUP');
      if (capacity !== undefined && offset + size > capacity) throw new MassiveEngineError('createComputeBindGroup: binding ' + e.binding + ' の範囲がバッファサイズを超えています。', 'E_BUFFER_LIMIT');
      if (size > l.maxStorageBinding) throw new MassiveEngineError('createComputeBindGroup: binding ' + e.binding + ' の size ' + size + ' は maxStorageBufferBindingSize (' + l.maxStorageBinding + ') を超えています。', 'E_BUFFER_LIMIT');
      out.push({ binding: e.binding, resource: { buffer: handle, offset, size } });
    }
    let layout;
    try { layout = pipeline.handle.getBindGroupLayout ? pipeline.handle.getBindGroupLayout(group) : pipeline._entry.layout; }
    catch (e) { throw new MassiveEngineError('createComputeBindGroup: group ' + group + ' のレイアウトを取得できません: ' + (e && e.message ? e.message : e), 'E_COMPUTE_BIND_GROUP', e); }
    if (!layout) throw new MassiveEngineError('createComputeBindGroup: group ' + group + ' のレイアウトがありません。', 'E_COMPUTE_BIND_GROUP');
    const handle = this.device.createBindGroup({ layout, entries: out, label: label || 'compute-bind-group' });
    return new ComputeBindGroup(pipeline, handle, { group, entries: out, label });
  }

  dispatchCompute(pipeline, { bindGroups = [], workgroups = [1, 1, 1] } = {}) {
    this._checkAlive();
    if (!pipeline || pipeline.disposed || !pipeline.valid) throw new MassiveEngineError('ComputePipeline が無効です。', 'E_COMPUTE_PIPELINE');
    if (pipeline.backend !== this) throw new MassiveEngineError('ComputePipeline は別のバックエンドのものです。', 'E_COMPUTE_PIPELINE');
    const l = this._computeLimits();
    const raw = Array.isArray(workgroups) ? workgroups : [workgroups, 1, 1];
    if (raw.length < 1 || raw.length > 3) throw new RangeError('dispatchCompute: workgroups は [x, y, z] です。');
    const wg = [raw[0], raw[1] === undefined ? 1 : raw[1], raw[2] === undefined ? 1 : raw[2]];
    for (let i = 0; i < 3; i++) if (!Number.isInteger(wg[i]) || wg[i] < 1 || wg[i] > l.maxWorkgroups) throw new RangeError('dispatchCompute: workgroups[' + i + '] は 1〜' + l.maxWorkgroups + ' の整数が必要です。');
    if (!Array.isArray(bindGroups)) throw new TypeError('dispatchCompute: bindGroups は配列です。');
    const groups = new Set();
    for (const bg of bindGroups) {
      if (!bg || bg.disposed || !bg.valid) throw new MassiveEngineError('dispatchCompute: 無効な BindGroup です。', 'E_COMPUTE_DISPATCH');
      if (bg.pipeline !== pipeline) throw new MassiveEngineError('dispatchCompute: 別のパイプラインの BindGroup は使えません。', 'E_COMPUTE_DISPATCH');
      if (groups.has(bg.group)) throw new MassiveEngineError('dispatchCompute: group ' + bg.group + ' が重複しています。', 'E_COMPUTE_DISPATCH');
      groups.add(bg.group);
    }
    const encoder = this.device.createCommandEncoder({ label: 'compute-dispatch' });
    const pass = encoder.beginComputePass({ label: 'compute' });
    pass.setPipeline(pipeline.handle);
    for (const bg of bindGroups) pass.setBindGroup(bg.group, bg.handle);
    pass.dispatchWorkgroups(wg[0], wg[1], wg[2]);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    const invocations = wg[0] * wg[1] * wg[2] * pipeline.workgroupSize[0] * pipeline.workgroupSize[1] * pipeline.workgroupSize[2];
    this.stats.computePasses++; this.stats.computeDispatches++; this.stats.computeInvocations += invocations;
    pipeline.stats.dispatches++; pipeline.stats.invocations += invocations;
    return { workgroups: wg.slice(), invocations };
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
    if (this._shadowTexture) { this._shadowTexture.destroy(); this._shadowTexture = null; }
    if (this._dummyShadowTexture) { this._dummyShadowTexture.destroy(); this._dummyShadowTexture = null; }
    if (this._flatNormalTexture) { this._flatNormalTexture.destroy(); this._flatNormalTexture = null; }
    if (this._bloomA) { this._bloomA.texture.destroy(); this._bloomA = null; }
    if (this._bloomB) { this._bloomB.texture.destroy(); this._bloomB = null; }
    if (this._postUBO) { this._postUBO.destroy(); this._postUBO = null; }
    if (this._bloomUBO) { this._bloomUBO.destroy(); this._bloomUBO = null; }
    if (this._autoEnv) { this._autoEnv.dispose(); this._autoEnv = null; }
    if (this._frameUBO) { this._frameUBO.destroy(); this._frameUBO = null; }
    if (this._objectUBO) { this._objectUBO.destroy(); this._objectUBO = null; }
    this._pipelines.clear(); this._shaderModules.clear(); this._samplers.clear(); this._textureBGs.clear();
    this._destroyHZB();
    for (const m of Array.from(this._meshletCache.keys())) this._freeMeshlet(m);
    this._meshletCache.clear();
    if (this._meshletPipelines) { this._meshletPipelines.cluster.dispose(); this._meshletPipelines.meshlet.dispose(); this._meshletPipelines = null; }
    if (this._gpuDrivenQuerySet) { this._gpuDrivenQuerySet.destroy(); this._gpuDrivenQuerySet = null; }
    if (this._gpuDrivenResolve) { this._gpuDrivenResolve.destroy(); this._gpuDrivenResolve = null; }
    this._gpuDriven = null; this._gpuDrivenPipelines = null; this._gpuDrivenBG = null; this._gpuDrivenRenderCache.clear();
    if (this._hzbPlaceholder) { this._hzbPlaceholder.texture.destroy(); this._hzbPlaceholder = null; }
    if (this._hzbPipeline) { this._hzbPipeline.depthToLevel.dispose(); this._hzbPipeline.downsample.dispose(); this._hzbPipeline = null; }
    if (this._cullingPipeline) { this._cullingPipeline.dispose(); this._cullingPipeline = null; }
    for (const p of this._computePipelines.values()) p.disposed = true;
    this._computePipelines.clear(); this._storageBuffers.clear(); this._particleSystems.clear(); this._skinningSystems.clear();
    this.stats.computePipelines = 0; this.stats.storageBuffers = 0; this.stats.storageBytes = 0;
    if (this.device) { try { this.device.destroy(); } catch (_) { /* 既に lost */ } }
    this.device = null; this.adapter = null; this.context = null;
    super.dispose();
  }
}
