/*
 * P3: イメージベースドライティング（IBL）。
 *
 * HDR の equirectangular 画像から:
 *  - スペキュラ用の RGBE テクスチャ（RGBA8。WebGL2 のコア機能だけで HDR レンジを保つ）
 *  - 拡散用の球面調和（SH 9 係数）による irradiance
 * を生成する。shader 側は mip チェーンを roughness で選ぶ近似スペキュラ + 解析 env BRDF。
 *
 * 2026-12-29: GGX 事前フィルタ（重要度サンプリング、CPU）と split-sum BRDF LUT を追加。
 * EnvironmentMap({prefilter:true}) / EnvironmentMap.analytic() で有効。既定は従来の
 * mip 近似のまま（互換維持）。
 *
 * 2026-12-30: キューブマップ直接サンプルを追加（{cubeMap:true}、既定OFF）。
 * 6面へ GGX 事前フィルタしたミップを焼き、シェーダは samplerCube で方向を
 * そのまま引くため equirect の極の歪みが無い。格納は RGBE8 か RGBA16F
 * （cubeFormat）。equirect テクスチャと SH は互換・拡散用に残す。
 * 実 GPU の見た目は未確認（NOT VERIFIED）。
 */
import { Texture } from './texture.js';
import { parseColor } from './util.js';
import { sunLighting } from './sun.js';

const Y00 = 0.282095, Y1 = 0.488603, Y2 = 1.092548, Y20 = 0.315392, Y22 = 0.546274;

/** 方向 n（単位ベクトル）の SH 基底（9 係数）。順序: Y00, Y1(y), Y1(z), Y1(x), Y2(xy), Y2(yz), Y2(3z²-1), Y2(xz), Y2(x²-y²)。 */
export function shBasis(x, y, z, out = new Float64Array(9)) {
  out[0] = Y00;
  out[1] = Y1 * y; out[2] = Y1 * z; out[3] = Y1 * x;
  out[4] = Y2 * x * y; out[5] = Y2 * y * z; out[6] = Y20 * (3 * z * z - 1); out[7] = Y2 * x * z; out[8] = Y22 * (x * x - y * y);
  return out;
}
const CONVOLVE = [Math.PI, 2 * Math.PI / 3, 2 * Math.PI / 3, 2 * Math.PI / 3, Math.PI / 4, Math.PI / 4, Math.PI / 4, Math.PI / 4, Math.PI / 4];

/** 生の SH 射影係数（9×RGB）に irradiance 用の畳み込みを適用する。 */
export function shConvolveIrradiance(proj) {
  const out = new Float32Array(27);
  for (let k = 0; k < 9; k++) for (let c = 0; c < 3; c++) out[k * 3 + c] = proj[k * 3 + c] * CONVOLVE[k];
  return out;
}

/** irradiance 係数から方向 n の irradiance を評価する（shader と同じ式）。 */
export function shIrradiance(coeffs, n) {
  const [x, y, z] = n, b = shBasis(x, y, z);
  let r = 0, g = 0, b2 = 0;
  for (let k = 0; k < 9; k++) { r += coeffs[k * 3] * b[k]; g += coeffs[k * 3 + 1] * b[k]; b2 += coeffs[k * 3 + 2] * b[k]; }
  return [r, g, b2];
}

/** RGB 浮動小数 → RGBE（Radiance 形式）。 */
export function encodeRGBE(r, g, b, out = new Uint8Array(4)) {
  const m = Math.max(r, g, b);
  if (!(m > 1e-32) || !Number.isFinite(m)) { out[0] = out[1] = out[2] = out[3] = 0; return out; }
  let e = Math.ceil(Math.log2(m));
  const scale = 256 / Math.pow(2, e);
  out[0] = Math.max(0, Math.min(255, Math.floor(r * scale)));
  out[1] = Math.max(0, Math.min(255, Math.floor(g * scale)));
  out[2] = Math.max(0, Math.min(255, Math.floor(b * scale)));
  out[3] = Math.max(0, Math.min(255, e + 128));
  return out;
}

/** RGBE → RGB 浮動小数。 */
export function decodeRGBE(r, g, b, e) {
  if (e === 0) return [0, 0, 0];
  const f = Math.pow(2, e - 128 - 8);
  return [r * f, g * f, b * f];
}

