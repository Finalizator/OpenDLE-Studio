import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addEmptyLevel } from '../shared/game-levels.js';
import { createProject, validateProject } from '../shared/project.js';
import { installEngineScripts } from '../shared/engine-script.js';
import { installAddon, removeAddon } from '../shared/addons.js';
import { installGameMenu } from '../shared/game-menu.js';
import { defaultTerrain } from '../public/terrain-panel.js';
import { assembleGameLevels, selectGameLevel, nextGameLevel, parseLevelRoutes, gameLevelAssetIds, cloneForLevelSwitch, stripInactiveLevels } from '../shared/game-levels.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { continueIntermission } from '../shared/intermission.js';
import { importWad } from '../server/import.js';
import { applyTool } from '../server/tools.js';
import { ProjectStore } from '../server/store.js';
import { encodeImage } from '../server/import.js';

function level(x = 0) {
  const project = installEngineScripts(createProject());
  project.map.entities.find(entity => entity.type === 'player').x = x;
  installGameMenu(project);
  return project;
}
function game() {
  return assembleGameLevels([{ id: 'MAP01', project: level(10) }, { id: 'MAP02', project: level(20) }],
    'MAP01', 'Two-level game').project;
}

test('campaign assembly retains shared SNDINFO aliases through map switching and JSON export', () => {
  const a = level(), b = level();
  a.soundAliases = { aliases: { 'terminal/beep': 'DSBEEP' }, random: { 'guard/sight': ['DSGUARD1', 'DSGUARD2'] } };
  b.soundAliases = structuredClone(a.soundAliases);
  const p = assembleGameLevels([{ id: 'MAP01', project: a }, { id: 'MAP02', project: b }], 'MAP01', 'Sounds').project;
  assert.deepEqual(p.soundAliases, a.soundAliases);
  assert.notEqual(p.soundAliases, a.soundAliases);
  for (const map of p.game.levels) assert.equal(map.data.soundAliases, undefined);
  selectGameLevel(p, 'MAP02');
  assert.deepEqual(JSON.parse(JSON.stringify(p)).soundAliases, a.soundAliases);
});

test('all levels remain editable across switching, serialization, MCP selection and disk persistence', () => {
  const p = game(); validateProject(p);
  p.map.entities.find(entity => entity.type === 'player').x = 42;
  p.variables.score = 7;
  selectGameLevel(p, 'MAP02'); assert.equal(p.map.entities.find(entity => entity.type === 'player').x, 20);
  p.map.entities.find(entity => entity.type === 'player').x = 99;
  selectGameLevel(p, 'MAP01'); assert.equal(p.map.entities.find(entity => entity.type === 'player').x, 42);
  assert.equal(p.variables.score, 7);
  const serialized = JSON.parse(JSON.stringify(p)); validateProject(serialized);
  const result = applyTool(serialized, 'game_level_select', { levelId: 'MAP02' });
  assert.equal(result.project.map.entities.find(entity => entity.type === 'player').x, 99);
  const routed = applyTool(result.project, 'game_level_set_routes', { levelId: 'MAP02', next: 'MAP01', secretNext: null, entry: true }).project;
  assert.equal(routed.game.entry, 'MAP02');
  assert.equal(routed.game.levels[1].next, 'MAP01');
  const root = mkdtempSync(join(tmpdir(), 'opendle-levels-'));
  try {
    const path = join(root, 'project.json'), store = new ProjectStore(path);
    store.update(result.project, 0);
    const loaded = new ProjectStore(path).snapshot().project;
    selectGameLevel(loaded, 'MAP01'); assert.equal(loaded.map.entities.find(entity => entity.type === 'player').x, 42);
  } finally { rmSync(root, { recursive: true }); }
});

