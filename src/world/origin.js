/*
 * Floating Origin（1.5）: 広大なワールドでの座標精度対策。
 *
 *   World Coordinates（絶対座標・Float64）  … セーブデータ・地形生成・ゲームロジックの「本当の位置」
 *   Render Coordinates（描画座標）          … シーングラフ・物理・ECS Transform・カメラが使う、原点からの相対位置（小さい値）
 *       render = world - origin      （origin = FloatingOrigin の x, y, z。常に Float64 で保持）
 *
 *   const origin = new FloatingOrigin({ threshold: 1024, snap: 512 });
 *   origin.attachGame(game);                      // 物理・ECS Transform・シーン直下のノード・カメラを自動で同期
 *   const world = game.createStreamingWorld({ origin });   // チャンクは「絶対座標 - origin」に置かれる
 *   // 毎フレーム（プレイヤー移動後）:
 *   origin.update(playerRenderPos);               // 原点から threshold 以上離れたら、snap の倍数だけ原点を動かす
 *   const abs = origin.toWorld(...playerRenderPos);   // セーブはこちら（絶対座標）
 *
 * 原点を動かしても「ワールド座標」は変わらない（render 座標だけが -d だけ動く）。見た目・物理の相対関係は変わらない。
 * 原点は snap の倍数だけ動く → Float32/64 の引き算が正確（丸め誤差が入らない）。
 * 軸: 既定は X・Z のみ（高さ方向の範囲は狭いので Y は動かさない）。axes: 'xyz' で Y も対象にできる（StreamingWorld 使用時は 'xz' 固定を推奨）。
 */
import { Emitter, MassiveEngineError } from '../util.js';

export class FloatingOrigin extends Emitter {
  /** @param {{threshold:(number|undefined), snap:(number|undefined), axes:('xz'|'xyz'|undefined), x:(number|undefined), y:(number|undefined), z:(number|undefined)}} [o] */
  constructor(o = {}) {
    super();
    this.threshold = o.threshold === undefined ? 1024 : o.threshold; this.snap = o.snap === undefined ? 512 : o.snap; this.axes = o.axes === 'xyz' ? 'xyz' : 'xz';
    if (!(this.threshold > 0) || !(this.snap > 0)) throw new RangeError('FloatingOrigin: threshold と snap は正の数が必要です。');
    if (this.snap > this.threshold) throw new RangeError('FloatingOrigin: snap は threshold 以下が必要です（再配置直後に再び閾値を超えないため）。');
    this.x = o.x || 0; this.y = o.y || 0; this.z = o.z || 0; this.shifts = 0; this.lastShift = [0, 0, 0]; this._hooks = []; this._unhooks = []; this._shifting = false;
    this.totalShift = 0; // 累計の移動量（デバッグ用）
  }
  /** 絶対座標 → 描画座標。 */
  toRender(wx, wy, wz, out = [0, 0, 0]) { out[0] = wx - this.x; out[1] = wy - this.y; out[2] = wz - this.z; return out; }
  /** 描画座標 → 絶対座標。 */
  toWorld(rx, ry, rz, out = [0, 0, 0]) { out[0] = rx + this.x; out[1] = ry + this.y; out[2] = rz + this.z; return out; }
  /** 原点が動いたときに呼ばれる関数を登録する（fn(dx,dy,dz,origin)）。解除関数を返す。 */
  onShift(fn) { this._hooks.push(fn); return () => { const i = this._hooks.indexOf(fn); if (i >= 0) this._hooks.splice(i, 1); }; }
  /** 描画座標 (x,y,z)（プレイヤーなど）が原点から遠ければ再配置する。再配置したら true。ステップ中（物理 step の途中）では呼ばないこと。 */
  update(x, y = 0, z = 0) {
    if (Array.isArray(x) || ArrayBuffer.isView(x)) { z = x[2]; y = x[1]; x = x[0]; }
    if (!isFinite(x + y + z)) throw new RangeError('FloatingOrigin.update: 有限数が必要です。');
    const xyz = this.axes === 'xyz', far = Math.hypot(x, z, xyz ? y : 0) > this.threshold; if (!far) return false;
    const s = this.snap, dx = Math.round(x / s) * s, dy = xyz ? Math.round(y / s) * s : 0, dz = Math.round(z / s) * s;
    return this.shift(dx, dy, dz);
  }
  /** 原点を (dx,dy,dz) だけ動かす（描画座標は -d）。dx 等は snap の倍数にすることを推奨。 */
  shift(dx, dy = 0, dz = 0) {
    if (this._shifting) throw new MassiveEngineError('FloatingOrigin.shift: 再配置中に再入できません。', 'E_ORIGIN');
    if (!(isFinite(dx) && isFinite(dy) && isFinite(dz))) throw new RangeError('FloatingOrigin.shift: 有限数が必要です。');
    if (dx === 0 && dy === 0 && dz === 0) return false;
    this._shifting = true;
    try {
      this.x += dx; this.y += dy; this.z += dz; this.shifts++; this.lastShift[0] = dx; this.lastShift[1] = dy; this.lastShift[2] = dz; this.totalShift += Math.hypot(dx, dy, dz);
      for (const h of this._hooks.slice()) h(dx, dy, dz, this);
    } finally { this._shifting = false; }
    this.emit('shift', { dx, dy, dz, origin: this }); return true;
  }
  /** セーブ用: 絶対座標の原点は保存しなくてよい（位置は toWorld で絶対座標にして保存する）が、デバッグ・再現用に取り出せる。 */
  serialize() { return { x: this.x, y: this.y, z: this.z }; }
  restore(s) { if (!s || !isFinite(s.x + s.y + s.z)) throw new TypeError('FloatingOrigin.restore: {x,y,z} が必要です。'); const dx = s.x - this.x, dy = s.y - this.y, dz = s.z - this.z; if (dx || dy || dz) this.shift(dx, dy, dz); return this; }

