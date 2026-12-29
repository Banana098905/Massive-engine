import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RealisticWater, waterReflectionWeight, waterShallowColor, waterPhysicalFresnel, sunGlitterFactor } from '../../src/water.js';
import { createGlassMaterial, glassFresnel, glassReflectionWeight, glassEdgeFactor, glassTintFactor, DEFAULT_GLASS_SETTINGS } from '../../src/glass.js';
import { createMirrorMesh, mirrorEdgeFactor } from '../../src/mirror.js';
import { fresnelF0FromIOR, fresnelFromIOR, surfacePlaneNormal, reflectionPlaneForMesh, obliqueClipProjection, panelEdgeFactor } from '../../src/transparent.js';
import { fragmentSource } from '../../src/shaders.js';
import { Scene, Mesh } from '../../src/node.js';
import { Geometry } from '../../src/geometry.js';

const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;
const vecNear = (a, b, eps = 1e-6) => a.length === b.length && a.every((v, i) => near(v, b[i], eps));

test('mirror mesh: reflectionPlaneForMesh finds the mirror normal at scale (1,1,1)', () => {
  const m = createMirrorMesh(4.2, 4.2, { resolution: 1024 }); // Y スケール細工なし
  m.setPosition(-9.5, 2.4, -5);
  m.setRotationEuler(Math.PI / 2, 0, 0); // 立てた鏡: 法線は +Z
  assert.ok(vecNear(reflectionPlaneForMesh(m).normal, [0, 0, 1], 1e-9), reflectionPlaneForMesh(m).normal.join(','));
});

test('water mesh: reflectionPlaneForMesh finds +Y at scale (1,1,1)', () => {
  const w = new RealisticWater(new Scene(), { size: 36 }); // Y スケール細工なし（波高は設定どおり）
  w.mesh.setPosition(0, 0, -2);
  assert.ok(vecNear(reflectionPlaneForMesh(w.mesh).normal, [0, 1, 0], 1e-9));
});

test('reflectionPlaneForMesh is correct even at scale (1,1,1)', () => {
  const m = createMirrorMesh(4, 3, {});
  m.setPosition(1, 2, 3);
  m.setRotationEuler(Math.PI / 2, 0, 0);
  const plane = reflectionPlaneForMesh(m);
  assert.ok(vecNear(plane.normal, [0, 0, 1], 1e-9), plane.normal.join(','));
  assert.ok(vecNear(plane.point, [1, 2, 3], 1e-9));
  const glassBox = new Mesh(Geometry.box(5, 4.2, 0.12), createGlassMaterial());
  assert.ok(vecNear(reflectionPlaneForMesh(glassBox).normal, [0, 0, 1], 1e-9));
  // 回転した水面相当（XZ 平面を Y 回転）でも法線は +Y
  const w = new RealisticWater(new Scene(), { size: 20 });
  w.mesh.setRotationEuler(0, 0.7, 0);
  assert.ok(vecNear(reflectionPlaneForMesh(w.mesh).normal, [0, 1, 0], 1e-9));
});

test('surfacePlaneNormal uses extents, not basis length alone', () => {
  // 基底長は全部 1 だが厚みは Y=0 → 法線 Y（旧判定は X を選んでいた）
  const identity = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
  assert.deepEqual(surfacePlaneNormal(identity, [36, 0, 36]), [0, 1, 0]);
  assert.deepEqual(surfacePlaneNormal(identity, [5, 4.2, 0.12]), [0, 0, 1]);
});

test('obliqueClipProjection puts the mirror plane on the near plane', () => {
  const nearD = 0.1, farD = 100;
  const P = new Float64Array(16);
  P[0] = 1; P[5] = 1; P[10] = (farD + nearD) / (nearD - farD); P[11] = -1; P[14] = 2 * farD * nearD / (nearD - farD);
  // 反射カメラのビュー空間で鏡平面 z=-5（法線はカメラ側 +Z）
  const M = obliqueClipProjection(P, [0, 0, 1, 5]);
  const ndcZ = (x, y, z) => {
    const cz = M[2] * x + M[6] * y + M[10] * z + M[14];
    const cw = M[3] * x + M[7] * y + M[11] * z + M[15];
    return cz / cw;
  };
  assert.ok(near(ndcZ(0, 0, -5), -1, 1e-9), 'on-plane point maps to near plane');
  assert.ok(near(ndcZ(2, -1, -5), -1, 1e-9), 'whole plane maps to near plane');
  assert.ok(ndcZ(0, 0, -10) > -1, 'behind the mirror is kept');
  assert.ok(ndcZ(0, 0, -1) < -1, 'between reflected camera and mirror is clipped');
  // 元の行列は壊さない
  assert.equal(P[10], (farD + nearD) / (nearD - farD));
});

