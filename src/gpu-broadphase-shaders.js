/*
 * GPU Broad Phase の WGSL（P5-C）。
 *
 * Spatial Hash Grid:
 *   buildCells    : 各 body の AABB が重なるセルへ登録（bucket は固定容量 + overflow 計数）
 *   generatePairs : 同じセル内の i<j を AABB 判定し、交差 AABB の最小 corner が属するセルを
 *                   「所有者」として 1 回だけ pair を出力する（重複除去）。
 *                   pair は atomic で compaction し、上限超過は overflow に計数する。
 *
 * Body は P5-A の 192 B レイアウト（12 vec4）。ストライドを合わせるため全フィールドを宣言する。
 */

export const GPU_BROADPHASE_WORKGROUP = 64;

export function gpuBroadphaseShader(workgroupSize = GPU_BROADPHASE_WORKGROUP) {
  return `
struct Body {
  position: vec4f,
  orientation: vec4f,
  velocity: vec4f,
  angularVelocity: vec4f,
  force: vec4f,
  torque: vec4f,
  inertia: vec4f,
  id: vec4u,
  aabbMin: vec4f,
  aabbMax: vec4f,
  prevPosition: vec4f,
  reserved: vec4f,
};
struct Params {
  counts: vec4u,   // x=bodyCount, y=bucketCount, z=bucketCapacity, w=maxPairs
  grid: vec4f,     // x=cellSize, y=maxCellsPerBody, z=maxCoord, w=0
};
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> bodies: array<Body>;
@group(0) @binding(2) var<storage, read_write> cellCounts: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> cellEntries: array<u32>;
@group(0) @binding(4) var<storage, read_write> pairCount: atomic<u32>;
@group(0) @binding(5) var<storage, read_write> pairs: array<u32>;
@group(0) @binding(6) var<storage, read_write> stats: array<atomic<u32>>;

fn halfExtents(b: Body) -> vec3f { return select(vec3f(b.position.w), b.reserved.xyz, b.id.y == 1u); }
fn aabbMin(b: Body) -> vec3f { return b.position.xyz - halfExtents(b); }
fn aabbMax(b: Body) -> vec3f { return b.position.xyz + halfExtents(b); }
fn cellOf(p: vec3f) -> vec3i { return vec3i(floor(p / params.grid.x)); }
fn clamped(c: vec3i) -> vec3i { let m = i32(params.grid.z); return clamp(c, vec3i(-m), vec3i(m)); }
fn hashCell(c: vec3i) -> u32 {
  return ((u32(c.x) * 73856093u) ^ (u32(c.y) * 19349663u) ^ (u32(c.z) * 83492791u)) % params.counts.y;
}
fn cellNumber(mn: vec3i, mx: vec3i) -> u32 { return u32((mx.x - mn.x + 1) * (mx.y - mn.y + 1) * (mx.z - mn.z + 1)); }
fn aabbOverlap(a: Body, b: Body) -> bool {
  let amin = aabbMin(a);
  let amax = aabbMax(a);
  let bmin = aabbMin(b);
  let bmax = aabbMax(b);
  return amin.x <= bmax.x && amax.x >= bmin.x && amin.y <= bmax.y && amax.y >= bmin.y && amin.z <= bmax.z && amax.z >= bmin.z;
}

@compute @workgroup_size(${workgroupSize})
fn buildCells(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.x) { return; }
  let b = bodies[i];
  if (b.id.z == 0u) { return; }
  let mn = clamped(cellOf(aabbMin(b)));
  let mx = clamped(cellOf(aabbMax(b)));
  let n = cellNumber(mn, mx);
  if (n > u32(params.grid.y)) { atomicAdd(&stats[2], 1u); return; }
  for (var x = mn.x; x <= mx.x; x++) {
    for (var y = mn.y; y <= mx.y; y++) {
      for (var z = mn.z; z <= mx.z; z++) {
        let h = hashCell(vec3i(x, y, z));
        let slot = atomicAdd(&cellCounts[h], 1u);
        if (slot < params.counts.z) { cellEntries[h * params.counts.z + slot] = i; atomicAdd(&stats[3], 1u); }
        else { atomicAdd(&stats[2], 1u); }
      }
    }
  }
}

@compute @workgroup_size(${workgroupSize})
fn generatePairs(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.x) { return; }
  let a = bodies[i];
  if (a.id.z == 0u) { return; }
  let mn = clamped(cellOf(aabbMin(a)));
  let mx = clamped(cellOf(aabbMax(a)));
  let n = cellNumber(mn, mx);
  if (n > u32(params.grid.y)) { return; }
  for (var x = mn.x; x <= mx.x; x++) {
    for (var y = mn.y; y <= mx.y; y++) {
      for (var z = mn.z; z <= mx.z; z++) {
        let c = vec3i(x, y, z);
        let h = hashCell(c);
        let cnt = min(atomicLoad(&cellCounts[h]), params.counts.z);
        for (var si = 0u; si < cnt; si++) {
          let j = cellEntries[h * params.counts.z + si];
          if (j <= i) { continue; }
          let b = bodies[j];
          if (b.id.z == 0u) { continue; }
          if (!aabbOverlap(a, b)) { continue; }
          // 交差 AABB の最小 corner のセルを所有者にして 1 回だけ出力（重複除去）
          let interMin = max(aabbMin(a), aabbMin(b));
          let owner = clamped(cellOf(interMin));
          if (any(owner != c)) { continue; }
          let idx = atomicAdd(&pairCount, 1u);
          if (idx < params.counts.w) { pairs[idx * 2u] = i; pairs[idx * 2u + 1u] = j; }
          else { atomicAdd(&stats[1], 1u); }
        }
      }
    }
  }
}
`;
}
