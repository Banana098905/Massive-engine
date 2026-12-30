import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  EnvironmentMap, directionToCubeFaceUV, cubeFaceUVToDirection, cubeLodForRoughness,
  halfToFloat, floatToHalf, cameraFacesToCubeFaces, equirectToCubeFaces,
  sampleCubeFaces, prefilterCubeEnvironmentGGX, blendEnvironmentData, decodeRGBE,
} from '../../src/ibl.js';
import { ReflectionProbe, normalizeReflectionProbeOptions, cubeFacesToEquirect } from '../../src/reflection-probe.js';
import {
  DEFAULT_DYNAMIC_GI_SETTINGS, normalizeDynamicGiSettings, dynamicGiChangeMagnitude,
  dynamicGiScoreForChange, selectDynamicGiRecaptures, createProbeGrid, GI_STATUS,
} from '../../src/gi.js';
import { Texture } from '../../src/texture.js';
import { fragmentSource } from '../../src/shaders.js';
import { WebGL2Renderer } from '../../src/renderer.js';
import * as ME from '../../src/index.js';

const floatFace = (res, rgb) => {
  const a = new Float32Array(res * res * 4);
  for (let i = 0; i < res * res; i++) { a[i * 4] = rgb[0]; a[i * 4 + 1] = rgb[1]; a[i * 4 + 2] = rgb[2]; a[i * 4 + 3] = 1; }
  return a;
};

test('キューブ変換: 方向→面/UV→方向が往復する（6面・格子点）', () => {
  for (let face = 0; face < 6; face++) {
    for (const u of [0.05, 0.3, 0.5, 0.75, 0.95]) for (const v of [0.05, 0.5, 0.95]) {
      const d = cubeFaceUVToDirection(face, u, v);
      const back = directionToCubeFaceUV(d);
      assert.equal(back.face, face, `face ${face} u${u} v${v}`);
      assert.ok(Math.abs(back.u - u) < 1e-9 && Math.abs(back.v - v) < 1e-9);
    }
  }
  // 軸方向は各面の中心
  assert.deepEqual(directionToCubeFaceUV([1, 0, 0]), { face: 0, u: 0.5, v: 0.5 });
  assert.deepEqual(directionToCubeFaceUV([0, 1, 0]), { face: 2, u: 0.5, v: 0.5 });
  assert.deepEqual(directionToCubeFaceUV([0, 0, -1]), { face: 5, u: 0.5, v: 0.5 });
  // 粗さ→mip はシェーダ式 roughness*(mipCount-1)
  assert.equal(cubeLodForRoughness(0, 7), 0);
  assert.equal(cubeLodForRoughness(1, 7), 6);
  assert.equal(cubeLodForRoughness(0.5, 7), 3);
  assert.equal(cubeLodForRoughness(2, 7), 6);
});

test('半精度 float: 1.0超え・小さい値・Inf/NaN の往復', () => {
  for (const v of [0, 0.5, 1, 1.5, 12.5, 100, 0.001, 65504]) {
    const back = halfToFloat(floatToHalf(v));
    assert.ok(Math.abs(back - v) <= Math.max(1e-4, v * 0.001), `${v} -> ${back}`);
  }
  assert.equal(halfToFloat(floatToHalf(Infinity)), Infinity);
  assert.ok(Number.isNaN(halfToFloat(floatToHalf(NaN))));
  assert.equal(floatToHalf(1), 0x3c00);
});