export class EnvironmentMap {
  /**
   * @param {{width:number,height:number,data?:Float32Array,rgbe?:Uint8Array}} hdr parseHDR の戻り値（または同等のデータ）
   * @param {{intensity?:number,name?:string}} [options]
   */
  constructor(hdr, { intensity = 1, name = '', prefilter = false, prefilterSamples = 128, prefilterLevels = 0,
    cubeMap = false, cubeResolution = 0, cubeFaces = null, cubeFormat = 'rgbe8', cubeLevels = 0, captureFaces = null } = {}) {
    if (!hdr || !(hdr.width > 0) || !(hdr.height > 0)) throw new TypeError('EnvironmentMap: {width,height,data} が必要です。');
    const w = this.width = hdr.width | 0, h = this.height = hdr.height | 0;
    if (!hdr.data && !hdr.rgbe) throw new TypeError('EnvironmentMap: data（Float32Array RGB）または rgbe が必要です。');
    this.name = name;
    this.intensity = Number.isFinite(intensity) ? Math.max(0, intensity) : 1;
    // RGBE: 既存の rgbe を優先し、無ければ data から作る
    if (hdr.rgbe && hdr.rgbe.length === w * h * 4) this.rgbe = Uint8Array.from(hdr.rgbe);
    else {
      this.rgbe = new Uint8Array(w * h * 4);
      for (let i = 0; i < w * h; i++) encodeRGBE(hdr.data[i * 3], hdr.data[i * 3 + 1], hdr.data[i * 3 + 2], this.rgbe.subarray(i * 4, i * 4 + 4));
    }
    this.mipCount = Math.floor(Math.log2(Math.max(w, h))) + 1;
    this.sh = this._project(hdr.data);
    // 動的GIの時間ブレンド用に元データを保持する（参照のみ。書き換えない約束）
    this.data = hdr.data || null;
    this.captureFaces = captureFaces || null; // プローブ捕捉のカメラ6面（Float32 RGBA、上原点）
    this.cubeMap = false; this.cubeResolution = 0; this.cubeMipCount = 0; this.cubeFormat = null;
    // GGX 事前フィルタ（任意）。data が無い（rgbe のみ）場合は復号してから焼く。
    this.prefiltered = false; this.brdfLut = null; this.prefilterMs = 0;
    let mipLevels = null;
    if (prefilter) {
      const t0 = Date.now();
      const src = hdr.data || (() => { const d = new Float32Array(w * h * 3); for (let i = 0; i < w * h; i++) { const c = decodeRGBE(this.rgbe[i*4], this.rgbe[i*4+1], this.rgbe[i*4+2], this.rgbe[i*4+3]); d[i*3]=c[0]; d[i*3+1]=c[1]; d[i*3+2]=c[2]; } return d; })();
      const levels = prefilterLevels > 0 ? Math.min(prefilterLevels, this.mipCount) : this.mipCount;
      mipLevels = prefilterEnvironmentGGX(src, w, h, { levels, samples: prefilterSamples });
      this.mipCount = levels;
      this.prefiltered = true;
      this.brdfLut = getSharedBrdfLutTexture();
      this.prefilterMs = Date.now() - t0;
    }
    // キューブマップ（任意・既定OFF）。cubeFaces（カメラ6面）があれば
    // equirect を経由せず直接変換し、無ければ equirect データから焼く。
    // GGX 事前フィルタのミップ + 既存 BRDF LUT と接続する。
    let cubeMipLevels = null;
    if (cubeMap) {
      const t0 = Date.now();
      const res = Math.max(8, Math.min(512, Math.round(cubeResolution) || (cubeFaces ? Math.round(Math.sqrt(cubeFaces[0].length / 4)) : Math.max(16, h >> 1))));
      const format = cubeFormat === 'rgba16f' ? 'rgba16f' : 'rgbe8';
      let faces;
      if (cubeFaces) {
        const srcRes = Math.round(Math.sqrt(cubeFaces[0].length / 4));
        faces = cameraFacesToCubeFaces(cubeFaces, srcRes, res);
      } else {
        const src = hdr.data || (() => { const d = new Float32Array(w * h * 3); for (let i = 0; i < w * h; i++) { const c = decodeRGBE(this.rgbe[i*4], this.rgbe[i*4+1], this.rgbe[i*4+2], this.rgbe[i*4+3]); d[i*3]=c[0]; d[i*3+1]=c[1]; d[i*3+2]=c[2]; } return d; })();
        faces = equirectToCubeFaces(src, w, h, res);
      }
      const baked = prefilterCubeEnvironmentGGX(faces, res, { levels: cubeLevels, samples: prefilterSamples, format });
      cubeMipLevels = baked.levels;
      this.cubeMap = true; this.cubeResolution = res;
      this.cubeMipCount = baked.mipCount; this.cubeFormat = format;
      this.cubeFaces = faces; // Float32 RGBA 6面（GLキューブ配置。検査・ブレンド用）
      this.prefiltered = true;
      if (!this.brdfLut) this.brdfLut = getSharedBrdfLutTexture();
      this.prefilterMs += Date.now() - t0;
    }
    this.texture = new Texture({ data: this.rgbe, width: w, height: h }, { name: name || 'environment', minFilter: 'mipmap', magFilter: 'linear', wrapS: 'repeat', wrapT: 'clamp', flipY: false, mipLevels, cubeMipLevels, cubeFormat: this.cubeFormat || 'rgbe8' });
  }
  _project(data) {
    const w = this.width, h = this.height, proj = new Float32Array(27), b = new Float64Array(9);
    const get = (x, y) => {
      const o = (y * w + x) * 3;
      return data ? [data[o], data[o + 1], data[o + 2]] : decodeRGBE(this.rgbe[(y * w + x) * 4], this.rgbe[(y * w + x) * 4 + 1], this.rgbe[(y * w + x) * 4 + 2], this.rgbe[(y * w + x) * 4 + 3]);
    };
    for (let y = 0; y < h; y++) {
      const v = (y + 0.5) / h, theta = (1 - v) * Math.PI, st = Math.sin(theta), ct = Math.cos(theta), dw = st * (Math.PI / h) * (2 * Math.PI / w);
      for (let x = 0; x < w; x++) {
        const phi = ((x + 0.5) / w - 0.5) * 2 * Math.PI, dx = st * Math.cos(phi), dy = ct, dz = st * Math.sin(phi);
        shBasis(dx, dy, dz, b);
        const c = get(x, y);
        for (let k = 0; k < 9; k++) { proj[k * 3] += c[0] * b[k] * dw; proj[k * 3 + 1] += c[1] * b[k] * dw; proj[k * 3 + 2] += c[2] * b[k] * dw; }
      }
    }
    return shConvolveIrradiance(proj);
  }
  /** roughness（0..1）に対応する mip レベル。 */
  lodForRoughness(roughness) { return Math.max(0, Math.min(this.mipCount - 1, roughness * (this.mipCount - 1))); }
  /** キューブ側の roughness→mip（cubeMap でない場合は equirect 側と同じ）。 */
  cubeLodForRoughness(roughness) { return cubeLodForRoughness(roughness, this.cubeMap ? this.cubeMipCount : this.mipCount); }
  /**
   * 空・地面・地平線・太陽を焼いた解析環境マップを作る（本格 IBL の代替）。
   * scene.environment に直接入れても、scene.environmentAuto 経由で
   * renderer に自動生成させてもよい。オプションは ANALYTIC_ENV_DEFAULTS 参照。
   */
  static analytic(options = {}) {
    const { width, height, data, options: o } = analyticEnvironmentData(options);
    const env = new EnvironmentMap({ width, height, data }, { intensity: o.intensity, name: 'analytic-env', prefilter: options.prefilter !== false, prefilterSamples: options.prefilterSamples || 48, prefilterLevels: options.prefilterLevels || 7, cubeMap: !!options.cubeMap, cubeResolution: options.cubeResolution || 128, cubeFormat: options.cubeFormat || 'rgbe8', cubeLevels: options.cubeLevels || 0 });
    env.analyticOptions = o;
    return env;
  }
  dispose() { this.texture.dispose(); }
}

/*
 * 解析的環境マップ（段階2の本格 IBL が来るまでの金属用フォールバック）。
 *
 * 背景: PBR シェーダには「IBL が無い場合」の解析近似があるが、材料になる色が
 * u_ambient（ほぼ無彩色）と太陽色だけなので、空の青・地面の暗さ・地平線の帯が
 * 無く、鉄の球が鈍い灰色＋点ハイライトになる。そこで空グラデーション・地面・
 * 地平線の明るい帯・太陽円盤とにじみを equirect HDR として焼き、既存の IBL 経路
 * （SH 拡散 + mip スペキュラ + 解析 env BRDF）にそのまま乗せる。
 * scene.environment（本格 IBL）が設定されていればそちらが常に優先され、
 * この生成物は使われない（renderer 側で保証）。
 *
 * 方向の約束は EnvironmentMap._project / シェーダ envUV と同一:
 *   theta = (1 - (y+0.5)/h) * PI, phi = ((x+0.5)/w - 0.5) * 2PI
 *   dir = [sin(theta)cos(phi), cos(theta), sin(theta)sin(phi)]
 * つまり行 y=0 が下（地面側）、y=h-1 が上（天頂側）。
 * 色はエンジン全体と同じくリニア変換なしの表示値系で扱う。
 */

