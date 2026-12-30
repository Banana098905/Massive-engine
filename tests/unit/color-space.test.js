/* R3 リニア色空間（2026-12-29） */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  COLOR_SPACE_MODES, DEFAULT_COLOR_SPACE, normalizeColorSpace,
  srgbToLinearValue, linearToSrgbValue, srgbToLinearRGB, linearToSrgbRGB,
} from '../../src/color-space.js';
import { Material, METAL_PRESETS } from '../../src/material.js';
import { Texture } from '../../src/texture.js';
import { fragmentSource } from '../../src/shaders.js';
import * as ME from '../../src/index.js';

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

test('変換の数値: 既知値・境界・往復', () => {
  assert.equal(srgbToLinearValue(0), 0);
  assert.equal(srgbToLinearValue(1), 1);
  // sRGB 0.5 → リニア約0.2140（中間調が大きく暗くなるのが要点）
  assert.ok(near(srgbToLinearValue(0.5), 0.21404114048223255, 1e-12));
  // 区分境界 0.04045 / 0.0031308 で連続
  assert.ok(near(srgbToLinearValue(0.04045), 0.04045 / 12.92, 1e-9));
  assert.ok(near(linearToSrgbValue(0.0031308), 0.0031308 * 12.92, 1e-9));
  for (const v of [0.001, 0.01, 0.1, 0.25, 0.5, 0.75, 0.9, 1, 2, 8]) {
    assert.ok(near(linearToSrgbValue(srgbToLinearValue(v)), v, 1e-9), `往復 ${v}`);
    assert.ok(near(srgbToLinearValue(linearToSrgbValue(v)), v, 1e-9), `逆往復 ${v}`);
  }
  // 単調増加
  let prev = -1;
  for (let i = 0; i <= 20; i++) { const v = srgbToLinearValue(i / 20); assert.ok(v > prev); prev = v; }
  // RGB版と out 再利用
  const out = [0, 0, 0];
  assert.equal(srgbToLinearRGB([1, 0.5, 0], out), out);
  assert.ok(near(out[1], 0.21404114048223255, 1e-12));
  assert.ok(near(linearToSrgbRGB(out)[1], 0.5, 1e-9));
});

test('正規化: 既定legacy、true=linear、不明値はRangeError', () => {
  assert.deepEqual([...COLOR_SPACE_MODES], ['legacy', 'linear']);
  assert.equal(normalizeColorSpace(undefined), 'legacy');
  assert.equal(normalizeColorSpace(null), 'legacy');
  assert.equal(normalizeColorSpace(false), 'legacy');
  assert.equal(normalizeColorSpace('legacy'), 'legacy');
  assert.equal(normalizeColorSpace(true), 'linear');
  assert.equal(normalizeColorSpace('linear'), 'linear');
  assert.throws(() => normalizeColorSpace('srgb'), RangeError);
  assert.throws(() => normalizeColorSpace(1), RangeError);
});

test('Material/Texture の色空間: 既定srgb、金属プリセットは測定F0なのでlinear', () => {
  assert.equal(new Material({}).colorSpace, 'srgb');
  assert.equal(new Material({ colorSpace: 'linear' }).colorSpace, 'linear');
  assert.throws(() => new Material({ colorSpace: 'gamma' }), RangeError);
  for (const name of Object.keys(METAL_PRESETS)) {
    assert.equal(Material.metal(name).colorSpace, 'linear', name);
  }
  // color を上書きしたら作者指定の表示色として srgb 扱い
  assert.equal(Material.metal('gold', { color: '#ffd27a' }).colorSpace, 'srgb');
  assert.equal(Material.metal('gold', { color: [1, 0.71, 0.29], colorSpace: 'linear' }).colorSpace, 'linear');
  assert.equal(Material.metal('iron').clone().colorSpace, 'linear');
  assert.equal(new Texture(null).colorSpace, 'srgb');
  assert.equal(new Texture(null, { colorSpace: 'linear' }).colorSpace, 'linear');
  assert.throws(() => new Texture(null, { colorSpace: 'aces' }), RangeError);
});

