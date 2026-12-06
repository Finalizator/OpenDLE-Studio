import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  DOOM_FRICTION, MAXBOB, PLAYER_SPEED, VIEW_BOB_STEP, advanceMomentum, bobFor, momentumSpeed, terminalSpeed,
  thrustFor, thrustTowards, turnStep, weaponBob, viewBob, frictionMomentum,
} from '../shared/player-motion.js';
import { createProject } from '../shared/project.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { importWad } from '../server/import.js';

// The numbers in shared/player-motion.js come from GZDoom traces; these tests pin the model
// they describe, so a future change to it fails here rather than in a playtest.
test('Doom' + String.fromCharCode(39) + 's thrust and friction reach the speeds GZDoom was measured at', () => {
  const settle = (input, options) => {
    let momentum = { x: 0, y: 0, z: 0 };
    const thrust = thrustFor(input, options);
    for (let tic = 0; tic < 400; tic++) momentum = advanceMomentum(momentum, { x: thrust.forward, y: 0, z: thrust.side });
    return Math.hypot(momentum.x, momentum.z);
  };
  // A walk settles at 8.333 units a tic and a run at twice that: the values the trace of a
  // demo holding forward settles at in GZDoom, and 291.6 / 583.2 units a second.
  assert.ok(Math.abs(settle({ forward: 1 }) - 8.3333) < .001, `walk ${settle({ forward: 1 })}`);
  assert.ok(Math.abs(settle({ forward: 1 }, { run: true }) - 16.6667) < .001);
  assert.ok(Math.abs(settle({ side: 1 }) - 8) < .001, 'strafe is its own, slightly lower speed');
  assert.ok(Math.abs(terminalSpeed() * 35 - PLAYER_SPEED.walk) < .01, 'the sheet asks for the measured speed');
});

test('the first tic of a walk is one thrust, and releasing the key coasts down by friction', () => {
  let momentum = advanceMomentum({ x: 0, y: 0, z: 0 }, { x: thrustFor({ forward: 1 }).forward, y: 0, z: 0 });
  // GZDoom reports 0.781 for the first tic of a walk: one thrust, no friction applied yet.
  assert.ok(Math.abs(momentum.x - 0.78125) < 1e-9, `first tic ${momentum.x}`);
  const held = momentum.x;
  for (let tic = 0; tic < 5; tic++) momentum = advanceMomentum(momentum, { x: 0, y: 0, z: 0 });
  assert.ok(Math.abs(momentum.x - held * DOOM_FRICTION ** 5) < 1e-9, 'coasting multiplies by friction');
  // Below Doom's stop speed the momentum is dropped rather than left creeping for ever.
  for (let tic = 0; tic < 60; tic++) momentum = advanceMomentum(momentum, { x: 0, y: 0, z: 0 });
  assert.equal(momentum.x, 0);
});

test('airborne momentum keeps its speed and gains only a 256th of the thrust', () => {
  const thrust = { x: thrustFor({ forward: 1 }).forward, y: 0, z: 0 };
  let ground = { x: 0, y: 0, z: 0 };
  for (let tic = 0; tic < 20; tic++) ground = advanceMomentum(ground, thrust);
  const airborne = advanceMomentum(ground, thrust, { grounded: false });
  assert.ok(airborne.x > ground.x && airborne.x - ground.x < ground.x * .01, 'a jump keeps its speed');
});

test('stopping tests each component before friction rather than the vector length afterward', () => {
  const idle = { x: 0, y: 0, z: 0 };
  assert.deepEqual(frictionMomentum({ x: .06, y: .06, z: 0 }, idle), idle);
  assert.equal(frictionMomentum({ x: .065, y: 0, z: 0 }, idle).x, .065 * DOOM_FRICTION);
});

test('a jump pressed between player tics is retained until a character tic consumes it', () => {
  const project = createProject(); project.events = [];
  const state = createRuntime(project), jumps = [];
  state.physics = {
    grounded: true, blocked: { x: 0, y: 0 }, syncWorld() {}, probeSurfaces: () => [],
    step(dt, movement) { if (movement.tic) jumps.push(movement.jump); },
  };
  stepRuntime(project, state, 1 / 70, new Set(['Space']), new Set(['Space']));
  assert.deepEqual(jumps, []);
  stepRuntime(project, state, 1 / 70, new Set());
  assert.deepEqual(jumps, [true]);
});

test('a scripted speed becomes the thrust that settles at it', () => {
  const thrust = thrustTowards({ forward: 300 });
  let momentum = { x: 0, y: 0, z: 0 };
  for (let tic = 0; tic < 400; tic++) momentum = advanceMomentum(momentum, { x: thrust.forward, y: 0, z: 0 });
  assert.ok(Math.abs(momentum.x * 35 - 300) < .5, `settles at ${momentum.x * 35} units a second`);
  assert.ok(Math.abs(momentumSpeed({ x: 1, y: 0, z: 0 }).x - 35) < 1e-9, 'a tic is a 35th of a second');
});

