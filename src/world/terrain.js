/*
 * 地形生成（World Generation）。チャンクの読み込み・解放（streaming-world.js）とは完全に別のモジュール。
 *
 *   const gen = new TerrainGenerator({ seed: 'hello', heightScale: 70 });
 *   gen.heightAt(x, z)                         // ワールド座標の高さ（純関数: 同じ seed なら必ず同じ値）
 *   const data = gen.generateChunk(cx, cz, { chunkSize: 64, cells: 32 });   // 高さマップ + 法線 + マテリアル + 配置物
 *   const geo  = buildTerrainGeometry(data, 2);                             // LOD ステップ 2 のメッシュ
 *   const tiles = buildCollisionTiles(data, 8);                             // 物理用の高さ場タイル
 *
 * 継ぎ目の対策（原理）
 *  1. 高さ・法線・色はすべて「ワールド座標の関数」から作る。チャンク境界の頂点は両側のチャンクで同じ座標・同じ関数値。
 *  2. 法線は中心差分。境界の頂点では隣のチャンクの外側の高さを関数から直接評価する（隣の内部頂点と同じ式・同じ標本点）。
 *  3. LOD が違う隣どうしは頂点数が違い T 字の隙間ができる → 各メッシュの外周に「スカート」（下向きの帯）を付けて隠す。
 *  4. LOD を下げても、法線・色は LOD0 の値を間引いて使うので、切り替えで陰影が変わらない。
 */
import { Noise2D, mulberry32, hashInts, seedToInt } from './noise.js';
import { HeightfieldData, sampleHeightfield, _S } from '../collision/heightfield.js';
import { Geometry } from '../geometry.js';
import { erodeHeightfield, paintHeightfield, normalizeErosionSettings } from '../terrain-erosion.js';

/** マテリアル ID。 */
export const MATERIALS = Object.freeze({ grass: 0, rock: 1, sand: 2, snow: 3, dirt: 4 });
/** マテリアルごとの基準色（頂点色）・摩擦。 */
export const MATERIAL_INFO = Object.freeze([
  { name: 'grass', color: [0.27, 0.46, 0.16], friction: 0.8 },
  { name: 'rock', color: [0.43, 0.41, 0.38], friction: 0.9 },
  { name: 'sand', color: [0.76, 0.69, 0.46], friction: 0.6 },
  { name: 'snow', color: [0.92, 0.94, 0.97], friction: 0.3 },
  { name: 'dirt', color: [0.40, 0.30, 0.19], friction: 0.75 }
]);
const smooth = (a, b, x) => { const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a); return t * t * (3 - 2 * t); };

