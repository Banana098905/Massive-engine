// MASSIVE ENGINE 3.0 型定義（手書き）
// このファイルは手書き。tools による再生成は無く、上書きされない。
// JSDoc からの declaration emit は dist/types/ へ出力する（npm run types:emit）。ルートのこのファイルは対象外。
// 網羅は「主要 API」まで。内部サブパス（src/*）には互換保証が無い。

export type Vec2 = ArrayLike<number>;
export type Vec3 = ArrayLike<number>;
export type Vec4 = ArrayLike<number>;
export type Quat = ArrayLike<number>;
export type Mat3 = ArrayLike<number>;
export type Mat4 = ArrayLike<number>;
/** P6: Node.position は set(x,y,z) の3引数形と TypedArray.set(arrayLike, offset) の両方を受け付ける。 */
export interface Vec3Array extends Float64Array {
  set(array: ArrayLike<number>, offset?: number): void;
  set(x: number, y: number, z: number): Vec3Array;
}
export type ColorInput = number | string | Vec3;

export interface EngineOptions {
  canvas: HTMLCanvasElement;
  autoStart?: boolean; autoResize?: boolean; pauseWhenHidden?: boolean;
  antialias?: boolean; maxPixelRatio?: number;
  quality?: 'low' | 'medium' | 'high' | 'ultra';
  renderScale?: number; shadows?: boolean;
  controls?: boolean | Record<string, unknown>;
  defaultLights?: boolean; background?: ColorInput;
  keyboard?: boolean; hdr?: boolean;
  postProcessing?: PostProcessOptions;
  backend?: 'auto' | 'webgl2' | 'webgpu' | 'native';
  allowBackendFallback?: boolean;
  onError?: (error: unknown) => void;
  [key: string]: unknown;
}

export interface MaterialOptions {
  name?: string; color?: ColorInput; emissive?: ColorInput;
  opacity?: number; transparent?: boolean; map?: Texture | null;
  vertexColors?: boolean; unlit?: boolean;
  specular?: number; shininess?: number; doubleSided?: boolean;
  depthTest?: boolean; depthWrite?: boolean; alphaTest?: number;
  blending?: 'normal' | 'additive';
  /** P3: true で PBR（metallic-roughness）。既定 false = Blinn-Phong。 */
  pbr?: boolean; metallic?: number; roughness?: number;
  /** P3: 法線マップ。 */
  normalMap?: Texture | null; normalScale?: number;
  /** R13: 異方性反射（PBR直接光のみ、0..1、既定0=等方）と筋の回転（ラジアン）。 */
  anisotropy?: number; anisotropyRotation?: number;
  /** R13: 全マップ共通のUV変換 uv' = mapOffset + R(mapRotation) * (mapRepeat * uv)。 */
  mapRepeat?: Vec2; mapOffset?: Vec2; mapRotation?: number;
  /** 植物の風揺れ（既定 windStrength=0=OFF。uv.x=葉ウェイト約束）。 */
  windStrength?: number; windDirection?: Vec2; windGust?: number;
  windFrequency?: number; windHeight?: number; windLeafFlutter?: number;
}

export class Material {
  constructor(options?: MaterialOptions);
  id: number; name: string; color: Float64Array; emissive: Float64Array;
  opacity: number; transparent: boolean; map: Texture | null;
  vertexColors: boolean; unlit: boolean; specular: number; shininess: number;
  doubleSided: boolean; depthTest: boolean; depthWrite: boolean; alphaTest: number;
  blending: 'normal' | 'additive';
  pbr: boolean; metallic: number; roughness: number;
  normalMap: Texture | null; normalScale: number;
  anisotropy: number; anisotropyRotation: number;
  mapRepeat: number[]; mapOffset: number[]; mapRotation: number;
  windStrength: number; windDirection: number[]; windGust: number;
  windFrequency: number; windHeight: number; windLeafFlutter: number;
  setColor(color: ColorInput): this;
  clone(): Material; dispose(): void;
}

export interface GeometryData {
  name?: string; mode?: 'triangles' | 'lines';
  positions: ArrayLike<number>; normals?: ArrayLike<number> | null;
  uvs?: ArrayLike<number> | null; colors?: ArrayLike<number> | null;
  morph?: ArrayLike<number> | null; tangents?: ArrayLike<number> | null;
  indices?: ArrayLike<number> | null; params?: Record<string, unknown> | null;
}

export class Geometry {
  constructor(data: GeometryData);
  id: number; name: string; mode: 'triangles' | 'lines';
  positions: Float32Array; normals: Float32Array | null; uvs: Float32Array | null;
  colors: Float32Array | null; morph: Float32Array | null; tangents: Float32Array | null;
  indices: Uint16Array | Uint32Array | null; version: number;
  readonly vertexCount: number; readonly indexCount: number; readonly triangleCount: number;
  readonly byteSize: number;
  computeNormals(): Float32Array;
  /** P3: UV・法線から接線（vec4）を計算する。UV が無いと TypeError。 */
  computeTangents(): this;
  applyMatrix(matrix: Mat4): this;
  weldVertices(options?: { precision?: number }): Geometry;
  toNonIndexed(): Geometry;
  flipWinding(options?: { normals?: boolean }): this;
  needsUpdate(options?: { bounds?: boolean }): this;
  dispose(): void;
  static box(width?: number, height?: number, depth?: number): Geometry;
  static sphere(radius?: number, widthSegments?: number, heightSegments?: number): Geometry;
  static plane(width?: number, depth?: number, widthSegments?: number, depthSegments?: number): Geometry;
  static cylinder(radiusTop?: number, radiusBottom?: number, height?: number, radialSegments?: number, caps?: boolean): Geometry;
  static grid(size?: number, divisions?: number): Geometry;
  static torus(radius?: number, tube?: number, radialSegments?: number, tubularSegments?: number): Geometry;
  static cone(radius?: number, height?: number, radialSegments?: number, caps?: boolean): Geometry;
  static capsule(radius?: number, height?: number, capSegments?: number, radialSegments?: number): Geometry;
  static circle(radius?: number, segments?: number): Geometry;
  static ring(innerRadius?: number, outerRadius?: number, segments?: number): Geometry;
}

export interface TextureOptions {
  name?: string; wrapS?: 'repeat' | 'clamp' | 'mirror'; wrapT?: 'repeat' | 'clamp' | 'mirror';
  minFilter?: 'nearest' | 'linear' | 'mipmap'; magFilter?: 'nearest' | 'linear';
  flipY?: boolean; url?: string; params?: Record<string, unknown>;
}
export class Texture {
  constructor(source?: TexImageSource | { data: Uint8Array | Uint8ClampedArray; width: number; height: number } | null, options?: TextureOptions);
  id: number; width: number; height: number; ready: boolean;
  setSource(source: unknown): this; needsUpdate(): this; dispose(): void;
  static fromURL(url: string, options?: TextureOptions): Texture;
  static fromCanvas(canvas: HTMLCanvasElement, options?: TextureOptions): Texture;
  static solid(color?: ColorInput, options?: TextureOptions): Texture;
  static checker(size?: number, cells?: number, colorA?: ColorInput, colorB?: ColorInput, options?: TextureOptions): Texture;
}

