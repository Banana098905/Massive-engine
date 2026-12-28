/*
 * Advanced Rendering 統合ファサード（P4-D）。
 *
 * P4-A（Occlusion / HZB）、P4-B（Meshlet / Cluster）、P4-C（GPU Driven Rendering）と
 * P3 系（Particle / Skinning / Compute）の設定・能力・統計を 1 か所で扱う。
 * 各 Manager の実装を置き換えず、設定を一貫して伝播し、実際の effectiveMode を公開する。
 *
 *   engine.advanced.setMode('auto');
 *   engine.advanced.setFeatures({ occlusion: true, meshlet: true, lod: true, indirect: true });
 *   const stats = await engine.advanced.stats();
 *
 * WebGL2 では Compute 依存機能を実行しない（capabilities と effectiveMode で明示）。
 */
import { MassiveEngineError } from './util.js';

export const ADVANCED_RENDERING_MODES = Object.freeze(['auto', 'gpu', 'cpu']);
export const ADVANCED_RENDERING_FEATURES = Object.freeze(['frustum', 'occlusion', 'meshlet', 'cluster', 'normalCone', 'lod', 'indirect', 'particles', 'skinning']);

/** Renderer 内の処理順（ドキュメントとテストの単一の真実）。 */
export const ADVANCED_RENDERING_PIPELINE = Object.freeze([
  'scene-update', 'gpu-scene-data-update', 'frustum-culling', 'meshlet-cluster-culling',
  'normal-cone-culling', 'hzb-generation', 'occlusion-culling', 'lod-selection',
  'visibility-buffer', 'draw-command-generation', 'indirect-drawing', 'final-rendering'
]);

export class AdvancedRenderingManager {
  constructor(engine) {
    if (!engine || !engine.renderer) throw new TypeError('AdvancedRenderingManager: Engine が必要です。');
    this.engine = engine;
    this._mode = 'auto';
    this.features = { frustum: true, occlusion: true, meshlet: true, cluster: true, normalCone: true, lod: true, indirect: true, particles: true, skinning: true };
    this.disposed = false;
  }
  get backendName() { return this.engine.backendName; }
  get gpuSupported() { const r = this.engine.renderer; return !!(r && r.computeSupported); }
  /** 実際のバックエンド能力。未対応を対応済みと表示しない。 */
  get capabilities() {
    const gpu = this.gpuSupported;
    return Object.freeze({
      backend: this.backendName,
      webgpu: this.backendName === 'webgpu',
      webgl2: this.backendName === 'webgl2',
      compute: gpu,
      particles: gpu ? 'gpu' : 'unsupported',
      skinning: gpu ? 'gpu' : 'cpu',
      frustumCulling: 'cpu',
      occlusionCulling: gpu ? 'gpu' : 'off',
      meshletCulling: gpu ? 'gpu' : 'cpu-data-only',
      clusterCulling: gpu ? 'gpu' : 'cpu',
      normalConeCulling: gpu ? 'gpu' : 'cpu',
      lodSelection: gpu ? 'gpu' : 'cpu',
      gpuDrivenRendering: gpu ? 'gpu' : 'unsupported',
      indirectDrawing: gpu,
      hzb: gpu ? 'gpu' : 'off'
    });
  }
  get mode() { return this._mode; }
  get effectiveMode() { return this.gpuSupported ? this._mode : 'cpu'; }
  get pipelineOrder() { return ADVANCED_RENDERING_PIPELINE; }

  setMode(mode) {
    if (!ADVANCED_RENDERING_MODES.includes(mode)) throw new RangeError('AdvancedRenderingManager.setMode: ' + mode + ' は未対応です（' + ADVANCED_RENDERING_MODES.join(', ') + '）。');
    this._mode = mode;
    const e = this.engine, m = mode === 'cpu' ? 'cpu' : mode === 'gpu' ? 'gpu' : 'auto';
    if (e.culling) e.culling.setMode(m);
    if (e.gpuDriven) e.gpuDriven.setMode(m);
    if (e.meshlets) e.meshlets.setMode(m);
    if (e.skinning) e.skinning.defaultMode = m;
    return this;
  }

  setFeatures(partial = {}) {
    for (const k of Object.keys(partial)) if (!ADVANCED_RENDERING_FEATURES.includes(k)) throw new RangeError('AdvancedRenderingManager.setFeatures: 未知の機能 ' + k + '。');
    Object.assign(this.features, partial);
    this._applyFeatures();
    return this;
  }

