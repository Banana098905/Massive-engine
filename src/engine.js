import { Emitter, JobQueue, RingStat, MassiveEngineError, now, clamp, parseColor } from './util.js';
import { vec3 } from './math.js';
import { Geometry } from './geometry.js';
import { Material } from './material.js';
import { Scene, Mesh, Camera, PerspectiveCamera, AmbientLight, DirectionalLight, createGridHelper } from './node.js';
import { OrbitControls } from './controls.js';
import { ModuleManager, Config, Logger } from './core/index.js';
import { BackendManager } from './render/index.js';
import { PhysicsWorld } from './physics.js';
import { PhysicsWorkerClient } from './physics-worker-client.js';
import { AssetManager } from './assets.js';
import { AdaptiveQuality, ADAPTIVE_STEPS, QUALITY_PRESETS, normalizeQualitySettings, effectiveQualitySettings, recommendedQualityForDevice, summarizeFrameStats } from './quality.js';
import { raycast, rayFromCamera } from './raycast.js';
import { serializeScene, deserializeScene } from './scene-io.js';
import { ParticleField } from './presets.js';
import { CollisionWorld } from './collision/index.js';
import { FixedTimestep } from './timestep.js';
import { Profiler } from './profiler.js';
import { InputManager } from './input.js';
import { AudioSystem } from './audio.js';
import { ResourceManager } from './resources.js';
import { DebugDraw } from './debug.js';
import { RigidBodyWorld } from './rigid/world.js';
import { PostProcessPipeline } from './postprocessing.js';
import { normalizeColorSpace } from './color-space.js';
import { SoftwareOcclusionCuller } from './occlusion.js';
import { ParticleManager } from './gpu-particles.js';
import { CullingManager } from './gpu-culling.js';
import { SkinningManager } from './gpu-skinning.js';
import { MeshletManager } from './meshlet.js';
import { GPUDrivenManager } from './gpu-driven.js';
import { AdvancedRenderingManager } from './advanced-rendering.js';
import { GPUPhysicsManager } from './gpu-physics.js';
import { SoftBodyManager } from './soft-body.js';
import { FluidSimulationManager } from './fluid.js';
import { PhysicsSimulation } from './physics-integration.js';

export const VERSION = '3.0.0';
const LIVE = new WeakMap(); // canvas -> 使用中のエンジン（同一キャンバスの二重利用を防ぐ）
const EASE = { linear: t => t, easeIn: t => t * t, easeOut: t => 1 - (1 - t) * (1 - t), easeInOut: t => t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2 };

/** WebGL 2 が使えるか。キャンバスを汚さないよう一時キャンバスで判定する。 */
export function isSupported() {
  try {
    if (typeof document === 'undefined') return false;
    const c = document.createElement('canvas'), gl = c.getContext('webgl2');
    if (!gl) return false;
    const e = gl.getExtension('WEBGL_lose_context'); if (e) e.loseContext(); return true;
  } catch (_) { return false; }
}

