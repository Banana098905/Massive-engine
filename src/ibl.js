/*
 * P3: イメージベースドライティング（IBL）。
 *
 * HDR の equirectangular 画像から:
 *  - スペキュラ用の RGBE テクスチャ（RGBA8。WebGL2 のコア機能だけで HDR レンジを保つ）
 *  - 拡散用の球面調和（SH 9 係数）による irradiance
 * を生成する。shader 側は mip チェーンを roughness で選ぶ近似スペキュラ + 解析 env BRDF。
 *
 * 制限: GGX で事前フィルタしたキューブマップではなく mip 近似。BRDF ルックアップテクスチャは使わない。
 * 実 GPU での見た目はブラウザテストで確認する（数値の正しさは単体テスト）。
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
  constructor(hdr, { intensity = 1, name = '' } = {}) {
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
    this.texture = new Texture({ data: this.rgbe, width: w, height: h }, { name: name || 'environment', minFilter: 'mipmap', magFilter: 'linear', wrapS: 'repeat', wrapT: 'clamp', flipY: false });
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
  /**
   * 空・地面・地平線・太陽を焼いた解析環境マップを作る（本格 IBL の代替）。
   * scene.environment に直接入れても、scene.environmentAuto 経由で
   * renderer に自動生成させてもよい。オプションは ANALYTIC_ENV_DEFAULTS 参照。
   */
  static analytic(options = {}) {
    const { width, height, data, options: o } = analyticEnvironmentData(options);
    const env = new EnvironmentMap({ width, height, data }, { intensity: o.intensity, name: 'analytic-env' });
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
