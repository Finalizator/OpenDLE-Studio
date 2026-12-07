// Round-ten regressions: bugs found and fixed in the seventh hunt.
//
// Each case is the smallest fixture that reaches the public path the bug lived on, and each failed
// against the code before its fix.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compileAcsSource } from '../shared/acs-source.js';
import { buildAcsModule } from '../shared/acs-module.js';
import { createAcsVm, parseBehavior, startScript, tickAcs } from '../shared/acs.js';
import { compileScriptSource } from '../shared/map-scripts.js';
import { createProject, validateProject } from '../shared/project.js';
import { installEngineScripts } from '../shared/engine-script.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { captureGameSave, restoreGameSave } from '../shared/save-game.js';
import { readAcsArray, writeAcsArray } from '../shared/acs-state.js';
import { assembleGameLevels, selectGameLevel } from '../shared/game-levels.js';
import { beginIntermission, updateLevelStatistics } from '../shared/intermission.js';

/** Compiles a source file, assembles it and runs its first script against a stub host. */
function run(source, host = {}) {
  const compiled = compileAcsSource(source, { baseAddress: 8 });
  const lump = buildAcsModule({
    data: compiled.code,
    scripts: compiled.scripts.map(script => ({ number: script.number, type: script.type,
      argCount: script.argCount, address: script.address, varCount: script.varCount })),
    functions: compiled.functions.map(fn => ({ argCount: fn.argCount, localCount: fn.localCount,
      returns: fn.returns, address: fn.address })),
    functionNames: compiled.functionNames,
    strings: compiled.strings,
  });
  const printed = [], music = [];
  const vm = createAcsVm(parseBehavior(lump), { print: text => printed.push(text), ...host });
  startScript(vm, compiled.scripts[0].number, {});
  for (let tic = 0; tic < 30 && vm.active.length; tic++) tickAcs(vm);
  return { printed, vm, music };
}

test('GetLevelInfo is a builtin a script can call', () => {
  // The interpreter has the opcode and the level answers it, but the compiler had no name for it:
  // `GetLevelInfo(8);` was "not a builtin" and `int n = GetLevelInfo(8);` was "does not return a
  // value", so a script asking for the map's kill count could not be written at all.
  const { printed, vm } = run('script 1 OPEN { Log(d:GetLevelInfo(8)); }', { levelInfo: kind => kind * 100 });
  assert.deepEqual(vm.errors, []);
  assert.deepEqual(printed, ['800']);
});

test('a level counter answers the number GZDoom numbers it with, and the level knows its own', () => {
  // GZDoom's enum (`src/playsim/p_acs.cpp`): 0 par, 1 cluster, 2 level number, 3 total secrets,
  // 4 found, 5 total items, 6 found, 7 total monsters, 8 killed, 9 suck time. The wiki's list puts
  // `LEVELINFO_SUCK_TIME` second, which shifts every counter by one — so the order is pinned here as
  // well as the numbers. The level's own number was never published at all, so index 2 answered 0.
  const project = installEngineScripts(createProject());
  project.map.entities = [
    ...project.map.entities,
    { id: 'probe_a', type: 'enemy', doomType: 3004, x: 100, y: 0, z: 0, angle: 0, health: 20 },
    { id: 'probe_b', type: 'enemy', doomType: 3004, x: 160, y: 0, z: 0, angle: 0, health: 20 },
    { id: 'probe_item_1', type: 'pickup', doomType: 2011, x: 220, y: 0, z: 0, angle: 0 },
    { id: 'probe_item_2', type: 'pickup', doomType: 2011, x: 260, y: 0, z: 0, angle: 0 },
  ];
  project.map.sectors = project.map.sectors.map((sector, index) => index ? sector : { ...sector, special: 9 });
  project.mapScripts = compileScriptSource(project, 'map:1',
    'script 1 OPEN { delay(2); Log(d:GetLevelInfo(2), s:" ", d:GetLevelInfo(3), s:" ", d:GetLevelInfo(4), s:" ", ' +
    'd:GetLevelInfo(5), s:" ", d:GetLevelInfo(6), s:" ", d:GetLevelInfo(7), s:" ", d:GetLevelInfo(8), s:" ", ' +
    'd:GetLevelInfo(9)); }').mapScripts;
  const state = createRuntime(project);
  state.hasGame = true;
  stepRuntime(project, state, 1 / 35, new Set(), new Set());
  // One of the two monsters dies after the level counted its own, which is what makes kills differ
  // from the total.
  state.entities.find(entity => entity.id === 'probe_b').health = 0;
  for (let tic = 0; tic < 4; tic++) stepRuntime(project, state, 1 / 35, new Set(), new Set());
  const stats = state.levelStatistics;
  assert.equal(stats.enemies.size, 2, 'two monsters were counted');
  assert.equal(stats.kills.size, 1, 'one of them died');
  assert.equal(stats.secretSectors.size, 1, 'the level has a secret');
  assert.equal(stats.pickups.size >= 2, true, `${stats.pickups.size} items are countable`);
  // A single-map project has no campaign, so its own number is 0 and the counters follow 3..8.
  assert.deepEqual((state.scriptLog || []).slice(-1), ['0 ' + [stats.secretSectors.size, stats.secrets.size,
    stats.pickups.size, stats.items.size, stats.enemies.size, stats.kills.size].join(' ') + ' 0']);
});

