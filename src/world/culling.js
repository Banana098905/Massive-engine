/*
 * 可視判定（Visibility & Culling）。
 *
 *  - ChunkCuller: チャンクの AABB をカメラの視錐台でテストし、見えないチャンクの root.visible を false にする。
 *    見えないチャンクは描画リストに入らないので、メッシュごとの判定すら行われない（空間分割 = チャンク格子との統合）。
 *    エンジン側のメッシュ単位のフラスタムカリングは従来どおり動く（二段構え）。
 *  - 描画しないだけでシミュレーションは止めない: ここは root.visible（描画）しか触らない。物理・ゲームロジックは entities.js が別に管理する。
 *  - TerrainOcclusion（実験的・既定 OFF）: 地形の高さを使った「地平線オクルージョン」。手前の丘に隠れた遠方チャンクを描画から外す。
 *    保守的（隠れていると確信できるときだけ除外）。建物など任意のオクルーダは未対応。docs/STREAMING_API.md の「オクルージョンカリングの検討」参照。
 */
import { Frustum } from '../math.js';

const _min = new Float64Array(3), _max = new Float64Array(3);

export class ChunkCuller {
  constructor() { this.frustum = new Frustum(); this.stats = { visible: 0, culled: 0, occluded: 0 }; }
  /** camera: Camera（updateCamera 済み）。chunks: Iterable<Chunk>。 */
  update(camera, chunks, chunkSize, occlusion = null, offX = 0, offZ = 0) {
    this.frustum.setFromMatrix(camera.viewProjection); const st = this.stats; st.visible = 0; st.culled = 0; st.occluded = 0;
    const cp = camera._world ? [camera._world[12] + offX, camera._world[13], camera._world[14] + offZ] : [0, 0, 0]; // 遮蔽判定は絶対座標で行う
    for (const c of chunks) {
      if (!c.root) continue; const d = c.data; const x0 = c.cx * chunkSize - offX, z0 = c.cz * chunkSize - offZ;
      _min[0] = x0; _min[1] = d ? d.minY - 2 : -1e4; _min[2] = z0; _max[0] = x0 + chunkSize; _max[1] = d ? d.maxY + 30 : 1e4; _max[2] = z0 + chunkSize; // 木の高さぶん上へ余裕
      let vis = this.frustum.intersectsAABB(_min, _max);
      if (vis && occlusion && occlusion.enabled && d) { if (occlusion.isOccluded(cp, c, chunkSize)) { vis = false; st.occluded++; } }
      if (c.visible !== vis) { c.visible = vis; c.root.visible = vis; }
      if (vis) st.visible++; else st.culled++;
    }
    return st;
  }
}

/** 地平線オクルージョン（地形による遮蔽）。 */
export class TerrainOcclusion {
  /** @param {(x:number,z:number)=>number} heightFn ワールド座標の高さ（読み込み済みチャンクから引く）。未読み込みなら NaN を返す。 */
  constructor(heightFn, { enabled = false, samples = 12, minDistance = 100 } = {}) { this.heightFn = heightFn; this.enabled = enabled; this.samples = samples; this.minDistance = minDistance; this.tests = 0; this.hits = 0; }
  /** チャンクの最高点 5 点（中心+四隅の上端）のどれかがカメラから見えれば「遮蔽されていない」。 */
  isOccluded(cam, chunk, size) {
    const d = chunk.data, x0 = chunk.cx * size, z0 = chunk.cz * size, top = d.maxY + 3, cx = x0 + size / 2, cz = z0 + size / 2;
    if (Math.hypot(cx - cam[0], cz - cam[2]) < this.minDistance) return false; // 近距離は判定しない（誤除外を避ける）
    this.tests++;
    const pts = [[cx, cz], [x0, z0], [x0 + size, z0], [x0, z0 + size], [x0 + size, z0 + size]];
    for (const [px, pz] of pts) if (this._visible(cam, px, top, pz)) return false;
    this.hits++; return true;
  }
  _visible(cam, px, py, pz) {
    const n = this.samples;
    for (let k = 1; k < n; k++) {
      const t = k / n, x = cam[0] + (px - cam[0]) * t, z = cam[2] + (pz - cam[2]) * t, y = cam[1] + (py - cam[1]) * t, h = this.heightFn(x, z);
      if (h !== h) continue;       // 未読み込み: 遮蔽物とは見なさない（保守的）
      if (h > y + 0.5) return false;
    }
    return true;
  }
}
