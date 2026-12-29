// 段階4: 雨・濡れ・水たまり・雪の積もり（rain 担当）
// 方式と限界（代替は代替と明記する）:
// - 雨の筋: カメラ向きの細い四角形（クアッド）＋グラデーション質感。
//   WebGL の線は太さ1px固定・濃さ一律で、近くの1本が画面を横切る太い線に
//   なり「まばらで1本だけ目立つ」見え方だったため四角形化した。太さは
//   距離に比例させて画面上ほぼ一定にし、濃さは至近と遠方で落とす
//   （頂点ごとの透明度が無いので、濃さ8段階を質感の帯に焼き込んで
//   UV で選ぶ）。筋の長さ・速さは粒ごとにばらつかせ、風は突風で揺らす。
// - 地面の跳ね: しぶき質感の小さな平面四角形（代替表現）。位相で
//   大きくなりながら薄くなる。
// - 水たまり: 空色を映した風の半透明平面（代替）。本物の反射ではない。
//   段階3の水面・鏡の反射とは別物で、それらを変更しない。まだら模様は
//   16m周期で繰り返し、平面位置を周期に合わせて固定するので、カメラが
//   動いても模様が地面を滑らない。縁は暗く焼き込む。
// - 濡れた表面: 素材定義（段階2担当）を変えず、暗い上乗せ平面＋wetness
//   状態で表現する代替。平面の縁は放射グラデーションで消す（四角い
//   境界が見えない）。壁面など任意面への適用は呼び出し側が wetness を読む。
// - 波紋: 拡大して薄くなるリング質感の平面四角形。段階3の波紋APIが
//   無くても単体で動く。
// - 雪の積もり: 上向き面の白さ代替として積もり平面を敷く。任意形状の
//   上向き面判定は snowAccumulationColor の純粋関数で提供する。
// - 屋根の下で雨が当たらない遮蔽: NOT IMPLEMENTED（偽装しない）。
import { Geometry } from './geometry.js';
import { Material } from './material.js';
import { Mesh, Group } from './node.js';
import { Texture } from './texture.js';
import { clamp, parseColor } from './util.js';

const clamp01 = v => clamp(v, 0, 1);
const finite = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const colorOf = (c, d) => {
  if (c === undefined || c === null) return d.slice();
  const out = parseColor(c, [0, 0, 0]);
  return [clamp01(finite(out[0], d[0])), clamp01(finite(out[1], d[1])), clamp01(finite(out[2], d[2]))];
};

/** 屋根遮蔽の実装状況。遮蔽判定は行っていないことを明示する。 */
export const RAIN_ROOF_OCCLUSION = 'NOT IMPLEMENTED';

export const RAIN_DEFAULTS = Object.freeze({
  enabled: false,       // 既定OFF: 既存シーンに影響しない
  rate: 0.6,            // 0..1 雨の量（発生率・筋の本数に比例）
  speed: 18,            // m/s 落下速度
  streakLength: 0.6,    // m 筋の長さ
  windDirection: 30,    // 度 0..360（風が吹く向き。0=+X、90=+Z）
  windStrength: 3,      // m/s 風の強さ（筋の傾き）
  splash: 0.6,          // 0..1 地面の跳ね量。0で無効
  puddleCoverage: 0.35, // 0..1 水たまりが覆う割合
  seed: 5,              // 水たまりのまだら配置を固定する種
  wetness: 0,           // 0..1 現在の濡れ具合（状態）
  wetnessTarget: 0.85,  // 0..1 雨が降り続けたときの濡れ上限
  dryTime: 90,          // 秒 雨が止んでから乾き切るまでの目安
  area: 48,             // m 雨を降らせる範囲の一辺（カメラ中心。狭いほど密度が上がる）
  height: 30,           // m 雨が落ち始める高さ
  groundY: 0,           // m 地面の高さ（跳ね・水たまり・濡れ平面）
  skyColor: [0.62, 0.74, 0.88], // 水たまりに映る空色（代替反射の色）
  quality: 'medium',    // low / medium / high（筋・跳ね・波紋の本数）
});
const QUALITY_COUNTS = {
  low: { streaks: 1500, splashes: 260, ripples: 90 },
  medium: { streaks: 2800, splashes: 520, ripples: 150 },
  high: { streaks: 4400, splashes: 720, ripples: 210 },
};

/** opts を範囲クランプして正規化する（純粋関数）。 */
export function normalizeRainOptions(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const d = RAIN_DEFAULTS;
  return {
    enabled: o.enabled === undefined ? d.enabled : !!o.enabled,
    rate: clamp01(finite(o.rate, d.rate)),
    speed: clamp(finite(o.speed, d.speed), 1, 60),
    streakLength: clamp(finite(o.streakLength, d.streakLength), 0.05, 5),
    windDirection: ((finite(o.windDirection, d.windDirection) % 360) + 360) % 360,
    windStrength: clamp(finite(o.windStrength, d.windStrength), 0, 30),
    splash: clamp01(finite(o.splash, d.splash)),
    puddleCoverage: clamp01(finite(o.puddleCoverage, d.puddleCoverage)),
    seed: Math.round(clamp(finite(o.seed, d.seed), -2147483648, 2147483647)),
    wetness: clamp01(finite(o.wetness, d.wetness)),
    wetnessTarget: clamp01(finite(o.wetnessTarget, d.wetnessTarget)),
    dryTime: clamp(finite(o.dryTime, d.dryTime), 1, 3600),
    area: clamp(finite(o.area, d.area), 5, 1000),
    height: clamp(finite(o.height, d.height), 3, 300),
    groundY: clamp(finite(o.groundY, d.groundY), -1000, 1000),
    skyColor: colorOf(o.skyColor, d.skyColor),
    quality: QUALITY_COUNTS[o.quality] ? o.quality : d.quality,
  };
}

