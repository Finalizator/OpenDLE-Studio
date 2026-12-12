/**
 * Compact form for what a tool hands to a model.
 *
 * A tool answer is read once and then paid for again on every later round of the same turn,
 * because the whole conversation is resent. Two shapes dominate that cost: a list of records
 * that all carry the same keys, and object members that are null because the field does not
 * apply. Both are removed here:
 *
 * - `null` and `undefined` members are dropped (a missing key and a null one mean the same
 *   thing to a reader of these payloads, and the tools already omit absent fields).
 * - An array of four or more objects with identical keys becomes a table:
 *   `{ "$cols": ["id","name"], "$rows": [["e1","Imp"]] }`. Every key is written once instead of
 *   once per record, which is roughly half the bytes of a wide record list.
 *
 * Nothing is lost: the original payload is kept in the reversible cache below, and
 * `payload_get` returns it — in full, or one JSON pointer into it — so a model that dislikes
 * the table form can ask for the source. That is the point of compressing reversibly rather
 * than shortening field names: a query can still be answered exactly.
 */

/** Rows are only worth a header row when the key column is shorter than what it replaces. */
const MIN_TABLE_ROWS = 4;
/** A payload smaller than this is not worth a cache entry and a reference to it. */
const MIN_SAVED_CHARS = 160;
const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_LIMIT = 64;

// Anything with its own JSON form (a Date, a Buffer) is a leaf: rewriting its members would
// change what JSON.stringify produces from it.
const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && typeof value.toJSON !== 'function';
const tableOf = value => isPlainObject(value) && Array.isArray(value.$cols) && Array.isArray(value.$rows);

/** Encode `list` as one header and one array per record, or null when it does not pay. */
function tableFor(list) {
  if (list.length < MIN_TABLE_ROWS || !list.every(isPlainObject)) return null;
  const cols = Object.keys(list[0]);
  if (cols.length < 2) return null;
  for (const item of list) {
    const keys = Object.keys(item);
    if (keys.length !== cols.length || keys.some((key, index) => key !== cols[index])) return null;
  }
  const rows = list.map(item => cols.map(col => item[col]));
  const plain = JSON.stringify(list).length;
  const table = JSON.stringify({ $cols: cols, $rows: rows }).length;
  // A table of tiny values can be longer than the records it replaces.
  return table < plain * 0.92 ? { $cols: cols, $rows: rows } : null;
}

export function compactPayload(value) {
  if (Array.isArray(value)) {
    const table = tableFor(value);
    if (table) return table;
    return value.map(compactPayload);
  }
  if (!isPlainObject(value)) return value;
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === null || item === undefined) continue;
    result[key] = compactPayload(item);
  }
  return result;
}

/** The exact inverse of `compactPayload`, for tests and for anything that needs the tree back. */
export function expandPayload(value) {
  if (Array.isArray(value)) return value.map(expandPayload);
  if (!isPlainObject(value)) return value;
  if (tableOf(value)) {
    return value.$rows.map(row => Object.fromEntries(value.$cols.map((col, index) => [col, expandPayload(row[index])])));
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expandPayload(item)]));
}

/**
 * The reversible cache: originals by reference, so compression never has to be trusted.
 *
 * Entries are process-local and short-lived on purpose. A tool answer is only re-read during
 * the turn that asked for it, and a studio session should not accumulate megabytes of old
 * payloads for a model that has moved on.
 */
const cache = new Map();
let sequence = 0;
const totals = { original: 0, compact: 0, payloads: 0 };

export function storePayload(value) {
  const now = Date.now();
  for (const [id, entry] of cache) if (now - entry.at > CACHE_TTL_MS) cache.delete(id);
  while (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
  const id = `p${(++sequence).toString(36)}`;
  cache.set(id, { text: JSON.stringify(value), at: now });
  return id;
}

/** Resolve a JSON pointer (`/records/3/name`) inside a stored payload. */
function pointer(text, path) {
  if (!path) return text;
  let value;
  try { value = JSON.parse(text); } catch { return text; }
  for (const raw of String(path).split('/').slice(1)) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (value === null || typeof value !== 'object') return undefined;
    value = value[key];
    if (value === undefined) return undefined;
  }
  return JSON.stringify(value);
}

const expired = id => new Error(`No stored payload ${id}; originals expire after ${Math.round(CACHE_TTL_MS / 60000)} minutes`);

export function retrievePayload(id, { path = '', offset = 0, limit = 0 } = {}) {
  const entry = cache.get(id);
  if (!entry) throw expired(id);
  if (Date.now() - entry.at > CACHE_TTL_MS) {
    cache.delete(id);
    throw expired(id);
  }
  const text = pointer(entry.text, path);
  if (text === undefined) throw new Error(`The stored payload has nothing at ${path}`);
  const start = Math.max(0, Number(offset) || 0);
  const size = Math.max(0, Number(limit) || 0);
  if (!start && !size) return { text, offset: 0, total: text.length, truncated: false };
  const end = size ? start + size : undefined;
  return { text: text.slice(start, end), offset: start, total: text.length, truncated: Boolean(end && end < text.length) };
}

export function clearPayloadCache() {
  cache.clear();
  sequence = 0;
  totals.original = 0;
  totals.compact = 0;
  totals.payloads = 0;
}

export function payloadCompactionStats() {
  return { ...totals, saved: totals.original - totals.compact,
    ratio: totals.original ? Number((totals.compact / totals.original).toFixed(3)) : 1 };
}

/**
 * What a tool result looks like to a model: the compact payload, plus a reference to the
 * original when compaction paid for itself.
 */
export function forModel(value, { compact: shouldCompact = true } = {}) {
  const original = JSON.stringify(value);
  const compact = shouldCompact ? compactPayload(value) : value;
  // A table at the top of a payload needs a name to live under, or the reference beside it
  // would turn the table back into an ordinary object.
  const shaped = tableOf(compact) ? { items: compact } : compact;
  const text = JSON.stringify(shaped);
  totals.original += original.length;
  if (original.length - text.length < MIN_SAVED_CHARS) {
    totals.compact += original.length;
    return { payload: shaped, ref: null, saved: 0 };
  }
  totals.compact += text.length;
  totals.payloads += 1;
  const ref = storePayload(value);
  return { payload: { ...shaped, $ref: ref }, ref, saved: original.length - text.length };
}

/**
 * The text a model receives for a tool result. `payload_get` opts out: it exists to hand back the
 * exact original, so compacting its answer would return the compressed form again.
 */
export function compactToolText(value, options = {}) {
  return JSON.stringify(forModel(value, options).payload);
}
