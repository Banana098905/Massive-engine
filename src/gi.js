/*
 * R9: GI近似（プローブ格子による場所ごとの間接光 + SSAOの間接光化）。
 *
 * 原理:
 * - 色移り（赤い壁のそばの白い床がうっすら赤くなる）は、直接光ではなく
 *   「周囲の面で跳ね返った光」で起きる。R2の反射プローブは置いた場所の
 *   周囲を捕捉して SH（球面調和）の拡散間接光を持っているので、それを
 *   格子状に並べれば、場所ごとに違う間接光を材質へ渡せる。
 *   格子の各プローブは通常の ReflectionProbe なので、捕捉・ブレンド・
 *   箱投影は R2 の仕組みをそのまま使う（新しい描画パスは無い）。
 * - SSAO は「間接光が届きにくい隅」を暗くする近似。従来は最終色全体に
 *   掛けていたため、太陽が直接当たっている面まで暗くなっていた。
 *   R9 では深度プリパスで AO を先に計算し、主パスのシェーダで
 *   間接光（IBL拡散・IBLスペキュラ・環境光）だけに掛ける
 *   （ao.mode:'indirect'、既定）。従来の最終色掛けは mode:'final' で残す。
 *
 * 既定OFF互換: 格子を置かなければ従来どおり。ao は既定OFFのまま。
 *
 * 2026-12-30: 動的GIを追加（scene.gi = {dynamic:true, budget, sensitivity,
 * blend}、既定OFF）。光・物の変化を検出し、影響の大きいプローブから
 * 予算内で再捕捉し、時間方向ブレンドでちらつきを抑える。OFFでは従来の
 * 静的近似と完全に同じ（検出も走らない）。
 *
 * 制限（PARTIAL）:
 * - 間接光はプローブ捕捉時点の近似。動的GIでも予算とブレンドのため
 *   追従には遅れがある（即時の色移りではない）。
 * - 変化検出は光と非PBR物の位置・色・大きさが対象。PBR材質と
 *   水・ガラス・鏡は捕捉に描かれないため検出対象外。インスタンス
 *   個別の移動は検出しない（全体の位置と個数のみ）。
 * - 捕捉は R2 と同じく LDR 読み戻しで、PBR材質と水・ガラス・鏡は
 *   捕捉に描かれない。色移りの源は非PBRの面が主になる。
 * - 1オブジェクトに効くプローブは最大2つ（R2と同じ）。格子が細かくても
 *   効くのは重みの大きい2つまでで、残りは場所の切り替えに使われる。
 * - SSAO は画面空間の近似（画面外・遮蔽裏は分からない）。深度プリパスは
 *   不透明物だけなので、透明物の隅には AO が付かない。
 * - WebGPU バックエンドは未対応（従来経路のまま）。
 */
import { Group } from './node.js';
import { ReflectionProbe } from './reflection-probe.js';

export const AO_MODES = Object.freeze(['indirect', 'final']);
export const DEFAULT_AO_SETTINGS = Object.freeze({
  enabled: false,
  strength: 1,
  radius: 0.6,
  // R9: 'indirect' = 間接光だけを暗くする（直接光は暗くしない）。
  // 'final' = 従来どおり最終色全体に掛ける（互換の逃げ道）。
  mode: 'indirect',
});
export const MAX_PROBE_GRID_PROBES = 96;

const clamp = (v, a, b, d) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(a, Math.min(b, v)) : d);
const vec3Or = (v, d) => (v && v.length >= 3 && [v[0], v[1], v[2]].every(Number.isFinite) ? [v[0], v[1], v[2]] : d.slice());

/** AO設定を正規化する（不正値は既定へ、範囲はクランプ）。 */
export function normalizeAoSettings(o = {}) {
  return {
    enabled: !!o.enabled,
    strength: clamp(o.strength, 0, 3, DEFAULT_AO_SETTINGS.strength),
    radius: clamp(o.radius, 0.05, 5, DEFAULT_AO_SETTINGS.radius),
    mode: AO_MODES.includes(o.mode) ? o.mode : DEFAULT_AO_SETTINGS.mode,
  };
}