/**
 * 濡れ具合の時間変化（純粋関数）。
 * raining のとき target へ向けて増え（約20秒でほぼ到達）、止むと dryTime 秒で
 * 線形に乾く。返り値は 0..1 にクランプ。
 */
export function wetnessStep(current, raining, dt, dryTime = 90, target = 0.85) {
  const cur = clamp01(finite(current, 0));
  const step = clamp(finite(dt, 0), 0, 3600);
  const goal = clamp01(finite(target, 0.85));
  if (raining) {
    // 指数接近: 時定数 7 秒（雨の強さによらず一定。強さ連動は呼び出し側）。
    return clamp01(cur + (goal - cur) * (1 - Math.exp(-step / 7)));
  }
  const dry = clamp(finite(dryTime, 90), 1, 3600);
  return clamp01(cur - step / dry);
}

/** 雨の強さ rate(0..1) に対する視界かすみ量 0..上限（純粋関数）。
 *  既存 FogSystem への上乗せ量として使う想定。上限 0.45 で真っ灰色にならない。 */
export const RAIN_HAZE_MAX = 0.45;
export function rainHazeAmount(rate) {
  return RAIN_HAZE_MAX * Math.pow(clamp01(finite(rate, 0)), 1.4);
}

const smooth01 = t => { const x = clamp01(t); return x * x * (3 - 2 * x); };

/** カメラ至近の筋を消す係数 0..1（純粋関数）。0.5m以内は0、2.4mで1。
 *  近い1本が画面を横切る太い線になるのを防ぐ（旧: 1.8mで突然消える）。 */
export function rainNearFade(dist) {
  return smooth01((finite(dist, 0) - 0.5) / 1.9);
}

/** 筋の濃さの距離減衰 0..1（純粋関数）。至近で消え、area の半分を
 *  超えた遠方では 0.2 まで薄くなる（範囲の縁で急に途切れない）。 */
export function rainStreakFade(dist, area = RAIN_DEFAULTS.area) {
  const d = Math.max(0, finite(dist, 0));
  const a = clamp(finite(area, RAIN_DEFAULTS.area), 5, 1000);
  const far = 1 - 0.8 * smooth01((d - a * 0.42) / (a * 0.38));
  return clamp01(rainNearFade(d) * far);
}

/** 筋の太さ（m、純粋関数）。距離にほぼ比例させ画面上の太さを一定に保ち、
 *  至近で太りすぎず遠方で消えきらないよう上下限を付ける。 */
export function rainStreakWidth(dist) {
  return clamp(0.0016 * Math.max(0, finite(dist, 0)), 0.0035, 0.06);
}

/** 濃さ 0..1 を質感の帯番号 0..7 へ（純粋関数）。頂点ごとの透明度が
 *  無いため、濃さ8段階を質感に焼き込んで UV で選ぶ方式の対応表。 */
export const RAIN_FADE_BANDS = 8;
export function rainFadeBand(fade) {
  return Math.round(clamp01(finite(fade, 0)) * (RAIN_FADE_BANDS - 1));
}

/** 突風の係数（純粋関数）。風の強さに掛けると傾きが時間で揺れる。
 *  平均1、およそ 0.6..1.4 の範囲。 */
export function rainWindGust(time) {
  const t = finite(time, 0);
  return 1 + 0.26 * Math.sin(t * 0.9) + 0.13 * Math.sin(t * 2.3 + 1.7);
}

/** 跳ねの位相 0..1 に対する半径(m)と濃さ 0..1（純粋関数）。
 *  出た瞬間が一番濃く、広がりながら薄くなって消える（突然現れない）。 */
export function rainSplashStyle(phase) {
  const p = clamp01(finite(phase, 0));
  return { radius: 0.05 + p * 0.17, alpha: Math.pow(1 - p, 1.4) * smooth01(p / 0.12) };
}

/** 波紋の位相 0..1 に対する半径(m)と濃さ 0..1（純粋関数）。 */
export function rainRippleStyle(phase) {
  const p = clamp01(finite(phase, 0));
  return { radius: 0.07 + p * 0.52, alpha: Math.pow(1 - p, 1.8) * smooth01(p / 0.08) };
}

/** 上向き面ほど白くなる雪の積もり色（純粋関数）。
 *  normalY: 面法線の Y 成分（1=真上向き）。amount 0..1、baseColor は元の色。 */
