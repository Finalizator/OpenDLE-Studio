/**
 * Map scripts: a level's ACS module wired to the native runtime.
 *
 * This is the single place where compiled ACS meets live game state. It owns the
 * interpreter, runs OPEN/ENTER scripts when the level starts, ticks the module at
 * Doom's 35 Hz, executes linedef specials the player activates, and gives the ACS
 * host functions (prints, doors, teleports, spawns, inventory, damage) native
 * implementations instead of engine-specific stubs.
 */

import { decompileScript } from './acs-decompile.js';
import { createAcsVm, createProgram, startScript, startScriptsOfKind, tickAcs, terminateScript, suspendScript,
  parseBehavior, describeBehavior, disassemble, scanBehavior, instructionAt } from './acs.js';
import { executeSpecial, specialName, unsupportedSpecials } from './line-specials.js';
import { buildAcsModule, appendCode, moduleParts } from './acs-module.js';
import { compileAcsSource } from './acs-source.js';
import { morphEntity, unmorphEntity, morphTarget } from './morph.js';
import { bindCameraTexture } from './cameratextures.js';
import { requestSky } from './sky.js';
import { addAmmo } from './player-state.js';
import { soundEvent, sectorSoundPosition, floorAt, launchProjectile, damagePlayer } from './combat.js';
import { NORM_FORWARD, NORM_SIDE, resetMomentum } from './player-motion.js';
import { sectorAt } from './sectors.js';
import { actorForThing } from './actors.js';
import { doomThings, DOOM_SPAWN_NUMBERS } from './doom-assets.js';
import { VANILLA_THINGS } from './dehacked.js';
import { projectActorIndex, hurtActor } from './actor-runtime.js';
import { registerSpawnedEntity } from './level-tally.js';

const EDITOR_NUMBERS = new Map(Object.entries(VANILLA_THINGS).map(([number, name]) => [name.toLowerCase(), Number(number)]));
/** The editor number of a stock class, so a project without actor records can still spawn it. */
const editorNumber = name => EDITOR_NUMBERS.get(String(name || '').toLowerCase()) || 0;

const TIC_RATE = 35;

/** Inventory names ACS scripts use, mapped onto the runtime's own slots. */
const AMMO_NAMES = { clip: 'bullets', bullets: 'bullets', shell: 'shells', shells: 'shells', rocketammo: 'rockets',
  rockets: 'rockets', cell: 'cells', cells: 'cells' };
const WEAPON_NAMES = { fist: 'fist', chainsaw: 'chainsaw', pistol: 'pistol', shotgun: 'shotgun',
  supershotgun: 'superShotgun', chaingun: 'chaingun', rocketlauncher: 'rocketLauncher', plasmarifle: 'plasmaRifle',
  bfg9000: 'bfg' };
const KEY_NAMES = { bluecard: 'blueCard', yellowcard: 'yellowCard', redcard: 'redCard', blueskull: 'blueSkull',
  yellowskull: 'yellowSkull', redskull: 'redSkull', bluekey: 'blueCard', yellowkey: 'yellowCard', redkey: 'redCard' };
const ARMOR_NAMES = { greenarmor: 100, bluearmor: 200, armor: 100 };
// Each health item's amount and the most it heals to (Health.MaxAmount, 0 meaning the player's 100).
const HEALTH_NAMES = { stimpack: [10, 100], medikit: [25, 100], healthbonus: [1, 200], soulsphere: [100, 200], megasphere: [200, 200] };

export function encodeBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64');
}

export function decodeBase64(text) {
  if (typeof atob === 'function') {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }
  return new Uint8Array(Buffer.from(text, 'base64'));
}

// Parsing is pure, so programs are cached by content: campaign levels share a
// project object that the editor replaces on every edit.
const programCache = new Map();

/**
 * The level's ACS program: its own BEHAVIOR module (load index 0) plus every
 * `LOADACS` library in the order the game loads them.
 */
export function programFor(project) {
  const scripts = project?.mapScripts;
  if (!scripts || (!scripts.data && !scripts.libraries?.length)) return null;
  const libraries = scripts.libraries || [];
  const key = [scripts.data || '', ...libraries.map(library => `${library.name}\u0000${library.data}`)].join('\u0001');
  const cached = programCache.get(key);
  if (cached) return cached;
  const entries = [];
  if (scripts.data) entries.push({ name: 'BEHAVIOR', bytes: decodeBase64(scripts.data) });
  for (const library of libraries) entries.push({ name: library.name, bytes: decodeBase64(library.data) });
  const program = createProgram(entries);
  if (programCache.size > 16) programCache.clear();
  programCache.set(key, program);
  return program;
}

/** Kept for callers that only need the map's own module. */
export function behaviorFor(project) {
  return programFor(project)?.primary ?? null;
}

/**
 * Builds the importer's view of a level's ACS: the encoded modules plus a
 * summary the editor, MCP tools and validation can use without decoding.
 */
export function describeMapScripts(bytes, libraries = []) {
  const entries = [];
  if (bytes) entries.push({ name: 'BEHAVIOR', bytes });
  for (const library of libraries) entries.push({ name: library.name, bytes: library.bytes });
  const program = createProgram(entries);
  const scan = scanBehavior(program);
  const specials = collectSpecials(program);
  const loaded = new Set(program.modules.map(entry => entry.name.toLowerCase()));
  const missingImports = [];
  for (const { name, module } of program.modules) {
    for (const required of module.requiredLibraries || []) {
      if (!loaded.has(required.toLowerCase())) missingImports.push(`${name} needs ${required}`);
    }
  }
  return {
    mapScripts: {
      format: program.primary?.format ?? 'little',
      ...(bytes ? { data: encodeBase64(bytes) } : {}),
      ...(libraries.length ? { libraries: libraries.map(library => ({ name: library.name, data: encodeBase64(library.bytes) })) } : {}),
    },
    summary: describeBehavior(program),
    program,
    unsupportedOpcodes: scan.unsupported,
    missingLibraries: missingImports,
    specials,
    unsupported: unsupportedSpecials(specials),
  };
}

/**
 * The key a script's source is stored under: the module it lives in, then its number or name.
 * A library's key keeps the library's name, so two modules may each own a `script 5`.
 */
export function scriptSourceKey(entry) {
  const library = entry.moduleName && entry.moduleName !== 'BEHAVIOR';
  return `${library ? `lib:${entry.moduleName}` : 'map'}:${entry.name ?? entry.number}`;
}

/** A module is the map's own when the project carries a BEHAVIOR lump, whatever load order says. */
function moduleOf(project, program, libraryName) {
  if (libraryName) {
    return program?.modules.find(entry => entry.name.toLowerCase() === libraryName.toLowerCase())?.module || null;
  }
  return project?.mapScripts?.data ? program?.primary || null : null;
}

/** Every script a level runs, with the source the editor keeps for it, if any. */
export function mapScriptEntries(project) {
  const program = programFor(project);
  if (!program) return [];
  const sources = project?.mapScripts?.sources || {};
  return program.scripts.map(entry => ({
    key: scriptSourceKey(entry),
    moduleIndex: entry.moduleIndex ?? 0,
    moduleName: entry.moduleName,
    library: Boolean(entry.moduleName && entry.moduleName !== 'BEHAVIOR'),
    module: entry.moduleName && entry.moduleName !== 'BEHAVIOR' ? `library ${entry.moduleName}` : 'the map',
    number: entry.number,
    name: entry.name ?? null,
    type: entry.type,
    argCount: entry.argCount || 0,
    address: entry.address,
    source: typeof sources[scriptSourceKey(entry)] === 'string' ? sources[scriptSourceKey(entry)] : null,
  }));
}

/** The header a script is written with, so the editor opens on something that compiles. */
export function scriptSourceStub({ name, number, type, argCount, moduleName }) {
  const header = name ? `script "${name}" ${type.toUpperCase()}` : `script ${number} ${type.toUpperCase()}`;
  const params = argCount ? `(${Array.from({ length: argCount }, (_, index) => `int arg${index + 1}`).join(', ')})` : '';
  return [
    `// ${moduleName} script ${name ?? number}, ${type}.`,
    '// Compile replaces this script inside the level’s compiled module; the other scripts',
    '// in that module are untouched. Builtins and line specials are listed in the editor.',
    `${header}${params}`,
    '{',
    '    ',
    '}',
    '',
  ].join('\n');
}

/**
 * Compiles one script and writes it back into the level.
 *
 * The module keeps its own p-code and every address in it: the new script is appended after
 * it, so a level whose other scripts were imported still runs them. A level with no ACS at
 * all gets a fresh module.
 */
