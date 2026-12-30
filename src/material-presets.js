import { Material } from './material.js';
import { Texture } from './texture.js';

/**
 * R11: 材質プリセット（手続きテクスチャ）。
 *
 * 木/石/コンクリート/土/砂/雪/氷/プラスチック/濡れた地面を、
 * 画像ファイルなしで決定的に生成し、R1 の材質マップへ接続する。
 *
 * 生成されるマップ:
 * - map: アルベド（sRGB）。Material.color は白（色味の倍率として使える）。
 * - normalMap: 高さ場から Sobel で作る接線空間法線（OpenGL 形式、データ）。
 * - ormMap: R=AO（絶対値）/ G=粗さの倍率 / B=金属度の倍率 のパック。
 *   roughnessMap・metallicMap・aoMap の3スロットへ同じ Texture を渡す。
 *   シェーダは roughness *= G、metallic *= B なので、Material 側の
 *   roughness / metallic は「プリセットの上限値」であり、作者が
 *   上書きすればそのまま倍率として効く（個別上書きの出口）。
 * - emissiveMap: 発光色（sRGB）。Material.emissive は白（倍率）。
 *   ほとんどの材質では黒で、雪のきらめき・氷のひびだけ弱く光る。
 *   glTF の emissiveFactor × emissiveTexture と同じ約束。
 *
 * 模様はすべて周期関数（タイル可能）。同じ seed では同じ絵になる。
 * 制限（PARTIAL）: 2D の手続き模様であり、実物の写真素材ではない。
 * UV の繰り返し倍率（タイリング）はエンジンに無いため、模様の細かさは
 * 生成時の scale で決める。異方性反射（木目・ブラシ目方向の伸びた
 * ハイライト）は未実装。濡れた地面の水たまりは粗さマップ＋SSRマスクの
 * 近似で、水面そのものではない。WebGPU 側は未対応。
 */

export const MATERIAL_PRESET_STATUS = Object.freeze({
  state: 'PARTIAL',
  note: '手続き生成の2D模様（写真素材ではない）。異方性反射なし。UVタイリング倍率は生成時scaleで決める。WebGPU未対応。',
});

/**
 * プリセット定義。roughness は Material 側の上限値（マップGは0..1の倍率）。
 * baseColor は maps:false のときと、生成アルベドの平均色の目安。
 */
export const MATERIAL_PRESETS = Object.freeze({
  wood: Object.freeze({
    label: '木', baseColor: Object.freeze([0.55, 0.38, 0.22]),
    roughness: 0.85, metallic: 0, clearcoat: 0, clearcoatRoughness: 0.4,
    normalScale: 0.7, envMapIntensity: 0.7, ssr: 0, heightStrength: 1.6,
  }),
  stone: Object.freeze({
    label: '石', baseColor: Object.freeze([0.48, 0.47, 0.45]),
    roughness: 0.95, metallic: 0, clearcoat: 0, clearcoatRoughness: 0.5,
    normalScale: 1.1, envMapIntensity: 0.6, ssr: 0, heightStrength: 2.6,
  }),
  concrete: Object.freeze({
    label: 'コンクリート', baseColor: Object.freeze([0.62, 0.62, 0.60]),
    roughness: 0.92, metallic: 0, clearcoat: 0, clearcoatRoughness: 0.5,
    normalScale: 0.55, envMapIntensity: 0.65, ssr: 0, heightStrength: 1.1,
  }),
  soil: Object.freeze({
    label: '土', baseColor: Object.freeze([0.36, 0.26, 0.17]),
    roughness: 1, metallic: 0, clearcoat: 0, clearcoatRoughness: 0.6,
    normalScale: 1.2, envMapIntensity: 0.5, ssr: 0, heightStrength: 2.8,
  }),
  sand: Object.freeze({
    label: '砂', baseColor: Object.freeze([0.78, 0.66, 0.45]),
    roughness: 0.95, metallic: 0, clearcoat: 0, clearcoatRoughness: 0.6,
    normalScale: 0.8, envMapIntensity: 0.7, ssr: 0, heightStrength: 1.4,
  }),
  snow: Object.freeze({
    label: '雪', baseColor: Object.freeze([0.94, 0.96, 1.0]),
    roughness: 0.55, metallic: 0, clearcoat: 0, clearcoatRoughness: 0.3,
    normalScale: 0.45, envMapIntensity: 0.9, ssr: 0, heightStrength: 0.9,
  }),
  ice: Object.freeze({
    label: '氷', baseColor: Object.freeze([0.62, 0.78, 0.88]),
    roughness: 0.22, metallic: 0, clearcoat: 0.7, clearcoatRoughness: 0.12,
    normalScale: 0.6, envMapIntensity: 1.2, ssr: 0.35, heightStrength: 1.0,
  }),
  plastic: Object.freeze({
    label: 'プラスチック', baseColor: Object.freeze([0.75, 0.22, 0.18]),
    roughness: 0.38, metallic: 0, clearcoat: 0.45, clearcoatRoughness: 0.18,
    normalScale: 0.18, envMapIntensity: 1.0, ssr: 0, heightStrength: 0.35,
  }),
  wetGround: Object.freeze({
    label: '濡れた地面', baseColor: Object.freeze([0.23, 0.24, 0.26]),
    roughness: 0.62, metallic: 0, clearcoat: 0.65, clearcoatRoughness: 0.08,
    normalScale: 0.7, envMapIntensity: 1.15, ssr: 0.9, heightStrength: 1.2,
  }),
});

