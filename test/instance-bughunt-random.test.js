// Regressions from a random bug hunt. Each test names the defect it pins down.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { contactObjects, contactWaterDrops } from '../shared/reference-water-contact.js';
import { capsLockState } from '../shared/caps-lock.js';
import { isAutomationSearch } from '../shared/automation-mode.js';
import { parseDecorate, resolveActorInheritance, compileActorStates } from '../shared/decorate.js';
import { compileAcsSource } from '../shared/acs-source.js';
import { parseLanguage, resolveString as resolveLanguageString } from '../shared/language.js';
import { gameSettings, GAME_SETTINGS_VERSION, migrateGameSettings } from '../shared/game-settings.js';
import { gameModuleClosure } from '../server/game-build.js';
import * as THREE from 'three/webgpu';
import { MODEL_TEXTURE_LIMITS, MODEL_TEXTURE_MIN_SCALE, fitScaleForBudget, fitScaleForShare, fittedTextureSize,
  modelTexturePixels, reportedDeviceMemoryGB, textureBudgetPixels } from '../shared/model-texture-budget.js';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
import { idleWaterDrops } from '../shared/reference-water-idle.js';

function project() {
  const value = createProject();
  value.events = [];
  return value;
}

const frame = { center: [0, 0, 0], tangentU: [1, 0, 0], normal: [0, 1, 0], tangentV: [0, 0, 1], extent: [100, 100] };

test('two objects without ids raise their own waves instead of sharing one', () => {
  const objects = [{ position: [0, 0, 0], velocity: [0, 0, 0] }, { position: [10, 0, 0], velocity: [0, 0, 0] }];
  const first = contactWaterDrops({ objects, frame, time: 0 });
  assert.equal(first.drops.length, 2);
  assert.equal(new Set(first.drops.map(drop => drop.u)).size, 2);
});

test('an object sitting exactly on the surface still splashes when it goes under', () => {
  const at = contactWaterDrops({ frame, time: 0, objects: [{ id: 'body', position: [0, 0, 0], velocity: [0, -4, 0] }] });
  const under = contactWaterDrops({ frame, time: 0.01, previous: at.contacts,
    objects: [{ id: 'body', position: [0, -1, 0], velocity: [0, -4, 0] }] });
  assert.equal(under.drops.length, 1);
});

test('CapsLock is a latch that can always be turned off again', () => {
  const key = (type, extra = {}) => ({ type, code: 'CapsLock', repeat: false, ...extra });
  // The light comes on with one press and goes off with the next, whatever a browser reports about
  // its own modifier state during the press.
  const on = capsLockState(false, key('keydown', { getModifierState: () => false }));
  assert.equal(on, true);
  assert.equal(capsLockState(on, key('keyup', { getModifierState: () => true })), true);
  const off = capsLockState(true, key('keydown', { getModifierState: () => true }));
  assert.equal(off, false, 'the press that turns the light off must clear the latch');
  // Held keys repeat; only one press is one toggle.
  assert.equal(capsLockState(false, key('keydown', { repeat: true })), false);
  // Another key carries the real light state, which corrects a press the window never saw.
  assert.equal(capsLockState(false, { type: 'keydown', code: 'KeyW', getModifierState: () => true }), true);
  assert.equal(capsLockState(true, { type: 'keydown', code: 'KeyW', getModifierState: () => false }), false);
  // No reading at all leaves the latch alone.
  assert.equal(capsLockState(true, { type: 'keydown', code: 'KeyW' }), true);
});

test('a runtime whose settings never named alwaysRun walks', () => {
  const value = project();
  const perTic = (settings) => {
    const state = createRuntime(value, { settings });
    delete state.settings.alwaysRun;
    if (settings.alwaysRun !== undefined) state.settings.alwaysRun = settings.alwaysRun;
    for (let frame = 0; frame < 40; frame++) stepRuntime(value, state, 1 / 35, new Set(['KeyW']));
    const before = state.player.x;
    stepRuntime(value, state, 1 / 35, new Set(['KeyW']));
    return state.player.x - before;
  };
  const walked = perTic({}), ran = perTic({ alwaysRun: true });
  assert.ok(ran > walked * 1.7, `a missing setting must walk, not run: ${ran.toFixed(1)} vs ${walked.toFixed(1)}`);
});

test('a stored always-run from the old default is dropped, an explicit new one kept', () => {
  const stale = migrateGameSettings({ alwaysRun: true, volume: .4 });
  assert.equal('alwaysRun' in stale, false);
  assert.equal(stale.volume, .4);
  assert.equal(gameSettings(stale).alwaysRun, false);
  const kept = migrateGameSettings({ version: GAME_SETTINGS_VERSION, alwaysRun: true });
  assert.equal(gameSettings(kept).alwaysRun, true);
  assert.equal(gameSettings({ version: GAME_SETTINGS_VERSION }).alwaysRun, false);
  assert.equal(migrateGameSettings(null).version, undefined, 'nothing stored needs no migration');
  assert.equal(gameSettings(migrateGameSettings(null)).alwaysRun, false);
});