export function compileScriptSource(project, key, text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('The script is empty');
  const separator = key.lastIndexOf(':');
  if (separator < 0) throw new Error(`"${key}" is not a script key`);
  const target = key.slice(0, separator), selector = key.slice(separator + 1);
  const libraryName = target.startsWith('lib:') ? target.slice(4) : null;
  const program = programFor(project);
  const module = moduleOf(project, program, libraryName);
  const sources = { ...(project?.mapScripts?.sources || {}) };
  sources[key] = text;

  if (!module) {
    // Nothing to patch: the source is the module. Named scripts are numbered by their slot.
    const compiled = compileAcsSource(text, { baseAddress: 8, selector: selector || null });
    const named = compiled.scripts.map((script, index) => ({
      ...script,
      number: script.number ?? -(compiled.scripts.filter((other, at) => other.name && at <= index).length),
    }));
    const bytes = buildAcsModule({
      data: compiled.code,
      scripts: named.map(script => ({ number: script.number, name: script.name ?? undefined, type: script.type,
        argCount: script.argCount, address: script.address, varCount: script.varCount })),
      functions: compiled.functions,
      functionNames: compiled.functionNames.filter(Boolean),
      strings: compiled.strings,
    });
    const next = { ...(project?.mapScripts || {}), format: 'little', sources };
    if (libraryName) {
      const libraries = [...(next.libraries || [])];
      const existing = libraries.findIndex(entry => entry.name.toLowerCase() === libraryName.toLowerCase());
      const entry = { name: libraryName, data: encodeBase64(bytes) };
      if (existing >= 0) libraries[existing] = entry; else libraries.push(entry);
      next.libraries = libraries;
    } else next.data = encodeBase64(bytes);
    return { mapScripts: next, warnings: compiled.warnings, script: named[0] ?? null };
  }

  const parts = moduleParts(module);
  const compiled = compileAcsSource(text, { baseAddress: module.dataSize, strings: parts.strings,
    functionNames: parts.functionNames, selector });
  const script = compiled.scripts[0];
  if (!script) throw new Error('The source does not define the script being edited');

  const existing = (module.scripts || []).map(entry => ({ ...entry }));
  const keyOf = entry => (entry.name ?? entry.number);
  const at = existing.findIndex(entry => String(keyOf(entry)) === String(selector));
  if (at < 0 && existing.some(entry => String(keyOf(entry)) === String(script.key))) {
    throw new Error(`This module already has a script called ${script.key}`);
  }
  // A named script's slot is encoded as `-number - 1`, so every new name needs the next free
  // negative number: giving them all -1 made `buildAcsModule` overwrite the first name's slot, and
  // the new name then ran the old script's bytecode while the old one vanished from the list.
  const usedNumbers = new Set(existing.map(entry => entry.number));
  const freeNamedNumber = () => { let value = -1; while (usedNumbers.has(value)) value -= 1; usedNumbers.add(value); return value; };
  const replacement = { number: script.number ?? (at >= 0 ? existing[at].number : script.name ? freeNamedNumber() : -1),
    name: script.name ?? undefined,
    type: script.type, argCount: script.argCount, address: script.address, varCount: script.varCount };
  if (at >= 0) existing[at] = replacement; else existing.push(replacement);

  const functions = parts.functions.map(fn => ({ ...fn }));
  for (const fn of compiled.functions) {
    const entry = { argCount: fn.argCount, localCount: fn.localCount, returns: fn.returns ? 1 : 0,
      importNum: 0, address: fn.address };
    if (fn.index < functions.length) functions[fn.index] = entry; else functions.push(entry);
  }

  const bytes = buildAcsModule({
    data: appendCode(module, compiled.code),
    scripts: existing.map(entry => ({ number: entry.number, name: entry.name, type: entry.type,
      argCount: entry.argCount, address: entry.address, varCount: entry.varCount, flags: entry.flags })),
    functions,
    functionNames: compiled.functionNames,
    strings: compiled.strings,
    mapVars: parts.mapVars,
    requiredLibraries: parts.requiredLibraries,
    jumps: parts.jumps,
  });
  const next = { ...(project?.mapScripts || {}), format: 'little', sources };
  if (libraryName) {
    next.libraries = (next.libraries || []).map(entry =>
      (entry.name.toLowerCase() === libraryName.toLowerCase() ? { ...entry, data: encodeBase64(bytes) } : entry));
  } else next.data = encodeBase64(bytes);
  return { mapScripts: next, warnings: compiled.warnings, script: replacement };
}

/** Every line special a program calls through `LSPEC`, for import warnings. */
export function collectSpecials(program) {
  const container = program?.modules ? program : programFor(program);
  if (!container) return [];
  const specials = new Set();
  for (const script of container.scripts) {
    const module = container.modules[script.moduleIndex].module;
    let offset = script.address;
    const seen = new Set();
    while (offset !== null && offset >= 0 && offset < module.dataSize && !seen.has(offset)) {
      seen.add(offset);
      const instruction = instructionAt(module, offset);
      if (!instruction) break;
      const name = instruction.name;
      if (/^LSPEC[1-5]/.test(name) && instruction.operands.length && instruction.operands[0]) specials.add(instruction.operands[0]);
      if (name === 'TERMINATE' || name === 'RETURNVOID' || name === 'RETURNVAL') break;
      offset = instruction.end;
    }
  }
  return [...specials].sort((a, b) => a - b);
}

/** Formats one script's disassembly for the editor and MCP tools. */
export function scriptListing(project, selector) {
  const program = programFor(project);
  if (!program) throw new Error('This level has no ACS scripts');
  return disassemble(program, selector);
}

export function scriptSummary(project) {
  const program = programFor(project);
  if (!program) return null;
  return {
    ...describeBehavior(program),
    scripts: program.scripts.map(script => ({ number: script.number, name: script.name ?? null,
      type: script.type, args: script.argCount, library: script.moduleIndex ? script.moduleName : null })),
    strings: (program.primary?.strings ?? []).slice(0, 64),
  };
}

/**
 * Live ACS for one level.
 *
 * `callbacks` supplies the few things that only the runtime can do: showing a
 * HUD message, finishing the level, and spawning projectiles with the actor
 * system already running.
 */
/** ACS message colours, in the CR_ order the constant numbers use. */
export const HUD_MESSAGE_COLORS = ['#a03020', '#d8c090', '#a0a0a0', '#00a000', '#a06030',
  '#f0d000', '#f00000', '#0000f0', '#f07000', '#ffffff', '#ffff00'];

/**
 * Records a HudMessage the way GZDoom queues them.
 *
 * `id` is what makes a message replaceable: a script that redraws a counter passes the same
 * id every time, and the older copy is dropped instead of piling up. `holdTime` of 0 (or
 * less) means it stays until something replaces it.
 */
function pushHudMessage(state, body) {
  const list = state.acsMessages ||= [];
  const record = {
    id: Number.isFinite(body.id) ? body.id : -1,
    text: String(body.text ?? '').slice(0, 4096),
    x: Number.isFinite(body.x) ? body.x : 0.5,
    y: Number.isFinite(body.y) ? body.y : 0.5,
    color: Number.isFinite(body.color) ? body.color | 0 : 0,
    hold: Number.isFinite(body.holdTime) && body.holdTime > 0 ? body.holdTime : 0,
    type: Number.isFinite(body.type) ? body.type | 0 : 0,
    // How long the fade takes, in seconds (`OptHudMessage`'s fade time, 1.0 when the message has
    // none). Dropping it here forced the renderer to invent a ramp.
    fade: Number.isFinite(body.fade) && body.fade > 0 ? body.fade : 1,
    bold: Boolean(body.bold),
    font: typeof body.font === 'string' ? body.font : null,
    hudWidth: Number.isFinite(body.width) && body.width > 0 ? body.width : 0,
    hudHeight: Number.isFinite(body.height) && Math.abs(body.height) > 0 ? Math.abs(body.height) : 0,
    start: state.time,
  };
  const previous = record.id >= 0 ? list.findIndex(entry => entry.id === record.id) : -1;
  if (previous >= 0) list.splice(previous, 1);
  list.push(record);
  if (list.length > 32) list.splice(0, list.length - 32);
}

/** Drops the messages whose time is up; a menu screen keeps its title forever. */
export function expireHudMessages(state) {
  const list = state.acsMessages;
  if (!list || !list.length) return;
  state.acsMessages = list.filter(entry => !entry.hold || state.time - entry.start < entry.hold);
}

