> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# GPU COLLISION API（P5-C）

## 1. Broad Phase

```js
MassiveEngine.broadphasePairs(infos, 'auto' | 'sap' | 'hash' | 'bvh', { cellSize });
// infos: [{ i, min, max, half? }]
// → { pairs: Uint32Array(a,b,...), stats: { mode, pairs, rawPairs, cells, nodes, ms } }
MassiveEngine.BROADPHASE_MODES; // ['auto','sap','hash','bvh']
MassiveEngine.pairKey(a, b);
MassiveEngine.canCollide(a, b);
```

## 2. Solver

```js
const solver = new MassiveEngine.GPUCollisionSolver({ restitution, friction, iterations, slop, correction, groundY });
solver.solve(state, bodyCount, dt, { broadphase: 'hash', cellSize, groundY, restitution, friction, pairs });
// stats: { mode, pairs, contacts, broadphaseMs, narrowphaseMs, solveMs, maxPenetration }
solver.lastContacts; // Contact[]
```

`pairs` に GPU Broad Phase の結果（u32×2）を渡すと CPU Broad Phase を省略できる。

## 3. GPU Broad Phase

```js
const bp = new MassiveEngine.GPUComputeBroadphase(backend, world.buffer.state.buffer, { maxBodies, bucketCount, bucketCapacity, maxPairs, cellSize });
await bp.initialize();
bp.encode(encoder, bodyCount);
const stats = await bp.readStats(); // { pairCount, overflowPairs, overflowCells, inserts }
const { count, pairs } = await bp.readPairs();
bp.dispose();
```

`GPUPhysicsWorld` は `gpuCollision: true` で自動的に使い、overflow 時は CPU へ戻る。

## 4. World

```js
const world = await engine.gpuPhysics.create({ ..., collision: true, gpuCollision: true, broadphase: 'auto', maxPairs: 65536 });
world.setCollisionFilter(index, { layer, mask, trigger });
world.collisionEvents; // Begin / Stay / End
world.onCollisionEvent = ev => {};
world.stats.gpuBroadphasePairs / gpuBroadphaseOverflow / broadphaseMs / pairReadbackMs;
```

## 5. WebGL2

GPU Broad Phase は使えない。CPU Broad Phase（SAP / Hash / BVH）で動作し、`effectiveMode='cpu'`。
GPU を偽装しない。

## 6. 制限

- GPU は Broad Phase のみ。Narrow Phase / Solver は CPU。
- 形状は Sphere / AABB Box / Plane。
- 50,000 body 超は未測定。
