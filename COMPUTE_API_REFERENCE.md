> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# COMPUTE API REFERENCE（P3-A Compute Core）

対象: `src/render/compute.js` と `WebGPUBackend` の Compute メソッド。すべて `engine.renderer.*` から利用できます。

```js
const engine = new MassiveEngine.Engine({ canvas, backend: 'webgpu' });
await engine.initializeAsync();
const r = engine.renderer;
```

## 1. 対応バックエンド

| バックエンド | `computeSupported` | Compute API |
|---|---|---|
| WebGPU | `true` | 実行できる |
| WebGL2 | `false` | すべて `E_BACKEND_UNSUPPORTED` |
| Native | （未実装） | バックエンド自体が `E_BACKEND_UNAVAILABLE` |

`engine.isComputeSupported` で判定できます。WebGL2 で CPU 計算の結果を返すことはありません。

## 2. クイックスタート

```js
const data = new Uint32Array(256);
for (let i = 0; i < data.length; i++) data[i] = i;

const storage = r.createStorageBuffer({ data, label: 'squares' });

const pipeline = await r.createComputePipeline({
  label: 'square',
  entryPoint: 'main',
  code: `
    @group(0) @binding(0) var<storage, read_write> values: array<u32>;
    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
      let i = gid.x;
      if (i < arrayLength(&values)) { values[i] = values[i] * values[i] + 7u; }
    }`
});

const bg = pipeline.createBindGroup([{ binding: 0, resource: storage }]);
pipeline.dispatchFor(data.length, { bindGroups: [bg] });

const out = await storage.readAs(Uint32Array); // [7, 8, 11, 16, ...]
bg.dispose(); pipeline.dispose(); storage.dispose();
```

## 3. StorageBuffer

### 生成

```js
r.createStorageBuffer({ data?, size?, readOnly = false, label = '' })
```

- `data`: `ArrayBuffer` / TypedArray（byteLength は 4 の倍数）
- `size`: data を省略した場合のバイト数（4 の倍数に切り上げ）
- `readOnly`: `true` なら `write()` とコピー先指定を拒否
- 内部は `createBuffer({ usage: ['storage','copy-dst','copy-src'] })`。
  `ResourceRegistry` に登録され、`dispose()` で解放される。

### プロパティ

| 名前 | 内容 |
|---|---|
| `id` | リソース ID |
| `handle` | `GPUBuffer` |
| `size` / `bytes` | バッファサイズ（バイト） |
| `readOnly` | read-only か |
| `valid` | 生存かつデバイスロストしていない |
| `disposed` | 破棄済みか |

### メソッド

| メソッド | 説明 | 主なエラー |
|---|---|---|
| `write(data, { offset = 0 })` | CPU → GPU アップロード | `E_BUFFER_STATE`（readOnly）, `E_DISPOSED`, `RangeError`, `E_BUFFER_LIMIT` |
| `read({ offset = 0, size = 0 })` | GPU → CPU（非同期・`Uint8Array`） | `E_DEVICE_LOST`, `RangeError`, `E_BUFFER_LIMIT` |
| `readAs(Ctor, opts)` | 型付き配列で読み戻す | 上記 + `RangeError`（要素境界） |
| `copyTo(dst, { size, srcOffset, dstOffset })` | GPU 間コピー | `E_BUFFER_STATE`（dst が readOnly）, `E_DISPOSED`, `E_BUFFER_LIMIT` |
| `resize(newSize)` | 再確保して内容コピー（旧バッファ破棄） | `RangeError`, `E_BUFFER_LIMIT` |
| `dispose()` | 解放（冪等）。2 回目は `false` | — |

> `resize()` 後は既存の BindGroup が旧バッファを指すため、BindGroup を作り直してください。

## 4. ComputePipeline

### 生成

```js
await r.createComputePipeline({
  code,                       // WGSL（必須）
  entryPoint = 'main',
  workgroupSize = null,       // number | [x,y,z]。省略時は WGSL から解析
  constants = null,           // pipeline-overridable constants
  label = ''
})
```

