// 段階4: 空・雲・霧・雨の単体テスト（純粋関数中心＋最小シーン構築）
// 実描画の確認ではない。見た目の合否は実描画・実機確認で別途判定する。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Scene } from '../../src/node.js';
import {
  AtmosphereSky, atmosphereColors, aerialPerspectiveFactor, normalizeAtmosphereOptions,
} from '../../src/sky-atmosphere.js';
import {
  CloudSystem, cloudColor, cloudNoise, generateCloudTextureData, normalizeCloudOptions,
} from '../../src/cloud.js';
import {
  FogVolumeSystem, LocalFogVolume, LOCAL_FOG_MAX, fogVolumeDensityAt,
} from '../../src/fog-volume.js';
import {
  RainSystem, SnowAccumulation, RAIN_HAZE_MAX, RAIN_ROOF_OCCLUSION,
  rainHazeAmount, snowAccumulationColor, wetnessStep,
} from '../../src/rain.js';
import * as ME from '../../src/index.js';

const approx = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

test('大気: 昼は天頂が濃い青・地平線が淡い青白', () => {
  const c = atmosphereColors([0, 1, 0], { enabled: true });
  assert.ok(c.top[2] > c.top[0] && c.top[2] > 0.6, '天頂は青が強い');
  assert.ok(c.horizon[0] > 0.6 && c.horizon[2] > c.horizon[0], '地平線は淡い青白');
  assert.ok(c.daylight > 0.95 && c.twilight < 0.05);
});

test('大気: 朝夕は太陽側地平線が赤く、反対側は青紫に沈む', () => {
  const c = atmosphereColors([1, 0.03, 0], { enabled: true });
  assert.ok(c.sunSide[0] > c.sunSide[1] && c.sunSide[1] > c.sunSide[2], '太陽側は赤>緑>青');
  assert.ok(c.antiSun[2] > c.antiSun[0], '反対側は青が強い');
  assert.ok(c.twilight > 0.7);
  const noRed = atmosphereColors([1, 0.03, 0], { enabled: true, redness: 0 });
  assert.ok(noRed.sunSide[0] < c.sunSide[0], 'redness 0 で赤みが消える');
});

test('大気: 夜は nightColor へ寄り、scattering で天頂の濃さが変わる', () => {
  const night = atmosphereColors([0, -1, 0], { enabled: true });
  assert.ok(night.top[0] < 0.05 && night.top[2] < 0.1);
  const weak = atmosphereColors([0, 1, 0], { enabled: true, scattering: 0 });
  const strong = atmosphereColors([0, 1, 0], { enabled: true, scattering: 2 });
  assert.ok(strong.top[0] < weak.top[0], '散乱が強いほど天頂が濃い');
});

test('大気: 数値範囲がクランプされる', () => {
  const o = normalizeAtmosphereOptions({ scattering: 99, haze: -1, redness: 5, hazeNear: 500, hazeFar: 100 });
  assert.equal(o.scattering, 2);
  assert.equal(o.haze, 0);
  assert.equal(o.redness, 2);
  assert.ok(o.hazeFar > o.hazeNear, 'hazeFar は hazeNear より大きい');
  assert.equal(normalizeAtmosphereOptions().enabled, false, '既定OFF');
});

test('空気遠近: 距離で増え、上限は haze、無効時は0', () => {
  const opts = { enabled: true, haze: 0.6, hazeNear: 50, hazeFar: 500 };
  assert.equal(aerialPerspectiveFactor(10, opts), 0);
  assert.ok(aerialPerspectiveFactor(200, opts) > 0);
  assert.ok(approx(aerialPerspectiveFactor(5000, opts), 0.6));
  assert.equal(aerialPerspectiveFactor(5000, { ...opts, enabled: false }), 0);
});

