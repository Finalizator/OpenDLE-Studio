import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setImmediate } from 'node:timers/promises';
import vm from 'node:vm';
import { cloneProjectForEdit, createProject, validateProject } from '../shared/project.js';
import { draftProject, recoverProject, writeProjectDraft } from '../public/project-recovery.js';
import { decodeDataURI } from '../shared/gltf.js';
import { payloadByFile } from '../shared/model-payload.js';
import { upgradeSceneInstances } from '../shared/entity-groups.js';
import { createProjectAutosave } from '../public/project-autosave.js';
import { ProjectStore } from '../server/store.js';
import { createApp } from '../server/index.js';
import { PNG } from 'pngjs';

function manyAssets() {
  const src = `data:image/png;base64,${PNG.sync.write(new PNG({ width: 1, height: 1 })).toString('base64')}`;
  return Array.from({ length: 301 }, (_, index) =>
    ({ id: `autosave_asset_${index}`, name: `Texture ${index}`, kind: 'texture', width: 1, height: 1, src }));
}

const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
function between(start, end) {
  const index = source.indexOf(start);
  assert.notEqual(index, -1, start);
  const stop = source.indexOf(end, index);
  assert.notEqual(stop, -1, end);
  return source.slice(index, stop);
}
function fixture(api = async () => {}) {
  const elements = new Map(), storage = new Map(), notices = [], timers = new Map(), listeners = new Map();
  let timerId = 0;
  const project = createProject(); project.title = 'First';
  const context = vm.createContext({
    project, projectId: 'first', revision: 1, projectTemporary: false, dirty: true, editVersion: 1, automationMode: false,
    cloneProjectForEdit, UNDO_DEEP_GAME_STEPS: 10, undoDepthFor: () => 10,
    documentGeneration: 1, documentSession: { projectId: 'first', revision: 1, temporary: false },
    projectOperationBusy: false, projectOperationPending: null, liveEditState: null,
    draftSkipNoted: false, history: [], future: [], scenePose: null,
    cutResets: 0, cutTool: { cancel() { context.cutResets++; } },
    selection: null, scriptScope: '$all', sceneObjectEditor: null, openSceneIds: [], activeSceneId: null,
    $: id => {
      if (!elements.has(id)) elements.set(id, { disabled: false, hidden: true, textContent: '',
        addEventListener: (event, handler) => listeners.set(`${id}:${event}`, handler) });
      return elements.get(id);
    },
    // `removeItem` is what a discarded draft goes through; without it the fixture reported a
    // TypeError where the code under test expected its own error.
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key) },
    status: (message, error = false) => notices.push({ message, error }),
    // The undo/redo handlers the fixture runs call these; they belong to the brush tools, which
    // are not part of a save-path test.
    closeBrushAmend() {}, meshKnifeDraft: null, cancelMeshKnife() {}, refreshTerrainPanel() {},
    brushMode: undefined,
    syncMultiSelection() {}, __opendleWindows: null, multiSelection: [], multiSelectionKind: null,
    lastPrimarySelection: null, selectionKey: value => (value?.kind && value?.id ? `${value.kind}:${value.id}` : null),
    MULTI_KINDS: new Set(['entity', 'sector', 'brush', 'path', 'brushFace', 'brushVertex', 'brushEdge']),
    api, validateProject, draftProject, recoverProject, writeProjectDraft, upgradeSceneInstances, decodeDataURI, payloadByFile,
    confirm: () => true, askConfirm: () => context.confirm(),
    draftTooLarge: () => (context.project.assets?.length || 0) > 300 || (context.project.game?.levels.length || 0) > 4,
    historyLimit: () => 10, syncRampModels() {}, render() {}, clearDraft() {}, fitMap() {}, renderSceneObjectTabs() {},
    upgradePickupReach: () => false, upgradeCrusherRules: () => 0, upgradeSurfAirAccelerate: () => 0, refreshProjects: async () => {}, badgeText: () => context.dirty ? 'Unsaved' : 'Saved',
    createProjectAutosave: options => createProjectAutosave({ ...options,
      setTimer: callback => { timers.set(++timerId, callback); return timerId; },
      clearTimer: id => timers.delete(id) }),
    document: { activeElement: null, addEventListener: (event, handler) => listeners.set(`document:${event}`, handler) },
    window: { addEventListener: (event, handler) => listeners.set(`window:${event}`, handler) },
    guard: fn => fn,
    // The close-save deadline: the browser has these, the fixture has to provide them.
    setTimeout, clearTimeout, CLOSE_SAVE_DEADLINE_MS: 20000,
  });
  vm.runInContext([
    between('const projectAutosave =', '// The Project tree').replace('const projectAutosave =', 'projectAutosave ='),
    // Which payloads the server already holds: a save names their files instead of sending bytes.
    between('const storedPayloadSrc =', 'let documentGeneration =').replace('const storedPayloadSrc =', 'storedPayloadSrc ='),
    between('/** Rebuilds the stored-payload set', 'function bindProject('),
    // A document arrives without its payloads; each one is fetched from its own file.
    'async function hydrateProjectAssets(document) { return document; }',
    // The slice ends where the draft backup ends; `clearDraft` was the AI sidebar's helper and went
    // with that panel, so the marker is the comment that follows `persistDraft` now.
    between('function persistDraft()', '// Rings are recomputed only when the geometry changed'),
    between('function bindProject(', '/**\n * How many steps'),
    between('function commit(', '/** Stored projects, newest first'),
    between('async function reloadProject(', '\nfunction ') ,
    between('/**\n * Uploads payloads the server does not already hold', '/**\n * Drains'),
    between("$('projects').addEventListener", "$('undo').addEventListener"),
    between('window.opendleSaveBeforeClose =', 'async function start()'),
  ].join('\n'), context);
  return { context, elements, storage, notices, timers, listeners };
}
function liveFixture() {
  const result = fixture();
  vm.runInContext(between('function editHistoryLimit(', 'function renderLive('), result.context);
  result.context.renderLive = () => {};
  return result;
}
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('a late save response cannot bind a newly opened document to the previous project', async () => {
  const request = deferred();
  const { context, elements, storage } = fixture(() => request.promise);
  const original = context.historySnapshot();
  const saving = context.saveProject();
  const replacement = createProject(); replacement.title = 'Second';
  context.replace(replacement, 'Opened second');
  assert.equal(JSON.parse(storage.get('opendle-draft')).projectId, null, 'replacement is detached before draft storage');
  request.resolve({ projectId: 'first', revision: 2, temporary: false });
  await assert.rejects(saving, /different document/);
  assert.equal(context.project.title, 'Second');
  assert.equal(context.projectId, null);
  assert.equal(context.revision, 0);
  assert.equal(context.dirty, true);
  assert.equal(elements.get('save').disabled, false);
  context.restoreHistory(original);
  assert.equal(context.projectId, 'first');
  assert.equal(context.revision, 2, 'undo back to the saved document uses the completed save revision');
});

