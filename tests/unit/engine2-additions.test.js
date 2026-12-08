import test from 'node:test';
import assert from 'node:assert/strict';
import { Geometry } from '../../src/geometry.js';
import { Mesh, Scene } from '../../src/node.js';
import { Material } from '../../src/material.js';
import { RigidBodyWorld } from '../../src/rigid/world.js';
import { SliderConstraint, ConeConstraint, GenericConstraint } from '../../src/rigid/constraints.js';
import { NavigationGrid } from '../../src/navigation.js';
import { FogSystem, SkySystem, WaterSystem } from '../../src/environment.js';
import { createDecal } from '../../src/scene-helpers.js';
import { Bone, Skeleton } from '../../src/skeleton.js';

test('NavigationGrid supports world-space obstacle updates, smoothed paths, and validated snapshots', () => {
  const grid = new NavigationGrid({ width: 16, height: 16, cellSize: 1, origin: [-8, -8] });
  assert.ok(grid.setBlockedCircle(0, 0, 2) > 0);
  const path = grid.findPath([1, 8], [14, 8], { smooth: true });
  assert.ok(path?.length > 2);
  const restored = NavigationGrid.restore(grid.serialize());
  assert.deepEqual(Array.from(restored.blocked), Array.from(grid.blocked));
});

test('Fog, water, and sky expose serializable environment state and local wave sampling', () => {
  const fog = new FogSystem({ heightFalloff: .1, baseHeight: 2 });
  assert.equal(new FogSystem().restore(fog.serialize()).baseHeight, 2);
  const scene = new Scene(), sky = new SkySystem(scene, { stars: true, starCount: 24 });
  sky.setTime(0).update({ getWorldPosition: () => [1, 2, 3] });
  assert.ok(sky.starMesh.material.opacity > 0);
  const water = new WaterSystem(scene, { size: 8, segments: 4, waveAmplitude: .2 });
  water.update(.5);
  assert.ok(Number.isFinite(water.heightAt(0, 0)));
  assert.equal(new WaterSystem(null, { size: 8, segments: 4 }).restore(water.serialize()).time, water.time);
  sky.dispose(); water.dispose();
});

test('projected decals clip mesh triangles to the requested footprint', () => {
  const scene = new Scene(), target = new Mesh(Geometry.plane(4, 4), new Material());
  scene.add(target);
  const decal = createDecal({ scene, target, position: [0, 0, 0], normal: [0, 1, 0], size: [1, 1], depth: .2 });
  assert.ok(decal.geometry.vertexCount >= 4);
  for (let i = 0; i < decal.geometry.positions.length; i += 3) {
    assert.ok(Math.abs(decal.geometry.positions[i]) <= .5 + 1e-5);
    assert.ok(Math.abs(decal.geometry.positions[i + 2]) <= .5 + 1e-5);
  }
});

test('CPU skin bindings update geometry and can be detached', () => {
  const root = new Bone('root'), skeleton = new Skeleton(root);
  const mesh = new Mesh(new Geometry({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }), new Material());
  const binding = skeleton.bindMesh(mesh, { indices: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], weights: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] });
  root.setPosition(2, 0, 0); skeleton.updateSkins();
  assert.equal(mesh.geometry.positions[0], 2);
  binding.dispose();
});

test('slider and cone constraints register on the rigid world', () => {
  const world = new RigidBodyWorld({ gravity: [0, 0, 0] });
  const a = world.addBody({ type: 'static', shape: 'sphere', radius: .2 });
  const b = world.addBody({ shape: 'sphere', radius: .2, position: [1, 0, 0] });
  const slider = new SliderConstraint({ a, b, axisA: [1, 0, 0], lowerLimit: 0, upperLimit: 2, motorEnabled: true, maxMotorForce: 5 });
  const cone = new ConeConstraint({ a, b, axisA: [0, 1, 0], axisB: [0, 1, 0], maxAngle: .5 });
  const generic = new GenericConstraint({ a, b, linearLower: [-1, -1, -1], linearUpper: [1, 1, 1], angularLower: [-.5, -.5, -.5], angularUpper: [.5, .5, .5] });
  assert.equal(world.addConstraint(slider), slider);
  assert.equal(world.addConstraint(cone), cone);
  assert.equal(world.addConstraint(generic), generic);
  world.dispose();
});
