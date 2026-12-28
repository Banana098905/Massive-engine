# PBR・法線マップ・HDR・IBL（P3）

> これは現行の機能仕様。他の Markdown は歴史的記録で、機能状態の一覧は `FEATURE_MATRIX.md`。
> 最終更新: P3（2026-12-23）

## 1. Material のパラメータ

既存の `Material` に**任意プロパティ**を追加した。既定は従来の Blinn-Phong 互換モードで、既存の使い方は変わらない。

| プロパティ | 型 | 既定 | 意味 |
|---|---|---|---|
| `pbr` | boolean | `false` | `true` で PBR（metallic-roughness）シェーディング。`false` は従来の Blinn-Phong。 |
| `metallic` | number 0..1 | `0` | 金属度。範囲外はクランプ、非有限値は既定。 |
| `roughness` | number 0..1 | `0.5` | 粗さ。0 に近いほど鏡面（内部で `a = max(0.04, roughness²)`）。 |
| `normalMap` | Texture \| null | `null` | 法線マップ。設定すると法線マッピングが有効。 |
| `normalScale` | number | `1` | 法線マップの XY 強度。 |

既存プロパティ（`color` / `emissive` / `map` / `specular` / `shininess` / `opacity` / `transparent` / `alphaTest` / `doubleSided` / `vertexColors` / `unlit`）はそのまま。

```js
import { Material, Texture, Geometry, Mesh } from 'massive-engine';

const albedo = new Texture({ data: rgbaBytes, width: 256, height: 256 });
const normal = new Texture({ data: normalBytes, width: 256, height: 256 });

const mat = new Material({
  color: 0xff8855,
  pbr: true,            // PBR モード
  metallic: 0.85,
  roughness: 0.25,
  normalMap: normal,    // 法線マップ
  normalScale: 1.2
});
const geo = Geometry.sphere(1, 48, 32);
geo.computeTangents();  // 接線を付けると TBN が安定（無くても画面微分で動く）
engine.add(new Mesh(geo, mat));
```

### PBR の式
- 直接光: Cook-Torrance（GGX の D、Smith-GGX 相関の V、Schlick の F）+ Lambert 拡散。
- 環境光: `base * u_ambient`（従来と同じ）。
- IBL 使用時: 拡散は SH irradiance、スペキュラは環境 mip + 解析 env BRDF。

## 2. `Geometry.computeTangents()`

- UV と法線から接線 `vec4`（xyz = 接線、w = 従法線の向き ±1）を計算し、`geometry.tangents` に格納する。
- UV 面積がゼロの三角形は寄与しない。全寄与が無い、または接線が法線と平行な頂点は、法線に直交する任意ベクトルで補う（常に単位長・有限）。
- `triangles` 以外、または UV が無い場合は `TypeError`。
- `weldVertices()` / `toNonIndexed()` / `applyMatrix()` / `byteSize` は接線も扱う。

## 3. HDR・トーンマッピング・Bloom

```js
const engine = create({ canvas, hdr: true });               // RGBA16F の描画先を要求
engine.postProcessing.setEffect('toneMapping', { enabled: true, mode: 'aces', exposure: 1.2 });
engine.postProcessing.setEffect('bloom', { enabled: true, threshold: 0.8, intensity: 0.6, iterations: 3 });
```

| 項目 | 仕様 |
|---|---|
| HDR | `hdr: true` で RGBA16F の描画先。`EXT_color_buffer_half_float` または `EXT_color_buffer_float` が必要。無い場合は LDR に落ち、`renderer.stats.hdr='unsupported'` と `renderer.hdrFallbackReason` を返す（描画は継続。偽装しない）。 |
| toneMapping.mode | `'aces'`（既定）/ `'reinhard'` / `'filmic'`。`toneMapRGB()`（CPU 参照）と同じ式。 |
| toneMapping.exposure | 0..16（クランプ）。入力に掛けてから圧縮。 |
| bloom.threshold | 0..10。明部抽出のしきい値。 |
| bloom.intensity | 0..5。合成の強さ。 |
| bloom.iterations | 1..6。分離ガウスぼかしの往復回数（半分の解像度）。 |

HDR 無し（LDR）でもトーンマッピングと Bloom は動く（値は 0..1 に限られる）。

## 4. IBL（環境マップ）

```js
import { EnvironmentMap, parseHDR } from 'massive-engine';

const hdr = parseHDR(hdrBytes);                 // { width, height, data, rgbe, ... }
const env = new EnvironmentMap(hdr, { intensity: 1 });
engine.setEnvironment(env);                      // scene.environment に設定
// 解除: engine.setEnvironment(null); env.dispose();
```

- HDR は equirectangular として扱う。v=1 が +Y（天頂）で、`parseHDR` の行順と一致する。
- スペキュラ用テクスチャは **RGBE（RGBA8）**。WebGL2 のコア機能だけで HDR レンジを保つ（浮動小数点テクスチャ拡張は不要）。
- 拡散 irradiance は SH 9 係数に射影し、ランベルト畳み込みしてから評価する。
- スペキュラは roughness に応じた mip 選択 + 解析 env BRDF（Karis 近似）。BRDF LUT は使わない。
- `env.mipCount`、`env.lodForRoughness(r)` は近似の指標。

### 制限
- GGX で事前フィルタしたキューブマップではない（mip 近似）。
- ライトプローブ・本格 GI・複数環境のブレンドは無い。
- 環境マップはシーンに 1 つ。

## 5. WebGPU バックエンド

これらの P3 機能は **WebGL2 レンダラ（`src/renderer.js` / `src/shaders.js`）のみ**。WebGPU バックエンドは独自の WGSL パイプラインで、PBR・法線マップ・HDR・IBL は未対応（基本フォワード描画のみ）。
