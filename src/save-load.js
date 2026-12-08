import { serializeScene, deserializeScene } from './scene-io.js';

export const GAME_SAVE_VERSION = 1;
const SAVE_FORMAT = 'MASSIVE_GAME_SAVE';
const finiteVector = (v, n) => Array.isArray(v) && v.length === n && Array.from({ length: n }, (_, i) => Number.isFinite(v[i])).every(Boolean);
const fail = (path, message) => { throw new TypeError(`Invalid game save at ${path}: ${message}`); };

/** Validate the versioned JSON-compatible save container without changing a Game. */
export function validateGameSave(save) {
  if (!save || typeof save !== 'object' || Array.isArray(save)) fail('$', 'expected an object');
  if (save.format !== SAVE_FORMAT) fail('format', `expected ${SAVE_FORMAT}`);
  if (save.version !== GAME_SAVE_VERSION) fail('version', `unsupported version ${save.version}`);
  if (save.scene != null && (typeof save.scene !== 'object' || Array.isArray(save.scene))) fail('scene', 'expected an object or null');
  if (!Array.isArray(save.entities)) fail('entities', 'expected an array');
  for (let i = 0; i < save.entities.length; i++) {
    const e = save.entities[i], p = `entities[${i}]`;
    if (!e || typeof e !== 'object' || Array.isArray(e)) fail(p, 'expected an object');
    if (e.name != null && typeof e.name !== 'string') fail(`${p}.name`, 'expected a string or null');
    if (typeof e.enabled !== 'boolean') fail(`${p}.enabled`, 'expected a boolean');
    if (!Number.isInteger(e.layer) || e.layer < 0 || e.layer > 31) fail(`${p}.layer`, 'expected an integer from 0 to 31');
    if (!Array.isArray(e.tags) || Array.from(e.tags).some(t => typeof t !== 'string')) fail(`${p}.tags`, 'expected an array of strings');
    if (!e.transform || !finiteVector(e.transform.position, 3) || !finiteVector(e.transform.rotation, 4) || !finiteVector(e.transform.scale, 3)) fail(`${p}.transform`, 'expected finite position[3], rotation[4], and scale[3] arrays');
    if (Math.hypot(...e.transform.rotation) < 1e-8) fail(`${p}.transform.rotation`, 'quaternion must have non-zero length');
    if (e.nodeName != null && typeof e.nodeName !== 'string') fail(`${p}.nodeName`, 'expected a string or null');
    if (e.body != null) {
      const b = e.body;
      if (!b || !finiteVector(b.position, 3) || !finiteVector(b.orientation, 4) || !finiteVector(b.linearVelocity, 3) || !finiteVector(b.angularVelocity, 3) || typeof b.sleeping !== 'boolean') fail(`${p}.body`, 'expected finite pose/velocity arrays and a sleeping boolean');
      if (Math.hypot(...b.orientation) < 1e-8) fail(`${p}.body.orientation`, 'quaternion must have non-zero length');
    }
  }
  if (!save.clock || typeof save.clock !== 'object' || !Number.isFinite(save.clock.time) || !Number.isFinite(save.clock.fixedTime) || !Number.isFinite(save.clock.unscaledTime) || !Number.isFinite(save.clock.timeScale) || save.clock.timeScale < 0 || typeof save.clock.paused !== 'boolean') fail('clock', 'expected finite clock values, non-negative timeScale, and paused boolean');
  if (save.environment != null && (typeof save.environment !== 'object' || Array.isArray(save.environment))) fail('environment', 'expected an object or null');
  if (!Array.isArray(save.worlds)) fail('worlds', 'expected an array');
  for (let i = 0; i < save.worlds.length; i++) {
    const w = save.worlds[i], p = `worlds[${i}]`;
    if (!w || typeof w !== 'object' || !finiteVector(w.origin, 2)) fail(p, 'expected an object with finite origin[2]');
    if (w.terrainEdits != null) {
      if (w.terrainEdits.version !== 1 || !Array.isArray(w.terrainEdits.edits)) fail(`${p}.terrainEdits`, 'unsupported terrain edit data');
      for (let j = 0; j < w.terrainEdits.edits.length; j++) {
        const e = w.terrainEdits.edits[j];
        if (!e || !Number.isFinite(e.x + e.z + e.radius + e.strength + e.targetHeight) || !(e.radius > 0) || !['raise', 'lower', 'flatten'].includes(e.mode)) fail(`${p}.terrainEdits.edits[${j}]`, 'invalid terrain edit');
      }
    }
  }
  if (!Array.isArray(save.warnings) || Array.from(save.warnings).some(w => typeof w !== 'string')) fail('warnings', 'expected an array of strings');
  return save;
}

