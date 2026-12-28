/*
 * GPU Particle の WGSL。Compute（simulate / clear）と Render（billboard）を分離する。
 *
 * Particle レイアウト（80 bytes / 20 x u32）:
 *   0 position.xyz | 12 life
 *  16 velocity.xyz | 28 maxLife
 *  32 acceleration.xyz | 44 size
 *  48 color.rgba
 *  64 rotation | 68 angularVelocity | 72 active(u32) | 76 rng(u32)
 *
 * Compute は粒子バッファを storage で読み書きし、Control（active / emitted の atomic）を更新する。
 * Render は同じバッファを read-only で読み、カメラ向きビルボードをインスタンシング描画する。
 */

export const PARTICLE_STRUCT_BYTES = 80;
export const PARTICLE_FLOATS = 20;
export const PARTICLE_ATTRIBUTES = Object.freeze([
  { name: 'position', offset: 0, components: 3 },
  { name: 'life', offset: 12, components: 1 },
  { name: 'velocity', offset: 16, components: 3 },
  { name: 'maxLife', offset: 28, components: 1 },
  { name: 'acceleration', offset: 32, components: 3 },
  { name: 'size', offset: 44, components: 1 },
  { name: 'color', offset: 48, components: 4 },
  { name: 'rotation', offset: 64, components: 1 },
  { name: 'angularVelocity', offset: 68, components: 1 },
  { name: 'active', offset: 72, components: 1 },
  { name: 'rng', offset: 76, components: 1 }
]);

const PARTICLE_STRUCT = `
struct Particle {
  position: vec3f,
  life: f32,
  velocity: vec3f,
  maxLife: f32,
  acceleration: vec3f,
  size: f32,
  color: vec4f,
  rotation: f32,
  angularVelocity: f32,
  alive: u32,
  rng: u32,
};
struct Control {
  activeCount: atomic<u32>,
  emitted: atomic<u32>,
  reserved0: u32,
  reserved1: u32,
};
`;

const RNG = `
fn pcg(v: u32) -> u32 {
  let state = v * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}
fn rnd(state: ptr<function, u32>) -> f32 {
  *state = pcg(*state);
  return f32(*state) * (1.0 / 4294967296.0);
}
fn unitSphere(state: ptr<function, u32>) -> vec3f {
  let z = rnd(state) * 2.0 - 1.0;
  let a = rnd(state) * 6.28318530718;
  let r = sqrt(max(0.0, 1.0 - z * z));
  return vec3f(r * cos(a), z, r * sin(a));
}
`;

