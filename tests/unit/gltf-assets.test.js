/* P4: glTF テクスチャ参照・マテリアル接続・ノードアニメーション・未対応項目のテスト。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseGLB, parseGLTF, gltfMaterialToOptions, GLTFAnimationPlayer, samplerOptions } from '../../src/formats/gltf.js';
import { Node } from '../../src/node.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const loadGLB = name => { const raw = readFileSync(path.join(ROOT, 'examples/assets/gltf', name)); const { json, bin } = parseGLB(raw); return { json, bin, doc: parseGLTF(json, bin) }; };

/** テクスチャ + アニメーション付きの小さな glTF を作る。 */
function makeRichGLTF() {
  const bin = new Uint8Array(176), dv = new DataView(bin.buffer);
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((v, i) => dv.setFloat32(i * 4, v, true));       // 0: positions (36B)
  [0, 0, 1, 0, 0, 1, 0, 0, 1].forEach((v, i) => dv.setFloat32(36 + i * 4, v, true)); // 1: normals
  [0, 0, 1, 0, 0, 1].forEach((v, i) => dv.setFloat32(72 + i * 4, v, true));          // 2: uvs
  [0, 1, 2].forEach((v, i) => dv.setUint16(96 + i * 2, v, true));                    // 3: indices
  [137, 80, 78, 71, 13, 10, 26, 10].forEach((v, i) => { bin[104 + i] = v; });         // 4: 疑似 PNG bytes
  [0, 1].forEach((v, i) => dv.setFloat32(112 + i * 4, v, true));                     // 5: アニメ時刻
  [0, 0, 0, 1, 2, 3].forEach((v, i) => dv.setFloat32(120 + i * 4, v, true));          // 6: translation
  [0, 0, 0, 1, 0, 0.7071, 0, 0.7071].forEach((v, i) => dv.setFloat32(144 + i * 4, v, true)); // 7: rotation
  const json = {
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }], scene: 0,
    nodes: [{ name: 'Box', mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{ name: 'Tex', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0.3, roughnessFactor: 0.7 }, normalTexture: { index: 1, scale: 0.5 } }],
    images: [{ bufferView: 4, mimeType: 'image/png' }],
    samplers: [{ wrapS: 33071, wrapT: 33648, minFilter: 9987, magFilter: 9728 }],
    textures: [{ source: 0, sampler: 0 }, { source: 0 }],
    animations: [{
      name: 'Move',
      channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }, { sampler: 1, target: { node: 0, path: 'rotation' } }],
      samplers: [{ input: 4, output: 5, interpolation: 'LINEAR' }, { input: 4, output: 6, interpolation: 'STEP' }]
    }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 36 }, { buffer: 0, byteOffset: 72, byteLength: 24 },
      { buffer: 0, byteOffset: 96, byteLength: 6 }, { buffer: 0, byteOffset: 104, byteLength: 8 }, { buffer: 0, byteOffset: 112, byteLength: 8 },
      { buffer: 0, byteOffset: 120, byteLength: 24 }, { buffer: 0, byteOffset: 144, byteLength: 32 }
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }, { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: 3, type: 'VEC2' }, { bufferView: 3, componentType: 5123, count: 3, type: 'SCALAR' },
      { bufferView: 5, componentType: 5126, count: 2, type: 'SCALAR' }, { bufferView: 6, componentType: 5126, count: 2, type: 'VEC3' },
      { bufferView: 7, componentType: 5126, count: 2, type: 'VEC4' }
    ],
    buffers: [{ byteLength: 176 }]
  };
  return { json, bin };
}

