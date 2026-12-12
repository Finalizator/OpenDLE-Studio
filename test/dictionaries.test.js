import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { installEngineScripts } from '../shared/engine-script.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { captureGameSave, restoreGameSave } from '../shared/save-game.js';
import { evaluateExpression, expressionContext } from '../shared/expressions.js';
import { commandFields } from '../shared/command-fields.js';
import {
  MAX_DICTIONARY_KEYS, clearDictionary, createDictionary, createDictionaryState, dictionaryKeyAt,
  dictionaryKeyCount, dictionaryReferences, hasDictionaryKey, isDictionaryKey, readDictionaryValue,
  removeDictionary, removeDictionaryKey, setDictionaryValue, validateDictionaries,
} from '../shared/dictionaries.js';

/**
 * Dictionaries are the manual's third shape of stored value: variables are single values, arrays
 * are grids indexed by number, and a dictionary is a set of values indexed by name.
 */
function fixture() {
  const project = installEngineScripts(createProject(), { includeHUD: false });
  project.events = [];
  createDictionary(project, 'story');
  return project;
}
const rule = (project, id, condition, actions, extra = {}) => project.events.push({
  id, name: id, sheetId: project.eventSheets[0].id, enabled: true, once: false, condition, actions, ...extra });
const run = (project, frames = 1) => {
  validateProject(project);
  const state = createRuntime(project);
  for (let frame = 0; frame < frames; frame++) stepRuntime(project, state, 1 / 60, new Set());
  return state;
};

test('a dictionary holds numbers and text by key, and a missing key reads as empty text', () => {
  const project = fixture();
  setDictionaryValue(project, 'story', 'seen_intro', 1);
  setDictionaryValue(project, 'story', 'who', 'anna');
  const live = createDictionaryState(project);
  assert.equal(readDictionaryValue(live, 'story', 'seen_intro'), 1);
  assert.equal(readDictionaryValue(live, 'story', 'who'), 'anna');
  assert.equal(readDictionaryValue(live, 'story', 'never_written'), '');
  assert.equal(hasDictionaryKey(live, 'story', 'who'), true);
  assert.equal(hasDictionaryKey(live, 'story', 'nope'), false);
  assert.equal(dictionaryKeyCount(live, 'story'), 2);
  assert.equal(dictionaryKeyAt(live, 'story', 0), 'seen_intro');
  assert.equal(dictionaryKeyAt(live, 'story', 2), '', 'past the end is empty, not a throw');
});

test('keys and values are refused rather than coerced, and prototype keys are not keys', () => {
  const project = fixture();
  assert.throws(() => setDictionaryValue(project, 'story', '', 1), /keys are/i);
  assert.throws(() => setDictionaryValue(project, 'story', ' padded', 1), /keys are/i);
  assert.throws(() => setDictionaryValue(project, 'story', 'toString', 1), /keys are/i);
  assert.throws(() => setDictionaryValue(project, 'story', 'score', Infinity), /finite/i);
  assert.throws(() => setDictionaryValue(project, 'story', 'score', true), /numbers or text/i);
  assert.throws(() => setDictionaryValue(project, 'missing', 'score', 1), /unknown dictionary/i);
  assert.equal(isDictionaryKey('door_1'), true);
  assert.equal(isDictionaryKey('__proto__'), false);
});

test('the dictionary actions write, remove and clear keys while the game runs', () => {
  const project = fixture();
  rule(project, 'ev_write', { type: 'always' }, [
    { type: 'setDictionaryValue', dictionary: 'story', key: 'score', value: 7 },
    { type: 'setDictionaryValue', dictionary: 'story', key: 'who', value: 'anna' },
  ], { once: true });
  const state = run(project);
  assert.equal(readDictionaryValue(state.dictionaries, 'story', 'score'), 7);
  assert.equal(readDictionaryValue(state.dictionaries, 'story', 'who'), 'anna');

  rule(project, 'ev_remove', { type: 'always' },
    [{ type: 'removeDictionaryKey', dictionary: 'story', key: 'score' }], { once: true });
  state.dictionaries.story.extra = 1;
  rule(project, 'ev_clear', { type: 'everySeconds', seconds: 0.01 },
    [{ type: 'clearDictionary', dictionary: 'story' }], { once: true });
  for (let frame = 0; frame < 3; frame++) stepRuntime(project, state, 1 / 60, new Set());
  assert.deepEqual(Object.keys(state.dictionaries.story), [], 'everything is gone after the clear');
});

test('a rule can compare against a dictionary and ask whether it has a key', () => {
  const project = fixture();
  project.variables.seen = 0;
  project.variables.flagged = 0;
  setDictionaryValue(project, 'story', 'seen_intro', 1);
  rule(project, 'ev_count', { type: 'dictionaryKeyCount', dictionary: 'story', operator: '=', value: 1 },
    [{ type: 'addVariable', variable: 'seen', value: 1 }], { once: true });
  rule(project, 'ev_has', { type: 'dictionaryHasKey', dictionary: 'story', key: 'seen_intro' },
    [{ type: 'addVariable', variable: 'flagged', value: 1 }], { once: true });
  const state = run(project);
  assert.equal(state.variables.seen, 1);
  assert.equal(state.variables.flagged, 1);
});

