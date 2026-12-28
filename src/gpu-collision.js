/*
 * GPU Rigid Body の Collision / Constraint Solver（P5-B）。
 *
 * 状態レイアウトは src/gpu-physics.js の 192 B/body（48 floats）と同一。
 * 衝突判定・応答・拘束は **CPU** で実行し、GPU 積分と組み合わせる Hybrid 方式。
 * GPU 上で衝突を解いたとは報告しない（P5-C 以降の範囲）。
 *
 *   const solver = new GPUCollisionSolver({ restitution: 0.3, friction: 0.5 });
 *   const stats = solver.solve(state, bodyCount, dt);
 *
 * Shape: 0 = sphere, 1 = AABB box。Plane は groundY の地面。
 */

import { now } from './util.js';

const FLOATS = 48;
const O = { position: 0, orientation: 4, velocity: 8, angularVelocity: 12, force: 16, torque: 20, inertia: 24, id: 28, aabbMin: 32, aabbMax: 36, half: 44 };
export const SHAPE_SPHERE = 0, SHAPE_BOX = 1;

const readVec3 = (s, o) => [s[o], s[o + 1], s[o + 2]];
export const BROADPHASE_MODES = Object.freeze(['auto', 'sap', 'hash', 'bvh']);
export const PAIR_ID_BASE = 0x1000000; // 16,777,216 bodies まで数値キーで一意
export function pairKey(a, b) { return a < b ? a * PAIR_ID_BASE + b : b * PAIR_ID_BASE + a; }
/** Layer / Mask / Static-Static のフィルタ。 */
export function canCollide(a, b) {
  if (!a || !b) return false;
  if (a.invMass === 0 && b.invMass === 0) return false;
  if ((a.layer & b.mask) === 0 || (b.layer & a.mask) === 0) return false;
  return true;
}
const aabbOverlap = (a, b) => a.min[0] <= b.max[0] && a.max[0] >= b.min[0] && a.min[1] <= b.max[1] && a.max[1] >= b.min[1] && a.min[2] <= b.max[2] && a.max[2] >= b.min[2];

function sapPairs(infos) {
  const order = infos.slice().sort((a, b) => a.min[0] - b.min[0]), out = [];
  for (let i = 0; i < order.length; i++) {
    const a = order[i];
    for (let j = i + 1; j < order.length; j++) {
      const b = order[j];
      if (b.min[0] > a.max[0]) break;
      if (aabbOverlap(a, b)) out.push(Math.min(a.i, b.i), Math.max(a.i, b.i));
    }
  }
  return { pairs: out, cells: 0, nodes: 0 };
}

function hashPairs(infos, cellSize) {
  let avg = 0; for (const b of infos) { const h = b.half || [(b.max[0] - b.min[0]) / 2, (b.max[1] - b.min[1]) / 2, (b.max[2] - b.min[2]) / 2]; avg += Math.max(h[0], h[1], h[2]); } avg = infos.length ? avg / infos.length : 0.5;
  const cs = cellSize > 0 ? cellSize : Math.max(0.25, avg * 2);
  const cells = new Map(), oversized = [];
  let inserts = 0;
  for (const b of infos) {
    const x0 = Math.floor(b.min[0] / cs), y0 = Math.floor(b.min[1] / cs), z0 = Math.floor(b.min[2] / cs);
    const x1 = Math.floor(b.max[0] / cs), y1 = Math.floor(b.max[1] / cs), z1 = Math.floor(b.max[2] / cs);
    const n = (x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1);
    if (n > 64) { oversized.push(b); continue; }
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
      const key = ((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) >>> 0;
      let arr = cells.get(key); if (!arr) cells.set(key, arr = []);
      arr.push(b); inserts++;
    }
  }
  const out = [];
  for (const arr of cells.values()) for (let i = 0; i < arr.length; i++) for (let j = i + 1; j < arr.length; j++) if (aabbOverlap(arr[i], arr[j])) out.push(Math.min(arr[i].i, arr[j].i), Math.max(arr[i].i, arr[j].i));
  for (const a of oversized) for (const b of infos) if (a !== b && aabbOverlap(a, b)) out.push(Math.min(a.i, b.i), Math.max(a.i, b.i));
  return { pairs: out, cells: cells.size, nodes: 0, inserts };
}

function bvhPairs(infos) {
  if (!infos.length) return { pairs: [], cells: 0, nodes: 0 };
  const build = indices => {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const i of indices) { const b = infos[i]; for (let k = 0; k < 3; k++) { if (b.min[k] < min[k]) min[k] = b.min[k]; if (b.max[k] > max[k]) max[k] = b.max[k]; } }
    const node = { min, max, items: null, left: null, right: null };
    if (indices.length <= 4) { node.items = indices.slice(); return node; }
    const ext = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    const axis = ext[0] >= ext[1] && ext[0] >= ext[2] ? 0 : ext[1] >= ext[2] ? 1 : 2;
    indices.sort((a, b) => ((infos[a].min[axis] + infos[a].max[axis]) - (infos[b].min[axis] + infos[b].max[axis])));
    const mid = indices.length >> 1;
    node.left = build(indices.slice(0, mid)); node.right = build(indices.slice(mid));
    return node;
  };
  const root = build(infos.map((_, i) => i));
  let nodes = 0; const count = n => { nodes++; if (n.left) { count(n.left); count(n.right); } }; count(root);
  const out = [];
  const aabbNodeOverlap = (b, n) => b.min[0] <= n.max[0] && b.max[0] >= n.min[0] && b.min[1] <= n.max[1] && b.max[1] >= n.min[1] && b.min[2] <= n.max[2] && b.max[2] >= n.min[2];
  const query = (node, b) => {
    if (!aabbNodeOverlap(b, node)) return;
    if (node.items) { for (const j of node.items) { const other = infos[j]; if (other.i === b.i) continue; if (aabbOverlap(b, other)) out.push(Math.min(b.i, other.i), Math.max(b.i, other.i)); } return; }
    query(node.left, b); query(node.right, b);
  };
  for (const b of infos) query(root, b);
  return { pairs: out, cells: 0, nodes };
}

