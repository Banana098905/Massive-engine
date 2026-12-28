/*
 * glTF 2.0 / GLB 読み込み（メッシュ + テクスチャ参照 + ノードアニメーション）。
 *
 *   const doc = parseGLTF(json, bin, { buffers: [arrayBuffer], applyTransforms: true });
 *   // doc.meshes: [{ name, node, nodeName, matrix, primitives: [{ geometry, material, mode }] }]
 *   // doc.images / doc.textures / doc.samplers: 埋め込み（bufferView / data URI）と外部 URI の参照
 *   // doc.animationClips: ノード TRS のキー列。GLTFAnimationPlayer で再生できる。
 *   // doc.warnings: 明示的にスキップした未対応項目
 *   gltfMaterialToOptions(doc.materials[0], { pbr: true, textureResolver: i => textures[i] });
 *
 * 対応: GLB コンテナ / buffer・bufferView・accessor（byteStride・normalized 含む）/ POSITION・NORMAL・TEXCOORD_0・COLOR_0 /
 *       indices / TRIANGLES・TRIANGLE_STRIP・TRIANGLE_FAN / ノード階層の TRS・matrix 変換 /
 *       JOINTS_0・WEIGHTS_0 / skin / ノードアニメーション（translation・rotation・scale）/ 画像参照（PNG/JPEG のバイト列）。
 * 未対応（明示的にエラーまたは警告）: sparse accessor、モーフターゲット、KHR 拡張（必須はエラー・任意は警告）、
 *       Draco / KTX2 / meshopt 圧縮。
 */
