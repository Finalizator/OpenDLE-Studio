/**
 * Dictionaries: named sets of key/value pairs a project owns and its rules read and write.
 *
 * A project's `variables` are single values and an array is a grid indexed by number; a dictionary
 * is the third shape, indexed by *name*. It is what "this door's state", "what the player has been
 * told" or "a save bag of story flags" wants, and what Construct's Dictionary object is.
 *
 * Entries are stored in insertion order and hold a number or a string each, so one dictionary can
 * count in one key and name something in the next. A missing key reads as an empty string, which is
 * the manual's answer, rather than throwing in the middle of a rule.
 */

/** How many dictionaries one project may hold, how many keys one may have, and the value bounds. */
export const MAX_DICTIONARIES = 32;
export const MAX_DICTIONARY_KEYS = 1024;
export const MAX_KEY_LENGTH = 80;
export const MAX_VALUE_NUMBER = 1e12;
export const MAX_VALUE_TEXT = 4096;

/** Dictionary names are variable names: letters, digits, `-` and `_`. */
const NAME = /^[a-zA-Z0-9_-]{1,80}$/;
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
/** `toString` and friends would answer from the prototype instead of the entries. */
const prototypeKey = name => Object.hasOwn(Object.prototype, name);

export const isDictionaryName = name => typeof name === 'string' && NAME.test(name) &&
  !forbidden.has(name) && !prototypeKey(name);

/**
 * Keys are free text short enough to write down, and never a prototype key.
 *
 * A key of nothing but digits is refused. JavaScript object keys that look like integers come back
 * first, sorted, before every other key — so `b`, `2`, `1`, `a` would be read as `1`, `2`, `b`, `a`
 * and neither `dictionarykeyat` nor a save could keep the order they were written in. A letter in
 * the key keeps it in place; the alternative was promising an order the store cannot keep.
 */
export function isDictionaryKey(key) {
  return typeof key === 'string' && key.length >= 1 && key.length <= MAX_KEY_LENGTH &&
    key.trim() === key && !forbidden.has(key) && !prototypeKey(key) && !/^[0-9]+$/.test(key);
}
const checkKey = key => {
  if (/^[0-9]+$/.test(String(key)))
    throw new Error('A dictionary key cannot be only digits: object keys that look like numbers are read first, so the order would change. Give it a letter, like "level_1"');
  if (!isDictionaryKey(key))
    throw new Error(`Dictionary keys are 1-${MAX_KEY_LENGTH} characters, without leading or trailing spaces`);
};

/** One value a dictionary can hold, refused with the reason rather than coerced. */
export function checkDictionaryValue(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Math.abs(value) > MAX_VALUE_NUMBER)
      throw new Error(`Dictionary values are finite numbers within +/-${MAX_VALUE_NUMBER}, or text`);
    return value;
  }
  if (typeof value === 'string') {
    if (value.length > MAX_VALUE_TEXT)
      throw new Error(`Dictionary text values hold at most ${MAX_VALUE_TEXT} characters`);
    return value;
  }
  throw new Error('Dictionary values are numbers or text, never a boolean or a list');
}

/** The project's dictionaries, created on first use so an old project needs no migration. */
export function dictionariesOf(project) {
  project.dictionaries ||= {};
  return project.dictionaries;
}

export function createDictionary(project, name) {
  if (!isDictionaryName(name)) throw new Error(`Invalid dictionary name: ${name}`);
  const dictionaries = dictionariesOf(project);
  if (Object.keys(dictionaries).length >= MAX_DICTIONARIES && !Object.hasOwn(dictionaries, name))
    throw new Error(`A project holds at most ${MAX_DICTIONARIES} dictionaries`);
  if (Object.hasOwn(dictionaries, name)) throw new Error(`The dictionary "${name}" already exists`);
  dictionaries[name] = { entries: {} };
  return dictionaries[name];
}

export function removeDictionary(project, name) {
  if (!project.dictionaries || !Object.hasOwn(project.dictionaries, name)) return false;
  delete project.dictionaries[name];
  return true;
}

function requireDictionary(project, name) {
  const dictionary = project.dictionaries && Object.hasOwn(project.dictionaries, name) ? project.dictionaries[name] : undefined;
  if (!dictionary) throw new Error(`Unknown dictionary: ${name}`);
  return dictionary;
}

/** Writes one key, adding it if it is new. */
export function setDictionaryValue(project, name, key, value) {
  const dictionary = requireDictionary(project, name);
  checkKey(key);
  checkDictionaryValue(value);
  if (!Object.hasOwn(dictionary.entries, key) && Object.keys(dictionary.entries).length >= MAX_DICTIONARY_KEYS)
    throw new Error(`A dictionary holds at most ${MAX_DICTIONARY_KEYS} keys`);
  dictionary.entries[key] = value;
}

