import { mat4, vec3, Frustum } from './math.js';
import { MassiveEngineError, now } from './util.js';
import { vertexSource, fragmentSource, MAX_DIR, MAX_POINT, MAX_SPOT, MAX_SHADOW_POINT, MAX_SHADOW_SPOT, LOCAL_TILES } from './shaders.js';
import { RendererBackend } from './render/interface.js';
import { sortTransparent, reflectionMatrix, reflectionPlaneForMesh, obliqueClipProjection } from './transparent.js';
import { parseColor } from './util.js';
import { EnvironmentMap, deriveAnalyticEnvironment, analyticEnvironmentKey, halfToFloat } from './ibl.js';
import { selectReflectionProbes } from './reflection-probe.js';
import { gerstnerWaves, waterDetailWaves, causticsWaveCountForResolution, CAUSTICS_IOR } from './water.js';
import { normalizeColorSpace, srgbToLinearRGB, SRGB_ENCODE_GLSL } from './color-space.js';
import { normalizeAntialiasSettings, normalizeDepthOfFieldSettings, normalizeMotionBlurSettings, normalizeVignetteSettings, normalizeColorGradeSettings, normalizeBloomFinishSettings, resolveColorGrade } from './camera-finish.js';
import { normalizeSsrSettings } from './ssr.js';
import { resolvePcssSettings } from './pcss.js';
import { normalizeTaaSettings, taaJitter, jitteredViewProjection } from './taa.js';
import { normalizeVolumetricSettings } from './volumetric.js';
import { normalizeAoSettings, normalizeDynamicGiSettings, dynamicGiChangeMagnitude, dynamicGiScoreForChange, selectDynamicGiRecaptures } from './gi.js';
import { capPostEffectSettings, normalizeQualitySettings } from './quality.js';
import { normalizeAnisotropySettings, isIdentityUvTransform } from './anisotropy.js';
import { VELOCITY_ENCODE_MAX } from './velocity.js';
import { normalizeWindSettings } from './vegetation.js';

const WRAP = g => ({ repeat: g.REPEAT, clamp: g.CLAMP_TO_EDGE, mirror: g.MIRRORED_REPEAT });
/** シェーダフラグの固定順序。プログラムキーを文字列生成せずビットマスク（数値）にする。 */
export const PROGRAM_FLAG_ORDER = Object.freeze([
  'DEPTH_ONLY', 'INSTANCED', 'MAP', 'VCOLOR', 'UNLIT', 'ALPHATEST', 'SHADOW_RECV', 'CSM',
  'MORPH', 'FADE', 'FOG', 'PBR', 'NORMALMAP', 'TANGENT', 'ANISO', 'UVTRANSFORM', 'IBL',
  'ENV_CUBE', 'PROBE_CUBE', 'BRDFLUT', 'PROBE', 'PBRMAPS', 'SURFACE', 'GERSTNER', 'SPOT',
  'LSHADOW', 'SUNDISC', 'PHYSKY', 'SSR_GBUFFER', 'AO_INDIRECT', 'PCSS', 'LOCAL_PCSS',
  'WIND', 'LINEAR', 'MAP_SRGB', 'EMISSIVE_SRGB'
]);
const PROGRAM_FLAG_BIT = new Map(PROGRAM_FLAG_ORDER.map((name, i) => [name, 2 ** i]));
/** フラグ集合 → 数値キー。未知フラグが立っていたら null（呼び出し側で文字列キーへ）。 */
export function programFlagMask(flags) {
  let mask = 0;
  for (const k of Object.keys(flags)) {
    if (!flags[k]) continue;
    const bit = PROGRAM_FLAG_BIT.get(k);
    if (bit === undefined) return null;
    mask += bit;
  }
  return mask;
}
const _f32 = new Float32Array(16), _n9 = new Float32Array(9);
const _bmin = new Float64Array(3), _bmax = new Float64Array(3);
const _lv = mat4.create(), _lp = mat4.create(), _lvp = mat4.create(), _sm = mat4.create();
const _bias = new Float64Array([0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0.5, 0, 0.5, 0.5, 0.5, 1]);

export class WebGL2Renderer extends RendererBackend {
  constructor(canvas, opts = {}) {
    super();
    this.canvas = canvas; this.opts = opts;
    const gl = canvas.getContext('webgl2', { antialias: opts.antialias !== false, alpha: false, powerPreference: opts.powerPreference || 'high-performance', stencil: false, preserveDrawingBuffer: !!opts.preserveDrawingBuffer });
    if (!gl) throw new MassiveEngineError('WebGL 2 を利用できません（ブラウザ/端末が非対応、またはキャンバスが別コンテキストで使用済み）。', 'E_WEBGL2_UNAVAILABLE');
    this.gl = gl; this.disposed = false; this.lost = false;
    this._resources = new Set(); this.frustum = new Frustum(); this._lists = { lights: [], meshes: [], instanced: [], probes: [] }; this._probes = []; this._curProbes = []; this._capturingProbe = false;
    this._opaque = []; this._transp = []; this._frame = 0; this._pass = 0;
    this.stats = { drawCalls: 0, triangles: 0, instances: 0, visibleObjects: 0, culledObjects: 0, visibleChunks: 0, culledChunks: 0, shadowDrawCalls: 0, uploadMs: 0, uploadBytes: 0, vertices: 0, textureBytes: 0, visibilityCulled: 0, programs: 0, geometries: 0, textures: 0, gpuBytes: 0, shadows: false, shadowCascades: 0, gpuMs: null, gpuTimer: false, stateChanges: 0, programSwitches: 0, textureBinds: 0, uniformUploads: 0, materialCacheHits: 0, materialCacheMisses: 0 };
    this._init();
  }
  _init() {
    const gl = this.gl;
    this.programs = new Map(); this._bytes = { geo: 0, tex: 0, inst: 0, shadow: 0 };
    this._st = { prog: null, vao: null, depthTest: null, depthWrite: null, blend: null, additive: false, cull: null, tex0: null, tex1: null, tex2: null, tex3: null, tex4: null };
    this._matCache = null; // 直前の (program, material, depth, 値スナップショット)
    // uniform 送信回数を数える薄いラッパ（材質+オブジェクト分。フレーム分は含まない）
    this._gu = {
      uniform1f: (a, b) => { this.stats.uniformUploads++; gl.uniform1f(a, b); },
      uniform1i: (a, b) => { this.stats.uniformUploads++; gl.uniform1i(a, b); },
      uniform2f: (a, b, c) => { this.stats.uniformUploads++; gl.uniform2f(a, b, c); },
      uniform3f: (a, b, c, d) => { this.stats.uniformUploads++; gl.uniform3f(a, b, c, d); },
      uniform3fv: (a, b) => { this.stats.uniformUploads++; gl.uniform3fv(a, b); },
      uniform4f: (a, b, c, d, e) => { this.stats.uniformUploads++; gl.uniform4f(a, b, c, d, e); }
    };
    this._normalMatCache = new WeakMap();
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.vertexAttrib3f(1, 0, 1, 0); gl.vertexAttrib2f(2, 0, 0); gl.vertexAttrib3f(3, 1, 1, 1);
    this._csmN = 0; this._white = null; this._shadow = null; this._shadowFailed = false; if (this.visibilityFilter === undefined) this.visibilityFilter = null;
    this._aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    this._timer = ext ? { ext, pending: [], active: null } : null; this.stats.gpuTimer = !!ext; this.stats.gpuMs = null;
    this._dirL = new Float32Array(MAX_DIR * 3); this._dirC = new Float32Array(MAX_DIR * 3); this._ptP = new Float32Array(MAX_POINT * 3); this._ptC = new Float32Array(MAX_POINT * 4);
    this._ambient = new Float32Array(3); this._nDir = 0; this._nPt = 0;
    // P3: HDR 描画先（RGBA16F）は拡張が必要。無い場合は LDR で理由を公開する（偽装しない）。
    this._hdrExt = gl.getExtension('EXT_color_buffer_half_float') || gl.getExtension('EXT_color_buffer_float');
    this.hdrSupported = !!this._hdrExt;
    this.hdrFallbackReason = this.hdrSupported ? null : 'EXT_color_buffer_half_float / EXT_color_buffer_float が無いため RGBA16F へ描画できません';
    this.stats.hdr = 'off'; this.stats.hdrReason = null;
    this._linear = false; this._linearPrev = null; this.stats.colorSpace = 'legacy'; this.stats.colorSpaceReason = null;
    this._postTarget = null; this._postProgram = null; this._postVao = null; this._postRevision = -1;
    this._bloomA = null; this._bloomB = null; this._brightProgram = null; this._blurProgram = null;
    this._msaa = null; this._aoA = null; this._aoB = null; this._aoProgram = null; this._aoBlurProgram = null;
    this._spotP = new Float32Array(MAX_SPOT * 4); this._spotD = new Float32Array(MAX_SPOT * 4); this._spotC = new Float32Array(MAX_SPOT * 4); this._spotX = new Float32Array(MAX_SPOT * 4); this._nSpot = 0;
    this._pointShadow = new Float32Array(MAX_POINT).fill(-1); this._localMats = new Float32Array((MAX_SHADOW_POINT * 6 + MAX_SHADOW_SPOT) * 16); this._local = null; this._localOn = false;
    this._shadowSoft = 1; this._shadowDark = 1; this._lightWarnKey = ''; this.stats.lightWarnings = []; this.stats.localShadows = 0; this.stats.msaa = 0; this.stats.ao = 'off';
    // 段階5: カメラ仕上げの状態と前フレームVP（モーションブラー用。初回は速度0）
    this.stats.antialias = 'off'; this.stats.dof = 'off'; this.stats.motionBlur = 'off';
    // R5: SSR（既定OFF。_ssrActive は本パスの描画中だけ true）
    this.stats.ssr = 'off'; this._ssrActive = false; this._ssrTarget = null; this._ssrProgram = null;
    // R6: PCSS（既定OFF。方向光の影だけ。_pcssOn のフレームだけ生深度サンプリング）
    this.stats.pcss = 'off'; this._pcssOn = false; this._pcss = resolvePcssSettings();
    // R7: TAA（既定OFF。履歴2枚ピンポン、ジッタは本パスだけ）
    this.stats.taa = 'off'; this._taaOn = false; this._taaFrame = 0;
    this._taaHistory = [null, null]; this._taaHistoryIndex = 0; this._taaHistoryValid = false;
    this._taaProgram = null; this._taaKey = '';
    // R8: ボリュメトリクス（既定OFF。低解像度レイマーチ、MRT 2出力）
    this.stats.volumetric = 'off'; this._volTarget = null; this._volProgram = null;
    // 物体速度バッファ（既定OFF。剛体のみ、専用パス。src/velocity.js）
    this.stats.velocityBuffer = 'off'; this._velocityTarget = null; this._velocityPrograms = null;
    this._velocityPrev = new WeakMap(); this._velocityTex = null; this._velocityEncoded = false;
    // 点・スポットのPCSS（既定OFF。光源ごとの設定は vec4 配列で送る）
    this._localPcssOn = false;
    this._pointPcss = new Float32Array(MAX_POINT * 4); this._spotPcss = new Float32Array(MAX_SPOT * 4);
    this._volLocalInfo = { count: 0, unoccluded: 0 };
    // R9: GI（プローブ格子の間接光 + SSAO間接光化。既定OFF互換）
    this.stats.giProbes = 0; this.stats.atmosphere = 'off'; this._atmoLutTex = null; this._atmoLutKey = null; this._aoIndirectTex = null; this._aoIndirectSize = [1, 1]; this._aoDepthTarget = null;
    this._volShadow = null; this._volTime = 0; this._volDummyArray = null;
    this._prevViewProjection = null; this._invViewProjection = mat4.create();
    // 解析環境（scene.environmentAuto）のキャッシュ。本格 IBL があれば使わない
    this._autoEnv = null; this._autoEnvKey = ''; this._autoEnvCube = false; this.stats.environment = 'analytic-shader'; this.stats.reflectionProbes = 0; this.stats.probeCaptures = 0;
    // HDRプローブ捕捉+キューブIBL / 動的GI（どちらも既定OFF。statsで状態と理由を公開）
    this.stats.probeCaptureMode = 'off'; this.stats.probeCaptureFallbackReason = null;
    this.stats.dynamicGi = 'off'; this.stats.giRecaptures = 0; this.stats.giRecaptureReasons = {};
    this.stats.giLastRecaptureReason = null; this.stats.giPendingProbes = 0;
    this._giSnapshot = null; this._giAccum = new Map(); this._giProbePos = new Map();
  }
  /** コンテキスト消失時: すべてのGPUハンドルを無効化（CPU側データは保持）。 */
  handleContextLost() {
    this.lost = true;
    for (const r of this._resources) if (r._gpu) r._gpu.delete(this);
    this._resources.clear(); this.programs = new Map();
    if (this._timer) { this._timer.pending.length = 0; this._timer.active = null; }
  }
  /** 復帰後: 状態を再初期化。ジオメトリ/テクスチャ/プログラムは次の描画で自動再作成される。 */
  handleContextRestored() { this.lost = false; this._init(); }

