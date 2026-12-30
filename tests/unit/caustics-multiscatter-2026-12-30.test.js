import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as ME from '../../src/index.js';
import {
  normalizeWaterSettings, causticsWaveCountForResolution, causticsSlopeHessian,
  refractDirection, causticsProjectPoint, causticsJacobian, causticsDensityAt,
  buildCausticsDensityBuffer, CAUSTICS_MAX_DENSITY,
} from '../../src/water.js';
import {
  normalizePhysicalAtmosphereSettings, buildTransmittanceLut, buildMultiScatterLut,
  sampleMultiScatterLut, multiScatterClosureFactor, skyRadiance,
} from '../../src/atmosphere.js';
import {
  normalizeVolumetricSettings, volumetricMultiScatterFactor,
  volumetricMultiScatterSource, integrateVolumetricRay,
} from '../../src/volumetric.js';
import { normalizeQualitySettings, capPostEffectSettings } from '../../src/quality.js';

const SUN = [0.3, 0.9, -0.2];
const LAKE = { preset: 'lake' };

test('caustics settings: default is legacy pattern, invalid values fall back', () => {
  const d = normalizeWaterSettings();
  assert.equal(d.causticsMode, 'pattern');
  assert.equal(d.causticsResolution, 256);
  assert.equal(normalizeWaterSettings({ causticsMode: 'physical' }).causticsMode, 'physical');
  assert.equal(normalizeWaterSettings({ causticsMode: 'bogus' }).causticsMode, 'pattern');
  assert.equal(normalizeWaterSettings({ causticsResolution: 999 }).causticsResolution, 256);
  assert.equal(causticsWaveCountForResolution(64), 4);
  assert.equal(causticsWaveCountForResolution(1024), 12);
  assert.ok(causticsWaveCountForResolution(128) < causticsWaveCountForResolution(512));
  // 品質段の上限
  assert.equal(normalizeQualitySettings('low').causticsResolution, 128);
  assert.equal(normalizeQualitySettings('ultra').causticsResolution, 1024);
});

test('refractDirection: Snell law, normal incidence, total internal reflection', () => {
  // 法線入射は曲がらない
  const straight = refractDirection([0, -1, 0], [0, 1, 0], 1 / 1.33);
  assert.ok(Math.abs(straight[0]) < 1e-12 && Math.abs(straight[1] + 1) < 1e-12);
  // 45度入射: sin(theta2) = sin(45)/1.33
  const r = refractDirection([Math.SQRT1_2, -Math.SQRT1_2, 0], [0, 1, 0], 1 / 1.33);
  assert.ok(Math.abs(r[0] - Math.SQRT1_2 / 1.33) < 1e-9, String(r));
  assert.ok(Math.abs(Math.hypot(...r) - 1) < 1e-9);
  // 水中から空気へ浅い角度は全反射
  assert.equal(refractDirection([0.99, -0.14, 0], [0, 1, 0], 1.33), null);
});

test('caustics height field: slope is the height derivative, flat when detailWaves=0', () => {
  const flat = causticsSlopeHessian(1, 2, 0.5, { detailWaves: 0 });
  assert.deepEqual([flat.height, ...flat.slope, ...flat.hessian], [0, 0, 0, 0, 0, 0]);
  const eps = 1e-4, x = 1.3, z = -2.1, t = 0.7;
  const c = causticsSlopeHessian(x, z, t, LAKE);
  const dhdx = (causticsSlopeHessian(x + eps, z, t, LAKE).height
    - causticsSlopeHessian(x - eps, z, t, LAKE).height) / (2 * eps);
  const dhdz = (causticsSlopeHessian(x, z + eps, t, LAKE).height
    - causticsSlopeHessian(x, z - eps, t, LAKE).height) / (2 * eps);
  assert.ok(Math.abs(dhdx - c.slope[0]) < 1e-3, `${dhdx} vs ${c.slope[0]}`);
  assert.ok(Math.abs(dhdz - c.slope[1]) < 1e-3, `${dhdz} vs ${c.slope[1]}`);
});

