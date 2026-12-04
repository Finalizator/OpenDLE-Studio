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
import { actorStateOf, actorTic, canProjectileHurt, explodeAt, hurtActor, runActions, setActorState, spawnActorProjectile } from '../shared/actor-runtime.js';
import { advanceProjectiles, damagePlayer, monsterAimPitch, monsterShotTarget } from '../shared/combat.js';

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
function room(monsterName, { distance = 120, actions = ['A_Look'], doomType } = {}) {
  const project = createProject();
  project.events = [];
  project.map.entities = [
    { id: 'player', type: 'player', name: 'Player', x: 0, y: 0, angle: 180 },
    { id: 'monster', type: 'enemy', name: monsterName, actorName: monsterName, x: -distance, y: 0, angle: 0, health: 100,
      ...(doomType ? { doomType } : {}) },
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

test('a map-placed actor starts inside its randomized native Spawn frame without running its action', () => {
  const { state, monster } = room('Guard', { doomType: 3004 });
  assert.equal(monster.actorState.tics, 4);
  assert.equal(monster.actorState.entered, true);
  assert.equal(monster.targetId, undefined);
  assert.ok(state.doomRandom.streams.has('SpawnMapThing'));
});

for (const duration of [-1, 10]) {
  test(`held and SYNCHRONIZED map frames keep their duration (${duration}) without consuming spawn randomness`, () => {
    const { project } = room('Guard', { doomType: 3004 });
    project.actors[0].states.frames[0].duration = duration;
    project.actors[0].flags.SYNCHRONIZED = duration > 0;
    const state = createRuntime(project);
    assert.equal(state.entities.find(entity => entity.id === 'monster').actorState.tics, duration);
    assert.equal(state.doomRandom.streams.has('SpawnMapThing'), false);
  });
}

test('actor state jumps do not consume an extra tic', () => {
  const { project, state, monster } = room('Guard');
  const actor = project.actors[0];
  actor.states.frames = [
    frame('TNT1', 'A', 1, [], 'Spawn'),
    { kind: 'goto', target: 'See', label: 'Spawn' },
    frame('TNT1', 'B', 4, [], 'See'),
  ];
  actor.states.labels = { Spawn: 0, See: 2 };
  actorTic(project, state, monster);
  actorTic(project, state, monster);
  assert.equal(monster.stateLabel, 'See');
  assert.equal(monster.actorState.tics, 4, 'the new frame starts with its full duration');
});

test('blast momentum lifts a grounded monster and feeds its native gravity on the next tic', () => {
  const { project, state, monster, tick } = room('Guard', { distance: 64, actions: [] });
  project.actors[0].mass = 100;
  state.player.x = 300;
  explodeAt(project, state, { x: 0, y: 0, z: 0 }, 20, 128);
  const velocity = 28 * (20 * (1 - 44 / 128)) * .5 / 100 * .5;
  assert.equal(monster.vz, velocity * 35);
  tick();
  assert.equal(monster.z, velocity);
  assert.equal(monster.vz, (velocity - 1) * 35);
});

test('each pellet restarts Pain immediately without advancing an existing pain frame', () => {
  const { project, state, monster } = room('Guard');
  const actor = project.actors[0];
  actor.painChance = 256;
  actor.states.labels.Pain = actor.states.frames.length;
  actor.states.frames.push(frame('TNT1', 'B', 3, [], 'Pain'));
  hurtActor(project, state, monster, 1);
  assert.equal(monster.actorState.tics, 3);
  actorTic(project, state, monster);
  assert.equal(monster.actorState.tics, 2);
  hurtActor(project, state, monster, 1);
  assert.equal(monster.actorState.tics, 3);
});

test('relative state jumps enter the requested frame', () => {
  const { project, state, monster } = room('Guard');
  const actor = project.actors[0];
  actor.states.frames = [frame('TNT1', 'A', 1, [], 'Spawn'),
    { kind: 'goto', target: 'See+1' },
    frame('TNT1', 'B', 4, [], 'See'),
    frame('TNT1', 'C', 4, [action('A_FaceTarget')], 'See')];
  actor.states.labels = { Spawn: 0, See: 2 };
  monster.angle = 90;
  actorTic(project, state, monster);
  actorTic(project, state, monster);
  assert.equal(monster.actorState.index, 3);
  assert.equal(monster.stateLabel, 'See');
  assert.equal(monster.angle, 0);
});

test('zero-duration actor frames run their actions and advance in the same tic', () => {
  const { project, state, monster } = room('Guard');
  const actor = project.actors[0];
  actor.sounds.active = 'guard/active';
  actor.states.frames = [
    frame('TNT1', 'A', 0, [action('A_FaceTarget')], 'Spawn'),
    frame('TNT1', 'B', 4, [action('A_ActiveSound')], 'Spawn'),
  ];
  actor.states.labels = { Spawn: 0 };
  monster.angle = 90;
  actorTic(project, state, monster);
  assert.equal(monster.angle, 0);
  assert.equal(monster.actorState.index, 1);
  assert.equal(monster.actorState.tics, 4);
  assert.equal(state.sounds[0]?.name, 'guard/active');
});

test('zero-duration state cycles fail rather than hanging the game', () => {
  const { project, state, monster } = room('Guard');
  const actor = project.actors[0];
  actor.states.frames = [frame('TNT1', 'A', 0, [], 'Spawn'), { kind: 'loop', label: 'Spawn' }];
  actor.states.labels = { Spawn: 0 };
  assert.throws(() => actorTic(project, state, monster), /state transition loop without a timed frame/);
});

test('zero-duration states reach null without waiting another tic', () => {
  const { project, state, monster } = room('Guard');
  const actor = project.actors[0];
  actor.states.frames = [frame('TNT1', 'A', 0, [], 'Spawn'), { kind: 'null' }];
  actor.states.labels = { Spawn: 0 };
  actorTic(project, state, monster);
  assert.equal(monster.actorState.index, null);
  assert.equal(monster.actorState.gone, true);
});

test('action-driven state jumps enter the destination frame immediately', () => {
  const { project, state, monster } = room('Guard');
  const actor = project.actors[0];
  actor.states.frames = [frame('TNT1', 'A', 1, [{ name: 'A_Jump', args: [256, 'See'], named: {} }], 'Spawn'),
    frame('TNT1', 'B', 4, [action('A_FaceTarget')], 'See')];
  actor.states.labels = { Spawn: 0, See: 1 };
  monster.angle = 90;
  actorTic(project, state, monster);
  assert.equal(monster.actorState.index, 1);
  assert.equal(monster.actorState.tics, 4);
  assert.equal(monster.angle, 0);
});

test('action jumps that never reach a timed frame fail instead of hanging', () => {
  const { project, state, monster } = room('Guard');
  const actor = project.actors[0];
  actor.states.frames = [frame('TNT1', 'A', 1, [{ name: 'A_Jump', args: [256, 'Spawn'], named: {} }], 'Spawn')];
  actor.states.labels = { Spawn: 0 };
  assert.throws(() => actorTic(project, state, monster), /state transition loop without a timed frame/);
});

test('a monster hitscan pushes the player along the shot direction', () => {
  const { project, state, monster } = room('Guard');
  for (let i = 0; i < 10 && state.playerStats.health === 100; i++)
    runActions(project, state, monster, project.actors[0], [action('A_PosAttack')]);
  const damage = 100 - state.playerStats.health;
  assert.ok(damage > 0);
  assert.ok(state.momentum.x > 0);
  assert.ok(Math.abs(Math.hypot(state.momentum.x, state.momentum.y) - damage * 0.125) < 1e-9);
});

test('damage reactions share GZDoom’s named pain random stream', () => {
  const { project, state, monster } = room('ZombieMan');
  project.actors[0].painChance = 50;
  damagePlayer(state, 1);
  hurtActor(project, state, monster, 1);
  assert.equal(monster.justHit, true, 'the player hit consumes 63, so the monster rolls 27');

  const second = room('ZombieMan');
  second.project.actors[0].painChance = 0;
  hurtActor(second.project, second.state, second.monster, 1);
  second.project.actors[0].painChance = 50;
  hurtActor(second.project, second.state, second.monster, 1);
  assert.equal(second.monster.justHit, true, 'zero pain chance still consumes its roll');
});

test('damage without a pain reaction does not advance the damage random stream', () => {
  const { project, state, monster } = room('ZombieMan');
  project.actors[0].painChance = 50;
  monster.skullfly = { speed: 1 };
  hurtActor(project, state, monster, 1);
  delete monster.skullfly;
  project.actors[0].flags.NOPAIN = true;
  hurtActor(project, state, monster, 1);
  project.actors[0].flags.NOPAIN = false;
  state.playerStats.invulnerable = 1;
  damagePlayer(state, 1);
  state.playerStats.invulnerable = 0;
  hurtActor(project, state, monster, 1);
  assert.notEqual(monster.justHit, true, 'the first eligible roll is 63');
  assert.equal(state.doomRandom.streams.get('ActorTakeDamage').index, 1);
});

test('a chasing monster turns the GZDoom direction when facing exactly opposite', () => {
  const { project, state, monster } = room('ZombieMan');
  monster.angle = 149;
  state.enemyMoves.set(monster.id, { direction: 0, remaining: 8 });
  actorStateOf(monster).justAttacked = true;
  runActions(project, state, monster, project.actors[0], [action('A_Chase')]);
  assert.equal(monster.angle, 225);
});

test('the first Zombieman shot uses GZDoom damage and mirrored spread', () => {
  const { project, state, monster } = room('ZombieMan', { distance: 70 });
  state.walls = []; state.sectors = [];
  runActions(project, state, monster, project.actors[0], [action('A_PosAttack')]);
  const angle = 148 * 22.5 / 256 * Math.PI / 180;
  assert.equal(state.playerStats.health, 85);
  assert.ok(Math.abs(state.momentum.x - 15 * .125 * Math.cos(angle)) < 1e-10);
  assert.ok(Math.abs(state.momentum.y - 15 * .125 * Math.sin(angle)) < 1e-10);
});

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

test('older imported shootable decorations intercept monster attacks and run their death state', () => {
  const fixture = room('ZombieMan', { distance: 200 });
  const prop = actorOf('TargetProp', 10, [frame('TNT1', 'A', -1, [], 'Spawn'),
    frame('TNT1', 'B', 10, [], 'Death'), stop('Death')], { SHOOTABLE: true, SOLID: true });
  fixture.project.actors.push(prop);
  fixture.project.map.entities.push({ id: 'target', type: 'decoration', actorId: prop.id,
    actorName: prop.name, x: -100, y: 0, angle: 0 });
  const project = { ...fixture.project, actors: [...fixture.project.actors] };
  const state = createRuntime(project);
  state.walls = []; state.sectors = [];
  const shooter = state.entities.find(item => item.id === 'monster');
  const target = state.entities.find(item => item.id === 'target');
  assert.equal(target.type, 'enemy');
  assert.equal(target.health, 10);
  for (let i = 0; i < 50 && target.health > 0; i++)
    runActions(project, state, shooter, project.actors[0], [action('A_PosAttack')]);
  assert.ok(target.health <= 0, 'the shootable prop takes damage');
  assert.equal(state.playerStats.health, 100);
  stepRuntime(project, state, 1 / 35, new Set());
  assert.equal(target.stateLabel, 'Death');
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

test('missiles stop on solid non-shootable decorations using their actor dimensions', () => {
  const fixture = room('DoomImp', { distance: 300 });
  const prop = { ...actorOf('Pillar', 1, [], { SOLID: true }), radius: 5, height: 48 };
  fixture.project.map.entities.push({ id: 'pillar', type: 'decoration', actorId: prop.id,
    actorName: prop.name, x: -180, y: 0, angle: 0 });
  const project = { ...fixture.project, actors: [...fixture.project.actors, prop] };
  const state = createRuntime(project);
  state.walls = []; state.sectors = [];
  const pillar = state.entities.find(item => item.id === 'pillar');
  assert.equal(pillar.radius, 5);
  state.projectiles.push({ id: 1, ownerId: 'monster', x: -250, y: 0, z: 36,
    dx: 1, dy: 0, dz: 0, speed: 3500, damage: 5, diceSides: 1, radius: 0, age: 0 });
  stepRuntime(project, state, 1 / 35, new Set());
  assert.equal(state.projectiles.length, 0);
  assert.equal(pillar.health, undefined);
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

test('monster missiles advance half a tic from their 32-unit origin and seek the infighting target', () => {
  const fixture = room('Revenant'), { state, monster } = fixture;
  const project = { ...fixture.project, actors: [...fixture.project.actors,
    actorOf('TestTracer', 1, [], { MISSILE: true, SEEKERMISSILE: true })] };
  const target = { ...monster, id: 'target', x: -20, z: 16, height: 20, health: 100 };
  state.entities.push(target);
  monster.height = 100;
  monster.targetId = target.id;
  spawnActorProjectile(project, state, monster, 'TestTracer', { seekTarget: true });
  const missile = state.projectiles[0];
  assert.ok(Math.abs(missile.z - missile.dz * missile.speed / 35 / 2 - 32) < 1e-10);
  assert.equal(missile.tracerId, target.id);
  assert.ok(Math.abs(missile.dz / missile.dx - (16 + 20 - 32) / 100) < 1e-10);
  target.health = 0;
  spawnActorProjectile(project, state, monster, 'TestTracer', { seekTarget: true });
  assert.equal(state.projectiles[1].tracerId, '$player', 'fallback aims and homes at the same target');
});

test('a negative chase count and DI_NODIR do not trigger a missile attack or keep turning', () => {
  const { project, state, monster } = room('Guard');
  const actor = project.actors[0];
  actor.states.labels.Missile = actor.states.frames.length;
  actor.states.frames.push(frame('TNT1', 'B', 8, [], 'Missile'));
  state.enemyMoves.set(monster.id, { direction: 8, remaining: -8 });
  monster.angle = 135;
  actorStateOf(monster).reactionTime = 0;
  runActions(project, state, monster, actor, [action('A_Chase')]);
  assert.notEqual(monster.stateLabel, 'Missile');
  assert.equal(monster.angle, 135);
});

test('native missiles use square combined radii, named damage and player thrust', () => {
  const { state, monster } = room('Guard');
  state.doomRandom = { seed: 1, streams: new Map() };
  state.projectiles = [{ id: 1, ownerId: monster.id, actorId: 'native-shot',
    x: -50, y: 0, z: 32, dx: 1, dy: 0, dz: 0, speed: 350, damage: 5, diceSides: 8,
    radius: 0, collisionRadius: 6, height: 8, age: 0 }];
  advanceProjectiles(state, .1);
  assert.equal(state.projectiles.length, 0, 'the combined radius is reached before the missile centre reaches the player');
  assert.equal(state.playerStats.health, 75);
  assert.equal(state.momentum.x, 3.125);
});

test('revenant missiles launch higher and track the current enemy', () => {
  const { project, state, monster } = room('Revenant');
  const target = { ...monster, id: 'target', x: -20, z: 16, health: 100 };
  state.entities.push(target);
  monster.targetId = target.id;
  runActions(project, state, monster, project.actors[0], [action('A_SkelMissile')]);
  const missile = state.projectiles[0];
  assert.equal(missile.z, 48);
  assert.equal(missile.tracerId, target.id);
  assert.ok(Math.abs(missile.dz) < 1e-10, 'trajectory uses the temporarily raised source position');
});

test('Archvile fire follows and damages the monster it is fighting', () => {
  const { project, state, monster } = room('Archvile', { distance: 300 });
  state.walls = []; state.sectors = [];
  state.player.y = 500;
  const target = { ...monster, id: 'target', x: -100, y: 0, health: 200, actorState: undefined };
  state.entities.push(target);
  monster.targetId = target.id;
  setActorState(project, monster, 'See');
  runActions(project, state, monster, project.actors[0], [action('A_VileTarget')]);
  target.y = 20;
  stepRuntime(project, state, 1 / 35, new Set());
  assert.equal(monster.vileFire.y, target.y);
  runActions(project, state, monster, project.actors[0], [action('A_VileAttack')]);
  assert.ok(target.health < 180, 'direct and blast damage hit the target');
  assert.equal(state.playerStats.health, 100);
  assert.equal(target.targetId, monster.id, 'the blast credits the Archvile');
});

test('blast falloff uses square distance to the target body and includes vertical separation', () => {
  const { project, state, monster } = room('ZombieMan');
  state.walls = []; state.sectors = [];
  state.player.x = 2000;
  monster.x = 40; monster.y = 40; monster.z = 0; monster.health = 200;
  const blast = { x: 0, y: 0, z: 0 };
  explodeAt(project, state, blast, 100, 100);
  assert.equal(monster.health, 120);
  monster.health = 200; blast.z = 100;
  explodeAt(project, state, blast, 100, 100);
  assert.equal(monster.health, 149);
  monster.health = 200; blast.actorFlags = { OLDRADIUSDMG: true };
  explodeAt(project, state, blast, 100, 100);
  assert.equal(monster.health, 120, 'old radius damage ignores vertical distance');
});

test('a friendly Pain Elemental passes its target and friendliness to its Lost Soul', () => {
  const fixture = room('PainElemental', { distance: 300 }), { state, monster } = fixture;
  const soul = actorOf('LostSoul', 100, [frame('TNT1', 'A', 1, [], 'See')], { MONSTER: true, SHOOTABLE: true });
  const project = { ...fixture.project, actors: [...fixture.project.actors, soul] };
  state.walls = []; state.sectors = [];
  const target = { ...monster, id: 'target', x: -100, health: 100 };
  state.entities.push(target);
  monster.actorFlags = { FRIENDLY: true };
  monster.targetId = target.id;
  runActions(project, state, monster, project.actors[0], [action('A_PainAttack')]);
  const spawned = state.entities.find(item => item.actorName === 'LostSoul');
  assert.ok(spawned?.skullfly);
  assert.equal(spawned.targetId, target.id);
  assert.equal(spawned.actorFlags.FRIENDLY, true);
});

test('Pain Elementals use the requested spawn class and only enforce an explicit limit', () => {
  const fixture = room('PainElemental', { distance: 300 }), { state, monster } = fixture;
  const soul = actorOf('CustomSoul', 100, [frame('TNT1', 'A', 1, [], 'See')], { MONSTER: true, SHOOTABLE: true });
  const project = { ...fixture.project, actors: [...fixture.project.actors, soul] };
  state.walls = []; state.sectors = [];
  for (let i = 0; i < 21; i++) state.entities.push({ ...monster, id: `soul${i}`, actorName: soul.name, actorId: soul.id });
  const attack = limit => ({ name: 'A_PainAttack', args: ['CustomSoul', 0, 0, limit], named: {} });
  runActions(project, state, monster, project.actors[0], [attack(21)]);
  assert.equal(state.entities.filter(item => item.actorName === soul.name).length, 21);
  runActions(project, state, monster, project.actors[0], [attack(-1)]);
  assert.equal(state.entities.filter(item => item.actorName === soul.name).length, 22);
});

test('Lost Soul charges aim at target height and do not hit actors above them', () => {
  const { project, state, monster } = room('LostSoul', { distance: 300 });
  state.walls = []; state.sectors = [];
  monster.z = 0;
  const overhead = { ...monster, id: 'overhead', x: monster.x, z: 100, health: 100, actorState: undefined };
  state.entities.push(overhead);
  runActions(project, state, monster, project.actors[0], [action('A_SkullAttack')]);
  assert.ok(Math.abs(monster.skullfly.vz / monster.skullfly.vx - 28 / 300) < 1e-10);
  stepRuntime(project, state, 1 / 35, new Set());
  assert.ok(monster.skullfly, 'vertical separation avoids a false collision');
  assert.equal(overhead.health, 100);
});

test('a Lost Soul charge does not expire in open space', () => {
  const { project, state, monster } = room('LostSoul', { distance: 2000 });
  state.walls = []; state.sectors = [];
  runActions(project, state, monster, project.actors[0], [action('A_SkullAttack')]);
  for (let i = 0; i < 42; i++) stepRuntime(project, state, 1 / 35, new Set());
  assert.ok(monster.skullfly);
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
  for (let i = 0; i < 20 && state.playerStats.health === 100; i++)
    runActions(project, state, monster, project.actors[0], [action('A_PosAttack')]);
  assert.ok(state.playerStats.health < 100);
});

test('monster shots can strike the corner of the target bounding box', () => {
  const { state, monster } = room('ZombieMan', { distance: 100 });
  state.walls = []; state.sectors = [];
  const origin = { x: -100, y: 0, z: 32 };
  assert.equal(monsterShotTarget(state, monster, origin, { x: 1, y: .18, z: 0 }, 2048), state.player);
  assert.equal(monsterShotTarget(state, monster, origin, { x: 1, y: .21, z: 0 }, 2048), null);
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
  for (const name of ['A_CPosAttack', 'A_PosAttack']) {
    const hits = shots(name);
    assert.ok(hits > 50 && hits < 350, `${name} hits at 600 units: ${hits}`);
  }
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

test('classic melee actions use their GZDoom damage streams and push the player', () => {
  const cases = [
    ['A_SargAttack', [20, 24, 12, 36, 36]],
    ['A_TroopAttack', [9, 6, 9, 21, 15]],
    ['A_HeadAttack', [10, 40, 50, 60, 10]],
    ['A_BruisAttack', [10, 80, 10, 20, 60]],
    ['A_SkelFist', [48, 18, 42, 42, 48]],
  ];
  for (const [name, expected] of cases) {
    const { project, state, monster } = room('Demon', { distance: 40 });
    for (const damage of expected) {
      state.playerStats.health = 100;
      state.momentum.x = 0; state.momentum.y = 0;
      runActions(project, state, monster, project.actors[0], [action(name)]);
      assert.equal(100 - state.playerStats.health, damage, name);
      assert.equal(state.momentum.x, damage * .125, `${name} thrust`);
      assert.equal(state.momentum.y, 0, `${name} direction`);
    }
  }
  const { project, state, monster } = room('Demon', { distance: 40 });
  monster.actorFlags = { NODMGTHRUST: true };
  runActions(project, state, monster, project.actors[0], [action('A_SargAttack')]);
  assert.equal(state.playerStats.health, 80);
  assert.equal(state.momentum.x, 0);
});

test('a melee victim in an infight is pushed according to damage and mass', () => {
  const { project, state, monster } = room('Demon', { distance: 40 });
  project.actors[0].damageFactors = { Melee: .5 };
  const victim = { ...monster, id: 'victim', x: -10, health: 100, mass: 200 };
  state.entities.push(victim);
  monster.targetId = victim.id;
  runActions(project, state, monster, project.actors[0], [action('A_SargAttack')]);
  assert.equal(victim.health, 90);
  assert.equal(victim.vx, 10 * 12.5 / 200 * 35);
  assert.equal(victim.targetId, monster.id);
  victim.vx = 0;
  victim.actorFlags = { DONTTHRUST: true };
  runActions(project, state, monster, project.actors[0], [action('A_SargAttack')]);
  assert.equal(victim.vx, 0);
  victim.actorFlags = {};
  monster.actorFlags = { NODMGTHRUST: true };
  runActions(project, state, monster, project.actors[0], [action('A_SargAttack')]);
  assert.equal(victim.vx, 0);
  monster.actorFlags = {};
  victim.health = 1;
  runActions(project, state, monster, project.actors[0], [action('A_SargAttack')]);
  assert.equal(victim.health, -17);
  assert.equal(victim.vx, 18 * 12.5 / 200 * 35);
});

test('a melee damage immunity prevents damage and thrust', () => {
  const { project, state, monster } = room('Demon', { distance: 40 });
  project.actors[0].damageFactors = { Melee: 0 };
  const victim = { ...monster, id: 'victim', x: -10, health: 100, vx: 0 };
  state.entities.push(victim);
  monster.targetId = victim.id;
  runActions(project, state, monster, project.actors[0], [action('A_SargAttack')]);
  assert.equal(victim.health, 100);
  assert.equal(victim.vx, 0);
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
  const before = monster.x;
  runActions(project, state, monster, actor, [action('A_Chase')]);
  assert.equal(monster.stateLabel, 'Missile');
  assert.equal(monster.justHit, false);
  assert.equal(monster.x, before, 'attack decisions precede movement');
});

test('normal monsters wait for their chase move count before firing, but fast monsters do not', () => {
  for (const fast of [false, true]) {
    const { project, state, monster } = room('Guard', { distance: 300 });
    const actor = project.actors[0];
    actor.states.labels.Missile = actor.states.frames.length;
    actor.states.frames.push(frame('TNT1', 'A', 1, [], 'Missile'));
    state.walls = []; state.sectors = [];
    state.settings.fastMonsters = fast;
    monster.justHit = true;
    monster.actorState.reactionTime = 0;
    state.enemyMoves.set(monster.id, { direction: 0, remaining: 8 });
    setActorState(project, monster, 'See', { restart: true });
    runActions(project, state, monster, actor, [action('A_Chase')]);
    assert.equal(monster.stateLabel, fast ? 'Missile' : 'See');
    if (!fast) {
      assert.equal(state.enemyMoves.get(monster.id).remaining, 0);
      runActions(project, state, monster, actor, [action('A_Chase')]);
      assert.equal(monster.stateLabel, 'Missile');
    }
  }
});

test('a chasing monster moves toward a target even after losing sight', () => {
  const { project, state, monster } = room('ZombieMan', { distance: 200 });
  state.sectors = [];
  state.walls = [{ start: { x: -100, y: -64 }, end: { x: -100, y: 64 }, solid: true }];
  monster.targetId = '$player';
  const before = monster.x;
  runActions(project, state, monster, project.actors[0], [action('A_Chase')]);
  assert.ok(monster.x > before, 'the monster keeps chasing instead of freezing behind cover');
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

test('after firing, a normal monster chooses a new direction while a fast monster stays put', () => {
  for (const fast of [false, true]) {
    const { project, state, monster } = room('ZombieMan', { distance: 300 });
    state.walls = []; state.sectors = [];
    state.settings.fastMonsters = fast;
    state.enemyMoves.set(monster.id, { direction: 2, remaining: 100 });
    actorStateOf(monster).justAttacked = true;
    const start = { x: monster.x, y: monster.y };
    runActions(project, state, monster, project.actors[0], [action('A_Chase')]);
    assert.equal(monster.actorState.justAttacked, false);
    if (fast) {
      assert.equal(monster.x, start.x);
      assert.equal(monster.y, start.y);
    } else {
      assert.ok(monster.x > start.x, 'the new direction points toward the target');
      assert.equal(monster.y, start.y);
    }
  }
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

test('friendly monsters do not acquire shootable non-monster props as enemies', () => {
  const fixture = room('Guard', { distance: 300 }), { state, monster } = fixture;
  const prop = actorOf('TargetProp', 10, [], { SHOOTABLE: true, SOLID: true });
  const project = { ...fixture.project, actors: [...fixture.project.actors, prop] };
  monster.actorFlags = { FRIENDLY: true };
  state.walls = []; state.sectors = [];
  state.entities.push({ ...monster, id: 'prop', x: -220, actorId: prop.id, actorName: prop.name,
    actorFlags: {}, health: 10 });
  const hostile = { ...monster, id: 'hostile', x: -150, health: 100, actorFlags: { FRIENDLY: false } };
  state.entities.push(hostile);
  runActions(project, state, monster, project.actors[0], [action('A_Look')]);
  assert.equal(monster.targetId, hostile.id);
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
  state.enemyMoves.delete(monster.id);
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
