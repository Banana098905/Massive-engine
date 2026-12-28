// 段階4: 局所霧・ボリュームフォグ代替・日差しの筋（fog 担当）
// 方式と限界:
// - 局所霧: 球/箱の入れ子シェル（半透明メッシュの重ね）で縁をぼかす代替表現。
//   本物のボリューム描画（レイマーチング）ではない。シェルを横切ると段差が
//   見える場合がある。
// - ボリュームフォグ/ゴッドレイ: 太陽方向に沿った加算半透明シャフト（光の帯）
//   による代替。遮蔽物による本物の光の筋の欠けは再現しない。
// 既存 FogSystem（距離・高さ霧）とは別物で、併用しても二重に真っ白にならない
// よう既定は OFF / 強さ控えめ。太陽方向・空色は読むだけ。
import { Geometry } from './geometry.js';
import { Material } from './material.js';
import { Mesh, Group } from './node.js';
import { clamp, parseColor } from './util.js';

const clamp01 = v => clamp(v, 0, 1);
const finite = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const smoothstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const colorOf = (c, d) => {
  if (c === undefined || c === null) return d.slice();
  const out = parseColor(c, [0, 0, 0]);
  return [clamp01(finite(out[0], d[0])), clamp01(finite(out[1], d[1])), clamp01(finite(out[2], d[2]))];
};

/** 局所霧の個数上限。超えた add は明示エラー（偽装しない）。 */
export const LOCAL_FOG_MAX = 16;
export const FOG_QUALITIES = Object.freeze(['low', 'medium', 'high']);
const SHELLS = { low: 3, medium: 5, high: 8 };       // 入れ子シェル枚数
const SHAFTS = { low: 4, medium: 8, high: 14 };     // 光のシャフト本数

export const LOCAL_FOG_DEFAULTS = Object.freeze({
  shape: 'sphere',            // 'sphere' | 'box'
  position: [0, 2, 0],        // m
  size: [30, 8, 30],          // m（球は x を直径として使う）
  density: 0.55,              // 0..1 濃さ
  color: [0.82, 0.88, 0.94],
  softness: 0.65,             // 0..1 縁のぼやけ（大きいほど柔らかい）
  quality: 'medium',
});

/** 局所霧 opts を範囲クランプして正規化する（純粋関数）。 */
export function normalizeLocalFogOptions(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const d = LOCAL_FOG_DEFAULTS;
  const pos = Array.isArray(o.position) ? o.position : d.position;
  const size = Array.isArray(o.size) ? o.size : d.size;
  return {
    shape: o.shape === 'box' ? 'box' : 'sphere',
    position: [clamp(finite(pos[0], d.position[0]), -100000, 100000),
               clamp(finite(pos[1], d.position[1]), -1000, 10000),
               clamp(finite(pos[2], d.position[2]), -100000, 100000)],
    size: [clamp(finite(size[0], d.size[0]), 0.5, 2000),
           clamp(finite(size[1], d.size[1]), 0.5, 1000),
           clamp(finite(size[2], d.size[2]), 0.5, 2000)],
    density: clamp01(finite(o.density, d.density)),
    color: colorOf(o.color, d.color),
    softness: clamp01(finite(o.softness, d.softness)),
    quality: FOG_QUALITIES.includes(o.quality) ? o.quality : d.quality,
  };
}

/**
 * 点における局所霧の濃さ 0..1 を返す純粋関数。
 * volumes: normalizeLocalFogOptions 済み（または同形）の配列。
 * 中心で density、縁で softness に応じて滑らかに 0 へ落ちる。
 * 複数ボリュームは 1-(1-a)(1-b) で合成し、1 を超えない。
 */