test('edits made during save are backed up against the newly saved revision', async () => {
  const request = deferred(), requests = [];
  const { context, storage } = fixture((path, options) => {
    requests.push({ path, body: JSON.parse(options.body) });
    return request.promise;
  });
  const saving = context.saveProject();
  context.project = { ...context.project, title: 'Newer edits' }; context.editVersion++;
  request.resolve({ projectId: 'first', revision: 2, temporary: false });
  await saving;
  assert.equal(requests[0].body.projectId, 'first');
  assert.equal(requests[0].body.project.title, 'First');
  const draft = JSON.parse(storage.get('opendle-draft'));
  assert.equal(draft.baseRevision, 2);
  assert.equal(draft.project.title, 'Newer edits');
  assert.equal(context.dirty, true);
  const recovered = recoverProject({ project: requests[0].body.project, projectId: 'first', revision: 2 },
    storage.get('opendle-draft'), null);
  assert.equal(recovered.recovery, 'restored');
  assert.equal(recovered.project.title, 'Newer edits');
});

test('overlapping save/open operations are rejected and failures unlock further saves', async () => {
  const request = deferred();
  let calls = 0;
  const { context } = fixture(() => { calls++; return request.promise; });
  const saving = context.saveProject();
  await assert.rejects(context.saveProject(), /already in progress/);
  await assert.rejects(context.reloadProject(), /already in progress/);
  assert.equal(calls, 1);
  request.resolve({ projectId: 'first', revision: 2, temporary: false });
  await saving;
  context.api = async () => { throw new Error('Disk full'); };
  await assert.rejects(context.saveProject(), /Disk full/);
  assert.equal(context.projectOperationBusy, false);
});

