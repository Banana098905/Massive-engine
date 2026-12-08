/*
 * 拘束（ジョイント）— 拡張基盤の上に載せた【実験的】な最小実装。
 *   DistanceConstraint   : 2 つの剛体のアンカー間距離を一定に保つ（ロッド）
 *   BallSocketConstraint : 2 つの剛体のアンカー点を一致させる（球面ジョイント。回転は自由）
 *   HingeConstraint      : アンカーと軸を一致させ、回転制限/モーターを任意で追加。
 * FixedConstraint / SpringConstraint / SliderConstraint / ConeConstraint / GenericConstraint も利用可能。
 * world.addConstraint() で登録する。
 * 位置ずれはバイアス速度(Baumgarte, beta)で補正するため、スプリットインパルスほど「エネルギーを足さない」性質はない。
 * 両端とも剛体ハンドルが必要（世界に固定したい場合は static ボディを作って使う）。
 */
import { angK, applyImpulse } from './world.js';

const _r = new Float64Array(6);
function setup(world, c) {
  const a = world.alloc.indexOf(c.a), b = world.alloc.indexOf(c.b); c.ia = a; c.ib = b; if (a < 0 || b < 0) return false;
  const R = world.rotm, P = world.pos;
  for (const [s, i, la, out] of [['A', a, c.la, 0], ['B', b, c.lb, 3]]) { const r = i * 9; _r[out] = R[r] * la[0] + R[r + 3] * la[1] + R[r + 6] * la[2]; _r[out + 1] = R[r + 1] * la[0] + R[r + 4] * la[1] + R[r + 7] * la[2]; _r[out + 2] = R[r + 2] * la[0] + R[r + 5] * la[1] + R[r + 8] * la[2]; void s; }
  c.rA = [_r[0], _r[1], _r[2]]; c.rB = [_r[3], _r[4], _r[5]];
  c.pa = [P[a * 3] + c.rA[0], P[a * 3 + 1] + c.rA[1], P[a * 3 + 2] + c.rA[2]]; c.pb = [P[b * 3] + c.rB[0], P[b * 3 + 1] + c.rB[1], P[b * 3 + 2] + c.rB[2]];
  return true;
}
function relVel(world, c, out) {
  const v = world.vel, w = world.ang, a = c.ia * 3, b = c.ib * 3, [rax, ray, raz] = c.rA, [rbx, rby, rbz] = c.rB;
  out[0] = v[b] + w[b + 1] * rbz - w[b + 2] * rby - v[a] - (w[a + 1] * raz - w[a + 2] * ray); out[1] = v[b + 1] + w[b + 2] * rbx - w[b] * rbz - v[a + 1] - (w[a + 2] * rax - w[a] * raz); out[2] = v[b + 2] + w[b] * rby - w[b + 1] * rbx - v[a + 2] - (w[a] * ray - w[a + 1] * rax);
}
const RA = new Float64Array(3), RB = new Float64Array(3);
function applyImpulseArr(world, c, x, y, z) { RA.set(c.rA); RB.set(c.rB); applyImpulse(world.vel, world.ang, world.invMass, world.iw, c.ia, c.ib, c.ia * 3, c.ib * 3, c.ia * 9, c.ib * 9, RA, RB, 0, x, y, z); }
const _v = [0, 0, 0];