test('the exported game ships the pictures its page shows', () => {
  const files = gameModuleClosure(root).map(file => file.path);
  assert.ok(files.includes('splash.webp'), 'the loading splash must be in the build');
  assert.ok(files.includes('index.html'));
});

test('a physics body ripples where its entity is, not 64 times closer', () => {
  const state = {
    player: { id: 'player', x: 10, y: 20, z: 30 },
    momentum: { x: 1, y: 2, z: 0 },
    entities: [
      { id: 'player', type: 'player', x: 10, y: 20, z: 30 },
      { id: 'crate', type: 'prop', x: 640, y: 320, z: 48 },
    ],
    physics: { bodies: new Map([
      ['player', { isDynamic: () => true, translation: () => ({ x: 10 / 64, y: 30 / 64, z: 20 / 64 }), linvel: () => ({ x: 1, y: 0, z: 0 }) }],
      ['crate', { isDynamic: () => true, translation: () => ({ x: 10, y: .75, z: 5 }), linvel: () => ({ x: 2, y: 0, z: -.5 }) }],
      ['wall', { isDynamic: () => false, isKinematic: () => false, translation: () => ({ x: 0, y: 0, z: 0 }), linvel: () => ({ x: 0, y: 0, z: 0 }) }],
      ['ghost', { isDynamic: () => false, isKinematic: () => true, translation: () => ({ x: 0, y: 0, z: 0 }), linvel: () => ({ x: 0, y: 0, z: 0 }) }],
    ]) },
  };
  const objects = contactObjects(state);
  const crate = objects.find(object => object.id === 'crate');
  assert.deepEqual(crate.position, [640, 48, 320], 'the entity position, in map units');
  assert.deepEqual(crate.velocity, [128, -32, 0], 'body velocity scaled back into map units');
  assert.equal(objects.filter(object => object.id === 'player').length, 1, 'the player is not counted twice');
  assert.equal(objects.some(object => object.id === 'wall'), false, 'a fixed body cannot move');
  assert.equal(objects.some(object => object.id === 'ghost'), false, 'a body with no entity has no place');
});

test('an automation page is recognised from its query string', () => {
  assert.equal(isAutomationSearch('?automation=1'), true);
  assert.equal(isAutomationSearch('?automation=1&x=2'), true);
  assert.equal(isAutomationSearch('?automation=0'), false);
  assert.equal(isAutomationSearch(''), false);
  assert.equal(isAutomationSearch(undefined), false);
});

test('a DECORATE state block written on one line keeps every statement', () => {
  const inline = 'actor A 1 { States { Spawn: TROO A 2 A_Look Goto See See: TROO B 1 A_Chase Loop } }';
  const canonical = `actor A 1
{
  States
  {
  Spawn:
    TROO A 2 A_Look
    Goto See
  See:
    TROO B 1 A_Chase
    Loop
  }
}`;
  const frames = text => {
    const resolved = resolveActorInheritance(parseDecorate(text).actors);
    return compileActorStates(resolved.actors.get('A')).frames
      .map(frame => frame.kind === 'frame' ? `F${frame.letter}` : `${frame.kind}>${frame.target ?? ''}`);
  };
  const expected = ['FA', 'goto>See', 'FB', 'loop>'];
  assert.deepEqual(frames(inline), expected, 'one line, same statements');
  assert.deepEqual(frames(canonical), expected, 'and the layout everyone writes');
});

test('ACS accepts the C-style empty parameter list and refuses void as a parameter', () => {
  // `SCRIPT 01 (void)` is how an argument-less script is written in every ACS library that ports C
  // code; it used to be read as a parameter called ... nothing, and the whole file was refused.
  const compiled = compileAcsSource('function int Twice(int a) { return a * 2; }\nscript 1 (void) { }');
  assert.equal(compiled.scripts.length, 1);
  assert.equal(compiled.functions.length, 1);
  assert.equal(compiled.scripts[0].argCount, 0);
  assert.equal(compiled.functions[0].argCount, 1);
  assert.throws(() => compileAcsSource('script 1 (void x) { }'), /void cannot be a parameter type/);
});

test('a language entry that names another entry is followed, and a loop stops', () => {
  const strings = parseLanguage('[enu default]\nA = $B;\nB = hello;\nC = $A;\nD = $D;');
  const resolveString = resolveLanguageString;
  assert.equal(resolveString(strings, '$A'), 'hello', 'one hop');
  assert.equal(resolveString(strings, '$C'), 'hello', 'two hops');
  assert.equal(resolveString(strings, '$D'), '$D', 'a cycle stops instead of spinning');
  assert.equal(resolveString(strings, '$NOPE'), 'NOPE', 'an unknown key still reads as its own text');
});

