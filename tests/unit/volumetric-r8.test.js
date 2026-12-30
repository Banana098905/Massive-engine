import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_VOLUMETRIC_SETTINGS, VOLUMETRIC_STATUS, VOLUMETRIC_QUALITIES,
  VOLUMETRIC_QUALITY_PRESETS, normalizeVolumetricSettings, volumetricQualityPreset,
  henyeyGreenstein, heightFogDensity, cloudSlabDensity, underwaterDensityAt,
  volumetricDensityAt, volumetricTransmittance, underwaterTransmittance,
  integrateVolumetricRay,
} from '../../src/volumetric.js';
import { PostProcessPipeline } from '../../src/postprocessing.js';

test('R8 settings: default OFF (compat), quality presets, clamps, non-finite falls back', () => {
  assert.equal(DEFAULT_VOLUMETRIC_SETTINGS.enabled, false);
  assert.equal(normalizeVolumetricSettings().enabled, false);
  assert.deepEqual(VOLUMETRIC_QUALITIES, ['low', 'medium', 'high', 'ultra']);
  // 品質段で steps と解像度が決まる（steps/resolutionScale の 0 は品質段の値）
  for (const q of VOLUMETRIC_QUALITIES) {
    const s = normalizeVolumetricSettings({ quality: q });
    assert.equal(s.steps, VOLUMETRIC_QUALITY_PRESETS[q].steps, q);
    assert.equal(s.resolutionScale, VOLUMETRIC_QUALITY_PRESETS[q].resolutionScale, q);
  }
  assert.ok(VOLUMETRIC_QUALITY_PRESETS.low.steps < VOLUMETRIC_QUALITY_PRESETS.ultra.steps);
  assert.ok(VOLUMETRIC_QUALITY_PRESETS.low.resolutionScale < VOLUMETRIC_QUALITY_PRESETS.ultra.resolutionScale);
  // 明示指定は品質段より優先し、範囲へクランプされる
  const s = normalizeVolumetricSettings({ enabled: true, quality: 'low', steps: 999, resolutionScale: 0.01,
    fogDensity: 9, anisotropy: 2, cloudCoverage: -1, maxDistance: 0 });
  assert.deepEqual([s.enabled, s.steps, s.resolutionScale, s.fogDensity, s.anisotropy, s.cloudCoverage, s.maxDistance],
    [true, 128, 0.125, 0.5, 0.9, 0, 1]);
  assert.equal(normalizeVolumetricSettings({ fogDensity: NaN }).fogDensity, DEFAULT_VOLUMETRIC_SETTINGS.fogDensity);
  assert.equal(normalizeVolumetricSettings({ quality: 'bogus' }).quality, 'medium');
  assert.equal(normalizeVolumetricSettings(null).steps, VOLUMETRIC_QUALITY_PRESETS.medium.steps);
  assert.deepEqual(normalizeVolumetricSettings({ fogColor: [2, -1, 'x'] }).fogColor,
    [2, 0, DEFAULT_VOLUMETRIC_SETTINGS.fogColor[2]]);
  assert.equal(volumetricQualityPreset('bogus'), VOLUMETRIC_QUALITY_PRESETS.medium);
  assert.equal(VOLUMETRIC_STATUS.implementation, 'PARTIAL');
  assert.equal(VOLUMETRIC_STATUS.verified, 'NOT VERIFIED');
});

test('R8 phase function: isotropic is 1, forward scattering wins for g>0', () => {
  assert.ok(Math.abs(henyeyGreenstein(0.3, 0) - 1) < 1e-12);
  assert.ok(Math.abs(henyeyGreenstein(-1, 0) - 1) < 1e-12);
  const fwd = henyeyGreenstein(1, 0.5), side = henyeyGreenstein(0, 0.5), back = henyeyGreenstein(-1, 0.5);
  assert.ok(fwd > side && side > back, `${fwd} ${side} ${back}`);
  // 既知値: g=0.5, cos=1 → (1-g^2)/(1+g^2-2g)^1.5 = 0.75/0.125 = 6
  assert.ok(Math.abs(fwd - 6) < 1e-9);
  // g<0 は後方散乱
  assert.ok(henyeyGreenstein(-1, -0.5) > henyeyGreenstein(1, -0.5));
  // 範囲外はクランプされて有限
  assert.ok(Number.isFinite(henyeyGreenstein(5, 5)));
});

