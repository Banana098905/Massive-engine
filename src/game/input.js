/*
 * ゲーム向け入力 API。既存の InputManager（キーボード・マウス・タッチ・ゲームパッドの生の状態）を土台に、
 *   - アクション/アクションマップ（bind / bindAxis / 複数マップの切替）
 *   - 押下(pressed)・保持(down)・解放(released) の区別（Update 用 + FixedUpdate 用ラッチ）
 *   - FPS/TPS 向けの視点操作（マウス移動量 + ポインターロック + 右スティック）、移動ベクトル
 *   - ポインター（マウスとタッチを同じ形で扱う）
 * を足したもの。
 *
 *   game.input.bind('moveForward', ['KeyW', 'ArrowUp', 'Pad:12']);   // 書き方は下記
 *   game.input.bindAxis('moveX', { negative: ['KeyA'], positive: ['KeyD'], pad: 0 });
 *   if (game.input.pressed('jump')) ...;  const v = game.input.vector('moveX', 'moveY', out);
 *
 * 入力ソースの書き方:  'KeyW' 'Space' 'ArrowUp' 'ShiftLeft'（KeyboardEvent.code）/ 'Mouse0' 'MouseLeft' 'MouseRight' 'MouseMiddle'
 *                       'Pad0'（ゲームパッドのボタン番号）/ 'Touch'（1 本以上の指）/ 従来の 'key:KeyW' 'mouse:0' 'pad:button:0' もそのまま使える
 *
 * 「押された瞬間」の扱い: pressed()/released() はそのフレームの Update で真になる。FixedUpdate は 1 フレームに 0 回のことも
 * 2 回以上のこともあるので、FixedUpdate 内では pressedFixed()/releasedFixed() を使う（次の固定ステップで必ず 1 回だけ真になる）。
 */
import { InputManager } from '../input.js';

const MOUSE_NAMES = { MouseLeft: 0, MouseMiddle: 1, MouseRight: 2 };
/** 'KeyW' 等を内部形式 'key:KeyW' に正規化する。 */
export function normalizeSource(s) {
  if (typeof s !== 'string' || !s) throw new TypeError('入力ソースは空でない文字列が必要です: ' + String(s));
  if (s.indexOf(':') > 0 && !/^(Pad|Gamepad)/i.test(s)) { const k = s.split(':')[0]; if (k === 'key' || k === 'mouse' || k === 'pad' || k === 'touch') return s; }
  if (s === 'Touch' || s === 'touch') return 'touch';
  if (s in MOUSE_NAMES) return 'mouse:' + MOUSE_NAMES[s];
  let m = /^Mouse(\d)$/.exec(s); if (m) return 'mouse:' + m[1];
  m = /^(?:Pad|Gamepad)(?:Button)?:?(\d+)$/i.exec(s); if (m) return 'pad:button:' + m[1];
  if (/^pad:button:\d+$/.test(s)) return s;
  return 'key:' + s;
}

export class GameInput {
  /**
   * @param {object} o  element(canvas) keyTarget(window) gamepads(true) deadzone(0.15) preventContextMenu(false) lookSensitivity(0.0025) document
   */
  constructor(o = {}) {
    this.manager = o.manager || new InputManager({ element: o.element || null, keyTarget: o.keyTarget || null, gamepads: o.gamepads !== false, deadzone: o.deadzone === undefined ? 0.15 : o.deadzone, preventContextMenu: !!o.preventContextMenu });
    this._ownManager = !o.manager; this.element = o.element || null; this.document = o.document !== undefined ? o.document : (typeof document !== 'undefined' ? document : null);
    this.lookSensitivity = o.lookSensitivity === undefined ? 0.0025 : o.lookSensitivity; this.padLookSensitivity = 2.5; this.invertY = false;
    this.actions = new Map(); this.axes = new Map(); this._maps = new Map(); this._mapName = 'default'; this._maps.set('default', { actions: this.actions, axes: this.axes });
    this._latchP = new Map(); this._latchR = new Map(); this._padPrev = []; this._padReleased = []; this._touchPressed = false; this._touchReleased = false;
    this.enabled = true; this.disposed = false; this._off = [];
    const el = this.element;
    if (el && el.addEventListener) {
      const on = (t, fn) => { el.addEventListener(t, fn); this._off.push(() => el.removeEventListener(t, fn)); };
      on('pointerdown', e => { if (e.pointerType === 'touch') this._touchPressed = true; });
      const up = e => { if (e.pointerType === 'touch') this._touchReleased = true; }; on('pointerup', up); on('pointercancel', up);
    }
  }

