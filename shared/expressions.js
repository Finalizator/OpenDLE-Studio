import { GAME_SETTINGS } from './game-settings.js';
import { INSTANCE_PICKABLE_TYPES, INSTANCE_PROPERTY_NAMES, readInstanceProperty } from './instance-properties.js';
import { PLAYER_STATS } from './player-state.js';
import { readAcsVariable, readAcsString, readAcsArray } from './acs-state.js';
import { arrayShape, readArrayCell } from './arrays.js';
import { LAYER_DEFAULTS } from './layer-settings.js';
import { dictionaryKeyAt, dictionaryKeyCount, hasDictionaryKey, readDictionaryValue } from './dictionaries.js';
import { isValidJson, jsonPathCount, jsonPathGet, jsonPathHas, jsonPathKeys, parseJsonDocument } from './json.js';

// Names an expression reads as something else. `time` in a rule means the level clock, so a
// variable called `time` could be written and then never read — the expression answered the clock
// and nothing said why. Refusing the name is honest; silently shadowing the variable was not.
const forbidden = new Set(['__proto__', 'prototype', 'constructor',
  'time', 'dt', 'pi', 'e', 'true', 'false', 'newline',
  'wallclocktime', 'wallclockdt', 'timescale', 'tickcount', 'fps']);
/** The actor values `acsactor(tid, "…")` can read: the ones the ACS opcodes read. */
export const ACTOR_VALUE_KINDS = ['x', 'y', 'z', 'floorZ', 'ceilingZ', 'angle', 'pitch', 'light'];

export const EXPRESSION_HELP = 'Use = before an expression in event fields. References: global("score"), local("speed"), object("id","name"), property("$self","x"), property("enemy","health"), count("enemy"), player("health"), parameter("amount"), Functions.MyFunction(args), dictionary("name","key"), dictionaryhaskey("name","key"), dictionarykeycount("name"), dictionarykeyat("name", index), jsonget(text, "path"), jsonhas(text, "path"), jsoncount(text, "path"), jsonkeys(text, "path"), jsonvalid(text), acsvar("map", 2), acsarray("script", 1, 0), array("grid", 2, 1), arrayrows("grid"), arraycolumns("grid"), acsflat("map", 3), acsactor(3, "z"), acsactorproperty(3, 0), acssectorz(7, 0, 0, "floor"), time, dt, pi, timescale, wallclocktime, wallclockdt, tickcount, fps. Math: abs, min, max, clamp, lerp, floor, ceil, round, sqrt, pow, sin, cos, tan, atan2, distance, random, LoopIndex, LoopIndex(name). Angles in degrees: angle, anglediff, anglelerp, anglerotate. Curves: unlerp, qarp, cosp, cubic. Bits and rounding: getbit, setbit, togglebit, roundtodp, ln, log10, distance3d, choose, chooseindex. Layers: layerparallaxx, layerparallaxy, layeropacity, layerscale, layerscrollx, layerscrolly, layerelevation (each taking a layer id or name). Colours (#rrggbb text): rgb, rgba, colorr, colorg, colorb, colora, colorlerp. Text: str, number, concat, upper, lower, trim, len, left, right, mid, replace, contains, find, findci, findcase, tokencount, tokenat, zeropad, stringsub, urlencode, urldecode, float, int, regexmatchcount, regexmatchat, regexsearch, regexreplace, newline. Operators: + - * / % ^ & == != < <= > >= && || ! and condition ? yes : no. Trigonometry uses radians; text indexes start at zero.';
/** Does `text` match a regular expression? Shared with the "text matches a regular expression"
 *  condition, so a rule and an expression compile their patterns the same way. */
export function matchesRegex(text, pattern, flags = '') {
  const regex = compileRegex(pattern, flags);
  regex.lastIndex = 0;
  return regex.test(String(text));
}

export const isExpression = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 1 && typeof value.expr === 'string';

export function scalar(value) {
  if (!(typeof value === 'boolean' || typeof value === 'string' && value.length <= 4096 ||
    typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e12)) throw new Error('Variable/expression values must be finite numbers within +/-1e12, text up to 4096 characters, or booleans');
  return value;
}
export function validateVariables(variables) {
  if (!variables || typeof variables !== 'object' || Array.isArray(variables) || Object.keys(variables).length > 100) throw new Error('Variables must be a record with at most 100 entries');
  for (const [name, value] of Object.entries(variables)) {
    if (forbidden.has(name)) throw new Error(`Reserved variable name: ${name}`);
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(name)) throw new Error(`Invalid variable name: ${name}`);
    scalar(value);
  }
}

