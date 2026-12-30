/*
 * 植物の風と生え方（2026-12-30）: 決定的な植生配置 + 頂点シェーダ風揺れのCPU参照式。
 *
 * 配置（scatterVegetation）:
 * - seed 決定的。候補点を乱数で出し、最小間隔（Poisson風: 空間ハッシュで
 *   近すぎる候補を棄却）と立地条件（高さ=森林限界/水際、斜度、湿り）でふるう。
 * - 密度は「1m²あたりの期待本数」。候補の受理確率を湿りで重み付けするので、
 *   湿った谷に濃く、乾いた尾根に薄く生える。
 *
 * 風（windDisplacement / shaders.js の WIND フラグ）:
 * - 幹は根元固定で高さの2乗に比例して曲がる（根元変位は厳密に0）。
 * - 葉/房は uv.x = 葉ウェイト（0=幹, 1=葉）で位相の違う細かい揺れが乗る。
 * - 突風（gust）は低周波のうねりで全体の強さを変調する。
 * - インスタンスごとの位相は InstancedMesh の phase（colors.w）を使う。
 *   非インスタンスはモデル原点のハッシュで位相を作る。
 * - windStrength=0（既定）では WIND フラグが立たず従来シェーダと完全同一。
 * - CPU式とGLSLは同じ式・同じ定数。変えるときは両方を同時に変えること。
 *
 * 材質への付け方:
 *   const mat = new Material({ vertexColors:true, ...vegetationMaterialOptions({windStrength:0.4}) });
 *   applyWindToMaterial(mat, { windStrength: 0.8, windGust: 0.6 }); // スライダー等
 * Material の wind* フィールドは normalizeWindSettings で正規化される。
 *
 * 正直な制限（PARTIAL）:
 * - 風は頂点変位のみ。法線は再計算しない（揺れても陰影は元の向きのまま）。
 * - 影（深度パス）も同じ変位で描くので影は揺れるが、速度バッファには
 *   風の動きは入らない（TAA/モーションブラーは剛体移動のみ）。
 * - uv.x を葉ウェイトに使う約束なので、map を貼る材質では uv が競合する。
 * - 実描画・実GPU・スマホ実機は未確認。
 */
import { Geometry } from './geometry.js';
import { mulberry32, seedToInt } from './world/noise.js';
import { computeMoisture, heightfieldNormals } from './terrain-erosion.js';

export const VEGETATION_STATUS = Object.freeze({
  implementation: 'PARTIAL',
  verified: 'NOT VERIFIED',
  note: '決定的配置（最小間隔+高さ/斜度/湿り条件）+頂点シェーダ風揺れ（幹の曲がり+葉の位相差+突風、インスタンシング対応、影も変位）。法線再計算なし、速度バッファに風は入らない、uv.xは葉ウェイト約束。実描画・実GPU・スマホ実機は未確認。'
});

export const DEFAULT_WIND_SETTINGS = Object.freeze({
  windStrength: 0,        // 0 = OFF（従来同一）。基準高さでの最大変位の目安（m）
  windDirection: Object.freeze([1, 0]), // 風が吹く向き（xz、内部で正規化）
  windGust: 0,            // 突風の強さ 0..1
  windFrequency: 1.4,     // 揺れの速さ（rad/s 目安）
  windHeight: 6,          // 基準高さ（m）。この高さで曲がりが最大になる
  windLeafFlutter: 0.35   // 葉の細かい揺れの相対強さ
});

const finiteOr = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const clamp01 = v => clamp(v, 0, 1);

export function normalizeWindSettings(opts = {}) {
  const o = opts || {}, d = DEFAULT_WIND_SETTINGS;
  let dir = Array.isArray(o.windDirection) || ArrayBuffer.isView(o.windDirection)
    ? [finiteOr(o.windDirection[0], 1), finiteOr(o.windDirection[1], 0)] : [1, 0];
  const dl = Math.hypot(dir[0], dir[1]);
  dir = dl > 1e-9 ? [dir[0] / dl, dir[1] / dl] : [1, 0];
  return {
    windStrength: clamp(finiteOr(o.windStrength, d.windStrength), 0, 5),
    windDirection: dir,
    windGust: clamp01(finiteOr(o.windGust, d.windGust)),
    windFrequency: clamp(finiteOr(o.windFrequency, d.windFrequency), 0, 20),
    windHeight: clamp(finiteOr(o.windHeight, d.windHeight), 0.1, 200),
    windLeafFlutter: clamp(finiteOr(o.windLeafFlutter, d.windLeafFlutter), 0, 3)
  };
}

/** Material コンストラクタへ渡す風オプション（正規化済み）。 */
export function vegetationMaterialOptions(wind = {}) {
  return normalizeWindSettings(wind);
}

