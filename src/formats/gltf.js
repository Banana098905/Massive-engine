/*
 * glTF 2.0 / GLB 読み込み（メッシュ部分集合）。
 *
 *   const doc = parseGLTF(json, bin, { buffers: [arrayBuffer], applyTransforms: true });
 *   // doc.meshes: [{ name, node, nodeName, matrix, primitives: [{ geometry:{positions,normals,uvs,colors,indices}, material, mode }] }]
 *   // doc.materials は glTF の生 JSON。gltfMaterialToOptions() で Material の設定へ概算変換できる。
 *
 * 対応: GLB コンテナ / buffer・bufferView・accessor（byteStride・normalized 含む）/ POSITION・NORMAL・TEXCOORD_0・COLOR_0 /
 *       indices / TRIANGLES・TRIANGLE_STRIP・TRIANGLE_FAN / ノード階層の TRS・matrix 変換。
 * 未対応: sparse accessor、アニメーション、スキニング、モーフ、PBR テクスチャ、KHR 拡張（明示的にエラーまたは無視）。
 */
import { MassiveEngineError } from '../util.js';
import { mat4, vec3 } from '../math.js';

const COMPONENTS = {
  5120: { get: 'getInt8', size: 1, array: Int8Array, norm: v => Math.max(v / 127, -1) },
  5121: { get: 'getUint8', size: 1, array: Uint8Array, norm: v => v / 255 },
  5122: { get: 'getInt16', size: 2, array: Int16Array, norm: v => Math.max(v / 32767, -1) },
  5123: { get: 'getUint16', size: 2, array: Uint16Array, norm: v => v / 65535 },
  5125: { get: 'getUint32', size: 4, array: Uint32Array, norm: v => v / 4294967295 },
  5126: { get: 'getFloat32', size: 4, array: Float32Array, norm: v => v }
};
const TYPE_COMPS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new MassiveEngineError('glTF: ArrayBuffer / TypedArray が必要です。', 'E_GLTF');
}

/** GLB コンテナを { json, bin } に分解する。 */
export function parseGLB(data) {
  const bytes = toBytes(data), dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 12) throw new MassiveEngineError('GLB: データが短すぎます。', 'E_GLB');
  if (dv.getUint32(0, true) !== 0x46546C67) throw new MassiveEngineError('GLB: マジックが glTF ではありません。', 'E_GLB');
  const version = dv.getUint32(4, true), length = dv.getUint32(8, true);
  if (version !== 2) throw new MassiveEngineError('GLB: バージョン 2 のみ対応（実際 ' + version + '）', 'E_GLB');
  let offset = 12, json = null, bin = null;
  while (offset + 8 <= Math.min(length, bytes.byteLength)) {
    const len = dv.getUint32(offset, true), type = dv.getUint32(offset + 4, true), chunk = bytes.subarray(offset + 8, offset + 8 + len);
    if (type === 0x4E4F534A) { try { json = JSON.parse(new TextDecoder().decode(chunk)); } catch (e) { throw new MassiveEngineError('GLB: JSON チャンクが不正: ' + e.message, 'E_GLB', e); } }
    else if (type === 0x004E4942) bin = chunk;
    offset += 8 + len;
    if (offset % 4) offset += 4 - (offset % 4);
  }
  if (!json) throw new MassiveEngineError('GLB: JSON チャンクがありません。', 'E_GLB');
  return { json, bin };
}

function readAccessor(json, buffers, index) {
  const acc = json.accessors && json.accessors[index];
  if (!acc) throw new MassiveEngineError('glTF: accessor ' + index + ' がありません。', 'E_GLTF');
  if (acc.sparse) throw new MassiveEngineError('glTF: sparse accessor は未対応です（accessor ' + index + '）', 'E_GLTF_UNSUPPORTED');
  const comp = COMPONENTS[acc.componentType], comps = TYPE_COMPS[acc.type];
  if (!comp || !comps) throw new MassiveEngineError('glTF: 未知の accessor 形式 ' + acc.componentType + '/' + acc.type, 'E_GLTF');
  const out = new (acc.normalized ? Float32Array : comp.array)(acc.count * comps);
  if (acc.bufferView === undefined) return out; // すべて 0
  const bv = json.bufferViews[acc.bufferView];
  const buf = buffers[bv.buffer];
  if (!buf) throw new MassiveEngineError('glTF: buffer ' + bv.buffer + ' を解決できません。', 'E_GLTF');
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const base = (bv.byteOffset || 0) + (acc.byteOffset || 0), stride = bv.byteStride || comps * comp.size;
  for (let i = 0; i < acc.count; i++) for (let c = 0; c < comps; c++) {
    const off = base + i * stride + c * comp.size;
    if (off + comp.size > dv.byteLength) throw new MassiveEngineError('glTF: accessor がバッファ範囲を超えています。', 'E_GLTF');
    let v = dv[comp.get](off, true); if (acc.normalized) v = comp.norm(v);
    out[i * comps + c] = v;
  }
  return out;
}

