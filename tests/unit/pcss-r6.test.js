import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_PCSS_SETTINGS, PCSS_STATUS, normalizePcssSettings, resolvePcssSettings,
  pcssBlockerAverage, pcssPenumbraRadiusTexels, pcssSeparationWorld,
} from '../../src/pcss.js';
import { fragmentSource } from '../../src/shaders.js';
import { Scene, DirectionalLight } from '../../src/node.js';
import { serializeScene, deserializeScene } from '../../src/scene-io.js';

test('R6 settings: default OFF (compat), clamps, true shorthand, non-finite falls back', () => {
  assert.equal(DEFAULT_PCSS_SETTINGS.enabled, false);
  assert.equal(normalizePcssSettings().enabled, false);
  assert.equal(normalizePcssSettings(true).enabled, true);
  const s = normalizePcssSettings({ enabled: true, lightSize: 9, maxRadius: 999, minRadius: -3 });
  assert.deepEqual([s.enabled, s.lightSize, s.maxRadius, s.minRadius], [true, 1, 64, 0]);
  assert.equal(normalizePcssSettings({ lightSize: NaN }).lightSize, DEFAULT_PCSS_SETTINGS.lightSize);
  assert.equal(normalizePcssSettings(null).maxRadius, DEFAULT_PCSS_SETTINGS.maxRadius);
  assert.equal(PCSS_STATUS.implementation, 'PARTIAL');
  assert.equal(PCSS_STATUS.verified, 'NOT VERIFIED');
});

test('R6 resolve: scene settings and light shadow merge, light wins', () => {
  assert.equal(resolvePcssSettings().enabled, false);
  assert.equal(resolvePcssSettings(null, null).enabled, false);
  const sceneOnly = resolvePcssSettings({ softness: 1, pcss: { enabled: true, lightSize: 0.3 } }, { extent: 10 });
  assert.deepEqual([sceneOnly.enabled, sceneOnly.lightSize], [true, 0.3]);
  const lightOnly = resolvePcssSettings({}, { pcss: true });
  assert.equal(lightOnly.enabled, true);
  const merged = resolvePcssSettings(
    { pcss: { enabled: true, lightSize: 0.3, maxRadius: 40 } },
    { pcss: { lightSize: 0.1 } });
  assert.deepEqual([merged.enabled, merged.lightSize, merged.maxRadius], [true, 0.1, 40]);
  const off = resolvePcssSettings({ pcss: { enabled: true } }, { pcss: { enabled: false } });
  assert.equal(off.enabled, false);
});

test('R6 blocker average: only depths in front of receiver count, none -> null', () => {
  assert.equal(pcssBlockerAverage([1, 1, 0.9], 0.8), null);
  assert.equal(pcssBlockerAverage([], 0.8), null);
  const avg = pcssBlockerAverage([0.4, 0.6, 1, 0.85], 0.8);
  assert.ok(Math.abs(avg - 0.5) < 1e-12);
  // bias 分だけ手前でないと遮蔽物に数えない（自己影の防止）
  assert.equal(pcssBlockerAverage([0.799], 0.8, 0.01), null);
  assert.ok(pcssBlockerAverage([0.78], 0.8, 0.01) !== null);
});

test('R6 penumbra radius: grows with separation and light size, capped, contact stays sharp', () => {
  const base = { enabled: true, lightSize: 0.22, maxRadius: 32, minRadius: 1, frustumWidthWorld: 30, mapSize: 2048 };
  const contact = pcssPenumbraRadiusTexels({ ...base, separationWorld: 0 });
  const near = pcssPenumbraRadiusTexels({ ...base, separationWorld: 1.5 });
  const far = pcssPenumbraRadiusTexels({ ...base, separationWorld: 4 });
  assert.equal(contact, 1); // 接している影は最小半径
  assert.ok(near > contact && far > near, `${contact} < ${near} < ${far}`);
  // 既知値: 4m * 0.22 / 2 = 0.44m、0.44/30*2048 = 約30.0テクセル
  assert.ok(Math.abs(far - 0.44 / 30 * 2048) < 1e-9);
  // 上限で頭打ち
  assert.equal(pcssPenumbraRadiusTexels({ ...base, separationWorld: 100 }), 32);
  // 光源が小さいほど鋭い。0 なら最小半径
  assert.equal(pcssPenumbraRadiusTexels({ ...base, lightSize: 0, separationWorld: 4 }), 1);
  assert.ok(pcssPenumbraRadiusTexels({ ...base, lightSize: 0.05, separationWorld: 4 }) < far);
  // softness は全体の倍率
  assert.ok(Math.abs(pcssPenumbraRadiusTexels({ ...base, separationWorld: 1.5, softness: 2 }) - near * 2) < 1e-9);
  // カスケードが広いほどテクセル半径は小さいが、ワールド半径は同じ（境界で跳ばない）
  const wide = pcssPenumbraRadiusTexels({ ...base, separationWorld: 1.5, frustumWidthWorld: 60 });
  assert.ok(Math.abs(wide * 60 - near * 30) < 1e-9);
});