export const MATERIAL_PRESET_NAMES = Object.freeze(Object.keys(MATERIAL_PRESETS));

const clamp01 = v => Math.max(0, Math.min(1, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

/** 決定的ハッシュ（整数格子 → 0..1）。seed で絵が変わる。 */
function hash2(ix, iy, seed) {
  let h = (ix * 374761393 + iy * 668265263 + seed * 974634211) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * 周期バリューノイズ。period は整数で、u=0 と u=1 が一致する（タイル可能）。
 * x,y は 0..period の格子座標。
 */
function valueNoise(x, y, period, seed) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const w = (i, j) => hash2(((i % period) + period) % period, ((j % period) + period) % period, seed);
  return lerp(lerp(w(ix, iy), w(ix + 1, iy), sx), lerp(w(ix, iy + 1), w(ix + 1, iy + 1), sx), sy);
}

/** 周期FBM。basePeriod は整数、オクターブごとに2倍（どちらも周期を保つ）。 */
function fbm(u, v, basePeriod, octaves, seed) {
  let sum = 0, amp = 0.5, norm = 0, period = basePeriod;
  for (let o = 0; o < octaves; o++) {
    sum += amp * valueNoise(u * period, v * period, period, seed + o * 131);
    norm += amp; amp *= 0.5; period *= 2;
  }
  return sum / norm;
}

/**
 * 周期ボロノイ。cells×cells の格子に1点ずつ（ジッタ付き）。
 * 返り値: f1=最近点までの距離、f2=2番目、id=最近セルのハッシュ。
 * 距離はタイル座標（0..1）単位。継ぎ目でも連続。
 */
function voronoi(u, v, cells, seed) {
  const cx = Math.floor(u * cells), cy = Math.floor(v * cells);
  let f1 = 1e9, f2 = 1e9, id = 0;
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const gx = cx + i, gy = cy + j;
    const wx = ((gx % cells) + cells) % cells, wy = ((gy % cells) + cells) % cells;
    const px = (gx + 0.15 + 0.7 * hash2(wx, wy, seed)) / cells;
    const py = (gy + 0.15 + 0.7 * hash2(wx, wy, seed + 77)) / cells;
    const dx = u - px, dy = v - py;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < f1) { f2 = f1; f1 = d; id = hash2(wx, wy, seed + 913); }
    else if (d < f2) f2 = d;
  }
  return { f1, f2, edge: f2 - f1, id };
}

/** 高周波の粒（砂・土・雪のきらめき等）。周期格子のハッシュ。 */
function grain(u, v, cells, seed) {
  const ix = Math.floor(u * cells), iy = Math.floor(v * cells);
  return hash2(((ix % cells) + cells) % cells, ((iy % cells) + cells) % cells, seed);
}

