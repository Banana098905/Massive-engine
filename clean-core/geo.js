/* Clean Core — geo.js
 * 手続き型ジオメトリビルダーと canvas 生成テクスチャ（外部アセット不要）。
 * MASSIVE ENGINE の Geometry / Texture / Material だけを使う。エンジン本体は変更しない。
 */
(function (root) {
'use strict';
const ME = root.MassiveEngine, PI = Math.PI, TAU = PI * 2;
const clamp = (x, a, b) => x < a ? a : x > b ? b : x, mix = (a, b, t) => a + (b - a) * t;
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const hex = c => [(c >> 16 & 255) / 255, (c >> 8 & 255) / 255, (c & 255) / 255];
const mulc = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
const mixc = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];

/* ---------- 4x4 行列（列優先） ---------- */
const M4 = {
  id: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  mul(a, b) { const o = new Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; },
  // T * Rz * Ry * Rx * S
  trs(px, py, pz, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
    const cx = Math.cos(rx), sx_ = Math.sin(rx), cy = Math.cos(ry), sy_ = Math.sin(ry), cz = Math.cos(rz), sz_ = Math.sin(rz);
    // R = Rz*Ry*Rx
    const r00 = cz * cy, r01 = cz * sy_ * sx_ - sz_ * cx, r02 = cz * sy_ * cx + sz_ * sx_;
    const r10 = sz_ * cy, r11 = sz_ * sy_ * sx_ + cz * cx, r12 = sz_ * sy_ * cx - cz * sx_;
    const r20 = -sy_, r21 = cy * sx_, r22 = cy * cx;
    return [r00 * sx, r10 * sx, r20 * sx, 0, r01 * sy, r11 * sy, r21 * sy, 0, r02 * sz, r12 * sz, r22 * sz, 0, px, py, pz, 1];
  }
};

/* ---------- メッシュビルダー（頂点カラー付き） ---------- */
class MB {
  constructor() { this.P = []; this.N = []; this.U = []; this.C = []; this.I = []; }
  get count() { return this.P.length / 3; }
  get tris() { return this.I.length / 3; }
  v(p, n, uv, c) { this.P.push(p[0], p[1], p[2]); this.N.push(n[0], n[1], n[2]); this.U.push(uv[0], uv[1]); this.C.push(c[0], c[1], c[2]); return this.P.length / 3 - 1; }
  tri(a, b, c) { this.I.push(a, b, c); }
  quad(a, b, c, d) { this.I.push(a, b, c, a, c, d); }

  /** パラメトリック曲面。fn(u,v)->[x,y,z]。法線は数値微分（du×dv）。
   *  flip: 表裏反転 / orient: 向きの基準（[x,y,z] または p=>[x,y,z]）。全頂点の平均が逆向きなら自動で反転する。 */
  surf(nu, nv, fn, o = {}) {
    const col = o.col || [1, 1, 1], uvf = o.uv, e = o.eps || 1e-3, base = this.count, isF = typeof col === 'function';
    const pts = [], nrm = []; let dotSum = 0;
    for (let j = 0; j <= nv; j++) {
      const v = j / nv;
      for (let i = 0; i <= nu; i++) {
        const u = i / nu, p = fn(u, v), a = fn(u + e, v), b = fn(u - e, v), c = fn(u, v + e), d = fn(u, v - e);
        const t1 = [a[0] - b[0], a[1] - b[1], a[2] - b[2]], t2 = [c[0] - d[0], c[1] - d[1], c[2] - d[2]];
        let n = [t1[1] * t2[2] - t1[2] * t2[1], t1[2] * t2[0] - t1[0] * t2[2], t1[0] * t2[1] - t1[1] * t2[0]];
        let l = Math.hypot(n[0], n[1], n[2]); if (l < 1e-14) { n = [0, 1, 0]; l = 1; }
        n = [n[0] / l, n[1] / l, n[2] / l]; pts.push(p); nrm.push(n);
        if (o.orient) { const h = typeof o.orient === 'function' ? o.orient(p, u, v) : o.orient; dotSum += n[0] * h[0] + n[1] * h[1] + n[2] * h[2]; }
      }
    }
    const flip = !!o.flip !== (dotSum < 0);
    for (let k = 0, j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++, k++) {
      const u = i / nu, v = j / nv, p = pts[k], n = flip ? [-nrm[k][0], -nrm[k][1], -nrm[k][2]] : nrm[k];
      this.v(p, n, uvf ? uvf(u, v, p, n) : [u, v], isF ? col(u, v, p, n) : col);
    }
    const w = nu + 1;
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const a = base + j * w + i, b = a + 1, c = a + w + 1, d = a + w;
      flip ? (this.tri(a, c, b), this.tri(a, d, c)) : (this.tri(a, b, c), this.tri(a, c, d));
    }
    return this;
  }

  /** 回転体。profile=[[r,y],...]（下→上）。 */
  lathe(profile, seg, o = {}) {
    if (o.close) { // 閉じた断面：反時計回り（外向き法線）に整える
      let A = 0; for (let i = 0; i < profile.length; i++) { const a = profile[i], b = profile[(i + 1) % profile.length]; A += a[0] * b[1] - b[0] * a[1]; }
      profile = A < 0 ? profile.slice().reverse() : profile.slice(); profile.push(profile[0]);
    }
    const n = profile.length - 1, cx = o.x || 0, cy = o.y || 0, cz = o.z || 0, rf = o.rScale || 1;
    const fn = (u, v) => { const t = clamp(v, 0, 1) * n, i = Math.min(n - 1, Math.floor(t)), f = t - i, a = profile[i], b = profile[i + 1], r = mix(a[0], b[0], f) * rf, y = mix(a[1], b[1], f), th = u * TAU + (o.rot || 0); return [cx + r * Math.cos(th), cy + y, cz - r * Math.sin(th)]; };
    return this.surf(seg, n, fn, Object.assign({ flip: false }, o));
  }

  /** 経路に沿ったチューブ。path=[[x,y,z],...]、rad=数値または t=>半径 */
  tube(path, rad, seg, o = {}) {
    const n = path.length - 1, tang = [], nor = [], bin = [];
    const nm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
    const cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    for (let i = 0; i <= n; i++) { const a = path[Math.max(0, i - 1)], b = path[Math.min(n, i + 1)]; tang.push(nm([b[0] - a[0], b[1] - a[1], b[2] - a[2]])); }
    let up = Math.abs(tang[0][1]) > .95 ? [1, 0, 0] : [0, 1, 0]; let nn = nm(cr(up, tang[0])); nor.push(nn); bin.push(nm(cr(tang[0], nn)));
    for (let i = 1; i <= n; i++) { let q = nor[i - 1]; const t = tang[i], d = q[0] * t[0] + q[1] * t[1] + q[2] * t[2]; q = nm([q[0] - t[0] * d, q[1] - t[1] * d, q[2] - t[2] * d]); nor.push(q); bin.push(nm(cr(t, q))); }
    const rf = typeof rad === 'function' ? rad : () => rad;
    const fn = (u, v) => { const t = clamp(v, 0, 1) * n, i = Math.min(n - 1, Math.floor(t)), f = t - i; const p = [mix(path[i][0], path[i + 1][0], f), mix(path[i][1], path[i + 1][1], f), mix(path[i][2], path[i + 1][2], f)]; const a = nor[i], b = bin[i], a2 = nor[i + 1], b2 = bin[i + 1]; const na = nm([mix(a[0], a2[0], f), mix(a[1], a2[1], f), mix(a[2], a2[2], f)]), nb = nm([mix(b[0], b2[0], f), mix(b[1], b2[1], f), mix(b[2], b2[2], f)]); const r = rf(v), th = u * TAU; const c = Math.cos(th) * r, s = Math.sin(th) * r; return [p[0] + na[0] * c + nb[0] * s, p[1] + na[1] * c + nb[1] * s, p[2] + na[2] * c + nb[2] * s]; };
    return this.surf(seg, n, fn, Object.assign({ flip: false }, o));
  }

  /** 軸並行ボックス（面ごとに色の明暗を付ける）。 */
  box(cx, cy, cz, sx, sy, sz, col = [1, 1, 1], o = {}) {
    const top = o.top || col, bot = o.bottom || mulc(col, .8), side = o.side || mulc(col, .93);
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    const F = [[[1, 0, 0], [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]], side], [[-1, 0, 0], [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]], side], [[0, 1, 0], [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]], top], [[0, -1, 0], [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]], bot], [[0, 0, 1], [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]], side], [[0, 0, -1], [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]], side]];
    for (const [n, vs, c] of F) { const b = this.count; const uvs = [[0, 0], [1, 0], [1, 1], [0, 1]]; vs.forEach((p, i) => this.v([cx + p[0], cy + p[1], cz + p[2]], n, uvs[i], c)); this.quad(b, b + 1, b + 2, b + 3); }
    return this;
  }

  /** ME.Geometry（box/sphere/cylinder/torus など）を変換して追加。 */
  addGeo(g, m = M4.id(), col = [1, 1, 1], colFn) {
    const base = this.count, n = g.vertexCount, P = g.positions, N = g.normals, Uv = g.uvs;
    // 法線用に逆転置3x3
    const a = m[0], b = m[4], c = m[8], d = m[1], e = m[5], f = m[9], gg = m[2], h = m[6], i2 = m[10];
    const det = a * (e * i2 - f * h) - b * (d * i2 - f * gg) + c * (d * h - e * gg) || 1;
    const inv = [(e * i2 - f * h) / det, (c * h - b * i2) / det, (b * f - c * e) / det, (f * gg - d * i2) / det, (a * i2 - c * gg) / det, (c * d - a * f) / det, (d * h - e * gg) / det, (b * gg - a * h) / det, (a * e - b * d) / det];
    for (let k = 0; k < n; k++) {
      const x = P[k * 3], y = P[k * 3 + 1], z = P[k * 3 + 2], nx = N[k * 3], ny = N[k * 3 + 1], nz = N[k * 3 + 2];
      const p = [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
      // inverse transpose: n' = inv^T * n
      let nn = [inv[0] * nx + inv[1] * ny + inv[2] * nz, inv[3] * nx + inv[4] * ny + inv[5] * nz, inv[6] * nx + inv[7] * ny + inv[8] * nz];
      const l = Math.hypot(nn[0], nn[1], nn[2]) || 1; nn = [nn[0] / l, nn[1] / l, nn[2] / l];
      this.v(p, nn, Uv ? [Uv[k * 2], Uv[k * 2 + 1]] : [0, 0], colFn ? colFn(p, nn) : col);
    }
    const I = g.indices, tc = g.triangleCount * 3, flipW = det < 0;
    for (let k = 0; k < tc; k += 3) { const i0 = (I ? I[k] : k) + base, i1 = (I ? I[k + 1] : k + 1) + base, i2_ = (I ? I[k + 2] : k + 2) + base; flipW ? this.tri(i0, i2_, i1) : this.tri(i0, i1, i2_); }
    return this;
  }

  /** 頂点 [from, to) に行列を適用。 */
  xform(m, from = 0, to = this.count) {
    const a = m[0], b = m[4], c = m[8], d = m[1], e = m[5], f = m[9], gg = m[2], h = m[6], i2 = m[10];
    const det = a * (e * i2 - f * h) - b * (d * i2 - f * gg) + c * (d * h - e * gg) || 1;
    const inv = [(e * i2 - f * h) / det, (c * h - b * i2) / det, (b * f - c * e) / det, (f * gg - d * i2) / det, (a * i2 - c * gg) / det, (c * d - a * f) / det, (d * h - e * gg) / det, (b * gg - a * h) / det, (a * e - b * d) / det];
    for (let k = from; k < to; k++) {
      const x = this.P[k * 3], y = this.P[k * 3 + 1], z = this.P[k * 3 + 2], nx = this.N[k * 3], ny = this.N[k * 3 + 1], nz = this.N[k * 3 + 2];
      this.P[k * 3] = m[0] * x + m[4] * y + m[8] * z + m[12]; this.P[k * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13]; this.P[k * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
      let X = inv[0] * nx + inv[1] * ny + inv[2] * nz, Y = inv[3] * nx + inv[4] * ny + inv[5] * nz, Z = inv[6] * nx + inv[7] * ny + inv[8] * nz; const l = Math.hypot(X, Y, Z) || 1;
      this.N[k * 3] = X / l; this.N[k * 3 + 1] = Y / l; this.N[k * 3 + 2] = Z / l;
    }
    if (det < 0) for (let t = 0; t < this.I.length; t += 3) { /* 反転は呼び出し側が mark 済み範囲のみ使うので全体は触らない */ }
    return this;
  }

  /** 頂点カラーに関数を適用（高さ方向のAOなど）。 */
  tintRange(from, to, fn) { for (let k = from; k < to; k++) { const c = fn([this.P[k * 3], this.P[k * 3 + 1], this.P[k * 3 + 2]], [this.N[k * 3], this.N[k * 3 + 1], this.N[k * 3 + 2]], [this.C[k * 3], this.C[k * 3 + 1], this.C[k * 3 + 2]]); this.C[k * 3] = c[0]; this.C[k * 3 + 1] = c[1]; this.C[k * 3 + 2] = c[2]; } return this; }

  /** 植物用カード。(x,y,z) が根元中心、w×h。yaw で向き、bend/lean で曲げる。 */
  card(x, y, z, w, h, yaw, o = {}) {
    const bend = o.bend || 0, rows = o.rows || 3, col = o.col || [1, 1, 1], ca = Math.cos(yaw), sa = Math.sin(yaw);
    const u0 = o.u0 || 0, u1 = o.u1 === undefined ? 1 : o.u1, v0 = o.v0 || 0, v1 = o.v1 === undefined ? 1 : o.v1, base = this.count;
    for (let j = 0; j <= rows; j++) {
      const t = j / rows, sh = mix(o.base || .66, 1, t), off = bend * t * t;
      for (const s of [-1, 1]) {
        const lx = s * w / 2 * (o.taper === undefined ? 1 : mix(1, o.taper, t));
        this.v([x + ca * lx - sa * off, y + h * t, z + sa * lx + ca * off], [-sa, .35, ca], [s < 0 ? u0 : u1, mix(v0, v1, t)], mulc(col, sh));
      }
    }
    for (let j = 0; j < rows; j++) { const a = base + j * 2; this.quad(a, a + 1, a + 3, a + 2); }
    return this;
  }

  /** ME.Geometry を作る。mirrorY を与えると y→2*mirrorY-y に反転した（巻き順も反転した）コピーを作る。 */
  build(o = {}) {
    const n = this.count, P = new Float32Array(this.P), N = new Float32Array(this.N), C = new Float32Array(this.C);
    let I = n > 65535 ? new Uint32Array(this.I) : new Uint16Array(this.I);
    if (o.mirrorY !== undefined) {
      const wy = o.mirrorY, tint = o.tint || [1, 1, 1], fade = o.fade;
      for (let k = 0; k < n; k++) { P[k * 3 + 1] = 2 * wy - P[k * 3 + 1]; N[k * 3 + 1] = -N[k * 3 + 1]; const d = fade ? clamp(1 - (wy - P[k * 3 + 1]) / fade, o.fadeMin || .25, 1) : 1; C[k * 3] *= tint[0] * d; C[k * 3 + 1] *= tint[1] * d; C[k * 3 + 2] *= tint[2] * d; }
      const keep = [];
      for (let t = 0; t < I.length; t += 3) {
        const a = I[t], b = I[t + 1], c = I[t + 2];
        // 反転前に水面より下だった三角形は反射に含めない（水面から飛び出すため）
        if (P[a * 3 + 1] > wy + .02 || P[b * 3 + 1] > wy + .02 || P[c * 3 + 1] > wy + .02) continue;
        keep.push(a, c, b);
      }
      I = n > 65535 ? new Uint32Array(keep) : new Uint16Array(keep);
    }
    return new ME.Geometry({ positions: P, normals: N, uvs: new Float32Array(this.U), colors: C, indices: I });
  }
}

/* ---------- 乱数・ノイズ ---------- */
const rng = s => () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;

/* ---------- canvas テクスチャ ---------- */
function cv(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d')]; }
function tex(c, o = {}) { return ME.Texture.fromCanvas(c, Object.assign({ wrapS: 'repeat', wrapT: 'repeat', minFilter: 'mipmap', magFilter: 'linear' }, o)); }

const TEX = {
  /** 水面：タイル可能なさざ波＋白い筋のハイライト（RGB。乗算で使う） */
  water(size = 256) {
    const [c, g] = cv(size, size), img = g.createImageData(size, size), d = img.data;
    const waves = [[3, 2, .9, 0], [5, -3, .7, 1.7], [-7, 4, .5, 3.1], [9, 7, .35, 4.4], [13, -6, .25, 2.2], [2, 11, .3, 5.2]];
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = x / size * TAU, v = y / size * TAU; let s = 0, r = 0;
      for (const [a, b, amp, ph] of waves) { const q = Math.sin(a * u + b * v + ph); s += q * amp; r += (1 - Math.abs(q)) * amp; }
      s /= 3.2; r = r / 3.2; const ridge = Math.pow(clamp(r, 0, 1), 5) * 2.6;
      const base = .72 + s * .12, hi = clamp(ridge, 0, 1);
      const k = (y * size + x) * 4; d[k] = clamp((base * .78 + hi * .55) * 255, 0, 255); d[k + 1] = clamp((base * .93 + hi * .5) * 255, 0, 255); d[k + 2] = clamp((base * 1.0 + hi * .42) * 255, 0, 255); d[k + 3] = 255;
    }
    g.putImageData(img, 0, 0); return tex(c);
  },
  /** 柔らかい円形グロー（アルファ付き） */
  glow(size = 128, inner = 'rgba(255,255,255,1)', mid = 'rgba(190,235,255,.45)') {
    const [c, g] = cv(size, size), gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gr.addColorStop(0, inner); gr.addColorStop(.25, mid); gr.addColorStop(1, 'rgba(160,215,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, size, size); return tex(c, { wrapS: 'clamp', wrapT: 'clamp' });
  },
  /** 霧のかたまり（アルファ付き、ノイズで不定形） */
  mist(size = 128, seed = 3) {
    const [c, g] = cv(size, size), r = rng(seed);
    g.clearRect(0, 0, size, size);
    for (let i = 0; i < 46; i++) { const x = size / 2 + (r() - .5) * size * .55, y = size / 2 + (r() - .5) * size * .55, rad = size * (.1 + r() * .17), gr = g.createRadialGradient(x, y, 0, x, y, rad); gr.addColorStop(0, 'rgba(255,255,255,.2)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.beginPath(); g.arc(x, y, rad, 0, TAU); g.fill(); }
    // 端を確実にフェード
    const m = g.createRadialGradient(size / 2, size / 2, size * .22, size / 2, size / 2, size / 2); m.addColorStop(0, 'rgba(0,0,0,0)'); m.addColorStop(1, 'rgba(0,0,0,1)'); g.globalCompositeOperation = 'destination-out'; g.fillStyle = m; g.fillRect(0, 0, size, size); g.globalCompositeOperation = 'source-over';
    return tex(c, { wrapS: 'clamp', wrapT: 'clamp' });
  },
  /** 滝・水流の筋（縦方向にタイル） */
  streak(w = 64, h = 256, seed = 5) {
    const [c, g] = cv(w, h), r = rng(seed); g.clearRect(0, 0, w, h);
    for (let i = 0; i < 26; i++) { const x = 3 + r() * (w - 6), len = 30 + r() * 120, y0 = r() * h, wd = .8 + r() * 2.4, a = .25 + r() * .6; for (const off of [-h, 0, h]) { const gr = g.createLinearGradient(0, y0 + off, 0, y0 + off + len); gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(.3, `rgba(235,250,255,${a})`); gr.addColorStop(.7, `rgba(210,240,255,${a * .8})`); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(x - wd / 2, y0 + off, wd, len); } }
    const e = g.createLinearGradient(0, 0, w, 0); e.addColorStop(0, 'rgba(0,0,0,1)'); e.addColorStop(.22, 'rgba(0,0,0,0)'); e.addColorStop(.78, 'rgba(0,0,0,0)'); e.addColorStop(1, 'rgba(0,0,0,1)'); g.globalCompositeOperation = 'destination-out'; g.fillStyle = e; g.fillRect(0, 0, w, h); g.globalCompositeOperation = 'source-over';
    return tex(c, { wrapS: 'clamp', wrapT: 'repeat' });
  },
  /** コアの渦（rgb）。球に貼る。 */
  swirl(size = 256, seed = 9) {
    const [c, g] = cv(size, size), r = rng(seed); g.fillStyle = '#2aa0e8'; g.fillRect(0, 0, size, size);
    const gr = g.createLinearGradient(0, 0, 0, size); gr.addColorStop(0, '#bff4ff'); gr.addColorStop(.5, '#40b8f4'); gr.addColorStop(1, '#bff4ff'); g.fillStyle = gr; g.fillRect(0, 0, size, size);
    g.lineCap = 'round';
    for (let i = 0; i < 70; i++) { const y = r() * size, amp = 6 + r() * 26, fr = 1 + Math.floor(r() * 3), ph = r() * TAU, lw = .8 + r() * 3.5; g.strokeStyle = `rgba(${200 + r() * 55 | 0},${240 + r() * 15 | 0},255,${.18 + r() * .5})`; g.lineWidth = lw; g.beginPath(); for (let x = 0; x <= size; x += 4) { const yy = y + Math.sin(x / size * TAU * fr + ph) * amp; x ? g.lineTo(x, yy) : g.moveTo(x, yy); } g.stroke(); }
    for (let i = 0; i < 30; i++) { const x = r() * size, y = r() * size, rad = 6 + r() * 26, q = g.createRadialGradient(x, y, 0, x, y, rad); q.addColorStop(0, 'rgba(255,255,255,.55)'); q.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = q; g.fillRect(x - rad, y - rad, rad * 2, rad * 2); }
    return tex(c, { wrapS: 'repeat', wrapT: 'clamp' });
  },
  /** シダ状（扇形）の葉。アルファ付き。 */
  fern(size = 256, seed = 11) {
    const [c, g] = cv(size, size), r = rng(seed); g.clearRect(0, 0, size, size);
    const cx = size / 2, by = size * .98;
    const frond = (ang, len, wid, shade) => {
      const steps = 22, pts = []; for (let i = 0; i <= steps; i++) { const t = i / steps, a = ang + t * t * .55 * (ang < 0 ? 1 : -1) * .6; pts.push([cx + Math.sin(a) * len * t * 1.0, by - Math.cos(a) * len * t * (1 - .18 * t * t)]); }
      g.strokeStyle = `rgb(${60 * shade | 0},${128 * shade | 0},${64 * shade | 0})`; g.lineWidth = 2.2; g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])); g.stroke();
      for (let i = 2; i <= steps; i++) { const p = pts[i], q = pts[i - 1], dx = p[0] - q[0], dy = p[1] - q[1], l = Math.hypot(dx, dy) || 1, nx = -dy / l, ny = dx / l, t = i / steps, ll = wid * Math.sin(Math.PI * Math.pow(t, .7)) * (.35 + .65 * (1 - t * .5)) + 3;
        for (const s of [-1, 1]) { const ex = p[0] + nx * s * ll + dx / l * ll * .55, ey = p[1] + ny * s * ll + dy / l * ll * .55; const gr = g.createLinearGradient(p[0], p[1], ex, ey); gr.addColorStop(0, `rgb(${70 * shade | 0},${150 * shade | 0},${76 * shade | 0})`); gr.addColorStop(1, `rgb(${136 * shade | 0},${204 * shade | 0},${120 * shade | 0})`); g.strokeStyle = gr; g.lineWidth = 3.4 - t * 1.6; g.beginPath(); g.moveTo(p[0], p[1]); g.quadraticCurveTo((p[0] + ex) / 2 + nx * s * 2, (p[1] + ey) / 2 + ny * s * 2 - 1.5, ex, ey); g.stroke(); } } };
    for (let i = 0; i < 9; i++) { const a = (i / 8 - .5) * 2.3 + (r() - .5) * .18, len = size * (.5 + r() * .38) * (1 - Math.abs(a) * .13); frond(a, len, size * (.07 + r() * .035), .75 + r() * .3); }
    return tex(c, { wrapS: 'clamp', wrapT: 'clamp' });
  },
  /** 若木（細い幹＋卵形の葉）。アルファ付き。 */
  sapling(size = 256, seed = 21) {
    const [c, g] = cv(size, size), r = rng(seed); g.clearRect(0, 0, size, size);
    const cx = size / 2; g.strokeStyle = '#6e8a5a'; g.lineWidth = 3; g.lineCap = 'round';
    const leaf = (x, y, a, l, w, sh) => { g.save(); g.translate(x, y); g.rotate(a); const gr = g.createLinearGradient(0, 0, l, 0); gr.addColorStop(0, `rgb(${70 * sh | 0},${150 * sh | 0},${70 * sh | 0})`); gr.addColorStop(1, `rgb(${150 * sh | 0},${214 * sh | 0},${118 * sh | 0})`); g.fillStyle = gr; g.beginPath(); g.moveTo(0, 0); g.bezierCurveTo(l * .25, -w, l * .75, -w * .8, l, 0); g.bezierCurveTo(l * .75, w * .8, l * .25, w, 0, 0); g.fill(); g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1; g.beginPath(); g.moveTo(0, 0); g.lineTo(l * .92, 0); g.stroke(); g.restore(); };
    g.strokeStyle = '#7a9462'; g.lineWidth = 3.2; g.beginPath(); g.moveTo(cx, size); g.quadraticCurveTo(cx - 8, size * .55, cx + 4, size * .1); g.stroke();
    for (let i = 0; i < 26; i++) { const t = i / 25, y = size * (.96 - t * .84), x = cx + Math.sin(t * 3) * -6 + 4 * t, s = i % 2 ? 1 : -1, a = (s < 0 ? PI : 0) - s * (.5 + r() * .5) + (s < 0 ? 0 : 0); leaf(x, y, s < 0 ? PI + .55 + r() * .4 : -.55 - r() * .4, size * (.17 + .09 * Math.sin(t * PI)) * (1 - t * .25), size * .05, .8 + r() * .3); }
    leaf(cx + 4, size * .1, -PI / 2, size * .14, size * .05, 1.05);
    return tex(c, { wrapS: 'clamp', wrapT: 'clamp' });
  },
  /** 白い床の目地（淡い格子）。タイル可能。 */
  floor(size = 256) {
    const [c, g] = cv(size, size); g.fillStyle = '#ffffff'; g.fillRect(0, 0, size, size);
    const gr = g.createLinearGradient(0, 0, size, size); gr.addColorStop(0, 'rgba(160,200,225,.10)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, size, size);
    g.strokeStyle = 'rgba(110,160,195,.55)'; g.lineWidth = 4; g.strokeRect(2, 2, size - 4, size - 4);
    g.strokeStyle = 'rgba(255,255,255,.9)'; g.lineWidth = 1; g.strokeRect(3, 3, size - 6, size - 6);
    return tex(c);
  },
  /** ガラスの縦の筋（反射の帯）。アルファ付き。 */
  glass(w = 128, h = 256) {
    const [c, g] = cv(w, h); g.clearRect(0, 0, w, h);
    for (const [x, ww, a] of [[.12, .08, .5], [.3, .03, .35], [.58, .12, .3], [.82, .04, .45]]) { const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, `rgba(255,255,255,${a})`); gr.addColorStop(.6, `rgba(220,245,255,${a * .55})`); gr.addColorStop(1, `rgba(255,255,255,${a * .2})`); g.save(); g.translate(x * w, 0); g.transform(1, 0, -.18, 1, 0, 0); g.fillStyle = gr; g.fillRect(0, 0, ww * w, h); g.restore(); }
    return tex(c, { wrapS: 'clamp', wrapT: 'clamp' });
  },
  /** 光の柱（横方向にフェード、縦にもフェード）。加算で使う。 */
  shaft(w = 64, h = 128) {
    const [c, g] = cv(w, h); const gx = g.createLinearGradient(0, 0, w, 0); gx.addColorStop(0, 'rgba(255,255,255,0)'); gx.addColorStop(.5, 'rgba(255,255,255,1)'); gx.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gx; g.fillRect(0, 0, w, h);
    g.globalCompositeOperation = 'destination-in'; const gy = g.createLinearGradient(0, 0, 0, h); gy.addColorStop(0, 'rgba(0,0,0,0)'); gy.addColorStop(.35, 'rgba(0,0,0,.9)'); gy.addColorStop(1, 'rgba(0,0,0,1)'); g.fillStyle = gy; g.fillRect(0, 0, w, h);
    return tex(c, { wrapS: 'clamp', wrapT: 'clamp' });
  }
};

root.CCGeo = { MB, M4, TEX, rng, clamp, mix, sstep, hex, mulc, mixc, TAU, PI };
})(window);
