import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_AO_SETTINGS, AO_MODES, GI_STATUS, MAX_PROBE_GRID_PROBES,
  normalizeAoSettings, aoIndirectFactor, applyAoIndirect,
  normalizeProbeGridOptions, probeGridPositions, createProbeGrid, invalidateProbeGrid,
} from '../../src/gi.js';
import { fragmentSource } from '../../src/shaders.js';
import { PostProcessPipeline } from '../../src/postprocessing.js';
import { Scene } from '../../src/node.js';
import * as ME from '../../src/index.js';

test('R9 AO設定: 既定OFF・mode indirect・クランプ', () => {
  assert.equal(DEFAULT_AO_SETTINGS.enabled, false);
  assert.equal(DEFAULT_AO_SETTINGS.mode, 'indirect');
  assert.deepEqual([...AO_MODES], ['indirect', 'final']);
  const n = normalizeAoSettings({ enabled: true, strength: 99, radius: 0, mode: 'final' });
  assert.equal(n.strength, 3); assert.equal(n.radius, 0.05); assert.equal(n.mode, 'final');
  assert.equal(normalizeAoSettings({ mode: 'bogus' }).mode, 'indirect');
  const pp = new PostProcessPipeline();
  assert.equal(pp.effects.get('ao').enabled, false);
  pp.setEffect('ao', { enabled: true, mode: 'indirect', strength: 1.5 });
  assert.equal(pp.effects.get('ao').mode, 'indirect');
  assert.throws(() => pp.setEffect('ao', { mode: 'bogus' }), RangeError);
});

test('R9 AO間接光化: 直接光は暗くならず間接光だけに掛かる', () => {
  assert.equal(aoIndirectFactor(1), 1);
  assert.equal(aoIndirectFactor(0), 0);
  assert.equal(aoIndirectFactor(2), 1);
  const direct = [1, 0.8, 0.6], indirect = [0.4, 0.2, 0.1];
  assert.deepEqual(applyAoIndirect(direct, indirect, 1), [1.4, 1.0, 0.7]);
  // AO=0（隅）でも直接光はそのまま残る。従来 final なら全体が0になる。
  assert.deepEqual(applyAoIndirect(direct, indirect, 0), direct);
  assert.deepEqual(applyAoIndirect(direct, indirect, 0.5), [1.2, 0.9, 0.65]);
});

test('R9 プローブ格子: 位置・既定の重なり・上限', () => {
  const pos = probeGridPositions({ origin: [0, 2, 0], counts: [3, 1, 3], spacing: [6, 3, 6] });
  assert.equal(pos.length, 9);
  assert.deepEqual(pos[0], [-6, 2, -6]);
  assert.deepEqual(pos[4], [0, 2, 0]);
  assert.deepEqual(pos[8], [6, 2, 6]);
  const o = normalizeProbeGridOptions({ counts: [3, 1, 3], spacing: [6, 3, 6] });
  // 影響箱は間隔より大きく隣と重なり、ブレンドも付く（継ぎ目で急に切り替わらない）
  assert.ok(o.size[0] > o.spacing[0]);
  assert.ok(o.blendDistance > 0);
  assert.equal(o.resolution, 64);
  assert.throws(() => normalizeProbeGridOptions({ counts: [16, 16, 16] }), RangeError);
  assert.ok(MAX_PROBE_GRID_PROBES >= 27);
});

test('R9 プローブ格子: Groupに入り Scene.collect で拾われる', () => {
  const grid = createProbeGrid({ counts: [2, 1, 2], spacing: [5, 3, 5], intensity: 1.4 });
  assert.equal(grid.type, 'ProbeGrid');
  assert.equal(grid.children.length, 4);
  assert.equal(grid.userData.probes.length, 4);
  assert.ok(grid.userData.probes.every(p => p.type === 'ReflectionProbe' && p.intensity === 1.4));
  const scene = new Scene();
  scene.add(grid);
  const lists = scene.collect();
  assert.equal(lists.probes.length, 4);
  for (const p of grid.userData.probes) p.needsUpdate = false;
  invalidateProbeGrid(grid);
  assert.ok(grid.userData.probes.every(p => p.needsUpdate));
  assert.throws(() => invalidateProbeGrid({}), TypeError);
});

test('R9 シェーダ: AO_INDIRECT は間接光の項だけに掛かる', () => {
  const pbr = fragmentSource({ PBR: true, IBL: true, PROBE: true, AO_INDIRECT: true, PBRMAPS: true });
  assert.ok(pbr.includes('uniform sampler2D u_ssaoMap'));
  assert.ok(pbr.includes('float aoF = ssaoF'));
  assert.ok(pbr.includes('aoF *= texture(u_aoMap'));
  // 直接光 pbrLight の結果 Lo への加算に ssaoF は掛からない
  assert.ok(!/Lo \+= pbrLight\([^)]*\) \* ssaoF/.test(pbr));
  const diffuse = fragmentSource({ PROBE: true, AO_INDIRECT: true });
  assert.ok(diffuse.includes('vec3 light = giAmbient * ssaoF'));
  assert.ok(diffuse.includes('probeShEval(pi, N)'));
  // AO無しでは従来どおり ssaoF=1 で、テクスチャ宣言も無い
  const plain = fragmentSource({ PBR: true, IBL: true });
  assert.ok(!plain.includes('u_ssaoMap'));
  assert.ok(plain.includes("float ssaoF = 1.0"));
});

test('R9 シェーダ: 非PBR+PROBE でも未宣言参照が無い（envUV/probeShEval定義）', () => {
  for (const f of [{ PROBE: true }, { PROBE: true, AO_INDIRECT: true }, { AO_INDIRECT: true }, { PBR: true, PROBE: true, AO_INDIRECT: true }]) {
    const s = fragmentSource(f);
    if (s.includes('probeShEval(pi')) assert.ok(s.includes('vec3 probeShEval(int i'), JSON.stringify(f));
    if (s.includes('u_ssaoMap')) assert.ok(s.includes('uniform sampler2D u_ssaoMap'), JSON.stringify(f));
    assert.ok(!s.includes('u_probeMap[i]'), JSON.stringify(f));
  }
});

test('R9 レンダラ配線: 深度プリパス・final互換・stats', () => {
  const src = readFileSync(new URL('../../src/renderer.js', import.meta.url), 'utf8');
  assert.ok(src.includes('_renderAoIndirect(opaque, base, camera, aoSettings, postW, postH)'));
  assert.ok(src.includes("aoSettings.mode === 'indirect'"));
  assert.ok(src.includes("this.stats.ao = 'on (indirect)'"));
  assert.ok(src.includes("this.stats.ao = 'on (final)'"));
  assert.ok(src.includes('AO_INDIRECT:'));
  // 非PBRもプローブ対象（色移り）。水・鏡は対象外のまま
  assert.ok(src.includes("!mat.surface || mat.surface.type === 'glass'"));
});

test('R9 公開APIと状態区分', () => {
  for (const name of ['createProbeGrid', 'invalidateProbeGrid', 'normalizeProbeGridOptions', 'probeGridPositions', 'normalizeAoSettings', 'applyAoIndirect', 'DEFAULT_AO_SETTINGS', 'AO_MODES', 'GI_STATUS']) {
    assert.ok(ME[name] !== undefined, name);
  }
  assert.ok(GI_STATUS.probeGrid.startsWith('PARTIAL'));
  assert.ok(GI_STATUS.ssaoIndirect.startsWith('PARTIAL'));
  assert.ok(GI_STATUS.webgpu.startsWith('NOT IMPLEMENTED'));
});
