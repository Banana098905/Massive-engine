/* GLSL ES 3.00 シェーダ生成。プログラムは defines の組み合わせごとに遅延生成される。 */
import { SRGB_DECODE_GLSL } from './color-space.js';
export const MAX_DIR = 2, MAX_POINT = 8, MAX_SPOT = 4;
/** 影を持てる点光源・スポットの上限。点光源は6タイル、スポットは1タイルを 4x4 のアトラスに使う。 */
export const MAX_SHADOW_POINT = 2, MAX_SHADOW_SPOT = 2, LOCAL_TILES = 4;

/* 方向光の影のサンプリング。半径(softness) 1 テクセルは従来の 3x3 PCF と同一。 */
const pcf = (coord) => `
  float s = 0.0;
  if (abs(u_shadowSoft - 1.0) < 0.001) {
    for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) { vec2 o = vec2(float(x), float(y)) * u_shadowTexel; s += ${coord}; }
    s /= 9.0;
  } else if (u_shadowSoft < 0.05) {
    vec2 o = vec2(0.0); s = ${coord};
  } else {
    float wsum = 0.0;
    for (int x = -3; x <= 3; x++) for (int y = -3; y <= 3; y++) { vec2 g = vec2(float(x), float(y)) / 3.0; float w = 1.0 - 0.3 * dot(g, g); vec2 o = g * u_shadowSoft * u_shadowTexel; s += w * ${coord}; wsum += w; }
    s /= wsum;
  }`;

/* R6 PCSS: 遮蔽物探索（生深度16タップ）→ 半影半径 → 可変半径PCF（手動比較）。
   u_pcss = (lightSize, maxRadiusTexels, minRadiusTexels, 0)。
   式は src/pcss.js の CPU 参照計算と同じ。タップはピクセルごとの回転で
   バンディングを散らす（静止画では粒状感になり得る。PARTIAL）。 */
const poisson = `
const vec2 ME_POISSON[16] = vec2[16](
  vec2(-0.94201624, -0.39906216), vec2(0.94558609, -0.76890725),
  vec2(-0.09418410, -0.92938870), vec2(0.34495938, 0.29387760),
  vec2(-0.91588581, 0.45771432), vec2(-0.81544232, -0.87912464),
  vec2(-0.38277543, 0.27676845), vec2(0.97484398, 0.75648379),
  vec2(0.44323325, -0.97511554), vec2(0.53742981, -0.47373420),
  vec2(-0.26496911, -0.41893023), vec2(0.79197514, 0.19090188),
  vec2(-0.24188840, 0.99706507), vec2(-0.81409955, 0.91437590),
  vec2(0.19984126, 0.78641367), vec2(0.14383161, -0.14100790));
mat2 pcssRotation(){
  float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float a = ign * 6.2831853; float c = cos(a), sn = sin(a);
  return mat2(c, sn, -sn, c);
}`;
const pcssBody = (sample, extraArg) => `
float pcssFactor(vec2 uv, float receiver, float bias, float frustumWidth, float depthRange${extraArg}){
  mat2 rot = pcssRotation();
  float sum = 0.0; float count = 0.0;
  for (int i = 0; i < 16; i++) {
    vec2 o = rot * ME_POISSON[i] * u_pcss.y * u_shadowTexel;
    float d = ${sample};
    if (d < receiver - bias) { sum += d; count += 1.0; }
  }
  if (count < 0.5) return 1.0;
  float blocker = sum / count;
  float separation = max(receiver - blocker, 0.0) * depthRange;
  float radiusTexels = separation * u_pcss.x * 0.5 / max(frustumWidth, 1e-4) / u_shadowTexel * u_shadowSoft;
  radiusTexels = clamp(radiusTexels, min(u_pcss.z, u_pcss.y), u_pcss.y);
  float lit = 0.0;
  for (int i = 0; i < 16; i++) {
    vec2 o = rot * ME_POISSON[i] * radiusTexels * u_shadowTexel;
    float d = ${sample};
    lit += step(receiver - bias, d);
  }
  return lit / 16.0;
}`;

export function vertexSource(f) {
  return `#version 300 es
precision highp float;
layout(location=0) in vec3 a_position;
layout(location=1) in vec3 a_normal;
layout(location=2) in vec2 a_uv;
layout(location=3) in vec3 a_color;
${f.TANGENT ? 'layout(location=10) in vec4 a_tangent;' : ''}
${f.INSTANCED ? `layout(location=4) in vec4 a_i0;
layout(location=5) in vec4 a_i1;
layout(location=6) in vec4 a_i2;
layout(location=7) in vec4 a_i3;
layout(location=8) in vec4 a_icolor;` : ''}
${f.MORPH ? 'layout(location=9) in float a_morph; uniform vec3 u_morphCam; uniform vec2 u_morph;' : ''}
uniform mat4 u_viewProj;
uniform mat4 u_model;
uniform mat3 u_normalMat;
uniform float u_time;
uniform float u_spin;
${f.SHADOW_RECV && !f.CSM ? 'uniform mat4 u_shadowMat; uniform float u_normalBias; out vec4 v_shadow;' : ''}
${f.DEPTH_ONLY ? '' : 'out vec3 v_normal; out vec3 v_world; out vec2 v_uv; out vec3 v_color;' + (f.TANGENT ? ' out vec4 v_tangent;' : '') + (f.GERSTNER ? ' out float v_crest;' : '')}
${f.GERSTNER ? `uniform vec4 u_gerstner[4]; uniform vec4 u_gerstnerParam[4];
/* Gerstner波: u_gerstner[i]=(dirX,dirZ,wavelength,amplitude)
   u_gerstnerParam[i]=(steepness,speed,0,0)。CPU gerstnerSample と同式。 */` : ''}
${f.WIND ? `uniform vec4 u_wind; uniform vec4 u_windParam;
/* 植物の風揺れ: u_wind=(dirX,dirZ,strength,gust)
   u_windParam=(frequency,referenceHeight,leafFlutter,0)。
   a_uv.x = 葉ウェイト（0=幹,1=葉）。CPU windDisplacement と同式・同定数。
   変位はインスタンス変換の後（モデル空間）へ足すので、個体の回転に
   引きずられず風向きがそろう。根元 (y=0) の変位は厳密に0。 */` : ''}
void main(){
  vec3 lp = a_position;
${f.MORPH ? `  { vec4 w0 = u_model * vec4(lp, 1.0); float mt = smoothstep(u_morph.x, u_morph.y, length(w0.xz - u_morphCam.xz)); lp.y += a_morph * mt; }` : ''}
  vec3 ln = a_normal;
${f.GERSTNER ? `  float crestG = 0.0;
  {
    vec3 gp = lp;
    vec3 tanG = vec3(1.0, 0.0, 0.0);
    vec3 binG = vec3(0.0, 0.0, 1.0);
    for (int i = 0; i < 4; i++) {
      vec2 dir = u_gerstner[i].xy;
      float wavelength = max(u_gerstner[i].z, 0.05);
      float amp = u_gerstner[i].w;
      if (amp <= 0.0) continue;
      float k = 6.2831853 / wavelength;
      float q = min(u_gerstnerParam[i].x, 1.0) / (k * amp * 4.0 + 1e-9);
      float f = k * (dot(dir, lp.xz) - u_gerstnerParam[i].y * u_time);
      float sf = sin(f), cf = cos(f);
      gp.xz += q * amp * dir * cf;
      gp.y += amp * sf;
      float wa = k * amp;
      tanG += vec3(-dir.x * dir.x * q * wa * sf, dir.x * wa * cf, -dir.x * dir.y * q * wa * sf);
      binG += vec3(-dir.x * dir.y * q * wa * sf, dir.y * wa * cf, -dir.y * dir.y * q * wa * sf);
    }
    lp = gp;
    ln = normalize(cross(binG, tanG));
    if (ln.y < 0.0) ln = -ln;
    float jac = tanG.x * binG.z - tanG.z * binG.x;
    crestG = clamp((0.72 - jac) / 0.72, 0.0, 1.0);
  }` : ''}
${f.INSTANCED ? `  mat4 im = mat4(a_i0, a_i1, a_i2, a_i3);
  if (u_spin != 0.0) {
    float a = u_spin * (u_time * (0.25 + fract(a_icolor.w) * 0.5) + a_icolor.w);
    float c = cos(a), s = sin(a);
    mat3 r = mat3(c,0.0,-s, 0.0,1.0,0.0, s,0.0,c);
    lp = r * lp; ln = r * ln;
  }
  vec4 wp = u_model * (im * vec4(lp, 1.0));
  vec3 wn = mat3(u_model) * (mat3(im) * ln);` : `  vec4 wp = u_model * vec4(lp, 1.0);
  vec3 wn = u_normalMat * ln;`}
${f.WIND ? `  {
    float windPhase = ${f.INSTANCED ? 'a_icolor.w' : 'fract(sin(dot(u_model[3].xz, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831853'};
    float windScale = ${f.INSTANCED ? 'length(im[0].xyz)' : '1.0'};
    float h01 = clamp(lp.y / max(u_windParam.y, 0.001), 0.0, 1.0);
    float bend = h01 * h01;
    float gustWave = 0.5 + 0.5 * sin(u_time * 0.53 + windPhase * 0.7);
    float gust = 1.0 + u_wind.w * (gustWave * gustWave * 1.6 - 0.4);
    float sway = sin(u_time * u_windParam.x + windPhase + h01 * 1.7);
    float trunk = u_wind.z * bend * gust * (0.65 + 0.35 * sway);
    float leafW = clamp(a_uv.x, 0.0, 1.0);
    float flutterPhase = u_time * u_windParam.x * 3.1 + windPhase * 2.3 + lp.y * 1.3 + lp.x * 0.8 + lp.z * 0.6;
    float flutter = u_wind.z * u_windParam.z * leafW * bend * gust;
    float along = trunk + flutter * 0.6 * sin(flutterPhase);
    float across = flutter * cos(flutterPhase * 0.9);
    vec2 windDisp = vec2(u_wind.x * along - u_wind.y * across, u_wind.y * along + u_wind.x * across) * windScale;
    wp.xz += windDisp;
    wp.y += -0.08 * bend * u_wind.z * gust * windScale;
  }` : ''}
  gl_Position = u_viewProj * wp;
${f.DEPTH_ONLY ? '' : `  v_world = wp.xyz;
  v_normal = wn;
  v_uv = a_uv;
  v_color = ${f.INSTANCED ? (f.VCOLOR ? 'a_icolor.rgb * a_color' : 'a_icolor.rgb') : (f.VCOLOR ? 'a_color' : 'vec3(1.0)')};
${f.TANGENT ? `  v_tangent = vec4(${f.INSTANCED ? 'mat3(u_model) * (mat3(im) * a_tangent.xyz)' : 'u_normalMat * a_tangent.xyz'}, a_tangent.w);` : ''}${f.GERSTNER ? '  v_crest = crestG;' : ''}`}
${f.SHADOW_RECV && !f.CSM ? '  v_shadow = u_shadowMat * vec4(wp.xyz + normalize(wn) * u_normalBias, 1.0);' : ''}
}`;
}

