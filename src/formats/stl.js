/*
 * STL（ASCII / バイナリ）の読み書き。
 * parseSTL(data) は Geometry のコンストラクタへそのまま渡せるデータを返す。
 * 既定は非インデックス（面ごとの法線を保つ）。weld:true で完全一致する頂点をまとめる。
 */
import { MassiveEngineError } from '../util.js';

function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return null;
}
const decode = (bytes, s = 0, e = bytes.length) => new TextDecoder().decode(bytes.subarray(s, e));

/** バイナリ STL か（84 + 50*三角形数 が長さと一致するか）。 */
export function isBinarySTL(data) {
  if (typeof data === 'string') return false;
  const b = toBytes(data); if (!b || b.byteLength < 84) return false;
  const n = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(80, true);
  return 84 + n * 50 === b.byteLength;
}

/**
 * @param {string|ArrayBuffer|Uint8Array} data
 * @param {{name?:string, weld?:boolean}} opts
 * @returns {{name:string, positions:number[], normals:number[], indices:number[]|null}}
 */
export function parseSTL(data, { name = '', weld = false } = {}) {
  const bytes = typeof data === 'string' ? null : toBytes(data);
  const binary = bytes ? isBinarySTL(bytes) : false;
  const pos = [], nor = [];
  if (binary) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), n = dv.getUint32(80, true);
    for (let t = 0; t < n; t++) {
      const o = 84 + t * 50;
      const nx = dv.getFloat32(o, true), ny = dv.getFloat32(o + 4, true), nz = dv.getFloat32(o + 8, true);
      for (let v = 0; v < 3; v++) { const p = o + 12 + v * 12; pos.push(dv.getFloat32(p, true), dv.getFloat32(p + 4, true), dv.getFloat32(p + 8, true)); nor.push(nx, ny, nz); }
    }
  } else {
    const text = typeof data === 'string' ? data : decode(bytes);
    const lines = text.split(/\r?\n/);
    let fn = [0, 0, 0];
    for (const raw of lines) {
      const l = raw.trim(); if (!l) continue;
      const p = l.split(/\s+/);
      if (p[0] === 'facet' && p[1] === 'normal') fn = [+p[2] || 0, +p[3] || 0, +p[4] || 0];
      else if (p[0] === 'vertex') { pos.push(+p[1], +p[2], +p[3]); nor.push(fn[0], fn[1], fn[2]); }
      else if (p[0] !== 'solid' && p[0] !== 'endsolid' && p[0] !== 'outer' && p[0] !== 'endloop' && p[0] !== 'endfacet') throw new MassiveEngineError('STL: 未知の行: ' + l.slice(0, 60), 'E_STL');
    }
  }
  if (!pos.length || pos.length % 9) throw new MassiveEngineError('STL: 三角形が見つかりません。', 'E_STL');
  for (let i = 0; i < pos.length; i++) if (!Number.isFinite(pos[i])) throw new MassiveEngineError('STL: 非有限の座標。', 'E_STL');
  if (!weld) return { name, positions: pos, normals: nor, indices: null };
  // 位置+法線が完全一致する頂点をまとめる（面の平坦な見た目を保つ）
  const map = new Map(), P = [], N = [], idx = [];
  for (let i = 0; i < pos.length; i += 3) {
    const key = pos[i] + ',' + pos[i + 1] + ',' + pos[i + 2] + '|' + nor[i] + ',' + nor[i + 1] + ',' + nor[i + 2];
    let id = map.get(key); if (id === undefined) { id = P.length / 3; map.set(key, id); P.push(pos[i], pos[i + 1], pos[i + 2]); N.push(nor[i], nor[i + 1], nor[i + 2]); }
    idx.push(id);
  }
  return { name, positions: P, normals: N, indices: idx };
}

/** Geometry → STL。binary:true なら ArrayBuffer、false なら ASCII 文字列。 */
export function exportSTL(geometry, { binary = true, name = 'massive' } = {}) {
  const p = geometry.positions, n = geometry.normals, ind = geometry.indices, tri = geometry.triangleCount;
  const norm = t => {
    const a = (ind ? ind[t * 3] : t * 3) * 3, b = (ind ? ind[t * 3 + 1] : t * 3 + 1) * 3, c = (ind ? ind[t * 3 + 2] : t * 3 + 2) * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz) || 1; return [nx / l, ny / l, nz / l];
  };
  if (!binary) {
    const out = ['solid ' + name];
    for (let t = 0; t < tri; t++) {
      const [nx, ny, nz] = n ? [n[(ind ? ind[t * 3] : t * 3) * 3], n[(ind ? ind[t * 3] : t * 3) * 3 + 1], n[(ind ? ind[t * 3] : t * 3) * 3 + 2]] : norm(t);
      out.push(`  facet normal ${nx} ${ny} ${nz}`, '    outer loop');
      for (let v = 0; v < 3; v++) { const i = (ind ? ind[t * 3 + v] : t * 3 + v) * 3; out.push(`      vertex ${p[i]} ${p[i + 1]} ${p[i + 2]}`); }
      out.push('    endloop', '  endfacet');
    }
    out.push('endsolid ' + name); return out.join('\n');
  }
  const buf = new ArrayBuffer(84 + tri * 50), dv = new DataView(buf);
  const head = new TextEncoder().encode('MASSIVE ENGINE STL ' + name); new Uint8Array(buf, 0, 80).set(head.subarray(0, 80));
  dv.setUint32(80, tri, true);
  for (let t = 0; t < tri; t++) {
    const o = 84 + t * 50;
    const nv = n ? [n[(ind ? ind[t * 3] : t * 3) * 3], n[(ind ? ind[t * 3] : t * 3) * 3 + 1], n[(ind ? ind[t * 3] : t * 3) * 3 + 2]] : norm(t);
    dv.setFloat32(o, nv[0], true); dv.setFloat32(o + 4, nv[1], true); dv.setFloat32(o + 8, nv[2], true);
    for (let v = 0; v < 3; v++) { const i = (ind ? ind[t * 3 + v] : t * 3 + v) * 3, q = o + 12 + v * 12; dv.setFloat32(q, p[i], true); dv.setFloat32(q + 4, p[i + 1], true); dv.setFloat32(q + 8, p[i + 2], true); }
  }
  return buf;
}
