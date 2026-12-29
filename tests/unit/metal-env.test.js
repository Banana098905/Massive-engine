/* 金属の光沢: 解析環境マップ（空・地面・地平線・太陽）・金属プリセット・
 * renderer の環境優先順位（本格 IBL > 解析環境 > シェーダ近似）の単体テスト。
 * 実描画の見た目は未確認（数値の形だけを保証する）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EnvironmentMap, analyticSkyColor, analyticEnvironmentData,
  normalizeAnalyticEnvironmentOptions, deriveAnalyticEnvironment,
  analyticEnvironmentKey, shIrradiance,
} from '../../src/ibl.js';
import { Material, METAL_PRESETS } from '../../src/material.js';
import { WebGL2Renderer } from '../../src/renderer.js';

const unit = v => { const l = Math.hypot(...v); return v.map(x => x / l); };
const lum = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const noon = normalizeAnalyticEnvironmentOptions({ sunDirection: unit([0.4, 0.75, -0.53]) });

test('解析環境: 天頂は濃い青・地平線は明るく淡い・地面は暗く暖かい', () => {
  const zenith = analyticSkyColor([0, 1, 0], noon);
  const horizon = analyticSkyColor(unit([0, 0.02, -1]), noon);
  const ground = analyticSkyColor([0, -1, 0], noon);
  assert.ok(zenith[2] > zenith[0] * 3, `天頂は青が支配的 ${zenith}`);
  assert.ok(lum(horizon) > lum(zenith) * 1.8, `地平線は天頂より明るい ${horizon} vs ${zenith}`);
  assert.ok(lum(ground) < lum(horizon) * 0.25, `地面は地平線よりずっと暗い ${ground}`);
  assert.ok(ground[0] >= ground[2], `地面は暖色寄り ${ground}`);
  // 地平線の明暗境界が鋭い（クローム球の赤道に線が出る）
  const justAbove = lum(analyticSkyColor(unit([0, 0.06, -1]), noon));
  const justBelow = lum(analyticSkyColor(unit([0, -0.06, -1]), noon));
  assert.ok(justAbove > justBelow * 1.7, `地平線の上下で明暗差 ${justAbove} vs ${justBelow}`);
});

test('解析環境: 太陽円盤は HDR で、にじみは角度とともに落ちる', () => {
  const sd = noon.sunDirection;
  const disc = analyticSkyColor(sd, noon);
  assert.ok(lum(disc) > 10, `円盤は空(~1)より桁違いに明るい ${disc}`);
  // 太陽から約 6 度 / 25 度 / 90 度
  const away = deg => {
    const a = deg * Math.PI / 180;
    const side = unit([sd[2], 0, -sd[0]]);
    return unit(sd.map((v, i) => v * Math.cos(a) + side[i] * Math.sin(a)));
  };
  // 空自体の明暗（地平線の帯など）を引いた「太陽の寄与」だけで比べる
  const noSunOpt = normalizeAnalyticEnvironmentOptions({ sunDirection: null, sunIntensity: 0 });
  const haloOnly = deg => lum(analyticSkyColor(away(deg), noon)) - lum(analyticSkyColor(away(deg), noSunOpt));
  const near = haloOnly(6), mid = haloOnly(25), far = haloOnly(90);
  assert.ok(near > mid && mid > far && far >= 0, `halo の減衰 ${near} > ${mid} > ${far}`);
  // 太陽なしなら円盤も出ない
  const noSun = normalizeAnalyticEnvironmentOptions({ sunDirection: null, sunIntensity: 0 });
  assert.ok(lum(analyticSkyColor(sd, noSun)) < 1.5);
});

test('解析環境: 夕方は地平線の太陽側だけが染まる', () => {
  const o = deriveAnalyticEnvironment({
    sunDirection: unit([0.95, 0.07, -0.3]), sunColor: [1, 0.6, 0.3], sunIntensity: 1.2,
  });
  const toward = analyticSkyColor(unit([0.95, 0.02, -0.3]), o);
  const opposite = analyticSkyColor(unit([-0.95, 0.02, 0.3]), o);
  assert.ok(toward[0] > opposite[0] * 1.5, `太陽側が赤く明るい ${toward} vs ${opposite}`);
  assert.ok(o.skyHorizon[0] > o.skyHorizon[2], '夕方の地平線は橙');
});

test('解析環境データ: 行の向き（上=空・下=地面）と太陽の位置が約束どおり', () => {
  const { width: w, height: h, data } = analyticEnvironmentData({ sunDirection: unit([0.4, 0.75, -0.53]) });
  const texel = (x, y) => { const i = (y * w + x) * 3; return [data[i], data[i + 1], data[i + 2]]; };
  const top = texel(w >> 1, h - 1), bottom = texel(w >> 1, 0);
  assert.ok(top[2] > top[0] * 2, `最上行は空の青 ${top}`);
  assert.ok(lum(bottom) < 0.2, `最下行は暗い地面 ${bottom}`);
  // 最も明るいテクセルの方向が太陽方向とほぼ一致する
  let best = -1, bestDir = null;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = texel(x, y), l = lum(c);
    if (l > best) {
      best = l;
      const theta = (1 - (y + 0.5) / h) * Math.PI, phi = ((x + 0.5) / w - 0.5) * 2 * Math.PI;
      bestDir = [Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi)];
    }
  }
  const sd = unit([0.4, 0.75, -0.53]);
  const dot = bestDir[0] * sd[0] + bestDir[1] * sd[1] + bestDir[2] * sd[2];
  assert.ok(dot > 0.99, `太陽テクセルの方向一致 dot=${dot}`);
});

test('EnvironmentMap.analytic: SH 拡散も上が青く明るい', () => {
  const env = EnvironmentMap.analytic({ sunDirection: unit([0.4, 0.75, -0.53]), intensity: 1.3 });
  assert.equal(env.intensity, 1.3);
  assert.equal(env.mipCount, 7); // GGX事前フィルタ既定7レベル（再生成コスト上限）
  const up = shIrradiance(env.sh, [0, 1, 0]);
  const down = shIrradiance(env.sh, [0, -1, 0]);
  assert.ok(up[2] > up[0], `上向き irradiance は青寄り ${up}`);
  assert.ok(lum(up) > lum(down) * 1.8, `上 ${up} vs 下 ${down}`);
  env.dispose();
});

test('deriveAnalyticEnvironment: 昼・夕・夜と背景フォールバックと上書き', () => {
  const day = deriveAnalyticEnvironment({ sunDirection: unit([0.3, 0.9, -0.3]), sunIntensity: 1.8 });
  assert.ok(day.skyTop[2] > day.skyTop[0] * 3, '昼の天頂は青');
  assert.ok(day.sunIntensity > 10, `昼の円盤 HDR ${day.sunIntensity}`);
  const night = deriveAnalyticEnvironment({ sunDirection: unit([0, -0.35, -1]), sunIntensity: 0.2 });
  assert.equal(night.sunIntensity, 0, '地平線下では円盤なし');
  assert.ok(lum(night.skyTop) < 0.05, `夜空は暗い ${night.skyTop}`);
  const bgOnly = deriveAnalyticEnvironment({ background: [0.5, 0.7, 0.85] });
  assert.equal(bgOnly.sunDirection, null);
  assert.deepEqual(bgOnly.skyHorizon, [0.5, 0.7, 0.85]);
  const over = deriveAnalyticEnvironment({
    sunDirection: unit([0.3, 0.9, -0.3]),
    overrides: { skyTop: '#102030', intensity: 2 },
  });
  assert.ok(Math.abs(over.skyTop[2] - 0x30 / 255) < 1e-9, 'overrides が勝つ');
  assert.equal(over.intensity, 2);
});

test('analyticEnvironmentKey: intensity は焼き直し不要、太陽の大きな移動は焼き直す', () => {
  const a = normalizeAnalyticEnvironmentOptions({ sunDirection: unit([0.4, 0.75, -0.53]) });
  assert.equal(analyticEnvironmentKey(a), analyticEnvironmentKey({ ...a, intensity: 2.5 }));
  const moved = normalizeAnalyticEnvironmentOptions({ sunDirection: unit([-0.6, 0.4, 0.5]) });
  assert.notEqual(analyticEnvironmentKey(a), analyticEnvironmentKey(moved));
});

test('Material.metal: 鉄/クローム/金/銅の F0 と既定粗さが分かれる', () => {
  const iron = Material.metal('iron'), chrome = Material.metal('chrome');
  const gold = Material.metal('gold'), copper = Material.metal('copper');
  for (const m of [iron, chrome, gold, copper]) {
    assert.equal(m.pbr, true);
    assert.equal(m.metallic, 1);
  }
  // 鉄は中灰（明るい灰色だと空との明暗差が消えて鈍くなる）、クロームは明るく冷たい
  assert.ok(lum(iron.color) > 0.4 && lum(iron.color) < 0.6, `鉄 F0 ${iron.color}`);
  assert.ok(lum(chrome.color) > lum(iron.color), 'クロームは鉄より明るい');
  assert.ok(chrome.roughness < iron.roughness, 'クロームは鉄より滑らか');
  // 金は赤が支配的、銅はその中間
  assert.ok(gold.color[0] > gold.color[1] && gold.color[1] > gold.color[2] * 1.8, `金 F0 ${gold.color}`);
  assert.ok(copper.color[0] > copper.color[1] && copper.color[2] > gold.color[2], `銅 F0 ${copper.color}`);
  assert.equal(iron.metalPreset, 'iron');
  assert.equal(iron.clone().metalPreset, 'iron');
  assert.equal(new Material().metalPreset, null);
  // 上書きと不正名
  assert.equal(Material.metal('gold', { roughness: 0.6 }).roughness, 0.6);
  assert.throws(() => Material.metal('titanium'), RangeError);
  assert.deepEqual(Object.keys(METAL_PRESETS).sort(), ['chrome', 'copper', 'gold', 'iron']);
});

test('renderer: 本格 IBL > 解析環境 > シェーダ近似 の優先順位とキャッシュ', () => {
  const r = Object.create(WebGL2Renderer.prototype);
  r._autoEnv = null; r._autoEnvKey = ''; r.stats = {};
  const sun = { direction: new Float64Array([-0.4, -0.75, 0.53]), color: [1, 0.93, 0.82], intensity: 1.8 };
  const scene = { background: [0.6, 0.75, 0.88], environment: null, environmentAuto: { intensity: 1.15 } };
  r._updateAutoEnvironment(scene, sun);
  assert.equal(r.stats.environment, 'analytic-auto-ggx');
  const first = r._env;
  assert.ok(first instanceof EnvironmentMap);
  // 同じ条件では焼き直さない。intensity だけの変更も焼き直さず即時反映
  scene.environmentAuto = { intensity: 2 };
  r._updateAutoEnvironment(scene, sun);
  assert.equal(r._env, first);
  assert.equal(r._env.intensity, 2);
  // 太陽が大きく動いたら焼き直す
  const sun2 = { ...sun, direction: new Float64Array([0.8, -0.25, -0.4]) };
  r._updateAutoEnvironment(scene, sun2);
  assert.notEqual(r._env, first);
  // 本格 IBL があればそちらが常に優先（段階2と競合しない）
  const real = EnvironmentMap.analytic({});
  scene.environment = real;
  r._updateAutoEnvironment(scene, sun2);
  assert.equal(r._env, real);
  assert.equal(r.stats.environment, 'ibl-ggx'); // analytic() は GGX事前フィルタ既定ON
  // どちらも無ければ従来のシェーダ近似に戻る
  scene.environment = null; scene.environmentAuto = false;
  r._updateAutoEnvironment(scene, sun2);
  assert.equal(r._env, null);
  assert.equal(r.stats.environment, 'analytic-shader');
  real.dispose();
  if (r._autoEnv) r._autoEnv.dispose();
});