test('caustics jacobian: flat/depth0/sun-below-horizon give density 1, bounded elsewhere', () => {
  assert.equal(causticsDensityAt(1, 2, { sunDirection: SUN, depth: 1, settings: { detailWaves: 0 } }), 1);
  assert.equal(causticsDensityAt(1, 2, { sunDirection: [0, -0.5, 0], depth: 1, settings: LAKE }), 1);
  assert.equal(causticsProjectPoint(0, 0, { sunDirection: [0, -1, 0], depth: 1, settings: LAKE }), null);
  for (let x = -8; x < 8; x += 0.37) for (let z = -8; z < 8; z += 0.41) {
    const d = causticsDensityAt(x, z, { sunDirection: SUN, depth: 3, settings: LAKE });
    assert.ok(d >= 0 && d <= CAUSTICS_MAX_DENSITY, String(d));
  }
});

test('caustics energy: mean density stays near 1, contrast grows with depth', () => {
  const stats = (depth, sunDirection = SUN) => {
    let sum = 0, n = 0; const vals = [];
    for (let x = -8; x < 8; x += 0.1) for (let z = -8; z < 8; z += 0.1) {
      const d = causticsJacobian(x, z, { sunDirection, depth, settings: LAKE }).density;
      vals.push(d); sum += d; n++;
    }
    const mean = sum / n;
    const std = Math.sqrt(vals.reduce((a, v) => a + (v - mean) ** 2, 0) / n);
    return { mean, std, vals };
  };
  const shallow = stats(0.2), deep = stats(2);
  assert.ok(shallow.mean > 0.9 && shallow.mean < 1.1, `shallow mean ${shallow.mean}`);
  assert.ok(deep.mean > 0.85 && deep.mean < 1.15, `deep mean ${deep.mean}`);
  assert.ok(deep.std > shallow.std * 2, `std ${shallow.std} -> ${deep.std}`);
  // 太陽方向が変われば網目も変わる（同じ場所の密度が一致しない）
  const other = stats(1, [-0.7, 0.55, 0.4]);
  const base = stats(1);
  let diff = 0;
  for (let i = 0; i < base.vals.length; i++) diff += Math.abs(base.vals[i] - other.vals[i]);
  assert.ok(diff / base.vals.length > 0.03, 'sun direction changes the net');
});

test('caustics density buffer: energy conserved, deeper means sharper net', () => {
  const flat = buildCausticsDensityBuffer({ size: 16, resolution: 64, depth: 1, settings: { detailWaves: 0 } });
  assert.equal(flat.mean, 1);
  assert.equal(flat.max, 1);
  const b1 = buildCausticsDensityBuffer({ size: 16, resolution: 128, depth: 1, sunDirection: SUN, settings: LAKE });
  const b3 = buildCausticsDensityBuffer({ size: 16, resolution: 128, depth: 3, sunDirection: SUN, settings: LAKE });
  assert.ok(b1.energyKept > 0.9, `kept ${b1.energyKept}`);
  assert.ok(Math.abs(b1.mean - b1.energyKept) < 1e-6);
  assert.ok(b1.mean > 0.9 && b1.mean < 1.05, `mean ${b1.mean}`);
  assert.ok(b1.max > 1.3, `max ${b1.max}`);
  assert.ok(b3.max > b1.max, `max ${b1.max} -> ${b3.max}`);
});

test('atmosphere multi-scatter settings: defaults and clamps', () => {
  const d = normalizePhysicalAtmosphereSettings();
  assert.equal(d.multiScatter, 1);
  assert.equal(d.multiScatterOrder, 2);
  assert.equal(normalizePhysicalAtmosphereSettings({ multiScatter: 9 }).multiScatter, 2);
  assert.equal(normalizePhysicalAtmosphereSettings({ multiScatterOrder: 9 }).multiScatterOrder, 3);
  assert.equal(normalizePhysicalAtmosphereSettings({ multiScatterOrder: 0 }).multiScatterOrder, 1);
});

