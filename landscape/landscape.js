/* landscape.js — 夕方の山岳湖。MASSIVE ENGINE（massive-engine.js）で描画。外部ライブラリ・CDN・外部画像なし。
   2026-12-30: 木・岩・草の飾りを全部消し、地形だけを主役にした。浮いた描画予算は
   地形メッシュの密度と、凹凸の陰（AO）・夕日の山影のベイクへ回した。 */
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
    common: '', fcommon: S.FCOMMON + (def.fcommon || ''), vertex: def.vertex, fragment: def.fragment,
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

  // ---------------- ライト ----------------
  setProg(0.62, 'ライティング…'); await tick();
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
  window.__landscape = { engine, setTime, view, stats: () => engine.getStats(), terrainVerts: NX * NZ, tier, simT: () => simT };
  window.__ready = true;
})().catch(e => { console.error(e); const l = document.getElementById('loading'); if (l) l.style.display = 'none'; const er = document.getElementById('err'); er.style.display = 'flex'; document.getElementById('errd').textContent = String(e && e.message || e); window.__error = String(e && e.stack || e); });
