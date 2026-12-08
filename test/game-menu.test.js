import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createProject, validateProject } from '../shared/project.js';
import { installEngineScripts } from '../shared/engine-script.js';
import { installGameMenu, parseMenuDefinitions, attachMenuElement, rebuildGameMenu } from '../shared/game-menu.js';
import { GAME_SETTINGS, gameSettings, changeSetting, mappedKeys, bindKey, setGameScreen } from '../shared/game-settings.js';
import { createRuntime, stepRuntime, lookPlayer } from '../shared/runtime.js';
import { hudElement, hudBinding, hudRect, hudViewport } from '../shared/hud.js';
import { damagePlayer } from '../shared/combat.js';
import { importWad } from '../server/import.js';
import { importWadMap, readWad } from '../shared/wad.js';
import { encodeImage } from '../server/import.js';
import { createAudioPlayer } from '../public/audio.js';
import { createDoomAssets } from '../shared/doom-assets.js';

const freedoom = new URL('../Projects/freedoom2.wad', import.meta.url);
test('Escape/return follows the actual imported submenu ancestry without discarding the running game', () => {
  const p = menuProject(), s = createRuntime(p, { screen: 'title' });
  for (const name of ['mod_Settings', 'mod_Input', 'mod_Keys']) setGameScreen(s, name);
  setGameScreen(s, 'return'); assert.equal(s.gameScreen, 'mod_Input');
  setGameScreen(s, 'return'); assert.equal(s.gameScreen, 'mod_Settings');
  setGameScreen(s, 'return'); assert.equal(s.gameScreen, 'title');
  s.hasGame = true; setGameScreen(s, 'playing'); setGameScreen(s, 'pause');
  setGameScreen(s, 'settings'); setGameScreen(s, 'audio'); setGameScreen(s, 'return');
  assert.equal(s.gameScreen, 'settings');
  setGameScreen(s, 'return'); assert.equal(s.gameScreen, 'pause');
  assert.equal(s.hasGame, true); assert.equal(s.hudState.cursor, true);
});
test('MENUDEF includes resolve nested resource files and preserve original editable sources', () => {
  const resources = {
    first: '#include "second"',
    second: 'ListMenu "MainMenu"\n{\nTextItem "Imported start", "s", "SkillMenu"\n}',
  };
  const resolve = name => resources[name] ? { name, source: resources[name] } : null;
  const source = '// #include "ignored"\n#include "first"\n';
  const parsed = parseMenuDefinitions(source, 'MENUDEF', resolve);
  assert.equal(parsed.menus.length, 1);
  assert.deepEqual(parsed.sources.map(source => source.name), ['MENUDEF', 'first', 'second']);
  const project = installEngineScripts(createProject());
  installGameMenu(project, null, [{ name: 'MENUDEF', source, resolve }]);
  assert.ok(project.hud.elements.some(element => element.name === 'Imported start'));
  assert.deepEqual(project.gameMenus.sources, parsed.sources);
  validateProject(project);
  assert.throws(() => parseMenuDefinitions('#include "missing"'), /missing MENUDEF include/);
  assert.throws(() => parseMenuDefinitions('#include "first"', 'first', resolve), /include cycle/);
  assert.throws(() => parseMenuDefinitions('ListMenu "Unterminated'), /unterminated/);
});
const step = (p, s, keys = []) => stepRuntime(p, s, 1 / 35, new Set(keys));
function click(p, s, label) {
  step(p, s);
  const item = p.hud.elements.find(item => item.name === label && p.gameMenus.elementIds.includes(item.id) &&
    s.hudState.elements.get(item.id).visible && item.interactive);
  assert.ok(item, `visible button ${label} on ${s.gameScreen}`);
  s.hudState.clicked.add(item.id); step(p, s);
}
function menuProject() {
  return installGameMenu(installEngineScripts(createProject()));
}
test('rebuilding generated menus preserves map, gameplay HUD, scripts and unrelated assets', () => {
  const p = menuProject();
  const map = structuredClone(p.map), hud = structuredClone(p.hud.elements.filter(item => !p.gameMenus.elementIds.includes(item.id)));
  const gameplay = structuredClone(p.events.filter(event => event.sheetId !== 'game_menu_sheet'));
  rebuildGameMenu(p, null);
  assert.deepEqual(p.map, map);
  assert.deepEqual(p.hud.elements.filter(item => !p.gameMenus.elementIds.includes(item.id)), hud);
  assert.deepEqual(p.events.filter(event => event.sheetId !== 'game_menu_sheet'), gameplay);
  assert.equal(p.gameMenus.presentation, 2);
  assert.equal(p.hud.elements.filter(item => item.name === 'Game menu canvas').length, 1);
  validateProject(p);
});
test('menu rebuilding supports lazy source assets without replacing existing authored assets', { skip: !existsSync(freedoom) }, () => {
  const p = menuProject(), bytes = readFileSync(freedoom);
  const source = createDoomAssets(readWad(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), encodeImage);
  const original = structuredClone(p.assets);
  const include = id => {
    if (!p.assets.some(asset => asset.id === id)) p.assets.push(source.assets.find(asset => asset.id === id));
    return id;
  };
  rebuildGameMenu(p, { has: source.has, get: (name, kind) => include(source.get(name, kind)),
    atlas: (...args) => { const result = source.atlas(...args); include(result.assetId); return result; } });
  validateProject(p);
  assert.ok(p.hud.fonts.some(font => font.name === 'Imported menu small font' && font.widths.length === font.chars.length));
  for (const asset of original) assert.deepEqual(p.assets.find(item => item.id === asset.id), asset);
});
test('title menus execute editable interface events while gameplay, timers, weapons and physics are paused', () => {
  const p = menuProject(), s = createRuntime(p, { screen: 'title', gameMode: true });
  validateProject(p);
  const initial = structuredClone(s.entities);
  let physicsSteps = 0;
  s.physics = { step() { physicsSteps++; } };
  for (let i = 0; i < 100; i++) step(p, s, ['Mouse0', 'KeyW']);
  assert.equal(s.time, 0); assert.equal(s.started, false);
  assert.equal(s.playerStats.bullets, 50);
  assert.deepEqual(s.entities, initial); assert.equal(physicsSteps, 0);
  assert.ok(s.hudState.cursor);
  click(p, s, 'Options'); assert.equal(s.gameScreen, 'settings');
  assert.equal(p.gameMenus.screens.includes('engine_tweaks'), false);
  assert.equal(p.hud.elements.some(item => item.name === 'Engine tweaks'), false);
  assert.equal(p.hud.elements.some(item => item.name === 'Reset settings' || item.name === 'Fullscreen'), false);
  click(p, s, 'Sound'); assert.equal(s.gameScreen, 'audio');
  click(p, s, 'Sound volume -'); assert.equal(s.settings.volume, .7);
  click(p, s, 'Toggle'); assert.equal(s.settings.muted, true);
  assert.equal(hudBinding('setting:muted', s), true);
  click(p, s, 'Back'); click(p, s, 'Back'); assert.equal(s.gameScreen, 'title');
  click(p, s, 'New game'); assert.equal(s.gameScreen, 'difficulty');
  click(p, s, 'Hurt me plenty');
  assert.equal(s.settings.difficulty, 3); assert.deepEqual(s.menuRequests, ['start']);
  assert.equal(s.started, false, 'new game initialization is not consumed by menu rendering');
});
test('Play level starts immediately; pause freezes simulation and resumes the same instance', () => {
  const p = menuProject(), s = createRuntime(p);
  step(p, s, ['Mouse0']);
  assert.ok(s.time > 0); assert.equal(s.started, true);
  const position = { ...s.player }, time = s.time, ammo = s.playerStats.bullets;
  s.gameScreen = 'pause'; s.hudState.cursor = true;
  for (let i = 0; i < 35; i++) step(p, s, ['KeyW', 'Mouse0']);
  assert.deepEqual(s.player, position); assert.equal(s.time, time); assert.equal(s.playerStats.bullets, ammo);
  click(p, s, 'Options'); click(p, s, 'Back');
  assert.equal(s.gameScreen, 'pause');
  click(p, s, 'Resume'); assert.equal(s.gameScreen, 'playing');
  assert.equal(s.hudState.cursor, false);
});
test('interface animation clocks advance on menus without advancing gameplay HUD animation clocks', () => {
  const p = menuProject();
  for (const phase of ['game', 'interface']) {
    const item = hudElement(`clock_${phase}`, 'panel', phase); p.hud.elements.push(item);
    p.hud.animations.push({ id: `clip_${phase}`, name: phase, phase, duration: 1, autoPlay: true, loop: false,
      tracks: [{ elementId: item.id, property: 'opacity', easing: 'linear', keys: [{ time: 0, value: 0 }, { time: 1, value: 1 }] }] });
  }
  validateProject(p);
  const s = createRuntime(p, { screen: 'title' });
  stepRuntime(p, s, .05, new Set()); stepRuntime(p, s, .05, new Set());
  assert.equal(s.time, 0);
  assert.equal(s.hudState.elements.get('clock_game').opacity, 0);
  assert.equal(s.hudState.elements.get('clock_interface').opacity, .1);
  setGameScreen(s, 'playing'); stepRuntime(p, s, .05, new Set());
  assert.equal(s.hudState.elements.get('clock_game').opacity, .05);
  assert.ok(Math.abs(s.hudState.elements.get('clock_interface').opacity - .15) < 1e-9);
  p.hud.animations[0].phase = 'unknown';
  assert.throws(() => validateProject(p), /animation phase/);
});
test('typed settings, sensitivity, inverted Y, key swaps and persistent serialization have real effects', () => {
  const p = menuProject(), s = createRuntime(p);
  changeSetting(s, 'volume', -10, true); assert.equal(s.settings.volume, 0);
  changeSetting(s, 'volume', 10, true); assert.equal(s.settings.volume, 1);
  for (const [key, value] of [['unknown', 1], ['muted', 1], ['fov', 500], ['difficulty', 1.5]]) assert.throws(() => changeSetting(s, key, value));
  // A relative change follows the setting's own step: a fractional step has to survive, or the
  // shipped Options row "Mouse sensitivity +0.1" does nothing at all.
  for (const [name, from, step, expected] of [['sensitivity', 1, .1, 1.1], ['brightness', 1, .1, 1.1],
    ['masterVolume', .8, .05, .85], ['resolution', 1, .25, 1.25], ['volume', .8, .1, .9]]) {
    s.settings[name] = from;
    changeSetting(s, name, step, true);
    assert.equal(s.settings[name], expected, `${name} +${step}`);
  }
  changeSetting(s, 'fov', 5, true); assert.equal(s.settings.fov, 95, 'a whole-number step still rounds');
  s.settings.sensitivity = 2; s.settings.invertY = true;
  lookPlayer(s, 10, 5); assert.equal(s.input.mouseX, 20); assert.equal(s.input.mouseY, -10);
  s.bindingKey = 'KeyW'; bindKey(s, 'KeyS');
  assert.equal(s.settings.bindings.KeyW, 'KeyS'); assert.equal(s.settings.bindings.KeyS, 'KeyW');
  assert.deepEqual([...mappedKeys(new Set(['KeyS']), s.settings)], ['KeyW']);
  s.bindingKey = 'KeyW'; assert.throws(() => bindKey(s, 'Escape'));
  assert.deepEqual(gameSettings(JSON.parse(JSON.stringify(s.settings))), s.settings);
  assert.throws(() => gameSettings({ bindings: { KeyW: 'KeyS' } }), /Duplicate/);
  assert.throws(() => gameSettings({ volume: NaN }));
  // Always-run is the default (Doom ships it on), so the slow half has to be asked for.
  const slow = createRuntime(p, { settings: { alwaysRun: false } }), fast = createRuntime(p, { settings: { alwaysRun: true } });
  step(p, slow, ['KeyW']); step(p, fast, ['KeyW']);
  const start = p.map.entities.find(e => e.type === 'player');
  assert.ok(Math.abs((fast.player.x - start.x) / (slow.player.x - start.x) - 2) < .0001);
});
test('difficulty uses retained skill masks and easy damage, without changing authored entities', () => {
  const p = menuProject();
  p.map.entities.push(...[1, 2, 4].map(mask => ({ id: `skill_${mask}`, type: 'decoration', name: 'Skill', angle: 0, x: 0, y: 0, skillMask: mask })));
  for (const [difficulty, bit] of [[1, 1], [2, 1], [3, 2], [4, 4], [5, 4]]) {
    const s = createRuntime(p, { settings: { difficulty } });
    assert.deepEqual(s.entities.filter(e => e.id.startsWith('skill_')).map(e => e.skillMask), [bit]);
    damagePlayer(s, 20);
    assert.equal(s.playerStats.health, difficulty === 1 ? 90 : 80);
  }
  assert.equal(p.map.entities.filter(e => e.id.startsWith('skill_')).length, 3);
});
test('MENUDEF directives become editable per-game HUDs, links and live settings; unsupported commands are diagnosed', () => {
  const definitions = [{ name: 'mod/menudef', source: `
    ListMenu "MainMenu"
    {
      Position 50, 60
      LineSpacing 22
      TextItem "Begin adventure", "b", "SkillMenu"
      TextItem "Mod options", "o", "ModOptions"
    }
    OptionMenu "ModOptions"
    {
      Title "https://example.test/my-game"
      Slider "Loudness", "snd_sfxvolume", 0, 1, 0.05
      Option "Reverse aim", "invertmouse", "OnOff"
      Command "Do not run console", "exec dangerous.cfg"
      Option "Unsupported renderer", "gl_fake_feature", "OnOff"
    }` }];
  const p = installEngineScripts(createProject()), warnings = [];
  installGameMenu(p, null, definitions, warnings); validateProject(p);
  assert.ok(warnings.some(w => w.includes('exec dangerous.cfg')));
  assert.ok(warnings.some(w => w.includes('gl_fake_feature')));
  assert.equal(p.gameMenus.sources[0].source, definitions[0].source);
  const s = createRuntime(p, { screen: 'title' });
  // Menu names are `FName`s in GZDoom and therefore case-insensitive, so the generated screen id is
  // lower-cased: a submenu written in another case has to reach the same page.
  click(p, s, 'Mod options'); assert.equal(s.gameScreen, 'mod_modoptions');
  click(p, s, 'Loudness -'); assert.equal(s.settings.volume, .75);
  assert.ok(p.hud.elements.some(item => item.text === 'https://example.test/my-game'));
  assert.ok(p.events.some(event => event.condition.type === 'hudClicked' && event.actions[0].type === 'adjustGameSetting'));
  const extra = hudElement('custom_menu_button', 'button', 'My custom button');
  p.hud.elements.push(extra); attachMenuElement(p, extra, 'title');
  validateProject(p);
  s.gameScreen = 'title';
  const next = createRuntime(p, { screen: 'title' }); step(p, next);
  assert.equal(next.hudState.elements.get(extra.id).visible, true);
  assert.throws(() => parseMenuDefinitions('ListMenu "Broken" { TextItem "x"'), /unterminated/);
  // `IfGame` is resolved to the game being imported for, because the stock GZDoom main menu wraps
  // every row of the title screen in one; the conditionals that are still carried untranslated are
  // the ones that must be reported.
  const branches = parseMenuDefinitions('ListMenu "Conditions" {\n IfGame(Doom, Chex) {\n Position 10,20\n }\n IfGame(Strife) {\n Position 30,40\n }\n}');
  assert.equal(branches.menus[0].directives.length, 1);
  assert.deepEqual(branches.menus[0].directives[0].args, ['10', '20']);
  assert.equal(parseMenuDefinitions('ListMenu "Other" {\n IfGame(Strife) {\n Position 30,40\n }\n}', 'MENUDEF', undefined, 'heretic').menus[0].directives[0].args[0], '30');
  assert.ok(parseMenuDefinitions('ListMenu "Conditions" {\n IfOption(Always) {\n Position 10,20\n }\n}').warnings.length);
  const invalid = structuredClone(p);
  invalid.events.find(event => event.actions.some(action => action.type === 'adjustGameSetting')).actions[0].setting = 'unsupported';
  assert.throws(() => validateProject(invalid));
});
test('classic WAD menus import their own title, option and skill patches and survive serialization', { skip: !existsSync(freedoom) }, () => {
  const { project: p, warnings } = importWad(readFileSync(freedoom), 'MAP01');
  const title = p.hud.elements.find(item => item.name === `${p.title} background`);
  assert.equal(p.assets.find(asset => asset.id === title.assetId).name, 'TITLEPIC');
  assert.equal(p.hud.elements.some(item => item.name === `${p.title} heading`), false);
  const frame = p.hud.elements.find(item => item.name === 'Game menu canvas');
  for (const background of p.hud.elements.filter(item => item.parentId === frame.id && item.name.endsWith(' background'))) {
    assert.deepEqual(background.anchors, { left: 0, top: 0, right: 1, bottom: 1 });
    assert.equal(background.width, 0); assert.equal(background.height, 0);
  }
  assert.ok(p.assets.some(asset => asset.name === 'M_OPTION'));
  for (const name of ['M_LOADG', 'M_SAVEG', 'M_LSLEFT', 'M_LSCNTR', 'M_LSRGHT'])
    assert.ok(p.assets.some(asset => asset.name === name), `original save/load artwork ${name}`);
  assert.ok(p.hud.elements.some(item => item.name === 'save slot 1 border' && item.imageRepeat === 'repeat-x'));
  assert.ok(p.hud.elements.some(item => item.interactive && item.assetId && p.assets.find(a => a.id === item.assetId).name === 'M_NGAME'));
  assert.ok(p.map.entities.some(entity => entity.skillMask));
  // The import report says which track the level plays instead of claiming MIDI/MUS
  // music is unsupported, which is what made a soundtrack look like a missing feature.
  assert.ok(warnings.some(w => /^Music: D_RUNNIN \(classic MAP01 track\)\.$/.test(w)), 'music report names the track');
  assert.equal(warnings.some(w => /MUS\/MIDI music is not synthesized/.test(w)), false);
  const help = p.hud.elements.find(item => item.name === 'Imported help artwork');
  assert.equal(help.parentId, frame.id);
  assert.deepEqual([help.x, help.y, help.width, help.height], [0, 0, 320, 200]);
  assert.equal(p.hud.elements.some(item => item.name === 'Read this heading'), false);
  const visibleHelp = createRuntime(p, { screen: 'help' }); step(p, visibleHelp);
  assert.deepEqual(p.hud.elements.filter(item => p.gameMenus.elementIds.includes(item.id) &&
    visibleHelp.hudState.elements.get(item.id).visible).map(item => item.name).sort(),
  ['Game menu canvas', 'Game menu letterbox', 'Imported help artwork', 'Read this background'].sort());
  for (const [width, height] of [[320, 200], [1600, 900], [900, 1600]]) {
    const viewport = hudViewport(p.hud, width, height), frameRect = hudRect(frame, viewport.width, viewport.height);
    const helpRect = hudRect(help, frameRect.width, frameRect.height);
    assert.equal(helpRect.width / helpRect.height, 1.6);
    assert.ok(Math.abs((frameRect.x + helpRect.x + helpRect.width / 2) * viewport.sx - width / 2) < 1e-9);
  }
  for (const label of ['Reset settings', 'Fullscreen', 'Field of view', 'Render resolution', 'Brightness'])
    assert.equal(p.hud.elements.some(item => item.name === label), false, label);
  assert.ok(p.hud.fonts.some(font => font.name === 'Imported menu small font'));
  assert.ok(p.hud.elements.some(item => item.name === 'Messages' &&
    p.assets.find(asset => asset.id === item.assetId)?.name === 'M_MESSG'));
  const settings = createRuntime(p, { screen: 'settings' });
  const marker = p.hud.elements.find(item => item.name === 'Mouse sensitivity thermometer marker');
  step(p, settings); const before = settings.hudState.elements.get(marker.id).x;
  settings.settings.sensitivity = 5; step(p, settings);
  assert.ok(settings.hudState.elements.get(marker.id).x > before);
  click(p, settings, 'Messages'); assert.equal(settings.settings.messages, false);
  click(p, settings, 'Detail'); assert.equal(settings.settings.lowDetail, true);
  const detail = p.hud.elements.find(item => item.name === 'Detail');
  settings.hudState.focused = detail.id;
  stepRuntime(p, settings, .05, new Set(), new Set(['ArrowLeft']));
  assert.equal(settings.settings.lowDetail, false);
  const size = p.hud.elements.find(item => item.name === 'Screen size');
  settings.hudState.focused = size.id;
  stepRuntime(p, settings, .05, new Set(), new Set(['ArrowRight']));
  assert.equal(settings.settings.viewSize, 11);
  stepRuntime(p, settings, .05, new Set(), new Set(['ArrowLeft']));
  assert.equal(settings.settings.viewSize, 10);
  const cursor = p.hud.elements.find(item => item.menuSelector);
  assert.equal(settings.hudState.elements.get(cursor.id).x, size.x - 32);
  assert.equal(settings.hudState.elements.get(cursor.id).y, size.y - 5);
  const blink = p.hud.animations.find(clip => clip.tracks.some(track => track.elementId === cursor.id));
  assert.equal(blink.phase, 'interface'); assert.ok(settings.hudState.playing.get(blink.id).time > 0);
  assert.equal(settings.time, 0);
  click(p, settings, 'Sound volume'); assert.equal(settings.gameScreen, 'audio');
  click(p, settings, 'Sound volume -'); assert.equal(settings.settings.volume, .7);
  validateProject(JSON.parse(JSON.stringify(p)));
  const bytes = readFileSync(freedoom);
  const array = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const custom = importWadMap(readWad(array), 'MAP01', { encodeImage, menuDefinitions: [
    { name: 'mod/menudef', source: 'ListMenu "MainMenu"\n{\n TextItem "Mod-owned start", "s", "SkillMenu"\n}' },
  ] }).project;
  assert.ok(custom.hud.elements.some(item => item.name === 'Mod-owned start'));
  assert.equal(custom.hud.elements.some(item => item.name === 'New game'), true, 'pause menu retains New game');
});
test('MENUDEF default fonts, selectors and line spacing become editable HUD and focus events', () => {
  const p = installEngineScripts(createProject());
  const asset = { id: 'import_font', name: 'Imported atlas', kind: 'sprite', width: 4, height: 2,
    src: encodeImage({ width: 4, height: 2, pixels: new Uint8Array(32).fill(255) }) };
  p.assets.push(asset);
  const assets = { has: name => name === 'CURSOR01', get: () => asset.id,
    font: name => name === 'BIGFONT' ? { name, type: 'bitmap', assetId: asset.id,
      cellWidth: 2, cellHeight: 2, columns: 2, chars: 'AB', widths: [2, 1], spaceWidth: 1 } : null };
  const source = `DefaultListMenu {
    Font "BigFont", "Untranslated"
    Selector "CURSOR01", -12, -3
    LineSpacing 22
  }
  ListMenu "MainMenu" {
    Position 40, 70
    TextItem "A", "a", "SkillMenu"
    TextItem "B", "b", "OptionsMenu"
  }`;
  installGameMenu(p, assets, [{ name: 'MENUDEF', source }]); validateProject(p);
  const a = p.hud.elements.find(item => item.name === 'A'), b = p.hud.elements.find(item => item.name === 'B');
  assert.equal(a.fontId, b.fontId); assert.equal(p.hud.fonts.find(font => font.id === a.fontId).name, 'BIGFONT');
  const sx = p.hud.width / 320, sy = p.hud.height / 200;
  assert.deepEqual([a.x, a.y, b.y], [40 * sx, 70 * sy, 92 * sy]);
  const s = createRuntime(p, { screen: 'title' }); s.hudState.focused = b.id; step(p, s);
  const cursor = p.hud.elements.find(item => item.menuSelector);
  assert.equal(s.hudState.elements.get(cursor.id).visible, true);
  assert.deepEqual([s.hudState.elements.get(cursor.id).x, s.hudState.elements.get(cursor.id).y], [28 * sx, 89 * sy]);
  s.gameScreen = 'playing'; step(p, s); assert.equal(s.hudState.elements.get(cursor.id).visible, false);
  rebuildGameMenu(p, assets, [{ name: 'MENUDEF', source }]); validateProject(p);
  assert.equal(p.hud.fonts.filter(font => font.name === 'BIGFONT').length, 1);
});
test('volume/mute feed actual gain nodes, and browser music loops independently from effect voices', async () => {
  const p = menuProject(), gains = [], sources = [];
  const sound = p.assets.find(asset => asset.kind === 'sound');
  p.assets.push({ ...sound, id: 'test_music', name: 'music/test.wav', music: true });
  // The level has to *name* the track: a music asset nobody points at is never played, so the
  // assertion below could only ever pass by accident.
  p.environment.music = 'music/test.wav';
  p.environment.musicAsset = 'test_music';
  class Context {
    destination = {};
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
    decodeAudioData() { return Promise.resolve({}); }
    createGain() { const gain = { gain: {}, connect() {}, disconnect() {} }; gains.push(gain); return gain; }
    createBufferSource() { const source = { connect() {}, disconnect() {}, start() {}, stop() {} }; sources.push(source); return source; }
  }
  const s = createRuntime(p), audio = createAudioPlayer(p, error => { throw new Error(error); }, Context);
  s.settings.volume = .3; s.settings.musicVolume = .7; audio.update(s);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(gains[0].gain.value, .3); assert.equal(gains[1].gain.value, .7);
  assert.equal(sources[0].loop, true);
  s.settings.muted = true; audio.update(s);
  assert.equal(gains[0].gain.value, 0); assert.equal(gains[1].gain.value, 0);
  audio.dispose();
});