export function snowAccumulationColor(normalY, amount, baseColor = [0.5, 0.5, 0.5], snowColor = [0.95, 0.97, 1]) {
  const up = clamp01((clamp(finite(normalY, 0), -1, 1) - 0.25) / 0.75); // 傾きの緩い面だけ積もる
  const t = up * clamp01(finite(amount, 0));
  const base = colorOf(baseColor, [0.5, 0.5, 0.5]);
  const snow = colorOf(snowColor, [0.95, 0.97, 1]);
  return lerp3(base, snow, t);
}

function makeRng(seed) {
  let state = (seed >>> 0) || 1;
  return () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
}

// 水たまりのまだらマスク（手続き生成・seed固定・外部画像なし）。
// 大小2段の塊で形を崩し、中心は明るく縁は暗く焼き込む（RGBは素材色への
// 乗算）。alpha は縁で滑らかに消える。タイル周期で繰り返せる。
function puddleMaskData(size, seed, coverage) {
  const n = size;
  const data = new Uint8Array(n * n * 4);
  const rand = makeRng(seed * 7919 + 13);
  const blobs = [];
  const count = Math.round(8 + coverage * 30);
  for (let i = 0; i < count; i++) {
    blobs.push({ x: rand(), y: rand(), r: 0.04 + rand() * 0.13 * (0.4 + coverage), w: 0.75 + rand() * 0.45 });
  }
  for (let i = 0; i < count; i++) { // 小さい衛星の塊で輪郭を不規則にする
    const b = blobs[i];
    blobs.push({ x: (b.x + (rand() - 0.5) * b.r * 2.4 + 1) % 1, y: (b.y + (rand() - 0.5) * b.r * 2.4 + 1) % 1, r: b.r * (0.3 + rand() * 0.35), w: 0.6 + rand() * 0.4 });
  }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const u = x / n, v = y / n;
    let a = 0;
    for (const b of blobs) {
      // タイル境界で切れないよう最短距離（周期）で測る
      let dx = Math.abs(u - b.x); dx = Math.min(dx, 1 - dx);
      if (dx > b.r) continue;
      let dy = Math.abs(v - b.y); dy = Math.min(dy, 1 - dy);
      if (dy > b.r) continue;
      const d = Math.sqrt(dx * dx + dy * dy) / b.r;
      if (d < 1) a = Math.max(a, b.w * (1 - d * d) * (1 - d * d));
    }
    a = clamp01(a);
    const bright = Math.round((0.5 + 0.5 * Math.sqrt(a)) * 255); // 縁ほど暗い（濡れた縁）
    const i = (y * n + x) * 4;
    data[i] = bright; data[i + 1] = bright; data[i + 2] = bright;
    data[i + 3] = Math.round(smooth01(a * 1.6) * 255);
  }
  return { data, width: n, height: n };
}

// 雨筋の質感: 横に濃さ8帯（UVのUで選ぶ）、縦は尾(v=0)で消えて
// 頭(v=1)で一番濃いグラデーション、横断面は両端が柔らかい。
function streakTextureData() {
  const bandW = 16, w = bandW * RAIN_FADE_BANDS, h = 64;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const v = y / (h - 1); // flipY:false なので行0 = v0 = 尾
    const along = Math.pow(v, 1.7) * (1 - 0.35 * smooth01((v - 0.9) / 0.1));
    for (let x = 0; x < w; x++) {
      const band = Math.floor(x / bandW);
      const u = (x % bandW) / (bandW - 1);
      const across = Math.pow(Math.sin(Math.PI * clamp01(u)), 1.4);
      const a = (band / (RAIN_FADE_BANDS - 1)) * across * along;
      const i = (y * w + x) * 4;
      data[i] = 255; data[i + 1] = 255; data[i + 2] = 255;
      data[i + 3] = Math.round(clamp01(a) * 255);
    }
  }
  return { data, width: w, height: h };
}

// 跳ね・波紋の質感: 縦に濃さ8帯（UVのVで選ぶ）。各帯の中は放射状の絵。
function radialBandTextureData(size, paint) {
  const w = size, h = size * RAIN_FADE_BANDS;
  const data = new Uint8Array(w * h * 4);
  for (let band = 0; band < RAIN_FADE_BANDS; band++) {
    const bandAlpha = band / (RAIN_FADE_BANDS - 1);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const dx = (x / (size - 1) - 0.5) * 2, dy = (y / (size - 1) - 0.5) * 2;
      const r = Math.hypot(dx, dy);
      const a = clamp01(paint(r, Math.atan2(dy, dx))) * bandAlpha;
      const i = ((band * size + y) * w + x) * 4;
      data[i] = 255; data[i + 1] = 255; data[i + 2] = 255;
      data[i + 3] = Math.round(a * 255);
    }
  }
  return { data, width: w, height: h };
}

// 跳ね: 中心の点＋周りのしぶき点＋薄い輪。
const splashTextureData = () => radialBandTextureData(64, (r, ang) => {
  const center = Math.max(0, 1 - r / 0.16);
  const dots = Math.max(0, 1 - Math.abs(r - 0.55) / 0.16) * Math.pow(Math.max(0, Math.cos(ang * 4)), 6);
  const ring = Math.max(0, 1 - Math.abs(r - 0.82) / 0.1) * 0.5;
  return Math.max(center * 0.9, dots, ring);
});