/** 1 チャンク分の地形データ（CPU 側）。 */
export class TerrainChunkData {
  constructor(cx, cz, chunkSize, cells) {
    this.cx = cx; this.cz = cz; this.chunkSize = chunkSize; this.cells = cells; this.cell = chunkSize / cells;
    const n = (cells + 1) * (cells + 1);
    this.heights = new Float32Array(n); this.normals = new Float32Array(n * 3); this.colors = new Float32Array(n * 3); this.materials = new Uint8Array(n);
    this.minY = 0; this.maxY = 0; this.trees = new Float32Array(0); this.rocks = new Float32Array(0); this.hf = null;
  }
  /** 1.5: Worker などで作った配列から組み立てる（配列は所有権ごと受け取る。コピーなし）。 */
  static fromArrays(cx, cz, chunkSize, cells, a) {
    const d = Object.create(TerrainChunkData.prototype); d.cx = cx; d.cz = cz; d.chunkSize = chunkSize; d.cells = cells; d.cell = chunkSize / cells;
    const n = (cells + 1) * (cells + 1);
    if (!a || a.heights.length !== n || a.normals.length !== n * 3 || a.colors.length !== n * 3 || a.materials.length !== n) throw new RangeError('TerrainChunkData.fromArrays: 配列の長さが cells と一致しません。');
    d.heights = a.heights; d.normals = a.normals; d.colors = a.colors; d.materials = a.materials; d.trees = a.trees; d.rocks = a.rocks; d.minY = a.minY; d.maxY = a.maxY;
    d.hf = new HeightfieldData({ heights: d.heights, nx: cells, nz: cells, cell: d.cell }); return d;
  }
  /** 頂点インデックス（i = x 方向, j = z 方向）。 */
  index(i, j) { return j * (this.cells + 1) + i; }
  get treeCount() { return this.trees.length / 5; }
  get rockCount() { return this.rocks.length / 5; }
  /** チャンク内ローカル座標 (lx, lz) の高さ（描画メッシュ LOD0・物理と同じ三角形補間）。範囲外は NaN。 */
  heightAtLocal(lx, lz) { return sampleHeightfield(this.hf, lx, lz) ? _S.h : NaN; }
  /** Apply a radial height edit to CPU terrain data. Rebuilds heightfield/minmax for rendering and collision consumers. */
  applyHeightBrush(x, z, radius, mode, strength = 1, targetHeight = 0) {
    if (!(radius > 0) || !['raise', 'lower', 'flatten'].includes(mode) || !Number.isFinite(x + z + strength + targetHeight)) throw new RangeError('applyHeightBrush: invalid brush parameters');
    const ox = this.cx * this.chunkSize, oz = this.cz * this.chunkSize, cell = this.cell, n = this.cells + 1; let changed = 0;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const dx = ox + i * cell - x, dz = oz + j * cell - z, d = Math.hypot(dx, dz); if (d > radius) continue;
      const t = Math.max(0, 1 - d / radius), falloff = t * t * (3 - 2 * t), k = this.index(i, j), h = this.heights[k];
      this.heights[k] = mode === 'flatten' ? h + (targetHeight - h) * Math.min(1, Math.abs(strength) * falloff) : h + (mode === 'raise' ? 1 : -1) * Math.abs(strength) * falloff;
      if (this.heights[k] !== h) changed++;
    }
    if (!changed) return 0;
    let minY = Infinity, maxY = -Infinity;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const k = this.index(i, j), l = this.index(Math.max(0, i - 1), j), r = this.index(Math.min(this.cells, i + 1), j), d = this.index(i, Math.max(0, j - 1)), u = this.index(i, Math.min(this.cells, j + 1));
      const dx = (this.heights[r] - this.heights[l]) / (Math.max(1, Math.min(this.cells, i + 1) - Math.max(0, i - 1)) * cell), dz = (this.heights[u] - this.heights[d]) / (Math.max(1, Math.min(this.cells, j + 1) - Math.max(0, j - 1)) * cell), inv = 1 / Math.hypot(dx, 1, dz);
      this.normals[k * 3] = -dx * inv; this.normals[k * 3 + 1] = inv; this.normals[k * 3 + 2] = -dz * inv;
      if (this.heights[k] < minY) minY = this.heights[k]; if (this.heights[k] > maxY) maxY = this.heights[k];
    }
    this.minY = minY; this.maxY = maxY; this.hf = new HeightfieldData({ heights: this.heights, nx: this.cells, nz: this.cells, cell: this.cell });
    return changed;
  }
  /** 同じく法線（out に書く）。範囲外は null。 */
  normalAtLocal(lx, lz, out = [0, 1, 0]) { if (!sampleHeightfield(this.hf, lx, lz)) return null; out[0] = _S.nx; out[1] = _S.ny; out[2] = _S.nz; return out; }
  /** CPU メモリの目安（バイト）。 */
  get byteSize() { return this.heights.byteLength + this.normals.byteLength + this.colors.byteLength + this.materials.byteLength + this.trees.byteLength + this.rocks.byteLength; }
  /** 最も多いマテリアル（範囲は頂点インデックス区間）。物理の摩擦を決めるのに使う。 */
  dominantMaterial(i0 = 0, j0 = 0, i1 = this.cells, j1 = this.cells) {
    const cnt = [0, 0, 0, 0, 0]; for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) cnt[this.materials[this.index(i, j)]]++;
    let b = 0; for (let k = 1; k < cnt.length; k++) if (cnt[k] > cnt[b]) b = k; return b;
  }
}

