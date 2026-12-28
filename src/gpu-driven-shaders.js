/*
 * GPU Driven Rendering の WGSL（P4-C）。
 *
 * Compute:
 *   selectLod    : Object ごとに距離で LOD を選ぶ（ヒステリシス付き）
 *   cullMeshlets : (Object × Meshlet slot) を並列に判定し、
 *                  Frustum / Cluster / AABB / Normal Cone / HZB を通過したものを
 *                  Material group ごとの Draw Command buffer へ atomic で書く。
 *                  Indirect args の instanceCount も GPU が更新する。
 *
 * Render:
 *   command = commands[instance_index]（group ごとの slice を bind）
 *   object / meshlet / vertex を storage buffer から解決して描画する。
 *   既存の Fragment Shader（ライティング / テクスチャ / フォグ）を再利用する。
 */
import { FRAME_STRUCT, OBJECT_STRUCT, VS_OUT, wgslFragmentBody } from './render/backends/webgpu-shaders.js';

export const GPU_DRIVEN_WORKGROUP = 64;

const COMMON = `
struct Params {
  planes: array<vec4f, 6>,
  cameraPos: vec4f,
  hzbParams: vec4f,   // x=level0 width, y=height, z=mipCount, w=available
  counts: vec4u,     // x=objectCount, y=groupCount, z=maxMeshletsPerObject, w=maxCommandsPerGroup
  flags: vec4u,      // bit0=occlusion, bit1=frustum, bit2=cone, bit3=doubleSided
  occlusion: vec4f,  // x=depthBias, y=worldMargin, z=screenLimit, w=lodHysteresis
  viewProjection: mat4x4f,
  settings: vec4f,
};
struct ObjectDesc {
  dataBlockId: u32,
  materialGroup: u32,
  objectId: u32,
  flags: u32,             // bit0=hasUv, bit1=hasColor
  meshletBase: u32,
  clusterBase: u32,
  attributeVertexBase: u32,
  meshletVertexBase: u32,
  triangleWordBase: u32,
  lodCount: u32,
  reserved0: u32,
  reserved1: u32,
  lodMeshletStart: vec4u,
  lodMeshletCount: vec4u,
  lodClusterStart: vec4u,
  lodDistances: vec4f,
};
struct Meshlet {
  vertexOffset: u32,
  vertexCount: u32,
  triangleOffset: u32,
  triangleCount: u32,
  sphere: vec4f,
  aabbMin: vec4f,
  aabbMax: vec4f,
  cone: vec4f,
  info: vec4u,          // x=clusterId, y=lod, z=flags, w=reserved
};
struct Cluster {
  sphere: vec4f,
  aabbMin: vec4f,
  aabbMax: vec4f,
  info: vec4u,
};
struct Command {
  objectIndex: u32,
  meshletIndex: u32,
  groupId: u32,
  lod: u32,
};
struct Args {
  vertexCount: u32,
  instanceCount: atomic<u32>,
  firstVertex: u32,
  firstInstance: u32,
};
struct Stats {
  overflow: atomic<u32>,
  tested: atomic<u32>,
  visible: atomic<u32>,
  clustersVisible: atomic<u32>,
  lodSwitches: atomic<u32>,
  groupCount: u32,
  occluded: atomic<u32>,
  visibleTriangles: atomic<u32>,
};
`;

