> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# Game Runtime Core（1.3）— 使い方ガイド

MASSIVE ENGINE を「3D 描画ライブラリ」から「一般的な 3D ゲームを動かせる実行環境」にするための層です。
既存の描画（`Engine`）・剛体物理（`RigidBodyWorld`）・入力（`InputManager`）・リソース管理を**書き換えずに**、その上へ次を追加しました。

| 追加したもの | 場所 | 一言で |
|---|---|---|
| ゲームループ | `src/game/loop.js` | Update / FixedUpdate / LateUpdate / Render、固定刻み、一時停止、速度変更、タブ非表示、暴走防止 |
| ECS | `src/game/ecs.js` | Entity・Component・System・クエリ・親子・タグ/レイヤー・プレハブ・オブジェクトプール |
| 入力 | `src/game/input.js` | アクション/軸/アクションマップ、押下・保持・解放、視点操作、ポインターロック |
| シーン | `src/game/scene.js` | 切り替え、非同期読み込み、解放保証、ゲーム状態の引き継ぎ |
| ゲームオブジェクト | `src/game/objects.js` | キャラ/NPC/アイテム/トリガー/エフェクト、剛体連携、レイキャスト・範囲検索、インタラクション |
| `Game` | `src/game/game.js` | 上記すべてをまとめた入口 |

既存コードへの変更は **2 つの公開メソッドの追加だけ**です（`Engine#stepFrame(dt)`、`RigidBodyWorld#prepareKinematicNodes(steps)`）。既存の挙動・既存テスト 194 件は変わっていません。Three.js 等への依存はありません。

---

## 1. 最小の例（30 行）

```html
<canvas id="c" style="width:100%;height:70vh"></canvas>
<script src="dist/massive-engine.js"></script>
<script>
const game = new MassiveEngine.Game({ canvas: document.getElementById('c'), fixedTimeStep: 1 / 60 });
game.input.bind('jump', ['Space']);
game.input.bindAxis('moveX', { negative: ['KeyA'], positive: ['KeyD'], pad: 0 });
game.input.bindAxis('moveY', { negative: ['KeyS'], positive: ['KeyW'], pad: 1, padInvert: true });

game.scenes.register('main', {
  onEnter(ctx) {                                                    // シーンに入ったとき 1 回
    ctx.addBody({ type: 'static', shape: 'box', halfExtents: [20, 0.5, 20], position: [0, -0.5, 0] });
    ctx.addNode(new MassiveEngine.Mesh(MassiveEngine.Geometry.box(40, 1, 40), new MassiveEngine.Material({ color: 0x6fae5a })))
       .setPosition(0, -0.5, 0);
    this.hero = ctx.character({ name: 'hero', position: [0, 2, 0],  // 剛体（カプセル）つきのキャラクター
      node: new MassiveEngine.Mesh(MassiveEngine.Geometry.sphere(0.5, 16, 10), new MassiveEngine.Material({ color: 0xff7a45 })) });
    game.camera.setPosition(0, 6, 12); game.camera.lookAt(0, 1, 0);
  },
  onFixedUpdate(ctx, dt) {                                          // 固定刻み（物理の直前）。移動はここで
    const v = ctx.input.vector('moveX', 'moveY', this.mv || (this.mv = { x: 0, y: 0 }));
    const vel = ctx.objects.getVelocity(this.hero);
    ctx.objects.setVelocity(this.hero, v.x * 5, vel[1], -v.y * 5);
  }
});
game.scenes.load('main').then(() => game.start());
</script>
```

- `canvas` を渡さなければ描画なし（headless）で動きます。ユニットテストやサーバー側のロジックに使えます。
- すでに作った `Engine` を使うなら `new Game({ engine })`。Engine 自身のループは止まり、Game が駆動します（`engine.addUpdate` / `tween` / `Animator` / `addSystem` / Engine 側の物理は Game の Update 内で動き続けます）。

動くサンプルは `examples/` にあります（`node tools/serve.mjs 8080` → http://localhost:8080/）。