test('adoption keeps edits made in flight and updates their temporary draft identity', async () => {
  const request = deferred();
  const { context, storage } = fixture(() => request.promise);
  context.replace(createProject(), 'Imported');
  const storing = context.adoptDocument();
  context.project = { ...context.project, title: 'Edited during import' }; context.editVersion++;
  request.resolve({ projectId: 'temporary', revision: 3, temporary: true });
  await storing;
  assert.equal(context.projectId, 'temporary');
  assert.equal(context.revision, 3);
  assert.equal(context.dirty, true);
  const draft = JSON.parse(storage.get('opendle-draft'));
  assert.equal(draft.project.title, 'Edited during import');
  assert.equal(draft.projectId, 'temporary');
  assert.equal(draft.baseRevision, 3);
});

test('loading cannot overwrite an edit made while the response was pending', async () => {
  const request = deferred();
  const { context } = fixture(() => request.promise);
  const loading = context.reloadProject();
  context.project = { ...context.project, title: 'Keep my edits' }; context.editVersion++;
  request.resolve({ project: createProject(), projectId: 'other', revision: 4 });
  await assert.rejects(loading, /current edits were kept/);
  assert.equal(context.project.title, 'Keep my edits');
  assert.equal(context.projectId, 'first');
  assert.equal(context.dirty, true);
});

test('accepting a conflicting recovery draft detaches it from the server project', async () => {
  const saved = createProject(); saved.title = 'Saved second project';
  const { context, storage } = fixture(async () => ({ project: saved, projectId: 'second', revision: 9 }));
  const draft = createProject(); draft.title = 'Unsaved first project';
  writeProjectDraft(context.localStorage, draft, { projectId: 'first', baseRevision: 1 });
  await context.reloadProject(true);
  assert.equal(context.project.title, draft.title);
  assert.equal(context.projectId, null);
  assert.equal(context.revision, 0);
  assert.equal(context.dirty, true);
  assert.equal(draftProject(storage.get('opendle-draft')).title, draft.title);
});

test('undo across a document replacement restores its original binding, not the import binding', () => {
  const { context } = fixture();
  const original = context.historySnapshot();
  context.replace(createProject(), 'Imported');
  const imported = context.historySnapshot();
  context.bindProject({ projectId: 'temporary', revision: 4, temporary: true });
  context.restoreHistory(original);
  assert.equal(context.projectId, 'first');
  assert.equal(context.revision, 1);
  context.restoreHistory(imported);
  assert.equal(context.projectId, 'temporary');
  assert.equal(context.revision, 4);
  assert.equal(context.cutResets, 3, 'replacement and each history restore clear pending geometry cuts');
});

test('editing a large project does not delete a recoverable draft from another document', () => {
  const { context, storage } = fixture();
  context.persistDraft();
  const draft = storage.get('opendle-draft');
  context.project = { ...context.project, assets: Array(301).fill({}) };
  context.persistDraft();
  assert.equal(storage.get('opendle-draft'), draft);
});

test('cancelled and rejected live drags preserve undo depth and the redo branch', () => {
  for (const action of ['cancel', 'reject', 'empty']) {
    const { context } = liveFixture();
    const original = context.project;
    context.history = Array.from({ length: 10 }, () => context.historySnapshot());
    const snapshots = [...context.history];
    const redo = context.historySnapshot(); context.future = [redo];
    if (action === 'cancel') context.liveApply(next => { next.title = 'Dragging'; });
    else if (action === 'reject') context.liveApply(() => { throw new Error('Rejected drag'); });
    else context.liveBegin();
    context.liveFinish(null, { revert: true });
    assert.equal(context.project, original);
    assert.deepEqual([...context.history], snapshots, `${action}: no oldest undo entry was evicted`);
    assert.deepEqual([...context.future], [redo], `${action}: redo remains available`);
  }
});

