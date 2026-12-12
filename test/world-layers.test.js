import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { LAYER_DEFAULTS, createWorldLayer, layerTransform, setWorldLayer, transformFor, worldLayers } from '../shared/world-tools.js';

/**
 * Construct's layer stack, in this engine's terms: a layer has a parallax pair, a depth and an
 * opacity, and a UI layer is laid over the 3D view. The arithmetic lives in `layerTransform` so the
 * renderer, the editor and these tests read the same numbers.
 */

test('a layer at its defaults changes nothing', () => {
  assert.deepEqual(layerTransform({}, { x: 500, y: -200 }), { dx: 0, dy: 0, dz: 0, opacity: 1, onTop: false });
  assert.equal(LAYER_DEFAULTS.parallaxX, 1);
});

test('parallax 0 keeps a member still while the camera moves, 1 carries it', () => {
  const still = layerTransform({ parallaxX: 0, parallaxY: 0 }, { x: 500, y: -200 });
  assert.equal(still.dx, -500, 'the member is offset by exactly the camera travel');
  assert.equal(still.dy, 200);
  const carried = layerTransform({ parallaxX: 1, parallaxY: 1 }, { x: 500, y: -200 });
  assert.equal(carried.dx, 0);
  const half = layerTransform({ parallaxX: 0.5, parallaxY: 0.5 }, { x: 500, y: -200 });
  assert.equal(half.dx, -250, 'halfway is half the travel, which is the depth cue');
  assert.equal(half.dy, 100);
});

test('elevation lifts a member without touching its parallax', () => {
  const lifted = layerTransform({ parallaxX: 0.25, elevation: 64 }, { x: 400, y: 0 });
  assert.equal(lifted.dz, 64);
  assert.equal(lifted.dx, -300);
});

test('a UI layer sits with the camera, in front of the world', () => {
  const ui = layerTransform({ ui: true, elevation: -8 }, { x: 100, y: 50, z: 2048 });
  assert.equal(ui.dx, 100, 'the member is placed relative to the camera, not the level');
  assert.equal(ui.dy, 50);
  assert.equal(ui.dz, 2040, 'and its elevation decides how far in front of the camera it sits');
  assert.equal(ui.onTop, true);
});

test('values are clamped rather than trusted', () => {
  const wild = layerTransform({ parallaxX: 9, parallaxY: -3, elevation: 1e9, opacity: 4 }, { x: 100, y: 100 });
  assert.equal(wild.dx, -(1 - 4) * 100, 'a parallax above 1 is clamped to the 0-4 range');
  assert.equal(wild.dy, -(1 - 0) * 100, 'and below 0 to 0');
  assert.equal(wild.dz, 32768);
  assert.equal(wild.opacity, 1);
});

test('a project transform answers only for layers that asked for one', () => {
  const project = createProject();
  project.map.entities[0].worldLayerId = 'default';
  // A default layer costs nothing in the render path.
  assert.equal(transformFor(project, project.map.entities[0], { x: 10, y: 10 }), null);
  const layer = createWorldLayer(project, 'Background');
  setWorldLayer(project, layer.id, { parallaxX: 0.25, parallaxY: 0.25, elevation: -16, opacity: 0.6 });
  project.map.entities[0].worldLayerId = layer.id;
  const transform = transformFor(project, project.map.entities[0], { x: 200, y: 100 });
  assert.deepEqual(transform, { dx: -150, dy: -75, dz: -16, opacity: 0.6, onTop: false });
});

test('layer settings are stored clamped and validated', () => {
  const project = createProject();
  const layer = createWorldLayer(project, 'Sky');
  setWorldLayer(project, layer.id, { parallaxX: 0, parallaxY: 2, elevation: -32, opacity: 0.5, ui: true });
  const stored = worldLayers(project).find(entry => entry.id === layer.id);
  assert.deepEqual([stored.parallaxX, stored.parallaxY, stored.elevation, stored.opacity, stored.ui], [0, 2, -32, 0.5, true]);
  validateProject(project);
  stored.parallaxX = 12;
  assert.throws(() => validateProject(project), /parallax/);
  stored.parallaxX = 1;
  stored.opacity = 3;
  assert.throws(() => validateProject(project), /opacity/);
});

test('a constant variable is readable but never assigned', async () => {
  const { installEngineScripts } = await import('../shared/engine-script.js');
  const project = installEngineScripts(createProject(), { includeHUD: false });
  project.events = [];
  project.variables.limit = 10;
  project.constants = ['limit'];
  project.events.push({ id: 'ev_write', enabled: true, once: false, condition: { type: 'always' }, conditions: [],
    actions: [{ type: 'addVariable', variable: 'limit', value: 1 }] });
  assert.throws(() => validateProject(project), /constant/);
  // Reading and comparing it is fine, which is what a constant is for.
  project.events[0].actions = [{ type: 'setVariable', variable: 'score', value: { expr: 'global("limit") + 1' } }];
  validateProject(project);
  // A constant whose variable was deleted is dropped rather than making the document unopenable.
  project.constants = ['gone'];
  validateProject(project);
  assert.deepEqual(project.constants, []);
});
