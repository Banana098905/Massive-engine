/*
 * 逆運動学（IK）。Bone（Node）の階層をその場で回転させ、末端をワールド座標の目標へ近づける。
 *
 *   const ik = new CCDSolver({ chain: [shoulder, elbow, hand], target: [x,y,z], iterations: 12, tolerance: 0.01, maxAngle: Math.PI / 6 });
 *   const r = ik.solve();   // { iterations, error, converged }
 *
 *   TwoBoneIK は 3 関節（root/mid/end）専用の解析解。poleTarget で曲げる向きを指定できる。
 *
 * 制限: スケールはボーンのワールド行列から都度取り出す（非一様スケールでは近似）。関節リミットは
 * ローカル XYZ オイラー角のクランプで近似的に適用する（特異点付近は不安定）。物理と同時に解くことはしない。
 */
import { quat, vec3 } from './math.js';

const EPS = 1e-9;
const _a = new Float64Array(3), _b = new Float64Array(3);

/** ノードのワールド回転（スケールを除いた基底から）。 */
function worldQuat(node, out) {
  const m = node.updateWorldMatrix();
  const sx = Math.hypot(m[0], m[1], m[2]) || 1, sy = Math.hypot(m[4], m[5], m[6]) || 1, sz = Math.hypot(m[8], m[9], m[10]) || 1;
  return quat.fromBasis(out, m[0] / sx, m[1] / sx, m[2] / sx, m[4] / sy, m[5] / sy, m[6] / sy, m[8] / sz, m[9] / sz, m[10] / sz);
}

const _qWorld = quat.create(), _qParent = quat.create(), _qDelta = quat.create(), _qTmp = quat.create(), _qLocal = quat.create(), _euler = new Float64Array(3);
const _dirA = vec3.create(), _dirB = vec3.create(), _axis = new Float64Array(3);

/** ワールド空間の回転 delta をボーンへ適用（weight で部分適用）。 */
function rotateBoneWorld(bone, axis, angle, weight = 1) {
  if (!(angle > EPS) || weight <= 0) return 0;
  const l = Math.hypot(axis[0], axis[1], axis[2]); if (l < EPS) return 0;
  angle = Math.min(Math.PI, angle) * Math.min(1, weight);
  quat.fromAxisAngle(_qDelta, axis[0] / l, axis[1] / l, axis[2] / l, angle);
  worldQuat(bone, _qWorld);
  quat.multiply(_qTmp, _qDelta, _qWorld);
  if (bone.parent) {
    worldQuat(bone.parent, _qParent);
    quat.conjugate(_qParent, _qParent);
    quat.multiply(_qLocal, _qParent, _qTmp);
  } else quat.copy(_qLocal, _qTmp);
  quat.normalize(_qLocal, _qLocal);
  bone.setQuaternion(_qLocal[0], _qLocal[1], _qLocal[2], _qLocal[3]);
  bone.updateWorldMatrix();
  return angle;
}

function applyLimit(bone, limit) {
  if (!limit) return;
  const q = bone.quaternion;
  quat.toEuler(_euler, q);
  let hit = false;
  for (let k = 0; k < 3; k++) {
    const lo = limit.min ? limit.min[k] : -Infinity, hi = limit.max ? limit.max[k] : Infinity;
    if (_euler[k] < lo) { _euler[k] = lo; hit = true; } else if (_euler[k] > hi) { _euler[k] = hi; hit = true; }
  }
  if (hit) { quat.fromEuler(_qTmp, _euler[0], _euler[1], _euler[2]); bone.setQuaternion(_qTmp[0], _qTmp[1], _qTmp[2], _qTmp[3]); bone.updateWorldMatrix(); }
}

function validateChain(chain, min) {
  if (!Array.isArray(chain) || chain.length < min) throw new TypeError('IK: chain は ' + min + ' 個以上の Bone 配列が必要です。');
  for (const b of chain) if (!b || typeof b.getWorldPosition !== 'function' || typeof b.setQuaternion !== 'function') throw new TypeError('IK: chain の要素は Bone/Node である必要があります。');
}

