import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  newScene, addSceneObject, removeSceneObjects, duplicateSceneObject, reparentSceneObject,
  moveSceneObject, placeSceneObject, renameSceneObject, sceneChildren, sceneDepths, sceneSubtree, sceneDescendants,
  instantiateScene, captureScene, MAX_SCENE_ENTITIES, MAX_SCENE_EVENTS,
  sceneAssetUse, setSceneObjectAsset, addSceneObjectFromAsset, addSceneObjectFromEntity, nestScene, sceneArtwork,
} from '../shared/scenes.js';
import { createProject, validateProject } from '../shared/project.js';
import { validateEventStructure } from '../shared/events.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { emitSignal } from '../shared/signals.js';

/** A scene with two roots and a two level group under the second root. */
function groupedScene() {
  const scene = newScene('Props');
  const crate = addSceneObject(scene, { type: 'decoration', name: 'Crate', x: -64, y: 0 });
  const lamp = addSceneObject(scene, { type: 'light', name: 'Lamp', x: 64, y: 0 });
  const imp = addSceneObject(scene, { type: 'enemy', name: 'Imp', x: 96, y: 64, parentId: lamp.id });
  const spark = addSceneObject(scene, { type: 'light', name: 'Spark', x: 32, y: 32, parentId: imp.id });
  return { scene, crate, lamp, imp, spark };
}

test('instancing, duplicating, nesting and capturing preserve complete event branches with local parent ids', () => {
  const { scene, imp } = groupedScene();
  const rule = (id, extra = {}) => ({ id, ownerId: imp.id, enabled: true, once: false,
    condition: { type: 'always' }, actions: [], ...extra });
  scene.events = [rule('root'), rule('child', { parentId: 'root' }), rule('grandchild', { parentId: 'child' })];
  const check = events => validateEventStructure({ events }, (ok, message) => assert.ok(ok, message));
  const placed = instantiateScene(scene, { prefix: 'placed' });
  check(placed.events);
  assert.equal(placed.events[1].parentId, placed.events[0].id);
  const copy = duplicateSceneObject(scene, imp.id);
  const copied = scene.events.filter(event => event.ownerId === copy.root);
  check(copied);
  assert.equal(copied[1].parentId, copied[0].id);
  const target = newScene('Target');
  nestScene(target, scene);
  check(target.events);
  const project = createProject();
  project.map.entities.push(...placed.entities);
  project.events = placed.events;
  assert.equal(captureScene(project, [placed.entities.find(entity => entity.name === 'Imp').id]).events.length, 3);
});

test('copying a scripted node refuses overflowing event capacity without mutating the scene', () => {
  const { scene, imp } = groupedScene();
  scene.events = Array.from({ length: MAX_SCENE_EVENTS }, (_, i) => ({ id: `rule${i}`, ownerId: imp.id }));
  const before = structuredClone(scene);
  assert.throws(() => duplicateSceneObject(scene, imp.id), /at most 256 events/);
  assert.deepEqual(scene, before);
  const source = newScene('Source');
  const node = addSceneObject(source, { name: 'Scripted' });
  source.events = [{ id: 'one', ownerId: node.id }];
  assert.throws(() => nestScene(scene, source), /at most 256 events/);
  assert.deepEqual(scene, before);
});

test('long copied event ids remain distinct and never remap an object id as an event id', () => {
  const scene = newScene('Long ids');
  const node = addSceneObject(scene, { id: 'root', name: 'Root' });
  const common = 'a'.repeat(115);
  scene.events = [{ id: 'root', ownerId: node.id },
    { id: `${common}x`, ownerId: node.id, parentId: 'root' },
    { id: `${common}y`, ownerId: node.id, parentId: `${common}x` }];
  const placed = instantiateScene(scene, { prefix: 'instance' });
  assert.notEqual(placed.events[0].id, placed.events[1].id);
  assert.ok(placed.events.every(event => event.id.length <= 120));
  assert.equal(placed.events[1].parentId, placed.events[0].id);
  assert.equal(placed.events[2].parentId, placed.events[1].id);
  assert.equal(placed.events[0].ownerId, placed.entities[0].id);
});

test('deep nesting and repeated duplication keep node and event ids unique and project-valid', () => {
  let source = newScene('Nested');
  const root = addSceneObject(source, { name: 'Root', id: 'n'.repeat(75), x: 0, y: 0 });
  addSceneObject(source, { name: 'Child', id: 'n'.repeat(74) + 'b', parentId: root.id });
  source.events = [{ id: 'r'.repeat(75), ownerId: root.id, enabled: true, once: false,
    condition: { type: 'always' }, actions: [] }];
  for (let depth = 0; depth < 5; depth++) {
    const target = newScene(`Layer ${depth}`);
    nestScene(target, source);
    const project = createProject();
    project.scenes = [target];
    validateProject(project);
    const first = duplicateSceneObject(target, target.entities[0].id);
    duplicateSceneObject(target, target.entities[0].id);
    assert.equal(new Set(target.entities.map(node => node.id)).size, target.entities.length);
    assert.ok(first.ids.every(id => id.length <= 80));
    validateProject(project);
    source = { ...target, entities: target.entities.slice(0, target.entities.length / 3),
      events: target.events.slice(0, target.events.length / 3) };
  }
  const placed = instantiateScene(source);
  const project = createProject();
  project.map.entities.push(...placed.entities); project.events.push(...placed.events);
  validateProject(project);
});