/** Particle 更新 + 発生（1 invocation = 1 particle）。 */
export function simulationShader(workgroupSize = 64) {
  return `${PARTICLE_STRUCT}${RNG}
struct SimParams {
  dtTime: vec4f,       // x=dt, y=time, z=capacity, w=drag
  spawn: vec4u,       // x=spawnCount, y=spawnBase, z=seed, w=shape (0 point / 1 sphere / 2 box / 3 cone)
  gravity: vec4f,
  emitterPos: vec4f,
  emitterDir: vec4f,   // xyz=direction, w=spread angle (rad)
  shapeA: vec4f,      // x=sphere radius, y=cone height
  boxExtents: vec4f,
  speedLife: vec4f,   // speed min/max, lifetime min/max
  sizeRot: vec4f,     // size min/max, angular speed min/max
  color: vec4f,
  accel: vec4f,
  reserved: vec4f,
};
@group(0) @binding(0) var<storage, read_write> particles: array<Particle>;
@group(0) @binding(1) var<storage, read_write> control: Control;
@group(0) @binding(2) var<uniform> params: SimParams;

fn emitPosition(state: ptr<function, u32>) -> vec3f {
  let shape = params.spawn.w;
  let radius = params.shapeA.x;
  if (shape == 1u) {
    return params.emitterPos.xyz + unitSphere(state) * radius * pow(rnd(state), 0.3333333);
  } else if (shape == 2u) {
    let h = params.boxExtents.xyz;
    return params.emitterPos.xyz + vec3f((rnd(state) * 2.0 - 1.0) * h.x, (rnd(state) * 2.0 - 1.0) * h.y, (rnd(state) * 2.0 - 1.0) * h.z);
  } else if (shape == 3u) {
    let axis = normalize(params.emitterDir.xyz);
    let up = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(axis.y) > 0.99);
    let bx = normalize(cross(axis, up));
    let by = cross(axis, bx);
    let t = rnd(state);
    let rr = radius * t;
    let a = rnd(state) * 6.28318530718;
    return params.emitterPos.xyz + axis * (t * params.shapeA.y) + (bx * cos(a) + by * sin(a)) * rr;
  }
  return params.emitterPos.xyz;
}
fn emitDirection(state: ptr<function, u32>) -> vec3f {
  let base = normalize(params.emitterDir.xyz);
  return normalize(base + unitSphere(state) * tan(params.emitterDir.w));
}

@compute @workgroup_size(${workgroupSize})
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  let maxParticles = arrayLength(&particles);
  if (idx >= maxParticles) { return; }
  let dt = params.dtTime.x;
  var p = particles[idx];

  if (p.alive == 1u) {
    p.life = p.life - dt;
    if (p.life <= 0.0) {
      p.alive = 0u;
      atomicSub(&control.activeCount, 1u);
    }
  }

  if (p.alive == 0u && params.spawn.x > 0u) {
    let base = params.spawn.y % maxParticles;
    let d = (idx + maxParticles - base) % maxParticles;
    if (d < params.spawn.x) {
      let serial = params.spawn.y + d;
      var rng = pcg(params.spawn.z ^ (serial * 747796405u) ^ (idx * 2891336453u) ^ 0x9e3779b9u);
      let pos = emitPosition(&rng);
      let dir = emitDirection(&rng);
      let speed = mix(params.speedLife.x, params.speedLife.y, rnd(&rng));
      let life = mix(params.speedLife.z, params.speedLife.w, rnd(&rng));
      p.position = pos;
      p.velocity = dir * speed;
      p.acceleration = params.accel.xyz;
      p.life = life;
      p.maxLife = life;
      p.size = mix(params.sizeRot.x, params.sizeRot.y, rnd(&rng));
      p.color = params.color;
      p.rotation = rnd(&rng) * 6.28318530718;
      p.angularVelocity = mix(params.sizeRot.z, params.sizeRot.w, rnd(&rng));
      p.alive = 1u;
      p.rng = rng;
      atomicAdd(&control.activeCount, 1u);
      atomicAdd(&control.emitted, 1u);
    }
  }

  if (p.alive == 1u) {
    p.velocity = p.velocity + (params.gravity.xyz + p.acceleration) * dt;
    p.velocity = p.velocity * max(0.0, 1.0 - params.dtTime.w * dt);
    p.position = p.position + p.velocity * dt;
    p.rotation = p.rotation + p.angularVelocity * dt;
  }
  particles[idx] = p;
}
`;
}

/** 全粒子を非アクティブにし、Control を 0 に戻す（reset 用）。 */
export function clearShader(workgroupSize = 64) {
  return `${PARTICLE_STRUCT}
@group(0) @binding(0) var<storage, read_write> particles: array<Particle>;
@group(0) @binding(1) var<storage, read_write> control: Control;
@compute @workgroup_size(${workgroupSize})
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= arrayLength(&particles)) { return; }
  particles[i].alive = 0u;
  particles[i].life = 0.0;
  if (i == 0u) {
    atomicStore(&control.activeCount, 0u);
    atomicStore(&control.emitted, 0u);
  }
}
`;
}

/** カメラ向きビルボード描画（6 頂点 x インスタンス）。 */
export function renderShader() {
  return `${PARTICLE_STRUCT}
struct RenderParams {
  viewProjection: mat4x4f,
  cameraRight: vec4f,
  cameraUp: vec4f,
  viewport: vec4f,
};
@group(0) @binding(0) var<uniform> params: RenderParams;
@group(0) @binding(1) var<storage, read> particles: array<Particle>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var tex: texture_2d<f32>;

struct VSOut {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) color: vec4f,
};

@vertex
fn vsMain(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VSOut {
  var out: VSOut;
  let p = particles[ii];
  if (p.alive == 0u || p.life <= 0.0) {
    out.position = vec4f(2.0, 2.0, 2.0, 1.0);
    out.uv = vec2f(0.0);
    out.color = vec4f(0.0);
    return out;
  }
  var corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0)
  );
  let c0 = corners[vi];
  let cs = cos(p.rotation);
  let sn = sin(p.rotation);
  let c = vec2f(c0.x * cs - c0.y * sn, c0.x * sn + c0.y * cs);
  let world = p.position + params.cameraRight.xyz * (c.x * p.size) + params.cameraUp.xyz * (c.y * p.size);
  out.position = params.viewProjection * vec4f(world, 1.0);
  out.uv = c0 * 0.5 + 0.5;
  let t = clamp(p.life / max(p.maxLife, 1e-5), 0.0, 1.0);
  out.color = vec4f(p.color.rgb, p.color.a * t);
  return out;
}

@fragment
fn fsMain(in: VSOut) -> @location(0) vec4f {
  let texel = textureSample(tex, samp, in.uv);
  let alpha = texel.a * in.color.a;
  if (alpha <= 0.002) { discard; }
  return vec4f(in.color.rgb * texel.rgb, alpha);
}
`;
}
