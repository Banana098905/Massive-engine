/*
 * 2026-12-30: WebGPU 移植（PBR/影/IBL/ポスト）+ 描画高速化のテスト。
 *
 * 注意（正直に）:
 * - WGSL の実コンパイル検証器（tint/naga）はこの環境に無い。ここでは構造テスト
 *   （括弧・entry point・binding・GLSL混入なし）のみ。実コンパイルは実ブラウザの
 *   getCompilationInfo（stats.wgslErrors）で確認する。実GPU・実描画は NOT VERIFIED。
 * - モック描画は CPU 側ロジックと状態変更回数の検証であり、絵の確認ではない。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FRAME_LAYOUT, OBJECT_LAYOUT, FRAME_BYTES, OBJECT_BYTES,
  applyWebGPUClipCorrection, ggxDistribution, smithVisibility, schlickFresnel, pbrDirectLightCPU,
  wgslModule, wgslShadowVertex, wgslPostModule, wgslBloomModule, WEBGPU_RENDERING_STATUS
} from '../../src/render/backends/webgpu-shaders.js';
import { WebGPUBackend } from '../../src/render/backends/webgpu.js';
import { BackendManager } from '../../src/render/backend-manager.js';
import { WebGL2Renderer, programFlagMask, PROGRAM_FLAG_ORDER } from '../../src/renderer.js';
import { Scene, Mesh, PerspectiveCamera, AmbientLight, DirectionalLight, SpotLight } from '../../src/node.js';
import { Geometry } from '../../src/geometry.js';
import { Material } from '../../src/material.js';
import { Texture } from '../../src/texture.js';
import { PostProcessPipeline } from '../../src/postprocessing.js';
import { mat4 } from '../../src/math.js';

globalThis.GPUBufferUsage = { MAP_READ: 1, COPY_DST: 2, UNIFORM: 4, VERTEX: 8, INDEX: 16, STORAGE: 32, COPY_SRC: 64, INDIRECT: 128 };
globalThis.GPUTextureUsage = { TEXTURE_BINDING: 1, RENDER_ATTACHMENT: 2, COPY_DST: 4, COPY_SRC: 8, STORAGE_BINDING: 16 };
globalThis.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
globalThis.GPUMapMode = { READ: 1, WRITE: 2 };

/* ---------- 純粋関数: PBR ---------- */

test('PBR純粋関数: GGX/Smith/Fresnel の基本性質', () => {
  // 粗さが小さいほど法線方向のピークが高い
  assert.ok(ggxDistribution(1, 0.05) > ggxDistribution(1, 0.5));
  assert.ok(ggxDistribution(1, 0.5) > ggxDistribution(1, 1));
  // Smith 可視性 V は正面で 0.25、掠め角では分母の幾何項を補償して大きくなる
  assert.ok(Math.abs(smithVisibility(1, 1, 0.5) - 0.25) < 1e-9);
  assert.ok(smithVisibility(0.1, 1, 0.5) > smithVisibility(1, 1, 0.5));
  assert.ok(Number.isFinite(smithVisibility(0.01, 0.01, 1)));
  // Fresnel: 正面では f0、掠め角では 1 へ
  assert.ok(Math.abs(schlickFresnel([0.04, 0.04, 0.04], 1)[0] - 0.04) < 1e-9);
  assert.ok(schlickFresnel([0.04, 0.04, 0.04], 0)[0] > 0.99);
});

test('PBR純粋関数: 金属は拡散を持たず、非金属は拡散を持つ', () => {
  const base = { N: [0, 0, 1], V: [0, 0, 1], L: [0, 0, 1], radiance: [1, 1, 1], baseColor: [0.8, 0.2, 0.1], roughness: 0.6 };
  const dielectric = pbrDirectLightCPU({ ...base, metallic: 0 });
  const metal = pbrDirectLightCPU({ ...base, metallic: 1 });
  // 非金属は baseColor 寄りの拡散が乗るため R が相対的に大きい
  assert.ok(dielectric[0] > dielectric[2] * 2);
  // 金属は拡散0で F0=baseColor の反射のみ（色は付くが拡散の底上げがない）
  assert.ok(metal.every(v => Number.isFinite(v) && v >= 0));
  // クリアコートは白い反射を足す
  const coated = pbrDirectLightCPU({ ...base, metallic: 0, clearcoat: 1, clearcoatRoughness: 0.1 });
  assert.ok(coated[2] > dielectric[2]);
  // 光が裏側なら 0
  const back = pbrDirectLightCPU({ ...base, L: [0, 0, -1] });
  assert.deepEqual(back, [0, 0, 0]);
});

