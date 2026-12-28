> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# 剛体物理 `RigidBodyWorld`（1.2.0）

3D 剛体（回転・慣性・接触マニフォールド・逐次インパルス）。既存の `PhysicsWorld`（球のみ・粒子向け）と `CollisionWorld` は**変更せず並存**します。ゲーム固有の機能（AI・武器・ステージ等）は含みません。

## 使い方
```js
const engine = new Engine(canvas);
const w = engine.enableRigidBodyPhysics({ gravity: [0,-9.81,0], interpolate: true });
w.addBody({ type: 'static', shape: 'plane', normal: [0,1,0], offset: 0 });
const h = w.addBody({ shape: 'box', halfExtents: [.5,.5,.5], position: [0,5,0], mass: 2, node: mesh });
w.applyImpulseAtPoint(h, 0,3,0,  0.2,0,0);
// engine のループが advance() と Node 同期を行う。単体なら w.advance(realDt)
```
`RigidBodyWorld` は単体でも使えます（`import { RigidBodyWorld } from './src/index.js'`）。

## 実装状況
| 項目 | 状態 | 備考 |
|---|---|---|
| static / dynamic / kinematic / sensor / lockRotation（軽量） | 実装 | ハンドルは世代付き（`HandleAllocator`）。無効・削除済みは false/null を返す |
| 姿勢（クォータニオン）・角速度・トルク・ワールド慣性 | 実装 | 位置更新は指数写像で厳密。ジャイロ項は陰的（Catto 2015、Newton 1 回） |
| 慣性: 球・箱(OBB)・カプセル | 実装（解析解） | 一様密度。カプセルは円柱+半球の厳密式。**重心オフセット・複合形状は未対応** |
| 接触マニフォールド（最大4点・特徴ID・累積インパルス） | 実装 | 下記対応表。法線は a→b |
| ソルバ: 逐次インパルス、ウォームスタート、スプリットインパルス、反発しきい値、静/動摩擦 | 実装 | 摩擦の組合せは既定 √(a·b)（動摩擦は静摩擦以下に制限）、反発は max |
| CCD | **部分実装** | 下記「CCD の範囲」 |
| スリープ | 実装 | 接触でつながった島単位。閾値・時間はオプション。接触・力・インパルス・setPosition 等で起床 |
| 拘束 | **実験的** | `DistanceConstraint` / `BallSocketConstraint` / `HingeConstraint` / `FixedConstraint` / `SpringConstraint` / `SliderConstraint` / `ConeConstraint` / `GenericConstraint`。Hinge は回転制限・トルク制限モーター、Slider は軸移動・ストローク制限・力制限モーター、Cone は角度制限、Generic は6軸の上下限に対応。 |

### HingeConstraint

```js
world.addConstraint(new HingeConstraint({
  a: fixedBody, b: doorBody,
  anchorA: [0, 0, 0], anchorB: [-1, 0, 0], // body-local pivot positions
  axisA: [0, 0, 1], axisB: [0, 0, 1],      // body-local hinge axes
  lowerLimit: -1.2, upperLimit: 1.2,        // optional, radians
  motorEnabled: true, motorSpeed: 0.5,      // optional, radians/second
  maxMotorTorque: 12                         // optional torque cap
}));
```

`HingeConstraint` is experimental and uses the existing iterative velocity solver. Motor torque is applied as a per-step impulse cap (`maxMotorTorque * dt`); it is a velocity motor, not a position servo. Axis and anchor correction quality depends on the world solver iteration count.

### SliderConstraint and ConeConstraint

```js
world.addConstraint(new SliderConstraint({
  a: rail, b: carriage, axisA: [1, 0, 0],
  lowerLimit: 0, upperLimit: 3,
  motorEnabled: true, motorSpeed: 0.5, maxMotorForce: 40
}));
world.addConstraint(new ConeConstraint({
  a: body, b: limb, axisA: [0, 1, 0], axisB: [0, 1, 0], maxAngle: 0.7
}));
```

These use the same experimental iterative velocity solver. Slider motor force is converted to a per-step impulse cap. `GenericConstraint` accepts three-element `linearLower` / `linearUpper` and `angularLower` / `angularUpper` arrays; angular bounds use relative Euler angles and can become less stable near their singularities.
| Node 同期 | 実装 | dynamic→Node、kinematic は Node の動きを速度化。Slerp 補間は描画用で物理状態を変えない。親から外された Node は自動解除 |
| 固定刻み | 実装 | accumulator・最大サブステップ・時間予算（`stepBudgetMs`）・pause/resume・timeScale・破棄時間 `droppedTime` |
| デバッグ描画 | 実装（既定 OFF） | `DebugDraw.rigidBodyWorld(w, {enabled:true})`: 形状・AABB・接触点・法線・深度・速度・角速度・重心・慣性・状態色 |
| 統計 | 実装 | `getStats()`。CPU 時間のみ（GPU 時間とは別） |

