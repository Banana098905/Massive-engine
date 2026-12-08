(() => {
'use strict';
const ME = window.MassiveEngine;
if (!ME) throw new Error('MassiveEngine global is missing');
window.__massiveLiquidBootStarted = true;

const $ = id => document.getElementById(id);
const stage = $('stage');
const loading = $('loading');
const errorBox = $('error');
const backendBadge = $('backend-badge');
const fpsLabel = $('fps');
const statusText = $('status-text');
const hint = $('hint');
const loadingDetail = $('loading-detail');

const POOL = { radius: 6.2, width: 12.4, depth: 12.4, cols: 88, rows: 88 };
const CELL_X = POOL.width / POOL.cols;
const CELL_Z = POOL.depth / POOL.rows;
const VERTS_X = POOL.cols + 1;
const VERTS_Z = POOL.rows + 1;

let engine = null;
let canvas = null;
let mode = 'liquid';
let dropletsEnabled = true;
let strength = 1;
let liquidGeometry = null;
let current = new Float32Array(VERTS_X * VERTS_Z);
let previous = new Float32Array(VERTS_X * VERTS_Z);
let next = new Float32Array(VERTS_X * VERTS_Z);
let floaters = [];
let particles = [];
let particleMesh = null;
let liquidGroup = null;
let liquidVertices = [];
let dropletMesh = null;
let droplets = [];
let liquidBobY = 0;
let accumulator = 0;
let elapsed = 0;
let ready = false;
let pointerDown = false;
let lastPointerPoint = null;
let controlConsole = null;
let leverPivot = null;
let leverAngle = 0.58;
let leverTarget = 0.58;
let powerEnabled = true;
let edgeMaterial = null;
let powerLightMaterial = null;
let liveLightMaterial = null;
let knobGroup = null;
let activeControl = null;
const controlButtons = {};
let lastHoverAt = 0;
let geometryTimer = 0;

function setStatus(text) { statusText.textContent = text; if (!ready && loadingDetail) loadingDetail.textContent = text; }
function showError(error) {
  loading.hidden = true;
  errorBox.hidden = false;
  errorBox.textContent = '起動できませんでした。WebGPUまたはWebGL2に対応したブラウザで開いてください。詳細: ' + (error && error.message ? error.message : String(error));
}

window.addEventListener('error', event => { if (!ready) showError(event.error || event.message); });
window.addEventListener('unhandledrejection', event => { if (!ready) showError(event.reason); });

function createLiquidGeometry() {
  const rings = 46;
  const sectors = 128;
  const positions = [];
  const normals = [];
  const colors = [];
  const uvs = [];
  const indices = [];
  liquidVertices = [];

  for (const side of [1, -1]) {
    const base = positions.length / 3;
    for (let ring = 0; ring <= rings; ring++) {
      const radius = POOL.radius * ring / rings;
      for (let sector = 0; sector <= sectors; sector++) {
        const angle = sector / sectors * Math.PI * 2;
        const x = Math.cos(angle) * radius;
        const z = Math.sin(angle) * radius;
        positions.push(x, 0, z);
        normals.push(0, side, 0);
        colors.push(0.03, 0.42, 0.72);
        uvs.push(x / POOL.width + 0.5, z / POOL.depth + 0.5);
        liquidVertices.push({ x, z, radius, side });
      }
    }
    const stride = sectors + 1;
    for (let ring = 0; ring < rings; ring++) {
      for (let sector = 0; sector < sectors; sector++) {
        const a = base + ring * stride + sector;
        const b = a + 1;
        const c = a + stride;
        const d = c + 1;
        if (side > 0) indices.push(a, c, b, b, c, d);
        else indices.push(a, b, c, b, d, c);
      }
    }
  }
  return new ME.Geometry({ name: 'floating-liquid', positions, normals, colors, uvs, indices });
}

function surfaceHeight(x, z) {
  const r2 = (x * x + z * z) / (POOL.radius * POOL.radius);
  if (r2 > 1) return liquidBobY;
  return liquidBobY + heightAt(x, z) + 0.3 * (1 - r2);
}

function heightAt(x, z) {
  if (x * x + z * z > POOL.radius * POOL.radius) return 0;
  const gx = Math.max(0, Math.min(POOL.cols, (x / POOL.width + 0.5) * POOL.cols));
  const gz = Math.max(0, Math.min(POOL.rows, (z / POOL.depth + 0.5) * POOL.rows));
  const x0 = Math.floor(gx), z0 = Math.floor(gz);
  const x1 = Math.min(POOL.cols, x0 + 1), z1 = Math.min(POOL.rows, z0 + 1);
  const tx = gx - x0, tz = gz - z0;
  const a = current[z0 * VERTS_X + x0], b = current[z0 * VERTS_X + x1];
  const c = current[z1 * VERTS_X + x0], d = current[z1 * VERTS_X + x1];
  return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
}

function disturb(x, z, radius = 0.55, amount = -0.16) {
  if (x * x + z * z > POOL.radius * POOL.radius) return;
  const cx = (x / POOL.width + 0.5) * POOL.cols;
  const cz = (z / POOL.depth + 0.5) * POOL.rows;
  const rx = Math.max(1, radius / CELL_X), rz = Math.max(1, radius / CELL_Z);
  const x0 = Math.max(1, Math.floor(cx - rx)), x1 = Math.min(POOL.cols - 1, Math.ceil(cx + rx));
  const z0 = Math.max(1, Math.floor(cz - rz)), z1 = Math.min(POOL.rows - 1, Math.ceil(cz + rz));
  for (let iz = z0; iz <= z1; iz++) {
    for (let ix = x0; ix <= x1; ix++) {
      const dx = (ix - cx) / rx, dz = (iz - cz) / rz;
      const d2 = dx * dx + dz * dz;
      const wx = (ix / POOL.cols - 0.5) * POOL.width;
      const wz = (iz / POOL.rows - 0.5) * POOL.depth;
      if (d2 < 1 && wx * wx + wz * wz < POOL.radius * POOL.radius) current[iz * VERTS_X + ix] += amount * Math.cos(d2 * Math.PI * 0.5) ** 2;
    }
  }
}

function stepLiquid() {
  const damping = powerEnabled ? 0.986 : 0.94;
  for (let z = 1; z < POOL.rows; z++) {
    const row = z * VERTS_X;
    for (let x = 1; x < POOL.cols; x++) {
      const i = row + x;
      const wx = (x / POOL.cols - 0.5) * POOL.width;
      const wz = (z / POOL.rows - 0.5) * POOL.depth;
      if (wx * wx + wz * wz >= POOL.radius * POOL.radius * 0.985) continue;
      next[i] = ((current[i - 1] + current[i + 1] + current[i - VERTS_X] + current[i + VERTS_X]) * 0.5 - previous[i]) * damping;
    }
  }
  const old = previous;
  previous = current;
  current = next;
  next = old;
  next.fill(0);
}

function updateLiquidGeometry() {
  const p = liquidGeometry.positions;
  const n = liquidGeometry.normals;
  const c = liquidGeometry.colors;
  for (let i = 0; i < liquidVertices.length; i++) {
    const v = liquidVertices[i];
    const r2 = (v.radius * v.radius) / (POOL.radius * POOL.radius);
    const wave = heightAt(v.x, v.z);
    p[i * 3 + 1] = v.side > 0
      ? wave + 0.3 * (1 - r2)
      : wave * 0.32 - 0.82 * (1 - r2);

    const e = 0.18;
    const hx = heightAt(v.x + e, v.z) - heightAt(v.x - e, v.z);
    const hz = heightAt(v.x, v.z + e) - heightAt(v.x, v.z - e);
    const domeX = -0.6 * v.x / (POOL.radius * POOL.radius);
    const domeZ = -0.6 * v.z / (POOL.radius * POOL.radius);
    let nx = -(hx / (e * 2) + domeX);
    let nz = -(hz / (e * 2) + domeZ);
    if (v.side < 0) { nx *= -0.35; nz *= -0.35; }
    const inv = 1 / Math.hypot(nx, 1, nz);
    n[i * 3] = nx * inv;
    n[i * 3 + 1] = v.side * inv;
    n[i * 3 + 2] = nz * inv;

    const glow = Math.max(0, Math.min(1, 0.42 + wave * 1.8 + Math.abs(hx + hz) * 1.5 + (1 - r2) * 0.16));
    const shade = v.side > 0 ? 1 : 0.42;
    c[i * 3] = (0.012 + glow * 0.075) * shade;
    c[i * 3 + 1] = (0.27 + glow * 0.5) * shade;
    c[i * 3 + 2] = (0.56 + glow * 0.44) * shade;
  }
  liquidGeometry.needsUpdate({ bounds: false });
}

function spawnSplash(x, y, z, count = 34, power = 1) {
  for (let i = 0; i < count && particles.length < 240; i++) {
    const angle = Math.random() * Math.PI * 2;
    const speed = (0.5 + Math.random() * 1.7) * power;
    particles.push({
      x, y: y + 0.05, z,
      vx: Math.cos(angle) * speed,
      vy: (1.6 + Math.random() * 2.4) * power,
      vz: Math.sin(angle) * speed,
      life: 0.55 + Math.random() * 0.55,
      age: 0,
      scale: 0.55 + Math.random() * 1.15
    });
  }
}

function updateParticles(dt) {
  particles = particles.filter(p => (p.age += dt) < p.life);
  for (const p of particles) {
    p.vy -= 7.5 * dt;
    p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
  }
  particleMesh.setCount(particles.length);
  particles.forEach((p, i) => {
    const s = p.scale * Math.max(0.15, 1 - p.age / p.life);
    particleMesh.setTRSAt(i, [p.x, p.y, p.z], [0, 0, 0, 1], [s, s, s]);
    particleMesh.setColorAt(i, 0.45, 0.85, 1);
  });
  if (particles.length) particleMesh.markInstancesDirty(0, particles.length);
}

const floaterColors = [0xff7a45, 0xffd166, 0x7c5cff, 0x2ee6a8, 0xff4d8d, 0xf8fafc];
function addFloater(x, z, y = 3.2, radius = 0.42) {
  if (floaters.length >= 18) {
    const old = floaters.shift();
    engine.remove(old.mesh);
  }
  const color = floaterColors[floaters.length % floaterColors.length];
  const mesh = new ME.Mesh(
    ME.Geometry.sphere(radius, 28, 18),
    new ME.Material({ color, specular: 0.85, shininess: 72 })
  );
  mesh.setPosition(x, y, z);
  engine.add(mesh);
  const floater = { mesh, x, y, z, vx: (Math.random() - 0.5) * 0.4, vy: 0, vz: (Math.random() - 0.5) * 0.4, radius, spin: Math.random() * Math.PI * 2, splashed: false };
  floaters.push(floater);
  return floater;
}

function updateFloaters(dt) {
  for (const f of floaters) {
    const surface = surfaceHeight(f.x, f.z);
    const targetY = surface + f.radius * 0.42;
    const submerged = f.y < surface + f.radius;
    if (submerged && !f.splashed && f.vy < -1.2) {
      disturb(f.x, f.z, f.radius * 2.4, -0.34 * strength);
      spawnSplash(f.x, surface, f.z, 42, 1.05);
      f.splashed = true;
    }
    if (f.y > surface + f.radius * 1.4) f.splashed = false;
    f.vy += (submerged ? (targetY - f.y) * 18 - f.vy * 3.2 : -9.8) * dt;
    const gx = heightAt(f.x + 0.35, f.z) - heightAt(f.x - 0.35, f.z);
    const gz = heightAt(f.x, f.z + 0.35) - heightAt(f.x, f.z - 0.35);
    if (submerged) { f.vx -= gx * dt * 2.4; f.vz -= gz * dt * 2.4; }
    f.vx *= Math.exp(-dt * (submerged ? 0.65 : 0.03));
    f.vz *= Math.exp(-dt * (submerged ? 0.65 : 0.03));
    f.x += f.vx * dt; f.y += f.vy * dt; f.z += f.vz * dt;
    const maxRadius = POOL.radius - f.radius - 0.12;
    const distance = Math.hypot(f.x, f.z);
    if (distance > maxRadius) {
      const nx = f.x / distance, nz = f.z / distance;
      f.x = nx * maxRadius; f.z = nz * maxRadius;
      const radialVelocity = f.vx * nx + f.vz * nz;
      if (radialVelocity > 0) { f.vx -= radialVelocity * nx * 1.55; f.vz -= radialVelocity * nz * 1.55; }
    }
    f.spin += dt * (0.25 + Math.abs(f.vx + f.vz));
    f.mesh.setPosition(f.x, f.y, f.z);
    f.mesh.setRotationEuler(gz * 0.8, f.spin, -gx * 0.8);
  }
}


let audioContext = null;
function clack(freq = 180, hard = 1) {
  try {
    audioContext = audioContext || new (window.AudioContext || window.webkitAudioContext)();
    if (audioContext.state === 'suspended') audioContext.resume();
    const t = audioContext.currentTime;
    const osc = audioContext.createOscillator();
    const gain = audioContext.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(52, freq * 0.42), t + 0.055);
    gain.gain.setValueAtTime(0.15 * hard, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.075);
    osc.connect(gain).connect(audioContext.destination);
    osc.start(t); osc.stop(t + 0.08);
    const length = Math.floor(audioContext.sampleRate * 0.035);
    const buffer = audioContext.createBuffer(1, length, audioContext.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length);
    const noise = audioContext.createBufferSource();
    const filter = audioContext.createBiquadFilter();
    const noiseGain = audioContext.createGain();
    noise.buffer = buffer;
    filter.type = 'bandpass'; filter.frequency.value = 2400; filter.Q.value = 1.1;
    noiseGain.gain.setValueAtTime(0.2 * hard, t);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, t + 0.045);
    noise.connect(filter).connect(noiseGain).connect(audioContext.destination);
    noise.start(t);
  } catch (_) {}
  if (navigator.vibrate) navigator.vibrate(10);
}