const clamp01 = v => Math.max(0, Math.min(1, v));
const finiteOr = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const smoothstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const colorOr = (c, d) => {
  if (c === undefined || c === null) return d.slice();
  const out = parseColor(c, [0, 0, 0]);
  return [Math.max(0, out[0]), Math.max(0, out[1]), Math.max(0, out[2])];
};
const unitOrNull = v => {
  if (!v || v.length < 3) return null;
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-9 && Number.isFinite(l) ? [v[0] / l, v[1] / l, v[2] / l] : null;
};

/** 解析環境の既定値（昼）。色は [r,g,b] / 0xRRGGBB / '#rrggbb' のどれでも可。 */
export const ANALYTIC_ENV_DEFAULTS = Object.freeze({
  skyTop: [0.07, 0.30, 0.72],
  skyHorizon: [0.62, 0.78, 0.94],
  ground: [0.10, 0.085, 0.065],
  groundHorizon: [0.34, 0.30, 0.25],
  sunDirection: null, // 太陽へ向かう単位ベクトル。null = 太陽円盤なし
  sunColor: [1, 0.93, 0.82],
  sunIntensity: 20, // 太陽円盤の HDR 輝度（空の明るさ ~1 に対して）
  horizonGlow: 1, // 地平線の明るい帯の強さ 0..2
  skyStructure: 0.6, // 空・地面の緩いまだら（映り込みの形を作る）0..1
  intensity: 1.15, // u_envIntensity へそのまま渡る
  width: 256,
  height: 128,
});

/** 解析環境オプションを正規化する（不正値は既定へ、範囲はクランプ）。 */
export function normalizeAnalyticEnvironmentOptions(o = {}) {
  const d = ANALYTIC_ENV_DEFAULTS;
  const width = Math.max(16, Math.min(1024, Math.round(finiteOr(o.width, d.width))));
  return {
    skyTop: colorOr(o.skyTop, d.skyTop),
    skyHorizon: colorOr(o.skyHorizon, d.skyHorizon),
    ground: colorOr(o.ground, d.ground),
    groundHorizon: colorOr(o.groundHorizon, d.groundHorizon),
    sunDirection: unitOrNull(o.sunDirection === undefined ? d.sunDirection : o.sunDirection),
    sunColor: colorOr(o.sunColor, d.sunColor),
    sunIntensity: Math.max(0, Math.min(200, finiteOr(o.sunIntensity, d.sunIntensity))),
    horizonGlow: Math.max(0, Math.min(2, finiteOr(o.horizonGlow, d.horizonGlow))),
    skyStructure: clamp01(finiteOr(o.skyStructure, d.skyStructure)),
    intensity: Math.max(0, Math.min(8, finiteOr(o.intensity, d.intensity))),
    width,
    height: Math.max(8, Math.min(512, Math.round(finiteOr(o.height, Math.max(8, width >> 1))))),
  };
}

/**
 * 方向 dir（単位ベクトル）へ向かう解析環境の色。o は正規化済みオプション。
 * 空: 地平線の淡色から天頂の濃色へ指数的に寄る（地平線付近だけ明るい帯が残る）。
 * 地面: 空よりずっと暗く暖かい。金属の上下コントラストはこの明暗差で出る。
 * 太陽: 円盤（半径約2.6度。実物0.53度では 256px 幅で潰れるため演出として拡大）
 *       + 近い halo + 広い前方散乱。太陽が低いときは地平線の太陽側が染まる。
 */
export function analyticSkyColor(dir, o) {
  const t = Math.max(-1, Math.min(1, dir[1]));
  // 空グラデーション
  const gSky = t > 0 ? (1 - Math.exp(-2.4 * t)) / (1 - Math.exp(-2.4)) : 0;
  let r = o.skyHorizon[0] + (o.skyTop[0] - o.skyHorizon[0]) * gSky;
  let g = o.skyHorizon[1] + (o.skyTop[1] - o.skyHorizon[1]) * gSky;
  let b = o.skyHorizon[2] + (o.skyTop[2] - o.skyHorizon[2]) * gSky;
  // 空の緩いまだら（完全なグラデーションだとクロームに形が映らない）
  if (o.skyStructure > 0) {
    const n = Math.sin(dir[0] * 3.1 + 1.7) * Math.sin(dir[2] * 2.3 - 0.6)
      + Math.sin((dir[0] + dir[2]) * 1.9 + dir[1] * 4.0);
    const k = 1 + 0.035 * o.skyStructure * n * smoothstep(0.03, 0.3, t);
    r *= k; g *= k; b *= k;
  }
  // 地面（地平線際は少し明るく、真下は暗い）
  const gGnd = t < 0 ? (1 - Math.exp(1.8 * t)) / (1 - Math.exp(-1.8)) : 0;
  let gr = o.groundHorizon[0] + (o.ground[0] - o.groundHorizon[0]) * gGnd;
  let gg = o.groundHorizon[1] + (o.ground[1] - o.groundHorizon[1]) * gGnd;
  let gb = o.groundHorizon[2] + (o.ground[2] - o.groundHorizon[2]) * gGnd;
  if (o.skyStructure > 0) {
    const n = Math.sin(dir[0] * 5.3 - 0.8) * Math.sin(dir[2] * 4.1 + 2.2);
    const k = 1 + 0.06 * o.skyStructure * n * smoothstep(-0.03, -0.3, t);
    gr *= k; gg *= k; gb *= k;
  }
  // 地平線は鋭めに切る（クローム球の赤道に明暗の境界線が出るのが金属らしさ）
  const w = smoothstep(-0.012, 0.025, t);
  r = gr + (r - gr) * w; g = gg + (g - gg) * w; b = gb + (b - gb) * w;
  // 地平線の明るい帯
  if (o.horizonGlow > 0) {
    const band = Math.exp(-Math.abs(t) / 0.055) * 0.32 * o.horizonGlow;
    r += o.skyHorizon[0] * band; g += o.skyHorizon[1] * band; b += o.skyHorizon[2] * band;
  }
  // 太陽
  const sd = o.sunDirection;
  if (sd && o.sunIntensity > 0) {
    const cosA = Math.max(-1, Math.min(1, dir[0] * sd[0] + dir[1] * sd[1] + dir[2] * sd[2]));
    // 円盤は角度ではなく cos 閾値で（acos を避ける。半径 0.052→0.038 rad でなめらかに）
    const disc = smoothstep(Math.cos(0.052), Math.cos(0.038), cosA);
    const c = Math.max(cosA, 0), c2 = c * c, c4 = c2 * c2;
    const halo = ((c > 0.85 ? Math.pow(c, 600) + 0.18 * Math.pow(c, 90) : 0)
      + 0.03 * c4 * c4) * o.sunIntensity * 0.12;
    const sun = disc * o.sunIntensity + halo;
    r += o.sunColor[0] * sun; g += o.sunColor[1] * sun; b += o.sunColor[2] * sun;
    // 太陽が低いとき、地平線の太陽側だけが染まる（夕方の映り込みの形）
    const lowSun = clamp01(1 - sd[1] * 1.6);
    if (lowSun > 0) {
      const hl = Math.hypot(dir[0], dir[2]), sl = Math.hypot(sd[0], sd[2]);
      if (hl > 1e-6 && sl > 1e-6) {
        const az = Math.max(0, (dir[0] * sd[0] + dir[2] * sd[2]) / (hl * sl));
        const az2 = az * az;
        const glow = az2 * az2 * Math.exp(-Math.abs(t) * 5) * 0.3 * lowSun
          * Math.min(1, o.sunIntensity / 8);
        r += o.sunColor[0] * glow; g += o.sunColor[1] * glow; b += o.sunColor[2] * glow;
      }
    }
  }
  return [Math.max(0, r), Math.max(0, g), Math.max(0, b)];
}

