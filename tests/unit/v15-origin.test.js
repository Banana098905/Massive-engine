// 1.5: Floating Origin のテスト
import test from 'node:test';
import assert from 'node:assert/strict';
import { FloatingOrigin, RigidBodyWorld, Group } from '../../src/index.js';
import { mkGame } from '../helpers/v15.js';

const step = (game, world, n = 1, dt = 1 / 60) => { for (let i = 0; i < n; i++) { game.rigid.step(dt); game.objects.pullPhysics(); if (world) world.update({ force: true, budgetMs: Infinity }); } };

test('[6] API: 絶対座標⇔描画座標の変換・しきい値・snap・フック・引数検証', () => {
  assert.throws(() => new FloatingOrigin({ threshold: 100, snap: 200 }), /snap/); assert.throws(() => new FloatingOrigin({ threshold: 0 }), RangeError);
  const o = new FloatingOrigin({ threshold: 1000, snap: 500 }); const calls = []; const un = o.onShift((dx, dy, dz) => calls.push([dx, dy, dz]));
  assert.equal(o.update(999, 0, 0), false); assert.equal(o.update(1100, 5, -300), true); assert.deepEqual(calls[0], [1000, 0, -500], '各軸が snap(500) の倍数に丸められる');
  assert.deepEqual(o.toWorld(100, 2, 3), [1100, 2, -497]); assert.deepEqual(o.toRender(1100, 2, -497), [100, 2, 3]); assert.equal(o.shifts, 1);
  assert.equal(o.update(100, 0, 0), false, '再配置直後は閾値内'); assert.throws(() => o.update(NaN, 0, 0), RangeError); assert.throws(() => o.shift(Infinity), RangeError);
  un(); o.shift(500); assert.equal(calls.length, 1, '解除したフックは呼ばれない'); assert.equal(o.shift(0, 0, 0), false);
  assert.throws(() => o.onShift(() => o.shift(500)) && o.shift(500), /再入/); // フック内からの再配置は禁止
  const s = o.serialize(); const o2 = new FloatingOrigin({ threshold: 1000, snap: 500 }); o2.restore(s); assert.equal(o2.x, o.x);
  const big = new FloatingOrigin({ axes: 'xz' }); big.update(0, 5000, 0); assert.equal(big.y, 0, '既定は Y を動かさない');
});
test('[6] 遠方座標での Float32 精度: 原点なしだと誤差が出る位置が、原点再配置後は正確に保たれる', () => {
  const abs = 5_000_000.013; const f32 = Math.fround; const errRaw = Math.abs(f32(abs) - abs);
  const o = new FloatingOrigin({ threshold: 1024, snap: 512 }); o.shift(Math.round(abs / 512) * 512, 0, 0); const r = abs - o.x; const errOrigin = Math.abs(f32(r) - r);
  assert.ok(errRaw > 0.01, '原点なし: 誤差 ' + errRaw + ' m'); assert.ok(errOrigin < 1e-5, '原点あり: 誤差 ' + errOrigin + ' m'); assert.ok(Math.abs((r + o.x) - abs) < 1e-9, '絶対座標は Float64 のまま復元できる');
  console.log('    [情報] x=5,000,000.013 の Float32 誤差: 原点なし ' + errRaw.toExponential(2) + ' m / 原点あり ' + errOrigin.toExponential(2) + ' m');
});
test('[7] 物理: 原点再配置の前後で絶対座標の軌跡が変わらない（速度・接触・スリープ・平面を含む）', () => {
  const build = () => {
    const game = mkGame({ origin: { threshold: 1024, snap: 512 }, physics: { fixedTimeStep: 1 / 60 } }); const rb = game.rigid, base = [1.5e6, 0, -2.5e6]; // 最初から遠い所に置く（原点 0 のまま = 描画座標が大きい）
    rb.addBody({ type: 'static', shape: 'plane', normal: [0, 1, 0], offset: 0, friction: 0.6 });
    const hs = [];
    hs.push(rb.addBody({ shape: 'sphere', radius: 0.5, mass: 1, position: [base[0], 3, base[2]], velocity: [6, 2, -4], restitution: 0.4 }));
    hs.push(rb.addBody({ shape: 'box', halfExtents: [0.5, 0.5, 0.5], mass: 2, position: [base[0] + 5, 2, base[2] + 1], angularVelocity: [1, 2, 0.5] }));
    hs.push(rb.addBody({ shape: 'capsule', radius: 0.3, halfLength: 0.6, mass: 1.5, position: [base[0] - 4, 1.5, base[2] + 2], velocity: [1, 0, 3] }));
    for (let k = 0; k < 3; k++) hs.push(rb.addBody({ shape: 'box', halfExtents: [0.5, 0.5, 0.5], mass: 1, position: [base[0] + 10, 0.5 + k * 1.02, base[2] - 6] })); // 積み重ね（接触のウォームスタート）
    return { game, rb, hs };
  };
  const A = build(), B = build();
  // 「ワールド座標が大きい」状況は両者同じ。B は途中で原点を移す。Float64 の物理なので、動かさない A と軌跡を比べられる。
  for (let i = 0; i < 100; i++) { A.rb.step(1 / 60); B.rb.step(1 / 60); }
  const dx = 1_500_000 - 1_500_000 % 512, dz = -2_500_000 - (-2_500_000) % 512; B.game.origin.shift(dx, 0, dz); // snap の倍数
  for (let i = 0; i < 200; i++) { A.rb.step(1 / 60); B.rb.step(1 / 60); }
  let maxErr = 0; for (let k = 0; k < A.hs.length; k++) { const a = A.rb.getPosition(A.hs[k]), b = B.rb.getPosition(B.hs[k]); const e = Math.hypot(a[0] - (b[0] + B.game.origin.x), a[1] - b[1], a[2] - (b[2] + B.game.origin.z)); maxErr = Math.max(maxErr, e); }
  console.log('    [情報] 再配置あり/なしの最大位置差: ' + maxErr.toExponential(2) + ' m'); assert.ok(maxErr < 1e-4, '軌跡のずれ ' + maxErr);
  assert.equal(B.rb.originShifts, 1); const sa = A.rb.getStats(), sb = B.rb.getStats(); assert.equal(sa.sleepingBodies, sb.sleepingBodies, 'スリープ状態も同じ'); A.game.dispose(); B.game.dispose();
});
test('[7] shiftOrigin: 平面の位置・接触点・broadphase（ハッシュ/ツリー）を壊さない', () => {
  for (const bp of ['brute', 'hash', 'tree']) {
    const rb = new RigidBodyWorld({ broadphase: bp }); rb.addBody({ type: 'static', shape: 'plane', normal: [0, 1, 0], offset: 2 });
    const a = rb.addBody({ shape: 'sphere', radius: 0.5, mass: 1, position: [1000, 10, 0] }); for (let i = 0; i < 60; i++) rb.step(1 / 60);
    assert.equal(rb.shiftOrigin(0, 1, 0), 2 + 0 && rb.count > 0 ? rb.shiftOrigin(0, -1, 0) : 0); // 往復しても例外なし
    rb.shiftOrigin(1000, 0, 0); for (let i = 0; i < 200; i++) rb.step(1 / 60); const p = rb.getPosition(a); assert.ok(Math.abs(p[0]) < 1e-6 + 0, bp + ' x=' + p[0]); assert.ok(Math.abs(p[1] - 2.5) < 0.02, bp + ' 平面の上に静止 y=' + p[1]);
    rb.shiftOrigin(0, 5, 0); for (let i = 0; i < 300; i++) rb.step(1 / 60); assert.ok(Math.abs(rb.getPosition(a)[1] - (2.5 - 5)) < 0.05, bp + ' Y 方向の再配置後も平面に追従 y=' + rb.getPosition(a)[1]); rb.dispose();
  }
  const rb = new RigidBodyWorld(); assert.throws(() => rb.shiftOrigin(NaN), RangeError); rb.dispose(); assert.equal(rb.shiftOrigin(1), 0);
});
test('[6][7] Game 統合: ECS Transform・シーン直下のノード・剛体ノード・カメラ・registerNode が同期し、絶対座標は変わらない', () => {
  const game = mkGame({ origin: { threshold: 1024, snap: 512 } }); const o = game.origin; assert.ok(o instanceof FloatingOrigin);
  const e = game.objects.prop({ position: [2000, 3, -1500], body: { shape: 'sphere', radius: 0.5, mass: 1, type: 'kinematic' } }); const n = new Group('free'); n.setPosition(2100, 0, 0); game.sceneGraph.add(n);
  const nested = new Group('nested'); nested.setPosition(5, 0, 0); n.add(nested); const ext = new Group('external'); ext.setPosition(2000, 0, 0); const un = o.registerNode(ext);
  const keep = new Group('keep'); keep.userData.noOriginShift = true; keep.setPosition(7, 7, 7); game.sceneGraph.add(keep);
  const absE = o.toWorld(...game.objects.getPosition(e)), absN = o.toWorld(n.position[0], n.position[1], n.position[2]);
  assert.equal(o.update(2000, 3, -1500), true); const p = game.objects.getPosition(e);
  assert.deepEqual(p, [2000 - o.x, 3, -1500 - o.z]); assert.deepEqual(o.toWorld(...p), absE, 'エンティティの絶対座標は不変');
  assert.deepEqual(o.toWorld(n.position[0], n.position[1], n.position[2]), absN, 'ノードの絶対座標は不変'); assert.equal(nested.position[0], 5, '入れ子の子は親に従う（二重に動かさない）');
  assert.equal(ext.position[0], 2000 - o.x, 'registerNode したノードも同期'); assert.deepEqual(Array.from(keep.position), [7, 7, 7], 'noOriginShift は動かさない');
  const body = game.objects.body(e); assert.ok(Math.abs(game.rigid.getPosition(body)[0] - (2000 - o.x)) < 1e-9, '剛体も同期'); un(); const before = ext.position[0]; o.shift(512); assert.equal(ext.position[0], before, '解除後は動かない');
  game.dispose(); assert.ok(game.origin === null, 'Game#dispose で原点も破棄される');
});
test('[6] StreamingWorld + Origin: チャンクは絶対座標どおり、描画位置は「絶対 - 原点」。高さ・法線・チャンク検索は再配置の前後で同じ', () => {
  const game = mkGame({ origin: { threshold: 600, snap: 256 } }), world = game.createStreamingWorld({ chunkSize: 64, loadRadius: 3, unloadRadius: 5, physicsRadius: 1, workers: false, terrain: { seed: 'o' } });
  world.setCenter([10, 0, 10]); world.flush(); const absX = 300, absZ = 40; const h0 = world.getHeightAt(absX, absZ), c0 = world.getChunkAt(30, 30); const hAbs = world.terrain.heightAt(absX, absZ);
  assert.ok(Math.abs(h0 - hAbs) < 1.5, '読み込み済み/未読み込みどちらでも地形に整合');
  world.setCenter([700, 0, 10]); game.origin.update(700, 0, 10); assert.equal(game.origin.x, 768, '768 = round(700/256)*256'); world.flush();
  for (const c of world.loadedChunks) assert.ok(Math.abs(c.root.position[0] - (c.cx * 64 - 768)) < 1e-12 && Math.abs(c.root.position[2] - (c.cz * 64 - 0)) < 1e-12, 'チャンク ' + c.cx + ',' + c.cz);
  assert.ok(Math.abs(world.getHeightAt(absX - 768, absZ) - world.terrain.heightAt(absX, absZ)) < 1.5); assert.ok(c0 && world.getChunkAt(absX - 768 + 64 * 40, absZ) === null);
  assert.equal(world.getChunkAt(700 - 768, 10).cx, Math.floor(700 / 64), '描画座標で問い合わせても絶対のチャンクが引ける'); assert.ok(world.getStats().origin.shifts >= 1); assert.equal(world.center.x, 700, 'center は絶対座標のまま連続');
  world.dispose(); game.dispose();
});
test('[7] 物理地形 + Origin: 再配置後に落とした球が、再配置前と同じ絶対位置の地面に静止する。再配置直後に地面が消えない', () => {
  const game = mkGame({ origin: { threshold: 400, snap: 128 } }), world = game.createStreamingWorld({ chunkSize: 64, loadRadius: 3, unloadRadius: 5, physicsRadius: 2, workers: false, terrain: { seed: 'phys' } });
  world.setCenter([0, 0, 0]); world.flush(); const drop = (ax, az) => { const x = ax - game.origin.x, z = az - game.origin.z, gy = world.getHeightAt(x, z); const h = game.objects.prop({ position: [x, gy + 6, z], body: { shape: 'obb', halfExtents: [0.5, 0.5, 0.5], mass: 1, friction: 1.5, linearDamping: 0.5 } }); world.entities.track(h); return h; };
  const h1 = drop(20, 20); step(game, world, 240); const p1 = game.objects.getPosition(h1), y1 = p1[1], g1 = world.getHeightAt(p1[0], p1[2]); assert.ok(y1 - g1 > 0.3 && y1 - g1 < 1.2, '再配置前の静止高さ ' + y1 + ' vs ' + (g1 + 0.5));
  world.setCenter([500, 0, 0]); game.origin.update(500, 0, 0); assert.ok(game.origin.x >= 384); world.flush();
  const h2 = drop(500, 20); step(game, world, 1); const gp = world.chunks.size; step(game, world, 240); const p2 = game.objects.getPosition(h2), y2 = p2[1], g2 = world.getHeightAt(p2[0], p2[2]); assert.ok(y2 - g2 > 0.3 && y2 - g2 < 1.2, '再配置後の静止高さ ' + y2 + ' vs ' + (g2 + 0.5)); assert.ok(gp > 0);
  // 再配置の瞬間にもう一度: 静止している球の絶対位置が動かない
  const abs = () => game.origin.toWorld(...game.objects.getPosition(h2)); const a0 = abs(); game.origin.shift(256, 0, 0); world.update({ force: true, budgetMs: Infinity }); step(game, world, 120); const a1 = abs(); assert.ok(Math.hypot(a1[0] - a0[0], a1[1] - a0[1], a1[2] - a0[2]) < 0.02, '再配置で静止物がずれる: ' + a1.map((v, i) => v - a0[i]));
  assert.equal(world.entities.getState(h2), 'active'); world.dispose(); game.dispose();
});
test('[11] 大量 Entity + Origin: 数百の Entity が複数回の再配置・チャンク入れ替えを経ても失われず、絶対座標が連続する', () => {
  const game = mkGame({ origin: { threshold: 300, snap: 128 } }), world = game.createStreamingWorld({ chunkSize: 64, loadRadius: 2, unloadRadius: 3, physicsRadius: 1, workers: false, terrain: { seed: 'ent' } }); world.setCenter([0, 0, 0]); world.flush();
  const hs = []; for (let i = 0; i < 400; i++) { const ax = (i % 20) * 6 - 60, az = Math.floor(i / 20) * 6 - 60; hs.push(game.objects.prop({ position: [ax, world.terrain.heightAt(ax, az) + 2, az] })); world.entities.track(hs[i]); }
  const abs0 = hs.map(h => game.origin.toWorld(...game.objects.getPosition(h))); let shifts = 0;
  for (let k = 1; k <= 12; k++) { const px = k * 120; world.setCenter([px - game.origin.x, 0, 0]); if (game.origin.update(px - game.origin.x, 0, 0)) shifts++; step(game, world, 3); }
  for (let k = 11; k >= 0; k--) { const px = k * 120; world.setCenter([px - game.origin.x, 0, 0]); if (game.origin.update(px - game.origin.x, 0, 0)) shifts++; step(game, world, 3); }
  world.flush(); assert.ok(shifts >= 4, '再配置回数 ' + shifts); assert.equal(world.entities.recs.size, 400, 'Entity は 1 つも失われない'); assert.ok(hs.every(h => game.world.indexOf(h) >= 0));
  let maxD = 0, kinds = { active: 0, frozen: 0, dormant: 0 }; hs.forEach((h, i) => { const a = game.origin.toWorld(...game.objects.getPosition(h)); maxD = Math.max(maxD, Math.hypot(a[0] - abs0[i][0], a[2] - abs0[i][2])); kinds[world.entities.getState(h)]++; });
  console.log('    [情報] 再配置 ' + shifts + ' 回, 往復後の最大位置差 ' + maxD.toFixed(3) + ' m, 状態 ' + JSON.stringify(kinds)); assert.ok(maxD < 2.5, '往復後に元の絶対位置へ戻る（物理で少し動くのは可）: ' + maxD); assert.equal(kinds.active + kinds.frozen + kinds.dormant, 400);
  world.dispose(); game.dispose();
});
