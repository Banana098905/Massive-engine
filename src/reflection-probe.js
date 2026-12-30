/*
 * R2: 反射プローブ（場所ごとの環境捕捉）。
 *
 * 原理: 金属・ガラスの映り込みは「その場所から見える周囲の景色」で決まる。
 * 全体で1つの環境（scene.environment / environmentAuto）だけだと、赤い壁の
 * そばでも青い空しか映らない。プローブは置いた場所から周囲を6方向で描画して
 * equirect 環境として焼き（GGX事前フィルタ + SH）、影響範囲内の材質の
 * IBL をその環境へブレンドする。箱投影（box projection）で、反射方向を
 * 影響箱の面まで伸ばしてからプローブ位置基準の方向へ直すため、室内の
 * 壁の映り込みが位置ずれしにくい。
 *
 * 既定OFF互換: プローブを scene に入れなければ従来と完全に同じ。
 * enabled:false / environment 未捕捉のプローブも無効（偽装しない）。
 *
 * 2026-12-30: HDR捕捉（captureHdr:true、RGBA16F読み戻し）と
 * キューブマップ直接サンプル（cubeMap:true）を追加。どちらも既定OFFで、
 * 既定は従来の LDR + equirect 焼きと同一。HDR が使えない環境では LDR へ
 * 落ち、理由を captureFallbackReason / stats に公開する（偽装しない）。
 *
 * 制限（PARTIAL）:
 * - 既定の捕捉は LDR（RGBA8）読み戻しのため、太陽のような HDR の明点は潰れる。
 *   captureHdr:true でも拡張が無い環境では同じく潰れる（理由を公開）。
 * - 捕捉時に PBR 材質と水・ガラス・鏡（surface）は描かない
 *   （自己映り込みと再帰を避けるため）。空・非PBRの物は映る。
 * - 1オブジェクトにつき効くプローブは最大2つ（重み順）。
 * - WebGPU 側は未対応（従来経路のまま）。
 */
import { Node } from './node.js';
import { EnvironmentMap, blendEnvironmentData } from './ibl.js';

export const REFLECTION_PROBE_CUBE_FORMATS = Object.freeze(['auto', 'rgbe8', 'rgba16f']);

export const REFLECTION_PROBE_RESOLUTIONS = Object.freeze([32, 64, 128, 256, 512]);
export const REFLECTION_PROBE_UPDATE_MODES = Object.freeze(['once', 'manual', 'everyFrame', 'interval']);
export const MAX_ACTIVE_REFLECTION_PROBES = 2;

const clamp = (v, a, b, d) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(a, Math.min(b, v)) : d);
const vec3Or = (v, d) => (v && v.length >= 3 && [v[0], v[1], v[2]].every(Number.isFinite) ? [v[0], v[1], v[2]] : d.slice());

/** プローブ設定を正規化する（不正値は既定へ、範囲はクランプ）。 */
export function normalizeReflectionProbeOptions(o = {}) {
  const res = REFLECTION_PROBE_RESOLUTIONS.includes(o.resolution) ? o.resolution
    : REFLECTION_PROBE_RESOLUTIONS.reduce((best, r) => (Math.abs(r - (o.resolution || 128)) < Math.abs(best - (o.resolution || 128)) ? r : best), 128);
  const size = vec3Or(o.size, [12, 8, 12]).map(v => Math.max(0.1, Math.min(10000, Math.abs(v))));
  return {
    enabled: o.enabled !== false,
    resolution: res,
    size, // 影響箱の大きさ（中心はプローブ位置）
    blendDistance: clamp(o.blendDistance, 0, 1000, 3),
    intensity: clamp(o.intensity, 0, 8, 1),
    priority: clamp(o.priority, -1000, 1000, 0),
    updateMode: REFLECTION_PROBE_UPDATE_MODES.includes(o.updateMode) ? o.updateMode : 'once',
    updateInterval: clamp(o.updateInterval, 0.05, 3600, 1), // 秒（interval 時）
    near: clamp(o.near, 0.01, 100, 0.1),
    far: clamp(o.far, 1, 20000, 500),
    boxProjection: o.boxProjection !== false,
    captureHdr: !!o.captureHdr, // RGBA16F 捕捉（既定OFF=従来LDR）
    cubeMap: !!o.cubeMap, // キューブマップ直接サンプル（既定OFF=equirect）
    cubeFormat: REFLECTION_PROBE_CUBE_FORMATS.includes(o.cubeFormat) ? o.cubeFormat : 'auto',
    prefilterSamples: Math.max(8, Math.min(1024, (o.prefilterSamples | 0) || 64)),
  };
}

/**
 * 位置 pos に対するプローブの重み 0..1（シェーダと同式）。
 * 影響箱の中は1、外は blendDistance かけて 0 へ落ちる。
 * blendDistance=0 のときは箱の境界で即座に切れる。
 */