| ページ | 内容 |
|---|---|
| `examples/game-sample.html` | **ゲームサンプル**: タイトル → ステージ（コイン 5 枚・NPC・ゴール）→ クリア。3 シーン・物理・トリガー・インタラクション・エフェクトプール・ポーズ |
| `examples/game-input-demo.html` | **入力デモ**: 押下/保持/解放、FixedUpdate 用ラッチ、軸、視点、ポインターロック、マップ切替 |
| `examples/game-entity-demo.html` | **Entity 管理デモ**: 5,000〜100,000 体の一括更新、弾のオブジェクトプール、タグ検索、無効化 |
| `examples/game-scene-demo.html` | **シーン切替デモ**: 剛体・Node・GPU ジオメトリが切替で残らないことを 20 回切替で数値確認 |

---

## 2. ゲームループ

```
フレーム（requestAnimationFrame）
  ├─ 実時間 dt を計算し maxFrameDt（既定 0.1 秒）で切り詰める
  ├─ 入力を読む（ゲームパッド）／キネマティックの準備
  ├─ ［一時停止中でなければ］
  │    ├─ FixedUpdate × 0〜maxSubSteps 回   （常に fixedTimeStep 秒。物理はここ）
  │    ├─ Update(dt)        dt = 実時間 × timeScale
  │    └─ LateUpdate(dt)
  ├─ Render(alpha)          描画。剛体 Node は alpha で補間
  └─ 入力のフレーム状態（pressed/released/マウス移動量）をクリア
```

- **描画 FPS と物理は分離**: 物理（`RigidBodyWorld.step`）は FixedUpdate の中だけで進みます。144Hz でも 30Hz でも 1 秒あたりの物理ステップ数は同じ（`fixedTimeStep` の逆数）で、描画側は補間で滑らかに見せます（テストで確認済み）。
- **FixedUpdate の dt は常に `fixedTimeStep`**。揺れるのは「1 フレームに何回呼ばれるか」だけです。
- **暴走防止（3 段）**: ①1 フレームで受け取る時間を `maxFrameDt` に切り詰め、②1 フレームの固定ステップ数を `maxSubSteps` に制限（超過分は破棄して `stats.droppedTime` に記録）、③`stepBudgetMs` を指定すると、固定ステップの合計時間が予算を超えた時点で残りを破棄します（死のスパイラル防止）。
- **一時停止** `game.pause()` はゲーム内時間（Update・FixedUpdate・物理）だけを止め、描画と入力は続きます（ポーズメニュー用に `game.onPausedUpdate(fn)` が毎フレーム呼ばれます）。`resume()` で再開。停止中の実時間は加算されないので、再開直後に物理が「追いつこう」として暴走することはありません。
- **停止** `game.stop()` はループ（rAF）自体を止めます。`start()` で再開。
- **速度変更** `game.setTimeScale(0.3)`（0 以上）。Update の dt と固定ステップの回数の両方に効きます（FixedUpdate の dt は変わらず、回数が増減します）。
- **FPS 制限** `new Game({ targetFps: 30 })` / `game.setTargetFps(30)`。間引いたフレームの時間は貯めて次に回すので、ゲーム内時間は遅れません。
- **非表示タブ**: `document.hidden` になるとループを止め、戻ると再開します（`pauseWhenHidden: false` で無効化）。復帰後の最初のフレームの dt は 0 で、非表示だった時間は加算されません。
- **コマ送り** `game.pause(); game.stepFrame()` で 1 ステップだけ進みます。

### コールバックの登録

```js
const off = game.onUpdate(dt => { ... });          // 解除は off()
game.onFixedUpdate(fixedDt => { ... });            // 物理の直前
game.onLateUpdate(dt => { ... });
game.onRender((alpha, rawDt) => { ... });          // 描画の直前
game.onPausedUpdate(rawDt => { ... });             // 一時停止中のみ
```
例外はフックごとに捕捉して `game.on('error', fn)` へ渡され、ループは止まりません。

---

## 3. Entity & Component System

