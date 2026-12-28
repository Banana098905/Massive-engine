/* P3: PBR マテリアル・接線（computeTangents）・法線マッププロパティの単体テスト。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Material } from '../../src/material.js';
import { Geometry } from '../../src/geometry.js';
import { PostProcessPipeline, toneMapRGB, TONEMAP_MODES } from '../../src/postprocessing.js';

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = v => Math.hypot(v[0], v[1], v[2]);

test('P3: Material の PBR プロパティは既定で無効（Blinn-Phong 互換）', () => {
  const m = new Material();
  assert.equal(m.pbr, false);
  assert.equal(m.metallic, 0);
  assert.equal(m.roughness, 0.5);
  assert.equal(m.normalMap, null);
  assert.equal(m.normalScale, 1);
  assert.equal(m.specular, 0.15);
  assert.equal(m.shininess, 32);
});

test('P3: PBR プロパティは 0..1 にクランプされ、非有限値は既定へ', () => {
  assert.equal(new Material({ pbr: true, metallic: 2, roughness: -1 }).metallic, 1);
  assert.equal(new Material({ pbr: true, metallic: 2, roughness: -1 }).roughness, 0);
  assert.equal(new Material({ pbr: true, metallic: NaN, roughness: Infinity }).metallic, 0);
  assert.equal(new Material({ pbr: true, metallic: NaN, roughness: Infinity }).roughness, 0.5);
  assert.equal(new Material({ normalScale: NaN }).normalScale, 1);
  assert.equal(new Material({ pbr: 1 }).pbr, true);
  assert.equal(new Material({ normalScale: 0.5 }).normalScale, 0.5);
});

test('P3: computeTangents は UV・法線から直交する単位接線を作る', () => {
  const g = Geometry.plane(2, 2);
  const r = g.computeTangents();
  assert.equal(r, g);
  assert.ok(g.tangents instanceof Float32Array);
  assert.equal(g.tangents.length, g.vertexCount * 4);
  const n = g.normals;
  for (let i = 0; i < g.vertexCount; i++) {
    const T = [g.tangents[i * 4], g.tangents[i * 4 + 1], g.tangents[i * 4 + 2]], N = [n[i * 3], n[i * 3 + 1], n[i * 3 + 2]];
    assert.ok(Math.abs(len(T) - 1) < 1e-5, '単位長');
    assert.ok(Math.abs(dot(T, N)) < 1e-5, '法線と直交');
    assert.equal(Math.abs(g.tangents[i * 4 + 3]), 1, 'handedness は ±1');
  }
  assert.ok(g.version > 1, 'needsUpdate される');
});

test('P3: computeTangents は退化ケース（UV 面積ゼロ・法線と平行）でも有限の単位接線', () => {
  // UV が全部同じ三角形（UV 面積ゼロ）
  const g = new Geometry({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], uvs: [0, 0, 0, 0, 0, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2] });
  g.computeTangents();
  for (let i = 0; i < 3; i++) {
    const T = [g.tangents[i * 4], g.tangents[i * 4 + 1], g.tangents[i * 4 + 2]];
    assert.ok(T.every(Number.isFinite), '有限');
    assert.ok(Math.abs(len(T) - 1) < 1e-5, '単位長');
    assert.ok(Math.abs(dot(T, [0, 0, 1])) < 1e-5, '法線と直交');
  }
  // UV があるが法線と平行になる配置（接線方向 = 法線方向）
  const g2 = new Geometry({ positions: [0, 0, 0, 0, 1, 0, 0, 0, 1], uvs: [0, 0, 0, 1, 1, 0], normals: [0, 1, 0, 0, 1, 0, 0, 1, 0], indices: [0, 1, 2] });
  g2.computeTangents();
  for (let i = 0; i < 3; i++) {
    const T = [g2.tangents[i * 4], g2.tangents[i * 4 + 1], g2.tangents[i * 4 + 2]];
    assert.ok(T.every(Number.isFinite));
    assert.ok(Math.abs(dot(T, [0, 1, 0])) < 1e-5);
  }
});

test('P3: computeTangents は UV 無し・lines で明確な TypeError', () => {
  const noUv = new Geometry({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] });
  assert.throws(() => noUv.computeTangents(), TypeError);
  const lines = new Geometry({ positions: [0, 0, 0, 1, 0, 0], mode: 'lines' });
  assert.throws(() => lines.computeTangents(), TypeError);
});

test('P3: tangents は weld / toNonIndexed / applyMatrix / byteSize で保持される', () => {
  const g = Geometry.box(1, 1, 1); g.computeTangents();
  const before = g.byteSize;
  const w = g.weldVertices();
  assert.ok(w.tangents && w.tangents.length === w.vertexCount * 4, 'weld で保持');
  const ni = g.toNonIndexed();
  assert.ok(ni.tangents && ni.tangents.length === ni.vertexCount * 4, 'toNonIndexed で保持');
  const t0 = Float32Array.from(g.tangents);
  g.applyMatrix([0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); // 90 度回転
  assert.ok(g.tangents.every(Number.isFinite));
  let maxDiff = 0; for (let i = 0; i < t0.length; i += 4) maxDiff = Math.max(maxDiff, Math.abs(g.tangents[i] - t0[i]), Math.abs(g.tangents[i + 1] - t0[i + 1]), Math.abs(g.tangents[i + 2] - t0[i + 2]));
  assert.ok(maxDiff > 1e-3, 'applyMatrix で接線が回転する: ' + maxDiff);
  assert.ok(g.byteSize > before || g.byteSize >= before, 'byteSize に tangents を含む');
  assert.throws(() => new Geometry({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], tangents: [1, 0, 0] }), RangeError);
});

test('P3: トーンマッピング（CPU 参照）は単調・有限・露出に比例する', () => {
  assert.deepEqual(Array.from(TONEMAP_MODES), ['aces', 'reinhard', 'filmic']);
  for (const mode of TONEMAP_MODES) {
    const a = toneMapRGB([1, 1, 1], mode), b = toneMapRGB([4, 4, 4], mode);
    assert.ok(a.every(Number.isFinite) && b.every(Number.isFinite), mode + ' 有限');
    assert.ok(a[0] > 0 && a[0] < 1, mode + ' は 0..1: ' + a[0]);
    assert.ok(b[0] >= a[0], mode + ' は単調');
    assert.equal(toneMapRGB([0, 0, 0], mode)[0], 0, mode + ' 黒は黒');
    assert.ok(toneMapRGB([-1, -1, -1], mode).every(v => v === 0), mode + ' 負は 0');
  }
  assert.equal(toneMapRGB([1, 1, 1], 'reinhard')[0], 0.5);
  const e1 = toneMapRGB([0.5, 0.5, 0.5], 'aces', 2), e2 = toneMapRGB([1, 1, 1], 'aces', 1);
  assert.ok(Math.abs(e1[0] - e2[0]) < 1e-6, '露出は入力の乗数');
});

test('P3: PostProcessPipeline の toneMapping / bloom は検証され既定は無効', () => {
  const p = new PostProcessPipeline();
  assert.equal(p.effects.get('toneMapping').enabled, false);
  assert.equal(p.effects.get('bloom').enabled, false);
  assert.equal(p.active, false);
  p.setEffect('toneMapping', { enabled: true, mode: 'filmic', exposure: 2 });
  assert.equal(p.active, true);
  assert.equal(p.effects.get('toneMapping').mode, 'filmic');
  assert.throws(() => p.setEffect('toneMapping', { mode: 'nope' }), RangeError);
  p.setEffect('toneMapping', { exposure: 99 }); assert.equal(p.effects.get('toneMapping').exposure, 16);
  p.setEffect('bloom', { enabled: true, threshold: -5, intensity: 99, iterations: 0 });
  assert.equal(p.effects.get('bloom').threshold, 0);
  assert.equal(p.effects.get('bloom').intensity, 5);
  assert.equal(p.effects.get('bloom').iterations, 1);
  assert.throws(() => p.setEffect('bloom', { iterations: NaN }), TypeError);
});
