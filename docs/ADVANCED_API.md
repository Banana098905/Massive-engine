> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# 応用 API（Geometry ツール・IK・SAP・オクルージョンカリング）

3.0 ソースへの拡張で追加した、テスト済みの応用機能です。

## Geometry プリミティブ

```js
Geometry.torus(radius = 0.5, tube = 0.2, radialSegments = 16, tubularSegments = 32);
Geometry.cone(radius = 0.5, height = 1, radialSegments = 24, caps = true);
Geometry.capsule(radius = 0.5, height = 1, capSegments = 8, radialSegments = 16); // height は円柱部分
Geometry.circle(radius = 0.5, segments = 32);   // XZ 平面・法線 +Y
Geometry.ring(inner = 0.3, outer = 0.5, segments = 32);
```

既存: `box` / `sphere` / `plane` / `cylinder` / `grid`。すべて `params` を持つので、`Geometry.fromParams(g.params)` でシーン JSON から再生成できます。

## Geometry メッシュ処理

```js
const g = Geometry.box(1, 1, 1);

g.applyMatrix(mat4.compose(mat4.create(), [10, 0, 0], [0, 0, 0, 1], [2, 2, 2])); // 位置 + 法線(逆転置)
const welded = g.weldVertices({ precision: 6 });   // 位置/法線/UV/色/モーフが一致する頂点を統合（元は不変）
const flat = g.toNonIndexed();                     // インデックス展開
g.flipWinding({ normals: true });                  // 表裏反転（既定で法線も反転）
```

- `weldVertices` は新しい `Geometry` を返します。属性が違う頂点は統合しません。
- `applyMatrix` / `flipWinding` は自身を変更し、`needsUpdate()` で GPU 再転送を要求します。
- 静的バッチングの `mergeGeometries(list, matrices)` は従来どおり `ResourceManager` 側です。

## 逆運動学（IK）

```js
import { CCDSolver, TwoBoneIK, Skeleton } from './src/index.js';

// 汎用 CCD（任意長のチェーン）
const ik = new CCDSolver({
  chain: [shoulder, elbow, hand],   // 根 → 末端
  target: [1.2, 0.8, 0],
  iterations: 12, tolerance: 0.01, maxAngle: Math.PI / 3, weight: 1
});
const r = ik.solve();              // { iterations, error, converged }

// 3 関節の解析解 + pole
new TwoBoneIK({ root: hip, mid: knee, end: foot, target: [0, 0.5, 1], poleTarget: [0, 0, 5] }).solve();

// Skeleton から名前で
skeleton.solveIK({ chain: ['upperArm', 'foreArm', 'hand'], target: [x, y, z], solver: 'ccd', iterations: 20 });
skeleton.solveIK({ chain: ['hip', 'knee', 'foot'], target: [x, y, z], solver: 'two-bone', poleTarget: [px, py, pz] });
```

- `weight` は 0..1 の部分適用、`maxAngle` は 1 回の回転の上限（発散・反転の抑制）。
- `limits` は各ボーンのローカル XYZ オイラー角 `{ min:[x,y,z], max:[x,y,z] }` で近似的にクランプします。
- `Skeleton.solveIK` は既定で解決後に `updateSkins()`（CPU スキニング）を呼びます。

制限: 非一様スケールは近似。リミットは特異点付近で不安定。物理拘束と同時に解くことはしません。GPU スキニングは未実装です。

## SAP（Sweep and Prune）広域探索

```js
const world = new CollisionWorld({ broadphase: 'sap' });       // または world.setBroadphase('sap')
const rigid = new RigidBodyWorld({ broadphase: 'sap' });
// 軸の自動選択を止める場合: new SAPBroadphase(world, { axis: 0 })
```

- AABB 中心の分散が最大の軸を自動選択し、前回の順序を利用した挿入ソートで毎ステップ整列します。
- 既存の `hash` / `tree` / `brute` と同じインターフェース（`queryAABB` / `raycast` / `stats.tests`）。
- 衝突テストは総当たりと完全一致（漏れ・重複・余分なし）することを 7 シーン × 移動/追加/削除/無効化で検証済み。剛体の接触集合も hash/tree/brute と一致。
- `auto` は従来どおり `brute`/`hash`/`tree` から選び、`sap` は明示指定のみです（既存世界の挙動を変えないため）。

## ソフトウェア・オクルージョンカリング

```js
// 単体
const oc = new SoftwareOcclusionCuller({ width: 160, height: 120 });
oc.addOccluder(wallMesh);
oc.update(camera, { aspect: canvas.width / canvas.height });
if (!oc.isVisible(someMesh)) { /* 完全に隠れている */ }

// エンジンへ接続（renderer.visibilityFilter を合成）
engine.enableOcclusionCulling({ minRadius: 2, marginPixels: 1 });
engine.disableOcclusionCulling();
```

- 低解像度バッファへ AABB オクルーダを保守的にラスタライズし、対象物の画面バウンディングボックス全体が手前のオクルーダで覆われている場合だけ「不可視」と判定します。
- 対象物が画面外なら不可視。カメラの後ろに跨る物・カメラがオクルーダ内部・スキニング/モーフで AABB が変わる物は常に可視扱い（安全側）。
- 半透明・加算合成のマテリアルはオクルーダにしません。
- 既存フックとの合成: `attach()` は既存の `renderer.visibilityFilter` を保存し、両方が true のときだけ描画します。`detach()` で元に戻します。

制限: 透視カメラのみ。正投影では何も隠しません。深度上界は AABB の最大距離なので、大きなオクルーダほど控えめです。GPU オクルージョンクエリ（WebGL2 の `ANY_SAMPLES_PASSED` 等）は使っていません。実 GPU でのフレーム時間短縮効果は未計測です。