test('クリップ補正: OpenGL規約 z[-1,1] → WebGPU z[0,1]', () => {
  const proj = mat4.perspective(mat4.create(), Math.PI / 3, 1.5, 0.1, 100);
  const corrected = applyWebGPUClipCorrection(proj);
  const apply = (m, v) => {
    const o = [0, 0, 0, 0];
    for (let r = 0; r < 4; r++) o[r] = m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r] * v[3];
    return o;
  };
  const near = apply(corrected, [0, 0, -0.1, 1]);
  const far = apply(corrected, [0, 0, -100, 1]);
  assert.ok(Math.abs(near[2] / near[3]) < 1e-6, 'near -> z=0');
  assert.ok(Math.abs(far[2] / far[3] - 1) < 1e-6, 'far -> z=1');
  // x/y/w は不変
  const a = apply(proj, [0.3, -0.2, -5, 1]), b = apply(corrected, [0.3, -0.2, -5, 1]);
  assert.ok(Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9 && Math.abs(a[3] - b[3]) < 1e-9);
});

test('uniformレイアウト: オフセットが重ならずバイト数に収まる', () => {
  const check = (layout, bytes, sizes) => {
    const spans = Object.entries(layout).filter(([k]) => k !== 'floats')
      .map(([k, o]) => [o, o + sizes[k], k]).sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < spans.length; i++) {
      assert.ok(spans[i][0] >= spans[i - 1][1], `overlap: ${spans[i - 1][2]} / ${spans[i][2]}`);
    }
    assert.ok(layout.floats * 4 <= bytes);
    assert.equal(spans[spans.length - 1][1], layout.floats);
  };
  check(FRAME_LAYOUT, FRAME_BYTES, {
    viewProj: 16, shadowMat: 16, camPos: 4, ambient: 4, dirDir: 8, dirColor: 8,
    pointPos: 32, pointColor: 32, spotPos: 16, spotDir: 16, spotColor: 16, spotParam: 16,
    counts: 4, fogColor: 4, fogParams: 4, envSh: 36, envParams: 4, envParams2: 4, shadowParams: 4
  });
  check(OBJECT_LAYOUT, OBJECT_BYTES, {
    model: 16, normalMat: 16, color: 4, emissive: 4, params: 4, pbrParams: 4,
    pbrParams2: 4, mapFlags: 4, mapFlags2: 4, uvTransform: 4, uvRot: 4
  });
  assert.equal(WEBGPU_RENDERING_STATUS.implementation, 'PARTIAL');
});

/* ---------- WGSL 構造テスト（実コンパイル未検証） ---------- */

function assertWgslStructure(code, label) {
  for (const [open, close] of [['{', '}'], ['(', ')'], ['[', ']']]) {
    const a = code.split(open).length - 1, b = code.split(close).length - 1;
    assert.equal(a, b, `${label}: ${open}${close} の数が合わない (${a} vs ${b})`);
  }
  assert.ok(!/\buniform\s+(vec|mat|float|int|sampler)/.test(code), label + ': GLSL uniform 混入');
  assert.ok(!code.includes('texture2D') && !code.includes('gl_FragColor') && !code.includes('varying '), label + ': GLSL 混入');
  assert.ok(!code.includes('undefined') && !code.includes('NaN'), label + ': 未定義値の混入');
}

