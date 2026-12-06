// Round-four regressions: engine-wide bugs found and fixed in the fourth hunt.
//
// Each case is the smallest fixture that reaches the public path the bug lived on, and each failed
// against the code before the fix. The ACS and actor-spawning regressions that need a whole module
// or a real collision world live in `acs.test.js`, `acs-source.test.js` and the physics suite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { parseZScript } from '../shared/zscript.js';
import { importActors } from '../shared/actors.js';
import { propScriptRules } from '../shared/enemy-script.js';
import { parseIdTechMap, idTechContent, quakeTexdefBasis } from '../shared/idtech-map.js';
import { normalizeSkybox, skyboxSignature } from '../shared/skybox.js';
import { gameView } from '../shared/game-view.js';
import { hudViewport } from '../shared/hud.js';
import { undoDepthFor } from '../shared/undo-depth.js';

const action = (name, args = []) => ({ name, args, named: {} });
const frame = (actions, label) => ({ kind: 'frame', sprite: 'TROO', letter: 'A', duration: 1, bright: false, actions, label });

test('a ZScript Default entry parses its comma-separated values, and keeps a list written twice', () => {
  const source = ['class Mummy : Actor {', '  Default {', '    Health 400;',
    '    DropItem "GoldWandAmmo", 84, 3;', '    DropItem "ArtiEgg", 51, 0;',
    '    DamageFactor "Fire", 1.5;', '    DamageFactor "Ice", 0.5;', '  }', '}'].join('\n');
  const [actor] = parseZScript(source).actors;
  // The comma used to be a token of its own, so the chance was Number(',') — NaN — and no drop ever
  // happened; the second `DropItem` line overwrote the first.
  assert.deepEqual(actor.properties.DropItem, [['GoldWandAmmo', 84, 3], ['ArtiEgg', 51, 0]]);
  assert.deepEqual(actor.properties.DamageFactor, [['Fire', 1.5], ['Ice', 0.5]]);

  const records = importActors({ sources: [{ text: source, name: 'test.zs', language: 'zscript' }] });
  const mummy = records.actors.find(entry => entry.name === 'Mummy');
  assert.deepEqual(mummy.drops, [{ item: 'GoldWandAmmo', chance: 84, amount: 3 },
    { item: 'ArtiEgg', chance: 51, amount: 0 }], 'both items are in the table with real chances');
  assert.equal(mummy.damageFactors.fire, 1.5);
  assert.equal(mummy.damageFactors.ice, 0.5, 'and every damage factor survived');
});

test('DECORATE keeps two DropItem lines as well, and its commas are already gone', () => {
  const source = ['actor Mummy 3001', '{', '  Health 400', '  DropItem "GoldWandAmmo", 84, 3',
    '  DropItem "ArtiEgg", 51, 0', '  States', '  {', '  Spawn:', '    TROO A 1', '    Loop', '  }', '}'].join('\n');
  const records = importActors({ sources: [{ text: source, name: 'DECORATE', language: 'decorate' }] });
  const mummy = records.actors.find(entry => entry.name === 'Mummy');
  assert.deepEqual(mummy.drops, [{ item: 'GoldWandAmmo', chance: 84, amount: 3 },
    { item: 'ArtiEgg', chance: 51, amount: 0 }]);
});

test('a translated prop explodes with the numbers its class authored', () => {
  const actor = (name, args) => ({ id: `actor_${name}`, name, flags: { SHOOTABLE: true },
    states: { frames: [frame([], 'Spawn'), frame([], 'Death'), frame([action('A_Explode', args)], 'Death'),
      { kind: 'stop', label: 'Death' }], labels: { Spawn: 0, Death: 1 } } });
  const events = propScriptRules({ actors: [actor('Barrel', []), actor('DegninOre', [192, 192])] },
    { sheetId: 'sheet' }).events;
  const blast = name => events.find(event => event.name === `${name}: explodes`).actions.at(-1);
  assert.deepEqual({ damage: blast('Barrel').damage, radius: blast('Barrel').radius }, { damage: 128, radius: 128 },
    'no arguments means A_Explode\'s own defaults');
  assert.deepEqual({ damage: blast('DegninOre').damage, radius: blast('DegninOre').radius }, { damage: 192, radius: 192 },
    'and the authored arguments are read instead of a hardcoded barrel');
});