/** Convert a save container to JSON text for caller-owned storage. */
export function stringifyGameSave(save, space = 0) {
  validateGameSave(save);
  try { const text = JSON.stringify(save, null, space); if (typeof text !== 'string') throw new TypeError('JSON.stringify did not produce text'); return text; }
  catch (e) { throw new TypeError(`Game save is not JSON serializable: ${e.message}`); }
}

/** Parse and validate JSON text returned by caller-owned storage. */
export function parseGameSave(text) {
  if (typeof text !== 'string') throw new TypeError('parseGameSave requires JSON text');
  let save;
  try { save = JSON.parse(text); }
  catch (e) { throw new TypeError(`Invalid game save JSON: ${e.message}`); }
  return validateGameSave(save);
}

/** Slot storage adapter for any synchronous Storage-compatible key/value store. */
export class GameSaveStore {
  constructor(storage, { prefix = 'massive-engine:save:' } = {}) {
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function' || typeof storage.removeItem !== 'function' || typeof storage.key !== 'function' || !Number.isInteger(storage.length)) {
      throw new TypeError('GameSaveStore requires a synchronous Storage-compatible object');
    }
    if (typeof prefix !== 'string' || !prefix.length) throw new TypeError('GameSaveStore prefix must be a non-empty string');
    this.storage = storage; this.prefix = prefix;
  }
  _key(slot) {
    if (typeof slot !== 'string' || !slot.trim()) throw new TypeError('Save slot must be a non-empty string');
    return this.prefix + slot;
  }
  /** Store a validated save container in the named slot. Replaces that slot if it exists. */
  save(slot, data) { this.storage.setItem(this._key(slot), stringifyGameSave(data)); return slot; }
  /** Read and validate a slot, or return null when it does not exist. */
  load(slot) { const text = this.storage.getItem(this._key(slot)); return text == null ? null : parseGameSave(text); }
  /** Remove a slot; returns false when it was absent. */
  delete(slot) { const key = this._key(slot), exists = this.storage.getItem(key) != null; if (exists) this.storage.removeItem(key); return exists; }
  has(slot) { return this.storage.getItem(this._key(slot)) != null; }
  /** List only this store's slot names in stable alphabetical order. */
  list() {
    const slots = [];
    for (let i = 0; i < this.storage.length; i++) { const key = this.storage.key(i); if (typeof key === 'string' && key.startsWith(this.prefix)) { const slot = key.slice(this.prefix.length); if (slot.trim()) slots.push(slot); } }
    return slots.sort();
  }
  /** Remove all slots owned by this prefix and return the number removed. */
  clear() { const slots = this.list(); for (const slot of slots) this.storage.removeItem(this._key(slot)); return slots.length; }
}

/** Create a versioned save container for scene graph, clock, environment and world journals. */
export function saveGame(game, { scene = game?.engine?.scene, environment = null } = {}) {
  if (!game) throw new TypeError('saveGame requires a Game');
  const sceneResult = scene ? serializeScene(scene) : null;
  const entities = [];
  if (game.objects && game.world) for (const h of game.objects.find()) {
    const i = game.world.indexOf(h), T = game.objects.C.Transform, bh = game.objects.body(h), node = game.objects.getNode(h);
    const e = {
      name: game.world.getName(h) || null, kind: game.objects.getKind(h), layer: game.world.layer[i], enabled: game.world.selfOn[i] === 1,
      tags: [...game.world.tags.keys()].filter(t => game.world.hasTag(h, t)),
      transform: { position: [T.x[i], T.y[i], T.z[i]], rotation: [T.qx[i], T.qy[i], T.qz[i], T.qw[i]], scale: [T.sx[i], T.sy[i], T.sz[i]] }
    };
    if (bh && game.rigid) e.body = { position: game.rigid.getPosition(bh), orientation: game.rigid.getOrientation(bh), linearVelocity: game.rigid.getLinearVelocity(bh), angularVelocity: game.rigid.getAngularVelocity(bh), sleeping: game.rigid.isSleeping(bh) };
    if (node) e.nodeName = node.name;
    entities.push(e);
  }
  const save = {
    format: SAVE_FORMAT, version: GAME_SAVE_VERSION, scene: sceneResult?.json || null, entities,
    clock: { time: game.loop?.time ?? 0, fixedTime: game.loop?.fixedTime ?? 0, unscaledTime: game.loop?.unscaledTime ?? 0, timeScale: game.loop?.timeScale ?? 1, paused: !!game.loop?.paused },
    environment: environment?.serialize?.() || null,
    worlds: (game._streaming || []).map(w => ({ seed: w.terrain?.seed, terrainEdits: w.serializeTerrainEdits?.() || null, origin: [w.originX || 0, w.originZ || 0] })),
    warnings: sceneResult?.warnings || []
  };
  return validateGameSave(save);
}

