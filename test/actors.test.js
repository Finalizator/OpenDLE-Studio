import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createProject, validateProject } from '../shared/project.js';
import { parseDecorate, resolveActorInheritance, compileActorStates, frameBodyActions } from '../shared/decorate.js';
import { parseZScript, parseActorDefinitions } from '../shared/zscript.js';
import { parseDehacked, dehackedChanges, mergeDehackedPatches, thingName } from '../shared/dehacked.js';
import { buildVanillaActors, importActors, applyDehacked, actorIndex, parseEditorNumbers } from '../shared/actors.js';
import * as spriteAnimations from '../shared/sprite-animation.js';
import { installEngineScripts } from '../shared/engine-script.js';
import { installDoomInventoryScripts } from '../shared/doom-hud.js';
import { captureGameSave, restoreGameSave, gameSaveIdentity } from '../shared/save-game.js';
import * as actorTables from '../shared/actors.js';
import { actorOf, actorStateOf, actorTic, setActorState, labelIndex, initialiseActorEntities, stepActors, spawnActorProjectile, hurtActor, beginWeapon, weaponTic,
  unsupportedActorActions, actionSupported, WEAPON_ACTION_NAMES } from '../shared/actor-runtime.js';
import { actorProjectileClips, installActorSpriteStates } from '../shared/sprite-animation.js';
import { importActorSprites, importWadMap, readWad } from '../shared/wad.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { createActorsPanel } from '../public/actors-panel.js';

const DECORATE = `
actor TestImp replaces DoomImp 9999
{
  Health 80
  Speed 9
  PainChance 128
  Radius 20
  Height 56
  Mass 100
  Monster
  +FLOORCLIP
  SeeSound "imp/sight"
  States
  {
  Spawn:
    TROO AB 10 A_Look
    Loop
  See:
    TROO AABBCCDD 3 A_Chase
    Loop
  Melee:
  Missile:
    TROO EF 8 A_FaceTarget
    TROO G 6 A_TroopAttack
    Goto See
  Pain:
    TROO H 2
    TROO H 2 A_Pain
    Goto See
  Death:
    TROO I 8
    TROO J 8 A_Scream
    TROO K 6 A_NoBlocking
    TROO L 6
    TROO M -1
    Stop
  }
}
`;

const ZSCRIPT = `
class MeleeBase : Actor
{
  Default
  {
    Radius 16;
    Height 56;
    Mass 100;
    Monster;
    Health 100;
    Speed 25;
    Scale 0.9;
  }
  States
  {
  Spawn:
    TNT1 A 0;
    TNT1 A 5 { A_LookEx(fov: 360); }
    Wait;
  See:
    TNT1 ABCD 5 A_Chase('_a_chase_default', '', CHF_NORANDOMTURN);
    Loop;
  Melee:
  Missile:
    TNT1 A 1 A_FaceTarget();
    TNT1 A 0 A_CustomMeleeAttack(12, "m_melee");
    Goto See;
  }
}

class TestZMonster : MeleeBase
{
  Default { Speed 30; Health 160; }
  override void BeginPlay(void) { sprite = GetSpriteIndex("MRED"); }
  states { Nothing: MRED A 0; stop; }
}
`;

test('DECORATE actors compile into stats, flags and an executable frame list', () => {
  const parsed = parseDecorate(DECORATE, { source: 'test.dec' });
  assert.equal(parsed.actors.length, 1);
  const [record] = parsed.actors;
  assert.equal(record.name, 'TestImp');
  assert.equal(record.replaces, 'DoomImp');
  assert.equal(record.doomedNum, 9999);
  assert.equal(record.properties.Health, 80);
  assert.equal(record.flags.FLOORCLIP, true);
  const resolved = resolveActorInheritance(parsed.actors);
  const actor = resolved.actors.get('TestImp');
  const compiled = compileActorStates(actor);
  // `TROO AABBCCDD 3 A_Chase` is eight executable frames.
  const see = compiled.frames.slice(compiled.labels.get('See'), compiled.labels.get('Melee'));
  assert.equal(see.filter(frame => frame.kind === 'frame').length, 8);
  assert.ok(see.filter(frame => frame.kind === 'frame').every(frame => frame.action?.name === 'A_Chase'));
  const goto = compiled.frames.find(frame => frame.kind === 'goto');
  assert.equal(goto.target, 'See');
  assert.equal(compiled.frames[goto.targetIndex].label, 'See');
});

test('ZScript classes, defaults, inline frame bodies and inheritance are read without an interpreter', () => {
  const parsed = parseZScript(ZSCRIPT, { source: 'test.zc' });
  assert.equal(parsed.actors.length, 2);
  const base = parsed.actors.find(actor => actor.name === 'MeleeBase');
  assert.equal(base.properties.Health, 100);
  assert.equal(base.properties.Scale, 0.9);
  const derived = parsed.actors.find(actor => actor.name === 'TestZMonster');
  assert.equal(derived.parent, 'MeleeBase');
  assert.equal(derived.properties.Speed, 30);
  assert.equal(derived.functions.length, 1);
  const resolved = parseActorDefinitions([{ name: 'test.zc', text: ZSCRIPT }]);
  const monster = resolved.actors.get('TestZMonster');
  assert.equal(monster.properties.Health, 160, 'derived Default overrides the parent value');
  const compiled = compileActorStates(monster, { parentLookup: name => resolved.actors.get(name) });
  assert.ok(compiled.frames.length > 0);
  const bodyFrame = compiled.frames.find(frame => frame.body);
  assert.match(bodyFrame.body.source, /A_LookEx/);
  const actions = frameBodyActions(bodyFrame.body);
  assert.equal(actions.actions[0].name, 'A_LookEx');
  assert.equal(actions.actions[0].named.fov, 360);
});

test('a ZScript class written in lowercase keeps its defaults', () => {
  // GZDoom's own actors are spelled lowercase — `default { +NOGRAVITY }`, `States { ... }` —
  // and requiring the capitalised section keywords dropped every default in them. That is how
  // Lullaby's SecurityCamera lost `+NOGRAVITY` and fell out of the sky when the title map
  // started, which read on screen as the whole scene sliding upwards.
  const source = [
    'class SecurityCamera : Actor',
    '{',
    '\tdefault',
    '\t{',
    '\t\t+NOBLOCKMAP ',
    '\t\t+NOGRAVITY',
    '\t\t+DONTSPLASH',
    '\t\tRenderStyle "None";',
    '\t\tCameraHeight 0;',
    '\t}',
    '',
    '\tStates',
    '\t{',
    '\tSpawn:',
    '\t\tTNT1 A 1;',
    '\t\tStop;',
    '\t}',
    '}',
  ].join('\n');
  const camera = parseZScript(source).actors.find(actor => actor.name === 'SecurityCamera');
  assert.equal(camera.flags.NOGRAVITY, true, 'the flag without a semicolon is read');
  assert.equal(camera.flags.NOBLOCKMAP, true);
  assert.equal(camera.flags.DONTSPLASH, true);
  assert.equal(camera.properties.RenderStyle, 'None');
  assert.equal(camera.properties.CameraHeight, 0);
  assert.equal(camera.states.length, 1, 'the lowercase States block still yields a state table');
  assert.equal(camera.states[0].label, 'Spawn');
});

test('two flags on one line are two flags', () => {
  const source = 'class Bobbing : Actor { default { +FLOAT +NOGRAVITY } }';
  const actor = parseZScript(source).actors.find(entry => entry.name === 'Bobbing');
  assert.deepEqual(Object.keys(actor.flags).sort(), ['FLOAT', 'NOGRAVITY']);
});

test('inline frame bodies with statements report exactly what cannot run', () => {
  assert.deepEqual(frameBodyActions({ source: 'A_StartSound("fire");A_FireBullets(1,2,3,4)' }).actions.map(action => action.name),
    ['A_StartSound', 'A_FireBullets']);
  const complex = frameBodyActions({ source: 'let d = majorPlayer(invoker.owner).dmg;' });
  assert.equal(complex.actions.length, 0);
  assert.match(complex.unsupported, /let d =/);
});

test('DEHACKED patches bind through mobjinfo indexes and editor numbers', () => {
  // `Thing N` is 1-based over DEHSUPP's InfoNames, exactly as `FindInfoName(num - 1)` reads it
  // (d_dehacked.cpp): Thing 12 is the Imp, Thing 13 the Demon and Thing 14 the Spectre.
  assert.equal(thingName(12), 'DoomImp', 'Thing 12 is the Imp');
  assert.equal(thingName(13), 'Demon', 'Thing 13 is the Demon');
  assert.equal(thingName(14), 'Spectre', 'Thing 14 is the Spectre');
  assert.equal(thingName(58), 'Berserk', 'Thing 58 is the Berserk, which the old table did not have');
  assert.equal(thingName(3001), 'DoomImp', 'editor numbers still resolve');
  assert.equal(thingName(999999), null);
  const patch = parseDehacked([
    'Patch File for DeHackEd v3.0', 'Doom version = 21', 'Patch format = 6', '',
    'Thing 12 (Imp)', 'Hit points = 999', 'Pain chance = 0', 'Speed = 20', 'Infighting group = 7', 'Projectile group = 2', '',
    '[CODEPTR]', 'Frame 100 = A_Look', '',
    'Misc', 'Initial Health = 150',
  ].join('\n'));
  assert.deepEqual(patch.warnings, []);
  const changes = dehackedChanges(patch);
  assert.equal(changes.things.get(12).health, 999);
  assert.equal(changes.misc.initialHealth, 150);
  const merged = mergeDehackedPatches([{ name: 'test', patch }]);
  const actors = structuredClone(buildVanillaActors());
  const warnings = [];
  applyDehacked(actors, merged, warnings);
  const imp = actors.find(actor => actor.name === 'DoomImp');
  assert.equal(imp.health, 999);
  assert.equal(imp.infightingGroup, 7);
  assert.equal(imp.projectileGroup, 2);
  assert.equal(imp.speed, 20);
  assert.equal(imp.painChance, 0);
  assert.equal(imp.dehacked, true);
});

