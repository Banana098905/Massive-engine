> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU PARTICLE ARCHITECTURE（P3-B）

最終更新: P3-B GPU Particle System
対象: `src/gpu-particles.js`, `src/gpu-particle-shaders.js`, `src/gpu-particle-presets.js`, `src/render/backends/webgpu.js`

## 1. スコープ

P3-B は P3-A Compute Core（ComputePipeline / StorageBuffer / BindGroup / Dispatch / Readback）の上に、
実用的な GPU Particle System を実装したものです。

- 粒子状態は GPU の storage buffer に保持し、毎フレーム CPU から全状態を転送しない。
- WGSL Compute が発生・更新・寿命・リサイクルを行う。
- 描画は同じ storage buffer を vertex stage で読み、インスタンシング billboard として
  既存 WebGPU RenderPass 内で行う（描画のための CPU readback なし）。
- GPU Particle・GPU Culling・GPU Skinning のうち、本単位は Particle のみ。
  Culling / Skinning は未着手。

## 2. コンポーネント

```
ParticleManager (engine.particles)
  └─ GPUParticleSystem × N
       ├─ GPUParticleConfiguration   … 検証済み設定（emitter / simulation / material）
       ├─ GPUParticleEmitter         … 放出形状・初期状態・PCG の JS ミラー
       ├─ GPUParticleBuffer          … 粒子 storage buffer + Control buffer
       ├─ GPUParticleSimulation      … simulate / clear の ComputePipeline と Dispatch
       ├─ GPUParticleRenderer        … billboard RenderPipeline とインスタンシング描画
       └─ GPUParticleMaterial        … テクスチャ・ブレンド・深度設定
```

- `GPUParticleBuffer` / `GPUParticleSimulation` / `GPUParticleRenderer` は
  P3-A の `StorageBuffer` / `ComputePipeline` / `ComputeBindGroup` をそのまま使う。
- 既存の CPU `ParticleSystem`（`src/particles.js`）は別実装として共存し、変更していない。

## 3. Particle データレイアウト

80 bytes / 20 × u32（`PARTICLE_STRIDE`）:

| offset | field | 備考 |
|---|---|---|
| 0 | position (vec3) | ワールド座標 |
| 12 | life | 残り寿命（秒） |
| 16 | velocity (vec3) | |
| 28 | maxLife | 発生時の寿命 |
| 32 | acceleration (vec3) | emitter の加速度（重力は別） |
| 44 | size | ワールド単位の半径 |
| 48 | color (vec4) | rgba |
| 64 | rotation | ラジアン |
| 68 | angularVelocity | ラジアン/秒 |
| 72 | alive (u32) | 1 = 生存 |
| 76 | rng (u32) | PCG の状態 |

Control buffer（16 bytes）: `activeCount`（atomic）、`emitted`（atomic）、予約 2。

## 4. Simulation

`simulationShader(workgroupSize)` が 1 invocation = 1 particle で以下を行う:

1. **Lifetime update**: 生存粒子の `life -= dt`。0 以下なら `alive = 0`、`activeCount--`。
2. **Emission / Initialization**: 非生存スロットのうち、決定的な窓
   `(index + capacity - spawnBase % capacity) % capacity < spawnCount` に入るものを再生成。
   - 位置: Point / Sphere（体積）/ Box / Cone（円錐体積）
   - 方向: `normalize(direction + unitSphere * tan(angle))`
   - 速度・寿命・サイズ・回転速度は範囲から乱数で決定
   - `activeCount++`, `emitted++`
3. **Integration**: `velocity += (gravity + acceleration) * dt`、drag、
   `position += velocity * dt`、`rotation += angularVelocity * dt`。

`dt` は `simulation.maxDelta`（既定 0.05 秒）でクランプし、固定ステップ
（`fixedTimeStep > 0`）の場合はアキュムレータで最大 `maxSubSteps` 回まで分割する。

### spawnCount の決め方

CPU 側が `emissionRate * dt + burst` を小数アキュムレータで積算し、整数分だけを
uniform（192 bytes）で渡す。粒子バッファ全体は送らない。

### 決定性