export function fogVolumeDensityAt(point, volumes) {
  if (!Array.isArray(point) || !Array.isArray(volumes)) return 0;
  const px = finite(point[0], 0), py = finite(point[1], 0), pz = finite(point[2], 0);
  let remaining = 1;
  for (const raw of volumes) {
    const v = normalizeLocalFogOptions(raw);
    if (v.density <= 0) continue;
    const dx = px - v.position[0], dy = py - v.position[1], dz = pz - v.position[2];
    let r; // 正規化距離: 0=中心、1=表面
    if (v.shape === 'box') {
      r = Math.max(Math.abs(dx) / (v.size[0] / 2), Math.abs(dy) / (v.size[1] / 2), Math.abs(dz) / (v.size[2] / 2));
    } else {
      const rx = v.size[0] / 2, ry = v.size[1] / 2, rz = v.size[2] / 2;
      r = Math.hypot(dx / rx, dy / ry, dz / rz);
    }
    if (r >= 1) continue;
    const inner = 1 - (0.15 + v.softness * 0.85); // softness 大ほど中心からぼやける
    const fall = 1 - smoothstep(inner, 1, r);
    remaining *= 1 - v.density * fall;
  }
  return clamp01(1 - remaining);
}

let fogSeq = 0;

/**
 * 局所霧ひとつ。group（位置・大きさの操作対象）と mesh（代表シェル）を公開し、
 * Studio から通常の物と同じように動かせる。setOptions で濃さ・色・縁を変える。
 */
export class LocalFogVolume {
  constructor(opts = {}) {
    this.id = 'local-fog-' + (++fogSeq);
    this.options = normalizeLocalFogOptions(opts);
    this.group = new Group('LocalFogVolume');
    this.group.userData.localFogId = this.id;
    this._shells = [];
    this.mesh = null;
    this._build();
  }

  _build() {
    for (const s of this._shells) { s.removeFromParent(); s.disposeResources(); }
    this._shells = [];
    const o = this.options;
    const count = SHELLS[o.quality];
    for (let i = 0; i < count; i++) {
      const t = count === 1 ? 1 : i / (count - 1); // 0=内側 .. 1=外側
      const scale = 0.45 + 0.55 * t;
      const geo = o.shape === 'box'
        ? Geometry.box(o.size[0] * scale, o.size[1] * scale, o.size[2] * scale)
        : Geometry.sphere(0.5, 24, 16);
      const material = new Material({
        color: o.color.slice(), transparent: true, opacity: 0,
        unlit: true, depthWrite: false, doubleSided: true, name: 'local-fog',
      });
      const mesh = new Mesh(geo, material, { name: 'LocalFogShell-' + i, frustumCulled: false, renderOrder: 50 + i });
      mesh.skipFog = true;
      if (o.shape !== 'box') mesh.setScale(o.size[0] * scale, o.size[1] * scale, o.size[2] * scale);
      this.group.add(mesh);
      this._shells.push(mesh);
    }
    this.mesh = this._shells[this._shells.length - 1] || null;
    this.group.setPosition(o.position[0], o.position[1], o.position[2]);
    this._applyOpacity();
  }

  _applyOpacity() {
    const o = this.options;
    const count = this._shells.length || 1;
    this._shells.forEach((shell, i) => {
      const t = count === 1 ? 1 : i / (count - 1);
      // 外側ほど薄く。softness が小さいほど縁がはっきりする。
      const edge = Math.pow(1 - t, 0.6 + (1 - o.softness) * 1.6);
      shell.material.opacity = clamp01((o.density * 0.85 / Math.sqrt(count)) * (0.25 + 0.75 * edge));
      shell.material.color = o.color.slice();
      shell.visible = o.density > 0;
    });
  }

  setOptions(opts = {}) {
    const prev = this.options;
    // group が外部（Studio）で動かされていたら、その位置を正とする。
    const moved = this.group.position;
    const base = { ...prev, position: [moved[0], moved[1], moved[2]] };
    this.options = normalizeLocalFogOptions({ ...base, ...opts });
    const o = this.options;
    if (o.shape !== prev.shape || o.quality !== prev.quality ||
        o.size.some((v, i) => v !== prev.size[i])) {
      this._build();
    } else {
      this.group.setPosition(o.position[0], o.position[1], o.position[2]);
      this._applyOpacity();
    }
    return this;
  }

  /** 現在位置（group の位置を正とする）。 */
  get position() { const p = this.group.position; return [p[0], p[1], p[2]]; }

  serialize() {
    return { id: this.id, options: { ...this.options, position: this.position, color: this.options.color.slice(), size: this.options.size.slice() } };
  }

  dispose() {
    for (const s of this._shells) { s.removeFromParent(); s.disposeResources(); }
    this._shells = [];
    this.mesh = null;
    this.group.removeFromParent();
  }
}