export function normalizeMaterialPresetOptions(opts = {}) {
  const o = opts || {};
  const sizeRaw = Number.isFinite(o.size) ? Math.round(o.size) : 256;
  const size = Math.max(32, Math.min(512, sizeRaw));
  const seed = Number.isFinite(o.seed) ? Math.round(o.seed) : 1;
  const scale = Number.isFinite(o.scale) ? Math.max(0.25, Math.min(4, o.scale)) : 1;
  const contrast = Number.isFinite(o.contrast) ? Math.max(0, Math.min(2, o.contrast)) : 1;
  const normalStrength = Number.isFinite(o.normalStrength) ? Math.max(0, Math.min(4, o.normalStrength)) : 1;
  return { size, seed, scale, contrast, normalStrength };
}

function presetOrThrow(name) {
  const preset = MATERIAL_PRESETS[name];
  if (!preset) throw new RangeError(`材質プリセット: 不明な材質 "${name}"（使えるのは ${MATERIAL_PRESET_NAMES.join(' / ')}）`);
  return preset;
}

/**
 * 材質の場を1点サンプルする（CPU参照・テスト用）。
 * u,v は 0..1（周期。u=0 と u=1 は同じ値）。
 * 返り値: { albedo:[r,g,b]（表示色）, height:0..1, roughnessRatio:0..1,
 *           metallicRatio:0..1, ao:0..1, emissive:[r,g,b] }
 * 実効粗さ = preset.roughness × roughnessRatio。
 */