export function createMapScripts(project, state, callbacks = {}) {
  const program = programFor(project);
  const unsupportedSpecialsSeen = new Set();

  const api = {
    program,
    // Exposed so a test can call one host function the way the VM does.
    host: null,
    vm: null,
    active: Boolean(program),
    errors: [],
    unsupportedSpecials: unsupportedSpecialsSeen,
    opened: false,
    acc: 0,
    step,
    activate,
    execute,
    suspend,
    terminate,
    special: (number, args, options) => runSpecial(number, args, options),
    summary: () => scriptSummary(project),
    capture,
    restore,
    globals: captureGlobals,
    restoreGlobals,
  };

  // Radians to a 32-bit binary angle (`angle_t`): one full turn is 2^32.
  const angleToBam = radians => Math.round((radians || 0) / (Math.PI * 2) * 4294967296) | 0;
  const host = {
    // ACS always calls the Hexen special table, whatever format the map's own lines use.
    executeSpecial: (number, args, context = {}) => runSpecial(number, args,
      { line: context.line, backSide: context.backSide, format: 'zdoom',
        activator: context.activator && typeof context.activator === 'object' ? context.activator.id : context.activator }) ?? 0,
    print: (body, { log } = {}) => {
      message(body);
      if (log) state.scriptLog = [...(state.scriptLog || []), body].slice(-50);
    },
    // The VM hands over a HudMessage object (text, position, colour, hold time), not a
    // string. Passing it straight to message() stored the object and the overlay showed
    // "[object Object]" where a title map's title should be.
    hudMessage: (body) => {
      // A plain print is the message overlay; a HudMessage carries a position, a font and a
      // lifetime, which is what a title screen draws its logo with.
      if (typeof body === 'string') { message(body); return; }
      if (body && typeof body.text === 'string' && body.text) pushHudMessage(state, body);
    },
    thingCount: options => countThings(options),
    skill: () => (state.settings?.difficulty || 1) - 1,
    skillName: () => ['I am too young to die', 'Hey, not too rough', 'Hurt me plenty', 'Ultra-Violence',
      'Nightmare!'][Math.min(4, Math.max(0, (state.settings?.difficulty || 3) - 1))],
    levelName: () => state.levelName || project.title,
    mapName: () => state.mapName || '',
    playerName: () => 'Marine',
    levelTime: () => state.time,
    playerHealth: () => state.playerStats.health,
    playerArmor: () => state.playerStats.armor,
    hasKey: key => (state.inventory.keys?.has(key) ? 1 : 0),
    changeFlat: (tag, name, ceiling) => changeFlat(tag, name, ceiling),
    setLineTexture: (tag, side, part, name) => setLineTexture(tag, side, part, name),
    replaceTextures: (from, to, flags) => replaceTextures(from, to, flags),
    setLineBlocking: (tag, mode) => setLineBlocking(tag, mode),
    setLineMonsterBlocking: (tag, on) => setLineMonsterBlocking(tag, on),
    setLineSpecial: (tag, special, args) => setLineSpecial(tag, special, args),
    setThingSpecial: () => {},
    clearLineSpecial: line => clearLineSpecial(line),
    lineRowOffset: line => line?.right?.offsetY || 0,
    setMusic: (name, order) => { if (name) state.musicRequest = { name, order }; },
    // ACS's `SetMusicVolume` is a *relative* scale on the music channel — 1 is normal and it
    // starts there — not the player's own slider. Writing the slider made a script that faded the
    // music out leave the player's saved setting at zero for every level after it.
    setMusicVolume: volume => {
      state.musicScale = Math.max(0, Math.min(1, Number(volume) || 0));
      state.settingsRevision = (state.settingsRevision || 0) + 1;
    },
    changeSky: (first, second) => requestSky(state, first, second),
    setGravity: value => { state.gravity = Number.isFinite(value) ? value : state.gravity; },
    setAirControl: value => { state.airControl = Number.isFinite(value) ? value : state.airControl; },
    sectorDamage: (tag, amount, type, protection, flags = 0) => {
      for (const sector of sectorsTagged(tag)) damageInSector(sector, amount, protection, flags);
    },
    // `SectorSound`/`LocalAmbientSound` play from the sector the script was activated in; only
    // `AmbientSound` is global (GZDoom passes no origin for it, `ATTN_NONE`). Every one of them
    // used to be global, so a scripted machine was as loud at the far end of the map.
    sectorSound: (name, volume, sectorId) => {
      if (name) soundEvent(state, name, Math.max(0, Math.min(1, volume / 127)), sectorId ? sectorSoundPosition(state, sectorId) : undefined);
    },
    // `ThingSound` plays at *every* thing carrying the tid (`Level->GetActorIterator`), and at
    // nothing at all when no thing does: the unmatched case used to fall through to an
    // unpositioned — that is, map-wide — sound.
    thingSound: (tid, name, volume, activator) => {
      if (!name) return;
      const gain = Math.max(0, Math.min(1, volume / 127));
      if (!tid) {
        const source = activator && activator !== 'player'
          ? state.entities.find(entity => entity.id === activator || String(entity.id) === String(activator)) : state.player;
        soundEvent(state, name, gain, source || undefined);
        return;
      }
      for (const entity of state.entities) if (entity.tid === tid) soundEvent(state, name, gain, entity);
    },
    spawn: options => spawnThing(options),
    spawnSpot: options => {
      const spots = state.entities.filter(entity => options.spot && entity.tid === options.spot);
      let spawned = 0;
      for (const spot of spots) {
        if (spawnThing({ ...options, x: spot.x, y: spot.y, angle: options.facing ? spot.angle : options.angle })) spawned++;
      }
      return spawned;
    },
    projectile: options => launchFromThing(options),
    getActor: (tid, kind, activator) => getActorValue(tid, kind, activator),
    setActorPosition: (tid, x, y, z, fog, activator) => setActorPosition(tid, x, y, z, fog, activator),
    setActorAngle: (tid, angle, activator) => setActorAngle(tid, angle, activator),
    getActorProperty: (tid, property, activator) => actorProperty(tid, property, activator),
    // MorphActor turns players into `playerClass` and everything else into `monsterClass`,
    // and a tid names every thing that carries it.
    morphActor: (tid, playerClass, duration, style, activator, monsterClass = playerClass) => {
      const targets = tid ? state.entities.filter(entity => entity.tid === tid) : [morphTarget(state, 0, activator)];
      let changes = 0;
      for (const entity of targets.filter(Boolean)) {
        const className = entity.type === 'player' ? playerClass : monsterClass;
        if (className && morphEntity(project, state, entity, className, { duration, style })) changes++;
      }
      return changes;
    },
    unmorphActor: (tid, force, activator) => unmorphEntity(project, state, morphTarget(state, tid, activator), Boolean(force)),
    setCameraToTexture: (tid, name, fov) => bindCameraTexture(project, state, tid, name, fov),
    setActorProperty: (tid, property, value, activator) => setActorProperty(tid, property, value, activator),
    // Thing_Damage2 is Thing_Damage with a result: how many things it reached.
    activatorTid: activator => (activator ? activatorEntity(activator)?.tid || 0 : 0),
    damageThing: (tid, amount, type, activator) => {
      const victims = tid ? state.entities.filter(entity => entity.tid === tid) : [activatorEntity(activator)].filter(Boolean);
      runSpecial(119, [tid, amount, 0], { activator, format: 'zdoom' });
      return victims.length;
    },
    giveInventory: (name, amount, activator, tid) => giveInventory(name, amount, tid, activator),
    takeInventory: (name, amount, activator, tid) => giveInventory(name, -Math.abs(amount), tid, activator),
    checkInventory: (name, activator, tid) => checkInventory(name, tid, activator),
    // The runtime always holds a selected weapon, so the weapons stay; keys, ammo and armor go.
    clearInventory: (activator, tid = 0) => {
      if (!inventoryHolder(tid, activator)) return;
      state.inventory.keys.clear();
      for (const ammo of new Set(Object.values(AMMO_NAMES))) state.playerStats[ammo] = 0;
      state.playerStats.armor = 0;
    },
    checkWeapon: name => (state.inventory.weapons.has(WEAPON_NAMES[String(name).toLowerCase()]) ? 1 : 0),
    setWeapon: name => {
      const weapon = WEAPON_NAMES[String(name).toLowerCase()];
      if (!weapon || !state.inventory.weapons.has(weapon)) return 0;
      state.inventory.selectedWeapon = weapon;
      return 1;
    },
    useInventory: name => checkInventory(name),
    levelInfo: kind => levelInfoNumber(kind),
    /**
     * `FadeTo` from a script: the screen tint and how long it takes to get there.
     *
     * The runtime owns the countdown, so a fade survives the script that asked for it ending
     * immediately afterwards — which is exactly what a title map does (fade to black, hand
     * the view to a camera, terminate, fade in later from a delay).
     */
    fadeTo: ({ red = 0, green = 0, blue = 0, amount = 0, seconds = 0 }) => {
      const current = state.screenFadeNow;
      state.screenFade = { red, green, blue, amount, seconds: Math.max(0, seconds) };
      state.screenFadeFrom = current
        ? { red: current.red, green: current.green, blue: current.blue, amount: current.amount }
        : { red, green, blue, amount: 0 };
      state.fadeClock = 0;
      if (!seconds) state.screenFadeNow = amount > 0.002 ? { red, green, blue, amount } : null;
    },
    /**
     * `FadeRange` from a script: the tint it starts from and the one it reaches. The runtime
     * owns the clock, so the fade keeps going after the script ends.
     */
    fadeRange: ({ from = {}, to = {}, seconds = 0 } = {}) => {
      state.screenFade = { red: to.red ?? 0, green: to.green ?? 0, blue: to.blue ?? 0,
        amount: to.amount ?? 0, seconds: Math.max(0, seconds) };
      state.screenFadeFrom = { red: from.red ?? 0, green: from.green ?? 0, blue: from.blue ?? 0,
        amount: from.amount ?? 0 };
      state.fadeClock = 0;
      if (!seconds) state.screenFadeNow = (to.amount ?? 0) > 0.002 ? { ...state.screenFade } : null;
    },
    changeLevel: map => callbacks.changeLevel?.(map),
    sectorBusy: tag => sectorsTagged(tag).some(sector => state.sectorMotions.has(`${sector.id}:floorHeight`) ||
      state.sectorMotions.has(`${sector.id}:ceilingHeight`)),
    getSectorZ: (tag, x, y, ceiling) => {
      const sector = tag ? sectorsTagged(tag)[0] : sectorAt(state.sectors, x, y);
      if (!sector) return 0;
      return Math.round((ceiling ? sector.ceilingHeight : sector.floorHeight) * 65536);
    },
    getSectorLight: tag => sectorsTagged(tag)[0]?.light ?? -1,
    // GetPlayerInput: 0/1 are the previous and current buttons, 2-4 the view
    // deltas and 5-7 the movement, all in ACS fixed point.
    playerInput: (playernum, input) => {
      if (playernum > 0 && playernum !== 1) return 0;
      const buttons = state.buttons || 0;
      if (input === 0) return state.prevButtons || 0;
      if (input === 1 || input === 9) return buttons;
      // ZDoom's numbers: 2 is pitch and 3 is yaw, and both are `angle_t` — 32-bit BAM, 2^32 to a
      // full turn. Multiplying radians by 65536 gave 16.16 radians (neither unit), and masking the
      // yaw with 0xffff threw away all but the last 16 bits, so a yaw past 90 degrees wrapped and a
      // negative one became a large positive.
      if (input === 2) return angleToBam(state.player.pitch || 0);
      if (input === 3) return angleToBam(state.player.angle || 0);
      if (input === 4) return 0;
      // The numbers `G_BuildTiccmd` would put in a ticcmd: nothing while no key is held, and the
      // run value when the player is running. Reading the setting instead said "25" to a script
      // that asked whether the player was pushing forward.
      const move = state.moveInput || { forward: 0, side: 0, run: false };
      if (input === 5 || input === 13) return move.forward * (move.run ? NORM_FORWARD.run : NORM_FORWARD.walk) * 65536;
      if (input === 6 || input === 14) return move.side * (move.run ? NORM_SIDE.run : NORM_SIDE.walk) * 65536;
      return 0;
    },
  };

  if (program) api.vm = createAcsVm(program, host);

  api.host = host;

  function message(text) {
    if (!text || typeof text !== 'string') return;
    state.message = text.length > 400 ? `${text.slice(0, 400)}…` : text;
    state.messageTime = 4;
    state.messageCount = (state.messageCount || 0) + 1;
  }

  function runSpecial(number, args, options = {}) {
    const result = executeSpecial(project, state, number, args, {
      scripts: api,
      activator: options.activator ?? 'player',
      line: options.line || null,
      format: options.format,
      message,
      finishLevel: callbacks.finishLevel,
      changeLevel: callbacks.changeLevel,
      onRemove: callbacks.onRemove,
      projectile: options.projectile || (payload => launchFromThing(payload)),
      spawn: payload => spawnThing(payload),
    });
    if (result === undefined) {
      if (!unsupportedSpecialsSeen.has(number)) {
        unsupportedSpecialsSeen.add(number);
        api.errors.push(`Line special ${number} ${specialName(number)} is not implemented`);
      }
      return 0;
    }
    return result;
  }

  function sectorsTagged(tag) {
    return tag ? state.sectors.filter(sector => sector.tag === tag) : [];
  }

  function countThings({ type, name, tid, tag }) {
    if (tag && !sectorsTagged(tag).length) return 0;
    const spawnClass = type ? DOOM_SPAWN_NUMBERS[type] : null;
    const className = String(name || spawnClass || '').toLowerCase();
    return state.entities.filter(entity => {
      // P_ThingCount only counts a thing that is still alive: a corpse kept its type and its tid,
      // so "every monster is dead" counted the dead ones too and never became true.
      if ((entity.health ?? 1) <= 0) return false;
      if (tid && entity.tid !== tid) return false;
      if (type && !spawnClass && entity.doomType !== type) return false;
      if (className && entityClass(entity) !== className) return false;
      if (tag && sectorAt(state.sectors, entity.x, entity.y)?.tag !== tag) return false;
      return true;
    }).length;
  }

  function changeFlat(tag, name, ceiling) {
    const asset = project.assets?.find(asset => asset.kind === 'flat' && asset.name.toUpperCase() === String(name).toUpperCase());
    for (const sector of sectorsTagged(tag)) {
      if (ceiling) sector.ceilingAsset = asset?.id || null;
      else sector.floorAsset = asset?.id || null;
    }
    state.worldRevision++;
  }

  /**
   * `ReplaceTextures(from, to, flags)`: every surface showing one texture shows another.
   *
   * The flags name the surfaces to *leave alone*, exactly as GZDoom's NOT_TOP / NOT_MIDDLE /
   * NOT_BOTTOM / NOT_FLOOR / NOT_CEILING do, so 0 replaces everything. Walls look the name up
   * among the texture assets and sectors among the flats, because a script may swap one for a
   * flat of the same name.
   */
  function replaceTextures(from, to, flags = 0) {
    const wanted = String(from).toUpperCase(), replacement = String(to).toUpperCase();
    const find = kind => project.assets?.find(asset => asset.kind === kind && asset.name.toUpperCase() === replacement);
    const textures = find('texture'), flats = find('flat');
    const wearing = (record, field, kind) => record?.[field]
      && String(project.assets?.find(asset => asset.id === record[field])?.name || '').toUpperCase() === wanted
      && (kind === 'texture' ? textures : flats);
    for (const wall of state.walls) {
      for (const record of [wall.right, wall.left]) {
        if (!record) continue;
        for (const [field, bit] of [['upper', 1], ['middle', 2], ['lower', 4]]) {
          if (flags & bit) continue;
          const swap = wearing(record, field, 'texture');
          if (swap) record[field] = swap.id;
        }
      }
    }
    for (const sector of state.sectors) {
      for (const [field, bit, kind] of [['floorAsset', 8, 'flat'], ['ceilingAsset', 16, 'flat']]) {
        if (flags & bit) continue;
        const swap = wearing(sector, field, kind);
        if (swap) sector[field] = swap.id;
      }
    }
    state.worldRevision++;
  }

  function setLineTexture(tag, side, part, name) {
    const asset = project.assets?.find(asset => asset.kind === 'texture' && asset.name.toUpperCase() === String(name).toUpperCase());
    // A sidedef field holds the asset's **id**, which is what `changeFlat` above and
    // `replaceTextures` below write and what every reader (the batcher, `imageTexture`, the
    // material lookup) expects. Storing the record made the wall show `[object Object]` and
    // threw "was not loaded" on the next rebuild, so `SetLineTexture` never changed a wall.
    const id = asset?.id || null;
    for (const wall of state.walls) {
      if (wall.tag !== tag && wall.id !== tag) continue;
      const record = side === 1 ? wall.left : wall.right;
      if (!record) continue;
      if (part === 0) record.upper = id;
      else if (part === 1) record.middle = id;
      else if (part === 2) record.lower = id;
    }
    state.worldRevision++;
  }

  function setLineBlocking(tag, mode) {
    for (const wall of state.walls) {
      if (wall.tag !== tag && wall.id !== tag) continue;
      // A one-sided line is a wall whatever its flags say.
      wall.solid = mode !== 0 || !wall.left || !wall.right;
    }
    state.worldRevision++;
  }

  // ML_BLOCKMONSTERS: only monsters are stopped, so the line's solidity is left alone.
  function setLineMonsterBlocking(tag, on) {
    for (const wall of state.walls) {
      if (wall.tag !== tag && wall.id !== tag) continue;
      wall.flags = on ? (Number(wall.flags) || 0) | 2 : (Number(wall.flags) || 0) & ~2;
    }
  }

  function setLineSpecial(tag, special, args) {
    for (const wall of state.walls) {
      if (wall.tag !== tag && wall.id !== tag) continue;
      wall.special = special;
      wall.args = args.slice();
    }
    for (const wall of project.map.walls) {
      if (wall.tag !== tag && wall.id !== tag) continue;
      wall.special = special;
      wall.args = args.slice();
    }
  }

  function clearLineSpecial(line) {
    if (!line) return;
    line.special = 0;
    const source = project.map.walls.find(wall => wall.id === line.id);
    if (source) source.special = 0;
  }

  // SectorDamage flags, from GZDoom's p_spec.h.
  const DAMAGE_PLAYERS = 1, DAMAGE_NONPLAYERS = 2, DAMAGE_IN_AIR = 4, DAMAGE_NO_ARMOR = 16;

  /**
   * GZDoom's DoSectorDamage: the flags pick players, non-players or both, things off the
   * floor escape unless DAMAGE_IN_AIR is set, and the damage goes through armour (unless
   * DAMAGE_NO_ARMOR) and invulnerability like any other hit.
   */
  function damageInSector(sector, amount, protection, flags) {
    if (!(amount > 0)) return;
    const inSector = thing => sectorAt(state.sectors, thing.x, thing.y)?.id === sector.id;
    const inAir = flags & DAMAGE_IN_AIR;
    if (flags & DAMAGE_PLAYERS && inSector(state.player) && (inAir || (state.physics ? state.physics.grounded : true))
      && !(protection && checkInventory(protection, 0, 'player') > 0)) {
      if (flags & DAMAGE_NO_ARMOR) {
        const armor = state.playerStats.armor;
        state.playerStats.armor = 0;
        damagePlayer(state, amount);
        state.playerStats.armor = armor;
      } else damagePlayer(state, amount);
    }
    if (!(flags & DAMAGE_NONPLAYERS)) return;
    for (const entity of state.entities) {
      if (entity.type !== 'enemy' || !inSector(entity)) continue;
      if (!inAir && Number.isFinite(entity.z) && entity.z > (sector.floorHeight ?? 0) + 1) continue;
      hurtActor(project, state, entity, amount);
    }
  }

  // APROP_* indexes from ACC's zdefs.acs, limited to what the engine tracks.
  const APROP = { health: 0, speed: 1, damage: 2, alpha: 3, ambush: 10, gravity: 15, spawnHealth: 17,
    scaleX: 29, scaleY: 30, dormant: 31, mass: 32, height: 35, radius: 36 };

  /** The thing a tid of 0 names: the script's activator, or the player when none. */
  function activatorEntity(activator) {
    const id = activator && typeof activator === 'object' ? activator.id : activator;
    if (id && id !== 'player') {
      const entity = state.entities.find(candidate => candidate.id === id);
      if (entity) return entity;
    }
    return state.entities.find(candidate => candidate.type === 'player') || null;
  }

  function actorProperty(tid, property, activator) {
    const entity = tid ? state.entities.find(candidate => candidate.tid === tid) : activatorEntity(activator);
    if (!entity) return 0;
    const actor = projectActorIndex(project).byId.get(entity.actor) || null;
    const player = entity.type === 'player';
    switch (property) {
      case APROP.health: return player ? state.playerStats.health : entity.health ?? actor?.health ?? 0;
      case APROP.speed: return Math.round((actor?.speed ?? 0) * 65536);
      case APROP.damage: return actor?.damage ?? 0;
      case APROP.alpha: return entity.alpha === undefined ? 65536 : Math.round(entity.alpha * 65536);
      case APROP.ambush: return entity.ambush ? 1 : 0;
      case APROP.spawnHealth: return actor?.health ?? entity.health ?? 0;
      case APROP.dormant: return entity.dormant ? 1 : 0;
      case APROP.mass: return actor?.mass ?? 0;
      // 16.16 fixed point, like speed, alpha and gravity above: `GetActorProperty(0, APROP_Height)`
      // returning 56 where a script compares against 56*65536 made every height and radius check
      // false.
      case APROP.height: return Math.round((actor?.height ?? entity.height ?? 0) * 65536);
      case APROP.radius: return Math.round((actor?.radius ?? entity.radius ?? 0) * 65536);
      case APROP.gravity: return Math.round((entity.gravity ?? 1) * 65536);
      default: return 0;
    }
  }

  function setActorProperty(tid, property, value, activator) {
    const self = tid ? null : activatorEntity(activator);
    if (!tid && property === APROP.health && (!self || self.type === 'player')) {
      state.playerStats.health = Math.max(0, value);
      state.feedback.health = state.playerStats.health;
      return;
    }
    for (const entity of tid ? state.entities.filter(candidate => candidate.tid === tid) : self && self.type !== 'player' ? [self] : []) {
      if (property === APROP.health) entity.health = value;
      else if (property === APROP.ambush) entity.ambush = Boolean(value);
      else if (property === APROP.dormant) entity.dormant = Boolean(value);
      else if (property === APROP.alpha) entity.alpha = Math.max(0, Math.min(1, value / 65536));
      else if (property === APROP.gravity) entity.gravity = value / 65536;
    }
  }

  function entityClass(entity) {
    const actor = actorForThing(projectActorIndex(project), entity.doomType);
    return String(actor?.name || VANILLA_THINGS[entity.doomType] || '').toLowerCase();
  }

  /** A specials' numeric type is a Hexen spawn number; numbers it lacks stay editor numbers. */
  function spawnType(type) {
    return typeof type === 'number' && DOOM_SPAWN_NUMBERS[type] || type;
  }

  function resolveActor(type, name) {
    const index = projectActorIndex(project);
    if (typeof type === 'string' && type) return index.byName.get(type.toLowerCase()) || null;
    if (typeof name === 'string' && name) return index.byName.get(name.toLowerCase()) || null;
    if (Number.isFinite(Number(type)) && Number(type)) return actorForThing(index, Number(type));
    return null;
  }

  function spawnThing({ type: requested, name, x, y, z, angle = 0, tid = 0 }) {
    const type = spawnType(requested);
    const actor = resolveActor(type, name);
    const number = actor?.doomedNum || (Number.isFinite(Number(type)) ? Number(type) : editorNumber(type || name));
    const mapping = doomThings[number];
    if (!actor && !mapping) {
      api.errors.push(`Cannot spawn unknown actor ${typeof type === 'string' ? type : type}`);
      return 0;
    }
    if (state.entities.length > 2000) return 0;
    // A running counter: the entity count repeats after a removal in the same tic.
    let id;
    do {
      state.spawnSequence = (state.spawnSequence || 0) + 1;
      id = `acs_spawn_${state.spawnSequence}`;
    } while (state.entities.some(candidate => candidate.id === id));
    const entity = {
      id,
      name: actor?.name || (typeof type === 'string' && type) || mapping?.[0] || `Thing ${number}`,
      type: actorFamily(actor, mapping), doomType: number,
      x, y, z: Number.isFinite(z) ? z : floorAt(state, { x, y }),
      angle: Number.isFinite(angle) ? angle : 0, ...(tid ? { tid } : {}),
      ...(actor ? { actor: actor.id } : {}),
    };
    state.entities.push(entity);
    callbacks.initialiseEntities?.([entity]);
    // A spawned monster or item joins the level's tally, as `P_SpawnMobj` counts it.
    registerSpawnedEntity(state, entity);
    state.worldRevision++;
    return entity.id ? 1 : 0;
  }

  function actorFamily(actor, mapping) {
    if (mapping?.[1] && mapping[1] !== 'decoration') return mapping[1];
    if (actor?.flags?.MONSTER) return 'enemy';
    if (actor?.flags?.WEAPON) return 'weapon';
    if (actor?.flags?.INVENTORY) return 'pickup';
    return 'decoration';
  }

  /**
   * Thing_Projectile and SpawnProjectile fire from every thing with the tid (the activator
   * when it is 0), from the spot's own height, with GZDoom's units: a byte angle and speeds
   * in eighths of a unit per tic, the vertical one added on top of the horizontal.
   */
  function launchFromThing({ tid = 0, entity = null, activator = null, type, angle = 0, speed = 8, vspeed = 0, newTid = 0 }) {
    const actor = resolveActor(spawnType(type));
    const sources = entity ? [entity] : tid ? state.entities.filter(candidate => candidate.tid === tid)
      : [activatorEntity(activator)].filter(Boolean);
    const yaw = (angle * Math.PI * 2) / 256;
    const horizontal = (Number(speed) || 0) / 8, vertical = (Number(vspeed) || 0) / 8;
    const total = Math.hypot(horizontal, vertical);
    for (const source of sources) {
      const player = source.type === 'player';
      const origin = player ? state.player : source;
      state.projectiles.push({
        id: ++state.projectileSequence, ownerId: player ? '$player' : source.id,
        x: origin.x, y: origin.y, z: floorAt(state, origin),
        dx: total ? Math.cos(yaw) * horizontal / total : Math.cos(yaw), dy: total ? Math.sin(yaw) * horizontal / total : Math.sin(yaw),
        dz: total ? vertical / total : 0,
        // Missiles roll 1..8 times their damage (`P_XYMovement`), and every other spawner in the
        // engine passes 8. Without it the roll multiplied by `undefined` and the hit was NaN,
        // which `hurtActor` rejects as "not a positive amount": the missile passed through.
        age: 0, speed: total * TIC_RATE, damage: actor?.damage || 8, diceSides: 8, radius: 12,
        ...(actor ? { actor: actor.id } : {}), ...(newTid ? { tid: newTid } : {}),
      });
    }
    return sources.length;
  }

  function getActorValue(tid, kind, activator) {
    const entity = tid ? state.entities.find(candidate => candidate.tid === tid) : activatorEntity(activator);
    if (!entity) return 0;
    // The player's own position is the live one: their entity is only kept in step by the physics
    // world (`syncEntity`), and a runtime without one — the editor's preview, a headless step, any
    // project with no collision world — left it at the spawn point. A script then read a position
    // the player had walked away from, and the sector's light level with it.
    const live = entity.type === 'player' ? state.player : entity;
    const x = Number.isFinite(live.x) ? live.x : entity.x, y = Number.isFinite(live.y) ? live.y : entity.y;
    const sector = sectorAt(state.sectors, x, y);
    switch (kind) {
      case 'x': return Math.round(x * 65536);
      case 'y': return Math.round(y * 65536);
      // The actor's own Z, which is what `SetActorPosition` sets: a script that reads a
      // height and writes it back must not drift by the offset a centre would introduce.
      case 'z': return Math.round((Number.isFinite(live.z) ? live.z : floorAt(state, live)) * 65536);
      case 'floorZ': return Math.round((sector?.floorHeight ?? 0) * 65536);
      case 'ceilingZ': return Math.round((sector?.ceilingHeight ?? 0) * 65536);
      // The player's facing lives on `state.player` (radians); its entity keeps the spawn angle.
      case 'angle': return Math.round((entityAngle(entity) / 360) * 65536) & 0xffff;
      // `GetActorPitch` is a fraction of a turn, like `GetActorAngle`, and a mouse-look pitch
      // likewise lives on `state.player`. It answered a constant zero, so a script that aimed
      // something along the player's view could not read the half of it that matters.
      case 'pitch': {
        // An object's tilt is authored in degrees (`modelTilt`), the player's pitch is in radians.
        const radians = entity.type === 'player' ? state.player.pitch || 0
          : (Number(entity.modelTilt?.pitch) || 0) * Math.PI / 180;
        return Math.round((radians / (Math.PI * 2)) * 65536) & 0xffff;
      }
      case 'light': return sector?.light ?? 0;
      default: return 0;
    }
  }

  function entityAngle(entity) {
    return entity.type === 'player' ? (state.player.angle || 0) * 180 / Math.PI : entity.angle || 0;
  }

  /** `SetActorAngle(tid, angle)`: the angle is a fixed-point fraction of a full turn. */
  function setActorAngle(tid, angle, activator) {
    const targets = tid ? state.entities.filter(candidate => candidate.tid === tid) : [activatorEntity(activator)];
    const degrees = ((((angle & 0xffff) / 65536) * 360) % 360 + 360) % 360;
    for (const entity of targets.filter(Boolean)) {
      if (entity.type === 'player') state.player.angle = degrees * Math.PI / 180;
      else entity.angle = degrees;
    }
  }

  function setActorPosition(tid, x, y, z, fog, activator) {
    const entity = tid ? state.entities.find(candidate => candidate.tid === tid) : activatorEntity(activator);
    if (!entity) return 0;
    // ACS coordinates are 16.16 fixed point; the world is in map units.
    x /= 65536; y /= 65536; z /= 65536;
    entity.x = x; entity.y = y;
    if (entity.type === 'player') {
      state.player.x = x; state.player.y = y;
      resetMomentum(state);
      const playerEntity = state.entities.find(candidate => candidate.type === 'player');
      if (state.physics && playerEntity) state.physics.teleport(playerEntity.id, x, y, z);
      state.player.z = z;
    } else {
      entity.z = z;
      state.physics?.teleport(entity.id, x, y, z);
    }
    // GZDoom's SetActorPosition moves the actor and nothing else: the optional fog is a
    // visual, and no sound plays. A script that repositions something every tic (a floating
    // decoration, a title-screen prop) otherwise stutters the teleport sound 35 times a
    // second, which is heard as a loop of glitches over the music.
    if (!fog) state.teleportFog = { x, y, z };
    return 1;
  }

  /** The runtime models only the player's inventory, so other targets receive nothing. */
  function inventoryHolder(tid, activator) {
    const targets = tid ? state.entities.filter(candidate => candidate.tid === tid) : [activatorEntity(activator)];
    return targets.find(entity => entity?.type === 'player') || null;
  }

  function giveInventory(name, amount, tid, activator) {
    const key = String(name || '').toLowerCase();
    if (!inventoryHolder(tid, activator)) return;
    if (AMMO_NAMES[key] && amount) { addAmmo(state, AMMO_NAMES[key], amount); return; }
    if (WEAPON_NAMES[key] && amount > 0) { state.inventory.weapons.add(WEAPON_NAMES[key]); return; }
    if (KEY_NAMES[key] && amount > 0) { state.inventory.keys.add(KEY_NAMES[key]); return; }
    if (ARMOR_NAMES[key] && amount > 0) {
      // BasicArmorSavePercent: green saves a third (divisor 3), blue saves half (divisor 2).
      const divisor = key === 'bluearmor' ? 2 : 3;
      if (state.playerStats.armor < ARMOR_NAMES[key]) {
        state.playerStats.armor = ARMOR_NAMES[key];
        state.playerStats.armorDivisor = divisor;
      }
      return;
    }
    if (HEALTH_NAMES[key] && amount > 0) {
      const [each, most] = HEALTH_NAMES[key];
      if (state.playerStats.health >= most) return;
      state.playerStats.health = Math.min(most, state.playerStats.health + each * amount);
      state.feedback.health = state.playerStats.health;
    }
  }

  // GZDoom's CheckInventory: "Health" is the actor's health, "Armor" the armor points, and
  // health pickups are used on the spot, so nobody ever holds one.
  function checkInventory(name, tid, activator) {
    const key = String(name || '').toLowerCase();
    const entity = tid ? state.entities.find(candidate => candidate.tid === tid) : activatorEntity(activator);
    if (!entity) return 0;
    if (key === 'health') return entity.type === 'player' ? state.playerStats.health : Math.max(0, entity.health ?? 0);
    if (entity.type !== 'player') return 0;
    if (key === 'armor' || key === 'basicarmor') return state.playerStats.armor || 0;
    if (AMMO_NAMES[key]) return state.playerStats[AMMO_NAMES[key]] || 0;
    if (WEAPON_NAMES[key]) return state.inventory.weapons.has(WEAPON_NAMES[key]) ? 1 : 0;
    if (KEY_NAMES[key]) return state.inventory.keys.has(KEY_NAMES[key]) ? 1 : 0;
    if (ARMOR_NAMES[key]) return state.playerStats.armor >= ARMOR_NAMES[key] ? 1 : 0;
    return 0;
  }

  /**
   * A level's number, which is what `GetLevelInfo(LEVELINFO_LEVELNUM)` means.
   *
   * GZDoom's `GetDefaultLevelNum` gives `MAPnn` the number `nn` and `ExMy` the number
   * `(x - 1) * 10 + y` (`g_mapinfo.cpp`), so `E2M1` is 11 and `MAP07` is 7. A MAPINFO `levelnum` the
   * level declares wins over both once the parser keeps it on the level record. Nothing answered
   * this at all, so every script asking which map it was on was told 0.
   */
  function levelNumber() {
    const active = project?.game?.active;
    const level = project?.game?.levels?.find(candidate => candidate.id === active);
    if (Number.isInteger(level?.levelnum)) return level.levelnum;
    const doom = /^MAP(\d\d)$/i.exec(active || '');
    if (doom) return Number(doom[1]);
    const episode = /^E(\d)M(\d)$/i.exec(active || '');
    if (episode) return (Number(episode[1]) - 1) * 10 + Number(episode[2]);
    return 0;
  }

  function levelInfoNumber(kind) {
    const stats = state.levelStatistics;
    // GZDoom's own enum (`src/playsim/p_acs.cpp`, `LEVELINFO_*`): 0 par time, 1 cluster, 2 level
    // number, 3-8 the counters as total/found pairs, 9 suck time. `SUCK_TIME` sits *last* — the
    // wiki's list puts it second and is wrong; following it shifted every counter by one.
    if (kind === 2) return levelNumber();
    if (kind === 3) return stats?.secretSectors?.size ?? 0;
    if (kind === 4) return stats?.secrets?.size ?? 0;
    if (kind === 5) return stats?.pickups?.size ?? 0;
    if (kind === 6) return stats?.items?.size ?? 0;
    if (kind === 7) return stats?.enemies?.size ?? 0;
    if (kind === 8) return stats?.kills?.size ?? 0;
    return 0;
  }

  function activate(wall, mode) {
    // Classic Doom line types are a different numbering whose behaviour comes
    // from the visual rules; only Hexen/UDMF lines use this table.
    if (!wall?.special || wall.specialFormat !== 'zdoom') return false;
    // A line that has a rule of its own runs from the sheet, not from here.
    if (wall.ruleActivated) return false;
    const modes = wall.activationModes?.length ? wall.activationModes : ['use'];
    if (!modes.includes(mode)) return false;
    const args = wall.args || (wall.tag ? [wall.tag, 0, 0, 0, 0] : []);
    runSpecial(wall.special, args, { line: { id: wall.id, right: wall.right, left: wall.left }, activator: 'player' });
    return true;
  }

  function execute(selector, args = [], { always = false, wantResult = false, activator } = {}) {
    if (!api.vm) return wantResult ? 0 : false;
    return startScript(api.vm, selector, { args, always, wantResult, activator: activator ?? 'player' });
  }

  function suspend(selector) { return api.vm ? suspendScript(api.vm, selector) : 0; }
  function terminate(selector) { return api.vm ? terminateScript(api.vm, selector) : 0; }

  function step(dt) {
    if (!api.vm) return;
    if (!api.opened) {
      api.opened = true;
      const ruleOwned = new Set((project.mapScripts?.ruleScripts || []).map(String));
      startScriptsOfKind(api.vm, 'open', null, ruleOwned);
      startScriptsOfKind(api.vm, 'enter', null, ruleOwned);
    }
    api.acc += dt;
    const tic = 1 / TIC_RATE;
    let guard = 0;
    while (api.acc >= tic - 1e-9 && guard++ < 8) {
      api.acc -= tic;
      tickAcs(api.vm);
    }
    // A frame longer than eight tics (an editor stall, a window dragged, a slow first frame) cannot
    // be caught up: keeping the backlog makes every later frame spend its whole allowance on the
    // past, and `capture()` would hand `restore()` a clock its own check rejects (`acc < 1`), so the
    // save was refused after any long frame. The tics that cannot run are dropped, as Doom drops
    // the time it cannot simulate.
    const backlog = tic - 1e-6;
    if (api.acc >= tic) api.acc = backlog;
    if (api.vm.errors.length) {
      const messages = api.vm.errors.splice(0);
      for (const error of messages) if (api.errors.length < 40) api.errors.push(error);
    }
  }

  /**
 * The state that survives a level change: ACS `global` variables and global arrays.
 *
 * GZDoom clears world and map variables when a new map is set up (`P_ClearACSVars(false)`) and only
 * a new hub clears globals, so a campaign's counters live in globals and travel with the player.
 * Everything else in `capture()` — map variables, the string pool, every running script's position —
 * belongs to the level that is being left, and its addresses mean nothing in the next level's
 * module, so it must not be carried.
 */
function captureGlobals() {
  if (!api.vm) return null;
  const arrays = bag => [...(bag || [])].map(([slot, values]) => [slot, [...values]]);
  return { globalVars: Array.from(api.vm.globalVars), globalArrays: arrays(api.vm.globalArrays) };
}

function restoreGlobals(saved) {
  if (!api.vm || !saved || typeof saved !== 'object') return 0;
  const int = value => Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
  // The carried arrays are `[slot, [[index, value] …]]` pairs, the same shape `capture()` writes for
  // a save. The store every reader and writer uses is a `Map` of `Map`s (`arrayFor` in acs.js,
  // `readAcsArray` in acs-state.js call `get`/`set`), and the first version stored a plain `Array`
  // of the *values* — which discarded every entry on the way in (index/value pairs are not
  // integers) and then threw "store.set is not a function" the first time a script touched the
  // array on the next map, stopping the game.
  const slotMap = values => {
    if (!Array.isArray(values)) return null;
    const store = new Map();
    for (const cell of values) {
      if (!Array.isArray(cell) || cell.length !== 2 || !int(cell[0]) || !int(cell[1])) continue;
      store.set(cell[0], cell[1]);
    }
    return store;
  };
  let applied = 0;
  if (Array.isArray(saved.globalVars)) {
    saved.globalVars.forEach((value, index) => {
      if (index < api.vm.globalVars.length && Number.isInteger(value)) { api.vm.globalVars[index] = value; applied++; }
    });
  }
  if (Array.isArray(saved.globalArrays) && api.vm.globalArrays?.set) {
    for (const pair of saved.globalArrays) {
      if (!Array.isArray(pair) || pair.length !== 2) continue;
      const [slot, values] = pair, store = slotMap(values);
      if (!store || !int(slot)) continue;
      api.vm.globalArrays.set(slot, store);
      applied++;
    }
  }
  return applied;
}

/** Plain snapshot of the interpreter: variables plus every live script's position. */
  function capture() {
    if (!api.vm) return null;
    const arrays = bag => [...(bag || [])].map(([slot, values]) => [slot, [...values]]);
    return {
      acc: api.acc, tics: api.vm.tics, seed: api.vm.seed,
      mapVars: api.vm.mapVars.map(store => Array.from(store || [])),
      worldVars: Array.from(api.vm.worldVars),
      globalVars: Array.from(api.vm.globalVars),
      mapArrays: api.vm.program.modules.map((_, index) => arrays(api.vm.mapArrays[index])),
      worldArrays: arrays(api.vm.worldArrays), globalArrays: arrays(api.vm.globalArrays),
      // A translated rule's `script`-scope array store (`ACS_STATE`'s `acsScriptArrays`). It lives on
      // the state rather than the machine because a rule has no script slot to put it in, and the
      // save lists it as carried by *this* capture — which never carried it, so a rule's counter was
      // back to zero after every load.
      ruleArrays: arrays(state.acsScriptArrays),
      pool: api.vm.pool.slice(),
      opened: api.opened,
      active: api.vm.active.map(script => {
        const { entry, locals, stack, calls, scriptArrays, ...fields } = script;
        return { ...structuredClone(fields), name: script.name ?? null,
          locals: Array.from(locals), stack: stack.slice(0, script.sp),
          scriptArrays: arrays(scriptArrays),
          calls: calls.map(({ module, locals: frameLocals, arrays: frameArrays, ...frame }) => ({
            ...frame, locals: Array.from(frameLocals), arrays: arrays(frameArrays),
          })),
        };
      }),
    };
  }

  function restore(saved) {
    if (saved === null || saved === undefined) return;
    const check = (ok, message) => { if (!ok) throw new Error(`Invalid ACS snapshot: ${message}`); };
    check(api.vm && typeof saved === 'object' && !Array.isArray(saved), 'missing program or state');
    const int = value => Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
    const integers = (values, max) => {
      check(Array.isArray(values) && values.length <= max && values.every(int), 'invalid variables or stack');
      return values;
    };
    const moduleAt = index => {
      check(Number.isInteger(index) && index >= 0 && index < api.program.modules.length, 'unknown module');
      return api.program.modules[index].module;
    };
    const arrays = (values = []) => {
      check(Array.isArray(values), 'invalid arrays');
      return new Map(values.map(pair => {
        check(Array.isArray(pair) && pair.length === 2 && int(pair[0]) && Array.isArray(pair[1]), 'invalid array slot');
        return [pair[0], new Map(pair[1].map(cell => {
          check(Array.isArray(cell) && cell.length === 2 && cell.every(int), 'invalid array value');
          return cell.slice();
        }))];
      }));
    };
    check(typeof saved.opened === 'boolean' && Array.isArray(saved.active) && saved.active.length <= 65, 'invalid active scripts');
    check(Array.isArray(saved.mapVars) && saved.mapVars.length <= api.program.modules.length, 'invalid map variables');
    check(Array.isArray(saved.pool) && saved.pool.every(text => typeof text === 'string'), 'invalid string pool');
    const acc = saved.acc ?? 0, tics = saved.tics ?? 0, seed = saved.seed ?? api.vm.seed;
    check(Number.isFinite(acc) && acc >= -1e-8 && acc < 1 && Number.isSafeInteger(tics) && tics >= 0 && int(seed), 'invalid clock or RNG');
    const mapVars = api.program.modules.map((_, index) => new Int32Array(integers(
      saved.mapVars[index] ?? Array.from(api.vm.mapVars[index]), 128)));
    const worldVars = new Int32Array(integers(saved.worldVars, 256));
    const globalVars = new Int32Array(integers(saved.globalVars, 64));
    check(saved.mapArrays === undefined || Array.isArray(saved.mapArrays) && saved.mapArrays.length <= api.program.modules.length, 'invalid module arrays');
    const mapArrays = api.program.modules.map((_, index) => arrays(saved.mapArrays?.[index]));
    const worldArrays = arrays(saved.worldArrays), globalArrays = arrays(saved.globalArrays);
    const ruleArrays = arrays(saved.ruleArrays);
    const active = saved.active.map(entry => {
      check(entry && typeof entry === 'object' && int(entry.number), 'invalid script');
      const definition = findEntry(entry);
      check(definition, 'unknown script');
      const moduleIndex = entry.moduleIndex ?? 0;
      moduleAt(moduleIndex);
      const module = moduleAt(entry.activeModuleIndex ?? moduleIndex);
      check(Number.isInteger(entry.pc) && entry.pc >= 0 && entry.pc <= module.dataSize, 'invalid program counter');
      const locals = new Int32Array(integers(entry.locals, 65536)), stack = integers(entry.stack, 4096).slice();
      check(Number.isInteger(entry.sp) && entry.sp >= 0 && entry.sp === stack.length, 'invalid stack pointer');
      check(['running', 'delayed', 'suspended', 'tagwait', 'scriptwaitpre', 'scriptwait', 'terminated'].includes(entry.state), 'invalid script state');
      check(int(entry.delay) && int(entry.stateData) && int(entry.result), 'invalid script progress');
      check(entry.calls === undefined || Array.isArray(entry.calls), 'invalid function calls');
      const calls = (entry.calls || []).map(frame => {
        check(frame && typeof frame === 'object', 'invalid function frame');
        const callerModule = moduleAt(frame.moduleIndex ?? 0);
        check(Number.isInteger(frame.pc) && frame.pc >= 0 && frame.pc <= callerModule.dataSize &&
          typeof frame.discard === 'boolean', 'invalid function return');
        return { ...frame, module: callerModule,
          locals: new Int32Array(integers(frame.locals, 65536)), arrays: arrays(frame.arrays) };
      });
      return { kind: definition.type, activator: 'player', line: null, backSide: false,
        print: '', hudStart: -1, hudWidth: 0, hudHeight: 0, startedAt: 0,
        ...structuredClone(entry), name: entry.name ?? undefined,
        entry: { ...definition }, moduleIndex, moduleName: api.program.modules[moduleIndex].name,
        locals, stack, calls, scriptArrays: arrays(entry.scriptArrays) };
    });
    state.acsScriptArrays = ruleArrays;
    Object.assign(api.vm, { mapVars, worldVars, globalVars, mapArrays, worldArrays, globalArrays, active,
      pool: saved.pool.slice(), poolIndex: new Map(saved.pool.map((text, index) => [text, index])), tics, seed });
    api.opened = saved.opened;
    api.acc = acc;
  }

  function findEntry(entry) {
    return api.program?.scripts.find(script => script.number === entry.number &&
      (script.moduleIndex ?? 0) === (entry.moduleIndex ?? 0));
  }

  return api;
}

