/*
 * CPU HZB（Hierarchical Z-Buffer）の単体テスト（P4-A）。
 * GPU 実装の参照であり、実 GPU の HZB 生成は tests/browser/run-occlusion.mjs で検証する。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { HierarchicalZBuffer, OCCLUSION_MODES } from '../../src/hzb.js';
import { PerspectiveCamera } from '../../src/node.js';

const mkCamera = (pos = [0, 0, 10], target = [0, 0, 0], aspect = 1) => { const c = new PerspectiveCamera(60, 0.1, 100); c.setPosition(...pos); c.lookAt(...target); c.updateCamera(aspect); return c; };
const fill = (w, h, v) => new Float32Array(w * h).fill(v);

test('HZB: 2x2 最大集約でピラミッドを作る（標準 Z）', () => {
  const depth = new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7]);
  const hzb = new HierarchicalZBuffer(4, 4);
  hzb.buildFromDepth(depth);
  assert.equal(hzb.mipCount, 2);
  assert.equal(hzb.level0Width, 2); assert.equal(hzb.level0Height, 2);
  const close = (a, b) => Math.abs(a - b) < 1e-6;
  [0.6, 0.8, 1.0, 0.7].forEach((v, i) => assert.ok(close(hzb.levels[0].data[i], v), 'level0[' + i + ']=' + hzb.levels[0].data[i]));
  assert.ok(close(hzb.levels[1].data[0], 1.0));
  assert.ok(close(hzb.sample(0, 0, 0), 0.6)); assert.ok(close(hzb.sample(1, 0, 0), 1.0));
  assert.ok(close(hzb.sample(99, 99, 99), 1.0), '範囲外は clamp');
});

test('HZB: Reversed-Z では最小集約', () => {
  const hzb = new HierarchicalZBuffer(2, 2, { reversedZ: true });
  hzb.buildFromDepth(new Float32Array([0.8, 0.9, 0.7, 0.6]));
  assert.equal(hzb.mipCount, 1, '2x2 は 1 階層');
  assert.ok(Math.abs(hzb.levels[0].data[0] - 0.6) < 1e-6);
});

test('HZB: Sphere 遮蔽判定（近い遮蔽物 / 空 / 手前 / 大きすぎる物）', () => {
  const cam = mkCamera(), vp = cam.viewProjection;
  const near = new HierarchicalZBuffer(64, 64); near.buildFromDepth(fill(64, 64, 0.1));
  const empty = new HierarchicalZBuffer(64, 64); empty.buildFromDepth(fill(64, 64, 1.0));
  const sphere = [[0, 0, 0], 0.5];
  assert.equal(near.isSphereOccluded(sphere[0], sphere[1], vp), true, 'near 遮蔽物の後ろ');
  assert.equal(empty.isSphereOccluded(sphere[0], sphere[1], vp), false, '空の深度');
  assert.equal(near.isSphereOccluded(sphere[0], sphere[1], vp, { bias: 0.9 }), false, 'bias で保守的に');
  assert.equal(near.isSphereOccluded(sphere[0], 8, vp), false, '画面を覆う大きな球は判定しない');
  // カメラの後ろは判定しない
  assert.equal(near.isSphereOccluded([0, 0, 20], 0.5, vp), false);
  // カメラを動かすと投影が変わる（同じ HZB でも判定が変わり得る）
  const cam2 = mkCamera([0, 0, -10], [0, 0, 0]);
  assert.equal(near.isSphereOccluded([0, 0, 0], 0.5, cam2.viewProjection), true);
});

test('HZB: AABB 遮蔽判定と境界（手前は残す）', () => {
  const cam = mkCamera(), vp = cam.viewProjection;
  const hzb = new HierarchicalZBuffer(64, 64); hzb.buildFromDepth(fill(64, 64, 0.5));
  const box = [[-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]];
  assert.equal(hzb.isAABBOccluded(box[0], box[1], vp), true, '遮蔽物より奥');
  const front = [[-0.2, -0.2, 9.0], [0.2, 0.2, 9.5]];
  assert.equal(hzb.isAABBOccluded(front[0], front[1], vp), false, '遮蔽物より手前');
});

test('HZB: 入力検証と resize/dispose', () => {
  assert.throws(() => new HierarchicalZBuffer(0, 10), RangeError);
  const hzb = new HierarchicalZBuffer(8, 8);
  assert.throws(() => hzb.buildFromDepth(new Float32Array(10)), RangeError);
  hzb.resize(16, 4);
  assert.equal(hzb.width, 16); assert.equal(hzb.height, 4);
  assert.equal(hzb.level0Width, 8); assert.equal(hzb.level0Height, 2);
  hzb.dispose(); assert.equal(hzb.levels.length, 0);
  assert.deepEqual(OCCLUSION_MODES, ['off', 'gpu', 'cpu', 'auto']);
});
