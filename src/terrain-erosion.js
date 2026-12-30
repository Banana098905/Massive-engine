/*
 * 地形の本物化（2026-12-30）: 水力浸食・熱浸食・流量/湿り・材質レイヤー自動塗り分け。
 *
 * ここは高さ場（Float32/64Array、width×height 頂点、行優先 j*width+i）に対する
 * 純粋計算だけ。描画は既存の頂点色経路（TerrainChunkData.colors / Geometry.colors）
 * を使う。レイヤー色は R11 材質プリセット（stone/sand/snow/soil）の baseColor を
 * 参照し、detail:'preset' では sampleMaterialPreset のアルベドを頂点ごとに混ぜる。
 * ただし頂点色ブレンドなので、ピクセル単位の材質マップ（法線・粗さのレイヤー合成）
 * ではない。その制限は TERRAIN_EROSION_STATUS に明記する（偽装しない）。
 *
 * 既定 OFF / 従来互換:
 * - erodeHeightfield は iterations=0 かつ thermalIterations=0 で入力と同一の値を返す。
 * - TerrainGenerator 側も options.erosion / options.terrainPaint を指定しない限り
 *   従来の _shade のまま（world/terrain.js 参照）。
 *
 * 浸食モデル（原理）:
 * - 水力浸食は雨滴（droplet）モデル。雨滴が勾配を下り、運搬容量
 *   capacity = max(-dh, minSlope) * speed * water * capacityFactor を超えた土砂を
 *   堆積し、足りなければ地面を削る。削り/堆積は双線形の4頂点へ配分する。
 *   seed 決定的（mulberry32）。雨滴が場外へ出た土砂だけが系外へ出る（stats.exported）。
 *   寿命切れの雨滴は残りの土砂をその場へ堆積するので、土砂総量は
 *   「総高さ変化 = -exported」まで保存される（浮動小数誤差を除く）。
 * - 熱浸食（thermal / talus）は安息角モデル。隣接頂点の高低差が
 *   talusHeight = tan(安息角) * cellSize を超えた分だけ、高い側から低い側へ
 *   土砂を移す（Jacobi 更新で総量は厳密に保存）。繰り返すと斜面は安息角へ寄る。
 * - 流量は D8（最急降下の1方向）で上流面積を集計し、湿りは
 *   log(1+流量) の正規化 + 窪み（下り先が無いセル）のボーナス + 海面近さで作る。
 *
 * 正直な制限（PARTIAL）:
 * - チャンク単位で適用すると境界で隣チャンクと高さがずれる（継ぎ目）。単一の
 *   高さ場（島・1枚地形）向け。ストリーミング地形への継ぎ目なし統合は未実装。
 * - 雨滴モデルは格子解像度依存で、実河川の水理計算ではない。
 * - 実描画・実GPU・スマホ実機は未確認。
 */
import { mulberry32, seedToInt } from './world/noise.js';
import { MATERIAL_PRESETS, sampleMaterialPreset } from './material-presets.js';

export const TERRAIN_EROSION_STATUS = Object.freeze({
  implementation: 'PARTIAL',
  verified: 'NOT VERIFIED',
  note: '雨滴水力浸食+安息角熱浸食+D8流量湿り+頂点色レイヤーブレンド（R11プリセット色/詳細サンプル接続）。ピクセル単位の材質レイヤー合成ではない。チャンク境界の継ぎ目対策なし（単一高さ場向け）。実描画・実GPU・スマホ実機は未確認。'
});

/** レイヤー順は world/terrain.js の MATERIALS と同じ [grass, rock, sand, snow, dirt]。 */
export const TERRAIN_LAYER_NAMES = Object.freeze(['grass', 'rock', 'sand', 'snow', 'dirt']);
/** 各レイヤーの色の出所。grass はプリセットが無いので地形基準色、それ以外は R11。 */
export const TERRAIN_LAYER_PRESETS = Object.freeze({
  grass: null, rock: 'stone', sand: 'sand', snow: 'snow', dirt: 'soil'
});
export const TERRAIN_LAYER_COLORS = Object.freeze([
  Object.freeze([0.27, 0.46, 0.16]),
  MATERIAL_PRESETS.stone.baseColor,
  MATERIAL_PRESETS.sand.baseColor,
  MATERIAL_PRESETS.snow.baseColor,
  MATERIAL_PRESETS.soil.baseColor
]);

