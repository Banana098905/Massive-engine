import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  QUALITY_PRESETS, QUALITY_NAMES, ADAPTIVE_STEPS, AdaptiveQuality,
  normalizeQualitySettings, effectiveQualitySettings, capPostEffectSettings,
  recommendedQualityForDevice, summarizeFrameStats
} from '../../src/quality.js';
import * as ME from '../../src/index.js';

test('R12 quality: 既存4項目は従来値のまま（既定互換）', () => {
  assert.deepEqual(QUALITY_NAMES, ['low', 'medium', 'high', 'ultra']);
  const legacy = {
    low: { renderScale: 0.6, shadows: false, shadowMapSize: 1024, lodBias: 2 },
    medium: { renderScale: 0.8, shadows: true, shadowMapSize: 1024, lodBias: 1.25 },
    high: { renderScale: 1, shadows: true, shadowMapSize: 2048, lodBias: 1 },
    ultra: { renderScale: 1, shadows: true, shadowMapSize: 4096, lodBias: 0.8 }
  };
  for (const name of QUALITY_NAMES) {
    for (const [k, v] of Object.entries(legacy[name])) assert.equal(QUALITY_PRESETS[name][k], v, name + '.' + k);
  }
  // 既定 high では従来の手動既定（SSR 40step/0.5、ブルーム3段、MSAA4）を抑えない
  const high = normalizeQualitySettings('high');
  assert.ok(high.ssrSteps >= 40 && high.ssrResolutionScale >= 0.5);
  assert.ok(high.bloomIterations >= 3 && high.antialiasSamples >= 4 && high.reflectionResolution >= 2048);
});

test('R12 quality: 段が上がるほど上限が単調に緩む', () => {
  const qs = QUALITY_NAMES.map(n => normalizeQualitySettings(n));
  for (let i = 1; i < qs.length; i++) {
    assert.ok(qs[i].renderScale >= qs[i - 1].renderScale);
    assert.ok(qs[i].shadowMapSize >= qs[i - 1].shadowMapSize);
    assert.ok(qs[i].reflectionResolution >= qs[i - 1].reflectionResolution);
    assert.ok(qs[i].ssrSteps >= qs[i - 1].ssrSteps);
    assert.ok(qs[i].bloomIterations >= qs[i - 1].bloomIterations);
  }
  assert.equal(qs[0].aoEnabled, false);
  assert.equal(qs[1].maxPixelRatio, 1.5); // スマホ既定と一致
});

test('R12 quality: 正規化はクランプし、未知の段は例外', () => {
  assert.throws(() => normalizeQualitySettings('bogus'), RangeError);
  const q = normalizeQualitySettings({ name: 'medium', renderScale: 99, ssrSteps: 9999, cloudQuality: 'bogus', volumetricQuality: 'ultra' });
  assert.equal(q.name, 'custom');
  assert.equal(q.renderScale, 2);
  assert.equal(q.ssrSteps, 128);
  assert.equal(q.cloudQuality, 'medium'); // 不正値は段の既定へ
  assert.equal(q.volumetricQuality, 'ultra');
  assert.equal(normalizeQualitySettings().name, 'high');
});

test('R12 quality: 自動最適化の段階で実効品質が下がる', () => {
  const base = effectiveQualitySettings('high', 0);
  const deep = effectiveQualitySettings('high', 7);
  assert.ok(deep.renderScale < base.renderScale);
  assert.equal(deep.shadows, false);
  assert.ok(deep.reflectionResolution < base.reflectionResolution);
  assert.ok(deep.ssrSteps < base.ssrSteps);
  assert.equal(deep.cloudQuality, 'low');
  assert.equal(deep.volumetricQuality, 'low');
  assert.equal(deep.aoEnabled, false);
  assert.equal(deep.probeCapturesPerFrame, 1);
  // 段階は単調（途中で重くならない）
  let prev = Infinity;
  for (let level = 0; level < ADAPTIVE_STEPS.length; level++) {
    const q = effectiveQualitySettings('ultra', level);
    assert.ok(q.renderScale <= prev + 1e-9, 'level ' + level);
    prev = q.renderScale;
  }
});

