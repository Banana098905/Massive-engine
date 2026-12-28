> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU PARTICLE GUIDE（P3-B）

GPU Particle を実際に使うための手引きです。API の詳細は `GPU_PARTICLE_API_REFERENCE.md`、内部設計は
`GPU_PARTICLE_ARCHITECTURE.md` を参照してください。

## 1. 前提

- **WebGPU バックエンドが必要**（`backend: 'webgpu'`）。WebGL2 では GPU Particle は使えません
  （`E_BACKEND_UNSUPPORTED`）。CPU 版 `ParticleSystem` は WebGL2 でもそのまま使えます。
- `await engine.initializeAsync()` の後に `engine.particles.create()` を呼びます。
- ブラウザは WebGPU 対応（Chrome/Edge など）で、localhost または https で配信します。

## 2. 最小例

```html
<canvas id="c" width="640" height="360"></canvas>
<script type="module">
import * as ME from './dist/massive-engine.esm.js';
const engine = new ME.Engine({ canvas: document.getElementById('c'), backend: 'webgpu' });
await engine.initializeAsync();
engine.camera.setPosition(0, 2, 8); engine.camera.lookAt(0, 0.5, 0);

const particles = await engine.particles.create({
  maxParticles: 4096,
  preset: 'fire',
  emitter: { position: [0, 0, 0] }
});
particles.play();
</script>
```

`engine.particles.create()` は自動で `engine.addSystem()` するため、`play()` すれば
エンジンのループが `update(dt)` を呼び、描画パスが billboard を描きます。

## 3. デモ

```sh
npm install
npm run build
node tools/serve.mjs 8080
```

`http://localhost:8080/examples/gpu-particle-demo.html`

GPU Particle Lab で操作できるもの:

| UI | 反映先 |
|---|---|
| Particle Count（1K / 4K / 16K / 64K） | システム再作成（`maxParticles`） |
| Emission Rate | `emitter.emissionRate` |
| Gravity Y | `simulation.gravity` |
| Initial Speed | `emitter.speed`（max と 0.4×max） |
| Particle Lifetime | `emitter.lifetime` |
| Particle Size | `emitter.size` |
| Color | `emitter.color` |
| Play / Pause | `play()` / `pause()` |
| Reset | `reset()` |
| Effect Preset | `updateConfiguration(getParticlePreset(name))` |

表示（すべて実状態から取得）: FPS、Particle Count（容量）、Active Particle Count（GPU Control の
readback。500ms ごと・8 bytes）、GPU Simulation Status、Backend/GPU、GPU Buffer Memory、
Dispatch 情報（workgroup サイズ・数・累計 dispatch/invocation）。

Active Particle Count は明示的な統計 readback です。描画のために粒子データを読み戻している
わけではありません。

## 4. 設定の変更

```js
particles.setEmissionRate(1000);
particles.updateConfiguration({
  simulation: { gravity: [0, 1.5, 0], drag: 0.2 },
  emitter: { size: [0.05, 0.2], color: 0x66ccff },
  material: { blending: 'additive' }
});
```

- `maxParticles` と `simulation.workgroupSize` は GPU リソース構成が変わるため変更できません
  （`E_PARTICLE_CONFIG`）。システムを作り直してください。
- 不正な値は `RangeError` / `TypeError` になり、既存設定は変更されません。

## 5. ライフサイクル

```js
particles.pause();    // 更新停止・描画継続
particles.play();     // 再開
particles.burst(200); // 次の更新で追加発生
particles.reset();    // 全消去（設定は維持）
particles.stop();     // 更新と描画を停止
particles.dispose();  // 解放（冪等）
```

`engine.particles.dispose()` は全システムを解放します。`engine.dispose()` からも呼ばれます。

## 6. 統計の読み方

```js
const s = await particles.readStats();   // { active, emitted, capacity }
particles.stats.dispatches;              // 累計 dispatch 数
particles.simulation.stats;              // { dispatches, invocations, workgroups, workgroupSize }
particles.bufferBytes;                   // GPU バイト数
```