export function sampleMaterialPreset(name, u, v, opts = {}) {
  const preset = presetOrThrow(name);
  const { seed, scale, contrast } = normalizeMaterialPresetOptions(opts);
  // 周期を保つため、模様の繰り返し数は整数へ丸める
  const rep = Math.max(1, Math.round(scale));
  const uu = ((u % 1) + 1) % 1, vv = ((v % 1) + 1) % 1;
  const c = contrast;
  let albedo, height, rough, ao, emissive = [0, 0, 0];
  const metallicRatio = 1;

  if (name === 'wood') {
    // 木目: 横方向に年輪の縞＋ノイズでうねり、板の継ぎ目（4枚）
    const warp = fbm(uu, vv, 4 * rep, 3, seed + 11) - 0.5;
    const rings = 0.5 + 0.5 * Math.sin((uu * 14 * rep + warp * 2.4) * Math.PI * 2);
    const grainLine = Math.pow(rings, 3);
    const plank = Math.min(...[0, 0.25, 0.5, 0.75, 1].map(p => Math.abs(uu - p)));
    const seam = 1 - smoothstep(0.004, 0.012, plank);
    const tone = fbm(uu, vv, 2 * rep, 3, seed + 23);
    albedo = mix3([0.42, 0.27, 0.14], [0.68, 0.48, 0.28], clamp01(0.25 + 0.55 * grainLine + 0.35 * (tone - 0.5) * c));
    albedo = mix3(albedo, [0.25, 0.16, 0.09], seam * 0.8);
    height = clamp01(0.55 + 0.3 * (grainLine - 0.5) - seam * 0.55 + 0.12 * (tone - 0.5));
    rough = clamp01(0.78 + 0.22 * grainLine);
    ao = clamp01(1 - seam * 0.45 - 0.15 * (1 - grainLine));
  } else if (name === 'stone') {
    const cell = voronoi(uu, vv, 4 * rep, seed + 31);
    const crack = 1 - smoothstep(0.005, 0.03, cell.edge);
    const n = fbm(uu, vv, 8 * rep, 4, seed + 41);
    const tone = clamp01(0.3 + 0.45 * cell.id + 0.4 * (n - 0.5) * c);
    albedo = mix3([0.34, 0.33, 0.31], [0.62, 0.60, 0.56], tone);
    albedo = mix3(albedo, [0.20, 0.19, 0.18], crack * 0.75);
    height = clamp01(0.35 + 0.5 * smoothstep(0, 0.16, cell.f1) + 0.25 * (n - 0.5) - crack * 0.4);
    rough = clamp01(0.82 + 0.18 * n);
    ao = clamp01(1 - crack * 0.55 - 0.2 * (1 - height));
  } else if (name === 'concrete') {
    const blotch = fbm(uu, vv, 3 * rep, 4, seed + 53);
    const fine = fbm(uu, vv, 24 * rep, 3, seed + 59);
    const pore = smoothstep(0.78, 0.92, grain(uu, vv, 96 * rep, seed + 61));
    const tone = clamp01(0.5 + 0.45 * (blotch - 0.5) * c + 0.25 * (fine - 0.5));
    albedo = mix3([0.50, 0.50, 0.48], [0.72, 0.72, 0.70], tone);
    albedo = mix3(albedo, [0.38, 0.38, 0.36], pore * 0.6);
    height = clamp01(0.55 + 0.3 * (fine - 0.5) + 0.15 * (blotch - 0.5) - pore * 0.45);
    rough = clamp01(0.85 + 0.15 * fine);
    ao = clamp01(1 - pore * 0.4 - 0.12 * (1 - blotch));
  } else if (name === 'soil') {
    const clump = fbm(uu, vv, 6 * rep, 4, seed + 67);
    const fine = fbm(uu, vv, 32 * rep, 3, seed + 71);
    const pebble = smoothstep(0.86, 0.95, grain(uu, vv, 64 * rep, seed + 73));
    const tone = clamp01(0.35 + 0.6 * (clump - 0.5) * c + 0.3 * (fine - 0.5));
    albedo = mix3([0.22, 0.15, 0.09], [0.48, 0.36, 0.22], tone);
    albedo = mix3(albedo, [0.55, 0.52, 0.48], pebble * 0.8);
    height = clamp01(0.3 + 0.55 * clump + 0.2 * (fine - 0.5) + pebble * 0.25);
    rough = clamp01(0.9 + 0.1 * fine);
    ao = clamp01(0.55 + 0.45 * height);
  } else if (name === 'sand') {
    const ripple = 0.5 + 0.5 * Math.sin(((uu + vv * 0.35) * 18 * rep + fbm(uu, vv, 4 * rep, 2, seed + 79) * 1.6) * Math.PI * 2);
    const g = grain(uu, vv, 160 * rep, seed + 83);
    const tone = clamp01(0.45 + 0.35 * (ripple - 0.5) * c + 0.35 * (g - 0.5));
    albedo = mix3([0.66, 0.53, 0.34], [0.88, 0.76, 0.54], tone);
    height = clamp01(0.35 + 0.45 * ripple + 0.15 * (g - 0.5));
    rough = clamp01(0.88 + 0.12 * g);
    ao = clamp01(0.78 + 0.22 * ripple);
  } else if (name === 'snow') {
    const drift = fbm(uu, vv, 3 * rep, 4, seed + 89);
    const fine = fbm(uu, vv, 32 * rep, 2, seed + 97);
    const sparkle = smoothstep(0.965, 0.995, grain(uu, vv, 192 * rep, seed + 101));
    const tone = clamp01(0.55 + 0.5 * (drift - 0.5) * c + 0.15 * (fine - 0.5));
    albedo = mix3([0.82, 0.87, 0.98], [0.99, 1.0, 1.0], tone);
    height = clamp01(0.3 + 0.6 * drift + 0.1 * (fine - 0.5));
    rough = clamp01(0.75 + 0.25 * fine - sparkle * 0.55);
    ao = clamp01(0.82 + 0.18 * height);
    emissive = [sparkle * 0.10, sparkle * 0.11, sparkle * 0.13];
  } else if (name === 'ice') {
    const cell = voronoi(uu, vv, 5 * rep, seed + 103);
    const crack = 1 - smoothstep(0.002, 0.018, cell.edge);
    const cloud = fbm(uu, vv, 5 * rep, 4, seed + 107);
    const bubble = smoothstep(0.93, 0.99, grain(uu, vv, 128 * rep, seed + 109));
    const tone = clamp01(0.4 + 0.5 * (cloud - 0.5) * c + 0.25 * cell.id);
    albedo = mix3([0.42, 0.62, 0.78], [0.82, 0.92, 0.98], tone);
    albedo = mix3(albedo, [0.95, 0.99, 1.0], Math.max(crack, bubble) * 0.85);
    height = clamp01(0.55 + 0.25 * (cloud - 0.5) - crack * 0.35 + bubble * 0.1);
    rough = clamp01(0.45 + 0.4 * cloud + crack * 0.35);
    ao = clamp01(1 - crack * 0.3);
    emissive = [crack * 0.03, crack * 0.045, crack * 0.06];
  } else if (name === 'plastic') {
    const fine = fbm(uu, vv, 48 * rep, 2, seed + 113);
    const tone = clamp01(0.5 + 0.18 * (fine - 0.5) * c);
    albedo = mix3([0.62, 0.16, 0.13], [0.85, 0.28, 0.22], tone);
    height = clamp01(0.5 + 0.12 * (fine - 0.5));
    rough = clamp01(0.8 + 0.2 * fine);
    ao = 1;
  } else { // wetGround
    const blotch = fbm(uu, vv, 4 * rep, 4, seed + 127);
    const aggregate = grain(uu, vv, 128 * rep, seed + 131);
    const puddle = smoothstep(0.58, 0.68, fbm(uu, vv, 3 * rep, 3, seed + 137));
    const tone = clamp01(0.4 + 0.5 * (blotch - 0.5) * c + 0.35 * (aggregate - 0.5));
    albedo = mix3([0.13, 0.14, 0.16], [0.34, 0.35, 0.37], tone);
    albedo = mix3(albedo, [0.10, 0.12, 0.15], puddle * 0.7);
    height = clamp01(0.45 + 0.25 * (blotch - 0.5) + 0.15 * (aggregate - 0.5) - puddle * 0.2);
    // 水たまりは粗さほぼ0（鏡に近く映る）、乾いた所はざらつく
    rough = clamp01(lerp(0.85 + 0.15 * aggregate, 0.06, puddle));
    ao = clamp01(0.8 + 0.2 * height);
  }
  return {
    albedo: [clamp01(albedo[0]), clamp01(albedo[1]), clamp01(albedo[2])],
    height: clamp01(height),
    roughnessRatio: clamp01(rough),
    metallicRatio,
    ao: clamp01(ao),
    emissive,
    // 参考: 実効粗さ（preset.roughness × 倍率）
    roughness: preset.roughness * clamp01(rough),
  };
}

