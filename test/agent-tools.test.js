import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { installEngineScripts } from '../shared/engine-script.js';
import { applyTool, toolDefinitions } from '../server/tools.js';

/** A project with enough records to prove paging, built through the public tools. */
function populated() {
  let project = applyTool(createProject(), 'map_add_room', { x: 0, y: 0, width: 256, depth: 256 }).project;
  for (let index = 0; index < 30; index++) {
    project = applyTool(project, 'map_add_entity', { type: index % 2 ? 'enemy' : 'pickup',
      name: `Thing ${index}`, x: index * 8, y: 0 }).project;
  }
  project.assets = [
    { id: 'asset_wall', name: 'BROWN1', kind: 'texture', format: 'png', width: 64, height: 64, src: 'data:image/png;base64,AAAA' },
    { id: 'asset_imp', name: 'TROOA1', kind: 'sprite', format: 'png', width: 64, height: 64, src: 'data:image/png;base64,BBBB' },
    { id: 'asset_boom', name: 'Boom', kind: 'sound', format: 'wav', src: 'data:audio/wav;base64,CCCC' },
  ];
  return project;
}

const read = (project, name, args = {}) => applyTool(project, name, args).report;

test('every read tool is declared, needs no clone, and reports nothing changed', () => {
  for (const name of ['project_overview', 'map_query', 'events_query', 'events_get', 'events_catalogue',
    'assets_query', 'hud_query']) {
    assert.ok(toolDefinitions.some(tool => tool.name === name), `${name} is not defined`);
  }
  const project = populated();
  const before = JSON.stringify(project);
  const result = applyTool(project, 'map_query', { kind: 'entity', limit: 1 });
  assert.equal(result.changed, false);
  assert.equal(JSON.stringify(project), before, 'a read never touches the document');
});

test('project_overview describes what exists without listing it', () => {
  const overview = read(populated(), 'project_overview');
  assert.equal(overview.counts.entities, 32, 'the starter document plus the thirty added');
  assert.deepEqual(overview.counts.entitiesByType, { player: 1, pickup: 16, enemy: 15 });
  assert.equal(overview.counts.walls, 8);
  assert.deepEqual(overview.counts.assetsByKind, { texture: 1, sprite: 1, sound: 1 });
  assert.ok(overview.counts.walls > 0 && overview.counts.sectors > 0);
  assert.equal(JSON.stringify(overview).includes('data:'), false, 'no asset bytes in an overview');
});

test('map_query pages records and filters by type, id, text and sector', () => {
  const project = populated();
  const page = read(project, 'map_query', { kind: 'entity', limit: 5 });
  assert.equal(page.records.length, 5);
  assert.equal(page.total, 32);
  assert.ok(page.records.every(record => !('src' in record) && !('faces' in record)), 'compact fields only');

  const second = read(project, 'map_query', { kind: 'entity', limit: 5, offset: 5 });
  assert.notDeepEqual(second.records[0], page.records[0]);
  assert.equal(second.offset, 5);

  assert.equal(read(project, 'map_query', { kind: 'entity', type: 'enemy' }).total, 15);
  assert.equal(read(project, 'map_query', { kind: 'entity', id: 'player' }).records[0].type, 'player');
  assert.equal(read(project, 'map_query', { kind: 'entity', search: 'thing 7' }).total, 1);
  const sector = project.map.sectors[0].id;
  assert.ok(read(project, 'map_query', { kind: 'wall', sectorId: sector }).total > 0);
  assert.equal(read(project, 'map_query', { kind: 'path' }).total, 0);
});

test('events_query lists types and events_get returns the parameters', () => {
  const project = populated();
  const list = read(project, 'events_query', { limit: 50 });
  assert.ok(list.total >= 2);
  const welcome = list.records.find(record => record.id === 'welcome');
  assert.deepEqual(welcome.commands, ['onStart', 'showMessage'], 'types, not full commands');

  const one = read(project, 'events_get', { id: 'collect' });
  assert.ok(one.event.actions.some(action => action.type === 'removeEntity'), 'the detail is one call away');
  assert.throws(() => applyTool(project, 'events_get', { id: 'missing' }), /Unknown event/);
  assert.equal(read(project, 'events_query', { ownerId: 'pickup' }).records.length, 1, 'filtered by owner');
});

test('assets_query returns metadata without the embedded bytes', () => {
  const project = populated();
  const all = read(project, 'assets_query', {});
  assert.equal(all.total, 3);
  assert.equal(JSON.stringify(all).includes('base64'), false);
  assert.deepEqual(all.records.find(record => record.id === 'asset_wall'), { id: 'asset_wall', name: 'BROWN1',
    kind: 'texture', format: 'png', width: 64, height: 64 });
  assert.equal(read(project, 'assets_query', { kind: 'sound' }).total, 1);
  assert.equal(read(project, 'assets_query', { search: 'troo' }).records[0].id, 'asset_imp');
});