// 波紋: 細い輪2本（外が主、内は薄い）。
const rippleTextureData = () => radialBandTextureData(64, r => {
  const outer = Math.max(0, 1 - Math.abs(r - 0.86) / 0.09);
  const inner = Math.max(0, 1 - Math.abs(r - 0.55) / 0.07) * 0.45;
  return Math.max(outer, inner);
});

// 濡れ上乗せ: 中心から縁へ消える放射グラデーション（四角い境界を消す）。
function wetTextureData() {
  const n = 128;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const dx = x / (n - 1) - 0.5, dy = y / (n - 1) - 0.5;
    const r2 = (dx * dx + dy * dy) * 4; // 縁の中点で1
    const a = Math.pow(clamp01(1 - r2), 1.3);
    const i = (y * n + x) * 4;
    data[i] = 255; data[i + 1] = 255; data[i + 2] = 255;
    data[i + 3] = Math.round(a * 255);
  }
  return { data, width: n, height: n };
}

const PUDDLE_TILE = 16; // m 水たまり模様の繰り返し周期

// 四角形 n 枚分のジオメトリ（1枚=4頂点・2三角形、位置とUVは毎フレーム書く）。
function quadGeometry(n, name) {
  const positions = new Float32Array(n * 12);
  const uvs = new Float32Array(n * 8);
  const indices = new Uint16Array(n * 6); // 頂点数は最大でも 65536 未満
  for (let i = 0; i < n; i++) {
    const v = i * 4, o = i * 6;
    indices[o] = v; indices[o + 1] = v + 1; indices[o + 2] = v + 2;
    indices[o + 3] = v + 2; indices[o + 4] = v + 1; indices[o + 5] = v + 3;
  }
  const geo = new Geometry({ name, positions, uvs, indices });
  // unlit・影なしで法線を使わない。毎フレーム全バッファが再送される
  // 仕組みのため、法線を落として転送量を約1/3減らす（属性無効時は
  // WebGL が 0 を返す。unlit の断片側は法線を読まない）。
  geo.normals = null;
  return geo;
}

/**
 * 雨システム。筋・跳ね・波紋・水たまり・濡れ上乗せをまとめる。
 * 既定 OFF。update(dt, camera) で進める。wetness は options.wetness に保持され、
 * 雨（enabled かつ rate>0）で増え、止むと dryTime 秒で乾く。
 * 屋根遮蔽は NOT IMPLEMENTED（RAIN_ROOF_OCCLUSION 参照）。
 */
export class RainSystem {
  constructor(scene, opts = {}) {
    this.scene = scene || null;
    this.options = normalizeRainOptions(opts);
    this.group = new Group('RainSystem');
    this._time = 0;
    this._center = [0, 0];
    if (this.scene) this.scene.add(this.group);
    this._build();
    this._applyVisibility();
  }

  get wetness() { return this.options.wetness; }
  get raining() { return this.options.enabled && this.options.rate > 0; }
  /** 視界かすみ量（FogSystem への上乗せ目安）。 */
  get hazeAmount() { return this.raining ? rainHazeAmount(this.options.rate) : 0; }

