// Round-four regressions: engine-wide bugs found and fixed in the fourth hunt.
//
// Each case is the smallest fixture that reaches the public path the bug lived on, and each failed
// against the code before the fix. The ACS and actor-spawning regressions that need a whole module
// or a real collision world live in `acs.test.js`, `acs-source.test.js` and the physics suite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { parseZScript } from '../shared/zscript.js';
import { importActors } from '../shared/actors.js';
import { propScriptRules } from '../shared/enemy-script.js';
import { parseIdTechMap, idTechContent, quakeTexdefBasis } from '../shared/idtech-map.js';
import { normalizeSkybox, skyboxSignature } from '../shared/skybox.js';
import { gameView } from '../shared/game-view.js';
import { hudViewport } from '../shared/hud.js';
import { undoDepthFor } from '../shared/undo-depth.js';
import { applyThreeDFloors } from '../shared/three-d-floors.js';
import { canSeeTarget, floorAt, geometryDistance, moveEnemy } from '../shared/combat.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { GRAVITY_MS2, PHYSICS_SCALE } from '../shared/physics.js';
import { upgradePickupReach } from '../shared/doom-hud.js';
import { executeSpecial } from '../shared/line-specials.js';
import { defaultSkybox } from '../shared/skybox.js';
import { applyTool } from '../server/tools.js';

const action = (name, args = []) => ({ name, args, named: {} });
const frame = (actions, label) => ({ kind: 'frame', sprite: 'TROO', letter: 'A', duration: 1, bright: false, actions, label });

test('a ZScript Default entry parses its comma-separated values, and keeps a list written twice', () => {
  const source = ['class Mummy : Actor {', '  Default {', '    Health 400;',
    '    DropItem "GoldWandAmmo", 84, 3;', '    DropItem "ArtiEgg", 51, 0;',
    '    DamageFactor "Fire", 1.5;', '    DamageFactor "Ice", 0.5;', '  }', '}'].join('\n');
  const [actor] = parseZScript(source).actors;
  // The comma used to be a token of its own, so the chance was Number(',') — NaN — and no drop ever
  // happened; the second `DropItem` line overwrote the first.
  assert.deepEqual(actor.properties.DropItem, [['GoldWandAmmo', 84, 3], ['ArtiEgg', 51, 0]]);
  assert.deepEqual(actor.properties.DamageFactor, [['Fire', 1.5], ['Ice', 0.5]]);

  const records = importActors({ sources: [{ text: source, name: 'test.zs', language: 'zscript' }] });
  const mummy = records.actors.find(entry => entry.name === 'Mummy');
  assert.deepEqual(mummy.drops, [{ item: 'GoldWandAmmo', chance: 84, amount: 3 },
    { item: 'ArtiEgg', chance: 51, amount: 0 }], 'both items are in the table with real chances');
  assert.equal(mummy.damageFactors.fire, 1.5);
  assert.equal(mummy.damageFactors.ice, 0.5, 'and every damage factor survived');
});

test('DECORATE keeps two DropItem lines as well, and its commas are already gone', () => {
  const source = ['actor Mummy 3001', '{', '  Health 400', '  DropItem "GoldWandAmmo", 84, 3',
    '  DropItem "ArtiEgg", 51, 0', '  States', '  {', '  Spawn:', '    TROO A 1', '    Loop', '  }', '}'].join('\n');
  const records = importActors({ sources: [{ text: source, name: 'DECORATE', language: 'decorate' }] });
  const mummy = records.actors.find(entry => entry.name === 'Mummy');
  assert.deepEqual(mummy.drops, [{ item: 'GoldWandAmmo', chance: 84, amount: 3 },
    { item: 'ArtiEgg', chance: 51, amount: 0 }]);
});

