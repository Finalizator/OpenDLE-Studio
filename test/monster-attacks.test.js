// The attack action pointers of the classic cast, on a room with a player in it.
//
// A pointer that does not exist is not an error in this engine: the frame runs, the name is
// recorded as unsupported, and nothing happens. That is how the Spider Mastermind — the biggest
// boss in Doom II — came to stand in front of the player firing nothing, and how killing a Pain
// Elemental stopped producing the three Lost Souls it is famous for.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { actorStateOf, canProjectileHurt, hurtActor, runActions, setActorState, spawnActorProjectile } from '../shared/actor-runtime.js';
import { advanceProjectiles, monsterAimPitch, monsterShotTarget } from '../shared/combat.js';

const action = name => ({ name, args: [], named: {} });
const frame = (sprite, letter, duration, actions, label) => ({ kind: 'frame', sprite, letter, duration, bright: false, actions, label });
const stop = label => ({ kind: 'stop', target: null, label });
const labels = frames => Object.fromEntries(frames.map((entry, index) => [entry.label, index]).reverse());

/** An actor record shaped the way the DECORATE compiler leaves one. */
const actorOf = (name, health, states, flags = {}) => ({
  id: `actor_${name.toLowerCase()}`, name, doomedNum: null, health, flags,
  radius: 20, height: 56, speed: 8, alpha: 1, renderStyle: 'Normal', spritePrefixes: [], sounds: {},
  states: { frames: states, labels: labels(states) },
});

/** One open room, a player on the right, a monster on the left. */
function room(monsterName, { distance = 120, actions = ['A_Look'] } = {}) {
  const project = createProject();
  project.events = [];
  project.map.entities = [
    { id: 'player', type: 'player', name: 'Player', x: 0, y: 0, angle: 180 },
    { id: 'monster', type: 'enemy', name: monsterName, actorName: monsterName, x: -distance, y: 0, angle: 0, health: 100 },
  ];
  project.map.entities = [{ ...project.map.entities[0], x: 0 }, { ...project.map.entities[1] }];
  project.actors = [actorOf(monsterName, 100, [
    frame('TNT1', 'A', 10, actions.map(action), 'Spawn'),
    stop('Spawn'),
    frame('TNT1', 'A', 1, [], 'See'),
    stop('See'),
    frame('TNT1', 'A', 10, [action('A_PainDie')], 'Death'),
    stop('Death'),
  ], { MONSTER: true, SHOOTABLE: true, SOLID: true })];
  validateProject(project);
  const state = createRuntime(project);
  const monster = state.entities.find(entity => entity.id === 'monster');
  const tick = (count = 1) => { for (let index = 0; index < count; index++) stepRuntime(project, state, 1 / 35, new Set()); };
  return { project, state, monster, tick };
}

test('the Spider Mastermind attack the imported states call actually fires', () => {
  for (const name of ['A_SPosAttackUseAtkSound', 'A_SposAttackUseAtkSound']) {
    const { project, state, monster, tick } = room('SpiderMastermind');
    tick();
    const before = state.playerStats.health;
    // Pointed at the player, so the three hitscan pellets are aimed at them.
    monster.angle = Math.atan2(state.player.y - monster.y, state.player.x - monster.x) * 180 / Math.PI;
    runActions(project, state, monster, project.actors[0], [{ name, args: [], named: {} }]);
    assert.ok(state.playerStats.health < before, `${name} hurt the player (${before} -> ${state.playerStats.health})`);
    assert.equal(state.actorUnsupported?.has(name) ?? false, false, `${name} is a real action`);
    assert.ok(state.sounds.some(sound => /DSSHOTGN/i.test(sound.name)), 'and it is heard');
  }
});

test('monster state hitscan strikes an intervening monster and starts infighting', () => {
  const { project, state, monster, tick } = room('ZombieMan', { distance: 200 });
  tick();
  const blocker = { ...monster, id: 'blocker', x: -100, health: 100 };
  state.entities.push(blocker);
  runActions(project, state, monster, project.actors[0], [action('A_PosAttack')]);
  assert.ok(blocker.health < 100);
  assert.equal(blocker.targetId, monster.id);
  assert.equal(state.playerStats.health, 100);
});