/** Broad Phase を実行し、重複の無い body index ペアを返す。 */
export function broadphasePairs(infos, mode = 'auto', { cellSize = 0 } = {}) {
  const t0 = now();
  const chosen = mode === 'auto' ? (infos.length < 256 ? 'sap' : 'hash') : mode;
  if (!BROADPHASE_MODES.includes(chosen) || chosen === 'auto') throw new RangeError('broadphasePairs: 未知の方式 ' + mode);
  const r = chosen === 'sap' ? sapPairs(infos) : chosen === 'hash' ? hashPairs(infos, cellSize) : bvhPairs(infos);
  const seen = new Set(), out = [];
  for (let k = 0; k < r.pairs.length; k += 2) { const key = pairKey(r.pairs[k], r.pairs[k + 1]); if (seen.has(key)) continue; seen.add(key); out.push(r.pairs[k], r.pairs[k + 1]); }
  return { pairs: Uint32Array.from(out), stats: { mode: chosen, pairs: out.length / 2, rawPairs: r.pairs.length / 2, cells: r.cells || 0, nodes: r.nodes || 0, ms: now() - t0 } };
}

const writeVec3 = (s, o, v) => { s[o] = v[0]; s[o + 1] = v[1]; s[o + 2] = v[2]; };

/** 1 body の AABB と形状情報を読む（box は halfExtents、sphere は radius）。 */
function bodyInfo(state, i, u) {
  const o = i * FLOATS;
  if (u[o + 30] === 0) return null;
  const shape = u[o + 29] || 0;
  const pos = readVec3(state, o + O.position);
  const radius = state[o + O.position + 3];
  const half = shape === SHAPE_BOX ? [Math.max(1e-4, state[o + O.half]), Math.max(1e-4, state[o + O.half + 1]), Math.max(1e-4, state[o + O.half + 2])] : [radius, radius, radius];
  const invMass = state[o + O.force + 3];
  const layer = u[o + 31], mask = u[o + 47], trigger = (u[o + 27] & 1) !== 0;
  return { i, o, shape, pos, radius, half, invMass, layer, mask, trigger, min: [pos[0] - half[0], pos[1] - half[1], pos[2] - half[2]], max: [pos[0] + half[0], pos[1] + half[1], pos[2] + half[2]] };
}

/**
 * Broad Phase（Sweep and Prune）+ Narrow Phase + 接触応答。
 * 線形速度のみの Impulse 応答（角速度への Impulse は P5-B では未実装）。
 */
export class GPUCollisionSolver {
  constructor({ restitution = 0.3, friction = 0.5, iterations = 4, slop = 0.01, correction = 0.6, groundY = null } = {}) {
    this.restitution = restitution; this.friction = friction; this.iterations = Math.max(1, iterations | 0);
    this.slop = slop; this.correction = correction; this.groundY = groundY;
    this.stats = { pairs: 0, contacts: 0, iterations: this.iterations, maxPenetration: 0 };
  }
  /**
   * state をその場で更新する。
   * options: { broadphase: 'auto'|'sap'|'hash'|'bvh', cellSize, groundY, restitution, friction,
   *            pairs: Uint32Array（GPU Broad Phase の結果を渡す場合） }
   */
  solve(state, bodyCount, dt, { broadphase = 'auto', cellSize = 0, groundY = this.groundY, restitution = this.restitution, friction = this.friction, pairs = null } = {}) {
    if (!(state instanceof Float32Array)) throw new TypeError('GPUCollisionSolver.solve: Float32Array が必要です。');
    if (!(dt > 0)) throw new RangeError('GPUCollisionSolver.solve: dt は正の数が必要です。');
    const t0 = now();
    const u = new Uint32Array(state.buffer, state.byteOffset, state.length);
    const infos = [], byId = [];
    for (let i = 0; i < bodyCount; i++) { const b = bodyInfo(state, i, u); byId[i] = b; if (b) infos.push(b); }
    let pairList, broadStats;
    if (pairs) {
      pairList = pairs;
      let n = 0; for (let k = 0; k < pairs.length; k += 2) if (byId[pairs[k]] && byId[pairs[k + 1]]) n++;
      broadStats = { mode: 'gpu', pairs: n };
    } else {
      const bp = broadphasePairs(infos, broadphase, { cellSize });
      pairList = bp.pairs; broadStats = bp.stats;
    }
    const broadphaseMs = now() - t0;
    const t1 = now();
    const contacts = [];
    for (let k = 0; k < pairList.length; k += 2) {
      const a = byId[pairList[k]], b = byId[pairList[k + 1]];
      if (!a || !b || !canCollide(a, b)) continue;
      const c = narrowphase(a, b);
      if (c) { c.key = pairKey(a.i, b.i); c.trigger = a.trigger || b.trigger; contacts.push(c); }
    }
    if (groundY !== null) for (const b of infos) {
      const pen = groundY - b.min[1];
      if (pen > 0) contacts.push({ a: b, b: null, nx: 0, ny: -1, nz: 0, pen, px: b.pos[0], py: groundY, pz: b.pos[2], key: pairKey(b.i, 0xFFFFFF), trigger: false });
    }
    const narrowphaseMs = now() - t1;
    let maxPen = 0;
    for (const c of contacts) if (c.pen > maxPen) maxPen = c.pen;
    const t2 = now();
    for (let it = 0; it < this.iterations; it++) for (const c of contacts) resolveContact(state, c, { restitution, friction, slop: this.slop, correction: this.correction });
    // 最終安全クランプ（plane を絶対に突き抜けさせない）
    if (groundY !== null) for (const b of infos) {
      const o = b.o, minY = groundY + b.half[1];
      if (state[o + 1] < minY) { state[o + 1] = minY; if (state[o + O.velocity + 1] < 0) state[o + O.velocity + 1] = -state[o + O.velocity + 1] * restitution; }
    }
    // AABB の再計算
    for (const b of infos) {
      const o = b.o;
      state[o + O.aabbMin] = state[o] - b.half[0]; state[o + O.aabbMin + 1] = state[o + 1] - b.half[1]; state[o + O.aabbMin + 2] = state[o + 2] - b.half[2];
      state[o + O.aabbMax] = state[o] + b.half[0]; state[o + O.aabbMax + 1] = state[o + 1] + b.half[1]; state[o + O.aabbMax + 2] = state[o + 2] + b.half[2];
    }
    const solveMs = now() - t2;
    this.lastContacts = contacts;
    this.stats = { ...broadStats, pairs: broadStats.pairs, contacts: contacts.length, iterations: this.iterations, maxPenetration: maxPen, broadphaseMs, narrowphaseMs, solveMs };
    return this.stats;
  }
}

