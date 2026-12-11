/* Clean Core — water.js
 * 「水の回廊」地区の構築。MASSIVE ENGINE の Mesh / Geometry / Material / Group / ParticleSystem のみを使用。
 * 外部アセットなし（テクスチャは geo.js の canvas 生成）。エンジン本体・中央ホール・他地区には触れない。
 *   CleanCoreWater.far(env)   … 遠景ランドマーク「水の環の塔」（常設）
 *   CleanCoreWater.build(env) … 地区本体（近づいたときに生成）
 * 座標はすべて地区中心 (cx,cz) からの相対（x=東, z=南）で組み、Group の位置で配置する。
 */
(function (root) {
'use strict';
const ME = root.MassiveEngine, G = root.CCGeo;
const { MB, M4, TEX, clamp, mix, sstep, mulc, mixc, TAU, PI } = G;

/* ---------- 寸法 ---------- */
const FY = .14;                    // 歩く床の高さ（外周の連絡路ストリップ y≈.11 より上）
const WY = -.34;                   // 水面
const BOT = -5.6;                  // 水底
const XW = -80, XE = 86;           // 地区の範囲（x）
const CX0 = -62, CX1 = 58;         // 水路の範囲（x）
const BR = [-48, -32, 32, 48];     // 細いガラス橋の中心x（幅5）
const BRW = 2.5;
const W = [.94, .962, .98], WU = [.8, .88, .95], WB = [.55, .78, .92], DEEP = [.1, .3, .55], FLC = [.72, .8, .88];
const wallAt = x => 25.3 + 2.2 * Math.sin(x * .105 + .6) + 1.0 * Math.sin(x * .27 + 2.0);   // 外壁の内面 |z|
const hAt = x => 9.6 + 2.4 * Math.sin(x * .07 + 1.2) + 1.1 * Math.sin(x * .19);              // 外壁の高さ
const UP = [0, 1, 0];
const smoothPts = (pts, sub = 4) => { const out = []; for (let i = 0; i < pts.length - 1; i++) { const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)]; for (let k = 0; k < sub; k++) { const t = k / sub, t2 = t * t, t3 = t2 * t; out.push([0, 1].map(d => .5 * (2 * p1[d] + (-p0[d] + p2[d]) * t + (2 * p0[d] - 5 * p1[d] + 4 * p2[d] - p3[d]) * t2 + (-p0[d] + 3 * p1[d] - 3 * p2[d] + p3[d]) * t3))); } } out.push(pts[pts.length - 1]); return out; };

/* 水面より下は青く暗く、上は白い（水路の壁・水底用） */
const quayCol = (u, v, p) => p[1] > WY ? mixc(WU, W, clamp((p[1] - WY) / .5, 0, 1)) : mixc(WB, DEEP, clamp((WY - p[1]) / 4.2, 0, 1));
const flat = (b, x0, x1, z0, z1, y, col, uvf) => b.surf(1, 1, (u, v) => [mix(x0, x1, u), y, mix(z0, z1, v)], { orient: UP, col, uv: uvf || ((u, v, p) => [p[0] / 9, p[2] / 9]) });
const faceX = (b, x, z0, z1, y0, y1, dir, col, nv = 1) => b.surf(1, nv, (u, v) => [x, mix(y0, y1, v), mix(z0, z1, u)], { orient: [dir, 0, 0], col });
const faceZ = (b, z, x0, x1, y0, y1, dir, col, nv = 1) => b.surf(1, nv, (u, v) => [mix(x0, x1, u), mix(y0, y1, v), z], { orient: [0, 0, dir], col });

/* ---------- 遠景ランドマーク「水の環の塔」 ---------- */
const TOWER_H = 47;
function towerParts() {
  const col = new MB(), ringA = new MB(), ringB = new MB(), led = new MB();
  const prof = smoothPts([[2.7, 0], [2.4, .9], [1.8, 3.5], [1.35, 11], [1.05, 22], [.8, 33], [.6, 41], [.45, 45.5], [.05, TOWER_H]], 5);
  col.lathe(prof, 28, { col: (u, v, p) => mixc(WU, W, clamp(p[1] / 14, 0, 1)) });
  const circ = (R, n) => { const a = []; for (let i = 0; i <= n; i++) { const t = i / n * TAU; a.push([R * Math.cos(t), R * Math.sin(t), 0]); } return a; };
  ringA.tube(circ(9.2, 72), .4, 10, { col: W }); ringB.tube(circ(6.7, 60), .3, 8, { col: WU });
  led.tube(circ(9.2, 72).map(p => [p[0], p[1], p[2] + .0]), .09, 6, { col: [.6, 1.0, 1.3] });
  return { col, ringA, ringB, led, ringY: 33 };
}
function far(env) {
  const { parent, cx, cz, anims, eng, HALL } = env, m = HALL.mats, P = towerParts();
  const g = new ME.Group(); g.setPosition(cx, 0, cz); parent.add(g);
  g.add(new ME.Mesh(P.col.build(), m.mWhite, { castShadow: true, receiveShadow: true, name: 'water_tower' }));
  const mk = (mb, mat, y) => { const gg = new ME.Group(); gg.setPosition(0, y, 0); g.add(gg); gg.add(new ME.Mesh(mb.build(), mat, { castShadow: false, receiveShadow: false, frustumCulled: false })); return gg; };
  const rA = mk(P.ringA, m.mWhite, P.ringY), rB = mk(P.ringB, m.mWhite, P.ringY), rL = mk(P.led, m.mLed, P.ringY);
  const beacon = new ME.Mesh(ME.Geometry.sphere(.9, 16, 10), m.mLed, {}); beacon.setPosition(0, TOWER_H + .6, 0); g.add(beacon);
  const quadMB = new MB(); quadMB.v([-.5, -.5, 0], [0, 0, 1], [0, 0], [1, 1, 1]); quadMB.v([.5, -.5, 0], [0, 0, 1], [1, 0], [1, 1, 1]); quadMB.v([.5, .5, 0], [0, 0, 1], [1, 1], [1, 1, 1]); quadMB.v([-.5, .5, 0], [0, 0, 1], [0, 1], [1, 1, 1]); quadMB.quad(0, 1, 2, 3);
  const hm = new ME.Material({ color: 0xbfe8ff, map: TEX.glow(128, 'rgba(255,255,255,1)', 'rgba(170,225,255,.5)'), unlit: true, opacity: .5, depthWrite: false, doubleSided: true, blending: 'additive' });
  const hl = new ME.Mesh(quadMB.build(), hm, { frustumCulled: false, renderOrder: 5 }); hl.setPosition(0, P.ringY, 0); hl.setScale(34, 34, 34); g.add(hl);
  anims.push((t) => { rA.setRotationEuler(0, t * .12, 0); rB.setRotationEuler(0, -t * .17 + 1.2, 0); rL.setRotationEuler(0, t * .12, 0); const cp = eng.camera.getWorldPosition(); hl.lookAt([cp[0], P.ringY, cp[2]]); const k = 1 + .05 * Math.sin(t * 1.7); beacon.setScale(k, k, k); });
  return g;
}