test('HDR面: Float32 捕捉面は equirect でもキューブでも明点が潰れない', () => {
  const res = 16;
  const faces = Array.from({ length: 6 }, () => floatFace(res, [0.2, 0.2, 0.2]));
  // +X 面の中心に明点（12,9,5）
  for (const [bx, by] of [[7, 7], [8, 7], [7, 8], [8, 8]]) {
    const c = (by * res + bx) * 4;
    faces[0][c] = 12; faces[0][c + 1] = 9; faces[0][c + 2] = 5;
  }
  const eq = cubeFacesToEquirect(faces, res);
  let maxEq = 0;
  for (let i = 0; i < eq.data.length; i++) maxEq = Math.max(maxEq, eq.data[i]);
  assert.ok(maxEq > 4, `equirect max ${maxEq}（LDRなら1以下に潰れる）`);
  const cube = cameraFacesToCubeFaces(faces, res);
  const toward = sampleCubeFaces(cube, res, [1, 0, 0]);
  assert.ok(toward[0] > 4, `cube +X ${toward}`);
  const away = sampleCubeFaces(cube, res, [-1, 0, 0]);
  assert.ok(Math.abs(away[0] - 0.2) < 0.05, `cube -X ${away}`);
  // 従来の Uint8 面は従来どおり 0..1
  const ldr = Array.from({ length: 6 }, () => new Uint8Array(res * res * 4).fill(255));
  const eqLdr = cubeFacesToEquirect(ldr, res);
  assert.ok(Math.max(...eqLdr.data) <= 1.0001);
});

test('キューブGGX事前フィルタ: 一様環境は全レベル一様、明点は粗いほど広がって薄まる', () => {
  const res = 32;
  const uniform = Array.from({ length: 6 }, () => floatFace(res, [0.4, 0.6, 0.8]));
  const baked = prefilterCubeEnvironmentGGX(uniform, res, { samples: 32, format: 'rgba16f' });
  assert.equal(baked.mipCount, 6);
  for (const lv of baked.levels) {
    assert.equal(lv.faces.length, 6);
    const d = lv.faces[0].data;
    assert.ok(d instanceof Uint16Array);
    assert.ok(Math.abs(halfToFloat(d[0]) - 0.4) < 0.01, `level roughness ${lv.roughness}`);
    assert.ok(Math.abs(halfToFloat(d[2]) - 0.8) < 0.01);
  }
  assert.equal(baked.levels[0].roughness, 0);
  assert.equal(baked.levels.at(-1).roughness, 1);
  // 明点1つ: 最粗レベルでは最大値が下がり、反対側にも光が回る
  const spot = Array.from({ length: 6 }, () => floatFace(res, [0.05, 0.05, 0.05]));
  const c = (16 * res + 16) * 4;
  spot[0][c] = 20; spot[0][c + 1] = 20; spot[0][c + 2] = 20;
  const bakedSpot = prefilterCubeEnvironmentGGX(spot, res, { samples: 64, format: 'rgbe8' });
  const maxOf = lv => Math.max(...lv.faces.flatMap(f => {
    const out = [];
    for (let i = 0; i < f.data.length; i += 4) out.push(decodeRGBE(f.data[i], f.data[i + 1], f.data[i + 2], f.data[i + 3])[0]);
    return out;
  }));
  assert.ok(maxOf(bakedSpot.levels[0]) > 10);
  assert.ok(maxOf(bakedSpot.levels.at(-1)) < maxOf(bakedSpot.levels[0]) * 0.5,
    `rough max ${maxOf(bakedSpot.levels.at(-1))}`);
  assert.ok(maxOf(bakedSpot.levels.at(-1)) > 0.05, '粗いレベルでは全体に光が広がる');
});