function narrowphase(a, b) {
  if (a.shape === SHAPE_SPHERE && b.shape === SHAPE_SPHERE) {
    const dx = b.pos[0] - a.pos[0], dy = b.pos[1] - a.pos[1], dz = b.pos[2] - a.pos[2];
    const d2 = dx * dx + dy * dy + dz * dz, r = a.radius + b.radius;
    if (d2 >= r * r || d2 < 1e-12) return d2 < 1e-12 ? { a, b, nx: 1, ny: 0, nz: 0, pen: r, px: a.pos[0], py: a.pos[1], pz: a.pos[2] } : null;
    const d = Math.sqrt(d2);
    return { a, b, nx: dx / d, ny: dy / d, nz: dz / d, pen: r - d, px: (a.pos[0] * b.radius + b.pos[0] * a.radius) / r, py: (a.pos[1] * b.radius + b.pos[1] * a.radius) / r, pz: (a.pos[2] * b.radius + b.pos[2] * a.radius) / r };
  }
  if (a.shape === SHAPE_SPHERE || b.shape === SHAPE_SPHERE) {
    const sp = a.shape === SHAPE_SPHERE ? a : b, bx = a.shape === SHAPE_SPHERE ? b : a;
    const cx = Math.max(bx.min[0], Math.min(sp.pos[0], bx.max[0])), cy = Math.max(bx.min[1], Math.min(sp.pos[1], bx.max[1])), cz = Math.max(bx.min[2], Math.min(sp.pos[2], bx.max[2]));
    let dx = sp.pos[0] - cx, dy = sp.pos[1] - cy, dz = sp.pos[2] - cz;
    let d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > sp.radius * sp.radius) return null;
    let d = Math.sqrt(d2), nx, ny, nz;
    if (d > 1e-9) { nx = dx / d; ny = dy / d; nz = dz / d; }
    else { // 中心が箱の内側: 最も近い面
      const ox = Math.min(sp.pos[0] - bx.min[0], bx.max[0] - sp.pos[0]), oy = Math.min(sp.pos[1] - bx.min[1], bx.max[1] - sp.pos[1]), oz = Math.min(sp.pos[2] - bx.min[2], bx.max[2] - sp.pos[2]);
      if (ox <= oy && ox <= oz) { nx = sp.pos[0] < (bx.min[0] + bx.max[0]) / 2 ? -1 : 1; ny = 0; nz = 0; d = -ox; }
      else if (oy <= oz) { nx = 0; ny = sp.pos[1] < (bx.min[1] + bx.max[1]) / 2 ? -1 : 1; nz = 0; d = -oy; }
      else { nx = 0; ny = 0; nz = sp.pos[2] < (bx.min[2] + bx.max[2]) / 2 ? -1 : 1; d = -oz; }
    }
    return { a: sp, b: bx, nx, ny, nz, pen: sp.radius - d, px: cx, py: cy, pz: cz };
  }
  // Box-Box（AABB）
  const ox = Math.min(a.max[0], b.max[0]) - Math.max(a.min[0], b.min[0]);
  const oy = Math.min(a.max[1], b.max[1]) - Math.max(a.min[1], b.min[1]);
  const oz = Math.min(a.max[2], b.max[2]) - Math.max(a.min[2], b.min[2]);
  if (ox <= 0 || oy <= 0 || oz <= 0) return null;
  const acx = (a.min[0] + a.max[0]) / 2, acy = (a.min[1] + a.max[1]) / 2, acz = (a.min[2] + a.max[2]) / 2;
  const bcx = (b.min[0] + b.max[0]) / 2, bcy = (b.min[1] + b.max[1]) / 2, bcz = (b.min[2] + b.max[2]) / 2;
  let nx = 0, ny = 0, nz = 0, pen = ox;
  if (oy < pen) { pen = oy; } if (oz < pen) { pen = oz; }
  if (pen === ox) nx = bcx >= acx ? 1 : -1; else if (pen === oy) ny = bcy >= acy ? 1 : -1; else nz = bcz >= acz ? 1 : -1;
  return { a, b, nx, ny, nz, pen, px: (Math.max(a.min[0], b.min[0]) + Math.min(a.max[0], b.max[0])) / 2, py: (Math.max(a.min[1], b.min[1]) + Math.min(a.max[1], b.max[1])) / 2, pz: (Math.max(a.min[2], b.min[2]) + Math.min(a.max[2], b.max[2])) / 2 };
}