export const DEFAULT_EROSION_SETTINGS = Object.freeze({
  iterations: 0,          // 水力浸食のパス数。0 = OFF（従来同一）
  dropletsPerPass: 0,     // 0 = 自動（頂点数の 1/4）
  strength: 1,            // 削り・堆積の強さ倍率
  amountScale: 0.05,      // 1歩の土砂移動量の尺度（メートル高さ場向けの既定）
  depositRate: 0.3,       // 容量超過分の堆積割合
  erodeRate: 0.3,         // 容量不足分の削り割合
  capacityFactor: 4,      // 運搬容量の係数
  minSlope: 0.01,         // 容量計算の下限勾配
  inertia: 0.05,          // 雨滴の慣性（0=勾配どおり、1=直進）
  gravity: 4,             // 加速の係数
  evaporation: 0.01,      // 雨滴の蒸発率/歩
  dropletLifetime: 30,    // 雨滴の最大歩数
  thermalIterations: 0,   // 熱浸食の反復数。0 = OFF
  talusAngleDeg: 35,      // 安息角（度）
  thermalRate: 0.5,       // 超過分の移動割合
  seed: 'massive-erosion'
});

const finiteOr = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const clamp01 = v => clamp(v, 0, 1);
const smoothstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

export function normalizeErosionSettings(opts = {}) {
  const o = opts || {}, d = DEFAULT_EROSION_SETTINGS;
  return {
    iterations: Math.max(0, Math.min(10000, Math.floor(finiteOr(o.iterations, d.iterations)))),
    dropletsPerPass: Math.max(0, Math.min(1000000, Math.floor(finiteOr(o.dropletsPerPass, d.dropletsPerPass)))),
    strength: clamp(finiteOr(o.strength, d.strength), 0, 10),
    amountScale: clamp(finiteOr(o.amountScale, d.amountScale), 0, 10),
    depositRate: clamp01(finiteOr(o.depositRate, d.depositRate)),
    erodeRate: clamp01(finiteOr(o.erodeRate, d.erodeRate)),
    capacityFactor: clamp(finiteOr(o.capacityFactor, d.capacityFactor), 0, 100),
    minSlope: clamp(finiteOr(o.minSlope, d.minSlope), 0, 1),
    inertia: clamp01(finiteOr(o.inertia, d.inertia)),
    gravity: clamp(finiteOr(o.gravity, d.gravity), 0, 100),
    evaporation: clamp01(finiteOr(o.evaporation, d.evaporation)),
    dropletLifetime: Math.max(1, Math.min(1000, Math.floor(finiteOr(o.dropletLifetime, d.dropletLifetime)))),
    thermalIterations: Math.max(0, Math.min(10000, Math.floor(finiteOr(o.thermalIterations, d.thermalIterations)))),
    talusAngleDeg: clamp(finiteOr(o.talusAngleDeg, d.talusAngleDeg), 1, 89),
    thermalRate: clamp01(finiteOr(o.thermalRate, d.thermalRate)),
    seed: o.seed === undefined ? d.seed : o.seed
  };
}

function checkField(heights, width, height) {
  if (!heights || heights.length !== width * height)
    throw new RangeError(`terrain-erosion: heights の長さが width*height (${width * height}) と一致しません。`);
  if (!(width >= 2 && height >= 2)) throw new RangeError('terrain-erosion: width/height は 2 以上が必要です。');
}

/** 双線形の高さと勾配（格子座標 x:0..width-1, z:0..height-1）。範囲外は端へクランプ。 */
export function sampleHeightfieldBilinear(heights, width, height, x, z) {
  const cx = clamp(x, 0, width - 1.001), cz = clamp(z, 0, height - 1.001);
  const i = Math.floor(cx), j = Math.floor(cz), fx = cx - i, fz = cz - j;
  const k = j * width + i;
  const h00 = heights[k], h10 = heights[k + 1], h01 = heights[k + width], h11 = heights[k + width + 1];
  return {
    height: h00 * (1 - fx) * (1 - fz) + h10 * fx * (1 - fz) + h01 * (1 - fx) * fz + h11 * fx * fz,
    gradX: (h10 - h00) * (1 - fz) + (h11 - h01) * fz,
    gradZ: (h01 - h00) * (1 - fx) + (h11 - h10) * fx,
    i, j, fx, fz
  };
}

