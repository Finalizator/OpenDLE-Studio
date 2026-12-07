// Round-nine regressions: bugs found and fixed in the sixth hunt.
//
// Each case is the smallest fixture that reaches the public path the bug lived on, and each failed
// against the code before its fix.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { installEngineScripts } from '../shared/engine-script.js';
import { installGameMenu, menuScreen } from '../shared/game-menu.js';
import { hudBinding, hudText } from '../shared/hud.js';
import { encodeImage } from '../server/import.js';

test('a MENUDEF EpisodeMenu shows the language text, not the keyword', () => {
  // MAPINFO names an episode by reference (`name = "$TXT_EP1"`), and GZDoom resolves it. The
  // engine's own episode page did; the rows a MENUDEF EpisodeMenu adds drew `$TXT_EP1` verbatim,
  // and since a MENUDEF page replaces the generated one, that copy was the one players saw.
  const project = installEngineScripts(createProject());
  project.strings = { TXT_EP1: 'Knee-Deep in the Dead', TXT_EP2: 'The Shores of Hell' };
  installGameMenu(project, null, [{ name: 'MENUDEF', source: 'ListMenu "EpisodeMenu"\n{\n\tPosition 32, 64\n\tLineSpacing 20\n}' }],
    [], { episodes: [{ name: '$TXT_EP1', levelId: 'E1M1', noSkillMenu: false }, { name: '$TXT_EP2', levelId: 'E2M1', noSkillMenu: false }] });
  const labels = project.hud.elements.map(item => item.text).filter(text => typeof text === 'string');
  assert.ok(labels.includes('Knee-Deep in the Dead'), `episode rows: ${JSON.stringify(labels)}`);
  assert.ok(labels.includes('The Shores of Hell'));
  assert.equal(labels.some(text => text.includes('$TXT_EP')), false, 'a keyword must never reach the menu');
  validateProject(project, { gameLevelIds: new Set(['E1M1', 'E2M1']) });
});

test('a MENUDEF MainMenu keeps the title screen behind it', () => {
  // Redefining the entry screen cleared the generated title page, background art and all, so the
  // title screen became a transparent panel over a black canvas. GZDoom keeps drawing
  // `gameinfo.titlepage` behind a MainMenu.
  const project = installEngineScripts(createProject());
  project.assets.push({ id: 'title_pic', name: 'TITLEPIC', kind: 'texture', width: 320, height: 200,
    src: encodeImage({ width: 320, height: 200, pixels: new Uint8Array(320 * 200 * 4).fill(255) }) });
  const assets = { has: name => name === 'TITLEPIC', get: () => 'title_pic', atlas: null, font: () => null };
  installGameMenu(project, assets, [{ name: 'MENUDEF', source: 'ListMenu "MainMenu"\n{\n\tTextItem "New game", "n", "SkillMenu"\n}' }]);
  const backdrop = project.hud.elements.find(item => item.name === 'MainMenu background');
  assert.equal(backdrop.type, 'image', 'the entry page still carries a backdrop');
  assert.equal(backdrop.assetId, 'title_pic');
  validateProject(project);
});

test('a setting that is on or off is drawn as a word', () => {
  // The text layer stringified the binding, so every imported Controls page read
  // "Invert mouse Y value: false". The binding itself has to stay a boolean: the menu's own
  // `setting:...` visibility gates compare it.
  const project = installGameMenu(installEngineScripts(createProject()));
  const row = project.hud.elements.find(item => item.binding === 'setting:invertY');
  assert.ok(row);
  assert.equal(hudText(row, { settings: { invertY: false } }), 'Off');
  assert.equal(hudText(row, { settings: { invertY: true } }), 'On');
  assert.equal(hudBinding('setting:invertY', { settings: { invertY: false } }), false);
});

test('a centred static row after a page break belongs to the page in progress', () => {
  // The row was built on `pageName`, the menu's first screen, while every other row used the page
  // the loop had moved to: it was drawn at the first page's coordinates — off the canvas — and was
  // missing from the page it belonged on.
  const rows = Array.from({ length: 12 }, (unused, index) => `  TextItem "Row ${index}", "r", "LongMenu"`);
  const source = ['OptionMenu "LongMenu"', '{', '  Position 40, 40', '  LineSpacing 16', ...rows,
    '  StaticTextCentered 160, 100, "After the break"', '}'].join('\n');
  const project = installGameMenu(createProject(), null, [{ name: 'MENUDEF', source }]);
  const item = project.hud.elements.find(element => element.text === 'After the break');
  assert.ok(item, 'the row is translated');
  const shownOn = project.events.filter(event => event.condition.type === 'gameScreen' &&
    event.actions.some(action => action.elementId === item.id)).map(event => event.condition.screen);
  assert.deepEqual(shownOn, [`${menuScreen('LongMenu')}_page2`]);
});

test('a mod that redefines a paginated menu replaces its later pages too', () => {
  // `clearPage` knew only the menu's first screen, so the earlier definition's `_page2` rows stayed
  // behind and both versions were shown together — which is exactly the base-plus-filter pair a
  // package import hands in.
  const definition = (kind, name) => ['OptionMenu "LongMenu"', '{', '  Position 40, 40', '  LineSpacing 16',
    ...Array.from({ length: 12 }, (unused, index) => `  TextItem "${kind} Row ${index}", "r", "LongMenu"`), '}'].join('\n');
  const project = installGameMenu(createProject(), null,
    [{ name: 'base', source: definition('Base', 'LongMenu') }, { name: 'mod', source: definition('Mod', 'LongMenu') }]);
  const labels = project.hud.elements.map(item => item.text).filter(text => typeof text === 'string');
  assert.equal(labels.some(text => text.startsWith('Base Row 9')), false, `stale rows: ${JSON.stringify(labels)}`);
  assert.ok(labels.some(text => text.startsWith('Mod Row 11')), 'the later definition keeps its second page');
});