/** 解析環境を equirect HDR データ {width,height,data} として焼く。 */
export function analyticEnvironmentData(options = {}) {
  const o = normalizeAnalyticEnvironmentOptions(options);
  const { width: w, height: h } = o;
  const data = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    const theta = (1 - (y + 0.5) / h) * Math.PI, st = Math.sin(theta), ct = Math.cos(theta);
    for (let x = 0; x < w; x++) {
      const phi = ((x + 0.5) / w - 0.5) * 2 * Math.PI;
      const c = analyticSkyColor([st * Math.cos(phi), ct, st * Math.sin(phi)], o);
      const i = (y * w + x) * 3;
      data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2];
    }
  }
  return { width: w, height: h, data, options: o };
}

/**
 * シーンの状態（背景色・太陽）から解析環境オプションを導く純粋関数。
 * 太陽がある場合は段階1の sunLighting（高度連動の空色）と揃え、夕方は橙の
 * 地平線・夜は暗い空になる。overrides が最後に勝つ。
 * input: { background, sunDirection（太陽へ向かう向き）, sunColor, sunIntensity, overrides }
 */
export function deriveAnalyticEnvironment(input = {}) {
  const overrides = input.overrides && typeof input.overrides === 'object' ? input.overrides : {};
  const sd = unitOrNull(input.sunDirection);
  let base;
  if (sd) {
    const elev = Math.asin(Math.max(-1, Math.min(1, sd[1]))) * 180 / Math.PI;
    const L = sunLighting(elev);
    const hor = L.skyHorizon;
    base = {
      skyTop: L.skyTop,
      skyHorizon: hor,
      ground: [hor[0] * 0.30 + 0.015, hor[1] * 0.26 + 0.010, hor[2] * 0.20 + 0.006],
      groundHorizon: [hor[0] * 0.52, hor[1] * 0.46, hor[2] * 0.38],
      sunDirection: sd,
      sunColor: input.sunColor !== undefined ? input.sunColor : L.sunColor,
      // 方向光の強さ（昼 ~1〜2）→ 円盤 HDR 輝度。地平線下では円盤を消す
      sunIntensity: elev < -1.5 ? 0
        : Math.max(0, Math.min(3, finiteOr(input.sunIntensity, L.sunIntensity))) * 14,
    };
  } else {
    const bg = colorOr(input.background, [0.025, 0.045, 0.075]);
    base = {
      skyTop: [bg[0] * 0.4, bg[1] * 0.6, bg[2]],
      skyHorizon: bg,
      ground: [bg[0] * 0.3, bg[1] * 0.26, bg[2] * 0.2],
      groundHorizon: [bg[0] * 0.52, bg[1] * 0.46, bg[2] * 0.38],
      sunDirection: null,
      sunIntensity: 0,
    };
  }
  return normalizeAnalyticEnvironmentOptions({ ...base, ...overrides });
}

/**
 * キャッシュ判定キー。intensity は焼き直し不要（uniform で即時反映）なので含めない。
 * 太陽方向・色は量子化し、スライダーの微小変化で毎フレーム焼き直さない。
 */
export function analyticEnvironmentKey(o) {
  const q = (v, step) => Math.round(v / step);
  const qc = c => c.map(v => q(v, 0.02)).join(',');
  return [
    qc(o.skyTop), qc(o.skyHorizon), qc(o.ground), qc(o.groundHorizon), qc(o.sunColor),
    o.sunDirection ? o.sunDirection.map(v => q(v, 0.02)).join(',') : '-',
    q(o.sunIntensity, 0.5), q(o.horizonGlow, 0.05), q(o.skyStructure, 0.05),
    o.width, o.height,
  ].join('|');
}

/* ============================================================
 * GGX 事前フィルタ + split-sum BRDF LUT（2026-12-29 追加）
 *
 * 原理: 粗い面の反射は「反射方向を中心に GGX 分布で広がった環境の平均」。
 * 従来の mip 近似（箱フィルタ）は広がり方が粗さと合わず、太陽のような
 * 小さい強い光が粗い金属で正しく広がらなかった。ここでは roughness ごとに
 * GGX 重要度サンプリング（Hammersley 列、決定的）で環境を畳み込み、
 * ミップチェーンの各レベルに焼く。シェーダは従来どおり
 * textureLod(env, R, roughness*(mipCount-1)) で読むだけなので互換。
 *
 * BRDF LUT: split-sum の第2項 ∫ BRDF(NoV, roughness) を (NoV, roughness)
 * の2D表に事前計算する。従来の解析近似（Karis）より、特に粗い面と
 * 浅い角度で正確。値は RG を RGBA8 に格納（0..1）。
 *
 * 制限（PARTIAL）: equirect への事前フィルタなので極付近でサンプル密度が
 * 偏る。キューブマップ化は次段階。CPU 焼き込みのため大きい HDR では
 * 時間がかかる（prefilterMs に記録）。WebGPU 側は未対応。
 * ============================================================ */

/** Hammersley 列の i 番目（決定的な低食い違い列）。 */
export function hammersley(i, n) {
  let bits = i >>> 0;
  bits = ((bits << 16) | (bits >>> 16)) >>> 0;
  bits = (((bits & 0x55555555) << 1) | ((bits & 0xAAAAAAAA) >>> 1)) >>> 0;
  bits = (((bits & 0x33333333) << 2) | ((bits & 0xCCCCCCCC) >>> 2)) >>> 0;
  bits = (((bits & 0x0F0F0F0F) << 4) | ((bits & 0xF0F0F0F0) >>> 4)) >>> 0;
  bits = (((bits & 0x00FF00FF) << 8) | ((bits & 0xFF00FF00) >>> 8)) >>> 0;
  return [i / n, (bits >>> 0) / 4294967296];
}