  /* ---------------- アクションマップ ---------------- */
  /** アクションを登録（上書き）。sources は 1 つまたは配列。 */
  bind(name, sources) {
    const list = (Array.isArray(sources) ? sources : [sources]).map(normalizeSource);
    this.actions.set(name, list); if (!this._latchP.has(name)) { this._latchP.set(name, 0); this._latchR.set(name, 0); } return this;
  }
  /** 既存のアクションへソースを追加する。 */
  addBinding(name, source) { const a = this.actions.get(name); if (!a) return this.bind(name, source); a.push(normalizeSource(source)); return this; }
  unbind(name) { this._latchP.delete(name); this._latchR.delete(name); return this.actions.delete(name); }
  /** 軸: { negative: [...], positive: [...], pad: ゲームパッドの軸番号, padInvert: false }。 */
  bindAxis(name, def) {
    this.axes.set(name, { negative: (def.negative || []).map(normalizeSource), positive: (def.positive || []).map(normalizeSource), pad: def.pad === undefined ? -1 : def.pad, padInvert: !!def.padInvert }); return this;
  }
  /** アクションマップを切り替える（例: 'gameplay' / 'menu' / 'vehicle'）。存在しなければ作る。切替時は押下中の状態を保つ。 */
  useMap(name) {
    let m = this._maps.get(name); if (!m) { m = { actions: new Map(), axes: new Map() }; this._maps.set(name, m); }
    this._mapName = name; this.actions = m.actions; this.axes = m.axes; for (const k of this.actions.keys()) if (!this._latchP.has(k)) { this._latchP.set(k, 0); this._latchR.set(k, 0); } return this;
  }
  get currentMap() { return this._mapName; }
  /** FPS/TPS の標準割り当て（WASD・視点・ジャンプ・走る・撃つ・ゲームパッド）。 */
  bindPreset(kind = 'fps') {
    if (kind !== 'fps' && kind !== 'tps') throw new RangeError("プリセットは 'fps' か 'tps'。");
    this.bind('jump', ['Space', 'Pad0']).bind('sprint', ['ShiftLeft', 'Pad10']).bind('crouch', ['ControlLeft', 'KeyC', 'Pad1']).bind('fire', ['MouseLeft', 'Pad7']).bind('aim', ['MouseRight', 'Pad6']).bind('interact', ['KeyE', 'Pad2']).bind('pause', ['Escape', 'Pad9']);
    this.bindAxis('moveX', { negative: ['KeyA', 'ArrowLeft'], positive: ['KeyD', 'ArrowRight'], pad: 0 });
    this.bindAxis('moveY', { negative: ['KeyS', 'ArrowDown'], positive: ['KeyW', 'ArrowUp'], pad: 1, padInvert: true }); // 前が +
    return this;
  }