export class DistanceConstraint {
  /** @param {{a:number,b:number,anchorA?:number[],anchorB?:number[],length?:number,beta?:number}} o  anchor はローカル座標 */
  constructor(o) { this.a = o.a; this.b = o.b; this.la = o.anchorA || [0, 0, 0]; this.lb = o.anchorB || [0, 0, 0]; this.length = o.length; this.beta = o.beta === undefined ? 0.2 : o.beta; this.lambda = 0; }
  prepare(world, dt) {
    if (!setup(world, this)) return; const d = [this.pb[0] - this.pa[0], this.pb[1] - this.pa[1], this.pb[2] - this.pa[2]], len = Math.hypot(d[0], d[1], d[2]) || 1e-9;
    if (this.length === undefined) this.length = len; this.n = [d[0] / len, d[1] / len, d[2] / len]; this.C = len - this.length; const n = this.n, [rax, ray, raz] = this.rA, [rbx, rby, rbz] = this.rB;
    const k = world.invMass[this.ia] + world.invMass[this.ib] + angK(world.iw, this.ia * 9, ray * n[2] - raz * n[1], raz * n[0] - rax * n[2], rax * n[1] - ray * n[0]) + angK(world.iw, this.ib * 9, rby * n[2] - rbz * n[1], rbz * n[0] - rbx * n[2], rbx * n[1] - rby * n[0]);
    this.m = k > 0 ? 1 / k : 0; this.bias = this.beta * this.C / dt; this.lambda = 0;
  }
  solveVelocity(world) {
    if (this.ia < 0 || this.ib < 0) return; relVel(world, this, _v); const n = this.n, l = -this.m * (_v[0] * n[0] + _v[1] * n[1] + _v[2] * n[2] + this.bias); this.lambda += l; applyImpulseArr(world, this, n[0] * l, n[1] * l, n[2] * l);
  }
}
export class BallSocketConstraint {
  constructor(o) { this.a = o.a; this.b = o.b; this.la = o.anchorA || [0, 0, 0]; this.lb = o.anchorB || [0, 0, 0]; this.beta = o.beta === undefined ? 0.2 : o.beta; }
  prepare(world, dt) {
    if (!setup(world, this)) return; const [ax, ay, az] = this.rA, [bx, by, bz] = this.rB, im = world.invMass[this.ia] + world.invMass[this.ib], A = world.iw, ia = this.ia * 9, ib = this.ib * 9;
    const sk = (x, y, z) => [0, -z, y, z, 0, -x, -y, x, 0], mul = (p, q) => { const o = new Array(9); for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = p[r * 3] * q[c] + p[r * 3 + 1] * q[3 + c] + p[r * 3 + 2] * q[6 + c]; return o; };
    const SA = sk(ax, ay, az), SB = sk(bx, by, bz), IA = Array.from(A.subarray(ia, ia + 9)), IB = Array.from(A.subarray(ib, ib + 9)), T1 = mul(mul(SA, IA), SA), T2 = mul(mul(SB, IB), SB);
    const K = new Array(9); for (let i = 0; i < 9; i++) K[i] = (i % 4 === 0 ? im : 0) - T1[i] - T2[i];
    const det = K[0] * (K[4] * K[8] - K[5] * K[7]) - K[1] * (K[3] * K[8] - K[5] * K[6]) + K[2] * (K[3] * K[7] - K[4] * K[6]); const id = Math.abs(det) > 1e-300 ? 1 / det : 0;
    this.Ki = [(K[4] * K[8] - K[5] * K[7]) * id, (K[2] * K[7] - K[1] * K[8]) * id, (K[1] * K[5] - K[2] * K[4]) * id, (K[5] * K[6] - K[3] * K[8]) * id, (K[0] * K[8] - K[2] * K[6]) * id, (K[2] * K[3] - K[0] * K[5]) * id, (K[3] * K[7] - K[4] * K[6]) * id, (K[1] * K[6] - K[0] * K[7]) * id, (K[0] * K[4] - K[1] * K[3]) * id];
    this.bias = [this.beta * (this.pb[0] - this.pa[0]) / dt, this.beta * (this.pb[1] - this.pa[1]) / dt, this.beta * (this.pb[2] - this.pa[2]) / dt];
  }
  solveVelocity(world) {
    if (this.ia < 0 || this.ib < 0 || !this.Ki) return; relVel(world, this, _v); const x = _v[0] + this.bias[0], y = _v[1] + this.bias[1], z = _v[2] + this.bias[2], K = this.Ki;
    applyImpulseArr(world, this, -(K[0] * x + K[1] * y + K[2] * z), -(K[3] * x + K[4] * y + K[5] * z), -(K[6] * x + K[7] * y + K[8] * z));
  }
}

/**
 * Revolute joint: keeps two local anchors together, aligns the hinge axes,
 * and leaves rotation around that axis free. Optional limits are radians;
 * the motor speed is radians/second and its torque is a per-step impulse cap.
 */
