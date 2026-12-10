(() => {
'use strict';
const ME = MassiveEngine, $ = id => document.getElementById(id);
const Q = new URLSearchParams(location.search), VIDEO = Q.has('video'), OGP = Q.has('ogp');
const TOUCH = matchMedia('(pointer:coarse)').matches || 'ontouchstart' in window;
document.body.classList.toggle('video', VIDEO); document.body.classList.toggle('ogp', OGP); document.body.classList.toggle('touch', TOUCH && !VIDEO && !OGP);
if (!ME.isSupported()) { $('load').style.display = 'none'; $('err').style.display = 'flex'; return; }

/* ---------- engine ---------- */
const canvas = $('c');
const eng = ME.create({ canvas, controls: false, defaultLights: false, background: 0xd6e8f4, quality: TOUCH ? 'low' : 'high', shadows: !TOUCH, adaptiveQuality: Q.get('aq') === '0' ? false : { targetFps: TOUCH ? 30 : 60, minScale: .55 }, maxPixelRatio: TOUCH ? 1.5 : 2, onError: e => console.error(e) });
eng.add(new ME.AmbientLight(0xcfe5f6, .46));
eng.add(new ME.DirectionalLight(0xfff3e2, .66, { direction: [-.35, -1, -.25], castShadow: !TOUCH, shadow: { extent: 80, mapSize: 2048, bias: 8e-4 } }));
eng.add(new ME.DirectionalLight(0xa6d6ff, .34, { direction: [.5, -.4, .6] }));
eng.camera.fov = TOUCH ? 74 : 70;
new ME.FogSystem({ color: [.86, .93, .98], density: .0022, near: 40, far: 560, heightFalloff: .006 }).apply(eng.scene);
const sky = new ME.SkySystem(eng.scene, { topColor: [.68, .84, .97], horizonColor: [.93, .97, 1] }); try { sky.setTime(12); } catch (e) {}


/* ---------- ポスト処理：ブルーム風のにじみと軽いトーン調整（カスタムシェーダ） ---------- */
try {
  const taps = TOUCH ? 6 : 14;
  eng.postProcessing.registerShader('cleancore', `
    vec2 px = 1.0 / uResolution; vec3 acc = vec3(0.0);
    for (int i = 0; i < ${taps}; i++) { float a = float(i) * 2.39996, r = sqrt((float(i) + .5) / ${taps}.0) * 9.0;
      vec3 s = texture(uSource, uv + vec2(cos(a), sin(a)) * r * px * 2.2).rgb; acc += max(s - vec3(.88), vec3(0.0)); }
    acc /= ${taps}.0; color.rgb += acc * vec3(.85, 1.0, 1.12) * 1.0;
    color.rgb = color.rgb / (1.0 + max(color.rgb - .86, 0.0) * .55);
    color.rgb = mix(color.rgb, color.rgb * color.rgb * (3.0 - 2.0 * color.rgb), .22);
    float vg = smoothstep(1.15, .35, length(uv - .5) * 1.25); color.rgb *= mix(.9, 1.0, vg);`, {});
} catch (e) { console.warn('post', e); }

/* ---------- materials & helpers ---------- */
const mc = {}; const M = (k, o) => mc[k] || (mc[k] = new ME.Material(o));
const WHITE = M('w', { color: 0xdfe9ef, specular: .35, shininess: 70 }), SOFT = M('s', { color: 0xdbe7ee, specular: .35, shininess: 40 }),
  BLUE = M('b', { color: 0xa9d3ec, specular: .5, shininess: 60 }), GLASS = M('g', { color: 0xbfe8ff, opacity: .22, specular: .9, shininess: 120, doubleSided: true }),
  WATER = M('wa', { color: 0x4fb0e0, opacity: .62, specular: .95, shininess: 140, emissive: 0x0a3550 }), GREEN = M('gr', { color: 0x5fae6a, specular: .1 }), GREEN2 = M('gr2', { color: 0x86c98a }),
  GLOW = M('gl', { color: 0x9be6ff, emissive: 0x66ccff, unlit: true }), FALL = M('f', { color: 0xdff4ff, opacity: .45, emissive: 0x88c8ee, doubleSided: true });
const GEO = { box: ME.Geometry.box(1, 1, 1), cyl: ME.Geometry.cylinder(.5, .5, 1, 28), cyl8: ME.Geometry.cylinder(.5, .5, 1, 10), tube: ME.Geometry.cylinder(.5, .5, 1, 36, false), sph: ME.Geometry.sphere(.5, 24, 16), cone: ME.Geometry.cylinder(.05, .5, 1, 8), tor: ME.Geometry.torus(1, .06, 10, 48), torT: ME.Geometry.torus(1, .1, 8, 40) };
const solids = [], ramps = [], gates = [], anims = [];
let cur = null; // current group
const rnd = (s => () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)(7);
function mesh(g, m, x, y, z, sx, sy, sz, o = {}) {
  const me = new ME.Mesh(GEO[g], m, { castShadow: o.sh !== false && m.opacity == null, receiveShadow: true });
  me.setPosition(x, y, z); me.setScale(sx, sy, sz); if (o.rot) me.setRotationEuler(...o.rot); (o.parent || cur).add(me); return me;
}
// box with centre (x,z), base y, size; optional collision
function B(x, y0, z, w, h, d, m = WHITE, col = true) { const me = mesh('box', m, x, y0 + h / 2, z, w, h, d); if (col) solids.push({ x0: x - w / 2, x1: x + w / 2, z0: z - d / 2, z1: z + d / 2, y0, y1: y0 + h, on: true }); return me; }
function C(x, y0, z, r, h, m = WHITE, col = true, g = 'cyl') { const me = mesh(g, m, x, y0 + h / 2, z, r * 2, h, r * 2); if (col) solids.push({ cx: x, cz: z, r, y0, y1: y0 + h, on: true }); return me; }
function R(x0, z0, x1, z1, ya, yb, axis, m = WHITE) { // walkable ramp, ya at low end
  ramps.push({ x0: Math.min(x0, x1), x1: Math.max(x0, x1), z0: Math.min(z0, z1), z1: Math.max(z0, z1), ya, yb, axis, fx: x1 < x0, fz: z1 < z0 });
  const w = Math.abs(x1 - x0), d = Math.abs(z1 - z0), me = mesh('box', m, (x0 + x1) / 2, (ya + yb) / 2, (z0 + z1) / 2, w, .4, d);
  const L = axis === 'x' ? w : d, a = Math.atan2(yb - ya, L), s = axis === 'x' ? (x1 > x0 ? 1 : -1) : (z1 > z0 ? 1 : -1);
  me.setScale(axis === 'x' ? Math.hypot(L, yb - ya) : w, .4, axis === 'z' ? Math.hypot(L, yb - ya) : d);
  me.setRotationEuler(axis === 'x' ? 0 : -a * s, 0, axis === 'x' ? a * s : 0); return me;
}
function pool(x, z, w, d, y = .06, m = WATER) { const p = mesh('box', m, x, y, z, w, .04, d, { sh: false }); return p; }
function ring(x, y, z, r, rot, speed, m = WHITE, g = 'tor') { const me = mesh(g, m, x, y, z, r, r, r, { rot }); anims.push(t => { me.setRotationEuler(rot[0] + (speed[0] || 0) * t, rot[1] + (speed[1] || 0) * t, rot[2] + (speed[2] || 0) * t); }); return me; }
function gear(x, y, z, r, rot, sp) { const me = mesh('cyl8', WHITE, x, y, z, r * 2, r * .18, r * 2, { rot }); const hub = mesh('cyl', SOFT, x, y, z, r * .6, r * .24, r * .6, { rot }); anims.push(t => { const a = sp * t; me.setRotationEuler(rot[0], a, rot[2]); hub.setRotationEuler(rot[0], a, rot[2]); }); }
function plants(x, z, n, spread, h = 1) { for (let i = 0; i < n; i++) { const px = x + (rnd() - .5) * spread, pz = z + (rnd() - .5) * spread, s = (.5 + rnd() * .9) * h; mesh('cone', rnd() < .5 ? GREEN : GREEN2, px, s * .5, pz, s * .9, s, s * .9, { sh: false }); } }
function planter(x, z, r) { C(x, 0, z, r, .5, WHITE, true); mesh('cyl', M('soil', { color: 0x7d6a56 }), x, .52, z, r * 1.8, .06, r * 1.8, { sh: false }); plants(x, z, 9, r * 1.4, 1.1); }

/* ---------- state / save ---------- */
const SAVE = 'cleancore.v1'; let S = { frags: [], seen: ['hall'], core: false };
try { const j = JSON.parse(localStorage.getItem(SAVE)); if (j && Array.isArray(j.frags)) S = Object.assign(S, j); } catch (e) {}
const save = () => { try { localStorage.setItem(SAVE, JSON.stringify(S)); } catch (e) {} };

/* ---------- districts ---------- */
const frags = [], pads = [], DIST = [];
function frag(id, x, y, z) {
  const g = new ME.Group(); g.setPosition(x, y, z); eng.add(g); const core = new ME.Mesh(GEO.sph, M('fg', { color: 0xbff4ff, emissive: 0x44ddff, unlit: true }), {}); core.setScale(.55, .55, .55); g.add(core);
  const rg = new ME.Mesh(GEO.tor, GLOW, {}); rg.setScale(.55, .55, .55); g.add(rg);
  const f = { id, x, y, z, g, got: S.frags.includes(id), ph: rnd() * 6 }; if (f.got) g.visible = false; frags.push(f);
}
function pad(id, name, x, z, y0 = 0) { C(x, y0, z, 2.2, .12, M('pad', { color: 0xaee6ff, emissive: 0x55bbee }), false); pads.push({ id, name, x, z }); }
function district(id, name, cx, cz, build, far, locked) { const d = { id, name, cx, cz, build, built: false, g: new ME.Group(), locked }; d.g.visible = false; eng.add(d.g); DIST.push(d); if (far) { const fg = new ME.Group(); cur = fg; far(cx, cz); eng.add(fg); } return d; }
const D = {};

// --- 中央ホール（常設）: hall.js / geo.js ---
const HALL = CleanCoreHall.build({ eng, solids, anims, TOUCH, S, VIDEO, OGP });
{
  cur = new ME.Group(); eng.add(cur);
  // 外側の床（ホールの外壁から先）
  const fo = new ME.Mesh(ME.Geometry.ring(48, 76, 96), M('floor', { color: 0xc9dcea, specular: .5, shininess: 90, doubleSided: true }), { receiveShadow: true });
  fo.setPosition(0, 0, 0); fo.setRotationEuler(-Math.PI / 2, 0, 0); cur.add(fo);
  HALL.spots.forEach((p, i) => frag('hall' + i, p[0], p[1], p[2]));
  const pp = HALL.pol(33, 302 * Math.PI / 180, 0); pad('hall', '中央ホール', pp[0], pp[2], HALL.FL);
  // 回廊への入口（北東〜）
  for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; for (let s = 52; s < 214; s += 4) mesh('box', k % 2 ? BLUE : SOFT, Math.cos(a) * s, .06, Math.sin(a) * s, a % (Math.PI / 2) ? 7 : (k % 4 ? 8 : 4), .1, a % (Math.PI / 2) ? 7 : (k % 4 ? 4 : 8), { sh: false }); }
  // 環状路
  for (let i = 0; i < 160; i++) { const a = i / 160 * 6.283, r = 240; mesh('box', SOFT, Math.cos(a) * r, .05, Math.sin(a) * r, 8.5, .1, 8.5, { sh: false, rot: [0, -a, 0] }); }
}
if (Q.has('nomirror')) HALL.mirrorRoot.visible = false; if (Q.has('nowater')) HALL.waterMeshes.forEach(m => m.visible = false);
D.hall = { name: '中央ホール', cx: 0, cz: 0 };

const RAD = 240, N = 8, ang = i => i * Math.PI / 4;
const pos = i => [Math.cos(ang(i)) * RAD, Math.sin(ang(i)) * RAD];
const farTower = (h, m = WHITE) => (x, z) => { C(x, 0, z, 6, h, m, false, 'cyl'); mesh('tor', GLOW, x, h * .8, z, 10, 10, 10, { rot: [1.57, 0, 0], sh: false }); };

// 1 水の回廊
district('water', '水の回廊', ...pos(0), (cx, cz) => {
  for (let i = -3; i <= 3; i++) { if (i === 0) continue; pool(cx, cz + i * 16, 110, 9, .06); B(cx, 0, cz + i * 16 + (i > 0 ? -5 : 5), 110, .5, 1.2, WHITE, true); }
  for (let j = 0; j < 4; j++) { const x = cx - 40 + j * 27; R(x - 3, cz - 4, x - 3, cz - 4, 0, 0, 'x'); }
  for (let j = 0; j < 4; j++) { const x = cx - 38 + j * 25; for (const s of [-1, 1]) { const zs = cz + s * 16; B(x, 0, zs, 7, .15, 11, M('br', { color: 0xf8fcff }), false); } }
  for (let j = 0; j < 5; j++) { const x = cx - 44 + j * 22; B(x, 0, cz - 56, 3, 22, 3, WHITE, true); mesh('box', FALL, x, 12, cz - 52, 2.2, 20, .3, { sh: false }); pool(x, cz - 48, 5, 6, .07); }
  for (let j = 0; j < 4; j++) mesh('tor', GLASS, cx - 33 + j * 22, 3, cz, 8, 7, 8, { rot: [0, 1.57, 0], sh: false });
  planter(cx - 50, cz + 40, 2); planter(cx + 46, cz - 30, 2.2);
  frag('w0', cx - 30, 1.6, cz + 16); frag('w1', cx + 10, 1.6, cz - 18); frag('w2', cx + 40, 1.6, cz + 30);
  pad('water', '水の回廊', cx, cz + 2);
}, farTower(46));

// 2 ガラス庭園
district('garden', 'ガラス庭園', ...pos(1), (cx, cz) => {
  for (let i = 0; i < 5; i++) { const x = cx - 40 + i * 20, z = cz + (i % 2 ? 18 : -18); C(x, 0, z, 6, .6, WHITE, true); pool(x, z, 9, 9, .62, WATER); plants(x, z, 10, 12, 1.4); }
  for (let i = 0; i < 6; i++) { const x = cx - 50 + i * 20; for (const s of [-1, 1]) { B(x, 0, cz + s * 34, .8, 8, .8); } mesh('box', WHITE, x, 8.2, cz, .8, .5, 70, { sh: false }); }
  mesh('sph', M('gd', { color: 0xcdeeff, opacity: .12, doubleSided: true }), cx, 0, cz - 40, 56, 60, 56, { sh: false });
  for (let i = 0; i < 14; i++) plants(cx - 50 + rnd() * 100, cz - 50 + rnd() * 100, 4, 6, 1.8);
  for (let i = 0; i < 4; i++) mesh('tor', WHITE, cx - 30 + i * 20, 5, cz + 44, 6, 6, 6, { rot: [0, 0, 0], sh: false });
  frag('g0', cx - 20, 1.6, cz - 18); frag('g1', cx + 20, 1.6, cz + 18); frag('g2', cx, 1.6, cz - 52);
  pad('garden', 'ガラス庭園', cx, cz);
}, farTower(30, BLUE));

// 3 機械地区
district('machine', '機械地区', ...pos(2), (cx, cz) => {
  for (let i = 0; i < 6; i++) { const x = cx - 40 + i * 16; gear(x, 7 + (i % 3) * 3, cz - 26, 3 + (i % 3) * 1.2, [1.57, 0, 0], (i % 2 ? -1 : 1) * (.7 - i * .06)); }
  ring(cx, 12, cz + 18, 12, [0, 0, 0], [0, .15, 0]); ring(cx, 12, cz + 18, 9, [1.57, 0, 0], [.2, 0, .3]); ring(cx, 12, cz + 18, 6, [.6, .6, 0], [0, .3, .2], GLOW);
  C(cx, 0, cz + 18, 2, 6, WHITE, true);
  for (let i = 0; i < 4; i++) mesh('tube', M('tb', { color: 0xc8eaff, opacity: .35, emissive: 0x4ab0e0, doubleSided: true }), cx - 24 + i * 16, 4, cz + 2, 1.4, 70, 1.4, { rot: [1.57, 0, 0], sh: false });
  const lift = mesh('box', SOFT, cx + 40, 0, cz + 10, 9, .5, 9); const sl = { x0: cx + 35.5, x1: cx + 44.5, z0: cz + 5.5, z1: cz + 14.5, y0: -.3, y1: .3, on: true }; solids.push(sl);
  B(cx + 40, 0, cz + 22, 12, 14, 8, WHITE, true); B(cx + 40, 14, cz + 10, 12, .6, 24, SOFT, true);
  anims.push(t => { const y = 7.2 + Math.sin(t * .4) * 7; lift.setPosition(cx + 40, y, cz + 10); sl.y0 = y - .3; sl.y1 = y + .3; });
  frag('m0', cx - 30, 1.6, cz - 8); frag('m1', cx + 40, 15.6, cz + 12); frag('m2', cx, 14, cz + 28);
  pad('machine', '機械地区', cx - 8, cz);
}, (x, z) => { ring(x, 36, z, 22, [1.57, 0, 0], [0, 0, .1]); C(x, 0, z, 5, 36, WHITE, false); });

// 4 展望ブリッジ
district('bridge', '展望ブリッジ', ...pos(3), (cx, cz) => {
  R(cx - 60, cz - 4, cx - 22, cz + 4, 0, 16, 'x'); B(cx - 22 + 40, 15.4, cz, 80, .6, 8, WHITE, true);
  for (let i = 0; i < 8; i++) { const x = cx - 18 + i * 10; C(x, 0, cz, .8, 15.4, WHITE, false); mesh('box', GLASS, x, 16.9, cz - 3.9, 10, 1.6, .15, { sh: false }); mesh('box', GLASS, x, 16.9, cz + 3.9, 10, 1.6, .15, { sh: false }); }
  B(cx + 70, 15.4, cz, 22, .6, 22, SOFT, true); ring(cx + 70, 22, cz, 8, [1.57, 0, 0], [0, 0, .2]);
  frag('b0', cx - 40, 8.5, cz); frag('b1', cx + 40, 17, cz); frag('b2', cx + 70, 17, cz + 6);
  pad('bridge', '展望ブリッジ', cx - 35, cz + 10);
}, farTower(20, SOFT));

// 5 静水区（核起動で開放）
district('still', '静水区', ...pos(4), (cx, cz) => {
  pool(cx, cz, 130, 130, .08);
  for (let i = 0; i < 6; i++) { const a = i * 1.05, x = cx + Math.cos(a) * 32, z = cz + Math.sin(a) * 32; C(x, 0, z, 7, .5, WHITE, true); planter(x, z + 0, 2.2); }
  for (let i = 0; i < 6; i++) { const a = i * 1.05, b = (i + 1) * 1.05; const x0 = cx + Math.cos(a) * 32, z0 = cz + Math.sin(a) * 32, x1 = cx + Math.cos(b) * 32, z1 = cz + Math.sin(b) * 32; for (let k = 1; k < 8; k++) B(x0 + (x1 - x0) * k / 8, 0, z0 + (z1 - z0) * k / 8, 3.2, .3, 3.2, SOFT, false); }
  C(cx, 0, cz, 10, .6, WHITE, true); ring(cx, 8, cz, 6, [1.57, 0, 0], [0, 0, .2], GLOW);
  frag('s0', cx + 32, 1.6, cz); frag('s1', cx - 16, 1.6, cz + 28); frag('s2', cx, 9, cz);
  pad('still', '静水区', cx + 14, cz + 6);
}, (x, z) => { for (let i = 0; i < 4; i++) { C(x - 40 + i * 28, 0, z, 6, 12 + i * 6, WHITE, false); } }, true);

// 6 白塔区（核起動で開放）
district('tower', '白塔区', ...pos(5), (cx, cz) => {
  const sp = [[0, 0, 5, 70], [-34, 22, 4, 48], [30, -26, 3.6, 40], [28, 34, 3, 34]];
  for (const [x, z, r, h] of sp) { C(cx + x, 0, cz + z, r, h, WHITE, true); mesh('cyl', SOFT, cx + x, h * .7, cz + z, r * 2.6, .5, r * 2.6); }
  for (let i = 0; i < 60; i++) { const a = i * .33, rr = 9, y = i * .55 + .5; B(cx + Math.cos(a) * rr, y - .5, cz + Math.sin(a) * rr, 5, .5, 3.6, WHITE, true).setRotationEuler(0, -a, 0); solids[solids.length - 1].x0 = cx + Math.cos(a) * rr - 2.5; solids[solids.length - 1].x1 = cx + Math.cos(a) * rr + 2.5; solids[solids.length - 1].z0 = cz + Math.sin(a) * rr - 2.5; solids[solids.length - 1].z1 = cz + Math.sin(a) * rr + 2.5; }
  C(cx, 33, cz, 14, .8, WHITE, true); planter(cx - 8, cz + 4, 2.4); planter(cx + 8, cz - 4, 2.4);
  frag('t0', cx + 12, 1.6, cz - 14); frag('t1', cx - 34, 1.6, cz + 22 + 8); frag('t2', cx, 35, cz);
  pad('tower', '白塔区', cx + 22, cz + 4);
}, (x, z) => { C(x, 0, z, 5, 70, WHITE, false); }, true);

// 7 地下水脈
district('aquifer', '地下水脈', ...pos(6), (cx, cz) => {
  mesh('box', M('roof', { color: 0xeaf4fa, specular: .3 }), cx, 14, cz, 130, 1.2, 130);
  for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) if ((i + j) % 2 === 0) C(cx - 48 + i * 24, 0, cz - 48 + j * 24, 1.6, 14, WHITE, true);
  pool(cx, cz, 70, 50, .06); for (let i = 0; i < 6; i++) mesh('tube', M('tb2', { color: 0xc8eaff, opacity: .35, emissive: 0x3aa0dc, doubleSided: true }), cx - 50 + i * 20, 11, cz + (i % 2 ? 20 : -20), 1.2, 38, 1.2, { rot: [1.57, 0, 0], sh: false });
  for (let i = 0; i < 20; i++) mesh('box', GLOW, cx - 60 + i * 6.3, 13.3, cz + Math.sin(i) * 20, 3, .2, .6, { sh: false });
  frag('a0', cx - 40, 1.6, cz - 40); frag('a1', cx + 22, 1.6, cz + 36); frag('a2', cx, 1.6, cz);
  pad('aquifer', '地下水脈', cx + 40, cz - 36);
}, (x, z) => { mesh('box', SOFT, x, 7, z, 130, 14, 130, { sh: false }); }, true);