test('R6 separation: depth difference to world distance, never negative', () => {
  assert.ok(Math.abs(pcssSeparationWorld(0.8, 0.6, 67.5) - 13.5) < 1e-9);
  assert.equal(pcssSeparationWorld(0.5, 0.6, 67.5), 0);
  assert.equal(pcssSeparationWorld(NaN, 0.6, 67.5), 0);
});

test('R6 shader: PCSS reads raw depth, legacy keeps hardware compare', () => {
  const legacy = fragmentSource({ SHADOW_RECV: true });
  assert.ok(legacy.includes('uniform sampler2DShadow u_shadowMap'));
  assert.ok(!legacy.includes('pcssFactor'));
  const pcss = fragmentSource({ SHADOW_RECV: true, PCSS: true });
  assert.ok(pcss.includes('uniform sampler2D u_shadowMap'));
  assert.ok(!pcss.includes('sampler2DShadow u_shadowMap'));
  assert.ok(pcss.includes('float pcssFactor(') && pcss.includes('ME_POISSON[16]'));
  assert.ok(pcss.includes('uniform vec4 u_pcss') && pcss.includes('uniform vec2 u_shadowFrustum'));
  const csmLegacy = fragmentSource({ SHADOW_RECV: true, CSM: true });
  assert.ok(csmLegacy.includes('uniform sampler2DArrayShadow u_shadowMap'));
  assert.ok(!csmLegacy.includes('pcssFactor'));
  const csmPcss = fragmentSource({ SHADOW_RECV: true, CSM: true, PCSS: true });
  assert.ok(csmPcss.includes('uniform sampler2DArray u_shadowMap'));
  assert.ok(!csmPcss.includes('sampler2DArrayShadow'));
  assert.ok(csmPcss.includes('u_cascadeFrustum[ci]') && csmPcss.includes('u_cascadeDepthRange[ci]'));
  // shadowFactor はどの組み合わせでも1つだけ
  for (const src of [legacy, pcss, csmLegacy, csmPcss]) {
    assert.equal((src.match(/float shadowFactor/g) || []).length, 1);
    assert.equal((src.match(/float cascadeShadow/g) || []).length, src === legacy || src === pcss ? 0 : 1);
  }
});

test('R6 renderer wiring: settings resolve, compare-mode switch, no non-WebGL2 calls', () => {
  const src = readFileSync(new URL('../../src/renderer.js', import.meta.url), 'utf8');
  assert.ok(src.includes('resolvePcssSettings(ss, caster'));
  assert.ok(src.includes('_bindShadowTex'));
  assert.ok(src.includes('gl.TEXTURE_COMPARE_MODE, pcss ? gl.NONE : gl.COMPARE_REF_TO_TEXTURE'));
  assert.ok(src.includes("this.stats.pcss"));
  assert.ok(!/gl\.(disablei|enablei|colorMaski|blendFunci)\(/.test(src), 'no non-WebGL2 calls');
});

test('R6 light API: shadow.pcss defaults null, round-trips through scene io', () => {
  const plain = new DirectionalLight(0xffffff, 1, { castShadow: true });
  assert.equal(plain.shadow.pcss, null);
  const scene = new Scene();
  scene.add(new DirectionalLight(0xffffff, 1, {
    castShadow: true,
    shadow: { extent: 15, pcss: { enabled: true, lightSize: 0.3, maxRadius: 40 } },
  }));
  const back = deserializeScene(serializeScene(scene).json).root;
  const light = back.children.find(n => n.type === 'DirectionalLight');
  assert.deepEqual(light.shadow.pcss, { enabled: true, lightSize: 0.3, maxRadius: 40 });
});

test('R6 public API exports', async () => {
  const ME = await import('../../src/index.js');
  for (const k of ['DEFAULT_PCSS_SETTINGS', 'PCSS_STATUS', 'normalizePcssSettings',
    'resolvePcssSettings', 'pcssBlockerAverage', 'pcssPenumbraRadiusTexels', 'pcssSeparationWorld']) {
    assert.ok(ME[k] !== undefined, k);
    assert.ok(ME.default[k] !== undefined, 'default.' + k);
  }
});
