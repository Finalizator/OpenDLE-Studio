import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { installFlashlight, removeFlashlight, FLASHLIGHT_SHEET, FLASHLIGHT_LIGHT, FLASHLIGHT_VARIABLE } from '../scriptlets/flashlight.js';
import { FLASHLIGHT_ID, FLASHLIGHT_KEY, FLASHLIGHT_OFFSET, FLASHLIGHT_PROFILE, createFlashlightState, flashlightBeam,
  flashlightConfig } from '../shared/flashlight.js';
import { selectLights } from '../shared/dynamic-lights.js';
import { assembleGameLevels, levelData, selectGameLevel } from '../shared/game-levels.js';
import { EYE_HEIGHT } from '../shared/gravity.js';
import { captureGameSave, restoreGameSave } from '../shared/save-game.js';

/** A project with the scriptlet installed, validated, and its runtime stepped like the game steps it. */
function scene(t, { project = createProject() } = {}) {
  project.events = [];
  installFlashlight(project);
  validateProject(project);
  const state = createRuntime(project);
  const tick = (count = 1, { keys = new Set(), pressed = new Set() } = {}) => {
    for (let index = 0; index < count; index++) stepRuntime(project, state, 1 / 60, keys, index === 0 ? pressed : new Set());
  };
  return { project, state, tick };
}

test('the scriptlet gives the game a flashlight instead of a lamp in one map', () => {
  const project = createProject();
  project.events = [];
  installFlashlight(project);
  validateProject(project);
  // The setting is the game's, and so is the sheet: the install puts the scripts in a sheet marked
  // to run on every level, and no lamp thing in the map — a lamp here is exactly what stopped
  // working on the next map.
  assert.equal(project.flashlight.enabled, true);
  assert.equal(project.flashlight.key, FLASHLIGHT_KEY);
  assert.deepEqual(project.flashlight.light, { ...FLASHLIGHT_PROFILE, attenuation: { ...FLASHLIGHT_PROFILE.attenuation } });
  assert.equal(project.map.entities.some(entity => entity.type === 'light'), false, 'no lamp in the map');
  assert.equal(project.map.entities.some(entity => entity.id.startsWith(FLASHLIGHT_LIGHT)), false);
  assert.equal(project.variables?.[FLASHLIGHT_VARIABLE], undefined, 'no toggle variable to get out of step with the engine');
  const sheet = project.eventSheets.find(item => item.name === FLASHLIGHT_SHEET);
  assert.ok(sheet);
  assert.equal(sheet.scope, 'game', 'the scripts run on every level, not only this one');
  // The scripts are the feature: a hint, the beam's own numbers, and the key that switches it.
  assert.deepEqual(project.events.filter(event => event.sheetId === sheet.id).map(event => event.name),
    ['flashlight_hint', 'flashlight_beam', 'flashlight_toggle']);
  const beamRule = project.events.find(event => event.name === 'flashlight_beam');
  assert.deepEqual(beamRule.actions[0], { type: 'flashlightSet', color: FLASHLIGHT_PROFILE.color,
    intensity: FLASHLIGHT_PROFILE.intensity, radius: FLASHLIGHT_PROFILE.radius, cone: FLASHLIGHT_PROFILE.cone,
    shadows: 'yes' });
  const toggleRule = project.events.find(event => event.name === 'flashlight_toggle');
  assert.equal(toggleRule.condition.key, FLASHLIGHT_KEY);
  assert.deepEqual(toggleRule.actions, [{ type: 'flashlightToggle' }]);
  // A script that names a map object could not run on the next level, and validation says so.
  validateProject(project);
  // Reinstalling is idempotent.
  installFlashlight(project);
  validateProject(project);
  assert.equal(project.events.filter(event => event.sheetId === sheet.id).length, 3);
  assert.equal(removeFlashlight(project), true);
  assert.equal(project.flashlight, undefined);
  assert.equal(project.eventSheets.some(item => item.name === FLASHLIGHT_SHEET), false);
});