export class Engine extends Emitter {
  /**
   * @param {object} options
   *  canvas (必須)  autoStart(true)  autoResize(true)  pauseWhenHidden(true)  antialias(true)  maxPixelRatio(2)
   *  quality('high'|'low'|'medium'|'ultra')  renderScale  shadows(bool)  adaptiveQuality(bool|{targetFps,minScale})
   *  controls(true|false|{...})  defaultLights(true)  background  physics(false|{...})  keyboard(true)
   *  maxFrameDt(0.05)  jobBudgetMs(3)  onStats  onError
   *  backend('auto'|'webgl2'|'webgpu'|'native')  allowBackendFallback(false; true は未実装/利用不可時に別バックエンドへ明示フォールバック)
   *  backendPreference(['webgl2','webgpu','native'] など auto の優先順)  gpu(navigator.gpu の差し替え・テスト用)
   *  互換: count / gridCellSize / speed / cubeRotation を指定すると試作版と同じ粒子シーンを自動生成する。
   */
  constructor(options) {
    super();
    const tStart = now();
    const o = this.options = Object.assign({}, options);
    const canvas = o.canvas;
    if (!canvas || typeof canvas.getContext !== 'function' || String(canvas.tagName).toLowerCase() !== 'canvas') throw new TypeError('MassiveEngine requires options.canvas to be an HTML canvas element.');
    const prior = LIVE.get(canvas);
    if (prior && !prior.disposed) throw new MassiveEngineError('このキャンバスは別の MassiveEngine インスタンスが使用中です。先に dispose() するか、別のキャンバスを使ってください。', 'E_CANVAS_IN_USE');
    this.canvas = canvas; this.disposed = false; this.running = false; this._contextLost = false; this._resumeAfterHidden = false; this._resumeAfterLost = false;
    this.postProcessing = new PostProcessPipeline(o.postProcessing || {});
    /** P3: HDR（RGBA16F）描画。未対応環境では LDR に落ち、理由を stats に出す（偽装しない）。 */
    this.hdr = !!o.hdr;
    /** R3: 色空間。'legacy'（既定・従来互換）| 'linear'（sRGB入出力、リニア照明）。
     * 実行中は setColorSpace() / setOptions({colorSpace}) で切り替えられる。 */
    this.colorSpace = normalizeColorSpace(o.colorSpace);
    this._errorHandler = (e, src) => this._reportError(e, src);
    this._onStats = typeof o.onStats === 'function' ? o.onStats : null;
    if (typeof o.onError === 'function') this.on('error', o.onError);
    this.backendManager = new BackendManager({ canvas, options: { antialias: o.antialias !== false, powerPreference: o.powerPreference, preserveDrawingBuffer: !!o.preserveDrawingBuffer, gpu: o.gpu, requiredFeatures: o.requiredFeatures || null, requiredLimits: o.requiredLimits || null }, preference: o.backendPreference || null });
    this.backendManager.on('fallback', e => this.emit('warning', { message: e.reason + ' ' + e.used + ' にフォールバックしました。', requested: e.requested, used: e.used }));
    this._requestedBackend = o.backend || 'auto'; this._allowBackendFallback = !!o.allowBackendFallback;
    this.renderer = this.backendManager.create({ backend: this._requestedBackend, allowFallback: this._allowBackendFallback, preference: o.backendPreference || null });
    /** GPU Particle のファクトリ（WebGPU のみ。WebGL2 では create() が E_BACKEND_UNSUPPORTED）。 */
    this.particles = new ParticleManager(this);
    /** GPU / CPU Frustum Culling の管理（engine.culling.setMode('gpu') で InstancedMesh 描画へ反映）。 */
    this.culling = new CullingManager(this);
    /** GPU Skinning の管理（engine.skinning.create({ mesh, skeleton, binding, mode })）。 */
    this.skinning = new SkinningManager(this);
    /** Meshlet / Cluster Culling の管理（engine.meshlets.attach(mesh, hierarchy)）。 */
    this.meshlets = new MeshletManager(this);
    /** GPU Driven Rendering の管理（engine.gpuDriven.initialize() → addInstances → commit）。 */
    this.gpuDriven = new GPUDrivenManager(this);
    /** Advanced Rendering（P4-A〜C + P3）の統合設定・能力・統計。 */
    this.advanced = new AdvancedRenderingManager(this);
    /** GPU Physics（P5-A）。WebGPU は Compute、WebGL2 は CPU ミラー。 */
    this.gpuPhysics = new GPUPhysicsManager(this);
    /** Soft Body（P5-D）。CPU XPBD。 */
    this.softBodies = new SoftBodyManager(this);
    /** Fluid（P5-F）。SPH CPU ソルバ。 */
    this.fluids = new FluidSimulationManager(this);
    /** 統一 Physics Simulation（P5-G）。各システムを attach して駆動する。 */
    this.physicsSimulation = new PhysicsSimulation(this);
    LIVE.set(canvas, this);
    this.gl = this.renderer.gl || null;
    this._initPromise = null; this._startWhenReady = false;
    this._pendingBackend = this.renderer && this.renderer.ready === false && typeof this.renderer.initializeAsync === 'function' ? this.renderer : null;
    if (this.renderer && 'onDeviceLost' in this.renderer) {
      const prior = this.renderer.onDeviceLost;
      this.renderer.onDeviceLost = info => { if (prior) prior(info); this._halt(); this.emit('devicelost', info || {}); };
    }
    this.scene = new Scene(); if (o.background !== undefined) this.setBackground(o.background);
    this.camera = new PerspectiveCamera(o.fov || 50, 0.1, 5000); this.camera.setPosition(8, 6, 10);
    this.controls = null;
    if (o.controls !== false) { this.controls = new OrbitControls(this.camera, Object.assign({ distance: 14, yaw: 0.68, pitch: 0.45 }, typeof o.controls === 'object' ? o.controls : {})); this.controls.attach(canvas); }
    else this.camera.lookAt(0, 0, 0);
    this.assets = new AssetManager(); this.jobs = new JobQueue(); this.physics = null; this.particleField = null;
    // 1.1 追加（すべて opt-in。有効化するまで既存の挙動・コストは変わらない）
    this.rigid = null; this.collision = null; this.collisionStep = null; this.profiler = null; this.inputManager = null; this.audio = null; this.debug = null; this.occlusion = null; this._resources = null; this._animators = []; this._systems = [];
    this._updates = []; this._tweens = []; this._time = 0; this._lastStamp = 0; this._raf = 0;
    this.input = { keys: new Set(), pointer: { x: 0, y: 0, down: false }, isKeyDown: c => this.input.keys.has(c) };
    // 品質
    const preset = QUALITY_PRESETS[o.quality || 'high']; if (!preset) throw new RangeError('quality は ' + Object.keys(QUALITY_PRESETS).join(' / ') + ' のいずれか。');
    this.quality = normalizeQualitySettings(o.quality || 'high'); delete this.quality.name; this.qualityName = o.quality || 'high';
    // R12: maxPixelRatio は明示指定が優先。品質段を明示したときだけ段の上限を使う
    // （既定 high は従来どおり 2。medium 明示で 1.5 になりスマホ既定と一致する）。
    this._maxPixelRatio = o.maxPixelRatio === undefined ? this.quality.maxPixelRatio : o.maxPixelRatio;
    if (o.renderScale !== undefined) this.quality.renderScale = clamp(o.renderScale, 0.25, 2);
    if (o.shadows !== undefined) this.quality.shadows = !!o.shadows;
    if (o.lodBias !== undefined) this.quality.lodBias = o.lodBias;
    this.adaptive = new AdaptiveQuality(typeof o.adaptiveQuality === 'object' ? o.adaptiveQuality : { enabled: !!o.adaptiveQuality });
    this.adaptive.enabled = !!o.adaptiveQuality;
    // Core Foundation: 設定・ログ・モジュール/プラグイン管理
    this.config = new Config({ quality: this.qualityName, shadows: this.quality.shadows, adaptiveQuality: this.adaptive.enabled });
    this.log = new Logger({ level: o.logLevel || 'warn', scope: 'massive' });
    this.modules = new ModuleManager({ engine: this, config: this.config, logger: this.log });
    this._registerCoreModules();
    // 統計
    this._maxFrameDt = o.maxFrameDt || 0.05; this._jobBudget = o.jobBudgetMs === undefined ? 3 : o.jobBudgetMs; this._pauseWhenHidden = o.pauseWhenHidden !== false;
    this._frameStat = new RingStat(240); this._cpuStat = new RingStat(240); this._updStat = new RingStat(240); this._rndStat = new RingStat(240);
    this._fpsFrames = 0; this._fpsStart = 0; this._fps = 0; this._frameMs = 0; this._cpuMs = 0; this._updateMs = 0; this._renderMs = 0; this._frameCount = 0; this._initMs = 0;
    this.stats = {};
    if (o.defaultLights !== false) this.addDefaultLights();
    this._bind();
    this.resize();
    if (o.physics) this.enablePhysics(o.physics === true ? {} : o.physics);
    if (Number.isFinite(o.count)) { this.particleField = new ParticleField(this, o); this.addDefaultLights(); }
    this._initMs = now() - tStart;
    if (o.autoStart !== false) this.start();
  }

