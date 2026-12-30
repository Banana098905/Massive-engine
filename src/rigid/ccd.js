/*
 * 凸形状CCD（連続衝突判定）の本物化（2026-12-30）。
 *
 * 従来の RigidBodyWorld CCD は「中心の芯球」（箱=最小半辺、カプセル=半径）を掃引する近似で、
 * 細長い箱・カプセルが端から高速で当たると、芯球が触れる前に端が薄い壁を突き抜けていた
 * （FEATURE_MATRIX: CCD PARTIAL 芯球近似）。回転による角の掃引も見ていなかった。
 *
 * ここでは形状そのまま（球/箱/カプセル）の凸形状として扱う:
 *   - convexDistance: GJK 距離アルゴリズム（Minkowski 差の単体への最近点。部分集合列挙で
 *     最近特徴と重心座標を求める決定的な実装）。分離距離・法線・証拠点を返す。
 *   - sweepConvex: 保守的前進法（Conservative Advancement）。距離 ÷ 最大接近速度ぶんだけ
 *     時刻を進めるので、接触時刻 TOI を飛び越えない。並進と回転（クォータニオン補間）の
 *     両方を含み、相手の運動も相対運動として扱う。
 *   - sweepConvexPlane: 無限平面相手（支持半径による距離オラクル）。
 * 高さ場相手は従来の芯球掃引へフォールバックする（world.js 側。制限として明記）。
 * 既定は従来どおり芯球（RigidBodyWorld オプション ccdShape:'core'）。'convex' で有効化。
 */

export const CCD_STATUS = Object.freeze({
  core: 'PARTIAL',    // 従来: 芯球近似。細長い形状の端・回転する角はすり抜け得る
  convex: 'PARTIAL',  // 形状そのままのGJK+保守的前進（球/箱/カプセル/平面）。高さ場は芯球へ戻る
  note: 'ccdShape 既定 core（従来同一）。convex は TOI で止める方式で、残り時間の滑り/反発は次ステップの接触ソルバーが解く'
});

/** 凸形状記述子。kind: 'sphere' | 'box' | 'capsule'。boundingRadius は中心から最遠点までの距離。 */
export function sphereShape(radius) {
  const r = Math.max(0, radius || 0);
  return { kind: 'sphere', radius: r, boundingRadius: r, coreRadius: r };
}
export function boxShape(halfExtents) {
  const h = [Math.abs(halfExtents[0]), Math.abs(halfExtents[1]), Math.abs(halfExtents[2])];
  return { kind: 'box', halfExtents: h, boundingRadius: Math.hypot(h[0], h[1], h[2]), coreRadius: Math.min(h[0], h[1], h[2]) };
}
export function capsuleShape(radius, halfLength) {
  const r = Math.max(0, radius || 0), hl = Math.max(0, halfLength || 0);
  return { kind: 'capsule', radius: r, halfLength: hl, boundingRadius: hl + r, coreRadius: r };
}

/* クォータニオン (x,y,z,w) でベクトルを回す / 逆回転。 */
function rotQ(q, x, y, z, out) {
  const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
  const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  out[0] = x + qw * tx + (qy * tz - qz * ty);
  out[1] = y + qw * ty + (qz * tx - qx * tz);
  out[2] = z + qw * tz + (qx * ty - qy * tx);
  return out;
}
const _l = [0, 0, 0], _w = [0, 0, 0];