function dropBall() {
  const angle = Math.random() * Math.PI * 2;
  const radius = Math.sqrt(Math.random()) * 3.7;
  addFloater(Math.cos(angle) * radius, Math.sin(angle) * radius, 4.2, 0.34 + Math.random() * 0.22);
}

function wavePulse() {
  disturb(0, 0, 1.55, -0.42 * strength);
  disturb(-2.4, 0.8, 1.05, 0.28 * strength);
  disturb(2.5, -0.7, 1.05, 0.28 * strength);
  for (let i = 0; i < 10; i++) {
    const angle = i / 10 * Math.PI * 2;
    const x = Math.cos(angle) * 1.7, z = Math.sin(angle) * 1.7;
    spawnSplash(x, surfaceHeight(x, z), z, 10, 0.75);
  }
  setStatus('WAVE：液体へ大きな波を送りました。');
}

function resetLiquid() {
  current.fill(0); previous.fill(0); next.fill(0); particles = [];
  for (const floater of floaters) engine.remove(floater.mesh);
  floaters = [];
  disturb(-2.2, 0.2, 1.1, -0.3 * strength);
  disturb(3, -1.1, 0.9, 0.22 * strength);
  setStatus('RESET：液体と球を初期状態へ戻しました。');
}

function setPower(next) {
  const changed = powerEnabled !== next;
  powerEnabled = next;
  leverTarget = next ? 0.58 : -0.58;
  if (powerLightMaterial) {
    powerLightMaterial.setColor(next ? 0x22c55e : 0x450a0a);
    powerLightMaterial.emissive = next ? [0.05, 0.75, 0.25] : [0.18, 0.01, 0.01];
  }
  if (liveLightMaterial) {
    liveLightMaterial.setColor(next ? 0x38dfff : 0x164e63);
    liveLightMaterial.emissive = next ? [0.02, 0.45, 0.65] : [0.01, 0.08, 0.12];
  }
  if (edgeMaterial) {
    edgeMaterial.opacity = next ? 0.72 : 0.28;
    edgeMaterial.emissive = next ? [0.03, 0.35, 0.54] : [0.01, 0.08, 0.14];
  }
  if (changed && next) {
    disturb(0, 0, 1.35, -0.3 * strength);
    spawnSplash(0, surfaceHeight(0, 0), 0, 36, 0.8);
  }
  setStatus(next ? 'POWER ON：浮遊と水滴が有効です。' : 'POWER OFF：液体が静かに沈みます。');
}

function makeFaceplateTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024; canvas.height = 600;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, 1024, 600);
  gradient.addColorStop(0, '#2b4154'); gradient.addColorStop(0.48, '#152635'); gradient.addColorStop(1, '#0a141f');
  ctx.fillStyle = gradient; ctx.fillRect(0, 0, 1024, 600);
  for (let i = 0; i < 260; i++) {
    const y = (i * 37) % 600;
    ctx.strokeStyle = i % 2 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.08)';
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(1024, y + ((i * 13) % 9) - 4); ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(125,211,252,0.5)'; ctx.lineWidth = 3;
  ctx.strokeRect(18, 18, 988, 564);
  ctx.fillStyle = '#dff6ff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = '800 30px Arial, sans-serif';
  ctx.fillText('TACTILE CONTROL', 512, 48);
  ctx.font = '700 17px Arial, sans-serif'; ctx.fillStyle = '#8fd8f2';
  ctx.fillText('MASSIVE ENGINE · INTERACTIVE 3D', 512, 78);
  const label = (text, x, y, size = 25, color = '#e8f7ff') => {
    ctx.font = `800 ${size}px Arial, sans-serif`; ctx.fillStyle = color; ctx.fillText(text, x, y);
  };
  // Canvas coordinates correspond to the 5.04 x 2.94 faceplate.
  label('OFF', 82, 438, 23, '#9fc3d9'); label('ON', 269, 438, 23, '#7df0ae');
  label('POWER', 176, 522, 27);
  label('DROP', 462, 330, 24); label('WAVE', 665, 330, 24); label('RESET', 868, 330, 24);
  label('READY', 462, 522, 21, '#9fc3d9'); label('WAVE POWER', 665, 540, 21); label('LIVE', 868, 522, 21, '#8feaff');
  ctx.strokeStyle = 'rgba(223,246,255,0.55)'; ctx.lineWidth = 4;
  for (let i = 0; i <= 10; i++) {
    const angle = Math.PI * 0.78 + i / 10 * Math.PI * 1.44;
    const r1 = 96, r2 = i % 5 === 0 ? 116 : 108;
    ctx.beginPath();
    ctx.moveTo(665 + Math.cos(angle) * r1, 455 + Math.sin(angle) * r1);
    ctx.lineTo(665 + Math.cos(angle) * r2, 455 + Math.sin(angle) * r2);
    ctx.stroke();
  }
  return new ME.Texture(canvas, { name: 'tactile-control-faceplate' });
}