export class TerrainGenerator {
  /**
   * @param {object} [o]
   *  seed(文字列|数値)  heightScale(70: 最大の起伏 m)  frequency(1/700: 最も大きな地形の周波数)  seaLevel(0)  octaves(5)
   *  treeDensity(1: 1 = 1 チャンクあたり最大 ~40 本)  rockDensity(1)  warp(true: 領域ワープ)
   *  erosion(null: 既定OFF。{iterations, thermalIterations, strength, seed...} で
   *   水力+熱浸食をチャンク高さ場へ適用。src/terrain-erosion.js 参照。
   *   チャンク境界の継ぎ目対策は無いので単一チャンク/島向け。PARTIAL)
   *  terrainPaint(null: 既定は従来の _shade。'auto' か設定オブジェクトで
   *   高さ・斜度・湿り・向きのレイヤーブレンド自動塗り分け。erosion 指定時は
   *   浸食後の湿りで自動塗り分けが既定になる)
   */
  constructor(o = {}) {
    this.options = Object.assign({ seed: 'massive-engine', heightScale: 70, frequency: 1 / 700, seaLevel: 0, octaves: 5, treeDensity: 1, rockDensity: 1, warp: true }, o);
    this.seed = this.options.seed; this.seedInt = seedToInt(this.seed); this.noise = new Noise2D(this.seed); this.heightScale = this.options.heightScale; this.seaLevel = this.options.seaLevel;
    this.detail = new Noise2D(this.seedInt ^ 0x5bd1e995);
  }
  /** ワールド座標 (x, z) の高さ。純関数（状態を持たない）。 */
  heightAt(x, z) {
    const o = this.options, f = o.frequency, N = this.noise;
    let wx = x, wz = z;
    if (o.warp) { wx += N.noise(x * f * 2, z * f * 2, 40) * 60; wz += N.noise(x * f * 2 + 17.3, z * f * 2 - 9.1, 41) * 60; }
    const cont = N.fbm(wx * f, wz * f, { octaves: 3, seedOffset: 0 });                 // 大陸（ゆるやか）
    const hills = N.fbm(wx * f * 4, wz * f * 4, { octaves: o.octaves - 1, seedOffset: 10 }); // 丘
    const mt = N.ridged(wx * f * 1.6, wz * f * 1.6, { octaves: 4, seedOffset: 20 });         // 山脈
    const mask = smooth(0.0, 0.55, cont);                                                    // 内陸ほど山が出る
    const base = cont * 0.45 + hills * 0.22 * (0.5 + 0.5 * mask) + mt * mt * 0.95 * mask;
    return this.seaLevel + (base + 0.12) * this.heightScale;
  }
  /** ワールド座標の法線（中心差分）。 */
  normalAt(x, z, eps = 1, out = [0, 1, 0]) {
    const dx = this.heightAt(x + eps, z) - this.heightAt(x - eps, z), dz = this.heightAt(x, z + eps) - this.heightAt(x, z - eps), l = Math.hypot(dx, 2 * eps, dz);
    out[0] = -dx / l; out[1] = 2 * eps / l; out[2] = -dz / l; return out;
  }
  /** 高さ・傾斜からマテリアルと色。 */
  _shade(x, z, h, ny, out) {
    const o = this.options, slope = 1 - ny, rel = h - this.seaLevel, D = this.detail;
    const jitter = D.noise(x * 0.05, z * 0.05) * 0.5 + D.noise(x * 0.4, z * 0.4, 3) * 0.25;
    const wSand = (1 - smooth(1.5, 5.5, rel + jitter * 3)) * (1 - smooth(0.25, 0.45, slope));
    const wSnow = smooth(this.heightScale * 0.55, this.heightScale * 0.68, rel + jitter * 6) * (1 - smooth(0.3, 0.5, slope));
    const wRock = smooth(0.22 + jitter * 0.05, 0.42 + jitter * 0.05, slope) + smooth(this.heightScale * 0.45, this.heightScale * 0.7, rel) * 0.4;
    const wDirt = smooth(0.15, 0.55, D.fbm(x * 0.012, z * 0.012, { octaves: 2, seedOffset: 9 })) * 0.6 * (1 - wSnow);
    let wGrass = Math.max(0.05, 1 - Math.min(1, wSand + wSnow + wRock + wDirt));
    const ws = [wGrass, Math.min(1, wRock), wSand, wSnow, wDirt]; let sum = 0, best = 0; for (let k = 0; k < 5; k++) { sum += ws[k]; if (ws[k] > ws[best]) best = k; }
    let r = 0, g = 0, b = 0; for (let k = 0; k < 5; k++) { const c = MATERIAL_INFO[k].color, w = ws[k] / sum; r += c[0] * w; g += c[1] * w; b += c[2] * w; }
    const v = 1 + jitter * 0.22; out[0] = Math.min(1, r * v); out[1] = Math.min(1, g * v); out[2] = Math.min(1, b * v); return best;
  }

