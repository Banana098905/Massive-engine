// 段階4: 雲（cloud 担当）
// 方式: 手続き FBM ノイズで作るアルファテクスチャを水平レイヤー（平面）に貼る。
// 外部画像素材には依存しない。限界: 平面レイヤーのため、雲の中に入る・真下から
// 近づくと厚みが無く平らに見える（ボリューム雲ではない代替表現）。
// 雲の影は本物の shadow map ではなく、地面に落ちる暗がり平面（代替）。
// 段階1の影計算は変えない。太陽方向は読むだけ。
import { Geometry } from './geometry.js';
import { Material } from './material.js';
import { Mesh, Group } from './node.js';
import { Texture } from './texture.js';
import { clamp } from './util.js';
import { atmosphereColors } from './sky-atmosphere.js';

const clamp01 = v => clamp(v, 0, 1);
const finite = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const smoothstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

export const CLOUD_QUALITIES = Object.freeze(['low', 'medium', 'high']);
const QUALITY_TEX = { low: 128, medium: 256, high: 512 };
const QUALITY_LAYERS = { low: 1, medium: 2, high: 3 }; // 種類ごとの重ね枚数

export const CLOUD_DEFAULTS = Object.freeze({
  enabled: false,     // 既定OFF: 既存シーンの見た目を変えない
  coverage: 0.45,     // 0..1 全体の覆い具合（0=快晴、1=全面）
  high: 0.35,         // 0..1 高い雲（薄く広がる）
  low: 0.55,          // 0..1 低い雲（塊のある）
  storm: 0,           // 0..1 雨雲（暗く厚い）
  windDirection: 45,  // 度 0..360（雲が流れる向き。0=+X、90=+Z）
  windSpeed: 6,       // m/s 0..30（0で停止）
  seed: 7,            // 整数。同じ種では同じ形
  baseHeight: 120,    // m 雲底の高さ
  thickness: 40,      // m 雲の厚み（レイヤーの上下幅として表現）
  size: 1600,         // m レイヤー平面の一辺
  shadowStrength: 0.35, // 0..1 地面の暗がり（代替影）の強さ。0で消える
  quality: 'medium',
  groundY: 0,         // m 暗がり平面を置く高さ
});

/** opts を範囲クランプして正規化する（純粋関数）。 */
export function normalizeCloudOptions(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const d = CLOUD_DEFAULTS;
  return {
    enabled: o.enabled === undefined ? d.enabled : !!o.enabled,
    coverage: clamp01(finite(o.coverage, d.coverage)),
    high: clamp01(finite(o.high, d.high)),
    low: clamp01(finite(o.low, d.low)),
    storm: clamp01(finite(o.storm, d.storm)),
    windDirection: ((finite(o.windDirection, d.windDirection) % 360) + 360) % 360,
    windSpeed: clamp(finite(o.windSpeed, d.windSpeed), 0, 30),
    seed: Math.round(clamp(finite(o.seed, d.seed), -2147483648, 2147483647)),
    baseHeight: clamp(finite(o.baseHeight, d.baseHeight), 5, 5000),
    thickness: clamp(finite(o.thickness, d.thickness), 1, 1000),
    size: clamp(finite(o.size, d.size), 50, 20000),
    shadowStrength: clamp01(finite(o.shadowStrength, d.shadowStrength)),
    quality: CLOUD_QUALITIES.includes(o.quality) ? o.quality : d.quality,
    groundY: clamp(finite(o.groundY, d.groundY), -1000, 1000),
  };
}

// --- 手続きノイズ（seed 固定・タイル可能） ---
function hash2(ix, iy, seed) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function valueNoise(x, y, period, seed) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const wrap = (a, b) => hash2(((a % period) + period) % period, ((b % period) + period) % period, seed);
  const v00 = wrap(ix, iy), v10 = wrap(ix + 1, iy), v01 = wrap(ix, iy + 1), v11 = wrap(ix + 1, iy + 1);
  return v00 + (v10 - v00) * sx + (v01 - v00) * sy + (v00 - v10 - v01 + v11) * sx * sy;
}
/** FBM ノイズ 0..1（純粋関数）。period でタイル可能。 */
export function cloudNoise(x, y, { seed = 7, octaves = 5, period = 8 } = {}) {
  let amp = 0.5, sum = 0, norm = 0, freq = 1;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise(x * freq, y * freq, period * freq, seed + i * 101);
    norm += amp; amp *= 0.5; freq *= 2;
  }
  return clamp01(sum / norm);
}

