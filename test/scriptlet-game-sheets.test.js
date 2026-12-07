// A sheet that runs on every level of the game.
//
// An event sheet is level data, so a rule written on one map only ran there. That is fine for a
// map's own rules and wrong for a *feature*: the flashlight's scripts stopped existing the moment
// the player took the exit. A sheet marked `scope: 'game'` is kept once, in the project's own
// arrays, and travels through a level switch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { levelData, selectGameLevel } from '../shared/game-levels.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { installScriptletRules } from '../shared/scriptlets.js';
import { installFlashlight } from '../scriptlets/flashlight.js';
import { FLASHLIGHT_KEY, setFlashlight } from '../shared/flashlight.js';

/** A two-level game whose first level carries `rules` on `sheet`; returns the project and ids. */
function game({ scope, ruleBody } = {}) {
  const project = createProject();
  project.events = [];
  project.assets = [];
  const sheetId = installScriptletRules(project,
    { id: 'probe', name: 'Probe', sheetId: 'engine_probe_sheet', ...(scope ? { scope } : {}) },
    [{ id: 'engine_probe_rule', name: 'probe_rule', condition: { type: 'onStart' }, conditions: [], once: true,
      actions: [ruleBody || { type: 'showMessage', message: 'hello' }] }]);
  const data = structuredClone(levelData(project));
  project.game = { version: 1, entry: 'MAP01', active: 'MAP01', levels: [
    { id: 'MAP01', name: 'First', next: 'MAP02', secretNext: null, data, assetIds: [] },
    { id: 'MAP02', name: 'Second', next: null, secretNext: null,
      data: { ...structuredClone(data), eventSheets: [], events: [], eventGroups: [] }, assetIds: [] },
  ] };
  return { project, sheetId };
}

test('a game-wide sheet is not part of a level, and the next level still has its rules', () => {
  const { project, sheetId } = game({ scope: 'game' });
  validateProject(project, { gameLevelIds: ['MAP01', 'MAP02'] });
  // The level snapshot must not carry its own copy: that copy is what made the rules per-map.
  assert.equal((levelData(project).eventSheets || []).some(sheet => sheet.id === sheetId), false);
  assert.equal((levelData(project).events || []).length, 0);

  selectGameLevel(project, 'MAP02');
  const sheet = project.eventSheets.find(item => item.id === sheetId);
  assert.ok(sheet, 'the sheet came with the switch');
  assert.equal(sheet.scope, 'game');
  assert.deepEqual(project.events.filter(event => event.sheetId === sheetId).map(event => event.name), ['probe_rule']);
  // The API the editor and the MCP surface use report it as installed on every level.
  validateProject(project, { gameLevelIds: ['MAP01', 'MAP02'] });
});

test('an ordinary sheet still belongs to the level it was written on', () => {
  const { project, sheetId } = game({});
  selectGameLevel(project, 'MAP02');
  assert.equal(project.eventSheets.some(sheet => sheet.id === sheetId), false,
    'a level sheet does not follow the player to the next map');
});

test('a game-wide sheet keeps the edits made on one level when another is selected', () => {
  const { project, sheetId } = game({ scope: 'game' });
  project.events.find(event => event.name === 'probe_rule').actions[0].message = 'edited on the first map';
  selectGameLevel(project, 'MAP02');
  assert.equal(project.events.find(event => event.sheetId === sheetId).actions[0].message, 'edited on the first map',
    'the sheet is one object, not a copy per level');
  project.events.find(event => event.sheetId === sheetId).actions[0].message = 'edited on the second map';
  selectGameLevel(project, 'MAP01');
  assert.equal(project.events.find(event => event.sheetId === sheetId).actions[0].message, 'edited on the second map');
});

test('a game-wide rule cannot name an object that only one level has', () => {
  const project = createProject();
  project.events = [];
  const sheetId = installScriptletRules(project, { id: 'probe', name: 'Probe', sheetId: 'engine_probe_sheet', scope: 'game' },
    [{ id: 'engine_probe_rule', name: 'probe_rule', condition: { type: 'onStart' }, conditions: [], once: true,
      actions: [{ type: 'setEntityScale', entityId: project.map.entities[0].id, scale: 2 }] }]);
  // It would run on maps whose entity list has never heard of that id, so validation refuses it
  // rather than letting the project break the first time the player takes an exit.
  assert.throws(() => validateProject(project), /runs on every level, so it cannot name/);
  assert.ok(project.eventSheets.some(sheet => sheet.id === sheetId));
});

