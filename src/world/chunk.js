/* チャンク 1 枚ぶんの状態。StreamingWorld が所有する（外からは読み取り専用として扱う）。 */
export const CHUNK_STATE = Object.freeze({ UNLOADED: 0, QUEUED: 1, LOADING: 2, LOADED: 3 });
export const CHUNK_STATE_NAMES = ['unloaded', 'queued', 'loading', 'loaded'];
/** チャンク座標 → 整数キー（|cx|, |cz| < 32768。チャンク 64m なら ±2,097km）。 */
export const chunkKey = (cx, cz) => (cx + 32768) * 65536 + (cz + 32768);

export class Chunk {
  constructor(cx, cz) {
    this.cx = cx; this.cz = cz; this.key = chunkKey(cx, cz); this.state = CHUNK_STATE.QUEUED;
    this.data = null;                 // TerrainChunkData（高さ・法線・色・配置物）
    this.root = null; this.mesh = null; this.propMeshes = null;   // 描画（root = chunk 原点に置く Group）
    this.lod = -1; this.lodFrame = 0; this.visible = true; this.physicsActive = false; this.physicsHandles = null;
    this.gpuBytes = 0; this.cpuBytes = 0; this.queuedAt = 0; this.loadMs = 0; this.genMs = 0; this.cacheHit = false; this.lastDist = 0; this._job = null;
  }
  get loaded() { return this.state === CHUNK_STATE.LOADED; }
  get stateName() { return CHUNK_STATE_NAMES[this.state]; }
}