test('a translated prop explodes with the numbers its class authored', () => {
  const actor = (name, args) => ({ id: `actor_${name}`, name, flags: { SHOOTABLE: true },
    states: { frames: [frame([], 'Spawn'), frame([], 'Death'), frame([action('A_Explode', args)], 'Death'),
      { kind: 'stop', label: 'Death' }], labels: { Spawn: 0, Death: 1 } } });
  const events = propScriptRules({ actors: [actor('Barrel', []), actor('DegninOre', [192, 192])] },
    { sheetId: 'sheet' }).events;
  const blast = name => events.find(event => event.name === `${name}: explodes`).actions.at(-1);
  assert.deepEqual({ damage: blast('Barrel').damage, radius: blast('Barrel').radius }, { damage: 128, radius: 128 },
    'no arguments means A_Explode\'s own defaults');
  assert.deepEqual({ damage: blast('DegninOre').damage, radius: blast('DegninOre').radius }, { damage: 192, radius: 192 },
    'and the authored arguments are read instead of a hardcoded barrel');
});

test('a Quake texdef is measured in Quake\'s texture frame, not the editor\'s brush frame', () => {
  const uv = (basis, point) => [
    basis.u[0] * point[0] + basis.u[1] * point[1] + basis.u[2] * point[2] + basis.u[3],
    basis.v[0] * point[0] + basis.v[1] * point[1] + basis.v[2] * point[2] + basis.v[3]];
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
  // A floor: `s` along +X, `t` along -Y (WinQuake's `baseaxis` row for +Z).
  const floor = quakeTexdefBasis([0, 0, 0, 1, 1], [0, 0, 1]);
  const [s, t] = uv(floor, [32, 32, 0]);
  close(s, 0.5); close(t, -0.5);
  // A wall facing +X: `s` along +Y, `t` along -Z.
  const wall = quakeTexdefBasis([0, 0, 0, 1, 1], [1, 0, 0]);
  close(uv(wall, [0, 32, -16])[0], 0.5);
  close(uv(wall, [0, 32, -16])[1], 0.25);
  // Shifts are texels, scales divide, and a rotation turns the axis pair.
  close(uv(quakeTexdefBasis([16, -8, 0, 1, 1], [0, 0, 1]), [0, 0, 0])[0], 0.25);
  close(uv(quakeTexdefBasis([0, 0, 90, 1, 1], [0, 0, 1]), [64, 0, 0])[1], 1);
  close(uv(quakeTexdefBasis([0, 0, 0, 2, 4], [0, 0, 1]), [64, 64, 0])[0], 0.5);
});

test('a Valve 220 face draws from its bracket axes instead of the lossy trailing numbers', () => {
  const text = ['{', '"classname" "worldspawn"', '{',
    '( 0 0 0 ) ( 64 0 0 ) ( 64 64 0 ) floor1 [ 0.7071 0.7071 0 0 ] [ -0.7071 0.7071 0 0 ] 0 1 1',
    '( 0 0 0 ) ( 0 0 64 ) ( 0 64 0 ) wall1 [ 0.7071 0.7071 0 0 ] [ -0.7071 0.7071 0 0 ] 0 1 1',
    '}', '}'].join('\n');
  const parsed = parseIdTechMap(text);
  const face = parsed.entities[0].brushes[0].faces[0];
  assert.deepEqual(face.axes.u, [0.7071, 0.7071, 0, 0], 'the axes are still reported as written');
  assert.equal(parsed.format, 'valve');
  // The basis is the same projection in repeats per unit, which is what actually draws.
  assert.ok(Math.abs(face.uvBasis.u[0] - 0.7071 / 64) < 1e-9);
  assert.ok(Math.abs(face.uvBasis.v[0] + 0.7071 / 64) < 1e-9);
});

