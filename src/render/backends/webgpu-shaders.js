/*
 * WebGPU 用 WGSL シェーダ生成。GLSL とは別管理（GLSL を WGSL として扱わない）。
 *
 * 2026-12-30 移植: PBR 直接光（GGX/Smith/Schlick、GLSL pbrLight と同式）+
 * 法線マップ（接線属性 or 画面微分 cotangent frame）+ 材質マップ
 * （roughness G / metallic B / ao R / emissive RGB）+ クリアコート +
 * UV変換 + スポットライト + 方向光シャドウマップ（3x3 PCF）+
 * IBL（equirect 事前フィルタ + SH 拡散 + split-sum BRDF LUT/解析近似）。
 *
 * フラグ（生成時に文字列を組み立てる）:
 *   instanced … インスタンス属性（mat4 + color）
 *   uv        … TEXCOORD_0 属性を持つ
 *   vcolor    … COLOR_0 属性を使う
 *   tangent   … TANGENT 属性（vec4、w=従法線の向き）を持つ
 *
 * バインド:
 *   group0 binding0 … Frame uniform（FRAME_LAYOUT）
 *   group1 binding0 … Object uniform（dynamic offset、OBJECT_LAYOUT）
 *   group2 binding0 … sampler（filtering）
 *   group2 binding1 … map
 *   group2 binding2 … normalMap
 *   group2 binding3 … roughnessMap
 *   group2 binding4 … metallicMap
 *   group2 binding5 … aoMap
 *   group2 binding6 … emissiveMap
 *   group2 binding7 … envMap（equirect、RGBE）
 *   group2 binding8 … brdfLut
 *   group2 binding9 … shadowSampler（comparison）
 *   group2 binding10 … shadowMap（texture_depth_2d）
 *
 * 正直な制限（PARTIAL）: 異方性反射・反射プローブ・キューブ直接サンプル・
 * CSM/PCSS・点/スポット影・SSR/TAA/ボリュメトリクス等は WebGPU 未移植。
 * 影は方向光1灯（先頭の castShadow 方向光）の単一シャドウマップのみ。
 * WGSL の実コンパイルは実ブラウザ（getCompilationInfo）でのみ確認できる。
 * Node では構造テストのみ（未検証を検証済みと偽らない）。
 */

/** Frame uniform の float オフセット（WGSL struct と一致させること）。 */
export const FRAME_LAYOUT = Object.freeze({
  viewProj: 0, shadowMat: 16, camPos: 32, ambient: 36,
  dirDir: 40, dirColor: 48, pointPos: 56, pointColor: 88,
  spotPos: 120, spotDir: 136, spotColor: 152, spotParam: 168,
  counts: 184, fogColor: 188, fogParams: 192, envSh: 196,
  envParams: 232, envParams2: 236, shadowParams: 240, floats: 244,
});
export const FRAME_BYTES = 1024; // 244 floats = 976B を 256 境界へ切り上げ

/** Object uniform の float オフセット（WGSL struct と一致させること）。 */
export const OBJECT_LAYOUT = Object.freeze({
  model: 0, normalMat: 16, color: 32, emissive: 36, params: 40,
  pbrParams: 44, pbrParams2: 48, mapFlags: 52, mapFlags2: 56,
  uvTransform: 60, uvRot: 64, floats: 68,
});
export const OBJECT_BYTES = 272; // 68 floats

export const WEBGPU_RENDERING_STATUS = Object.freeze({
  implementation: 'PARTIAL',
  verified: 'NOT VERIFIED',
  note: 'PBR直接光(GGX)・法線/材質マップ・方向光影(単一マップ3x3PCF)・IBL(equirect+SH)・トーンマッピング/ブルームを移植。' +
    'CSM/PCSS/点スポット影/異方性/プローブ/SSR/TAA等は未移植。実GPU・実ブラウザは未確認。',
});

/**
 * OpenGL 規約（NDC z -1..1）の射影行列を WebGPU 規約（z 0..1）へ補正する。
 * 列優先 16 要素。z' = 0.5*z + 0.5*w。純粋関数（入力は書き換えない）。
 */