test('nested assemblies retain unowned signal connections, sheet phases and disabled groups', () => {
  const source = newScene('Signal assembly');
  const emitter = addSceneObject(source, { name: 'Emitter', signals: ['submitted'] });
  const receiver = addSceneObject(source, { name: 'Receiver', variables: { hits: 0 } });
  source.events = [{ id: 'on_submit', sheetId: 'source_sheet', groupId: 'source_group', enabled: true, once: false,
    condition: { type: 'onSignal', entityId: emitter.id, signal: 'submitted' }, actions: [
      { type: 'addObjectVariable', entityId: receiver.id, variable: 'hits', value: 1 },
    ] }];
  const outer = newScene('Outer');
  nestScene(outer, source);
  assert.equal(outer.events.length, 1, 'a scene-level signal connection is part of the assembly');
  const placed = instantiateScene(outer);
  const project = createProject();
  project.eventSheets = [{ id: 'source_sheet', name: 'Source logic', section: 'game', enabled: true, phase: 'beforePhysics' }];
  project.eventGroups = [{ id: 'source_group', name: 'Connection', sheetId: 'source_sheet', enabled: false }];
  project.events = placed.events; project.map.entities.push(...placed.entities);
  validateProject(project);
  assert.equal(placed.events[0].sheetId, 'source_sheet');
  assert.equal(placed.events[0].groupId, 'source_group');
  const state = createRuntime(project);
  emitSignal(state, placed.entities.find(node => node.name === 'Emitter').id, 'submitted');
  stepRuntime(project, state, .016, new Set());
  assert.equal(state.entities.find(node => node.name === 'Receiver').variables.hits, 0, 'copying never enables a disabled group');
  state.groups.set('source_group', true);
  emitSignal(state, placed.entities.find(node => node.name === 'Emitter').id, 'submitted');
  stepRuntime(project, state, .016, new Set());
  assert.equal(state.entities.find(node => node.name === 'Receiver').variables.hits, 1);
});

test('scene copying remaps reference fields without changing literal local data or command values', () => {
  const source = newScene('Literal data');
  const node = addSceneObject(source, { name: 'root', id: 'root', variables: { tag: 'root' } });
  source.events = [{ id: 'rule', ownerId: node.id, enabled: true, once: false,
    condition: { type: 'objectVariableCompare', entityId: '$self', variable: 'tag', operator: '=', value: 'root' },
    actions: [{ type: 'setObjectVariable', entityId: '$self', variable: 'tag', value: 'root' },
      { type: 'showMessage', message: 'root' }] }];
  const placed = instantiateScene(source, { prefix: 'copy' });
  assert.equal(placed.events[0].condition.value, 'root');
  assert.equal(placed.events[0].actions[0].value, 'root');
  assert.equal(placed.events[0].actions[1].message, 'root');
  assert.equal(placed.entities[0].variables.tag, 'root');
});

test('a new scene object starts empty with an origin and no nodes', () => {
  const scene = newScene('Doors');
  assert.equal(scene.name, 'Doors');
  assert.deepEqual(scene.entities, []);
  assert.deepEqual(scene.events, []);
  assert.deepEqual(scene.origin, { x: 0, y: 0 });
  assert.match(scene.id, /^scene_[0-9a-f]{16}$/);
});

test('the node tree groups objects by parent and keeps stored order', () => {
  const { scene, crate, lamp, imp, spark } = groupedScene();
  const children = sceneChildren(scene);
  assert.deepEqual(children.get('').map(entity => entity.name), ['Crate', 'Lamp']);
  assert.deepEqual(children.get(imp.id).map(entity => entity.name), ['Spark']);
  assert.deepEqual(sceneDepths(scene), new Map([[crate.id, 0], [lamp.id, 0], [imp.id, 1], [spark.id, 2]]));
  assert.deepEqual(sceneSubtree(scene, lamp.id).map(entity => entity.name), ['Lamp', 'Imp', 'Spark']);
  assert.deepEqual(sceneDescendants(scene, lamp.id).sort(), [imp.id, spark.id].sort());
  assert.deepEqual(sceneDescendants(scene, spark.id), []);
});

