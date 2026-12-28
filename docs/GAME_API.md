> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# Game Runtime API リファレンス（1.3）

使い方の流れは [GAME_RUNTIME.md](GAME_RUNTIME.md) を先に読んでください。ここは公開メソッドの一覧です。
すべて `MassiveEngine.*`（UMD）または `import { ... } from './dist/massive-engine.mjs'` で使えます。

エクスポート: `Game, GameLoop, GameWorld(=ECS World), SparseSet, GameInput, normalizeSource, SceneManager, SceneContext, ScenePreloadContext, GameScene, GameState, GameObjects, GAME_OBJECT_KIND`

---

## Game

`new Game(options)`（`Emitter` を継承）

| オプション | 既定 | 説明 |
|---|---|---|
| `canvas` / `engine` | なし | どちらも無ければ headless（描画なし）。`engine` を渡すと Engine 自身のループは止まり Game が駆動 |
| `fixedTimeStep` | 1/60 | 固定刻み（秒）。物理もこれに揃う |
| `maxSubSteps` | 8 | 1 フレームの固定ステップ上限（超過分は破棄） |
| `maxFrameDt` | 0.1 | 1 フレームで受け取る実時間の上限（秒） |
| `timeScale` | 1 | ゲーム速度 |
| `targetFps` | 0 | 0 = 制限なし（vsync） |
| `stepBudgetMs` | 0 | 固定ステップ合計の時間予算（0 = 無制限） |
| `pauseWhenHidden` | true | タブ非表示でループ停止 |
| `physics` | true | `false` で無効、オブジェクトで `RigidBodyWorld` のオプション |
| `collision` | false | `true`/オプションで `CollisionWorld` を有効化 |
| `layers` | なし | `['default','player',...]`（最大 32） |
| `world` | なし | `{ capacity, maxComponents }` |
| `state` | なし | ゲーム状態の初期値 |
| `input` | 有効 | `false` で無効、またはオプション（`deadzone, lookSensitivity, padLookSensitivity, invertY, element, keyTarget` ほか） |
| `engineOptions` | なし | 内部で作る `Engine` へのオプション |
| `autoStart` | false | 生成と同時に `start()` |
| `scheduler` / `document` | rAF / 実 document | テスト用の差し替え（`{ request(cb), cancel(id), now() }`） |
| `onError` | なし | `'error'` イベントの購読を省略した書き方 |

**プロパティ**: `world`（ECS）`C`（組み込みコンポーネント）`objects`（GameObjects）`input` `scenes` `state` `loop` `engine` `sceneGraph` `camera` `canvas` `resources` `rigid`（RigidBodyWorld、無効時 null）`collision` `isRunning` `isPaused` `time` `dt` `fixedTimeStep` `frame` `timeScale` `profiler`

| メソッド | 説明 |
|---|---|
| `start()` / `stop()` | ループの開始 / 停止（rAF を止める） |
| `pause()` / `resume()` / `togglePause()` | ゲーム内時間の停止 / 再開（描画・入力は継続） |
| `setTimeScale(v)` / `setTargetFps(v)` | ゲーム速度 / FPS 上限 |
| `stepFrame()` | 一時停止中に 1 ステップ進める |
| `enablePhysics(opt)` / `disablePhysics()` | 剛体物理の有効化 / 無効化（`game.rigid` を返す） |
| `enableCollision(opt)` / `disableCollision()` | 検出専用の衝突ワールド |
| `enableProfiler(opt)` | `Profiler` を返す（`snapshot()` で集計） |
| `onUpdate(fn)` `onFixedUpdate(fn)` `onLateUpdate(fn)` `onRender(fn)` `onPausedUpdate(fn)` | フック登録。解除関数を返す |
| `getStats()` | fps / frameMs / cpuMs / cpuLoad / updateMs / fixedMs / lateMs / renderMs / fixedSteps / droppedTime / clampedFrames / skippedFrames / entities / physics / render |
| `getMemoryStats()` | ECS 配列・プール・剛体容量・GPU バイト・JS ヒープ（Chromium のみ。無ければ null） |
| `getResourceStats()` | エンティティ・剛体・Node・システム・GPU ジオメトリ/テクスチャ/バイト |
| `dispose()` | 停止し、シーン・剛体・入力・自前の Engine を解放 |

**イベント**: `error` `warning` `collisionBegin` `collisionStay` `collisionEnd` `triggerEnter` `triggerStay` `triggerExit` `interact` `pause` `resume` `start` `stop`

---

## GameLoop（`game.loop`）

`Game` が内部で使うループ。単体でも使えます。