  /* ---------------- イベント配線 ---------------- */
  _bind() {
    const c = this.canvas, o = this.options, h = this._h = {};
    h.resize = () => this.resize();
    if (o.autoResize !== false) {
      if (typeof ResizeObserver !== 'undefined') { this._ro = new ResizeObserver(h.resize); this._ro.observe(c); } else window.addEventListener('resize', h.resize);
    }
    h.vis = () => {
      if (!this._pauseWhenHidden || this.disposed) return;
      if (document.hidden) { this._resumeAfterHidden = this.running; this._halt(); }
      else if (this._resumeAfterHidden && !this._contextLost) { this._resumeAfterHidden = false; this.start(); }
    };
    document.addEventListener('visibilitychange', h.vis);
    h.lost = e => {
      e.preventDefault(); this._contextLost = true; this._resumeAfterLost = this.running || this._resumeAfterLost; this._halt();
      this.renderer.handleContextLost();
      this.emit('contextlost', {}); this.emit('error', new MassiveEngineError('WebGL コンテキストが失われました。復帰すると自動で再開します。', 'E_CONTEXT_LOST'));
    };
    h.restored = () => {
      try { this.renderer.handleContextRestored(); this._contextLost = false; this.resize(); this.emit('contextrestored', {}); if (this._resumeAfterLost) { this._resumeAfterLost = false; this.start(); } }
      catch (e) { this._reportError(e, 'contextrestored'); }
    };
    c.addEventListener('webglcontextlost', h.lost, false); c.addEventListener('webglcontextrestored', h.restored, false);
    const payload = (type, e) => { const r = c.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; return { type, x, y, ndc: [x / Math.max(1, r.width) * 2 - 1, -(y / Math.max(1, r.height) * 2 - 1)], button: e.button, buttons: e.buttons, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, pointerId: e.pointerId, pointerType: e.pointerType, originalEvent: e }; };
    let down = null;
    h.pd = e => { const p = payload('pointerdown', e); this.input.pointer.down = true; this.input.pointer.x = p.x; this.input.pointer.y = p.y; down = { x: e.clientX, y: e.clientY, t: now(), button: e.button, id: e.pointerId }; this.emit('pointerdown', p); };
    h.pm = e => { const p = payload('pointermove', e); this.input.pointer.x = p.x; this.input.pointer.y = p.y; this.emit('pointermove', p); };
    h.pu = e => { const p = payload('pointerup', e); this.input.pointer.down = false; this.emit('pointerup', p); if (down && down.id === e.pointerId && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5 && now() - down.t < 600) this.emit('click', Object.assign(payload('click', e), { button: down.button })); down = null; };
    h.wh = e => this.emit('wheel', payload('wheel', e));
    c.addEventListener('pointerdown', h.pd); c.addEventListener('pointermove', h.pm); c.addEventListener('pointerup', h.pu); c.addEventListener('pointercancel', h.pu); c.addEventListener('wheel', h.wh, { passive: true });
    if (o.keyboard !== false) {
      const skip = e => { const t = e.target, n = t && t.tagName; return n === 'INPUT' || n === 'TEXTAREA' || n === 'SELECT' || (t && t.isContentEditable); };
      h.kd = e => { if (skip(e)) return; this.input.keys.add(e.code); this.emit('keydown', { type: 'keydown', code: e.code, key: e.key, originalEvent: e }); };
      h.ku = e => { this.input.keys.delete(e.code); this.emit('keyup', { type: 'keyup', code: e.code, key: e.key, originalEvent: e }); };
      h.blur = () => this.input.keys.clear();
      window.addEventListener('keydown', h.kd); window.addEventListener('keyup', h.ku); window.addEventListener('blur', h.blur);
    }
  }
  _unbind() {
    const c = this.canvas, h = this._h; if (this._ro) { this._ro.disconnect(); this._ro = null; }
    window.removeEventListener('resize', h.resize); document.removeEventListener('visibilitychange', h.vis);
    c.removeEventListener('webglcontextlost', h.lost, false); c.removeEventListener('webglcontextrestored', h.restored, false);
    c.removeEventListener('pointerdown', h.pd); c.removeEventListener('pointermove', h.pm); c.removeEventListener('pointerup', h.pu); c.removeEventListener('pointercancel', h.pu); c.removeEventListener('wheel', h.wh);
    if (h.kd) { window.removeEventListener('keydown', h.kd); window.removeEventListener('keyup', h.ku); window.removeEventListener('blur', h.blur); }
  }
  /* ---------------- モジュール / プラグイン ---------------- */
  /** 既存サブシステムを ModuleManager にファサードとして登録する（二重破棄を避けるためライフサイクルなし）。 */
  _registerCoreModules() {
    const m = this.modules;
    m.register('renderer', this.renderer, { version: VERSION, description: 'WebGL2 renderer', lifecycle: false });
    m.register('scene', this.scene, { version: VERSION, description: 'default scene', lifecycle: false });
    m.register('camera', this.camera, { version: VERSION, description: 'default camera', lifecycle: false });
    m.register('assets', this.assets, { version: VERSION, description: 'asset manager', lifecycle: false });
    m.register('jobs', this.jobs, { version: VERSION, description: 'time-budgeted job queue', lifecycle: false });
  }
  /** 登録されたモジュールを依存順に初期化する（プラグイン導入後に呼ぶ）。 */
  async initialize() { this._assertAlive(); await this.modules.initialize(); this.emit('initialized', {}); return this; }
  /** プラグインを導入する（plugin.install(manager, options) または関数）。 */
  use(plugin, options) { this._assertAlive(); this.modules.use(plugin, options); return this; }
  getModule(name) { return this.modules.get(name); }
  /** 使用するシーンを差し替える。 */
  setScene(scene) { this._assertAlive(); if (!(scene instanceof Scene)) throw new TypeError('setScene: Scene が必要です。'); this.scene = scene; this.emit('scene', { scene }); return this; }
  /** 使用するカメラを差し替える。 */
  setCamera(camera) { this._assertAlive(); if (!(camera instanceof Camera)) throw new TypeError('setCamera: Camera が必要です。'); this.camera = camera; this.emit('camera', { camera }); return this; }
  _reportError(e, source) {
    const err = e instanceof Error ? e : new Error(String(e)); if (source && !err.source) err.source = source;
    // Safari の err.stack はメッセージを含まないため、本体を文字列側にも出す
    if (!this.emit('error', err) && typeof console !== 'undefined') console.error('MassiveEngine error' + (source ? ' [' + source + ']' : '') + ': ' + err.name + ': ' + err.message, err);
  }
  _assertAlive() { if (this.disposed) throw new MassiveEngineError('MassiveEngine インスタンスは破棄済みです。', 'E_DISPOSED'); }