test('a same-species monster projectile explodes on impact without damaging its victim', () => {
  const { project, state, monster } = room('DoomImp', { distance: 300 });
  state.walls = []; state.sectors = []; state.player.y = 100;
  const victim = { ...monster, id: 'victim', x: -180, health: 100 };
  state.entities.push(victim);
  state.projectiles.push({ id: 1, ownerId: monster.id, x: -290, y: 0, z: 36,
    dx: 1, dy: 0, dz: 0, speed: 1000, damage: 5, diceSides: 1, radius: 0, age: 0 });
  advanceProjectiles(state, .25, null, (target, damage, source) => hurtActor(project, state, target, damage, source),
    (target, source) => canProjectileHurt(project, state, target, source));
  assert.equal(victim.health, 100);
  assert.equal(state.projectiles.length, 0);
  assert.equal(victim.targetId, undefined);
});

test('missiles pass non-solid unshootable enemies but stop on solid ones', () => {
  for (const solid of [false, true]) {
    const { project, state, monster } = room('DoomImp', { distance: 300 });
    state.walls = []; state.sectors = [];
    const victim = { ...monster, id: 'victim', x: -180, health: 100, actorFlags: { SHOOTABLE: false, SOLID: solid } };
    state.entities.push(victim);
    state.projectiles.push({ id: 1, ownerId: monster.id, x: -250, y: 0, z: 36,
      dx: 1, dy: 0, dz: 0, speed: 3500, damage: 5, diceSides: 1, radius: 0, age: 0 });
    stepRuntime(project, state, 1 / 35, new Set());
    assert.equal(state.projectiles.length, solid ? 0 : 1);
    assert.equal(victim.health, 100);
  }
});

test('projectile immunity uses inherited species, group overrides and friendship', () => {
  const original = room('DoomImp');
  const base = original.project.actors[0];
  const child = { ...base, id: 'actor_child', name: 'ChildImp', parent: base.name };
  const other = { ...base, id: 'actor_other', name: 'OtherMonster', parent: 'Actor' };
  const project = { ...original.project, actors: [base, child, other] }, { state, monster } = original;
  const victim = { ...monster, id: 'victim', actorId: child.id, actorName: child.name };
  assert.equal(canProjectileHurt(project, state, victim, monster), false, 'inherited monster species matches');
  victim.actorId = other.id; victim.actorName = other.name;
  assert.equal(canProjectileHurt(project, state, victim, monster), true, 'different species can infight');
  base.projectileGroup = 4; other.projectileGroup = 4;
  assert.equal(canProjectileHurt(project, state, victim, monster), false, 'matching projectile groups are immune');
  other.projectileGroup = -1;
  assert.equal(canProjectileHurt(project, state, victim, monster), true, 'groupless actors have no species immunity');
  monster.actorFlags = { FRIENDLY: true }; victim.actorFlags = { FRIENDLY: true };
  assert.equal(canProjectileHurt(project, state, victim, monster), false, 'friends are protected');
  monster.actorFlags.HARMFRIENDS = true;
  assert.equal(canProjectileHurt(project, state, victim, monster), true);
  assert.equal(canProjectileHurt(project, state, victim, state.player), true, 'players can always hurt monsters');
});

test('monster missiles spawn at 32 units and seek the actual infighting target', () => {
  const fixture = room('Revenant'), { state, monster } = fixture;
  const project = { ...fixture.project, actors: [...fixture.project.actors,
    actorOf('TestTracer', 1, [], { MISSILE: true, SEEKERMISSILE: true })] };
  const target = { ...monster, id: 'target', x: -20, z: 16, height: 20, health: 100 };
  state.entities.push(target);
  monster.height = 100;
  monster.targetId = target.id;
  spawnActorProjectile(project, state, monster, 'TestTracer');
  const missile = state.projectiles[0];
  assert.equal(missile.z, 32);
  assert.equal(missile.tracerId, target.id);
  assert.ok(Math.abs(missile.dz / missile.dx - (16 + 20 - 32) / 100) < 1e-10);
  target.health = 0;
  spawnActorProjectile(project, state, monster, 'TestTracer');
  assert.equal(state.projectiles[1].tracerId, '$player', 'fallback aims and homes at the same target');
});

