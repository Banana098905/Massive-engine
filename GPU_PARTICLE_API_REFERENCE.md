> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU PARTICLE API REFERENCE（P3-B）

対象: `src/gpu-particles.js`。公開名は `src/index.js` から `MassiveEngine.*` として利用できます。
WebGPU Compute が必要です（WebGL2 は `E_BACKEND_UNSUPPORTED`）。

## 1. クイックスタート

```js
const engine = new MassiveEngine.Engine({ canvas, backend: 'webgpu' });
await engine.initializeAsync();

const particles = await engine.particles.create({
  maxParticles: 10000,
  preset: 'fire',                    // 省略可
  emitter: { shape: 'sphere', emissionRate: 500 },
  simulation: { gravity: [0, -9.81, 0] }
});

particles.play();
// 毎フレーム: engine が自動で particles.update(dt) を呼ぶ（engine.addSystem 済み）
```

## 2. ParticleManager（`engine.particles`）

| メンバ | 説明 |
|---|---|
| `create(config)` → `Promise<GPUParticleSystem>` | システムを作成。WebGPU のみ。 |
| `supported` | 現在のバックエンドで GPU Particle が使えるか |
| `count` | 生存システム数 |
| `systems` | `Set<GPUParticleSystem>` |
| `dispose()` | 全システムを破棄（冪等） |

```js
engine.particles.supported; // WebGPU: true / WebGL2: false
```

`maxParticles` や `workgroupSize` を変える場合はシステムを作り直します。

## 3. GPUParticleSystem

### 操作

| メソッド | 説明 |
|---|---|
| `play()` | 更新と描画を再開（`running = true`, `visible = true`） |
| `pause()` | 更新を停止。粒子は描画されたまま |
| `stop()` | 更新と描画を停止（粒子は保持） |
| `reset()` | 全粒子を消去し、spawn cursor / アキュムレータを 0 に戻す |
| `burst(count)` | 次の更新で追加発生する数を積む |
| `setEmissionRate(rate)` | 発生率を変更（即時反映） |
| `updateConfiguration(partial)` | 設定の部分更新（下記） |
| `readStats()` → `Promise<{active, emitted, capacity}>` | Control buffer の 8 bytes を明示的に readback |
| `readParticles({offset, size})` → `Promise<Uint8Array>` | デバッグ/検証用の粒子 readback（描画経路では使わない） |
| `uploadParticles(data, offset)` | 初期状態の直接アップロード（テスト・ベンチ用） |
| `enableGpuTiming()` / `readGpuTimeMs()` | timestamp-query が使える場合の GPU 時間 |
| `dispose()` | 解放（冪等） |

### プロパティ

| 名前 | 内容 |
|---|---|
| `capacity` | 最大粒子数 |
| `bufferBytes` | 粒子+Control+uniform の GPU バイト数 |
| `running` / `visible` / `disposed` | 状態 |
| `emitter` | `GPUParticleEmitter` |
| `buffer` | `GPUParticleBuffer` |
| `simulation` | `GPUParticleSimulation` |
| `renderer` | `GPUParticleRenderer` |
| `material` | `GPUParticleMaterial` |
| `configuration` | `GPUParticleConfiguration` |
| `stats` | `{capacity, active, emitted, frames, dispatches, invocations, uploadBytes, readbackBytes, gpuTimeMs, lastDt, running, visible}` |

`stats.active` / `emitted` は `readStats()` を呼んだときだけ更新されます（不要な同期を避けるため）。

### updateConfiguration の制限

- 変更可: emitter（shape, rate, speed, lifetime, size, color, gravity 以外の加速度 など）、simulation（gravity, drag, maxDelta, fixedTimeStep, maxSubSteps）、material
- 変更不可（再作成が必要）: `maxParticles`, `simulation.workgroupSize` → `E_PARTICLE_CONFIG`

## 4. Emitter 設定

`config.emitter`:

| キー | 既定 | 説明 |
|---|---|---|
| `shape` | `'point'` | `'point' \| 'sphere' \| 'box' \| 'cone'` |
| `position` | `[0,0,0]` | 放出原点 |
| `direction` | `[0,1,0]` | 初期方向（0 ベクトル不可） |
| `angle` | `0` | 方向の広がり（ラジアン、0〜π/2） |
| `radius` | `1` | Sphere / Cone の半径 |
| `extents` | `[1,1,1]` | Box の半サイズ |
| `height` | `1` | Cone の高さ |
| `emissionRate` | `100` | 粒子/秒 |
| `burstCount` | `0` | 予約（`burst()` を使用） |
| `speed` | `[1,2]` | 初速の範囲 |
| `lifetime` | `[1,2]` | 寿命の範囲（秒、正） |
| `size` | `[0.05,0.1]` | サイズの範囲（ワールド単位） |
| `color` | `[1,1,1,1]` | 数値 / hex / `[r,g,b(,a)]` |
| `acceleration` | `[0,0,0]` | 粒子ごとの加速度 |
| `rotationSpeed` | `[-1,1]` | 回転速度の範囲（負可） |
| `seed` | `12345` | u32 の乱数 seed |

## 5. Simulation 設定

`config.simulation`:

| キー | 既定 | 説明 |
|---|---|---|
| `gravity` | `[0,-9.81,0]` | 重力加速度 |
| `drag` | `0` | 速度減衰（1/s） |
| `workgroupSize` | `64` | Compute の workgroup（作成時固定） |
| `maxDelta` | `0.05` | 1 フレームの dt 上限（秒） |
| `fixedTimeStep` | `0` | 0 なら可変 dt。>0 で固定ステップ |
| `maxSubSteps` | `4` | 固定ステップ時の最大分割数 |

## 6. Material 設定

`config.material`:

| キー | 既定 | 説明 |
|---|---|---|
| `texture` | `null` | `Texture`。UV は quad の 0..1 |
| `blending` | `'alpha'` | `'alpha'`（通常合成）/ `'additive'`（加算） |
| `depthTest` | `true` | シーン深度と比較 |
| `depthWrite` | `false` | 深度書き込み |

## 7. Presets

```js
MassiveEngine.PARTICLE_PRESET_NAMES;       // ['fire','smoke','sparks','magic','dust','rain']
MassiveEngine.PARTICLE_PRESETS.fire;       // frozen な設定データ
MassiveEngine.getParticlePreset('sparks'); // 複製を返す
await engine.particles.create({ maxParticles: 4096, preset: 'rain' });
```

ユーザー設定はプリセットより優先されます（`emitter`, `simulation`, `material` をマージ）。
詳細は `PARTICLE_PRESETS.md`。

## 8. 低レベル API

| クラス / 関数 | 用途 |
|---|---|
| `GPUParticleConfiguration` | 正規化済み設定。`with(partial)` で新しい設定 |
| `GPUParticleEmitter` | `sampleSpawn(index, serial, seedBase)` は WGSL と同じ PCG の JS ミラー |
| `GPUParticleBuffer` | `upload` / `read` / `readStats` / `bytes` |
| `GPUParticleSimulation` | `dispatch(dt, spawnCount, spawnBase, {repeat, timestamps})` / `reset` / `enableTiming` |
| `GPUParticleRenderer` | `encode(pass, camera)` / `setMaterial` |
| `GPUParticleMaterial` | `update(partial)` |
| `PARTICLE_SHAPES`, `PARTICLE_STRIDE`, `PARTICLE_DEFAULTS` | 定数 |
| `normalizeParticleConfig(input, base)` | 検証・マージ |
| `pcgHash(v)` | WGSL と同じ PCG ハッシュ |
| `stepParticlesCPU(data, capacity, dt, {gravity, drag})` | 更新部分の JS ミラー（ベンチ・単体テスト用） |

## 9. エラーコード

| コード | 意味 |
|---|---|
| `E_BACKEND_UNSUPPORTED` | WebGL2 など GPU Compute 非対応 |
| `E_BACKEND_NOT_READY` | バックエンド初期化前 |
| `E_BUFFER_LIMIT` | `maxParticles * 80` が GPU 上限を超過 |
| `E_PARTICLE_CONFIG` | 再作成が必要な設定変更 |
| `E_DEVICE_LOST` | デバイスロスト後の操作 |
| `E_DISPOSED` | 破棄済みシステムの操作 |
| `RangeError` / `TypeError` | 設定値・引数の不正 |

## 10. 例

```js
const sys = await engine.particles.create({ maxParticles: 2048, preset: 'magic' });
sys.setEmissionRate(100);
sys.updateConfiguration({ simulation: { gravity: [0, 1, 0] }, material: { blending: 'additive' } });
sys.pause(); sys.burst(50); sys.play();
setTimeout(async () => { console.log(await sys.readStats()); sys.dispose(); }, 1000);
```