/**
 * AO値（0..1、1=遮蔽なし）を間接光へ掛ける係数にする CPU 参照。
 * シェーダ側は _renderAO が strength 込みの値を焼くので、ここは
 * 「直接光には掛けない」ことの数値確認用（final との差）。
 */
export function aoIndirectFactor(aoValue) {
  return clamp(aoValue, 0, 1, 1);
}

/** 間接光だけにAOを掛けた合成（CPU参照。direct はそのまま残る）。 */
export function applyAoIndirect(direct, indirect, aoValue) {
  const f = aoIndirectFactor(aoValue);
  return [0, 1, 2].map(i => direct[i] + indirect[i] * f);
}

/**
 * プローブ格子の設定を正規化する。
 * origin は格子の中心、counts は各軸の個数、spacing は間隔（m）。
 * size（影響箱）と blendDistance を省略すると spacing から決める:
 * 影響箱は間隔の1.6倍（隣と重なる）、ブレンドは最大間隔の0.75倍。
 * 重なりが無いと、格子の継ぎ目で間接光が急に切り替わる。
 */
export function normalizeProbeGridOptions(o = {}) {
  const counts = vec3Or(o.counts, [3, 1, 3]).map(v => Math.max(1, Math.min(16, Math.round(v))));
  const spacing = vec3Or(o.spacing, [6, 3, 6]).map(v => Math.max(0.1, Math.min(1000, Math.abs(v))));
  const total = counts[0] * counts[1] * counts[2];
  if (total > MAX_PROBE_GRID_PROBES) {
    throw new RangeError(`probe grid: プローブ総数 ${total} は上限 ${MAX_PROBE_GRID_PROBES} を超えています（捕捉コストのため）。counts を減らしてください。`);
  }
  const size = o.size ? vec3Or(o.size, spacing.map(s => s * 1.6)) : spacing.map(s => s * 1.6);
  return {
    origin: vec3Or(o.origin, [0, 2, 0]),
    counts,
    spacing,
    size: size.map(v => Math.max(0.1, Math.min(10000, Math.abs(v)))),
    blendDistance: clamp(o.blendDistance, 0, 1000, Math.max(...spacing) * 0.75),
    resolution: o.resolution === undefined ? 64 : o.resolution,
    updateMode: o.updateMode === undefined ? 'once' : o.updateMode,
    updateInterval: o.updateInterval,
    intensity: clamp(o.intensity, 0, 8, 1),
    priority: clamp(o.priority, -1000, 1000, 0),
    near: o.near,
    far: o.far,
    boxProjection: o.boxProjection !== false,
    captureHdr: !!o.captureHdr,
    cubeMap: !!o.cubeMap,
    cubeFormat: o.cubeFormat,
    dynamic: o.dynamic ? normalizeDynamicGiSettings(o.dynamic === true ? { dynamic: true } : o.dynamic) : null,
    name: typeof o.name === 'string' && o.name ? o.name : 'ProbeGrid',
  };
}

/** 格子の各プローブ位置（origin 中心、軸ごとに等間隔）。純粋関数。 */
export function probeGridPositions(options = {}) {
  const o = normalizeProbeGridOptions(options);
  const positions = [];
  for (let iy = 0; iy < o.counts[1]; iy++)
    for (let iz = 0; iz < o.counts[2]; iz++)
      for (let ix = 0; ix < o.counts[0]; ix++) {
        positions.push([
          o.origin[0] + (ix - (o.counts[0] - 1) / 2) * o.spacing[0],
          o.origin[1] + (iy - (o.counts[1] - 1) / 2) * o.spacing[1],
          o.origin[2] + (iz - (o.counts[2] - 1) / 2) * o.spacing[2],
        ]);
      }
  return positions;
}