/** 双線形の4頂点へ amount を配分して加算する（合計は amount と一致）。 */
function depositBilinear(heights, width, i, j, fx, fz, amount) {
  const k = j * width + i;
  heights[k] += amount * (1 - fx) * (1 - fz);
  heights[k + 1] += amount * fx * (1 - fz);
  heights[k + width] += amount * (1 - fx) * fz;
  heights[k + width + 1] += amount * fx * fz;
}

/**
 * 水力浸食1パス（雨滴 droplets 個）。heights を直接書き換える。
 * 返り値 stats: { eroded, deposited, exported }（高さの総和の単位）。
 * eroded = deposited + exported が保存則（寿命切れ分はその場へ堆積済み）。
 */
export function hydraulicErosionStep(heights, width, height, opts = {}) {
  checkField(heights, width, height);
  const s = normalizeErosionSettings(opts);
  const droplets = s.dropletsPerPass > 0 ? s.dropletsPerPass : Math.max(1, Math.floor(width * height / 4));
  const rnd = mulberry32(seedToInt(s.seed) ^ Math.imul((opts.pass | 0) + 1, 0x9e3779b1));
  const stats = { eroded: 0, deposited: 0, exported: 0, droplets };
  if (s.strength <= 0) return stats;
  for (let n = 0; n < droplets; n++) {
    let x = rnd() * (width - 1), z = rnd() * (height - 1);
    let dirX = 0, dirZ = 0, speed = 0, water = 1, sediment = 0;
    for (let step = 0; step < s.dropletLifetime; step++) {
      const cur = sampleHeightfieldBilinear(heights, width, height, x, z);
      dirX = dirX * s.inertia - cur.gradX * (1 - s.inertia);
      dirZ = dirZ * s.inertia - cur.gradZ * (1 - s.inertia);
      const dl = Math.hypot(dirX, dirZ);
      if (dl < 1e-9) break; // 窪みの底。残りは下で堆積する
      dirX /= dl; dirZ /= dl;
      x += dirX; z += dirZ;
      if (x < 0 || x >= width - 1 || z < 0 || z >= height - 1) {
        stats.exported += sediment; sediment = 0; break;
      }
      const next = sampleHeightfieldBilinear(heights, width, height, x, z);
      const dh = next.height - cur.height;
      const capacity = Math.max(-dh, s.minSlope) * speed * water * s.capacityFactor * s.strength * s.amountScale;
      if (sediment > capacity || dh > 0) {
        // 上り or 容量超過: 堆積（上り分を超えて盛らない）
        const amount = Math.min(sediment, (dh > 0 ? Math.min(dh, sediment) : (sediment - capacity) * s.depositRate) * Math.min(1, s.strength));
        if (amount > 0) {
          sediment -= amount;
          depositBilinear(heights, width, cur.i, cur.j, cur.fx, cur.fz, amount);
          stats.deposited += amount;
        }
      } else {
        const amount = Math.min((capacity - sediment) * s.erodeRate, -dh * s.amountScale) * Math.min(1, s.strength);
        if (amount > 0) {
          sediment += amount;
          depositBilinear(heights, width, cur.i, cur.j, cur.fx, cur.fz, -amount);
          stats.eroded += amount;
        }
      }
      speed = Math.sqrt(Math.max(0, speed * speed + (-dh) * s.gravity));
      water *= 1 - s.evaporation;
      if (water < 1e-4) break;
    }
    if (sediment > 0 && x >= 0 && x < width - 1 && z >= 0 && z < height - 1) {
      const at = sampleHeightfieldBilinear(heights, width, height, x, z);
      depositBilinear(heights, width, at.i, at.j, at.fx, at.fz, sediment);
      stats.deposited += sediment;
    } else if (sediment > 0) {
      stats.exported += sediment;
    }
  }
  return stats;
}

/** 安息角（度）とセル寸法から、隣接頂点間で許される高低差。 */
export function talusHeightForAngle(angleDeg, cellSize = 1) {
  return Math.tan(clamp(finiteOr(angleDeg, 35), 0, 89.9) * Math.PI / 180) * Math.max(0, finiteOr(cellSize, 1));
}