test('DEHACKED frame patches honour the classic fullbright muzzle-flash use', () => {
  const patch = parseDehacked(['Patch File for DeHackEd v3.0', 'Frame 185', 'Sprite subnumber = 32773'].join('\n'));
  const changes = dehackedChanges(patch);
  const frame = changes.frames.get(185);
  assert.equal(frame.letter, 'F', '32773 packs letter F');
  assert.equal(frame.fullbright, true);
  const actors = structuredClone(buildVanillaActors());
  applyDehacked(actors, mergeDehackedPatches([{ name: 'test', patch }]), []);
  const brightAttackFrames = actors.flatMap(actor => actor.states.frames)
    .filter(state => state.kind === 'frame' && state.letter === 'F' && state.actions.length);
  assert.ok(brightAttackFrames.length > 0);
  assert.ok(brightAttackFrames.every(state => state.bright));
});

test('DoomEdNums declarations bind editor numbers and prefer the Doom definitions', () => {
  const numbers = parseEditorNumbers([
    { name: 'a.pk3:mapinfo/chex.txt', text: 'DoomEdNums { 3001 = ArmoredFlemoidus }' },
    { name: 'a.pk3:mapinfo/doomitems.txt', text: 'DoomEdNums\n{\n  3001 = DoomImp\n  3004 = Zombieman\n}\n' },
  ]);
  assert.deepEqual(numbers.get(3001), ['DoomImp', 'ArmoredFlemoidus']);
  const { actors } = importActors({
    sources: [{ name: 'items.txt', text: 'DoomEdNums { 3001 = DoomImp }' },
      { name: 'm.zs', text: 'class DoomImp : Actor { Default { Health 60; Monster; } States { Spawn: TROO A 10 A_Look; Loop; } }' }],
    warnings: [],
  });
  assert.equal(actors.find(actor => actor.name === 'DoomImp').doomedNum, 3001);
});

test('a project with an actor table validates and round-trips', () => {
  const project = createProject();
  project.actors = buildVanillaActors();
  validateProject(project);
  const restored = validateProject(JSON.parse(JSON.stringify(project)));
  const imp = restored.actors.find(actor => actor.name === 'DoomImp');
  assert.equal(imp.health, 60);
  assert.ok(imp.states.labels.See !== undefined);
});

test('an object that names an actor the table does not have is refused', () => {
  const project = createProject();
  project.actors = buildVanillaActors();
  const entity = project.map.entities.find(item => item.type !== 'player');
  entity.actorId = 'actor_doomimp';
  entity.actorName = 'DoomImp';
  assert.doesNotThrow(() => validateProject(project));
  entity.actorId = 'actor_missing';
  assert.throws(() => validateProject(project), /references an unknown actor actor_missing/);
  assert.throws(() => validateProject(project, { fast: true }), /references an unknown actor/, 'fast mode checks it too');
  entity.actorId = 'actor_doomimp';
  entity.actorName = 'NotAnActor';
  assert.throws(() => validateProject(project), /references an unknown actor NotAnActor/);
});

test('imported actors drive enemy behaviour: see, chase and fire', () => {
  const project = createProject();
  project.actors = buildVanillaActors();
  const state = createRuntime(project);
  const player = state.player;
  const imp = state.entities.find(entity => entity.doomType === 3001) ||
    { id: 'imp', type: 'enemy', name: 'DoomImp', doomType: 3001, x: player.x + 160, y: player.y, health: 60, elevation: 0, angle: 180 };
  if (!state.entities.includes(imp)) state.entities.push(imp);
  initialiseActorEntities(project, state.entities);
  const actor = actorOf(project, imp);
  assert.equal(actor.name, 'DoomImp');
  assert.equal(imp.health, 60);
  // Give native chase time to turn around after its initial eastward wandering.
  setActorState(project, imp, 'See');
  const start = { x: imp.x, y: imp.y };
  let attacked = false;
  for (let tic = 0; tic < 350; tic++) {
    actorTic(project, state, imp);
    attacked ||= state.projectiles.length > 0 || ['Missile', 'Melee'].includes(imp.stateLabel);
  }
  assert.ok(Math.hypot(imp.x - start.x, imp.y - start.y) > 16, 'the imp closes distance towards the player');
  assert.ok(attacked, 'the imp attacks with its own states');
  assert.ok(state.sounds.length > 0, 'actor sounds are emitted');
});

test('a fallback zombieman uses its missile attack at close range', () => {
  const project = createProject();
  project.actors = buildVanillaActors();
  const state = createRuntime(project);
  const guard = { id: 'guard', type: 'enemy', name: 'ZombieMan', doomType: 3004,
    x: state.player.x + 45, y: state.player.y, health: 20, elevation: 0, angle: 180, justHit: true };
  state.entities.push(guard);
  initialiseActorEntities(project, state.entities);
  setActorState(project, guard, 'See');
  actorTic(project, state, guard);
  assert.equal(guard.stateLabel, 'Missile');
});

test('fallback melee-only monsters do not acquire a missile attack', () => {
  const demon = buildVanillaActors().find(actor => actor.name === 'Demon');
  assert.ok(demon);
  assert.ok(Object.hasOwn(demon.states.labels, 'Melee'));
  assert.equal(Object.hasOwn(demon.states.labels, 'Missile'), false);
});

test('actor deaths run the Death state and stop at its end', () => {
  const project = createProject();
  project.actors = buildVanillaActors();
  const state = createRuntime(project);
  const imp = { id: 'imp2', type: 'enemy', name: 'DoomImp', actorId: 'actor_doomimp', x: 0, y: 0, health: 60, elevation: 0 };
  state.entities.push(imp);
  imp.health = 0;
  stepActors(project, state, 1 / 35);
  assert.equal(imp.stateLabel, 'Death');
  for (let tic = 0; tic < 200; tic++) stepActors(project, state, 1 / 35);
  const runtime = actorStateOf(imp);
  const actor = actorOf(project, imp);
  const frame = actor.states.frames[runtime.index];
  assert.equal(frame.kind, 'frame');
  assert.equal(frame.duration, -1, 'a corpse rests on its permanent frame instead of looping');
  assert.equal(frame.label, 'Death');
});

test('imported weapon state machines fire with their own ammo use and cadence', () => {
  const weaponSource = `
class Shotgun : Weapon
{
  Default { Weapon.AmmoType "Shell"; Weapon.AmmoUse 1; }
  States
  {
  Ready: SHTG A 1 A_WeaponReady; Loop;
  Fire:
    SHTG A 3;
    SHTG A 7 A_FireShotgun;
    SHTG B 5;
    SHTG A 7 A_ReFire;
    Goto Ready;
  }
}`;
  const { actors } = importActors({ sources: [{ name: 'w.zs', text: weaponSource }], warnings: [] });
  const project = createProject();
  project.actors = actors;
  const shotgun = actors.find(actor => actor.name === 'Shotgun');
  assert.equal(shotgun?.flags.WEAPON, true);
  assert.equal(shotgun.weaponAmmoType, 'Shell');
  const state = createRuntime(project);
  state.playerStats.shells = 20;
  state.inventory.weapons.add('shotgun');
  state.inventory.selectedWeapon = 'shotgun';
  state.player.angle = 0;
  const enemy = { id: 'target', type: 'enemy', name: 'Target', actorId: 'actor_shotgun', x: state.player.x + 96, y: state.player.y, health: 500, elevation: 0 };
  state.entities.push(enemy);
  const keys = new Set(['Mouse0']);
  let fired = 0, shells = state.playerStats.shells;
  for (let frame = 0; frame < 120; frame++) {
    stepRuntime(project, state, 1 / 60, keys);
    if (state.playerStats.shells !== shells) { fired++; shells = state.playerStats.shells; }
  }
  // The Fire block is 22 tics long, so two seconds hold about three shots; the
  // point is that the cadence comes from the actor's own states.
  // A_ReFire restarts the Fire sequence immediately (as in Doom), so the cycle is
  // the sum of the frame durations before it: A 3 + A 7 + B 5 = 15 tics. Two
  // seconds at 35 Hz is 70 tics, which holds five shots.
  assert.equal(fired, 5, `fire cadence comes from the actor states (fired ${fired})`);
  assert.equal(state.playerStats.shells, 20 - fired, 'each shot spends the declared ammo');
  assert.ok(enemy.health < 500, 'the shotgun damages the target');
});