  /* ---------------- ライフサイクル ---------------- */
  get isRunning() { return this.running; }
  start() {
    this._assertAlive();
    if (this._pendingBackend) { this._startWhenReady = true; return this; } // WebGPU 初期化後に開始する
    if (this._contextLost) throw new MassiveEngineError('WebGL コンテキストが利用できません。復帰を待つか、dispose() して再作成してください。', 'E_CONTEXT_LOST');
    if (this.running) return this;
    if (this._pauseWhenHidden && typeof document !== 'undefined' && document.hidden) { this._resumeAfterHidden = true; return this; }
    this.running = true; this._lastStamp = 0; this._fpsStart = now(); this._fpsFrames = 0;
    this._raf = requestAnimationFrame(t => this._tick(t)); this.emit('start', {}); return this;
  }
  resume() { return this.start(); }
  /**
   * 非同期バックエンド（WebGPU）の初期化を完了してから開始する。WebGL2 では即座に完了する。
   * 例: new Engine({ canvas, backend:'webgpu' }); await engine.initializeAsync();
   */
  async initializeAsync() {
    this._assertAlive();
    if (this._initPromise) { await this._initPromise; return this; }
    this._initPromise = (async () => {
      if (this._pendingBackend) {
        // 非同期初期化失敗時は allowBackendFallback の範囲で WebGL2 へ落とし、
        // 理由を backendManager.fallbackReason / warning / stats に公開する。
        this.renderer = await this.backendManager.createAsync({ backend: this._requestedBackend, allowFallback: this._allowBackendFallback, preference: this.options.backendPreference || null });
        if (this.disposed) return;
        this._pendingBackend = null;
        this.gl = this.renderer.gl || null;
        this.resize(true);
        this.emit('backendready', { backend: this.backendName });
        if (this._startWhenReady || (this.options.autoStart !== false && !this.running)) { this._startWhenReady = false; this.start(); }
      }
      await this.modules.initialize();
    })();
    try { await this._initPromise; } finally { this._initPromise = null; }
    return this;
  }
  _halt() { this.running = false; if (this._raf) cancelAnimationFrame(this._raf); this._raf = 0; }
  stop() { if (this.disposed) return this; const was = this.running; this._resumeAfterHidden = false; this._resumeAfterLost = false; this._halt(); if (was) this.emit('stop', {}); return this; }
  dispose() {
    if (this.disposed) return;
    this.stop(); this.disposed = true; this.emit('dispose', {});
    this._unbind(); if (this.controls) this.controls.dispose();
    if (this.physicsSimulation) { this.physicsSimulation.dispose(); this.physicsSimulation = null; }
    if (this.fluids) { this.fluids.dispose(); this.fluids = null; }
    if (this.softBodies) { this.softBodies.dispose(); this.softBodies = null; }
    if (this.gpuPhysics) { this.gpuPhysics.dispose(); this.gpuPhysics = null; }
    if (this.advanced) { this.advanced.dispose(); this.advanced = null; }
    if (this.gpuDriven) { this.gpuDriven.dispose(); this.gpuDriven = null; }
    if (this.meshlets) { this.meshlets.dispose(); this.meshlets = null; }
    if (this.skinning) { this.skinning.dispose(); this.skinning = null; }
    if (this.culling) { this.culling.dispose(); this.culling = null; }
    if (this.particles) { this.particles.dispose(); this.particles = null; }
    if (this.particleField) this.particleField.dispose();
    if (this.physics) this.physics.dispose ? this.physics.dispose() : 0;
    this.physics = null; if (this.rigid) { this.rigid.dispose(); this.rigid = null; } if (this.collision) { this.collision.dispose(); this.collision = null; } if (this.inputManager) this.inputManager.dispose(); if (this.audio) this.audio.dispose(); if (this.debug) { this.debug.dispose(); this.debug = null; } if (this._resources) this._resources.dispose(); this._animators.length = 0; this._systems.length = 0;
    if (this.occlusion) { this.occlusion.detach(); this.occlusion = null; }
    this.assets.dispose(); this.jobs.clear(); this._updates.length = 0; this._tweens.length = 0;
    this._pendingBackend = null; this._startWhenReady = false;
    this.renderer.dispose(); if (this.backendManager) this.backendManager.dispose(); if (LIVE.get(this.canvas) === this) LIVE.delete(this.canvas);
    // プラグインモジュールの非同期 teardown。組み込みファサードはライフサイクルを持たないので二重破棄しない。
    this._modulesDisposal = this.modules.dispose();
    if (this._modulesDisposal && this._modulesDisposal.catch) this._modulesDisposal.catch(e => this._reportError(e, 'modules-dispose'));
    this.clearListeners(); this._onStats = null;
  }
  /** dispose() に加え、プラグインモジュールの非同期 teardown を待つ。 */
  async disposeAsync() { this.dispose(); if (this._modulesDisposal) await this._modulesDisposal; return this; }

  /* ---------------- ループ ---------------- */
  _tick(stamp) {
    if (!this.running || this.disposed || this._contextLost) return;
    const t0 = now(); let fatal = false;
    try {
      const ts = Number.isFinite(stamp) ? stamp : t0, raw = this._lastStamp ? Math.max(0, (ts - this._lastStamp) / 1000) : 1 / 60;
      const dt = Math.min(raw, this._maxFrameDt); this._lastStamp = ts; this._frameMs = raw * 1000; this._fpsFrames++;
      if (ts - this._fpsStart >= 500) { this._fps = this._fpsFrames * 1000 / (ts - this._fpsStart); this._fpsFrames = 0; this._fpsStart = ts; }
      this._step(dt);
      const tu = now(); this._updateMs = tu - t0;
      try { this._renderFrame(); } catch (e) { fatal = true; throw e; }
      const t1 = now(); this._renderMs = t1 - tu; this._cpuMs = t1 - t0; this._frameCount++;
      if (this._frameCount > 2) { this._frameStat.push(this._frameMs); this._cpuStat.push(this._cpuMs); this._updStat.push(this._updateMs); this._rndStat.push(this._renderMs); }
      if (this.adaptive.enabled && this._frameCount > 10 && this.adaptive.tick(this._frameMs, this._cpuMs, this.renderer.stats.gpuMs, t1)) { this._applyAdaptive(); }
      if (this.profiler) this._profileFrame(t0, tu, t1);
      this._publishStats();
      if (this._onStats) { try { this._onStats(this.stats); } catch (e) { this._reportError(new Error('onStats callback failed: ' + (e && e.message ? e.message : e)), 'onStats'); } }
    } catch (e) {
      if (fatal || !this.running) { this._halt(); this._reportError(e, 'render'); return; }
      this._reportError(e, 'update');
    }
    if (this.running && !this.disposed && !this._contextLost) this._raf = requestAnimationFrame(t => this._tick(t));
  }
  _step(dt) {
    this._time += dt;
    if (this._jobBudget > 0 && this.jobs.pending) this.jobs.run(this._jobBudget, (e, s) => this._reportError(e, s));
    for (const fn of this._updates.slice()) { try { fn(dt, this._time); } catch (err) { this._reportError(err, 'update-callback'); } }
    this._runTweens(dt);
    if (this.physics) {
      if (this.physics.isWorker) this.physics.update(dt); else { this.physics.advance(dt); this.physics.syncTransforms(); }
    }
    if (this.rigid) { const r = this.rigid, p = this.profiler; if (p) p.begin('rigid'); r.advance(dt); r.syncTransforms(); if (p) { p.end('rigid'); const s = r.stats; p.gauge('rigidBodies', s.bodies); p.gauge('rigidActive', s.activeBodies); p.gauge('rigidContacts', s.contactPoints); p.gauge('rigidSolverMs', s.solverMs, { unit: 'ms' }); } }
    if (this.collision) this._stepCollision(dt);
    if (this._animators.length) for (const a of this._animators) a.update(dt);
    if (this._systems.length) for (const sys of this._systems) sys.update(dt);
    this.emit('update', { dt, time: this._time });
  }
  _stepCollision(dt) {
    const prof = this.profiler; if (prof) prof.begin('collision');
    this.collisionStep.update(dt, fdt => this.collision.step(fdt));
    if (prof) { prof.end('collision'); const s = this.collision.stats; prof.gauge('collisionPairs', s.candidatePairs || 0); prof.gauge('collisionContacts', s.contacts || 0); }
  }
  _profileFrame(t0, tu, t1) {
    const p = this.profiler, r = this.renderer.stats; p.record('frame', this._frameMs, { unit: 'ms', kind: 'time' }); p.record('cpu', t1 - t0, { unit: 'ms', kind: 'time' });
    p.record('update', tu - t0, { unit: 'ms', kind: 'time' }); p.record('render', t1 - tu, { unit: 'ms', kind: 'time' });
    if (r.gpuTimer) p.record('gpu', r.gpuMs, { unit: 'ms', kind: 'time' }); else p.unsupported('gpu', 'EXT_disjoint_timer_query_webgl2 が使えない環境のため GPU 時間は計測できません');
    p.gauge('drawCalls', r.drawCalls); p.gauge('triangles', r.triangles); p.gauge('instances', r.instances); p.gauge('uploadBytes', r.uploadBytes);
    if (this.physics && this.physics.stats) p.gauge('physicsStepMs', this.physics.stats.stepMs || 0, { unit: 'ms' });
    const heap = (typeof performance !== 'undefined' && performance.memory) ? performance.memory.usedJSHeapSize / 1048576 : null;
    if (heap !== null) p.gauge('jsHeapMB', heap, { unit: 'MB' }); else p.unsupported('jsHeapMB', 'performance.memory が使えない環境');
    p.endFrame();
  }
  _shadowsOn() { const s = ADAPTIVE_STEPS[this.adaptive.enabled ? this.adaptive.level : 0]; return this.quality.shadows && s.shadow > 0 && this.renderer.shadowSupported; }
  /** R12: 自動最適化の段階まで合成した実効品質（反射/影/雲/ポストの上限）。 */
  getEffectiveQuality() { return effectiveQualitySettings({ name: this.qualityName, ...this.quality }, this.adaptive.enabled ? this.adaptive.level : 0); }
  /** R12: 雲・雨・霧システムへ品質段を配る（システムはエンジン所有でないため明示的に渡す）。 */
  applyQualityToSystems(systems = {}) {
    const q = this.getEffectiveQuality();
    if (systems.cloud && systems.cloud.setOptions) systems.cloud.setOptions({ quality: q.cloudQuality });
    if (systems.rain && systems.rain.setOptions) systems.rain.setOptions({ quality: q.rainQuality });
    if (systems.fog && systems.fog.setOptions) systems.fog.setOptions({ quality: q.fogQuality });
    if (systems.fogVolume && systems.fogVolume.setOptions) systems.fogVolume.setOptions({ quality: q.fogQuality });
    return q;
  }
  /** R12: fps 計測の要約（表示用）。gpuMs はタイマー拡張が無い環境では null。 */
  getPerformanceStats() {
    const r = this.renderer.stats || {};
    return summarizeFrameStats({
      fps: this._fps, frameMs: this._frameMs, cpuMs: this._cpuMs, updateMs: this._updateMs, renderMs: this._renderMs,
      gpuMs: r.gpuTimer ? r.gpuMs : null,
      frameP50Ms: this._frameStat.percentile(0.5), frameP95Ms: this._frameStat.percentile(0.95), frameMaxMs: this._frameStat.max(),
      drawCalls: r.drawCalls, triangles: r.triangles
    });
  }
  _renderFrame() {
    if (this._pendingBackend) throw new MassiveEngineError('WebGPU バックエンドの初期化が完了していません。await engine.initializeAsync() を先に呼んでください。', 'E_BACKEND_NOT_READY');
    this.resize(); this.emit('beforeRender', {});
    const st = ADAPTIVE_STEPS[this.adaptive.enabled ? this.adaptive.level : 0];
    const effQ = this.getEffectiveQuality();
    const ctx = { time: this._time, shadows: this._shadowsOn(), shadowMapSize: effQ.shadowMapSize, lodBias: effQ.lodBias, shadowCenter: this.controls ? Array.from(this.controls.target) : null, postProcessing: this.postProcessing, hdr: this.hdr, colorSpace: this.colorSpace, quality: effQ };
    this.renderer.render(this.scene, this.camera, ctx); this.emit('afterRender', {});
  }
  /** R7: TAA履歴を捨てる（カメラカット・シーン切替時）。WebGPU等では何もしない。 */
  resetTaaHistory() { if (this.renderer && this.renderer.resetTaaHistory) this.renderer.resetTaaHistory(); return this; }
  /** 1フレームだけ手動で描画する（stop 中のスクリーンショット等）。 */
  renderOnce() { this._assertAlive(); if (this._contextLost) return false; this._renderFrame(); this._publishStats(); return true; }
  /** 1.3: 外部ループ（Game）から「更新だけ」を 1 フレーム進める（ジョブ・addUpdate・tween・アニメ・システム・Engine 側の物理）。描画は renderOnce()。 */
  stepFrame(dt) { this._assertAlive(); this._step(dt); return this; }
  /** 描画して RGBA ピクセルを返す（検証・サムネイル用）。WebGPU では captureAsync() を使う。 */
  capture() {
    if (this.backendName === 'webgpu') throw new MassiveEngineError('WebGPU の読み戻しは非同期です。captureAsync() を使ってください。', 'E_BACKEND_UNSUPPORTED');
    this.renderOnce(); return this.renderer.readPixels();
  }
  /** 非同期の読み戻し（WebGPU 対応）。 */
  async captureAsync() { this.renderOnce(); return this.renderer.readPixelsAsync ? this.renderer.readPixelsAsync() : this.renderer.readPixels(); }
  _applyAdaptive() { this.resize(true); this.emit('quality', { level: this.adaptive.level, step: this.adaptive.step }); }

