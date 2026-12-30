// 段階4: 大気散乱らしい空（sky / atmosphere 担当）
// 物理シミュレーション（レイリー散乱の積分等）の完全再現ではなく、
// 太陽高度と視線方向から空色を近似する「代替・近似」実装である。
// 太陽方向は読むだけ。太陽位置の計算（段階1担当）は変えない。
import { SkySystem } from './environment.js';
import { clamp, parseColor } from './util.js';
import {
  normalizePhysicalAtmosphereSettings, buildTransmittanceLut,
  buildMultiScatterLut, multiScatterClosureFactor,
  skyRadiance, atmosphereLighting, moonDirection, moonIllumination,
} from './atmosphere.js';

const clamp01 = v => clamp(v, 0, 1);
const finite = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const smoothstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const colorOf = (c, d) => {
  if (c === undefined || c === null) return d.slice();
  const out = parseColor(c, [0, 0, 0]);
  return [clamp01(finite(out[0], d[0])), clamp01(finite(out[1], d[1])), clamp01(finite(out[2], d[2]))];
};

/** AtmosphereSky / atmosphereColors の既定値。既存 SkySystem の既定色に合わせ、
 *  enabled:false（既定）では従来の空と同一、enabled:true でも昼は大きく変わらない。 */
export const ATMOSPHERE_DEFAULTS = Object.freeze({
  enabled: false,
  scattering: 1,      // 0..2 散乱の強さ
  haze: 0.3,          // 0..1 かすみ（空気遠近）の強さ
  hazeNear: 60,       // m かすみが効き始める距離
  hazeFar: 900,       // m かすみが効き切る距離
  redness: 1,         // 0..2 朝夕の赤みの強さ
  topColor: [0.15, 0.38, 0.72],
  horizonColor: [0.7, 0.82, 0.92],
  nightColor: [0.008, 0.015, 0.05],
  stars: false,
  starCount: 500,
  size: 1500,
});

/** opts を範囲クランプして正規化する（純粋関数）。不正値は既定へ寄せる。 */
export function normalizeAtmosphereOptions(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const d = ATMOSPHERE_DEFAULTS;
  const hazeNear = clamp(finite(o.hazeNear, d.hazeNear), 0, 100000);
  let hazeFar = clamp(finite(o.hazeFar, d.hazeFar), 0, 200000);
  if (hazeFar <= hazeNear) hazeFar = hazeNear + 1;
  return {
    enabled: o.enabled === undefined ? d.enabled : !!o.enabled,
    scattering: clamp(finite(o.scattering, d.scattering), 0, 2),
    haze: clamp(finite(o.haze, d.haze), 0, 1),
    hazeNear,
    hazeFar,
    redness: clamp(finite(o.redness, d.redness), 0, 2),
    topColor: colorOf(o.topColor, d.topColor),
    horizonColor: colorOf(o.horizonColor, d.horizonColor),
    nightColor: colorOf(o.nightColor, d.nightColor),
    stars: o.stars === undefined ? d.stars : !!o.stars,
    starCount: Math.round(clamp(finite(o.starCount, d.starCount), 0, 20000)),
    size: clamp(finite(o.size, d.size), 10, 100000),
  };
}

/**
 * 太陽方向から空の代表色を計算する純粋関数（近似）。
 * sunDirection: 太陽へ向かう単位ベクトル [x,y,z]（y が太陽高度の sin）。
 * 返り値: { top, horizon, sunSide, antiSun, night, daylight, twilight, sunElevation }
 *  - 昼: top は濃い青（topColor を scattering で濃く）、horizon は淡い青白
 *  - 朝夕: sunSide（太陽側地平線）が赤〜橙、antiSun（反対側）が青紫に沈む
 *  - 夜: nightColor へ寄る（星は SkySystem 側で両立）
 */