test('EnvironmentMap: cubeMap は既定OFF、ONでキューブミップ+BRDF LUT接続', () => {
  const data = new Float32Array(64 * 32 * 3).fill(0.5);
  const plain = new EnvironmentMap({ width: 64, height: 32, data });
  assert.equal(plain.cubeMap, false);
  assert.equal(plain.texture.cubeMipLevels, null);
  const cube = new EnvironmentMap({ width: 64, height: 32, data },
    { cubeMap: true, cubeResolution: 32, cubeFormat: 'rgba16f', prefilterSamples: 16 });
  assert.equal(cube.cubeMap, true);
  assert.equal(cube.cubeFormat, 'rgba16f');
  assert.ok(cube.cubeMipCount >= 5);
  assert.equal(cube.texture.cubeMipLevels.length, cube.cubeMipCount);
  assert.ok(cube.brdfLut, '既存 BRDF LUT と接続');
  assert.equal(cube.cubeLodForRoughness(1), cube.cubeMipCount - 1);
  cube.dispose(); plain.dispose();
  // analytic も既定は従来どおり、明示したときだけキューブ
  const auto = EnvironmentMap.analytic({});
  assert.equal(auto.cubeMap, false);
  const autoCube = EnvironmentMap.analytic({ cubeMap: true, cubeResolution: 32 });
  assert.equal(autoCube.cubeMap, true);
  auto.dispose(); autoCube.dispose();
  // Texture のキューブ検証
  assert.throws(() => new Texture({ data: new Uint8Array(4), width: 1, height: 1 },
    { cubeMipLevels: [{ faces: [], width: 8, height: 8 }] }), RangeError);
});

test('ReflectionProbe: HDR/キューブは既定OFF、捕捉受け取りと時間ブレンド', () => {
  const o = normalizeReflectionProbeOptions({});
  assert.equal(o.captureHdr, false);
  assert.equal(o.cubeMap, false);
  assert.equal(o.cubeFormat, 'auto');
  assert.equal(normalizeReflectionProbeOptions({ cubeFormat: 'bogus' }).cubeFormat, 'auto');
  const probe = new ReflectionProbe({ resolution: 32, captureHdr: true, cubeMap: true, prefilterSamples: 16 });
  const faces1 = Array.from({ length: 6 }, () => floatFace(32, [1, 1, 1]));
  probe._acceptCapture(faces1, 0, 1, { hdr: true, cubeMap: true, cubeFormat: 'rgba16f', resolution: 32, reason: 'initial' });
  assert.equal(probe.captureHdrActual, true);
  assert.equal(probe.environment.cubeMap, true);
  const sh1 = probe.environment.sh[0];
  // 次の捕捉（真っ暗）を blend 0.35 で混ぜると、前回と今回の間になる
  const faces2 = Array.from({ length: 6 }, () => floatFace(32, [0, 0, 0]));
  probe._acceptCapture(faces2, 1, 1, { hdr: true, cubeMap: true, cubeFormat: 'rgba16f', resolution: 32, blend: 0.35, reason: 'dynamic-object' });
  const sh2 = probe.environment.sh[0];
  assert.ok(sh2 < sh1 && sh2 > 0, `sh ${sh1} -> ${sh2}`);
  assert.ok(Math.abs(sh2 - sh1 * 0.65) < sh1 * 0.05, 'ブレンド重みどおり');
  assert.equal(probe.lastCaptureReason, 'dynamic-object');
  probe.dispose();
  // blendEnvironmentData 単体
  assert.deepEqual([...blendEnvironmentData(new Float32Array([0, 10]), new Float32Array([10, 0]), 0.25)], [2.5, 7.5]);
  assert.deepEqual([...blendEnvironmentData(null, new Float32Array([3]), 0.5)], [3]);
});

test('動的GI設定: 既定OFF・予算/感度/ブレンドのクランプ', () => {
  assert.equal(DEFAULT_DYNAMIC_GI_SETTINGS.enabled, false);
  assert.equal(normalizeDynamicGiSettings({}).enabled, false);
  assert.equal(normalizeDynamicGiSettings({ dynamic: true }).enabled, true);
  assert.equal(normalizeDynamicGiSettings({ enabled: true }).enabled, true);
  const n = normalizeDynamicGiSettings({ dynamic: true, budget: 99, sensitivity: 0, blend: 5 });
  assert.equal(n.budget, 4);
  assert.equal(n.sensitivity, 0.1);
  assert.equal(n.blend, 1);
  // 格子経由でも設定できる
  const grid = createProbeGrid({ counts: [2, 1, 1], captureHdr: true, cubeMap: true, dynamic: { dynamic: true, budget: 2 } });
  assert.equal(grid.userData.probes[0].captureHdr, true);
  assert.equal(grid.userData.probes[0].cubeMap, true);
  assert.equal(grid.userData.probes[0].dynamicGi.budget, 2);
  assert.ok(GI_STATUS.dynamicGi.startsWith('PARTIAL'));
});