```js
const w = game.world;
const Pos = w.defineComponent('Pos', { x: 0, y: 0, z: 0 });                         // 数値だけ → 型付き配列（SoA）
const Hp  = w.defineComponent('Hp', { hp: { type: 'i32', default: 100 } });         // 型指定: f64(既定) f32 i32 u32 i16 u16 i8 u8
const Boss = w.defineComponent('Boss');                                              // タグ（データなし）
const Bag = w.defineComponent('Bag', { object: true, create: () => ({ items: [] }), reset: o => { o.items.length = 0; } }); // 文字列・配列用（プールされる）

w.reserve(100000);                                      // 最大数を先に確保（実行中の再確保を避ける）
const e = w.create({ name: 'orc', tags: ['enemy'], layer: 'enemy', components: { Pos: { x: 3 }, Hp: null, Boss: null } });

w.addSystem({ name: 'move', phase: 'update', order: 0, query: [Pos], update(dt, q) {
  const x = Pos.x;                                      // ★配列参照は update の中で取る（成長で差し替わるため）
  for (let k = 0; k < q.count; k++) { const i = q.dense[k]; x[i] += dt; }   // i はエンティティの index
} });
```

- **ハンドルと index**: 外へ渡す ID は世代つきハンドル。削除したハンドルは `isAlive()` が false になり、同じスロットが再利用されても古いハンドルは別物として扱われます。システムのループでは index を使い、必要なら `w.handle(i)` でハンドルに戻します。
- **クエリ**: `w.query([A, B])` または `w.query({ all: [A], none: [C] })`。コンポーネントの追加・削除・有効/無効で**増分更新**されるので、毎フレームの走査は該当エンティティだけです。同じ条件は同じ Query を返します（キャッシュ）。**ホットパスで毎フレーム `query()` を呼ばず**、事前に変数へ取っておいてください（呼ぶたびに条件文字列を作ります）。
- **構造変更は保留**: システム実行中の `destroy` / `remove` / `setEnabled` はそのシステムの終了後にまとめて適用されます。ループ中に配列が壊れず、同じエンティティを 2 回処理することもありません。`isAlive` は破棄予約済みを false として返します。
- **有効/無効**: `setEnabled(h, false)` でクエリから外れ、更新されなくなります。親が無効なら子も実効的に無効（`isActive`）。子の自己無効は親の再有効化では復活しません。
- **親子**: `create({ parent })` / `setParent` / `getChildren` / `getParent`。親を `destroy` すると子孫も破棄されます（深い階層でもスタックを溢れさせません）。`world.getWorldMatrix(h, game.C.Transform, out)` は親から子までのTRSを合成した行列を返します。親がTransformを持たない場合は単位変換です。この問い合わせAPIはNodeや物理状態へ自動同期しません。見た目の階層には引き続き `Node` のシーングラフを使ってください。

  `game.objects.enableNodeHierarchySync()` を有効にすると、late-updateでECS親子をNode親子へ同期できます。親・子の両方にNodeがあり、両方が非剛体の場合に接続します。返された関数、または `disableNodeHierarchySync()` で解除できます。解除時は子Nodeをシーン直下へ移し、ローカルTRSを保ちます（そのためワールド位置が変わる場合があります）。Nodeの親がない中間ECSエンティティや剛体をまたいだ変換は合成しません。

  ```js
  const worldMatrix = new Float64Array(16); // 毎回使い回せる出力領域
  game.world.getWorldMatrix(child, game.C.Transform, worldMatrix); // 列優先 4×4
  const worldX = worldMatrix[12], worldY = worldMatrix[13], worldZ = worldMatrix[14];
  ```
- **検索**: `findByTag(tag, out)`（タグは 32 種まで）、`findByLayer(layer, out)`（レイヤー 0〜31、`defineLayers([...])` で名前付け）、`findByName` / `findAllByName`。`out` 配列を渡すと毎回の確保がありません。
- **プレハブとプール**:
  ```js
  w.definePrefab('bullet', { components: { Pos: null, Life: { t: 2 } }, tags: ['bullet'], onSpawn(h, w) {}, onDespawn(h, w) {} });
  const pool = w.createPool('bullet', { initial: 256, max: 1024 });     // 無効状態で事前生成
  const b = pool.acquire({ components: { Pos: { x: 1 } } });            // 有効化して初期値へリセット（新規生成なし）
  w.despawn(b);                                                          // プール由来ならプールへ返却、そうでなければ destroy
  ```
  プール由来の個体は返却時に無効化されクエリから外れ、再利用時に既定値/プレハブの初期値へ戻ります（オブジェクト型コンポーネントも `reset` されます）。上限 `max` に達すると `acquire()` は 0 を返します。
