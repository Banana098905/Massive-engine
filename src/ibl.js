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
  dispose() { this.texture.dispose(); }
}