test('invisibility makes monster aim uncertain unless it can see invisible targets', () => {
  const shots = (invisible, seeInvisible) => {
    const { project, state, monster } = room('ZombieMan', { distance: 600 });
    state.walls = []; state.sectors = [];
    state.playerStats.invisible = invisible ? 100 : 0;
    project.actors[0].flags.SEEINVISIBLE = seeInvisible;
    state.randomSeed = 1234;
    let hits = 0;
    for (let i = 0; i < 1000; i++) {
      state.playerStats.health = 100;
      runActions(project, state, monster, project.actors[0], [action('A_PosAttack')]);
      if (state.playerStats.health < 100) hits++;
    }
    return hits;
  };
  const visible = shots(false, false);
  const invisible = shots(true, false);
  assert.ok(invisible > 0 && invisible < visible / 2, `visible ${visible}, invisible ${invisible}`);
  assert.equal(shots(true, true), visible);
});

test('autoaim picks the nearest shootable actor even when it is above the intended target', () => {
  const { project, state, monster } = room('ZombieMan', { distance: 300 });
  state.walls = []; state.sectors = [];
  const blocker = { ...monster, id: 'blocker', x: -180, z: 35, height: 30, health: 100 };
  state.entities.push(blocker);
  const origin = { x: monster.x, y: monster.y, z: 36 };
  const pitch = monsterAimPitch(state, monster, origin, 0, 2048, candidate => candidate.actorFlags?.SHOOTABLE !== false);
  const direction = { x: Math.cos(pitch), y: 0, z: Math.sin(pitch) };
  assert.equal(monsterShotTarget(state, monster, origin, direction, 2048), blocker);
  blocker.actorFlags = { SHOOTABLE: false };
  const playerPitch = monsterAimPitch(state, monster, origin, 0, 2048, candidate => candidate.actorFlags?.SHOOTABLE !== false);
  assert.ok(playerPitch < pitch);
  runActions(project, state, monster, project.actors[0], [action('A_PosAttack')]);
  assert.ok(state.playerStats.health < 100);
});

test('autoaim clips precisely through narrow sector portals and shaped wall openings', () => {
  const { state, monster } = room('ZombieMan', { distance: 200 });
  const origin = { x: monster.x, y: monster.y, z: 36 };
  const wall = { start: { x: -100, y: -64 }, end: { x: -100, y: 64 }, solid: true };
  const direction = pitch => ({ x: Math.cos(pitch), y: 0, z: Math.sin(pitch) });
  state.walls = [wall]; state.sectors = [];
  assert.equal(monsterShotTarget(state, monster, origin, direction(monsterAimPitch(state, monster, origin, 0, 2048)), 2048), null);
  wall.openings = [{ id: 'slit', points: [{ t: .4, z: 40 }, { t: .6, z: 40 }, { t: .6, z: 40.1 }, { t: .4, z: 40.1 }] }];
  let pitch = monsterAimPitch(state, monster, origin, 0, 2048);
  assert.ok(36 + Math.tan(pitch) * 100 > 40 && 36 + Math.tan(pitch) * 100 < 40.1);
  assert.equal(monsterShotTarget(state, monster, origin, direction(pitch), 2048), state.player);
  delete wall.openings;
  state.player.z = 0;
  state.sectors = [
    { id: 'a', floorHeight: 0, ceilingHeight: 128, rings: [] },
    { id: 'b', floorHeight: 40, ceilingHeight: 40.1, rings: [] },
  ];
  wall.right = { sectorId: 'a' }; wall.left = { sectorId: 'b' };
  pitch = monsterAimPitch(state, monster, origin, 0, 2048);
  assert.ok(36 + Math.tan(pitch) * 100 > 40 && 36 + Math.tan(pitch) * 100 < 40.1);
  assert.equal(monsterShotTarget(state, monster, origin, direction(pitch), 2048), state.player);
});

test('shotgun pellets retain their initial aim after the intervening target dies', () => {
  const { project, state, monster } = room('ZombieMan', { distance: 300 });
  state.walls = []; state.sectors = [];
  const blocker = { ...monster, id: 'blocker', x: -180, z: 35, height: 30, health: 1 };
  state.entities.push(blocker);
  state.randomSeed = 1234;
  runActions(project, state, monster, project.actors[0], [action('A_SPosAttack')]);
  assert.ok(blocker.health <= 0);
  assert.equal(state.playerStats.health, 100);
});