/* ---------- 地区本体 ---------- */
function build(env) {
  const { eng, parent, cx, cz, solids, anims, TOUCH, HALL, frag, pad } = env;
  const rnd = G.rng(77), hm = HALL.mats;
  const root3 = new ME.Group(); root3.setPosition(cx, 0, cz); parent.add(root3);
  const mirrorRoot = new ME.Group(); root3.add(mirrorRoot);
  const MIR = !TOUCH;                              // タッチ端末では外壁の反射を省く
  const S = (x0, x1, z0, z1, y0, y1) => solids.push({ x0: cx + x0, x1: cx + x1, z0: cz + z0, z1: cz + z1, y0, y1, on: true });
  const SC = (x, z, r, y0, y1) => solids.push({ cx: cx + x, cz: cz + z, r, y0, y1, on: true });

  const bWhite = new MB(), bWall = new MB(), bBase = new MB(), bFloor = new MB(), bGlass = new MB(), bLed = new MB(), bFern = new MB(), bSap = new MB(), bSpout = new MB();
  const mirrorOf = m => { const c = m.clone(); c.doubleSided = true; c.map = m.map; return c; };
  const meshes = {};
  function add(name, mb, mat, o = {}) {
    if (!mb.count) return null;
    const m = new ME.Mesh(mb.build(), mat, { castShadow: !!o.cast, receiveShadow: o.recv !== false, renderOrder: o.order || 0, frustumCulled: o.cull !== false, name: 'w_' + name }); root3.add(m); meshes[name] = m;
    if (o.mirror) mirrorRoot.add(new ME.Mesh(mb.build({ mirrorY: WY, tint: o.tint || [.92, .98, 1], fade: 22, fadeMin: .4 }), mirrorOf(mat), { receiveShadow: false, name: 'w_' + name + '_mirror', frustumCulled: false }));
    return m;
  }

  /* ===== 1. 床（上面 FY）と、土台の側面 ===== */
  const floors = [[-80, -62, -30, 30], [-62, -14, -6, 6], [14, 58, -6, 6], [-62, 58, -30, -14], [-62, 58, 14, 30], [58, 74, -30, 30], [74, 86, 20, 30], [74, 86, -30, -20]];
  for (const [x0, x1, z0, z1] of floors) { flat(bFloor, x0, x1, z0, z1, FY, FLC); S(x0, x1, z0, z1, -.6, FY); }
  // 広場の床（水盤の穴をあけた帯）
  const PR = 5.8, RR = th => Math.min(14 / Math.max(1e-4, Math.abs(Math.cos(th))), 6 / Math.max(1e-4, Math.abs(Math.sin(th))));
  bFloor.surf(56, 4, (u, v) => { const th = u * TAU, r = mix(PR + .9, RR(th), v); return [r * Math.cos(th), FY, r * Math.sin(th)]; }, { orient: UP, col: FLC, uv: (u, v, p) => [p[0] / 9, p[2] / 9] });
  S(-14, 14, -6, 6, -.6, FY);
  // 土台の側面（水路・水盤の下まで。外から見たとき反射の裏側が見えないようにも働く）
  const skirt = (u, v, p) => mixc(WU, WB, clamp((FY - p[1]) / 5.5, 0, 1));
  faceX(bBase, XW, -30, 30, BOT, FY, -1, skirt, 6); faceZ(bBase, -30, XW, XE, BOT, FY, -1, skirt, 6); faceZ(bBase, 30, XW, XE, BOT, FY, 1, skirt, 6); faceX(bBase, XE, -30, 30, BOT, FY, 1, skirt, 6);

  /* ===== 2. 水路（2本）・東の滝壺・広場の水盤：壁と水底 ===== */
  const CAN = [[-14, -6], [6, 14]];
  for (const [za, zb] of CAN) {
    faceZ(bBase, za, CX0, CX1, BOT, FY, 1, quayCol, 14); faceZ(bBase, zb, CX0, CX1, BOT, FY, -1, quayCol, 14);
    faceX(bBase, CX0, za, zb, BOT, FY, 1, quayCol, 14); faceX(bBase, CX1, za, zb, BOT, FY, -1, quayCol, 14);
    flat(bBase, CX0, CX1, za, zb, BOT, DEEP, (u, v) => [u, v]);
    for (const zz of [za, zb]) { const s = zz === za ? 1 : -1; bLed.surf(60, 1, (u, v) => [mix(CX0, CX1, u), WY + .05 + v * .07, zz + s * (.02 + v * .0)], { orient: [0, 0, s], col: [.55, .95, 1.25] }); }
    // 水路の縁の丸い見切り（縁石）
    for (const zz of [za, zb]) bWhite.box((CX0 + CX1) / 2, FY - .04, zz + (zz === za ? -.0 : 0) + (zz === za ? .16 : -.16), CX1 - CX0, .1, .32, W);
  }
  // 東の滝壺
  faceX(bBase, 74, -20, 20, BOT, FY, 1, quayCol, 14); faceZ(bBase, 20, 74, 84, BOT, FY, -1, quayCol, 14); faceZ(bBase, -20, 74, 84, BOT, FY, 1, quayCol, 14);
  flat(bBase, 74, 84, -20, 20, BOT, DEEP, (u, v) => [u, v]);
  bLed.surf(30, 1, (u, v) => [74.02, WY + .05 + v * .07, mix(-20, 20, u)], { orient: [1, 0, 0], col: [.55, .95, 1.25] });
  // 広場の水盤（縁石＋壁）と中央の島
  bWhite.lathe([[7.0, FY], [6.55, FY + .05], [6.15, FY + .2], [5.85, FY + .23], [5.65, FY + .12], [5.55, FY - .05], [5.5, WY + .3], [5.5, BOT]], 56, { orient: UP, col: quayCol });
  bLed.surf(56, 1, (u, v) => { const th = u * TAU; return [5.48 * Math.cos(th), WY + .05 + v * .07, 5.48 * Math.sin(th)]; }, { orient: p => [-p[0], 0, -p[2]], col: [.55, .95, 1.25] });
  flat(bBase, -6, 6, -6, 6, BOT, DEEP, (u, v) => [u, v]);
  bWhite.lathe([[3.1, BOT], [3.05, WY - .3], [2.95, WY + .2], [2.75, FY + .08], [2.45, FY + .26], [2.1, FY + .3], [1.8, FY + .26]], 40, { orient: UP, col: quayCol });
  bLed.surf(40, 1, (u, v) => { const th = u * TAU; return [3.06 * Math.cos(th), WY + .06 + v * .07, 3.06 * Math.sin(th)]; }, { orient: p => [p[0], 0, p[2]], col: [.55, .95, 1.25] });
  SC(0, 0, 5.95, -6, 14);                          // 水盤は歩けない

  /* 水路・水盤の当たり判定（橋の部分だけ開ける）。見える手すりの下で、乗り越えも防ぐ */
  const spans = [[-14, 14], ...BR.map(b => [b - BRW, b + BRW])].sort((a, b) => a[0] - b[0]);
  for (const [za, zb] of CAN) { let x = CX0; for (const [a, b] of spans) { if (a > x) S(x, a, za, zb, -6, 7); x = Math.max(x, b); } if (CX1 > x) S(x, CX1, za, zb, -6, 7); }
  S(74, 84.6, -20.4, 20.4, -6, 14);                // 東の滝壺

  /* ===== 3. ガラスの橋と手すり ===== */
  const glassDeck = (x0, x1, za, zb) => { bGlass.surf(2, 2, (u, v) => [mix(x0, x1, u), FY - .03, mix(za, zb, v)], { orient: UP, col: [1, 1, 1], uv: (u, v) => [u * 2, v * 3] }); };
  const railLine = (ax, c, a0, a1, o = {}) => {       // ガラス手すり（軸平行）。ax='x': z=c の線上を x:a0→a1
    const n = Math.max(1, Math.round((a1 - a0) / 2.8)), st = (a1 - a0) / n, hgt = o.h || 1.06;
    for (let i = 0; i < n; i++) { const p0 = a0 + i * st + .09, p1 = a0 + (i + 1) * st - .09;
      if (ax === 'x') bGlass.surf(1, 1, (u, v) => [mix(p0, p1, u), FY + .12 + v * (hgt - .12), c], { col: [1, 1, 1], uv: (u, v) => [u * 1.5, v] }); else bGlass.surf(1, 1, (u, v) => [c, FY + .12 + v * (hgt - .12), mix(p0, p1, u)], { col: [1, 1, 1], uv: (u, v) => [u * 1.5, v] }); }
    for (let i = 0; i <= n; i++) { const a = a0 + i * st; ax === 'x' ? bWhite.box(a, FY + hgt / 2, c, .1, hgt, .1, W) : bWhite.box(c, FY + hgt / 2, a, .1, hgt, .1, W); }
    ax === 'x' ? bWhite.box((a0 + a1) / 2, FY + hgt + .03, c, a1 - a0, .07, .14, W) : bWhite.box(c, FY + hgt + .03, (a0 + a1) / 2, .14, .07, a1 - a0, W);
    ax === 'x' ? bLed.box((a0 + a1) / 2, FY + .07, c, a1 - a0, .03, .06, [.6, 1, 1.25]) : bLed.box(c, FY + .07, (a0 + a1) / 2, .06, .03, a1 - a0, [.6, 1, 1.25]);
  };
  for (const [za, zb] of CAN) {
    const s = za < 0 ? -1 : 1;
    for (const b of BR) {                                   // 細い橋
      const x0 = b - BRW, x1 = b + BRW; glassDeck(x0, x1, za, zb); S(x0, x1, za, zb, -.6, FY);
      bWhite.box(x0 + .17, FY - .13, (za + zb) / 2, .34, .26, zb - za, W); bWhite.box(x1 - .17, FY - .13, (za + zb) / 2, .34, .26, zb - za, W);
      for (let z = za + 1; z < zb; z += 2) bWhite.box(b, FY - .11, z, BRW * 2, .08, .14, WU);
      railLine('z', x0 + .05, za, zb); railLine('z', x1 - .05, za, zb);
    }
    // 広場のガラス橋（中央は旧連絡路の帯が通るので白い床、両脇だけガラス）
    for (const [x0, x1] of [[-14, -5.3], [4.9, 14]]) { glassDeck(x0, x1, za, zb); bWhite.box(x0, FY - .13, (za + zb) / 2, .3, .26, zb - za, W); bWhite.box(x1, FY - .13, (za + zb) / 2, .3, .26, zb - za, W); for (let x = x0 + 1.1; x < x1; x += 2.2) bWhite.box(x, FY - .11, (za + zb) / 2, .14, .08, zb - za, WU); }
    flat(bFloor, -5.3, 4.9, za, zb, FY, FLC); bWhite.box(-5.3, FY - .13, (za + zb) / 2, .3, .26, zb - za, W); bWhite.box(4.9, FY - .13, (za + zb) / 2, .3, .26, zb - za, W);
    S(-14, 14, za, zb, -.6, FY);
    railLine('z', -13.95, za, zb); railLine('z', 13.95, za, zb);
    // 水路の縁の手すり（橋と広場の間）
    for (const zz of [za, zb]) { const zc = zz + (zz === za ? .2 : -.2); let x = CX0 + .3; for (const [a, b] of spans) { if (a - .1 > x + 1) railLine('x', zc, x, a - .1); x = Math.max(x, b + .1); } if (CX1 - .3 > x + 1) railLine('x', zc, x, CX1 - .3); }
  }
  // 東の滝壺の手すり
  railLine('z', 74.25, -19.7, 19.7); railLine('x', 19.75, 74.2, 83.6); railLine('x', -19.75, 74.2, 83.6);
  // 中央の道（広場まで）の縁に沿う細い光
  for (const [x0, x1] of [[XW + 1, -14], [14, 74]]) for (const zz of [-5.82, 5.82]) bLed.box((x0 + x1) / 2, FY + .006, zz, x1 - x0, .012, .12, [.62, .98, 1.2]);

  /* ===== 4. 白い曲面の外壁・入口の袖壁 ===== */
  const WN = Math.round(160 / 2.4);
  for (const s of [-1, 1]) {
    const xa = -76, xb = 84, zin = x => s * wallAt(x), zout = x => s * (wallAt(x) + 1.2);
    const colW = (u, v, p) => mixc(WU, W, clamp(p[1] / 6, 0, 1));
    bWall.surf(WN, 8, (u, v) => { const x = mix(xa, xb, u); return [x, v * hAt(x), zin(x)]; }, { orient: [0, 0, -s], col: colW, uv: (u, v) => [u * 40, v] });
    bWall.surf(WN, 8, (u, v) => { const x = mix(xa, xb, u); return [x, v * hAt(x), zout(x)]; }, { orient: [0, 0, s], col: colW });
    bWall.surf(WN, 2, (u, v) => { const x = mix(xa, xb, u); return [x, hAt(x), mix(zin(x), zout(x), v)]; }, { orient: UP, col: W });
    // 壁の上端の丸い縁取り
    const rim = []; for (let i = 0; i <= WN; i++) { const x = mix(xa, xb, i / WN); rim.push([x, hAt(x) + .02, (zin(x) + zout(x)) / 2]); } bWall.tube(rim, .42, 8, { col: W });
    // 壁沿いの縦のリブ（柱）
    for (let x = -68; x <= 80; x += 12) { const z = s * (wallAt(x) - .1), h = hAt(x); bWhite.lathe(smoothPts([[.95, 0], [.8, 1.5], [.62, h * .5], [.55, h - .5], [.7, h]], 3), 14, { x, z, col: (u, v, p) => mixc(WU, W, clamp(p[1] / 6, 0, 1)) }); SC(x, z, .95, -.5, h); }
    // 壁の当たり判定（円の連なり）
    for (let x = xa; x <= xb; x += 2.4) SC(x, s * (wallAt(x) + 1.3), 1.5, -.5, hAt(x));
    // 壁面の水色の光る帯
    bLed.surf(WN, 1, (u, v) => { const x = mix(xa, xb, u); return [x, 3.4 + v * .14, s * (wallAt(x) - .03)]; }, { orient: [0, 0, -s], col: [.55, .92, 1.2] });
    // 入口の袖壁（外へ向かって低くなりながら内側へ回り込む）
    const wing = (u, off) => { const x0 = -76 - 4 * sstep(0, 1, u) - off, zz = s * mix(wallAt(-76), 17, Math.pow(u, 1.15)); return [x0, zz]; };
    const hw = u => mix(hAt(-76), 3.2, Math.pow(u, 1.4));
    bWall.surf(16, 6, (u, v) => { const [x, z] = wing(u, 0); return [x, v * hw(u), z]; }, { orient: [1, 0, 0], col: colW });
    bWall.surf(16, 6, (u, v) => { const [x, z] = wing(u, 1.2); return [x, v * hw(u), z]; }, { orient: [-1, 0, 0], col: colW });
    bWall.surf(16, 2, (u, v) => { const [x, z] = wing(u, v * 1.2); return [x, hw(u), z]; }, { orient: UP, col: W });
    for (let i = 0; i <= 12; i++) { const [x, z] = wing(i / 12, .6); SC(x, z, 1.3, -.5, hw(i / 12)); }
  }
  // 東の壁（滝の壁）
  const EH = 13.5, ew = z => Math.abs(z) < 17.5 ? EH : mix(EH, hAt(84), sstep(17.5, 30, Math.abs(z)));
  bWall.surf(24, 12, (u, v) => { const z = mix(-30, 30, u); return [84, mix(BOT, ew(z), v), z]; }, { orient: [-1, 0, 0], col: (u, v, p) => p[1] > WY ? mixc(WU, W, clamp(p[1] / 8, 0, 1)) : quayCol(u, v, p) });
  bWall.surf(24, 6, (u, v) => { const z = mix(-30, 30, u); return [85.2, v * ew(z), z]; }, { orient: [1, 0, 0], col: W });
  bWall.surf(24, 2, (u, v) => { const z = mix(-30, 30, u); return [mix(84, 85.2, v), ew(z), z]; }, { orient: UP, col: W });
  S(84, 85.4, -30, 30, -6, 16);

  /* ===== 5. 白い曲面のアーチ（柱と梁がひとつながり） ===== */
  const ribXs = [-72, -56, -40, -24, 24, 40, 56], RN = TOUCH ? 22 : 34;
  for (const x of ribXs) {
    const big = x === -72, A = big ? 17.5 : 18, Hh = big ? 14 : 11.5, path = [];
    for (let i = 0; i <= RN; i++) { const ph = i / RN * PI; path.push([x, FY - .06 + Hh * Math.sin(ph), A * Math.cos(ph)]); }
    bWhite.tube(path, v => (big ? .42 : .3) + (big ? .42 : .32) * Math.pow(Math.abs(Math.cos(v * PI)), 3), TOUCH ? 6 : 8, { col: W });
    SC(x, -A, .8, -.5, Hh); SC(x, A, .8, -.5, Hh);
    // アーチの内側に走る光の線
    const lp = path.map(p => [p[0], p[1] - .16, p[2] * .985]); bLed.tube(lp.slice(4, -4), .035, 4, { col: [.6, 1, 1.25] });
  }

  /* ===== 6. 植栽（葉の形が見えるシダ・若木のカード） ===== */
  const green = () => { const k = .85 + rnd() * .3; return [k * (.92 + rnd() * .08), k, k * (.9 + rnd() * .1)]; };
  function bush(x, y, z, n, spread, sc = 1) {
    n = Math.max(2, Math.round(n * (TOUCH ? .7 : 1)));
    for (let i = 0; i < n; i++) { const a = rnd() * TAU, d = Math.sqrt(rnd()) * spread, h = (1.1 + rnd() * 1.3) * sc; bFern.card(x + Math.cos(a) * d, y, z + Math.sin(a) * d, h * (1.1 + rnd() * .5), h, rnd() * PI, { bend: (rnd() - .3) * h * .35, rows: 3, col: green(), base: .55 }); }
    for (let i = 0; i < Math.ceil(n / 4); i++) { const a = rnd() * TAU, d = Math.sqrt(rnd()) * spread * .8, h = (1.7 + rnd() * 1.6) * sc; bSap.card(x + Math.cos(a) * d, y, z + Math.sin(a) * d, h * .62, h, rnd() * PI, { bend: (rnd() - .5) * h * .22, rows: 4, col: green(), base: .6 }); }
  }
  const bowlProf = smoothPts([[.01, 0], [1.05, 0], [1.5, .28], [1.62, .75], [1.5, 1.05], [1.3, 1.08], [1.18, .98]], 3);
  function planter(x, z, s = 1) {
    bWhite.lathe(bowlProf, 24, { x, y: FY, z, rScale: s, col: (u, v, p) => mixc(WU, W, clamp((p[1] - FY) / 1.0, 0, 1)) });
    bWhite.lathe([[.01, 1.0], [1.15 * s, 1.0]], 14, { x, y: FY, z, col: [.38, .3, .24], orient: UP }); bush(x, FY + 1.0, z, 12, 1.0 * s, 1); SC(x, z, 1.5 * s, -.5, FY + 1.6);
  }
  function bed(x, z, len, ax = 'x', sc = .9) {      // 壁沿いの細長い植え込み
    ax === 'x' ? (bWhite.box(x, FY + .17, z, len, .34, 1.5, WU), bWhite.box(x, FY + .35, z, len, .03, 1.5, [.38, .3, .24])) : (bWhite.box(x, FY + .17, z, 1.5, .34, len, WU), bWhite.box(x, FY + .35, z, 1.5, .03, len, [.38, .3, .24]));
    const n = Math.round(len / 1.6); for (let i = 0; i < n; i++) { const t = (i + .5) / n - .5; ax === 'x' ? bush(x + t * len, FY + .34, z, 3, .6, sc) : bush(x, FY + .34, z + t * len, 3, .6, sc); }
    ax === 'x' ? S(x - len / 2, x + len / 2, z - .75, z + .75, -.5, FY + .34) : S(x - .75, x + .75, z - len / 2, z + len / 2, -.5, FY + .34);
  }
  // 入口の広場
  for (const s of [-1, 1]) { planter(-70, s * 9.5, 1.15); planter(-66, s * 21, 1); }
  // 広場まわり
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) planter(sx * 19, sz * 22, 1);
  // 壁沿い（滝・休憩所の位置を避けて配置）
  const NF = -46, SF = 44, NA = 40, SA = -40;       // 小さな滝（北・南）／休憩所（北・南）のx
  for (const s of [-1, 1]) for (let x = -58; x <= 74; x += 13.5) {
    if (Math.abs(x - (s < 0 ? NF : SF)) < 8 || Math.abs(x - (s < 0 ? NA : SA)) < 10 || Math.abs(x) < 20) continue;
    bed(x, s * (wallAt(x) - 1.0), 7, 'x', .85);
  }
  // 東の滝の広場（テラス）の植え込み
  for (const s of [-1, 1]) { bed(66, s * 27, 9, 'x', .9); planter(62, s * 17, 1); }

  /* ===== 7. 休憩できる小広場（ベンチ・断片の台座） ===== */
  const pedestals = [];
  function bench(x, z, s, len = 6) {
    const zc = z; bWhite.box(x, FY + .22, zc, len, .44, .95, W); bWhite.box(x, FY + .6, zc + s * .5, len, .8, .22, WU); bLed.box(x, FY + .03, zc - s * .5, len, .04, .05, [.6, 1, 1.25]);
    S(x - len / 2, x + len / 2, zc - .5, zc + .5, -.5, FY + .44);
  }
  function pedestal(id, x, z) {
    bWhite.lathe(smoothPts([[1.55, FY], [1.5, FY + .16], [1.2, FY + .36], [.8, FY + .42], [.01, FY + .42]], 3), 24, { orient: UP, col: (u, v, p) => mixc(WU, W, clamp((p[1] - FY) / .4, 0, 1)) });
    bLed.surf(32, 1, (u, v) => { const th = u * TAU, r = 1.36 + v * .12; return [x + r * Math.cos(th), FY + .425, z + r * Math.sin(th)]; }, { orient: UP, col: [.6, 1, 1.3] });
    pedestals.push([x, z]);
  }
  // 南の休憩所（断片 w0）／北の休憩所（断片 w1）
  const fragPos = {};
  for (const [s, xa, id] of [[1, SA, 'w0'], [-1, NA, 'w1']]) {
    const wz = wallAt(xa); const zb = s * (wz - 1.9), zp = s * (wz - 6.6);
    bench(xa - 5.2, zb, s); bench(xa + 5.2, zb, s);
    bed(xa, s * (wz - 1.0), 5.5, 'x', .9);
    // ベンチ脇の植栽
    for (const dx of [-9.5, 9.5]) planter(xa + dx, s * (wz - 3.2), .9);
    // 断片の台座
    bWhite.lathe(smoothPts([[2.2, FY], [2.1, FY + .12], [1.5, FY + .24]], 3), 28, { x: xa, z: zp, orient: UP, col: WU });
    const f = [xa, zp]; pedestal(id, xa, zp); fragPos[id] = f;
  }
  // 東のテラス（断片 w2）：滝の前の円形の台座
  bench(64, -13.5, 1, 7); bench(64, 13.5, -1, 7);
  { const x = 67.5, z = 0; bWhite.lathe(smoothPts([[3.0, FY], [2.9, FY + .14], [2.2, FY + .3], [1.8, FY + .34]], 3), 32, { x, z, orient: UP, col: WU }); pedestal('w2', x, z); fragPos.w2 = [x, z]; }

  // 断片の足もとの光だまり（加算の光）
  const mGlowFloor = new ME.Material({ color: 0x9fe4ff, map: TEX.glow(128, 'rgba(255,255,255,.9)', 'rgba(150,225,255,.35)'), unlit: true, opacity: .5, depthWrite: false, doubleSided: true, blending: 'additive' });
  const glowMB = new MB(); for (const [x, z] of pedestals) { glowMB.surf(1, 1, (u, v) => [x + (u - .5) * 11, FY + .03, z + (v - .5) * 11], { orient: UP, col: [1, 1, 1] }); }
  const mShaft = new ME.Material({ color: 0xcfeaff, map: TEX.shaft(), opacity: .13, unlit: true, depthWrite: false, doubleSided: true, blending: 'additive' });
  const shaftMB = new MB(); for (const [x, z] of pedestals) for (const a of [0, PI / 2]) { const ca = Math.cos(a), sa = Math.sin(a); shaftMB.surf(1, 1, (u, v) => [x + (u - .5) * 3.4 * ca, FY + .4 + v * 9, z + (u - .5) * 3.4 * sa], { col: [1, 1, 1] }); }

  /* ===== 8. 遠くのランドマーク（広場の水盤の島に立つ「水の環の塔」）の反射と足もと ===== */
  const tw = towerParts();
  const twM = new ME.Mesh(tw.col.build({ mirrorY: WY, tint: [.9, .97, 1], fade: 30, fadeMin: .45 }), mirrorOf(hm.mWhite), { receiveShadow: false, frustumCulled: false }); mirrorRoot.add(twM);

  /* ===== 9. 部品のメッシュ化 ===== */
  add('white', bWhite, hm.mWhite, { cast: true, mirror: true });
  add('wall', bWall, hm.mWhite, { cast: true, mirror: MIR });
  add('base', bBase, hm.mWhite, { cast: false });
  add('floor', bFloor, hm.mFloor, { cast: false });
  add('led', bLed, hm.mLed, { recv: false, mirror: true, tint: [.7, 1, 1] });
  add('fern', bFern, hm.mFern, { cast: false });
  add('sap', bSap, hm.mSap, { cast: false });
  add('glass', bGlass, hm.mGlass, { recv: false, order: 3 });
  add('glow', glowMB, mGlowFloor, { recv: false, order: 6, cull: false });
  add('shaft', shaftMB, mShaft, { recv: false, order: 6, cull: false });

  /* ===== 10. 水面（さざ波・流れるテクスチャ） ===== */
  const waters = [];
  function gridWater(x0, x1, z0, z1, nx, nz, amp, mat, colFn, texS = 10) {
    const n = (nx + 1) * (nz + 1), P = new Float32Array(n * 3), Nn = new Float32Array(n * 3), U = new Float32Array(n * 2), C = new Float32Array(n * 3), I = [], base = [];
    for (let j = 0, k = 0; j <= nz; j++) for (let i = 0; i <= nx; i++, k++) { const x = mix(x0, x1, i / nx), z = mix(z0, z1, j / nz); base.push([x, z]); P[k * 3] = x; P[k * 3 + 1] = WY; P[k * 3 + 2] = z; Nn[k * 3 + 1] = 1; const c = colFn(i / nx, j / nz); C[k * 3] = c[0]; C[k * 3 + 1] = c[1]; C[k * 3 + 2] = c[2]; }
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 2, d = a + nx + 1; I.push(a, b, c, a, c, d); }
    return finishWater(n, P, Nn, U, C, I, base, amp, mat, texS);
  }
  function discWater(r, nr, nth, amp, mat, colFn, texS = 10) {
    const n = (nr + 1) * (nth + 1), P = new Float32Array(n * 3), Nn = new Float32Array(n * 3), U = new Float32Array(n * 2), C = new Float32Array(n * 3), I = [], base = [];
    for (let j = 0, k = 0; j <= nr; j++) for (let i = 0; i <= nth; i++, k++) { const th = i / nth * TAU, rr = mix(3.0, r, j / nr), x = rr * Math.cos(th), z = rr * Math.sin(th); base.push([x, z]); P[k * 3] = x; P[k * 3 + 1] = WY; P[k * 3 + 2] = z; Nn[k * 3 + 1] = 1; const c = colFn(j / nr, th); C[k * 3] = c[0]; C[k * 3 + 1] = c[1]; C[k * 3 + 2] = c[2]; }
    for (let j = 0; j < nr; j++) for (let i = 0; i < nth; i++) { const a = j * (nth + 1) + i, b = a + 1, c = a + nth + 2, d = a + nth + 1; I.push(a, b, c, a, c, d); }
    return finishWater(n, P, Nn, U, C, I, base, amp, mat, texS);
  }
  function finishWater(n, P, Nn, U, C, I, base, amp, mat, texS) {
    const geo = new ME.Geometry({ positions: P, normals: Nn, uvs: U, colors: C, indices: I }), mesh = new ME.Mesh(geo, mat, { renderOrder: 2, frustumCulled: false, receiveShadow: false }); root3.add(mesh);
    const w = { geo, mesh, update(t) {
      const k1 = .55, k2 = .83;
      for (let k = 0; k < n; k++) { const x = base[k][0], z = base[k][1], u = k1 * (x + z) + t * .9, v = k2 * (x - z) + t * 1.35, h = amp * (Math.sin(u) + .5 * Math.sin(v));
        P[k * 3 + 1] = WY + h; const dx = amp * k1 * Math.cos(u) + amp * .5 * k2 * Math.cos(v), dz = amp * k1 * Math.cos(u) - amp * .5 * k2 * Math.cos(v), l = Math.hypot(dx, 1, dz); Nn[k * 3] = -dx / l; Nn[k * 3 + 1] = 1 / l; Nn[k * 3 + 2] = -dz / l;
        U[k * 2] = x / texS + t * .02; U[k * 2 + 1] = z / texS - t * .012; }
      geo.needsUpdate({ bounds: false }); } };
    waters.push(w); w.update(0); return w;
  }
  const canalCol = (f, g) => { const c = Math.abs(f - .5) * 2; return mixc([.3, .76, .95], [.16, .52, .86], sstep(.1, 1, c)); };
  const NX = TOUCH ? 30 : 60, NZ = TOUCH ? 3 : 5;
  for (const [za, zb] of CAN) gridWater(CX0, CX1, za, zb, NX, NZ, .03, hm.mWater, (f, g) => { const c = Math.abs(g - .5) * 2; return mixc([.3, .76, .95], [.16, .52, .86], sstep(.1, 1, c)); });
  gridWater(74, 84, -20, 20, TOUCH ? 8 : 14, TOUCH ? 16 : 30, .045, hm.mWater, (f, g) => mixc([.18, .55, .86], [.4, .82, 1], sstep(.1, 1, f)));
  discWater(5.5, TOUCH ? 5 : 8, TOUCH ? 32 : 56, .03, hm.mWater, (f) => mixc([.34, .8, .96], [.16, .52, .86], sstep(.2, 1, f)));

  /* ===== 11. 水の流れ（滝・らせん）と小さな滝の鉢 ===== */
  const mFlow = new ME.Material({ color: 0xd8f2ff, map: TEX.streak(), unlit: true, opacity: .8, depthWrite: false, doubleSided: true, emissive: 0x203848 });
  const flows = [];
  function ribbon(path, width, vScale, o = {}) {
    const mb = new MB(), n = path.length - 1;
    mb.surf(1, n, (u, v) => { const t = clamp(v, 0, 1) * n, i = Math.min(n - 1, Math.floor(t)), f = t - i, a = path[i], b = path[i + 1], p = [mix(a[0], b[0], f), mix(a[1], b[1], f), mix(a[2], b[2], f)], s = (u - .5) * width * (o.taper ? mix(1, o.taper, v) : 1), d = o.side(p, v); return [p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s]; }, { orient: p => [0, 0, 0], uv: (u, v) => [u, v * vScale], col: [1, 1, 1] });
    const geo = mb.build(), m = new ME.Mesh(geo, mFlow, { renderOrder: 4, frustumCulled: false, receiveShadow: false }); root3.add(m); flows.push({ geo, sp: o.speed || 1.2 }); return m;
  }
  const fallPath = (x, z, yTop, yBot, bulge = 0, dirx = 0, dirz = 0) => { const p = []; for (let i = 0; i <= 12; i++) { const t = i / 12; p.push([x + dirx * bulge * Math.sin(t * PI * .5) * .0 + dirx * bulge * t * t, mix(yTop, yBot, t), z + dirz * bulge * t * t]); } return p; };
  const sprayPts = [];
  // 東の大きな滝（3枚）
  for (const [z, w] of [[0, 9], [-13, 3.6], [13, 3.6]]) {
    bSpout.box(83.35, EH - .05, z, 1.3, .38, w + .7, W);
    ribbon(fallPath(82.8, z, EH - .1, WY + .05, -1.3, 1, 0), w, 9, { side: () => [0, 0, 1], speed: 2.0, taper: 1.15 });
    ribbon(fallPath(82.85, z, EH - .1, WY + .05, -1.4, 1, 0), w * .8, 7, { side: () => [0, 0, 1], speed: 1.6, taper: 1.1 });
    sprayPts.push([82.2, WY + .05, z, w * .45]);
  }
  add('spout', bSpout, hm.mWhite, { cast: true });
  // 壁の小さな滝（鉢つき）
  const bowls = [];
  for (const [s, x] of [[-1, NF], [1, SF]]) {
    const wz = wallAt(x), zs = s * (wz - .55), zb = s * (wz - 2.4);
    bSpout.box(x, 5.4, zs, 2.4, .32, 1.2, W); bSpout.lathe(smoothPts([[.4, 0], [.38, 5.2], [.5, 5.4]], 2), 12, { x: x - 1.8, z: s * (wz - .2) });
    ribbon(fallPath(x, s * (wz - 1.25), 5.3, FY + .66, 0, 0, 0), 1.8, 5, { side: () => [1, 0, 0], speed: 1.9, taper: 1.2 }); ribbon(fallPath(x, s * (wz - 1.25), 5.3, FY + .66, 0, 0, 0), 1.2, 4, { side: () => [0, 0, 1], speed: 1.5, taper: 1.3 });
    bowls.push([x, zb, s]);
    bWhite.lathe(smoothPts([[.01, FY], [2.5, FY], [2.5, FY + .72], [2.36, FY + .84], [2.15, FY + .8], [2.05, FY + .64]], 3), 28, { x, z: zb, col: (u, v, p) => mixc(WU, W, clamp((p[1] - FY) / .8, 0, 1)) });
    SC(x, zb, 2.5, -.5, FY + .86); sprayPts.push([x, FY + .7, s * (wz - 1.25), .5]);
    bush(x - 3.6, FY, s * (wz - 1.6), 8, 1.1, .8); bush(x + 3.6, FY, s * (wz - 1.6), 8, 1.1, .8);
  }
  add('spout', bSpout, hm.mWhite, { cast: true });
  const mBowlW = hm.mBasin;
  for (const [x, z] of bowls) { const w = discWater(2.0, 3, 24, .015, mBowlW, f => mixc([.4, .84, 1], [.22, .6, .9], f)); w.mesh.setPosition(x, FY + .62 - WY, z); w.bowl = true; }
  // 広場の中央に立つ塔を巻くらせんの水
  for (let k = 0; k < 2; k++) { const path = [], a0 = k * PI; for (let i = 0; i <= 46; i++) { const t = i / 46, a = a0 + t * TAU * 1.6, r = mix(3.4, 1.3, Math.pow(t, .8)); path.push([r * Math.cos(a), mix(FY + .5, 24, t), r * Math.sin(a)]); } ribbon(path, .8, 8, { side: () => [0, 1, 0], speed: 1.1 + k * .25 }); }
  // 島のまわりの噴き出し口（輪）
  sprayPts.push(...[0, 1, 2, 3, 4, 5, 6, 7].map(i => [3.0 * Math.cos(i * PI / 4), FY + .2, 3.0 * Math.sin(i * PI / 4), -1 - i]));

  /* ===== 12. 霧・しぶき・浮遊する水滴 ===== */
  const quadMB = new MB(); quadMB.v([-.5, -.5, 0], [0, 0, 1], [0, 0], [1, 1, 1]); quadMB.v([.5, -.5, 0], [0, 0, 1], [1, 0], [1, 1, 1]); quadMB.v([.5, .5, 0], [0, 0, 1], [1, 1], [1, 1, 1]); quadMB.v([-.5, .5, 0], [0, 0, 1], [0, 1], [1, 1, 1]); quadMB.quad(0, 1, 2, 3);
  const quadG = quadMB.build(), mMist = new ME.Material({ color: 0xeaf7ff, map: TEX.mist(), unlit: true, opacity: .2, depthWrite: false, doubleSided: true });
  const puffs = []; const addPuff = (x, y, z, s) => { const m = new ME.Mesh(quadG, mMist, { frustumCulled: false, renderOrder: 5 }); m.setPosition(x, y, z); m.setScale(s, s * .5, s); root3.add(m); puffs.push({ m, x, y, z, s, ph: rnd() * 6 }); };
  for (let i = 0; i < (TOUCH ? 4 : 8); i++) addPuff(80 + rnd() * 2, WY + 1 + rnd() * 2.5, (rnd() - .5) * 34, 8 + rnd() * 6);
  for (const [x, z] of bowls) addPuff(x, FY + 1.2, z, 5);
  const spray = new ME.ParticleSystem({ capacity: TOUCH ? 260 : 600, gravity: [0, -7, 0], size: .13, glow: true, color: 0xdff6ff });
  const float = new ME.ParticleSystem({ capacity: TOUCH ? 160 : 420, gravity: [0, -.4, 0], size: .09, glow: true, color: 0xcdeeff });
  root3.add(spray.mesh); root3.add(float.mesh);

  /* ===== 13. 毎フレームの更新（近いときだけ） ===== */
  let near = false;
  function update(t, dt) {
    const cp = eng.camera.getWorldPosition(), d = Math.hypot(cp[0] - cx, cp[2] - cz); near = d < 170 && root3.visible !== false;
    if (!near) return;
    for (const w of waters) if (!w.bowl || d < 70) w.update(t);
    for (const f of flows) { const U = f.geo.uvs; for (let i = 1; i < U.length; i += 2) U[i] -= dt * f.sp; f.geo.needsUpdate({ bounds: false }); }
    for (const p of puffs) { p.m.lookAt([cp[0] - cx, p.y, cp[2] - cz]); const k = 1 + .06 * Math.sin(t * .4 + p.ph); p.m.setScale(p.s * k, p.s * .45 * k, p.s); p.m.setPosition(p.x + Math.sin(t * .1 + p.ph) * 1.0, p.y, p.z); }
    if (dt > 0) {
      for (const [x, y, z, w] of sprayPts) {
        if (w < 0) { if (Math.random() < dt * 3) { const a = Math.atan2(z, x); spray.emit({ x: cx + x, y: cz * 0 + y, z: cz + z, count: 1, speed: 4.1, spread: .12, direction: [Math.cos(a) * .72, .7, Math.sin(a) * .72], life: 1.2, size: .1 }); } continue; }
        if (Math.random() < dt * (w > 2 ? 26 : 12)) spray.emit({ x: cx + x + (Math.random() - .5) * w, y, z: cz + z + (Math.random() - .5) * w * (x > 70 ? 1 : .4), count: 2, speed: 2.4, spread: .8, direction: [x > 70 ? -.4 : 0, 1, 0], life: .9, size: .11 });
      }
      if (Math.random() < dt * 12) float.emit({ x: cx + (Math.random() - .5) * 120, y: 1 + Math.random() * 7, z: cz + (Math.random() - .5) * 28, count: 1, speed: .05, spread: 1, life: 5, size: .08 + Math.random() * .06 });
    }
    spray.update(dt); float.update(dt);
  }
  anims.push((t, dt) => update(t, dt));

  /* ===== 14. ゲームへ渡す：断片・転送装置 ===== */
  for (const id of ['w0', 'w1', 'w2']) { const [x, z] = fragPos[id]; frag(id, cx + x, 1.62, cz + z); }
  pad('water', '水の回廊', cx - 10, cz + 0, FY);
  return { root: root3, meshes, fragPos, tris: [bWhite, bWall, bBase, bFloor, bGlass, bLed, bFern, bSap].reduce((a, b) => a + b.tris, 0) };
}

root.CleanCoreWater = { build, far, FY, WY };
})(window);
