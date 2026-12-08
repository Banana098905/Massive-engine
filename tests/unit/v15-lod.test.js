// 1.5: LOD（ジオモーフィング・隣接 LOD 整合・継ぎ目・ちらつき・クロスフェード）のテスト
import test from 'node:test';
import assert from 'node:assert/strict';
import { TerrainGenerator, buildTerrainArrays, HeightfieldData, sampleHeightfield, LODManager, LODGroup, Geometry, Material, Mesh, Group, Scene, selectLod } from '../../src/index.js';
import { mkGame } from '../helpers/v15.js';

const gen = new TerrainGenerator({ seed: 'seam', heightScale: 120 }); // 起伏を強めにして継ぎ目の誤差が出やすくする
const data = (cx, cz) => gen.generateChunk(cx, cz, { chunkSize: 64, cells: 32 });
const STEPS = [1, 2, 4, 8];

test('[8] 継ぎ目: 隣り合うチャンクの境界の高さ・法線・色が完全に一致する（全 8 近傍）', () => {
  const c = data(5, -3); let checked = 0;
  for (const [dx, dz] of [[1, 0], [0, 1], [1, 1], [-1, 0], [0, -1], [-1, -1], [1, -1], [-1, 1]]) {
    const n = data(5 + dx, -3 + dz), W = 33;
    for (let k = 0; k <= 32; k++) {
      let a = -1, b = -1;
      if (dx === 1 && dz === 0) { a = k * W + 32; b = k * W; } else if (dx === -1 && dz === 0) { a = k * W; b = k * W + 32; } else if (dx === 0 && dz === 1) { a = 32 * W + k; b = k; } else if (dx === 0 && dz === -1) { a = k; b = 32 * W + k; } else continue;
      assert.equal(c.heights[a], n.heights[b]); for (let q = 0; q < 3; q++) { assert.equal(c.normals[a * 3 + q], n.normals[b * 3 + q]); assert.equal(c.colors[a * 3 + q], n.colors[b * 3 + q]); } checked++;
    }
    if (dx && dz) { const a = dz > 0 ? 32 * W : 0, ai = dx > 0 ? a + 32 : a, bi = (dz > 0 ? 0 : 32 * W) + (dx > 0 ? 0 : 32); assert.equal(c.heights[ai], n.heights[bi], '角の頂点'); }
  }
  assert.ok(checked >= 4 * 33);
});
test('[8] ジオモーフィング: t=1 のとき、細かい LOD の全頂点（スカート含む）が 1 段粗い LOD の面の上にある（ひび割れが生じない）', () => {
  const d = data(2, 7);
  for (let l = 0; l < 3; l++) {
    const fine = buildTerrainArrays(d, STEPS[l], { morphStep: STEPS[l + 1] }), ms = STEPS[l + 1], K = 32 / ms, hs = new Float32Array((K + 1) * (K + 1));
    for (let j = 0; j <= K; j++) for (let i = 0; i <= K; i++) hs[j * (K + 1) + i] = d.heights[(j * ms) * 33 + i * ms];
    const hf = new HeightfieldData({ heights: hs, nx: K, nz: K, cell: d.cell * ms }); const n = 32 / STEPS[l] + 1; let maxErr = 0, nonZero = 0;
    for (let v = 0; v < n * n; v++) { const x = fine.positions[v * 3], z = fine.positions[v * 3 + 2], y = fine.positions[v * 3 + 1] + fine.morph[v]; assert.ok(sampleHeightfield(hf, x, z)); const e = Math.abs(y - sampleHeightfield.call(null, hf, x, z) * 0 - hfH(hf, x, z)); maxErr = Math.max(maxErr, e); if (Math.abs(fine.morph[v]) > 1e-6) nonZero++; }
    assert.ok(maxErr < 2e-4, 'LOD' + l + ' → ' + (l + 1) + ' の最大誤差 ' + maxErr); assert.ok(nonZero > 0, '粗い LOD と形が違う頂点がある（morph が働く）');
    for (let v = n * n; v < fine.positions.length / 3; v++) assert.ok(isFinite(fine.morph[v])); // スカート頂点
    for (let j = 0; j < n; j += ms / STEPS[l]) for (let i = 0; i < n; i += ms / STEPS[l]) assert.ok(Math.abs(fine.morph[j * n + i]) < 1e-4, '粗い格子点の頂点は動かない');
  }
  assert.equal(buildTerrainArrays(d, 8, { morphStep: 0 }).morph, null, '最も粗い LOD は morph なし'); assert.equal(buildTerrainArrays(d, 2).morph, null, 'morphStep 未指定なら morph なし（1.4 と同じ配列）');
  assert.throws(() => buildTerrainArrays(d, 3), RangeError);
});
const hfH = (hf, x, z) => { sampleHeightfield(hf, x, z); return hfS(); };
import { _S } from '../../src/collision/heightfield.js';
const hfS = () => _S.h;
test('[8] 隣接チャンクの境界（LOD が違っても）: 細かい側の境界頂点を t=1 で粗い側の辺へ寄せると、粗い側の境界線上に乗る', () => {
  const a = data(0, 0), b = data(1, 0); // a: LOD0（東辺 x=64）、b: LOD1（西辺 x=0）
  const fa = buildTerrainArrays(a, 1, { morphStep: 2 }), cb = buildTerrainArrays(b, 2); const n = 33, m = 17; let maxErr = 0;
  for (let j = 0; j < n; j++) { const va = j * n + 32, z = fa.positions[va * 3 + 2], ya = fa.positions[va * 3 + 1] + fa.morph[va]; const jj = z / (a.cell * 2), j0 = Math.min(Math.floor(jj), m - 2), t = jj - j0; const yb = cb.positions[(j0 * m) * 3 + 1] * (1 - t) + cb.positions[((j0 + 1) * m) * 3 + 1] * t; maxErr = Math.max(maxErr, Math.abs(ya - yb)); }
  assert.ok(maxErr < 2e-4, '境界のずれ ' + maxErr);
});
test('[9] ジオモーフィングの範囲: LOD 切り替え距離（ヒステリシス込み）では t=1 になり、切り替え時に形が飛ばない（速度スケール込み）', () => {
  const game = mkGame(), w = game.createStreamingWorld({ chunkSize: 64, workers: false, lodHysteresis: 0.12 });
  for (const scale of [1, 1.25, 1.5]) {
    w._lodScale = scale;
    for (let l = 0; l < w.lodDistances.length; l++) { const r = w._morphRange(l), thrDown = w.lodDistances[l] * (1 - 0.12) / scale; assert.ok(r[0] < r[1]); assert.ok(r[1] <= thrDown + 1e-9, 'LOD' + l + ' scale' + scale + ': モーフ終了 ' + r[1] + ' ≤ 切り替え ' + thrDown); assert.ok(r[0] >= (l ? w.lodDistances[l - 1] / scale : 0) - 1e-9); }
  }
  assert.equal(w._morphRange(w.lodDistances.length), null); w.options.geomorph = false; assert.equal(w._morphRange(0), null); w.dispose(); game.dispose();
});
test('[8] 隣接 LOD 差の制限: 読み込み済みの隣り合うチャンクの LOD 差が常に 1 以内（カメラを大きく動かしても）', () => {
  const game = mkGame(), w = game.createStreamingWorld({ chunkSize: 64, loadRadius: 7, unloadRadius: 9, maxLoadedChunks: 400, workers: false, lodMinDwellFrames: 0, lodSpeedFactor: 0, physicsRadius: 0.5 });
  const viol = () => { let v = 0, maxDiff = 0; for (const c of w.loadedChunks) for (const [dx, dz] of [[1, 0], [0, 1], [1, 1], [1, -1]]) { const n = w.getChunk(c.cx + dx, c.cz + dz); if (n && n.loaded) { const d = Math.abs(c.lod - n.lod); maxDiff = Math.max(maxDiff, d); if (d > 1) v++; } } return { v, maxDiff }; };
  let worst = 0, sawMulti = false; for (const x of [0, 40, 130, 300, 500, 90, 0]) { w.setCenter([x, 0, 20]); w.flush(); w.flush(); const r = viol(); worst = Math.max(worst, r.maxDiff); assert.equal(r.v, 0, 'x=' + x + ' で LOD 差 2 以上の隣接が ' + r.v); const lv = new Set(w.loadedChunks.map(c => c.lod)); if (lv.size >= 3) sawMulti = true; }
  assert.ok(sawMulti, 'テストが意味を持つよう、複数の LOD が混在する状況になっている'); assert.ok(w.getStats().counters.lodNeighborClamps >= 0);
  // 比較: 制限を切ると 2 以上の差が出うる
  const g2 = mkGame(), w2 = g2.createStreamingWorld({ chunkSize: 64, loadRadius: 7, unloadRadius: 9, maxLoadedChunks: 400, workers: false, lodMinDwellFrames: 0, lodSpeedFactor: 0, neighborLodLimit: false, lodDistances: [30, 60, 90], physicsRadius: 0.5 });
  w2.setCenter([0, 0, 0]); w2.flush(); w2.flush(); let md = 0; for (const c of w2.loadedChunks) for (const [dx, dz] of [[1, 0], [0, 1]]) { const n = w2.getChunk(c.cx + dx, c.cz + dz); if (n && n.loaded) md = Math.max(md, Math.abs(c.lod - n.lod)); }
  console.log('    [情報] 制限あり最大差 ' + worst + ' / 制限なし（LOD 距離を詰めた条件）最大差 ' + md); w.dispose(); w2.dispose(); game.dispose(); g2.dispose();
});
test('[9] LOD 切り替えのちらつき: 境界付近で ±3% 往復しても切り替えは増えない（ヒステリシス・最短保持）。無効化すると多発する', () => {
  const run = opts => {
    const game = mkGame(), w = game.createStreamingWorld(Object.assign({ chunkSize: 64, loadRadius: 5, unloadRadius: 7, workers: false, lodSpeedFactor: 0, physicsRadius: 0.5, props: false }, opts));
    w.setCenter([0, 0, 0]); w.flush(); const target = w.getChunk(3, 0); const thr = w.lodDistances[0]; let sw = 0; w.on('lodChanged', e => { if (e.chunk === target) sw++; });
    const x0 = 3 * 64 - thr; // チャンク(3,0)の西端から thr だけ離れた位置が境界
    for (let f = 0; f < 600; f++) { const wob = 1 + 0.03 * Math.sin(f * 0.7); w.setCenter([3 * 64 - thr * wob, 0, 20]); w.update({ force: true, budgetMs: Infinity, dt: 1 / 60 }); }
    const n = sw; w.dispose(); game.dispose(); void x0; return n;
  };
  const on = run({}), off = run({ lodHysteresis: 0, lodMinDwellFrames: 0 }); console.log('    [情報] 600 フレームでの切り替え回数: 既定 ' + on + ' / ヒステリシス・最短保持なし ' + off);
  assert.ok(on <= 2, '既定の切り替え回数 ' + on); assert.ok(off >= 20, '対照（無効化）で多発すること: ' + off);
  assert.equal(selectLod(100, [100], 0, 0.12), 0, 'ヒステリシス内では維持'); assert.equal(selectLod(113, [100], 0, 0.12), 1); assert.equal(selectLod(95, [100], 1, 0.12), 1); assert.equal(selectLod(85, [100], 1, 0.12), 0);
});
test('[9] 移動速度連動の LOD: 速く動くほど LOD が粗くなる方向へ滑らかに変化し、止まると戻る', () => {
  const game = mkGame(), w = game.createStreamingWorld({ chunkSize: 64, loadRadius: 5, unloadRadius: 7, workers: false, physicsRadius: 0.5 }); w.setCenter([0, 0, 0]); w.flush();
  assert.equal(w.lodScale, 1); w.velocity.x = 60; for (let i = 0; i < 200; i++) w._lodStep(true); const fast = w.lodScale; assert.ok(fast > 1.3 && fast <= 1.5 + 1e-9, 'fast scale ' + fast);
  w.velocity.x = 0; for (let i = 0; i < 200; i++) w._lodStep(true); assert.ok(w.lodScale < 1.05, 'stopped scale ' + w.lodScale); w.dispose(); game.dispose();
});
test('[9] LODGroup クロスフェード: 切り替え中は旧メッシュ（フェードアウト）と新メッシュ（フェードイン）が重なり、完了後に旧メッシュが消える', () => {
  const scene = new Scene(), mat = new Material({ color: 0xffffff }), A = Geometry.box(1, 1, 1), B = Geometry.sphere(0.5, 8, 6), mesh = new Mesh(A, mat); mesh.setPosition(0, 0, 0); scene.add(mesh);
  const mgr = new LODManager(); const g = mgr.register(mesh, [{ geometry: A, distance: 0 }, { geometry: B, distance: 50 }], { crossfadeFrames: 5, dwellFrames: 0, dynamic: true }); scene.updateMatrices();
  mgr.update(0, 0, 10); assert.equal(g.level, 0); assert.equal(scene.children.length, 1, '初回はフェードしない'); assert.equal(mesh.fade === undefined || mesh.fade === null, true);
  mgr.update(0, 0, 100); assert.equal(g.level, 1); assert.equal(mesh.geometry, B); assert.equal(scene.children.length, 2, 'ゴースト（旧メッシュ）が追加される'); const ghost = g.ghost; assert.equal(ghost.geometry, A); assert.equal(ghost.fadeOut, true); assert.equal(mesh.fade, 0);
  assert.equal(ghost.castShadow, false); assert.equal(mgr.stats.fading, 1); mesh.setPosition(3, 0, 0); const fades = []; for (let i = 0; i < 4; i++) { mgr.update(0, 0, 100); fades.push(mesh.fade); }
  assert.ok(fades.every((v, i) => i === 0 || v > fades[i - 1]) && fades[0] > 0 && fades[3] < 1, 'fade が単調に増える: ' + fades); assert.equal(ghost.fade, mesh.fade, '旧新で fade 値は同じ（シェーダが補完的なディザを選ぶ）'); assert.equal(ghost.position[0], 3, 'ゴーストは本体に追従');
  mgr.update(0, 0, 100); assert.equal(scene.children.length, 1, '完了後にゴーストが消える'); assert.ok(mesh.fade === null && g.ghost === null && mgr.stats.fading === 0);
  for (let i = 0; i < 10 && g.level !== 0; i++) mgr.update(0, 0, 10); // 動的で遠いグループは評価が間引かれる（farEvalInterval）ので数フレーム待つ
  assert.equal(g.level, 0); assert.equal(scene.children.length, 2); mgr.unregister(g); assert.equal(scene.children.length, 1, '登録解除でゴーストも片付く'); assert.ok(mesh.fade === null);
  const t = new Mesh(A, new Material({ transparent: true, opacity: 0.5 })); scene.add(t); const m2 = new LODManager(); const g2 = m2.register(t, [{ geometry: A, distance: 0 }, { geometry: B, distance: 50 }], { crossfadeFrames: 5, dwellFrames: 0, dynamic: true }); scene.updateMatrices(); m2.update(0, 0, 10); m2.update(0, 0, 100); assert.equal(g2.ghost, null, '半透明はディザできないのでクロスフェードしない');
  const m3 = new LODManager(); const o = new Mesh(A, mat); scene.add(o); const g3 = m3.register(o, [{ geometry: A, distance: 0 }, { geometry: B, distance: 50 }], { dwellFrames: 0, dynamic: true }); scene.updateMatrices(); m3.update(0, 0, 10); const n0 = scene.children.length; m3.update(0, 0, 100); assert.equal(scene.children.length, n0, '既定（crossfadeFrames=0）は 1.4 と同じ即時切り替え'); void g3; void LODGroup; void Group;
});
