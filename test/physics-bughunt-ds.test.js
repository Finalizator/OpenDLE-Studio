import test from 'node:test';
import assert from 'node:assert/strict';
import R from '@dimforge/rapier3d-compat';
import { ShapeUtils, Vector2 } from 'three';
import { createPhysics } from '../shared/physics.js';
import { createProject, validateProject } from '../shared/project.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { advancePlaneMotion } from '../shared/plane-motion.js';
import { hurtActor } from '../shared/actor-runtime.js';

await R.init();
const triangulate = (outer, holes) => ShapeUtils.triangulateShape(
  outer.map(point => new Vector2(point.x, point.y)),
  holes.map(ring => ring.map(point => new Vector2(point.x, point.y))));

/** A project with one actor standing in the player's path, ready for a real physics world. */
function actorScene(actorFlags, { health, type = 'decoration', radius = 16, height = 56 } = {}) {
  const project = createProject();
  project.events = [];
  project.map.sectors[0].ceilingHeight = 384;
  project.map.entities[0].x = -150;
  project.actors = [{ id: 'actor', name: 'Prop', doomedNum: 20200, radius, height, health: health ?? 0,
    flags: actorFlags, states: { frames: [], labels: {} } }];
  project.map.entities.push({ id: 'prop', name: 'Prop', type, x: 0, y: 0, angle: 0, actorId: 'actor',
    ...(type === 'enemy' ? { health: health ?? 0 } : {}) });
  validateProject(project);
  const state = createRuntime(project);
  state.physics = createPhysics(project, state, R, triangulate);
  return { project, state };
}

test('a moving 3D floor keeps its collision on every move, not just the first', t => {
  const project = createProject();
  project.events = [];
  project.map.sectors[0].ceilingHeight = 384;
  validateProject(project);
  const state = createRuntime(project);
  // A control sector drives the 3D floor, the way Sector_Set3DFloor describes it.
  const control = { id: 'control', floorHeight: 32, ceilingHeight: 64, light: 200, sky: false,
    rings: [], bounds: { minX: 0, maxX: 0, minY: 0, maxY: 0 } };
  state.sectors.push(control);
  state.sectors[0].threeDFloors = [{ controlId: 'control', bottom: 32, top: 64,
    solid: true, thin: false, tag: 0, type: 1, light: 200, alpha: 255 }];
  state.physics = createPhysics(project, state, R, triangulate);
  t.after(() => state.physics.dispose());
  const settle = () => { for (let frame = 0; frame < 20; frame++) stepRuntime(project, state, 1 / 60, new Set()); };
  state.physics.teleport('player', -100, 0, 64);
  settle();
  assert.ok(Math.abs(state.player.z - 64) < 1, `settles on the floor at ${state.player.z}`);
  // The control sector lifts the platform twice, as a waggle or lift moves it frame after frame.
  control.ceilingHeight = 96;
  advancePlaneMotion(state, 1 / 60); settle();
  assert.ok(Math.abs(state.player.z - 96) < 1, `follows the first move to ${state.player.z}`);
  control.ceilingHeight = 128;
  advancePlaneMotion(state, 1 / 60); settle();
  assert.ok(Math.abs(state.player.z - 128) < 1, `follows the second move to ${state.player.z}`);
  assert.equal(state.physics.grounded, true);
});

test('a monster corpse stops blocking the player after death', t => {
  const { project, state } = actorScene({ SOLID: true, MONSTER: true }, { type: 'enemy', health: 60, radius: 20 });
  t.after(() => state.physics.dispose());
  // The monster spawns solid, then dies: Doom's A_NoBlocking clears MF_SOLID.
  state.entities.find(entity => entity.id === 'prop').health = 0;
  for (let frame = 0; frame < 90; frame++) stepRuntime(project, state, 1 / 60, new Set(['KeyW']));
  assert.ok(state.player.x > 50, `walks through the corpse, stopped at ${state.player.x}`);
});

test('a decoration without a SOLID flag does not block the player', t => {
  const { project, state } = actorScene({});
  t.after(() => state.physics.dispose());
  assert.equal(state.physics.bodies.has('prop'), false, 'no collider for a non-solid decoration');
  for (let frame = 0; frame < 90; frame++) stepRuntime(project, state, 1 / 60, new Set(['KeyW']));
  assert.ok(state.player.x > 50, `walks through the non-solid decoration, stopped at ${state.player.x}`);
});

test('a decoration with a SOLID flag still blocks the player', t => {
  const { project, state } = actorScene({ SOLID: true });
  t.after(() => state.physics.dispose());
  assert.equal(state.physics.bodies.has('prop'), true);
  for (let frame = 0; frame < 90; frame++) stepRuntime(project, state, 1 / 60, new Set(['KeyW']));
  assert.ok(state.player.x < -10, `stopped by the solid decoration at ${state.player.x}`);
});