// 8 外縁テラス
district('terrace', '外縁テラス', ...pos(7), (cx, cz) => {
  B(cx, 0, cz, 60, .6, 60, WHITE, true); B(cx + 60, 0, cz, 60, .5, 20, SOFT, true);
  for (let i = -5; i <= 5; i++) { mesh('box', GLASS, cx + 29.5 + 60, 1.2, cz + i * 2, .1, 2.4, 2, { sh: false }); }
  for (let i = 0; i < 26; i++) { const a = i * .24, r = 150 + rnd() * 120; C(cx + 90 + Math.cos(a) * r * .8, -4, cz + Math.sin(a) * r, 5 + rnd() * 8, 40 + rnd() * 160, i % 2 ? WHITE : SOFT, false); }
  for (let i = 0; i < 3; i++) ring(cx + 140 + i * 40, 60 + i * 14, cz - 40 + i * 30, 24 + i * 6, [1.57, .2 * i, 0], [0, 0, .05 * (i + 1)], WHITE, 'torT');
  frag('e0', cx + 10, 1.6, cz - 10); frag('e1', cx + 80, 1.6, cz); frag('e2', cx - 14, 1.6, cz + 20);
  pad('terrace', '外縁テラス', cx - 18, cz - 18);
}, (x, z) => { for (let i = 0; i < 5; i++) C(x + 30 + i * 24, -4, z + (i % 2 ? 40 : -40), 6, 80 + i * 24, WHITE, false); }, true);

