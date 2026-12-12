import test from 'node:test';
import assert from 'node:assert/strict';
import { effectStarter } from '../shared/shaders.js';
import { installTestShaderLibrary } from './shader-library-helper.js';

installTestShaderLibrary();
import { createProject, validateProject, removeEntity } from '../shared/project.js';
import { installEngineScripts, ENGINE_ACTIONS, ENGINE_CONDITIONS, defaultEngineCommand } from '../shared/engine-script.js';
import { createRuntime, lookPlayer, stepRuntime } from '../shared/runtime.js';
import { compileScriptSource } from '../shared/map-scripts.js';
import { applyTool } from '../server/tools.js';
import { assembleGameLevels } from '../shared/game-levels.js';
import { defaultSkybox } from '../shared/skybox.js';

function fixture() {
  const project = installEngineScripts(createProject());
  validateProject(project);
  return project;
}
function rule(project, condition, actions, extra = {}) {
  const event = { id: `rule_${project.events.length}`, enabled: true, once: false, condition, actions, ...extra };
  project.events.push(event);
  return event;
}
test('Engine defaults are portable editable sheets and installation never overwrites authored rules', () => {
  const legacy = createProject(), original = structuredClone(legacy.events), project = installEngineScripts(legacy);
  assert.deepEqual(project.events.slice(-2), original);
  assert.deepEqual(project.eventSheets.map(sheet => sheet.name), ['Input', 'Player', 'Combat', 'Weapons', 'Enemies', 'Pickups', 'World', 'HUD']);
  assert.equal(validateProject(JSON.parse(JSON.stringify(project))).playerControl, 'events');
  assert.throws(() => installEngineScripts(project), /already exist/);
  project.events.find(event => event.name === 'move_KeyW').actions[0].forward = 80;
  // The sheet's `forward` is a *walk* speed, and Doom (like GZDoom at its defaults) doubles it
  // while the player runs — so the run is switched off here to measure the number as typed.
  const state = createRuntime(project, { settings: { alwaysRun: false } });
  stepRuntime(project, state, .05, new Set(['KeyW']));
  // The player accelerates towards the speed the input sheet asks for instead of starting
  // at it: Doom's thrust and friction, measured in tools/gzdoom. One slow frame moves a
  // fraction of a unit, not the whole four that a fixed velocity would have produced.
  assert.ok(state.player.x > -180 && state.player.x < -179, `the walk moved the player: ${state.player.x}`);
  for (let frame = 0; frame < 30; frame++) stepRuntime(project, state, .05, new Set(['KeyW']));
  // The player tics at 35 Hz while a frame is .05 s, so a single frame carries one *or* two tics
  // and a per-frame delta reads 45.7 or 91.4 rather than the speed. Twenty frames are exactly
  // one second — 35 tics — which averages the tic clock away.
  const before = state.player.x;
  for (let frame = 0; frame < 20; frame++) stepRuntime(project, state, .05, new Set(['KeyW']));
  // The sheet's `forward` is the speed the player settles at, in units per second.
  const reached = (state.player.x - before) / 1;
  assert.ok(Math.abs(reached - 80) < 3, `top speed ${reached}`);
  // Walking is the default, so holding the speed key is what settles the same sheet at twice the
  // typed speed — Doom's own ratio between `normforwardmove` walking and running.
  const running = createRuntime(project);
  for (let frame = 0; frame < 40; frame++) stepRuntime(project, running, .05, new Set(['KeyW', 'ShiftLeft']));
  const mark = running.player.x;
  for (let frame = 0; frame < 20; frame++) stepRuntime(project, running, .05, new Set(['KeyW', 'ShiftLeft']));
  assert.ok(Math.abs((running.player.x - mark) - 160) < 6, 'the speed key doubles the sheet speed');
  const input = project.eventSheets.find(sheet => sheet.name === 'Input');
  input.enabled = false;
  const next = createRuntime(project);
  lookPlayer(next, 100, -100);
  stepRuntime(project, next, .05, new Set(['KeyW', 'ArrowRight', 'Space']));
  assert.equal(next.player.x, -180); assert.equal(next.player.angle, 0); assert.equal(next.player.pitch, 0);
});
test('scripted mouse sensitivity is editable and queued input is consumed once; legacy mouse is unchanged', () => {
  const project = fixture(), state = createRuntime(project);
  project.events.find(event => event.name === 'mouse_look').actions[0].sensitivity = .004;
  lookPlayer(state, 100, -50);
  assert.equal(state.player.angle, 0);
  stepRuntime(project, state, .01, new Set());
  assert.equal(state.player.angle, .4); assert.equal(state.player.pitch, .2);
  stepRuntime(project, state, .01, new Set());
  assert.equal(state.player.angle, .4);
  const legacy = createRuntime(createProject()); lookPlayer(legacy, 100, -50);
  assert.equal(legacy.player.angle, .2); assert.equal(legacy.player.pitch, .1);
});
test('validation rejects broken sheets, unbounded commands, invalid targets and unsafe input phases', () => {
  const mutations = [
    p => { p.eventSheets[1].id = p.eventSheets[0].id; },
    p => { p.eventSheets[0].enabled = 1; },
    p => { p.events[0].sheetId = 'missing'; },
    p => { p.eventSheets[0].phase = 'afterPhysics'; },
    p => { p.events[1].actions[0].forward = Infinity; },
    p => { p.events[0].actions[2].value = 0; },
    p => { p.events[0].forEachType = 'player'; },
    p => { p.events[0].forEachType = 'enemy'; p.events[0].ownerId = 'pickup'; },
    // A name is free text now (a sky preset is "Sunset Over Mars"), so what is refused is a name
    // no engine can carry: a control character, or one that is not text at all.
    p => { rule(p, { type: 'timerReady', timer: 'bad\u0007name' }, [{ type: 'showMessage', message: 'x' }]); },
    p => { rule(p, { type: 'timerReady', timer: '' }, [{ type: 'showMessage', message: 'x' }]); },
    p => { rule(p, { type: 'always' }, [{ type: 'hitscan', damage: 5, diceSides: 1.5, pellets: 1, spread: 0, range: 100 }]); },
    p => { rule(p, { type: 'always' }, [{ type: 'setEntityHealth', entityId: 'player', health: 10 }]); },
    p => { rule(p, { type: 'playerStat', stat: 'missing', operator: '>', value: 0 }, [{ type: 'showMessage', message: 'x' }]); },
  ];
  for (const mutate of mutations) {
    const project = fixture(); mutate(project); assert.throws(() => validateProject(project));
  }
});
test('every Engine command has shared editor defaults and validates after adding required references', () => {
  for (const command of [...ENGINE_ACTIONS, ...ENGINE_CONDITIONS]) {
    const project = fixture(), value = defaultEngineCommand(command.type);
    if (['loadGameLevel', 'selectGameEpisode', 'restartLevel'].includes(command.type))
      Object.assign(project, assembleGameLevels([{ id: 'MAP01', project: structuredClone(project) }], 'MAP01', project.title).project);
    if (['gameScreen', 'setGameScreen'].includes(command.type)) value.screen = 'playing';
    if (['setShaderUniform', 'setShaderEnabled', 'shaderEnabled'].includes(command.type)) {
      project.shaders = [{ id: 'test_shader', name: 'Test effect', language: 'glsl', source: effectStarter(), uniforms: { strength: 1 } }];
      project.environment.shaderId = 'test_shader';
    }
    if (command.target) {
      // Every enemy command is labelled "Enemy: …", so a new one is covered without editing a list.
      const enemyCommand = /^Enemy:/.test(command.label);
      if (enemyCommand) project.map.entities.push({ id: 'test_enemy', name: 'Enemy', type: 'enemy', x: 0, y: 0, angle: 0 });
      value.entityId = enemyCommand ? 'test_enemy' : 'pickup';
      if (['onSignal', 'emitSignal'].includes(command.type)) project.map.entities.find(e => e.id === value.entityId).signals = ['submitted'];
      if (['setObjectVariable', 'addObjectVariable', 'objectVariableCompare'].includes(command.type)) project.map.entities.find(e => e.id === value.entityId).variables = { value: 0 };
    }
    if (command.type === 'callFunction') {
      project.functions = [{ id: 'fn_catalogue', name: 'Catalogue', returnType: 'none', parameters: [] }];
      value.function = 'Catalogue';
    }
    if (command.type === 'setReturnValue') {
      project.functions = [{ id: 'fn_catalogue', name: 'Catalogue', returnType: 'number', parameters: [] }];
    }
    if (command.variable) value.variable = 'score';
    if (command.group) value.groupId = project.eventGroups[0].id;
    if (command.wall) value.wallId = project.map.walls[0].id;
    if (command.zone) {
      project.map.entities.push({ id: 'test_zone', name: 'Zone', type: 'zone', x: 0, y: 0, angle: 0,
        area: { shape: 'box', width: 128, height: 128, depth: 128, radius: 64 } });
      value.zoneId = 'test_zone';
    }
    if (command.sector) value.sectorId = project.map.sectors[0].id;
    if (['sectorDoorOpen', 'sectorDoorClosed', 'sectorDoorMoving', 'openSectorDoor', 'closeSectorDoor', 'toggleSectorDoor'].includes(command.type))
      project.map.sectors[0].door = { initial: 'closed', activation: 'event-only' };
    if (command.elevator) project.map.sectors[0].elevator = { initial: 'lower', activation: 'event-only',
      lowerHeight: 0, upperHeight: 64 };
    if (command.spriteClip) {
      project.assets.push({ id: 'clip_image', name: 'Frame', kind: 'sprite', width: 1, height: 1, src: 'data:image/png;base64,AAAA' });
      project.spriteClips = [{ id: 'test_clip', name: 'Test clip', frames: ['clip_image'], seconds: .1, loop: false }];
      value.clipId = 'test_clip';
    }
    if (command.hudElement) value.elementId = project.hud.elements.find(element => element.interactive).id;
    if (command.hudAnimation) value.animationId = project.hud.animations[0].id;
    // Timeline and route commands point at authored data, so the fixture grows it on demand.
    if (command.timesheet) {
      project.timesheets = [{ id: 'test_timeline', name: 'Test timeline', duration: 5, loop: false,
        tracks: [{ id: 'track_1', name: 'Track 1' }], cues: [] }];
      value.timesheetId = 'test_timeline';
    }
    if (command.path) {
      project.paths = [{ id: 'test_path', name: 'Test path', closed: false, points: [
        { id: 'a', x: 0, y: 0, z: 0, curve: 1 }, { id: 'b', x: 64, y: 0, z: 0, curve: 1 }] }];
      value.pathId = 'test_path';
      value.fromPoint = 0; value.toPoint = -1;
    }
    // A picked-variable command names a type, so the fixture gives that type the variable the
    // action is about — the same thing a creator does on the object before writing the rule.
    if (['setPickedVariable', 'addPickedVariable', 'pickByVariable'].includes(command.type)) {
      const type = value.objectType;
      let carriers = project.map.entities.filter(entity => entity.type === type);
      if (!carriers.length) {
        project.map.entities.push({ id: `test_${type}`, name: type, type, x: 0, y: 0, angle: 0, variables: {} });
        carriers = project.map.entities.filter(entity => entity.type === type);
      }
      for (const entity of carriers) entity.variables = { ...(entity.variables || {}), [value.variable]: 0 };
    }
    if (command.sound) {
      project.assets.push({ id: 'sound_test', name: 'TESTSND', kind: 'sound', src: 'data:audio/wav;base64,AAAA' });
      value.assetId = 'sound_test';
    }
    // A sky action names a saved preset or an imported picture, so the fixture saves one of each.
    if (command.sky) {
      project.assets.push({ id: 'sky_image', name: 'Sky', kind: 'sky', format: 'png', width: 512, height: 256,
        offsetX: 0, offsetY: 0, src: 'data:image/png;base64,AAAA' });
      project.skyPresets = [{ id: 'preset_day', name: 'Day', skybox: { ...defaultSkybox(), source: 'sky_image' } }];
      if ('preset' in value) value.preset = 'preset_day';
      if ('assetId' in value) value.assetId = 'sky_image';
    }
    // A dictionary command needs a dictionary to act on, the same way an array action needs a grid.
    if (command.dictionary) {
      project.dictionaries = { test_dict: { entries: { test_key: 0 } } };
      value.dictionary = 'test_dict';
      if ('key' in value) value.key = 'test_key';
      if (value.value === undefined) value.value = 0;
    }
    // An array action needs a grid to act on, the same way a HUD action needs an element.
    if (command.array) {
      project.arrays = { test_grid: { type: 'number', cells: [[0, 0], [0, 0]] } };
      value.array = 'test_grid';
      value.row = 0;
      value.column = 0;
      if (value.value === undefined) value.value = 0;
    }
    // A command that writes the level's ACS variables needs the level to have a module, exactly as
    // the editor's own script writer leaves one behind.
    if (['setAcsVariable', 'setAcsArray'].includes(command.type) && !project.mapScripts?.data) {
      project.mapScripts = compileScriptSource(project, 'map:1', 'script 1 OPEN { }').mapScripts;
    }
    // An area condition is about an interaction volume, so the fixture gives its target one —
    // the same thing a creator does before writing the rule.
    if (['playerInArea', 'playerEnteredArea'].includes(command.type)) {
      const entity = project.map.entities.find(item => item.id === value.entityId) || project.map.entities[0];
      entity.area = { shape: 'box', width: 64, height: 64, depth: 64, radius: 32 };
      if (!value.entityId) value.entityId = entity.id;
    }
    // A light command needs an object that has a light, the way an area condition needs a volume:
    // the fixture gives its target one, as a creator would.
    if (command.type === 'setLight')
      project.map.entities.find(entity => entity.id === value.entityId).light = { intensity: 1, radius: 64, color: '#ffffff' };
    const isCondition = ENGINE_CONDITIONS.includes(command);
    // An AI frame condition is only legal on a per-enemy rule that is about the actor itself, which
    // is the shape `shared/enemy-script.js` writes — the fixture has to author the same rule.
    const aiFrame = command.type === 'actorAIFrame';
    if (aiFrame) value.entityId = '$self';
    rule(project, isCondition ? value : { type: 'always' }, isCondition ? [{ type: 'showMessage', message: 'yes' }] : [value],
      { sheetId: project.eventSheets[0].id, ...(aiFrame ? { forEachType: 'enemy' } : {}),
        // `setReturnValue` belongs to a function's body, so the fixture authors the rule there.
        ...(command.type === 'setReturnValue' ? { functionId: 'fn_catalogue' } : {}) });
    if (command.type === 'spawnEntity') { value.templateId = 'pickup'; value.x = 0; value.y = 0; }
    validateProject(project);
  }
});
test('armor absorption, depletion, stat caps, death and reset are explicit visual actions', () => {
  const project = fixture();
  rule(project, { type: 'keyPressed', key: 'KeyF' }, [
    { type: 'setPlayerStat', stat: 'armor', value: 5 }, { type: 'damagePlayer', damage: 30 },
    { type: 'addPlayerStat', stat: 'health', value: 50, maximum: 100 },
  ]);
  const state = createRuntime(project);
  stepRuntime(project, state, .01, new Set(), new Set(['KeyF']));
  assert.equal(state.playerStats.armor, 0); assert.equal(state.playerStats.health, 100);
  rule(project, { type: 'always' }, [{ type: 'setPlayerStat', stat: 'armor', value: 100 },
    { type: 'setPlayerStat', stat: 'armorDivisor', value: 2 }, { type: 'damagePlayer', damage: 20 }], { once: true });
  stepRuntime(project, state, .01, new Set());
  assert.equal(state.playerStats.armor, 90); assert.equal(state.playerStats.health, 90);
  assert.equal(createRuntime(project).playerStats.health, 100);
});
test('a variable comparison whose types disagree is refused instead of stopping the game', () => {
  const project = fixture();
  project.variables = { score: 0, name: 'x', flag: false };
  const compare = (variable, operator, value) => rule(project, { type: 'variableCompare', variable, operator, value },
    [{ type: 'addVariable', variable: 'score', value: 1 }]);
  // The runtime compares strictly and throws `incompatible comparison types`, which the exported
  // game turns into "the game stopped" and a return to the menu — mid-level, with the player's
  // progress gone. The sheet offered the mismatch and validation accepted it.
  compare('score', '>', '5');
  assert.throws(() => validateProject(project), /is a number, compared with a string/);
  project.events.pop();
  compare('flag', '>', true);
  assert.throws(() => validateProject(project), /a boolean variable supports = and != only/);
  project.events.pop();
  compare('name', '>=', 3);
  assert.throws(() => validateProject(project), /is a string, compared with a number/);
  project.events.pop();
  compare('score', '>', 5);
  assert.doesNotThrow(() => validateProject(project), 'a matching comparison is fine');
  project.events.pop();
  rule(project, { type: 'variableCompare', variable: 'score', operator: '>', value: { expr: 'global("score") + 1' } },
    [{ type: 'addVariable', variable: 'score', value: 1 }]);
  assert.doesNotThrow(() => validateProject(project), 'an expression is typed by what it evaluates to');
});

