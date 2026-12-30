import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { vertexSource, fragmentSource } from '../../src/shaders.js';

// 2026-12-29 実画面エラー: ポストシェーダが宣言なしの uSourceAlphaOne を使い
// コンパイル失敗（宣言は AO ぼかし側に誤って入っていた。R7）。
// renderer.js 内の全 GLSL テンプレートと、メインシェーダの代表組み合わせで
// 「使っている u* 識別子は全部宣言されている」ことを機械確認する。
function undeclaredUniforms(src) {
  const declared = new Set();
  for (const m of src.matchAll(/uniform\s+\w+\s+([A-Za-z_]\w*)/g)) declared.add(m[1]);
  const used = new Set([...src.matchAll(/\b(u[A-Z_]\w*)\b/g)].map(m => m[1]));
  return [...used].filter(u => u !== 'uniform' && !declared.has(u));
}

test('renderer GLSL templates: 未宣言の uniform 識別子がない', () => {
  const renderer = readFileSync(new URL('../../src/renderer.js', import.meta.url), 'utf8');
  const common = renderer.match(/const common = `([\s\S]*?)`;/)[1];
  const templates = [...renderer.matchAll(/`(#version 300 es[\s\S]*?)`/g)].map(m => m[1]);
  assert.ok(templates.length >= 8, 'templates found: ' + templates.length);
  templates.forEach((t, i) => {
    const src = t.replaceAll('${common}', common)
      .replace(/\$\{[^}]*\}/g, ''); // SRGB_ENCODE / decl / body は u* を宣言・使用しない
    assert.deepEqual(undeclaredUniforms(src), [], 'template ' + i);
  });
  // 具体的な回帰: ポストシェーダに宣言があり、AO ぼかしには無い
  const post = templates.find(t => t.includes('uToneMap'));
  assert.ok(post.includes('uniform int uSourceAlphaOne;'), 'post declares uSourceAlphaOne');
});

test('main shader: 代表組み合わせで未宣言の uniform 識別子がない', () => {
  const FLAGS = ['ALPHATEST', 'ANISO', 'AO_INDIRECT', 'BRDFLUT', 'CSM', 'DEPTH_ONLY', 'EMISSIVE_SRGB', 'FADE', 'FOG',
    'ENV_CUBE', 'GERSTNER', 'IBL', 'INSTANCED', 'LINEAR', 'LOCAL_PCSS', 'LSHADOW', 'MAP', 'MAP_SRGB', 'MORPH',
    'NORMALMAP', 'PBR', 'PHYSKY', 'PBRMAPS', 'PCSS', 'PROBE', 'PROBE_CUBE', 'SHADOW_RECV', 'SPOT', 'SSR_GBUFFER',
    'SUNDISC', 'SURFACE', 'TANGENT', 'UNLIT', 'UVTRANSFORM', 'VCOLOR', 'WIND'];
  const combos = [[], ...FLAGS.map(f => [f])];
  for (let i = 0; i < FLAGS.length; i++)
    for (let j = i + 1; j < FLAGS.length; j++) combos.push([FLAGS[i], FLAGS[j]]);
  combos.push(FLAGS.filter(f => f !== 'DEPTH_ONLY'));
  for (const arr of combos) {
    const f = {}; for (const k of arr) f[k] = true;
    assert.deepEqual(undeclaredUniforms(vertexSource(f)), [], 'vs ' + arr.join('|'));
    assert.deepEqual(undeclaredUniforms(fragmentSource(f)), [], 'fs ' + arr.join('|'));
  }
});