test('a MENUDEF font names a real font and its colour becomes the text colour', () => {
  // `Font "BIGFONT", "Cyan", "Cyan"` names both a font and a colour. The colour used to be
  // dropped with a warning, so every row kept the artwork's own red.
  const source = `ListMenu "MainMenu"\n{\n\tPosition 110,80\n\tFont "BIGFONT", "Cyan", "Cyan"\n` +
    '\tTextItem "New Game", "n", "OptionsMenu"\n\tTextItem "Options", "o", "OptionsMenu"\n}\n';
  const bigfont = { name: 'ZBIGFONT', type: 'bitmap', assetId: 'asset_font_ZBIGFONT', cellWidth: 17, cellHeight: 12,
    columns: 16, chars: 'A', widths: [17], spaceWidth: 8 };
  const assets = { has: () => false, get: () => null, atlas: null, font: name => (/^bigfont$/i.test(name) ? bigfont : null) };
  const project = createProject();
  installEngineScripts(project);
  installGameMenu(project, assets, [{ name: 'menudef', source, resolve: () => null }]);
  // A MENUDEF's Position is in the 320x200 menu space, so the rows land at 110 * sx.
  const sx = project.hud.width / 320;
  const items = project.hud.elements.filter(element => ['New Game', 'Options'].includes(element.text) && element.fontTint);
  assert.equal(items.length, 2);
  for (const item of items) {
    const font = project.hud.fonts.find(entry => entry.id === item.fontId);
    assert.equal(font?.name, 'ZBIGFONT', `${item.text} uses the MENUDEF font`);
    assert.equal(item.fontTint, true);
    assert.equal(item.color, '#00ffff');
    assert.equal(item.x, 110 * sx, 'Position 110 from the MENUDEF');
  }
  assert.deepEqual(items.map(item => Math.round(item.y / (project.hud.height / 200))), [80, 96], 'Position 80, then line spacing');
});

