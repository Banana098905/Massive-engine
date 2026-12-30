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
 * 制限（PARTIAL）:
 * - 間接光はプローブ捕捉時点の静的な近似。動く物・動く光の色移りは
 *   再捕捉（updateMode / invalidate）まで追従しない。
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
    });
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
  probeGrid: 'PARTIAL (格子プローブのSH間接光。静的近似・LDR捕捉・最大2プローブ/オブジェクト)',
  diffuseGi: 'IMPLEMENTED (PBR拡散と非PBR環境光の両方へプローブ間接光をブレンド)',
  ssaoIndirect: 'PARTIAL (深度プリパスで計算し間接光だけに掛ける。画面空間の近似、透明物は対象外)',
  ssaoFinal: 'IMPLEMENTED (従来の最終色掛けは mode:final で互換維持)',
  volumetricAmbient: 'NOT IMPLEMENTED (ボリュメトリクスの環境散乱は一様値のまま)',
  webgpu: 'NOT IMPLEMENTED (WebGPU側は従来経路)',
});