import { MassiveEngineError } from '../util.js';
import { mat4, vec3 } from '../math.js';
import { Bone, Skeleton } from '../skeleton.js';
import { Animator, AnimationClip } from '../animation.js';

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
  const warnings = [];
  const requiredExt = json.extensionsRequired || [];
  if (requiredExt.length) throw new MassiveEngineError('glTF: 必須拡張は未対応です: ' + requiredExt.join(', '), 'E_GLTF_UNSUPPORTED');
  const usedExt = json.extensionsUsed || [];
  if (usedExt.length) warnings.push('extensionsUsed を無視しました（見た目が変わる可能性）: ' + usedExt.join(', '));
  const buffers = resolveBuffers(json, bin, extraBuffers);
  const nodes = json.nodes || [];
  const sceneIndex = sceneOverride !== null ? sceneOverride : (json.scene === undefined ? 0 : json.scene);
  const scene = (json.scenes || [])[sceneIndex] || null;
  const roots = scene && scene.nodes ? scene.nodes.slice() : nodes.map((_, i) => i).filter(i => !nodes.some(n => (n.children || []).includes(i)));
  const outNodes = [], meshes = [];
  const nrmMat = new Float64Array(9), inv = mat4.create();
  const walk = (index, parentMatrix, parentIndex = null) => {
    const n = nodes[index]; if (!n) return;
    const local = nodeLocalMatrix(n), world = mat4.create();
    if (parentMatrix) mat4.multiply(world, parentMatrix, local); else mat4.copy(world, local);
    outNodes.push({ index, name: n.name || '', parent: parentIndex, matrix: Array.from(world), localMatrix: Array.from(local), mesh: n.mesh === undefined ? null : n.mesh, skin: n.skin === undefined ? null : n.skin });
    if (n.mesh !== undefined) {
      const mesh = (json.meshes || [])[n.mesh]; if (!mesh) throw new MassiveEngineError('glTF: mesh ' + n.mesh + ' がありません。', 'E_GLTF');
      const prims = [];
      for (const prim of mesh.primitives || []) {
        const A = prim.attributes || {};
        if (prim.extensions && prim.extensions.KHR_draco_mesh_compression) throw new MassiveEngineError('glTF: KHR_draco_mesh_compression は未対応です（mesh ' + n.mesh + '）', 'E_GLTF_UNSUPPORTED');
        if (prim.targets && prim.targets.length) warnings.push('モーフターゲットをスキップしました（mesh ' + n.mesh + ' primitive）');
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
        // P3-D: スキニング属性（あればそのまま保持。Skeleton.bindMesh へ渡せる）
        const joints = A.JOINTS_0 !== undefined ? Uint32Array.from(readAccessor(json, buffers, A.JOINTS_0)) : null;
        const weights = A.WEIGHTS_0 !== undefined ? Float32Array.from(readAccessor(json, buffers, A.WEIGHTS_0)) : null;
        if (applyTransforms) {
          const P = new Float64Array(3);
          for (let i = 0; i < pos.length; i += 3) { P[0] = pos[i]; P[1] = pos[i + 1]; P[2] = pos[i + 2]; vec3.transformMat4(P, P, world); pos[i] = P[0]; pos[i + 1] = P[1]; pos[i + 2] = P[2]; }
          if (nor) {
            if (mat4.invert(inv, world)) { mat4.normalMatrix(nrmMat, world); for (let i = 0; i < nor.length; i += 3) { const x = nor[i], y = nor[i + 1], z = nor[i + 2]; const a = nrmMat[0] * x + nrmMat[3] * y + nrmMat[6] * z, b = nrmMat[1] * x + nrmMat[4] * y + nrmMat[7] * z, c = nrmMat[2] * x + nrmMat[5] * y + nrmMat[8] * z, l = Math.hypot(a, b, c) || 1; nor[i] = a / l; nor[i + 1] = b / l; nor[i + 2] = c / l; } }
          }
        }
        prims.push({ geometry: { positions: Array.from(pos), normals: nor ? Array.from(nor) : null, uvs: uv ? Array.from(uv) : null, colors: col ? Array.from(col) : null, indices: Array.from(indices) }, joints, weights, material: prim.material === undefined ? null : prim.material, mode: prim.mode === undefined ? 4 : prim.mode, attributes: Object.keys(A) });
      }
      meshes.push({ name: mesh.name || n.name || 'mesh-' + n.mesh, node: index, nodeName: n.name || '', matrix: Array.from(world), skin: n.skin === undefined ? null : n.skin, primitives: prims });
    }
    for (const c of n.children || []) walk(c, world, index);
  };
  for (const r of roots) walk(r, null);
  const skinDefinitions = (json.skins || []).map((s, i) => ({
    index: i,
    name: s.name || 'skin-' + i,
    joints: (s.joints || []).slice(),
    skeleton: s.skeleton === undefined ? null : s.skeleton,
    inverseBindMatrices: s.inverseBindMatrices === undefined ? null : Float32Array.from(readAccessor(json, buffers, s.inverseBindMatrices))
  }));
  // P3-E: glTF animation channel → SkeletalAnimator の clip 形式（STEP / LINEAR / CUBICSPLINE の値を近似）
  const animationClips = [];
  for (let ai = 0; ai < (json.animations || []).length; ai++) {
    const anim = json.animations[ai], byNode = new Map();
    let duration = 0;
    for (const ch of anim.channels || []) {
      const sampler = anim.samplers && anim.samplers[ch.sampler];
      const target = ch.target || {};
      if (!sampler || target.node === undefined || !['translation', 'rotation', 'scale'].includes(target.path)) continue;
      const times = readAccessor(json, buffers, sampler.input);
      const values = readAccessor(json, buffers, sampler.output);
      const comps = target.path === 'rotation' ? 4 : 3;
      const interp = sampler.interpolation || 'LINEAR';
      const keys = [];
      for (let k = 0; k < times.length; k++) {
        // CUBICSPLINE は [inTangent, value, outTangent] の 3 要素/キー。中央の value だけ使う。
        const base = interp === 'CUBICSPLINE' ? (k * 3 + 1) * comps : k * comps;
        const key = { time: times[k], value: Array.from(values.slice(base, base + comps)) };
        if (interp === 'STEP') key.step = true;
        keys.push(key);
        if (times[k] > duration) duration = times[k];
      }
      if (!byNode.has(target.node)) byNode.set(target.node, {});
      const entry = byNode.get(target.node);
      (entry[target.path] || (entry[target.path] = [])).push(...keys);
    }
    const tracks = [];
    for (const [nodeIndex, t] of byNode) {
      const track = { bone: (json.nodes && json.nodes[nodeIndex] && json.nodes[nodeIndex].name) || 'node-' + nodeIndex, node: nodeIndex };
      if (t.translation) track.position = t.translation;
      if (t.rotation) track.rotation = t.rotation;
      if (t.scale) track.scale = t.scale;
      tracks.push(track);
    }
    if (tracks.length) animationClips.push({ name: anim.name || 'animation-' + ai, duration: duration || 1, tracks });
  }
  // P4: 画像・テクスチャ・サンプラ（埋め込み / data URI / 外部 URI の参照を保持）
  const images = (json.images || []).map((img, i) => {
    let bytes = null, uri = img.uri || null, mimeType = img.mimeType || null;
    if (uri && uri.startsWith('data:')) {
      const comma = uri.indexOf(','); if (comma < 0) throw new MassiveEngineError('glTF: image の data URI が不正です。', 'E_GLTF');
      const meta = uri.slice(0, comma), payload = uri.slice(comma + 1);
      mimeType = (meta.match(/^data:([^;]+)/) || [])[1] || mimeType;
      bytes = /;base64/.test(meta) ? base64ToBytes(payload) : new TextEncoder().encode(decodeURIComponent(payload));
      uri = null;
    } else if (img.bufferView !== undefined) {
      const bv = json.bufferViews[img.bufferView], buf = buffers[bv.buffer];
      if (!buf) throw new MassiveEngineError('glTF: image の bufferView を解決できません。', 'E_GLTF');
      bytes = buf.slice(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
    }
    return { index: i, name: img.name || '', mimeType, uri, bufferView: img.bufferView === undefined ? null : img.bufferView, bytes };
  });
  const samplers = (json.samplers || []).map((s, i) => ({ index: i, ...samplerOptions(s) }));
  const textures = (json.textures || []).map((t, i) => ({ index: i, name: t.name || '', source: t.source === undefined ? null : t.source, sampler: t.sampler === undefined ? null : t.sampler, options: samplers[t.sampler] ? { wrapS: samplers[t.sampler].wrapS, wrapT: samplers[t.sampler].wrapT, minFilter: samplers[t.sampler].minFilter, magFilter: samplers[t.sampler].magFilter } : {} }));
  return { json, scene: sceneIndex, scenes: json.scenes || [], nodes: outNodes, meshes, materials: json.materials || [], images, textures, samplers, animations: json.animations || [], animationClips, skins: json.skins || [], skinDefinitions, warnings };
}