export class HingeConstraint {
  constructor(o) {
    if (!o || o.a === undefined || o.b === undefined) throw new TypeError('HingeConstraint: a と b の剛体ハンドルが必要です。');
    this.a = o.a; this.b = o.b;
    this.la = o.anchorA || [0, 0, 0]; this.lb = o.anchorB || [0, 0, 0];
    this.axisA = norm3(o.axisA || [0, 0, 1]); this.axisB = norm3(o.axisB || [0, 0, 1]);
    this.beta = o.beta === undefined ? 0.2 : o.beta;
    this.lowerLimit = o.lowerLimit; this.upperLimit = o.upperLimit;
    if (this.lowerLimit !== undefined && this.upperLimit !== undefined && this.lowerLimit > this.upperLimit) throw new RangeError('HingeConstraint: lowerLimit は upperLimit 以下にしてください。');
    this.motorEnabled = !!o.motorEnabled; this.motorSpeed = o.motorSpeed === undefined ? 0 : o.motorSpeed;
    this.maxMotorTorque = o.maxMotorTorque === undefined ? 0 : o.maxMotorTorque;
    if (!Number.isFinite(this.beta) || this.beta < 0 || !Number.isFinite(this.motorSpeed) || !Number.isFinite(this.maxMotorTorque) || this.maxMotorTorque < 0) throw new RangeError('HingeConstraint: beta / motorSpeed / maxMotorTorque must be finite; beta and maxMotorTorque must be non-negative.');
    for (const limit of [this.lowerLimit, this.upperLimit]) if (limit !== undefined && !Number.isFinite(limit)) throw new RangeError('HingeConstraint limits must be finite radians.');
    this.anchor = new BallSocketConstraint({ a: this.a, b: this.b, anchorA: this.la, anchorB: this.lb, beta: this.beta });
    this.referenceAngle = o.referenceAngle;
    this._limitLambda = 0; this._motorLambda = 0;
  }
  prepare(world, dt) {
    this.anchor.prepare(world, dt);
    this.ia = this.anchor.ia; this.ib = this.anchor.ib;
    if (this.ia < 0 || this.ib < 0) return;
    const A = world.rotm, ia = this.ia * 9, ib = this.ib * 9;
    this.ax = rotate(A, ia, this.axisA); this.bx = rotate(A, ib, this.axisB);
    this.ax = norm3(this.ax); this.bx = norm3(this.bx);
    this.t1 = perp3(this.ax); this.t2 = cross3(this.ax, this.t1);
    this.axisError = cross3(this.ax, this.bx);
    this.ra = rotate(A, ia, perpendicular(this.axisA));
    this.rb = rotate(A, ib, perpendicular(this.axisB));
    this.ra = norm3(this.ra); this.rb = norm3(this.rb);
    let sin = dot3(this.ax, cross3(this.ra, this.rb));
    let cos = Math.max(-1, Math.min(1, dot3(this.ra, this.rb)));
    let angle = Math.atan2(sin, cos);
    if (this.referenceAngle === undefined) this.referenceAngle = angle;
    angle -= this.referenceAngle;
    while (angle > Math.PI) angle -= Math.PI * 2;
    while (angle < -Math.PI) angle += Math.PI * 2;
    this.angle = angle; this.dt = dt; this._limitLambda = 0; this._motorLambda = 0;
  }
  solveVelocity(world) {
    if (this.ia < 0 || this.ib < 0) return;
    this.anchor.solveVelocity(world);
    // Remove the two relative angular components that would misalign the axes.
    solveAxisAlignment(world, this, this.t1);
    solveAxisAlignment(world, this, this.t2);
    const speed = dotRelativeAngular(world, this.ia, this.ib, this.ax);
    const k = angularMass(world, this.ia, this.ib, this.ax);
    if (!(k > 1e-12)) return;
    if (this.motorEnabled && this.maxMotorTorque > 0) {
      const cap = this.maxMotorTorque * this.dt;
      const next = clamp(this._motorLambda - (speed - this.motorSpeed) / k, -cap, cap);
      applyAngularImpulse(world, this.ia, this.ib, this.ax, next - this._motorLambda); this._motorLambda = next;
    }
    let err = 0, side = 0;
    if (this.lowerLimit !== undefined && this.angle < this.lowerLimit) { err = this.angle - this.lowerLimit; side = 1; }
    else if (this.upperLimit !== undefined && this.angle > this.upperLimit) { err = this.angle - this.upperLimit; side = -1; }
    if (side) {
      const limitSpeed = dotRelativeAngular(world, this.ia, this.ib, this.ax);
      const proposed = this._limitLambda - (limitSpeed + this.beta * err / this.dt) / k;
      const next = side > 0 ? Math.max(0, proposed) : Math.min(0, proposed);
      applyAngularImpulse(world, this.ia, this.ib, this.ax, next - this._limitLambda); this._limitLambda = next;
    } else this._limitLambda = 0;
  }
}

