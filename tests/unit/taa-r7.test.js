import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_TAA_SETTINGS, TAA_STATUS, normalizeTaaSettings, halton, TAA_JITTER_FRAMES,
  taaJitter, jitteredViewProjection, taaHistoryWeight, taaClampHistory, taaResolvePixel,
} from '../../src/taa.js';
import { PostProcessPipeline } from '../../src/postprocessing.js';

test('R7 settings: default OFF (compat), clamps, non-finite falls back', () => {
  assert.equal(DEFAULT_TAA_SETTINGS.enabled, false);
  assert.equal(normalizeTaaSettings().enabled, false);
  const s = normalizeTaaSettings({ enabled: true, historyWeight: 2, jitterScale: -1, clampGamma: 99, maxVelocity: 0 });
  assert.deepEqual([s.enabled, s.historyWeight, s.jitterScale, s.clampGamma, s.maxVelocity], [true, 0.97, 0, 4, 1]);
  assert.equal(normalizeTaaSettings({ historyWeight: NaN }).historyWeight, DEFAULT_TAA_SETTINGS.historyWeight);
  assert.equal(normalizeTaaSettings(null).jitterScale, DEFAULT_TAA_SETTINGS.jitterScale);
  assert.equal(TAA_STATUS.implementation, 'PARTIAL');
  assert.equal(TAA_STATUS.verified, 'NOT VERIFIED');
});

test('R7 jitter: Halton sequence stays within half a pixel and cycles', () => {
  assert.equal(halton(1, 2), 0.5);
  assert.ok(Math.abs(halton(1, 3) - 1 / 3) < 1e-12);
  const seen = new Set();
  for (let f = 0; f < TAA_JITTER_FRAMES; f++) {
    const [x, y] = taaJitter(f);
    assert.ok(Math.abs(x) <= 0.5 && Math.abs(y) <= 0.5, `frame ${f}: ${x},${y}`);
    seen.add(x.toFixed(6) + ',' + y.toFixed(6));
  }
  assert.equal(seen.size, TAA_JITTER_FRAMES); // 全フレームで違う位置を踏む
  assert.deepEqual(taaJitter(TAA_JITTER_FRAMES), taaJitter(0)); // 循環
  assert.deepEqual(taaJitter(3, 0), [0, 0]); // jitterScale 0 は無ジッタ
  const half = taaJitter(3, 0.5), full = taaJitter(3, 1);
  assert.ok(Math.abs(half[0] * 2 - full[0]) < 1e-12);
});

test('R7 jittered projection: shifts clip by jitter pixels, original untouched', () => {
  // 単位行列: clip = position。w=1 の点は jitterPx/resolution*2 だけ NDC がずれる
  const identity = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
  const out = jitteredViewProjection(identity, [0.5, -0.25], 1000, 500);
  assert.ok(Math.abs(out[12] - 0.001) < 1e-12); // 2*0.5/1000
  assert.ok(Math.abs(out[13] - (-0.001)) < 1e-12); // 2*-0.25/500
  assert.equal(identity[12], 0);
  // 透視行列でも clip.x += jx*clip.w になる（w行をx行へ足す）
  const persp = [2,0,0,0, 0,2,0,0, 0,0,-1,-1, 0,0,-0.2,0];
  const j = jitteredViewProjection(persp, [0.5, 0], 100, 100);
  assert.ok(Math.abs(j[8] - (0 + 0.01 * -1)) < 1e-12);
  assert.ok(Math.abs(j[0] - 2) < 1e-12);
});

test('R7 history weight: full at rest, fades with velocity, zero at max', () => {
  assert.equal(taaHistoryWeight(0.9, 0), 0.9);
  const slow = taaHistoryWeight(0.9, 4, 32);
  const fast = taaHistoryWeight(0.9, 16, 32);
  assert.ok(slow < 0.9 && fast < slow, `${slow} ${fast}`);
  assert.equal(taaHistoryWeight(0.9, 32, 32), 0);
  assert.equal(taaHistoryWeight(0.9, 100, 32), 0);
  assert.equal(taaHistoryWeight(0, 0), 0);
});

