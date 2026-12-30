/*
 * GPU / 実行環境の能力検出。
 *
 * 3 段階に分類する:
 *   core     … WebGL2 と WebGPU の両方で使う基本機能
 *   enhanced … バックエンド固有に高度化される機能（WebGL2: transform feedback、WebGPU: compute/storage）
 *   optional … GPU・ブラウザ・拡張に依存して可否が変わる機能
 *
 * 実際に取得できた値だけを入れ、取れないものは安全な既定値にする。WebGPU は
 * 「API があるか」と「バックエンドが実装済みか」を別々に持つ（未実装を available と偽らない）。
 */
import { API_VERSION } from '../core/version.js';

export const CAPABILITY_TIER = Object.freeze({ CORE: 'core', ENHANCED: 'enhanced', OPTIONAL: 'optional' });

/** WebGL2 で問い合わせる拡張。 */
export const WEBGL2_EXTENSIONS = Object.freeze([
  'EXT_texture_filter_anisotropic', 'EXT_disjoint_timer_query_webgl2', 'EXT_color_buffer_float', 'EXT_color_buffer_half_float',
  'OES_texture_float_linear', 'EXT_texture_compression_rgtc', 'EXT_texture_compression_bptc',
  'WEBGL_compressed_texture_s3tc', 'WEBGL_compressed_texture_astc', 'WEBGL_compressed_texture_etc', 'WEBGL_compressed_texture_pvrtc',
  'KHR_parallel_shader_compile', 'OVR_multiview2', 'WEBGL_multi_draw', 'EXT_depth_clamp', 'WEBGL_clip_cull_distance'
]);

const COMPRESSED_EXTENSIONS = ['EXT_texture_compression_rgtc', 'EXT_texture_compression_bptc', 'WEBGL_compressed_texture_s3tc', 'WEBGL_compressed_texture_astc', 'WEBGL_compressed_texture_etc', 'WEBGL_compressed_texture_pvrtc'];

/**
 * 環境（WebGPU API の有無など）。WebGL2 は実際にコンテキストを作れるか分からないので外から渡す。
 * backend は「選択中/対象のバックエンド名」。webgpuBackend / nativeBackend は
 * 「エンジンに実装があるか」ではなく「いまそのバックエンドを使っているか」を表す。
 * API の存在（webgpuApi）とは独立。
 */
export function detectEnvironmentCapabilities({ webgl2 = null, backend = null } = {}) {
  const nav = typeof navigator !== 'undefined' ? navigator : {};
  const gpu = !!nav.gpu;
  return {
    apiVersion: API_VERSION,
    webgl2: webgl2 === null ? null : !!webgl2,
    webgpuApi: gpu,                       // ブラウザが WebGPU API を持つか
    webgl2Backend: backend === 'webgl2',   // 現在のバックエンド
    webgpuBackend: backend === 'webgpu',
    nativeBackend: backend === 'native',
    worker: typeof Worker !== 'undefined',
    offscreenCanvas: typeof OffscreenCanvas !== 'undefined',
    devicePixelRatio: typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1,
    platform: typeof process !== 'undefined' && process.versions && process.versions.node ? 'node' : 'browser'
  };
}

/**
 * WebGL2 コンテキストから能力を取得する。gl は WebGL2RenderingContext 互換のオブジェクト。
 * 取得に失敗した値は既定値（0/false）になり、例外は投げない。
 */
