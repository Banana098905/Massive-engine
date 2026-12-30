import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AudioSystem, dopplerRatio, occlusionFilter, segmentOcclusion, airAbsorptionDb,
  airAbsorptionCutoff, rt60FromRoom, generateImpulseResponse, spatialAudioParams,
  normalizeSpatialAudioSettings, toneSamples
} from '../../src/audio.js';
import { RigidBodyWorld } from '../../src/rigid/world.js';
import { sphereShape, boxShape, capsuleShape, supportPoint, convexDistance, sweepConvex, sweepConvexPlane } from '../../src/rigid/ccd.js';

const I = [0, 0, 0, 1];
const quatAxis = (ax, ay, az, deg) => {
  const a = deg * Math.PI / 360, l = Math.hypot(ax, ay, az);
  return [ax / l * Math.sin(a), ay / l * Math.sin(a), az / l * Math.sin(a), Math.cos(a)];
};

/* ============================================================ 音: ドップラー */
test('音 ドップラー: 接近で高く遠ざかると低く、静止・直交移動では1', () => {
  const base = { sourcePosition: [10, 0, 0], listenerPosition: [0, 0, 0] };
  // 音源が 34.3m/s（音速の1/10）で接近: 343/(343-34.3)=1.111...
  assert.ok(Math.abs(dopplerRatio({ ...base, sourceVelocity: [-34.3, 0, 0] }) - 343 / 308.7) < 1e-12);
  assert.ok(Math.abs(dopplerRatio({ ...base, sourceVelocity: [34.3, 0, 0] }) - 343 / 377.3) < 1e-12);
  // リスナーが接近: (343+34.3)/343=1.1
  assert.ok(Math.abs(dopplerRatio({ ...base, listenerVelocity: [34.3, 0, 0] }) - 1.1) < 1e-12);
  assert.equal(dopplerRatio(base), 1);
  assert.equal(dopplerRatio({ ...base, sourceVelocity: [0, 50, 0] }), 1); // 直交方向は視線成分0
  // 超音速接近は頭打ち（発散しない）
  assert.equal(dopplerRatio({ ...base, sourceVelocity: [-500, 0, 0] }), 4);
  // 同じ位置では1
  assert.equal(dopplerRatio({ sourcePosition: [0, 0, 0], sourceVelocity: [100, 0, 0], listenerPosition: [0, 0, 0] }), 1);
});

/* ============================================================ 音: 遮蔽 */
test('音 遮蔽: 量→ローパス/減衰の変換と、壁の線分判定', () => {
  const f0 = occlusionFilter(0), f1 = occlusionFilter(1), fh = occlusionFilter(0.5);
  assert.equal(f0.cutoff, 20000); assert.equal(f0.gain, 1);
  assert.ok(Math.abs(f1.cutoff - 350) < 1e-9);
  assert.ok(Math.abs(f1.gain - Math.pow(10, -18 / 20)) < 1e-12);
  assert.ok(fh.cutoff < f0.cutoff && fh.cutoff > f1.cutoff && fh.gain < 1 && fh.gain > f1.gain);
  assert.equal(occlusionFilter(1, { strength: 0 }).cutoff, 20000); // 強さ0で無効

  const wall = { min: [-3, 0, -0.2], max: [3, 3, 0.2] };
  assert.deepEqual(segmentOcclusion([0, 1, 5], [0, 1, -5], [wall]), { occlusion: 0.85, hits: 1 });
  assert.equal(segmentOcclusion([0, 5, 5], [0, 5, -5], [wall]).occlusion, 0); // 壁の上を越える
  assert.equal(segmentOcclusion([0, 1, 5], [0, 1, 1], [wall]).occlusion, 0); // 壁の手前で止まる音源
  const two = segmentOcclusion([0, 1, 5], [0, 1, -5], [wall, { min: [-3, 0, -2.2], max: [3, 3, -1.8] }]);
  assert.ok(Math.abs(two.occlusion - (1 - 0.15 * 0.15)) < 1e-12); // 2枚でほぼ完全
  const sph = segmentOcclusion([0, 0, 5], [0, 0, -5], [{ center: [0, 0, 0], radius: 1, occlusion: 0.5 }]);
  assert.equal(sph.occlusion, 0.5);
  assert.equal(segmentOcclusion([0, 0, 5], [3, 0, -5], [{ center: [0, 0, 0], radius: 1 }]).occlusion, 0);
});