const HELPERS = `
fn worldSphere(world: mat4x4f, center: vec3f, radius: f32) -> vec4f {
  let c = (world * vec4f(center, 1.0)).xyz;
  let s = max(length(world[0].xyz), max(length(world[1].xyz), length(world[2].xyz)));
  return vec4f(c, radius * s);
}
fn sphereVisible(c: vec3f, r: f32) -> bool {
  for (var k = 0u; k < 6u; k++) { let pl = params.planes[k]; if (dot(pl.xyz, c) + pl.w < -r) { return false; } }
  return true;
}
fn worldAabb(world: mat4x4f, mn: vec3f, mx: vec3f) -> array<vec3f, 2> {
  var lo = vec3f(1e30);
  var hi = vec3f(-1e30);
  for (var k = 0u; k < 8u; k++) {
    let p = vec3f(select(mn.x, mx.x, (k & 1u) != 0u), select(mn.y, mx.y, (k & 2u) != 0u), select(mn.z, mx.z, (k & 4u) != 0u));
    let q = (world * vec4f(p, 1.0)).xyz;
    lo = min(lo, q); hi = max(hi, q);
  }
  return array<vec3f, 2>(lo, hi);
}
fn aabbVisible(mn: vec3f, mx: vec3f) -> bool {
  for (var k = 0u; k < 6u; k++) {
    let pl = params.planes[k];
    let p = select(mn, mx, pl.xyz >= vec3f(0.0));
    if (dot(pl.xyz, p) + pl.w < 0.0) { return false; }
  }
  return true;
}
fn coneCulled(center: vec3f, axis: vec3f, cutoff: f32) -> bool {
  if (cutoff <= -1.0) { return false; }
  let d = normalize(params.cameraPos.xyz - center);
  let sinT = sqrt(max(0.0, 1.0 - cutoff * cutoff));
  return dot(axis, d) < -sinT - 0.02;
}
fn occlusionTest(center: vec3f, radius: f32) -> bool {
  var minUv = vec2f(1e9);
  var maxUv = vec2f(-1e9);
  var minDepth = 1e9;
  for (var k = 0u; k < 8u; k++) {
    let off = vec3f(select(-1.0, 1.0, (k & 1u) != 0u), select(-1.0, 1.0, (k & 2u) != 0u), select(-1.0, 1.0, (k & 4u) != 0u));
    let clip = params.viewProjection * vec4f(center + off * radius, 1.0);
    if (clip.w <= 0.0) { return false; }
    let ndc = clip.xyz / clip.w;
    let uv = vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    minUv = min(minUv, uv); maxUv = max(maxUv, uv);
    minDepth = min(minDepth, ndc.z);
  }
  if (!(minDepth > 0.0 && minDepth < 1.0)) { return false; }
  minUv = clamp(minUv, vec2f(0.0), vec2f(1.0));
  maxUv = clamp(maxUv, vec2f(0.0), vec2f(1.0));
  let rect = maxUv - minUv;
  if (rect.x <= 0.0 || rect.y <= 0.0) { return false; }
  if (max(rect.x, rect.y) > params.occlusion.z) { return false; }
  let sizePx = max(rect.x * params.hzbParams.x, rect.y * params.hzbParams.y);
  var level = 0u;
  if (sizePx > 1.0) { level = u32(floor(log2(sizePx))); }
  let mipCount = max(1u, u32(params.hzbParams.z));
  level = min(level, mipCount - 1u);
  let dims = vec2f(textureDimensions(hzb, i32(level)));
  let uv = (minUv + maxUv) * 0.5;
  let coord = vec2i(clamp(uv * dims, vec2f(0.0), dims - vec2f(1.0)));
  let hzbDepth = textureLoad(hzb, coord, i32(level)).r;
  return hzbDepth < 1.0 && minDepth > hzbDepth + params.occlusion.x;
}
`;