export function fragmentSource(f) {
  if (f.DEPTH_ONLY) return `#version 300 es
precision highp float;
out vec4 outColor;
void main(){ outColor = vec4(1.0); }`;
  // R13: 異方性は PBR 直接光のみ。ANISO 単体（PBRなし）では何も出さない。
  // 両フラグOFFのとき生成ソースは従来とバイト同一（条件付き挿入のみ）。
  const ANISO = !!(f.PBR && f.ANISO);
  const LOCAL_PCSS = !!(f.LSHADOW && f.LOCAL_PCSS);
  const poissonOnce = LOCAL_PCSS ? '' : poisson; // LSHADOW 側で先に定義済み
  const uvE = f.UVTRANSFORM ? 'meUv' : 'v_uv'; // マップサンプル用UV
  const uvP = f.UVTRANSFORM ? 'uv' : 'v_uv'; // perturbNormal 内のUV
  const roughE = ANISO ? 'g_anisoRough' : 'roughnessF'; // IBL近似の実効粗さ
  return `#version 300 es
${f.TANGENT ? '#define USE_TANGENT' : ''}
precision highp float;
precision highp sampler2DShadow;
in vec3 v_normal; in vec3 v_world; in vec2 v_uv; in vec3 v_color;
${f.TANGENT ? 'in vec4 v_tangent;' : ''}
${f.SSR_GBUFFER ? 'layout(location=0) out vec4 outColor;\nlayout(location=1) out vec4 outGBuffer;\nuniform vec2 u_ssrParams;\nvec2 octEncode(vec3 n){ n /= (abs(n.x) + abs(n.y) + abs(n.z) + 1e-9); if (n.z < 0.0) n.xy = (1.0 - abs(n.yx)) * sign(n.xy + vec2(1e-9)); return n.xy * 0.5 + 0.5; }' : 'out vec4 outColor;'}
${(f.LINEAR || f.MAP_SRGB || f.EMISSIVE_SRGB) ? SRGB_DECODE_GLSL : ''}
uniform vec3 u_color; uniform float u_opacity; uniform vec3 u_emissive;
uniform float u_specular; uniform float u_shininess; uniform float u_alphaTest;
${f.SURFACE ? `uniform float u_timeF; uniform int u_surfType; uniform vec4 u_surfA; uniform vec4 u_surfB; uniform vec4 u_surfC;
uniform vec3 u_surfColor; uniform vec3 u_surfColor2; uniform vec3 u_waterShallow; uniform vec2 u_screenSize;
uniform sampler2D u_sceneColor; uniform sampler2D u_reflectTex; uniform int u_hasSceneColor; uniform int u_hasReflect;
uniform sampler2D u_sceneDepth; uniform int u_hasSceneDepth; uniform mat4 u_invViewProj;
uniform vec4 u_surfD; uniform vec4 u_surfE;
uniform vec4 u_surfF; /* 水: (detailWaves, reflectionBlur, scatterStrength, 0) */
uniform vec4 u_surfG; /* 水コースティクス: (mode 0=off 1=pattern 2=physical, 細波本数, 屈折率, 0) */
uniform vec4 u_waterDetail[12]; /* (dirX,dirZ,k,slopeAmplitude) */
uniform vec4 u_waterDetailParam[12]; /* (omega,phase,0,0) */
uniform vec4 u_ripples[8];
${f.GERSTNER ? 'in float v_crest;' : ''}
/* 固定色定数は表示色として書く。linear 時はリニアへ変換してから使う（R4）。 */
vec3 surfCol(vec3 c){ return ${f.LINEAR ? 'meSrgbToLinear(c)' : 'c'}; }
vec3 sceneWorldAt(vec2 uv, float depth){
  vec4 clip = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 wp = u_invViewProj * clip;
  return wp.xyz / max(wp.w, 1e-9);
}
float surfHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float surfNoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(surfHash(i), surfHash(i + vec2(1.0, 0.0)), f.x), mix(surfHash(i + vec2(0.0, 1.0)), surfHash(i + vec2(1.0, 1.0)), f.x), f.y); }
/* ノイズの勾配（法線の傾き用）。中心差分でなく前進差分でタップ数を抑える。 */
vec2 surfGrad(vec2 p){ float e = 0.22; float c = surfNoise(p);
  return vec2(surfNoise(p + vec2(e, 0.0)) - c, surfNoise(p + vec2(0.0, e)) - c) / e; }
vec3 surfDesaturate(vec3 c, float amt){ float l = dot(c, vec3(0.299, 0.587, 0.114)); return mix(c, vec3(l), amt); }
float surfFresnel(float cosT, float f0){ return f0 + (1.0 - f0) * pow(1.0 - clamp(cosT, 0.0, 1.0), 5.0); }` : ''}
uniform vec3 u_ambient; uniform vec3 u_cam;${f.UVTRANSFORM ? '\nuniform vec4 u_uvTransform; uniform vec2 u_uvRotation;\n/* R13 UV変換: 変換後uv = offset + R(rotation) * (repeat * uv)。CPU transformUv と同式。 */\nvec2 transformUv(vec2 uv) { vec2 sc = u_uvTransform.xy * uv; return u_uvTransform.zw + vec2(u_uvRotation.x * sc.x - u_uvRotation.y * sc.y, u_uvRotation.y * sc.x + u_uvRotation.x * sc.y); }' : ''}
${f.AO_INDIRECT ? 'uniform sampler2D u_ssaoMap; uniform vec2 u_ssaoSize;' : ''}
${f.FOG ? 'uniform vec3 u_fogColor; uniform vec2 u_fogRange; uniform float u_fogDensity; uniform float u_fogHeightFalloff; uniform float u_fogBaseHeight;' : ''}
${f.FADE ? `uniform float u_fade; uniform float u_fadeOut;
float bayer4(vec2 p){ ivec2 q = ivec2(mod(p, 4.0)); int i = q.x + q.y * 4; float m[16] = float[16](0.0,8.0,2.0,10.0, 12.0,4.0,14.0,6.0, 3.0,11.0,1.0,9.0, 15.0,7.0,13.0,5.0); return (m[i] + 0.5) / 16.0; }` : ''}
uniform int u_numDir; uniform vec3 u_dirDir[${MAX_DIR}]; uniform vec3 u_dirColor[${MAX_DIR}];
uniform int u_numPoint; uniform vec3 u_pointPos[${MAX_POINT}]; uniform vec4 u_pointColor[${MAX_POINT}];
${f.SPOT ? `uniform int u_numSpot; uniform vec4 u_spotPos[${MAX_SPOT}]; uniform vec4 u_spotDir[${MAX_SPOT}]; uniform vec4 u_spotColor[${MAX_SPOT}]; uniform vec4 u_spotParam[${MAX_SPOT}];` : ''}
${f.LSHADOW ? (LOCAL_PCSS ? `uniform sampler2D u_localMap; uniform mat4 u_localMats[${MAX_SHADOW_POINT * 6 + MAX_SHADOW_SPOT}]; uniform float u_pointShadow[${MAX_POINT}]; uniform float u_localSoft; uniform float u_localDark; uniform float u_localTile;
uniform vec4 u_pointPcss[${MAX_POINT}]; uniform vec4 u_spotPcss[${MAX_SPOT}];
${poisson}
/* 点・スポットのPCSS: 透視深度を距離へ戻し、遮蔽物との分離で半影半径を決める。
   pcss=(lightSize, maxRadiusTexels, minRadiusTexels, enabled)。式は src/pcss.js と同じ。
   enabled=0 の光源は従来5x5 PCFの手動比較（生深度のためハードウェアPCFとは僅かに違う）。 */
float localShadow(int tile, vec3 P, float bias, float range, float fovDeg, vec4 pcss){
  vec4 sp = u_localMats[tile] * vec4(P, 1.0); if (sp.w <= 0.0) return 1.0;
  vec3 sc = sp.xyz / sp.w; if (sc.z > 1.0) return 1.0;
  float n = float(${LOCAL_TILES}); vec2 origin = vec2(float(tile % ${LOCAL_TILES}), float(tile / ${LOCAL_TILES})) / n;
  float px = 1.0 / (u_localTile * n); vec2 lo = origin + px * 0.5, hi = origin + 1.0 / n - px * 0.5;
  vec2 uv = origin + sc.xy / n; float lit = 0.0;
  if (pcss.w < 0.5 || pcss.x <= 0.0) {
    for (int x = -2; x <= 2; x++) for (int y = -2; y <= 2; y++)
      lit += step(sc.z - bias, texture(u_localMap, clamp(uv + vec2(float(x), float(y)) * 0.5 * u_localSoft * px, lo, hi)).r);
    lit /= 25.0;
  } else {
    mat2 rot = pcssRotation();
    float sum = 0.0; float count = 0.0;
    for (int i = 0; i < 16; i++) {
      vec2 o = rot * ME_POISSON[i] * pcss.y * px;
      float d = texture(u_localMap, clamp(uv + o, lo, hi)).r;
      if (d < sc.z - bias) { sum += d; count += 1.0; }
    }
    if (count < 0.5) return 1.0;
    float blocker = sum / count;
    float nearZ = 0.05; float farZ = max(range, nearZ + 0.05);
    float recvDist = 2.0 * nearZ * farZ / (farZ + nearZ - (sc.z * 2.0 - 1.0) * (farZ - nearZ));
    float blockDist = 2.0 * nearZ * farZ / (farZ + nearZ - (blocker * 2.0 - 1.0) * (farZ - nearZ));
    float separation = max(recvDist - blockDist, 0.0);
    float frustumWidth = 2.0 * tan(radians(fovDeg) * 0.5) * recvDist;
    float radiusTexels = separation * pcss.x * 0.5 / max(frustumWidth, 1e-4) * u_localTile * u_localSoft;
    radiusTexels = clamp(radiusTexels, min(pcss.z, pcss.y), pcss.y);
    for (int i = 0; i < 16; i++) {
      vec2 o = rot * ME_POISSON[i] * radiusTexels * px;
      lit += step(sc.z - bias, texture(u_localMap, clamp(uv + o, lo, hi)).r);
    }
    lit /= 16.0;
  }
  return mix(1.0, lit, u_localDark);
}
int cubeFace(vec3 d){ vec3 a = abs(d); if (a.x >= a.y && a.x >= a.z) return d.x > 0.0 ? 0 : 1; if (a.y >= a.z) return d.y > 0.0 ? 2 : 3; return d.z > 0.0 ? 4 : 5; }` : `precision highp sampler2DShadow;
uniform sampler2DShadow u_localMap; uniform mat4 u_localMats[${MAX_SHADOW_POINT * 6 + MAX_SHADOW_SPOT}]; uniform float u_pointShadow[${MAX_POINT}]; uniform float u_localSoft; uniform float u_localDark; uniform float u_localTile;
float localShadow(int tile, vec3 P, float bias){
  vec4 sp = u_localMats[tile] * vec4(P, 1.0); if (sp.w <= 0.0) return 1.0;
  vec3 sc = sp.xyz / sp.w; if (sc.z > 1.0) return 1.0;
  float n = float(${LOCAL_TILES}); vec2 origin = vec2(float(tile % ${LOCAL_TILES}), float(tile / ${LOCAL_TILES})) / n;
  float px = 1.0 / (u_localTile * n); vec2 lo = origin + px * 0.5, hi = origin + 1.0 / n - px * 0.5;
  vec2 uv = origin + sc.xy / n; float s = 0.0;
  for (int x = -2; x <= 2; x++) for (int y = -2; y <= 2; y++) s += texture(u_localMap, vec3(clamp(uv + vec2(float(x), float(y)) * 0.5 * u_localSoft * px, lo, hi), sc.z - bias));
  return mix(1.0, s / 25.0, u_localDark);
}
int cubeFace(vec3 d){ vec3 a = abs(d); if (a.x >= a.y && a.x >= a.z) return d.x > 0.0 ? 0 : 1; if (a.y >= a.z) return d.y > 0.0 ? 2 : 3; return d.z > 0.0 ? 4 : 5; }`) : ''}
${f.SUNDISC ? 'uniform vec3 u_sunDir; uniform vec3 u_sunTint; uniform vec4 u_sunParam;' : ''}
${f.PHYSKY ? `/* R10 物理大気: Rayleigh/Mie 単一散乱。式と係数は src/atmosphere.js と同じ。
   u_atmoParam=(turbidity, rayleighScale, mieG, altitudeKm)
   u_atmoParam2=(sunIntensity, moonIntensity*illumination, multiScatter, exposure)
   u_atmoLut=透過率LUT（u:天頂角余弦の非線形写像, v:高度のsqrt写像） unit3 */