/** GGX 分布からハーフベクトルを重要度サンプリングする（N=+Z の接線空間）。 */
export function importanceSampleGGX(xi, roughness) {
  const a = Math.max(0.04, roughness * roughness);
  const phi = 2 * Math.PI * xi[0];
  const cosT = Math.sqrt((1 - xi[1]) / (1 + (a * a - 1) * xi[1]));
  const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
  return [sinT * Math.cos(phi), sinT * Math.sin(phi), cosT];
}

function tangentBasis(n) {
  const up = Math.abs(n[1]) < 0.999 ? [0, 1, 0] : [1, 0, 0];
  let tx = up[1] * n[2] - up[2] * n[1], ty = up[2] * n[0] - up[0] * n[2], tz = up[0] * n[1] - up[1] * n[0];
  const l = Math.hypot(tx, ty, tz) || 1; tx /= l; ty /= l; tz /= l;
  const bx = n[1] * tz - n[2] * ty, by = n[2] * tx - n[0] * tz, bz = n[0] * ty - n[1] * tx;
  return [[tx, ty, tz], [bx, by, bz]];
}

/** equirect HDR データを方向 d で双線形サンプルする（経度はラップ、緯度はクランプ）。 */
export function sampleEquirect(data, w, h, d) {
  const u = Math.atan2(d[2], d[0]) / (2 * Math.PI) + 0.5;
  const v = 1 - Math.acos(Math.max(-1, Math.min(1, d[1]))) / Math.PI;
  const x = u * w - 0.5, y = v * h - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const xi = ((x0 % w) + w) % w, xj = (xi + 1) % w;
  const yi = Math.max(0, Math.min(h - 1, y0)), yj = Math.max(0, Math.min(h - 1, y0 + 1));
  const out = [0, 0, 0];
  const taps = [[xi, yi, (1 - fx) * (1 - fy)], [xj, yi, fx * (1 - fy)], [xi, yj, (1 - fx) * fy], [xj, yj, fx * fy]];
  for (const [px, py, wt] of taps) { const o = (py * w + px) * 3; out[0] += data[o] * wt; out[1] += data[o + 1] * wt; out[2] += data[o + 2] * wt; }
  return out;
}

/**
 * 環境を GGX で事前フィルタし、RGBE ミップチェーン [{data,width,height}] を返す。
 * level i の roughness は i/(levels-1)。level0 は元の RGBE（roughness 0）。
 * samples はレベルごとのサンプル数（粗いレベルほど効く。既定128）。
 */
export function prefilterEnvironmentGGX(data, w, h, { levels = 0, samples = 128 } = {}) {
  const maxLevels = Math.floor(Math.log2(Math.max(w, h))) + 1;
  const L = Math.max(2, Math.min(levels > 0 ? levels : maxLevels, maxLevels));
  const N = Math.max(8, Math.min(4096, samples | 0));
  const out = [];
  for (let level = 0; level < L; level++) {
    const lw = Math.max(1, w >> level), lh = Math.max(1, h >> level);
    const rgbe = new Uint8Array(lw * lh * 4);
    const roughness = L === 1 ? 0 : level / (L - 1);
    if (level === 0) {
      for (let i = 0; i < w * h; i++) encodeRGBE(data[i * 3], data[i * 3 + 1], data[i * 3 + 2], rgbe.subarray(i * 4, i * 4 + 4));
    } else {
      // ハーフベクトル列はレベル内で共通なので先に作る（決定的・再利用）
      const hs = new Float32Array(N * 3);
      for (let i = 0; i < N; i++) { const hv = importanceSampleGGX(hammersley(i, N), roughness); hs[i*3]=hv[0]; hs[i*3+1]=hv[1]; hs[i*3+2]=hv[2]; }
      for (let y = 0; y < lh; y++) {
        const theta = (1 - (y + 0.5) / lh) * Math.PI, st = Math.sin(theta), ct = Math.cos(theta);
        for (let x = 0; x < lw; x++) {
          const phi = ((x + 0.5) / lw - 0.5) * 2 * Math.PI;
          const nx = st * Math.cos(phi), ny = ct, nz = st * Math.sin(phi);
          const [t, b] = tangentBasis([nx, ny, nz]);
          let r = 0, g = 0, bl = 0, wsum = 0;
          for (let i = 0; i < N; i++) {
            const hvx = hs[i*3], hvy = hs[i*3+1], hvz = hs[i*3+2];
            const hx = t[0]*hvx + b[0]*hvy + nx*hvz;
            const hy = t[1]*hvx + b[1]*hvy + ny*hvz;
            const hz = t[2]*hvx + b[2]*hvy + nz*hvz;
            const VoH = hx*nx + hy*ny + hz*nz;
            const lx = 2*VoH*hx - nx, ly = 2*VoH*hy - ny, lz = 2*VoH*hz - nz;
            const NoL = lx*nx + ly*ny + lz*nz;
            if (NoL <= 0) continue;
            // equirect 双線形（割り当てなし版。sampleEquirect と同じ約束）
            const u = Math.atan2(lz, lx) / (2*Math.PI) + 0.5;
            const v = 1 - Math.acos(Math.max(-1, Math.min(1, ly))) / Math.PI;
            const sx = u*w - 0.5, sy = v*h - 0.5;
            const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx-x0, fy = sy-y0;
            const xi = ((x0 % w) + w) % w, xj = (xi+1) % w;
            const yi = Math.max(0, Math.min(h-1, y0)), yj = Math.max(0, Math.min(h-1, y0+1));
            const w00=(1-fx)*(1-fy), w10=fx*(1-fy), w01=(1-fx)*fy, w11=fx*fy;
            const o00=(yi*w+xi)*3, o10=(yi*w+xj)*3, o01=(yj*w+xi)*3, o11=(yj*w+xj)*3;
            r  += (data[o00]*w00 + data[o10]*w10 + data[o01]*w01 + data[o11]*w11) * NoL;
            g  += (data[o00+1]*w00 + data[o10+1]*w10 + data[o01+1]*w01 + data[o11+1]*w11) * NoL;
            bl += (data[o00+2]*w00 + data[o10+2]*w10 + data[o01+2]*w01 + data[o11+2]*w11) * NoL;
            wsum += NoL;
          }
          const o = (y * lw + x) * 4;
          if (wsum > 0) encodeRGBE(r / wsum, g / wsum, bl / wsum, rgbe.subarray(o, o + 4));
        }
      }
    }
    out.push({ data: rgbe, width: lw, height: lh });
  }
  return out;
}

/**
 * split-sum BRDF LUT を計算する。戻り値 {size, data:Float32Array(RG), texture用RGBA8は別関数}。
 * x = NoV、y = roughness。F = F0 + (1-F0)(1-VoH)^5 を F0*A + B に分離した A,B。
 */
