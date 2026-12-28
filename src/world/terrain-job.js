/*
 * 地形 1 チャンクぶんの「生成 + 全 LOD のメッシュ配列」を作る純関数（1.5）。
 * Worker とメインスレッド（フォールバック）が同じ関数を使うので、結果は必ずビット単位で一致する（同じ seed → 同じ地形）。
 */
import { TerrainGenerator, TerrainChunkData, buildTerrainArrays } from './terrain.js';

const tnow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * @param {TerrainGenerator} gen
 * @param {{cx:number, cz:number, chunkSize:number, cells:number, steps:Array<number>, meshLods:(boolean|undefined), geomorph:(boolean|undefined)}} job
 * @returns {{data:TerrainChunkData, lods:Array<(object|null)>, genMs:number, meshMs:number}}
 */
export function runTerrainJob(gen, job) {
  const g0 = tnow(), data = gen.generateChunk(job.cx, job.cz, { chunkSize: job.chunkSize, cells: job.cells }), g1 = tnow();
  const lods = [];
  if (job.meshLods !== false) for (let l = 0; l < job.steps.length; l++) lods.push(buildTerrainArrays(data, job.steps[l], { morphStep: job.geomorph !== false ? job.steps[l + 1] || 0 : 0 }));
  return { data, lods, genMs: g1 - g0, meshMs: tnow() - g1 };
}

/** 結果を postMessage 用に変換（Transferable の ArrayBuffer 一覧つき）。 */
export function packJobResult(id, r) {
  const d = r.data, buffers = [], put = a => { if (a && buffers.indexOf(a.buffer) < 0) buffers.push(a.buffer); return a; };
  const msg = { type: 'result', id, cx: d.cx, cz: d.cz, chunkSize: d.chunkSize, cells: d.cells, genMs: r.genMs, meshMs: r.meshMs, minY: d.minY, maxY: d.maxY,
    heights: put(d.heights), normals: put(d.normals), colors: put(d.colors), materials: put(d.materials), trees: put(d.trees), rocks: put(d.rocks),
    lods: r.lods.map(m => ({ positions: put(m.positions), normals: put(m.normals), colors: put(m.colors), uvs: put(m.uvs), indices: put(m.indices), morph: put(m.morph) })) };
  return { msg, buffers };
}

/** packJobResult の逆（メインスレッド側）。 */
export function unpackJobResult(m) {
  const data = TerrainChunkData.fromArrays(m.cx, m.cz, m.chunkSize, m.cells, m);
  return { data, lods: m.lods, genMs: m.genMs, meshMs: m.meshMs };
}