function resolveContact(state, c, { restitution, friction, slop, correction }) {
  if (c.trigger) return; // Trigger はイベントのみで応答しない
  const ia = c.a.i, ib = c.b ? c.b.i : -1;
  const oa = ia * FLOATS, ob = ib >= 0 ? ib * FLOATS : -1;
  const ima = state[oa + O.force + 3], imb = ob >= 0 ? state[ob + O.force + 3] : 0;
  const imSum = ima + imb;
  if (imSum <= 0) return;
  const vax = state[oa + O.velocity], vay = state[oa + O.velocity + 1], vaz = state[oa + O.velocity + 2];
  const vbx = ob >= 0 ? state[ob + O.velocity] : 0, vby = ob >= 0 ? state[ob + O.velocity + 1] : 0, vbz = ob >= 0 ? state[ob + O.velocity + 2] : 0;
  const rvx = vbx - vax, rvy = vby - vay, rvz = vbz - vaz;
  const vn = rvx * c.nx + rvy * c.ny + rvz * c.nz;
  if (vn < 0) {
    const e = vn < -1 ? restitution : 0;
    const j = -(1 + e) * vn / imSum;
    if (j > 0) {
      state[oa + O.velocity] -= c.nx * j * ima; state[oa + O.velocity + 1] -= c.ny * j * ima; state[oa + O.velocity + 2] -= c.nz * j * ima;
      if (ob >= 0) { state[ob + O.velocity] += c.nx * j * imb; state[ob + O.velocity + 1] += c.ny * j * imb; state[ob + O.velocity + 2] += c.nz * j * imb; }
      // Friction（Coulomb）
      const tx = rvx - vn * c.nx, ty = rvy - vn * c.ny, tz = rvz - vn * c.nz;
      const tl = Math.hypot(tx, ty, tz);
      if (tl > 1e-6) {
        const maxJt = friction * j;
        const jt = Math.max(-maxJt, Math.min(maxJt, -tl / imSum)); // 摩擦は相対運動と逆向き
        const ux = tx / tl, uy = ty / tl, uz = tz / tl;
        state[oa + O.velocity] -= ux * jt * ima; state[oa + O.velocity + 1] -= uy * jt * ima; state[oa + O.velocity + 2] -= uz * jt * ima;
        if (ob >= 0) { state[ob + O.velocity] += ux * jt * imb; state[ob + O.velocity + 1] += uy * jt * imb; state[ob + O.velocity + 2] += uz * jt * imb; }
      }
    }
  }
  // Positional correction
  const mag = Math.max(c.pen - slop, 0) * correction / imSum;
  state[oa] -= c.nx * mag * ima; state[oa + 1] -= c.ny * mag * ima; state[oa + 2] -= c.nz * mag * ima;
  if (ob >= 0) { state[ob] += c.nx * mag * imb; state[ob + 1] += c.ny * mag * imb; state[ob + 2] += c.nz * mag * imb; }
}

/* ================================================================ Constraints */
/**
 * CPU 拘束ソルバ（Distance / Fixed / Hinge）。
 * GPU ソルバは未実装。ヒンジは点拘束 + 軸周りの相対角の近似クランプ。
 */
