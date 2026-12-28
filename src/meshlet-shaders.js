/*
 * Meshlet / Cluster Culling の WGSL（P4-B）。
 *
 * 1) Culling Compute
 *    - cullClusters: Cluster 単位で Frustum + HZB
 *    - cullMeshlets: Meshlet 単位で Frustum（球 + AABB）+ Normal Cone + HZB
 *      可視 Meshlet を compaction し、Indirect Draw の instanceCount を GPU が書く。
 * 2) Meshlet Render（vertex shader）
 *    - visibleMeshlets[instance] → Meshlet descriptor → local index → global vertex
 *    - 既存の Fragment Shader（ライティング / テクスチャ / フォグ）をそのまま再利用する。
 */
import { FRAME_STRUCT, OBJECT_STRUCT, VS_OUT, wgslFragmentBody } from './render/backends/webgpu-shaders.js';

export const MESHLET_CULL_WORKGROUP = 64;

const MESHLET_STRUCTS = `
struct Params {
  planes: array<vec4f, 6>,
  cameraPos: vec4f,
  hzbParams: vec4f,   // x=level0 width, y=height, z=mipCount, w=available
  counts: vec4u,     // x=meshletCount, y=clusterCount, z=selectedLod, w=flags
  occlusion: vec4f,  // x=depthBias, y=worldMargin, z=screenLimit, w=reserved
  world: mat4x4f,
  viewProjection: mat4x4f,
};
struct Meshlet {
  vertexOffset: u32,
  vertexCount: u32,
  triangleOffset: u32,
  triangleCount: u32,
  sphere: vec4f,
  aabbMin: vec4f,
  aabbMax: vec4f,
  cone: vec4f,       // xyz=axis, w=cos(half angle)（-1 は無効）
  info: vec4u,       // x=clusterId, y=lod, z=flags, w=reserved
};
struct Cluster {
  sphere: vec4f,
  aabbMin: vec4f,
  aabbMax: vec4f,
  info: vec4u,       // x=meshletOffset, y=meshletCount, z=lod, w=index
};
struct Stats {
  clustersVisible: atomic<u32>,
  meshletsVisible: atomic<u32>,
  meshletsCulled: atomic<u32>,
  meshletsOccluded: atomic<u32>,
  coneCulled: atomic<u32>,
  totalMeshlets: u32,
  selectedLod: u32,
  visibleTriangles: atomic<u32>,
};
struct Args {
  vertexCount: u32,
  instanceCount: atomic<u32>,
  firstVertex: u32,
  firstInstance: u32,
};
`;

const CULL_HELPERS = `
fn toWorldSphere(center: vec3f, radius: f32) -> vec4f {
  let w = params.world;
  let c = (w * vec4f(center, 1.0)).xyz;
  let s = max(length(w[0].xyz), max(length(w[1].xyz), length(w[2].xyz)));
  return vec4f(c, radius * s);
}
fn sphereVisible(c: vec3f, r: f32) -> bool {
  for (var k = 0u; k < 6u; k++) {
    let pl = params.planes[k];
    if (dot(pl.xyz, c) + pl.w < -r) { return false; }
  }
  return true;
}
fn worldAabb(mn: vec3f, mx: vec3f) -> array<vec3f, 2> {
  var lo = vec3f(1e30);
  var hi = vec3f(-1e30);
  for (var k = 0u; k < 8u; k++) {
    let p = vec3f(select(mn.x, mx.x, (k & 1u) != 0u), select(mn.y, mx.y, (k & 2u) != 0u), select(mn.z, mx.z, (k & 4u) != 0u));
    let q = (params.world * vec4f(p, 1.0)).xyz;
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

export function meshletCullingShader(workgroupSize = MESHLET_CULL_WORKGROUP) {
  return `${MESHLET_STRUCTS}
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> meshlets: array<Meshlet>;
@group(0) @binding(2) var<storage, read> clusters: array<Cluster>;
@group(0) @binding(3) var<storage, read_write> clusterVisibility: array<u32>;
@group(0) @binding(4) var<storage, read_write> meshletVisibility: array<u32>;
@group(0) @binding(5) var<storage, read_write> visibleMeshlets: array<u32>;
@group(0) @binding(6) var<storage, read_write> stats: Stats;
@group(0) @binding(7) var<storage, read_write> args: Args;
@group(0) @binding(8) var hzb: texture_2d<f32>;
${CULL_HELPERS}

@compute @workgroup_size(${workgroupSize})
fn cullClusters(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.y) { return; }
  let c = clusters[i];
  var vis = c.info.z == params.counts.z;
  let s = toWorldSphere(c.sphere.xyz, c.sphere.w);
  if (vis && (params.counts.w & 2u) != 0u) { vis = sphereVisible(s.xyz, s.w); }
  if (vis && (params.counts.w & 1u) != 0u && params.hzbParams.w > 0.5) { vis = !occlusionTest(s.xyz, s.w + params.occlusion.y); }
  clusterVisibility[i] = select(0u, 1u, vis);
  if (vis) { atomicAdd(&stats.clustersVisible, 1u); }
}

