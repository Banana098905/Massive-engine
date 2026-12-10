/* Clean Core — hall.js
 * 中央ホール（白・水・ガラスの吹き抜け施設）の構築。MASSIVE ENGINE の Mesh / Geometry / Material / Group / PointLight /
 * ParticleSystem / PostProcessPipeline のみを使い、外部アセットなし（テクスチャは canvas 生成）。
 *   CleanCoreHall.build(env) → { FL, floorH, update(t, dt, cam), ... }
 */
(function (root) {
'use strict';
const ME = root.MassiveEngine, G = root.CCGeo;
const { MB, M4, TEX, clamp, mix, sstep, mulc, mixc, TAU, PI } = G;

/* ---------- 寸法 ---------- */
const FL = .5, WY = 0, LAGF = -.35;            // 床の高さ / ラグーン水面 / ラグーン内を歩く高さ
const RW = 49, LV = [7.5, 15, 22.5], SL = .85, TOPY = 30.6;
const CORE_Y = 11.5, WFA = [30, 90, 150, 210, 270, 330].map(d => d * PI / 180);
const W = [.94, .962, .98], WU = [.8, .88, .95], WB = [.55, .78, .92];
const pol = (r, th, y) => [r * Math.cos(th), y, -r * Math.sin(th)];
const thOf = (x, z) => Math.atan2(-z, x);
const wrapA = a => { a = (a + PI) % TAU; if (a < 0) a += TAU; return a - PI; };
const lagR = th => 17.2 + 2.7 * Math.sin(2 * th + .6) + 1.7 * Math.sin(3 * th - .9) + 1.1 * Math.sin(5 * th + 2.0);
const notch = th => { let m = 0; for (const a of WFA) { const d = wrapA(th - a); m = Math.max(m, Math.exp(-(d * d) / (.085 * .085))); } return m; };
const RN = [41.8, 40.6, 39.4];
const balIn = (th, l) => mix(38.8 + 1.1 * Math.sin(3 * th + .4 + 1.3 * l) + .7 * Math.sin(5 * th - 1.1 * l + .7), RN[l], notch(th));
const outward = p => [p[0], 0, p[2]], inward = p => [-p[0], 0, -p[2]];
const smoothPts = (pts, sub = 4) => { const out = []; for (let i = 0; i < pts.length - 1; i++) { const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)]; for (let k = 0; k < sub; k++) { const t = k / sub, t2 = t * t, t3 = t2 * t; out.push([0, 1].map(d => .5 * (2 * p1[d] + (-p0[d] + p2[d]) * t + (2 * p0[d] - 5 * p1[d] + 4 * p2[d] - p3[d]) * t2 + (-p0[d] + 3 * p1[d] - 3 * p2[d] + p3[d]) * t3))); } } out.push(pts[pts.length - 1]); return out; };

