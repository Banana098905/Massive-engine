/*
 * 音声: WebAudio による効果音(SFX)・BGM・音量・3D 定位・一時停止。
 *
 *   const audio = new AudioSystem();                 // AudioContext は最初のユーザー操作後に audio.unlock()
 *   await audio.load('hit', 'sfx/hit.ogg');          // 同じ名前/URL は二重ロードしない（in-flight 共有）
 *   audio.play('hit', { volume: .8, position: [x,y,z] });   // 3D: PannerNode（距離減衰）
 *   audio.playMusic('bgm', { loop: true, fade: 1 });
 *   audio.setVolume('master' | 'sfx' | 'music', 0.5);  audio.pause() / resume()   // context.suspend / resume
 *   audio.setListener(position, forward, up);
 * 環境（ブラウザ以外）では AudioContext が無いので supported:false となり、全メソッドは安全な no-op（例外を出さない）。
 * テスト用に contextFactory で偽の AudioContext を注入できる。
 *
 * 空間音響の本物化（2026-12-30、すべて既定OFF。OFF時は従来と同一のノード構成・同一の音）:
 *   audio.setSpatialAudio({ occlusion: true, doppler: true, reverb: true, airAbsorption: true,
 *                           roomSize: [8, 3.5, 6], absorption: 0.3, reverbMix: 0.3 });
 *   audio.addOccluder({ min: [-3, 0, -0.2], max: [3, 3, 0.2] });   // 遮蔽する壁（AABB / 球）
 *   const v = audio.play('tone', { position: [x,y,z], velocity: [vx,vy,vz], loop: true });
 *   audio.updateVoice(v, { position, velocity });                  // 移動のたびに遮蔽/ドップラー/空気吸収を更新
 *   audio.setListener(pos, fwd, up, listenerVelocity);
 *   - 遮蔽: リスナー→音源の線分と遮蔽物（AABB/球）の交差から遮蔽量 0..1 を求め、
 *     ローパス（20kHz→350Hz の対数補間）+ 減衰（最大 -18dB）へ変換する。
 *     実シーンのメッシュ判定は occlusionProvider コールバックの出口から渡せる（エンジン側で
 *     レイキャストして 0..1 を返す）。回折（壁の端を回り込む音）は近似していない（PARTIAL）。
 *   - ドップラー: 音源/リスナー速度の視線方向成分から f' = f (c - vL) / (c - vS)（c=343m/s）。
 *     playbackRate へ反映するので、バッファ再生のピッチと長さが一緒に変わる（実物の性質どおり）。
 *   - 反響: ConvolverNode + 手続き生成インパルス応答。部屋寸法と吸音率から Sabine の
 *     RT60 = 0.161 V / (S α) を求め、指数減衰ノイズ（高域ほど速く減衰）+ 壁反射の初期タップで作る。
 *     音源/リスナー位置ごとの像音源法ではない（部屋全体で1つの残響。PARTIAL）。
 *   - 空気吸収: ISO 9613 系の近似 α ∝ f^1.7 で、距離に応じたローパスカットオフへ変換する。
 * 純粋関数（dopplerRatio / occlusionFilter / segmentOcclusion / airAbsorptionCutoff /
 * rt60FromRoom / generateImpulseResponse / spatialAudioParams）は Node でテストできる。
 */

export const SPEED_OF_SOUND = 343; // m/s（20℃の空気）

export const SPATIAL_AUDIO_STATUS = Object.freeze({
  occlusion: 'PARTIAL',   // AABB/球の線分判定 + ローパス/減衰。回折・材質ごとの周波数特性は未対応
  doppler: 'IMPLEMENTED', // 視線方向速度から厳密な比。playbackRate 反映
  reverb: 'PARTIAL',      // Sabine RT60 の手続きIR。位置依存の像音源法ではない
  airAbsorption: 'PARTIAL', // α∝f^1.7 近似をカットオフへ変換（湿度・温度の出口は強さで代用）
  note: 'すべて既定OFF。OFF時は従来の HRTF 距離減衰のみと同一。実音は未確認（NOT VERIFIED）'
});

