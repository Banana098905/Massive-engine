// 雨筋の作り替え（2026-12-28）の単体テスト。
// 線（太さ1px・濃さ一律）からカメラ向き四角形＋距離減衰への変更を固定する。
// 実描画の確認ではない。見た目の合否は実描画・実機確認で別途判定する。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Scene, PerspectiveCamera } from '../../src/node.js';
import {
  RainSystem, RAIN_DEFAULTS, RAIN_FADE_BANDS,
  rainNearFade, rainStreakFade, rainStreakWidth, rainFadeBand,
  rainWindGust, rainSplashStyle, rainRippleStyle,
} from '../../src/rain.js';

test('距離減衰: 至近で消え、中距離で最大、遠方で薄くなる', () => {
  assert.equal(rainNearFade(0.3), 0, '0.5m以内は見えない');
  assert.equal(rainNearFade(2.4), 1, '2.4mで通常の濃さ');
  assert.ok(rainNearFade(1.2) > 0 && rainNearFade(1.2) < 1, '間は滑らかに増える（突然消えない）');
  const mid = rainStreakFade(8, 48);
  assert.ok(mid > 0.95, '中距離はほぼ最大');
  const far = rainStreakFade(40, 48);
  assert.ok(far > 0 && far < 0.35, '範囲の縁では薄いが0にはならない');
  assert.equal(rainStreakFade(0.2, 48), 0, '至近は消える');
  assert.ok(Number.isFinite(rainStreakFade(NaN, NaN)), '不正入力でも有限');
});

test('太さ: 距離にほぼ比例し、上下限がある', () => {
  assert.ok(rainStreakWidth(20) > rainStreakWidth(10) * 1.8, '遠いほど太い（画面上の太さを保つ）');
  assert.ok(rainStreakWidth(0.5) >= 0.0035, '至近でも下限がある');
  assert.ok(rainStreakWidth(500) <= 0.06, '遠方でも上限がある');
  // 画面上の太さ（幅/距離）が中距離でほぼ一定
  const ratio = d => rainStreakWidth(d) / d;
  assert.ok(Math.abs(ratio(10) - ratio(25)) < 0.0002);
});

test('濃さの帯: 0..1 が 0..7 へ単調に写る', () => {
  assert.equal(rainFadeBand(0), 0);
  assert.equal(rainFadeBand(1), RAIN_FADE_BANDS - 1);
  assert.equal(rainFadeBand(99), RAIN_FADE_BANDS - 1, '範囲外はクランプ');
  let prev = -1;
  for (let f = 0; f <= 1.001; f += 0.1) {
    const b = rainFadeBand(f);
    assert.ok(b >= prev && b < RAIN_FADE_BANDS);
    prev = b;
  }
});

test('突風: 平均1のまわりで揺れ、止まらない', () => {
  let min = Infinity, max = -Infinity, sum = 0;
  const n = 2000;
  for (let i = 0; i < n; i++) {
    const g = rainWindGust(i * 0.05);
    min = Math.min(min, g); max = Math.max(max, g); sum += g;
  }
  assert.ok(min > 0.5 && max < 1.5, `範囲内 (${min.toFixed(2)}..${max.toFixed(2)})`);
  assert.ok(Math.abs(sum / n - 1) < 0.05, '平均はほぼ1');
  assert.ok(max - min > 0.4, '実際に揺れる');
});

test('跳ね・波紋: 広がりながら薄くなり、両端で消える', () => {
  for (const style of [rainSplashStyle, rainRippleStyle]) {
    assert.equal(style(0).alpha, 0, '出た瞬間は透明（突然現れない）');
    assert.ok(style(0.3).alpha > 0, '途中は見える');
    assert.ok(style(1).alpha < 0.01, '終わりは消える');
    assert.ok(style(0.9).radius > style(0.1).radius, '半径は広がる');
  }
});

