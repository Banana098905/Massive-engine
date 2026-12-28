/*
 * GPU XPBD Solver for Soft Body（P5-I）。
 *
 * 並列安全性: Constraint Coloring（CPU で貪欲彩色）。
 * 同じ色の Constraint は Node を共有しないため、1 dispatch 内で直接 Node を更新しても競合しない。
 * Atomic は使わない（浮動小数点 Atomic の精度・再現性問題を避ける）。
 *
 * GPU で実行: Node Prediction / XPBD Constraint Solve / Lambda Reset / Velocity Reconstruction /
 *             Boundary Collision。
 * CPU で実行: Constraint Coloring（構築時）、Normal Update（readback 後）、Mesh 同期。
 *
 * 重要: Normal Update は GPU パスに含めていない（CPU）。readback は Mesh 変形の同期に必要。
 */
import { MassiveEngineError } from './util.js';

export const SOFT_GPU_WORKGROUP = 64;
export const SOFT_GPU_NODE_BYTES = 96;
export const SOFT_GPU_CONSTRAINT_BYTES = 16;

export function softBodyXPBDShader(workgroupSize = SOFT_GPU_WORKGROUP) {
  return `
struct Node {
  position: vec4f,   // xyz, invMass
  prev: vec4f,
  velocity: vec4f,
  normal: vec4f,
  rest: vec4f,
  flags: vec4f,
};
struct Constraint { a: u32, b: u32, rest: f32, compliance: f32 };
struct Params {
  gravity: vec4f,    // xyz, dt
  settings: vec4f,   // x=damping, y=stiffness, z=groundY, w=ground enabled
  counts: vec4u,     // x=nodeCount, y=constraintCount, z=colorOffset, w=colorCount
  collider: vec4f,   // sphere center xyz, radius（w<=0 で無効）
  collider2: vec4f,  // box min? reserved
};
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> nodes: array<Node>;
@group(0) @binding(2) var<storage, read> constraints: array<Constraint>;
@group(0) @binding(3) var<storage, read_write> lambdas: array<f32>;

@compute @workgroup_size(${workgroupSize})
fn predict(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.x) { return; }
  var n = nodes[i];
  n.prev = n.position;
  if (n.position.w > 0.0) {
    let h = params.gravity.w;
    var v = n.velocity.xyz + params.gravity.xyz * h;
    v *= max(0.0, 1.0 - params.settings.x * h);
    n.velocity = vec4f(v, 0.0);
    n.position = vec4f(n.position.xyz + v * h, n.position.w);
  }
  nodes[i] = n;
}
@compute @workgroup_size(${workgroupSize})
fn clearLambda(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.y) { return; }
  lambdas[i] = 0.0;
}
@compute @workgroup_size(${workgroupSize})
fn solve(@builtin(global_invocation_id) gid: vec3u) {
  let k = gid.x;
  if (k >= params.counts.w) { return; }
  let ci = params.counts.z + k;
  let c = constraints[ci];
  var a = nodes[c.a];
  var b = nodes[c.b];
  let wsum = a.position.w + b.position.w;
  if (wsum <= 0.0) { return; }
  let d = a.position.xyz - b.position.xyz;
  let len = length(d);
  if (len < 1e-9) { return; }
  let n = d / len;
  let C = len - c.rest;
  let h = params.gravity.w;
  let alpha = c.compliance / (h * h);
  let dl = (-C - alpha * lambdas[ci]) / (wsum + alpha);
  lambdas[ci] = lambdas[ci] + dl;
  a.position = vec4f(a.position.xyz + n * dl * a.position.w, a.position.w);
  b.position = vec4f(b.position.xyz - n * dl * b.position.w, b.position.w);
  nodes[c.a] = a;
  nodes[c.b] = b;
}
@compute @workgroup_size(${workgroupSize})
fn velocity(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.x) { return; }
  var n = nodes[i];
  let h = params.gravity.w;
  n.velocity = vec4f((n.position.xyz - n.prev.xyz) / h, 0.0);
  nodes[i] = n;
}
@compute @workgroup_size(${workgroupSize})
fn collide(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.counts.x) { return; }
  var n = nodes[i];
  if (n.position.w == 0.0) { return; }
  var p = n.position.xyz;
  var v = n.velocity.xyz;
  if (params.settings.w > 0.5 && p.y < params.settings.z) {
    p.y = params.settings.z;
    if (v.y < 0.0) { v.y = -v.y * 0.2; }
    v.x *= 0.8; v.z *= 0.8;
  }
  if (params.collider.w > 0.0) {
    let c = params.collider.xyz;
    let d = p - c;
    let dist = length(d);
    if (dist < params.collider.w && dist > 1e-9) {
      p = c + d / dist * params.collider.w;
      let vn = dot(v, d / dist);
      if (vn < 0.0) { v = v - (1.0 + 0.2) * vn * d / dist; }
    }
  }
  n.position = vec4f(p, n.position.w);
  n.velocity = vec4f(v, 0.0);
  nodes[i] = n;
}
`;
}

