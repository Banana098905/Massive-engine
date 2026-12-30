/* terrain-core.js — 地形の高さ関数（ノイズ・湖・山脈・浸食らしい溝と稜線）。ブラウザ/Node 両用。外部依存なし。
   2026-12-30: 木・岩・草の飾りを消し、地形そのものを主役にした。ドメインワープ、
   排水溝（ガリー）の彫り込み、稜線の鋭さ、扇状地（タラス）の堆積、岸の棚を高さ場へ入れた。 */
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
    // ドメインワープ: 等高線の機械的な丸さを崩す
    const wx = x + 90 * fbm(x * 0.0016 + 4, z * 0.0016 - 2, 3) + 26 * fbm(x * 0.008, z * 0.008 + 5, 2);
    const wz = z + 90 * fbm(x * 0.0016 - 7, z * 0.0016 + 9, 3) + 26 * fbm(x * 0.008 + 3, z * 0.008, 2);
    const wob = 0.09 * fbm(x * 0.0045 + 3, z * 0.0045 + 7, 3) + 0.03 * fbm(x * 0.02, z * 0.02, 2);
    const lx = (x + 60 * Math.sin(z * 0.0042)) / 410, lz = (z + 385) / 445;
    const d = Math.hypot(lx, lz) + wob;
    let h;
    // 細部は場所で振幅を変える（岸では小さく、山腹では大きく）
    const fine = 0.9 * fbm(x * 0.09, z * 0.09, 3) + 0.22 * fbm(x * 0.4, z * 0.4, 2);
    if (d < 1) {
      // 湖底: 中心は深く、岸へ向けて棚が浅くなる。堆積物の緩い起伏だけ残す
      const bed = -17 * Math.pow(1 - d * d, 1.25);
      h = bed + fine * 0.18 * sstep(0.75, 1.0, d) + 0.35 * fbm(x * 0.03, z * 0.03, 2) * sstep(0.55, 0.95, d);
    } else {
      const u = d - 1, behind = 1 - 0.82 * sstep(0, 260, z), gap = gapMask(x, z);
      // 岸の棚: 水際は緩く、少し内陸で一段上がる
      const shelf = 2.2 * sstep(0, 0.055, u) + 5.5 * sstep(0.05, 0.24, u);
      const hills = (40 + 62 * (0.5 + 0.5 * fbm(wx * 0.0022, wz * 0.0022, 4))) * sstep(0.1, 1.0, u) * behind * (0.2 + 0.8 * gap);
      // 稜線: ワープした座標で尾根を曲げ、頂を鋭くする
      const rg = Math.min(1, ridge(wx * 0.0016 + 11, wz * 0.0016 - 5, 6) * 1.35);
      const crest = Math.pow(rg, 1.35);
      const mountBase = sstep(0.55, 2.0, u) * (55 + 400 * crest) * gap * behind;
      // 排水溝（ガリー）: 山腹を下る溝を彫る。高い・急な所ほど深く、谷底は堆積で埋める
      const chan = Math.pow(1 - Math.abs(pnoise(wx * 0.006 + 21, wz * 0.006 - 13) * 1.7), 3);
      const chan2 = Math.pow(1 - Math.abs(pnoise(wx * 0.02 - 4, wz * 0.02 + 8) * 1.7), 4);
      const elev = sstep(25, 220, shelf + hills + mountBase);
      const gully = (chan * 16 + chan2 * 4.5) * elev * sstep(0.25, 0.9, u);
      // 扇状地（タラス）: 山の麓に崩れた土砂の緩い扇を足す
      const talus = 10 * Math.exp(-Math.pow(u - 0.62, 2) / 0.045) * (0.5 + 0.5 * fbm(x * 0.01 + 6, z * 0.01, 2)) * gap * behind;
      h = shelf + hills + mountBase - gully + talus;
      // 地層の段差: 高い山腹だけ、等高線に沿って弱く段を付ける
      const stepAmt = 0.16 * sstep(120, 320, h);
      if (stepAmt > 0) { const st = 26; h += stepAmt * (Math.round(h / st) * st - h); }
      h += fine * (0.35 + 1.5 * elev) * sstep(0, 0.12, u);
      h += 2.6 * fbm(x * 0.02 + 9, z * 0.02 - 4, 3) * sstep(0.08, 0.5, u) * (0.4 + 0.6 * elev);
    }
    // 左の半島と右の小島（形だけ。飾りは置かない）
    const pen = 34 * Math.exp(-((x + 205) * (x + 205) + (z + 150) * (z + 150)) / (2 * 75 * 75));
    const isl = 9 * Math.exp(-((x - 175) * (x - 175) + (z + 70) * (z + 70)) / (2 * 26 * 26));
    h += pen * (0.82 + 0.36 * fbm(x * 0.02, z * 0.02, 2)) + isl * (0.85 + 0.3 * fbm(x * 0.05 + 2, z * 0.05, 2));
    h += 1.3 * sstep(60, 130, z);
    return h;
  }
  function slopeAt(x, z, e) { e = e || 3; const hx = H(x + e, z) - H(x - e, z), hz = H(x, z + e) - H(x, z - e); return Math.hypot(hx, hz) / (2 * e); }
  const api = { mulberry, pnoise, fbm, ridge, sstep, H, slopeAt, gapMask, SUN_XZ, CAM0 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Terrain = api;
})(typeof window !== 'undefined' ? window : globalThis);