function tagControl(node, control) {
  node.userData.control = control;
  node.traverse(child => { child.userData.control = control; });
  return node;
}

function buildControlConsole() {
  const darkMetal = new ME.Material({ color: 0x17212c, specular: 0.78, shininess: 72 });
  const brushed = new ME.Material({ color: 0x8fa3b3, specular: 1, shininess: 92 });
  const chrome = new ME.Material({ color: 0xd7e3ec, specular: 1.2, shininess: 122 });
  const rubber = new ME.Material({ color: 0x05090e, specular: 0.28, shininess: 28 });
  const red = new ME.Material({ color: 0xd92d20, emissive: 0x450a0a, specular: 1.05, shininess: 104 });

  controlConsole = new ME.Group('TactileControlConsole');
  const glow = new ME.Mesh(
    ME.Geometry.box(5.38, 3.28, 0.12),
    new ME.Material({ color: 0x38dfff, emissive: 0x075985, opacity: 0.3, transparent: true, depthWrite: false })
  );
  glow.setPosition(0, 0, -0.2);
  controlConsole.add(glow);

  const shell = new ME.Mesh(ME.Geometry.box(5.2, 3.1, 0.42), darkMetal, { name: 'TactileControlShell' });
  tagControl(shell, 'panel');
  controlConsole.add(shell);

  const face = new ME.Mesh(
    ME.Geometry.plane(5.04, 2.94),
    new ME.Material({ color: 0xffffff, map: makeFaceplateTexture(), specular: 0.58, shininess: 58 }),
    { name: 'TactileControlFaceplate' }
  );
  face.setPosition(0, 0, 0.226);
  face.setRotationEuler(Math.PI / 2, 0, 0);
  tagControl(face, 'panel');
  controlConsole.add(face);

  for (const y of [-1.58, 1.58]) {
    const rail = new ME.Mesh(ME.Geometry.box(5.34, 0.13, 0.52), brushed);
    rail.setPosition(0, y, 0.02);
    controlConsole.add(rail);
  }
  for (const [x, y] of [[-2.38, 1.34], [2.38, 1.34], [-2.38, -1.34], [2.38, -1.34]]) {
    const screw = new ME.Mesh(ME.Geometry.cylinder(0.09, 0.09, 0.08, 24), chrome);
    screw.setPosition(x, y, 0.27); screw.setRotationEuler(Math.PI / 2, 0, 0);
    const slot = new ME.Mesh(ME.Geometry.box(0.115, 0.025, 0.025), rubber);
    slot.setPosition(x, y, 0.32); slot.setRotationEuler(0, 0, x * y);
    controlConsole.add(screw, slot);
  }

  // Main lever: drag left/right or click to snap between OFF and ON.
  const leverBase = new ME.Group('PowerLever');
  leverBase.setPosition(-1.78, -0.18, 0.3);
  const leverSlot = new ME.Mesh(ME.Geometry.box(1.18, 0.3, 0.09), rubber);
  leverSlot.setPosition(0, 0, 0.02);
  const leverSocket = new ME.Mesh(ME.Geometry.cylinder(0.48, 0.54, 0.22, 40), brushed);
  leverSocket.setPosition(0, 0, 0.1); leverSocket.setRotationEuler(Math.PI / 2, 0, 0);
  const leverRing = new ME.Mesh(ME.Geometry.torus(0.48, 0.055, 12, 48), chrome);
  leverRing.setPosition(0, 0, 0.22);
  leverPivot = new ME.Group('PowerLeverPivot');
  leverPivot.setPosition(0, 0, 0.24);
  const arm = new ME.Mesh(ME.Geometry.cylinder(0.085, 0.115, 1.22, 24), chrome);
  arm.setPosition(0, 0.61, 0);
  const collar = new ME.Mesh(ME.Geometry.sphere(0.19, 24, 16), darkMetal);
  const ball = new ME.Mesh(ME.Geometry.sphere(0.34, 36, 24), red);
  ball.setPosition(0, 1.28, 0);
  const ballHighlight = new ME.Mesh(
    ME.Geometry.sphere(0.09, 16, 10),
    new ME.Material({ color: 0xffffff, emissive: 0x666666, opacity: 0.72, transparent: true, depthWrite: false })
  );
  ballHighlight.setPosition(-0.12, 1.42, 0.27);
  leverPivot.add(arm, collar, ball, ballHighlight);
  leverBase.add(leverSlot, leverSocket, leverRing, leverPivot);
  tagControl(leverBase, 'lever');
  controlConsole.add(leverBase);

  const buttonDefs = [
    { id: 'drop', x: -0.25, color: 0x12b76a, emissive: 0x064e2b },
    { id: 'wave', x: 0.78, color: 0x2e90fa, emissive: 0x0b3b73 },
    { id: 'reset', x: 1.81, color: 0xf79009, emissive: 0x6b2d03 }
  ];
  for (const def of buttonDefs) {
    const group = new ME.Group('TactileButton-' + def.id);
    group.setPosition(def.x, 0.62, 0.28);
    const socket = new ME.Mesh(ME.Geometry.cylinder(0.4, 0.44, 0.2, 40), darkMetal);
    socket.setRotationEuler(Math.PI / 2, 0, 0);
    const bezel = new ME.Mesh(ME.Geometry.torus(0.4, 0.07, 14, 48), chrome);
    bezel.setPosition(0, 0, 0.12);
    const cap = new ME.Group('TactileButtonCap-' + def.id);
    cap.setPosition(0, 0, 0.24);
    const capBody = new ME.Mesh(
      ME.Geometry.cylinder(0.33, 0.36, 0.26, 40),
      new ME.Material({ color: def.color, emissive: def.emissive, specular: 1.05, shininess: 104 })
    );
    capBody.setRotationEuler(Math.PI / 2, 0, 0);
    const capTop = new ME.Mesh(
      ME.Geometry.sphere(0.31, 32, 18),
      new ME.Material({ color: def.color, emissive: def.emissive, specular: 1.15, shininess: 116 })
    );
    capTop.setPosition(0, 0, 0.11); capTop.setScale(1, 1, 0.38);
    cap.add(capBody, capTop);
    group.add(socket, bezel, cap);
    tagControl(group, 'button:' + def.id);
    controlConsole.add(group);
    controlButtons[def.id] = { cap, baseZ: 0.24, press: 0, target: 0 };
  }

  // Rotary knob for wave strength.
  const knobBase = new ME.Group('WavePowerKnob');
  knobBase.setPosition(0.78, -0.83, 0.28);
  const knobSocket = new ME.Mesh(ME.Geometry.cylinder(0.5, 0.54, 0.18, 44), darkMetal);
  knobSocket.setRotationEuler(Math.PI / 2, 0, 0);
  const knobRing = new ME.Mesh(ME.Geometry.torus(0.5, 0.055, 12, 52), chrome);
  knobRing.setPosition(0, 0, 0.1);
  knobGroup = new ME.Group('WavePowerKnobRotor');
  knobGroup.setPosition(0, 0, 0.22);
  const knobBody = new ME.Mesh(ME.Geometry.cylinder(0.43, 0.46, 0.3, 44), brushed);
  knobBody.setRotationEuler(Math.PI / 2, 0, 0);
  knobGroup.add(knobBody);
  for (let i = 0; i < 18; i++) {
    const angle = i / 18 * Math.PI * 2;
    const ridge = new ME.Mesh(ME.Geometry.box(0.055, 0.12, 0.3), darkMetal);
    ridge.setPosition(Math.cos(angle) * 0.44, Math.sin(angle) * 0.44, 0);
    ridge.setRotationEuler(0, 0, angle + Math.PI / 2);
    knobGroup.add(ridge);
  }
  const pointer = new ME.Mesh(
    ME.Geometry.box(0.075, 0.3, 0.055),
    new ME.Material({ color: 0xff4d4d, emissive: 0x7f1d1d, specular: 0.8, shininess: 80 })
  );
  pointer.setPosition(0, 0.25, 0.18);
  knobGroup.add(pointer);
  knobBase.add(knobSocket, knobRing, knobGroup);
  tagControl(knobBase, 'knob');
  controlConsole.add(knobBase);

  powerLightMaterial = new ME.Material({ color: 0x22c55e, emissive: 0x15803d, specular: 0.9, shininess: 90 });
  liveLightMaterial = new ME.Material({ color: 0x38dfff, emissive: 0x0369a1, specular: 0.9, shininess: 90 });
  for (const [x, material] of [[-0.25, powerLightMaterial], [1.81, liveLightMaterial]]) {
    const bezel = new ME.Mesh(ME.Geometry.torus(0.17, 0.04, 10, 32), chrome);
    bezel.setPosition(x, -0.83, 0.34);
    const lamp = new ME.Mesh(ME.Geometry.sphere(0.14, 24, 16), material);
    lamp.setPosition(x, -0.83, 0.38); lamp.setScale(1, 1, 0.62);
    controlConsole.add(bezel, lamp);
  }

  const underglow = new ME.Mesh(
    ME.Geometry.box(4.55, 0.08, 0.09),
    new ME.Material({ color: 0x38dfff, emissive: 0x0ea5e9, opacity: 0.82, transparent: true, depthWrite: false })
  );
  underglow.setPosition(0, -1.68, 0.08);
  controlConsole.add(underglow);

  const consoleLight = new ME.PointLight(0x9fdcff, 1.15, 9);
  consoleLight.setPosition(0, 1.8, 3.2);
  controlConsole.add(consoleLight);
  engine.add(controlConsole);
  updateControlConsole(0);
}