/* ============================================================ 音: 空気吸収 */
test('音 空気吸収: 高音ほど・遠いほど減衰し、カットオフが下がる', () => {
  assert.ok(airAbsorptionDb(100, 8000) > airAbsorptionDb(100, 1000) * 10);
  assert.ok(Math.abs(airAbsorptionDb(100, 1000) - 0.5) < 1e-12); // 0.005dB/m * 100m
  assert.equal(airAbsorptionCutoff(0), 20000);
  const c10 = airAbsorptionCutoff(10), c100 = airAbsorptionCutoff(100), c300 = airAbsorptionCutoff(300);
  assert.ok(c10 > c100 && c100 > c300, `${c10} ${c100} ${c300}`);
  assert.ok(c100 > 4000 && c100 < 9000); // 100mで約6.5kHz
  assert.equal(airAbsorptionCutoff(100, { strength: 0 }), 20000);
});

/* ============================================================ 音: 反響IR */
test('音 反響: Sabine RT60 と手続きIR（決定的・減衰・ステレオ非相関・部屋で変わる）', () => {
  // 6x3x5, α=0.3: V=90, S=126, RT60=0.161*90/(126*0.3)
  assert.ok(Math.abs(rt60FromRoom([6, 3, 5], 0.3) - 0.161 * 90 / (126 * 0.3)) < 1e-12);
  assert.ok(rt60FromRoom([20, 8, 15], 0.15) > rt60FromRoom([4, 2.5, 3], 0.3));
  assert.ok(rt60FromRoom([6, 3, 5], 0.9) < rt60FromRoom([6, 3, 5], 0.1)); // 吸音で短く

  const ir = generateImpulseResponse({ sampleRate: 48000, roomSize: [8, 3.5, 6], absorption: 0.25 });
  assert.equal(ir.channels.length, 2);
  const [l, r] = ir.channels, n = l.length;
  assert.ok(n > 4800);
  let head = 0, tail = 0;
  for (let i = 0; i < Math.floor(n / 4); i++) head += l[i] * l[i];
  for (let i = Math.floor(3 * n / 4); i < n; i++) tail += l[i] * l[i];
  assert.ok(head > tail * 20, `head=${head} tail=${tail}`); // 指数減衰
  const ir2 = generateImpulseResponse({ sampleRate: 48000, roomSize: [8, 3.5, 6], absorption: 0.25 });
  assert.equal(l[123], ir2.channels[0][123]); // 決定的
  assert.notEqual(l[123], r[123]); // 左右非相関
  const big = generateImpulseResponse({ sampleRate: 48000, roomSize: [24, 10, 18], absorption: 0.15 });
  assert.ok(big.rt60 > ir.rt60 && big.channels[0].length > n);
  // トーン生成: 倍音つき・有限値
  const tone = toneSamples({ sampleRate: 48000, duration: 0.1, frequency: 220 });
  assert.equal(tone.length, 4800);
  assert.ok(tone.every(v => Number.isFinite(v) && Math.abs(v) <= 1));
});

