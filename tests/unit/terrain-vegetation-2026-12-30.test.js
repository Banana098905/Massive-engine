import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  TERRAIN_EROSION_STATUS, normalizeErosionSettings, hydraulicErosionStep,
  thermalErosionStep, talusHeightForAngle, maxSlopeTan, computeFlowAccumulation,
  computeMoisture, terrainLayerWeights, paintHeightfield, erodeHeightfield
} from '../../src/terrain-erosion.js';
import {
  VEGETATION_STATUS, normalizeWindSettings, windDisplacement,
  scatterVegetation, scatterVegetationOnHeightfield, makeVegetationGeometry,
  applyVegetationInstances, applyWindToMaterial
} from '../../src/vegetation.js';
import { TerrainGenerator } from '../../src/world/terrain.js';
import { Material } from '../../src/material.js';
import { InstancedMesh } from '../../src/node.js';
import { vertexSource, fragmentSource } from '../../src/shaders.js';
import * as ME from '../../src/index.js';

// 地形の本物化（水力・熱浸食、流量湿り、レイヤー塗り分け）＋
// 植物の風と生え方（決定的配置、頂点シェーダ風揺れ）。既定OFF互換が前提。

function hillField(W = 65, H = 65) {
  const h = new Float64Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const dx = i - W / 2, dz = j - H / 2;
    h[j * W + i] = 30 * Math.exp(-(dx * dx + dz * dz) / 300) + (i + j) * 0.05;
  }
  return h;
}
const sum = a => { let s = 0; for (const v of a) s += v; return s; };

test('terrain erosion: 既定OFF・0回で従来同一、状態はPARTIAL/NOT VERIFIED', () => {
  assert.equal(TERRAIN_EROSION_STATUS.implementation, 'PARTIAL');
  assert.equal(TERRAIN_EROSION_STATUS.verified, 'NOT VERIFIED');
  assert.equal(normalizeErosionSettings().iterations, 0);
  const h = hillField();
  const r = erodeHeightfield(h, 65, 65, { iterations: 0, thermalIterations: 0 });
  assert.deepEqual([...r.heights], [...h]);
  assert.equal(r.stats.eroded, 0);
  // TerrainGenerator: erosion 0回指定でも従来チャンクと完全一致
  const base = new TerrainGenerator({ seed: 'x', frequency: 1 / 220 });
  const off = new TerrainGenerator({ seed: 'x', frequency: 1 / 220, erosion: { iterations: 0, thermalIterations: 0 } });
  const a = base.generateChunk(0, 0, { chunkSize: 128, cells: 32 });
  const b = off.generateChunk(0, 0, { chunkSize: 128, cells: 32 });
  assert.deepEqual([...b.heights], [...a.heights]);
  assert.deepEqual([...b.colors], [...a.colors]);
});

test('terrain erosion: 水力浸食は決定的で土砂総量が保存される（系外流出分を除く）', () => {
  const h = hillField();
  const opts = { iterations: 12, thermalIterations: 0, cellSize: 2, seed: 'det' };
  const r1 = erodeHeightfield(h, 65, 65, opts);
  const r2 = erodeHeightfield(h, 65, 65, opts);
  assert.deepEqual([...r1.heights], [...r2.heights], '同じseedで同じ結果');
  const r3 = erodeHeightfield(h, 65, 65, { ...opts, seed: 'other' });
  assert.notDeepEqual([...r3.heights], [...r1.heights], 'seedが違えば結果も違う');
  assert.ok(r1.stats.eroded > 0 && r1.stats.deposited > 0, '削りと堆積の両方が起きる');
  // 保存則: 削った量 = 堆積 + 系外流出、総高さ変化 = -系外流出
  assert.ok(Math.abs(r1.stats.eroded - r1.stats.deposited - r1.stats.exported) < 1e-6,
    `eroded=${r1.stats.eroded} deposited=${r1.stats.deposited} exported=${r1.stats.exported}`);
  assert.ok(Math.abs((sum(r1.heights) - sum(h)) + r1.stats.exported) < 1e-6, '総量保存');
  // 実際に形が変わっている
  let maxDiff = 0;
  for (let k = 0; k < h.length; k++) maxDiff = Math.max(maxDiff, Math.abs(r1.heights[k] - h[k]));
  assert.ok(maxDiff > 0.3, 'maxDiff=' + maxDiff);
  // 1ステップ単体でも保存則
  const h2 = Float64Array.from(h);
  const st = hydraulicErosionStep(h2, 65, 65, { seed: 's', pass: 0 });
  assert.ok(Math.abs(st.eroded - st.deposited - st.exported) < 1e-6);
});