@compute @workgroup_size(${workgroupSize})
fn cullMeshlets(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.x) { return; }
  let m = meshlets[i];
  var vis = m.info.y == params.counts.z;
  if (vis && (m.info.x >= params.counts.y || clusterVisibility[m.info.x] == 0u)) { vis = false; }
  let s = toWorldSphere(m.sphere.xyz, m.sphere.w);
  if (vis && (params.counts.w & 2u) != 0u) {
    if (!sphereVisible(s.xyz, s.w)) { vis = false; }
    else {
      let ab = worldAabb(m.aabbMin.xyz, m.aabbMax.xyz);
      if (!aabbVisible(ab[0], ab[1])) { vis = false; }
    }
  }
  var cone = false;
  if (vis && (params.counts.w & 4u) != 0u && (params.counts.w & 8u) == 0u) {
    let axis = normalize((params.world * vec4f(m.cone.xyz, 0.0)).xyz);
    cone = coneCulled(s.xyz, axis, m.cone.w);
    if (cone) { vis = false; }
  }
  var occ = false;
  if (vis && (params.counts.w & 1u) != 0u && params.hzbParams.w > 0.5) {
    occ = occlusionTest(s.xyz, s.w + params.occlusion.y);
    if (occ) { vis = false; }
  }
  meshletVisibility[i] = select(0u, 1u, vis);
  if (vis) {
    let idx = atomicAdd(&args.instanceCount, 1u);
    visibleMeshlets[idx] = i;
    atomicAdd(&stats.meshletsVisible, 1u);
    atomicAdd(&stats.visibleTriangles, m.triangleCount);
  } else if (occ) { atomicAdd(&stats.meshletsOccluded, 1u); }
  else if (cone) { atomicAdd(&stats.coneCulled, 1u); }
  else { atomicAdd(&stats.meshletsCulled, 1u); }
}
`;
}

/** Meshlet 描画用の頂点シェーダ（既存の Fragment を再利用）。 */
export function meshletRenderShader({ uv = false, vcolor = false } = {}) {
  const uvBinding = uv ? '@group(3) @binding(6) var<storage, read> uvs: array<f32>;\n' : '';
  const colBinding = vcolor ? '@group(3) @binding(7) var<storage, read> colors: array<f32>;\n' : '';
  const uvOut = uv ? 'vec2f(uvs[gv * 2u], uvs[gv * 2u + 1u])' : 'vec2f(0.0)';
  const colOut = vcolor ? 'vec3f(colors[gv * 3u], colors[gv * 3u + 1u], colors[gv * 3u + 2u])' : 'vec3f(1.0)';
  return `// MASSIVE ENGINE meshlet WGSL
${FRAME_STRUCT}
${OBJECT_STRUCT}
${VS_OUT}
struct Meshlet {
  vertexOffset: u32,
  vertexCount: u32,
  triangleOffset: u32,
  triangleCount: u32,
  sphere: vec4f,
  aabbMin: vec4f,
  aabbMax: vec4f,
  cone: vec4f,
  info: vec4u,
};
@group(3) @binding(0) var<storage, read> meshlets: array<Meshlet>;
@group(3) @binding(1) var<storage, read> triangleIndices: array<u32>;
@group(3) @binding(2) var<storage, read> meshletVertices: array<u32>;
@group(3) @binding(3) var<storage, read> visibleMeshlets: array<u32>;
@group(3) @binding(4) var<storage, read> positions: array<f32>;
@group(3) @binding(5) var<storage, read> normals: array<f32>;
${uvBinding}${colBinding}

@vertex
fn vsMain(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VSOut {
  var out: VSOut;
  let mi = visibleMeshlets[ii];
  let m = meshlets[mi];
  if (vi >= m.triangleCount * 3u) {
    out.position = vec4f(2.0, 2.0, 2.0, 1.0);
    out.worldPos = vec3f(0.0); out.normal = vec3f(0.0, 1.0, 0.0); out.uv = vec2f(0.0); out.color = vec3f(1.0);
    return out;
  }
  let corner = m.triangleOffset + vi;
  let word = triangleIndices[corner >> 2u];
  let local = (word >> ((corner & 3u) * 8u)) & 255u;
  let gv = meshletVertices[m.vertexOffset + local];
  let position = vec3f(positions[gv * 3u], positions[gv * 3u + 1u], positions[gv * 3u + 2u]);
  let normal = vec3f(normals[gv * 3u], normals[gv * 3u + 1u], normals[gv * 3u + 2u]);
  let world = obj.model * vec4f(position, 1.0);
  out.position = frame.viewProj * world;
  out.worldPos = world.xyz;
  out.normal = normalize((obj.normalMat * vec4f(normal, 0.0)).xyz);
  out.uv = ${uvOut};
  out.color = ${colOut};
  return out;
}
${wgslFragmentBody()}
`;
}
