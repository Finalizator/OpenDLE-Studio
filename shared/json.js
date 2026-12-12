/**
 * Reading JSON text from a rule: Construct's JSON object, without the object.
 *
 * A project can already keep text in a variable or a dictionary, and a level's data — a dialogue
 * tree, a wave table, a shop's stock — arrives as JSON more often than as anything else. These are
 * the reads: one value at a path, whether a path is there, how many things are under it, and the
 * keys of an object.
 *
 * The text is parsed once per distinct string and kept, because a rule that reads a field every
 * frame must not re-parse the document every frame; the cache is small and bounded so a project
 * that builds JSON in a loop cannot grow it without limit.
 */

/** The largest document a rule may parse, and the longest path it may name. */
export const MAX_JSON_TEXT = 262144;
export const MAX_JSON_PATH = 200;
const CACHE_LIMIT = 32;
const cache = new Map();

/** A parsed document, or a thrown reason. The cache makes the repeated case free. */
export function parseJsonDocument(text) {
  if (typeof text !== 'string') throw new Error('JSON reads need the text of a document');
  if (text.length > MAX_JSON_TEXT) throw new Error(`A JSON document read by a rule holds at most ${MAX_JSON_TEXT} characters`);
  if (cache.has(text)) return cache.get(text);
  let document;
  try { document = JSON.parse(text); }
  catch (error) { throw new Error(`Invalid JSON: ${error.message}`); }
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
  cache.set(text, document);
  return document;
}

/** Whether the text parses, for a rule that wants to ask before reading anything out of it. */
export function isValidJson(text) {
  try { parseJsonDocument(text); return true; } catch { return false; }
}

/**
 * The parts of a path: `"a.0.b"` walks an object key, an array index and another key.
 *
 * An empty path is the whole document. A segment that is a whole number indexes an array; anything
 * else is an object key, so a key that happens to look like a number needs the document to be an
 * array at that point to be read as one.
 */
export function jsonPathSegments(path) {
  const text = String(path ?? '');
  if (text.length > MAX_JSON_PATH) throw new Error(`A JSON path holds at most ${MAX_JSON_PATH} characters`);
  return text === '' ? [] : text.split('.').map(segment => segment.trim());
}

const lookup = (document, segments) => {
  let value = document;
  for (const segment of segments) {
    if (Array.isArray(value)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= value.length) return undefined;
      value = value[index];
    } else if (value && typeof value === 'object') {
      if (!Object.hasOwn(value, segment)) return undefined;
      value = value[segment];
    } else return undefined;
  }
  return value;
};

export function jsonPathHas(document, path) {
  return lookup(document, jsonPathSegments(path)) !== undefined;
}

/**
 * One value at a path. A number, a string and a boolean come back as themselves; an object, an
 * array, `null` and a missing path all come back as an empty string, which is what a rule can put
 * in a field. `jsoncount` and `jsonkeys` are how a rule asks about the collection itself.
 */
export function jsonPathGet(document, path) {
  const value = lookup(document, jsonPathSegments(path));
  if (typeof value === 'number') return Number.isFinite(value) ? value : '';
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return '';
}

/** How many things are under a path: an array's length, an object's key count, otherwise 0. */
export function jsonPathCount(document, path) {
  const value = lookup(document, jsonPathSegments(path));
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === 'object') return Object.keys(value).length;
  return 0;
}

/** An object's keys, one per line: the same shape `tokencount`/`tokenat` split text into. */
export function jsonPathKeys(document, path) {
  const value = lookup(document, jsonPathSegments(path));
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  return Object.keys(value).join('\n');
}