### 接触の対応表
球×球、球×箱、箱×箱（SAT 15軸+クリッピング）、箱×平面、球×平面、OBB×OBB（=箱×箱）、カプセル×{球,カプセル,箱,平面}。
**カプセル×箱は近似マニフォールド**（線分上の最近点＋端点）で、厳密な多点ではありません。平面は静的のみ（dynamic の平面は例外）。未対応の組合せは `onWarning` に警告し `stats.unsupportedPairs` に数えます（黙って無視しません）。

### CCD の範囲
- 対象: 高速（`ccdThreshold` 以上の移動量）の dynamic。TOI は**芯球**（球は厳密、箱・カプセルは最小半径で近似）を、スイープ AABB のクエリ結果と平面に当てて求める。
- TOI の位置で止め、残り時間は失い、接触は次ステップで解決する。TOI≈0 は無視（張り付き防止）。
- 回転による貫通、細長い箱の側面、複数物体の同時 TOI、動く物体どうしの正確な TOI は保証しない。

## 数値・規約
- 単位は SI（m・kg・s）。右手系、Y 上。
- 力・トルクは**ステップごとにクリア**される（持続力は毎フレーム与える）。
- 接触イベントは begin/end。スリープ中は end が出ず、起床直後に begin が再度出ることがある。
- `contactAngularDamping`（既定 1.0）: 接触中の物体に角減衰を足す**転がり/ねじり抵抗の近似**。転がり/ねじり摩擦そのものは未実装で、これが無いと球が空転し続けて眠れない。純粋な転がりを見たいときは 0 にする。
- 決定性: 同一エンジン・同一環境・同一操作列で `stateHash()` が一致することをテストで確認。**異なるブラウザ/CPU/JIT 間の一致は保証しない**（浮動小数点・Math 関数の差）。

## 性能（Node v22.23.4、2 コア Xeon 2.1GHz。**この環境の CPU 時間のみ。GPU・SwiftShader・実ブラウザの値とは別物**）
計測: `node --expose-gc bench/rigid-bench.mjs`（生データ `bench/results/rigid-v1.2-node.json`）。1 ステップ=1/60 s。「動作中」は生成直後 10 ステップ後の 20〜60 ステップ、「後期」は最大 600 ステップ（実時間 45 秒で打ち切り）進めた後の 20〜60 ステップ。S1=散在球、S2=箱の塔（高さ8）、S3=球+カプセルの密集、S4=静的箱+動的球、S5=3形状・静的10%・kinematic・高速弾の混在。

| シーン | 物体数 | 動作中 median/P95/P99/max (ms) | 候補対 | 接触対 | 接触点 | 後期 median/P95/P99/max (ms) | 後期の睡眠数 |
|---|---:|---|---:|---:|---:|---|---:|
| S1 散らばった球 | 105 | 1.677/5.967/8.724/8.724 | 43 | 37 | 37 | 0.403/0.859/7.837/7.837 | 77 |
| S1 散らばった球 | 1005 | 1.716/6.666/12.869/12.869 | 221 | 171 | 171 | 1.644/10.44/53.258/53.258 | 438 |
| S1 散らばった球 | 5005 | 4.104/10.246/12.617/12.617 | 402 | 223 | 223 | 33.503/38.203/39.154/39.154 | 899 |
| S1 散らばった球 | 10005 | 8.306/15.502/43.966/43.966 | 644 | 319 | 319 | 74.37/79.407/83.655/83.655 | 356 |
| S2 箱の積み上げ | 101 | 1.187/5.91/10.294/10.294 | 89 | 89 | 354 | 0.003/0.004/0.026/0.026 | 100 |
| S2 箱の積み上げ | 1001 | 7.79/15.168/46.112/46.112 | 909 | 909 | 3636 | 0.002/0.002/0.024/0.024 | 1000 |
| S2 箱の積み上げ | 5001 | 60.59/74.053/76.358/76.358 | 5000 | 5000 | 20000 | 0.001/0.002/0.018/0.018 | 5000 |
| S2 箱の積み上げ | 10001 | 103.89/133.99/134.467/134.467 | 10000 | 10000 | 40000 | 0.002/0.005/0.027/0.027 | 10000 |
| S3 群衆(密集) | 105 | 1.169/6.019/10.352/10.352 | 46 | 36 | 40 | 0.32/0.504/0.758/0.758 | 94 |
| S3 群衆(密集) | 1005 | 3.327/7.916/14.684/14.684 | 886 | 513 | 565 | 6.06/8.501/10.145/10.145 | 76 |
| S3 群衆(密集) | 5005 | 5.912/9.063/21.117/21.117 | 2041 | 1040 | 1067 | 33.727/41.358/49.088/49.088 | 226 |
| S3 群衆(密集) | 10005 | 12.828/25.523/34.584/34.584 | 3784 | 1785 | 1793 | 74.972/88.825/89.097/89.097 | 196 |
| S4 静的環境+動的球 | 105 | 0.77/3.417/5.221/5.221 | 36 | 21 | 21 | 0.057/0.084/0.154/0.154 | 43 |
| S4 静的環境+動的球 | 1005 | 1.706/6.965/14.233/14.233 | 393 | 165 | 165 | 0.741/1.296/1.375/1.375 | 547 |
| S4 静的環境+動的球 | 5005 | 4.184/12.032/13.462/13.462 | 235 | 75 | 75 | 7.865/8.587/9.243/9.243 | 2096 |
| S4 静的環境+動的球 | 10005 | 7.014/13.781/14.022/14.022 | 231 | 79 | 79 | 19.435/20.845/21.47/21.47 | 3457 |
| S5 混在負荷 | 107 | 0.756/5.332/6.717/6.717 | 55 | 35 | 49 | 0.484/0.715/1.066/1.066 | 80 |
| S5 混在負荷 | 1007 | 1.138/2.919/4.255/4.255 | 316 | 184 | 265 | 1.296/2.869/3.208/3.208 | 684 |
| S5 混在負荷 | 5015 | 7.4/20.313/34.815/34.815 | 971 | 418 | 510 | 40.539/60.946/66.076/66.076 | 365 |
| S5 混在負荷 | 10025 | 13.962/19.037/19.1/19.1 | 1814 | 735 | 887 | 99.506/122.982/158.919/158.919 | 262 |