export const DEFAULT_SPATIAL_AUDIO_SETTINGS = Object.freeze({
  occlusion: false, occlusionStrength: 1,
  doppler: false, dopplerStrength: 1,
  reverb: false, reverbMix: 0.25, roomSize: Object.freeze([6, 3, 5]), absorption: 0.3,
  airAbsorption: false, airStrength: 1,
  speedOfSound: SPEED_OF_SOUND
});

const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
const fin = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** 空間音響設定の正規化（未知キーは無視、数値は安全な範囲へ）。既定はすべてOFF。 */
export function normalizeSpatialAudioSettings(o = {}) {
  const d = DEFAULT_SPATIAL_AUDIO_SETTINGS, s = o && typeof o === 'object' ? o : {};
  const room = Array.isArray(s.roomSize) && s.roomSize.length >= 3 ? s.roomSize : d.roomSize;
  return {
    occlusion: !!s.occlusion, occlusionStrength: clamp(fin(s.occlusionStrength, d.occlusionStrength), 0, 3),
    doppler: !!s.doppler, dopplerStrength: clamp(fin(s.dopplerStrength, d.dopplerStrength), 0, 4),
    reverb: !!s.reverb, reverbMix: clamp(fin(s.reverbMix, d.reverbMix), 0, 1),
    roomSize: [clamp(fin(room[0], 6), 0.5, 200), clamp(fin(room[1], 3), 0.5, 100), clamp(fin(room[2], 5), 0.5, 200)],
    absorption: clamp(fin(s.absorption, d.absorption), 0.01, 1),
    airAbsorption: !!s.airAbsorption, airStrength: clamp(fin(s.airStrength, d.airStrength), 0, 5),
    speedOfSound: clamp(fin(s.speedOfSound, d.speedOfSound), 50, 2000)
  };
}

/**
 * ドップラー比 f'/f。音の進む向き（音源→リスナー）への速度成分で決まる。
 * 音源がリスナーへ近づくほど高く、遠ざかるほど低い。リスナーが音源へ近づいても高い。
 * 超音速接近で分母が 0 以下になる場合は maxRatio で頭打ち（衝撃波は扱わない）。
 */
export function dopplerRatio({ sourcePosition = [0, 0, 0], sourceVelocity = [0, 0, 0], listenerPosition = [0, 0, 0], listenerVelocity = [0, 0, 0], speedOfSound = SPEED_OF_SOUND, maxRatio = 4 } = {}) {
  const dx = listenerPosition[0] - sourcePosition[0], dy = listenerPosition[1] - sourcePosition[1], dz = listenerPosition[2] - sourcePosition[2];
  const dist = Math.hypot(dx, dy, dz);
  if (!(dist > 1e-9)) return 1;
  const ux = dx / dist, uy = dy / dist, uz = dz / dist;
  const vS = sourceVelocity[0] * ux + sourceVelocity[1] * uy + sourceVelocity[2] * uz;   // +: リスナーへ接近
  const vL = listenerVelocity[0] * ux + listenerVelocity[1] * uy + listenerVelocity[2] * uz; // +: 音源から遠ざかる
  const c = clamp(fin(speedOfSound, SPEED_OF_SOUND), 1, 10000);
  const den = c - vS;
  if (den <= c * 0.02) return clamp(fin(maxRatio, 4), 1, 16);
  return clamp((c - vL) / den, 1 / clamp(fin(maxRatio, 4), 1, 16), clamp(fin(maxRatio, 4), 1, 16));
}

/**
 * 空気吸収による減衰量 [dB]。ISO 9613 の代表値（20℃・湿度70%付近で
 * 1kHz≈0.005dB/m、8kHz≈0.08dB/m、16kHz≈0.3dB/m）を α = 0.005*(f/1000)^1.7 dB/m で近似。
 */
export function airAbsorptionDb(distance, frequency, strength = 1) {
  const d = Math.max(0, fin(distance, 0)), f = Math.max(0, fin(frequency, 0));
  return d * clamp(fin(strength, 1), 0, 10) * 0.005 * Math.pow(f / 1000, 1.7);
}