function updateControlConsole(dt) {
  if (!controlConsole) return;
  const portrait = window.innerWidth < window.innerHeight;
  const bob = Math.sin(elapsed * 0.82) * 0.06;
  if (portrait) {
    controlConsole.setPosition(3.25, -3.12 + bob, 3.9);
    controlConsole.setScale(0.7);
  } else {
    controlConsole.setPosition(6.55, -1.72 + bob, 0.58);
    controlConsole.setScale(0.9);
  }
  controlConsole.setRotationEuler(-0.14, 0.62, Math.sin(elapsed * 0.55) * 0.012);

  if (!activeControl || activeControl.type !== 'lever') {
    leverAngle += (leverTarget - leverAngle) * Math.min(1, dt * 18);
  }
  if (leverPivot) leverPivot.setRotationEuler(0, 0, -leverAngle);
  for (const button of Object.values(controlButtons)) {
    button.press += (button.target - button.press) * Math.min(1, dt * 26);
    button.cap.setPosition(0, 0, button.baseZ - button.press * 0.13);
  }
  if (knobGroup) {
    const normalized = (strength - 0.4) / 1.4;
    knobGroup.setRotationEuler(0, 0, -(normalized * 4.4 - 2.2));
  }
}

function pickControl(event) {
  if (!engine || !engine.raycast) return null;
  const hits = engine.raycast(event.clientX, event.clientY, {
    limit: 1,
    filter: node => !!(node.userData && node.userData.control)
  });
  return hits.length ? hits[0].object.userData.control : null;
}