test('P4: glTF の埋め込み画像・sampler・マテリアルのテクスチャ参照', () => {
  const { json, bin } = makeRichGLTF(), doc = parseGLTF(json, bin);
  assert.equal(doc.images.length, 1);
  assert.equal(doc.images[0].mimeType, 'image/png');
  assert.deepEqual(Array.from(doc.images[0].bytes), [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(doc.images[0].uri, null);
  assert.deepEqual(doc.textures[0].options, { wrapS: 'clamp', wrapT: 'mirror', minFilter: 'mipmap', magFilter: 'nearest' });
  assert.deepEqual(doc.textures[1].options, {}, 'sampler 無しは既定');
  assert.deepEqual(samplerOptions({}), { wrapS: 'repeat', wrapT: 'repeat', minFilter: 'linear', magFilter: 'linear' });

  const resolved = [];
  const o = gltfMaterialToOptions(doc.materials[0], { pbr: true, textureResolver: (i, uv) => { resolved.push([i, uv]); return 'TEX' + i; } });
  assert.equal(o.map, 'TEX0'); assert.equal(o.normalMap, 'TEX1'); assert.equal(o.normalScale, 0.5);
  assert.equal(o.metallic, 0.3); assert.equal(o.roughness, 0.7); assert.equal(o.pbr, true);
  assert.deepEqual(resolved, [[0, 0], [1, 0]]);
  assert.equal(o.textureRefs.metallicRoughness, null);
  const plain = gltfMaterialToOptions(doc.materials[0]);
  assert.equal(plain.map, undefined, 'resolver 無しではテクスチャを接続しない');
  assert.equal(plain.pbr, undefined, 'pbr は明示時のみ');
});

test('P4: data URI の画像はバイト列へデコードされる', () => {
  const { json, bin } = makeRichGLTF();
  json.images = [{ uri: 'data:image/png;base64,AAECAw==' }];
  const doc = parseGLTF(json, bin);
  assert.deepEqual(Array.from(doc.images[0].bytes), [0, 1, 2, 3]);
  assert.equal(doc.images[0].mimeType, 'image/png');
  assert.equal(doc.images[0].uri, null);
});

test('P4: glTF アニメーションのチャンネルを clip へ変換し、GLTFAnimationPlayer で再生する', () => {
  const { json, bin } = makeRichGLTF(), doc = parseGLTF(json, bin);
  assert.equal(doc.animationClips.length, 1);
  const clip = doc.animationClips[0];
  assert.equal(clip.name, 'Move'); assert.equal(clip.duration, 1);
  const pos = clip.tracks.find(t => t.position), rot = clip.tracks.find(t => t.rotation);
  assert.equal(pos.position.length, 2); assert.equal(pos.position[1].value[0], 1);
  assert.equal(rot.rotation[1].step, true, 'STEP 補間が記録される');

  const node = new Node('Box');
  const player = new GLTFAnimationPlayer(doc, { loop: 'once', resolveNode: (idx, name) => idx === 0 ? node : null });
  assert.deepEqual(player.animations, ['Move']);
  player.play('Move'); player.update(0.5);
  assert.ok(Math.abs(node.position[0] - 0.5) < 1e-6, 'translation が補間される: ' + node.position[0]);
  assert.ok(Math.abs(node.position[1] - 1) < 1e-6);
  assert.ok(Math.abs(node.quaternion[3]) > 0.99, 'STEP 回転は次のキーまで保持: ' + Array.from(node.quaternion));
  player.update(0.6);
  assert.ok(Math.abs(node.quaternion[3] - Math.SQRT1_2) < 1e-3, '次のキーで切り替わる');
  player.pause(); const t = player.time; player.update(1); assert.equal(player.time, t);
  player.resume().stop(); assert.equal(player.current, null);
  const missing = new GLTFAnimationPlayer(doc); missing.play('Move'); missing.update(0.1);
  assert.equal(missing.skippedTracks, 1, '解決できないノードはスキップして数える');
});

test('P4: 未対応項目はエラーか明示的スキップ（黙って壊さない）', () => {
  const { json, bin } = makeRichGLTF();
  assert.throws(() => parseGLTF({ ...json, extensionsRequired: ['KHR_draco_mesh_compression'] }, bin), e => e.code === 'E_GLTF_UNSUPPORTED');
  const withUsed = parseGLTF({ ...json, extensionsUsed: ['KHR_materials_unlit'] }, bin);
  assert.ok(withUsed.warnings.some(w => /KHR_materials_unlit/.test(w)), '任意拡張は警告');
  const withMorph = JSON.parse(JSON.stringify(json)); withMorph.meshes[0].primitives[0].targets = [{}];
  const morphDoc = parseGLTF(withMorph, bin);
  assert.ok(morphDoc.warnings.some(w => /モーフ/.test(w)), 'モーフは明示的スキップ');
  const withSparse = JSON.parse(JSON.stringify(json)); withSparse.accessors[0].sparse = { count: 1, indices: {}, values: {} };
  assert.throws(() => parseGLTF(withSparse, bin), e => e.code === 'E_GLTF_UNSUPPORTED');
  const withDraco = JSON.parse(JSON.stringify(json)); withDraco.meshes[0].primitives[0].extensions = { KHR_draco_mesh_compression: {} };
  assert.throws(() => parseGLTF(withDraco, bin), e => e.code === 'E_GLTF_UNSUPPORTED');
});

test('P4: 公開サンプル（Khronos）のテクスチャ・アニメーション・スキンを解析できる', () => {
  const tex = loadGLB('BoxTextured.glb');
  assert.ok(tex.doc.images.length >= 1, '画像がある');
  assert.equal(tex.doc.images[0].mimeType, 'image/png');
  assert.ok(tex.doc.images[0].bytes.length > 100);
  assert.ok(tex.doc.materials[0].pbrMetallicRoughness.baseColorTexture, 'baseColorTexture 参照');
  assert.ok(tex.doc.textures.length >= 1);
  const anim = loadGLB('BoxAnimated.glb');
  assert.equal(anim.doc.animationClips.length, 1);
  const paths = new Set(anim.doc.animationClips[0].tracks.flatMap(t => ['position', 'rotation', 'scale'].filter(k => t[k])));
  assert.ok(paths.has('rotation') && paths.has('position'), 'TRS チャンネル: ' + [...paths]);
  const fox = loadGLB('Fox.glb');
  assert.equal(fox.doc.skinDefinitions.length, 1);
  assert.ok(fox.doc.animationClips.length >= 1, 'アニメーション');
  assert.ok(fox.doc.animationClips.some(a => a.tracks.some(t => t.rotation)), '回転トラック');
  assert.ok(fox.doc.skinDefinitions[0].joints.length > 3);
});
