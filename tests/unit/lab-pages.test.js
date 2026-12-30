import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fragmentSource } from '../../src/shaders.js';

// 2026-12-29: lab ページが真っ黒だった件の回帰防止。
// SSR は WebGL2 に無い gl.disablei/colorMaski を呼んで例外停止、
// rain は消し残しの未定義変数、probe はサンプラー配列の非定数索引だった。
const labDir = new URL('../../lab/', import.meta.url);
const pages = readdirSync(labDir).filter(f => f.endsWith('.html')).sort();

test('lab pages: 全ページにエラー表示があり、モジュール読み込みがある', () => {
  assert.deepEqual(pages, ['anisotropy.html', 'audio.html', 'color.html', 'gi.html', 'glass.html', 'light.html', 'material.html', 'metal.html', 'mirror.html', 'physics.html', 'probe.html', 'quality.html', 'rain.html', 'shadow.html', 'sky.html', 'ssr.html', 'taa.html', 'terrain.html', 'vegetation.html', 'volumetric.html', 'water.html', 'webgpu.html']);
  for (const p of pages) {
    const html = readFileSync(new URL(p, labDir), 'utf8');
    assert.ok(html.includes('lab-error'), p + ': error overlay');
    assert.ok(/from '..\/src\/index\.js\?v=\d+[a-z]'/.test(html), p + ': imports engine src with version query');
    // Safari の stack はメッセージを含まない。エラー表示に本体が入ること
    assert.ok(html.includes("a.name+': '+a.message"), p + ': error overlay includes message');
    assert.ok(!/gl\.(disablei|enablei|colorMaski|blendFunci)\(/.test(html), p + ': no non-WebGL2 calls');
  }
});

test('lab pages: スマホ対応（下シート・44px操作・タッチ視点・軽い既定）', () => {
  for (const p of pages) {
    const html = readFileSync(new URL(p, labDir), 'utf8');
    assert.ok(html.includes('viewport-fit=cover'), p + ': viewport-fit');
    assert.ok(html.includes('touch-action:none'), p + ': canvas touch-action');
    assert.ok(html.includes('height:100dvh'), p + ': dvh canvas');
    assert.ok(html.includes('max-height:46dvh'), p + ': panel is bottom sheet, not full screen');
    assert.ok(html.includes('min-height:44px'), p + ': touch target size');
    assert.ok(html.includes('panel-toggle') && html.includes('調整を開く'), p + ': panel toggle');
    assert.ok(html.includes("quality: window.__labMobile ? 'medium' : 'high'"), p + ': mobile quality default');
    assert.ok(html.includes('maxPixelRatio: window.__labMobile ? 1.5 : 2'), p + ': mobile pixel ratio cap');
    assert.ok(html.includes('adaptiveQuality: window.__labMobile'), p + ': mobile adaptive quality');
  }
  const index = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  assert.ok(index.includes('@media (max-width:720px)'), 'index: mobile media query');
  assert.ok(index.includes('grid-template-columns:1fr'), 'index: single column on phone');
  assert.ok(index.includes('min-height:44px'), 'index: touch target links');
});

test('lab rain: 消し残しの未定義変数がない', () => {
  const html = readFileSync(new URL('rain.html', labDir), 'utf8');
  assert.ok(!html.includes('box(2.6,h'), 'leftover building fragment removed');
});

test('probe shader: サンプラー配列は定数索引だけ', () => {
  for (const f of [{ PBR: true, IBL: true, PROBE: true }, { SURFACE: true, PROBE: true }, { PBR: true, PROBE: true }]) {
    const src = fragmentSource(f);
    assert.ok(!src.includes('u_probeMap[i]'), JSON.stringify(f));
    assert.ok(src.includes('u_probeMap[0]') && src.includes('u_probeMap[1]'), JSON.stringify(f));
  }
});

test('glass+probe / IBLなしPBR+probe: envUV が定義され、未宣言の u_envMap を参照しない', () => {
  for (const f of [{ SURFACE: true, PROBE: true }, { PBR: true, PROBE: true }]) {
    const src = fragmentSource(f);
    assert.ok(src.includes('vec2 envUV'), JSON.stringify(f));
    assert.ok(!src.includes('u_envMap'), JSON.stringify(f) + ': no env map without IBL');
  }
});

test('lab pages: import map が全 src モジュールを版クエリ付きへ振り替える（古いキャッシュ混在防止）', () => {
  const srcDir = new URL('../../src/', import.meta.url);
  const walk = (dir, prefix) => readdirSync(dir, { withFileTypes: true })
    .flatMap(e => e.isDirectory() ? walk(join(dir, e.name), prefix + e.name + '/')
      : (e.name.endsWith('.js') ? [prefix + e.name] : []));
  const modules = walk(srcDir.pathname, '').sort();
  assert.ok(modules.length > 100);
  for (const p of pages) {
    const html = readFileSync(new URL(p, labDir), 'utf8');
    const m = html.match(/<script type="importmap">([\s\S]*?)<\/script>/);
    assert.ok(m, p + ': importmap present');
    const imports = JSON.parse(m[1]).imports;
    const versions = new Set();
    for (const mod of modules) {
      const v = imports['../src/' + mod];
      assert.ok(v, p + ': importmap missing ' + mod);
      const q = v.match(/^\.\.\/src\/.+\?v=(\d+[a-z])$/);
      assert.ok(q, p + ': bad versioned url ' + v);
      versions.add(q[1]);
    }
    assert.equal(versions.size, 1, p + ': single version');
    assert.ok(html.includes("from '../src/index.js?v=" + [...versions][0] + "'"), p + ': entry version matches');
  }
});
