// Regressions from a random bug hunt. Each test names the defect it pins down.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { contactWaterDrops } from '../shared/reference-water-contact.js';
import { capsLockState } from '../shared/caps-lock.js';
import { gameSettings, GAME_SETTINGS_VERSION, migrateGameSettings } from '../shared/game-settings.js';
import { gameModuleClosure } from '../server/game-build.js';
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
