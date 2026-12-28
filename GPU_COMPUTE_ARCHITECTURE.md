> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU COMPUTE ARCHITECTURE（P3-A Compute Core）

最終更新: P3-A Compute Core
対象: `src/render/compute.js`, `src/render/backends/webgpu.js`, `src/render/backends/webgl2.js`, `src/render/interface.js`

## 1. 位置づけとスコープ

P3-A は P3（GPU Compute 基盤）の最初の開発単位で、**ComputePipeline / StorageBuffer / Dispatch / Readback** を提供します。
GPU Particle・GPU Culling・GPU Skinning は P3-B 以降のスコープで、本単位では実装していません。

ベースは P2.1 の納品ソースです。既存の `BackendManager`・`RendererBackend` インターフェース・
`ResourceRegistry`・`BufferResource`・能力検出をそのまま使い、Compute 用に別系統のリソース管理を作りません。

## 2. レイヤ構成

```
Engine (src/engine.js)
  └─ BackendManager (src/render/backend-manager.js)
       ├─ WebGPUBackend (src/render/backends/webgpu.js)   ← Compute 実行
       │    ├─ ComputePipeline / ComputeBindGroup / StorageBuffer (src/render/compute.js)
       │    ├─ ResourceRegistry / BufferResource (src/render/resources.js)
       │    └─ GPUDevice / GPUQueue / GPUComputePassEncoder
       └─ WebGL2Backend (src/render/backends/webgl2.js)   ← E_BACKEND_UNSUPPORTED
```

- 公開 API は既存のバックエンド API と同じ場所（`engine.renderer.*`）に置く。
- `src/render/compute.js` はバックエンド非依存の記述子（ラッパー）で、GPU ハンドルは作りません。
- WebGPU 固有の検証・コマンド発行・キャッシュは `WebGPUBackend` が担当します。
- WebGL2 は Compute 非対応を明示的に返します（CPU 実装で代用しない）。

## 3. データフロー

```
CPU 配列
  │  createStorageBuffer({ data }) / storage.write(data)
  ▼
GPUBuffer (usage: STORAGE | COPY_DST | COPY_SRC)   ← 既存 createBuffer を経由
  │  pipeline.createBindGroup([{ binding: 0, resource: storage }])
  ▼
GPUBindGroup
  │  pipeline.dispatch({ workgroups, bindGroups })
  ▼
GPUComputePassEncoder.dispatchWorkgroups(x, y, z)
  │
  ▼
GPU が WGSL を実行（WebGPU のみ。WebGL2 では実行しない）
  │  storage.read() → copyBufferToBuffer → staging buffer → mapAsync
  ▼
Uint8Array（readAs(Float32Array) などで型付きに変換）
```

読み戻しは非同期です。既存の `captureAsync()` と同じく、同期 API では偽装しません。

## 4. ComputePipeline

### 4.1 生成

`await backend.createComputePipeline({ code, entryPoint, workgroupSize, constants, label })`

1. WGSL の `code` と `entryPoint`（既定 `main`）を検証。
2. workgroupSize を決定（明示指定 > WGSL の `@workgroup_size` > 既定 `[64,1,1]`）。
3. GPU の workgroup 上限（X/Y/Z・invocations）を検証。
4. ShaderModule を作成し、`getCompilationInfo()` があればエラーを行・列付きで `E_WGSL` として返す。
5. `createComputePipelineAsync()`（無ければ同期版）で `layout:'auto'` のパイプラインを作成。
6. キャッシュに登録し、`ComputePipeline` ラッパーを返す。

### 4.2 パイプラインキャッシュ

キーは `WGSL ハッシュ | コード長 | entryPoint | workgroupSize | constants` です。
同じキーでは GPU パイプラインを共有し、`ComputePipeline` ラッパーごとに参照カウントを持ちます。

- `pipeline.dispose()` は参照を 1 つ減らす。
- 参照が 0 になったときだけキャッシュから削除。
- 別の利用者が持っている間は GPU パイプラインを破棄しない。

`GPUShaderModule` / `GPUComputePipeline` は WebGPU に明示破棄 API が無いため、
キャッシュから外れて GC 対象になることで解放されます（ブラウザが管理）。

### 4.3 BindGroup

`pipeline.createBindGroup(entries, { group = 0, label })`:

- `entries: [{ binding, resource, offset?, size? }]`
- `resource` は `StorageBuffer` / `BufferResource` / `GPUBuffer`
- 検証:
  - binding が 0 以上の整数で重複しない
  - リソースが生存（破棄済み → `E_DISPOSED`、デバイスロスト → `E_DEVICE_LOST`）
  - offset が `minStorageBufferOffsetAlignment`（既定 256）の倍数
  - size が 4 の倍数の正数、バッファ範囲内
  - size が `maxStorageBufferBindingSize` 以下
  - group が `maxBindGroups` 未満