test('a Quake 3 light entity\'s colour is a colour, not a brightness of one', () => {
  const content = (text) => idTechContent(parseIdTechMap(text));
  const light = properties => ['{', '"classname" "light"', '"origin" "0 0 64"', properties, '}'].join('\n');
  const quake3 = content(light('"light" "1 0.5 0"')).entities.find(entity => entity.type === 'light');
  assert.deepEqual({ color: quake3.light.color, intensity: quake3.light.intensity }, { color: '#ff8000', intensity: 1 });
  const quake2 = content(light('"light" "300"\n"_color" "1 0.5 0"')).entities.find(entity => entity.type === 'light');
  assert.deepEqual({ color: quake2.light.color, intensity: quake2.light.intensity }, { color: '#ff8000', intensity: 1 });
});

test('a sky layer\'s drift is part of the rebuild signature, or the control does nothing', () => {
  const sky = normalizeSkybox({ layers: [{ id: 'a', assetId: 'sky_a', spin: { azimuth: 0, elevation: 0 } }] });
  const drifted = normalizeSkybox({ layers: [{ id: 'a', assetId: 'sky_a', spin: { azimuth: 2, elevation: 0 } }] });
  assert.notEqual(skyboxSignature(sky), skyboxSignature(drifted),
    'the drift is baked into the shader graph as a constant, so changing it is a rebuild');
});

test('the reserved game-view band is the status bar\'s drawn height in integer mode', () => {
  const hud = { width: 320, height: 200, reserveBottom: 32, elements: [] };
  for (const [width, height] of [[1366, 768], [1600, 900], [1920, 1080]]) {
    const integer = { ...hud, scaleMode: 'integer' };
    const view = gameView(integer, { viewSize: 10 }, width, height);
    const viewport = hudViewport(integer, width, height);
    // The bar is drawn at the HUD's own (floored) scale, so the band must use the same number.
    assert.equal(view.inset, Math.round(32 * viewport.sy), `${width}x${height}`);
    assert.equal(Math.floor(32 * viewport.sy), viewport.sy * 32, 'and the bar height is a whole number of pixels');
  }
});

test('a single-map project keeps the full undo history in its scene editor', () => {
  const project = createProject();
  assert.equal(project.game, undefined);
  // `editScene` asks for a deep-game snapshot; with no game there is nothing deep to copy, so the
  // six-step campaign cap must not apply.
  assert.ok(undoDepthFor(project) > 6);
  validateProject(project);
});

test('the native chase stands a monster on the terrain it walked onto, not the sector floor', () => {
  // The `doomChase` mover (what every imported monster uses) wrote the *sector's* floor as the
  // destination height, so a monster that stepped onto a hill sank under it and froze there.
  // `floorAt` is the answer both movers must use; the non-chase path already did.
  const project = createProject();
  project.events = [];
  validateProject(project);
  const state = createRuntime(project);
  const surface = { heightAt: (x, y) => Math.max(0, Math.min(64, y / 3)), maxHeight: 64, count: 1 };
  state.terrainSurface = surface;
  const imp = { id: 'imp', type: 'enemy', name: 'DoomImp', x: 20, y: 20, angle: 0, health: 60, radius: 16, height: 56 };
  state.entities.push(imp);
  imp.z = floorAt(state, imp);
  const start = imp.z;
  for (let step = 0; step < 4; step++) moveEnemy(state, imp, 20, 0.5, { x: 20, y: 400 }, { doomChase: true });
  assert.ok(imp.y > 40, `it walked (y=${imp.y})`);
  assert.ok(imp.z > start, `and it stands on the surface it climbed (z=${imp.z}, start ${start})`);
  assert.equal(imp.z, floorAt(state, { x: imp.x, y: imp.y }), 'exactly on the ground at its own position');
});