test('WGSL構造: 全頂点フラグ組合せ + 影/ポスト/ブルーム（実コンパイルは未検証）', () => {
  for (let bits = 0; bits < 16; bits++) {
    const flags = { instanced: !!(bits & 1), uv: !!(bits & 2), vcolor: !!(bits & 4), tangent: !!(bits & 8) };
    const code = wgslModule(flags);
    assertWgslStructure(code, 'module' + bits);
    assert.ok(code.includes('@vertex') && code.includes('@fragment'));
    assert.ok(code.includes('fn vsMain') && code.includes('fn fsMain'));
    // group2 binding 0..10 が全部ある
    for (let b = 0; b <= 10; b++) assert.ok(code.includes(`@group(2) @binding(${b})`), `binding ${b}`);
    // PBR / 影 / IBL の核がある
    assert.ok(code.includes('meDGGX') && code.includes('textureSampleCompare'));
    assert.ok(code.includes('meEnvSample') && code.includes('spotPos'));
    if (flags.tangent) assert.ok(code.includes('@location(9)'));
  }
  for (const instanced of [false, true]) {
    const code = wgslShadowVertex({ instanced });
    assertWgslStructure(code, 'shadow');
    assert.ok(code.includes('@vertex') && !code.includes('@fragment'));
  }
  assertWgslStructure(wgslPostModule(), 'post');
  assert.ok(wgslPostModule().includes('meToneMap'));
  assertWgslStructure(wgslBloomModule(), 'bloom');
});

/* ---------- WebGPU モック描画 ---------- */