/** 形状の支持点: 方向 dir（単位でなくてよい）へ最も遠い表面点（ワールド座標）を out へ。 */
export function supportPoint(shape, position, quat, dir, out = [0, 0, 0]) {
  const dl = Math.hypot(dir[0], dir[1], dir[2]);
  if (!(dl > 1e-18)) { out[0] = position[0]; out[1] = position[1]; out[2] = position[2]; return out; }
  const ux = dir[0] / dl, uy = dir[1] / dl, uz = dir[2] / dl;
  if (shape.kind === 'sphere') {
    out[0] = position[0] + ux * shape.radius; out[1] = position[1] + uy * shape.radius; out[2] = position[2] + uz * shape.radius;
    return out;
  }
  if (shape.kind === 'capsule') {
    rotQ(quat, 0, 1, 0, _w); // 軸（ローカルY）のワールド向き
    const s = (ux * _w[0] + uy * _w[1] + uz * _w[2]) < 0 ? -shape.halfLength : shape.halfLength;
    out[0] = position[0] + _w[0] * s + ux * shape.radius;
    out[1] = position[1] + _w[1] * s + uy * shape.radius;
    out[2] = position[2] + _w[2] * s + uz * shape.radius;
    return out;
  }
  // box: 方向をローカルへ回し、符号で角を選び、ワールドへ戻す
  rotQ([ -quat[0], -quat[1], -quat[2], quat[3] ], ux, uy, uz, _l);
  const h = shape.halfExtents;
  rotQ(quat, (_l[0] < 0 ? -h[0] : h[0]), (_l[1] < 0 ? -h[1] : h[1]), (_l[2] < 0 ? -h[2] : h[2]), _w);
  out[0] = position[0] + _w[0]; out[1] = position[1] + _w[1]; out[2] = position[2] + _w[2];
  return out;
}

/** 中心から方向 dir への支持半径（平面距離用）: max (p-center)·dir̂。 */
export function supportRadius(shape, quat, dir) {
  const dl = Math.hypot(dir[0], dir[1], dir[2]) || 1;
  const ux = dir[0] / dl, uy = dir[1] / dl, uz = dir[2] / dl;
  if (shape.kind === 'sphere') return shape.radius;
  if (shape.kind === 'capsule') {
    rotQ(quat, 0, 1, 0, _w);
    return Math.abs(ux * _w[0] + uy * _w[1] + uz * _w[2]) * shape.halfLength + shape.radius;
  }
  rotQ([-quat[0], -quat[1], -quat[2], quat[3]], ux, uy, uz, _l);
  const h = shape.halfExtents;
  return Math.abs(_l[0]) * h[0] + Math.abs(_l[1]) * h[1] + Math.abs(_l[2]) * h[2];
}

/* ------------------------------------------------ GJK 距離 */
/*
 * Minkowski 差 C = A - B の単体（最大4点）について、原点への最近点を
 * 全部分集合（点/線分/三角形/四面体）の列挙で求める。単体が小さいので
 * Voronoi 領域判定より単純で、決定的に同じ答えになる。
 * 各単体点は { p: C上の点, a: A上の証拠点, b: B上の証拠点 }。
 */
function closestOnSegment(p0, p1, out) { // 原点への最近点。out: {q:[3], w:[w0,w1], d2}
  const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
  const a = dx * dx + dy * dy + dz * dz;
  let t = a > 1e-30 ? -(p0[0] * dx + p0[1] * dy + p0[2] * dz) / a : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  out.q[0] = p0[0] + dx * t; out.q[1] = p0[1] + dy * t; out.q[2] = p0[2] + dz * t;
  out.w[0] = 1 - t; out.w[1] = t;
  out.d2 = out.q[0] * out.q[0] + out.q[1] * out.q[1] + out.q[2] * out.q[2];
  return out;
}
function closestOnTriangle(p0, p1, p2, out) {
  // 平面への射影の重心座標。内側ならそれ、外側なら辺の最近点（呼び出し側の線分列挙が拾うので内側判定だけ返す）
  const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
  const d00 = e1[0] * e1[0] + e1[1] * e1[1] + e1[2] * e1[2];
  const d01 = e1[0] * e2[0] + e1[1] * e2[1] + e1[2] * e2[2];
  const d11 = e2[0] * e2[0] + e2[1] * e2[1] + e2[2] * e2[2];
  const d20 = -(p0[0] * e1[0] + p0[1] * e1[1] + p0[2] * e1[2]);
  const d21 = -(p0[0] * e2[0] + p0[1] * e2[1] + p0[2] * e2[2]);
  const den = d00 * d11 - d01 * d01;
  if (Math.abs(den) < 1e-30) return null;
  const v = (d11 * d20 - d01 * d21) / den, w = (d00 * d21 - d01 * d20) / den, u = 1 - v - w;
  if (u < -1e-12 || v < -1e-12 || w < -1e-12) return null;
  out.q[0] = u * p0[0] + v * p1[0] + w * p2[0];
  out.q[1] = u * p0[1] + v * p1[1] + w * p2[1];
  out.q[2] = u * p0[2] + v * p1[2] + w * p2[2];
  out.w[0] = u; out.w[1] = v; out.w[2] = w;
  out.d2 = out.q[0] * out.q[0] + out.q[1] * out.q[1] + out.q[2] * out.q[2];
  return out;
}
function originInTetra(p, out) { // 原点が四面体内なら重心座標を返す
  const [p0, p1, p2, p3] = p;
  const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
  const e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
  const e3 = [p3[0] - p0[0], p3[1] - p0[1], p3[2] - p0[2]];
  const det = e1[0] * (e2[1] * e3[2] - e2[2] * e3[1]) - e1[1] * (e2[0] * e3[2] - e2[2] * e3[0]) + e1[2] * (e2[0] * e3[1] - e2[1] * e3[0]);
  if (Math.abs(det) < 1e-30) return null;
  const r = [-p0[0], -p0[1], -p0[2]];
  const cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const c23 = cr(e2, e3), c31 = cr(e3, e1), c12 = cr(e1, e2);
  const v = (r[0] * c23[0] + r[1] * c23[1] + r[2] * c23[2]) / det;
  const w = (r[0] * c31[0] + r[1] * c31[1] + r[2] * c31[2]) / det;
  const u = (r[0] * c12[0] + r[1] * c12[1] + r[2] * c12[2]) / det;
  const w0 = 1 - v - w - u;
  if (w0 < -1e-12 || v < -1e-12 || w < -1e-12 || u < -1e-12) return null;
  out.q[0] = out.q[1] = out.q[2] = 0;
  out.w[0] = w0; out.w[1] = v; out.w[2] = w; out.w[3] = u;
  out.d2 = 0;
  return out;
}