test('chaingunners use the same hitscan scatter as zombiemen', () => {
  const shots = name => {
    const { project, state, monster } = room('ZombieMan', { distance: 600 });
    state.walls = []; state.sectors = [];
    state.randomSeed = 1234;
    let hits = 0;
    for (let i = 0; i < 1000; i++) {
      state.playerStats.health = 100;
      runActions(project, state, monster, project.actors[0], [action(name)]);
      if (state.playerStats.health < 100) hits++;
    }
    return hits;
  };
  const hits = shots('A_CPosAttack');
  assert.equal(hits, shots('A_PosAttack'));
  assert.ok(hits > 50 && hits < 350, `chaingunner hits at 600 units: ${hits}`);
});

test('non-shootable actors do not intercept hitscan and sleeping victims wake even without pain', () => {
  const { project, state, monster, tick } = room('ZombieMan', { distance: 120 });
  tick();
  const blocker = { ...monster, id: 'blocker', x: -60, health: 100, actorFlags: { SHOOTABLE: false } };
  state.entities.push(blocker);
  runActions(project, state, monster, project.actors[0], [action('A_CPosAttack')]);
  assert.equal(blocker.health, 100);
  assert.ok(state.playerStats.health < 100);
  blocker.actorFlags.SHOOTABLE = true;
  blocker.actorState = { ...actorStateOf(monster), reactionTime: 8 };
  setActorState(project, blocker, 'Spawn', { restart: true });
  hurtActor(project, state, blocker, 1, monster);
  assert.equal(blocker.stateLabel, 'See');
  assert.equal(blocker.actorState.reactionTime, 0);
  assert.equal(blocker.targetId, monster.id);
  assert.notEqual(blocker.justHit, true, 'zero pain chance wakes without forcing an immediate attack');
});

test('monster melee damages its intended target rather than tracing through an intervening monster', () => {
  const { project, state, monster, tick } = room('Demon', { distance: 40 });
  tick();
  const blocker = { ...monster, id: 'blocker', x: -20, health: 100 };
  state.entities.push(blocker);
  runActions(project, state, monster, project.actors[0], [action('A_SargAttack')]);
  assert.equal(blocker.health, 100);
  assert.ok(state.playerStats.health < 100);
});

test('monster melee respects target radius, wall sight, and vertical separation', () => {
  for (const obstacle of ['range', 'wall', 'height']) {
    const { project, state, monster, tick } = room('Demon', { distance: obstacle === 'range' ? 61 : 40 });
    tick();
    if (obstacle === 'wall') state.walls.push({ start: { x: -20, y: -100 }, end: { x: -20, y: 100 }, solid: true });
    if (obstacle === 'height') state.player.z = 100;
    runActions(project, state, monster, project.actors[0], [action('A_SargAttack')]);
    assert.equal(state.playerStats.health, 100, obstacle);
  }
});

test('cacodemons bite at close range rather than launching a projectile', () => {
  const { project, state, monster, tick } = room('Cacodemon', { distance: 40 });
  tick();
  runActions(project, state, monster, project.actors[0], [action('A_HeadAttack')]);
  const damage = 100 - state.playerStats.health;
  assert.ok(damage >= 10 && damage <= 60 && damage % 10 === 0, `damage: ${damage}`);
  assert.equal(state.projectiles.length, 0);
});

test('a wounded monster retaliates at long range on its next chase decision', () => {
  const { project, state, monster } = room('ZombieMan', { distance: 300 });
  const actor = project.actors[0];
  actor.states.labels.Missile = actor.states.frames.length;
  actor.states.frames.push(frame('TNT1', 'A', 1, [], 'Missile'));
  state.walls = []; state.sectors = [];
  monster.justHit = true;
  monster.actorState = { ...actorStateOf(monster), reactionTime: 0 };
  runActions(project, state, monster, actor, [action('A_Chase')]);
  assert.equal(monster.stateLabel, 'Missile');
  assert.equal(monster.justHit, false);
});

test('reaction time blocks missiles but not melee or pain retaliation, and missiles pause for one chase', () => {
  const { project, state, monster } = room('ZombieMan', { distance: 300 });
  const actor = project.actors[0];
  actor.states.labels.Missile = actor.states.frames.length;
  actor.states.frames.push(frame('TNT1', 'A', 1, [], 'Missile'));
  state.walls = []; state.sectors = [];
  monster.actorState = { ...actorStateOf(monster), reactionTime: 5 };
  monster.justHit = true;
  runActions(project, state, monster, actor, [action('A_Chase')]);
  assert.equal(monster.stateLabel, 'Missile');
  assert.equal(monster.actorState.reactionTime, 4);
  monster.justHit = true;
  runActions(project, state, monster, actor, [action('A_Chase')]);
  assert.equal(monster.actorState.justAttacked, false);
  assert.equal(monster.justHit, true);
  actor.states.labels.Melee = actor.states.frames.length;
  actor.states.frames.push(frame('TNT1', 'A', 1, [], 'Melee'));
  monster.x = -20;
  runActions(project, state, monster, actor, [action('A_Chase')]);
  assert.equal(monster.stateLabel, 'Melee');
  assert.equal(monster.actorState.reactionTime, 2);
});