  /* ---------------- 毎フレーム ---------------- */
  /** フレーム先頭で呼ぶ（Game が自動で呼ぶ）: ゲームパッドを読み、FixedUpdate 用のラッチを更新する。 */
  poll() {
    if (this.disposed) return this;
    const m = this.manager, p = m.pad; const prev = this._padPrev; m.poll();
    for (let i = 0; i < p.buttons.length; i++) { const d = !!p.buttons[i], was = !!prev[i]; this._padReleased[i] = was && !d; prev[i] = d; }
    for (let i = p.buttons.length; i < prev.length; i++) { this._padReleased[i] = !!prev[i]; prev[i] = false; } // 切断時は解放扱い
    if (!this.enabled) return this;
    for (const [name, src] of this.actions) { if (this._eval(src, 1)) this._latchP.set(name, 1); if (this._eval(src, 2)) this._latchR.set(name, 1); }
    return this;
  }
  /** フレーム末尾で呼ぶ: そのフレームだけ真の値（pressed / released / マウス移動量）を消す。 */
  endFrame() { this.manager.endFrame(); this._touchPressed = this._touchReleased = false; return this; }
  /** 固定ステップを 1 回実行したあとに呼ぶ（Game が自動で呼ぶ）: FixedUpdate 用ラッチを消す。 */
  afterFixedStep() { for (const k of this._latchP.keys()) { this._latchP.set(k, 0); this._latchR.set(k, 0); } }

