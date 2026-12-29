/* R2 反射プローブ（2026-12-29） */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ReflectionProbe, normalizeReflectionProbeOptions, reflectionProbeWeightAt, boxProjectDirection, selectReflectionProbes, cubeFacesToEquirect } from '../../src/reflection-probe.js';
import { Scene, Mesh, Group } from '../../src/node.js';
import { Geometry } from '../../src/geometry.js';
import { Material } from '../../src/material.js';
import { fragmentSource } from '../../src/shaders.js';

function constEnvData(w = 32, h = 16, rgb = [1, 1, 1]) {
  const d = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) { d[i * 3] = rgb[0]; d[i * 3 + 1] = rgb[1]; d[i * 3 + 2] = rgb[2]; }
  return { width: w, height: h, data: d };
}

test('設定正規化: 解像度は許容値へ、更新方式は既定once、不正値はクランプ', () => {
  const o = normalizeReflectionProbeOptions({ resolution: 100, updateMode: 'bogus', blendDistance: -5, size: [0, 8, 12] });
  assert.equal(o.resolution, 128);
  assert.equal(o.updateMode, 'once');
  assert.equal(o.blendDistance, 0);
  assert.equal(o.size[0], 0.1);
  assert.equal(normalizeReflectionProbeOptions({ resolution: 256 }).resolution, 256);
  assert.equal(normalizeReflectionProbeOptions({ updateMode: 'interval' }).updateMode, 'interval');
});

test('重み: 箱の中は1、外はブレンド距離で0へ、無効は0', () => {
  const probe = new ReflectionProbe({ size: [10, 6, 10], blendDistance: 4 });
  probe.setPosition(0, 0, 0);
  assert.equal(reflectionProbeWeightAt(probe, [0, 0, 0]), 1);
  assert.equal(reflectionProbeWeightAt(probe, [5, 3, 5]), 1);
  const mid = reflectionProbeWeightAt(probe, [7, 0, 0]); // 箱端から2m = 半分
  assert.ok(Math.abs(mid - 0.5) < 1e-9, 'mid ' + mid);
  assert.equal(reflectionProbeWeightAt(probe, [9, 0, 0]), 0);
  assert.equal(reflectionProbeWeightAt(probe, [100, 0, 0]), 0);
  probe.enabled = false;
  assert.equal(reflectionProbeWeightAt(probe, [0, 0, 0]), 0);
});

test('箱投影: 室内の壁へ向かう方向がプローブ基準へ直る', () => {
  const probe = new ReflectionProbe({ size: [10, 6, 10] });
  probe.setPosition(0, 0, 0);
  // 箱の右寄り (4,0,0) から +X へ反射 → 交点は (5,0,0)、方向は +X のまま
  assert.deepEqual(boxProjectDirection(probe, [4, 0, 0], [1, 0, 0]).map(v => +v.toFixed(6)), [1, 0, 0]);
  // (4,0,0) から斜め +X+Z → 交点は x=5 の面 (5,0,1)、方向は (5,0,1) 正規化
  const d = boxProjectDirection(probe, [4, 0, 0], [1, 0, 1]);
  const expect = [5, 0, 1].map(v => v / Math.hypot(5, 1));
  assert.ok(Math.abs(d[0] - expect[0]) < 1e-9 && Math.abs(d[2] - expect[2]) < 1e-9, JSON.stringify(d));
  // 箱投影OFFなら元の方向
  probe.boxProjection = false;
  const raw = boxProjectDirection(probe, [4, 0, 0], [1, 0, 1]);
  assert.ok(Math.abs(raw[0] - Math.SQRT1_2) < 1e-9);
});

test('選択: 環境が無い・範囲外は選ばれず、最大2つまで重み順', () => {
  const mk = (x, env) => {
    const p = new ReflectionProbe({ size: [10, 6, 10], blendDistance: 2 });
    p.setPosition(x, 0, 0);
    if (env) p.setEnvironment(constEnvData());
    return p;
  };
  const a = mk(0, true), b = mk(1, true), c = mk(2, true), noEnv = mk(0, false), far = mk(100, true);
  const sel = selectReflectionProbes([a, b, c, noEnv, far], [0, 0, 0]);
  assert.equal(sel.length, 2);
  assert.ok(sel.every(x => x.probe.environment));
  assert.equal(selectReflectionProbes([noEnv, far], [0, 0, 0]).length, 0);
  assert.equal(selectReflectionProbes([], [0, 0, 0]).length, 0);
});

test('更新方式: once/manualはinvalidateまで、intervalは間隔、everyFrameは常時', () => {
  const p = new ReflectionProbe({ updateMode: 'once' });
  assert.equal(p.shouldCapture(0), true); // 初回
  p.needsUpdate = false;
  assert.equal(p.shouldCapture(100), false);
  p.invalidate();
  assert.equal(p.shouldCapture(100), true);
  p.needsUpdate = false; p.updateMode = 'manual';
  assert.equal(p.shouldCapture(1000), false);
  p.updateMode = 'interval'; p.updateInterval = 2; p.lastCaptureTime = 10;
  assert.equal(p.shouldCapture(11), false);
  assert.equal(p.shouldCapture(12), true);
  p.updateMode = 'everyFrame';
  assert.equal(p.shouldCapture(12), true);
  p.enabled = false;
  assert.equal(p.shouldCapture(12), false);
});

