import test from 'node:test';
import assert from 'node:assert/strict';
import { sunVector, sunAnglesFromVector, sunAnglesFromTime, sunLighting, DayNightCycle, SkySystem, Scene, DirectionalLight, AmbientLight, SpotLight, PointLight, PostProcessPipeline, TONEMAP_MODES, serializeScene, deserializeScene } from '../../src/index.js';
import { fragmentSource, MAX_SPOT, MAX_SHADOW_POINT, MAX_SHADOW_SPOT } from '../../src/shaders.js';

const close = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} != ${b}`);
const vec = (a, b) => a.forEach((v, i) => close(v, b[i]));

test('sun: azimuth basis (0=-Z, +90=+X) and elevation', () => {
  vec(sunVector(0, 0), [0, 0, -1]); vec(sunVector(90, 0), [1, 0, 0]); vec(sunVector(-90, 0), [-1, 0, 0]);
  vec(sunVector(180, 0), [0, 0, 1]); vec(sunVector(-180, 0), [0, 0, 1]); vec(sunVector(37, 90), [0, 1, 0]);
  const r = sunAnglesFromVector(...sunVector(-123, 34)); close(r.azimuthDeg, -123); close(r.elevationDeg, 34);
});
test('sun: time track matches DayNightCycle (6h east, 12h south and high)', () => {
  close(sunAnglesFromTime(6).elevationDeg, 0); assert.ok(sunAnglesFromTime(6).azimuthDeg > 70);
  assert.ok(sunAnglesFromTime(12).elevationDeg > 70); close(Math.abs(sunAnglesFromTime(12).azimuthDeg), 180);
  assert.ok(sunAnglesFromTime(0).elevationDeg < -60);
});
test('sunLighting: monotonic, boundaries, NaN', () => {
  let pi = 0, pa = 0, pd = 0;
  for (let e = -2; e <= 90; e += 0.5) { const l = sunLighting(e); assert.ok(l.sunIntensity >= pi - 1e-9, 'sun ' + e); assert.ok(l.ambientIntensity >= pa - 1e-9); assert.ok(l.daylight >= pd - 1e-9); pi = l.sunIntensity; pa = l.ambientIntensity; pd = l.daylight; }
  assert.equal(sunLighting(-99).elevationDeg, -10); assert.equal(sunLighting(999).elevationDeg, 90);
  for (const v of [NaN, undefined, Infinity]) { const l = sunLighting(v, v); assert.ok([l.sunIntensity, ...l.skyTop, ...l.fogColor].every(Number.isFinite)); }
  const night = sunLighting(-10, 0); assert.ok(night.moon && night.sunIntensity > 0.1 && night.ambientIntensity >= 0.28); close(night.starOpacity, 1); close(night.discVisibility, 0);
  close(night.lightElevationDeg, 35); close(Math.abs(night.lightAzimuthDeg), 180);
  const eve = sunLighting(5); assert.ok(eve.skyHorizon[0] > eve.skyHorizon[2], 'evening horizon is warm');
  assert.ok(sunLighting(60).skyTop[2] > sunLighting(60).skyTop[0], 'noon zenith is blue');
});
test('DayNightCycle.setSunAngles survives time updates; clearSunAngles restores', () => {
  const scene = new Scene(), sun = new DirectionalLight(), ambient = new AmbientLight();
  const c = new DayNightCycle({ scene, sun, ambient, time: 12, dayLength: 24 });
  const timeDir = Array.from(sun.direction);
  c.setSunAngles(90, 30); vec(Array.from(sun.direction), sunVector(90, 30).map(v => -v));
  c.update(3); vec(Array.from(sun.direction), sunVector(90, 30).map(v => -v));
  c.setTime(12).clearSunAngles(); vec(Array.from(sun.direction), timeDir);
  assert.throws(() => c.setSunAngles(NaN, 0), TypeError);
});
test('SkySystem: sun disc is off by default, hidden below horizon', () => {
  const scene = new Scene(), sky = new SkySystem(scene);
  assert.equal(sky.mesh.material.sunDisc, undefined);
  sky.setSunDisc({ sizeDeg: 999, glow: -1 }); const d = sky.mesh.material.sunDisc;
  assert.equal(d.sizeDeg, 30); assert.equal(d.glow, 0);
  sky.setSunAngles(0, 20); close(d.visibility, 1); sky.setSunAngles(0, -10); close(d.visibility, 0);
  assert.throws(() => sky.setSunDisc({ sizeDeg: NaN }), TypeError);
});
test('SpotLight: clamps, validates, collected, serialized', () => {
  const s = new SpotLight(0xffffff, 2, 10, { angle: 200, penumbra: 5, castShadow: true });
  assert.equal(s.angle, 80); assert.equal(s.penumbra, 1);
  assert.throws(() => new SpotLight(0xffffff, 1, 0), RangeError);
  const scene = new Scene(); scene.add(s); const p = new PointLight(); p.castShadow = true; scene.add(p);
  assert.equal(scene.collect().lights.length, 2);
  const back = deserializeScene(serializeScene(scene).json);
  const found = back.root.collect().lights; assert.deepEqual(found.map(l => l.type).sort(), ['PointLight', 'SpotLight']); assert.ok(found.every(l => l.castShadow));
  assert.ok(MAX_SPOT >= MAX_SHADOW_SPOT && MAX_SHADOW_POINT === 2);
});
test('shaders: unused features are absent; used features present', () => {
  const plain = fragmentSource({});
  for (const k of ['u_spotPos', 'u_localMap', 'u_sunDir']) assert.ok(!plain.includes(k), k);
  const full = fragmentSource({ SPOT: true, LSHADOW: true, SHADOW_RECV: true, SUNDISC: true });
  for (const k of ['u_spotPos', 'u_localMap', 'u_sunDir', 'u_shadowSoft', 'u_shadowDark']) assert.ok(full.includes(k), k);
  assert.ok(fragmentSource({ SHADOW_RECV: true, CSM: true }).includes('cascadeShadow(N, ci + 1)'));
});
test('post: toneMapping / bloom / ao validation', () => {
  const p = new PostProcessPipeline();
  for (const n of ['toneMapping', 'bloom', 'ao']) assert.equal(p.effects.get(n).enabled, false);
  assert.equal(p.active, false);
  p.setEffect('toneMapping', { enabled: true, exposure: 99 }); assert.equal(p.effects.get('toneMapping').exposure, 16);
  for (const mode of TONEMAP_MODES) p.setEffect('toneMapping', { mode });
  assert.throws(() => p.setEffect('toneMapping', { mode: 'none' }), RangeError);
  p.setEffect('bloom', { threshold: -1, intensity: 9, iterations: 0 }); assert.deepEqual([p.effects.get('bloom').threshold, p.effects.get('bloom').intensity, p.effects.get('bloom').iterations], [0, 5, 1]);
  p.setEffect('ao', { strength: 9, radius: 0 }); assert.deepEqual([p.effects.get('ao').strength, p.effects.get('ao').radius], [3, 0.05]);
  assert.throws(() => p.setEffect('ao', { radius: NaN }), TypeError);
});
