import test from 'node:test';
import assert from 'node:assert/strict';
import { SoftwareOcclusionCuller } from '../../src/occlusion.js';
import { PerspectiveCamera, Mesh, InstancedMesh, Scene } from '../../src/node.js';
import { Geometry } from '../../src/geometry.js';

const mkCam = () => { const c = new PerspectiveCamera(50, 0.1, 1000); c.setPosition(0, 0, 0); c.lookAt(0, 0, -10); return c; };
const mkCuller = (boxes) => { const oc = new SoftwareOcclusionCuller({ width: 80, height: 60 }); for (const b of boxes) oc.addOccluder(b); oc.update(mkCam(), { aspect: 1 }); return oc; };
const meshAt = (x, y, z, s = 1) => { const m = new Mesh(Geometry.box(s, s, s)); m.setPosition(x, y, z); return m; };
const WALL = [-1, -1, -5.2, 1, 1, -5];

test('Occlusion: 壁の真後ろは隠れ、壁の横・手前・大きすぎる物は見える', () => {
  const oc = mkCuller([WALL]);
  assert.equal(oc.isVisible(meshAt(0.5, 0, -10)), false, '壁の後ろが隠れない');
  assert.equal(oc.isVisible(meshAt(3, 0, -10)), true, '壁の横が隠された');
  assert.equal(oc.isVisible(meshAt(0, 0, -3)), true, '壁より手前が隠された');
  assert.equal(oc.isVisible(meshAt(2.2, 0, -10)), true, '壁の端からはみ出す物が隠された');
  assert.equal(oc.isVisible(meshAt(0, 0, -10, 10)), true, '壁より大きい物が隠された');
  assert.ok(oc.stats.culled >= 1 && oc.stats.tested >= 1);
});

test('Occlusion: カメラがオクルーダ内部なら何も隠さない（安全側）', () => {
  const oc = mkCuller([[-2, -2, -2, 2, 2, 2]]);
  assert.equal(oc.isVisible(meshAt(0, 0, -10)), true);
  assert.equal(oc.stats.culled, 0);
});

test('Occlusion: 半透明メッシュは collectOccluders の対象外、大きい不透明だけ集まる', () => {
  const scene = new Scene(), big = new Mesh(Geometry.box(10, 10, 10)), small = new Mesh(Geometry.box(1, 1, 1)), glass = new Mesh(Geometry.box(10, 10, 10));
  glass.material.transparent = true; scene.add(big, small, glass);
  const oc = new SoftwareOcclusionCuller(); oc.collectOccluders(scene, { minRadius: 2 });
  assert.equal(oc.occluders.size, 1); assert.ok(oc.occluders.has(big));
});

test('Occlusion: InstancedMesh の AABB は全インスタンスを包む', () => {
  const im = new InstancedMesh(Geometry.box(1, 1, 1), undefined, { count: 3 });
  im.setPositionAt(0, 0, 0, 0); im.setPositionAt(1, 10, 0, -5); im.setPositionAt(2, -10, 0, -5);
  const b = new SoftwareOcclusionCuller().getAABB(im);
  assert.ok(b.min[0] <= -10.5 + 1e-6 && b.max[0] >= 10.5 - 1e-6 && b.min[1] <= -0.5 && b.max[1] >= 0.5 && b.max[2] >= 0.5);
});

test('Occlusion: 画面外は可視でない', () => {
  const oc = mkCuller([WALL]);
  assert.equal(oc.isVisible(meshAt(1000, 0, -10)), false);
});

test('Occlusion: ランダムシーンで「隠れた」判定は AABB の全隅と中心が実際に遮られている（誤除外なし）', () => {
  let s = 12345; const R = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  const cam = mkCam(), camPos = cam.getWorldPosition();
  const rayBox = (o, d, min, max) => { let t0 = 0, t1 = Infinity; for (let k = 0; k < 3; k++) { if (Math.abs(d[k]) < 1e-12) { if (o[k] < min[k] || o[k] > max[k]) return Infinity; continue; } let a = (min[k] - o[k]) / d[k], b = (max[k] - o[k]) / d[k]; if (a > b) [a, b] = [b, a]; t0 = Math.max(t0, a); t1 = Math.min(t1, b); if (t0 > t1) return Infinity; } return t1 < 0 ? Infinity : t0; };
  const boxes = []; for (let k = 0; k < 6; k++) { const x = (R() - .5) * 8, y = (R() - .5) * 8, z = -3 - R() * 9, sx = 0.5 + R() * 3, sy = 0.5 + R() * 3, sz = 0.5 + R() * 1; boxes.push([x - sx, y - sy, z - sz, x + sx, y + sy, z + sz]); }
  const oc = new SoftwareOcclusionCuller({ width: 100, height: 80 }); for (const b of boxes) oc.addOccluder(b); oc.update(cam, { aspect: 1 });
  let culled = 0, checked = 0;
  for (let n = 0; n < 300; n++) {
    const x = (R() - .5) * 10, y = (R() - .5) * 10, z = -6 - R() * 14, sx = 0.1 + R() * 2, sy = 0.1 + R() * 2, sz = 0.1 + R() * 2;
    const min = [x - sx, y - sy, z - sz], max = [x + sx, y + sy, z + sz];
    if (oc.isVisible({ min, max }) === true) continue;
    culled++;
    for (const c of [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1], [.5, .5, .5]]) {
      const q = [c[0] ? max[0] : min[0], c[1] ? max[1] : min[1], c[2] ? max[2] : min[2]];
      // 画面外の点は描画されないので検証しない（カリングは画面内の部分だけで正しければよい）
      const vp = cam.viewProjection, w = vp[3] * q[0] + vp[7] * q[1] + vp[11] * q[2] + vp[15];
      const nx = (vp[0] * q[0] + vp[4] * q[1] + vp[8] * q[2] + vp[12]) / w, ny = (vp[1] * q[0] + vp[5] * q[1] + vp[9] * q[2] + vp[13]) / w;
      if (nx < -1 || nx > 1 || ny < -1 || ny > 1) continue;
      const d = [q[0] - camPos[0], q[1] - camPos[1], q[2] - camPos[2]], dist = Math.hypot(...d), u = [d[0] / dist, d[1] / dist, d[2] / dist];
      let blocked = false; for (const b of boxes) { const t = rayBox(camPos, u, [b[0], b[1], b[2]], [b[3], b[4], b[5]]); if (t >= 0 && t <= dist + 1e-9) { blocked = true; break; } }
      assert.ok(blocked, `隠れたと判定されたが点 ${q} は遮られていない (occludee ${min}..${max})`);
      checked++;
    }
  }
  assert.ok(culled > 0, 'ランダムシーンで 1 つも隠れなかった（テストの意味なし）'); assert.ok(checked > 0);
});