uniform vec3 u_atmoSunDir; uniform vec3 u_atmoMoonDir;
uniform vec4 u_atmoParam; uniform vec4 u_atmoParam2; uniform vec3 u_atmoGround;
uniform sampler2D u_atmoLut;
/* 二重散乱LUT（unit13）: 1回散乱光のフルーエンス F（太陽強度1あたり、
   RGBA8 へ 0.5 倍で格納）。u_atmoParam2.z=強さ（0で単一散乱のみ）、
   u_atmoClosure=3次以上閉包の倍率（order=3 のときだけ1超）。 */
uniform sampler2D u_atmoMsLut; uniform vec3 u_atmoClosure;
vec3 atmoMultiScatterFluence(float altKm, float mu){
  float q = sign(mu) * pow(abs(clamp(mu, -1.0, 1.0)), 0.6666667);
  vec2 uv = vec2(q * 0.5 + 0.5, sqrt(clamp(altKm, 0.0, 100.0) / 100.0));
  return texture(u_atmoMsLut, uv).rgb * 2.0;
}
vec3 atmoTransmittance(float altKm, float mu){
  float q = sign(mu) * pow(abs(clamp(mu, -1.0, 1.0)), 0.6666667);
  vec2 uv = vec2(q * 0.5 + 0.5, sqrt(clamp(altKm, 0.0, 100.0) / 100.0));
  return texture(u_atmoLut, uv).rgb;
}
float atmoRayleighPhase(float c){ return 0.0596831 * (1.0 + c * c); }
float atmoMiePhase(float c, float g){
  float d = 1.0 + g * g - 2.0 * g * c;
  return (1.0 - g * g) / (12.566371 * pow(max(d, 1e-6), 1.5));
}
vec3 physicalSky(vec3 vd){
  const float Rg = 6360.0; const float Rt = 6460.0;
  vec3 betaR = vec3(0.0058, 0.0135, 0.0331) * u_atmoParam.y;
  float mieScat = 0.0039 * u_atmoParam.x;
  float mieExt = mieScat / 0.9;
  vec3 betaO = vec3(0.00065, 0.001881, 0.000085);
  float r0 = Rg + u_atmoParam.w;
  float muV = vd.y;
  float b = r0 * muV;
  float tTop = -b + sqrt(max(b * b - (r0 * r0 - Rt * Rt), 0.0));
  float tEnd = tTop; float hitGround = 0.0;
  if (muV < 0.0) {
    float disc = b * b - (r0 * r0 - Rg * Rg);
    if (disc > 0.0) { float tN = -b - sqrt(disc); if (tN > 0.0 && tN < tEnd) { tEnd = tN; hitGround = 1.0; } }
  }
  float cosSun = dot(vd, u_atmoSunDir);
  float cosMoon = dot(vd, u_atmoMoonDir);
  float phR = atmoRayleighPhase(cosSun);
  float phM = atmoMiePhase(cosSun, u_atmoParam.z);
  float phRM = atmoRayleighPhase(cosMoon);
  float phMM = atmoMiePhase(cosMoon, u_atmoParam.z);
  vec3 L = vec3(0.0); vec3 viewTau = vec3(0.0);
  float tPrev = 0.0;
  for (int i = 0; i < 16; i++) {
    float u1 = float(i + 1) / 16.0;
    float t1 = tEnd * pow(u1, 1.6); /* 地表近く（密度が高い所）を細かく */
    float dt = t1 - tPrev;
    float t = (tPrev + t1) * 0.5;
    tPrev = t1;
    vec3 pos = vec3(vd.x * t, r0 + vd.y * t, vd.z * t);
    float rr = length(pos);
    float alt = rr - Rg;
    vec3 up = pos / rr;
    float denR = exp(-max(alt, 0.0) / 8.0);
    float denM = exp(-max(alt, 0.0) / 1.2);
    float denO = clamp(1.0 - abs(alt - 25.0) / 15.0, 0.0, 1.0);
    vec3 ext = betaR * denR + vec3(mieExt * denM) + betaO * denO;
    vec3 Tview = exp(-(viewTau + ext * dt * 0.5));
    vec3 tSun = atmoTransmittance(alt, dot(up, u_atmoSunDir));
    vec3 tMoon = atmoTransmittance(alt, dot(up, u_atmoMoonDir));
    vec3 scatSun = betaR * denR * phR + vec3(mieScat * denM * phM);
    vec3 scatMoon = betaR * denR * phRM + vec3(mieScat * denM * phMM);
    L += Tview * (tSun * scatSun * u_atmoParam2.x + tMoon * scatMoon * u_atmoParam2.y) * dt;
    if (u_atmoParam2.z > 0.0) {
      /* 二重散乱: フルーエンス LUT × 等方近似位相 1/(4pi)。CPU
         skyRadiance と同式。3次以上は u_atmoClosure の閉包近似。 */
      vec3 fluence = atmoMultiScatterFluence(alt, dot(up, u_atmoSunDir)) * u_atmoParam2.x
        + atmoMultiScatterFluence(alt, dot(up, u_atmoMoonDir)) * u_atmoParam2.y;
      L += Tview * (betaR * denR + vec3(mieScat * denM)) * fluence
        / 12.566371 * u_atmoParam2.z * u_atmoClosure * dt;
    }
    viewTau += ext * dt;
  }
  if (hitGround > 0.5) {
    vec3 pos = vec3(vd.x * tEnd, r0 + vd.y * tEnd, vd.z * tEnd);
    vec3 up = pos / max(length(pos), 1.0);
    float muS = dot(up, u_atmoSunDir);
    float muM = dot(up, u_atmoMoonDir);
    vec3 irr = atmoTransmittance(0.0, muS) * u_atmoParam2.x * max(muS, 0.0)
      + atmoTransmittance(0.0, muM) * u_atmoParam2.y * max(muM, 0.0);
    L += exp(-viewTau) * u_atmoGround * irr / 3.1415927;
  }
  /* 月の円盤（位相の欠けは太陽方向との幾何から。月面模様は無い PARTIAL） */
  float moonCos = dot(vd, u_atmoMoonDir);
  float moonAng = acos(clamp(moonCos, -1.0, 1.0));
  if (moonAng < 0.006 && u_atmoParam2.y > 0.0) {
    vec3 tang = u_atmoSunDir - u_atmoMoonDir * dot(u_atmoSunDir, u_atmoMoonDir);
    float tl = length(tang);
    vec3 off = vd - u_atmoMoonDir * moonCos;
    float x = tl > 1e-5 ? dot(off, tang / tl) / 0.0045 : 0.0;
    float psi = acos(clamp(dot(u_atmoSunDir, u_atmoMoonDir), -1.0, 1.0));
    float term = -cos(psi) * sqrt(max(1.0 - x * x, 0.0));
    float lit = smoothstep(term - 0.08, term + 0.08, x) * step(moonAng, 0.0045);
    float edge = 1.0 - smoothstep(0.0042, 0.0045, moonAng);
    L += vec3(0.82, 0.88, 1.0) * lit * edge * u_atmoParam2.y * 2.2
      * atmoTransmittance(u_atmoParam.w, u_atmoMoonDir.y);
  }
  return max(L, vec3(0.0)) * u_atmoParam2.w;
}` : ''}
${f.MAP ? 'uniform sampler2D u_map;' : ''}
${f.NORMALMAP ? 'uniform sampler2D u_normalMap; uniform float u_normalScale;' : ''}
${f.PBR ? 'uniform float u_metallic; uniform float u_roughness; uniform float u_envIntensityMat; uniform float u_clearcoat; uniform float u_clearcoatRoughness; const float PI = 3.14159265359;' : ''}${ANISO ? '\nuniform vec2 u_anisotropy; /* R13: (量0..1, 筋の回転rad) */' : ''}
${f.PBRMAPS ? 'uniform sampler2D u_roughnessMap; uniform sampler2D u_metallicMap; uniform sampler2D u_aoMap; uniform sampler2D u_emissiveMap;' : ''}
${f.SHADOW_RECV && f.CSM ? (f.PCSS ? `precision highp sampler2DArray;
uniform sampler2DArray u_shadowMap; uniform mat4 u_shadowMats[4]; uniform vec4 u_cascadeSplits; uniform vec4 u_cascadeScale; uniform vec4 u_cascadeDepth; uniform vec4 u_cascadeFrustum; uniform vec4 u_cascadeDepthRange; uniform int u_numCascades; uniform float u_shadowTexel; uniform float u_shadowBias; uniform float u_normalBias; uniform float u_shadowSoft; uniform float u_shadowDark; uniform vec4 u_pcss;
${poissonOnce}
${pcssBody('texture(u_shadowMap, vec3(clamp(uv + o, vec2(0.001), vec2(0.999)), float(ci))).r', ', int ci')}
float cascadeShadow(vec3 N, int ci){
  float sc0 = u_cascadeScale[ci];
  vec4 sp = u_shadowMats[ci] * vec4(v_world + N * u_normalBias * sc0 * max(1.0, u_shadowSoft), 1.0); vec3 sc = sp.xyz / sp.w;
  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z > 1.0) return 1.0;
  /* 半影半径はワールド単位で決めるので、カスケードが変わってもぼけ幅が跳ばない */
  return pcssFactor(sc.xy, sc.z, u_shadowBias * u_cascadeDepth[ci], u_cascadeFrustum[ci], u_cascadeDepthRange[ci], ci);
}` : `precision highp sampler2DArrayShadow;
uniform sampler2DArrayShadow u_shadowMap; uniform mat4 u_shadowMats[4]; uniform vec4 u_cascadeSplits; uniform vec4 u_cascadeScale; uniform vec4 u_cascadeDepth; uniform int u_numCascades; uniform float u_shadowTexel; uniform float u_shadowBias; uniform float u_normalBias; uniform float u_shadowSoft; uniform float u_shadowDark;
float cascadeShadow(vec3 N, int ci){
  float sc0 = u_cascadeScale[ci];
  vec4 sp = u_shadowMats[ci] * vec4(v_world + N * u_normalBias * sc0 * max(1.0, u_shadowSoft), 1.0); vec3 sc = sp.xyz / sp.w;
  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z > 1.0) return 1.0;
