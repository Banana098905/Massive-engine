import test from 'node:test';
import assert from 'node:assert/strict';
import { RendererBackend, RENDERER_INTERFACE, assertRendererBackend } from '../../src/render/interface.js';
import { BackendManager, BACKEND_STATUS } from '../../src/render/backend-manager.js';
import { detectWebGL2Capabilities, detectEnvironmentCapabilities, CAPABILITY_TIER } from '../../src/render/capabilities.js';
import { ResourceRegistry, BufferResource, TextureResource } from '../../src/render/resources.js';
import { WebGL2Backend } from '../../src/render/backends/webgl2.js';
import { WebGL2Renderer } from '../../src/renderer.js';

class FakeBackend extends RendererBackend {
  static backendName = 'webgl2';
  constructor() { super(); this.initCalls = 0; this.disposeCalls = 0; }
  initialize(ctx) { this.initCalls++; return super.initialize(ctx); }
  dispose() { this.disposeCalls++; super.dispose(); }
  render() { return true; }
  resize(w, h) { return { width: w, height: h }; }
  get capabilities() { return { backend: 'webgl2', limits: { maxTextureSize: 4096 }, extensions: {}, features: { core: {}, enhanced: {}, optional: {} }, tiers: { core: [], enhanced: [], optional: [] } }; }
  get statistics() { return { backend: 'webgl2', frames: 0 }; }
}

test('Renderer Interface: 必須メソッド・プロパティを検証できる', () => {
  for (const m of ['initialize', 'dispose', 'beginFrame', 'endFrame', 'render', 'resize', 'createBuffer', 'createTexture', 'createShader', 'createRenderTarget']) assert.ok(RENDERER_INTERFACE.required.includes(m), m);
  assert.equal(assertRendererBackend(new FakeBackend()), true);
  assert.throws(() => assertRendererBackend({}, { name: 'x' }), e => e instanceof TypeError && /x:/.test(e.message) && /render/.test(e.message));
  assert.equal(CAPABILITY_TIER.CORE, 'core'); assert.equal(CAPABILITY_TIER.ENHANCED, 'enhanced'); assert.equal(CAPABILITY_TIER.OPTIONAL, 'optional');
});

test('BackendManager: Node（WebGL2 なし）では auto も明示 webgl2 も E_BACKEND_UNAVAILABLE', () => {
  const mm = new BackendManager();
  assert.throws(() => mm.create(), e => e.code === 'E_BACKEND_UNAVAILABLE');
  assert.throws(() => mm.create({ backend: 'webgl2' }), e => e.code === 'E_BACKEND_UNAVAILABLE');
});

test('BackendManager: native は未実装として明示エラー、webgpu は API が無ければ明示エラー（偽装しない）', () => {
  const mm = new BackendManager({ probe: { webgl2: () => true }, factories: { webgl2: () => new FakeBackend() } });
  assert.throws(() => mm.create({ backend: 'native' }), e => e.code === 'E_BACKEND_UNAVAILABLE' && /未実装/.test(e.message));
  assert.equal(mm.backend, null);
  assert.equal(mm.status('native'), BACKEND_STATUS.NOT_IMPLEMENTED);
  assert.equal(mm.status('webgpu'), BACKEND_STATUS.UNAVAILABLE); // 実装はあるが navigator.gpu が無い
  assert.equal(mm.list().find(b => b.name === 'webgpu').implemented, true);
  assert.throws(() => mm.create({ backend: 'webgpu' }), e => e.code === 'E_WEBGPU_UNAVAILABLE');
  assert.throws(() => mm.create({ backend: 'metal' }), e => e.code === 'E_BACKEND_INVALID');
});

test('BackendManager: backendPreference で WebGPU 優先と WebGL2 優先を切り替え、createAsync が非同期初期化を待つ', async () => {
  class AsyncBackend extends FakeBackend {
    static backendName = 'webgpu';
    constructor() { super(); this.ready = false; this.asyncCalls = 0; }
    async initializeAsync() { this.asyncCalls++; this.ready = true; return this; }
  }
  const mk = preference => new BackendManager({
    preference, probe: { webgl2: () => true },
    factories: { webgl2: () => new FakeBackend(), webgpu: () => new AsyncBackend() }
  });
  const a = mk(['webgl2', 'webgpu']); const ba = a.create(); assert.equal(a.backendName, 'webgl2');
  const b = mk(['webgpu', 'webgl2']); const bb = await b.createAsync(); assert.equal(b.backendName, 'webgpu'); assert.equal(bb.asyncCalls, 1); assert.equal(bb.ready, true);
  void ba;
});

test('BackendManager: auto は利用可能な WebGL2 を選び、二重生成しない', () => {
  const mm = new BackendManager({ probe: { webgl2: () => true }, factories: { webgl2: () => new FakeBackend() } });
  const b = mm.create();
  assert.equal(b, mm.backend); assert.equal(mm.backendName, 'webgl2'); assert.equal(b.initCalls, 1);
  assert.equal(mm.create(), b); assert.equal(b.initCalls, 1, '二重初期化された');
  assert.throws(() => mm.create({ backend: 'webgpu' }), e => e.code === 'E_BACKEND_STATE');
  const list = mm.list(); assert.equal(list.find(x => x.name === 'webgl2').available, true); assert.equal(list.find(x => x.name === 'webgpu').implemented, true); assert.equal(list.find(x => x.name === 'webgpu').status, 'unavailable');
  const caps = mm.capabilities; assert.equal(caps.environment.webgpuBackend, false); assert.equal(caps.environment.nativeBackend, false); assert.equal(caps.selected, 'webgl2'); assert.deepEqual(caps.preference, ['webgl2', 'webgpu', 'native']);
  mm.dispose(); assert.equal(b.disposeCalls, 1); mm.dispose(); assert.equal(b.disposeCalls, 1, '二重破棄');
});