- **オーナー（シーン所有）**: 各エンティティは「所有シーン」を持ち、シーンを離れると自動で破棄されます（owner 0 は永続）。

### ゼロアロケーションの考え方
更新ループでは、`query.dense` を走査して型付き配列を読み書きするだけなので、**毎フレームのオブジェクト・配列の確保がありません**。10 万エンティティで 1,000 フレーム回したときのヒープ増加は約 3 KB でした（`bench/game-bench.mjs`、GC 強制後）。`findByTag(tag, out)` や `input.vector(..., out)` のように `out` を渡す API は、渡さないと 1 回ごとに配列/オブジェクトを作ります。

---

## 4. 入力

```js
const input = game.input;
input.bind('jump', ['Space', 'Pad0']);                         // 'KeyW' 'Space' 'Mouse0' 'MouseLeft' 'Pad3' 'Touch' ... 従来の 'key:KeyW' も可
input.bindAxis('moveX', { negative: ['KeyA', 'ArrowLeft'], positive: ['KeyD', 'ArrowRight'], pad: 0 });
input.bindPreset('fps');                                       // WASD・ジャンプ・走る・撃つ・狙う・操作・ポーズ、ゲームパッド対応

input.down('jump');       // 押している間 true
input.pressed('jump');    // 押された最初のフレームだけ true（Update 用）
input.released('jump');   // 離された最初のフレームだけ true
input.pressedFixed('jump');   // FixedUpdate 用（下記）
input.axis('moveX');                       // -1..1
input.vector('moveX', 'moveY', out);       // 斜めで長さ 1 に正規化
input.look(dt, out);                       // 視点の移動量（ラジアン）= マウス移動量×感度 + 右スティック
input.pointer(out);                        // マウスまたは最初の指: x, y, ndcX, ndcY, down, type
input.mouse; input.wheel; input.touches; input.gamepad;
input.requestPointerLock(); input.pointerLocked; input.exitPointerLock();
input.useMap('menu');                      // アクションマップの切り替え（'default' と別に何個でも）
input.setEnabled(false);                   // メニュー表示中など
```

- **FixedUpdate で「押した瞬間」を取りこぼさない**: `pressed()` はそのフレームの Update でだけ真です。固定ステップは 1 フレームに 0 回のことも 2 回のこともあるので、FixedUpdate 内では **`pressedFixed()` / `releasedFixed()`** を使ってください。押下は、次に実行される固定ステップで**ちょうど 1 回**真になります（60Hz 描画 × 30Hz 固定で 20 回押して 20 回すべて届くことをテストで確認）。
- **FPS/TPS**: 視点は `look()` を `pointerLocked`（または右ドラッグ）のときに使うのが定石です。`invertY`・`lookSensitivity`・`padLookSensitivity` で調整できます。サンプルは `game-sample.html`（TPS）と `game-input-demo.html`。
- **ゲームパッド**: Gamepad API（標準配置）。ボタン 0 = 下ボタン（A/×）、軸 0/1 = 左スティック、軸 2/3 = 右スティック。デッドゾーン既定 0.15。ゲームパッド・タッチは**実機では未確認**です（単体テストは偽の `navigator.getGamepads` と偽のイベントで行っています）。
- **タッチ**: 指の本数・位置・押下/解放を扱えます（`'Touch'` ソース）。仮想スティックなどの UI は含みません。
- ブラウザがウィンドウのフォーカスを失うと、押しっぱなしの状態は自動で解除されます。シーン切り替え時も入力状態をリセットします（`scenes.resetInputOnChange`）。

---

## 5. シーン管理