test('an accepted multi-frame live drag records exactly one original snapshot', () => {
  const { context, storage } = liveFixture();
  const original = context.project;
  context.future = [context.historySnapshot()];
  context.liveApply(next => { next.title = 'Frame one'; });
  context.liveApply(next => { next.title = 'Frame two'; });
  context.liveFinish('Moved');
  assert.equal(context.history.length, 1);
  assert.equal(context.history[0].project, original);
  assert.equal(context.future.length, 0);
  assert.equal(JSON.parse(storage.get('opendle-draft')).project.title, 'Frame two');
});

test('autosave coalesces edits and writes large projects even when browser backup is skipped', async () => {
  const requests = [], uploads = [];
  const { context, timers, storage } = fixture(async (path, options) => {
    // A save uploads the payloads the server does not hold yet, then sends the document.
    if (path.startsWith('/api/project/assets')) { uploads.push(options.body.length); return { file: 'assets/upload.png' }; }
    requests.push({ path, body: JSON.parse(options.body) });
    return { projectId: 'first', revision: 2, temporary: false };
  });
  context.project.assets = manyAssets();
  context.commit({ ...context.project, title: 'Large campaign edit one' });
  context.commit({ ...context.project, title: 'Large campaign edit two' });
  assert.equal(storage.has('opendle-draft'), false, 'large projects do not depend on localStorage');
  assert.equal(timers.size, 1, 'one idle save, not a save on every keystroke');
  const callback = [...timers.values()][0]; timers.clear(); callback();
  // The save uploads 301 payloads before it sends the document, one await each.
  for (let tick = 0; tick < 400 && !requests.length; tick++) await Promise.resolve();
  await setImmediate();
  assert.equal(requests.length, 1, `${uploads.length} uploads before the document`);
  assert.equal(requests[0].body.project.title, 'Large campaign edit two');
  assert.ok(requests[0].body.project.assets.length > 300);
  assert.equal(uploads.length, 301, 'each payload reaches the server as itself, once');
  assert.equal(requests[0].body.project.assets[0].src, undefined, 'the document names files, not bytes');
  assert.equal(requests[0].body.project.assets[0].file, 'assets/upload.png');
  assert.equal(context.dirty, false);
});

test('native close flushes edits immediately, including input blur and the final live drag position', async () => {
  const requests = [];
  const { context } = liveFixture();
  context.document.activeElement = { blur: () => { context.project.title = 'Final input value'; context.editVersion++; } };
  context.api = async (_path, options) => {
    requests.push(JSON.parse(options.body));
    return { projectId: 'first', revision: 2 };
  };
  context.liveApply(next => { next.title = 'Dragging'; });
  assert.equal(await context.window.opendleSaveBeforeClose(), true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].project.title, 'Final input value');
  assert.equal(context.dirty, false);
  assert.equal(context.history.length, 1);
});

test('close waits for an in-flight manual save and then saves edits made during that request', async () => {
  const first = deferred(), second = deferred(), requests = [];
  const { context } = fixture((path, options) => {
    requests.push(JSON.parse(options.body));
    return requests.length === 1 ? first.promise : second.promise;
  });
  const manual = context.saveProject();
  context.commit({ ...context.project, title: 'Final edit while saving' });
  let closed = false;
  const closing = context.window.opendleSaveBeforeClose().then(value => { closed = value; });
  first.resolve({ projectId: 'first', revision: 2 });
  await manual; await setImmediate();
  assert.equal(closed, false, 'the earlier snapshot is not sufficient to close');
  assert.equal(requests.length, 2);
  assert.equal(requests[1].revision, 2);
  assert.equal(requests[1].project.title, 'Final edit while saving');
  second.resolve({ projectId: 'first', revision: 3 });
  await closing;
  assert.equal(closed, true);
  assert.equal(context.dirty, false);
});