export const FOG_VOLUME_SYSTEM_DEFAULTS = Object.freeze({
  enabled: false,        // 既定OFF
  strength: 0.5,         // 0..1 ボリュームフォグ代替（光の筋）の強さ
  godrayStrength: 0.5,   // 0..1 日差しの筋の強さ（strength と掛け合う）
  quality: 'medium',
  shaftLength: 60,       // m 光のシャフトの長さ
  shaftArea: 80,         // m シャフトを散らす範囲の一辺
  seed: 11,
});

/**
 * 局所霧の集合＋ボリュームフォグ代替（光のシャフト）。
 * 上限 LOCAL_FOG_MAX=16。超えた add は RangeError（黙って捨てない）。
 * シャフトは加算半透明の帯で、太陽方向に沿って傾く。強さ0で消える。
 * 段階1のブルームが無くても単体で動く（ブルーム連携は任意）。
 */
export class FogVolumeSystem {
  constructor(scene, opts = {}) {
    this.scene = scene || null;
    this.options = this._normalize(opts);
    this.volumes = [];
    this.sunDirection = [0, 1, 0];
    this.skyColor = [0.7, 0.82, 0.92];
    this.group = new Group('FogVolumeSystem');
    this._shaftGroup = new Group('GodrayShafts');
    this._shafts = [];
    this.group.add(this._shaftGroup);
    if (this.scene) this.scene.add(this.group);
    this._buildShafts();
    this._applyVisibility();
  }

  _normalize(opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const d = FOG_VOLUME_SYSTEM_DEFAULTS;
    return {
      enabled: o.enabled === undefined ? d.enabled : !!o.enabled,
      strength: clamp01(finite(o.strength, d.strength)),
      godrayStrength: clamp01(finite(o.godrayStrength, d.godrayStrength)),
      quality: FOG_QUALITIES.includes(o.quality) ? o.quality : d.quality,
      shaftLength: clamp(finite(o.shaftLength, d.shaftLength), 1, 1000),
      shaftArea: clamp(finite(o.shaftArea, d.shaftArea), 1, 2000),
      seed: Math.round(clamp(finite(o.seed, d.seed), -2147483648, 2147483647)),
    };
  }