export class Node {
  constructor(name?: string);
  id: number; name: string; type: string;
  parent: Node | null; children: Node[];
  position: Vec3Array; quaternion: Float64Array; scale: Float64Array;
  visible: boolean; static: boolean;
  add(...nodes: Node[]): this;
  remove(...nodes: Node[]): this;
  removeFromParent(): this;
  markDirty(): this;
  setPosition(x: number, y: number, z: number): this;
  setScale(x: number, y?: number, z?: number): this;
  setRotationEuler(x: number, y: number, z: number): this;
  setQuaternion(x: number, y: number, z: number, w: number): this;
  lookAt(x: number | Vec3, y?: number | Vec3, z?: number): this;
  updateWorldMatrix(): Mat4;
  traverse(fn: (node: Node) => void): this;
}
export class Group extends Node { constructor(name?: string); }
export class Scene extends Group { shadowSettings?: { softness?: number; darkness?: number }; background: Float64Array; fog: unknown; environment: EnvironmentMap | null; environmentAuto?: boolean | Record<string, unknown>; gi?: DynamicGiSettings | { dynamic: boolean; budget?: number; sensitivity?: number; blend?: number }; }
export class Mesh extends Node { constructor(geometry: Geometry, material?: Material, options?: { castShadow?: boolean; receiveShadow?: boolean; name?: string }); geometry: Geometry; material: Material; castShadow: boolean; receiveShadow: boolean; }
export class InstancedMesh extends Node { constructor(geometry: Geometry, material: Material, capacity: number); count: number; readonly capacity: number; setMatrixAt(index: number, matrix: Mat4): this; setPositionAt(index: number, x: number, y: number, z: number): this; markInstancesDirty(lo?: number, hi?: number): this; }
export class Light extends Node { color: Float64Array; intensity: number; }
export class AmbientLight extends Light { constructor(color?: ColorInput, intensity?: number); }
export class DirectionalLight extends Light { constructor(color?: ColorInput, intensity?: number, options?: { direction?: Vec3 }); direction: Float64Array; castShadow: boolean; }
export class PointLight extends Light { constructor(color?: ColorInput, intensity?: number, options?: { range?: number }); range: number; }
export class SpotLight extends Light { constructor(color?: ColorInput, intensity?: number, range?: number, options?: { angle?: number; penumbra?: number; direction?: Vec3; castShadow?: boolean; shadow?: { bias?: number } }); range: number; angle: number; penumbra: number; direction: Float64Array; castShadow: boolean; }
/** 方位 0 度 = -Z、+90 度 = +X、上から見て時計回りが正。高度 0 = 地平線、90 = 真上。 */
export function sunVector(azimuthDeg: number, elevationDeg: number): [number, number, number];
export function sunAnglesFromVector(x: number, y: number, z: number): { azimuthDeg: number; elevationDeg: number };
export function sunAnglesFromTime(hours: number): { azimuthDeg: number; elevationDeg: number };
export interface SunLighting { elevationDeg: number; azimuthDeg: number; moon: boolean; lightAzimuthDeg: number; lightElevationDeg: number; sunColor: number[]; sunIntensity: number; ambientColor: number[]; ambientIntensity: number; skyTop: number[]; skyHorizon: number[]; fogColor: number[]; daylight: number; starOpacity: number; discVisibility: number; }
export function sunLighting(elevationDeg: number, azimuthDeg?: number): SunLighting;
export const SUN_AZIMUTH_RANGE: readonly [number, number];
export const SUN_ELEVATION_RANGE: readonly [number, number];
export class DayNightCycle { constructor(options?: Record<string, unknown>); time: number; setTime(hours: number): this; update(dt: number): this; setSunAngles(azimuthDeg: number, elevationDeg: number): this; clearSunAngles(): this; }
export class SkySystem { constructor(scene: Scene | null, options?: Record<string, unknown>); setTime(hours: number): this; setSunDirection(x: number, y: number, z: number): this; setSunAngles(azimuthDeg: number, elevationDeg: number): this; setSunDisc(options?: { enabled?: boolean; sizeDeg?: number; glow?: number; intensity?: number; color?: number[] | null }): this; setColors(colors: { topColor: number[]; horizonColor: number[]; starOpacity?: number }): this; update(camera: Camera): this; dispose(): void; }
export class Camera extends Node { fov: number; near: number; far: number; setPosition(x: number, y: number, z: number): this; lookAt(x: number | Vec3, y?: number, z?: number): this; }
export class PerspectiveCamera extends Camera { constructor(fov?: number, near?: number, far?: number); }
export class OrthographicCamera extends Camera { constructor(size?: number, near?: number, far?: number); }
export function createGridHelper(size?: number, divisions?: number): Geometry;

export interface PostProcessOptions { enabled?: boolean; resolutionScale?: number; effects?: Record<string, Record<string, unknown>>; }
export class PostProcessPipeline {
  constructor(options?: PostProcessOptions);
  enabled: boolean; resolutionScale: number; revision: number;
  setEnabled(enabled: boolean): this;
  setEffect(name: 'posterize' | 'dithering' | 'outline' | 'pixelation' | 'toneMapping' | 'bloom' | 'ao', options?: Record<string, unknown>): this;
  registerShader(name: string, fragmentBody: string, uniforms?: Record<string, unknown>): this;
  readonly active: boolean;
}
export type ToneMapMode = 'aces' | 'reinhard' | 'filmic';
export function toneMapRGB(rgb: Vec3, mode?: ToneMapMode, exposure?: number): number[];

export interface Stats { fps: number; drawCalls: number; triangles: number; [key: string]: unknown; }

export class Engine {
  constructor(options: EngineOptions);
  readonly canvas: HTMLCanvasElement;
  readonly scene: Scene; camera: Camera; renderer: WebGL2Renderer | WebGPURenderer;
  postProcessing: PostProcessPipeline; hdr: boolean;
  physics: PhysicsWorld | null; rigid: RigidBodyWorld | null; world: GameWorld;
  fluids: FluidSimulationManager; softBodies: SoftBodyManager; gpuPhysics: GPUPhysicsManager;
  particles: ParticleManager; culling: CullingManager; skinning: SkinningManager;
  advanced: AdvancedRenderingManager; physicsSimulation: PhysicsSimulation;
  add(...nodes: Node[]): this;
  remove(...nodes: Node[]): this;
  addBox(options?: Record<string, unknown>): Mesh;
  addSphere(options?: Record<string, unknown>): Mesh;
  addPlane(options?: Record<string, unknown>): Mesh;
  addCylinder(options?: Record<string, unknown>): Mesh;
  addDefaultLights(): this;
  setBackground(color: ColorInput): this;
  setEnvironment(env: EnvironmentMap | null): this;
  setCamera(camera: Camera): this;
  start(): this; stop(): this; resume(): this;
  resize(): void; renderOnce(): boolean;
  capture(): Uint8Array;
  getStats(): Stats;
  initialize(): Promise<this>;
  dispose(): void; disposeAsync(): Promise<void>;
}
export function create(options: EngineOptions): Engine;
export function isSupported(): boolean;