| メンバー | 説明 |
|---|---|
| `start() stop() pause() resume() stepFrame() dispose()` | 制御 |
| `tick(ts)` | 1 フレーム分の処理（テストでは scheduler 差し替えの代わりに直接呼べる） |
| `fixedTimeStep` (get/set) / `timeScale` / `setTimeScale()` / `maxSubSteps` / `setTargetFps()` | 設定 |
| `handleVisibility(hidden)` | 非表示/復帰の処理（通常は visibilitychange から自動） |
| `plannedSteps(rawDt)` | その dt で何ステップ走るかの予測 |
| `time / unscaledTime / frame / dt / unscaledDt / alpha / fixedSteps / fixedTime / isRunning / paused` | 状態 |
| `stats` / `getStats()` | 計測値（上記 getStats と共通部分） |

---

## World（ECS、`game.world`）

| メソッド | 説明 |
|---|---|
| `reserve(n)` | エンティティ数の上限分を先に確保 |
| `defineComponent(name, schema, opts)` | `schema` 省略 = タグ、数値フィールド = SoA、`{object:true, create, reset}` = オブジェクト型。フィールドは `{type, default}` 可。返り値の `store`/各フィールド名で配列にアクセス |
| `component(nameOrType)` | 取得 |
| `create({name, parent, tags, layer, components, enabled, owner})` | ハンドル（>0 の数値）を返す |
| `destroy(h)` / `destroyOwnedBy(owner)` | 破棄（子孫も）。システム実行中は保留 |
| `isAlive(h)` `indexOf(h)` `handle(i)` `isActive(h)` | 判定・変換 |
| `add(h, comp, init)` `remove(h, comp)` `has(h, comp)` `get(h, comp)` `hasIndex(i, comp)` | コンポーネント操作 |
| `setEnabled(h, on)` | 有効/無効（クエリから外れる。子にも効く） |
| `setParent(h, parent)` `getParent(h)` `getChildren(h, out)` | 親子（ライフサイクル・有効状態と変換階層） |
| `getWorldMatrix(h, transform = 'Transform', out = new Float64Array(16))` | SoA TRS と親階層を合成した列優先 4×4 行列。対象エンティティ/Transformがない場合は `null`。再利用する `out` を渡せる |
| `addTag/removeTag/hasTag(h, tag)` | タグ（32 種まで） |
| `defineLayers(names)` `layerIndex(l)` `layerMask(...l)` `setLayer(h, l)` `getLayer(h)` | レイヤー 0〜31 |
| `findByTag(tag, out, includeInactive)` `findByLayer(l, out, includeInactive)` `findByName(name)` `findAllByName(name, out)` `setName/getName` | 検索 |
| `query(spec)` | `[A,B]` または `{all, none}`。返り値の `.dense`（index 配列）`.count` |
| `addSystem({name, phase, order, query, update(dt, q), enabled})` | `phase`: `'fixed'` `'update'` `'late'` |
| `removeSystemsOwnedBy(owner)` `runPhase(phase, dt)` `flush()` | 管理 |
| `definePrefab(name, def)` `spawn(prefab, overrides)` `despawn(h)` | プレハブ |
| `createPool(prefab, {initial, max})` | `acquire(overrides)` / `release(h)` / `free` / `stats` |
| `onCreate(fn)` `onDestroy(fn)` | フック |
| `memoryBytes()` `getStats()` `entityCount` `clear()` | 計測・全消去 |

組み込みコンポーネント（`game.C`）: `Transform`(px,py,pz, qx,qy,qz,qw, sx,sy,sz) / `GameObject`(kind, flags) / `Body`(handle) / `NodeRef` / `Behavior` / `Interactable` / `Lifetime`。

---

## GameInput（`game.input`）

| メソッド | 説明 |
|---|---|
| `bind(name, sources)` `addBinding(name, source)` `unbind(name)` | アクション。ソース: `'KeyW'` `'Space'` `'MouseLeft'/'Mouse0'` `'Pad0'` `'Touch'` ほか |
| `bindAxis(name, {negative, positive, pad, padInvert})` | 軸（pad = ゲームパッド軸番号、省略可） |
| `bindPreset('fps'｜'tps')` | 標準割り当て（moveX / moveY / jump / sprint / fire / aim / interact / pause ほか） |
| `useMap(name)` `currentMap` | アクションマップ切替 |
| `down / pressed / released(name)` | 押下状態（Update 用） |
| `pressedFixed / releasedFixed(name)` | FixedUpdate 用（次の固定ステップで 1 回だけ真） |
| `axis(name)` `vector(xAxis, yAxis, out)` | -1..1 / 正規化ベクトル |
| `isKeyDown / keyPressed / keyReleased(code)` `mouseDown / mousePressed / mouseReleased(b)` | 生のキー・ボタン |
| `mouse` `wheel` `touches` `touchCount` `gamepad` | 状態 |
| `pointer(out)` | 統合ポインター（マウス/タッチ） |
| `look(dt, out)` | 視点移動量（ラジアン）。FPS/TPS 向け |
| `requestPointerLock()` `exitPointerLock()` `pointerLocked` | ポインターロック |
| `setEnabled(on)` `reset()` `dispose()` | 制御 |

---