function resolveBuffers(json, bin, extra) {
  return (json.buffers || []).map((b, i) => {
    if (extra) {
      const x = Array.isArray(extra) ? extra[i] : extra[b.uri];
      if (x) return toBytes(x);
    }
    if (!b.uri) return bin ? toBytes(bin) : null;
    if (b.uri.startsWith('data:')) {
      const comma = b.uri.indexOf(','); if (comma < 0) return null;
      const meta = b.uri.slice(0, comma), payload = b.uri.slice(comma + 1);
      if (/;base64/.test(meta)) {
        const s = typeof atob === 'function' ? atob(payload) : Buffer.from(payload, 'base64').toString('binary');
        const out = new Uint8Array(s.length); for (let k = 0; k < s.length; k++) out[k] = s.charCodeAt(k); return out;
      }
      return new TextEncoder().encode(decodeURIComponent(payload));
    }
    return null; // 外部 URI は buffers オプションで渡す
  });
}

function nodeLocalMatrix(n) {
  const m = mat4.create();
  if (Array.isArray(n.matrix) && n.matrix.length === 16) return Float64Array.from(n.matrix);
  const t = n.translation || [0, 0, 0], r = n.rotation || [0, 0, 0, 1], s = n.scale || [1, 1, 1];
  return mat4.compose(m, t, r, s);
}

function toTriangles(mode, count, indices) {
  const src = indices || null;
  const at = i => (src ? src[i] : i);
  if (mode === 4) { const out = new Uint32Array(src ? src.length : count); for (let i = 0; i < out.length; i++) out[i] = at(i); return out; }
  if (mode === 5) { const out = []; for (let i = 0; i + 2 < count; i++) { if (i % 2 === 0) out.push(at(i), at(i + 1), at(i + 2)); else out.push(at(i + 1), at(i), at(i + 2)); } return Uint32Array.from(out); }
  if (mode === 6) { const out = []; for (let i = 1; i + 1 < count; i++) out.push(at(0), at(i), at(i + 1)); return Uint32Array.from(out); }
  throw new MassiveEngineError('glTF: 未対応の primitive mode ' + mode + '（点・線は未対応）', 'E_GLTF_UNSUPPORTED');
}

/**
 * glTF JSON（と GLB の BIN チャンク）からメッシュを展開する。
 * @param {object|string} json
 * @param {Uint8Array|ArrayBuffer|null} bin
 * @param {{buffers?: (ArrayBuffer|Uint8Array)[]|Object<string,ArrayBuffer|Uint8Array>, applyTransforms?: boolean, scene?: number}} opts
 */