export class MassiveEngineError extends Error { constructor(message: string, code?: string, cause?: unknown); code: string; }
export class Emitter { on(name: string, fn: (...args: any[]) => void): this; off(name: string, fn: (...args: any[]) => void): this; emit(name: string, ...args: any[]): boolean; }
export class Pool<T = unknown> { constructor(factory: () => T, options?: Record<string, unknown>); acquire(): T; release(item: T): boolean; }
export class JobQueue { constructor(options?: Record<string, unknown>); add(job: unknown): void; }
export class RingStat { constructor(capacity?: number); push(value: number): void; readonly max: number; readonly p99: number; readonly mean: number; }
export class Profiler { constructor(options?: Record<string, unknown>); gauge(name: string, value: number, options?: Record<string, unknown>): void; unsupported(name: string, reason: string): void; beginFrame(name?: string): void; endFrame(): void; }

export const mat4: { create(): Float64Array; multiply(out: Mat4, a: Mat4, b: Mat4): Mat4; invert(out: Mat4, a: Mat4): Mat4 | null; [key: string]: (...args: any[]) => any; };
export const quat: { create(): Float64Array; fromEuler(out: Quat, x: number, y: number, z: number): Quat; [key: string]: (...args: any[]) => any; };
export const vec3: { create(): Float64Array; [key: string]: (...args: any[]) => any; };
export class Frustum { constructor(); setFromMatrix(matrix: Mat4): this; intersectsAABB(min: Vec3, max: Vec3): boolean; }

export class PhysicsWorld { constructor(options?: Record<string, unknown>); addBody(options?: Record<string, unknown>): number; step(dt: number): void; dispose(): void; }
export class RigidBodyWorld {
  constructor(options?: Record<string, unknown>);
  addBody(options: Record<string, unknown>): number;
  removeBody(handle: number): boolean;
  step(dt: number): this;
  getPosition(handle: number, out?: number[]): number[] | null;
  getOrientation(handle: number, out?: number[]): number[] | null;
  getLinearVelocity(handle: number, out?: number[]): number[] | null;
  getAngularVelocity(handle: number, out?: number[]): number[] | null;
  applyForce(handle: number, x: number, y: number, z: number): boolean;
  applyImpulse(handle: number, x: number, y: number, z: number): boolean;
  wakeUp(handle: number): boolean; sleep(handle: number): boolean; isSleeping(handle: number): boolean;
  forEachContact(fn: (a: number, b: number, info: { nx: number; ny: number; nz: number; count: number; points: Array<{ x: number; y: number; z: number; depth: number; normalImpulse: number }> }) => void): void;
  getStats(): Record<string, unknown>;
  dispose(): void;
}
export class CollisionWorld { constructor(options?: Record<string, unknown>); addBody(options?: Record<string, unknown>): number; step(dt: number): void; dispose(): void; }

export class Game {
  constructor(options: Record<string, unknown>);
  engine: Engine; rigid: RigidBodyWorld; objects: GameObjects;
  createStreamingWorld(options?: Record<string, unknown>): StreamingWorld;
  onUpdate(fn: (dt: number) => void): () => void;
  onFixedUpdate(fn: (dt: number) => void): () => void;
  onRender(fn: () => void): () => void;
  start(): this; stop(): this; pause(): this; resume(): this;
  dispose(): void;
}
export class GameWorld { createEntity(...args: any[]): number; addSystem(system: { update(dt: number): void }): this; }
export class GameObjects { prop(options: Record<string, unknown>): number; getPosition(handle: number): number[]; pullPhysics(): void; }
export class StreamingWorld {
  constructor(game: Game, options?: Record<string, unknown>);
  setCenter(center: Vec3 | { x: number; y: number; z: number } | number, y?: number, z?: number): this;
  update(options?: { budgetMs?: number; force?: boolean; dt?: number }): this;
  flush(): this;
  getChunk(cx: number, cz: number): unknown | null;
  isChunkLoaded(cx: number, cz: number): boolean;
  getStats(): Record<string, unknown>;
  dispose(): void;
}

export class SoftBody {
  constructor(backend: unknown, options: { geometry: Geometry; material?: Record<string, unknown>; iterations?: number; substeps?: number; [key: string]: unknown });
  enableGPU(options?: { sphereCollider?: unknown; groundY?: number | null }): Promise<'cpu' | 'gpu'>;
  disableGPU(): this;
  step(dt: number): number;
  pin(indices: number[]): this;
  addCollider(collider: Record<string, unknown>): this;
  syncGeometry(): this;
  syncGeometryGPU(): Promise<this>;
  dispose(): void;
}
export class SoftBodyManager { create(config: Record<string, unknown>): SoftBody; step(dt: number): this; readonly effectiveMode: string; readonly gpuSupported: boolean; }
export class FluidWorld {
  constructor(engineOrNull: { renderer?: unknown } | null, options?: Record<string, unknown>);
  readonly count: number; readonly capacity: number;
  readonly positions: Float32Array; readonly velocities: Float32Array; readonly densities: Float32Array;
  addParticle(options?: { position?: Vec3; velocity?: Vec3 }): number;
  removeParticle(index: number): number;
  clearParticles(): this;
  addBoundary(boundary: Record<string, unknown>): this;
  addEmitter(emitter: Record<string, unknown>): this;
  step(dt: number): number;
  stepAsync(dt: number): Promise<number>;
  enableGPU(options?: Record<string, unknown>): Promise<'cpu' | 'gpu'>;
  disableGPU(): this;
  syncInstances(instancedMesh?: InstancedMesh): number;
  statsSnapshot(): Record<string, unknown>;
  dispose(): void;
}
export class FluidSimulationManager { create(config?: Record<string, unknown>): FluidWorld; step(dt: number): this; readonly effectiveMode: string; readonly gpuSupported: boolean; }

export class PhysicsSimulation {
  constructor(engine: Engine);
  attach(system: 'rigid' | 'softBody' | 'particle' | 'fluid', object: unknown): this;
  detach(system: 'rigid' | 'softBody' | 'particle' | 'fluid', object: unknown): boolean;
  step(dt: number): number;
  stepAsync(dt: number): Promise<number>;
  setMode(mode: 'auto' | 'gpu' | 'cpu'): this;
  setEnabled(system: string, enabled: boolean): this;
  stats(): Record<string, unknown>;
  dispose(): boolean;
}

