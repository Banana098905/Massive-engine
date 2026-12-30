import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as ME from '../../src/index.js';
import { fragmentSource } from '../../src/shaders.js';

const REQUIRED = ['wood', 'stone', 'concrete', 'soil', 'sand', 'snow', 'ice', 'plastic', 'wetGround'];

test('R11: 必須プリセットがそろい、不明な名前は例外', () => {
  assert.deepEqual([...ME.MATERIAL_PRESET_NAMES].sort(), [...REQUIRED].sort());
  for (const name of REQUIRED) {
    const p = ME.MATERIAL_PRESETS[name];
    assert.ok(p.label && p.roughness > 0 && p.roughness <= 1, name);
    assert.equal(p.metallic, 0, name + ': 非金属');
  }
  assert.throws(() => ME.createMaterialPreset('marble'), RangeError);
  assert.throws(() => ME.sampleMaterialPreset('marble', 0, 0), RangeError);
  assert.equal(ME.MATERIAL_PRESET_STATUS.state, 'PARTIAL');
});

test('R11: 生成オプションの正規化（クランプ）', () => {
  assert.deepEqual(ME.normalizeMaterialPresetOptions({}),
    { size: 256, seed: 1, scale: 1, contrast: 1, normalStrength: 1 });
  const o = ME.normalizeMaterialPresetOptions({ size: 9999, seed: 3.6, scale: 99, contrast: -1, normalStrength: 99 });
  assert.equal(o.size, 512);
  assert.equal(o.seed, 4);
  assert.equal(o.scale, 4);
  assert.equal(o.contrast, 0);
  assert.equal(o.normalStrength, 4);
});

test('R11: 模様は周期（継ぎ目なし）で決定的', () => {
  for (const name of REQUIRED) {
    for (const [u, v] of [[0, 0.3], [0.37, 0], [0.11, 0.73]]) {
      const a = ME.sampleMaterialPreset(name, u, v, { seed: 5 });
      const b = ME.sampleMaterialPreset(name, u + 1, v, { seed: 5 });
      const c = ME.sampleMaterialPreset(name, u, v + 1, { seed: 5 });
      assert.deepEqual(b, a, name + ' u周期');
      assert.deepEqual(c, a, name + ' v周期');
    }
  }
  const m1 = ME.generateMaterialPresetMaps('stone', { size: 64, seed: 7, cache: false });
  const m2 = ME.generateMaterialPresetMaps('stone', { size: 64, seed: 7, cache: false });
  const m3 = ME.generateMaterialPresetMaps('stone', { size: 64, seed: 8, cache: false });
  assert.deepEqual(m1.map.source.data, m2.map.source.data, '同じseedは同じ絵');
  assert.notDeepEqual(m1.map.source.data, m3.map.source.data, 'seedで絵が変わる');
});

test('R11: マップ一式がR1スロットへ接続される（ORMパック共有）', () => {
  const mat = ME.createMaterialPreset('wood', { size: 64 });
  assert.equal(mat.pbr, true);
  assert.equal(mat.materialPreset, 'wood');
  assert.ok(mat.map && mat.normalMap && mat.emissiveMap);
  assert.equal(mat.roughnessMap, mat.metallicMap);
  assert.equal(mat.roughnessMap, mat.aoMap);
  assert.equal(mat.map.colorSpace, 'srgb');
  assert.equal(mat.emissiveMap.colorSpace, 'srgb');
  assert.equal(mat.normalMap.colorSpace, 'linear');
  assert.equal(mat.roughnessMap.colorSpace, 'linear');
  assert.equal(mat.map.wrapS, 'repeat');
  assert.equal(mat.map.width, 64);
  // ORM: R=AO / G=粗さ倍率 / B=金属度倍率（非金属なので実効金属度は0）
  const orm = mat.roughnessMap.source.data;
  for (let i = 0; i < orm.length; i += 4) {
    assert.ok(orm[i] <= 255 && orm[i + 1] <= 255);
    assert.equal(orm[i + 2], 255, '金属度倍率は1（scalarが決める）');
  }
  assert.equal(mat.metallic, 0);
  // 法線マップは単位ベクトル近傍で Z が正
  const nrm = mat.normalMap.source.data;
  for (let i = 0; i < nrm.length; i += 4 * 37) {
    const nx = nrm[i] / 255 * 2 - 1, ny = nrm[i + 1] / 255 * 2 - 1, nz = nrm[i + 2] / 255 * 2 - 1;
    assert.ok(nz > 0, '法線Z正');
    assert.ok(Math.abs(Math.hypot(nx, ny, nz) - 1) < 0.05, '法線はほぼ単位');
  }
});

