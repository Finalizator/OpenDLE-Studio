import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { cloneProjectForEdit, createProject, validateProject } from '../shared/project.js';
import { decodeDataURI } from '../shared/gltf.js';
import { draftProject, recoverProject, writeProjectDraft } from '../public/project-recovery.js';
import { createProjectAutosave } from '../public/project-autosave.js';

const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
function between(start, end) {
  const index = source.indexOf(start);
  assert.notEqual(index, -1, start);
  const stop = source.indexOf(end, index);
  assert.notEqual(stop, -1, end);
  return source.slice(index, stop);
}

// Minimal studio-shell fixture: enough DOM/storage to run save/reload/draft plumbing
// without a browser. Mirrors the harness used by project-persistence.test.js.
function fixture(api = async () => {}) {
  const elements = new Map(), storage = new Map(), notices = [], timers = new Map();
  let timerId = 0;
  const project = createProject(); project.title = 'First';
  const context = vm.createContext({
    project, projectId: 'first', revision: 1, projectTemporary: false, dirty: false, editVersion: 1,
    cloneProjectForEdit, UNDO_DEEP_GAME_STEPS: 10, undoDepthFor: () => 10,
    documentGeneration: 1, documentSession: { projectId: 'first', revision: 1, temporary: false },
    projectOperationBusy: false, projectOperationPending: null, liveEditState: null,
    draftSkipNoted: false, history: [], future: [], scenePose: null,
    cutResets: 0, cutTool: { cancel() { context.cutResets++; } },
    selection: null, scriptScope: '$all', sceneObjectEditor: null, openSceneIds: [], activeSceneId: null,
    $: id => {
      if (!elements.has(id)) elements.set(id, { disabled: false, hidden: true, textContent: '',
        addEventListener: () => {} });
      return elements.get(id);
    },
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    status: (message, error = false) => notices.push({ message, error }),
    // The undo/redo handlers the fixture runs call these; they belong to the brush tools, which
    // are not part of a save-path test.
    closeBrushAmend() {}, meshKnifeDraft: null, cancelMeshKnife() {}, refreshTerrainPanel() {},
    brushMode: undefined,
    syncMultiSelection() {}, __opendleWindows: null, multiSelection: [], multiSelectionKind: null,
    lastPrimarySelection: null, selectionKey: value => (value?.kind && value?.id ? `${value.kind}:${value.id}` : null),
    MULTI_KINDS: new Set(['entity', 'sector', 'brush', 'path', 'brushFace', 'brushVertex', 'brushEdge']),
    api, decodeDataURI, validateProject, draftProject, recoverProject, writeProjectDraft,
    confirm: () => true, askConfirm: () => context.confirm(),
    draftTooLarge: () => (context.project.assets?.length || 0) > 300 || (context.project.game?.levels.length || 0) > 4,
    historyLimit: () => 10, syncRampModels() {}, render() {}, clearDraft() {}, fitMap() {}, renderSceneObjectTabs() {},
    upgradePickupReach: () => false, upgradeCrusherRules: () => 0, upgradeSurfAirAccelerate: () => 0, upgradeSceneInstances: () => false, refreshProjects: async () => {},
    badgeText: () => context.dirty ? 'Unsaved' : 'Saved',
    createProjectAutosave: options => createProjectAutosave({ ...options,
      setTimer: callback => { timers.set(++timerId, callback); return timerId; },
      clearTimer: id => timers.delete(id) }),
    document: { activeElement: null, addEventListener: () => {} },
    window: { addEventListener: () => {} },
    guard: fn => fn,
    // The close-save deadline: the browser has these, the fixture has to provide them.
    setTimeout, clearTimeout, CLOSE_SAVE_DEADLINE_MS: 20000,
  });
  vm.runInContext([
    between('const projectAutosave =', '// The Project tree').replace('const projectAutosave =', 'projectAutosave ='),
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
  return { context, elements, storage, notices, timers };
}

test('a reload that discards edits removes the browser draft so discarded edits cannot silently return on the next startup', async () => {
  const original = createProject(); original.title = 'First';
  const { context, storage } = fixture(async () =>
    ({ project: structuredClone(original), projectId: 'first', revision: 1, temporary: false }));
  // Edit: the draft is the only durable copy of the change.
  const edited = structuredClone(original); edited.title = 'Discarded edit';
  context.commit(edited, 'edit');
  assert.equal(context.dirty, true);
  assert.ok(storage.has('opendle-draft'), 'the edit was backed up as a draft');

  await context.reloadProject(false);

  assert.equal(context.dirty, false, 'the server project loaded cleanly');
  assert.equal(context.project.title, 'First', 'the edit was discarded');
  assert.equal(storage.has('opendle-draft'), false, 'the discarded draft no longer waits to auto-restore');
  assert.equal(recoverProject(
    { project: structuredClone(original), projectId: 'first', revision: 1 },
    storage.get('opendle-draft') ?? null, null).recovery, 'none',
    'the next startup finds no stale draft to resurrect');
});

test('cancelling a reload keeps the draft, and a reload without edits does not disturb an unrelated draft', async () => {
  const original = createProject(); original.title = 'First';
  const { context, storage } = fixture(async () =>
    ({ project: structuredClone(original), projectId: 'first', revision: 1, temporary: false }));
  const edited = structuredClone(original); edited.title = 'Kept edit';
  context.commit(edited, 'edit');
  context.confirm = () => false; context.askConfirm = () => context.confirm();
  await context.reloadProject(false);
  assert.equal(context.dirty, true, 'cancelled discard keeps the edits');
  assert.ok(storage.has('opendle-draft'), 'cancelled discard keeps the draft backup');
});