export class GPUParticleSystem { play(): this; pause(): this; stop(): this; reset(): this; burst(count?: number): this; dispose(): void; }
export class ParticleManager { create(options?: Record<string, unknown>): Promise<GPUParticleSystem>; }
export class CullingManager { setMode(mode: 'disabled' | 'cpu' | 'gpu' | 'auto'): this; setOcclusionMode(mode: 'off' | 'cpu' | 'gpu' | 'auto'): this; }
export class SkinningManager { create(options: Record<string, unknown>): Promise<unknown>; }
export class AdvancedRenderingManager { [key: string]: unknown; }
export class GPUPhysicsManager { create(options?: Record<string, unknown>): Promise<GPUPhysicsWorld>; }
export class GPUPhysicsWorld {
  addBody(options?: Record<string, unknown>): number;
  addRigidBody(options?: Record<string, unknown>): unknown;
  stepAsync(dt: number): Promise<unknown>;
  readState(): Promise<Float32Array>;
  dispose(): void;
}
export const GPU_PHYSICS_STRIDE: number;
export const GPU_PHYSICS_FLOATS: number;
export function inverseInertiaWorld(q: Quat, invInertiaDiag: Vec3, v: Vec3, out?: number[]): number[];

export interface HDRDocument { width: number; height: number; data: Float32Array; rgbe: Uint8Array; exposure?: number; gamma?: number; }
export function parseHDR(data: string | ArrayBuffer | ArrayBufferView): HDRDocument;

export interface GLTFDocument {
  json: Record<string, unknown>; scene: number; scenes: unknown[];
  nodes: Array<{ index: number; name: string; parent: number | null; matrix: number[]; localMatrix: number[]; mesh: number | null; skin: number | null }>;
  meshes: Array<{ name: string; node: number; nodeName: string; matrix: number[]; skin: number | null; primitives: Array<{ geometry: GeometryData; joints: Uint32Array | null; weights: Float32Array | null; material: number | null; mode: number; attributes: string[] }> }>;
  materials: Array<Record<string, any>>;
  images: Array<{ index: number; name: string; mimeType: string | null; uri: string | null; bufferView: number | null; bytes: Uint8Array | null }>;
  textures: Array<{ index: number; name: string; source: number | null; sampler: number | null; options: TextureOptions }>;
  samplers: TextureOptions[];
  animationClips: Array<{ name: string; duration: number; tracks: Array<{ bone: string; node: number; position?: Array<{ time: number; value: number[]; step?: boolean }>; rotation?: Array<{ time: number; value: number[]; step?: boolean }>; scale?: Array<{ time: number; value: number[]; step?: boolean }> }> }>;
  skins: unknown[]; skinDefinitions: unknown[]; warnings: string[];
}
export function parseGLB(data: ArrayBuffer | ArrayBufferView): { json: Record<string, any>; bin: Uint8Array | null };
export function parseGLTF(json: Record<string, any> | string, bin?: Uint8Array | ArrayBuffer | null, options?: { buffers?: unknown; applyTransforms?: boolean; scene?: number | null }): GLTFDocument;
export function gltfMaterialToOptions(material?: Record<string, any>, options?: { pbr?: boolean; textureResolver?: ((textureIndex: number, texCoord: number) => unknown) | null }): MaterialOptions & { metallic: number; roughness: number; textureRefs: Record<string, unknown> };
export function gltfSkinToSkeleton(json: Record<string, any>, skinIndex?: number, options?: { bonePrefix?: string }): { skeleton: Skeleton; root: Node; joints: unknown[]; jointNodes: number[]; inverseBindMatrices: number | null };
export function samplerOptions(sampler?: Record<string, any>): TextureOptions;
export function decomposeNodeMatrix(matrix: Mat4): { position: number[]; rotation: number[]; scale: number[] };
export class GLTFAnimationPlayer {
  constructor(doc: GLTFDocument, options?: { resolveNode?: ((nodeIndex: number, nodeName: string) => Node | null) | null; loop?: 'repeat' | 'once' | 'pingpong' });
  readonly animations: string[];
  play(name: string): this;
  update(dt: number): this;
  pause(): this; resume(): this; stop(): this;
  readonly current: unknown; readonly time: number; readonly skippedTracks: number;
}
export class Skeleton { constructor(root: Node); bones: Node[]; bindMesh(mesh: unknown, options?: Record<string, unknown>): unknown; solveIK(...args: any[]): unknown; }
export class SkeletalAnimator { constructor(skeleton: Skeleton); update(dt: number): void; }

export class EnvironmentMap {
  constructor(hdr: { width: number; height: number; data?: Float32Array; rgbe?: Uint8Array }, options?: { intensity?: number; name?: string; prefilter?: boolean; prefilterSamples?: number; cubeMap?: boolean; cubeResolution?: number; cubeFormat?: 'rgbe8' | 'rgba16f'; cubeLevels?: number });
  readonly width: number; readonly height: number; readonly mipCount: number;
  readonly sh: Float32Array; readonly rgbe: Uint8Array; readonly texture: Texture;
  readonly cubeMap: boolean; readonly cubeResolution: number; readonly cubeMipCount: number; readonly cubeFormat: string | null;
  lodForRoughness(roughness: number): number;
  cubeLodForRoughness(roughness: number): number;
  dispose(): void;
}
export const CUBE_FACE_NAMES: readonly string[];
export function directionToCubeFaceUV(dir: Vec3): { face: number; u: number; v: number };
export function cubeFaceUVToDirection(face: number, u: number, v: number): number[];
export function cubeLodForRoughness(roughness: number, mipCount: number): number;
export function halfToFloat(h: number): number;
export function floatToHalf(v: number): number;
export interface DynamicGiSettings { enabled: boolean; budget: number; sensitivity: number; blend: number; minInterval: number; threshold: number; maxAge: number; }
export const DEFAULT_DYNAMIC_GI_SETTINGS: Readonly<DynamicGiSettings>;
export function normalizeDynamicGiSettings(o?: Partial<DynamicGiSettings> & { dynamic?: boolean }): DynamicGiSettings;
export class ReflectionProbe extends Node {
  constructor(options?: { size?: Vec3; resolution?: number; blendDistance?: number; intensity?: number; updateMode?: string; captureHdr?: boolean; cubeMap?: boolean; cubeFormat?: 'auto' | 'rgbe8' | 'rgba16f'; position?: Vec3 });
  enabled: boolean; captureHdr: boolean; cubeMap: boolean;
  readonly environment: EnvironmentMap | null; readonly captureCount: number;
  readonly captureHdrActual: boolean; readonly captureFallbackReason: string | null;
  invalidate(): this;
}
export function shBasis(x: number, y: number, z: number, out?: Float64Array): Float64Array;
export function shIrradiance(coeffs: Float32Array, n: Vec3): number[];
export function encodeRGBE(r: number, g: number, b: number, out?: Uint8Array): Uint8Array;
export function decodeRGBE(r: number, g: number, b: number, e: number): number[];

export class WebGL2Renderer { readonly stats: Record<string, unknown>; readonly gl: WebGL2RenderingContext; hdrSupported: boolean; hdrFallbackReason: string | null; capture?: () => Uint8Array; }
export class WebGPURenderer { readonly stats: Record<string, unknown>; readonly device: GPUDevice | null; }