乱数は PCG（`pcgHash`）。粒子ごとの seed は
`pcg(seed ^ serial * 747796405 ^ index * 2891336453 ^ 0x9e3779b9)`。
`serial = spawnBase + d` なので、同じ seed・同じ dt 列・同じ設定なら同じ初期状態になる。
WGSL と同じ順序の JS ミラー（`GPUParticleEmitter.sampleSpawn`）を用意し、
実 GPU テストで一致を確認している（f32 と f64 の差は許容誤差内）。

### リサイクル

寿命切れのスロットは `alive = 0` になり、同じ dispatch 内で spawn 窓に入れば即座に再利用される。
`activeCount` は atomic で増減し、容量を超えない。`emitted` は累計発生数。

## 5. Rendering

`renderShader()` は storage buffer を `var<storage, read>` で読み、6 頂点 × `capacity` インスタンスを描画する。

- カメラ向き billboard: view 行列から right/up を抽出して quad を展開。
- 粒子サイズ・回転・色（寿命で alpha フェード）。
- `material.texture` があればサンプリング、無ければ 1×1 白テクスチャ。
- ブレンド: `alpha`（src-alpha / one-minus-src-alpha）または `additive`。
- 深度: 既存シーンの depth attachment に対して `less-equal`、既定 depthWrite false。
- 非生存粒子はクリップ外へ出して実質ゼロ面積にする（draw は capacity 分）。

描画は `WebGPUBackend.render()` のメイン RenderPass 内、シーン描画の後・blit の前に行う。
`_registerParticleSystem()` / `_unregisterParticleSystem()` でバックエンドに接続する。

## 6. Backend / Engine 統合

- `Engine` が `this.particles = new ParticleManager(this)` を生成。
- `engine.particles.create(config)` は WebGPU のときだけ成功し、
  `engine.addSystem(system)` で毎フレーム更新に登録する。
- WebGL2 は `computeSupported = false` のため `E_BACKEND_UNSUPPORTED`。
  CPU 実装で代用して GPU Particle と偽ることはしない。
- 既存 CPU `ParticleSystem` はそのまま利用可能（別 API）。

## 7. リソース管理

- 粒子・Control は P3-A の `StorageBuffer` → `BufferResource` → `ResourceRegistry` で追跡。
- Compute パイプラインはバックエンドのキャッシュを共有（同じ workgroup なら 2 パイプライン = simulate + clear）。
- `GPUParticleSystem.dispose()` は登録解除 → renderer → simulation → buffer の順に解放。冪等。
- `ParticleManager.dispose()` は全システムを解放。Engine の `dispose()` から呼ばれる。
- デバイスロスト時は既存 P3-A の Registry 無効化に従い、update / readback が `E_DEVICE_LOST`。

## 8. 上限とメモリ

- `maxParticles * 80` が `maxStorageBufferBindingSize` と `maxBufferSize` 以下であることを作成時に検証（`E_BUFFER_LIMIT`）。
- Apple M2 / Metal の実測 limits では `maxStorageBufferBindingSize = 128 MiB` → 理論上 1,677,721 粒子。
  これは**上限の計算値**であり、その数で性能が出ることを意味しない。
- 1 粒子あたりの GPU メモリ: 80 bytes + Control/Uniform の固定分。
- 実測ベンチは 1K / 4K / 16K のみ（`GPU_PARTICLE_BENCHMARKS.md`）。

## 9. テスト

- モック: `tests/unit/gpu-particles.test.js`（11 件）。API 契約・設定検証・上限・状態遷移・寿命ミラー・破棄。
- 実 GPU: `tests/browser/run-particles.mjs`（11 件）。Spawn の JS ミラー一致、位置/速度/寿命、リサイクル、
  決定性、描画ピクセル、6 プリセット、WebGL2 非対応、リソース解放、Device Lost、デモ。
- 実 GPU の結果は `tests/browser/report-particles.json`（`adapterMode` を記録）。

## 10. 制限・今後

- 描画は `capacity` インスタンス分の頂点を常に実行する（非生存は縮退）。間接描画は未実装。
- ソートはしない（透明は depthWrite false で描画順）。
- 衝突・外力場・カールノイズ・GPU スキニングとの連携は未実装。
- 間接 dispatch / 複数パスの一括エンコード / GPU タイマーの常設化は P3-C 以降の候補。
- 詳細な API は `GPU_PARTICLE_API_REFERENCE.md`、使い方は `GPU_PARTICLE_GUIDE.md`。
