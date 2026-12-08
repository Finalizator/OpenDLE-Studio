// Round eleven: the joint anchor height, and a speed of zero.
//
// Two numbers the engine read as "missing" when they were a decision. `z` is an object's world
// height and `elevation` is measured from the floor; a joint read only the second, so a hinge
// between two objects at `z: 96` hung a floor below them. And an actor's `Speed 0` — a turret, a
// mine, a monster a rule has stopped — was collapsed into "no Speed written", so the engine's
// fallback made it walk.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { jointAnchorBetween, newJoint } from '../shared/joints.js';
import { missileProjectile, spawnActorProjectile } from '../shared/actor-runtime.js';
import { createRuntime } from '../shared/runtime.js';
import { compileActorRecord } from '../shared/actors.js';

const spriteAsset = id => ({ id, name: id, kind: 'sprite', width: 1, height: 1, src: 'data:image/png;base64,AAAA' });

test('a joint between two objects at a world height is anchored at that height', () => {
  const body = { x: 64, y: 32, z: 96, physics: { body: 'fixed', shape: 'box', width: 32, height: 64, depth: 32, radius: 16 } };
  // 96 is the world height of the feet; the middle of a 64-tall body is 32 above that.
  assert.deepEqual(jointAnchorBetween(body, body), { x: 64, y: 32, z: 128 });
  // An object that only has an elevation is still measured from the floor, as before.
  const raised = { x: 0, y: 0, elevation: 96, physics: { body: 'fixed', height: 64 } };
  assert.equal(jointAnchorBetween(raised, null).z, 128);
  // A joint made between them uses the same rule on both sides.
  const joint = newJoint({ a: 'a', b: 'b', anchor: jointAnchorBetween(body, raised) });
  assert.equal(joint.anchor.z, 128);
});

function speedProject(speed) {
  const project = createProject();
  project.assets = ['BAL1A0', 'BAL1C0'].map(spriteAsset);
  project.actors = [{
    id: 'actor_ball', name: 'Ball', flags: { PROJECTILE: true, MISSILE: true, NOGRAVITY: true },
    ...(speed === undefined ? {} : { speed }), damage: 3, radius: 6, height: 8,
    states: { labels: { Spawn: 0, Death: 1 }, frames: [
      { kind: 'frame', sprite: 'BAL1', letter: 'A', duration: 4, actions: [], label: 'Spawn' },
      { kind: 'loop', label: 'Spawn' },
      { kind: 'frame', sprite: 'BAL1', letter: 'C', duration: 6, actions: [], label: 'Death' },
      { kind: 'stop', label: 'Death' },
    ] },
  }];
  validateProject(project);
  return project;
}

test('an actor with Speed 0 does not travel, and one with no Speed keeps the engine default', () => {
  const stopped = missileProjectile(speedProject(0), 'Ball');
  assert.equal(stopped.speed, 0, 'a turret or a mine stays where it is');
  const fast = missileProjectile(speedProject(20), 'Ball');
  assert.equal(fast.speed, 20 * 35, 'a written Speed is map units per tic');
  const silent = missileProjectile(speedProject(undefined), 'Ball');
  assert.equal(silent.speed, 10 * 35, 'a class that wrote no Speed keeps the engine default');
});

test('a projectile asked for speed 0 is placed without moving, instead of falling back to the actor', () => {
  const project = speedProject(20);
  const state = createRuntime(project);
  const owner = { id: 'imp', x: state.player.x + 200, y: state.player.y, height: 56 };
  spawnActorProjectile(project, state, owner, 'Ball', { speed: 0 });
  const [mine] = state.projectiles;
  assert.equal(mine.speed, 0, 'Zero is a speed, not "use the actor\'s"');
  spawnActorProjectile(project, state, owner, 'Ball');
  assert.equal(state.projectiles[1].speed, 20 * 35, 'omitting the speed still uses the actor');
});

test('the actor table carries "no Speed written" as an absence, and accepts it', () => {
  const record = properties => compileActorRecord({ name: 'Thing', parent: 'Actor', properties, flags: {},
    labels: new Map(), functions: [] }, { knownActors: new Map() });
  assert.equal(record({ Speed: '0' }).speed, 0, 'Speed 0 is a written decision');
  const silent = record({});
  assert.equal(silent.speed, null, 'nothing written is not zero');
  const project = createProject();
  project.actors = [{ ...silent, id: 'actor_thing', name: 'Thing' }];
  validateProject(project);
});