test('a campaign level answers its own number', () => {
  // `GetLevelInfo(LEVELINFO_LEVELNUM)` reads the level's number, which GZDoom's `GetDefaultLevelNum`
  // takes from the map name: `MAP07` is 7 and `E2M1` is 11. Nothing published it, so every script
  // asking which map it was on was told 0.
  const level = () => installEngineScripts(createProject());
  const project = assembleGameLevels(['MAP01', 'MAP07'].map(id => ({ id, project: level() })), 'MAP01', 'Numbers').project;
  selectGameLevel(project, 'MAP07');
  project.mapScripts = compileScriptSource(project, 'map:1', 'script 1 OPEN { Log(d:GetLevelInfo(2)); }').mapScripts;
  const state = createRuntime(project);
  state.hasGame = true;
  for (let tic = 0; tic < 3; tic++) stepRuntime(project, state, 1 / 35, new Set(), new Set());
  assert.deepEqual((state.scriptLog || []).slice(-1), ['7']);
});

test('the ACS compiler knows the builtins the interpreter already implements', () => {
  // `SetMusic` is the ACS spelling — the table knew only `MusicChange`, which is not an ACS
  // function — and the rest are standard calls the VM implements while the compiler had no name
  // for them, so a script using any of them was refused as "not a builtin".
  const played = [];
  const { printed, vm } = run('script 1 OPEN { SetMusic("D_E1M1", 3); ' +
    'Print(d:PlayerHealth(), s:" ", d:PlayerArmorPoints(), s:" ", d:SinglePlayer(), s:" ", ' +
    'd:ThingCountSector(3004, 0, 1), s:" ", d:CheckActorInventory(0, "Shells"), s:" ", d:UseInventory("BlueCard")); }', {
    playerHealth: () => 87, playerArmor: () => 42, thingCount: () => 5,
    checkInventory: () => 7, useInventory: () => 1, setMusic: (name, order) => played.push([name, order]),
  });
  assert.deepEqual(vm.errors, []);
  assert.deepEqual(played, [['D_E1M1', 3]]);
  assert.deepEqual(printed, ['87 42 1 5 7 1']);
  // The two value-returning calls that read a script argument. `TagString` reads the module's own
  // string table, so the number it is given here names nothing and the answer is empty text.
  const tag = run('script 1 OPEN { Print(s:"[", s:TagString(1), s:"]", d:PlayerInGame(0)); }');
  assert.deepEqual(tag.vm.errors, []);
  assert.equal(tag.printed.length, 1);
  assert.match(tag.printed[0], /1$/, 'PlayerInGame(0) answers 1');
});

test('a script that guards and then carries on is a valid project', () => {
  // A translated body whose first group is guarded makes every group a sub-event of the step. For
  // `if (count > 2) { … } count++;` the tail is a group with no test, and the destructure gave it
  // `condition: undefined`: the project was refused with "Condition must be an object", so an
  // ordinary script typed in the Scripts tab could not be saved.
  const project = createProject();
  project.mapScripts = compileScriptSource(project, 'map:1',
    'world int 0:count;\nscript 1 OPEN { if (count > 2) { PrintBold(s:"big"); } count++; }').mapScripts;
  installEngineScripts(project);
  validateProject(project);
  const children = project.events.filter(event => /^ACS script/.test(event.name) && event.parentId);
  assert.equal(children.some(event => !event.condition), false, 'every sub-event has a condition');
  assert.equal(children.length >= 2, true, `${children.length} sub-events`);
});

test('GetActorPitch reads the player\'s own pitch', () => {
  // It answered a constant zero, so a script aiming something along the view could not read the
  // half of the aim that matters. The angle beside it was already live.
  const project = installEngineScripts(createProject());
  project.mapScripts = compileScriptSource(project, 'map:1',
    'script 1 OPEN { Log(d:GetActorPitch(0), s:" ", d:GetActorAngle(0)); }').mapScripts;
  const state = createRuntime(project);
  state.hasGame = true;
  state.player.pitch = 85 * Math.PI / 180;
  state.player.angle = Math.PI / 2;
  for (let tic = 0; tic < 3; tic++) stepRuntime(project, state, 1 / 35, new Set(), new Set());
  const [pitch, angle] = (state.scriptLog || []).slice(-1)[0].split(' ').map(Number);
  assert.equal(angle, 16384, 'a quarter turn is unchanged');
  assert.equal(Math.abs(pitch - 15475) <= 1, true, `${pitch} is 85 degrees as a turn fraction`);
});