  resize(force) {
    if (this.disposed || this._contextLost) return false;
    const c = this.canvas, st = ADAPTIVE_STEPS[this.adaptive.enabled ? this.adaptive.level : 0];
    const scale = Math.max(this.adaptive.minScale || 0.25, this.quality.renderScale * st.scale);
    const dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, this._maxPixelRatio) * scale;
    const cssW = c.clientWidth || (c.parentElement && c.parentElement.clientWidth) || c.width || 300, cssH = c.clientHeight || (c.parentElement && c.parentElement.clientHeight) || c.height || 150;
    const gl = this.gl;
    if (!gl) { // WebGPU など GL コンテキストを持たないバックエンド
      const w = Math.max(1, Math.floor(cssW * dpr)), h = Math.max(1, Math.floor(cssH * dpr));
      if (force || c.width !== w || c.height !== h) {
        c.width = w; c.height = h;
        if (this.renderer && this.renderer.resize) this.renderer.resize(w, h);
        this.emit('resize', { width: w, height: h, cssWidth: cssW, cssHeight: cssH, pixelRatio: dpr }); return true;
      }
      return false;
    }
    const maxDim = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || 4096;
    const w = Math.min(maxDim, Math.max(1, Math.floor(cssW * dpr))), h = Math.min(maxDim, Math.max(1, Math.floor(cssH * dpr)));
    if (force || c.width !== w || c.height !== h) { c.width = w; c.height = h; gl.viewport(0, 0, w, h); this.emit('resize', { width: w, height: h, cssWidth: cssW, cssHeight: cssH, pixelRatio: dpr }); return true; }
    return false;
  }

  /* ---------------- 描画バックエンド ---------------- */
  /** 使用中のバックエンド名（'webgl2' | 'webgpu'）。Native は未実装。 */
  get backendName() { return this.backendManager ? this.backendManager.backendName : null; }
  /** フォールバックが起きた場合の理由（起きていなければ null）。 */
  get backendFallbackReason() { return this.backendManager ? this.backendManager.fallbackReason : null; }
  /** 非同期バックエンドの初期化が完了しているか。 */
  get isBackendReady() { return !this._pendingBackend && !!this.renderer; }
  /** バックエンドの能力レポート（limits / extensions / core・enhanced・optional の分類）。 */
  get capabilities() { return this.backendManager ? this.backendManager.capabilities : null; }
  /** GPU Compute（ComputePipeline / StorageBuffer）をこのバックエンドで実行できるか。WebGL2 は false。 */
  get isComputeSupported() { return !!(this.renderer && this.renderer.computeSupported); }

  /* ---------------- 統計 ---------------- */
  _publishStats() {
    const r = this.renderer.stats, p = this.physics ? (this.physics.stats || {}) : {};
    const jsHeap = (typeof performance !== 'undefined' && performance.memory) ? performance.memory.usedJSHeapSize / 1048576 : null;
    this.stats = {
      // 試作版互換キー
      count: this.particleField ? this.particleField.count : (p.bodies || 0), fps: this._fps, frameMs: this._frameMs, stepMs: p.stepMs || 0, integrateMs: p.integrateMs || 0, gridMs: p.gridMs || 0, collisionMs: p.collisionMs || 0,
      candidatePairs: p.candidatePairs || 0, overlaps: p.overlaps || 0, activeCells: p.activeCells || 0, uploadMs: r.uploadMs,
      // 追加
      cpuMs: this._cpuMs, updateMs: this._updateMs, renderMs: this._renderMs, frameP95Ms: this._frameStat.percentile(0.95), cpuP95Ms: this._cpuStat.percentile(0.95), frameMaxMs: this._frameStat.max(),
      gpuMs: r.gpuMs, gpuTimerSupported: r.gpuTimer, drawCalls: r.drawCalls, shadowDrawCalls: r.shadowDrawCalls, triangles: r.triangles, instances: r.instances, visibleObjects: r.visibleObjects, culledObjects: r.culledObjects,
      visibleChunks: r.visibleChunks, culledChunks: r.culledChunks, shadows: r.shadows, shadowCascades: r.shadowCascades, programs: r.programs, geometries: r.geometries, textures: r.textures, gpuBytes: r.gpuBytes, jsHeapMB: jsHeap,
      rigidBodies: this.rigid ? this.rigid.stats.bodies : 0, rigidStepMs: this.rigid ? this.rigid.stats.stepMs : 0,
      bodies: p.bodies || 0, physicsSubsteps: p.substeps || 0, physicsDroppedTime: p.droppedTime || 0, physicsOnWorker: !!(this.physics && this.physics.isWorker),
      renderScale: this.quality.renderScale * ADAPTIVE_STEPS[this.adaptive.enabled ? this.adaptive.level : 0].scale, qualityLevel: this.adaptive.level, canvasWidth: this.canvas.width, canvasHeight: this.canvas.height,
      quality: this.qualityName, frameP50Ms: this._frameStat.percentile(0.5), adaptiveEnabled: this.adaptive.enabled, adaptiveTargetFps: this.adaptive.targetFps,
      initMs: this._initMs, frames: this._frameCount, jobsPending: this.jobs.pending,
      uploadBytes: r.uploadBytes, vertices: r.vertices, textureBytes: r.textureBytes, visibilityCulled: r.visibilityCulled,
      // バックエンドと描画状態（速さの確認用。未対応バックエンドでは null/0）
      backend: this.backendName,
      backendFallback: this.backendManager ? this.backendManager.fallbackUsed : false,
      backendFallbackReason: this.backendManager ? this.backendManager.fallbackReason : null,
      stateChanges: r.stateChanges || 0, programSwitches: r.programSwitches || 0,
      textureBinds: r.textureBinds || 0, uniformUploads: r.uniformUploads || 0,
      materialCacheHits: r.materialCacheHits || 0, materialCacheMisses: r.materialCacheMisses || 0,
      pipelineSets: r.pipelineSets || 0, bindGroupSets: r.bindGroupSets || 0,
      pbrDrawCalls: r.pbrDrawCalls || 0, shadowMapSize: r.shadowMapSize || 0,
      ibl: r.ibl || null, post: r.post || null,
      postUnsupported: r.postUnsupported ? r.postUnsupported.slice() : []
    };
  }
  getStats() { if (!this.stats || !('fps' in this.stats)) this._publishStats(); return Object.assign({}, this.stats); }

  /* ---------------- シーン操作 ---------------- */
  add(...nodes) { this._assertAlive(); this.scene.add(...nodes); return this; }
  remove(...nodes) { this._assertAlive(); this.scene.remove(...nodes); return this; }
  setBackground(c) { parseColor(c, this.scene.background); return this; }
  /** R3: 色空間を切り替える。'legacy'（既定）| 'linear'。次のフレームから効く。 */
  setColorSpace(value) { this._assertAlive(); this.colorSpace = normalizeColorSpace(value); return this; }
  /** P3: IBL 用の環境マップを設定する（null で解除）。 */
  setEnvironment(env) { this._assertAlive(); this.scene.environment = env || null; return this; }
  addDefaultLights() {
    if (this._defaultLights) return this;
    this._defaultLights = [new AmbientLight(0xffffff, 0.35), new DirectionalLight(0xffffff, 0.85, { direction: [-0.45, -0.85, -0.55] })];
    this.scene.add(...this._defaultLights); return this;
  }
  _mesh(geo, o) {
    this._assertAlive();
    const m = new Mesh(geo, o.material || new Material({ color: o.color === undefined ? 0xcccccc : o.color, map: o.map || null, opacity: o.opacity === undefined ? 1 : o.opacity, unlit: o.unlit }), { castShadow: o.castShadow, receiveShadow: o.receiveShadow, name: o.name });
    if (o.position) m.setPosition(o.position[0], o.position[1], o.position[2]); if (o.scale !== undefined) typeof o.scale === 'number' ? m.setScale(o.scale) : m.setScale(o.scale[0], o.scale[1], o.scale[2]);
    if (o.rotation) m.setRotationEuler(o.rotation[0], o.rotation[1], o.rotation[2]); this.scene.add(m); return m;
  }
  addBox(o = {}) { const s = o.size || [1, 1, 1]; return this._mesh(Geometry.box(s[0], s[1], s[2]), o); }
  addSphere(o = {}) { return this._mesh(Geometry.sphere(o.radius === undefined ? 0.5 : o.radius, o.segments || 24, Math.max(2, Math.round((o.segments || 24) * 2 / 3))), o); }
  addPlane(o = {}) { return this._mesh(Geometry.plane(o.width || 10, o.depth || 10, o.segments || 1, o.segments || 1), Object.assign({ receiveShadow: true }, o)); }
  addCylinder(o = {}) { return this._mesh(Geometry.cylinder(o.radiusTop === undefined ? 0.5 : o.radiusTop, o.radiusBottom === undefined ? 0.5 : o.radiusBottom, o.height || 1, o.segments || 24), o); }
  addGrid(size = 20, divisions = 20) { const g = createGridHelper(size, divisions); this.scene.add(g); return g; }

  /* ---------------- 更新・アニメーション ---------------- */
  /** 毎フレーム fn(dt, time) を呼ぶ。戻り値の関数で解除。 */
  addUpdate(fn) { this._assertAlive(); if (typeof fn !== 'function') throw new TypeError('addUpdate: 関数が必要です。'); this._updates.push(fn); return () => { const i = this._updates.indexOf(fn); if (i >= 0) this._updates.splice(i, 1); }; }
  /** 時間ベースのアニメーション。onUpdate(t0to1, easedT)。戻り値 { cancel(), finished: Promise } */
  animate({ duration = 1, delay = 0, easing = 'linear', loop = false, onUpdate, onComplete } = {}) {
    this._assertAlive(); const ease = typeof easing === 'function' ? easing : (EASE[easing] || EASE.linear);
    let resolve; const finished = new Promise(r => { resolve = r; });
    const tw = { t: -delay, duration: Math.max(1e-6, duration), ease, loop, onUpdate, onComplete, done: false, resolve, runs: 0 };
    this._tweens.push(tw); return { cancel: () => { tw.done = true; resolve(false); }, finished };
  }
  /** target[prop] (数値 または 数値配列) を to へ補間する。ノードの位置等に使える。 */
  tween(target, to, duration = 1, opts = {}) {
    const from = {}; for (const k of Object.keys(to)) from[k] = typeof target[k] === 'number' ? target[k] : Array.from(target[k]);
    return this.animate(Object.assign({}, opts, { duration, onUpdate: (t, e) => {
      for (const k of Object.keys(to)) { if (typeof to[k] === 'number') target[k] = from[k] + (to[k] - from[k]) * e; else for (let i = 0; i < to[k].length; i++) target[k][i] = from[k][i] + (to[k][i] - from[k][i]) * e; }
      if (target.markDirty) target.markDirty();
    } }));
  }
  _runTweens(dt) {
    for (const tw of this._tweens.slice()) {
      if (tw.done) continue; tw.t += dt; if (tw.t < 0) continue;
      let u = tw.t / tw.duration; const end = u >= 1;
      if (end && tw.loop && (tw.loop === true || ++tw.runs < tw.loop)) { tw.t = 0; u = 0; } else if (end) u = 1;
      try { if (tw.onUpdate) tw.onUpdate(u, tw.ease(u)); if (end && !(tw.loop && (tw.loop === true || tw.runs < tw.loop))) { tw.done = true; if (tw.onComplete) tw.onComplete(); tw.resolve(true); } } catch (e) { tw.done = true; tw.resolve(false); this._reportError(e, 'animate'); }
    }
    this._tweens = this._tweens.filter(t => !t.done);
  }

  /* ---------------- ピッキング ---------------- */
  /** 画面座標 (クライアントpx) からのレイ */
  screenRay(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect(); this.camera.updateCamera(this.canvas.width / Math.max(1, this.canvas.height));
    return rayFromCamera(this.camera, (clientX - r.left) / Math.max(1, r.width) * 2 - 1, -((clientY - r.top) / Math.max(1, r.height) * 2 - 1));
  }
  /** raycast(ray, opts) もしくは raycast(clientX, clientY, opts)。距離昇順のヒット配列。 */
  raycast(a, b, c) {
    this._assertAlive(); this.scene.updateMatrices();
    if (typeof a === 'number') return raycast(this.scene, this.screenRay(a, b), c || {});
    return raycast(this.scene, a, b || {});
  }
  pick(clientX, clientY, opts) { const h = this.raycast(clientX, clientY, Object.assign({ limit: 1 }, opts)); return h.length ? h[0] : null; }

  /* ---------------- 設定 ---------------- */
  setQuality(q) {
    this._assertAlive();
    if (typeof q === 'string') { if (!QUALITY_PRESETS[q]) throw new RangeError('未知の品質プリセット: ' + q); const n = normalizeQualitySettings(q); delete n.name; this.quality = n; this.qualityName = q; this._maxPixelRatio = n.maxPixelRatio; }
    else if (q && typeof q === 'object') { for (const k of Object.keys(q)) { if (!(k in this.quality)) throw new RangeError('未知の品質項目: ' + k); } const n = normalizeQualitySettings({ name: this.qualityName, ...this.quality, ...q }); delete n.name; this.quality = n; this.qualityName = 'custom'; if (q.maxPixelRatio !== undefined) this._maxPixelRatio = n.maxPixelRatio; }
    else throw new TypeError('setQuality: 文字列かオブジェクトが必要です。');
    this.resize(true); this.emit('quality', { level: this.adaptive.level, quality: Object.assign({}, this.quality) }); return this;
  }
  getQuality() { return Object.assign({ name: this.qualityName, adaptiveLevel: this.adaptive.level, adaptiveEnabled: this.adaptive.enabled }, this.quality); }
  /** 実行時の設定変更。未知のキーは RangeError。 */
  setOptions(o = {}) {
    this._assertAlive();
    for (const k of Object.keys(o)) {
      switch (k) {
        case 'quality': this.setQuality(o[k]); break;
        case 'renderScale': case 'shadows': case 'lodBias': case 'shadowMapSize': case 'reflectionResolution': case 'probeResolution': case 'cloudQuality': case 'rainQuality': case 'fogQuality': case 'postResolutionScale': case 'ssrSteps': case 'ssrResolutionScale': case 'volumetricQuality': case 'bloomIterations': case 'aoEnabled': case 'motionBlurSamples': case 'antialiasSamples': this.setQuality({ [k]: (k === 'shadows' || k === 'aoEnabled') ? !!o[k] : o[k] }); break;
        case 'adaptiveQuality': { const v = o[k]; this.adaptive.enabled = typeof v === 'object' ? v.enabled !== false : !!v; if (typeof v === 'object') { if (v.targetFps) this.adaptive.targetFps = v.targetFps; if (v.minScale) this.adaptive.minScale = v.minScale; } if (!this.adaptive.enabled) { this.adaptive.reset(); this.resize(true); } break; }
        case 'background': this.setBackground(o[k]); break;
        case 'colorSpace': this.setColorSpace(o[k]); break;
        case 'maxPixelRatio': this._maxPixelRatio = o[k]; this.resize(true); break;
        case 'pauseWhenHidden': this._pauseWhenHidden = !!o[k]; break;
        case 'maxFrameDt': this._maxFrameDt = o[k]; break;
        case 'jobBudgetMs': this._jobBudget = o[k]; break;
        case 'physics': if (!this.physics) throw new MassiveEngineError('物理が有効ではありません。enablePhysics() を先に呼んでください。', 'E_NO_PHYSICS'); this.physics.setOptions(o[k]); break;
        default: throw new RangeError('setOptions: 未知の設定 ' + k);
      }
    }
    return this;
  }

  /* ---------------- 物理 ---------------- */
  /** 物理ワールドを有効化。{worker:true} で Web Worker 上で実行（Worker 非対応ならメインスレッドへフォールバック）。 */
  enablePhysics(options = {}, { worker = false } = {}) {
    this._assertAlive(); if (this.physics) throw new MassiveEngineError('物理は既に有効です。disablePhysics() を先に呼んでください。', 'E_PHYSICS_EXISTS');
    const useWorker = worker || options.worker; const o = Object.assign({}, options); delete o.worker;
    if (useWorker) {
      try { this.physics = new PhysicsWorkerClient(o, { onError: e => this._reportError(e, 'physics-worker'), onWarning: m => this._reportError(new Error(m), 'physics-warning') }); return this.physics; }
      catch (e) { this._reportError(new MassiveEngineError('物理ワーカーを起動できないためメインスレッドで実行します: ' + e.message, 'E_WORKER_UNAVAILABLE', e), 'physics'); }
    }
    o.onWarning = o.onWarning || (m => this.emit('warning', { message: m }));
    this.physics = new PhysicsWorld(o); return this.physics;
  }
  /** 1.2: 3D 剛体物理（RigidBodyWorld）。既存の enablePhysics() とは独立に併用できる。固定タイムステップ・Node 同期は自動。 */
  enableRigidBodyPhysics(options = {}) {
    this._assertAlive(); if (this.rigid) throw new MassiveEngineError('剛体物理は既に有効です。disableRigidBodyPhysics() を先に呼んでください。', 'E_RIGID_EXISTS');
    const o = Object.assign({}, options); o.onWarning = o.onWarning || (m => this.emit('warning', { message: m }));
    this.rigid = new RigidBodyWorld(o); return this.rigid;
  }
  disableRigidBodyPhysics() { if (this.rigid) { this.rigid.dispose(); this.rigid = null; } return this; }
  disablePhysics() { if (this.physics) { if (this.physics.dispose) this.physics.dispose(); this.physics = null; } return this; }

  /* ---------------- 1.1 追加機能（opt-in） ---------------- */
  /** 衝突判定ワールド（CollisionWorld）を有効化し、固定タイムステップで自動的に step する。 */
  enableCollision(options = {}) {
    this._assertAlive(); if (this.collision) throw new MassiveEngineError('衝突ワールドは既に有効です。', 'E_COLLISION_EXISTS');
    const o = Object.assign({}, options), ts = { fixedDt: o.fixedDt, maxSubSteps: o.maxSubSteps, timeScale: o.timeScale }; delete o.fixedDt; delete o.maxSubSteps; delete o.timeScale;
    for (const k of Object.keys(ts)) if (ts[k] === undefined) delete ts[k];
    o.onWarning = o.onWarning || (m => this.emit('warning', { message: m }));
    this.collision = new CollisionWorld(o); this.collisionStep = new FixedTimestep(ts); return this.collision;
  }
  disableCollision() { if (this.collision) { this.collision.dispose(); this.collision = null; this.collisionStep = null; } return this; }
  /** プロファイラを有効化（CPU/更新/描画/GPU(非対応なら unsupported)/ドローコール等を集計）。 */
  enableProfiler(options = {}) { this._assertAlive(); if (!this.profiler) this.profiler = new Profiler(options); this.profiler.enabled = true; return this.profiler; }
  disableProfiler() { if (this.profiler) this.profiler.enabled = false; return this; }
  enableInput(options = {}) { this._assertAlive(); if (!this.inputManager) this.inputManager = new InputManager(Object.assign({ element: this.canvas }, options)); return this.inputManager; }
  enableAudio(options = {}) { this._assertAlive(); if (!this.audio) this.audio = new AudioSystem(options); return this.audio; }
  /**
   * ソフトウェア・オクルージョンカリングを有効化し、renderer.visibilityFilter へ接続する。
   * options: { width, height, marginPixels, minRadius, auto, occluders, includeDynamic, refreshEvery }
   */
  enableOcclusionCulling(options = {}) {
    this._assertAlive();
    if (!this.occlusion) this.occlusion = new SoftwareOcclusionCuller(options);
    this.occlusion.attach(this, options);
    return this.occlusion;
  }
  disableOcclusionCulling() { if (this.occlusion) { this.occlusion.detach(); this.occlusion = null; } return this; }
  /** デバッグ描画（別の 2D オーバーレイ canvas。既定 OFF: debug.enabled = true で表示）。 */
  enableDebugDraw(options = {}) { this._assertAlive(); if (!this.debug) { this.debug = new DebugDraw(Object.assign({ canvas: this.canvas, camera: this.camera }, options)); this.on('afterRender', () => { if (this.debug) this.debug.flush(); }); } return this.debug; }
  /** リソースマネージャ（this.assets 互換 + 重複排除・OBJ・マテリアル共有）。初回アクセスで作られる。 */
  get resources() { if (!this._resources) this._resources = new ResourceManager(); return this._resources; }
  addAnimator(a) { this._animators.push(a); return () => { const i = this._animators.indexOf(a); if (i >= 0) this._animators.splice(i, 1); }; }
  /** update(dt) を持つ任意のシステム（ParticleSystem 等）を毎フレーム更新対象に登録する。 */
  addSystem(sys) { if (!sys || typeof sys.update !== 'function') throw new TypeError('addSystem: update(dt) を持つオブジェクトが必要です。'); this._systems.push(sys); return () => { const i = this._systems.indexOf(sys); if (i >= 0) this._systems.splice(i, 1); }; }

  /* ---------------- シーンの保存・読込 ---------------- */
  saveScene() {
    this._assertAlive(); const cam = this.camera, c = this.controls;
    const { json, warnings } = serializeScene(this.scene, { camera: { fov: cam.fov, near: cam.near, far: cam.far, position: Array.from(cam.position), controls: c ? { target: Array.from(c.target), distance: c.distance, yaw: c.yaw, pitch: c.pitch } : null } });
    json.engineVersion = VERSION; this.lastSaveWarnings = warnings; return json;
  }
  saveSceneString(space) { return JSON.stringify(this.saveScene(), null, space); }
  /** JSON(オブジェクト/文字列)から読み込み。replace(既定 true)なら既存シーンの内容を破棄して置き換える。 */
  loadScene(json, { replace = true, restoreCamera = true } = {}) {
    this._assertAlive(); const { root, camera } = deserializeScene(json);
    if (replace) { for (const ch of this.scene.children.slice()) { ch.traverse(n => { if (n.disposeResources) n.disposeResources(); }); ch.removeFromParent(); } this._defaultLights = null; }
    if (root.background) this.scene.background = root.background;
    for (const ch of root.children.slice()) this.scene.add(ch);
    if (restoreCamera && camera) {
      this.camera.fov = camera.fov; this.camera.near = camera.near; this.camera.far = camera.far;
      if (this.controls && camera.controls) { this.controls.target.set(camera.controls.target); this.controls.distance = camera.controls.distance; this.controls.yaw = camera.controls.yaw; this.controls.pitch = camera.controls.pitch; this.controls.update(); } else this.camera.position.set(camera.position);
    }
    return this;
  }

  /* ---------------- 試作版 API 互換 ---------------- */
  _pf(name) { this._assertAlive(); if (!this.particleField) throw new MassiveEngineError(name + '() は create({count}) の互換モードでのみ使えます。', 'E_NOT_PARTICLE_MODE'); return this.particleField; }
  setCount(n) { this._pf('setCount').setCount(n); return this; }
  setSpeed(v) { this._pf('setSpeed').setSpeed(v); return this; }
  setGridCellSize(v) { this._pf('setGridCellSize').setGridCellSize(v); return this; }
  reset() { this._pf('reset').reset(); return this; }
  get count() { return this.particleField ? this.particleField.count : 0; }
  get gridCellSize() { return this.particleField ? this.particleField.gridCellSize : 0.6; }
  get cubeRotation() { return this.particleField ? this.particleField.spin : true; }
  set cubeRotation(v) { if (this.particleField) this.particleField.setSpin(v); }
}