function build(env) {
  const { eng, solids, anims, TOUCH } = env, rnd = G.rng(31);
  const root3 = new ME.Group(); eng.add(root3);
  const mirrorRoot = new ME.Group(); eng.add(mirrorRoot);
  const q = TOUCH ? .6 : 1;           // タッチ端末は分割数を減らす
  const SEG = Math.round(160 * q), META = {};

  /* ---------- マテリアル ---------- */
  const lift = 0x0a1822;
  const mWhite = new ME.Material({ color: 0xffffff, vertexColors: true, specular: .5, shininess: 55, emissive: lift });
  const mFloor = new ME.Material({ color: 0xffffff, vertexColors: true, map: TEX.floor(), specular: .85, shininess: 110, emissive: lift });
  const mGlass = new ME.Material({ color: 0xd2f0ff, vertexColors: true, map: TEX.glass(), opacity: .2, specular: 1, shininess: 160, doubleSided: true, emissive: 0x0a1c28 });
  const mLed = new ME.Material({ color: 0xffffff, vertexColors: true, unlit: true });
  const mFern = new ME.Material({ color: 0xffffff, vertexColors: true, map: TEX.fern(), alphaTest: .42, doubleSided: true, specular: .05, emissive: 0x10240f });
  const mSap = new ME.Material({ color: 0xffffff, vertexColors: true, map: TEX.sapling(), alphaTest: .42, doubleSided: true, specular: .05, emissive: 0x10240f });
  const mWaterTex = TEX.water();
  const mWater = new ME.Material({ color: 0xffffff, vertexColors: true, map: mWaterTex, opacity: .74, transparent: true, depthWrite: false, doubleSided: true, specular: 1, shininess: 180, emissive: 0x0b3552 });
  const mBasin = new ME.Material({ color: 0xffffff, vertexColors: true, map: mWaterTex, opacity: .82, transparent: true, depthWrite: false, doubleSided: true, specular: 1, shininess: 160, emissive: 0x0b3552 });
  const mirrorOf = m => { const c = m.clone(); c.doubleSided = true; c.map = m.map; return c; };

  const bWhite = new MB(), bFloor = new MB(), bGlass = new MB(), bLed = new MB(), bFern = new MB(), bSap = new MB();

  /* ====================================================================
   * 1. 床・ラグーン・縁
   * ==================================================================== */
  // 床の上面（ラグーン縁の外側から壁まで）
  bFloor.surf(SEG, 14, (u, v) => { const th = u * TAU, r0 = lagR(th) + 2.3; return pol(mix(r0, RW + .3, v), th, FL); }, { orient: [0, 1, 0], col: W, uv: (u, v, p) => [p[0] / 9, p[2] / 9] });
  // 縁の丸いカーブ（白い曲線の縁）＋水中へ下りる壁
  const curb = [[2.3, FL], [1.8, FL + .06], [1.35, FL + .24], [.95, FL + .37], [.55, FL + .36], [.25, FL + .22], [.07, FL - .05], [0, -.35], [0, -1.6]];
  bWhite.surf(SEG, curb.length - 1, (u, v) => { const th = u * TAU, t = clamp(v, 0, 1) * (curb.length - 1), i = Math.min(curb.length - 2, Math.floor(t)), f = t - i, a = curb[i], b = curb[i + 1]; return pol(lagR(th) + mix(a[0], b[0], f), th, mix(a[1], b[1], f)); },
    { orient: [0, 1, 0], col: (u, v, p) => p[1] < WY ? mixc(WB, [.35, .62, .82], clamp(-p[1] / 1.4, 0, 1)) : W });
  // 縁の内側のLEDライン（水面すれすれ）
  bLed.surf(SEG, 1, (u, v) => { const th = u * TAU; return pol(lagR(th) - .01 + v * .0, th, WY + .05 + v * .09); }, { orient: inward, col: [.55, .95, 1.25] });

  for (const dr of [3.3, 3.62]) bLed.surf(SEG, 1, (u, v) => { const th = u * TAU; return pol(lagR(th) + dr + v * .07, th, FL + .012); }, { orient: [0, 1, 0], col: [.62, .98, 1.2] });
  // 中央の島（コアの台座）
  const island = [[3.75, -1.6], [3.75, -.5], [3.7, FL - .2], [3.35, FL - .02], [2.6, FL], [.01, FL]];
  bWhite.lathe(island, 40, { col: (u, v, p) => p[1] < WY ? WB : W });
  bLed.lathe([[3.12, FL + .03], [2.95, FL + .03]], 40, { col: [.6, 1, 1.3] });
  const stem = [[2.5, FL], [2.1, FL + .35], [1.35, FL + .8], [.95, FL + 1.5], [.82, FL + 2.4], [.8, FL + 2.9]];
  bWhite.lathe(smoothPts(stem.map(p => [p[0], p[1]]), 3), 32, { col: (u, v) => mixc(WU, W, v) });
  bWhite.lathe(smoothPts([[.8, FL + 2.9], [1.05, FL + 3.1], [1.3, FL + 3.3], [1.1, FL + 3.55], [.5, FL + 3.7], [.05, FL + 3.72]], 3), 32, { col: W });
  bLed.lathe([[1.0, FL + 2.95], [1.12, FL + 2.95], [1.12, FL + 3.04], [1.0, FL + 3.04]], 32, { col: [.6, 1, 1.3] });
  solids.push({ cx: 0, cz: 0, r: 3.8, y0: -2, y1: FL + 8, on: true });

  /* ====================================================================
   * 2. 柱（外へ広がる有機的な形）と上の梁
   * ==================================================================== */
  const colProf = [[2.7, -1], [2.25, .8], [1.55, 2.6], [1.1, 4.6], [1.0, 6.0]];
  for (const lv of LV) { const b = lv - SL; colProf.push([1.0, b - 1.1], [1.25, b - .45], [1.95, b + .15], [2.1, lv - .1], [1.55, lv + .5], [1.05, lv + 1.5]); }
  colProf.push([1.0, 27.8], [1.45, 29.0], [2.2, 30.1], [2.6, TOPY]);
  const colDense = smoothPts(colProf, 3);
  const NC = 12, colX = [];
  for (let k = 0; k < NC; k++) {
    const th = (15 + 30 * k) * PI / 180, r = 34, c = pol(r, th, 0), from = bWhite.count;
    bWhite.lathe(colDense, Math.round(28 * Math.max(q, .75)), { x: c[0], z: c[2], col: (u, v, p) => { const h = p[1]; return mixc(mixc(WU, W, clamp(h / 5, 0, 1)), [.8, .9, .96], 0); } });
    solids.push({ cx: c[0], cz: c[2], r: 1.6, y0: 0, y1: TOPY, on: true }); colX.push(c);
  }
  // 上部の環状梁（柱の頭をつなぐ）
  bWhite.lathe([[31.4, 29.8], [36.6, 29.8], [37.1, 30.1], [37.1, 30.7], [36.6, 31.0], [31.4, 31.0], [31.0, 30.7], [31.0, 30.1]], 120, { col: W, close: true });
  bLed.lathe([[36.7, 29.77], [31.3, 29.77]], 120, { col: [.6, 1, 1.3] });

  /* ====================================================================
   * 3. バルコニー（3層、うねる曲面の縁、ガラスの手すり）
   * ==================================================================== */
  LV.forEach((lv, l) => {
    const bot = lv - SL, ed = [[.55, bot], [.22, bot + .04], [.04, bot + .26], [0, bot + .55], [.05, lv - .24], [.22, lv - .04], [.6, lv]];
    // 下面（白い天井。少し青みの陰）
    bWhite.surf(SEG, 6, (u, v) => { const th = u * TAU, r0 = balIn(th, l) + .55; return pol(mix(r0, RW + .4, v), th, bot); }, { orient: [0, -1, 0], col: (u, v) => mixc(WU, [.86, .92, .97], v) });
    // 縁の丸み
    bWhite.surf(SEG, ed.length - 1, (u, v) => { const th = u * TAU, t = clamp(v, 0, 1) * (ed.length - 1), i = Math.min(ed.length - 2, Math.floor(t)), f = t - i, a = ed[i], b = ed[i + 1]; return pol(balIn(th, l) + mix(a[0], b[0], f), th, mix(a[1], b[1], f)); }, { orient: inward, col: (u, v) => mixc(WU, W, v) });
    // 上面
    bWhite.surf(SEG, 4, (u, v) => { const th = u * TAU; return pol(mix(balIn(th, l) + .6, RW + .4, v), th, lv); }, { orient: [0, 1, 0], col: W, uv: (u, v, p) => [p[0] / 9, p[2] / 9] });
    // 縁の下のLEDライン
    bLed.surf(SEG, 1, (u, v) => { const th = u * TAU; return pol(balIn(th, l) + .7 + v * .22, th, bot - .005); }, { orient: [0, -1, 0], col: [.6, 1, 1.3] });
    // ガラス手すり + 手すりパイプ + 支柱
    const gR = th => balIn(th, l) + .75;
    bGlass.surf(SEG, 1, (u, v) => { const th = u * TAU; return pol(gR(th), th, lv + .06 + v * 1.18); }, { orient: outward, col: [1, 1, 1], uv: (u, v) => [u * 40, v] });
    const rail = []; for (let i = 0; i <= SEG; i++) { const th = i / SEG * TAU; rail.push(pol(gR(th), th, lv + 1.28)); }
    bWhite.tube(rail, .075, 6, { col: W });
    const rail2 = []; for (let i = 0; i <= SEG; i++) { const th = i / SEG * TAU; rail2.push(pol(gR(th), th, lv + .1)); }
    bWhite.tube(rail2, .09, 6, { col: W });
    for (let i = 0; i < 96; i++) { const th = i / 96 * TAU, p = pol(gR(th), th, lv); bWhite.box(p[0], lv + .65, p[2], .1, 1.2, .1, W); }
  });

  /* ====================================================================
   * 4. 外壁（柱・ガラス・門・梁）
   * ==================================================================== */
  const NB = 24, DB = TAU / NB;
  // 壁のピア（ふくらむ円柱）
  const pierProf = [[2.15, -1], [1.75, 1.4], [1.45, 3.5], [1.4, 5.2]];
  for (const lv of LV) pierProf.push([1.4, lv - 2], [1.75, lv - .9], [1.9, lv + .3], [1.5, lv + 1.2]);
  pierProf.push([1.4, 28.5], [1.9, 30.0], [2.3, TOPY]);
  const pierDense = smoothPts(pierProf, 3);
  for (let k = 0; k < NB; k++) {
    const th = (k + .5) * DB, c = pol(RW + .1, th, 0);
    bWhite.lathe(pierDense, 18, { x: c[0], z: c[2], col: (u, v, p) => mixc(WU, W, clamp(p[1] / 6, 0, 1)) });
    solids.push({ cx: c[0], cz: c[2], r: 1.95, y0: 0, y1: TOPY, on: true });
  }
  // 壁面ガラス（ベイごと、上端はアーチ）＋ 無柱の見切り
  for (let k = 0; k < NB; k++) {
    const thc = k * DB, half = DB / 2 - .046, gate = k % 3 === 0, y0 = gate ? 8.9 : FL;
    bGlass.surf(14, 6, (u, v) => { const s = u * 2 - 1, th = thc + s * half, top = TOPY - 2.2 + 2.0 * Math.cos(s * PI / 2); return pol(RW + .85, th, mix(y0, top, v)); }, { orient: inward, col: [1, 1, 1], uv: (u, v) => [u * 3, v * 3] });
    // 縦のマリオン
    for (const s of [-.33, .33]) { const th = thc + s * half, top = TOPY - 2.2 + 2.0 * Math.cos(s * PI / 2); const p = pol(RW + .85, th, 0); bWhite.box(p[0], (y0 + top) / 2, p[2], .16, top - y0, .22, W); }
    if (!gate) { // 歩けない壁：当たり判定（円の連なり）
      for (let i = 0; i <= 7; i++) { const th = thc + (i / 7 * 2 - 1) * half, p = pol(RW + .7, th, 0); solids.push({ cx: p[0], cz: p[2], r: 1.1, y0: 0, y1: TOPY, on: true }); }
    } else { // 門：アーチ枠
      const hw = 3.9 / (RW + .4), path = [];
      for (let i = 0; i <= 40; i++) { const t = i / 40, s = Math.cos(PI * t); let y; if (t < .2) y = FL + (3.7 - FL) * (t / .2); else if (t > .8) y = FL + (3.7 - FL) * ((1 - t) / .2); else y = 3.7 + 2.6 * Math.sin((t - .2) / .6 * PI); const th = thc + (t < .2 ? -1 : t > .8 ? 1 : -Math.cos((t - .2) / .6 * PI)) * hw; path.push(pol(RW + .3, th, y)); }
      bWhite.tube(path, .5, 8, { col: W });
    }
  }
  // 各階の水平な帯（外周のファシア）
  for (const lv of LV) bWhite.lathe([[47.9, lv - .35], [50.6, lv - .35], [51.0, lv], [51.0, lv + .7], [50.6, lv + 1.05], [47.9, lv + 1.05]], 160, { col: W, close: true });
  // 外周の梁
  bWhite.lathe([[47.6, TOPY - .9], [51.4, TOPY - .9], [51.9, TOPY - .5], [51.9, TOPY + .5], [51.4, TOPY + .9], [47.6, TOPY + .9]], 160, { col: W, close: true });

  // 門前のスロープ（床 FL → 外の通路 0）
  for (let k = 0; k < NB; k += 3) {
    const th = k * DB, tx = [-Math.sin(th), 0, -Math.cos(th)], bx = pol(RW + .3, th, 0);
    bFloor.surf(2, 4, (u, v) => { const r = RW + .3 + v * 4.4, c = pol(r, th, mix(FL, .06, v)); return [c[0] + tx[0] * (u - .5) * 9, c[1], c[2] + tx[2] * (u - .5) * 9]; }, { orient: [0, 1, 0], col: W, uv: (u, v, p) => [p[0] / 9, p[2] / 9] });
  }

  /* ====================================================================
   * 5. 屋根（放射状のリブ + 環 + 天窓リング）
   * ==================================================================== */
  const NR = 24, apexR = 12, apexY = 50;
  const ribPath = (th, off = 0) => { const p = []; for (let i = 0; i <= 24; i++) { const f = i / 24 * PI / 2; p.push(pol(apexR + (RW + 1 - apexR) * Math.cos(f) + off, th, TOPY + (apexY - TOPY) * Math.sin(f))); } return p; };
  for (let k = 0; k < NR; k++) bWhite.tube(ribPath(k * TAU / NR), t => mix(.55, .25, t), 6, { col: (u, v) => W });
  for (const f of [.3, .62, .95, 1.22]) { const r = apexR + (RW + 1 - apexR) * Math.cos(f), y = TOPY + (apexY - TOPY) * Math.sin(f), pth = []; for (let i = 0; i <= 96; i++) pth.push(pol(r, i / 96 * TAU, y)); bWhite.tube(pth, .26, 5, { col: W }); }
  bWhite.lathe([[10.4, apexY - .6], [13.5, apexY - .6], [14.2, apexY - .1], [14.2, apexY + .6], [13.5, apexY + 1], [10.4, apexY + 1]], 96, { col: W, close: true });
  bLed.lathe([[10.45, apexY - .64], [13.4, apexY - .64]], 96, { col: [.8, 1.05, 1.2] });
  // ガラスの屋根板（ごく薄い）
  for (let k = 0; k < NR; k++) { const th0 = k * TAU / NR + .015, th1 = (k + 1) * TAU / NR - .015; bGlass.surf(2, 14, (u, v) => { const f = v * PI / 2, r = apexR + (RW + 1 - apexR) * Math.cos(f) - .15, th = mix(th0, th1, u); return pol(r, th, TOPY + (apexY - TOPY) * Math.sin(f) - .15); }, { orient: [0, -1, 0], col: [1, 1, 1], uv: (u, v) => [u * 2, v * 6] }); }

  /* ====================================================================
   * 6. 水盤（滝の受け）＋ 滝・ノズル
   * ==================================================================== */
  const basinC = [], basinW = [];
  WFA.forEach((a, i) => {
    const r = RN[2] - 1.1, c = pol(r, a, 0), bR = 2.7;
    bWhite.lathe(smoothPts([[bR + .5, 0], [bR + .45, FL * 0 + .5], [bR + .3, FL + .55], [bR + .05, FL + .88], [bR - .2, FL + .86], [bR - .42, FL + .6], [bR - .45, FL + .2]], 2).map(p => [p[0], p[1]]), 40, { x: c[0], z: c[2], col: (u, v, p) => mixc(WU, W, clamp(p[1] / .9, 0, 1)) });
    bLed.lathe([[bR - .3, FL + .56], [bR - .43, FL + .56]], 40, { x: c[0], z: c[2], col: [.6, 1, 1.3] });
    solids.push({ cx: c[0], cz: c[2], r: bR + .4, y0: 0, y1: FL + 1.7, on: true });
    basinC.push({ x: c[0], z: c[2], a, y: FL + .46, r: bR - .45 });
  });

  /* ---------- 植物 ---------- */
  const green = () => { const k = .85 + rnd() * .3; return [k * (.92 + rnd() * .08), k, k * (.9 + rnd() * .1)]; };
  function bush(x, y, z, n, spread, sc = 1) {
    for (let i = 0; i < n; i++) { const a = rnd() * TAU, d = Math.sqrt(rnd()) * spread, h = (1.2 + rnd() * 1.3) * sc; bFern.card(x + Math.cos(a) * d, y, z + Math.sin(a) * d, h * (1.1 + rnd() * .5), h, rnd() * PI, { bend: (rnd() - .3) * h * .35, rows: 3, col: green(), base: .55 }); }
    for (let i = 0; i < Math.ceil(n / 4); i++) { const a = rnd() * TAU, d = Math.sqrt(rnd()) * spread * .8, h = (1.8 + rnd() * 1.7) * sc; bSap.card(x + Math.cos(a) * d, y, z + Math.sin(a) * d, h * .62, h, rnd() * PI, { bend: (rnd() - .5) * h * .22, rows: 4, col: green(), base: .6 }); }
  }
  const bowlProf = smoothPts([[.01, 0], [1.05, 0], [1.5, .28], [1.62, .75], [1.5, 1.05], [1.3, 1.08], [1.18, .98]], 3);
  function planter(r, deg, s = 1) { const th = deg * PI / 180, c = pol(r, th, FL); bWhite.lathe(bowlProf, 28, { x: c[0], y: FL, z: c[2], rScale: s, col: (u, v, p) => mixc(WU, W, clamp((p[1] - FL) / 1.0, 0, 1)) }); bWhite.lathe([[0.01, 1.0], [1.15 * s, 1.0]], 16, { x: c[0], y: FL, z: c[2], col: [.38, .3, .24], orient: [0, 1, 0] }); bush(c[0], FL + 1.0, c[2], 12, 1.0 * s, 1); solids.push({ cx: c[0], cz: c[2], r: 1.55 * s, y0: 0, y1: FL + 1.6, on: true }); }
  [[27.5, 22], [28.5, 78], [27, 138], [28, 196], [27.5, 262], [28.5, 322]].forEach(p => planter(p[0], p[1]));
  // 縁に沿った小さな植え込み
  for (let i = 0; i < 20; i++) { const th = (i + rnd() * .6) / 20 * TAU, r = lagR(th) + 2.0 + rnd() * .7, c = pol(r, th, FL); bush(c[0], FL + .02, c[2], 3, .5, .55); }
  // 水盤まわり
  basinC.forEach(b => { for (let i = 0; i < 5; i++) { const a = (i / 5 + rnd() * .1) * TAU, p = [b.x + Math.cos(a) * (b.r + .55), b.z + Math.sin(a) * (b.r + .55)]; bush(p[0], FL + .1, p[1], 3, .6, .8); } });
  // バルコニーの植え込み（縁に沿って）
  LV.forEach((lv, l) => { for (let i = 0; i < 26; i++) { const th = (i + .4 + rnd() * .3) / 26 * TAU; if (notch(th) > .15) continue; const c = pol(balIn(th, l) + 1.9, th, lv); bWhite.box(c[0], lv + .25, c[2], 1.3, .5, 1.3, W, { top: W }); bush(c[0], lv + .5, c[2], 5, .5, .75); } });

  /* ====================================================================
   * 7. 光の柱 / 壁の歯車 / ベンチ
   * ==================================================================== */
  const bShaft = new MB();
  for (let i = 0; i < 7; i++) { const th = rnd() * TAU, r = 9 + rnd() * 26, c = pol(r, th, 0), w = 5 + rnd() * 4, h = 32, yaw = rnd() * PI; for (const ya of [yaw, yaw + PI / 2]) { const ca = Math.cos(ya), sa = Math.sin(ya); const b = bShaft.count; bShaft.v([c[0] - ca * w, FL, c[2] - sa * w], [0, 0, 1], [0, 0], [1, 1, 1]); bShaft.v([c[0] + ca * w, FL, c[2] + sa * w], [0, 0, 1], [1, 0], [1, 1, 1]); bShaft.v([c[0] + ca * w * .5 + 6, FL + h, c[2] + sa * w * .5 - 3], [0, 0, 1], [1, 1], [1, 1, 1]); bShaft.v([c[0] - ca * w * .5 + 6, FL + h, c[2] - sa * w * .5 - 3], [0, 0, 1], [0, 1], [1, 1, 1]); bShaft.quad(b, b + 1, b + 2, b + 3); } }

  /* ---------- メッシュ化 ---------- */
  const meshes = {};
  function add(name, mb, mat, o = {}) {
    if (!mb.count) return null;
    const g = mb.build(), m = new ME.Mesh(g, mat, { castShadow: !!o.cast, receiveShadow: o.recv !== false, renderOrder: o.order || 0, frustumCulled: o.cull !== false, name }); root3.add(m); meshes[name] = m;
    if (o.mirror) { const mg = mb.build({ mirrorY: WY, tint: o.tint || [.92, .98, 1], fade: 40, fadeMin: .42 }), mm = new ME.Mesh(mg, mirrorOf(mat), { receiveShadow: false, name: name + '_mirror', frustumCulled: false }); mirrorRoot.add(mm); }
    return m;
  }
  add('white', bWhite, mWhite, { cast: true, mirror: true });
  add('floor', bFloor, mFloor, { cast: false });
  add('led', bLed, mLed, { recv: false, mirror: true, tint: [.7, 1, 1] });
  add('fern', bFern, mFern, { cast: false, mirror: true, tint: [.75, .95, 1] });
  add('sap', bSap, mSap, { cast: false, mirror: true, tint: [.75, .95, 1] });
  add('glass', bGlass, mGlass, { recv: false, order: 3 });
  const shaftMat = new ME.Material({ color: 0xcfeaff, map: TEX.shaft(), opacity: .16, unlit: true, depthWrite: false, doubleSided: true, blending: 'additive' });
  add('shaft', bShaft, shaftMat, { recv: false, order: 6, cull: false });


  /* ====================================================================
   * 8. 水面（ラグーン / 水盤）— 波・テクスチャ流れ・水中色
   * ==================================================================== */
  const waters = [];
  function polarWater(cx, cz, y, r0, rOutFn, nr, nth, amp, mat, colFn, texS = 11) {
    const n = (nr + 1) * (nth + 1), P = new Float32Array(n * 3), Nn = new Float32Array(n * 3), U = new Float32Array(n * 2), C = new Float32Array(n * 3), I = [], base = [];
    for (let j = 0, k = 0; j <= nr; j++) for (let i = 0; i <= nth; i++, k++) { const th = i / nth * TAU, rr = mix(r0, rOutFn(th), j / nr), x = cx + rr * Math.cos(th), z = cz - rr * Math.sin(th); base.push([x, z]); P[k * 3] = x; P[k * 3 + 1] = y; P[k * 3 + 2] = z; Nn[k * 3 + 1] = 1; const c = colFn(j / nr, th); C[k * 3] = c[0]; C[k * 3 + 1] = c[1]; C[k * 3 + 2] = c[2]; }
    for (let j = 0; j < nr; j++) for (let i = 0; i < nth; i++) { const a = j * (nth + 1) + i, b = a + 1, c = a + nth + 2, d = a + nth + 1; I.push(a, b, c, a, c, d); }
    const geo = new ME.Geometry({ positions: P, normals: Nn, uvs: U, colors: C, indices: I }), mesh = new ME.Mesh(geo, mat, { renderOrder: 2, frustumCulled: false, receiveShadow: false });
    root3.add(mesh);
    const w = { geo, mesh, update(t) {
      const k1 = .55, k2 = .83;
      for (let k = 0; k < n; k++) { const x = base[k][0], z = base[k][1], u = k1 * (x + z) + t * .9, v = k2 * (x - z) + t * 1.35, h = amp * (Math.sin(u) + .5 * Math.sin(v));
        P[k * 3 + 1] = y + h; const dx = amp * k1 * Math.cos(u) + amp * .5 * k2 * Math.cos(v), dz = amp * k1 * Math.cos(u) - amp * .5 * k2 * Math.cos(v), l = Math.hypot(dx, 1, dz); Nn[k * 3] = -dx / l; Nn[k * 3 + 1] = 1 / l; Nn[k * 3 + 2] = -dz / l;
        U[k * 2] = x / texS + t * .018; U[k * 2 + 1] = z / texS - t * .012; }
      geo.needsUpdate({ bounds: false }); } };
    waters.push(w); w.update(0); return w;
  }
  polarWater(0, 0, WY, 3.6, th => lagR(th) + .1, TOUCH ? 14 : 22, TOUCH ? 64 : 96, .035, mWater, (f, th) => mixc([.18, .55, .86], [.45, .84, 1], sstep(.2, 1, f)));
  basinC.forEach(b => polarWater(b.x, b.z, b.y, 0, () => b.r, 6, 28, .015, mBasin, f => mixc([.55, .82, .96], [.85, .97, 1], f), 5));

  /* ====================================================================
   * 9. コア・ジンバル（光る球 + 歯車リング）
   * ==================================================================== */
  const XY = (mb, from) => mb.xform(M4.trs(0, 0, 0, PI / 2, 0, 0), from);   // Y軸の旋回体 → Z軸の輪へ
  function band(mb, R, w, t, seg, col) { const f = mb.count; mb.lathe([[R - t / 2, -w / 2], [R + t / 2, -w / 2], [R + t / 2, w / 2], [R - t / 2, w / 2]], seg, { close: true, col }); XY(mb, f); }
  function cog(mb, rIn, rRoot, tooth, teeth, w, col, o = {}) {
    const ns = teeth * 6, rr = th => { const f = ((th / TAU * teeth) % 1 + 1) % 1, g = 1 - Math.abs(f - .5) * 2, t = clamp((g - .3) * 4, 0, 1); return rRoot + tooth * t; };
    const xy = (r, th, z) => [r * Math.cos(th), r * Math.sin(th), z];
    const ao = (z, r) => mixc(WU, col, clamp(.5 + z / w * .5, 0, 1));
    mb.surf(ns, 2, (u, v) => { const th = u * TAU; return xy(mix(rIn, rr(th), v), th, w / 2); }, { orient: [0, 0, 1], col });
    mb.surf(ns, 2, (u, v) => { const th = u * TAU; return xy(mix(rIn, rr(th), v), th, -w / 2); }, { orient: [0, 0, -1], col: mulc(col, .85) });
    mb.surf(ns, 1, (u, v) => { const th = u * TAU; return xy(rr(th), th, mix(-w / 2, w / 2, v)); }, { orient: p => [p[0], p[1], 0], col: (u, v) => mixc(WU, col, v) });
    mb.surf(ns / 2, 1, (u, v) => { const th = u * TAU; return xy(rIn, th, mix(-w / 2, w / 2, v)); }, { orient: p => [-p[0], -p[1], 0], col: mulc(col, .8) });
  }
  function gear(mb, R, teeth, w, x, y, z, col = W) { const f = mb.count; cog(mb, R * .32, R * .86, R * .14, teeth, w, col); mb.xform(M4.trs(0, 0, 0), f); const f2 = mb.count; mb.lathe([[R * .3, -w * .8], [R * .3, w * .8]], 24, { col: WU }); mb.lathe([[R * .3, w * .8], [R * .14, w * .8]], 24, { col: W }); XY(mb, f2); mb.xform(M4.trs(x, y, z), f); }
  function arcTube(mb, R, a0, a1, rad, zoff = 0) { const pth = []; for (let i = 0; i <= 24; i++) { const a = mix(a0, a1, i / 24); pth.push([R * Math.cos(a), R * Math.sin(a), zoff]); } mb.tube(pth, rad, 10, { col: W }); for (const a of [a0, a1]) mb.addGeo(ME.Geometry.sphere(1, 12, 8), M4.trs(R * Math.cos(a), R * Math.sin(a), zoff, 0, 0, 0, rad * 1.25), W); }
  const part = fn => { const w = new MB(), l = new MB(); fn(w, l); return { w: w.build(), l: l.count ? l.build() : null }; };
  const LEDc = [.7, 1.05, 1.3];
  const P1 = part((w, l) => { band(w, 9.9, 1.0, .38, 120, W); band(l, 9.62, .16, .1, 120, LEDc); for (const a of [0, 2.1, 4.2]) { w.box(9.95 * Math.cos(a), 9.95 * Math.sin(a), 0, 1.0, 1.0, 1.7, W); w.xform(M4.id(), 0, 0); } cog(w, 9.2, 9.35, .55, 110, .5, W); });
  const P2 = part((w, l) => { band(w, 8.6, .7, .3, 110, W); band(l, 8.38, .12, .1, 110, LEDc); arcTube(w, 8.9, .3, 1.35, .42, 0); arcTube(w, 8.9, 2.4, 3.45, .42, 0); arcTube(w, 8.9, 4.5, 5.55, .42, 0); });
  const P3 = part((w, l) => { cog(w, 6.9, 7.3, .62, 80, .8, W); band(l, 6.75, .12, .08, 100, LEDc); arcTube(w, 7.6, .2, 1.1, .5, 0); arcTube(w, 7.6, 3.4, 4.3, .5, 0); });
  const GR = [[1.9, 18, -2, 0, 0, 1.4], [1.3, 14, 0, 0, 0, -2.1], [2.2, 20, 0, 0, 0, .9]];
  const gearGeos = GR.map(g => { const m = new MB(); gear(m, g[0], g[1], .5, 0, 0, 0); return m.build(); });
  const swirl = TEX.swirl(), glowT = TEX.glow(128, 'rgba(255,255,255,1)', 'rgba(190,235,255,.5)');
  const mCore = new ME.Material({ color: 0xffffff, map: swirl, unlit: true, emissive: 0x103040 });
  const mShell = new ME.Material({ color: 0xbfeaff, map: swirl, unlit: true, opacity: .22, depthWrite: false, blending: 'additive' });
  const mHot = new ME.Material({ color: 0xe8fcff, unlit: true, opacity: .55, depthWrite: false, blending: 'additive' });
  const mHalo = new ME.Material({ color: 0xffffff, map: glowT, unlit: true, opacity: .32, depthWrite: false, blending: 'additive', doubleSided: true });
  const mWhiteM = mirrorOf(mWhite); mWhiteM.color = new ME.Material({ color: 0xc8e2f4 }).color;
  const sphG = ME.Geometry.sphere(1, 36, 22), quadMB = new MB(); quadMB.v([-.5, -.5, 0], [0, 0, 1], [0, 0], [1, 1, 1]); quadMB.v([.5, -.5, 0], [0, 0, 1], [1, 0], [1, 1, 1]); quadMB.v([.5, .5, 0], [0, 0, 1], [1, 1], [1, 1, 1]); quadMB.v([-.5, .5, 0], [0, 0, 1], [0, 1], [1, 1, 1]); quadMB.quad(0, 1, 2, 3); const quadG = quadMB.build();
  const spin = [], billboards = [];
  function gimbal(parent, mirror) {
    const R = new ME.Group(); R.setPosition(0, mirror ? 2 * WY - CORE_Y : CORE_Y, 0); if (mirror) R.setScale(1, -1, 1); parent.add(R);
    const mw = mirror ? mWhiteM : mWhite;
    const mk = (p, par) => { const g = new ME.Group(); par.add(g); g.add(new ME.Mesh(p.w, mw, { castShadow: !mirror, receiveShadow: !mirror })); if (p.l) g.add(new ME.Mesh(p.l, mLed)); return g; };
    const core = new ME.Mesh(sphG, mCore); core.setScale(4.3, 4.3, 4.3); R.add(core); spin.push({ n: core, ax: 'y', sp: .35 });
    const shell = new ME.Mesh(sphG, mShell); shell.setScale(5.5, 5.5, 5.5); R.add(shell); spin.push({ n: shell, ax: 'y', sp: -.22, ph: 1 });
    const hot = new ME.Mesh(sphG, mHot); hot.setScale(2.6, 2.6, 2.6); R.add(hot);
    if (!mirror) { const halo = new ME.Mesh(quadG, mHalo, { frustumCulled: false, renderOrder: 5 }); halo.setScale(21, 21, 21); R.add(halo); billboards.push(halo); META.halo = halo; META.hot = hot; }
    const g1 = mk(P1, R); spin.push({ n: g1, ax: 'y', sp: .1, ph: .4 });
    GR.forEach((g, i) => { const gm = new ME.Mesh(gearGeos[i], mw, { castShadow: !mirror }); const a = [.5, 2.7, 4.5][i]; const gg = new ME.Group(); gg.setPosition(9.95 * Math.cos(a), 9.95 * Math.sin(a), g[2] * .9 + (i === 1 ? .9 : -.9)); gg.add(gm); g1.add(gg); spin.push({ n: gg, ax: 'z', sp: g[5] * .35 }); });
    const t2 = new ME.Group(); R.add(t2); t2.setRotationEuler(0, 0, .75); const g2 = mk(P2, t2); spin.push({ n: g2, ax: 'x', sp: .14, ph: 1.2 });
    const t3 = new ME.Group(); R.add(t3); t3.setRotationEuler(0, .3, 0); const g3 = mk(P3, t3); spin.push({ n: g3, ax: 'z', sp: -.24 });
    return R;
  }
  const gimbalReal = gimbal(root3, false); gimbal(mirrorRoot, true);
  const coreLight = new ME.PointLight(0x8fdcff, 1.7, 52); coreLight.setPosition(0, CORE_Y, 0); eng.add(coreLight);
  const lowLight = new ME.PointLight(0xaee4ff, .9, 30); lowLight.setPosition(0, 2.5, 0); eng.add(lowLight);

  /* ====================================================================
   * 10. 水の流れ（噴水柱・らせん・滝）— 筋テクスチャを流す
   * ==================================================================== */
  const mFlow = new ME.Material({ color: 0xd8f2ff, map: TEX.streak(), unlit: true, opacity: .8, depthWrite: false, doubleSided: true, emissive: 0x203848 });
  const flows = [], bFlow = new MB();
  function ribbon(path, width, vScale, o = {}) {
    const mb = new MB(), n = path.length - 1;
    mb.surf(1, n, (u, v) => { const t = clamp(v, 0, 1) * n, i = Math.min(n - 1, Math.floor(t)), f = t - i, a = path[i], b = path[i + 1], p = [mix(a[0], b[0], f), mix(a[1], b[1], f), mix(a[2], b[2], f)], s = (u - .5) * width * (o.taper ? mix(1, o.taper, v) : 1), d = o.side(p, v); return [p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s]; }, { orient: p => [0, 0, 0], uv: (u, v) => [u, v * vScale], col: [1, 1, 1] });
    const geo = mb.build(), m = new ME.Mesh(geo, mFlow, { renderOrder: 4, frustumCulled: false, receiveShadow: false }); root3.add(m); flows.push({ geo, sp: o.speed || 1.2 }); return m;
  }
  // 中央の水柱
  { const path = []; for (let i = 0; i <= 12; i++) path.push([0, FL + 3.75 + i / 12 * (CORE_Y - 4.3 - FL - 3.75), 0]); for (const a of [0, 1.5708]) ribbon(path, 1.5, 5, { side: () => [Math.cos(a), 0, Math.sin(a)], speed: 1.6, taper: .8 }); }
  // コアを巻くらせんの水流
  for (let k = 0; k < 3; k++) { const path = [], a0 = k * TAU / 3; for (let i = 0; i <= 40; i++) { const t = i / 40, a = a0 + t * TAU * 1.35, r = mix(1.6, 6.4, Math.pow(t, .8)) , y = mix(FL + 3.8, CORE_Y + 1.5, t); path.push(pol(r, a, y)); } ribbon(path, .9, 6, { side: (p, v) => { const l = Math.hypot(p[0], p[2]) || 1; return [0, 1, 0]; }, speed: 1.0 + k * .2 }); }
  // 滝（バルコニーの縁から水盤へ）＋ノズル
  const bSpout = new MB();
  basinC.forEach(b => {
    const r = RN[2] - .62, top = LV[2] + .1, c = pol(r, b.a, 0), path = [[c[0], top, c[2]], [c[0], top - .6, c[2]]]; for (let i = 1; i <= 14; i++) path.push([c[0], mix(top - .6, b.y + .1, i / 14), c[2]]);
    const rad = [Math.cos(-b.a), 0, Math.sin(-b.a)], tan = [-Math.sin(-b.a), 0, Math.cos(-b.a)];
    ribbon(path, 1.9, 8, { side: () => rad, speed: 1.9, taper: 1.3 }); ribbon(path, 1.9, 8, { side: () => tan, speed: 1.7, taper: 1.3 });
    const f = bSpout.count; bSpout.lathe([[.45, -.5], [.45, .6], [.28, .8], [.01, .8]], 14, { col: W }); bSpout.xform(M4.trs(c[0], top + .05, c[2]), f);
    bSpout.box(c[0] + Math.cos(-b.a) * .55, top + .02, c[2] + Math.sin(-b.a) * .55, .6, .35, .9, W);
  });
  add('spout', bSpout, mWhite, { cast: true });

  /* ====================================================================
   * 11. 霧のかたまり / しぶき・浮遊する水滴
   * ==================================================================== */
  const mMist = new ME.Material({ color: 0xeaf7ff, map: TEX.mist(), unlit: true, opacity: .2, depthWrite: false, doubleSided: true });
  const puffs = [];
  const addPuff = (x, y, z, s, op) => { const m = new ME.Mesh(quadG, mMist, { frustumCulled: false, renderOrder: 5 }); m.setPosition(x, y, z); m.setScale(s, s * .5, s); root3.add(m); puffs.push({ m, x, y, z, s, ph: rnd() * 6 }); };
  for (let i = 0; i < (TOUCH ? 14 : 30); i++) { const th = rnd() * TAU, r = 3.5 + rnd() * (lagR(th) - 2), c = pol(r, th, 0); addPuff(c[0], WY + .6 + rnd() * 1.6, c[2], 7 + rnd() * 9); }
  basinC.forEach(b => { for (let i = 0; i < 3; i++) addPuff(b.x + (rnd() - .5) * 3, b.y + .6 + rnd() * 1.4, b.z + (rnd() - .5) * 3, 5 + rnd() * 4); });
  const spray = new ME.ParticleSystem({ capacity: 700, gravity: [0, -7, 0], size: .13, glow: true, color: 0xdff6ff });
  const float = new ME.ParticleSystem({ capacity: 500, gravity: [0, -.5, 0], size: .09, glow: true, color: 0xcdeeff });
  eng.add(spray.mesh); eng.add(float.mesh);
  let coreOn = false, coreK = 0;

  function update(t, dt, cam) {
    for (const w of waters) w.update(t);
    for (const s of spin) { const a = (s.ph || 0) + t * s.sp; s.ax === 'x' ? s.n.setRotationEuler(a, 0, 0) : s.ax === 'y' ? s.n.setRotationEuler(0, a, 0) : s.n.setRotationEuler(0, 0, a); }
    for (const f of flows) { const U = f.geo.uvs; for (let i = 1; i < U.length; i += 2) U[i] -= dt * f.sp; f.geo.needsUpdate({ bounds: false }); }
    const cp = cam.getWorldPosition();
    for (const b of billboards) b.lookAt(cp);
    for (const p of puffs) { p.m.lookAt([cp[0], p.y, cp[2]]); const k = 1 + .06 * Math.sin(t * .4 + p.ph); p.m.setScale(p.s * k, p.s * .45 * k, p.s); p.m.setPosition(p.x + Math.sin(t * .1 + p.ph) * 1.2, p.y, p.z); }
    coreK += ((coreOn ? 1 : 0) - coreK) * Math.min(1, dt * 1.5); const pulse = 1 + .05 * Math.sin(t * 2.1) + coreK * .18;
    if (META.halo) META.halo.setScale(21 * pulse, 21 * pulse, 21); coreLight.intensity = 1.7 * pulse + coreK * .8;
    // しぶき（滝壺）と、ふわふわ落ちる水滴
    if (dt > 0) { for (const b of basinC) { if (Math.random() < dt * 22) spray.emit({ x: b.x + (Math.random() - .5) * 1.2, y: b.y + .1, z: b.z + (Math.random() - .5) * 1.2, count: 2, speed: 2.6, spread: .8, direction: [0, 1, 0], life: .9, size: .11 }); }
      if (Math.random() < dt * 14) { const th = Math.random() * TAU, r = 3 + Math.random() * 15, c = pol(r, th, 0); float.emit({ x: c[0], y: 3 + Math.random() * 12, z: c[2], count: 1, speed: .05, spread: 1, life: 5, size: .08 + Math.random() * .06 }); }
      if (Math.random() < dt * 8) float.emit({ x: (Math.random() - .5) * 4, y: CORE_Y - 3, z: (Math.random() - .5) * 4, count: 1, speed: 2.5, spread: 1.2, life: 2.5, size: .07 }); }
    spray.update(dt); float.update(dt);
  }

  META.tris = [bWhite, bFloor, bGlass, bLed, bFern, bSap].reduce((a, b) => a + b.tris, 0);

  /* ---------- 高さ関数（歩ける床） ---------- */
  function floorH(x, z) {
    const r = Math.hypot(x, z);
    if (r < RW + .3) { if (r < 3.9) return FL; return r < lagR(thOf(x, z)) ? LAGF : FL; }
    if (r < RW + 4.9) { const al = Math.atan2(z, x), ak = Math.round(al / (PI / 4)) * PI / 4; if (Math.abs(r * Math.sin(al - ak)) < 4.6 && Math.cos(al - ak) > 0) return mix(FL, 0, clamp((r - RW - .3) / 4.4, 0, 1)); }
    return 0;
  }
  const spots = [[165, 30], [60, 29], [350, 31], [250, 30], [118, 32]].map(([d, r]) => { const c = pol(r, d * PI / 180, FL + 1.5); return [c[0], c[1], c[2]]; });

  return { FL, WY, floorH, lagR, thOf, pol, spots, meta: META, root: root3, mirrorRoot, meshes, mats: { mWhite, mFloor, mGlass, mLed, mWater, mBasin, mFern, mSap }, basinC, waterMeshes: waters.map(w => w.mesh), update, setCore(v) { coreOn = !!v; if (v) coreK = Math.max(coreK, .01); }, coreOn: () => coreOn };
}

root.CleanCoreHall = { build, FL, WY, LAGF, RW, CORE_Y, LV };
})(window);