export function removeDictionaryKey(project, name, key) {
  const dictionary = requireDictionary(project, name);
  checkKey(key);
  if (!Object.hasOwn(dictionary.entries, key)) return false;
  delete dictionary.entries[key];
  return true;
}

export function clearDictionary(project, name) {
  const dictionary = requireDictionary(project, name);
  dictionary.entries = {};
}

/** The running copy of every dictionary, which rules read and write. */
export function createDictionaryState(project) {
  const state = {};
  for (const [name, dictionary] of Object.entries(project.dictionaries || {})) state[name] = { ...dictionary.entries };
  return state;
}

const entriesOf = (dictionaries, name) => {
  const dictionary = dictionaries && Object.hasOwn(dictionaries, name) ? dictionaries[name] : undefined;
  if (!dictionary) throw new Error(`Unknown dictionary: ${name}`);
  return dictionary.entries || dictionary;
};

/**
 * One value, or an empty string when the key is not there — the manual's answer, so a rule that
 * asks about a key nobody has written yet reads "" instead of stopping the game.
 */
export function readDictionaryValue(dictionaries, name, key) {
  const entries = entriesOf(dictionaries, name);
  checkKey(key);
  return Object.hasOwn(entries, key) ? entries[key] : '';
}

export function hasDictionaryKey(dictionaries, name, key) {
  const entries = entriesOf(dictionaries, name);
  checkKey(key);
  return Object.hasOwn(entries, key);
}

export function dictionaryKeyCount(dictionaries, name) {
  return Object.keys(entriesOf(dictionaries, name)).length;
}

/** The key at an index in insertion order, or an empty string past the end. */
export function dictionaryKeyAt(dictionaries, name, index) {
  const entries = entriesOf(dictionaries, name);
  const keys = Object.keys(entries);
  const at = Math.trunc(Number(index));
  if (!Number.isFinite(at) || at < 0 || at >= keys.length) return '';
  return keys[at];
}

/** How many rules name a dictionary, so deleting one that something still reads can be refused. */
export function dictionaryReferences(project, name) {
  let count = 0;
  // The call, not the substring: a key that happens to be called `door` is not a dictionary called
  // `door`, so only the expression names and the target field count.
  const call = new RegExp(`\\b(?:dictionary|dictionarykeycount|dictionarykeyat|dictionaryhaskey)\\s*\\(\\s*"${escapeRegExp(name)}"`);
  const mentions = value => typeof value === 'string' && call.test(value);
  const countCommand = command => {
    if (!command) return;
    if (command.dictionary === name) count++;
    for (const value of Object.values(command)) if (mentions(value?.expr)) count++;
  };
  const scan = holder => {
    for (const event of holder.events || []) {
      for (const command of [event.condition, ...(event.conditions || []), ...(event.actions || [])]) countCommand(command);
    }
  };
  scan(project);
  for (const scene of project.scenes || []) scan(scene);
  for (const sheet of project.timesheets || []) for (const cue of sheet.cues || [])
    for (const action of cue.actions || []) countCommand(action);
  return count;
}

const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Validates `project.dictionaries`. Called from `validateProject` with its own `assert`. */
export function validateDictionaries(dictionaries, assert) {
  if (dictionaries === undefined) return;
  assert(dictionaries && typeof dictionaries === 'object' && !Array.isArray(dictionaries),
    'Dictionaries must be a record of named dictionaries');
  const names = Object.keys(dictionaries);
  assert(names.length <= MAX_DICTIONARIES, `A project holds at most ${MAX_DICTIONARIES} dictionaries`);
  for (const [name, dictionary] of Object.entries(dictionaries)) {
    assert(isDictionaryName(name), `Invalid dictionary name: ${name}`);
    assert(dictionary && typeof dictionary === 'object' && !Array.isArray(dictionary), `Dictionary ${name} must be an object`);
    assert(dictionary.entries && typeof dictionary.entries === 'object' && !Array.isArray(dictionary.entries),
      `Dictionary ${name} must hold entries`);
    const keys = Object.keys(dictionary.entries);
    assert(keys.length <= MAX_DICTIONARY_KEYS, `Dictionary ${name} holds at most ${MAX_DICTIONARY_KEYS} keys`);
    for (const key of keys) {
      assert(isDictionaryKey(key), `Dictionary ${name} has an invalid key: ${JSON.stringify(key)}`);
      const value = dictionary.entries[key];
      assert(typeof value === 'number' || typeof value === 'string', `Dictionary ${name} values are numbers or text`);
      if (typeof value === 'number') assert(Number.isFinite(value) && Math.abs(value) <= MAX_VALUE_NUMBER,
        `Dictionary ${name} numbers must be finite and within +/-${MAX_VALUE_NUMBER}`);
      else assert(value.length <= MAX_VALUE_TEXT, `Dictionary ${name} text values hold at most ${MAX_VALUE_TEXT} characters`);
    }
  }
}
