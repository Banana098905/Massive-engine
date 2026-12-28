> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# アセット形式（読み込み・変換）

外部 3D エンジンに依存せず、自前のパーサで読み込みます。すべて `src/formats/` にあり、メイン API から公開されています。

## 対応状況

| 形式 | 読み込み | 書き出し | 備考 |
|---|---|---|---|
| OBJ | ✅ | ❌ | `parseOBJ`。v/vt/vn・負インデックス・n角形（扇状三角形化）。mtl は無視 |
| STL (ASCII) | ✅ | ✅ | `parseSTL` / `exportSTL(geometry, {binary:false})` |
| STL (binary) | ✅ | ✅ | `parseSTL` / `exportSTL(geometry, {binary:true})`。`weld:true` でインデックス化 |
| PLY (ASCII) | ✅ | ❌ | `parsePLY`。x/y/z, nx/ny/nz, u/v, red/green/blue |
| PLY (binary little/big endian) | ✅ | ❌ | `parsePLY`。プロパティ順は自由、list 面は扇状三角形化 |
| glTF 2.0 (JSON) | 🟡 | ❌ | `parseGLTF`。メッシュ・ノード変換・マテリアル参照まで。アニメ/スキン/モーフ/拡張は未対応 |
| GLB | 🟡 | ❌ | `parseGLB` → `parseGLTF`。JSON + BIN チャンク |
| HDR (Radiance RGBE) | ✅ | ❌ | `parseHDR`。フラット/新式 RLE、`-Y/+X` 反転 |
| FBX | ❌ | ❌ | 未実装 |
| PNG/JPEG 等 | ✅ | — | `Texture`（ブラウザの decode に委譲） |

凡例: ✅ 実装＋単体テスト済み ／ 🟡 部分実装（未対応範囲は上記）／ ❌ 未実装。

## 使い方

### パーサを直接使う

```js
import { parseSTL, parsePLY, parseGLB, parseGLTF, parseHDR, Geometry } from './src/index.js';

const stl = parseSTL(arrayBuffer, { weld: true });      // { positions, normals, indices }
const geo = new Geometry(stl);

const ply = parsePLY(plyBuffer);                        // positions/normals/uvs/colors/indices
const { json, bin } = parseGLB(glbBuffer);
const doc = parseGLTF(json, bin, { applyTransforms: true });
for (const mesh of doc.meshes) for (const prim of mesh.primitives) {
  const geometry = new Geometry(prim.geometry);
  const materialOptions = prim.material === null ? null : doc.materials[prim.material];
}

const hdr = parseHDR(hdrBytes);                         // { width, height, data: Float32Array RGB, rgbe }
```

### ResourceManager 経由（URL・キャッシュ・参照カウント）

```js
const res = engine.resources;          // または new ResourceManager()
const g1 = await res.loadSTL('model.stl');
const g2 = await res.loadPLY('cloud.ply');
const doc = await res.loadGLTF('robot.glb');   // doc.meshes[].primitives[].geometry は Geometry 済み
const env = await res.loadHDR('studio.hdr');
res.releaseSTL('model.stl');
res.releaseGLTF('robot.glb');           // 内部の全 Geometry を解放
```

- 同じ URL は 1 回だけ fetch し、参照カウントで共有します。
- 読み込み中の同じ要求は同じ Promise を共有します（`stats().dedupeHits`）。
- glTF の外部バッファ URI は、glTF の URL からの相対で自動取得します。
- `loadGLTF` が返すドキュメントは `dispose()` で全ジオメトリをまとめて解放できます。

## glTF の対応範囲

- `buffers` / `bufferViews` / `accessors`（`byteStride`・`normalized`）
- `POSITION` / `NORMAL` / `TEXCOORD_0` / `COLOR_0` / `indices`
- `TRIANGLES` / `TRIANGLE_STRIP` / `TRIANGLE_FAN`（点・線は未対応）
- ノード階層の `matrix` または TRS、シーン選択
- マテリアルは生 JSON を返し、`gltfMaterialToOptions()` で `Material` の設定へ概算変換（PBR ではありません）

未対応: sparse accessor、アニメーション、スキニング、モーフターゲット、テクスチャ（`images`/`samplers`）、`KHR_*` 拡張。該当データは明示的に `E_GLTF_UNSUPPORTED` を投げるか無視されます（無視されるものは上記のとおり）。

## エラーコード

| コード | 意味 |
|---|---|
| `E_STL` | STL の形式不整合 |
| `E_PLY` | PLY のヘッダ/型/インデックス不整合 |
| `E_GLTF` | glTF の構造不整合・バッファ未解決 |
| `E_GLTF_UNSUPPORTED` | glTF の未対応機能（sparse 等） |
| `E_GLB` | GLB コンテナ不正 |
| `E_HDR` / `E_HDR_UNSUPPORTED` | HDR の形式不正・未対応 FORMAT |

## 制限

- FBX、Draco、KHR_KTX2、glTF アニメーション/スキニングは未実装です。
- HDR はデータの読み込みのみで、環境マップ（PMREM 等）への変換・IBL は未実装です。
- STL/PLY はジオメトリのみで、マテリアルは保持しません。
- glTF の複数プリミティブはそのまま配列で返し、1 メッシュへの自動結合はしません（必要なら `mergeGeometries`）。