test('R8 height fog: full density at base, 1/e at fogHeight, monotone decreasing', () => {
  const s = { fogDensity: 0.04, fogHeight: 10, fogBaseHeight: 2, waterLevel: -100 };
  assert.equal(heightFogDensity(2, s), 0.04);
  assert.equal(heightFogDensity(-50, s), 0.04); // 基準より下は一定（発散しない）
  assert.ok(Math.abs(heightFogDensity(12, s) - 0.04 / Math.E) < 1e-12);
  let prev = Infinity;
  for (const y of [0, 5, 10, 20, 40, 80]) {
    const d = heightFogDensity(y, s);
    assert.ok(d < prev || y === 0, `y=${y} d=${d}`);
    prev = d;
  }
  assert.equal(heightFogDensity(0, { fogDensity: 0 }), 0);
});

test('R8 cloud slab: zero outside slab / at coverage 0, shaped by noise and coverage', () => {
  const base = { cloudBase: 50, cloudThickness: 20, cloudDensity: 0.1, waterLevel: -100 };
  assert.equal(cloudSlabDensity(60, { ...base, cloudCoverage: 0 }, 1), 0);
  assert.equal(cloudSlabDensity(49, { ...base, cloudCoverage: 1 }, 1), 0);
  assert.equal(cloudSlabDensity(71, { ...base, cloudCoverage: 1 }, 1), 0);
  const mid = cloudSlabDensity(60, { ...base, cloudCoverage: 1 }, 1);
  assert.ok(mid > 0 && mid <= 0.1, String(mid));
  // 縁（層の底・天井）では中心より薄い
  assert.ok(cloudSlabDensity(51, { ...base, cloudCoverage: 1 }, 1) < mid);
  assert.ok(cloudSlabDensity(69, { ...base, cloudCoverage: 1 }, 1) < mid);
  // coverage と noise のどちらを上げても濃くなる
  const lo = cloudSlabDensity(60, { ...base, cloudCoverage: 0.3 }, 0.8);
  const hi = cloudSlabDensity(60, { ...base, cloudCoverage: 0.8 }, 0.8);
  assert.ok(hi > lo, `${lo} ${hi}`);
  assert.ok(cloudSlabDensity(60, { ...base, cloudCoverage: 0.5 }, 0.9)
    > cloudSlabDensity(60, { ...base, cloudCoverage: 0.5 }, 0.4));
});

test('R8 underwater: density only below waterLevel, red absorbed first', () => {
  const s = { waterLevel: 0, underwaterDensity: 0.2 };
  assert.equal(underwaterDensityAt(-1, s), 0.2);
  assert.equal(underwaterDensityAt(0, s), 0);
  assert.equal(underwaterDensityAt(5, s), 0);
  const t = underwaterTransmittance(10, 0.2);
  assert.ok(t[0] < t[1] && t[1] < t[2], JSON.stringify(t)); // 赤 < 緑 < 青
  assert.deepEqual(underwaterTransmittance(0, 0.2), [1, 1, 1]);
  assert.ok(underwaterTransmittance(20, 0.2)[2] < t[2]); // 距離で単調に減る
  assert.equal(volumetricTransmittance(0), 1);
  assert.ok(Math.abs(volumetricTransmittance(1) - 1 / Math.E) < 1e-12);
  // 媒質の切替: 水面下は水、上は霧+雲
  const mixed = { waterLevel: 0, underwaterDensity: 0.2, fogDensity: 0.03, fogHeight: 10 };
  assert.equal(volumetricDensityAt(-1, mixed), 0.2);
  assert.ok(Math.abs(volumetricDensityAt(0, mixed) - 0.03) < 1e-12);
});