test('installing over the old lamp-and-rules version retires it and keeps the author\'s tuning', () => {
  // Exactly what the previous release left in a project: an ordinary light thing called Flashlight,
  // three rules that drove it, and the variable the toggle wrote.
  const project = createProject();
  project.map.entities.push({ id: FLASHLIGHT_LIGHT, name: 'Flashlight', type: 'light', x: 0, y: 0, angle: 0,
    light: { color: '#ffcc88', intensity: 0, radius: 500, cone: 20, height: 0, attenuation: { constant: 1, linear: 0, quadratic: .2 } } });
  project.variables = { ...(project.variables || {}), [FLASHLIGHT_VARIABLE]: 0 };
  project.eventSheets = [{ id: 'engine_flashlight_sheet', name: FLASHLIGHT_SHEET, section: 'engine', enabled: true,
    phase: 'afterPhysics', scriptletId: 'flashlight' }];
  project.events = [{ id: 'engine_flashlight_toggle', name: 'flashlight_toggle', sheetId: 'engine_flashlight_sheet',
    enabled: true, once: false, condition: { type: 'keyPressed', key: 'KeyF' }, conditions: [],
    actions: [{ type: 'setVariable', variable: FLASHLIGHT_VARIABLE, value: { expr: 'global("flashlight") > 0 ? 0 : 1' } }] }];
  installFlashlight(project);
  validateProject(project);
  assert.equal(project.map.entities.some(entity => entity.id === FLASHLIGHT_LIGHT), false, 'the lamp thing is gone');
  assert.equal(project.variables[FLASHLIGHT_VARIABLE], undefined);
  // The old toggle wrote a project variable; the script that replaces it switches the engine beam.
  assert.equal(project.events.some(event => (event.actions || []).some(action => action.type === 'setVariable')), false,
    'the old rules are gone');
  assert.deepEqual(project.events.find(event => event.name === 'flashlight_toggle').actions, [{ type: 'flashlightToggle' }]);
  // What the author had tuned is the profile that survives: the move into the engine must not quietly
  // reset the beam they chose back to the shipped numbers.
  assert.equal(project.flashlight.light.radius, 500);
  assert.equal(project.flashlight.light.cone, 20);
  assert.equal(project.flashlight.light.color, '#ffcc88');
  assert.equal(project.flashlight.light.intensity, FLASHLIGHT_PROFILE.intensity, 'a lamp that was off is not a beam set to zero');
  assert.equal(Object.hasOwn(project.flashlight.light, 'height'), false, 'a carried beam has no ceiling offset');
});

test('a switched-off rule does not take the key, and a save cannot leave it with nobody', () => {
  const project = createProject();
  project.events = [];
  project.assets = [];
  const sheetId = installFlashlight(project);
  const toggle = project.events.find(event => event.name === 'flashlight_toggle');
  // A rule in a disabled group does not run (`stepRuntime` skips the group). Holding the key for it
  // left the engine's own toggle out and no rule to replace it: the torch had no key at all.
  project.eventGroups = [...(project.eventGroups || []), { id: 'group_off', sheetId, name: 'Off', enabled: false }];
  toggle.groupId = 'group_off';
  assert.equal(createRuntime(project).flashlight.scripted, false);
  const grouped = createRuntime(project);
  grouped.hasGame = true; grouped.playerStats.health = 100;
  const press = (source, state, down) => stepRuntime(source, state, 1 / 60, new Set(), down ? new Set([FLASHLIGHT_KEY]) : new Set());
  press(project, grouped, true); press(project, grouped, false);
  assert.equal(grouped.flashlight.on, true, 'the engine key still switches a torch whose rule cannot run');
  delete toggle.groupId;
  project.eventGroups = [];
  assert.equal(createRuntime(project).flashlight.scripted, true);

  // The toggle written as a sub-rule of a switched-off one: the runtime leaves the branch at the
  // parent, so the child never runs and the key belongs to the engine again.
  const parent = { id: 'probe_parent', name: 'Parent', sheetId, condition: { type: 'always' }, conditions: [],
    actions: [], enabled: false };
  project.events = [...project.events, parent];
  toggle.parentId = parent.id;
  assert.equal(createRuntime(project).flashlight.scripted, false);
  delete toggle.parentId;

  // A save written by a build whose rule switched the beam, loaded into a build without the rule:
  // `scripted` travelled in the file, so the loaded torch would have believed a rule owned the key.
  const played = createRuntime(project, { gameMode: true, screen: 'playing' });
  played.hasGame = true; played.playerStats.health = 100;
  const record = JSON.parse(JSON.stringify(captureGameSave(project, played, 'probe')));
  const plain = createProject();
  plain.events = [];
  plain.assets = [];
  plain.flashlight = structuredClone(project.flashlight);
  const restored = restoreGameSave(plain, record, 'probe').runtime;
  assert.equal(restored.flashlight.scripted, false, 'the project decides, not the moment saved');
  press(plain, restored, true); press(plain, restored, false);
  assert.equal(restored.flashlight.on, true);
});