test('動的GI: 変化量・距離減衰・予算内優先選択', () => {
  const before = { kind: 'object', pos: [0, 0, 0], values: [1, 0, 0], weight: 1 };
  const moved = { kind: 'object', pos: [2, 0, 0], values: [1, 0, 0], weight: 1 };
  assert.equal(dynamicGiChangeMagnitude(before, before), 0);
  assert.ok(dynamicGiChangeMagnitude(before, moved) > 0.9);
  assert.ok(dynamicGiChangeMagnitude(before, null) > 0, '削除も変化');
  const near = dynamicGiScoreForChange(1, [1, 0, 0], [0, 0, 0], { dynamic: true });
  const far = dynamicGiScoreForChange(1, [20, 0, 0], [0, 0, 0], { dynamic: true });
  assert.ok(near > far * 3, `near ${near} far ${far}`);
  const sensitive = dynamicGiScoreForChange(1, [1, 0, 0], [0, 0, 0], { dynamic: true, sensitivity: 4 });
  assert.ok(Math.abs(sensitive - near * 4) < 1e-9);
  const mk = (score, t, has = true) => ({ probe: { score }, score, reason: 'dynamic-object', lastCaptureTime: t, hasEnvironment: has });
  const cands = [mk(0.5, 0), mk(2, 0), mk(1, 0), mk(9, 0, false), mk(0.01, 0)];
  const sel = selectDynamicGiRecaptures(cands, { dynamic: true, budget: 2 }, 10);
  assert.deepEqual(sel.map(x => x.score), [2, 1], '大きい順に予算まで。環境なしと閾値未満は除く');
  // minInterval 内は待つ
  assert.equal(selectDynamicGiRecaptures([mk(2, 9.9)], { dynamic: true, minInterval: 0.2 }, 10).length, 0);
  // OFF では選ばない（従来の静的と同一）
  assert.equal(selectDynamicGiRecaptures(cands, {}, 10).length, 0);
});

test('動的GI: renderer の計画が近いプローブを優先し予算を守る', () => {
  const r = Object.create(WebGL2Renderer.prototype);
  r.stats = {}; r._quality = { probeCapturesPerFrame: 2 };
  r._giSnapshot = null; r._giAccum = new Map(); r._giProbePos = new Map();
  const mkProbe = x => ({
    environment: {}, lastCaptureTime: -10, dynamicScore: 0,
    worldPosition: () => [x, 2, 0],
  });
  r._probes = [mkProbe(-6), mkProbe(0), mkProbe(6)];
  const mesh = {
    material: { surface: null, pbr: false, color: [1, 0, 1], emissive: [0, 0, 0], opacity: 1 },
    _world: new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 6, 1.5, 0, 1]),
    updateWorldMatrix() {}, updateWorldBounds() { this.wmin = [5, 1, -0.5]; this.wmax = [7, 2, 0.5]; },
  };
  const scene = { background: [0.1, 0.1, 0.1], gi: { dynamic: true, budget: 1, sensitivity: 1, blend: 0.35 } };
  const lists = { lights: [], meshes: [mesh], instanced: [] };
  assert.deepEqual(r._planDynamicGi(scene, lists, 0), [], '初回は基準作りだけ');
  mesh._world[12] = 3; // 大きく移動
  const plan = r._planDynamicGi(scene, lists, 1);
  assert.equal(plan.length, 1, '予算1');
  assert.equal(plan[0].probe, r._probes[2], '変化に近いプローブが優先');
  assert.equal(plan[0].reason, 'dynamic-object');
  assert.equal(plan[0].blend, 0.35);
  assert.equal(r.stats.dynamicGi, 'on');
  // OFF にすると計画なし・状態も off
  scene.gi = { dynamic: false };
  assert.deepEqual(r._planDynamicGi(scene, lists, 2), []);
  assert.equal(r.stats.dynamicGi, 'off');
});