  /**
   * チャンク 1 枚ぶんのデータを作る（同期・純粋。ストリーミングの仕組みは知らない）。
   * @param {number} cx @param {number} cz チャンク座標（ワールド座標 = cx * chunkSize ...）
   * @param {{chunkSize:number, cells:number}} p  cells = LOD0 の分割数（chunkSize を割り切る値）
   */
  generateChunk(cx, cz, { chunkSize = 64, cells = 32 } = {}) {
    if (!Number.isInteger(cells) || cells < 2) throw new RangeError('generateChunk: cells は 2 以上の整数が必要です。');
    const d = new TerrainChunkData(cx, cz, chunkSize, cells), c = d.cell, ox = cx * chunkSize, oz = cz * chunkSize, W = cells + 1, W2 = cells + 3;
    // 外周 1 マスぶん広く高さを評価（境界頂点の法線を、隣の内部頂点と同じ式で作るため）
    const ext = new Float64Array(W2 * W2);
    for (let j = -1; j <= cells + 1; j++) for (let i = -1; i <= cells + 1; i++) ext[(j + 1) * W2 + (i + 1)] = this.heightAt(ox + i * c, oz + j * c);
    let minY = Infinity, maxY = -Infinity; const col = [0, 0, 0];
    for (let j = 0; j <= cells; j++) for (let i = 0; i <= cells; i++) {
      const e = (j + 1) * W2 + (i + 1), h = ext[e], k = j * W + i;
      const gx = (ext[e + 1] - ext[e - 1]) / (2 * c), gz = (ext[e + W2] - ext[e - W2]) / (2 * c), l = Math.hypot(gx, 1, gz), nx = -gx / l, ny = 1 / l, nz = -gz / l;
      d.heights[k] = h; d.normals[k * 3] = nx; d.normals[k * 3 + 1] = ny; d.normals[k * 3 + 2] = nz;
      d.materials[k] = this._shade(ox + i * c, oz + j * c, h, ny, col); d.colors[k * 3] = col[0]; d.colors[k * 3 + 1] = col[1]; d.colors[k * 3 + 2] = col[2];
      if (h < minY) minY = h; if (h > maxY) maxY = h;
    }
    // 浸食・自動塗り分け（既定OFF。指定時のみ従来経路から分岐する）
    const erosionOpts = this.options.erosion ? normalizeErosionSettings(this.options.erosion) : null;
    const erosionOn = !!(erosionOpts && (erosionOpts.iterations > 0 || erosionOpts.thermalIterations > 0));
    const paintOpts = this.options.terrainPaint === 'auto' ? {} : (this.options.terrainPaint && typeof this.options.terrainPaint === 'object' ? this.options.terrainPaint : null);
    if (erosionOn || paintOpts) {
      const W1 = cells + 1;
      let moisture = null;
      if (erosionOn) {
        const r = erodeHeightfield(d.heights, W1, W1, {
          ...erosionOpts, cellSize: c, seaLevel: this.seaLevel,
          seed: this.options.erosion.seed === undefined ? this.seed : erosionOpts.seed
        });
        d.heights.set(r.heights);
        moisture = r.moisture;
        d.erosionStats = r.stats;
        minY = Infinity; maxY = -Infinity;
        for (let k = 0; k < d.heights.length; k++) {
          if (d.heights[k] < minY) minY = d.heights[k];
          if (d.heights[k] > maxY) maxY = d.heights[k];
        }
      }
      const painted = paintHeightfield(d.heights, W1, W1, {
        cellSize: c, seaLevel: this.seaLevel,
        snowHeight: this.heightScale * 0.55,
        ...(paintOpts || {}),
        moisture: moisture || undefined
      });
      d.colors.set(painted.colors);
      d.materials.set(painted.materials);
      d.normals.set(painted.normals);
      d.moisture = painted.moisture;
    }
    d.minY = minY; d.maxY = maxY; d.hf = new HeightfieldData({ heights: d.heights, nx: cells, nz: cells, cell: c });
    this._scatter(d); return d;
  }