const mapCache = new Map();
export function clearMaterialPresetCache() { mapCache.clear(); }

/**
 * プリセットのテクスチャ一式を生成する（同じ条件ではキャッシュ共有）。
 * 返り値: { name, label, size, seed, map, normalMap, ormMap,
 *           roughnessMap, metallicMap, aoMap, emissiveMap, stats }
 * roughnessMap/metallicMap/aoMap は ormMap と同じ Texture。
 */
export function generateMaterialPresetMaps(name, opts = {}) {
  const preset = presetOrThrow(name);
  const o = normalizeMaterialPresetOptions(opts);
  const useCache = !opts || opts.cache !== false;
  const key = [name, o.size, o.seed, o.scale, o.contrast, o.normalStrength].join('|');
  if (useCache && mapCache.has(key)) return mapCache.get(key);

  const size = o.size;
  const albedoData = new Uint8Array(size * size * 4);
  const ormData = new Uint8Array(size * size * 4);
  const emissiveData = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);
  let roughSum = 0, aoSum = 0, albSum = [0, 0, 0];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const s = sampleMaterialPreset(name, (x + 0.5) / size, (y + 0.5) / size, o);
    const i = (y * size + x) * 4;
    albedoData[i] = Math.round(s.albedo[0] * 255);
    albedoData[i + 1] = Math.round(s.albedo[1] * 255);
    albedoData[i + 2] = Math.round(s.albedo[2] * 255);
    albedoData[i + 3] = 255;
    ormData[i] = Math.round(s.ao * 255);
    ormData[i + 1] = Math.round(s.roughnessRatio * 255);
    ormData[i + 2] = Math.round(s.metallicRatio * 255);
    ormData[i + 3] = 255;
    emissiveData[i] = Math.round(clamp01(s.emissive[0]) * 255);
    emissiveData[i + 1] = Math.round(clamp01(s.emissive[1]) * 255);
    emissiveData[i + 2] = Math.round(clamp01(s.emissive[2]) * 255);
    emissiveData[i + 3] = 255;
    heights[y * size + x] = s.height;
    roughSum += s.roughness; aoSum += s.ao;
    albSum[0] += s.albedo[0]; albSum[1] += s.albedo[1]; albSum[2] += s.albedo[2];
  }
  // 高さ場 → 法線（周期境界の Sobel。継ぎ目で法線も連続する）
  const normalData = new Uint8Array(size * size * 4);
  const strength = preset.heightStrength * o.normalStrength;
  const H = (x, y) => heights[(((y % size) + size) % size) * size + (((x % size) + size) % size)];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = (H(x + 1, y - 1) + 2 * H(x + 1, y) + H(x + 1, y + 1)
      - H(x - 1, y - 1) - 2 * H(x - 1, y) - H(x - 1, y + 1)) / 8;
    const dy = (H(x - 1, y + 1) + 2 * H(x, y + 1) + H(x + 1, y + 1)
      - H(x - 1, y - 1) - 2 * H(x, y - 1) - H(x + 1, y - 1)) / 8;
    let nx = -dx * strength, ny = -dy * strength, nz = 1;
    const inv = 1 / Math.hypot(nx, ny, nz);
    nx *= inv; ny *= inv; nz *= inv;
    const i = (y * size + x) * 4;
    normalData[i] = Math.round((nx * 0.5 + 0.5) * 255);
    normalData[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
    normalData[i + 2] = Math.round((nz * 0.5 + 0.5) * 255);
    normalData[i + 3] = 255;
  }
  const texOpts = slot => ({
    name: `material-preset:${name}:${slot}`,
    wrapS: 'repeat', wrapT: 'repeat', flipY: false,
    params: { type: 'material-preset', preset: name, slot, size, seed: o.seed, scale: o.scale, contrast: o.contrast },
  });
  const map = new Texture({ data: albedoData, width: size, height: size },
    { ...texOpts('map'), colorSpace: 'srgb' });
  const normalMap = new Texture({ data: normalData, width: size, height: size },
    { ...texOpts('normal'), colorSpace: 'linear' });
  const ormMap = new Texture({ data: ormData, width: size, height: size },
    { ...texOpts('orm'), colorSpace: 'linear' });
  const emissiveMap = new Texture({ data: emissiveData, width: size, height: size },
    { ...texOpts('emissive'), colorSpace: 'srgb' });
  const n = size * size;
  const result = {
    name, label: preset.label, size, seed: o.seed,
    map, normalMap, ormMap,
    roughnessMap: ormMap, metallicMap: ormMap, aoMap: ormMap,
    emissiveMap,
    stats: {
      meanRoughness: roughSum / n,
      meanAo: aoSum / n,
      meanAlbedo: [albSum[0] / n, albSum[1] / n, albSum[2] / n],
    },
  };
  if (useCache) {
    if (mapCache.size >= 32) mapCache.clear();
    mapCache.set(key, result);
  }
  return result;
}