  _build() {
    this._clear();
    const o = this.options;
    const counts = QUALITY_COUNTS[o.quality];
    const rand = makeRng(o.seed * 31 + 7);
    if (!this._cam) this._cam = [0, o.groundY + 6, o.area * 0.55];
    this._center = [this._cam[0], this._cam[2]];

    // --- 雨の筋（カメラ向き四角形。頂点順: 頭左・尾左・頭右・尾右） ---
    this._drops = new Float32Array(counts.streaks * 3); // x,y,z（ワールド）
    this._dropStyle = new Float32Array(counts.streaks * 2); // 長さ係数, 速さ係数
    for (let i = 0; i < counts.streaks; i++) {
      this._drops[i * 3] = this._center[0] + (rand() - 0.5) * o.area;
      this._drops[i * 3 + 1] = o.groundY + rand() * o.height;
      this._drops[i * 3 + 2] = this._center[1] + (rand() - 0.5) * o.area;
      this._dropStyle[i * 2] = 0.5 + rand() * 0.75;      // 長さ 0.5..1.25 倍
      this._dropStyle[i * 2 + 1] = 0.82 + rand() * 0.36; // 速さ 0.82..1.18 倍
    }
    const streakTex = new Texture(streakTextureData(),
      { name: 'rain-streaks', wrapS: 'clamp', wrapT: 'clamp', flipY: false, minFilter: 'linear' });
    this._streaks = new Mesh(quadGeometry(counts.streaks, 'rain-streaks'), new Material({
      color: [0.84, 0.91, 1], map: streakTex, transparent: true, opacity: 0.55,
      unlit: true, depthWrite: false, doubleSided: true, name: 'rain-streaks',
    }), { name: 'RainStreaks', frustumCulled: false, renderOrder: 70 });
    this._streaks.skipFog = true;
    this.group.add(this._streaks);
    this._streakWritten = counts.streaks; // 初回は全本書いて非表示分を潰す

    // --- 地面の跳ね（しぶき質感の平面四角形） ---
    this._splashState = new Float32Array(counts.splashes * 4); // x,z,位相,周期
    for (let i = 0; i < counts.splashes; i++) {
      this._splashState[i * 4] = this._center[0] + (rand() - 0.5) * o.area;
      this._splashState[i * 4 + 1] = this._center[1] + (rand() - 0.5) * o.area;
      this._splashState[i * 4 + 2] = rand();
      this._splashState[i * 4 + 3] = 0.22 + rand() * 0.38;
    }
    const splashTex = new Texture(splashTextureData(),
      { name: 'rain-splashes', wrapS: 'clamp', wrapT: 'clamp', flipY: false, minFilter: 'linear' });
    this._splashes = new Mesh(quadGeometry(counts.splashes, 'rain-splashes'), new Material({
      color: [0.88, 0.94, 1], map: splashTex, transparent: true, opacity: 0.85,
      unlit: true, depthWrite: false, doubleSided: true, name: 'rain-splashes',
    }), { name: 'RainSplashes', frustumCulled: false, renderOrder: 71 });
    this._splashes.skipFog = true;
    this.group.add(this._splashes);
    this._splashWritten = counts.splashes;

    // --- 波紋（リング質感の平面四角形） ---
    this._rippleState = new Float32Array(counts.ripples * 4); // x,z,位相,周期
    for (let i = 0; i < counts.ripples; i++) {
      this._rippleState[i * 4] = this._center[0] + (rand() - 0.5) * o.area;
      this._rippleState[i * 4 + 1] = this._center[1] + (rand() - 0.5) * o.area;
      this._rippleState[i * 4 + 2] = rand();
      this._rippleState[i * 4 + 3] = 0.7 + rand() * 1.3;
    }
    const rippleTex = new Texture(rippleTextureData(),
      { name: 'rain-ripples', wrapS: 'clamp', wrapT: 'clamp', flipY: false, minFilter: 'linear' });
    this._ripples = new Mesh(quadGeometry(counts.ripples, 'rain-ripples'), new Material({
      color: [0.92, 0.96, 1], map: rippleTex, transparent: true, opacity: 0.6,
      unlit: true, depthWrite: false, doubleSided: true, name: 'rain-ripples',
    }), { name: 'RainRipples', frustumCulled: false, renderOrder: 72 });
    this._ripples.skipFog = true;
    this.group.add(this._ripples);
    this._rippleWritten = counts.ripples;

    this._buildPuddles();

    // --- 濡れ上乗せ平面（暗い代替。縁は放射グラデーションで消す） ---
    const wetTex = new Texture(wetTextureData(),
      { name: 'rain-wetness', wrapS: 'clamp', wrapT: 'clamp', flipY: false });
    this._wetPlane = new Mesh(Geometry.plane(o.area * 1.7, o.area * 1.7), new Material({
      color: [0.03, 0.045, 0.065], map: wetTex, transparent: true, opacity: 0,
      unlit: true, depthWrite: false, name: 'rain-wetness',
    }), { name: 'RainWetness', frustumCulled: false, renderOrder: 2 });
    this._wetPlane.skipFog = true;
    this.group.add(this._wetPlane);

    this._layoutPlanes();
    this._writeStreaks(0);
    this._writeSplashes();
    this._writeRipples();
  }

  // 水たまり平面だけ作り直す（割合スライダーで全体を作り直さないため）。
  _buildPuddles() {
    const o = this.options;
    if (this._puddles) { this._puddles.removeFromParent(); this._puddles.disposeResources(); this._puddles = null; }
    const mask = puddleMaskData(256, o.seed, Math.max(0.01, o.puddleCoverage));
    const puddleTex = new Texture({ data: mask.data, width: mask.width, height: mask.height },
      { name: 'rain-puddles', wrapS: 'repeat', wrapT: 'repeat', flipY: false });
    const size = o.area * 1.7;
    const geo = Geometry.plane(size, size);
    const repeats = size / PUDDLE_TILE; // 模様は16m周期（旧: 1枚を全面に引き伸ばし）
    for (let i = 0; i < geo.uvs.length; i++) geo.uvs[i] *= repeats;
    geo.needsUpdate({ bounds: false });
    this._puddles = new Mesh(geo, new Material({
      color: o.skyColor.slice(), map: puddleTex, transparent: true, opacity: 0,
      unlit: true, depthWrite: false, name: 'rain-puddles',
    }), { name: 'RainPuddles', frustumCulled: false, renderOrder: 3 });
    this._puddles.skipFog = true;
    this.group.add(this._puddles);
    this._maskCoverage = o.puddleCoverage;
    this._layoutPlanes();
  }

  _clear() {
    for (const key of ['_streaks', '_splashes', '_ripples', '_puddles', '_wetPlane']) {
      if (this[key]) { this[key].removeFromParent(); this[key].disposeResources(); this[key] = null; }
    }
  }

