// Regressions from the baseline-1861e7f hunt: save files, the player's save store, and arrays.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { installEngineScripts } from '../shared/engine-script.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { GAME_SAVE_VERSION } from '../shared/save-game.js';
import { saveFileDocument, serializeSaveFile, parseSaveFile } from '../shared/save-files.js';
import { createSaveStore } from '../shared/player-saves.js';
import { arrayReferences, isArrayName, setArray } from '../shared/arrays.js';
import { createCue, createTimesheet } from '../shared/timesheet.js';

function project() {
  const value = createProject();
  value.events = [];
  installEngineScripts(value, { includeHUD: false });
  value.variables.score = 0;
  value.variables.label = '';
  return value;
}
const rule = (id, actions, condition = { type: 'always' }) =>
  ({ id, name: id, enabled: true, once: false, condition, conditions: [], actions });
const tick = (value, state, count = 1) => {
  for (let i = 0; i < count; i++) stepRuntime(value, state, 1 / 35, new Set());
};
function memoryStorage() {
  const data = new Map();
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, String(value)); },
    removeItem: key => { data.delete(key); },
    get length() { return data.size; },
    key: index => [...data.keys()][index] ?? null,
    data,
  };
}

test('hunt 1861: a variables save outside the project scalar bounds is skipped, not loaded', () => {
  const value = project();
  value.events = [rule('load', [{ type: 'loadVariables', file: 'checkpoint' }])];
  validateProject(value);
  // A file a player can keep and edit; the document itself is valid JSON and each value has the
  // declared type, so only the bounds the project enforces can refuse them.
  const document = saveFileDocument({ kind: 'variables', name: 'checkpoint', identity: 'game',
    variables: { score: 1e13, label: 'x'.repeat(5000) } });
  const files = new Map([['checkpoint', serializeSaveFile(document)]]);
  const state = createRuntime(value, { saveFiles: {
    read: name => files.get(name) ?? null, write: () => {}, identity: 'game' } });
  state.variables.score = 3;
  state.variables.label = 'live';
  tick(value, state);
  assert.equal(state.variables.score, 3, 'a number beyond +/-1e12 is not applied');
  assert.equal(state.variables.label, 'live', 'text longer than 4096 characters is not applied');
  assert.match(state.saveStatus, /Skipped: score \(outside the project's number range\)/);
  assert.match(state.saveStatus, /label \(longer than 4096 characters\)/);
});

test('hunt 1861: a variables save at the scalar bounds still loads', () => {
  const value = project();
  value.events = [rule('load', [{ type: 'loadVariables', file: 'checkpoint' }])];
  validateProject(value);
  const document = saveFileDocument({ kind: 'variables', name: 'checkpoint', identity: 'game',
    variables: { score: 1e12, label: 'y'.repeat(4096) } });
  const files = new Map([['checkpoint', serializeSaveFile(document)]]);
  const state = createRuntime(value, { saveFiles: {
    read: name => files.get(name) ?? null, write: () => {}, identity: 'game' } });
  tick(value, state);
  assert.equal(state.variables.score, 1e12, 'the largest number a variable may hold loads');
  assert.equal(state.variables.label.length, 4096, 'the longest text a variable may hold loads');
});

test('hunt 1861: an ACS array scope is not a reference to a project array of that name', () => {
  for (const name of ['map', 'script', 'world', 'global']) {
    const value = project();
    setArray(value, name, { rows: 2, columns: 2 });
    value.events = [rule('read', [{ type: 'showMessage', message: { expr: `str(acsarray("${name}", 1, 0))` } }])];
    validateProject(value);
    // Deleting the grid is a valid edit; counting the ACS scope as a user of it blocks the button.
    assert.equal(arrayReferences(value, name), 0, `acsarray("${name}", ...) does not use the project array ${name}`);
    value.events = [rule('read', [{ type: 'showMessage', message: { expr: `str(array("${name}", 0, 0))` } }])];
    assert.equal(arrayReferences(value, name), 1, `array("${name}", ...) still counts`);
  }
});

test('hunt 1861: array size reads and timeline cue actions count as references', () => {
  const value = project();
  setArray(value, 'grid', { rows: 2, columns: 2 });
  value.events = [rule('size', [{ type: 'showMessage', message: { expr: 'str(arrayrows("grid"))' } }])];
  const sheet = createTimesheet({ id: 'intro', name: 'Intro' });
  sheet.cues.push(createCue({ id: 'cue', time: 0, trackId: sheet.tracks[0].id,
    actions: [{ type: 'setArrayCell', array: 'grid', row: 0, column: 0, value: 1 }] }));
  value.timesheets = [sheet];
  validateProject(value);
  assert.equal(arrayReferences(value, 'grid'), 2, 'the size read and the cue write both use the grid');
});

test('hunt 1861: an array name that shadows Object.prototype is refused, not crashed on', () => {
  for (const name of ['toString', 'valueOf', 'hasOwnProperty', 'toLocaleString']) {
    assert.equal(isArrayName(name), false, `${name} is a prototype key, not an array name`);
  }
  for (const name of ['map', 'grid', 'toStrings', 'to_string']) {
    assert.equal(isArrayName(name), true, `${name} is still a usable array name`);
  }
  const value = project();
  validateProject(value);
  assert.throws(() => setArray(value, 'toString', { rows: 4, columns: 4, type: 'number' }),
    /Invalid array name: toString/, 'the editor names the problem instead of throwing a TypeError');
  assert.equal(value.arrays, undefined, 'a refused name leaves no half-made array list');
  // A project.json written by hand is held to the same name rule.
  const authored = JSON.parse(JSON.stringify(value));
  authored.arrays = { toString: { type: 'number', cells: [[0]] } };
  assert.throws(() => validateProject(authored), /Invalid array name: toString/);
});

test('hunt 1861: the exported game measures a slot in bytes, like the save files it wraps', () => {
  const storage = memoryStorage();
  const store = createSaveStore(storage, { identity: 'probe' });
  // 10 Mi UTF-16 units but 20 MiB of UTF-8, under the unit count and over the byte limit.
  const huge = '😀'.repeat(5 * 1024 * 1024);
  assert.throws(() => store.writeSlot(1, { version: GAME_SAVE_VERSION, note: huge }),
    /larger than the 16 MiB/, 'a slot too large to keep is refused before it is written');
  assert.equal(storage.data.size, 0, 'and nothing was written');
});