test("a save keeps the array a translated rule counts in", async () => {
  // A rule's `script`-scope ACS array lives on the state (`acsScriptArrays`), and the save's list of
  // omitted fields says that store travels in the interpreter's own capture — which carried the
  // machine's arrays and every script's own, never this one. A counter kept there was back to zero
  // after every load.
  const project = installEngineScripts(createProject());
  project.mapScripts = compileScriptSource(project, 'map:1', 'script 1 OPEN { }').mapScripts;
  const state = createRuntime(project, { gameMode: true, screen: 'playing' });
  state.hasGame = true; state.playerStats.health = 100;
  stepRuntime(project, state, 1 / 35, new Set(), new Set());
  assert.equal(writeAcsArray(state, 'script', 1, 0, 14), true);
  const record = JSON.parse(JSON.stringify(await captureGameSave(project, state, 'probe')));
  const restored = restoreGameSave(project, record, 'probe').runtime;
  assert.equal(readAcsArray(restored, 'script', 1, 0), 14);
});

test('a script reads the player where the player actually is', () => {
  // The player's entity is only kept in step by the physics world, so a runtime without one (the
  // editor's preview, a headless step) answered from the spawn point: `GetActorX` and the sector's
  // light level described a place the player had left.
  const project = installEngineScripts(createProject());
  project.mapScripts = compileScriptSource(project, 'map:1',
    'script 1 OPEN { Log(d:GetActorX(0) >> 16, s:" ", d:GetActorY(0) >> 16); }').mapScripts;
  const state = createRuntime(project);
  state.hasGame = true;
  state.player.x = 300;
  state.player.y = -120;
  for (let tic = 0; tic < 3; tic++) stepRuntime(project, state, 1 / 35, new Set(), new Set());
  assert.equal(state.physics, null, 'the fixture has no collision world, which is the case that was wrong');
  assert.deepEqual((state.scriptLog || []).slice(-1), ['300 -120']);
});

test('a rule cannot name an ACS variable the level has no room for', () => {
  // The stores are typed arrays (map 128, world 256, global 64), so an index past the end is a write
  // that does nothing and a read that answers zero — the rule was silently dead. The field itself
  // offers indexes up to 255, so only validation can catch it.
  const build = (scope, index) => {
    const project = installEngineScripts(createProject());
    project.mapScripts = compileScriptSource(project, 'map:1', 'script 1 OPEN { }').mapScripts;
    project.events.push({ id: `probe_${scope}_${index}`, name: 'probe', sheetId: project.eventSheets[0].id,
      enabled: true, once: false, condition: { type: 'always' }, conditions: [],
      actions: [{ type: 'setAcsVariable', scope, index, mode: 'set', value: 42 }] });
    return project;
  };
  validateProject(build('map', 127));
  validateProject(build('world', 255));
  assert.throws(() => validateProject(build('map', 200)), /the map store holds 128/);
  assert.throws(() => validateProject(build('global', 100)), /the global store holds 64/);
});

test('a monster the level spawns joins the tally it is graded on', () => {
  // Doom counts a thing when it is created (`P_SpawnMobj`: "Count monsters whenever they are
  // spawned"), so a monster closet, an Icon of Sin cube or a lost soul joins the level's totals and
  // its death is counted afterwards. The totals were built once, from the entities the map placed, so
  // a level whose monsters arrive from a closet could never reach 100% kills.
  const project = installEngineScripts(createProject());
  project.events = [];
  project.map.entities = [...project.map.entities.filter(entity => entity.type === 'player'),
    { id: 'closet_source', name: 'closet source', type: 'enemy', doomType: 3004, x: 900, y: 900, z: 0, angle: 0, health: 20 }];
  project.events.push({ id: 'spawn_rule', name: 'closet', sheetId: project.eventSheets[0].id, enabled: true, once: true,
    condition: { type: 'onStart' }, conditions: [],
    actions: [{ type: 'spawnEntity', templateId: 'closet_source', x: 40, y: 0, z: 0, name: 'closet imp' }] });
  const state = createRuntime(project);
  state.hasGame = true; state.playerStats.health = 100;
  for (let tic = 0; tic < 3; tic++) stepRuntime(project, state, 1 / 35, new Set(), new Set());
  const spawned = state.entities.filter(entity => entity.name === 'closet imp');
  assert.equal(spawned.length, 1, 'the rule made one');
  assert.equal(state.levelStatistics.enemies.has(spawned[0].id), true, 'the spawn is a total monster');
  for (const entity of [...spawned, ...state.entities.filter(entity => entity.id === 'closet_source')]) entity.health = 0;
  updateLevelStatistics(state);
  beginIntermission(project, state);
  assert.equal(state.intermission.values.kills, '2 / 2');
});