test('shared assets deduplicate and conflicting generated atlases retain correct per-level references', () => {
  const a = level(), b = level();
  const image = pixels => ({ id: 'same_atlas', name: 'Atlas', kind: 'sprite', width: 1, height: 1,
    src: encodeImage({ width: 1, height: 1, pixels: new Uint8Array(pixels) }) });
  a.assets.push(image([255, 0, 0, 255])); b.assets.push(image([0, 255, 0, 255]));
  a.assets.push({ ...a.assets.at(-1), id: 'same_alias' });
  for (const p of [a, b]) p.hud.elements.find(item => item.type === 'image' || item.type === 'panel').assetId = 'same_atlas';
  a.hud.elements.find(item => item.assetId === 'same_atlas').assetId = 'same_alias';
  const p = assembleGameLevels([{ id: 'MAP01', project: a }, { id: 'MAP02', project: b }], 'MAP01', 'Assets').project;
  validateProject(p);
  const first = p.hud.elements.find(item => item.assetId === 'same_atlas');
  selectGameLevel(p, 'MAP02');
  const second = p.hud.elements.find(item => item.id === first.id);
  assert.notEqual(second.assetId, first.assetId);
  assert.ok(gameLevelAssetIds(p).includes(second.assetId));
  assert.equal(gameLevelAssetIds(p).includes(first.assetId), false);
  assert.equal(p.assets.filter(asset => asset.name === 'Atlas').length, 2);
  for (const sound of p.assets.filter(asset => asset.kind === 'sound'))
    assert.equal(p.assets.filter(asset => asset.name === sound.name && asset.kind === 'sound').length, 1);
});

test('a colliding asset is renamed everywhere a level points at it, materials and foliage included', () => {
  const a = level(), b = level();
  const image = pixels => ({ id: 'same_atlas', name: 'Atlas', kind: 'sprite', width: 1, height: 1,
    src: encodeImage({ width: 1, height: 1, pixels: new Uint8Array(pixels) }) });
  a.assets.push(image([255, 0, 0, 255])); b.assets.push(image([0, 255, 0, 255]));
  // A PBR material and a foliage layer on the second level both name that asset. The assembly
  // renames the collision so the two levels keep their own artwork, and every reference has to
  // follow — a material that kept the old id drew the other level's texture, and a foliage layer
  // pointed at an asset its level no longer carried.
  b.materials = [{ id: 'mat_b', name: 'Brick', channels: { baseColor: 'same_atlas', normal: 'same_atlas' },
    preview: { size: 64, channels: { baseColor: 'same_atlas' } }, scale: { u: 1, v: 1 } }];
  b.terrain = { ...defaultTerrain(), foliage: { version: 1, chunkSize: 128, layers: [
    { id: 'grass', name: 'Grass', kind: 'sprite', assetId: 'same_atlas', visible: true, density: .6,
      scale: { min: 1, max: 1 }, tilt: 0, uneven: 0, height: 64, instances: [] }] } };
  const p = assembleGameLevels([{ id: 'MAP01', project: a }, { id: 'MAP02', project: b }], 'MAP01', 'Collision').project;
  validateProject(p);
  selectGameLevel(p, 'MAP02');
  const material = p.materials.find(item => item.id === 'mat_b');
  assert.ok(material, 'the material travels with its level');
  assert.notEqual(material.channels.baseColor, 'same_atlas', 'the renamed asset is used');
  assert.ok(p.assets.some(asset => asset.id === material.channels.baseColor), 'and it exists in the project');
  assert.equal(material.channels.normal, material.channels.baseColor, 'every channel follows the same rename');
  const layer = p.terrain.foliage.layers.find(item => item.id === 'grass');
  assert.notEqual(layer.assetId, 'same_atlas');
  assert.ok(p.assets.some(asset => asset.id === layer.assetId), 'the foliage layer points at artwork it carries');
});