/**
 * A level's OPEN and ENTER scripts, as the rules that start them.
 *
 * Both run when the level begins, so the rule is the same shape; what changes is who
 * starts the script. The numbers are recorded in `mapScripts.ruleScripts`, and the
 * interpreter no longer starts those scripts itself — one script, one starter.
 */
export function acsScriptRules(project, { sheetId, groupId, id = value => `engine_${value}` } = {}) {
  const program = programFor(project);
  if (!program) return { events: [], skipped: [], ruleScripts: [] };
  const events = [], skipped = [], ruleScripts = [];
  for (const entry of program.scripts) {
    if (entry.type !== 'open' && entry.type !== 'enter') continue;
    // A library script runs from the map's own scripts, not from the level start.
    if (entry.moduleIndex) continue;
    const key = String(entry.number !== undefined && entry.number !== null ? entry.number : entry.name || '');
    if (!key || ruleScripts.includes(key)) continue;
    ruleScripts.push(key);
    events.push(...acsScriptStepRules(program, entry, { sheetId, groupId, id }));
  }
  return { events, skipped, ruleScripts };
}

/**
 * The rules that run one script: one rule when its body is a single segment, a chain when it
 * waits. A wait becomes the next step's condition — its timer for a delay, its tag coming to
 * rest for `TagWait` — and each step clears the timer it waited on, so a step runs once.
 *
 * A guarded block (`if (map13 >= 2)`) is a sub-event of the step: the step's own actions run
 * first, then the guard is decided, which is the order the bytecode had. A script that opens
 * with a guard has no actions of its own, and every group becomes a sub-event.
 */
