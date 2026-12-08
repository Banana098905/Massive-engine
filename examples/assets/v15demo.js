// 1.5 デモ共通: 自由飛行カメラ（WASD / 矢印 / ドラッグ / タッチ）。エンジン本体には含まれない。
// 位置は「描画座標」（Floating Origin 使用時は origin 引き算後）で持つ。絶対座標は origin.toWorld で得る。
export function createFly(canvas, { speed = 30, pos = [0, 60, 0], yaw = 0.6, pitch = -0.35 } = {}) {
  const s = { pos: Float64Array.from(pos), yaw, pitch, speed, keys: new Set(), vel: new Float64Array(3), touch: { fwd: 0, strafe: 0 } };
  addEventListener('keydown', e => { s.keys.add(e.code); if (/^(Arrow|Space|Key[WASDQE])/.test(e.code)) e.preventDefault(); });
  addEventListener('keyup', e => s.keys.delete(e.code));
  let drag = null; canvas.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, id: e.pointerId }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', e => { if (!drag || drag.id !== e.pointerId) return; s.yaw -= (e.clientX - drag.x) * 0.005; s.pitch = Math.max(-1.5, Math.min(1.5, s.pitch - (e.clientY - drag.y) * 0.005)); drag.x = e.clientX; drag.y = e.clientY; });
  const up = e => { if (drag && drag.id === e.pointerId) drag = null; }; canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  s.forward = () => [-Math.sin(s.yaw) * Math.cos(s.pitch), Math.sin(s.pitch), -Math.cos(s.yaw) * Math.cos(s.pitch)];
  /** dt 秒ぶん動かす。戻り値 = 実際の移動ベクトル（m）。 */
  s.step = (dt) => {
    const k = s.keys, f = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0) + s.touch.fwd, r = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0) + s.touch.strafe;
    const u = (k.has('Space') || k.has('KeyE') ? 1 : 0) - (k.has('KeyQ') ? 1 : 0), m = s.speed * (k.has('ShiftLeft') || k.has('ShiftRight') ? 4 : 1), fw = s.forward(), rx = Math.cos(s.yaw), rz = -Math.sin(s.yaw);
    const dx = (fw[0] * f + rx * r) * m * dt, dy = (fw[1] * f + u) * m * dt, dz = (fw[2] * f + rz * r) * m * dt; s.pos[0] += dx; s.pos[1] += dy; s.pos[2] += dz; return [dx, dy, dz];
  };
  s.apply = camera => { camera.setPosition(s.pos[0], s.pos[1], s.pos[2]); const f = s.forward(); camera.lookAt(s.pos[0] + f[0], s.pos[1] + f[1], s.pos[2] + f[2]); };
  return s;
}
/** タッチ端末向けの簡易ボタン（前進/後退/左右）を作る。 */
export function touchPad(fly, host) {
  const mk = (t, fwd, str) => { const b = document.createElement('button'); b.textContent = t; b.style.cssText = 'width:54px;height:54px;font-size:20px;opacity:.75;touch-action:none'; const on = e => { e.preventDefault(); fly.touch.fwd = fwd; fly.touch.strafe = str; }, off = () => { fly.touch.fwd = 0; fly.touch.strafe = 0; };
    b.addEventListener('pointerdown', on); b.addEventListener('pointerup', off); b.addEventListener('pointerleave', off); b.addEventListener('pointercancel', off); return b; };
  const d = document.createElement('div'); d.style.cssText = 'position:absolute;left:10px;bottom:10px;display:grid;grid-template-columns:repeat(3,54px);gap:4px'; const e = () => document.createElement('span');
  d.append(e(), mk('▲', 1, 0), e(), mk('◀', 0, -1), mk('▼', -1, 0), mk('▶', 0, 1)); host.appendChild(d); return d;
}
/** WebGL レンダラ名を返し、ソフトウェア描画なら警告ラベルを付ける（SwiftShader 等は実 GPU の性能ではない）。 */
export function gpuInfo(gl) {
  try { const x = gl.getExtension('WEBGL_debug_renderer_info'); const r = x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); const sw = /swiftshader|llvmpipe|software|softpipe/i.test(r); return { renderer: String(r), software: sw }; } catch (e) { return { renderer: '不明', software: false }; }
}

/**
 * デモ共通のリグ: Game + StreamingWorld + 自由飛行カメラ + （任意で）FloatingOrigin。rebuild() で設定を変えて作り直せる。
 * cfg: { ME, canvas, world(StreamingWorld オプション), start: [absX, absY, absZ], origin: false | {threshold,snap}, speed, onFrame(rig, dt), shadows, background }
 */