function base64ToBytes(payload) {
  if (typeof atob === 'function') { const s = atob(payload); const out = new Uint8Array(s.length); for (let k = 0; k < s.length; k++) out[k] = s.charCodeAt(k); return out; }
  return new Uint8Array(Buffer.from(payload, 'base64'));
}
const WRAP_S = { 33071: 'clamp', 33648: 'mirror', 10497: 'repeat' };
/** glTF の sampler → エンジンの Texture オプション。 */
export function samplerOptions(s = {}) {
  const min = s.minFilter;
  return {
    wrapS: WRAP_S[s.wrapS] || 'repeat', wrapT: WRAP_S[s.wrapT] || 'repeat',
    magFilter: s.magFilter === 9728 ? 'nearest' : 'linear',
    minFilter: [9984, 9985, 9986, 9987].includes(min) ? 'mipmap' : min === 9728 ? 'nearest' : 'linear'
  };
}

/* ---------------- glTF Skin → 既存 Skeleton ---------------- */
function quatFromMat3(m00, m01, m02, m10, m11, m12, m20, m21, m22) {
  const tr = m00 + m11 + m22;
  let x, y, z, w;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; w = 0.25 * s; x = (m21 - m12) / s; y = (m02 - m20) / s; z = (m10 - m01) / s; }
  else if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s; }
  else if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s; }
  else { const s = Math.sqrt(1 + m22 - m00 - m11) * 2; w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s; }
  return [x, y, z, w];
}
export function decomposeNodeMatrix(m) {
  const sx = Math.hypot(m[0], m[1], m[2]) || 1, sy = Math.hypot(m[4], m[5], m[6]) || 1, sz = Math.hypot(m[8], m[9], m[10]) || 1;
  return {
    position: [m[12], m[13], m[14]],
    rotation: quatFromMat3(m[0] / sx, m[4] / sy, m[8] / sz, m[1] / sx, m[5] / sy, m[9] / sz, m[2] / sx, m[6] / sy, m[10] / sz),
    scale: [sx, sy, sz]
  };
}
/**
 * glTF の skin（joints 階層）を既存 Skeleton へ変換する。
 * ノードのローカル TRS を Bone に写し、joint 以外の祖先は無視して最も近い joint 祖先へ接続する。
 * inverse bind matrices は返り値に含めるが、Skeleton.bindMesh() はバインド時のポーズから自前で計算する
 * （メッシュをバインドポーズで bind すること）。
 * 注意: glTF の animation channel は SkeletonAnimator の clip へは未変換。
 */