test('a solid 3D floor stops a shot and a line of sight, not only a body', () => {
  const project = createProject();
  project.events = [];
  project.map.sectors[0].ceilingHeight = 512;
  // A control sector on the line's own side, and a platform drawn from it onto the room (tag 1).
  project.map.sectors[0].tag = 1;
  project.map.sectors.push({ id: 'control', floorHeight: 64, ceilingHeight: 96, light: 160, sky: false });
  project.map.walls.push({ id: 'platform', a: 'v1', b: 'v2', color: '#888888', height: 512, solid: false,
    special: 160, args: [1, 1, 0, 255, 0], right: { sectorId: 'control', offsetX: 0, offsetY: 0 } });
  applyThreeDFloors(project.map);
  validateProject(project);
  const state = createRuntime(project);
  const player = state.entities.find(entity => entity.type === 'player');
  // Down from above the platform: it stops at its top face. Up from below: at its bottom face.
  assert.equal(geometryDistance(state, { x: player.x, y: player.y, z: 144 }, { x: 0, y: 0, z: -1 }, 200), 48);
  assert.equal(geometryDistance(state, { x: player.x, y: player.y, z: 40 }, { x: 0, y: 0, z: 1 }, 200), 24);
  // And a monster underneath cannot see someone standing on it.
  const shooter = { id: 'imp', type: 'enemy', name: 'DoomImp', x: player.x, y: player.y + 100, angle: 180,
    health: 60, radius: 16, height: 56, z: 0 };
  state.entities.push(shooter);
  assert.equal(canSeeTarget(state, shooter, { x: player.x, y: player.y, z: 96, height: 56 }), false);
});

test('a dynamic body falls at Doom\'s gravity, and a bullet shoves what it hits', () => {
  // The collision world ran at 9.81 m/s² — half Doom's — so a crate fell the square root of two
  // times as slowly as the same object does in Doom while the player fell at the right rate.
  const project = createProject();
  project.events = [];
  validateProject(project);
  const state = createRuntime(project);
  const fallFrom = 184, seconds = Math.sqrt(2 * fallFrom / (35 * 35));
  assert.ok(seconds > .5 && seconds < .6, `Doom drops 184 units in ${seconds.toFixed(3)} s`);
  assert.ok(Math.abs(GRAVITY_MS2 - (35 * 35) / PHYSICS_SCALE) < 1e-9, 'the world runs at Doom gravity');

  // A hitscan hit used to move nothing: no thrust direction was passed, so kickback was skipped.
  project.events.push({ id: 'shoot', name: 'shoot', enabled: true, once: false, conditions: [],
    condition: { type: 'keyPressed', key: 'Mouse0' },
    actions: [{ type: 'hitscan', damage: 15, diceSides: 1, pellets: 1, range: 1024, spread: 0 }] });
  project.map.entities.push({ id: 'zombie', type: 'enemy', name: 'Zombieman', x: 20, y: 0, angle: 180,
    health: 40, radius: 16, height: 56 });
  validateProject(project);
  const shooting = createRuntime(project);
  shooting.player.angle = 0;
  stepRuntime(project, shooting, 1 / 35, new Set(['Mouse0']), new Set(['Mouse0']));
  const zombie = shooting.entities.find(entity => entity.id === 'zombie');
  assert.equal(zombie.health, 25, 'the shot landed');
  assert.ok(Math.abs(zombie.vx || 0) > 1, `and shoved it (vx=${zombie.vx})`);
});

test('a pickup rule written before reachOverSteps existed can still be opened', () => {
  // The validator requires every declared field, and the upgrade that supplies `reachOverSteps`
  // only rewrote the untouched generated box — so a hand-tuned or primary-slot condition made the
  // whole project unopenable, and a studio that opened it at start-up never started.
  const project = createProject();
  project.events = [
    { id: 'generated', name: 'generated', enabled: true, once: false, conditions: [],
      condition: { type: 'onStart' }, actions: [] },
    { id: 'tuned', name: 'tuned', enabled: true, once: false, conditions: [],
      condition: { type: 'playerReachesEntity', entityId: 'pickup', distance: 36, height: 100, below: 8 }, actions: [] },
    { id: 'primary', name: 'primary', enabled: true, once: false, conditions: [],
      condition: { type: 'playerReachesEntity', entityId: 'pickup', distance: 36, height: 56, below: 8 }, actions: [] },
  ];
  assert.throws(() => validateProject(project), /reachOverSteps/);
  upgradePickupReach(project);
  validateProject(project);
  assert.equal(project.events[1].condition.height, 100, 'a height the author tuned is kept');
  assert.equal(project.events[1].condition.reachOverSteps, 'yes');
  assert.equal(project.events[2].condition.height, 112, 'the untouched generated box is widened');
});