export class GPUConstraintSystem {
  constructor() { this.constraints = []; this._next = 1; this.iterations = 4; this.stats = { solved: 0, constraints: 0 }; }
  addDistance(a, b, distance, { stiffness = 1 } = {}) { const c = { id: this._next++, type: 'distance', a, b, distance, stiffness, enabled: true }; this.constraints.push(c); return c.id; }
  addFixed(a, b) { const c = { id: this._next++, type: 'fixed', a, b, enabled: true }; this.constraints.push(c); return c.id; }
  addHinge(a, b, { axis = [0, 1, 0], lower = -Math.PI, upper = Math.PI } = {}) { const c = { id: this._next++, type: 'hinge', a, b, axis: Array.from(axis), lower, upper, enabled: true }; this.constraints.push(c); return c.id; }
  remove(id) { const i = this.constraints.findIndex(c => c.id === id); if (i < 0) return false; this.constraints.splice(i, 1); return true; }
  clear() { this.constraints.length = 0; return this; }
  solve(state, bodyCount, dt) {
    const u = new Uint32Array(state.buffer, state.byteOffset, state.length);
    const valid = id => Number.isInteger(id) && id >= 0 && id < bodyCount && u[id * FLOATS + 30] === 1;
    let solved = 0;
    for (let it = 0; it < this.iterations; it++) for (const c of this.constraints) {
      if (!c.enabled || !valid(c.a) || !valid(c.b)) continue;
      const oa = c.a * FLOATS, ob = c.b * FLOATS;
      const ima = state[oa + O.force + 3], imb = state[ob + O.force + 3], sum = ima + imb;
      if (sum <= 0) continue;
      let dx = state[ob] - state[oa], dy = state[ob + 1] - state[oa + 1], dz = state[ob + 2] - state[oa + 2];
      const dist = Math.hypot(dx, dy, dz) || 1e-9;
      let target = 0, k = 1;
      if (c.type === 'distance') { target = c.distance; k = c.stiffness; }
      const err = (dist - target) * k;
      const nx = dx / dist, ny = dy / dist, nz = dz / dist;
      const mag = err / sum;
      state[oa] += nx * mag * ima; state[oa + 1] += ny * mag * ima; state[oa + 2] += nz * mag * ima;
      state[ob] -= nx * mag * imb; state[ob + 1] -= ny * mag * imb; state[ob + 2] -= nz * mag * imb;
      if (c.type === 'distance') {
        const rv = (state[ob + O.velocity] - state[oa + O.velocity]) * nx + (state[ob + O.velocity + 1] - state[oa + O.velocity + 1]) * ny + (state[ob + O.velocity + 2] - state[oa + O.velocity + 2]) * nz;
        const j = rv / sum;
        state[oa + O.velocity] += nx * j * ima; state[oa + O.velocity + 1] += ny * j * ima; state[oa + O.velocity + 2] += nz * j * ima;
        state[ob + O.velocity] -= nx * j * imb; state[ob + O.velocity + 1] -= ny * j * imb; state[ob + O.velocity + 2] -= nz * j * imb;
      } else if (c.type === 'fixed') {
        const av = [state[oa + O.velocity], state[oa + O.velocity + 1], state[oa + O.velocity + 2]], bv = [state[ob + O.velocity], state[ob + O.velocity + 1], state[ob + O.velocity + 2]];
        const avg = [0, 1, 2].map(i => (av[i] * ima + bv[i] * imb) / sum);
        for (let i = 0; i < 3; i++) { state[oa + O.velocity + i] = avg[i]; state[ob + O.velocity + i] = avg[i]; }
        // 姿勢を近づける（近似）
        for (let i = 4; i < 8; i++) state[ob + i] = state[oa + i];
      } else if (c.type === 'hinge') {
        // 軸周りの相対角をクランプする近似ヒンジ（他の 2 軸は捨てる）
        const qa = [state[oa + 4], state[oa + 5], state[oa + 6], state[oa + 7]], qb = [state[ob + 4], state[ob + 5], state[ob + 6], state[ob + 7]];
        const rel = quatMul(quatConj(qa), qb);
        const axis = c.axis, an = Math.hypot(axis[0], axis[1], axis[2]) || 1;
        const ax = axis[0] / an, ay = axis[1] / an, az = axis[2] / an;
        const signed = rel[0] * ax + rel[1] * ay + rel[2] * az;
        const angle = 2 * Math.atan2(signed, Math.max(-1, Math.min(1, rel[3])));
        const clamped = Math.max(c.lower, Math.min(c.upper, angle));
        if (Math.abs(clamped - angle) > 1e-6) {
          const sn = Math.sin(clamped / 2), cs = Math.cos(clamped / 2);
          const nb = quatMul(qa, [ax * sn, ay * sn, az * sn, cs]);
          for (let i = 0; i < 4; i++) state[ob + 4 + i] = nb[i];
        }
      }
      solved++;
    }
    this.stats = { solved: solved / Math.max(1, this.iterations), constraints: this.constraints.length };
    return this.stats;
  }
  dispose() { this.constraints.length = 0; return true; }
}
const quatMul = (a, b) => [a[3] * b[0] + b[3] * a[0] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] + b[3] * a[1] + a[2] * b[0] - a[0] * b[2], a[3] * b[2] + b[3] * a[2] + a[0] * b[1] - a[1] * b[0], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const quatConj = q => [-q[0], -q[1], -q[2], q[3]];

/* ================================================================ GPU Broad Phase */
import { gpuBroadphaseShader } from './gpu-broadphase-shaders.js';

const GU = () => (typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage : {});

/**
 * WebGPU Compute の Spatial Hash Broad Phase。
 * 出力は候補ペア（body index の u32×2）で、Narrow Phase / Solver は CPU が行う。
 * GPU Narrow Phase は P5-C では未実装。
 */
