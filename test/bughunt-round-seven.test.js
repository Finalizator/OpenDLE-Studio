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