/** 空気吸収をローパスのカットオフへ変換: 減衰が lossDb（既定12dB）になる周波数。近い距離では 20kHz（実質OFF）。 */
export function airAbsorptionCutoff(distance, { strength = 1, lossDb = 12 } = {}) {
  const d = Math.max(0, fin(distance, 0)) * clamp(fin(strength, 1), 0, 10);
  if (d <= 1e-9) return 20000;
  const f = 1000 * Math.pow(Math.max(0.1, fin(lossDb, 12)) / (0.005 * d), 1 / 1.7);
  return clamp(f, 300, 20000);
}

/**
 * 遮蔽量 0..1 → ローパスカットオフとゲイン。
 * カットオフは対数補間（0:20kHz → 1:minCutoff 350Hz）、ゲインは最大 maxLossDb の減衰。
 * strength は遮蔽量への倍率（0で無効、1で標準、>1で強くこもる）。
 */
export function occlusionFilter(occlusion, { strength = 1, minCutoff = 350, maxLossDb = 18 } = {}) {
  const occ = clamp(fin(occlusion, 0) * clamp(fin(strength, 1), 0, 3), 0, 1);
  const lo = clamp(fin(minCutoff, 350), 50, 20000);
  const cutoff = 20000 * Math.pow(lo / 20000, occ);
  const gain = Math.pow(10, -clamp(fin(maxLossDb, 18), 0, 60) * occ / 20);
  return { occlusion: occ, cutoff, gain };
}

/** 線分 from→to と AABB の交差（スラブ法）。区間 (0,1) の内側で交われば true（端点接触は遮蔽に数えない）。 */
function segmentHitsAABB(from, to, min, max) {
  let t0 = 0, t1 = 1;
  for (let k = 0; k < 3; k++) {
    const d = to[k] - from[k];
    if (Math.abs(d) < 1e-12) { if (from[k] < min[k] || from[k] > max[k]) return false; continue; }
    let a = (min[k] - from[k]) / d, b = (max[k] - from[k]) / d;
    if (a > b) { const x = a; a = b; b = x; }
    if (a > t0) t0 = a; if (b < t1) t1 = b;
    if (t0 >= t1) return false;
  }
  return t1 > 0.001 && t0 < 0.999 && t1 - t0 > 1e-6;
}
function segmentHitsSphere(from, to, center, radius) {
  const dx = to[0] - from[0], dy = to[1] - from[1], dz = to[2] - from[2];
  const fx = from[0] - center[0], fy = from[1] - center[1], fz = from[2] - center[2];
  const a = dx * dx + dy * dy + dz * dz; if (!(a > 1e-18)) return false;
  const b = 2 * (fx * dx + fy * dy + fz * dz), c = fx * fx + fy * fy + fz * fz - radius * radius;
  const disc = b * b - 4 * a * c; if (disc < 0) return false;
  const sq = Math.sqrt(disc), tA = (-b - sq) / (2 * a), tB = (-b + sq) / (2 * a);
  return tB > 0.001 && tA < 0.999 && tB - Math.max(tA, 0) > 1e-6;
}

/**
 * リスナー→音源の直線が遮蔽物にどれだけ遮られるか 0..1。
 * occluders: { min:[x,y,z], max:[x,y,z], occlusion?:0..1 }（AABB）または
 *            { center:[x,y,z], radius, occlusion?:0..1 }（球）。既定の1枚あたり遮蔽は 0.85。
 * 複数枚は透過率の積 1-Π(1-a_i) で合成（壁2枚でほぼ完全にこもる）。
 */
export function segmentOcclusion(from, to, occluders = []) {
  let transmit = 1, hits = 0;
  for (const o of occluders || []) {
    if (!o) continue;
    const hit = (o.min && o.max) ? segmentHitsAABB(from, to, o.min, o.max)
      : (o.center && o.radius > 0) ? segmentHitsSphere(from, to, o.center, o.radius) : false;
    if (!hit) continue;
    hits++;
    transmit *= 1 - clamp(fin(o.occlusion, 0.85), 0, 1);
  }
  return { occlusion: clamp(1 - transmit, 0, 1), hits };
}