test('campaign routing follows conventional normal/secret exits and declarative MAPINFO overrides', () => {
  const routes = parseLevelRoutes(['map MAP01 "Arrival" { next = "MAP03"\n secretnext = "MAP02" }\nmap MAP03 { next = EndGameC }']);
  const p = assembleGameLevels(['MAP01', 'MAP02', 'MAP03', 'MAP15', 'MAP16', 'MAP30', 'MAP31', 'MAP32']
    .map(id => ({ id, project: level() })), 'MAP01', 'Routing', routes).project;
  validateProject(p);
  assert.equal(p.game.levels[0].name, 'Arrival');
  assert.equal(nextGameLevel(p.game), 'MAP03'); assert.equal(nextGameLevel(p.game, true), 'MAP02');
  selectGameLevel(p, 'MAP03'); assert.equal(nextGameLevel(p.game), null);
  selectGameLevel(p, 'MAP15'); assert.equal(nextGameLevel(p.game, true), 'MAP31');
  selectGameLevel(p, 'MAP31'); assert.equal(nextGameLevel(p.game), 'MAP16'); assert.equal(nextGameLevel(p.game, true), 'MAP32');
  selectGameLevel(p, 'MAP30'); assert.equal(nextGameLevel(p.game), null);
});

test('a MAPINFO map header written with lookup or a keyword still routes', () => {
  // GZDoom's own mapinfo files spell every block `map MAP01 lookup "HUSTR_1"`, and the parser's
  // header regex allowed only a quoted literal — so gzdoom.pk3's MAPINFO parsed to zero routes and
  // an imported mod lost every exit, sky, music and light mode it declared.
  const routes = parseLevelRoutes([[
    'map MAP01 lookup "HUSTR_1" { next = "MAP03"\n secretnext = "MAP02" }',
    'map MAP02 $HUSTR_2 { next = MAP04 }',
    'map MAP03 "Arrival" { next = EndGameC }',
  ].join('\n')]);
  assert.equal(routes.size, 3);
  assert.equal(routes.get('MAP01').next, 'MAP03');
  assert.equal(routes.get('MAP01').secretNext, 'MAP02');
  assert.equal(routes.get('MAP02').next, 'MAP04');
  // A lookup key is not a display name; only the quoted form names the level.
  assert.equal(routes.get('MAP01').name, undefined);
  assert.equal(routes.get('MAP03').name, 'Arrival');
});

test('active-level images include indirect rotation views across switching and saved snapshots', () => {
  const a = level(), b = level();
  const frame = id => ({ id, name: id, kind: 'sprite', width: 1, height: 1, offsetX: 0, offsetY: 1,
    src: encodeImage({ width: 1, height: 1, pixels: new Uint8Array([255, 0, 0, 255]) }) });
  const front = frame('enemy_front'), side = frame('enemy_side'), back = frame('enemy_back');
  front.rotations = Array.from({ length: 8 }, (_, i) => ({ assetId: i ? side.id : front.id, flip: i > 4 }));
  side.rotations = Array.from({ length: 8 }, (_, i) => ({ assetId: i ? back.id : front.id, flip: false }));
  a.assets.push(front, side, back, frame('unrelated_image'));
  a.map.entities.find(entity => entity.type === 'player').spriteAsset = front.id;
  const p = assembleGameLevels([{ id: 'MAP01', project: a }, { id: 'MAP02', project: b }],
    'MAP01', 'Directional sprites').project;
  const expected = [front.id, side.id, back.id];
  for (const id of expected) assert.ok(gameLevelAssetIds(p).includes(id), id);
  assert.equal(gameLevelAssetIds(p).includes('unrelated_image'), false);
  selectGameLevel(p, 'MAP02');
  for (const id of expected) assert.ok(p.game.levels[0].assetIds.includes(id), id);
  assert.equal(gameLevelAssetIds(p).includes(front.id), false);
  validateProject(p);
  const loaded = JSON.parse(JSON.stringify(p));
  selectGameLevel(loaded, 'MAP01');
  for (const id of expected) assert.ok(gameLevelAssetIds(loaded).includes(id), id);
  validateProject(loaded);
});

