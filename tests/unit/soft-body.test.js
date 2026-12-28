/* Soft Body（XPBD）の単体テスト（P5-D）。既定は CPU 実装。GPU XPBD（P5-I, src/soft-body-gpu.js）は SoftBody.enableGPU() 経由。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Geometry } from '../../src/geometry.js';
import { SoftBody, SoftBodyWorld, SoftBodyMaterial, SoftBodyManager, SOFT_NODE_STRIDE, SOFT_NODE_FLOATS, SOFT_BODY_MODES } from '../../src/soft-body.js';
import { colorizeConstraints } from '../../src/soft-body-gpu.js';

const cloth = (seg = 8) => Geometry.plane(2, 2, seg, seg);
const finite = (b) => { for (let i = 0; i < b.positions.length; i++) if (!Number.isFinite(b.positions[i])) return false; return true; };

test('SoftBody: Cloth が落下し、pin したノードは動かない', () => {
  const g = cloth(6), b = new SoftBody(null, { geometry: g, iterations: 8, substeps: 2 });
  const n = b.nodeCount;
  assert.ok(n > 0 && b.constraintCount > 0, 'nodes/constraints');
  b.pin([0]);
  const p0 = [b.positions[0], b.positions[1], b.positions[2]];
  for (let i = 0; i < 60; i++) b.step(1 / 60);
  assert.ok(finite(b), '非有限値');
  assert.ok(Math.hypot(b.positions[0] - p0[0], b.positions[1] - p0[1], b.positions[2] - p0[2]) < 1e-6, 'pin が動いた');
  const low = Math.min(...Array.from({ length: n }, (_, k) => b.positions[k * 3 + 1]));
  assert.ok(low < -0.2, '落下していない: ' + low);
});

test('SoftBody: stiffness / iterations / substeps を変えても安定（NaN なし）', () => {
  for (const [stiff, it, sub] of [[0.2, 2, 1], [0.9, 12, 3]]) {
    const b = new SoftBody(null, { geometry: cloth(5), material: new SoftBodyMaterial({ stiffness: stiff }), iterations: it, substeps: sub });
    b.pin([0]);
    for (let i = 0; i < 120; i++) b.step(1 / 60);
    assert.ok(finite(b), `NaN stiff=${stiff}`);
    let maxEdge = 0;
    for (const c of b.constraints.slice(0, 50)) {
      const oa = c.a * 3, ob = c.b * 3;
      const d = Math.hypot(b.positions[oa] - b.positions[ob], b.positions[oa + 1] - b.positions[ob + 1], b.positions[oa + 2] - b.positions[ob + 2]);
      maxEdge = Math.max(maxEdge, d / Math.max(1e-6, c.restLength));
    }
    assert.ok(maxEdge < 4, '過度な伸び: ' + maxEdge);
    assert.equal(b.solver.stats.lastSubSteps >= 0, true);
  }
});

test('SoftBody: Plane / Sphere / Box collider を突き抜けない', () => {
  const g = Geometry.sphere(1, 8, 6), b = new SoftBody(null, { geometry: g, iterations: 6, substeps: 2 });
  b.addCollider({ type: 'plane', y: 0 }); b.addCollider({ type: 'sphere', center: [0, 2, 0], radius: 0.6 }); b.addCollider({ type: 'box', min: [-0.3, 4, -0.3], max: [0.3, 4.6, 0.3] });
  for (let i = 0; i < 120; i++) b.step(1 / 60);
  assert.ok(finite(b), 'NaN');
  let below = 0; for (let i = 0; i < b.nodeCount; i++) if (b.positions[i * 3 + 1] < -0.15) below++;
  assert.equal(below, 0, '地面を突き抜けた: ' + below);
  assert.ok(b.solver.stats.contacts >= 0);
});

test('SoftBody: Geometry への反映・法線・bounds', () => {
  const g = cloth(4), b = new SoftBody(null, { geometry: g });
  const before = g.positions.slice();
  b.pin([0]);
  for (let i = 0; i < 30; i++) b.step(1 / 60);
  b.syncGeometry();
  let changed = 0; for (let i = 0; i < g.positions.length; i++) if (Math.abs(g.positions[i] - before[i]) > 1e-5) changed++;
  assert.ok(changed > 10, 'Geometry が更新されない: ' + changed);
  for (let i = 0; i < b.nodeCount; i++) assert.ok(Math.abs(Math.hypot(b.normals[i * 3], b.normals[i * 3 + 1], b.normals[i * 3 + 2]) - 1) < 1e-4, '法線が単位長でない');
  assert.ok(g.bounds.radius > 0);
});

test('SoftBody: Manager / World / モード / Dispose / 既存 API 共存', () => {
  const engine = { renderer: { computeSupported: false } };
  const mgr = new SoftBodyManager(engine);
  const b = mgr.create({ geometry: cloth(3) });
  assert.equal(mgr.effectiveMode, 'cpu');
  assert.equal(b.effectiveMode, 'cpu');
  assert.deepEqual(SOFT_BODY_MODES, ['cpu']);
  assert.equal(SOFT_NODE_STRIDE, SOFT_NODE_FLOATS * 4);
  assert.equal(b.memoryBytes > 0, true);
  const stats = b.statsSnapshot();
  assert.equal(stats.nodes, b.nodeCount);
  assert.equal(mgr.dispose(), true);
  assert.equal(mgr.dispose(), false);
  assert.equal(b.dispose(), true);
});

test('SoftBody GPU: Constraint Coloring は同じ色で Node を共有しない', () => {
  const b = new SoftBody(null, { geometry: cloth(5) });
  const r = colorizeConstraints(b.constraints);
  assert.ok(r.colorCount >= 1);
  assert.equal(r.order.length, b.constraints.length);
  const byColor = new Map();
  for (const idx of r.order) { const c = b.constraints[idx], col = r.colors[idx]; if (!byColor.has(col)) byColor.set(col, new Set()); const set = byColor.get(col); assert.ok(!set.has(c.a) && !set.has(c.b), '色 ' + col + ' で Node が競合'); set.add(c.a); set.add(c.b); }
  assert.equal(r.ranges.reduce((a, x) => a + x.count, 0), b.constraints.length);
});