test('events_catalogue answers with fields, filtered by text or kind', () => {
  const project = populated();
  const sector = read(project, 'events_catalogue', { search: 'sector', limit: 60 });
  assert.ok(sector.commands.length > 0);
  assert.ok(sector.commands.every(command => command.type.toLowerCase().includes('sector')
    || command.label.toLowerCase().includes('sector')));
  const moving = sector.commands.find(command => command.type === 'sectorMoving');
  assert.deepEqual(moving.fields, [{ name: 'surface', kind: 'choice' }]);

  const actions = read(project, 'events_catalogue', { kind: 'action', limit: 60 });
  assert.ok(actions.commands.every(command => command.kind === 'action'));
  assert.ok(actions.total > actions.commands.length, 'the total is the whole catalogue, not the page');
  const byKeyword = read(project, 'events_catalogue', { search: 'hud', limit: 5 });
  assert.ok(byKeyword.commands.length > 0 && byKeyword.commands.length <= 5);
});

test('hud_query summarises the layout', () => {
  assert.deepEqual(read(createProject(), 'hud_query'), { installed: false });
  const project = applyTool(createProject(), 'hud_install_default', {}).project;
  const hud = read(project, 'hud_query');
  assert.equal(hud.installed, true);
  assert.ok(hud.elements.length > 0);
  const element = hud.elements[0];
  assert.ok(element.id && element.type && 'name' in element);
});

test('events_delete_rule removes a rule with its sub-events, and nothing else', () => {
  // The agent could create and edit rules but had no way to remove one: the only path left was
  // rewriting the whole project. The editor's own delete takes the branch, so this does too.
  const project = installEngineScripts(createProject(), { includeHUD: false });
  project.events = [];
  const sheet = project.eventSheets[0].id;
  for (const [id, parentId] of [['keep'], ['a'], ['a1', 'a'], ['a2', 'a']])
    project.events.push({ id, name: id, sheetId: sheet, enabled: true, once: false,
      condition: { type: 'always' }, actions: [], ...(parentId ? { parentId } : {}) });
  const result = applyTool(project, 'events_delete_rule', { id: 'a' });
  validateProject(result.project);
  assert.deepEqual(result.project.events.map(event => event.id), ['keep'], 'the branch went, the sibling stayed');
  assert.match(result.report, /3 rules/);
  assert.throws(() => applyTool(project, 'events_delete_rule', { id: 'missing' }), /Unknown rule/);
});

test('events_update_rule can change what events_add_rule can create', () => {
  const project = installEngineScripts(createProject(), { includeHUD: false });
  project.events = [];
  project.variables.n = 0;
  project.map.entities.push({ id: 'guard', name: 'Guard', type: 'enemy', x: 0, y: 0, angle: 0, health: 20, elevation: 0, variables: {} });
  const sheet = project.eventSheets[0].id;
  for (const [id, parentId] of [['a'], ['a1', 'a'], ['b']])
    project.events.push({ id, name: id, sheetId: sheet, enabled: true, once: false,
      condition: { type: 'always' }, actions: [], ...(parentId ? { parentId } : {}) });

  // Re-parenting goes through the sheet's own helper, so the branch stays contiguous.
  const reparented = applyTool(project, 'events_update_rule', { id: 'b', parentId: 'a' }).project;
  validateProject(reparented);
  assert.deepEqual(reparented.events.map(event => `${event.id}${event.parentId ? `<${event.parentId}` : ''}`),
    ['a', 'a1<a', 'b<a'], 'the new child sits after the parent\'s whole branch');

  const lifted = applyTool(project, 'events_update_rule', { id: 'a1', parentId: '' }).project;
  validateProject(lifted);
  assert.equal(lifted.events.find(event => event.id === 'a1').parentId, undefined, 'an empty parentId is top level');

  // An object scope reaches the branch and not the siblings.
  const owned = applyTool(project, 'events_update_rule', { id: 'a', ownerId: 'guard' }).project;
  validateProject(owned);
  assert.equal(owned.events.find(event => event.id === 'a1').ownerId, 'guard');
  assert.equal(owned.events.find(event => event.id === 'b').ownerId, undefined);
  const cleared = applyTool(owned, 'events_update_rule', { id: 'a', ownerId: '' }).project;
  assert.equal(cleared.events.find(event => event.id === 'a').ownerId, undefined);

  // A refused move leaves the document exactly as it was.
  const before = JSON.stringify(project.events);
  assert.throws(() => applyTool(project, 'events_update_rule', { id: 'a', parentId: 'a1' }), /inside itself/);
  assert.equal(JSON.stringify(project.events), before);
});

test('the rule list reports the tree and function bodies an agent can now edit', () => {
  const project = installEngineScripts(createProject(), { includeHUD: false });
  project.events = [];
  project.functions = [{ id: 'fn_x', name: 'X', returnType: 'none', parameters: [] }];
  const sheet = project.eventSheets[0].id;
  project.events.push({ id: 'parent', name: 'parent', sheetId: sheet, enabled: true, once: false,
    condition: { type: 'always' }, actions: [] });
  project.events.push({ id: 'child', name: 'child', sheetId: sheet, parentId: 'parent', enabled: true,
    once: false, condition: { type: 'always' }, actions: [] });
  project.events.push({ id: 'body', name: 'body', sheetId: sheet, functionId: 'fn_x', enabled: true,
    once: false, condition: { type: 'always' }, actions: [] });
  const records = applyTool(project, 'events_query', { limit: 10 }).report.records;
  assert.deepEqual(records.map(record => [record.id, record.parentId, record.functionId ?? null]),
    [['parent', null, null], ['child', 'parent', null], ['body', null, 'fn_x']]);
});
