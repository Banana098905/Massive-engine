/*
 * GPU Skinning ベンチマーク（ブラウザ / WebGPU）。
 *
 * 同じ Mesh・同じ Skeleton・同じ初期ポーズ・同じアニメーション入力で
 * CPU Skinning（既存 Skeleton.updateSkins）と GPU Skinning（Compute）を比較する。
 *
 * 指標の区別:
 *  - cpuSkinMs        : CPU の updateSkins（Joint Matrix + 全頂点 LBS）
 *  - gpuJointUpdateMs : CPU の Joint Matrix 計算 + 変更分 upload
 *  - gpuTimestampMs   : GPU timestamp query による Compute の実 GPU 時間（対応時のみ）
 *  - gpuWallMs        : renderOnce + 完了待ちの CPU 壁時計（timestamp とは別物）
 *  - readbackMs       : 可視数/timestamp の mapAsync 待ち
 *  - frameMs          : rAF のフレーム時間（vsync 込み）
 */
export const SKINNING_BENCH_COUNTS = Object.freeze([1000, 5000, 20000, 80000, 120000]);
export const SKINNING_BENCH_JOINTS = 32;

const settle = async device => { if (device.queue.onSubmittedWorkDone) await device.queue.onSubmittedWorkDone(); };
const wait = ms => new Promise(r => setTimeout(r, ms));

function buildCharacter(ME, engine, vertexTarget, jointCount) {
  const sides = 8, rings = Math.max(2, Math.round(vertexTarget / sides));
  const height = jointCount - 1;
  const positions = [], normals = [], indices = [];
  for (let i = 0; i < rings; i++) {
    const y = i / (rings - 1) * height;
    for (let s = 0; s < sides; s++) { const a = s / sides * Math.PI * 2; positions.push(Math.cos(a) * 0.5, y, Math.sin(a) * 0.5); normals.push(Math.cos(a), 0, Math.sin(a)); }
  }
  for (let i = 0; i < rings - 1; i++) for (let s = 0; s < sides; s++) {
    const a = i * sides + s, b = i * sides + (s + 1) % sides, c = (i + 1) * sides + s, d = (i + 1) * sides + (s + 1) % sides;
    indices.push(a, c, b, b, c, d);
  }
  const geo = new ME.Geometry({ positions, normals, indices });
  const root = new ME.Bone('root'); let parent = root; const bones = [root];
  for (let i = 1; i < jointCount; i++) { const b = new ME.Bone('b' + i); b.setPosition(0, 1, 0); parent.add(b); bones.push(b); parent = b; }
  const skeleton = new ME.Skeleton(root);
  const mesh = new ME.Mesh(geo, new ME.Material({ color: 0x66ccff }));
  const vc = geo.vertexCount, ji = new Uint32Array(vc * 4), jw = new Float32Array(vc * 4);
  for (let v = 0; v < vc; v++) {
    const y = geo.positions[v * 3 + 1], seg = Math.max(0, Math.min(jointCount - 2, Math.floor(y))), t = Math.max(0, Math.min(1, y - seg));
    ji[v * 4] = seg; ji[v * 4 + 1] = seg + 1; jw[v * 4] = 1 - t; jw[v * 4 + 1] = t;
  }
  const bind = skeleton.bindMesh(mesh, { indices: ji, weights: jw });
  engine.add(root); engine.add(mesh);
  return { root, bones, skeleton, mesh, bind, vertexCount: vc };
}

function pose(bones, t) {
  for (let i = 0; i < bones.length; i++) bones[i].setRotationEuler(Math.sin(t * 2 + i * 0.3) * 0.12, Math.cos(t + i * 0.2) * 0.08, 0);
}

