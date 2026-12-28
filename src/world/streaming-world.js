/*
 * StreamingWorld: Open World Streaming System（1.4）の中心。
 *
 *   const world = game.createStreamingWorld({ chunkSize: 64, loadRadius: 4, unloadRadius: 6, maxLoadedChunks: 128 });
 *   // 同じ意味で game.world.createStreamingWorld(...) も使える（game.world は ECS の World なので別名を用意してある）
 *   world.setCenter(player.position);   // プレイヤー（またはカメラ）の位置
 *   world.update();                     // 毎フレーム 1 回。読み込み・解放・LOD・物理登録・カリングを時間予算内で進める
 *   world.getChunkAt(x, z);             // Chunk | null
 *
 * 役割分担（別モジュール）
 *   terrain.js   地形データの生成（純関数。ストリーミングを知らない）      loader.js  非同期・優先順位・キャンセルの読み込みスケジューラ
 *   lod.js       LOD 選択（ヒステリシス）と個別メッシュの LOD             culling.js チャンク単位のフラスタムカリング・（実験的）地形オクルージョン
 *   memory.js    LRU キャッシュと段階的解放                                physics.js チャンクごとの物理登録（高さ場）
 *   entities.js  チャンクごとの Entity 管理（凍結・休眠・復元）            stats.js   計測
 */
import { Emitter, MassiveEngineError, now } from '../util.js';
import { Group, Mesh, InstancedMesh } from '../node.js';
import { Geometry } from '../geometry.js';
import { Material } from '../material.js';
import { Texture } from '../texture.js';
import { mat4 } from '../math.js';
import { TerrainGenerator, buildTerrainArrays, makeDetailTextureData } from './terrain.js';
import { TerrainWorkerPool, defaultWorkerFactory } from './worker-pool.js';
import { Chunk, CHUNK_STATE as ST, chunkKey } from './chunk.js';
import { ChunkScheduler } from './loader.js';
import { ChunkCache, MemoryBudget } from './memory.js';
import { selectLod, LODManager } from './lod.js';
import { ChunkCuller, TerrainOcclusion } from './culling.js';
import { ChunkPhysics } from './physics.js';
import { ChunkEntityManager } from './entities.js';
import { StreamingStats, jsHeapMB } from './stats.js';
import { PropLibrary } from './props.js';

const DEFAULTS = {
  chunkSize: 64, cells: 32, loadRadius: 4, unloadRadius: 6, maxLoadedChunks: 128, physicsRadius: 2, minLoadRadius: 1,
  lodDistances: null, lodHysteresis: 0.12, lodBias: 1, lodSpeedFactor: 0.5, lodSpeedRef: 40, neighborLodLimit: true, lodMinDwellFrames: 30, maxLodRebuildsPerFrame: 2, propMaxLod: 2,
  frameBudgetMs: 4, maxConcurrentLoads: 4, maxUnloadsPerFrame: 4, maxPhysicsPerFrame: 2, tileCells: 8,
  cacheChunks: 64, cacheMB: 48, memoryBudgetMB: 256, props: true, culling: true, occlusion: false, lookAhead: 1.0,
  terrain: null, generator: null, autoUpdate: false,
  castShadow: false, workers: 'auto', workerCount: 0, workerTimeoutMs: 15000, workerFactory: null, geomorph: true, gpuPreupload: true, origin: null, simulation: { nearRadius: 1, midInterval: 0.05, farInterval: 0.25, dormantInterval: 1.0 }
};