export function reflectionProbeWeightAt(probe, pos) {
  if (!probe || probe.enabled === false) return 0;
  const c = probe.worldPosition ? probe.worldPosition() : (probe.position || [0, 0, 0]);
  const s = probe.size || [12, 8, 12];
  const dx = Math.max(Math.abs(pos[0] - c[0]) - s[0] / 2, 0);
  const dy = Math.max(Math.abs(pos[1] - c[1]) - s[1] / 2, 0);
  const dz = Math.max(Math.abs(pos[2] - c[2]) - s[2] / 2, 0);
  const d = Math.hypot(dx, dy, dz);
  if (d <= 0) return 1;
  const bd = probe.blendDistance ?? 3;
  if (bd <= 0 || d >= bd) return 0;
  const t = 1 - d / bd;
  return t * t * (3 - 2 * t);
}

/**
 * 箱投影: 表面位置 pos から反射方向 dir の光線を影響箱の面まで伸ばし、
 * 交点−プローブ位置 を正規化して返す（シェーダと同式）。
 * 箱投影OFF・交点が無い場合は dir をそのまま返す。
 */
export function boxProjectDirection(probe, pos, dir) {
  const dl = Math.hypot(dir[0], dir[1], dir[2]) || 1;
  const d = [dir[0] / dl, dir[1] / dl, dir[2] / dl];
  if (!probe || probe.boxProjection === false) return d;
  const c = probe.worldPosition ? probe.worldPosition() : (probe.position || [0, 0, 0]);
  const s = probe.size || [12, 8, 12];
  let t = Infinity;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-8) continue;
    const half = s[i] / 2;
    const t1 = (c[i] + half - pos[i]) / d[i];
    const t2 = (c[i] - half - pos[i]) / d[i];
    const tt = Math.max(t1, t2);
    if (tt > 0) t = Math.min(t, tt);
  }
  if (!Number.isFinite(t)) return d;
  const hit = [pos[0] + d[0] * t - c[0], pos[1] + d[1] * t - c[1], pos[2] + d[2] * t - c[2]];
  const hl = Math.hypot(hit[0], hit[1], hit[2]);
  return hl > 1e-9 ? [hit[0] / hl, hit[1] / hl, hit[2] / hl] : d;
}

/**
 * 位置 pos で効くプローブを最大 max 個、重み×優先度順に選ぶ。
 * environment（捕捉済み環境）が無いプローブは選ばない。
 */
export function selectReflectionProbes(probes, pos, max = MAX_ACTIVE_REFLECTION_PROBES) {
  if (!probes || !probes.length) return [];
  return probes
    .filter(p => p && p.enabled !== false && p.environment)
    .map(p => ({ probe: p, weight: reflectionProbeWeightAt(p, pos) }))
    .filter(x => x.weight > 0)
    .sort((a, b) => (b.weight + (b.probe.priority || 0) * 0.001) - (a.weight + (a.probe.priority || 0) * 0.001))
    .slice(0, Math.max(0, max));
}

/**
 * 6方向の捕捉画像（RGBA8、resolution×resolution）から equirect HDR データ
 * {width:2*res, height:res, data:Float32Array} を作る純粋関数。
 * faces の順序: [+X, -X, +Y, -Y, +Z, -Z]。各面は「その方向を向いたカメラ」の
 * 画像（左上が u=-1,v=+1）。方向の約束は EnvironmentMap / envUV と同一:
 *   dir = [sinθcosφ, cosθ, sinθsinφ]、u = atan2(z,x)/2π+0.5、v = 1-θ/π。
 * 面は Uint8Array（RGBA8、0..255）か Float32Array（RGBA HDR、1.0超え可）。
 * Float32 の場合は HDR の明点がそのまま残る。
 */
