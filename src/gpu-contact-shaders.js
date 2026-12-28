/*
 * GPU Narrow Phase / Contact Generation の WGSL（P5-H）。
 *
 * Candidate Pair（P5-C の GPU Broad Phase 出力）ごとに 1 invocation。
 *   Sphere×Sphere / Sphere×AABB / AABB×AABB / Plane
 * 衝突なら Contact Buffer へ atomic compaction で書く。上限超過は overflow に計数する。
 * 回転付き Box（OBB）は未対応: Box は AABB として判定する。
 * Contact Solver は CPU（このシェーダは Contact 生成まで）。
 */

export const GPU_CONTACT_WORKGROUP = 64;
export const GPU_CONTACT_BYTES = 64; // vec4 alignment: a,b + pad + normal + point + extra

export function gpuNarrowPhaseShader(workgroupSize = GPU_CONTACT_WORKGROUP) {
  return `
struct Body {
  position: vec4f, orientation: vec4f, velocity: vec4f, angularVelocity: vec4f,
  force: vec4f, torque: vec4f, inertia: vec4f, id: vec4u,
  aabbMin: vec4f, aabbMax: vec4f, prevPosition: vec4f, reserved: vec4f,
};
struct Params {
  counts: vec4u,    // x=bodyCount, y=pairCount, z=maxContacts, w=flags(bit0 ground)
  settings: vec4f,  // x=groundY, y=restitution, z=slop, w=0
};
struct Contact {
  a: u32, b: u32,
  jn: atomic<u32>,  // 固定小数点の累積法線 Impulse
  jt: atomic<u32>,  // 固定小数点の累積接線 Impulse
  normal: vec4f,    // xyz=normal, w=penetration
  point: vec4f,     // xyz=contact point, w=0
  extra: vec4u,     // x=shapeA, y=shapeB, z=flags, w=pairIndex
};
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> bodies: array<Body>;
@group(0) @binding(2) var<storage, read> pairs: array<u32>;
@group(0) @binding(3) var<storage, read_write> contacts: array<Contact>;
@group(0) @binding(4) var<storage, read_write> contactCount: atomic<u32>;
@group(0) @binding(5) var<storage, read_write> stats: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read_write> delta: array<atomic<i32>>; // body × 8 (dv3, dw3, pad, pad)

const IMPULSE_SCALE: f32 = 100000.0;

fn halfExtents(b: Body) -> vec3f { return select(vec3f(b.position.w), b.reserved.xyz, b.id.y == 1u); }
fn pushContact(a: u32, b: u32, n: vec3f, pen: f32, pt: vec3f, sa: u32, sb: u32, pi: u32) {
  let idx = atomicAdd(&contactCount, 1u);
  if (idx < params.counts.z) {
    contacts[idx].a = a; contacts[idx].b = b;
    contacts[idx].normal = vec4f(n, pen); contacts[idx].point = vec4f(pt, 0.0); contacts[idx].extra = vec4u(sa, sb, 0u, pi);
    atomicStore(&contacts[idx].jn, 0u); atomicStore(&contacts[idx].jt, 0u);
    atomicAdd(&stats[0], 1u);
  } else { atomicAdd(&stats[1], 1u); }
}
fn testPair(ia: u32, ib: u32) {
  if (ia >= params.counts.x || ib >= params.counts.x) { return; }
  let A = bodies[ia]; let B = bodies[ib];
  if (A.id.z == 0u || B.id.z == 0u) { return; }
  let sa = A.id.y; let sb = B.id.y; // 0 sphere, 1 box
  let ca = A.position.xyz; let cb = B.position.xyz;
  let ha = halfExtents(A); let hb = halfExtents(B);
  if (sa == 0u && sb == 0u) {
    let d = cb - ca; let dist = length(d); let r = A.position.w + B.position.w;
    if (dist < r) { pushContact(ia, ib, normalize(select(vec3f(1,0,0), d, dist > 1e-9)), r - dist, (ca + cb) * 0.5, sa, sb, 0u); }
  } else if (sa == 0u || sb == 0u) {
    let sp = select(ca, cb, sa != 0u); let sr = select(A.position.w, B.position.w, sa != 0u);
    let bmin = select(B.aabbMin.xyz, A.aabbMin.xyz, sa != 0u); let bmax = select(B.aabbMax.xyz, A.aabbMax.xyz, sa != 0u);
    let closest = clamp(sp, bmin, bmax); let d = sp - closest; let dist = length(d);
    if (dist < sr) {
      var n = vec3f(0,1,0);
      if (dist > 1e-9) { n = d / dist; } else { let ox = min(sp.x - bmin.x, bmax.x - sp.x); let oy = min(sp.y - bmin.y, bmax.y - sp.y); let oz = min(sp.z - bmin.z, bmax.z - sp.z); if (oy <= ox && oy <= oz) { n = vec3f(0, sign(sp.y - (bmin.y + bmax.y) * 0.5), 0); } else if (ox <= oz) { n = vec3f(sign(sp.x - (bmin.x + bmax.x) * 0.5), 0, 0); } else { n = vec3f(0, 0, sign(sp.z - (bmin.z + bmax.z) * 0.5)); } }
      // normal は sphere → box
      let nn = select(-n, n, sa == 0u);
      pushContact(ia, ib, nn, sr - dist, closest, sa, sb, 0u);
    }
  } else {
    let ox = min(A.aabbMax.x, B.aabbMax.x) - max(A.aabbMin.x, B.aabbMin.x);
    let oy = min(A.aabbMax.y, B.aabbMax.y) - max(A.aabbMin.y, B.aabbMin.y);
    let oz = min(A.aabbMax.z, B.aabbMax.z) - max(A.aabbMin.z, B.aabbMin.z);
    if (ox > 0.0 && oy > 0.0 && oz > 0.0) {
      let ac = (A.aabbMin.xyz + A.aabbMax.xyz) * 0.5; let bc = (B.aabbMin.xyz + B.aabbMax.xyz) * 0.5;
      var n = vec3f(0,0,0); var pen = ox;
      if (oy < pen) { pen = oy; } if (oz < pen) { pen = oz; }
      if (pen == ox) { n = vec3f(sign(bc.x - ac.x), 0, 0); } else if (pen == oy) { n = vec3f(0, sign(bc.y - ac.y), 0); } else { n = vec3f(0, 0, sign(bc.z - ac.z)); }
      let pt = (max(A.aabbMin.xyz, B.aabbMin.xyz) + min(A.aabbMax.xyz, B.aabbMax.xyz)) * 0.5;
      pushContact(ia, ib, n, pen, pt, sa, sb, 0u);
    }
  }
}

@compute @workgroup_size(${workgroupSize})
fn generateContacts(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.y) { return; }
  atomicAdd(&stats[2], 1u);
  testPair(pairs[i * 2u], pairs[i * 2u + 1u]);
}

@compute @workgroup_size(${workgroupSize})
fn clearDelta(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.x) { return; }
  for (var k = 0u; k < 8u; k++) { atomicStore(&delta[i * 8u + k], 0); }
}
fn invMassOf(b: Body) -> f32 { return b.force.w; }
fn rotateByQuat(q: vec4f, v: vec3f) -> vec3f { let t = 2.0 * cross(q.xyz, v); return v + q.w * t + cross(q.xyz, t); }
// ワールド空間の逆慣性: 局所対角テンソルを姿勢で回転する。settings.w < 0.5 は旧来の等方近似（前後比較用）。
fn invInertiaWorld(b: Body, v: vec3f) -> vec3f {
  if (params.settings.w < 0.5) { return v * b.inertia.x; }
  let q = b.orientation;
  let lv = rotateByQuat(vec4f(-q.xyz, q.w), v);
  let sv = vec3f(lv.x * b.inertia.x, lv.y * b.inertia.y, lv.z * b.inertia.z);
  return rotateByQuat(q, sv);
}
fn velocityAt(b: Body, r: vec3f) -> vec3f {
  return b.velocity.xyz + cross(b.angularVelocity.xyz, r);
}
fn applyImpulse(i: u32, b: Body, r: vec3f, imp: vec3f, sign: f32) {
  let im = invMassOf(b);
  atomicAdd(&delta[i * 8u + 0u], i32(round(sign * imp.x * im * IMPULSE_SCALE)));
  atomicAdd(&delta[i * 8u + 1u], i32(round(sign * imp.y * im * IMPULSE_SCALE)));
  atomicAdd(&delta[i * 8u + 2u], i32(round(sign * imp.z * im * IMPULSE_SCALE)));
  var dw = invInertiaWorld(b, cross(r, imp));
  dw *= select(1.0, 0.5, params.settings.w >= 0.5); // テンソル版は Jacobi の過剰補正を避けるため 0.5 緩和
  atomicAdd(&delta[i * 8u + 3u], i32(round(sign * dw.x * IMPULSE_SCALE)));
  atomicAdd(&delta[i * 8u + 4u], i32(round(sign * dw.y * IMPULSE_SCALE)));
  atomicAdd(&delta[i * 8u + 5u], i32(round(sign * dw.z * IMPULSE_SCALE)));
}
@compute @workgroup_size(${workgroupSize})
fn solveNormal(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.y) { return; }
  let ca = contacts[i].a;
  let cb = contacts[i].b;
  let cn = contacts[i].normal.xyz;
  let cp = contacts[i].point.xyz;
  if (ca >= params.counts.x) { return; }
  let A = bodies[ca];
  let hasB = cb != 0xFFFFFFFFu && cb < params.counts.x;
  var B = A;
  if (hasB) { B = bodies[cb]; }
  let n = cn;
  let rA = cp - A.position.xyz;
  let rB = cp - B.position.xyz;
  let vA = velocityAt(A, rA);
  let vB = velocityAt(B, rB);
  let rv = vB - vA;
  let vn = dot(rv, n);
  if (vn < 0.0) {
    let imA = invMassOf(A);
    let imB = select(0.0, invMassOf(B), hasB);
    let rnA = cross(rA, n);
    let rnB = cross(rB, n);
    let k = imA + imB + dot(rnA, invInertiaWorld(A, rnA)) + select(0.0, dot(rnB, invInertiaWorld(B, rnB)), hasB);
    if (k > 1e-9) {
      let e = select(params.settings.y, 0.0, abs(vn) < params.settings.z);
      var j = -(1.0 + e) * vn / k;
      let old = f32(atomicLoad(&contacts[i].jn)) / IMPULSE_SCALE;
      let nj = max(old + j, 0.0);
      j = nj - old;
      atomicStore(&contacts[i].jn, u32(i32(round(nj * IMPULSE_SCALE))));
      let imp = n * j;
      applyImpulse(ca, A, rA, imp, -1.0);
      if (hasB) { applyImpulse(cb, B, rB, imp, 1.0); }
    }
  }
}
@compute @workgroup_size(${workgroupSize})
fn solveFriction(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.y) { return; }
  let ca = contacts[i].a;
  let cb = contacts[i].b;
  let cn = contacts[i].normal.xyz;
  let cp = contacts[i].point.xyz;
  if (ca >= params.counts.x) { return; }
  let A = bodies[ca];
  let hasB = cb != 0xFFFFFFFFu && cb < params.counts.x;
  var B = A;
  if (hasB) { B = bodies[cb]; }
  let n = cn;
  let rA = cp - A.position.xyz;
  let rB = cp - B.position.xyz;
  let rv = velocityAt(B, rB) - velocityAt(A, rA);
  let vn = dot(rv, n);
  var t = rv - n * vn;
  let tl = length(t);
  if (tl < 1e-6) { return; }
  t = t / tl;
  let imA = invMassOf(A);
  let imB = select(0.0, invMassOf(B), hasB);
  let rtA = cross(rA, t);
  let rtB = cross(rB, t);
  let k = imA + imB + dot(rtA, invInertiaWorld(A, rtA)) + select(0.0, dot(rtB, invInertiaWorld(B, rtB)), hasB);
  if (k <= 1e-9) { return; }
  let j = -dot(rv, t) / k;
  let maxF = f32(atomicLoad(&contacts[i].jn)) / IMPULSE_SCALE * 0.6;
  let old = f32(atomicLoad(&contacts[i].jt)) / IMPULSE_SCALE;
  let nt = clamp(old + j, -maxF, maxF);
  let dj = nt - old;
  atomicStore(&contacts[i].jt, u32(i32(round(nt * IMPULSE_SCALE))));
  let imp = t * dj;
  applyImpulse(ca, A, rA, imp, -1.0);
  if (hasB) { applyImpulse(cb, B, rB, imp, 1.0); }
}
@compute @workgroup_size(${workgroupSize})
fn applyDelta(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.x) { return; }
  var b = bodies[i];
  if (b.id.z == 0u) { return; }
  let inv = 1.0 / IMPULSE_SCALE;
  let dv = vec3f(f32(atomicLoad(&delta[i * 8u + 0u])), f32(atomicLoad(&delta[i * 8u + 1u])), f32(atomicLoad(&delta[i * 8u + 2u]))) * inv;
  let dw = vec3f(f32(atomicLoad(&delta[i * 8u + 3u])), f32(atomicLoad(&delta[i * 8u + 4u])), f32(atomicLoad(&delta[i * 8u + 5u]))) * inv;
  b.velocity = vec4f(b.velocity.xyz + dv, b.velocity.w);
  b.angularVelocity = vec4f(b.angularVelocity.xyz + dw, b.angularVelocity.w);
  bodies[i] = b;
  for (var k = 0u; k < 8u; k++) { atomicStore(&delta[i * 8u + k], 0); }
}

@compute @workgroup_size(${workgroupSize})
fn generatePlaneContacts(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.x || (params.counts.w & 1u) == 0u) { return; }
  let b = bodies[i];
  if (b.id.z == 0u) { return; }
  let h = halfExtents(b);
  let pen = params.settings.x - (b.position.y - h.y);
  if (pen > 0.0) { pushContact(i, 0xFFFFFFFFu, vec3f(0, -1, 0), pen, vec3f(b.position.x, params.settings.x, b.position.z), b.id.y, 2u, 0u); atomicAdd(&stats[3], 1u); }
}
`;
}