  _layoutPlanes() {
    const o = this.options;
    if (this._puddles) {
      // 模様の周期に位置を合わせて地面に固定する（カメラ追従で滑らない）。
      const sx = Math.round(this._center[0] / PUDDLE_TILE) * PUDDLE_TILE;
      const sz = Math.round(this._center[1] / PUDDLE_TILE) * PUDDLE_TILE;
      this._puddles.setPosition(sx, o.groundY + 0.022, sz);
      const c = this._puddles.material.color;
      if (c[0] !== o.skyColor[0] || c[1] !== o.skyColor[1] || c[2] !== o.skyColor[2]) {
        this._puddles.material.color = o.skyColor.slice();
      }
      // 水たまりは濡れ具合と割合の両方で濃くなる。
      this._puddles.material.opacity = clamp01(o.puddleCoverage * (0.2 + 0.8 * o.wetness) * 0.8);
      this._puddles.visible = o.puddleCoverage > 0 && o.wetness > 0.01;
    }
    if (this._wetPlane) {
      this._wetPlane.setPosition(this._center[0], o.groundY + 0.012, this._center[1]);
      this._wetPlane.material.opacity = clamp01(o.wetness * 0.42);
      this._wetPlane.visible = o.wetness > 0.01;
    }
  }

  _applyVisibility() {
    const o = this.options;
    const showRain = this.raining;
    if (this._streaks) this._streaks.visible = showRain;
    if (this._splashes) this._splashes.visible = showRain && o.splash > 0;
    if (this._ripples) this._ripples.visible = showRain && o.puddleCoverage > 0;
    // 水たまり・濡れ平面は雨が止んでも乾くまで残る。
    this.group.visible = o.enabled || o.wetness > 0.01;
    this._layoutPlanes();
  }

  setOptions(opts = {}) {
    const prev = this.options;
    this.options = normalizeRainOptions({ ...prev, ...opts });
    const o = this.options;
    if (o.quality !== prev.quality || o.seed !== prev.seed || o.area !== prev.area ||
        o.height !== prev.height) {
      this._build();
    } else if (Math.abs(o.puddleCoverage - (this._maskCoverage ?? o.puddleCoverage)) > 0.18) {
      this._buildPuddles(); // 割合が大きく変わった時だけ模様を作り直す
    }
    this._applyVisibility();
    return this;
  }

  // ワールド座標をカメラ中心の範囲へ巻き戻す（移動しても雨が付いてくる）。
  _wrap(v, center, area) {
    const half = area / 2;
    let d = v - center;
    if (d > half) d -= area; else if (d < -half) d += area;
    return center + d;
  }