export function gpuDrivenComputeShader(workgroupSize = GPU_DRIVEN_WORKGROUP) {
  return `${COMMON}
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> objects: array<ObjectDesc>;
@group(0) @binding(2) var<storage, read> instances: array<mat4x4f>;
@group(0) @binding(3) var<storage, read> meshlets: array<Meshlet>;
@group(0) @binding(4) var<storage, read> clusters: array<Cluster>;
@group(0) @binding(5) var<storage, read_write> meshLod: array<u32>;
@group(0) @binding(6) var<storage, read_write> commands: array<Command>;
@group(0) @binding(7) var<storage, read_write> args: array<Args>;
@group(0) @binding(8) var<storage, read_write> stats: Stats;
@group(0) @binding(9) var hzb: texture_2d<f32>;
${HELPERS}

@compute @workgroup_size(${workgroupSize})
fn selectLod(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.x) { return; }
  let obj = objects[i];
  let dist = distance(instances[i][3].xyz, params.cameraPos.xyz);
  if ((params.flags.x & 32u) == 0u) { meshLod[i] = 0u; return; }
  let cur = meshLod[i];
  var targetLod = 0u;
  for (var j = 1u; j < obj.lodCount; j++) { if (dist >= obj.lodDistances[j]) { targetLod = j; } }
  if (targetLod != cur) {
    var boundary = obj.lodDistances[cur];
    if (targetLod > cur) { boundary = obj.lodDistances[targetLod]; }
    if (abs(dist - boundary) < params.occlusion.w) { targetLod = cur; }
    else { atomicAdd(&stats.lodSwitches, 1u); }
  }
  meshLod[i] = targetLod;
}

@compute @workgroup_size(${workgroupSize})
fn finalizeCommands(@builtin(global_invocation_id) gid: vec3u) {
  let g = gid.x;
  if (g >= params.counts.y) { return; }
  let n = atomicLoad(&args[g].instanceCount);
  atomicStore(&args[g].instanceCount, min(n, params.counts.w));
}

@compute @workgroup_size(${workgroupSize})
fn cullMeshlets(@builtin(global_invocation_id) gid: vec3u) {
  let objectIndex = gid.x;
  let slot = gid.y;
  if (objectIndex >= params.counts.x) { return; }
  let obj = objects[objectIndex];
  let lod = meshLod[objectIndex];
  if (lod >= obj.lodCount) { return; }
  if (slot >= obj.lodMeshletCount[lod]) { return; }
  atomicAdd(&stats.tested, 1u);
  let world = instances[objectIndex];
  let meshletIndex = obj.meshletBase + obj.lodMeshletStart[lod] + slot;
  let m = meshlets[meshletIndex];

  // Cluster（粗い判定）
  let cluster = clusters[obj.clusterBase + m.info.x];
  let cs = worldSphere(world, cluster.sphere.xyz, cluster.sphere.w);
  if ((params.flags.x & 2u) != 0u && !sphereVisible(cs.xyz, cs.w)) { return; }
  if ((params.flags.x & 1u) != 0u && params.hzbParams.w > 0.5 && occlusionTest(cs.xyz, cs.w + params.occlusion.y)) { return; }
  if (slot == 0u) { atomicAdd(&stats.clustersVisible, 1u); }

  // Meshlet（詳細判定）。bit4 が立っていない場合は Cluster 可視 = Meshlet 可視。
  let s = worldSphere(world, m.sphere.xyz, m.sphere.w);
  if ((params.flags.x & 16u) != 0u && (params.flags.x & 2u) != 0u) {
    if (!sphereVisible(s.xyz, s.w)) { return; }
    let ab = worldAabb(world, m.aabbMin.xyz, m.aabbMax.xyz);
    if (!aabbVisible(ab[0], ab[1])) { return; }
  }
  if ((params.flags.x & 16u) != 0u && (params.flags.x & 4u) != 0u && (obj.flags & 4u) == 0u) {
    let axis = normalize((world * vec4f(m.cone.xyz, 0.0)).xyz);
    if (coneCulled(s.xyz, axis, m.cone.w)) { return; }
  }
  if ((params.flags.x & 16u) != 0u && (params.flags.x & 1u) != 0u && params.hzbParams.w > 0.5 && occlusionTest(s.xyz, s.w + params.occlusion.y)) { atomicAdd(&stats.occluded, 1u); return; }

  // Draw Command 生成（Material group ごと）
  let group = obj.materialGroup;
  let idx = atomicAdd(&args[group].instanceCount, 1u);
  if (idx < params.counts.w) {
    commands[group * params.counts.w + idx] = Command(objectIndex, meshletIndex, group, lod);
    atomicAdd(&stats.visible, 1u);
    atomicAdd(&stats.visibleTriangles, m.triangleCount);
  } else {
    atomicAdd(&stats.overflow, 1u);
  }
}
`;
}