test('筋は四角形で、長さにばらつきがあり、至近の筋は薄い帯になる', () => {
  const scene = new Scene();
  const cam = new PerspectiveCamera(50, 0.1, 5000);
  cam.setPosition(0, 4, 14); cam.lookAt(0, 2, 0);
  const rain = new RainSystem(scene, { enabled: true, rate: 1, windStrength: 0, quality: 'medium' });
  for (let i = 0; i < 5; i++) rain.update(1 / 60, cam);
  const geo = rain._streaks.geometry;
  assert.equal(geo.mode, 'triangles', '線ではなく四角形');
  assert.ok(geo.uvs && geo.indices, 'UV（濃さの帯）とインデックスがある');
  assert.equal(geo.normals, null, 'unlit用に法線を落として転送量を減らす');
  // 筋の長さ（頭左→尾左）の分布: 一律でない
  const pos = geo.positions;
  const lens = [];
  for (let i = 0; i < 400; i++) {
    const o = i * 12;
    if (pos[o + 1] < -5) continue; // 非表示分
    lens.push(Math.hypot(pos[o + 3] - pos[o], pos[o + 4] - pos[o + 1], pos[o + 5] - pos[o + 2]));
  }
  assert.ok(lens.length > 100);
  const mn = Math.min(...lens), mx = Math.max(...lens);
  assert.ok(mx > mn * 1.5, `長さにばらつきがある (${mn.toFixed(2)}..${mx.toFixed(2)})`);
  assert.ok(mx <= RAIN_DEFAULTS.streakLength * 1.3, '長すぎる筋が無い');
  // UVのUは帯の範囲内
  for (let i = 0; i < geo.uvs.length; i += 2) {
    assert.ok(geo.uvs[i] >= 0 && geo.uvs[i] <= 1);
  }
  rain.dispose();
});

test('rateを下げると非表示分が潰れ、書き込み範囲も減る', () => {
  const scene = new Scene();
  const cam = new PerspectiveCamera(50, 0.1, 5000);
  cam.setPosition(0, 4, 14);
  const rain = new RainSystem(scene, { enabled: true, rate: 1, quality: 'low' });
  rain.update(1 / 60, cam);
  const full = rain._streakWritten;
  rain.setOptions({ rate: 0.2 });
  rain.update(1 / 60, cam);
  assert.ok(rain._streakWritten < full * 0.3, '書き込み本数が減る');
  const pos = rain._streaks.geometry.positions;
  const o = (full - 1) * 12; // 最後の筋は非表示で地面下
  assert.ok(pos[o + 1] < rain.options.groundY, '非表示の筋は地面下に潰れる');
  rain.dispose();
});

test('水たまり模様は繰り返し周期を持ち、割合の小変更で作り直さない', () => {
  const scene = new Scene();
  const rain = new RainSystem(scene, { enabled: true, puddleCoverage: 0.45 });
  const uv = rain._puddles.geometry.uvs;
  assert.ok(Math.max(...uv) > 2, 'UVが繰り返し分に拡大されている（全面引き伸ばしではない）');
  const before = rain._puddles;
  rain.setOptions({ puddleCoverage: 0.5 });
  assert.equal(rain._puddles, before, '小変更では模様を作り直さない（スライダーの重さ対策）');
  rain.setOptions({ puddleCoverage: 0.9 });
  assert.notEqual(rain._puddles, before, '大きな変更では作り直す');
  // 平面位置は模様周期(16m)の倍数に固定される
  const cam = new PerspectiveCamera(50, 0.1, 5000);
  cam.setPosition(13.7, 4, -29.2);
  rain.update(1 / 60, cam);
  const p = rain._puddles.position;
  assert.ok(Math.abs(p[0] % 16) < 1e-6 && Math.abs(p[2] % 16) < 1e-6, '模様が地面に固定される');
  rain.dispose();
});

test('examples/lab に存在しないAPIが残っていない', () => {
  for (const f of ['examples/sky-cloud-rain.html', 'examples/environment-demo.html', 'lab/rain.html', 'lab/light.html']) {
    const html = readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
    assert.ok(!/addAmbientLight|addDirectionalLight/.test(html), f + ' に存在しないライトAPI');
    assert.ok(!/rate:\s*900/.test(html), f + ' の rate は 0..1');
  }
});