${pcf('texture(u_shadowMap, vec4(sc.xy + o, float(ci), sc.z - u_shadowBias * u_cascadeDepth[ci]))')}
  return s;
}`) + `
float shadowFactor(vec3 N){
  float dist = length(v_world - u_cam); int ci = u_numCascades - 1;
  for (int i = 0; i < 4; i++) { if (i >= u_numCascades - 1) break; if (dist < u_cascadeSplits[i]) { ci = i; break; } }
  float far = u_cascadeSplits[u_numCascades - 1]; if (dist >= far) return 1.0;
  float v = cascadeShadow(N, ci);
  if (ci < u_numCascades - 1) { float edge = u_cascadeSplits[ci]; float b = smoothstep(edge * 0.85, edge, dist); if (b > 0.0) v = mix(v, cascadeShadow(N, ci + 1), b); }
  v = mix(v, 1.0, smoothstep(far * 0.88, far, dist));
  return mix(1.0, v, u_shadowDark);
}` : ''}
${f.SHADOW_RECV && !f.CSM ? (f.PCSS ? `uniform sampler2D u_shadowMap; uniform float u_shadowTexel; uniform float u_shadowBias; uniform float u_shadowSoft; uniform float u_shadowDark; uniform vec4 u_pcss; uniform vec2 u_shadowFrustum; in vec4 v_shadow;
${poissonOnce}
${pcssBody('texture(u_shadowMap, clamp(uv + o, vec2(0.001), vec2(0.999))).r', '')}
float shadowFactor(){
  vec3 sc = v_shadow.xyz / v_shadow.w;
  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z > 1.0) return 1.0;
  float s = pcssFactor(sc.xy, sc.z, u_shadowBias, u_shadowFrustum.x, u_shadowFrustum.y);
  return mix(1.0, s, u_shadowDark);
}` : `uniform sampler2DShadow u_shadowMap; uniform float u_shadowTexel; uniform float u_shadowBias; uniform float u_shadowSoft; uniform float u_shadowDark; in vec4 v_shadow;
float shadowFactor(){
  vec3 sc = v_shadow.xyz / v_shadow.w;
  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z > 1.0) return 1.0;
${pcf('texture(u_shadowMap, vec3(sc.xy + o, sc.z - u_shadowBias))')}
  return mix(1.0, s, u_shadowDark);
}`) : ''}
${f.NORMALMAP ? `
// 接線空間へ変換（TANGENT 属性があればそれ、無ければ画面微分から cotangent frame）
vec3 perturbNormal(vec3 N${f.UVTRANSFORM ? ', vec2 uv' : ''}) {
  vec3 nm = texture(u_normalMap, ${uvP}).xyz * 2.0 - 1.0;
  nm.xy *= u_normalScale;
  if (length(nm) < 1e-4) return N;
  vec3 T, B;
#ifdef USE_TANGENT
  T = normalize(v_tangent.xyz - N * dot(N, v_tangent.xyz));
  B = cross(N, T) * v_tangent.w;
#else
  vec3 dp1 = dFdx(v_world), dp2 = dFdy(v_world);
  vec2 duv1 = dFdx(${uvP}), duv2 = dFdy(${uvP});
  vec3 dp2perp = cross(dp2, N), dp1perp = cross(N, dp1);
  T = dp2perp * duv1.x + dp1perp * duv2.x;
  B = dp2perp * duv1.y + dp1perp * duv2.y;
  float invmax = inversesqrt(max(dot(T, T), dot(B, B)) + 1e-12);
  T *= invmax; B *= invmax;
#endif
  return normalize(mat3(T, B, N) * normalize(nm));
}` : ''}
${f.PBR ? `
float D_GGX(float NoH, float a) { float a2 = a * a; float d = (NoH * a2 - NoH) * NoH + 1.0; return a2 / (PI * d * d + 1e-7); }
float V_SmithGGXCorrelated(float NoV, float NoL, float a) { float a2 = a * a; float lv = NoL * sqrt(NoV * NoV * (1.0 - a2) + a2); float ll = NoV * sqrt(NoL * NoL * (1.0 - a2) + a2); return 0.5 / max(lv + ll, 1e-5); }
vec3 F_Schlick(vec3 f0, float u) { return f0 + (vec3(1.0) - f0) * pow(1.0 - u, 5.0); }${ANISO ? `
/* R13 異方性GGX: T=筋の方向、B=筋に直交。alphaT<alphaB なので
   ハイライトは B 方向（筋に直交）へ伸びる。CPU anisotropicAlphas と同式。
   IBL/プローブは bent reflection + 実効粗さの近似（PARTIAL）。 */
vec3 g_anisoT; vec3 g_anisoB; float g_alphaT; float g_alphaB;
float g_anisoRough; vec3 g_anisoBentN;
vec3 anisoStableTangent(vec3 N) {
  vec3 ax = abs(N.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  return normalize(ax - N * dot(N, ax));
}
void anisoSetup(vec3 N, vec3 V, float roughness, float a) {
  vec3 T; float handed = 1.0;
#ifdef USE_TANGENT
  T = v_tangent.xyz - N * dot(N, v_tangent.xyz);
  if (dot(T, T) < 1e-12) T = anisoStableTangent(N); else T = normalize(T);
  handed = v_tangent.w < 0.0 ? -1.0 : 1.0;
#else
  vec3 dp1 = dFdx(v_world), dp2 = dFdy(v_world);
  vec2 duv1 = dFdx(v_uv), duv2 = dFdy(v_uv);
  vec3 dp2perp = cross(dp2, N), dp1perp = cross(N, dp1);
  vec3 tRaw = dp2perp * duv1.x + dp1perp * duv2.x;
  vec3 bRaw = dp2perp * duv1.y + dp1perp * duv2.y;
  if (dot(tRaw, tRaw) < 1e-20) { T = anisoStableTangent(N); }
  else { T = normalize(tRaw); handed = dot(cross(N, T), bRaw) < 0.0 ? -1.0 : 1.0; }
#endif
  float rot = u_anisotropy.y;
  g_anisoT = normalize(T * cos(rot) + cross(N, T) * sin(rot));
  g_anisoB = cross(N, g_anisoT) * handed;
  float aspect = sqrt(1.0 - 0.9 * clamp(u_anisotropy.x, 0.0, 1.0));
  g_alphaT = a * aspect;
  g_alphaB = a / aspect;
  g_anisoRough = clamp(roughness / sqrt(aspect), 0.0, 1.0);
  vec3 anisoN = cross(g_anisoT, V);
  float anisoNLen = length(anisoN);
  anisoN = anisoNLen > 1e-6 ? anisoN / anisoNLen : N;
  if (dot(anisoN, N) < 0.0) anisoN = -anisoN;
  g_anisoBentN = normalize(mix(N, anisoN, clamp(u_anisotropy.x, 0.0, 1.0) * 0.5));
}` : ''}
vec3 pbrLight(vec3 N, vec3 V, vec3 L, vec3 radiance, vec3 f0, vec3 diffCol, float a) {
  vec3 H = normalize(V + L);
  float NoL = max(dot(N, L), 0.0), NoV = max(dot(N, V), 1e-4), NoH = max(dot(N, H), 0.0), VoH = max(dot(V, H), 0.0);
  vec3 F = F_Schlick(f0, VoH);
${ANISO ? `  float ToH = dot(g_anisoT, H), BoH = dot(g_anisoB, H);
  float ToV = dot(g_anisoT, V), BoV = dot(g_anisoB, V);
  float ToL = dot(g_anisoT, L), BoL = dot(g_anisoB, L);
  float dDen = (ToH * ToH) / (g_alphaT * g_alphaT) + (BoH * BoH) / (g_alphaB * g_alphaB) + NoH * NoH;
  float Daniso = 1.0 / (PI * g_alphaT * g_alphaB * dDen * dDen + 1e-7);
  float sV = sqrt(NoV * NoV + g_alphaT * g_alphaT * ToV * ToV + g_alphaB * g_alphaB * BoV * BoV);
  float sL = sqrt(NoL * NoL + g_alphaT * g_alphaT * ToL * ToL + g_alphaB * g_alphaB * BoL * BoL);
  vec3 spec = Daniso * (0.5 / max(NoL * sV + NoV * sL, 1e-5)) * F;` : '  vec3 spec = D_GGX(NoH, a) * V_SmithGGXCorrelated(NoV, NoL, a) * F;'}
  vec3 diff = diffCol / PI * (vec3(1.0) - F);
  vec3 base = (diff + spec) * radiance * NoL;
${'  if (u_clearcoat > 0.0) { float ca = max(0.04, u_clearcoatRoughness * u_clearcoatRoughness); vec3 Fc = F_Schlick(vec3(0.04), VoH); vec3 cc = D_GGX(NoH, ca) * V_SmithGGXCorrelated(NoV, NoL, ca) * Fc; base = base * (1.0 - u_clearcoat * Fc) + cc * u_clearcoat * radiance * NoL; }'}
  return base;
}` : ''}
${f.IBL || f.PROBE ? `
${f.IBL ? (f.ENV_CUBE ? 'uniform samplerCube u_envCube;' : 'uniform sampler2D u_envMap;') : ''} uniform vec3 u_envSh[9]; uniform float u_envIntensity; uniform float u_envMipCount; uniform vec4 u_envParam;
${f.BRDFLUT ? 'uniform sampler2D u_brdfLut;' : ''}
vec2 envUV(vec3 d) { return vec2(atan(d.z, d.x) / 6.2831853 + 0.5, 1.0 - acos(clamp(d.y, -1.0, 1.0)) / 3.1415927); }
${f.IBL ? `vec3 shEval(vec3 n) {
  return u_envSh[0] * 0.282095
    + u_envSh[1] * (0.488603 * n.y) + u_envSh[2] * (0.488603 * n.z) + u_envSh[3] * (0.488603 * n.x)
    + u_envSh[4] * (1.092548 * n.x * n.y) + u_envSh[5] * (1.092548 * n.y * n.z) + u_envSh[6] * (0.315392 * (3.0 * n.z * n.z - 1.0))
    + u_envSh[7] * (1.092548 * n.x * n.z) + u_envSh[8] * (0.546274 * (n.x * n.x - n.y * n.y));
}
vec3 envSample(vec3 d, float lod) {
  // u_envParam.x: 1=RGBE復号（equirect / rgbe8キューブ）、0=RGBA16Fそのまま
  vec4 t = ${f.ENV_CUBE ? 'textureLod(u_envCube, d, lod)' : 'textureLod(u_envMap, envUV(d), lod)'};
  return u_envParam.x > 0.5 ? t.rgb * (255.0 / 256.0) * exp2(t.a * 255.0 - 128.0) : t.rgb;
}` : ''}
${f.PROBE ? `
${f.PROBE_CUBE ? 'uniform samplerCube u_probeCube[2];' : 'uniform sampler2D u_probeMap[2];'} uniform vec3 u_probeSh[18];
uniform vec3 u_probePos[2]; uniform vec3 u_probeHalf[2]; uniform vec4 u_probeParam[2]; uniform vec4 u_probeParam2[2];
uniform int u_probeCount;
float probeWeight(int i) {
  vec3 d = max(abs(v_world - u_probePos[i]) - u_probeHalf[i], vec3(0.0));
  float dist = length(d);
  if (dist <= 0.0) return 1.0;
  float bd = u_probeParam[i].z;
  if (bd <= 0.0 || dist >= bd) return 0.0;
  float t = 1.0 - dist / bd;
  return t * t * (3.0 - 2.0 * t);
}
vec3 probeDir(int i, vec3 R) {
  if (u_probeParam[i].w < 0.5) return R;
  vec3 inv = 1.0 / max(abs(R), vec3(1e-6)) * sign(R);
  vec3 t1 = (u_probePos[i] + u_probeHalf[i] - v_world) * inv;
  vec3 t2 = (u_probePos[i] - u_probeHalf[i] - v_world) * inv;
  vec3 tt = max(t1, t2);
  float t = min(tt.x, min(tt.y, tt.z));
  if (t <= 0.0 || t > 1e6) return R;
  vec3 hit = v_world + R * t - u_probePos[i];
  float l = length(hit);
  return l > 1e-6 ? hit / l : R;
}
vec3 probeSample(int i, vec3 d, float lod) {
  // サンプラー配列の非定数索引は WebGL2/ANGLE でコンパイル失敗するため定数で分岐
  // u_probeParam2[i].x: 1=RGBE復号、0=RGBA16Fそのまま（キューブHDR捕捉）
  vec4 t = ${f.PROBE_CUBE
    ? 'i == 0 ? textureLod(u_probeCube[0], d, lod) : textureLod(u_probeCube[1], d, lod)'
    : 'i == 0 ? textureLod(u_probeMap[0], envUV(d), lod) : textureLod(u_probeMap[1], envUV(d), lod)'};
  float dec = i == 0 ? u_probeParam2[0].x : u_probeParam2[1].x;
  return dec > 0.5 ? t.rgb * (255.0 / 256.0) * exp2(t.a * 255.0 - 128.0) : t.rgb;
}
vec3 probeShEval(int i, vec3 n) {
  int b = i * 9;
  return u_probeSh[b] * 0.282095
    + u_probeSh[b+1] * (0.488603 * n.y) + u_probeSh[b+2] * (0.488603 * n.z) + u_probeSh[b+3] * (0.488603 * n.x)
    + u_probeSh[b+4] * (1.092548 * n.x * n.y) + u_probeSh[b+5] * (1.092548 * n.y * n.z) + u_probeSh[b+6] * (0.315392 * (3.0 * n.z * n.z - 1.0))
    + u_probeSh[b+7] * (1.092548 * n.x * n.z) + u_probeSh[b+8] * (0.546274 * (n.x * n.x - n.y * n.y));
}` : ''}
${f.IBL ? `vec3 envBRDF(vec3 f0, float rough, float NoV) {
${f.BRDFLUT ? '  vec2 AB = texture(u_brdfLut, vec2(clamp(NoV, 0.0, 1.0), clamp(rough, 0.0, 1.0))).rg; return f0 * AB.x + AB.y;' : `  const vec4 c0 = vec4(-1.0, -0.0275, -0.572, 0.022);
  const vec4 c1 = vec4(1.0, 0.0425, 1.04, -0.04);
  vec4 r = rough * c0 + c1;
  float a004 = min(r.x * r.x, exp2(-9.28 * NoV)) * r.x + r.y;
  vec2 AB = vec2(-1.04, 1.04) * a004 + r.zw;
  return f0 * AB.x + AB.y;`}
}` : ''}` : ''}
void main(){${f.UVTRANSFORM ? '\n  vec2 meUv = transformUv(v_uv);' : ''}
  vec4 base = vec4(u_color * ${f.LINEAR ? 'meSrgbToLinear(v_color)' : 'v_color'}, 1.0);
${f.MAP ? (f.MAP_SRGB ? '  { vec4 mt = texture(u_map, ' + uvE + '); base *= vec4(meSrgbToLinear(mt.rgb), mt.a); }' : '  base *= texture(u_map, ' + uvE + ');') : ''}
${f.FADE ? '  { float th = bayer4(gl_FragCoord.xy); if (u_fadeOut > 0.5 ? (th < u_fade) : (th >= u_fade)) discard; }' : ''}
  float alpha = u_opacity * base.a;
${f.ALPHATEST ? '  if (alpha < u_alphaTest) discard;' : ''}
${f.PHYSKY ? '  base.rgb = physicalSky(normalize(v_world - u_cam));' : ''}
${f.SUNDISC ? `  { vec3 vd = normalize(v_world - u_cam); float ang = acos(clamp(dot(vd, u_sunDir), -1.0, 1.0)); float above = smoothstep(-0.008, 0.008, vd.y) * u_sunParam.w;
    float disc = 1.0 - smoothstep(u_sunParam.x * 0.92, u_sunParam.x * 1.08, ang);
    float halo = exp(-ang * ang / 0.0045) * 0.55 + exp(-ang * ang / 0.09) * 0.22;
    base.rgb += u_sunTint * above * (disc * u_sunParam.z + halo * u_sunParam.y); }` : ''}
${f.UNLIT ? '  outColor = vec4(base.rgb + u_emissive, alpha);' : `  vec3 N = normalize(v_normal);
  if (!gl_FrontFacing) N = -N;