test('the flashlight setting is the game\'s, so switching level keeps it', () => {
  // The bug the user reported: install on one map, travel to the next, and the torch is gone. Map
  // data and event sheets are per level; `sharedKeys` is what a level switch keeps.
  const project = createProject();
  project.events = [];
  project.assets = [];
  installFlashlight(project);
  const data = structuredClone(levelData(project));
  project.game = { version: 1, entry: 'MAP01', active: 'MAP01', levels: [
    { id: 'MAP01', name: 'First', next: 'MAP02', secretNext: null, data, assetIds: [] },
    { id: 'MAP02', name: 'Second', next: null, secretNext: null, data: structuredClone(data), assetIds: [] },
  ] };
  validateProject(project, { gameLevelIds: ['MAP01', 'MAP02'] });
  selectGameLevel(project, 'MAP02');
  assert.deepEqual(flashlightConfig(project), { key: FLASHLIGHT_KEY, light: { ...FLASHLIGHT_PROFILE, attenuation: { ...FLASHLIGHT_PROFILE.attenuation } } },
    'the next level still carries the game-wide torch');
});

test('F switches the engine beam on and off, and the beam is carried at the eye', t => {
  const { state, tick } = scene(t);
  assert.equal(state.flashlight.on, false, 'a game starts with the torch off');
  assert.equal(flashlightBeam(state), null, 'and nothing is drawn');
  state.player.x = 40; state.player.y = -20; state.player.z = 0; state.player.angle = Math.PI / 2;
  tick(1, { pressed: new Set([FLASHLIGHT_KEY]) });
  tick(2);
  assert.equal(state.flashlight.on, true);
  const beam = flashlightBeam(state);
  assert.equal(beam.id, FLASHLIGHT_ID);
  assert.equal(beam.settings.intensity, FLASHLIGHT_PROFILE.intensity);
  assert.equal(beam.settings.cone, FLASHLIGHT_PROFILE.cone, 'a beam, not a bulb');
  // Facing +y, "left" is -x and "back" is -y: the lamp hangs off the shoulder rather than in the eye,
  // because a lamp in the eye hides every shadow the beam casts.
  assert.ok(Math.abs(beam.position.x - (40 - FLASHLIGHT_OFFSET.left)) < 1e-6, `carried left of the eye, got ${beam.position.x}`);
  assert.ok(Math.abs(beam.position.z - (-20 - FLASHLIGHT_OFFSET.back)) < 1e-6, `and behind it, got ${beam.position.z}`);
  assert.ok(Math.abs(beam.position.y - (FLASHLIGHT_OFFSET.up + EYE_HEIGHT)) < 1e-6, `and above it, got ${beam.position.y}`);
  // Aimed down the view axis: facing +y is +z in renderer space.
  assert.ok(beam.direction.z > .999 && Math.abs(beam.direction.x) < .05,
    `the beam meets the crosshair rather than running parallel beside it, got ${JSON.stringify(beam.direction)}`);
  const selected = selectLights([beam], { observer: { x: 40, y: 40, z: -20 } });
  assert.equal(selected.length, 1, 'the drawn beam enters the ordinary light budget');

  // Looking down aims the beam down too, or a flashlight lights the far wall whatever the player does.
  state.player.pitch = -Math.PI / 4;
  tick(3);
  const aimed = flashlightBeam(state).direction;
  assert.ok(aimed.y < -.7 && aimed.z > .7 && Math.abs(aimed.x) < .02,
    `looking down aims the beam at the floor, got ${JSON.stringify(aimed)}`);
  state.player.pitch = 0; tick(4);

  // A menu with the cursor up swallows the key, like every other control.
  state.hudState.cursor = true;
  tick(1, { pressed: new Set([FLASHLIGHT_KEY]) });
  assert.equal(state.flashlight.on, true, 'a menu does not toggle the torch');
  state.hudState.cursor = false;
  tick(1, { pressed: new Set([FLASHLIGHT_KEY]) });
  assert.equal(state.flashlight.on, false, 'and a second press turns it off');
  assert.equal(flashlightBeam(state), null);
});