let texId = 0;
function makeDevice() {
  const counts = { setPipeline: 0, setBindGroup: 0, setVertexBuffer: 0, setIndexBuffer: 0, draw: 0, drawIndexed: 0, passes: 0 };
  const device = {
    counts,
    limits: { maxTextureDimension2D: 8192, maxUniformBufferBindingSize: 65536, minUniformBufferOffsetAlignment: 256 },
    features: new Set(), lost: new Promise(() => {}),
    addEventListener() {},
    createBuffer: desc => ({ size: desc.size, usage: desc.usage, label: desc.label, destroy() {}, getMappedRange() { return new ArrayBuffer(desc.size); }, unmap() {} }),
    createTexture(desc) { const t = { desc, createView: () => ({ texture: t, viewId: ++texId }), destroy() {} }; return t; },
    createSampler: d => ({ sampler: d }),
    createShaderModule: ({ code, label }) => ({ code, label, getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: d => ({ bgl: d }),
    createPipelineLayout: d => ({ layout: d }),
    createBindGroup: d => ({ bg: d }),
    createRenderPipeline: d => ({ pipeline: d }),
    createCommandEncoder() {
      return {
        beginRenderPass() {
          counts.passes++;
          return {
            setPipeline() { counts.setPipeline++; },
            setBindGroup() { counts.setBindGroup++; },
            setVertexBuffer() { counts.setVertexBuffer++; },
            setIndexBuffer() { counts.setIndexBuffer++; },
            draw() { counts.draw++; },
            drawIndexed() { counts.drawIndexed++; },
            drawIndirect() { counts.draw++; },
            drawIndexedIndirect() { counts.drawIndexed++; },
            end() {}
          };
        },
        copyTextureToBuffer() {}, finish: () => ({ finished: true })
      };
    },
    queue: { writeBuffer() {}, writeTexture() {}, copyExternalImageToTexture() {}, submit() {} },
    destroy() {}
  };
  return device;
}
async function mkBackend() {
  const device = makeDevice();
  const context = { configure() {}, getCurrentTexture: () => ({ createView: () => ({ swap: true }) }) };
  const canvas = { width: 640, height: 400, getContext: t => t === 'webgpu' ? context : null };
  const adapter = { features: new Set(), limits: device.limits, info: { vendor: 'mock' }, requestDevice: async () => device };
  const gpu = { requestAdapter: async () => adapter, getPreferredCanvasFormat: () => 'bgra8unorm' };
  const backend = new WebGPUBackend(canvas, { gpu });
  await backend.initializeAsync();
  return { backend, device };
}
function pbrScene() {
  const scene = new Scene();
  scene.background = [0.4, 0.55, 0.7];
  scene.environmentAuto = { intensity: 0.8 };
  scene.add(new AmbientLight(0xffffff, 0.1));
  const sun = new DirectionalLight(0xffe2bd, 2.5, { direction: [-0.5, -0.8, -0.35], castShadow: true });
  scene.add(sun);
  const spot = new SpotLight(0xbfe0ff, 10, 30, { angle: 32, penumbra: 0.5, direction: [0.2, -1, 0.1] });
  spot.setPosition(-3, 5, 2);
  scene.add(spot);
  const S = 8, data = new Uint8Array(S * S * 4).fill(200);
  const tex = new Texture({ data, width: S, height: S }, { name: 't' });
  const geo = Geometry.sphere(1, 16, 12); geo.computeTangents();
  const mat = new Material({ color: '#d8b98a', pbr: true, metallic: 0.9, roughness: 0.35, map: tex, normalMap: tex, roughnessMap: tex, metallicMap: tex });
  const ball = new Mesh(geo, mat); ball.setPosition(0, 1, 0); ball.castShadow = true; ball.receiveShadow = true;
  scene.add(ball);
  const ground = new Mesh(Geometry.plane(20, 20), new Material({ color: '#8899aa', pbr: true, roughness: 0.9 }));
  ground.setRotationEuler(-Math.PI / 2, 0, 0); ground.receiveShadow = true;
  scene.add(ground);
  const cam = new PerspectiveCamera(50, 0.1, 100); cam.setPosition(0, 3, 8); cam.lookAt(0, 0.8, 0);
  return { scene, cam, mat };
}

test('WebGPU(mock): PBR+影+スポット+IBL+トーンマッピング/ブルームで描画し stats を出す', async () => {
  const { backend, device } = await mkBackend();
  const { scene, cam } = pbrScene();
  const post = new PostProcessPipeline();
  post.setEffect('toneMapping', { enabled: true, mode: 'aces', exposure: 1.1 });
  post.setEffect('bloom', { enabled: true, threshold: 0.85, intensity: 0.35, iterations: 2 });
  post.setEffect('vignette', { enabled: true }); // 未移植は正直に列挙される
  const ok = backend.render(scene, cam, { time: 0, shadows: true, shadowMapSize: 1024, postProcessing: post, quality: 'high' });
  assert.equal(ok, true);
  const st = backend.stats;
  assert.equal(st.drawCalls, 2);
  assert.equal(st.pbrDrawCalls, 2);
  assert.equal(st.shadows, true);
  assert.equal(st.shadowCascades, 1);
  assert.equal(st.shadowDrawCalls, 1);
  assert.equal(st.shadowMapSize, 1024);
  assert.ok(st.ibl.includes('equirect'), st.ibl);
  assert.ok(st.post.includes('tonemapping:aces') && st.post.includes('bloom'), st.post);
  assert.deepEqual(st.postUnsupported, ['vignette']);
  assert.ok(device.counts.passes >= 5, 'shadow+main+bloom(抽出+ぼかし)+post のパス数: ' + device.counts.passes);
  // 能力表も正直に
  const rendering = backend.capabilities.rendering;
  assert.equal(rendering.pbrDirectLight, true);
  assert.equal(rendering.directionalShadow, true);
  assert.equal(rendering.shadowCascades, false);
  assert.equal(rendering.pcss, false);
  assert.equal(rendering.anisotropy, false);
  backend.dispose();
});

test('WebGPU(mock): 同一材質100個で状態変更が描画数より大幅に少ない', async () => {
  const { backend, device } = await mkBackend();
  const scene = new Scene();
  scene.add(new AmbientLight(0xffffff, 0.3));
  const sun = new DirectionalLight(0xffffff, 2, { direction: [-0.5, -0.8, -0.3], castShadow: true });
  scene.add(sun);
  const geo = Geometry.box(0.5, 0.5, 0.5); geo.computeTangents();
  const mat = new Material({ color: '#c0c8d0', pbr: true, metallic: 0.8, roughness: 0.4 });
  for (let i = 0; i < 100; i++) {
    const m = new Mesh(geo, mat);
    m.setPosition((i % 10) - 5, Math.floor(i / 10) - 5, 0);
    m.castShadow = true; m.receiveShadow = true;
    scene.add(m);
  }
  const cam = new PerspectiveCamera(50, 0.1, 100); cam.setPosition(0, 0, 14); cam.lookAt(0, 0, 0);
  backend.render(scene, cam, { shadows: true, shadowMapSize: 512 }); // warmup
  const before = { ...device.counts };
  backend.render(scene, cam, { shadows: true, shadowMapSize: 512 });
  const st = backend.stats;
  assert.equal(st.drawCalls, 100);
  assert.equal(st.shadowDrawCalls, 100);
  // パイプライン/材質BG/頂点バッファの set は影+本パス合わせて数回だけ
  assert.ok(st.pipelineSets <= 4, 'pipelineSets=' + st.pipelineSets);
  assert.ok(st.materialBindGroupCacheHits >= 99, 'cacheHits=' + st.materialBindGroupCacheHits);
  assert.ok(st.stateChanges < 30, 'stateChanges=' + st.stateChanges);
  assert.ok(device.counts.setPipeline - before.setPipeline <= 4);
  backend.dispose();
});

/* ---------- フォールバック ---------- */

function fakeBackend({ ready = true, failInit = false } = {}) {
  return {
    ready, context: null, gl: null,
    initialize() { return this; },
    async initializeAsync() { if (failInit) throw new Error('adapter が取れませんでした（モック）'); this.ready = true; },
    dispose() {}, beginFrame() {}, endFrame() {}, render() {}, resize() {},
    createBuffer() {}, createTexture() {}, createShader() {}, createRenderTarget() {},
    capabilities: {}, statistics: {}
  };
}

test('フォールバック: 同期生成失敗でも非同期初期化失敗でも理由つきで WebGL2 へ', async () => {
  // 同期失敗（navigator.gpu 無し相当）
  const m1 = new BackendManager({
    canvas: {}, probe: { webgl2: () => true, webgpu: () => false },
    factories: {
      webgpu: () => { throw new Error('navigator.gpu がありません（モック）'); },
      webgl2: () => fakeBackend()
    }
  });
  const b1 = m1.create({ backend: 'webgpu', allowFallback: true });
  assert.ok(b1);
  assert.equal(m1.backendName, 'webgl2');
  assert.equal(m1.fallbackUsed, true);
  assert.ok(m1.fallbackReason.includes('navigator.gpu'), m1.fallbackReason);

  // 非同期初期化失敗（adapter null 相当）。キャンバス未消費なら落とせる
  const m2 = new BackendManager({
    canvas: {}, probe: { webgl2: () => true, webgpu: () => true },
    factories: {
      webgpu: () => fakeBackend({ ready: false, failInit: true }),
      webgl2: () => fakeBackend()
    }
  });
  const b2 = await m2.createAsync({ backend: 'webgpu', allowFallback: true });
  assert.ok(b2);
  assert.equal(m2.backendName, 'webgl2');
  assert.ok(m2.fallbackReason.includes('adapter'), m2.fallbackReason);
  assert.equal(m2.capabilities.fallbackReason, m2.fallbackReason);

  // allowFallback 無しでは理由つき例外（黙って落とさない）
  const m3 = new BackendManager({
    canvas: {}, probe: { webgl2: () => true, webgpu: () => true },
    factories: { webgpu: () => fakeBackend({ ready: false, failInit: true }), webgl2: () => fakeBackend() }
  });
  await assert.rejects(() => m3.createAsync({ backend: 'webgpu', allowFallback: false }), /adapter/);
});

/* ---------- WebGL2 高速化 ---------- */

function makeGL() {
  const counts = new Map(); let constId = 1; const consts = new Map();
  const special = {
    getExtension: () => null,
    getParameter: () => 8192,
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getShaderInfoLog: () => '', getProgramInfoLog: () => '',
    getUniformLocation: (p, n) => ({ p, n }),
    getAttribLocation: () => 0,
    checkFramebufferStatus: () => {
      if (!consts.has('FRAMEBUFFER_COMPLETE')) consts.set('FRAMEBUFFER_COMPLETE', constId++);
      return consts.get('FRAMEBUFFER_COMPLETE');
    },
    isContextLost: () => false,
    getError: () => 0,
    getQueryParameter: () => false
  };
  return new Proxy({}, {
    get(t, prop) {
      if (prop === '__counts') return counts;
      if (typeof prop !== 'string') return undefined;
      if (/^[A-Z][A-Z0-9_]*$/.test(prop)) {
        if (!consts.has(prop)) consts.set(prop, constId++);
        return consts.get(prop);
      }
      if (!t[prop]) {
        t[prop] = (...args) => {
          counts.set(prop, (counts.get(prop) || 0) + 1);
          if (special[prop]) return special[prop](...args);
          if (prop.startsWith('create')) return { kind: prop };
          return undefined;
        };
      }
      return t[prop];
    }
  });
}

test('WebGL2高速化: 同一PBR材質200個で uniform 再送がほぼ消える', () => {
  const gl = makeGL();
  const canvas = { width: 640, height: 400, getContext: () => gl };
  const r = new WebGL2Renderer(canvas, {});
  const scene = new Scene();
  scene.background = [0.1, 0.1, 0.12];
  scene.add(new AmbientLight(0xffffff, 0.4));
  scene.add(new DirectionalLight(0xffffff, 1.5, { direction: [-0.5, -0.8, -0.3], castShadow: true }));
  const S = 8, data = new Uint8Array(S * S * 4).fill(200);
  const tex = new Texture({ data, width: S, height: S }, { name: 't' });
  const geo = Geometry.box(0.5, 0.5, 0.5); geo.computeTangents();
  const mat = new Material({
    color: '#c0c8d0', pbr: true, metallic: 0.8, roughness: 0.4,
    map: tex, normalMap: tex, roughnessMap: tex, metallicMap: tex, aoMap: tex, emissiveMap: tex
  });
  for (let i = 0; i < 200; i++) {
    const m = new Mesh(geo, mat);
    m.setPosition((i % 20) - 10, Math.floor(i / 20) - 5, 0);
    m.castShadow = true; m.receiveShadow = true;
    scene.add(m);
  }
  const cam = new PerspectiveCamera(50, 0.1, 500); cam.setPosition(0, 4, 24); cam.lookAt(0, 0, 0);
  r.render(scene, cam, { time: 0, shadows: true, shadowMapSize: 1024 }); // warmup
  gl.__counts.clear();
  r.render(scene, cam, { time: 0.016, shadows: true, shadowMapSize: 1024 });
  const st = r.stats;
  assert.equal(st.drawCalls, 200);
  assert.equal(st.shadowDrawCalls, 200);
  // 従来は uniform1f が約2000回/フレーム。キャッシュ後は数十回以下
  assert.ok((gl.__counts.get('uniform1f') || 0) < 60, 'uniform1f=' + gl.__counts.get('uniform1f'));
  assert.ok(st.materialCacheHits >= 199, 'materialCacheHits=' + st.materialCacheHits);
  assert.ok(st.stateChanges < 40, 'stateChanges=' + st.stateChanges);
  assert.ok(st.uniformUploads < 700, 'uniformUploads=' + st.uniformUploads); // model/normalMat/影model 600 + 材質数回（従来は材質だけで約2400）

  // 材質値を変えたら再送される（キャッシュが古い値を掴まない）
  gl.__counts.clear();
  mat.roughness = 0.9;
  r.render(scene, cam, { time: 0.032, shadows: true, shadowMapSize: 1024 });
  assert.ok((gl.__counts.get('uniform1f') || 0) >= 5, '変更後は再送される');
  assert.ok(r.stats.materialCacheMisses >= 1);
});

test('プログラムキー: ビットマスクが一意で未知フラグは文字列へ落ちる', () => {
  assert.ok(PROGRAM_FLAG_ORDER.length <= 53);
  const a = programFlagMask({ PBR: true, MAP: true });
  const b = programFlagMask({ MAP: true, PBR: true });
  const c = programFlagMask({ PBR: true });
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.equal(programFlagMask({}), 0);
  assert.equal(programFlagMask({ UNKNOWN_FLAG_XYZ: true }), null);
});