/** Constraint を貪欲彩色し、色ごとの範囲を返す。 */
export function colorizeConstraints(constraints) {
  const nodeColors = new Map(), colors = new Int32Array(constraints.length);
  let colorCount = 0;
  for (let i = 0; i < constraints.length; i++) {
    const c = constraints[i], used = new Set();
    for (const n of [c.a, c.b]) { const s = nodeColors.get(n); if (s) for (const k of s) used.add(k); }
    let color = 0; while (used.has(color)) color++;
    colors[i] = color; colorCount = Math.max(colorCount, color + 1);
    for (const n of [c.a, c.b]) { let s = nodeColors.get(n); if (!s) nodeColors.set(n, s = new Set()); s.add(color); }
  }
  const order = Array.from({ length: constraints.length }, (_, i) => i).sort((a, b) => colors[a] - colors[b]);
  const ranges = [];
  let start = 0;
  for (let col = 0; col < colorCount; col++) {
    let end = start; while (end < order.length && colors[order[end]] === col) end++;
    if (end > start) ranges.push({ color: col, start, count: end - start });
    start = end;
  }
  return { colors, order, ranges, colorCount };
}

const U = () => (typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage : {});

export class SoftBodyGPUSolver {
  constructor(backend, softBody, { workgroupSize = SOFT_GPU_WORKGROUP, label = 'soft-body-xpbd', sphereCollider = null, groundY = null } = {}) {
    if (!backend || !backend.device) throw new TypeError('SoftBodyGPUSolver: WebGPU バックエンドが必要です。');
    if (!softBody || !softBody.constraints) throw new TypeError('SoftBodyGPUSolver: SoftBody が必要です。');
    this.backend = backend; this.softBody = softBody; this.workgroupSize = workgroupSize; this.label = label;
    this.sphereCollider = sphereCollider; this.groundY = groundY;
    this.nodeBuffer = null; this.constraintBuffer = null; this.lambdaBuffer = null; this.paramsBuffer = null;
    this.pipelines = {}; this.bindGroups = {};
    this.colorized = colorizeConstraints(softBody.constraints);
    this.stats = { dispatches: 0, colors: this.colorized.colorCount, constraints: softBody.constraints.length, nodes: softBody.nodeCount, readbacks: 0, readbackBytes: 0 };
  }
  async initialize() {
    const b = this.backend, d = b.device, sb = this.softBody;
    const n = sb.nodeCount, C = sb.constraints.length;
    if (sb.positions.length !== n * 3) throw new MassiveEngineError('SoftBody の node 配列が不正です。', 'E_SOFT_BODY');
    const nodeData = new Float32Array(n * 24);
    for (let i = 0; i < n; i++) {
      const o = i * 24, p = i * 3;
      nodeData[o] = sb.positions[p]; nodeData[o + 1] = sb.positions[p + 1]; nodeData[o + 2] = sb.positions[p + 2]; nodeData[o + 3] = sb.invMass[i];
      nodeData[o + 4] = sb.positions[p]; nodeData[o + 5] = sb.positions[p + 1]; nodeData[o + 6] = sb.positions[p + 2]; nodeData[o + 7] = sb.invMass[i];
      nodeData[o + 12] = sb.normals[p]; nodeData[o + 13] = sb.normals[p + 1]; nodeData[o + 14] = sb.normals[p + 2];
      nodeData[o + 16] = sb.restPositions[p]; nodeData[o + 17] = sb.restPositions[p + 1]; nodeData[o + 18] = sb.restPositions[p + 2]; nodeData[o + 19] = sb.invMass[i];
    }
    const cons = new ArrayBuffer(C * 16), cu = new Uint32Array(cons), cf = new Float32Array(cons);
    for (let i = 0; i < C; i++) { const c = sb.constraints[this.colorized.order[i]]; cu[i * 4] = c.a; cu[i * 4 + 1] = c.b; cf[i * 4 + 2] = c.restLength; cf[i * 4 + 3] = this._compliance(c); }
    this.nodeBuffer = b.createBuffer({ data: nodeData, usage: ['storage', 'copy-src', 'copy-dst'], label: this.label + ':nodes' });
    this.constraintBuffer = b.createBuffer({ data: new Uint8Array(cons), usage: ['storage', 'copy-dst'], label: this.label + ':constraints' });
    this.lambdaBuffer = b.createBuffer({ size: Math.max(4, C * 4), usage: ['storage', 'copy-dst'], label: this.label + ':lambda' });
    this.paramsBuffer = b.createBuffer({ size: 96, usage: ['uniform', 'copy-dst'], label: this.label + ':params' });
    const code = softBodyXPBDShader(this.workgroupSize), wg = [this.workgroupSize, 1, 1];
    this.pipelines.predict = await b.createComputePipeline({ code, entryPoint: 'predict', workgroupSize: wg, label: this.label + ':predict' });
    this.pipelines.clearLambda = await b.createComputePipeline({ code, entryPoint: 'clearLambda', workgroupSize: wg, label: this.label + ':clear' });
    this.pipelines.solve = await b.createComputePipeline({ code, entryPoint: 'solve', workgroupSize: wg, label: this.label + ':solve' });
    this.pipelines.velocity = await b.createComputePipeline({ code, entryPoint: 'velocity', workgroupSize: wg, label: this.label + ':velocity' });
    this.pipelines.collide = await b.createComputePipeline({ code, entryPoint: 'collide', workgroupSize: wg, label: this.label + ':collide' });
    const R = (binding, resource) => ({ binding, resource });
    this.bindGroups.predict = this.pipelines.predict.createBindGroup([R(0, this.paramsBuffer), R(1, this.nodeBuffer)]);
    this.bindGroups.clearLambda = this.pipelines.clearLambda.createBindGroup([R(0, this.paramsBuffer), R(3, this.lambdaBuffer)]);
    this.bindGroups.solve = this.pipelines.solve.createBindGroup([R(0, this.paramsBuffer), R(1, this.nodeBuffer), R(2, this.constraintBuffer), R(3, this.lambdaBuffer)]);
    this.bindGroups.velocity = this.pipelines.velocity.createBindGroup([R(0, this.paramsBuffer), R(1, this.nodeBuffer)]);
    this.bindGroups.collide = this.pipelines.collide.createBindGroup([R(0, this.paramsBuffer), R(1, this.nodeBuffer)]);
    return this;
  }
  _compliance(c) { const m = this.softBody.material; const stiff = c.type === 'bend' ? m.stiffness * 0.5 : m.stiffness; return m.compliance + c.compliance + (1 - stiff) * 1e-3; }
  _writeParams(h, colorOffset = 0, colorCount = 0) {
    const ab = new ArrayBuffer(96), f = new Float32Array(ab), u = new Uint32Array(ab);
    f[0] = this.softBody.solver.gravity[0]; f[1] = this.softBody.solver.gravity[1]; f[2] = this.softBody.solver.gravity[2]; f[3] = h;
    f[4] = this.softBody.material.damping; f[5] = this.softBody.material.stiffness; f[6] = this.groundY === null ? 0 : this.groundY; f[7] = this.groundY === null ? 0 : 1;
    u[8] = this.softBody.nodeCount; u[9] = this.softBody.constraints.length; u[10] = colorOffset; u[11] = colorCount;
    if (this.sphereCollider) { f[12] = this.sphereCollider.center[0]; f[13] = this.sphereCollider.center[1]; f[14] = this.sphereCollider.center[2]; f[15] = this.sphereCollider.radius; }
    else { f[12] = 0; f[13] = 0; f[14] = 0; f[15] = -1; }
    this.backend.device.queue.writeBuffer(this.paramsBuffer.handle, 0, ab);
  }
  /** 1 substep 分を GPU で実行する。 */
  substep(h) {
    const d = this.backend.device, n = this.softBody.nodeCount, C = this.softBody.constraints.length;
    const encoder = d.createCommandEncoder({ label: this.label });
    this._writeParams(h);
    const wgN = Math.ceil(n / this.workgroupSize);
    const run = (pipeline, bindGroup, count) => { const pass = encoder.beginComputePass(); pass.setPipeline(pipeline.handle); pass.setBindGroup(0, bindGroup.handle); pass.dispatchWorkgroups(Math.max(1, Math.ceil(count / this.workgroupSize)), 1, 1); pass.end(); this.stats.dispatches++; };
    run(this.pipelines.predict, this.bindGroups.predict, n);
    run(this.pipelines.clearLambda, this.bindGroups.clearLambda, C);
    const iterations = this.softBody.solver.iterations;
    for (let it = 0; it < iterations; it++) for (const r of this.colorized.ranges) { this._writeParams(h, r.start, r.count); run(this.pipelines.solve, this.bindGroups.solve, r.count); }
    this._writeParams(h);
    run(this.pipelines.velocity, this.bindGroups.velocity, n);
    run(this.pipelines.collide, this.bindGroups.collide, n);
    d.queue.submit([encoder.finish()]);
    this.stats.nodes = n; this.stats.constraints = C;
    return this;
  }
  /** Node Buffer を読み戻し、SoftBody の CPU 配列と法線を更新する（Mesh 同期用）。 */
  async readNodes() {
    const sb = this.softBody, n = sb.nodeCount, bytes = n * SOFT_GPU_NODE_BYTES;
    const data = await this.backend.readStorageBuffer(this.nodeBuffer, { offset: 0, size: bytes });
    const f = new Float32Array(data.buffer, data.byteOffset, bytes / 4);
    for (let i = 0; i < n; i++) { const o = i * 24, p = i * 3; sb.positions[p] = f[o]; sb.positions[p + 1] = f[o + 1]; sb.positions[p + 2] = f[o + 2]; sb.velocities[p] = f[o + 8]; sb.velocities[p + 1] = f[o + 9]; sb.velocities[p + 2] = f[o + 10]; }
    sb._updateNormals();
    this.stats.readbacks++; this.stats.readbackBytes += bytes;
    return sb.positions;
  }
  get bytes() { return (this.nodeBuffer ? this.nodeBuffer.bytes : 0) + (this.constraintBuffer ? this.constraintBuffer.bytes : 0) + (this.lambdaBuffer ? this.lambdaBuffer.bytes : 0) + (this.paramsBuffer ? this.paramsBuffer.bytes : 0); }
  dispose() {
    for (const r of [this.nodeBuffer, this.constraintBuffer, this.lambdaBuffer, this.paramsBuffer]) if (r) r.dispose();
    for (const k of Object.keys(this.bindGroups)) if (this.bindGroups[k]) this.bindGroups[k].dispose();
    for (const k of Object.keys(this.pipelines)) if (this.pipelines[k]) this.pipelines[k].dispose();
    this.nodeBuffer = this.constraintBuffer = this.lambdaBuffer = this.paramsBuffer = null; this.bindGroups = {}; this.pipelines = {};
    return true;
  }
}