test('an object can be added under a parent and refuses an unknown one', () => {
  const { scene, lamp } = groupedScene();
  const added = addSceneObject(scene, { type: 'enemy', name: 'Imp 2', x: 8, y: 8, parentId: lamp.id });
  assert.equal(added.parentId, lamp.id);
  assert.equal(scene.entities.at(-1).id, added.id);
  // A light object carries a light, so it is visible straight away.
  const light = addSceneObject(scene, { type: 'light', name: 'Torch' });
  assert.deepEqual(light.light, { color: '#ffbd72', intensity: 1, radius: 192 });
  assert.throws(() => addSceneObject(scene, { name: 'Orphan', parentId: 'node_missing' }), /Unknown parent object/);
});

test('the node limit is enforced when adding, duplicating and validating', () => {
  const scene = newScene('Full');
  for (let index = 0; index < MAX_SCENE_ENTITIES; index++) addSceneObject(scene, { name: `Node ${index}` });
  assert.throws(() => addSceneObject(scene, { name: 'Overflow' }), /at most 128 objects/);
  assert.throws(() => duplicateSceneObject(scene, scene.entities[0].id), /at most 128 objects/);
});

test('removing a node removes its group and the events that scripted them', () => {
  const { scene, lamp, imp, spark, crate } = groupedScene();
  scene.events = [
    { id: 'ev_imp', ownerId: imp.id, enabled: true, once: true, actions: [] },
    { id: 'ev_crate', ownerId: crate.id, enabled: true, once: true, actions: [] },
  ];
  const result = removeSceneObjects(scene, lamp.id);
  assert.deepEqual(result, { removed: 3, events: 1, joints: 0 });
  assert.deepEqual(scene.entities.map(entity => entity.name), ['Crate']);
  assert.deepEqual(scene.events.map(event => event.id), ['ev_crate']);
  // Removing a node that is already gone is a no-op rather than an error.
  assert.deepEqual(removeSceneObjects(scene, spark.id), { removed: 0, events: 0 });
});

test('duplicating a node copies the group with fresh ids and rewrites its events', () => {
  const { scene, lamp, imp } = groupedScene();
  scene.events = [{ id: 'ev_imp', ownerId: imp.id, enabled: true, once: true,
    actions: [{ type: 'setVariable', name: 'lit', value: 'own' }],
    conditions: [{ type: 'entityDamaged', entityId: imp.id }] }];
  const copy = duplicateSceneObject(scene, lamp.id);
  assert.equal(copy.ids.length, 3, 'the whole group is copied');
  const copies = scene.entities.filter(entity => copy.ids.includes(entity.id));
  assert.equal(copies.length, 3);
  assert.equal(new Set(scene.entities.map(entity => entity.id)).size, scene.entities.length, 'ids stay unique');
  const copiedLamp = copies.find(entity => entity.name.startsWith('Lamp'));
  const copiedImp = copies.find(entity => entity.name.startsWith('Imp'));
  assert.equal(copiedLamp.x, lamp.x + 32, 'the copy is nudged so it is visible');
  assert.equal(copiedImp.parentId, copiedLamp.id, 'grouping points at the copied parent, not the original');
  const copiedEvent = scene.events.find(event => event.ownerId === copiedImp.id);
  assert.ok(copiedEvent, 'the group event is copied for the new node');
  assert.equal(copiedEvent.conditions[0].entityId, copiedImp.id, 'references are rewritten');
  assert.notEqual(copiedEvent.id, 'ev_imp');
});

test('reparenting refuses a cycle and accepts the scene root', () => {
  const { scene, lamp, imp } = groupedScene();
  assert.throws(() => reparentSceneObject(scene, lamp.id, lamp.id), /under itself/);
  assert.throws(() => reparentSceneObject(scene, lamp.id, imp.id), /under its own child/);
  assert.throws(() => reparentSceneObject(scene, lamp.id, 'node_missing'), /Unknown parent object/);
  reparentSceneObject(scene, imp.id, null);
  assert.equal(scene.entities.find(entity => entity.id === imp.id).parentId, undefined, 'a root has no parent key');
  reparentSceneObject(scene, imp.id, lamp.id);
  assert.equal(scene.entities.find(entity => entity.id === imp.id).parentId, lamp.id);
});

test('reordering moves a node only among its own siblings', () => {
  const { scene, crate, lamp } = groupedScene();
  assert.equal(moveSceneObject(scene, lamp.id, -1), true);
  assert.deepEqual(sceneChildren(scene).get('').map(entity => entity.name), ['Lamp', 'Crate']);
  assert.equal(moveSceneObject(scene, lamp.id, -1), false, 'the first sibling cannot move up');
  assert.equal(moveSceneObject(scene, crate.id, 1), false, 'the last sibling cannot move down');
  // A child never jumps out of its group by being reordered.
  const { scene: nested, imp, spark } = groupedScene();
  moveSceneObject(nested, spark.id, -1);
  assert.equal(nested.entities.find(entity => entity.id === spark.id).parentId, imp.id);
});

