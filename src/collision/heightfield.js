/*
 * 高さ場（ハイトフィールド）: 規則格子の高さ配列を「三角形メッシュ」として扱う静的な衝突形状（1.4）。
 *
 *   const hf = new HeightfieldData({ heights: Float32Array((nx+1)*(nz+1)), nx, nz, cell });   // 行 = z（j）、列 = x（i）
 *   rigid.addBody({ type: 'static', shape: 'heightfield', heightfield: hf, position: [originX, 0, originZ] });
 *
 * 三角形の分割は描画側（terrain.js のメッシュ生成）と同じ: セル (i,j) を対角 (0,0)-(1,1) で 2 枚に割る。
 *   u >= v（x 側の三角形）: 頂点 (00, 10, 11)   u < v（z 側の三角形）: 頂点 (00, 11, 01)
 * これにより、見た目のメッシュと物理の地面が 1 ミリもずれない（同じ高さ配列・同じ分割を共有するため）。
 *
 * 制限: 回転は無視（軸平行）。格子の外側には接触しない（隣のタイルが受け持つ）。
 */
export class HeightfieldData {
  /** @param {{heights:Float32Array|Float64Array|number[], nx:number, nz:number, cell:number}} o  nx, nz はセル数（頂点は (nx+1)×(nz+1)） */
  constructor(o) {
    const { heights, nx, nz, cell } = o;
    if (!(nx >= 1 && nz >= 1) || !Number.isInteger(nx) || !Number.isInteger(nz)) throw new RangeError('HeightfieldData: nx, nz は 1 以上の整数が必要です。');
    if (!(cell > 0) || !isFinite(cell)) throw new RangeError('HeightfieldData: cell は正の有限数が必要です。');
    if (!heights || heights.length !== (nx + 1) * (nz + 1)) throw new RangeError('HeightfieldData: heights の長さは (nx+1)*(nz+1) が必要です。');
    this.heights = heights; this.nx = nx; this.nz = nz; this.cell = cell; this.minY = Infinity; this.maxY = -Infinity;
    for (let k = 0; k < heights.length; k++) { const h = heights[k]; if (!isFinite(h)) throw new RangeError('HeightfieldData: heights に有限でない値があります。'); if (h < this.minY) this.minY = h; if (h > this.maxY) this.maxY = h; }
    this.sizeX = nx * cell; this.sizeZ = nz * cell;
  }
  get byteSize() { return this.heights.byteLength; }
}

/** 結果の受け渡し用（モジュール内で再利用: 確保なし）。 */
export const _S = { h: 0, nx: 0, ny: 1, nz: 0 };

/**
 * 局所座標 (lx, lz)（原点=格子の左下、単位=メートル）の高さと単位法線を _S に書く。格子の外なら false。
 * 三角形の面法線 = 描画メッシュの面法線と同じ。
 */
export function sampleHeightfield(hf, lx, lz) {
  const c = hf.cell, fx = lx / c, fz = lz / c;
  if (!(fx >= 0 && fz >= 0 && fx <= hf.nx && fz <= hf.nz)) return false;
  let i = Math.floor(fx), j = Math.floor(fz); if (i >= hf.nx) i = hf.nx - 1; if (j >= hf.nz) j = hf.nz - 1;
  const u = fx - i, v = fz - j, W = hf.nx + 1, H = hf.heights, k = j * W + i, h00 = H[k], h10 = H[k + 1], h01 = H[k + W], h11 = H[k + W + 1];
  let dx, dz;
  if (u >= v) { _S.h = h00 + u * (h10 - h00) + v * (h11 - h10); dx = h10 - h00; dz = h11 - h10; }
  else { _S.h = h00 + u * (h11 - h01) + v * (h01 - h00); dx = h11 - h01; dz = h01 - h00; }
  const l = Math.sqrt(dx * dx + c * c + dz * dz); _S.nx = -dx / l; _S.ny = c / l; _S.nz = -dz / l; return true;
}

/**
 * 高さ場へのレイ判定。inflate>0 なら地面を上へ膨らませた面（球スイープ用の近似: 高さ方向に inflate/ny だけ持ち上げる）。
 * 一定刻みの前進 + 二分法。刻みはセル幅の半分以下なので、セルより細い尖りを飛ばさない。
 * 戻り値: 当たれば true、h.t / h.nx,ny,nz / h.inside を書く。(ox,oy,oz) は局所座標（原点=格子左下）。
 */
