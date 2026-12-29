import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_SSR_SETTINGS, SSR_STATUS, normalizeSsrSettings,
  octEncodeNormal, octDecodeNormal, ssrEdgeFade, ssrRoughnessFade,
  ssrFresnelWeight, ssrDistanceFade, ssrRoughnessLod,
} from '../../src/ssr.js';
import { Material } from '../../src/material.js';
import { PostProcessPipeline } from '../../src/postprocessing.js';
import { fragmentSource } from '../../src/shaders.js';

const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;

test('R5 settings: default OFF (compat), clamps, non-finite falls back', () => {
  assert.equal(DEFAULT_SSR_SETTINGS.enabled, false);
  assert.equal(normalizeSsrSettings().enabled, false);
  const s = normalizeSsrSettings({ enabled: true, intensity: 99, maxDistance: 0, thickness: -1, steps: 999, maxRoughness: 2, edgeFade: 9, resolutionScale: 0 });
  assert.equal(s.enabled, true);
  assert.equal(s.intensity, 2);
  assert.equal(s.maxDistance, 1);
  assert.equal(s.thickness, 0.01);
  assert.equal(s.steps, 128);
  assert.equal(s.maxRoughness, 1);
  assert.equal(s.edgeFade, 0.5);
  assert.equal(s.resolutionScale, 0.25);
  assert.equal(normalizeSsrSettings({ steps: NaN }).steps, DEFAULT_SSR_SETTINGS.steps);
  assert.equal(normalizeSsrSettings(null).intensity, DEFAULT_SSR_SETTINGS.intensity);
  assert.equal(SSR_STATUS.implementation, 'PARTIAL');
});

test('R5 oct normal encode/decode round-trips incl. lower hemisphere', () => {
  const dirs = [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
    [0.3, 0.8, -0.52], [-0.6, -0.3, -0.74], [0.01, -0.99, 0.1]];
  for (const d of dirs) {
    const l = Math.hypot(...d); const n = d.map(v => v / l);
    const e = octEncodeNormal(n);
    assert.ok(e[0] >= 0 && e[0] <= 1 && e[1] >= 0 && e[1] <= 1, 'encoded in [0,1]');
    const back = octDecodeNormal(e);
    for (let i = 0; i < 3; i++) assert.ok(near(back[i], n[i], 1e-9), `${d} axis ${i}`);
  }
});

test('R5 fades: edge / roughness / distance / fresnel / lod are monotone', () => {
  assert.equal(ssrEdgeFade([0.5, 0.5], 0.12), 1);
  assert.equal(ssrEdgeFade([0, 0.5], 0.12), 0);
  assert.equal(ssrEdgeFade([0.5, 1], 0.12), 0);
  assert.ok(ssrEdgeFade([0.06, 0.5], 0.12) > 0 && ssrEdgeFade([0.06, 0.5], 0.12) < 1);
  assert.equal(ssrEdgeFade([0.01, 0.5], 0), 1);
  assert.equal(ssrEdgeFade([-0.1, 0.5], 0), 0);

  assert.equal(ssrRoughnessFade(0, 0.65), 1);
  assert.equal(ssrRoughnessFade(0.65, 0.65), 0);
  assert.equal(ssrRoughnessFade(0.9, 0.65), 0);
  assert.ok(ssrRoughnessFade(0.2, 0.65) > ssrRoughnessFade(0.5, 0.65));

  assert.equal(ssrDistanceFade(0, 30), 1);
  assert.equal(ssrDistanceFade(30, 30), 0);
  assert.ok(ssrDistanceFade(5, 30) > ssrDistanceFade(20, 30));

  assert.ok(near(ssrFresnelWeight(1), 0.04));
  assert.ok(near(ssrFresnelWeight(0), 1));
  assert.ok(ssrFresnelWeight(0.2) > ssrFresnelWeight(0.8));

  assert.equal(ssrRoughnessLod(0), 0);
  assert.equal(ssrRoughnessLod(1), 4);
  assert.ok(ssrRoughnessLod(0.5) < 2, 'lod grows quadratically (sharp stays sharp)');
});