test('menu modifiers, large MENUDEFs and unresolved submenus stay within the HUD element budget', () => {
  // `OptionMenu "OptionsMenu" protected` is how gzdoom.pk3 protects its own menus; reading the
  // modifier as the opening brace refused the file. The element cost of a menu is only known
  // after it is translated, so one that does not fit is rolled back instead of aborting.
  const parsed = parseMenuDefinitions(`OptionMenu "First" protected
{
  StaticText 10, 20, "One"
}
ListMenu "Second"
{
  StaticText 10, 20, "Two"
}`, 'mod');
  assert.deepEqual(parsed.menus.map(menu => menu.name), ['First', 'Second']);
  assert.equal(parsed.menus[0].directives.length, 1);

  const menus = Array.from({ length: 160 }, (_, index) => `OptionMenu "Menu${index}"
{
  StaticText 10, 20, "Entry ${index}"
  TextItem "Sub ${index}", "s", "Missing${index}"
}`);
  const project = createProject();
  const warnings = [];
  installGameMenu(project, null, [{ name: 'MENUDEF', source: menus.join('\n') }], warnings);
  validateProject(project);
  assert.ok(project.hud.elements.length <= 512, `${project.hud.elements.length} elements`);
  assert.match(warnings.join('\n'), /menu\(s\) were not translated because they would exceed the 512 editable HUD element limit/);
  // Every unresolved submenu shares one notice screen instead of a page each.
  const notices = project.hud.elements.filter(item => item.name === 'Unsupported submenu');
  assert.equal(notices.length, 1);
  assert.match(warnings.join('\n'), /unresolved submenu\(s\)/);
  const absurd = Array.from({ length: 300 }, (_, index) => `OptionMenu "Extra${index}" { StaticText 10, 20, "x" }`).join('\n');
  assert.throws(() => parseMenuDefinitions(absurd, 'mod'), /more than 256 menus/);
});