test('a pick of a type the level has none of does not run the rule', () => {
  // `pickAll` answered "yes, picked" even when it picked nothing, so a rule and its sub-events ran
  // with an empty selection while everything they picked silently did nothing — the opposite of
  // what the picking section of the docs promises and what every other pick does.
  const project = createProject();
  const rule = type => [
    { id: 'r', name: 'r', enabled: true, once: false, conditions: [], condition: { type: 'onStart' }, actions: [] },
    { id: 'sub', name: 'sub', enabled: true, once: false, parentId: 'r', conditions: [],
      condition: { type: 'pickAll', objectType: type }, actions: [{ type: 'setVariable', variable: 'hits', value: 5 }] },
  ];
  project.variables = { hits: 0 };
  project.events = rule('light');
  const state = createRuntime(project);
  stepRuntime(project, state, 1 / 35, new Set(), new Set());
  assert.equal(state.variables.hits, 0, 'no light in the level, so no pick and no actions');
  // The level's own pickup is a real instance, so the same rule does run.
  project.events = rule('pickup');
  project.variables.hits = 0;
  const second = createRuntime(project);
  stepRuntime(project, second, 1 / 35, new Set(), new Set());
  assert.equal(second.variables.hits, 5);
});

test('"set who it hunts: Nobody" is a value the validator accepts', () => {
  // The catalogue offers `$none` ("Nobody") and the runtime clears the target for it, but the
  // generic object-reference field check looked the value up as an entity id and refused it with a
  // message that named no field — so the action could not be written at all.
  const project = createProject();
  project.map.entities.push({ id: 'guard', type: 'enemy', name: 'Guard', x: 40, y: 40, angle: 0, health: 20, radius: 16, height: 56 });
  project.events = [{ id: 'r', name: 'r', enabled: true, once: false, conditions: [], ownerId: 'guard',
    condition: { type: 'onStart' }, actions: [{ type: 'setEnemyTarget', entityId: '$self', target: '$none' }] }];
  validateProject(project);
  const state = createRuntime(project);
  const guard = state.entities.find(entity => entity.id === 'guard');
  guard.targetId = 'player';
  stepRuntime(project, state, 1 / 35, new Set(), new Set());
  assert.equal(guard.targetId, undefined, 'and the runtime really forgets the target');
});

test('free-text command fields take the names the studio itself writes', () => {
  // `text` fields fell through to the identifier rule, so a sky preset called "Sunset Over Mars"
  // and a save file called "checkpoint.1" — both spellings the panels and `save-files.js` produce —
  // were refused by the event validator.
  const project = createProject();
  project.skyPresets = [{ id: 'sunset_over_mars', name: 'Sunset Over Mars', skybox: { ...defaultSkybox() } }];
  project.events = [{ id: 'r', name: 'r', enabled: true, once: false, conditions: [],
    condition: { type: 'onStart' }, actions: [{ type: 'setSkyPreset', preset: 'Sunset Over Mars' },
      { type: 'saveVariables', file: 'checkpoint.1' }] }];
  validateProject(project);
  // And what really cannot work is still refused: a control character in a name.
  project.events[0].actions[0].preset = 'Sunset\u0007';
  assert.throws(() => validateProject(project), /control characters/);
});

test('validation refuses a light command on an object that has no light', () => {
  // The runtime throws for it, and a throw inside a rule stops the whole level a frame after the
  // rule first ran; the picker offers every object, so a mis-click has to be refused up front.
  const project = createProject();
  project.map.entities.push({ id: 'rock', type: 'decoration', name: 'Rock', x: 40, y: 40, angle: 0 });
  project.events = [{ id: 'r', name: 'r', enabled: true, once: false, conditions: [],
    condition: { type: 'onStart' }, actions: [{ type: 'setLight', entityId: 'rock', intensity: 2 }] }];
  assert.throws(() => validateProject(project), /needs a light object/);
  project.map.entities.at(-1).light = { intensity: 1, radius: 64, color: '#ffffff' };
  validateProject(project);
});

