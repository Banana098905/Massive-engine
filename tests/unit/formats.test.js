import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSTL, exportSTL, isBinarySTL } from '../../src/formats/stl.js';
import { parsePLY } from '../../src/formats/ply.js';
import { parseGLB, parseGLTF, gltfMaterialToOptions } from '../../src/formats/gltf.js';
import { parseHDR } from '../../src/formats/hdr.js';
import { Geometry } from '../../src/geometry.js';

const enc = s => new TextEncoder().encode(s);

/* ============================================================ STL */
test('STL: ASCII を解析し法線と三角形を取得', () => {
  const ascii = `solid tri
facet normal 0 0 1
outer loop
vertex 0 0 0
vertex 1 0 0
vertex 0 1 0
endloop
endfacet
endsolid tri`;
  const d = parseSTL(ascii, { name: 'tri' });
  assert.equal(d.positions.length, 9); assert.deepEqual(d.normals.slice(0, 3), [0, 0, 1]); assert.equal(d.indices, null);
  assert.equal(isBinarySTL(ascii), false);
});

test('STL: バイナリ書き出し→読み込みの往復、weld でインデックス化', () => {
  const g = Geometry.box(2, 3, 4), bin = exportSTL(g, { binary: true });
  assert.equal(isBinarySTL(bin), true);
  const d = parseSTL(bin), tri = g.triangleCount;
  assert.equal(d.positions.length, tri * 9);
  const w = parseSTL(bin, { weld: true });
  assert.equal(w.indices.length, tri * 3);
  assert.ok(w.positions.length / 3 < tri * 3, 'weld で頂点が減らない');
  const ascii = exportSTL(g, { binary: false });
  assert.equal(parseSTL(ascii).positions.length, tri * 9);
});

/* ============================================================ PLY */
test('PLY: ASCII（法線・UV・面）を解析', () => {
  const ply = `ply
format ascii 1.0
element vertex 4
property float x
property float y
property float z
property float nx
property float ny
property float nz
property float u
property float v
element face 2
property list uchar int vertex_indices
end_header
0 0 0 0 0 1 0 0
1 0 0 0 0 1 1 0
1 1 0 0 0 1 1 1
0 1 0 0 0 1 0 1
3 0 1 2
3 0 2 3`;
  const d = parsePLY(ply);
  assert.equal(d.positions.length, 12); assert.deepEqual(d.indices, [0, 1, 2, 0, 2, 3]);
  assert.equal(d.normals.length, 12); assert.equal(d.uvs.length, 8);
});

test('PLY: binary_little_endian を解析', () => {
  const header = `ply
format binary_little_endian 1.0
element vertex 3
property float x
property float y
property float z
element face 1
property list uchar int vertex_indices
end_header
`;
  const hb = enc(header), body = new ArrayBuffer(9 * 4 + 1 + 3 * 4), dv = new DataView(body);
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((v, i) => dv.setFloat32(i * 4, v, true));
  dv.setUint8(36, 3); [0, 1, 2].forEach((v, i) => dv.setInt32(37 + i * 4, v, true));
  const all = new Uint8Array(hb.length + body.byteLength); all.set(hb); all.set(new Uint8Array(body), hb.length);
  const d = parsePLY(all);
  assert.deepEqual(d.positions, [0, 0, 0, 1, 0, 0, 0, 1, 0]); assert.deepEqual(d.indices, [0, 1, 2]);
});

/* ============================================================ glTF / GLB */
function makeGLTF() {
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, translation: [1, 2, 3] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 0.5] }, doubleSided: true }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: 3, type: 'VEC2' },
      { bufferView: 3, componentType: 5123, count: 3, type: 'SCALAR' }
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 36 },
      { buffer: 0, byteOffset: 72, byteLength: 24 }, { buffer: 0, byteOffset: 96, byteLength: 6 }
    ],
    buffers: [{ byteLength: 104 }]
  };
  const bin = new Uint8Array(104), dv = new DataView(bin.buffer);
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((v, i) => dv.setFloat32(i * 4, v, true));      // positions
  [0, 0, 1, 0, 0, 1, 0, 0, 1].forEach((v, i) => dv.setFloat32(36 + i * 4, v, true));  // normals
  [0, 0, 1, 0, 0, 1].forEach((v, i) => dv.setFloat32(72 + i * 4, v, true));           // uvs
  [0, 1, 2].forEach((v, i) => dv.setUint16(96 + i * 2, v, true));                     // indices
  return { json, bin };
}