export function applyWebGPUClipCorrection(m) {
  const out = Float64Array.from(m);
  for (let c = 0; c < 4; c++) out[c * 4 + 2] = 0.5 * m[c * 4 + 2] + 0.5 * m[c * 4 + 3];
  return out;
}

/** GGX 法線分布 D（GLSL D_GGX / CPU 参照。a = roughness^2）。 */
export function ggxDistribution(noH, a) {
  const a2 = a * a, d = (noH * a2 - noH) * noH + 1;
  return a2 / (Math.PI * d * d + 1e-7);
}
/** Smith 相関可視性 V（GLSL V_SmithGGXCorrelated と同式）。 */
export function smithVisibility(noV, noL, a) {
  const a2 = a * a;
  const lv = noL * Math.sqrt(noV * noV * (1 - a2) + a2);
  const ll = noV * Math.sqrt(noL * noL * (1 - a2) + a2);
  return 0.5 / Math.max(lv + ll, 1e-5);
}
/** Schlick フレネル（f0 は [r,g,b]）。 */
export function schlickFresnel(f0, u) {
  const k = Math.pow(1 - u, 5);
  return [f0[0] + (1 - f0[0]) * k, f0[1] + (1 - f0[1]) * k, f0[2] + (1 - f0[2]) * k];
}
/**
 * PBR 直接光 1 灯分（GLSL pbrLight / WGSL pbrLight と同式の CPU 参照）。
 * N,V,L は単位ベクトル [x,y,z]、radiance は光の色×強さ（影・減衰込み）。
 */
export function pbrDirectLightCPU({ N, V, L, radiance, baseColor, metallic = 0, roughness = 0.5, clearcoat = 0, clearcoatRoughness = 0.08 }) {
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const Hraw = [V[0] + L[0], V[1] + L[1], V[2] + L[2]];
  const hl = Math.hypot(...Hraw) || 1, H = Hraw.map(x => x / hl);
  const noL = Math.max(dot(N, L), 0), noV = Math.max(dot(N, V), 1e-4);
  const noH = Math.max(dot(N, H), 0), voH = Math.max(dot(V, H), 0);
  const a = Math.max(0.04, roughness * roughness);
  const f0 = [0, 1, 2].map(i => 0.04 + (baseColor[i] - 0.04) * metallic);
  const diffCol = baseColor.map(c => c * (1 - metallic));
  const F = schlickFresnel(f0, voH);
  const specK = ggxDistribution(noH, a) * smithVisibility(noV, noL, a);
  const out = [0, 1, 2].map(i => (diffCol[i] / Math.PI * (1 - F[i]) + specK * F[i]) * radiance[i] * noL);
  if (clearcoat > 0) {
    const ca = Math.max(0.04, clearcoatRoughness * clearcoatRoughness);
    const Fc = schlickFresnel([0.04, 0.04, 0.04], voH);
    const ccK = ggxDistribution(noH, ca) * smithVisibility(noV, noL, ca);
    for (let i = 0; i < 3; i++) out[i] = out[i] * (1 - clearcoat * Fc[i]) + ccK * Fc[i] * clearcoat * radiance[i] * noL;
  }
  return out;
}

export const FRAME_STRUCT = `
struct Frame {
  viewProj: mat4x4<f32>,
  shadowMat: mat4x4<f32>,
  camPos: vec4<f32>,
  ambient: vec4<f32>,
  dirDir: array<vec4<f32>, 2>,
  dirColor: array<vec4<f32>, 2>,
  pointPos: array<vec4<f32>, 8>,
  pointColor: array<vec4<f32>, 8>,
  spotPos: array<vec4<f32>, 4>,
  spotDir: array<vec4<f32>, 4>,
  spotColor: array<vec4<f32>, 4>,
  spotParam: array<vec4<f32>, 4>,
  counts: vec4<f32>,
  fogColor: vec4<f32>,
  fogParams: vec4<f32>,
  envSh: array<vec4<f32>, 9>,
  envParams: vec4<f32>,
  envParams2: vec4<f32>,
  shadowParams: vec4<f32>,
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
  pbrParams: vec4<f32>,
  pbrParams2: vec4<f32>,
  mapFlags: vec4<f32>,
  mapFlags2: vec4<f32>,
  uvTransform: vec4<f32>,
  uvRot: vec4<f32>,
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
  @location(4) tangent: vec4<f32>,
};
`;