export function computeBrdfLut(size = 128, samples = 256) {
  const S = Math.max(8, Math.min(512, size | 0)), N = Math.max(16, Math.min(4096, samples | 0));
  const data = new Float32Array(S * S * 2);
  for (let y = 0; y < S; y++) {
    const roughness = (y + 0.5) / S;
    const a = Math.max(0.04, roughness * roughness), a2 = a * a;
    for (let x = 0; x < S; x++) {
      const NoV = (x + 0.5) / S;
      const vx = Math.sqrt(1 - NoV * NoV), vy = 0, vz = NoV; // N=+Z
      let A = 0, B = 0;
      for (let i = 0; i < N; i++) {
        const hv = importanceSampleGGX(hammersley(i, N), roughness);
        const VoH = vx * hv[0] + vy * hv[1] + vz * hv[2];
        const lx = 2 * VoH * hv[0] - vx, ly = 2 * VoH * hv[1] - vy, lz = 2 * VoH * hv[2] - vz;
        const NoL = Math.max(lz, 0), NoH = Math.max(hv[2], 0);
        if (NoL <= 0 || VoH <= 0) continue;
        // Smith-GGX correlated visibility（シェーダと同じ式）
        const lv = NoL * Math.sqrt(NoV * NoV * (1 - a2) + a2);
        const ll = NoV * Math.sqrt(NoL * NoL * (1 - a2) + a2);
        const Vis = 0.5 / Math.max(lv + ll, 1e-5);
        const G = 4 * Vis * NoL * VoH / Math.max(NoH, 1e-5); // pdf=D*NoH/(4VoH) で割った重み
        const Fc = Math.pow(1 - VoH, 5);
        A += (1 - Fc) * G; B += Fc * G;
      }
      const o = (y * S + x) * 2;
      data[o] = A / N; data[o + 1] = B / N;
    }
  }
  return { size: S, data };
}

let _sharedBrdfLut = null;
/** 共有 BRDF LUT テクスチャ（初回だけ計算。128x128 RGBA8、R=A, G=B）。 */
export function getSharedBrdfLutTexture() {
  if (_sharedBrdfLut) return _sharedBrdfLut;
  const { size, data } = computeBrdfLut(128, 256);
  const rgba = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    rgba[i * 4] = Math.round(Math.max(0, Math.min(1, data[i * 2])) * 255);
    rgba[i * 4 + 1] = Math.round(Math.max(0, Math.min(1, data[i * 2 + 1])) * 255);
    rgba[i * 4 + 3] = 255;
  }
  _sharedBrdfLut = new Texture({ data: rgba, width: size, height: size },
    { name: 'brdf-lut', minFilter: 'linear', magFilter: 'linear', wrapS: 'clamp', wrapT: 'clamp', flipY: false });
  return _sharedBrdfLut;
}

/* ============================================================
 * キューブマップ IBL（2026-12-30 追加、既定OFF）
 *
 * 原理: equirect は極付近でテクセル密度が偏り、上下方向の映り込みが
 * 歪む。キューブマップは方向ベクトルをそのまま6面へ写すため歪みが
 * 小さく、ハードウェアが面の継ぎ目も補間する（seamless cube filtering
 * は WebGL2 コア）。ここでは OpenGL のキューブマップ規約
 * （面順 +X,-X,+Y,-Y,+Z,-Z、sc/tc 表）で面データを保持し、
 * シェーダは textureLod(samplerCube, dir, lod) で直接引く。
 *
 * 面データの配置: 各面 Float32Array RGBA、行 = v（0 が t=0 側）。
 * アップロード時は flipY なしでそのまま渡す（renderer 側）。
 *
 * 制限（PARTIAL）:
 * - CPU 焼き込み。大きい解像度では時間がかかる（prefilterMs）。
 * - 事前フィルタのソースサンプルは面内クランプで、面の端をまたぐ
 *   広いローブは近似（継ぎ目でわずかに痩せる可能性）。
 * - 拡散は従来どおり SH。キューブ化するのはスペキュラ側だけ。
 * - WebGPU 側は未対応。
 * ============================================================ */

export const CUBE_FACE_NAMES = Object.freeze(['+X', '-X', '+Y', '-Y', '+Z', '-Z']);
export const CUBE_ENV_FORMATS = Object.freeze(['rgbe8', 'rgba16f']);

/**
 * 方向 dir → キューブ面と UV（OpenGL 規約）。純粋関数。
 * 戻り値 {face:0..5, u:0..1, v:0..1}。面順は CUBE_FACE_NAMES。
 */
export function directionToCubeFaceUV(dir) {
  const x = dir[0], y = dir[1], z = dir[2];
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  let face, sc, tc, ma;
  if (ax >= ay && ax >= az) {
    ma = ax;
    if (x >= 0) { face = 0; sc = -z; tc = -y; } else { face = 1; sc = z; tc = -y; }
  } else if (ay >= az) {
    ma = ay;
    if (y >= 0) { face = 2; sc = x; tc = z; } else { face = 3; sc = x; tc = -z; }
  } else {
    ma = az;
    if (z >= 0) { face = 4; sc = x; tc = -y; } else { face = 5; sc = -x; tc = -y; }
  }
  const inv = ma > 1e-12 ? 1 / ma : 0;
  return { face, u: 0.5 * (sc * inv + 1), v: 0.5 * (tc * inv + 1) };
}

/** キューブ面と UV → 方向（単位ベクトル）。directionToCubeFaceUV の逆。 */
export function cubeFaceUVToDirection(face, u, v) {
  const sc = 2 * u - 1, tc = 2 * v - 1;
  let d;
  switch (face) {
    case 0: d = [1, -tc, -sc]; break;
    case 1: d = [-1, -tc, sc]; break;
    case 2: d = [sc, 1, tc]; break;
    case 3: d = [sc, -1, -tc]; break;
    case 4: d = [sc, -tc, 1]; break;
    default: d = [-sc, -tc, -1]; break;
  }
  const l = Math.hypot(d[0], d[1], d[2]) || 1;
  return [d[0] / l, d[1] / l, d[2] / l];
}

/** roughness（0..1）→ キューブ事前フィルタの mip レベル。シェーダと同式。 */
export function cubeLodForRoughness(roughness, mipCount) {
  const m = Math.max(1, mipCount | 0);
  const r = typeof roughness === 'number' && Number.isFinite(roughness) ? Math.max(0, Math.min(1, roughness)) : 0;
  return r * (m - 1);
}