/* ============================================================ 音: 一括パラメータと設定 */
test('音 空間パラメータ: 既定OFFは中立、ONで遮蔽/ドップラー/空気吸収が合成される', () => {
  const s = normalizeSpatialAudioSettings();
  assert.deepEqual([s.occlusion, s.doppler, s.reverb, s.airAbsorption], [false, false, false, false]);
  const off = spatialAudioParams({
    sourcePosition: [0, 1, -10], sourceVelocity: [0, 0, 30], listenerPosition: [0, 1, 0],
    occluders: [{ min: [-3, 0, -5.2], max: [3, 3, -4.8] }]
  });
  assert.deepEqual([off.occlusion, off.cutoff, off.gain, off.doppler], [0, 20000, 1, 1]);
  const on = spatialAudioParams({
    sourcePosition: [0, 1, -10], sourceVelocity: [0, 0, 30], listenerPosition: [0, 1, 0],
    occluders: [{ min: [-3, 0, -5.2], max: [3, 3, -4.8] }],
    settings: { occlusion: true, doppler: true, airAbsorption: true }
  });
  assert.equal(on.occlusion, 0.85);
  assert.ok(on.cutoff < 1000 && on.gain < 0.2, `cutoff=${on.cutoff} gain=${on.gain}`);
  assert.ok(on.doppler > 1.09 && on.doppler < 1.1);
  // 外部レイキャストの出口: occlusion を数値で渡す
  const ext = spatialAudioParams({ sourcePosition: [0, 0, -5], listenerPosition: [0, 0, 0], occlusion: 1, settings: { occlusion: true } });
  assert.ok(Math.abs(ext.cutoff - 350) < 1e-6);
});

/* ============================================================ 音: AudioSystem 統合（偽コンテキスト） */
function fakeCtx() {
  const param = v => ({ value: v || 0, setValueAtTime(x) { this.value = x; }, linearRampToValueAtTime(x) { this.value = x; }, setTargetAtTime(x) { this.value = x; } });
  const node = () => ({ gain: param(1), frequency: param(20000), Q: param(1), playbackRate: param(1), connect() {}, start() {}, stop() {} });
  return {
    state: 'running', currentTime: 0, sampleRate: 48000, destination: {},
    listener: { positionX: param(), positionY: param(), positionZ: param(), forwardX: param(), forwardY: param(), forwardZ: param(), upX: param(), upY: param(), upZ: param() },
    createGain: node, createBufferSource: node, createBiquadFilter: node, createConvolver: node,
    createPanner: () => Object.assign(node(), { positionX: param(), positionY: param(), positionZ: param() }),
    createBuffer: (ch, len, sr) => ({ numberOfChannels: ch, length: len, sampleRate: sr, _d: Array.from({ length: ch }, () => new Float32Array(len)), copyToChannel(d, c) { this._d[c].set(d); }, getChannelData(c) { return this._d[c]; } }),
    suspend() { this.state = 'suspended'; return Promise.resolve(); },
    resume() { this.state = 'running'; return Promise.resolve(); },
    close() { return Promise.resolve(); }
  };
}
test('音 AudioSystem: OFF時は従来構成、ONでフィルタ/反響/ドップラーが効く', () => {
  const a = new AudioSystem({ contextFactory: fakeCtx });
  a.makeTone('tone', { frequency: 220, duration: 1 });
  assert.ok(a.has('tone'));
  // 既定OFF: フィルタも反響送りも作られない（従来と同一）
  const v0 = a.play('tone', { position: [0, 1, -5], loop: true });
  assert.equal(v0.filter, null); assert.equal(v0.send, null);
  a.stop(v0);
  // ON: 壁の向こうの音源はこもって小さく、接近でピッチが上がる
  a.setSpatialAudio({ occlusion: true, doppler: true, reverb: true, airAbsorption: true, roomSize: [8, 3.5, 6] });
  a.addOccluder({ min: [-3, 0, -2.7], max: [3, 3, -2.3] });
  a.setListener([0, 1, 0], [0, 0, -1], [0, 1, 0], [0, 0, 0]);
  const v = a.play('tone', { position: [0, 1, -5], velocity: [0, 0, 34.3], loop: true });
  assert.ok(v.filter && v.occGain && v.send, '空間ノードが挿入される');
  assert.ok(v.filter.frequency.value < 1000, '壁の向こうはローパス ' + v.filter.frequency.value);
  assert.ok(v.occGain.gain.value < 0.25);
  assert.ok(v.src.playbackRate.value > 1.1, '接近ドップラー ' + v.src.playbackRate.value);
  assert.ok(a.stats().spatial.reverbReady && a.stats().spatial.rt60 > 0);
  // 壁の手前へ移動すると明るく戻る
  a.updateVoice(v, { position: [0, 1, -1], velocity: [0, 0, 0] });
  assert.ok(v.filter.frequency.value > 10000);
  assert.equal(v.src.playbackRate.value, 1);
  // 反響を切ると wet が 0
  a.setSpatialAudio({ reverb: false });
  assert.equal(a._reverb.wet.gain.value, 0);
  a.dispose();
  // 非対応環境でも例外なし
  const n = new AudioSystem();
  n.setSpatialAudio({ occlusion: true, reverb: true });
  assert.equal(n.play('x', { position: [0, 0, 0] }), null);
  n.dispose();
});