/** Soft distance joint using a damped spring impulse (stiffness N/m, damping N·s/m). */
export class SpringConstraint extends DistanceConstraint {
  constructor(o={}){super(o);this.stiffness=o.stiffness===undefined?80:o.stiffness;this.damping=o.damping===undefined?8:o.damping;if(!(this.stiffness>=0&&this.damping>=0&&Number.isFinite(this.stiffness+this.damping)))throw new RangeError('SpringConstraint stiffness/damping must be finite and non-negative');}
  prepare(world,dt){super.prepare(world,dt);if(this.ia<0||this.ib<0)return;const k=this.m>0?1/this.m:0;this.gamma=1/(dt*(this.damping+dt*this.stiffness)||1);this.m=k+this.gamma>0?1/(k+this.gamma):0;this.bias=this.C*dt*this.stiffness*this.gamma;this.lambda=0;}
  solveVelocity(world){if(this.ia<0||this.ib<0)return;relVel(world,this,_v);const n=this.n,dl=-this.m*(_v[0]*n[0]+_v[1]*n[1]+_v[2]*n[2]+this.bias+this.gamma*this.lambda);this.lambda+=dl;applyImpulseArr(world,this,n[0]*dl,n[1]*dl,n[2]*dl);}
}

/** Fixed joint captures and maintains the initial relative orientation. */
export class FixedConstraint {
  constructor(o={}){this.a=o.a;this.b=o.b;this.anchor=new BallSocketConstraint(o);this.beta=o.beta===undefined?.2:o.beta;this.rest=null;this._error=[0,0,0];}
  prepare(w,dt){this.anchor.prepare(w,dt);this.ia=this.anchor.ia;this.ib=this.anchor.ib;if(this.ia<0||this.ib<0)return;const qa=this.ia*4,qb=this.ib*4,Q=w.quat;if(!this.rest){const ax=Q[qa],ay=Q[qa+1],az=Q[qa+2],aw=Q[qa+3],bx=Q[qb],by=Q[qb+1],bz=Q[qb+2],bw=Q[qb+3];this.rest=[aw*bx-ax*bw-ay*bz+az*by,aw*by+ax*bz-ay*bw-az*bx,aw*bz-ax*by+ay*bx-az*bw,aw*bw+ax*bx+ay*by+az*bz];}const ax=Q[qa],ay=Q[qa+1],az=Q[qa+2],aw=Q[qa+3],[rx,ry,rz,rw]=this.rest;const tx=aw*rx+ax*rw+ay*rz-az*ry,ty=aw*ry-ax*rz+ay*rw+az*rx,tz=aw*rz+ax*ry-ay*rx+az*rw,tw=aw*rw-ax*rx-ay*ry-az*rz,bx=Q[qb],by=Q[qb+1],bz=Q[qb+2],bw=Q[qb+3];let ex=-tw*bx+tx*bw-ty*bz+tz*by,ey=-tw*by+tx*bz+ty*bw-tz*bx,ez=-tw*bz-tx*by+ty*bx+tz*bw,ew=tw*bw+tx*bx+ty*by+tz*bz;if(ew<0){ex=-ex;ey=-ey;ez=-ez;}this._error=[2*ex,2*ey,2*ez];this.dt=dt;}
  solveVelocity(w){if(this.ia<0||this.ib<0)return;this.anchor.solveVelocity(w);for(let k=0;k<3;k++){const n=k===0?[1,0,0]:k===1?[0,1,0]:[0,0,1],m=angularMass(w,this.ia,this.ib,n);if(m>1e-12)applyAngularImpulse(w,this.ia,this.ib,n,-(dotRelativeAngular(w,this.ia,this.ib,n)+this.beta*this._error[k]/this.dt)/m);}}
}