  /** 木・岩の配置（チャンク座標と seed だけで決まる = 再読み込みしても同じ）。座標はチャンクローカル。 */
  _scatter(d) {
    const o = this.options, rnd = mulberry32(hashInts(this.seedInt, d.cx, d.cz)), S = d.chunkSize, trees = [], rocks = [];
    const nT = Math.round(60 * o.treeDensity), nR = Math.round(14 * o.rockDensity), ox = d.cx * S, oz = d.cz * S, nrm = [0, 1, 0];
    for (let k = 0; k < nT; k++) {
      const lx = rnd() * S, lz = rnd() * S, r1 = rnd(), r2 = rnd(), r3 = rnd();
      const forest = this.detail.fbm((ox + lx) * 0.006, (oz + lz) * 0.006, { octaves: 2, seedOffset: 7 }) * 2.5; if (forest < -0.15 + r1 * 0.7) continue;
      if (!d.normalAtLocal(lx, lz, nrm)) continue; const h = d.heightAtLocal(lx, lz), rel = h - this.seaLevel;
      if (nrm[1] < 0.86 || rel < 5 || rel > this.heightScale * 0.5) continue;
      const mi = d.index(Math.min(d.cells, Math.round(lx / d.cell)), Math.min(d.cells, Math.round(lz / d.cell))); if (d.materials[mi] !== MATERIALS.grass && d.materials[mi] !== MATERIALS.dirt) continue;
      trees.push(lx, h, lz, 0.8 + r2 * 0.9, r3 * Math.PI * 2);
    }
    for (let k = 0; k < nR; k++) {
      const lx = rnd() * S, lz = rnd() * S, r2 = rnd(), r3 = rnd(); if (!d.normalAtLocal(lx, lz, nrm)) continue; const h = d.heightAtLocal(lx, lz), rel = h - this.seaLevel;
      if (rel < this.heightScale * 0.03) continue; rocks.push(lx, h, lz, 0.5 + r2 * 1.4, r3 * Math.PI * 2);
    }
    d.trees = Float32Array.from(trees); d.rocks = Float32Array.from(rocks);
  }
}

/**
 * 地形メッシュの頂点配列を作る。
 * @param {TerrainChunkData} data
 * @param {number} step LOD ステップ（1 = 最も細かい, 2, 4, 8…。cells を割り切ること）
 * @param {{skirt:(boolean|undefined), skirtDepth:(number|undefined), uvPerChunk:(number|undefined), morphStep:(number|undefined)}} [o] morphStep: 1 段粗い LOD のステップ（指定すると morph 属性＝ジオモーフィング用の高さ差を作る）
 * @returns {{positions:Float32Array, normals:Float32Array, colors:Float32Array, uvs:Float32Array, indices:(Uint16Array|Uint32Array)}}
 */