test('AtmosphereSky: 既定OFFでは従来色のまま、有効化と星が両立する', () => {
  const scene = new Scene();
  const sky = new AtmosphereSky(scene, { stars: true, starCount: 40 });
  assert.equal(sky.atmosphere.enabled, false);
  assert.ok(sky.starMesh, '星メッシュがある');
  sky.setSunDirection(1, 0.05, 0);
  const before = Array.from(sky.mesh.geometry.colors.slice(0, 3));
  sky.setAtmosphere({ enabled: true });
  const after = Array.from(sky.mesh.geometry.colors.slice(0, 3));
  assert.notDeepEqual(after, before, '有効化で頂点色が変わる');
  assert.ok(sky.starMesh, '有効化しても星が消えない');
  const restored = new AtmosphereSky(new Scene(), {}).restore(sky.serialize());
  assert.equal(restored.atmosphere.enabled, true);
  // 旧セーブ（atmosphere キー無し）も開ける
  const old = sky.serialize(); delete old.atmosphere;
  assert.equal(new AtmosphereSky(new Scene(), {}).restore(old).atmosphere.enabled, false);
  sky.dispose(); restored.dispose();
});

test('雲テクスチャ: coverage 0で透明、大きいほど覆いが増える。seed固定で再現', () => {
  const none = generateCloudTextureData({ size: 64, seed: 3, kind: 'low', coverage: 0 });
  const half = generateCloudTextureData({ size: 64, seed: 3, kind: 'low', coverage: 0.5 });
  const full = generateCloudTextureData({ size: 64, seed: 3, kind: 'low', coverage: 1 });
  assert.ok(none.alphaMean < 0.02, 'coverage 0 はほぼ快晴');
  assert.ok(half.alphaMean > none.alphaMean && full.alphaMean > half.alphaMean);
  assert.ok(full.alphaMean > 0.7, 'coverage 1 はほぼ全面');
  const again = generateCloudTextureData({ size: 64, seed: 3, kind: 'low', coverage: 0.5 });
  assert.deepEqual(Array.from(again.data), Array.from(half.data), '同じseedで同じ形');
  const other = generateCloudTextureData({ size: 64, seed: 4, kind: 'low', coverage: 0.5 });
  assert.notDeepEqual(Array.from(other.data), Array.from(half.data), 'seedが違えば形が違う');
});

test('雲ノイズ: 0..1 に収まりタイル可能', () => {
  for (let i = 0; i < 50; i++) {
    const v = cloudNoise(i * 0.37, i * 0.91, { seed: 7, period: 8 });
    assert.ok(v >= 0 && v <= 1);
  }
  assert.ok(approx(cloudNoise(1.25, 2.5, { seed: 7, period: 8 }),
    cloudNoise(1.25 + 8, 2.5 + 8, { seed: 7, period: 8 }), 1e-9), '周期で一致');
});

test('雲の色: 夕方は橙〜桃、雨雲は灰色寄り', () => {
  const noon = cloudColor([0, 1, 0], { kind: 'low' });
  const dusk = cloudColor([1, 0.05, 0], { kind: 'low' });
  assert.ok(dusk[0] > dusk[2] && (dusk[0] - dusk[2]) > (noon[0] - noon[2]) + 0.1, '夕方は赤みが増す');
  const storm = cloudColor([0, 1, 0], { kind: 'storm', storm: 1 });
  assert.ok(storm[0] < noon[0], '雨雲は暗い');
  const spread = Math.max(...storm) - Math.min(...storm);
  assert.ok(spread < 0.12, '雨雲は灰色寄り（色のばらつきが小さい）');
});

test('CloudSystem: 既定OFF、3種独立、風速0で止まり、serialize/restoreできる', () => {
  const scene = new Scene();
  const cloud = new CloudSystem(scene, {});
  assert.equal(cloud.options.enabled, false);
  assert.equal(cloud.group.visible, false, '既定では見えない（後退なし）');
  cloud.setOptions({ enabled: true, coverage: 0.5, high: 0, low: 1, storm: 0, windSpeed: 0 });
  const uvBefore = Array.from(cloud._layers[0].mesh.geometry.uvs);
  cloud.update(2, null, [0, 1, 0]);
  assert.deepEqual(Array.from(cloud._layers[0].mesh.geometry.uvs), uvBefore, '風速0で流れない');
  cloud.setOptions({ windSpeed: 10, windDirection: 0 });
  cloud.update(2, null, [0, 1, 0]);
  assert.notDeepEqual(Array.from(cloud._layers[0].mesh.geometry.uvs), uvBefore, '風で流れる');
  const highLayer = cloud._layers.find(l => l.kind === 'high');
  assert.equal(highLayer.mesh.visible, false, 'high=0 の層は消える');
  const restored = new CloudSystem(new Scene(), {}).restore(cloud.serialize());
  assert.equal(restored.options.windSpeed, 10);
  assert.equal(normalizeCloudOptions({ coverage: 5, windSpeed: 99 }).coverage, 1);
  assert.equal(normalizeCloudOptions({ windSpeed: 99 }).windSpeed, 30);
  cloud.dispose(); restored.dispose();
});