test('GZDoom actor definitions import with their real vanilla stats when available', { skip: !existsSync(new URL('../Projects/intoOblivion/gzdoom.pk3', import.meta.url)) }, async () => {
  const { loadGzdoomActors } = await import('../server/actor-sources.js');
  const gzdoom = loadGzdoomActors(new URL('../Projects', import.meta.url).pathname);
  assert.equal(gzdoom.available, true);
  const warnings = [];
  const { actors } = importActors({ sources: gzdoom.sources, dehacked: gzdoom.dehacked, warnings });
  const index = actorIndex(actors);
  const imp = index.byName.get('doomimp');
  assert.equal(imp.health, 60);
  assert.equal(imp.doomedNum, 3001, 'editor numbers come from DoomEdNums');
  assert.equal(imp.sounds.see, 'imp/sight');
  assert.ok(imp.states.frames.some(frame => frame.actions?.some(action => action.name === 'A_TroopAttack')));
  const shotgun = index.byName.get('shotgun');
  assert.equal(shotgun.weaponAmmoType, 'Shell');
  assert.ok(shotgun.states.frames.some(frame => frame.actions?.some(action => action.name === 'A_FireShotgun')));
  const archvile = index.byName.get('archvile');
  assert.ok(archvile.states.frames.some(frame => frame.actions?.some(action => action.name === 'A_VileChase')));
  const attackActions = (actor, label) => {
    const start = actor.states.labels[label];
    if (start === undefined) return null;
    const frames = [];
    for (const frame of actor.states.frames.slice(start)) {
      if (frame.kind !== 'frame') break;
      frames.push({ letter: frame.letter, duration: frame.duration, bright: frame.bright, actions: frame.actions.map(action => action.name) });
    }
    return frames;
  };
  for (const fallback of buildVanillaActors().filter(actor => actor.flags.MONSTER)) {
    const reference = index.byName.get(fallback.name.toLowerCase());
    for (const label of ['Melee', 'Missile'])
      assert.deepEqual(attackActions(fallback, label), attackActions(reference, label), `${fallback.name} ${label}`);
  }
  assert.equal(warnings.some(warning => /could not be parsed/i.test(warning)), false);
});

test('LANGUAGE keyword strings resolve imported level and menu text', async () => {
  const { parseLanguage, resolveString, isKeyword } = await import('../shared/language.js');
  const strings = parseLanguage([
    '[default]',
    'TXT_MAP1 = "Maintenance Tunnels";',
    'GOTSHOTGUN = "You got the shotgun!";',
    '[enu default]',
    'TXT_MAP2 = "Reactor Core";',
  ].join('\n'));
  assert.equal(strings.TXT_MAP1, 'Maintenance Tunnels');
  assert.equal(resolveString(strings, '$TXT_MAP1'), 'Maintenance Tunnels');
  assert.equal(resolveString(strings, '$TXT_MAP2'), 'Reactor Core');
  assert.equal(resolveString(strings, '$MISSING_KEY'), 'Key', 'unknown keywords degrade to readable text');
  assert.equal(resolveString(strings, 'MAP01'), 'MAP01', 'literal text passes through');
  assert.equal(isKeyword('$TXT_MAP1'), true);
  assert.equal(isKeyword('Maintenance'), false);
});

function spriteAsset(name) {
  return { id: `asset_${name}`, name, kind: 'sprite', width: 24, height: 24, offsetX: 12, offsetY: 24,
    src: 'data:image/png;base64,iVBORw0KGgo=' };
}

function projectileProject() {
  const project = createProject();
  project.assets = ['BAL1A0', 'BAL1B0', 'BAL1C0', 'BAL1D0', 'BAL1E0'].map(spriteAsset);
  project.actors = [{
    id: 'actor_doomimpball', name: 'DoomImpBall', flags: { PROJECTILE: true, MISSILE: true, NOGRAVITY: true },
    speed: 10, damage: 3, radius: 6, height: 8,
    states: { labels: { Spawn: 0, Death: 3 }, frames: [
      { kind: 'frame', sprite: 'BAL1', letter: 'A', duration: 4, actions: [], label: 'Spawn' },
      { kind: 'frame', sprite: 'BAL1', letter: 'B', duration: 4, actions: [], label: 'Spawn' },
      { kind: 'loop', label: 'Spawn' },
      { kind: 'frame', sprite: 'BAL1', letter: 'C', duration: 6, actions: [], label: 'Death' },
      { kind: 'frame', sprite: 'BAL1', letter: 'D', duration: 6, actions: [], label: 'Death' },
      { kind: 'frame', sprite: 'BAL1', letter: 'E', duration: 6, actions: [], label: 'Death' },
      { kind: 'stop', label: 'Death' },
    ] },
  }];
  return project;
}

test('a projectile actor animates its Spawn states in flight and its Death states on impact', () => {
  const project = projectileProject();
  const clips = actorProjectileClips(project, project.actors[0]);
  assert.equal(clips.fly, 'clip_actor_actor_doomimpball_fly');
  assert.equal(clips.impact, 'clip_actor_actor_doomimpball_impact');
  const fly = project.spriteClips.find(clip => clip.id === clips.fly);
  assert.deepEqual(fly.frames, ['asset_BAL1A0', 'asset_BAL1B0']);
  assert.equal(fly.loop, true);
  assert.equal(fly.seconds, 4 / 35, 'frame duration comes from the actor at 35 tics per second');
  const impact = project.spriteClips.find(clip => clip.id === clips.impact);
  assert.deepEqual(impact.frames, ['asset_BAL1C0', 'asset_BAL1D0', 'asset_BAL1E0']);
  assert.equal(impact.loop, false);
  // Asking twice reuses the stored clip instead of appending duplicates.
  actorProjectileClips(project, project.actors[0]);
  assert.equal(project.spriteClips.filter(clip => clip.id === clips.fly).length, 1);
});

test('enemy missiles travel at the actor speed instead of crawling', () => {
  const project = projectileProject();
  const state = createRuntime(project);
  const owner = { id: 'imp', x: state.player.x + 200, y: state.player.y, height: 56 };
  spawnActorProjectile(project, state, owner, 'DoomImpBall');
  const [ball] = state.projectiles;
  assert.equal(ball.speed, 350, 'Speed 10 is 10 map units per tic, so 350 per second');
  assert.equal(ball.clipId, 'clip_actor_actor_doomimpball_fly');
  assert.equal(ball.impactClipId, 'clip_actor_actor_doomimpball_impact');
});

test('weapon actors play the firing sounds GZDoom\'s action functions start', () => {
  const project = createProject();
  project.actors = [{
    id: 'actor_pistol', name: 'Pistol', flags: { WEAPON: true }, weaponAmmoType: 'Clip', weaponAmmoUse: 1,
    states: { labels: { Ready: 0, Fire: 2 }, frames: [
      { kind: 'frame', sprite: 'PISG', letter: 'A', duration: 1, actions: [{ name: 'A_WeaponReady' }], label: 'Ready' },
      { kind: 'loop', label: 'Ready' },
      { kind: 'frame', sprite: 'PISG', letter: 'B', duration: 6, actions: [{ name: 'A_FirePistol' }], label: 'Fire' },
      { kind: 'frame', sprite: 'PISG', letter: 'C', duration: 5, actions: [{ name: 'A_ReFire' }], label: 'Fire' },
      { kind: 'stop', label: 'Fire' },
    ] },
  }];
  const state = createRuntime(project);
  state.inventory.weapons.add('pistol');
  state.inventory.selectedWeapon = 'pistol';
  state.playerStats.bullets = 20;
  const heard = new Set();
  for (let frame = 0; frame < 40; frame++) {
    stepRuntime(project, state, 1 / 35, new Set(['Mouse0']));
    for (const sound of state.sounds) heard.add(sound.name);
  }
  assert.ok(heard.has('weapons/pistol'), `the pistol has to be audible, heard ${[...heard].join(', ') || 'nothing'}`);
  assert.ok(state.playerStats.bullets < 20, 'the pistol spends bullets');
});

test('vanilla weapon sound aliases resolve to real lumps', async () => {
  const { soundTable, soundCandidates, VANILLA_SOUNDS } = await import('../shared/sndinfo.js');
  const aliases = soundTable(VANILLA_SOUNDS);
  const expected = { 'weapons/pistol': 'DSPISTOL', 'weapons/shotgf': 'DSSHOTGN', 'weapons/sshotf': 'DSDSHTGN',
    'weapons/chngun': 'DSPISTOL', 'weapons/rocklf': 'DSRLAUNC', 'weapons/plasmaf': 'DSPLASMA',
    'weapons/bfgf': 'DSBFG', 'weapons/sawfull': 'DSSAWFUL', '*fist': 'DSPUNCH' };
  for (const [name, lump] of Object.entries(expected)) {
    assert.ok(soundCandidates(name.toUpperCase(), aliases).includes(lump), `${name} must map to ${lump}`);
  }
});