test('terrain erosion: 熱浸食で斜面が安息角へ寄り、総量は保存される', () => {
  const W = 33, H = 9, cell = 1;
  const h = new Float64Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) h[j * W + i] = i < 16 ? 20 : 0; // 垂直な崖
  const before = maxSlopeTan(h, W, H, cell);
  const talus = Math.tan(35 * Math.PI / 180);
  assert.ok(before > talus * 5);
  assert.ok(Math.abs(talusHeightForAngle(35, 2) - talus * 2) < 1e-12);
  const total0 = sum(h);
  let moved = 0;
  for (let n = 0; n < 400; n++) moved += thermalErosionStep(h, W, H, { talusAngleDeg: 35, cellSize: cell });
  const after = maxSlopeTan(h, W, H, cell);
  assert.ok(moved > 0);
  assert.ok(Math.abs(sum(h) - total0) < 1e-9, '熱浸食は総量厳密保存');
  assert.ok(after < before * 0.2, `slope ${before} -> ${after}`);
  assert.ok(after <= talus * 1.35, `安息角 tan=${talus} へ寄る: ${after}`);
});

test('terrain moisture: 谷・窪みは尾根より湿る（D8流量）', () => {
  const W = 41, H = 41;
  const h = new Float64Array(W * H);
  // V字谷: 中央列が低く、南へ下る
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++)
    h[j * W + i] = Math.abs(i - 20) * 1.2 + (H - j) * 0.3;
  const { flow, pits } = computeFlowAccumulation(h, W, H);
  const valley = flow[38 * W + 20], ridge = flow[38 * W + 2];
  assert.ok(valley > ridge * 3, `valley flow=${valley} ridge=${ridge}`);
  assert.equal(pits[40 * W + 20], 1, '谷の出口は窪み（下り先なし）');
  const { moisture } = computeMoisture(h, W, H, { seaLevel: -100 });
  assert.ok(moisture[38 * W + 20] > moisture[38 * W + 2] + 0.2,
    `moisture valley=${moisture[38 * W + 20]} ridge=${moisture[38 * W + 2]}`);
  for (const m of moisture) assert.ok(m >= 0 && m <= 1);
});

test('terrain paint: レイヤー重みは合計1で、高さ・斜度・湿り・向きで変わる', () => {
  const cases = {
    sand: terrainLayerWeights({ height: 0.5, slopeTan: 0.05, moisture: 0.4, normal: [0, 1, 0] }),
    grass: terrainLayerWeights({ height: 12, slopeTan: 0.1, moisture: 0.25, normal: [0, 1, 0.3] }),
    rock: terrainLayerWeights({ height: 12, slopeTan: 1.6, moisture: 0.3, normal: [0.8, 0.5, 0] }),
    snow: terrainLayerWeights({ height: 60, slopeTan: 0.1, moisture: 0.3, normal: [0, 1, -0.2] }),
    dirt: terrainLayerWeights({ height: 12, slopeTan: 0.1, moisture: 0.95, normal: [0, 1, 0] })
  };
  const names = ['grass', 'rock', 'sand', 'snow', 'dirt'];
  for (const [want, w] of Object.entries(cases)) {
    const total = w.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(total - 1) < 1e-9, want + ' 合計1');
    const best = names[w.indexOf(Math.max(...w))];
    assert.equal(best, want, `${want} が最大のはず: ${w}`);
  }
  // 南向き（nz>0）は北向きより雪が残りにくい
  const south = terrainLayerWeights({ height: 45, slopeTan: 0.1, moisture: 0.3, normal: [0, 0.9, 0.44] });
  const north = terrainLayerWeights({ height: 45, slopeTan: 0.1, moisture: 0.3, normal: [0, 0.9, -0.44] });
  assert.ok(south[3] < north[3], '南向きは雪が少ない');
  // 全体塗り: 色・材質ID・重みがそろう
  const h = hillField(33, 33);
  const p = paintHeightfield(h, 33, 33, { cellSize: 4, seaLevel: 0, snowHeight: 22 });
  assert.equal(p.colors.length, 33 * 33 * 3);
  assert.equal(p.materials.length, 33 * 33);
  for (let k = 0; k < 33 * 33; k++) {
    let t = 0; for (let m = 0; m < 5; m++) t += p.weights[k * 5 + m];
    assert.ok(Math.abs(t - 1) < 1e-5);
  }
  // R11詳細サンプルでも色が範囲内
  const pd = paintHeightfield(h, 33, 33, { cellSize: 4, detail: 'preset', seed: 3 });
  for (const c of pd.colors) assert.ok(c >= 0 && c <= 1);
});

