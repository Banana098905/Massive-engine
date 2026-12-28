/*
 * GPU Physics の WGSL（P5-A）。
 *
 * Body レイアウトは src/gpu-physics.js の GPU_PHYSICS_LAYOUT（192 B）と一致:
 *   position / orientation / velocity / angularVelocity / force / torque / inertia /
 *   id / aabbMin / aabbMax / prevPosition / reserved
 *
 * 1 invocation = 1 body。P5-A は
 *   Force 積分 → Velocity 積分 → Position 積分 → 回転積分 → 地面平面 → AABB → instance 出力
 * を行う。Constraint / 本格 Collision は P5-B 以降（このシェーダには入れない）。
 */

export function gpuPhysicsShader(workgroupSize = 64) {
  return `
struct Body {
  position: vec4f,
  orientation: vec4f,
  velocity: vec4f,
  angularVelocity: vec4f,
  force: vec4f,        // xyz=force, w=inverse mass
  torque: vec4f,       // xyz=torque, w=mass
  inertia: vec4f,      // xyz=inverse inertia, w=flags
  id: vec4u,           // x=id, y=shape, z=alive, w=sleep
  aabbMin: vec4f,
  aabbMax: vec4f,
  prevPosition: vec4f,
  reserved: vec4f,
};
struct Params {
  gravity: vec4f,      // xyz=gravity, w=dt
  settings: vec4f,     // x=restitution, y=groundY, z=ground enabled, w=bodyCount
  boundsMin: vec4f,
  boundsMax: vec4f,
  flags: vec4u,        // x=instanceCount, y=flags(bit0 ground, bit1 instanceOutput), z=tick, w=substep
};
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> bodies: array<Body>;
@group(0) @binding(2) var<storage, read_write> instanceMatrices: array<mat4x4f>;

fn quatMat(q: vec4f) -> mat3x3f {
  let x = q.x; let y = q.y; let z = q.z; let w = q.w;
  let xx = x * x; let yy = y * y; let zz = z * z;
  let xy = x * y; let xz = x * z; let yz = y * z;
  let wx = w * x; let wy = w * y; let wz = w * z;
  return mat3x3f(
    vec3f(1.0 - 2.0 * (yy + zz), 2.0 * (xy + wz), 2.0 * (xz - wy)),
    vec3f(2.0 * (xy - wz), 1.0 - 2.0 * (xx + zz), 2.0 * (yz + wx)),
    vec3f(2.0 * (xz + wy), 2.0 * (yz - wx), 1.0 - 2.0 * (xx + yy))
  );
}
fn compose(p: vec3f, q: vec4f, r: f32) -> mat4x4f {
  let m = quatMat(q);
  return mat4x4f(vec4f(m[0] * r, 0.0), vec4f(m[1] * r, 0.0), vec4f(m[2] * r, 0.0), vec4f(p, 1.0));
}

@compute @workgroup_size(${workgroupSize})
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u32(params.settings.w)) { return; }
  var b = bodies[i];
  if (b.id.z == 0u) { return; }
  let invMass = b.force.w;
  if (invMass > 0.0) {
    let dt = params.gravity.w;
    // Force → Velocity
    var v = b.velocity.xyz + (params.gravity.xyz * invMass + b.force.xyz * invMass) * dt;
    v *= max(0.0, 1.0 - b.velocity.w * dt);
    let speed = length(v);
    if (speed > 1000.0) { v *= 1000.0 / speed; }
    // Velocity → Position
    var p = b.position.xyz + v * dt;
    let radius = b.position.w;
    // 地面平面（P5-A の最小 Collision）
    if (params.settings.z > 0.5 && p.y < params.settings.y + radius) {
      p.y = params.settings.y + radius;
      if (v.y < 0.0) { v.y = -v.y * params.settings.x; }
    }
    b.position = vec4f(p, radius);
    b.velocity = vec4f(v, b.velocity.w);
    // Angular
    // Angular: ワールドのトルクを局所空間へ回し、対角慣性を掛けて戻す（I_world⁻¹ = R diag Rᵀ）
    let m = quatMat(b.orientation);
    let lt = vec3f(dot(m[0], b.torque.xyz), dot(m[1], b.torque.xyz), dot(m[2], b.torque.xyz));
    let la = lt * b.inertia.xyz;
    let wa = m[0] * la.x + m[1] * la.y + m[2] * la.z;
    var w = b.angularVelocity.xyz + wa * dt;
    w *= max(0.0, 1.0 - b.angularVelocity.w * dt);
    b.angularVelocity = vec4f(w, b.angularVelocity.w);
    let q = b.orientation;
    let hw = w * 0.5 * dt;
    let dq = vec4f(hw * q.w + cross(hw, q.xyz), -dot(hw, q.xyz));
    b.orientation = normalize(q + dq);
    var half = vec3f(radius);
    if (b.id.y == 1u) { half = b.reserved.xyz; }
    b.aabbMin = vec4f(p - half, 0.0);
    b.aabbMax = vec4f(p + half, 0.0);
    b.force = vec4f(0.0, 0.0, 0.0, invMass);
    b.torque = vec4f(0.0, 0.0, 0.0, b.torque.w);
  }
  bodies[i] = b;
  if ((params.flags.y & 2u) != 0u && i < params.flags.x) {
    instanceMatrices[i] = compose(b.position.xyz, b.orientation, b.position.w);
  }
}
`;
}