  /**
   * Game に接続する。原点が動くたびに次を自動で同期する:
   *  - 剛体ワールド（RigidBodyWorld.shiftOrigin）  - ECS の Transform（x,y,z）  - シーン直下の子ノード（userData.noOriginShift が true のものを除く）
   *  - カメラ位置・OrbitControls の target（Engine があるとき）
   * @param {import('../game/game.js').Game} game
   * @param {{nodes:(boolean|undefined), camera:(boolean|undefined), ecs:(boolean|undefined), physics:(boolean|undefined)}} [o] 同期する対象（既定すべて true）
   */
  attachGame(game, o = {}) {
    if (this.game) throw new MassiveEngineError('FloatingOrigin: すでに Game に接続済みです。', 'E_ORIGIN');
    this.game = game; game.origin = this; const un = [];
    if (o.physics !== false) un.push(this.onShift((dx, dy, dz) => { if (game.rigid) game.rigid.shiftOrigin(dx, dy, dz); }));
    if (o.ecs !== false) {
      const C = game.C, q = game.world.query([C.Transform]);
      un.push(this.onShift((dx, dy, dz) => { const T = C.Transform, X = T.x, Y = T.y, Z = T.z; for (let k = 0; k < q.count; k++) { const i = q.dense[k]; X[i] -= dx; Y[i] -= dy; Z[i] -= dz; } }));
    }
    if (o.nodes !== false) un.push(this.onShift((dx, dy, dz) => { for (const n of game.sceneGraph.children) { if (n.userData && n.userData.noOriginShift) continue; n.position[0] -= dx; n.position[1] -= dy; n.position[2] -= dz; n.markDirty(); } }));
    if (o.camera !== false) un.push(this.onShift((dx, dy, dz) => {
      const eng = game.engine; if (!eng) return; const cam = eng.camera;
      if (cam && cam.parent !== game.sceneGraph) { cam.position[0] -= dx; cam.position[1] -= dy; cam.position[2] -= dz; cam.markDirty(); }
      if (eng.controls && eng.controls.target) { eng.controls.target[0] -= dx; eng.controls.target[1] -= dy; eng.controls.target[2] -= dz; }
    }));
    this._unhooks.push(...un); return this;
  }
  /** 追加のノード（シーン直下以外・Game 外のオブジェクト）を同期対象にする。解除関数を返す。 */
  registerNode(node) { return this.onShift((dx, dy, dz) => { node.position[0] -= dx; node.position[1] -= dy; node.position[2] -= dz; node.markDirty(); }); }
  dispose() { for (const u of this._unhooks) u(); this._unhooks = []; this._hooks = []; if (this.game && this.game.origin === this) this.game.origin = null; this.game = null; this.clearListeners(); }
}
