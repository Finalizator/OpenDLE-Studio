import { createRuntime } from './runtime.js';
import { dropTemplate, initialiseActorEntities } from './actor-runtime.js';
import { buildCamera, isCamera } from './camera-runtime.js';
import { HL2_MOVEMENT } from './source-motion.js';
import { applyGameScopedSheets, gameScopedSheets, selectGameLevel, levelData } from './game-levels.js';
import { validatePhysicsState, physicsEntityIds } from './physics.js';
import { gameSettings } from './game-settings.js';
import { doomThings } from './doom-assets.js';
import { MAIN_HUD_SCREEN } from './hud.js';
import { KEYS, WEAPONS } from './player-state.js';
import { WORLD_UP } from './gravity.js';
import { flashlightScripted } from './flashlight.js';

export const GAME_SAVE_VERSION = 1;
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
// Presentation and menu-only fields are recreated by the host and are never persisted.
// Diagnostics and derived handles stay out of saves: the unsupported-action set is
// rebuilt as problems occur, and the weapon machine is re-entered on load.
const omitted = new Set(['physics', 'scripts', 'saveSlots', 'saveStatus', 'pendingSaveSlot', 'rendererStatus',
  // A frame-long trigger request: what a rule asked for this frame, not game state.
  'weaponTriggerRequest', 'weaponAltRequest',
  // The host's save-file store (read/write/list) is a capability, not state: a function cannot be
  // encoded, so it is dropped here and the preview that restores the game attaches it again.
  'saveFileHost',
  // The controller readout is written onto the live state by the host each frame; it is a session
  // fact, not game state, so it must not leak into a save (a field the loader does not know).
  'controllerStatus',
  'worldTerminalActive', 'worldTerminalId',
  'actorUnsupported', 'weaponActor', 'weaponFlash', 'weaponFlashAsset', 'weaponAsset', 'missileGaps', 'surfaces',
  // Diagnostics describe the session, not the game; they are rebuilt on load. Leaving
  // them in the payload made restoring any save written after a decal or a grounded
  // actor fail with "unknown runtime field".
  'groundCorrections', 'entityLookup',
  // Transient work the engine rebuilds rather than state the game is in. Every one of these is
  // created lazily — when a path is followed, a sky flashes, a teleport leaves fog, a camera line
  // is looked through, a surface waggles — so a save taken after any of them carried a field the
  // loader did not know and refused the whole file ("unknown runtime field pathCompleted"). A saved
  // game that cannot be loaded is the worst failure this format has, so the list is explicit here
  // and a test plays a state with all of them set.
  'pathCompleted', 'pathSampler', 'viewCameraHeight', 'teleportFog', 'lightning',
  // A camera glide is a frame-by-frame animation, and the sequence number only names the next
  // camera a rule creates; saving either would record a moment rather than the game.
  'cameraMoves', 'cameraSequence', 'rumbles',
  // The instances a rule picked are a scope that exists only while that rule runs, so a save taken
  // from inside a rule (a checkpoint action) must not record the rule's own bookkeeping.
  'picks',
  // Sight answers are kept for the length of one frame, because one frame asks each monster
  // several times; saving them would record a moment rather than the game.
  'sightMemo',
  // Which rules have already had their "at most once per tic" turn is a memo for the current
  // 35 Hz tic — the same shape as `sightMemo`. Every monster's AI rules carry that condition, so
  // any save taken after something moved failed with "unknown runtime field ticSeen".
  'ticSeen',
  // The speed the player is travelling at is read off the momentum every tic, so it is derived
  // rather than part of the game state.
  'speed',
  // The frame a rule reads (frame delta, held keys, the signal being dispatched) and the runners
  // cached against each rule are rebuilt by the next step, so neither is part of the game.
  'frame', 'eventRunners',
  // The level's brushes as trace volumes. Rebuilt from the project when the runtime is created, and
  // storing them would put every plane of every brush into every save.
  'brushTrace',
  // What the controllers said this frame, and which monsters were boxed in: both are a moment, not
  // the game's state, and both are written again by the next frame.
  'pad', 'enemyBlocked',
  // What the movement keys asked for this tic, which `GetPlayerInput` reports: the next step
  // writes it again, and a save carries the keys it was taken with, not their translation.
  'moveInput',
  // The pose the renderer blends between the last two tics, and the pose the last tic started
  // from. Both are derived from the player and rewritten every frame; a save is where the
  // player is, not where their camera happened to be drawn.
  'viewPose', 'viewBefore',
  // What a crushing ceiling touched this tic, before it is turned into damage: a moment, not state.
  'crushHits',
  // The array store a script's `acsarray()` makes the first time it is touched. It is part of the
  // VM's own capture (`scriptState`), not a field of the game, and a save that met it was refused
  // outright — every save after the first script read of an array, with the message blaming an
  // addon. `acsArrayStore` is the same store reached from the other side.
  'acsScriptArrays', 'acsArrayStore',
  // Why the last sky action did nothing: a session diagnostic, rebuilt as actions run.
  'skyError',
  // How wet the player is. It is answered from the level's water volumes and the player's own
  // position every frame, so it is read off the state rather than stored in it — a save is taken
  // where the player stands, not in the water they were standing in.
  'waterLevel', 'waterSurface', 'waterSettings',
  // Ids compacted out of the level this frame, drained by the same step: transient bookkeeping.
  'removedActors',
  // `removeLiveActor` leaves `actorRemovals` set on the state after a boss cube lands, and a key
  // the validator does not know makes every save taken afterwards unloadable. It records a moment
  // inside one frame, not the game.
  'actorRemovals',
  // The frame's own measurements: how long this step took and how many steps have run are facts
  // about the session, not the game, and restoring them would make a save claim a history it
  // did not have.
  'wallDt', 'ticks',
  // A parked `wait` list is control flow, not game state: a save taken while a rule is waiting
  // resumes after the wait rather than mid-list, which is the same place a reload of the level
  // would be in.
  'waits',
  'expressionFunctions',
  // The instance clocks. A save is taken at a point in the world's time; an object's own clock is
  // an offset from it that lasts as long as the effect that set it, so it is not carried across.
  'entityClocks',
  // When each signal last arrived: a fact about this tick, read by a parked `waitForSignal`.
  'signalTimes',
  // Which `triggerOnce` rules are currently latched: a save resumes with the conditions as they
  // are when it loads, not with the history of when they changed.
  'onceLatch',
  // A function call is a stack of scopes that exists while the call runs, and the phase's own
  // visitor and caller are functions the loader could not encode: all three are rebuilt.
  'functionStack', 'runNestedRule', 'callFunction']);