  _writeStreaks(dt) {
    const o = this.options;
    const pos = this._streaks.geometry.positions;
    const uv = this._streaks.geometry.uvs;
    const drops = this._drops;
    const count = drops.length / 3;
    // 突風と風向きの揺れで傾きが時間変化する。
    const rad = ((o.windDirection + 7 * Math.sin(this._time * 0.45)) * Math.PI) / 180;
    const gust = rainWindGust(this._time);
    const vx = Math.cos(rad) * o.windStrength * gust;
    const vz = Math.sin(rad) * o.windStrength * gust;
    const active = Math.floor(count * o.rate);
    // 非表示分は前回書いた範囲までだけ潰し直す（頂点更新量の削減）。
    const write = Math.max(active, this._streakWritten || 0);
    const camX = this._cam[0], camY = this._cam[1], camZ = this._cam[2];
    const farStart = o.area * 0.42, farSpan = o.area * 0.38, half = o.area / 2;
    for (let i = 0; i < write; i++) {
      const i3 = i * 3, o12 = i * 12, o8 = i * 8;
      if (i >= active) { // 地面下の1点に潰す
        for (let k = 0; k < 4; k++) {
          pos[o12 + k * 3] = camX; pos[o12 + k * 3 + 1] = o.groundY - 10; pos[o12 + k * 3 + 2] = camZ;
        }
        continue;
      }
      const speedF = this._dropStyle[i * 2 + 1];
      let x = drops[i3], y = drops[i3 + 1], z = drops[i3 + 2];
      if (dt > 0) {
        x += vx * speedF * dt; y -= o.speed * speedF * dt; z += vz * speedF * dt;
        if (y < o.groundY) y = o.groundY + o.height * (0.72 + 0.28 * ((i * 37) % 10) / 10);
        if (x - camX > half) x -= o.area; else if (x - camX < -half) x += o.area;
        if (z - camZ > half) z -= o.area; else if (z - camZ < -half) z += o.area;
        drops[i3] = x; drops[i3 + 1] = y; drops[i3 + 2] = z;
      }
      const dx = x - camX, dy = y - camY, dz = z - camZ;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) || 0.001;
      // rainStreakFade / rainNearFade のインライン版（毎フレーム数千回呼ぶため）
      const nt = Math.min(1, Math.max(0, (dist - 0.5) / 1.9));
      const near = nt * nt * (3 - 2 * nt);
      const ft = Math.min(1, Math.max(0, (dist - farStart) / farSpan));
      const fade = near * (1 - 0.8 * ft * ft * (3 - 2 * ft));
      // 進行方向（頭→尾は逆向き）と、カメラ向きの横方向
      const ivx = vx * speedF, ivy = -o.speed * speedF, ivz = vz * speedF;
      const il = 1 / (Math.sqrt(ivx * ivx + ivy * ivy + ivz * ivz) || 1);
      const dirX = ivx * il, dirY = ivy * il, dirZ = ivz * il;
      let sideX = dirY * dz - dirZ * dy, sideY = dirZ * dx - dirX * dz, sideZ = dirX * dy - dirY * dx;
      const sl = Math.sqrt(sideX * sideX + sideY * sideY + sideZ * sideZ);
      if (sl < 1e-6) { sideX = 1; sideY = 0; sideZ = 0; }
      else { sideX /= sl; sideY /= sl; sideZ /= sl; }
      const len = o.streakLength * this._dropStyle[i * 2] * (0.4 + 0.6 * near);
      const hw = Math.min(0.06, Math.max(0.0035, 0.0016 * dist)) * (0.35 + 0.65 * fade) / 2;
      const tx = x - dirX * len, ty = y - dirY * len, tz = z - dirZ * len;
      const sx = sideX * hw, sy = sideY * hw, sz = sideZ * hw;
      // 頭左・尾左・頭右・尾右
      pos[o12] = x - sx; pos[o12 + 1] = y - sy; pos[o12 + 2] = z - sz;
      pos[o12 + 3] = tx - sx; pos[o12 + 4] = ty - sy; pos[o12 + 5] = tz - sz;
      pos[o12 + 6] = x + sx; pos[o12 + 7] = y + sy; pos[o12 + 8] = z + sz;
      pos[o12 + 9] = tx + sx; pos[o12 + 10] = ty + sy; pos[o12 + 11] = tz + sz;
      const band = Math.round(fade * (RAIN_FADE_BANDS - 1));
      const u0 = band / RAIN_FADE_BANDS, u1 = (band + 1) / RAIN_FADE_BANDS;
      uv[o8] = u0; uv[o8 + 1] = 1; uv[o8 + 2] = u0; uv[o8 + 3] = 0;
      uv[o8 + 4] = u1; uv[o8 + 5] = 1; uv[o8 + 6] = u1; uv[o8 + 7] = 0;
    }
    this._streakWritten = active;
    this._streaks.geometry.needsUpdate({ bounds: false });
  }

  // 跳ね・波紋の共通書き込み（地面の平面四角形、濃さはV帯で選ぶ）。
  _writeGroundQuads(mesh, state, active, writtenKey, styleFn, yOff) {
    const o = this.options;
    const pos = mesh.geometry.positions;
    const uv = mesh.geometry.uvs;
    const count = state.length / 4;
    const write = Math.max(active, this[writtenKey] || 0);
    const camX = this._cam[0], camZ = this._cam[2];
    for (let i = 0; i < write; i++) {
      const o12 = i * 12, o8 = i * 8;
      if (i >= active) {
        for (let k = 0; k < 4; k++) {
          pos[o12 + k * 3] = camX; pos[o12 + k * 3 + 1] = o.groundY - 10; pos[o12 + k * 3 + 2] = camZ;
        }
        continue;
      }
      let x = this._wrap(state[i * 4], camX, o.area);
      let z = this._wrap(state[i * 4 + 1], camZ, o.area);
      state[i * 4] = x; state[i * 4 + 1] = z;
      const phase = (this._time / state[i * 4 + 3] + state[i * 4 + 2]) % 1;
      const style = styleFn(phase);
      // 遠くの跳ね・波紋は薄くする（範囲の縁で途切れない）
      const dist = Math.hypot(x - camX, z - camZ);
      const farFade = 1 - 0.75 * smooth01((dist - o.area * 0.35) / (o.area * 0.4));
      const r = style.radius;
      const y = o.groundY + yOff;
      pos[o12] = x - r; pos[o12 + 1] = y; pos[o12 + 2] = z - r;
      pos[o12 + 3] = x - r; pos[o12 + 4] = y; pos[o12 + 5] = z + r;
      pos[o12 + 6] = x + r; pos[o12 + 7] = y; pos[o12 + 8] = z - r;
      pos[o12 + 9] = x + r; pos[o12 + 10] = y; pos[o12 + 11] = z + r;
      const band = rainFadeBand(style.alpha * farFade);
      const v0 = band / RAIN_FADE_BANDS, v1 = (band + 1) / RAIN_FADE_BANDS;
      uv[o8] = 0; uv[o8 + 1] = v1; uv[o8 + 2] = 0; uv[o8 + 3] = v0;
      uv[o8 + 4] = 1; uv[o8 + 5] = v1; uv[o8 + 6] = 1; uv[o8 + 7] = v0;
    }
    this[writtenKey] = active;
    mesh.geometry.needsUpdate({ bounds: false });
  }

  _writeSplashes() {
    const o = this.options;
    const active = Math.floor((this._splashState.length / 4) * o.rate * o.splash);
    this._writeGroundQuads(this._splashes, this._splashState, active, '_splashWritten', rainSplashStyle, 0.034);
  }

  _writeRipples() {
    const o = this.options;
    const active = Math.floor((this._rippleState.length / 4) * o.rate);
    this._ripples.material.opacity = 0.65 * o.puddleCoverage;
    this._writeGroundQuads(this._ripples, this._rippleState, active, '_rippleWritten', rainRippleStyle, 0.044);
  }

  /**
   * dt 秒進める。camera があれば雨の範囲をカメラ XZ に追従させる。
   * 濡れ具合は雨で増え、雨が止むと dryTime 秒で乾く。
   */
  update(dt, camera = null) {
    const step = clamp(finite(dt, 0), 0, 10);
    this._time += step;
    const o = this.options;
    if (camera && typeof camera.getWorldPosition === 'function') {
      const p = camera.getWorldPosition();
      this._center = [p[0], p[2]];
      this._cam = [p[0], p[1], p[2]];
    }
    o.wetness = wetnessStep(o.wetness, this.raining, step, o.dryTime, o.wetnessTarget * (0.4 + 0.6 * o.rate));
    if (this.raining) {
      this._writeStreaks(step);
      this._writeSplashes();
      this._writeRipples();
    }
    this._applyVisibility();
    return this;
  }

  serialize() { return { version: 1, options: { ...this.options, skyColor: this.options.skyColor.slice() } }; }

  restore(s) {
    if (!s || typeof s !== 'object') throw new TypeError('Invalid rain save');
    this.setOptions(s.options && typeof s.options === 'object' ? s.options : { enabled: false, wetness: 0 });
    return this;
  }

  dispose() {
    this._clear();
    this.group.removeFromParent();
  }
}