/* ============================================================ 物理: GJK距離 */
test('物理 GJK距離: 解析解と一致し、証拠点が距離を実現する', () => {
  assert.ok(Math.abs(convexDistance(sphereShape(1), [0, 0, 0], I, sphereShape(2), [5, 0, 0], I).distance - 2) < 1e-9);
  assert.ok(Math.abs(convexDistance(boxShape([1, 1, 1]), [0, 0, 0], I, boxShape([1, 1, 1]), [4, 0, 0], I).distance - 2) < 1e-9);
  // 45度回した箱の角が向く: 4 - sqrt2 - 1
  const d = convexDistance(boxShape([1, 1, 1]), [0, 0, 0], quatAxis(0, 0, 1, 45), boxShape([1, 1, 1]), [4, 0, 0], I);
  assert.ok(Math.abs(d.distance - (3 - Math.SQRT2)) < 1e-9, String(d.distance));
  assert.ok(Math.abs(convexDistance(capsuleShape(0.5, 2), [0, 0, 0], I, sphereShape(1), [0, 5, 0], I).distance - 1.5) < 1e-9);
  assert.ok(Math.abs(convexDistance(capsuleShape(0.5, 2), [0, 0, 0], I, boxShape([1, 1, 1]), [3, 0, 0], I).distance - 1.5) < 1e-9);
  const ov = convexDistance(boxShape([1, 1, 1]), [0, 0, 0], I, boxShape([1, 1, 1]), [1, 0, 0], I);
  assert.equal(ov.distance, 0); assert.equal(ov.intersect, true);
  // ランダムな形状ペア: 距離は証拠点間距離と一致し、支持点サンプルの上限以下
  let seed = 12345; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let trial = 0; trial < 40; trial++) {
    const mk = k => k === 0 ? sphereShape(0.3 + rnd()) : k === 1 ? boxShape([0.3 + rnd(), 0.3 + rnd(), 0.3 + rnd()]) : capsuleShape(0.2 + rnd() * 0.5, 0.3 + rnd());
    const A = mk(trial % 3), B = mk((trial + 1) % 3);
    const pa = [0, 0, 0], pb = [2.5 + rnd() * 2, (rnd() - 0.5) * 3, (rnd() - 0.5) * 3];
    const qa = quatAxis(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5, rnd() * 180);
    const qb = quatAxis(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5, rnd() * 180);
    const r = convexDistance(A, pa, qa, B, pb, qb);
    if (r.intersect) continue;
    const wd = Math.hypot(r.pointA[0] - r.pointB[0], r.pointA[1] - r.pointB[1], r.pointA[2] - r.pointB[2]);
    assert.ok(Math.abs(wd - r.distance) < 1e-9, `witness ${wd} vs ${r.distance}`);
    let sampled = Infinity;
    for (let s = 0; s < 2000; s++) {
      const dir = [rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1];
      const a = supportPoint(A, pa, qa, dir, [0, 0, 0]);
      const b = supportPoint(B, pb, qb, [-dir[0], -dir[1], -dir[2]], [0, 0, 0]);
      sampled = Math.min(sampled, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
    }
    assert.ok(r.distance <= sampled + 1e-9, `dist ${r.distance} > sampled ${sampled}`);
  }
});

