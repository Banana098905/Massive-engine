import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  VELOCITY_STATUS, VELOCITY_ENCODE_MAX, encodeVelocity, decodeVelocity,
  velocityFromClip, reprojectUv, velocityPx, clipPosition,
} from '../../src/velocity.js';
import { DEFAULT_TAA_SETTINGS, normalizeTaaSettings } from '../../src/taa.js';
import { DEFAULT_MOTION_BLUR_SETTINGS, normalizeMotionBlurSettings } from '../../src/camera-finish.js';
import {
  DEFAULT_VOLUMETRIC_SETTINGS, normalizeVolumetricSettings, localLightAttenuation,
  spotConeFactor, localLightScatter, integrateVolumetricRay,
} from '../../src/volumetric.js';
import {
  pcssPerspectiveDepthToDistance, localShadowFrustumWidth, pcssLocalPenumbraRadiusTexels,
} from '../../src/pcss.js';
import { QUALITY_PRESETS, normalizeQualitySettings, capPostEffectSettings } from '../../src/quality.js';
import { fragmentSource } from '../../src/shaders.js';
import { PostProcessPipeline } from '../../src/postprocessing.js';
import { Scene, PointLight, SpotLight } from '../../src/node.js';
import { serializeScene, deserializeScene } from '../../src/scene-io.js';

test('velocity settings: default OFF in TAA and motion blur (compat)', () => {
  assert.equal(DEFAULT_TAA_SETTINGS.velocityBuffer, false);
  assert.equal(DEFAULT_MOTION_BLUR_SETTINGS.velocityBuffer, false);
  assert.equal(normalizeTaaSettings().velocityBuffer, false);
  assert.equal(normalizeTaaSettings({ velocityBuffer: true }).velocityBuffer, true);
  assert.equal(normalizeMotionBlurSettings({ velocityBuffer: 1 }).velocityBuffer, true);
  assert.equal(VELOCITY_STATUS.implementation, 'PARTIAL');
  assert.equal(VELOCITY_STATUS.verified, 'NOT VERIFIED');
});

test('velocity encode/decode: float round-trip, RGBA8 saturation, invalid flag', () => {
  const f = encodeVelocity([0.03, -0.02], true, true);
  assert.deepEqual(f, [0.03, -0.02, 1, 1]);
  assert.deepEqual(decodeVelocity(f, true), { velocity: [0.03, -0.02], valid: true });
  const e = encodeVelocity([0.25, -0.5], true, false);
  assert.deepEqual(e, [0.75, 0, 1, 1]);
  const back = decodeVelocity(e, false);
  assert.ok(Math.abs(back.velocity[0] - 0.25) < 1e-12);
  assert.ok(Math.abs(back.velocity[1] + VELOCITY_ENCODE_MAX) < 1e-12);
  // 符号化範囲を超えると飽和する（RGBA8 フォールバックの制限）
  assert.deepEqual(encodeVelocity([2, -2], true, false), [1, 0, 1, 1]);
  assert.deepEqual(decodeVelocity([0.9, 0.9, 0, 1], true), { velocity: [0, 0], valid: false });
  assert.deepEqual(encodeVelocity([NaN, Infinity], false, true), [0, 0, 0, 1]);
});

test('velocity from clip: known translation, behind camera is invalid', () => {
  // 現在 clip (0.2,0,0,1) → uv 0.6、前 clip (0,0,0,1) → uv 0.5。速度 +0.1
  assert.ok(Math.abs(velocityFromClip([0.2, 0, 0, 1], [0, 0, 0, 1])[0] - 0.1) < 1e-12);
  assert.equal(velocityFromClip([0, 0, 0, -1], [0, 0, 0, 1]), null);
  assert.equal(velocityFromClip([0, 0, 0, 1], [0, 0, 0, 0]), null);
  assert.ok(Math.abs(reprojectUv([0.6, 0.5], [0.1, -0.05])[1] - 0.55) < 1e-12);
  assert.ok(Math.abs(velocityPx([0.1, 0], 1000, 500) - 100) < 1e-9);
  // モデル行列の平行移動がクリップへ出る（単位VP、x+2 移動）
  const identity = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
  const moved = [1,0,0,0, 0,1,0,0, 0,0,1,0, 2,0,0,1];
  assert.deepEqual(clipPosition(identity, moved, [0, 0, 0]), [2, 0, 0, 1]);
  const vel = velocityFromClip(
    clipPosition(identity, moved, [0, 0, 0]),
    clipPosition(identity, identity, [0, 0, 0]));
  assert.deepEqual(vel, [1, 0]); // NDC +2 = UV +1
});