test('局所霧: 置いた場所だけ濃く、外は0。合成は1を超えない', () => {
  const vol = { shape: 'sphere', position: [0, 2, 0], size: [20, 6, 20], density: 0.8, softness: 0.5 };
  assert.ok(approx(fogVolumeDensityAt([0, 2, 0], [vol]), 0.8, 1e-9));
  assert.equal(fogVolumeDensityAt([100, 2, 0], [vol]), 0);
  const edge = fogVolumeDensityAt([9, 2, 0], [vol]);
  assert.ok(edge > 0 && edge < 0.8, '縁はぼやけて薄い');
  assert.ok(fogVolumeDensityAt([0, 2, 0], [vol, vol]) <= 1);
  const box = { shape: 'box', position: [0, 0, 0], size: [10, 10, 10], density: 1, softness: 0 };
  assert.ok(fogVolumeDensityAt([4.9, 0, 0], [box]) > 0);
  assert.equal(fogVolumeDensityAt([5.1, 0, 0], [box]), 0);
});

test('FogVolumeSystem: 上限16、追加・削除・強さ0でシャフトが消える', () => {
  const scene = new Scene();
  const fog = new FogVolumeSystem(scene, { enabled: true, strength: 0.8, godrayStrength: 0.8 });
  const v = fog.add({ position: [0, 2, 0] });
  assert.ok(v instanceof LocalFogVolume && v.mesh && v.group, 'mesh/groupを公開');
  assert.ok(fog.densityAt([0, 2, 0]) > 0);
  fog.update(0.1, null, [0.5, 0.8, 0]);
  assert.ok(fog._shafts[0].material.opacity > 0, '光の筋が見える状態');
  fog.setOptions({ godrayStrength: 0 });
  fog.update(0.1, null, [0.5, 0.8, 0]);
  assert.equal(fog._shafts[0].material.opacity, 0, '強さ0で消える');
  assert.equal(fog.remove(v.id), true);
  assert.equal(fog.remove('no-such-id'), false);
  for (let i = 0; i < LOCAL_FOG_MAX; i++) fog.add({});
  assert.throws(() => fog.add({}), RangeError, '上限超えは明示エラー');
  const restored = new FogVolumeSystem(new Scene(), {}).restore(fog.serialize());
  assert.equal(restored.volumes.length, LOCAL_FOG_MAX);
  fog.dispose(); restored.dispose();
});

test('濡れ: 雨で増え、止むと dryTime で乾く', () => {
  let w = 0;
  for (let i = 0; i < 60; i++) w = wetnessStep(w, true, 1, 90, 0.85);
  assert.ok(w > 0.8 && w <= 0.85, '降り続ければ上限近くまで濡れる');
  const drying = wetnessStep(w, false, 45, 90, 0.85);
  assert.ok(approx(drying, w - 0.5, 1e-9), 'dryTime の半分で半分乾く');
  assert.equal(wetnessStep(0.4, false, 1000, 90, 0.85), 0, '乾き切って0未満にならない');
});

test('雨のかすみ: rateで増え上限を超えない', () => {
  assert.equal(rainHazeAmount(0), 0);
  assert.ok(rainHazeAmount(0.5) > 0 && rainHazeAmount(0.5) < rainHazeAmount(1));
  assert.ok(approx(rainHazeAmount(1), RAIN_HAZE_MAX));
  assert.ok(rainHazeAmount(99) <= RAIN_HAZE_MAX, '範囲外入力でも上限内');
});