${f.NORMALMAP ? '  N = perturbNormal(N' + (f.UVTRANSFORM ? ', meUv' : '') + ');' : ''}
  vec3 V = normalize(u_cam - v_world);
  // R9: SSAO は間接光だけに掛ける。直接光（下の Lo / light の直接成分）は暗くしない。
  float ssaoF = ${f.AO_INDIRECT ? 'texture(u_ssaoMap, gl_FragCoord.xy / max(u_ssaoSize, vec2(1.0))).r' : '1.0'};
${f.PBR ? `  float metallicF = u_metallic; float roughnessF = u_roughness; float aoF = ssaoF; vec3 emissiveF = u_emissive;
${f.PBRMAPS ? `  roughnessF *= texture(u_roughnessMap, ${uvE}).g; metallicF *= texture(u_metallicMap, ${uvE}).b; aoF *= texture(u_aoMap, ${uvE}).r; emissiveF *= ${f.EMISSIVE_SRGB ? 'meSrgbToLinear(texture(u_emissiveMap, ' + uvE + ').rgb)' : 'texture(u_emissiveMap, ' + uvE + ').rgb'};` : ''}
  roughnessF = clamp(roughnessF, 0.0, 1.0); metallicF = clamp(metallicF, 0.0, 1.0);
  float a = max(0.04, roughnessF * roughnessF);
  vec3 F0 = mix(vec3(0.04), base.rgb, metallicF);
  vec3 diffCol = base.rgb * (1.0 - metallicF);
  vec3 Lo = vec3(0.0);${ANISO ? '\n  anisoSetup(N, V, roughnessF, a);' : ''}` : ''}
  vec3 giAmbient = u_ambient;
${f.PROBE && !f.PBR ? `  // R9: 非PBR拡散にもプローブ格子の間接光（色移り）をブレンドする。
  // SH irradiance は pi 倍の規約なので pi で割って環境光の単位へ戻す。
  for (int pi = 0; pi < 2; pi++) { if (pi >= u_probeCount) break; float pw = probeWeight(pi); if (pw <= 0.001) continue;
    giAmbient = mix(giAmbient, max(probeShEval(pi, N), vec3(0.0)) / 3.14159265 * u_probeParam[pi].x, pw); }
` : ''}  vec3 light = giAmbient * ssaoF; vec3 spec = vec3(0.0);
  for (int i = 0; i < ${MAX_DIR}; i++) {
    if (i >= u_numDir) break;
    vec3 L = u_dirDir[i]; float nl = max(dot(N, L), 0.0);
    float sh = 1.0;
${f.SHADOW_RECV ? `    if (i == 0) sh = shadowFactor(${f.CSM ? 'N' : ''});` : ''}
${f.PBR ? '    Lo += pbrLight(N, V, L, u_dirColor[i] * sh, F0, diffCol, a);' : `    light += u_dirColor[i] * nl * sh;
    if (nl > 0.0) spec += u_dirColor[i] * sh * pow(max(dot(N, normalize(L + V)), 0.0), u_shininess);`}
  }
  for (int i = 0; i < ${MAX_POINT}; i++) {
    if (i >= u_numPoint) break;
    vec3 d = u_pointPos[i] - v_world; float dist = length(d); vec3 L = d / max(dist, 1e-4);
    float w = clamp(1.0 - (dist * dist) / (u_pointColor[i].w * u_pointColor[i].w), 0.0, 1.0);
    float att = w * w; float nl = max(dot(N, L), 0.0);
${f.LSHADOW ? (LOCAL_PCSS
    ? `    if (u_pointShadow[i] >= 0.0 && att > 0.0) { vec3 P = v_world + N * (dist * 3.0 / u_localTile); att *= localShadow(int(u_pointShadow[i]) + cubeFace(P - u_pointPos[i]), P, 0.0006, u_pointColor[i].w, 93.0, u_pointPcss[i]); }`
    : `    if (u_pointShadow[i] >= 0.0 && att > 0.0) { vec3 P = v_world + N * (dist * 3.0 / u_localTile); att *= localShadow(int(u_pointShadow[i]) + cubeFace(P - u_pointPos[i]), P, 0.0006); }`) : ''}
${f.PBR ? '    Lo += pbrLight(N, V, L, u_pointColor[i].rgb * att, F0, diffCol, a);' : `    light += u_pointColor[i].rgb * nl * att;
    if (nl > 0.0) spec += u_pointColor[i].rgb * att * pow(max(dot(N, normalize(L + V)), 0.0), u_shininess);`}
  }
