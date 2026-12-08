/*
 * 配置物（木・岩）の共有ジオメトリ・マテリアル。ワールド全体で 1 組だけ作り、全チャンクの InstancedMesh が共有する
 * （チャンクを解放しても共有の資源は解放しない = GPU 資源のチャンク単位管理は「チャンクが所有するもの」だけが対象）。
 * 木は 3 段階の LOD（詳細 → 簡易 → 十字の板）を InstancedMesh の lods に渡す。
 */
import { Geometry } from '../geometry.js';
import { Material } from '../material.js';

/** 部品（Geometry）を平行移動・一様スケールして頂点色を付け、1 つにまとめる。 */
function bake(parts, name) {
  let vc = 0, ic = 0; for (const p of parts) { vc += p.g.vertexCount; ic += p.g.indexCount; }
  const P = new Float32Array(vc * 3), N = new Float32Array(vc * 3), C = new Float32Array(vc * 3), I = new Uint16Array(ic); let vo = 0, io = 0;
  for (const p of parts) {
    const g = p.g, n = g.vertexCount, s = p.s === undefined ? 1 : p.s, sy = p.sy === undefined ? s : p.sy;
    for (let i = 0; i < n; i++) {
      const o = (vo + i) * 3; P[o] = g.positions[i * 3] * s + (p.x || 0); P[o + 1] = g.positions[i * 3 + 1] * sy + (p.y || 0); P[o + 2] = g.positions[i * 3 + 2] * s + (p.z || 0);
      N[o] = g.normals[i * 3]; N[o + 1] = g.normals[i * 3 + 1]; N[o + 2] = g.normals[i * 3 + 2];
      const sh = 1 + ((i * 7919) % 13 - 6) * 0.012; C[o] = p.c[0] * sh; C[o + 1] = p.c[1] * sh; C[o + 2] = p.c[2] * sh;
    }
    for (let k = 0; k < g.indexCount; k++) I[io + k] = g.indices[k] + vo; vo += n; io += g.indexCount;
  }
  return new Geometry({ name, positions: P, normals: N, colors: C, indices: I });
}
const BARK = [0.36, 0.25, 0.15], LEAF = [0.18, 0.40, 0.14], LEAF2 = [0.22, 0.46, 0.17], ROCKC = [0.5, 0.48, 0.45];

/** 木（高さ約 7m）。detail 0: 幹 + 3 段の円錐 / 1: 幹 + 1 つの円錐 / 2: 十字の板（遠景用・最小）。 */
export function makeTreeGeometry(detail = 0) {
  if (detail === 0) return bake([
    { g: Geometry.cylinder(0.22, 0.34, 2.2, 7), y: 1.1, c: BARK },
    { g: Geometry.cylinder(0, 2.0, 2.6, 9, true), y: 2.9, c: LEAF }, { g: Geometry.cylinder(0, 1.6, 2.4, 9, true), y: 4.4, c: LEAF2 }, { g: Geometry.cylinder(0, 1.1, 2.0, 9, true), y: 5.9, c: LEAF }
  ], 'tree-lod0');
  if (detail === 1) return bake([{ g: Geometry.cylinder(0.25, 0.35, 2.0, 5), y: 1.0, c: BARK }, { g: Geometry.cylinder(0, 1.8, 6.0, 6, false), y: 4.4, c: LEAF }], 'tree-lod1');
  const quad = (rot) => { // 縦の板 1 枚（両面）
    const c = Math.cos(rot), s = Math.sin(rot), w = 1.6, h = 7;
    const pos = [-w * c, 0, -w * s, w * c, 0, w * s, w * c, h, w * s, -w * c, h, -w * s], nor = [s, 0, -c, s, 0, -c, s, 0, -c, s, 0, -c];
    return new Geometry({ positions: pos.concat(pos), normals: nor.concat(nor.map((v, i) => i % 3 === 1 ? 0 : -v)), indices: [0, 1, 2, 0, 2, 3, 4 + 2, 4 + 1, 4 + 0, 4 + 3, 4 + 2, 4 + 0] });
  };
  return bake([{ g: quad(0), c: LEAF }, { g: quad(Math.PI / 2), c: LEAF }], 'tree-lod2');
}
/** 岩（半径 約 1m、つぶれた球）。detail 0: 細かい / 1: 粗い。 */
export function makeRockGeometry(detail = 0) {
  const seg = detail === 0 ? [10, 7] : [6, 4];
  return bake([{ g: Geometry.sphere(1, seg[0], seg[1]), s: 1, sy: 0.65, y: 0.3, c: ROCKC }], 'rock-lod' + detail);
}

/** 世界で 1 組の共有資源。 */
export class PropLibrary {
  constructor() {
    this.tree = [makeTreeGeometry(0), makeTreeGeometry(1), makeTreeGeometry(2)]; this.rock = [makeRockGeometry(0), makeRockGeometry(1)];
    this.treeMaterial = new Material({ color: 0xffffff, vertexColors: true, specular: 0.04, doubleSided: false, name: 'tree' }); this.rockMaterial = new Material({ color: 0xffffff, vertexColors: true, specular: 0.1, name: 'rock' });
    this.treeMaterialFar = new Material({ color: 0xffffff, vertexColors: true, specular: 0, doubleSided: true, name: 'tree-far' });
  }
  /** 共有ジオメトリの GPU バッファを解放（ワールド破棄時のみ）。 */
  dispose() { for (const g of this.tree.concat(this.rock)) g.dispose(); }
}