export class GPUComputeBroadphase {
  constructor(backend, stateBuffer, { maxBodies = 1024, bucketCount = 4096, bucketCapacity = 32, maxPairs = 65536, cellSize = 2, maxCellsPerBody = 16, maxCoord = 512, workgroupSize = 64, label = 'gpu-broadphase' } = {}) {
    if (!backend || !backend.device) throw new TypeError('GPUComputeBroadphase: WebGPU バックエンドが必要です。');
    if (!stateBuffer) throw new TypeError('GPUComputeBroadphase: state buffer が必要です。');
    this.backend = backend; this.stateBuffer = stateBuffer; this.maxBodies = maxBodies; this.bucketCount = bucketCount; this.bucketCapacity = bucketCapacity;
    this.maxPairs = maxPairs; this.cellSize = cellSize; this.maxCellsPerBody = maxCellsPerBody; this.maxCoord = maxCoord; this.workgroupSize = workgroupSize; this.label = label;
    const mk = (size, usage, l) => backend.createBuffer({ size, usage, label: l });
    this.params = mk(32, ['uniform', 'copy-dst'], label + ':params');
    this.cellCounts = mk(bucketCount * 4, ['storage', 'copy-dst', 'copy-src'], label + ':cells');
    this.cellEntries = mk(bucketCount * bucketCapacity * 4, ['storage', 'copy-dst', 'copy-src'], label + ':entries');
    this.pairCount = mk(4, ['storage', 'copy-dst', 'copy-src'], label + ':pair-count');
    this.pairs = mk(maxPairs * 8, ['storage', 'copy-dst', 'copy-src'], label + ':pairs');
    this.stats = mk(16, ['storage', 'copy-dst', 'copy-src'], label + ':stats');
    this._zeroBuckets = new Uint32Array(bucketCount); this._zeroStats = new Uint32Array(4); this._zeroCount = new Uint32Array(1);
    this.pipelineCells = null; this.pipelinePairs = null; this.cellBG = null; this.pairBG = null;
    this.statsData = null;
  }
  async initialize() {
    const b = this.backend, wg = [this.workgroupSize, 1, 1], code = gpuBroadphaseShader(this.workgroupSize);
    this.pipelineCells = await b.createComputePipeline({ code, entryPoint: 'buildCells', workgroupSize: wg, label: this.label + ':cells' });
    this.pipelinePairs = await b.createComputePipeline({ code, entryPoint: 'generatePairs', workgroupSize: wg, label: this.label + ':pairs' });
    this.cellBG = this.pipelineCells.createBindGroup([
      { binding: 0, resource: this.params }, { binding: 1, resource: this.stateBuffer }, { binding: 2, resource: this.cellCounts },
      { binding: 3, resource: this.cellEntries }, { binding: 6, resource: this.stats }
    ]);
    this.pairBG = this.pipelinePairs.createBindGroup([
      { binding: 0, resource: this.params }, { binding: 1, resource: this.stateBuffer }, { binding: 2, resource: this.cellCounts },
      { binding: 3, resource: this.cellEntries }, { binding: 4, resource: this.pairCount }, { binding: 5, resource: this.pairs }, { binding: 6, resource: this.stats }
    ]);
    return this;
  }
  writeParams(bodyCount) {
    const ab = new ArrayBuffer(32), u = new Uint32Array(ab), f = new Float32Array(ab);
    u[0] = bodyCount; u[1] = this.bucketCount; u[2] = this.bucketCapacity; u[3] = this.maxPairs;
    f[4] = this.cellSize; f[5] = this.maxCellsPerBody; f[6] = this.maxCoord; f[7] = 0;
    this.backend.device.queue.writeBuffer(this.params.handle, 0, ab);
  }
  encode(encoder, bodyCount) {
    this.writeParams(bodyCount);
    const d = this.backend.device;
    d.queue.writeBuffer(this.cellCounts.handle, 0, this._zeroBuckets);
    d.queue.writeBuffer(this.pairCount.handle, 0, this._zeroCount);
    d.queue.writeBuffer(this.stats.handle, 0, this._zeroStats);
    const p1 = encoder.beginComputePass({ label: this.label + ':cells' });
    p1.setPipeline(this.pipelineCells.handle); p1.setBindGroup(0, this.cellBG.handle);
    p1.dispatchWorkgroups(Math.max(1, Math.ceil(bodyCount / this.workgroupSize)), 1, 1); p1.end();
    const p2 = encoder.beginComputePass({ label: this.label + ':pairs' });
    p2.setPipeline(this.pipelinePairs.handle); p2.setBindGroup(0, this.pairBG.handle);
    p2.dispatchWorkgroups(Math.max(1, Math.ceil(bodyCount / this.workgroupSize)), 1, 1); p2.end();
    return this;
  }
  _read(resource, size, offset = 0) {
    const device = this.backend.device, staging = device.createBuffer({ size: Math.max(4, size), usage: GU().MAP_READ | GU().COPY_DST, label: this.label + ':readback' });
    const encoder = device.createCommandEncoder({ label: this.label + ':readback' });
    encoder.copyBufferToBuffer(resource.handle, offset, staging, 0, size);
    device.queue.submit([encoder.finish()]);
    return (async () => {
      try {
        try { await staging.mapAsync(typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1); }
        catch (e) { if (e && e.name === 'AbortError') throw new (class extends Error { constructor() { super('読み戻し中に GPU デバイスが失われました。'); this.code = 'E_DEVICE_LOST'; } })(); throw e; }
        const out = new Uint8Array(staging.getMappedRange()).slice(); staging.unmap(); return out;
      } finally { try { staging.destroy(); } catch (_) { /* noop */ } }
    })();
  }
  async readStats() { const u = new Uint32Array((await this._read(this.stats, 16)).buffer); this.statsData = { pairCount: u[0], overflowPairs: u[1], overflowCells: u[2], inserts: u[3] }; return this.statsData; }
  async readPairs() {
    const raw = new Uint32Array((await this._read(this.pairCount, 4)).buffer)[0];
    const count = Math.min(raw, this.maxPairs);
    const data = count ? new Uint32Array((await this._read(this.pairs, count * 8)).buffer) : new Uint32Array(0);
    return { rawCount: raw, count, pairs: data.subarray(0, count * 2) };
  }
  get bytes() { return this.params.bytes + this.cellCounts.bytes + this.cellEntries.bytes + this.pairCount.bytes + this.pairs.bytes + this.stats.bytes; }
  dispose() { for (const r of [this.params, this.cellCounts, this.cellEntries, this.pairCount, this.pairs, this.stats]) if (r) r.dispose(); this.params = this.cellCounts = this.cellEntries = this.pairCount = this.pairs = this.stats = null; if (this.cellBG) this.cellBG.dispose(); if (this.pairBG) this.pairBG.dispose(); if (this.pipelineCells) this.pipelineCells.dispose(); if (this.pipelinePairs) this.pipelinePairs.dispose(); this.cellBG = this.pairBG = this.pipelineCells = this.pipelinePairs = null; }
}

/* ================================================================ GPU Narrow Phase / Contact Generation */
import { gpuNarrowPhaseShader, GPU_CONTACT_BYTES } from './gpu-contact-shaders.js';

/** GPU Contact 生成の CPU 参照（テスト・フォールバック）。 */
export function generateContactsCPU(state, bodyCount, pairs, { groundY = null } = {}) {
  const u = new Uint32Array(state.buffer, state.byteOffset, state.length), byId = [];
  for (let i = 0; i < bodyCount; i++) byId[i] = bodyInfo(state, i, u);
  const out = [];
  for (let k = 0; k < pairs.length; k += 2) {
    const a = byId[pairs[k]], b = byId[pairs[k + 1]];
    if (!a || !b) continue;
    const c = narrowphase(a, b);
    if (c) out.push({ a: c.a.i, b: c.b.i, nx: c.nx, ny: c.ny, nz: c.nz, pen: c.pen, px: c.px, py: c.py, pz: c.pz, shapeA: c.a.shape, shapeB: c.b.shape });
  }
  if (groundY !== null) for (const b of byId) { if (!b) continue; const pen = groundY - b.min[1]; if (pen > 0) out.push({ a: b.i, b: 0xFFFFFFFF, nx: 0, ny: -1, nz: 0, pen, px: b.pos[0], py: groundY, pz: b.pos[2], shapeA: b.shape, shapeB: 2 }); }
  return out;
}