test('シェーダ構造: LINEAR のときだけデコードが入り、legacy は従来と同一', () => {
  const legacy = fragmentSource({ PBR: true, MAP: true, PBRMAPS: true });
  assert.ok(!legacy.includes('meSrgbToLinear'));
  assert.ok(legacy.includes('base *= texture(u_map, v_uv);'));
  const linear = fragmentSource({ PBR: true, MAP: true, PBRMAPS: true, LINEAR: true, MAP_SRGB: true, EMISSIVE_SRGB: true });
  assert.ok(linear.includes('vec3 meSrgbToLinear(vec3 c)'));
  assert.ok(linear.includes('meSrgbToLinear(v_color)'));
  assert.ok(linear.includes('meSrgbToLinear(mt.rgb)'));
  assert.ok(linear.includes('meSrgbToLinear(texture(u_emissiveMap, v_uv).rgb)'));
  // データテクスチャ（roughness等）は変換しない
  assert.ok(linear.includes('texture(u_roughnessMap, v_uv).g'));
  assert.ok(!linear.includes('meSrgbToLinear(texture(u_roughnessMap'));
  // LINEAR でも map が linear 指定ならデコードしない
  const linearMap = fragmentSource({ MAP: true, LINEAR: true });
  assert.ok(linearMap.includes('base *= texture(u_map, v_uv);'));
  // 全組み合わせで括弧対応・main 1つ（構造チェック。GLSL実コンパイルではない）
  for (const f of [{ LINEAR: true }, { LINEAR: true, SURFACE: true, FOG: true },
    { LINEAR: true, PBR: true, IBL: true, PROBE: true, BRDFLUT: true, MAP: true, MAP_SRGB: true },
    { LINEAR: true, UNLIT: true, MAP: true, MAP_SRGB: true }]) {
    const src = fragmentSource(f);
    assert.equal((src.match(/void main\(\)/g) || []).length, 1);
    let depth = 0;
    for (const ch of src) { if (ch === '{') depth++; if (ch === '}') depth--; assert.ok(depth >= 0); }
    assert.equal(depth, 0);
  }
});

test('公開API: index から色空間まわりが取れる', () => {
  for (const name of ['COLOR_SPACE_MODES', 'COLOR_SPACE_STATUS', 'normalizeColorSpace',
    'srgbToLinearValue', 'linearToSrgbValue', 'srgbToLinearRGB', 'linearToSrgbRGB']) {
    assert.ok(ME[name] !== undefined, name);
    assert.ok(ME.default[name] !== undefined, 'default.' + name);
  }
  assert.ok(ME.COLOR_SPACE_STATUS.webgpu.includes('NOT IMPLEMENTED'));
});

test('14番準備: 既定は legacy のまま固定（本人の実画面評価前に勝手に変えない）', () => {
  assert.equal(DEFAULT_COLOR_SPACE, 'legacy');
  assert.equal(normalizeColorSpace(undefined), DEFAULT_COLOR_SPACE);
  assert.equal(normalizeColorSpace(null), DEFAULT_COLOR_SPACE);
  // 明示指定は既定と無関係に効く（切替・戻し方の土台）
  assert.equal(normalizeColorSpace('linear'), 'linear');
  assert.equal(normalizeColorSpace('legacy'), 'legacy');
  assert.equal(normalizeColorSpace(false), 'legacy');
  assert.equal(ME.DEFAULT_COLOR_SPACE, 'legacy');
  assert.equal(ME.default.DEFAULT_COLOR_SPACE, 'legacy');
});

test('14番準備: 変換の往復を密に走査（表示範囲+HDR域）', () => {
  for (let i = 0; i <= 255; i++) {
    const v = i / 255;
    assert.ok(Math.abs(linearToSrgbValue(srgbToLinearValue(v)) - v) < 1e-9, `sRGB ${v}`);
  }
  for (const v of [0, 0.0001, 0.001, 0.0031308, 0.01, 0.1, 0.5, 1, 2, 4, 16, 100]) {
    assert.ok(Math.abs(srgbToLinearValue(linearToSrgbValue(v)) - v) < 1e-9 * Math.max(1, v), `linear ${v}`);
  }
  // 負値は符号を保つ（HDR色の安全側）
  assert.ok(srgbToLinearValue(-0.5) < 0);
  assert.ok(Math.abs(linearToSrgbValue(srgbToLinearValue(-0.5)) + 0.5) < 1e-9);
});

test('14番準備: レンダラ配線（linear時のプローブHDR捕捉・切替時の履歴/捕捉破棄）', () => {
  const src = readFileSync(new URL('../../src/renderer.js', import.meta.url), 'utf8');
  assert.ok(src.includes('let wantHdr = !!probe.captureHdr || this._linear;'));
  assert.ok(src.includes('if (colorSpaceChanged) this._taaHistoryValid = false;'));
  assert.ok(src.includes('if (colorSpaceChanged) for (const pr of this._probes) pr.invalidate();'));
  // 本パスは linear で HDR を要求し、出力エンコードのためポスト必須
  assert.ok(src.includes('const wantHdr = !!ctx.hdr || this._linear'));
  assert.ok(src.includes('const needPost = !!(post || hdr || this._linear)'));
});

test('14番準備: lab/color.html は既定legacyから始まり同じシーンで見比べられる', () => {
  const html = readFileSync(new URL('../../lab/color.html', import.meta.url), 'utf8');
  assert.ok(html.includes("colorSpace: 'legacy'"));
  assert.ok(html.includes('data-mode="legacy" class="on"'));
  assert.ok(html.includes('data-mode="linear"'));
  assert.ok(html.includes('engine.setColorSpace(mode)'));
  assert.ok(html.includes('id="expo"')); // 露出
  assert.ok(html.includes('既定はまだ legacy'));
});