test('a held turn starts at half rate and the state machine turns it the Doom way', () => {
  const slow = turnStep(0), fast = turnStep(10);
  assert.ok(Math.abs(slow - fast / 2) < 1e-9, 'the first six tics are half speed');
  assert.ok(Math.abs(fast * 65536 / (2 * Math.PI) - 640) < 1e-9, 'and then 640/65536 of a turn');
});

test('the weapon and the view bob with the player' + String.fromCharCode(39) + 's speed, capped at 16', () => {
  assert.equal(bobFor({ x: 0, y: 0, z: 0 }), 0, 'standing still does not bob');
  // `movebob` is a quarter, so a walk of 4.57 units a tic bobs by 5.2 and only a run reaches
  // the cap of 16. Leaving the quarter out made a walking weapon swing three times too far.
  assert.ok(Math.abs(bobFor({ x: 4.571, y: 0, z: 0 }) - 5.22) < .01);
  assert.equal(bobFor({ x: 8.333, y: 0, z: 0 }), MAXBOB);
  assert.ok(Math.abs(bobFor({ x: 2, y: 1, z: 0 }) - 1.25) < 1e-9);
  // GZDoom's own trace: walking, it reported bob = 10.9 while the player moved 6.6 units a
  // tic. That is the same formula, and this pins it.
  assert.ok(Math.abs(bobFor({ x: 6.6, y: 0, z: 0 }) - 10.89) < .02);
  // Doom swings the weapon on a cosine in x and a sine in y, so it is furthest sideways when
  // it is level, and level when it is furthest sideways.
  const level = weaponBob(10, 1);
  assert.ok(Math.abs(level.x - 10) < 1e-9 && Math.abs(level.y) < 1e-9, 'starts level and to the side');
  const swung = weaponBob(10, 17);
  assert.ok(swung.y > 9 && swung.y <= 10, `swung to ${swung.y}`);
  assert.deepEqual(weaponBob(0, 40), { x: 0, y: 0 }, 'no speed, no swing');
  assert.equal(viewBob(0, 40), 0);
  // `ViewBobSpeed 20` makes the view swing eighteen degrees a tic, six times faster than the
  // third of a degree this used before.
  assert.ok(Math.abs(viewBob(16, 30) - 16 * Math.sin(30 * 18 * Math.PI / 180) * .5) < 1e-9);
  assert.ok(Math.abs(VIEW_BOB_STEP - 18) < 1e-9);
});

test('a shot that hits a wall leaves a mark on it, and enough shots do not grow without end', { skip: !existsSync(fixtureWad()) }, () => {
  const project = importWad(readFileSync(fixtureWad()), 'MAP01').project;
  const state = createRuntime(project, { screen: 'playing', gameMode: true });
  for (let i = 0; i < 40; i++) stepRuntime(project, state, 1 / 35, new Set());
  const marks = () => state.impacts.filter(effect => effect.decal?.assetId === 'builtin:bullethole');
  // Face each wall in turn and fire; the pistol hits nothing in an empty corridor, so the
  // bullet lands on the wall behind.
  for (const degrees of [0, 90, 180, 270]) {
    state.player.angle = degrees * Math.PI / 180;
    for (let i = 0; i < 24; i++) stepRuntime(project, state, 1 / 35, new Set(['Mouse0']));
  }
  assert.ok(marks().length >= 4, `four directions left ${marks().length} marks`);
  const mark = marks().at(-1);
  assert.equal(mark.decal.corners.length, 4, 'the mark is a clipped quad on the wall face');
  for (const corner of mark.decal.corners) assert.ok(corner.every(Number.isFinite));
});

function fixtureWad() {
  return new URL('../Projects/freedoom2.wad', import.meta.url);
}

test('a stopped player still reported against a wall does not write to a frozen momentum', () => {
  // The preview died with "Cannot assign to read only property 'y' of object '#<Object>'".
  // `advanceMomentum` hands one frozen zero to every caller that has stopped, and the wall-stop
  // step further down zeroes an axis on `state.momentum`. A collision world keeps the wall it
  // last refused until it runs another substep, so a player who has let go of the keys next to a
  // wall can be reported blocked on a frame that runs none — and the write landed on that shared
  // frozen zero. The world is stubbed because the case is the report itself, not the collision.
  assert.equal(Object.isFrozen(advanceMomentum({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 })), true);
  const project = createProject();
  project.events = [];
  const state = createRuntime(project);
  const stepped = [];
  state.physics = {
    blocked: { x: 0, y: 3 }, playerVelocity: null,
    syncWorld() {}, step(dt, velocity) { stepped.push(velocity); }, probeSurfaces: () => [],
  };
  for (let frame = 0; frame < 4; frame++) {
    stepRuntime(project, state, 1 / 60, new Set());
    assert.equal(Object.isFrozen(state.momentum), false, `momentum writable on frame ${frame}`);
  }
  assert.equal(stepped.filter(step => step.tic).length, 2, 'the player runs only complete Doom tics');
  assert.equal(stepped.filter(step => step.worldOnly).length, 4, 'dynamic bodies keep their own clock');
});

