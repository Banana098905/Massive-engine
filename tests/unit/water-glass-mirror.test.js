import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeWaterSettings, waterDepthColor, foamFactor, causticsPattern, RippleField, RealisticWater, createWaterMaterial } from '../../src/water.js';
import { normalizeGlassSettings, glassTintFactor, refractionOffset, frostBlurRadius, createGlassMaterial } from '../../src/glass.js';
import { normalizeMirrorSettings, createMirrorMesh, MIRROR_RESOLUTIONS } from '../../src/mirror.js';
import { fresnelSchlick, reflectionMatrix, reflectPoint, reflectDirection, sortTransparent } from '../../src/transparent.js';
import { Scene } from '../../src/node.js';

test('water settings clamp to SPEC ranges', () => {
  const s = normalizeWaterSettings({ normalStrength: 9, flowSpeed: -1, reflectionStrength: 2, refractionStrength: -1, flowDirectionDeg: 400, reflectionResolution: 999 });
  assert.equal(s.normalStrength, 2); assert.equal(s.flowSpeed, 0); assert.equal(s.reflectionStrength, 1);
  assert.equal(s.refractionStrength, 0); assert.equal(s.flowDirectionDeg, 40); assert.equal(s.reflectionResolution, 512);
});
test('water reflection resolution 0 disables reflection', () => {
  const w = new RealisticWater(new Scene(), { size: 20, water: { reflectionResolution: 0 } });
  assert.equal(w.reflection, false);
});
test('depth color gets deeper/darker with depth', () => {
  const shallow = waterDepthColor(0), deep = waterDepthColor(30);
  assert.ok(deep[0] < shallow[0] && deep[2] < shallow[2]);
});
test('foam factor fades from shore and respects width 0', () => {
  assert.ok(foamFactor(0) > foamFactor(0.3)); assert.equal(foamFactor(5), 0);
  assert.equal(foamFactor(0, { foamWidth: 0 }), 0);
});
test('caustics alternative pattern is bounded', () => {
  for (let i = 0; i < 50; i++) { const v = causticsPattern(i * 0.7, i * 1.3, i * 0.1); assert.ok(v >= 0 && v <= 1); }
});
test('ripple field expands, samples and expires', () => {
  const f = new RippleField(); f.addRipple(0, 0, { size: 1, life: 1 });
  f.update(0.2); assert.ok(Math.abs(f.sample(0.45, 0)) > 0);
  f.update(1); assert.equal(f.ripples.length, 0); assert.equal(f.sample(0, 0), 0);
});
test('ripple uniform array is fixed size', () => {
  const f = new RippleField(); f.addRipple(1, 2); assert.equal(f.toUniformArray().length, 32);
});
test('RealisticWater serialize v3 round-trips and restores v1/v2', () => {
  const w = new RealisticWater(new Scene(), { size: 20, water: { reflectionStrength: 0.4 } });
  const s = w.serialize(); assert.equal(s.version, 3); // R4
  const w2 = new RealisticWater(new Scene(), { size: 20 }); w2.restore(s);
  assert.equal(w2.settings.reflectionStrength, 0.4);
  w2.restore({ version: 1, size: 20, height: 1, waveAmplitude: 0.1, waveFrequency: 0.3, waveLength: 10, time: 0 });
  assert.equal(w2.height, 1);
});
test('water material carries surface settings', () => {
  const m = createWaterMaterial({ foamStrength: 0.2 });
  assert.equal(m.surface.type, 'water'); assert.equal(m.surface.settings.foamStrength, 0.2); assert.equal(m.depthWrite, false);
});
test('glass settings clamp ior and frost', () => {
  const s = normalizeGlassSettings({ ior: 5, frost: 2, droplet: -1 });
  assert.equal(s.ior, 2); assert.equal(s.frost, 1); assert.equal(s.droplet, 0);
});
test('glass tint darkens with thickness', () => {
  const thin = glassTintFactor({ tintColor: '#ff0000', thickness: 0.01, tintStrength: 1 });
  const thick = glassTintFactor({ tintColor: '#ff0000', thickness: 1, tintStrength: 1 });
  assert.ok(thick[1] < thin[1]);
});
test('refraction offset is zero at ior 1 and grows with ior', () => {
  assert.deepEqual(refractionOffset({ ior: 1 }, [1, 0]), [0, 0]);
  assert.ok(refractionOffset({ ior: 1.5, thickness: 0.5 }, [1, 0])[0] > 0);
});
test('frost blur radius scales with frost', () => {
  assert.equal(frostBlurRadius({ frost: 0 }), 0); assert.ok(frostBlurRadius({ frost: 1 }) > frostBlurRadius({ frost: 0.5 }));
});
test('glass material surface type', () => { assert.equal(createGlassMaterial().surface.type, 'glass'); });
test('mirror resolutions are the SPEC set', () => {
  assert.deepEqual([...MIRROR_RESOLUTIONS], [256, 512, 1024, 2048]);
  assert.equal(normalizeMirrorSettings({ resolution: 777 }).resolution, 1024);
  assert.equal(createMirrorMesh(2, 3, { resolution: 256 }).material.surface.settings.resolution, 256);
});
test('fresnel is stronger at grazing angles', () => {
  assert.ok(fresnelSchlick(0) > fresnelSchlick(1)); assert.ok(Math.abs(fresnelSchlick(1, 0.02) - 0.02) < 1e-9);
});
test('reflection matrix reflects a point across a plane', () => {
  assert.deepEqual(reflectPoint([0, 2, 0], [0, 0, 0], [0, 1, 0]), [0, -2, 0]);
  const m = reflectionMatrix([0, 0, 0], [0, 1, 0]);
  assert.equal(m[5], -1); assert.equal(m[0], 1);
  assert.deepEqual(reflectDirection([0, -1, 0], [0, 1, 0]), [0, 1, 0]);
});
test('transparent sort is far-to-near by bounds center, renderOrder first', () => {
  const mk = (x, ro = 0) => ({ renderOrder: ro, wmin: [x - 1, -1, -1], wmax: [x + 1, 1, 1], _world: new Float64Array(16) });
  const far = mk(30), near = mk(3), first = mk(50, -1);
  const out = sortTransparent([near, far, first], [0, 0, 0]);
  assert.deepEqual(out, [first, far, near]);
});