export class StreamingWorld extends Emitter {
  /**
   * @param {object} [o]
   *  chunkSize(64) cells(32: LOD0 の分割数) loadRadius(4) unloadRadius(6) maxLoadedChunks(128) physicsRadius(2)
   *  lodDistances([80,160,260] m を chunkSize/64 倍) lodHysteresis(0.12) propMaxLod(2: これより粗い LOD では木・岩を描かない)
   *  frameBudgetMs(4) maxConcurrentLoads(4) maxUnloadsPerFrame(4) maxPhysicsPerFrame(2) cacheChunks(64) memoryBudgetMB(256)
   *  terrain({seed,...}: TerrainGenerator のオプション) generator(自前の生成器: generateChunk(cx,cz,{chunkSize,cells}) を持つもの)
   *  props(true) culling(true) occlusion(false: 実験的) autoUpdate(false: true なら Game の Update で自動 update)
   *  game / ecs / rigid / sceneRoot / camera（Game を渡せば自動で取得。省略するとその機能なし = ヘッドレスでも動く）
   */
  constructor(o = {}) {
    super(); const c = this.options = Object.assign({}, DEFAULTS, o); this.simulation = Object.assign({}, DEFAULTS.simulation, o.simulation);
    if (!(c.chunkSize > 0) || !Number.isInteger(c.cells) || c.cells < 2) throw new RangeError('StreamingWorld: chunkSize > 0 と cells(2 以上の整数) が必要です。');
    if (!(c.loadRadius > 0) || c.unloadRadius < c.loadRadius) throw new RangeError('StreamingWorld: unloadRadius は loadRadius 以上が必要です。');
    if (!(c.maxLoadedChunks >= 1)) throw new RangeError('StreamingWorld: maxLoadedChunks は 1 以上が必要です。');
    this.game = c.game || null; this.ecs = c.ecs || (this.game && this.game.world) || null; this.rigid = c.rigid || (this.game && this.game.rigid) || null;
    this.sceneRoot = c.sceneRoot || (this.game && this.game.sceneGraph) || null; this.camera = c.camera || (this.game && this.game.camera) || null;
    this.origin = c.origin || (this.game && this.game.origin) || null; this._unOrigin = this.origin ? this.origin.onShift(() => this._onOriginShift()) : null;
    this.chunkSize = c.chunkSize; this.cells = c.cells; this.disposed = false; this._forceSync = false; this._workerWarned = false;
    this.terrain = c.generator || new TerrainGenerator(c.terrain || {});
    if (!this.terrain.seedInt) this.terrain.seedInt = 0;
    this.root = new Group('StreamingWorld'); this.root.userData.noOriginShift = true; if (this.sceneRoot) this.sceneRoot.add(this.root); // チャンクは絶対座標から配置し直すので、原点の自動シフト対象から外す
    this.chunks = new Map(); this._terrainEdits = []; this.scheduler = new ChunkScheduler({ budgetMs: c.frameBudgetMs, maxConcurrent: c.maxConcurrentLoads });
    // 1.5: 地形生成ワーカー（自前の generator は Worker へ渡せないので同期のまま）。'auto' = Web Worker がある環境（ブラウザ）だけ使う。Node では workers:true / 数値で明示。
    this.pool = null; this.workerMode = 'sync';
    const wo = c.workers, wantW = !c.generator && wo !== false && wo !== 0 && (wo === 'auto' ? typeof Worker !== 'undefined' : true);
    if (wantW) { const f = c.workerFactory || defaultWorkerFactory(); if (f) { this.pool = new TerrainWorkerPool({ terrain: this.terrain.options, workers: typeof wo === 'number' ? wo : c.workerCount, timeoutMs: c.workerTimeoutMs, factory: f }); this.workerMode = 'worker'; this.pool.prewarm(); this.scheduler.maxConcurrent = Math.max(this.scheduler.maxConcurrent, this.pool.size * 2); } }
    this.cache = new ChunkCache({ maxEntries: c.cacheChunks, maxBytes: c.cacheMB * 1048576 }); this.budget = new MemoryBudget({ limitBytes: c.memoryBudgetMB * 1048576 });
    this.stats = new StreamingStats(); this.culler = new ChunkCuller(); this.lod = new LODManager();
    this.occlusion = new TerrainOcclusion((x, z) => { const ch = this.chunks.get(chunkKey(Math.floor(x / this.chunkSize), Math.floor(z / this.chunkSize))); return ch && ch.data ? ch.data.heightAtLocal(x - ch.cx * this.chunkSize, z - ch.cz * this.chunkSize) : NaN; }, { enabled: !!c.occlusion });
    this.physics = this.rigid ? new ChunkPhysics(this.rigid, { tileCells: c.tileCells }) : null;
    this.entities = new ChunkEntityManager(this); Object.assign(this.entities, { midInterval: this.simulation.midInterval, farInterval: this.simulation.farInterval, dormantInterval: this.simulation.dormantInterval });
    // LOD テーブル: ステップ（cells を割り切るもの）と距離
    this.lodSteps = [1, 2, 4, 8].filter(s => c.cells % s === 0 && c.cells / s >= 2);
    const k = c.chunkSize / 64; this.lodDistances = (c.lodDistances || [80, 160, 260].map(d => d * k)).slice(0, this.lodSteps.length - 1);
    this.center = { x: 0, y: 0, z: 0 }; this.velocity = { x: 0, z: 0 }; this._lastCenter = null; this._lastCenterT = 0; this._cc = [NaN, NaN]; this._planDirty = true;
    this.effLoadRadius = c.loadRadius; this.failures = new Map(); this.aheadChunks = 0; this._recover = 0; this.frame = 0; this._lastGameFrame = -1; this._unloadList = []; this._idleWaiters = []; this._lodCursor = 0;
    this._material = null; this._detail = null; this._props = null; this._unhooks = []; this._lastT = now(); this.cameraPos = [0, 0, 0];
    this.memory = { stage: 0, ratio: 0, usedBytes: 0 };
    if (this.game) {
      this._unhooks.push(this.game.onRender(() => { if (c.culling) this._cull(); }));
      if (c.autoUpdate) this._unhooks.push(this.game.onUpdate(() => { if (c.follow) { const f = () => (typeof c.follow === 'function' ? c.follow() : c.follow); if (this.origin && c.autoOrigin !== false) this.origin.update(f()); this.setCenter(f()); } this.update(); }));
    }
  }