export function gltfSkinToSkeleton(json, skinIndex = 0, { bonePrefix = '' } = {}) {
  const skin = (json.skins || [])[skinIndex];
  if (!skin) throw new MassiveEngineError('glTF: skin ' + skinIndex + ' がありません。', 'E_GLTF');
  const nodes = json.nodes || [], jointIndices = skin.joints || [];
  if (!jointIndices.length) throw new MassiveEngineError('glTF: skin に joints がありません。', 'E_GLTF');
  const parentOf = new Int32Array(nodes.length).fill(-1);
  for (let i = 0; i < nodes.length; i++) for (const c of nodes[i].children || []) if (c < parentOf.length) parentOf[c] = i;
  const boneOf = new Map();
  for (const ji of jointIndices) {
    const n = nodes[ji] || {};
    const bone = new Bone(bonePrefix + (n.name || 'joint-' + ji));
    const trs = n.matrix ? decomposeNodeMatrix(n.matrix) : { position: n.translation || [0, 0, 0], rotation: n.rotation || [0, 0, 0, 1], scale: n.scale || [1, 1, 1] };
    bone.setPosition(...trs.position); bone.setQuaternion(...trs.rotation); bone.setScale(...trs.scale);
    boneOf.set(ji, bone);
  }
  const roots = [];
  for (const ji of jointIndices) {
    const bone = boneOf.get(ji);
    let p = parentOf[ji], parentBone = null;
    while (p !== -1) { if (boneOf.has(p)) { parentBone = boneOf.get(p); break; } p = parentOf[p]; }
    if (parentBone) parentBone.add(bone); else roots.push(bone);
  }
  let root;
  if (roots.length === 1) root = roots[0];
  else { root = new Bone(bonePrefix + 'skin-root'); for (const b of roots) root.add(b); }
  const skeleton = new Skeleton(root);
  return { skeleton, root, joints: skeleton.bones, jointNodes: jointIndices.slice(), inverseBindMatrices: skin.inverseBindMatrices === undefined ? null : skin.inverseBindMatrices };
}