export function atmosphereColors(sunDirection, opts = {}) {
  const o = normalizeAtmosphereOptions(opts);
  const s = Array.isArray(sunDirection) || ArrayBuffer.isView(sunDirection) ? sunDirection : [0, 1, 0];
  const len = Math.hypot(finite(s[0], 0), finite(s[1], 1), finite(s[2], 0)) || 1;
  const sunY = clamp(finite(s[1], 1) / len, -1, 1);
  const daylight = smoothstep(-0.08, 0.35, sunY);
  // 薄明: 太陽高度が 0 付近で最大。redness で強さを調整（0 で赤みなし）。
  const twilight = clamp01(1 - Math.abs(sunY) / 0.38) * clamp01(o.redness);
  const redBoost = clamp(o.redness, 0, 2);

  // 昼の天頂: scattering が大きいほど濃く深い青、小さいほど淡く白寄り。
  const deepTop = [o.topColor[0] * 0.55, o.topColor[1] * 0.72, Math.min(1, o.topColor[2] * 1.05)];
  const paleTop = lerp3(o.topColor, [0.75, 0.85, 0.95], 0.55);
  const dayTop = o.scattering >= 1
    ? lerp3(o.topColor, deepTop, clamp01(o.scattering - 1))
    : lerp3(paleTop, o.topColor, clamp01(o.scattering));
  const dayHorizon = lerp3(o.horizonColor, [0.92, 0.95, 0.98], clamp01((o.scattering - 1) * 0.4));

  // 朝夕の色（近似パレット）。
  const sunset = [Math.min(1, 0.98 * (0.55 + 0.45 * redBoost)), 0.42 * (0.5 + 0.5 * redBoost), 0.16];
  const duskTop = [0.16, 0.22, 0.45];       // 薄明の天頂（青紫寄り）
  const antiSunDusk = [0.24, 0.26, 0.48];   // 太陽反対側の青紫

  let top = lerp3(dayTop, duskTop, twilight * 0.75);
  let horizon = lerp3(dayHorizon, lerp3(dayHorizon, sunset, 0.55), twilight);
  let sunSide = lerp3(dayHorizon, sunset, twilight);
  let antiSun = lerp3(dayHorizon, antiSunDusk, twilight * 0.85);

  // 夜へ落とす。
  top = lerp3(o.nightColor, top, daylight);
  horizon = lerp3(o.nightColor, horizon, Math.max(daylight, twilight * 0.55));
  sunSide = lerp3(o.nightColor, sunSide, Math.max(daylight, twilight * 0.8));
  antiSun = lerp3(o.nightColor, antiSun, Math.max(daylight, twilight * 0.5));

  const fix = c => [clamp01(c[0]), clamp01(c[1]), clamp01(c[2])];
  return {
    top: fix(top), horizon: fix(horizon), sunSide: fix(sunSide), antiSun: fix(antiSun),
    night: o.nightColor.slice(), daylight, twilight, sunElevation: sunY,
  };
}

/**
 * 空気遠近（aerial perspective）の効き具合 0..1 を返す純粋関数。
 * 距離 distance(m) が hazeNear 以下で 0、hazeFar 以上で haze（最大値）。
 * 既存 FogSystem（距離・高さ霧）とは別物: こちらは「遠い物が空色に寄る量」の
 * 計算だけを提供し、描画への適用は呼び出し側（Studio / 材質上乗せ）が行う。
 * 二重に濃くならないよう、FogSystem と併用する場合はどちらか一方を弱めること。
 */
export function aerialPerspectiveFactor(distance, opts = {}) {
  const o = normalizeAtmosphereOptions(opts);
  if (!o.enabled) return 0;
  const d = Math.max(0, finite(distance, 0));
  return o.haze * smoothstep(o.hazeNear, o.hazeFar, d);
}

/**
 * 大気散乱らしい空。既存 SkySystem（グラデーションドーム＋星）を拡張し、
 * 頂点色を太陽方向から計算し直す。enabled:false（既定）では従来 SkySystem
 * と同じ見た目になる（後退なし）。星は親クラス側でそのまま両立する。
 * 太陽方向は setSunDirection / setTime で「読むだけ」。太陽位置計算はしない。
 */
export class AtmosphereSky extends SkySystem {
  update(dtOrCamera, camera) {
    const cam = camera || (dtOrCamera && typeof dtOrCamera === 'object' ? dtOrCamera : null);
    if (cam) return super.update(cam);
    return this;
  }
  constructor(scene, opts = {}) {
    const o = normalizeAtmosphereOptions(opts);
    super(scene, {
      topColor: o.topColor, horizonColor: o.horizonColor, nightColor: o.nightColor,
      size: o.size, stars: o.stars, starCount: o.starCount,
      starSeed: opts && Number.isFinite(opts.starSeed) ? opts.starSeed : 17,
    });
    this.atmosphere = o;
    // R10: 物理大気（既定OFF。opts.physical で有効化。近似パレットは残る）
    this.physical = normalizePhysicalAtmosphereSettings(opts && opts.physical);
    this._physicalLut = null;
    this._physicalMsLut = null;
    this._syncPhysicalSky();
    this._applyAtmosphere();
  }