/**
 * GPU Narrow Phase + Contact Generation（WebGPU Compute）。
 * 出力 Contact を CPU Solver へ渡すための Buffer を管理する。Solver 自体は CPU。
 */
export class GPUComputeContacts {
  constructor(backend, stateBuffer, pairBuffer, { maxBodies = 1024, maxContacts = 65536, groundY = null, workgroupSize = 64, label = 'gpu-contacts' } = {}) {
    if (!backend || !backend.device) throw new TypeError('GPUComputeContacts: WebGPU バックエンドが必要です。');
    if (!stateBuffer || !pairBuffer) throw new TypeError('GPUComputeContacts: state / pair buffer が必要です。');
    this.backend = backend; this.stateBuffer = stateBuffer; this.pairBuffer = pairBuffer;
    this.maxBodies = maxBodies; this.maxContacts = maxContacts; this.groundY = groundY; this.workgroupSize = workgroupSize; this.label = label;
    const mk = (size, usage, l) => backend.createBuffer({ size, usage, label: l });
    this.params = mk(32, ['uniform', 'copy-dst'], label + ':params');
    this.contacts = mk(maxContacts * GPU_CONTACT_BYTES, ['storage', 'copy-dst', 'copy-src'], label + ':contacts');
    this.contactCount = mk(4, ['storage', 'copy-dst', 'copy-src'], label + ':count');
    this.statsBuffer = mk(16, ['storage', 'copy-dst', 'copy-src'], label + ':stats');
    this.delta = mk(Math.max(1, maxBodies) * 32, ['storage', 'copy-dst', 'copy-src'], label + ':delta');
    this._zeroStats = new Uint32Array(4); this._zeroCount = new Uint32Array(1);
    this.pairPipeline = null; this.planePipeline = null; this.pairBG = null; this.planeBG = null;
    this.solveNormalPipeline = null; this.solveFrictionPipeline = null; this.applyPipeline = null; this.clearPipeline = null;
    this.solveNormalBG = null; this.solveFrictionBG = null; this.applyBG = null; this.clearBG = null;
    this.stats = null;
  }
  async initialize() {
    const b = this.backend, wg = [this.workgroupSize, 1, 1], code = gpuNarrowPhaseShader(this.workgroupSize);
    this.pairPipeline = await b.createComputePipeline({ code, entryPoint: 'generateContacts', workgroupSize: wg, label: this.label + ':pairs' });
    this.planePipeline = await b.createComputePipeline({ code, entryPoint: 'generatePlaneContacts', workgroupSize: wg, label: this.label + ':plane' });
    const common = [{ binding: 0, resource: this.params }, { binding: 1, resource: this.stateBuffer }, { binding: 3, resource: this.contacts }, { binding: 4, resource: this.contactCount }, { binding: 5, resource: this.statsBuffer }];
    this.pairBG = this.pairPipeline.createBindGroup(common.concat([{ binding: 2, resource: this.pairBuffer }]));
    this.planeBG = this.planePipeline.createBindGroup(common);
    // Solver パイプライン（各 entry point の auto layout に合わせて BindGroup を分ける）
    this.solveNormalPipeline = await b.createComputePipeline({ code, entryPoint: 'solveNormal', workgroupSize: wg, label: this.label + ':solve-normal' });
    this.solveFrictionPipeline = await b.createComputePipeline({ code, entryPoint: 'solveFriction', workgroupSize: wg, label: this.label + ':solve-friction' });
    this.applyPipeline = await b.createComputePipeline({ code, entryPoint: 'applyDelta', workgroupSize: wg, label: this.label + ':apply' });
    this.clearPipeline = await b.createComputePipeline({ code, entryPoint: 'clearDelta', workgroupSize: wg, label: this.label + ':clear' });
    const solveEntries = [{ binding: 0, resource: this.params }, { binding: 1, resource: this.stateBuffer }, { binding: 3, resource: this.contacts }, { binding: 6, resource: this.delta }];
    this.solveNormalBG = this.solveNormalPipeline.createBindGroup(solveEntries);
    this.solveFrictionBG = this.solveFrictionPipeline.createBindGroup(solveEntries);
    this.applyBG = this.applyPipeline.createBindGroup([{ binding: 0, resource: this.params }, { binding: 1, resource: this.stateBuffer }, { binding: 6, resource: this.delta }]);
    this.clearBG = this.clearPipeline.createBindGroup([{ binding: 0, resource: this.params }, { binding: 6, resource: this.delta }]);
    return this;
  }
  _writeParams(pairCount, bodyCount) {
    const ab = new ArrayBuffer(32), u = new Uint32Array(ab), f = new Float32Array(ab);
    u[0] = bodyCount; u[1] = pairCount; u[2] = this.maxContacts; u[3] = this.groundY === null ? 0 : 1;
    f[4] = this.groundY === null ? 0 : this.groundY; f[5] = 0; f[6] = 0; f[7] = 0;
    this.backend.device.queue.writeBuffer(this.params.handle, 0, ab);
  }
  encode(encoder, pairCount, bodyCount) {
    this._writeParams(pairCount, bodyCount);
    const d = this.backend.device;
    d.queue.writeBuffer(this.contactCount.handle, 0, this._zeroCount);
    d.queue.writeBuffer(this.statsBuffer.handle, 0, this._zeroStats);
    if (pairCount > 0) {
      const p1 = encoder.beginComputePass({ label: this.label + ':pairs' });
      p1.setPipeline(this.pairPipeline.handle); p1.setBindGroup(0, this.pairBG.handle);
      p1.dispatchWorkgroups(Math.ceil(pairCount / this.workgroupSize), 1, 1); p1.end();
    }
    const p2 = encoder.beginComputePass({ label: this.label + ':plane' });
    p2.setPipeline(this.planePipeline.handle); p2.setBindGroup(0, this.planeBG.handle);
    p2.dispatchWorkgroups(Math.ceil(bodyCount / this.workgroupSize), 1, 1); p2.end();
    return this;
  }
  _read(resource, size, offset = 0) {
    const device = this.backend.device, staging = device.createBuffer({ size: Math.max(4, size), usage: GU().MAP_READ | GU().COPY_DST, label: this.label + ':readback' });
    const encoder = device.createCommandEncoder(); encoder.copyBufferToBuffer(resource.handle, offset, staging, 0, size); device.queue.submit([encoder.finish()]);
    return (async () => { try { await staging.mapAsync(typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1); const out = new Uint8Array(staging.getMappedRange()).slice(); staging.unmap(); return out; } finally { try { staging.destroy(); } catch (_) { /* noop */ } } })();
  }
  async readStats() { const u = new Uint32Array((await this._read(this.statsBuffer, 16)).buffer); this.stats = { written: u[0], overflow: u[1], tested: u[2], plane: u[3] }; return this.stats; }
  /** GPU Contact Solver（Jacobi + 固定小数点 Atomic 蓄積）。Velocity/Angular のみ更新する。 */
  solve(encoder, bodyCount, contactCount, { iterations = 4, restitution = 0.2, friction = 0.5, angularInertia = 0 } = {}) {
    if (!this.solveNormalPipeline) throw new MassiveEngineError('GPU Contact Solver は未初期化です。', 'E_BACKEND_NOT_READY');
    const ab = new ArrayBuffer(32), u = new Uint32Array(ab), f = new Float32Array(ab);
    u[0] = bodyCount; u[1] = contactCount; u[2] = this.maxContacts; u[3] = 0;
    f[4] = 0; f[5] = restitution; f[6] = friction; f[7] = angularInertia; // w: 1=ワールド慣性テンソル, 0=等方近似（比較用）
    this.backend.device.queue.writeBuffer(this.params.handle, 0, ab);
    const wgN = Math.max(1, Math.ceil(bodyCount / this.workgroupSize));
    const wgC = Math.max(1, Math.ceil(contactCount / this.workgroupSize));
    const cl = encoder.beginComputePass({ label: this.label + ':clear' });
    cl.setPipeline(this.clearPipeline.handle); cl.setBindGroup(0, this.clearBG.handle); cl.dispatchWorkgroups(wgN, 1, 1); cl.end();
    for (let it = 0; it < iterations; it++) {
      const a = encoder.beginComputePass({ label: this.label + ':normal' });
      a.setPipeline(this.solveNormalPipeline.handle); a.setBindGroup(0, this.solveNormalBG.handle); a.dispatchWorkgroups(wgC, 1, 1); a.end();
      const b = encoder.beginComputePass();
      b.setPipeline(this.applyPipeline.handle); b.setBindGroup(0, this.applyBG.handle); b.dispatchWorkgroups(wgN, 1, 1); b.end();
      const c = encoder.beginComputePass({ label: this.label + ':friction' });
      c.setPipeline(this.solveFrictionPipeline.handle); c.setBindGroup(0, this.solveFrictionBG.handle); c.dispatchWorkgroups(wgC, 1, 1); c.end();
      const d = encoder.beginComputePass();
      d.setPipeline(this.applyPipeline.handle); d.setBindGroup(0, this.applyBG.handle); d.dispatchWorkgroups(wgN, 1, 1); d.end();
    }
    return this;
  }
  async readContacts() {
    const count = new Uint32Array((await this._read(this.contactCount, 4)).buffer)[0];
    const n = Math.min(count, this.maxContacts);
    if (!n) return { count: 0, rawCount: count, contacts: [] };
    const data = (await this._read(this.contacts, n * GPU_CONTACT_BYTES)).buffer;
    const u = new Uint32Array(data), f = new Float32Array(data), out = [];
    for (let i = 0; i < n; i++) { const o = i * 16; out.push({ a: u[o], b: u[o + 1], nx: f[o + 4], ny: f[o + 5], nz: f[o + 6], pen: f[o + 7], px: f[o + 8], py: f[o + 9], pz: f[o + 10], jn: u[o + 2], jt: u[o + 3], shapeA: u[o + 12], shapeB: u[o + 13] }); }
    return { count: n, rawCount: count, contacts: out };
  }
  dispose() { for (const r of [this.params, this.contacts, this.contactCount, this.statsBuffer, this.delta]) if (r) r.dispose(); this.params = this.contacts = this.contactCount = this.statsBuffer = this.delta = null; if (this.solveNormalBG) this.solveNormalBG.dispose(); if (this.solveFrictionBG) this.solveFrictionBG.dispose(); if (this.applyBG) this.applyBG.dispose(); if (this.clearBG) this.clearBG.dispose(); if (this.solveNormalPipeline) this.solveNormalPipeline.dispose(); if (this.solveFrictionPipeline) this.solveFrictionPipeline.dispose(); if (this.applyPipeline) this.applyPipeline.dispose(); if (this.clearPipeline) this.clearPipeline.dispose(); if (this.pairBG) this.pairBG.dispose(); if (this.planeBG) this.planeBG.dispose(); if (this.pairPipeline) this.pairPipeline.dispose(); if (this.planePipeline) this.planePipeline.dispose(); this.pairBG = this.planeBG = this.pairPipeline = this.planePipeline = null; }
}