export function gpuDrivenRenderShader() {
  return `// MASSIVE ENGINE GPU driven render WGSL
${FRAME_STRUCT}
${OBJECT_STRUCT}
${VS_OUT}
struct Command { objectIndex: u32, meshletIndex: u32, groupId: u32, lod: u32 };
struct ObjectDesc {
  dataBlockId: u32, materialGroup: u32, objectId: u32, flags: u32,
  meshletBase: u32, clusterBase: u32, attributeVertexBase: u32, meshletVertexBase: u32,
  triangleWordBase: u32, lodCount: u32, reserved0: u32, reserved1: u32,
  lodMeshletStart: vec4u, lodMeshletCount: vec4u, lodClusterStart: vec4u, lodDistances: vec4f,
};
struct Meshlet {
  vertexOffset: u32, vertexCount: u32, triangleOffset: u32, triangleCount: u32,
  sphere: vec4f, aabbMin: vec4f, aabbMax: vec4f, cone: vec4f, info: vec4u,
};
@group(3) @binding(0) var<storage, read> commands: array<Command>;
@group(3) @binding(1) var<storage, read> objects: array<ObjectDesc>;
@group(3) @binding(2) var<storage, read> instances: array<mat4x4f>;
@group(3) @binding(3) var<storage, read> meshlets: array<Meshlet>;
@group(3) @binding(4) var<storage, read> meshletVertices: array<u32>;
@group(3) @binding(5) var<storage, read> triangleIndices: array<u32>;
@group(3) @binding(6) var<storage, read> attributes: array<f32>;

@vertex
fn vsMain(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VSOut {
  var out: VSOut;
  if (ii >= arrayLength(&commands)) {
    out.position = vec4f(2.0, 2.0, 2.0, 1.0);
    out.worldPos = vec3f(0.0); out.normal = vec3f(0.0, 1.0, 0.0); out.uv = vec2f(0.0); out.color = vec3f(1.0);
    return out;
  }
  let cmd = commands[ii];
  let od = objects[cmd.objectIndex];
  let m = meshlets[cmd.meshletIndex];
  if (vi >= m.triangleCount * 3u) {
    out.position = vec4f(2.0, 2.0, 2.0, 1.0);
    out.worldPos = vec3f(0.0); out.normal = vec3f(0.0, 1.0, 0.0); out.uv = vec2f(0.0); out.color = vec3f(1.0);
    return out;
  }
  let corner = m.triangleOffset + vi;
  let word = triangleIndices[od.triangleWordBase + (corner >> 2u)];
  let local = (word >> ((corner & 3u) * 8u)) & 255u;
  let gv = meshletVertices[od.meshletVertexBase + m.vertexOffset + local];
  let ab = (od.attributeVertexBase + gv) * 11u;
  let position = vec3f(attributes[ab], attributes[ab + 1u], attributes[ab + 2u]);
  let normal = vec3f(attributes[ab + 3u], attributes[ab + 4u], attributes[ab + 5u]);
  let model = instances[cmd.objectIndex];
  let world = model * vec4f(position, 1.0);
  out.position = frame.viewProj * world;
  out.worldPos = world.xyz;
  out.normal = normalize((model * vec4f(normal, 0.0)).xyz);
  out.uv = select(vec2f(0.0), vec2f(attributes[ab + 6u], attributes[ab + 7u]), (od.flags & 1u) != 0u);
  out.color = select(vec3f(1.0), vec3f(attributes[ab + 8u], attributes[ab + 9u], attributes[ab + 10u]), (od.flags & 2u) != 0u);
  return out;
}
${wgslFragmentBody()}
`;
}
