/*
 * PLY（Polygon File Format）読み込み。ASCII / binary_little_endian / binary_big_endian に対応。
 * vertex プロパティ: x,y,z（必須）, nx,ny,nz, u/s,v/t, red,green,blue[,alpha]（任意・順序自由）
 * face プロパティ: list <count type> <index type> vertex_indices（三角形以外は扇状に三角形化）
 * parsePLY(data) → { name, positions, normals, uvs, colors, indices }
 */
import { MassiveEngineError } from '../util.js';

const TYPES = {
  char: ['getInt8', 1], int8: ['getInt8', 1], uchar: ['getUint8', 1], uint8: ['getUint8', 1],
  short: ['getInt16', 2], int16: ['getInt16', 2], ushort: ['getUint16', 2], uint16: ['getUint16', 2],
  int: ['getInt32', 4], int32: ['getInt32', 4], uint: ['getUint32', 4], uint32: ['getUint32', 4],
  float: ['getFloat32', 4], float32: ['getFloat32', 4], double: ['getFloat64', 8], float64: ['getFloat64', 8]
};

function bytesOf(data) {
  if (data instanceof Uint8Array) return data;
  if (typeof data === 'string') return new TextEncoder().encode(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new MassiveEngineError('PLY: string / ArrayBuffer / TypedArray が必要です。', 'E_PLY');
}

export function parsePLY(data, { name = '' } = {}) {
  const bytes = bytesOf(data);
  const headerEnd = (() => {
    const s = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 1 << 20)));
    const i = s.search(/end_header\r?\n/); if (i < 0) throw new MassiveEngineError('PLY: end_header が見つかりません。', 'E_PLY');
    return i + s.slice(i).match(/^end_header\r?\n/)[0].length;
  })();
  const header = new TextDecoder().decode(bytes.subarray(0, headerEnd)).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (header[0] !== 'ply') throw new MassiveEngineError('PLY: 先頭が ply ではありません。', 'E_PLY');
  let format = '', elements = [], cur = null;
  for (const line of header.slice(1)) {
    const p = line.split(/\s+/);
    if (p[0] === 'format') format = p[1];
    else if (p[0] === 'element') { cur = { name: p[1], count: +p[2], props: [] }; elements.push(cur); }
    else if (p[0] === 'property' && cur) {
      if (p[1] === 'list') cur.props.push({ list: true, countType: p[2], type: p[3], name: p[4] });
      else cur.props.push({ list: false, type: p[1], name: p[2] });
    }
  }
  if (format !== 'ascii' && format !== 'binary_little_endian' && format !== 'binary_big_endian') throw new MassiveEngineError('PLY: 未対応の format: ' + format, 'E_PLY');
  const le = format !== 'binary_big_endian';
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = headerEnd;
  const readScalar = (type) => {
    const t = TYPES[type]; if (!t) throw new MassiveEngineError('PLY: 未知の型: ' + type, 'E_PLY');
    const v = dv[t[0]](offset, le); offset += t[1]; return v;
  };
  const text = format === 'ascii' ? new TextDecoder().decode(bytes.subarray(headerEnd)) : null;
  const tokens = text === null ? null : text.split(/\s+/).filter(Boolean);
  let ti = 0;
  const readAscii = () => Number(tokens[ti++]), readNext = type => format === 'ascii' ? readAscii() : readScalar(type);

  const out = { name, positions: [], normals: [], uvs: [], colors: [], indices: [] };
  for (const el of elements) {
    for (let k = 0; k < el.count; k++) {
      const vals = {};
      for (const prop of el.props) {
        if (prop.list) { const n = readNext(prop.countType), a = []; for (let i = 0; i < n; i++) a.push(readNext(prop.type)); vals[prop.name] = a; }
        else vals[prop.name] = readNext(prop.type);
      }
      if (el.name === 'vertex') {
        if (!('x' in vals && 'y' in vals && 'z' in vals)) throw new MassiveEngineError('PLY: vertex に x/y/z が必要です。', 'E_PLY');
        out.positions.push(vals.x, vals.y, vals.z);
        out.normals.push(vals.nx === undefined ? 0 : vals.nx, vals.ny === undefined ? 0 : vals.ny, vals.nz === undefined ? 0 : vals.nz);
        out.uvs.push(vals.u !== undefined ? vals.u : (vals.s !== undefined ? vals.s : 0), vals.v !== undefined ? vals.v : (vals.t !== undefined ? vals.t : 0));
        out.colors.push(vals.red === undefined ? 1 : vals.red / 255, vals.green === undefined ? 1 : vals.green / 255, vals.blue === undefined ? 1 : vals.blue / 255);
      } else if (el.name === 'face') {
        const f = vals.vertex_indices || vals.vertex_index;
        if (!f || f.length < 3) continue;
        for (let i = 1; i + 1 < f.length; i++) out.indices.push(f[0], f[i], f[i + 1]);
      }
    }
  }
  if (!out.positions.length) throw new MassiveEngineError('PLY: 頂点がありません。', 'E_PLY');
  const vc = out.positions.length / 3;
  for (const i of out.indices) if (i < 0 || i >= vc) throw new MassiveEngineError('PLY: 面のインデックスが範囲外: ' + i, 'E_PLY');
  const hasN = out.normals.some(v => v !== 0), hasUV = out.uvs.some(v => v !== 0), hasC = out.colors.some(v => v !== 1);
  return { name, positions: out.positions, indices: out.indices.length ? out.indices : null, normals: hasN ? out.normals : null, uvs: hasUV ? out.uvs : null, colors: hasC ? out.colors : null };
}