  /** 大気散乱の設定を部分更新する（範囲はクランプ）。 */
  setAtmosphere(opts = {}) {
    this.atmosphere = normalizeAtmosphereOptions({ ...this.atmosphere, ...opts });
    const o = this.atmosphere;
    this.topColor = o.topColor.slice();
    this.horizonColor = o.horizonColor.slice();
    this.nightColor = o.nightColor.slice();
    if (o.size !== this.size) { this.size = o.size; if (this.mesh) this.mesh.setScale(this.size); }
    if (o.stars !== this.stars || o.starCount !== this.starCount) {
      this.stars = o.stars; this.starCount = o.starCount; this._createStarMesh();
    }
    this._applyAtmosphere();
    return this;
  }

  /** Studio アダプタ共通の受け口（setAtmosphere の別名）。 */
  setOptions(opts = {}) { return this.setAtmosphere(opts); }

  /**
   * R10: 物理大気の設定を部分更新する。enabled:true で空ドームを
   * Rayleigh/Mie 単一散乱（透過率LUT付き）で描く。false で従来の
   * 近似パレット（atmosphere）へ戻る。既定は false（互換）。
   */
  setPhysicalAtmosphere(opts = {}) {
    this.physical = normalizePhysicalAtmosphereSettings({ ...this.physical, ...opts });
    this._syncPhysicalSky();
    this._applyAtmosphere();
    return this;
  }

  _syncPhysicalSky() {
    if (!this.mesh) return;
    const ph = this.physical;
    if (!ph || !ph.enabled) { this.mesh.material.physicalSky = null; return; }
    const key = ph.turbidity + '/' + ph.rayleighScale;
    if (!this._physicalLut || this._physicalLut.key !== key) {
      this._physicalLut = buildTransmittanceLut(ph);
    }
    // 二重散乱 LUT（multiScatter=0 / order=1 では作らない=単一散乱のみ）
    const msOn = ph.multiScatter > 0 && ph.multiScatterOrder >= 2;
    if (msOn) {
      const msKey = [ph.turbidity, ph.rayleighScale, ph.mieG, ph.groundAlbedo.join(',')].join('/');
      if (!this._physicalMsLut || this._physicalMsLut.key !== msKey) {
        this._physicalMsLut = buildMultiScatterLut(ph, 32, 16, { transmittanceLut: this._physicalLut });
      }
    } else this._physicalMsLut = null;
    const moon = moonDirection(this.sunDirection, ph.moonPhase);
    const sl = Math.hypot(...this.sunDirection) || 1; // setTime 経由は未正規化
    this.mesh.material.physicalSky = {
      enabled: true,
      sunDir: this.sunDirection.map(v => v / sl),
      moonDir: moon,
      turbidity: ph.turbidity,
      rayleighScale: ph.rayleighScale,
      mieG: ph.mieG,
      altitude: ph.altitude,
      sunIntensity: ph.sunIntensity,
      moonIntensity: ph.moonIntensity * moonIllumination(ph.moonPhase),
      multiScatter: ph.multiScatter,
      multiScatterOrder: ph.multiScatterOrder,
      msClosure: multiScatterClosureFactor(this._physicalMsLut, ph.multiScatterOrder),
      exposure: ph.exposure,
      groundAlbedo: ph.groundAlbedo.slice(),
      lut: this._physicalLut,
      msLut: this._physicalMsLut,
    };
  }

  /** 物理大気が有効なら透過率LUT（無効なら null）。 */
  transmittanceLut() { return this.physical && this.physical.enabled ? this._physicalLut : null; }

  /** 二重散乱 LUT（無効・単一散乱のみのときは null）。 */
  multiScatterLut() { return this.physical && this.physical.enabled ? this._physicalMsLut : null; }

  /** 物理計算での代表色 { top, horizon, sunSide, antiSun }（表示用に0..1へ丸め）。 */
  physicalColors() {
    const ph = this.physical;
    const lut = this._physicalLut;
    const sun = this.sunDirection;
    const moon = moonDirection(sun, ph.moonPhase);
    const c01 = c => c.map(v => clamp01(v));
    const horiz = d => { const l = Math.hypot(d[0], d[2]) || 1; return [d[0] / l, 0.02, d[2] / l]; };
    return {
      top: c01(skyRadiance([0, 1, 0], sun, ph, lut, moon, this._physicalMsLut)),
      horizon: c01(skyRadiance(horiz(sun), sun, ph, lut, moon, this._physicalMsLut)),
      sunSide: c01(skyRadiance(horiz(sun), sun, ph, lut, moon, this._physicalMsLut)),
      antiSun: c01(skyRadiance(horiz([-sun[0], 0, -sun[2]]), sun, ph, lut, moon, this._physicalMsLut)),
    };
  }