export function cubeFacesToEquirect(faces, resolution) {
  const res = resolution | 0;
  if (!faces || faces.length !== 6 || !(res > 0)) throw new TypeError('cubeFacesToEquirect: faces 6枚と resolution が必要です。');
  for (const f of faces) if (!f || f.length < res * res * 4) throw new TypeError('cubeFacesToEquirect: 各面は resolution×resolution×4 の RGBA（Uint8/Float32）が必要です。');
  const w = res * 2, h = res, data = new Float32Array(w * h * 3);
  // 面ごとの基底: forward / right / up（カメラ規約: 右手系、up は画面上）
  // right は「その方向を向いたカメラの画面右」。捕捉側の lookAt と一致させる
  // （ここを取り違えると映り込みが左右反転する）。
  const BASIS = [
    [[1, 0, 0], [0, 0, 1], [0, 1, 0]],    // +X: 右は +Z
    [[-1, 0, 0], [0, 0, -1], [0, 1, 0]],  // -X: 右は -Z
    [[0, 1, 0], [-1, 0, 0], [0, 0, -1]],  // +Y: 右は -X、上は -Z
    [[0, -1, 0], [-1, 0, 0], [0, 0, 1]],  // -Y: 右は -X、上は +Z
    [[0, 0, 1], [-1, 0, 0], [0, 1, 0]],   // +Z: 右は -X
    [[0, 0, -1], [1, 0, 0], [0, 1, 0]],   // -Z: 右は +X
  ];
  for (let y = 0; y < h; y++) {
    const theta = (1 - (y + 0.5) / h) * Math.PI, st = Math.sin(theta), ct = Math.cos(theta);
    for (let x = 0; x < w; x++) {
      const phi = ((x + 0.5) / w - 0.5) * 2 * Math.PI;
      const d = [st * Math.cos(phi), ct, st * Math.sin(phi)];
      // 主軸で面を選ぶ
      const ax = Math.abs(d[0]), ay = Math.abs(d[1]), az = Math.abs(d[2]);
      let face = 0;
      if (ax >= ay && ax >= az) face = d[0] >= 0 ? 0 : 1;
      else if (ay >= az) face = d[1] >= 0 ? 2 : 3;
      else face = d[2] >= 0 ? 4 : 5;
      const [fwd, right, up] = BASIS[face];
      const denom = d[0] * fwd[0] + d[1] * fwd[1] + d[2] * fwd[2];
      const u = (d[0] * right[0] + d[1] * right[1] + d[2] * right[2]) / denom; // -1..1
      const v = (d[0] * up[0] + d[1] * up[1] + d[2] * up[2]) / denom;
      // 双線形（面の端はクランプ。継ぎ目は近似）
      const px = (u * 0.5 + 0.5) * res - 0.5, py = (0.5 - v * 0.5) * res - 0.5;
      const x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
      const xi = Math.max(0, Math.min(res - 1, x0)), xj = Math.max(0, Math.min(res - 1, x0 + 1));
      const yi = Math.max(0, Math.min(res - 1, y0)), yj = Math.max(0, Math.min(res - 1, y0 + 1));
      const img = faces[face], o = (y * w + x) * 3;
      const scale = img instanceof Float32Array ? 1 : 1 / 255;
      const taps = [[xi, yi, (1 - fx) * (1 - fy)], [xj, yi, fx * (1 - fy)], [xi, yj, (1 - fx) * fy], [xj, yj, fx * fy]];
      for (const [tx, ty, wt] of taps) {
        const so = (ty * res + tx) * 4;
        data[o] += img[so] * scale * wt; data[o + 1] += img[so + 1] * scale * wt; data[o + 2] += img[so + 2] * scale * wt;
      }
    }
  }
  return { width: w, height: h, data };
}