- レイアウトは `pipeline.handle.getBindGroupLayout(group)`（`layout:'auto'` の反射結果）を使う。
  そのため read-only / read-write の区別は WGSL の宣言に従う。

`ComputeBindGroup` は `dispose()` が冪等で、パイプラインの管理集合から外れます。

### 4.4 Dispatch

`pipeline.dispatch({ workgroups: [x,y,z], bindGroups: [bg] })`
または `pipeline.dispatch(x, y, z, bindGroups)`、`pipeline.dispatchFor(elementCount, { bindGroups, divisor })`。

- 各次元は 1 以上の整数で `maxComputeWorkgroupsPerDimension` 以下。
- BindGroup は同じパイプラインのもので、group index が重複しないこと。
- 1 回の dispatch につき 1 つの ComputePass をエンコードして submit。
- 統計: `computeDispatches`、`computeInvocations`、`computePasses`、パイプライン側 `stats`。

## 5. StorageBuffer

`StorageBuffer` は既存 `BufferResource` の薄いラッパーです。**独自の GPU バッファ管理は持ちません。**

```js
const storage = backend.createStorageBuffer({
  data: new Float32Array([...]), // または size
  readOnly: false,              // true なら CPU 書き込みを拒否
  label: 'my-storage'
});
```

- 内部で `createBuffer({ usage: ['storage','copy-dst','copy-src'] })` を呼ぶ（既存 API と統合）。
- `write(data, { offset })`: `GPUQueue.writeBuffer`。4 バイト倍数・範囲内を検証。
- `read({ offset, size })`: 非同期 readback（staging buffer + `mapAsync`）。`Uint8Array` を返す。
- `readAs(Float32Array, ...)`: 型付き配列で返す。
- `copyTo(dst, { size, srcOffset, dstOffset })`: `copyBufferToBuffer`。
- `resize(newSize)`: 新しい GPU バッファを確保 → 旧内容をコピー → 旧バッファを破棄 → 差し替え。
- `dispose()`: 冪等。`ResourceRegistry` からも外れる。

readOnly はメタデータで、CPU 側の `write()` / コピー先指定を拒否します。WGSL 側の
`var<storage, read>` / `read_write` はシェーダ宣言で決まります。

### サイズ・上限の検証

| 検証 | タイミング | エラー |
|---|---|---|
| `size > maxBufferSize` | バッファ作成 | `E_BUFFER_LIMIT` |
| `data.byteLength % 4 !== 0` | 作成 | `RangeError` |
| offset / 転送サイズが 4 の倍数でない | write / read / copy | `RangeError` |
| 範囲がバッファサイズ超過 | write / read / copy / bind | `E_BUFFER_LIMIT` |
| binding size > `maxStorageBufferBindingSize` | BindGroup | `E_BUFFER_LIMIT` |
| offset がアラインメント不一致 | BindGroup | `E_COMPUTE_BIND_GROUP` |
| workgroup 上限超過 | パイプライン | `E_COMPUTE_PIPELINE` |
| workgroup 数上限超過 | dispatch | `RangeError` |

## 6. workgroupSize 管理

- WGSL の `@workgroup_size(x, y, z)` を解析（数値リテラルのみ）。
- 明示 `workgroupSize` が優先。`@workgroup_size` を override する用途を想定。
- `pipeline.workgroupSize` は `[x,y,z]`。`dispatchFor(n)` は
  `ceil(n / (x*y*z*divisor))` で x 次元の workgroup 数を計算する。
- 式や定数を使った `@workgroup_size` は静的解析できないため既定値 `[64,1,1]` を使う。
  その場合は明示指定を推奨。

## 7. バックエンド対応

| バックエンド | Compute | 挙動 |
|---|---|---|
| WebGPU | **対応** | 実際に `dispatchWorkgroups` を実行 |
| WebGL2 | **非対応** | `E_BACKEND_UNSUPPORTED`（`createComputePipeline` / `createStorageBuffer` / `dispatchCompute` / `readStorageBuffer` / `createComputeBindGroup`） |
| Native | 未実装 | `E_BACKEND_UNAVAILABLE`（バックエンド自体が未実装） |

WebGL2 では Transform Feedback 等で似た処理はできますが、Compute Shader / SSBO ではないため
「GPU Compute」として扱いません。CPU で計算して結果だけ返す代替実装も行いません。

## 8. デバイスロスト

