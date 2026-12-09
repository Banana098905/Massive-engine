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
let backgroundGears = [];
let liquidBobY = 0;
let accumulator = 0;
let elapsed = 0;
let ready = false;
let pointerDown = false;
let lastPointerPoint = null;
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
  const damping = 0.986;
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

    // Keep the centre deep and comparatively dark so the gears behind the
    // liquid remain visible through it. Brighten wave crests and the rim,
    // where a real water surface catches and reflects the most light.
    const slope = Math.hypot(hx, hz);
    const rim = r2 * r2 * r2;
    const glow = Math.max(0, Math.min(1, 0.2 + wave * 1.45 + slope * 2.3 + rim * 0.52));
    const shade = v.side > 0 ? 1 : 0.38;
    c[i * 3] = (0.008 + glow * glow * 0.2) * shade;
    c[i * 3 + 1] = (0.2 + glow * 0.62) * shade;
    c[i * 3 + 2] = (0.46 + glow * 0.54) * shade;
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


function createGearGeometry(radius, teeth, thickness) {
  const outline = [];
  const step = Math.PI * 2 / teeth;
  for (let i = 0; i < teeth; i++) {
    const a = i * step;
    outline.push([a, radius * 0.8]);
    outline.push([a + step * 0.38, radius * 0.8]);
    outline.push([a + step * 0.52, radius]);
    outline.push([a + step * 0.84, radius]);
  }
  const count = outline.length;
  const holeRadius = radius * 0.34;
  const positions = [];
  const normals = [];
  const colors = [];
  const uvs = [];
  const indices = [];

  // Eight vertex rings keep the flat faces and the cut sides crisply lit.
  const ring = (kind) => {
    const base = positions.length / 3;
    for (const [angle, outerRadius] of outline) {
      const r = kind.includes('inner') ? holeRadius : outerRadius;
      const z = (kind.includes('back') ? -1 : 1) * thickness * 0.5;
      positions.push(Math.cos(angle) * r, Math.sin(angle) * r, z);
      if (kind.startsWith('face')) normals.push(0, 0, kind.includes('back') ? -1 : 1);
      else {
        const sign = kind.includes('inner') ? -1 : 1;
        normals.push(Math.cos(angle) * sign, Math.sin(angle) * sign, 0);
      }
      colors.push(1, 1, 1);
      uvs.push(0.5, 0.5);
    }
    return base;
  };
  const faceOuter = ring('face-outer');
  const faceInner = ring('face-inner');
  const backOuter = ring('face-back-outer');
  const backInner = ring('face-back-inner');
  const sideOuterFront = ring('side-outer');
  const sideOuterBack = ring('side-back-outer');
  const sideInnerFront = ring('side-inner');
  const sideInnerBack = ring('side-back-inner');

  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    indices.push(faceOuter + i, faceOuter + j, faceInner + i, faceOuter + j, faceInner + j, faceInner + i);
    indices.push(backOuter + i, backInner + i, backOuter + j, backOuter + j, backInner + i, backInner + j);
    indices.push(sideOuterFront + i, sideOuterBack + i, sideOuterFront + j, sideOuterFront + j, sideOuterBack + i, sideOuterBack + j);
    indices.push(sideInnerFront + i, sideInnerFront + j, sideInnerBack + i, sideInnerFront + j, sideInnerBack + j, sideInnerBack + i);
  }
  return new ME.Geometry({ name: 'background-gear', positions, normals, colors, uvs, indices });
}

function createBackgroundGear({ radius, teeth, thickness, material, accent, position, speed, phase }) {
  const gear = new ME.Group('LiquidBackgroundGear');
  gear.add(new ME.Mesh(createGearGeometry(radius, teeth, thickness), material));
  const rim = new ME.Mesh(
    ME.Geometry.torus(radius * 0.58, radius * 0.045, 10, 72),
    accent
  );
  rim.setPosition(0, 0, thickness * 0.62);
  rim.setRotationEuler(Math.PI / 2, 0, 0);
  gear.add(rim);
  const hub = new ME.Mesh(
    ME.Geometry.cylinder(radius * 0.17, radius * 0.19, thickness * 1.7, 32),
    accent
  );
  hub.setPosition(0, 0, thickness * 0.25);
  hub.setRotationEuler(Math.PI / 2, 0, 0);
  gear.add(hub);
  gear.setPosition(...position);
  engine.add(gear);
  backgroundGears.push({ gear, speed, phase });
}