/** Prismatic joint: translation is free along axisA, with optional limits and a force-limited speed motor. */
export class SliderConstraint {
  constructor(o={}){if(o.a===undefined||o.b===undefined)throw new TypeError('SliderConstraint requires a and b body handles');this.a=o.a;this.b=o.b;this.la=o.anchorA||[0,0,0];this.lb=o.anchorB||[0,0,0];this.axisA=norm3(o.axisA||[1,0,0]);this.beta=o.beta===undefined?.2:o.beta;this.lowerLimit=o.lowerLimit;this.upperLimit=o.upperLimit;this.motorEnabled=!!o.motorEnabled;this.motorSpeed=o.motorSpeed===undefined?0:o.motorSpeed;this.maxMotorForce=o.maxMotorForce===undefined?0:o.maxMotorForce;for(const v of [this.lowerLimit,this.upperLimit])if(v!==undefined&&(typeof v!=='number'||Number.isNaN(v)))throw new TypeError('Slider limits must be numbers');if(this.lowerLimit!==undefined&&this.upperLimit!==undefined&&this.lowerLimit>this.upperLimit)throw new RangeError('SliderConstraint lowerLimit must not exceed upperLimit');if(![this.beta,this.motorSpeed,this.maxMotorForce].every(Number.isFinite)||this.beta<0||this.maxMotorForce<0)throw new RangeError('Invalid slider parameters');}
  prepare(w,dt){if(!setup(w,this))return;this.axis=norm3(rotate(w.rotm,this.ia*9,this.axisA));this.t1=perp3(this.axis);this.t2=cross3(this.axis,this.t1);this.dt=dt;const d=[this.pb[0]-this.pa[0],this.pb[1]-this.pa[1],this.pb[2]-this.pa[2]],along=dot3(d,this.axis);this.rows=[{n:this.t1,C:dot3(d,this.t1)},{n:this.t2,C:dot3(d,this.t2)}];if(this.lowerLimit!==undefined&&along<this.lowerLimit)this.rows.push({n:this.axis,C:along-this.lowerLimit,limit:true});else if(this.upperLimit!==undefined&&along>this.upperLimit)this.rows.push({n:this.axis,C:along-this.upperLimit,limit:true});for(const r of this.rows)r.lambda=0;this._motorLambda=0;}
  solveVelocity(w){if(this.ia<0||this.ib<0)return;for(const r of this.rows){const k=linearMass(w,this,r.n);if(k<=1e-12)continue;relVel(w,this,_v);let next=r.lambda-(dot3(_v,r.n)+this.beta*r.C/this.dt)/k;if(r.limit)next=r.C<0?Math.max(0,next):Math.min(0,next);applyImpulseArr(w,this,r.n[0]*(next-r.lambda),r.n[1]*(next-r.lambda),r.n[2]*(next-r.lambda));r.lambda=next;}for(const n of [this.t1,this.t2,this.axis]){const k=angularMass(w,this.ia,this.ib,n);if(k>1e-12)applyAngularImpulse(w,this.ia,this.ib,n,-dotRelativeAngular(w,this.ia,this.ib,n)/k);}if(this.motorEnabled&&this.maxMotorForce>0){const k=linearMass(w,this,this.axis);if(k>1e-12){relVel(w,this,_v);const cap=this.maxMotorForce*this.dt,next=clamp(this._motorLambda-(dot3(_v,this.axis)-this.motorSpeed)/k,-cap,cap),dl=next-this._motorLambda;applyImpulseArr(w,this,this.axis[0]*dl,this.axis[1]*dl,this.axis[2]*dl);this._motorLambda=next;}}}
}

/** Ball-and-socket joint with a unilateral cone-angle limit. */
export class ConeConstraint {
  constructor(o={}){if(o.a===undefined||o.b===undefined)throw new TypeError('ConeConstraint requires a and b body handles');this.a=o.a;this.b=o.b;this.la=o.anchorA||[0,0,0];this.lb=o.anchorB||[0,0,0];this.axisA=norm3(o.axisA||[0,1,0]);this.axisB=norm3(o.axisB||[0,1,0]);this.maxAngle=o.maxAngle===undefined?Math.PI/4:o.maxAngle;this.beta=o.beta===undefined?.2:o.beta;if(!Number.isFinite(this.maxAngle)||this.maxAngle<0||this.maxAngle>Math.PI||!Number.isFinite(this.beta)||this.beta<0)throw new RangeError('ConeConstraint maxAngle must be in [0, pi]');this.anchor=new BallSocketConstraint({a:this.a,b:this.b,anchorA:this.la,anchorB:this.lb,beta:this.beta});}
  prepare(w,dt){this.anchor.prepare(w,dt);this.ia=this.anchor.ia;this.ib=this.anchor.ib;if(this.ia<0||this.ib<0)return;this.dt=dt;this.ax=norm3(rotate(w.rotm,this.ia*9,this.axisA));this.bx=norm3(rotate(w.rotm,this.ib*9,this.axisB));this.angle=Math.acos(clamp(dot3(this.ax,this.bx),-1,1));this.n=cross3(this.ax,this.bx);const l=Math.hypot(...this.n);this.n=l>1e-9?this.n.map(v=>v/l):perp3(this.ax);this.error=Math.max(0,this.angle-this.maxAngle);this.lambda=0;}
  solveVelocity(w){if(this.ia<0||this.ib<0)return;this.anchor.solveVelocity(w);if(this.error<=0)return;const k=angularMass(w,this.ia,this.ib,this.n);if(k<=1e-12)return;const speed=dotRelativeAngular(w,this.ia,this.ib,this.n),next=Math.min(0,this.lambda-(speed+this.beta*this.error/this.dt)/k);applyAngularImpulse(w,this.ia,this.ib,this.n,next-this.lambda);this.lambda=next;}
}

