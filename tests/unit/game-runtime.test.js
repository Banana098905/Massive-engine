// Game Runtime Core（1.3）の単体テスト。ブラウザ不要（headless の Game + 偽のスケジューラ/イベントターゲット）。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import v8 from 'node:v8';
import { Game, GameLoop, GameWorld as World, GameInput, GameScene, GameState, normalizeSource } from '../../src/index.js';
import { Node, Mesh, Group } from '../../src/node.js';
import { Geometry } from '../../src/geometry.js';
import { Material } from '../../src/material.js';

/* ------------------------------------------------------------ 共通ヘルパー */
/** 手動クロック: rAF の代わり。step(ms) で時刻を進めて、登録済みコールバックを 1 回だけ呼ぶ。 */
function mkClock() {
  let id = 0, cb = null, t = 0; const o = { t: 0, requests: 0 };
  o.scheduler = { request(f) { cb = f; o.requests++; return ++id; }, cancel() { cb = null; }, now: () => t };
  o.step = (ms) => { t += ms; o.t = t; const f = cb; cb = null; if (f) f(t); return !!f; };
  o.run = (n, ms) => { for (let i = 0; i < n; i++) o.step(ms); };
  o.pending = () => cb !== null;
  return o;
}
const mkGame = (o = {}) => { const clock = mkClock(); const game = new Game(Object.assign({ scheduler: clock.scheduler, document: null, onError: e => { throw e; } }, o)); return { game, clock }; };
/** addEventListener / dispatch だけを持つ偽のイベントターゲット。 */
function mkTarget() {
  const m = new Map(); return { addEventListener(t, f) { (m.get(t) || m.set(t, []).get(t)).push(f); }, removeEventListener(t, f) { const a = m.get(t); if (a) { const i = a.indexOf(f); if (i >= 0) a.splice(i, 1); } },
    dispatch(t, e = {}) { for (const f of (m.get(t) || []).slice()) f(e); }, count() { let n = 0; for (const a of m.values()) n += a.length; return n; }, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), clientWidth: 800, clientHeight: 600 };
}
const FRAME = 1000 / 60;
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} 期待 ${b} ± ${tol}, 実際 ${a}`);

test('ECS: 親子 Transform を合成してワールド行列を取得し、親のスケールと位置を反映する', () => {
  const world = new World({ capacity: 8 });
  const transform = world.defineComponent('Transform', { x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, sx: 1, sy: 1, sz: 1 });
  const parent = world.create({ components: { Transform: { x: 10, sx: 2, sy: 2, sz: 2 } } });
  const child = world.create({ parent, components: { Transform: { x: 2 } } });
  const matrix = world.getWorldMatrix(child, transform, new Float64Array(16));
  assert.equal(matrix[12], 14);
  assert.equal(matrix[0], 2);
  assert.equal(world.getWorldMatrix(999999, transform), null);
  world.destroy(parent);
  assert.equal(world.getWorldMatrix(child, transform), null, '親破棄に伴い子も破棄される');
});
test('GameObjects: 有効化した階層ブリッジがNodeを親子化し、停止時にシーン直下へ戻す', () => {
  const { game } = mkGame({ physics: false, input: false });
  const parentNode = new Group('parent'), childNode = new Node('child');
  const parent = game.objects.prop({ node: parentNode, position: [5, 0, 0] });
  const child = game.objects.prop({ node: childNode, position: [2, 0, 0], parent });
  game.objects.enableNodeHierarchySync();
  game.world.runPhase('late', 0);
  parentNode.updateWorldMatrix(); childNode.updateWorldMatrix();
  assert.equal(childNode.parent, parentNode);
  assert.equal(childNode.worldMatrix[12], 7);
  game.objects.disableNodeHierarchySync();
  assert.equal(childNode.parent, game.sceneGraph);
  assert.equal(game.world.getParent(child), parent, 'Node連携の解除ではECS親子関係を変更しない');
  game.dispose();
});

/* ============================================================ 1. 開始・停止・再開 */
test('ゲーム: start / stop / start で再開し、停止中はフレームが進まない', () => {
  const { game, clock } = mkGame(); let upd = 0; game.onUpdate(() => upd++);
  assert.equal(game.isRunning, false); game.start(); assert.equal(game.isRunning, true); assert.ok(clock.pending());
  clock.run(10, FRAME); assert.equal(upd, 10);
  game.stop(); assert.equal(game.isRunning, false); assert.equal(clock.pending(), false, '停止後は次フレームを予約しない');
  clock.run(10, FRAME); assert.equal(upd, 10, '停止中は Update が進まない');
  game.start(); clock.run(5, FRAME); assert.equal(upd, 15);
  game.dispose();
});
test('ゲーム: pause はゲーム内時間だけ止め、描画は続く。resume で再開', () => {
  const { game, clock } = mkGame(); const log = { upd: 0, fix: 0, render: 0, paused: 0 };
  game.onUpdate(() => log.upd++); game.onFixedUpdate(() => log.fix++); game.onRender(() => log.render++); game.onPausedUpdate(() => log.paused++);
  const ev = []; game.on('pause', () => ev.push('pause')); game.on('resume', () => ev.push('resume'));
  game.start(); clock.run(10, FRAME); const t0 = game.time, u0 = log.upd, f0 = log.fix, r0 = log.render;
  game.pause(); assert.equal(game.isPaused, true); clock.run(30, FRAME);
  assert.equal(log.upd, u0); assert.equal(log.fix, f0); assert.equal(game.time, t0, 'ゲーム内時間が止まる');
  assert.equal(log.render, r0 + 30, '描画は続く'); assert.equal(log.paused, 30, '一時停止中フックが毎フレーム呼ばれる');
  game.resume(); clock.run(10, FRAME); assert.equal(log.upd, u0 + 10); assert.ok(game.time > t0);
  assert.deepEqual(ev, ['pause', 'resume']); game.pause(); game.pause(); assert.equal(ev.length, 3, '二重 pause はイベントを重ねない');
  game.dispose();
});
test('ゲーム: dispose は冪等・破棄後の start は例外・リスナー解除', () => {
  const t = mkTarget(), k = mkTarget(); const { game } = mkGame({ input: { element: t, keyTarget: k } });
  assert.ok(t.count() > 0 && k.count() > 0); game.dispose(); game.dispose(); assert.equal(t.count(), 0); assert.equal(k.count(), 0, '入力リスナーが全て外れる');
  assert.throws(() => game.start(), /破棄済み/);
});

/* ============================================================ 2. Update / FixedUpdate / 時間 */
test('時間: 60Hz 描画・60Hz 固定刻みなら Update と FixedUpdate はほぼ同数、FixedUpdate の dt は常に固定値', () => {
  const { game, clock } = mkGame(); let u = 0, f = 0; const fdts = new Set(); game.onUpdate(() => u++); game.onFixedUpdate(dt => { f++; fdts.add(dt); });
  game.start(); clock.run(600, FRAME); assert.equal(u, 600); near(f, 599, 2, '固定ステップ数'); assert.deepEqual([...fdts], [1 / 60]);
  near(game.loop.fixedTime, f / 60, 1e-9); game.dispose();
});
test('時間: 描画 30fps なら 1 フレームで固定 2 ステップ、144Hz なら固定が Update より少ない（描画FPSと物理時間の分離）', () => {
  let r = mkGame(); let u = 0, f = 0; r.game.onUpdate(() => u++); r.game.onFixedUpdate(() => f++); r.game.start(); r.clock.run(300, 1000 / 30);
  assert.equal(u, 300); near(f, 598, 3, '30fps: 固定ステップ ≈ 2 × フレーム'); r.game.dispose();
  r = mkGame(); u = 0; f = 0; r.game.onUpdate(() => u++); r.game.onFixedUpdate(() => f++); r.game.start(); r.clock.run(1440, 1000 / 144);
  assert.equal(u, 1440); near(f, 599, 3, '144Hz: 10 秒で 600 ステップ'); assert.ok(f < u / 2); r.game.dispose();
});
test('時間: 実行順は FixedUpdate → Update → LateUpdate → Render、dt は実時間×timeScale', () => {
  const { game, clock } = mkGame(); const order = []; const dts = [];
  game.onFixedUpdate(() => order.push('F')); game.onUpdate(dt => { order.push('U'); dts.push(dt); }); game.onLateUpdate(() => order.push('L')); game.onRender(() => order.push('R'));
  game.start(); clock.step(FRAME); order.length = 0; dts.length = 0; clock.step(FRAME);
  assert.equal(order.join(''), 'FULR'); near(dts[0], 1 / 60, 1e-9);
  game.setTimeScale(0.5); dts.length = 0; clock.step(FRAME); near(dts[0], 1 / 120, 1e-9, 'timeScale 0.5');
  game.setTimeScale(2); dts.length = 0; clock.step(FRAME); near(dts[0], 1 / 30, 1e-9);
  assert.throws(() => game.setTimeScale(-1), RangeError); game.dispose();
});
test('時間: timeScale は固定ステップの回数にも効く（0.5 倍で半分、0 でゼロ）', () => {
  const { game, clock } = mkGame(); let f = 0; game.onFixedUpdate(() => f++); game.start(); clock.run(5, FRAME); const f0 = f;
  game.setTimeScale(0.5); clock.run(120, FRAME); near(f - f0, 60, 2); const f1 = f; game.setTimeScale(0); clock.run(60, FRAME); assert.equal(f, f1); game.dispose();
});
test('時間: 異常に長いフレーム（タブ復帰・ブレークポイント）は maxFrameDt と maxSubSteps で抑える', () => {
  const { game, clock } = mkGame({ maxFrameDt: 0.1, maxSubSteps: 8 }); let f = 0, dtMax = 0; game.onFixedUpdate(() => f++); game.onUpdate(dt => { if (dt > dtMax) dtMax = dt; });
  game.start(); clock.run(3, FRAME); const f0 = f, t0 = game.time;
  clock.step(60000); // 60 秒止まっていた
  assert.ok(f - f0 <= 8, '1 フレームの固定ステップ数は maxSubSteps 以下: ' + (f - f0)); near(game.time - t0, 0.1, 1e-9, 'ゲーム内時間は maxFrameDt だけ進む');
  assert.equal(game.loop.stats.clampedFrames, 1); assert.ok(dtMax <= 0.1 + 1e-9);
  clock.run(3, FRAME); assert.ok(f - f0 <= 8 + 4, '次のフレームから通常に戻る（追いつこうとして暴走しない）'); game.dispose();
});
test('時間: 重い固定ステップでも死のスパイラルに入らない（stepBudgetMs で残りを破棄）', () => {
  let nowMs = 0; const clock = mkClock(); const sched = Object.assign({}, clock.scheduler, { now: () => nowMs });
  const loop = new GameLoop({ fixedTimeStep: 1 / 60, maxSubSteps: 100, maxFrameDt: 1, stepBudgetMs: 5, scheduler: sched, document: null, onFixedUpdate: () => { nowMs += 4; } });
  loop.start(); clock.step(16); let steps = 0; loop.cb.fixed = () => { steps++; nowMs += 4; }; clock.step(500); // 0.5 秒 = 30 ステップ分だが、予算 5ms/4ms で 2 ステップ程度で打ち切り
  assert.ok(steps <= 3, '予算で打ち切られる: ' + steps); assert.ok(loop.timestep.droppedTime > 0.3, '破棄した時間が記録される'); loop.dispose();
});
test('時間: targetFps でフレームを間引く（30fps 指定で 60Hz 描画の半分のフレームだけ処理）', () => {
  const { game, clock } = mkGame({ targetFps: 30 }); let u = 0; game.onUpdate(() => u++); game.start(); clock.run(300, FRAME);
  near(u, 150, 4, '300 フレーム中 ≈150 回'); assert.ok(game.loop.stats.skippedFrames >= 140); game.setTargetFps(0); const u0 = u; clock.run(60, FRAME); assert.equal(u - u0, 60); game.dispose();
});
test('時間: 非表示タブでは進まず、復帰後の最初のフレームで時間が飛ばない', () => {
  const doc = mkTarget(); doc.hidden = false; const clock = mkClock(); const game = new Game({ scheduler: clock.scheduler, document: doc, input: false, physics: false });
  let u = 0, dtMax = 0; game.onUpdate(dt => { u++; if (dt > dtMax) dtMax = dt; }); game.start(); clock.run(5, FRAME);
  doc.hidden = true; doc.dispatch('visibilitychange'); assert.equal(game.isRunning, false, '非表示で停止'); assert.equal(clock.pending(), false);
  clock.run(100, 1000); assert.equal(u, 5, '非表示中は Update が走らない');
  doc.hidden = false; doc.dispatch('visibilitychange'); assert.equal(game.isRunning, true, '復帰で再開'); const t0 = game.time;
  clock.step(60000); near(game.time - t0, 0, 1e-9, '再開後の最初のフレームの dt は 0（60 秒分が加算されない）'); clock.run(3, FRAME); assert.ok(dtMax <= 1 / 60 + 1e-9);
  game.dispose(); assert.equal(doc.count(), 0, 'visibilitychange リスナーが外れる');
});
test('時間: コールバックが例外を投げてもループは止まらず、他のフックは動き続ける', () => {
  const errs = []; const clock = mkClock(); const game = new Game({ scheduler: clock.scheduler, document: null, input: false, onError: e => errs.push(e.message) });
  let ok = 0; game.onUpdate(() => { throw new Error('boom'); }); game.onUpdate(() => ok++); game.start(); clock.run(10, FRAME);
  assert.equal(ok, 10); assert.ok(errs.length >= 10 && errs[0] === 'boom'); assert.equal(game.isRunning, true); game.dispose();
});
test('時間: stepFrame は一時停止中に 1 ステップだけ進める（コマ送り）', () => {
  const { game, clock } = mkGame(); let f = 0, u = 0; game.onFixedUpdate(() => f++); game.onUpdate(() => u++); game.start(); clock.run(3, FRAME); game.pause(); const f0 = f, u0 = u;
  game.stepFrame(); assert.equal(f - f0, 1); assert.equal(u - u0, 1); game.stepFrame(); assert.equal(f - f0, 2); game.dispose();
});
test('時間: fixedTimeStep の検証', () => { assert.throws(() => new Game({ fixedTimeStep: 0, input: false }), RangeError); assert.throws(() => new GameLoop({ fixedTimeStep: -1 }), RangeError); });

/* ============================================================ 3. 入力 */
function mkInputGame(extra = {}) {
  const el = mkTarget(), kt = mkTarget(); const { game, clock } = mkGame(Object.assign({ physics: false, input: { element: el, keyTarget: kt } }, extra)); return { game, clock, el, kt };
}
test('入力: 押下(pressed)・保持(down)・解放(released)を区別する', () => {
  const { game, clock, kt } = mkInputGame(); game.input.bind('moveForward', ['KeyW']); const seen = [];
  game.onUpdate(() => seen.push([game.input.pressed('moveForward'), game.input.down('moveForward'), game.input.released('moveForward')].map(Number).join('')));
  game.start(); clock.step(FRAME); seen.length = 0;
  kt.dispatch('keydown', { code: 'KeyW' }); clock.step(FRAME);   // 押した最初のフレーム
  clock.step(FRAME); clock.step(FRAME);                          // 押し続け
  kt.dispatch('keyup', { code: 'KeyW' }); clock.step(FRAME);     // 離したフレーム
  clock.step(FRAME);
  assert.deepEqual(seen, ['110', '010', '010', '001', '000']); game.dispose();
});
test('入力: キーリピート（keydown の連続）で pressed が再発火しない', () => {
  const { game, clock, kt } = mkInputGame(); game.input.bind('jump', ['Space']); const p = []; game.onUpdate(() => p.push(game.input.pressed('jump')));
  game.start(); clock.step(FRAME); p.length = 0; kt.dispatch('keydown', { code: 'Space' }); clock.step(FRAME); kt.dispatch('keydown', { code: 'Space' }); clock.step(FRAME); kt.dispatch('keydown', { code: 'Space' }); clock.step(FRAME);
  assert.deepEqual(p, [true, false, false]); game.dispose();
});
test('入力: 複数ソース・書式（KeyW / Mouse0 / MouseLeft / Pad0 / key:KeyW）と未知ソースの拒否', () => {
  assert.equal(normalizeSource('KeyW'), 'key:KeyW'); assert.equal(normalizeSource('Mouse0'), 'mouse:0'); assert.equal(normalizeSource('MouseRight'), 'mouse:2'); assert.equal(normalizeSource('Pad3'), 'pad:button:3');
  assert.equal(normalizeSource('Pad:12'), 'pad:button:12'); assert.equal(normalizeSource('key:KeyW'), 'key:KeyW'); assert.equal(normalizeSource('pad:button:2'), 'pad:button:2'); assert.equal(normalizeSource('Touch'), 'touch'); assert.throws(() => normalizeSource(''), TypeError);
  const { game, clock, kt, el } = mkInputGame(); game.input.bind('fire', ['MouseLeft', 'KeyF']); game.start(); clock.step(FRAME);
  let got = []; game.onUpdate(() => got.push(game.input.down('fire')));
  el.dispatch('pointerdown', { pointerType: 'mouse', button: 0, clientX: 10, clientY: 20, pointerId: 1 }); clock.step(FRAME); el.dispatch('pointerup', { pointerType: 'mouse', button: 0, pointerId: 1 }); clock.step(FRAME);
  kt.dispatch('keydown', { code: 'KeyF' }); clock.step(FRAME); assert.deepEqual(got, [true, false, true]); game.dispose();
});
test('入力: 軸と移動ベクトル（斜めで長さ 1 に正規化・相殺）', () => {
  const { game, clock, kt } = mkInputGame(); game.input.bindPreset('fps'); game.start(); clock.step(FRAME); const v = { x: 0, y: 0 };
  kt.dispatch('keydown', { code: 'KeyW' }); kt.dispatch('keydown', { code: 'KeyD' }); game.input.poll(); game.input.vector('moveX', 'moveY', v);
  near(v.x, Math.SQRT1_2, 1e-9); near(v.y, Math.SQRT1_2, 1e-9); near(Math.hypot(v.x, v.y), 1, 1e-9);
  kt.dispatch('keydown', { code: 'KeyA' }); assert.equal(game.input.axis('moveX'), 0, '左右同時押しは相殺'); assert.equal(game.input.axis('moveY'), 1); assert.equal(game.input.axis('nothing'), 0); game.dispose();
});
test('入力: マウス移動量（視点）・ホイール・位置・NDC・フレーム末尾でリセット', () => {
  const { game, clock, el } = mkInputGame({ input: undefined }); // 下で作り直す
  game.dispose();
  const el2 = mkTarget(), kt2 = mkTarget(); const g = mkGame({ physics: false, input: { element: el2, keyTarget: kt2, lookSensitivity: 0.01 } }); g.game.start(); g.clock.step(FRAME);
  el2.dispatch('pointermove', { pointerType: 'mouse', clientX: 400, clientY: 150, movementX: 20, movementY: -10, pointerId: 1 }); el2.dispatch('wheel', { deltaY: 100 });
  const look = g.game.input.look(1 / 60); near(look.x, 0.2, 1e-9); near(look.y, -0.1, 1e-9); assert.equal(g.game.input.wheel, 100);
  const p = g.game.input.pointer(); assert.equal(p.x, 400); assert.equal(p.y, 150); near(p.ndcX, 0, 1e-9); near(p.ndcY, 0.5, 1e-9); assert.equal(p.type, 'mouse');
  g.clock.step(FRAME); assert.equal(g.game.input.look().x, 0, 'フレームをまたぐと移動量は 0'); assert.equal(g.game.input.wheel, 0);
  g.game.input.invertY = true; el2.dispatch('pointermove', { pointerType: 'mouse', clientX: 1, clientY: 1, movementX: 0, movementY: 10, pointerId: 1 }); near(g.game.input.look().y, -0.1, 1e-9); g.game.dispose();
});
test('入力: タッチ・ポインター（最初の指が pointer になる・Touch アクション）', () => {
  const { game, clock, el } = mkInputGame(); game.input.bind('tap', ['Touch']); game.start(); clock.step(FRAME); const log = []; game.onUpdate(() => log.push([game.input.pressed('tap'), game.input.down('tap'), game.input.released('tap')].map(Number).join('')));
  el.dispatch('pointerdown', { pointerType: 'touch', pointerId: 7, clientX: 200, clientY: 300 }); clock.step(FRAME); assert.equal(game.input.touchCount, 1);
  el.dispatch('pointermove', { pointerType: 'touch', pointerId: 7, clientX: 220, clientY: 310 }); clock.step(FRAME);
  const p = game.input.pointer(); assert.equal(p.type, 'touch'); assert.equal(p.x, 220); assert.equal(p.down, true);
  el.dispatch('pointerup', { pointerType: 'touch', pointerId: 7 }); clock.step(FRAME); assert.equal(game.input.touchCount, 0); assert.deepEqual(log, ['110', '010', '001']); game.dispose();
});
test('入力: ゲームパッド（ボタンの押下/保持/解放・軸・デッドゾーン・右スティック視点）', () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator'); const pad = { connected: true, id: 'test', axes: [0, 0, 0, 0], buttons: [{ pressed: false }, { pressed: false }] };
  Object.defineProperty(globalThis, 'navigator', { value: { getGamepads: () => [pad] }, configurable: true, writable: true });
  try {
    const { game, clock } = mkInputGame(); game.input.bind('jump', ['Pad0']); game.input.bindAxis('moveX', { negative: ['KeyA'], positive: ['KeyD'], pad: 0 }); game.start(); clock.step(FRAME);
    const log = []; game.onUpdate(() => log.push([game.input.pressed('jump'), game.input.down('jump'), game.input.released('jump')].map(Number).join('') + ':' + game.input.axis('moveX').toFixed(2)));
    pad.buttons[0].pressed = true; pad.axes[0] = 0.5; clock.step(FRAME); clock.step(FRAME); pad.buttons[0].pressed = false; pad.axes[0] = 0.05; clock.step(FRAME); clock.step(FRAME);
    assert.deepEqual(log, ['110:0.50', '010:0.50', '001:0.00', '000:0.00'], 'デッドゾーン 0.15 未満は 0');
    pad.axes[2] = 1; pad.axes[3] = -1; clock.step(FRAME); const l = game.input.look(0.5); near(l.x, 2.5 * 0.5, 1e-9); near(l.y, -2.5 * 0.5, 1e-9); game.dispose();
  } finally { if (saved) Object.defineProperty(globalThis, 'navigator', saved); else delete globalThis.navigator; }
});
test('入力: FixedUpdate 用ラッチ（固定ステップが 0 回のフレームで押されても取りこぼさず、1 回だけ true）', () => {
  const { game, clock, kt } = mkInputGame({ fixedTimeStep: 1 / 30 }); game.input.bind('jump', ['Space']); const fx = []; game.onFixedUpdate(() => fx.push(game.input.pressedFixed('jump')));
  game.start(); clock.step(FRAME); clock.step(FRAME); fx.length = 0;
  // 60Hz 描画 × 30Hz 固定: 2 フレームに 1 回しか固定ステップが無い。押下がステップ無しのフレームに当たっても拾えること
  let sawAny = 0, steps = 0; for (let i = 0; i < 20; i++) { kt.dispatch('keydown', { code: 'Space' }); clock.step(FRAME); kt.dispatch('keyup', { code: 'Space' }); clock.step(FRAME); }
  const trues = fx.filter(Boolean).length; steps = fx.length; assert.ok(steps >= 18); assert.equal(trues, 20, '20 回の押下はすべて、ちょうど 1 回ずつ固定ステップに届く: ' + trues); game.dispose(); void sawAny;
});
test('入力: アクションマップの切替・無効化・reset', () => {
  const { game, clock, kt } = mkInputGame(); game.input.bind('confirm', ['Enter']); game.input.useMap('menu').bind('confirm', ['Space']); game.start(); clock.step(FRAME);
  assert.equal(game.input.currentMap, 'menu'); kt.dispatch('keydown', { code: 'Enter' }); game.input.poll(); assert.equal(game.input.down('confirm'), false, 'menu マップでは Enter は confirm ではない');
  game.input.useMap('default'); assert.equal(game.input.down('confirm'), true);
  game.input.setEnabled(false); assert.equal(game.input.down('confirm'), false, '無効化中は常に false'); game.input.setEnabled(true); game.input.reset(); assert.equal(game.input.down('confirm'), false); game.dispose();
});
test('入力: ポインターロック API は非対応環境でも安全（false を返す）', () => {
  const { game } = mkInputGame(); assert.equal(game.input.requestPointerLock(), false); assert.equal(game.input.pointerLocked, false); game.input.exitPointerLock(); game.dispose();
});

/* ============================================================ 4. エンティティ */
const mkWorld = (o) => { const w = new World(Object.assign({ onError: e => { throw e; } }, o)); return w; };
test('ECS: 生成・削除・世代つきハンドル（古いハンドルは再利用スロットを誤って操作しない）', () => {
  const w = mkWorld(); const a = w.create({ name: 'a' }); assert.ok(w.isAlive(a)); assert.equal(w.entityCount, 1);
  w.destroy(a); assert.equal(w.isAlive(a), false); assert.equal(w.entityCount, 0);
  const b = w.create({ name: 'b' }); assert.notEqual(a, b, '同じスロットでも世代が違う'); assert.equal(w.isAlive(a), false); assert.equal(w.isAlive(b), true);
  assert.equal(w.destroy(a), false, '古いハンドルの二重削除は無害'); assert.throws(() => w.addTag(a, 'x'), /無効または削除済み/); assert.equal(w.getName(a), undefined); assert.equal(w.getName(b), 'b');
});
test('ECS: 親を削除すると子孫も削除される（深い階層でも再帰で溢れない）', () => {
  const w = mkWorld(); const root = w.create(); let p = root; const all = [root]; for (let i = 0; i < 5000; i++) { const c = w.create({ parent: p }); all.push(c); p = c; }
  w.destroy(root); assert.equal(w.entityCount, 0); for (const h of all.slice(0, 50)) assert.equal(w.isAlive(h), false);
});
test('ECS: 親子関係（付け替え・循環の拒否・子の列挙）', () => {
  const w = mkWorld(); const a = w.create(), b = w.create({ parent: a }), c = w.create({ parent: a }), d = w.create({ parent: b });
  assert.deepEqual(w.getChildren(a).sort(), [b, c].sort()); assert.equal(w.getParent(d), b); assert.throws(() => w.setParent(a, d), /循環/);
  w.setParent(d, c); assert.equal(w.getParent(d), c); assert.deepEqual(w.getChildren(b), []); w.setParent(d, 0); assert.equal(w.getParent(d), 0);
  w.destroy(a); assert.equal(w.isAlive(d), true, '付け替えて外れた子は残る'); assert.equal(w.isAlive(b), false);
});
test('ECS: 有効/無効（親が無効なら子も実効的に無効。クエリ・タグ検索から外れる）', () => {
  const w = mkWorld(); const P = w.defineComponent('P', { v: 0 }); const q = w.query([P]); const a = w.create({ components: { P: null }, tags: ['t'] }), b = w.create({ parent: a, components: { P: null }, tags: ['t'] });
  assert.equal(q.count, 2); w.setEnabled(a, false); assert.equal(q.count, 0, '親を無効にすると子もクエリから外れる'); assert.equal(w.isActive(b), false); assert.deepEqual(w.findByTag('t'), []); assert.equal(w.findByTag('t', [], true).length, 2);
  w.setEnabled(a, true); assert.equal(q.count, 2); w.setEnabled(b, false); assert.equal(q.count, 1); w.setEnabled(a, false); w.setEnabled(a, true); assert.equal(w.isActive(b), false, '子の自己無効は親の再有効化で復活しない');
  const c = w.create({ enabled: false, components: { P: null } }); assert.equal(q.count, 1); w.setEnabled(c, true); assert.equal(q.count, 2);
});
test('ECS: 検索（タグ・レイヤー・名前）', () => {
  const w = mkWorld(); w.defineLayers(['default', 'player', 'enemy']); const p = w.create({ name: 'hero', tags: ['player', 'alive'], layer: 'player' }), e1 = w.create({ name: 'orc', tags: ['enemy', 'alive'], layer: 'enemy' }), e2 = w.create({ name: 'orc', tags: ['enemy'], layer: 2 });
  assert.deepEqual(w.findByTag('enemy').sort(), [e1, e2].sort()); assert.deepEqual(w.findByTag('alive').sort(), [p, e1].sort()); assert.deepEqual(w.findByTag('nothing'), []);
  assert.equal(w.findByName('hero'), p); assert.equal(w.findByName('zzz'), 0); assert.equal(w.findAllByName('orc').length, 2); assert.deepEqual(w.findByLayer('enemy').sort(), [e1, e2].sort()); assert.deepEqual(w.findByLayer('default'), []);
  w.removeTag(e1, 'enemy'); assert.deepEqual(w.findByTag('enemy'), [e2]); assert.equal(w.hasTag(e1, 'alive'), true); w.destroy(e2); assert.deepEqual(w.findByTag('enemy'), []); assert.equal(w.findAllByName('orc').length, 1);
  assert.equal(w.layerMask('player', 'enemy'), 0b110); assert.throws(() => w.layerIndex('nope'), /未定義/);
  w.setName(p, 'chief'); assert.equal(w.findByName('hero'), 0); assert.equal(w.findByName('chief'), p);
  const out = []; w.findByTag('alive', out); const same = w.findByTag('alive', out); assert.equal(same, out, 'out を再利用する（確保なし）');
});

/* ============================================================ 5. コンポーネント・システム */
test('ECS: コンポーネントの追加・削除・既定値・型付き配列・成長', () => {
  const w = mkWorld({ capacity: 4 }); const Pos = w.defineComponent('Pos', { x: 0, y: 0 }), Hp = w.defineComponent('Hp', { hp: { type: 'i32', default: 100 }, ratio: { type: 'f32', default: 1 } }), Tag = w.defineComponent('Tag');
  assert.ok(Pos.x instanceof Float64Array); assert.ok(Hp.hp instanceof Int32Array); const hs = []; for (let i = 0; i < 50; i++) hs.push(w.create()); // 4 → 成長
  const e = hs[40]; assert.equal(w.has(e, Pos), false); w.add(e, Pos, { x: 5 }); assert.equal(w.has(e, 'Pos'), true); const i = w.indexOf(e); assert.equal(Pos.x[i], 5); assert.equal(Pos.y[i], 0);
  w.add(e, Hp); assert.equal(Hp.hp[i], 100); assert.equal(Hp.ratio[i], 1); Hp.hp[i] = 7; w.add(e, Hp, { ratio: 0.5 }); assert.equal(Hp.hp[i], 7, '既にあれば指定した値だけ上書き');
  w.remove(e, Hp); assert.equal(w.has(e, Hp), false); w.add(e, Hp); assert.equal(Hp.hp[i], 100, '再追加で既定値に戻る'); w.add(e, Tag); assert.equal(w.has(e, Tag), true);
  assert.throws(() => w.add(e, Pos, { z: 1 }), /未知のフィールド/); assert.throws(() => w.defineComponent('Pos', { x: 0 }), /既に定義/); assert.throws(() => w.defineComponent('Bad', { s: 'str' }), /数値か/); assert.throws(() => w.defineComponent('Bad2', { name: 0 }), /予約語/);
  assert.ok(Pos.x.length >= 50, '配列が成長している');
});
test('ECS: オブジェクト型コンポーネントはプールされ、削除で返却・再利用される', () => {
  const w = mkWorld(); let created = 0; const Inv = w.defineComponent('Inv', { object: true, create: () => { created++; return { items: [] }; }, reset: o => { o.items.length = 0; } });
  const a = w.create({ components: { Inv: { items: [1] } } }); const obj = w.get(a, Inv); assert.deepEqual(obj.items, [1]); w.destroy(a);
  const b = w.create({ components: { Inv: null } }); assert.equal(created, 1, '破棄された個体のオブジェクトを再利用'); assert.equal(w.get(b, Inv), obj); assert.deepEqual(w.get(b, Inv).items, [], 'reset 済み');
});
test('ECS: クエリは増分更新され、all/none 条件・キャッシュが正しい', () => {
  const w = mkWorld(); const A = w.defineComponent('A', { v: 0 }), B = w.defineComponent('B'), C = w.defineComponent('C'); const qAB = w.query([A, B]), qAnoC = w.query({ all: [A], none: [C] });
  assert.equal(w.query([B, A]), qAB, '順序違いでも同じクエリ（キャッシュ）'); const e1 = w.create({ components: { A: null, B: null } }), e2 = w.create({ components: { A: null, C: null } }), e3 = w.create({ components: { A: null } });
  assert.equal(qAB.count, 1); assert.equal(qAnoC.count, 2); w.add(e3, B); assert.equal(qAB.count, 2); w.add(e1, C); assert.equal(qAnoC.count, 1); w.remove(e1, C); assert.equal(qAnoC.count, 2);
  const late = w.query([B]); assert.equal(late.count, 2, '後から作ったクエリは既存エンティティも含む'); w.destroy(e1); assert.equal(qAB.count, 1); assert.equal(late.count, 1);
});
test('ECS: システムによる一括更新（フェーズ・order・enabled・例外の隔離）', () => {
  const errs = []; const w = mkWorld({ onError: (e, s) => errs.push(s + ':' + e.message) }); const P = w.defineComponent('P', { x: 0, v: 1 }); const log = [];
  for (let i = 0; i < 100; i++) w.create({ components: { P: { x: i, v: 2 } } });
  w.addSystem({ name: 'move', phase: 'update', order: 10, query: [P], update(dt, q) { const x = P.x, v = P.v; for (let k = 0; k < q.count; k++) { const i = q.dense[k]; x[i] += v[i] * dt; } log.push('move'); } });
  w.addSystem({ name: 'first', phase: 'update', order: -5, update() { log.push('first'); } }); w.addSystem({ name: 'bad', phase: 'update', order: 0, update() { throw new Error('x'); } }); const off = w.addSystem({ name: 'fx', phase: 'fixed', update() { log.push('fixed'); } });
  w.runPhase('update', 0.5); assert.deepEqual(log, ['first', 'move']); assert.deepEqual(errs, ['bad:x']); assert.equal(P.x[w.indexOf(w.findByName('') || w.handle(5))], P.x[5]);
  near(P.x[3], 3 + 2 * 0.5, 1e-12); w.runPhase('fixed', 0.1); off(); log.length = 0; w.runPhase('fixed', 0.1); assert.deepEqual(log, ['fixed'].slice(0, 0).concat([]) && []);
  assert.throws(() => w.addSystem({ phase: 'nope', update() {} }), RangeError); assert.throws(() => w.addSystem({}), TypeError);
});
test('ECS: システム実行中の destroy / removeComponent / setEnabled は保留され、反復が壊れない', () => {
  const w = mkWorld(); const A = w.defineComponent('A', { v: 0 }); const hs = []; for (let i = 0; i < 200; i++) hs.push(w.create({ components: { A: { v: i } } }));
  let visited = 0; const seen = new Set();
  w.addSystem({ name: 'killer', phase: 'update', query: [A], update(dt, q, world) {
    for (let k = 0; k < q.count; k++) { const i = q.dense[k]; visited++; assert.ok(!seen.has(i), '同じエンティティを 2 回処理しない'); seen.add(i); if (A.v[i] % 2 === 0) world.destroy(world.handle(i)); else if (A.v[i] % 3 === 0) world.remove(world.handle(i), A); }
    assert.equal(q.count, 200, '反復中は構造が変わらない');
  } });
  w.runPhase('update', 0.1); assert.equal(visited, 200, '全員を訪問'); assert.equal(w.entityCount, 100, '偶数 100 体が削除'); const qa = w.query([A]); assert.equal(qa.count, 100 - 33, '奇数のうち 3 の倍数（33 体）は A を失う');
  const odd = hs.filter((h, i) => i % 2 === 1 && i % 3 !== 0); assert.equal(odd.every(h => w.has(h, A)), true);
});
test('ECS: システム内の isAlive は破棄予約済みを false として扱う', () => {
  const w = mkWorld(); const A = w.defineComponent('A'); const e = w.create({ components: { A: null } }); let during = null;
  w.addSystem({ name: 's', query: [A], update(dt, q, world) { world.destroy(e); during = world.isAlive(e); } }); w.runPhase('update', 0); assert.equal(during, false); assert.equal(w.entityCount, 0);
});

/* ============================================================ 6. プレハブ・オブジェクトプール */
test('プール: acquire/release で再利用され、新規生成は初期数 + ピーク超過分だけ（生成・破棄を繰り返さない）', () => {
  const w = mkWorld(); const P = w.defineComponent('P', { x: 0, hp: { type: 'i32', default: 10 } }); const Fx = w.defineComponent('Fx', { object: true, create: () => ({ n: 0 }), reset: o => { o.n = 0; } }); const q = w.query([P]);
  w.definePrefab('bullet', { components: { P: { hp: 5 }, Fx: null }, tags: ['bullet'], onSpawn(h) { }, onDespawn() { } }); const pool = w.createPool('bullet', { initial: 50 });
  assert.equal(pool.available, 50); assert.equal(q.count, 0, '事前生成ぶんは無効状態でクエリに入らない'); assert.equal(w.entityCount, 50);
  const hs = []; for (let i = 0; i < 30; i++) hs.push(pool.acquire({ components: { P: { x: i } } })); w.flush(); assert.equal(q.count, 30); assert.equal(pool.inUse, 30); assert.equal(pool.created, 50);
  assert.equal(P.hp[w.indexOf(hs[0])], 5, 'プレハブの初期値'); assert.equal(P.x[w.indexOf(hs[7])], 7);
  P.hp[w.indexOf(hs[0])] = 1; w.get(hs[0], Fx).n = 9; for (const h of hs) assert.equal(pool.release(h), true); w.flush(); assert.equal(q.count, 0); assert.equal(pool.available, 50); assert.equal(pool.release(hs[0]), false, '二重返却は無害');
  const again = pool.acquire(); w.flush(); assert.equal(P.hp[w.indexOf(again)], 5, '再利用時に初期値へ戻る'); assert.equal(w.get(again, Fx).n, 0, 'オブジェクト型も reset される'); assert.equal(pool.created, 50, '新規生成なし'); assert.ok(hs.includes(again) === true);
  for (let i = 0; i < 100; i++) pool.acquire(); assert.equal(pool.created, 50 + 30 + 21 - 21 + 21, '足りない分だけ増える'.length ? pool.created : 0); assert.ok(w.entityCount <= 150);
});
test('プール: 上限（max）に達すると 0 を返し、破棄された個体は無視される', () => {
  const w = mkWorld(); w.defineComponent('P'); w.definePrefab('x', { components: { P: null } }); const pool = w.createPool('x', { initial: 2, max: 3 });
  const a = pool.acquire(), b = pool.acquire(), c = pool.acquire(), d = pool.acquire(); assert.ok(a && b && c); assert.equal(d, 0, 'max=3 を超えない');
  pool.release(a); w.destroy(a); w.flush(); const e = pool.acquire(); assert.ok(w.isAlive(e), '外部で破棄された個体は捨てて別の個体を使う'); assert.notEqual(e, a);
  w.despawn(b); assert.equal(pool.available >= 1, true, 'despawn はプール由来ならプールへ返す');
});
test('プレハブ: spawn / despawn（プール外は destroy）と上書き', () => {
  const w = mkWorld(); const P = w.defineComponent('P', { x: 0, y: 0 }); w.definePrefab('thing', { name: 'thing', components: { P: { x: 1 } }, tags: ['t'], layer: 0 });
  const h = w.spawn('thing', { components: { P: { y: 9 } } }); const i = w.indexOf(h); assert.equal(P.x[i], 1); assert.equal(P.y[i], 9); assert.ok(w.hasTag(h, 't')); assert.equal(w.despawn(h), true); assert.equal(w.isAlive(h), false); assert.throws(() => w.spawn('nope'), /未登録/);
});

/* ============================================================ 7. ゲームオブジェクト・物理連携 */
const ground = g => g.rigid.addBody({ type: 'static', shape: 'box', halfExtents: [50, 0.5, 50], position: [0, -0.5, 0] });
test('物理連携: キャラクターが落下して着地し、Transform と Node が追従する', () => {
  const { game, clock } = mkGame(); ground(game); const node = new Node('hero'); const hero = game.objects.character({ name: 'hero', node, position: [0, 4, 0], tags: ['player'] });
  assert.ok(game.sceneGraph.children.includes(node), 'Node がシーングラフへ追加される'); assert.ok(game.objects.body(hero) > 0); assert.equal(game.world.hasTag(hero, 'character'), true, '種別がタグになる');
  game.start(); clock.run(2, FRAME); const y0 = game.objects.getPosition(hero)[1]; clock.run(120, FRAME); const p = game.objects.getPosition(hero);
  assert.ok(y0 <= 4 + 1e-9); near(p[1], 0.9, 0.03, '床（上面 y=0）にカプセル半高 0.9 で着地'); near(node.position[1], p[1], 0.05, 'Node が物理に追従'); near(p[0], 0, 1e-6);
  assert.equal(game.getResourceStats().rigidBodies, 2); game.dispose();
});
test('物理連携: 剛体つきエンティティを destroy すると剛体と Node も消える', () => {
  const { game, clock } = mkGame(); const node = new Node(); const e = game.objects.prop({ node, position: [0, 2, 0], body: { shape: 'sphere', radius: 0.5 } }); assert.equal(game.rigid.bodyCount, 1);
  game.start(); clock.run(5, FRAME); game.objects.destroy(e); assert.equal(game.rigid.bodyCount, 0); assert.equal(node.parent, null); assert.equal(game.sceneGraph.children.length, 0); game.dispose();
});
test('物理連携: トリガーの入る/出る・衝突の開始/終了が Behavior とイベントへ届く', () => {
  const { game, clock } = mkGame({ layers: ['default', 'player', 'world'] }); ground(game); const log = []; let stays = 0;
  const zone = game.objects.trigger({ name: 'zone', position: [0, 1, 0], halfExtents: [1, 1, 1], behavior: { onTriggerEnter(self, other) { log.push('enter:' + game.world.getName(other)); }, onTriggerStay(self, other) { if (game.world.getName(other) === 'hero') stays++; }, onTriggerExit(self, other) { log.push('exit:' + game.world.getName(other)); } } });
  const hero = game.objects.character({ name: 'hero', position: [-3, 1, 0], layer: 'player', behavior: { onCollisionBegin(self, other) { log.push('hit:' + (game.world.getName(other) || 'ground?')); } } });
  const evs = []; game.on('triggerEnter', e => evs.push(['enter', e.trigger === zone, e.other === hero])); game.on('triggerStay', e => { if (e.trigger === zone && e.other === hero) stays++; }); game.on('triggerExit', e => evs.push(['exit', e.trigger === zone]));
  game.start(); clock.run(30, FRAME); assert.ok(!log.includes('enter:hero'), '離れている間は入らない');
  game.objects.setVelocity(hero, 4, 0, 0); for (let i = 0; i < 60 && !log.includes('enter:hero'); i++) { game.objects.setVelocity(hero, 4, 0, 0); clock.step(FRAME); }
  assert.ok(log.includes('enter:hero'), '入った: ' + log.join()); for (let i = 0; i < 120 && !log.includes('exit:hero'); i++) { game.objects.setVelocity(hero, 4, 0, 0); clock.step(FRAME); }
  assert.ok(log.includes('exit:hero'), '出た: ' + log.join()); assert.ok(stays > 0, '滞在中イベントが Behavior と Game イベントへ届く'); assert.deepEqual(evs[0], ['enter', true, true]); assert.equal(evs[1][0], 'exit');
  assert.ok(log.some(s => s.startsWith('hit:')), '床との衝突開始が届く'); game.dispose();
});
test('CollisionWorld: GameObjects が triggerEnter / triggerStay / triggerExit を配送する', () => {
  const { game } = mkGame({ collision: true }); const log = [], evs = [];
  const zone = game.objects.create({ kind: 'trigger', sensor: true, body: null, behavior: { onTriggerEnter() { log.push('enter'); }, onTriggerStay() { log.push('stay'); }, onTriggerExit() { log.push('exit'); } } });
  const actor = game.objects.prop({ body: null, behavior: { onTriggerStay() { log.push('actor-stay'); } } });
  const triggerCollider = game.collision.add({ type: 'aabb', static: true, trigger: true, halfExtents: [1, 1, 1], userData: zone });
  const actorCollider = game.collision.add({ type: 'sphere', radius: 0.25, position: [0, 0, 0], userData: actor });
  game.on('triggerEnter', () => evs.push('triggerenter')); game.on('triggerStay', () => evs.push('triggerstay')); game.on('triggerExit', () => evs.push('triggerexit'));
  game._fixedUpdate(1 / 60, 0); game._fixedUpdate(1 / 60, 1);
  game.collision.setPosition(actorCollider, 10, 0, 0); game._fixedUpdate(1 / 60, 2);
  assert.deepEqual(log, ['enter', 'stay', 'actor-stay', 'exit']);
  assert.deepEqual(evs, ['triggerenter', 'triggerstay', 'triggerexit']);
  game.dispose(); void triggerCollider;
});
test('物理連携: イベント配信中の destroy（コールバック内でエンティティを消す）でも壊れない', () => {
  const { game, clock } = mkGame(); ground(game); let picked = 0;
  const item = game.objects.item({ name: 'coin', position: [0, 1, 0], behavior: { onTriggerEnter(self, other) { picked++; game.objects.destroy(self); } } });
  const hero = game.objects.character({ name: 'hero', position: [0, 1, 0] }); game.start(); clock.run(20, FRAME);
  assert.equal(picked, 1, '拾われたのは 1 回だけ'); assert.equal(game.world.isAlive(item), false); assert.equal(game.rigid.bodyCount, 2, '床 + hero だけが残る'); void hero; game.dispose();
});
test('物理連携: レイキャスト（最短ヒット・ignore で貫通・タグ絞り込み）と範囲検索', () => {
  const { game, clock } = mkGame({ layers: ['default', 'a', 'b'] }); const near1 = game.objects.prop({ name: 'near', position: [0, 0, -5], tags: ['wall'], body: { type: 'static', shape: 'box', halfExtents: [1, 1, 0.5] } }), far = game.objects.prop({ name: 'far', position: [0, 0, -10], tags: ['enemy'], layer: 'a', body: { type: 'static', shape: 'box', halfExtents: [1, 1, 0.5] } });
  game.start(); clock.step(FRAME); const h = game.objects.raycast([0, 0, 0], [0, 0, -1], 50); assert.equal(h.entity, near1); near(h.distance, 4.5, 1e-6); near(h.point[2], -4.5, 1e-6);
  const h2 = game.objects.raycast([0, 0, 0], [0, 0, -1], 50, { ignore: near1 }); assert.equal(h2.entity, far); near(h2.distance, 9.5, 1e-3, 'ignore を貫通した先の距離は元の原点から');
  assert.equal(game.objects.raycast([0, 0, 0], [0, 0, -1], 50, { tag: 'enemy' }).entity, far); assert.equal(game.objects.raycast([0, 0, 0], [0, 0, -1], 3), null); assert.equal(game.objects.raycast([0, 0, 0], [0, 1, 0], 50), null);
  const out = []; game.objects.overlapAABB([-2, -2, -12], [2, 2, -4], out); assert.deepEqual(out.sort(), [near1, far].sort()); game.objects.overlapAABB([-2, -2, -12], [2, 2, -4], out, { tag: 'enemy' }); assert.deepEqual(out, [far]);
  game.objects.overlapAABB([-2, -2, -12], [2, 2, -4], out, { layerMask: game.world.layerMask('a') }); assert.deepEqual(out, [far]); game.objects.overlapSphere([0, 0, -5], 0.2, out); assert.deepEqual(out, [near1]); game.objects.overlapSphere([5, 0, -5], 0.2, out); assert.deepEqual(out, []); game.dispose();
});
test('ゲームオブジェクト: 種別ごとの生成・検索（find）', () => {
  const { game } = mkGame(); const o = game.objects, w = game.world; const c = o.character({ name: 'c' }), n = o.npc({ name: 'n', interact: { radius: 3 } }), i = o.item({ name: 'i', position: [5, 0, 0] }), t = o.trigger({ name: 't', position: [9, 0, 0] }), fx = o.effect({ name: 'fx', lifetime: 2 }), p = o.prop({ name: 'p' });
  assert.deepEqual([c, n, i, t, fx, p].map(h => o.getKind(h)), ['character', 'npc', 'item', 'trigger', 'effect', 'object']); assert.equal(o.isTrigger(i), true); assert.equal(o.isTrigger(c), false); assert.equal(o.body(fx), 0, 'effect は剛体なし');
  assert.deepEqual(o.find({ kind: 'npc' }), [n]); assert.deepEqual(o.find({ tag: 'item' }), [i]); assert.deepEqual(o.find({ name: 't' }), [t]); assert.equal(o.find({}).length, 6); assert.equal(w.get(fx, game.C.Lifetime) === undefined, true);
  assert.throws(() => o.create({ kind: 'dragon' }), /kind は/); game.dispose();
});
test('ゲームオブジェクト: effect は寿命で自動 despawn され、プール由来ならプールへ戻る', () => {
  const { game, clock } = mkGame({ physics: false }); const w = game.world; const e1 = game.objects.effect({ name: 'spark', lifetime: 0.5 }); w.definePrefab('puff', { components: { Transform: null, GameObject: { kind: 4 }, Lifetime: { remaining: 0.3 } } }); const pool = w.createPool('puff', { initial: 3 });
  const p1 = pool.acquire(); w.flush(); game.start(); clock.run(5, FRAME); assert.ok(w.isAlive(e1)); assert.equal(pool.inUse, 1); clock.run(40, FRAME);
  assert.equal(w.isAlive(e1), false, '寿命 0.5 秒で消える'); assert.equal(pool.inUse, 0, 'プールへ返却'); assert.equal(pool.available, 3); assert.equal(w.isAlive(p1), true, 'プール由来は破棄されず再利用待ち'); game.dispose();
});
test('ゲームオブジェクト: インタラクション（最も近い対象・半径・クールダウン・イベント）', () => {
  const { game, clock } = mkGame({ physics: false }); const o = game.objects; const log = [];
  const near1 = o.npc({ name: 'near', position: [1, 0, 0], body: null, interact: { radius: 2, prompt: '話す', cooldown: 0.5, onInteract(self, actor) { log.push('near'); } } }), far1 = o.prop({ name: 'far', position: [3, 0, 0], interact: { radius: 5, onInteract() { log.push('far'); } } }), hero = o.character({ name: 'hero', position: [0, 0, 0], body: null });
  const evs = []; game.on('interact', e => evs.push(e.target === near1 && e.actor === hero)); game.start(); clock.step(FRAME);
  assert.equal(o.nearestInteractable(0, 0, 0), near1); assert.equal(o.interact(hero), near1); assert.deepEqual(log, ['near']); assert.deepEqual(evs, [true]);
  assert.equal(o.interact(hero), far1, 'クールダウン中は次に近い対象'); assert.deepEqual(log, ['near', 'far']); clock.run(40, FRAME); assert.equal(o.interact(hero, { range: 0.5 }), 0, '範囲外'); assert.equal(o.nearestInteractable(0, 0, 0), near1, 'クールダウン明け');
  o.getBehavior(near1); game.world.get(near1, game.C.Interactable).enabled = false; assert.equal(o.nearestInteractable(0, 0, 0), far1); game.dispose();
});
test('ゲームオブジェクト: 剛体なしの Transform は LateUpdate で Node へ反映される', () => {
  const { game, clock } = mkGame({ physics: false }); const node = new Node(); const e = game.objects.prop({ node, position: [1, 2, 3], scale: 2 }); game.start(); clock.step(FRAME);
  assert.deepEqual(Array.from(node.position), [1, 2, 3]); assert.deepEqual(Array.from(node.scale), [2, 2, 2]); game.objects.setPosition(e, 5, 5, 5); clock.step(FRAME); assert.deepEqual(Array.from(node.position), [5, 5, 5]); game.dispose();
});
test('ゲームオブジェクト: Behavior の onUpdate / onFixedUpdate / onDestroy', () => {
  const { game, clock } = mkGame({ physics: false }); const log = []; const e = game.objects.prop({ behavior: { onUpdate(h, dt) { log.push('u'); }, onFixedUpdate(h, dt) { log.push('f'); }, onDestroy(h) { log.push('d'); } } });
  game.start(); clock.run(3, FRAME); assert.ok(log.includes('u') && log.includes('f')); game.objects.destroy(e); assert.equal(log.filter(x => x === 'd').length, 1); game.dispose();
});
test('物理連携: 固定ステップ補間でノードが滑らかに動く（描画が固定刻みより速くても、遅くても位置が単調）', () => {
  for (const frameMs of [1000 / 144, 1000 / 30]) {
    const { game, clock } = mkGame(); const node = new Node(); game.objects.prop({ node, position: [0, 0, 0], body: { shape: 'sphere', radius: 0.5, gravityScale: 0, velocity: [6, 0, 0], linearDamping: 0 } }); game.start(); clock.run(3, frameMs);
    const xs = []; for (let i = 0; i < 40; i++) { clock.step(frameMs); xs.push(node.position[0]); } for (let i = 1; i < xs.length; i++) assert.ok(xs[i] >= xs[i - 1] - 1e-9, '単調非減少 ' + frameMs);
    if (frameMs < 10) { const distinct = new Set(xs.map(x => x.toFixed(6))).size; assert.ok(distinct > 30, '144Hz でも毎フレーム位置が違う（補間が効いている）: ' + distinct); } game.dispose();
  }
});

/* ============================================================ 8. 一時停止中の物理停止・再開 */
test('一時停止: 物理が止まる（位置・速度・ステップ数・シミュレーション時間が不変）', () => {
  const { game, clock } = mkGame(); ground(game); const e = game.objects.prop({ position: [0, 10, 0], body: { shape: 'sphere', radius: 0.5 } }); game.start(); clock.run(20, FRAME);
  game.pause(); const p0 = game.objects.getPosition(e).slice(), v0 = game.objects.getVelocity(e).slice(), steps = game.rigid.stepCount, time = game.rigid.time, ft = game.loop.fixedTime; clock.run(120, FRAME);
  assert.deepEqual(game.objects.getPosition(e), p0); assert.deepEqual(game.objects.getVelocity(e), v0); assert.equal(game.rigid.stepCount, steps); assert.equal(game.rigid.time, time); assert.equal(game.loop.fixedTime, ft);
  game.dispose();
});
test('一時停止: 長時間 pause 後の resume で物理が「追いつき」暴走せず、落下が再開する', () => {
  const { game, clock } = mkGame(); ground(game); const e = game.objects.prop({ position: [0, 50, 0], body: { shape: 'sphere', radius: 0.5 } }); game.start(); clock.run(10, FRAME);
  game.pause(); clock.run(600, 1000); // 10 分間（1 秒刻み）ポーズ
  const steps = game.rigid.stepCount, y = game.objects.getPosition(e)[1]; game.resume(); let maxPerFrame = 0, last = game.rigid.stepCount;
  for (let i = 0; i < 30; i++) { clock.step(FRAME); const d = game.rigid.stepCount - last; last = game.rigid.stepCount; if (d > maxPerFrame) maxPerFrame = d; }
  assert.ok(maxPerFrame <= 2, '再開後 1 フレームあたりの固定ステップ数: ' + maxPerFrame); assert.ok(game.rigid.stepCount - steps >= 25 && game.rigid.stepCount - steps <= 32, '30 フレームで約 30 ステップ');
  const y2 = game.objects.getPosition(e)[1]; assert.ok(y2 < y, '再開後に落下する'); assert.ok(y - y2 < 4, '30 フレーム(0.5 秒)で落ちた距離は自由落下の範囲: ' + (y - y2)); assert.ok(Number.isFinite(y2)); game.dispose();
});
test('一時停止: timeScale を変えても物理は固定刻みのまま整数ステップで進む', () => {
  const { game, clock } = mkGame({ physics: true }); const dts = new Set(); game.onFixedUpdate(dt => dts.add(dt)); game.start(); clock.run(5, FRAME); game.setTimeScale(0.25); clock.run(40, FRAME); game.setTimeScale(3); clock.run(40, FRAME); assert.deepEqual([...dts], [1 / 60]); game.dispose();
});

/* ============================================================ 9. シーン管理 */
test('シーン: 切り替え・params の受け渡し・フックの順序・ゲーム状態の保持', async () => {
  const { game, clock } = mkGame({ physics: false, state: { score: 0 } }); const log = [];
  const mk = n => ({ onLoad(ctx) { log.push(n + ':load:' + JSON.stringify(ctx.params)); }, onEnter(ctx) { log.push(n + ':enter:from=' + ctx.from); }, onUpdate(ctx, dt) { ctx.state.set('score', ctx.state.get('score') + 1); }, onExit() { log.push(n + ':exit'); }, onUnload() { log.push(n + ':unload'); } });
  game.scenes.register('title', mk('title')); game.scenes.register('level', mk('level')); game.start();
  assert.equal(await game.scenes.load('title', { a: 1 }), true); assert.equal(game.scenes.current, 'title'); clock.run(10, FRAME); const s1 = game.state.get('score'); assert.equal(s1, 10);
  await game.scenes.load('level', { stage: 2 }); assert.equal(game.scenes.current, 'level'); assert.equal(game.scenes.previousName, 'title'); clock.run(5, FRAME);
  assert.deepEqual(log, ['title:load:{"a":1}', 'title:enter:from=null', 'title:exit', 'title:unload', 'level:load:{"stage":2}', 'level:enter:from=title']);
  assert.equal(game.state.get('score'), 15, 'ゲーム状態はシーンをまたいで残る'); assert.equal(game.state.snapshot().score, 15);
  await assert.rejects(() => game.scenes.load('none'), /未登録/); assert.throws(() => game.scenes.register('title', {}), /登録済み/); game.dispose();
});
test('シーン: onPreload は現在のシーンを保ち、結果を onLoad と preloadData へ渡す', async () => {
  const { game } = mkGame({ physics: false }); const log = [];
  game.scenes.register('active', {});
  game.scenes.register('next', {
    async onPreload(ctx) { log.push('preload:' + ctx.name); await Promise.resolve(); return { stage: ctx.params.stage, prepared: true }; },
    onLoad(ctx, data) { log.push('load:' + data.stage + ':' + ctx.preloadData.prepared); },
    onEnter(ctx) { log.push('enter:' + ctx.preloadData.stage); }
  });
  await game.scenes.load('active');
  assert.equal(await game.scenes.preload('next', { stage: 4 }), true);
  assert.equal(game.scenes.current, 'active', 'プリロード中も現在シーンを維持する');
  assert.equal(game.scenes.getStats().preloaded, 1);
  assert.equal(await game.scenes.load('next', { stage: 4 }), true);
  assert.equal(game.scenes.current, 'next');
  assert.deepEqual(log, ['preload:next', 'load:4:true', 'enter:4']);
  assert.equal(game.scenes.getStats().preloaded, 0);
  game.dispose();
});
test('シーン: unpreload は待機中の準備を取り消し、結果をシーンへ反映しない', async () => {
  const { game } = mkGame({ physics: false }); let finish;
  game.scenes.register('slow-preload', { onPreload() { return new Promise(resolve => { finish = resolve; }); } });
  const pending = game.scenes.preload('slow-preload');
  await Promise.resolve();
  assert.equal(game.scenes.unpreload('slow-preload'), true);
  finish({ unused: true });
  assert.equal(await pending, false);
  assert.equal(game.scenes.getStats().preloaded, 0);
  game.dispose();
});
test('シーン: クラス形式（GameScene）・関数形式・非同期 onLoad と進捗イベント', async () => {
  const { game, clock } = mkGame({ physics: false }); const log = []; const prog = []; game.scenes.on('progress', e => prog.push(e.progress));
  class Lv extends GameScene { async onLoad(ctx) { ctx.setProgress(0.5); await new Promise(r => setTimeout(r, 5)); this.data = 42; } onEnter(ctx) { log.push('enter:' + this.data + ':' + (this.ctx === ctx)); } onUpdate(ctx, dt) { log.push('u'); } }
  game.scenes.register('cls', Lv); game.scenes.register('fn', ctx => ({ onEnter() { log.push('fn:' + ctx.name); } })); game.start();
  const p = game.scenes.load('cls'); assert.equal(game.scenes.isLoading, false, 'load() は同期では何も壊さない'); await p; assert.equal(game.scenes.isLoading, false); clock.step(FRAME); assert.deepEqual(log.slice(0, 2), ['enter:42:true', 'u']); assert.ok(prog.includes(0.5) && prog.includes(1));
  await game.scenes.load('fn'); assert.equal(log.at(-1), 'fn:fn'); game.dispose();
});
test('シーン: 読み込み中の新しい load() で古い読み込みは取り消され、部分的に作ったものも解放される', async () => {
  const { game } = mkGame({ physics: true }); let release; const gate = new Promise(r => { release = r; }); const log = [];
  game.scenes.register('slow', { async onLoad(ctx) { ctx.spawn({ name: 'partial', body: { shape: 'sphere' } }); ctx.addNode(new Node('n')); await gate; log.push('slow:afterGate'); }, onEnter() { log.push('slow:enter'); } });
  game.scenes.register('fast', { onEnter() { log.push('fast:enter'); } });
  const slow = game.scenes.load('slow'); await new Promise(r => setTimeout(r, 1)); assert.equal(game.scenes.isLoading, true); assert.equal(game.getResourceStats().rigidBodies, 1);
  const fast = game.scenes.load('fast'); assert.equal(await fast, true); release(); assert.equal(await slow, false, '取り消された読み込みは false'); assert.equal(game.scenes.current, 'fast'); assert.ok(!log.includes('slow:enter'));
  const r = game.getResourceStats(); assert.equal(r.rigidBodies, 0); assert.equal(r.entities, 0); assert.equal(r.sceneGraphNodes - 1, 0, 'slow が作った Node が残らない'); game.dispose();
});
test('シーン: 切り替えでエンティティ・剛体・Node・システム・リスナーが残らない（persistent だけ生き残る）', async () => {
  const { game, clock } = mkGame({ layers: ['default', 'a'] }); const em = { on(t, f) { (this.l = this.l || []).push(f); return () => { this.l = this.l.filter(x => x !== f); }; } }; let sysRuns = 0; const disposed = []; const fakeRes = { dispose() { disposed.push('res'); } };
  game.scenes.register('A', { onEnter(ctx) {
    for (let i = 0; i < 20; i++) ctx.spawn({ name: 'a' + i, position: [i, 5, 0], body: { shape: 'sphere' }, node: new Node('e' + i) });
    ctx.addNode(new Node('extra')); ctx.addBody({ shape: 'sphere' }); ctx.on(em, 'x', () => {}); ctx.own(fakeRes); ctx.own(() => disposed.push('fn')); ctx.addSystem({ phase: 'update', update() { sysRuns++; } }); ctx.spawn({ name: 'keeper', persistent: true });
  } }); game.scenes.register('B', { onEnter() {} });
  const base = game.getResourceStats(); await game.scenes.load('A'); game.start(); clock.run(10, FRAME); const inA = game.getResourceStats(); assert.equal(inA.rigidBodies, 21); assert.equal(inA.entities, 21); assert.ok(inA.sceneGraphNodes >= 22); assert.ok(sysRuns >= 10); assert.equal(em.l.length, 1);
  await game.scenes.load('B'); const inB = game.getResourceStats(); assert.equal(inB.rigidBodies, base.rigidBodies, '剛体が全部消える'); assert.equal(inB.entities, 1, 'persistent（owner 0）の keeper だけ残る'); assert.equal(inB.sceneGraphNodes, base.sceneGraphNodes, 'Node が全部外れる');
  assert.equal(inB.systems, base.systems, 'シーンのシステムが外れる'); assert.equal(em.l.length, 0, 'リスナー解除'); assert.deepEqual(disposed.sort(), ['fn', 'res'], 'own の後始末が呼ばれる'); const runs = sysRuns; clock.run(5, FRAME); assert.equal(sysRuns, runs); game.dispose();
});
test('シーン: 何度切り替えてもリソースが増えない（20 往復）', async () => {
  const { game, clock } = mkGame(); game.rigid.addBody({ type: 'static', shape: 'box', halfExtents: [20, 1, 20], position: [0, -1, 0] }); const mkS = (n) => ({ onEnter(ctx) { for (let i = 0; i < 30; i++) ctx.spawn({ position: [i % 5, 5 + i, i % 7], body: { shape: i % 2 ? 'sphere' : 'box' }, node: new Node() }); ctx.addNode(new Group()); } });
  game.scenes.register('a', mkS('a')); game.scenes.register('b', mkS('b')); game.start(); await game.scenes.load('a'); clock.run(5, FRAME); const base = game.getResourceStats();
  for (let k = 0; k < 20; k++) { await game.scenes.load(k % 2 ? 'a' : 'b'); clock.run(3, FRAME); }
  const r = game.getResourceStats(); assert.equal(r.rigidBodies, base.rigidBodies); assert.equal(r.entities, base.entities); assert.equal(r.sceneGraphNodes, base.sceneGraphNodes); assert.equal(game.world.pools.length, 0); game.dispose();
});
test('シーン: Node 解放で GPU バッファの解放（disposeResources）が呼ばれる。共有ジオメトリは通常 destroy では解放しない', async () => {
  const { game } = mkGame(); let geoDisposed = 0; const geo = Geometry.box(1, 1, 1); const orig = geo.dispose.bind(geo); geo.dispose = () => { geoDisposed++; orig(); }; const mat = new Material({ color: 0xffffff });
  game.scenes.register('S', { onEnter(ctx) { for (let i = 0; i < 3; i++) ctx.spawn({ node: new Mesh(geo, mat) }); ctx.addNode(new Mesh(geo, mat)); } }); game.scenes.register('T', {});
  const e = game.objects.prop({ node: new Mesh(geo, mat) }); game.objects.destroy(e); assert.equal(geoDisposed, 0, '通常の destroy は共有ジオメトリを解放しない');
  await game.scenes.load('S'); await game.scenes.load('T'); assert.equal(geoDisposed, 4, 'シーン解放では 4 個の Mesh 分の dispose が呼ばれる'); game.dispose();
});
test('シーン: 例外を投げる onEnter / onUpdate / onExit でもゲームは続行し、解放は完了する', async () => {
  const errs = []; const clock = mkClock(); const game = new Game({ scheduler: clock.scheduler, document: null, onError: e => errs.push(e.source + ':' + e.message) });
  game.scenes.register('bad', { onEnter(ctx) { ctx.spawn({ body: { shape: 'sphere' } }); throw new Error('enter'); }, onUpdate() { throw new Error('upd'); }, onExit() { throw new Error('exit'); } }); game.scenes.register('ok', {});
  game.start(); await game.scenes.load('bad'); clock.run(3, FRAME); await game.scenes.load('ok'); assert.ok(errs.includes('scene-enter:enter') && errs.includes('scene-update:upd') && errs.includes('scene-exit:exit'), errs.join()); assert.equal(game.getResourceStats().rigidBodies, 0); assert.equal(game.getResourceStats().entities, 0); game.dispose();
});
test('シーン: unload と unregister、onLoad の失敗は例外と loadError イベントで通知され、状態が汚れない', async () => {
  const { game } = mkGame(); const errs = []; game.scenes.on('loadError', e => errs.push(e.scene)); game.scenes.register('boom', { async onLoad(ctx) { ctx.spawn({ body: { shape: 'sphere' } }); throw new Error('load failed'); } }); game.scenes.register('s', { onEnter(ctx) { ctx.spawn({}); } });
  await assert.rejects(() => game.scenes.load('boom'), /load failed/); assert.deepEqual(errs, ['boom']); assert.equal(game.scenes.current, null); assert.equal(game.getResourceStats().rigidBodies, 0); assert.equal(game.getResourceStats().entities, 0);
  await game.scenes.load('s'); assert.equal(game.world.entityCount, 1); await game.scenes.unload(); assert.equal(game.scenes.current, null); assert.equal(game.world.entityCount, 0); assert.equal(game.scenes.unregister('s'), true); assert.equal(game.scenes.has('s'), false); game.dispose();
});
test('シーン: 参照カウントつきリソースがシーン解放で release される', async () => {
  const { game } = mkGame({ physics: false }); const released = []; game.resources.loadTexture = u => { return { id: u }; }; game.resources.releaseTexture = u => { released.push(u); return true; };
  game.scenes.register('t', { onEnter(ctx) { ctx.loadTexture('a.png'); ctx.loadTexture('b.png'); } }); game.scenes.register('e', {}); await game.scenes.load('t'); assert.deepEqual(released, []); await game.scenes.load('e'); assert.deepEqual(released.sort(), ['a.png', 'b.png']); game.dispose();
});
test('ゲーム状態: get/set/patch/イベント/スナップショット/復元/reset', () => {
  const s = new GameState({ hp: 10, items: ['a'] }); const ch = []; s.on('change', e => ch.push(e.key + '=' + e.value)); s.set('hp', 5); s.set('hp', 5); s.patch({ gold: 3 }); assert.deepEqual(ch, ['hp=5', 'gold=3']);
  const snap = s.snapshot(); s.set('hp', 0); s.restore(snap); assert.equal(s.get('hp'), 5); assert.equal(s.get('zzz', 'dflt'), 'dflt'); s.restore(JSON.stringify({ a: 1 }), { merge: true }); assert.equal(s.get('a'), 1); assert.equal(s.get('hp'), 5);
  s.reset(); assert.equal(s.get('hp'), 10); assert.equal(s.has('gold'), false); assert.equal(s.delete('hp'), true); assert.equal(s.delete('hp'), false); snap.items.push('x'); assert.deepEqual(s.get('items'), ['a'], 'スナップショットは独立コピー');
});

/* ============================================================ 10. 公開 API の形 */
test('公開 API: README の最小例どおりに動く（canvas なし = headless）', async () => {
  const { game, clock } = mkGame({ fixedTimeStep: 1 / 60 }); game.input.bind('moveForward', ['KeyW']); let frames = 0; game.scenes.register('main', { onEnter(ctx) { ctx.spawn({ name: 'x', position: [0, 3, 0], body: { shape: 'sphere' } }); }, onUpdate() { frames++; } });
  await game.scenes.load('main'); game.start(); clock.run(30, FRAME); assert.equal(frames, 30); assert.equal(game.getStats().entities, 1); assert.equal(typeof game.getMemoryStats().ecsBytes, 'number'); game.dispose();
});
test('公開 API: Engine を渡さない headless でも物理を無効化でき、_needPhysics が分かりやすく失敗する', () => {
  const { game } = mkGame({ physics: false }); assert.equal(game.rigid, null); assert.throws(() => game.objects.prop({ body: { shape: 'sphere' } }), /物理が有効ではありません/); game.enablePhysics({ gravity: [0, -1, 0] }); assert.ok(game.rigid); assert.throws(() => game.enablePhysics(), /既に有効/); game.dispose();
});
test('公開 API: 物理の固定刻みは Game に揃う（RigidBodyWorld の fixedTimeStep を上書き）', () => {
  const { game } = mkGame({ fixedTimeStep: 1 / 120, physics: { fixedTimeStep: 1 / 30 } }); assert.equal(game.rigid.options.fixedTimeStep, 1 / 120); game.dispose();
});
test('プロファイラ: フェーズ別時間と件数が集計される', () => {
  const { game, clock } = mkGame(); const p = game.enableProfiler(); game.objects.prop({ position: [0, 5, 0], body: { shape: 'sphere' } }); game.start(); clock.run(30, FRAME); const s = p.snapshot();
  for (const k of ['update', 'physics', 'render', 'late', 'frame', 'cpu', 'entities', 'rigidBodies']) assert.ok(s[k] && s[k].supported, k); assert.equal(s.entities.last, 1); game.dispose();
});

/* ============================================================ 11. 大量エンティティ */
test('性能: 10 万エンティティの一括更新が 1 フレーム内に収まり、フレーム中にヒープが増え続けない', () => {
  const N = 100000; const w = mkWorld({ capacity: N }); const P = w.defineComponent('P', { x: 0, y: 0, z: 0, vx: 1, vy: 2, vz: 3 }), H = w.defineComponent('H', { hp: { type: 'i32', default: 10 } });
  for (let i = 0; i < N; i++) w.create({ components: { P: null, H: null } });
  w.addSystem({ name: 'move', phase: 'update', query: [P], update(dt, q) { const x = P.x, y = P.y, z = P.z, vx = P.vx, vy = P.vy, vz = P.vz; for (let k = 0; k < q.count; k++) { const i = q.dense[k]; x[i] += vx[i] * dt; y[i] += vy[i] * dt; z[i] += vz[i] * dt; } } });
  w.addSystem({ name: 'dmg', phase: 'update', query: [H], update(dt, q) { const h = H.hp; for (let k = 0; k < q.count; k++) { const i = q.dense[k]; if (h[i] > 0) h[i] -= 0; } } });
  for (let i = 0; i < 20; i++) w.runPhase('update', 1 / 60); // ウォームアップ
  const t0 = performance.now(); const F = 200; for (let i = 0; i < F; i++) w.runPhase('update', 1 / 60); const ms = (performance.now() - t0) / F;
  near(P.x[77777], 220 * (1 / 60) * 1, 1e-9); console.log('  [性能] 10万エンティティ × 2 システム: 平均 ' + ms.toFixed(3) + ' ms/フレーム');
  assert.ok(ms < 16.6, '16.6ms（60fps）の予算内: ' + ms.toFixed(2) + ' ms');
  // 確保量: GC を強制して、更新ループ中に確保が積み上がらないことを確認
  v8.setFlagsFromString('--expose-gc'); const gc = vm.runInNewContext('gc');
  gc(); const h0 = process.memoryUsage().heapUsed; for (let i = 0; i < 300; i++) w.runPhase('update', 1 / 60); gc(); const dh = process.memoryUsage().heapUsed - h0;
  console.log('  [メモリ] 300 フレームでのヒープ増加: ' + dh + ' bytes'); assert.ok(dh < 512 * 1024, 'ヒープが増え続けている: ' + dh);
});
test('性能: 大量の生成・削除・プール運用でもハンドル世代が壊れず、プール運用は新規生成しない', () => {
  const w = mkWorld({ capacity: 1024 }); const P = w.defineComponent('P', { x: 0 }); w.definePrefab('b', { components: { P: null } }); const pool = w.createPool('b', { initial: 2000 }); let live = []; const rng = (() => { let s = 7; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; })();
  for (let f = 0; f < 300; f++) { for (let k = 0; k < 30; k++) { const h = pool.acquire(); if (h) live.push(h); } w.flush(); for (let k = 0; k < 28 && live.length; k++) { const j = Math.floor(rng() * live.length); pool.release(live[j]); live[j] = live[live.length - 1]; live.pop(); } w.flush(); }
  assert.equal(pool.created, 2000, '初期数を超えず新規生成なし'); assert.equal(pool.inUse, live.length); for (const h of live) assert.ok(w.isAlive(h)); assert.equal(w.query([P]).count, live.length);
});

/* ============================================================ 12. 既存 API の維持 */
test('既存 API: 1.2 までのエクスポートがすべて残っている', async () => {
  const m = await import('../../src/index.js'); for (const k of ['create', 'Engine', 'Node', 'Scene', 'Mesh', 'RigidBodyWorld', 'PhysicsWorld', 'CollisionWorld', 'FixedTimestep', 'InputManager', 'ResourceManager', 'HandlePool', 'Profiler', 'serializeScene', 'VoxelWorld', 'ParticleField', 'BODY_DYNAMIC']) assert.equal(typeof m[k] !== 'undefined', true, k);
  for (const k of ['Game', 'GameLoop', 'GameWorld', 'GameInput', 'GameScene', 'GameState', 'SceneManager']) assert.equal(typeof m[k], 'function', k); assert.equal(typeof m.default.Game, 'function', 'グローバル MassiveEngine.Game');
});
test('既存 API: RigidBodyWorld は Game なしでも従来どおり advance() で動く', async () => {
  const { RigidBodyWorld } = await import('../../src/index.js'); const w = new RigidBodyWorld({ onWarning: () => {} }); w.addBody({ type: 'static', shape: 'box', halfExtents: [10, 0.5, 10], position: [0, -0.5, 0] }); const b = w.addBody({ shape: 'sphere', position: [0, 3, 0] });
  for (let i = 0; i < 180; i++) w.advance(1 / 60); near(w.getPosition(b)[1], 0.5, 0.05); w.prepareKinematicNodes(1);
});

test('シーン: ctx.character / npc / item / trigger / prop は既定の剛体つきでシーン所有になる', async () => {
  const { game } = mkGame(); game.scenes.register('a', { onEnter(ctx) { ctx.character({ name: 'h' }); ctx.npc({}); ctx.item({}); ctx.trigger({}); ctx.prop({}); ctx.effect({}); } }); game.scenes.register('b', {});
  await game.scenes.load('a'); assert.equal(game.rigid.bodyCount, 4); assert.equal(game.world.entityCount, 6); await game.scenes.load('b'); assert.equal(game.rigid.bodyCount, 0); assert.equal(game.world.entityCount, 0); game.dispose();
});

test('ゲームオブジェクト: 静的な剛体つきでも Node は生成時に Transform の位置へ置かれる', () => {
  const { game } = mkGame(); const n = new Node(); const e = game.objects.prop({ node: n, position: [4, 5, 6], scale: 2, body: { type: 'static', shape: 'box', halfExtents: [1, 1, 1] } });
  assert.deepEqual(Array.from(n.position), [4, 5, 6]); assert.deepEqual(Array.from(n.scale), [2, 2, 2]); game.objects.setPosition(e, 1, 1, 1); assert.deepEqual(Array.from(n.position), [1, 1, 1]); game.dispose();
});