const legacyDiscarded = new Set(['rendererStatus']);
// Imported actors run their own tic clocks and weapon machine, so these fields only
// exist once a game with an actor table has been played.
const optional = new Set(['areaEntries', 'intervals', 'decalCounter', 'lastShot', 'playerNoise', 'soundFlood', 'menuHistory', 'bunnyhop', 'spawnSequence',
  // A boss death is a latch the game keeps, and an ACS HudMessage is a caption with a hold time, so
  // both are carried rather than dropped — unlike the transients above.
  'bossDefeated', 'acsMessages', 'doomRandom',
  // Where the Icon of Sin is in its fight: the spots it has woken, which one it aims at next and
  // whether this is the shot an easy skill skips. Without it a save reloaded mid-fight restarts
  // the sequence from the first spot.
  'bossBrain',
  // How many of an item a level has dropped so far (`DropItem "Clip", 256, 5`); a save without it
  // is a save taken before anything died, which is no drop history at all. It was listed as omitted
  // right under a comment saying it had to travel, so the drop budget restarted on every load.
  'droppedItems',
  'scriptState', 'scriptWarning', 'damageAcc', 'musicRequest', 'musicScale', 'skyRequest', 'gravity', 'airControl', 'scriptLog',
  'messageCount', 'buttons', 'prevButtons', 'actorClock', 'thrustClock', 'crushClock', 'weaponClock', 'weaponSlot', 'weaponReady', 'playerMorph', 'cameraTextures',
  // The unscaled clock and the time scale: a save taken in slow motion comes back in slow motion,
  // and the wall clock keeps the timeline the level has been running for.
  'wallTime', 'timeScale',
  // A script's screen fade and the things' fall clock outlive a single frame.
  'screenFade', 'screenFadeFrom', 'screenFadeNow', 'fadeClock',
  // Teleport lines are derived from the map, but they are cached on the state on first use.
  'teleportLines',
  // Falling things keep their own tic clock, like the actor and projectile machines.
  'weaponTriggerHeld', 'weaponAltHeld', 'weaponRefireLabel', 'weaponEventActors',
  'weaponLight', 'weaponRaised', 'weaponAttack', 'projectileClock', 'gravityClock',
  // Where an addon keeps state of its own. Rules and scripts write the engine's fields through the API;
  // this one bag is theirs, so their data travels with a save without a field per addon.
  'addonState', 'waggles',
  // Save files are names the host knows about; the documents themselves live with the host, so a
  // record only carries the index a rule's `saveFileExists` condition reads, and the last error.
  'saveFiles', 'saveFileError',
  // Whether the player's flashlight was on. A game that carries one has it in the baseline, so this
  // is here for the other direction: a save written by a game that carried a torch, loaded after the
  // author took it out of the project, must still load rather than be refused for an unknown field.
  'flashlight']);