test('multi-scatter LUT: fluence positive, blue-heavy, dies below horizon', () => {
  const lut = buildTransmittanceLut({ enabled: true });
  const ms = buildMultiScatterLut({ enabled: true }, 32, 16, { transmittanceLut: lut });
  const noon = sampleMultiScatterLut(ms, 0, 1);
  assert.ok(noon.every(v => v > 0.05), String(noon));
  assert.ok(noon[2] > noon[0], `blue fluence wins: ${noon}`);
  const sunset = sampleMultiScatterLut(ms, 0, 0);
  assert.ok(sunset[0] > sunset[2], `sunset fluence is red: ${sunset}`);
  const night = sampleMultiScatterLut(ms, 0, -0.3);
  assert.ok(night.every(v => v < 0.001), String(night));
  // 閉包比は青ほど大きく、order=2 では倍率1
  assert.ok(ms.closure[2] > ms.closure[0] && ms.closure[2] < 0.85);
  assert.deepEqual(multiScatterClosureFactor(ms, 2), [1, 1, 1]);
  const f3 = multiScatterClosureFactor(ms, 3);
  assert.ok(f3[2] > f3[0] && f3[0] > 1);
});

test('skyRadiance: multiScatter=0 and order=1 are single scattering, double brightens twilight', () => {
  const lut = buildTransmittanceLut({ enabled: true });
  const ms = buildMultiScatterLut({ enabled: true }, 32, 16, { transmittanceLut: lut });
  const sunAt = el => [0, Math.sin(el * Math.PI / 180), -Math.cos(el * Math.PI / 180)];
  for (const el of [60, 5, 0]) {
    const single = skyRadiance([0, 1, 0], sunAt(el), { enabled: true, multiScatter: 0 }, lut, null, ms);
    const order1 = skyRadiance([0, 1, 0], sunAt(el), { enabled: true, multiScatter: 1, multiScatterOrder: 1 }, lut, null, ms);
    assert.deepEqual(order1, single, `el=${el} order1 == single`);
    const dbl = skyRadiance([0, 1, 0], sunAt(el), { enabled: true, multiScatter: 1 }, lut, null, ms);
    assert.ok(dbl.every((v, k) => v > single[k]), `el=${el} double brighter ${single} -> ${dbl}`);
    // エネルギー的に暴れない（単一散乱の2倍未満）
    assert.ok(dbl.every((v, k) => v < single[k] * 2 + 0.01), `el=${el} bounded`);
    const triple = skyRadiance([0, 1, 0], sunAt(el), { enabled: true, multiScatter: 1, multiScatterOrder: 3 }, lut, null, ms);
    assert.ok(triple.every((v, k) => v >= dbl[k]), `el=${el} order3 >= order2`);
  }
  // 夕方の反太陽側の地平線が二重散乱で明るくなる（朝夕の空の明るさ）
  const antiSingle = skyRadiance([0, 0.02, 1], sunAt(2), { enabled: true, multiScatter: 0 }, lut, null, ms);
  const antiDouble = skyRadiance([0, 0.02, 1], sunAt(2), { enabled: true, multiScatter: 1 }, lut, null, ms);
  assert.ok(antiDouble[2] > antiSingle[2] * 1.2, `anti-sun blue ${antiSingle[2]} -> ${antiDouble[2]}`);
});

test('volumetric multi-scatter: default off, factor shape, source zero when off', () => {
  const d = normalizeVolumetricSettings();
  assert.equal(d.multiScatter, 0);
  assert.equal(d.multiScatterOrder, 2);
  assert.equal(volumetricMultiScatterFactor(0.05, 36, 0.92, 1), 0);
  assert.ok(volumetricMultiScatterFactor(0.001, 36) < volumetricMultiScatterFactor(0.05, 36));
  assert.ok(volumetricMultiScatterFactor(0.05, 36, 0.92, 3) > volumetricMultiScatterFactor(0.05, 36, 0.92, 2));
  assert.ok(volumetricMultiScatterFactor(10, 1000) <= 0.92);
  const src = { extinction: 0.03, thickness: 36, sunColor: [1, 1, 1] };
  assert.deepEqual(volumetricMultiScatterSource({ ...src, settings: {} }), [0, 0, 0]);
  assert.deepEqual(volumetricMultiScatterSource({ ...src, settings: { multiScatter: 1, multiScatterOrder: 1 } }), [0, 0, 0]);
  const lit = volumetricMultiScatterSource({ ...src, shadow: 1, settings: { multiScatter: 1 } });
  const shaded = volumetricMultiScatterSource({ ...src, shadow: 0, settings: { multiScatter: 1 } });
  assert.ok(lit[0] > shaded[0] && shaded[0] > 0, `shadow fill ${shaded[0]} < lit ${lit[0]}`);
  // 品質段 low では次数が2までに抑えられる
  assert.equal(capPostEffectSettings('volumetric', { multiScatterOrder: 3 }, 'low').multiScatterOrder, 2);
  assert.equal(capPostEffectSettings('volumetric', { multiScatterOrder: 3 }, 'high').multiScatterOrder, 3);
});

