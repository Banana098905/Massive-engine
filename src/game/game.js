/*
 * Game: Game Runtime Core の入口。ループ・ECS・入力・シーン・ゲームオブジェクト・剛体物理・描画（Engine）を 1 つにまとめる。
 *
 *   const game = new MassiveEngine.Game({ canvas, fixedTimeStep: 1 / 60 });
 *   game.input.bind('moveForward', ['KeyW']);
 *   game.scenes.register('main', { onEnter(ctx) { ... }, onUpdate(ctx, dt) { ... } });
 *   await game.scenes.load('main');
 *   game.start();
 *
 * canvas を渡さない（headless）と描画なしで動く。テスト・サーバー側のロジック・ベンチマークに使える。
 * 既存の Engine を渡す（engine: e）こともでき、その場合 Engine 自身のループは止めて Game が駆動する
 * （Engine の addUpdate / tween / Animator / addSystem / 物理 / ジョブは Game の Update 内で動き続ける）。
 */
import { Emitter, MassiveEngineError } from '../util.js';
import { Engine } from '../engine.js';
import { Scene } from '../node.js';
import { RigidBodyWorld } from '../rigid/world.js';
import { CollisionWorld } from '../collision/index.js';
import { ResourceManager } from '../resources.js';
import { Profiler } from '../profiler.js';
import { World } from './ecs.js';
import { GameLoop } from './loop.js';
import { GameInput } from './input.js';
import { SceneManager, GameState, GameScene } from './scene.js';
import { GameObjects, defineBuiltins, installSystems } from './objects.js';
import { StreamingWorld } from '../world/streaming-world.js';
import { FloatingOrigin } from '../world/origin.js';

export class Game extends Emitter {
  /**
   * @param {object} [o]
   *  canvas / engine(既存 Engine)                 どちらも無ければ headless
   *  fixedTimeStep(1/60) maxSubSteps(8) maxFrameDt(0.1) timeScale(1) targetFps(0) stepBudgetMs(0) pauseWhenHidden(true)
   *  physics(true|false|{RigidBodyWorld のオプション})   既定 true（重力 [0,-9.81,0]・補間あり）
   *  collision(false|{CollisionWorld のオプション})
   *  layers(['default','player',…])  world({capacity,maxComponents})  state(初期ゲーム状態)
   *  input(false|{element,keyTarget,deadzone,lookSensitivity,...})  engineOptions({Engine のオプション})
   *  autoStart(false)  scheduler / document（テスト用の差し替え）  onError(fn)
   */
  constructor(o = {}) {
    super(); this.options = Object.assign({}, o); this.disposed = false; this._errorHandler = (e, s) => this._reportError(e, s);
    if (o.onError) this.on('error', o.onError);
    const fixed = o.fixedTimeStep === undefined ? 1 / 60 : o.fixedTimeStep; if (!(fixed > 0)) throw new RangeError('Game: fixedTimeStep は正の数が必要です。');
    this._hooks = { fixed: [], update: [], late: [], render: [], paused: [] }; this._profiler = null;
    // 1. ECS
    this.world = new World(Object.assign({ onError: (e, s) => this._reportError(e, s) }, o.world)); if (o.layers) this.world.defineLayers(o.layers);
    this.C = defineBuiltins(this.world); this._streaming = [];
    this.origin = null; // 1.5: Floating Origin（origin:true か {threshold,snap} を渡すと自動で作って接続する。後から new FloatingOrigin().attachGame(game) でもよい）
    // 1.4: 仕様書の書き方 game.world.createStreamingWorld(...) に合わせた別名（game.world は ECS の World）
    Object.defineProperty(this.world, 'createStreamingWorld', { value: opts => this.createStreamingWorld(opts), enumerable: false, configurable: true });
    // 2. 描画（Engine）
    this.engine = null; this._ownsEngine = false;
    if (o.engine) { this.engine = o.engine; this.engine.stop(); }
    else if (o.canvas) {
      this.engine = new Engine(Object.assign({ canvas: o.canvas, autoStart: false, controls: false, keyboard: false, pauseWhenHidden: false }, o.engineOptions)); this._ownsEngine = true;
    }
    this.sceneGraph = this.engine ? this.engine.scene : new Scene();
    this.canvas = this.engine ? this.engine.canvas : null; this.camera = this.engine ? this.engine.camera : null;
    this.resources = this.engine ? this.engine.resources : new ResourceManager();
    // 3. 物理
    this.rigid = null; this.collision = null; this._fixedDt = fixed;
    this.objects = new GameObjects(this); installSystems(this);
    if (o.origin) { this.origin = new FloatingOrigin(o.origin === true ? {} : o.origin); this.origin.attachGame(this); }
    if (o.physics !== false) this.enablePhysics(o.physics === true || o.physics === undefined ? {} : o.physics);
    if (o.collision) this.enableCollision(o.collision === true ? {} : o.collision);
    // 4. 入力・シーン・状態
    this.input = o.input === false ? null : new GameInput(Object.assign({ element: this.canvas, keyTarget: o.keyTarget, document: o.document }, o.input));
    this.state = new GameState(o.state); this.scenes = new SceneManager(this);
    // 5. ループ
    this.loop = new GameLoop({
      fixedTimeStep: fixed, maxSubSteps: o.maxSubSteps, maxFrameDt: o.maxFrameDt, timeScale: o.timeScale, targetFps: o.targetFps, stepBudgetMs: o.stepBudgetMs, pauseWhenHidden: o.pauseWhenHidden, scheduler: o.scheduler, document: o.document,
      onFrameStart: raw => this._frameStart(raw), onFixedUpdate: (dt, idx) => this._fixedUpdate(dt, idx), onUpdate: dt => this._update(dt), onLateUpdate: dt => this._lateUpdate(dt),
      onRender: (alpha, raw) => this._render(alpha, raw), onFrameEnd: raw => this._frameEnd(raw), onPausedFrame: raw => this._pausedFrame(raw), onError: (e) => this._reportError(e, 'loop')
    });
    if (o.autoStart) this.start();
  }