test('dictionary expressions read the live record, and a computed key works', () => {
  const project = fixture();
  setDictionaryValue(project, 'story', 'chapter_1', 'start');
  const context = expressionContext(project, {});
  assert.equal(evaluateExpression({ expr: 'dictionary("story", "chapter_1")' }, context), 'start');
  assert.equal(evaluateExpression({ expr: 'dictionaryhaskey("story", "chapter_1")' }, context), true);
  assert.equal(evaluateExpression({ expr: 'dictionarykeycount("story")' }, context), 1);
  assert.equal(evaluateExpression({ expr: 'dictionarykeyat("story", 0)' }, context), 'chapter_1');
  assert.equal(evaluateExpression({ expr: 'dictionary("story", "chapter_" & number(1))' }, context), 'start');
  assert.equal(evaluateExpression({ expr: 'dictionary("story", "nothing")' }, context), '');
  assert.throws(() => evaluateExpression({ expr: 'dictionary(missing_variable, "k")' }, context), /literal quoted dictionary name/i);
});

test('a save carries the live dictionaries and the loader refuses a key the project does not have', () => {
  const project = fixture();
  setDictionaryValue(project, 'story', 'score', 1);
  const state = run(project, 2);
  state.dictionaries.story.score = 42;
  state.hasGame = true;
  state.playerStats.health = 100;
  const record = JSON.parse(JSON.stringify(captureGameSave(project, state, 'dict')));
  const restored = restoreGameSave(project, record, 'dict').runtime;
  assert.equal(readDictionaryValue(restored.dictionaries, 'story', 'score'), 42, 'the running value came back');
  record.snapshot = JSON.parse(JSON.stringify(record.snapshot));
  const restore = project.dictionaries;
  try {
    delete project.dictionaries.story;
    assert.throws(() => restoreGameSave(project, record, 'dict'), /dictionary the project does not/i);
  } finally { project.dictionaries = restore; }
});

test('validation covers the record, and deleting a dictionary a rule reads can be refused', () => {
  const project = fixture();
  setDictionaryValue(project, 'story', 'score', 1);
  validateProject(project);
  project.dictionaries.story.entries = { ok: 1, bad: { nested: true } };
  assert.throws(() => validateProject(project), /numbers or text/i);
  project.dictionaries = { 'not a name': { entries: {} } };
  assert.throws(() => validateProject(project), /Invalid dictionary name/i);
  assert.equal(removeDictionary(project, 'not a name'), true);
  assert.equal(removeDictionary(project, 'not a name'), false);

  const used = fixture();
  rule(used, 'ev_use', { type: 'dictionaryHasKey', dictionary: 'story', key: 'score' }, []);
  assert.equal(dictionaryReferences(used, 'story'), 1);
  clearDictionary(used, 'story');
  assert.deepEqual(used.dictionaries.story.entries, {});
  assert.equal(dictionaryReferences(used, 'other'), 0);
});

test('the limits are enforced with a reason', () => {
  const project = fixture();
  for (let index = 0; index < MAX_DICTIONARY_KEYS; index++) setDictionaryValue(project, 'story', `k${index}`, index);
  assert.throws(() => setDictionaryValue(project, 'story', 'one_too_many', 1), /at most/i);
  assert.equal(removeDictionaryKey(project, 'story', 'k0'), true);
  assert.equal(removeDictionaryKey(project, 'story', 'k0'), false, 'removing a gone key is a no-op');
  const throwingAssert = (value, message) => { if (!value) throw new Error(message); };
  assert.throws(() => validateDictionaries({ story: { entries: [] } }, throwingAssert), /must hold entries/i);
  assert.throws(() => validateDictionaries({ 'bad name': { entries: {} } }, throwingAssert), /Invalid dictionary name/i);
});

test('a key cannot be only digits, because then the written order could not be kept', () => {
  const project = fixture();
  // JavaScript returns number-like object keys first, sorted: `b, 2, 1, a` reads back as `1, 2, b, a`.
  assert.equal(isDictionaryKey('1'), false);
  assert.equal(isDictionaryKey('level_1'), true);
  assert.throws(() => setDictionaryValue(project, 'story', '2', 1), /cannot be only digits/);
  assert.throws(() => setDictionaryValue(project, 'story', '10', 1), /cannot be only digits/);
  const written = ['b', 'two', 'one', 'a'];
  for (const key of written) setDictionaryValue(project, 'story', key, 0);
  const live = createDictionaryState(project);
  assert.deepEqual(written.map((_, index) => dictionaryKeyAt(live, 'story', index)), written,
    'the order they were written in is the order they are read in');
});

test('a dictionary command gets a populated picker, and the sheet forwards the list', () => {
  // The parameter stage is built from `commandFields`, and the sheet's dialog has to pass the
  // project's dictionaries through or the picker is empty and the action cannot be added.
  const fields = commandFields({ type: 'setDictionaryValue', dictionary: 'story' },
    { entities: [], variables: [], groups: [], clips: [], walls: [], sectors: [],
      dictionaries: [['story', 'story']] });
  const picker = fields.find(field => field.name === 'dictionary');
  assert.equal(picker.label, 'Dictionary');
  assert.deepEqual(picker.options, [['story', 'story']]);
});

test('validation does not add fields to the document it checks', () => {
  // A validator that writes to its input makes "are these the same document?" unanswerable, and
  // the editor asks it: a draft identical to the saved project prompted a conflict.
  const project = createProject();
  project.events = [];
  const before = Object.keys(project).sort();
  validateProject(project);
  assert.deepEqual(Object.keys(project).sort(), before, 'nothing was added');
  // A project that does declare constants still has them pruned against its variables.
  project.variables.score = 0;
  project.constants = ['score', 'gone'];
  validateProject(project);
  assert.deepEqual(project.constants, ['score']);
});
