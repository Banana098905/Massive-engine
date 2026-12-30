import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as ME from '../../src/index.js';
import { fragmentSource } from '../../src/shaders.js';

// R10 物理大気: Rayleigh/Mie 単一散乱 + 透過率LUT + 月光 + 天候/季節の1本化。
// 既定OFF互換（従来の近似パレットがそのまま）であることも含めて確認する。

test('atmosphere settings: 既定OFF・クランプ・不正値は既定へ', () => {
  const d = ME.normalizePhysicalAtmosphereSettings();
  assert.equal(d.enabled, false);
  assert.equal(ME.PHYSICAL_ATMOSPHERE_DEFAULTS.enabled, false);
  const s = ME.normalizePhysicalAtmosphereSettings({
    enabled: true, turbidity: 99, rayleighScale: -1, mieG: 2,
    altitude: 999999, moonPhase: 1.25, steps: 1000, groundAlbedo: '#ffffff',
  });
  assert.equal(s.turbidity, 10);
  assert.equal(s.rayleighScale, 0);
  assert.equal(s.mieG, 0.95);
  assert.equal(s.altitude, 30000);
  assert.equal(s.moonPhase, 0.25);
  assert.equal(s.steps, 64);
  assert.deepEqual(s.groundAlbedo, [1, 1, 1]);
  const bad = ME.normalizePhysicalAtmosphereSettings({ turbidity: NaN, sunIntensity: 'x' });
  assert.equal(bad.turbidity, ME.PHYSICAL_ATMOSPHERE_DEFAULTS.turbidity);
});

test('phase functions: Rayleigh は前後対称・Mie は前方散乱', () => {
  assert.ok(Math.abs(ME.rayleighPhase(1) - ME.rayleighPhase(-1)) < 1e-12);
  assert.ok(ME.rayleighPhase(1) > ME.rayleighPhase(0));
  // 等方 (g=0) は 1/(4π)
  assert.ok(Math.abs(ME.miePhase(0.3, 0) - 1 / (4 * Math.PI)) < 1e-12);
  assert.ok(ME.miePhase(1, 0.76) > ME.miePhase(0, 0.76) * 5, 'forward peak');
  assert.ok(ME.miePhase(0, 0.76) > ME.miePhase(-1, 0.76));
});

test('transmittance: 天頂は青から減り、地平線で赤だけ残り、地球の影で0', () => {
  const zen = ME.atmosphereTransmittance(0, 1, { turbidity: 2 });
  assert.ok(zen[0] > zen[1] && zen[1] > zen[2], 'blue attenuated most: ' + zen);
  assert.ok(zen[2] > 0.6 && zen[0] < 1);
  const hor = ME.atmosphereTransmittance(0, 0, { turbidity: 2 });
  assert.ok(hor[0] > hor[1] * 5 && hor[1] > hor[2] * 10, 'red remains: ' + hor);
  // 地表から真下方向は地面に当たる = 透過率0
  assert.deepEqual(ME.atmosphereTransmittance(0, -1, {}), [0, 0, 0]);
  // 高度が上がると透過率は1へ近づく（空気が薄い）
  const high = ME.atmosphereTransmittance(10, 1, { turbidity: 2 });
  assert.ok(high[2] > zen[2]);
  // 濁るほど透過率は下がる
  const hazy = ME.atmosphereTransmittance(0, 1, { turbidity: 8 });
  assert.ok(hazy[0] < zen[0] && hazy[2] < zen[2]);
});

test('transmittance LUT: 直接積分と一致し、補間が単調', () => {
  const lut = ME.buildTransmittanceLut({ turbidity: 2 });
  assert.equal(lut.width, 64);
  assert.equal(lut.height, 32);
  for (const [alt, mu] of [[0, 1], [0, 0.2], [0, 0], [5, 0.5], [20, -0.05]]) {
    const viaLut = ME.sampleTransmittanceLut(lut, alt, mu);
    const direct = ME.atmosphereTransmittance(alt, mu, { turbidity: 2 });
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(viaLut[k] - direct[k]) < 0.03,
        `alt${alt} mu${mu} ch${k}: lut ${viaLut[k]} vs direct ${direct[k]}`);
    }
  }
  // mu が下がるほど透過率は下がる
  let prev = 2;
  for (const mu of [1, 0.6, 0.3, 0.1, 0.02, 0]) {
    const t = ME.sampleTransmittanceLut(lut, 0, mu)[1];
    assert.ok(t < prev, 'monotonic at mu=' + mu);
    prev = t;
  }
});

