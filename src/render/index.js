/* Renderer Architecture: 共通インターフェース・バックエンド管理・能力検出・リソース抽象。 */
export { RendererBackend, RENDERER_INTERFACE, assertRendererBackend } from './interface.js';
export { BackendManager, BACKEND_STATUS, BACKEND_ORDER, DEFAULT_BACKEND_PREFERENCE } from './backend-manager.js';
export { WebGL2Backend } from './backends/webgl2.js';
export { WebGPUBackend } from './backends/webgpu.js';
export { wgslModule, wgslVertex, wgslFragment, FRAME_STRUCT, OBJECT_STRUCT } from './backends/webgpu-shaders.js';
export { CAPABILITY_TIER, WEBGL2_EXTENSIONS, detectWebGL2Capabilities, detectWebGPUCapabilities, detectEnvironmentCapabilities, summarizeCapabilities } from './capabilities.js';
export { ResourceRegistry, BackendResource, BufferResource, TextureResource, ShaderResource, RenderTargetResource } from './resources.js';
export { ComputePipeline, ComputeBindGroup, StorageBuffer, parseWorkgroupSize, normalizeWorkgroupSize, hashString, COMPUTE_DEFAULT_ENTRY_POINT, COMPUTE_DEFAULT_WORKGROUP_SIZE } from './compute.js';