test('volumetric ray: multi-scatter brightens fog and softens shadow contrast', () => {
  const base = { enabled: true, fogDensity: 0.03, fogHeight: 12, waterLevel: -100, steps: 32 };
  const sun = { direction: [0, 0.5, -0.86], color: [1, 0.9, 0.8] };
  const ray = (settings, shadow) => integrateVolumetricRay(
    [0, 2, 0], [0, 0, -1], 80, settings, sun, () => shadow);
  const off = ray(base, 1), offShaded = ray(base, 0);
  const order1 = ray({ ...base, multiScatter: 1, multiScatterOrder: 1 }, 1);
  assert.deepEqual(order1, off, 'order1 == legacy single scattering');
  const on = ray({ ...base, multiScatter: 1 }, 1);
  const onShaded = ray({ ...base, multiScatter: 1 }, 0);
  assert.ok(on.inscatter[0] > off.inscatter[0], 'sunlit fog brighter');
  assert.ok(onShaded.inscatter[0] > offShaded.inscatter[0] * 1.1, 'shadowed fog filled in');
  assert.deepEqual(on.transmittance, off.transmittance, 'transmittance unchanged');
  const contrastOff = off.inscatter[0] / offShaded.inscatter[0];
  const contrastOn = on.inscatter[0] / onShaded.inscatter[0];
  assert.ok(contrastOn < contrastOff, `contrast softens ${contrastOff} -> ${contrastOn}`);
  // 雲スラブでも明るくなる
  const cloud = { enabled: true, fogDensity: 0, cloudCoverage: 1, cloudBase: 10,
    cloudThickness: 16, cloudDensity: 0.08, waterLevel: -100, steps: 48 };
  const cOff = integrateVolumetricRay([0, 2, 0], [0, 0.45, -0.89], 120, cloud, sun, () => 1, () => 0.9);
  const cOn = integrateVolumetricRay([0, 2, 0], [0, 0.45, -0.89], 120,
    { ...cloud, multiScatter: 1 }, sun, () => 1, () => 0.9);
  assert.ok(cOn.inscatter[0] > cOff.inscatter[0] * 1.05, 'cloud slab brighter');
});

test('wiring: shaders, renderer, labs, public API, version query unchanged', () => {
  const read = p => readFileSync(new URL('../../' + p, import.meta.url), 'utf8');
  const shaders = read('src/shaders.js'), renderer = read('src/renderer.js');
  assert.ok(shaders.includes('u_surfG') && shaders.includes('refract(caI'), 'physical caustics in shader');
  assert.ok(shaders.includes('u_atmoMsLut') && shaders.includes('atmoMultiScatterFluence'), 'double scattering in sky shader');
  assert.ok(renderer.includes('uMultiScatter') && renderer.includes('u_atmoMsLut'), 'renderer uniforms');
  assert.ok(renderer.includes("stats.caustics"), 'caustics stats exposed');
  for (const [page, needle] of [['lab/water.html', 'causticsMode'], ['lab/sky.html', 'multiScatter'],
    ['lab/volumetric.html', 'multiScatter']]) {
    const html = read(page);
    assert.ok(html.includes(needle), page + ' control');
    assert.ok(html.includes('20261230l'), page + ' version query kept');
    assert.ok(!/20261230[m-z]/.test(html), page + ' version not bumped');
  }
  for (const name of ['CAUSTICS_MODES', 'causticsJacobian', 'buildCausticsDensityBuffer',
    'buildMultiScatterLut', 'sampleMultiScatterLut', 'multiScatterClosureFactor',
    'volumetricMultiScatterFactor', 'volumetricMultiScatterSource']) {
    assert.notEqual(ME[name], undefined, name);
    assert.notEqual(ME.default[name], undefined, 'default.' + name);
  }
  assert.ok(ME.WATER_STATUS.caustics.startsWith('PARTIAL'));
  assert.equal(ME.PHYSICAL_ATMOSPHERE_STATUS.multipleScattering, 'PARTIAL');
});