/** 汎用 CCD（Cyclic Coordinate Descent）。chain は根→末端の順。 */
export class CCDSolver {
  constructor({ chain, target, iterations = 10, tolerance = 0.01, maxAngle = Math.PI, weight = 1, limits = null } = {}) {
    validateChain(chain, 2);
    if (!target || target.length < 3) throw new TypeError('IK: target は [x,y,z] が必要です。');
    if (!(iterations > 0) || !(tolerance >= 0)) throw new RangeError('IK: iterations は正、tolerance は 0 以上が必要です。');
    this.chain = chain; this.target = Float64Array.from(target.slice(0, 3));
    this.iterations = Math.max(1, Math.floor(iterations)); this.tolerance = tolerance; this.maxAngle = maxAngle; this.weight = weight; this.limits = limits;
    this.lastIterations = 0; this.lastError = Infinity;
  }
  setTarget(x, y, z) { if (Array.isArray(x) || ArrayBuffer.isView(x)) { this.target[0] = x[0]; this.target[1] = x[1]; this.target[2] = x[2]; } else { this.target[0] = x; this.target[1] = y; this.target[2] = z; } return this; }
  solve() {
    const end = this.chain[this.chain.length - 1], T = this.target;
    let it = 0, err = Infinity;
    for (; it < this.iterations; it++) {
      for (let k = this.chain.length - 2; k >= 0; k--) {
        const bone = this.chain[k], origin = bone.getWorldPosition(_a), ep = end.getWorldPosition(_b);
        vec3.sub(_dirA, ep, origin); vec3.sub(_dirB, T, origin);
        const la = vec3.length(_dirA), lb = vec3.length(_dirB);
        if (la < EPS || lb < EPS) continue;
        vec3.scale(_dirA, _dirA, 1 / la); vec3.scale(_dirB, _dirB, 1 / lb);
        let dot = vec3.dot(_dirA, _dirB); dot = Math.max(-1, Math.min(1, dot));
        const angle = Math.acos(dot); if (angle < 1e-7) continue;
        vec3.cross(_axis, _dirA, _dirB);
        if (Math.hypot(_axis[0], _axis[1], _axis[2]) < EPS) continue; // 真逆は軸不定: スキップ
        rotateBoneWorld(bone, _axis, Math.min(angle, this.maxAngle), this.weight);
        if (this.limits) applyLimit(bone, this.limits[k]);
      }
      const ep = end.getWorldPosition(_a);
      err = Math.hypot(ep[0] - T[0], ep[1] - T[1], ep[2] - T[2]);
      if (err <= this.tolerance) { it++; break; }
    }
    this.lastIterations = it; this.lastError = err;
    return { iterations: it, error: err, converged: err <= this.tolerance };
  }
}

/**
 * 3 関節（root→mid→end）の解析的 IK。poleTarget で曲げる平面を選ぶ。
 * 到達不能な目標は最大到達距離にクランプする（誤差は lastError に出る）。
 */