test('volumetric local settings: intensity 0 is legacy, clamps', () => {
  assert.ok(DEFAULT_VOLUMETRIC_SETTINGS.localLightIntensity > 0);
  const s = normalizeVolumetricSettings({ localLightIntensity: 99, localLightRadiusScale: -1, maxLocalLights: 99 });
  assert.deepEqual([s.localLightIntensity, s.localLightRadiusScale, s.maxLocalLights], [8, 0, 12]);
  assert.equal(normalizeVolumetricSettings({ localLightIntensity: NaN }).localLightIntensity,
    DEFAULT_VOLUMETRIC_SETTINGS.localLightIntensity);
  const pipe = new PostProcessPipeline();
  pipe.setEffect('volumetric', { enabled: true, localLightIntensity: 0.5, maxLocalLights: 3 });
  assert.equal(pipe.effects.get('volumetric').localLightIntensity, 0.5);
  assert.throws(() => pipe.setEffect('volumetric', { localLightIntensity: NaN }), TypeError);
});

test('local light attenuation and spot cone match surface shader formulas', () => {
  assert.equal(localLightAttenuation(0, 10), 1);
  assert.equal(localLightAttenuation(10, 10), 0);
  assert.equal(localLightAttenuation(20, 10), 0);
  assert.ok(Math.abs(localLightAttenuation(5, 10) - 0.5625) < 1e-12); // (1-0.25)^2
  const cosOuter = Math.cos(30 * Math.PI / 180), cosInner = Math.cos(15 * Math.PI / 180);
  assert.equal(spotConeFactor(1, cosOuter, cosInner), 1);
  assert.equal(spotConeFactor(cosOuter, cosOuter, cosInner), 0);
  assert.equal(spotConeFactor(0, cosOuter, cosInner), 0);
  const mid = spotConeFactor((cosOuter + cosInner) / 2, cosOuter, cosInner);
  assert.ok(mid > 0.4 && mid < 0.6, String(mid));
});

test('local light scatter: point glows, spot outside cone is dark, 0 intensity is legacy', () => {
  const point = { position: [0, 2, -5], color: [1, 0.5, 0.25], range: 20 };
  const scat = localLightScatter([0, 2, 0], [0, 0, -1], point, { localLightIntensity: 1 });
  assert.ok(scat[0] > 0 && scat[1] > 0 && scat[0] > scat[1], JSON.stringify(scat));
  assert.deepEqual(localLightScatter([0, 2, 0], [0, 0, -1], point, { localLightIntensity: 0 }), [0, 0, 0]);
  assert.deepEqual(localLightScatter([0, 2, 0], [0, 0, -1], point, { localLightRadiusScale: 0.1 }), [0, 0, 0]); // 半径外
  const spot = { position: [0, 5, 0], color: [1, 1, 1], range: 30,
    direction: [0, -1, 0], cosOuter: Math.cos(0.5), cosInner: Math.cos(0.25) };
  const inCone = localLightScatter([0, 0, 0], [0, 0, -1], spot, { localLightIntensity: 1 });
  assert.ok(inCone[0] > 0);
  const outCone = localLightScatter([10, 0, 0], [0, 0, -1], spot, { localLightIntensity: 1 });
  assert.deepEqual(outCone, [0, 0, 0]);
  // 光源へ近づくほど強い（距離減衰）
  const near = localLightScatter([0, 2, -4], [0, 0, -1], point, { localLightIntensity: 1 });
  assert.ok(near[0] > scat[0]);
});