// 核起動で開く入口（静水区・白塔区・地下水脈・外縁テラスの手前）
for (const d of DIST) if (d.locked) { const i = DIST.indexOf(d), a = ang(i), x = Math.cos(a) * 160, z = Math.sin(a) * 160, g = new ME.Group(); eng.add(g); cur = g;
  const wall = mesh('box', M('gate', { color: 0xaee0ff, opacity: .42, emissive: 0x3a9ad8, doubleSided: true }), x, 5, z, 3, 10, 22, { sh: false, rot: [0, -a, 0] });
  const sol = { x0: x - 14, x1: x + 14, z0: z - 14, z1: z + 14, y0: 0, y1: 10, on: true }; solids.push(sol); gates.push({ d, wall, sol }); }

/* ---------- player ---------- */
const P = { x: 0, y: 0, z: 21.8, vy: 0, yaw: 0, pitch: .15, on: true }; if (Q.has('x')) { P.x = +Q.get('x'); P.z = +Q.get('z') || 0; if (Q.has('yaw')) P.yaw = +Q.get('yaw'); if (Q.has('pitch')) P.pitch = +Q.get('pitch'); } P.y = HALL.floorH(P.x, P.z);
const keys = new Set(), mv = { x: 0, y: 0 }; let look = { dx: 0, dy: 0 };
const groundAt = (x, z, fy) => { let g = HALL.floorH(x, z); for (const s of solids) { if (!s.on) continue; const top = s.y1, inx = s.r != null ? (x - s.cx) ** 2 + (z - s.cz) ** 2 < s.r * s.r : x > s.x0 && x < s.x1 && z > s.z0 && z < s.z1; if (inx && top <= fy + .6 && top > g) g = top; }
  for (const r of ramps) if (x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1) { let t = r.axis === 'x' ? (x - r.x0) / (r.x1 - r.x0 || 1) : (z - r.z0) / (r.z1 - r.z0 || 1); if (r.axis === 'x' && r.fx) t = 1 - t; if (r.axis === 'z' && r.fz) t = 1 - t; const h = r.ya + (r.yb - r.ya) * t; if (h <= fy + .7 && h > g) g = h; } return g; };