  /* ---------------- 状態 ---------------- */
  get isRunning() { return this.loop.running; }
  get isPaused() { return this.loop.paused; }
  get time() { return this.loop.time; }
  get dt() { return this.loop.dt; }
  get fixedTimeStep() { return this._fixedDt; }
  get frame() { return this.loop.frame; }
  get timeScale() { return this.loop.timeScale; }
  get physics() { return this.rigid; }
  get Scene() { return GameScene; }

  /* ---------------- 開始・停止・一時停止 ---------------- */
  /** ループを開始する（rAF）。既に動いていれば何もしない。 */
  start() { this._assertAlive(); if (this.loop.running) return this; this.loop.start(); this.emit('start', {}); return this; }
  /** ループを完全に止める（描画もしない）。start() で再開できる。 */
  stop() { if (this.disposed) return this; const was = this.loop.running; this.loop.stop(); if (was) this.emit('stop', {}); return this; }
  /** ゲーム内時間（Update・物理）を止める。描画は続くのでポーズ画面を出せる。入力は受け付け続ける。 */
  pause() { this._assertAlive(); if (!this.loop.paused) { this.loop.pause(); this.emit('pause', {}); } return this; }
  resume() { this._assertAlive(); if (this.loop.paused) { this.loop.resume(); this.emit('resume', {}); } return this; }
  togglePause() { return this.loop.paused ? this.resume() : this.pause(); }
  setTimeScale(v) { this.loop.setTimeScale(v); return this; }
  setTargetFps(v) { this.loop.setTargetFps(v); return this; }
  /** 一時停止中に 1 ステップだけ進める（デバッグ）。 */
  stepFrame() { this._assertAlive(); this.loop.stepFrame(); return this; }
  _assertAlive() { if (this.disposed) throw new MassiveEngineError('Game は破棄済みです。', 'E_DISPOSED'); }

  /* ---------------- 物理・衝突 ---------------- */
  /** 剛体物理（RigidBodyWorld）を有効化。固定刻みは Game のものに揃う。 */
  enablePhysics(options = {}) {
    this._assertAlive(); if (this.rigid) throw new MassiveEngineError('物理は既に有効です。', 'E_PHYSICS_EXISTS');
    const o = Object.assign({ interpolate: true, onWarning: m => this.emit('warning', { message: m }) }, options);
    o.fixedTimeStep = this._fixedDt; delete o.maxFrameDt; // Game のループが時間管理を持つ
    o.onContactBegin = (a, b, s) => { this.objects._onContact(1, a, b, s); if (options.onContactBegin) options.onContactBegin(a, b, s); };
    o.onContactStay = (a, b, s) => { this.objects._onContact(3, a, b, s); if (options.onContactStay) options.onContactStay(a, b, s); };
    o.onContactEnd = (a, b, s) => { this.objects._onContact(2, a, b, s); if (options.onContactEnd) options.onContactEnd(a, b, s); };
    this.rigid = new RigidBodyWorld(o); return this.rigid;
  }
  disablePhysics() { if (this.rigid) { this.rigid.dispose(); this.rigid = null; } return this; }
  _needPhysics() { if (!this.rigid) throw new MassiveEngineError('物理が有効ではありません（new Game({ physics: true }) か enablePhysics()）。', 'E_NO_PHYSICS'); return this.rigid; }
  enableCollision(options = {}) { this._assertAlive(); if (this.collision) throw new MassiveEngineError('衝突ワールドは既に有効です。', 'E_COLLISION_EXISTS'); this.collision = new CollisionWorld(Object.assign({ onWarning: m => this.emit('warning', { message: m }) }, options)); return this.collision; }
  disableCollision() { if (this.collision) { this.collision.dispose(); this.collision = null; } return this; }
  /**
   * 1.4: オープンワールドのストリーミングワールドを作る（チャンクの読み込み/解放・LOD・カリング・地形物理・Entity 管理）。
   * Game の ECS・剛体物理・シーングラフ・カメラに自動で接続する。Game#dispose で一緒に破棄される。
   */
  createStreamingWorld(options = {}) {
    this._assertAlive(); const sw = new StreamingWorld(Object.assign({ game: this }, options)); this._streaming.push(sw);
    sw.on('dispose', () => { const k = this._streaming.indexOf(sw); if (k >= 0) this._streaming.splice(k, 1); }); return sw;
  }
  /** プロファイラ（フェーズ別の時間・エンティティ数などを移動窓で集計）。 */
  enableProfiler(options = {}) { if (!this._profiler) this._profiler = new Profiler(options); this._profiler.enabled = true; return this._profiler; }
  get profiler() { return this._profiler; }

