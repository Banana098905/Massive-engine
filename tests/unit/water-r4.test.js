import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  WATER_PRESETS, WATER_PRESET_NAMES, waterPreset, normalizeWaterSettings,
  gerstnerWaves, gerstnerSample, waterTransmittance, shoreFoamFromDepth,
  RealisticWater,
} from '../../src/water.js';
import { Scene } from '../../src/node.js';
import { vertexSource, fragmentSource } from '../../src/shaders.js';

const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;

test('R4 presets: sea/lake/river/pond differ in character', () => {
  assert.deepEqual([...WATER_PRESET_NAMES].sort(), ['lake', 'pond', 'river', 'sea']);
  const sea = normalizeWaterSettings({ preset: 'sea' });
  const pond = normalizeWaterSettings({ preset: 'pond' });
  const river = normalizeWaterSettings({ preset: 'river' });
  assert.ok(sea.waveAmplitude > pond.waveAmplitude * 4, 'sea waves bigger than pond');
  assert.ok(sea.steepness > pond.steepness, 'sea crests sharper');
  assert.ok(river.flowSpeed > sea.flowSpeed, 'river flows faster');
  assert.ok(pond.absorption > sea.absorption, 'pond murkier');
  assert.equal(sea.preset, 'sea');
  // 個別指定はプリセットより優先
  assert.equal(normalizeWaterSettings({ preset: 'sea', absorption: 0.1 }).absorption, 0.1);
  assert.throws(() => waterPreset('ocean'), RangeError);
  assert.equal(normalizeWaterSettings({ preset: 'ocean' }).preset, null);
});

test('R4 settings clamp new ranges, defaults keep compatibility escape', () => {
  const s = normalizeWaterSettings({ gerstnerStrength: 99, steepness: -1, absorption: 99, clarity: 2, shoreFoamDepth: 0 });
  assert.equal(s.gerstnerStrength, 2);
  assert.equal(s.steepness, 0);
  assert.equal(s.absorption, 4);
  assert.equal(s.clarity, 1);
  assert.ok(s.shoreFoamDepth >= 0.01);
  assert.equal(normalizeWaterSettings({ gerstnerStrength: 0 }).gerstnerStrength, 0);
});

test('R4 gerstner waves: 4 waves, dispersion speed, amplitude budget', () => {
  const waves = gerstnerWaves({ preset: 'sea' });
  assert.equal(waves.length, 4);
  for (const w of waves) {
    assert.ok(near(Math.hypot(w.dir[0], w.dir[1]), 1, 1e-9), 'unit direction');
    assert.ok(w.wavelength > 0 && w.amplitude > 0 && w.speed > 0);
  }
  assert.ok(waves[0].wavelength > waves[3].wavelength, 'long swell first');
  assert.ok(waves[0].speed > waves[3].speed, 'long waves travel faster (dispersion)');
  const total = waves.reduce((a, w) => a + w.amplitude, 0);
  assert.ok(total <= WATER_PRESETS.sea.waveAmplitude * 1.51, 'amplitude budget');
  assert.ok(gerstnerWaves({ gerstnerStrength: 0 }).every(w => w.amplitude === 0));
});

test('R4 gerstner sample: displacement, unit normal, crest at sharp peaks', () => {
  const flat = gerstnerSample(3, -2, 0, { gerstnerStrength: 0 });
  assert.deepEqual(flat.position, [3, 0, -2]);
  assert.ok(near(flat.normal[1], 1, 1e-9));
  let maxY = -Infinity, minJac = Infinity, crestSeen = 0;
  for (let x = -20; x < 20; x += 0.25) for (let z = -20; z < 20; z += 0.25) {
    const s = gerstnerSample(x, z, 1.3, { preset: 'sea' });
    maxY = Math.max(maxY, s.position[1]);
    minJac = Math.min(minJac, s.jacobian);
    crestSeen = Math.max(crestSeen, s.crest);
    assert.ok(near(Math.hypot(...s.normal), 1, 1e-6), 'unit normal');
    assert.ok(s.normal[1] > 0, 'normal faces up');
  }
  assert.ok(maxY > 0.1, 'sea surface actually rises');
  assert.ok(minJac < 0.72 && crestSeen > 0.2, 'crest factor fires at sharp peaks');
  // 時間で動く
  assert.notDeepEqual(gerstnerSample(0, 0, 0, { preset: 'sea' }).position,
    gerstnerSample(0, 0, 2, { preset: 'sea' }).position);
});