const precedence = { '||': 1, '&&': 2, '==': 3, '!=': 3, '<': 4, '<=': 4, '>': 4, '>=': 4, '&': 5, '+': 6, '-': 6, '*': 7, '/': 7, '%': 7, '^': 8 };
const cache = new Map();
export function parseExpression(source) {
  if (typeof source !== 'string' || !source.trim() || source.length > 2048) throw new Error('Expression must contain 1-2048 characters');
  if (cache.has(source)) return cache.get(source);
  let cursor = 0, token, nodes = 0, depth = 0;
  const next = () => {
    while (/\s/.test(source[cursor] || '') && cursor < source.length) cursor++;
    if (cursor >= source.length) return token = { value: '', type: 'end' };
    const rest = source.slice(cursor);
    if (rest[0] === '"') {
      const match = /^"(?:[^"\\\n\r]|\\["\\/bfnrt]|\\u[0-9a-fA-F]{4})*"/.exec(rest);
      if (!match) throw new Error(`Invalid quoted text at ${cursor}`);
      const start = cursor;
      cursor += match[0].length;
      return token = { type: 'literal', value: JSON.parse(match[0]), start, end: cursor };
    }
    const number = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(rest);
    if (number) { cursor += number[0].length; return token = { type: 'literal', value: scalar(Number(number[0])) }; }
    const name = /^[a-zA-Z_][a-zA-Z0-9_]*/.exec(rest);
    if (name) { cursor += name[0].length; return token = { type: 'name', value: name[0] }; }
    const op = /^(==|!=|<=|>=|&&|\|\||[+\-*/%^&!<>()?:,.])/.exec(rest);
    if (!op) throw new Error(`Unexpected expression character at ${cursor}`);
    cursor += op[0].length; return token = { type: 'op', value: op[0] };
  };
  const take = value => { if (token.type !== 'op' || token.value !== value) throw new Error(`Expected "${value}" in expression`); next(); };
  function expression(min = 0) {
    if (++depth > 32 || ++nodes > 256) throw new Error('Expression exceeds nesting/operation limit');
    let left;
    if (token.type === 'op' && ['-', '+', '!'].includes(token.value)) { const op = token.value; next(); left = { op: 'unary', operator: op, value: expression(op === '!' ? 9 : 8) }; }
    else if (token.type === 'op' && token.value === '(') { next(); left = expression(); take(')'); }
    else if (token.type === 'literal') { left = { op: 'literal', value: token.value, start: token.start, end: token.end }; next(); }
    else if (token.type === 'name') {
      let name = token.value; next();
      // Construct calls a function from an expression as `Functions.Name(...)`: one namespace, so
      // the dotted form is accepted for it and refused for anything else rather than silently
      // reading as a number.
      if (token.type === 'op' && token.value === '.') {
        if (name.toLowerCase() !== 'functions') throw new Error(`Unknown expression namespace: ${name}`);
        next();
        if (token.type !== 'name') throw new Error('Expected a function name after "."');
        name = `Functions.${token.value}`;
        next();
      }
      if (token.type === 'op' && token.value === '(') {
        next(); const args = [];
        if (token.type !== 'op' || token.value !== ')') do { args.push(expression()); if (token.type !== 'op' || token.value !== ',') break; next(); } while (true);
        take(')'); left = { op: 'call', name, args };
      } else left = { op: 'symbol', name };
    } else throw new Error('Expected expression value');
    while (token.type === 'op' && precedence[token.value] >= Math.max(1, min)) {
      const op = token.value, rank = precedence[op]; next();
      left = { op: 'binary', operator: op, left, right: expression(rank + (op === '^' ? 0 : 1)) };
    }
    if (!min && token.type === 'op' && token.value === '?') { next(); const yes = expression(); take(':'); left = { op: 'if', condition: left, yes, no: expression() }; }
    depth--; return left;
  }
  next(); const tree = expression();
  if (token.type !== 'end') throw new Error('Unexpected trailing expression input');
  if (cache.size >= 512) cache.delete(cache.keys().next().value);
  cache.set(source, tree); return tree;
}

const numeric = value => { if (typeof value !== 'number') throw new Error('Expression requires a number'); return value; };
const toDegrees = radians => radians * 180 / Math.PI;
/** The shortest signed way round from 0 to `value`, in [-180, 180]. */
const wrapDegrees = value => { const wrapped = ((value % 360) + 540) % 360 - 180; return wrapped === -180 ? 180 : wrapped; };
/** One colour channel as 0-255, refusing what a picture cannot hold rather than wrapping it. */
const channel = value => {
  const number = Math.round(numeric(value));
  if (number < 0 || number > 255) throw new Error('A colour channel is 0-255');
  return number;
};
const alphaChannel = value => {
  const number = numeric(value);
  // Alpha is accepted as 0-1 (the inspector's own range) or 0-255, which is what Construct takes.
  const scaled = number <= 1 ? number * 255 : number;
  if (!(scaled >= 0 && scaled <= 255)) throw new Error('A colour alpha is 0-1 or 0-255');
  return Math.round(scaled);
};
const hexPair = value => Math.min(255, Math.max(0, Math.round(value))).toString(16).padStart(2, '0');
/** A colour as text: six digits, and the alpha pair only when it is not fully opaque. */
const colourText = channels => `#${(channels.length === 4 && channels[3] === 255 ? channels.slice(0, 3) : channels)
  .map(hexPair).join('')}`;
