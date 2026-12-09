/* terrain-core.js — 地形の高さ関数（ノイズ・湖・山脈・森の密度）。ブラウザ/Node 両用。外部依存なし。 */
(function (root) {
  'use strict';
  function mulberry(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  const PERM = new Uint8Array(512), GX = new Float32Array(256), GY = new Float32Array(256);
  (function () { const r = mulberry(20260612), p = []; for (let i = 0; i < 256; i++) p.push(i);
    for (let i = 255; i > 0; i--) { const j = (r() * (i + 1)) | 0; const t = p[i]; p[i] = p[j]; p[j] = t; }
    for (let i = 0; i < 512; i++) PERM[i] = p[i & 255];
    for (let i = 0; i < 256; i++) { const a = r() * 6.2831853; GX[i] = Math.cos(a); GY[i] = Math.sin(a); } })();
  const fade = t => t * t * t * (t * (t * 6 - 15) + 10);
  function pnoise(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, X = xi & 255, Y = yi & 255, u = fade(xf), v = fade(yf);
    const h00 = PERM[PERM[X] + Y], h10 = PERM[PERM[X + 1] + Y], h01 = PERM[PERM[X] + Y + 1], h11 = PERM[PERM[X + 1] + Y + 1];
    const a = GX[h00] * xf + GY[h00] * yf, b = GX[h10] * (xf - 1) + GY[h10] * yf, c = GX[h01] * xf + GY[h01] * (yf - 1), d = GX[h11] * (xf - 1) + GY[h11] * (yf - 1);
    return (a + (b - a) * u) + ((c + (d - c) * u) - (a + (b - a) * u)) * v;
  }
  function fbm(x, y, o) { let a = 0.5, s = 0, f = 1; for (let i = 0; i < o; i++) { s += a * pnoise(x * f + i * 17.3, y * f - i * 9.1); f *= 2.02; a *= 0.5; } return s * 1.7; }
  function ridge(x, y, o) { let a = 0.5, s = 0, f = 1, w = 1; for (let i = 0; i < o; i++) { let n = 1 - Math.abs(pnoise(x * f + i * 5.7, y * f + i * 3.3) * 1.8); n = n * n; s += n * a * w; w = Math.min(1, n * 2); f *= 2.1; a *= 0.5; } return s; }
  const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

  // 太陽の方位（水平成分）。谷はこの方向に開ける。
  const SUN_XZ = (() => { const x = 0.34, z = -0.94, l = Math.hypot(x, z); return [x / l, z / l]; })();
  const CAM0 = [0, 100];

  function gapMask(x, z) {
    const px = x - CAM0[0], pz = z - CAM0[1], along = px * SUN_XZ[0] + pz * SUN_XZ[1], perp = Math.abs(px * SUN_XZ[1] - pz * SUN_XZ[0]);
    if (along <= 0) return 1;
    const g = 0.10 + 0.90 * sstep(90, 520, perp);
    return 1 - (1 - g) * sstep(60, 700, along);
  }
  function H(x, z) {
    const wob = 0.09 * fbm(x * 0.0045 + 3, z * 0.0045 + 7, 3) + 0.03 * fbm(x * 0.02, z * 0.02, 2);
    const lx = (x + 60 * Math.sin(z * 0.0042)) / 410, lz = (z + 385) / 445;
    const d = Math.hypot(lx, lz) + wob;
    let h;
    const fine = 0.9 * fbm(x * 0.09, z * 0.09, 3) + 0.22 * fbm(x * 0.4, z * 0.4, 2);
    if (d < 1) {
      h = -17 * (1 - d * d) + fine * 0.25 * sstep(0.8, 1.0, d);
    } else {
      const u = d - 1, behind = 1 - 0.82 * sstep(0, 260, z), gap = gapMask(x, z);
      const shelf = 6.5 * sstep(0, 0.2, u);
      const hills = (40 + 62 * (0.5 + 0.5 * fbm(x * 0.0022, z * 0.0022, 4))) * sstep(0.1, 1.0, u) * behind * (0.2 + 0.8 * gap);
      const rg = Math.min(1, ridge(x * 0.0016 + 11, z * 0.0016 - 5, 6) * 1.35);
      const mount = sstep(0.55, 2.0, u) * (55 + 400 * Math.pow(rg, 1.15)) * gap * behind;
      h = shelf + hills + mount + fine * sstep(0, 0.12, u);
    }
    // 左の半島（針葉樹）と右の岩の小島
    h += 34 * Math.exp(-((x + 205) * (x + 205) + (z + 150) * (z + 150)) / (2 * 75 * 75));
    h += 7 * Math.exp(-((x - 175) * (x - 175) + (z + 70) * (z + 70)) / (2 * 26 * 26));
    h += 1.3 * sstep(60, 130, z);
    return h;
  }
  function slopeAt(x, z, e) { e = e || 3; const hx = H(x + e, z) - H(x - e, z), hz = H(x, z + e) - H(x, z - e); return Math.hypot(hx, hz) / (2 * e); }
  function forestDensity(x, z, h, sl) {
    if (h < 2.0) return 0;
    const tl = 330 + 80 * fbm(x * 0.004 + 2, z * 0.004 - 6, 2);
    const alt = 1 - sstep(tl - 120, tl, h), slp = 1 - sstep(0.55, 0.95, sl);
    const cl = 0.5 + 0.5 * fbm(x * 0.012 + 9, z * 0.012 - 3, 3), patch = sstep(0.22, 0.58, cl);
    return alt * slp * patch * sstep(2.0, 8, h);
  }
  const api = { mulberry, pnoise, fbm, ridge, sstep, H, slopeAt, forestDensity, gapMask, SUN_XZ, CAM0 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Terrain = api;
})(typeof window !== 'undefined' ? window : globalThis);