test('R8 ray integration: no medium is identity, fog attenuates and adds inscatter', () => {
  const clear = integrateVolumetricRay([0, 2, 0], [0, 0, -1], 100,
    { fogDensity: 0, cloudCoverage: 0, waterLevel: -100 }, { direction: [0, 1, 0], color: [1, 1, 1] });
  assert.deepEqual(clear.transmittance, [1, 1, 1]);
  assert.deepEqual(clear.inscatter, [0, 0, 0]);
  const foggy = integrateVolumetricRay([0, 2, 0], [0, 0, -1], 100,
    { fogDensity: 0.03, fogHeight: 1000, waterLevel: -100, ambientIntensity: 0.4 },
    { direction: [0, 1, 0], color: [0, 0, 0] });
  // ほぼ一様密度 0.03 * 100m → 透過率は exp(-3) 付近
  assert.ok(Math.abs(foggy.transmittance[0] - Math.exp(-3)) < 0.01, String(foggy.transmittance[0]));
  assert.ok(foggy.inscatter[0] > 0);
  // 距離 0 は恒等、maxDistance で打ち切られる
  assert.deepEqual(integrateVolumetricRay([0, 0, 0], [0, 0, -1], 0, {}).transmittance, [1, 1, 1]);
  const capped = integrateVolumetricRay([0, 2, 0], [0, 0, -1], 10000,
    { fogDensity: 0.01, fogHeight: 1000, waterLevel: -100, maxDistance: 50 }, {});
  assert.ok(Math.abs(capped.transmittance[0] - Math.exp(-0.5)) < 0.01, String(capped.transmittance[0]));
});

test('R8 ray integration: sun shafts need phase and unoccluded shadow', () => {
  const settings = { fogDensity: 0.03, fogHeight: 1000, waterLevel: -100,
    ambientIntensity: 0, sunIntensity: 1, anisotropy: 0.6 };
  const sun = { direction: [0, 0, -1], color: [2, 2, 2] }; // 太陽を見ている
  const lit = integrateVolumetricRay([0, 2, 0], [0, 0, -1], 60, settings, sun, () => 1);
  const shaded = integrateVolumetricRay([0, 2, 0], [0, 0, -1], 60, settings, sun, () => 0);
  assert.ok(lit.inscatter[0] > 0.1, String(lit.inscatter[0]));
  assert.equal(shaded.inscatter[0], 0); // 遮蔽されれば光の筋は消える（ambient 0）
  assert.deepEqual(lit.transmittance, shaded.transmittance); // 遮蔽は透過率を変えない
  // 太陽に背を向けると前方散乱は弱い
  const away = integrateVolumetricRay([0, 2, 0], [0, 0, 1], 60, settings, sun, () => 1);
  assert.ok(away.inscatter[0] < lit.inscatter[0] * 0.2, `${away.inscatter[0]} vs ${lit.inscatter[0]}`);
});

test('R8 ray integration: underwater ray absorbs red and tints inscatter', () => {
  const r = integrateVolumetricRay([0, -2, 0], [0, 0, -1], 20,
    { waterLevel: 0, underwaterDensity: 0.15, underwaterColor: [0.05, 0.25, 0.3], ambientIntensity: 0.5 },
    { direction: [0, 1, 0], color: [0, 0, 0] });
  assert.ok(r.transmittance[0] < r.transmittance[1] && r.transmittance[1] < r.transmittance[2],
    JSON.stringify(r.transmittance));
  assert.ok(r.inscatter[2] > r.inscatter[0], JSON.stringify(r.inscatter)); // 青緑に寄る
  // 水面を横切るレイ: 上半分は霧、下半分は水（両方の減衰が効く）
  const cross = integrateVolumetricRay([0, 5, 0], [0, -1, 0], 10,
    { waterLevel: 0, underwaterDensity: 0.2, fogDensity: 0.01, fogHeight: 1000, ambientIntensity: 0.3 }, {});
  assert.ok(cross.transmittance[0] < cross.transmittance[2]);
  assert.ok(cross.transmittance[2] < 1 && cross.transmittance[2] > 0);
});

