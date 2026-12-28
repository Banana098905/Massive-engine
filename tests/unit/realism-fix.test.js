import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fragmentSource } from '../../src/shaders.js';
import { RAIN_DEFAULTS, normalizeRainOptions } from '../../src/rain.js';

test('SURFACE block appears once and only inside main', () => {
  const src = fragmentSource({ SURFACE: true, FOG: true, SHADOW_RECV: true });
  assert.equal((src.match(/u_surfType == 1/g) || []).length, 1);
  const mainAt = src.indexOf('void main()');
  assert.ok(src.indexOf('u_surfType == 1') > mainAt);
  const before = src.slice(0, mainAt);
  assert.ok(!before.includes('gl_FragCoord'));
  assert.ok(!/\balpha\b/.test(before.replace(/u_alphaTest/g, '')));
});

test('shader flag combos keep balanced braces and single main', () => {
  const flags = ['SURFACE', 'FOG', 'SHADOW_RECV', 'CSM', 'PBR', 'IBL', 'SPOT', 'LSHADOW', 'MAP', 'NORMALMAP', 'TANGENT', 'SUNDISC'];
  for (let mask = 0; mask < (1 << flags.length); mask++) {
    const f = {};
    flags.forEach((k, i) => { if (mask & (1 << i)) f[k] = true; });
    if (f.CSM && !f.SHADOW_RECV) continue;
    const src = fragmentSource(f);
    assert.equal((src.match(/void main\(\)/g) || []).length, 1, JSON.stringify(f));
    let depth = 0;
    for (const ch of src) { if (ch === '{') depth++; if (ch === '}') depth--; assert.ok(depth >= 0, JSON.stringify(f)); }
    assert.equal(depth, 0, JSON.stringify(f));
  }
});

test('PBR without IBL gets analytic sky-env approximation', () => {
  const noIbl = fragmentSource({ PBR: true });
  assert.ok(noIbl.includes('skyEnv'));
  const ibl = fragmentSource({ PBR: true, IBL: true });
  assert.ok(!ibl.includes('skyEnv'));
  assert.ok(ibl.includes('envSample'));
});

test('rain defaults are denser and shorter streaks', () => {
  assert.ok(RAIN_DEFAULTS.streakLength <= 0.7);
  assert.equal(normalizeRainOptions({ rate: 300 }).rate, 1);
});