## SceneManager（`game.scenes`）/ SceneContext / GameScene / GameState

**SceneManager**: `register(name, def)` `create(name, def)` `has` `unregister` `load(name, params)`（Promise<boolean>）`preload(name, params)`（Promise<boolean>）`unpreload(name, params)` `clearPreloads(name?)` `unload()` `current` `currentContext` `loading` `isLoading` `getStats()` `dispose()`。イベント: `loading` `progress` `enter` `exit` `loadError` `preloading` `preloaded` `preloadCancelled` `preloadError`。

**シーン定義**: オブジェクト／クラス（`GameScene` 継承）／ファクトリ関数。フック `onPreload onLoad onEnter onUpdate onFixedUpdate onLateUpdate onExit onUnload`。`onPreload(ctx)` はデータ・リソース準備専用で、制限付き `ScenePreloadContext` を受け取る。`onLoad(ctx, preloadData)` はロード完了時に呼ばれ、`ctx.preloadData` からも同じ値を取得できる。通常フックの `this` はシーンインスタンス。

**SceneContext（ctx）**: `name params from alive preloadData world objects input state resources engine` / `spawn character npc item trigger effect prop` / `adopt(h)` / `addNode(node, parent?)` / `addBody(def)` / `addCollider(def)` / `own(fnOrDisposable)` / `on(target, type, fn)` / `addSystem(sys)` / `setProgress(p)` / `loadTexture(url, opt)` `loadOBJ(url)` `loadJSON(url)` `loadText(url)` / `getStats()`。

**ScenePreloadContext（onPreload用）**: `name params from alive setProgress(p)` / `loadTexture(url, opt)` `loadOBJ(url)` `loadJSON(url)` `loadText(url)` / `getStats()`。ゲームワールドやシーンオブジェクトを変更するAPIは公開しない。読み込んだTexture/OBJの参照は対応する `load()` に引き継がれ、`unpreload()` / `clearPreloads()` で解放される。プリロードとロードの `params` はJSON表現が一致する必要がある。

**GameState**: `get(key, fallback)` `has` `set` `patch(obj)` `delete` `snapshot()` `restore(snap, opt)` `reset()`。イベント `change`。

---

## GameObjects（`game.objects`）

| メソッド | 説明 |
|---|---|
| `create(o)` | 汎用生成。`o`: `name kind tags layer position rotation scale node body sensor collidesWith behavior interact lifetime persistent parent pool` |
| `character(o)` `npc(o)` `item(o)` `trigger(o)` `effect(o)` `prop(o)` | 種別ごとの既定つき生成 |
| `attachBody(h, def, opt)` | 後から剛体を付ける |
| `destroy(h)` `despawn(h)` | 破棄（剛体・Node も）／プール返却 |
| `body(h)` `getNode(h)` `getBehavior(h)` `getKind(h)` `isTrigger(h)` | 参照 |
| `enableNodeHierarchySync()` `disableNodeHierarchySync()` | 任意のECS親子関係をNode階層へ同期する late-update ブリッジ。enable は解除関数を返す |
| `getPosition(h, out)` `setPosition(h,x,y,z)` `getVelocity(h, out)` `setVelocity(h,x,y,z)` `applyImpulse(h,x,y,z)` | 移動 |
| `find({kind, tag, name, layer})` | 検索 |
| `raycast(origin, dir, maxDistance, {ignore, tag, layerMask})` | `{entity, distance, point, normal}` または null |
| `overlapAABB(min, max, out, opts)` `overlapSphere(center, r, out, opts)` | 範囲検索（AABB ベース） |
| `nearestInteractable(x,y,z, maxDistance, ignore)` `interact(actor, {range})` | インタラクション |
| `dispatchContacts()` `pullPhysics()` | 内部（Game が呼ぶ） |

`GAME_OBJECT_KIND`: `object character npc item effect trigger`。

**Behavior のコールバック**（`behavior: {...}`）: `onUpdate(self, dt)` `onFixedUpdate(self, dt)` `onLateUpdate(self, dt)` `onTriggerEnter(self, other)` `onTriggerStay(self, other)` `onTriggerExit(self, other)` `onCollisionBegin(self, other)` `onCollisionStay(self, other)` `onCollisionEnd(self, other)` `onDestroy(self)`。Stay は接触が継続した固定ステップごとに届きます。

---

## 追加された既存クラスのメソッド（これだけが既存コードの変更）

- `Engine#stepFrame(dt)` — ループを使わずに 1 フレーム分の更新（Game が内部で使用）
- `RigidBodyWorld#prepareKinematicNodes(steps = 1)` — キネマティックの Node から姿勢を取り込む（Game が固定ステップ前に使用）

> 注: 表中のオプション名・引数名は実装（`src/game/*.js` の JSDoc とコード）に合わせています。細かい戻り値はソースのコメントとテスト（`tests/unit/game-runtime.test.js`）が最も正確です。