  /* ---------- プログラム ---------- */
  _program(flags) {
    // 毎描画の Object.keys/filter/sort/join を避け、数値マスクをキーにする。
    const mask = programFlagMask(flags);
    const key = mask === null ? Object.keys(flags).filter(k => flags[k]).sort().join('|') : mask;
    let p = this.programs.get(key);
    if (p) return p;
    const gl = this.gl, f = {}; for (const k of Object.keys(flags)) if (flags[k]) f[k] = true;
    const keyLabel = Object.keys(f).sort().join('|');
    const compile = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { const log = gl.getShaderInfoLog(s) || ''; gl.deleteShader(s); throw new MassiveEngineError('シェーダのコンパイルに失敗 [' + keyLabel + ']: ' + log, 'E_SHADER'); }
      return s;
    };
    const vs = compile(gl.VERTEX_SHADER, vertexSource(f)), fs = compile(gl.FRAGMENT_SHADER, fragmentSource(f));
    const prog = gl.createProgram(); gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog); gl.deleteShader(vs); gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { const log = gl.getProgramInfoLog(prog) || ''; gl.deleteProgram(prog); throw new MassiveEngineError('プログラムのリンクに失敗 [' + key + ']: ' + log, 'E_SHADER'); }
    p = { program: prog, locs: {}, pass: -1, key: keyLabel, flags: f };
    this.programs.set(key, p); this.stats.programs = this.programs.size; return p;
  }
  /** R3: linear のときだけ作者指定色（sRGB）をリニアへ変換する。legacy は素通し。 */
  _lin(rgb) { return this._linear ? srgbToLinearRGB(rgb) : rgb; }
  _loc(p, n) { let l = p.locs[n]; if (l === undefined) { l = this.gl.getUniformLocation(p.program, n); p.locs[n] = l; } return l; }
  _use(p) { if (this._st.prog !== p) { this.gl.useProgram(p.program); this._st.prog = p; this.stats.stateChanges++; this.stats.programSwitches++; } }
  _bindVAO(v) { if (this._st.vao !== v) { this.gl.bindVertexArray(v); this._st.vao = v; this.stats.stateChanges++; } }

  _ensurePostTarget(w, h, float = false, ssr = false) {
    const gl = this.gl; let t = this._postTarget;
    if (t && t.w === w && t.h === h && t.float === float && !!t.gbuffer === !!ssr) return t;
    this._freePostTarget();
    const make = isFloat => {
      const nt = { w, h, float: isFloat, fbo: gl.createFramebuffer(), tex: gl.createTexture(), depth: gl.createTexture(), gbuffer: null };
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, nt.tex);
      if (isFloat) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, nt.depth); gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, w, h, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, nt.fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, nt.tex, 0); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, nt.depth, 0);
      if (ssr) {
        // R5: Gバッファ（八面体法線/粗さ/SSRマスク）。RGBA8 で足りる。
        nt.gbuffer = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, nt.gbuffer);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, nt.gbuffer, 0);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      }
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.bindTexture(gl.TEXTURE_2D, null); this._invalidateTexState();
      if (!ok) { gl.deleteFramebuffer(nt.fbo); gl.deleteTexture(nt.tex); gl.deleteTexture(nt.depth); if (nt.gbuffer) gl.deleteTexture(nt.gbuffer); return null; }
      return nt;
    };
    let nt = float ? make(true) : null;
    if (float && !nt) { this.hdrSupported = false; if (!this.hdrFallbackReason) this.hdrFallbackReason = 'RGBA16F framebuffer is not renderable (no EXT_color_buffer_float / half_float)'; nt = make(false); }
    if (!nt) nt = make(false);
    if (!nt) throw new MassiveEngineError('Post-process framebuffer is incomplete.', 'E_POSTPROCESS_FBO');
    this._postTarget = nt; return nt;
  }
  _freePostTarget() { const gl = this.gl, t = this._postTarget; if (t) { gl.deleteFramebuffer(t.fbo); gl.deleteTexture(t.tex); gl.deleteTexture(t.depth); if (t.gbuffer) gl.deleteTexture(t.gbuffer); this._postTarget = null; } const m = this._msaa; if (m) { gl.deleteFramebuffer(m.fbo); gl.deleteRenderbuffer(m.color); gl.deleteRenderbuffer(m.depth); if (m.gbuffer) gl.deleteRenderbuffer(m.gbuffer); this._msaa = null; } }
  /**
   * マルチサンプル描画先。HDR 経路の既定は従来どおり RGBA16F / 4サンプル。
   * 段階5: antialias の MSAA 指定時は samples と format（RGBA16F / RGBA8）を受け取る。
   * 作れない環境では null（MSAAなし。偽装しない）。
   */
  _ensureMsaa(w, h, wantSamples = 4, float = true, ssr = false) {
    const gl = this.gl; if (this.opts.antialias === false) return null;
    const samples = Math.min(Math.max(2, Math.round(wantSamples) || 4), gl.getParameter(gl.MAX_SAMPLES) || 0);
    if (this._msaa && this._msaa.w === w && this._msaa.h === h && this._msaa.samples === samples && this._msaa.float === float && !!this._msaa.gbuffer === !!ssr) return this._msaa.ok ? this._msaa : null;
    const old = this._msaa; if (old) { gl.deleteFramebuffer(old.fbo); gl.deleteRenderbuffer(old.color); gl.deleteRenderbuffer(old.depth); if (old.gbuffer) gl.deleteRenderbuffer(old.gbuffer); }
    const m = this._msaa = { w, h, samples, float, ok: false, fbo: gl.createFramebuffer(), color: gl.createRenderbuffer(), depth: gl.createRenderbuffer(), gbuffer: ssr ? gl.createRenderbuffer() : null };
    if (samples < 2) return null;
    gl.bindRenderbuffer(gl.RENDERBUFFER, m.color); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, float ? gl.RGBA16F : gl.RGBA8, w, h);
    gl.bindRenderbuffer(gl.RENDERBUFFER, m.depth); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, m.fbo); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, m.color); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, m.depth);
    if (m.gbuffer) { gl.bindRenderbuffer(gl.RENDERBUFFER, m.gbuffer); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, w, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.RENDERBUFFER, m.gbuffer); gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]); }
    m.ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    return m.ok ? m : null;
  }
  /** 深度だけから求める画面空間 AO（半解像度 + 深度を考慮したぼかし）。 */
  _renderAO(depthTex, w, h, ao, camera) {
    const gl = this.gl, w2 = Math.max(1, w >> 1), h2 = Math.max(1, h >> 1);
    const A = this._ensureFxTarget('_aoA', w2, h2, false), B = this._ensureFxTarget('_aoB', w2, h2, false);
    const common = `uniform sampler2D uDepth; uniform vec2 uResolution; uniform vec4 uCam;
float viewZ(float d){ float n = uCam.x, f = uCam.y; return 2.0 * n * f / (f + n - (d * 2.0 - 1.0) * (f - n)); }
vec3 viewPos(vec2 uv){ vec2 sz = vec2(textureSize(uDepth, 0)); uv = (floor(uv * sz) + 0.5) / sz; float z = viewZ(texture(uDepth, uv).r); return vec3((uv * 2.0 - 1.0) * vec2(uCam.z * uCam.w, uCam.z) * z, -z); }`;
    const main = this._fullscreenProgram('_aoProgram', `#version 300 es
precision highp float; precision highp sampler2D;
${common}
uniform float uRadius; uniform float uStrength; out vec4 outColor;
void main(){ vec2 uv = gl_FragCoord.xy / uResolution; float d = texture(uDepth, uv).r; if (d >= 0.99999) { outColor = vec4(1.0); return; }
  uv = (floor(uv * vec2(textureSize(uDepth, 0))) + 0.5) / vec2(textureSize(uDepth, 0)); vec3 P = viewPos(uv); vec2 t = 1.0 / vec2(textureSize(uDepth, 0));
  vec3 r = viewPos(uv + vec2(t.x, 0.0)) - P, l = P - viewPos(uv - vec2(t.x, 0.0)), u = viewPos(uv + vec2(0.0, t.y)) - P, b = P - viewPos(uv - vec2(0.0, t.y));
  vec3 N = normalize(cross(abs(r.z) < abs(l.z) ? r : l, abs(u.z) < abs(b.z) ? u : b));
  float screenR = min(0.25, uRadius / (2.0 * uCam.z * -P.z));
  float ang = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853, occ = 0.0;
  for (int i = 0; i < 16; i++) { float k = (float(i) + 0.5) / 16.0, a = ang + float(i) * 2.399963;
    vec2 o = vec2(cos(a) / uCam.w, sin(a)) * screenR * sqrt(k); vec3 v = viewPos(uv + o) - P; float len = length(v);
    occ += max(dot(N, v / max(len, 1e-4)) - 0.12, 0.0) * (1.0 - smoothstep(uRadius * 0.6, uRadius * 1.6, len)); }
  float fade = 1.0 - smoothstep(60.0, 140.0, -P.z);
  outColor = vec4(vec3(clamp(1.0 - occ / 16.0 * 2.2 * uStrength * fade, 0.0, 1.0)), 1.0); }`);
    const blur = this._fullscreenProgram('_aoBlurProgram', `#version 300 es
precision highp float; precision highp sampler2D;
${common}
uniform sampler2D uSource; out vec4 outColor;
void main(){ vec2 uv = gl_FragCoord.xy / uResolution; float z = viewZ(texture(uDepth, uv).r), s = 0.0, ws = 0.0;
  for (int x = -2; x <= 1; x++) for (int y = -2; y <= 1; y++) { vec2 q = uv + (vec2(float(x), float(y)) + 0.5) / uResolution; float w = 1.0 / (1.0 + 30.0 * abs(viewZ(texture(uDepth, q).r) - z) / z); s += texture(uSource, q).r * w; ws += w; }
  outColor = vec4(vec3(s / ws), 1.0); }`);
    const cam = [camera.near, camera.far, Math.tan(camera.fov * Math.PI / 360), camera.aspect || 1];
    gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.disable(gl.BLEND); gl.bindVertexArray(this._postVao);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, depthTex);
    gl.bindFramebuffer(gl.FRAMEBUFFER, A.fbo); gl.viewport(0, 0, w2, h2); gl.useProgram(main.p);
    gl.uniform1i(main.u('uDepth'), 0); gl.uniform2f(main.u('uResolution'), w2, h2); gl.uniform4fv(main.u('uCam'), cam); gl.uniform1f(main.u('uRadius'), ao.radius); gl.uniform1f(main.u('uStrength'), ao.strength);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, B.fbo); gl.useProgram(blur.p); gl.uniform1i(blur.u('uDepth'), 0); gl.uniform1i(blur.u('uSource'), 1); gl.uniform2f(blur.u('uResolution'), w2, h2); gl.uniform4fv(blur.u('uCam'), cam);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, A.tex); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, null);
    this._invalidateTexState();
    return B.tex;
  }
  /** 追加のフルスクリーン用ターゲット（Bloom など）。 */
  _ensureFxTarget(name, w, h, float = false) {
    const gl = this.gl; let t = this[name];
    if (t && t.w === w && t.h === h && t.float === float) return t;
    if (t) { gl.deleteFramebuffer(t.fbo); gl.deleteTexture(t.tex); }
    t = { w, h, float, fbo: gl.createFramebuffer(), tex: gl.createTexture() };
    gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, t.tex);
    if (float) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.bindTexture(gl.TEXTURE_2D, null);
    if (!ok) throw new MassiveEngineError('Bloom framebuffer is incomplete.', 'E_POSTPROCESS_FBO');
    this[name] = t; return t;
  }
  _fullscreenProgram(key, fragSrc) {
    if (this[key]) return this[key];
    const gl = this.gl, vs = `#version 300 es\nvoid main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.0-1.0,0,1);}`;
    const compile = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new MassiveEngineError(gl.getShaderInfoLog(s) || 'post shader compile failed', 'E_SHADER'); return s; };
    const a = compile(gl.VERTEX_SHADER, vs), b = compile(gl.FRAGMENT_SHADER, fragSrc), p = gl.createProgram();
    gl.attachShader(p, a); gl.attachShader(p, b); gl.linkProgram(p); gl.deleteShader(a); gl.deleteShader(b);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new MassiveEngineError(gl.getProgramInfoLog(p) || 'post shader link failed', 'E_SHADER');
    this[key] = { p, locs: {}, u(n) { if (!(n in this.locs)) this.locs[n] = gl.getUniformLocation(this.p, n); return this.locs[n]; } };
    return this[key];
  }
  /** 明部抽出 → ガウスぼかし（反復）→ 合成用テクスチャを返す。 */
  _renderBloom(srcTex, w, h, bloom, hdr) {
    const gl = this.gl, w2 = Math.max(1, w >> 1), h2 = Math.max(1, h >> 1);
    const A = this._ensureFxTarget('_bloomA', w2, h2, hdr), B = this._ensureFxTarget('_bloomB', w2, h2, hdr);
    const bright = this._fullscreenProgram('_brightProgram', `#version 300 es
precision highp float;
uniform sampler2D uSource; uniform vec2 uResolution; uniform float uThreshold; uniform float uIntensity; uniform float uSoftKnee;
out vec4 outColor;
void main(){ vec2 uv = gl_FragCoord.xy / uResolution; vec3 c = texture(uSource, uv).rgb; float l = max(c.r, max(c.g, c.b));
  // 段階5 softKnee: 閾値の前後 softKnee*threshold の幅でなめらかに立ち上げる。0 のとき従来式と同一。
  float knee = uSoftKnee * uThreshold;
  float soft = clamp(l - uThreshold + knee, 0.0, 2.0 * knee);
  float w = knee > 0.0 ? (soft * soft) / (4.0 * knee + 1e-4) : max(l - uThreshold, 0.0);
  float k = max(w, max(l - uThreshold, 0.0)) / max(l, 1e-4);
  outColor = vec4(c * k * uIntensity, 1.0); }`);
    const blur = this._fullscreenProgram('_blurProgram', `#version 300 es
precision highp float;
uniform sampler2D uSource; uniform vec2 uResolution; uniform vec2 uDir;
out vec4 outColor;
void main(){ vec2 uv = gl_FragCoord.xy / uResolution; vec2 t = uDir / uResolution;
  vec3 s = texture(uSource, uv).rgb * 0.227027;
  s += texture(uSource, uv + t * 1.3846).rgb * 0.316216;
  s += texture(uSource, uv - t * 1.3846).rgb * 0.316216;
  s += texture(uSource, uv + t * 3.2308).rgb * 0.070270;
  s += texture(uSource, uv - t * 3.2308).rgb * 0.070270;
  outColor = vec4(s, 1.0); }`);
    gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.disable(gl.BLEND); gl.bindVertexArray(this._postVao);
    // 明部抽出
    gl.bindFramebuffer(gl.FRAMEBUFFER, A.fbo); gl.viewport(0, 0, w2, h2);
    gl.useProgram(bright.p); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform1i(bright.u('uSource'), 0); gl.uniform2f(bright.u('uResolution'), w2, h2); gl.uniform1f(bright.u('uThreshold'), bloom.threshold); gl.uniform1f(bright.u('uIntensity'), 1);
    gl.uniform1f(bright.u('uSoftKnee'), normalizeBloomFinishSettings(bloom).softKnee);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // 分離ガウスぼかし（段階5 radius は半径倍率。1 のとき従来と同一）
    const bloomRadius = normalizeBloomFinishSettings(bloom).radius;
    gl.useProgram(blur.p); gl.uniform1i(blur.u('uSource'), 0); gl.uniform2f(blur.u('uResolution'), w2, h2);
    for (let i = 0; i < bloom.iterations; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, B.fbo); gl.viewport(0, 0, w2, h2); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, A.tex); gl.uniform2f(blur.u('uDir'), (1 + i * 0.75) * bloomRadius, 0); gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, A.fbo); gl.viewport(0, 0, w2, h2); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, B.tex); gl.uniform2f(blur.u('uDir'), 0, (1 + i * 0.75) * bloomRadius); gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    this._invalidateTexState();
    return A.tex;
  }
  /**
   * R5: 画面空間反射。深度+Gバッファ（法線/粗さ/マスク）から反射方向へ
   * 深度レイマーチし、画面内の色を拾う。粗さはミップでぼかす（合成側）。
   * 画面外・遮蔽裏は映らない（PARTIAL）。戻り値は SSR テクスチャ。
   */
  _renderSSR(colorTex, depthTex, gbufferTex, w, h, ssr, hdr) {
    const gl = this.gl;
    const w2 = Math.max(1, Math.round(w * ssr.resolutionScale)), h2 = Math.max(1, Math.round(h * ssr.resolutionScale));
    const T = this._ensureFxTarget('_ssrTarget', w2, h2, hdr);
    const prog = this._fullscreenProgram('_ssrProgram', `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D uColor; uniform sampler2D uDepth; uniform sampler2D uGBuffer;
uniform vec2 uResolution;
uniform mat4 uViewProj; uniform mat4 uInvViewProj;
uniform vec3 uCamPos; uniform vec3 uCamForward;
uniform vec4 uSsrParams; // maxDistance, thickness, maxRoughness, edgeFade
uniform int uSteps;
out vec4 outColor;
vec3 worldAt(vec2 uv, float depth){
  vec4 wp = uInvViewProj * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  return wp.xyz / max(wp.w, 1e-9);
}
vec3 octDecode(vec2 e){
  vec2 f = e * 2.0 - 1.0;
  vec3 n = vec3(f.x, f.y, 1.0 - abs(f.x) - abs(f.y));
  if (n.z < 0.0) n.xy = (1.0 - abs(n.yx)) * sign(n.xy + vec2(1e-9));
  return normalize(n);
}
float smooth01(float t){ t = clamp(t, 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
float edgeFade(vec2 uv){
  float f = uSsrParams.w;
  if (f <= 0.0) return (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) ? 1.0 : 0.0;
  return smooth01(min(uv.x, 1.0 - uv.x) / f) * smooth01(min(uv.y, 1.0 - uv.y) / f);
}
void main(){
  vec2 uv = gl_FragCoord.xy / uResolution;
  vec4 g = texture(uGBuffer, uv);
  float mask = g.a; float rough = g.b;
  float depth = texture(uDepth, uv).r;
  if (mask <= 0.001 || depth >= 0.99999) { outColor = vec4(0.0); return; }
  float roughFade = uSsrParams.z <= 0.0 ? (rough <= 0.0 ? 1.0 : 0.0)
    : smooth01(1.0 - rough / uSsrParams.z);
  if (roughFade <= 0.001) { outColor = vec4(0.0); return; }
  vec3 P = worldAt(uv, depth);
  vec3 N = octDecode(g.rg);
  vec3 V = normalize(P - uCamPos);
  float noV = max(dot(N, -V), 0.0);
  vec3 R = reflect(V, N);
  if (dot(R, uCamForward) < -0.35) { outColor = vec4(0.0); return; }
  float fresnel = 0.04 + 0.96 * pow(1.0 - noV, 5.0);
  float maxDist = uSsrParams.x;
  float stepLen = maxDist / float(uSteps);
  float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  vec3 origin = P + N * (0.02 + length(P - uCamPos) * 0.001);
  float prevT = 0.0;
  vec2 hitUv = vec2(-1.0); float hitT = 0.0;
  for (int i = 1; i <= 128; i++) {
    if (i > uSteps) break;
    float t = stepLen * (float(i) - 0.5 + jitter);
    vec3 Q = origin + R * t;
    vec4 clip = uViewProj * vec4(Q, 1.0);
    if (clip.w <= 0.0) break;
    vec2 quv = clip.xy / clip.w * 0.5 + 0.5;
    if (quv.x < 0.0 || quv.x > 1.0 || quv.y < 0.0 || quv.y > 1.0) break;
    float sd = texture(uDepth, quv).r;
    if (sd < 0.99999) {
      vec3 S = worldAt(quv, sd);
      float dz = dot(Q - uCamPos, uCamForward) - dot(S - uCamPos, uCamForward);
      float thick = uSsrParams.y * (1.0 + t * 0.06);
      if (dz > 0.0 && dz < thick) {
        // 二分法で交点を詰める
        float lo = prevT, hi = t;
        for (int k = 0; k < 5; k++) {
          float mid = (lo + hi) * 0.5;
          vec3 MQ = origin + R * mid;
          vec4 mc = uViewProj * vec4(MQ, 1.0);
          if (mc.w <= 0.0) { hi = mid; continue; }
          vec2 muv = mc.xy / mc.w * 0.5 + 0.5;
          float md = texture(uDepth, clamp(muv, 0.0, 1.0)).r;
          vec3 MS = worldAt(clamp(muv, 0.0, 1.0), md);
          float mdz = dot(MQ - uCamPos, uCamForward) - dot(MS - uCamPos, uCamForward);
          if (mdz > 0.0) hi = mid; else lo = mid;
        }
        hitT = hi;
        vec3 HQ = origin + R * hitT;
        vec4 hc = uViewProj * vec4(HQ, 1.0);
        hitUv = hc.xy / max(hc.w, 1e-9) * 0.5 + 0.5;
        break;
      }
    }
    prevT = t;
  }
  if (hitUv.x < 0.0) { outColor = vec4(0.0); return; }
  float conf = mask * roughFade * fresnel * edgeFade(hitUv) * smooth01(1.0 - hitT / maxDist);
  outColor = vec4(texture(uColor, hitUv).rgb, conf);
}`);
    gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.disable(gl.BLEND); gl.bindVertexArray(this._postVao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.fbo); gl.viewport(0, 0, w2, h2);
    gl.useProgram(prog.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, colorTex); gl.uniform1i(prog.u('uColor'), 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, depthTex); gl.uniform1i(prog.u('uDepth'), 1);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, gbufferTex); gl.uniform1i(prog.u('uGBuffer'), 2);
    gl.uniform2f(prog.u('uResolution'), w2, h2);
    const cam = this._camera, m = cam._world;
    gl.uniformMatrix4fv(prog.u('uViewProj'), false, Float32Array.from(cam.viewProjection));
    gl.uniformMatrix4fv(prog.u('uInvViewProj'), false, Float32Array.from(this._invViewProjection));
    gl.uniform3f(prog.u('uCamPos'), m[12], m[13], m[14]);
    gl.uniform3f(prog.u('uCamForward'), -m[8], -m[9], -m[10]);
    gl.uniform4f(prog.u('uSsrParams'), ssr.maxDistance, ssr.thickness, ssr.maxRoughness, ssr.edgeFade);
    gl.uniform1i(prog.u('uSteps'), ssr.steps);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // 粗さでぼかすためのミップ（合成側が textureLod で読む）
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, T.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE0);
    this._invalidateTexState();
    return T.tex;
  }


  /** 物体速度バッファ用ターゲット（RGBA16F、無ければ RGBA8 符号化 + 深度）。 */
  _ensureVelocityTarget(w, h, float) {
    const gl = this.gl; let t = this._velocityTarget;
    if (t && t.w === w && t.h === h && t.float === float) return t;
    if (t) { gl.deleteFramebuffer(t.fbo); gl.deleteTexture(t.tex); gl.deleteRenderbuffer(t.depth); }
    t = { w, h, float, fbo: gl.createFramebuffer(), tex: gl.createTexture(), depth: gl.createRenderbuffer() };
    gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, t.tex);
    if (float) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindRenderbuffer(gl.RENDERBUFFER, t.depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, t.depth);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.bindTexture(gl.TEXTURE_2D, null); gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    this._invalidateTexState();
    if (!ok) { gl.deleteFramebuffer(t.fbo); gl.deleteTexture(t.tex); gl.deleteRenderbuffer(t.depth); this._velocityTarget = null; return null; }
    this._velocityTarget = t; return t;
  }
  _velocityProgram(instanced) {
    if (!this._velocityPrograms) this._velocityPrograms = {};
    const key = instanced ? 'instanced' : 'mesh';
    if (this._velocityPrograms[key]) return this._velocityPrograms[key];
    const gl = this.gl;
    const vs = `#version 300 es
precision highp float;
layout(location=0) in vec3 a_position;
${instanced ? 'layout(location=4) in vec4 a_i0;\nlayout(location=5) in vec4 a_i1;\nlayout(location=6) in vec4 a_i2;\nlayout(location=7) in vec4 a_i3;' : ''}
uniform mat4 u_viewProj;
uniform mat4 u_curViewProj;
uniform mat4 u_prevViewProj;
uniform mat4 u_model;
uniform mat4 u_prevModel;
uniform float u_prevValid;
out vec4 v_curClip;
out vec4 v_prevClip;
out float v_valid;
void main(){
${instanced ? '  mat4 im = mat4(a_i0, a_i1, a_i2, a_i3);\n  vec4 wp = u_model * (im * vec4(a_position, 1.0));\n  vec4 prevWp = u_prevModel * (im * vec4(a_position, 1.0));' : '  vec4 wp = u_model * vec4(a_position, 1.0);\n  vec4 prevWp = u_prevModel * vec4(a_position, 1.0);'}
  gl_Position = u_viewProj * wp;
  v_curClip = u_curViewProj * wp;
  v_prevClip = u_prevViewProj * prevWp;
  v_valid = u_prevValid;
}`;
    const fs = `#version 300 es
precision highp float;
uniform float u_encoded;
in vec4 v_curClip;
in vec4 v_prevClip;
in float v_valid;
out vec4 outColor;
void main(){
  float zero = u_encoded > 0.5 ? 0.5 : 0.0;
  if (v_valid < 0.5 || v_curClip.w <= 0.0 || v_prevClip.w <= 0.0) { outColor = vec4(zero, zero, 0.0, 1.0); return; }
  vec2 curUv = v_curClip.xy / v_curClip.w * 0.5 + 0.5;
  vec2 prevUv = v_prevClip.xy / v_prevClip.w * 0.5 + 0.5;
  vec2 vel = curUv - prevUv;
  if (u_encoded > 0.5) vel = clamp(vel / ${(2 * VELOCITY_ENCODE_MAX).toFixed(1)} + 0.5, 0.0, 1.0);
  outColor = vec4(vel, 1.0, 1.0);
}`;
    const compile = (type, src) => { const sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new MassiveEngineError(gl.getShaderInfoLog(sh) || 'velocity shader compile failed', 'E_SHADER'); return sh; };
    const a = compile(gl.VERTEX_SHADER, vs), b = compile(gl.FRAGMENT_SHADER, fs), prog = gl.createProgram();
    gl.attachShader(prog, a); gl.attachShader(prog, b); gl.linkProgram(prog); gl.deleteShader(a); gl.deleteShader(b);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new MassiveEngineError(gl.getProgramInfoLog(prog) || 'velocity shader link failed', 'E_SHADER');
    const entry = { p: prog, locs: {}, u(n) { if (!(n in this.locs)) this.locs[n] = gl.getUniformLocation(this.p, n); return this.locs[n]; } };
    this._velocityPrograms[key] = entry; return entry;
  }
  /**
   * 物体速度パス。不透明物だけを前フレームのモデル行列+カメラ行列で
   * 再投影し、画面空間速度（UV/フレーム）を書く。剛体変換のみで、
   * 透明物・alphaTest・線・モーフ・フェードは書かない（カメラ再投影へ
   * 戻る。PARTIAL）。インスタンスは全体の移動だけ（spin・個別行列は対象外）。
   * rasterVp は本パスと同じ（TAAジッタ込み）で画素を合わせ、速度自体は
   * ジッタ無しの現在VPで定義する。
   */
  _renderVelocity(opaque, camera, rasterVp, w, h, lodBias = 1) {
    const gl = this.gl;
    const float = this.hdrSupported;
    const T = this._ensureVelocityTarget(w, h, float) || (float ? this._ensureVelocityTarget(w, h, false) : null);
    if (!T) { this._velocityTex = null; this.stats.velocityBuffer = 'unsupported (velocity framebuffer incomplete)'; return null; }
    this._velocityEncoded = !T.float;
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.fbo); gl.viewport(0, 0, w, h);
    const zero = T.float ? 0 : 0.5;
    gl.clearColor(zero, zero, 0, 1); gl.depthMask(true); gl.enable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const prevVp = this._prevViewProjection ? Float32Array.from(this._prevViewProjection) : Float32Array.from(camera.viewProjection);
    const curVp = Float32Array.from(camera.viewProjection);
    let currentProg = null;
    const setup = (instanced, mesh) => {
      const prog = this._velocityProgram(instanced);
      if (prog !== currentProg) {
        gl.useProgram(prog.p); currentProg = prog;
        gl.uniformMatrix4fv(prog.u('u_viewProj'), false, rasterVp);
        gl.uniformMatrix4fv(prog.u('u_curViewProj'), false, curVp);
        gl.uniformMatrix4fv(prog.u('u_prevViewProj'), false, prevVp);
        gl.uniform1f(prog.u('u_encoded'), T.float ? 0 : 1);
      }
      const prev = this._velocityPrev.get(mesh);
      const valid = !!(prev && prev.frame === this._frame - 1 && this._prevViewProjection);
      for (let i = 0; i < 16; i++) _f32[i] = mesh._world[i];
      gl.uniformMatrix4fv(prog.u('u_model'), false, _f32);
      gl.uniformMatrix4fv(prog.u('u_prevModel'), false, valid ? Float32Array.from(prev.mat) : _f32);
      gl.uniform1f(prog.u('u_prevValid'), valid ? 1 : 0);
      if (mesh.material.doubleSided) gl.disable(gl.CULL_FACE); else { gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK); }
      return prog;
    };
    for (const o of opaque) {
      const geo = o.geometry, mat = o.material;
      if (mat.transparent || mat.alphaTest > 0 || geo.mode !== 'triangles') continue;
      if (geo.morph && o.morphRange) continue;
      if (o.fade !== undefined && o.fade !== null) continue;
      if (o.type === 'Mesh') {
        setup(false, o);
        const g = this._geo(geo); this._bindVAO(g.vao);
        if (g.index) gl.drawElements(g.mode, g.count, g.indexType, 0); else gl.drawArrays(g.mode, 0, g.count);
        this.stats.drawCalls++; this.stats.triangles += geo.triangleCount;
      } else {
        setup(true, o);
        const ig = this._inst(o), cam = [camera._world[12], camera._world[13], camera._world[14]];
        const lods = o.lods, bias = lodBias || 1;
        for (let c = 0; c < o.chunkCount; c++) {
          const ch = o.chunks[c]; if (ch.boundsDirty) o.computeChunkBounds(c);
          const n = Math.min(o.chunkSize, o.count - c * o.chunkSize); if (n <= 0) continue;
          mat4.transformAABB(_bmin, _bmax, ch.min, ch.max, o._world);
          const cx = (_bmin[0] + _bmax[0]) / 2, cy = (_bmin[1] + _bmax[1]) / 2, cz = (_bmin[2] + _bmax[2]) / 2;
          const rad = Math.hypot(_bmax[0] - _bmin[0], _bmax[1] - _bmin[1], _bmax[2] - _bmin[2]) / 2;
          if (o.frustumCulled && !this.frustum.intersectsAABB(_bmin, _bmax)) continue;
          const dist = Math.max(0, Math.hypot(cx - cam[0], cy - cam[1], cz - cam[2]) - rad);
          if (dist > o.maxDistance) continue;
          let level = 0; const eff = dist / bias; for (let l = 1; l < lods.length; l++) if (eff >= lods[l].distance) level = l;
          const lgeo = lods[level].geometry, g = this._geo(lgeo), cg = this._chunkGpu(o, ig, c);
          if (ch.uploadDirty) this._uploadChunk(o, c, cg);
          this._bindVAO(this._chunkVao(cg, level, g));
          if (g.index) gl.drawElementsInstanced(g.mode, g.count, g.indexType, 0, n); else gl.drawArraysInstanced(g.mode, 0, g.count, n);
          this.stats.drawCalls++; this.stats.triangles += lgeo.triangleCount * n;
        }
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this._st.prog = null; this._st.vao = null; this._st.depthTest = null; this._st.depthWrite = null;
    this._st.blend = null; this._st.cull = null;
    this._velocityTex = T.tex;
    this.stats.velocityBuffer = T.float ? 'on (rigid only)' : 'on (rigid only, RGBA8 encoded)';
    return T.tex;
  }
  /** 速度パス用に今フレームのモデル行列を保存する（次フレームの前行列）。 */
  _storePrevModels(lists) {
    for (const list of [lists.meshes, lists.instanced]) for (const o of list) {
      let entry = this._velocityPrev.get(o);
      if (!entry) { entry = { frame: -1, mat: new Float64Array(16) }; this._velocityPrev.set(o, entry); }
      entry.frame = this._frame; entry.mat.set(o._world);
    }
  }

  /** R7: TAA履歴を捨てる（カメラカット・シーン切替時）。次フレームは現在色のみ。 */
  resetTaaHistory() { this._taaHistoryValid = false; this._taaFrame = 0; this._velocityPrev = new WeakMap(); }
  /**
   * R7: TAA解決。現在のシーン色と、前フレームの蓄積（履歴）を
   * 深度からのカメラ再投影で混ぜる。velocityBuffer 有効時は有効な
   * 物体速度がある画素でそちらを使う。ゴースト対策は近傍3x3の
   * 分散クリッピング + 画面速度による重み低下。
   * 戻り値は解決済みテクスチャ（次フレームの履歴）。
   */
  _renderTAA(colorTex, depthTex, w, h, taa, hdr, jitterPx, velocityTex = null) {
    const gl = this.gl;
    const names = ['_taaHistoryA', '_taaHistoryB'];
    const readIdx = this._taaHistoryIndex, writeIdx = 1 - readIdx;
    for (const name of names) {
      const t = this[name];
      if (t && (t.w !== w || t.h !== h || t.float !== hdr)) this._taaHistoryValid = false;
    }
    const read = this._ensureFxTarget(names[readIdx], w, h, hdr);
    const write = this._ensureFxTarget(names[writeIdx], w, h, hdr);
    this._postVao = this._postVao || gl.createVertexArray();
    const prog = this._fullscreenProgram('_taaProgram', `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D uCurrent; uniform sampler2D uHistory; uniform sampler2D uDepth;
uniform sampler2D uVelocity; uniform int uUseVelocity; uniform int uVelocityEncoded;
uniform vec2 uResolution; uniform vec2 uJitterPx;
uniform mat4 uInvViewProj; uniform mat4 uPrevViewProj;
uniform vec4 uParams; // historyWeight, clampGamma, maxVelocity, historyValid
out vec4 outColor;
void main(){
  vec2 uv = gl_FragCoord.xy / uResolution;
  vec3 current = texture(uCurrent, uv).rgb;
  if (uParams.w < 0.5 || uParams.x <= 0.0) { outColor = vec4(current, 1.0); return; }
  // ジッタでずれたサンプル位置を戻す
  vec2 sampleUv = uv - uJitterPx / uResolution;
  vec2 prevUv;
  float velocityPx;
  vec4 velSample = uUseVelocity == 1 ? texture(uVelocity, uv) : vec4(0.0);
  if (uUseVelocity == 1 && velSample.b > 0.5) {
    // 物体速度（剛体のみ）がある画素はそちらで再投影する
    vec2 vel = uVelocityEncoded == 1 ? (velSample.rg - 0.5) * ${(2 * VELOCITY_ENCODE_MAX).toFixed(1)} : velSample.rg;
    prevUv = sampleUv - vel;
    velocityPx = length(vel * uResolution);
  } else {
    float depth = texture(uDepth, uv).r;
    vec4 world = uInvViewProj * vec4(sampleUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
    if (abs(world.w) < 1e-9) { outColor = vec4(current, 1.0); return; }
    vec4 prevClip = uPrevViewProj * vec4(world.xyz / world.w, 1.0);
    if (prevClip.w <= 0.0) { outColor = vec4(current, 1.0); return; }
    prevUv = prevClip.xy / prevClip.w * 0.5 + 0.5;
    velocityPx = length((sampleUv - prevUv) * uResolution);
  }
  if (prevUv.x < 0.0 || prevUv.x > 1.0 || prevUv.y < 0.0 || prevUv.y > 1.0) { outColor = vec4(current, 1.0); return; }
  vec3 history = texture(uHistory, prevUv).rgb;
  // 近傍3x3の平均と標準偏差で履歴をクリッピング（分散クリッピング）
  vec2 texel = 1.0 / uResolution;
  vec3 mean = vec3(0.0); vec3 sq = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec3 c = texture(uCurrent, uv + vec2(float(x), float(y)) * texel).rgb;
    mean += c; sq += c * c;
  }
  mean /= 9.0;
  vec3 sd = sqrt(max(sq / 9.0 - mean * mean, vec3(0.0)));
  history = clamp(history, mean - uParams.y * sd, mean + uParams.y * sd);
  float t = clamp(1.0 - velocityPx / uParams.z, 0.0, 1.0);
  float weight = uParams.x * t * t;
  outColor = vec4(mix(current, history, weight), 1.0);
}`);
    gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.disable(gl.BLEND); gl.bindVertexArray(this._postVao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, write.fbo); gl.viewport(0, 0, w, h);
    gl.useProgram(prog.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, colorTex); gl.uniform1i(prog.u('uCurrent'), 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, read.tex); gl.uniform1i(prog.u('uHistory'), 1);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, depthTex); gl.uniform1i(prog.u('uDepth'), 2);
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, velocityTex || colorTex); gl.uniform1i(prog.u('uVelocity'), 3);
    gl.uniform1i(prog.u('uUseVelocity'), velocityTex ? 1 : 0);
    gl.uniform1i(prog.u('uVelocityEncoded'), velocityTex && this._velocityEncoded ? 1 : 0);
    gl.uniform2f(prog.u('uResolution'), w, h);
    gl.uniform2f(prog.u('uJitterPx'), jitterPx[0], jitterPx[1]);
    gl.uniformMatrix4fv(prog.u('uInvViewProj'), false, Float32Array.from(this._invViewProjection));
    gl.uniformMatrix4fv(prog.u('uPrevViewProj'), false, Float32Array.from(this._prevViewProjection || this._invViewProjection));
    gl.uniform4f(prog.u('uParams'), taa.historyWeight, taa.clampGamma, taa.maxVelocity,
      (this._taaHistoryValid && this._prevViewProjection) ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE0);
    this._invalidateTexState();
    this._taaHistoryIndex = writeIdx; this._taaHistoryValid = true;
    this.stats.drawCalls++; this.stats.triangles++;
    return write.tex;
  }

  /** R8: ボリュメトリクス用ターゲット（MRT: 0=inscatter, 1=透過率）。 */
  _ensureVolTarget(w, h, float = false) {
    const gl = this.gl; let t = this._volTarget;
    if (t && t.w === w && t.h === h && t.float === float) return t;
    if (t) { gl.deleteFramebuffer(t.fbo); gl.deleteTexture(t.tex); gl.deleteTexture(t.texT); }
    t = { w, h, float, fbo: gl.createFramebuffer(), tex: gl.createTexture(), texT: gl.createTexture() };
    gl.activeTexture(gl.TEXTURE5);
    for (const [tex, attach] of [[t.tex, gl.COLOR_ATTACHMENT0], [t.texT, gl.COLOR_ATTACHMENT1]]) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      if (float) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, attach, gl.TEXTURE_2D, tex, 0);
    }
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.bindTexture(gl.TEXTURE_2D, null);
    if (!ok) { gl.deleteFramebuffer(t.fbo); gl.deleteTexture(t.tex); gl.deleteTexture(t.texT); this._volTarget = null; throw new MassiveEngineError('Volumetric framebuffer is incomplete.', 'E_POSTPROCESS_FBO'); }
    this._volTarget = t; return t;
  }
  /** R8: 使わない側のシャドウサンプラーへ張る 1x1 ダミー（未完成テクスチャ回避）。 */
  _volDummyArrayTex() {
    if (this._volDummyArray) return this._volDummyArray;
    const gl = this.gl, tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.DEPTH_COMPONENT24, 1, 1, 1, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    return (this._volDummyArray = tex);
  }
  /**
   * R8: ボリュメトリクス。深度からレイを伸ばし、高度霧+雲スラブ+水中媒質を
   * 単一散乱で積分する。太陽散乱は Henyey-Greenstein 位相関数に影マップの
   * 遮蔽を掛ける（光の筋）。影が無いフレームは遮蔽なし（stats に出す）。
   * 点・スポットも距離減衰+円錐+位相関数で散乱し、遮蔽はローカル影
   * アトラスに載った光源だけ（載っていない光源は遮蔽なし。PARTIAL）。
   * 戻り値は { inscatter, transmittance } テクスチャ。合成はトーンマップ前。
   * 式は src/volumetric.js の CPU 参照と同じ。制限は同ファイル冒頭（PARTIAL）。
   */
  _renderVolumetric(depthTex, w, h, vol, hdr) {
    const gl = this.gl;
    const w2 = Math.max(1, Math.round(w * vol.resolutionScale)), h2 = Math.max(1, Math.round(h * vol.resolutionScale));
    const T = this._ensureVolTarget(w2, h2, hdr);
    const prog = this._fullscreenProgram('_volProgram', `#version 300 es
precision highp float; precision highp sampler2D; precision highp sampler2DArray;
uniform sampler2D uDepth;
uniform sampler2D uShadowMap;
uniform sampler2DArray uShadowMapArray;
uniform vec2 uResolution;
uniform mat4 uInvViewProj;
uniform mat4 uShadowMat;
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uFogColor;
uniform vec3 uCloudColor;
uniform vec3 uWaterColor;
uniform vec4 uFog;
uniform vec4 uSunParams;
uniform vec4 uCloud;
uniform vec4 uWater;
uniform int uSteps;
uniform int uShadowArray;
uniform sampler2D uLocalShadowMap;
uniform vec4 uLocalPos[12];
uniform vec4 uLocalColor[12];
uniform vec4 uLocalDir[12];
uniform vec4 uLocalParam[12];
uniform mat4 uLocalMats[14];
uniform vec4 uLocalParams;
uniform vec2 uMultiScatter;
layout(location = 0) out vec4 outInscatter;
layout(location = 1) out vec4 outTransmittance;
vec3 worldAt(vec2 uv, float depth){
  vec4 wp = uInvViewProj * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  return wp.xyz / max(wp.w, 1e-9);
}
float hash31(vec3 p){
  p = fract(p * 0.3183099 + vec3(0.1, 0.17, 0.13));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float noise3(vec3 p){
  vec3 i = floor(p); vec3 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash31(i), hash31(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(hash31(i + vec3(0.0, 1.0, 0.0)), hash31(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(hash31(i + vec3(0.0, 0.0, 1.0)), hash31(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(hash31(i + vec3(0.0, 1.0, 1.0)), hash31(i + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z);
}
float fbm(vec3 p){
  float v = 0.0; float a = 0.55;
  for (int i = 0; i < 3; i++) { v += a * noise3(p); p = p * 2.13 + vec3(7.7); a *= 0.5; }
  return v;
}
int volCubeFace(vec3 d){ vec3 a = abs(d); if (a.x >= a.y && a.x >= a.z) return d.x > 0.0 ? 0 : 1; if (a.y >= a.z) return d.y > 0.0 ? 2 : 3; return d.z > 0.0 ? 4 : 5; }
float localShadowAt(int idx, vec3 p){
  float slot = uLocalParam[idx].y;
  if (slot < 0.0) return 1.0;
  int tile = int(slot + 0.5);
  if (uLocalColor[idx].w < 0.5) tile += volCubeFace(p - uLocalPos[idx].xyz);
  vec4 sp = uLocalMats[tile] * vec4(p, 1.0);
  if (sp.w <= 0.0) return 1.0;
  vec3 sc = sp.xyz / sp.w;
  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z < 0.0 || sc.z > 1.0) return 1.0;
  vec2 origin = vec2(float(tile % 4), float(tile / 4)) / 4.0;
  float d = texture(uLocalShadowMap, origin + sc.xy / 4.0).r;
  return sc.z - uLocalParam[idx].z <= d ? 1.0 : 0.0;
}
float shadowAt(vec3 p){
  if (uWater.w < 0.5) return 1.0;
  vec4 sp = uShadowMat * vec4(p, 1.0);
  if (sp.x < 0.0 || sp.x > 1.0 || sp.y < 0.0 || sp.y > 1.0 || sp.z < 0.0 || sp.z > 1.0) return 1.0;
  float d;
  if (uShadowArray == 1) d = texture(uShadowMapArray, vec3(sp.xy, 0.0)).r;
  else d = texture(uShadowMap, sp.xy).r;
  return sp.z - uSunParams.w <= d ? 1.0 : 0.0;
}
void main(){
  vec2 uv = gl_FragCoord.xy / uResolution;
  float depth = texture(uDepth, uv).r;
  vec3 farPoint = worldAt(uv, 1.0);
  vec3 dir = normalize(farPoint - uCamPos);
  float sceneDist = depth >= 0.99999 ? uFog.w : length(worldAt(uv, depth) - uCamPos);
  float march = min(sceneDist, uFog.w);
  float dt = march / float(uSteps);
  float g = uSunParams.y;
  float cosTheta = dot(dir, uSunDir);
  float phase = (1.0 - g * g) / pow(max(1.0 + g * g - 2.0 * g * cosTheta, 1e-6), 1.5);
  float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  vec3 transmittance = vec3(1.0);
  vec3 inscatter = vec3(0.0);
  for (int i = 0; i < 128; i++) {
    if (i >= uSteps) break;
    vec3 p = uCamPos + dir * ((float(i) + jitter) * dt);
    float extinction;
    vec3 absorption;
    vec3 scatterColor;
    float msThickness;
    float msAlbedo;
    if (p.y < uWater.x) {
      extinction = uWater.y;
      absorption = extinction * vec3(1.8, 0.75, 0.45);
      scatterColor = uWaterColor;
      msThickness = 8.0; msAlbedo = 0.55;
    } else {
      float fog = uFog.x * exp(-max(p.y - uFog.z, 0.0) / uFog.y);
      float cloud = 0.0;
      if (uCloud.x > 0.0 && uCloud.w > 0.0) {
        float hh = (p.y - uCloud.y) / uCloud.z;
        if (hh > 0.0 && hh < 1.0) {
          float profile = smoothstep(0.0, 0.25, hh) * (1.0 - smoothstep(0.75, 1.0, hh));
          float n = fbm(p * 0.011 + vec3(uWater.z * 0.006, 0.0, uWater.z * 0.002));
          float shaped = smoothstep(1.0 - uCloud.x - 0.2, 1.0 - uCloud.x + 0.2, n);
          cloud = uCloud.w * profile * shaped;
        }
      }
      extinction = fog + cloud;
      absorption = vec3(extinction);
      scatterColor = extinction > 0.0 ? (uFogColor * fog + uCloudColor * cloud) / extinction : uFogColor;
      msThickness = extinction > 0.0
        ? (fog * uFog.y * 3.0 + cloud * uCloud.z * 2.0) / extinction : uFog.y * 3.0;
      msAlbedo = 0.92;
    }
    if (extinction <= 0.0) continue;
    float shadow = shadowAt(p);
    vec3 localRadiance = vec3(0.0);
    int localCount = int(uLocalParams.z + 0.5);
    for (int li = 0; li < 12; li++) {
      if (li >= localCount) break;
      vec3 toLightVec = uLocalPos[li].xyz - p;
      float dist = length(toLightVec);
      float range = uLocalPos[li].w * uLocalParams.y;
      float wgt = clamp(1.0 - (dist * dist) / max(range * range, 1e-6), 0.0, 1.0);
      float att = wgt * wgt;
      if (att <= 0.0 || dist <= 1e-6) continue;
      vec3 toLight = toLightVec / dist;
      float cone = 1.0;
      if (uLocalColor[li].w > 0.5) {
        cone = smoothstep(uLocalDir[li].w, uLocalParam[li].x, dot(-toLight, uLocalDir[li].xyz));
        if (cone <= 0.0) continue;
      }
      float lphase = (1.0 - g * g) / pow(max(1.0 + g * g - 2.0 * g * dot(dir, toLight), 1e-6), 1.5);
      localRadiance += uLocalColor[li].rgb
        * (uLocalParams.x * att * cone * lphase * localShadowAt(li, p));
    }
    vec3 radiance = scatterColor * uSunParams.z
      + uSunColor * uSunParams.x * phase * shadow + localRadiance;
    if (uMultiScatter.x > 0.0 && uMultiScatter.y > 1.5) {
      /* 二重散乱（volumetricMultiScatterSource と同式）: 等方化した
         直接光が層の光学的厚さに応じた再散乱率で回り込む。
         影は部分的に埋まり、光の筋が柔らかくなる。order=3 は閉包。 */
      float rescatter = msAlbedo * (1.0 - exp(-extinction * msThickness));
      float msFactor = uMultiScatter.y > 2.5
        ? rescatter / (1.0 - 0.5 * rescatter) : rescatter;
      float shadowFill = shadow + (1.0 - shadow) * 0.65 * min(msFactor, 1.0);
      radiance += uMultiScatter.x * msFactor
        * (uSunColor * uSunParams.x * shadowFill + localRadiance);
    }
    vec3 segT = exp(-absorption * dt);
    vec3 ratio = extinction / max(absorption, vec3(1e-6));
    inscatter += transmittance * radiance * ratio * (1.0 - segT);
    transmittance *= segT;
    if (max(transmittance.r, max(transmittance.g, transmittance.b)) < 0.003) break;
  }
  outInscatter = vec4(inscatter, 1.0);
  outTransmittance = vec4(transmittance, 1.0);
}`);
    const shadow = this._volShadow;
    gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.disable(gl.BLEND);
    this._postVao = this._postVao || gl.createVertexArray();
    gl.bindVertexArray(this._postVao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.fbo); gl.viewport(0, 0, w2, h2);
    gl.useProgram(prog.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, depthTex); gl.uniform1i(prog.u('uDepth'), 0);
    // 影マップは生深度で読む（比較モードを切り NEAREST。終わったら戻す）
    if (shadow && !shadow.array) {
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this._shadow.tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.NONE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    } else {
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, depthTex);
    }
    gl.uniform1i(prog.u('uShadowMap'), 1);
    if (shadow && shadow.array) {
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this._shadow.tex);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_COMPARE_MODE, gl.NONE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    } else {
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this._volDummyArrayTex());
    }
    gl.uniform1i(prog.u('uShadowMapArray'), 2);
    gl.uniform1i(prog.u('uShadowArray'), shadow && shadow.array ? 1 : 0);
    gl.uniform2f(prog.u('uResolution'), w2, h2);
    gl.uniformMatrix4fv(prog.u('uInvViewProj'), false, Float32Array.from(this._invViewProjection));
    gl.uniformMatrix4fv(prog.u('uShadowMat'), false, shadow ? shadow.mat : new Float32Array(16));
    const cam = this._camera._world;
    gl.uniform3f(prog.u('uCamPos'), cam[12], cam[13], cam[14]);
    const hasSun = this._nDir > 0;
    gl.uniform3f(prog.u('uSunDir'), hasSun ? this._dirL[0] : 0, hasSun ? this._dirL[1] : 1, hasSun ? this._dirL[2] : 0);
    // 太陽色は linear 時はリニア化済み（_dirC）。霧・雲・水の色も同じ扱いにする
    gl.uniform3f(prog.u('uSunColor'), hasSun ? this._dirC[0] : 0, hasSun ? this._dirC[1] : 0, hasSun ? this._dirC[2] : 0);
    const fogC = this._lin(vol.fogColor), cloudC = this._lin(vol.cloudColor), waterC = this._lin(vol.underwaterColor);
    gl.uniform3f(prog.u('uFogColor'), fogC[0], fogC[1], fogC[2]);
    gl.uniform3f(prog.u('uCloudColor'), cloudC[0], cloudC[1], cloudC[2]);
    gl.uniform3f(prog.u('uWaterColor'), waterC[0], waterC[1], waterC[2]);
    gl.uniform4f(prog.u('uFog'), vol.fogDensity, vol.fogHeight, vol.fogBaseHeight, vol.maxDistance);
    gl.uniform4f(prog.u('uSunParams'), vol.sunIntensity, vol.anisotropy, vol.ambientIntensity, vol.shadowBias);
    gl.uniform4f(prog.u('uCloud'), vol.cloudCoverage, vol.cloudBase, vol.cloudThickness, vol.cloudDensity);
    gl.uniform4f(prog.u('uWater'), vol.waterLevel, vol.underwaterDensity, this._volTime, shadow ? 1 : 0);
    gl.uniform1i(prog.u('uSteps'), vol.steps);
    // 点・スポットの散乱（近い順に品質段の上限まで。遮蔽は影アトラスに載った光源だけ）
    const localCap = vol.maxLocalLights > 0 ? vol.maxLocalLights : 12;
    const localList = [];
    if (vol.localLightIntensity > 0 && vol.localLightRadiusScale > 0 && localCap > 0) {
      for (let i = 0; i < this._nPt; i++) localList.push({ type: 0, index: i,
        pos: [this._ptP[i * 3], this._ptP[i * 3 + 1], this._ptP[i * 3 + 2]],
        color: [this._ptC[i * 4], this._ptC[i * 4 + 1], this._ptC[i * 4 + 2]], range: this._ptC[i * 4 + 3],
        dir: [0, -1, 0], cosOuter: -1, cosInner: 1,
        slot: this._localOn ? this._pointShadow[i] : -1, bias: 0.0006 });
      for (let i = 0; i < this._nSpot; i++) localList.push({ type: 1, index: i,
        pos: [this._spotP[i * 4], this._spotP[i * 4 + 1], this._spotP[i * 4 + 2]],
        color: [this._spotC[i * 4], this._spotC[i * 4 + 1], this._spotC[i * 4 + 2]], range: this._spotC[i * 4 + 3],
        dir: [this._spotD[i * 4], this._spotD[i * 4 + 1], this._spotD[i * 4 + 2]],
        cosOuter: this._spotD[i * 4 + 3], cosInner: this._spotX[i * 4],
        slot: this._localOn ? this._spotX[i * 4 + 1] : -1, bias: this._spotX[i * 4 + 2] });
      localList.sort((a, b) => Math.hypot(a.pos[0] - cam[0], a.pos[1] - cam[1], a.pos[2] - cam[2])
        - Math.hypot(b.pos[0] - cam[0], b.pos[1] - cam[1], b.pos[2] - cam[2]));
      localList.length = Math.min(localList.length, localCap);
    }
    const lPos = new Float32Array(48), lColor = new Float32Array(48), lDir = new Float32Array(48), lParam = new Float32Array(48);
    let unoccluded = 0;
    localList.forEach((l, i) => {
      lPos.set([...l.pos, l.range], i * 4);
      lColor.set([...l.color, l.type], i * 4);
      lDir.set([...l.dir, l.cosOuter], i * 4);
      lParam.set([l.cosInner, l.slot, l.bias, 0], i * 4);
      if (l.slot < 0) unoccluded++;
    });
    this._volLocalInfo = { count: localList.length, unoccluded };
    gl.uniform4fv(prog.u('uLocalPos[0]'), lPos);
    gl.uniform4fv(prog.u('uLocalColor[0]'), lColor);
    gl.uniform4fv(prog.u('uLocalDir[0]'), lDir);
    gl.uniform4fv(prog.u('uLocalParam[0]'), lParam);
    gl.uniformMatrix4fv(prog.u('uLocalMats[0]'), false, this._localMats);
    gl.uniform4f(prog.u('uLocalParams'), vol.localLightIntensity, vol.localLightRadiusScale, localList.length, this._local ? this._local.tile : 0);
    gl.uniform2f(prog.u('uMultiScatter'), vol.multiScatter, vol.multiScatterOrder);
    const localShadowTex = this._localOn && this._local && localList.some(l => l.slot >= 0);
    gl.activeTexture(gl.TEXTURE3);
    if (localShadowTex) {
      gl.bindTexture(gl.TEXTURE_2D, this._local.tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.NONE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    } else gl.bindTexture(gl.TEXTURE_2D, depthTex);
    gl.uniform1i(prog.u('uLocalShadowMap'), 3);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (localShadowTex) {
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, this._local.tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    }
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, null);
    if (shadow) {
      const target = shadow.array ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D;
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(target, this._shadow.tex);
      gl.texParameteri(target, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
      gl.texParameteri(target, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
      gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.bindTexture(target, null);
    }
    gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, null);
    this._invalidateTexState();
    this.stats.drawCalls++; this.stats.triangles++;
    return { inscatter: T.tex, transmittance: T.texT };
  }
  _postPass(pipeline, w, h, { hdr = false, linear = false, sourceTex = null } = {}) {
    const srcTex = sourceTex || this._postTarget.tex;
    const gl = this.gl, t = this._postTarget; this._postVao = this._postVao || gl.createVertexArray();
    const pipe = pipeline || { effects: new Map(), customShaders: new Map(), revision: 0 };
    const effect = n => pipe.effects.get(n) || {};
    const bloom = capPostEffectSettings('bloom', effect('bloom'), this._quality || 'high'), tone = effect('toneMapping');
    let bloomTex = null, aoTex = null; const ao = effect('ao');
    // 段階5: 設定は毎フレーム正規化して使う（コンストラクタ経由の未検証値でも範囲内に収める）
    const aa = normalizeAntialiasSettings(effect('antialias'));
    const dof = normalizeDepthOfFieldSettings(effect('depthOfField'));
    const motion = normalizeMotionBlurSettings(capPostEffectSettings('motionBlur', effect('motionBlur'), this._quality || 'high'));
    const vignette = normalizeVignetteSettings(effect('vignette'));
    const grade = normalizeColorGradeSettings(effect('colorGrade'));
    const gradeValues = resolveColorGrade(grade);
    const perspective = !!(this._camera && this._camera.fov);
    const fxaaOn = aa.enabled && (aa.mode === 'fxaa' || aa.mode === 'both') && aa.strength > 0;
    const dofOn = dof.enabled && dof.maxBlur > 0 && perspective;
    const motionOn = motion.enabled && motion.strength > 0 && motion.shutter > 0 && perspective && !!this._prevViewProjection;
    this.stats.antialias = !aa.enabled ? 'off'
      : aa.mode === 'fxaa' ? 'fxaa'
      : aa.mode === 'msaa' ? (this.stats.msaa ? 'msaa' + this.stats.msaa : 'msaa unavailable')
      : 'fxaa+msaa' + (this.stats.msaa || ' unavailable');
    if (this._taaOn) this.stats.antialias = 'taa' + (fxaaOn ? '+fxaa' : '') + (aa.enabled && aa.mode !== 'fxaa' ? ' (msaa disabled)' : '');
    this.stats.dof = !dof.enabled ? 'off' : perspective ? 'on' : 'unsupported (perspective camera only)';
    this.stats.motionBlur = !motion.enabled ? 'off' : !perspective ? 'unsupported (perspective camera only)' : this._prevViewProjection
      ? (motion.velocityBuffer && this._velocityTex ? 'on (object velocity)' : 'on (camera only)') : 'warming up (first frame)';
    // R9: mode:'indirect' は主パスで間接光へ適用済み。ここでは最終色に掛けない。
    const aoNorm = normalizeAoSettings(capPostEffectSettings('ao', ao, this._quality || 'high'));
    if (!aoNorm.enabled) this.stats.ao = 'off';
    else if (aoNorm.mode === 'indirect') { if (!String(this.stats.ao).startsWith('on')) this.stats.ao = this._aoIndirectTex ? 'on (indirect)' : 'unsupported (perspective camera only)'; }
    else if (this._camera) { if (this._camera.fov) { aoTex = this._renderAO(t.depth, w, h, aoNorm, this._camera); this.stats.ao = 'on (final)'; } else this.stats.ao = 'unsupported (perspective camera only)'; }
    // R5: SSR（Gバッファが無いフレームでは実行しない。偽装しない）
    const ssr = normalizeSsrSettings(capPostEffectSettings('ssr', effect('ssr'), this._quality || 'high'));
    let ssrTex = null;
    this.stats.ssr = !ssr.enabled ? 'off'
      : !perspective ? 'unsupported (perspective camera only)'
      : !t.gbuffer ? 'unsupported (no G-buffer this frame)'
      : ssr.intensity <= 0 ? 'on (intensity 0)' : 'on';
    if (ssr.enabled && perspective && t.gbuffer && ssr.intensity > 0)
      ssrTex = this._renderSSR(srcTex, t.depth, t.gbuffer, w, h, ssr, hdr);
    // R8: ボリュメトリクス（深度レイマーチ。影が無いフレームは遮蔽なしで動かし、その旨を出す）
    const vol = normalizeVolumetricSettings(capPostEffectSettings('volumetric', effect('volumetric'), this._quality || 'high'));
    let volTex = null;
    if (!vol.enabled) this.stats.volumetric = 'off';
    else if (!perspective) this.stats.volumetric = 'unsupported (perspective camera only)';
    else {
      volTex = this._renderVolumetric(t.depth, w, h, vol, hdr);
      const notes = [];
      if (!this._volShadow) notes.push('no shadow map: shafts unoccluded');
      if (this._nDir <= 0) notes.push('no directional light');
      if (this._volLocalInfo.count > 0 && this._volLocalInfo.unoccluded > 0)
        notes.push('local lights partly unoccluded');
      if (this._camera._world[13] < vol.waterLevel) notes.push('underwater');
      this.stats.volumetric = 'on' + (notes.length ? ' (' + notes.join('; ') + ')' : '');
    }
    if (bloom.enabled) bloomTex = this._renderBloom(srcTex, w, h, bloom, hdr);
    const custom = [...pipe.customShaders].filter(([, s]) => s.enabled), decl = [], body = [], bindings = [];
    for (const [name, s] of custom) {
      if (!/^[A-Za-z_]\w*$/.test(name)) throw new MassiveEngineError('Invalid custom shader name: ' + name, 'E_SHADER');
      body.push(`{ vec4 color=c; ${s.fragmentBody}\n c=color; }`);
      for (const [u, v] of Object.entries(s.uniforms)) {
        if (!/^[A-Za-z_]\w*$/.test(u)) throw new MassiveEngineError('Invalid uniform name: ' + u, 'E_SHADER');
        const len = Array.isArray(v) || ArrayBuffer.isView(v) ? v.length : 0, type = len >= 2 && len <= 4 ? 'vec' + len : 'float';
        decl.push(`uniform ${type} u_${name}_${u};`); bindings.push([`u_${name}_${u}`, v, type]);
      }
    }
    let fs = `#version 300 es
precision highp float;
uniform sampler2D uSource; uniform int uSourceAlphaOne;
uniform sampler2D uBloom;
uniform sampler2D uDepth;
uniform vec2 uResolution;
uniform vec2 uOutputResolution;
uniform int uPosterize; uniform float uLevels;
uniform int uDither; uniform float uDitherStrength;
uniform int uPixelate; uniform float uPixelSize;
uniform int uOutline; uniform float uEdge; uniform vec3 uOutlineColor;
uniform int uToneMap; uniform float uExposure; uniform int uToneMode;
uniform int uLinearOutput;
${SRGB_ENCODE_GLSL}
uniform float uBloomIntensity;
uniform sampler2D uAO; uniform int uUseAO;
// R5: SSR 合成（トーンマップ前。粗さでミップを引いてぼかす）
uniform sampler2D uSSR; uniform sampler2D uGBuffer; uniform int uUseSsr; uniform float uSsrIntensity;
// R8: ボリュメトリクス合成（トーンマップ前。scene * 透過率 + 散乱光）
uniform sampler2D uVolInscatter; uniform sampler2D uVolTransmittance; uniform int uUseVolumetric;
// 段階5: カメラ仕上げ（すべて OFF のとき下の分岐は一切通らず従来経路）
uniform int uFxaa; uniform float uFxaaStrength;
uniform int uDof; uniform vec4 uDofParams; uniform vec2 uDofLens; uniform vec2 uCamNearFar;
uniform int uMotion; uniform vec2 uMotionParams; uniform int uMotionSamples;
uniform sampler2D uVelocityTex; uniform int uUseVelocity; uniform int uVelocityEncoded;
uniform mat4 uPrevViewProj; uniform mat4 uInvViewProj;
uniform int uGrade; uniform vec4 uGradeParams;
uniform int uVignette; uniform vec3 uVignetteParams;
${decl.join('\n')}
out vec4 outColor;
float lum(vec3 c){return dot(c,vec3(.2126,.7152,.0722));}
vec3 toneMap(vec3 x, int mode){
  x = max(x, vec3(0.0));
  if (mode == 1) return x / (1.0 + x);
  if (mode == 2) { vec3 t = x / (x + 2.2); return t * (t * 1.4 + 0.1) / (t * 1.4 + 0.25); }
  vec3 q = x * 0.6; return clamp((q * (2.51 * q + 0.03)) / (q * (2.43 * q + 0.59) + 0.14), 0.0, 1.0);
}
float viewDepth(vec2 uv){
  float d = texture(uDepth, uv).r;
  float n = uCamNearFar.x, f = uCamNearFar.y;
  return 2.0 * n * f / (f + n - (d * 2.0 - 1.0) * (f - n));
}
// camera-finish.js circleOfConfusionPx と同じ式（px）
float cocPx(float depth){
  float excess = max(0.0, abs(depth - uDofParams.x) - uDofParams.y * 0.5);
  float strength = (2.8 / uDofParams.z) * (uDofLens.x / 35.0);
  float rel = excess / max(depth, uDofParams.x);
  return uDofLens.y * min(1.0, rel * 2.0 * strength);
}
vec2 motionVelocity(vec2 uv){
  if (uUseVelocity == 1) {
    vec4 velSample = texture(uVelocityTex, uv);
    if (velSample.b > 0.5)
      return uVelocityEncoded == 1 ? (velSample.rg - 0.5) * ${(2 * VELOCITY_ENCODE_MAX).toFixed(1)} : velSample.rg;
  }
  float d = texture(uDepth, uv).r;
  vec4 world = uInvViewProj * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  if (world.w == 0.0) return vec2(0.0);
  vec4 prev = uPrevViewProj * vec4(world.xyz / world.w, 1.0);
  if (prev.w == 0.0) return vec2(0.0);
  return uv - (prev.xy / prev.w * 0.5 + 0.5);
}
void main(){
  vec2 uv = gl_FragCoord.xy / uOutputResolution;
  if (uPixelate == 1) { vec2 px = max(vec2(1.0), uResolution / uPixelSize); uv = (floor(uv * px) + .5) / px; }
  vec2 texel = 1.0 / uResolution;
  vec4 c = texture(uSource, uv);
  if (uSourceAlphaOne == 1) c.a = 1.0; // R7: TAA履歴のalphaは深度なので表示alphaへ戻す
  if (uUseSsr == 1) {
    float rough = texture(uGBuffer, uv).b;
    vec4 refl = textureLod(uSSR, uv, rough * rough * 4.0);
    c.rgb += refl.rgb * refl.a * uSsrIntensity;
  }
  if (uUseVolumetric == 1) {
    c.rgb = c.rgb * texture(uVolTransmittance, uv).rgb + texture(uVolInscatter, uv).rgb;
  }
  // 段階5 サンプリング段: DOF / モーションブラー / FXAA（順に上書きで合成）
  if (uDof == 1) {
    float centerDepth = viewDepth(uv);
    float coc = cocPx(centerDepth);
    if (coc > 0.5) {
      vec3 sum = c.rgb; float wsum = 1.0;
      for (int i = 0; i < 16; i++) {
        float a = float(i) * 2.399963;
        float r = coc * sqrt((float(i) + 0.5) / 16.0);
        vec2 suv = uv + vec2(cos(a), sin(a)) * r * texel;
        float sDepth = viewDepth(suv);
        float sCoc = cocPx(sDepth);
        // 深度考慮: 自分より手前でぼけていないサンプルは混ぜない（前景のにじみは近似）
        float wgt = clamp(sCoc / max(r, 1.0), 0.0, 1.0);
        if (sDepth < centerDepth && sCoc < coc * 0.5) wgt *= 0.25;
        sum += texture(uSource, suv).rgb * wgt; wsum += wgt;
      }
      c.rgb = sum / wsum;
    }
  }
  if (uMotion == 1) {
    vec2 vel = motionVelocity(uv) * uMotionParams.x * uMotionParams.y;
    float vlen = length(vel * uResolution);
    if (vlen > 0.5) {
      vel *= min(1.0, 64.0 / vlen);
      vec3 sum = vec3(0.0);
      for (int i = 0; i < 24; i++) {
        if (i >= uMotionSamples) break;
        float t = uMotionSamples > 1 ? float(i) / float(uMotionSamples - 1) - 0.5 : 0.0;
        sum += texture(uSource, uv - vel * t).rgb;
      }
      c.rgb = sum / float(uMotionSamples);
    }
  }
  if (uFxaa == 1) {
    // 輝度エッジの方向に沿ってぼかす近似（HDR 輝度で判定。完全な FXAA 3.11 ではない）
    float lC = lum(c.rgb);
    float lL = lum(texture(uSource, uv - vec2(texel.x, 0.0)).rgb);
    float lR = lum(texture(uSource, uv + vec2(texel.x, 0.0)).rgb);
    float lU = lum(texture(uSource, uv + vec2(0.0, texel.y)).rgb);
    float lD = lum(texture(uSource, uv - vec2(0.0, texel.y)).rgb);
    float lMin = min(lC, min(min(lL, lR), min(lU, lD)));
    float lMax = max(lC, max(max(lL, lR), max(lU, lD)));
    float range = lMax - lMin;
    if (range > max(0.0312, lMax * 0.125)) {
      vec2 dir = vec2(-(lU - lD), lR - lL);
      float dirLen = max(abs(dir.x), abs(dir.y));
      if (dirLen > 1e-6) {
        dir = clamp(dir / dirLen, vec2(-2.0), vec2(2.0)) * texel;
        vec3 avg = (texture(uSource, uv + dir * (1.0 / 3.0 - 0.5)).rgb
                  + texture(uSource, uv + dir * (2.0 / 3.0 - 0.5)).rgb) * 0.5;
        vec3 avg2 = avg * 0.5 + (texture(uSource, uv + dir * -0.5).rgb
                  + texture(uSource, uv + dir * 0.5).rgb) * 0.25;
        float lAvg = lum(avg2);
        vec3 fxaa = (lAvg < lMin || lAvg > lMax) ? avg : avg2;
        c.rgb = mix(c.rgb, fxaa, uFxaaStrength);
      }
    }
  }
  if (uUseAO == 1) c.rgb *= texture(uAO, uv).r;
  if (uBloomIntensity > 0.0) c.rgb += texture(uBloom, uv).rgb * uBloomIntensity;
  if (uToneMap == 1) c.rgb = toneMap(c.rgb * uExposure, uToneMode);
  // R3: リニア照明の結果を表示色へ。トーンマップの後、色調整等の前。
  if (uLinearOutput == 1) c.rgb = meLinearToSrgb(c.rgb);
  if (uGrade == 1) {
    // camera-finish.js colorGradeRGB と同じ式・同じ順序（トーンマップ後）
    vec3 gains = vec3(
      (1.0 + 0.15 * uGradeParams.z) * (1.0 + 0.08 * uGradeParams.w),
      (1.0 + 0.03 * uGradeParams.z) * (1.0 - 0.10 * uGradeParams.w),
      (1.0 - 0.15 * uGradeParams.z) * (1.0 + 0.08 * uGradeParams.w));
    c.rgb = (c.rgb * gains - 0.5) * uGradeParams.y + 0.5;
    float gl2 = lum(c.rgb);
    c.rgb = clamp(gl2 + (c.rgb - gl2) * uGradeParams.x, 0.0, 1.0);
  }
  if (uVignette == 1) {
    float aspect = uOutputResolution.x / max(uOutputResolution.y, 1.0);
    vec2 p = (uv - 0.5) * 2.0; p.x *= aspect;
    float dist = length(p) / length(vec2(aspect, 1.0)) * 1.41421356;
    float vt = clamp((dist - uVignetteParams.y) / max(uVignetteParams.z, 1e-4), 0.0, 1.0);
    c.rgb *= 1.0 - uVignetteParams.x * (vt * vt * (3.0 - 2.0 * vt));
  }
  if (uPosterize == 1) c.rgb = floor(c.rgb * uLevels + .5) / uLevels;
  if (uDither == 1) { float b[16] = float[16](0.,8.,2.,10.,12.,4.,14.,6.,3.,11.,1.,9.,15.,7.,13.,5.); ivec2 q = ivec2(gl_FragCoord.xy) & ivec2(3); float d = (b[q.y * 4 + q.x] / 16. - .5) * uDitherStrength; c.rgb += d; }
  if (uOutline == 1) { vec2 tt = 1.0 / uResolution; float ee = abs(lum(texture(uSource, uv + vec2(tt.x, 0.)).rgb) - lum(texture(uSource, uv - vec2(tt.x, 0.)).rgb)) + abs(lum(texture(uSource, uv + vec2(0., tt.y)).rgb) - lum(texture(uSource, uv - vec2(0., tt.y)).rgb)); if (ee > uEdge) c.rgb = uOutlineColor; }
  ${body.join('\n')}
  outColor = vec4(clamp(c.rgb, 0., 1.), c.a);
}`;
    if (!this._postProgram || this._postRevision !== pipe.revision) {
      if (this._postProgram) gl.deleteProgram(this._postProgram);
      const compile = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new MassiveEngineError(gl.getShaderInfoLog(s) || 'post shader compile failed', 'E_SHADER'); return s; };
      const a = compile(gl.VERTEX_SHADER, `#version 300 es\nvoid main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.0-1.0,0,1);}`), b = compile(gl.FRAGMENT_SHADER, fs), p = gl.createProgram();
      gl.attachShader(p, a); gl.attachShader(p, b); gl.linkProgram(p); gl.deleteShader(a); gl.deleteShader(b);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new MassiveEngineError(gl.getProgramInfoLog(p) || 'post shader link failed', 'E_SHADER');
      this._postProgram = p; this._postRevision = pipe.revision;
    }
    const get = n => gl.getUniformLocation(this._postProgram, n);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.disable(gl.BLEND); gl.useProgram(this._postProgram); gl.bindVertexArray(this._postVao);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform1i(get('uSource'), 0); gl.uniform1i(get('uSourceAlphaOne'), sourceTex ? 1 : 0); gl.uniform2f(get('uResolution'), w, h); gl.uniform2f(get('uOutputResolution'), this.canvas.width, this.canvas.height);
    // Bloom は unit 3（unit 1 は影が使うため）
    gl.uniform1i(get('uBloom'), 3); gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, bloomTex || srcTex);
    gl.uniform1f(get('uBloomIntensity'), bloom.enabled ? bloom.intensity : 0);
    gl.uniform1i(get('uLinearOutput'), linear ? 1 : 0);
    gl.uniform1i(get('uToneMap'), tone.enabled ? 1 : 0); gl.uniform1f(get('uExposure'), tone.exposure || 1); gl.uniform1i(get('uToneMode'), tone.mode === 'reinhard' ? 1 : tone.mode === 'filmic' ? 2 : 0);
    gl.uniform1i(get('uAO'), 6); gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, aoTex); gl.uniform1i(get('uUseAO'), aoTex ? 1 : 0);
    // R5: SSR は unit 2、Gバッファは unit 4（ポストパス内）
    gl.uniform1i(get('uSSR'), 2); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, ssrTex || srcTex);
    gl.uniform1i(get('uGBuffer'), 4); gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, t.gbuffer || srcTex);
    gl.uniform1i(get('uUseSsr'), ssrTex ? 1 : 0); gl.uniform1f(get('uSsrIntensity'), ssr.intensity);
    // R8: ボリュメトリクスは unit 5（散乱光）と unit 7（透過率）
    gl.uniform1i(get('uVolInscatter'), 5); gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, volTex ? volTex.inscatter : srcTex);
    gl.uniform1i(get('uVolTransmittance'), 7); gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, volTex ? volTex.transmittance : srcTex);
    gl.uniform1i(get('uUseVolumetric'), volTex ? 1 : 0);
    // 段階5: 深度は unit 1（ポストパス内。AO unit6 / bloom unit3 の既存割当は維持）
    gl.uniform1i(get('uDepth'), 1); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, t.depth);
    gl.uniform1i(get('uFxaa'), fxaaOn ? 1 : 0); gl.uniform1f(get('uFxaaStrength'), aa.strength);
    gl.uniform1i(get('uDof'), dofOn ? 1 : 0);
    gl.uniform4f(get('uDofParams'), dof.focusDistance, dof.focusRange, dof.aperture, 0);
    gl.uniform2f(get('uDofLens'), dof.focalLength, dof.maxBlur);
    gl.uniform2f(get('uCamNearFar'), this._camera ? this._camera.near : 0.1, this._camera ? this._camera.far : 2000);
    gl.uniform1i(get('uMotion'), motionOn ? 1 : 0);
    gl.uniform2f(get('uMotionParams'), motion.strength, motion.shutter);
    gl.uniform1i(get('uMotionSamples'), motion.samples);
    // 物体速度は unit 8（ポストパス内）
    gl.uniform1i(get('uVelocityTex'), 8); gl.activeTexture(gl.TEXTURE8);
    gl.bindTexture(gl.TEXTURE_2D, motion.velocityBuffer && this._velocityTex ? this._velocityTex : srcTex);
    gl.uniform1i(get('uUseVelocity'), motion.velocityBuffer && this._velocityTex ? 1 : 0);
    gl.uniform1i(get('uVelocityEncoded'), this._velocityEncoded ? 1 : 0);
    if (motionOn) {
      gl.uniformMatrix4fv(get('uPrevViewProj'), false, Float32Array.from(this._prevViewProjection));
      gl.uniformMatrix4fv(get('uInvViewProj'), false, Float32Array.from(this._invViewProjection));
    }
    gl.uniform1i(get('uGrade'), grade.enabled ? 1 : 0);
    gl.uniform4f(get('uGradeParams'), gradeValues.saturation, gradeValues.contrast, gradeValues.temperature, gradeValues.tint);
    gl.uniform1i(get('uVignette'), vignette.enabled && vignette.strength > 0 ? 1 : 0);
    gl.uniform3f(get('uVignetteParams'), vignette.strength, vignette.radius, vignette.softness);
    const po = effect('posterize'), di = effect('dithering'), pi = effect('pixelation'), ou = effect('outline');
    gl.uniform1i(get('uPosterize'), po.enabled ? 1 : 0); gl.uniform1f(get('uLevels'), po.levels || 6);
    gl.uniform1i(get('uDither'), di.enabled ? 1 : 0); gl.uniform1f(get('uDitherStrength'), di.strength || 0);
    gl.uniform1i(get('uPixelate'), pi.enabled ? 1 : 0); gl.uniform1f(get('uPixelSize'), pi.pixelSize || 1);
    gl.uniform1i(get('uOutline'), ou.enabled ? 1 : 0); gl.uniform1f(get('uEdge'), ou.threshold || .12); gl.uniform3fv(get('uOutlineColor'), ou.color || [0, 0, 0]);
    for (const [n, v, type] of bindings) { const loc = get(n); if (type === 'float') gl.uniform1f(loc, v); else gl['uniform' + type.slice(-1) + 'fv'](loc, v); }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE8); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindVertexArray(null); gl.depthMask(true); gl.enable(gl.DEPTH_TEST);
    this._st.prog = null; this._st.vao = null; this._st.depthTest = true; this._st.depthWrite = true; this._invalidateTexState();
    this.stats.drawCalls++; this.stats.triangles++;
  }

  /* ---------- ジオメトリ ---------- */
  _buf(target, data, usage = this.gl.STATIC_DRAW) { const gl = this.gl, b = gl.createBuffer(); gl.bindBuffer(target, b); gl.bufferData(target, data, usage); return b; }
  _geo(geo) {
    let g = geo._gpu.get(this);
    if (g && g.version === geo.version) return g;
    const gl = this.gl;
    if (g) this._releaseGeo(g);
    g = { version: geo.version, bytes: geo.byteSize, mode: geo.mode === 'lines' ? gl.LINES : gl.TRIANGLES, bufs: [], index: null, indexType: 0, count: geo.indexCount };
    const vao = g.vao = gl.createVertexArray(); gl.bindVertexArray(vao); this._st.vao = vao;
    const attr = (loc, data, size) => { if (!data) return; const b = this._buf(gl.ARRAY_BUFFER, data); g.bufs.push(b); g.attribBufs = g.attribBufs || {}; g.attribBufs[loc] = [b, size]; gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0); };
    attr(0, geo.positions, 3); attr(1, geo.normals, 3); attr(2, geo.uvs, 2); attr(3, geo.colors, 3); attr(10, geo.tangents, 4); if (geo.morph) attr(9, geo.morph, 1);
    if (geo.indices) { g.index = this._buf(gl.ELEMENT_ARRAY_BUFFER, geo.indices); g.indexType = geo.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT; }
    gl.bindVertexArray(null); this._st.vao = null;
    this._bytes.geo += g.bytes; geo._gpu.set(this, g); this._resources.add(geo); this.stats.geometries = this._countRes('geo');
    return g;
  }
  /** 1.5: 描画の前にジオメトリを GPU へ登録（アップロード）しておく。大量のチャンクが同じフレームで初めて描画されたときの一瞬の停止を避けるために使う。 */
  uploadGeometry(geo) { if (this.disposed || this.lost || this.gl.isContextLost()) return false; this._geo(geo); return true; }
  _releaseGeo(g) { const gl = this.gl; if (!gl.isContextLost()) { for (const b of g.bufs) gl.deleteBuffer(b); if (g.index) gl.deleteBuffer(g.index); gl.deleteVertexArray(g.vao); } this._bytes.geo -= g.bytes; }
  _freeGeometry(geo) { const g = geo._gpu.get(this); if (g) { this._releaseGeo(g); geo._gpu.delete(this); this._resources.delete(geo); if (this._st.vao === g.vao) this._st.vao = null; this.stats.geometries = this._countRes('geo'); } }
  _countRes(kind) { let n = 0; for (const r of this._resources) { if (kind === 'geo' && r.positions) n++; else if (kind === 'tex' && r.wrapS) n++; } return n; }

  /* ---------- テクスチャ ---------- */
  _whiteTex() {
    if (this._white) return this._white; const gl = this.gl, t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE5); // 作成・アップロード専用ユニット（描画用ユニット 0〜4 の状態を壊さない）
    gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this._invalidateTexState(); return (this._white = t);
  }
  /* R10: 透過率LUT（Float32 RGB）を RGBA8 テクスチャへ。lut オブジェクトが
     変わったときだけ再アップロードする。 */
  _atmoLutTexture(lut) {
    if (this._atmoLutTex && this._atmoLutKey === lut) return this._atmoLutTex;
    const gl = this.gl;
    if (!this._atmoLutTex) this._atmoLutTex = gl.createTexture();
    const { width, height, data } = lut;
    const bytes = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      bytes[i * 4] = Math.max(0, Math.min(255, Math.round(data[i * 3] * 255)));
      bytes[i * 4 + 1] = Math.max(0, Math.min(255, Math.round(data[i * 3 + 1] * 255)));
      bytes[i * 4 + 2] = Math.max(0, Math.min(255, Math.round(data[i * 3 + 2] * 255)));
      bytes[i * 4 + 3] = 255;
    }
    gl.activeTexture(gl.TEXTURE5); // アップロード専用ユニット
    gl.bindTexture(gl.TEXTURE_2D, this._atmoLutTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this._atmoLutKey = lut;
    this._invalidateTexState();
    return this._atmoLutTex;
  }
  /** 二重散乱 LUT テクスチャ（RGBA8、F を 0.5 倍で格納。unit13 用）。
   *  暗部・明部の階調は粗い（PARTIAL。透過率 LUT と同じ扱い）。 */
  _atmoMsLutTexture(lut) {
    if (this._atmoMsLutTex && this._atmoMsLutKey === lut) return this._atmoMsLutTex;
    const gl = this.gl;
    if (!this._atmoMsLutTex) this._atmoMsLutTex = gl.createTexture();
    const { width, height, data } = lut;
    const bytes = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      bytes[i * 4] = Math.max(0, Math.min(255, Math.round(data[i * 3] * 0.5 * 255)));
      bytes[i * 4 + 1] = Math.max(0, Math.min(255, Math.round(data[i * 3 + 1] * 0.5 * 255)));
      bytes[i * 4 + 2] = Math.max(0, Math.min(255, Math.round(data[i * 3 + 2] * 0.5 * 255)));
      bytes[i * 4 + 3] = 255;
    }
    gl.activeTexture(gl.TEXTURE5); // アップロード専用ユニット
    gl.bindTexture(gl.TEXTURE_2D, this._atmoMsLutTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this._atmoMsLutKey = lut;
    this._invalidateTexState();
    return this._atmoMsLutTex;
  }
  _invalidateTexState() { this._st.tex0 = this._st.tex1 = this._st.tex2 = this._st.tex3 = this._st.tex4 = null; this._st.cube4 = this._st.cube14 = this._st.cube15 = null; }
  /**
   * キューブマップIBL用テクスチャ（EnvironmentMap.texture の cubeMipLevels）。
   * 面順 +X,-X,+Y,-Y,+Z,-Z、flipYなし。rgbe8 は RGBA8、rgba16f は
   * RGBA16F/HALF_FLOAT（半精度の線形フィルタは WebGL2 コア）。
   */
  _texCube(tex) {
    if (!tex || !tex.cubeMipLevels) return null;
    let g = tex._gpu.get(this);
    if (g && g.cubeHandle && g.cubeVersion === tex.version) return g.cubeHandle;
    const gl = this.gl;
    if (!g) { g = { handle: gl.createTexture(), version: -1, bytes: 0 }; tex._gpu.set(this, g); this._resources.add(tex); }
    if (!g.cubeHandle) g.cubeHandle = gl.createTexture();
    gl.activeTexture(gl.TEXTURE5); // アップロード専用ユニット
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, g.cubeHandle);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    const half = tex.cubeFormat === 'rgba16f';
    tex.cubeMipLevels.forEach((lv, level) => {
      lv.faces.forEach((f, face) => {
        if (half) gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, level, gl.RGBA16F, f.width, f.height, 0, gl.RGBA, gl.HALF_FLOAT, f.data);
        else gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, level, gl.RGBA8, f.width, f.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, f.data);
      });
    });
    const levels = tex.cubeMipLevels.length;
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_BASE_LEVEL, 0);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAX_LEVEL, levels - 1);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    g.cubeVersion = tex.version;
    this._bytes.tex += tex.byteSize - g.bytes; g.bytes = tex.byteSize; this.stats.textures = this._countRes('tex');
    this._invalidateTexState();
    return g.cubeHandle;
  }
  _bindCubeTex(unit, handle) { const k = 'cube' + unit; if (this._st[k] !== handle) { const gl = this.gl; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_CUBE_MAP, handle); this._st[k] = handle; } }
  _tex(tex) {
    if (!tex.ready) return this._whiteTex();
    let g = tex._gpu.get(this);
    if (g && g.version === tex.version) return g.handle;
    const gl = this.gl, W = WRAP(gl);
    if (!g) { g = { handle: gl.createTexture(), version: -1, bytes: 0 }; tex._gpu.set(this, g); this._resources.add(tex); }
    gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, g.handle);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, tex.flipY ? 1 : 0);
    const s = tex.source;
    if (s.data) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, tex.width, tex.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, s.data instanceof Uint8Array ? s.data : new Uint8Array(s.data.buffer, s.data.byteOffset, s.data.length));
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, s);
    const mip = tex.minFilter === 'mipmap';
    if (mip && tex.mipLevels && tex.mipLevels.length > 1) {
      // 事前計算ミップ（GGX事前フィルタ等）をそのまま使う。level0 は上で転送済み。
      for (let i = 1; i < tex.mipLevels.length; i++) { const lv = tex.mipLevels[i]; gl.texImage2D(gl.TEXTURE_2D, i, gl.RGBA, lv.width, lv.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, lv.data); }
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, 0);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, tex.mipLevels.length - 1);
    } else if (mip) { gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 1000); gl.generateMipmap(gl.TEXTURE_2D); }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : tex.minFilter === 'nearest' ? gl.NEAREST : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, tex.magFilter === 'nearest' ? gl.NEAREST : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, W[tex.wrapS] || gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, W[tex.wrapT] || gl.REPEAT);
    if (this._aniso && mip) gl.texParameterf(gl.TEXTURE_2D, this._aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(4, gl.getParameter(this._aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    this._bytes.tex += tex.byteSize - g.bytes; g.bytes = tex.byteSize; g.version = tex.version; this.stats.textures = this._countRes('tex');
    this._invalidateTexState();
    return g.handle;
  }
  _freeTexture(tex) { const g = tex._gpu.get(this); if (g) { if (!this.gl.isContextLost()) { this.gl.deleteTexture(g.handle); if (g.cubeHandle) this.gl.deleteTexture(g.cubeHandle); } this._bytes.tex -= g.bytes; tex._gpu.delete(this); this._resources.delete(tex); this.stats.textures = this._countRes('tex'); this._invalidateTexState(); } }
  _bindTex(unit, handle) { const k = 'tex' + unit; if (this._st[k] !== handle) { const gl = this.gl; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, handle); this._st[k] = handle; this.stats.stateChanges++; this.stats.textureBinds++; } }

  /* ---------- インスタンスメッシュ ---------- */
  _inst(mesh) {
    let ig = mesh._gpu.get(this);
    if (!ig) { ig = { chunks: [] }; mesh._gpu.set(this, ig); this._resources.add(mesh); }
    return ig;
  }
  _chunkGpu(mesh, ig, c) {
    let cg = ig.chunks[c];
    if (!cg) {
      const gl = this.gl, usage = mesh.dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW;
      cg = { matBuf: gl.createBuffer(), colBuf: gl.createBuffer(), vaos: [] };
      gl.bindBuffer(gl.ARRAY_BUFFER, cg.matBuf); gl.bufferData(gl.ARRAY_BUFFER, mesh.chunkSize * 64, usage);
      gl.bindBuffer(gl.ARRAY_BUFFER, cg.colBuf); gl.bufferData(gl.ARRAY_BUFFER, mesh.chunkSize * 16, usage);
      this._bytes.inst += mesh.chunkSize * 80; ig.chunks[c] = cg; mesh.chunks[c].uploadDirty = true; mesh.chunks[c].dLo = 0; mesh.chunks[c].dHi = mesh.chunkSize; // 新しいバッファは全体を転送
    }
    return cg;
  }
  _uploadChunk(mesh, c, cg) {
    const gl = this.gl, t0 = now(), ch = mesh.chunks[c], s = c * mesh.chunkSize, n = Math.min(mesh.chunkSize, mesh.count - s);
    // 変更のあった範囲 [lo, hi) だけを転送する（全体が変わったときは全体）
    const lo = Math.max(0, Math.min(ch.dLo, n)), hi = Math.min(n, Math.max(ch.dHi, lo)), cnt = hi - lo;
    if (cnt > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, cg.matBuf); gl.bufferSubData(gl.ARRAY_BUFFER, lo * 64, mesh.matrices, (s + lo) * 16, cnt * 16);
      gl.bindBuffer(gl.ARRAY_BUFFER, cg.colBuf); gl.bufferSubData(gl.ARRAY_BUFFER, lo * 16, mesh.colors, (s + lo) * 4, cnt * 4);
      this.stats.uploadBytes += cnt * 80;
    }
    ch.uploadDirty = false; ch.dLo = 0; ch.dHi = 0; this.stats.uploadMs += now() - t0;
  }
  _chunkVao(cg, level, g) {
    const gl = this.gl; let e = cg.vaos[level];
    if (e && e.geo === g) return e.vao;
    if (e) gl.deleteVertexArray(e.vao);
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    for (const loc in g.attribBufs) { const [b, size] = g.attribBufs[loc]; gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.enableVertexAttribArray(+loc); gl.vertexAttribPointer(+loc, size, gl.FLOAT, false, 0, 0); }
    if (g.index) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.index);
    gl.bindBuffer(gl.ARRAY_BUFFER, cg.matBuf);
    for (let k = 0; k < 4; k++) { gl.enableVertexAttribArray(4 + k); gl.vertexAttribPointer(4 + k, 4, gl.FLOAT, false, 64, k * 16); gl.vertexAttribDivisor(4 + k, 1); }
    gl.bindBuffer(gl.ARRAY_BUFFER, cg.colBuf); gl.enableVertexAttribArray(8); gl.vertexAttribPointer(8, 4, gl.FLOAT, false, 16, 0); gl.vertexAttribDivisor(8, 1);
    gl.bindVertexArray(null); this._st.vao = null;
    cg.vaos[level] = { vao, geo: g }; return vao;
  }
  _freeInstanced(mesh) {
    const ig = mesh._gpu.get(this); if (!ig) return; const gl = this.gl;
    if (!gl.isContextLost()) for (const cg of ig.chunks) if (cg) { gl.deleteBuffer(cg.matBuf); gl.deleteBuffer(cg.colBuf); for (const e of cg.vaos) if (e) gl.deleteVertexArray(e.vao); }
    for (const cg of ig.chunks) if (cg) this._bytes.inst -= mesh.chunkSize * 80;
    mesh._gpu.delete(this); this._resources.delete(mesh); this._st.vao = null;
  }

  /* ---------- シャドウマップ ---------- */
  _ensureShadow(size) {
    const gl = this.gl;
    if (this._shadow && this._shadow.size === size && !this._shadow.array) return this._shadow;
    this._freeShadow();
    const tex = gl.createTexture(); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, size, size, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    const fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
    gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) { gl.deleteTexture(tex); gl.deleteFramebuffer(fbo); this._shadowFailed = true; return null; }
    this._bytes.shadow = size * size * 4;
    return (this._shadow = { tex, fbo, size });
  }
  /** 1.5: Cascaded Shadow Maps 用の深度テクスチャ配列（layers 枚）。作れない／フレームバッファ不完全なら null（呼び出し側は単一シャドウマップへ戻る）。 */
  _ensureShadowArray(size, layers) {
    const gl = this.gl; if (this._shadow && this._shadow.size === size && this._shadow.layers === layers) return this._shadow;
    this._freeShadow();
    const tex = gl.createTexture(); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.DEPTH_COMPONENT24, size, size, layers, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    const fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, tex, 0, 0); gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE; gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok || gl.getError() !== gl.NO_ERROR) { gl.deleteTexture(tex); gl.deleteFramebuffer(fbo); this._csmFailed = true; return null; }
    this._bytes.shadow = size * size * 4 * layers; return (this._shadow = { tex, fbo, size, layers, array: true });
  }
  _freeShadow() { const s = this._shadow; if (!s) return; if (!this.gl.isContextLost()) { this.gl.deleteTexture(s.tex); this.gl.deleteFramebuffer(s.fbo); } this._shadow = null; this._bytes.shadow = 0; this._st.tex1 = null; }
  get shadowSupported() { return !this._shadowFailed; }

  /** 1.5: Cascaded Shadow Maps。視錐台をカメラからの距離で nC 枚に分け、それぞれを 1 枚の深度テクスチャ配列の層へ描く。近いほど高解像度。 */
  _renderCascades(S, caster, camera, lists, base, size, nC) {
    const gl = this.gl, sh = caster.shadow, cam = base.cam, d = caster.direction, dl = Math.hypot(d[0], d[1], d[2]) || 1, L = [d[0] / dl, d[1] / dl, d[2] / dl];
    let fx = -camera._world[8], fy = -camera._world[9], fz = -camera._world[10]; const fl = Math.hypot(fx, fy, fz) || 1; fx /= fl; fy /= fl; fz /= fl;
    const aspect = this.canvas.width / Math.max(1, this.canvas.height), diag = Math.hypot(1, aspect) * Math.tan(camera.fov * Math.PI / 360), D = sh.distance > 0 ? sh.distance : sh.extent * 1.5;
    const splits = [], mats = new Float32Array(64), sp = new Float32Array(4), sc = new Float32Array(4), sd = new Float32Array(4), sf = new Float32Array(4), sdr = new Float32Array(4);
    for (let i = 0; i < nC; i++) splits.push(sh.cascadeSplits && sh.cascadeSplits[i] > 0 ? sh.cascadeSplits[i] : D * Math.pow((i + 1) / nC, 2));
    gl.bindFramebuffer(gl.FRAMEBUFFER, S.fbo); gl.viewport(0, 0, size, size); gl.colorMask(false, false, false, false);
    gl.depthMask(true); this._st.depthWrite = true; gl.enable(gl.DEPTH_TEST); this._st.depthTest = true; gl.disable(gl.BLEND); this._st.blend = false; gl.enable(gl.CULL_FACE); this._st.cull = true;
    gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(2, 4);
    let r0 = 1;
    for (let i = 0; i < nC; i++) {
      const n = i ? splits[i - 1] : camera.near, f = splits[i], mid = (n + f) / 2, r = Math.max(1, Math.ceil(Math.hypot((f - n) / 2, f * diag))); if (i === 0) r0 = r;
      const c = [cam[0] + fx * mid, cam[1] + fy * mid, cam[2] + fz * mid];
      mat4.lookAt(_lv, [c[0] - L[0] * (r * 2 + D), c[1] - L[1] * (r * 2 + D), c[2] - L[2] * (r * 2 + D)], c, Math.abs(L[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0]);
      mat4.ortho(_lp, -r, r, -r, r, 0.01, r * 4.5 + D); mat4.multiply(_lvp, _lp, _lv); // D: 範囲外の光源側にある物体の影も落とす
      const cw = vec3.transformMat4(new Float64Array(3), c, _lvp), tx = cw[0] * 0.5 * size, ty = cw[1] * 0.5 * size; // テクセルスナップ（揺れ防止）
      _lvp[12] += (Math.round(tx) - tx) / (0.5 * size); _lvp[13] += (Math.round(ty) - ty) / (0.5 * size);
      mat4.multiply(_sm, _bias, _lvp); mats.set(_sm, i * 16); sp[i] = f; sc[i] = Math.min(r / r0, Math.max(1, r / sh.extent * 1.5)); sd[i] = sc[i] * (r * 4.5) / (r * 4.5 + D); sf[i] = r * 2; sdr[i] = r * 4.5 + D; // バイアスはテクセル実寸に合わせて上限を付ける（影が離れるのを防ぐ）。sf/sdr は R6 PCSS のワールド換算用
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, S.tex, 0, i); gl.clear(gl.DEPTH_BUFFER_BIT); this._pass++;
      const sphere = [c[0], c[1], c[2], r * 1.75 + D], sctx = Object.assign({}, base, { vpF: Float32Array.from(_lvp) });
      for (const m of lists.meshes) {
        if (!m.castShadow || m.material.transparent || m.material.alphaTest > 0 || m.geometry.mode !== 'triangles') continue;
        m.updateWorldBounds(); const cx = (m.wmin[0] + m.wmax[0]) / 2, cy = (m.wmin[1] + m.wmax[1]) / 2, cz = (m.wmin[2] + m.wmax[2]) / 2, rr = Math.hypot(m.wmax[0] - m.wmin[0], m.wmax[1] - m.wmin[1], m.wmax[2] - m.wmin[2]) / 2;
        const dx = cx - c[0], dy = cy - c[1], dz = cz - c[2], along = dx * L[0] + dy * L[1] + dz * L[2]; // 光の向きに沿った円柱で判定
        if (Math.hypot(dx - L[0] * along, dy - L[1] * along, dz - L[2] * along) > rr + r * 1.5 || along > rr + r * 2.5 || along < -(rr + r * 2 + D)) continue;
        this._drawMesh(m, sctx, true);
      }
      for (const m of lists.instanced) { if (m.castShadow && !m.material.transparent && m.geometry.mode === 'triangles') this._drawInstanced(m, sctx, true, sphere); }
    }
    for (let i = nC; i < 4; i++) { sp[i] = splits[nC - 1]; sf[i] = sf[nC - 1]; sdr[i] = sdr[nC - 1]; }
    gl.disable(gl.POLYGON_OFFSET_FILL); gl.colorMask(true, true, true, true); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    Object.assign(base, { shadowOn: true, cascadeMatF: mats, cascadeSplits: sp, cascadeScale: sc, cascadeDepth: sd, cascadeFrustum: sf, cascadeDepthRange: sdr, cascades: nC, shadowSize: size, shadowBias: sh.bias, normalBias: sh.normalBias });
  }

  /* ---------- 点光源・スポットの影（1枚の深度アトラス） ---------- */
  _ensureLocal(tile) {
    const gl = this.gl; if (this._local && this._local.tile === tile) return this._local;
    this._freeLocal(); const size = tile * LOCAL_TILES;
    const tex = gl.createTexture(); gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, size, size, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    const fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0); gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE; gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) { gl.deleteTexture(tex); gl.deleteFramebuffer(fbo); return null; }
    return (this._local = { tex, fbo, tile });
  }
  _freeLocal() { const s = this._local; if (!s) return; if (!this.gl.isContextLost()) { this.gl.deleteTexture(s.tex); this.gl.deleteFramebuffer(s.fbo); } this._local = null; }
  /** points / spots: 影を持つライト（上限内に絞り込み済み）。{ light, index(シェーダ上の番号) } */
  _renderLocalShadows(points, spots, lists, base, tile) {
    const gl = this.gl, S = this._ensureLocal(tile); if (!S) return false;
    gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, S.fbo); gl.colorMask(false, false, false, false);
    gl.depthMask(true); this._st.depthWrite = true; gl.enable(gl.DEPTH_TEST); this._st.depthTest = true; gl.disable(gl.BLEND); this._st.blend = false; gl.enable(gl.CULL_FACE); this._st.cull = true;
    gl.viewport(0, 0, tile * LOCAL_TILES, tile * LOCAL_TILES); gl.clear(gl.DEPTH_BUFFER_BIT); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 3);
    const draw = (slot, pos, dir, up, fovDeg, range) => {
      mat4.lookAt(_lv, pos, [pos[0] + dir[0], pos[1] + dir[1], pos[2] + dir[2]], up); mat4.perspective(_lp, fovDeg * Math.PI / 180, 1, 0.05, Math.max(0.1, range)); mat4.multiply(_lvp, _lp, _lv);
      mat4.multiply(_sm, _bias, _lvp); this._localMats.set(_sm, slot * 16);
      gl.viewport((slot % LOCAL_TILES) * tile, Math.floor(slot / LOCAL_TILES) * tile, tile, tile); this._pass++;
      const sctx = Object.assign({}, base, { vpF: Float32Array.from(_lvp) }), sphere = [pos[0], pos[1], pos[2], range];
      for (const m of lists.meshes) {
        if (!m.castShadow || m.material.transparent || m.material.alphaTest > 0 || m.geometry.mode !== 'triangles') continue;
        m.updateWorldBounds(); const cx = (m.wmin[0] + m.wmax[0]) / 2, cy = (m.wmin[1] + m.wmax[1]) / 2, cz = (m.wmin[2] + m.wmax[2]) / 2, rr = Math.hypot(m.wmax[0] - m.wmin[0], m.wmax[1] - m.wmin[1], m.wmax[2] - m.wmin[2]) / 2;
        if (Math.hypot(cx - pos[0], cy - pos[1], cz - pos[2]) > rr + range) continue;
        this._drawMesh(m, sctx, true);
      }
      for (const m of lists.instanced) if (m.castShadow && !m.material.transparent && m.geometry.mode === 'triangles') this._drawInstanced(m, sctx, true, sphere);
    };
    const faces = [[[1, 0, 0], [0, 1, 0]], [[-1, 0, 0], [0, 1, 0]], [[0, 1, 0], [0, 0, 1]], [[0, -1, 0], [0, 0, 1]], [[0, 0, 1], [0, 1, 0]], [[0, 0, -1], [0, 1, 0]]];
    let slot = 0;
    for (const { light, index } of points) {
      const pos = [light._world[12], light._world[13], light._world[14]]; this._pointShadow[index] = slot;
      for (const [dir, up] of faces) draw(slot++, pos, dir, up, 93, light.range); // 93度: 面の継ぎ目で PCF が外へ出ないよう少し広く
    }
    slot = MAX_SHADOW_POINT * 6;
    for (const { light, index } of spots) {
      const pos = [light._world[12], light._world[13], light._world[14]], d = light.direction, l = Math.hypot(d[0], d[1], d[2]) || 1, dir = [d[0] / l, d[1] / l, d[2] / l];
      this._spotX[index * 4 + 1] = slot; this._spotX[index * 4 + 2] = light.shadow.bias;
      this._spotX[index * 4 + 3] = Math.min(165, light.angle * 2 + 4); // PCSS の frustum 幅換算用
      draw(slot++, pos, dir, Math.abs(dir[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0], Math.min(165, light.angle * 2 + 4), light.range);
    }
    gl.disable(gl.POLYGON_OFFSET_FILL); gl.colorMask(true, true, true, true); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return true;
  }

  /* ---------- GPUタイマ ---------- */
  _timerBegin() {
    const t = this._timer; if (!t) return; const gl = this.gl;
    while (t.pending.length) { // 完了したものを回収
      const q = t.pending[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      t.pending.shift(); const disjoint = gl.getParameter(t.ext.GPU_DISJOINT_EXT);
      if (!disjoint) this.stats.gpuMs = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
      gl.deleteQuery(q);
    }
    if (t.pending.length < 3) { t.active = gl.createQuery(); gl.beginQuery(t.ext.TIME_ELAPSED_EXT, t.active); }
  }
  _timerEnd() { const t = this._timer; if (t && t.active) { this.gl.endQuery(t.ext.TIME_ELAPSED_EXT); t.pending.push(t.active); t.active = null; } }

  /* ---------- 描画 ---------- */
  _renderState(mat, transparent) {
    const gl = this.gl, st = this._st, dt = mat.depthTest, dw = mat.depthWrite, bl = transparent, cu = !mat.doubleSided;
    if (st.depthTest !== dt) { dt ? gl.enable(gl.DEPTH_TEST) : gl.disable(gl.DEPTH_TEST); st.depthTest = dt; this.stats.stateChanges++; }
    if (st.depthWrite !== dw) { gl.depthMask(dw); st.depthWrite = dw; this.stats.stateChanges++; }
    if (st.blend !== bl) { bl ? gl.enable(gl.BLEND) : gl.disable(gl.BLEND); st.blend = bl; this.stats.stateChanges++; }
    // R5: WebGL2 に disablei/colorMaski は無い。透明パスでは drawBuffers を色だけに絞る（drawLists 側）
    if (bl) { const add = mat.blending === 'additive'; if (st.additive !== add) { add ? gl.blendFunc(gl.SRC_ALPHA, gl.ONE) : gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); st.additive = add; this.stats.stateChanges++; } }
    if (st.cull !== cu) { cu ? gl.enable(gl.CULL_FACE) : gl.disable(gl.CULL_FACE); st.cull = cu; this.stats.stateChanges++; }
  }
  _flagsFor(mesh, geo, mat, instanced, shadowRecv) {
    const normalMap = !!(mat.normalMap && !mat.unlit);
    // R2: このオブジェクト位置で効く反射プローブ（最大2つ）。捕捉中は無効（再帰防止）。
    // R9: プローブ間接光は PBR だけでなく非PBR拡散にも効く（色移り）。
    // 水・鏡は専用反射のため対象外、ガラスは従来どおり対象。
    const probeTarget = !mat.unlit && geo.mode !== 'lines' && (!mat.surface || mat.surface.type === 'glass');
    this._curProbes = (!this._capturingProbe && probeTarget && this._probes.length)
      ? selectReflectionProbes(this._probes, [mesh._world[12], mesh._world[13], mesh._world[14]])
      : [];
    const hasProbe = this._curProbes.length > 0;
    // キューブ直接サンプルは、選ばれた全プローブがキューブを持つときだけ
    // （2DとCubeのサンプラーを同じユニットへ混ぜられないため。混在時は
    // 従来の equirect 経路で正しく描く。PARTIAL）
    const probeCube = hasProbe && this._curProbes.every(x => x.probe.environment.cubeMap);
    const envCube = !!(this._env && this._env.cubeMap);
    const lut = (this._env && this._env.brdfLut) || (hasProbe && this._curProbes[0].probe.environment.brdfLut);
    // R13: 異方性は PBR 直接光のみ（水・ガラス・鏡の表面シェーダは対象外）。
    // anisotropy=0 / 恒等UV ではフラグが立たず従来シェーダと完全同一。
    // 高速路: 異方性なし+恒等UV（既定の大多数）では正規化オブジェクトを作らない。
    const rawRepeat = mat.mapRepeat, rawOffset = mat.mapOffset;
    const uvIdentityRaw = (!rawRepeat || (rawRepeat[0] === 1 && rawRepeat[1] === 1))
      && (!rawOffset || (rawOffset[0] === 0 && rawOffset[1] === 0)) && !mat.mapRotation;
    const anisoSettings = (mat.anisotropy > 0 || !uvIdentityRaw) ? normalizeAnisotropySettings(mat) : null;
    const aniso = !!(mat.pbr && !mat.unlit && !mat.surface && anisoSettings && anisoSettings.anisotropy > 0);
    const pbrMaps = !!(mat.pbr && !mat.unlit && (mat.roughnessMap || mat.metallicMap || mat.aoMap || mat.emissiveMap));
    const uvTransform = !!((mat.map || normalMap || pbrMaps) && anisoSettings && !isIdentityUvTransform(anisoSettings));
    return { INSTANCED: instanced, MAP: !!(mat.map), VCOLOR: !!(mat.vertexColors && geo.colors), UNLIT: mat.unlit || geo.mode === 'lines', ALPHATEST: mat.alphaTest > 0, SHADOW_RECV: !!(shadowRecv && mesh.receiveShadow && !mat.unlit), CSM: !!(shadowRecv && mesh.receiveShadow && !mat.unlit && this._csmN > 1), MORPH: !!(geo.morph && mesh.morphRange), FADE: mesh.fade !== undefined && mesh.fade !== null && !mat.transparent, FOG: !!(this._fog && !mesh.skipFog), PBR: !!(mat.pbr && !mat.unlit), NORMALMAP: normalMap, TANGENT: !!((normalMap || aniso) && geo.tangents), ANISO: aniso, UVTRANSFORM: uvTransform, IBL: !!((this._env || hasProbe) && mat.pbr && !mat.unlit && geo.mode !== 'lines'), ENV_CUBE: !!(envCube && mat.pbr && !mat.unlit && geo.mode !== 'lines'), PROBE_CUBE: probeCube, BRDFLUT: !!(lut && mat.pbr && !mat.unlit), PROBE: hasProbe, PBRMAPS: pbrMaps, SURFACE: !!(mat.surface && !mat.unlit), GERSTNER: !!(mat.surface && mat.surface.type === 'water' && !mat.unlit && (mat.surface.settings.gerstnerStrength ?? 1) > 0 && (mat.surface.settings.waveAmplitude ?? 0.08) > 0), SPOT: !!(this._nSpot && !mat.unlit && geo.mode !== 'lines'), LSHADOW: !!(this._localOn && mesh.receiveShadow && !mat.unlit && geo.mode !== 'lines'), SUNDISC: !!(mat.sunDisc && mat.sunDisc.enabled), PHYSKY: !!(mat.physicalSky && mat.physicalSky.enabled && mat.physicalSky.lut),
      SSR_GBUFFER: !!this._ssrActive,
      AO_INDIRECT: !!(this._aoIndirectTex && !mat.unlit && !mat.transparent && geo.mode !== 'lines' && !mat.surface),
      PCSS: !!(shadowRecv && mesh.receiveShadow && !mat.unlit && this._pcssOn),
      LOCAL_PCSS: !!(this._localOn && mesh.receiveShadow && !mat.unlit && geo.mode !== 'lines' && this._localPcssOn),
      WIND: !!(Number.isFinite(mat.windStrength) && mat.windStrength > 0 && !mat.surface && geo.mode !== 'lines'),
      LINEAR: !!this._linear,
      MAP_SRGB: !!(this._linear && mat.map && mat.map.colorSpace !== 'linear'),
      EMISSIVE_SRGB: !!(this._linear && mat.emissiveMap && mat.emissiveMap.colorSpace !== 'linear') };
  }
  /**
   * 環境の決定。優先順位: scene.environment（本格 IBL、段階2）>
   * scene.environmentAuto（空・地面・太陽を焼いた解析環境を自動生成）>
   * シェーダ内の解析近似（従来どおり）。
   * environmentAuto は true か上書きオプション（ibl.js ANALYTIC_ENV_DEFAULTS）。
   * 太陽・背景が変わったときだけ量子化キーで焼き直し、intensity は即時反映。
   */
  _updateAutoEnvironment(scene, sunLight) {
    if (scene.environment) { this._env = scene.environment; this.stats.environment = (scene.environment.prefiltered ? 'ibl-ggx' : 'ibl') + (scene.environment.cubeMap ? '-cube' : ''); return; }
    const auto = scene.environmentAuto;
    if (!auto) { this._env = null; this.stats.environment = 'analytic-shader'; return; }
    let sunDirection = null;
    if (sunLight) {
      const d = sunLight.direction, l = Math.hypot(d[0], d[1], d[2]) || 1;
      sunDirection = [-d[0] / l, -d[1] / l, -d[2] / l]; // 光の進む向き → 太陽へ向かう向き
    }
    const opts = deriveAnalyticEnvironment({
      background: scene.background,
      sunDirection,
      sunColor: sunLight ? sunLight.color : undefined,
      sunIntensity: sunLight ? sunLight.intensity : undefined,
      overrides: auto === true ? {} : auto,
    });
    if (this._linear) {
      // 解析環境の色は作者指定の表示色として導かれている。焼く前にリニアへ。
      for (const k of ['skyTop', 'skyHorizon', 'ground', 'groundHorizon', 'sunColor']) opts[k] = srgbToLinearRGB(opts[k]);
    }
    const key = analyticEnvironmentKey(opts);
    const wantCube = !!(auto && typeof auto === 'object' && auto.cubeMap);
    if (!this._autoEnv || key !== this._autoEnvKey || wantCube !== this._autoEnvCube) {
      if (this._autoEnv) this._autoEnv.dispose();
      this._autoEnv = EnvironmentMap.analytic({ ...opts, cubeMap: wantCube, cubeResolution: auto.cubeResolution, cubeFormat: auto.cubeFormat });
      this._autoEnvKey = key;
      this._autoEnvCube = wantCube;
    }
    this._autoEnv.intensity = opts.intensity;
    this._env = this._autoEnv;
    this.stats.environment = (this._autoEnv.prefiltered ? 'analytic-auto-ggx' : 'analytic-auto') + (this._autoEnv.cubeMap ? '-cube' : '');
  }
  /** R6: 影テクスチャをユニット1へ。PCSS 時は生深度を読むため比較モードを切り、
   *  NEAREST にする（手動PCFがフィルタを担う）。従来は比較モード+LINEAR（ハードウェアPCF）。
   *  どちらも標準 WebGL2 の texParameteri のみ。 */
  _bindShadowTex(array, pcss) {
    const gl = this.gl, target = array ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D;
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(target, this._shadow.tex); this._st.tex1 = null;
    gl.texParameteri(target, gl.TEXTURE_COMPARE_MODE, pcss ? gl.NONE : gl.COMPARE_REF_TO_TEXTURE);
    if (!pcss) gl.texParameteri(target, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    const filter = pcss ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, filter);
  }
  _setFrame(p, ctx) {
    if (p.pass === this._pass) return; p.pass = this._pass; const gl = this.gl, L = (n) => this._loc(p, n);
    gl.uniformMatrix4fv(L('u_viewProj'), false, ctx.vpF); gl.uniform1f(L('u_time'), ctx.time);
    if (p.flags.DEPTH_ONLY) return;
    gl.uniform3fv(L('u_ambient'), this._ambient); gl.uniform3f(L('u_cam'), ctx.cam[0], ctx.cam[1], ctx.cam[2]);
    if(p.flags.FOG){gl.uniform3fv(L('u_fogColor'),this._lin(this._fog.color));gl.uniform2f(L('u_fogRange'),this._fog.near,this._fog.far);gl.uniform1f(L('u_fogDensity'),this._fog.density);gl.uniform1f(L('u_fogHeightFalloff'),this._fog.heightFalloff||0);gl.uniform1f(L('u_fogBaseHeight'),this._fog.baseHeight||0);}
    gl.uniform1i(L('u_numDir'), this._nDir); gl.uniform3fv(L('u_dirDir'), this._dirL); gl.uniform3fv(L('u_dirColor'), this._dirC);
    gl.uniform1i(L('u_numPoint'), this._nPt); gl.uniform3fv(L('u_pointPos'), this._ptP); gl.uniform4fv(L('u_pointColor'), this._ptC);
    if (p.flags.IBL) {
      // 全体環境が無くプローブだけの場合も、ダミーを張って強さ0にする（プローブ側で上書きされる）
      const env = this._env;
      if (p.flags.ENV_CUBE && env) {
        gl.uniform1i(L('u_envCube'), 4); this._bindCubeTex(4, this._texCube(env.texture));
        gl.uniform1f(L('u_envMipCount'), env.cubeMipCount);
        gl.uniform4f(L('u_envParam'), env.cubeFormat === 'rgba16f' ? 0 : 1, 0, 0, 0);
      } else {
        gl.uniform1i(L('u_envMap'), 4); this._bindTex(4, env ? this._tex(env.texture) : this._whiteTex());
        gl.uniform1f(L('u_envMipCount'), env ? env.mipCount : 1);
        gl.uniform4f(L('u_envParam'), 1, 0, 0, 0);
      }
      gl.uniform3fv(L('u_envSh'), env ? env.sh : new Float32Array(27));
      gl.uniform1f(L('u_envIntensity'), env ? env.intensity : 0);
      if (p.flags.BRDFLUT) {
        const lut = (env && env.brdfLut) || (this._probes.find(pr => pr.environment && pr.environment.brdfLut) || {}).environment?.brdfLut;
        if (lut) { gl.uniform1i(L('u_brdfLut'), 13); this._bindTex(13, this._tex(lut)); }
      }
    }
    if (p.flags.SPOT) { gl.uniform1i(L('u_numSpot'), this._nSpot); gl.uniform4fv(L('u_spotPos'), this._spotP); gl.uniform4fv(L('u_spotDir'), this._spotD); gl.uniform4fv(L('u_spotColor'), this._spotC); gl.uniform4fv(L('u_spotParam'), this._spotX); }
    if (p.flags.LSHADOW) {
      gl.uniformMatrix4fv(L('u_localMats'), false, this._localMats); gl.uniform1fv(L('u_pointShadow'), this._pointShadow); gl.uniform1f(L('u_localSoft'), Math.max(0.0, this._shadowSoft)); gl.uniform1f(L('u_localDark'), this._shadowDark); gl.uniform1f(L('u_localTile'), this._local.tile);
      gl.uniform1i(L('u_localMap'), 8); gl.activeTexture(gl.TEXTURE8); gl.bindTexture(gl.TEXTURE_2D, this._local.tex); // unit7 は段階3 u_reflectTex 使用中のため 8 へ
      // 点・スポットPCSS時は生深度を読む（比較モードを切り NEAREST）。従来は比較+LINEAR。
      if (p.flags.LOCAL_PCSS) {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.NONE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.uniform4fv(L('u_pointPcss[0]'), this._pointPcss);
        gl.uniform4fv(L('u_spotPcss[0]'), this._spotPcss);
      } else {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      }
    }
    if (p.flags.SHADOW_RECV) {
      gl.uniform1f(L('u_shadowSoft'), this._shadowSoft); gl.uniform1f(L('u_shadowDark'), this._shadowDark);
      gl.uniform1f(L('u_normalBias'), ctx.normalBias); gl.uniform1f(L('u_shadowTexel'), 1 / ctx.shadowSize); gl.uniform1f(L('u_shadowBias'), ctx.shadowBias);
      if (p.flags.PCSS) gl.uniform4f(L('u_pcss'), this._pcss.lightSize, this._pcss.maxRadius, this._pcss.minRadius, 0);
      if (p.flags.CSM) {
        gl.uniformMatrix4fv(L('u_shadowMats'), false, ctx.cascadeMatF); gl.uniform4fv(L('u_cascadeSplits'), ctx.cascadeSplits); gl.uniform4fv(L('u_cascadeScale'), ctx.cascadeScale); gl.uniform4fv(L('u_cascadeDepth'), ctx.cascadeDepth); gl.uniform1i(L('u_numCascades'), ctx.cascades);
        if (p.flags.PCSS) { gl.uniform4fv(L('u_cascadeFrustum'), ctx.cascadeFrustum); gl.uniform4fv(L('u_cascadeDepthRange'), ctx.cascadeDepthRange); }
        gl.uniform1i(L('u_shadowMap'), 1); this._bindShadowTex(true, !!p.flags.PCSS);
      } else {
        gl.uniformMatrix4fv(L('u_shadowMat'), false, ctx.shadowMatF);
        if (p.flags.PCSS) gl.uniform2f(L('u_shadowFrustum'), ctx.shadowFrustumWidth, ctx.shadowDepthRange);
        gl.uniform1i(L('u_shadowMap'), 1); this._bindShadowTex(false, !!p.flags.PCSS);
      }
    }
  }
  /**
   * 材質 uniform の値スナップショット。直前と同じ (program, material, depth) で
   * 値も不変なら再送を省く（不透明は材質順ソート済みなので同一材質が連続する）。
   * 位置依存・時間依存のもの（PROBE / AO_INDIRECT / SURFACE / PHYSKY / SUNDISC）は
   * キャッシュ対象外。テクスチャ bind はヒット時も _bindTex で再主張する
   * （状態キャッシュ済みなら GL 呼び出しなし、他パスに潰されていたら張り直す）。
   */
  _materialSnapshot(mat) {
    const tex = t => t ? t.id + '.' + t.version : '-';
    const rep = mat.mapRepeat, off = mat.mapOffset, wd = mat.windDirection;
    return [
      this._linear ? 1 : 0, mat.colorSpace || '',
      mat.color[0], mat.color[1], mat.color[2], mat.emissive[0], mat.emissive[1], mat.emissive[2],
      mat.opacity, mat.specular, mat.shininess, mat.alphaTest,
      mat.metallic, mat.roughness, mat.envMapIntensity, mat.clearcoat, mat.clearcoatRoughness,
      mat.normalScale, mat.anisotropy, mat.anisotropyRotation, mat.mapRotation, mat.ssr,
      rep ? rep[0] : 1, rep ? rep[1] : 1, off ? off[0] : 0, off ? off[1] : 0,
      mat.windStrength, mat.windGust, mat.windFrequency, mat.windHeight, mat.windLeafFlutter,
      wd ? wd[0] : 1, wd ? wd[1] : 0,
      tex(mat.map), tex(mat.normalMap), tex(mat.roughnessMap), tex(mat.metallicMap), tex(mat.aoMap), tex(mat.emissiveMap)
    ];
  }
  _setMaterial(p, mat, depth) {
    // 深度パスで送るのは風 uniform だけ。風が無ければ何もしない。
    if (depth && !p.flags.WIND) return;
    const gl = this.gl, L = n => this._loc(p, n);
    const cacheable = !mat.surface && !p.flags.PHYSKY && !p.flags.SUNDISC && !p.flags.PROBE && !p.flags.AO_INDIRECT;
    if (cacheable) {
      const snap = this._materialSnapshot(mat);
      const c = this._matCache;
      if (c && c.p === p && c.mat === mat && c.depth === !!depth
        && c.snap.length === snap.length && c.snap.every((v, i) => v === snap[i])) {
        this.stats.materialCacheHits++;
        if (!depth) {
          if (p.flags.PBRMAPS) {
            this._bindTex(9, mat.roughnessMap ? this._tex(mat.roughnessMap) : this._whiteTex());
            this._bindTex(10, mat.metallicMap ? this._tex(mat.metallicMap) : this._whiteTex());
            this._bindTex(11, mat.aoMap ? this._tex(mat.aoMap) : this._whiteTex());
            this._bindTex(12, mat.emissiveMap ? this._tex(mat.emissiveMap) : this._whiteTex());
          }
          if (p.flags.NORMALMAP) this._bindTex(2, this._tex(mat.normalMap));
          if (mat.map) this._bindTex(0, this._tex(mat.map));
        }
        return;
      }
      this.stats.materialCacheMisses++;
      this._matCache = { p, mat, depth: !!depth, snap };
    } else {
      this._matCache = null;
    }
    const gu = this._gu;
    // 植物の風揺れ: 影（深度パス）も同じ変位で描くため depth でも送る
    if (p.flags.WIND) {
      const wind = normalizeWindSettings(mat);
      gu.uniform4f(L('u_wind'), wind.windDirection[0], wind.windDirection[1], wind.windStrength, wind.windGust);
      gu.uniform4f(L('u_windParam'), wind.windFrequency, wind.windHeight, wind.windLeafFlutter, 0);
    }
    if (depth) return;
    const mc = mat.colorSpace === 'linear' ? mat.color : this._lin(mat.color);
    const me = mat.colorSpace === 'linear' ? mat.emissive : this._lin(mat.emissive);
    gu.uniform3f(L('u_color'), mc[0], mc[1], mc[2]); gu.uniform1f(L('u_opacity'), mat.opacity);
    gu.uniform3f(L('u_emissive'), me[0], me[1], me[2]);
    gu.uniform1f(L('u_specular'), mat.specular); gu.uniform1f(L('u_shininess'), mat.shininess); gu.uniform1f(L('u_alphaTest'), mat.alphaTest);
    if (p.flags.PBR) { gu.uniform1f(L('u_metallic'), mat.metallic); gu.uniform1f(L('u_roughness'), mat.roughness); gu.uniform1f(L('u_envIntensityMat'), mat.envMapIntensity ?? 1); gu.uniform1f(L('u_clearcoat'), mat.clearcoat ?? 0); gu.uniform1f(L('u_clearcoatRoughness'), mat.clearcoatRoughness ?? 0.08); }
    // R13: スライダー等で直接書き換えられた値もここで正規化してから送る。
    // テクスチャユニットは増やさない（uniform のみ）。
    if (p.flags.ANISO || p.flags.UVTRANSFORM) {
      const anisoSettings = normalizeAnisotropySettings(mat);
      if (p.flags.ANISO) gu.uniform2f(L('u_anisotropy'), anisoSettings.anisotropy, anisoSettings.anisotropyRotation);
      if (p.flags.UVTRANSFORM) {
        gu.uniform4f(L('u_uvTransform'), anisoSettings.mapRepeat[0], anisoSettings.mapRepeat[1], anisoSettings.mapOffset[0], anisoSettings.mapOffset[1]);
        gu.uniform2f(L('u_uvRotation'), Math.cos(anisoSettings.mapRotation), Math.sin(anisoSettings.mapRotation));
      }
    }
    if (p.flags.PBRMAPS) {
      // ユニット割当: 0 map / 1 shadow / 2 normal / 4 env / 5 upload / 6 scene / 7 reflect / 8 local / 9-12 材質マップ / 13 BRDF LUT
      const bindMap = (unit, name, tex) => { gu.uniform1i(L(name), unit); this._bindTex(unit, tex ? this._tex(tex) : this._whiteTex()); };
      bindMap(9, 'u_roughnessMap', mat.roughnessMap); bindMap(10, 'u_metallicMap', mat.metallicMap);
      bindMap(11, 'u_aoMap', mat.aoMap); bindMap(12, 'u_emissiveMap', mat.emissiveMap);
    }
    if (p.flags.NORMALMAP) { gu.uniform1i(L('u_normalMap'), 2); gu.uniform1f(L('u_normalScale'), mat.normalScale); this._bindTex(2, this._tex(mat.normalMap)); }
    if (p.flags.PHYSKY) {
      // R10 物理大気。透過率LUTは unit3（メイン描画で未使用）。RGBA8。
      const a = mat.physicalSky;
      gu.uniform3fv(L('u_atmoSunDir'), a.sunDir); gu.uniform3fv(L('u_atmoMoonDir'), a.moonDir);
      gu.uniform4f(L('u_atmoParam'), a.turbidity, a.rayleighScale, a.mieG, a.altitude / 1000);
      // 二重散乱 LUT が無い（強さ0/order1）ときは強さ0で単一散乱のみ。
      // unit13 は PHYSKY プログラム専用（空ドームは PBR/BRDF LUT と併用しない）。
      const msOn = a.multiScatter > 0 && a.msLut;
      gu.uniform4f(L('u_atmoParam2'), a.sunIntensity, a.moonIntensity, msOn ? a.multiScatter : 0, a.exposure);
      gu.uniform3fv(L('u_atmoGround'), a.groundAlbedo);
      gu.uniform3fv(L('u_atmoClosure'), a.msClosure || [1, 1, 1]);
      gu.uniform1i(L('u_atmoLut'), 3); this._bindTex(3, this._atmoLutTexture(a.lut));
      gu.uniform1i(L('u_atmoMsLut'), 13);
      this._bindTex(13, msOn ? this._atmoMsLutTexture(a.msLut) : this._atmoLutTexture(a.lut));
      this.stats.atmosphere = msOn
        ? 'physical (single+double scattering lut' + (a.multiScatterOrder >= 3 ? ', order3 closure' : '') + ')'
        : 'physical (single-scattering + lut)';
    }
    if (p.flags.SUNDISC) { const d = mat.sunDisc; gu.uniform3fv(L('u_sunDir'), d.dir); gu.uniform3fv(L('u_sunTint'), this._lin(d.tint)); gu.uniform4f(L('u_sunParam'), d.sizeDeg * Math.PI / 360, d.glow, d.intensity, d.visibility); }
    if (p.flags.PROBE) this._setProbes(p);
    if (mat.map) { gu.uniform1i(L('u_map'), 0); this._bindTex(0, this._tex(mat.map)); }
    if (p.flags.SURFACE && mat.surface) this._setSurface(p, mat);
    // R5: 水・ガラス・鏡は専用反射を持つため SSR マスク0。unlit も受けない。
    if (p.flags.SSR_GBUFFER) gu.uniform2f(L('u_ssrParams'), (mat.surface || mat.unlit) ? 0 : (mat.ssr ?? 0), mat.roughness ?? 0.5);
    // R9: SSAO間接光マップは unit5。アップロードも unit5 を使うため、
    // 材質設定の最後に張り直す（次のメッシュでも毎回張り直される）。
    if (p.flags.AO_INDIRECT) { gu.uniform1i(L('u_ssaoMap'), 5); gu.uniform2f(L('u_ssaoSize'), this._aoIndirectSize[0], this._aoIndirectSize[1]); gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, this._aoIndirectTex); }
  }
  /* R2: 反射プローブの uniform。ユニット14/15、最大2プローブ。 */
  _setProbes(p) {
    const gl = this.gl, L = n => this._loc(p, n), sel = this._curProbes;
    gl.uniform1i(L('u_probeCount'), sel.length);
    const pos = new Float32Array(6), half = new Float32Array(6), param = new Float32Array(8), param2 = new Float32Array(8), sh = new Float32Array(54);
    const cube = !!(p.flags && p.flags.PROBE_CUBE);
    for (let i = 0; i < sel.length; i++) {
      const probe = sel[i].probe, env = probe.environment, c = probe.worldPosition();
      pos.set(c, i * 3);
      half.set([probe.size[0] / 2, probe.size[1] / 2, probe.size[2] / 2], i * 3);
      param.set([probe.intensity * env.intensity, cube ? env.cubeMipCount : env.mipCount, probe.blendDistance, probe.boxProjection ? 1 : 0], i * 4);
      param2.set([cube && env.cubeFormat === 'rgba16f' ? 0 : 1, 0, 0, 0], i * 4);
      sh.set(env.sh, i * 27);
      if (cube) { gl.uniform1i(L(`u_probeCube[${i}]`), 14 + i); this._bindCubeTex(14 + i, this._texCube(env.texture)); }
      else { gl.uniform1i(L(`u_probeMap[${i}]`), 14 + i); this._bindTex(14 + i, this._tex(env.texture)); }
    }
    gl.uniform3fv(L('u_probePos[0]'), pos);
    gl.uniform3fv(L('u_probeHalf[0]'), half);
    gl.uniform4fv(L('u_probeParam[0]'), param);
    gl.uniform4fv(L('u_probeParam2[0]'), param2);
    gl.uniform3fv(L('u_probeSh[0]'), sh);
  }
  /**
   * R9: SSAO間接光化のための深度プリパス + AO計算。
   * 不透明物だけを深度描画し（透明物・線は対象外。PARTIAL）、
   * 既存の _renderAO（半解像度+深度考慮ぼかし）で AO マップを作る。
   * 返り値は AO テクスチャ（主シェーダが間接光だけに掛ける）。
   */
  _renderAoIndirect(opaque, base, camera, ao, w, h) {
    const gl = this.gl;
    const target = this._ensureSurfaceTarget('_aoDepthTarget', w, h, { depthTexture: true });
    if (!target || !target.depthTex) return null;
    this._postVao = this._postVao || gl.createVertexArray();
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo); gl.viewport(0, 0, w, h); this._pass++;
    gl.colorMask(false, false, false, false);
    gl.depthMask(true); this._st.depthWrite = true;
    gl.enable(gl.DEPTH_TEST); this._st.depthTest = true;
    gl.disable(gl.BLEND); this._st.blend = false;
    gl.clear(gl.DEPTH_BUFFER_BIT);
    const sphere = [base.cam[0], base.cam[1], base.cam[2], 1e9];
    for (const o of opaque) {
      if (o.geometry.mode !== 'triangles') continue;
      this._renderState(o.material, false);
      o.type === 'Mesh' ? this._drawMesh(o, base, true) : this._drawInstanced(o, base, true, sphere);
    }
    gl.colorMask(true, true, true, true);
    return this._renderAO(target.depthTex, w, h, ao, camera);
  }
  /**
   * 動的GIの変化検出スナップショット。捕捉に描かれる物だけが対象
   * （非PBR・非surface のメッシュ/インスタンス、光、背景）。
   * PBR材質と水・ガラス・鏡は捕捉に入らないため、動いても色移りの
   * 源にならない（検出対象外。PARTIAL）。
   */
  _giSnapshotEntries(scene, lists) {
    const entries = new Map();
    entries.set('background', { kind: 'background', pos: null, values: [scene.background[0], scene.background[1], scene.background[2]], weight: 0.5 });
    for (const l of lists.lights) {
      const c = l.color, it = l.intensity;
      const values = [c[0] * it, c[1] * it, c[2] * it];
      let pos = null;
      if (l.type === 'PointLight' || l.type === 'SpotLight') { l.updateWorldMatrix(); pos = [l._world[12], l._world[13], l._world[14]]; values.push(l.range); }
      if (l.direction) values.push(l.direction[0], l.direction[1], l.direction[2]);
      entries.set(l, { kind: 'light', pos, values, weight: 1 });
    }
    const addMesh = (o, instanced) => {
      const mat = o.material;
      if (mat.surface || mat.pbr) return;
      o.updateWorldMatrix();
      const w = o._world;
      let weight = 1;
      if (o.updateWorldBounds) {
        o.updateWorldBounds();
        const diag = Math.hypot(o.wmax[0] - o.wmin[0], o.wmax[1] - o.wmin[1], o.wmax[2] - o.wmin[2]);
        weight = Math.max(0.2, Math.min(3, diag / 4));
      }
      const values = [mat.color[0], mat.color[1], mat.color[2],
        mat.emissive[0], mat.emissive[1], mat.emissive[2], mat.opacity,
        Math.hypot(w[0], w[1], w[2]), Math.hypot(w[4], w[5], w[6]), Math.hypot(w[8], w[9], w[10])];
      if (instanced) values.push(o.count);
      entries.set(o, { kind: 'object', pos: [w[12], w[13], w[14]], values, weight });
    };
    for (const o of lists.meshes) addMesh(o, false);
    for (const o of lists.instanced) addMesh(o, true);
    return entries;
  }
  /**
   * 動的GI: 前フレームとの差から各プローブのスコアを蓄積し、
   * 予算内で再捕捉するプローブを選ぶ。設定は scene.gi か
   * probe.dynamicGi（格子指定）。どちらも無効なら空（従来の静的）。
   * 戻り値 [{probe, reason, blend}]。stats に保留数も公開する。
   */
  _planDynamicGi(scene, lists, time) {
    const sceneSettings = normalizeDynamicGiSettings(scene.gi || {});
    const probeSettings = this._probes.find(pr => pr.dynamicGi && pr.dynamicGi.enabled);
    const settings = sceneSettings.enabled ? sceneSettings
      : probeSettings ? normalizeDynamicGiSettings(probeSettings.dynamicGi) : sceneSettings;
    this.stats.dynamicGi = settings.enabled ? 'on' : 'off';
    if (!settings.enabled || !this._probes.length) {
      this._giSnapshot = null; this._giAccum.clear(); this._giProbePos.clear();
      this.stats.giPendingProbes = 0;
      return [];
    }
    const targets = sceneSettings.enabled ? this._probes
      : this._probes.filter(pr => pr.dynamicGi && pr.dynamicGi.enabled);
    const entries = this._giSnapshotEntries(scene, lists);
    const prev = this._giSnapshot;
    this._giSnapshot = entries;
    if (!prev) { // 初回は基準を作るだけ（無駄な再捕捉をしない）
      for (const pr of targets) this._giProbePos.set(pr, pr.worldPosition());
      this.stats.giPendingProbes = 0;
      return [];
    }
    // 変化一覧（追加・削除・変更）
    const changes = [];
    for (const [key, cur] of entries) {
      const old = prev.get(key);
      const mag = dynamicGiChangeMagnitude(old, cur);
      if (mag > 1e-6) changes.push({ kind: cur.kind, pos: cur.pos, prevPos: old ? old.pos : null, magnitude: mag });
    }
    for (const [key, old] of prev) {
      if (!entries.has(key)) changes.push({ kind: old.kind, pos: old.pos, magnitude: dynamicGiChangeMagnitude(old, null) });
    }
    const candidates = [];
    for (const probe of targets) {
      let acc = this._giAccum.get(probe);
      if (!acc) { acc = { score: 0, reason: 'dynamic-change' }; this._giAccum.set(probe, acc); }
      const pos = probe.worldPosition();
      let best = 0, bestReason = acc.reason;
      for (const ch of changes) {
        // 移動は「去った場所」と「来た場所」の両方の間接光を変える
        let sc = dynamicGiScoreForChange(ch.magnitude, ch.pos, pos, settings);
        if (ch.prevPos && ch.pos) {
          sc = 0.5 * sc + 0.5 * dynamicGiScoreForChange(ch.magnitude, ch.prevPos, pos, settings);
        }
        if (sc > best) { best = sc; bestReason = 'dynamic-' + ch.kind; }
        acc.score += sc;
      }
      // プローブ自体の移動
      const oldPos = this._giProbePos.get(probe);
      if (oldPos) {
        const moved = Math.hypot(pos[0] - oldPos[0], pos[1] - oldPos[1], pos[2] - oldPos[2]);
        if (moved > 1e-4) { acc.score += moved * 2 * settings.sensitivity; bestReason = 'dynamic-probe-moved'; }
      }
      this._giProbePos.set(probe, pos);
      if (best > 0 || bestReason === 'dynamic-probe-moved') acc.reason = bestReason;
      // 長時間未捕捉（maxAge 指定時）
      if (settings.maxAge > 0 && probe.environment && time - probe.lastCaptureTime >= settings.maxAge) {
        acc.score = Math.max(acc.score, settings.threshold);
        acc.reason = 'dynamic-age';
      }
      probe.dynamicScore = acc.score;
      candidates.push({ probe, score: acc.score, reason: acc.reason, lastCaptureTime: probe.lastCaptureTime, hasEnvironment: !!probe.environment });
    }
    const budget = Math.min(settings.budget, (this._quality && this._quality.probeCapturesPerFrame) || 2);
    const selected = selectDynamicGiRecaptures(candidates, { ...settings, budget }, time);
    this.stats.giPendingProbes = candidates.filter(c => c.hasEnvironment && c.score >= settings.threshold).length - selected.length;
    return selected.map(x => ({ probe: x.probe, reason: x.reason, blend: settings.blend }));
  }
  /**
   * R2: プローブ位置から6方向を描画して環境を捕捉する。
   * PBR材質と水・ガラス・鏡は描かない（自己映り込み・再帰防止。PARTIAL）。
   * 既定は LDR（RGBA8）読み戻し + equirect 焼き（従来と同一）。
   * ただし linear 色空間では RGBA16F 捕捉を自動で試みる（リニア値の
   * 1.0超えと暗部階調を RGBA8 で潰さないため。14番準備）。
   * probe.captureHdr でも RGBA16F 捕捉（明点が潰れない。拡張や読み戻し
   * 形式が無い環境では LDR へ落ち、理由を stats/probe に公開する）。
   * probe.cubeMap でキューブマップ直接サンプル用の面も焼く。
   * dynamicPlan は動的GIの再捕捉一覧（理由と時間ブレンド付き）。
   * 1フレームの捕捉総数は品質段の probeCapturesPerFrame まで。
   */
  _captureProbes(scene, lists, base, bg, dynamicPlan = []) {
    const gl = this.gl;
    const due = [];
    for (const pr of this._probes) {
      if (!pr.shouldCapture(base.time)) continue;
      due.push({ probe: pr, reason: pr.needsUpdate ? (pr.environment ? 'invalidate' : 'initial') : pr.updateMode, blend: 1 });
    }
    for (const d of dynamicPlan) {
      if (!due.some(x => x.probe === d.probe)) due.push(d);
    }
    if (!due.length) return;
    const FACES = [
      [[1, 0, 0], [0, 1, 0]], [[-1, 0, 0], [0, 1, 0]],
      [[0, 1, 0], [0, 0, -1]], [[0, -1, 0], [0, 0, 1]],
      [[0, 0, 1], [0, 1, 0]], [[0, 0, -1], [0, 1, 0]],
    ];
    const savedVp = base.vpF, savedShadow = base.shadowOn, savedCam = base.cam;
    this._capturingProbe = true;
    let captured = 0;
    for (const item of due) {
      if (captured >= ((this._quality && this._quality.probeCapturesPerFrame) || 2)) break;
      const probe = item.probe;
      const t0 = now();
      try {
        const res = Math.min(probe.resolution, (this._quality && this._quality.probeResolution) || probe.resolution);
        const center = probe.worldPosition();
        const proj = new Float64Array(16);
        mat4.perspective(proj, Math.PI / 2, 1, probe.near, probe.far);
        // HDR希望でも使えない環境は LDR へ落として理由を残す（偽装しない）
        let wantHdr = !!probe.captureHdr || this._linear;
        let fallbackReason = null;
        if (wantHdr && !this.hdrSupported) {
          wantHdr = false;
          fallbackReason = this.hdrFallbackReason || 'RGBA16F へ描画できません';
        }
        let faces = null, hdrActual = false;
        for (let attempt = 0; attempt < 2 && !faces; attempt++) {
          const useHdr = wantHdr && attempt === 0;
          const target = this._ensureSurfaceTarget(useHdr ? '_probeTargetHdr' : '_probeTarget', res, res, { hdr: useHdr });
          if (!target) throw new Error('プローブ捕捉用フレームバッファを作成できませんでした');
          if (useHdr && !target.float) {
            fallbackReason = this.hdrFallbackReason || 'RGBA16F プローブ捕捉ターゲットを作成できませんでした';
            continue;
          }
          // 読み戻し形式は実装依存。半精度/単精度が読めない環境は LDR へ落とす
          let readType = gl.UNSIGNED_BYTE;
          if (useHdr) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
            const implType = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE);
            if (implType === gl.HALF_FLOAT) readType = gl.HALF_FLOAT;
            else if (implType === gl.FLOAT) readType = gl.FLOAT;
            else {
              fallbackReason = 'RGBA16F の読み戻し形式（HALF_FLOAT/FLOAT）が使えません';
              continue;
            }
          }
          const attemptFaces = [];
          let readError = 0;
          for (const [fwd, up] of FACES) {
            const view = new Float64Array(16);
            mat4.lookAt(view, center, [center[0] + fwd[0], center[1] + fwd[1], center[2] + fwd[2]], up);
            const vp = new Float64Array(16); mat4.multiply(vp, proj, view);
            gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo); gl.viewport(0, 0, res, res); this._pass++;
            base.vpF = Float32Array.from(vp); base.shadowOn = false; base.cam = center;
            gl.clearColor(bg[0], bg[1], bg[2], 1); gl.depthMask(true); this._st.depthWrite = true;
            gl.enable(gl.DEPTH_TEST); this._st.depthTest = true; gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
            for (const o of lists.meshes) {
              if (o.material.surface || o.material.pbr) continue;
              this._renderState(o.material, !!o.material.transparent);
              this._drawMesh(o, base, false);
            }
            for (const o of lists.instanced) {
              if (o.material.surface || o.material.pbr) continue;
              this._renderState(o.material, !!o.material.transparent);
              this._drawInstanced(o, base, false);
            }
            // readPixels は下原点。面データは上原点なので行を反転する
            if (useHdr) {
              const raw = readType === gl.HALF_FLOAT ? new Uint16Array(res * res * 4) : new Float32Array(res * res * 4);
              gl.readPixels(0, 0, res, res, gl.RGBA, readType, raw);
              readError = gl.getError();
              if (readError !== gl.NO_ERROR) break;
              const img = new Float32Array(res * res * 4);
              for (let y = 0; y < res; y++) {
                const srcRow = (res - 1 - y) * res * 4, dstRow = y * res * 4;
                if (readType === gl.HALF_FLOAT) {
                  for (let i = 0; i < res * 4; i++) img[dstRow + i] = halfToFloat(raw[srcRow + i]);
                } else img.set(raw.subarray(srcRow, srcRow + res * 4), dstRow);
              }
              attemptFaces.push(img);
            } else if (probe.cubeMap || item.blend < 1 || this.stats.dynamicGi === 'on') {
              // キューブ化・時間ブレンドには float 面が要る（値は0..1のまま）
              const raw = new Uint8Array(res * res * 4);
              gl.readPixels(0, 0, res, res, gl.RGBA, gl.UNSIGNED_BYTE, raw);
              const img = new Float32Array(res * res * 4);
              for (let y = 0; y < res; y++) {
                const srcRow = (res - 1 - y) * res * 4, dstRow = y * res * 4;
                for (let i = 0; i < res * 4; i++) img[dstRow + i] = raw[srcRow + i] / 255;
              }
              attemptFaces.push(img);
            } else {
              const raw = new Uint8Array(res * res * 4);
              gl.readPixels(0, 0, res, res, gl.RGBA, gl.UNSIGNED_BYTE, raw);
              const img = new Uint8Array(res * res * 4);
              for (let y = 0; y < res; y++) img.set(raw.subarray((res - 1 - y) * res * 4, (res - y) * res * 4), y * res * 4);
              attemptFaces.push(img);
            }
          }
          if (useHdr && readError !== gl.NO_ERROR) {
            fallbackReason = 'RGBA16F の readPixels に失敗しました (GL error ' + readError + ')';
            continue;
          }
          faces = attemptFaces;
          hdrActual = useHdr;
        }
        if (!faces) throw new Error('プローブ捕捉に失敗しました');
        const cubeFormat = probe.cubeFormat === 'rgba16f' ? 'rgba16f'
          : probe.cubeFormat === 'rgbe8' ? 'rgbe8'
          : hdrActual ? 'rgba16f' : 'rgbe8'; // auto: HDR捕捉なら半精度で保持
        probe._acceptCapture(faces, base.time, now() - t0, {
          hdr: hdrActual, fallbackReason, cubeMap: !!probe.cubeMap, cubeFormat,
          blend: item.blend, reason: item.reason, resolution: res,
        });
        captured++; this.stats.probeCaptures++;
        this.stats.probeCaptureMode = (hdrActual ? 'hdr' : 'ldr') + '+' + (probe.cubeMap ? 'cube' : 'equirect');
        this.stats.probeCaptureFallbackReason = fallbackReason;
        if (String(item.reason).startsWith('dynamic-')) {
          this.stats.giRecaptures++;
          this.stats.giRecaptureReasons[item.reason] = (this.stats.giRecaptureReasons[item.reason] || 0) + 1;
          this.stats.giLastRecaptureReason = item.reason;
        }
        const acc = this._giAccum.get(probe);
        if (acc) acc.score = 0;
      } catch (e) {
        probe.captureError = String(e && e.message || e);
        probe.needsUpdate = false; // 毎フレーム失敗し続けない
        console.warn('[MASSIVE] 反射プローブ捕捉に失敗: ' + probe.captureError);
      }
    }
    this._capturingProbe = false;
    base.vpF = savedVp; base.shadowOn = savedShadow; base.cam = savedCam;
  }
  /* 段階3: 水・ガラス・鏡の uniform。設定は material.surface.settings（water/glass/mirror 系）。 */
  _setSurface(p, mat) {
    const gl = this.gl, L = n => this._loc(p, n), surf = mat.surface, st = surf.settings || {};
    const type = surf.type === 'water' ? 1 : surf.type === 'glass' ? 2 : surf.type === 'mirror' ? 3 : 0;
    gl.uniform1i(L('u_surfType'), type);
    gl.uniform1f(L('u_timeF'), this._surfaceTime || 0);
    gl.uniform2f(L('u_screenSize'), this._surfaceW || this.canvas.width, this._surfaceH || this.canvas.height);
    gl.uniform1i(L('u_sceneColor'), 6); gl.uniform1i(L('u_reflectTex'), 7);
    gl.uniform1i(L('u_hasSceneColor'), this._sceneColorTex ? 1 : 0);
    // R4: シーンデプスは unit3（メイン描画では未使用。ポストパスの割当とは別）
    gl.uniform1i(L('u_sceneDepth'), 3);
    gl.uniform1i(L('u_hasSceneDepth'), this._sceneDepthTex ? 1 : 0);
    if (this._sceneDepthTex) { gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, this._sceneDepthTex); }
    gl.uniformMatrix4fv(L('u_invViewProj'), false, Float32Array.from(this._invViewProjection));
    const reflTex = type === 3 ? (this._reflectTexMirror || this._reflectTex) : type === 1 ? (this._reflectTexWater || this._reflectTex) : this._reflectTex;
    gl.uniform1i(L('u_hasReflect'), reflTex ? 1 : 0);
    if (this._sceneColorTex) { gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, this._sceneColorTex); }
    if (reflTex) { gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, reflTex); }
    const col = (c, d) => { try { return this._lin(parseColor(c === undefined ? d : c, [0,0,0])); } catch { return this._lin(parseColor(d, [0,0,0])); } };
    if (type === 1) {
      gl.uniform4f(L('u_surfA'), st.reflectionStrength ?? 0.85, st.refractionStrength ?? 0.55, st.normalStrength ?? 1, st.normalScale ?? 1);
      gl.uniform4f(L('u_surfB'), st.flowSpeed ?? 0.35, (st.flowDirectionDeg ?? 35) * Math.PI / 180, st.depthDistance ?? 6, st.foamWidth ?? 0.6);
      gl.uniform4f(L('u_surfC'), st.foamStrength ?? 0.7, st.causticsStrength ?? 0.35, st.sunGlitter ?? 1, surf.size || 100);
      gl.uniform3fv(L('u_surfColor'), col(st.deepColor, '#0b4a63'));
      gl.uniform3fv(L('u_surfColor2'), col(st.skyColor, '#bfe3f2'));
      gl.uniform3fv(L('u_waterShallow'), col(st.shallowColor, '#7fd4e8'));
      gl.uniform4f(L('u_surfD'), st.absorption ?? 0.7, st.clarity ?? 0.8, st.shoreFoamDepth ?? 0.4, this._sceneDepthTex ? 1 : 0);
      gl.uniform4f(L('u_surfE'), st.gerstnerStrength ?? 1, st.steepness ?? 0.7, st.waveLength ?? 12, st.waveAmplitude ?? 0.08);
      gl.uniform4f(L('u_surfF'), st.detailWaves ?? 1, st.reflectionBlur ?? 1, st.scatterStrength ?? 1, 0);
      // コースティクス方式。解像度は品質段の上限でも抑える（細波本数へ変換）
      const caMode = st.causticsMode === 'off' ? 0 : st.causticsMode === 'physical' ? 2 : 1;
      const caRes = Math.min(st.causticsResolution ?? 256, (this._quality && this._quality.causticsResolution) || 512);
      gl.uniform4f(L('u_surfG'), caMode, causticsWaveCountForResolution(caRes), CAUSTICS_IOR, 0);
      this.stats.caustics = caMode === 0 ? 'off' : caMode === 2 ? 'physical (jacobian, waves ' + causticsWaveCountForResolution(caRes) + ')' : 'pattern (legacy)';
      { const dw = waterDetailWaves(st);
        const d1 = new Float32Array(48), d2 = new Float32Array(48);
        dw.forEach((w, i) => { d1.set([w.dir[0], w.dir[1], w.k, w.slopeAmplitude], i * 4); d2.set([w.omega, w.phase, 0, 0], i * 4); });
        gl.uniform4fv(L('u_waterDetail[0]'), d1);
        gl.uniform4fv(L('u_waterDetailParam[0]'), d2); }
      if (p.flags.GERSTNER) {
        const waves = gerstnerWaves(st);
        const g1 = new Float32Array(16), g2 = new Float32Array(16);
        waves.forEach((w, i) => { g1.set([w.dir[0], w.dir[1], w.wavelength, w.amplitude], i * 4); g2.set([w.steepness, w.speed, 0, 0], i * 4); });
        gl.uniform4fv(L('u_gerstner[0]'), g1);
        gl.uniform4fv(L('u_gerstnerParam[0]'), g2);
      }
      const rip = surf.ripples && surf.ripples.length === 32 ? surf.ripples : new Float32Array(32);
      gl.uniform4fv(L('u_ripples[0]'), rip);
    } else if (type === 2) {
      gl.uniform4f(L('u_surfA'), st.ior ?? 1.5, st.thickness ?? 0.08, st.frost ?? 0, st.droplet ?? 0);
      gl.uniform4f(L('u_surfB'), st.reflectionStrength ?? 0.55, st.refractionStrength ?? 0.8, st.tintStrength ?? 0.35, 0);
      gl.uniform4f(L('u_surfC'), 0, 0, 0, 0); gl.uniform4f(L('u_surfD'), 0, 0, 0, 0); gl.uniform4f(L('u_surfE'), 0, 0, 0, 0); gl.uniform4f(L('u_surfF'), 0, 0, 0, 0); gl.uniform4f(L('u_surfG'), 0, 0, 1.33, 0);
      gl.uniform3fv(L('u_surfColor'), col(st.tintColor, '#cfeef5'));
      gl.uniform3fv(L('u_surfColor2'), this._lin([0.75, 0.88, 0.95])); gl.uniform3fv(L('u_waterShallow'), this._lin([0.5, 0.83, 0.91]));
      gl.uniform4fv(L('u_ripples[0]'), new Float32Array(32));
    } else if (type === 3) {
      gl.uniform4f(L('u_surfA'), st.strength ?? 1, 0, 0, 0);
      gl.uniform4f(L('u_surfB'), 0, 0, 0, 0); gl.uniform4f(L('u_surfC'), 0, 0, 0, 0); gl.uniform4f(L('u_surfD'), 0, 0, 0, 0); gl.uniform4f(L('u_surfE'), 0, 0, 0, 0); gl.uniform4f(L('u_surfF'), 0, 0, 0, 0); gl.uniform4f(L('u_surfG'), 0, 0, 1.33, 0);
      gl.uniform3fv(L('u_surfColor'), col(st.tintColor, '#ffffff'));
      gl.uniform3fv(L('u_surfColor2'), this._lin([0.7, 0.82, 0.9])); gl.uniform3fv(L('u_waterShallow'), this._lin([0.5, 0.83, 0.91]));
      gl.uniform4fv(L('u_ripples[0]'), new Float32Array(32));
    }
  }
  /**
   * 水・ガラス・鏡・プローブの補助描画先。
   * R4: hdr=true で RGBA16F（屈折・反射の明点が潰れない。拡張が無ければ
   * RGBA8 へ落ち、stats.surfaceHdr='unsupported' で公開する。偽装しない）。
   * depthTexture=true で深度をテクスチャとして保持し、水深計算に使う。
   * プローブ捕捉は readPixels(UNSIGNED_BYTE) のため LDR のまま。
   */
  _ensureSurfaceTarget(key, w, h, { hdr = false, depthTexture = false } = {}) {
    const gl = this.gl; let t = this[key];
    const wantFloat = !!(hdr && this.hdrSupported);
    if (t && t.w === w && t.h === h && t.float === wantFloat && t.depthTexture === depthTexture) return t;
    if (t) this._freeSurfaceTarget(t);
    const make = (isFloat) => {
      const tex = gl.createTexture(); gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, tex);
      if (isFloat) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      let depth, depthTex = null;
      if (depthTexture) {
        depthTex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, depthTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, w, h, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        depth = depthTex;
      } else {
        depth = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
      }
      const fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      if (depthTexture) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depthTex, 0);
      else gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.bindTexture(gl.TEXTURE_2D, null);
      if (!ok) { gl.deleteFramebuffer(fbo); gl.deleteTexture(tex); if (depthTex) gl.deleteTexture(depthTex); else gl.deleteRenderbuffer(depth); return null; }
      return { fbo, tex, depth, depthTex, w, h, float: isFloat, depthTexture };
    };
    let nt = make(wantFloat);
    if (!nt && wantFloat) {
      this.hdrSupported = false;
      if (!this.hdrFallbackReason) this.hdrFallbackReason = 'RGBA16F surface target is not renderable (no EXT_color_buffer_float / half_float)';
      nt = make(false);
    }
    if (!nt) return null;
    return (this[key] = nt);
  }
  _freeSurfaceTarget(t) {
    const gl = this.gl;
    gl.deleteFramebuffer(t.fbo); gl.deleteTexture(t.tex);
    if (t.depthTex) gl.deleteTexture(t.depthTex); else gl.deleteRenderbuffer(t.depth);
  }
  _drawMesh(mesh, ctx, depth) {
    const gl = this.gl, geo = mesh.geometry, mat = mesh.material, g = this._geo(geo);
    const flags = depth ? { DEPTH_ONLY: true, MORPH: !!(geo.morph && mesh.morphRange), WIND: !!(Number.isFinite(mat.windStrength) && mat.windStrength > 0 && !mat.surface && geo.mode !== 'lines') } : this._flagsFor(mesh, geo, mat, false, ctx.shadowOn);
    const p = this._program(flags); this._use(p); this._setFrame(p, ctx);
    const w = mesh._world; for (let i = 0; i < 16; i++) _f32[i] = w[i];
    gl.uniformMatrix4fv(this._loc(p, 'u_model'), false, _f32); this.stats.uniformUploads++;
    if (p.flags.MORPH) { gl.uniform3f(this._loc(p, 'u_morphCam'), ctx.cam[0], ctx.cam[1], ctx.cam[2]); gl.uniform2f(this._loc(p, 'u_morph'), mesh.morphRange[0], mesh.morphRange[1]); this.stats.uniformUploads += 2; }
    if (p.flags.FADE) { gl.uniform1f(this._loc(p, 'u_fade'), mesh.fade); gl.uniform1f(this._loc(p, 'u_fadeOut'), mesh.fadeOut ? 1 : 0); this.stats.uniformUploads += 2; }
    if (!depth) {
      // 法線行列はワールド行列が変わったときだけ再計算する
      let nc = this._normalMatCache.get(mesh);
      if (!nc || nc.version !== mesh._worldVersion) {
        if (!nc) { nc = { version: -1, n9: new Float32Array(9) }; this._normalMatCache.set(mesh, nc); }
        mat4.normalMatrix(nc.n9, w); nc.version = mesh._worldVersion;
      }
      gl.uniformMatrix3fv(this._loc(p, 'u_normalMat'), false, nc.n9); this.stats.uniformUploads++;
    }
    this._setMaterial(p, mat, depth);
    this._bindVAO(g.vao);
    if (g.index) gl.drawElements(g.mode, g.count, g.indexType, 0); else gl.drawArrays(g.mode, 0, g.count);
    if (depth) this.stats.shadowDrawCalls++; else { this.stats.drawCalls++; this.stats.triangles += geo.triangleCount; this.stats.vertices += geo.vertexCount; }
  }
  _drawInstanced(mesh, ctx, depth, lightSphere) {
    const gl = this.gl, mat = mesh.material, ig = this._inst(mesh), w = mesh._world;
    const flags = depth ? { DEPTH_ONLY: true, INSTANCED: true, WIND: !!(Number.isFinite(mat.windStrength) && mat.windStrength > 0 && !mat.surface && mesh.geometry.mode !== 'lines') } : this._flagsFor(mesh, mesh.geometry, mat, true, ctx.shadowOn);
    const p = this._program(flags); this._use(p); this._setFrame(p, ctx);
    for (let i = 0; i < 16; i++) _f32[i] = w[i];
    gl.uniformMatrix4fv(this._loc(p, 'u_model'), false, _f32); gl.uniform1f(this._loc(p, 'u_spin'), mesh.spin ? mesh.spinSpeed : 0); this.stats.uniformUploads += 2;
    this._setMaterial(p, mat, depth);
    const cam = ctx.cam, lods = mesh.lods, bias = ctx.lodBias || 1;
    for (let c = 0; c < mesh.chunkCount; c++) {
      const ch = mesh.chunks[c]; if (ch.boundsDirty) mesh.computeChunkBounds(c);
      const n = Math.min(mesh.chunkSize, mesh.count - c * mesh.chunkSize); if (n <= 0) continue;
      mat4.transformAABB(_bmin, _bmax, ch.min, ch.max, w);
      const cx = (_bmin[0] + _bmax[0]) / 2, cy = (_bmin[1] + _bmax[1]) / 2, cz = (_bmin[2] + _bmax[2]) / 2, rad = Math.hypot(_bmax[0] - _bmin[0], _bmax[1] - _bmin[1], _bmax[2] - _bmin[2]) / 2;
      if (mesh.frustumCulled) {
        const vis = depth ? (Math.hypot(cx - lightSphere[0], cy - lightSphere[1], cz - lightSphere[2]) < rad + lightSphere[3]) : this.frustum.intersectsAABB(_bmin, _bmax);
        if (!vis) { if (!depth) this.stats.culledChunks++; continue; }
      }
      const dist = Math.max(0, Math.hypot(cx - cam[0], cy - cam[1], cz - cam[2]) - rad);
      if (dist > mesh.maxDistance) { if (!depth) this.stats.culledChunks++; continue; }
      let level = 0; const eff = dist / bias; for (let l = 1; l < lods.length; l++) if (eff >= lods[l].distance) level = l;
      const lgeo = lods[level].geometry, g = this._geo(lgeo), cg = this._chunkGpu(mesh, ig, c);
      if (ch.uploadDirty) this._uploadChunk(mesh, c, cg);
      this._bindVAO(this._chunkVao(cg, level, g));
      if (g.index) gl.drawElementsInstanced(g.mode, g.count, g.indexType, 0, n); else gl.drawArraysInstanced(g.mode, 0, g.count, n);
      if (depth) this.stats.shadowDrawCalls++; else { this.stats.drawCalls++; this.stats.triangles += lgeo.triangleCount * n; this.stats.vertices += lgeo.vertexCount * n; this.stats.instances += n; this.stats.visibleChunks++; }
    }
  }

  /**
   * シーンを1フレーム描画する。
   * ctx: { time, shadows(bool), shadowMapSize, lodBias, shadowCenter:[x,y,z]|null }
   * 戻り値: false = コンテキスト消失中で描画していない
   */
  render(scene, camera, ctx = {}) {
    const gl = this.gl;
    if (this.disposed) throw new MassiveEngineError('レンダラは破棄済みです。', 'E_DISPOSED');
    if (this.lost || gl.isContextLost()) return false;
    const st = this.stats; st.drawCalls = 0; st.triangles = 0; st.instances = 0; st.visibleObjects = 0; st.culledObjects = 0; st.visibleChunks = 0; st.culledChunks = 0; st.shadowDrawCalls = 0; st.uploadMs = 0; st.uploadBytes = 0; st.vertices = 0; st.visibilityCulled = 0; st.stateChanges = 0; st.programSwitches = 0; st.textureBinds = 0; st.uniformUploads = 0; st.materialCacheHits = 0; st.materialCacheMisses = 0;
    this._linear = normalizeColorSpace(ctx.colorSpace !== undefined ? ctx.colorSpace : this.opts.colorSpace) === 'linear';
    // 14番準備: 色空間が変わったフレームは、前の空間で作った履歴・捕捉を捨てる。
    // TAA履歴は表示前の値なので混ざると1フレーム色がずれる。プローブ環境は
    // 捕捉した空間の値のまま残るため再捕捉させる（解析環境はキーに色が
    // 入っているので自動で焼き直される）。
    const colorSpaceChanged = this._linearPrev !== null && this._linearPrev !== this._linear;
    if (colorSpaceChanged) this._taaHistoryValid = false;
    this._linearPrev = this._linear;
    // R12: 品質段の上限（ctx.quality が無い直接呼び出しでは high 相当で従来どおり）
    this._quality = normalizeQualitySettings(ctx.quality || 'high');
    this.stats.quality = this._quality.name;
    this._fog=scene.fog&&scene.fog.enabled?scene.fog:null;
    this._env = scene.environment || null;
    this._frame++;
    scene.updateMatrices();
    const W = this.canvas.width, H = this.canvas.height;
    camera.updateCamera(W / Math.max(1, H));
    this.frustum.setFromMatrix(camera.viewProjection);
    const lists = scene.collect(this._lists), cam = [camera._world[12], camera._world[13], camera._world[14]];
    this._timerBegin();

    // ライト整理
    const amb = this._ambient; amb[0] = amb[1] = amb[2] = 0;
    const dirs = [], pts = [], spots = []; let caster = null;
    for (const l of lists.lights) {
      if (l.type === 'AmbientLight') { const c = this._lin(l.color); amb[0] += c[0] * l.intensity; amb[1] += c[1] * l.intensity; amb[2] += c[2] * l.intensity; }
      else if (l.type === 'DirectionalLight') { dirs.push(l); if (l.castShadow && !caster) caster = l; }
      else if (l.type === 'PointLight') { l.updateWorldMatrix(); pts.push(l); }
      else if (l.type === 'SpotLight') { l.updateWorldMatrix(); spots.push(l); }
    }
    if (caster) { dirs.splice(dirs.indexOf(caster), 1); dirs.unshift(caster); }
    this._nDir = Math.min(MAX_DIR, dirs.length);
    for (let i = 0; i < this._nDir; i++) {
      const d = dirs[i].direction, l = Math.hypot(d[0], d[1], d[2]) || 1, k = i * 3, c = this._lin(dirs[i].color), it = dirs[i].intensity;
      this._dirL[k] = -d[0] / l; this._dirL[k + 1] = -d[1] / l; this._dirL[k + 2] = -d[2] / l; this._dirC[k] = c[0] * it; this._dirC[k + 1] = c[1] * it; this._dirC[k + 2] = c[2] * it;
    }
    if (pts.length > MAX_POINT) pts.sort((a, b) => Math.hypot(a._world[12] - cam[0], a._world[13] - cam[1], a._world[14] - cam[2]) - Math.hypot(b._world[12] - cam[0], b._world[13] - cam[1], b._world[14] - cam[2]));
    this._nPt = Math.min(MAX_POINT, pts.length);
    for (let i = 0; i < this._nPt; i++) { const l = pts[i], k = i * 3, c = this._lin(l.color); this._ptP[k] = l._world[12]; this._ptP[k + 1] = l._world[13]; this._ptP[k + 2] = l._world[14]; this._ptC[i * 4] = c[0] * l.intensity; this._ptC[i * 4 + 1] = c[1] * l.intensity; this._ptC[i * 4 + 2] = c[2] * l.intensity; this._ptC[i * 4 + 3] = Math.max(0.001, l.range); }

    const near = l => Math.hypot(l._world[12] - cam[0], l._world[13] - cam[1], l._world[14] - cam[2]);
    if (spots.length > MAX_SPOT) spots.sort((a, b) => near(a) - near(b));
    this._nSpot = Math.min(MAX_SPOT, spots.length);
    for (let i = 0; i < this._nSpot; i++) {
      const l = spots[i], k = i * 4, c = this._lin(l.color), d = l.direction, dl = Math.hypot(d[0], d[1], d[2]) || 1, outer = l.angle * Math.PI / 180;
      this._spotP.set([l._world[12], l._world[13], l._world[14], 0], k);
      this._spotD.set([d[0] / dl, d[1] / dl, d[2] / dl, Math.cos(outer)], k);
      this._spotC.set([c[0] * l.intensity, c[1] * l.intensity, c[2] * l.intensity, Math.max(0.001, l.range)], k);
      this._spotX.set([Math.max(Math.cos(outer * (1 - l.penumbra)), Math.cos(outer) + 1e-4), -1, 0, 0], k);
    }
    this._updateAutoEnvironment(scene, dirs[0] || null);
    this._probes = (lists.probes || []).filter(pr => pr.enabled !== false);
    if (colorSpaceChanged) for (const pr of this._probes) pr.invalidate();
    this.stats.reflectionProbes = this._probes.filter(pr => pr.environment).length;
    this.stats.giProbes = this.stats.reflectionProbes;
    const ss = scene.shadowSettings || {};
    this._shadowSoft = Number.isFinite(ss.softness) ? Math.max(0, Math.min(4, ss.softness)) : 1;
    this._shadowDark = Number.isFinite(ss.darkness) ? Math.max(0, Math.min(1, ss.darkness)) : 1;
    // R6: PCSS 設定（scene.shadowSettings.pcss と方向光 shadow.pcss、ライト優先。既定OFF）
    this._pcss = resolvePcssSettings(ss, caster ? caster.shadow : null);
    // 点・スポットのPCSS設定（scene 共通 + ライト側優先。既定OFF）
    this._pointPcss.fill(0); this._spotPcss.fill(0); this._localPcssOn = false;
    const fillPcss = (arr, list, n) => {
      for (let i = 0; i < n; i++) {
        const ps = resolvePcssSettings(ss, list[i].shadow);
        arr.set([ps.lightSize, ps.maxRadius, ps.minRadius, ps.enabled && ps.lightSize > 0 ? 1 : 0], i * 4);
      }
    };
    fillPcss(this._pointPcss, pts, this._nPt);
    fillPcss(this._spotPcss, spots, this._nSpot);

    const base = { time: ctx.time || 0, cam, lodBias: ctx.lodBias || 1, vpF: new Float32Array(16), shadowOn: false };
    // 点光源・スポットの影（上限を超えた分は影なしで照らし、警告を出す）
    this._pointShadow.fill(-1); this._localOn = false; st.localShadows = 0;
    const warnings = [];
    const casters = (list, n, max, label) => { const all = list.slice(0, n).map((light, index) => ({ light, index })).filter(x => x.light.castShadow).sort((a, b) => near(a.light) - near(b.light)); if (all.length > max) warnings.push(`${label}の影は最大 ${max} 灯です。${all.length - max} 灯は影なしで照らしています。`); return all.slice(0, max); };
    if (pts.length > MAX_POINT) warnings.push(`点光源は最大 ${MAX_POINT} 灯です。遠い ${pts.length - MAX_POINT} 灯は描画していません。`);
    if (spots.length > MAX_SPOT) warnings.push(`スポットライトは最大 ${MAX_SPOT} 灯です。遠い ${spots.length - MAX_SPOT} 灯は描画していません。`);
    if (ctx.shadows) {
      const sp = casters(pts, this._nPt, MAX_SHADOW_POINT, '点光源'), ss2 = casters(spots, this._nSpot, MAX_SHADOW_SPOT, 'スポットライト');
      if (sp.length || ss2.length) {
        const tile = Math.max(256, Math.min(1024, (ctx.shadowMapSize || 2048) >> 2));
        this._localOn = this._renderLocalShadows(sp, ss2, lists, base, tile);
        if (this._localOn) st.localShadows = sp.length + ss2.length; else warnings.push('点光源/スポットの影バッファを作成できませんでした。影なしで描画します。');
        this._localPcssOn = !!(this._localOn && (sp.some(x => this._pointPcss[x.index * 4 + 3] > 0)
          || ss2.some(x => this._spotPcss[x.index * 4 + 3] > 0)));
      }
    }
    st.lightWarnings = warnings;
    const wk = warnings.join('|'); if (wk !== this._lightWarnKey) { this._lightWarnKey = wk; for (const w of warnings) console.warn('[MASSIVE] ' + w); }
    // 影パス
    const wantShadow = !!(ctx.shadows && caster && !this._shadowFailed); this._csmN = 0; if (!wantShadow) this.stats.shadowCascades = 0;
    this._pcssOn = !!(wantShadow && this._pcss.enabled && this._pcss.lightSize > 0);
    this.stats.pcss = (this._pcssOn || this._localPcssOn)
      ? 'on (' + [this._pcssOn ? 'directional' : null, this._localPcssOn ? 'local' : null].filter(Boolean).join('+') + ')'
      : (this._pcss.enabled ? 'unsupported (directional shadow off or lightSize 0)' : 'off');
    if (wantShadow) {
      const sh = caster.shadow, size = Math.min(sh.mapSize, ctx.shadowMapSize || sh.mapSize), nC = (sh.cascades | 0) > 1 && !this._csmFailed ? Math.min(4, sh.cascades | 0) : 1;
      let S = nC > 1 ? this._ensureShadowArray(size, nC) : null; if (!S) S = this._ensureShadow(size); // CSM が作れない環境は単一シャドウマップへ戻る
      this._csmN = S && S.array ? nC : 0; this.stats.shadowCascades = this._csmN || (S ? 1 : 0);
      if (S && S.array) this._renderCascades(S, caster, camera, lists, base, size, nC);
      if (S && !S.array) {
        const e = sh.extent, c = sh.target || ctx.shadowCenter || [cam[0] - camera._world[8] * e, cam[1] - camera._world[9] * e, cam[2] - camera._world[10] * e];
        const d = caster.direction, dl = Math.hypot(d[0], d[1], d[2]) || 1, L = [d[0] / dl, d[1] / dl, d[2] / dl];
        mat4.lookAt(_lv, [c[0] - L[0] * e * 2, c[1] - L[1] * e * 2, c[2] - L[2] * e * 2], c, Math.abs(L[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0]);
        mat4.ortho(_lp, -e, e, -e, e, 0.01, e * 4.5); mat4.multiply(_lvp, _lp, _lv);
        const cw = vec3.transformMat4(new Float64Array(3), c, _lvp), tx = cw[0] * 0.5 * size, ty = cw[1] * 0.5 * size; // テクセルスナップ（揺れ防止）
        _lvp[12] += (Math.round(tx) - tx) / (0.5 * size); _lvp[13] += (Math.round(ty) - ty) / (0.5 * size);
        mat4.multiply(_sm, _bias, _lvp);
        const sctx = Object.assign({}, base, { vpF: Float32Array.from(_lvp) });
        gl.bindFramebuffer(gl.FRAMEBUFFER, S.fbo); gl.viewport(0, 0, size, size); gl.colorMask(false, false, false, false);
        gl.depthMask(true); this._st.depthWrite = true; gl.enable(gl.DEPTH_TEST); this._st.depthTest = true; gl.disable(gl.BLEND); this._st.blend = false; gl.enable(gl.CULL_FACE); this._st.cull = true;
        gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(2, 4); gl.clear(gl.DEPTH_BUFFER_BIT); this._pass++;
        const sphere = [c[0], c[1], c[2], e * 1.75];
        for (const m of lists.meshes) {
          if (!m.castShadow || m.material.transparent || m.material.alphaTest > 0 || m.geometry.mode !== 'triangles') continue;
          m.updateWorldBounds(); const cx = (m.wmin[0] + m.wmax[0]) / 2, cy = (m.wmin[1] + m.wmax[1]) / 2, cz = (m.wmin[2] + m.wmax[2]) / 2, r = Math.hypot(m.wmax[0] - m.wmin[0], m.wmax[1] - m.wmin[1], m.wmax[2] - m.wmin[2]) / 2;
          if (Math.hypot(cx - sphere[0], cy - sphere[1], cz - sphere[2]) > r + sphere[3]) continue;
          this._drawMesh(m, sctx, true);
        }
        for (const m of lists.instanced) { if (m.castShadow && !m.material.transparent && m.geometry.mode === 'triangles') this._drawInstanced(m, sctx, true, sphere); }
        gl.disable(gl.POLYGON_OFFSET_FILL); gl.colorMask(true, true, true, true); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        Object.assign(base, { shadowOn: true, shadowMatF: Float32Array.from(_sm), shadowSize: size, shadowBias: sh.bias, normalBias: sh.normalBias, shadowFrustumWidth: e * 2, shadowDepthRange: e * 4.5 - 0.01 });
      }
    }
    st.shadows = base.shadowOn;

    // 本パス
    const post = ctx.postProcessing && ctx.postProcessing.active ? ctx.postProcessing : null;
    // トーンマッピング / ブルームは 1.0 を超える値が必要なので、有効なら HDR 描画先を使う
    // R3: linear はリニア値のまま保持するため HDR 描画先を要求する
    // （無い環境では LDR に落ち、1.0超えが潰れる。stats に理由を出す）。
    const wantHdr = !!ctx.hdr || this._linear || !!(post && post.effects && (post.effects.get('toneMapping')?.enabled || post.effects.get('bloom')?.enabled)); let hdr = wantHdr && this.hdrSupported;
    this._camera = camera;
    // 段階5: antialias が msaa/both なら HDR でなくてもマルチサンプル描画先を使う
    const aaSettings = post && post.effects ? normalizeAntialiasSettings(capPostEffectSettings('antialias', post.effects.get('antialias') || {}, this._quality)) : null;
    const wantMsaa = !!(aaSettings && aaSettings.enabled && (aaSettings.mode === 'msaa' || aaSettings.mode === 'both')); // R7: TAA時は下で止める
    this.stats.antialias = 'off'; this.stats.dof = 'off'; this.stats.motionBlur = 'off';
    // R5: SSR は透視カメラ + ポスト経路でのみ Gバッファを書く（既定OFF互換）
    const ssrSettings = post && post.effects ? normalizeSsrSettings(capPostEffectSettings('ssr', post.effects.get('ssr') || {}, this._quality)) : null;
    const ssrOn = !!(ssrSettings && ssrSettings.enabled && ssrSettings.intensity > 0 && camera.fov);
    this.stats.ssr = ssrOn ? 'on' : (ssrSettings && ssrSettings.enabled ? 'unsupported (perspective camera only)' : 'off');
    // R7: TAA（既定OFF。MSAAとは併用しない。有効フレームはMSAAを止める）
    const taaSettings = post && post.effects ? normalizeTaaSettings(post.effects.get('taa') || {}) : null;
    const taaOn = !!(taaSettings && taaSettings.enabled);
    this._taaOn = taaOn;
    this.stats.taa = taaOn ? 'on' : 'off';
    if (!taaOn) { this._taaHistoryValid = false; this._taaKey = ''; }
    // R8: ボリュメトリクス（既定OFF。遮蔽は方向光の影1枚、CSM時は先頭カスケード）
    const volSettings = post && post.effects ? normalizeVolumetricSettings(capPostEffectSettings('volumetric', post.effects.get('volumetric') || {}, this._quality)) : null;
    this.stats.volumetric = volSettings && volSettings.enabled
      ? (camera.fov ? 'on' : 'unsupported (perspective camera only)') : 'off';
    this._volTime = ctx.time || 0;
    this._volShadow = base.shadowOn && this._shadow
      ? { mat: base.cascadeMatF ? base.cascadeMatF.slice(0, 16) : base.shadowMatF, array: !!this._shadow.array }
      : null;
    let taaJitterPx = [0, 0];
    const needPost = !!(post || hdr || this._linear); // linear は出力エンコードのためポスト必須
    // 物体速度バッファ（既定OFF。TAA / モーションブラーのどちらかが要求したときだけ描く）
    const motionSettings = post && post.effects
      ? normalizeMotionBlurSettings(capPostEffectSettings('motionBlur', post.effects.get('motionBlur') || {}, this._quality)) : null;
    const velocityRequested = !!((taaOn && taaSettings.velocityBuffer)
      || (motionSettings && motionSettings.enabled && motionSettings.velocityBuffer
        && motionSettings.strength > 0 && motionSettings.shutter > 0 && camera.fov));
    const velocityNeeded = !!(velocityRequested && needPost);
    this._velocityTex = null;
    this.stats.velocityBuffer = velocityNeeded ? 'on (rigid only)'
      : velocityRequested ? 'unsupported (post-processing off)' : 'off';
    if (taaOn && velocityNeeded) this.stats.taa = 'on (object velocity)';
    let postW=W,postH=H;
    if(needPost){const scale=Math.min(post?(post.resolutionScale||1):1,this._quality.postResolutionScale);postW=Math.max(1,Math.round(W*scale));postH=Math.max(1,Math.round(H*scale));const t=this._ensurePostTarget(postW,postH,hdr,ssrOn);if(hdr&&!t.float){hdr=false;this.stats.hdrReason=this.hdrFallbackReason||'RGBA16F target unavailable';}var msaa=taaOn?null:(wantMsaa?this._ensureMsaa(postW,postH,aaSettings.samples,hdr,ssrOn):(hdr?this._ensureMsaa(postW,postH,4,true,ssrOn):null));gl.bindFramebuffer(gl.FRAMEBUFFER,msaa?msaa.fbo:t.fbo);gl.viewport(0,0,postW,postH);}
    else gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    gl.viewport(0, 0, postW, postH); this._pass++;
    base.vpF = Float32Array.from(camera.viewProjection);
    if (taaOn) {
      const taaKey = postW + 'x' + postH + '|' + (hdr ? 'hdr' : 'ldr') + '|' + taaSettings.jitterScale;
      if (taaKey !== this._taaKey) { this._taaKey = taaKey; this._taaHistoryValid = false; this._taaFrame = 0; }
      taaJitterPx = taaJitter(this._taaFrame, taaSettings.jitterScale);
      this._taaFrame++;
    }
    const bg = this._lin(scene.background); gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.depthMask(true); this._st.depthWrite = true; gl.enable(gl.DEPTH_TEST); this._st.depthTest = true;
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const opaque = this._opaque, transp = this._transp; opaque.length = 0; transp.length = 0;
    for (const m of lists.meshes) {
      if (m.frustumCulled) { m.updateWorldBounds(); if (!this.frustum.intersectsAABB(m.wmin, m.wmax)) { st.culledObjects++; continue; } }
      if (this.visibilityFilter && !this.visibilityFilter(m, camera)) { st.visibilityCulled++; continue; } // 追加の可視判定フック（オクルージョンカリング等を外部から接続できる）
      st.visibleObjects++;
      (m.material.transparent ? transp : opaque).push(m);
    }
    for (const m of lists.instanced) { st.visibleObjects++; (m.material.transparent ? transp : opaque).push(m); }
    opaque.sort((a, b) => ((a.renderOrder || 0) - (b.renderOrder || 0)) || (a.material.id - b.material.id) || (a.geometry.id - b.geometry.id));
    sortTransparent(transp, cam); // 段階3: 境界中心距離で遠い順（水・ガラスの重なり破綻を減らす）
    const drawLists = (excludeSurface) => {
      for (const o of opaque) { if (excludeSurface && o.material.surface) continue; this._renderState(o.material, false); o.type === 'Mesh' ? this._drawMesh(o, base, false) : this._drawInstanced(o, base, false); }
      // R5: 透明物は Gバッファを上書き・ブレンドしない（不透明の反射マスクを守る）。
      // WebGL2 には colorMaski/disablei が無いので、描画先を COLOR_ATTACHMENT0 だけに絞る。
      if (this._ssrActive) gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      for (const o of transp) { if (excludeSurface && o.material.surface) continue; this._renderState(o.material, true); o.type === 'Mesh' ? this._drawMesh(o, base, false) : this._drawInstanced(o, base, false); }
      if (this._ssrActive) gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    };
    // 動的GI: 変化検出と優先再捕捉の計画（既定OFFでは検出も走らない）
    const dynamicPlan = (this._probes.length && !ctx.disableProbes)
      ? this._planDynamicGi(scene, lists, base.time) : [];
    if (!this._probes.length || ctx.disableProbes) this.stats.dynamicGi = 'off';
    // R2: 反射プローブの捕捉（必要なプローブだけ。本パスの描画先は後で戻す）
    if (this._probes.length && !ctx.disableProbes && (dynamicPlan.length || this._probes.some(pr => pr.shouldCapture(base.time)))) {
      this._captureProbes(scene, lists, base, bg, dynamicPlan);
      this.stats.reflectionProbes = this._probes.filter(pr => pr.environment).length;
      if (needPost) { const t = this._ensurePostTarget(postW, postH, hdr, ssrOn); gl.bindFramebuffer(gl.FRAMEBUFFER, msaa ? msaa.fbo : t.fbo); }
      else gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, postW, postH); this._pass++;
      gl.clearColor(bg[0], bg[1], bg[2], 1); gl.depthMask(true); this._st.depthWrite = true;
      gl.enable(gl.DEPTH_TEST); this._st.depthTest = true; gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    }
    // 段階3: 水・ガラス・鏡があるフレームだけ追加パス（無いシーンは従来どおり1パス）
    const surfaceMeshes = [...opaque, ...transp].filter(o => o.material.surface);
    this._sceneColorTex = null; this._sceneDepthTex = null; this._reflectTex = null; this._reflectTexWater = null; this._reflectTexMirror = null; this._surfaceTime = base.time; this._surfaceW = postW; this._surfaceH = postH;
    this.stats.surfacePasses = 0;
    if (surfaceMeshes.length && !ctx.disableSurfaces) {
      const savedVp = base.vpF, savedShadow = base.shadowOn;
      const needRefraction = surfaceMeshes.some(o => (o.material.surface.type === 'water' && (o.material.surface.settings.refractionStrength ?? 0.55) > 0) || (o.material.surface.type === 'glass' && (o.material.surface.settings.refractionStrength ?? 0.8) > 0));
      // R4: 水があるフレームは屈折が無くてもシーンデプスが要る（水深・岸泡）
      const needSceneAux = needRefraction || surfaceMeshes.some(o => o.material.surface.type === 'water');
      if (!mat4.invert(this._invViewProjection, camera.viewProjection)) mat4.identity(this._invViewProjection);
      const reflMeshes = [];
      const mirrorMesh = surfaceMeshes.find(o => o.material.surface.type === 'mirror' && (o.material.surface.settings.strength ?? 1) > 0);
      const waterMesh = surfaceMeshes.find(o => o.material.surface.type === 'water' && (o.material.surface.settings.reflectionStrength ?? 0.85) > 0 && (o.material.surface.settings.reflectionResolution ?? 512) > 0);
      if (mirrorMesh) reflMeshes.push(['_reflectTargetMirror', '_reflectTexMirror', mirrorMesh]);
      if (waterMesh) reflMeshes.push(['_reflectTargetWater', '_reflectTexWater', waterMesh]);
      const surfRes = Math.max(64, Math.min(2048, this._quality.reflectionResolution, Math.max(...surfaceMeshes.map(o => o.material.surface.settings.resolution || o.material.surface.settings.reflectionResolution || 512))));
      const sw = Math.max(1, Math.round(surfRes * postW / Math.max(postW, postH))), sh2 = Math.max(1, Math.round(surfRes * postH / Math.max(postW, postH)));
      const renderAux = (target, vpF, flip) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo); gl.viewport(0, 0, target.w, target.h); this._pass++;
        base.vpF = vpF; base.shadowOn = false;
        gl.clearColor(bg[0], bg[1], bg[2], 1); gl.depthMask(true); this._st.depthWrite = true;
        gl.enable(gl.DEPTH_TEST); this._st.depthTest = true; gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        if (flip) gl.frontFace(gl.CW);
        drawLists(true);
        if (flip) gl.frontFace(gl.CCW);
        this.stats.surfacePasses++;
      };
      this.stats.surfaceHdr = this.hdrSupported ? 'on' : 'unsupported';
      if (needSceneAux) { const t = this._ensureSurfaceTarget('_sceneColorTarget', sw, sh2, { hdr: true, depthTexture: true }); if (t) { renderAux(t, savedVp, false); this._sceneColorTex = t.tex; this._sceneDepthTex = t.depthTex; } }
      this.stats.waterDepth = this._sceneDepthTex ? 'scene-depth' : 'proxy';
      for (const [targetKey, texKey, reflMesh] of reflMeshes) {
        // 平面判定: geometry 寸法×基底長（transparent.js）。基底長だけだと
        // スケール (1,1,1) の板で X 軸を法線と誤判定する。
        const plane = reflectionPlaneForMesh(reflMesh);
        let n = plane.normal;
        // 法線はカメラ側へ向ける（反射行列自体は符号反転で不変）。
        const camPos = [camera._world[12], camera._world[13], camera._world[14]];
        const toCam = [camPos[0] - plane.point[0], camPos[1] - plane.point[1], camPos[2] - plane.point[2]];
        if (n[0] * toCam[0] + n[1] * toCam[1] + n[2] * toCam[2] < 0) n = [-n[0], -n[1], -n[2]];
        const R = reflectionMatrix(plane.point, n);
        const view = new Float64Array(16); mat4.invert(view, camera._world);
        const rv = new Float64Array(16); mat4.multiply(rv, view, R);
        const proj = new Float64Array(16); mat4.invert(proj, view); mat4.multiply(proj, camera.viewProjection, proj);
        // 斜め近平面クリッピング: 鏡平面を反射カメラのビュー空間へ移し、
        // 近平面を鏡平面に置き換えて裏側の映り込みを切る。
        // 平面 covector は逆転置で移す: c_v = (rv^-1)^T c_w。
        const cw = [n[0], n[1], n[2], -(n[0] * plane.point[0] + n[1] * plane.point[1] + n[2] * plane.point[2])];
        const invRv = new Float64Array(16);
        let clipProj = proj;
        if (mat4.invert(invRv, rv)) {
          let clip = [0, 1, 2, 3].map(i => invRv[i * 4] * cw[0] + invRv[i * 4 + 1] * cw[1] + invRv[i * 4 + 2] * cw[2] + invRv[i * 4 + 3] * cw[3]);
          const nl = Math.hypot(clip[0], clip[1], clip[2]);
          if (nl > 1e-9) {
            clip = clip.map(v => v / nl);
            if (clip[3] < 0) clip = clip.map(v => -v); // 法線を反射カメラ側へ（d>0）
            // カメラが平面に近すぎると斜め近平面が退化するので通常射影へ戻す
            if (clip[3] > 1e-3) clipProj = obliqueClipProjection(proj, clip);
          }
        }
        const rvp = new Float64Array(16); mat4.multiply(rvp, clipProj, rv);
        const t = this._ensureSurfaceTarget(targetKey, sw, sh2, { hdr: true });
        if (t) { renderAux(t, Float32Array.from(rvp), true); this[texKey] = t.tex; this._reflectTex = t.tex; }
      }
      base.vpF = savedVp; base.shadowOn = savedShadow;
      // 本パスの描画先へ戻す
      if (needPost) { const t = this._ensurePostTarget(postW, postH, hdr, ssrOn); gl.bindFramebuffer(gl.FRAMEBUFFER, msaa ? msaa.fbo : t.fbo); } // 段階1 HDR MSAA へ戻す（surface 補助パス後に postTarget 直描きすると MSAA 解決で上書きされる）
      else gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, postW, postH); this._pass++;
      gl.clearColor(bg[0], bg[1], bg[2], 1); gl.depthMask(true); this._st.depthWrite = true;
      gl.enable(gl.DEPTH_TEST); this._st.depthTest = true; gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    }
    // R7: ジッタは本パスだけ（影・補助パス・プローブ捕捉は無ジッタ）
    if (taaOn) base.vpF = Float32Array.from(jitteredViewProjection(camera.viewProjection, taaJitterPx, postW, postH));
    // R9: SSAO間接光化（既定OFF。mode:'indirect' のときだけ深度プリパスで
    // AOを先に計算し、主シェーダで間接光だけに掛ける。直接光は暗くしない）
    const aoSettings = normalizeAoSettings(capPostEffectSettings('ao', post && post.effects ? (post.effects.get('ao') || {}) : {}, this._quality));
    this._aoIndirectTex = null;
    if (aoSettings.enabled && aoSettings.mode === 'indirect') {
      if (!camera.fov) this.stats.ao = 'unsupported (perspective camera only)';
      else {
        const aoTex = this._renderAoIndirect(opaque, base, camera, aoSettings, postW, postH);
        if (aoTex) { this._aoIndirectTex = aoTex; this._aoIndirectSize = [postW, postH]; this.stats.ao = 'on (indirect)'; }
        else this.stats.ao = 'unsupported (AO depth target unavailable)';
        // 主パスの描画先へ戻す（色・深度は消さない。AO計算で変わった状態を戻す）
        if (needPost) { const t = this._ensurePostTarget(postW, postH, hdr, ssrOn); gl.bindFramebuffer(gl.FRAMEBUFFER, msaa ? msaa.fbo : t.fbo); }
        else gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, postW, postH); this._pass++;
        gl.enable(gl.DEPTH_TEST); gl.depthMask(true);
        this._st.depthTest = null; this._st.depthWrite = null; this._st.blend = null;
      }
    } else if (!aoSettings.enabled) this.stats.ao = 'off';
    // R5: 本パスだけ Gバッファを書く（補助パス・プローブ捕捉では書かない）
    this._ssrActive = ssrOn;
    if (ssrOn) gl.clearBufferfv(gl.COLOR, 1, new Float32Array([0.5, 0.5, 1, 0]));
    drawLists(false);
    this._ssrActive = false;
    st.msaa = needPost && msaa ? msaa.samples : 0;
    if (needPost && msaa) { // マルチサンプルを解決（色と深度。R5: Gバッファも）
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, msaa.fbo); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this._postTarget.fbo);
      gl.readBuffer(gl.COLOR_ATTACHMENT0);
      gl.drawBuffers(ssrOn ? [gl.COLOR_ATTACHMENT0, gl.NONE] : [gl.COLOR_ATTACHMENT0]);
      gl.blitFramebuffer(0, 0, postW, postH, 0, 0, postW, postH, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT, gl.NEAREST);
      if (ssrOn && msaa.gbuffer && this._postTarget.gbuffer) {
        gl.readBuffer(gl.COLOR_ATTACHMENT1);
        gl.drawBuffers([gl.NONE, gl.COLOR_ATTACHMENT1]);
        gl.blitFramebuffer(0, 0, postW, postH, 0, 0, postW, postH, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        gl.readBuffer(gl.COLOR_ATTACHMENT0);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      }
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    }
    // 段階5: 現在の逆VP（モーションブラーのワールド復元用）
    if (!mat4.invert(this._invViewProjection, camera.viewProjection)) mat4.identity(this._invViewProjection);
    if (velocityNeeded) {
      this._renderVelocity(opaque, camera, base.vpF, postW, postH, base.lodBias);
      this._storePrevModels(lists);
    }
    let taaSourceTex = null;
    if (needPost && taaOn) taaSourceTex = this._renderTAA(this._postTarget.tex, this._postTarget.depth, postW, postH, taaSettings, hdr, taaJitterPx,
      taaSettings.velocityBuffer ? this._velocityTex : null);
    if(needPost)this._postPass(post,postW,postH,{hdr, linear: this._linear, sourceTex: taaSourceTex});
    st.hdr = hdr ? 'on' : (wantHdr ? 'unsupported' : 'off');
    st.colorSpace = this._linear ? (hdr ? 'linear' : 'linear-ldr-fallback') : 'legacy';
    st.colorSpaceReason = this._linear && !hdr ? (this.hdrFallbackReason || 'RGBA16F target unavailable') : null;
    // 段階5: 前フレームVPを毎フレーム保持（初回フレームは null のままで速度0）
    if (!this._prevViewProjection) this._prevViewProjection = mat4.create();
    mat4.copy(this._prevViewProjection, camera.viewProjection);
    this._bindVAO(null);
    this._timerEnd();
    st.textureBytes = this._bytes.tex; st.gpuBytes = this._bytes.geo + this._bytes.tex + this._bytes.inst + this._bytes.shadow + W * H * 8;
    return true;
  }

  /** 現在のフレームバッファから RGBA を読む（描画直後の同一タスク内で呼ぶ）。 */
  readPixels(x = 0, y = 0, w = this.canvas.width, h = this.canvas.height) {
    const out = new Uint8Array(w * h * 4); this.gl.readPixels(x, y, w, h, this.gl.RGBA, this.gl.UNSIGNED_BYTE, out); return out;
  }
  get gpuBytesBreakdown() { return Object.assign({}, this._bytes); }
  get statistics() { return this.stats; }

  /** キャンバスの実ピクセルサイズとビューポートを設定する（Engine.resize とは独立に使える）。 */
  resize(width, height, pixelRatio = 1) {
    if (this.disposed) throw new MassiveEngineError('レンダラは破棄済みです。', 'E_DISPOSED');
    const w = Math.max(1, Math.round(width * pixelRatio)), h = Math.max(1, Math.round(height * pixelRatio));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    this.gl.viewport(0, 0, w, h);
    return { width: w, height: h, pixelRatio };
  }

  dispose() {
    if (this.disposed) return; this.disposed = true; const gl = this.gl;
    if (!gl.isContextLost()) {
      for (const r of Array.from(this._resources)) { if (r.positions) this._freeGeometry(r); else if (r.wrapS) this._freeTexture(r); else this._freeInstanced(r); }
      this._freeShadow(); this._freeLocal(); if (this._white) gl.deleteTexture(this._white);
      this._freePostTarget();if(this._postProgram)gl.deleteProgram(this._postProgram);if(this._postVao)gl.deleteVertexArray(this._postVao);
      for (const t of [this._sceneColorTarget, this._reflectTarget, this._reflectTargetWater, this._reflectTargetMirror, this._probeTarget, this._probeTargetHdr, this._aoDepthTarget]) if (t) this._freeSurfaceTarget(t);
      for (const t of [this._bloomA, this._bloomB, this._aoA, this._aoB, this._ssrTarget, this._taaHistoryA, this._taaHistoryB]) if (t) { gl.deleteFramebuffer(t.fbo); gl.deleteTexture(t.tex); }
      if (this._volTarget) { gl.deleteFramebuffer(this._volTarget.fbo); gl.deleteTexture(this._volTarget.tex); gl.deleteTexture(this._volTarget.texT); }
      if (this._velocityTarget) { gl.deleteFramebuffer(this._velocityTarget.fbo); gl.deleteTexture(this._velocityTarget.tex); gl.deleteRenderbuffer(this._velocityTarget.depth); }
      if (this._velocityPrograms) for (const pr of Object.values(this._velocityPrograms)) gl.deleteProgram(pr.p);
      if (this._volDummyArray) gl.deleteTexture(this._volDummyArray);
      if (this._volProgram) gl.deleteProgram(this._volProgram.p);
      if (this._brightProgram) gl.deleteProgram(this._brightProgram.p); if (this._blurProgram) gl.deleteProgram(this._blurProgram.p); if (this._aoProgram) gl.deleteProgram(this._aoProgram.p); if (this._aoBlurProgram) gl.deleteProgram(this._aoBlurProgram.p); if (this._ssrProgram) gl.deleteProgram(this._ssrProgram.p); if (this._taaProgram) gl.deleteProgram(this._taaProgram.p);
      for (const p of this.programs.values()) gl.deleteProgram(p.program);
      if (this._timer) for (const q of this._timer.pending) gl.deleteQuery(q);
    } else for (const r of this._resources) if (r._gpu) r._gpu.delete(this);
    this._resources.clear(); this.programs.clear();
    if (this._autoEnv) { this._autoEnv.dispose(); this._autoEnv = null; this._autoEnvKey = ''; }
    super.dispose();
  }
}
