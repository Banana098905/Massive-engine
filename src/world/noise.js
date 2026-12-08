/*
 * 決定的なノイズ・乱数（シード値で完全に再現できる）。外部ライブラリなし。
 *
 *   const n = new Noise2D('my-seed');  n.noise(x, z) → [-1,1]   n.fbm(x, z, { octaves: 5 })   n.ridged(x, z)
 *   const rnd = mulberry32(hashInts(seed, cx, cz));  rnd() → [0,1)
 *
 * 地形はこのノイズを「ワールド座標」で評価する。チャンクの座標に依存しないので、隣り合うチャンクの境界は
 * 同じ関数値を共有し、継ぎ目が原理的に生じない（チャンク単位の乱数やオフセットを使わない）。
 */

/** 任意の seed（数値・文字列）を 32bit 整数へ。 */
export function seedToInt(seed) {
  if (typeof seed === 'number' && isFinite(seed)) return (Math.floor(seed) | 0) ^ 0x9e3779b9;
  const s = String(seed === undefined ? 'massive' : seed); let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h | 0;
}

/** 整数 3 つのハッシュ（符号なし 32bit）。 */
export function hashInts(a, b = 0, c = 0) {
  let h = (a | 0) ^ Math.imul(b | 0, 0x27d4eb2d) ^ Math.imul(c | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); return (h ^ (h >>> 16)) >>> 0;
}

/** mulberry32: 小さくて速い 32bit PRNG。 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const GRAD = new Float64Array(512); for (let i = 0; i < 256; i++) { const a = (i / 256) * Math.PI * 2; GRAD[i * 2] = Math.cos(a); GRAD[i * 2 + 1] = Math.sin(a); }
const fade = t => t * t * t * (t * (t * 6 - 15) + 10);

export class Noise2D {
  constructor(seed) { this.seed = seedToInt(seed); }
  /** 勾配ノイズ（Perlin 型）。おおむね [-1, 1]。 */
  noise(x, z, seedOffset = 0) {
    const s = (this.seed + seedOffset * 0x9e3779b1) | 0, x0 = Math.floor(x), z0 = Math.floor(z), fx = x - x0, fz = z - z0;
    const g = (ix, iz, dx, dz) => { const k = (hashInts(s, ix, iz) & 255) * 2; return GRAD[k] * dx + GRAD[k + 1] * dz; };
    const u = fade(fx), v = fade(fz);
    const a = g(x0, z0, fx, fz), b = g(x0 + 1, z0, fx - 1, fz), c = g(x0, z0 + 1, fx, fz - 1), d = g(x0 + 1, z0 + 1, fx - 1, fz - 1);
    return (a + u * (b - a) + v * (c - a) + u * v * (a - b - c + d)) * 1.4142;
  }
  /** フラクタルブラウン運動。結果は [-1, 1] に正規化。 */
  fbm(x, z, { octaves = 5, lacunarity = 2, gain = 0.5, seedOffset = 0 } = {}) {
    let amp = 1, f = 1, sum = 0, norm = 0;
    for (let o = 0; o < octaves; o++) { sum += amp * this.noise(x * f, z * f, seedOffset + o); norm += amp; amp *= gain; f *= lacunarity; }
    return sum / norm;
  }
  /** リッジド（尾根状）。結果は [0, 1]。山脈向け。 */
  ridged(x, z, { octaves = 4, lacunarity = 2, gain = 0.5, seedOffset = 100 } = {}) {
    let amp = 1, f = 1, sum = 0, norm = 0;
    for (let o = 0; o < octaves; o++) { let n = 1 - Math.abs(this.noise(x * f, z * f, seedOffset + o)); n *= n; sum += amp * n; norm += amp; amp *= gain; f *= lacunarity; }
    return sum / norm;
  }
}