test('volumetric integration: local light adds inscatter, occlusion removes it', () => {
  const settings = { enabled: true, fogDensity: 0.05, fogHeight: 100, sunIntensity: 0,
    ambientIntensity: 0, localLightIntensity: 1, quality: 'high' };
  const base = integrateVolumetricRay([0, 1, 0], [0, 0, -1], 30, settings, { direction: [0, 1, 0], color: [0, 0, 0] });
  const lit = integrateVolumetricRay([0, 1, 0], [0, 0, -1], 30, settings,
    { direction: [0, 1, 0], color: [0, 0, 0],
      localLights: [{ position: [0, 3, -10], color: [2, 1, 0.5], range: 30 }] });
  assert.ok(lit.inscatter[0] > base.inscatter[0] + 0.01, JSON.stringify([base, lit]));
  const occluded = integrateVolumetricRay([0, 1, 0], [0, 0, -1], 30, settings,
    { direction: [0, 1, 0], color: [0, 0, 0],
      localLights: [{ position: [0, 3, -10], color: [2, 1, 0.5], range: 30 }] },
    null, null, () => 0);
  assert.ok(Math.abs(occluded.inscatter[0] - base.inscatter[0]) < 1e-12);
  // maxLocalLights で灯数が切れる
  const capped = integrateVolumetricRay([0, 1, 0], [0, 0, -1], 30,
    { ...settings, maxLocalLights: 1 },
    { direction: [0, 1, 0], color: [0, 0, 0], localLights: [
      { position: [0, 3, -10], color: [2, 1, 0.5], range: 30 },
      { position: [0, 3, -12], color: [2, 1, 0.5], range: 30 }] });
  assert.ok(capped.inscatter[0] < lit.inscatter[0] * 1.9 && capped.inscatter[0] > base.inscatter[0]);
});

test('quality cap: volumetric local light count follows quality tier', () => {
  assert.deepEqual(['low', 'medium', 'high', 'ultra'].map(q => QUALITY_PRESETS[q].volumetricLocalLights),
    [2, 4, 8, 12]);
  assert.equal(normalizeQualitySettings('low').volumetricLocalLights, 2);
  const capped = capPostEffectSettings('volumetric', { quality: 'low', maxLocalLights: 12 }, 'low');
  assert.equal(capped.maxLocalLights, 2);
  const auto = capPostEffectSettings('volumetric', { quality: 'low', maxLocalLights: 0 }, 'medium');
  assert.equal(auto.maxLocalLights, 4); // 0 は品質段の上限へ解決
});

test('local PCSS: perspective depth to distance and penumbra radius', () => {
  const near = 0.05, far = 30;
  // 距離10の深度（透視投影の式）を戻すと10になる
  const dist = 10;
  const depth = 0.5 * ((far + near) / (far - near) - 2 * far * near / ((far - near) * dist) + 1);
  assert.ok(Math.abs(pcssPerspectiveDepthToDistance(depth, near, far) - dist) < 1e-9);
  assert.ok(Math.abs(pcssPerspectiveDepthToDistance(0, near, far) - near) < 1e-9);
  assert.ok(Math.abs(pcssPerspectiveDepthToDistance(1, near, far) - far) < 1e-6);
  assert.ok(Math.abs(localShadowFrustumWidth(10, 90) - 20) < 1e-9);
  const base = { lightSize: 0.3, maxRadius: 32, minRadius: 1, receiverDistance: 10, fovDeg: 93, tileSize: 512 };
  const contact = pcssLocalPenumbraRadiusTexels({ ...base, separationWorld: 0 });
  const lifted = pcssLocalPenumbraRadiusTexels({ ...base, separationWorld: 3 });
  assert.equal(contact, 1); // 接触は最小半径
  assert.ok(lifted > contact * 2, `${contact} ${lifted}`);
  // 受け面が遠いほど同じ分離でもテクセル半径は小さい（ワールド半径は一定）
  const farRecv = pcssLocalPenumbraRadiusTexels({ ...base, receiverDistance: 20, separationWorld: 3 });
  assert.ok(farRecv < lifted);
  assert.ok(Math.abs(farRecv * 2 - lifted) < 0.6, `${farRecv} ${lifted}`);
  // 上限で頭打ち
  assert.equal(pcssLocalPenumbraRadiusTexels({ ...base, separationWorld: 100 }), 32);
});

