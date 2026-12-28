/*
 * チャンク単位の物理登録。チャンクが「物理半径」に入ったとき地形の高さ場タイル（+ 木の幹・岩）を剛体ワールドへ登録し、
 * 出たとき（または解放されるとき）に登録解除する。地形生成（terrain.js）・読み込み（streaming-world.js）とは独立。
 */
import { buildCollisionTiles } from './terrain.js';
import { now } from '../util.js';
import { ArrayPool } from './pool.js';

export class ChunkPhysics {
  /** @param {import('../rigid/world.js').RigidBodyWorld} rigid @param {{tileCells:(number|undefined), props:(boolean|undefined), group:(number|undefined)}} o */
  constructor(rigid, o = {}) { this.rigid = rigid; this.tileCells = o.tileCells || 8; this.props = o.props !== false; this.group = o.group; this.registered = 0; this.pool = o.pool === undefined ? new ArrayPool({ maxBytes: 2 * 1048576 }) : o.pool; }
  /** チャンクの物理ボディを作る。chunk.physicsHandles に保存。戻り値: 作った数。 */
  register(chunk, offX = 0, offZ = 0) {
    if (!this.rigid || chunk.physicsActive || !chunk.data) return 0;
    const t0 = now(), d = chunk.data, S = d.chunkSize, ox = chunk.cx * S - offX, oz = chunk.cz * S - offZ, rb = this.rigid, hs = chunk.physicsHandles = [];
    const g = this.group === undefined ? {} : { group: this.group };
    const tiles = buildCollisionTiles(d, Math.min(this.tileCells, d.cells), this.pool); chunk.physicsArrays = tiles.map(t => t.hf.heights);
    for (const t of tiles) hs.push(rb.addBody(Object.assign({ type: 'static', shape: 'heightfield', heightfield: t.hf, position: [ox + t.ox, 0, oz + t.oz], friction: t.friction, userData: { chunk: chunk.key, terrain: true } }, g)));
    if (this.props) {
      for (let k = 0; k < d.trees.length; k += 5) hs.push(rb.addBody(Object.assign({ type: 'static', shape: 'capsule', radius: 0.35 * d.trees[k + 3], halfLength: 1.5 * d.trees[k + 3], position: [ox + d.trees[k], d.trees[k + 1] + 1.85 * d.trees[k + 3], oz + d.trees[k + 2]], friction: 0.6 }, g)));
      for (let k = 0; k < d.rocks.length; k += 5) { const s = d.rocks[k + 3]; hs.push(rb.addBody(Object.assign({ type: 'static', shape: 'sphere', radius: 0.8 * s, position: [ox + d.rocks[k], d.rocks[k + 1] + 0.2 * s, oz + d.rocks[k + 2]], friction: 0.8 }, g))); }
    }
    chunk.physicsActive = true; this.registered += hs.length; return now() - t0;
  }
  unregister(chunk) {
    if (!chunk.physicsActive) return 0; const t0 = now(), rb = this.rigid;
    if (rb && chunk.physicsHandles) rb.removeBodies(chunk.physicsHandles);
    chunk.physicsHandles = null; chunk.physicsActive = false;
    if (this.pool && chunk.physicsArrays) for (const a of chunk.physicsArrays) this.pool.release(a); chunk.physicsArrays = null; // ボディを外した後なので安全に再利用へ回せる
    return now() - t0;
  }
}