const fail = message => { throw new Error(`Invalid game save: ${message}`); };
const plain = value => value !== null && typeof value === 'object' &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(child => canonical(child) ?? 'null').join(',')}]`;
  return `{${Object.keys(value).filter(key => value[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}

/**
 * What one asset contributes to a save's identity, without its bytes.
 *
 * The identity is what refuses a save taken in a different game; it is not a signature. It used to
 * be built from the whole project, so a level holding a 206 MB model meant serialising 289 MB of
 * base64 — several times over, through a recursive canonicaliser that concatenates — and that is
 * what took the renderer down the moment Play was pressed. A stored asset already carries a content
 * hash in its file name; one that has never been saved is described by its length and its ends,
 * which no genuinely different payload matches by accident.
 */
function identityAsset(asset) {
  if (!asset || typeof asset !== 'object') return asset;
  const { src, ...meta } = asset;
  const payload = typeof src === 'string' ? src : '';
  return { ...meta, bytes: payload.length, ends: payload.length > 128 ? `${payload.slice(0, 64)}…${payload.slice(-64)}` : payload };
}

/** Compute once from the unmodified preview project, including every level and embedded asset. */
export async function gameSaveIdentity(project) {
  let content = project;
  if (project.game) {
    const activeData = levelData(project);
    const shared = Object.fromEntries(Object.entries(project).filter(([key]) => !Object.hasOwn(activeData, key)));
    content = { ...shared,
      game: { ...project.game, active: project.game.entry, levels: project.game.levels.map(level =>
        level.id === project.game.active ? { ...level, data: activeData } : level) } };
  }
  // Assets are described, never serialised: this is the whole point of `identityAsset`.
  const text = canonical(content.assets === undefined ? content
    : { ...content, assets: content.assets.map(identityAsset) });
  // `crypto.subtle` only exists in a secure context. The studio is happy to be opened over the
  // network (a phone on the same wifi, another machine on `http://192.168.…`), and there the
  // engine used to fail every preview with "Cannot read properties of undefined (reading
  // 'digest')". The identity is an accidental-mismatch check, not a signature, so a plain digest
  // is enough; it is prefixed differently so the two kinds can never be mistaken for each other.
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return `opendle-save-v1-fnv:${checksum(text)}`;
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(text));
  return `opendle-save-v1:${[...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

// Tagged containers avoid collisions with user variable names and preserve non-JSON values.
function encode(value, ancestors = new Set(), depth = 0) {
  if (depth > 80) fail('snapshot is too deeply nested');
  if (value === undefined) return { type: 'undefined' };
  if (typeof value === 'number' && !Number.isFinite(value)) return { type: 'number', value: String(value) };
  if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) return value;
  if (typeof value !== 'object' || ancestors.has(value)) fail('unsupported or cyclic runtime value');
  ancestors.add(value);
  const visit = child => encode(child, ancestors, depth + 1);
  let result;
  if (value instanceof Map) result = { type: 'map', value: [...value].map(([key, child]) => [visit(key), visit(child)]) };
  else if (value instanceof Set) result = { type: 'set', value: [...value].map(visit) };
  else if (Array.isArray(value)) result = { type: 'array', value: value.map(visit) };
  else if (plain(value)) result = { type: 'object', value: Object.entries(value).map(([key, child]) => {
    if (forbidden.has(key)) fail('unsafe property');
    return [key, visit(child)];
  }) };
  else fail('unsupported runtime object');
  ancestors.delete(value);
  return result;
}

function decode(value, budget = { nodes: 0 }, depth = 0) {
  if (++budget.nodes > 2_000_000 || depth > 80) fail('snapshot exceeds safety limits');
  if (value === null || ['string', 'boolean'].includes(typeof value)) return value;
  if (typeof value === 'number') { if (!Number.isFinite(value)) fail('unencoded number'); return value; }
  if (!plain(value) || Object.keys(value).some(key => key !== 'type' && key !== 'value')) fail('invalid encoded value');
  if (value.type === 'undefined' && Object.keys(value).length === 1) return undefined;
  if (value.type === 'number' && ['NaN', 'Infinity', '-Infinity'].includes(value.value)) return Number(value.value);
  if (!['object', 'array', 'map', 'set'].includes(value.type) || !Array.isArray(value.value)) fail('invalid container');
  const visit = child => decode(child, budget, depth + 1);
  if (value.type === 'array') return value.value.map(visit);
  if (value.type === 'set') {
    const result = new Set(value.value.map(visit));
    if (result.size !== value.value.length) fail('duplicate set entry');
    return result;
  }
  const result = value.type === 'map' ? new Map() : {};
  for (const pair of value.value) {
    if (!Array.isArray(pair) || pair.length !== 2) fail('invalid entry');
    const key = value.type === 'map' ? visit(pair[0]) : pair[0], child = visit(pair[1]);
    if (value.type === 'map') {
      if (result.has(key)) fail('duplicate map entry');
      result.set(key, child);
    } else {
      if (typeof key !== 'string' || forbidden.has(key) || Object.hasOwn(result, key)) fail('unsafe or duplicate property');
      result[key] = child;
    }
  }
  return result;
}

/**
 * Whether a stored save record still matches its own checksum.
 *
 * The save screen labels its slots from the record alone, so it needs the same test the loader runs
 * — otherwise a slot whose snapshot was damaged reads as a healthy save and refuses to load, which
 * is the report that screen always gets.
 */
export function saveRecordIntact(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record) || typeof record.checksum !== 'string') return false;
  const { checksum: savedChecksum, ...content } = record;
  return checksum(content) === savedChecksum;
}

// An accidental-corruption check, not an authentication mechanism.
function checksum(value) {
  const text = JSON.stringify(value);
  let a = 2166136261, b = 3339675911;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 16777619);
    b = Math.imul(b ^ text.charCodeAt(i), 2246822519);
  }
  return `${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}

function matchShape(value, template, path) {
  if (template === null || template === undefined) return;
  if (template instanceof Map || template instanceof Set) {
    if (!(value instanceof template.constructor)) fail(`${path} has the wrong collection type`);
  } else if (Array.isArray(template)) {
    if (!Array.isArray(value)) fail(`${path} must be an array`);
  } else if (plain(template)) {
    if (!plain(value)) fail(`${path} must be an object`);
    for (const [key, child] of Object.entries(template)) {
      if (!Object.hasOwn(value, key)) fail(`${path}.${key} is missing`);
      matchShape(value[key], child, `${path}.${key}`);
    }
  } else if (typeof value !== typeof template || typeof template === 'number' &&
    Number.isFinite(template) && !Number.isFinite(value)) fail(`${path} has the wrong value type`);
}

function validateRuntime(project, state, baseline) {
  if (!plain(state)) fail('snapshot must be an object');
  // Saves made before the player could stand on walls have no gravity axis.
  if (plain(state.player) && state.player.up === undefined) state.player.up = [...WORLD_UP];
  // Saves made before the player accumulated momentum at rest survive as at rest.
  if (!plain(state.momentum)) state.momentum = { x: 0, y: 0, z: 0 };
  if (!Number.isFinite(state.playerClock)) state.playerClock = 0;
  if (state.playerJumpQueued === undefined) state.playerJumpQueued = false;
  if (state.doomRandom === undefined) state.doomRandom = structuredClone(baseline.doomRandom);
  if (!Number.isFinite(state.turnHeld)) state.turnHeld = 0;
  if (!Number.isFinite(state.turnRequest)) state.turnRequest = 0;
  if (!Number.isFinite(state.bob)) state.bob = 0;
  // Saves written before a project could run Half-Life movement are Doom-movement saves.
  if (!['doom', 'source'].includes(state.motionModel)) state.motionModel = 'doom';
  if (!plain(state.motionSettings)) state.motionSettings = { ...HL2_MOVEMENT };
  if (!plain(state.motion)) state.motion = { x: 0, y: 0, z: 0 };
  if (typeof state.sourceGrounded !== 'boolean') state.sourceGrounded = false;
  if (!Number.isFinite(state.bobTimer)) state.bobTimer = 0;
  for (const key of Object.keys(state)) if (omitted.has(key) || !Object.hasOwn(baseline, key) && !optional.has(key)) fail(`unknown runtime field ${key}`);
  for (const [key, value] of Object.entries(baseline)) if (!omitted.has(key)) {
    if (!Object.hasOwn(state, key)) fail(`missing runtime field ${key}`);
    matchShape(state[key], value, key);
  }
  if (state.gameScreen !== 'playing' || !state.hasGame || state.playerStats.health <= 0 ||
    state.intermission !== null || state.hudState.cursor !== false ||
    state.menuRequests.length || state.bindingKey !== null) fail('save is not a resumable living game');
  if (state.time < 0 || !Number.isInteger(state.randomSeed) || state.randomSeed < 0 || state.randomSeed > 0xffffffff) fail('invalid clock or RNG');
  if (state.doomRandom !== undefined) {
    const random = state.doomRandom;
    const uint32 = value => Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
    if (!plain(random) || !uint32(random.seed) || !(random.streams instanceof Map) ||
      [...random.streams].some(([name, stream]) =>
        !['PosAttack', 'SPosAttack', 'CPosAttack', 'TryWalk', 'NewChaseDir',
          'CheckMissileRange', 'Defect', 'Chase', 'ActorTakeDamage', 'SkelFist', 'pr_troopattack',
          'pr_sargattack', 'pr_headattack', 'pr_bruisattack', 'ActorDie', 'MissileDamage',
          'CPosRefire', 'SpawnMapThing'].includes(name) || !plain(stream) ||
        !Number.isInteger(stream.index) || stream.index < 0 || stream.index > 20 ||
        !Array.isArray(stream.words) || stream.words.length !== 20 || !stream.words.every(uint32))) fail('invalid Doom RNG');
  }
  for (const key of ['x', 'y', 'angle', 'pitch']) if (!Number.isFinite(state.player[key])) fail(`invalid player ${key}`);
  if (state.player.z !== undefined && !Number.isFinite(state.player.z)) fail('invalid player z');
  const entities = new Map(baseline.entities.map(entity => [entity.id, entity])), seen = new Set();
  // A template is what the object was made from: the runtime's own copy when the level placed it,
  // and otherwise the project's — a cue may spawn a thing this skill did not place, and the save
  // still has to load. The project copy is initialised the way the runtime would, because that is
  // the shape the saved entity has.
  const templateFor = id => {
    const raw = (project.map.entities || []).find(item => item.id === id);
    return raw ? initialiseActorEntities(project, [structuredClone(raw)])[0] : null;
  };
  // The engine makes cameras itself (Camera: create a camera), so its own loader knows the shape
  // of one that no project placed: a save written while a cutscene camera is alive has to load.
  const cameraTemplate = entity => (isCamera(entity) ? buildCamera({ id: entity.id }) : null);
  for (const entity of state.entities) {
    if (!plain(entity) || seen.has(entity.id)) fail('unknown or duplicate entity');
    const resolved = () => entities.get(entity.id) ||
      (typeof entity.spawnedFrom === 'string' && (entities.get(entity.spawnedFrom) || templateFor(entity.spawnedFrom))) ||
      cameraTemplate(entity);
    let template = resolved();
    if (!template && typeof entity.spawnedFrom === 'string' && entity.spawnedFrom.startsWith('drop_template_')) {
      // A monster's dropped item is a clone of a template the dropper makes on the spot and keeps on
      // the level, not in any save — so a save taken after a kill could not be loaded at all (the
      // exported game said "unknown entity drop_1"). The template is derived from the project's
      // actor table, and the drop names the item it came from, so it is built again here. Saves
      // written before that field existed fall back to the drop's own actor/item name.
      const item = typeof entity.droppedFrom === 'string' && entity.droppedFrom ? entity.droppedFrom
        : String(entity.actorName || entity.name || '');
      if (item) { try { dropTemplate(project, item); } catch { /* no actor table: the failure below names it */ } }
      template = resolved();
    }
    // An action can make a new thing mid-game — A_PainDie lets three Lost Souls out of a Pain
    // Elemental — and no project placed it, so there is no template to compare against. The actor
    // table entry it was built from is enough to know it is the engine's own thing rather than an
    // addon's; without this, every save taken after a monster spawned another was refused as
    // "an addon changed the runtime state".
    // Both of the engine's own spawners use a name of their own: an actor action makes `spawned_N`,
    // and a script's `SpawnSpot`/`Thing_Spawn` makes `acs_spawn_N`. Only the first was accepted, so
    // every save taken after a script had spawned anything was refused as if an addon had done it.
    // The actor table is what explains it when the project has one; a hand-made level has none and
    // still spawns things by Doom editor number, which is the other way the engine knows a thing.
    const spawnedThing = !template && typeof entity.id === 'string' &&
      (entity.id.startsWith('spawned_') || entity.id.startsWith('acs_spawn_')) &&
      ((project.actors || []).some(actor => actor.id === (entity.actorId || entity.actor)) ||
        (Number.isFinite(entity.doomType) && Object.hasOwn(doomThings, entity.doomType)));
    if (!template && !spawnedThing) fail(`unknown entity ${entity.id}`);
    seen.add(entity.id);
    if (template) matchShape(entity, template, `entity ${entity.id}`);
    for (const key of ['x', 'y']) if (!Number.isFinite(entity[key])) fail('invalid entity position');
    if (entity.z !== undefined && !Number.isFinite(entity.z)) fail('invalid entity height');
  }
  if (!seen.has(baseline.entities.find(entity => entity.type === 'player').id)) fail('missing player entity');
  for (const key of ['sectors', 'walls']) {
    const originals = new Map(baseline[key].map(item => [item.id, item])), ids = new Set();
    if (state[key].length !== originals.size) fail(`incomplete ${key}`);
    for (const item of state[key]) {
      if (!plain(item) || !originals.has(item.id) || ids.has(item.id)) fail(`invalid ${key}`);
      ids.add(item.id); matchShape(item, originals.get(item.id), key);
    }
  }
  for (const [id, value] of state.timers) if (typeof id !== 'string' || typeof value !== 'number' || Number.isNaN(value)) fail('invalid script timer');
  if (state.intervals !== undefined) {
    if (!(state.intervals instanceof Map)) fail('invalid periodic clocks');
    for (const [key, due] of state.intervals) if (typeof key !== 'string' || !Number.isFinite(due) || due < 0) fail('invalid periodic clock');
  }
  // A save records which groups were switched off when it was taken, not which groups exist: the
  // project owns the set. Adding or deleting a group is an ordinary edit, and comparing the two sets
  // made every save taken before the edit unloadable ("invalid event group", "missing event
  // groups"). Only the values are checked here; `restoreGameSave` rebuilds the set from the project.
  for (const [, enabled] of state.groups) if (typeof enabled !== 'boolean') fail('invalid event group');
  // The save-file index a rule's condition reads: names only, so a damaged save cannot smuggle a
  // document (or a size) in through it.
  if (state.saveFiles !== undefined) {
    if (!(state.saveFiles instanceof Set)) fail('invalid save file list');
    for (const name of state.saveFiles) if (typeof name !== 'string' || !name.length || name.length > 80) fail('invalid save file name');
  }
  if (state.saveFileError !== undefined && typeof state.saveFileError !== 'string') fail('invalid save file error');
  // The objects this level has, plus the ones it made while playing: a spawned enemy is a real
  // object with its own animation, its own per-object rules and its own fired marks, and a save
  // written while it is alive has to load.
  const entityIds = new Set([...project.map.entities.map(entity => entity.id),
    ...(Array.isArray(state.entities) ? state.entities.map(entity => entity?.id).filter(id => typeof id === 'string') : [])]);
  const events = new Set((project.events || []).flatMap(event => event.forEachType
    ? project.map.entities.filter(entity => entity.type === event.forEachType).map(entity => `${event.id}:${entity.id}`)
    : [event.id]));
  for (const id of state.fired) {
    if (typeof id !== 'string') fail('invalid fired event');
    if (events.has(id)) continue;
    // A per-object rule that fired for an object the level made: the same rule, another owner.
    const cut = id.lastIndexOf(':');
    if (cut > 0 && entityIds.has(id.slice(cut + 1)) &&
      (project.events || []).some(event => event.id === id.slice(0, cut) &&
        (event.forEachType || state.entities.some(entity => entity.id === id.slice(cut + 1) &&
          entity.spawnedFrom === event.ownerId)))) continue;
    // A `for each (projectile)` rule fires once per *missile*, and a missile is not a map object:
    // its owner id is the missile's own number (`runtime.js` records `event.id:ownerId`). The
    // whitelist above is built from map entities, so one such rule — and every imported Doom
    // project ships them — made every later save of the level unloadable, blamed on an addon.
    if (cut > 0 && /^\d+$/.test(id.slice(cut + 1)) &&
      (project.events || []).some(event => event.id === id.slice(0, cut) && event.forEachType === 'projectile')) continue;
    fail('invalid fired event');
  }
  for (const [key, allowed] of [['keys', KEYS], ['weapons', WEAPONS]])
    for (const id of state.inventory[key]) if (!allowed.includes(id)) fail('invalid inventory');
  if (!WEAPONS.includes(state.inventory.selectedWeapon) || !state.inventory.weapons.has(state.inventory.selectedWeapon))
    fail('invalid selected weapon');
  const stringSet = (set, allowed, label) => {
    for (const id of set) if (typeof id !== 'string' || allowed && !allowed.has(id)) fail(`invalid ${label}`);
  };
  if (state.areaEntries !== undefined) {
    if (!(state.areaEntries instanceof Set)) fail('invalid area entries');
    stringSet(state.areaEntries, null, 'area entries');
  }
  const wallIds = new Set(project.map.walls.map(wall => wall.id));
  stringSet(state.animationFinished, entityIds, 'finished animations');
  stringSet(state.worldTriggers.cross, wallIds, 'crossed walls');
  stringSet(state.worldTriggers.shoot, wallIds, 'shot walls');
  if (state.worldTriggers.use !== null && !wallIds.has(state.worldTriggers.use)) fail('invalid used wall');
  if (state.worldTriggers.useSpecial !== undefined && state.worldTriggers.useSpecial !== null &&
    !wallIds.has(state.worldTriggers.useSpecial)) fail('invalid used special wall');
  const numberMap = (map, label) => {
    for (const [key, value] of map) if (typeof key !== 'string' || typeof value !== 'number' || Number.isNaN(value)) fail(`invalid ${label}`);
  };
  // Saves written before damage sampling skipped things without health hold `undefined` samples.
  // A sample is only the last health seen, so dropping the unusable ones restores the game and
  // the condition simply waits for the next change.
  if (state.entitySamples instanceof Map)
    for (const [key, value] of state.entitySamples)
      if (typeof value !== 'number' || Number.isNaN(value)) state.entitySamples.delete(key);
  for (const key of ['entitySamples', 'shaderUniforms']) numberMap(state[key], key);
  // Keyed by the thing's number, not by a name, so `numberMap` (which insists on string keys and
  // would refuse every real save) is not the check for it.
  if (state.droppedItems instanceof Map)
    for (const [key, value] of state.droppedItems)
      if (!(typeof key === 'number' || typeof key === 'string') || typeof value !== 'number' || !Number.isFinite(value))
        fail('invalid dropped items');
  numberMap(state.hudState.statSamples, 'HUD stat samples');
  const objectMap = (map, allowed, fields, label) => {
    for (const [id, item] of map) {
      if (typeof id !== 'string' || allowed && !allowed.has(id) || !plain(item)) fail(`invalid ${label}`);
      for (const [key, type] of Object.entries(fields))
        if (typeof item[key] !== type || type === 'number' && !Number.isFinite(item[key])) fail(`invalid ${label}.${key}`);
    }
  };
  objectMap(state.spriteAnimations, entityIds, { clipId: 'string', name: 'string', start: 'number' }, 'sprite animations');
  objectMap(state.weaponAnimations, new Set(WEAPONS), { clipId: 'string', start: 'number' }, 'weapon animations');
  objectMap(state.enemyMoves, entityIds, { direction: 'number', remaining: 'number' }, 'enemy movement');
  objectMap(state.animations, entityIds, { clip: 'string', speed: 'number', loop: 'boolean', playing: 'boolean', revision: 'number' }, 'model animations');
  const sectorIds = new Set(project.map.sectors.map(sector => sector.id));
  if (state.waggles !== undefined) {
    if (!Array.isArray(state.waggles)) fail('invalid plane waggles');
    for (const waggle of state.waggles) {
      if (!plain(waggle) || !Array.isArray(waggle.sectorIds) ||
        !waggle.sectorIds.every(id => sectorIds.has(id)) ||
        !(waggle.original instanceof Map) || waggle.original.size !== waggle.sectorIds.length ||
        !waggle.sectorIds.every(id => Number.isFinite(waggle.original.get(id))) ||
        !['floorHeight', 'ceilingHeight'].includes(waggle.property) ||
        typeof waggle.ceiling !== 'boolean' || waggle.ceiling !== (waggle.property === 'ceilingHeight') ||
        !['accumulator', 'accDelta', 'scale', 'targetScale', 'scaleDelta', 'timer', 'tics', 'pending']
          .every(key => Number.isFinite(waggle[key]))) fail('invalid plane waggle');
    }
  }
  // Saves written before stairs could start one step at a time have no `starting`; it is the same
  // as a stroke that has already begun.
  for (const motion of state.sectorMotions.values()) if (motion.starting === undefined) motion.starting = 0;
  for (const [key, motion] of state.sectorMotions) {
    if (!plain(motion) || !sectorIds.has(motion.sectorId) || !['floorHeight', 'ceilingHeight', 'light'].includes(motion.surface) ||
      key !== `${motion.sectorId}:${motion.surface}` || !['out', 'return'].includes(motion.direction) ||
      !['origin', 'waiting', 'starting', 'height', 'speed'].every(field => Number.isFinite(motion[field])) ||
      motion.moveCeiling !== undefined && (typeof motion.moveCeiling !== 'boolean' || motion.surface !== 'floorHeight')) fail('invalid sector motion');
  }
  if (state.hudState.elements.size !== baseline.hudState.elements.size) fail('missing HUD elements');
  for (const [id, element] of state.hudState.elements) {
    if (!baseline.hudState.elements.has(id)) fail('unknown HUD element');
    matchShape(element, baseline.hudState.elements.get(id), `HUD ${id}`);
  }
  // Which HUD screens were on. A save written before screens existed has none, and restoring it
  // must leave the game HUD up rather than fail, so the map is optional.
  if (state.hudState.screens !== undefined) {
    const screenIds = new Set([MAIN_HUD_SCREEN, ...(project.hud?.screens || []).map(screen => screen.id)]);
    if (!(state.hudState.screens instanceof Map)) fail('invalid HUD screens');
    for (const [id, shown] of state.hudState.screens)
      if (typeof id !== 'string' || typeof shown !== 'boolean' || !screenIds.has(id)) fail('invalid HUD screen');
  }
  // The live arrays. A save written before arrays existed has none, and restoring it must leave the
  // authored grids in place rather than fail, so the record is optional and checked cell by cell.
  if (state.arrays !== undefined) {
    if (!plain(state.arrays)) fail('invalid arrays');
    for (const [name, array] of Object.entries(state.arrays)) {
      const authored = project.arrays?.[name];
      if (!authored) fail(`save has an array the project does not: ${name}`);
      if (!Array.isArray(array) || array.length !== authored.cells.length) fail(`invalid array ${name}`);
      for (const row of array) {
        if (!Array.isArray(row) || row.length !== authored.cells[0].length) fail(`invalid array ${name}`);
        for (const cell of row) {
          if (typeof cell !== authored.type) fail(`invalid array ${name} cell`);
          if (authored.type === 'number' && (!Number.isFinite(cell) || Math.abs(cell) > 1e12)) fail(`invalid array ${name} cell`);
          if (authored.type === 'string' && cell.length > 4096) fail(`invalid array ${name} cell`);
        }
      }
    }
  }
  // The live dictionaries. Like the arrays, the record is optional — a save written before they
  // existed must still load — and every entry is checked against the bounds a rule can write.
  if (state.dictionaries !== undefined) {
    if (!plain(state.dictionaries)) fail('invalid dictionaries');
    for (const [name, entries] of Object.entries(state.dictionaries)) {
      if (!project.dictionaries?.[name]) fail(`save has a dictionary the project does not: ${name}`);
      if (!plain(entries) || Array.isArray(entries)) fail(`invalid dictionary ${name}`);
      for (const [key, value] of Object.entries(entries)) {
        if (typeof key !== 'string' || !key.length || key.length > 80) fail(`invalid dictionary ${name} key`);
        if (typeof value === 'number') {
          if (!Number.isFinite(value) || Math.abs(value) > 1e12) fail(`invalid dictionary ${name} value`);
        } else if (typeof value !== 'string' || value.length > 4096) fail(`invalid dictionary ${name} value`);
      }
    }
  }
  const hudClips = new Set((project.hud?.animations || []).map(clip => clip.id));
  objectMap(state.hudState.playing, hudClips, { time: 'number' }, 'HUD animations');
  stringSet(state.hudState.finished, hudClips, 'finished HUD animations');
  stringSet(state.hudState.clicked, new Set(baseline.hudState.elements.keys()), 'clicked HUD elements');
  if (state.projectiles.length > 256 || state.impacts.length > 256) fail('too many projectile effects');
  const projectileIds = new Set();
  for (const projectile of state.projectiles) {
    if (!plain(projectile) || !Number.isInteger(projectile.id) || projectile.id <= 0 || projectileIds.has(projectile.id) ||
      !['x', 'y', 'z', 'dx', 'dy', 'dz', 'age', 'speed', 'damage', 'diceSides', 'radius'].every(key => Number.isFinite(projectile[key])) ||
      // A shooter the engine spawned and then removed — `Thing_Remove`, or the engine's own
      // `remove_dead_enemies` — leaves its missile in flight, which is normal: `forgetEntity` cleans
      // every other per-id record and the missile flies on. Requiring a live owner made a save taken
      // in those seconds refused for the whole level.
      !(projectile.ownerId === '$player' || entityIds.has(projectile.ownerId) ||
        typeof projectile.ownerId === 'string' &&
        (projectile.ownerId.startsWith('spawned_') || projectile.ownerId.startsWith('acs_spawn_')))) fail('invalid projectile');
    projectileIds.add(projectile.id);
  }
  for (const impact of state.impacts) {
    if (!plain(impact) || typeof impact.id !== 'string' || typeof impact.clipId !== 'string' ||
      !['x', 'y', 'z', 'start'].every(key => Number.isFinite(impact[key]))) fail('invalid impact');
  }
  if (state.menuHistory !== undefined && (!Array.isArray(state.menuHistory) || state.menuHistory.length)) fail('invalid menu history');
  // Decal ids must keep counting up after a load, or a new spray collides with one
  // already in the impact list.
  if (state.decalCounter !== undefined && (!Number.isInteger(state.decalCounter) || state.decalCounter < 0)) fail('invalid decal counter');
  if (state.lastShot !== undefined && state.lastShot !== null &&
    (!plain(state.lastShot) || !Number.isFinite(state.lastShot.time) || !Array.isArray(state.lastShot.hits))) fail('invalid last shot');
  if (state.playerNoise !== undefined &&
    (!plain(state.playerNoise) || !['x', 'y', 'time'].every(key => Number.isFinite(state.playerNoise[key])))) fail('invalid player noise');
  if (state.soundFlood !== undefined && (!plain(state.soundFlood) || !(state.soundFlood.reached instanceof Map))) fail('invalid sound propagation');
  if (state.flashlight !== undefined) {
    const torch = state.flashlight;
    if (!plain(torch) || typeof torch.on !== 'boolean' || typeof torch.key !== 'string' ||
      !plain(torch.light) || !Number.isFinite(torch.light.intensity)) fail('invalid flashlight');
  }
  if (state.addonState !== undefined) {
    const bag = state.addonState;
    if (!plain(bag) || Object.keys(bag).length > 256) fail('invalid addon state');
    // It ends up in a save file, so it is plain JSON and nothing else.
    for (const value of Object.values(bag)) {
      if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') fail('invalid addon state');
      try { JSON.stringify(value); } catch { fail('invalid addon state'); }
    }
  }
  if (state.scriptState !== undefined && state.scriptState !== null) {
    try { baseline.scripts.restore(state.scriptState); }
    catch (error) { fail(error.message); }
  }
}

/** Capture only portable runtime data; assets, project documents and GPU/physics handles are excluded. */
export function captureGameSave(project, state, identity) {
  if (typeof identity !== 'string' || !identity.length) fail('missing game identity');
  if (!state.hasGame || !(state.playerStats?.health > 0) || state.intermission) fail('only a living game outside intermission can be saved');
  const portable = Object.fromEntries(Object.entries(state).filter(([key]) => !omitted.has(key)));
  // An instance's own time scale is an offset from the world clock, not a fact about the save, and
  // the entity shape check would refuse the field it does not know.
  if (Array.isArray(portable.entities) && portable.entities.some(entity => entity?.timeScale !== undefined)) {
    portable.entities = portable.entities.map(entity => {
      if (!entity || entity.timeScale === undefined) return entity;
      const { timeScale, ...rest } = entity;
      return rest;
    });
  }
  const scriptState = state.scriptState;
  if (scriptState !== null && scriptState !== undefined) portable.scriptState = scriptState;
  portable.gameScreen = 'playing';
  portable.hudState = { ...state.hudState, cursor: false };
  portable.menuRequests = [];
  portable.bindingKey = null;
  if (Object.hasOwn(portable, 'menuHistory')) portable.menuHistory = [];
  const snapshot = encode(portable);
  // Whatever is written has to be readable: a save whose own loader refuses it is worse than no save at
  // all, because the player is told it worked. An addon that adds a field of its own to the state would
  // otherwise produce exactly that, so the same check the loader runs is run before the file is kept.
  const readable = decode(snapshot);
  try { validateRuntime(project, readable, createRuntime(project, { settings: gameSettings(readable.settings) })); }
  catch (error) { fail(`${error.message.replace(/^Invalid game save: /, '')} (an addon changed the runtime state)`); }
  const physicsData = state.physics ? state.physics.saveState() : null;
  if (physicsData) validatePhysicsState(physicsData);
  const record = { version: GAME_SAVE_VERSION, identity, levelId: project.game?.active ?? null,
    createdAt: new Date().toISOString(), snapshot, physicsData };
  record.checksum = checksum(record);
  return record;
}

/**
 * Restores runtime BEFORE preview creation. After preview creates physics, call
 * runtime.physics.restoreState(physicsData) to undo initial body synchronization.
 * The supplied project selects the saved campaign level only after validation succeeds.
 */
export function restoreGameSave(project, record, identity) {
  if (!plain(record) || record.version !== GAME_SAVE_VERSION || typeof identity !== 'string' ||
    !identity.length || record.identity !== identity) fail('save belongs to a different game or version');
  if (typeof record.createdAt !== 'string' || !Number.isFinite(Date.parse(record.createdAt)) ||
    typeof record.checksum !== 'string' || !Object.hasOwn(record, 'physicsData')) fail('invalid record metadata');
  if (!saveRecordIntact(record)) fail('snapshot checksum mismatch');
  let selected = project;
  if (project.game) {
    const level = project.game.levels.find(level => level.id === record.levelId);
    if (!level) fail('unknown campaign level');
    if (record.levelId !== project.game.active) {
      selected = { ...project, ...level.data };
      // A game-wide sheet belongs to the game, not to the level it was written on, so the level's
      // own data has none of its rules or groups. The runtime below is built from this copy: without
      // them a save that carries one of those groups was refused whole as "invalid event group", and
      // the level started without the game's own rules.
      applyGameScopedSheets(selected, gameScopedSheets(project));
    }
  } else if (record.levelId !== null) fail('unexpected campaign level');
  const restored = decode(record.snapshot);
  if (plain(restored)) for (const key of legacyDiscarded) delete restored[key];
  if (!plain(restored) || !plain(restored.settings)) fail('missing game settings');
  const settings = gameSettings(restored.settings);
  const runtime = createRuntime(selected, { settings });
  validateRuntime(selected, restored, runtime);
  if (record.physicsData !== null) validatePhysicsState(record.physicsData, physicsEntityIds(selected, restored.entities));
  Object.assign(runtime, restored);
  if (project.game && record.levelId !== project.game.active) selectGameLevel(project, record.levelId);
  // Who owns the flashlight key is a property of the project, not of the moment that was saved: a
  // snapshot written while a rule switched the beam, loaded into a build without that rule, would
  // otherwise leave the key with nobody and the torch permanently dark.
  if (runtime.flashlight) runtime.flashlight.scripted = flashlightScripted(project);
  // The set of event groups is the project's too; the save only says which of them were switched
  // off. Taking its map whole dropped a group added after the save (its rules would be skipped as
  // "disabled" because the id was missing) and kept one deleted since.
  const groups = new Map((project.eventGroups || []).map(group => [group.id, group.enabled !== false]));
  for (const [id, enabled] of runtime.groups || []) if (groups.has(id)) groups.set(id, enabled);
  runtime.groups = groups;
  return { runtime, physicsData: record.physicsData === null ? null : structuredClone(record.physicsData) };
}