test('6面→equirect: 面の色が正しい方向へ入る（左右反転しない）', () => {
  const res = 16;
  const face = rgb => { const a = new Uint8Array(res * res * 4); for (let i = 0; i < res * res; i++) { a[i * 4] = rgb[0]; a[i * 4 + 1] = rgb[1]; a[i * 4 + 2] = rgb[2]; a[i * 4 + 3] = 255; } return a; };
  // +X面だけ赤、他は黒
  const faces = [face([255, 0, 0]), face([0, 0, 0]), face([0, 0, 0]), face([0, 0, 0]), face([0, 0, 0]), face([0, 0, 0])];
  const eq = cubeFacesToEquirect(faces, res);
  assert.equal(eq.width, res * 2); assert.equal(eq.height, res);
  const at = (dir) => {
    const u = Math.atan2(dir[2], dir[0]) / (2 * Math.PI) + 0.5;
    const v = 1 - Math.acos(dir[1]) / Math.PI;
    const x = Math.min(eq.width - 1, (u * eq.width) | 0), y = Math.min(eq.height - 1, (v * eq.height) | 0);
    const o = (y * eq.width + x) * 3;
    return [eq.data[o], eq.data[o + 1], eq.data[o + 2]];
  };
  assert.ok(at([1, 0, 0])[0] > 0.9, '+X is red ' + at([1, 0, 0]));
  assert.ok(at([-1, 0, 0])[0] < 0.1, '-X is black');
  assert.ok(at([0, 1, 0])[0] < 0.1, '+Y is black');
  // +X面の右半分（カメラ右=+Z側）だけ白くすると、+X+Z方向が明るく +X-Z方向が暗い
  const grad = new Uint8Array(res * res * 4);
  for (let y = 0; y < res; y++) for (let x = 0; x < res; x++) {
    const o = (y * res + x) * 4, v = x >= res / 2 ? 255 : 0;
    grad[o] = grad[o + 1] = grad[o + 2] = v; grad[o + 3] = 255;
  }
  const eq2 = cubeFacesToEquirect([grad, face([0,0,0]), face([0,0,0]), face([0,0,0]), face([0,0,0]), face([0,0,0])], res);
  const at2 = (dir) => {
    const u = Math.atan2(dir[2], dir[0]) / (2 * Math.PI) + 0.5;
    const v = 1 - Math.acos(dir[1]) / Math.PI;
    const x = Math.min(eq2.width - 1, (u * eq2.width) | 0), y = Math.min(eq2.height - 1, (v * eq2.height) | 0);
    return eq2.data[(y * eq2.width + x) * 3];
  };
  const n = Math.hypot(1, 0.6);
  assert.ok(at2([1 / n, 0, 0.6 / n]) > 0.8, '+X+Z bright ' + at2([1 / n, 0, 0.6 / n]));
  assert.ok(at2([1 / n, 0, -0.6 / n]) < 0.2, '+X-Z dark ' + at2([1 / n, 0, -0.6 / n]));
  assert.throws(() => cubeFacesToEquirect([face([0,0,0])], res), TypeError);
});

test('Scene.collect: プローブが集まり、既存の呼び方も壊れない', () => {
  const scene = new Scene();
  const probe = new ReflectionProbe({});
  probe.setPosition(1, 2, 3);
  scene.add(probe);
  scene.add(new Mesh(Geometry.box(1, 1, 1), new Material({})));
  const lists = scene.collect();
  assert.equal(lists.probes.length, 1);
  assert.equal(lists.meshes.length, 1);
  // 旧形式の out（probes無し）でも落ちない
  const old = { lights: [], meshes: [], instanced: [] };
  scene.collect(old);
  assert.equal(old.probes.length, 1);
  // 親グループの位置も反映される
  const g = new Group('g'); g.setPosition(10, 0, 0);
  const p2 = new ReflectionProbe({}); p2.setPosition(1, 0, 0); g.add(p2); scene.add(g);
  assert.deepEqual(p2.worldPosition(), [11, 0, 0]);
});

test('シェーダ: PROBE有無で構造が正しく、既定は従来どおり', () => {
  const plain = fragmentSource({ PBR: true, IBL: true });
  assert.ok(!plain.includes('u_probeMap'));
  const withProbe = fragmentSource({ PBR: true, IBL: true, BRDFLUT: true, PROBE: true });
  assert.ok(withProbe.includes('uniform sampler2D u_probeMap[2]'));
  assert.ok(withProbe.includes('probeWeight(pi)'));
  assert.ok(withProbe.includes('probeDir(pi, R)'));
  const glass = fragmentSource({ SURFACE: true, IBL: true, PROBE: true });
  assert.ok(glass.includes('probeSample(pi, probeDir(pi, R)'));
  for (const src of [plain, withProbe, glass]) {
    let depth = 0;
    for (const ch of src) { if (ch === '{') depth++; if (ch === '}') depth--; assert.ok(depth >= 0); }
    assert.equal(depth, 0);
    assert.equal((src.match(/void main\(\)/g) || []).length, 1);
  }
});

test('setEnvironment: equirectデータから事前フィルタ済み環境になる', () => {
  const p = new ReflectionProbe({});
  p.setEnvironment(constEnvData(64, 32, [0.5, 0.25, 0.125]));
  assert.ok(p.environment);
  assert.equal(p.environment.prefiltered, true);
  assert.equal(p.needsUpdate, false);
});