function pressControlButton(id) {
  const button = controlButtons[id];
  if (button) button.target = 1;
  if (id === 'drop') { dropBall(); setStatus('DROP：球を液体へ落とします。'); clack(210, 1); }
  else if (id === 'wave') { wavePulse(); clack(175, 1.05); }
  else if (id === 'reset') { resetLiquid(); clack(135, 1); }
}

function buildScene() {
  engine.setBackground(0x02070d);
  const cyanLight = new ME.PointLight(0x38dfff, 2.8, 26); cyanLight.setPosition(-6, 5, 4); engine.add(cyanLight);
  const violetLight = new ME.PointLight(0x7c5cff, 1.8, 24); violetLight.setPosition(7, 3, -5); engine.add(violetLight);
  const underLight = new ME.PointLight(0x0ea5e9, 1.5, 18); underLight.setPosition(0, -5, 2); engine.add(underLight);

  liquidGroup = new ME.Group('FloatingLiquidGroup');
  engine.add(liquidGroup);
  liquidGeometry = createLiquidGeometry();
  const liquid = new ME.Mesh(liquidGeometry, new ME.Material({
    color: 0xffffff, vertexColors: true, opacity: 0.88, transparent: true,
    specular: 1.2, shininess: 110, doubleSided: true, depthWrite: false
  }), { name: 'FloatingLiquid', frustumCulled: false, renderOrder: 2 });
  liquidGroup.add(liquid);

  edgeMaterial = new ME.Material({ color: 0x38dfff, emissive: 0x075985, opacity: 0.72, transparent: true, specular: 1, shininess: 96, depthWrite: false });
  const edge = new ME.Mesh(ME.Geometry.torus(POOL.radius, 0.085, 12, 128), edgeMaterial);
  edge.setScale(1, 0.58, 1);
  liquidGroup.add(edge);

  dropletMesh = new ME.InstancedMesh(
    ME.Geometry.sphere(0.075, 12, 8),
    new ME.Material({ color: 0xffffff, opacity: 0.82, transparent: true, emissive: 0x075985, specular: 1, shininess: 96, depthWrite: false }),
    { capacity: 110, count: 110, frustumCulled: false }
  );
  droplets = Array.from({ length: 110 }, (_, i) => {
    const angle = Math.random() * Math.PI * 2;
    const radius = POOL.radius + 0.45 + Math.random() * 3.4;
    return {
      angle,
      radius,
      y: (Math.random() - 0.5) * 3.6,
      speed: (0.025 + Math.random() * 0.075) * (i % 3 ? 1 : -1),
      phase: Math.random() * Math.PI * 2,
      scale: 0.45 + Math.random() * 1.5
    };
  });
  droplets.forEach((d, i) => dropletMesh.setColorAt(i, 0.35, 0.78, 1));
  engine.add(dropletMesh);

  const dust = new ME.InstancedMesh(
    ME.Geometry.sphere(0.025, 6, 4),
    new ME.Material({ color: 0xbae6fd, opacity: 0.5, transparent: true, unlit: true, depthWrite: false }),
    { capacity: 180, count: 180, frustumCulled: false }
  );
  for (let i = 0; i < 180; i++) {
    const angle = Math.random() * Math.PI * 2;
    const radius = 10 + Math.random() * 18;
    const y = (Math.random() - 0.5) * 15;
    const scale = 0.6 + Math.random() * 1.8;
    dust.setTRSAt(i, [Math.cos(angle) * radius, y, Math.sin(angle) * radius], [0, 0, 0, 1], [scale, scale, scale]);
    dust.setColorAt(i, 0.55, 0.78, 1);
  }
  engine.add(dust);

  particleMesh = new ME.InstancedMesh(
    ME.Geometry.sphere(0.05, 10, 7),
    new ME.Material({ color: 0xffffff, opacity: 0.9, transparent: true, emissive: 0x0b4f6e, specular: 0.9, depthWrite: false }),
    { capacity: 240, count: 0, frustumCulled: false }
  );
  engine.add(particleMesh);
  buildControlConsole();

  disturb(-2.1, 0.5, 1.15, -0.28);
  disturb(2.7, -1.1, 0.9, 0.2);
}