export function startRig(cfg) {
  const { ME } = cfg; const rig = { cfg, game: null, world: null, origin: null, fly: null, frame: 0, ms: [], running: true, frames: 0 };
  const waitIdle = () => rig.world.isIdle();
  function build(over = {}) {
    teardown(); const c = Object.assign({}, cfg, over); rig.cfg = c;
    const game = rig.game = new ME.Game({ canvas: c.canvas, engineOptions: { background: c.background || '#8fc3ee', shadows: !!c.shadows, autoStart: false, onError: e => console.error(e) } });
    const start = c.start || [0, 60, 0]; let origin = null;
    if (c.origin) { origin = rig.origin = new ME.FloatingOrigin(Object.assign({ threshold: 1024, snap: 512 }, c.origin)); origin.attachGame(game); origin.update(start[0], 0, start[2]); }
    const ox = origin ? origin.x : 0, oz = origin ? origin.z : 0;
    rig.fly = createFly(c.canvas, { speed: c.speed || 40, pos: [start[0] - ox, start[1], start[2] - oz], yaw: c.yaw ?? 0.6, pitch: c.pitch ?? -0.35 });
    if (origin) origin.onShift((dx, dy, dz) => { rig.fly.pos[0] -= dx; rig.fly.pos[1] -= dy; rig.fly.pos[2] -= dz; });
    rig.world = game.createStreamingWorld(Object.assign({ chunkSize: 64, loadRadius: 5, unloadRadius: 7, maxLoadedChunks: 150, physicsRadius: 0, props: true, terrain: { seed: 'v15-demo' }, origin }, c.world));
    game.camera.far = ((c.world && c.world.loadRadius) || 5) * 64 + 200; game.camera.near = 0.3; rig.frame = 0; return rig;
  }
  function teardown() { if (rig.world) { try { rig.world.dispose(); } catch (e) { console.error(e); } } if (rig.game) { try { rig.game.dispose(); } catch (e) { console.error(e); } } rig.world = rig.game = rig.origin = null; }
  let last = performance.now();
  function loop(t) {
    if (!rig.running) return; requestAnimationFrame(loop); const dt = Math.min(0.1, (t - last) / 1000); last = t; if (!rig.world) return;
    const t0 = performance.now(); const mv = rig.fly.step(dt); rig.fly.speedNow = Math.hypot(mv[0], mv[1], mv[2]) / Math.max(1e-6, dt);
    if (rig.origin) rig.origin.update(rig.fly.pos[0], 0, rig.fly.pos[2]);
    rig.world.velocity.x = mv[0] / Math.max(1e-6, dt); rig.world.velocity.z = mv[2] / Math.max(1e-6, dt);
    rig.world.setCenter([rig.fly.pos[0], rig.fly.pos[1], rig.fly.pos[2]]); rig.world.update({ dt, force: true });
    const g = rig.world.getHeightAt(rig.fly.pos[0], rig.fly.pos[2]); if (isFinite(g) && rig.fly.pos[1] < g + 2) rig.fly.pos[1] = g + 2;
    rig.fly.apply(rig.game.camera); if (cfg.onFrame) cfg.onFrame(rig, dt); rig.game.engine.renderOnce(); const el = performance.now() - t0; rig.ms.push(el); if (rig.ms.length > 240) rig.ms.shift(); rig.frames++;
  }
  rig.build = build; rig.teardown = teardown; rig.stop = () => { rig.running = false; teardown(); };
  rig.abs = () => rig.origin ? rig.origin.toWorld(rig.fly.pos[0], rig.fly.pos[1], rig.fly.pos[2]) : [rig.fly.pos[0], rig.fly.pos[1], rig.fly.pos[2]];
  rig.teleport = (ax, az) => { const ox = rig.origin ? rig.origin.x : 0, oz = rig.origin ? rig.origin.z : 0; rig.fly.pos[0] = ax - ox; rig.fly.pos[2] = az - oz; };
  rig.timing = () => { const a = rig.ms.slice().sort((x, y) => x - y); return a.length ? { mean: a.reduce((s, v) => s + v, 0) / a.length, p95: a[Math.floor(a.length * 0.95)], max: a[a.length - 1] } : { mean: 0, p95: 0, max: 0 }; };
  build(); requestAnimationFrame(t => { last = t; loop(t); }); void waitIdle; return rig;
}
