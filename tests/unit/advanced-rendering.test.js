/*
 * Advanced Rendering 統合ファサードの単体テスト（P4-D）。
 * 実 GPU の描画統合は tests/browser/run-final-qa.mjs で検証する。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AdvancedRenderingManager, ADVANCED_RENDERING_MODES, ADVANCED_RENDERING_FEATURES, ADVANCED_RENDERING_PIPELINE
} from '../../src/advanced-rendering.js';

function mkEngine(gpu = true) {
  const calls = { culling: [], gpuDriven: [], meshlets: [], skinning: [] };
  const engine = {
    backendName: gpu ? 'webgpu' : 'webgl2',
    renderer: { computeSupported: gpu, _hzb: null },
    culling: {
      setMode: m => calls.culling.push(['mode', m]), setFrustumCulling: v => calls.culling.push(['frustum', v]), setOcclusionMode: m => calls.culling.push(['occlusion', m]),
      describe: () => ({ requested: 'gpu', effective: gpu ? 'gpu' : 'cpu', occlusionRequested: 'gpu', occlusionEffective: gpu ? 'gpu' : 'off', occlusionFallbackReason: gpu ? null : 'WebGL2', hzb: false }),
      ready: async () => { }
    },
    gpuDriven: { setMode: m => calls.gpuDriven.push(['mode', m]), setOptions: o => calls.gpuDriven.push(['options', o]) },
    meshlets: { setMode: m => calls.meshlets.push(['mode', m]), setOptions: o => calls.meshlets.push(['options', o]), meshes: new Set(), ready: async () => { } },
    skinning: { defaultMode: 'auto', systems: new Set() },
    getStats: () => ({ drawCalls: 3, triangles: 10, fps: 60, renderMs: 1 })
  };
  return { engine, calls };
}

test('Advanced: capabilities は WebGPU / WebGL2 の実状を反映する', () => {
  const a = new AdvancedRenderingManager(mkEngine(true).engine).capabilities;
  assert.equal(a.backend, 'webgpu'); assert.equal(a.webgpu, true); assert.equal(a.compute, true);
  assert.equal(a.particles, 'gpu'); assert.equal(a.occlusionCulling, 'gpu'); assert.equal(a.gpuDrivenRendering, 'gpu');
  assert.equal(a.indirectDrawing, true); assert.equal(a.hzb, 'gpu');
  const b = new AdvancedRenderingManager(mkEngine(false).engine).capabilities;
  assert.equal(b.backend, 'webgl2'); assert.equal(b.compute, false);
  assert.equal(b.particles, 'unsupported'); assert.equal(b.gpuDrivenRendering, 'unsupported');
  assert.equal(b.occlusionCulling, 'off'); assert.equal(b.skinning, 'cpu');
});

test('Advanced: setMode は全 Manager へ伝播し、WebGL2 では cpu になる', () => {
  const { engine, calls } = mkEngine(true);
  const mgr = new AdvancedRenderingManager(engine);
  assert.deepEqual(ADVANCED_RENDERING_MODES, ['auto', 'gpu', 'cpu']);
  mgr.setMode('gpu');
  assert.deepEqual(calls.culling.at(-1), ['mode', 'gpu']);
  assert.deepEqual(calls.gpuDriven.at(-1), ['mode', 'gpu']);
  assert.deepEqual(calls.meshlets.at(-1), ['mode', 'gpu']);
  assert.equal(engine.skinning.defaultMode, 'gpu');
  mgr.setMode('auto');
  assert.equal(engine.skinning.defaultMode, 'auto');
  assert.throws(() => mgr.setMode('nope'), RangeError);
  const gl = mkEngine(false);
  const g = new AdvancedRenderingManager(gl.engine);
  g.setMode('gpu');
  assert.equal(g.effectiveMode, 'cpu');
});

test('Advanced: setFeatures は Culling / Meshlet / GPU Driven の設定へ伝播', () => {
  const { engine, calls } = mkEngine(true);
  const mgr = new AdvancedRenderingManager(engine);
  assert.deepEqual(ADVANCED_RENDERING_FEATURES, ['frustum', 'occlusion', 'meshlet', 'cluster', 'normalCone', 'lod', 'indirect', 'particles', 'skinning']);
  mgr.setFeatures({ occlusion: false, frustum: false, lod: false, indirect: false });
  assert.deepEqual(calls.culling.filter(c => c[0] === 'occlusion').at(-1), ['occlusion', 'off']);
  assert.deepEqual(calls.culling.filter(c => c[0] === 'frustum').at(-1), ['frustum', false]);
  const mo = calls.meshlets.filter(c => c[0] === 'options').at(-1)[1];
  assert.equal(mo.lod, false); assert.equal(mo.occlusion, false); assert.equal(mo.frustum, false);
  const go = calls.gpuDriven.filter(c => c[0] === 'options').at(-1)[1];
  assert.equal(go.indirect, false); assert.equal(go.lod, false);
  mgr.setFeatures({ occlusion: true });
  assert.deepEqual(calls.culling.filter(c => c[0] === 'occlusion').at(-1), ['occlusion', 'gpu']);
  assert.throws(() => mgr.setFeatures({ nope: true }), RangeError);
});

test('Advanced: pipelineOrder は 12 段階を定義する', () => {
  assert.equal(ADVANCED_RENDERING_PIPELINE.length, 12);
  assert.equal(ADVANCED_RENDERING_PIPELINE[0], 'scene-update');
  assert.equal(ADVANCED_RENDERING_PIPELINE[11], 'final-rendering');
  assert.ok(ADVANCED_RENDERING_PIPELINE.includes('hzb-generation'));
  assert.ok(ADVANCED_RENDERING_PIPELINE.includes('draw-command-generation'));
});

test('Advanced: stats は空のサブシステムでも安全で、dispose 後は E_DISPOSED', async () => {
  const { engine } = mkEngine(true);
  const mgr = new AdvancedRenderingManager(engine);
  const s = await mgr.stats();
  assert.equal(s.backend, 'webgpu'); assert.equal(s.effectiveMode, 'auto');
  assert.equal(s.rendering.drawCalls, 3);
  assert.equal(s.measured.readback, true);
  assert.equal(typeof s.estimated.vertexInvocations, 'number');
  assert.equal(mgr.dispose(), true); assert.equal(mgr.dispose(), false);
  await assert.rejects(() => mgr.stats(), e => e.code === 'E_DISPOSED');
});