function updateDroplets() {
  if (!dropletMesh) return;
  dropletMesh.visible = dropletsEnabled && powerEnabled;
  if (!dropletsEnabled || !powerEnabled) return;
  droplets.forEach((d, i) => {
    const angle = d.angle + elapsed * d.speed;
    const y = d.y + Math.sin(elapsed * 0.65 + d.phase) * 0.28 + liquidBobY * 0.35;
    dropletMesh.setTRSAt(i, [Math.cos(angle) * d.radius, y, Math.sin(angle) * d.radius], [0, 0, 0, 1], [d.scale, d.scale * 1.18, d.scale]);
  });
  dropletMesh.markInstancesDirty(0, droplets.length);
}

function pointerToPool(event) {
  const ray = engine.screenRay(event.clientX, event.clientY);
  if (Math.abs(ray.direction[1]) < 1e-6) return null;
  const t = (liquidBobY - ray.origin[1]) / ray.direction[1];
  if (t < 0) return null;
  const x = ray.origin[0] + ray.direction[0] * t;
  const z = ray.origin[2] + ray.direction[2] * t;
  if (x * x + z * z > POOL.radius * POOL.radius) return null;
  return { x, z };
}

function touchLiquid(point, amount = -0.18, radius = 0.62) {
  if (!point) return;
  disturb(point.x, point.z, radius, amount * strength);
  hint.classList.add('faded');
}

