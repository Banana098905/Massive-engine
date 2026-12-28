/* GLSL ES 3.00 シェーダ生成。プログラムは defines の組み合わせごとに遅延生成される。 */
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
${f.DEPTH_ONLY ? '' : 'out vec3 v_normal; out vec3 v_world; out vec2 v_uv; out vec3 v_color;' + (f.TANGENT ? ' out vec4 v_tangent;' : '')}
void main(){
  vec3 lp = a_position;
${f.MORPH ? `  { vec4 w0 = u_model * vec4(lp, 1.0); float mt = smoothstep(u_morph.x, u_morph.y, length(w0.xz - u_morphCam.xz)); lp.y += a_morph * mt; }` : ''}
  vec3 ln = a_normal;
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
  gl_Position = u_viewProj * wp;
${f.DEPTH_ONLY ? '' : `  v_world = wp.xyz;
  v_normal = wn;
  v_uv = a_uv;
  v_color = ${f.INSTANCED ? (f.VCOLOR ? 'a_icolor.rgb * a_color' : 'a_icolor.rgb') : (f.VCOLOR ? 'a_color' : 'vec3(1.0)')};
${f.TANGENT ? `  v_tangent = vec4(${f.INSTANCED ? 'mat3(u_model) * (mat3(im) * a_tangent.xyz)' : 'u_normalMat * a_tangent.xyz'}, a_tangent.w);` : ''}`}
${f.SHADOW_RECV && !f.CSM ? '  v_shadow = u_shadowMat * vec4(wp.xyz + normalize(wn) * u_normalBias, 1.0);' : ''}
}`;
}

export function fragmentSource(f) {
  if (f.DEPTH_ONLY) return `#version 300 es
precision highp float;
out vec4 outColor;
void main(){ outColor = vec4(1.0); }`;
  return `#version 300 es
