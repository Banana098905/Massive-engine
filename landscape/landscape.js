/* landscape.js — 夕方の山岳湖。MASSIVE ENGINE（massive-engine.js）で描画。外部ライブラリ・CDN・外部画像なし。
   2026-12-30: 木・岩・草を消して地形をリアル化した後、その地形はそのままに
   木と岩を前よりリアルにして戻した（草は前景に最小限）。地形の高さ関数・
   メッシュ・材質・山影/AOベイクは地形だけ版から無変更。 */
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

  // ---------------- ハイトマップ（反射レイマーチ・水深・凹凸の陰・夕日の山影） ----------------
  // R=高さ G=水深 B=凹凸の陰（AO） A=夕日の山影（太陽方位への地平線からベイク。方位は固定、
  // 高度は夕方の近似で、シェーダ側で太陽が高いほど弱める）
  setProg(0.05, '地形を生成中…'); await tick();
  const HMW = LOW ? 480 : ULTRA ? 768 : 640, HMH = Math.round(HMW * 0.9), HM = S.HM;
  const hmHgt = new Float32Array(HMW * HMH);
  for (let j = 0; j < HMH; j++) {
    for (let i = 0; i < HMW; i++) {
      const x = HM.x0 + (i + 0.5) / HMW * HM.w, z = HM.z0 + (j + 0.5) / HMH * HM.d;
      hmHgt[j * HMW + i] = H(x, z);
    }
    if ((j & 31) === 0) { setProg(0.05 + 0.16 * j / HMH); await tick(); }
  }
  const hmSample = (x, z) => {
    const fx = clamp((x - HM.x0) / HM.w * HMW - 0.5, 0, HMW - 1.001), fz = clamp((z - HM.z0) / HM.d * HMH - 0.5, 0, HMH - 1.001);
    const ix = fx | 0, iz = fz | 0, tx = fx - ix, tz = fz - iz, o = iz * HMW + ix;
    const a = hmHgt[o], b = hmHgt[o + 1], c = hmHgt[o + HMW], d = hmHgt[o + HMW + 1];
    return (a + (b - a) * tx) * (1 - tz) + (c + (d - c) * tx) * tz;
  };
  setProg(0.22, '山影と凹凸の陰を焼いています…'); await tick();
  const hmData = new Uint8Array(HMW * HMH * 4);
  const sunAz = T.SUN_XZ;
  for (let j = 0; j < HMH; j++) {
    for (let i = 0; i < HMW; i++) {
      const x = HM.x0 + (i + 0.5) / HMW * HM.w, z = HM.z0 + (j + 0.5) / HMH * HM.d;
      const h = hmHgt[j * HMW + i], o = (j * HMW + i) * 4;
      hmData[o] = clamp(h, 0, HM.hmax) / HM.hmax * 255;
      hmData[o + 1] = clamp(-h, 0, HM.wdepth) / HM.wdepth * 255;
      // AO: 周囲より低い（凹んだ）所ほど暗い。半径2段の凹み量から
      let conc = 0;
      for (const r of [14, 46]) {
        const avg = (hmSample(x + r, z) + hmSample(x - r, z) + hmSample(x, z + r) + hmSample(x, z - r)) * 0.25;
        conc += clamp((avg - h) / (r * 0.55), -0.6, 1);
      }
      hmData[o + 2] = clamp(1 - conc * 0.34, 0.32, 1) * 255;
      // 夕日の山影: 太陽方位へ地平線の仰角を測り、太陽高度約6.5°で遮られるか
      let horizon = -1;
      for (let k = 0; k < 26; k++) {
        const dist = 14 * Math.pow(1.22, k);
        const sx = x + sunAz[0] * dist, sz = z + sunAz[1] * dist;
        if (sx < HM.x0 || sx > HM.x0 + HM.w || sz < HM.z0 || sz > HM.z0 + HM.d) break;
        const hh = hmSample(sx, sz);
        const ang = (hh - h) / dist;
        if (ang > horizon) horizon = ang;
      }
      const sunTan = Math.tan(6.5 * D2R);
      hmData[o + 3] = clamp(1 - sstep(sunTan - 0.035, sunTan + 0.055, horizon), 0, 1) * 255;
    }
    if ((j & 31) === 0) { setProg(0.22 + 0.1 * j / HMH); await tick(); }
  }
  const hmTex = new E.Texture({ data: hmData, width: HMW, height: HMH }, { minFilter: 'linear', magFilter: 'linear', wrapS: 'clamp', wrapT: 'clamp', flipY: false });

  // ---------------- 地形メッシュ ----------------
  setProg(0.28, '地形メッシュを構築中…'); await tick();
  const NXh = LOW ? 150 : ULTRA ? 280 : 230, nAhead = LOW ? 260 : ULTRA ? 540 : 440, nBehind = 70, XR = 1700, AHEAD = 2550, BEHIND = 330, ZC = 100;
  const xsA = [], zsA = [];
  for (let i = -NXh; i <= NXh; i++) { const u = i / NXh; xsA.push(XR * Math.sign(u) * Math.pow(Math.abs(u), 1.55)); }
  for (let j = nBehind; j >= 1; j--) zsA.push(ZC + BEHIND * Math.pow(j / nBehind, 1.7));
  for (let j = 0; j <= nAhead; j++) zsA.push(ZC - AHEAD * Math.pow(j / nAhead, 1.6));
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

  // ---------------- 木・岩・草（地形は無変更のまま、植生と岩を戻す） ----------------
  // ジオメトリ生成ヘルパー。頂点色とUVに材質の情報を符号化する（shaders.js 参照）。
  const rngOf = T.mulberry;
  function GB() { return { P: [], N: [], UV: [], C: [], I: [],
    v(x, y, z, nx, ny, nz, u, vv, c0, c1, c2) { const l = Math.hypot(nx, ny, nz) || 1;
      this.P.push(x, y, z); this.N.push(nx / l, ny / l, nz / l); this.UV.push(u, vv); this.C.push(c0, c1, c2);
      return this.P.length / 3 - 1; },
    tri(a, b, c) { this.I.push(a, b, c); },
    build() { return new E.Geometry({ positions: new Float32Array(this.P), normals: new Float32Array(this.N),
      uvs: new Float32Array(this.UV), colors: new Float32Array(this.C), indices: new Uint32Array(this.I) }); } }; }

  // 枝の房カード: 付け根から先へ垂れて少し反り返る帯。幅に節の凹凸を付け、
  // 縁のギザギザと隙間は fragment 側の切り抜きで作る。
  function branchCard(g, rnd, o) {
    const S_ = o.segs, base = g.P.length / 3;
    for (let s = 0; s <= S_; s++) {
      const t = s / S_;
      const rr = o.r0 + t * o.len;
      const yy = o.y + o.lift * Math.sin(t * 2.1) - o.droop * t * t + o.upturn * Math.pow(t, 3);
      const notch = 0.82 + 0.18 * Math.sin(t * o.notchFreq + o.phase);
      const hw = o.w * Math.pow(1 - t, 0.72) * (0.35 + 0.65 * Math.sin(Math.min(1, t * 2.6 + 0.25) * 1.57)) * notch;
      const px = o.ca * rr + o.bendX * o.y, pz = o.sa * rr;
      const tx = -o.sa, tz = o.ca, cup = hw * 0.34;
      const ao = 0.42 + 0.58 * t, hf = clamp(yy, 0, 1);
      const nx = o.ca * 0.5, ny = 0.86, nz = o.sa * 0.5;
      g.v(px - tx * hw, yy + cup, pz - tz * hw, nx, ny, nz, -1, t, ao, hf, 0);
      g.v(px + tx * hw, yy + cup, pz + tz * hw, nx, ny, nz, 1, t, ao, hf, 0);
    }
    for (let s = 0; s < S_; s++) { const a0 = base + s * 2; g.tri(a0, a0 + 1, a0 + 2); g.tri(a0 + 1, a0 + 3, a0 + 2); }
  }
  // 細い筒（枯れ枝・枝の付け根の軸）。points は [x,y,z] の列、半径は先へ細る。
  function tube(g, pts, r0, r1, seg, kind, hf0) {
    const rings = [];
    for (let k = 0; k < pts.length; k++) {
      const f = k / (pts.length - 1), r = r0 + (r1 - r0) * f, ring = [];
      const p = pts[k], pn = pts[Math.min(k + 1, pts.length - 1)], pp = pts[Math.max(k - 1, 0)];
      let dx = pn[0] - pp[0], dy = pn[1] - pp[1], dz = pn[2] - pp[2];
      const dl = Math.hypot(dx, dy, dz) || 1; dx /= dl; dy /= dl; dz /= dl;
      let ux = -dz, uz = dx; const ul = Math.hypot(ux, uz) || 1; ux /= ul; uz /= ul;
      const vx = dy * uz, vy = dz * ux - dx * uz, vz = -dy * ux;
      for (let s = 0; s <= seg; s++) {
        const a = s / seg * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        const nx = ux * ca + vx * sa, ny = vy * sa, nz = uz * ca + vz * sa;
        ring.push(g.v(p[0] + nx * r, p[1] + ny * r, p[2] + nz * r, nx, ny, nz, s / seg, hf0 + (1 - hf0) * f, 0.8, clamp(p[1], 0, 1), kind));
      }
      rings.push(ring);
    }
    for (let k = 0; k < rings.length - 1; k++) for (let s = 0; s < seg; s++) {
      const a = rings[k][s], b = rings[k][s + 1], c = rings[k + 1][s], d = rings[k + 1][s + 1];
      g.tri(a, c, b); g.tri(b, c, d);
    }
  }

  // 針葉樹（高さ1に正規化。実寸はインスタンスのスケールで決める）。
  // 種ごとに樹形を変える: spruce=細く垂れる / fir=円錐で密 / pine=幹が長く枝が開く。
  function conifer(o) {
    const g = GB(), rnd = rngOf(o.seed), R = o.R;
    const bend = (rnd() - 0.5) * 0.05, leanPhase = rnd() * 6.28;
    // 幹: 根張り・少しの曲がり・先細り。樹皮の割れ目は fragment 側。
    const ts = o.trunkSeg, rings = o.trunkRings;
    for (let k = 0; k < rings; k++) {
      const f = k / (rings - 1), y = 0.99 * f;
      const flare = 1 + 1.5 * Math.exp(-f * 9);
      const r = o.trunkR * (1 - 0.9 * f) * flare;
      const cx0 = bend * f * f;
      for (let s = 0; s <= ts; s++) {
        const a = s / ts * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        const buttress = 1 + 0.38 * Math.exp(-f * 7) * Math.pow(Math.max(0, Math.cos(a * 5 + leanPhase)), 3);
        g.v(cx0 + ca * r * buttress, y - (k === 0 ? 0.012 : 0), sa * r * buttress,
          ca, 0.18, sa, s / ts, f, 0.8, f, 1);
      }
    }
    for (let k = 0; k < rings - 1; k++) for (let s = 0; s < ts; s++) {
      const a = k * (ts + 1) + s, b = a + 1, c = a + ts + 1, d = c + 1;
      g.tri(a, c, b); g.tri(b, c, d);
    }
    // 枯れた下枝（pine と古い木）。幹の下部から細い枝が斜め下へ出る。
    if (o.deadStubs) for (let i = 0; i < o.deadStubs; i++) {
      const a = rnd() * 6.28, y0 = o.crownStart * (0.35 + 0.6 * rnd());
      const len = R * (0.35 + 0.5 * rnd());
      tube(g, [[bend * y0 * y0, y0, 0],
        [Math.cos(a) * len * 0.55, y0 - len * 0.16, Math.sin(a) * len * 0.55],
        [Math.cos(a) * len, y0 - len * 0.34, Math.sin(a) * len]],
        o.trunkR * 0.32, o.trunkR * 0.06, 4, 2, y0);
    }
    // 枝の段（輪生）。段ごとに長さと角度を乱し、欠けた段も作る。
    const L = o.layers;
    for (let k = 0; k < L; k++) {
      const f = k / (L - 1);
      const y0 = o.crownStart + (0.985 - o.crownStart) * Math.pow(f, 0.92);
      const profile = Math.pow(1 - f, o.profilePow) * (0.86 + 0.28 * rnd());
      const Rk = R * profile + R * 0.045;
      if (rnd() < o.gapChance && f > 0.15 && f < 0.85) continue;
      const nb = Math.max(4, Math.round(o.blades * (1 - f * 0.55) * (0.85 + 0.3 * rnd())));
      const off = rnd() * 6.28 + k * 2.39996; // 黄金角で段ごとにずらす
      for (let j = 0; j < nb; j++) {
        if (rnd() < 0.08) continue; // 欠けた枝
        const a = off + (j + (rnd() - 0.5) * 0.65) / nb * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        const len = Rk * (0.78 + 0.42 * rnd());
        const yb = y0 + (rnd() - 0.5) * 0.018;
        branchCard(g, rnd, { segs: o.segs, ca, sa, r0: o.trunkR * 0.8, len, y: yb,
          lift: len * o.lift * (0.7 + 0.6 * rnd()), droop: len * (o.droop + 0.16 * rnd()),
          upturn: len * o.upturn * rnd(), w: len * (o.branchW + 0.10 * rnd()),
          notchFreq: 16 + rnd() * 10, phase: rnd() * 6.28, bendX: bend });
        // 横枝（羽状の小枝）: 主枝の途中から斜め前へ短い房を出す
        if (o.sideBranches) for (const side of [-1, 1]) {
          if (rnd() < 0.45) continue;
          const t0 = 0.42 + 0.3 * rnd(), a2 = a + side * (0.55 + 0.25 * rnd());
          const rr0 = o.trunkR * 0.8 + t0 * len;
          const ySide = yb + len * o.lift * Math.sin(t0 * 2.1) - len * o.droop * t0 * t0;
          branchCard(g, rnd, { segs: Math.max(1, o.segs - 1), ca: Math.cos(a2), sa: Math.sin(a2),
            r0: rr0 * 0.92, len: len * (0.34 + 0.16 * rnd()), y: ySide,
            lift: len * o.lift * 0.5, droop: len * o.droop * 0.7, upturn: len * o.upturn * 0.5,
            w: len * o.branchW * 0.62, notchFreq: 14 + rnd() * 8, phase: rnd() * 6.28, bendX: bend });
        }
      }
    }
    // 頂芽の房
    branchCard(g, rnd, { segs: 2, ca: 1, sa: 0, r0: 0, len: R * 0.16, y: 0.985,
      lift: 0.035, droop: 0.004, upturn: 0.01, w: R * 0.10, notchFreq: 18, phase: 1, bendX: bend });
    return g.build();
  }
  // 枯れ木（葉のない幹と枝）。森の中に数本混ざると自然に見える。
  function snag(seed) {
    const g = GB(), rnd = rngOf(seed);
    const bend = (rnd() - 0.5) * 0.09;
    tube(g, [[0, -0.01, 0], [bend * 0.3, 0.45, 0], [bend, 0.82, 0], [bend * 1.2, 1.0, 0]],
      0.030, 0.004, 7, 2, 0);
    const nb = 9 + (rnd() * 5 | 0);
    for (let i = 0; i < nb; i++) {
      const f = 0.3 + 0.68 * (i / nb) + (rnd() - 0.5) * 0.05;
      const a = rnd() * 6.28, len = 0.30 * (1 - f * 0.75) * (0.6 + 0.7 * rnd());
      const y0 = f, x0 = bend * f * f;
      tube(g, [[x0, y0, 0],
        [x0 + Math.cos(a) * len * 0.55, y0 + len * 0.10, Math.sin(a) * len * 0.55],
        [x0 + Math.cos(a) * len, y0 - len * 0.05, Math.sin(a) * len]],
        0.010 * (1 - f * 0.5), 0.0015, 4, 2, f);
    }
    return g.build();
  }
  // 草の株（前景に最小限）。細い葉が放射状に出て、先が垂れる。
  function grassClump(seed, blades) {
    const g = GB(), rnd = rngOf(seed);
    for (let b = 0; b < blades; b++) {
      const a = rnd() * 6.28, r = Math.sqrt(rnd()) * 0.17;
      const bx = Math.cos(a) * r, bz = Math.sin(a) * r;
      const ha = rnd() * 6.28, hx = Math.cos(ha), hz = Math.sin(ha);
      const h = 0.24 + rnd() * 0.55, w = 0.016 + rnd() * 0.013;
      const lean = (0.10 + rnd() * 0.30) * h, base = g.P.length / 3, S_ = 3;
      const dry = 0.75 + rnd() * 0.55;
      for (let s = 0; s <= S_; s++) {
        const t = s / S_, x = bx + hx * lean * t * t * 2.0, z = bz + hz * lean * t * t * 2.0;
        const y = h * t - lean * t * t * 0.35, hw = w * (1 - t * 0.9), px = -hz, pz = hx;
        g.v(x - px * hw, y, z - pz * hw, hx * 0.3, 0.9, hz * 0.3, -1, t, dry, t, 0);
        g.v(x + px * hw, y, z + pz * hw, hx * 0.3, 0.9, hz * 0.3, 1, t, dry, t, 0);
      }
      for (let s = 0; s < S_; s++) { const a0 = base + s * 2; g.tri(a0, a0 + 1, a0 + 2); g.tri(a0 + 1, a0 + 3, a0 + 2); }
    }
    return g.build();
  }

  // 岩: 二十面体を細分し、多段ノイズと平面カットで割れた岩の形にする。
  // flat=true は面ごとに法線を分けた鋭い割れ面（前景の主役岩）、false は滑らか（中景）。
  function rockGeo(seed, sub, flat) {
    const rnd = rngOf(seed), tt = (1 + Math.sqrt(5)) / 2;
    let V = [[-1, tt, 0], [1, tt, 0], [-1, -tt, 0], [1, -tt, 0], [0, -1, tt], [0, 1, tt],
      [0, -1, -tt], [0, 1, -tt], [tt, 0, -1], [tt, 0, 1], [-tt, 0, -1], [-tt, 0, 1]]
      .map(v => { const l = Math.hypot(v[0], v[1], v[2]); return v.map(c => c / l); });
    let F = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4],
      [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
      [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
    for (let s = 0; s < sub; s++) {
      const cache = new Map(), nF = [];
      const mid = (a, b) => { const k = a < b ? a + '_' + b : b + '_' + a;
        if (cache.has(k)) return cache.get(k);
        const m = V[a].map((c, i) => (c + V[b][i]) / 2), l = Math.hypot(m[0], m[1], m[2]);
        V.push(m.map(c => c / l)); cache.set(k, V.length - 1); return V.length - 1; };
      for (const fc of F) { const ab = mid(fc[0], fc[1]), bc = mid(fc[1], fc[2]), ca = mid(fc[2], fc[0]);
        nF.push([fc[0], ab, ca], [fc[1], bc, ab], [fc[2], ca, bc], [ab, bc, ca]); }
      F = nF;
    }
    const planes = [], np = 6 + (rnd() * 4 | 0);
    for (let i = 0; i < np; i++) {
      const a = rnd() * 6.28, y = rnd() * 2 - 0.75, l = Math.sqrt(1 - Math.min(0.95, y * y));
      planes.push([Math.cos(a) * l, y, Math.sin(a) * l, 0.68 + rnd() * 0.26]);
    }
    const ox = rnd() * 50, oy = rnd() * 50, oz = rnd() * 50;
    const strataPhase = rnd();
    const P = [], C = [];
    V.forEach(v => {
      let r = 1 + 0.26 * (T.pnoise(v[0] * 1.5 + ox, v[1] * 1.5 + oy) + T.pnoise(v[2] * 1.5 + oz, v[0] * 1.5))
        + 0.11 * T.pnoise(v[0] * 3.8 + oy, v[2] * 3.8 + ox)
        + 0.045 * T.pnoise(v[0] * 9 + oz, v[1] * 9 + ox);
      let cut = 9;
      for (const p of planes) { const d = v[0] * p[0] + v[1] * p[1] + v[2] * p[2];
        if (d > 0.05) cut = -Math.log(Math.exp(-cut * 11) + Math.exp(-(p[3] / d) * 11)) / 11; }
      const rr = -Math.log(Math.exp(-r * 13) + Math.exp(-cut * 13)) / 13;
      let px = v[0] * rr, py = v[1] * rr, pz = v[2] * rr;
      if (py < -0.55) py = -0.55 + (py + 0.55) * 0.35; // 底を平らにして地面に座らせる
      P.push(px, py, pz);
      // 窪みの陰: へこんだ所と下向きの面を暗く。苔は窪みに付きやすい。
      const cavity = clamp(0.55 + (rr - 0.82) * 1.5, 0.3, 1.05);
      const mossP = clamp(0.75 - cavity * 0.6 + v[1] * 0.25, 0, 1);
      C.push(cavity, mossP, strataPhase);
    });
    if (flat) {
      const pos = [], nor = [], col = [], uv = [], idx = [];
      for (const fc of F) {
        const a = fc[0] * 3, b = fc[1] * 3, c = fc[2] * 3;
        const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
        const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
        const base = pos.length / 3;
        for (const vi of fc) {
          pos.push(P[vi * 3], P[vi * 3 + 1], P[vi * 3 + 2]);
          nor.push(nx, ny, nz);
          col.push(C[vi * 3], C[vi * 3 + 1], C[vi * 3 + 2]);
          uv.push(0, 0);
        }
        idx.push(base, base + 1, base + 2);
      }
      return new E.Geometry({ positions: new Float32Array(pos), normals: new Float32Array(nor),
        uvs: new Float32Array(uv), colors: new Float32Array(col), indices: new Uint32Array(idx) });
    }
    const geo = new E.Geometry({ positions: new Float32Array(P), colors: new Float32Array(C),
      uvs: new Float32Array(V.length * 2), indices: new Uint32Array(F.flat()) });
    geo.computeNormals();
    return geo;
  }

  // インスタンス配置の共通処理（空間セル順に並べてチャンクのカリングを効かせる）
  function qEuler(x, y, z) { const cx = Math.cos(x / 2), sx = Math.sin(x / 2), cy = Math.cos(y / 2),
    sy = Math.sin(y / 2), cz = Math.cos(z / 2), sz = Math.sin(z / 2);
    return [sx * cy * cz + cx * sy * sz, cx * sy * cz - sx * cy * sz,
      cx * cy * sz - sx * sy * cz, cx * cy * cz + sx * sy * sz]; }
  function fillInstances(mesh, list) {
    list.sort((a, b) => a.cell - b.cell);
    mesh.setCount(list.length);
    for (let i = 0; i < list.length; i++) { const it = list[i];
      mesh.setTRSAt(i, [it.x, it.y, it.z], qEuler(it.rx || 0, it.yaw || 0, it.rz || 0), [it.sx, it.sy, it.sz]);
      mesh.setColorAt(i, it.tint, 1, 1); }
    mesh.markInstancesDirty();
  }
  const spreadBits = v => { v &= 0xffff; v = (v | (v << 8)) & 0x00ff00ff; v = (v | (v << 4)) & 0x0f0f0f0f;
    v = (v | (v << 2)) & 0x33333333; v = (v | (v << 1)) & 0x55555555; return v; };
  const cellOf = (x, z) => spreadBits(Math.floor(x / 40 + 200)) | (spreadBits(Math.floor(z / 40 + 200)) << 1);

  // ---------------- 森 ----------------
  setProg(0.44, '森を植えています…'); await tick();
  const rnd = rngOf(20261230);
  const treeMat = new E.Material({ color: 0xffffff, vertexColors: true, doubleSided: true, specular: 0,
    custom: mkCustom(S.TREE, { swayAmp: 0.34 }) });
  const SPECIES = {
    spruce: { R: 0.205, crownStart: 0.10, profilePow: 0.78, droop: 0.40, lift: 0.10, upturn: 0.05,
      branchW: 0.30, trunkR: 0.020, gapChance: 0.05, deadStubs: 2 },
    fir: { R: 0.255, crownStart: 0.16, profilePow: 0.88, droop: 0.27, lift: 0.13, upturn: 0.08,
      branchW: 0.34, trunkR: 0.023, gapChance: 0.04, deadStubs: 1 },
    pine: { R: 0.315, crownStart: 0.42, profilePow: 0.62, droop: 0.13, lift: 0.17, upturn: 0.16,
      branchW: 0.36, trunkR: 0.027, gapChance: 0.13, deadStubs: 6 }
  };
  const treeGeos = {};
  for (const name of Object.keys(SPECIES)) {
    const sp = SPECIES[name], seedBase = name === 'spruce' ? 1100 : name === 'fir' ? 2200 : 3300;
    treeGeos[name] = {
      hi: conifer(Object.assign({}, sp, { seed: seedBase + 1, layers: LOW ? 10 : ULTRA ? 15 : 12,
        blades: LOW ? 9 : ULTRA ? 13 : 10, segs: LOW ? 3 : 4, trunkSeg: 7, trunkRings: 6, sideBranches: !LOW })),
      md: conifer(Object.assign({}, sp, { seed: seedBase + 2, layers: 9, blades: 8, segs: 2,
        trunkSeg: 5, trunkRings: 4, sideBranches: false })),
      lo: conifer(Object.assign({}, sp, { seed: seedBase + 3, layers: 6, blades: 6, segs: 1,
        trunkSeg: 4, trunkRings: 3, sideBranches: false, deadStubs: 0 }))
    };
  }
  // 森の密度: 高さ（森林限界で消える）・斜度・湿りと空き地のパッチで決める
  function forestDensity(x, z, h, sl) {
    if (h < 1.4) return 0;
    let d = sstep(1.4, 4.5, h) * (1 - sstep(120, 205, h));
    d *= 1 - sstep(0.42, 0.85, sl);
    const moist = 0.5 + 0.5 * T.fbm(x * 0.008 + 3, z * 0.008 - 2, 3);
    const clearing = 0.5 + 0.5 * T.fbm(x * 0.021 - 6, z * 0.021 + 4, 2);
    d *= 0.25 + 0.95 * moist;
    d *= sstep(0.18, 0.48, clearing);
    return clamp(d, 0, 1);
  }
  const forest = { spruce: [], fir: [], pine: [] };
  {
    const cs = LOW ? 10 : 8;
    for (let cx = -800; cx < 800; cx += cs) for (let cz = -880; cz < 235; cz += cs) {
      const x = cx + rnd() * cs, z = cz + rnd() * cs, h = H(x, z);
      if (h < 1.4 || h > 215) continue;
      const distCam = Math.hypot(x, z - 100);
      if (distCam < 19) continue;
      if (z > 52 && Math.abs(x) < 13) continue; // 湖への眺めの中央は空ける
      const sl = T.slopeAt(x, z, 4);
      const fd = forestDensity(x, z, h, sl);
      if (rnd() > fd * 0.22 * (LOW ? 0.55 : 1)) continue;
      // 種の選び分け: 乾いた急斜面と岸は pine、湿った低地は spruce、中間は fir
      const moist = 0.5 + 0.5 * T.fbm(x * 0.008 + 3, z * 0.008 - 2, 3);
      const r = rnd();
      let species = 'fir';
      if (sl > 0.34 || h < 6) species = r < 0.62 ? 'pine' : 'spruce';
      else if (moist > 0.58 && h < 70) species = r < 0.68 ? 'spruce' : 'fir';
      else species = r < 0.45 ? 'fir' : r < 0.78 ? 'spruce' : 'pine';
      const treeline = sstep(110, 200, h);
      const hs = (7.5 + Math.pow(rnd(), 1.5) * 14.5 + (h < 30 ? 2.5 : 0)) * (1 - treeline * 0.55);
      // 樹冠の直径が高さの 0.30〜0.42 倍になる横スケール（ジオメトリの R で割る）
      const crownDiam = species === 'pine' ? 0.42 : species === 'fir' ? 0.36 : 0.30;
      const w = hs * (crownDiam / 2) / SPECIES[species].R * (0.85 + rnd() * 0.35);
      forest[species].push({ x, y: h - 0.25, z, yaw: rnd() * 6.28,
        rx: (rnd() - 0.5) * 0.045, rz: (rnd() - 0.5) * 0.045,
        sx: w, sy: hs, sz: w,
        tint: 0.78 + rnd() * 0.48, cell: cellOf(x, z) });
    }
  }
  let treeCount = 0;
  for (const name of Object.keys(forest)) {
    if (!forest[name].length) continue;
    treeCount += forest[name].length;
    const m = new E.InstancedMesh(treeGeos[name].hi, treeMat,
      { chunkSize: 64, castShadow: !LOW, name: 'trees-' + name });
    m.addLOD(treeGeos[name].md, LOW ? 55 : 85);
    m.addLOD(treeGeos[name].lo, LOW ? 140 : 230);
    fillInstances(m, forest[name]);
    engine.add(m);
  }
  // 枯れ木を森に数本
  {
    const snags = [];
    for (let i = 0; i < 220 && snags.length < (LOW ? 14 : 30); i++) {
      const x = (rnd() - 0.5) * 700, z = -420 + rnd() * 620, h = H(x, z);
      if (h < 2 || h > 150) continue;
      if (Math.hypot(x, z - 100) < 24) continue;
      if (forestDensity(x, z, h, T.slopeAt(x, z, 4)) < 0.25) continue;
      const hs = 9 + rnd() * 9;
      snags.push({ x, y: h - 0.2, z, yaw: rnd() * 6.28, rx: (rnd() - 0.5) * 0.06, rz: (rnd() - 0.5) * 0.06,
        sx: hs * 0.55, sy: hs, sz: hs * 0.55, tint: 0.9 + rnd() * 0.25, cell: cellOf(x, z) });
    }
    if (snags.length) {
      const m = new E.InstancedMesh(snag(4401), treeMat, { chunkSize: 64, castShadow: !LOW, name: 'snags' });
      fillInstances(m, snags);
      engine.add(m);
      treeCount += snags.length;
    }
  }
  // 前景の大きな木（画面の両端を縁取る。中央の眺めは塞がない）
  const heroTreeGeos = {
    spruce: conifer(Object.assign({}, SPECIES.spruce, { seed: 5101, layers: LOW ? 13 : 18,
      blades: LOW ? 12 : 16, segs: 4, trunkSeg: 9, trunkRings: 7, sideBranches: true })),
    pine: conifer(Object.assign({}, SPECIES.pine, { seed: 5102, layers: LOW ? 11 : 15,
      blades: LOW ? 11 : 15, segs: 4, trunkSeg: 9, trunkRings: 7, sideBranches: true }))
  };
  const heroTrees = [
    { g: 'spruce', x: -16.5, z: 71, hs: 29, yaw: 0.4 }, { g: 'pine', x: 19, z: 68, hs: 31, yaw: 2.2 },
    { g: 'pine', x: -44, z: 50, hs: 23, yaw: 4.0 }, { g: 'spruce', x: 42, z: 57, hs: 21, yaw: 1.1 },
    { g: 'spruce', x: -10.5, z: 62, hs: 8, yaw: 5.2 }, { g: 'pine', x: 11.5, z: 60, hs: 7, yaw: 3.1 }
  ];
  for (const t of heroTrees) {
    const m = new E.Mesh(heroTreeGeos[t.g], treeMat, { castShadow: !LOW, name: 'hero-tree' });
    const w = t.hs * (t.g === 'pine' ? 0.21 / SPECIES.pine.R : 0.15 / SPECIES.spruce.R);
    m.setPosition(t.x, H(t.x, t.z) - 0.3, t.z);
    m.setScale(w, t.hs, w);
    m.setRotationEuler(0, t.yaw, 0);
    engine.add(m);
    treeCount++;
  }

  // ---------------- 岩 ----------------
  setProg(0.54, '岩を配置中…'); await tick();
  const rockMat = new E.Material({ color: 0xffffff, vertexColors: true, specular: 1, shininess: 42,
    custom: mkCustom(S.ROCK, { specGain: 1.0 }) });
  const rockGeosMid = [rockGeo(6101, 2, false), rockGeo(6102, 2, false), rockGeo(6103, 2, false), rockGeo(6104, 2, false)];
  const rockGeoSmall = rockGeo(6105, 1, false);
  const rockLists = rockGeosMid.map(() => []);
  const smallRocks = [];
  const addRock = (list, x, z, s, o) => { o = o || {};
    const y = H(x, z) - s * (o.sink === undefined ? 0.30 : o.sink);
    list.push({ x, y, z, yaw: rnd() * 6.28, rx: (rnd() - 0.5) * (o.tilt || 0.34), rz: (rnd() - 0.5) * (o.tilt || 0.34),
      sx: s * (0.95 + rnd() * 0.45), sy: s * (0.62 + rnd() * 0.38), sz: s * (0.85 + rnd() * 0.4),
      tint: 0.82 + rnd() * 0.36, cell: cellOf(x, z) }); };
  // 岸の岩: 水際から浅瀬にかけて、波に洗われる岩とゴロ石
  for (let i = 0; i < (LOW ? 700 : 1800); i++) {
    const x = (rnd() - 0.5) * 620, z = -520 + rnd() * 720, h = H(x, z);
    if (h < -0.9 || h > 2.6) continue;
    if (Math.hypot(x, z - 100) < 7) continue;
    const s = 0.35 + Math.pow(rnd(), 2.4) * 2.6;
    addRock(rockLists[(rnd() * 4) | 0], x, z, s, { sink: 0.42 });
  }
  // 山腹と崖下の岩（タラス）: 急斜面ほど多く、麓に溜まる
  for (let i = 0; i < (LOW ? 1000 : 2600); i++) {
    const x = (rnd() - 0.5) * 1150, z = -720 + rnd() * 940, h = H(x, z);
    if (h < 0.4 || h > 420) continue;
    const sl = T.slopeAt(x, z, 5);
    if (rnd() > 0.10 + sl * 1.15) continue;
    const s = 0.9 + Math.pow(rnd(), 2.1) * 6.5;
    addRock(rockLists[(rnd() * 4) | 0], x, z, s, { sink: 0.38 });
  }
  // 前景〜中景の小石（足元の質感。遠くでは消す）
  for (let i = 0; i < (LOW ? 500 : 1300); i++) {
    const u = Math.pow(rnd(), 1.6), a = (rnd() - 0.5) * 2.6, r = 4 + u * 95;
    const x = Math.sin(a) * r, z = 104 - Math.cos(a) * r * 0.82, h = H(x, z);
    if (h < -0.25 || h > 9) continue;
    addRock(smallRocks, x, z, 0.10 + Math.pow(rnd(), 2.2) * 0.55, { sink: 0.45, tilt: 0.6 });
  }
  let rockCount = 0;
  rockLists.forEach((lst, k) => { if (!lst.length) return; rockCount += lst.length;
    const m = new E.InstancedMesh(rockGeosMid[k], rockMat,
      { chunkSize: 128, castShadow: !LOW, receiveShadow: !LOW, name: 'rocks' + k, maxDistance: LOW ? 420 : 760 });
    fillInstances(m, lst); engine.add(m); });
  if (smallRocks.length) { rockCount += smallRocks.length;
    const m = new E.InstancedMesh(rockGeoSmall, rockMat,
      { chunkSize: 256, castShadow: false, name: 'small-rocks', maxDistance: LOW ? 90 : 150 });
    fillInstances(m, smallRocks); engine.add(m); }
  // 前景の主役の岩（鋭い割れ面の平坦シェーディング、左右の下隅と岸際）
  const heroRockGeos = [rockGeo(6201, 3, true), rockGeo(6202, 3, true), rockGeo(6203, 3, true)];
  const heroRocks = [
    [-5.2, 88.5, 3.4, 0], [6.2, 89.5, 3.8, 1], [-12, 85, 3.0, 2], [13.5, 86, 3.2, 0],
    [-2.2, 93.5, 1.6, 1], [3.0, 81, 1.25, 2], [-8.8, 78, 1.6, 1], [9.4, 76, 1.8, 2],
    [-19, 78, 2.7, 1], [21, 79, 2.9, 2], [-26, 91, 3.2, 0], [27, 93, 2.9, 1],
    [-15, 66, 1.9, 2], [16, 64, 1.7, 0]
  ];
  for (const hr of heroRocks) {
    const x = hr[0], z = hr[1], s = hr[2];
    const m = new E.Mesh(heroRockGeos[hr[3]], rockMat,
      { castShadow: !LOW, receiveShadow: !LOW, name: 'hero-rock' });
    m.setPosition(x, H(x, z) - s * 0.30, z);
    m.setScale(s * 1.12, s * 0.78, s * 0.98);
    m.setRotationEuler((rnd() - 0.5) * 0.22, rnd() * 6.28, (rnd() - 0.5) * 0.22);
    engine.add(m);
    rockCount++;
  }

  // ---------------- 草（前景に最小限） ----------------
  const grassMat = new E.Material({ color: 0xffffff, vertexColors: true, doubleSided: true, specular: 0,
    custom: mkCustom(S.GRASS, { swayAmp: 0.07 }) });
  const grass = [];
  {
    const attempts = LOW ? 1400 : 3200;
    for (let i = 0; i < attempts; i++) {
      const u = Math.pow(rnd(), 1.7), a = (rnd() - 0.5) * 2.5, r = 3.5 + u * 78;
      const x = Math.sin(a) * r * 0.95, z = 106 - Math.cos(a) * r * 0.78, h = H(x, z);
      if (h < 0.35 || h > 11) continue;
      if (T.slopeAt(x, z, 2) > 0.62) continue;
      const patch = 0.30 + 0.70 * (0.5 + 0.5 * T.fbm(x * 0.11 + 3, z * 0.11, 2));
      if (rnd() > patch) continue;
      const sc = 0.65 + rnd() * 1.05;
      grass.push({ x, y: h - 0.03, z, yaw: rnd() * 6.28, sx: sc, sy: sc * (0.8 + rnd() * 0.65), sz: sc,
        tint: 0.82 + rnd() * 0.45, cell: cellOf(x, z) });
    }
  }
  if (grass.length) {
    const gm = new E.InstancedMesh(grassClump(7101, LOW ? 5 : 8), grassMat,
      { chunkSize: 256, maxDistance: LOW ? 70 : 105, name: 'grass' });
    gm.addLOD(grassClump(7102, 3), 26);
    fillInstances(gm, grass);
    engine.add(gm);
  }

  // ---------------- ライト ----------------
  setProg(0.64, 'ライティング…'); await tick();
  const ambient = new E.AmbientLight(0x050608, 1); engine.add(ambient);
  const sunLight = new E.DirectionalLight(0xffa860, 1.4, {
    direction: [-0.3, -0.1, 0.9], castShadow: !LOW,
    shadow: { mapSize: LOW ? 1024 : ULTRA ? 3072 : 2048, extent: 170, target: [0, 0, 40], bias: 0.0009, normalBias: 0.08 }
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
  window.__landscape = { engine, setTime, view, stats: () => engine.getStats(), terrainVerts: NX * NZ, tier, treeCount, rockCount, grassCount: grass.length, simT: () => simT };
  window.__ready = true;
})().catch(e => { console.error(e); const l = document.getElementById('loading'); if (l) l.style.display = 'none'; const er = document.getElementById('err'); er.style.display = 'flex'; document.getElementById('errd').textContent = String(e && e.message || e); window.__error = String(e && e.stack || e); });