/**
 * プローブ格子を作る。返り値は Group で、子に ReflectionProbe が入る。
 * scene.add(grid) で有効化。捕捉は renderer が1フレーム最大2プローブずつ
 * 進めるので、9個なら5フレームで揃う（それまでは捕捉済みの分だけ効く）。
 * grid.userData.probes で各プローブへ触れる（invalidate 等）。
 */
export function createProbeGrid(options = {}) {
  const o = normalizeProbeGridOptions(options);
  const group = new Group(o.name);
  group.type = 'ProbeGrid';
  const probes = probeGridPositions(o).map((pos, i) => {
    const probe = new ReflectionProbe({
      name: `${o.name}[${i}]`,
      size: o.size,
      blendDistance: o.blendDistance,
      resolution: o.resolution,
      updateMode: o.updateMode,
      updateInterval: o.updateInterval,
      intensity: o.intensity,
      priority: o.priority,
      near: o.near,
      far: o.far,
      boxProjection: o.boxProjection,
      captureHdr: o.captureHdr,
      cubeMap: o.cubeMap,
      cubeFormat: o.cubeFormat,
    });
    if (o.dynamic) probe.dynamicGi = o.dynamic;
    probe.setPosition(pos[0], pos[1], pos[2]);
    group.add(probe);
    return probe;
  });
  group.userData = { ...(group.userData || {}), probes, gridOptions: o };
  return group;
}

/** 格子の全プローブを再捕捉させる（光や配置を変えた後）。 */
export function invalidateProbeGrid(grid) {
  const probes = grid && grid.userData && grid.userData.probes;
  if (!probes) throw new TypeError('invalidateProbeGrid: createProbeGrid の返り値を渡してください。');
  for (const p of probes) p.invalidate();
  return grid;
}

export const GI_STATUS = Object.freeze({
  probeGrid: 'PARTIAL (格子プローブのSH間接光。既定は静的近似、最大2プローブ/オブジェクト)',
  dynamicGi: 'PARTIAL (変化検出+予算内優先再捕捉+時間ブレンド。追従に遅れあり、既定OFF)',
  diffuseGi: 'IMPLEMENTED (PBR拡散と非PBR環境光の両方へプローブ間接光をブレンド)',
  ssaoIndirect: 'PARTIAL (深度プリパスで計算し間接光だけに掛ける。画面空間の近似、透明物は対象外)',
  ssaoFinal: 'IMPLEMENTED (従来の最終色掛けは mode:final で互換維持)',
  volumetricAmbient: 'NOT IMPLEMENTED (ボリュメトリクスの環境散乱は一様値のまま)',
  webgpu: 'NOT IMPLEMENTED (WebGPU側は従来経路)',
});


/* ============================================================
 * 動的GI（2026-12-30 追加、既定OFF）
 *
 * 原理: 毎フレーム全プローブを再捕捉すると重い。代わりに「何が
 * どれだけ変わったか」を前フレームと比較し、変化の大きさと
 * プローブまでの距離から各プローブの優先度スコアを蓄積する。
 * スコアが閾値を超えたプローブだけを、1フレームの予算内で
 * 大きい順に再捕捉する。ゆっくりした変化も蓄積で拾う。
 * 再捕捉結果は前回と時間方向にブレンドする（blend）ため、
 * 切り替わりのちらつきが出にくい代わりに追従は遅れる。
 *
 * 設定の出口: scene.gi = {dynamic:true, budget:1, sensitivity:1,
 * blend:0.35, minInterval:0.2, threshold:0.1, maxAge:0}
 * または createProbeGrid({dynamic:{...}}) / probe.dynamicGi。
 * OFF（既定）では検出自体が走らず、従来の静的と同一。
 * ============================================================ */

export const DEFAULT_DYNAMIC_GI_SETTINGS = Object.freeze({
  enabled: false,
  budget: 1,        // 1フレームに動的再捕捉する最大プローブ数（品質段の上限も効く）
  sensitivity: 1,   // 大きいほど小さい変化でも再捕捉する
  blend: 0.35,      // 新しい捕捉の重み（小さいほど滑らかだが遅れる）
  minInterval: 0.2, // 同じプローブの再捕捉間隔の下限（秒）
  threshold: 0.1,   // 蓄積スコアの発火閾値
  maxAge: 0,        // 秒。0=無効。超えたら変化が無くても再捕捉
});