test('local PCSS shader: raw depth only when LOCAL_PCSS, poisson defined once', () => {
  const legacy = fragmentSource({ LSHADOW: true, SPOT: true });
  assert.ok(legacy.includes('uniform sampler2DShadow u_localMap'));
  assert.ok(!legacy.includes('u_pointPcss'));
  const pcss = fragmentSource({ LSHADOW: true, SPOT: true, LOCAL_PCSS: true });
  assert.ok(pcss.includes('uniform sampler2D u_localMap'));
  assert.ok(!pcss.includes('sampler2DShadow u_localMap'));
  assert.ok(pcss.includes('u_pointPcss[i]') && pcss.includes('u_spotPcss[i]'));
  const both = fragmentSource({ LSHADOW: true, SPOT: true, LOCAL_PCSS: true, SHADOW_RECV: true, PCSS: true });
  assert.equal((both.match(/ME_POISSON\[16\]/g) || []).length, 1);
  assert.equal((both.match(/float pcssFactor/g) || []).length, 1);
  // LOCAL_PCSS 単体（LSHADOWなし）では何も出ない
  assert.ok(!fragmentSource({ LOCAL_PCSS: true }).includes('u_localMap'));
});

test('renderer wiring: velocity pass, local volumetric, local PCSS', () => {
  const src = readFileSync(new URL('../../src/renderer.js', import.meta.url), 'utf8');
  assert.ok(src.includes('_renderVelocity(opaque, camera, base.vpF, postW, postH, base.lodBias)'));
  assert.ok(src.includes('_storePrevModels(lists)'));
  assert.ok(src.includes("taaSettings.velocityBuffer ? this._velocityTex : null"));
  assert.ok(src.includes('uLocalShadowMap') && src.includes('localShadowAt(li, p)'));
  assert.ok(src.includes('this._localPcssOn'));
  assert.ok(src.includes("gl.uniform4fv(L('u_pointPcss[0]'), this._pointPcss)"));
  assert.ok(!/gl\.(disablei|enablei|colorMaski|blendFunci)\(/.test(src), 'no non-WebGL2 calls');
});

test('point/spot light shadow.pcss options and scene io round-trip', () => {
  const p = new PointLight(0xffffff, 1, 20, { castShadow: true, shadow: { pcss: { enabled: true, lightSize: 0.4 } } });
  assert.equal(p.castShadow, true);
  assert.deepEqual(p.shadow.pcss, { enabled: true, lightSize: 0.4 });
  assert.equal(new PointLight().shadow.pcss, null);
  assert.equal(new SpotLight(0xffffff, 1, 20, {}).shadow.pcss, null);
  const scene = new Scene();
  scene.add(p);
  const back = deserializeScene(serializeScene(scene).json).root;
  const light = back.children.find(n => n.type === 'PointLight');
  assert.equal(light.castShadow, true);
  assert.deepEqual(light.shadow.pcss, { enabled: true, lightSize: 0.4 });
});

test('public API exports', async () => {
  const ME = await import('../../src/index.js');
  for (const k of ['VELOCITY_STATUS', 'VELOCITY_ENCODE_MAX', 'encodeVelocity', 'decodeVelocity',
    'velocityFromClip', 'reprojectUv', 'velocityPx', 'clipPosition',
    'MAX_VOLUMETRIC_LOCAL_LIGHTS', 'localLightAttenuation', 'spotConeFactor', 'localLightScatter',
    'pcssPerspectiveDepthToDistance', 'localShadowFrustumWidth', 'pcssLocalPenumbraRadiusTexels']) {
    assert.ok(ME[k] !== undefined, k);
    assert.ok(ME.default[k] !== undefined, 'default.' + k);
  }
});