  _applyFeatures() {
    const e = this.engine, f = this.features;
    if (e.culling) {
      e.culling.setFrustumCulling(!!f.frustum);
      e.culling.setOcclusionMode(f.occlusion ? 'gpu' : 'off');
    }
    if (e.meshlets) e.meshlets.setOptions({ frustum: f.frustum, occlusion: f.occlusion, normalCone: f.normalCone, lod: f.lod });
    if (e.gpuDriven) e.gpuDriven.setOptions({ frustum: f.frustum, occlusion: f.occlusion, normalCone: f.normalCone, lod: f.lod, indirect: f.indirect, meshlet: f.meshlet });
  }

  /** GPU パイプライン（HZB / Culling / Meshlet / GPU Driven）の準備完了を待つ。 */
  async ready() {
    const jobs = [];
    if (this.engine.culling) jobs.push(this.engine.culling.ready());
    if (this.engine.meshlets) jobs.push(this.engine.meshlets.ready());
    if (this.engine.gpuDriven && this.engine.gpuDriven.scene) jobs.push(Promise.resolve());
    await Promise.all(jobs);
    return this;
  }

  /** 各 GPU 機能の実測統計を集約する。readback を含むため毎フレーム呼ばない。 */
  async stats() {
    if (this.disposed) throw new MassiveEngineError('AdvancedRenderingManager は破棄済みです。', 'E_DISPOSED');
    const e = this.engine, out = {
      backend: this.backendName, mode: this._mode, effectiveMode: this.effectiveMode,
      capabilities: this.capabilities, features: Object.assign({}, this.features), measured: {}, estimated: {}
    };
    const r = e.renderer;
    if (e.culling) {
      const d = e.culling.describe();
      out.culling = { requested: d.requested, effective: d.effective, occlusionRequested: d.occlusionRequested, occlusionEffective: d.occlusionEffective, occlusionFallbackReason: d.occlusionFallbackReason, hzb: !!r._hzb, hzbMips: r._hzb ? r._hzb.mipCount : 0 };
    }
    if (e.gpuDriven && e.gpuDriven.scene && e.gpuDriven.scene.commands) {
      const s = await e.gpuDriven.readStats();
      out.gpuDriven = { objects: e.gpuDriven.scene.objectCount, visibleMeshlets: s.visibleMeshlets, occluded: s.occluded, overflow: s.overflow, visibleTriangles: s.visibleTriangles, lodSwitches: s.lodSwitches, cpuMs: e.gpuDriven.lastCpuMs };
    }
    if (e.meshlets && e.meshlets.meshes && e.meshlets.meshes.size) {
      let total = 0, visible = 0, triangles = 0;
      if (typeof r.readMeshletCullingStats === 'function') for (const mesh of e.meshlets.meshes) { const st = await r.readMeshletCullingStats(mesh); if (st) { total += st.total; visible += st.visible; triangles += st.visibleTriangles; } }
      out.meshlets = { meshes: e.meshlets.meshes.size, total, visible, triangles };
    }
    if (e.particles && e.particles.systems && e.particles.systems.size) {
      let capacity = 0, active = 0;
      for (const sys of e.particles.systems) { capacity += sys.capacity; try { active += (await sys.readStats()).active; } catch (_) { /* lost */ } }
      out.particles = { systems: e.particles.systems.size, capacity, active };
    }
    if (e.skinning && e.skinning.systems && e.skinning.systems.size) {
      let vertices = 0, dispatches = 0;
      for (const sys of e.skinning.systems) { const st = await sys.readStats(); vertices += st.vertexCount; dispatches += st.dispatches; }
      out.skinning = { systems: e.skinning.systems.size, vertices, dispatches };
    }
    const frame = typeof e.getStats === 'function' ? e.getStats() : {};
    out.rendering = { drawCalls: frame.drawCalls || 0, triangles: frame.triangles || 0, fps: frame.fps || 0, renderMs: frame.renderMs || 0 };
    out.measured = { gpuTimestamp: !!(r && (r.cullingTiming || r.skinningTiming || r.gpuDrivenTiming)), readback: true };
    out.estimated = { vertexInvocations: out.gpuDriven ? (out.gpuDriven.visibleMeshlets * 3) : 0 };
    return out;
  }

  dispose() { if (this.disposed) return false; this.disposed = true; return true; }
}