// Godot's tree drops a node into the middle of a row to reparent it and onto a row's edge to put it
// beside that node; both are "under this parent, at this place in the order" and both have to keep
// the stored order, because that order is what the tree draws.
test('a dragged node lands where the drop line showed', () => {
  const scene = newScene('Drop');
  const first = addSceneObject(scene, { name: 'First', x: 0, y: 0 });
  const second = addSceneObject(scene, { name: 'Second', x: 0, y: 0 });
  const third = addSceneObject(scene, { name: 'Third', x: 0, y: 0 });
  const order = () => (sceneChildren(scene).get('') || []).map(entity => entity.name);
  assert.deepEqual(order(), ['First', 'Second', 'Third']);
  // The top edge of a row: the node goes just before it.
  placeSceneObject(scene, third.id, null, { before: first.id });
  assert.deepEqual(order(), ['Third', 'First', 'Second']);
  // The bottom edge: just after it.
  placeSceneObject(scene, third.id, null, { after: second.id });
  assert.deepEqual(order(), ['First', 'Second', 'Third']);
  // The middle of a row: into that node, and the scene root keeps its own order.
  placeSceneObject(scene, first.id, second.id);
  assert.deepEqual(order(), ['Second', 'Third']);
  assert.deepEqual((sceneChildren(scene).get(second.id) || []).map(entity => entity.name), ['First']);
  // Dropping back onto the root puts it at the top level again, without losing its place among
  // the siblings it joins.
  placeSceneObject(scene, first.id, null, { before: third.id });
  assert.deepEqual(order(), ['Second', 'First', 'Third']);
  // The rules that already guarded reparenting still apply to a placed node: no node goes under
  // its own child, and a reference that is gone is refused rather than silently ignored.
  placeSceneObject(scene, second.id, first.id);
  assert.throws(() => placeSceneObject(scene, first.id, second.id), /under its own child/);
  assert.throws(() => placeSceneObject(scene, third.id, null, { after: 'node_missing' }), /no longer exists/);
});

test('renaming rejects an empty name and trims the rest', () => {
  const { scene, crate } = groupedScene();
  assert.throws(() => renameSceneObject(scene, crate.id, '   '), /cannot be empty/);
  renameSceneObject(scene, crate.id, '  Wooden crate  ');
  assert.equal(scene.entities.find(entity => entity.id === crate.id).name, 'Wooden crate');
});

test('project validation accepts a grouped scene and rejects a broken tree', () => {
  const { scene, lamp, crate } = groupedScene();
  const project = createProject();
  project.scenes = [scene];
  assert.equal(validateProject(project), project);

  const unknownParent = createProject();
  const orphan = newScene('Orphan'); addSceneObject(orphan, { name: 'Node' });
  orphan.entities[0].parentId = 'node_missing';
  unknownParent.scenes = [orphan];
  assert.throws(() => validateProject(unknownParent), /parent references an unknown object/);

  const selfParent = createProject();
  const selfish = newScene('Self');
  addSceneObject(selfish, { name: 'Node' });
  selfish.entities[0].parentId = selfish.entities[0].id;
  selfParent.scenes = [selfish];
  assert.throws(() => validateProject(selfParent), /under itself/);

  const cyclic = createProject();
  const loop = newScene('Loop');
  const a = addSceneObject(loop, { name: 'A' }), b = addSceneObject(loop, { name: 'B', parentId: a.id });
  loop.entities.find(entity => entity.id === a.id).parentId = b.id;
  cyclic.scenes = [loop];
  assert.throws(() => validateProject(cyclic), /cycle/);

  // The scene itself is untouched by a rejected validation.
  assert.equal(validateProject(JSON.parse(JSON.stringify({ ...createProject(), scenes: [{ ...scene, name: 'Props' }] }))).scenes[0].entities.length, 4);
  assert.ok(lamp && crate);
});

test('a scene keeps the events a captured object already had', () => {
  // A scene event carries the same commands a map event does. Core actions such as
  // addVariable are not in the engine tables, so validating them through engineCommand
  // rejected any scene holding a starter pickup's own script.
  const project = createProject();
  const pickup = project.map.entities.find(entity => entity.type === 'pickup');
  const scene = captureScene(project, [pickup.id], { name: 'Pickup' });
  assert.ok(scene.events.length, 'the pickup event travels with the scene');
  assert.ok(scene.events[0].actions.some(action => action.type === 'addVariable'));
  project.scenes = [scene];
  assert.equal(validateProject(project), project);
  // A genuinely unknown command is still refused.
  const broken = createProject();
  const copy = captureScene(broken, [broken.map.entities.find(entity => entity.type === 'pickup').id]);
  copy.events[0] = { ...copy.events[0], actions: [{ type: 'nonsense' }] };
  broken.scenes = [copy];
  assert.throws(() => validateProject(broken), /Unknown scene event action: nonsense/);
});