function collide() { for (const s of solids) { if (!s.on || P.y + 1.6 <= s.y0 || P.y >= s.y1 - .6) continue; const R0 = .42;
  if (s.r != null) { const dx = P.x - s.cx, dz = P.z - s.cz, d = Math.hypot(dx, dz), m = s.r + R0; if (d < m) { const k = m / (d || 1e-6); P.x = s.cx + dx * k; P.z = s.cz + (d ? dz * k : m); } }
  else if (P.x > s.x0 - R0 && P.x < s.x1 + R0 && P.z > s.z0 - R0 && P.z < s.z1 + R0) { const a = P.x - (s.x0 - R0), b = s.x1 + R0 - P.x, c = P.z - (s.z0 - R0), d = s.z1 + R0 - P.z, m = Math.min(a, b, c, d); if (m === a) P.x = s.x0 - R0; else if (m === b) P.x = s.x1 + R0; else if (m === c) P.z = s.z0 - R0; else P.z = s.z1 + R0; } } }

/* ---------- input ---------- */
addEventListener('keydown', e => { keys.add(e.code); if (e.code === 'KeyT') teleport(); if (['Space', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault(); });
addEventListener('keyup', e => keys.delete(e.code)); addEventListener('blur', () => keys.clear());
let drag = null, lockd = false;
canvas.addEventListener('pointerdown', e => { if (e.pointerType === 'touch') { if (e.clientX < innerWidth * .45) return; } else if (!lockd && !VIDEO && !OGP) { try { canvas.requestPointerLock && canvas.requestPointerLock(); } catch (er) {} } drag = { id: e.pointerId, x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); initAudio(); });
canvas.addEventListener('pointermove', e => { if (lockd) { look.dx += e.movementX; look.dy += e.movementY; } else if (drag && drag.id === e.pointerId) { look.dx += e.clientX - drag.x; look.dy += e.clientY - drag.y; drag.x = e.clientX; drag.y = e.clientY; } });
canvas.addEventListener('pointerup', () => drag = null); document.addEventListener('pointerlockchange', () => lockd = document.pointerLockElement === canvas);
const stick = $('stick'), knob = stick.firstElementChild; let sid = null;
stick.addEventListener('pointerdown', e => { sid = e.pointerId; stick.setPointerCapture(sid); initAudio(); upd(e); }); stick.addEventListener('pointermove', e => { if (e.pointerId === sid) upd(e); });
const end = () => { sid = null; mv.x = mv.y = 0; knob.style.transform = ''; }; stick.addEventListener('pointerup', end); stick.addEventListener('pointercancel', end);
function upd(e) { const r = stick.getBoundingClientRect(); let x = (e.clientX - r.left - 55) / 45, y = (e.clientY - r.top - 55) / 45; const l = Math.hypot(x, y); if (l > 1) { x /= l; y /= l; } mv.x = x; mv.y = y; knob.style.transform = `translate(${x * 30}px,${y * 30}px)`; }

/* ---------- audio（WebAudio直接。実機未確認）---------- */
let ac = null, hum = null, humG = null;
function initAudio() { if (ac || VIDEO || OGP) return; try { ac = new (window.AudioContext || window.webkitAudioContext)(); hum = ac.createOscillator(); humG = ac.createGain(); hum.type = 'sine'; hum.frequency.value = 520; humG.gain.value = 0; hum.connect(humG).connect(ac.destination); hum.start(); } catch (e) { ac = null; } }
function chime(f = 880) { if (!ac) return; const o = ac.createOscillator(), g = ac.createGain(); o.frequency.value = f; o.type = 'sine'; g.gain.setValueAtTime(.12, ac.currentTime); g.gain.exponentialRampToValueAtTime(.001, ac.currentTime + 1.2); o.connect(g).connect(ac.destination); o.start(); o.stop(ac.currentTime + 1.2); }

/* ---------- logic ---------- */
let msgT = 0; const say = (t, ms = 3200) => { const m = $('msg'); m.textContent = t; m.style.opacity = 1; clearTimeout(msgT); msgT = setTimeout(() => m.style.opacity = 0, ms); };
const TOTAL = frags.length;
function openCore(announce) { S.core = true; for (const g of gates) { g.wall.visible = false; g.sol.on = false; } HALL.setCore && HALL.setCore(true); if (announce) { say('中央コア起動 — 外周の入口が開いた', 5000); chime(660); setTimeout(() => chime(990), 250); } save(); }
if (S.core) openCore(false);
function teleport() { const here = pads.find(p => Math.hypot(P.x - p.x, P.z - p.z) < 7); if (!here) return say('転送装置の近くで T を押す', 1800); const list = pads.filter(p => S.seen.includes(p.id)); if (list.length < 2) return say('他の地区に到達すると転送できる', 2200); const nx = list[(list.findIndex(p => p.id === here.id) + 1) % list.length]; P.x = nx.x + 3; P.z = nx.z; P.y = HALL.floorH(P.x, P.z); P.vy = 0; say('転送 → ' + nx.name, 2000); }
function nearDistrict() { let b = null, bd = 1e9; for (const d of DIST) { const dd = Math.hypot(P.x - d.cx, P.z - d.cz); if (dd < bd) { bd = dd; b = d; } } const hd = Math.hypot(P.x, P.z); if (hd < 60) return { id: 'hall', name: '中央ホール' }; return bd < 105 ? b : { id: 'path', name: '連絡路' }; }
function stream() { for (const d of DIST) { const dd = Math.hypot(P.x - d.cx, P.z - d.cz); if (!d.built && dd < 230) { cur = d.g; d.build(d.cx, d.cz); d.built = true; } d.g.visible = d.built && dd < 300; } }

/* ---------- camera / video / ogp ---------- */
const VP = [[0, 2.6, 30, 0, 11, 0], [-20, 3.2, 22, 4, 11, -4], [-30, 8, -4, 0, 11, 4], [-6, 3, -28, 0, 12, 6], [24, 4, 6, -4, 11, -2], [8, 2.4, 33, 0, 10, 0]];
function videoCam(t) { const n = VP.length, u = (t % 12) / 12 * n, i = Math.floor(u) % n, k = u - Math.floor(u), s = k * k * (3 - 2 * k), a = VP[i], b = VP[(i + 1) % n]; return a.map((v, j) => v + (b[j] - v) * s); }
let t0 = performance.now() / 1000, last = t0, tm = 0, fpsAcc = 0, fpsN = 0, hudT = 0;
function frame() {
  const now = performance.now() / 1000, dt = Math.min(.05, now - last); last = now; tm += dt; for (const a of anims) a(tm, dt); HALL.update(tm, dt, eng.camera);
  if (VIDEO) { const c = videoCam(tm); eng.camera.setPosition(c[0], c[1], c[2]); eng.camera.lookAt(c[3], c[4], c[5]); try { sky.update(eng.camera); } catch (e) {} stream(); return; }
  if (OGP) { eng.camera.setPosition(2, 2.6, 29); eng.camera.lookAt(0, 10.5, 0); try { sky.update(eng.camera); } catch (e) {} return; }
  P.yaw -= look.dx * .0042; P.pitch = Math.max(-1.3, Math.min(1.3, P.pitch - look.dy * .0042)); look.dx = look.dy = 0;
  let fx = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0) + mv.x, fy = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) - mv.y;
  const l = Math.hypot(fx, fy); if (l > 1) { fx /= l; fy /= l; }
  const sp = (keys.has('ShiftLeft') || keys.has('ShiftRight') || Math.hypot(mv.x, mv.y) > .9 ? 10 : 6) * (P.on ? 1 : .8), sy = Math.sin(P.yaw), cy = Math.cos(P.yaw);
  P.x += (-sy * fy + cy * fx) * sp * dt; P.z += (-cy * fy - sy * fx) * sp * dt;
  const rr = Math.hypot(P.x, P.z); if (rr > 335) { P.x *= 335 / rr; P.z *= 335 / rr; }
  collide();
  if (keys.has('Space') && P.on) { P.vy = 7.5; P.on = false; }
  P.vy -= 24 * dt; P.y += P.vy * dt; const g = groundAt(P.x, P.z, P.y); if (P.y <= g) { P.y = g; P.vy = 0; P.on = true; } else if (P.y - g > .08) P.on = false;
  stream();
  let nd = 1e9; for (const f of frags) { if (f.got) continue; f.g.setPosition(f.x, f.y + Math.sin(tm * 1.6 + f.ph) * .25, f.z); f.g.setRotationEuler(tm, tm * 1.3, 0); const d = Math.hypot(P.x - f.x, P.z - f.z, P.y + 1.2 - f.y); nd = Math.min(nd, d);
    if (d < 1.9) { f.got = true; f.g.visible = false; S.frags.push(f.id); chime(); const n = S.frags.length; say(`コア断片 ${n} / ${TOTAL}`, 1800); if (!S.core && S.frags.filter(i => i.startsWith('hall')).length >= 5) openCore(true); save(); } }
  if (humG) humG.gain.value = nd < 60 ? Math.min(.05, (60 - nd) / 1200) : 0; if (hum) hum.frequency.value = 400 + Math.max(0, 40 - nd) * 12;
  const cam = eng.camera, ch = P.y + 1.65 + (+Q.get('cy') || 0); cam.setPosition(P.x, ch, P.z); const cp = Math.cos(P.pitch); cam.lookAt(P.x - Math.sin(P.yaw) * cp, ch + Math.sin(P.pitch), P.z - Math.cos(P.yaw) * cp);
  try { sky.update(cam); } catch (e) {}
  const nr = nearDistrict(); if (nr.id !== 'path' && !S.seen.includes(nr.id)) { S.seen.push(nr.id); say(nr.name + ' に到達', 2600); save(); }
  if ((hudT += dt) > .25) { hudT = 0; const hp = pads.find(p => Math.hypot(P.x - p.x, P.z - p.z) < 7);
    $('hud').innerHTML = `<b>${nr.name}</b><br>コア断片 ${S.frags.length} / ${TOTAL}${S.core ? '　中央コア起動中' : ''}　発見 ${S.seen.length} / 9${hp ? '<br>T：転送' : ''}`; }
}
eng.on('update', frame);
if (OGP) { eng.setOptions && eng.setOptions({ maxPixelRatio: 1 }); }
for (const d of DIST) if (!d.locked && Math.hypot(P.x - d.cx, P.z - d.cz) > 1e5) {}
stream(); window.__cc = { P, S, frags, DIST, eng, HALL, solids, stats: () => eng.getStats() };
setTimeout(() => $('load').style.display = 'none', 400);
addEventListener('pagehide', () => { try { eng.dispose(); } catch (e) {} });
})();