/** Sabine の残響時間 RT60 [秒]: 0.161 * 体積 / (表面積 * 平均吸音率)。 */
export function rt60FromRoom(roomSize = [6, 3, 5], absorption = 0.3) {
  const [w, h, d] = [Math.max(0.1, fin(roomSize[0], 6)), Math.max(0.1, fin(roomSize[1], 3)), Math.max(0.1, fin(roomSize[2], 5))];
  const V = w * h * d, S = 2 * (w * h + w * d + h * d);
  return 0.161 * V / (S * clamp(fin(absorption, 0.3), 0.01, 1));
}

function mulberry32(seed) {
  let a = (seed >>> 0) || 1;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/**
 * 手続き生成インパルス応答（決定的 seed）。
 * - 拡散残響: 指数減衰（RT60 で -60dB）する白色ノイズ。高域ほど速く減衰するよう
 *   時変1次ローパス（カットオフ 12kHz→700Hz）をかける（壁・空気の吸収の近似）。
 * - 初期反射: 部屋寸法から壁往復の遅延（寸法/c, 2*寸法/c）に弱いタップを置く近似。
 *   音源/リスナー位置ごとの像音源法ではない。
 * - 左右は別 seed + タップ遅延の微差で非相関化（ステレオの広がり）。
 * エネルギーは RT60 に比例させて正規化（長い残響ほど総量が多い）。
 */
export function generateImpulseResponse({ sampleRate = 48000, roomSize = [6, 3, 5], absorption = 0.3, duration = null, seed = 1, channels = 2 } = {}) {
  const sr = clamp(Math.round(fin(sampleRate, 48000)), 8000, 192000);
  const rt60 = rt60FromRoom(roomSize, absorption);
  const dur = clamp(fin(duration, Math.min(Math.max(rt60, 0.15), 4)), 0.05, 8);
  const len = Math.max(1, Math.round(sr * dur));
  const abs = clamp(fin(absorption, 0.3), 0.01, 1);
  const out = [];
  for (let ch = 0; ch < clamp(Math.round(fin(channels, 2)), 1, 2); ch++) {
    const rnd = mulberry32((seed >>> 0) + ch * 0x9E3779B9);
    const buf = new Float32Array(len);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const env = Math.exp(-6.907755 * t / rt60); // RT60 で -60dB
      const fc = 700 + 11300 * Math.exp(-3 * t / rt60); // 高域の速い減衰
      const a = 1 - Math.exp(-2 * Math.PI * fc / sr);
      lp += a * ((rnd() * 2 - 1) - lp);
      buf[i] = lp * env;
    }
    // 初期反射タップ（壁の往復遅延の近似。左右で 7% ずらす）
    const dims = [fin(roomSize[0], 6), fin(roomSize[1], 3), fin(roomSize[2], 5)];
    for (const dim of dims) {
      for (const [mult, g] of [[1, 0.55], [2, 0.3]]) {
        const delay = Math.round(sr * (dim * mult / SPEED_OF_SOUND) * (ch ? 1.07 : 1));
        if (delay < len) buf[delay] += (1 - abs) * g / Math.sqrt(Math.max(0.5, dim));
      }
    }
    // エネルギー正規化: Σx² = 0.35 * clamp(rt60, 0.2, 3)
    let e = 0; for (let i = 0; i < len; i++) e += buf[i] * buf[i];
    const target = 0.35 * clamp(rt60, 0.2, 3);
    const scale = e > 0 ? Math.sqrt(target / e) : 0;
    for (let i = 0; i < len; i++) buf[i] *= scale;
    out.push(buf);
  }
  return { sampleRate: sr, duration: dur, rt60, channels: out };
}

/**
 * 空間音響パラメータの一括計算（純粋関数）。
 * occlusion を数値で渡すと遮蔽物の線分判定を省略する（外部レイキャストの結果を入れる出口）。
 * 戻り値: { distance, occlusion, cutoff[Hz], gain, doppler }。OFF の項目は中立値
 * （occlusion 0 / cutoff 20000 / gain 1 / doppler 1）。
 */