```js
game.scenes.register('level', {
  async onLoad(ctx) { this.map = await ctx.loadJSON(ctx.params.url); ctx.setProgress(0.8); },   // 非同期可
  onEnter(ctx) { /* オブジェクト生成 */ },
  onUpdate(ctx, dt) {}, onFixedUpdate(ctx, dt) {}, onLateUpdate(ctx, dt) {},
  onExit(ctx) {},     // 離れる直前（まだ残っている）
  onUnload(ctx) {}    // 解放の後
});
class Boss extends MassiveEngine.GameScene { onEnter(ctx) { ... } }        // クラス形式
game.scenes.register('boss', Boss);
await game.scenes.load('level', { url: 'maps/1.json', difficulty: 2 });     // 切替。ctx.params に渡る / ctx.from は前のシーン名
game.state.set('score', 10);                                                 // シーンをまたいで保持
```

**解放の保証**: ctx 経由で作ったもの、およびシーン有効中に生成されたエンティティは、離れるときにすべて解放されます。

次のシーンのデータやアセットは、`onPreload` で現在のシーンを動かしたまま準備できます。準備中にシーンオブジェクトは生成されません。

```js
game.scenes.register('level', {
  async onPreload(ctx) { return { map: await ctx.loadJSON(ctx.params.url) }; },
  onLoad(ctx, prepared) { this.map = prepared.map; },
  onEnter(ctx) { /* 実際の切替時にオブジェクトを作成 */ }
});
await game.scenes.preload('level', { url: 'maps/2.json' }); // 現在シーンは維持
await game.scenes.load('level', { url: 'maps/2.json' });    // 準備結果を onLoad へ渡す
```

| 対象 | 解放のされ方 |
|---|---|
| `ctx.spawn / character / npc / item / trigger / effect / prop`、シーン有効中の `game.objects.create` | エンティティ破棄 → 剛体削除 → Node をシーングラフから外し**GPU バッファ（ジオメトリ・テクスチャ）解放** |
| `ctx.addNode(node)` | シーングラフから外し GPU バッファ解放 |
| `ctx.addBody(def)` / `ctx.addCollider(def)` | 剛体 / 衝突体を削除 |
| `ctx.loadTexture(url)` / `ctx.loadOBJ(url)` | 参照カウントを release（0 で GPU 解放・登録解除） |
| `ctx.addSystem(sys)` | ECS システムを外す |
| `ctx.on(emitter, type, fn)` / `ctx.own(fnOrDisposable)` | リスナー解除 / 後始末の呼び出し（登録の逆順） |
| `persistent: true`（`ctx.spawn`）/ owner 0 のエンティティ | **残る**（プレイヤー・UI 用など） |

- **共有ジオメトリの扱い**: シーン解放では Node の GPU バッファを解放します（共有しているジオメトリも一度解放され、次に使うとき自動で再アップロードされます）。ゲーム中の通常の `destroy`（敵が死ぬなど）は、他のエンティティが共有しているジオメトリを守るため GPU を解放しません。
- **切替方式**: 通常の `load()` は「旧シーンを解放してから新シーンを読み込む」方式です。3.0では別途 `onPreload` によるデータ・アセットの先読みができますが、プリロード中のシーンオブジェクト生成や複数シーン同時実行には対応しません。
- `onPreload(ctx)` は制限付き `ScenePreloadContext` を受け取り、JSON化可能な `params` を使います。`loadTexture` / `loadOBJ` の参照は対応する `load()` に移り、`unpreload` / `clearPreloads` で取り消すと解放されます。`onPreload` がないシーンはプリロードできません。
- `load()` は最初にマイクロタスク境界を挟むので、Update の途中から呼んでも、そのフレームの処理が終わってから切り替わります。
- 進捗: `ctx.setProgress(p)` と `game.scenes.on('progress', e => ...)`、`'loading'` / `'enter'` / `'exit'` / `'loadError'` イベント。
- `game.state`: `get / set / patch / delete / snapshot() / restore(json) / reset()` と `'change'` イベント。状態は自動ではセーブに含まれませんが、保存コンテナへ独自フィールドとして加えて一緒に保存できます。

```js
const saves = new GameSaveStore(localStorage, { prefix: 'my-game:' });
const data = saveGame(game); data.userState = game.state.snapshot();
saves.save('slot-1', data);

const loaded = saves.load('slot-1');
if (loaded) { loadGameSave(loaded, { game }); game.state.restore(loaded.userState); }
```