export const SNOW_ACCUMULATION_DEFAULTS = Object.freeze({
  enabled: false,
  amount: 0.6,                 // 0..1 積もり具合
  color: [0.95, 0.97, 1],
  size: 120,                   // m 積もり平面の一辺
  groundY: 0,
  seed: 9,
});

/**
 * 雪の積もり（代替）: 上向き面の白さを、まだらマスク付き積もり平面で表す。
 * 任意形状の面ごとの白さは snowAccumulationColor(normalY, amount, baseColor)
 * を素材上乗せ側で使う想定で、ここでは平面として単体で見える形を提供する。
 */
export class SnowAccumulation {
  constructor(scene, opts = {}) {
    this.scene = scene || null;
    this.options = this._normalize(opts);
    this.group = new Group('SnowAccumulation');
    this.mesh = null;
    if (this.scene) this.scene.add(this.group);
    this._build();
  }

  _normalize(opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const d = SNOW_ACCUMULATION_DEFAULTS;
    return {
      enabled: o.enabled === undefined ? d.enabled : !!o.enabled,
      amount: clamp01(finite(o.amount, d.amount)),
      color: colorOf(o.color, d.color),
      size: clamp(finite(o.size, d.size), 5, 5000),
      groundY: clamp(finite(o.groundY, d.groundY), -1000, 1000),
      seed: Math.round(clamp(finite(o.seed, d.seed), -2147483648, 2147483647)),
    };
  }

  _build() {
    if (this.mesh) { this.mesh.removeFromParent(); this.mesh.disposeResources(); this.mesh = null; }
    const o = this.options;
    const mask = puddleMaskData(256, o.seed, Math.max(0.05, o.amount));
    const tex = new Texture({ data: mask.data, width: mask.width, height: mask.height },
      { name: 'snow-accumulation', wrapS: 'repeat', wrapT: 'repeat', flipY: false });
    this.mesh = new Mesh(Geometry.plane(o.size, o.size), new Material({
      color: o.color.slice(), map: tex, transparent: true, opacity: 0,
      unlit: true, depthWrite: false, name: 'snow-accumulation',
    }), { name: 'SnowAccumulationPlane', frustumCulled: false, renderOrder: 4 });
    this.mesh.skipFog = true;
    this.group.add(this.mesh);
    this._apply();
  }

  _apply() {
    const o = this.options;
    this.group.visible = o.enabled && o.amount > 0;
    if (this.mesh) {
      this.mesh.setPosition(0, o.groundY + 0.04, 0);
      this.mesh.material.color = o.color.slice();
      this.mesh.material.opacity = clamp01(o.amount * 0.95);
    }
  }

  setOptions(opts = {}) {
    const prev = this.options;
    this.options = this._normalize({ ...prev, ...opts });
    const o = this.options;
    if (o.seed !== prev.seed || o.size !== prev.size || o.amount !== prev.amount) this._build();
    else this._apply();
    return this;
  }

  update(dt, camera = null) {
    if (camera && typeof camera.getWorldPosition === 'function' && this.mesh) {
      const p = camera.getWorldPosition();
      this.mesh.setPosition(p[0], this.options.groundY + 0.04, p[2]);
    }
    return this;
  }

  serialize() { return { version: 1, options: { ...this.options, color: this.options.color.slice() } }; }

  restore(s) {
    if (!s || typeof s !== 'object') throw new TypeError('Invalid snow accumulation save');
    this.setOptions(s.options && typeof s.options === 'object' ? s.options : { enabled: false });
    return this;
  }

  dispose() {
    if (this.mesh) { this.mesh.removeFromParent(); this.mesh.disposeResources(); this.mesh = null; }
    this.group.removeFromParent();
  }
}