test('autosave never records an unfinished or cancelled drag that began during a pending save', async () => {
  const pending = deferred(), requests = [];
  const { context, timers } = liveFixture();
  context.api = async (_path, options) => {
    requests.push(JSON.parse(options.body));
    return requests.length === 1 ? pending.promise : { projectId: 'first', revision: 3 };
  };
  context.persistDraft();
  let callback = [...timers.values()][0]; timers.clear(); callback();
  context.liveApply(next => { next.title = 'Uncommitted drag'; });
  pending.resolve({ projectId: 'first', revision: 2 });
  await setImmediate();
  assert.equal(requests.length, 1, 'saving waits until the live edit finishes');
  context.liveFinish(null, { revert: true });
  callback = [...timers.values()][0]; timers.clear(); callback();
  await setImmediate();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].project.title, 'First', 'the cancelled transient state never reaches disk');
});

test('New/Open saves the prior document and the new document receives a separate persistent identity', async () => {
  const store = new ProjectStore(null), first = createProject(); first.title = 'Original';
  const saved = store.adopt(first);
  const calls = [];
  const { context } = fixture(async (path, options) => {
    const body = JSON.parse(options.body);
    calls.push({ path, title: body.project?.title, revision: body.revision, projectId: body.projectId });
    return path === '/api/project/adopt' ? store.adopt(body.project, body.title)
      : store.update(body.project, body.revision, body.projectId);
  });
  context.project = first; context.bindProject(saved);
  context.commit({ ...first, title: 'Original edited before New' });
  const next = createProject(); next.title = 'New document';
  await context.replaceDocument(next, 'Opened new document');
  assert.equal(store.snapshot().project.title, 'Original edited before New', JSON.stringify(calls));
  assert.equal(context.projectId, null);
  assert.equal(await context.window.opendleSaveBeforeClose(), true);
  assert.notEqual(context.projectId, saved.projectId);
  assert.equal(store.snapshot().project.title, 'New document');
  assert.equal(store.open(saved.projectId).project.title, 'Original edited before New');
});

test('a save another client got to first lands anyway and keeps the copy it replaced', async () => {
  const requests = [];
  const { context, notices } = fixture(async (path, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    if (!body.replaceStale) {
      const error = new Error('Project changed in another client. Reload the server project before saving.');
      error.status = 409;
      error.body = { code: 'stale-revision' };
      throw error;
    }
    return { projectId: 'first', revision: 9, temporary: false,
      superseded: { file: '/home/someone/projects/first/superseded-rev8.json' } };
  });
  await context.saveProject();
  assert.equal(requests.length, 2, 'the stale revision is retried as a replacement, not given up on');
  assert.equal(requests[0].replaceStale, undefined);
  assert.equal(requests[1].replaceStale, true);
  assert.equal(context.revision, 9);
  assert.equal(context.dirty, false);
  assert.match(notices.at(-1).message, /another window or client had saved first/);
  assert.match(notices.at(-1).message, /kept at superseded-rev8\.json/);
});

test('a close over a project another window opened is reported instead of writing the wrong file', async () => {
  const requests = [];
  const { context } = fixture(async (path, options) => {
    requests.push(JSON.parse(options.body));
    const error = new Error('Another window opened a different project. Open this project again before saving.');
    error.status = 409;
    error.body = { code: 'inactive-project' };
    throw error;
  });
  await assert.rejects(context.window.opendleSaveBeforeClose(), /Another window opened a different project/);
  assert.equal(requests.length, 1, 'a replacement save is only for a stale revision, never for another project');
  assert.equal(context.dirty, true);
});

test('failed automatic and close saves report errors, retain the document and allow retry', async () => {
  const { context, timers, notices, elements } = fixture(async () => { throw new Error('Disk full'); });
  context.persistDraft();
  const callback = [...timers.values()][0]; timers.clear(); callback();
  await setImmediate();
  assert.match(notices.at(-1).message, /Automatic save failed: Disk full\. Your edits are still open/);
  assert.equal(context.dirty, true);
  await assert.rejects(context.window.opendleSaveBeforeClose(), /Disk full/);
  assert.equal(elements.get('editor-shell').inert, undefined, 'failed close releases the editing UI');
  assert.equal(context.dirty, true);
  context.api = async () => ({ projectId: 'first', revision: 2 });
  assert.equal(await context.window.opendleSaveBeforeClose(), true);
  assert.equal(context.dirty, false);
});