/** Restore a validated save into caller-provided scene/Game instances. */
export function loadGameSave(input, { textureFactory, environment = null, restoreScene = null, game = null } = {}) {
  const save = typeof input === 'string' ? parseGameSave(input) : validateGameSave(input);
  // Deserialize before applying clock/world/entity state so malformed scene data fails before those mutations.
  const scene = save.scene ? deserializeScene(save.scene, { textureFactory }) : null;
  if (scene && restoreScene) restoreScene(scene.root, scene);
  if (environment && save.environment) environment.restore(save.environment);
  if (game && save.clock) {
    game.setTimeScale(save.clock.timeScale);
    if (game.loop) { game.loop.time = save.clock.time; game.loop.timestep.simTime = save.clock.fixedTime; game.loop.unscaledTime = save.clock.unscaledTime; }
    if (save.clock.paused) game.pause(); else game.resume();
  }
  if (game && Array.isArray(save.worlds)) for (let i = 0; i < Math.min(game._streaming?.length || 0, save.worlds.length); i++) {
    const w = game._streaming[i], s = save.worlds[i];
    if (s.terrainEdits) w.restoreTerrainEdits(s.terrainEdits);
    if (game.origin && s.origin) { const dx = s.origin[0] - game.origin.x, dz = s.origin[1] - game.origin.z; if (dx || dz) game.origin.shift(dx, 0, dz); }
  }
  const restoredEntities = [];
  if (game && game.objects && Array.isArray(save.entities)) for (const e of save.entities) {
    const h = e.name ? game.world.findByName(e.name) : 0; if (!h) continue;
    const i = game.world.indexOf(h), T = game.objects.C.Transform; if (i < 0) continue;
    T.x[i] = e.transform.position[0]; T.y[i] = e.transform.position[1]; T.z[i] = e.transform.position[2];
    T.qx[i] = e.transform.rotation[0]; T.qy[i] = e.transform.rotation[1]; T.qz[i] = e.transform.rotation[2]; T.qw[i] = e.transform.rotation[3];
    T.sx[i] = e.transform.scale[0]; T.sy[i] = e.transform.scale[1]; T.sz[i] = e.transform.scale[2];
    game.world.setEnabled(h, e.enabled); if (Number.isInteger(e.layer) && e.layer >= 0 && e.layer < 32) game.world.setLayer(h, e.layer);
    const wanted = new Set(e.tags); for (const t of game.world.tags.keys()) if (game.world.hasTag(h, t) && !wanted.has(t)) game.world.removeTag(h, t); for (const t of wanted) game.world.addTag(h, t);
    const bh = game.objects.body(h);
    if (bh && e.body && game.rigid) {
      game.rigid.setPosition(bh, ...e.body.position); game.rigid.setOrientation(bh, ...e.body.orientation);
      game.rigid.setLinearVelocity(bh, ...e.body.linearVelocity); game.rigid.setAngularVelocity(bh, ...e.body.angularVelocity);
      if (e.body.sleeping) game.rigid.sleep(bh); else game.rigid.wakeUp(bh);
    }
    const node = game.objects.getNode(h);
    if (node) { node.position.set(e.transform.position); node.quaternion.set(e.transform.rotation); node.scale.set(e.transform.scale); node.markDirty(); }
    restoredEntities.push(h);
  }
  return { scene, clock: save.clock, worlds: save.worlds, entities: restoredEntities, warnings: save.warnings };
}