function attachPointer() {
  canvas.addEventListener('pointerdown', event => {
    const control = pickControl(event);
    if (control) {
      activeControl = {
        type: control,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startAngle: leverAngle,
        startStrength: strength,
        moved: false
      };
      canvas.setPointerCapture(event.pointerId);
      if (engine.controls) engine.controls.enabled = false;
      canvas.style.cursor = control.startsWith('button:') ? 'pointer' : 'grabbing';
      if (control.startsWith('button:')) pressControlButton(control.slice(7));
      else if (control === 'lever' || control === 'knob') clack(control === 'lever' ? 150 : 285, 0.45);
      return;
    }
    if (mode !== 'liquid') return;
    pointerDown = true;
    canvas.setPointerCapture(event.pointerId);
    lastPointerPoint = pointerToPool(event);
    touchLiquid(lastPointerPoint, -0.24, 0.72);
    if (lastPointerPoint) spawnSplash(lastPointerPoint.x, surfaceHeight(lastPointerPoint.x, lastPointerPoint.z), lastPointerPoint.z, 8, 0.45);
  });
  canvas.addEventListener('pointermove', event => {
    if (activeControl && event.pointerId === activeControl.pointerId) {
      const dx = event.clientX - activeControl.startX;
      const dy = event.clientY - activeControl.startY;
      if (Math.hypot(dx, dy) > 5) activeControl.moved = true;
      if (activeControl.type === 'lever') {
        leverAngle = Math.max(-0.62, Math.min(0.62, activeControl.startAngle + dx / 125));
        leverTarget = leverAngle;
      } else if (activeControl.type === 'knob') {
        strength = Math.max(0.4, Math.min(1.8, activeControl.startStrength - dy / 170));
        $('strength').value = String(Math.round(strength * 100));
        setStatus('WAVE POWER：' + Math.round(strength * 100) + '%');
      }
      return;
    }
    if (event.pointerType === 'mouse') {
      const control = pickControl(event);
      canvas.style.cursor = control ? (control.startsWith('button:') ? 'pointer' : control === 'panel' ? 'default' : 'grab') : '';
      if (control) { lastPointerPoint = null; return; }
    }
    if (mode !== 'liquid') return;
    const point = pointerToPool(event);
    if (!point) { lastPointerPoint = null; return; }
    if (pointerDown && lastPointerPoint) {
      const distance = Math.hypot(point.x - lastPointerPoint.x, point.z - lastPointerPoint.z);
      const steps = Math.max(1, Math.min(14, Math.ceil(distance / 0.22)));
      for (let i = 1; i <= steps; i++) {
        touchLiquid({
          x: lastPointerPoint.x + (point.x - lastPointerPoint.x) * i / steps,
          z: lastPointerPoint.z + (point.z - lastPointerPoint.z) * i / steps
        }, -0.105, 0.58);
      }
    } else if (event.pointerType === 'mouse' && performance.now() - lastHoverAt > 55) {
      lastHoverAt = performance.now();
      touchLiquid(point, -0.035, 0.42);
    }
    lastPointerPoint = point;
  });
  const end = event => {
    if (activeControl && event.pointerId === activeControl.pointerId) {
      const control = activeControl;
      activeControl = null;
      if (control.type.startsWith('button:')) {
        const button = controlButtons[control.type.slice(7)];
        if (button) button.target = 0;
      } else if (control.type === 'lever') {
        const next = control.moved ? leverAngle >= 0 : !powerEnabled;
        setPower(next);
        clack(next ? 155 : 112, 1.25);
      } else if (control.type === 'knob') {
        clack(320, 0.55);
      }
      if (engine.controls) engine.controls.enabled = mode === 'camera';
      canvas.style.cursor = '';
    }
    pointerDown = false;
    lastPointerPoint = null;
    try { canvas.releasePointerCapture(event.pointerId); } catch (_) {}
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('wheel', event => {
    if (mode !== 'liquid' || !engine.controls) return;
    event.preventDefault();
    engine.controls.zoom(Math.exp(event.deltaY * 0.001));
    engine.controls.update();
  }, { passive: false });
}

function update(dt) {
  elapsed += dt;
  const targetBobY = powerEnabled ? Math.sin(elapsed * 0.72) * 0.16 : -0.55;
  liquidBobY += (targetBobY - liquidBobY) * Math.min(1, dt * 3.2);
  updateControlConsole(dt);
  if (liquidGroup) liquidGroup.position[1] = liquidBobY;
  accumulator += Math.min(dt, 0.05);
  while (accumulator >= 1 / 60) {
    stepLiquid();
    accumulator -= 1 / 60;
  }
  geometryTimer -= dt;
  if (geometryTimer <= 0) { updateLiquidGeometry(); geometryTimer = 1 / 30; }
  updateFloaters(Math.min(dt, 0.033));
  updateParticles(Math.min(dt, 0.033));
  updateDroplets();
  if (!ready) ready = true;
}

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })
  ]).finally(() => clearTimeout(timer));
}
async function waitForReady(ms) {
  const started = performance.now();
  while ((!ready || !(engine.getStats().frames > 0)) && performance.now() - started < ms) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  if (!ready || !(engine.getStats().frames > 0)) throw new Error('最初のフレームが描画されませんでした');
  loading.hidden = true;
  setStatus(engine.backendName === 'webgpu' ? 'WebGPUで描画中。水と3Dレバー・ボタンを操作できます。' : 'WebGL2で描画中。水と3Dレバー・ボタンを操作できます。');
}
async function startBackend(backend, timeoutMs = 0) {
  canvas = document.createElement('canvas');
  canvas.setAttribute('aria-label', 'ドラッグで波紋を作れる3D液体');
  stage.replaceChildren(canvas);
  engine = new ME.Engine({
    canvas,
    backend,
    background: 0x02070d,
    antialias: true,
    maxPixelRatio: Math.min(window.innerWidth, window.innerHeight) < 700 ? 1.5 : 2,
    quality: Math.min(window.innerWidth, window.innerHeight) < 700 ? 'medium' : 'high',
    shadows: false,
    onError: error => console.warn('MASSIVE ENGINE error:', error),
    controls: { target: [0, -0.1, 0], distance: window.innerWidth < window.innerHeight ? 20 : 14.5, yaw: 0.62, pitch: 0.52, minDistance: 7, maxDistance: 32, minPitch: 0.18, maxPitch: 1.25 }
  });
  if (timeoutMs) await withTimeout(engine.initializeAsync(), timeoutMs, 'WebGPU初期化がタイムアウトしました');
  else await engine.initializeAsync();
  engine.controls.enabled = mode === 'camera';
  buildScene();
  attachPointer();
  engine.addUpdate(update);
  backendBadge.textContent = engine.backendName.toUpperCase();
  setInterval(() => {
    const stats = engine.getStats();
    fpsLabel.textContent = `${Math.round(stats.fps || 0)} FPS`;
  }, 500);
  window.__massiveLiquid = { engine, disturb, addFloater, dropBall, wavePulse, resetLiquid, setPower, pressControlButton, get backend() { return engine.backendName; }, get powerEnabled() { return powerEnabled; }, get strength() { return strength; } };
}

function setMode(nextMode) {
  mode = nextMode;
  $('mode-liquid').classList.toggle('active', mode === 'liquid');
  $('mode-camera').classList.toggle('active', mode === 'camera');
  stage.classList.toggle('camera-mode', mode === 'camera');
  if (engine && engine.controls) engine.controls.enabled = mode === 'camera';
  setStatus(mode === 'liquid' ? '液体モード：浮かぶ水をドラッグで触れます。' : 'カメラモード：ドラッグで視点を回せます。');
}

$('mode-liquid').addEventListener('click', () => setMode('liquid'));
$('mode-camera').addEventListener('click', () => setMode('camera'));
$('drop-ball').addEventListener('click', dropBall);
$('droplets').addEventListener('click', event => {
  dropletsEnabled = !dropletsEnabled;
  event.currentTarget.classList.toggle('active', dropletsEnabled);
  event.currentTarget.setAttribute('aria-pressed', String(dropletsEnabled));
});
$('strength').addEventListener('input', event => { strength = Number(event.target.value) / 100; });
$('reset').addEventListener('click', resetLiquid);
$('fullscreen').addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
});

(async () => {
  const requested = new URLSearchParams(location.search).get('backend');
  const canTryWebGPU = requested !== 'webgl2' && window.isSecureContext && 'gpu' in navigator;
  if (canTryWebGPU) {
    try {
      setStatus('WebGPUを起動しています…');
      await startBackend('webgpu', 4500);
      await waitForReady(2500);
      return;
    } catch (error) {
      console.warn('WebGPU startup failed; falling back to WebGL2.', error);
      try { engine && engine.dispose(); } catch (_) {}
      engine = null;
      ready = false;
      setStatus('WebGPUで開始できなかったため、WebGL2へ切り替えます…');
    }
  }
  try {
    setStatus('WebGL2を起動しています…');
    await startBackend('webgl2', 8000);
    await waitForReady(3000);
  } catch (error) {
    showError(error);
  }
})();
})();