test('level transitions preserve health/ammo/weapons, clear keys, and reset runtime world state', () => {
  const p = game(), s = createRuntime(p);
  stepRuntime(p, s, 0, new Set());
  s.playerStats.health = 63; s.playerStats.armor = 25; s.playerStats.bullets = 17;
  s.inventory.weapons.add('shotgun'); s.inventory.keys.add('blueCard');
  selectGameLevel(p, 'MAP02');
  const next = createRuntime(p, { progress: { playerStats: s.playerStats, inventory: s.inventory } });
  stepRuntime(p, next, 0, new Set());
  assert.deepEqual([next.playerStats.health, next.playerStats.armor, next.playerStats.bullets], [63, 25, 17]);
  assert.ok(next.inventory.weapons.has('shotgun')); assert.equal(next.inventory.keys.size, 0);
  assert.equal(s.inventory.keys.size, 1);
  assert.equal(next.player.x, 20); assert.equal(next.time, 0);
  const fresh = createRuntime(p); stepRuntime(p, fresh, 0, new Set()); assert.equal(fresh.playerStats.health, 100);
});

test('finish/load level actions request an actual campaign transition and validate targets', () => {
  const p = game(), event = { id: 'exit_test', name: 'Exit', enabled: true, once: true, condition: { type: 'onStart' },
    actions: [{ type: 'finishLevel', exit: 'normal' }] };
  p.events.push(event); validateProject(p);
  const s = createRuntime(p); stepRuntime(p, s, 0, new Set());
  assert.equal(s.gameScreen, 'intermission'); assert.deepEqual(s.menuRequests, []);
  continueIntermission(s);
  assert.deepEqual(s.menuRequests, [{ type: 'level', levelId: 'MAP02', carryProgress: true }]);
  event.actions = [{ type: 'loadGameLevel', levelId: 'MAP02' }]; validateProject(p);
  const load = createRuntime(p); stepRuntime(p, load, 0, new Set());
  assert.deepEqual(load.menuRequests, [{ type: 'level', levelId: 'MAP02', carryProgress: false }]);
  event.actions[0].levelId = 'MISSING'; assert.throws(() => validateProject(p), /unknown game level/);
});

test('restart this level reloads the active one from its document', () => {
  const p = game(), event = { id: 'restart_test', name: 'Restart', sheetId: p.eventSheets[0].id,
    enabled: true, once: true, condition: { type: 'always' }, actions: [{ type: 'restartLevel' }] };
  p.events.push(event);
  validateProject(p);
  const state = createRuntime(p);
  stepRuntime(p, state, 0, new Set());
  assert.deepEqual(state.menuRequests, [{ type: 'level', levelId: p.game.active, carryProgress: false }]);
});

test('malformed inactive maps, missing routes/assets, duplicate IDs and recursive data fail validation', () => {
  for (const mutate of [
    p => { p.game.levels[1].data.map.walls[0].a = 'unknown'; },
    p => { p.game.levels[1].next = 'unknown'; },
    p => { p.game.entry = 'unknown'; },
    p => { p.game.levels[1].assetIds.push('unknown'); },
    // The open level is held to the same rule: a dangling reference there is the same corruption.
    p => { p.game.levels.find(level => level.id === p.game.active).assetIds.push('unknown'); },
    p => { p.game.levels[1].id = 'MAP01'; },
    p => { p.game.levels[1].data.game = p.game; },
  ]) { const p = game(); mutate(p); assert.throws(() => validateProject(p)); }
  assert.throws(() => selectGameLevel(game(), 'unknown'), /Unknown/);
  assert.throws(() => selectGameLevel(level(), 'MAP02'), /only one level/);
});