/**
 * 雲レイヤーのアルファテクスチャ用 RGBA データを生成する（純粋関数）。
 * kind: 'high'（薄く広がる筋状）/ 'low'（塊）/ 'storm'（厚く密）。
 * coverage 0..1 が大きいほど雲の面積が増える（しきい値方式）。
 * 返り値 { data: Uint8Array, width, height, alphaMean }（alphaMean は平均アルファ 0..1）。
 */
export function generateCloudTextureData({ size = 256, seed = 7, kind = 'low', coverage = 0.45 } = {}) {
  const n = Math.round(clamp(finite(size, 256), 16, 1024));
  const cov = clamp01(finite(coverage, 0.45));
  const data = new Uint8Array(n * n * 4);
  const period = kind === 'high' ? 4 : kind === 'storm' ? 6 : 8;
  const stretch = kind === 'high' ? 0.35 : 1; // 高い雲は横に伸ばして筋状に
  const softness = kind === 'high' ? 0.35 : kind === 'storm' ? 0.18 : 0.24;
  // coverage 0 で全面透明、1 でほぼ全面。ノイズ分布に合わせしきい値を写像。
  const threshold = 0.92 - cov * 0.78;
  let alphaSum = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const u = (x / n) * period, v = (y / n) * period * stretch;
    const fbm = cloudNoise(u, v, { seed, octaves: 5, period });
    const detail = cloudNoise(u * 3, v * 3, { seed: seed + 977, octaves: 3, period: period * 3 });
    const density = clamp01(fbm * 0.78 + detail * 0.34);
    let a = smoothstep(threshold, threshold + softness, density);
    if (kind === 'high') a *= 0.55;          // 高い雲は薄い
    if (kind === 'storm') a = Math.min(1, a * 1.25); // 雨雲は厚い
    const i = (y * n + x) * 4;
    data[i] = 255; data[i + 1] = 255; data[i + 2] = 255;
    data[i + 3] = Math.round(clamp01(a) * 255);
    alphaSum += a;
  }
  return { data, width: n, height: n, alphaMean: alphaSum / (n * n) };
}

/** 太陽方向から雲の色を決める純粋関数。夕方は橙〜桃、曇り（storm多め）は灰色寄り。 */
export function cloudColor(sunDirection, { storm = 0, kind = 'low' } = {}) {
  const c = atmosphereColors(sunDirection, { enabled: true });
  const day = kind === 'storm' ? [0.42, 0.44, 0.48] : kind === 'high' ? [0.98, 0.99, 1] : [0.96, 0.97, 0.99];
  const dusk = [1, 0.62, 0.45];        // 橙〜桃
  const antiDusk = [0.45, 0.5, 0.62];  // 青灰
  let col = lerp3(day, lerp3(dusk, antiDusk, 0.35), c.twilight * 0.85);
  col = lerp3([0.05, 0.06, 0.1], col, Math.max(c.daylight, c.twilight * 0.85));
  const grey = clamp01(finite(storm, 0)) * 0.55; // 雨雲が多いほど全体に灰色で柔らかく
  const lum = col[0] * 0.3 + col[1] * 0.59 + col[2] * 0.11;
  col = lerp3(col, [lum, lum, lum], grey);
  return [clamp01(col[0]), clamp01(col[1]), clamp01(col[2])];
}

const KINDS = [
  { kind: 'high', heightMul: 1.9, opacity: 0.8, speedMul: 1.4, uvScale: 1.6 },
  { kind: 'low', heightMul: 1.0, opacity: 0.95, speedMul: 1.0, uvScale: 1.0 },
  { kind: 'storm', heightMul: 0.72, opacity: 1.0, speedMul: 0.8, uvScale: 0.8 },
];

/**
 * 雲システム。高い雲・低い雲・雨雲の3種を独立量 0..1 で重ねる水平レイヤー。
 * 既定 OFF（enabled:false）で既存シーンに影響しない。
 * update(dt, camera, sunDirection) で風による流れ・カメラ追従・夕方色を更新。
 */