${f.SPOT ? `  for (int i = 0; i < ${MAX_SPOT}; i++) {
    if (i >= u_numSpot) break;
    vec3 d = u_spotPos[i].xyz - v_world; float dist = length(d); vec3 L = d / max(dist, 1e-4);
    float w = clamp(1.0 - (dist * dist) / (u_spotColor[i].w * u_spotColor[i].w), 0.0, 1.0);
    float att = w * w * smoothstep(u_spotDir[i].w, u_spotParam[i].x, dot(-L, u_spotDir[i].xyz)); float nl = max(dot(N, L), 0.0);
${f.LSHADOW ? (LOCAL_PCSS
    ? `    if (u_spotParam[i].y >= 0.0 && att > 0.0) att *= localShadow(int(u_spotParam[i].y), v_world + N * (dist * 2.0 / u_localTile), u_spotParam[i].z, u_spotColor[i].w, u_spotParam[i].w, u_spotPcss[i]);`
    : `    if (u_spotParam[i].y >= 0.0 && att > 0.0) att *= localShadow(int(u_spotParam[i].y), v_world + N * (dist * 2.0 / u_localTile), u_spotParam[i].z);`) : ''}
${f.PBR ? '    Lo += pbrLight(N, V, L, u_spotColor[i].rgb * att, F0, diffCol, a);' : `    light += u_spotColor[i].rgb * nl * att;
    if (nl > 0.0) spec += u_spotColor[i].rgb * att * pow(max(dot(N, normalize(L + V)), 0.0), u_shininess);`}
  }` : ''}