/* 段階3: 水・ガラス・鏡（water/glass/mirror 系） */
export type CausticsMode = 'off' | 'pattern' | 'physical';
export interface WaterSettings { normalStrength: number; normalScale: number; flowSpeed: number; flowDirectionDeg: number; reflectionStrength: number; reflectionResolution: number; refractionStrength: number; depthDistance: number; shallowColor: string; deepColor: string; skyColor: string; foamWidth: number; foamStrength: number; causticsStrength: number; rippleSize: number; rippleLife: number; sunGlitter: number; preset: string | null; gerstnerStrength: number; steepness: number; waveAmplitude: number; waveLength: number; absorption: number; clarity: number; shoreFoamDepth: number; detailWaves: number; reflectionBlur: number; scatterStrength: number; causticsMode: CausticsMode; causticsResolution: number; }
export interface GlassSettings { ior: number; thickness: number; tintColor: string; tintStrength: number; frost: number; droplet: number; reflectionStrength: number; refractionStrength: number; opacity: number; }
export interface MirrorSettings { resolution: number; strength: number; tintColor: string; opacity: number; }
export const DEFAULT_WATER_SETTINGS: Readonly<WaterSettings>;
export const DEFAULT_GLASS_SETTINGS: Readonly<GlassSettings>;
export const DEFAULT_MIRROR_SETTINGS: Readonly<MirrorSettings>;
export const MIRROR_RESOLUTIONS: readonly number[];
export const WATER_STATUS: Readonly<Record<string, string>>;
export const GLASS_STATUS: Readonly<Record<string, string>>;
export const MIRROR_STATUS: Readonly<Record<string, string>>;
export const TRANSPARENT_MODES: Readonly<Record<string, string>>;
export function normalizeWaterSettings(o?: Partial<WaterSettings>): WaterSettings;
export function normalizeGlassSettings(o?: Partial<GlassSettings>): GlassSettings;
export function normalizeMirrorSettings(o?: Partial<MirrorSettings>): MirrorSettings;
export function waterDepthColor(depthM: number, settings?: Partial<WaterSettings>): number[];
export function foamFactor(shoreDistanceM: number, settings?: Partial<WaterSettings>): number;
export function causticsPattern(x: number, z: number, time?: number): number;
export const CAUSTICS_MODES: readonly CausticsMode[];
export const CAUSTICS_RESOLUTIONS: readonly number[];
export const CAUSTICS_IOR: number;
export const CAUSTICS_MAX_DENSITY: number;
export function causticsWaveCountForResolution(resolution: number): number;
export function causticsSlopeHessian(x: number, z: number, time?: number, settings?: Partial<WaterSettings>, waveCount?: number | null): { height: number; slope: number[]; hessian: number[] };
export function refractDirection(incident: number[], normal: number[], eta: number): number[] | null;
export function causticsProjectPoint(x: number, z: number, opts?: { sunDirection?: number[]; depth?: number; time?: number; settings?: Partial<WaterSettings> }): { hit: number[]; refracted: number[]; height: number; slope: number[] } | null;
export function causticsJacobian(x: number, z: number, opts?: { sunDirection?: number[]; depth?: number; time?: number; settings?: Partial<WaterSettings> }): { det: number; density: number; rawDensity: number };
export function causticsDensityAt(x: number, z: number, opts?: { sunDirection?: number[]; depth?: number; time?: number; settings?: Partial<WaterSettings> }): number;
export function buildCausticsDensityBuffer(opts?: { size?: number; resolution?: number; sunDirection?: number[]; depth?: number; time?: number; settings?: Partial<WaterSettings> }): { width: number; height: number; data: Float32Array; mean: number; max: number; energyKept: number };
export function glassTintFactor(settings?: Partial<GlassSettings>): number[];
export function refractionOffset(settings?: Partial<GlassSettings>, normalXY?: number[]): number[];
export function frostBlurRadius(settings?: Partial<GlassSettings>): number;
export function fresnelSchlick(cosTheta: number, f0?: number): number;
export function reflectionMatrix(point: number[], normal: number[]): Float64Array;
export function reflectPoint(point: number[], planePoint: number[], normal: number[]): number[];
export function reflectDirection(dir: number[], normal: number[]): number[];
export function sortTransparent<T>(objects: T[], cam: number[]): T[];
export class RippleField {
  constructor(options?: { maxRipples?: number });
  ripples: Array<{ x: number; z: number; size: number; life: number; strength: number; born: number }>;
  addRipple(x: number, z: number, options?: { size?: number; life?: number; strength?: number }): unknown;
  update(dt: number): this; sample(x: number, z: number): number; toUniformArray(): Float32Array;
}
export class RealisticWater {
  constructor(scene: Scene | null, options?: Record<string, unknown> & { water?: Partial<WaterSettings> });
  mesh: Mesh; settings: WaterSettings; rippleField: RippleField; reflection: boolean; refraction: boolean;
  setSettings(patch?: Partial<WaterSettings>): this;
  addRipple(x: number, z: number, options?: Record<string, unknown>): unknown;
  addRainRipples(count?: number, radius?: number, seed?: number): this;
  update(dt: number): this; serialize(): Record<string, unknown>; restore(s: Record<string, unknown>): this; dispose(): void;
}
export function createWaterMaterial(settings?: Partial<WaterSettings>, base?: Record<string, unknown>): Material;
export function createGlassMaterial(settings?: Partial<GlassSettings>, base?: Record<string, unknown>): Material;
export function createMirrorMaterial(settings?: Partial<MirrorSettings>, base?: Record<string, unknown>): Material;
export function createMirrorMesh(width?: number, height?: number, settings?: Partial<MirrorSettings>): Mesh;
// ---- 段階4: 空・雲・霧・雨（sky/cloud/fog/rain 担当の追記） ----
export interface AtmosphereOptions {
  enabled?: boolean; scattering?: number; haze?: number;
  hazeNear?: number; hazeFar?: number; redness?: number;
  topColor?: ColorInput; horizonColor?: ColorInput; nightColor?: ColorInput;
  stars?: boolean; starCount?: number; size?: number; starSeed?: number;
}
export interface AtmosphereColors {
  top: number[]; horizon: number[]; sunSide: number[]; antiSun: number[];
  night: number[]; daylight: number; twilight: number; sunElevation: number;
}
export const ATMOSPHERE_DEFAULTS: Readonly<Required<Omit<AtmosphereOptions, 'starSeed'>>>;
export function normalizeAtmosphereOptions(opts?: AtmosphereOptions): Required<Omit<AtmosphereOptions, 'starSeed'>>;
export function atmosphereColors(sunDirection: Vec3, opts?: AtmosphereOptions): AtmosphereColors;
export function aerialPerspectiveFactor(distance: number, opts?: AtmosphereOptions): number;
/** SkySystem を拡張した大気散乱らしい空（近似）。既定OFFで従来の空と同一。 */
export class AtmosphereSky {
  constructor(scene: Scene | null, opts?: AtmosphereOptions);
  atmosphere: Required<Omit<AtmosphereOptions, 'starSeed'>>;
  sunDirection: number[]; timeOfDay: number; size: number;
  mesh: Mesh | null; starMesh: Mesh | null;
  setAtmosphere(opts?: AtmosphereOptions): this;
  setSunDirection(x: number, y: number, z: number): this;
  setTime(hours: number): this;
  colors(): AtmosphereColors;
  aerialFactor(distance: number): number;
  update(camera?: Node | null): this;
  serialize(): Record<string, unknown>;
  restore(save: Record<string, unknown>): this;
  dispose(): void;
}

