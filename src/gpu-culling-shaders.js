/*
 * GPU Culling の WGSL。
 *
 * 1) 汎用 CullingSystem: 明示的な Bounding Sphere / AABB を frustum 6 平面で判定し、
 *    visibility flag・可視 index の compaction・統計・indirect args を書く。
 * 2) InstancedMesh 統合: インスタンス行列からワールド空間の境界球を作り、
 *    可視インスタンスだけを描画バッファへ詰め、Indirect Draw の instanceCount を GPU で書く。
 *
 * 座標系は既存エンジン（列優先 mat4、OpenGL 規約の射影）に合わせ、
 * CPU の Frustum と同じ 6 平面（left,right,bottom,top,near,far）を渡す。
 */

export const CULL_WORKGROUP_SIZE = 64;

/** 汎用 CullingSystem の Compute。mode 0 = sphere, 1 = AABB。 */
export function cullingShader(workgroupSize = CULL_WORKGROUP_SIZE) {
  return `
struct ObjectData {
  sphere: vec4f,    // xyz=center, w=radius
  aabbMin: vec4f,
  aabbMax: vec4f,
  payload: vec4f,   // x=payload id, y=distance, ...
};
struct Params {
  planes: array<vec4f, 6>,
  counts: vec4u,    // x=objectCount, y=mode (0 sphere / 1 aabb)
  extra: vec4u,
};
struct Stats {
  visible: atomic<u32>,
  culled: atomic<u32>,
  total: u32,
  pad: u32,
};
struct DrawArgs {
  vertexCount: u32,
  instanceCount: atomic<u32>,
  firstVertex: u32,
  firstInstance: u32,
};
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> objects: array<ObjectData>;
@group(0) @binding(2) var<storage, read_write> visibility: array<u32>;
@group(0) @binding(3) var<storage, read_write> visibleIndices: array<u32>;
@group(0) @binding(4) var<storage, read_write> stats: Stats;
@group(0) @binding(5) var<storage, read_write> args: DrawArgs;

@compute @workgroup_size(${workgroupSize})
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.x) { return; }
  let o = objects[i];
  var vis = true;
  if (params.counts.y == 0u) {
    for (var k = 0u; k < 6u; k++) {
      let pl = params.planes[k];
      if (dot(pl.xyz, o.sphere.xyz) + pl.w < -o.sphere.w) { vis = false; }
    }
  } else {
    for (var k = 0u; k < 6u; k++) {
      let pl = params.planes[k];
      let p = select(o.aabbMin.xyz, o.aabbMax.xyz, pl.xyz >= vec3f(0.0));
      if (dot(pl.xyz, p) + pl.w < 0.0) { vis = false; }
    }
  }
  if (vis) {
    visibility[i] = 1u;
    let idx = atomicAdd(&stats.visible, 1u);
    visibleIndices[idx] = i;
    atomicAdd(&args.instanceCount, 1u);
  } else {
    visibility[i] = 0u;
    atomicAdd(&stats.culled, 1u);
  }
}
`;
}

/**
 * InstancedMesh 用 Compute。インスタンス行列（ローカル）とジオメトリのローカル境界球から
 * ワールド境界球を作り、Frustum + HZB Occlusion で判定して可視インスタンスを compaction する。
 * HZB は前フレームの深度から作られた保守的な最大深度 mip チェーン。
 */
export function instancedCullingShader(workgroupSize = CULL_WORKGROUP_SIZE) {
  return `
struct Params {
  planes: array<vec4f, 6>,
  sphere: vec4f,        // xyz=local center, w=local radius
  counts: vec4u,        // x=instanceCount
  world: mat4x4f,
  viewProjection: mat4x4f,
  hzbParams: vec4f,     // x=level0 width, y=level0 height, z=mipCount, w=hzb available
  occlusion: vec4f,    // x=depthBias, y=worldMargin, z=screenLimit, w=flags (1=occlusion, 2=frustum)
};
struct Args {
  vertexCount: u32,
  instanceCount: atomic<u32>,
  firstVertex: u32,
  firstInstance: u32,
};
struct Stats {
  visible: atomic<u32>,
  culled: atomic<u32>,
  occluded: atomic<u32>,
  total: u32,
};
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> matrices: array<mat4x4f>;
@group(0) @binding(2) var<storage, read> colors: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> outMatrices: array<mat4x4f>;
@group(0) @binding(4) var<storage, read_write> outColors: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> args: Args;
@group(0) @binding(6) var<storage, read_write> visibility: array<u32>;
@group(0) @binding(7) var<storage, read_write> stats: Stats;
@group(0) @binding(8) var hzb: texture_2d<f32>;

/** ワールド球を画面矩形＋最小深度へ射影し、HZB と比較する（不確実なら false = 描画）。 */
fn occlusionTest(center: vec3f, radius: f32) -> bool {
  var minUv = vec2f(1e9);
  var maxUv = vec2f(-1e9);
  var minDepth = 1e9;
  for (var k = 0u; k < 8u; k++) {
    let off = vec3f(select(-1.0, 1.0, (k & 1u) != 0u), select(-1.0, 1.0, (k & 2u) != 0u), select(-1.0, 1.0, (k & 4u) != 0u));
    let clip = params.viewProjection * vec4f(center + off * radius, 1.0);
    if (clip.w <= 0.0) { return false; } // カメラの後ろ・境界は描画
    let ndc = clip.xyz / clip.w;
    let uv = vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    minUv = min(minUv, uv);
    maxUv = max(maxUv, uv);
    minDepth = min(minDepth, ndc.z);
  }
  if (!(minDepth > 0.0 && minDepth < 1.0)) { return false; }
  minUv = clamp(minUv, vec2f(0.0), vec2f(1.0));
  maxUv = clamp(maxUv, vec2f(0.0), vec2f(1.0));
  let rect = maxUv - minUv;
  if (rect.x <= 0.0 || rect.y <= 0.0) { return false; }
  if (max(rect.x, rect.y) > params.occlusion.z) { return false; } // 大きすぎる物は判定しない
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

@compute @workgroup_size(${workgroupSize})
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.x) { return; }
  let m = matrices[i];
  let world = params.world * m;
  let center = (world * vec4f(params.sphere.xyz, 1.0)).xyz;
  let sx = length(world[0].xyz);
  let sy = length(world[1].xyz);
  let sz = length(world[2].xyz);
  let radius = params.sphere.w * max(sx, max(sy, sz));

  var frustumVisible = true;
  if ((u32(params.occlusion.w) & 2u) != 0u) {
    for (var k = 0u; k < 6u; k++) {
      let pl = params.planes[k];
      if (dot(pl.xyz, center) + pl.w < -radius) { frustumVisible = false; }
    }
  }
  var occluded = false;
  if (frustumVisible && (u32(params.occlusion.w) & 1u) != 0u && params.hzbParams.w > 0.5) {
    occluded = occlusionTest(center, radius + params.occlusion.y);
  }
  if (frustumVisible && !occluded) {
    let idx = atomicAdd(&args.instanceCount, 1u);
    outMatrices[idx] = m;
    outColors[idx] = colors[i];
    visibility[i] = 1u;
    atomicAdd(&stats.visible, 1u);
  } else {
    visibility[i] = 0u;
    if (!frustumVisible) { atomicAdd(&stats.culled, 1u); } else { atomicAdd(&stats.occluded, 1u); }
  }
}
`;
}