test('fresnel F0 from IOR matches water and glass', () => {
  assert.ok(near(fresnelF0FromIOR(1.33), 0.0201, 1e-4));
  assert.ok(near(fresnelF0FromIOR(1.5), 0.04, 1e-9));
  assert.equal(fresnelF0FromIOR(1), 0);
  assert.ok(near(fresnelFromIOR(1, 1.5), 0.04, 1e-9));
  assert.ok(near(fresnelFromIOR(0, 1.5), 1, 1e-9));
  assert.ok(near(waterPhysicalFresnel(1), fresnelF0FromIOR(1.33), 1e-12));
  assert.ok(near(glassFresnel(1, { ior: 1.5 }), 0.04, 1e-9));
});

test('water reflection weight: body color survives head-on, mirror at grazing', () => {
  assert.ok(waterReflectionWeight(1, 0.95) < 0.06, 'head-on mostly refraction/body');
  assert.ok(waterReflectionWeight(0.5, 0.95) > 0.1 && waterReflectionWeight(0.5, 0.95) < 0.3);
  assert.ok(near(waterReflectionWeight(0, 0.95), 0.95, 1e-9), 'grazing is a mirror');
  let prev = -1;
  for (let i = 0; i <= 10; i++) { const w = waterReflectionWeight(1 - i / 10, 1); assert.ok(w >= prev); prev = w; }
  assert.equal(waterReflectionWeight(0, 0), 0);
});

test('water shallow color stays blue-green regardless of sky color', () => {
  const sunset = waterShallowColor({ deepColor: '#0a4a63', skyColor: '#f7c489' });
  assert.ok(sunset[2] > sunset[0] && sunset[1] > sunset[0], `not pink: ${sunset}`);
  assert.ok(sunset.every(c => c >= 0 && c <= 1));
});

test('sun glitter factor peaks only near the reflection direction', () => {
  assert.ok(sunGlitterFactor(1, 1) > 5);
  assert.ok(sunGlitterFactor(0.9, 1) < 0.05);
  assert.equal(sunGlitterFactor(0, 1), 0);
  assert.ok(sunGlitterFactor(1, 0) === 0);
});

test('glass reflection weight is visible head-on and strong at grazing', () => {
  const head = glassReflectionWeight(1, {});
  const grazing = glassReflectionWeight(0, {});
  assert.ok(head > 0.05 && head < 0.2, `head-on sheen ${head}`);
  assert.ok(near(grazing, DEFAULT_GLASS_SETTINGS.reflectionStrength, 1e-9));
  assert.ok(glassReflectionWeight(0.3, {}) > head);
});

test('glass tint: colored glass saturates with thickness but does not crush to black', () => {
  const thin = glassTintFactor({ tintColor: '#e8a33d', thickness: 0.1, tintStrength: 0.85 });
  const thick = glassTintFactor({ tintColor: '#e8a33d', thickness: 0.7, tintStrength: 0.85 });
  assert.ok(thick[2] < thin[2], 'blue absorbed more when thick (amber)');
  assert.ok(thick[0] > 0.75, `red channel survives: ${thick[0]}`);
  assert.ok(thick.every(c => c > 0.05 && c <= 1));
});

test('panel edge factors peak at the rim and vanish in the center', () => {
  assert.equal(panelEdgeFactor(0.5, 0.5), 0);
  assert.equal(panelEdgeFactor(0, 0.5), 1);
  assert.ok(glassEdgeFactor(0.01, 0.5) > glassEdgeFactor(0.03, 0.5));
  assert.equal(mirrorEdgeFactor(0.5, 0.5), 0);
  assert.ok(mirrorEdgeFactor(0.005, 0.5) > 0.5);
});

test('SURFACE shader: single block, helpers present, no reversed smoothstep', () => {
  const src = fragmentSource({ SURFACE: true, FOG: true, SHADOW_RECV: true });
  assert.equal((src.match(/u_surfType == 1/g) || []).length, 1);
  assert.equal((src.match(/u_surfType == 2/g) || []).length, 1);
  assert.equal((src.match(/u_surfType == 3/g) || []).length, 1);
  for (const name of ['surfGrad', 'surfDesaturate', 'surfFresnel']) assert.ok(src.includes(name), name);
  // smoothstep(edge0 > edge1) は GLSL で未定義動作
  for (const m of src.matchAll(/smoothstep\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,/g))
    assert.ok(parseFloat(m[1]) < parseFloat(m[2]), m[0]);
  // ガラスは平面反射テクスチャをサンプルしない（平面が違うため）
  const glassBlock = src.slice(src.indexOf('u_surfType == 2'), src.indexOf('u_surfType == 3'));
  assert.ok(!glassBlock.includes('u_reflectTex'));
  // 水の体の色に空色を混ぜない（夕焼けピンクまだら対策）
  const waterBlock = src.slice(src.indexOf('u_surfType == 1'), src.indexOf('u_surfType == 2'));
  assert.ok(waterBlock.includes('vec3 shallow = u_waterShallow;')); // shallowColor 設定そのもの
  assert.ok(src.includes('uniform vec3 u_waterShallow;'));
  assert.ok(waterBlock.includes('surfDesaturate(u_surfColor2'));
});