/* ============================================================ 物理: TOI */
test('物理 sweepConvex: 細長い箱・カプセルの端、回転する角、平面のTOIが解析解と一致', () => {
  const out = {};
  const wall = boxShape([0.05, 5, 5]);
  // 板（半長2）が x:0→10、壁面 x=7.95: 中心 5.95 で接触 toi=0.595
  assert.equal(sweepConvex(boxShape([2, 0.1, 0.1]), [0, 0, 0], I, [10, 0, 0], I, wall, [8, 0, 0], I, [8, 0, 0], I, out), true);
  assert.ok(Math.abs(out.toi - 0.595) < 1e-6, String(out.toi));
  assert.ok(Math.abs(out.normal[0] + 1) < 1e-6);
  // カプセル端（半長1.5+半径0.2）: 中心 6.25 で接触 toi=0.625
  const q = quatAxis(0, 0, 1, -90);
  assert.equal(sweepConvex(capsuleShape(0.2, 1.5), [0, 0, 0], q, [10, 0, 0], q, wall, [8, 0, 0], I, [8, 0, 0], I, out), true);
  assert.ok(Math.abs(out.toi - 0.625) < 1e-6, String(out.toi));
  // 球: 中心 7.45 で接触 toi=0.745
  assert.equal(sweepConvex(sphereShape(0.5), [0, 0, 0], I, [10, 0, 0], I, wall, [8, 0, 0], I, [8, 0, 0], I, out), true);
  assert.ok(Math.abs(out.toi - 0.745) < 1e-6);
  // 外れる
  assert.equal(sweepConvex(sphereShape(0.5), [0, 6, 0], I, [10, 6, 0], I, wall, [8, 0, 0], I, [8, 0, 0], I, out), false);
  // 回転だけ: 中心固定で板が回り、角が壁へ届く
  assert.equal(sweepConvex(boxShape([2, 0.1, 0.1]), [6.5, 0, 0], quatAxis(0, 0, 1, 80), [6.5, 0, 0], I, wall, [8, 0, 0], I, [8, 0, 0], I, out), true);
  assert.ok(out.toi > 0 && out.toi < 1 && out.converged);
  // 平面: 箱（半高0.5）が y:3→-3、中心 y=0.5 で接触 toi=2.5/6
  assert.equal(sweepConvexPlane(boxShape([0.5, 0.5, 0.5]), [0, 3, 0], I, [0, -3, 0], I, [0, 1, 0], 0, out), true);
  assert.ok(Math.abs(out.toi - 2.5 / 6) < 1e-6);
});