  /* ---------------- 座標・問い合わせ ---------------- */
  keyOf(cx, cz) { return chunkKey(cx, cz); }
  /** 原点（Floating Origin）の X / Z オフセット。原点なしなら 0。 描画座標 + オフセット = 絶対座標。 */
  get originX() { return this.origin ? this.origin.x : 0; }
  get originZ() { return this.origin ? this.origin.z : 0; }
  /** 公開メソッドの x, z は「描画座標」（原点なしなら絶対座標と同じ）。内部（chunk, center, terrain）は絶対座標。 */
  worldToChunk(x, z) { return [Math.floor((x + this.originX) / this.chunkSize), Math.floor((z + this.originZ) / this.chunkSize)]; }
  /** (cx, cz) のチャンク（読み込み中・待機中も含む）。無ければ null。 */
  getChunk(cx, cz) { return this.chunks.get(chunkKey(cx, cz)) || null; }
  /** ワールド座標 (x, z) を含むチャンク。 */
  getChunkAt(x, z) { return this.getChunk(Math.floor((x + this.originX) / this.chunkSize), Math.floor((z + this.originZ) / this.chunkSize)); }
  /** 読み込み済みチャンクの一覧（新しい配列）。 */
  get loadedChunks() { const a = []; for (const c of this.chunks.values()) if (c.state === ST.LOADED) a.push(c); return a; }
  isChunkLoaded(cx, cz) { const c = this.getChunk(cx, cz); return !!c && c.state === ST.LOADED; }
  /** 地形の高さ。読み込み済みなら描画・物理と同じ三角形補間、そうでなければ生成関数から直接。 */
  getHeightAt(x, z) { x += this.originX; z += this.originZ; const c = this.getChunk(Math.floor(x / this.chunkSize), Math.floor(z / this.chunkSize)); if (c && c.data) { const h = c.data.heightAtLocal(x - c.cx * this.chunkSize, z - c.cz * this.chunkSize); if (h === h) return h; } return this.terrain.heightAt(x, z); }
  /** Edit loaded or future terrain. mode: raise/lower/flatten; coordinates are render-space world x/z. */
  editTerrain({ x, z, radius, mode = 'raise', strength = 1, targetHeight = 0 } = {}) {
    if (!Number.isFinite(x + z) || !(radius > 0) || !Number.isFinite(radius + strength + targetHeight) || !['raise', 'lower', 'flatten'].includes(mode)) throw new RangeError('editTerrain: invalid brush arguments');
    const edit = { x: x + this.originX, z: z + this.originZ, radius, mode, strength, targetHeight, id: this._terrainEdits.length + 1 }; this._terrainEdits.push(edit);
    let changed = 0; const touched = [];
    for (const chunk of this.chunks.values()) if (chunk.state === ST.LOADED && chunk.data) { const n = this._applyEditToData(chunk.data, edit); if (n) { changed += n; chunk._terrainEditVersion = this._terrainEdits.length; touched.push(chunk); } }
    for (const chunk of touched) this._refreshEditedChunk(chunk);
    this.emit('terrainChanged', { edit: { ...edit }, chunks: touched.map(c => ({ cx: c.cx, cz: c.cz })), vertices: changed }); return { vertices: changed, chunks: touched.length, editId: edit.id };
  }
  _applyEditToData(data, edit) {
    const n=data.applyHeightBrush(edit.x,edit.z,edit.radius,edit.mode,edit.strength,edit.targetHeight);
    if(n&&typeof this.terrain._shade==='function'){const col=[0,0,0],w=data.cells+1;for(let j=0;j<w;j++)for(let i=0;i<w;i++){const k=data.index(i,j),x=data.cx*this.chunkSize+i*data.cell,z=data.cz*this.chunkSize+j*data.cell;data.materials[k]=this.terrain._shade(x,z,data.heights[k],data.normals[k*3+1],col);data.colors[k*3]=col[0];data.colors[k*3+1]=col[1];data.colors[k*3+2]=col[2];}}
    return n;
  }
  _applyPendingTerrainEdits(data) { let v = data._terrainEditVersion || 0; for (; v < this._terrainEdits.length; v++) this._applyEditToData(data, this._terrainEdits[v]); data._terrainEditVersion = v; }
  _refreshEditedChunk(chunk) {
    const wasPhysical = chunk.physicsActive; if (wasPhysical && this.physics) this.physics.unregister(chunk);
    chunk.lodArrays = []; const geo = this._lodGeometry(chunk, chunk.lod); const old = chunk.mesh.geometry; chunk.mesh.geometry = geo; old.dispose();
    if (wasPhysical && this.physics) this.physics.register(chunk, this.originX, this.originZ);
    this._updateBytes(chunk); this.emit('terrainChunkUpdated', { chunk });
  }
  serializeTerrainEdits() { return { version: 1, edits: this._terrainEdits.map(e => ({ ...e })) }; }
  restoreTerrainEdits(snapshot) {
    if (!snapshot || snapshot.version !== 1 || !Array.isArray(snapshot.edits)) throw new TypeError('restoreTerrainEdits: unsupported terrain edit data');
    this._terrainEdits = [];
    for (const e of snapshot.edits) { if (!e || !Number.isFinite(e.x + e.z + e.radius + e.strength + e.targetHeight) || !(e.radius > 0) || !['raise','lower','flatten'].includes(e.mode)) throw new TypeError('restoreTerrainEdits: invalid edit'); this._terrainEdits.push({ x:e.x,z:e.z,radius:e.radius,mode:e.mode,strength:e.strength,targetHeight:e.targetHeight,id:this._terrainEdits.length+1 }); }
    // Rebuild loaded chunks from the deterministic generator, then replay the journal.
    for (const chunk of this.chunks.values()) if (chunk.state === ST.LOADED && chunk.data) { const fresh=this.terrain.generateChunk(chunk.cx,chunk.cz,{chunkSize:this.chunkSize,cells:this.cells}); for(const e of this._terrainEdits)this._applyEditToData(fresh,e); fresh._terrainEditVersion=this._terrainEdits.length; chunk.data=fresh; this.cache.put(chunk.key,fresh); this._refreshEditedChunk(chunk); }
    return this;
  }
  getNormalAt(x, z, out = [0, 1, 0]) { x += this.originX; z += this.originZ; const c = this.getChunk(Math.floor(x / this.chunkSize), Math.floor(z / this.chunkSize)); if (c && c.data && c.data.normalAtLocal(x - c.cx * this.chunkSize, z - c.cz * this.chunkSize, out)) return out; return this.terrain.normalAt(x, z, 1, out); }
  /** 足元の地面（物理）が登録済みか。 */
  isGroundReady(x, z) { return this.entities.isGroundReady(x, z); }
  /** チャンク中心と現在の中心の距離（チャンク単位）。 */
  chunkDistance(c) { const S = this.chunkSize; return Math.hypot(c.cx + 0.5 - this.center.x / S, c.cz + 0.5 - this.center.z / S); }
  /** 共有マテリアル（地形）。 */
  get terrainMaterial() {
    if (!this._material) { const d = makeDetailTextureData(64, 3); this._detail = new Texture({ data: d.data, width: d.width, height: d.height }, { name: 'terrain-detail' }); this._material = new Material({ color: 0xffffff, vertexColors: true, map: this._detail, specular: 0.03, name: 'terrain' }); }
    return this._material;
  }
  get propLibrary() { return this._props || (this._props = new PropLibrary()); }

  /* ---------------- 中心・カメラ ---------------- */
  /** 中心位置を設定。配列 [x,y,z] / Float64Array / {x,y,z} / (x, y, z) を受け付ける。velocity は省略すると前回との差から推定する。 */
  setCenter(p, y, z) {
    let x; if (typeof p === 'number') { x = p; } else if (p && p.length >= 3) { x = p[0]; y = p[1]; z = p[2]; } else if (p && 'x' in p) { x = p.x; y = p.y; z = p.z; } else throw new TypeError('setCenter: [x,y,z] か {x,y,z} が必要です。');
    if (!isFinite(x + y + z)) throw new RangeError('setCenter: 有限数が必要です。');
    if (this.origin) { x += this.origin.x; z += this.origin.z; } // 描画座標 → 絶対座標（center は常に絶対座標）
    const t = now(); if (this._lastCenter && t > this._lastCenterT) { const dt = (t - this._lastCenterT) / 1000, vx = (x - this._lastCenter[0]) / dt, vz = (z - this._lastCenter[2]) / dt, a = Math.min(1, dt * 4); if (dt < 1 && Math.hypot(x - this._lastCenter[0], z - this._lastCenter[2]) < this.chunkSize * 8) { this.velocity.x += (vx - this.velocity.x) * a; this.velocity.z += (vz - this.velocity.z) * a; } else { this.velocity.x = this.velocity.z = 0; } }
    this._lastCenter = [x, y, z]; this._lastCenterT = t; this.center.x = x; this.center.y = y; this.center.z = z; return this;
  }
  setCamera(camera) { this.camera = camera; return this; }
  /** LOD 距離の基準（カメラがあればカメラ位置、なければ中心）。 */
  _camPos() { const cam = this.camera; if (cam && cam._world) { this.cameraPos[0] = cam._world[12] + this.originX; this.cameraPos[1] = cam._world[13]; this.cameraPos[2] = cam._world[14] + this.originZ; } else { this.cameraPos[0] = this.center.x; this.cameraPos[1] = this.center.y; this.cameraPos[2] = this.center.z; } return this.cameraPos; }