export type CloudQuality = 'low' | 'medium' | 'high';
export interface CloudOptions {
  enabled?: boolean; coverage?: number; high?: number; low?: number; storm?: number;
  windDirection?: number; windSpeed?: number; seed?: number;
  baseHeight?: number; thickness?: number; size?: number;
  shadowStrength?: number; quality?: CloudQuality; groundY?: number;
}
export const CLOUD_DEFAULTS: Readonly<Required<CloudOptions>>;
export const CLOUD_QUALITIES: readonly CloudQuality[];
export function normalizeCloudOptions(opts?: CloudOptions): Required<CloudOptions>;
export function cloudNoise(x: number, y: number, opts?: { seed?: number; octaves?: number; period?: number }): number;
export function generateCloudTextureData(opts?: { size?: number; seed?: number; kind?: 'high' | 'low' | 'storm'; coverage?: number }): { data: Uint8Array; width: number; height: number; alphaMean: number };
export function cloudColor(sunDirection: Vec3, opts?: { storm?: number; kind?: 'high' | 'low' | 'storm' }): number[];
/** 手続きFBMアルファの水平レイヤー雲。影は地面の暗がり平面（代替）。既定OFF。 */
export class CloudSystem {
  constructor(scene: Scene | null, opts?: CloudOptions);
  options: Required<CloudOptions>; group: Group; sunDirection: number[];
  setOptions(opts?: CloudOptions): this;
  setSunDirection(x: number | Vec3, y?: number, z?: number): this;
  update(dt: number, camera?: Node | null, sunDirection?: Vec3 | null): this;
  serialize(): Record<string, unknown>;
  restore(save: Record<string, unknown>): this;
  dispose(): void;
}

export type FogQuality = 'low' | 'medium' | 'high';
export interface LocalFogOptions {
  shape?: 'sphere' | 'box'; position?: number[]; size?: number[];
  density?: number; color?: ColorInput; softness?: number; quality?: FogQuality;
}
export const LOCAL_FOG_MAX: 16;
export const FOG_QUALITIES: readonly FogQuality[];
export const LOCAL_FOG_DEFAULTS: Readonly<{ shape: 'sphere'; position: number[]; size: number[]; density: number; color: number[]; softness: number; quality: FogQuality }>;
export function normalizeLocalFogOptions(opts?: LocalFogOptions): { shape: 'sphere' | 'box'; position: number[]; size: number[]; density: number; color: number[]; softness: number; quality: FogQuality };
export function fogVolumeDensityAt(point: Vec3, volumes: LocalFogOptions[]): number;
/** 局所霧ひとつ（入れ子シェルの代替表現）。group/mesh を公開する。 */
export class LocalFogVolume {
  constructor(opts?: LocalFogOptions);
  id: string; group: Group; mesh: Mesh | null;
  options: ReturnType<typeof normalizeLocalFogOptions>;
  readonly position: number[];
  setOptions(opts?: LocalFogOptions): this;
  serialize(): Record<string, unknown>;
  dispose(): void;
}
export interface FogVolumeSystemOptions {
  enabled?: boolean; strength?: number; godrayStrength?: number;
  quality?: FogQuality; shaftLength?: number; shaftArea?: number; seed?: number;
}
export const FOG_VOLUME_SYSTEM_DEFAULTS: Readonly<Required<FogVolumeSystemOptions>>;
/** 局所霧の集合＋ボリュームフォグ代替（加算シャフト）。上限 LOCAL_FOG_MAX。既定OFF。 */
export class FogVolumeSystem {
  constructor(scene: Scene | null, opts?: FogVolumeSystemOptions);
  options: Required<FogVolumeSystemOptions>; group: Group; volumes: LocalFogVolume[];
  setOptions(opts?: FogVolumeSystemOptions): this;
  add(opts?: LocalFogOptions | LocalFogVolume): LocalFogVolume;
  remove(target: string | LocalFogVolume): boolean;
  clear(): this;
  densityAt(point: Vec3): number;
  update(dt: number, camera?: Node | null, sunDirection?: Vec3 | null, skyColor?: ColorInput | null): this;
  serialize(): Record<string, unknown>;
  restore(save: Record<string, unknown>): this;
  dispose(): void;
}

export interface RainOptions {
  enabled?: boolean; rate?: number; speed?: number; streakLength?: number;
  windDirection?: number; windStrength?: number; splash?: number;
  puddleCoverage?: number; seed?: number; wetness?: number; wetnessTarget?: number;
  dryTime?: number; area?: number; height?: number; groundY?: number;
  skyColor?: ColorInput; quality?: CloudQuality;
}
export const RAIN_DEFAULTS: Readonly<Required<RainOptions>>;
export const RAIN_HAZE_MAX: number;
/** 屋根遮蔽の実装状況（未実装の明示）。 */
export const RAIN_ROOF_OCCLUSION: 'NOT IMPLEMENTED';
export function normalizeRainOptions(opts?: RainOptions): Required<RainOptions>;
export function wetnessStep(current: number, raining: boolean, dt: number, dryTime?: number, target?: number): number;
export function rainHazeAmount(rate: number): number;
export function snowAccumulationColor(normalY: number, amount: number, baseColor?: ColorInput, snowColor?: ColorInput): number[];
/** 雨の筋・跳ね・波紋・水たまり（空色映り込み風の代替）・濡れ上乗せ。既定OFF。 */
export class RainSystem {
  constructor(scene: Scene | null, opts?: RainOptions);
  options: Required<RainOptions>; group: Group;
  readonly wetness: number; readonly raining: boolean; readonly hazeAmount: number;
  setOptions(opts?: RainOptions): this;
  update(dt: number, camera?: Node | null): this;
  serialize(): Record<string, unknown>;
  restore(save: Record<string, unknown>): this;
  dispose(): void;
}
export interface SnowAccumulationOptions {
  enabled?: boolean; amount?: number; color?: ColorInput;
  size?: number; groundY?: number; seed?: number;
}
export const SNOW_ACCUMULATION_DEFAULTS: Readonly<Required<SnowAccumulationOptions>>;
/** 雪の積もり平面（上向き面の白さの代替）。既定OFF。 */
export class SnowAccumulation {
  constructor(scene: Scene | null, opts?: SnowAccumulationOptions);
  options: Required<SnowAccumulationOptions>; group: Group; mesh: Mesh | null;
  setOptions(opts?: SnowAccumulationOptions): this;
  update(dt: number, camera?: Node | null): this;
  serialize(): Record<string, unknown>;
  restore(save: Record<string, unknown>): this;
  dispose(): void;
}