test('skyRadiance: 昼の天頂は青く、夕方は太陽側が赤く反対側は青紫、夜は暗い', () => {
  const lut = ME.buildTransmittanceLut({ turbidity: 2 });
  const noon = [0, 1, 0];
  const zen = ME.skyRadiance([0, 1, 0], noon, { turbidity: 2 }, lut);
  assert.ok(zen[2] > zen[1] && zen[1] > zen[0], 'zenith blue: ' + zen);
  const el5 = [Math.cos(5 * Math.PI / 180), Math.sin(5 * Math.PI / 180), 0];
  const sunSide = ME.skyRadiance([1, 0.02, 0], el5, { turbidity: 2 }, lut);
  const anti = ME.skyRadiance([-1, 0.02, 0], el5, { turbidity: 2 }, lut);
  assert.ok(sunSide[0] > sunSide[2] * 3, 'sunset red: ' + sunSide);
  assert.ok(anti[2] / anti[0] > sunSide[2] / sunSide[0] * 2, 'anti-sun bluer than sun side: ' + anti);
  assert.ok(sunSide[0] > anti[0] * 3);
  const night = ME.skyRadiance([0, 1, 0], [0, -1, 0], { turbidity: 2, moonPhase: 0 }, lut);
  assert.ok(Math.max(...night) < 0.01, 'new moon night is dark: ' + night);
  // 高度10kmの天頂は地表より濃い青（赤成分の比が下がる）
  const high = ME.skyRadiance([0, 1, 0], noon, { turbidity: 2, altitude: 10000 }, lut);
  assert.ok(high[0] / high[2] < zen[0] / zen[2], 'thinner air, deeper blue');
  // 下向き視線は地面反射で有限値
  const ground = ME.skyRadiance([0.3, -0.5, 0], noon, { turbidity: 2 }, lut);
  assert.ok(ground.every(v => Number.isFinite(v) && v >= 0));
});

test('moon: 満月は太陽の反対・照らされ具合と月光', () => {
  const sun = [0, 1, 0];
  const full = ME.moonDirection(sun, 0.5);
  assert.ok(full[1] < -0.9, 'full moon opposite sun: ' + full);
  assert.equal(ME.moonIllumination(0.5), 1);
  assert.equal(ME.moonIllumination(0), 0);
  assert.ok(Math.abs(ME.moonIllumination(0.25) - 0.5) < 1e-9);
  // 満月の夜空は新月より明るい（月光の散乱）
  const lut = ME.buildTransmittanceLut({});
  const fullSky = ME.skyRadiance([0, 1, 0], [0, -1, 0], { moonPhase: 0.5 }, lut);
  const newSky = ME.skyRadiance([0, 1, 0], [0, -1, 0], { moonPhase: 0 }, lut);
  assert.ok(fullSky[2] > newSky[2] * 3, `full ${fullSky} vs new ${newSky}`);
});

test('atmosphereLighting: 太陽色は高度で赤くなり、夜は月光と星', () => {
  const lut = ME.buildTransmittanceLut({ turbidity: 2 });
  const dir = el => [Math.cos(el * Math.PI / 180), Math.sin(el * Math.PI / 180), 0];
  const noon = ME.atmosphereLighting(dir(60), { turbidity: 2 }, lut);
  const sunset = ME.atmosphereLighting(dir(2), { turbidity: 2 }, lut);
  const night = ME.atmosphereLighting(dir(-20), { turbidity: 2, moonPhase: 0.5 }, lut);
  assert.ok(noon.sunIntensity > sunset.sunIntensity);
  assert.ok(sunset.sunColor[2] < noon.sunColor[2], 'sun reddens');
  assert.equal(night.sunIntensity, 0);
  assert.ok(night.moonIntensity > 0, 'moonlight at night');
  assert.ok(night.starOpacity > 0.9 && noon.starOpacity < 0.1);
  assert.ok(noon.ambientIntensity > night.ambientIntensity);
});