test('for-each rules resolve this object, once flags and timers independently for each instance', () => {
  const project = fixture();
  project.map.entities.push({ id: 'enemy1', name: 'First', type: 'enemy', x: 0, y: 100, angle: 0 },
    { id: 'enemy2', name: 'Second', type: 'enemy', x: 100, y: 100, angle: 0 });
  // A rule that arms the timer it waits on is ready at once (the weapon cadence rule both fires and
  // re-arms); a rule that only *waits* stays false until the timer is started elsewhere.
  rule(project, { type: 'timerReady', timer: 'test' }, [
    { type: 'addVariable', variable: 'score', value: 1 }, { type: 'startTimer', timer: 'test', seconds: 1 },
  ], { forEachType: 'enemy' });
  rule(project, { type: 'always' }, [{ type: 'addVariable', variable: 'score', value: 10 }], { once: true, forEachType: 'enemy' });
  validateProject(project);
  const state = createRuntime(project);
  stepRuntime(project, state, .05, new Set());
  assert.equal(state.variables.score, 22);
  stepRuntime(project, state, .05, new Set());
  assert.equal(state.variables.score, 22);
  for (let i = 0; i < 20; i++) stepRuntime(project, state, .05, new Set());
  assert.equal(state.variables.score, 24);
  removeEntity(project, 'enemy1'); validateProject(project);
});
test('pistol rules spend ammo and gate shots by simulation time; hitscan damages only the nearest living target', () => {
  const project = fixture();
  project.map.entities.push({ id: 'enemy1', name: 'Near', type: 'enemy', x: -80, y: 0, angle: 0, health: 100 },
    { id: 'enemy2', name: 'Far', type: 'enemy', x: 80, y: 0, angle: 0, health: 100 });
  const state = createRuntime(project);
  stepRuntime(project, state, .05, new Set(['Mouse0']));
  assert.equal(state.playerStats.bullets, 49);
  assert.ok([85, 90, 95].includes(state.entities.find(entity => entity.id === 'enemy1').health));
  assert.equal(state.entities.find(entity => entity.id === 'enemy2').health, 100);
  for (let i = 0; i < 7; i++) stepRuntime(project, state, .05, new Set(['Mouse0']));
  assert.equal(state.playerStats.bullets, 49);
  stepRuntime(project, state, .05, new Set(['Mouse0']));
  assert.equal(state.playerStats.bullets, 48);
  state.playerStats.bullets = 0;
  for (let i = 0; i < 10; i++) stepRuntime(project, state, .05, new Set(['Mouse0']));
  assert.equal(state.playerStats.bullets, 0);
  assert.equal(project.map.entities.find(entity => entity.id === 'enemy1').health, 100);
});
test('hitscan respects solid wall occlusion and vertical aim; defeated objects are handled by editable rules', () => {
  const project = fixture();
  project.map.entities.push({ id: 'outside', name: 'Blocked', type: 'enemy', x: 500, y: 0, angle: 0, health: 100 },
    { id: 'inside', name: 'Target', type: 'enemy', x: -80, y: 0, angle: 0, health: 1 });
  const state = createRuntime(project);
  state.player.pitch = 1;
  stepRuntime(project, state, .05, new Set(['Mouse0']));
  assert.equal(state.entities.find(entity => entity.id === 'inside').health, 1);
  state.player.pitch = 0; state.timers.clear();
  stepRuntime(project, state, .05, new Set(['Mouse0']));
  stepRuntime(project, state, .05, new Set());
  assert.equal(state.entities.some(entity => entity.id === 'inside'), false);
  state.timers.clear(); stepRuntime(project, state, .05, new Set(['Mouse0']));
  assert.equal(state.entities.find(entity => entity.id === 'outside').health, 100);
});
test('MCP/DeepSeek can install, edit and organize the same executable Engine sheets', () => {
  const project = applyTool(createProject(), 'engine_install_starter', {}).project;
  const sheet = project.eventSheets[0];
  const updated = applyTool(project, 'event_sheet_update', { id: sheet.id, enabled: false }).project;
  assert.equal(updated.eventSheets[0].enabled, false); assert.equal(project.eventSheets[0].enabled, true);
  const event = project.events.find(event => event.name === 'move_KeyW');
  const edited = applyTool(project, 'events_update_rule', { id: event.id, actions: [{ type: 'movePlayer', forward: 64, strafe: 0 }] }).project;
  assert.equal(edited.events.find(item => item.id === event.id).actions[0].forward, 64);
  assert.throws(() => applyTool(project, 'event_sheet_update', { id: sheet.id, phase: 'afterPhysics' }), /beforePhysics/);
  const added = applyTool(project, 'event_sheet_add', { name: 'My world rules' }).project;
  assert.equal(added.eventSheets.at(-1).section, 'game');
});

