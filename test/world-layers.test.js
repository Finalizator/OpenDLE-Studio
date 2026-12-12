import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { LAYER_DEFAULTS, createWorldLayer, layerTransform, setWorldLayer, transformFor, worldLayers } from '../shared/world-tools.js';
import { evaluateExpression, expressionContext, validateExpression } from '../shared/expressions.js';

/**
 * Construct's layer stack, in this engine's terms: a layer has a parallax pair, a depth and an
 * opacity, and a UI layer is laid over the 3D view. The arithmetic lives in `layerTransform` so the
 * renderer, the editor and these tests read the same numbers.
 */

test('a layer at its defaults changes nothing', () => {
  assert.deepEqual(layerTransform({}, { x: 500, y: -200 }),
    { dx: 0, dy: 0, dz: 0, opacity: 1, onTop: false, scale: 1, blend: 'normal' });
  assert.equal(LAYER_DEFAULTS.parallaxX, 1);
});

test('parallax 0 keeps a member still while the camera moves, 1 carries it', () => {
  const still = layerTransform({ parallaxX: 0, parallaxY: 0 }, { x: 500, y: -200 });
  assert.equal(still.dx, 500, 'the member carries the whole of the camera travel, so it stays in view');
  assert.equal(still.dy, -200);
  const carried = layerTransform({ parallaxX: 1, parallaxY: 1 }, { x: 500, y: -200 });
  assert.equal(carried.dx, 0);
  const half = layerTransform({ parallaxX: 0.5, parallaxY: 0.5 }, { x: 500, y: -200 });
  assert.equal(half.dx, 250, 'halfway is half the travel: it appears to move half as fast');
  assert.equal(half.dy, -100);
});

test('elevation lifts a member without touching its parallax', () => {
  const lifted = layerTransform({ parallaxX: 0.25, elevation: 64 }, { x: 400, y: 0 });
  assert.equal(lifted.dz, 64);
  assert.equal(lifted.dx, 300);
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
  assert.equal(wild.dx, (1 - 4) * 100, 'a parallax above 1 is clamped to the 0-4 range');
  assert.equal(wild.dy, (1 - 0) * 100, 'and below 0 to 0');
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
  assert.deepEqual(transform, { dx: 150, dy: 75, dz: -16, opacity: 0.6, onTop: false, scale: 1, blend: 'normal' });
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

test('a layer can be zoomed and blended, and the zoom moves its members apart', () => {
  const zoomed = layerTransform({ scale: 2, blend: 'add' }, { x: 0, y: 0 }, { x: 30, y: 10 });
  assert.equal(zoomed.scale, 2);
  assert.equal(zoomed.dx, 30, 'a member at x=30 sits twice as far out');
  assert.equal(zoomed.dy, 10);
  assert.equal(zoomed.blend, 'add');
});

test('the layer panel settings survive a round trip and an unknown blend is refused', () => {
  const project = createProject();
  const layer = createWorldLayer(project, 'Glow');
  setWorldLayer(project, layer.id, { scale: 1.5, blend: 'screen', scrollX: 32, scrollY: -8 });
  validateProject(project);
  const stored = worldLayers(project).find(entry => entry.id === layer.id);
  assert.deepEqual([stored.scale, stored.blend, stored.scrollX, stored.scrollY], [1.5, 'screen', 32, -8]);
  stored.blend = 'glow';
  assert.throws(() => validateProject(project), /blend mode/);
});

test('layer expressions read a layer by id or name, and refuse an unknown one', () => {
  const project = createProject();
  worldLayers(project).push({ id: 'back', name: 'Backdrop', parallaxX: .25, parallaxY: .5,
    opacity: .5, scale: 2, scrollX: 40, scrollY: 8, elevation: 16, visible: true });
  const context = expressionContext(project, {});
  assert.equal(evaluateExpression({ expr: 'layerparallaxx("backdrop")' }, context), .25);
  assert.equal(evaluateExpression({ expr: 'layerparallaxy("Backdrop")' }, context), .5, 'by name, case-insensitively');
  assert.equal(evaluateExpression({ expr: 'layeropacity("back") + layerscale("back")' }, context), 2.5);
  assert.equal(evaluateExpression({ expr: 'layerscrollx("back") + layerelevation("back")' }, context), 56);
  // The default layer is always there, and an unnamed read means it.
  assert.equal(evaluateExpression({ expr: 'layerparallaxx("default")' }, context), 1);
  assert.throws(() => validateExpression({ expr: 'layerscale("nowhere")' }, context), /unknown layer/i);
});