/** 単体（点の配列）から原点への最近点と、その部分集合・重心座標。 */
function closestOnSimplex(simplex) {
  const n = simplex.length;
  let best = null;
  const consider = (idx, res) => {
    if (!res) return;
    if (!best || res.d2 < best.d2 - 1e-30) best = { idx: idx.slice(), q: res.q.slice(), w: res.w.slice(0, idx.length), d2: res.d2 };
  };
  const tmp = { q: [0, 0, 0], w: [0, 0, 0, 0], d2: 0 };
  for (let i = 0; i < n; i++) {
    const p = simplex[i].p;
    consider([i], { q: p, w: [1], d2: p[0] * p[0] + p[1] * p[1] + p[2] * p[2] });
  }
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++)
    consider([i, j], closestOnSegment(simplex[i].p, simplex[j].p, tmp));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) for (let k = j + 1; k < n; k++)
    consider([i, j, k], closestOnTriangle(simplex[i].p, simplex[j].p, simplex[k].p, tmp));
  if (n === 4) consider([0, 1, 2, 3], originInTetra(simplex.map(s => s.p), tmp));
  return best;
}

/**
 * 2つの凸形状の分離距離（GJK）。重なっていれば distance 0 / intersect true。
 * out: { distance, normal:[3]（B→A）, pointA:[3], pointB:[3], intersect, iterations }
 * normal は分離方向（A を normal へ動かすと離れる）。
 */
