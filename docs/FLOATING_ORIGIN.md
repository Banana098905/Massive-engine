> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# Floating Origin（1.5）

数十〜数千 km 離れた場所では、Float32 の精度不足で**描画・物理が揺れます**（例: X=2,000,000 m では 1 ビットが約 0.125 m（5,000,000 m では 0.5 m））。
Floating Origin は「絶対座標（Float64）」と「描画座標（原点からの相対値）」を分け、プレイヤーが原点から離れたら**原点を動かして**描画座標を小さく保ちます。

```
描画座標 = 絶対座標 − origin        （origin は Float64。snap の倍数だけ動くので引き算に丸め誤差が出ない）
```

## 使い方
```js
const origin = new FloatingOrigin({ threshold: 1024, snap: 512 });   // 1024 m 離れたら 512 m の倍数ぶん原点を動かす
origin.attachGame(game);                                           // 物理・ECS Transform・シーン直下ノード・カメラを自動同期
const world = game.createStreamingWorld({ origin, ... });          // チャンクは「絶対座標 − origin」に置かれる
// 毎フレーム（プレイヤー移動後）:
origin.update(player.x, player.y, player.z);                       // 描画座標を渡す。必要なら再配置（戻り値 = 動いたか）
world.setCenter(playerRenderPos); world.update();
const abs = origin.toWorld(...playerRenderPos);                    // セーブは絶対座標で（毎回この変換を通す）
```

| API | 説明 |
|---|---|
| `new FloatingOrigin({threshold, snap, axes, x, y, z})` | `snap ≤ threshold`。`axes`: `'xz'`（既定。Y は動かさない）/ `'xyz'` |
| `update(x, y, z)` | 描画座標が原点から `threshold` を超えたら、現在位置に最も近い `snap` の倍数だけ原点を移動（各軸）。フックを呼ぶ。動いたら `true` |
| `shift(dx, dy, dz)` | 手動で原点を動かす（ワープ・ロード後の再配置） |
| `toWorld(rx,ry,rz)` / `toRender(wx,wy,wz)` | 座標変換（`out` 配列を渡すとアロケーションなし） |
| `onShift(fn)` | `(dx,dy,dz)` を受け取るフック。戻り値は解除関数 |
| `registerNode(node)` | 任意のノードを原点移動に追従させる |
| `serialize()` / `restore(s)` | 原点の保存/復元（セーブには**絶対座標**を保存し、原点は保存してもしなくても可） |
| `attachGame(game, {nodes, camera, ecs, physics})` | 接続する対象を選べる（既定すべて） |

## 原点移動で同期されるもの
- **StreamingWorld**: チャンクルートを絶対座標から置き直し。`setCenter` / `getHeightAt` / `getChunkAt` などの公開メソッドの **x, z は描画座標**（内部の chunk 座標・キャッシュ・生成は絶対座標）。
- **剛体（`RigidBodyWorld.shiftOrigin`）**: 位置・前回位置・平面・接触点を一括でずらし、ブロードフェーズを作り直す。**原点移動の前後で物理の相対関係は変わらない**（テスト済み）。
- **ECS Transform**、**シーン直下の子ノード**（`userData.noOriginShift = true` を除く）、**カメラと OrbitControls の target**。

## セーブ/ロード
座標は必ず絶対座標で保存してください（`origin.toWorld` を通す）。復元時は `origin.restore()` か `shift` で原点を合わせ、絶対座標 − 原点で描画座標へ戻します。

## 制約
- `StreamingWorld` のチャンクキーは `|cx|,|cz| < 32768`（64 m チャンクで **±2,097 km**）まで。これを超える世界は未対応です。
- 既定は X・Z のみ（`axes:'xz'`）。高さ方向が大きく変わる世界では `'xyz'` を検討してください（StreamingWorld 使用時は `'xz'` 推奨）。
- ユーザーが自前で保持している座標（独自のグローバル変数など）は自動では補正されません。`onShift` で補正してください。
- 原点の再配置の瞬間にだけ全ノードを書き換えるため、ノード数が極端に多いとそのフレームだけ負荷が出ます（`totalShift` ではなく `shifts` で頻度を確認できます）。