test('placing a scene remaps its hierarchy and keeps every object', () => {
  const { scene } = groupedScene();
  const placed = instantiateScene(scene, { x: 100, y: 100 });
  assert.equal(placed.entities.length, 4);
  for (let index = 0; index < scene.entities.length; index++) {
    const parentIndex = scene.entities.findIndex(entity => entity.id === scene.entities[index].parentId);
    assert.equal(placed.entities[index].parentId, parentIndex >= 0 ? placed.entities[parentIndex].id : undefined);
  }
  assert.equal(new Set(placed.entities.map(entity => entity.id)).size, 4, 'placed ids are fresh');
});

test('a captured scene is flat, so older scenes keep working', () => {
  const project = createProject();
  project.map.entities.push({ id: 'thing_crate', type: 'decoration', name: 'Crate', x: 64, y: 0, angle: 0 });
  const scene = captureScene(project, ['thing_crate'], { name: 'Captured' });
  assert.equal(scene.entities.length, 1);
  assert.equal(scene.entities[0].parentId, undefined);
  assert.equal(scene.entities[0].x, 0, 'captured coordinates are relative to the scene origin');
});

test('the studio offers scene objects in the Layouts section and opens an editor', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  // The entry point: a list of scene objects inside the Layouts section, plus a button
  // that makes a new one.
  assert.match(html, /<details open><summary>Layouts<\/summary>/);
  assert.match(html, /<div id="scene-objects" class="scene-object-list"/);
  assert.match(html, /<button id="new-scene-object"/);
  // The editor itself: scene tab strip, node dock, view and inspector.
  for (const id of ['scene-panel', 'scene-tabs', 'scene-tree', 'scene-canvas', 'scene-properties', 'scene-inspector-head', 'scene-filter', 'scene-inspector-filter']) {
    assert.match(html, new RegExp(`id="${id}"`), `${id} exists`);
  }
  for (const tool of ['add', 'duplicate', 'up', 'down', 'expand', 'collapse', 'rename', 'delete']) {
    assert.match(html, new RegExp(`data-scene-tool="${tool}"`), `the ${tool} toolbar button exists`);
  }
});