/**
 * Two sectors in a row sharing a step: s0 (floor 0) on the left, s1 (floor 16) on the right.
 * A thing whose centre is on s0 can still have its body box over s1, which is the case that
 * matters for a shoved body.
 */
function stepScene(t) {
  const project = createProject();
  project.events = [];
  project.map.vertices = [[-256, -256], [0, -256], [256, -256], [512, -256], [512, 256], [256, 256], [0, 256], [-256, 256]]
    .map(([x, y], index) => ({ id: `v${index}`, x, y }));
  project.map.sectors = [
    { id: 's0', floorHeight: 0, ceilingHeight: 160, light: 160, sky: false },
    { id: 's1', floorHeight: 16, ceilingHeight: 160, light: 160, sky: false },
  ];
  const side = id => ({ sectorId: id, offsetX: 0, offsetY: 0 });
  project.map.walls = [
    { id: 'w0', a: 'v0', b: 'v1', right: side('s0'), left: null, solid: true },
    { id: 'step', a: 'v1', b: 'v6', right: side('s0'), left: side('s1'), solid: false },
    { id: 'w2', a: 'v6', b: 'v7', right: side('s0'), left: null, solid: true },
    { id: 'w3', a: 'v7', b: 'v0', right: side('s0'), left: null, solid: true },
    { id: 'w4', a: 'v1', b: 'v2', right: side('s1'), left: null, solid: true },
    { id: 'w5', a: 'v2', b: 'v3', right: side('s1'), left: null, solid: true },
    { id: 'w6', a: 'v3', b: 'v4', right: side('s1'), left: null, solid: true },
    { id: 'w7', a: 'v4', b: 'v5', right: side('s1'), left: null, solid: true },
    { id: 'w8', a: 'v5', b: 'v6', right: side('s1'), left: null, solid: true },
  ].map(wall => ({ color: '#888888', flags: 0, height: 160, ...wall }));
  const frame = (actions, label) => ({ kind: 'frame', sprite: 'TROO', letter: 'A', duration: 1, actions, label });
  // A monster that never noticed anything: its Spawn state does nothing, so it never takes a chase
  // step and its body never gets `doomGroundChase` — the state the reported corpse was in.
  project.actors = [{ id: 'actor_zombie', name: 'Zombieman', doomedNum: 3004, radius: 20, height: 56, health: 20,
    mass: 100, flags: { MONSTER: true, SHOOTABLE: true, SOLID: true, COUNTKILL: true },
    states: { labels: { Spawn: 0, Death: 1 },
      frames: [{ kind: 'frame', sprite: 'TROO', letter: 'A', duration: 8, actions: [], label: 'Spawn' },
        { kind: 'loop', label: 'Spawn' },
        frame([{ name: 'A_Scream', args: [], named: {} }], 'Death'),
        frame([{ name: 'A_NoBlocking', args: [], named: {} }], 'Death'), { kind: 'stop', label: 'Death' }] } }];
  project.map.entities = [
    { id: 'player', type: 'player', name: 'Player', x: -200, y: 0, angle: 0 },
    { id: 'zombie', type: 'enemy', name: 'Zombieman', actorId: 'actor_zombie', x: -40, y: 0, angle: 0,
      health: 20, radius: 20, height: 56 },
  ];
  validateProject(project);
  const state = createRuntime(project);
  state.physics = createPhysics(project, state, R, triangulate);
  t.after(() => state.physics.dispose());
  const zombie = state.entities.find(entity => entity.id === 'zombie');
  for (let frame = 0; frame < 4; frame++) stepRuntime(project, state, 1 / 35, new Set());
  return { project, state, zombie };
}

test('a corpse shoved up a step does not bounce between the two floors', t => {
  // The slide lifted the body onto the highest floor its **body box** touched, while gravity
  // measured from the floor under its *centre*: every step the corpse was shoved across lifted it
  // eight units and pulled it straight back down, for as long as the shove lasted. On screen, a
  // dead body jumping up and down while it drifted away — the report that started this.
  const { project, state, zombie } = stepScene(t);
  assert.equal(zombie.doomGroundChase, undefined, 'this monster never chased, which is the reported case');
  hurtActor(project, state, zombie, 60, state.player, null, { x: zombie.x - 100, y: zombie.y, z: zombie.z });
  assert.equal(zombie.health, -40, 'the shove killed it');
  let drops = 0, previous = zombie.z;
  for (let frame = 0; frame < 40; frame++) {
    stepRuntime(project, state, 1 / 35, new Set());
    if ((zombie.z ?? 0) < (previous ?? 0) - .001) drops++;
    previous = zombie.z;
  }
  assert.ok(zombie.x > -40 + 4, `the body slid (x -> ${zombie.x.toFixed(1)})`);
  assert.equal(drops, 0, `the corpse never fell back down the step it had been lifted over (drops ${drops})`);
});