/** 頂点シェーダの WGSL。 */
export function wgslVertexBody({ instanced = false, uv = false, vcolor = false, tangent = false } = {}) {
  const uvAttr = uv ? ', @location(2) uv: vec2<f32>' : '';
  const colAttr = vcolor ? ', @location(3) color: vec3<f32>' : '';
  const tanAttr = tangent ? ', @location(9) tangent: vec4<f32>' : '';
  const uvOut = uv ? 'uv' : 'vec2<f32>(0.0, 0.0)';
  const colOut = vcolor ? 'color' : 'vec3<f32>(1.0)';
  const tanOut = tangent ? 'vec4<f32>(normalize((model * vec4<f32>(tangent.xyz, 0.0)).xyz), tangent.w)' : 'vec4<f32>(0.0)';
  const tanOutPlain = tangent ? 'vec4<f32>(normalize((obj.normalMat * vec4<f32>(tangent.xyz, 0.0)).xyz), tangent.w)' : 'vec4<f32>(0.0)';
  return instanced
    ? `
@vertex
fn vsMain(
  @location(0) position: vec3<f32>, @location(1) normal: vec3<f32>${uvAttr}${colAttr},
  @location(4) m0: vec4<f32>, @location(5) m1: vec4<f32>, @location(6) m2: vec4<f32>, @location(7) m3: vec4<f32>,
  @location(8) instColor: vec4<f32>${tanAttr}
) -> VSOut {
  var out: VSOut;
  let model = obj.model * mat4x4<f32>(m0, m1, m2, m3);
  let world = model * vec4<f32>(position, 1.0);
  out.position = frame.viewProj * world;
  out.worldPos = world.xyz;
  out.normal = normalize((model * vec4<f32>(normal, 0.0)).xyz);
  out.uv = ${uvOut};
  out.color = instColor.rgb * ${colOut};
  out.tangent = ${tanOut};
  return out;
}`
    : `
@vertex
fn vsMain(@location(0) position: vec3<f32>, @location(1) normal: vec3<f32>${uvAttr}${colAttr}${tanAttr}) -> VSOut {
  var out: VSOut;
  let world = obj.model * vec4<f32>(position, 1.0);
  out.position = frame.viewProj * world;
  out.worldPos = world.xyz;
  out.normal = normalize((obj.normalMat * vec4<f32>(normal, 0.0)).xyz);
  out.uv = ${uvOut};
  out.color = ${colOut};
  out.tangent = ${tanOutPlain};
  return out;
}`;
}

/** 単体で使える完全な頂点 WGSL（共通宣言つき）。 */
export function wgslVertex(flags = {}) { return `// MASSIVE ENGINE WGSL vertex\n${FRAME_STRUCT}\n${OBJECT_STRUCT}\n${VS_OUT}\n${wgslVertexBody(flags)}\n`; }

/** 影パス専用の頂点 WGSL（深度のみ。フラグメント無し）。 */
export function wgslShadowVertex({ instanced = false } = {}) {
  return `// MASSIVE ENGINE WGSL shadow depth
${FRAME_STRUCT}
${OBJECT_STRUCT}
${instanced ? `
@vertex
fn vsMain(
  @location(0) position: vec3<f32>,
  @location(4) m0: vec4<f32>, @location(5) m1: vec4<f32>, @location(6) m2: vec4<f32>, @location(7) m3: vec4<f32>
) -> @builtin(position) vec4<f32> {
  let model = obj.model * mat4x4<f32>(m0, m1, m2, m3);
  return frame.shadowMat * model * vec4<f32>(position, 1.0);
}` : `
@vertex
fn vsMain(@location(0) position: vec3<f32>) -> @builtin(position) vec4<f32> {
  return frame.shadowMat * obj.model * vec4<f32>(position, 1.0);
}`}
`;
}