export function parseGLTF(json, bin = null, { buffers: extraBuffers = null, applyTransforms = true, scene: sceneOverride = null } = {}) {
  if (typeof json === 'string') json = JSON.parse(json);
  if (!json || json.asset === undefined || !String(json.asset.version || '').startsWith('2')) throw new MassiveEngineError('glTF: asset.version 2.x が必要です。', 'E_GLTF');
  const buffers = resolveBuffers(json, bin, extraBuffers);
  const nodes = json.nodes || [];
  const sceneIndex = sceneOverride !== null ? sceneOverride : (json.scene === undefined ? 0 : json.scene);
  const scene = (json.scenes || [])[sceneIndex] || null;
  const roots = scene && scene.nodes ? scene.nodes.slice() : nodes.map((_, i) => i).filter(i => !nodes.some(n => (n.children || []).includes(i)));
  const outNodes = [], meshes = [];
  const nrmMat = new Float64Array(9), inv = mat4.create();
  const walk = (index, parentMatrix) => {
    const n = nodes[index]; if (!n) return;
    const local = nodeLocalMatrix(n), world = mat4.create();
    if (parentMatrix) mat4.multiply(world, parentMatrix, local); else mat4.copy(world, local);
    outNodes.push({ index, name: n.name || '', parent: null, matrix: Array.from(world), mesh: n.mesh === undefined ? null : n.mesh });
    if (n.mesh !== undefined) {
      const mesh = (json.meshes || [])[n.mesh]; if (!mesh) throw new MassiveEngineError('glTF: mesh ' + n.mesh + ' がありません。', 'E_GLTF');
      const prims = [];
      for (const prim of mesh.primitives || []) {
        const A = prim.attributes || {};
        if (A.POSITION === undefined) throw new MassiveEngineError('glTF: POSITION のない primitive は未対応です。', 'E_GLTF');
        const pos = readAccessor(json, buffers, A.POSITION);
        const nor = A.NORMAL !== undefined ? readAccessor(json, buffers, A.NORMAL) : null;
        const uv = A.TEXCOORD_0 !== undefined ? readAccessor(json, buffers, A.TEXCOORD_0) : null;
        let col = null;
        if (A.COLOR_0 !== undefined) {
          const c = readAccessor(json, buffers, A.COLOR_0), comps = c.length / (pos.length / 3);
          col = new Float32Array(pos.length);
          for (let v = 0; v < pos.length / 3; v++) { col[v * 3] = c[v * comps]; col[v * 3 + 1] = c[v * comps + 1]; col[v * 3 + 2] = c[v * comps + 2]; }
        }
        const idxAcc = prim.indices !== undefined ? readAccessor(json, buffers, prim.indices) : null;
        const count = idxAcc ? idxAcc.length : pos.length / 3;
        const indices = toTriangles(prim.mode === undefined ? 4 : prim.mode, count, idxAcc);
        if (applyTransforms) {
          const P = new Float64Array(3);
          for (let i = 0; i < pos.length; i += 3) { P[0] = pos[i]; P[1] = pos[i + 1]; P[2] = pos[i + 2]; vec3.transformMat4(P, P, world); pos[i] = P[0]; pos[i + 1] = P[1]; pos[i + 2] = P[2]; }
          if (nor) {
            if (mat4.invert(inv, world)) { mat4.normalMatrix(nrmMat, world); for (let i = 0; i < nor.length; i += 3) { const x = nor[i], y = nor[i + 1], z = nor[i + 2]; const a = nrmMat[0] * x + nrmMat[3] * y + nrmMat[6] * z, b = nrmMat[1] * x + nrmMat[4] * y + nrmMat[7] * z, c = nrmMat[2] * x + nrmMat[5] * y + nrmMat[8] * z, l = Math.hypot(a, b, c) || 1; nor[i] = a / l; nor[i + 1] = b / l; nor[i + 2] = c / l; } }
          }
        }
        prims.push({ geometry: { positions: Array.from(pos), normals: nor ? Array.from(nor) : null, uvs: uv ? Array.from(uv) : null, colors: col ? Array.from(col) : null, indices: Array.from(indices) }, material: prim.material === undefined ? null : prim.material, mode: prim.mode === undefined ? 4 : prim.mode, attributes: Object.keys(A) });
      }
      meshes.push({ name: mesh.name || n.name || 'mesh-' + n.mesh, node: index, nodeName: n.name || '', matrix: Array.from(world), primitives: prims });
    }
    for (const c of n.children || []) walk(c, world);
  };
  for (const r of roots) walk(r, null);
  return { json, scene: sceneIndex, scenes: json.scenes || [], nodes: outNodes, meshes, materials: json.materials || [], animations: json.animations || [], skins: json.skins || [] };
}

const hex = c => '#' + [c[0], c[1], c[2]].map(v => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('');

/** glTF マテリアル → MASSIVE の Material 設定（PBR の概算。color/opacity/emissive/doubleSided のみ）。 */
export function gltfMaterialToOptions(m = {}) {
  const pbr = m.pbrMetallicRoughness || {}, base = pbr.baseColorFactor || [1, 1, 1, 1], em = m.emissiveFactor || [0, 0, 0];
  const o = { color: hex(base), opacity: base[3] === undefined ? 1 : base[3], transparent: (base[3] !== undefined && base[3] < 1) || m.alphaMode === 'BLEND', doubleSided: !!m.doubleSided };
  if (em.some(v => v > 0)) o.emissive = hex(em);
  return o;
}