export function convexDistance(shapeA, posA, quatA, shapeB, posB, quatB, out = {}) {
  const wa = [0, 0, 0], wb = [0, 0, 0];
  const support = dir => {
    supportPoint(shapeA, posA, quatA, dir, wa);
    supportPoint(shapeB, posB, quatB, [-dir[0], -dir[1], -dir[2]], wb);
    return { p: [wa[0] - wb[0], wa[1] - wb[1], wa[2] - wb[2]], a: wa.slice(), b: wb.slice() };
  };
  let dir = [posA[0] - posB[0], posA[1] - posB[1], posA[2] - posB[2]];
  if (Math.hypot(dir[0], dir[1], dir[2]) < 1e-12) dir = [1, 0, 0];
  let simplex = [support(dir)];
  let closest = null, iterations = 0;
  for (; iterations < 64; iterations++) {
    closest = closestOnSimplex(simplex);
    const dist = Math.sqrt(closest.d2);
    if (dist < 1e-12) break; // 原点を含む = 交差/接触
    dir = [-closest.q[0], -closest.q[1], -closest.q[2]];
    const w = support(dir);
    // 下限: 支持平面 q·x >= q·w から距離 >= q·w/|q|。上限（現在の距離）と一致したら収束
    const lower = (closest.q[0] * w.p[0] + closest.q[1] * w.p[1] + closest.q[2] * w.p[2]) / dist;
    // 単体を最近特徴へ縮小してから新点を追加
    simplex = closest.idx.map(i => simplex[i]);
    closest = { idx: simplex.map((_, i) => i), q: closest.q, w: closest.w, d2: closest.d2 };
    if (dist - lower < 1e-10 * (1 + dist)) break;
    let dup = false;
    for (const s of simplex) {
      const dx = s.p[0] - w.p[0], dy = s.p[1] - w.p[1], dz = s.p[2] - w.p[2];
      if (dx * dx + dy * dy + dz * dz < 1e-24) { dup = true; break; }
    }
    if (dup) break;
    simplex.push(w);
  }
  const dist = Math.sqrt(closest.d2);
  const pa = [0, 0, 0], pb = [0, 0, 0];
  closest.idx.forEach((si, k) => {
    const wgt = closest.w[k], s = simplex[si];
    for (let c = 0; c < 3; c++) { pa[c] += wgt * s.a[c]; pb[c] += wgt * s.b[c]; }
  });
  out.distance = dist;
  out.intersect = dist < 1e-12;
  out.pointA = pa; out.pointB = pb;
  if (dist > 1e-12) out.normal = [closest.q[0] / dist, closest.q[1] / dist, closest.q[2] / dist];
  else {
    const dx = posA[0] - posB[0], dy = posA[1] - posB[1], dz = posA[2] - posB[2];
    const l = Math.hypot(dx, dy, dz);
    out.normal = l > 1e-12 ? [dx / l, dy / l, dz / l] : [0, 1, 0];
  }
  out.iterations = iterations;
  return out;
}