/**
 * 材質プリセットの Material を作る。
 * opts: size/seed/scale/contrast/normalStrength（生成条件）、
 *       maps:false でテクスチャ無し（単色＋数値だけ）、
 *       それ以外の Material オプションは個別上書きとして最後に勝つ
 *       （color は色味の倍率、roughness は粗さマップへの倍率の上限、
 *         map:null 等でスロットを外すこともできる）。
 */
export function createMaterialPreset(name, opts = {}) {
  const preset = presetOrThrow(name);
  const o = opts || {};
  const { size, seed, scale, contrast, normalStrength, maps, cache, ...overrides } = o;
  const useMaps = maps !== false;
  const generated = useMaps
    ? generateMaterialPresetMaps(name, { size, seed, scale, contrast, normalStrength, cache })
    : null;
  const pbr = overrides.pbr !== undefined ? !!overrides.pbr : true;
  const material = new Material({
    name: preset.label,
    color: useMaps ? [1, 1, 1] : preset.baseColor.slice(),
    // emissive は発光マップへの倍率（白）。非PBRではマップが効かず
    // 白がそのまま光ってしまうため、非PBR時は黒にする。
    emissive: useMaps && pbr ? [1, 1, 1] : [0, 0, 0],
    pbr: true,
    roughness: preset.roughness,
    metallic: preset.metallic,
    clearcoat: preset.clearcoat,
    clearcoatRoughness: preset.clearcoatRoughness,
    normalScale: preset.normalScale,
    envMapIntensity: preset.envMapIntensity,
    ssr: preset.ssr,
    ...(generated ? {
      map: generated.map,
      normalMap: generated.normalMap,
      roughnessMap: generated.ormMap,
      metallicMap: generated.ormMap,
      aoMap: generated.ormMap,
      emissiveMap: generated.emissiveMap,
    } : {}),
    ...overrides,
    materialPreset: name,
  });
  if (!pbr && overrides.emissive === undefined) material.emissive = [0, 0, 0];
  material.materialPreset = name;
  material.presetMaps = generated;
  return material;
}
