(() => {
  'use strict';
  const canvas = document.getElementById('site-gears');
  const ME = window.MassiveEngine;
  if (!canvas || !ME) return;

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const speedFactor = reducedMotion ? 0 : 1;
  let engine;
  try {
    engine = new ME.Engine({
      canvas,
      backend: 'webgl2',
      background: 0x061423,
      controls: false,
      keyboard: false,
      antialias: true,
      maxPixelRatio: Math.min(window.devicePixelRatio || 1, 1.35),
      quality: 'medium',
      shadows: false,
      onError: error => console.warn('Site background 3D:', error)
    });
  } catch (error) {
    console.warn('Site background 3D unavailable; CSS background remains visible.', error);
    return;
  }

  engine.camera.setPosition(0, 0.55, 9.2);
  engine.camera.lookAt(0, 0.05, 0);

  const cyanLight = new ME.PointLight(0x38dfff, 1.05, 18);
  cyanLight.setPosition(-4.5, 3.5, 5);
  const violetLight = new ME.PointLight(0x8b5cf6, 0.75, 17);
  violetLight.setPosition(4.5, 2.5, 3.5);
  const warmLight = new ME.PointLight(0xffb35c, 0.5, 14);
  warmLight.setPosition(2.5, -3, 5);
  engine.add(cyanLight, violetLight, warmLight);

  const materials = {
    steel: new ME.Material({ color: 0x8299aa, specular: 0.42, shininess: 58 }),
    darkSteel: new ME.Material({ color: 0x2b3d4d, specular: 0.38, shininess: 52 }),
    deep: new ME.Material({ color: 0x1b2d3d, specular: 0.32, shininess: 46 }),
    cyan: new ME.Material({ color: 0x147da3, emissive: 0x042b3d, specular: 0.45, shininess: 60 }),
    brass: new ME.Material({ color: 0xb97d2e, emissive: 0x241203, specular: 0.45, shininess: 58 }),
    violet: new ME.Material({ color: 0x6547c9, emissive: 0x180a38, specular: 0.42, shininess: 56 }),
    chrome: new ME.Material({ color: 0xb9c9d4, specular: 0.55, shininess: 72 })
  };

  function mesh(geometry, material, x = 0, y = 0, z = 0) {
    const item = new ME.Mesh(geometry, material);
    item.setPosition(x, y, z);
    return item;
  }

  function createGear({ radius, teeth, thickness, material, accent }) {
    const gear = new ME.Group('HeroGear');
    const disc = mesh(
      ME.Geometry.cylinder(radius * 0.8, radius * 0.84, thickness * 0.58, 48),
      materials.deep,
      0, 0, -thickness * 0.12
    );
    disc.setRotationEuler(Math.PI / 2, 0, 0);
    gear.add(disc);

    const rim = mesh(ME.Geometry.torus(radius * 0.78, radius * 0.15, 14, 64), material, 0, 0, thickness * 0.18);
    rim.setRotationEuler(Math.PI / 2, 0, 0);
    const innerRim = mesh(ME.Geometry.torus(radius * 0.4, radius * 0.07, 12, 48), accent, 0, 0, thickness * 0.34);
    innerRim.setRotationEuler(Math.PI / 2, 0, 0);
    gear.add(rim, innerRim);

    const toothWidth = (Math.PI * 2 * radius / teeth) * 0.46;
    const toothLength = radius * 0.3;
    for (let i = 0; i < teeth; i++) {
      const angle = i / teeth * Math.PI * 2;
      const tooth = mesh(
        ME.Geometry.box(toothWidth, toothLength, thickness),
        material,
        Math.cos(angle) * radius * 0.94,
        Math.sin(angle) * radius * 0.94,
        0
      );
      tooth.setRotationEuler(0, 0, angle - Math.PI / 2);
      gear.add(tooth);
    }

    for (let i = 0; i < 5; i++) {
      const angle = i / 5 * Math.PI * 2;
      const spoke = mesh(
        ME.Geometry.box(radius * 0.15, radius * 1.22, thickness * 0.78),
        material,
        Math.cos(angle) * radius * 0.31,
        Math.sin(angle) * radius * 0.31,
        thickness * 0.3
      );
      spoke.setRotationEuler(0, 0, angle - Math.PI / 2);
      gear.add(spoke);
    }

    const hub = mesh(
      ME.Geometry.cylinder(radius * 0.27, radius * 0.3, thickness * 1.35, 36),
      materials.chrome,
      0, 0, thickness * 0.28
    );
    hub.setRotationEuler(Math.PI / 2, 0, 0);
    const axle = mesh(ME.Geometry.sphere(radius * 0.13, 24, 16), accent, 0, 0, thickness * 0.98);
    gear.add(hub, axle);

    for (let i = 0; i < 6; i++) {
      const angle = i / 6 * Math.PI * 2;
      const bolt = mesh(
        ME.Geometry.sphere(radius * 0.045, 14, 10),
        materials.chrome,
        Math.cos(angle) * radius * 0.58,
        Math.sin(angle) * radius * 0.58,
        thickness * 0.58
      );
      gear.add(bolt);
    }
    return gear;
  }

  const assembly = new ME.Group('HeroGearAssembly');
  engine.add(assembly);

  const gearSpecs = [
    { x: 0.15, y: 0.2, z: -2.35, radius: 2.45, teeth: 18, thickness: 0.34, material: materials.deep, accent: materials.cyan, speed: -0.07, phase: 0.2 },
    { x: -1.18, y: 0.58, z: -0.15, radius: 1.52, teeth: 14, thickness: 0.42, material: materials.steel, accent: materials.cyan, speed: 0.22, phase: 0 },
    { x: 1.34, y: 0.98, z: -0.72, radius: 1.04, teeth: 11, thickness: 0.36, material: materials.brass, accent: materials.steel, speed: -0.28, phase: 0.24 },
    { x: 1.18, y: -1.08, z: 0.58, radius: 0.72, teeth: 9, thickness: 0.34, material: materials.violet, accent: materials.chrome, speed: 0.34, phase: 0.1 },
    { x: -2.28, y: 1.62, z: -1.18, radius: 0.58, teeth: 8, thickness: 0.3, material: materials.cyan, accent: materials.brass, speed: -0.38, phase: 0.42 }
  ];
  const gears = gearSpecs.map(spec => {
    const gear = createGear(spec);
    gear.setPosition(spec.x, spec.y, spec.z);
    assembly.add(gear);
    return { gear, speed: spec.speed, phase: spec.phase };
  });

  // A translucent liquid core behind the gears keeps the Floating Liquid identity.
  const core = mesh(
    ME.Geometry.sphere(0.78, 36, 24),
    new ME.Material({
      color: 0x0ea5e9,
      emissive: 0x075985,
      opacity: 0.42,
      transparent: true,
      specular: 0.55,
      shininess: 72,
      depthWrite: false
    }),
    0.18, -0.28, -1.45
  );
  core.setScale(1.35, 0.72, 0.72);
  assembly.add(core);

  const orbitRings = [];
  for (const [radius, tube, color, tilt] of [
    [2.75, 0.025, 0x38dfff, 0.42],
    [3.15, 0.018, 0x8b5cf6, -0.3]
  ]) {
    const ring = mesh(
      ME.Geometry.torus(radius, tube, 10, 96),
      new ME.Material({ color, emissive: color, opacity: 0.32, transparent: true, depthWrite: false }),
      0, 0.18, -1.7
    );
    ring.setRotationEuler(Math.PI / 2 + tilt, 0.18, 0);
    assembly.add(ring);
    orbitRings.push(ring);
  }

  const dust = new ME.InstancedMesh(
    ME.Geometry.sphere(0.035, 8, 6),
    new ME.Material({ color: 0xbae6fd, emissive: 0x155e75, opacity: 0.5, transparent: true, depthWrite: false }),
    { capacity: 110, count: 110, frustumCulled: false }
  );
  for (let i = 0; i < 110; i++) {
    const x = (Math.random() - 0.5) * 8.4;
    const y = (Math.random() - 0.5) * 5.4;
    const z = -3.2 + Math.random() * 4.6;
    const scale = 0.55 + Math.random() * 1.7;
    dust.setTRSAt(i, [x, y, z], [0, 0, 0, 1], [scale, scale, scale]);
    dust.setColorAt(i, 0.45, 0.8, 1);
  }
  assembly.add(dust);

  let targetTiltX = -0.1;
  let targetTiltY = -0.24;
  let tiltX = targetTiltX;
  let tiltY = targetTiltY;
  window.addEventListener('pointermove', event => {
    if (reducedMotion) return;
    const x = event.clientX / Math.max(1, window.innerWidth) - 0.5;
    const y = event.clientY / Math.max(1, window.innerHeight) - 0.5;
    targetTiltY = -0.24 + x * 0.18;
    targetTiltX = -0.1 - y * 0.12;
  }, { passive: true });
  document.addEventListener('mouseleave', () => {
    targetTiltX = -0.1;
    targetTiltY = -0.24;
  });
  engine.addUpdate((dt, t) => {
    const time = t * speedFactor;
    for (const item of gears) item.gear.setRotationEuler(0, 0, item.phase + time * item.speed);
    tiltX += (targetTiltX - tiltX) * Math.min(1, dt * 5);
    tiltY += (targetTiltY - tiltY) * Math.min(1, dt * 5);
    assembly.setRotationEuler(tiltX, tiltY, Math.sin(time * 0.45) * 0.018);
    const desktop = window.innerWidth > 900;
    if (desktop) {
      assembly.setPosition(3.05, 0.28, -1.9);
      assembly.setScale(1.08);
    } else {
      assembly.setPosition(1.05, 1.35, -2.9);
      assembly.setScale(0.84);
    }
    core.setScale(1.35, 0.72, 0.72);
    orbitRings[0].setRotationEuler(Math.PI / 2 + 0.42, 0.18, 0);
    orbitRings[1].setRotationEuler(Math.PI / 2 - 0.3, 0.18, 0);
  });

  window.__massiveHero3D = { engine, gears };

  window.addEventListener('pagehide', () => engine.dispose(), { once: true });
})();