test('terrain generator: 浸食+自動塗り分けがチャンクへ接続される', () => {
  const gen = new TerrainGenerator({
    seed: 'x', frequency: 1 / 220,
    erosion: { iterations: 10, thermalIterations: 8 },
    terrainPaint: 'auto'
  });
  const d = gen.generateChunk(0, 0, { chunkSize: 128, cells: 64 });
  assert.ok(d.erosionStats && d.erosionStats.eroded > 0);
  assert.ok(d.moisture && d.moisture.length === 65 * 65);
  assert.ok(d.minY <= d.maxY);
  const geo = ME.buildTerrainGeometry(d, 1);
  assert.ok(geo.vertexCount > 0 && geo.colors);
});

test('vegetation scatter: 決定的で、最小間隔と立地条件を守る', () => {
  const sample = (x, z) => ({
    height: 5 + Math.sin(x * 0.05) * 8 + Math.cos(z * 0.04) * 6,
    slopeTan: Math.abs(Math.cos(x * 0.05)) * 0.5,
    moisture: 0.5 + 0.5 * Math.sin(z * 0.03)
  });
  const opts = {
    width: 120, depth: 120, sample, seed: 'forest', density: 0.03,
    minSpacing: 2.5, minHeight: 2, maxHeight: 14, maxSlopeTan: 0.45
  };
  const a = scatterVegetation(opts);
  const b = scatterVegetation(opts);
  assert.deepEqual(a, b, '同じseedで同じ配置');
  assert.ok(a.length > 50, 'count=' + a.length);
  for (const p of a) {
    assert.ok(p.y >= 2 && p.y <= 14, '森林限界・水際');
    assert.ok(p.slopeTan <= 0.45, '斜度上限');
  }
  for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) {
    const d = Math.hypot(a[i].x - a[j].x, a[i].z - a[j].z);
    assert.ok(d >= 2.5 - 1e-9, `最小間隔 ${d}`);
  }
  const c = scatterVegetation({ ...opts, seed: 'other' });
  assert.notDeepEqual(c.map(p => p.x), a.map(p => p.x), 'seedで変わる');
  assert.equal(scatterVegetation({ ...opts, density: 0 }).length, 0, '密度0で空');
});

test('vegetation scatter: 高さ場入口でも条件を守る', () => {
  const h = hillField(65, 65);
  const list = scatterVegetationOnHeightfield(h, 65, 65, {
    cellSize: 2, seed: 'hf', density: 0.04, minSpacing: 3,
    minHeight: 4, maxHeight: 24, maxSlopeTan: 0.8, seaLevel: 0
  });
  assert.ok(list.length > 20, 'count=' + list.length);
  for (const p of list) assert.ok(p.y >= 4 && p.y <= 24);
});

test('wind: 根元変位0・強さ0で静止・葉は幹より大きく位相がずれる', () => {
  assert.equal(VEGETATION_STATUS.implementation, 'PARTIAL');
  const wind = { windStrength: 0.5, windDirection: [1, 0], windGust: 0.6, windHeight: 6 };
  assert.deepEqual(windDisplacement({ position: [0.3, 0, -0.2], leafWeight: 1, phase: 1, time: 2 }, wind), [0, 0, 0], '根元は厳密に0');
  assert.deepEqual(windDisplacement({ position: [0, 6, 0], leafWeight: 1, phase: 0, time: 1 }, { windStrength: 0 }), [0, 0, 0], '強さ0で従来同一');
  const trunkTop = windDisplacement({ position: [0, 6, 0], leafWeight: 0, phase: 0.5, time: 1.3 }, wind);
  assert.ok(Math.hypot(trunkTop[0], trunkTop[2]) > 0.1, '梢は曲がる');
  const mid = windDisplacement({ position: [0, 3, 0], leafWeight: 0, phase: 0.5, time: 1.3 }, wind);
  assert.ok(Math.hypot(mid[0], mid[2]) < Math.hypot(trunkTop[0], trunkTop[2]), '高さで増える');
  // 葉ウェイトで横成分（位相差）が生まれる
  const leaf = windDisplacement({ position: [0, 6, 0], leafWeight: 1, phase: 0.5, time: 1.3 }, wind);
  assert.ok(Math.abs(leaf[2] - trunkTop[2]) > 0.01, '葉は幹と違う位相で揺れる');
  // 突風で振幅が変わる（時間で最大値が静穏時を超える）
  let maxGust = 0, maxCalm = 0;
  for (let t = 0; t < 40; t += 0.1) {
    const g = windDisplacement({ position: [0, 6, 0], leafWeight: 0, phase: 0, time: t }, { ...wind, windGust: 1 });
    const c = windDisplacement({ position: [0, 6, 0], leafWeight: 0, phase: 0, time: t }, { ...wind, windGust: 0 });
    maxGust = Math.max(maxGust, Math.hypot(g[0], g[2]));
    maxCalm = Math.max(maxCalm, Math.hypot(c[0], c[2]));
  }
  assert.ok(maxGust > maxCalm * 1.2, `gust ${maxGust} calm ${maxCalm}`);
  // 正規化: 方向は単位化、既定はOFF
  assert.equal(normalizeWindSettings().windStrength, 0);
  assert.deepEqual(normalizeWindSettings({ windDirection: [3, 4] }).windDirection, [0.6, 0.8]);
});