/** 高さ場の最大斜度（隣接高低差 / cellSize の最大値 = tan(最大斜面角)）。 */
export function maxSlopeTan(heights, width, height, cellSize = 1) {
  checkField(heights, width, height);
  let m = 0;
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
    const k = j * width + i;
    if (i + 1 < width) m = Math.max(m, Math.abs(heights[k + 1] - heights[k]));
    if (j + 1 < height) m = Math.max(m, Math.abs(heights[k + width] - heights[k]));
  }
  return m / Math.max(1e-9, cellSize);
}

/**
 * 熱浸食1反復（安息角）。heights を直接書き換え、移動総量を返す。
 * Jacobi 更新（全ペアの移動量を先に集計してから適用）なので総量は保存される。
 */
export function thermalErosionStep(heights, width, height, opts = {}) {
  checkField(heights, width, height);
  const s = normalizeErosionSettings(opts);
  const cellSize = Math.max(1e-9, finiteOr(opts.cellSize, 1));
  const talus = talusHeightForAngle(s.talusAngleDeg, cellSize);
  const delta = new Float64Array(width * height);
  let moved = 0;
  const pair = (a, b) => {
    const dh = heights[a] - heights[b];
    const excess = Math.abs(dh) - talus;
    if (excess <= 0) return;
    const amount = excess * 0.5 * s.thermalRate;
    if (dh > 0) { delta[a] -= amount; delta[b] += amount; }
    else { delta[a] += amount; delta[b] -= amount; }
    moved += amount;
  };
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
    const k = j * width + i;
    if (i + 1 < width) pair(k, k + 1);
    if (j + 1 < height) pair(k, k + width);
  }
  for (let k = 0; k < heights.length; k++) heights[k] += delta[k];
  return moved;
}

/**
 * D8 流量集計。各セルの上流セル数+1 を返す（Float32Array）。
 * 高い順に処理し、最急降下の隣へ流量を渡す。同点は添字順で決定的。
 * 下り先が無いセル（窪み・平坦・端で最低）は pits に 1 が立つ。
 */
export function computeFlowAccumulation(heights, width, height) {
  checkField(heights, width, height);
  const n = width * height;
  const flow = new Float32Array(n).fill(1);
  const pits = new Uint8Array(n);
  const order = Array.from({ length: n }, (_, k) => k)
    .sort((a, b) => (heights[b] - heights[a]) || (a - b));
  const DIRS = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
  for (const k of order) {
    const i = k % width, j = (k / width) | 0;
    let best = -1, bestDrop = 0;
    for (const [di, dj, dist] of DIRS) {
      const ni = i + di, nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= width || nj >= height) continue;
      const nk = nj * width + ni;
      const drop = (heights[k] - heights[nk]) / dist;
      if (drop > bestDrop) { bestDrop = drop; best = nk; }
    }
    if (best < 0) pits[k] = 1;
    else flow[best] += flow[k];
  }
  return { flow, pits };
}

/**
 * 湿り 0..1。流量（log正規化）を主成分に、窪みボーナスと海面近さを足す。
 * opts: { seaLevel=0, flowWeight=0.75, pitBonus=0.35, shoreRange=6 }
 */
export function computeMoisture(heights, width, height, opts = {}) {
  checkField(heights, width, height);
  const { flow, pits } = computeFlowAccumulation(heights, width, height);
  const seaLevel = finiteOr(opts.seaLevel, 0);
  const flowWeight = clamp01(finiteOr(opts.flowWeight, 0.75));
  const pitBonus = clamp01(finiteOr(opts.pitBonus, 0.35));
  const shoreRange = Math.max(0.01, finiteOr(opts.shoreRange, 6));
  let maxLog = 0;
  const logs = new Float32Array(flow.length);
  for (let k = 0; k < flow.length; k++) { logs[k] = Math.log1p(flow[k]); if (logs[k] > maxLog) maxLog = logs[k]; }
  const moisture = new Float32Array(flow.length);
  for (let k = 0; k < flow.length; k++) {
    const flowPart = maxLog > 0 ? logs[k] / maxLog : 0;
    const shorePart = 1 - smoothstep(0, shoreRange, heights[k] - seaLevel);
    moisture[k] = clamp01(flowPart * flowWeight + (pits[k] ? pitBonus : 0) + shorePart * (1 - flowWeight));
  }
  return { moisture, flow, pits };
}