test('unsupported action functions are reported with the actors that call them', () => {
  const project = createProject();
  project.actors = [
    { id: 'actor_imp', name: 'TestImp', flags: { MONSTER: true }, health: 60, speed: 8, radius: 20, height: 56,
      states: { labels: { Spawn: 0, See: 1 }, frames: [
        { kind: 'frame', sprite: 'TROO', letter: 'A', duration: 10, actions: [{ name: 'A_Look', args: [] }], label: 'Spawn' },
        { kind: 'frame', sprite: 'TROO', letter: 'B', duration: 3, actions: [{ name: 'A_NoSuchAction', args: [] }], label: 'See' },
        { kind: 'loop', label: 'See' },
      ] } },
    { id: 'actor_pistol', name: 'Pistol', flags: { WEAPON: true }, weaponAmmoType: 'Clip',
      states: { labels: { Ready: 0, Fire: 1 }, frames: [
        { kind: 'frame', sprite: 'PISG', letter: 'A', duration: 1, actions: [{ name: 'A_WeaponReady', args: [] }], label: 'Ready' },
        { kind: 'frame', sprite: 'PISG', letter: 'B', duration: 6, actions: [{ name: 'A_FirePistol', args: [] }, { name: 'A_JumpIf', args: [1, 2] }], label: 'Fire' },
      ] } },
    // Never placed in the map and never spawned, so its gaps are not this level's problem.
    { id: 'actor_heretic', name: 'UnusedWizard', flags: { MONSTER: true },
      states: { labels: { Spawn: 0 }, frames: [
        { kind: 'frame', sprite: 'WIZR', letter: 'A', duration: 4, actions: [{ name: 'A_FireGoldWandPL1', args: [] }], label: 'Spawn' },
      ] } },
  ];
  project.map.entities.push({ id: 'imp1', type: 'enemy', x: 64, y: 64, angle: 0, elevation: 0, health: 60, actorId: 'actor_imp' });
  const gaps = unsupportedActorActions(project);
  const names = gaps.map(gap => gap.name);
  assert.deepEqual(names.sort(), ['A_JumpIf', 'A_NoSuchAction']);
  const jump = gaps.find(gap => gap.name === 'A_JumpIf');
  assert.deepEqual(jump.actors, ['Pistol'], 'the weapon path ignores general actions, so the pistol is named');
  assert.equal(jump.calls, 1);
  // A monster may jump: the shared action table runs it there, while a weapon may not.
  assert.equal(actionSupported('A_JumpIf', false), true);
  assert.equal(actionSupported('A_JumpIf', true), false);
  assert.equal(actionSupported('A_FirePistol', true), true);
  assert.equal(actionSupported('A_FirePistol', false), false, 'a monster cannot fire a weapon action');
  // A name no GZDoom version ever had is the stable example of a gap: actions that are real keep
  // getting implemented, and each one moved this example to another action that was then fixed too.
  assert.equal(actionSupported('A_NoSuchAction', false), false);
});