export function detectWebGL2Capabilities(gl) {
  if (!gl) throw new TypeError('detectWebGL2Capabilities: WebGL2 コンテキストが必要です。');
  const get = (name, fallback = 0) => {
    const p = gl[name];
    if (p === undefined || p === null) return fallback;
    try { const v = gl.getParameter(p); return v === null || v === undefined ? fallback : v; } catch (_) { return fallback; }
  };
  const extensions = {};
  for (const name of WEBGL2_EXTENSIONS) { try { extensions[name] = !!gl.getExtension(name); } catch (_) { extensions[name] = false; } }
  let maxAnisotropy = 0;
  if (extensions['EXT_texture_filter_anisotropic']) {
    try { const e = gl.getExtension('EXT_texture_filter_anisotropic'); if (e) maxAnisotropy = gl.getParameter(e.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 0; } catch (_) { maxAnisotropy = 0; }
  }
  const limits = {
    maxTextureSize: get('MAX_TEXTURE_SIZE'),
    maxCubeMapTextureSize: get('MAX_CUBE_MAP_TEXTURE_SIZE'),
    maxRenderbufferSize: get('MAX_RENDERBUFFER_SIZE'),
    max3DTextureSize: get('MAX_3D_TEXTURE_SIZE'),
    maxArrayTextureLayers: get('MAX_ARRAY_TEXTURE_LAYERS'),
    maxTextureUnits: get('MAX_TEXTURE_IMAGE_UNITS'),
    maxVertexTextureUnits: get('MAX_VERTEX_TEXTURE_IMAGE_UNITS'),
    maxCombinedTextureUnits: get('MAX_COMBINED_TEXTURE_IMAGE_UNITS'),
    maxVertexAttribs: get('MAX_VERTEX_ATTRIBS'),
    maxVaryingVectors: get('MAX_VARYING_VECTORS'),
    maxFragmentUniformVectors: get('MAX_FRAGMENT_UNIFORM_VECTORS'),
    maxVertexUniformVectors: get('MAX_VERTEX_UNIFORM_VECTORS'),
    maxUniformBlockSize: get('MAX_UNIFORM_BLOCK_SIZE'),
    maxElementsIndices: get('MAX_ELEMENTS_INDICES'),
    maxElementsVertices: get('MAX_ELEMENTS_VERTICES'),
    maxSamples: get('MAX_SAMPLES'),
    maxColorAttachments: get('MAX_COLOR_ATTACHMENTS'),
    maxDrawBuffers: get('MAX_DRAW_BUFFERS'),
    maxAnisotropy
  };
  const compressed = COMPRESSED_EXTENSIONS.filter(n => extensions[n]);
  const features = {
    core: {
      textured2D: true,
      instancing: true,
      vertexArrayObjects: true,
      depthBuffer: true,
      blending: true,
      renderTargets: true,
      uint32Indices: true
    },
    enhanced: {
      transformFeedback: true,        // WebGL2 固有の高度機能
      uniformBufferObjects: true,
      samplerObjects: true,
      queryObjects: true,
      computeShaders: false,          // WebGPU 側の機能（WebGL2 では不可）
      storageBuffers: false,         // 同上
      renderBundles: false           // 同上
    },
    optional: {
      timerQueries: !!extensions['EXT_disjoint_timer_query_webgl2'],
      anisotropicFiltering: !!extensions['EXT_texture_filter_anisotropic'],
      floatTextures: !!extensions['OES_texture_float_linear'],
      colorBufferFloat: !!extensions['EXT_color_buffer_float'],
      compressedTextures: compressed,
      parallelShaderCompile: !!extensions['KHR_parallel_shader_compile'],
      multiview: !!extensions['OVR_multiview2'],
      multiDraw: !!extensions['WEBGL_multi_draw'],
      maxAnisotropy
    }
  };
  const tiers = {};
  for (const k of Object.keys(features)) tiers[k] = Object.keys(features[k]);
  return {
    backend: 'webgl2',
    apiVersion: API_VERSION,
    limits,
    extensions,
    features,
    tiers,
    environment: detectEnvironmentCapabilities({ webgl2: true, backend: 'webgl2' })
  };
}

/**
 * WebGPU の能力。adapter/device は取得済みの実オブジェクト。取得できない値は 0/false にする。
 * テクスチャ形式の全列挙はしない（対応していない形式を推測で並べない）。
 */
export function detectWebGPUCapabilities(adapter, device, gpu, canvasFormat = null) {
  if (!adapter || !device) throw new TypeError('detectWebGPUCapabilities: adapter と device が必要です。');
  const L = device.limits || {};
  const limits = {
    maxTextureSize: L.maxTextureDimension2D || 0,
    maxTextureDimension1D: L.maxTextureDimension1D || 0,
    maxTextureDimension2D: L.maxTextureDimension2D || 0,
    maxTextureDimension3D: L.maxTextureDimension3D || 0,
    maxTextureArrayLayers: L.maxTextureArrayLayers || 0,
    maxBufferSize: L.maxBufferSize || 0,
    maxStorageBufferBindingSize: L.maxStorageBufferBindingSize || 0,
    maxVertexBuffers: L.maxVertexBuffers || 0,
    maxVertexAttribs: L.maxVertexAttributes || 0,
    maxTextureUnits: L.maxSampledTexturesPerShaderStage || 0,
    maxSamplers: L.maxSamplersPerShaderStage || 0,
    maxBindGroups: L.maxBindGroups || 0,
    maxUniformBufferBindingSize: L.maxUniformBufferBindingSize || 0,
    minUniformBufferOffsetAlignment: L.minUniformBufferOffsetAlignment || 256,
    maxComputeWorkgroupSizeX: L.maxComputeWorkgroupSizeX || 0,
    maxComputeWorkgroupSizeY: L.maxComputeWorkgroupSizeY || 0,
    maxComputeWorkgroupSizeZ: L.maxComputeWorkgroupSizeZ || 0,
    maxComputeInvocationsPerWorkgroup: L.maxComputeInvocationsPerWorkgroup || 0,
    maxComputeWorkgroupStorageSize: L.maxComputeWorkgroupStorageSize || 0,
    maxComputeWorkgroupsPerDimension: L.maxComputeWorkgroupsPerDimension || 0,
    minStorageBufferOffsetAlignment: L.minStorageBufferOffsetAlignment || 0
  };
  const featureSet = adapter.features || null;
  const has = f => !!(featureSet && typeof featureSet.has === 'function' && featureSet.has(f));
  const featureList = featureSet ? Array.from(featureSet) : [];
  const extensions = {}; for (const f of featureList) extensions[f] = true;
  const features = {
    core: { textured2D: true, instancing: true, vertexBuffers: true, depthBuffer: true, blending: true, renderTargets: true, uint32Indices: true },
    enhanced: {
      computeShaders: true, storageBuffers: true, renderBundles: true, indirectDrawing: true,
      timestampQueries: has('timestamp-query'), transformFeedback: false
    },
    optional: {
      timestampQuery: has('timestamp-query'), float32Filterable: has('float32-filterable'), depthClipControl: has('depth-clip-control'),
      textureCompressionBC: has('texture-compression-bc'), textureCompressionETC2: has('texture-compression-etc2'), textureCompressionASTC: has('texture-compression-astc'),
      maxTextureDimension2D: limits.maxTextureSize
    }
  };
  const tiers = {}; for (const k of Object.keys(features)) tiers[k] = Object.keys(features[k]);
  const info = adapter.info ? { vendor: adapter.info.vendor || '', architecture: adapter.info.architecture || '', device: adapter.info.device || '', description: adapter.info.description || '' } : null;
  const env = detectEnvironmentCapabilities({ backend: 'webgpu' });
  return {
    backend: 'webgpu', apiVersion: API_VERSION,
    adapterInfo: info,
    preferredCanvasFormat: canvasFormat || (gpu && gpu.getPreferredCanvasFormat ? gpu.getPreferredCanvasFormat() : null),
    limits, extensions, features, tiers,
    // 描画機能の実装状況（2026-12-30 移植分）。未移植は false と正直に出す。
    rendering: {
      pbrDirectLight: true,        // GGX + Smith + Schlick + クリアコート
      normalMap: true,             // 接線属性 or 画面微分 cotangent frame
      materialMaps: true,          // roughness(G)/metallic(B)/ao(R)/emissive
      spotLight: true,             // 最大4灯
      directionalShadow: true,     // 単一シャドウマップ + 3x3 PCF
      shadowCascades: false,       // CSM 未移植（単一マップ）
      pcss: false,                 // 未移植
      pointSpotShadow: false,      // 未移植
      iblEquirect: true,           // equirect 事前フィルタ + SH + BRDF LUT/解析近似
      iblCube: false,              // キューブ直接サンプル未移植（equirect 経路で描く）
      reflectionProbes: false,     // 未移植
      anisotropy: false,           // 未移植（UV変換のみ対応）
      tonemapping: true,           // aces/reinhard/filmic（HDR rgba16float 経由）
      bloom: true,                 // 明部抽出 + ぼかし
      otherPostEffects: false,     // SSR/TAA/AO/被写界深度等は未移植（stats.postUnsupported に列挙）
      morphTargets: false, lines: false
    },
    environment: env
  };
}

/** 能力情報を 1 行に要約（ログ・デバッグ用）。 */
export function summarizeCapabilities(caps) {
  if (!caps) return 'capabilities: none';
  const l = caps.limits || {};
  return `${caps.backend || '?'} (API ${caps.apiVersion || '?'}) maxTex=${l.maxTextureSize || 0} texUnits=${l.maxTextureUnits || 0} ` +
    `core=${(caps.tiers && caps.tiers.core || []).length} enhanced=${(caps.tiers && caps.tiers.enhanced || []).length} optional=${(caps.tiers && caps.tiers.optional || []).length}`;
}
