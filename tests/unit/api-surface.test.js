import test from 'node:test';
import assert from 'node:assert/strict';
import * as ME from '../../src/index.js';

test('API: 3.0 拡張の公開名が named export と default API の両方にある', () => {
  const names = ['ModuleManager', 'MODULE_STATE', 'Config', 'Logger', 'LOG_LEVELS', 'API_VERSION', 'ENGINE_VERSION', 'isApiCompatible', 'parseVersion', 'formatVersion',
    'parseSTL', 'exportSTL', 'isBinarySTL', 'parsePLY', 'parseGLB', 'parseGLTF', 'gltfMaterialToOptions', 'parseHDR',
    'SAPBroadphase', 'CCDSolver', 'TwoBoneIK', 'SoftwareOcclusionCuller',
    'RendererBackend', 'RENDERER_INTERFACE', 'assertRendererBackend', 'BackendManager', 'BACKEND_STATUS', 'BACKEND_ORDER', 'WebGL2Backend',
    'CAPABILITY_TIER', 'WEBGL2_EXTENSIONS', 'detectWebGL2Capabilities', 'detectEnvironmentCapabilities', 'summarizeCapabilities',
    'ResourceRegistry', 'BackendResource', 'BufferResource', 'TextureResource', 'ShaderResource', 'RenderTargetResource',
    // 統合（2026-12-28）: ibl analytic / rain / transparent / water・glass・mirror 純粋関数
    'ANALYTIC_ENV_DEFAULTS', 'normalizeAnalyticEnvironmentOptions', 'analyticSkyColor', 'analyticEnvironmentData', 'deriveAnalyticEnvironment', 'analyticEnvironmentKey',
    'rainNearFade', 'rainStreakFade', 'rainStreakWidth', 'RAIN_FADE_BANDS', 'rainFadeBand', 'rainWindGust', 'rainSplashStyle', 'rainRippleStyle',
    'clamp01', 'clampRange', 'fresnelF0FromIOR', 'fresnelFromIOR', 'surfacePlaneNormal', 'reflectionPlaneForMesh', 'obliqueClipProjection', 'panelEdgeFactor',
    'waterReflectionWeight', 'waterShallowColor', 'sunGlitterFactor', 'waterFresnel', 'waterPhysicalFresnel',
    'glassFresnel', 'glassReflectionWeight', 'glassEdgeFactor', 'mirrorEdgeFactor'];
  for (const n of names) { assert.ok(n in ME, 'named export に無い: ' + n); assert.ok(n in ME.default, 'default API に無い: ' + n); }
  assert.equal(ME.version, '3.0.0'); assert.equal(ME.API_VERSION, '3.0'); assert.equal(ME.ENGINE_VERSION, '3.0.0');
  assert.ok(ME.isApiCompatible('3.0')); assert.ok(!ME.isApiCompatible('2.0'));
  // named export と default 名前空間は一致していること（公開漏れ防止）
  assert.deepEqual(Object.keys(ME.default).sort(), Object.keys(ME).filter(k => k !== 'default').sort());
});

test('API: Geometry の新プリミティブとメソッドが公開されている', () => {
  for (const n of ['torus', 'cone', 'capsule', 'circle', 'ring']) assert.equal(typeof ME.Geometry[n], 'function', n);
  const g = ME.Geometry.box();
  for (const n of ['applyMatrix', 'weldVertices', 'toNonIndexed', 'flipWinding']) assert.equal(typeof g[n], 'function', n);
  assert.ok(ME.Skeleton.prototype.solveIK);
});