test('the player walks by default, runs with the speed key, and CapsLock always runs', () => {
  // A modern shooter walks by default and runs with Shift; `alwaysRun` turns that around for
  // anyone who wants Doom's `cl_run=1`. CapsLock is the always-run switch on top of both.
  assert.equal(GAME_SETTINGS.alwaysRun.value, false);
  const p = menuProject();
  const walking = createRuntime(p, { settings: { alwaysRun: false } });
  const running = createRuntime(p, { settings: { alwaysRun: true } });
  // Doom's thrust-and-friction ramp needs about thirty tics, so the measurement is the
  // terminal speed: the ground covered by one tic once the ramp is done.
  const settle = state => { for (let frame = 0; frame < 40; frame++) step(p, state, ['KeyW']); };
  const perTic = state => {
    const before = state.player.x;
    step(p, state, ['KeyW']);
    return state.player.x - before;
  };
  settle(walking); settle(running);
  const walked = perTic(walking), ran = perTic(running);
  assert.ok(Math.abs(ran - walked * 2) < 0.6, `running is twice walking: ${ran.toFixed(1)} vs ${walked.toFixed(1)} a tic`);
  // CapsLock runs whatever the setting says, and Shift still toggles it.
  const shiftWalks = createRuntime(p, { settings: { alwaysRun: true } });
  const shiftKey = createRuntime(p, { settings: { alwaysRun: false } });
  const capsOn = createRuntime(p, { settings: { alwaysRun: false } });
  const settleKeys = (state, keys) => { for (let frame = 0; frame < 40; frame++) step(p, state, keys); };
  const speedWith = (state, keys) => { const before = state.player.x; step(p, state, keys); return state.player.x - before; };
  settleKeys(shiftWalks, ['KeyW', 'ShiftLeft']);
  settleKeys(shiftKey, ['KeyW', 'ShiftLeft']);
  settleKeys(capsOn, ['KeyW', 'CapsLock']);
  assert.ok(Math.abs(speedWith(shiftWalks, ['KeyW', 'ShiftLeft']) - walked) < 0.6,
    'with always-run on, the speed key walks');
  assert.ok(Math.abs(speedWith(shiftKey, ['KeyW', 'ShiftLeft']) - ran) < 0.6,
    'with always-run off, the speed key runs');
  assert.ok(Math.abs(speedWith(capsOn, ['KeyW', 'CapsLock']) - ran) < 0.6,
    'CapsLock runs even with always-run off');
  assert.ok(ran * 35 > 500, `a running player covers ${(ran * 35).toFixed(0)} units a second`);
});
test('imported menu artwork is centred and never runs past the canvas', { skip: !existsSync(freedoom) }, () => {
  // Freedoom's own menu patches are wider than Doom's and wider than the text column: M_SKILL
  // is 236 units, M_JKILL 246 and M_ROUGH 248 on a 320-wide screen. Laid out from a fixed left
  // edge the two widest rows ended past the canvas, which is what the skill menu looked like
  // when it was reported as "off".
  const p = menuProject(), bytes = readFileSync(freedoom);
  const source = createDoomAssets(readWad(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), encodeImage);
  const include = id => {
    if (!p.assets.some(asset => asset.id === id)) p.assets.push(source.assets.find(asset => asset.id === id));
    return id;
  };
  rebuildGameMenu(p, { has: source.has, get: (name, kind) => include(source.get(name, kind)),
    atlas: (...args) => { const result = source.atlas(...args); include(result.assetId); return result; } });
  validateProject(p);
  const generated = p.hud.elements.filter(item => p.gameMenus.elementIds.includes(item.id));
  // Nothing the generated menus place may leave the canvas, and every menu row drawn with
  // imported artwork is centred on it. The save-slot borders are artwork laid out in a row on
  // purpose, so they are only held to the first rule.
  for (const item of generated.filter(item => item.width > 0 && !item.anchors)) {
    assert.ok(item.x + item.width <= p.hud.width + .01,
      `${item.name} ends at ${item.x + item.width} on a ${p.hud.width} wide canvas`);
    assert.ok(item.x >= -.01, `${item.name} starts at ${item.x}`);
  }
  const rows = generated.filter(item => item.type === 'button' && item.assetId);
  assert.ok(rows.length > 5, `menu artwork found (${rows.length})`);
  for (const item of rows) {
    assert.ok(Math.abs(item.x + item.width / 2 - p.hud.width / 2) < .01,
      `${item.name} is centred: ${item.x} + ${item.width}`);
  }
});
test('a MENUDEF that gates every main-menu row behind IfGame still fills the title screen', () => {
  // The stock GZDoom main menu is shaped exactly like this: nothing on the title page sits outside
  // an `IfGame` block, so dropping conditionals left a player with only "Resume" and no way to
  // start a game. `IfGame` is resolved against the game the WAD was recognised as instead.
  const source = `LISTMENU "MainMenu"
{
  IfGame(Doom, Chex)
  {
    Position 97, 72
    PatchItem "M_NGAME", "n", "NewGame"
    PatchItem "M_OPTION", "o", "OptionsMenu"
  }
  IfGame(Strife)
  {
    PatchItem "M_STRIFE", "s", "NewGame"
  }
}
`;
  const project = installGameMenu(installEngineScripts(createProject()), null, [{ name: 'MENUDEF', source }]);
  const state = createRuntime(project, { screen: 'title' });
  setGameScreen(state, 'title');
  for (let index = 0; index < 3; index++) step(project, state);
  const visible = project.hud.elements.filter(item => project.gameMenus.elementIds.includes(item.id) &&
    item.name === 'M_NGAME' && state.hudState.elements.get(item.id).visible);
  assert.equal(visible.length, 1);
  assert.equal(state.hudState.cursor, true);
  assert.equal(project.gameMenus.game, 'doom');
  // Rebuilding keeps the game the file was translated for, so the rows survive an edit round-trip.
  rebuildGameMenu(project, null, [{ name: 'MENUDEF', source }]);
  assert.equal(project.gameMenus.game, 'doom');
  assert.ok(project.hud.elements.some(item => item.name === 'M_NGAME'));
});

test('a MENUDEF else is the alternative to the branch kept, not a second copy of its rows', () => {
  // The stock main menu writes `ifOption(SwapMenu) { Load Save Options } else { Options Load Save }`:
  // every row of the kept branch plus every row of the `else` doubled the title screen and pushed
  // the last row off a 200-unit canvas.
  const project = installGameMenu(installEngineScripts(createProject()), null, [{ name: 'MENUDEF', source: `
LISTMENU "MainMenu"
{
  Position 97, 72
  IfOption(SwapMenu) { PatchItem "M_LOADG", "l", "LoadMenu" } Else { PatchItem "M_SAVEG", "s", "SaveMenu" }
  PatchItem "M_QUITG", "q", "Quit"
}
` }]);
  const count = name => project.hud.elements.filter(item => project.gameMenus.elementIds.includes(item.id) &&
    item.name === name).length;
  assert.equal(count('M_LOADG'), 1, 'the kept branch keeps its one row');
  assert.equal(count('M_SAVEG'), 0, 'the else branch does not add a second copy');
  assert.equal(count('M_QUITG'), 1);
});