test('season: 夏は冬より南中が高く、日の出が早い（東京緯度）', () => {
  const el = v => Math.asin(v[1]) * 180 / Math.PI;
  const summerNoon = el(ME.sunDirectionFromTimeSeason(12, ME.SEASON_PRESETS.summer.dayOfYear));
  const winterNoon = el(ME.sunDirectionFromTimeSeason(12, ME.SEASON_PRESETS.winter.dayOfYear));
  assert.ok(summerNoon > 70 && winterNoon < 35, `${summerNoon} vs ${winterNoon}`);
  assert.ok(el(ME.sunDirectionFromTimeSeason(5.5, 172)) > 0, 'summer sunrise before 5:30');
  assert.ok(el(ME.sunDirectionFromTimeSeason(5.5, 355)) < 0, 'winter still dark at 5:30');
  // 午前は東（方位+）、午後は西（方位-）、南中は南（方位180）
  const az = v => ME.sunAnglesFromVector(v[0], v[1], v[2]).azimuthDeg;
  assert.ok(az(ME.sunDirectionFromTimeSeason(9, 172)) > 0);
  assert.ok(az(ME.sunDirectionFromTimeSeason(15, 172)) < 0);
  assert.ok(Math.abs(Math.abs(az(ME.sunDirectionFromTimeSeason(12, 172))) - 180) < 1);
});

test('weather: プリセット解決と既存システムへの配布（1本化）', () => {
  assert.ok(ME.WEATHER_NAMES.includes('rain') && ME.WEATHER_NAMES.includes('fog'));
  const rain = ME.resolveWeather('rain');
  assert.equal(rain.rain.enabled, true);
  assert.ok(rain.cloud.storm > ME.resolveWeather('clear').cloud.storm);
  assert.ok(rain.atmosphere.turbidity > ME.resolveWeather('clear').atmosphere.turbidity);
  assert.equal(ME.resolveWeather('存在しない').name, 'clear');
  assert.equal(ME.resolveWeather('clear', { turbidity: 7 }).atmosphere.turbidity, 7);

  const scene = new ME.Scene();
  const sky = new ME.AtmosphereSky(scene, { enabled: true, physical: { enabled: true } });
  const cloud = new ME.CloudSystem(scene, { enabled: false });
  const rainSys = new ME.RainSystem(scene, { enabled: false });
  const fog = new ME.FogSystem({}).apply(scene);
  ME.applyWeatherToSystems(ME.resolveWeather('rain'), { sky, cloud, rain: rainSys, fogSystem: fog });
  assert.equal(sky.physical.turbidity, rain.atmosphere.turbidity);
  assert.equal(cloud.options.enabled, true);
  assert.equal(rainSys.options.enabled, true);
  assert.equal(fog.density, rain.fog.density);
  ME.applyWeatherToSystems('clear', { sky, cloud, rain: rainSys, fogSystem: fog });
  assert.equal(rainSys.options.enabled, false);
});