function wadBytes() {
  const vertices = Buffer.alloc(16), lines = Buffer.alloc(56), things = Buffer.alloc(10), side = Buffer.alloc(30), sector = Buffer.alloc(26);
  [[-128, -128], [128, -128], [128, 128], [-128, 128]].forEach(([x, y], i) => {
    vertices.writeInt16LE(x, i * 4); vertices.writeInt16LE(y, i * 4 + 2);
    lines.writeUInt16LE(i, i * 14); lines.writeUInt16LE((i + 1) % 4, i * 14 + 2); lines.writeUInt16LE(65535, i * 14 + 12);
  });
  lines.writeUInt16LE(11, 6); things.writeUInt16LE(1, 6); things.writeUInt16LE(7, 8); sector.writeInt16LE(128, 2);
  side.write('-', 4); side.write('-', 12); side.write('-', 20); sector.write('-', 4); sector.write('-', 12);
  const maps = ['MAP01', 'MAP02'].flatMap(id => [[id, Buffer.alloc(0)], ['THINGS', things], ['LINEDEFS', lines],
    ['SIDEDEFS', side], ['VERTEXES', vertices], ['SECTORS', sector]]);
  const lumps = [['PLAYPAL', Buffer.alloc(768)], ...maps], directory = 12 + lumps.reduce((sum, [, b]) => sum + b.length, 0);
  const bytes = Buffer.alloc(directory + lumps.length * 16); bytes.write('PWAD'); bytes.writeUInt32LE(lumps.length, 4); bytes.writeUInt32LE(directory, 8);
  let offset = 12;
  for (const [i, [name, data]] of lumps.entries()) {
    data.copy(bytes, offset); const entry = directory + i * 16; bytes.writeUInt32LE(offset, entry);
    bytes.writeUInt32LE(data.length, entry + 4); bytes.write(name, entry + 8, 8); offset += data.length;
  }
  return bytes;
}

test('full WAD imports retain every native map, share assets and compile original exit specials', () => {
  const bytes = wadBytes(), { project: p } = importWad(bytes);
  validateProject(p); assert.deepEqual(p.game.levels.map(level => level.id), ['MAP01', 'MAP02']);
  assert.equal(p.game.entry, 'MAP01'); assert.equal(p.game.levels[0].next, 'MAP02');
  assert.ok(p.events.some(event => event.condition.type === 'wallActivated' && event.actions[0].type === 'finishLevel'));
  const state = createRuntime(p);
  state.player.y = 100; state.player.angle = Math.PI / 2;
  stepRuntime(p, state, 0, new Set(), new Set(['KeyE']));
  assert.equal(state.gameScreen, 'intermission'); assert.deepEqual(state.menuRequests, []);
  continueIntermission(state);
  assert.deepEqual(state.menuRequests, [{ type: 'level', levelId: 'MAP02', carryProgress: true }]);
  selectGameLevel(p, 'MAP02'); assert.equal(p.game.active, 'MAP02'); assert.equal(p.game.levels[1].next, null);
  assert.equal(importWad(bytes, 'MAP02', { fullGame: false }).project.game, undefined);
});

test('a level loads the artwork its sprite clips animate', () => {
  const p = game();
  p.assets.push({ id: 'asset_BAL1A0', name: 'BAL1A0', kind: 'sprite', width: 24, height: 24, offsetX: 12, offsetY: 24,
    src: 'data:image/png;base64,iVBORw0KGgo=' });
  // Only the clip points at the projectile frame: no entity or wall uses it.
  p.spriteClips ||= [];
  p.spriteClips.push({ id: 'clip_actor_actor_doomimpball_fly', name: 'DoomImpBall / fly',
    frames: ['asset_BAL1A0'], seconds: 4 / 35, loop: true });
  assert.ok(gameLevelAssetIds(p).includes('asset_BAL1A0'),
    'projectile artwork is referenced from its clip, so the level has to carry it');
});