/** IEEE 754 half float（Uint16）→ JS number。 */
export function halfToFloat(h) {
  const sign = (h >> 15) & 1, exp = (h >> 10) & 0x1f, frac = h & 0x3ff;
  if (exp === 0) return (sign ? -1 : 1) * (frac / 1024) * Math.pow(2, -14);
  if (exp === 31) return frac ? NaN : (sign ? -Infinity : Infinity);
  return (sign ? -1 : 1) * (1 + frac / 1024) * Math.pow(2, exp - 15);
}

const _f32view = new DataView(new ArrayBuffer(4));
/** JS number → IEEE 754 half float（Uint16、最近接丸め・非正規化対応）。 */
export function floatToHalf(v) {
  if (Number.isNaN(v)) return 0x7e00;
  if (v === Infinity) return 0x7c00;
  if (v === -Infinity) return 0xfc00;
  _f32view.setFloat32(0, v);
  const bits = _f32view.getUint32(0);
  const sign = (bits >> 16) & 0x8000;
  let exp = ((bits >> 23) & 0xff) - 112; // 127-15
  let frac = bits & 0x7fffff;
  if (exp >= 31) return sign | 0x7c00; // overflow → Inf
  if (exp <= 0) {
    if (exp < -10) return sign; // underflow → 0
    frac |= 0x800000;
    const shift = 14 - exp;
    let half = frac >> shift;
    const rest = frac & ((1 << shift) - 1);
    const halfway = 1 << (shift - 1);
    if (rest > halfway || (rest === halfway && (half & 1))) half++;
    return sign | half;
  }
  // 通常数: 仮数を丸める
  let half = sign | (exp << 10) | (frac >> 13);
  const rest = frac & 0x1fff;
  if (rest > 0x1000 || (rest === 0x1000 && (half & 1))) half++;
  return half & 0xffff;
}

/** Float32 RGBA 面を格納形式へ符号化する（rgbe8: Uint8Array / rgba16f: Uint16Array）。 */
export function encodeCubeFace(faceFloat, format = 'rgbe8') {
  const n = faceFloat.length / 4;
  if (format === 'rgba16f') {
    const out = new Uint16Array(n * 4);
    for (let i = 0; i < n * 4; i++) out[i] = floatToHalf(Math.max(0, faceFloat[i]));
    return out;
  }
  const out = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) encodeRGBE(faceFloat[i * 4], faceFloat[i * 4 + 1], faceFloat[i * 4 + 2], out.subarray(i * 4, i * 4 + 4));
  return out;
}

function sampleFaceBilinear(img, res, px, py, scale, out) {
  const x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
  const xi = Math.max(0, Math.min(res - 1, x0)), xj = Math.max(0, Math.min(res - 1, x0 + 1));
  const yi = Math.max(0, Math.min(res - 1, y0)), yj = Math.max(0, Math.min(res - 1, y0 + 1));
  const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
  const o00 = (yi * res + xi) * 4, o10 = (yi * res + xj) * 4, o01 = (yj * res + xi) * 4, o11 = (yj * res + xj) * 4;
  out[0] = (img[o00] * w00 + img[o10] * w10 + img[o01] * w01 + img[o11] * w11) * scale;
  out[1] = (img[o00 + 1] * w00 + img[o10 + 1] * w10 + img[o01 + 1] * w01 + img[o11 + 1] * w11) * scale;
  out[2] = (img[o00 + 2] * w00 + img[o10 + 2] * w10 + img[o01 + 2] * w01 + img[o11 + 2] * w11) * scale;
  return out;
}

/**
 * GL配置のキューブ6面（Float32 RGBA）を方向 dir で双線形サンプルする。
 * 面の端はクランプ（継ぎ目の近似。PARTIAL）。
 */
export function sampleCubeFaces(faces, resolution, dir, out = [0, 0, 0]) {
  // 事前フィルタで大量に呼ぶため、directionToCubeFaceUV のオブジェクトを
  // 作らずに同じ計算を展開する
  const x = dir[0], y = dir[1], z = dir[2];
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  let face, sc, tc, ma;
  if (ax >= ay && ax >= az) { ma = ax; if (x >= 0) { face = 0; sc = -z; tc = -y; } else { face = 1; sc = z; tc = -y; } }
  else if (ay >= az) { ma = ay; if (y >= 0) { face = 2; sc = x; tc = z; } else { face = 3; sc = x; tc = -z; } }
  else { ma = az; if (z >= 0) { face = 4; sc = x; tc = -y; } else { face = 5; sc = -x; tc = -y; } }
  const inv = ma > 1e-12 ? 0.5 / ma : 0;
  const u = sc * inv + 0.5, v = tc * inv + 0.5;
  return sampleFaceBilinear(faces[face], resolution, u * resolution - 0.5, v * resolution - 0.5, 1, out);
}

// カメラ捕捉面の基底（forward/right/up）。reflection-probe.js の
// cubeFacesToEquirect と同じ約束: 面順 [+X,-X,+Y,-Y,+Z,-Z]、
// 各面は「その方向を向いたカメラ」の画像（左上が u=-1,v=+1、上原点）。
const CAMERA_CUBE_BASIS = [
  [[1, 0, 0], [0, 0, 1], [0, 1, 0]],
  [[-1, 0, 0], [0, 0, -1], [0, 1, 0]],
  [[0, 1, 0], [-1, 0, 0], [0, 0, -1]],
  [[0, -1, 0], [-1, 0, 0], [0, 0, 1]],
  [[0, 0, 1], [-1, 0, 0], [0, 1, 0]],
  [[0, 0, -1], [1, 0, 0], [0, 1, 0]],
];

/** カメラ捕捉6面（Uint8 RGBA8 または Float32 RGBA HDR）を方向 dir でサンプルする。 */
export function sampleCameraCubeFaces(faces, resolution, dir, out = [0, 0, 0]) {
  const ax = Math.abs(dir[0]), ay = Math.abs(dir[1]), az = Math.abs(dir[2]);
  let face = 0;
  if (ax >= ay && ax >= az) face = dir[0] >= 0 ? 0 : 1;
  else if (ay >= az) face = dir[1] >= 0 ? 2 : 3;
  else face = dir[2] >= 0 ? 4 : 5;
  const [fwd, right, up] = CAMERA_CUBE_BASIS[face];
  const denom = dir[0] * fwd[0] + dir[1] * fwd[1] + dir[2] * fwd[2] || 1;
  const u = (dir[0] * right[0] + dir[1] * right[1] + dir[2] * right[2]) / denom;
  const v = (dir[0] * up[0] + dir[1] * up[1] + dir[2] * up[2]) / denom;
  const img = faces[face];
  const scale = img instanceof Float32Array ? 1 : 1 / 255;
  return sampleFaceBilinear(img, resolution, (u * 0.5 + 0.5) * resolution - 0.5, (0.5 - v * 0.5) * resolution - 0.5, scale, out);
}