function buildScene() {
  engine.setBackground(0x02070d);
  const cyanLight = new ME.PointLight(0x38dfff, 2.8, 26); cyanLight.setPosition(-6, 5, 4); engine.add(cyanLight);
  const violetLight = new ME.PointLight(0x7c5cff, 1.8, 24); violetLight.setPosition(7, 3, -5); engine.add(violetLight);
  const underLight = new ME.PointLight(0x0ea5e9, 1.5, 18); underLight.setPosition(0, -5, 2); engine.add(underLight);
  const warmLight = new ME.PointLight(0xffb35c, 1.9, 26); warmLight.setPosition(-4, 3.5, -1.5); engine.add(warmLight);
  const keyLight = new ME.PointLight(0xffffff, 1.15, 26); keyLight.setPosition(4.5, 7, 5.5); engine.add(keyLight);

  // Slow gears behind the liquid give the transparency something real to
  // reveal: steel and brass stay recognisable through the blue surface.
  backgroundGears = [];
  createBackgroundGear({
    radius: 3.8, teeth: 14, thickness: 0.42,
    material: new ME.Material({ color: 0x8fb4c7, emissive: 0x16242e, specular: 0.72, shininess: 82, doubleSided: true }),
    accent: new ME.Material({ color: 0xd7f2ff, emissive: 0x1c3542, specular: 0.8, shininess: 96 }),
    position: [-5.2, 0.35, -5.0], speed: 0.055, phase: 0.2
  });
  createBackgroundGear({
    radius: 2.55, teeth: 11, thickness: 0.36,
    material: new ME.Material({ color: 0xd99a3d, emissive: 0x3a2005, specular: 0.74, shininess: 88, doubleSided: true }),
    accent: new ME.Material({ color: 0xffd98a, emissive: 0x3d2a08, specular: 0.82, shininess: 100 }),
    position: [5.4, 1.7, -5.6], speed: -0.075, phase: 0.65
  });

  liquidGroup = new ME.Group('FloatingLiquidGroup');
  engine.add(liquidGroup);
  liquidGeometry = createLiquidGeometry();
  const liquid = new ME.Mesh(liquidGeometry, new ME.Material({
    color: 0xffffff, vertexColors: true, opacity: 0.36, transparent: true,
    specular: 1.8, shininess: 152, doubleSided: true, depthWrite: false
  }), { name: 'FloatingLiquid', frustumCulled: false, renderOrder: 2 });
  liquidGroup.add(liquid);

  // A faint additive pass over the same surface concentrates the sharp
  // specular streaks without making the body of the water opaque again.
  const liquidHighlight = new ME.Mesh(liquidGeometry, new ME.Material({
    color: 0xbdf3ff, emissive: 0x042633, opacity: 0.06, transparent: true,
    specular: 2.1, shininess: 190, doubleSided: true, depthWrite: false,
    blending: 'additive'
  }), { name: 'FloatingLiquidHighlight', frustumCulled: false, renderOrder: 3 });
  liquidHighlight.setPosition(0, 0.018, 0);
  liquidHighlight.setScale(1.003, 1, 1.003);
  liquidGroup.add(liquidHighlight);

  const edge = new ME.Mesh(
    ME.Geometry.torus(POOL.radius, 0.06, 12, 128),
    new ME.Material({ color: 0x38dfff, emissive: 0x075985, opacity: 0.42, transparent: true, specular: 1.45, shininess: 140, depthWrite: false })
  );
  edge.setScale(1, 0.58, 1);
  liquidGroup.add(edge);

  dropletMesh = new ME.InstancedMesh(
    ME.Geometry.sphere(0.075, 12, 8),
    new ME.Material({ color: 0xffffff, opacity: 0.52, transparent: true, emissive: 0x075985, specular: 1.55, shininess: 150, depthWrite: false }),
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

  disturb(-2.1, 0.5, 1.15, -0.28);
  disturb(2.7, -1.1, 0.9, 0.2);
}

function updateDroplets() {
  if (!dropletMesh) return;
  dropletMesh.visible = dropletsEnabled;
  if (!dropletsEnabled) return;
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
    if (mode !== 'liquid') return;
    pointerDown = true;
    canvas.setPointerCapture(event.pointerId);
    lastPointerPoint = pointerToPool(event);
    touchLiquid(lastPointerPoint, -0.24, 0.72);
    if (lastPointerPoint) spawnSplash(lastPointerPoint.x, surfaceHeight(lastPointerPoint.x, lastPointerPoint.z), lastPointerPoint.z, 8, 0.45);
  });
  canvas.addEventListener('pointermove', event => {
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
  for (const item of backgroundGears) {
    item.gear.setRotationEuler(-0.2, 0.16, item.phase + elapsed * item.speed);
  }
  liquidBobY = Math.sin(elapsed * 0.72) * 0.16;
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
  setStatus(engine.backendName === 'webgpu' ? 'WebGPUで描画中。浮かぶ水をドラッグできます。' : 'WebGL2で描画中。浮かぶ水をドラッグできます。');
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
  window.__massiveLiquid = { engine, disturb, addFloater, get backend() { return engine.backendName; } };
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
$('drop-ball').addEventListener('click', () => {
  const angle = Math.random() * Math.PI * 2;
  const radius = Math.sqrt(Math.random()) * 3.7;
  const x = Math.cos(angle) * radius;
  const z = Math.sin(angle) * radius;
  addFloater(x, z, 4.2, 0.34 + Math.random() * 0.22);
});
$('droplets').addEventListener('click', event => {
  dropletsEnabled = !dropletsEnabled;
  event.currentTarget.classList.toggle('active', dropletsEnabled);
  event.currentTarget.setAttribute('aria-pressed', String(dropletsEnabled));
});
$('strength').addEventListener('input', event => { strength = Number(event.target.value) / 100; });
$('reset').addEventListener('click', () => {
  current.fill(0); previous.fill(0); next.fill(0); particles = [];
  disturb(-2.2, 0.2, 1.1, -0.3 * strength);
  disturb(3, -1.1, 0.9, 0.22 * strength);
});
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
