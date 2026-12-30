/**
 * R13: 異方性反射（ブラッシュドメタル）と UV タイリング変換の設定・CPU 参照計算。
 *
 * ここは純粋関数だけ。実際の描画は shaders.js が同じ式を GLSL で実行する
 * （ANISO / UVTRANSFORM フラグ）。式を変えるときは両方を同時に変えること。
 *
 * 向きの定義（重要）:
 * - 接線 T は「筋（溝）の方向」。ジオメトリ接線があればそれ、無ければ
 *   画面微分 cotangent frame の T（UV の u 方向）、それも退化したら
 *   法線に直交する安定した軸を使う。従法線 B は筋に直交する方向。
 * - anisotropyRotation は T を法線 N の周りに回す角度（ラジアン）。
 *   正の向きは右手の法則（N の先端側から見て反時計回り）。
 * - 筋に沿っては微小面の向きがそろうので alphaTangent は小さく、
 *   筋を横切る方向ではばらつくので alphaBitangent は大きい。
 *   そのためハイライト（スペキュラローブ）は B 方向、つまり
 *   筋に直交する方向へ伸びる（横向きに磨いた板で光の筋が縦に出るのと同じ）。
 *
 * UV 変換の定義:
 *   uv' = mapOffset + R(mapRotation) * (mapRepeat * uv)
 * R(θ) は通常の2D回転行列 [[cosθ,-sinθ],[sinθ,cosθ]]。
 * 回転の中心は UV 原点 (0,0) で、繰り返しは回転の前に掛かる。
 * map / normalMap / roughnessMap / metallicMap / aoMap / emissiveMap の
 * 全部に同じ変換が掛かる（スロットごとの個別変換は無い）。
 *
 * 正直な制限（偽装しない。PARTIAL）:
 * - 直接光（方向光・点光源・スポット）は異方性 GGX の D と
 *   Smith 相関 V をそのまま計算する。
 * - IBL / 反射プローブ / 解析環境は、事前フィルタ済み等方ローブしか
 *   持たないため、bent reflection（反射方向を筋に直交する側へ曲げる）と
 *   実効粗さ roughness/sqrt(aspect) による近似。異方性 IBL ではない。
 * - クリアコートは等方のまま（塗装層に筋は付かない）。
 * - 接線が無い形状は画面微分フレーム依存で、UV が退化した面では
 *   筋の向きが安定しない場合がある。
 * - WebGPU バックエンドは未対応。実描画・実GPUは未確認。
 */

export const ANISOTROPY_STATUS = Object.freeze({
  implementation: 'PARTIAL',
  verified: 'NOT VERIFIED',
  note: '直接光は異方性GGX（D+Smith相関V）。IBL/プローブはbent reflection+実効粗さの近似。接線が無い形状は画面微分フレーム依存。WebGPU未対応、実描画・実GPUは未確認。'
});

export const DEFAULT_ANISOTROPY_SETTINGS = Object.freeze({
  anisotropy: 0,
  anisotropyRotation: 0,
  mapRepeat: Object.freeze([1, 1]),
  mapOffset: Object.freeze([0, 0]),
  mapRotation: 0
});

/** mapRepeat の各成分の許容範囲。0 は模様が潰れるため下限で止め、負値は反転として許す。 */
export const MAP_REPEAT_RANGE = Object.freeze({ min: -64, max: 64, minAbs: 0.01 });
/** mapOffset の各成分の許容範囲（UV 単位）。 */
export const MAP_OFFSET_RANGE = Object.freeze({ min: -64, max: 64 });

const finiteOr = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function normalizeRepeat(v) {
  const src = Array.isArray(v) || ArrayBuffer.isView(v) ? v : [];
  return [0, 1].map(i => {
    let x = finiteOr(src[i], 1);
    x = clamp(x, MAP_REPEAT_RANGE.min, MAP_REPEAT_RANGE.max);
    // 0（とその近傍）は全画素が同じテクセルを引いて模様が消えるため、
    // 符号を保ったまま最小絶対値へ押し出す。-0 は +minAbs にする。
    if (Math.abs(x) < MAP_REPEAT_RANGE.minAbs) x = x < 0 ? -MAP_REPEAT_RANGE.minAbs : MAP_REPEAT_RANGE.minAbs;
    return x;
  });
}