${f.IBL && f.PBR ? `  { float envI = u_envIntensity * u_envIntensityMat; vec3 irr = max(shEval(N), vec3(0.0)) * envI; vec3 R = reflect(-V, ${ANISO ? 'g_anisoBentN' : 'N'}); float NoV2 = max(dot(N, V), 1e-4); vec3 pre = envSample(R, ${roughE} * (u_envMipCount - 1.0)) * envI; vec3 preCc = u_clearcoat > 0.0 ? envSample(R, u_clearcoatRoughness * (u_envMipCount - 1.0)) * envI : vec3(0.0);
${f.PROBE ? `    for (int pi = 0; pi < 2; pi++) { if (pi >= u_probeCount) break; float pw = probeWeight(pi); if (pw <= 0.001) continue; float pI = u_probeParam[pi].x * u_envIntensityMat; vec3 pDir = probeDir(pi, R); irr = mix(irr, max(probeShEval(pi, N), vec3(0.0)) * pI, pw); pre = mix(pre, probeSample(pi, pDir, ${roughE} * (u_probeParam[pi].y - 1.0)) * pI, pw); if (u_clearcoat > 0.0) preCc = mix(preCc, probeSample(pi, pDir, u_clearcoatRoughness * (u_probeParam[pi].y - 1.0)) * pI, pw); }
` : ''}    Lo += diffCol / PI * irr * aoF; vec3 iblSpec = pre * envBRDF(F0, ${roughE}, NoV2); if (u_clearcoat > 0.0) { vec3 ccF = envBRDF(vec3(0.04), u_clearcoatRoughness, NoV2); iblSpec = iblSpec * (1.0 - u_clearcoat * ccF) + preCc * ccF * u_clearcoat; } Lo += iblSpec * aoF; }` : ''}
${f.PBR ? (f.IBL ? '  outColor = vec4(Lo + base.rgb * u_ambient * (1.0 - metallicF) * aoF + emissiveF, alpha);' : `  { vec3 R = reflect(-V, ${ANISO ? 'g_anisoBentN' : 'N'});
    vec3 sunD = u_numDir > 0 ? normalize(u_dirDir[0]) : normalize(vec3(0.4, 0.8, 0.3));
    vec3 sunC = u_numDir > 0 ? u_dirColor[0] : vec3(0.0);
    float horizon = clamp(R.y * 0.5 + 0.5, 0.0, 1.0);
    vec3 skyEnv = mix(u_ambient * 0.55, u_ambient * 1.9 + sunC * 0.35, pow(horizon, 1.6));
    skyEnv += sunC * pow(max(dot(R, sunD), 0.0), 24.0) * 0.9;
    skyEnv = mix(skyEnv, u_ambient * 1.1, clamp(${roughE}, 0.0, 1.0) * 0.75);
    float envF = pow(1.0 - max(dot(N, V), 0.0), 5.0);
    vec3 envCol = skyEnv * (F0 + (vec3(1.0) - F0) * envF) * (0.35 + 0.65 * metallicF + 0.25 * (1.0 - ${roughE})) * u_envIntensityMat * aoF;
    outColor = vec4(Lo + envCol + base.rgb * u_ambient * (1.0 - metallicF * 0.7) * aoF + emissiveF, alpha); }`) : '  outColor = vec4(base.rgb * light + spec * u_specular + u_emissive, alpha);'}`}
${f.SURFACE ? `  {
    vec3 Vv = normalize(u_cam - v_world);
    vec3 Nn = normalize(v_normal); if (!gl_FrontFacing) Nn = -Nn;
    vec2 suv = gl_FragCoord.xy / max(u_screenSize, vec2(1.0));
    vec3 sunDir = u_numDir > 0 ? normalize(u_dirDir[0]) : normalize(vec3(0.4, 0.8, 0.3));
    vec3 sunCol = u_numDir > 0 ? u_dirColor[0] : vec3(1.0, 0.9, 0.75);
    float viewDist = length(u_cam - v_world);
    if (u_surfType == 1) {
      // 水: u_surfA=(反射,屈折,法線強さ,法線細かさ) B=(流れ速さ,向きrad,深さ距離,泡幅) C=(泡強さ,コースティクス代替,太陽きらめき,サイズ)
      // 法線は4階層（うねり→波→さざ波→細波）。階層ごとに回転と流れ方向を
      // 変え、細かい階層ほど遠くで弱める（遠景のまだら・ちらつき防止）。
      vec2 flowDir = vec2(cos(u_surfB.y), sin(u_surfB.y));
      vec2 flowPerp = vec2(-flowDir.y, flowDir.x);
      float t = u_timeF;
      vec2 base = v_world.xz * u_surfA.w;
      float fadeDetail = exp(-viewDist * 0.045);
      float fadeFine = exp(-viewDist * 0.11);
      mat2 rotA = mat2(0.80, 0.60, -0.60, 0.80);
      mat2 rotB = mat2(0.28, -0.96, 0.96, 0.28);
      vec2 grad = vec2(0.0);
      float slopeVar = 0.0;
      if (u_surfF.x > 0.001) {
        /* 方向性細波12波の解析勾配（waterDetailSlope と同式）。
           細かい波ほど遠くで法線からは消えるが、分散は反射の粗さに残る。 */
        for (int i = 0; i < 12; i++) {
          vec4 dw = u_waterDetail[i];
          float fade = exp(-viewDist * dw.z * 0.012);
          float ph = dw.z * dot(dw.xy, v_world.xz) - u_waterDetailParam[i].x * t + u_waterDetailParam[i].y;
          grad += dw.xy * (dw.w * fade * cos(ph));
          slopeVar += 0.5 * dw.w * dw.w;
        }
        /* 大きいうねりの法線だけ低周波ノイズで補う（まだら防止に弱く） */
        grad += surfGrad(base * 0.16 + flowDir * t * u_surfB.x * 0.10) * 0.20;
      } else {
        /* 従来の値ノイズ4階層（detailWaves=0 の互換経路） */
        grad += surfGrad(base * 0.16 + flowDir * t * u_surfB.x * 0.10) * 0.55;
        grad += surfGrad(rotA * base * 0.42 - flowDir * t * u_surfB.x * 0.16 + flowPerp * t * 0.02) * 0.42;
        grad += surfGrad(rotB * base * 1.05 + flowDir * t * u_surfB.x * 0.28) * 0.30 * (0.35 + 0.65 * fadeDetail);
        grad += surfGrad(base * 2.6 - flowPerp * t * u_surfB.x * 0.45) * 0.18 * fadeFine;
        slopeVar = 0.012;
      }
      for (int i = 0; i < 8; i++) {
        vec4 rp = u_ripples[i]; if (rp.w <= 0.0) continue;
        vec2 dv = v_world.xz - rp.xy; float d = length(dv); float radius = rp.w * (0.25 + rp.z);
        float ring = exp(-pow((d - radius) * 3.0, 2.0)) * (1.0 - rp.z);
        grad += (d > 0.001 ? dv / d : vec2(0.0)) * ring * sin((d - radius) * 18.0 - rp.z * 12.0) * 0.5 * (0.4 + 0.6 * fadeDetail);
      }
      float crest = clamp(length(grad) * 0.9 - 0.55, 0.0, 1.0);
      vec2 slope = u_surfF.x > 0.001 ? grad * 1.35 : grad * u_surfA.z * 0.38;
      float slopeLen = length(slope);
      if (slopeLen > 0.65) slope *= 0.65 / slopeLen; /* 法線が倒れすぎない上限 */
      vec3 Nw = normalize(vec3(Nn.x - slope.x, max(Nn.y, 0.25), Nn.z - slope.y)); // Gerstner法線(Nn)+細部法線
      float cosT = max(dot(Nw, Vv), 0.0);
      float fres = surfFresnel(cosT, 0.0201);
      // 反射の混ぜ具合（waterReflectionWeight と同式）。正面〜中角度では
      // 水の色と水底を残し、夕焼け色が全面を平らに塗らないようにする。
      float reflW = u_surfA.x * clamp(0.05 + 0.95 * pow(1.0 - cosT, 3.0), 0.0, 1.0);
      vec3 R = reflect(-Vv, Nw);
      R.y = abs(R.y) * 0.92 + 0.04; R = normalize(R);
      // 空の反射は彩度を落として上限を付ける（ピンクまだら対策）。
      vec3 skyWarm = surfDesaturate(u_surfColor2, 0.38);
      vec3 skyRef = mix(skyWarm * 0.42, skyWarm * 1.08, pow(clamp(R.y, 0.0, 1.0), 0.65));
      skyRef += sunCol * pow(max(dot(R, sunDir), 0.0), 5.0) * 0.30;
      vec3 refl = skyRef;
      if (u_hasReflect == 1) {
        vec2 distort = Nw.xz * 0.045 * (0.35 + 0.65 * fadeDetail);
        float dLen = length(distort);
        if (dLen > 0.035) distort *= 0.035 / dLen;
        vec2 ruv = clamp(suv + distort, 0.001, 0.999);
        vec3 tex = texture(u_reflectTex, ruv).rgb;
        if (u_surfF.y > 0.001) {
          /* 斜面分散による反射ぼかし（waterReflectionBlurRadius と同式）。
             縦方向へ伸ばすと水面らしい映り込みの崩れになる。 */
          float blurR = u_surfF.y * min(0.02, (0.0015 + sqrt(slopeVar) * 0.028) * (0.55 + min(viewDist / 45.0, 1.0)));
          vec2 bOff = vec2(blurR * 0.55, blurR);
          tex = tex * 0.36
              + texture(u_reflectTex, clamp(ruv + bOff, 0.001, 0.999)).rgb * 0.16
              + texture(u_reflectTex, clamp(ruv - bOff, 0.001, 0.999)).rgb * 0.16
              + texture(u_reflectTex, clamp(ruv + vec2(-bOff.x, bOff.y), 0.001, 0.999)).rgb * 0.16
              + texture(u_reflectTex, clamp(ruv + vec2(bOff.x, -bOff.y), 0.001, 0.999)).rgb * 0.16;
        }
        refl = mix(skyRef, tex * 0.96, 0.88);
      }
      // 水深: シーンデプス（水底の世界座標）から測る。取れない場合は
      // 岸距離プロキシへ戻る（PARTIAL）。u_surfD=(吸収,透明度,岸泡水深,深度有効)
      // u_surfE=(Gerstner強さ,急峻さ,波長,波高)
      float shoreRaw = min(min(v_uv.x, 1.0 - v_uv.x), min(v_uv.y, 1.0 - v_uv.y)) * u_surfC.w;
      float shore = max(shoreRaw + (surfNoise(v_world.xz * 0.30 + 7.3) - 0.5) * max(u_surfB.w, 0.4) * 1.4, 0.0);
      float waterDepth = shore;      // 垂直方向の水深(m)近似
      float rayDepth = shore;        // 視線方向の水中距離(m)近似
      float hasBottom = 0.0;
      if (u_hasSceneDepth == 1 && u_surfD.w > 0.5) {
        float sd = texture(u_sceneDepth, suv).r;
        if (sd < 0.99999) {
          vec3 bottom = sceneWorldAt(suv, sd);
          waterDepth = max(v_world.y - bottom.y, 0.0);
          rayDepth = max(length(bottom - v_world), 0.0);
          hasBottom = 1.0;
        } else {
          waterDepth = u_surfB.z * 4.0; rayDepth = u_surfB.z * 4.0;
        }
      }
      float depthT = 1.0 - exp(-waterDepth / max(u_surfB.z, 0.05));
      // 浅瀬色は設定 shallowColor そのもの（u_waterShallow）。
      // 空色（夕焼け）は体の色に混ぜない。
      vec3 shallow = u_waterShallow;
      vec3 body = mix(shallow, u_surfColor * 0.80, depthT);
      // Beer-Lambert 吸収（waterTransmittance と同式）。赤から消える。
      vec3 transmit = exp(-vec3(0.42, 0.13, 0.07) * rayDepth * u_surfD.x);
      vec3 refr = body;
      if (u_hasSceneColor == 1 && u_surfA.y > 0.001) {
        float refrScale = u_surfA.y * (0.35 + 0.65 * clamp(rayDepth / 2.5, 0.0, 1.0));
        vec2 refrOff = Nw.xz * 0.06 * refrScale;
        float rOffLen = length(refrOff);
        if (rOffLen > 0.04) refrOff *= 0.04 / rOffLen;
        vec2 refrUV = clamp(suv + refrOff, 0.001, 0.999);
        // 屈折先が水面より手前（前景）の画素なら、ずらさない画素へ戻す
        // （前景が水に滲むハローを防ぐ）。
        if (u_hasSceneDepth == 1 && u_surfD.w > 0.5) {
          float rd = texture(u_sceneDepth, refrUV).r;
          if (rd < 0.99999) {
            vec3 rBottom = sceneWorldAt(refrUV, rd);
            if (length(rBottom - u_cam) < viewDist - 0.05) refrUV = suv;
          }
        }
        vec3 sceneCol = vec3(
          texture(u_sceneColor, clamp(refrUV + refrOff * 0.12, 0.001, 0.999)).r,
          texture(u_sceneColor, refrUV).g,
          texture(u_sceneColor, clamp(refrUV - refrOff * 0.12, 0.001, 0.999)).b);
        // 水底は吸収を受けて届く。透明度(clarity)が低いほど体の色が勝つ。
        vec3 bottomCol = sceneCol * transmit;
        float clarityMix = clamp(u_surfD.y * (1.0 - depthT * 0.55), 0.0, 1.0);
        refr = mix(body, bottomCol, clarityMix * clamp(u_surfA.y + 0.25, 0.0, 1.0));
        refr = mix(refr, body, depthT * 0.45);
        // コースティクス。mode: 0=off / 1=pattern（従来の代替模様、既定）/
        // 2=physical（細波の高さ場で屈折→水底平面投影のヤコビアン密度。
        // src/water.js causticsJacobian と同式。平均1で明暗が再配分される）。
        float caDepth = hasBottom > 0.5 ? exp(-waterDepth * 0.55) : (1.0 - depthT);
        float caSun = clamp(sunDir.y * 1.6, 0.0, 1.0); /* 太陽が低いと弱まる */
        if (u_surfG.x > 1.5) {
          /* 高さ・勾配・ヘッセ行列（距離フェードなし。水底の模様なので
             視点距離で消さない）。slope の 1.35 倍は法線と同じ。 */
          float caH = 0.0; vec2 caSlope = vec2(0.0); vec3 caHess = vec3(0.0);
          for (int i = 0; i < 12; i++) {
            if (float(i) >= u_surfG.y) break;
            vec4 dw = u_waterDetail[i];
            float ph = dw.z * dot(dw.xy, v_world.xz) - u_waterDetailParam[i].x * t + u_waterDetailParam[i].y;
            caH += (dw.w / dw.z) * sin(ph);
            caSlope += dw.xy * (dw.w * cos(ph));
            float q = -dw.w * dw.z * sin(ph);
            caHess += vec3(dw.x * dw.x, dw.x * dw.y, dw.y * dw.y) * q;
          }
          caH *= 1.35; caSlope *= 1.35; caHess *= 1.35;
          float eta = 1.0 / max(u_surfG.z, 1.0);
          vec3 caI = -sunDir;
          vec3 caR0 = refract(caI, normalize(vec3(-caSlope.x, 1.0, -caSlope.y)), eta);
          float caDensity = 1.0;
          if (caR0.y < -1e-6 && sunDir.y > 0.0) {
            vec2 g0 = caR0.xz / -caR0.y;
            float eps = 0.001;
            vec2 slX = caSlope + vec2(caHess.x, caHess.y) * eps;
            vec2 slZ = caSlope + vec2(caHess.y, caHess.z) * eps;
            vec3 caRx = refract(caI, normalize(vec3(-slX.x, 1.0, -slX.y)), eta);
            vec3 caRz = refract(caI, normalize(vec3(-slZ.x, 1.0, -slZ.y)), eta);
            if (caRx.y < -1e-6 && caRz.y < -1e-6) {
              float dEff = max(waterDepth, 0.0) + caH;
              vec2 dgx = (caRx.xz / -caRx.y - g0) / eps;
              vec2 dgz = (caRz.xz / -caRz.y - g0) / eps;
              float j00 = 1.0 + caSlope.x * g0.x + dEff * dgx.x;
              float j10 = caSlope.x * g0.y + dEff * dgx.y;
              float j01 = caSlope.y * g0.x + dEff * dgz.x;
              float j11 = 1.0 + caSlope.y * g0.y + dEff * dgz.y;
              float det = j00 * j11 - j01 * j10;
              caDensity = min(1.0 / max(abs(det), 1e-6), 4.0); /* 焦点クランプ */
            }
          }
          /* 透過フレネル分だけ水へ入る。密度-1 の再配分なので暗い筋も出る */
          float caTransmit = 1.0 - surfFresnel(clamp(sunDir.y, 0.0, 1.0), 0.0201);
          refr += surfCol(vec3(0.80, 0.95, 1.0)) * (caDensity - 1.0) * u_surfC.y
            * caDepth * caSun * transmit.g * caTransmit * 0.6;
          refr = max(refr, vec3(0.0));
        } else if (u_surfG.x > 0.5) {
          // 代替模様: 稜線ノイズ3層の干渉（従来どおり）。
          vec2 caP = v_world.xz + slope * 1.4; /* 波の傾きで網目を歪める */
          float ca1 = 1.0 - abs(surfNoise(caP * 1.35 + flowDir * t * 0.22) * 2.0 - 1.0);
          float ca2 = 1.0 - abs(surfNoise(rotA * caP * 1.9 - flowPerp * t * 0.18) * 2.0 - 1.0);
          float ca3 = 1.0 - abs(surfNoise(rotB * caP * 3.1 + flowPerp * t * 0.31) * 2.0 - 1.0);
          float caustic = pow(ca1 * ca2, 3.5) * 0.9 + pow(ca2 * ca3, 5.0) * 0.55;
          refr += surfCol(vec3(0.80, 0.95, 1.0)) * caustic * u_surfC.y * caDepth * caSun * transmit.g * 0.6;
        }
      }
      // 太陽を背に見る波の透け＋浅瀬・波頭の散乱（近似。scatterStrength=0で従来寄り）。
      float backlit = pow(max(dot(normalize(v_world - u_cam), sunDir), 0.0), 3.0);
      refr += shallow * backlit * (1.0 - depthT * 0.6) * (0.10 + 0.18 * crest);
      refr += shallow * u_surfF.z * (0.05 * (1.0 - depthT) + 0.16 * backlit * crest) * clamp(sunDir.y * 1.8, 0.0, 1.0);
      vec3 col = mix(refr, refl, reflW);
      // 太陽の光の道: 鋭いきらめき＋中間の光沢＋広いにじみ（sunGlitterFactor と同式）。
      float rs = max(dot(R, sunDir), 0.0);
      if (u_surfF.x > 0.001) {
        /* GGX太陽反射: 斜面分散が粗さになり、光の道が広がって弱まる
           （waterSunSpecular と同式）。 */
        vec3 Hv = normalize(Vv + sunDir);
        float noH = max(dot(Nw, Hv), 0.0);
        float alpha = clamp(sqrt(slopeVar) * 1.15, 0.025, 0.55);
        float a2 = alpha * alpha;
        float dTerm = noH * noH * (a2 - 1.0) + 1.0;
        float dist = a2 / (3.14159265 * dTerm * dTerm);
        float spec = min(dist * fres * max(sunDir.y, 0.0) / max(4.0 * cosT, 0.08), 8.0);
        col += sunCol * spec * u_surfC.z * 0.55;
      } else {
        float sparkle = 0.55 + 0.45 * surfNoise(v_world.xz * 5.0 + flowDir * t * 1.7);
        float glitter = (pow(rs, 720.0) * 5.0 + pow(rs, 140.0) * 0.85 + pow(rs, 18.0) * 0.10) * sparkle;
        col += sunCol * glitter * u_surfC.z;
      }
      // 岸泡: 水深が浅い所（シーンデプス）×レース模様。深度が無い場合は
      // 岸距離の帯へ戻る。波頭の白波は Gerstner の crest と法線の crest。
      float foamBand;
      if (hasBottom > 0.5) {
        foamBand = pow(clamp(1.0 - waterDepth / max(u_surfD.z, 0.01), 0.0, 1.0), 1.6);
      } else {
        foamBand = u_surfB.w > 0.001 ? pow(clamp(1.0 - shore / u_surfB.w, 0.0, 1.0), 1.6) : 0.0;
      }
      vec2 laceP = v_world.xz + slope * 2.2; /* 傾きで泡の模様を崩す */
      float lace = surfNoise(laceP * 2.2 - flowDir * t * 0.25) * 0.5
                 + surfNoise(laceP * 5.5 + flowPerp * t * 0.4) * 0.32
                 + surfNoise(laceP * 13.0 - flowDir * t * 0.7) * 0.18 * fadeDetail;
      /* 岸へ寄せては返す帯（水深の等高線に沿って動く） */
      float lap = hasBottom > 0.5 ? 0.55 + 0.45 * sin(t * 1.4 - waterDepth * 9.0) : 1.0;
      float foam = foamBand * lap * smoothstep(0.42, 0.82, lace + foamBand * 0.42);
      float crestFoam = crest * 0.18;
${f.GERSTNER ? '      crestFoam += v_crest * 0.55;' : ''}
      foam += crestFoam * smoothstep(0.45, 0.85, lace) * fadeDetail;
      foam = clamp(foam, 0.0, 1.0) * u_surfC.x;
      col = mix(col, surfCol(vec3(0.90, 0.95, 0.98)), foam * 0.88);
      /* 岸際は水深で柔らかく消す（waterShoreFade と同式。交線を隠す） */
      float shoreFade = hasBottom > 0.5 ? smoothstep(0.0, 0.09, waterDepth) : 1.0;
      outColor = vec4(col, clamp((alpha * (0.88 + 0.12 * fres) + foam * 0.25) * mix(0.25, 1.0, shoreFade), 0.0, 1.0));
    } else if (u_surfType == 2) {
      // ガラス: A=(屈折率,厚み,すり,水滴) B=(反射,屈折,色濃さ,0)
      // 見え方は不透明度ではなく、映り込み・切り口の縁・太陽の反射で作る。
      float ior = max(u_surfA.x, 1.0);
      float f0 = pow((ior - 1.0) / (ior + 1.0), 2.0);
      float cosT = max(dot(Nn, Vv), 0.0);
      float fres = surfFresnel(cosT, f0);
      // 水滴（代替）: uv 空間の粒。粒の中だけ屈折を強め、レンズらしくする。
      vec2 uvp = v_uv * vec2(20.0, 15.0);
      float drop = smoothstep(0.68, 0.92, surfNoise(uvp)) * u_surfA.w;
      vec2 grad = surfGrad(uvp) * drop * 0.9
                + surfGrad(v_uv * vec2(60.0, 45.0)) * u_surfA.z * 0.35;
      // 屈折のずれ: 平らな面の正面ではほぼ 0、水滴・すり・斜めの縁で曲がる。
      float refrAmt = (ior - 1.0) * max(u_surfA.y, 0.02) * u_surfB.y;
      vec2 off = grad * 0.05 * refrAmt * 2.0 + Nn.xy * refrAmt * 0.03 * pow(1.0 - cosT, 2.0);
      float offLen = length(off);
      if (offLen > 0.045) off *= 0.045 / offLen;
      vec3 refr = u_surfColor;
      if (u_hasSceneColor == 1) {
        vec2 buv = clamp(suv + off, 0.001, 0.999);
        float br = u_surfA.z * 0.02;
        vec3 acc = texture(u_sceneColor, buv).rgb * 0.25;
        acc += texture(u_sceneColor, buv + vec2(br, 0.0)).rgb * 0.125;
        acc += texture(u_sceneColor, buv - vec2(br, 0.0)).rgb * 0.125;
        acc += texture(u_sceneColor, buv + vec2(0.0, br)).rgb * 0.125;
        acc += texture(u_sceneColor, buv - vec2(0.0, br)).rgb * 0.125;
        acc += texture(u_sceneColor, buv + vec2(br, br)).rgb * 0.0625;
        acc += texture(u_sceneColor, buv - vec2(br, br)).rgb * 0.0625;
        acc += texture(u_sceneColor, buv + vec2(br, -br)).rgb * 0.0625;
        acc += texture(u_sceneColor, buv - vec2(br, -br)).rgb * 0.0625;
        refr = acc;
        // 色収差（すりが弱いときだけ縁に色のずれを出す）。
        float caAmt = (1.0 - u_surfA.z) * 0.35;
        refr.r = mix(refr.r, texture(u_sceneColor, clamp(buv + off * 0.25, 0.001, 0.999)).r, caAmt);
        refr.b = mix(refr.b, texture(u_sceneColor, clamp(buv - off * 0.25, 0.001, 0.999)).b, caAmt);
        refr = mix(refr, surfCol(vec3(0.90, 0.95, 0.97)), u_surfA.z * 0.32);
      }
      // Beer-Lambert 風の色吸収（glassTintFactor と同式）。厚いほど色ガラス。
      float k = u_surfB.z * min(2.4, u_surfA.y * 3.0);
      vec3 tintF = exp(-(vec3(1.0) - u_surfColor) * k);
      // 映り込みは解析的な空環境＋太陽。平面反射テクスチャは水面/鏡の平面用
      // なのでガラスでは使わない（平面が違うと映り込みが嘘になる）。
      vec3 Ng = normalize(Nn + vec3(grad.x, grad.y, 0.0) * 0.55);
      vec3 R = reflect(-Vv, Ng);
      vec3 env = mix(surfCol(vec3(0.32, 0.42, 0.48)), u_surfColor2 * 1.15, pow(clamp(R.y * 0.5 + 0.5, 0.0, 1.0), 1.4));
      float rs = max(dot(R, sunDir), 0.0);
      env += sunCol * pow(rs, mix(340.0, 36.0, u_surfA.z)) * mix(2.2, 0.5, u_surfA.z);
      env += surfCol(vec3(1.0)) * pow(rs, 8.0) * 0.10;
${f.PROBE ? `      for (int pi = 0; pi < 2; pi++) { if (pi >= u_probeCount) break; float pw = probeWeight(pi); if (pw <= 0.001) continue; vec3 pEnv = probeSample(pi, probeDir(pi, R), mix(0.04, 0.65, u_surfA.z) * (u_probeParam[pi].y - 1.0)) * u_probeParam[pi].x; env = mix(env, pEnv + sunCol * pow(rs, mix(340.0, 36.0, u_surfA.z)) * mix(1.2, 0.3, u_surfA.z), pw); }
` : ''}
      // 反射の混ぜ具合（glassReflectionWeight と同式）。
      float reflW = u_surfB.x * clamp(fres * 3.2, 0.04, 1.0);
      vec3 col = mix(refr * tintF, env, reflW);
      // 切り口の縁（panelEdgeFactor と同式、幅0.04）。板ガラス前提。
      float edgeD = min(min(v_uv.x, 1.0 - v_uv.x), min(v_uv.y, 1.0 - v_uv.y));
      float rimT = clamp(1.0 - edgeD / 0.04, 0.0, 1.0);
      float rim = rimT * rimT;
      col += rim * mix(u_surfColor, surfCol(vec3(0.85, 0.97, 1.0)), 0.55) * 0.45;
      col += drop * (0.10 + 0.25 * pow(rs, 24.0));
      outColor = vec4(col, clamp(alpha * 0.62 + fres * 0.55 + rim * 0.42 + drop * 0.28 + u_surfA.z * 0.22, 0.06, 0.97));
    } else if (u_surfType == 3) {
      // 鏡: A=(強さ,0,0,0)。金属鏡の反射率は角度によらず高いので、
      // フレネルで暗くしない。反射テクスチャが無い/暗い場合も解析環境で
      // 黒い板にならないようにする。
      vec3 R = reflect(-Vv, Nn);
      vec3 env = mix(surfCol(vec3(0.30, 0.38, 0.44)), u_surfColor2 * 1.2, pow(clamp(R.y * 0.5 + 0.5, 0.0, 1.0), 1.3));
      env += sunCol * pow(max(dot(R, sunDir), 0.0), 260.0) * 1.6;
      vec3 refl = env;
      if (u_hasReflect == 1) {
        vec3 tex = texture(u_reflectTex, clamp(suv, 0.001, 0.999)).rgb;
        refl = mix(env, tex, 0.94) * 1.04 + surfCol(vec3(0.012, 0.016, 0.020));
      }
      float fres = surfFresnel(max(dot(Nn, Vv), 0.0), 0.04);
      vec3 mcol = refl * u_surfColor * (0.92 + 0.16 * fres);
      // 面取りの縁（mirrorEdgeFactor と同式、幅0.025）＋内側の影線。
      float edgeD = min(min(v_uv.x, 1.0 - v_uv.x), min(v_uv.y, 1.0 - v_uv.y));
      float rimT = clamp(1.0 - edgeD / 0.025, 0.0, 1.0);
      float rim = rimT * rimT;
      float innerLine = (1.0 - smoothstep(0.028, 0.045, edgeD)) * smoothstep(0.012, 0.028, edgeD);
      mcol = mix(mcol, surfCol(vec3(0.78, 0.86, 0.92)), rim * 0.55);
      mcol *= 1.0 - innerLine * 0.18;
      outColor = vec4(mix(u_surfColor * 0.30, mcol, clamp(u_surfA.x, 0.0, 1.0)), alpha);
    }
  }` : ''}
${f.FOG ? '  { float dist=length(v_world-u_cam); float linearFog=clamp((u_fogRange.y-dist)/max(0.001,u_fogRange.y-u_fogRange.x),0.0,1.0); float avgHeight=(v_world.y+u_cam.y)*0.5; float heightDensity=u_fogDensity*exp(clamp(-u_fogHeightFalloff*(avgHeight-u_fogBaseHeight),-20.0,20.0)); float expFog=exp(-heightDensity*dist); float fog=min(linearFog,expFog); outColor.rgb=mix(u_fogColor,outColor.rgb,fog); }' : ''}
${f.SSR_GBUFFER ? `  { vec3 gn = normalize(v_normal); if (!gl_FrontFacing) gn = -gn;
    float gr = u_ssrParams.y;${f.PBRMAPS ? ' gr *= texture(u_roughnessMap, ' + uvE + ').g;' : ''}
    outGBuffer = vec4(octEncode(gn), clamp(gr, 0.0, 1.0), clamp(u_ssrParams.x, 0.0, 1.0)); }` : ''}
}`;
}