test('the declared weapon action set matches the weapon state machine', () => {
  const source = readFileSync(new URL('../shared/actor-runtime.js', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('function runWeaponAction'), source.indexOf('function teleportWeapon'));
  const implemented = new Set([...body.matchAll(/case '([^']+)'/g)].map(match => match[1]));
  assert.deepEqual([...WEAPON_ACTION_NAMES].sort(), [...implemented].sort(),
    'WEAPON_ACTION_NAMES has to list exactly the actions the weapon machine handles');
});

test('MCP actor tools answer with their own payload, including the action gaps', async () => {
  const { applyTool } = await import('../server/tools.js');
  const project = createProject();
  project.actors = [{ id: 'actor_pistol', name: 'Pistol', flags: { WEAPON: true }, weaponAmmoType: 'Clip',
    states: { labels: { Ready: 0 }, frames: [
      { kind: 'frame', sprite: 'PISG', letter: 'A', duration: 1, actions: [{ name: 'A_WeaponReady' }, { name: 'A_JumpIf', args: [1, 2] }], label: 'Ready' },
    ] } }];
  project.map.entities.push({ id: 'imp1', type: 'enemy', x: 64, y: 64, angle: 0, elevation: 0, health: 60, doomType: 3001 });
  const gaps = applyTool(project, 'actor_unsupported', {});
  assert.equal(gaps.changed, false);
  assert.equal(gaps.project, undefined, 'read-only tools do not hand back the project');
  assert.equal(gaps.report.actions[0].name, 'A_JumpIf');
  assert.equal(gaps.report.total, gaps.report.actions.length);
  const listed = applyTool(project, 'actor_list', {});
  assert.equal(listed.project, undefined, 'actor_list answers with its report, not the project');
  assert.equal(listed.report.actors[0].name, 'Pistol');
  assert.equal(applyTool(project, 'actor_get', { name: 'pistol' }).report.actor.name, 'Pistol');
});

test('the Actors panel notes the action functions the runtime cannot run', () => {
  const node = () => ({ hidden: false, textContent: '', children: [], value: '', dataset: {}, tabIndex: -1,
    classList: { toggle() {} }, addEventListener() {}, append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; } });
  const nodes = { list: node(), summary: node(), gaps: node(), search: node(), filter: node(), form: node(),
    title: node(), fields: node(), states: node() };
  globalThis.document = { createElement: () => node(), createTextNode: () => node() };
  try {
    const actor = { name: 'Pistol', doomedNum: null, health: 0, flags: { WEAPON: true }, states: { labels: {}, frames: [] } };
    const panel = createActorsPanel(nodes, { actors: () => [actor], edit: () => {},
      unsupported: () => [{ name: 'A_JumpIf', calls: 4, actors: ['Pistol'] }] });
    panel.render();
    assert.equal(nodes.gaps.hidden, false);
    assert.match(nodes.gaps.textContent, /1 action function used by this level's actors/);
    assert.match(nodes.gaps.textContent, /A_JumpIf \(Pistol\)/);
    const clean = createActorsPanel(nodes, { actors: () => [actor], edit: () => {}, unsupported: () => [] });
    clean.render();
    assert.equal(nodes.gaps.hidden, true);
    assert.equal(nodes.gaps.textContent, '');
  } finally { delete globalThis.document; }
});

test('actor parents resolve regardless of case, so inherited stats and states survive', () => {
  const text = [
    'ACTOR FURFireBall', '{', ' Speed 10', ' Health 20', ' Projectile', ' States', ' {', ' Spawn:',
    '  FBAL A 3', '  Loop', ' }', '}',
    'ACTOR FURFireball2 : FURFireball', '{', ' Translation "168:185=208:223"', ' States', ' {', ' Spawn:',
    '  FBAL A 3', '  Loop', ' }', '}',
  ].join('\n');
  const resolved = resolveActorInheritance(parseDecorate(text).actors);
  const child = resolved.actors.get('FURFireball2');
  assert.ok(child, 'the child actor exists');
  assert.equal(child.parent, 'FURFireball');
  assert.equal(child.flags.Projectile, true, 'a differently cased parent still contributes its flags');
  assert.deepEqual([...child.labels.keys()], ['Spawn'], 'and its state labels');
});

function actorSpriteProject() {
  const project = createProject();
  project.assets = ['FBALA0', 'FBALB0', 'FBALC0', 'FBALD0', 'FSPRA0', 'FSPRB0'].map(spriteAsset);
  project.actors = [{
    id: 'actor_fireball', name: 'Fireball', flags: { PROJECTILE: true, MISSILE: true }, speed: 10, damage: 4,
    states: { labels: { Spawn: 0, Death: 2 }, frames: [
      { kind: 'frame', sprite: 'FBAL', letter: 'A', duration: 3, actions: [], label: 'Spawn' },
      { kind: 'frame', sprite: 'FBAL', letter: 'B', duration: 3, actions: [], label: 'Spawn' },
      { kind: 'loop', label: 'Spawn' },
      { kind: 'frame', sprite: 'FBAL', letter: 'C', duration: 6, actions: [], label: 'Death' },
      { kind: 'frame', sprite: 'FBAL', letter: 'D', duration: 6, actions: [], label: 'Death' },
      { kind: 'stop', label: 'Death' },
    ] },
  }, {
    id: 'actor_imp', name: 'TestImp', flags: { MONSTER: true }, doomedNum: 9999, health: 60,
    states: { labels: { Spawn: 0, See: 1, Missile: 3, Death: 5 }, frames: [
      { kind: 'frame', sprite: 'FSPR', letter: 'A', duration: 10, actions: [], label: 'Spawn' },
      { kind: 'frame', sprite: 'FSPR', letter: 'B', duration: 4, actions: [], label: 'See' },
      { kind: 'loop', label: 'See' },
      { kind: 'frame', sprite: 'FSPR', letter: 'A', duration: 8, actions: [], label: 'Missile' },
      { kind: 'goto', label: 'Missile' },
      { kind: 'frame', sprite: 'FSPR', letter: 'B', duration: 6, actions: [], label: 'Death' },
      { kind: 'stop', label: 'Death' },
    ] },
  }];
  return project;
}

test('actor state artwork is imported for spawned actors and drives their animation', () => {
  const project = actorSpriteProject();
  project.map.entities.push({ id: 'imp1', type: 'enemy', doomType: 9999, x: 0, y: 0, angle: 0, health: 60 });
  const requested = [];
  const stub = { spriteFrame: (prefix, letter) => {
    requested.push(`${prefix}${letter}`);
    return project.assets.find(asset => asset.name === `${prefix}${letter}0`)?.id || null;
  } };
  const warnings = [];
  importActorSprites(project, stub, warnings);
  assert.deepEqual([...new Set(requested)].sort(), ['FBALA', 'FBALB', 'FBALC', 'FBALD', 'FSPRA', 'FSPRB'],
    'the projectile is included even though nothing places it');
  importActorSprites(project, { spriteFrame: () => null }, warnings);
  assert.ok(warnings.some(warning => /Actor state artwork missing/.test(warning)));

  const applied = installActorSpriteStates(project);
  assert.equal(applied, 1);
  const imp = project.map.entities.find(entity => entity.id === 'imp1');
  const states = imp.spriteStates;
  assert.deepEqual(Object.keys(states).sort(), ['attack', 'death', 'stand', 'walk']);
  const frames = id => project.spriteClips.find(clip => clip.id === id).frames;
  assert.deepEqual(frames(states.stand), ['asset_FSPRA0'], 'the stand clip is the actor Spawn frame');
  assert.deepEqual(frames(states.walk), ['asset_FSPRB0']);
  assert.deepEqual(frames(states.attack), ['asset_FSPRA0']);
  assert.deepEqual(frames(states.death), ['asset_FSPRB0']);
  assert.equal(imp.spriteAsset, 'asset_FSPRA0', 'the editor sprite follows the actor');
  assert.equal(project.spriteClips.find(clip => clip.id === states.walk).loop, true);
  assert.equal(project.spriteClips.find(clip => clip.id === states.death).loop, false);
});

test('a zero-tic state draws nothing and does not stretch the clip it starts', () => {
  // Doom's `VILE G 0 A_VileStart` runs its action and walks straight past the picture, so the
  // Missile animation is `G 10, H..O 8, P 20` — 94 tics. Counting the zero-tick frame as one tic
  // set the clip's shared duration to `1 + 10`, which played every frame 11 tics long.
  const project = createProject();
  project.assets = [];
  project.spriteClips = [];
  for (const letter of ['A', 'G', 'H']) project.assets.push({ id: `asset_VILE${letter}0`, name: `VILE${letter}0`,
    kind: 'sprite', width: 40, height: 56, offsetX: 20, offsetY: 56, src: 'data:image/png;base64,AAAA' });
  project.actors = [{ id: 'actor_vile', name: 'VileTest', doomedNum: 4242, flags: { MONSTER: true }, states: {
    labels: { Spawn: 0, Missile: 1 },
    frames: [
      { kind: 'frame', sprite: 'VILE', letter: 'A', duration: 10, actions: [], label: 'Spawn' },
      { kind: 'frame', sprite: 'VILE', letter: 'G', duration: 0, actions: [{ name: 'A_VileStart' }], label: 'Missile' },
      { kind: 'frame', sprite: 'VILE', letter: 'G', duration: 10, actions: [], label: 'Missile' },
      { kind: 'frame', sprite: 'VILE', letter: 'H', duration: 8, actions: [], label: 'Missile' },
      { kind: 'goto', target: 'Missile', targetIndex: 1, label: 'Missile' },
    ] } }];
  project.map.entities.push({ id: 'vile1', type: 'enemy', doomType: 4242, x: 0, y: 0, angle: 0 });
  installActorSpriteStates(project);
  const vile = project.map.entities.find(entity => entity.id === 'vile1');
  const clip = project.spriteClips.find(item => item.id === vile.spriteStates.attack);
  assert.deepEqual(clip.frames, ['asset_VILEG0', 'asset_VILEH0'], 'the zero-tick frame has no picture');
  assert.equal(Math.round(clip.seconds * 35), 10, 'the clip runs at the duration of the frames it shows');
});

test('a mod thing is mapped through its DECORATE class, not left as a grey placeholder', () => {
  // Lullaby places 3,214 things under its own editor numbers. Without reading the actor
  // table when the map is mapped, every one of them was an unnamed placeholder with no
  // artwork, and the invisible ones (dynamic lights, sector actions) drew grey boxes.
  const wad = (lumps) => {
    const directory = 12 + lumps.reduce((sum, [, data]) => sum + data.length, 0);
    const buffer = Buffer.alloc(directory + lumps.length * 16);
    buffer.write('PWAD'); buffer.writeUInt32LE(lumps.length, 4); buffer.writeUInt32LE(directory, 8);
    let offset = 12;
    lumps.forEach(([name, data], index) => {
      data.copy(buffer, offset);
      const entry = directory + index * 16;
      buffer.writeUInt32LE(offset, entry); buffer.writeUInt32LE(data.length, entry + 4); buffer.write(name, entry + 8, 8);
      offset += data.length;
    });
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  };
  const vertices = Buffer.alloc(16);
  [[-128, -128], [128, -128], [128, 128], [-128, 128]].forEach(([x, y], i) => {
    vertices.writeInt16LE(x, i * 4); vertices.writeInt16LE(y, i * 4 + 2);
  });
  const lines = Buffer.alloc(56);
  for (let i = 0; i < 4; i++) {
    lines.writeUInt16LE(i, i * 14); lines.writeUInt16LE((i + 1) % 4, i * 14 + 2);
    lines.writeUInt16LE(65535, i * 14 + 12);
  }
  const sector = Buffer.alloc(26); sector.writeInt16LE(128, 2);
  const things = Buffer.alloc(10 * 5);
  // player start, a custom monster, a decoration, a dynamic light, and a shootable prop
  [[1, 0], [10003, 100], [10002, 200], [9500, 300], [10004, 400]].forEach(([type, x], index) => {
    things.writeUInt16LE(x, index * 10); things.writeUInt16LE(0, index * 10 + 2);
    things.writeUInt16LE(type, index * 10 + 6); things.writeUInt16LE(7, index * 10 + 8);
  });
  const decorate = Buffer.from([
    'actor ModImp 10003', '{', '  Health 80', '  Radius 20', '  Height 56', '  Monster',
    '  States', '  {', '  Spawn:', '    POSS A 4 A_Look', '    Loop', '  See:',
    '    POSS A 4 A_Chase', '    Loop', '  }', '}',
    'actor ModCandle 10002', '{', '  Radius 16', '  Height 32', '  States', '  {',
    '  Spawn:', '    POSS B 4', '    Loop', '  }', '}',
    'actor ModLight 9500 : DynamicLight', '{', '  Radius 16', '  Height 16', '  +INVISIBLE', '}',
    'actor ModTarget 10004', '{', '  Health 30', '  +SHOOTABLE', '  States', '  {',
    '  Spawn:', '    POSS B 4', '    Loop', '  Death:', '    POSS C 4', '    Stop', '  }', '}',
  ].join('\n'), 'latin1');
  const read = readWad(wad([['DECORATE', decorate], ['MAP01', Buffer.alloc(0)], ['THINGS', things],
    ['LINEDEFS', lines], ['SIDEDEFS', Buffer.alloc(30)], ['VERTEXES', vertices], ['SECTORS', sector]]));
  const { project, warnings } = importWadMap(read, 'MAP01');
  const byDoomType = new Map(project.map.entities.map(entity => [entity.doomType, entity]));
  const monster = byDoomType.get(10003);
  assert.equal(monster.type, 'enemy');
  assert.equal(monster.name, 'ModImp');
  assert.equal(monster.health, 80);
  assert.equal(monster.actorId, 'actor_modimp');
  assert.equal(monster.actorName, 'ModImp');
  const candle = byDoomType.get(10002);
  assert.equal(candle.type, 'decoration', 'a decoration with no artwork of its own is still placed');
  assert.equal(candle.name, 'ModCandle');
  assert.equal(byDoomType.get(10004).type, 'enemy', 'shootable props run their actor states');
  assert.equal(byDoomType.get(10004).health, 30);
  assert.equal(byDoomType.has(9500), false, 'an invisible dynamic light is not a grey box on the map');
  assert.match(warnings.join('\n'), /1 marker things that draw nothing/);
});

test('a monster\'s sprite follows its machine out of pain and through death', () => {
  // The clip used to be set only when the machine landed on a `goto` or a label record, and it
  // read that record's own label — the state being left. A monster that went back to See after
  // a hit therefore kept its pain picture for ever, and a barrel kept its standing picture
  // through the whole explosion, because both states are entered from a `goto`.
  const project = createProject();
  project.assets = ['POSSA0', 'POSSG0', 'POSSD0'].map(spriteAsset);
  project.events = [];
  project.actors = [{
    id: 'actor_zombie', name: 'Zombie', flags: { MONSTER: true }, doomedNum: 3004, health: 20, painChance: 255,
    states: { labels: { Spawn: 0, See: 1, Pain: 3, Death: 5 }, frames: [
      { kind: 'frame', sprite: 'POSS', letter: 'A', duration: -1, actions: [], label: 'Spawn' },
      { kind: 'frame', sprite: 'POSS', letter: 'A', duration: 2, actions: [], label: 'See' },
      { kind: 'loop', label: 'See' },
      { kind: 'frame', sprite: 'POSS', letter: 'G', duration: 2, actions: [], label: 'Pain' },
      { kind: 'goto', label: 'Pain', target: 'See' },
      { kind: 'frame', sprite: 'POSS', letter: 'D', duration: 2, actions: [], label: 'Death' },
      { kind: 'stop', label: 'Death' },
    ] },
  }];
  project.spriteClips = [
    { id: 'clip_stand', name: 'Zombie / stand', frames: ['asset_POSSA0'], seconds: .1, loop: true },
    { id: 'clip_walk', name: 'Zombie / walk', frames: ['asset_POSSA0'], seconds: .1, loop: true },
    { id: 'clip_pain', name: 'Zombie / pain', frames: ['asset_POSSG0'], seconds: .1, loop: false },
    { id: 'clip_death', name: 'Zombie / death', frames: ['asset_POSSD0'], seconds: .1, loop: false },
  ];
  project.map.entities.push({ id: 'zombie1', name: 'Zombie', type: 'enemy', doomType: 3004, x: 0, y: 0, angle: 0, health: 20,
    spriteStates: { stand: 'clip_stand', walk: 'clip_walk', pain: 'clip_pain', death: 'clip_death' } });
  validateProject(project);
  const state = createRuntime(project);
  const zombie = state.entities.find(entity => entity.id === 'zombie1');
  const clip = () => state.spriteAnimations.get(zombie.id)?.name;
  const tick = () => stepRuntime(project, state, 1 / 35, new Set());
  tick();
  assert.equal(clip(), 'stand', 'the spawn frame is the standing clip');
  hurtActor(project, state, zombie, 5, null);
  tick();
  assert.equal(clip(), 'pain', 'being hit shows the pain clip');
  for (let i = 0; i < 6; i++) tick();
  assert.equal(zombie.stateLabel, 'See', 'the pain state hands the actor back to See');
  assert.equal(clip(), 'walk', 'and the sprite goes back to walking with it');
  hurtActor(project, state, zombie, 100, null);
  tick();
  assert.equal(clip(), 'death', 'a fatal hit shows the death clip');
});

test('a monster keeps its clip while the machine passes a loop record', () => {
  // The clip is asked for on every tic now, and a tic that lands on a `loop` (or a `goto`) record
  // has no picture of its own. Reading that as "this frame draws nothing" hid the actor and forgot
  // its clip, so every monster stopped animating — and stopped showing pain — the moment its
  // state looped.
  const project = createProject();
  project.assets = ['BOSSA0', 'BOSSB0', 'BOSSC0'].map(spriteAsset);
  project.events = [];
  project.actors = [{
    id: 'actor_imp', name: 'Imp', flags: { MONSTER: true }, doomedNum: 3001, health: 40,
    states: { labels: { Spawn: 0, See: 1 }, frames: [
      { kind: 'frame', sprite: 'BOSS', letter: 'A', duration: -1, actions: [], label: 'Spawn' },
      { kind: 'frame', sprite: 'BOSS', letter: 'B', duration: 2, actions: [], label: 'See' },
      { kind: 'frame', sprite: 'BOSS', letter: 'C', duration: 2, actions: [], label: 'See' },
      { kind: 'loop', label: 'See' },
    ] },
  }];
  project.spriteClips = [
    { id: 'clip_stand', name: 'Imp / stand', frames: ['asset_BOSSA0'], seconds: .1, loop: true },
    { id: 'clip_walk', name: 'Imp / walk', frames: ['asset_BOSSB0', 'asset_BOSSC0'], seconds: .2, loop: true },
  ];
  project.map.entities.push({ id: 'imp1', name: 'Imp', type: 'enemy', doomType: 3001, x: 0, y: 0, angle: 0, health: 40,
    spriteStates: { stand: 'clip_stand', walk: 'clip_walk' } });
  validateProject(project);
  const state = createRuntime(project);
  const imp = state.entities.find(entity => entity.id === 'imp1');
  const tick = () => stepRuntime(project, state, 1 / 35, new Set());
  tick();
  assert.equal(state.spriteAnimations.get(imp.id)?.name, 'stand', 'the spawn frame stands for ever');
  setActorState(project, imp, 'See');
  for (let i = 0; i < 12; i++) {
    tick();
    assert.equal(state.spriteAnimations.get(imp.id)?.name, 'walk', `tic ${i} keeps the walking clip`);
    assert.ok(imp.spriteAsset, `tic ${i} still draws the monster`);
  }
});

test('a monster leaves behind the item its actor table names', () => {
  // Doom's `DropItem "Clip"` is a table on the actor and the import has always read it, but the
  // runtime never looked at it again: a zombieman died without his clip, a shotgun guy without
  // his shotgun.
  const project = createProject();
  project.events = [];
  project.actors = buildVanillaActors();
  const zombie = project.actors.find(actor => actor.name === 'ZombieMan');
  assert.deepEqual(zombie.drops, [{ item: 'Clip', chance: 256, amount: 5 }],
    'vanilla Doom drops at most five clips from zombiemen in a level');
  project.map.entities.push({ id: 'zombie1', name: 'ZombieMan', type: 'enemy', doomType: 3004, x: 40, y: 64, angle: 0, health: 20 });
  validateProject(project);
  const state = createRuntime(project);
  const monster = state.entities.find(entity => entity.id === 'zombie1');
  hurtActor(project, state, monster, 100, null);
  const dropped = state.entities.filter(entity => String(entity.id).startsWith('drop_'));
  assert.equal(dropped.length, 1, 'one clip for one zombieman');
  assert.equal(dropped[0].name, 'Clip');
  assert.equal(dropped[0].type, 'pickup');
  assert.equal(dropped[0].doomType, 2007, 'the item the pickup rules know by its editor number');
  assert.deepEqual([dropped[0].x, dropped[0].y], [40, 64], 'where the monster fell');
  assert.ok(dropped[0].spawnedFrom, 'a dropped object names the template a save checks it against');
  // A second death of the same monster drops nothing more, and a monster with no table drops nothing.
  hurtActor(project, state, monster, 100, null);
  assert.equal(state.entities.filter(entity => String(entity.id).startsWith('drop_')).length, 1);
  const imp = { id: 'imp1', name: 'DoomImp', type: 'enemy', doomType: 3001, x: 0, y: 0, angle: 0, health: 60 };
  state.entities.push(imp);
  hurtActor(project, state, imp, 100, null);
  assert.equal(state.entities.filter(entity => String(entity.id).startsWith('drop_')).length, 1, 'the imp has no drops');
});

test('a save taken while a dropped item lies on the floor loads again', async () => {
  // Every live object is checked against a template on save, and a dropped pickup built from a
  // monster's own shape would fail that check - a save the player is told worked and cannot load
  // is the worst failure this format has. The drop names its item's template instead.
  const project = createProject();
  project.events = [];
  project.actors = buildVanillaActors();
  installEngineScripts(project, { includeHUD: false });
  installDoomInventoryScripts(project);
  project.map.entities.push({ id: 'zombie1', name: 'ZombieMan', type: 'enemy', doomType: 3004, x: 0, y: 0, angle: 0, health: 20 });
  validateProject(project);
  const state = createRuntime(project);
  state.hasGame = true;
  const identity = await gameSaveIdentity(project);
  const monster = state.entities.find(entity => entity.id === 'zombie1');
  hurtActor(project, state, monster, 100, null);
  const drop = state.entities.find(entity => String(entity.id).startsWith('drop_'));
  assert.ok(drop, 'a clip is on the floor');
  const saved = captureGameSave(project, state, identity);
  const restored = restoreGameSave(project, JSON.parse(JSON.stringify(saved)), identity).runtime;
  const copy = restored.entities.find(entity => entity.id === drop.id);
  assert.ok(copy, 'the dropped item came back');
  assert.equal(copy.doomType, 2007);
  assert.equal(copy.spawnedFrom, drop.spawnedFrom);
});

test('a save taken while monster AI uses a per-tic condition loads again', async () => {
  const project = createProject();
  project.events = [];
  project.actors = buildVanillaActors();
  installEngineScripts(project, { includeHUD: false });
  project.events.find(event => event.enemyActor === 'ZombieMan').conditions.push({ type: 'oncePerTic' });
  const player = project.map.entities.find(entity => entity.type === 'player');
  project.map.entities.push({ id: 'zombie1', name: 'ZombieMan', type: 'enemy', doomType: 3004,
    x: player.x + 48, y: player.y, angle: 180, health: 20 });
  validateProject(project);
  const state = createRuntime(project);
  state.hasGame = true;
  const keys = new Set();
  for (let frame = 0; frame < 200 && !state.ticSeen?.size; frame++) stepRuntime(project, state, 1 / 35, keys);
  assert.ok(state.ticSeen?.size, 'the monster AI ran, so the per-tic memo is in the runtime');
  const identity = await gameSaveIdentity(project);
  const saved = captureGameSave(project, state, identity);
  const restored = restoreGameSave(project, JSON.parse(JSON.stringify(saved)), identity).runtime;
  assert.ok(restored.entities.some(entity => entity.id === 'zombie1'), 'the monster came back');
});

test('a promoted shootable decoration survives a save round trip', async () => {
  const project = createProject();
  project.events = [];
  project.actors = buildVanillaActors();
  project.map.entities.push({ id: 'target', name: 'ExplosiveBarrel', type: 'decoration',
    doomType: 2035, x: 100, y: 0, angle: 0 });
  validateProject(project);
  const state = createRuntime(project);
  state.hasGame = true;
  const target = state.entities.find(item => item.id === 'target');
  assert.equal(target.type, 'enemy');
  hurtActor(project, state, target, 5, state.player);
  const identity = await gameSaveIdentity(project);
  const record = JSON.parse(JSON.stringify(captureGameSave(project, state, identity)));
  const restored = restoreGameSave(project, record, identity).runtime.entities.find(item => item.id === 'target');
  assert.equal(restored.type, 'enemy');
  assert.equal(restored.health, target.health);
});

test('a dropped item can be taken on a level that never places one', () => {
  // Pickup rules are generated from the items a level *places*, so a clip dropped on a level
  // with no clip of its own was there but could not be picked up.
  const project = createProject();
  project.events = [];
  project.actors = buildVanillaActors();
  assert.equal(project.map.entities.some(entity => entity.doomType === 2007), false, 'this level places no clip');
  installEngineScripts(project, { includeHUD: false });
  installDoomInventoryScripts(project);
  const clipRule = project.events.find(event => event.condition?.type === 'entityDoomType' && event.condition.doomType === 2007);
  assert.ok(clipRule, 'the rules cover an item only a monster drops');
  project.map.entities.push({ id: 'zombie1', name: 'ZombieMan', type: 'enemy', doomType: 3004, x: 0, y: 0, angle: 0, health: 20 });
  validateProject(project);
  const state = createRuntime(project);
  state.hasGame = true;
  const monster = state.entities.find(entity => entity.id === 'zombie1');
  hurtActor(project, state, monster, 100, null);
  const drop = state.entities.find(entity => String(entity.id).startsWith('drop_'));
  assert.ok(drop);
  const floor = state.sectors.find(sector => sector.id === drop.sector)?.floorHeight ?? 0;
  Object.assign(drop, { x: state.player.x, y: state.player.y, z: floor, elevation: 0 });
  const before = state.playerStats.bullets;
  for (let tick = 0; tick < 6; tick++) stepRuntime(project, state, 1 / 35, new Set());
  assert.equal(state.entities.some(entity => entity.id === drop.id), false, 'the item was taken');
  assert.ok(state.playerStats.bullets > before, `bullets ${before} -> ${state.playerStats.bullets}`);
});

test('an actor whose spawn frame never ends still explodes when it dies', () => {
  // A barrel's Spawn is one frame with no duration (`BAR1 A -1`): it stands for ever. Its Death
  // is a run of ordinary frames, and the clip for them used to be set by the `goto` that enters
  // no state at all, so the barrel died showing its standing picture.
  const project = createProject();
  project.assets = ['BARA0', 'BEXPA0', 'BEXPB0', 'BEXPC0'].map(spriteAsset);
  project.events = [];
  project.actors = [{
    id: 'actor_barrel', name: 'Barrel', flags: { SHOOTABLE: true }, doomedNum: 2035, health: 20,
    states: { labels: { Spawn: 0, Death: 1 }, frames: [
      { kind: 'frame', sprite: 'BAR', letter: 'A', duration: -1, actions: [], label: 'Spawn' },
      { kind: 'frame', sprite: 'BEXP', letter: 'A', duration: 5, actions: [], label: 'Death' },
      { kind: 'frame', sprite: 'BEXP', letter: 'B', duration: 5, actions: [], label: 'Death' },
      { kind: 'frame', sprite: 'BEXP', letter: 'C', duration: 5, actions: [], label: 'Death' },
      { kind: 'stop', label: 'Death' },
    ] },
  }];
  project.spriteClips = [
    { id: 'clip_stand', name: 'Barrel / stand', frames: ['asset_BARA0'], seconds: .1, loop: true },
    { id: 'clip_death', name: 'Barrel / death', frames: ['asset_BEXPA0', 'asset_BEXPB0', 'asset_BEXPC0'], seconds: .4, loop: false },
  ];
  project.map.entities.push({ id: 'barrel1', name: 'Barrel', type: 'enemy', doomType: 2035, x: 0, y: 0, angle: 0, health: 20,
    spriteStates: { stand: 'clip_stand', death: 'clip_death' } });
  validateProject(project);
  const state = createRuntime(project);
  const barrel = state.entities.find(entity => entity.id === 'barrel1');
  const tick = () => stepRuntime(project, state, 1 / 35, new Set());
  tick();
  assert.equal(state.spriteAnimations.get(barrel.id)?.name, 'stand');
  hurtActor(project, state, barrel, 100, null);
  tick();
  assert.equal(barrel.stateLabel, 'Death');
  assert.equal(state.spriteAnimations.get(barrel.id)?.name, 'death', 'the explosion is what it shows');
});

test('the generated enemy sprite rules are dropped from a project its actors animate', () => {
  // They were written for scripted enemies; with a state machine running they overwrite it, so
  // a project that gained an actor table loses them on the next load. A project without one
  // keeps them, and a rule the creator wrote is left alone whatever it is called.
  const { migrateEnemySpriteRules } = spriteAnimations;
  const project = createProject();
  project.events = [
    { id: 'sprite_rule_0', name: 'Enemy sprite / rest', sheetId: 'engine_enemies', groupId: 'group_enemies',
      enabled: true, once: false, forEachType: 'enemy', condition: { type: 'always' }, conditions: [],
      actions: [{ type: 'setSpriteState', entityId: '$self', state: 'stand', restart: 'no' }] },
    { id: 'sprite_rule_1', name: 'Enemy sprite / pain', sheetId: 'engine_enemies', groupId: 'group_enemies',
      enabled: true, once: false, forEachType: 'enemy', condition: { type: 'always' }, conditions: [],
      actions: [{ type: 'setSpriteState', entityId: '$self', state: 'pain', restart: 'no' }] },
    { id: 'mine', name: 'Enemy sprite / rest', sheetId: 'engine_enemies', groupId: 'group_enemies',
      enabled: true, once: false, forEachType: 'enemy', condition: { type: 'always' }, conditions: [],
      actions: [{ type: 'setSpriteState', entityId: '$self', state: 'stand', restart: 'no' }] },
  ];
  migrateEnemySpriteRules(project);
  assert.deepEqual(project.events.map(event => event.id), ['sprite_rule_0', 'sprite_rule_1', 'mine'],
    'nothing is dropped from a project with no actor table');
  project.actors = [{ id: 'actor_x', name: 'X', states: { frames: [], labels: {} } }];
  migrateEnemySpriteRules(project);
  assert.deepEqual(project.events.map(event => event.id), ['mine'], 'the generated rules go, the authored one stays');
});

test('the drawn gun and its muzzle flash come from the same tic of the same states', () => {
  // Doom's muzzle flash is not part of the gun's animation: `A_FirePistol` calls `A_GunFlash`,
  // which puts a *second* psprite into the weapon's `Flash` state while the gun keeps running
  // its `Fire` state underneath. A weapon whose firing is an event rule only *presents* its
  // states, so the flash has to be started from the shot itself or it never appears.
  const { actors } = importActors({ sources: [{ name: 'w.zs', text: `
class Pistol : Weapon
{
  Default { Weapon.AmmoType "Clip"; Weapon.AmmoUse 1; }
  States {
    Ready: PISG A 1 A_WeaponReady; Loop;
    Fire: PISG A 4; PISG B 6 A_FirePistol; PISG C 4; PISG B 5 A_ReFire; Goto Ready;
    Flash: PISF A 7 A_Light1; Goto LightDone;
    LightDone: SHTG E 0 A_Light0; Stop;
  }
}` }], warnings: [] });
  const project = createProject();
  project.assets = ['PISGA0', 'PISGB0', 'PISGC0', 'PISFA0', 'SHTGE0'].map(spriteAsset);
  project.actors = actors;
  project.events = [];
  const state = createRuntime(project);
  state.inventory.weapons.add('pistol');
  state.inventory.selectedWeapon = 'pistol';
  state.playerStats.bullets = 50;
  beginWeapon(project, state, 'pistol');
  assert.ok(!state.weaponFlashAsset, 'nothing is drawn before the shot');
  state.weaponTriggerHeld = true;
  const shown = [], guns = [];
  for (let tic = 0; tic < 20; tic++) {
    weaponTic(project, state, true);
    shown.push(state.weaponFlashAsset ? String(state.weaponFlashAsset).replace('asset_', '') : '-');
    guns.push(state.weaponAsset ? String(state.weaponAsset).replace('asset_', '') : '-');
  }
  assert.ok(shown.includes('PISFA0'), `the flash is drawn: ${shown.join(' ')}`);
  // The gun is drawn from the same state frames, so the flash is never shown against a picture
  // the weapon is not actually on: every tic with a flash is a tic on a `Fire` frame.
  for (const [index, flash] of shown.entries()) {
    if (flash === '-') continue;
    assert.ok(['PISGB0', 'PISGC0'].includes(guns[index]), `flash on a Fire frame: ${guns[index]} at ${index}`);
  }
  assert.equal(state.weaponLight, 0, 'and the light is turned off when its own state ends');
  assert.equal(state.weaponFlash, null, 'the flash is over');
  assert.equal(state.weaponFlashAsset, null);
});

test('a barrel that finishes exploding leaves the level instead of holding its last frame', () => {
  // Doom's barrel blast ends at S_NULL: the thing is gone. The generated table ended on a
  // sixth frame that holds for ever — a letter the artwork does not even have — so a
  // destroyed barrel stood in the level showing the last picture of its own explosion.
  const barrel = buildVanillaActors().find(actor => actor.name === 'ExplosiveBarrel');
  assert.ok(barrel, 'the classic barrel is in the table');
  const tail = barrel.states.frames.slice(-2);
  assert.deepEqual(tail.map(frame => frame.kind), ['frame', 'null']);
  assert.equal(tail[0].sprite, 'BEXP');
  assert.equal(tail[0].letter, 'E');
  // Run it: the blast plays its frames and the barrel is then removed from the level.
  const project = createProject();
  project.events = [];
  project.actors = [barrel];
  project.map.entities.push({ id: 'barrel1', name: 'ExplosiveBarrel', type: 'enemy', doomType: 2035, x: 0, y: 0, angle: 0, health: 20 });
  validateProject(project);
  const state = createRuntime(project);
  const entity = state.entities.find(item => item.id === 'barrel1');
  const tick = () => stepRuntime(project, state, 1 / 35, new Set());
  tick();
  hurtActor(project, state, entity, 100, null);
  for (let i = 0; i < 24; i++) tick();
  assert.ok(state.entities.includes(entity), 'the explosion is still playing');
  assert.equal(entity.stateLabel, 'Death');
  for (let i = 0; i < 15; i++) tick();
  assert.equal(state.entities.includes(entity), false, 'and the barrel is gone when it ends');
});

test('a project saved with the old held barrel frame is migrated when it is opened', () => {
  // The generated table that held a frame for ever is in every project imported before this
  // fix. Only that exact tail is replaced — a project's own barrel states are its own.
  const { migratePropDeathStates } = actorTables;
  const project = { actors: [
    { name: 'ExplosiveBarrel', states: { frames: [
      { kind: 'frame', sprite: 'BEXP', letter: 'A', duration: 5, label: 'Death' },
      { kind: 'frame', sprite: 'BEXP', letter: 'F', duration: -1, label: 'Death' },
      { kind: 'stop' },
    ] } },
    { name: 'CustomBarrel', states: { frames: [
      { kind: 'frame', sprite: 'BEXP', letter: 'F', duration: -1, label: 'Death' },
      { kind: 'stop' },
    ] } },
  ] };
  migratePropDeathStates(project);
  assert.equal(project.actors[0].states.frames.at(-1).kind, 'null', 'the held frame becomes S_NULL');
  assert.equal(project.actors[0].states.frames.at(-1).label, 'Death');
  // The shape *is* the bug — a frame that holds for ever and names artwork nothing has — so any
  // actor ending that way is fixed, whatever it is called.
  assert.equal(project.actors[1].states.frames.at(-1).kind, 'null');
});

test('a flash state that loops back on itself ends instead of glowing for ever', () => {
  // Zandronum's own pistol declares `Flash: PISF A 7 A_Light1; Goto LightDone;` twice, and an
  // old import of it resolved both gotos to `Goto Flash` — a flash psprite that never leaves its
  // own first frame. A flash that comes back to a picture it already showed has shown all it has.
  const { actors } = importActors({ sources: [{ name: 'w.zs', text: `
class Pistol : Weapon
{
  Default { Weapon.AmmoType "Clip"; Weapon.AmmoUse 1; }
  States {
    Ready: PISG A 1 A_WeaponReady; Loop;
    Fire: PISG A 4; PISG B 6 A_FirePistol; PISG C 4; Goto Ready;
    Flash: PISF A 7 A_Light1; Goto Flash;
  }
}` }], warnings: [] });
  const project = createProject();
  project.assets = ['PISGA0', 'PISGB0', 'PISGC0', 'PISFA0'].map(spriteAsset);
  project.actors = actors;
  project.events = [];
  const state = createRuntime(project);
  state.inventory.weapons.add('pistol');
  state.inventory.selectedWeapon = 'pistol';
  state.playerStats.bullets = 20;
  beginWeapon(project, state, 'pistol');
  state.weaponTriggerHeld = true;
  for (let tic = 0; tic < 30; tic++) weaponTic(project, state, true);
  assert.equal(state.weaponFlash, null, 'the looping flash gives up rather than holding');
  assert.equal(state.weaponLight, 0, 'and the light it threw is put out');
});

test('a barrel whose blast ends on an invisible frame leaves the level, and a frame with no art draws nothing', () => {
  // GZDoom's own barrel explodes on `BEXP A`–`E`, then waits out its respawn clock on `TNT1`
  // — a sprite that is deliberately never drawn — calling `A_BarrelDestroy`, which removes it
  // when respawning barrels are off. Holding the last picture instead left a spent barrel
  // standing on the final frame of its own explosion.
  const project = createProject();
  project.assets = ['BARA0', 'BEXPA0', 'BEXPB0'].map(spriteAsset);
  project.events = [];
  project.actors = [{
    id: 'actor_barrel', name: 'Barrel', flags: { SHOOTABLE: true }, doomedNum: 2035, health: 20,
    states: { labels: { Spawn: 0, Death: 2 }, frames: [
      { kind: 'frame', sprite: 'BAR', letter: 'A', duration: -1, actions: [], label: 'Spawn' },
      { kind: 'stop', label: 'Spawn' },
      { kind: 'frame', sprite: 'BEXP', letter: 'A', duration: 2, actions: [], label: 'Death' },
      { kind: 'frame', sprite: 'BEXP', letter: 'B', duration: 2, actions: [], label: 'Death' },
      { kind: 'frame', sprite: 'TNT1', letter: 'A', duration: 5,
        actions: [{ name: 'A_BarrelDestroy', args: [], named: {} }], label: 'Death' },
      { kind: 'wait', label: 'Death' },
    ] },
  }];
  project.map.entities.push({ id: 'barrel1', name: 'Barrel', type: 'enemy', doomType: 2035, x: 0, y: 0, angle: 0, health: 20,
    spriteStates: { stand: 'clip_stand', death: 'clip_death' } });
  project.spriteClips = [
    { id: 'clip_stand', name: 'Barrel / stand', frames: ['asset_BARA0'], seconds: .1, loop: true },
    { id: 'clip_death', name: 'Barrel / death', frames: ['asset_BEXPA0', 'asset_BEXPB0'], seconds: .1, loop: false },
  ];
  validateProject(project);
  const state = createRuntime(project);
  const barrel = state.entities.find(entity => entity.id === 'barrel1');
  const tick = () => stepRuntime(project, state, 1 / 35, new Set());
  tick();
  assert.ok(barrel.spriteAsset, 'the standing barrel has a picture');
  hurtActor(project, state, barrel, 100, null);
  tick();
  assert.ok(state.entities.includes(barrel), 'the explosion is still playing');
  assert.ok(String(barrel.spriteAsset).includes('BEXP'), `and it is drawing explosion frames (${barrel.spriteAsset})`);
  for (let i = 0; i < 3; i++) tick();
  assert.equal(state.entities.includes(barrel), false, 'the invisible frame destroys it, as A_BarrelDestroy does');
});

test('the Spectre is a ghost because its class says so, and its artwork is the Demon\'s', () => {
  // Doom draws the Spectre through COLORMAP 32: same SARG frames as the Demon, different look.
  // Nothing in the picture says so, which is why an imported Spectre used to come back solid.
  const look = actorTables.actorSpriteLook({ name: 'Spectre', flags: { SHADOW: true, MONSTER: true }, alpha: 0.5, renderStyle: 'OptFuzzy' });
  assert.equal(look.blend, 'fuzz');
  assert.equal(look.alpha, 0.5);

  const demon = actorTables.actorSpriteLook({ name: 'Demon', flags: { MONSTER: true }, alpha: 1, renderStyle: 'Normal' });
  assert.deepEqual(demon, { blend: 'opaque', alpha: 1, key: 'opaque' });

  // A stealth monster is the same trick without the flag being called SHADOW. Its class says
  // `RenderStyle Translucent` and `Alpha 0` after an import, where zero means "not said" rather
  // than "invisible": a stealth monster you cannot see is not stealthy, it is broken.
  assert.equal(actorTables.actorSpriteLook({ flags: { STEALTH: true }, alpha: 0, renderStyle: 'Translucent' }).alpha, 0.5);
  assert.equal(actorTables.actorSpriteLook({ flags: { STEALTH: true } }).blend, 'fuzz');
  // RenderStyle is how a DECORATE class asks by name, with or without MF_SHADOW.
  assert.equal(actorTables.actorSpriteLook({ flags: {}, renderStyle: 'Fuzzy' }).blend, 'fuzz');
  assert.equal(actorTables.actorSpriteLook({ flags: {}, renderStyle: 'OptTranslucent', alpha: 0.35 }).blend, 'blend');
  assert.equal(actorTables.actorSpriteLook({ flags: {}, alpha: 0.25 }).alpha, 0.25);
  assert.equal(actorTables.actorSpriteLook({ flags: {}, renderStyle: 'Add' }).blend, 'add');
  assert.equal(actorTables.actorSpriteLook(null).blend, 'opaque');
});

test('both viewports ask the actor table before they draw a sprite', () => {
  // The game view and the editor's 3D view build their own materials; a ghost that is only a
  // ghost in one of them is still a solid rectangle in the other.
  const game = readFileSync(new URL('../public/render.js', import.meta.url), 'utf8');
  const editor = readFileSync(new URL('../public/scene-3d-view.js', import.meta.url), 'utf8');
  assert.match(game, /actorSpriteLook\(actorFor\(entity\)\)/);
  // The game draws a ghost the way Doom does — a stipple of full-brightness pixels — so its
  // material stays opaque and the dropped pixels come from the opacity node. The editor's 3D view
  // previews the same look as a flat half-alpha: it is a construction view, not a screenshot.
  assert.match(game, /material\.opacityNode = fuzzStipple\(look\.alpha\)/);
  assert.match(game, /opacity: fuzz \? 1 : look\.alpha/);
  assert.match(editor, /actorSpriteLook\(actorLookup \? actorForThing\(/);
  assert.match(editor, /opacity: look\.alpha/);
  // The editor's view is only told about actors if the editor passes them on.
  const objectEditor = readFileSync(new URL('../public/scene-object-editor.js', import.meta.url), 'utf8');
  assert.match(objectEditor, /callbacks\.actors\?\.\(\)/);
});
