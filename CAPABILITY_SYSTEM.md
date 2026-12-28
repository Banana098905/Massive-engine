> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# Capability System（GPU 能力検出）

最終更新: P1 Renderer Architecture
対象: `src/render/capabilities.js`

## 1. データモデル

```js
engine.capabilities = {
  environment: {
    apiVersion: '3.0',
    webgl2: true,              // 実際に WebGL2 が使えるか
    webgpuApi: true,           // navigator.gpu があるか（ブラウザ API）
    webgpuBackend: false,      // 現在 WebGPU バックエンドを使っているか（実装は P2 で追加）
    nativeBackend: false,      // MASSIVE ENGINE の Native バックエンド（未実装）
    worker: true, offscreenCanvas: true, devicePixelRatio: 2, platform: 'browser'
  },
  backends: [ { name:'webgl2', implemented:true, available:true, status:'available', selected:true }, ... ],
  backend: {                   // 選択中バックエンドの能力（WebGL2 の実測値）
    backend: 'webgl2', apiVersion: '3.0',
    limits: { ... }, extensions: { ... },
    features: { core: { ... }, enhanced: { ... }, optional: { ... } },
    tiers: { core: [...], enhanced: [...], optional: [...] },
    environment: { ... }
  },
  selected: 'webgl2'
};
```

**重要**: `webgpuApi`（ブラウザが API を持つ）と `webgpuBackend`（現在 WebGPU バックエンドを使っている）は別物です。WebGPU バックエンド自体は P2 で実装されましたが、`auto` の既定は WebGL2 のため、通常は `webgpuBackend: false`（WebGL2 使用中）です。API があってもアダプタが取れなければ WebGPU 初期化は失敗します。

## 2. 3 段階分類

| 段階 | 意味 | 例（WebGL2） |
|---|---|---|
| `core` | WebGL2 と WebGPU の両方で使う基本機能 | textured2D, instancing, vertexArrayObjects, depthBuffer, blending, renderTargets, uint32Indices |
| `enhanced` | バックエンド固有に高度化される機能 | transformFeedback（WebGL2）, uniformBufferObjects, samplerObjects, queryObjects / computeShaders・storageBuffers・renderBundles（WebGPU 側、WebGL2 では false） |
| `optional` | GPU・ブラウザ・拡張で可否が変わる | timerQueries, anisotropicFiltering, floatTextures, colorBufferFloat, compressedTextures, parallelShaderCompile, multiview, multiDraw, maxAnisotropy |

`features` の各キーは `tiers` にも名前として入ります（`caps.tiers.core.includes('textured2D')`）。

## 3. WebGL2 で取得する値

- **limits**: `MAX_TEXTURE_SIZE`, `MAX_CUBE_MAP_TEXTURE_SIZE`, `MAX_RENDERBUFFER_SIZE`, `MAX_3D_TEXTURE_SIZE`, `MAX_ARRAY_TEXTURE_LAYERS`, `MAX_TEXTURE_IMAGE_UNITS`, `MAX_VERTEX_TEXTURE_IMAGE_UNITS`, `MAX_COMBINED_TEXTURE_IMAGE_UNITS`, `MAX_VERTEX_ATTRIBS`, `MAX_VARYING_VECTORS`, `MAX_FRAGMENT_UNIFORM_VECTORS`, `MAX_VERTEX_UNIFORM_VECTORS`, `MAX_UNIFORM_BLOCK_SIZE`, `MAX_ELEMENTS_INDICES`, `MAX_ELEMENTS_VERTICES`, `MAX_SAMPLES`, `MAX_COLOR_ATTACHMENTS`, `MAX_DRAW_BUFFERS`, `maxAnisotropy`
- **extensions**: `EXT_texture_filter_anisotropic`, `EXT_disjoint_timer_query_webgl2`, `EXT_color_buffer_float`, `EXT_color_buffer_half_float`, `OES_texture_float_linear`, `EXT_texture_compression_rgtc/bptc`, `WEBGL_compressed_texture_s3tc/astc/etc/pvrtc`, `KHR_parallel_shader_compile`, `OVR_multiview2`, `WEBGL_multi_draw`, `EXT_depth_clamp`, `WEBGL_clip_cull_distance`
- 取得に失敗した値は 0 / false（例外は投げない）。

## 4. 使う

```js
const caps = engine.renderer.capabilities;
caps.limits.maxTextureSize;
caps.features.core.instancing;
caps.features.optional.timerQueries;
caps.tiers.enhanced;

const env = engine.backendManager.capabilities.environment;
if (env.webgpuApi && !env.webgpuBackend) console.log('WebGPU API はあるが現在は WebGL2 を使用中（backendPreference で切替可能）');
```

## 5. WebGPU の能力（実装済み）

`detectWebGPUCapabilities(adapter, device, gpu, canvasFormat)` が `WebGPUBackend.capabilities` を構築します。

- `core`: textured2D, instancing, vertexBuffers, depthBuffer, blending, renderTargets, uint32Indices
- `enhanced`: computeShaders, storageBuffers, renderBundles, indirectDrawing, timestampQueries（adapter 対応時）, transformFeedback（WebGPU には無いので false）
- `optional`: timestampQuery, float32Filterable, depthClipControl, textureCompressionBC/ETC2/ASTC（adapter features にある場合のみ）
- `limits`: `maxTextureDimension2D`（`maxTextureSize` 別名も同梱）, `maxBufferSize`, `maxStorageBufferBindingSize`, `maxVertexBuffers`, `maxVertexAttribs`, `maxTextureUnits`, `maxSamplers`, `maxBindGroups`, `maxUniformBufferBindingSize`, `minUniformBufferOffsetAlignment`, compute 系
- `adapterInfo`: 取得できた場合のみ vendor / architecture / device / description（推測しない）
- `preferredCanvasFormat`: `navigator.gpu.getPreferredCanvasFormat()`
- `extensions`: adapter features の名前 → true

テクスチャ形式の全列挙はしていません（未対応形式を推測で並べないため）。`environment.webgpuBackend` は WebGPU 使用中のみ true です。

キー名を揃えることで、アプリ側は `caps.features.core.instancing` のようにバックエンド非依存で問い合わせられます。

## 6. 注意

- 能力検出はバックエンド生成時の 1 回だけです（描画ループでは行いません）。
- 値は「その環境で取得できたもの」であり、実 GPU 性能や実機の検証結果ではありません。
- SwiftShader（ソフトウェア GL）でも limits は取得できますが、性能値は実 GPU のものではありません。