${f.TANGENT ? '#define USE_TANGENT' : ''}
precision highp float;
precision highp sampler2DShadow;
in vec3 v_normal; in vec3 v_world; in vec2 v_uv; in vec3 v_color;
${f.TANGENT ? 'in vec4 v_tangent;' : ''}
out vec4 outColor;
uniform vec3 u_color; uniform float u_opacity; uniform vec3 u_emissive;
uniform float u_specular; uniform float u_shininess; uniform float u_alphaTest;
${f.SURFACE ? `uniform float u_timeF; uniform int u_surfType; uniform vec4 u_surfA; uniform vec4 u_surfB; uniform vec4 u_surfC;
uniform vec3 u_surfColor; uniform vec3 u_surfColor2; uniform vec2 u_screenSize;
uniform sampler2D u_sceneColor; uniform sampler2D u_reflectTex; uniform int u_hasSceneColor; uniform int u_hasReflect;
uniform vec4 u_ripples[8];
float surfHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float surfNoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(surfHash(i), surfHash(i + vec2(1,0)), f.x), mix(surfHash(i + vec2(0,1)), surfHash(i + vec2(1,1)), f.x), f.y); }` : ''}
uniform vec3 u_ambient; uniform vec3 u_cam;
${f.FOG ? 'uniform vec3 u_fogColor; uniform vec2 u_fogRange; uniform float u_fogDensity; uniform float u_fogHeightFalloff; uniform float u_fogBaseHeight;' : ''}
${f.FADE ? `uniform float u_fade; uniform float u_fadeOut;
float bayer4(vec2 p){ ivec2 q = ivec2(mod(p, 4.0)); int i = q.x + q.y * 4; float m[16] = float[16](0.0,8.0,2.0,10.0, 12.0,4.0,14.0,6.0, 3.0,11.0,1.0,9.0, 15.0,7.0,13.0,5.0); return (m[i] + 0.5) / 16.0; }` : ''}
uniform int u_numDir; uniform vec3 u_dirDir[${MAX_DIR}]; uniform vec3 u_dirColor[${MAX_DIR}];
uniform int u_numPoint; uniform vec3 u_pointPos[${MAX_POINT}]; uniform vec4 u_pointColor[${MAX_POINT}];
${f.SPOT ? `uniform int u_numSpot; uniform vec4 u_spotPos[${MAX_SPOT}]; uniform vec4 u_spotDir[${MAX_SPOT}]; uniform vec4 u_spotColor[${MAX_SPOT}]; uniform vec4 u_spotParam[${MAX_SPOT}];` : ''}
${f.LSHADOW ? `precision highp sampler2DShadow;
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
int cubeFace(vec3 d){ vec3 a = abs(d); if (a.x >= a.y && a.x >= a.z) return d.x > 0.0 ? 0 : 1; if (a.y >= a.z) return d.y > 0.0 ? 2 : 3; return d.z > 0.0 ? 4 : 5; }` : ''}
${f.SUNDISC ? 'uniform vec3 u_sunDir; uniform vec3 u_sunTint; uniform vec4 u_sunParam;' : ''}
${f.MAP ? 'uniform sampler2D u_map;' : ''}
${f.NORMALMAP ? 'uniform sampler2D u_normalMap; uniform float u_normalScale;' : ''}
${f.PBR ? 'uniform float u_metallic; uniform float u_roughness; const float PI = 3.14159265359;' : ''}
${f.SHADOW_RECV && f.CSM ? `precision highp sampler2DArrayShadow;
uniform sampler2DArrayShadow u_shadowMap; uniform mat4 u_shadowMats[4]; uniform vec4 u_cascadeSplits; uniform vec4 u_cascadeScale; uniform vec4 u_cascadeDepth; uniform int u_numCascades; uniform float u_shadowTexel; uniform float u_shadowBias; uniform float u_normalBias; uniform float u_shadowSoft; uniform float u_shadowDark;
float cascadeShadow(vec3 N, int ci){
  float sc0 = u_cascadeScale[ci];
  vec4 sp = u_shadowMats[ci] * vec4(v_world + N * u_normalBias * sc0 * max(1.0, u_shadowSoft), 1.0); vec3 sc = sp.xyz / sp.w;
  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z > 1.0) return 1.0;
${pcf('texture(u_shadowMap, vec4(sc.xy + o, float(ci), sc.z - u_shadowBias * u_cascadeDepth[ci]))')}
  return s;
}
float shadowFactor(vec3 N){
  float dist = length(v_world - u_cam); int ci = u_numCascades - 1;
  for (int i = 0; i < 4; i++) { if (i >= u_numCascades - 1) break; if (dist < u_cascadeSplits[i]) { ci = i; break; } }
  float far = u_cascadeSplits[u_numCascades - 1]; if (dist >= far) return 1.0;
  float v = cascadeShadow(N, ci);
  if (ci < u_numCascades - 1) { float edge = u_cascadeSplits[ci]; float b = smoothstep(edge * 0.85, edge, dist); if (b > 0.0) v = mix(v, cascadeShadow(N, ci + 1), b); }
  v = mix(v, 1.0, smoothstep(far * 0.88, far, dist));
  return mix(1.0, v, u_shadowDark);
}` : ''}
${f.SHADOW_RECV && !f.CSM ? `uniform sampler2DShadow u_shadowMap; uniform float u_shadowTexel; uniform float u_shadowBias; uniform float u_shadowSoft; uniform float u_shadowDark; in vec4 v_shadow;
float shadowFactor(){
  vec3 sc = v_shadow.xyz / v_shadow.w;
  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z > 1.0) return 1.0;
${pcf('texture(u_shadowMap, vec3(sc.xy + o, sc.z - u_shadowBias))')}
  return mix(1.0, s, u_shadowDark);
}` : ''}
${f.NORMALMAP ? `
// 接線空間へ変換（TANGENT 属性があればそれ、無ければ画面微分から cotangent frame）
vec3 perturbNormal(vec3 N) {
  vec3 nm = texture(u_normalMap, v_uv).xyz * 2.0 - 1.0;
  nm.xy *= u_normalScale;
  if (length(nm) < 1e-4) return N;
  vec3 T, B;
#ifdef USE_TANGENT
  T = normalize(v_tangent.xyz - N * dot(N, v_tangent.xyz));
  B = cross(N, T) * v_tangent.w;
#else
  vec3 dp1 = dFdx(v_world), dp2 = dFdy(v_world);
  vec2 duv1 = dFdx(v_uv), duv2 = dFdy(v_uv);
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
vec3 F_Schlick(vec3 f0, float u) { return f0 + (vec3(1.0) - f0) * pow(1.0 - u, 5.0); }
vec3 pbrLight(vec3 N, vec3 V, vec3 L, vec3 radiance, vec3 f0, vec3 diffCol, float a) {
  vec3 H = normalize(V + L);
  float NoL = max(dot(N, L), 0.0), NoV = max(dot(N, V), 1e-4), NoH = max(dot(N, H), 0.0), VoH = max(dot(V, H), 0.0);
  vec3 F = F_Schlick(f0, VoH);
  vec3 spec = D_GGX(NoH, a) * V_SmithGGXCorrelated(NoV, NoL, a) * F;
  vec3 diff = diffCol / PI * (vec3(1.0) - F);
  return (diff + spec) * radiance * NoL;
}` : ''}
${f.IBL ? `
uniform sampler2D u_envMap; uniform vec3 u_envSh[9]; uniform float u_envIntensity; uniform float u_envMipCount;
vec3 shEval(vec3 n) {
  return u_envSh[0] * 0.282095
    + u_envSh[1] * (0.488603 * n.y) + u_envSh[2] * (0.488603 * n.z) + u_envSh[3] * (0.488603 * n.x)
    + u_envSh[4] * (1.092548 * n.x * n.y) + u_envSh[5] * (1.092548 * n.y * n.z) + u_envSh[6] * (0.315392 * (3.0 * n.z * n.z - 1.0))
    + u_envSh[7] * (1.092548 * n.x * n.z) + u_envSh[8] * (0.546274 * (n.x * n.x - n.y * n.y));
}
vec2 envUV(vec3 d) { return vec2(atan(d.z, d.x) / 6.2831853 + 0.5, 1.0 - acos(clamp(d.y, -1.0, 1.0)) / 3.1415927); }
vec3 envSample(vec3 d, float lod) { vec4 t = textureLod(u_envMap, envUV(d), lod); return t.rgb * (255.0 / 256.0) * exp2(t.a * 255.0 - 128.0); }
vec3 envBRDF(vec3 f0, float rough, float NoV) {
  const vec4 c0 = vec4(-1.0, -0.0275, -0.572, 0.022);
  const vec4 c1 = vec4(1.0, 0.0425, 1.04, -0.04);
  vec4 r = rough * c0 + c1;
  float a004 = min(r.x * r.x, exp2(-9.28 * NoV)) * r.x + r.y;
  vec2 AB = vec2(-1.04, 1.04) * a004 + r.zw;
  return f0 * AB.x + AB.y;
}` : ''}
void main(){
  vec4 base = vec4(u_color * v_color, 1.0);
${f.MAP ? '  base *= texture(u_map, v_uv);' : ''}
${f.FADE ? '  { float th = bayer4(gl_FragCoord.xy); if (u_fadeOut > 0.5 ? (th < u_fade) : (th >= u_fade)) discard; }' : ''}
  float alpha = u_opacity * base.a;
${f.ALPHATEST ? '  if (alpha < u_alphaTest) discard;' : ''}
${f.SUNDISC ? `  { vec3 vd = normalize(v_world - u_cam); float ang = acos(clamp(dot(vd, u_sunDir), -1.0, 1.0)); float above = smoothstep(-0.008, 0.008, vd.y) * u_sunParam.w;
    float disc = 1.0 - smoothstep(u_sunParam.x * 0.92, u_sunParam.x * 1.08, ang);
    float halo = exp(-ang * ang / 0.0045) * 0.55 + exp(-ang * ang / 0.09) * 0.22;
    base.rgb += u_sunTint * above * (disc * u_sunParam.z + halo * u_sunParam.y); }` : ''}
${f.UNLIT ? '  outColor = vec4(base.rgb + u_emissive, alpha);' : `  vec3 N = normalize(v_normal);
  if (!gl_FrontFacing) N = -N;
${f.NORMALMAP ? '  N = perturbNormal(N);' : ''}
  vec3 V = normalize(u_cam - v_world);
${f.PBR ? `  float a = max(0.04, u_roughness * u_roughness);
  vec3 F0 = mix(vec3(0.04), base.rgb, u_metallic);
  vec3 diffCol = base.rgb * (1.0 - u_metallic);
  vec3 Lo = vec3(0.0);` : ''}
  vec3 light = u_ambient; vec3 spec = vec3(0.0);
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
${f.LSHADOW ? `    if (u_pointShadow[i] >= 0.0 && att > 0.0) { vec3 P = v_world + N * (dist * 3.0 / u_localTile); att *= localShadow(int(u_pointShadow[i]) + cubeFace(P - u_pointPos[i]), P, 0.0006); }` : ''}
${f.PBR ? '    Lo += pbrLight(N, V, L, u_pointColor[i].rgb * att, F0, diffCol, a);' : `    light += u_pointColor[i].rgb * nl * att;
    if (nl > 0.0) spec += u_pointColor[i].rgb * att * pow(max(dot(N, normalize(L + V)), 0.0), u_shininess);`}
  }
${f.SPOT ? `  for (int i = 0; i < ${MAX_SPOT}; i++) {
    if (i >= u_numSpot) break;
    vec3 d = u_spotPos[i].xyz - v_world; float dist = length(d); vec3 L = d / max(dist, 1e-4);
    float w = clamp(1.0 - (dist * dist) / (u_spotColor[i].w * u_spotColor[i].w), 0.0, 1.0);
    float att = w * w * smoothstep(u_spotDir[i].w, u_spotParam[i].x, dot(-L, u_spotDir[i].xyz)); float nl = max(dot(N, L), 0.0);
${f.LSHADOW ? `    if (u_spotParam[i].y >= 0.0 && att > 0.0) att *= localShadow(int(u_spotParam[i].y), v_world + N * (dist * 2.0 / u_localTile), u_spotParam[i].z);` : ''}
${f.PBR ? '    Lo += pbrLight(N, V, L, u_spotColor[i].rgb * att, F0, diffCol, a);' : `    light += u_spotColor[i].rgb * nl * att;
    if (nl > 0.0) spec += u_spotColor[i].rgb * att * pow(max(dot(N, normalize(L + V)), 0.0), u_shininess);`}
  }` : ''}
${f.IBL ? '  { vec3 irr = max(shEval(N), vec3(0.0)) * u_envIntensity; Lo += diffCol / PI * irr; vec3 R = reflect(-V, N); vec3 pre = envSample(R, u_roughness * (u_envMipCount - 1.0)) * u_envIntensity; Lo += pre * envBRDF(F0, u_roughness, max(dot(N, V), 1e-4)); }' : ''}
${f.PBR ? (f.IBL ? '  outColor = vec4(Lo + base.rgb * u_ambient + u_emissive, alpha);' : `  { vec3 R = reflect(-V, N);
    vec3 sunD = u_numDir > 0 ? normalize(u_dirDir[0]) : normalize(vec3(0.4, 0.8, 0.3));
    vec3 sunC = u_numDir > 0 ? u_dirColor[0] : vec3(0.0);
    float horizon = clamp(R.y * 0.5 + 0.5, 0.0, 1.0);
    vec3 skyEnv = mix(u_ambient * 0.55, u_ambient * 1.9 + sunC * 0.35, pow(horizon, 1.6));
    skyEnv += sunC * pow(max(dot(R, sunD), 0.0), 24.0) * 0.9;
    skyEnv = mix(skyEnv, u_ambient * 1.1, clamp(u_roughness, 0.0, 1.0) * 0.75);
    float envF = pow(1.0 - max(dot(N, V), 0.0), 5.0);
    vec3 envCol = skyEnv * (F0 + (vec3(1.0) - F0) * envF) * (0.35 + 0.65 * u_metallic + 0.25 * (1.0 - u_roughness));
    outColor = vec4(Lo + envCol + base.rgb * u_ambient * (1.0 - u_metallic * 0.7) + u_emissive, alpha); }`) : '  outColor = vec4(base.rgb * light + spec * u_specular + u_emissive, alpha);'}`}
${f.SURFACE ? `  {
    vec3 Vv = normalize(u_cam - v_world);
    vec3 Nn = normalize(v_normal); if (!gl_FrontFacing) Nn = -Nn;
    vec2 suv = gl_FragCoord.xy / max(u_screenSize, vec2(1.0));
    vec3 sunDir = u_numDir > 0 ? normalize(u_dirDir[0]) : normalize(vec3(0.4, 0.8, 0.3));
    vec3 sunCol = u_numDir > 0 ? u_dirColor[0] : vec3(1.0, 0.9, 0.75);
    if (u_surfType == 1) {
      // 水: u_surfA=(反射,屈折,法線強さ,法線細かさ) B=(流れ速さ,向きrad,深さ距離,泡幅) C=(泡強さ,コースティクス代替,太陽きらめき,サイズ)
      vec2 flow = vec2(cos(u_surfB.y), sin(u_surfB.y)) * u_timeF * u_surfB.x;
      vec2 p1 = v_world.xz * (0.55 * u_surfA.w) + flow;
      vec2 p2 = v_world.xz * (1.7 * u_surfA.w) - flow * 1.6;
      float e = 0.35;
      float h0 = surfNoise(p1) + 0.55 * surfNoise(p2);
      float hx = surfNoise(p1 + vec2(e,0)) + 0.55 * surfNoise(p2 + vec2(e,0));
      float hz = surfNoise(p1 + vec2(0,e)) + 0.55 * surfNoise(p2 + vec2(0,e));
      vec2 grad = vec2(hx - h0, hz - h0) / e;
      for (int i = 0; i < 8; i++) {
        vec4 rp = u_ripples[i]; if (rp.w <= 0.0) continue;
        vec2 dv = v_world.xz - rp.xy; float d = length(dv); float radius = rp.w * (0.25 + rp.z);
        float ring = exp(-pow((d - radius) * 3.0, 2.0)) * (1.0 - rp.z);
        grad += (d > 0.001 ? dv / d : vec2(0.0)) * ring * sin((d - radius) * 18.0 - rp.z * 12.0) * 0.6;
      }
      { vec2 p3 = v_world.xz * (4.6 * u_surfA.w) + flow * 2.7; float e3 = 0.18;
        grad += vec2(surfNoise(p3 + vec2(e3,0)) - surfNoise(p3), surfNoise(p3 + vec2(0,e3)) - surfNoise(p3)) / e3 * 0.45; }
      vec3 Nw = normalize(vec3(-grad.x * u_surfA.z * 0.85, 1.0, -grad.y * u_surfA.z * 0.85));
      float fres = 0.02 + 0.98 * pow(1.0 - max(dot(Nw, Vv), 0.0), 5.0);
      vec3 R = reflect(-Vv, Nw);
      vec3 skyRef = mix(u_surfColor2 * 0.45, u_surfColor2 * 1.25, clamp(R.y * 0.5 + 0.5, 0.0, 1.0));
      vec3 refl = skyRef;
      if (u_hasReflect == 1) refl = texture(u_reflectTex, clamp(suv + grad * 0.02 * u_surfA.z, 0.001, 0.999)).rgb * 1.12;
      float shore = min(min(v_uv.x, 1.0 - v_uv.x), min(v_uv.y, 1.0 - v_uv.y)) * u_surfC.w;
      float depthT = 1.0 - exp(-shore / max(u_surfB.z, 0.05));
      vec3 body = mix(mix(u_surfColor2, u_surfColor, 0.55), u_surfColor * 0.72, depthT);
      vec3 refr = body;
      if (u_hasSceneColor == 1) {
        vec3 sceneCol = texture(u_sceneColor, clamp(suv + grad * 0.03 * u_surfA.y, 0.001, 0.999)).rgb;
        float ca = pow(clamp(0.5 + (sin(v_world.x * 2.1 + u_timeF * 1.3) + sin(v_world.z * 1.7 - u_timeF * 1.1) + sin((v_world.x + v_world.z) * 1.3 + u_timeF * 0.7)) / 6.0, 0.0, 1.0), 3.0);
        refr = mix(sceneCol, body, 0.35 + 0.45 * depthT) + ca * u_surfC.y * 0.35;
      }
      float spec = pow(max(dot(R, sunDir), 0.0), 180.0) * 3.2 + pow(max(dot(R, sunDir), 0.0), 24.0) * 0.55;
      vec3 col = mix(refr, refl, clamp(0.18 + fres * 1.7, 0.0, 1.0) * u_surfA.x);
      col += sunCol * spec * u_surfC.z * u_surfA.x;
      float foamBand = u_surfB.w > 0.001 ? clamp(1.0 - shore / u_surfB.w, 0.0, 1.0) : 0.0;
      float foamTex = smoothstep(0.35, 0.85, surfNoise(v_world.xz * 3.0 + u_timeF * 0.35) + foamBand * 0.55);
      col = mix(col, vec3(0.97), foamBand * foamTex * u_surfC.x);
      outColor = vec4(col, clamp(alpha + fres * 0.25, 0.0, 1.0));
    } else if (u_surfType == 2) {
      // ガラス: A=(屈折率,厚み,すり,水滴) B=(反射,屈折,色濃さ,0)
      vec2 dp = v_world.xy * 14.0 + v_world.zx * 9.0;
      float drop = smoothstep(0.72, 0.95, surfNoise(dp)) * u_surfA.w;
      vec2 grad = vec2(surfNoise(dp + vec2(0.4,0)) - surfNoise(dp), surfNoise(dp + vec2(0,0.4)) - surfNoise(dp)) * (0.25 + drop * 2.2);
      vec2 off = (grad * 2.6 + vec2(0.35, 0.12)) * (u_surfA.x - 1.0) * max(u_surfA.y, 0.06) * u_surfB.y * 0.55;
      vec3 refr = u_surfColor;
      if (u_hasSceneColor == 1) {
        vec2 buv = clamp(suv + off, 0.001, 0.999);
        float br = u_surfA.z * 0.012;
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
      }
      float k = u_surfB.z * min(4.0, u_surfA.y * 8.0);
      vec3 tintF = exp(-(vec3(1.0) - u_surfColor) * k);
      float fres = 0.04 + 0.96 * pow(1.0 - max(dot(Nn, Vv), 0.0), 5.0);
      vec3 R = reflect(-Vv, normalize(Nn + vec3(grad.x, grad.y, 0.0) * 0.35));
      vec3 refl = mix(u_surfColor2 * 0.7, u_surfColor2, clamp(R.y * 0.5 + 0.5, 0.0, 1.0));
      if (u_hasReflect == 1) refl = texture(u_reflectTex, clamp(suv + grad * 0.01, 0.001, 0.999)).rgb;
      float spec = pow(max(dot(R, sunDir), 0.0), 300.0) * 1.8;
      float edge = pow(1.0 - abs(dot(Nn, Vv)), 2.0);
      float sheen = smoothstep(0.75, 1.0, sin((v_world.x + v_world.y) * 1.4)) * 0.10;
      vec3 col = mix(refr * tintF, refl, clamp(0.10 + fres * 1.6, 0.0, 1.0) * u_surfB.x) + sunCol * spec * u_surfB.x + edge * vec3(0.55, 0.75, 0.85) * 0.55 + sheen;
      col += drop * 0.18;
      outColor = vec4(col, clamp(alpha + 0.18 + fres * 0.5 + drop * 0.2, 0.0, 1.0));
    } else if (u_surfType == 3) {
      // 鏡: A=(強さ,0,0,0)
      vec3 refl = u_surfColor2;
      if (u_hasReflect == 1) refl = texture(u_reflectTex, clamp(suv, 0.001, 0.999)).rgb;
      else { vec3 R = reflect(-Vv, Nn); refl = mix(u_surfColor2 * 0.65, u_surfColor2, clamp(R.y * 0.5 + 0.5, 0.0, 1.0)); }
      float mfres = 0.03 + 0.97 * pow(1.0 - max(dot(Nn, Vv), 0.0), 5.0);
      vec3 mcol = refl * u_surfColor * 1.18 + mfres * vec3(0.10, 0.13, 0.16);
      outColor = vec4(mix(u_surfColor, mcol, u_surfA.x), alpha);
    }
  }` : ''}
${f.FOG ? '  { float dist=length(v_world-u_cam); float linearFog=clamp((u_fogRange.y-dist)/max(0.001,u_fogRange.y-u_fogRange.x),0.0,1.0); float avgHeight=(v_world.y+u_cam.y)*0.5; float heightDensity=u_fogDensity*exp(clamp(-u_fogHeightFalloff*(avgHeight-u_fogBaseHeight),-20.0,20.0)); float expFog=exp(-heightDensity*dist); float fog=min(linearFog,expFog); outColor.rgb=mix(u_fogColor,outColor.rgb,fog); }' : ''}
}`;
}