  /* ---------------- 毎フレーム ---------------- */
  /**
   * 1 フレームぶんの処理（同じ Game フレームで 2 回呼んでも 2 回目は何もしない）。
   * @param {{budgetMs:(number|undefined), dt:(number|undefined), force:(boolean|undefined)}} [o] budgetMs を Infinity にすると予算なし（ロード画面・テスト用）。dt は休眠ロジック等に渡す経過秒（省略時は Game の dt）
   */
  update(o = {}) {
    if (this.disposed) return this; const gf = this.game ? this.game.frame : -1; if (gf >= 0 && gf === this._lastGameFrame && o.force !== true && o.budgetMs === undefined) return this; this._lastGameFrame = gf;
    const t0 = now(), unlimited = o.budgetMs === Infinity, dt = o.dt !== undefined ? o.dt : this.game ? this.game.dt : Math.min(0.1, (t0 - this._lastT) / 1000); this._lastT = t0; this.frame++; this.stats.frame(t0);
    const S = this.chunkSize, ccx = Math.floor(this.center.x / S), ccz = Math.floor(this.center.z / S);
    if (this._planDirty || ccx !== this._cc[0] || ccz !== this._cc[1] || this.frame % 30 === 0) { this._cc[0] = ccx; this._cc[1] = ccz; this._plan(); this._planDirty = false; }
    if (this.pool) { this.pool.tick(t0); if (this.pool.disabled && !this._workerWarned) this._workerFallback(null); }
    this.scheduler.run(o.budgetMs === undefined ? this.options.frameBudgetMs : o.budgetMs);
    this._unloadStep(unlimited); this._lodStep(unlimited); if (this.physics) this._physicsStep(unlimited); this._memoryStep();
    this.entities.update(dt); const cp = this._camPos(); this.lod.update(cp[0], cp[1], cp[2]);
    if (this.options.culling && !this.game) this._cull();
    this._notifyIdle();
    const ms = now() - t0; this.stats.push('updateMs', ms); if (this.game) this.stats.push('cpuMs', this.game.loop.stats.cpuMs || 0);
    return this;
  }
  /** 読み込み・LOD・物理登録がすべて終わるまで予算なしで進める（ロード画面・テスト・ヘッドレス用。メインスレッドを止める）。 */
  flush(maxRounds = 64) {
    // Worker の結果は非同期なので、予算なしの同期読み込みでは Worker を使わず（仕事を取り消して）メインスレッドで生成する
    this._forceSync = true; if (this.pool) this.pool.cancelAll(); this.scheduler.releaseWaits();
    try { for (let i = 0; i < maxRounds; i++) { this.update({ budgetMs: Infinity, force: true }); if (this.isIdle()) break; } } finally { this._forceSync = false; }
    return this;
  }
  isIdle() { if (this._planDirty || !this.scheduler.idle || this._unloadList.length) return false; if (this.physics) for (const c of this.chunks.values()) if (c.state === ST.LOADED && !c.physicsActive && this.chunkDistance(c) <= this.options.physicsRadius + 0.5) return false; return true; }
  /** 読み込みが落ち着いたら解決する Promise（update() が呼ばれ続けていること）。 */
  whenIdle() { return this.isIdle() ? Promise.resolve(this) : new Promise(r => this._idleWaiters.push(r)); }
  _notifyIdle() { if (this._idleWaiters.length && this.isIdle()) { const w = this._idleWaiters; this._idleWaiters = []; for (const r of w) r(this); } }

  /* ---------------- 計画: どのチャンクを読み込み / 解放するか ---------------- */
  _priority(c) {
    const S = this.chunkSize, dx = c.cx + 0.5 - this.center.x / S, dz = c.cz + 0.5 - this.center.z / S, d = Math.hypot(dx, dz); let s = d;
    if (c.cx === this._cc[0] && c.cz === this._cc[1]) s -= 100; // 足元のチャンクは最優先
    const sp = Math.hypot(this.velocity.x, this.velocity.z); if (sp > 1 && d > 0.01) s -= 0.8 * (dx * this.velocity.x + dz * this.velocity.z) / (d * sp); // 進行方向を優先
    return s;
  }
  _plan() {
    const S = this.chunkSize, R = this.effLoadRadius, px = this.center.x / S, pz = this.center.z / S, max = this.options.maxLoadedChunks, want = [], t = now();
    // 先読み（1.5）: 速く動いているほど、進行方向の読み込み範囲を最大 lookAhead × 2 チャンクぶん広げる（メモリ逼迫時・最小半径では広げない）
    const sp = Math.hypot(this.velocity.x, this.velocity.z), spN = Math.min(1, sp / this.options.lodSpeedRef), ahead = this.memory.stage >= 2 ? 0 : this.options.lookAhead * 2 * spN, fx = sp > 1 ? this.velocity.x / sp : 0, fz = sp > 1 ? this.velocity.z / sp : 0; this.aheadChunks = ahead;
    const U = this.options.unloadRadius + ahead, Rm = R + ahead;
    for (let cz = Math.floor(pz - Rm - 1); cz <= Math.ceil(pz + Rm); cz++) for (let cx = Math.floor(px - Rm - 1); cx <= Math.ceil(px + Rm); cx++) {
      const dx = cx + 0.5 - px, dz = cz + 0.5 - pz, d = Math.hypot(dx, dz); let ok = d <= R;
      if (!ok && ahead > 0 && d <= Rm) ok = (dx * fx + dz * fz) / d > 0.6 && d <= R + ahead * (dx * fx + dz * fz) / d; // 進行方向の扇形
      if (!ok) continue; const f = this.failures.get(chunkKey(cx, cz)); if (f && f.until > t) continue; // 失敗直後は待つ（指数バックオフ）
      want.push({ cx, cz, d });
    }
    want.sort((a, b) => a.d - b.d); if (want.length > max) want.length = max;
    const wantKeys = new Set();
    for (const w of want) { const key = chunkKey(w.cx, w.cz); wantKeys.add(key); if (!this.chunks.has(key)) this._enqueue(new Chunk(w.cx, w.cz)); }
    // 範囲外へ出た待機中・読み込み中は取り消す（高速移動で無駄な読み込みを溜めない）／解放半径の外は解放リストへ
    const list = [];
    for (const c of this.chunks.values()) {
      const d = this.chunkDistance(c);
      if (c.state !== ST.LOADED) { if (!wantKeys.has(c.key)) this._cancel(c); continue; }
      if (d > U) list.push(c);
    }
    // 上限超過: 保護対象（want）以外の遠い順に解放
    let over = this.chunks.size - max; if (over > 0) { const cand = []; for (const c of this.chunks.values()) if (c.state === ST.LOADED && !wantKeys.has(c.key) && list.indexOf(c) < 0) cand.push(c); cand.sort((a, b) => this.chunkDistance(b) - this.chunkDistance(a)); for (const c of cand) { if (over <= 0) break; list.push(c); over--; } }
    list.sort((a, b) => this.chunkDistance(b) - this.chunkDistance(a)); this._unloadList = list;
    this.scheduler.reprioritize(c => this._priority(c)); if (this.pool) this.pool.reprioritize(t => this._priority(t.tag));
  }
  _enqueue(chunk) {
    chunk.queuedAt = now(); this.chunks.set(chunk.key, chunk);
    this.scheduler.enqueue(chunk, this._priority(chunk), () => this._load(chunk), { onDone: (c, ms) => this._onLoaded(c, ms), onCancel: c => this._onCancelled(c), onError: (c, e) => this._onFailed(c, e) });
    this.emit('chunkQueued', { chunk });
  }
  _cancel(chunk) { this.scheduler.cancel(chunk); }
  _onCancelled(chunk) { this._releaseVisuals(chunk, false); this.chunks.delete(chunk.key); chunk.state = ST.UNLOADED; this.stats.counters.loadsCancelled++; this.emit('chunkCancelled', { chunk }); }
  _onFailed(chunk, err) { this._releaseVisuals(chunk, false); this.chunks.delete(chunk.key); chunk.state = ST.UNLOADED; const f = this.failures.get(chunk.key) || { n: 0, until: 0 }; f.n++; f.until = now() + Math.min(30000, 250 * Math.pow(2, f.n - 1)); this.failures.set(chunk.key, f); this.stats.counters.loadFailures++; this.emit('chunkFailed', { chunk, error: err, retryInMs: f.until - now() }); if (!this.emit('error', err) && typeof console !== 'undefined') console.error('StreamingWorld: チャンク読み込み失敗', chunk.cx, chunk.cz, err); }