export class ReflectionProbe extends Node {
  /**
   * 使い方:
   *   const probe = new ME.ReflectionProbe({ size:[16,8,16], resolution:128, updateMode:'once' });
   *   probe.setPosition(0, 2, 0); scene.add(probe);
   * renderer が次フレームで周囲を捕捉し、影響範囲内の PBR/ガラスの
   * 映り込みへブレンドする。手動で環境を渡す場合は setEnvironment()。
   */
  constructor(options = {}) {
    super(options.name || 'ReflectionProbe');
    this.type = 'ReflectionProbe';
    const o = normalizeReflectionProbeOptions(options);
    Object.assign(this, o);
    if (options.position) this.setPosition(options.position[0], options.position[1], options.position[2]);
    this.environment = null;      // EnvironmentMap（捕捉後 or setEnvironment 後）
    this.needsUpdate = true;      // 次の描画で捕捉する
    this.captureCount = 0;
    this.lastCaptureTime = -Infinity;
    this.lastCaptureMs = 0;
    this.captureError = null;     // 捕捉に失敗した理由（偽装しない）
    this.captureHdrActual = false; // 直近の捕捉が実際にHDRだったか
    this.captureFallbackReason = null; // HDR希望がLDRへ落ちた理由（無ければnull）
    this.lastCaptureReason = null; // 'initial'|'invalidate'|'interval'|'everyFrame'|'dynamic-*' 等
    this.dynamicScore = 0;        // 動的GIの蓄積スコア（renderer が更新）
    if (options.environment) this.setEnvironment(options.environment);
  }
  worldPosition() {
    this.updateWorldMatrix();
    return [this._world[12], this._world[13], this._world[14]];
  }
  /** 次の描画で捕捉し直す（manual / once の再捕捉にも使う）。 */
  invalidate() { this.needsUpdate = true; return this; }
  /**
   * 環境を手動で渡す。EnvironmentMap、または {width,height,data}（equirect HDR）。
   * 渡した環境は捕捉で上書きされないよう needsUpdate を下ろす
   * （updateMode:'everyFrame'/'interval' のときは捕捉が優先される）。
   */
  setEnvironment(env) {
    if (!env) { this.environment = null; return this; }
    this.environment = env instanceof EnvironmentMap ? env
      : new EnvironmentMap(env, { intensity: 1, name: 'reflection-probe', prefilter: true, prefilterSamples: this.prefilterSamples, cubeMap: this.cubeMap, cubeResolution: this.resolution, cubeFormat: this.cubeFormat === 'rgba16f' ? 'rgba16f' : 'rgbe8' });
    this.needsUpdate = false;
    return this;
  }
  /** 時刻 time（秒）で捕捉すべきか。renderer が毎フレーム聞く。 */
  shouldCapture(time = 0) {
    if (!this.enabled) return false;
    if (this.needsUpdate) return true;
    if (this.updateMode === 'everyFrame') return true;
    if (this.updateMode === 'interval') return time - this.lastCaptureTime >= this.updateInterval;
    return false; // once / manual は invalidate() まで再捕捉しない
  }
  /**
   * 捕捉結果を受け取る（renderer 内部用）。faces は cubeFacesToEquirect の
   * 入力形式（Uint8 RGBA8 / Float32 RGBA HDR、カメラ6面・上原点）。
   * meta: {hdr, fallbackReason, cubeMap, cubeFormat, blend, reason, resolution}
   * blend（0..1、新しい捕捉の重み）が1未満で前回環境がある場合は
   * equirect データとカメラ面を時間方向に混ぜてから焼く（動的GIの
   * ちらつき抑制）。初回捕捉はブレンドしない。
   */
  _acceptCapture(faces, time, ms, meta = {}) {
    const res = meta.resolution || this.resolution;
    const eq = cubeFacesToEquirect(faces, res);
    const old = this.environment;
    const blend = typeof meta.blend === 'number' && Number.isFinite(meta.blend)
      ? Math.max(0, Math.min(1, meta.blend)) : 1;
    const floatFaces = faces.every(f => f instanceof Float32Array) ? faces : null;
    let cubeFaces = floatFaces || faces;
    let captureFaces = floatFaces;
    if (blend < 1 && old && old.data && old.width === eq.width && old.height === eq.height) {
      eq.data = blendEnvironmentData(old.data, eq.data, blend);
      if (floatFaces && old.captureFaces && old.captureFaces[0].length === floatFaces[0].length) {
        cubeFaces = floatFaces.map((f, i) => blendEnvironmentData(old.captureFaces[i], f, blend));
        captureFaces = cubeFaces;
      } else {
        // 前回のカメラ面が無い場合は、ブレンド済み equirect からキューブを焼く
        cubeFaces = null;
      }
    }
    const cubeMap = meta.cubeMap !== undefined ? !!meta.cubeMap : !!this.cubeMap;
    const cubeFormat = meta.cubeFormat === 'rgba16f' ? 'rgba16f' : 'rgbe8';
    this.environment = new EnvironmentMap(eq, {
      intensity: 1, name: 'reflection-probe', prefilter: true,
      prefilterSamples: this.prefilterSamples,
      cubeMap, cubeResolution: res, cubeFaces: cubeMap ? cubeFaces : null, cubeFormat,
      captureFaces,
    });
    if (old && old !== this.environment) old.dispose();
    this.needsUpdate = false;
    this.captureCount++;
    this.lastCaptureTime = time;
    this.lastCaptureMs = ms;
    this.captureError = null;
    this.captureHdrActual = !!meta.hdr;
    this.captureFallbackReason = meta.fallbackReason || null;
    this.lastCaptureReason = meta.reason || this.lastCaptureReason;
    this.dynamicScore = 0;
    return this.environment;
  }
  dispose() {
    if (this.environment) { this.environment.dispose(); this.environment = null; }
    super.dispose();
  }
}

export const REFLECTION_PROBE_STATUS = Object.freeze({
  capture: 'PARTIAL (6方向描画→GGX事前フィルタ。既定はLDR+equirect、captureHdr/cubeMapでHDR捕捉+キューブ直接サンプル。HDR不可環境はLDRへ落ち理由を公開)',
  blend: 'IMPLEMENTED (影響箱+ブレンド距離、最大2プローブ、箱投影)',
  diffuse: 'IMPLEMENTED (SH irradiance もプローブへブレンド)',
  glass: 'IMPLEMENTED (ガラスの映り込みにも適用)',
  captureExclusions: 'PARTIAL (捕捉時にPBR材質と水・ガラス・鏡は描かない)',
  webgpu: 'NOT IMPLEMENTED (WebGPU側は従来経路)',
});