`GameSaveStore` は `save` / `load` / `has` / `list` / `delete` / `clear` を提供します。保存領域の権限や容量の管理はホスト側の責任です。

解放の確認には `game.getResourceStats()`（エンティティ・剛体・Node・システム・GPU ジオメトリ/テクスチャ/バイト数）を使います。`examples/game-scene-demo.html` の「20 回切替」で、全項目が一致することを確認できます。

---

## 6. ゲームオブジェクト管理

```js
const O = game.objects;
const hero = O.character({ name: 'hero', tags: ['player'], layer: 'player', position: [0, 2, 0], node: heroMesh });
const npc  = O.npc({ position: [3, 1, 0], node: npcMesh, interact: { radius: 2.5, prompt: '話す', cooldown: 0.5, onInteract(self, actor) { ... } } });
const coin = O.item({ position: [5, 1, 0], node: coinMesh, behavior: { onTriggerEnter(self, other) { if (other === hero) O.destroy(self); } } });
const zone = O.trigger({ position: [0, 1, -10], halfExtents: [3, 2, 1], behavior: { onTriggerEnter(self, other) {}, onTriggerStay(self, other) {}, onTriggerExit(self, other) {} } });
const fx   = O.effect({ position: [1, 1, 1], node: sparkMesh, lifetime: 0.6 });           // 0.6 秒で自動 despawn（プール由来ならプールへ返却）
const box  = O.prop({ position: [0, 5, 0], node: boxMesh, body: { shape: 'box', halfExtents: [0.5, 0.5, 0.5], mass: 2 } });

O.setVelocity(hero, 3, 0, 0);  O.applyImpulse(hero, 0, 400, 0);  O.setPosition(hero, 0, 5, 0);  O.getPosition(hero, out);
O.interact(hero, { range: 3 });                                   // 最も近い Interactable を起動（'interact' イベントも発火）
O.nearestInteractable(x, y, z, maxDistance);                      // UI の「E: 話す」表示用
const hit = O.raycast([0, 1, 0], [0, 0, -1], 50, { ignore: hero, tag: 'enemy' });   // { entity, distance, point, normal } | null
O.overlapAABB(min, max, out, { tag, layerMask });  O.overlapSphere(center, r, out);
O.find({ kind: 'npc' });  O.find({ tag: 'enemy' });  O.find({ name: 'hero' });
```

- **種別（kind）= タグ**: `object / character / npc / item / effect / trigger` は自動でタグにもなります（`world.findByTag('npc')`）。
- **既定の剛体**: `character` / `npc` = カプセル（回転しない・スリープしない・質量 70）、`item` = 静的センサー球、`trigger` = 静的センサー箱。`body` で上書き、`body: null` で剛体なし。
- **剛体との連携**:
  - 剛体の `userData` にエンティティのハンドルが入り、接触イベントの相手を引けます。
  - 接触・トリガーのコールバック（`Behavior.onCollisionBegin/Stay/End`、`onTriggerEnter/Stay/Exit`）は、**物理ステップが終わった後**に配信されます。Stayは継続接触中の固定ステップごとに届きます。コールバック内で `destroy` / 生成をしても物理の走査を壊しません。`game.on('collisionBegin' | 'collisionStay' | 'collisionEnd' | 'triggerEnter' | 'triggerStay' | 'triggerExit' | 'interact', fn)` でも受け取れます。
  - `CollisionWorld` を併用する場合、Collider の `userData` にGameObjectハンドルを設定すると、その接触イベントも上記Behavior/Gameイベントへ配送されます。`emitStay: false` ではCollisionWorld由来のStayを抑制できます。
  - 固定ステップごとに、動いている剛体の位置・姿勢が `Transform` へ書き戻されます（静的・スリープ中はスキップ）。描画用の `Node` は `RigidBodyWorld` の補間つき同期で追従します。
  - 剛体なしのエンティティは `Transform` が持ち主で、LateUpdate で `Node` へ反映されます（位置・回転・スケール）。**剛体ありの場合、スケールは生成時に Node へ一度だけ反映**されます。
  - エンティティを `destroy` すると、剛体と Node も一緒に取り除かれます。