/** Experimental six-axis joint with independent local-frame linear and angular lower/upper bounds. */
export class GenericConstraint {
  constructor(o={}){if(o.a===undefined||o.b===undefined)throw new TypeError('GenericConstraint requires a and b body handles');this.a=o.a;this.b=o.b;this.la=o.anchorA||[0,0,0];this.lb=o.anchorB||[0,0,0];this.beta=o.beta===undefined?.2:o.beta;this.linearLower=limit3(o.linearLower,0);this.linearUpper=limit3(o.linearUpper,0);this.angularLower=limit3(o.angularLower,0);this.angularUpper=limit3(o.angularUpper,0);if(!Number.isFinite(this.beta)||this.beta<0)throw new RangeError('GenericConstraint beta must be finite and non-negative');for(let i=0;i<3;i++)if(this.linearLower[i]>this.linearUpper[i]||this.angularLower[i]>this.angularUpper[i])throw new RangeError('GenericConstraint lower limits must not exceed upper limits');}
  prepare(w,dt){if(!setup(w,this))return;this.dt=dt;const R=w.rotm,A=this.ia*9,d=[this.pb[0]-this.pa[0],this.pb[1]-this.pa[1],this.pb[2]-this.pa[2]],basis=[[1,0,0],[0,1,0],[0,0,1]];this.linearRows=[];this.angularRows=[];for(let i=0;i<3;i++){const axis=norm3(rotate(R,A,basis[i])),x=dot3(d,axis),lim=boundedLimit(x,this.linearLower[i],this.linearUpper[i]);if(lim)this.linearRows.push({axis,C:lim.error,side:lim.side,lambda:0});}
    const qa=this.ia*4,qb=this.ib*4,Q=w.quat,ax=Q[qa],ay=Q[qa+1],az=Q[qa+2],aw=Q[qa+3],bx=Q[qb],by=Q[qb+1],bz=Q[qb+2],bw=Q[qb+3];let x=aw*bx-ax*bw-ay*bz+az*by,y=aw*by+ax*bz-ay*bw-az*bx,z=aw*bz-ax*by+ay*bx-az*bw,ww=aw*bw+ax*bx+ay*by+az*bz;if(ww<0){x=-x;y=-y;z=-z;ww=-ww;}const angles=[Math.atan2(2*(ww*x+y*z),1-2*(x*x+y*y)),Math.asin(clamp(2*(ww*y-z*x),-1,1)),Math.atan2(2*(ww*z+x*y),1-2*(y*y+z*z))];for(let i=0;i<3;i++){const e=wrapPi(angles[i]),lim=boundedLimit(e,this.angularLower[i],this.angularUpper[i]);if(lim)this.angularRows.push({axis:norm3(rotate(R,A,basis[i])),C:lim.error,side:lim.side,lambda:0});}}
  solveVelocity(w){if(this.ia<0||this.ib<0)return;for(const r of this.linearRows){const k=linearMass(w,this,r.axis);if(k<=1e-12)continue;relVel(w,this,_v);let next=r.lambda-(dot3(_v,r.axis)+this.beta*r.C/this.dt)/k;if(r.side>0)next=Math.max(0,next);else if(r.side<0)next=Math.min(0,next);applyImpulseArr(w,this,r.axis[0]*(next-r.lambda),r.axis[1]*(next-r.lambda),r.axis[2]*(next-r.lambda));r.lambda=next;}for(const r of this.angularRows){const k=angularMass(w,this.ia,this.ib,r.axis);if(k<=1e-12)continue;const speed=dotRelativeAngular(w,this.ia,this.ib,r.axis);let next=r.lambda-(speed+this.beta*r.C/this.dt)/k;if(r.side>0)next=Math.max(0,next);else if(r.side<0)next=Math.min(0,next);applyAngularImpulse(w,this.ia,this.ib,r.axis,next-r.lambda);r.lambda=next;}}
}

