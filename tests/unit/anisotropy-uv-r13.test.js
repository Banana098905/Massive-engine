import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ANISOTROPY_STATUS, normalizeAnisotropySettings, anisotropicAlphas,
  isIdentityUvTransform, transformUv
} from '../../src/anisotropy.js';
import { Material } from '../../src/material.js';
import { Geometry } from '../../src/geometry.js';
import { Mesh, Scene } from '../../src/node.js';
import { serializeScene, deserializeScene } from '../../src/scene-io.js';
import { vertexSource, fragmentSource } from '../../src/shaders.js';
import * as ME from '../../src/index.js';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

test('R13 anisotropy: 既定値は等方＋恒等UV（従来と完全同一）', () => {
  const m = new Material();
  assert.equal(m.anisotropy, 0);
  assert.equal(m.anisotropyRotation, 0);
  assert.deepEqual(m.mapRepeat, [1, 1]);
  assert.deepEqual(m.mapOffset, [0, 0]);
  assert.equal(m.mapRotation, 0);
  assert.ok(isIdentityUvTransform(m));
  assert.equal(ANISOTROPY_STATUS.implementation, 'PARTIAL');
  assert.equal(ANISOTROPY_STATUS.verified, 'NOT VERIFIED');
  // index.js から公開されている
  for (const name of ['normalizeAnisotropySettings', 'anisotropicAlphas', 'isIdentityUvTransform', 'transformUv', 'ANISOTROPY_STATUS', 'DEFAULT_ANISOTROPY_SETTINGS'])
    assert.ok(ME[name] !== undefined, name + ' exported');
});

test('R13 anisotropy: クランプと不正値の既定戻し', () => {
  const s = normalizeAnisotropySettings({
    anisotropy: 5, anisotropyRotation: NaN,
    mapRepeat: [0, -1000], mapOffset: [1000, 'x'], mapRotation: Infinity
  });
  assert.equal(s.anisotropy, 1);
  assert.equal(s.anisotropyRotation, 0); // 非有限は既定
  assert.equal(s.mapRepeat[0], 0.01); // 0は最小絶対値へ（模様が潰れない）
  assert.equal(s.mapRepeat[1], -64); // 負値は反転として範囲内まで許す
  assert.deepEqual(s.mapOffset, [64, 0]);
  assert.equal(s.mapRotation, 0);
  assert.equal(normalizeAnisotropySettings({ anisotropy: -1 }).anisotropy, 0);
  assert.equal(normalizeAnisotropySettings(null).anisotropy, 0);
  assert.deepEqual(normalizeAnisotropySettings({ mapRepeat: 'x' }).mapRepeat, [1, 1]);
  const m = new Material({ anisotropy: 2, mapRepeat: [4, 0] });
  assert.equal(m.anisotropy, 1);
  assert.deepEqual(m.mapRepeat, [4, 0.01]);
});

test('R13 anisotropy: anisotropy=0でalphaが従来と一致し、上げると分かれる', () => {
  for (const r of [0, 0.1, 0.35, 0.8, 1]) {
    const a = anisotropicAlphas(r, 0);
    const legacy = Math.max(0.04, r * r); // 従来シェーダの a
    assert.equal(a.alpha, legacy);
    assert.equal(a.alphaTangent, legacy);
    assert.equal(a.alphaBitangent, legacy);
    assert.equal(a.effectiveRoughness, r);
  }
  const a = anisotropicAlphas(0.35, 0.9);
  assert.ok(a.alphaTangent < a.alpha, '筋方向は狭い');
  assert.ok(a.alphaBitangent > a.alpha, '筋に直交する方向は広い');
  assert.ok(near(a.alphaTangent * a.alphaBitangent, a.alpha * a.alpha, 1e-12), '積を保つ');
  assert.ok(near(anisotropicAlphas(0.35, 1).alphaBitangent / anisotropicAlphas(0.35, 1).alphaTangent, 10, 1e-9));
  assert.ok(a.effectiveRoughness > 0.35 && a.effectiveRoughness <= 1);
});

test('R13 anisotropy: ハイライトは筋に直交する方向へ伸びる（Dの数値確認）', () => {
  // GLSL と同じ異方性GGX D。H を T 側 / B 側へ同じ角度だけ倒して比べる。
  const { alphaTangent: aT, alphaBitangent: aB } = anisotropicAlphas(0.35, 0.9);
  const D = (t, b, n) => {
    const den = (t * t) / (aT * aT) + (b * b) / (aB * aB) + n * n;
    return 1 / (Math.PI * aT * aB * den * den);
  };
  const tilt = 0.3, n = Math.sqrt(1 - tilt * tilt);
  assert.ok(D(0, tilt, n) > D(tilt, 0, n), 'B側へ倒してもDが落ちにくい＝光の筋はB方向へ伸びる');
  // 等方では両方向同じ
  const iso = anisotropicAlphas(0.35, 0);
  const Dine = (t, b, nn) => {
    const den = (t * t) / (iso.alphaTangent ** 2) + (b * b) / (iso.alphaBitangent ** 2) + nn * nn;
    return 1 / (Math.PI * iso.alphaTangent * iso.alphaBitangent * den * den);
  };
  assert.ok(near(Dine(0, tilt, n), Dine(tilt, 0, n), 1e-12));
});