const hex = c => '#' + [c[0], c[1], c[2]].map(v => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('');

/**
 * glTF マテリアル → MASSIVE の Material 設定。
 * @param {object} m glTF material JSON
 * @param {{pbr?: boolean, textureResolver?: (textureIndex:number, texCoord:number)=>any}} [opts]
 *   pbr: true で Material.pbr を有効化（既定 false = 既存の Blinn-Phong 互換のまま）。
 *   textureResolver: texture index → Texture 等。baseColor は map、normal は normalMap に接続する。
 *   metallicRoughness / emissive / occlusion テクスチャは Material にスロットが無いため `textureRefs` に参照だけ残す。
 */
export function gltfMaterialToOptions(m = {}, { pbr = false, textureResolver = null } = {}) {
  const pbrData = m.pbrMetallicRoughness || {}, base = pbrData.baseColorFactor || [1, 1, 1, 1], em = m.emissiveFactor || [0, 0, 0];
  const o = { color: hex(base), opacity: base[3] === undefined ? 1 : base[3], transparent: (base[3] !== undefined && base[3] < 1) || m.alphaMode === 'BLEND', doubleSided: !!m.doubleSided };
  if (em.some(v => v > 0)) o.emissive = hex(em);
  o.metallic = pbrData.metallicFactor === undefined ? 1 : pbrData.metallicFactor;
  o.roughness = pbrData.roughnessFactor === undefined ? 1 : pbrData.roughnessFactor;
  if (pbr) o.pbr = true;
  if (m.alphaMode === 'MASK') o.alphaTest = m.alphaCutoff === undefined ? 0.5 : m.alphaCutoff;
  const tex = slot => (slot && slot.index !== undefined && textureResolver ? textureResolver(slot.index, slot.texCoord || 0) : null);
  const baseTex = tex(pbrData.baseColorTexture); if (baseTex) o.map = baseTex;
  const nm = tex(m.normalTexture); if (nm) { o.normalMap = nm; o.normalScale = m.normalTexture.scale === undefined ? 1 : m.normalTexture.scale; }
  o.textureRefs = { baseColor: pbrData.baseColorTexture || null, metallicRoughness: pbrData.metallicRoughnessTexture || null, normal: m.normalTexture || null, emissive: m.emissiveTexture || null, occlusion: m.occlusionTexture || null };
  return o;
}

/**
 * glTF のノードアニメーションを既存 Animator で再生する。
 * 各トラックの対象ノードは resolveNode(nodeIndex, nodeName) で解決し、返した Node / Bone を Animator が動かす。
 * Skeleton / SkeletalAnimator との関係: joint ノードを Bone にして resolveNode が Bone を返せば、
 * ボーンが動き、既存の SkeletalAnimator がスキニングを計算する（このクラスはスキニングはしない）。
 */
export class GLTFAnimationPlayer {
  constructor(doc, { resolveNode = null, loop = 'repeat' } = {}) {
    if (!doc || !Array.isArray(doc.animationClips)) throw new TypeError('GLTFAnimationPlayer: parseGLTF の doc が必要です。');
    if (!['repeat', 'once', 'pingpong'].includes(loop)) throw new RangeError('GLTFAnimationPlayer: loop は repeat / once / pingpong。');
    this.doc = doc; this.resolveNode = typeof resolveNode === 'function' ? resolveNode : () => null;
    this.loop = loop; this.animators = []; this.current = null; this.time = 0; this.paused = false; this.skippedTracks = 0;
  }
  get animations() { return this.doc.animationClips.map(a => a.name); }
  play(name) {
    const anim = this.doc.animationClips.find((a, i) => a.name === name || String(i) === String(name));
    if (!anim) throw new MassiveEngineError('GLTFAnimationPlayer: アニメーションがありません: ' + name, 'E_GLTF_ANIM');
    this.stop(); this.current = anim; this.time = 0; this.skippedTracks = 0;
    for (const tr of anim.tracks) {
      const target = this.resolveNode(tr.node, tr.bone);
      if (!target) { this.skippedTracks++; continue; }
      const tracks = [];
      for (const path of ['position', 'rotation', 'scale']) if (tr[path] && tr[path].length) tracks.push({ path, keys: tr[path].map(k => ({ time: k.time, value: k.value, easing: k.step ? 'step' : undefined })) });
      if (!tracks.length) continue;
      const clip = new AnimationClip(anim.name + ':node' + tr.node, { duration: anim.duration, loop: this.loop, tracks });
      const animator = new Animator(target); animator.addClip(clip); animator.play(clip.name); this.animators.push(animator);
    }
    return this;
  }
  update(dt) { if (this.paused || !(dt > 0)) return this; this.time += dt; for (const a of this.animators) a.update(dt); return this; }
  pause() { this.paused = true; return this; }
  resume() { this.paused = false; return this; }
  stop() { for (const a of this.animators) a.stop(); this.animators.length = 0; this.current = null; return this; }
}