/** 既存 Material へ風設定を書き込む（スライダー連動用）。 */
export function applyWindToMaterial(material, wind = {}) {
  const s = normalizeWindSettings({ ...material, ...wind });
  material.windStrength = s.windStrength;
  material.windDirection = s.windDirection;
  material.windGust = s.windGust;
  material.windFrequency = s.windFrequency;
  material.windHeight = s.windHeight;
  material.windLeafFlutter = s.windLeafFlutter;
  return material;
}

/**
 * 風変位のCPU参照式（shaders.js WIND と同式）。
 * input: { position:[x,y,z]（ローカル、根元 y=0）, leafWeight 0..1,
 *          phase（ラジアン）, time（秒）, instanceScale=1 }
 * 返り値 [dx, dy, dz]。y=0 では厳密に [0,0,0]。windStrength=0 でも [0,0,0]。
 */
export function windDisplacement(input = {}, wind = {}) {
  const s = normalizeWindSettings(wind);
  if (s.windStrength <= 0) return [0, 0, 0];
  const p = input.position || [0, 0, 0];
  const x = finiteOr(p[0], 0), y = finiteOr(p[1], 0), z = finiteOr(p[2], 0);
  const leaf = clamp01(finiteOr(input.leafWeight, 0));
  const phase = finiteOr(input.phase, 0);
  const time = finiteOr(input.time, 0);
  const scale = Math.max(0, finiteOr(input.instanceScale, 1));
  const h01 = clamp01(y / s.windHeight);
  const bend = h01 * h01;
  const gustWave = 0.5 + 0.5 * Math.sin(time * 0.53 + phase * 0.7);
  const gust = 1 + s.windGust * (gustWave * gustWave * 1.6 - 0.4);
  const sway = Math.sin(time * s.windFrequency + phase + h01 * 1.7);
  const trunk = s.windStrength * bend * gust * (0.65 + 0.35 * sway);
  // 葉の細かい揺れ: 風向きと直交する成分 + 風向き成分、位相をずらす
  const flutterPhase = time * s.windFrequency * 3.1 + phase * 2.3 + y * 1.3 + x * 0.8 + z * 0.6;
  const flutter = s.windStrength * s.windLeafFlutter * leaf * bend * gust;
  const along = trunk + flutter * 0.6 * Math.sin(flutterPhase);
  const across = flutter * Math.cos(flutterPhase * 0.9);
  const dx = (s.windDirection[0] * along - s.windDirection[1] * across) * scale;
  const dz = (s.windDirection[1] * along + s.windDirection[0] * across) * scale;
  const dy = -0.08 * bend * s.windStrength * gust * scale;
  return [dx || 0, dy || 0, dz || 0]; // -0 を避ける（根元は厳密に [0,0,0]）
}

export const DEFAULT_SCATTER_SETTINGS = Object.freeze({
  seed: 'massive-vegetation',
  density: 0.02,        // 期待本数 / m²
  minSpacing: 2.2,      // 最小間隔（m）
  minHeight: 0.5,       // 水際: これより低い所には生えない（絶対高さ）
  maxHeight: 30,        // 森林限界: これより高い所には生えない
  maxSlopeTan: 0.7,     // 斜度上限（tan）
  moistureMin: 0,       // 湿り下限
  moistureMax: 1,       // 湿り上限
  moistureBias: 0.7,    // 湿りで濃さが変わる強さ 0..1
  scaleMin: 0.75,
  scaleMax: 1.45,
  maxCount: 20000
});

export function normalizeScatterSettings(opts = {}) {
  const o = opts || {}, d = DEFAULT_SCATTER_SETTINGS;
  return {
    seed: o.seed === undefined ? d.seed : o.seed,
    density: clamp(finiteOr(o.density, d.density), 0, 10),
    minSpacing: clamp(finiteOr(o.minSpacing, d.minSpacing), 0, 100),
    minHeight: finiteOr(o.minHeight, d.minHeight),
    maxHeight: finiteOr(o.maxHeight, d.maxHeight),
    maxSlopeTan: clamp(finiteOr(o.maxSlopeTan, d.maxSlopeTan), 0, 100),
    moistureMin: clamp01(finiteOr(o.moistureMin, d.moistureMin)),
    moistureMax: clamp01(finiteOr(o.moistureMax, d.moistureMax)),
    moistureBias: clamp01(finiteOr(o.moistureBias, d.moistureBias)),
    scaleMin: clamp(finiteOr(o.scaleMin, d.scaleMin), 0.01, 100),
    scaleMax: clamp(finiteOr(o.scaleMax, d.scaleMax), 0.01, 100),
    maxCount: Math.max(0, Math.min(1000000, Math.floor(finiteOr(o.maxCount, d.maxCount))))
  };
}