  /** 物理計算の照明値（atmosphereLighting）。太陽・環境光・霧色の連動用。 */
  physicalLighting() {
    return atmosphereLighting(this.sunDirection, this.physical, this._physicalLut, this._physicalMsLut);
  }

  setSunDirection(x, y, z) {
    super.setSunDirection(x, y, z);
    this._applyAtmosphere();
    return this;
  }

  setTime(hours) {
    super.setTime(hours);
    // super.setTime は従来グラデーションで頂点色を書くため、大気有効時は上書きする。
    this._applyAtmosphere();
    return this;
  }

  /** 現在の太陽方向での代表色（atmosphereColors の結果）。 */
  colors() { return atmosphereColors(this.sunDirection, this.atmosphere); }

  /** 距離 m に対する空気遠近の効き 0..1。 */
  aerialFactor(distance) { return aerialPerspectiveFactor(distance, this.atmosphere); }

  _applyAtmosphere() {
    // R10: 物理大気が有効ならシェーダが画素ごとに積分する。頂点色は触らず、
    // 背景色と星の濃さだけ物理計算に合わせる。
    if (this.physical && this.physical.enabled && this.mesh) {
      this._syncPhysicalSky();
      const li = this.physicalLighting();
      if (this.starMesh) this.starMesh.material.opacity = li.starOpacity * 0.9;
      if (this.scene) for (let k = 0; k < 3; k++) this.scene.background[k] = li.skyHorizon[k];
      return;
    }
    const o = this.atmosphere;
    if (!o || !o.enabled || !this.mesh) return; // 無効時は従来 SkySystem のまま
    const c = atmosphereColors(this.sunDirection, o);
    const sun = this.sunDirection;
    const sunLen = Math.hypot(sun[0], sun[2]) || 1;
    const sunAz = [sun[0] / sunLen, sun[2] / sunLen]; // 太陽の水平方向
    const pos = this.mesh.geometry.positions;
    const col = this.mesh.geometry.colors;
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i], y = pos[i + 1], z = pos[i + 2];
      const t = smoothstep(-0.15, 0.9, y);
      // 地平線色は方位で sunSide / antiSun の間を補間する。
      const hLen = Math.hypot(x, z);
      const facing = hLen > 1e-6 ? (x / hLen) * sunAz[0] + (z / hLen) * sunAz[1] : 0; // -1..1
      const horizonHere = facing >= 0
        ? lerp3(c.horizon, c.sunSide, facing)
        : lerp3(c.horizon, c.antiSun, -facing);
      const rgb = lerp3(horizonHere, c.top, t);
      col[i] = rgb[0]; col[i + 1] = rgb[1]; col[i + 2] = rgb[2];
    }
    this.mesh.geometry.needsUpdate({ bounds: false });
    // 星は昼に消え夜に出る（親クラスの setTime と同じ扱いを維持）。
    if (this.starMesh) this.starMesh.material.opacity = (1 - c.daylight) * 0.9;
    if (this.scene) for (let k = 0; k < 3; k++) this.scene.background[k] = c.horizon[k];
  }

  serialize() {
    return { ...super.serialize(), atmosphere: { ...this.atmosphere }, physical: { ...this.physical } };
  }

  restore(s) {
    if (!s || typeof s !== 'object') throw new TypeError('Invalid atmosphere sky save');
    super.restore(s);
    // 旧セーブ（atmosphere キー無し）も開ける: 無ければ既定（無効）に戻し、
    // 色・星・大きさはセーブ側（従来 SkySystem の値）を引き継ぐ。
    // 旧セーブ（physical キー無し）は物理OFFのまま開ける
    this.setPhysicalAtmosphere(s.physical && typeof s.physical === 'object' ? s.physical : { enabled: false });
    if (s.atmosphere && typeof s.atmosphere === 'object') this.setAtmosphere(s.atmosphere);
    else this.setAtmosphere({ enabled: false, topColor: this.topColor, horizonColor: this.horizonColor, nightColor: this.nightColor, stars: this.stars, starCount: this.starCount, size: this.size });
    return this;
  }
}
