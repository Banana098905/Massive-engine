import test from 'node:test';
import assert from 'node:assert/strict';
import { ResourceManager } from '../../src/resources.js';
import { Geometry } from '../../src/geometry.js';
import { exportSTL } from '../../src/formats/stl.js';

const enc = s => new TextEncoder().encode(s);

test('Resource: loadSTL / loadHDR / loadGLTF が URL・キャッシュ・参照カウントで動く', async () => {
  const files = {};
  files['/a.stl'] = new Uint8Array(exportSTL(Geometry.box()));
  files['/sky.hdr'] = (() => { const head = enc('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 2\n'), px = new Uint8Array([128, 64, 32, 136, 64, 32, 16, 136]), all = new Uint8Array(head.length + px.length); all.set(head); all.set(px, head.length); return all; })();
  const bin = new Uint8Array(36), dv = new DataView(bin.buffer); [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((v, i) => dv.setFloat32(i * 4, v, true));
  files['/m.gltf'] = JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    buffers: [{ byteLength: 36, uri: 'data:application/octet-stream;base64,' + Buffer.from(bin).toString('base64') }]
  });
  const orig = globalThis.fetch;
  globalThis.fetch = async url => { const u = String(url); const body = files[u.slice(u.indexOf('/'))] ?? files[u]; return body === undefined ? new Response('', { status: 404 }) : new Response(body, { status: 200 }); };
  try {
    const res = new ResourceManager();
    const g1 = await res.loadSTL('/a.stl'), g2 = await res.loadSTL('/a.stl');
    assert.ok(g1 instanceof Geometry); assert.equal(g1, g2, '同じ URL は同じインスタンス'); assert.ok(res.stats().dedupeHits >= 1);
    assert.equal(res.releaseSTL('/a.stl'), true); assert.equal(res.releaseSTL('/a.stl'), true);
    const h = await res.loadHDR('/sky.hdr'); assert.equal(h.width, 2); assert.equal(h.height, 1); assert.deepEqual(Array.from(h.data.slice(0, 3)), [128, 64, 32]); res.releaseHDR('/sky.hdr');
    const doc = await res.loadGLTF('/m.gltf'); assert.equal(doc.meshes.length, 1); assert.ok(doc.meshes[0].primitives[0].geometry instanceof Geometry);
    assert.deepEqual(Array.from(doc.meshes[0].primitives[0].geometry.positions), [0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const doc2 = await res.loadGLTF('/m.gltf'); assert.equal(doc, doc2); res.releaseGLTF('/m.gltf');
  } finally { globalThis.fetch = orig; }
});