test('R8 pipeline: volumetric effect registered, default OFF, validated', () => {
  const pipe = new PostProcessPipeline();
  assert.equal(pipe.effects.get('volumetric').enabled, false);
  assert.equal(pipe.active, false);
  pipe.setEffect('volumetric', { enabled: true, quality: 'high', fogDensity: 9, anisotropy: 0.5 });
  const v = pipe.effects.get('volumetric');
  assert.deepEqual([v.enabled, v.quality, v.fogDensity, v.anisotropy], [true, 'high', 0.5, 0.5]);
  assert.equal(pipe.active, true);
  assert.throws(() => pipe.setEffect('volumetric', { quality: 'bogus' }), RangeError);
  assert.throws(() => pipe.setEffect('volumetric', { fogDensity: NaN }), TypeError);
  assert.throws(() => pipe.setEffect('volumetric', { fogColor: [1, 1] }), TypeError);
  // 既定OFF互換: 他の効果だけ有効化しても volumetric は OFF のまま
  const pipe2 = new PostProcessPipeline();
  pipe2.setEffect('bloom', { enabled: true });
  assert.equal(pipe2.effects.get('volumetric').enabled, false);
});

test('R8 renderer wiring: depth raymarch, shadow occlusion, pre-tonemap composite, stats', () => {
  const src = readFileSync(new URL('../../src/renderer.js', import.meta.url), 'utf8');
  assert.ok(src.includes('_renderVolumetric(t.depth, w, h, vol, hdr)'));
  assert.ok(src.includes("normalizeVolumetricSettings(capPostEffectSettings('volumetric', effect('volumetric')")); // R12: 品質上限を通す
  // 合成はトーンマップ前: SSR 合成の直後、uToneMap 適用より前にある
  const composite = src.indexOf('c.rgb = c.rgb * texture(uVolTransmittance, uv).rgb + texture(uVolInscatter, uv).rgb;');
  const tonemap = src.indexOf('if (uToneMap == 1)');
  assert.ok(composite > 0 && tonemap > composite, 'composite before tonemap');
  // 遮蔽は影マップ（単一/CSM先頭カスケード）を読む。無いときは遮蔽なしを stats に出す
  assert.ok(src.includes('base.cascadeMatF ? base.cascadeMatF.slice(0, 16) : base.shadowMatF'));
  assert.ok(src.includes('no shadow map: shafts unoccluded'));
  assert.ok(src.includes('this.stats.volumetric'));
  // 太陽方向・色は既存の方向光から取る
  assert.ok(src.includes('this._dirL[0]') && src.includes('this._dirC[0]'));
  // MRT 2出力（inscatter / 透過率）
  assert.ok(src.includes('layout(location = 0) out vec4 outInscatter;'));
  assert.ok(src.includes('layout(location = 1) out vec4 outTransmittance;'));
  // WebGL2 に無い API を使っていない（真っ黒事故の回帰防止）
  assert.ok(!/gl\.(disablei|enablei|colorMaski|blendFunci)\(/.test(src));
});

test('R8 public API: exported from index', async () => {
  const ME = await import('../../src/index.js');
  for (const name of ['DEFAULT_VOLUMETRIC_SETTINGS', 'VOLUMETRIC_STATUS', 'VOLUMETRIC_QUALITIES',
    'VOLUMETRIC_QUALITY_PRESETS', 'VOLUMETRIC_WATER_ABSORPTION', 'normalizeVolumetricSettings',
    'volumetricQualityPreset', 'henyeyGreenstein', 'heightFogDensity', 'cloudSlabDensity',
    'underwaterDensityAt', 'volumetricDensityAt', 'volumetricTransmittance',
    'underwaterTransmittance', 'integrateVolumetricRay']) {
    assert.ok(ME[name] !== undefined, name);
    assert.ok(ME.default[name] !== undefined, 'default.' + name);
  }
});