test('BackendManager: allowFallback:true のときだけ別バックエンドへフォールバックしイベントを出す', () => {
  const mm = new BackendManager({ probe: { webgl2: () => true }, factories: { webgl2: () => new FakeBackend() } });
  const events = []; mm.on('fallback', e => events.push(e));
  const b = mm.create({ backend: 'native', allowFallback: true });
  assert.equal(b, mm.backend); assert.equal(mm.backendName, 'webgl2'); assert.equal(mm.fallbackUsed, true);
  assert.equal(events.length, 1); assert.equal(events[0].requested, 'native'); assert.equal(events[0].used, 'webgl2'); assert.match(events[0].reason, /未実装/);
  // webgpu は実装済みだが、この環境では API が無いので同じく明示許可時だけ落ちる
  const mm2 = new BackendManager({ probe: { webgl2: () => true }, factories: { webgl2: () => new FakeBackend() } });
  const ev2 = []; mm2.on('fallback', e => ev2.push(e));
  mm2.create({ backend: 'webgpu', allowFallback: true });
  assert.equal(mm2.backendName, 'webgl2'); assert.equal(ev2.length, 1); assert.equal(ev2[0].requested, 'webgpu');
});

test('Capability Detection: 3 段階に分類し、実測した limits / extensions を入れる', () => {
  const K = { MAX_TEXTURE_SIZE: 1, MAX_CUBE_MAP_TEXTURE_SIZE: 2, MAX_RENDERBUFFER_SIZE: 3, MAX_3D_TEXTURE_SIZE: 4, MAX_ARRAY_TEXTURE_LAYERS: 5, MAX_TEXTURE_IMAGE_UNITS: 6, MAX_VERTEX_TEXTURE_IMAGE_UNITS: 7, MAX_COMBINED_TEXTURE_IMAGE_UNITS: 8, MAX_VERTEX_ATTRIBS: 9, MAX_VARYING_VECTORS: 10, MAX_FRAGMENT_UNIFORM_VECTORS: 11, MAX_VERTEX_UNIFORM_VECTORS: 12, MAX_UNIFORM_BLOCK_SIZE: 13, MAX_ELEMENTS_INDICES: 14, MAX_ELEMENTS_VERTICES: 15, MAX_SAMPLES: 16, MAX_COLOR_ATTACHMENTS: 17, MAX_DRAW_BUFFERS: 18 };
  const aniso = { MAX_TEXTURE_MAX_ANISOTROPY_EXT: 337 };
  const gl = Object.assign({}, K, {
    getParameter(p) { if (p === 337) return 16; return p * 10; },
    getExtension(name) { return name === 'EXT_texture_filter_anisotropic' ? aniso : null; }
  });
  const caps = detectWebGL2Capabilities(gl);
  assert.equal(caps.backend, 'webgl2'); assert.equal(caps.limits.maxTextureSize, 10); assert.equal(caps.limits.maxDrawBuffers, 180); assert.equal(caps.limits.maxAnisotropy, 16);
  assert.equal(caps.features.core.textured2D, true); assert.equal(caps.features.enhanced.transformFeedback, true); assert.equal(caps.features.enhanced.computeShaders, false);
  assert.equal(caps.features.optional.anisotropicFiltering, true); assert.equal(caps.features.optional.timerQueries, false);
  assert.ok(caps.tiers.core.includes('textured2D') && caps.tiers.enhanced.includes('transformFeedback') && caps.tiers.optional.includes('anisotropicFiltering'));
  assert.equal(caps.environment.webgpuBackend, false); assert.equal(caps.environment.nativeBackend, false);
  const env = detectEnvironmentCapabilities({ webgl2: true });
  assert.equal(env.webgl2, true); assert.equal(env.webgpuBackend, false); assert.equal(env.nativeBackend, false); assert.equal(env.platform, 'node');
});

test('Resource Abstraction: レジストリが追跡・冪等解放・一括解放する', () => {
  const reg = new ResourceRegistry(), released = [];
  const r1 = new BufferResource('h1', { bytes: 12, release: () => released.push('b') });
  const r2 = new TextureResource('h2', { bytes: 8, release: () => released.push('t') });
  reg.add(r1); reg.add(r2);
  assert.equal(reg.size, 2); assert.equal(reg.bytes, 20);
  assert.equal(r2.valid, true); assert.equal(reg.markLost('ctx lost'), 2); assert.equal(r2.valid, false); assert.equal(r2.lostReason, 'ctx lost');
  assert.equal(r1.dispose(), true); assert.deepEqual(released, ['b']); assert.equal(reg.size, 1);
  assert.equal(r1.dispose(), false); assert.deepEqual(released, ['b'], '二重解放');
  assert.equal(reg.disposeAll(), 1); assert.deepEqual(released, ['b', 't']); assert.equal(reg.stats().alive, 0); assert.equal(reg.stats().disposed, 2);
});

test('WebGL2 Backend は WebGL2Renderer を継承し、共通インターフェースを満たす構造になっている', () => {
  assert.ok(WebGL2Backend.prototype instanceof WebGL2Renderer);
  assert.equal(typeof WebGL2Backend, 'function');
  for (const m of RENDERER_INTERFACE.required) assert.equal(typeof (WebGL2Backend.prototype[m] || WebGL2Renderer.prototype[m]), 'function', m);
});