test('a level ships the artwork of the items its monsters drop', () => {
  const a = level();
  const sprite = (id, name) => ({ id, name, kind: 'sprite', width: 1, height: 1, offsetX: 0, offsetY: 1,
    src: 'data:image/png;base64,iVBORw0KGgo=' });
  a.assets.push(sprite('asset_CLIPA0', 'CLIPA0'), sprite('asset_MEGAA0', 'MEGAA0'));
  // Neither picture is used by an entity, a wall or a clip: only the clip's owner names it.
  a.actors = [
    { name: 'ZombieMan', type: 'enemy', drops: [{ item: 'Clip', chance: 255 }] },
    { name: 'Clip', type: 'item', states: { frames: [{ kind: 'frame', sprite: 'CLIP', letter: 'A' }] } },
    { name: 'Medikit', type: 'item', states: { frames: [{ kind: 'frame', sprite: 'MEGA', letter: 'A' }] } },
  ];
  const p = assembleGameLevels([{ id: 'MAP01', project: a }], 'MAP01', 'Drops').project;
  const ids = gameLevelAssetIds(p);
  assert.ok(ids.includes('asset_CLIPA0'),
    'a zombieman leaves a clip wherever he dies, so a level that places no clip still needs its picture');
  assert.equal(ids.includes('asset_MEGAA0'), false, 'an item nothing drops and nothing places is not shipped');
});

test('switching on a level-switch copy leaves the undo snapshot untouched', () => {
  // The editor switches levels on a copy of the project so undo can go back to the level that was
  // being edited. That copy only has to be private in the game container and the two levels
  // involved: deep-cloning an imported campaign's maps was seconds of work per switch.
  const project = game();
  validateProject(project);
  project.map.entities.find(entity => entity.type === 'player').x = 42;
  const before = JSON.stringify({ active: project.game.active, x: project.map.entities.find(e => e.type === 'player').x });

  const next = cloneForLevelSwitch(project);
  selectGameLevel(next, 'MAP02');
  assert.equal(next.game.active, 'MAP02');
  assert.equal(next.map.entities.find(entity => entity.type === 'player').x, 20);
  // The snapshot the editor keeps for undo is untouched: same active level, same edits in it.
  assert.equal(JSON.stringify({ active: project.game.active, x: project.map.entities.find(e => e.type === 'player').x }), before);
  // And the level that was left kept the unsaved edit, which is what makes switching back return it.
  const left = next.game.levels.find(level => level.id === 'MAP01');
  assert.equal(left.data.map.entities.find(entity => entity.type === 'player').x, 42);
  // The copy is valid on its own, so it can be committed and saved.
  assert.doesNotThrow(() => validateProject(next));
  // The two projects do not share the level objects they changed.
  assert.notEqual(next.game.levels[0], project.game.levels[0]);
});

test('an installed addon belongs to the game, so switching levels keeps it and its commands valid', () => {
  // The addon lives on the game rather than in one map's data: a rule that names its action has to
  // keep validating no matter which level is open, and the dormant levels have to see it too.
  const manifest = { format: 'opendle-addon', version: 1, id: 'sparkle', name: 'Sparkle',
    provides: { actions: [{ type: 'sparkle:burst', label: 'Addon: burst', fields: [] }] } };
  const a = level(10), b = level(20);
  a.events.push({ id: 'sparkle_rule', name: 'Sparkle', enabled: true, once: false,
    condition: { type: 'onStart' }, actions: [{ type: 'sparkle:burst' }] });
  b.events.push({ id: 'sparkle_rule_b', name: 'Sparkle B', enabled: true, once: false,
    condition: { type: 'onStart' }, actions: [{ type: 'sparkle:burst' }] });
  const installed = installAddon(a, { manifest, files: {} });
  b.addons = structuredClone(installed.addons);

  const p = assembleGameLevels([{ id: 'MAP01', project: a }, { id: 'MAP02', project: b }], 'MAP01', 'Sparkles').project;
  assert.equal(p.addons.length, 1, 'the addon survives the assembly');
  validateProject(p);

  selectGameLevel(p, 'MAP02');
  assert.equal(p.addons.length, 1, 'and survives a level switch');
  assert.doesNotThrow(() => validateProject(p), 'the rule on the newly opened level still resolves');
  const dormant = p.game.levels.find(level => level.id === 'MAP01');
  assert.ok(dormant, 'the level left behind is kept');
  selectGameLevel(p, 'MAP01');
  assert.equal(p.addons.length, 1);
  assert.doesNotThrow(() => validateProject(p), 'and the level left behind validates with it too');

  // Removing it from the open level is game-wide: the rule goes, so no level is left naming a
  // command the project cannot resolve.
  removeAddon(p, 'sparkle');
  assert.deepEqual(p.addons, [], 'the list is empty, so no addon is installed on any level');
  assert.equal(p.events.some(event => event.actions.some(action => action.type === 'sparkle:burst')), false);
  validateProject(p);
});