export function spatialAudioParams({ sourcePosition = [0, 0, 0], sourceVelocity = [0, 0, 0], listenerPosition = [0, 0, 0], listenerVelocity = [0, 0, 0], occluders = [], occlusion = null, settings = null } = {}) {
  const s = normalizeSpatialAudioSettings(settings || {});
  const distance = Math.hypot(sourcePosition[0] - listenerPosition[0], sourcePosition[1] - listenerPosition[1], sourcePosition[2] - listenerPosition[2]);
  let occ = 0, cutoff = 20000, gain = 1, doppler = 1;
  if (s.occlusion) {
    occ = occlusion === null || occlusion === undefined
      ? segmentOcclusion(listenerPosition, sourcePosition, occluders).occlusion
      : clamp(fin(occlusion, 0), 0, 1);
    const f = occlusionFilter(occ, { strength: s.occlusionStrength });
    occ = f.occlusion; cutoff = Math.min(cutoff, f.cutoff); gain = f.gain;
  }
  if (s.airAbsorption) cutoff = Math.min(cutoff, airAbsorptionCutoff(distance, { strength: s.airStrength }));
  if (s.doppler) {
    const r = dopplerRatio({ sourcePosition, sourceVelocity, listenerPosition, listenerVelocity, speedOfSound: s.speedOfSound });
    doppler = Math.pow(r, s.dopplerStrength);
  }
  return { distance, occlusion: occ, cutoff, gain, doppler };
}

/** 倍音つきトーンのサンプル生成（外部ファイルなしの確認用音源。ローパスの効きが分かるよう倍音を含む）。 */
export function toneSamples({ sampleRate = 48000, duration = 2, frequency = 220, harmonics = 10, noise = 0, seed = 7 } = {}) {
  const sr = clamp(Math.round(fin(sampleRate, 48000)), 8000, 192000);
  const len = Math.max(1, Math.round(sr * clamp(fin(duration, 2), 0.01, 30)));
  const f0 = clamp(fin(frequency, 220), 10, 12000), nh = clamp(Math.round(fin(harmonics, 10)), 1, 64);
  const nz = clamp(fin(noise, 0), 0, 1), rnd = mulberry32(seed >>> 0);
  const out = new Float32Array(len);
  let norm = 0; for (let h = 1; h <= nh; h++) norm += 1 / h;
  for (let i = 0; i < len; i++) {
    const t = i / sr; let v = 0;
    for (let h = 1; h <= nh; h++) { const f = f0 * h; if (f >= sr / 2) break; v += Math.sin(2 * Math.PI * f * t) / h; }
    out[i] = (v / norm) * (1 - nz) + (rnd() * 2 - 1) * nz * 0.5;
  }
  // ループ境界のクリック防止に短いフェード
  const fade = Math.min(Math.floor(sr * 0.005), Math.floor(len / 4));
  for (let i = 0; i < fade; i++) { const g = i / fade; out[i] *= g; out[len - 1 - i] *= g; }
  return out;
}

export class AudioSystem {
  constructor({ contextFactory = null, maxVoices = 64, spatial = null, occluders = [] } = {}) {
    this.ctx = null; this.supported = false; this.buffers = new Map(); this._loading = new Map(); this.maxVoices = maxVoices;
    this.voices = new Set(); this.music = null; this.volumes = { master: 1, sfx: 1, music: 1 }; this.stolen = 0; this.played = 0; this.dropped = 0;
    this.spatial = normalizeSpatialAudioSettings(spatial || {});
    this.occluders = Array.isArray(occluders) ? occluders.slice() : [];
    this.occlusionProvider = null;
    this.listenerState = { position: [0, 0, 0], velocity: [0, 0, 0] };
    this._reverb = null; this._reverbKey = '';
    try {
      const make = contextFactory || (typeof AudioContext !== 'undefined' ? () => new AudioContext() : (typeof webkitAudioContext !== 'undefined' ? () => new webkitAudioContext() : null));
      if (make) { this.ctx = make(); this.supported = true; this._buildGraph(); }
    } catch (_) { this.ctx = null; this.supported = false; }
  }
  _buildGraph() {
    const c = this.ctx; this.master = c.createGain(); this.sfxBus = c.createGain(); this.musicBus = c.createGain();
    this.sfxBus.connect(this.master); this.musicBus.connect(this.master); this.master.connect(c.destination);
  }
  /** ブラウザの自動再生制限の解除（ユーザー操作のイベントハンドラ内で呼ぶ）。 */
  unlock() { if (this.ctx && this.ctx.state === 'suspended' && !this._paused) return this.ctx.resume(); return Promise.resolve(); }
  setVolume(bus, v) {
    if (!(bus in this.volumes)) throw new RangeError('bus は master / sfx / music'); v = Math.max(0, +v || 0); this.volumes[bus] = v;
    if (this.ctx) { const g = bus === 'master' ? this.master : bus === 'sfx' ? this.sfxBus : this.musicBus; g.gain.value = v; }
    return this;
  }
  /** 取得済みバッファを登録する（decodeAudioData 済み）。 */
  add(name, buffer) { this.buffers.set(name, buffer); return this; }
  load(name, url) {
    if (this.buffers.has(name)) return Promise.resolve(this.buffers.get(name));
    if (this._loading.has(name)) return this._loading.get(name);
    if (!this.supported) return Promise.resolve(null);
    const p = fetch(url).then(r => { if (!r.ok) throw new Error('音声の読み込み失敗 ' + r.status + ': ' + url); return r.arrayBuffer(); })
      .then(ab => this.ctx.decodeAudioData(ab)).then(buf => { this.buffers.set(name, buf); this._loading.delete(name); return buf; })
      .catch(e => { this._loading.delete(name); throw e; });
    this._loading.set(name, p); return p;
  }
  has(name) { return this.buffers.has(name); }