/** 高さ場の法線（中心差分、端は片側差分）。Float32Array(n*3)。 */
export function heightfieldNormals(heights, width, height, cellSize = 1) {
  checkField(heights, width, height);
  const out = new Float32Array(width * height * 3);
  const c = Math.max(1e-9, cellSize);
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
    const k = j * width + i;
    const il = Math.max(0, i - 1), ir = Math.min(width - 1, i + 1);
    const jd = Math.max(0, j - 1), ju = Math.min(height - 1, j + 1);
    const gx = (heights[j * width + ir] - heights[j * width + il]) / ((ir - il) * c);
    const gz = (heights[ju * width + i] - heights[jd * width + i]) / ((ju - jd) * c);
    const inv = 1 / Math.hypot(gx, 1, gz);
    out[k * 3] = -gx * inv; out[k * 3 + 1] = inv; out[k * 3 + 2] = -gz * inv;
  }
  return out;
}

export const DEFAULT_TERRAIN_PAINT = Object.freeze({
  seaLevel: 0,
  snowHeight: 38,       // 海面からの相対高さ。ここから雪が増える
  sandHeight: 2.5,      // 海面からの相対高さ。これ以下は砂が増える
  rockSlope: 0.55,      // 斜度 tan がこれを超えると岩が増える
  moistureWeight: 1     // 湿りが土・草の濃さへ効く強さ
});

/**
 * 1頂点ぶんのレイヤー重み [grass, rock, sand, snow, dirt]（合計1）。
 * 入力: height（絶対）, slopeTan（tan斜面角）, moisture 0..1,
 * normal [nx,ny,nz]（向き: 南向き nz>0 は乾きやすく雪が残りにくい近似）。
 */
export function terrainLayerWeights(input = {}, opts = {}) {
  const p = { ...DEFAULT_TERRAIN_PAINT, ...(opts || {}) };
  const rel = finiteOr(input.height, 0) - finiteOr(p.seaLevel, 0);
  const slope = Math.max(0, finiteOr(input.slopeTan, 0));
  const moisture = clamp01(finiteOr(input.moisture, 0));
  const nz = input.normal ? clamp(finiteOr(input.normal[2], 0), -1, 1) : 0;
  const dryness = clamp01(0.5 + nz * 0.5); // 南向きほど1（乾く）
  const flat = 1 - smoothstep(p.rockSlope * 0.55, p.rockSlope * 1.5, slope);
  let rock = smoothstep(p.rockSlope * 0.6, p.rockSlope * 1.6, slope);
  rock += smoothstep(p.snowHeight * 0.8, p.snowHeight * 1.6, rel) * 0.25 * (1 - flat);
  let sand = (1 - smoothstep(p.sandHeight, p.sandHeight + 3, rel)) * flat;
  sand += smoothstep(0.75, 0.95, moisture) * (1 - smoothstep(0, 2, rel)) * 0.5; // 水際の湿った砂
  let snow = smoothstep(p.snowHeight, p.snowHeight + 10, rel) * flat * (1 - dryness * 0.35);
  const wet = moisture * clamp01(finiteOr(p.moistureWeight, 1));
  let dirt = flat * (0.15 + wet * 0.85) * (1 - smoothstep(p.snowHeight * 0.7, p.snowHeight, rel));
  dirt *= 1 - sand;
  let grass = flat * (1 - wet * 0.45) * (0.55 + dryness * 0.45);
  grass *= (1 - sand) * (1 - snow);
  const w = [grass, Math.min(1, rock), sand, snow, dirt];
  let sum = 0; for (const v of w) sum += Math.max(0, v);
  if (!(sum > 0)) return [1, 0, 0, 0, 0];
  return w.map(v => Math.max(0, v) / sum);
}