test('R5 material: ssr mask defaults 0, wetness raises it and restores', () => {
  const m = new Material({ color: '#808080', roughness: 0.6 });
  assert.equal(m.ssr, 0);
  assert.equal(new Material({ ssr: 2 }).ssr, 1);
  assert.equal(new Material({ ssr: -1 }).ssr, 0);
  m.applyWetness(0.8);
  assert.ok(m.ssr > 0.7, 'wet surface receives SSR');
  assert.ok(m.roughness < 0.6);
  m.applyWetness(0);
  assert.equal(m.ssr, 0, 'dry restores mask');
  assert.equal(m.roughness, 0.6);
  const authored = new Material({ ssr: 0.9 });
  authored.applyWetness(0.2);
  assert.equal(authored.ssr, 0.9, 'authored mask is not lowered by light wetness');
  assert.equal(m.clone().ssr, 0);
});

test('R5 post pipeline: ssr effect registered OFF, validated, activates pipeline', () => {
  const pipe = new PostProcessPipeline();
  assert.equal(pipe.effects.get('ssr').enabled, false);
  assert.equal(pipe.active, false);
  pipe.setEffect('ssr', { enabled: true, steps: 9999, intensity: -3 });
  assert.equal(pipe.effects.get('ssr').steps, 128);
  assert.equal(pipe.effects.get('ssr').intensity, 0);
  assert.equal(pipe.active, true);
  assert.throws(() => pipe.setEffect('ssr', { maxDistance: NaN }), TypeError);
});

test('R5 shader: G-buffer output only with SSR_GBUFFER flag', () => {
  const off = fragmentSource({ PBR: true });
  assert.ok(!off.includes('outGBuffer'), 'default shader unchanged (compat)');
  assert.ok(!off.includes('layout(location=1)'));
  const on = fragmentSource({ PBR: true, SSR_GBUFFER: true });
  assert.ok(on.includes('layout(location=0) out vec4 outColor;'));
  assert.ok(on.includes('layout(location=1) out vec4 outGBuffer;'));
  assert.ok(on.includes('octEncode(gn)'));
  const maps = fragmentSource({ PBR: true, PBRMAPS: true, SSR_GBUFFER: true });
  assert.ok(maps.includes('texture(u_roughnessMap, v_uv).g'), 'roughness map feeds G-buffer');
  // 全フラグ組み合わせで括弧対応（SURFACE重複の再発防止と同種の構造チェック）
  const combos = [{}, { SSR_GBUFFER: true }, { PBR: true, IBL: true, SSR_GBUFFER: true },
    { SURFACE: true, SSR_GBUFFER: true }, { UNLIT: true, SSR_GBUFFER: true },
    { PBR: true, PBRMAPS: true, NORMALMAP: true, FOG: true, SSR_GBUFFER: true, LINEAR: true }];
  for (const f of combos) {
    const src = fragmentSource(f);
    let depth = 0;
    for (const ch of src) { if (ch === '{') depth++; if (ch === '}') depth--; assert.ok(depth >= 0); }
    assert.equal(depth, 0, JSON.stringify(f));
    assert.equal((src.match(/void main\(\)/g) || []).length, 1);
  }
});

test('R5 renderer wiring: MRT, raymarch, composite, stats (source check)', () => {
  const src = readFileSync(new URL('../../src/renderer.js', import.meta.url), 'utf8');
  assert.ok(src.includes('COLOR_ATTACHMENT1'), 'MRT G-buffer attachment');
  assert.ok(src.includes('_renderSSR'), 'SSR pass exists');
  assert.ok(src.includes('textureLod(uSSR'), 'roughness mip blur composite');
  assert.ok(src.includes("stats.ssr"), 'stats published, no faking');
  assert.ok(src.includes('clearBufferfv'), 'G-buffer cleared each frame');
  // WebGL2 には disablei/colorMaski が無い（呼ぶと TypeError で真っ黒になる）。
  // 透明パスでは drawBuffers を色だけに絞って Gバッファを守る。
  assert.ok(!/gl\.(disablei|enablei|colorMaski|blendFunci)\(/.test(src), 'no non-WebGL2 indexed state calls');
  assert.ok(src.includes('gl.drawBuffers([gl.COLOR_ATTACHMENT0])'), 'transparent pass writes color only');
  assert.ok(src.includes('gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1])'), 'MRT restored after transparent pass');
});

test('R5 public API exported from index', async () => {
  const ME = await import('../../src/index.js');
  for (const name of ['DEFAULT_SSR_SETTINGS', 'SSR_STATUS', 'normalizeSsrSettings',
    'octEncodeNormal', 'octDecodeNormal', 'ssrEdgeFade', 'ssrRoughnessFade',
    'ssrFresnelWeight', 'ssrDistanceFade', 'ssrRoughnessLod']) {
    assert.ok(name in ME, name);
    assert.ok(name in ME.default, 'default API ' + name);
  }
});
