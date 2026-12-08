import test from 'node:test';
import assert from 'node:assert/strict';
import { Bone, Skeleton } from '../../src/skeleton.js';
import { CCDSolver, TwoBoneIK } from '../../src/ik.js';
import { quat } from '../../src/math.js';

const chain3 = () => {
  const root = new Bone('root'), mid = new Bone('mid'), end = new Bone('end');
  root.add(mid); mid.add(end); mid.setPosition(0, 1, 0); end.setPosition(0, 1, 0);
  return { root, mid, end, sk: new Skeleton(root) };
};
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

test('IK: CCD は到達可能な目標へ末端を寄せ、ボーン長を保つ', () => {
  const { root, mid, end } = chain3(), target = [1.2, 0.8, 0];
  const r = new CCDSolver({ chain: [root, mid, end], target, iterations: 30, tolerance: 0.01, maxAngle: Math.PI / 3 }).solve();
  const ep = end.getWorldPosition();
  assert.ok(dist(ep, target) < 0.05, `末端誤差 ${dist(ep, target)} (reported ${r.error})`);
  assert.ok(Math.abs(dist(mid.getWorldPosition(), root.getWorldPosition()) - 1) < 1e-6, '上腕の長さが変わった');
  assert.ok(Math.abs(dist(ep, mid.getWorldPosition()) - 1) < 1e-6, '前腕の長さが変わった');
});

test('IK: weight 0 は姿勢を変えず、maxAngle は 1 回の回転を制限する', () => {
  const { root, mid, end } = chain3(), q0 = Array.from(root.quaternion);
  new CCDSolver({ chain: [root, mid, end], target: [1, 1, 0], weight: 0 }).solve();
  assert.deepEqual(Array.from(root.quaternion), q0);
  const { root: r2, mid: m2, end: e2 } = chain3();
  const limited = new CCDSolver({ chain: [r2, m2, e2], target: [2, 0, 0], iterations: 1, maxAngle: 0.05 }).solve();
  const full = new CCDSolver({ chain: [root, mid, end], target: [2, 0, 0], iterations: 1, maxAngle: Math.PI }).solve();
  assert.ok(limited.error > full.error, 'maxAngle が効いていない');
});

test('IK: TwoBoneIK は poleTarget 側に肘を曲げて目標へ届く', () => {
  const { root, mid, end } = chain3(), target = [1, 0.2, 0], pole = [0, 0, 5];
  const r = new TwoBoneIK({ root, mid, end, target, poleTarget: pole }).solve();
  const ep = end.getWorldPosition(), bp = mid.getWorldPosition();
  assert.ok(dist(ep, target) < 0.05, `末端誤差 ${dist(ep, target)} (${r.error})`);
  assert.ok(bp[2] > 0.1, '肘が pole 側に曲がっていない: z=' + bp[2]);
});

test('IK: Skeleton.solveIK が名前からチェーンを解決し、任意の関節リミットを近似適用する', () => {
  const { root, mid, end, sk } = chain3();
  const r = sk.solveIK({ chain: ['root', 'mid', 'end'], target: [1, 0.5, 0], iterations: 20, solver: 'ccd', updateSkins: false });
  assert.ok(r.error < 0.1);
  const { root: r2, mid: m2, end: e2, sk: sk2 } = chain3();
  sk2.solveIK({ chain: ['root', 'mid', 'end'], target: [2, 0, 0], solver: 'ccd', limits: [{ min: [-0.2, -0.2, -0.2], max: [0.2, 0.2, 0.2] }, null, null], updateSkins: false });
  const e = new Float64Array(3); quat.toEuler(e, r2.quaternion);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(e[k]) <= 0.2001, 'リミット超過 ' + e[k]);
  assert.throws(() => sk2.solveIK({ chain: ['missing'], target: [0, 0, 0] }), TypeError);
});

test('Math: quat.toEuler は fromEuler の逆（ジンバル以外）', () => {
  const q = quat.create(), out = new Float64Array(3);
  for (const [x, y, z] of [[0.3, -0.2, 0.9], [1.1, 0.4, -0.7], [-0.5, 0.5, 0.1]]) {
    quat.fromEuler(q, x, y, z); quat.toEuler(out, q);
    const q2 = quat.create(); quat.fromEuler(q2, out[0], out[1], out[2]);
    for (let k = 0; k < 4; k++) assert.ok(Math.abs(Math.abs(q[k]) - Math.abs(q2[k])) < 1e-9, 'roundtrip ' + k);
  }
});