  /* ------------------------------------------------ 空間音響（既定OFF） */
  /** 空間音響設定を部分更新する（遮蔽/ドップラー/反響/空気吸収の ON/OFF と強さ、部屋の出口）。 */
  setSpatialAudio(partial = {}) {
    this.spatial = normalizeSpatialAudioSettings(Object.assign({}, this.spatial, partial || {}));
    if (this.spatial.reverb) this._ensureReverb();
    if (this._reverb) this._reverb.wet.gain.value = this.spatial.reverb ? this.spatial.reverbMix : 0;
    for (const v of this.voices) if (v.filter || v.send) this._applySpatial(v);
    return Object.assign({}, this.spatial, { roomSize: this.spatial.roomSize.slice() });
  }
  /** 遮蔽物を追加（{min,max} の AABB または {center,radius} の球。occlusion で1枚の遮蔽量）。 */
  addOccluder(o) {
    if (!o || !((o.min && o.max) || (o.center && o.radius > 0))) throw new TypeError('addOccluder: {min,max} か {center,radius} が必要です。');
    this.occluders.push(o); return this;
  }
  clearOccluders() { this.occluders.length = 0; return this; }
  /** 外部レイキャストで遮蔽量 0..1 を返す関数 (listenerPos, sourcePos) => 0..1。null で内蔵判定に戻る。 */
  setOcclusionProvider(fn) { this.occlusionProvider = typeof fn === 'function' ? fn : null; return this; }
  _spatialOn() { const s = this.spatial; return s.occlusion || s.doppler || s.airAbsorption || s.reverb; }
  _ensureReverb() {
    if (!this.supported || !this.ctx.createConvolver || !this.ctx.createBuffer) return null;
    const s = this.spatial, key = s.roomSize.join('x') + '/' + s.absorption;
    if (!this._reverb) {
      const conv = this.ctx.createConvolver(), wet = this.ctx.createGain();
      wet.gain.value = s.reverbMix; conv.connect(wet); wet.connect(this.sfxBus);
      this._reverb = { conv, wet };
    }
    if (key !== this._reverbKey) {
      const ir = generateImpulseResponse({ sampleRate: this.ctx.sampleRate || 48000, roomSize: s.roomSize, absorption: s.absorption });
      const buf = this.ctx.createBuffer(ir.channels.length, ir.channels[0].length, ir.sampleRate);
      for (let ch = 0; ch < ir.channels.length; ch++) {
        if (buf.copyToChannel) buf.copyToChannel(ir.channels[ch], ch);
        else if (buf.getChannelData) buf.getChannelData(ch).set(ir.channels[ch]);
      }
      this._reverb.conv.buffer = buf; this._reverbKey = key; this._reverb.rt60 = ir.rt60;
    }
    return this._reverb;
  }
  _applySpatial(v) {
    if (!v || !v.position) return null;
    const occ = this.occlusionProvider ? this.occlusionProvider(this.listenerState.position, v.position) : null;
    const p = spatialAudioParams({
      sourcePosition: v.position, sourceVelocity: v.velocity || [0, 0, 0],
      listenerPosition: this.listenerState.position, listenerVelocity: this.listenerState.velocity,
      occluders: this.occluders, occlusion: occ, settings: this.spatial
    });
    v.spatialParams = p;
    if (!this.supported) return p;
    const t = this.ctx.currentTime || 0, smooth = (param, value) => {
      if (param.setTargetAtTime) param.setTargetAtTime(value, t, 0.03); else param.value = value;
    };
    if (v.filter) smooth(v.filter.frequency, p.cutoff);
    if (v.occGain) smooth(v.occGain.gain, p.gain);
    if (v.src && v.src.playbackRate) smooth(v.src.playbackRate, (v.baseRate || 1) * p.doppler);
    return p;
  }
  /** 移動する音源の位置・速度を更新し、遮蔽/ドップラー/空気吸収を反映する。 */
  updateVoice(voice, { position = null, velocity = null } = {}) {
    if (!voice) return this;
    if (position) { voice.position = position.slice(); if (voice.panner) this._setPos(voice.panner, position); }
    if (velocity) voice.velocity = velocity.slice();
    if (voice.filter || voice.send || this.spatial.doppler) this._applySpatial(voice);
    return this;
  }
  /** 倍音トーンを手続き生成して登録する（外部ファイルなし。遮蔽・反響の確認用）。 */
  makeTone(name, opts = {}) {
    if (!this.supported || !this.ctx.createBuffer) return null;
    const sr = this.ctx.sampleRate || 48000;
    const samples = toneSamples(Object.assign({ sampleRate: sr }, opts));
    const buf = this.ctx.createBuffer(1, samples.length, sr);
    if (buf.copyToChannel) buf.copyToChannel(samples, 0); else if (buf.getChannelData) buf.getChannelData(0).set(samples);
    this.add(name, buf); return buf;
  }