- **レイヤーと衝突**: `layers: ['default', 'player', 'enemy', ...]` を Game に渡すと、レイヤー番号が剛体の `group`（ビット）になります。`collidesWith: ['world', 'enemy']` で `mask` を指定できます。
- **レイキャスト**は最も近い剛体の持ち主を返します（`ignore` を渡すと貫通して次を探す、`tag` で絞り込み）。範囲検索は **AABB ベース**（`overlapSphere` も各剛体の AABB への最近点距離による近似）で、厳密な形状判定ではありません。
- **スリープ中の通常剛体**も最後に確認した接触ペアを使って `collisionStay` を通知します。接触形状は再計算されないため、Sleeping中に静的コライダー等を動かした場合は対象剛体を `game.rigid.wakeUp(handle)` で起こし、再判定させてください。センサーはスリープしないため、トリガー滞在イベントは固定ステップごとに届きます。

---

## 7. 物理（剛体）との時間管理

`Game` は `RigidBodyWorld` を内部に持ち（`game.rigid` / `game.physics`）、固定刻みは **Game の `fixedTimeStep` に揃えます**（`physics: { fixedTimeStep }` を渡しても Game 側が優先されます）。

- 物理は FixedUpdate の中で `rigid.step(fixedDt)` として進みます。`advance()`（RigidBodyWorld 自身の固定刻み）は使いません。時間の持ち主が 1 つなので、一時停止・timeScale・暴走防止が物理にも同じに効きます。
- 補間は既定で有効（`interpolate: true`）。描画の直前に `rigid.alpha` を設定して `syncTransforms()` を呼びます。
- 既存の `Engine` 側の物理（`engine.enablePhysics()` の粒子物理、**Web Worker 版を含む**）は、Game の Update の中で `engine.stepFrame(dt)` が呼ばれるため、そのまま動きます。一時停止中は止まります（実ブラウザテストで確認）。
- `game.disablePhysics()` / `new Game({ physics: false })` で剛体物理を持たない構成にもできます。`new Game({ collision: true })` で検出専用の `CollisionWorld`（固定ステップごとに `step()`）も使えます。

---

## 8. 性能と監視

```js
const p = game.enableProfiler();          // update / physics / late / render / frame / cpu / entities / rigidBodies を移動窓で集計
console.table(p.snapshot());
game.getStats();                          // fps, frameMs, cpuMs, cpuLoad, updateMs, fixedMs, lateMs, renderMs, fixedSteps, droppedTime, clampedFrames, entities, physics{}, render{}
game.getMemoryStats();                    // ECS 配列の byte 数、プール待機数、剛体容量、GPU バイト、JS ヒープ（performance.memory がある環境のみ）
game.getResourceStats();                  // シーン解放確認用の残存数
```

- **`cpuLoad`** は「そのフレームの CPU 時間 ÷ 1 フレームの予算（`targetFps` があればその間隔、なければ実測フレーム時間）」です。1.0 を超えると間に合っていません。
- JS ヒープは Chromium の `performance.memory` でのみ取れ、Firefox / Safari では `null` を返します（値は作りません）。
- 実測値（ECS の更新時間、生成/破棄の速度、プールの効果、剛体数ごとのフレーム CPU 時間、シーン切替時間）は [PERFORMANCE.md](PERFORMANCE.md) の「Game Runtime」の節にあります。
- 大規模化の指針: `world.reserve(N)` で最大数を先に確保する／頻繁に出し入れするものは `createPool`／毎フレームの `query()` 呼び出しを避ける／剛体は眠らせる（`allowSleep`）／固定ステップが重いときは `stepBudgetMs` を設定する。

---

## 9. 制限（正直な一覧）

[LIMITATIONS.md](LIMITATIONS.md) の「1.3 追加分」を参照してください。主なもの: シーンオブジェクトの完全な裏生成・レベルストリーミングは未実装／Node階層同期はNode付きの非剛体親子に限定／Sleep中のStayは最終確認接触を再利用するため、形状の再計算には `wakeUp()` が必要／範囲検索は AABB ベース／ゲームパッド・タッチは実機未確認／仮想スティック・UI・任意のbehavior状態自動保存・オーディオ連携・ネットワークは含まない。