/* ============================================================ 物理: ワールド統合 */
function plankShot(ccdShape) {
  const w = new RigidBodyWorld({ gravity: [0, 0, 0], enableSleeping: false, ccdShape });
  w.addBody({ type: 'static', shape: 'box', halfExtents: [0.05, 5, 5], position: [8, 0, 0] });
  const h = w.addBody({ shape: 'box', halfExtents: [2, 0.1, 0.1], position: [0, 0, 0], velocity: [240, 0, 0] });
  let maxEnd = -Infinity;
  for (let i = 0; i < 60; i++) { w.step(1 / 60); maxEnd = Math.max(maxEnd, w.getPosition(h)[0] + 2); }
  return { w, h, maxEnd };
}
test('物理 CCD convex: 高速の板が薄い壁をすり抜けない（芯球は突き抜ける）', () => {
  const core = plankShot('core');
  assert.ok(core.maxEnd > 8.05, '芯球近似では端が壁の向こうへ出る maxEnd=' + core.maxEnd);
  const convex = plankShot('convex');
  assert.ok(convex.maxEnd <= 7.95 + 1e-6, 'convexでは壁面で止まる maxEnd=' + convex.maxEnd);
  assert.ok(Math.abs(convex.w.getLinearVelocity(convex.h)[0]) < 0.01, '接近速度が解消される');
  assert.ok(Math.abs(convex.w.getPosition(convex.h)[0] - 5.95) < 0.01);
});
test('物理 CCD convex: カプセル端・反発・動く相手・平面でも止まる', () => {
  // カプセル端
  const w = new RigidBodyWorld({ gravity: [0, 0, 0], enableSleeping: false, ccdShape: 'convex' });
  w.addBody({ type: 'static', shape: 'box', halfExtents: [0.05, 5, 5], position: [8, 0, 0] });
  const s = Math.sin(-Math.PI / 4), c = Math.cos(-Math.PI / 4);
  const cap = w.addBody({ shape: 'capsule', radius: 0.2, halfLength: 1.5, position: [0, 0, 0], velocity: [240, 0, 0], orientation: [0, 0, s, c] });
  let maxEnd = -Infinity;
  for (let i = 0; i < 60; i++) { w.step(1 / 60); maxEnd = Math.max(maxEnd, w.getPosition(cap)[0] + 1.7); }
  assert.ok(maxEnd <= 7.95 + 1e-6, 'capsule maxEnd=' + maxEnd);
  // 反発: e=0.5 で 240 → -120
  const w2 = new RigidBodyWorld({ gravity: [0, 0, 0], enableSleeping: false, ccdShape: 'convex' });
  w2.addBody({ type: 'static', shape: 'box', halfExtents: [0.05, 5, 5], position: [8, 0, 0], restitution: 0.5 });
  const p = w2.addBody({ shape: 'box', halfExtents: [2, 0.1, 0.1], position: [0, 0, 0], velocity: [240, 0, 0], restitution: 0.5 });
  for (let i = 0; i < 6; i++) w2.step(1 / 60);
  assert.ok(Math.abs(w2.getLinearVelocity(p)[0] + 120) < 1, 'bounce vx=' + w2.getLinearVelocity(p)[0]);
  // 動く相手へ運動量が移り、すり抜けない
  const w3 = new RigidBodyWorld({ gravity: [0, 0, 0], enableSleeping: false, ccdShape: 'convex' });
  const target = w3.addBody({ shape: 'box', halfExtents: [0.5, 0.5, 0.5], position: [8, 0, 0], mass: 10 });
  const plank = w3.addBody({ shape: 'box', halfExtents: [2, 0.1, 0.1], position: [0, 0, 0], velocity: [120, 0, 0], mass: 1 });
  for (let i = 0; i < 30; i++) w3.step(1 / 60);
  assert.ok(w3.getLinearVelocity(target)[0] > 5, 'target moves');
  assert.ok(w3.getPosition(plank)[0] + 2 <= w3.getPosition(target)[0] + 0.6, 'no tunnel through dynamic body');
  // 平面へ高速落下
  const w4 = new RigidBodyWorld({ enableSleeping: false, ccdShape: 'convex' });
  w4.addBody({ type: 'static', shape: 'plane', normal: [0, 1, 0], offset: 0 });
  const b = w4.addBody({ shape: 'box', halfExtents: [1, 0.1, 0.5], position: [0, 5, 0], velocity: [0, -180, 0] });
  let minY = Infinity;
  for (let i = 0; i < 60; i++) { w4.step(1 / 60); minY = Math.min(minY, w4.getPosition(b)[1]); }
  assert.ok(minY > 0.09, 'plane minY=' + minY);
  assert.ok(Math.abs(w4.getPosition(b)[1] - 0.1) < 0.02);
});
test('物理 CCD: 既定は core（従来同一）、積み木の安定と決定性は convex でも保たれる', () => {
  assert.equal(new RigidBodyWorld().options.ccdShape, 'core');
  assert.throws(() => new RigidBodyWorld({ ccdShape: 'mesh' }), RangeError);
  const stack = ccdShape => {
    const w = new RigidBodyWorld({ ccdShape });
    w.addBody({ type: 'static', shape: 'plane', normal: [0, 1, 0], offset: 0 });
    const hs = [];
    for (let i = 0; i < 6; i++) hs.push(w.addBody({ shape: 'box', halfExtents: [0.5, 0.5, 0.5], position: [(i % 2) * 0.02, 0.5 + i * 1.02, 0] }));
    for (let i = 0; i < 300; i++) w.step(1 / 60);
    return { w, top: w.getPosition(hs[5]), sleeping: w.getStats().sleepingBodies };
  };
  const core = stack('core'), convex = stack('convex'), convex2 = stack('convex');
  assert.ok(Math.abs(core.top[1] - convex.top[1]) < 0.01, `core ${core.top[1]} convex ${convex.top[1]}`);
  assert.ok(Math.abs(convex.top[1] - 5.5) < 0.05 && convex.sleeping === 6);
  assert.equal(convex.w.stateHash(), convex2.w.stateHash()); // 決定的
});