test('an actor declared on one line does not swallow the actor after it', () => {
  // The body's closing brace was taken to be the first `}` on the line, which in
  // `{ States { ... } }` is the states block's own: the actor was closed early and the next
  // declaration was read as the rest of this body, so its doomed number never registered.
  const parsed = parseDecorate('actor A 1 { States { Spawn: TROO A 2 A_Look Loop } }\nactor B 2 { Health 20 }');
  assert.deepEqual(parsed.actors.map(actor => `${actor.name}@${actor.doomedNum}`), ['A@1', 'B@2']);
  const resolved = resolveActorInheritance(parsed.actors);
  assert.equal(compileActorStates(resolved.actors.get('A')).frames.length, 2);
  assert.equal(resolved.actors.get('B').properties.Health, 20);
});

test('the preview texture budget counts the model, not the level around it', () => {
  // A level's own walls, flats and sprites were counted as model textures, so importing an ordinary
  // model failed once a big map was open: "4096x4096 per model texture, 32 million decoded pixels
  // total" named a limit the user could not have crossed with the model they imported.
  const texture = (width, height) => {
    const value = new THREE.Texture();
    value.image = { width, height };
    return value;
  };
  const model = new THREE.Scene();
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  mesh.material.map = texture(1024, 1024);
  model.add(mesh);
  const accounting = modelTexturePixels(model, { seen: new Set(), pixels: 0 });
  assert.equal(accounting.pixels, 1024 * 1024, 'only the model texture is counted');

  // The same model twice does not pay twice for the image it shares.
  const again = modelTexturePixels(model, accounting);
  assert.equal(again.pixels, 1024 * 1024);
  const weakAccounting = modelTexturePixels(model, { seen: new WeakSet(), pixels: 0 });
  assert.equal(modelTexturePixels(model, weakAccounting).pixels, 1024 * 1024);

  // A texture past the per-image limit is fitted to it before it is drawn, never stretched.
  assert.deepEqual(fittedTextureSize(16384, 16384), { width: 8192, height: 8192, scaled: true });
  assert.deepEqual(fittedTextureSize(16384, 4096), { width: 8192, height: 2048, scaled: true });
  assert.deepEqual(fittedTextureSize(2048, 1024), { width: 2048, height: 1024, scaled: false });
  assert.equal(fittedTextureSize(0, 10), null);

  // The level total is a target for how large a model is drawn, not a refusal: a model over it is
  // scaled down to the room that is left, and a model that fits is left alone.
  assert.equal(fitScaleForBudget(1024 * 1024, textureBudgetPixels(8)), 1, 'a model inside the budget keeps its size');
  const half = fitScaleForBudget(2 * 1024 * 1024, 1024 * 1024);
  assert.ok(Math.abs(half - Math.SQRT1_2) < 1e-9, `half the pixels is ${half} of the width`);
  assert.equal(fitScaleForBudget(0, 0), 1);
  assert.ok(fitScaleForBudget(1024 * 1024, 0) > 0, 'a full budget still draws the model, only smaller');
  // Two models sharing the same picture pay for it once, however many models are measured.
  let total = { seen: new Set(), pixels: 0 };
  for (let index = 0; index < 40; index++) total = modelTexturePixels(model, total);
  assert.equal(total.pixels, 1024 * 1024, 'a shared image is never counted twice');
});

// A level with three large models used to starve the last two: 64 megapixels was a fixed number
// for every machine, the first model spent it, and the rest were drawn at 0% — and the editor died
// anyway. The budget is the machine's now, and every model is reserved a share of it.
test('the model texture budget follows the machine, and every model is reserved a share', () => {
  assert.equal(textureBudgetPixels(8), 8 * MODEL_TEXTURE_LIMITS.pixelsPerDeviceGB);
  assert.equal(textureBudgetPixels(4), 4 * MODEL_TEXTURE_LIMITS.pixelsPerDeviceGB);
  assert.equal(textureBudgetPixels(0), 8 * MODEL_TEXTURE_LIMITS.pixelsPerDeviceGB,
    'an unreadable value means a capable machine, not a refusal');
  assert.equal(reportedDeviceMemoryGB({ deviceMemory: 8 }), 8);
  assert.equal(reportedDeviceMemoryGB({}), 8, 'a browser that does not say is treated as a capable one');
  assert.equal(reportedDeviceMemoryGB(null), 8);

  // Three models, a budget that holds one and a half: each is reserved a third, so the first does
  // not take everything and leave the others at nothing.
  const budget = 96 * 1024 * 1024, share = budget / 3;
  const first = fitScaleForShare(314 * 1024 * 1024, { remaining: budget, reserved: share * 2 });
  assert.ok(first > MODEL_TEXTURE_MIN_SCALE, `the first model is drawn at ${Math.round(first * 100)}%`);
  assert.ok(314 * first * first <= share * 1.01, 'the first model stays inside its own share');
  const last = fitScaleForShare(21 * 1024 * 1024, { remaining: budget, reserved: 0 });
  assert.equal(last, 1, 'a model that fits its share is not touched');
  // Never mush: a level ten times over its budget is drawn small and reported, not shrunk to nothing.
  assert.equal(fitScaleForShare(1000 * budget, { remaining: budget / 10 }), MODEL_TEXTURE_MIN_SCALE);
  assert.equal(fitScaleForShare(0, { remaining: 0 }), 1);
});