test('a preview clone carries only the level it is about to play', () => {
  // The snapshot the preview starts from used to be a clone of the whole project, so an imported
  // campaign copied all thirty-two maps and the code then blanked thirty-one of them. The copy of
  // the blanked maps was hundreds of megabytes of garbage the browser collected while the level
  // ran - one of the long stalls the player reported.
  const project = createProject();
  project.game = { version: 1, entry: 'MAP01', active: 'MAP01', levels: [
    { id: 'MAP01', name: 'MAP01', data: { map: { walls: [{ id: 'w1' }] } }, assetIds: ['asset_a'] },
    { id: 'MAP02', name: 'MAP02', data: { map: { walls: [{ id: 'w2' }] } }, assetIds: ['asset_b'] },
  ] };
  const stripped = stripInactiveLevels(project, 'MAP02');
  assert.deepEqual(stripped.game.levels.find(level => level.id === 'MAP02').data, { map: { walls: [{ id: 'w2' }] } },
    'the level being played keeps its map');
  assert.deepEqual(stripped.game.levels.find(level => level.id === 'MAP01').data, {});
  assert.deepEqual(stripped.game.levels.find(level => level.id === 'MAP01').assetIds, []);
  // The editor's own project is untouched: the preview must never strip what is being edited.
  assert.deepEqual(project.game.levels[1].data, { map: { walls: [{ id: 'w2' }] } });
  assert.equal(stripInactiveLevels(createProject(), 'MAP01').game, undefined,
    'a single-level project has no level list to strip');
});

test('a new layout is an empty map, and the project it was made from becomes its first level', () => {
  const project = cloneForLevelSwitch(createProject());
  const id = addEmptyLevel(project);
  // Naming and ids are derived from the layouts already there, so two in a row do not collide.
  assert.equal(id, 'layout-2');
  assert.deepEqual(project.game.levels.map(level => level.name), ['My first OpenDLE world', 'Layout 2']);
  selectGameLevel(project, id);
  assert.equal(project.game.active, id);
  // Empty on purpose: the map is where the first room gets drawn.
  assert.deepEqual(project.map.vertices, []);
  assert.deepEqual(project.map.walls, []);
  assert.deepEqual(project.map.sectors, []);
  assert.deepEqual(project.map.brushes, []);
  assert.deepEqual(project.map.entities.map(entity => entity.type), ['player']);
  assert.deepEqual(project.events, []);
  // An empty layout is a map that has nothing in it yet, not a broken one.
  assert.doesNotThrow(() => validateProject(project));
  assert.equal(addEmptyLevel(project), 'layout-3');
});

test('a map with vertices still needs its walls', () => {
  const project = createProject();
  project.map.walls = project.map.walls.slice(0, 1);
  assert.throws(() => validateProject(project), /needs at least three vertices and walls/);
});

// ---- A game-wide rule may only name what every level has ---------------------------------------

test('a function survives a level switch, because a declaration is the game\'s', () => {
  const project = game();
  const active = project.game.active;
  project.functions = [{ id: 'fn_boost', name: 'Boost', returnType: 'none', parameters: [] }];
  const other = project.game.levels.find(level => level.id !== active).id;
  const switched = selectGameLevel(structuredClone(project), other);
  assert.deepEqual((switched.functions || []).map(fn => fn.name), ['Boost'],
    'the declaration travels with the game, not with the map it was written on');
});