export function buildTerrainArrays(data, step = 1, o = {}) {
  const cells = data.cells; if (!Number.isInteger(step) || step < 1 || cells % step) throw new RangeError('buildTerrainArrays: step は cells(' + cells + ') を割り切る正の整数が必要です。');
  const n = cells / step + 1, skirt = o.skirt !== false, depth = o.skirtDepth === undefined ? data.cell * step * 0.6 + 0.6 : o.skirtDepth, uvK = (o.uvPerChunk || 8) / data.chunkSize;
  const gridV = n * n, skirtV = skirt ? 4 * n : 0, V = gridV + skirtV, gridI = 6 * (n - 1) * (n - 1), skirtI = skirt ? 4 * (n - 1) * 6 : 0;
  const ms = o.morphStep | 0, doMorph = ms > step && ms % step === 0 && cells % ms === 0, morph = doMorph ? new Float32Array(V) : null;
  const pos = new Float32Array(V * 3), nor = new Float32Array(V * 3), col = new Float32Array(V * 3), uv = new Float32Array(V * 2), ind = V > 65535 ? new Uint32Array(gridI + skirtI) : new Uint16Array(gridI + skirtI);
  const W = cells + 1, c = data.cell;
  const put = (v, i, j, drop) => {
    const k = (j * step) * W + i * step, x = i * step * c, z = j * step * c;
    pos[v * 3] = x; pos[v * 3 + 1] = data.heights[k] - drop; pos[v * 3 + 2] = z;
    nor[v * 3] = data.normals[k * 3]; nor[v * 3 + 1] = data.normals[k * 3 + 1]; nor[v * 3 + 2] = data.normals[k * 3 + 2];
    if (morph) {
      if (drop) morph[v] = morph[j * n + i];
      else { // 粗い LOD（ms）の三角形補間での高さ（描画メッシュと同じ分割）との差
        const gi = i * step, gj = j * step, K = cells / ms, ci = Math.min(Math.floor(gi / ms), K - 1), cj = Math.min(Math.floor(gj / ms), K - 1), u = (gi - ci * ms) / ms, w = (gj - cj * ms) / ms, H = data.heights;
        const h00 = H[cj * ms * W + ci * ms], h10 = H[cj * ms * W + (ci + 1) * ms], h01 = H[(cj + 1) * ms * W + ci * ms], h11 = H[(cj + 1) * ms * W + (ci + 1) * ms];
        morph[v] = (u >= w ? h00 + u * (h10 - h00) + w * (h11 - h10) : h00 + u * (h11 - h01) + w * (h01 - h00)) - H[k];
      }
    }
    col[v * 3] = data.colors[k * 3]; col[v * 3 + 1] = data.colors[k * 3 + 1]; col[v * 3 + 2] = data.colors[k * 3 + 2]; uv[v * 2] = x * uvK; uv[v * 2 + 1] = z * uvK;
  };
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) put(j * n + i, i, j, 0);
  let t = 0;
  for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
    const a = j * n + i, b = a + 1, cc = a + n, d = cc + 1; // a=00, b=10(+x), cc=01(+z), d=11
    ind[t++] = a; ind[t++] = d; ind[t++] = b; // x 側の三角形 (00,10,11) を上向き（反時計回り）の順に
    ind[t++] = a; ind[t++] = cc; ind[t++] = d; // z 側の三角形 (00,11,01)
  }
  if (skirt) {
    // 4 辺: 0=北(z=0, 外向き -z) 1=南(z=max, +z) 2=西(x=0, -x) 3=東(x=max, +x)。辺ごとに下げた頂点列を用意して、外向きの帯を張る。
    const base = [gridV, gridV + n, gridV + 2 * n, gridV + 3 * n];
    for (let s = 0; s < n; s++) { put(base[0] + s, s, 0, depth); put(base[1] + s, s, n - 1, depth); put(base[2] + s, 0, s, depth); put(base[3] + s, n - 1, s, depth); }
    const quad = (A, B, A2, B2, flip) => { if (!flip) { ind[t++] = A; ind[t++] = B; ind[t++] = B2; ind[t++] = A; ind[t++] = B2; ind[t++] = A2; } else { ind[t++] = A; ind[t++] = B2; ind[t++] = B; ind[t++] = A; ind[t++] = A2; ind[t++] = B2; } };
    for (let s = 0; s < n - 1; s++) {
      quad(s, s + 1, base[0] + s, base[0] + s + 1, false);                                   // 北
      quad((n - 1) * n + s, (n - 1) * n + s + 1, base[1] + s, base[1] + s + 1, true);         // 南
      quad(s * n, (s + 1) * n, base[2] + s, base[2] + s + 1, true);                           // 西
      quad(s * n + n - 1, (s + 1) * n + n - 1, base[3] + s, base[3] + s + 1, false);          // 東
    }
  }
  return { positions: pos, normals: nor, colors: col, uvs: uv, indices: ind, morph };
}