export async function runSkinningBenchmark(ME, { engine, counts = SKINNING_BENCH_COUNTS, jointCount = SKINNING_BENCH_JOINTS, frames = 10, dt = 1 / 60 } = {}) {
  const backend = engine.renderer, device = backend.device;
  engine.stop();
  engine.camera.setPosition(0, jointCount * 0.5, jointCount * 2.2);
  engine.camera.lookAt(0, jointCount * 0.5, 0);
  const results = [];
  for (const target of counts) {
    const ch = buildCharacter(ME, engine, target, jointCount);
    const skin = await engine.skinning.create({ mesh: ch.mesh, skeleton: ch.skeleton, binding: ch.bind.binding, mode: 'cpu' });
    const vc = ch.vertexCount;

    // CPU Skinning（既存実装）
    pose(ch.bones, 0);
    ch.skeleton.updateSkins();
    const tc = performance.now();
    for (let i = 0; i < frames; i++) { pose(ch.bones, i * dt); ch.skeleton.updateSkins(); }
    const cpuSkinMs = (performance.now() - tc) / frames;
    const cpuVisibleBytes = ch.bind.binding.geometry.positions.byteLength + (ch.bind.binding.geometry.normals ? ch.bind.binding.geometry.normals.byteLength : 0);

    // GPU Skinning
    await skin.setMode('gpu');
    backend.skinningTiming = !!skin._querySet;
    pose(ch.bones, 0); skin.update(); engine.renderOnce(); await settle(device);
    let gpuTimeSum = 0, gpuSamples = 0, readbackMs = 0, jointUpdateSum = 0;
    const t0 = performance.now();
    for (let i = 0; i < frames; i++) {
      pose(ch.bones, (i + frames) * dt);
      const t1 = performance.now();
      skin.update();
      jointUpdateSum += performance.now() - t1;
      engine.renderOnce();
      const t2 = performance.now();
      const st = await skin.readStats();
      readbackMs += performance.now() - t2;
      if (st.gpuTimeMs !== null) { gpuTimeSum += st.gpuTimeMs; gpuSamples++; }
    }
    await settle(device);
    const gpuWallMs = (performance.now() - t0) / frames;
    const gpuJointUpdateMs = jointUpdateSum / frames;
    const gpuTimestampMs = gpuSamples ? gpuTimeSum / gpuSamples : null;
    readbackMs /= frames;

    // Parity: 同じポーズで GPU 出力と CPU 参照を比較（誤差の許容値 1e-4）
    pose(ch.bones, 1.234);
    skin.update(); engine.renderOnce();
    const gpuData = await skin.readSkinnedData();
    const { matrices } = ch.skeleton.computeJointMatrices(ch.bind.binding);
    const base = ch.bind.binding.basePositions, bn = ch.bind.binding.baseNormals;
    let maxErr = 0; const out = { position: [0, 0, 0], normal: [0, 0, 0] };
    for (let v = 0; v < vc; v++) {
      const o = v * 3;
      ME.skinVertexCPU([base[o], base[o + 1], base[o + 2]], [bn[o], bn[o + 1], bn[o + 2]], Array.from(ch.bind.binding.indices.subarray(v * 4, v * 4 + 4)), Array.from(ch.bind.binding.weights.subarray(v * 4, v * 4 + 4)), matrices, jointCount, out);
      maxErr = Math.max(maxErr, Math.abs(out.position[0] - gpuData.positions[o]), Math.abs(out.position[1] - gpuData.positions[o + 1]), Math.abs(out.position[2] - gpuData.positions[o + 2]));
    }

    // Render 時間
    const tr = performance.now();
    for (let i = 0; i < 10; i++) engine.renderOnce();
    await settle(device);
    const renderMs = (performance.now() - tr) / 10;
    // Frame time（rAF / vsync 込み）
    engine.start(); await wait(700); const frameMs = engine.getStats().frameMs; engine.stop();

    results.push({
      vertexCount: vc, jointCount, characterCount: 1, frames, dt,
      cpuSkinMs: +cpuSkinMs.toFixed(4), gpuJointUpdateMs: +gpuJointUpdateMs.toFixed(4),
      gpuTimestampMs: gpuTimestampMs === null ? null : +gpuTimestampMs.toFixed(4), gpuWallMs: +gpuWallMs.toFixed(4),
      readbackMs: +readbackMs.toFixed(4), renderMs: +renderMs.toFixed(4), frameMs: +frameMs.toFixed(2),
      bufferMemoryBytes: skin.bufferBytes, cpuGeometryBytes: cpuVisibleBytes,
      transferBytes: skin.stats.uploadBytes, initialUploadBytes: vc * 24 + vc * 16 * 2,
      parityMaxError: +maxErr.toFixed(8), parityOk: maxErr < 1e-4,
      speedupVsCpu: gpuTimestampMs ? +(cpuSkinMs / (gpuJointUpdateMs + gpuTimestampMs)).toFixed(2) : null
    });
    skin.dispose(); ch.bind.dispose(); ch.mesh.dispose(); ch.root.dispose();
  }
  // 複数キャラクター（5,000 頂点 × 4）を同時に Skinning した合計コスト
  {
    const chars = [], skins = [];
    for (let i = 0; i < 4; i++) {
      const ch = buildCharacter(ME, engine, 5000, jointCount);
      chars.push(ch); skins.push(await engine.skinning.create({ mesh: ch.mesh, skeleton: ch.skeleton, binding: ch.bind.binding, mode: 'cpu' }));
    }
    for (const ch of chars) { pose(ch.bones, 0); ch.skeleton.updateSkins(); }
    const tc = performance.now();
    for (let i = 0; i < frames; i++) for (const ch of chars) { pose(ch.bones, i * dt); ch.skeleton.updateSkins(); }
    const cpuMs = (performance.now() - tc) / frames;
    for (const s of skins) await s.setMode('gpu');
    backend.skinningTiming = skins.every(s => !!s._querySet);
    for (const s of skins) s.update();
    engine.renderOnce(); await settle(device);
    let tsSum = 0, tsN = 0, jointSum = 0;
    const t0 = performance.now();
    for (let i = 0; i < frames; i++) {
      for (const ch of chars) pose(ch.bones, (i + frames) * dt);
      const tj = performance.now();
      for (const s of skins) s.update();
      jointSum += performance.now() - tj;
      engine.renderOnce();
      for (const s of skins) { const st = await s.readStats(); if (st.gpuTimeMs !== null) { tsSum += st.gpuTimeMs; tsN++; } }
    }
    await settle(device);
    const wall = (performance.now() - t0) / frames;
    results.push({
      vertexCount: chars.reduce((a, c) => a + c.vertexCount, 0), jointCount, characterCount: 4, frames, dt,
      cpuSkinMs: +cpuMs.toFixed(4), gpuJointUpdateMs: +(jointSum / frames).toFixed(4),
      gpuTimestampMs: tsN ? +(tsSum / frames).toFixed(4) : null, gpuWallMs: +wall.toFixed(4),
      readbackMs: null, renderMs: null, frameMs: null,
      bufferMemoryBytes: skins.reduce((a, s) => a + s.bufferBytes, 0), parityOk: null
    });
    for (const s of skins) s.dispose();
    for (const ch of chars) { ch.bind.dispose(); ch.mesh.dispose(); ch.root.dispose(); }
  }

  const caps = backend.capabilities || {};
  return {
    when: new Date().toISOString(), kind: 'gpu-skinning-benchmark', backend: engine.backendName, adapter: caps.adapterInfo || null,
    note: 'gpuTimestampMs は実 GPU 時間。gpuWallMs / renderMs / readbackMs は CPU 壁時計で別物。frameMs は vsync 込み。parity の許容値は 1e-4。',
    results
  };
}
