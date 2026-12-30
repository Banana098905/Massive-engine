import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PostProcessPipeline, mat4,
  ANTIALIAS_MODES, COLOR_GRADE_PRESET_NAMES, COLOR_GRADE_PRESETS,
  DEFAULT_ANTIALIAS_SETTINGS, DEFAULT_DEPTH_OF_FIELD_SETTINGS, DEFAULT_MOTION_BLUR_SETTINGS,
  DEFAULT_VIGNETTE_SETTINGS, DEFAULT_COLOR_GRADE_SETTINGS, DEFAULT_BLOOM_FINISH_SETTINGS,
  CAMERA_FINISH_DEFAULTS, normalizeAntialiasSettings, normalizeDepthOfFieldSettings,
  normalizeMotionBlurSettings, normalizeVignetteSettings, normalizeColorGradeSettings,
  normalizeBloomFinishSettings, normalizeCameraFinishSettings, resolveColorGrade,
  circleOfConfusionPx, colorGradeRGB, vignetteFactor, motionBlurVelocity, CAMERA_FINISH_STATUS
} from '../../src/index.js';

const close = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} != ${b}`);

test('camera-finish: defaults are all OFF with the specified schema values', () => {
  assert.deepEqual({ ...DEFAULT_ANTIALIAS_SETTINGS }, { enabled: false, mode: 'fxaa', samples: 4, strength: 1 });
  assert.deepEqual({ ...DEFAULT_DEPTH_OF_FIELD_SETTINGS }, { enabled: false, focusDistance: 10, focusRange: 6, aperture: 2.8, focalLength: 35, maxBlur: 12 });
  assert.deepEqual({ ...DEFAULT_MOTION_BLUR_SETTINGS }, { enabled: false, strength: 0.5, shutter: 0.5, samples: 12, velocityBuffer: false });
  assert.deepEqual({ ...DEFAULT_VIGNETTE_SETTINGS }, { enabled: false, strength: 0.35, radius: 0.75, softness: 0.45 });
  assert.deepEqual({ ...DEFAULT_COLOR_GRADE_SETTINGS }, { enabled: false, preset: 'custom', saturation: 1, contrast: 1, temperature: 0, tint: 0 });
  assert.deepEqual({ ...DEFAULT_BLOOM_FINISH_SETTINGS }, { softKnee: 0, radius: 1 });
  const p = new PostProcessPipeline();
  assert.equal(p.active, false);
  for (const n of ['antialias', 'depthOfField', 'motionBlur', 'vignette', 'colorGrade']) assert.equal(p.effects.get(n).enabled, false, n);
  assert.equal(p.effects.get('bloom').softKnee, 0);
  assert.equal(p.effects.get('bloom').radius, 1);
  assert.deepEqual(Object.keys(CAMERA_FINISH_DEFAULTS).sort(), ['antialias', 'colorGrade', 'depthOfField', 'motionBlur', 'vignette']);
});

test('camera-finish: normalize clamps every range and repairs invalid values', () => {
  assert.deepEqual(normalizeAntialiasSettings({ enabled: true, mode: 'both', samples: 99, strength: 2 }),
    { enabled: true, mode: 'both', samples: 8, strength: 1 });
  assert.deepEqual(normalizeAntialiasSettings({ mode: 'taa', samples: 1, strength: NaN }),
    { enabled: false, mode: 'fxaa', samples: 2, strength: 1 });
  const dof = normalizeDepthOfFieldSettings({ focusDistance: 0, focusRange: 999, aperture: 0.1, focalLength: 1000, maxBlur: 99 });
  assert.deepEqual([dof.focusDistance, dof.focusRange, dof.aperture, dof.focalLength, dof.maxBlur], [0.1, 200, 0.7, 200, 32]);
  const mb = normalizeMotionBlurSettings({ strength: 9, shutter: -1, samples: 100 });
  assert.deepEqual([mb.strength, mb.shutter, mb.samples], [2, 0, 24]);
  assert.equal(normalizeMotionBlurSettings({ samples: 1 }).samples, 4);
  const vg = normalizeVignetteSettings({ strength: 2, radius: 9, softness: 0 });
  assert.deepEqual([vg.strength, vg.radius, vg.softness], [1, 1.5, 0.01]);
  const cg = normalizeColorGradeSettings({ preset: 'sepia', saturation: 9, contrast: -1, temperature: 5, tint: -5 });
  assert.deepEqual([cg.preset, cg.saturation, cg.contrast, cg.temperature, cg.tint], ['custom', 2, 0, 1, -1]);
  assert.deepEqual(normalizeBloomFinishSettings({ softKnee: 2, radius: 0 }), { softKnee: 1, radius: 0.25 });
  const all = normalizeCameraFinishSettings({ vignette: { enabled: true } });
  assert.equal(all.vignette.enabled, true);
  assert.equal(all.antialias.enabled, false);
  assert.deepEqual([...ANTIALIAS_MODES], ['fxaa', 'msaa', 'both']);
  assert.deepEqual([...COLOR_GRADE_PRESET_NAMES], ['custom', 'natural', 'warm', 'cool', 'vivid', 'mono']);
});

test('color grade: preset values match the specification exactly', () => {
  assert.deepEqual({ ...COLOR_GRADE_PRESETS.natural }, { saturation: 1.05, contrast: 1.03, temperature: 0.05, tint: 0 });
  assert.deepEqual({ ...COLOR_GRADE_PRESETS.warm }, { saturation: 1.08, contrast: 1.02, temperature: 0.35, tint: 0.05 });
  assert.deepEqual({ ...COLOR_GRADE_PRESETS.cool }, { saturation: 0.95, contrast: 1.04, temperature: -0.35, tint: -0.05 });
  assert.deepEqual({ ...COLOR_GRADE_PRESETS.vivid }, { saturation: 1.35, contrast: 1.12, temperature: 0.1, tint: 0 });
  assert.deepEqual({ ...COLOR_GRADE_PRESETS.mono }, { saturation: 0, contrast: 1.08, temperature: 0, tint: 0 });
  // preset が custom 以外ならプリセットが実効値。custom なら保存値。
  assert.deepEqual(resolveColorGrade({ preset: 'warm', saturation: 0.1 }), { ...COLOR_GRADE_PRESETS.warm });
  assert.deepEqual(resolveColorGrade({ preset: 'custom', saturation: 0.1, contrast: 1, temperature: 0, tint: 0 }),
    { saturation: 0.1, contrast: 1, temperature: 0, tint: 0 });
});

test('dof: circle of confusion is zero at focus and inside the focus range', () => {
  close(circleOfConfusionPx(10), 0);
  close(circleOfConfusionPx(7), 0);   // focusRange 6 の全幅 = 10 +/- 3
  close(circleOfConfusionPx(13), 0);
  assert.ok(circleOfConfusionPx(13.5) > 0);
  assert.ok(circleOfConfusionPx(6.5) > 0);
});

test('dof: blur grows away from focus, both near and far, capped by maxBlur', () => {
  const near1 = circleOfConfusionPx(6), near2 = circleOfConfusionPx(3);
  const far1 = circleOfConfusionPx(16), far2 = circleOfConfusionPx(40);
  assert.ok(near2 > near1 && near1 > 0, `${near1} ${near2}`);
  assert.ok(far2 > far1 && far1 > 0, `${far1} ${far2}`);
  assert.ok(far2 <= 12 && near2 <= 12);
  close(circleOfConfusionPx(40, { maxBlur: 5 }), 5);
  close(circleOfConfusionPx(Infinity), 12); // 遠景（空）は最大ぼけ
  close(circleOfConfusionPx(20, { maxBlur: 0 }), 0);
});

test('dof: smaller aperture value and longer focal length blur more', () => {
  const base = circleOfConfusionPx(13.5);
  assert.ok(circleOfConfusionPx(13.5, { aperture: 0.7 }) > base);
  assert.ok(circleOfConfusionPx(13.5, { aperture: 22 }) < base);
  assert.ok(circleOfConfusionPx(13.5, { focalLength: 200 }) > base);
  assert.ok(circleOfConfusionPx(13.5, { focalLength: 8 }) < base);
  // 焦点では絞り・焦点距離によらず 0
  close(circleOfConfusionPx(10, { aperture: 0.7, focalLength: 200 }), 0);
});

test('color grade: identity at neutral settings', () => {
  const out = colorGradeRGB([0.2, 0.5, 0.8]);
  close(out[0], 0.2); close(out[1], 0.5); close(out[2], 0.8);
  const custom = colorGradeRGB([0.2, 0.5, 0.8], { preset: 'custom', saturation: 1, contrast: 1, temperature: 0, tint: 0 });
  close(custom[0], 0.2); close(custom[1], 0.5); close(custom[2], 0.8);
});

test('color grade: saturation, mono, contrast, temperature, tint directions', () => {
  const vivid = colorGradeRGB([0.8, 0.2, 0.2], { saturation: 2 });
  assert.ok(vivid[0] > 0.8 && vivid[1] < 0.2);
  const gray = colorGradeRGB([0.8, 0.2, 0.2], { saturation: 0 });
  close(gray[0], gray[1]); close(gray[1], gray[2]);
  const mono = colorGradeRGB([0.2, 0.5, 0.8], { preset: 'mono' });
  close(mono[0], mono[1]); close(mono[1], mono[2]);
  const con = colorGradeRGB([0.75, 0.25, 0.5], { contrast: 2 });
  close(con[0], 1); close(con[1], 0); close(con[2], 0.5);
  const warm = colorGradeRGB([0.5, 0.5, 0.5], { temperature: 1 });
  assert.ok(warm[0] > 0.5 && warm[2] < 0.5);
  const cool = colorGradeRGB([0.5, 0.5, 0.5], { temperature: -1 });
  assert.ok(cool[0] < 0.5 && cool[2] > 0.5);
  const magenta = colorGradeRGB([0.5, 0.5, 0.5], { tint: 1 });
  assert.ok(magenta[0] > 0.5 && magenta[1] < 0.5 && magenta[2] > 0.5);
  for (const v of colorGradeRGB([2, -1, 0.5], { saturation: 2, contrast: 2 })) assert.ok(v >= 0 && v <= 1);
});

test('vignette: center is 1, corners are 1-strength, monotonic outward', () => {
  close(vignetteFactor([0.5, 0.5]), 1);
  close(vignetteFactor([0, 0]), 1 - 0.35);
  close(vignetteFactor([1, 1]), 1 - 0.35);
  close(vignetteFactor([0, 0], { strength: 1 }), 0);
  close(vignetteFactor([0, 0], { strength: 0 }), 1);
  const mid = vignetteFactor([0.95, 0.5]);
  assert.ok(mid < 1 && mid > vignetteFactor([1, 0.5]));
  // aspect を変えても四隅は同じ（画面相対の正規化）
  close(vignetteFactor([0, 0], {}, 16 / 9), vignetteFactor([0, 0], {}, 1));
  close(vignetteFactor([0.5, 0.5], {}, 16 / 9), 1);
});

function viewProj(eye) {
  const view = mat4.create(), proj = mat4.create(), vp = mat4.create();
  mat4.lookAt(view, eye, [0, 0, 0], [0, 1, 0]);
  mat4.perspective(proj, Math.PI / 3, 16 / 9, 0.1, 100);
  mat4.multiply(vp, proj, view);
  return vp;
}

test('motion blur: static camera velocity is zero, first frame is zero', () => {
  const vp = viewProj([0, 0, 10]);
  const inv = mat4.create(); mat4.invert(inv, vp);
  const [vx, vy] = motionBlurVelocity([0.5, 0.5], 0.9, vp, inv);
  close(vx, 0, 1e-9); close(vy, 0, 1e-9);
  assert.deepEqual(motionBlurVelocity([0.5, 0.5], 0.9, null, inv), [0, 0]);
  assert.deepEqual(motionBlurVelocity([0.5, 0.5], 0.9, vp, null), [0, 0]);
});

test('motion blur: camera move gives velocity, scaled by strength and shutter', () => {
  const prev = viewProj([0, 0, 10]);
  const curr = viewProj([1, 0, 10]);
  const inv = mat4.create(); mat4.invert(inv, curr);
  const [vx, vy] = motionBlurVelocity([0.5, 0.5], 0.9, prev, inv);
  assert.ok(Math.abs(vx) > 0.001, `vx=${vx}`);
  close(vy, 0, 1e-9);
  const [sx] = motionBlurVelocity([0.5, 0.5], 0.9, prev, inv, { strength: 0.5, shutter: 0.5 });
  close(sx, vx * 0.25, 1e-12);
  const [zx] = motionBlurVelocity([0.5, 0.5], 0.9, prev, inv, { strength: 1, shutter: 0 });
  close(zx, 0);
});

test('pipeline: antialias validation (mode, samples, strength)', () => {
  const p = new PostProcessPipeline();
  p.setEffect('antialias', { enabled: true, mode: 'both', samples: 99, strength: 2 });
  assert.deepEqual(p.effects.get('antialias'), { enabled: true, mode: 'both', samples: 8, strength: 1 });
  p.setEffect('antialias', { samples: 1 });
  assert.equal(p.effects.get('antialias').samples, 2);
  for (const mode of ANTIALIAS_MODES) p.setEffect('antialias', { mode });
  assert.throws(() => p.setEffect('antialias', { mode: 'taa' }), RangeError);
  assert.throws(() => p.setEffect('antialias', { samples: NaN }), TypeError);
  assert.equal(p.active, true);
});

test('pipeline: depthOfField / motionBlur / vignette ranges are clamped', () => {
  const p = new PostProcessPipeline();
  p.setEffect('depthOfField', { enabled: true, focusDistance: 0, focusRange: 999, aperture: 99, focalLength: 1, maxBlur: 99 });
  const d = p.effects.get('depthOfField');
  assert.deepEqual([d.focusDistance, d.focusRange, d.aperture, d.focalLength, d.maxBlur], [0.1, 200, 22, 8, 32]);
  p.setEffect('motionBlur', { enabled: true, strength: 9, shutter: 9, samples: 99 });
  const m = p.effects.get('motionBlur');
  assert.deepEqual([m.strength, m.shutter, m.samples], [2, 1, 24]);
  p.setEffect('motionBlur', { samples: 1 });
  assert.equal(p.effects.get('motionBlur').samples, 4);
  p.setEffect('vignette', { enabled: true, strength: 9, radius: 9, softness: 0 });
  const v = p.effects.get('vignette');
  assert.deepEqual([v.strength, v.radius, v.softness], [1, 1.5, 0.01]);
  assert.throws(() => p.setEffect('depthOfField', { aperture: NaN }), TypeError);
  assert.throws(() => p.setEffect('motionBlur', { shutter: Infinity }), TypeError);
});

test('pipeline: colorGrade validation (preset and ranges)', () => {
  const p = new PostProcessPipeline();
  for (const preset of COLOR_GRADE_PRESET_NAMES) p.setEffect('colorGrade', { preset });
  assert.throws(() => p.setEffect('colorGrade', { preset: 'sepia' }), RangeError);
  p.setEffect('colorGrade', { enabled: true, preset: 'custom', saturation: 9, contrast: -1, temperature: 9, tint: -9 });
  const g = p.effects.get('colorGrade');
  assert.deepEqual([g.saturation, g.contrast, g.temperature, g.tint], [2, 0, 1, -1]);
});

test('pipeline: bloom softKnee and radius validation, defaults keep old behavior', () => {
  const p = new PostProcessPipeline();
  assert.equal(p.effects.get('bloom').softKnee, 0);
  assert.equal(p.effects.get('bloom').radius, 1);
  p.setEffect('bloom', { enabled: true, softKnee: 9, radius: 99 });
  assert.deepEqual([p.effects.get('bloom').softKnee, p.effects.get('bloom').radius], [1, 4]);
  p.setEffect('bloom', { softKnee: -1, radius: 0 });
  assert.deepEqual([p.effects.get('bloom').softKnee, p.effects.get('bloom').radius], [0, 0.25]);
  assert.throws(() => p.setEffect('bloom', { softKnee: NaN }), TypeError);
  assert.throws(() => p.setEffect('bloom', { radius: NaN }), TypeError);
  // 既存項目の検証は従来どおり
  p.setEffect('bloom', { threshold: -1, intensity: 9, iterations: 0 });
  assert.deepEqual([p.effects.get('bloom').threshold, p.effects.get('bloom').intensity, p.effects.get('bloom').iterations], [0, 5, 1]);
});

test('pipeline: enabling any camera-finish effect activates the pipeline', () => {
  for (const n of ['antialias', 'depthOfField', 'motionBlur', 'vignette', 'colorGrade']) {
    const p = new PostProcessPipeline();
    assert.equal(p.active, false, n);
    p.setEffect(n, { enabled: true });
    assert.equal(p.active, true, n);
  }
});

test('camera-finish: status uses the six classifications honestly', () => {
  const allowed = ['IMPLEMENTED', 'PARTIAL', 'NOT IMPLEMENTED', 'NOT VERIFIED', 'EXPERIMENTAL', 'DEPRECATED'];
  for (const [k, v] of Object.entries(CAMERA_FINISH_STATUS)) {
    assert.ok(allowed.some(a => v.startsWith(a)), `${k}: ${v}`);
  }
  assert.ok(CAMERA_FINISH_STATUS.motionBlur.startsWith('PARTIAL'));
  assert.ok(CAMERA_FINISH_STATUS.motionBlur.includes('camera'));
  assert.ok(CAMERA_FINISH_STATUS.objectVelocityBuffer.startsWith('PARTIAL')); // 剛体のみ実装済み
  assert.equal(CAMERA_FINISH_STATUS.realGpuRendering, 'NOT VERIFIED');
});