// ---- The general System predicates ---------------------------------------------------------------
// Construct's System object answers these anywhere a condition goes: a value's truth, a range, an
// angle window, a value's type and a regular expression. They read values the rule computed, so
// every one of them is a resolved expression field rather than a special case elsewhere.

test('the System predicates answer like the manual says', () => {
  const project = fixture();
  project.events = [];
  project.variables.score = 10;
  project.variables.label = 'imp 42';
  const hits = [];
  const probe = (id, condition) => {
    hits.length = 0;
    project.events = [];
    rule(project, condition, [{ type: 'addVariable', variable: 'hits', value: 1 }]);
    project.variables.hits = 0;
    const state = createRuntime(project);
    stepRuntime(project, state, 1 / 60, new Set());
    return state.variables.hits === 1;
  };
  const value = source => ({ expr: source });

  assert.equal(probe('evaluate', { type: 'evaluateExpression', value: value('global("score") - 10') }), false);
  assert.equal(probe('evaluate2', { type: 'evaluateExpression', value: value('len(global("label"))') }), true, 'a non-empty string is true');
  assert.equal(probe('evaluate3', { type: 'evaluateExpression', value: value('""') }), false, 'so is an empty one false');
  assert.equal(probe('between', { type: 'betweenValues', value: value('global("score")'), lower: 10, upper: 20 }), true, 'both ends are inclusive');
  assert.equal(probe('between2', { type: 'betweenValues', value: value('global("score")'), lower: 11, upper: 20 }), false);
  assert.equal(probe('angles', { type: 'betweenAngles', value: value('45'), from: 0, to: 90 }), true);
  assert.equal(probe('angles2', { type: 'betweenAngles', value: value('90'), from: 0, to: 90 }), false,
    'the second angle is exclusive, so neighbouring windows cannot both match');
  assert.equal(probe('angles3', { type: 'betweenAngles', value: value('350'), from: 300, to: 20 }), true, 'a window across north works');
  assert.equal(probe('clockwise', { type: 'clockwiseFrom', value: value('45'), reference: value('0') }), true);
  assert.equal(probe('clockwise2', { type: 'clockwiseFrom', value: value('0'), reference: value('45') }), false);
  assert.equal(probe('within', { type: 'withinAngle', value: value('92'), target: value('90'), tolerance: 5 }), true);
  assert.equal(probe('within2', { type: 'withinAngle', value: value('96'), target: value('90'), tolerance: 5 }), false);
  assert.equal(probe('type', { type: 'valueIsType', value: value('global("label")'), valueType: 'text' }), true);
  assert.equal(probe('type2', { type: 'valueIsType', value: value('global("score")'), valueType: 'number' }), true);
  assert.equal(probe('regex', { type: 'testRegex', value: value('global("label")'), pattern: '[0-9]+', flags: '', allowEmptyFlags: true }), true);
  assert.equal(probe('regex2', { type: 'testRegex', value: value('global("label")'), pattern: '^zombie', flags: '' }), false);
  assert.equal(probe('time', { type: 'timeCompare', operator: '>=', seconds: 0 }), true);
  assert.equal(probe('time2', { type: 'timeCompare', operator: '>', seconds: 60 }), false);
});

test('subtracting from a variable is the arithmetic action the manual lists', () => {
  const project = fixture();
  project.events = [];
  project.variables.score = 10;
  rule(project, { type: 'always' }, [{ type: 'subtractVariable', variable: 'score', value: 3 }]);
  validateProject(project);
  const state = createRuntime(project);
  stepRuntime(project, state, 1 / 60, new Set());
  assert.equal(state.variables.score, 7);
  // Text cannot be subtracted, and the rule is refused before it can throw mid-level.
  project.variables.label = 'text';
  project.events[0].actions = [{ type: 'subtractVariable', variable: 'label', value: 1 }];
  assert.throws(() => validateProject(project), /numeric variables|preserve its type/i);
});