/** buildTerrainArrays → Geometry（GPU へは描画時に初めてアップロードされる）。 */
export function buildTerrainGeometry(data, step = 1, o = {}) {
  const a = buildTerrainArrays(data, step, o);
  return new Geometry({ name: 'terrain(' + data.cx + ',' + data.cz + ')@' + step, positions: a.positions, normals: a.normals, colors: a.colors, uvs: a.uvs, indices: a.indices, morph: a.morph });
}

/**
 * 物理用の高さ場タイル。チャンクを tileCells × tileCells セルごとのタイルに割る（1 タイル = 1 つの静的ボディ）。
 * 高さは描画 LOD0 と同じ配列から複製するので、見た目と完全に一致し、タイルの境界の高さも一致する。
 * @returns {Array<{tx:number, tz:number, ox:number, oz:number, hf:HeightfieldData, friction:number}>}  ox, oz は「チャンク内ローカル」の左下
 */
export function buildCollisionTiles(data, tileCells = 8, pool = null) {
  const cells = data.cells; if (cells % tileCells) throw new RangeError('buildCollisionTiles: tileCells は cells(' + cells + ') を割り切る値が必要です。');
  const tiles = [], k = cells / tileCells, W = cells + 1, m = tileCells + 1;
  for (let tz = 0; tz < k; tz++) for (let tx = 0; tx < k; tx++) {
    const h = pool ? pool.acquire(Float32Array, m * m) : new Float32Array(m * m); // pool: 返却済みの配列を再利用（全要素を上書きするので初期化不要）
    for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) h[j * m + i] = data.heights[(tz * tileCells + j) * W + tx * tileCells + i];
    const mat = data.dominantMaterial(tx * tileCells, tz * tileCells, (tx + 1) * tileCells, (tz + 1) * tileCells);
    tiles.push({ tx, tz, ox: tx * tileCells * data.cell, oz: tz * tileCells * data.cell, hf: new HeightfieldData({ heights: h, nx: tileCells, nz: tileCells, cell: data.cell }), friction: MATERIAL_INFO[mat].friction, material: mat });
  }
  return tiles;
}

/** 地形に重ねる、細かな明暗のテクスチャ（RGBA8 配列。Texture に渡す）。シード固定・ワールド全体で共有。 */
export function makeDetailTextureData(size = 64, seed = 1) {
  const N = new Noise2D(seed), data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    // 継ぎ目なく繰り返すよう、トーラス上でノイズを取る
    const a = x / size * Math.PI * 2, b = y / size * Math.PI * 2, r = 2.2;
    const v = N.noise(Math.cos(a) * r + 5, Math.sin(a) * r + 5, 0) * 0.5 + N.noise(Math.cos(b) * r - 5, Math.sin(b) * r - 5, 1) * 0.5 + N.noise(Math.cos(a) * r * 2 + Math.cos(b) * r * 2, Math.sin(a) * r * 2 + Math.sin(b) * r * 2, 2) * 0.35;
    const g = Math.max(0, Math.min(255, Math.round(205 + v * 40))); const k = (y * size + x) * 4; data[k] = g; data[k + 1] = g; data[k + 2] = g; data[k + 3] = 255;
  }
  return { data, width: size, height: size };
}