test('AtmosphereSky physical: 既定OFF互換・有効化でLUTとmaterial・serialize往復', () => {
  const scene = new ME.Scene();
  const sky = new ME.AtmosphereSky(scene, { enabled: true, stars: true });
  assert.equal(sky.physical.enabled, false);
  assert.equal(sky.mesh.material.physicalSky ?? null, null);
  assert.equal(sky.transmittanceLut(), null);
  sky.setPhysicalAtmosphere({ enabled: true, turbidity: 3 });
  assert.equal(sky.mesh.material.physicalSky.enabled, true);
  assert.equal(sky.mesh.material.physicalSky.turbidity, 3);
  assert.ok(sky.transmittanceLut().data.length === 64 * 32 * 3);
  const lutBefore = sky.transmittanceLut();
  sky.setPhysicalAtmosphere({ altitude: 5000 }); // LUTに効かない変更では作り直さない
  assert.equal(sky.transmittanceLut(), lutBefore);
  sky.setPhysicalAtmosphere({ turbidity: 5 });
  assert.notEqual(sky.transmittanceLut(), lutBefore);
  sky.setSunAngles(90, 10);
  const colors = sky.physicalColors();
  assert.ok(colors.top.every(v => v >= 0 && v <= 1));
  const save = sky.serialize();
  const sky2 = new ME.AtmosphereSky(new ME.Scene(), {});
  sky2.restore(save);
  assert.equal(sky2.physical.enabled, true);
  assert.equal(sky2.physical.turbidity, 5);
  // 旧セーブ（physical無し）はOFFで開ける
  const old = sky.serialize(); delete old.physical;
  const sky3 = new ME.AtmosphereSky(new ME.Scene(), { physical: { enabled: true } });
  sky3.restore(old);
  assert.equal(sky3.physical.enabled, false);
  assert.equal(sky3.mesh.material.physicalSky ?? null, null);
});

test('shader: PHYSKY はフラグ時のみ・uniform宣言漏れなし・renderer配線', () => {
  const plain = fragmentSource({ UNLIT: true, VCOLOR: true });
  assert.ok(!plain.includes('physicalSky'), 'default shader unchanged');
  const phys = fragmentSource({ UNLIT: true, VCOLOR: true, PHYSKY: true, SUNDISC: true });
  assert.ok(phys.includes('vec3 physicalSky(vec3 vd)'));
  assert.ok(phys.includes('u_atmoLut'));
  assert.ok(phys.indexOf('base.rgb = physicalSky') < phys.indexOf('disc * u_sunParam'),
    'physical sky drawn before sun disc');
  const declared = new Set([...phys.matchAll(/uniform\s+\w+\s+([A-Za-z_]\w*)/g)].map(m => m[1]));
  const used = new Set([...phys.matchAll(/\b(u[A-Z_]\w*)\b/g)].map(m => m[1]));
  assert.deepEqual([...used].filter(u => u !== 'uniform' && !declared.has(u)), []);
  const renderer = readFileSync(new URL('../../src/renderer.js', import.meta.url), 'utf8');
  assert.ok(renderer.includes("PHYSKY: !!(mat.physicalSky"), 'flag from material');
  assert.ok(renderer.includes("gl.uniform1i(L('u_atmoLut'), 3)"), 'LUT on unit 3');
  assert.ok(renderer.includes('stats.atmosphere'), 'stats exposed');
  assert.ok(!/gl\.(disablei|enablei|colorMaski|blendFunci)\(/.test(renderer), 'no non-WebGL2 calls');
});

test('public API: R10 の名前が公開され、状態区分が正直', () => {
  for (const name of ['ATMOSPHERE_PHYSICS', 'PHYSICAL_ATMOSPHERE_DEFAULTS',
    'normalizePhysicalAtmosphereSettings', 'rayleighPhase', 'miePhase',
    'atmosphereTransmittance', 'buildTransmittanceLut', 'sampleTransmittanceLut',
    'moonDirection', 'moonIllumination', 'skyRadiance', 'atmosphereLighting',
    'SEASON_PRESETS', 'sunDirectionFromTimeSeason', 'WEATHER_PRESETS',
    'resolveWeather', 'applyWeatherToSystems']) {
    assert.notEqual(ME[name], undefined, name);
    assert.notEqual(ME.default[name], undefined, 'default.' + name);
  }
  assert.equal(ME.PHYSICAL_ATMOSPHERE_STATUS.multipleScattering, 'PARTIAL');
  assert.equal(ME.PHYSICAL_ATMOSPHERE_STATUS.webgpu, 'NOT IMPLEMENTED');
});