test('A_Chase reads custom melee and missile labels in GZDoom order', () => {
  const { project, state, monster } = room('Guard', { distance: 300 });
  const actor = project.actors[0];
  for (const label of ['CustomMelee', 'CustomMissile']) {
    actor.states.labels[label] = actor.states.frames.length;
    actor.states.frames.push(frame('TNT1', 'A', 1, [], label));
  }
  state.walls = []; state.sectors = [];
  monster.justHit = true;
  runActions(project, state, monster, actor, [{ name: 'A_Chase', args: ['CustomMelee', 'CustomMissile'] }]);
  assert.equal(monster.stateLabel, 'CustomMissile');
  monster.actorState.justAttacked = false; monster.x = -20;
  runActions(project, state, monster, actor, [{ name: 'A_Chase', args: ['CustomMelee', 'CustomMissile'] }]);
  assert.equal(monster.stateLabel, 'CustomMelee');
});

test('friendly monsters seek enemies instead of the player and reacquire after a target dies', () => {
  const { project, state, monster } = room('Guard', { distance: 300 });
  const actor = project.actors[0];
  monster.actorFlags = { FRIENDLY: true };
  state.walls = []; state.sectors = [];
  runActions(project, state, monster, actor, [action('A_Look')]);
  assert.equal(monster.targetId, undefined);
  const hostile = { ...monster, id: 'hostile', x: -150, health: 100, actorFlags: { FRIENDLY: false } };
  state.entities.push(hostile);
  runActions(project, state, monster, actor, [action('A_Look')]);
  assert.equal(monster.targetId, hostile.id);
  hostile.health = 0;
  runActions(project, state, monster, actor, [action('A_Chase')]);
  assert.equal(monster.targetId, undefined);
  assert.equal(state.playerStats.health, 100);
});

test('friendly monsters avoid shooting or meleeing allies in the line of fire', () => {
  const { project, state, monster } = room('Guard', { distance: 300 });
  const actor = project.actors[0];
  actor.states.labels.Missile = actor.states.frames.length;
  actor.states.frames.push(frame('TNT1', 'A', 1, [], 'Missile'));
  monster.actorFlags = { FRIENDLY: true };
  state.walls = []; state.sectors = [];
  state.player.y = 100;
  const ally = { ...monster, id: 'ally', x: -250, health: 100 };
  const enemy = { ...monster, id: 'enemy', x: -180, health: 100, actorFlags: { FRIENDLY: false } };
  state.entities.push(ally, enemy);
  monster.targetId = enemy.id;
  monster.actorState.reactionTime = 0;
  setActorState(project, monster, 'See', { restart: true });
  runActions(project, state, monster, actor, [action('A_Chase')]);
  assert.equal(monster.stateLabel, 'See', 'ally blocks the firing line');
  ally.actorFlags = { FRIENDLY: true, SHOOTABLE: false };
  runActions(project, state, monster, actor, [action('A_Chase')]);
  assert.equal(monster.stateLabel, 'Missile', 'unshootable ally does not block the shot');
  monster.targetId = ally.id;
  ally.x = monster.x + 20;
  const health = ally.health;
  runActions(project, state, monster, actor, [action('A_SargAttack')]);
  assert.equal(ally.health, health, 'friendly melee does not hurt an ally');
});

test('MISSILEMORE increases rather than reduces distant attack probability', () => {
  const count = flags => {
    const { project, state, monster } = room('Guard', { distance: 500 });
    const actor = project.actors[0];
    actor.states.labels.Missile = actor.states.frames.length;
    actor.states.frames.push(frame('TNT1', 'A', 1, [], 'Missile'));
    monster.actorFlags = flags;
    state.walls = []; state.sectors = [];
    state.randomSeed = 1234;
    let attacks = 0;
    for (let i = 0; i < 500; i++) {
      monster.x = -500; monster.y = 0; actorStateOf(monster).justAttacked = false; monster.actorState.reactionTime = 0;
      setActorState(project, monster, 'See', { restart: true });
      runActions(project, state, monster, actor, [action('A_Chase')]);
      if (monster.stateLabel === 'Missile') attacks++;
    }
    return attacks;
  };
  const normal = count({}), more = count({ MISSILEMORE: true }), evenMore = count({ MISSILEEVENMORE: true });
  assert.ok(normal < more && more < evenMore, `${normal}, ${more}, ${evenMore}`);
});