  /* ---------------- フック ---------------- */
  _hook(kind, fn) {
    if (typeof fn !== 'function') throw new TypeError('コールバックは関数が必要です。');
    this._hooks[kind] = this._hooks[kind].concat(fn); // 反復中の変更に強い（コピーオンライト）
    return () => { this._hooks[kind] = this._hooks[kind].filter(f => f !== fn); };
  }
  /** 毎フレーム fn(dt)。dt = 実時間 × timeScale。解除関数を返す。 */
  onUpdate(fn) { return this._hook('update', fn); }
  /** 固定刻みごと fn(fixedDt)。物理の直前に呼ばれる（力・速度の設定はここで）。 */
  onFixedUpdate(fn) { return this._hook('fixed', fn); }
  onLateUpdate(fn) { return this._hook('late', fn); }
  /** 描画の直前 fn(alpha, rawDt)。alpha は固定ステップ間の補間率。 */
  onRender(fn) { return this._hook('render', fn); }
  /** 一時停止中も毎フレーム fn(rawDt)（ポーズメニューの操作など）。 */
  onPausedUpdate(fn) { return this._hook('paused', fn); }
  _emitEvent(type, payload) { if (this.hasListeners(type)) this.emit(type, payload); }
  _reportError(e, source) {
    const err = e instanceof Error ? e : new Error(String(e)); if (source && !err.source) err.source = source;
    if (!this.emit('error', err) && typeof console !== 'undefined') console.error('Game error' + (source ? ' [' + source + ']' : '') + ':', err);
  }
  _run(list, a, b) { for (let k = 0; k < list.length; k++) { try { list[k](a, b); } catch (e) { this._reportError(e, 'hook'); } } }

  /* ---------------- フレーム処理（GameLoop から呼ばれる） ---------------- */
  _frameStart(raw) {
    if (this.input) this.input.poll();
    if (this.rigid && !this.loop.paused) { const n = this.loop.plannedSteps(raw); if (n > 0) this.rigid.prepareKinematicNodes(n); }
  }
  _fixedUpdate(fdt, idx) {
    const p = this._profiler, w = this.world;
    this._run(this._hooks.fixed, fdt); this.scenes._fixed(fdt); w.runPhase('fixed', fdt);
    if (this.rigid) { if (p) p.begin('physics'); this.rigid.step(fdt); if (p) p.end('physics'); }
    if (this.collision) { this.collision.step(); this.objects.dispatchCollisionWorldEvents(this.collision); }
    this.objects.dispatchContacts(); w.flush(); this.objects.pullPhysics();
    if (this.input) this.input.afterFixedStep();
  }
  _update(dt) {
    const p = this._profiler; if (p) p.begin('update');
    this._run(this._hooks.update, dt); this.scenes._update(dt); this.world.runPhase('update', dt);
    if (this.engine) { try { this.engine.stepFrame(dt); } catch (e) { this._reportError(e, 'engine-update'); } }
    if (p) p.end('update');
  }
  _lateUpdate(dt) { const p = this._profiler; if (p) p.begin('late'); this._run(this._hooks.late, dt); this.scenes._late(dt); this.world.runPhase('late', dt); if (p) p.end('late'); }
  _render(alpha, raw) {
    const p = this._profiler; if (p) p.begin('render');
    if (this.rigid) { this.rigid.alpha = alpha; this.rigid.syncTransforms(); }
    this._run(this._hooks.render, alpha, raw);
    if (this.engine && !this.engine.disposed) { try { this.engine.renderOnce(); } catch (e) { this._reportError(e, 'render'); } }
    if (p) p.end('render');
  }
  _pausedFrame(raw) { this._run(this._hooks.paused, raw); }
  _frameEnd() {
    if (this.input) this.input.endFrame();
    const p = this._profiler;
    if (p) {
      const s = this.loop.stats; p.record('frame', s.frameMs, { unit: 'ms', kind: 'time' }); p.record('cpu', s.cpuMs, { unit: 'ms', kind: 'time' });
      p.gauge('entities', this.world.entityCount); p.gauge('fixedSteps', s.fixedSteps);
      if (this.rigid) { const r = this.rigid.stats; p.gauge('rigidBodies', r.bodies); p.gauge('rigidActive', r.activeBodies); p.gauge('rigidContacts', r.contactPoints); }
      p.endFrame();
    }
  }
  /** ループを使わず 1 フレームぶん進める（テスト・ヘッドレス用）。ts はミリ秒の時刻。start() 済みであること。 */
  tick(ts) { this.loop.tick(ts); return this; }

