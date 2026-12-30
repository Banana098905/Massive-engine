import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  normalizeWaterSettings, waterDetailWaves, waterDetailSlope,
  waterReflectionBlurRadius, waterSunSpecular, waterShoreFade,
  causticsPattern, RealisticWater,
} from '../../src/water.js';
import { Scene } from '../../src/node.js';
import { fragmentSource } from '../../src/shaders.js';

test('water improve: new settings clamp and legacy escape values', () => {
  const s = normalizeWaterSettings({ detailWaves: 99, reflectionBlur: -1, scatterStrength: 99 });
  assert.equal(s.detailWaves, 2);
  assert.equal(s.reflectionBlur, 0);
  assert.equal(s.scatterStrength, 2);
  const legacy = normalizeWaterSettings({ detailWaves: 0, reflectionBlur: 0, scatterStrength: 0 });
  assert.deepEqual([legacy.detailWaves, legacy.reflectionBlur, legacy.scatterStrength], [0, 0, 0]);
  // プリセットごとに性質が違う（海は細波とぼかしが強く、池は弱い）
  assert.ok(normalizeWaterSettings({ preset: 'sea' }).detailWaves >
    normalizeWaterSettings({ preset: 'pond' }).detailWaves);
  assert.ok(normalizeWaterSettings({ preset: 'sea' }).reflectionBlur >
    normalizeWaterSettings({ preset: 'pond' }).reflectionBlur);
});

test('water improve: detail wave spectrum is directional with dispersion', () => {
  const waves = waterDetailWaves({ preset: 'lake' });
  assert.equal(waves.length, 12);
  for (const w of waves) {
    assert.ok(Math.abs(Math.hypot(w.dir[0], w.dir[1]) - 1) < 1e-9, 'unit direction');
    assert.ok(w.wavelength > 0 && w.k > 0 && w.omega > 0);
    // ω = sqrt(gk) に流れ倍率が掛かる（比が全波で一定）
    assert.ok(Math.abs(w.omega / Math.sqrt(9.81 * w.k) - waves[0].omega / Math.sqrt(9.81 * waves[0].k)) < 1e-9);
  }
  assert.ok(waves[0].wavelength > waves[11].wavelength * 8, 'wide wavelength range');
  assert.ok(waves[0].slopeAmplitude > waves[11].slopeAmplitude, 'slope budget decays');
  assert.ok(waterDetailWaves({ detailWaves: 0 }).every(w => w.slopeAmplitude === 0), 'escape: no detail');
  // 流れ方向を変えると波の向きも回る
  const turned = waterDetailWaves({ flowDirectionDeg: 125 });
  assert.notDeepEqual(turned[0].dir, waves[0].dir);
});

test('water improve: detail slope sample fades with distance, variance stays', () => {
  let nearMax = 0, farMax = 0;
  for (let x = -10; x < 10; x += 0.4) for (let z = -10; z < 10; z += 0.4) {
    const near = waterDetailSlope(x, z, 1.2, { preset: 'sea' }, 2);
    const far = waterDetailSlope(x, z, 1.2, { preset: 'sea' }, 80);
    nearMax = Math.max(nearMax, Math.hypot(...near.slope));
    farMax = Math.max(farMax, Math.hypot(...far.slope));
    assert.ok(near.variance > 0, 'slope variance positive');
    assert.equal(near.variance, far.variance, 'variance kept for reflection roughness');
  }
  assert.ok(nearMax > 0.05, 'detail slope actually tilts the normal');
  assert.ok(farMax < nearMax * 0.6, 'fine detail fades far away (anti-mottle)');
  const off = waterDetailSlope(1, 2, 0, { detailWaves: 0 });
  assert.deepEqual(off.slope, [0, 0]);
  assert.equal(off.variance, 0);
});

test('water improve: reflection blur radius from slope variance', () => {
  assert.equal(waterReflectionBlurRadius(0.01, 10, { reflectionBlur: 0 }), 0, 'escape: sharp');
  const calm = waterReflectionBlurRadius(0.0004, 10, { preset: 'pond' });
  const rough = waterReflectionBlurRadius(0.02, 10, { preset: 'sea' });
  assert.ok(rough > calm && calm > 0, 'rougher water blurs more');
  assert.ok(waterReflectionBlurRadius(0.02, 60) >= waterReflectionBlurRadius(0.02, 5), 'distance widens');
  assert.ok(waterReflectionBlurRadius(1, 500, { reflectionBlur: 2 }) <= 0.04, 'capped');
});

test('water improve: GGX sun specular widens and weakens with roughness', () => {
  const sharp = waterSunSpecular({ noH: 1, noV: 0.5, noL: 0.8, slopeVariance: 0.0004 });
  const rough = waterSunSpecular({ noH: 1, noV: 0.5, noL: 0.8, slopeVariance: 0.03 });
  assert.ok(sharp > rough && rough > 0, 'peak drops as roughness rises');
  // 粗いほど光の道の裾（noH が少しずれた所）が相対的に残る
  const sharpTail = waterSunSpecular({ noH: 0.98, noV: 0.5, noL: 0.8, slopeVariance: 0.0004 });
  const roughTail = waterSunSpecular({ noH: 0.98, noV: 0.5, noL: 0.8, slopeVariance: 0.03 });
  assert.ok(roughTail / rough > sharpTail / sharp, 'glitter path widens');
  assert.equal(waterSunSpecular({ noH: 1, noV: 0.5, noL: 0 }), 0, 'sun below horizon: none');
  assert.equal(waterSunSpecular({ sunGlitter: 0 }), 0);
  assert.ok(waterSunSpecular({ noH: 1, noV: 0.05, noL: 1, slopeVariance: 0 }) <= 8, 'capped');
});

test('water improve: shore fade and caustics range', () => {
  assert.equal(waterShoreFade(0), 0);
  assert.equal(waterShoreFade(0.09), 1);
  assert.equal(waterShoreFade(2), 1);
  let prev = -1;
  for (let d = 0; d <= 0.12; d += 0.01) { const v = waterShoreFade(d); assert.ok(v >= prev); prev = v; }
  let max = 0;
  for (let i = 0; i < 200; i++) {
    const v = causticsPattern(i * 0.37, i * 0.91, i * 0.13);
    assert.ok(v >= 0 && v <= 1);
    max = Math.max(max, v);
  }
  assert.ok(max > 0.3, 'caustic net actually lights up');
});

test('water improve: shader wiring and legacy path kept', () => {
  const f = fragmentSource({ SURFACE: true, GERSTNER: true });
  assert.ok(f.includes('u_waterDetail[12]') && f.includes('u_surfF'));
  assert.ok(f.includes('slopeVar'), 'slope variance feeds blur/specular');
  assert.ok(f.includes('detailWaves=0'), 'legacy noise path documented in shader');
  assert.equal(f.split('u_surfType == 1').length - 1, 1, 'surface block once');
  const renderer = readFileSync(new URL('../../src/renderer.js', import.meta.url), 'utf8');
  assert.ok(renderer.includes('waterDetailWaves(st)'), 'renderer feeds same wave set');
  assert.ok(renderer.includes("L('u_waterDetail[0]')"));
  const w = new RealisticWater(new Scene(), { size: 40, segments: 32, water: { preset: 'sea' } });
  assert.ok(w.settings.detailWaves > 0 && w.settings.reflectionBlur > 0);
  w.setSettings({ detailWaves: 0, reflectionBlur: 0, scatterStrength: 0 });
  assert.equal(w.mesh.material.surface.settings.detailWaves, 0, 'escape reaches material');
});