- 積み上げ（S2）は全員が眠ると 0.001〜0.002 ms。眠らない物体が多いと線形に近く悪化する（S1/S3 の後期 5k〜10k で 33〜75 ms）。**10k 体の動的な混在シーンは 60 fps（16.7 ms）に収まらない**（S5 10k 後期 約100 ms）。
- 球・カプセルは転がり/ねじり抵抗が近似のため、後期でも眠らない物体が残る（睡眠数の列を参照）。
- 1 ステップの確保: 定常状態で約 1.5 KB/step 程度（JIT 雑音を含む実測）。配列の毎ステップ確保は無いが、厳密に 0 とは測っていない。GC は計測区間で 0 回。

### 旧 `PhysicsWorld` との参考比較（median ms、同配置・球のみ）
旧は**球のみ・回転/箱/カプセル/積み上げ安定化/スリープ/CCD なし**の別モデルで、機能同等の比較ではありません。同じ球配置では旧のほうが速いです（剛体は 1 ステップあたり数倍〜十数倍のコスト）。粒子を大量に飛ばす用途は従来の `PhysicsWorld` を使ってください。

| シーン | 物体数 | 旧 動作中 | 旧 後期 | 新 動作中 median | 新 後期 median |
|---|---:|---|---|---:|---:|
| S1 | 100 | 0.163/0.21/1.821/1.821 | 0.037/0.048/0.054/0.054 | 1.677 | 0.403 |
| S1 | 1000 | 0.582/1.372/1.421/1.421 | 0.465/0.527/0.591/0.591 | 1.716 | 1.644 |
| S1 | 5000 | 2.504/2.821/2.858/2.858 | 2.886/3.024/3.18/3.18 | 4.104 | 33.503 |
| S1 | 10000 | 4.691/4.753/4.804/4.804 | 6.568/8.377/8.716/8.716 | 8.306 | 74.37 |
| S3 | 100 | 0.022/0.027/0.035/0.035 | 0.024/0.039/0.135/0.135 | 1.169 | 0.32 |
| S3 | 1000 | 0.266/0.315/0.329/0.329 | 0.305/0.331/0.35/0.35 | 3.327 | 6.06 |
| S3 | 5000 | 2.508/2.607/2.607/2.607 | 2.472/2.796/3.625/3.625 | 5.912 | 33.727 |
| S3 | 10000 | 3.623/3.794/3.871/3.871 | 5.601/6.461/7.359/7.359 | 12.828 | 74.972 |


### ブロードフェーズ 'auto' の閾値
`bench/rigid-broadphase-threshold.mjs` で総当たり/ハッシュ/ツリーを比較（`bench/results/rigid-broadphase-threshold-v1.2-node.json`）。交差は 48〜96 体付近で、差は 0.03 ms 未満。`bruteForceThreshold: 24` は保守的で実害のない値のため据え置き。

## 既知の制限
- 重心オフセット・複合形状・メッシュ/凸包・ハイトフィールド: 未対応。
- 転がり/ねじり摩擦、Generic 6-DOF constraint: 未実装。各拘束ソルバーは実験的で、製品向けの完全な拘束ソルバーではありません。
- カプセル×箱は近似マニフォールド。CCD は上記の近似。
- 大質量比（≥100:1）の積み上げは反復回数を増やさないと沈み込む場合がある（未系統測定）。
- WebGPU・GPU 物理・ソフトボディ・流体・破壊は範囲外。

## テスト
`tests/unit/rigid.test.js`（60件）: 慣性（解析解・数値積分）、マニフォールド、A 自由落下（離散厳密解）、B 反発（運動量保存・反発式）、C 摩擦（μg・転がり 5/7・静止摩擦円錐）、D 回転・ジャイロ、E 慣性差、F 積み上げ（10段 5秒）、G 斜面、H kinematic、I 高速衝突（CCD 有無）、J スリープ、K 決定性（hash/tree/brute の接触集合一致も）、API 堅牢性、Node 同期、補間、拘束。L（1.1 回帰）は既存 134 件の全通過で確認。