/** 重み → 色。detail:'preset' で R11 アルベドを (u,v) でサンプルして混ぜる。 */
export function terrainLayerColor(weights, opts = {}) {
  const out = [0, 0, 0];
  const detail = opts.detail === 'preset';
  for (let k = 0; k < 5; k++) {
    const w = weights[k] || 0;
    if (w <= 0) continue;
    let c = TERRAIN_LAYER_COLORS[k];
    if (detail && TERRAIN_LAYER_PRESETS[TERRAIN_LAYER_NAMES[k]]) {
      c = sampleMaterialPreset(TERRAIN_LAYER_PRESETS[TERRAIN_LAYER_NAMES[k]],
        finiteOr(opts.u, 0), finiteOr(opts.v, 0), { seed: opts.seed }).albedo;
    }
    out[0] += c[0] * w; out[1] += c[1] * w; out[2] += c[2] * w;
  }
  // 湿った土は暗くなる近似（重み側でなく色側の出口）
  const wet = clamp01(finiteOr(opts.moisture, 0)) * (weights[4] || 0);
  const f = 1 - wet * 0.35;
  return [clamp01(out[0] * f), clamp01(out[1] * f), clamp01(out[2] * f)];
}

/**
 * 高さ場全体を自動塗り分けする。
 * 返り値: { colors:Float32Array(n*3), materials:Uint8Array（最大重みレイヤー）,
 *           weights:Float32Array(n*5), moisture, flow, normals }
 * opts.moisture を渡せば再計算しない。detail/uvScale は terrainLayerColor へ。
 */
export function paintHeightfield(heights, width, height, opts = {}) {
  checkField(heights, width, height);
  const cellSize = Math.max(1e-9, finiteOr(opts.cellSize, 1));
  const normals = heightfieldNormals(heights, width, height, cellSize);
  const moist = opts.moisture
    ? { moisture: opts.moisture, flow: opts.flow || null }
    : computeMoisture(heights, width, height, opts);
  const n = width * height;
  const colors = new Float32Array(n * 3);
  const materials = new Uint8Array(n);
  const weights = new Float32Array(n * 5);
  const uvScale = finiteOr(opts.uvScale, 0.08);
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
    const k = j * width + i;
    const nx = normals[k * 3], ny = normals[k * 3 + 1], nz = normals[k * 3 + 2];
    const slopeTan = ny > 1e-6 ? Math.hypot(nx, nz) / ny : 1e6;
    const w = terrainLayerWeights(
      { height: heights[k], slopeTan, moisture: moist.moisture[k], normal: [nx, ny, nz] }, opts);
    weights.set(w, k * 5);
    let best = 0; for (let m = 1; m < 5; m++) if (w[m] > w[best]) best = m;
    materials[k] = best;
    const c = terrainLayerColor(w, {
      detail: opts.detail, seed: opts.seed, moisture: moist.moisture[k],
      u: i * cellSize * uvScale, v: j * cellSize * uvScale
    });
    colors[k * 3] = c[0]; colors[k * 3 + 1] = c[1]; colors[k * 3 + 2] = c[2];
  }
  return { colors, materials, weights, moisture: moist.moisture, flow: moist.flow, normals };
}

/**
 * 浸食をまとめて適用する入口。
 * opts: normalizeErosionSettings の項目 + { cellSize, inPlace=false, seaLevel }
 * 返り値: { heights, moisture, flow, stats:{eroded,deposited,exported,thermalMoved} }
 * iterations=0 かつ thermalIterations=0 では入力と同一の値（inPlace でなければ複製）。
 */
export function erodeHeightfield(heights, width, height, opts = {}) {
  checkField(heights, width, height);
  const s = normalizeErosionSettings(opts);
  const out = opts.inPlace ? heights : Float64Array.from(heights);
  const stats = { eroded: 0, deposited: 0, exported: 0, thermalMoved: 0 };
  for (let pass = 0; pass < s.iterations; pass++) {
    const st = hydraulicErosionStep(out, width, height, { ...s, pass });
    stats.eroded += st.eroded; stats.deposited += st.deposited; stats.exported += st.exported;
  }
  for (let pass = 0; pass < s.thermalIterations; pass++) {
    stats.thermalMoved += thermalErosionStep(out, width, height,
      { ...s, cellSize: finiteOr(opts.cellSize, 1) });
  }
  const { moisture, flow } = computeMoisture(out, width, height, opts);
  return { heights: out, moisture, flow, stats, settings: s };
}