test('the scene editor copies the Godot docking, not a plain form', () => {
  const editor = readFileSync(new URL('../public/scene-object-editor.js', import.meta.url), 'utf8');
  // Category headers with a twisty and per-row revert arrows: the inspector's shape.
  assert.match(editor, /property-category-name/);
  assert.match(editor, /property-revert/);
  assert.match(editor, /Reset \$\{label\}/);
  // Godot shows a pictogram per node type and leaves the name to the tooltip, rather than
  // spelling the type out beside every row.
  assert.match(editor, /nodeIcon/);
  assert.doesNotMatch(editor, /node-type/);
  assert.match(editor, /row\.title = `\$\{entity\.name\} — \$\{label\}`/);
  assert.match(editor, /const root = el\('div', null, 'node-row node-row-root'\)/);
  // Dragging a node in the tree reparents it into a row's middle or reorders it at that row's
  // edge, exactly as Godot's scene tree does; dragging in the view moves its whole group.
  assert.match(editor, /drop-into/);
  assert.match(editor, /drop-before/);
  assert.match(editor, /drop-after/);
  assert.match(editor, /placeSceneObject/);
  assert.match(editor, /transformSceneNodes\(draft, drag\.baseline/);
  // Arrow keys walk the tree, F2 renames, Delete removes.
  for (const key of ['ArrowDown', 'ArrowRight', 'F2', 'Delete', 'Home', 'End']) assert.match(editor, new RegExp(`'${key}'`), `${key} is handled`);
  // Ctrl+D duplicates and Ctrl+Up/Down reorders, which is what the toolbar tooltips promise.
  assert.match(editor, /keyEvent\.ctrlKey \|\| keyEvent\.metaKey/);
  assert.match(editor, /keyEvent\.key\.toLowerCase\(\) === 'd'/);
  // Empty categories are not drawn, exactly like Godot's folded groups.
  assert.match(editor, /if \(!body\.childElementCount\) return;/);
});

test('the 2D and 3D tabs both draw the scene, and neither uses inline styles', () => {
  const editor = readFileSync(new URL('../public/scene-object-editor.js', import.meta.url), 'utf8');
  // Godot's 2D/3D toggle: a top-down blueprint and a real 3D viewport over the same nodes.
  assert.match(editor, /function render3d\(/);
  assert.match(editor, /state\.view3d = button\.dataset\.sceneView === '3d'/);
  assert.match(editor, /function orbitEye\(\)/);
  assert.match(editor, /kind: right \? 'dolly' : 'orbit'/);
  // The 3D tab hands the drawing to the viewport instead of painting boxes on the canvas.
  assert.match(editor, /render3d\(\);/);
  // The app's CSP refuses inline style *attributes*, so indentation and the dock popup are
  // classes. CSSOM property writes are allowed, and the menu positioning and the drag
  // ghost need them (the layout editor already moves its own drag ghost the same way).
  assert.equal(/setAttribute\('style'|\.style\.cssText/.test(editor), false, 'no style attribute writes');
  assert.match(editor, /row\.classList\.add\(`node-depth-\$\{Math\.min\(depth, 8\)\}`\)/);
  const style = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  for (const depth of [0, 4, 8]) assert.match(style, new RegExp(`\\.node-depth-${depth} \\{`), `depth ${depth} has a class`);
  assert.match(style, /\.dock-popup \{ position: absolute;/);
});

test('scene object edits go through the project edit path so undo and validation apply', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /import \{ createSceneObjectEditor \} from '\.\/scene-object-editor\.js';/);
  assert.match(app, /function renderSceneObjects\(\)/);
  assert.match(app, /function openSceneObject\(id\)/);
  assert.match(app, /function createSceneObject\(\)/);
  // Every scene edit is applied with editGame, which clones, validates and records history.
  assert.match(app, /editScene\(id, fn, message\) \{\s*editGame\(next => \{/);
  // Opening a scene shows its panel and keeps the tab strip in step.
  assert.match(app, /showTab\('scene'\)/);
  assert.match(app, /renderSceneObjectTabs\(\)/);
  // The scene panel is part of the tab list, so switching tabs hides it again.
  assert.match(app, /\['map', 'events', 'environment', 'skybox', 'shaders', 'hud', 'terrain', 'actors', 'scripts', 'logs', 'tweaks', 'scriptlets', 'timesheet', 'addons', 'about', 'scene'\]/);
});

/* ------------------------------------------------------------------ assets */

const SPRITE = { id: 'asset_imp', kind: 'sprite', name: 'Imp', width: 40, height: 56, src: 'data:image/png;base64,AA==' };
const MODEL = { id: 'asset_crate', kind: 'model', name: 'Crate.glb', preview: 'data:image/png;base64,BB==' };
const SOUND = { id: 'asset_boom', kind: 'sound', name: 'Boom' };

test('an asset decides whether a node shows a sprite or a model', () => {
  assert.equal(sceneAssetUse(SPRITE), 'sprite');
  assert.equal(sceneAssetUse({ ...SPRITE, kind: 'flat' }), 'sprite');
  assert.equal(sceneAssetUse(MODEL), 'model');
  assert.equal(sceneAssetUse(SOUND), 'sound');
  assert.equal(sceneAssetUse({ kind: 'video' }), 'projector');
  assert.equal(sceneAssetUse(null), null);
});

test('assigning a sprite or a model replaces the other kind of artwork', () => {
  const scene = newScene('Props');
  const node = addSceneObject(scene, { name: 'Crate' });
  assert.match(setSceneObjectAsset(scene, node.id, SPRITE), /Sprite Imp set on Crate/);
  assert.equal(node.spriteAsset, SPRITE.id);
  assert.match(setSceneObjectAsset(scene, node.id, MODEL), /Model Crate.glb set on Crate/);
  assert.equal(node.modelAsset, MODEL.id);
  // The sprite stays as the fallback artwork, exactly like the layout editor.
  assert.equal(node.spriteAsset, SPRITE.id);
  // Going back to a sprite drops the model so the node is not geometry any more.
  setSceneObjectAsset(scene, node.id, SPRITE);
  assert.equal(node.modelAsset, undefined);
  setSceneObjectAsset(scene, node.id, SOUND);
  assert.equal(node.sound.assetId, SOUND.id);
  assert.throws(() => setSceneObjectAsset(scene, node.id, { kind: 'script', name: 'Script' }), /not a picture/);
  assert.throws(() => setSceneObjectAsset(scene, 'node_missing', SPRITE), /no longer exists/);
});

test('dropping an asset places a node named after it, reusing names', () => {
  const scene = newScene('Props');
  const first = addSceneObjectFromAsset(scene, SPRITE, { x: 32, y: 64 });
  assert.equal(first.name, 'Imp');
  assert.equal(first.type, 'decoration');
  assert.equal(first.spriteAsset, SPRITE.id);
  assert.deepEqual([first.x, first.y], [32, 64]);
  const second = addSceneObjectFromAsset(scene, SPRITE, { x: 0, y: 0 });
  assert.equal(second.name, 'Imp 2');
  const model = addSceneObjectFromAsset(scene, MODEL, { x: 8, y: 8 });
  // The file extension never becomes part of the node name.
  assert.equal(model.name, 'Crate');
  assert.equal(model.modelAsset, MODEL.id);
  assert.equal(model.modelScale, 32);
  const sound = addSceneObjectFromAsset(scene, SOUND, { x: 0, y: 0 });
  assert.equal(sound.sound.assetId, SOUND.id);
  assert.throws(() => addSceneObjectFromAsset(scene, SPRITE, { x: Number.NaN, y: 0 }), /inside the scene view/);
});

test('a layout object can be dragged into a scene as a copy', () => {
  const scene = newScene('Props');
  const source = { id: 'pickup_cell', type: 'pickup', name: 'Energy cell', x: -128, y: 96, angle: 90, spriteAsset: SPRITE.id };
  const copy = addSceneObjectFromEntity(scene, source, { x: 16, y: 16 });
  assert.notEqual(copy.id, source.id);
  assert.equal(copy.name, 'Energy cell');
  assert.equal(copy.type, 'pickup');
  assert.deepEqual([copy.x, copy.y], [16, 16]);
  assert.equal(copy.spriteAsset, SPRITE.id);
  assert.equal(scene.entities.length, 1);
  assert.throws(() => addSceneObjectFromEntity(scene, { id: 'player_1', type: 'player', name: 'Player' }, { x: 0, y: 0 }),
    /cannot contain the player/);
});

test('nesting a scene copies its nodes under one group and re-parents them inside it', () => {
  const target = newScene('Level');
  const source = newScene('Door');
  const frame = addSceneObject(source, { name: 'Frame', x: 0, y: 0 });
  const panel = addSceneObject(source, { name: 'Panel', x: 32, y: 0, parentId: frame.id });
  const { group, ids } = nestScene(target, source, { x: 128, y: 64 });
  assert.equal(group.name, 'Door');
  assert.equal(ids.length, 2);
  const [copiedFrame, copiedPanel] = target.entities.slice(1);
  assert.notEqual(copiedFrame.id, frame.id);
  assert.equal(copiedFrame.parentId, group.id);
  assert.equal(copiedPanel.parentId, copiedFrame.id);
  // Coordinates are moved to the drop point and stay absolute inside the scene.
  assert.deepEqual([copiedFrame.x, copiedFrame.y], [128, 64]);
  assert.deepEqual([copiedPanel.x, copiedPanel.y], [160, 64]);
  assert.equal(copiedPanel.id, ids[1]);
  assert.throws(() => nestScene(target, target, { x: 0, y: 0 }), /cannot be placed inside itself/);
  assert.throws(() => nestScene(target, newScene('Empty'), { x: 0, y: 0 }), /has no objects to place/);
});

test('scene artwork reports the picture and the world size each node draws', () => {
  const assets = [SPRITE, MODEL];
  const sprite = sceneArtwork({ spriteAsset: SPRITE.id, spriteScale: 2 }, assets);
  assert.equal(sprite.kind, 'sprite');
  assert.equal(sprite.src, SPRITE.src);
  assert.deepEqual([sprite.width, sprite.height], [80, 112]);
  const model = sceneArtwork({ modelAsset: MODEL.id, modelScale: 48 }, assets);
  assert.equal(model.kind, 'model');
  assert.equal(model.src, MODEL.preview);
  assert.deepEqual([model.width, model.height], [48, 48]);
  assert.equal(sceneArtwork({}, assets), null);
  assert.equal(sceneArtwork({ spriteAsset: 'asset_gone' }, assets), null);
});

test('a scene built from dropped assets and nested scenes validates', () => {
  const project = createProject();
  const props = newScene('Props');
  addSceneObjectFromAsset(props, SPRITE, { x: 0, y: 0 });
  const nested = newScene('Nested');
  addSceneObjectFromAsset(nested, SPRITE, { x: 16, y: 16 });
  const outer = newScene('Outer');
  nestScene(outer, nested, { x: 64, y: 64 });
  project.assets = [SPRITE];
  project.scenes = [props, nested, outer];
  assert.doesNotThrow(() => validateProject(project));
});

test('the editor has one context menu and one searchable asset picker', () => {
  const menu = readFileSync(new URL('../public/context-menu.js', import.meta.url), 'utf8');
  assert.match(menu, /export function contextMenu\(/);
  assert.match(menu, /export function closeContextMenu\(/);
  // Positioned with CSSOM writes, which the CSP allows; style attributes are refused.
  assert.equal(/setAttribute\('style'|\.style\.cssText/.test(menu), false, 'no style attribute writes');
  const picker = readFileSync(new URL('../public/asset-picker.js', import.meta.url), 'utf8');
  assert.match(picker, /export function openAssetPicker\(/);
  // An imported game carries about 1500 sprites, so the list is bounded and searchable
  // instead of one <select> option per asset.
  assert.match(picker, /const ROW_LIMIT = 200;/);
  assert.match(picker, /Showing \$\{matches\.length\} of \$\{total\} assets/);
  const editor = readFileSync(new URL('../public/scene-object-editor.js', import.meta.url), 'utf8');
  assert.match(editor, /openAssetPicker\(\{/);
  // Assigning artwork goes through the shared helper, so a sprite drops the model.
  assert.match(editor, /setSceneObjectAsset\(/);
  assert.match(editor, /function bindDropping\(/);
  assert.match(editor, /addSceneObjectFromAsset\(/);
  assert.match(editor, /nestScene\(/);
  // The view draws the assigned artwork instead of an anonymous box.
  assert.match(editor, /artworkImage\(artworkOf\(entity\)\?\.src\)/);
  assert.match(editor, /view3d\?\.groundPoint\(event\.clientX, event\.clientY\)/);
});

test('right click answers on the layout, in the 3D view and on every list', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /function installContextMenus\(\)/);
  for (const list of ['asset-list', 'event-list', 'sector-list', 'scene-objects']) {
    assert.match(app, new RegExp(`\\$\\('${list}'\\)\\.addEventListener\\('contextmenu'`), `${list} has a context menu`);
  }
  assert.match(app, /for \(const id of \['entities', 'project-objects'\]\)/);
  assert.match(app, /\$\(id\)\.addEventListener\('contextmenu'/);
  assert.match(app, /function mapCanvasMenu\(/);
  assert.match(app, /menu: \(event, picked\) => mapViewMenu\(event, picked\)/);
  // A right click is told apart from a right-drag pan, so panning does not open menus.
  assert.match(app, /finished\.kind === 'pan' && finished\.button === 2 && !finished\.moved/);
  const scene = readFileSync(new URL('../public/scene-editor.js', import.meta.url), 'utf8');
  assert.match(scene, /if \(!completed\.moved\) \{/);
  assert.match(scene, /callbacks\.menu\?\.\(event/);
  const logs = readFileSync(new URL('../public/playtest-log-panel.js', import.meta.url), 'utf8');
  assert.match(logs, /Playtest session actions/);
  assert.match(logs, /Log entry actions/);
});

test('the 3D view flies with WASD by default and keeps the orbit camera as an option', () => {
  const editor = readFileSync(new URL('../public/scene-object-editor.js', import.meta.url), 'utf8');
  // The layout's 3D movement is the default here too: Fly, with Orbit beside it.
  assert.match(editor, /camera: 'fly',/);
  assert.match(editor, /function setCameraMode\(mode\)/);
  assert.match(editor, /function flyDirection\(\)/);
  assert.match(editor, /function frameFlyFromOrbit\(\)/);
  assert.match(editor, /function orbitFromFly\(\)/);
  // Right-drag looks around, and a right click that never moved still opens the menu.
  assert.match(editor, /kind: right \? 'look' : 'none'/);
  // The scene preview uses the same positive map-Y/native-Z basis as play.
  assert.match(editor, /state\.fly\.yaw = drag\.yaw \+ dx \* \.003/);
  assert.match(editor, /const right = \{ x: -forward\.y, y: forward\.x, z: 0 \};/);
  assert.match(editor, /drag\.kind === 'look'\) && !drag\.moved/);
  // WASD/QE walking with the layout view's four-times Shift boost and capped frame step.
  assert.match(editor, /const speed = state\.fly\.speed \* Math\.min\(dt, \.05\)/);
  assert.match(editor, /\* \(keys\.has\('ShiftLeft'\) \|\| keys\.has\('ShiftRight'\) \? 4 : 1\)/);
  assert.match(editor, /if \(state\.camera === 'fly' && state\.keys\.size\) moveFly\(dt\);/);
  // The wheel sets the fly speed, exactly like the layout view.
  assert.match(editor, /state\.fly\.speed = Math\.max\(16, Math\.min\(8192, state\.fly\.speed \* Math\.exp\(-event\.deltaY \* \.001\)\)\)/);
  const page = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(page, /data-scene-camera="fly" class="active" aria-pressed="true"/);
  assert.match(page, /data-scene-camera="orbit"/);
  // The frame loop has to hand the editor its delta time, or the camera would jitter.
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /sceneObjectEditor\?\.frame\(dt\)/);
});

test('a layout object dragged into a scene does not keep targets the scene does not hold', () => {
  const scene = newScene('Props');
  const cam = { id: 'cam', name: 'Cam', type: 'camera', x: 0, y: 0, angle: 0,
    cameraFollow: 'runner', targetId: 'runner' };
  const copy = addSceneObjectFromEntity(scene, cam, { x: 0, y: 0 });
  assert.equal(copy.cameraFollow, undefined, 'a follow target outside the scene cannot travel');
  assert.equal(copy.targetId, undefined, 'an attack target outside the scene cannot travel');
  const playerCam = addSceneObjectFromEntity(scene, { id: 'cam_player', name: 'Player cam', type: 'camera', x: 0, y: 0, angle: 0,
    cameraFollow: '$player' }, { x: 0, y: 0 });
  assert.equal(playerCam.cameraFollow, '$player', 'special targets are kept');
  const selfCam = addSceneObjectFromEntity(scene, { id: 'cam_self', name: 'Self cam', type: 'camera', x: 0, y: 0, angle: 0,
    cameraFollow: 'Self cam' }, { x: 0, y: 0 });
  assert.equal(selfCam.cameraFollow, selfCam.id, 'a target that is this object follows the copy');
});