test('a player walking into a wall keeps a momentum object that can be written to', () => {
  // The same invariant on the plain walking path, where the runtime works out for itself
  // whether the move was refused.
  const project = createProject();
  project.events = [];
  project.map.vertices = [[-256, -256], [256, -256], [256, 256], [-256, 256]]
    .map(([x, y], index) => ({ id: `v${index}`, x, y }));
  const side = { sectorId: 's', offsetX: 0, offsetY: 0 };
  project.map.walls = [['v0', 'v1'], ['v1', 'v2'], ['v2', 'v3'], ['v3', 'v0']].map(([a, b], index) => ({
    id: `w${index}`, a, b, right: side, left: null, solid: true, height: 128, color: '#888888' }));
  project.map.sectors = [{ id: 's', floorHeight: 0, ceilingHeight: 128, light: 255, sky: false }];
  project.map.entities = [{ id: 'player', type: 'player', name: 'Player', x: -240, y: 0, angle: 0 }];
  const state = createRuntime(project);
  for (let frame = 0; frame < 120; frame++) {
    stepRuntime(project, state, 1 / 35, new Set(['KeyW']));
    assert.equal(Object.isFrozen(state.momentum), false, `momentum writable on frame ${frame}`);
  }
});

/** A 512-unit square room with the player at one end: walking east is free for a second. */
function walkingRoom() {
  const project = createProject();
  project.events = [];
  project.map.vertices = [[-256, -256], [256, -256], [256, 256], [-256, 256]]
    .map(([x, y], index) => ({ id: `v${index}`, x, y }));
  const side = { sectorId: 's', offsetX: 0, offsetY: 0 };
  project.map.walls = [['v0', 'v1'], ['v1', 'v2'], ['v2', 'v3'], ['v3', 'v0']].map(([a, b], index) => ({
    id: `w${index}`, a, b, right: side, left: null, solid: true, height: 128, color: '#888888' }));
  project.map.sectors = [{ id: 's', floorHeight: 0, ceilingHeight: 128, light: 255, sky: false }];
  project.map.entities = [{ id: 'player', type: 'player', name: 'Player', x: -240, y: 0, angle: 0 }];
  return project;
}

test('the drawn view blends between tics, so walking is smooth above Doom\'s 35 Hz', () => {
  const project = walkingRoom(), state = createRuntime(project), keys = new Set(['KeyW']);
  const drawn = [], simulated = [];
  let previous = null;
  // 144 Hz: most frames run no tic at all, which used to hold the previous picture and then jump
  // a whole tic (8 units) at once.
  for (let frame = 0; frame < 216; frame++) {
    stepRuntime(project, state, 1 / 144, keys, new Set());
    if (previous) {
      drawn.push(state.viewPose.x - previous[0]);
      simulated.push(state.player.x - previous[1]);
    }
    previous = [state.viewPose.x, state.player.x];
  }
  const spread = values => {
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length);
  };
  const steady = values => values.slice(72);
  assert.ok(state.speed > 200, `the walk is at speed: ${state.speed}`);
  assert.ok(steady(drawn).every(delta => delta > 0), 'the view moves on every drawn frame');
  assert.ok(spread(steady(drawn)) < spread(steady(simulated)) * .2,
    `drawn ${spread(steady(drawn)).toFixed(3)} vs simulated ${spread(steady(simulated)).toFixed(3)}`);
});

test('the drawn view follows the simulation only, never the pose it is blended with', () => {
  const project = walkingRoom(), state = createRuntime(project), keys = new Set(['KeyW']);
  for (let frame = 0; frame < 12; frame++) stepRuntime(project, state, 1 / 60, keys, new Set());
  // The blended pose trails the player by at most one tic, and converges as the next tic nears.
  const lag = Math.abs(state.player.x - state.viewPose.x);
  assert.ok(lag > 0 && lag < 8.4, `one tic of lag at most: ${lag}`);
  assert.ok(state.viewPose.x <= state.player.x + 1e-9, 'and never ahead of the simulation');
});

test('a teleport snaps the drawn view instead of sliding it across the level', () => {
  const project = walkingRoom(), state = createRuntime(project);
  for (let frame = 0; frame < 12; frame++) stepRuntime(project, state, 1 / 60, new Set(['KeyW']), new Set());
  const before = state.viewPose.x;
  state.player.x = 200;
  stepRuntime(project, state, 1 / 144, new Set(), new Set());
  assert.ok(before < 190, `the walk really moved first: ${before}`);
  assert.equal(state.viewPose.x, state.player.x, 'the drawn pose follows a teleport at once');
});
