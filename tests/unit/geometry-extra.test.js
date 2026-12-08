import test from 'node:test';
import assert from 'node:assert/strict';
import { Geometry } from '../../src/geometry.js';
import { mat4 } from '../../src/math.js';

const unitNormals = g => { for (let i = 0; i < g.normals.length; i += 3) assert.ok(Math.abs(Math.hypot(g.normals[i], g.normals[i + 1], g.normals[i + 2]) - 1) < 1e-5, '法線が単位長でない'); };
/** 三角形の幾何法線（巻き順）が頂点法線と同じ向きか。外向きの面を検証する。 */
const outward = (g, label) => {
  const p = g.positions, n = g.normals, ind = g.indices;
  for (let t = 0; t < g.triangleCount; t++) {
    const a = (ind ? ind[t * 3] : t * 3) * 3, b = (ind ? ind[t * 3 + 1] : t * 3 + 1) * 3, c = (ind ? ind[t * 3 + 2] : t * 3 + 2) * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const mx = (n[a] + n[b] + n[c]) / 3, my = (n[a + 1] + n[b + 1] + n[c + 1]) / 3, mz = (n[a + 2] + n[b + 2] + n[c + 2]) / 3;
    assert.ok(nx * mx + ny * my + nz * mz > 0, `${label}: 三角形 ${t} の巻き順が法線と逆`);
  }
};
test('Geometry: 全プリミティブの面は外向き（巻き順と法線が一致）', () => {
  for (const [name, g] of [['box', Geometry.box()], ['sphere', Geometry.sphere(1)], ['plane', Geometry.plane()], ['cylinder', Geometry.cylinder()], ['torus', Geometry.torus(1, .3)], ['capsule', Geometry.capsule(.5, 1)], ['cone', Geometry.cone(.7, 1.5)], ['circle', Geometry.circle(1)], ['ring', Geometry.ring(.4, 1)]]) outward(g, name);
});

test('Geometry: torus は外周と管の範囲に収まり、法線は単位長', () => {
  const g = Geometry.torus(2, 0.5, 12, 24);
  assert.equal(g.vertexCount, 13 * 25); assert.equal(g.triangleCount, 12 * 24 * 2);
  assert.ok(Math.abs(g.bounds.max[0] - 2.5) < 1e-6 && Math.abs(g.bounds.max[1] - 0.5) < 1e-6);
  unitNormals(g);
});

test('Geometry: capsule は半長+半径の高さ、cone/circle/ring の形状が正しい', () => {
  const cap = Geometry.capsule(0.5, 2, 6, 12);
  assert.ok(Math.abs(cap.bounds.max[1] - 1.5) < 1e-6 && Math.abs(cap.bounds.min[1] + 1.5) < 1e-6);
  assert.ok(Math.abs(cap.bounds.max[0] - 0.5) < 1e-6); unitNormals(cap);
  const cone = Geometry.cone(1, 2, 16);
  assert.ok(Math.abs(cone.bounds.max[0] - 1) < 1e-6 && Math.abs(cone.bounds.max[1] - 1) < 1e-6); unitNormals(cone);
  const cir = Geometry.circle(3, 16); assert.equal(cir.triangleCount, 16); assert.ok(Math.abs(cir.bounds.max[0] - 3) < 1e-6);
  const ring = Geometry.ring(1, 2, 16); assert.equal(ring.triangleCount, 32); assert.ok(Math.abs(ring.bounds.min[0] + 2) < 1e-6 && Math.abs(ring.bounds.max[0] - 2) < 1e-6);
});

test('Geometry: fromParams は新プリミティブを再生成できる', () => {
  for (const g of [Geometry.torus(), Geometry.cone(), Geometry.capsule(), Geometry.circle(), Geometry.ring()]) {
    const h = Geometry.fromParams(g.params);
    assert.equal(h.vertexCount, g.vertexCount); assert.equal(h.name, g.name);
  }
});

test('Geometry: applyMatrix は位置と法線を変換する', () => {
  const g = Geometry.plane(2, 2), m = mat4.create();
  mat4.compose(m, [5, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
  g.applyMatrix(m);
  assert.ok(Math.abs(g.bounds.center[0] - 5) < 1e-6);
  unitNormals(g);
  const r = Geometry.plane(1, 1), rot = mat4.create();
  const q = [0, Math.SQRT1_2, 0, Math.SQRT1_2]; // Y軸90度
  mat4.compose(rot, [0, 0, 0], q, [1, 1, 1]); r.applyMatrix(rot);
  assert.ok(Math.abs(Math.abs(r.normals[1]) - 1) < 1e-6); // 法線 +Y は回転後 +X/-X ではなく面内？ Y軸回転なので +Y のまま
});

test('Geometry: weldVertices は重複頂点を統合し元を変更しない', () => {
  const soup = new Geometry({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1] });
  const w = soup.weldVertices();
  assert.equal(soup.vertexCount, 6); assert.equal(w.vertexCount, 4); assert.equal(w.triangleCount, 2);
  assert.deepEqual(Array.from(w.indices), [0, 1, 2, 1, 2, 3]);
  const precise = new Geometry({ positions: [0, 0, 0, 0.0000001, 0, 0, 0, 1, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1] });
  assert.equal(precise.weldVertices({ precision: 6 }).vertexCount, 2); assert.equal(precise.weldVertices({ precision: 9 }).vertexCount, 3);
});

test('Geometry: toNonIndexed と flipWinding', () => {
  const box = Geometry.box(), ni = box.toNonIndexed();
  assert.equal(ni.indices, null); assert.equal(ni.vertexCount, box.triangleCount * 3); assert.equal(ni.triangleCount, box.triangleCount);
  const plane = Geometry.plane(1, 1), before = plane.normals[1];
  plane.flipWinding();
  assert.equal(plane.normals[1], -before);
  const a = plane.indices[1], b = plane.indices[2]; assert.ok(a !== b);
  // 反転後に法線を再計算すると -Y になる
  plane.computeNormals(); assert.ok(plane.normals[1] < -0.99);
});