- 既存の `GPUDevice.lost` 監視（P2）が `backend.lost = true`、描画停止、`onDeviceLost` 通知、
  `ResourceRegistry.markLost()` を行う。
- Compute 系 API は必ず `_checkAlive()` を通り、以降は `E_DEVICE_LOST` を返す。
- 非同期 readback は `device.lost` と `mapAsync` を race し、ロスト時は `E_DEVICE_LOST`。
- 自動復帰はしない（新しい Engine を作る）。ユーザー生成バッファは復元できない。

## 9. リソース破棄

- `StorageBuffer` は `BufferResource` 経由で `ResourceRegistry` が追跡。
- `ComputePipeline` は参照カウント、`ComputeBindGroup` はパイプラインの集合で追跡。
- `backend.dispose()` は Registry の全リソース、Compute キャッシュ、バインドグループを解放。
- `dispose()` はすべて冪等。二重解放は `false` を返す。

## 10. 能力検出

`detectWebGPUCapabilities()` が limits に Compute 関連値を含めます:
`maxComputeWorkgroupSizeX/Y/Z`, `maxComputeInvocationsPerWorkgroup`,
`maxComputeWorkgroupStorageSize`, `maxComputeWorkgroupsPerDimension`,
`minStorageBufferOffsetAlignment`, `maxStorageBufferBindingSize`。

`features.enhanced.computeShaders` / `storageBuffers` は WebGPU で true、
WebGL2 では false（既存の 3 段階分類を維持）。

## 11. テスト戦略

- **モック（`tests/unit/compute-core.test.js`）**: 偽 GPUDevice で API 契約・検証・
  キャッシュ・参照カウント・リソース管理・デバイスロストを確認。WGSL は実行しない。
- **実 GPU（`tests/browser/run-compute.mjs`）**: Chromium + `--enable-unsafe-webgpu` で
  実際に dispatch し、readback した値を JS 参照実装と比較。アダプタ名をレポートに記録。
- SwiftShader で実行した場合はレポートに `adapterMode: "swiftshader"` と明記され、実 GPU とは区別される。

## 12. 今後の拡張（P3-B 以降）

- GPU Particle / GPU Culling / GPU Skinning（本単位では未着手）
- 間接 dispatch（`dispatchWorkgroupsIndirect`）と GPU 駆動パイプライン
- コンピュート結果をそのまま描画へ渡す（storage → vertex のゼロコピー）
- タイムスタンプクエリによる Compute の GPU 時間計測
- 複数パスを 1 つの ComputePass にまとめる API

## 13. P3-E 統合アップデート

P3-A〜P3-D の GPU 機能を共通 Engine Core 上で統合した。

| 機能 | 公開入口 | Compute | Render 接続 |
|---|---|---|---|
| Compute Core | `renderer.createComputePipeline()` 等 | ✅ | — |
| GPU Particle | `engine.particles` | ✅ 更新 | billboard を RenderPass 内で描画 |
| GPU Culling | `engine.culling` | ✅ 可視判定 | InstancedMesh を Indirect Draw |
| GPU Skinning | `engine.skinning` | ✅ 頂点変形 | 出力頂点バッファを通常 Mesh 描画へ |

同一 Scene・同一 CommandEncoder で 3 機能が共存する（`tests/browser/run-integration.mjs`）。
Particle は Compute 更新 → 描画、Culling は Compute → `drawIndirect`、Skinning は Compute →
頂点バッファ差し替えの順で、互いのバッファ・BindGroup・パイプラインは独立している。

### API の一貫性

- 入口は `engine.particles` / `engine.culling` / `engine.skinning` の Manager に統一。
- 各 System は `effectiveMode`（requested と actual の区別）、`stats`、`dispose()`（冪等）を持つ。
- 非対応バックエンドは `E_BACKEND_UNSUPPORTED`。CPU 代替がある機能は `effectiveMode='cpu'` を明示。
- readback は明示的な `readStats()` / `readInstancedCullingStats()` / `readSkinnedData()` のみ。
  描画経路では行わない。
- エラーコードは `E_*` で統一（`E_BACKEND_UNSUPPORTED`, `E_BACKEND_NOT_READY`, `E_WGSL`,
  `E_COMPUTE_PIPELINE`, `E_COMPUTE_BIND_GROUP`, `E_COMPUTE_DISPATCH`, `E_BUFFER_LIMIT`,
  `E_BUFFER_STATE`, `E_BUFFER_MAP`, `E_DEVICE_LOST`, `E_DISPOSED`, `E_SKINNING`,
  `E_PARTICLE_CONFIG`）。
- TypeScript 型定義（`.d.ts`）はまだ無い（`NEXT_ROADMAP.md`）。