// 段階5: カメラの仕上げ（camera-finish。既存行は書き換えず追記のみ）
export type AntialiasMode = 'fxaa' | 'msaa' | 'both';
export type ColorGradePresetName = 'custom' | 'natural' | 'warm' | 'cool' | 'vivid' | 'mono';
export const ANTIALIAS_MODES: readonly AntialiasMode[];
export const COLOR_GRADE_PRESET_NAMES: readonly ColorGradePresetName[];
export interface ColorGradeValues { saturation: number; contrast: number; temperature: number; tint: number; }
export const COLOR_GRADE_PRESETS: Readonly<Record<Exclude<ColorGradePresetName, 'custom'>, Readonly<ColorGradeValues>>>;
export interface AntialiasSettings { enabled: boolean; mode: AntialiasMode; samples: number; strength: number; }
export interface DepthOfFieldSettings { enabled: boolean; focusDistance: number; focusRange: number; aperture: number; focalLength: number; maxBlur: number; }
export interface MotionBlurSettings { enabled: boolean; strength: number; shutter: number; samples: number; }
export interface VignetteSettings { enabled: boolean; strength: number; radius: number; softness: number; }
export interface ColorGradeSettings extends ColorGradeValues { enabled: boolean; preset: ColorGradePresetName; }
export interface BloomFinishSettings { softKnee: number; radius: number; }
export const DEFAULT_ANTIALIAS_SETTINGS: Readonly<AntialiasSettings>;
export const DEFAULT_DEPTH_OF_FIELD_SETTINGS: Readonly<DepthOfFieldSettings>;
export const DEFAULT_MOTION_BLUR_SETTINGS: Readonly<MotionBlurSettings>;
export const DEFAULT_VIGNETTE_SETTINGS: Readonly<VignetteSettings>;
export const DEFAULT_COLOR_GRADE_SETTINGS: Readonly<ColorGradeSettings>;
export const DEFAULT_BLOOM_FINISH_SETTINGS: Readonly<BloomFinishSettings>;
export const CAMERA_FINISH_DEFAULTS: Readonly<{
  antialias: Readonly<AntialiasSettings>; depthOfField: Readonly<DepthOfFieldSettings>;
  motionBlur: Readonly<MotionBlurSettings>; vignette: Readonly<VignetteSettings>;
  colorGrade: Readonly<ColorGradeSettings>;
}>;
export function normalizeAntialiasSettings(opts?: Partial<AntialiasSettings>): AntialiasSettings;
export function normalizeDepthOfFieldSettings(opts?: Partial<DepthOfFieldSettings>): DepthOfFieldSettings;
export function normalizeMotionBlurSettings(opts?: Partial<MotionBlurSettings>): MotionBlurSettings;
export function normalizeVignetteSettings(opts?: Partial<VignetteSettings>): VignetteSettings;
export function normalizeColorGradeSettings(opts?: Partial<ColorGradeSettings>): ColorGradeSettings;
export function normalizeBloomFinishSettings(opts?: Partial<BloomFinishSettings>): BloomFinishSettings;
export function normalizeCameraFinishSettings(opts?: {
  antialias?: Partial<AntialiasSettings>; depthOfField?: Partial<DepthOfFieldSettings>;
  motionBlur?: Partial<MotionBlurSettings>; vignette?: Partial<VignetteSettings>;
  colorGrade?: Partial<ColorGradeSettings>;
}): { antialias: AntialiasSettings; depthOfField: DepthOfFieldSettings; motionBlur: MotionBlurSettings; vignette: VignetteSettings; colorGrade: ColorGradeSettings };
export function resolveColorGrade(settings?: Partial<ColorGradeSettings>): ColorGradeValues;
export function circleOfConfusionPx(depth: number, settings?: Partial<DepthOfFieldSettings>): number;
export function colorGradeRGB(rgb: Vec3, settings?: Partial<ColorGradeSettings>): number[];
export function vignetteFactor(uv: Vec2, settings?: Partial<VignetteSettings>, aspect?: number): number;
export function motionBlurVelocity(uv: Vec2, depth: number, prevViewProjection: Mat4 | null, inverseViewProjection: Mat4 | null, settings?: Partial<MotionBlurSettings>): [number, number];
export const CAMERA_FINISH_STATUS: Readonly<Record<string, string>>;
/** setEffect へ段階5の効果名を追加する宣言マージ（既存シグネチャはそのまま）。 */
export interface PostProcessPipeline {
  setEffect(name: 'antialias', options?: Partial<AntialiasSettings>): this;
  setEffect(name: 'depthOfField', options?: Partial<DepthOfFieldSettings>): this;
  setEffect(name: 'motionBlur', options?: Partial<MotionBlurSettings>): this;
  setEffect(name: 'vignette', options?: Partial<VignetteSettings>): this;
  setEffect(name: 'colorGrade', options?: Partial<ColorGradeSettings>): this;
}

/* 二重散乱（大気 R10 / ボリュメトリクス R8、2026-12-30） */
export interface PhysicalAtmosphereSettings {
  enabled: boolean; turbidity: number; rayleighScale: number; mieG: number;
  sunIntensity: number; moonIntensity: number; moonPhase: number; altitude: number;
  multiScatter: number; multiScatterOrder: number;
  groundAlbedo: number[]; exposure: number; steps: number;
}
export interface MultiScatterLut {
  width: number; height: number; data: Float32Array; closure: number[];
  key: string; settings: PhysicalAtmosphereSettings;
}
export function buildMultiScatterLut(settings?: Partial<PhysicalAtmosphereSettings>, width?: number, height?: number, opts?: Record<string, unknown>): MultiScatterLut;
export function sampleMultiScatterLut(lut: MultiScatterLut, altitudeKm: number, muSun: number): number[];
export function multiScatterClosureFactor(lut: MultiScatterLut | null, order: number): number[];
export function volumetricMultiScatterFactor(extinction: number, thickness: number, albedo?: number, order?: number): number;
export function volumetricMultiScatterSource(opts?: Record<string, unknown>): number[];