/**
 * 植生配置を生成する（決定的）。
 * opts: { width, depth, centerX=0, centerZ=0,
 *         sample(x,z) -> { height, slopeTan, moisture } 必須,
 *         ...normalizeScatterSettings の項目 }
 * 返り値: [{ x, y, z, scale, rotation, phase, moisture, slopeTan }]
 * 最小間隔は空間ハッシュで保証する（受理済み同士は minSpacing 以上離れる）。
 */
export function scatterVegetation(opts = {}) {
  const s = normalizeScatterSettings(opts);
  const width = Math.max(0, finiteOr(opts.width, 0));
  const depth = Math.max(0, finiteOr(opts.depth, 0));
  if (!(width > 0 && depth > 0) || typeof opts.sample !== 'function' || s.density <= 0 || s.maxCount <= 0)
    return [];
  const cx = finiteOr(opts.centerX, 0), cz = finiteOr(opts.centerZ, 0);
  const target = Math.min(s.maxCount, Math.round(s.density * width * depth));
  if (target <= 0) return [];
  const rnd = mulberry32(seedToInt(s.seed));
  const cell = Math.max(0.01, s.minSpacing);
  const grid = new Map();
  const key = (i, j) => i + ',' + j;
  const tooClose = (x, z) => {
    if (s.minSpacing <= 0) return false;
    const gi = Math.floor(x / cell), gj = Math.floor(z / cell);
    for (let j = gj - 1; j <= gj + 1; j++) for (let i = gi - 1; i <= gi + 1; i++) {
      const bucket = grid.get(key(i, j));
      if (!bucket) continue;
      for (const q of bucket) {
        const dx = q.x - x, dz = q.z - z;
        if (dx * dx + dz * dz < s.minSpacing * s.minSpacing) return true;
      }
    }
    return false;
  };
  const out = [];
  // 候補数は目標の倍率で打ち切る（条件が厳しくても無限ループしない）
  const maxAttempts = Math.min(2000000, target * 40 + 1000);
  for (let attempt = 0; attempt < maxAttempts && out.length < target; attempt++) {
    const x = cx + (rnd() - 0.5) * width;
    const z = cz + (rnd() - 0.5) * depth;
    const rAccept = rnd(), rScale = rnd(), rRot = rnd(), rPhase = rnd();
    const smp = opts.sample(x, z);
    if (!smp) continue;
    const height = finiteOr(smp.height, NaN);
    const slopeTan = Math.max(0, finiteOr(smp.slopeTan, 0));
    const moisture = clamp01(finiteOr(smp.moisture, 0.5));
    if (!Number.isFinite(height)) continue;
    if (height < s.minHeight || height > s.maxHeight) continue;   // 水際・森林限界
    if (slopeTan > s.maxSlopeTan) continue;
    if (moisture < s.moistureMin || moisture > s.moistureMax) continue;
    // 湿りで濃さを変える（moistureBias=0 で一様）
    const acceptP = 1 - s.moistureBias + s.moistureBias * (0.15 + 0.85 * moisture);
    if (rAccept > acceptP) continue;
    if (tooClose(x, z)) continue;
    const item = {
      x, y: height, z,
      scale: s.scaleMin + rScale * Math.max(0, s.scaleMax - s.scaleMin),
      rotation: rRot * Math.PI * 2,
      phase: rPhase * Math.PI * 2,
      moisture, slopeTan
    };
    out.push(item);
    const k = key(Math.floor(x / cell), Math.floor(z / cell));
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(item);
  }
  return out;
}

/**
 * 高さ場の上に配置する入口。湿りは computeMoisture で作る（opts.moisture で上書き可）。
 * 座標系: 高さ場の (0,0) 頂点を原点とし、x=i*cellSize, z=j*cellSize。
 * opts.originX/originZ で全体をずらせる。
 */
export function scatterVegetationOnHeightfield(heights, width, height, opts = {}) {
  const cellSize = Math.max(1e-9, finiteOr(opts.cellSize, 1));
  const normals = heightfieldNormals(heights, width, height, cellSize);
  const moisture = opts.moisture || computeMoisture(heights, width, height, opts).moisture;
  const ox = finiteOr(opts.originX, 0), oz = finiteOr(opts.originZ, 0);
  const sample = (x, z) => {
    const fi = clamp((x - ox) / cellSize, 0, width - 1.001);
    const fj = clamp((z - oz) / cellSize, 0, height - 1.001);
    const i = Math.floor(fi), j = Math.floor(fj), fx = fi - i, fz = fj - j;
    const k = j * width + i;
    const h = heights[k] * (1 - fx) * (1 - fz) + heights[k + 1] * fx * (1 - fz)
      + heights[k + width] * (1 - fx) * fz + heights[k + width + 1] * fx * fz;
    const ny = Math.max(1e-6, normals[k * 3 + 1]);
    const slopeTan = Math.hypot(normals[k * 3], normals[k * 3 + 2]) / ny;
    return { height: h, slopeTan, moisture: moisture[k] };
  };
  return scatterVegetation({
    ...opts,
    width: (width - 1) * cellSize,
    depth: (height - 1) * cellSize,
    centerX: ox + (width - 1) * cellSize / 2,
    centerZ: oz + (height - 1) * cellSize / 2,
    sample
  });
}