test('glTF: accessor / indices / 法線 / UV / ノード変換を展開', () => {
  const { json, bin } = makeGLTF();
  const doc = parseGLTF(json, bin);
  assert.equal(doc.meshes.length, 1);
  const p = doc.meshes[0].primitives[0];
  assert.deepEqual(p.geometry.positions, [1, 2, 3, 2, 2, 3, 1, 3, 3]); // translation [1,2,3] 適用
  assert.deepEqual(p.geometry.indices, [0, 1, 2]);
  assert.deepEqual(p.geometry.normals.slice(0, 3), [0, 0, 1]);
  assert.deepEqual(p.geometry.uvs, [0, 0, 1, 0, 0, 1]);
  const mo = gltfMaterialToOptions(doc.materials[0]);
  assert.equal(mo.color, '#ff0000'); assert.equal(mo.opacity, 0.5); assert.equal(mo.transparent, true); assert.equal(mo.doubleSided, true);
  const noTransform = parseGLTF(json, bin, { applyTransforms: false });
  assert.deepEqual(noTransform.meshes[0].primitives[0].geometry.positions, [0, 0, 0, 1, 0, 0, 0, 1, 0]);
});

test('GLB: コンテナを分解して同じメッシュが得られる', () => {
  const { json, bin } = makeGLTF();
  const jsonBytes = enc(JSON.stringify(json)); const jsonPad = (4 - jsonBytes.length % 4) % 4;
  const binPad = (4 - bin.length % 4) % 4, jsonLen = jsonBytes.length + jsonPad, binLen = bin.length + binPad;
  const total = 12 + 8 + jsonLen + 8 + binLen, ab = new ArrayBuffer(total), dv = new DataView(ab), u8 = new Uint8Array(ab);
  dv.setUint32(0, 0x46546C67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, jsonLen, true); dv.setUint32(16, 0x4E4F534A, true); u8.set(jsonBytes, 20); for (let i = 0; i < jsonPad; i++) u8[20 + jsonBytes.length + i] = 0x20;
  const bo = 20 + jsonLen; dv.setUint32(bo, binLen, true); dv.setUint32(bo + 4, 0x004E4942, true); u8.set(bin, bo + 8);
  const { json: j, bin: b } = parseGLB(ab);
  assert.equal(j.asset.version, '2.0'); assert.equal(b.length, binLen);
  const doc = parseGLTF(j, b);
  assert.equal(doc.meshes[0].primitives[0].geometry.indices.length, 3);
});

/* ============================================================ HDR */
test('HDR: フラット走査線と RGBE 復号', () => {
  const header = '#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 4\n';
  const pix = new Uint8Array(8 * 4); for (let i = 0; i < 8; i++) pix.set([128, 64, 32, 136], i * 4); // 2^0 倍
  const all = new Uint8Array(enc(header).length + pix.length); all.set(enc(header)); all.set(pix, enc(header).length);
  const h = parseHDR(all);
  assert.equal(h.width, 4); assert.equal(h.height, 2);
  assert.deepEqual(Array.from(h.data.slice(0, 3)), [128, 64, 32]);
  assert.deepEqual(Array.from(h.data.slice(6, 9)), [128, 64, 32]); // -Y は上下反転して格納
});

test('HDR: 新式 RLE 走査線を復号', () => {
  const header = '#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 8\n';
  const scan = [2, 2, 0, 8, 136, 200, 136, 100, 136, 50, 136, 136]; // 各チャンネル: 8 個のラン
  const all = new Uint8Array(enc(header).length + scan.length); all.set(enc(header)); all.set(scan, enc(header).length);
  const h = parseHDR(all);
  assert.equal(h.width, 8); assert.deepEqual(Array.from(h.data.slice(0, 3)), [200, 100, 50]);
});