test('the torch travels with the player through a level change and through a save', () => {
  const project = createProject();
  project.events = [];
  installFlashlight(project);
  validateProject(project);
  const lit = { on: true };
  const next = createRuntime(project, { progress: { playerStats: createRuntime(project).playerStats,
    inventory: createRuntime(project).inventory, doomRandom: createRuntime(project).doomRandom, flashlight: lit } });
  assert.equal(next.flashlight.on, true, 'arriving on the next map with the beam still on');
  // A game without the setting has no flashlight state at all, so its saves are unchanged.
  const plain = createRuntime({ ...project, flashlight: undefined });
  assert.equal(Object.hasOwn(plain, 'flashlight'), false);
  assert.equal(createFlashlightState({ ...project, flashlight: undefined }), null);
});

test('a saved game keeps the beam lit, and a game that no longer carries a torch still loads the save', () => {
  const { project, state, tick } = scene();
  tick(1, { pressed: new Set([FLASHLIGHT_KEY]) });
  tick(1);
  assert.equal(state.flashlight.on, true);
  const record = JSON.parse(JSON.stringify(captureGameSave(project, state, 'torch')));
  const restored = restoreGameSave(project, record, 'torch').runtime;
  assert.deepEqual(restored.flashlight, state.flashlight, 'a load resumes with the beam exactly as it was left');
  // A save carries the setting too, so a project whose author later took the flashlight out still
  // reads it back: refusing the file for an unknown field is the worst failure a save format has.
  const withoutTorch = { ...project };
  delete withoutTorch.flashlight;
  assert.doesNotThrow(() => restoreGameSave(withoutTorch, record, 'torch'));
  validateProject(project);
});

test('an assembled campaign carries the torch once, beside the monster table', () => {
  // The exported game document is built from each level's data plus the handful of things that
  // belong to the game: an imported campaign whose torch sat in MAP01's data would lose it on
  // MAP02 exactly the way the map thing did.
  const level = () => { const project = createProject(); project.events = []; project.assets = [];
    installFlashlight(project); validateProject(project); return project; };
  const { project } = assembleGameLevels([
    { id: 'MAP01', name: 'One', project: level(), warnings: [] },
    { id: 'MAP02', name: 'Two', project: level(), warnings: [] },
  ], 'MAP01', 'Torch campaign');
  assert.equal(project.flashlight?.enabled, true);
  for (const entry of project.game.levels) assert.equal(entry.data.flashlight, undefined, 'not a level field');
});