  /* ---------------- 読み込み（ジェネレータ: yield のたびに時間予算を確認できる） ----------------
   * 段階（1.5）: ① 生成（Worker。無ければメインで同期）→ ② ジオメトリ組み立て → ③ 配置物 → ④ GPU 登録（事前アップロード）→ ⑤ シーンへ確定
   * ①の Worker 待ちは CPU を使わない（yield { wait }）。②〜⑤は 1 ステップずつ時間予算に収まるよう分割。 */
  _useWorkers() { return !!this.pool && this.pool.available && !this._forceSync; }
  *_load(chunk) {
    chunk.state = ST.LOADING; let committed = false, last = now(), cpu = 0, task = null; const lap = () => { const t = now(); cpu += t - last; last = t; }; // yield のあいだ（他の仕事・描画）は含めない: 各区間の実行時間だけを足す
    try {
      let data = this.cache.get(chunk.key), lods = null;
      if (data) { chunk.cacheHit = true; this.stats.counters.cacheHits++; } else {
        this.stats.counters.cacheMisses++;
        if (this._useWorkers()) {
          const S = this.chunkSize; task = this.pool.submit({ cx: chunk.cx, cz: chunk.cz, chunkSize: S, cells: this.cells, steps: this.lodSteps, geomorph: this.options.geomorph }, this._priority(chunk), chunk); chunk._task = task;
          lap(); yield { wait: () => this._forceSync || task.state === 'done' || task.state === 'failed' || task.state === 'cancelled' }; last = now();
          if (task.state === 'done') { data = task.result.data; lods = task.result.lods; chunk.genMs = task.result.genMs; chunk.viaWorker = true; this.stats.counters.workerChunks++; this.stats.push('genMs', chunk.genMs); this.stats.push('workerRoundTripMs', task.doneAt - task.startedAt); this.stats.push('workerQueueMs', task.startedAt - task.submittedAt); }
          else { if (task.state === 'queued' || task.state === 'running') this.pool.cancel(task); if (!this._forceSync) this._workerFallback(task.error); }
          task = null; chunk._task = null;
        }
        if (!data) { const g0 = now(); data = this.terrain.generateChunk(chunk.cx, chunk.cz, { chunkSize: this.chunkSize, cells: this.cells }); chunk.genMs = now() - g0; this.stats.push('genMs', chunk.genMs); this.stats.counters.syncChunks++; }
        this._applyPendingTerrainEdits(data); this.cache.put(chunk.key, data);
      }
      if (chunk.cacheHit) this._applyPendingTerrainEdits(data);
      chunk.data = data; chunk.lodArrays = lods || []; chunk.cpuBytes = data.byteSize; lap(); yield; last = now();
      const m0 = now(), lod = Math.max(this._desiredLod(chunk, -1), this._memMinLod(chunk)), geo = this._lodGeometry(chunk, lod); chunk.lod = lod; chunk._geo = geo; lap(); yield; last = now();
      const props = this._buildProps(chunk, lod); chunk._props = props; lap(); yield; last = now();
      if (this.options.gpuPreupload && this._preupload(geo)) { lap(); yield; last = now(); }
      // 確定（1 ステップで一気に: 中途半端な状態を描画させない）
      const root = new Group('chunk(' + chunk.cx + ',' + chunk.cz + ')'); root.setPosition(chunk.cx * this.chunkSize - this.originX, 0, chunk.cz * this.chunkSize - this.originZ);
      const mesh = new Mesh(geo, this.terrainMaterial, { static: true, frustumCulled: true, name: 'terrain' }); mesh.receiveShadow = true; mesh.castShadow = !!this.options.castShadow; mesh.morphRange = this._morphRange(lod); root.add(mesh); chunk.mesh = mesh;
      chunk.propMeshes = props; if (props) for (const p of props) root.add(p);
      chunk.root = root; this.root.add(root); chunk._geo = null; chunk._props = null; chunk.lodFrame = this.frame; this._updateBytes(chunk); chunk.state = ST.LOADED; committed = true; this.stats.push('meshMs', now() - m0); lap();
    } finally { if (task && (task.state === 'queued' || task.state === 'running') && this.pool) this.pool.cancel(task); chunk._task = null; if (!committed) { this._releaseVisuals(chunk, true); chunk.state = ST.UNLOADED; } chunk.loadMs = cpu; }
  }
  _workerFallback(err) {
    this.stats.counters.workerFallbacks++;
    if (!this._workerWarned && this.pool && this.pool.disabled) { this._workerWarned = true; this.workerMode = 'sync-fallback'; this.emit('workerFallback', { reason: this.pool.disabledReason }); if (typeof console !== 'undefined') console.warn('StreamingWorld: 地形生成ワーカーを使えないため、メインスレッドの時間分割生成に切り替えました: ' + this.pool.disabledReason); }
    void err;
  }
  /** LOD レベル level のジオメトリを作る（Worker が作った配列があればそれを使い、無ければ同期で作る）。 */
  _lodGeometry(chunk, level) {
    let a = chunk.lodArrays[level];
    if (!a) a = chunk.lodArrays[level] = buildTerrainArrays(chunk.data, this.lodSteps[level], { morphStep: this.options.geomorph ? this.lodSteps[level + 1] || 0 : 0 });
    return new Geometry({ name: 'terrain(' + chunk.cx + ',' + chunk.cz + ')@' + this.lodSteps[level], positions: a.positions, normals: a.normals, colors: a.colors, uvs: a.uvs, indices: a.indices, morph: a.morph });
  }
  /** ジオモーフィングの範囲 [始まる距離, 終わる距離]（カメラからの水平距離, m）。最も粗い LOD は null（モーフなし）。 */
  _morphRange(level) {
    if (!this.options.geomorph || level >= this.lodDistances.length) return null;
    const k = 1 / this.lodScale, end = this.lodDistances[level] * (1 - this.options.lodHysteresis) * k, base = level > 0 ? this.lodDistances[level - 1] * k : 0; return [base + 0.6 * (end - base), end];
  }
  /** GPU 登録（頂点バッファのアップロード）を描画より前に済ませる。描画器が無い（ヘッドレス）・失効中なら何もしない。 */
  _preupload(geo) {
    const eng = this.game && this.game.engine, r = eng && eng.renderer; if (!r || r.lost || r.disposed || !r.uploadGeometry) return false;
    const t0 = now(); try { r.uploadGeometry(geo); } catch (e) { return false; } this.stats.push('uploadMs', now() - t0); return true;
  }
  _onLoaded(chunk, wallMs) { this.failures.delete(chunk.key); this.stats.counters.chunksLoaded++; this.stats.push('loadMs', chunk.loadMs); this.stats.push('loadLatencyMs', now() - chunk.queuedAt); this.emit('chunkLoaded', { chunk }); void wallMs; }
  /** 木・岩の InstancedMesh（チャンクローカル座標）。粗い LOD や粗すぎるときは作らない。 */
  _buildProps(chunk, lod) {
    if (!this.options.props || lod > this.options.propMaxLod || this.memory.stage >= 2 && this.chunkDistance(chunk) > 2.5) return null;
    const d = chunk.data, lib = this.propLibrary, out = [], S = this.chunkSize, k = S / 64, M = mat4.create();
    const mk = (arr, geos, mat, name, dist) => {
      const n = arr.length / 5; if (!n) return; const im = new InstancedMesh(geos[0], mat, { capacity: n, dynamic: false, lods: geos.slice(1).map((g, i) => ({ geometry: g, distance: dist[i] * k })), maxDistance: 330 * k, name }); im.setCount(n);
      for (let i = 0; i < n; i++) { const s = arr[i * 5 + 3], r = arr[i * 5 + 4], c = Math.cos(r) * s, sn = Math.sin(r) * s; M.fill(0); M[0] = c; M[2] = -sn; M[5] = s; M[8] = sn; M[10] = c; M[12] = arr[i * 5]; M[13] = arr[i * 5 + 1]; M[14] = arr[i * 5 + 2]; M[15] = 1; im.setMatrixAt(i, M); }
      im.castShadow = !!this.options.castShadow; out.push(im);
    };
    mk(d.trees, lib.tree, lib.treeMaterial, 'trees', [70, 160]); mk(d.rocks, lib.rock, lib.rockMaterial, 'rocks', [90]); return out.length ? out : null;
  }
  _updateBytes(chunk) { let g = chunk.mesh ? chunk.mesh.geometry.byteSize : 0; if (chunk.propMeshes) for (const p of chunk.propMeshes) g += p.byteSize; chunk.gpuBytes = g; let c = chunk.data ? chunk.data.byteSize : 0; if (chunk.lodArrays) for (const a of chunk.lodArrays) if (a) c += a.positions.byteLength + a.normals.byteLength + a.colors.byteLength + a.uvs.byteLength + a.indices.byteLength + (a.morph ? a.morph.byteLength : 0); chunk.cpuBytes = c; }
  /** 読み込み途中・解放時に、チャンクが所有する描画資源（地形ジオメトリ・インスタンスバッファ）を解放する。共有資源（配置物ジオメトリ・マテリアル）は解放しない。 */
  _releaseVisuals(chunk, partial) {
    if (chunk.root) { chunk.root.removeFromParent(); chunk.root = null; }
    if (chunk.mesh) { chunk.mesh.geometry.dispose(); chunk.mesh.removeFromParent(); chunk.mesh = null; } else if (partial && chunk._geo) { chunk._geo.dispose(); }
    chunk._geo = null; chunk.lodArrays = null; const ps = chunk.propMeshes || (partial ? chunk._props : null); if (ps) for (const p of ps) p.dispose(); chunk.propMeshes = null; chunk._props = null; chunk.gpuBytes = 0;
  }