  _buildShafts() {
    for (const s of this._shafts) { s.removeFromParent(); s.disposeResources(); }
    this._shafts = [];
    const o = this.options;
    const count = SHAFTS[o.quality];
    let state = (o.seed >>> 0) || 1;
    const rand = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < count; i++) {
      const width = 1.5 + rand() * 4;
      // 縦長の帯（XY平面）。頂点色で上下・左右をフェードさせる。
      const geo = Geometry.plane(width, 1); // XZ平面で作り、回転して立てる
      const pos = geo.positions;
      const colors = new Float32Array(pos.length);
      for (let k = 0; k < pos.length; k += 3) {
        const u = pos[k] / width + 0.5;      // 左右 0..1
        const v = pos[k + 2] + 0.5;          // 上下 0..1（depth=1）
        const fade = Math.sin(u * Math.PI) * Math.sin(v * Math.PI);
        colors[k] = fade; colors[k + 1] = fade; colors[k + 2] = fade;
      }
      geo.colors = colors;
      const material = new Material({
        color: this.skyColor.slice(), transparent: true, opacity: 0,
        unlit: true, depthWrite: false, doubleSided: true,
        vertexColors: true, blending: 'additive', name: 'godray-shaft',
      });
      const mesh = new Mesh(geo, material, { name: 'GodrayShaft-' + i, frustumCulled: false, renderOrder: 60 + i });
      mesh.skipFog = true;
      mesh.userData.baseX = (rand() - 0.5) * o.shaftArea;
      mesh.userData.baseZ = (rand() - 0.5) * o.shaftArea;
      mesh.userData.phase = rand() * Math.PI * 2;
      this._shaftGroup.add(mesh);
      this._shafts.push(mesh);
    }
    this._layoutShafts(0);
  }

  _layoutShafts(time) {
    const o = this.options;
    const sun = this.sunDirection;
    // シャフトの長軸を太陽方向へ傾ける（読むだけ。太陽計算はしない）。
    const tiltZ = Math.atan2(sun[0], Math.max(0.15, sun[1]));
    const tiltX = Math.atan2(sun[2], Math.max(0.15, sun[1]));
    const strength = o.enabled ? o.strength * o.godrayStrength : 0;
    for (const mesh of this._shafts) {
      mesh.setPosition(mesh.userData.baseX, o.shaftLength / 2, mesh.userData.baseZ);
      mesh.setScale(1, 1, o.shaftLength);
      mesh.setRotationEuler(Math.PI / 2 + tiltX, 0, tiltZ);
      const flicker = 0.85 + 0.15 * Math.sin(time * 0.4 + mesh.userData.phase);
      mesh.material.opacity = clamp01(strength * 0.16 * flicker);
      mesh.material.color = this.skyColor.slice();
      mesh.visible = strength > 0;
    }
  }

  _applyVisibility() {
    this.group.visible = this.options.enabled;
    this._layoutShafts(this._time || 0);
  }

  setOptions(opts = {}) {
    const prev = this.options;
    this.options = this._normalize({ ...prev, ...opts });
    const o = this.options;
    if (o.quality !== prev.quality || o.seed !== prev.seed ||
        o.shaftLength !== prev.shaftLength || o.shaftArea !== prev.shaftArea) {
      this._buildShafts();
    }
    this._applyVisibility();
    return this;
  }

  /** 局所霧を追加する。上限 LOCAL_FOG_MAX を超えたら RangeError。 */
  add(opts = {}) {
    if (this.volumes.length >= LOCAL_FOG_MAX) {
      throw new RangeError('Local fog volume limit exceeded: max ' + LOCAL_FOG_MAX);
    }
    const volume = opts instanceof LocalFogVolume ? opts : new LocalFogVolume(opts);
    this.volumes.push(volume);
    this.group.add(volume.group);
    return volume;
  }

  /** id または LocalFogVolume を指定して取り除く。無ければ false。 */
  remove(target) {
    const idx = this.volumes.findIndex(v => v === target || v.id === target);
    if (idx < 0) return false;
    const [volume] = this.volumes.splice(idx, 1);
    volume.dispose();
    return true;
  }

  clear() {
    for (const v of this.volumes) v.dispose();
    this.volumes = [];
    return this;
  }

  /** 点の局所霧濃さ 0..1（fogVolumeDensityAt の委譲）。 */
  densityAt(point) {
    return fogVolumeDensityAt(point, this.volumes.map(v => v.serialize().options));
  }

  /**
   * dt 秒進める。sunDirection / skyColor があれば光の筋の向き・色へ反映（読むだけ）。
   * camera があればシャフト群をカメラ XZ 近傍へ寄せる。
   */
  update(dt, camera = null, sunDirection = null, skyColor = null) {
    this._time = (this._time || 0) + clamp(finite(dt, 0), 0, 10);
    if (sunDirection) {
      const l = Math.hypot(finite(sunDirection[0], 0), finite(sunDirection[1], 1), finite(sunDirection[2], 0)) || 1;
      this.sunDirection = [finite(sunDirection[0], 0) / l, finite(sunDirection[1], 1) / l, finite(sunDirection[2], 0) / l];
    }
    if (skyColor) this.skyColor = colorOf(skyColor, this.skyColor);
    if (camera && typeof camera.getWorldPosition === 'function') {
      const p = camera.getWorldPosition();
      this._shaftGroup.setPosition(p[0], 0, p[2]);
    }
    this._layoutShafts(this._time);
    return this;
  }

  serialize() {
    return {
      version: 1,
      options: { ...this.options },
      volumes: this.volumes.map(v => v.serialize()),
    };
  }

  restore(s) {
    if (!s || typeof s !== 'object') throw new TypeError('Invalid fog volume save');
    this.clear();
    this.setOptions(s.options && typeof s.options === 'object' ? s.options : { enabled: false });
    const list = Array.isArray(s.volumes) ? s.volumes.slice(0, LOCAL_FOG_MAX) : [];
    for (const entry of list) {
      const volume = this.add(entry && entry.options ? entry.options : entry);
      if (entry && typeof entry.id === 'string') volume.id = entry.id;
    }
    return this;
  }

  dispose() {
    this.clear();
    for (const s of this._shafts) { s.removeFromParent(); s.disposeResources(); }
    this._shafts = [];
    this.group.removeFromParent();
  }
}
