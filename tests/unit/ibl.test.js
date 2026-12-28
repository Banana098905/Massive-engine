/* P3: IBL（SH irradiance・RGBE）の単体テスト。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EnvironmentMap, encodeRGBE, decodeRGBE, shBasis, shIrradiance } from '../../src/ibl.js';

function constEnv(w = 64, h = 32, rgb = [1, 1, 1]) { const data = new Float32Array(w * h * 3); for (let i = 0; i < w * h; i++) { data[i * 3] = rgb[0]; data[i * 3 + 1] = rgb[1]; data[i * 3 + 2] = rgb[2]; } return { width: w, height: h, data }; }

test('P3: RGBE は往復で元の色に近い（共有指数の量子化誤差以内）', () => {
  for (const c of [[1, 0.5, 0.25], [0.01, 0.02, 0.005], [12, 4, 100], [0, 0, 0], [255, 128, 3]]) {
    const e = encodeRGBE(c[0], c[1], c[2]), d = decodeRGBE(e[0], e[1], e[2], e[3]);
    const mx = Math.max(...c), tol = mx * 0.01 + 1e-6; // RGBE は 8bit 仮数 + 共有指数
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(d[k] - c[k]) <= tol, `[${c}] -> [${d}] tol ${tol}`);
  }
});

test('P3: SH 基底は正規直交の代表値を持つ', () => {
  const b = shBasis(0, 0, 1);
  assert.ok(Math.abs(b[0] - 0.282095) < 1e-6);
  assert.ok(Math.abs(b[2] - 0.488603) < 1e-6, 'z 成分');
  assert.ok(Math.abs(b[6] - 0.315392 * 2) < 1e-6, '3z²-1 = 2');
});

test('P3: 一定の白色環境の irradiance は π（Lambert の基準）', () => {
  const env = new EnvironmentMap(constEnv(64, 32, [1, 1, 1]));
  for (const n of [[0, 1, 0], [1, 0, 0], [0, 0, -1], [0.6, 0.6, 0.53]]) {
    const l = Math.hypot(...n), nn = n.map(v => v / l), e = shIrradiance(env.sh, nn);
    for (const ch of e) assert.ok(Math.abs(ch - Math.PI) < 0.05 * Math.PI, 'E=' + ch);
  }
});

test('P3: 方向性のある環境は明るい側の irradiance が大きい', () => {
  const w = 64, h = 32, data = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = (y + 0.5) / h, theta = (1 - v) * Math.PI, phi = ((x + 0.5) / w - 0.5) * 2 * Math.PI;
    const dx = Math.sin(theta) * Math.cos(phi);
    const k = Math.max(0, dx) ** 8, o = (y * w + x) * 3; data[o] = k * 10; data[o + 1] = k * 10; data[o + 2] = k * 10;
  }
  const env = new EnvironmentMap({ width: w, height: h, data });
  const ex = shIrradiance(env.sh, [1, 0, 0])[0], mx = shIrradiance(env.sh, [-1, 0, 0])[0];
  assert.ok(ex > mx * 3, `+X ${ex} vs -X ${mx}`);
});

test('P3: EnvironmentMap は RGBE テクスチャ・mip・入力検証を持つ', () => {
  const env = new EnvironmentMap(constEnv(64, 32, [2, 1, 0.5]));
  assert.equal(env.rgbe.length, 64 * 32 * 4);
  assert.equal(env.texture.width, 64);
  assert.equal(env.mipCount, 7);
  assert.equal(env.lodForRoughness(0), 0);
  assert.equal(env.lodForRoughness(1), 6);
  assert.equal(env.lodForRoughness(0.5), 3);
  assert.throws(() => new EnvironmentMap(null), TypeError);
  assert.throws(() => new EnvironmentMap({ width: 4, height: 4 }), TypeError);
  env.dispose();
});