/* ------------------------------------------------ 保守的前進法（TOI） */
function slerpQuat(q0, q1, t, out) {
  let bx = q1[0], by = q1[1], bz = q1[2], bw = q1[3];
  let d = q0[0] * bx + q0[1] * by + q0[2] * bz + q0[3] * bw;
  if (d < 0) { d = -d; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  let s0, s1;
  if (1 - d > 1e-9) { const om = Math.acos(Math.min(1, d)), so = Math.sin(om); s0 = Math.sin((1 - t) * om) / so; s1 = Math.sin(t * om) / so; }
  else { s0 = 1 - t; s1 = t; }
  out[0] = s0 * q0[0] + s1 * bx; out[1] = s0 * q0[1] + s1 * by; out[2] = s0 * q0[2] + s1 * bz; out[3] = s0 * q0[3] + s1 * bw;
  const l = Math.hypot(out[0], out[1], out[2], out[3]) || 1;
  out[0] /= l; out[1] /= l; out[2] /= l; out[3] /= l;
  return out;
}
function quatAngle(q0, q1) {
  const d = Math.abs(q0[0] * q1[0] + q0[1] * q1[1] + q0[2] * q1[2] + q0[3] * q1[3]);
  return 2 * Math.acos(Math.min(1, d));
}
const lerp3 = (a, b, t, out) => { out[0] = a[0] + (b[0] - a[0]) * t; out[1] = a[1] + (b[1] - a[1]) * t; out[2] = a[2] + (b[2] - a[2]) * t; return out; };

/**
 * 形状Aが姿勢0→姿勢1、形状Bが姿勢0→姿勢1 へ動く間に最初に触れる時刻 toi∈[0,1]。
 * 当たれば true で out { toi, normal（B→A）, point（接触点）, iterations, converged }。
 * 保守的前進法: 前進量 = 距離 / 最大接近速度（並進相対速度 + 回転による表面速度の上限）なので
 * TOI を飛び越えない。初期状態で重なっていれば toi=0。
 */
export function sweepConvex(shapeA, posA0, quatA0, posA1, quatA1, shapeB, posB0, quatB0, posB1, quatB1, out = {}, { maxIterations = 48, epsilon = 1e-7 } = {}) {
  const relVx = (posA1[0] - posA0[0]) - (posB1[0] - posB0[0]);
  const relVy = (posA1[1] - posA0[1]) - (posB1[1] - posB0[1]);
  const relVz = (posA1[2] - posA0[2]) - (posB1[2] - posB0[2]);
  const speed = Math.hypot(relVx, relVy, relVz)
    + quatAngle(quatA0, quatA1) * shapeA.boundingRadius
    + quatAngle(quatB0, quatB1) * shapeB.boundingRadius;
  const pa = [0, 0, 0], pb = [0, 0, 0], qa = [0, 0, 0, 1], qb = [0, 0, 0, 1];
  const distOut = {};
  const evalAt = t => {
    lerp3(posA0, posA1, t, pa); lerp3(posB0, posB1, t, pb);
    slerpQuat(quatA0, quatA1, t, qa); slerpQuat(quatB0, quatB1, t, qb);
    return convexDistance(shapeA, pa, qa, shapeB, pb, qb, distOut);
  };
  let t = 0, d = evalAt(0), iterations = 0;
  const finish = (hit, converged) => {
    out.toi = t; out.normal = d.normal.slice();
    out.point = [(d.pointA[0] + d.pointB[0]) / 2, (d.pointA[1] + d.pointB[1]) / 2, (d.pointA[2] + d.pointB[2]) / 2];
    out.iterations = iterations; out.converged = converged;
    return hit;
  };
  if (d.distance <= epsilon) return finish(true, true);
  if (!(speed > 1e-15)) return finish(false, true);
  for (; iterations < maxIterations; iterations++) {
    const advance = d.distance / speed;
    if (t + advance > 1) {
      t = 1; d = evalAt(1);
      return finish(d.distance <= epsilon, true);
    }
    t += advance;
    d = evalAt(t);
    if (d.distance <= epsilon) return finish(true, true);
  }
  // 収束しない（ほぼ接線で擦る等）: すり抜けより誤検出を選んで当たり扱い（従来 sweepSphere と同じ方針）
  return finish(true, false);
}

/**
 * 形状A（姿勢0→1）と無限平面（normal·x = offset、normal側が外）の TOI。
 * 距離 = normal·pos - offset - 支持半径(-normal)。out.normal は平面法線。
 */
export function sweepConvexPlane(shapeA, posA0, quatA0, posA1, quatA1, planeNormal, planeOffset, out = {}, { maxIterations = 48, epsilon = 1e-7 } = {}) {
  const n = planeNormal, nl = Math.hypot(n[0], n[1], n[2]) || 1;
  const nx = n[0] / nl, ny = n[1] / nl, nz = n[2] / nl, off = planeOffset / nl;
  const speed = Math.hypot(posA1[0] - posA0[0], posA1[1] - posA0[1], posA1[2] - posA0[2])
    + quatAngle(quatA0, quatA1) * shapeA.boundingRadius;
  const pa = [0, 0, 0], qa = [0, 0, 0, 1];
  const distAt = t => {
    lerp3(posA0, posA1, t, pa); slerpQuat(quatA0, quatA1, t, qa);
    return nx * pa[0] + ny * pa[1] + nz * pa[2] - off - supportRadius(shapeA, qa, [-nx, -ny, -nz]);
  };
  let t = 0, d = distAt(0), iterations = 0;
  const finish = (hit, converged) => {
    lerp3(posA0, posA1, t, pa); slerpQuat(quatA0, quatA1, t, qa);
    supportPoint(shapeA, pa, qa, [-nx, -ny, -nz], _w);
    out.toi = t; out.normal = [nx, ny, nz]; out.point = _w.slice();
    out.iterations = iterations; out.converged = converged;
    return hit;
  };
  if (d <= epsilon) return finish(true, true);
  if (!(speed > 1e-15)) return finish(false, true);
  for (; iterations < maxIterations; iterations++) {
    const advance = d / speed;
    if (t + advance > 1) { t = 1; d = distAt(1); return finish(d <= epsilon, true); }
    t += advance; d = distAt(t);
    if (d <= epsilon) return finish(true, true);
  }
  return finish(true, false);
}