test('R13 UV: 恒等・繰り返し・回転・オフセット（offset + R * (repeat * uv)）', () => {
  assert.deepEqual(transformUv([0.25, 0.75], {}), [0.25, 0.75]);
  assert.deepEqual(transformUv([0.25, 0.5], { mapRepeat: [4, 2] }), [1, 1]);
  const rot = transformUv([1, 0], { mapRotation: Math.PI / 2 });
  assert.ok(near(rot[0], 0, 1e-12) && near(rot[1], 1, 1e-12), '90度回転で (1,0)->(0,1)');
  // 繰り返しは回転の前、オフセットは最後
  const both = transformUv([1, 0], { mapRepeat: [2, 3], mapRotation: Math.PI / 2, mapOffset: [0.5, -1] });
  assert.ok(near(both[0], 0.5, 1e-12) && near(both[1], 1, 1e-12));
  assert.ok(isIdentityUvTransform({ mapRotation: Math.PI * 2 }));
  assert.ok(!isIdentityUvTransform({ mapRepeat: [2, 1] }));
  assert.ok(!isIdentityUvTransform({ mapOffset: [0, 0.5] }));
  assert.ok(!isIdentityUvTransform({ mapRotation: 0.1 }));
});

test('R13 shader: ANISO/UVTRANSFORM フラグでだけ生成され、既定では出ない', () => {
  const plain = fragmentSource({ PBR: true, MAP: true, NORMALMAP: true, PBRMAPS: true });
  for (const token of ['u_anisotropy', 'anisoSetup', 'Daniso', 'u_uvTransform', 'transformUv', 'meUv'])
    assert.ok(!plain.includes(token), 'plain has no ' + token);
  assert.ok(plain.includes('texture(u_map, v_uv)'));
  assert.ok(plain.includes('texture(u_roughnessMap, v_uv).g'));

  const aniso = fragmentSource({ PBR: true, ANISO: true, SPOT: true });
  assert.ok(aniso.includes('uniform vec2 u_anisotropy;'));
  assert.ok(aniso.includes('void anisoSetup(vec3 N, vec3 V, float roughness, float a)'));
  assert.ok(aniso.includes('anisoSetup(N, V, roughnessF, a);'));
  assert.ok(aniso.includes('Daniso * (0.5 / max(NoL * sV + NoV * sL, 1e-5)) * F'));
  // 直接光は共通 pbrLight 経由（方向光・点・スポット全部に効く）
  assert.equal((aniso.match(/pbrLight\(N, V, L,/g) || []).length, 3);
  // クリアコートは等方のまま
  assert.ok(aniso.includes('D_GGX(NoH, ca) * V_SmithGGXCorrelated(NoV, NoL, ca)'));
  // 接線なしは画面微分、接線ありは属性、退化時は安定軸
  assert.ok(aniso.includes('dFdx(v_world)') && aniso.includes('anisoStableTangent'));
  const withTangent = fragmentSource({ PBR: true, ANISO: true, TANGENT: true });
  assert.ok(withTangent.includes('#define USE_TANGENT') && withTangent.includes('in vec4 v_tangent;'));
  // ANISO 単体（PBRなし）では何も出ない
  assert.ok(!fragmentSource({ ANISO: true }).includes('u_anisotropy'));
});

test('R13 shader: UV変換は全マップ＋SSR Gバッファ粗さに掛かる', () => {
  const src = fragmentSource({
    PBR: true, MAP: true, NORMALMAP: true, PBRMAPS: true,
    UVTRANSFORM: true, SSR_GBUFFER: true, ANISO: true, TANGENT: true, IBL: true, PROBE: true
  });
  assert.ok(src.includes('vec2 meUv = transformUv(v_uv);'));
  for (const tex of ['u_map', 'u_roughnessMap', 'u_metallicMap', 'u_aoMap', 'u_emissiveMap'])
    assert.ok(src.includes(`texture(${tex}, meUv)`), tex + ' uses meUv');
  // normalMap は perturbNormal の引数経由で変換後UVを使う
  assert.ok(src.includes('texture(u_normalMap, uv)'));
  // SSR Gバッファの粗さも変換後UV（2か所目の roughnessMap サンプル）
  assert.equal((src.match(/texture\(u_roughnessMap, meUv\)/g) || []).length, 2);
  assert.ok(src.includes('perturbNormal(N, meUv)'));
  // IBL/プローブは bent reflection + 実効粗さ（近似、PARTIAL）
  assert.ok(src.includes('reflect(-V, g_anisoBentN)'));
  assert.ok(src.includes('envSample(R, g_anisoRough *'));
  assert.ok(src.includes('envBRDF(F0, g_anisoRough, NoV2)'));
  // クリアコートの映り込みは等方の粗さのまま
  assert.ok(src.includes('envSample(R, u_clearcoatRoughness *'));
});

test('R13 shader: ANISO/UVTRANSFORM を含む組み合わせで未宣言uniformがない', () => {
  const undeclared = (src) => {
    const declared = new Set([...src.matchAll(/uniform\s+\w+\s+([A-Za-z_]\w*)/g)].map(m => m[1]));
    const used = new Set([...src.matchAll(/\b(u[A-Z_]\w*)\b/g)].map(m => m[1]));
    return [...used].filter(u => u !== 'uniform' && !declared.has(u));
  };
  const FLAGS = ['ANISO', 'UVTRANSFORM', 'PBR', 'MAP', 'NORMALMAP', 'TANGENT', 'PBRMAPS',
    'IBL', 'PROBE', 'BRDFLUT', 'SPOT', 'SSR_GBUFFER', 'SURFACE', 'UNLIT', 'LINEAR', 'MAP_SRGB', 'EMISSIVE_SRGB'];
  const combos = [[], ...FLAGS.map(f => [f])];
  for (let i = 0; i < FLAGS.length; i++)
    for (let j = i + 1; j < FLAGS.length; j++) combos.push([FLAGS[i], FLAGS[j]]);
  combos.push(FLAGS);
  combos.push(['PBR', 'ANISO', 'UVTRANSFORM', 'MAP', 'NORMALMAP', 'TANGENT', 'PBRMAPS', 'IBL', 'PROBE', 'SPOT', 'SSR_GBUFFER', 'SHADOW_RECV', 'CSM', 'PCSS']);
  for (const arr of combos) {
    const f = {}; for (const k of arr) f[k] = true;
    assert.deepEqual(undeclared(vertexSource(f)), [], 'vs ' + arr.join('|'));
    assert.deepEqual(undeclared(fragmentSource(f)), [], 'fs ' + arr.join('|'));
  }
});

test('R13 material: clone とシーンJSON往復で値が保たれ、配列は共有されない', () => {
  const m = new Material({
    pbr: true, anisotropy: 0.8, anisotropyRotation: 0.5,
    mapRepeat: [4, 2], mapOffset: [0.25, -0.5], mapRotation: 0.3
  });
  const c = m.clone();
  assert.equal(c.anisotropy, 0.8);
  assert.equal(c.anisotropyRotation, 0.5);
  assert.deepEqual(c.mapRepeat, [4, 2]);
  assert.deepEqual(c.mapOffset, [0.25, -0.5]);
  assert.equal(c.mapRotation, 0.3);
  c.mapRepeat[0] = 99; c.mapOffset[0] = 99;
  assert.equal(m.mapRepeat[0], 4);
  assert.equal(m.mapOffset[0], 0.25);

  const scene = new Scene();
  scene.add(new Mesh(Geometry.box(1, 1, 1), m));
  const { json } = serializeScene(scene);
  const saved = Object.values(json.assets.materials)[0];
  assert.equal(saved.anisotropy, 0.8);
  assert.deepEqual(saved.mapRepeat, [4, 2]);
  const { root } = deserializeScene(JSON.parse(JSON.stringify(json)));
  const restored = root.children[0].material;
  assert.equal(restored.anisotropy, 0.8);
  assert.equal(restored.anisotropyRotation, 0.5);
  assert.deepEqual(restored.mapRepeat, [4, 2]);
  assert.deepEqual(restored.mapOffset, [0.25, -0.5]);
  assert.equal(restored.mapRotation, 0.3);
});

test('R13 renderer配線: フラグ・接線条件・uniform送信（ユニットは増やさない）', () => {
  const renderer = readFileSync(new URL('../../src/renderer.js', import.meta.url), 'utf8');
  assert.ok(renderer.includes("from './anisotropy.js'"));
  assert.ok(renderer.includes('ANISO: aniso, UVTRANSFORM: uvTransform'));
  assert.ok(renderer.includes('TANGENT: !!((normalMap || aniso) && geo.tangents)'),
    'normalMapなしでも anisotropy>0 かつ接線があれば使う');
  assert.ok(renderer.includes("gu.uniform2f(L('u_anisotropy')"));
  assert.ok(renderer.includes("gu.uniform4f(L('u_uvTransform')"));
  assert.ok(renderer.includes("gu.uniform2f(L('u_uvRotation')"));
  assert.ok(!/gl\.(disablei|enablei|colorMaski|blendFunci)\(/.test(renderer), 'no non-WebGL2 calls');
});

test('R13 lab: 個別枠ページとトップリンク（版20261230l）', () => {
  const lab = readFileSync(new URL('../../lab/anisotropy.html', import.meta.url), 'utf8');
  for (const id of ['aniso', 'rot', 'rough', 'azim', 'repeat', 'mapRot'])
    assert.ok(lab.includes(`id="${id}"`), 'slider ' + id);
  assert.ok(lab.includes('computeTangents()'));
  assert.ok(lab.includes("from '../src/index.js?v=20261230l'"));
  assert.ok(lab.includes('"../src/anisotropy.js": "../src/anisotropy.js?v=20261230l"'));
  assert.ok(lab.includes('lab-error') && lab.includes('panel-toggle'));
  const index = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  assert.ok(index.includes('lab/anisotropy.html?v=20261230l'));
});