/** 動的GI設定を正規化する。{dynamic:true} と {enabled:true} の両方を受ける。 */
export function normalizeDynamicGiSettings(o = {}) {
  if (!o || typeof o !== 'object') o = {};
  const d = DEFAULT_DYNAMIC_GI_SETTINGS;
  return {
    enabled: o.enabled === true || o.dynamic === true,
    budget: Math.max(1, Math.min(4, Math.round(clamp(o.budget, 1, 4, d.budget)))),
    sensitivity: clamp(o.sensitivity, 0.1, 10, d.sensitivity),
    blend: clamp(o.blend, 0.05, 1, d.blend),
    minInterval: clamp(o.minInterval, 0, 5, d.minInterval),
    threshold: clamp(o.threshold, 0.001, 10, d.threshold),
    maxAge: clamp(o.maxAge, 0, 3600, d.maxAge),
  };
}

/**
 * 1つの対象（光/物/背景）の変化量。entry は renderer が作る
 * {kind, pos:[x,y,z]|null, values:number[], weight}。
 * 位置の移動と値（色・強さ・大きさ等）の変化を合わせた無次元量。
 * 追加/削除（片方が null）は weight 分の変化として扱う。
 */
export function dynamicGiChangeMagnitude(prev, cur) {
  if (!prev && !cur) return 0;
  if (!prev || !cur) return (cur || prev).weight || 1;
  let m = 0;
  if (prev.pos && cur.pos) {
    m += Math.hypot(cur.pos[0] - prev.pos[0], cur.pos[1] - prev.pos[1], cur.pos[2] - prev.pos[2]) * 0.5;
  }
  const pv = prev.values || [], cv = cur.values || [];
  const n = Math.max(pv.length, cv.length);
  let dv = 0;
  for (let i = 0; i < n; i++) dv += Math.abs((cv[i] || 0) - (pv[i] || 0));
  m += dv * (cur.kind === 'light' ? 0.8 : 0.5);
  return m * (cur.weight || 1);
}

/**
 * 変化がプローブへ与えるスコア。近い変化ほど大きく、感度で倍率。
 * pos が null（方向光・背景など全体に効く変化）は距離減衰なしで
 * 半分に弱める（全プローブが一斉に発火しないように）。
 */
export function dynamicGiScoreForChange(magnitude, changePos, probePos, settings) {
  const s = normalizeDynamicGiSettings(settings);
  if (!(magnitude > 0)) return 0;
  if (!changePos || !probePos) return magnitude * s.sensitivity * 0.5;
  const dist = Math.hypot(changePos[0] - probePos[0], changePos[1] - probePos[1], changePos[2] - probePos[2]);
  return magnitude * s.sensitivity / (1 + dist * 0.35);
}

/**
 * 再捕捉候補から予算内で選ぶ純粋関数。
 * candidates: [{probe, score, reason, lastCaptureTime, hasEnvironment}]
 * 環境が無いプローブは初回捕捉（従来経路）に任せて選ばない。
 * 順序: スコア降順、同点は古い捕捉順。minInterval 未満は待つ。
 */
export function selectDynamicGiRecaptures(candidates, settings, time = 0) {
  const s = normalizeDynamicGiSettings(settings);
  if (!s.enabled || !candidates || !candidates.length) return [];
  return candidates
    .filter(c => c && c.probe && c.hasEnvironment && c.score >= s.threshold
      && time - (c.lastCaptureTime ?? -Infinity) >= s.minInterval)
    .sort((a, b) => (b.score - a.score) || ((a.lastCaptureTime ?? 0) - (b.lastCaptureTime ?? 0)))
    .slice(0, s.budget)
    .map(c => ({ probe: c.probe, score: c.score, reason: c.reason || 'dynamic-change' }));
}
