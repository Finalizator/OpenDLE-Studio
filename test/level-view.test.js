import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { LEVEL_VIEW_SIZE, applyLevelView, levelView } from '../shared/level-view.js';

/**
 * A 2D level is the same map through an orthogonal camera that follows the player: top-down (the
 * manual's default layout) or side-on. The camera is an ordinary camera object with an ordinary
 * start rule, so everything written for cameras keeps working.
 */

const tick = project => {
  validateProject(project);
  const state = createRuntime(project);
  for (let step = 0; step < 3; step++) stepRuntime(project, state, 1 / 60, new Set());
  return state;
};

test('a project plays in first person until it chooses otherwise', () => {
  assert.deepEqual(levelView(createProject()), { mode: 'firstPerson', size: LEVEL_VIEW_SIZE.value });
});

test('a top-down view is an orthogonal camera above the level that the level switches to', () => {
  const project = createProject();
  const camera = applyLevelView(project, 'top');
  assert.equal(camera.cameraProjection, 'orthogonal');
  assert.equal(camera.cameraPitch, -89, 'looking straight down as steeply as a camera may');
  assert.ok(camera.z > 1000, 'and it sits above the level');
  const state = tick(project);
  assert.equal(state.viewCamera, camera.id, 'the start rule switched the view');
  assert.equal(state.entities.find(entity => entity.id === camera.id).cameraFollow, '$player');
  assert.deepEqual(levelView(project), { mode: 'top', size: LEVEL_VIEW_SIZE.value });
});

test('a side-on view sits at eye height and looks along the map', () => {
  const project = createProject();
  const camera = applyLevelView(project, 'side');
  assert.equal(camera.cameraPitch, 0);
  assert.equal(camera.z, 96);
  assert.equal(tick(project).viewCamera, camera.id);
});

test('choosing first person again removes the preset camera and its rule', () => {
  const project = createProject();
  applyLevelView(project, 'top');
  const entities = project.map.entities.length, events = project.events.length;
  assert.equal(applyLevelView(project, 'firstPerson'), null);
  assert.equal(project.map.entities.length, entities - 1);
  assert.equal(project.events.length, events - 1);
  assert.ok(!tick(project).viewCamera, 'the player looks through their own eyes again');
});

test('the orthographic window is clamped, and an unknown view is refused', () => {
  const project = createProject();
  assert.equal(applyLevelView(project, 'top', { size: 10 }).cameraSize, LEVEL_VIEW_SIZE.min);
  assert.equal(applyLevelView(project, 'top', { size: 99999 }).cameraSize, LEVEL_VIEW_SIZE.max);
  assert.throws(() => applyLevelView(project, 'isometric'), /Unknown level view/);
});
