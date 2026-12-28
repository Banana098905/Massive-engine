/*
 * WebGPU 用 WGSL シェーダ生成。GLSL とは別管理（GLSL を WGSL として扱わない）。
 *
 * フラグ（生成時に文字列を組み立てる）:
 *   instanced … インスタンス属性（mat4 + color）
 *   uv        … TEXCOORD_0 属性を持つ
 *   vcolor    … COLOR_0 属性を使う
 *
 * バインド:
 *   group0 binding0 … Frame uniform
 *   group1 binding0 … Object uniform（dynamic offset）
 *   group2 binding0 … sampler
 *   group2 binding1 … texture_2d<f32>
 */

export const FRAME_STRUCT = `
struct Frame {
  viewProj: mat4x4<f32>,
  camPos: vec4<f32>,
  ambient: vec4<f32>,
  dirDir: array<vec4<f32>, 2>,
  dirColor: array<vec4<f32>, 2>,
  pointPos: array<vec4<f32>, 8>,
  pointColor: array<vec4<f32>, 8>,
  counts: vec4<f32>,
  fogColor: vec4<f32>,
  fogParams: vec4<f32>,
};
@group(0) @binding(0) var<uniform> frame: Frame;
`;

export const OBJECT_STRUCT = `
struct ObjectData {
  model: mat4x4<f32>,
  normalMat: mat4x4<f32>,
  color: vec4<f32>,
  emissive: vec4<f32>,
  params: vec4<f32>,
};
@group(1) @binding(0) var<uniform> obj: ObjectData;
`;

export const VS_OUT = `
struct VSOut {
  @builtin(position) position: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) color: vec3<f32>,
};
`;

/** 頂点シェーダの WGSL。 */
export function wgslVertexBody({ instanced = false, uv = false, vcolor = false } = {}) {
  const uvAttr = uv ? ', @location(2) uv: vec2<f32>' : '';
  const colAttr = vcolor ? ', @location(3) color: vec3<f32>' : '';
  const uvOut = uv ? 'uv' : 'vec2<f32>(0.0, 0.0)';
  const colOut = vcolor ? 'color' : 'vec3<f32>(1.0)';
  return instanced
    ? `
@vertex
fn vsMain(
  @location(0) position: vec3<f32>, @location(1) normal: vec3<f32>${uvAttr}${colAttr},
  @location(4) m0: vec4<f32>, @location(5) m1: vec4<f32>, @location(6) m2: vec4<f32>, @location(7) m3: vec4<f32>,
  @location(8) instColor: vec4<f32>
) -> VSOut {
  var out: VSOut;
  let model = obj.model * mat4x4<f32>(m0, m1, m2, m3);
  let world = model * vec4<f32>(position, 1.0);
  out.position = frame.viewProj * world;
  out.worldPos = world.xyz;
  out.normal = normalize((model * vec4<f32>(normal, 0.0)).xyz); // インスタンスは剛体/一様スケール前提
  out.uv = ${uvOut};
  out.color = instColor.rgb * ${colOut};
  return out;
}`
    : `
@vertex
fn vsMain(@location(0) position: vec3<f32>, @location(1) normal: vec3<f32>${uvAttr}${colAttr}) -> VSOut {
  var out: VSOut;
  let world = obj.model * vec4<f32>(position, 1.0);
  out.position = frame.viewProj * world;
  out.worldPos = world.xyz;
  out.normal = normalize((obj.normalMat * vec4<f32>(normal, 0.0)).xyz);
  out.uv = ${uvOut};
  out.color = ${colOut};
  return out;
}`;
}

/** 単体で使える完全な頂点 WGSL（共通宣言つき）。 */
export function wgslVertex(flags = {}) { return `// MASSIVE ENGINE WGSL vertex
${FRAME_STRUCT}
${OBJECT_STRUCT}
${VS_OUT}
${wgslVertexBody(flags)}
`; }


/** フラグメントシェーダの WGSL。 */
export function wgslFragmentBody() {
  return `
@group(2) @binding(0) var samp: sampler;
@group(2) @binding(1) var tex: texture_2d<f32>;

@fragment
fn fsMain(in: VSOut) -> @location(0) vec4<f32> {
  var baseColor = obj.color.rgb * in.color;
  var alpha = obj.color.a;
  if (obj.params.w > 0.5) {
    let t = textureSample(tex, samp, in.uv);
    baseColor = baseColor * t.rgb;
    alpha = alpha * t.a;
  }
  if (alpha < obj.params.y) { discard; }
  if (obj.params.z > 0.5) { return vec4<f32>(baseColor, alpha); }

  let N = normalize(in.normal);
  let V = normalize(frame.camPos.xyz - in.worldPos);
  var diffuseLight = frame.ambient.rgb;
  var specularLight = vec3<f32>(0.0);
  let shininess = max(obj.emissive.a, 1.0);

  let nDir = i32(frame.counts.x);
  for (var i: i32 = 0; i < 2; i = i + 1) {
    if (i >= nDir) { break; }
    let L = normalize(-frame.dirDir[i].xyz);
    let lc = frame.dirColor[i].rgb;
    diffuseLight = diffuseLight + lc * max(dot(N, L), 0.0);
    let Hv = normalize(L + V);
    specularLight = specularLight + lc * pow(max(dot(N, Hv), 0.0), shininess) * obj.params.x;
  }

  let nPoint = i32(frame.counts.y);
  for (var i: i32 = 0; i < 8; i = i + 1) {
    if (i >= nPoint) { break; }
    let toL = frame.pointPos[i].xyz - in.worldPos;
    let dist = length(toL);
    let L = toL / max(dist, 1e-5);
    let range = max(frame.pointPos[i].w, 1e-4);
    let atten = pow(clamp(1.0 - dist / range, 0.0, 1.0), 2.0);
    let lc = frame.pointColor[i].rgb * atten;
    diffuseLight = diffuseLight + lc * max(dot(N, L), 0.0);
    let Hv = normalize(L + V);
    specularLight = specularLight + lc * pow(max(dot(N, Hv), 0.0), shininess) * obj.params.x;
  }

  var color = baseColor * diffuseLight + obj.emissive.rgb + specularLight;
  if (frame.fogParams.w > 0.5) {
    let d = length(frame.camPos.xyz - in.worldPos);
    let fog = clamp((d - frame.fogColor.a) / max(frame.fogParams.x - frame.fogColor.a, 1e-4), 0.0, 1.0);
    color = mix(color, frame.fogColor.rgb, fog);
  }
  return vec4<f32>(color, alpha);
}
`;
}

/** 単体で使える完全なフラグメント WGSL（共通宣言つき）。 */
export function wgslFragment() { return `// MASSIVE ENGINE WGSL fragment
${FRAME_STRUCT}
${OBJECT_STRUCT}
${VS_OUT}
${wgslFragmentBody()}
`; }


/** 1 つの ShaderModule にまとめた WGSL。 */
export function wgslModule(flags = {}) {
  return '// MASSIVE ENGINE WGSL module\n' + FRAME_STRUCT + OBJECT_STRUCT + VS_OUT + wgslVertexBody(flags) + '\n' + wgslFragmentBody();
}