test('R12 quality: ポスト上限は手動設定を書き換えず、軽い側だけへ抑える', () => {
  const manual = { enabled: true, steps: 96, resolutionScale: 1 };
  const capped = capPostEffectSettings('ssr', manual, 'low');
  assert.equal(capped.steps, QUALITY_PRESETS.low.ssrSteps);
  assert.equal(capped.resolutionScale, 0.25);
  assert.equal(manual.steps, 96); // 元は不変（段を上げ直せば戻る）
  assert.equal(capPostEffectSettings('ssr', manual, 'ultra').steps, 96);
  const vol = capPostEffectSettings('volumetric', { enabled: true, quality: 'ultra', steps: 64, resolutionScale: 1 }, 'medium');
  assert.equal(vol.quality, 'medium');
  assert.equal(vol.steps, 0); // 段の値へ戻す
  assert.equal(capPostEffectSettings('bloom', { enabled: true, iterations: 6 }, 'medium').iterations, 3);
  assert.equal(capPostEffectSettings('ao', { enabled: true }, 'low').enabled, false);
  assert.equal(capPostEffectSettings('ao', { enabled: true }, 'high').enabled, true);
  assert.equal(capPostEffectSettings('antialias', { enabled: true, samples: 8 }, 'medium').samples, 4);
});

test('R12 quality: 端末推奨はスマホ既定と一致する', () => {
  const mobile = recommendedQualityForDevice({ mobile: true });
  assert.equal(mobile.quality, 'medium');
  assert.equal(mobile.maxPixelRatio, 1.5);
  assert.deepEqual(mobile.adaptiveQuality, { targetFps: 30, minScale: 0.5 });
  assert.equal(recommendedQualityForDevice({ mobile: true, hardwareConcurrency: 4 }).quality, 'low');
  assert.equal(recommendedQualityForDevice({}).quality, 'high');
  assert.equal(recommendedQualityForDevice({ hardwareConcurrency: 16, deviceMemory: 16 }).quality, 'ultra');
});

test('R12 quality: fps要約と自動最適化の段階遷移', () => {
  const s = summarizeFrameStats({ frameMs: 20, cpuMs: 5, renderMs: 3, gpuMs: null, frameP95Ms: 25 });
  assert.equal(s.fps, 50);
  assert.equal(s.gpuMs, null); // 計測不可は null（偽装しない）
  const a = new AdaptiveQuality({ targetFps: 30, minScale: 0.5 });
  let changed = false;
  for (let i = 0; i < 200 && !changed; i++) changed = a.tick(50, 20, null, i * 50);
  assert.ok(changed && a.level > 0, '重いフレームで段階が下がる');
});

test('R12 quality: エンジン配線（ctx.quality・上限適用・stats）', () => {
  const engine = readFileSync(new URL('../../src/engine.js', import.meta.url), 'utf8');
  assert.ok(engine.includes('quality: effQ'), 'render ctx carries effective quality');
  assert.ok(engine.includes('getEffectiveQuality()'));
  assert.ok(engine.includes('applyQualityToSystems'));
  assert.ok(engine.includes('getPerformanceStats()'));
  const renderer = readFileSync(new URL('../../src/renderer.js', import.meta.url), 'utf8');
  for (const name of ['ssr', 'volumetric', 'bloom', 'ao', 'antialias', 'motionBlur']) {
    assert.ok(renderer.includes("capPostEffectSettings('" + name + "'"), name + ' cap wired');
  }
  assert.ok(renderer.includes('this._quality.reflectionResolution'), 'reflection cap wired');
  assert.ok(renderer.includes('probeCapturesPerFrame'), 'probe capture cap wired');
  assert.ok(!/gl\.(disablei|enablei|colorMaski|blendFunci)\(/.test(renderer), 'no non-WebGL2 calls');
});

test('R12 quality: 公開API', () => {
  for (const name of ['QUALITY_NAMES', 'QUALITY_STATUS', 'ADAPTIVE_STEPS', 'normalizeQualitySettings',
    'effectiveQualitySettings', 'capPostEffectSettings', 'recommendedQualityForDevice', 'summarizeFrameStats']) {
    assert.ok(ME[name] !== undefined, name);
  }
  assert.equal(ME.QUALITY_STATUS.implementation, 'PARTIAL');
});