test('R7 clamp: history outside neighborhood variance is pulled back (ghost control)', () => {
  const neighbors = Array.from({ length: 9 }, () => [0.5, 0.5, 0.5]);
  // 近傍が一様なら履歴の明るい残像は平均へ寄る
  assert.deepEqual(taaClampHistory([1, 1, 1], neighbors, 1.25), [0.5, 0.5, 0.5]);
  // 近傍にばらつきがあれば、その範囲内の履歴は残る
  const varied = [[0,0,0],[1,1,1],[0,0,0],[1,1,1],[0.5,0.5,0.5],[0,0,0],[1,1,1],[0,0,0],[1,1,1]];
  const kept = taaClampHistory([0.9, 0.1, 0.5], varied, 1.25);
  assert.ok(kept[0] > 0.8 && kept[1] < 0.2, JSON.stringify(kept));
  // gamma が大きいほど緩い
  const tight = taaClampHistory([1, 1, 1], varied, 0.25);
  const loose = taaClampHistory([1, 1, 1], varied, 4);
  assert.ok(loose[0] > tight[0]);
});

test('R7 resolve: blends at rest, current only when history invalid or fast', () => {
  const neighbors = Array.from({ length: 9 }, (_, i) => [0.4 + i * 0.025, 0.5, 0.5]);
  const still = taaResolvePixel([0.5, 0.5, 0.5], [0.6, 0.5, 0.5], neighbors, { historyWeight: 0.9 }, 0, true);
  assert.ok(still[0] > 0.55 && still[0] < 0.6, JSON.stringify(still)); // 履歴寄り
  assert.deepEqual(taaResolvePixel([0.5, 0.5, 0.5], [1, 1, 1], neighbors, {}, 0, false), [0.5, 0.5, 0.5]);
  const fast = taaResolvePixel([0.5, 0.5, 0.5], [0.6, 0.5, 0.5], neighbors, { historyWeight: 0.9, maxVelocity: 32 }, 64, true);
  assert.deepEqual(fast, [0.5, 0.5, 0.5]);
  // 静止を繰り返すと履歴へ収束する（蓄積の性質）
  let acc = [0, 0, 0];
  const nb = Array.from({ length: 9 }, () => [1, 1, 1]);
  for (let i = 0; i < 60; i++) acc = taaResolvePixel([1, 1, 1], acc, nb, { historyWeight: 0.9, clampGamma: 4 }, 0, true);
  assert.ok(acc[0] > 0.99, String(acc[0]));
});

test('R7 pipeline: taa effect registered, default OFF, validated', () => {
  const pipe = new PostProcessPipeline();
  assert.equal(pipe.effects.get('taa').enabled, false);
  assert.equal(pipe.active, false);
  pipe.setEffect('taa', { enabled: true, historyWeight: 5, jitterScale: 0.5 });
  const t = pipe.effects.get('taa');
  assert.deepEqual([t.enabled, t.historyWeight, t.jitterScale], [true, 0.97, 0.5]);
  assert.equal(pipe.active, true);
  assert.throws(() => pipe.setEffect('taa', { historyWeight: NaN }), TypeError);
});

test('R7 renderer wiring: jitter only on main pass, MSAA off while TAA, history ping-pong', () => {
  const src = readFileSync(new URL('../../src/renderer.js', import.meta.url), 'utf8');
  assert.ok(src.includes('jitteredViewProjection(camera.viewProjection, taaJitterPx, postW, postH)'));
  assert.ok(src.includes('var msaa=taaOn?null:'));
  assert.ok(src.includes('_renderTAA(this._postTarget.tex, this._postTarget.depth'));
  assert.ok(src.includes("this.stats.taa = taaOn ? 'on' : 'off'"));
  assert.ok(src.includes('resetTaaHistory()'));
  // WebGL2 に無い API を使っていない（真っ黒事故の回帰防止）
  assert.ok(!/gl\.(disablei|enablei|colorMaski|blendFunci)\(/.test(src));
  const engine = readFileSync(new URL('../../src/engine.js', import.meta.url), 'utf8');
  assert.ok(engine.includes('resetTaaHistory()'));
});

test('R7 public API: exported from index', async () => {
  const ME = await import('../../src/index.js');
  for (const name of ['DEFAULT_TAA_SETTINGS', 'TAA_STATUS', 'normalizeTaaSettings', 'halton',
    'TAA_JITTER_FRAMES', 'taaJitter', 'jitteredViewProjection', 'taaHistoryWeight',
    'taaClampHistory', 'taaResolvePixel']) {
    assert.ok(ME[name] !== undefined, name);
    assert.ok(ME.default[name] !== undefined, 'default.' + name);
  }
});