export function rayHeightfield(hf, ox, oy, oz, dx, dy, dz, tmax, h, inflate = 0) {
  const lim = Math.min(tmax, 1e9), x1 = hf.sizeX, z1 = hf.sizeZ;
  // XZ 範囲との交差区間 [ta, tb]
  let ta = 0, tb = lim;
  if (Math.abs(dx) < 1e-14) { if (ox < 0 || ox > x1) return false; } else { let a = (0 - ox) / dx, b = (x1 - ox) / dx; if (a > b) { const t = a; a = b; b = t; } if (a > ta) ta = a; if (b < tb) tb = b; }
  if (Math.abs(dz) < 1e-14) { if (oz < 0 || oz > z1) return false; } else { let a = (0 - oz) / dz, b = (z1 - oz) / dz; if (a > b) { const t = a; a = b; b = t; } if (a > ta) ta = a; if (b < tb) tb = b; }
  if (ta > tb) return false;
  const yTop = hf.maxY + inflate * 1.5 + 1e-6;
  if (oy + dy * ta > yTop && oy + dy * tb > yTop) return false; // 区間全体が最高点より上（y は t の一次式なので端点だけ見れば十分）
  const hs = Math.hypot(dx, dz), step = hs > 1e-9 ? Math.min(hf.cell * 0.5 / hs, lim) : lim, f = (t) => {
    const px = ox + dx * t, pz = oz + dz * t; if (!sampleHeightfield(hf, px, pz)) return NaN; return (oy + dy * t) - (_S.h + inflate / _S.ny);
  };
  let t0 = ta, f0 = f(t0);
  if (f0 <= 0) { // 始点（区間の入口）が地面の中
    if (t0 > 0) { /* 入口が側面外から地面内: 区間入口で当たり */ }
    sampleHeightfield(hf, ox + dx * t0, oz + dz * t0); h.t = t0; h.inside = t0 === 0; h.nx = _S.nx; h.ny = _S.ny; h.nz = _S.nz; return true;
  }
  const n = Math.max(1, Math.ceil((tb - ta) / step));
  for (let k = 1; k <= n; k++) {
    const t1 = k === n ? tb : ta + k * step, f1 = f(t1);
    if (f1 !== f1) { t0 = t1; f0 = f1; continue; }
    if (f0 === f0 && f1 <= 0) {
      let lo = t0, hi = t1; for (let it = 0; it < 24; it++) { const m = (lo + hi) * 0.5; const fm = f(m); if (fm !== fm || fm > 0) lo = m; else hi = m; }
      const t = hi; sampleHeightfield(hf, ox + dx * t, oz + dz * t); h.t = t; h.inside = false; h.nx = _S.nx; h.ny = _S.ny; h.nz = _S.nz; return t <= tmax;
    }
    t0 = t1; f0 = f1;
  }
  return false;
}

/* ---------------------------------------------------------------- 接触生成（rigid/manifold.js から呼ばれる） */

/** 点 (px,py,pz) を中心とする半径 r の球と高さ場の接触を 1 点 o へ追加。法線は「球 → 地面」（= -面法線）。 */
function sphereAt(hf, ox, oz, px, py, pz, r, m, id, o, add) {
  if (!sampleHeightfield(hf, px - ox, pz - oz)) return false;
  const d = _S.ny * (py - _S.h); // 面法線方向の符号付き距離（球中心 → 面）
  if (!(d < r + m)) return false;
  const kk = (r + d) * 0.5; add(o, px - _S.nx * kk, py - _S.ny * kk, pz - _S.nz * kk, r - d, id); return true;
}

/** 球(a) × 高さ場(b)。S は剛体ワールド（type/pos/par/rotm/hf）。 */
export function sphereHeightfield(S, a, b, o, m, add, setN) {
  const P = S.pos, Q = S.par, hf = S.hf[b], i = a * 3, j = b * 3; if (!hf) return;
  if (sphereAt(hf, P[j], P[j + 2], P[i], P[i + 1], P[i + 2], Q[a * 4], m, 0, o, add)) setN(o, -_S.nx, -_S.ny, -_S.nz);
}