  /* ---------------- 統計・メモリ・リソース ---------------- */
  getStats() {
    const s = this.loop.getStats(); s.entities = this.world.entityCount; s.scene = this.scenes.current; s.input = this.input ? { map: this.input.currentMap } : null;
    if (this.rigid) { const r = this.rigid.getStats(); s.physics = { bodies: r.bodies, active: r.activeBodies, sleeping: r.sleepingBodies, contacts: r.contactPoints, stepMs: r.stepMs, broadphase: r.broadphase }; }
    if (this.engine) { const r = this.engine.renderer.stats; s.render = { drawCalls: r.drawCalls, triangles: r.triangles, instances: r.instances, geometries: r.geometries, textures: r.textures, gpuBytes: r.gpuBytes }; }
    s.objects = Object.assign({}, this.objects.stats); if (this._streaming.length) s.streaming = this._streaming.map(w => { const c = w.getStats(); return { chunks: c.chunks, memory: c.memory.usedBytes }; });
    return s;
  }
  /** 確保しているメモリの目安。JS ヒープは performance.memory がある環境（Chromium）でだけ値が入り、それ以外は null。 */
  getMemoryStats() {
    const heap = (typeof performance !== 'undefined' && performance.memory) ? performance.memory.usedJSHeapSize / 1048576 : null;
    const w = this.world.getStats(), rb = this.rigid ? this.rigid.capacity : 0;
    return { jsHeapMB: heap, ecsBytes: w.memoryBytes, ecsCapacity: w.capacity, entities: w.entities, pooledFree: w.pooledFree, rigidCapacity: rb, gpuBytes: this.engine ? this.engine.renderer.stats.gpuBytes : null };
  }
  /** シーン解放の確認に使う、残存リソースの一覧。 */
  getResourceStats() {
    const r = { entities: this.world.entityCount, rigidBodies: this.rigid ? this.rigid.bodyCount : 0, colliders: this.collision ? this.collision.alloc.liveCount : 0, sceneGraphNodes: 0, sceneGraphChildren: this.sceneGraph.children.length, systems: this.world.systems.fixed.length + this.world.systems.update.length + this.world.systems.late.length };
    this.sceneGraph.traverse(() => { r.sceneGraphNodes++; });
    const a = this.resources.stats(); r.assets = a.count; r.assetGeometries = a.geometries; r.assetTextures = a.textures;
    if (this.engine) { const s = this.engine.renderer.stats; r.gpuGeometries = s.geometries; r.gpuTextures = s.textures; r.gpuBytes = s.gpuBytes; }
    return r;
  }

  /* ---------------- 破棄 ---------------- */
  dispose() {
    if (this.disposed) return; this.loop.stop(); this.disposed = true; this.emit('dispose', {});
    try { this.scenes.dispose(); } catch (e) { this._reportError(e, 'dispose'); }
    for (const sw of this._streaming.slice()) sw.dispose(); this._streaming = [];
    this.objects.dispose(); this.world.clear(); this.loop.dispose();
    if (this.input) this.input.dispose(); if (this.origin) { this.origin.dispose(); this.origin = null; } if (this.rigid) { this.rigid.dispose(); this.rigid = null; } if (this.collision) { this.collision.dispose(); this.collision = null; }
    if (this.engine && this._ownsEngine) this.engine.dispose(); else if (this.resources && !this.engine) this.resources.dispose();
    this._hooks = { fixed: [], update: [], late: [], render: [], paused: [] }; this.clearListeners();
  }
}