test('シェーダ: キューブ経路は samplerCube、従来経路は sampler2D のまま', () => {
  const legacy = fragmentSource({ PBR: true, IBL: true, PROBE: true });
  assert.ok(legacy.includes('uniform sampler2D u_envMap'));
  assert.ok(legacy.includes('uniform sampler2D u_probeMap[2]'));
  assert.ok(legacy.includes('u_probeMap[0]') && legacy.includes('u_probeMap[1]'));
  assert.ok(!legacy.includes('samplerCube'));
  const cube = fragmentSource({ PBR: true, IBL: true, ENV_CUBE: true, PROBE: true, PROBE_CUBE: true });
  assert.ok(cube.includes('uniform samplerCube u_envCube'));
  assert.ok(cube.includes('uniform samplerCube u_probeCube[2]'));
  assert.ok(cube.includes('textureLod(u_probeCube[0], d, lod)'));
  assert.ok(cube.includes('textureLod(u_envCube, d, lod)'));
  assert.ok(!cube.includes('u_probeCube[i]') && !cube.includes('u_probeMap'));
  // ガラス（非PBR+PROBE）でもキューブが使える
  const glass = fragmentSource({ SURFACE: true, PROBE: true, PROBE_CUBE: true });
  assert.ok(glass.includes('uniform samplerCube u_probeCube[2]'));
});

test('renderer配線: HDR読み戻し・LDRフォールバック理由・stats公開', () => {
  const src = readFileSync(new URL('../../src/renderer.js', import.meta.url), 'utf8');
  assert.ok(src.includes('IMPLEMENTATION_COLOR_READ_TYPE'));
  assert.ok(src.includes('gl.HALF_FLOAT'));
  assert.ok(src.includes("this.stats.probeCaptureMode = (hdrActual ? 'hdr' : 'ldr')"));
  assert.ok(src.includes('this.stats.probeCaptureFallbackReason = fallbackReason'));
  assert.ok(src.includes('this.stats.giRecaptures++'));
  assert.ok(src.includes('this.stats.giRecaptureReasons[item.reason]'));
  assert.ok(src.includes('_planDynamicGi(scene, lists, base.time)'));
  assert.ok(src.includes('TEXTURE_CUBE_MAP_POSITIVE_X'));
  // 既定OFF: captureHdr/cubeMap を見て初めてHDR/キューブへ行く
  assert.ok(src.includes('let wantHdr = !!probe.captureHdr'));
});

test('lab: probe/gi に切替があり版は据え置き、公開APIが揃う', () => {
  const probe = readFileSync(new URL('../../lab/probe.html', import.meta.url), 'utf8');
  assert.ok(probe.includes('id="hdr"') && probe.includes('id="cube"') && probe.includes('id="bright"'));
  assert.ok(probe.includes("from '../src/index.js?v=20261230l'"));
  const gi = readFileSync(new URL('../../lab/gi.html', import.meta.url), 'utf8');
  assert.ok(gi.includes('id="dyn"') && gi.includes('id="moving"') && gi.includes('id="budget"') && gi.includes('id="sens"'));
  assert.ok(gi.includes('scene.gi = { dynamic: true'));
  assert.ok(gi.includes("from '../src/index.js?v=20261230l'"));
  for (const name of ['directionToCubeFaceUV', 'cubeFaceUVToDirection', 'cubeLodForRoughness',
    'halfToFloat', 'floatToHalf', 'cameraFacesToCubeFaces', 'prefilterCubeEnvironmentGGX',
    'blendEnvironmentData', 'normalizeDynamicGiSettings', 'selectDynamicGiRecaptures',
    'DEFAULT_DYNAMIC_GI_SETTINGS', 'REFLECTION_PROBE_CUBE_FORMATS']) {
    assert.ok(ME[name] !== undefined, name);
  }
});