/** `#rgb`, `#rrggbb` and `#rrggbbaa`, with or without the `#`, are all a colour here. */
function colourChannels(value) {
  const source = text(value).trim().replace(/^#/, '');
  if (!/^(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(source))
    throw new Error(`Not a colour: ${value}`);
  const full = source.length === 3 ? source.split('').map(character => character + character).join('') : source;
  const channels = [0, 2, 4].map(at => parseInt(full.slice(at, at + 2), 16));
  channels.push(full.length === 8 ? parseInt(full.slice(6, 8), 16) : 255);
  return channels;
}
const bitIndex = n => { const index = Math.trunc(Number(n)); return index >= 0 && index < 32 ? index : -1; };
/** Compiled regular expressions, keyed by source and flags: a rule that tests text every frame
 *  must not recompile its pattern every frame. */
const regexCache = new Map();
const withoutGlobal = flags => String(flags ?? '').replace(/[gy]/g, '');
const withGlobal = flags => {
  const stripped = withoutGlobal(flags);
  return stripped.includes('g') ? stripped : `${stripped}g`;
};
const globalRegex = (source, flags) => compileRegex(source, withGlobal(flags));

function compileRegex(source, flags) {
  const pattern = String(source), options = String(flags ?? '');
  const key = `${options}/${pattern}`;
  let compiled = regexCache.get(key);
  if (!compiled) {
    if (regexCache.size > 64) regexCache.clear();
    try { compiled = new RegExp(pattern, options); }
    catch (error) { throw new Error(`Invalid regular expression: ${error.message}`); }
    regexCache.set(key, compiled);
  }
  return compiled;
}
const text = value => { if (typeof value !== 'string') throw new Error('Expression requires text'); return value; };
const boolean = value => { if (typeof value !== 'boolean') throw new Error('Expression requires a boolean'); return value; };
const functions = {
  abs: [1, 1, Math.abs], floor: [1, 1, Math.floor], ceil: [1, 1, Math.ceil], round: [1, 1, Math.round],
  sqrt: [1, 1, Math.sqrt], sin: [1, 1, Math.sin], cos: [1, 1, Math.cos], tan: [1, 1, Math.tan],
  asin: [1, 1, Math.asin], acos: [1, 1, Math.acos], atan: [1, 1, Math.atan],
  sign: [1, 1, Math.sign], log: [1, 1, Math.log], exp: [1, 1, Math.exp],
  radians: [1, 1, value => value * Math.PI / 180], degrees: [1, 1, value => value * 180 / Math.PI],
  atan2: [2, 2, Math.atan2], pow: [2, 2, Math.pow], min: [1, 32, Math.min], max: [1, 32, Math.max],
  distance: [4, 4, (x1, y1, x2, y2) => Math.hypot(x2 - x1, y2 - y1)],
  clamp: [3, 3, (v, lo, hi) => { if (lo > hi) throw new Error('clamp minimum exceeds maximum'); return Math.min(hi, Math.max(lo, v)); }],
  lerp: [3, 3, (a, b, t) => a + (b - a) * t],
  // Angles are degrees here, 0 facing right and clockwise positive: the angle a map already uses.
  // Trigonometry stays in radians, as it always was; these four convert on their own.
  angle: [4, 4, (x1, y1, x2, y2) => toDegrees(Math.atan2(y2 - y1, x2 - x1))],
  anglediff: [2, 2, (a, b) => wrapDegrees(b - a)],
  anglelerp: [3, 3, (a, b, x) => a + wrapDegrees(b - a) * x],
  anglerotate: [3, 3, (start, end, step) => {
    const difference = wrapDegrees(end - start), rate = Math.abs(step);
    return Math.abs(difference) <= rate ? end : start + Math.sign(difference) * rate;
  }],
  // The interpolation curves Construct ships, so a ported expression means the same thing.
  unlerp: [3, 3, (a, b, y) => { if (a === b) throw new Error('unlerp needs two different bounds'); return (y - a) / (b - a); }],
  qarp: [4, 4, (a, b, c, x) => {
    const first = a + (b - a) * x, second = b + (c - b) * x;
    return first + (second - first) * x;
  }],
  cosp: [3, 3, (a, b, x) => (a + b + (a - b) * Math.cos(Math.PI * Math.min(1, Math.max(0, x)))) / 2],
  cubic: [5, 5, (a, b, c, d, x) => {
    const lerp = (p, q, t) => p + (q - p) * t;
    return lerp(lerp(lerp(a, b, x), lerp(b, c, x), x), lerp(lerp(b, c, x), lerp(c, d, x), x), x);
  }],
  distance3d: [6, 6, (x1, y1, z1, x2, y2, z2) => Math.hypot(x2 - x1, y2 - y1, z2 - z1)],
  ln: [1, 1, Math.log], log10: [1, 1, Math.log10],
  roundtodp: [2, 2, (value, digits) => {
    const places = Math.trunc(Math.min(15, Math.max(0, digits))), scale = 10 ** places;
    return Math.round(value * scale) / scale;
  }],
  // 32-bit bit fields, the width a compiled Doom script's bit operations use.
  getbit: [2, 2, (value, n) => bitIndex(n) < 0 ? 0 : ((value | 0) >>> bitIndex(n)) & 1],
  setbit: [3, 3, (value, n, b) => bitIndex(n) < 0 ? value | 0
    : b ? (value | 0) | (1 << bitIndex(n)) : (value | 0) & ~(1 << bitIndex(n))],
  togglebit: [2, 2, (value, n) => bitIndex(n) < 0 ? value | 0 : (value | 0) ^ (1 << bitIndex(n))],
};
/** Functions whose arguments are a list, or whose result may be text: dispatched, not tabled. */
const variadic = { choose: [1, 32], chooseindex: [2, 32], LoopIndex: [0, 1] };
const textFunctions = {
  upper: [1, 1, s => text(s).toUpperCase()], lower: [1, 1, s => text(s).toLowerCase()], trim: [1, 1, s => text(s).trim()],
  str: [1, 1, value => String(value)],
  number: [1, 1, value => {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value !== 'string' || !value.trim()) throw new Error('number needs numeric text or a number');
    const result = Number(value);
    if (!Number.isFinite(result)) throw new Error('number needs numeric text or a number');
    return result;
  }],
  concat: [1, 32, (...values) => values.map(String).join('')], len: [1, 1, s => text(s).length],
  left: [2, 2, (s, n) => text(s).slice(0, Math.max(0, numeric(n)))],
  right: [2, 2, (s, n) => {
    const source = text(s), count = Math.max(0, Math.trunc(numeric(n)));
    return count ? source.slice(-count) : '';
  }],
  mid: [2, 3, (s, start, count) => {
    const source = text(s), offset = Math.max(0, Math.trunc(numeric(start)));
    return source.slice(offset, count === undefined ? undefined : offset + Math.max(0, Math.trunc(numeric(count))));
  }],
  replace: [3, 3, (s, from, to) => {
    const replacement = text(to);
    return text(s).replaceAll(text(from), () => replacement);
  }],
  contains: [2, 2, (s, needle) => text(s).includes(text(needle))],
  find: [2, 2, (s, needle) => text(s).indexOf(text(needle))],
  // `find` above is indexOf, so it is case-sensitive. Construct's `find` is the insensitive one:
  // that behaviour lives under `findci`, and `findcase` names the sensitive one outright, so an
  // existing project's `find` keeps answering what it answered.
  findcase: [2, 2, (s, needle) => text(s).indexOf(text(needle))],
  findci: [2, 2, (s, needle) => text(s).toLowerCase().indexOf(text(needle).toLowerCase())],
  tokencount: [2, 2, (s, separator) => text(s) === '' ? 0 : text(s).split(text(separator)).length],
  tokenat: [3, 3, (s, index, separator) => {
    const parts = text(s).split(text(separator));
    return parts[Math.max(0, Math.trunc(numeric(index)))] ?? '';
  }],
  zeropad: [2, 2, (value, digits) => {
    const width = Math.max(0, Math.min(64, Math.trunc(numeric(digits))));
    const numericValue = Number(value);
    if (!Number.isFinite(numericValue)) throw new Error('zeropad needs a number');
    const body = Math.abs(numericValue).toString().padStart(width, '0');
    return numericValue < 0 ? `-${body}` : body;
  }],
  // Construct's StringSub: {0}, {1} … are replaced by the parameters that follow the template.
  stringsub: [1, 32, (template, ...values) =>
    text(template).replace(/\{(\d+)\}/g, (match, index) => String(values[Number(index)] ?? match))],
  urlencode: [1, 1, s => encodeURIComponent(text(s))],
  urldecode: [1, 1, s => {
    try { return decodeURIComponent(text(s)); }
    catch { throw new Error('urldecode needs percent-encoded text'); }
  }],
  float: [1, 1, value => {
    if (typeof value === 'number') return value;
    const parsed = Number.parseFloat(text(value));
    if (!Number.isFinite(parsed)) throw new Error('float needs numeric text');
    return parsed;
  }],
  int: [1, 1, value => {
    const parsed = typeof value === 'number' ? Math.trunc(value) : Number.parseInt(text(value), 10);
    if (!Number.isFinite(parsed)) throw new Error('int needs numeric text');
    return parsed;
  }],
  // Regular expressions. The flags are passed through, except that "find every match" functions
  // add `g` themselves so a rule does not depend on remembering it.
  regexmatchcount: [3, 3, (s, pattern, flags) => [...text(s).matchAll(globalRegex(pattern, flags))].length],
  regexmatchat: [4, 4, (s, pattern, flags, index) => {
    const matches = [...text(s).matchAll(globalRegex(pattern, flags))][Math.max(0, Math.trunc(numeric(index)))];
    return matches ? (matches[0] ?? '') : '';
  }],
  regexsearch: [3, 3, (s, pattern, flags) => {
    const regex = compileRegex(pattern, withoutGlobal(flags));
    regex.lastIndex = 0;
    const found = regex.exec(text(s));
    return found ? found.index : -1;
  }],
  // Colours are `#rrggbb` (or `#rrggbbaa`) text here, not packed numbers, so Construct's colour
  // helpers are the text that composes and takes them apart. `rgb(255, 136, 51)` is the engine's
  // own `#ff8833`, which is what a field like a light's colour already holds.
  rgb: [3, 3, (r, g, b) => colourText([channel(r), channel(g), channel(b)])],
  rgba: [4, 4, (r, g, b, a) => colourText([channel(r), channel(g), channel(b), alphaChannel(a)])],
  colorr: [1, 1, c => colourChannels(c)[0]],
  colorg: [1, 1, c => colourChannels(c)[1]],
  colorb: [1, 1, c => colourChannels(c)[2]],
  colora: [1, 1, c => colourChannels(c)[3]],
  colorlerp: [3, 3, (from, to, t) => {
    const a = colourChannels(from), b = colourChannels(to), x = numeric(t);
    if (x < 0 || x > 1) throw new Error('colorlerp needs a mix between 0 and 1');
    return colourText(a.map((channel, index) => channel + (b[index] - channel) * x));
  }],
  regexreplace: [4, 4, (s, pattern, flags, replacement) => {
    const regex = compileRegex(pattern, withGlobal(flags));
    regex.lastIndex = 0;
    return text(s).replace(regex, text(replacement));
  }],
};
// `acsvar("map", 2)` reads a compiled script's variable: the level's own store, not a copy.
const references = { global: 1, local: 1, object: 2, property: 2, player: 1, setting: 1, count: 1, parameter: 1, acsvar: 2, acsflat: 2, acsarray: 3,
  // A project array: named like a variable, indexed by row and column. `arrayrows`/`arraycolumns`
  // give its size, so a loop over a grid can ask instead of hard-coding the numbers.
  array: 3, arrayrows: 1, arraycolumns: 1,
  // A layer's own look, by id or by name. The manual's `LayerScale`, `LayerOpacity` and the
  // parallax pair, which a rule can read to keep something in step with the background.
  layerparallaxx: 1, layerparallaxy: 1, layeropacity: 1, layerscale: 1,
  layerscrollx: 1, layerscrolly: 1, layerelevation: 1,
  // A dictionary's value by key, and the questions a rule asks about it. A missing key reads as
  // an empty string, which is the manual's answer.
  dictionary: 2, dictionaryhaskey: 2, dictionarykeycount: 1, dictionarykeyat: 2,
  // JSON text, read at a path. The text may be any expression — a variable holding a document a
  // level loaded — so only the call shapes are checked here.
  jsonget: 2, jsonhas: 2, jsoncount: 2, jsonkeys: 2, jsonvalid: 1 };
/**
 * Reads that ask the running level a question, the way a compiled script's `GetActorZ`,
 * `GetActorProperty` and `GetSectorFloorZ` do. Their name argument is a literal (a property,
 * a surface), everything before it is a value the rule computes.
 */
const hostedReads = { acsactor: 2, acsactorproperty: 2, acssectorz: 4 };
/**
 * The properties an expression can read.
 *
 * `shared/instance-properties.js` owns the list, so a property added for the picking conditions is
 * readable here in the same commit — a comparison, a variable assignment and a pick all answer
 * the same question the same way.
 */
const properties = new Set(INSTANCE_PROPERTY_NAMES);
// The stats a `player("stat")` expression may name are exactly the ones the runtime state carries;
// deriving from `player-state.js` keeps a stat from validating here and then being undefined in play.
const playerStats = new Set(PLAYER_STATS);
export function expressionContext(project, event, state, dt = 0, { selection } = {}) {
  const entities = () => state?.entities || project.map.entities;
  // A missile is not a map entity - `pickedInstances` says the same - so `for each projectile` makes
  // the missile the rule's `$self`, and an expression naming `$self` has to be able to find it. The
  // command side already resolves a missile owner; this is the same answer for a property read.
  const instances = () => state?.projectiles?.length ? [...entities(), ...state.projectiles] : entities();
  function targets(id, picks = state?.picks) {
    if (id === '$self') {
      // No owner and no for-each type means there is no object context at all: that is the authoring
      // mistake validation refuses. A context that exists but whose instance is gone - removed
      // earlier in this rule, or a missile in flight - answers nothing, so the actions after it
      // still finish, exactly as `count` of a destroyed instance answers zero.
      if (!event.ownerId && !event.forEachType) throw new Error(`Expression references unknown object/context: ${id}`);
      return event.ownerId
        ? instances().filter(e => e.id === event.ownerId)
        : instances().filter(e => e.type === event.forEachType);
    }
    const byId = entities().filter(e => e.id === id);
    if (byId.length) return byId;
    if (state && project.map.entities.some(entity => entity.id === id)) return [];
    // An expression may also name the object *type*, and then it reads whatever the rule picked,
    // which is how `Enemy.X()` behaves in GDevelop. A type with nothing left answers zero rather
    // than failing, so only a name that is neither an instance nor a known type is refused.
    if (INSTANCE_PICKABLE_TYPES.includes(id)) {
      const picked = picks?.get(id);
      return entities().filter(e => e.type === id && (!picked || picked.has(e.id)));
    }
    throw new Error(`Expression references unknown object/context: ${id}`);
  }
  /**
   * A function parameter: read from the innermost call while one is running, and checked against
   * the function the rule belongs to while the rule is being validated.
   */
  function parameter(name) {
    const scope = state?.functionStack?.at(-1);
    if (scope) {
      if (!Object.hasOwn(scope.variables, name))
        throw new Error(`Unknown function parameter: ${name}`);
      return scope.variables[name];
    }
    const fn = event?.functionId ? (project.functions || []).find(item => item.id === event.functionId) : null;
    if (!fn) return 0;
    const declared = (fn.parameters || []).find(item => item.name === name);
    if (!declared) throw new Error(`Function ${fn.name} has no parameter called ${name}`);
    return declared.initial ?? (declared.type === 'text' ? '' : 0);
  }
  function variable(record, name) {
    if (forbidden.has(name) || !Object.hasOwn(record, name)) throw new Error(`Expression references unknown variable: ${name}`);
    return record[name];
  }
  /**
   * A dictionary, read the way a rule writes it: `dictionary("story", "seen_intro")`. The live
   * record is the runtime's, so a value a rule wrote earlier in the same frame is already there;
   * with no game running the authored project answers, which is what the editor previews.
   */
  function dictionaryValue(kind, args) {
    const dictionaries = state?.dictionaries || authoredDictionaries();
    const name = String(args[0]);
    if (kind === 'dictionarykeycount') return dictionaryKeyCount(dictionaries, name);
    if (kind === 'dictionarykeyat') return dictionaryKeyAt(dictionaries, name, args[1]);
    if (kind === 'dictionaryhaskey') return hasDictionaryKey(dictionaries, name, String(args[1]));
    return readDictionaryValue(dictionaries, name, String(args[1]));
  }
  /** A JSON document read at a path, parsed once per distinct string by `shared/json.js`. */
  function jsonValue(kind, args) {
    if (kind === 'jsonvalid') return isValidJson(String(args[0]));
    const document = parseJsonDocument(String(args[0]));
    if (kind === 'jsonhas') return jsonPathHas(document, args[1]);
    if (kind === 'jsoncount') return jsonPathCount(document, args[1]);
    if (kind === 'jsonkeys') return jsonPathKeys(document, args[1]);
    return jsonPathGet(document, args[1]);
  }
  function authoredDictionaries() {
    return Object.fromEntries(Object.entries(project.dictionaries || {})
      .map(([name, dictionary]) => [name, dictionary.entries || {}]));
  }
  /**
   * A world layer's setting, named by id or by name: the manual's layer expressions, over the
   * layers the World layers panel edits. A layer that does not exist is refused while the rule is
   * being written rather than answering zero in play.
   */
  function layerValue(kind, name) {
    const wanted = String(name ?? 'default').trim().toLowerCase();
    const layer = (project.worldLayers || []).find(item => item.id.toLowerCase() === wanted
      || String(item.name || '').toLowerCase() === wanted);
    if (!layer) throw new Error(`Expression names an unknown layer: ${name}`);
    const settings = { ...LAYER_DEFAULTS, ...layer };
    const field = { layerparallaxx: 'parallaxX', layerparallaxy: 'parallaxY', layeropacity: 'opacity',
      layerscale: 'scale', layerscrollx: 'scrollX', layerscrolly: 'scrollY', layerelevation: 'elevation' }[kind];
    return Number(settings[field]) || 0;
  }
  /**
   * `Functions.Name(args)` — a call into the project's own functions from inside an expression.
   *
   * Validation answers 0 and only checks the name and the count, because a function is not run
   * while a rule is being edited. In play the runtime lends `state.expressionFunctions`, which runs
   * the function's rules and hands back what `setReturnValue` left, the same value the
   * `callFunction` action stores.
   */
  function functionCall(name, args, { validate } = {}) {
    const wanted = name.slice('Functions.'.length).toLowerCase();
    const fn = (project.functions || []).find(item => item.name.toLowerCase() === wanted);
    if (!fn) throw new Error(`Expression calls an unknown function: ${name}`);
    const declared = (fn.parameters || []).length;
    if (args.length > declared)
      throw new Error(`${fn.name} takes ${declared} parameter${declared === 1 ? '' : 's'}, not ${args.length}`);
    // An asynchronous function finishes after its caller has moved on, so it has no value to read.
    if (fn.asynchronous) throw new Error(`${fn.name} is asynchronous and has no value to read`);
    if (validate) return 0;
    if (!state?.expressionFunctions) throw new Error(`${fn.name} cannot be called before the game runs`);
    return state.expressionFunctions(fn, args);
  }
  return {
    time: state?.time ?? 0, dt,
    functionCall,
    // The clock reads that ignore the time scale: what the browser measured, not what the game ran.
    // These are getters because an action earlier in the same list can change the scale: a rule
    // that sets it and then reads it must see the value it just set.
    get wallclocktime() { return state?.wallTime ?? 0; },
    get wallclockdt() { return state?.wallDt ?? dt; },
    get timescale() { return Number.isFinite(state?.timeScale) ? state.timeScale : 1; },
    get tickcount() { return state?.ticks ?? 0; },
    /** The counter of the loop being iterated; 0 outside any loop. */
    loopIndex(name) {
      const stack = state?.loopStack || [];
      for (let index = stack.length - 1; index >= 0; index--)
        if (!name || stack[index].name === name) return stack[index].value;
      return 0;
    },
    random: () => {
      if (!state) return .5;
      state.randomSeed = (Math.imul(state.randomSeed, 1664525) + 1013904223) >>> 0;
      return state.randomSeed / 4294967296;
    },
    reference(kind, args) {
      if (kind === 'parameter') return parameter(String(args[0]));
      if (kind === 'setting') {
        if (!Object.hasOwn(GAME_SETTINGS, args[0])) throw new Error(`Unknown setting expression: ${args[0]}`);
        return state ? state.settings[args[0]] : GAME_SETTINGS[args[0]].value;
      }
      if (hostedReads[kind]) {
        const host = state?.scripts?.host;
        if (!host) return 0;
        // The property index is a number; slicing the last argument off dropped it and asked for
        // `getActorProperty(tid, null)`.
        if (kind === 'acsactorproperty') return host.getActorProperty(Number(args[0]) || 0, Number(args[1]) || 0, 'player') | 0;
        const name = String(args[args.length - 1]);
        const numbers = args.slice(0, -1).map(value => Number(value) || 0);
        if (kind === 'acsactor') return host.getActor(numbers[0], name, 'player') | 0;
        return host.getSectorZ(numbers[0], numbers[1], numbers[2], name === 'ceiling') | 0;
      }
      if (kind.startsWith('layer')) return layerValue(kind, args[0]);
      if (kind.startsWith('dictionary')) return dictionaryValue(kind, args);
      if (kind.startsWith('json')) return jsonValue(kind, args);
      if (kind === 'acsvar') return readAcsVariable(state, args[0], Number(args[1]) || 0);
      if (kind === 'acsflat') return readAcsString(state, args[0], Number(args[1]) || 0);
      if (kind === 'acsarray') return readAcsArray(state, args[0], Number(args[1]) || 0, Number(args[2]) || 0);
      // The live arrays when a game is running, the authored grid otherwise: the designer's preview
      // reads real values before Play has started.
      if (kind === 'array') {
        // A computed index has no value while the rule is being written, and `readArrayCell` refuses
        // anything that is not a number. Coercing with `Number(value) || 0` read cell (0, 0) for a
        // text or boolean index - a cell the rule never named - so the value is passed through and
        // only a literal index is read at authoring time.
        if (args.slice(1).some(value => value === undefined)) return 0;
        return readArrayCell(state?.arrays ?? project.arrays, args[0], args[1], args[2]);
      }
      if (kind === 'arrayrows' || kind === 'arraycolumns') {
        const shape = arrayShape(state?.arrays ?? project.arrays, args[0]);
        return kind === 'arrayrows' ? shape.rows : shape.columns;
      }
      if (kind === 'global') return variable(state?.variables || project.variables, args[0]);
      if (kind === 'player') {
        if (!playerStats.has(args[0])) throw new Error(`Unknown player expression stat: ${args[0]}`);
        return state ? state.playerStats[args[0]] : 0;
      }
      if (kind === 'count') return targets(args[0], selection ?? state?.picks).length;
      const list = targets(kind === 'local' ? '$self' : args[0]), name = kind === 'local' ? args[0] : args[1];
      if (kind === 'property') {
        if (!properties.has(name)) throw new Error(`Unknown object expression property: ${name}`);
        // The first matching instance answers: this is how GDevelop's `Enemy.X()` behaves when
        // several are picked, and a rule that needs a specific one picks it first.
        return readInstanceProperty(project, state, list[0] ?? null, name);
      }
      const values = list.map(entity => variable(entity.variables || {}, name));
      if (!values.length) {
        const authored = targetsForValidation(kind === 'local' ? '$self' : args[0]);
        const initial = authored.map(entity => variable(entity.variables || {}, name));
        if (!initial.length) throw new Error(`Expression references unknown variable: ${name}`);
        return typeof initial[0] === 'string' ? '' : typeof initial[0] === 'boolean' ? false : 0;
      }
      if (values.some(v => typeof v !== typeof values[0])) throw new Error(`Object variable types differ between instances: ${name}`);
      return values[0];
    },
  };
  function targetsForValidation(id) {
    if (id === '$self') return project.map.entities.filter(entity => event.ownerId ? entity.id === event.ownerId : entity.type === event.forEachType);
    const byId = project.map.entities.filter(entity => entity.id === id);
    return byId.length ? byId : project.map.entities.filter(entity => entity.type === id);
  }
}
const FUNCTION_CALL = /^Functions\.[A-Za-z_][A-Za-z0-9_]*$/;
function checkCall(node, context) {
  // A call into the project's own functions has no fixed arity here: the sheet is asked, and it
  // answers from the function the author declared.
  if (FUNCTION_CALL.test(node.name)) {
    if (!context?.functionCall) throw new Error(`${node.name} needs the project to say what it is`);
    context.functionCall(node.name, node.args.map(arg => arg.value), { validate: true });
    return;
  }
  if (forbidden.has(node.name) || !Object.hasOwn(functions, node.name) && !Object.hasOwn(textFunctions, node.name) &&
    !Object.hasOwn(references, node.name) && !Object.hasOwn(hostedReads, node.name) &&
    !Object.hasOwn(variadic, node.name) && node.name !== 'random') throw new Error(`Unknown expression function: ${node.name}`);
  const definition = functions[node.name] || textFunctions[node.name];
  const count = references[node.name] || hostedReads[node.name];
  // `random(x)` and `random(a,b)` take one or two; `choose` and `chooseindex` take as many as the
  // author likes, because their point is a list.
  const min = count || (node.name === 'random' ? 1 : variadic[node.name]?.[0] ?? definition?.[0]);
  const max = count || (node.name === 'random' ? 2 : variadic[node.name]?.[1] ?? definition?.[1]);
  if (min === undefined || node.args.length < min || node.args.length > max) throw new Error(`Unknown function or invalid argument count: ${node.name}`);
  // A regular expression written as a literal is checked when the rule is validated, so a typo is
  // reported in the editor instead of throwing on the first frame the rule runs.
  if (node.name.startsWith('regex') && node.args[1]?.op === 'literal' && typeof node.args[1].value === 'string')
    compileRegex(node.args[1].value, node.args[2]?.op === 'literal' ? node.args[2].value : '');
  // `acsactorproperty(tid, index)` takes two numbers: the property is an index, not a name, so it
  // is not one of the reads whose last argument is a literal.
  if (hostedReads[node.name] && node.name !== 'acsactorproperty') {
    const name = node.args[node.args.length - 1];
    if (name?.op !== 'literal' || typeof name.value !== 'string')
      throw new Error(`${node.name} needs a literal name as its last argument`);
    if (node.name === 'acsactor' && !ACTOR_VALUE_KINDS.includes(name.value))
      throw new Error(`acsactor names one of: ${ACTOR_VALUE_KINDS.join(', ')}`);
    if (node.name === 'acssectorz' && !['floor', 'ceiling'].includes(name.value))
      throw new Error('acssectorz names "floor" or "ceiling"');
    return;
  }
  if (node.name === 'acsvar' || node.name === 'acsflat') {
    const [scope, index] = node.args;
    if (scope?.op !== 'literal' || !['map', 'world', 'global'].includes(scope.value))
      throw new Error(`${node.name} requires a scope: "map", "world" or "global"`);
    if (index?.op !== 'literal' || typeof index.value !== 'number')
      throw new Error(`${node.name} requires a literal variable index`);
    return;
  }
  if (node.name === 'acsarray') {
    const [scope, id, index] = node.args;
    if (scope?.op !== 'literal' || !['script', 'map', 'world', 'global'].includes(scope.value))
      throw new Error('acsarray requires a scope: "script", "map", "world" or "global"');
    if (id?.op !== 'literal' || typeof id.value !== 'number')
      throw new Error('acsarray requires a literal array number');
    if (!index) throw new Error('acsarray requires an element index');
    return;
  }
  // An array is named literally, but its row and column may be computed: walking a grid with a
  // counter is the point of having one, so only the name is required to be a literal.
  if (node.name === 'array') {
    if (node.args[0]?.op !== 'literal' || typeof node.args[0].value !== 'string')
      throw new Error('array needs a literal quoted array name');
    return;
  }
  // A JSON read whose document is a literal is parsed while the rule is written: a broken document
  // in the sheet is a typo to report now, not a game that stops the first time the rule runs.
  if (['jsonget', 'jsonhas', 'jsoncount', 'jsonkeys', 'jsonvalid'].includes(node.name)) {
    if (node.args[0]?.op === 'literal' && typeof node.args[0].value === 'string') {
      if (node.name === 'jsonvalid') isValidJson(node.args[0].value);
      else parseJsonDocument(node.args[0].value);
    }
    return;
  }
  // A dictionary is named literally; its key may be computed, because building a key from a
  // counter is the point of having one — `dictionary("story", "chapter_" & number(n))`.
  if (['dictionary', 'dictionaryhaskey', 'dictionarykeyat', 'dictionarykeycount'].includes(node.name)) {
    if (node.args[0]?.op !== 'literal' || typeof node.args[0].value !== 'string')
      throw new Error(`${node.name} needs a literal quoted dictionary name`);
    return;
  }
  // `acsactorproperty(tid, index)` and `acsarray(index, row, column)` name what they read with
  // numbers, so they are not part of the "literal quoted name" rule.
  if (count && node.name !== 'acsactorproperty' && node.args.some(arg => arg.op !== 'literal' || typeof arg.value !== 'string'))
    throw new Error(`${node.name} references require literal quoted names`);
}

export function expressionObjectReferences(value) {
  const found = [];
  function visit(node) {
    if (node.op === 'call') {
      if (['object', 'property', 'count'].includes(node.name)) {
        checkCall(node);
        const { value: id, start, end } = node.args[0];
        found.push({ id, start, end });
      }
      node.args.forEach(visit);
    } else if (node.op === 'unary') visit(node.value);
    else if (node.op === 'binary') { visit(node.left); visit(node.right); }
    else if (node.op === 'if') { visit(node.condition); visit(node.yes); visit(node.no); }
  }
  visit(parseExpression(value.expr));
  return found;
}

export function rewriteExpressionObjects(value, mapping) {
  let source = value.expr;
  for (const { id, start, end } of expressionObjectReferences(value).reverse()) {
    if (!mapping.has(id)) continue;
    source = source.slice(0, start) + JSON.stringify(mapping.get(id)) + source.slice(end);
  }
  return source === value.expr ? value : { expr: source };
}

export function validateExpression(value, context) {
  if (!isExpression(value)) throw new Error('Expression must be {expr: "expression text"}');
  const tree = parseExpression(value.expr);
  function visit(node) {
    if (node.op === 'literal') return;
    if (node.op === 'symbol') {
      if (!['time', 'dt', 'pi', 'e', 'true', 'false', 'newline', 'wallclocktime', 'wallclockdt',
        'timescale', 'tickcount', 'fps'].includes(node.name))
        throw new Error(`Unknown expression symbol: ${node.name}`);
    } else if (node.op === 'call') {
      checkCall(node, context); node.args.forEach(visit);
      // A reference whose arguments are computed cannot be checked against the project while it is
      // being written — the runtime still checks it — and asking anyway used to pass `undefined`
      // into the reader and refuse a perfectly good expression.
      if (references[node.name] && node.args.every(arg => arg.op === 'literal'))
        context.reference(node.name, node.args.map(arg => arg.value));
    } else if (node.op === 'unary') visit(node.value);
    else if (node.op === 'binary') { visit(node.left); visit(node.right); }
    else { visit(node.condition); visit(node.yes); visit(node.no); }
  }
  visit(tree);
}
export function evaluateExpression(value, context) {
  const evaluate = node => {
    let result;
    if (node.op === 'literal') result = node.value;
    else if (node.op === 'symbol') {
      if (!Object.hasOwn({ time: 0, dt: 0, pi: 0, e: 0, true: 0, false: 0, newline: 0,
        wallclocktime: 0, wallclockdt: 0, timescale: 0, tickcount: 0, fps: 0 }, node.name))
        throw new Error(`Unknown expression symbol: ${node.name}`);
      result = { time: context.time, dt: context.dt, pi: Math.PI, e: Math.E, true: true, false: false,
        newline: '\n', wallclocktime: context.wallclocktime, wallclockdt: context.wallclockdt,
        timescale: context.timescale, tickcount: context.tickcount,
        // The frame rate the browser is actually delivering, which no scale changes.
        fps: context.wallclockdt > 0 ? Math.round(1 / context.wallclockdt) : 0 }[node.name];
      if (node.name === 'fps') result = context.wallclockdt > 0 ? Math.round(1 / context.wallclockdt) : 0;
    } else if (node.op === 'call') {
      checkCall(node, context);
      const args = node.args.map(evaluate);
      if (FUNCTION_CALL.test(node.name)) result = context.functionCall(node.name, args, { validate: false });
      else if (references[node.name] || hostedReads[node.name]) result = context.reference(node.name, args);
      else if (node.name === 'random') {
        if (args.length === 1) {
          const limit = numeric(args[0]);
          if (limit < 0) throw new Error('random(x) needs a positive limit');
          result = context.random() * limit;
        } else {
          const [min, max] = args.map(numeric); if (min > max) throw new Error('random minimum exceeds maximum');
          result = min + context.random() * (max - min);
        }
      } else if (node.name === 'LoopIndex') {
        // Construct's spelling, with capitals: the innermost loop's counter, or a named loop's.
        if (args.length && typeof args[0] !== 'string') throw new Error('LoopIndex(name) needs the loop name as text');
        result = context.loopIndex(args[0]);
      } else if (node.name === 'choose') {
        // A list of parameters, picked at random: numbers and text may be mixed, so the arguments
        // are not coerced to numbers the way a maths function's are.
        if (!args.length) throw new Error('choose needs at least one parameter');
        result = args[Math.min(args.length - 1, Math.floor(context.random() * args.length))];
      } else if (node.name === 'chooseindex') {
        const [index, ...values] = args;
        if (!values.length) throw new Error('chooseindex needs a value to choose');
        scalar(values[Math.min(values.length - 1, Math.max(0, Math.trunc(numeric(index))))]);
        result = values[Math.min(values.length - 1, Math.max(0, Math.trunc(numeric(index))))];
      } else {
        const definition = functions[node.name] || textFunctions[node.name];
        result = definition[2](...(functions[node.name] ? args.map(numeric) : args));
      }
    } else if (node.op === 'unary') {
      const v = evaluate(node.value);
      result = node.operator === '!' ? !boolean(v) : node.operator === '-' ? -numeric(v) : numeric(v);
    } else if (node.op === 'if') result = evaluate(boolean(evaluate(node.condition)) ? node.yes : node.no);
    else {
      const a = evaluate(node.left), op = node.operator;
      if (op === '&&') result = boolean(a) && boolean(evaluate(node.right));
      else if (op === '||') result = boolean(a) || boolean(evaluate(node.right));
      else {
        const b = evaluate(node.right);
        if (op === '&') result = String(a) + String(b);
        else if (op === '==' || op === '!=') result = op === '==' ? a === b : a !== b;
        else if (['<', '<=', '>', '>='].includes(op)) {
          if (typeof a !== typeof b || !['number', 'string'].includes(typeof a)) throw new Error('Comparison requires matching numbers or text');
          result = op === '<' ? a < b : op === '<=' ? a <= b : op === '>' ? a > b : a >= b;
        } else {
          numeric(a); numeric(b);
          if (['/', '%'].includes(op) && b === 0) throw new Error('Expression division by zero');
          result = op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : op === '/' ? a / b : op === '%' ? a % b : a ** b;
        }
      }
    }
    return scalar(result);
  };
  return evaluate(parseExpression(value.expr));
}