export class TwoBoneIK {
  constructor({ root, mid, end, target, poleTarget = null, weight = 1, limits = null } = {}) {
    validateChain([root, mid, end], 3);
    if (!target || target.length < 3) throw new TypeError('IK: target は [x,y,z] が必要です。');
    this.root = root; this.mid = mid; this.end = end; this.target = Float64Array.from(target.slice(0, 3));
    this.poleTarget = poleTarget ? Float64Array.from(poleTarget.slice(0, 3)) : null; this.weight = weight; this.limits = limits;
    this.lastError = Infinity;
  }
  setTarget(x, y, z) { if (Array.isArray(x) || ArrayBuffer.isView(x)) { this.target.set(x.slice(0, 3)); } else { this.target[0] = x; this.target[1] = y; this.target[2] = z; } return this; }
  solve() {
    const A = this.root.getWorldPosition(), B = this.mid.getWorldPosition(), C = this.end.getWorldPosition(), T = this.target;
    const L1 = Math.hypot(B[0] - A[0], B[1] - A[1], B[2] - A[2]), L2 = Math.hypot(C[0] - B[0], C[1] - B[1], C[2] - B[2]);
    const toT = [T[0] - A[0], T[1] - A[1], T[2] - A[2]]; let d = Math.hypot(...toT);
    if (L1 < EPS || L2 < EPS || d < EPS) { this.lastError = d; return { error: d, converged: d <= 1e-6 }; }
    const dirAT = [toT[0] / d, toT[1] / d, toT[2] / d];
    d = Math.max(Math.abs(L1 - L2) + 1e-6, Math.min(L1 + L2 - 1e-6, d));
    const cosA = Math.max(-1, Math.min(1, (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d))), angleA = Math.acos(cosA);
    // 曲げ平面の法線: AT と pole（無ければ現在の肘方向）
    let pole = this.poleTarget ? [this.poleTarget[0] - A[0], this.poleTarget[1] - A[1], this.poleTarget[2] - A[2]] : [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
    let n = [dirAT[1] * pole[2] - dirAT[2] * pole[1], dirAT[2] * pole[0] - dirAT[0] * pole[2], dirAT[0] * pole[1] - dirAT[1] * pole[0]];
    let nl = Math.hypot(...n);
    if (nl < 1e-8) { // AT と pole が平行: AT に直交する適当な軸
      const alt = Math.abs(dirAT[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      n = [dirAT[1] * alt[2] - dirAT[2] * alt[1], dirAT[2] * alt[0] - dirAT[0] * alt[2], dirAT[0] * alt[1] - dirAT[1] * alt[0]]; nl = Math.hypot(...n) || 1;
    }
    n = [n[0] / nl, n[1] / nl, n[2] / nl];
    // dirAT を n 回りに +angleA 回転 → 望ましい上腕方向
    const cos = Math.cos(angleA), sin = Math.sin(angleA), cross = [n[1] * dirAT[2] - n[2] * dirAT[1], n[2] * dirAT[0] - n[0] * dirAT[2], n[0] * dirAT[1] - n[1] * dirAT[0]], dot = n[0] * dirAT[0] + n[1] * dirAT[1] + n[2] * dirAT[2];
    const wantAB = [dirAT[0] * cos + cross[0] * sin + n[0] * dot * (1 - cos), dirAT[1] * cos + cross[1] * sin + n[1] * dot * (1 - cos), dirAT[2] * cos + cross[2] * sin + n[2] * dot * (1 - cos)];
    // root を AB → wantAB へ
    const curAB = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
    this._aim(this.root, curAB, wantAB);
    if (this.limits) { applyLimit(this.root, this.limits[0]); }
    // mid を BC → T-Bdesired へ
    const B2 = this.mid.getWorldPosition(), C2 = this.end.getWorldPosition(), wantBC = [T[0] - B2[0], T[1] - B2[1], T[2] - B2[2]], curBC = [C2[0] - B2[0], C2[1] - B2[1], C2[2] - B2[2]];
    this._aim(this.mid, curBC, wantBC);
    if (this.limits) { applyLimit(this.mid, this.limits[1]); }
    const E = this.end.getWorldPosition(), err = Math.hypot(E[0] - T[0], E[1] - T[1], E[2] - T[2]);
    this.lastError = err;
    return { error: err, converged: err <= 1e-4 };
  }
  _aim(bone, from, to) {
    const lf = Math.hypot(...from), lt = Math.hypot(...to); if (lf < EPS || lt < EPS) return;
    const a = [from[0] / lf, from[1] / lf, from[2] / lf], b = [to[0] / lt, to[1] / lt, to[2] / lt];
    let dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])), axis = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const al = Math.hypot(...axis); if (al < EPS) return;
    rotateBoneWorld(bone, axis, Math.acos(dot), this.weight);
  }
}