/**
 * 風揺れ対応の木ジオメトリ（幹+葉の房3段）。根元 y=0、高さ約 height。
 * uv.x = 葉ウェイト（幹0 / 葉1）、uv.y = 高さ割合。頂点色付き。
 * 幹は複数リングで作るので、頂点変位でなめらかに曲がる。
 */
export function makeVegetationGeometry(opts = {}) {
  const H = clamp(finiteOr(opts.height, 6), 0.5, 100);
  const trunkR = clamp(finiteOr(opts.trunkRadius, 0.22), 0.01, 5);
  const radial = Math.max(5, Math.min(24, Math.floor(finiteOr(opts.radialSegments, 8))));
  const trunkColor = opts.trunkColor || [0.36, 0.25, 0.15];
  const leafColor = opts.leafColor || [0.18, 0.42, 0.15];
  const leafColor2 = opts.leafColor2 || [0.24, 0.5, 0.18];
  const pos = [], col = [], uv = [], idx = [];
  // リング列（半径, y, 葉ウェイト, 色）から側面を作る
  const addFrustum = (rings, colorFn) => {
    const base = pos.length / 3;
    rings.forEach((ring, ri) => {
      for (let i = 0; i <= radial; i++) {
        const a = i / radial * Math.PI * 2;
        pos.push(Math.cos(a) * ring.r, ring.y, Math.sin(a) * ring.r);
        const c = colorFn(ri, i);
        col.push(c[0], c[1], c[2]);
        uv.push(ring.leaf, clamp01(ring.y / H));
      }
    });
    for (let ri = 0; ri < rings.length - 1; ri++) {
      for (let i = 0; i < radial; i++) {
        const a = base + ri * (radial + 1) + i, b = a + 1, c = a + radial + 1, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
  };
  const trunkH = H * 0.38;
  addFrustum([
    { r: trunkR * 1.35, y: 0, leaf: 0 },
    { r: trunkR, y: trunkH * 0.45, leaf: 0 },
    { r: trunkR * 0.72, y: trunkH * 0.8, leaf: 0 },
    { r: trunkR * 0.45, y: trunkH, leaf: 0 }
  ], () => trunkColor);
  // 葉の房: 下から3段の円錐（各段に中間リングを入れて曲がりをなめらかに）
  const tiers = [
    { y0: H * 0.3, y1: H * 0.62, r: H * 0.3, c: leafColor },
    { y0: H * 0.52, y1: H * 0.82, r: H * 0.24, c: leafColor2 },
    { y0: H * 0.72, y1: H, r: H * 0.16, c: leafColor }
  ];
  for (const t of tiers) {
    addFrustum([
      { r: t.r, y: t.y0, leaf: 1 },
      { r: t.r * 0.62, y: (t.y0 + t.y1) / 2, leaf: 1 },
      { r: 0.02, y: t.y1, leaf: 1 }
    ], (ri, i) => {
      const sh = 1 + ((i * 7919 + ri * 104729) % 13 - 6) * 0.014;
      return [t.c[0] * sh, t.c[1] * sh, t.c[2] * sh];
    });
  }
  const geo = new Geometry({
    name: opts.name || 'vegetation-tree',
    positions: Float32Array.from(pos),
    colors: Float32Array.from(col),
    uvs: Float32Array.from(uv),
    indices: Uint16Array.from(idx)
  });
  return geo;
}

/** 配置結果を InstancedMesh へ流し込む（行列・位相・色の濃淡）。 */
export function applyVegetationInstances(instancedMesh, placements) {
  instancedMesh.setCount(placements.length);
  const q = [0, 0, 0, 1];
  placements.forEach((p, i) => {
    const half = p.rotation / 2;
    q[0] = 0; q[1] = Math.sin(half); q[2] = 0; q[3] = Math.cos(half);
    instancedMesh.setTRSAt(i, [p.x, p.y, p.z], q, [p.scale, p.scale, p.scale]);
    instancedMesh.setPhaseAt(i, p.phase);
    const tint = 0.82 + 0.36 * clamp01(p.moisture);
    instancedMesh.setColorAt(i, tint, tint, tint);
  });
  return instancedMesh;
}