test('RainSystem: 既定OFF、雨で濡れが増え止むと乾く、水たまりが残る', () => {
  const scene = new Scene();
  const rain = new RainSystem(scene, {});
  assert.equal(rain.options.enabled, false);
  assert.equal(rain.group.visible, false);
  rain.setOptions({ enabled: true, rate: 0.8, dryTime: 30 });
  for (let i = 0; i < 20; i++) rain.update(1);
  assert.ok(rain.wetness > 0.5, '雨で濡れる');
  assert.ok(rain._puddles.visible && rain._puddles.material.opacity > 0, '水たまりが出る');
  assert.ok(rain.hazeAmount > 0 && rain.hazeAmount <= RAIN_HAZE_MAX);
  const wet = rain.wetness;
  rain.setOptions({ enabled: false });
  for (let i = 0; i < 10; i++) rain.update(1);
  assert.ok(rain.wetness < wet && rain.wetness > 0, '止むと乾いていく');
  assert.ok(rain._puddles.visible, '乾くまでは水たまりが残る');
  const restored = new RainSystem(new Scene(), {}).restore(rain.serialize());
  assert.ok(approx(restored.wetness, rain.wetness));
  assert.equal(RAIN_ROOF_OCCLUSION, 'NOT IMPLEMENTED', '屋根遮蔽は未実装と明記');
  rain.dispose(); restored.dispose();
});

test('RainSystem: 風で筋が斜めになり、rateで本数が変わる', () => {
  const scene = new Scene();
  const calm = new RainSystem(scene, { enabled: true, rate: 1, windStrength: 0 });
  calm.update(0.1);
  const p = calm._streaks.geometry.positions;
  assert.ok(approx(p[0], p[3], 1e-6) && p[4] > p[1], '無風では真下向きの筋（尾は上）');
  const windy = new RainSystem(scene, { enabled: true, rate: 1, windStrength: 12, windDirection: 0 });
  windy.update(0.1);
  const q = windy._streaks.geometry.positions;
  assert.ok(q[0] > q[3], '風向き+Xで筋が斜めになる');
  const light = new RainSystem(scene, { enabled: true, rate: 0 });
  light.update(0.1);
  assert.equal(light.raining, false, 'rate 0 は降っていない扱い');
  calm.dispose(); windy.dispose(); light.dispose();
});

test('雪の積もり: 上向き面ほど白く、下向き・amount0では変わらない', () => {
  const base = [0.2, 0.25, 0.3];
  const up = snowAccumulationColor(1, 1, base);
  assert.ok(up[0] > 0.9, '上向き面は白くなる');
  assert.deepEqual(snowAccumulationColor(-1, 1, base), base, '下向き面は積もらない');
  assert.deepEqual(snowAccumulationColor(1, 0, base), base, 'amount 0 では不変');
  const scene = new Scene();
  const snow = new SnowAccumulation(scene, {});
  assert.equal(snow.group.visible, false, '既定OFF');
  snow.setOptions({ enabled: true, amount: 0.8 });
  assert.equal(snow.group.visible, true);
  assert.ok(snow.mesh.material.opacity > 0);
  const restored = new SnowAccumulation(new Scene(), {}).restore(snow.serialize());
  assert.equal(restored.options.amount, 0.8);
  snow.dispose(); restored.dispose();
});

test('公開API: 段階4の名前が named export と default API の両方にある', () => {
  const names = ['AtmosphereSky', 'atmosphereColors', 'aerialPerspectiveFactor',
    'CloudSystem', 'generateCloudTextureData', 'cloudColor',
    'LocalFogVolume', 'FogVolumeSystem', 'LOCAL_FOG_MAX', 'fogVolumeDensityAt',
    'RainSystem', 'SnowAccumulation', 'wetnessStep', 'rainHazeAmount',
    'snowAccumulationColor', 'RAIN_ROOF_OCCLUSION'];
  for (const n of names) {
    assert.ok(n in ME, 'named export に無い: ' + n);
    assert.ok(n in ME.default, 'default API に無い: ' + n);
  }
});