test('a project switch saves the previous project before opening the next one', async () => {
  const requests = [], second = createProject(); second.title = 'Second';
  const { context, elements, listeners } = fixture(async (path, options) => {
    requests.push({ path, body: JSON.parse(options.body) });
    return path === '/api/projects/open' ? { project: second, projectId: 'second', revision: 4 }
      : { projectId: 'first', revision: 2 };
  });
  context.refreshProjects = async () => { context.$('projects').value = context.projectId; };
  context.$('projects').value = 'second';
  await listeners.get('projects:change')();
  assert.deepEqual(requests.map(request => request.path), ['/api/project', '/api/projects/open']);
  assert.equal(requests[0].body.project.title, 'First');
  assert.equal(context.projectId, 'second');
  assert.equal(elements.get('projects').value, 'second', 'saving the old project does not leave its picker value selected');
  assert.equal(elements.get('dirty').textContent, 'Saved');
});

test('a failed save asks before a replacement discards the edits, and keeps them when it is declined', async () => {
  const { context, listeners } = fixture(async () => { throw new Error('Service unavailable'); });
  context.$('projects').value = 'second';
  // A save that cannot complete used to make every document-changing menu item do nothing. The
  // person is now told why and asked; declining keeps the document exactly as it was.
  context.confirm = () => false;
  await assert.rejects(listeners.get('projects:change')(), /Service unavailable/);
  await assert.rejects(context.replaceDocument(createProject(), 'New'), /Service unavailable/);
  assert.equal(context.project.title, 'First');
  assert.equal(context.dirty, true);

  // Accepting the question is the other half: the replacement is reachable when the person
  // chooses to lose what could not be saved.
  context.confirm = () => true;
  await context.replaceDocument(createProject(), 'New');
  assert.notEqual(context.project.title, 'First');
});

test('browser unload still warns while a project is unsaved or a disk operation is pending', () => {
  const { context, listeners } = fixture();
  let blocked = 0;
  const event = { preventDefault: () => { blocked++; } };
  const unload = listeners.get('window:beforeunload');
  unload(event);
  assert.equal(blocked, 1);
  context.dirty = false; context.projectOperationBusy = true; unload(event);
  assert.equal(blocked, 2);
  context.projectOperationBusy = false; unload(event);
  assert.equal(blocked, 2);
});

test('closing a large edited project persists through HTTP to its asset folder and survives server restart', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'opendle-close-persistence-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'project.json'), store = new ProjectStore(file);
  const original = createProject(); original.title = 'Close persistence';
  const saved = store.adopt(original);
  const { app } = createApp({ store, token: 'close-save-test' });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const url = `http://127.0.0.1:${server.address().port}`;
  const { context, storage } = fixture(async (path, options) => {
    // A payload travels as its own streamed body; the document is the JSON request after it.
    const binary = String(options.headers?.['Content-Type'] || '').startsWith('application/octet-stream');
    const response = await fetch(url + path, { ...options,
      headers: { 'Content-Type': binary ? 'application/octet-stream' : 'application/json',
        Authorization: 'Bearer close-save-test' } });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
  });
  context.project = structuredClone(original); context.bindProject(saved);
  const next = structuredClone(context.project);
  next.title = 'Edits survived closing'; next.variables.savedOnClose = 42;
  next.map.entities[0].x += 17;
  next.assets = manyAssets();
  context.commit(next, 'Large project edited');
  assert.equal(storage.has('opendle-draft'), false);
  assert.equal(await context.window.opendleSaveBeforeClose(), true);
  const reopened = new ProjectStore(file).snapshot();
  assert.equal(reopened.project.title, next.title);
  assert.equal(reopened.project.variables.savedOnClose, 42);
  assert.equal(reopened.project.map.entities[0].x, next.map.entities[0].x);
  assert.equal(reopened.project.assets.length, next.assets.length);
  assert.equal(reopened.projectId, saved.projectId);
  assert.equal(reopened.revision, saved.revision + 1);
});