`readStats()` は 8 bytes の Control buffer だけを map します。頻繁に呼ぶと同期コストになるため、
UI 表示は 0.5 秒間隔程度にしてください。

## 7. 性能の考え方

- 粒子状態は GPU に保持され、毎フレームのアップロードは uniform のみ（Simulation 192 bytes +
  Render 112 bytes）。
- 更新コストは `ceil(maxParticles / workgroupSize)` workgroup の dispatch。
- 描画は `capacity` インスタンス × 6 頂点（非生存は縮退）。`maxParticles` を必要以上に
  大きくしないことが最も効きます。
- 実測値は `GPU_PARTICLE_BENCHMARKS.md`。**粒子数の上限を性能の断定として扱わないでください。**

## 8. プリセット

`fire` / `smoke` / `sparks` / `magic` / `dust` / `rain`。設定値は `PARTICLE_PRESETS.md`。

```js
const sys = await engine.particles.create({ maxParticles: 8192, preset: 'rain' });
```

## 9. テストとベンチマーク

| 種類 | コマンド | 内容 |
|---|---|---|
| 単体（モック） | `npm test` | `tests/unit/gpu-particles.test.js` を含む 456 件 |
| 実 GPU Particle | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-particles.mjs` | 11 件 |
| 実 GPU Compute（P3-A） | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-compute.mjs` | 9 件 |
| 実 GPU 描画（P2.1） | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-webgpu.mjs` | 9 件 |
| Benchmark | `MASSIVE_WEBGPU_ADAPTER=metal node tests/browser/run-particle-bench.mjs` | `bench/results/gpu-particle-metal.json` |

モックの成功は実 GPU の確認ではありません。`adapterMode` が `swiftshader` の場合は
ソフトウェア実装であり、実 GPU の結果ではありません。

## 10. トラブルシューティング

| 症状 | 原因 / 対処 |
|---|---|
| `E_BACKEND_UNSUPPORTED` | WebGL2 で実行している。`backend: 'webgpu'` にする |
| `E_BACKEND_NOT_READY` | `initializeAsync()` 前に create した |
| `E_BUFFER_LIMIT` | `maxParticles` が GPU の storage 上限を超過。減らす |
| `E_PARTICLE_CONFIG` | `maxParticles` / `workgroupSize` を変更しようとした。再作成する |
| `E_DEVICE_LOST` | GPU デバイスが失われた。Engine を作り直す |
| 粒子が見えない | `play()` 済みか、emitter がカメラ内か、size が小さすぎないか、color の alpha が 0 でないか |
| Active が 0 のまま | `readStats()` は 0.5 秒後などに更新。emissionRate > 0 か確認 |

## 11. 制限

- WebGPU のみ。WebGL2 は非対応。
- 透明粒子のソートなし。間接描画・衝突・外力場は未実装。
- デバイスロストからの自動復帰なし。
- 実 GPU 検証は Apple M2 / Metal のみ（他 GPU・他 OS は未検証）。

## 12. P3-E 統合アップデート
- GPU Particle は GPU Culling / GPU Skinning と同じ Scene で同時に動作する
  （`examples/gpu-compute-integration-demo.html`、`tests/browser/run-integration.mjs` 5/5 PASS）。
- Particle の Compute 更新と描画は独立したバッファ・パイプラインを使い、他機能と競合しない。
- 大規模計測を追加: 1K / 4K / 16K / 50K / 100K。
  100K で CPU 参照 1.49 ms、GPU timestamp 0.107 ms、GPU wall 0.207 ms（Apple M2 / Metal）。
  全件で CPU 参照との parity を確認（最大誤差 1e-6）。
- 毎フレームのアップロードは uniform 304 bytes のみ。粒子状態の全転送は行わない。
- 数値は `GPU_BENCHMARKS.md`。実測していない粒子数・環境を「対応」と断定しない。