test('validation refuses a camera following an object the level does not have', () => {
  const project = createProject();
  project.events = [{ id: 'r', name: 'r', enabled: true, once: false, conditions: [],
    condition: { type: 'onStart' }, actions: [{ type: 'followCamera', camera: '$active', target: 'Rocky', copyAngle: 'no' }] }];
  assert.throws(() => validateProject(project), /no object called Rocky/);
  project.map.entities.push({ id: 'rocky', type: 'decoration', name: 'Rocky', x: 40, y: 40, angle: 0 });
  validateProject(project);
});

test('a door, a lift and a teleport make their noise where they are', () => {
  // Every sector mover and every switch passed no position, and an event with no position is
  // played at full volume with no panning: a door closing across the map was as loud as one at the
  // player's shoulder, and the stereo image had no idea where it was.
  const project = createProject();
  const wall = { ...project.map.walls[0], special: 11, specialFormat: 'zdoom', args: [1, 16, 0, 0, 0] };
  project.map.walls[0] = wall;
  for (const sector of project.map.sectors) sector.tag = 1;
  validateProject(project);
  const state = createRuntime(project);
  executeSpecial(project, state, 11, [1, 16, 0, 0, 0], { line: wall, format: 'zdoom' });
  const door = state.sounds.find(sound => sound.name === 'DSDOROPN');
  assert.ok(door, 'the door opened');
  assert.equal(typeof door.x, 'number', 'and its sound carries a place');
  assert.equal(typeof door.y, 'number');
});

test('a rule can remove a missile it is iterating', () => {
  // `removeEntity` looked the target up in the level's entity list only, and a missile is not in
  // it, so "for each (projectile) remove $self" — the rule the editor itself offers — was a silent
  // no-op: the missile kept flying and no other command can despawn one.
  const project = createProject();
  project.events = [{ id: 'r', name: 'r', enabled: true, once: false, conditions: [], forEachType: 'projectile',
    condition: { type: 'always' }, actions: [{ type: 'removeEntity', entityId: '$self' }] }];
  validateProject(project);
  const state = createRuntime(project);
  const missile = (id, y) => ({ id, ownerId: 'player', x: 0, y, z: 32, dx: 1, dy: 0, dz: 0, speed: 700, age: 0 });
  state.projectiles.push(missile('missile_1', 0), missile('missile_2', 40));
  stepRuntime(project, state, 1 / 35, new Set(), new Set());
  // An unremoved missile keeps flying (it survives for eight seconds), so an empty list is the
  // action having reached the missiles rather than them expiring on their own.
  assert.equal(state.projectiles.length, 0, 'both missiles went, and none was left flying');
});

test('the actor-reset tool refuses rather than deleting every monster in the level', () => {
  // The tool promised "restore the actor table to what the import produced" and did it by
  // `delete project.actors`. The imported table is not kept anywhere, so the reset removed it: every
  // monster, weapon and projectile lost its state machine, sounds and AI, and nothing warned because
  // the unknown-actor check is skipped for a project with no actor table.
  const project = createProject();
  project.actors = [{ id: 'actor_guard', name: 'Guard', health: 20, flags: { MONSTER: true },
    states: { frames: [{ kind: 'frame', sprite: 'TROO', letter: 'A', duration: 1, actions: [], label: 'Spawn' }], labels: { Spawn: 0 } } }];
  assert.throws(() => applyTool(project, 'actor_reset', {}), /Re-import the WAD/);
  const unchanged = applyTool(project, 'actor_list', {});
  assert.equal(unchanged.report.actors.length, 1, 'and the table is still there');
});