test('R4 absorption: red dies first (Beer-Lambert)', () => {
  const t0 = waterTransmittance(0);
  assert.deepEqual(t0, [1, 1, 1]);
  const t = waterTransmittance(3, { absorption: 1 });
  assert.ok(t[0] < t[1] && t[1] < t[2], 'red < green < blue transmittance');
  assert.ok(t[0] < 0.35 && t[2] > 0.75);
  const murky = waterTransmittance(3, { preset: 'pond' });
  const clear = waterTransmittance(3, { preset: 'sea' });
  assert.ok(murky[1] < clear[1], 'pond absorbs more than sea');
});

test('R4 shore foam from depth: shallow foams, deep does not', () => {
  assert.ok(shoreFoamFromDepth(0, { preset: 'sea' }) > 0.8);
  assert.equal(shoreFoamFromDepth(5, { preset: 'sea' }), 0);
  let prev = Infinity;
  for (let d = 0; d <= 1; d += 0.1) {
    const f = shoreFoamFromDepth(d, { preset: 'lake' });
    assert.ok(f <= prev + 1e-9, 'monotonic decreasing');
    prev = f;
  }
});

test('R4 RealisticWater: preset, heightAt follows gerstner, serialize v3', () => {
  const w = new RealisticWater(new Scene(), { size: 40, height: 0.5, segments: 32, water: { preset: 'sea' } });
  assert.equal(w.settings.preset, 'sea');
  // CPU ジオメトリは平ら（変位は頂点シェーダ）
  const p = w.mesh.geometry.positions;
  for (let i = 1; i < p.length; i += 3) assert.equal(p[i], 0);
  w.update(1.3);
  const expected = 0.5 + gerstnerSample(2, -3, w.time, w.settings).position[1];
  assert.ok(near(w.heightAt(2, -3), expected, 0.02), 'heightAt matches gerstner (ripple slack)');
  w.setPreset('pond');
  assert.equal(w.settings.preset, 'pond');
  assert.ok(w.settings.waveAmplitude < WATER_PRESETS.sea.waveAmplitude);
  const saved = w.serialize();
  assert.equal(saved.version, 3);
  const w2 = new RealisticWater(new Scene(), { size: 40, segments: 32 });
  w2.restore(saved);
  assert.equal(w2.settings.preset, 'pond');
  // 旧 version 2 も読める
  const w3 = new RealisticWater(new Scene(), { size: 40, segments: 32 });
  w3.restore({ ...saved, version: 2 });
  assert.equal(w3.settings.preset, 'pond');
});

test('R4 shaders: gerstner vertex, scene depth, linear fixed colors', () => {
  const v = vertexSource({ SURFACE: true, GERSTNER: true });
  assert.ok(v.includes('u_gerstner[4]') && v.includes('v_crest'));
  const vOff = vertexSource({ SURFACE: true });
  assert.ok(!vOff.includes('u_gerstner'), 'no gerstner when disabled (compat)');
  const f = fragmentSource({ SURFACE: true, GERSTNER: true });
  assert.ok(f.includes('u_sceneDepth') && f.includes('sceneWorldAt'));
  assert.ok(f.includes('waterDepth') && f.includes('transmit'));
  assert.ok(f.includes('v_crest'));
  const fLin = fragmentSource({ SURFACE: true, GERSTNER: true, LINEAR: true });
  assert.ok(fLin.includes('meSrgbToLinear(c)'), 'fixed colors decoded in linear');
  const fLegacy = fragmentSource({ SURFACE: true });
  assert.ok(fLegacy.includes('vec3 surfCol(vec3 c){ return c; }'), 'legacy passes through');
  // SURFACE ブロックは1回だけ（重複事故の再発防止）
  assert.equal(f.split('u_surfType == 1').length - 1, 1);
});

test('R4 renderer wiring: HDR aux targets and depth texture', () => {
  const src = readFileSync(new URL('../../src/renderer.js', import.meta.url), 'utf8');
  assert.ok(src.includes("depthTexture: true"), 'scene aux keeps depth texture');
  assert.ok(src.includes('hdr: true'), 'surface aux targets request HDR');
  assert.ok(src.includes('RGBA16F'), 'HDR format');
  assert.ok(src.includes('gerstnerWaves(st)'), 'gerstner uniforms from same wave set');
  assert.ok(src.includes("stats.waterDepth"), 'depth mode published honestly');
});
