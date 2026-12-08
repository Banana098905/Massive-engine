// Game Runtime Core の公開エクスポート（1.3）
export { Game } from './game.js';
export { GameLoop } from './loop.js';
export { World, ComponentType, Query, SparseSet, PHASES } from './ecs.js';
export { GameInput, normalizeSource } from './input.js';
export { SceneManager, SceneContext, ScenePreloadContext, GameScene, GameState } from './scene.js';
export { GameObjects, defineBuiltins, installSystems, KIND, KIND_NAMES } from './objects.js';
