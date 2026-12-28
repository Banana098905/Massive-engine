> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# Core Foundation（モジュール・設定・ログ・バージョン）

MASSIVE ENGINE のコア基盤です。既存の `Engine` API はそのままに、モジュール登録・依存解決・ライフサイクル・プラグイン・設定・ログ・API バージョン管理を追加しています。

## すぐ使う

```js
import { Engine, ModuleManager, Config, Logger, API_VERSION } from './src/index.js';

const engine = new Engine({ canvas, autoStart: false });

// 1) 設定
engine.config.set('quality', 'high');
engine.config.onChange('quality', v => engine.setQuality(v));

// 2) ログ
engine.log.setLevel('info');
engine.log.info('起動しました');

// 3) プラグイン（install は 1 回だけ）
engine.use({
  name: 'my-plugin',
  install(modules, options) {
    modules.register('my-service', ctx => ({ hello: () => 'hi ' + options.name }), { version: '1.0.0' });
  }
}, { name: 'world' });

await engine.initialize();                 // 依存順に初期化
console.log(engine.getModule('my-service').hello());
console.log(API_VERSION);                  // '3.0'
```

## ModuleManager

`new ModuleManager(context)`。`context` は各モジュールのファクトリへ渡されます（`{ modules, moduleName, dependencies, ...context }`）。

### 登録

```js
mm.register(name, factory, {
  dependencies: ['assets'],          // 必須依存（先に初期化される）
  optionalDependencies: ['audio'],   // あれば使う。失敗しても本体は動く
  version: '1.2.0',
  description: '...',
  plugin: false,
  lifecycle: true,                  // false = 既存インスタンスへのファサード
  replace: false                    // 同じインスタンスの lifecycle:false なら置換可
});
```

- `factory` は関数 `(ctx) => instance | Promise<instance>` か、インスタンスそのもの。
- インスタンスに `init(ctx)` / `start(ctx)` / `stop(ctx)` / `dispose(ctx)` があればライフサイクルで呼ばれます（`lifecycle:true` のみ）。
- `lifecycle:false` のモジュールは登録直後に `ready` になり、`init/start/dispose` は呼ばれません。エンジン自身の `renderer` / `scene` / `camera` / `assets` / `jobs` はこの形で登録され、二重破棄を避けています。

### 取得・状態

```js
mm.has('assets');           // true / false
mm.state('assets');         // 'registered' | 'initializing' | 'ready' | 'started' | 'stopped' | 'failed' | 'disposed'
mm.get('assets');           // 未初期化・失敗なら undefined
mm.require('assets');       // 無ければ MassiveEngineError
mm.list();                  // [{ name, version, state, dependencies, ... }]
mm.order();                 // 依存を満たす初期化順（未初期化でも計算可能）
```

### 初期化・開始・停止・破棄

```js
await mm.initialize();          // 全モジュール。独立モジュールは 1 つ失敗しても続行し、最後に集約エラー
await mm.initialize('world');   // 特定モジュールとその依存だけ
await mm.start();               // 初期化順に start
await mm.stop();                // 逆順に stop
await mm.dispose();             // 逆順に dispose
```

エラーコード:

| コード | 意味 |
|---|---|
| `E_MODULE_EXISTS` | 同名登録（`replace` なし） |
| `E_MODULE_MISSING` | 未登録のモジュール/依存 |
| `E_MODULE_DEPENDENCY` | 依存モジュールが失敗 |
| `E_MODULE_CYCLE` | 依存が循環 |
| `E_MODULE_INIT` | ファクトリ/init が例外（`err.errors` に個別エラー） |
| `E_MODULE_NOT_READY` | `require()` したが未初期化 |
| `E_MODULE_STATE` | 状態的に不可（初期化済みの置換・解除など） |

### プラグイン

```js
mm.use({ name: 'ai-navigation', install(modules, options) { /* register(...) など */ } }, options);
mm.use((modules, options) => { /* 関数プラグイン */ }, options);
mm.plugins; // 導入済みプラグイン名
```

同じ `name` の二重導入はしません（idempotent）。無名関数は毎回別プラグインとして扱われます。

## Config

```js
const cfg = new Config({ renderScale: 1, shadows: true });
cfg.get('renderScale');            // 1
cfg.set('renderScale', 0.75);      // 変更通知
cfg.onChange('renderScale', (v, old) => {});
cfg.onChange('*', (v, old, key) => {});
cfg.update({ shadows: false });
cfg.snapshot();                   // 平坦なオブジェクト
cfg.validate({ renderScale: { type: 'number', min: 0.25, max: 2 }, shadows: { type: 'boolean' } });
cfg.freeze();                     // 以後 set は E_CONFIG_FROZEN
```

`validate` の `default` は未設定キーにだけ適用します。違反は全件まとめて `E_CONFIG_INVALID`。

## Logger

```js
const log = new Logger({ level: 'warn', scope: 'engine', timestamps: false, maxHistory: 200 });
log.debug/info/warn/error(message, data);
log.child('physics', { level: 'debug' });
log.history;       // 直近のエントリ
log.setLevel('silent');
```

レベル: `debug < info < warn < error < silent`。`sink(entry)` を渡すと `console` の代わりに出力します。

## API バージョン

```js
import { ENGINE_VERSION, API_VERSION, isApiCompatible, parseVersion, formatVersion } from './src/index.js';
ENGINE_VERSION;                 // '3.0.0'
API_VERSION;                    // '3.0'（互換性の単位: 同じ major は後方互換）
isApiCompatible('3.0');          // true
isApiCompatible('4.0');          // false
parseVersion('3.0.0');           // [3, 0, 0]
```

## Engine への統合

```js
engine.modules;                 // ModuleManager
engine.config;                  // Config
engine.log;                     // Logger
engine.initialize();            // 登録モジュールを依存順に初期化（async）
engine.use(plugin, options);     // プラグイン導入
engine.getModule(name);         // 初期化済みインスタンス
engine.setScene(scene);          // 使用シーンを差し替え
engine.setCamera(camera);        // 使用カメラを差し替え
await engine.disposeAsync();     // プラグインの非同期 teardown を待つ
```

## 制限

- モジュールのホットリロード、サンドボックス分離、バージョン競合の自動解決はありません。
- 組み込みサブシステムはファサード登録のみで、`ModuleManager` を経由して生成されるわけではありません（既存 Engine の挙動を変えないため）。
- `Engine.dispose()` は同期のままです。プラグインの非同期 `dispose` を待つには `disposeAsync()` を使ってください。