test('A_SpidRefire stops firing at something it can no longer see', () => {
  const { project, state, monster, tick } = room('SpiderMastermind');
  tick();
  state.playerStats.health = 100;
  // Behind a wall would be a longer test; no sight at all is the same branch, and it is the one
  // that keeps a monster from shooting through a level.
  state.player.x = 100000; state.player.y = 100000;
  runActions(project, state, monster, project.actors[0], [{ name: 'A_SpidRefire', args: [], named: {} }]);
  assert.equal(monster.stateLabel, 'See', 'back to the walk state');
});

test('the Revenant punch lands in melee range and not outside it', () => {
  const near = room('Revenant', { distance: 40 });
  near.tick();
  near.monster.angle = 0;
  const before = near.state.playerStats.health;
  runActions(near.project, near.state, near.monster, near.project.actors[0], [{ name: 'A_SkelFist', args: [], named: {} }]);
  assert.ok(near.state.playerStats.health < before, `the punch hurt (${before} -> ${near.state.playerStats.health})`);
  assert.ok(near.state.sounds.some(sound => /skeleton\/melee/i.test(sound.name)), 'with its own sound');

  const far = room('Revenant', { distance: 200 });
  far.tick();
  far.monster.angle = 0;
  const untouched = far.state.playerStats.health;
  runActions(far.project, far.state, far.monster, far.project.actors[0], [{ name: 'A_SkelFist', args: [], named: {} }]);
  assert.equal(far.state.playerStats.health, untouched, 'and out of reach nothing happens');
});

test('a dead Pain Elemental lets three Lost Souls out', () => {
  const project = createProject();
  project.events = [];
  project.map.entities = [
    { ...project.map.entities[0], x: 0, y: 0 },
    { id: 'pain', type: 'enemy', name: 'PainElemental', actorName: 'PainElemental', x: 200, y: 0, angle: 0, health: 100 },
  ];
  project.actors = [
    actorOf('PainElemental', 100, [
      frame('TNT1', 'A', 10, [], 'Spawn'), stop('Spawn'),
      frame('TNT1', 'A', 4, [action('A_PainDie')], 'Death'), stop('Death'),
    ], { MONSTER: true, SHOOTABLE: true, SOLID: true }),
    actorOf('LostSoul', 100, [
      frame('TNT1', 'A', 10, [], 'Spawn'), stop('Spawn'),
      frame('TNT1', 'A', 10, [], 'See'), stop('See'),
    ], { MONSTER: true, SHOOTABLE: true, SOLID: true }),
  ];
  validateProject(project);
  const state = createRuntime(project);
  const pain = state.entities.find(entity => entity.id === 'pain');
  for (let frame = 0; frame < 4; frame++) stepRuntime(project, state, 1 / 35, new Set());
  const before = state.entities.filter(entity => entity.actorName === 'LostSoul').length;
  assert.equal(before, 0, 'nothing spawned while it was alive');
  pain.health = 0;
  for (let frame = 0; frame < 10; frame++) stepRuntime(project, state, 1 / 35, new Set());
  const souls = state.entities.filter(entity => entity.actorName === 'LostSoul');
  assert.equal(souls.length, 3, 'three of them, as Doom does');
  assert.equal(pain.solid, false, 'and the corpse stops blocking');
});

test('the heavy monsters make their own noises', () => {
  const sounds = {
    A_SkelWhoosh: /skeleton\/swing/i, A_Metal: /spider\/walk/i, A_BabyMetal: /baby\/walk/i,
    A_Hoof: /cyber\/hoof/i, A_FatRaise: /fatso\/raiseguns/i,
  };
  for (const [name, pattern] of Object.entries(sounds)) {
    const { project, state, monster, tick } = room('Fatso');
    tick();
    runActions(project, state, monster, project.actors[0], [{ name, args: [], named: {} }]);
    assert.ok(state.sounds.some(sound => pattern.test(sound.name)), `${name} is heard`);
  }
});