test('a game-wide rule cannot call a function whose body lives in a level sheet', () => {
  const project = game();
  project.functions = [{ id: 'fn_boost', name: 'Boost', returnType: 'none', parameters: [] }];
  const levelSheet = project.eventSheets.find(sheet => sheet.section === 'game' && sheet.scope !== 'game');
  project.events.push({ id: 'fn_body', name: 'body', functionId: 'fn_boost', sheetId: levelSheet.id,
    enabled: true, once: false, condition: { type: 'always' }, actions: [] });
  project.eventSheets.push({ id: 'sheet_shared', name: 'Shared', section: 'game', phase: 'beforePhysics',
    scope: 'game', enabled: true });
  project.events.push({ id: 'fn_call', name: 'call', sheetId: 'sheet_shared', enabled: true, once: false,
    condition: { type: 'always' }, actions: [{ type: 'callFunction', function: 'Boost', storeIn: '' }] });
  assert.throws(() => validateProject(project), /runs on every level and calls Boost, which is written in a level's sheet/);

  // The same call from a game-wide *expression* is refused for the same reason.
  project.events.at(-1).actions = [{ type: 'setVariable', variable: 'score',
    value: { expr: 'Functions.Boost()' } }];
  project.variables.score = 0;
  assert.throws(() => validateProject(project), /runs on every level and calls Boost, which is written in a level's sheet/);
});

test('a game-wide rule must find its arrays and dictionaries on every level', () => {
  const project = game();
  project.eventSheets.push({ id: 'sheet_shared', name: 'Shared', section: 'game', phase: 'beforePhysics',
    scope: 'game', enabled: true });
  project.variables.total = 0;
  for (const level of project.game.levels) if (level.id !== project.game.active && !level.data.variables) level.data.variables = {};
  project.events.push({ id: 'ev_array', name: 'array', sheetId: 'sheet_shared', enabled: true, once: false,
    condition: { type: 'always' }, actions: [{ type: 'setVariable', variable: 'total',
      value: { expr: 'array("grid", 0, 0)' } }] });
  project.arrays = { grid: { type: 'number', cells: [[1]] } };
  assert.throws(() => validateProject(project), /the array "grid" has to exist on all of them/);

  const project2 = game();
  project2.eventSheets.push({ id: 'sheet_shared', name: 'Shared', section: 'game', phase: 'beforePhysics',
    scope: 'game', enabled: true });
  project2.events.push({ id: 'ev_dict', name: 'dict', sheetId: 'sheet_shared', enabled: true, once: false,
    condition: { type: 'always' }, actions: [{ type: 'clearDictionary', dictionary: 'story' }] });
  project2.dictionaries = { story: { entries: {} } };
  assert.throws(() => validateProject(project2), /the dictionary "story" has to exist on all of them/);
});

test('a game-wide rule cannot change a name another level declares constant', () => {
  const project = game();
  project.variables.score = 0;
  const other = project.game.levels.find(level => level.id !== project.game.active);
  other.data.variables ||= {};
  other.data.variables.score = 0;
  other.data.constants = ['score'];
  project.eventSheets.push({ id: 'sheet_shared', name: 'Shared', section: 'game', phase: 'beforePhysics',
    scope: 'game', enabled: true });
  project.events.push({ id: 'ev_score', name: 'score', sheetId: 'sheet_shared', enabled: true, once: false,
    condition: { type: 'always' }, actions: [{ type: 'setVariable', variable: 'score', value: 1 }] });
  assert.throws(() => validateProject(project), /score is a constant on one of the game's levels/);
});

test('restart level is refused while the project has no campaign to restart', () => {
  const project = level(10);
  project.events.push({ id: 'ev_restart', name: 'restart', sheetId: project.eventSheets[0].id, enabled: true,
    once: false, condition: { type: 'always' }, actions: [{ type: 'restartLevel' }] });
  assert.throws(() => validateProject(project), /Restart level needs a game with levels/);
  const campaign = game();
  campaign.events.push({ id: 'ev_restart', name: 'restart', sheetId: campaign.eventSheets[0].id, enabled: true,
    once: false, condition: { type: 'always' }, actions: [{ type: 'restartLevel' }] });
  validateProject(campaign);
});