  /* ---------------- 解放 ---------------- */
  _unloadStep(unlimited) {
    const list = this._unloadList; if (!list.length) return; let n = unlimited ? Infinity : this.options.maxUnloadsPerFrame;
    const U = this.options.unloadRadius + (this.aheadChunks || 0);
    while (list.length && n-- > 0) { const c = list.shift(); if (c.state !== ST.LOADED || this.chunks.get(c.key) !== c) continue; if (this.chunkDistance(c) <= U && this.chunks.size <= this.options.maxLoadedChunks) { this.stats.counters.staleUnloadsSkipped++; continue; } this.unloadChunk(c); } // 計画後に戻ってきたチャンクは解放しない（読み込みと解放の競合対策）
  }
  /** チャンクを今すぐ解放（物理登録解除 → 描画資源解放 → データはキャッシュへ）。エンティティは休眠状態で保持される。 */
  unloadChunk(c) {
    const t0 = now(); if (c.state !== ST.LOADED) return false;
    if (this.physics) { const pt = this.physics.unregister(c); if (pt) this.stats.counters.physicsUnregistered++; }
    this._releaseVisuals(c, false); this.chunks.delete(c.key); c.state = ST.UNLOADED; c.data = null; this.stats.counters.chunksUnloaded++; this.stats.push('unloadMs', now() - t0); this.emit('chunkUnloaded', { chunk: c }); return true;
  }