function linearMass(w,c,n){const [ax,ay,az]=c.rA,[bx,by,bz]=c.rB;return w.invMass[c.ia]+w.invMass[c.ib]+angK(w.iw,c.ia*9,ay*n[2]-az*n[1],az*n[0]-ax*n[2],ax*n[1]-ay*n[0])+angK(w.iw,c.ib*9,by*n[2]-bz*n[1],bz*n[0]-bx*n[2],bx*n[1]-by*n[0]);}
function limit3(value,fallback){const a=value===undefined?[fallback,fallback,fallback]:Array.from(value);if(a.length!==3||a.some(v=>typeof v!=='number'||Number.isNaN(v)))throw new TypeError('Constraint limits must be three-number arrays');return a;}
function boundedLimit(x,lo,hi){if(x<lo)return {error:x-lo,side:lo===hi?0:1};if(x>hi)return {error:x-hi,side:lo===hi?0:-1};return null;}
function wrapPi(a){while(a>Math.PI)a-=2*Math.PI;while(a< -Math.PI)a+=2*Math.PI;return a;}
function norm3(v) { const l = Math.hypot(v[0], v[1], v[2]); if (!(l > 1e-12)) throw new RangeError('Constraint axis must be non-zero.'); return [v[0] / l, v[1] / l, v[2] / l]; }
function rotate(R, i, v) { return [R[i] * v[0] + R[i + 3] * v[1] + R[i + 6] * v[2], R[i + 1] * v[0] + R[i + 4] * v[1] + R[i + 7] * v[2], R[i + 2] * v[0] + R[i + 5] * v[1] + R[i + 8] * v[2]]; }
function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross3(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function perp3(a) { const u = Math.abs(a[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0]; return norm3(cross3(a, u)); }
function perpendicular(a) { return perp3(norm3(a)); }
function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
function angularMass(w, a, b, n) { return quadraticIw(w.iw, a * 9, n) + quadraticIw(w.iw, b * 9, n); }
function quadraticIw(I, i, n) { return n[0] * (I[i] * n[0] + I[i + 1] * n[1] + I[i + 2] * n[2]) + n[1] * (I[i + 3] * n[0] + I[i + 4] * n[1] + I[i + 5] * n[2]) + n[2] * (I[i + 6] * n[0] + I[i + 7] * n[1] + I[i + 8] * n[2]); }
function solveAxisAlignment(world, c, n) { const k = angularMass(world, c.ia, c.ib, n); if (k > 1e-12) applyAngularImpulse(world, c.ia, c.ib, n, -(dotRelativeAngular(world, c.ia, c.ib, n) + c.beta * dot3(c.axisError, n) / c.dt) / k); }
function dotRelativeAngular(w, a, b, n) { const i = a * 3, j = b * 3; return (w.ang[j] - w.ang[i]) * n[0] + (w.ang[j + 1] - w.ang[i + 1]) * n[1] + (w.ang[j + 2] - w.ang[i + 2]) * n[2]; }
function applyAngularImpulse(w, a, b, n, lambda) {
  const x = n[0] * lambda, y = n[1] * lambda, z = n[2] * lambda;
  const ia = a * 9, ib = b * 9, va = a * 3, vb = b * 3;
  w.ang[va] -= w.iw[ia] * x + w.iw[ia + 1] * y + w.iw[ia + 2] * z;
  w.ang[va + 1] -= w.iw[ia + 3] * x + w.iw[ia + 4] * y + w.iw[ia + 5] * z;
  w.ang[va + 2] -= w.iw[ia + 6] * x + w.iw[ia + 7] * y + w.iw[ia + 8] * z;
  w.ang[vb] += w.iw[ib] * x + w.iw[ib + 1] * y + w.iw[ib + 2] * z;
  w.ang[vb + 1] += w.iw[ib + 3] * x + w.iw[ib + 4] * y + w.iw[ib + 5] * z;
  w.ang[vb + 2] += w.iw[ib + 6] * x + w.iw[ib + 7] * y + w.iw[ib + 8] * z;
}