export class CloudSystem {
  constructor(scene, opts = {}) {
    this.scene = scene || null;
    this.options = normalizeCloudOptions(opts);
    this.sunDirection = [0, 1, 0];
    this._offset = [0, 0]; // 風で流れた累積距離 (m)
    this._time = 0;
    this.group = new Group('CloudSystem');
    this._layers = []; // {kind, mesh, material, texture, uvScale, speedMul, heightMul, baseOpacity}
    this._shadow = null;
    if (this.scene) this.scene.add(this.group);
    this._build();
    this._applyVisibility();
  }

  _build() {
    this._clearLayers();
    const o = this.options;
    const texSize = QUALITY_TEX[o.quality];
    const perKind = QUALITY_LAYERS[o.quality];
    for (const def of KINDS) {
      const amount = o[def.kind];
      for (let i = 0; i < perKind; i++) {
        const gen = generateCloudTextureData({
          size: texSize, seed: o.seed + i * 131 + def.kind.length * 17,
          kind: def.kind, coverage: o.coverage,
        });
        const texture = new Texture({ data: gen.data, width: gen.width, height: gen.height },
          { name: 'cloud-' + def.kind, wrapS: 'repeat', wrapT: 'repeat', flipY: false });
        const material = new Material({
          color: 0xffffff, map: texture, transparent: true, opacity: 0,
          unlit: true, depthWrite: false, doubleSided: true, name: 'cloud-' + def.kind,
        });
        const mesh = new Mesh(Geometry.plane(o.size, o.size), material,
          { name: 'Cloud-' + def.kind + '-' + i, frustumCulled: false, renderOrder: -9000 + i });
        mesh.skipFog = true;
        // UV を拡大してタイルを細かくする（流れは UV オフセットで表現するため
        // ジオメトリ UV 自体をスケールしておく）。
        const uv = mesh.geometry.uvs;
        const s = def.uvScale * (1 + i * 0.37);
        for (let k = 0; k < uv.length; k++) uv[k] *= s;
        mesh.geometry.needsUpdate({ bounds: false });
        this.group.add(mesh);
        this._layers.push({
          ...def, index: i, mesh, material, texture,
          baseOpacity: def.opacity * amount / Math.sqrt(perKind),
        });
      }
    }
    // 雲の影の代替: 地面の暗がり平面（雲と同じノイズを黒で薄く敷く）。
    const shadowGen = generateCloudTextureData({
      size: texSize, seed: o.seed + 'low'.length * 17, kind: 'low', coverage: o.coverage,
    });
    const shadowTex = new Texture({ data: shadowGen.data, width: shadowGen.width, height: shadowGen.height },
      { name: 'cloud-shadow', wrapS: 'repeat', wrapT: 'repeat', flipY: false });
    const shadowMat = new Material({
      color: 0x000000, map: shadowTex, transparent: true, opacity: 0,
      unlit: true, depthWrite: false, doubleSided: true, name: 'cloud-shadow',
    });
    this._shadow = new Mesh(Geometry.plane(o.size, o.size), shadowMat,
      { name: 'CloudShadow', frustumCulled: false, renderOrder: 1 });
    this._shadow.skipFog = true;
    this.group.add(this._shadow);
    this._layout();
    this._applyColor();
  }

  _clearLayers() {
    for (const l of this._layers) { l.mesh.removeFromParent(); l.mesh.disposeResources(); }
    this._layers = [];
    if (this._shadow) { this._shadow.removeFromParent(); this._shadow.disposeResources(); this._shadow = null; }
  }

  _layout() {
    const o = this.options;
    for (const l of this._layers) {
      const y = o.baseHeight * l.heightMul + (l.index - (QUALITY_LAYERS[o.quality] - 1) / 2) * (o.thickness / 2);
      l.mesh.setPosition(0, y, 0);
      l.mesh.visible = o.enabled && o[l.kind] > 0 && o.coverage > 0;
      l.material.opacity = clamp01(l.baseOpacity * (0.25 + 0.75 * o.coverage));
    }
    if (this._shadow) {
      this._shadow.setPosition(0, o.groundY + 0.05, 0);
      this._shadow.visible = o.enabled && o.shadowStrength > 0 && o.coverage > 0;
      this._shadow.material.opacity = clamp01(o.shadowStrength * o.coverage * 0.55);
    }
  }

  _applyVisibility() { this.group.visible = this.options.enabled; this._layout(); }

  _applyColor() {
    for (const l of this._layers) {
      const c = cloudColor(this.sunDirection, { storm: this.options.storm, kind: l.kind });
      l.material.color = c;
    }
  }