test('R11: 材質ごとの性質差（粗さ・明るさ・濡れ・艶）', () => {
  const stats = {};
  for (const name of REQUIRED) stats[name] = ME.generateMaterialPresetMaps(name, { size: 128 }).stats;
  // 氷・濡れた地面は石・土より滑らか
  assert.ok(stats.ice.meanRoughness < stats.stone.meanRoughness);
  assert.ok(stats.wetGround.meanRoughness < stats.concrete.meanRoughness);
  assert.ok(stats.soil.meanRoughness > stats.sand.meanRoughness);
  // 雪は土より明るい
  const lum = s => s.meanAlbedo[0] + s.meanAlbedo[1] + s.meanAlbedo[2];
  assert.ok(lum(stats.snow) > lum(stats.soil) * 2);
  assert.ok(lum(stats.wetGround) < lum(stats.concrete), '濡れた地面は暗い');
  // 濡れた地面・氷・プラスチックは艶層を持つ
  assert.ok(ME.MATERIAL_PRESETS.wetGround.ssr > 0.8, '濡れた地面はSSRを受ける');
  assert.ok(ME.MATERIAL_PRESETS.wetGround.clearcoat > 0);
  assert.ok(ME.MATERIAL_PRESETS.ice.clearcoat > 0);
  assert.ok(ME.MATERIAL_PRESETS.plastic.clearcoat > 0);
  assert.equal(ME.MATERIAL_PRESETS.wood.ssr, 0);
  // AOは凹凸のある材質で1未満に下がる
  assert.ok(stats.stone.meanAo < 1 && stats.soil.meanAo < 1);
  assert.equal(stats.plastic.meanAo, 1);
});

test('R11: 個別上書きの出口（数値・色味・スロット外し・maps:false・非PBR）', () => {
  const mat = ME.createMaterialPreset('ice', { size: 64, roughness: 0.5, color: '#ff0000', metallic: 0.8 });
  assert.equal(mat.roughness, 0.5, 'roughness上書きが勝つ');
  assert.equal(mat.metallic, 0.8, 'metallic上書きが効く（マップBは倍率1）');
  assert.deepEqual(mat.color, [1, 0, 0], 'colorは色味の倍率');
  const noMap = ME.createMaterialPreset('wood', { size: 64, map: null, emissiveMap: null });
  assert.equal(noMap.map, null);
  assert.equal(noMap.emissiveMap, null);
  assert.ok(noMap.normalMap, '他のスロットは残る');
  const plain = ME.createMaterialPreset('snow', { maps: false });
  assert.equal(plain.map, null);
  assert.equal(plain.normalMap, null);
  assert.deepEqual(plain.color, ME.MATERIAL_PRESETS.snow.baseColor.slice());
  assert.deepEqual(plain.emissive, [0, 0, 0]);
  assert.equal(plain.roughness, ME.MATERIAL_PRESETS.snow.roughness);
  // 非PBRでは発光マップが効かないので、白いemissiveで光らせない
  const phong = ME.createMaterialPreset('ice', { size: 64, pbr: false });
  assert.equal(phong.pbr, false);
  assert.deepEqual(phong.emissive, [0, 0, 0]);
  const clone = mat.clone();
  assert.equal(clone.materialPreset, 'ice');
  assert.equal(clone.map, mat.map);
});

test('R11: キャッシュ共有とクリア', () => {
  ME.clearMaterialPresetCache();
  const a = ME.generateMaterialPresetMaps('sand', { size: 64 });
  const b = ME.generateMaterialPresetMaps('sand', { size: 64 });
  assert.equal(a, b, '同じ条件は共有');
  const c = ME.generateMaterialPresetMaps('sand', { size: 64, seed: 2 });
  assert.notEqual(a, c);
  ME.clearMaterialPresetCache();
  const d = ME.generateMaterialPresetMaps('sand', { size: 64 });
  assert.notEqual(a, d, 'クリア後は再生成');
});

test('R11: シェーダ側は既存PBRMAPS+NORMALMAP経路（未宣言なし）', () => {
  const src = fragmentSource({ PBR: true, PBRMAPS: true, NORMALMAP: true, MAP: true, IBL: true, BRDFLUT: true });
  for (const u of ['u_map', 'u_normalMap', 'u_roughnessMap', 'u_metallicMap', 'u_aoMap', 'u_emissiveMap'])
    assert.ok(src.includes('uniform sampler2D ' + u + ';'), u + ' 宣言あり');
  assert.ok(src.includes('roughnessF *= texture(u_roughnessMap, v_uv).g'));
  assert.ok(src.includes('aoF *= texture(u_aoMap, v_uv).r'));
});

test('R11: 公開API', () => {
  for (const name of ['MATERIAL_PRESETS', 'MATERIAL_PRESET_NAMES', 'MATERIAL_PRESET_STATUS',
    'normalizeMaterialPresetOptions', 'sampleMaterialPreset', 'generateMaterialPresetMaps',
    'createMaterialPreset', 'clearMaterialPresetCache'])
    assert.ok(ME[name] !== undefined, name);
  assert.equal(ME.default.createMaterialPreset, ME.createMaterialPreset);
});