  /* ---------------- 状態の取得 ---------------- */
  _one(s, mode) { // mode: 0=down 1=pressed 2=released
    const m = this.manager, i = s.indexOf(':');
    if (i < 0) return mode === 0 ? m.touches.size > 0 : mode === 1 ? this._touchPressed : this._touchReleased; // 'touch'
    const kind = s.slice(0, i);
    if (kind === 'key') { const c = s.slice(i + 1); return mode === 0 ? m.keys.has(c) : mode === 1 ? m.keysPressed.has(c) : m.keysReleased.has(c); }
    if (kind === 'mouse') { const b = +s.slice(i + 1) | 0; return mode === 0 ? m.isMouseDown(b) : mode === 1 ? m.wasMousePressed(b) : m.wasMouseReleased(b); }
    const b = +s.slice(s.lastIndexOf(':') + 1) | 0; // pad:button:N
    return mode === 0 ? !!m.pad.buttons[b] : mode === 1 ? !!m.pad.buttonsPressed[b] : !!this._padReleased[b];
  }
  _eval(src, mode) { for (let k = 0; k < src.length; k++) if (this._one(src[k], mode)) return true; return false; }
  _act(name, mode) { if (!this.enabled) return false; const a = this.actions.get(name); return a ? this._eval(a, mode) : false; }
  /** 押している間ずっと true。 */
  down(name) { return this._act(name, 0); }
  /** 押された最初のフレームだけ true（Update 用）。 */
  pressed(name) { return this._act(name, 1); }
  /** 離された最初のフレームだけ true（Update 用）。 */
  released(name) { return this._act(name, 2); }
  /** FixedUpdate 用: 前回の固定ステップ以降に押されていれば、次の固定ステップで 1 回だけ true。 */
  pressedFixed(name) { return this.enabled && this._latchP.get(name) === 1; }
  releasedFixed(name) { return this.enabled && this._latchR.get(name) === 1; }
  /** 軸の値 -1..1（キーの負/正とゲームパッドの軸のうち絶対値が大きい方）。 */
  axis(name) {
    if (!this.enabled) return 0; const d = this.axes.get(name); if (!d) return 0; let v = 0;
    for (let k = 0; k < d.negative.length; k++) if (this._one(d.negative[k], 0)) { v -= 1; break; }
    for (let k = 0; k < d.positive.length; k++) if (this._one(d.positive[k], 0)) { v += 1; break; }
    if (d.pad >= 0) { let a = this.manager.pad.axes[d.pad] || 0; if (d.padInvert) a = -a; if (Math.abs(a) > Math.abs(v)) v = a; }
    return v < -1 ? -1 : v > 1 ? 1 : v;
  }
  /** 2 軸のベクトル（斜め移動が速くならないよう長さを 1 以下に収める）。out を再利用すれば確保なし。 */
  vector(xAxis, yAxis, out = { x: 0, y: 0 }) {
    let x = this.axis(xAxis), y = this.axis(yAxis); const l = Math.hypot(x, y); if (l > 1) { x /= l; y /= l; } out.x = x; out.y = y; return out;
  }
  /* 生のキー・マウス */
  isKeyDown(code) { return this.manager.keys.has(code); }
  keyPressed(code) { return this.manager.keysPressed.has(code); }
  keyReleased(code) { return this.manager.keysReleased.has(code); }
  mouseDown(b = 0) { return this.manager.isMouseDown(b); }
  mousePressed(b = 0) { return this.manager.wasMousePressed(b); }
  mouseReleased(b = 0) { return this.manager.wasMouseReleased(b); }
  get mouse() { return this.manager.mouse; }
  get wheel() { return this.manager.mouse.wheel; }
  get touches() { return this.manager.touches; }
  get touchCount() { return this.manager.touches.size; }
  get gamepad() { return this.manager.pad; }
  /** ポインター（マウス or 最初の指）の位置。x,y は要素内ピクセル、ndcX/ndcY は -1..1（上が +）。 */
  pointer(out = { x: 0, y: 0, ndcX: 0, ndcY: 0, down: false, type: 'mouse', count: 0 }) {
    const m = this.manager; let x = m.mouse.x, y = m.mouse.y, type = 'mouse', down = m.mouse.buttons !== 0;
    if (m.touches.size) { const t = m.touches.values().next().value; x = t.x; y = t.y; type = 'touch'; down = true; }
    out.x = x; out.y = y; out.type = type; out.down = down; out.count = m.touches.size || (down ? 1 : 0);
    const el = this.element; let w = 1, h = 1; if (el) { const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null; w = (r && r.width) || el.clientWidth || el.width || 1; h = (r && r.height) || el.clientHeight || el.height || 1; }
    out.ndcX = x / w * 2 - 1; out.ndcY = -(y / h * 2 - 1); return out;
  }
  /**
   * 視点の移動量（ラジアン）。マウス移動量 × lookSensitivity + 右スティック × padLookSensitivity × dt。
   * x: 右が +（ヨー）、y: 下が +（ピッチ。invertY で反転）。dt は右スティック分にだけ使う。
   */
  look(dt = 1 / 60, out = { x: 0, y: 0 }) {
    if (!this.enabled) { out.x = out.y = 0; return out; }
    const m = this.manager, p = m.pad; let x = m.mouse.dx * this.lookSensitivity, y = m.mouse.dy * this.lookSensitivity;
    if (p.connected && p.axes.length >= 4) { x += (p.axes[2] || 0) * this.padLookSensitivity * dt; y += (p.axes[3] || 0) * this.padLookSensitivity * dt; }
    out.x = x; out.y = this.invertY ? -y : y; return out;
  }
  /* ---------------- ポインターロック（FPS/TPS） ---------------- */
  get pointerLocked() { const d = this.document; return !!(d && this.element && d.pointerLockElement === this.element); }
  requestPointerLock() { const el = this.element; if (!el || typeof el.requestPointerLock !== 'function') return false; try { const r = el.requestPointerLock(); if (r && r.catch) r.catch(() => {}); return true; } catch (_) { return false; } }
  exitPointerLock() { const d = this.document; if (d && d.exitPointerLock) d.exitPointerLock(); return this; }
  /** 全入力を無効化/有効化（メニュー表示中など）。無効中は下がっている状態も全て false を返す。 */
  setEnabled(on) { this.enabled = !!on; if (!on) this.afterFixedStep(); return this; }
  /** 状態の完全リセット（シーン切り替え時など。押しっぱなしの残留を防ぐ）。 */
  reset() { const m = this.manager; m.keys.clear(); m.keysPressed.clear(); m.keysReleased.clear(); m.mouse.buttons = m.mouse.pressed = m.mouse.released = 0; m.mouse.dx = m.mouse.dy = m.mouse.wheel = 0; m.touches.clear(); this.afterFixedStep(); this._touchPressed = this._touchReleased = false; return this; }
  dispose() {
    if (this.disposed) return; this.disposed = true; for (const f of this._off) f(); this._off.length = 0;
    if (this._ownManager) this.manager.dispose(); this.actions.clear(); this.axes.clear(); this._maps.clear();
  }
}