test('wind material/shader: 既定では出ず、強さ>0でだけWINDが生成される', () => {
  const m = new Material();
  assert.equal(m.windStrength, 0);
  applyWindToMaterial(m, { windStrength: 0.7, windGust: 0.5 });
  assert.equal(m.windStrength, 0.7);
  assert.equal(m.clone().windStrength, 0.7);
  assert.ok(!vertexSource({}).includes('u_wind'), '既定シェーダに風なし');
  assert.ok(!vertexSource({ INSTANCED: true }).includes('u_wind'));
  const vs = vertexSource({ WIND: true, INSTANCED: true });
  assert.ok(vs.includes('uniform vec4 u_wind;'));
  assert.ok(vs.includes('a_icolor.w'), 'インスタンス位相を使う');
  assert.ok(vertexSource({ WIND: true, DEPTH_ONLY: true, INSTANCED: true }).includes('u_wind'),
    '影（深度）でも変位する');
  assert.ok(!fragmentSource({ WIND: true }).includes('u_wind'), 'フラグメントには出ない');
  const renderer = readFileSync(new URL('../../src/renderer.js', import.meta.url), 'utf8');
  assert.ok(renderer.includes("from './vegetation.js'"));
  assert.ok(renderer.includes('WIND:'));
  assert.ok(renderer.includes("gu.uniform4f(L('u_wind')"));
});

test('vegetation geometry/instances: 葉ウェイトuvと配置の流し込み', () => {
  const geo = makeVegetationGeometry({ height: 6 });
  assert.ok(geo.vertexCount > 50);
  let leafVerts = 0, trunkVerts = 0, maxY = 0, minY = Infinity;
  for (let i = 0; i < geo.vertexCount; i++) {
    if (geo.uvs[i * 2] > 0.5) leafVerts++; else trunkVerts++;
    maxY = Math.max(maxY, geo.positions[i * 3 + 1]);
    minY = Math.min(minY, geo.positions[i * 3 + 1]);
  }
  assert.ok(leafVerts > 0 && trunkVerts > 0);
  assert.equal(minY, 0, '根元は y=0');
  assert.ok(Math.abs(maxY - 6) < 1e-6);
  const placements = scatterVegetation({
    width: 60, depth: 60, seed: 'inst', density: 0.05, minSpacing: 2,
    sample: () => ({ height: 1, slopeTan: 0, moisture: 0.6 })
  });
  const mat = new Material({ vertexColors: true, windStrength: 0.4 });
  const im = new InstancedMesh(geo, mat, { capacity: Math.max(1, placements.length) });
  applyVegetationInstances(im, placements);
  assert.equal(im.count, placements.length);
  assert.ok(Math.abs(im.colors[3] - placements[0].phase) < 1e-6, '位相が colors.w へ');
});

test('terrain/vegetation: index.js から公開されている', () => {
  for (const name of ['erodeHeightfield', 'paintHeightfield', 'terrainLayerWeights',
    'computeMoisture', 'scatterVegetation', 'windDisplacement',
    'makeVegetationGeometry', 'applyWindToMaterial', 'TERRAIN_EROSION_STATUS', 'VEGETATION_STATUS'])
    assert.ok(ME[name] !== undefined, name);
  assert.equal(typeof ME.default.erodeHeightfield, 'function');
  assert.equal(typeof ME.default.scatterVegetation, 'function');
});
