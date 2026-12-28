/*
 * GPU Rigid Body / Collision / Constraint の CPU 単体テスト（P5-B）。
 * GPU 積分は tests/browser/run-gpu-physics.mjs、実 GPU の Hybrid は run-gpu-rigid-body.mjs。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { GPUCollisionSolver, GPUConstraintSystem, SHAPE_SPHERE, SHAPE_BOX, broadphasePairs, pairKey, BROADPHASE_MODES } from '../../src/gpu-collision.js';
import { GPUPhysicsWorld, GPU_PHYSICS_FLOATS, integrateBodiesCPU } from '../../src/gpu-physics.js';

const mkState = (n = 4) => new Float32Array(n * GPU_PHYSICS_FLOATS);
function body(state, i, { pos = [0, 0, 0], radius = 0.5, shape = SHAPE_SPHERE, half = null, invMass = 1, vel = [0, 0, 0], ang = [0, 0, 0], quat = [0, 0, 0, 1] } = {}) {
  const o = i * GPU_PHYSICS_FLOATS, u = new Uint32Array(state.buffer);
  state[o] = pos[0]; state[o + 1] = pos[1]; state[o + 2] = pos[2]; state[o + 3] = radius;
  state[o + 4] = quat[0]; state[o + 5] = quat[1]; state[o + 6] = quat[2]; state[o + 7] = quat[3];
  state[o + 8] = vel[0]; state[o + 9] = vel[1]; state[o + 10] = vel[2];
  state[o + 12] = ang[0]; state[o + 13] = ang[1]; state[o + 14] = ang[2];
  state[o + 19] = invMass; state[o + 23] = invMass > 0 ? 1 / invMass : 0;
  state[o + 24] = state[o + 25] = state[o + 26] = 1;
  state[o + 28] = i; u[o + 29] = shape; u[o + 30] = 1; u[o + 31] = 1; u[o + 47] = 0xffffffff;
  if (half) { state[o + 44] = half[0]; state[o + 45] = half[1]; state[o + 46] = half[2]; }
  state[o + 32] = pos[0] - (half ? half[0] : radius); state[o + 33] = pos[1] - (half ? half[1] : radius); state[o + 34] = pos[2] - (half ? half[2] : radius);
  state[o + 36] = pos[0] + (half ? half[0] : radius); state[o + 37] = pos[1] + (half ? half[1] : radius); state[o + 38] = pos[2] + (half ? half[2] : radius);
  return o;
}
const v3 = (s, i) => [s[i * GPU_PHYSICS_FLOATS], s[i * GPU_PHYSICS_FLOATS + 1], s[i * GPU_PHYSICS_FLOATS + 2]];
const vel3 = (s, i) => [s[i * GPU_PHYSICS_FLOATS + 8], s[i * GPU_PHYSICS_FLOATS + 9], s[i * GPU_PHYSICS_FLOATS + 10]];

test('Rigid: Sphere-Sphere / Sphere-Box / Box-Box / Plane の接触生成', () => {
  const s = new Float32Array(8 * GPU_PHYSICS_FLOATS);
  body(s, 0, { pos: [0, 0, 0], radius: 0.5 }); body(s, 1, { pos: [0.8, 0, 0], radius: 0.5 });
  let solver = new GPUCollisionSolver({ groundY: null });
  let st = solver.solve(s, 2, 1 / 60);
  assert.ok(st.contacts >= 1, 'sphere-sphere: ' + JSON.stringify(st));
  const s2 = new Float32Array(8 * GPU_PHYSICS_FLOATS);
  body(s2, 0, { pos: [0, 0, 0], radius: 0.5 }); body(s2, 1, { pos: [0.9, 0, 0], shape: SHAPE_BOX, half: [0.5, 0.5, 0.5] });
  st = new GPUCollisionSolver({ groundY: null }).solve(s2, 2, 1 / 60);
  assert.ok(st.contacts >= 1, 'sphere-box: ' + JSON.stringify(st));
  const s3 = new Float32Array(8 * GPU_PHYSICS_FLOATS);
  body(s3, 0, { pos: [0, 0, 0], shape: SHAPE_BOX, half: [0.5, 0.5, 0.5] }); body(s3, 1, { pos: [0.9, 0, 0], shape: SHAPE_BOX, half: [0.5, 0.5, 0.5] });
  st = new GPUCollisionSolver({ groundY: null }).solve(s3, 2, 1 / 60);
  assert.ok(st.contacts >= 1, 'box-box: ' + JSON.stringify(st));
  const s4 = new Float32Array(8 * GPU_PHYSICS_FLOATS);
  body(s4, 0, { pos: [0, 0.2, 0], radius: 0.5 });
  st = new GPUCollisionSolver({ groundY: 0 }).solve(s4, 1, 1 / 60);
  assert.ok(st.contacts >= 1 && st.maxPenetration > 0.2, 'plane: ' + JSON.stringify(st));
  // 重ならない組は接触しない
  const s5 = new Float32Array(8 * GPU_PHYSICS_FLOATS);
  body(s5, 0, { pos: [0, 0, 0], radius: 0.5 }); body(s5, 1, { pos: [5, 0, 0], radius: 0.5 });
  assert.equal(new GPUCollisionSolver({ groundY: null }).solve(s5, 2, 1 / 60).contacts, 0);
});

test('Rigid: 反発・摩擦・位置補正', () => {
  const s = new Float32Array(8 * GPU_PHYSICS_FLOATS);
  body(s, 0, { pos: [0, 0, 0], radius: 0.5, vel: [1, 0, 0] }); body(s, 1, { pos: [0.9, 0, 0], radius: 0.5, vel: [-1, 0, 0] });
  new GPUCollisionSolver({ restitution: 0.5, friction: 0, groundY: null }).solve(s, 2, 1 / 60);
  const rel = vel3(s, 1)[0] - vel3(s, 0)[0];
  assert.ok(rel >= 0, '衝突後に離れる: ' + rel);
  assert.ok(Math.abs(s[1 * GPU_PHYSICS_FLOATS] - s[0 * GPU_PHYSICS_FLOATS]) > 0.9, '位置補正');
  // 摩擦: 地面を滑る球の接線速度が減る
  const s2 = new Float32Array(8 * GPU_PHYSICS_FLOATS);
  body(s2, 0, { pos: [0, 0.45, 0], radius: 0.5, vel: [5, -1, 0] });
  new GPUCollisionSolver({ groundY: 0, friction: 0.8, restitution: 0 }).solve(s2, 1, 1 / 60);
  assert.ok(vel3(s2, 0)[0] < 5, '摩擦で vx が減る: ' + vel3(s2, 0)[0]);
  assert.ok(vel3(s2, 0)[1] >= -1e-6, '法線方向が押し戻される: ' + vel3(s2, 0)[1]);
});

test('Rigid: Broad Phase は総当たりと矛盾しない', () => {
  const n = 40, s = new Float32Array(n * GPU_PHYSICS_FLOATS);
  let seed = 7; const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < n; i++) body(s, i, { pos: [rnd() * 6 - 3, rnd() * 6 - 3, rnd() * 6 - 3], radius: 0.5 });
  const solver = new GPUCollisionSolver({ groundY: null });
  // 総当たりの AABB 交差ペア数（solve で位置が変わる前に数える）
  let brute = 0;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const a = i * GPU_PHYSICS_FLOATS, b = j * GPU_PHYSICS_FLOATS;
    if (Math.abs(s[a] - s[b]) <= s[a + 3] + s[b + 3] && Math.abs(s[a + 1] - s[b + 1]) <= s[a + 3] + s[b + 3] && Math.abs(s[a + 2] - s[b + 2]) <= s[a + 3] + s[b + 3]) brute++;
  }
  const st = solver.solve(s, n, 1 / 60);
  assert.equal(st.pairs, brute, `SAP ${st.pairs} != brute ${brute}`);
  assert.ok(st.contacts <= st.pairs);
});

test('Rigid: Constraint（Distance / Fixed / Hinge）が解ける', () => {
  const s = new Float32Array(8 * GPU_PHYSICS_FLOATS);
  body(s, 0, { pos: [0, 0, 0] }); body(s, 1, { pos: [3, 0, 0] });
  const cs = new GPUConstraintSystem();
  const id = cs.addDistance(0, 1, 1);
  cs.solve(s, 2, 1 / 60);
  const d = Math.hypot(...[0, 1, 2].map(k => s[1 * GPU_PHYSICS_FLOATS + k] - s[0 * GPU_PHYSICS_FLOATS + k]));
  assert.ok(Math.abs(d - 1) < 0.35, 'distance: ' + d);
  assert.equal(cs.remove(id), true); assert.equal(cs.remove(id), false);
  // Fixed
  const s2 = new Float32Array(8 * GPU_PHYSICS_FLOATS);
  body(s2, 0, { pos: [0, 0, 0] }); body(s2, 1, { pos: [2, 0, 0] });
  const cf = new GPUConstraintSystem(); cf.addFixed(0, 1); cf.solve(s2, 2, 1 / 60);
  assert.ok(Math.hypot(v3(s2, 0)[0] - v3(s2, 1)[0], v3(s2, 0)[1] - v3(s2, 1)[1], v3(s2, 0)[2] - v3(s2, 1)[2]) < 1.5, 'fixed が近づく');
  // Hinge 角度制限
  const s3 = new Float32Array(8 * GPU_PHYSICS_FLOATS);
  const q = [Math.sin(0.5), 0, 0, Math.cos(0.5)]; // 相対角 1.0 rad
  body(s3, 0, { pos: [0, 0, 0], quat: [0, 0, 0, 1] }); body(s3, 1, { pos: [0, 0, 0], quat: q });
  const ch = new GPUConstraintSystem(); ch.iterations = 8; ch.addHinge(0, 1, { axis: [1, 0, 0], lower: -0.2, upper: 0.2 }); ch.solve(s3, 2, 1 / 60);
  const rel = [s3[1 * GPU_PHYSICS_FLOATS + 4], s3[1 * GPU_PHYSICS_FLOATS + 5], s3[1 * GPU_PHYSICS_FLOATS + 6], s3[1 * GPU_PHYSICS_FLOATS + 7]];
  const angle = 2 * Math.atan2(Math.hypot(rel[0], rel[1], rel[2]), Math.abs(rel[3]));
  assert.ok(angle <= 0.25, 'hinge 角度: ' + angle);
});

test('Rigid: GPURigidBody ハンドル・削除・CPU Collision 統合', async () => {
  const w = new GPUPhysicsWorld({ computeSupported: false, lost: false }, { maxBodies: 8, mode: 'cpu', collision: true, ground: true, groundY: 0, restitution: 0.1, friction: 0.5 });
  await w.initialize();
  const b = w.addRigidBody({ position: [0, 2, 0], radius: 0.5, mass: 1 });
  const b2 = w.addRigidBody({ position: [0, 0.2, 0], radius: 0.5, mass: 1 });
  assert.equal(b.alive, true); assert.equal(b2.mass, 1);
  b.setVelocity(0, -5, 0); b.applyForce(0, 1, 0);
  assert.ok(w.activeBodyCount === 2);
  for (let i = 0; i < 30; i++) w.step(1 / 60);
  const st = w.stats;
  assert.ok(st.contacts >= 0);
  // 地面より下にめり込まない（位置補正 + 反発）
  const y = w.cpuState[0 * GPU_PHYSICS_FLOATS + 1];
  assert.ok(y > -0.25, 'y: ' + y);
  assert.equal(b.remove(), true); assert.equal(b.remove(), false);
  assert.equal(w.activeBodyCount, 1);
  w.dispose();
});

test('Rigid: Quaternion は多数ステップ後も正規化される / 静的 body は動かない', () => {
  const s = new Float32Array(2 * GPU_PHYSICS_FLOATS);
  body(s, 0, { pos: [0, 5, 0], ang: [1, 2, 3], invMass: 1 });
  body(s, 1, { pos: [1, 5, 0], invMass: 0 });
  for (let i = 0; i < 600; i++) integrateBodiesCPU(s, 2, 1 / 60, { gravity: [0, -9.81, 0], ground: false });
  const ql = Math.hypot(s[4], s[5], s[6], s[7]);
  assert.ok(Math.abs(ql - 1) < 1e-5, 'quaternion: ' + ql);
  assert.equal(s[1 * GPU_PHYSICS_FLOATS + 1], 5, '静的 body');
});

test('Collision: Broad Phase（SAP / Hash / BVH / AUTO）は重複なしで整合する', () => {
  const infos = [];
  let seed = 11; const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 300; i++) { const c = [rnd() * 40, rnd() * 40, rnd() * 40], h = [0.2 + rnd(), 0.2 + rnd(), 0.2 + rnd()]; infos.push({ i, min: [c[0] - h[0], c[1] - h[1], c[2] - h[2]], max: [c[0] + h[0], c[1] + h[1], c[2] + h[2]] }); }
  const keys = r => { const set = new Set(); for (let k = 0; k < r.pairs.length; k += 2) { const key = pairKey(r.pairs[k], r.pairs[k + 1]); assert.ok(!set.has(key), '重複ペア'); set.add(key); } return set; };
  const sap = keys(broadphasePairs(infos, 'sap')), hash = keys(broadphasePairs(infos, 'hash', { cellSize: 2 })), bvh = keys(broadphasePairs(infos, 'bvh')), auto = keys(broadphasePairs(infos, 'auto'));
  assert.equal(sap.size, bvh.size, 'SAP と BVH は同じ集合');
  for (const k of sap) assert.ok(bvh.has(k) && hash.has(k) && auto.has(k), '取りこぼし ' + k);
  assert.ok(hash.size >= sap.size, 'Hash は衝突で余分な候補を出しても良いが漏れない');
  assert.deepEqual(BROADPHASE_MODES, ['auto', 'sap', 'hash', 'bvh']);
  assert.throws(() => broadphasePairs(infos, 'nope'), RangeError);
});

test('Collision: Layer / Mask フィルタ', () => {
  const s = new Float32Array(8 * GPU_PHYSICS_FLOATS);
  body(s, 0, { pos: [0, 0, 0], radius: 0.6, invMass: 1 });
  body(s, 1, { pos: [0.5, 0, 0], radius: 0.6, invMass: 1 });
  const solver = new GPUCollisionSolver({ groundY: null });
  assert.ok(solver.solve(s, 2, 1 / 60).contacts > 0, '既定は衝突');
  const pair = () => { const t = new Float32Array(8 * GPU_PHYSICS_FLOATS); body(t, 0, { pos: [0, 0, 0], radius: 0.6, invMass: 1 }); body(t, 1, { pos: [0.5, 0, 0], radius: 0.6, invMass: 1 }); return t; };
  const t1 = pair(), u1 = new Uint32Array(t1.buffer);
  u1[0 * GPU_PHYSICS_FLOATS + 31] = 1; u1[1 * GPU_PHYSICS_FLOATS + 31] = 2; // layer
  u1[0 * GPU_PHYSICS_FLOATS + 47] = 1; u1[1 * GPU_PHYSICS_FLOATS + 47] = 2; // mask（layer 1 は 2 と衝突しない）
  assert.equal(solver.solve(t1, 2, 1 / 60).contacts, 0, 'mask 不一致');
  const t2 = pair(), u2 = new Uint32Array(t2.buffer);
  u2[0 * GPU_PHYSICS_FLOATS + 31] = 1; u2[1 * GPU_PHYSICS_FLOATS + 31] = 2;
  u2[0 * GPU_PHYSICS_FLOATS + 47] = 3; u2[1 * GPU_PHYSICS_FLOATS + 47] = 3;
  assert.ok(solver.solve(t2, 2, 1 / 60).contacts > 0, 'mask 一致');
});

test('Collision: Trigger の Begin / Stay / End イベント', async () => {
  const w = new GPUPhysicsWorld({ computeSupported: false, lost: false }, { maxBodies: 4, mode: 'cpu', collision: true, ground: false });
  await w.initialize();
  const a = w.addRigidBody({ position: [0, 0, 0], radius: 0.6, mass: 0 });
  const b = w.addRigidBody({ position: [0.5, 0, 0], radius: 0.6, mass: 1, trigger: true });
  w.step(1 / 60);
  const begin = w.collisionEvents.filter(e => e.type === 'begin');
  assert.ok(begin.length >= 1, 'begin: ' + JSON.stringify(w.collisionEvents));
  assert.equal(begin[0].trigger, true);
  w.step(1 / 60);
  assert.ok(w.collisionEvents.some(e => e.type === 'stay'), 'stay');
  b.setPosition(50, 0, 0);
  w.step(1 / 60);
  assert.ok(w.collisionEvents.some(e => e.type === 'end'), 'end: ' + JSON.stringify(w.collisionEvents));
  w.dispose();
});