test('a scripted flashlight is switched by its rule, not twice by the rule and the engine', () => {
  const project = createProject();
  project.events = [];
  project.assets = [];
  installFlashlight(project);
  const data = structuredClone(levelData(project));
  project.game = { version: 1, entry: 'MAP01', active: 'MAP01', levels: [
    { id: 'MAP01', name: 'First', next: 'MAP02', secretNext: null, data, assetIds: [] },
    { id: 'MAP02', name: 'Second', next: null, secretNext: null,
      data: { ...structuredClone(data), eventSheets: [], events: [], eventGroups: [] }, assetIds: [] },
  ] };
  selectGameLevel(project, 'MAP02');
  validateProject(project, { gameLevelIds: ['MAP01', 'MAP02'] });
  const state = createRuntime(project);
  assert.equal(state.flashlight.scripted, true, 'a rule toggles the beam, so the engine keeps out');
  const frame = down => stepRuntime(project, state, 1 / 60, new Set(), down ? new Set([FLASHLIGHT_KEY]) : new Set());
  frame(true); frame(false);
  assert.equal(state.flashlight.on, true, 'one press switches it on once, on a level it was never installed on');
  frame(true); frame(false);
  assert.equal(state.flashlight.on, false, 'and once more switches it off: the rule fired, not the rule and the engine');

  // Switching the sheet off hands the key back to the engine: a disabled sheet runs nothing, so
  // keeping the key for it would leave the torch with no key at all.
  project.eventSheets.find(sheet => sheet.name === 'Flashlight').enabled = false;
  const off = createRuntime(project);
  assert.equal(off.flashlight.scripted, false);
  project.eventSheets.find(sheet => sheet.name === 'Flashlight').enabled = true;

  // A game whose flashlight was only switched on in the Environment tab has no rule, and the
  // engine's own key keeps working.
  const plain = createProject();
  plain.events = [];
  setFlashlight(plain, { enabled: true });
  const plainState = createRuntime(plain);
  assert.equal(plainState.flashlight.scripted, false);
  stepRuntime(plain, plainState, 1 / 60, new Set(), new Set([FLASHLIGHT_KEY]));
  stepRuntime(plain, plainState, 1 / 60, new Set(), new Set());
  assert.equal(plainState.flashlight.on, true, 'the engine key still works when no sheet scripts it');
});

test('a game-wide rule may only use variables that exist on every level', () => {
  const project = createProject();
  project.events = [];
  project.assets = [];
  project.variables = { ...(project.variables || {}), tally: 0 };
  installScriptletRules(project, { id: 'probe', name: 'Probe', sheetId: 'engine_probe_sheet', scope: 'game' },
    [{ id: 'engine_probe_rule', name: 'probe_rule', condition: { type: 'onStart' }, conditions: [], once: true,
      actions: [{ type: 'addVariable', variable: 'tally', value: 1 }] }]);
  const data = structuredClone(levelData(project));
  project.game = { version: 1, entry: 'MAP01', active: 'MAP01', levels: [
    { id: 'MAP01', name: 'First', next: 'MAP02', secretNext: null, data, assetIds: [] },
    { id: 'MAP02', name: 'Second', next: null, secretNext: null,
      data: { ...structuredClone(data), variables: {}, eventSheets: [], events: [], eventGroups: [] }, assetIds: [] },
  ] };
  // Before: this validated on MAP01 and then stopped the game on MAP02 with
  // `Event "probe_rule" references missing variable "tally"` — the player's session ended at the exit.
  assert.throws(() => validateProject(project, { gameLevelIds: ['MAP01', 'MAP02'] }),
    /has to exist on all of them/);

  // The variable on every level is the supported shape, and it runs on the second map.
  project.game.levels[1].data.variables = { tally: 0 };
  validateProject(project, { gameLevelIds: ['MAP01', 'MAP02'] });
  selectGameLevel(project, 'MAP02');
  const state = createRuntime(project, { gameMode: true, screen: 'playing' });
  state.hasGame = true; state.playerStats.health = 100;
  for (let index = 0; index < 3; index++) stepRuntime(project, state, 1 / 60, new Set());
  assert.equal(state.variables.tally, 1);
});