  /* ---------------- LOD ---------------- */
  _distToChunk(c, cp) { const S = this.chunkSize, x0 = c.cx * S, z0 = c.cz * S, dx = Math.max(x0 - cp[0], 0, cp[0] - (x0 + S)), dz = Math.max(z0 - cp[2], 0, cp[2] - (z0 + S)); return Math.hypot(dx, dz); }
  /** LOD 距離の実効スケール（品質 lodBias × 移動速度）。速く動いているほど遠方の細部は目立たないので、LOD を早めに粗くする（なめらかに変化）。 */
  get lodScale() { return this._lodScale || 1; }
  _desiredLod(c, current) { const cp = this._camPos(); return selectLod(this._distToChunk(c, cp) * this.lodScale, this.lodDistances, current, this.options.lodHysteresis); }
  /** メモリ逼迫（段階 2 以上）では、遠方の LOD を粗く固定する。 */
  _memMinLod(c) { return this.memory.stage >= 2 && this.chunkDistance(c) > 2.5 ? Math.min(2, this.lodSteps.length - 1) : 0; }
  _lodStep(unlimited) {
    const c0 = this.options, cp = this._camPos(), S = this.chunkSize;
    // 速度（m/s）→ LOD スケール（なめらかに追従させ、境界のちらつきを防ぐ）
    const sp = Math.hypot(this.velocity.x, this.velocity.z), goal = c0.lodBias * (1 + c0.lodSpeedFactor * Math.min(1, sp / c0.lodSpeedRef)); this._lodScale = (this._lodScale || c0.lodBias) + (goal - (this._lodScale || c0.lodBias)) * 0.05;
    const scaleChanged = Math.abs(this._lodScale - (this._lodScalePrev || 0)) > 0.004; if (scaleChanged) this._lodScalePrev = this._lodScale;
    const loaded = []; for (const c of this.chunks.values()) { if (c.state !== ST.LOADED) continue; c.lastDist = this._distToChunk(c, cp); loaded.push(c); }
    for (const c of loaded) {
      let want = Math.max(this._desiredLod(c, c.lod), this._memMinLod(c));
      if (want !== c.lod && this.frame - c.lodFrame < c0.lodMinDwellFrames) want = c.lod; // 最短保持時間
      c._want = want;
    }
    // 隣接チャンクの LOD 差を 1 以内に: 粗い側を引き上げる（より細かい側の目標は変えない）。継ぎ目は ジオモーフィング（差 1）＋スカート（保険）で隠す。
    let limited = 0;
    if (c0.neighborLodLimit) for (let pass = 0; pass < 4; pass++) {
      let changed = false;
      for (const c of loaded) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) { if (!dx && !dz) continue; const n = this.chunks.get(chunkKey(c.cx + dx, c.cz + dz)); if (n && n.state === ST.LOADED && c._want > n._want + 1) { c._want = n._want + 1; changed = true; limited++; } }
      if (!changed) break;
    }
    const cands = []; for (const c of loaded) if (c._want !== c.lod) cands.push(c);
    if (cands.length) {
      // 細かくする方を先に（隣が先に粗くなって差が広がるのを避ける）、近い順
      cands.sort((a, b) => ((a._want < a.lod ? 0 : 1) - (b._want < b.lod ? 0 : 1)) || a.lastDist - b.lastDist); let n = unlimited ? Infinity : c0.maxLodRebuildsPerFrame + (sp > c0.lodSpeedRef * 0.5 ? 2 : 0);
      for (const c of cands) { if (n-- <= 0) break; this._rebuildLod(c, c._want); }
    }
    if (limited) this.stats.counters.lodNeighborClamps += limited;
    if (scaleChanged && c0.geomorph) for (const c of loaded) if (c.mesh) c.mesh.morphRange = this._morphRange(c.lod); // 速度でスケールが変わっても、モーフが LOD 切り替え位置と一致し続ける
  }
  /** 新しいメッシュを先に作ってから 1 回で差し替える（空白・ちらつきなし）。古いジオメトリは差し替え後に解放。 */
  _rebuildLod(c, want) {
    const t0 = now(), geo = this._lodGeometry(c, want), old = c.mesh.geometry; if (this.options.gpuPreupload) this._preupload(geo); c.mesh.geometry = geo; c.mesh.morphRange = this._morphRange(want); old.dispose();
    const hadProps = !!c.propMeshes, needProps = this.options.props && want <= c0Prop(this) && !(this.memory.stage >= 2 && this.chunkDistance(c) > 2.5);
    if (hadProps && !needProps) { for (const p of c.propMeshes) p.dispose(); c.propMeshes = null; } else if (!hadProps && needProps) { const ps = this._buildProps(c, want); if (ps) { c.propMeshes = ps; for (const p of ps) c.root.add(p); } }
    const prev = c.lod; c.lod = want; c.lodFrame = this.frame; this._updateBytes(c); this.stats.counters.lodSwitches++; this.stats.push('lodRebuildMs', now() - t0); this.emit('lodChanged', { chunk: c, from: prev, to: want });
  }

  /* ---------------- 物理 ---------------- */
  _physicsStep(unlimited) {
    const R = this.options.physicsRadius, add = [], rem = [];
    for (const c of this.chunks.values()) { if (c.state !== ST.LOADED) continue; const d = this.chunkDistance(c); if (!c.physicsActive && d <= R + 0.5) add.push([d, c]); else if (c.physicsActive && d > R + 1.5) rem.push(c); }
    for (const c of rem) { this.physics.unregister(c); this.stats.counters.physicsUnregistered++; }
    if (!add.length) return; add.sort((a, b) => a[0] - b[0]); let n = unlimited ? Infinity : this.options.maxPhysicsPerFrame;
    for (const [, c] of add) { if (n-- <= 0) break; const ms = this.physics.register(c, this.originX, this.originZ); this.stats.push('physicsRegMs', ms); this.stats.counters.physicsRegistered++; this.emit('chunkPhysics', { chunk: c }); }
  }

  /* ---------------- メモリ ---------------- */
  _usedBytes() {
    let b = 0; for (const c of this.chunks.values()) b += c.cpuBytes + c.gpuBytes;
    for (const [k, e] of this.cache.map) if (!this.chunks.has(k) || !this.chunks.get(k).data) b += e.bytes; return b;
  }
  _memoryStep() {
    const used = this._usedBytes(), r = this.budget.evaluate(used); this.memory.stage = r.stage; this.memory.ratio = r.ratio; this.memory.usedBytes = used;
    if (r.changed) { this.stats.counters.memoryPressureEvents++; this.emit('memoryPressure', { stage: r.stage, ratio: r.ratio }); }
    const resident = k => this.chunks.has(k);
    if (r.stage >= 1) this.cache.trimTo(Math.floor(this.cache.size / 2), resident);
    if (r.stage >= 3) {
      if (this.effLoadRadius > this.options.minLoadRadius) { this.effLoadRadius = Math.max(this.options.minLoadRadius, this.effLoadRadius - 1); this._planDirty = true; }
      // いちばん遠い読み込み済みチャンクから、使用量が 0.95 を下回るまで（1 フレーム最大 8 枚）解放
      const far = this.loadedChunks.filter(c => this.chunkDistance(c) > this.options.minLoadRadius + 0.5).sort((a, b) => this.chunkDistance(b) - this.chunkDistance(a)); let u = used, n = 8;
      for (const c of far) { if (n-- <= 0 || u < this.budget.limitBytes * 0.95) break; u -= c.cpuBytes + c.gpuBytes; this.unloadChunk(c); }
    } else if (r.stage === 0 && this.effLoadRadius < this.options.loadRadius && ++this._recover >= 60) { this.effLoadRadius++; this._recover = 0; this._planDirty = true; }
    if (r.stage >= 1) { this.cache.trimTo(0, resident); }
  }

  /* ---------------- カリング ---------------- */
  /** カメラの視錐台でチャンクの表示/非表示を更新する（Game に接続していれば描画の直前に自動で呼ばれる。手動描画ループでは自分で呼ぶ）。 */
  updateVisibility() { return this._cull(); }
  _cull() {
    const cam = this.camera; if (!cam || !this.options.culling) return; cam.updateCamera();
    return this.culler.update(cam, this.chunks.values(), this.chunkSize, this.occlusion, this.originX, this.originZ);
  }
  /** 地形オクルージョン（実験的）の切り替え。 */
  setOcclusion(on) { this.occlusion.enabled = !!on; return this; }

  /* ---------------- 統計 ---------------- */
  getStats() {
    let loaded = 0, loading = 0, queued = 0, phys = 0, vis = 0; const byLod = this.lodSteps.map(() => 0); let trees = 0, rocks = 0, gpuEst = 0, cpuEst = 0, tris = 0;
    for (const c of this.chunks.values()) {
      if (c.state === ST.LOADED) { loaded++; if (c.physicsActive) phys++; if (c.visible) vis++; if (c.lod >= 0) byLod[c.lod]++; gpuEst += c.gpuBytes; cpuEst += c.cpuBytes; if (c.mesh) tris += c.mesh.geometry.triangleCount; if (c.data) { trees += c.data.treeCount; rocks += c.data.rockCount; } }
      else if (c.state === ST.LOADING) loading++; else queued++;
    }
    const r = this.game && this.game.engine ? this.game.engine.renderer.stats : null, ls = this.game ? this.game.loop.stats : null, fm = this.stats.win.frameMs;
    return {
      chunks: { loaded, loading, queued, active: loaded, physics: phys, visible: vis, culled: loaded - vis, occluded: this.culler.stats.occluded, cached: this.cache.size, effLoadRadius: this.effLoadRadius },
      lod: { counts: byLod, steps: this.lodSteps.slice(), distances: this.lodDistances.slice(), switches: this.stats.counters.lodSwitches, objectGroups: this.lod.stats },
      render: r ? { drawCalls: r.drawCalls, triangles: r.triangles, instances: r.instances, visibleObjects: r.visibleObjects, culledObjects: r.culledObjects, visibleInstanceChunks: r.visibleChunks, culledInstanceChunks: r.culledChunks, gpuBytes: r.gpuBytes, geometries: r.geometries, textures: r.textures } : null,
      terrainTriangles: tris, treesInLoaded: trees, rocksInLoaded: rocks,
      timings: this.stats.all(), fps: this.stats.fps(), frameP95Ms: fm.n ? fm.percentile(0.95) : null, cpuFrameMs: ls ? ls.cpuMs : null,
      counters: Object.assign({}, this.stats.counters, { cacheEvictions: this.cache.evictions }), scheduler: Object.assign({}, this.scheduler.stats, { queued: this.scheduler.queued, loading: this.scheduler.loading }),
      workers: this.getWorkerStats(), origin: this.origin ? { x: this.origin.x, y: this.origin.y, z: this.origin.z, shifts: this.origin.shifts } : null, memory: this.getMemoryStats(), entities: Object.assign({}, this.entities.stats), gpuEstimateBytes: gpuEst, cpuEstimateBytes: cpuEst, occlusion: { enabled: this.occlusion.enabled, tests: this.occlusion.tests, hits: this.occlusion.hits }
    };
  }
  getWorkerStats() {
    const p = this.pool; if (!p) return { mode: this.workerMode, size: 0 };
    return Object.assign({ mode: this.workerMode, size: p.size, busy: p.busy, queued: p.queued, available: p.available, disabled: p.disabled, reason: p.disabledReason }, p.stats);
  }
  /** 原点（Floating Origin）が動いたとき: チャンクの描画位置を「絶対座標 - 新しい原点」に置き直す。物理ボディは RigidBodyWorld.shiftOrigin 側で移動済み。 */
  _onOriginShift() {
    const S = this.chunkSize, ox = this.originX, oz = this.originZ;
    for (const c of this.chunks.values()) if (c.root) c.root.setPosition(c.cx * S - ox, 0, c.cz * S - oz);
    this.stats.counters.originShifts++; this.emit('originShift', { origin: this.origin });
  }
  /** 取得できる範囲のメモリ統計。JS ヒープは Chromium / Node のみ（無ければ null）。GPU 使用量は Engine の描画器の集計（Game に Engine があるときだけ）。 */
  getMemoryStats() {
    const used = this._usedBytes(), eng = this.game && this.game.engine;
    return { stage: this.memory.stage, ratio: this.budget.ratio, peakRatio: this.budget.peakRatio, limitBytes: this.budget.limitBytes, usedBytes: used, cacheBytes: this.cache.bytes, cacheEntries: this.cache.size, jsHeapMB: jsHeapMB(), gpuBytes: eng ? eng.renderer.stats.gpuBytes : null, note: 'usedBytes はストリーミングが管理する資源の見積り（CPU データ + 見積り GPU バイト）。ブラウザ全体のメモリではない。' };
  }

  /* ---------------- 破棄 ---------------- */
  dispose() {
    if (this.disposed) return; this.disposed = true;
    for (const c of Array.from(this.chunks.values())) { if (c.state === ST.LOADED) { if (this.physics) this.physics.unregister(c); this._releaseVisuals(c, false); } else this.scheduler.cancel(c); c.state = ST.UNLOADED; }
    if (this.pool) { this.pool.dispose(); this.pool = null; } if (this._unOrigin) { this._unOrigin(); this._unOrigin = null; }
    this.chunks.clear(); this.cache.clear(); this.lod.clear(); for (const t of this._unhooks) t(); this._unhooks = []; this.root.removeFromParent();
    for (const id of Array.from(this.entities.recs.keys())) this.entities.untrack(id);
    if (this._props) this._props.dispose(); if (this._detail) this._detail.dispose(); this._props = this._detail = this._material = null; this.emit('dispose', {}); this.clearListeners();
  }
}
const c0Prop = sw => sw.options.propMaxLod;
void MassiveEngineError;