  /** 設定を部分更新する。seed/coverage/quality/size 変更時はテクスチャを作り直す。 */
  setOptions(opts = {}) {
    const prev = this.options;
    this.options = normalizeCloudOptions({ ...prev, ...opts });
    const o = this.options;
    if (o.seed !== prev.seed || o.coverage !== prev.coverage || o.quality !== prev.quality || o.size !== prev.size) {
      this._build();
    } else {
      // 量だけの変更は不透明度へ即反映（再生成なし）。
      for (const l of this._layers) {
        l.baseOpacity = l.opacity * o[l.kind] / Math.sqrt(QUALITY_LAYERS[o.quality]);
      }
      this._layout();
    }
    this._applyVisibility();
    this._applyColor();
    return this;
  }

  setSunDirection(x, y, z) {
    const v = Array.isArray(x) ? x : [x, y, z];
    const l = Math.hypot(finite(v[0], 0), finite(v[1], 1), finite(v[2], 0)) || 1;
    this.sunDirection = [finite(v[0], 0) / l, finite(v[1], 1) / l, finite(v[2], 0) / l];
    this._applyColor();
    return this;
  }

  /**
   * dt 秒進める。camera があればレイヤーをカメラ XZ に追従させ、
   * sunDirection（配列）があれば夕方色へ反映する（読むだけ）。
   * 風速 0 で流れは止まる。
   */
  update(dt, camera = null, sunDirection = null) {
    const step = clamp(finite(dt, 0), 0, 10);
    this._time += step;
    const o = this.options;
    if (sunDirection) this.setSunDirection(sunDirection);
    const rad = (o.windDirection * Math.PI) / 180;
    this._offset[0] += Math.cos(rad) * o.windSpeed * step;
    this._offset[1] += Math.sin(rad) * o.windSpeed * step;
    let cx = 0, cz = 0;
    if (camera && typeof camera.getWorldPosition === 'function') {
      const p = camera.getWorldPosition();
      cx = p[0]; cz = p[2];
    }
    // 流れは UV オフセットで表現する。平面ジオメトリの UV を書き換える代わりに
    // メッシュ位置をタイル周期で巻き戻す方式だと継ぎ目が出るため、
    // ここでは UV を直接ずらす（頂点4つのみで安い）。
    for (const l of this._layers) {
      l.mesh.setPosition(cx, l.mesh.position[1], cz);
      const uv = l.mesh.geometry.uvs;
      const s = l.uvScale * (1 + l.index * 0.37);
      const ou = ((this._offset[0] * l.speedMul) / o.size) * s;
      const ov = ((this._offset[1] * l.speedMul) / o.size) * s;
      // plane UV 原形: (0,1)(1,1)(0,0)(1,0) の順（Geometry.plane 準拠で再計算）
      const base = [[0, 1], [1, 1], [0, 0], [1, 0]];
      for (let i = 0; i < 4 && i * 2 + 1 < uv.length; i++) {
        uv[i * 2] = base[i][0] * s - ou;
        uv[i * 2 + 1] = base[i][1] * s - ov;
      }
      l.mesh.geometry.needsUpdate({ bounds: false });
    }
    if (this._shadow) {
      this._shadow.setPosition(cx, o.groundY + 0.05, cz);
      const uv = this._shadow.geometry.uvs;
      const ou = this._offset[0] / o.size, ov = this._offset[1] / o.size;
      const base = [[0, 1], [1, 1], [0, 0], [1, 0]];
      for (let i = 0; i < 4 && i * 2 + 1 < uv.length; i++) {
        uv[i * 2] = base[i][0] - ou;
        uv[i * 2 + 1] = base[i][1] - ov;
      }
      this._shadow.geometry.needsUpdate({ bounds: false });
    }
    return this;
  }

  serialize() { return { version: 1, options: { ...this.options }, offset: this._offset.slice() }; }

  restore(s) {
    if (!s || typeof s !== 'object') throw new TypeError('Invalid cloud save');
    // 旧セーブ（options 無し）は既定（OFF）として開ける。
    this.setOptions(s.options && typeof s.options === 'object' ? s.options : { enabled: false });
    if (Array.isArray(s.offset)) this._offset = [finite(s.offset[0], 0), finite(s.offset[1], 0)];
    return this;
  }

  dispose() {
    this._clearLayers();
    this.group.removeFromParent();
  }
}
