/* landscape.js — 夕方の山岳湖。MASSIVE ENGINE（massive-engine.js）で描画。外部ライブラリ・CDN・外部画像なし。 */
(async function () {
  'use strict';
  const E = window.MassiveEngine, T = window.Terrain, S = window.Shaders;
  const $ = id => document.getElementById(id);
  const q = new URLSearchParams(location.search);
  const VIDEO = q.get('video') === '1', OGP = q.get('ogp') === '1', CAPTION = q.get('caption') === '1', SHOT = q.get('shot') === '1';
  const ua = navigator.userAgent || '';
  const coarse = matchMedia('(pointer:coarse)').matches;
  let tier = q.get('q'); // low | mid | high | ultra
  if (!['low', 'mid', 'high', 'ultra'].includes(tier)) tier = null;
  if (!tier) tier = (/Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (coarse && Math.min(screen.width, screen.height) < 900)) ? 'low' : 'high';
  const LOW = tier === 'low', MID = tier === 'mid', ULTRA = tier === 'ultra';
  const density = LOW ? 0.45 : MID ? 0.75 : ULTRA ? 1.3 : 1;
  if (VIDEO || OGP) document.body.classList.add('clean');
  const setProg = (p, msg) => { $('barI').style.width = (p * 100) + '%'; if (msg) $('lmsg').textContent = msg; };
  const tick = () => new Promise(r => setTimeout(r, 0));
  const D2R = Math.PI / 180, sstep = T.sstep, H = T.H;
  const lerp = (a, b, t) => a + (b - a) * t, clamp = (x, a, b) => Math.min(b, Math.max(a, x));

  if (!E.isSupported()) { $('loading').style.display = 'none'; $('err').style.display = 'flex'; return; }

  // ---------------- エンジン ----------------
  const canvas = $('c');
  let engine;
  try {
    engine = E.create({
      canvas, controls: false, defaultLights: false, background: 0x0b1220,
      shadows: !LOW, quality: LOW ? 'medium' : 'high', antialias: true,
      maxPixelRatio: LOW ? 1.5 : 2, preserveDrawingBuffer: SHOT,
      adaptiveQuality: { targetFps: LOW ? 30 : 58, minScale: 0.62 },
      postProcessing: { enabled: true },
      onError: e => console.error('engine error', e)
    });
  } catch (e) { $('loading').style.display = 'none'; $('err').style.display = 'flex'; $('errd').textContent = String(e.message || e); return; }
  engine.camera.near = 0.35; engine.camera.far = 7000;

  // ---------------- 共有ユニフォーム（配列は参照のまま全マテリアルで共有） ----------------
  const SUN = [0, 0.1, -1], SUNCOL = [1.9, 1.0, 0.5];
  const ENV = [0.0, 0.55, 0.0, LOW ? 20 : ULTRA ? 46 : 34];   // x: sunElev(rad) y: 風 z: 時間 w: 反射レイマーチ段数
  const TUNE = [1.0, 1.0, 0.0, 0.0];   // x: 霧の量 y: 水の細波（HUDスライダー）
  const SHARED = () => ({ sunDir: SUN, sunCol: SUNCOL, env: ENV, tune: TUNE });
  const mkCustom = (def, extra) => ({
    common: S.VCOMMON, fcommon: S.FCOMMON + (def.fcommon || ''), vertex: def.vertex, fragment: def.fragment,
    uniforms: Object.assign(SHARED(), extra || {})
  });

  // ---------------- ハイトマップ（反射レイマーチ・水深・森密度） ----------------
  setProg(0.05, '地形を生成中…'); await tick();
  const HMW = 640, HMH = 576, HM = S.HM;
  const hmData = new Uint8Array(HMW * HMH * 4);
  for (let j = 0; j < HMH; j++) {
    for (let i = 0; i < HMW; i++) {
      const x = HM.x0 + (i + 0.5) / HMW * HM.w, z = HM.z0 + (j + 0.5) / HMH * HM.d;
      const h = H(x, z), o = (j * HMW + i) * 4;
      hmData[o] = clamp(h, 0, HM.hmax) / HM.hmax * 255;
      hmData[o + 1] = clamp(-h, 0, HM.wdepth) / HM.wdepth * 255;
      const sl = T.slopeAt(x, z, 6);
      hmData[o + 2] = clamp(T.forestDensity(x, z, h, sl) * 1.0, 0, 1) * 255;
      hmData[o + 3] = 255;
    }
    if ((j & 31) === 0) { setProg(0.05 + 0.2 * j / HMH); await tick(); }
  }
  const hmTex = new E.Texture({ data: hmData, width: HMW, height: HMH }, { minFilter: 'linear', magFilter: 'linear', wrapS: 'clamp', wrapT: 'clamp', flipY: false });

  // ---------------- 地形メッシュ ----------------
  setProg(0.28, '地形メッシュを構築中…'); await tick();
  const NXh = LOW ? 130 : ULTRA ? 195 : 170, nAhead = LOW ? 220 : ULTRA ? 370 : 320, nBehind = 54, XR = 1700, AHEAD = 2550, BEHIND = 330, ZC = 100;
  const xsA = [], zsA = [];
  for (let i = -NXh; i <= NXh; i++) { const u = i / NXh; xsA.push(XR * Math.sign(u) * Math.pow(Math.abs(u), 1.7)); }
  for (let j = nBehind; j >= 1; j--) zsA.push(ZC + BEHIND * Math.pow(j / nBehind, 1.7));
  for (let j = 0; j <= nAhead; j++) zsA.push(ZC - AHEAD * Math.pow(j / nAhead, 1.75));
  const NX = xsA.length, NZ = zsA.length;
  const tpos = new Float32Array(NX * NZ * 3);
  for (let r = 0; r < NZ; r++) {
    for (let c = 0; c < NX; c++) { const k = (r * NX + c) * 3; tpos[k] = xsA[c]; tpos[k + 1] = H(xsA[c], zsA[r]); tpos[k + 2] = zsA[r]; }
    if ((r & 63) === 0) await tick();
  }
  const tidx = new Uint32Array((NX - 1) * (NZ - 1) * 6);
  { let p = 0; for (let r = 0; r < NZ - 1; r++) for (let c = 0; c < NX - 1; c++) { const a = r * NX + c, b = a + 1, cc = a + NX, d = cc + 1; tidx[p++] = a; tidx[p++] = b; tidx[p++] = cc; tidx[p++] = b; tidx[p++] = d; tidx[p++] = cc; } }
  const terrGeo = new E.Geometry({ positions: tpos, indices: tidx }); terrGeo.computeNormals();
  const terrMat = new E.Material({ color: 0xffffff, map: hmTex, specular: 1, shininess: 60, custom: mkCustom(S.TERRAIN, { specGain: 1.0 }) });
  const terrain = new E.Mesh(terrGeo, terrMat, { receiveShadow: true, castShadow: false, name: 'terrain' });
  engine.add(terrain);

  // ---------------- 空・湖 ----------------
  const skyGeo = E.Geometry.sphere(1, 40, 20);
  const sky = new E.Mesh(skyGeo, new E.Material({ unlit: true, doubleSided: true, depthWrite: true, custom: mkCustom(S.SKY) }), { frustumCulled: false, name: 'sky' });
  sky.setScale(4800); engine.add(sky);
  const waterMat = new E.Material({ unlit: true, color: 0xffffff, map: hmTex, custom: mkCustom(S.WATER) });
  const water = new E.Mesh(E.Geometry.plane(3300, 3300, 1, 1), waterMat, { name: 'water', frustumCulled: false });
  water.setPosition(0, 0, -900); engine.add(water);

  // ---------------- 低レベルのジオメトリ生成ヘルパー ----------------
  const rngOf = T.mulberry;
  function GB() { return { P: [], N: [], UV: [], C: [], I: [], v(x, y, z, nx, ny, nz, u, vv, c0, c1, c2) { const l = Math.hypot(nx, ny, nz) || 1; this.P.push(x, y, z); this.N.push(nx / l, ny / l, nz / l); this.UV.push(u, vv); this.C.push(c0, c1, c2); return this.P.length / 3 - 1; },
    tri(a, b, c) { this.I.push(a, b, c); }, build() { return new E.Geometry({ positions: new Float32Array(this.P), normals: new Float32Array(this.N), uvs: new Float32Array(this.UV), colors: new Float32Array(this.C), indices: new Uint32Array(this.I) }); } }; }

  // 針葉樹: 幹 + 多層の枝（垂れた羽状の枝、手続き的なギザギザ縁は fragment 側）
  function conifer(o) {
    const g = GB(), rnd = rngOf(o.seed), H0 = o.H, R = o.R;
    const ts = o.trunkSeg || 6, tr = o.trunkR, rings = 4;
    for (let k = 0; k < rings; k++) { const f = k / (rings - 1), y = H0 * 0.96 * f, r = tr * (1 - 0.88 * f);
      for (let s = 0; s <= ts; s++) { const a = s / ts * Math.PI * 2, cx = Math.cos(a), sz = Math.sin(a); g.v(cx * r, y, sz * r, cx, 0.15, sz, s / ts, f, 0.55, y / H0, 1); } }
    for (let k = 0; k < rings - 1; k++) for (let s = 0; s < ts; s++) { const a = k * (ts + 1) + s, b = a + 1, c = a + ts + 1, d = c + 1; g.tri(a, c, b); g.tri(b, c, d); }
    const L = o.layers, S_ = o.segs;
    for (let k = 0; k < L; k++) {
      const f = k / (L - 1), y0 = H0 * (0.10 + 0.88 * f), Rk = R * Math.pow(1 - f, 0.82) * (0.8 + 0.4 * rnd()) + R * 0.07;
      const nb = Math.max(4, Math.round(o.blades * (1 - f * 0.65))), off = rnd() * 6.28;
      for (let j = 0; j < nb; j++) {
        const a = off + (j + (rnd() - 0.5) * 0.7) / nb * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        const Lb = Rk * (0.72 + 0.5 * rnd()), droop = Lb * (o.droop + 0.22 * rnd()), w0 = Lb * (0.38 + 0.20 * rnd()), lift = Lb * 0.10 * (rnd() + 0.3), yb = y0 + (rnd() - 0.5) * H0 * 0.03;
        const base = g.P.length / 3;
        for (let s = 0; s <= S_; s++) {
          const t = s / S_, rr = 0.03 * R + t * Lb, yy = yb + lift * Math.sin(t * 2.4) - droop * t * t, hw = w0 * (1 - 0.82 * t) * (0.55 + 0.45 * Math.sin(Math.min(1, t * 3 + 0.4) * 1.57));
          const px = ca * rr, pz = sa * rr, tx = -sa, tz = ca, cup = hw * 0.30, ao = 0.38 + 0.62 * t, hf = yy / H0;
          const nx = ca * 0.55, ny = 0.82, nz = sa * 0.55;
          g.v(px - tx * hw, yy + cup, pz - tz * hw, nx, ny, nz, -1, t, ao, hf, 0);
          g.v(px + tx * hw, yy + cup, pz + tz * hw, nx, ny, nz, 1, t, ao, hf, 0);
        }
        for (let s = 0; s < S_; s++) { const a0 = base + s * 2; g.tri(a0, a0 + 1, a0 + 2); g.tri(a0 + 1, a0 + 3, a0 + 2); }
      }
    }
    return g.build();
  }
  // 草の株
  function grassClump(seed, blades) {
    const g = GB(), rnd = rngOf(seed);
    for (let b = 0; b < blades; b++) {
      const a = rnd() * 6.28, r = Math.sqrt(rnd()) * 0.16, bx = Math.cos(a) * r, bz = Math.sin(a) * r, ha = rnd() * 6.28, hx = Math.cos(ha), hz = Math.sin(ha);
      const h = 0.22 + rnd() * 0.5, w = 0.020 + rnd() * 0.012, lean = (0.06 + rnd() * 0.22) * h, base = g.P.length / 3, S_ = 3;
      for (let s = 0; s <= S_; s++) { const t = s / S_, x = bx + hx * lean * t * t * 2.2, z = bz + hz * lean * t * t * 2.2, y = h * t, hw = w * (1 - t * 0.92), px = -hz, pz = hx;
        g.v(x - px * hw, y, z - pz * hw, hx * 0.3, 0.9, hz * 0.3, -1, t, 0.9 + rnd() * 0.3, t, 1); g.v(x + px * hw, y, z + pz * hw, hx * 0.3, 0.9, hz * 0.3, 1, t, 0.9 + rnd() * 0.3, t, 1); }
      for (let s = 0; s < S_; s++) { const a0 = base + s * 2; g.tri(a0, a0 + 1, a0 + 2); g.tri(a0 + 1, a0 + 3, a0 + 2); }
    }
    return g.build();
  }
  // 岩: 二十面体を細分し、ノイズ + 平面カットで角の取れた自然な形に
  function rockGeo(seed, sub) {
    const rnd = rngOf(seed), t = (1 + Math.sqrt(5)) / 2;
    let V = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(v => { const l = Math.hypot(...v); return v.map(c => c / l); });
    let F = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
    for (let s = 0; s < sub; s++) { const cache = new Map(), nF = [];
      const mid = (a, b) => { const k = a < b ? a + '_' + b : b + '_' + a; if (cache.has(k)) return cache.get(k); const m = V[a].map((c, i) => (c + V[b][i]) / 2), l = Math.hypot(...m); V.push(m.map(c => c / l)); cache.set(k, V.length - 1); return V.length - 1; };
      for (const [a, b, c] of F) { const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a); nF.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); } F = nF; }
    const planes = []; const np = 5 + (rnd() * 3 | 0);
    for (let i = 0; i < np; i++) { const a = rnd() * 6.28, y = rnd() * 2 - 0.7, l = Math.sqrt(1 - Math.min(0.95, y * y)); planes.push([Math.cos(a) * l, y, Math.sin(a) * l, 0.72 + rnd() * 0.22]); }
    const ox = rnd() * 50, oy = rnd() * 50, oz = rnd() * 50;
    const pos = new Float32Array(V.length * 3);
    V.forEach((v, i) => {
      let r = 1 + 0.30 * (T.pnoise(v[0] * 1.4 + ox, v[1] * 1.4 + oy) + T.pnoise(v[2] * 1.4 + oz, v[0] * 1.4)) + 0.10 * T.pnoise(v[0] * 4 + oy, v[2] * 4 + ox);
      let cut = 9; for (const p of planes) { const d = v[0] * p[0] + v[1] * p[1] + v[2] * p[2]; if (d > 0.05) cut = -Math.log(Math.exp(-cut * 7) + Math.exp(-(p[3] / d) * 7)) / 7; }
      r = -Math.log(Math.exp(-r * 9) + Math.exp(-cut * 9)) / 9;
      pos[i * 3] = v[0] * r; pos[i * 3 + 1] = v[1] * r; pos[i * 3 + 2] = v[2] * r; });
    const geo = new E.Geometry({ positions: pos, indices: new Uint32Array(F.flat()) }); geo.computeNormals(); return geo;
  }

  // ---------------- インスタンス配置 ----------------
  function qEuler(x, y, z) { const cx = Math.cos(x / 2), sx = Math.sin(x / 2), cy = Math.cos(y / 2), sy = Math.sin(y / 2), cz = Math.cos(z / 2), sz = Math.sin(z / 2);
    return [sx * cy * cz + cx * sy * sz, cx * sy * cz - sx * cy * sz, cx * cy * sz - sx * sy * cz, cx * cy * cz + sx * sy * sz]; }
  function fillInstances(mesh, list) {
    list.sort((a, b) => (a.cell - b.cell)); mesh.setCount(list.length);
    for (let i = 0; i < list.length; i++) { const it = list[i]; mesh.setTRSAt(i, [it.x, it.y, it.z], qEuler(it.rx || 0, it.yaw || 0, it.rz || 0), [it.sx, it.sy, it.sz]); mesh.setColorAt(i, it.tint, 1, 1); }
    mesh.markInstancesDirty();
  }
  const spread = v => { v &= 0xffff; v = (v | (v << 8)) & 0x00ff00ff; v = (v | (v << 4)) & 0x0f0f0f0f; v = (v | (v << 2)) & 0x33333333; v = (v | (v << 1)) & 0x55555555; return v; };
  const cellOf = (x, z) => spread(Math.floor(x / 40 + 200)) | (spread(Math.floor(z / 40 + 200)) << 1);

  setProg(0.45, '森を植えています…'); await tick();
  const rnd = rngOf(777);
  const treeCustom = () => mkCustom(S.TREE, { swayAmp: 0.55 });
  const treeMat = new E.Material({ color: 0xffffff, vertexColors: true, doubleSided: true, specular: 0, custom: treeCustom() });
  const treeHi = conifer({ seed: 11, H: 1, R: 0.24, layers: LOW ? 8 : ULTRA ? 13 : 11, blades: LOW ? 9 : ULTRA ? 16 : 14, segs: 3, droop: 0.34, trunkR: 0.022, trunkSeg: 6 });
  const treeMd = conifer({ seed: 12, H: 1, R: 0.24, layers: 8, blades: 7, segs: 2, droop: 0.34, trunkR: 0.022, trunkSeg: 4 });
  const treeLo = conifer({ seed: 13, H: 1, R: 0.24, layers: 5, blades: 5, segs: 1, droop: 0.3, trunkR: 0.022, trunkSeg: 3 });
  const treeHero = conifer({ seed: 21, H: 1, R: 0.36, layers: LOW ? 14 : 20, blades: LOW ? 14 : 20, segs: 4, droop: 0.30, trunkR: 0.026, trunkSeg: 9 });
  const treeHeroB = conifer({ seed: 22, H: 1, R: 0.32, layers: LOW ? 13 : 18, blades: LOW ? 12 : 17, segs: 4, droop: 0.38, trunkR: 0.024, trunkSeg: 9 });

  const forest = [];
  {
    const cs = LOW ? 8 : 6;
    for (let cx = -760; cx < 760; cx += cs) for (let cz = -820; cz < 230; cz += cs) {
      const x = cx + rnd() * cs, z = cz + rnd() * cs, h = H(x, z); if (h < 2.0) continue;
      const sl = T.slopeAt(x, z, 4), fd = T.forestDensity(x, z, h, sl); if (rnd() > fd * 0.62 * (LOW ? 0.8 : 1)) continue;
      const dist = Math.hypot(x, z - 100); if (dist < 22) continue;
      const hs = 7 + Math.pow(rnd(), 1.6) * 15 + (h < 30 ? 2 : 0) - sstep(150, 330, h) * 6, ws = hs * (0.30 + rnd() * 0.10);
      forest.push({ x, y: h - 0.2, z, yaw: rnd() * 6.28, rx: (rnd() - 0.5) * 0.05, rz: (rnd() - 0.5) * 0.05, sx: ws / 0.24 * 0.24 * 1, sy: hs, sz: ws / 0.24 * 0.24, tint: 0.8 + rnd() * 0.4, cell: cellOf(x, z) });
    }
  }
  // 木のジオメトリは R=0.24 を基準にしているので、横幅は hs*0.24*k になるよう sx を調整
  forest.forEach(t => { const w = t.sy * (0.32 + (t.tint - 0.8) * 0.1); t.sx = w; t.sz = w; });
  const treesMesh = new E.InstancedMesh(treeHi, treeMat, { chunkSize: 64, castShadow: !LOW, name: 'trees' });
  treesMesh.addLOD(treeMd, 100); treesMesh.addLOD(treeLo, 260);
  fillInstances(treesMesh, forest); engine.add(treesMesh);

  // 前景の大きな木（画面の両端を縁取る）
  const heroTrees = [
    { g: treeHero, x: -15.5, z: 72, hs: 30, w: 0.34, yaw: 0.4 }, { g: treeHeroB, x: 18, z: 69, hs: 33, w: 0.33, yaw: 2.2 },
    { g: treeHeroB, x: -46, z: 52, hs: 24, w: 0.30, yaw: 4.0 }, { g: treeHero, x: 41, z: 58, hs: 20, w: 0.31, yaw: 1.1 },
    { g: treeHeroB, x: 9.5, z: 61, hs: 9, w: 0.34, yaw: 3.1 }, { g: treeHero, x: -10.5, z: 63, hs: 7, w: 0.34, yaw: 5.2 }
  ];
  for (const t of heroTrees) {
    const m = new E.Mesh(t.g, treeMat, { castShadow: !LOW, name: 'hero-tree' });
    const y = H(t.x, t.z) - 0.3; m.setPosition(t.x, y, t.z); m.setScale(t.hs * t.w, t.hs, t.hs * t.w); m.setRotationEuler(0, t.yaw, 0); engine.add(m);
  }

  setProg(0.6, '岩と草を配置中…'); await tick();
  // 岩
  const rockMat = new E.Material({ color: 0xffffff, specular: 1, shininess: 40, custom: mkCustom(S.ROCK, { specGain: 1.0 }) });
  const rockGeos = [rockGeo(5, 3), rockGeo(9, 3), rockGeo(14, 3), rockGeo(23, 2)];
  const rockLists = rockGeos.map(() => []);
  const addRock = (k, x, z, s, o) => { o = o || {}; const y = H(x, z) - s * (o.sink === undefined ? 0.22 : o.sink);
    rockLists[k].push({ x, y, z, yaw: rnd() * 6.28, rx: (rnd() - 0.5) * 0.3, rz: (rnd() - 0.5) * 0.3, sx: s * (o.sx || 1.15), sy: s * (o.sy || (0.72 + rnd() * 0.3)), sz: s * (o.sz || 1.0), tint: 0.85 + rnd() * 0.3, cell: cellOf(x, z) }); };
  // 前景の主役の岩（左右の下隅）
  [[-4.8, 89.5, 3.6, 0], [5.8, 90.5, 4.0, 1], [-11.5, 86, 3.2, 2], [13, 87, 3.4, 0], [-1.6, 94.5, 1.7, 3], [2.6, 82, 1.3, 3], [-8.5, 79, 1.7, 3], [9, 77, 1.9, 3], [-18, 79, 2.8, 1], [20, 80, 3.0, 2], [-3.5, 74, 1.1, 3], [-24, 92, 3.4, 0], [26, 94, 3.0, 1]]
    .forEach(([x, z, s, k]) => addRock(k, x, z, s));
  // 岸の石（濡れ縁・ゴロ石）
  for (let i = 0; i < (LOW ? 140 : 320); i++) { const x = (rnd() - 0.5) * 90, z = 56 + rnd() * 56, h = H(x, z); if (h < -0.35 || h > 2.4) continue; addRock(3 + 0, x, z, 0.12 + Math.pow(rnd(), 2.2) * 0.7, { sink: 0.35 }); rockLists[3][rockLists[3].length - 1].sy *= 1; }
  // 中景〜山腹の岩
  for (let i = 0; i < (LOW ? 160 : 420); i++) { const x = (rnd() - 0.5) * 900, z = -380 + (rnd() - 0.2) * 700, h = H(x, z); if (h < 0.3) continue; const sl = T.slopeAt(x, z, 4); if (rnd() > 0.25 + sl * 1.3) continue; addRock((rnd() * 3) | 0, x, z, 1.2 + Math.pow(rnd(), 2) * 6, { sink: 0.3 }); }
  rockLists.forEach((lst, k) => { if (!lst.length) return; const m = new E.InstancedMesh(rockGeos[k], rockMat, { chunkSize: 128, castShadow: !LOW, receiveShadow: false, name: 'rocks' + k }); fillInstances(m, lst); engine.add(m); });

  // 草（手前に重点配置、風で揺れる）
  const grassMat = new E.Material({ color: 0xffffff, vertexColors: true, doubleSided: true, specular: 0, custom: mkCustom(S.GRASS, { swayAmp: 1.0 }) });
  const grassGeo = grassClump(31, LOW ? 5 : ULTRA ? 10 : 8), grassLod = grassClump(32, 3);
  const grass = [];
  { const N = Math.round(26000 * density);
    for (let i = 0; i < N; i++) {
      // 手前ほど高密度: 距離 r の分布を偏らせる
      const u = Math.pow(rnd(), 1.9), a = (rnd() - 0.5) * 2.4, r = 3.5 + u * 90, x = Math.sin(a) * r * 0.9, z = 108 - Math.cos(a) * r * 0.7;
      const h = H(x, z); if (h < 0.28 || h > 14) continue; if (T.slopeAt(x, z, 2) > 0.7) continue;
      const patch = 0.35 + 0.65 * (0.5 + 0.5 * T.fbm(x * 0.12 + 3, z * 0.12, 2)); if (rnd() > patch) continue;
      const sc = (0.6 + rnd() * 0.9) * (1 + (h < 1.2 ? -0.3 : 0.1));
      grass.push({ x, y: h - 0.03, z, yaw: rnd() * 6.28, sx: sc, sy: sc * (0.8 + rnd() * 0.6), sz: sc, tint: 0.8 + rnd() * 0.5, cell: cellOf(x, z) });
    } }
  const grassMesh = new E.InstancedMesh(grassGeo, grassMat, { chunkSize: 256, maxDistance: LOW ? 110 : 160, name: 'grass' });
  grassMesh.addLOD(grassLod, 24); fillInstances(grassMesh, grass); engine.add(grassMesh);

  // ---------------- ライト ----------------
  setProg(0.78, 'ライティング…'); await tick();
  const ambient = new E.AmbientLight(0x050608, 1); engine.add(ambient);
  const sunLight = new E.DirectionalLight(0xffa860, 1.4, {
    direction: [-0.3, -0.1, 0.9], castShadow: !LOW,
    shadow: { mapSize: LOW ? 1024 : ULTRA ? 3072 : 2048, extent: 120, target: [0, 0, 60], bias: 0.0009, normalBias: 0.06 }
  });
  engine.add(sunLight);
  let todValue = parseFloat(q.get('t') || $('tod').value);
  function setTime(v) {
    todValue = v;
    const el = lerp(9.5, -7.5, v) * D2R, az = T.SUN_XZ, ce = Math.cos(el);
    SUN[0] = az[0] * ce; SUN[1] = Math.sin(el); SUN[2] = az[1] * ce; ENV[0] = el;
    const tw = sstep(-0.12, 0.17, SUN[1]), day = sstep(-0.07, 0.07, SUN[1]);
    // 太陽色: 低いほど赤く、少し高いと黄金色
    const r = 1.0, g = lerp(0.36, 0.62, sstep(0.0, 0.17, SUN[1])), b = lerp(0.14, 0.34, sstep(0.0, 0.17, SUN[1]));
    const I = 2.1 * day;
    SUNCOL[0] = r * I; SUNCOL[1] = g * I; SUNCOL[2] = b * I;
    sunLight.color[0] = r; sunLight.color[1] = g; sunLight.color[2] = b; sunLight.intensity = I * 0.78;
    sunLight.direction[0] = -SUN[0]; sunLight.direction[1] = -SUN[1]; sunLight.direction[2] = -SUN[2];
    ambient.color[0] = 0.01 + 0.02 * tw; ambient.color[1] = 0.012 + 0.02 * tw; ambient.color[2] = 0.02 + 0.03 * tw;
    if (typeof sunLight.markDirty === 'function') sunLight.markDirty();
  }
  setTime(todValue);
  $('tod').oninput = e => setTime(parseFloat(e.target.value));
  if ($('fog')) $('fog').oninput = e => { TUNE[0] = parseFloat(e.target.value); };
  if ($('ripple')) $('ripple').oninput = e => { TUNE[1] = parseFloat(e.target.value); };

  // ---------------- ポストプロセス（ブルーム・太陽グロー・色調・ビネット） ----------------
  const GRADE = `
    vec2 px=1./uResolution; float rs=max(uResolution.y/1080.,.55);
    { vec3 lw=vec3(.299,.587,.114);
      vec3 nw=texture(uSource,uv+vec2(-1.,-1.)*px).rgb, ne=texture(uSource,uv+vec2(1.,-1.)*px).rgb, sw=texture(uSource,uv+vec2(-1.,1.)*px).rgb, se=texture(uSource,uv+vec2(1.,1.)*px).rgb, m=color.rgb;
      float lnw=dot(nw,lw), lne=dot(ne,lw), lsw=dot(sw,lw), lse=dot(se,lw), lm=dot(m,lw);
      float lmin=min(lm,min(min(lnw,lne),min(lsw,lse))), lmax=max(lm,max(max(lnw,lne),max(lsw,lse)));
      vec2 dir=vec2(-((lnw+lne)-(lsw+lse)),((lnw+lsw)-(lne+lse)));
      float dr=max((lnw+lne+lsw+lse)*.03125,.0078125); float rcp=1./(min(abs(dir.x),abs(dir.y))+dr);
      dir=clamp(dir*rcp,vec2(-8.),vec2(8.))*px;
      vec3 a=.5*(texture(uSource,uv+dir*(1./3.-.5)).rgb+texture(uSource,uv+dir*(2./3.-.5)).rgb);
      vec3 b=a*.5+.25*(texture(uSource,uv+dir*-.5).rgb+texture(uSource,uv+dir*.5).rgb);
      float lb=dot(b,lw); color.rgb=(lb<lmin||lb>lmax)?a:b; }
    float asp=uResolution.x/uResolution.y;
    vec3 c0=color.rgb; vec3 bl=vec3(0.);
    for(int i=0;i<12;i++){ float a=float(i)*.5236+.2; vec2 o=vec2(cos(a),sin(a))*px;
      vec3 b1=texture(uSource,uv+o*7.*rs).rgb, b2=texture(uSource,uv+o*22.*rs).rgb, b3=texture(uSource,uv+o*60.*rs).rgb;
      bl+=b1*smoothstep(.52,.98,dot(b1,vec3(.34)))*1.0;
      bl+=b2*smoothstep(.50,.95,dot(b2,vec3(.34)))*.9;
      bl+=b3*smoothstep(.48,.92,dot(b3,vec3(.34)))*.7; }
    bl/=12.;
    vec2 sp=u_grade_sun.xy; float vis=u_grade_sun.z;
    float occ=smoothstep(.45,.9,dot(texture(uSource,clamp(sp,vec2(.01),vec2(.99))).rgb,vec3(.34)));
    vec2 dv=(uv-sp)*vec2(asp,1.);
    float rr=length(dv);
    vec3 glow=vec3(1.,.62,.30)*(exp(-rr*4.5)*.09+exp(-rr*16.)*.14+exp(-rr*70.)*.35)*vis*(.35+.65*occ);
    color.rgb=c0+bl*vec3(1.,.80,.58)*u_grade_p.x+glow*u_grade_p.y;
    // 空気感: ハイライトを持ち上げ、シャドウを青緑へ
    float l=dot(color.rgb,vec3(.2126,.7152,.0722));
    color.rgb=mix(vec3(l),color.rgb,1.06);
    color.rgb*=mix(vec3(.93,.99,1.07),vec3(1.07,1.0,.91),smoothstep(.08,.75,l));
    color.rgb*=u_grade_p.z;
    // ACES寄りのトーンカーブ（近似式）: ハイライトを潰さず肩で丸める。色収差は入れない
    { vec3 ax=max(color.rgb,0.)*1.12;
      vec3 aces=clamp((ax*(2.51*ax+.03))/(ax*(2.43*ax+.59)+.14),0.,1.);
      color.rgb=mix(color.rgb,aces,.55); }
    vec3 x=clamp(color.rgb,0.,1.); color.rgb=mix(color.rgb,x*x*(3.-2.*x),.22);
    vec2 qq=uv-.5; qq.x*=asp*.8; float vg=1.-dot(qq,qq)*.95; color.rgb*=mix(1.,clamp(vg,0.,1.),.85);
    float gn=fract(sin(dot(gl_FragCoord.xy+u_grade_p.w,vec2(12.9898,78.233)))*43758.5453); color.rgb+=(gn-.5)*(1.6/255.);`;
  const GP = [0.32, 1.0, 1.04, 0], GSUN = [0.5, 0.5, 0, 1];
  engine.postProcessing.registerShader('grade', GRADE, { sun: GSUN, p: GP });

  // ---------------- カメラ ----------------
  const cam = engine.camera;
  const view = { x: 0, y: 3.2, z: 96, yaw: 0, pitch: 3 * D2R, fov: 52 };
  let cine = !(q.get('cine') === '0'), userDrag = false, simT = 0;
  if (q.get('cam')) { const a = q.get('cam').split(',').map(Number); [view.x, view.y, view.z] = a; view.yaw = (a[3] || 0) * D2R; view.pitch = (a[4] || 0) * D2R; if (a[5]) view.fov = a[5]; cine = false; }
  const groundMin = (x, z) => Math.max(H(x, z) + 1.1, 1.3);
  const VID = { dur: 12, p0: [0.0, 2.9, 101], p1: [-1.0, 6.4, 79], yaw0: -1.5, yaw1: 2.4, pit0: 4.2, pit1: 1.4 };
  const ease = t => t * t * (3 - 2 * t);
  function applyCamera(dt, time) {
    const asp = canvas.clientWidth / Math.max(1, canvas.clientHeight);
    let fovV = view.fov;
    if (asp < 1.2) fovV = clamp(2 * Math.atan(Math.tan(view.fov * D2R / 2) * 1.35 / asp) / D2R * (asp < 0.9 ? 0.92 : 1), view.fov, 80);
    cam.fov = fovV;
    let x = view.x, y = view.y, z = view.z, yaw = view.yaw, pitch = view.pitch;
    if (VIDEO) {
      const tt = clamp(simT / VID.dur, 0, 1), e = ease(tt);
      x = lerp(VID.p0[0], VID.p1[0], e); y = lerp(VID.p0[1], VID.p1[1], e); z = lerp(VID.p0[2], VID.p1[2], e);
      yaw = lerp(VID.yaw0, VID.yaw1, e) * D2R; pitch = lerp(VID.pit0, VID.pit1, e) * D2R + (asp < 1 ? 5 * D2R : 0);
    } else if (OGP) {
      x = 1.5; y = 3.4; z = 94; yaw = 1.0 * D2R; pitch = 4.2 * D2R;
    } else if (cine && !userDrag) {
      const s = time * 0.045; x += Math.sin(s * 1.7) * 3.2; y += (Math.sin(s * 1.1) * 0.5 + 0.5) * 1.6; z += Math.cos(s) * 4 - 4; yaw += Math.sin(s * 0.9) * 4.5 * D2R; pitch += Math.sin(s * 0.7) * 0.8 * D2R;
    }
    y = Math.max(y, groundMin(x, z));
    const cp = Math.cos(pitch);
    cam.setPosition(x, y, z); cam.lookAt(x + Math.sin(yaw) * cp, y + Math.sin(pitch), z - Math.cos(yaw) * cp);
    return { x, y, z, yaw, pitch };
  }
  // 操作: ドラッグで視点回転 / ホイール・ピンチでズーム / キーで移動
  if (!VIDEO && !OGP) {
    const ptrs = new Map(); let pinch0 = 0, fov0 = 0;
    canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, [e.clientX, e.clientY]); if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch0 = Math.hypot(a[0] - b[0], a[1] - b[1]); fov0 = view.fov; } });
    canvas.addEventListener('pointermove', e => {
      if (!ptrs.has(e.pointerId)) return; const p = ptrs.get(e.pointerId);
      if (ptrs.size === 1) { const k = 0.0042 * (view.fov / 52); if (cine && !userDrag) { userDrag = true; } view.yaw = clamp(view.yaw + (e.clientX - p[0]) * -k, -110 * D2R, 110 * D2R); view.pitch = clamp(view.pitch + (e.clientY - p[1]) * k, -30 * D2R, 55 * D2R); }
      ptrs.set(e.pointerId, [e.clientX, e.clientY]);
      if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; const d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch0 > 0) view.fov = clamp(fov0 * pinch0 / d, 22, 78); }
    });
    const up = e => { ptrs.delete(e.pointerId); };
    canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('wheel', e => { e.preventDefault(); view.fov = clamp(view.fov * Math.exp(e.deltaY * 0.0012), 22, 78); }, { passive: false });
    const cb = $('cine'); cb.onclick = () => { cine = !cine; userDrag = false; cb.setAttribute('aria-pressed', cine); };
    cb.setAttribute('aria-pressed', cine);
    addEventListener('keydown', e => { const f = e.key.toLowerCase(), s = 1.6; const fx = Math.sin(view.yaw), fz = -Math.cos(view.yaw);
      if (f === 'w' || f === 'arrowup') { view.x += fx * s; view.z += fz * s; } else if (f === 's' || f === 'arrowdown') { view.x -= fx * s; view.z -= fz * s; }
      else if (f === 'a' || f === 'arrowleft') { view.x += fz * s; view.z -= fx * s; } else if (f === 'd' || f === 'arrowright') { view.x -= fz * s; view.z += fx * s; }
      view.x = clamp(view.x, -300, 300); view.z = clamp(view.z, -40, 260); if (cine) { userDrag = true; } });
  }

  // ---------------- メインループ ----------------
  const fpsEl = $('fps'); let fpsAcc = 0, fpsN = 0, fpsShown = 0, lastT = performance.now(), frameNo = 0;
  const FIXED_T = q.get('time') !== null ? parseFloat(q.get('time')) : null;
  const camV = [0, 0, 0];
  engine.addUpdate((dt, time) => {
    simT = FIXED_T !== null ? FIXED_T : simT + Math.min(dt, 0.1);
    const tm = FIXED_T !== null ? FIXED_T : time; ENV[2] = tm;
    const c = applyCamera(dt, tm);
    sky.setPosition(c.x, c.y, c.z);
    // 太陽の画面位置（グロー用）
    const fx = Math.sin(c.yaw) * Math.cos(c.pitch), fy = Math.sin(c.pitch), fz = -Math.cos(c.yaw) * Math.cos(c.pitch);
    const rx = Math.cos(c.yaw), rz = Math.sin(c.yaw);
    const ux = -Math.sin(c.yaw) * Math.sin(c.pitch) * -1 * 0, uy = Math.cos(c.pitch);
    const dF = SUN[0] * fx + SUN[1] * fy + SUN[2] * fz, dR = SUN[0] * rx + SUN[2] * rz;
    // up = right × forward の正規化
    const upx = -(fy * 0 - fz * 0), ux2 = rz * fy - 0, uy2 = fz * rx - fx * rz, uz2 = 0 - rx * fy;
    const dU = SUN[0] * ux2 + SUN[1] * uy2 + SUN[2] * uz2;
    const th = Math.tan(cam.fov * D2R / 2), asp = canvas.clientWidth / Math.max(1, canvas.clientHeight);
    if (dF > 0.02) { GSUN[0] = 0.5 + 0.5 * (dR / dF) / (th * asp); GSUN[1] = 0.5 + 0.5 * (dU / dF) / th; GSUN[2] = dF > 0.05 ? 1 : 0; } else GSUN[2] = 0;
    GSUN[3] = 1; GP[3] = Math.floor(tm * 60) % 997;
    engine.postProcessing.setShaderUniform('grade', 'sun', GSUN); engine.postProcessing.setShaderUniform('grade', 'p', GP);
    if (VIDEO && CAPTION) $('cap').style.opacity = simT > VID.dur - 3 ? 1 : 0;
    frameNo++;
  });
  engine.on('afterRender', () => {
    const n = performance.now(); fpsAcc += n - lastT; lastT = n; fpsN++;
    if (fpsAcc > 700) { fpsShown = fpsN / (fpsAcc / 1000); fpsAcc = 0; fpsN = 0; fpsEl.textContent = fpsShown.toFixed(0) + ' fps'; }
  });

  setProg(1, '');
  await tick(); await tick();
  engine.renderOnce();
  $('loading').classList.add('off'); setTimeout(() => { $('loading').style.display = 'none'; }, 1000);
  window.__landscape = { engine, setTime, view, stats: () => engine.getStats(), forestCount: forest.length, grassCount: grass.length, tier, simT: () => simT };
  window.__ready = true;
})().catch(e => { console.error(e); const l = document.getElementById('loading'); if (l) l.style.display = 'none'; const er = document.getElementById('err'); er.style.display = 'flex'; document.getElementById('errd').textContent = String(e && e.message || e); window.__error = String(e && e.stack || e); });