/* 地形の本物化＋植物の風と生え方（2026-12-30、既定OFF/PARTIAL） */
export const TERRAIN_EROSION_STATUS: Readonly<Record<string, string>>;
export const TERRAIN_LAYER_NAMES: readonly string[];
export const TERRAIN_LAYER_PRESETS: Readonly<Record<string, string | null>>;
export const TERRAIN_LAYER_COLORS: readonly (readonly number[])[];
export const DEFAULT_EROSION_SETTINGS: Readonly<Record<string, unknown>>;
export const DEFAULT_TERRAIN_PAINT: Readonly<Record<string, number>>;
export function normalizeErosionSettings(opts?: Record<string, unknown>): Record<string, unknown>;
export function sampleHeightfieldBilinear(heights: ArrayLike<number>, width: number, height: number, x: number, z: number): { height: number; gradX: number; gradZ: number; i: number; j: number; fx: number; fz: number };
export function hydraulicErosionStep(heights: Float32Array | Float64Array, width: number, height: number, opts?: Record<string, unknown>): { eroded: number; deposited: number; exported: number; droplets: number };
export function talusHeightForAngle(angleDeg: number, cellSize?: number): number;
export function maxSlopeTan(heights: ArrayLike<number>, width: number, height: number, cellSize?: number): number;
export function thermalErosionStep(heights: Float32Array | Float64Array, width: number, height: number, opts?: Record<string, unknown>): number;
export function computeFlowAccumulation(heights: ArrayLike<number>, width: number, height: number): { flow: Float32Array; pits: Uint8Array };
export function computeMoisture(heights: ArrayLike<number>, width: number, height: number, opts?: Record<string, unknown>): { moisture: Float32Array; flow: Float32Array; pits: Uint8Array };
export function heightfieldNormals(heights: ArrayLike<number>, width: number, height: number, cellSize?: number): Float32Array;
export function terrainLayerWeights(input?: Record<string, unknown>, opts?: Record<string, unknown>): number[];
export function terrainLayerColor(weights: number[], opts?: Record<string, unknown>): number[];
export function paintHeightfield(heights: ArrayLike<number>, width: number, height: number, opts?: Record<string, unknown>): { colors: Float32Array; materials: Uint8Array; weights: Float32Array; moisture: Float32Array; flow: Float32Array | null; normals: Float32Array };
export function erodeHeightfield(heights: ArrayLike<number>, width: number, height: number, opts?: Record<string, unknown>): { heights: Float64Array; moisture: Float32Array; flow: Float32Array; stats: { eroded: number; deposited: number; exported: number; thermalMoved: number }; settings: Record<string, unknown> };
export const VEGETATION_STATUS: Readonly<Record<string, string>>;
export const DEFAULT_WIND_SETTINGS: Readonly<Record<string, unknown>>;
export const DEFAULT_SCATTER_SETTINGS: Readonly<Record<string, unknown>>;
export interface WindSettings { windStrength: number; windDirection: number[]; windGust: number; windFrequency: number; windHeight: number; windLeafFlutter: number; }
export function normalizeWindSettings(opts?: Partial<WindSettings>): WindSettings;
export function vegetationMaterialOptions(wind?: Partial<WindSettings>): WindSettings;
export function applyWindToMaterial(material: Material, wind?: Partial<WindSettings>): Material;
export function windDisplacement(input?: { position?: number[]; leafWeight?: number; phase?: number; time?: number; instanceScale?: number }, wind?: Partial<WindSettings>): number[];
export function normalizeScatterSettings(opts?: Record<string, unknown>): Record<string, unknown>;
export interface VegetationPlacement { x: number; y: number; z: number; scale: number; rotation: number; phase: number; moisture: number; slopeTan: number; }
export function scatterVegetation(opts: Record<string, unknown> & { sample: (x: number, z: number) => { height: number; slopeTan: number; moisture: number } | null }): VegetationPlacement[];
export function scatterVegetationOnHeightfield(heights: ArrayLike<number>, width: number, height: number, opts?: Record<string, unknown>): VegetationPlacement[];
export function makeVegetationGeometry(opts?: Record<string, unknown>): Geometry;
export function applyVegetationInstances(instancedMesh: InstancedMesh, placements: VegetationPlacement[]): InstancedMesh;
// 音の3Dの本物化（遮蔽/ドップラー/反響/空気吸収。すべて既定OFF）
export const SPEED_OF_SOUND: number;
export const SPATIAL_AUDIO_STATUS: Readonly<Record<string, string>>;
export const DEFAULT_SPATIAL_AUDIO_SETTINGS: Readonly<Record<string, unknown>>;
export interface SpatialAudioSettings { occlusion: boolean; occlusionStrength: number; doppler: boolean; dopplerStrength: number; reverb: boolean; reverbMix: number; roomSize: number[]; absorption: number; airAbsorption: boolean; airStrength: number; speedOfSound: number; }
export function normalizeSpatialAudioSettings(opts?: Partial<SpatialAudioSettings>): SpatialAudioSettings;
export function dopplerRatio(opts?: { sourcePosition?: number[]; sourceVelocity?: number[]; listenerPosition?: number[]; listenerVelocity?: number[]; speedOfSound?: number; maxRatio?: number }): number;
export function airAbsorptionDb(distance: number, frequency: number, strength?: number): number;
export function airAbsorptionCutoff(distance: number, opts?: { strength?: number; lossDb?: number }): number;
export function occlusionFilter(occlusion: number, opts?: { strength?: number; minCutoff?: number; maxLossDb?: number }): { occlusion: number; cutoff: number; gain: number };
export function segmentOcclusion(from: number[], to: number[], occluders?: Array<Record<string, unknown>>): { occlusion: number; hits: number };
export function rt60FromRoom(roomSize?: number[], absorption?: number): number;
export function generateImpulseResponse(opts?: { sampleRate?: number; roomSize?: number[]; absorption?: number; duration?: number; seed?: number; channels?: number }): { sampleRate: number; duration: number; rt60: number; channels: Float32Array[] };
export function spatialAudioParams(opts?: Record<string, unknown>): { distance: number; occlusion: number; cutoff: number; gain: number; doppler: number };
export function toneSamples(opts?: { sampleRate?: number; duration?: number; frequency?: number; harmonics?: number; noise?: number; seed?: number }): Float32Array;
// 物理の本物化（凸形状CCD。ccdShape 既定 'core'、'convex' で形状そのまま）
export const CCD_STATUS: Readonly<Record<string, string>>;
export interface ConvexShape { kind: 'sphere' | 'box' | 'capsule'; radius?: number; halfExtents?: number[]; halfLength?: number; boundingRadius: number; coreRadius: number; }
export function sphereShape(radius: number): ConvexShape;
export function boxShape(halfExtents: number[]): ConvexShape;
export function capsuleShape(radius: number, halfLength: number): ConvexShape;
export function supportPoint(shape: ConvexShape, position: number[], quat: number[], dir: number[], out?: number[]): number[];
export function supportRadius(shape: ConvexShape, quat: number[], dir: number[]): number;
export function convexDistance(shapeA: ConvexShape, posA: number[], quatA: number[], shapeB: ConvexShape, posB: number[], quatB: number[], out?: Record<string, unknown>): { distance: number; normal: number[]; pointA: number[]; pointB: number[]; intersect: boolean; iterations: number };
export function sweepConvex(shapeA: ConvexShape, posA0: number[], quatA0: number[], posA1: number[], quatA1: number[], shapeB: ConvexShape, posB0: number[], quatB0: number[], posB1: number[], quatB1: number[], out?: Record<string, unknown>, opts?: { maxIterations?: number; epsilon?: number }): boolean;
export function sweepConvexPlane(shapeA: ConvexShape, posA0: number[], quatA0: number[], posA1: number[], quatA1: number[], planeNormal: number[], planeOffset: number, out?: Record<string, unknown>, opts?: { maxIterations?: number; epsilon?: number }): boolean;