export function acsScriptStepRules(program, entry, { sheetId, groupId, id = value => `engine_${value}`, args = [] } = {}) {
  const key = String(entry.number !== undefined && entry.number !== null ? entry.number : entry.name || '');
  const label = entry.name || key;
  const decompiled = decompileScript(program, entry.number ?? entry.name, { args });
  const segments = decompiled?.segments?.filter(segment => segment.steps.length) || [];
  if (!segments.length) {
    return [{ id: id(`acs_${key}`), name: `ACS script ${label}`.slice(0, 100),
      sheetId, groupId, enabled: true, once: false,
      condition: { type: 'onStart' }, conditions: [], actions: [{ type: 'runScript', script: key }],
      comment: `The level's ${entry.type.toUpperCase()} script ${key}. Its body is the compiled ACS shown in the Scripts tab; `
        + 'delete this rule to let the interpreter start the script itself again.' }];
  }
  const events = [];
  let previous = null;
  segments.forEach((segment, index) => {
    const timer = `acs_${key}_step${index + 1}`;
    const conditions = [];
    if (previous) {
      conditions.push({ type: 'timerExists', timer: previous.timer }, { type: 'timerReady', timer: previous.timer });
      if (previous.wait?.kind === 'tag') {
        conditions.push({ type: 'sectorTagMoving', tag: previous.wait.tag, inverted: true });
      }
    }
    // The first group is the step's own actions unless it is guarded; every guarded group is
    // a sub-event, so the guard is asked after the actions before it have happened.
    const groups = segment.steps;
    const open = groups[0]?.conditions?.length ? [] : groups[0]?.actions || [];
    const guarded = groups[0]?.conditions?.length ? groups : groups.slice(1);
    const actions = [...open];
    if (previous) actions.push({ type: 'clearTimer', timer: previous.timer });
    if (segment.wait?.kind === 'delay') actions.push({ type: 'startTimer', timer, seconds: segment.wait.seconds });
    if (segment.wait?.kind === 'tag') actions.push({ type: 'startTimer', timer, seconds: 0 });
    const parentId = id(`acs_${key}_step${index + 1}`);
    events.push({ id: parentId,
      name: `ACS script ${label}${index ? ` (step ${index + 1})` : ''}`.slice(0, 100),
      sheetId, groupId, enabled: true, once: false,
      condition: index ? { type: 'timerExists', timer: previous.timer } : { type: 'onStart' },
      conditions, actions,
      comment: `Step ${index + 1} of the level's ${entry.type.toUpperCase()} script ${key}, translated from its bytecode.` });
    guarded.forEach((group, branch) => {
      const [test, ...rest] = group.conditions || [];
      events.push({ id: id(`acs_${key}_step${index + 1}_if${branch + 1}`),
        name: `ACS script ${label}${index ? ` (step ${index + 1})` : ''} (condition)`.slice(0, 100),
        sheetId, groupId, enabled: true, once: false, parentId,
        // A segment that opens with a guard makes every group a sub-event, and a group *after* the
        // guard may hold plain statements the script's tail ran unconditionally: it still runs in
        // order, after the guarded ones, so it needs a condition rather than the `undefined` the
        // destructure gave it — which made the whole project invalid ("Condition must be an object")
        // for a script as ordinary as `if (count > 2) { … } count++;`.
        condition: test || { type: 'always' }, conditions: rest, actions: [...group.actions],
        comment: `The ${entry.type.toUpperCase()} script ${key}'s own test, run in order after the actions above it.` });
    });
    previous = { timer, wait: segment.wait };
  });
  return events;
}