/** カプセル(a) × 高さ場(b): 両端の球で判定（最大 2 点）。共通法線は「より深い端」の面法線。 */
export function capsuleHeightfield(S, a, b, o, m, add, setN) {
  const P = S.pos, Q = S.par, R = S.rotm, hf = S.hf[b], ia = a * 3, ra = a * 9, j = b * 3, r = Q[a * 4], hl = Q[a * 4 + 1]; if (!hf) return;
  const ex = [0, 0], ey = [0, 0], ez = [0, 0], hh = [0, 0], ok = [false, false]; let best = Infinity, nx = 0, ny = 1, nz = 0, any = false;
  for (let k = 0; k < 2; k++) {
    const s = k === 0 ? -hl : hl; ex[k] = P[ia] + R[ra + 3] * s; ey[k] = P[ia + 1] + R[ra + 4] * s; ez[k] = P[ia + 2] + R[ra + 5] * s;
    if (!sampleHeightfield(hf, ex[k] - P[j], ez[k] - P[j + 2])) continue;
    ok[k] = true; hh[k] = _S.h; const d = _S.ny * (ey[k] - _S.h);
    if (d < r + m && d < best) { best = d; nx = _S.nx; ny = _S.ny; nz = _S.nz; any = true; }
  }
  if (!any) return;
  for (let k = 0; k < 2; k++) {
    if (!ok[k]) continue; const d = ny * (ey[k] - hh[k]); if (!(d < r + m)) continue; const kk = (r + d) * 0.5;
    add(o, ex[k] - nx * kk, ey[k] - ny * kk, ez[k] - nz * kk, r - d, k);
  }
  if (o.count > 0) setN(o, -nx, -ny, -nz);
}

/** 箱(a: AABB/OBB) × 高さ場(b): 8 つの角で判定（最大 4 点へ縮約される）。大きな箱が尖った山をまたぐ場合は角の間を拾えない（既知の制限）。 */
export function boxHeightfield(S, a, b, o, m, add, setN) {
  const P = S.pos, Q = S.par, R = S.rotm, hf = S.hf[b], ia = a * 3, ra = a * 9, qa = a * 4, j = b * 3; if (!hf) return;
  const hx = Q[qa], hy = Q[qa + 1], hz = Q[qa + 2]; let deepest = Infinity, nx = 0, ny = 1, nz = 0, any = false;
  const cx = [0, 0, 0, 0, 0, 0, 0, 0], cy = [0, 0, 0, 0, 0, 0, 0, 0], cz = [0, 0, 0, 0, 0, 0, 0, 0], ok = [false, false, false, false, false, false, false, false], hh = [0, 0, 0, 0, 0, 0, 0, 0];
  for (let k = 0; k < 8; k++) {
    const sx = (k & 1 ? hx : -hx), sy = (k & 2 ? hy : -hy), sz = (k & 4 ? hz : -hz);
    const x = P[ia] + R[ra] * sx + R[ra + 3] * sy + R[ra + 6] * sz, y = P[ia + 1] + R[ra + 1] * sx + R[ra + 4] * sy + R[ra + 7] * sz, z = P[ia + 2] + R[ra + 2] * sx + R[ra + 5] * sy + R[ra + 8] * sz;
    cx[k] = x; cy[k] = y; cz[k] = z;
    if (!sampleHeightfield(hf, x - P[j], z - P[j + 2])) continue;
    const d = _S.ny * (y - _S.h); hh[k] = _S.h; ok[k] = true;
    if (d < m && d < deepest) { deepest = d; nx = _S.nx; ny = _S.ny; nz = _S.nz; any = true; }
  }
  if (!any) return;
  for (let k = 0; k < 8; k++) {
    if (!ok[k]) continue; const depth = ny * (hh[k] - cy[k]); // 共通法線（最も深い角の面）で測った深さ
    if (depth > -m) { const hd = depth * 0.5; add(o, cx[k] + nx * hd, cy[k] + ny * hd, cz[k] + nz * hd, depth, k); }
  }
  if (o.count > 0) setN(o, -nx, -ny, -nz);
}