function normalizeOffset(v) {
  const src = Array.isArray(v) || ArrayBuffer.isView(v) ? v : [];
  return [0, 1].map(i => clamp(finiteOr(src[i], 0), MAP_OFFSET_RANGE.min, MAP_OFFSET_RANGE.max));
}

/**
 * 異方性＋UV変換の設定を正規化する。範囲外はクランプ、非有限・型違いは
 * 既定値へ戻す（例外は投げない）。mapRepeat / mapOffset は常に新しい配列。
 * 既定値（anisotropy=0、恒等UV）では従来の描画と完全同一になる。
 */
export function normalizeAnisotropySettings(o = {}) {
  const src = o && typeof o === 'object' ? o : {};
  return {
    anisotropy: clamp(finiteOr(src.anisotropy, 0), 0, 1),
    anisotropyRotation: finiteOr(src.anisotropyRotation, 0),
    mapRepeat: normalizeRepeat(src.mapRepeat),
    mapOffset: normalizeOffset(src.mapOffset),
    mapRotation: finiteOr(src.mapRotation, 0)
  };
}

/**
 * 異方性 GGX の alpha 対。alpha は従来シェーダと同じ
 * alpha = max(0.04, roughness^2) を基準に、積 alphaT*alphaB = alpha^2 を
 * 保ったまま分ける（aspect = sqrt(1 - 0.9*anisotropy)）。
 * anisotropy=0 では alphaTangent = alphaBitangent = alpha（従来と一致）。
 * anisotropy=1 では alphaBitangent / alphaTangent = 10。
 * シェーダ側（shaders.js の ANISO 経路）と同式。
 */
export function anisotropicAlphas(roughness, anisotropy) {
  const r = clamp(finiteOr(roughness, 0.5), 0, 1);
  const aniso = clamp(finiteOr(anisotropy, 0), 0, 1);
  const alpha = Math.max(0.04, r * r);
  const aspect = Math.sqrt(1 - 0.9 * aniso);
  return {
    alpha,
    alphaTangent: alpha * aspect,
    alphaBitangent: alpha / aspect,
    // IBL 近似で使う実効粗さ（筋を横切る側の広がり）。
    // anisotropy -> 0 で roughness へ連続に戻る。
    effectiveRoughness: clamp(r / Math.sqrt(aspect), 0, 1)
  };
}

/** UV 変換が恒等（従来と完全同一）かどうか。回転は 2π の倍数も恒等とみなす。 */
export function isIdentityUvTransform(o = {}) {
  const s = normalizeAnisotropySettings(o);
  const rot = ((s.mapRotation % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  return s.mapRepeat[0] === 1 && s.mapRepeat[1] === 1
    && s.mapOffset[0] === 0 && s.mapOffset[1] === 0
    && (rot === 0 || Math.abs(rot - Math.PI * 2) < 1e-12);
}

/**
 * UV 変換の CPU 参照計算: uv' = offset + R(rotation) * (repeat * uv)。
 * uv は [u, v]、settings は Material の該当フィールド（正規化して使う）。
 * シェーダ側（shaders.js の UVTRANSFORM 経路）と同式。
 */
export function transformUv(uv, settings = {}) {
  const s = normalizeAnisotropySettings(settings);
  const u = finiteOr(Array.isArray(uv) || ArrayBuffer.isView(uv) ? uv[0] : undefined, 0);
  const v = finiteOr(Array.isArray(uv) || ArrayBuffer.isView(uv) ? uv[1] : undefined, 0);
  const sx = s.mapRepeat[0] * u, sy = s.mapRepeat[1] * v;
  const c = Math.cos(s.mapRotation), sn = Math.sin(s.mapRotation);
  return [s.mapOffset[0] + c * sx - sn * sy, s.mapOffset[1] + sn * sx + c * sy];
}