  _start(name, o, bus) {
    if (!this.supported) return null; const buf = this.buffers.get(name); if (!buf) return null;
    if (this.voices.size >= this.maxVoices) { // 同時発音上限: 最古の声を止める
      const oldest = this.voices.values().next().value; this._stopVoice(oldest); this.stolen++;
    }
    const c = this.ctx, src = c.createBufferSource(); src.buffer = buf; src.loop = !!o.loop; if (o.rate) src.playbackRate.value = o.rate;
    const g = c.createGain(); g.gain.value = o.volume === undefined ? 1 : o.volume; let node = g, panner = null;
    src.connect(g);
    // 空間音響が有効な位置つき再生だけ、ローパス+遮蔽ゲインを挿入する（OFF時は従来と同一構成）
    let filter = null, occGain = null, send = null;
    const spatial = !!(o.position && this._spatialOn());
    if (spatial && (this.spatial.occlusion || this.spatial.airAbsorption) && c.createBiquadFilter) {
      filter = c.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 20000; if (filter.Q) filter.Q.value = 0.5;
      occGain = c.createGain(); g.connect(filter); filter.connect(occGain); node = occGain;
    }
    if (o.position && c.createPanner) {
      panner = c.createPanner(); panner.panningModel = 'HRTF'; panner.distanceModel = 'inverse'; panner.refDistance = o.refDistance || 1; panner.maxDistance = o.maxDistance || 100; panner.rolloffFactor = o.rolloff === undefined ? 1 : o.rolloff;
      this._setPos(panner, o.position); node.connect(panner); node = panner;
    }
    node.connect(bus);
    if (spatial && this.spatial.reverb) {
      const rev = this._ensureReverb();
      if (rev) { send = c.createGain(); send.gain.value = o.reverbSend === undefined ? 1 : o.reverbSend; node.connect(send); send.connect(rev.conv); }
    }
    const v = { src, gain: g, panner, name, filter, occGain, send, baseRate: o.rate || 1,
      position: o.position ? o.position.slice() : null, velocity: o.velocity ? o.velocity.slice() : [0, 0, 0], spatialParams: null };
    this.voices.add(v);
    if (spatial) this._applySpatial(v);
    src.onended = () => { this.voices.delete(v); };
    src.start(0, o.offset || 0); this.played++; return v;
  }
  _setPos(p, pos) { if (p.positionX) { p.positionX.value = pos[0]; p.positionY.value = pos[1]; p.positionZ.value = pos[2]; } else if (p.setPosition) p.setPosition(pos[0], pos[1], pos[2]); }
  _stopVoice(v) { try { v.src.stop(); } catch (_) {} v.src.onended = null; this.voices.delete(v); }
  play(name, o = {}) { return this._start(name, o, this.sfxBus); }
  stop(voice) { if (voice) this._stopVoice(voice); return this; }
  playMusic(name, { loop = true, volume = 1, fade = 0 } = {}) {
    if (!this.supported) return null; this.stopMusic(0);
    const v = this._start(name, { loop, volume: fade > 0 ? 0 : volume }, this.musicBus); if (!v) return null; this.music = v;
    if (fade > 0) { const t = this.ctx.currentTime; v.gain.gain.setValueAtTime(0, t); v.gain.gain.linearRampToValueAtTime(volume, t + fade); }
    return v;
  }
  stopMusic(fade = 0) {
    const v = this.music; if (!v) return this; this.music = null;
    if (fade > 0 && this.supported) { const t = this.ctx.currentTime; v.gain.gain.setValueAtTime(v.gain.gain.value, t); v.gain.gain.linearRampToValueAtTime(0, t + fade); try { v.src.stop(t + fade); } catch (_) {} }
    else this._stopVoice(v);
    return this;
  }
  setPosition(voice, pos, velocity = null) {
    if (!voice) return this;
    if (voice.panner) this._setPos(voice.panner, pos);
    voice.position = pos ? pos.slice() : null;
    if (velocity) voice.velocity = velocity.slice();
    if (voice.filter || voice.send || this.spatial.doppler) this._applySpatial(voice);
    return this;
  }
  setListener(pos, fwd = [0, 0, -1], up = [0, 1, 0], velocity = null) {
    this.listenerState.position = pos.slice();
    if (velocity) this.listenerState.velocity = velocity.slice();
    if (!this.supported) return this; const l = this.ctx.listener;
    if (l.positionX) { l.positionX.value = pos[0]; l.positionY.value = pos[1]; l.positionZ.value = pos[2]; l.forwardX.value = fwd[0]; l.forwardY.value = fwd[1]; l.forwardZ.value = fwd[2]; l.upX.value = up[0]; l.upY.value = up[1]; l.upZ.value = up[2]; }
    else { if (l.setPosition) l.setPosition(pos[0], pos[1], pos[2]); if (l.setOrientation) l.setOrientation(fwd[0], fwd[1], fwd[2], up[0], up[1], up[2]); }
    if (this._spatialOn()) for (const v of this.voices) if (v.filter || v.send || this.spatial.doppler) this._applySpatial(v);
    return this;
  }
  /** 全体を一時停止（ゲームのポーズ）。再生位置は保たれる。 */
  pause() { this._paused = true; return this.ctx && this.ctx.suspend ? this.ctx.suspend() : Promise.resolve(); }
  resume() { this._paused = false; return this.ctx && this.ctx.resume ? this.ctx.resume() : Promise.resolve(); }
  get paused() { return !!this._paused; }
  stats() {
    return { supported: this.supported, voices: this.voices.size, buffers: this.buffers.size, played: this.played, stolen: this.stolen,
      state: this.ctx ? this.ctx.state : 'unsupported',
      spatial: { occlusion: this.spatial.occlusion, doppler: this.spatial.doppler, reverb: this.spatial.reverb,
        airAbsorption: this.spatial.airAbsorption, occluders: this.occluders.length,
        reverbReady: !!this._reverb, rt60: this._reverb ? (this._reverb.rt60 || null) : null } };
  }
  dispose() { for (const v of Array.from(this.voices)) this._stopVoice(v); this.music = null; if (this.ctx && this.ctx.close) this.ctx.close().catch(() => {}); this.ctx = null; this.supported = false; this.buffers.clear(); this._reverb = null; }
}
