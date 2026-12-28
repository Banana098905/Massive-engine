// 段階4: 雨・濡れ・水たまり・雪の積もり（rain 担当）
// 方式と限界（代替は代替と明記する）:
// - 雨の筋: 線ジオメトリ（mode:'lines'）の線分。風で斜めになる。
// - 地面の跳ね: 小さな十字線分のしぶき（代替表現）。
// - 水たまり: 空色を映した風の半透明平面（代替）。本物の反射ではない。
//   段階3の水面・鏡の反射とは別物で、それらを変更しない。
// - 濡れた表面: 素材定義（段階2担当）を変えず、暗く光る上乗せ平面＋wetness
//   状態で表現する代替。壁面など任意面への適用は呼び出し側が wetness を読む。
// - 波紋: 拡大して薄くなるリング線。段階3の波紋APIが無くても単体で動く。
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
  area: 60,             // m 雨を降らせる範囲の一辺（カメラ中心）
  height: 35,           // m 雨が落ち始める高さ
  groundY: 0,           // m 地面の高さ（跳ね・水たまり・濡れ平面）
  skyColor: [0.62, 0.74, 0.88], // 水たまりに映る空色（代替反射の色）
  quality: 'medium',    // low / medium / high（筋・跳ね・波紋の本数）
});
const QUALITY_COUNTS = {
  low: { streaks: 1400, splashes: 220, ripples: 70 },
  medium: { streaks: 2600, splashes: 450, ripples: 130 },
  high: { streaks: 3500, splashes: 600, ripples: 160 },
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

// 水たまりのまだらマスク（手続き生成・seed固定・外部画像なし）
function puddleMaskData(size, seed, coverage) {
  const n = size;
  const data = new Uint8Array(n * n * 4);
  const rand = makeRng(seed * 7919 + 13);
  const blobs = [];
  const count = Math.round(6 + coverage * 26);
  for (let i = 0; i < count; i++) {
    blobs.push({ x: rand(), y: rand(), r: 0.05 + rand() * 0.16 * (0.4 + coverage) });
  }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const u = x / n, v = y / n;
    let a = 0;
    for (const b of blobs) {
      // タイル境界で切れないよう最短距離（周期）で測る
      let dx = Math.abs(u - b.x); dx = Math.min(dx, 1 - dx);
      let dy = Math.abs(v - b.y); dy = Math.min(dy, 1 - dy);
      const d = Math.hypot(dx, dy) / b.r;
      if (d < 1) a = Math.max(a, (1 - d * d) * (1 - d * d));
    }
    const i = (y * n + x) * 4;
    data[i] = 255; data[i + 1] = 255; data[i + 2] = 255;
    data[i + 3] = Math.round(clamp01(a) * 255);
  }
  return { data, width: n, height: n };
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

    // --- 雨の筋（線分） ---
    this._drops = new Float32Array(counts.streaks * 3); // x,y,z（中心相対）
    for (let i = 0; i < counts.streaks; i++) {
      this._drops[i * 3] = (rand() - 0.5) * o.area;
      this._drops[i * 3 + 1] = rand() * o.height;
      this._drops[i * 3 + 2] = (rand() - 0.5) * o.area;
    }
    const streakPos = new Float32Array(counts.streaks * 6);
    const streakGeo = new Geometry({ name: 'rain-streaks', mode: 'lines', positions: streakPos });
    this._streaks = new Mesh(streakGeo, new Material({
      color: [0.78, 0.87, 0.98], transparent: true, opacity: 0.42,
      unlit: true, depthWrite: false, name: 'rain-streaks',
    }), { name: 'RainStreaks', frustumCulled: false, renderOrder: 70 });
    this._streaks.skipFog = true;
    this.group.add(this._streaks);

    // --- 地面の跳ね（小さな十字線分） ---
    this._splashState = new Float32Array(counts.splashes * 4); // x,z,位相,周期
    for (let i = 0; i < counts.splashes; i++) {
      this._splashState[i * 4] = (rand() - 0.5) * o.area;
      this._splashState[i * 4 + 1] = (rand() - 0.5) * o.area;
      this._splashState[i * 4 + 2] = rand();
      this._splashState[i * 4 + 3] = 0.25 + rand() * 0.4;
    }
    const splashPos = new Float32Array(counts.splashes * 12); // 十字2線分=4頂点
    const splashGeo = new Geometry({ name: 'rain-splashes', mode: 'lines', positions: splashPos });
    this._splashes = new Mesh(splashGeo, new Material({
      color: [0.85, 0.92, 1], transparent: true, opacity: 0.7,
      unlit: true, depthWrite: false, name: 'rain-splashes',
    }), { name: 'RainSplashes', frustumCulled: false, renderOrder: 71 });
    this._splashes.skipFog = true;
    this.group.add(this._splashes);

    // --- 波紋リング（線分で円を描く） ---
    this._rippleState = new Float32Array(counts.ripples * 4); // x,z,位相,周期
    for (let i = 0; i < counts.ripples; i++) {
      this._rippleState[i * 4] = (rand() - 0.5) * o.area;
      this._rippleState[i * 4 + 1] = (rand() - 0.5) * o.area;
      this._rippleState[i * 4 + 2] = rand();
      this._rippleState[i * 4 + 3] = 0.8 + rand() * 1.4;
    }
    this._rippleSegments = 10;
    const ripplePos = new Float32Array(counts.ripples * this._rippleSegments * 6);
    const rippleGeo = new Geometry({ name: 'rain-ripples', mode: 'lines', positions: ripplePos });
    this._ripples = new Mesh(rippleGeo, new Material({
      color: [0.9, 0.95, 1], transparent: true, opacity: 0.5,
      unlit: true, depthWrite: false, name: 'rain-ripples',
    }), { name: 'RainRipples', frustumCulled: false, renderOrder: 72 });
    this._ripples.skipFog = true;
    this.group.add(this._ripples);

    // --- 水たまり平面（空色映り込み風 = 代替） ---
    const mask = puddleMaskData(256, o.seed, Math.max(0.01, o.puddleCoverage));
    const puddleTex = new Texture({ data: mask.data, width: mask.width, height: mask.height },
      { name: 'rain-puddles', wrapS: 'repeat', wrapT: 'repeat', flipY: false });
    this._puddles = new Mesh(Geometry.plane(o.area * 1.6, o.area * 1.6), new Material({
      color: o.skyColor.slice(), map: puddleTex, transparent: true, opacity: 0,
      unlit: true, depthWrite: false, name: 'rain-puddles',
    }), { name: 'RainPuddles', frustumCulled: false, renderOrder: 3 });
    this._puddles.skipFog = true;
    this.group.add(this._puddles);

    // --- 濡れ上乗せ平面（暗く光る代替。素材定義は変えない） ---
    this._wetPlane = new Mesh(Geometry.plane(o.area * 1.6, o.area * 1.6), new Material({
      color: [0.04, 0.05, 0.07], transparent: true, opacity: 0,
      unlit: true, depthWrite: false, name: 'rain-wetness',
    }), { name: 'RainWetness', frustumCulled: false, renderOrder: 2 });
    this._wetPlane.skipFog = true;
    this.group.add(this._wetPlane);

    this._layoutPlanes();
    this._writeStreaks(0);
    this._writeSplashes();
    this._writeRipples();
  }

  _clear() {
    for (const key of ['_streaks', '_splashes', '_ripples', '_puddles', '_wetPlane']) {
      if (this[key]) { this[key].removeFromParent(); this[key].disposeResources(); this[key] = null; }
    }
  }

  _layoutPlanes() {
    const o = this.options;
    if (this._puddles) {
      this._puddles.setPosition(this._center[0], o.groundY + 0.03, this._center[1]);
      this._puddles.material.color = o.skyColor.slice();
      // 水たまりは濡れ具合と割合の両方で濃くなる。
      this._puddles.material.opacity = clamp01(o.puddleCoverage * (0.25 + 0.75 * o.wetness) * 0.85);
      this._puddles.visible = o.puddleCoverage > 0 && o.wetness > 0.01;
    }
    if (this._wetPlane) {
      this._wetPlane.setPosition(this._center[0], o.groundY + 0.02, this._center[1]);
      this._wetPlane.material.opacity = clamp01(o.wetness * 0.38);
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
        o.height !== prev.height || o.puddleCoverage !== prev.puddleCoverage) {
      this._build();
    }
    this._applyVisibility();
    return this;
  }

  _writeStreaks(dt) {
    const o = this.options;
    const pos = this._streaks.geometry.positions;
    const drops = this._drops;
    const rad = (o.windDirection * Math.PI) / 180;
    const vx = Math.cos(rad) * o.windStrength;
    const vz = Math.sin(rad) * o.windStrength;
    const vy = -o.speed;
    const active = Math.floor((drops.length / 3) * o.rate);
    const len = o.streakLength;
    const inv = len / Math.hypot(vx, vy, vz);
    const tx = vx * inv, ty = vy * inv, tz = vz * inv; // 進行方向の筋ベクトル
    const half = o.area / 2;
    for (let i = 0; i < drops.length / 3; i++) {
      let x = drops[i * 3], y = drops[i * 3 + 1], z = drops[i * 3 + 2];
      if (i < active && dt > 0) {
        x += vx * dt; y += vy * dt; z += vz * dt;
        if (y < o.groundY) { y = o.groundY + o.height * (0.7 + 0.3 * ((i * 37) % 10) / 10); }
        if (x > half) x -= o.area; else if (x < -half) x += o.area;
        if (z > half) z -= o.area; else if (z < -half) z += o.area;
        drops[i * 3] = x; drops[i * 3 + 1] = y; drops[i * 3 + 2] = z;
      }
      const o6 = i * 6;
      const nearCam = this._camY !== undefined && Math.hypot(x, y - this._camY, z) < 1.8;
      if (i < active && !nearCam) {
        pos[o6] = this._center[0] + x; pos[o6 + 1] = y; pos[o6 + 2] = this._center[1] + z;
        pos[o6 + 3] = this._center[0] + x - tx; pos[o6 + 4] = y - ty; pos[o6 + 5] = this._center[1] + z - tz;
      } else {
        // 非アクティブな筋は地面下へ潰して見えなくする（本数で量を表す）。
        pos[o6] = pos[o6 + 3] = this._center[0] + x;
        pos[o6 + 1] = pos[o6 + 4] = o.groundY - 10;
        pos[o6 + 2] = pos[o6 + 5] = this._center[1] + z;
      }
    }
    this._streaks.geometry.needsUpdate({ bounds: false });
  }

  _writeSplashes() {
    const o = this.options;
    const pos = this._splashes.geometry.positions;
    const st = this._splashState;
    const active = Math.floor((st.length / 4) * o.rate * o.splash);
    for (let i = 0; i < st.length / 4; i++) {
      const x = this._center[0] + st[i * 4];
      const z = this._center[1] + st[i * 4 + 1];
      const phase = (this._time / st[i * 4 + 3] + st[i * 4 + 2]) % 1;
      const r = i < active ? 0.03 + phase * 0.12 : 0;
      const y = o.groundY + 0.02 + (i < active ? Math.sin(phase * Math.PI) * 0.05 : -10);
      const o12 = i * 12;
      pos[o12] = x - r; pos[o12 + 1] = y; pos[o12 + 2] = z;
      pos[o12 + 3] = x + r; pos[o12 + 4] = y; pos[o12 + 5] = z;
      pos[o12 + 6] = x; pos[o12 + 7] = y; pos[o12 + 8] = z - r;
      pos[o12 + 9] = x; pos[o12 + 10] = y; pos[o12 + 11] = z + r;
    }
    this._splashes.geometry.needsUpdate({ bounds: false });
  }

  _writeRipples() {
    const o = this.options;
    const pos = this._ripples.geometry.positions;
    const st = this._rippleState;
    const seg = this._rippleSegments;
    const active = Math.floor((st.length / 4) * o.rate);
    for (let i = 0; i < st.length / 4; i++) {
      const x = this._center[0] + st[i * 4];
      const z = this._center[1] + st[i * 4 + 1];
      const phase = (this._time / st[i * 4 + 3] + st[i * 4 + 2]) % 1;
      const r = i < active ? 0.05 + phase * 0.45 : 0;
      const y = o.groundY + 0.04;
      for (let sIdx = 0; sIdx < seg; sIdx++) {
        const a0 = (sIdx / seg) * Math.PI * 2;
        const a1 = ((sIdx + 1) / seg) * Math.PI * 2;
        const o6 = (i * seg + sIdx) * 6;
        pos[o6] = x + Math.cos(a0) * r; pos[o6 + 1] = y; pos[o6 + 2] = z + Math.sin(a0) * r;
        pos[o6 + 3] = x + Math.cos(a1) * r; pos[o6 + 4] = y; pos[o6 + 5] = z + Math.sin(a1) * r;
      }
    }
    this._ripples.material.opacity = 0.5 * o.puddleCoverage;
    this._ripples.geometry.needsUpdate({ bounds: false });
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
      this._center = [p[0], p[2]]; this._camY = p[1];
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