/** フラグメントシェーダの WGSL。 */
export function wgslFragmentBody() {
  return `
@group(2) @binding(0) var samp: sampler;
@group(2) @binding(1) var tex: texture_2d<f32>;
@group(2) @binding(2) var normalTex: texture_2d<f32>;
@group(2) @binding(3) var roughnessTex: texture_2d<f32>;
@group(2) @binding(4) var metallicTex: texture_2d<f32>;
@group(2) @binding(5) var aoTex: texture_2d<f32>;
@group(2) @binding(6) var emissiveTex: texture_2d<f32>;
@group(2) @binding(7) var envTex: texture_2d<f32>;
@group(2) @binding(8) var brdfTex: texture_2d<f32>;
@group(2) @binding(9) var shadowSamp: sampler_comparison;
@group(2) @binding(10) var shadowTex: texture_depth_2d;

const ME_PI: f32 = 3.14159265;

fn meTransformUv(uv: vec2<f32>) -> vec2<f32> {
  if (obj.mapFlags2.z < 0.5) { return uv; }
  let scaled = obj.uvTransform.xy * uv;
  let c = obj.uvRot.x;
  let s = obj.uvRot.y;
  return obj.uvTransform.zw + vec2<f32>(c * scaled.x - s * scaled.y, s * scaled.x + c * scaled.y);
}
fn mePerturbNormal(N: vec3<f32>, worldPos: vec3<f32>, uv: vec2<f32>, tangent: vec4<f32>) -> vec3<f32> {
  var nm = textureSample(normalTex, samp, uv).xyz * 2.0 - 1.0;
  nm = vec3<f32>(nm.xy * obj.pbrParams2.z, nm.z);
  if (length(nm) < 1e-4) { return N; }
  var T: vec3<f32>;
  var B: vec3<f32>;
  if (length(tangent.xyz) > 0.5) {
    T = normalize(tangent.xyz - N * dot(N, tangent.xyz));
    B = cross(N, T) * select(-1.0, 1.0, tangent.w >= 0.0);
  } else {
    let dp1 = dpdx(worldPos);
    let dp2 = dpdy(worldPos);
    let duv1 = dpdx(uv);
    let duv2 = dpdy(uv);
    let dp2perp = cross(dp2, N);
    let dp1perp = cross(N, dp1);
    T = dp2perp * duv1.x + dp1perp * duv2.x;
    B = dp2perp * duv1.y + dp1perp * duv2.y;
    let invmax = inverseSqrt(max(dot(T, T), dot(B, B)) + 1e-12);
    T = T * invmax;
    B = B * invmax;
  }
  return normalize(T * nm.x + B * nm.y + N * nm.z);
}
fn meDGGX(noH: f32, a: f32) -> f32 {
  let a2 = a * a;
  let d = (noH * a2 - noH) * noH + 1.0;
  return a2 / (ME_PI * d * d + 1e-7);
}
fn meVSmith(noV: f32, noL: f32, a: f32) -> f32 {
  let a2 = a * a;
  let lv = noL * sqrt(noV * noV * (1.0 - a2) + a2);
  let ll = noV * sqrt(noL * noL * (1.0 - a2) + a2);
  return 0.5 / max(lv + ll, 1e-5);
}
fn meFresnel(f0: vec3<f32>, u: f32) -> vec3<f32> {
  return f0 + (vec3<f32>(1.0) - f0) * pow(1.0 - u, 5.0);
}
fn mePbrLight(N: vec3<f32>, V: vec3<f32>, L: vec3<f32>, radiance: vec3<f32>,
              f0: vec3<f32>, diffCol: vec3<f32>, a: f32) -> vec3<f32> {
  let H = normalize(V + L);
  let noL = max(dot(N, L), 0.0);
  let noV = max(dot(N, V), 1e-4);
  let noH = max(dot(N, H), 0.0);
  let voH = max(dot(V, H), 0.0);
  let F = meFresnel(f0, voH);
  let spec = meDGGX(noH, a) * meVSmith(noV, noL, a) * F;
  let diff = diffCol / ME_PI * (vec3<f32>(1.0) - F);
  var base = (diff + spec) * radiance * noL;
  let clearcoat = obj.pbrParams2.x;
  if (clearcoat > 0.0) {
    let ca = max(0.04, obj.pbrParams2.y * obj.pbrParams2.y);
    let Fc = meFresnel(vec3<f32>(0.04), voH);
    let cc = meDGGX(noH, ca) * meVSmith(noV, noL, ca) * Fc;
    base = base * (1.0 - clearcoat * Fc) + cc * clearcoat * radiance * noL;
  }
  return base;
}
fn meShadowFactor(N: vec3<f32>, worldPos: vec3<f32>) -> f32 {
  if (frame.envParams2.y < 0.5 || obj.pbrParams2.w < 0.5) { return 1.0; }
  let sp = frame.shadowMat * vec4<f32>(worldPos + N * frame.shadowParams.y, 1.0);
  let sc = sp.xyz / sp.w;
  let uv = vec2<f32>(sc.x * 0.5 + 0.5, 0.5 - sc.y * 0.5);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || sc.z > 1.0 || sc.z < 0.0) { return 1.0; }
  let texel = frame.envParams2.z;
  let soft = max(frame.shadowParams.z, 0.0);
  var lit = 0.0;
  if (soft < 0.05) {
    lit = textureSampleCompare(shadowTex, shadowSamp, uv, sc.z - frame.shadowParams.x);
  } else {
    for (var x: i32 = -1; x <= 1; x = x + 1) {
      for (var y: i32 = -1; y <= 1; y = y + 1) {
        let o = vec2<f32>(f32(x), f32(y)) * texel * soft;
        lit = lit + textureSampleCompare(shadowTex, shadowSamp, uv + o, sc.z - frame.shadowParams.x);
      }
    }
    lit = lit / 9.0;
  }
  return mix(1.0, lit, frame.envParams2.w);
}
fn meEnvUV(d: vec3<f32>) -> vec2<f32> {
  return vec2<f32>(atan2(d.z, d.x) / 6.2831853 + 0.5,
                   1.0 - acos(clamp(d.y, -1.0, 1.0)) / 3.1415927);
}
fn meEnvSample(d: vec3<f32>, lod: f32) -> vec3<f32> {
  let t = textureSampleLevel(envTex, samp, meEnvUV(d), lod);
  if (frame.envParams.w > 0.5) {
    return t.rgb * (255.0 / 256.0) * exp2(t.a * 255.0 - 128.0);
  }
  return t.rgb;
}
fn meShEval(n: vec3<f32>) -> vec3<f32> {
  return frame.envSh[0].xyz * 0.282095
    + frame.envSh[1].xyz * (0.488603 * n.y) + frame.envSh[2].xyz * (0.488603 * n.z)
    + frame.envSh[3].xyz * (0.488603 * n.x)
    + frame.envSh[4].xyz * (1.092548 * n.x * n.y) + frame.envSh[5].xyz * (1.092548 * n.y * n.z)
    + frame.envSh[6].xyz * (0.315392 * (3.0 * n.z * n.z - 1.0))
    + frame.envSh[7].xyz * (1.092548 * n.x * n.z) + frame.envSh[8].xyz * (0.546274 * (n.x * n.x - n.y * n.y));
}
fn meEnvBRDF(f0: vec3<f32>, rough: f32, noV: f32) -> vec3<f32> {
  if (frame.envParams2.x > 0.5) {
    let ab = textureSampleLevel(brdfTex, samp,
      vec2<f32>(clamp(noV, 0.0, 1.0), clamp(rough, 0.0, 1.0)), 0.0).rg;
    return f0 * ab.x + ab.y;
  }
  let c0 = vec4<f32>(-1.0, -0.0275, -0.572, 0.022);
  let c1 = vec4<f32>(1.0, 0.0425, 1.04, -0.04);
  let r = rough * c0 + c1;
  let a004 = min(r.x * r.x, exp2(-9.28 * noV)) * r.x + r.y;
  let ab = vec2<f32>(-1.04, 1.04) * a004 + r.zw;
  return f0 * ab.x + ab.y;
}

@fragment
fn fsMain(in: VSOut, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> {
  let uv = meTransformUv(in.uv);
  var baseColor = obj.color.rgb * in.color;
  var alpha = obj.color.a;
  if (obj.mapFlags.x > 0.5) {
    let t = textureSample(tex, samp, uv);
    baseColor = baseColor * t.rgb;
    alpha = alpha * t.a;
  }
  if (alpha < obj.params.y) { discard; }
  if (obj.params.z > 0.5) { return vec4<f32>(baseColor + obj.emissive.rgb, alpha); }

  var N = normalize(in.normal);
  if (!front) { N = -N; }
  if (obj.mapFlags.y > 0.5) { N = mePerturbNormal(N, in.worldPos, uv, in.tangent); }
  let V = normalize(frame.camPos.xyz - in.worldPos);
  let isPbr = obj.pbrParams.x > 0.5;
  var metallicF = obj.pbrParams.y;
  var roughnessF = obj.pbrParams.z;
  var aoF = 1.0;
  var emissiveF = obj.emissive.rgb;
  if (isPbr) {
    if (obj.mapFlags.z > 0.5) { roughnessF = roughnessF * textureSample(roughnessTex, samp, uv).g; }
    if (obj.mapFlags.w > 0.5) { metallicF = metallicF * textureSample(metallicTex, samp, uv).b; }
    if (obj.mapFlags2.x > 0.5) { aoF = aoF * textureSample(aoTex, samp, uv).r; }
    if (obj.mapFlags2.y > 0.5) { emissiveF = emissiveF * textureSample(emissiveTex, samp, uv).rgb; }
  }
  metallicF = clamp(metallicF, 0.0, 1.0);
  roughnessF = clamp(roughnessF, 0.0, 1.0);
  let a = max(0.04, roughnessF * roughnessF);
  let f0 = mix(vec3<f32>(0.04), baseColor, metallicF);
  let diffCol = baseColor * (1.0 - metallicF);
  let shadow = meShadowFactor(N, in.worldPos);

  var diffuseLight = frame.ambient.rgb;
  var specularLight = vec3<f32>(0.0);
  var Lo = vec3<f32>(0.0);
  let shininess = max(obj.emissive.a, 1.0);

  let nDir = i32(frame.counts.x);
  for (var i: i32 = 0; i < 2; i = i + 1) {
    if (i >= nDir) { break; }
    let L = normalize(-frame.dirDir[i].xyz);
    var lc = frame.dirColor[i].rgb;
    if (i == 0) { lc = lc * shadow; }
    if (isPbr) {
      Lo = Lo + mePbrLight(N, V, L, lc, f0, diffCol, a);
    } else {
      diffuseLight = diffuseLight + lc * max(dot(N, L), 0.0);
      let Hv = normalize(L + V);
      specularLight = specularLight + lc * pow(max(dot(N, Hv), 0.0), shininess) * obj.params.x;
    }
  }

  let nPoint = i32(frame.counts.y);
  for (var i: i32 = 0; i < 8; i = i + 1) {
    if (i >= nPoint) { break; }
    let toL = frame.pointPos[i].xyz - in.worldPos;
    let dist = length(toL);
    let L = toL / max(dist, 1e-5);
    let range = max(frame.pointPos[i].w, 1e-4);
    let w = clamp(1.0 - (dist * dist) / (range * range), 0.0, 1.0);
    let atten = w * w;
    let lc = frame.pointColor[i].rgb * atten;
    if (isPbr) {
      Lo = Lo + mePbrLight(N, V, L, lc, f0, diffCol, a);
    } else {
      diffuseLight = diffuseLight + lc * max(dot(N, L), 0.0);
      let Hv = normalize(L + V);
      specularLight = specularLight + lc * pow(max(dot(N, Hv), 0.0), shininess) * obj.params.x;
    }
  }

  let nSpot = i32(frame.counts.z);
  for (var i: i32 = 0; i < 4; i = i + 1) {
    if (i >= nSpot) { break; }
    let toL = frame.spotPos[i].xyz - in.worldPos;
    let dist = length(toL);
    let L = toL / max(dist, 1e-5);
    let range = max(frame.spotColor[i].w, 1e-4);
    let w = clamp(1.0 - (dist * dist) / (range * range), 0.0, 1.0);
    let cone = smoothstep(frame.spotDir[i].w, frame.spotParam[i].x, dot(-L, frame.spotDir[i].xyz));
    let lc = frame.spotColor[i].rgb * (w * w * cone);
    if (isPbr) {
      Lo = Lo + mePbrLight(N, V, L, lc, f0, diffCol, a);
    } else {
      diffuseLight = diffuseLight + lc * max(dot(N, L), 0.0);
      let Hv = normalize(L + V);
      specularLight = specularLight + lc * pow(max(dot(N, Hv), 0.0), shininess) * obj.params.x;
    }
  }

  var color: vec3<f32>;
  if (isPbr) {
    if (frame.envParams.z > 0.5) {
      let envI = frame.envParams.x * obj.pbrParams.w;
      let irr = max(meShEval(N), vec3<f32>(0.0)) * envI;
      let R = reflect(-V, N);
      let noV = max(dot(N, V), 1e-4);
      let pre = meEnvSample(R, roughnessF * (frame.envParams.y - 1.0)) * envI;
      var iblSpec = pre * meEnvBRDF(f0, roughnessF, noV);
      if (obj.pbrParams2.x > 0.0) {
        let preCc = meEnvSample(R, obj.pbrParams2.y * (frame.envParams.y - 1.0)) * envI;
        let ccF = meEnvBRDF(vec3<f32>(0.04), obj.pbrParams2.y, noV);
        iblSpec = iblSpec * (1.0 - obj.pbrParams2.x * ccF) + preCc * ccF * obj.pbrParams2.x;
      }
      Lo = Lo + diffCol / ME_PI * irr * aoF + iblSpec * aoF;
      color = Lo + baseColor * frame.ambient.rgb * (1.0 - metallicF) * aoF + emissiveF;
    } else {
      let R = reflect(-V, N);
      var sunD = vec3<f32>(0.4, 0.8, 0.3);
      var sunC = vec3<f32>(0.0);
      if (nDir > 0) {
        sunD = normalize(-frame.dirDir[0].xyz);
        sunC = frame.dirColor[0].rgb;
      }
      let horizon = clamp(R.y * 0.5 + 0.5, 0.0, 1.0);
      var skyEnv = mix(frame.ambient.rgb * 0.55,
                       frame.ambient.rgb * 1.9 + sunC * 0.35, pow(horizon, 1.6));
      skyEnv = skyEnv + sunC * pow(max(dot(R, sunD), 0.0), 24.0) * 0.9;
      skyEnv = mix(skyEnv, frame.ambient.rgb * 1.1, roughnessF * 0.75);
      let envF = pow(1.0 - max(dot(N, V), 0.0), 5.0);
      let envCol = skyEnv * (f0 + (vec3<f32>(1.0) - f0) * envF)
        * (0.35 + 0.65 * metallicF + 0.25 * (1.0 - roughnessF)) * obj.pbrParams.w * aoF;
      color = Lo + envCol + baseColor * frame.ambient.rgb * (1.0 - metallicF * 0.7) * aoF + emissiveF;
    }
  } else {
    color = baseColor * diffuseLight + emissiveF + specularLight;
  }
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
export function wgslFragment() { return `// MASSIVE ENGINE WGSL fragment\n${FRAME_STRUCT}\n${OBJECT_STRUCT}\n${VS_OUT}\n${wgslFragmentBody()}\n`; }

/** 1 つの ShaderModule にまとめた WGSL。 */
export function wgslModule(flags = {}) {
  return '// MASSIVE ENGINE WGSL module\n' + FRAME_STRUCT + OBJECT_STRUCT + VS_OUT + wgslVertexBody(flags) + '\n' + wgslFragmentBody();
}

/**
 * ポスト（トーンマッピング + ブルーム合成）の WGSL。
 * group0: sampler / colorTex / bloomTex / Post uniform。
 * mode: 0=なし 1=aces 2=reinhard 3=filmic（postprocessing.js toneMapRGB と同式）。
 */
export function wgslPostModule() {
  return `// MASSIVE ENGINE WGSL post
struct PostParams {
  params: vec4<f32>,
  params2: vec4<f32>,
};
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var colorTex: texture_2d<f32>;
@group(0) @binding(2) var bloomTex: texture_2d<f32>;
@group(0) @binding(3) var<uniform> post: PostParams;
struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex
fn vsMain(@builtin(vertex_index) vi: u32) -> VSOut {
  let p = vec2<f32>(f32((vi << 1u) & 2u), f32(vi & 2u));
  var o: VSOut;
  o.pos = vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2<f32>(p.x, 1.0 - p.y);
  return o;
}
fn meToneMap(c: vec3<f32>, mode: f32, exposure: f32) -> vec3<f32> {
  let x = max(c * exposure, vec3<f32>(0.0));
  if (mode < 0.5) { return x; }
  if (mode < 1.5) {
    let q = x * 0.6;
    return clamp((q * (2.51 * q + 0.03)) / (q * (2.43 * q + 0.59) + 0.14),
                 vec3<f32>(0.0), vec3<f32>(1.0));
  }
  if (mode < 2.5) { return x / (vec3<f32>(1.0) + x); }
  let t = x / (x + vec3<f32>(2.2));
  return t * (t * 1.4 + 0.1) / (t * 1.4 + 0.25);
}
@fragment
fn fsMain(in: VSOut) -> @location(0) vec4<f32> {
  var c = textureSample(colorTex, samp, in.uv);
  if (post.params.z > 0.5) {
    c = vec4<f32>(c.rgb + textureSample(bloomTex, samp, in.uv).rgb * post.params.w, c.a);
  }
  return vec4<f32>(meToneMap(c.rgb, post.params.x, post.params.y), c.a);
}
`;
}

/**
 * ブルームの明部抽出 + ぼかし WGSL（1 パス共用）。
 * params: (mode 0=bright 1=blur, threshold, softKnee, radiusTexels)
 * params2: (dirX, dirY, texelX, texelY)
 */
export function wgslBloomModule() {
  return `// MASSIVE ENGINE WGSL bloom
struct BloomParams {
  params: vec4<f32>,
  params2: vec4<f32>,
};
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var srcTex: texture_2d<f32>;
@group(0) @binding(2) var<uniform> bloom: BloomParams;
struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex
fn vsMain(@builtin(vertex_index) vi: u32) -> VSOut {
  let p = vec2<f32>(f32((vi << 1u) & 2u), f32(vi & 2u));
  var o: VSOut;
  o.pos = vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2<f32>(p.x, 1.0 - p.y);
  return o;
}
@fragment
fn fsMain(in: VSOut) -> @location(0) vec4<f32> {
  if (bloom.params.x < 0.5) {
    let c = textureSample(srcTex, samp, in.uv).rgb;
    let lum = max(c.r, max(c.g, c.b));
    let knee = max(bloom.params.z, 1e-4);
    let soft = clamp((lum - bloom.params.y + knee) / (2.0 * knee), 0.0, 1.0);
    let f = soft * soft * step(bloom.params.y - knee, lum);
    return vec4<f32>(c * f, 1.0);
  }
  let dir = bloom.params2.xy * bloom.params2.zw * bloom.params.w;
  var sum = textureSample(srcTex, samp, in.uv).rgb * 0.227027;
  sum = sum + textureSample(srcTex, samp, in.uv + dir * 1.384615).rgb * 0.316216;
  sum = sum + textureSample(srcTex, samp, in.uv - dir * 1.384615).rgb * 0.316216;
  sum = sum + textureSample(srcTex, samp, in.uv + dir * 3.230769).rgb * 0.070270;
  sum = sum + textureSample(srcTex, samp, in.uv - dir * 3.230769).rgb * 0.070270;
  return vec4<f32>(sum, 1.0);
}
`;
}