戻り値は `Promise<ComputePipeline>`。同じキーのパイプラインはキャッシュされ、GPU ハンドルを共有します。

### プロパティ

| 名前 | 内容 |
|---|---|
| `handle` | `GPUComputePipeline` |
| `entryPoint` | エントリポイント名 |
| `workgroupSize` | `[x,y,z]` |
| `constants` | 定数オブジェクトまたは null |
| `valid` | 生存かつバックエンドがロストしていない |
| `bindGroupCount` | このラッパーが作った BindGroup 数 |
| `stats` | `{ dispatches, invocations }` |

### メソッド

| メソッド | 説明 |
|---|---|
| `createBindGroup(entries, { group = 0, label })` | `ComputeBindGroup` を作る |
| `dispatch({ workgroups, bindGroups })` | 1 回 dispatch する |
| `dispatch(x, y, z, bindGroups)` | 上記の省略形 |
| `dispatchFor(elementCount, { bindGroups, divisor = 1, y = 1, z = 1 })` | 要素数から x を計算 |
| `dispose()` | 参照を解放（冪等） |

## 5. ComputeBindGroup

```js
const bg = pipeline.createBindGroup([
  { binding: 0, resource: storage },
  { binding: 1, resource: other, offset: 256, size: 1024 }
], { group: 0, label: 'bg0' });
```

| 名前 | 内容 |
|---|---|
| `handle` | `GPUBindGroup` |
| `group` | バインドグループ番号 |
| `entries` | 正規化されたエントリ |
| `valid` | 生存かつパイプラインが有効 |
| `dispose()` | 冪等 |

### 検証

- binding の重複・負数
- リソースの破棄済み / デバイスロスト
- offset が `minStorageBufferOffsetAlignment` の倍数
- size が 4 の倍数の正数で、バッファ範囲内
- size が `maxStorageBufferBindingSize` 以下
- group が `maxBindGroups` 未満

## 6. Dispatch

```js
pipeline.dispatch({ workgroups: [4, 1, 1], bindGroups: [bg] });
pipeline.dispatch(4, 1, 1, [bg]);
pipeline.dispatchFor(256, { bindGroups: [bg] }); // workgroupSize 64 → x=4
```

- 各次元は 1 以上の整数、`maxComputeWorkgroupsPerDimension` 以下。
- BindGroup は同じパイプラインのもので、group index が重複しないこと。
- 戻り値: `{ workgroups: [x,y,z], invocations }`
- 統計は `r.stats.computeDispatches` / `computeInvocations` / `computePasses`。

## 7. その他のバックエンドメソッド

| メソッド | 説明 |
|---|---|
| `r.computeSupported` | Compute が使えるか（WebGPU: true / WebGL2: false） |
| `r.writeStorageBuffer(storage, data, offset)` | `StorageBuffer.write` の実体 |
| `r.readStorageBuffer(storage, { offset, size })` | 非同期 readback の実体 |
| `r.copyStorageBuffer(src, dst, opts)` | GPU 間コピー |
| `r.resizeStorageBuffer(storage, newSize)` | リサイズ |
| `r.createComputeBindGroup(pipeline, entries, opts)` | BindGroup 作成 |
| `r.dispatchCompute(pipeline, opts)` | Dispatch |
| `r._computeLimits()` | 内部: デバイス上限（テスト・デバッグ用） |

## 8. ヘルパー関数（`src/render/compute.js` の named export）

| 名前 | 説明 |
|---|---|
| `parseWorkgroupSize(code)` | WGSL から `@workgroup_size` を解析。無ければ `null` |
| `normalizeWorkgroupSize(size)` | `number` / 配列を `[x,y,z]` に正規化・検証 |
| `hashString(str)` | キャッシュキー用 FNV-1a ハッシュ |
| `COMPUTE_DEFAULT_ENTRY_POINT` | `'main'` |
| `COMPUTE_DEFAULT_WORKGROUP_SIZE` | `[64,1,1]`（freeze） |

## 9. エラーコード