/**
 * カメラ捕捉6面 → GL配置キューブ6面（Float32 RGBA）。
 * equirect を経由しないため極の歪みが入らない。outResolution で縮小も可。
 */
export function cameraFacesToCubeFaces(faces, resolution, outResolution = resolution) {
  if (!faces || faces.length !== 6 || !(resolution > 0)) throw new TypeError('cameraFacesToCubeFaces: faces 6枚と resolution が必要です。');
  const res = Math.max(1, outResolution | 0), tmp = [0, 0, 0];
  return CUBE_FACE_NAMES.map((_, face) => {
    const img = new Float32Array(res * res * 4);
    for (let y = 0; y < res; y++) for (let x = 0; x < res; x++) {
      const d = cubeFaceUVToDirection(face, (x + 0.5) / res, (y + 0.5) / res);
      sampleCameraCubeFaces(faces, resolution, d, tmp);
      const o = (y * res + x) * 4;
      img[o] = tmp[0]; img[o + 1] = tmp[1]; img[o + 2] = tmp[2]; img[o + 3] = 1;
    }
    return img;
  });
}

/** equirect HDR データ → GL配置キューブ6面（Float32 RGBA）。 */
export function equirectToCubeFaces(data, w, h, resolution) {
  const res = Math.max(1, resolution | 0);
  return CUBE_FACE_NAMES.map((_, face) => {
    const img = new Float32Array(res * res * 4);
    for (let y = 0; y < res; y++) for (let x = 0; x < res; x++) {
      const d = cubeFaceUVToDirection(face, (x + 0.5) / res, (y + 0.5) / res);
      const c = sampleEquirect(data, w, h, d);
      const o = (y * res + x) * 4;
      img[o] = c[0]; img[o + 1] = c[1]; img[o + 2] = c[2]; img[o + 3] = 1;
    }
    return img;
  });
}

/**
 * キューブ6面を GGX で事前フィルタし、ミップチェーンを返す。
 * level i の roughness は i/(levels-1)（equirect 版 prefilterEnvironmentGGX
 * と同じ約束。シェーダは roughness*(mipCount-1) で引く）。
 * 戻り値 {levels:[{faces:[{data,width,height}×6],width,height,roughness}], mipCount, format}
 * data は format に応じて Uint8Array（RGBE）/ Uint16Array（RGBA16F）。
 */
export function prefilterCubeEnvironmentGGX(faces, resolution, { levels = 0, samples = 64, format = 'rgbe8' } = {}) {
  if (!faces || faces.length !== 6 || !(resolution > 0)) throw new TypeError('prefilterCubeEnvironmentGGX: faces 6枚と resolution が必要です。');
  const res = resolution | 0;
  const maxLevels = Math.floor(Math.log2(res)) + 1;
  const L = Math.max(1, Math.min(levels > 0 ? levels : Math.min(7, maxLevels), maxLevels));
  const N = Math.max(8, Math.min(4096, samples | 0));
  const fmt = format === 'rgba16f' ? 'rgba16f' : 'rgbe8';
  const out = [], tmp = [0, 0, 0];
  for (let level = 0; level < L; level++) {
    const lr = Math.max(1, res >> level);
    const roughness = L === 1 ? 0 : level / (L - 1);
    const levelFaces = [];
    if (level === 0) {
      for (let face = 0; face < 6; face++) {
        // 解像度が同じならそのまま、違う場合は方向サンプルで作り直す
        let img = faces[face];
        if (lr !== res) {
          img = new Float32Array(lr * lr * 4);
          for (let y = 0; y < lr; y++) for (let x = 0; x < lr; x++) {
            sampleCubeFaces(faces, res, cubeFaceUVToDirection(face, (x + 0.5) / lr, (y + 0.5) / lr), tmp);
            const o = (y * lr + x) * 4;
            img[o] = tmp[0]; img[o + 1] = tmp[1]; img[o + 2] = tmp[2]; img[o + 3] = 1;
          }
        }
        levelFaces.push({ data: encodeCubeFace(img, fmt), width: lr, height: lr });
      }
    } else {
      const hs = new Float32Array(N * 3);
      for (let i = 0; i < N; i++) { const hv = importanceSampleGGX(hammersley(i, N), roughness); hs[i * 3] = hv[0]; hs[i * 3 + 1] = hv[1]; hs[i * 3 + 2] = hv[2]; }
      for (let face = 0; face < 6; face++) {
        const img = new Float32Array(lr * lr * 4);
        for (let y = 0; y < lr; y++) for (let x = 0; x < lr; x++) {
          const n = cubeFaceUVToDirection(face, (x + 0.5) / lr, (y + 0.5) / lr);
          const [t, b] = tangentBasis(n);
          let r = 0, g = 0, bl = 0, wsum = 0;
          for (let i = 0; i < N; i++) {
            const hvx = hs[i * 3], hvy = hs[i * 3 + 1], hvz = hs[i * 3 + 2];
            const hx = t[0] * hvx + b[0] * hvy + n[0] * hvz;
            const hy = t[1] * hvx + b[1] * hvy + n[1] * hvz;
            const hz = t[2] * hvx + b[2] * hvy + n[2] * hvz;
            const VoH = hx * n[0] + hy * n[1] + hz * n[2];
            const lx = 2 * VoH * hx - n[0], ly = 2 * VoH * hy - n[1], lz = 2 * VoH * hz - n[2];
            const NoL = lx * n[0] + ly * n[1] + lz * n[2];
            if (NoL <= 0) continue;
            sampleCubeFaces(faces, res, [lx, ly, lz], tmp);
            r += tmp[0] * NoL; g += tmp[1] * NoL; bl += tmp[2] * NoL; wsum += NoL;
          }
          const o = (y * lr + x) * 4;
          if (wsum > 0) { img[o] = r / wsum; img[o + 1] = g / wsum; img[o + 2] = bl / wsum; }
          img[o + 3] = 1;
        }
        levelFaces.push({ data: encodeCubeFace(img, fmt), width: lr, height: lr });
      }
    }
    out.push({ faces: levelFaces, width: lr, height: lr, roughness });
  }
  return { levels: out, mipCount: L, format: fmt };
}

/**
 * 時間方向ブレンド（動的GIのちらつき抑制）。old と new の線形補間を
 * 新しい Float32Array で返す。alpha は新しい値の重み（1=即時置換）。
 * 長さが違う場合は new のコピーを返す（ブレンドしない）。
 */
export function blendEnvironmentData(oldData, newData, alpha) {
  const a = typeof alpha === 'number' && Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
  if (!oldData || !newData || oldData.length !== newData.length || a >= 1) return Float32Array.from(newData || []);
  const out = new Float32Array(newData.length);
  for (let i = 0; i < newData.length; i++) out[i] = oldData[i] + (newData[i] - oldData[i]) * a;
  return out;
}