test('a Quake texdef is measured in Quake\'s texture frame, not the editor\'s brush frame', () => {
  const uv = (basis, point) => [
    basis.u[0] * point[0] + basis.u[1] * point[1] + basis.u[2] * point[2] + basis.u[3],
    basis.v[0] * point[0] + basis.v[1] * point[1] + basis.v[2] * point[2] + basis.v[3]];
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
  // A floor: `s` along +X, `t` along -Y (WinQuake's `baseaxis` row for +Z).
  const floor = quakeTexdefBasis([0, 0, 0, 1, 1], [0, 0, 1]);
  const [s, t] = uv(floor, [32, 32, 0]);
  close(s, 0.5); close(t, -0.5);
  // A wall facing +X: `s` along +Y, `t` along -Z.
  const wall = quakeTexdefBasis([0, 0, 0, 1, 1], [1, 0, 0]);
  close(uv(wall, [0, 32, -16])[0], 0.5);
  close(uv(wall, [0, 32, -16])[1], 0.25);
  // Shifts are texels, scales divide, and a rotation turns the axis pair.
  close(uv(quakeTexdefBasis([16, -8, 0, 1, 1], [0, 0, 1]), [0, 0, 0])[0], 0.25);
  close(uv(quakeTexdefBasis([0, 0, 90, 1, 1], [0, 0, 1]), [64, 0, 0])[1], 1);
  close(uv(quakeTexdefBasis([0, 0, 0, 2, 4], [0, 0, 1]), [64, 64, 0])[0], 0.5);
});

test('a Valve 220 face draws from its bracket axes instead of the lossy trailing numbers', () => {
  const text = ['{', '"classname" "worldspawn"', '{',
    '( 0 0 0 ) ( 64 0 0 ) ( 64 64 0 ) floor1 [ 0.7071 0.7071 0 0 ] [ -0.7071 0.7071 0 0 ] 0 1 1',
    '( 0 0 0 ) ( 0 0 64 ) ( 0 64 0 ) wall1 [ 0.7071 0.7071 0 0 ] [ -0.7071 0.7071 0 0 ] 0 1 1',
    '}', '}'].join('\n');
  const parsed = parseIdTechMap(text);
  const face = parsed.entities[0].brushes[0].faces[0];
  assert.deepEqual(face.axes.u, [0.7071, 0.7071, 0, 0], 'the axes are still reported as written');
  assert.equal(parsed.format, 'valve');
  // The basis is the same projection in repeats per unit, which is what actually draws.
  assert.ok(Math.abs(face.uvBasis.u[0] - 0.7071 / 64) < 1e-9);
  assert.ok(Math.abs(face.uvBasis.v[0] + 0.7071 / 64) < 1e-9);
});

test('a Quake 3 light entity\'s colour is a colour, not a brightness of one', () => {
  const content = (text) => idTechContent(parseIdTechMap(text));
  const light = properties => ['{', '"classname" "light"', '"origin" "0 0 64"', properties, '}'].join('\n');
  const quake3 = content(light('"light" "1 0.5 0"')).entities.find(entity => entity.type === 'light');
  assert.deepEqual({ color: quake3.light.color, intensity: quake3.light.intensity }, { color: '#ff8000', intensity: 1 });
  const quake2 = content(light('"light" "300"\n"_color" "1 0.5 0"')).entities.find(entity => entity.type === 'light');
  assert.deepEqual({ color: quake2.light.color, intensity: quake2.light.intensity }, { color: '#ff8000', intensity: 1 });
});

test('a sky layer\'s drift is part of the rebuild signature, or the control does nothing', () => {
  const sky = normalizeSkybox({ layers: [{ id: 'a', assetId: 'sky_a', spin: { azimuth: 0, elevation: 0 } }] });
  const drifted = normalizeSkybox({ layers: [{ id: 'a', assetId: 'sky_a', spin: { azimuth: 2, elevation: 0 } }] });
  assert.notEqual(skyboxSignature(sky), skyboxSignature(drifted),
    'the drift is baked into the shader graph as a constant, so changing it is a rebuild');
});

test('the reserved game-view band is the status bar\'s drawn height in integer mode', () => {
  const hud = { width: 320, height: 200, reserveBottom: 32, elements: [] };
  for (const [width, height] of [[1366, 768], [1600, 900], [1920, 1080]]) {
    const integer = { ...hud, scaleMode: 'integer' };
    const view = gameView(integer, { viewSize: 10 }, width, height);
    const viewport = hudViewport(integer, width, height);
    // The bar is drawn at the HUD's own (floored) scale, so the band must use the same number.
    assert.equal(view.inset, Math.round(32 * viewport.sy), `${width}x${height}`);
    assert.equal(Math.floor(32 * viewport.sy), viewport.sy * 32, 'and the bar height is a whole number of pixels');
  }
});

test('a single-map project keeps the full undo history in its scene editor', () => {
  const project = createProject();
  assert.equal(project.game, undefined);
  // `editScene` asks for a deep-game snapshot; with no game there is nothing deep to copy, so the
  // six-step campaign cap must not apply.
  assert.ok(undoDepthFor(project) > 6);
  validateProject(project);
});