| コード | 意味 |
|---|---|
| `E_BACKEND_UNSUPPORTED` | WebGL2 など Compute 非対応バックエンド |
| `E_WGSL` | WGSL のコンパイルエラー（行・列付き） |
| `E_COMPUTE_PIPELINE` | パイプライン生成失敗・workgroup 上限超過 |
| `E_COMPUTE_BIND_GROUP` | BindGroup の構造・整列・group 番号の検証失敗 |
| `E_COMPUTE_DISPATCH` | Dispatch の BindGroup 不整合 |
| `E_BUFFER_LIMIT` | サイズ・範囲・GPU 上限超過 |
| `E_BUFFER_STATE` | read-only バッファへの書き込みなど |
| `E_BUFFER_MAP` | `mapAsync` の失敗（デバイスロスト以外） |
| `E_DEVICE_LOST` | デバイスロスト後の操作 |
| `E_DISPOSED` | 破棄済みリソースの操作 |
| `RangeError` / `TypeError` | 数値範囲・型の不正な引数 |

## 10. 制限

- WebGPU バックエンドのみ（WebGL2 は非対応）。
- 同期 readback は無い（`read()` は必ず非同期）。
- デバイスロストからの自動復帰は無い。
- `resize()` は既存 BindGroup を無効にする。
- WGSL の `@workgroup_size` が数値リテラルでない場合は既定 `[64,1,1]`（明示指定を推奨）。
- 間接 dispatch・複数パスをまとめる API・GPU タイマーは未実装（`NEXT_ROADMAP.md`）。

## 11. P3-E: GPU 機能の上位 API（統合）

Compute Core の上に 3 つの Manager がある。詳細は各リファレンスを参照。

```js
// GPU Particle（P3-B）
const particles = await engine.particles.create({ maxParticles: 10000, preset: 'fire' });
particles.play(); particles.pause(); particles.reset(); particles.dispose();

// GPU Culling（P3-C）
engine.culling.setMode('gpu');               // 'disabled' | 'cpu' | 'gpu' | 'auto'
await engine.culling.ready();
const sys = await engine.culling.create({ maxObjects: 4096, mode: 'sphere' });

// GPU Skinning（P3-D）
const skin = await engine.skinning.create({ mesh, skeleton, binding, mode: 'gpu' });
```

### 共通の規約

| 項目 | 規約 |
|---|---|
| requested / effective | `mode` は要求、`effectiveMode` は実際（WebGL2 では cpu） |
| 統計 | `stats`（同期）と `readStats()`（明示 readback） |
| 破棄 | `dispose()` は冪等。2 回目は `false` |
| 描画経路 | CPU readback を行わない |
| 非対応 | `E_BACKEND_UNSUPPORTED`。CPU 代替がある場合は effectiveMode で明示 |

### エラーコード一覧

| コード | 発生源 |
|---|---|
| `E_BACKEND_UNSUPPORTED` | WebGL2 で GPU Compute 機能を要求 |
| `E_BACKEND_NOT_READY` | `initializeAsync()` 前 |
| `E_WGSL` | WGSL コンパイルエラー |
| `E_COMPUTE_PIPELINE` | パイプライン作成・workgroup 上限 |
| `E_COMPUTE_BIND_GROUP` | BindGroup の構造・整列・group 番号 |
| `E_COMPUTE_DISPATCH` | Dispatch の BindGroup 不整合 |
| `E_BUFFER_LIMIT` | GPU のバッファ上限・範囲超過 |
| `E_BUFFER_STATE` | read-only バッファへの書き込み等 |
| `E_BUFFER_MAP` | `mapAsync` の失敗（デバイスロスト以外） |
| `E_DEVICE_LOST` | デバイスロスト後の操作 |
| `E_DISPOSED` | 破棄済みリソース |
| `E_SKINNING` | GPU Skinning の初期化・法線不足 |
| `E_PARTICLE_CONFIG` | 再作成が必要な Particle 設定変更 |

`RangeError` / `TypeError` は数値範囲・型の不正な引数に使う。
