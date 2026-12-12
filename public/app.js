import { createProject, validateProject, cloneProjectData, cloneProjectForEdit, newId, removeEntities, eventConditions, updateAsset, ENTITY_TYPES, CAMERA_DEFAULTS,
  gameVersionOf, isGameVersion } from '/shared/project.js';
import { createPath, createPathPoint, samplePath, pathLength, pathPointLabel, pathPointName, pathReferences, removePath, removePathPoint, routesForEntity, pathHandle, pathSteps, bakePathRamp, PATH_SINE_DEFAULTS } from '/shared/paths.js';
import { createRuntime, stepRuntime, lookPlayer, wallSegments, distanceToSegment, setAddonHooks } from '/shared/runtime.js';
import { unsupportedActorActions } from '/shared/actor-runtime.js';
import { readWad } from '/shared/wad.js';
import { sectorGeometry, sectorAt } from '/shared/sectors.js';
import { createPreview, entityColors } from './render.js';
import { askText } from './text-prompt.js';
import { undoDepthFor, UNDO_DEEP_GAME_STEPS } from '/shared/undo-depth.js';
import { entityOrigin, hasModelFacing, modelScalePivotOffset, noseAngle } from '/shared/entity-visuals.js';
import { placeModelAtBase, scaleVisualAtPivot } from '/shared/scene-edit.js';
import { doorHeights } from '/shared/doors.js';
import { elevatorHeights, sectorMover, sectorMovers } from '/shared/sector-movers.js';
import { addRamp, bindRampPath, normalizeRamp, syncRampModels, RAMP_DEFAULTS } from '/shared/ramp.js';
import { STANDABLE_NORMAL_Z } from '/shared/source-motion.js';
import { createRampProfileEditor } from './ramp-profile-editor.js';
import { geometryEdges, snapGeometryPoint, snapGeometrySurface, cutLevelGeometry,
  createWallOpening, validateWallOpening, extrudeWallOpening } from '/shared/geometry-cut.js';
import { createGeometryCutTool } from './geometry-cut-tool.js';
import { bundleModel, dataURI, decodeDataURI, meshGLB } from '/shared/gltf.js';
import { terrainEntity, modelBounds } from '/shared/terrain-surface.js';
import { modelAssetTriangles } from '/shared/model-geometry.js';
import { simplifyTriangles } from '/shared/mesh-simplify.js';
import { TRIMESH_TRIANGLE_BUDGET as MODEL_TRIMESH_BUDGET } from '/shared/model-collider.js';
import { holdModelPayload, modelPayloadKey, modelPayloadReady, payloadByFile, referencedModelAssets, releaseModelPayloads,
  setPayloadFetcher } from '/shared/model-payload.js';
import { ensureModelPayloads, missingModelPayloads } from './model-payloads.js';
import { measureAssetBounds, measureAssetForward } from '/shared/model-forward.js';
import { nodeIcon } from './node-icons.js';
import { groupDroppedFiles, readDroppedFiles, IMAGE_KINDS } from './asset-drop.js';
import { skyImageFormat, decodeSkyImage, SKY_IMAGE_ACCEPT } from './sky-textures.js';
import { createSceneEditor } from './scene-editor.js';
import { ShapeUtils, Vector2 } from '/vendor/three/three.module.js';
import { createMaterialPanel } from './material-panel.js';
import { createSkyboxPanel } from './skybox-panel.js';
import { createTerrainPanel } from './terrain-panel.js';
import {
  cloneEntitiesForPaste, entityGroups, groupEntities, groupOf, leaveGroup, membersOf, ungroup,
} from '/shared/entity-groups.js';
import { requestMouseLock } from './pointer-lock.js';
import { fullscreenWithEscapeLock } from '/shared/escape-lock.js';
import { formDrag } from '/shared/gizmo-math.js';
import { commandRow, openCommandDialog, openNodeEventSheet } from './event-sheet.js';
import { TRIGGER_CONDITIONS } from '/shared/events.js';
import { installEventSheetKeys } from './event-sheet-keys.js';
import { LEVEL_VIEWS, LEVEL_VIEW_LABELS, LEVEL_VIEW_SIZE, applyLevelView, levelView } from '/shared/level-view.js';
import { appendFormattedComment, commentText } from './comment-format.js';
import { WATER_SHADER_NAME, effectStarter, shadertoyFromDownload as readShadertoyJson, shadertoyStarter, waterDefaults, waterShaderId } from '/shared/shaders.js';
import { libraryShader, libraryShadersOfKind, setShaderLibrary, shaderFromLibrary } from '/shared/shader-library.js';
import { projectIds } from '/shared/project-ids.js';
import { WATER_DEFAULTS, waterFromPreset, waterPresets, waterSettings } from '/shared/water.js';
import { draftProject, projectDraftTooLarge, recoverProject, writeProjectDraft } from './project-recovery.js';
import { createProjectAutosave } from './project-autosave.js';
import { eventBranch, eventDepth, moveAction, moveCondition, moveEventBranch, moveEventBranchBeside,
  removeEventBranch, removeEventSheet, setEventParent, setEventObjectContext, eventScope } from '/shared/events.js';
import { editInline, installRowDrag } from './row-drag.js';
import { ENGINE_CONDITIONS, ENGINE_ACTIONS, INPUT_KEYS, engineCommand, engineCommands, defaultEngineCommand, installEngineScripts, knownCommandTypes } from '/shared/engine-script.js';
import { addonCommands } from '/shared/addons.js';
import { createScriptletRegistry } from '/shared/scriptlets.js';
import { createHUDEditor } from './hud-editor.js';
import { createHUDView } from './hud-view.js';
import { WEAPONS } from '/shared/player-state.js';
import { createAgentWindow } from './agent.js';
import { LIGHTING_DEFAULTS, LIGHTING_MODES, LIGHTING_LIMITS, normalizeLighting, lightingSummary } from '/shared/lighting.js';
import { clearFlashlight, flashlightConfig, setFlashlight } from '/shared/flashlight.js';
import { CAMERA_PROJECTIONS, CAMERA_KEEP_ASPECT, CAMERA_LIMITS, cameraSummary } from '/shared/camera-settings.js';
import { readServiceResponse } from './service-response.js';
import { requestWithSession } from './service-session.js';
import { createAudioPlayer } from './audio.js';
import { encodeSound } from '/shared/sound.js';
import { embedVideoFile, isImageAsset } from '/shared/media-assets.js';
import { nodeSignals } from '/shared/signals.js';
import { importedGameplayGaps } from './gameplay-readiness.js';
import { createActorsPanel } from './actors-panel.js';
import { createScriptsPanel } from './scripts-panel.js';
import { openScriptEditor } from './script-editor.js';
import { createStudioWindows } from './windows.js';
import { createFrameBudget } from '/shared/perf.js';
import { LIMITS } from '/shared/limits.js';
import { INSTANCE_PICKABLE_TYPES } from '/shared/instance-properties.js';

const ARCHIVE_LIMIT = LIMITS.archiveBytes;
import { createPlaytestLogger } from './playtest-log.js';
import { createPlaceholderLog } from './placeholder-log.js';
import { createAcsHud } from './acs-hud.js';
import { createPlaytestLogPanel } from './playtest-log-panel.js';
import { createTimesheetPanel } from './timesheet-panel.js';
import { createAddonsPanel } from './addons-panel.js';
import { createShaderEnginePanel } from './shader-engine-panel.js';
import { createAddonHost } from './addons-host.js';
import { alignModelToRoute, driveRouteTimesheet } from '/shared/timesheet-recipe.js';
import { installGameMenu } from '/shared/game-menu.js';
import { installDefaultHUD, hudScreens, MAIN_HUD_SCREEN, recordHUDFrame } from '/shared/hud.js';
import { MAX_ARRAYS, MAX_ARRAY_CELLS, arrayReferences, removeArray, setArray } from '/shared/arrays.js';
import { MAX_DICTIONARIES, MAX_DICTIONARY_KEYS, createDictionary, dictionaryReferences, isDictionaryKey,
  isDictionaryName, removeDictionary } from '/shared/dictionaries.js';
import { upgradePickupReach, installDroppedPickupRules } from '/shared/doom-hud.js';
import { upgradeCrusherRules } from '/shared/doom-specials.js';
import { upgradeSurfAirAccelerate } from '/shared/source-motion.js';
import { suggestedArea, ZONE_AREA } from '/shared/areas.js';
import { captureScene, placeSceneInstance, replaceObjectsWithScene, sceneIsEmpty, newScene } from '/shared/scenes.js';
import { layoutEntityIds, layoutSelection, sceneInstanceOf, upgradeSceneInstances } from '/shared/entity-groups.js';
import { transformSelection } from '/shared/scene-edit.js';
import { translateJoints } from '/shared/joints.js';
import { createSceneObjectEditor } from './scene-object-editor.js';
import { contextMenu, closeContextMenu } from './context-menu.js';
import { applyNodeFile, parseNodeFile, planNodeFileInstall, exportNodeFile, layoutContainer, nodeFileName } from '/shared/node-file.js';
import { askObjectExport, downloadNodeFile } from './export-object.js';
import { askDeleteObject } from './delete-object.js';
import { entityReferences, referenceLabel } from '/shared/references.js';
import { assetUsage, removeAsset } from '/shared/asset-removal.js';
import { addCollisionNode } from '/shared/scene-nodes.js';
import { addEmptyLevel, uniqueLevelId } from '/shared/game-levels.js';
import { COLLISION_MODE_LABELS } from '/shared/model-collision.js';
import { openAssetPicker, PICTURE_KINDS, MODEL_KINDS } from './asset-picker.js';
import { captureModelPreview, modelPreviewAllowed } from './model-thumbnail.js';
import { createPixiEditor, isEditableImage, PIXIEDITOR_KINDS } from './pixieditor.js';
import { RENDER_RESOLUTIONS } from '/shared/render-resolution.js';
import { installIntermission } from '/shared/intermission.js';
import { GAME_SETTINGS, GAME_SETTINGS_VERSION, gameSettings, migrateGameSettings, bindKey, mappedKeys, validBinding,
  setGameScreen, changeSetting, verticalFov } from '/shared/game-settings.js';
import { capsLockState } from '/shared/caps-lock.js';
import { askConfirm } from './confirm-action.js';
import { isAutomationSearch } from '/shared/automation-mode.js';
import { controllerSnapshot, gamepadLook, playRumble, readGamepads, rumbleEffect, stopRumble } from '/shared/gamepad.js';
import { statusBarHidden } from '/shared/game-view.js';
import { engineTweaks, splitEngineTweaks, VIRTUAL_MESH_SETTINGS } from '/shared/engine-tweaks.js';
import { cloneForLevelSwitch, selectGameLevel, stripInactiveLevels, levelData, gameLevelAssetIds } from '/shared/game-levels.js';
import { parseIdTechMap, projectFromIdTechMap, applyIdTechMap } from '/shared/idtech-map.js';
import { requireLicenseAgreement } from './license-agreement.js';
import { gameSaveIdentity, captureGameSave, restoreGameSave } from '/shared/save-game.js';
import { weaponScriptRules } from '/shared/weapon-script.js';
import * as gameSaves from './game-saves.js';
import { saveFileDocument, serializeSaveFile, parseSaveFile, saveFileName } from '/shared/save-files.js';
import { installSplitters } from './splitters.js';
import { installAutomationHooks } from './automation.js';
import { bakeWorldGlb } from '/shared/world-bake.js';
import { viewAxes as sharedViewAxes, projectWorld as sharedProjectWorld, unprojectWorld as sharedUnprojectWorld,
  viewDeltaToWorld as sharedViewDelta,
  brushBoundsFromView as sharedBrushBoundsFromView, snapViewPoint } from '/shared/brush-view.js';
import { alignWorldSelection, distributeWorldSelection, flipWorldSelection,
  lockWorldEntities, unlockWorldEntities, worldLayers,
  createWorldLayer, setWorldLayer, assignWorldLayer, LAYER_BLEND_MODES } from '/shared/world-tools.js';
import {
  createBoxBrush, createWedgeBrush, brushGeometry, brushPolygons, brushBounds, brushVertices, isWaterBrush, setBrushKind,
  moveBrush, moveBrushFaces, moveBrushVertices, moveBrushEdges, brushEdgeIndexes, editBrushMesh, extrudeBrushFace, clipBrush, clipPlaneFromView, subtractBrush,
  mergeBrushes, hollowBrush, duplicateBrush, removeBrushes, setBrushFaceMaterial,
  setBrushFacePosition, facePlane, facesOf, brushSurfaceAt, setBrushesVisible, isInvisibleBrush,
} from '/shared/brushes.js';
import { assignMaterial } from '/shared/materials.js';

const $ = id => document.getElementById(id);
$('asset-dock').append($('assets-panel'));
$('assets-panel').hidden = false;
// PBR materials live beside the asset library: the maps are assets, and the material is the record
// that says which is which.
const materialBrowser = document.createElement('section');
materialBrowser.id = 'material-browser';
$('assets-panel').append(materialBrowser);
let materialPanel = null;
let project, token, revision = 0, dirty = false, selection = null, editVersion = 0;
/** The link to the other windows; null until `start` has run, so an early render stays quiet. */
let studioWindows = null;
const scriptletLibrary = createScriptletRegistry();
let scriptletsLoading = false, scriptletsLoaded = false, scriptletLoadError = '';
// The stored project this document belongs to. Null means the document has no file of
// its own yet (a new project, an import that was never stored, a restored draft), which
// is what decides whether Save updates the open project or stores a new one.
let projectId = null;
/**
 * The payloads the local server already holds as files, by their data URL.
 *
 * A save names the file an asset's bytes are already in instead of posting the bytes again: the
 * 206 MB model in a real project is 289 MB of base64, and putting that in the save request made
 * every automatic save both too large to accept and expensive enough to take the renderer down
 * while an object was being dragged. A payload that is not in here is new or changed, and its
 * bytes are uploaded once before the document is sent.
 */
const storedPayloadSrc = new Set();
let documentGeneration = 0, documentSession = {}, projectOperationBusy = false;
/**
 * Automation mode, opened by the desktop shell with `--automation-port` (it adds `automation=1`).
 * It starts from a blank project instead of the stored campaign and never autosaves, so a test run
 * is fast, deterministic and cannot add anything to the author's project library.
 */
const automationMode = isAutomationSearch(location.search);
const automationErrors = [];
/** The last completed 2D drag, so a scenario can explain a surprising result instead of guessing. */
let automationLastDrag = null;
if (automationMode) {
  window.addEventListener('error', event => automationErrors.push(String(event.message || event.error || 'error')));
  window.addEventListener('unhandledrejection', event =>
    automationErrors.push(`unhandled rejection: ${String(event.reason?.message || event.reason)}`));
}
let projectOperationPending = null;
const projectAutosave = createProjectAutosave({
  isDirty: () => Boolean(project && dirty),
  isBusy: () => automationMode || projectOperationBusy || Boolean(liveEditState),
  save: async () => {
    while (projectOperationPending) await projectOperationPending;
    if (dirty) await saveProject();
  },
  onError: error => status(`Automatic save failed: ${String(error?.message || 'unknown error').replace(/[.\s]+$/, '')}. `
    + 'Your edits are still open; retry Save or export a backup before closing.', true),
});
// The Project tree lists timelines, but the tree can be drawn before the timeline panel exists;
// this flag is what stops the first render from reading a binding that has not been set yet.
let timesheetPanelBuilt = false;
let cutTool = null, cutEdges = [], cutEdgesProject = null;
function geometryCutActive() { return toolMode() === 'cut'; }
function cuttingEdges() {
  if (cutEdgesProject !== project) { cutEdgesProject = project; cutEdges = geometryEdges(project); }
  return cutEdges;
}
function mapCutPoint(point) {
  const state = cutTool?.state, tolerance = 12 / camera.zoom;
  if (state?.mode === 'wall-shape') return null;
  if (state?.mode === 'shape') {
    if (state.plane && Math.hypot(point.x - state.plane.x, point.y - state.plane.y) <= tolerance)
      return { ...state.plane, kind: 'close' };
    return snapGeometrySurface(mapSectors, point, { sectorId: state.plane?.sectorId, surface: state.surface,
      tolerance, grid: Number($('grid').value) });
  }
  return snapGeometryPoint(project, point, { tolerance: 12 / camera.zoom, grid: Number($('grid').value), edges: cuttingEdges(), sectors: mapSectors });
}
// Addons: the host that runs their scripts, the panel that manages them, and the tabs and menu
// buttons they asked for. The host owns the scripts; the maps here own their DOM, so switching an
// addon off can take its tab away again.
let addonHost = null, addonsPanel = null;
const addonTabs = new Map(), addonMenuButtons = new Map();

/** A tab an addon added: its button in the strip and its panel beside the editor's own. */
function registerAddonTab(entry) {
  const existing = addonTabs.get(entry.id);
  if (existing) { existing.render = entry.render; return; }
  const button = document.createElement('button');
  button.dataset.tab = entry.id;
  button.textContent = entry.label;
  button.title = `Added by the addon ${entry.addonId || 'unknown'}`;
  document.querySelector('.document-tabs')?.append(button);
  const panel = document.createElement('section');
  panel.id = entry.panelId;
  panel.className = 'panel';
  panel.hidden = true;
  $('addons-panel')?.parentElement?.append(panel);
  button.addEventListener('click', () => showTab(entry.id));
  addonTabs.set(entry.id, { ...entry, button, panel });
}

/** A button an addon asked for in the top-left menu, where everything that is not a document lives. */
function registerAddonMenuButton(entry) {
  const existing = addonMenuButtons.get(entry.addonId + ':' + entry.label);
  if (existing) existing.run = entry.run;
  const button = document.createElement('button');
  button.textContent = entry.label;
  button.title = `Added by the addon ${entry.addonId || 'unknown'}`;
  button.addEventListener('click', () => {
    try { entry.run(); } catch (error) { status(`Addon "${entry.label}" failed: ${error.message}`, true); }
  });
  const menu = $('file-menu');
  menu?.insertBefore(button, menu.querySelector('.project-picker') || null);
  // The addon id travels with the entry: switching one addon off removes its button and nobody else's.
  addonMenuButtons.set(entry.addonId + ':' + entry.label, { button, run: entry.run, addonId: entry.addonId });
}

/**
 * Takes the UI an addon put on the page away again.
 *
 * With no id every addon's pieces go, which is what a project switch needs. With an id only that
 * addon's do: switching one addon off must not empty the tabs and menu buttons of the others.
 */
function clearAddonUi(addonId = null) {
  const mine = entry => addonId === null || entry.addonId === addonId;
  for (const [key, entry] of addonTabs) {
    if (!mine(entry)) continue;
    // A tab that is open when its addon goes would leave an empty panel behind.
    const wasOpen = entry.button.classList.contains('active');
    entry.button.remove();
    entry.panel.remove();
    addonTabs.delete(key);
    if (wasOpen) showTab('addons');
  }
  for (const [key, entry] of addonMenuButtons) {
    if (!mine(entry)) continue;
    entry.button.remove();
    addonMenuButtons.delete(key);
  }
}
// A temporary project is the stored copy of an import: it reopens next time but the next
// import replaces it, so the badge says so instead of "Saved".
let projectTemporary = false;
const badgeText = () => dirty ? 'Unsaved' : projectTemporary ? 'Temporary' : 'Saved';
let history = [], future = [], loadedWad = null, runtime = null;
let scriptScope = '$all';
const collapsedGroups = new Set(), collapsedEvents = new Set();
const openSpriteClips = new Set();
let previewRenderer = null, previewLoading = false, mapSectors = [];
// The path the Draw path tool is extending: the next click adds to it rather than starting a
// second route on top of the first. Cleared when the tool changes or the path is finished.
let activePathId = null;
/**
 * What the Tool box means for a pointer gesture.
 *
 * The box lists the object tools as well ("Form", "Scale object"…), because that is where a
 * mapper looks for a tool. Choosing one only picks which transform a drag *is* — the gizmo or a
 * grip does the work — so for placing and selecting they all behave as Select.
 */
function toolMode() {
  const value = $('tool').value;
  return value.startsWith('transform:') ? 'select' : value;
}
/** The transform mode the Tool box is currently asking for, or null when it is not one. */
function toolTransform() {
  const value = $('tool').value;
  return value.startsWith('transform:') ? value.slice('transform:'.length) : null;
}
let previewGeneration = 0;
let audioPlayer = null, audioContext = null, hudWarningShown = false, musicReported = false;
let settingsRevision = -1, settingsStorageKey = '';
let hudView = null, acsHud = null, acsHost = null, previewProject = null, hudCursorActive = false;
/** Whether the playtest owns the mouse: the capture survives a level change, as in the game. */
let lockWanted = false;
let previewPointerLocked = false, previewUnlockPending = false, previewEscapeDown = false, previewEscapeReleased = false;
let saveIdentityVersion = -1, saveIdentityPromise = null, previewSaveIdentity = '', saveBusy = false;
/** Saves run one at a time; a rule that asks for two of them gets both, in order. */
let saveQueue = Promise.resolve();
let lookDrag = null, draggedLook = false;
let wadImport = null;
let packageSource = null, packageInspection = null, packageBusy = false, packageController = null;
let engineVersion = '';
let sceneMode = '2d', sceneEditor = null, sceneProject = null, sceneLoading = false, scenePose = null;
let sceneLoadingDone = Promise.resolve();
// Scene objects open in their own editor, the way Godot opens a scene in a tab. The
// list of open ids is what the tab strip shows; the active one is edited below.
let sceneObjectEditor = null, openSceneIds = [], activeSceneId = null;
const camera = { x: 0, y: 0, zoom: 1 };
let mapProjection = 'xy';
// TrenchBroom edits a brush as a whole, or one of its faces, or one of its corners. The mode is
// a property of the brush tools rather than a separate editor, so it lives beside the view.
let brushMode = 'object';
/** The kind the next drawn brush becomes, set by "Draw water body" and cleared after one brush. */
let pendingBrushKind = null;
/** A clip in progress: the brush, and the line drawn so far in the 2D view. */
let clipDraft = null;
let meshKnifeDraft = null;
const keys = new Set(), pressed = new Set();
const canvas = $('map'), ctx = canvas.getContext('2d');
let drag = null, mapNeedsDraw = true;
let marquee = null;
// Panel edges are draggable and remembered per browser; the 2D map only repaints
// when it is told its drawing buffer changed size, so every resize redraws it.
const splitters = installSplitters({
  // The scene editor's own columns are fitted to the panel that holds them.
  measure: () => document.getElementById('scene-editor-body')?.clientWidth || null,
  onStart: key => {
    const dock = $('asset-dock');
    if (key !== 'assets' || !dock.classList.contains('expanded')) return;
    // Grabbing an expanded asset browser continues from its on-screen height.
    splitters.set('assets', Math.round(dock.getBoundingClientRect().height), { save: false });
    setAssetExpanded(false);
  },
  onChange: () => { mapNeedsDraw = true; },
});
// Construct-style reordering: drag a rule by its grip to change execution order,
// drop onto the middle of another rule to make it a sub-event, and drag conditions or
// actions inside a rule the same way.
/** A rule and its sub-events with fresh ids, ready to be inserted somewhere else. */
function duplicateEventBranch(events, sourceId) {
  const ids = eventBranch(events, sourceId);
  const originals = events.filter(item => ids.has(item.id));
  const mapping = new Map(originals.map(item => [item.id, newId('event')]));
  return originals.map(item => {
    const copy = structuredClone(item);
    copy.id = mapping.get(item.id);
    if (copy.parentId && mapping.has(copy.parentId)) copy.parentId = mapping.get(copy.parentId);
    if (copy.name) copy.name = `${copy.name} copy`;
    return copy;
  });
}

installRowDrag($('event-list'), {
  onDrop: (source, target, position) => {
    if (source.kind === 'event') {
      if (source.duplicate) {
        edit(next => {
          const copies = duplicateEventBranch(next.events, source.id);
          const targetBranch = eventBranch(next.events, target.id);
          const at = position === 'before' ? next.events.findIndex(item => item.id === target.id)
            : next.events.findLastIndex(item => targetBranch.has(item.id)) + 1;
          if (position === 'inside') copies[0].parentId = target.id;
          next.events.splice(at, 0, ...copies);
        }, 'Rule duplicated');
        return;
      }
      edit(next => {
        if (position === 'inside') setEventParent(next, source.id, target.id);
        else moveEventBranchBeside(next, source.id, target.id, position);
      }, position === 'inside' ? 'Rule indented under another' : 'Rule order changed');
      return;
    }
    edit(next => {
      const event = next.events.find(item => item.id === source.id);
      if (source.duplicate) {
        // A copied condition or action lands next to the one it was dropped on. Conditions live as
        // the rule's first one plus the rest, so the copy is placed in that one list and written
        // back — which also keeps "first condition" meaningful when the copy lands at the top.
        const at = position === 'before' ? target.index : target.index + 1;
        if (source.kind === 'condition') {
          const list = eventConditions(event);
          list.splice(at, 0, structuredClone(list[source.index]));
          event.condition = list[0];
          event.conditions = list.slice(1);
        } else {
          event.actions.splice(at, 0, structuredClone(event.actions[source.index]));
        }
        return;
      }
      if (source.kind === 'condition') moveCondition(event, source.index, target.index);
      else moveAction(event, source.index, target.index);
    }, source.duplicate ? `${source.kind === 'condition' ? 'Condition' : 'Action'} duplicated`
      : source.kind === 'condition' ? 'Condition order changed' : 'Action order changed');
  },
  onError: error => status(error.message, true),
});
// Scanning every actor state is cheap but not free, so the report is cached until
// the actor table or the map placements change.
const actorGapCache = new WeakMap();
function actorActionGaps() {
  const actors = project.actors || [], entities = project.map?.entities || [];
  const cached = actorGapCache.get(actors);
  if (cached && cached.entities === entities) return cached.gaps;
  const gaps = unsupportedActorActions(project);
  actorGapCache.set(actors, { entities, gaps });
  return gaps;
}
const actorsPanel = createActorsPanel({
  list: $('actor-list'), summary: $('actors-summary'), gaps: $('actors-gaps'), search: $('actor-search'), filter: $('actor-filter'),
  form: $('actor-form'), title: $('actor-title'), fields: $('actor-fields'), states: $('actor-states'),
}, { actors: () => project.actors || [], edit: editActors, unsupported: actorActionGaps });
materialPanel = createMaterialPanel({
  root: materialBrowser, project: () => project, edit, status, api, applyToSelection: applyMaterialToSelection,
});
const terrainPanel = createTerrainPanel({
  root: $('terrain-panel'), project: () => project, edit, status, addModel: placeTerrainModel,
  loadModel: asset => fetchModelBytes(asset),
});
const skyboxPanel = createSkyboxPanel({
  root: $('skybox-panel'), project: () => project, edit, status,
  // The tab imports through the editor's own image path, so a `.dds`, `.hdr`, `.exr`, `.tga` or
  // `.tiff` sky keeps its bytes exactly as the Assets tab would have kept them.
  importSky: files => importImageFiles(files, 'sky'),
});
const playtestLogPanel = createPlaytestLogPanel({
  directory: $('log-directory'), totals: $('log-totals'), list: $('log-list'), detail: $('log-detail'),
  refresh: $('log-refresh'), clear: $('log-clear'),
}, {
  list: () => api('/api/playtest/logs'),
  read: session => api(`/api/playtest/logs/${encodeURIComponent(session)}`),
  clear: () => api('/api/playtest/logs', { method: 'DELETE' }),
  status: message => status(message, true),
});
const scriptsPanel = createScriptsPanel({
  list: $('script-list'), detail: $('script-detail'), summary: $('scripts-summary'),
  specials: $('script-specials'), search: $('script-search'),
}, {
  project: () => project,
  edit,
  openEditor: openScriptEditor,
  detach: key => studioWindows?.openDialog('script-editor', { key }),
  status: (text, isError) => status(text, isError),
});
// Addons: the host runs their scripts, the panel manages them. Both read the live project and edit
// through the same validated path a click in the editor takes.
addonHost = createAddonHost({
  project: () => project,
  edit: (fn, label) => edit(fn, label),
  status: (text, isError) => status(text, isError),
  refresh: () => render(),
  registerTab: registerAddonTab,
  registerMenuButton: registerAddonMenuButton,
  resetUi: clearAddonUi,
  showTab: tab => showTab(tab),
  // The page has the project, the service serves the script: staging hands the files over so an
  // addon works the moment it is installed, before anything is saved.
  stage: addon => api('/api/addons/stage', { method: 'POST', body: JSON.stringify({ id: addon.id, files: addon.files }) }),
});
addonsPanel = createAddonsPanel({
  intro: $('addons-intro'), toolbar: $('addons-toolbar'), preview: $('addons-preview'), list: $('addons-list'),
}, {
  project: () => project,
  edit: (fn, label) => edit(fn, label),
  status: (text, isError) => status(text, isError),
  // No content-type here: the session helper sets it, and two spellings of the same header make
  // Node drop the body into an unparsed request.
  fetchAddon: url => api('/api/addons/fetch', { method: 'POST', body: JSON.stringify({ url }) }),
  host: addonHost,
});

const shaderEnginePanel = createShaderEnginePanel($('shader-engine'), {
  project: () => project, edit,
  // The library's full-screen shaders, listed in the tab they belong to.
  screenShaders: () => libraryShadersOfKind('screen'),
  applyScreenShader: entry => edit(next => {
    next.environment.shaderId = installLibraryShader(next, entry.folder);
  }, `${entry.name} applied over the frame`),
});

const hudEditor = createHUDEditor($('hud-editor'), {
  project: () => project, edit, script: openHUDScript, error: message => status(message, true),
  openInPixiEditor: asset => pixiEditor.open(asset),
});


// Playtest failures are written to a log folder as they happen, because they are
// invisible once the tab closes. Every error path in this file funnels through
// status() or guard(), so wiring those two covers the editor; the runtime's own
// collectors are drained in the frame loop.
const playtestLog = createPlaytestLogger({
  send: ({ session, header, entries }, { keepalive } = {}) => api('/api/playtest/logs', {
    method: 'POST', body: JSON.stringify({ session, header, entries }), ...(keepalive ? { keepalive: true } : {}),
  }),
});
playtestLog.attach(window);
// Objects drawn as grey placeholders are written to their own folder: a view that looks
// wrong is usually a content gap, and the list of gaps names each object and where it is.
const placeholderLog = createPlaceholderLog({
  send: ({ session, header, entries }, { keepalive } = {}) => api('/api/placeholder/logs', {
    method: 'POST', body: JSON.stringify({ session, header, entries }), ...(keepalive ? { keepalive: true } : {}),
  }),
});
let placeholderTimer = null;
function flushPlaceholders(mode = 'game', keepalive = false) {
  const view = mode === 'editor' ? sceneEditor : previewRenderer;
  const report = view?.placeholderReport?.();
  if (!report?.length) return Promise.resolve(0);
  const level = mode === 'editor' ? project?.game?.active || project?.title : runtime?.levelName || previewProject?.game?.active;
  return placeholderLog.flush(report, { mode, level: level || '', project: (mode === 'editor' ? project : previewProject)?.title || '', keepalive })
    .catch(() => 0);
}
function watchPlaceholders() {
  if (placeholderTimer) clearInterval(placeholderTimer);
  placeholderTimer = setInterval(() => {
    flushPlaceholders('game');
    if (sceneEditor && sceneMode === '3d') flushPlaceholders('editor');
  }, 4000);
}
window.addEventListener('pagehide', () => { flushPlaceholders('game', true); flushPlaceholders('editor', true); });
// The 3D editor has no play session to hang the report on, so the watcher starts with the
// page; it does nothing until a view has something to report.
watchPlaceholders();
function status(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
  if (error) playtestLog.error('editor', message);
}
function guard(fn) {
  return async (...args) => {
    try { await fn(...args); }
    catch (error) { playtestLog.error('editor', error.message, { stack: error.cause?.stack || error.stack }); status(error.message, true); }
  };
}
async function api(path, options = {}) {
  let response;
  try {
    const result = await requestWithSession(path, options, token);
    response = result.response; token = result.token;
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error(`Cannot reach the OpenDLE local service at ${location.origin}. Start npm start and open its URL, then retry. (${error.message})`);
  }
  return readServiceResponse(response, path);
}
function draftTooLarge() {
  return projectDraftTooLarge(project);
}
let draftSkipNoted = false;
function persistDraft() {
  // A detached window is a view: the main window owns the browser draft, and a second writer would
  // overwrite it with a copy that is missing whatever the other window changed.
  if (globalThis.__opendleWindows?.isMain === false) return;
  projectAutosave.schedule();
  if (draftTooLarge()) {
    if (!draftSkipNoted) {
      draftSkipNoted = true;
      status('Browser draft backup is off for this large project. Changes are saved automatically to the local project folder.');
    }
    return;
  }
  try {
    writeProjectDraft(localStorage, project, { baseRevision: revision, projectId });
  }
  catch (error) { status(`Edit kept in memory, but browser backup failed: ${error.message}. Save or export now.`, true); }
}
// Rings are recomputed only when the geometry changed: clicking around the layout, or
// an edit that leaves the walls alone, re-renders without walking every sector.
let sectorGeometryCache = { project: null, walls: null, sectors: [] };
function liveSectorGeometry(target) {
  if (sectorGeometryCache.project === target && sectorGeometryCache.walls === target.map.walls &&
    sectorGeometryCache.vertices === target.map.vertices) return sectorGeometryCache.sectors;
  const sectors = sectorGeometry(target);
  sectorGeometryCache = { project: target, walls: target.map.walls, vertices: target.map.vertices, sectors };
  return sectors;
}
function render() {
  const gaps = importedGameplayGaps(project);
  $('gameplay-warning').hidden = !gaps.length;
  $('gameplay-warning-text').textContent = gaps.length
    ? `This imported project is missing ${gaps.join(', ')}. Restarting the service does not update saved projects. Reimport the WAD to install current gameplay and artwork; export custom edits first. Reimport is undoable and does not save automatically.`
    : '';
  mapSectors = liveSectorGeometry(project);
  if (!['$all', '$scene'].includes(scriptScope) && !project.map.entities.some(entity => entity.id === scriptScope) &&
    !project.eventSheets?.some(sheet => scriptScope === `$sheet:${sheet.id}`)) scriptScope = '$all';
  $('title').value = project.title;
  $('game-level-label').hidden = !project.game;
  $('game-level').replaceChildren(...(project.game?.levels || []).map(level =>
    new Option(`${level.id} — ${level.name}`, level.id, false, level.id === project.game.active)));
  const currentLevel = project.game?.levels.find(level => level.id === project.game.active);
  for (const [id, value, ending] of [['game-entry-level', project.game?.entry, false],
    ['game-next-level', currentLevel?.next, true], ['game-secret-level', currentLevel?.secretNext, true]]) {
    $(id).replaceChildren(...(ending ? [new Option('End campaign', '', false, !value)] : []),
      ...(project.game?.levels || []).map(level => new Option(`${level.id} — ${level.name}`, level.id, false, level.id === value)));
  }
  $('project-name').textContent = project.title;
  renderLayoutTree();
  renderSceneObjects();
  renderTimesheetTree();
  // Undo, a rename from the tree or a delete has to reach the timeline that is on screen; the panel
  // is only rebuilt when its tab is the visible one, like the scene editor.
  if (timesheetPanelBuilt && $('timesheet-panel')?.hidden === false) timesheetPanel.render();
  // Undo, redo and edits made elsewhere change scene objects too, and the editor is
  // only re-drawn while it is the visible panel.
  if (!$('scene-panel').hidden) sceneObjectEditor?.render();
  $('dirty').textContent = badgeText();
  // A detached window shows one panel; a render rebuilds the tab strip, so the chrome is
  // re-applied here rather than only once at start.
  globalThis.__opendleWindows?.applyChrome();
  // Every way the project can change — an edit, undo, redo, a live drag, a reload, a level switch —
  // ends here, so this is the one place that keeps the running addon scripts in step with the
  // project's list. It is a signature comparison unless the set of enabled addons actually moved.
  void addonHost.sync().catch(error => status(`Addon scripts could not be updated: ${error.message}`, true));
  $('undo').disabled = history.length === 0;
  $('redo').disabled = future.length === 0;
  renderEntities();
  // Every path that changes the selection ends in render(), so the transform list is kept in
  // step here rather than in each of them.
  syncTransformModes();
  renderInspector();
  renderEvents();
  renderEnvironment();
  renderAssetsIfChanged();
  materialPanel?.render();
  // The scriptlet cards report how many rules they have installed, so undo and
  // redo have to refresh them too, not only opening the tab.
  if (!$('scriptlets-panel').hidden) renderScriptlets();
  // The HUD designer rebuilds its whole stage; only do that when it is visible.
  if (!$('shaders-panel').hidden) shaderEnginePanel.render(message => status(message, true));
  if (!$('hud-panel').hidden) hudEditor.render();
  if (!$('actors-panel').hidden) actorsPanel.render();
  if (!$('scripts-panel').hidden) scriptsPanel.render();
  if (!$('timesheet-panel').hidden) timesheetPanel.render();
  $('map-stats').textContent = `${project.map.vertices.length} vertices / ${project.map.walls.length} walls / ${project.map.entities.length} objects / ${project.map.sectors?.length || 0} sectors`;
  mapNeedsDraw = true;
  // Editing geometry in 3D must stay interactive: update the existing scene in
  // place instead of disposing the renderer and reloading every texture.
  // A model the level just started using has to arrive before the scene can draw it, so the scene
  // is rebuilt once it has (`refreshScene` waits for it) instead of being updated without it.
  // A model the level has just started using is fetched and added to the running scene; the scene
  // is only rebuilt when the renderer itself says it cannot take the change (new artwork), because
  // rebuilding re-decodes every model in the level. This used to rebuild for a model too, which is
  // what made placing one model cost a minute and climb the renderer's memory.
  if (sceneMode === '3d' && sceneModelsMissing(project).length) loadModelPayloads();
  if (updateSceneInPlace()) return;
  refreshScene();
}
/**
 * Hands the current document to the running 3D scene, without rebuilding it.
 *
 * Answers whether the scene took it. A model whose bytes are not in memory yet is fetched and the
 * scene asks again when they land (`onModelNeeded` below), so an edit never pays for the whole
 * level being decoded again.
 */
function updateSceneInPlace() {
  if (sceneEditor && (previewLoading || sceneEditor.suspended())) { sceneProject = null; return false; }
  if (sceneMode !== '3d' || !sceneEditor || sceneLoading || !project) return false;
  let synced = false;
  try { synced = sceneEditor.update(project); }
  catch (error) { status(`3D update failed, reloading the scene: ${error.message}`, true); }
  if (synced) sceneProject = project;
  return synced;
}
async function refreshScene() {
  if (sceneMode !== '3d' || sceneLoading || previewLoading || sceneEditor?.suspended() || !project) return;
  if (sceneProject === project && sceneEditor) { sceneEditor.select(withSelectionGroup(selection)); return; }
  sceneLoading = true; $('scene-loading').hidden = false;
  let finishSceneLoading;
  sceneLoadingDone = new Promise(resolve => { finishSceneLoading = resolve; });
  const snapshot = project;
  try {
    await modelsReady(snapshot);
    if (sceneEditor) scenePose = sceneEditor.pose();
    sceneEditor?.dispose(); sceneEditor = null; sceneProject = null;
    const editor = await createSceneEditor($('scene-3d'), snapshot, {
      selection: () => withSelectionGroup(selection),
      select: (value, options = {}) => {
        value = layoutSelection(project, value);
        // Ctrl+click in the 3D view builds a set, the same as it does in the map and the list, so
        // objects can be grouped from the view the mapper is actually looking at.
        const entity = value?.kind === 'entity' ? project.map.entities.find(item => item.id === value.id) : null;
        if (entity && options.additive) {
          selectObject(entity, true);
          sceneEditor?.select(withSelectionGroup(selection));
          return;
        }
        if (value?.kind === 'path' && options.additive) {
          selectPath(value.id, true, { at: value.at });
          sceneEditor?.select(withSelectionGroup(selection));
          return;
        }
        if (value?.kind === 'sector' && options.additive) {
          selectSector(value, true);
          sceneEditor?.select(withSelectionGroup(selection));
          return;
        }
        if (value?.kind === 'sector' && multiSelectionKind === 'sector'
          && multiSelection.length > 1 && multiSelection.includes(value.id)) {
          selection = { ...value };
          lastPrimarySelection = value.id;
          $('sector-surface').value = value.surface || 'floorHeight';
          sceneEditor?.select(withSelectionGroup(selection));
          renderInspector();
          return;
        }
        if (['brush', 'brushFace', 'brushVertex', 'brushEdge'].includes(value?.kind) && options.additive) {
          selectBrushLike(value, true);
          sceneEditor?.select(withSelectionGroup(selection));
          return;
        }
        if (['brush', 'brushFace', 'brushVertex', 'brushEdge'].includes(value?.kind) && multiSelectionKind === value.kind
          && multiSelection.length > 1 && multiSelection.includes(selectionKey(value))) {
          // Pressing a member of the set keeps it, so the arrows move all of it.
          selection = value.kind !== 'brush'
            ? { ...value, ...(selection?.componentScope ? { componentScope: selection.componentScope } : {}) }
            : { kind: 'brush', id: value.id };
          lastPrimarySelection = selectionKey(selection);
          sceneEditor?.select(withSelectionGroup(selection));
          renderInspector();
          return;
        }
        if (value?.kind === 'path' && multiSelectionKind === 'path' && multiSelection.length > 1 && multiSelection.includes(value.id)) {
          selectPath(value.id, false, { at: value.at, keepSet: true });
          sceneEditor?.select(withSelectionGroup(selection));
          return;
        }
        if (entity && multiSelection.length > 1 && multiSelection.includes(entity.id)) {
          // The press landed on a member of the set: keep the set, so the next drag carries all
          // of it, and let the object under the pointer take the arrows.
          selectObject(entity, false, { keepSet: true });
          sceneEditor?.select(withSelectionGroup(selection));
          return;
        }
        selection = value ? { ...value } : null;
        if (selection) delete selection.group;
        multiSelection = MULTI_KINDS.has(value?.kind) ? [selectionKey(value)] : [];
        multiSelectionKind = MULTI_KINDS.has(value?.kind) ? value.kind : null;
        lastPrimarySelection = MULTI_KINDS.has(value?.kind) ? selectionKey(value) : null;
        if (value?.kind === 'sector') $('sector-surface').value = value.surface || 'floorHeight';
        syncTransformModes();
        renderInspector(); sceneEditor?.select(withSelectionGroup(selection));
        renderEntities();
      },
      edit, error: message => status(message, true),
      live: (fn, message) => liveApply(fn, message),
      liveFinish: (message, options) => liveFinish(message, options),
      remapVertices: vertices => { restoreBrushVertexSelection(vertices); render(); },
      remapEdges: edges => { restoreBrushEdgeSelection(edges); render(); },
      marqueeStart: () => {
        syncMultiSelection();
        return { selection: selection ? structuredClone(selection) : null, keys: [...multiSelection],
          kind: multiSelectionKind, primary: lastPrimarySelection,
          scope: [...new Set([...(selection?.componentScope || []), ...selectedBrushIds()])] };
      },
      marqueeCandidates: map3dMarqueeCandidates,
      marqueeUpdate: updateMap3dMarquee,
      marqueeCancel: snapshot => {
        selection = snapshot.selection;
        multiSelection = snapshot.keys;
        multiSelectionKind = snapshot.kind;
        lastPrimarySelection = snapshot.primary;
        render();
      },
      grid: () => Number($('grid').value),
      engineSettings: () => readEngineTweaks(),
      modelNeeded: () => {
        // The renderer wants a model it has no bytes for: fetch them, then hand the document over
        // again so it lands in the running scene. Once per edit — a model whose file cannot be read
        // must not turn into a fetch loop.
        if (payloadRetryVersion === editVersion) return;
        payloadRetryVersion = editVersion;
        void loadModelPayloads().then(() => { updateSceneInPlace(); });
      },
      modelLost: (id, message) => {
        // A model the running scene drew without its pictures is a black shape for as long as it is
        // not decoded again, which is exactly what reopening the editor did. One rebuild per edit;
        // the message names the model so the report says what was black.
        status(message, true);
        if (payloadRetryVersion === editVersion) return;
        payloadRetryVersion = editVersion;
        void refreshScene();
      },
      modelLoaded: id => {
        // A model added to the running scene has its own payload released like any other: the
        // scene holds what it drew.
        const asset = (project.assets || []).find(item => item.id === id);
        if (asset) sceneModelKeys.add(modelPayloadKey(asset));
        releaseIdleModels();
      },
      cutGrid: () => $('map-snap')?.checked ? Number($('grid').value) : 0,
      tool: () => toolMode(),
      cut: { click: point => cutTool.click(point), hover: point => cutTool.hover(point),
        preview: () => cutTool.preview(), state: () => cutTool.state, finish: () => cutTool.finish(),
        cancel: () => cutTool.cancel(), back: () => cutTool.back(), remove: () => cutTool.remove() },
      meshKnife: {
        state: () => meshKnifeDraft,
        hover: point => { if (meshKnifeDraft) meshKnifeDraft.hover = point; },
        click: point => {
          if (!meshKnifeDraft) return;
          if (!point) { status('Aim at the selected brush', true); return; }
          if (point.error) { status(point.error, true); return; }
          if (meshKnifeDraft.points.length >= 64) { status('A knife path can have at most 64 points', true); return; }
          const previous = meshKnifeDraft.points.at(-1);
          if (previous) {
            const common = previous.faces.filter(face => point.faces.includes(face));
            if (!common.length) {
              status('Cannot cut between different faces. Include the shared edge or corner.', true);
              return;
            }
            const preferred = previous.segmentFace ?? meshKnifeDraft.face;
            point = { ...point, segmentFace: common.includes(preferred) ? preferred
              : common.includes(point.face) ? point.face : common[0] };
          }
          meshKnifeDraft.points.push(point);
          status('Knife: add points, Enter applies, Escape cancels. Click the first point to close a loop.');
        },
        preview: () => {
          if (!meshKnifeDraft) return null;
          const points = meshKnifeDraft.points, hover = meshKnifeDraft.hover;
          const segments = points.slice(1).map((point, index) => [points[index], point]);
          if (hover && points.length) segments.push([points.at(-1), hover]);
          return { points, point: hover, segments };
        },
        finish: finishMeshKnife,
        cancel: cancelMeshKnife,
        back: () => { if (meshKnifeDraft) meshKnifeDraft.points.pop(); },
      },
      surface: () => $('sector-surface').value,
      brushMode: () => brushMode,
      script: openScript,
      remove: value => {
        // The 3D view may select a route or a waypoint as well as an object, so Delete means
        // whatever is selected there rather than always an object.
        const target = typeof value === 'string' ? { kind: 'entity', id: value } : value;
        void guard(deleteSelectionObject)(target);
      },
      pathPoint: point => addPathPoint(point),
      clearTool: () => { cutTool?.cancel(); finishPath(); },
      place: point => {
        try {
          const position = snap(point), type = $('entity-type').value;
          edit(next => {
            const elevation = Math.round((point.z - (sectorAt(mapSectors, position.x, position.y)?.floorHeight || 0)) / Number($('grid').value)) * Number($('grid').value);
            if (type === 'player') {
              const player = next.map.entities.find(entity => entity.type === 'player');
              Object.assign(player, position, { elevation });
              delete player.z;
            }
            else next.map.entities.push(newEntityOfType(type, position, { elevation }));
          }, 'Object placed in 3D');
        } catch (error) { status(error.message, true); }
      },
      room: (start, end) => {
        try {
          const a = snap({ x: start.x, y: start.z }), b = snap({ x: end.x, y: end.z });
          const createKind = pendingBrushKind;
          pendingBrushKind = null;
          edit(next => {
            const created = toolMode() === 'wedge' ? createWedgeBrush(next, {
              x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), z: 0,
              width: Math.abs(a.x - b.x), depth: Math.abs(a.y - b.y), height: 128,
            }) : createBoxBrush(next, { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), z: 0,
              width: Math.abs(a.x - b.x), depth: Math.abs(a.y - b.y), height: 128 });
            if (createKind) applyKindToBrush(next, created, createKind);
          }, createKind === 'water' ? 'Water body added in 3D'
            : toolMode() === 'wedge' ? 'Wedge brush added in 3D' : 'Room added in 3D');
        } catch (error) { status(error.message, true); }
      },
      menu: (event, picked) => mapViewMenu(event, picked),
    }, scenePose);
    if (sceneMode !== '3d' || project !== snapshot) { scenePose = editor.pose(); editor.dispose(); return; }
    editor.settings(readEngineTweaks());
    sceneEditor = editor; sceneProject = snapshot;
    // The scene holds what it drew on the GPU now; the files' bytes are not read again until the
    // next rebuild, so they are let go rather than kept for the life of the level.
    sceneModelKeys = new Set(referencedModelAssets(snapshot).filter(modelPayloadReady).map(modelPayloadKey));
    releaseIdleModels();
    // A document can already hold brushes — an imported map, or the project as it was saved. The
    // scene used to build brush geometry only after the first edit, so a level made of nothing but
    // brushes opened on an empty 3D view and stayed empty until something was touched.
    sceneEditor.refreshBrushes();
    syncTransformModes();
    sceneEditor.select(withSelectionGroup(selection)); sceneEditor.mode($('transform-mode').value); sceneEditor.ceilings($('show-ceilings').checked);
    sceneEditor.areas($('show-areas').checked); sceneEditor.physicsOverlay($('show-physics').checked);
    status('3D scene ready. Right-drag + WASD/QE flies. Select and drag a colored axis to edit.');
  } catch (error) {
    status(`3D editor failed: ${error.message}`, true);
    // A scene that cannot be built must not leave the editor on a blank 3D canvas that retries and
    // fails on every later change: the message stays visible in the 2D view, which still works.
    sceneEditor?.dispose(); sceneEditor = null; sceneProject = null;
    if (sceneMode === '3d') setSceneMode('2d');
  }
  finally {
    sceneLoading = false; $('scene-loading').hidden = true;
    finishSceneLoading();
    if (sceneMode === '3d' && project !== snapshot) refreshScene();
  }
}
function setSceneMode(mode) {
  if (mode === '2d' && meshKnifeDraft && !finishMeshKnife()) return;
  sceneMode = mode;
  $('map').hidden = mode !== '2d'; $('scene-3d').hidden = mode !== '3d';
  $('map-projection-field').hidden = mode !== '2d';
  for (const field of ['transform-field', 'ceiling-field', 'surface-field', 'area-field', 'physics-field']) $(field).hidden = mode !== '3d';
  $('view-2d').setAttribute('aria-pressed', String(mode === '2d'));
  $('view-3d').setAttribute('aria-pressed', String(mode === '3d'));
  $('scene-hint').textContent = mode === '3d'
    ? 'Right-drag: look + WASD fly / Q E down-up / Shift faster / wheel speed. Left: select or draw. Arrows move, rings turn, boxes scale; in Form an arrow stands on each side of the volume and drags that side.'
    : 'Wheel: zoom / Right-drag: pan / Select wall, vertex or object to edit';
  if (mode === '2d') {
    scenePose = sceneEditor?.pose() || scenePose; sceneEditor?.dispose(); sceneEditor = null; sceneProject = null;
    $('scene-loading').hidden = true; mapNeedsDraw = true;
  }
  else refreshScene();
}
$('view-2d').addEventListener('click', () => setSceneMode('2d'));
$('view-3d').addEventListener('click', () => setSceneMode('3d'));
$('tool').addEventListener('change', () => {
  if (meshKnifeDraft && $('tool').value !== 'mesh-knife' && !finishMeshKnife()) {
    $('tool').value = 'mesh-knife';
    return;
  }
  if ($('tool').value === 'mesh-knife' && !meshKnifeDraft) {
    try { startMeshKnife(); }
    catch (error) { $('tool').value = 'select'; status(error.message, true); }
  }
  cutTool?.cancel();
  if (toolMode() !== 'path') finishPath({ select: false });
  if (toolMode() === 'path') status('Draw path: click to place waypoints. Each one bends as the segment at its end allows; curve 0 is a corner.');
  // Choosing an object tool sets the transform the gizmo and the grips perform, so the two
  // controls can never disagree about what a drag will do.
  const wanted = toolTransform();
  if (wanted) { $('transform-mode').value = wanted; sceneEditor?.mode(wanted); }
  // A placement tool is not a transform, so the two controls agree again rather than leaving the
  // box saying "Select / move" while a drag still forms the volume.
  else if ($('transform-mode').value !== 'move') { $('transform-mode').value = 'move'; sceneEditor?.mode('move'); }
});
/**
 * Which transforms make sense for what is selected.
 *
 * A zone is a volume, so it is *formed* (one side at a time) and scaled as a whole, and its
 * rotate only turns it on the ground — tilting a trigger volume would change nothing a rule
 * checks. A model or sprite keeps the visual scale and the tilt. Offering every mode to every
 * object is how a tool ends up silently doing nothing.
 */
/** The tools that are always there, in the order a mapper reaches for them. */
const BASE_TOOLS = [['select', 'Select / move'], ['room', 'Draw box brush'], ['wedge', 'Draw wedge brush'], ['cut', 'Cut / stairs / tunnel'], ['mesh-knife', 'Mesh knife'], ['entity', 'Place entity'], ['path', 'Draw path']];
let toolListSignature = '';
function syncTransformModes() {
  const mode = $('transform-mode');
  const item = selection?.kind === 'entity' ? project.map.entities.find(entity => entity.id === selection.id) : null;
  const instance = item && sceneInstanceOf(project, item.id);
  const volume = Boolean(item?.area) && !instance;
  const tilts = Boolean(item) && !volume;
  for (const option of mode.options) {
    if (option.value === 'form') option.hidden = !volume;
    if (option.value === 'scale') option.textContent = volume ? 'Scale volume' : 'Scale visual';
    if (option.value === 'rotate') option.textContent = tilts ? 'Rotate / tilt' : 'Rotate';
  }
  // A mode that is no longer offered falls back to Move rather than staying selected invisibly.
  if (mode.value === 'form' && !volume) mode.value = 'move';
  sceneEditor?.mode(mode.value);
  sceneEditor?.hasVolume(Boolean(volume));

  // The Tool box is where a mapper looks for a tool, so the selected object's own transforms are
  // listed there too. They are not placement tools: choosing one says what a drag on the gizmo or
  // a grip *is*, and for selecting they behave as Select (see `toolMode`).
  const objectTools = item ? [
    ['transform:move', 'Move object'],
    ['transform:rotate', tilts ? 'Rotate / tilt object' : 'Rotate object'],
    ...(volume ? [['transform:form', 'Form (resize sides)']] : []),
    ['transform:scale', volume ? 'Scale volume' : 'Scale object'],
  ] : [];
  const signature = `${BASE_TOOLS.length}/${objectTools.map(([value, label]) => `${value}=${label}`).join('|')}`;
  if (signature !== toolListSignature) {
    const previous = $('tool').value;
    toolListSignature = signature;
    $('tool').replaceChildren(
      ...BASE_TOOLS.map(([value, label]) => new Option(label, value, false, value === previous)),
      ...objectTools.map(([value, label]) => new Option(label, value, false, value === previous)),
    );
    // A tool that no longer applies (Form on an object that is not a volume) falls back to Select.
    if (!$('tool').value) $('tool').value = 'select';
  }
  // Picking a tool and picking a transform mode are the same choice.
  const wanted = toolTransform();
  if (wanted && mode.value !== wanted) mode.value = wanted;
  if (wanted) { sceneEditor?.mode(wanted); }
}
$('transform-mode').addEventListener('change', () => {
  const chosen = $('transform-mode').value;
  // The Tool box names the same transforms, and both `syncTransformModes` and applying a mode
  // re-apply whatever it says. Left alone, a tool still reading "Scale object" turned the next
  // move into a scale the moment anything was re-selected — the mode dropdown said Move and the
  // drag grew the object. It is settled *before* the mode is applied, because applying a mode
  // re-selects, and that re-selection is what read the stale tool back.
  if (toolTransform() && toolTransform() !== chosen) {
    const tool = $('tool'), match = [...tool.options].find(option => option.value === `transform:${chosen}`);
    tool.value = match ? match.value : 'select';
  }
  sceneEditor?.mode(chosen);
  if ($('transform-mode').value !== chosen) $('transform-mode').value = chosen;
});
$('show-ceilings').addEventListener('change', () => sceneEditor?.ceilings($('show-ceilings').checked));
$('show-areas').addEventListener('change', () => sceneEditor?.areas($('show-areas').checked));
$('show-physics').addEventListener('change', () => sceneEditor?.physicsOverlay($('show-physics').checked));
$('sector-surface').addEventListener('change', () => {
  if (selection?.kind === 'sector') { selection.surface = $('sector-surface').value; sceneEditor?.select(withSelectionGroup(selection)); }
});
function historyLimit(candidate) {
  return undoDepthFor(candidate);
}
/** Rebuilds the stored-payload set from a document: an asset with a file has its bytes on the server. */
function rememberStoredPayloads(target) {
  storedPayloadSrc.clear();
  for (const asset of target?.assets || []) {
    if (typeof asset.file === 'string' && asset.file && typeof asset.src === 'string' && asset.src) {
      storedPayloadSrc.add(asset.src);
    }
  }
}
function bindProject(result, session = documentSession) {
  Object.assign(session, { projectId: result.projectId ?? null, revision: result.revision, temporary: Boolean(result.temporary) });
  if (session !== documentSession) return;
  projectId = session.projectId;
  revision = session.revision;
  projectTemporary = session.temporary;
}
function historySnapshot() {
  syncMultiSelection();
  return { project, session: documentSession, selection: selection ? structuredClone(selection) : null,
    multiSelection: [...multiSelection], multiSelectionKind, lastPrimarySelection, brushMode };
}
function restoreHistory(snapshot) {
  cutTool?.cancel();
  if (documentSession !== snapshot.session) {
    documentGeneration++;
    documentSession = snapshot.session;
    bindProject(documentSession);
  }
  project = snapshot.project;
  selection = snapshot.selection ? structuredClone(snapshot.selection) : null;
  multiSelection = [...snapshot.multiSelection];
  multiSelectionKind = snapshot.multiSelectionKind;
  lastPrimarySelection = snapshot.lastPrimarySelection;
  brushMode = snapshot.brushMode;
  if (selection?.kind === 'sector') $('sector-surface').value = selection.surface || 'floorHeight';
}
async function withProjectOperation(operation) {
  if (projectOperationBusy) throw new Error('A project save or open is already in progress. Wait for it to finish and retry.');
  projectOperationBusy = true;
  $('save').disabled = true;
  try { projectOperationPending = operation(); return await projectOperationPending; }
  finally { projectOperationPending = null; projectOperationBusy = false; $('save').disabled = false; }
}
/**
 * How many steps an edit may keep.
 *
 * A campaign edit deep-copies the game, so it keeps few — but only when there *is* a game to copy:
 * `cloneProjectForEdit(..., { deepGame: true })` copies nothing extra for a project without one, so
 * a single-map project's scene editor was cut to six steps while its layout kept forty.
 */
function editHistoryLimit(candidate, deepGame) {
  return deepGame && candidate?.game
    ? Math.min(UNDO_DEEP_GAME_STEPS, undoDepthFor(candidate)) : undoDepthFor(candidate);
}
/**
 * Dragging geometry must be live: the scene editor applies the move on every
 * pointer move instead of on release. A drag is one undo step, so the project
 * is snapshotted once when the drag starts and the intermediate states are
 * replaced as the pointer moves.
 *
 * The working copy is made **once per drag** and reused. Copying the whole project per
 * pointer move measured 28 ms and 37 MB on an imported campaign, so a second of dragging
 * allocated about a gigabyte: the browser had to collect it while the pointer moved, and
 * inside the VS Code window that took the whole editor down with it. Every live edit is
 * `dragSelection(project, baseline, …)`, which reads the drag's own baseline and writes
 * absolute values, so re-running it on the same copy lands on the same result instead of
 * compounding — exactly as its own comments describe.
 */
let liveEditState = null;
let brushAmend = null;
function liveBegin() {
  if (liveEditState) return;
  liveEditState = { baseline: project, snapshot: historySnapshot(), changed: false, wasDirty: dirty, draft: null };
}
function liveApply(fn, message) {
  liveBegin();
  const state = liveEditState;
  const first = !state.draft;
  const next = state.draft ||= cloneProjectForEdit(state.baseline);
  try {
    fn(next);
    syncRampModels(next);
    // Checked once per drag instead of on every move; the state the drag ends on is checked
    // by `liveFinish`.
    if (first) validateProject(next, { fast: true });
  } catch (error) {
    // A move the engine refuses leaves nothing behind: drop the working copy, put the project
    // back where the drag started and let the next pointer move build a fresh one.
    state.draft = null;
    state.changed = false;
    state.error = error.message;
    project = state.baseline;
    dirty = state.wasDirty;
    editVersion++;
    renderLive();
    status(error.message, true);
    return false;
  }
  project = next; dirty = true; editVersion++; state.changed = true; state.error = null;
  renderLive(message);
  return true;
}
function liveFinish(message, { revert = false } = {}) {
  const active = liveEditState; liveEditState = null;
  if (!active) { if (message) status(message); return false; }
  if (revert || !active.changed) {
    if (active.changed) { project = active.baseline; dirty = active.wasDirty; editVersion++; }
    render();
    status(revert ? 'Edit cancelled' : active.error || 'No change', !revert && Boolean(active.error));
    return false;
  }
  // The drag validated the state it started from, so the state it ended on is checked here —
  // once, not on every pointer move.
  try {
    validateProject(project, { fast: true });
  } catch (error) {
    project = active.baseline; dirty = active.wasDirty; editVersion++;
    render();
    status(`Edit refused: ${error.message}`, true);
    return false;
  }
  history.push(active.snapshot);
  const limit = historyLimit(project);
  while (history.length > limit) history.shift();
  future = [];
  persistDraft();
  render();
  status(message || 'Edit applied');
  globalThis.__opendleWindows?.commit(project);
  return true;
}
// Panels, the asset browser and the HUD designer are skipped while dragging; the
// 3D view and the scene stats are what has to keep up with the pointer.
function renderLive(message) {
  mapSectors = liveSectorGeometry(project);
  $('dirty').textContent = 'Unsaved';
  $('undo').disabled = history.length === 0;
  $('map-stats').textContent = `${project.map.vertices.length} vertices / ${project.map.walls.length} walls / ${project.map.entities.length} objects / ${project.map.sectors?.length || 0} sectors`;
  mapNeedsDraw = true;
  if (message) status(message);
  if (sceneMode === '3d' && sceneEditor && !sceneLoading) {
    if (previewLoading || sceneEditor.suspended()) { sceneProject = null; return; }
    try { sceneEditor.update(project); }
    catch (error) { status(`3D update failed, reloading the scene: ${error.message}`, true); }
    return;
  }
  render();
}
function commit(next, message = 'Project updated', limit = historyLimit(next), newDocument = false) {
  closeBrushAmend();
  if (meshKnifeDraft) cancelMeshKnife();
  // A ramp's mesh is generated from its numbers, so any edit may have changed what it should be.
  syncRampModels(next);
  validateProject(next, { fast: true });
  // The previous project is never mutated in place (see cloneProjectForEdit), so the
  // old reference is already a valid snapshot; cloning it again cost a second
  // full copy of large campaigns on every edit.
  history.push(historySnapshot());
  while (history.length > Math.max(1, limit)) history.shift();
  future = [];
  if (newDocument) {
    documentGeneration++;
    documentSession = {};
    bindProject({ projectId: null, revision: 0 });
  }
  cutTool?.cancel();
  project = next;
  dirty = true;
  editVersion++;
  // A replaced document replaces every section, so the other windows are told to adopt it whole
  // (`reset`); an ordinary edit is a merge and goes out through `commit` below.
  if (newDocument) globalThis.__opendleWindows?.reset(next);
  // The draft backup can report its own notice (large projects skip it), so it
  // runs before the edit message instead of replacing it.
  persistDraft();
  status(message);
  render();
  // A detached panel owns part of the project; the hub broadcasts the merged document, a peer
  // sends its own sections and receives the result.
  globalThis.__opendleWindows?.commit(project);
}
function edit(fn, message, { deepGame = false, cloneActors = false, cloneAll = false } = {}) {
  const next = cloneAll ? cloneProjectData(project) : cloneProjectForEdit(project, { deepGame, shareActors: !cloneActors });
  try {
    fn(next);
    commit(next, message, editHistoryLimit(next, deepGame || cloneAll));
  } catch (error) {
    render();
    throw error;
  }
}
function editGame(fn, message) {
  return edit(fn, message, { deepGame: true });
}
/** Actor edits change the table itself, so they get a real copy of it. */
function editActors(fn, message) {
  return edit(fn, message, { cloneActors: true });
}
function replace(next, message) {
  closeBrushAmend();
  scenePose = null;
  upgradeSceneInstances(next);
  validateProject(next);
  rememberStoredPayloads(next);
  $('import-report').hidden = true;
  selection = null;
  scriptScope = '$all';
  commit(next, message, historyLimit(next), true);
  // The new document has no stored project until it is adopted (imports, opened files)
  // or saved, which is what keeps Save from overwriting whatever was open before.
  // A replaced document has its own scenes: close the scene editor instead of showing
  // the previous project's nodes.
  openSceneIds = [];
  activeSceneId = null;
  sceneObjectEditor?.close(null);
  if (!$('scene-panel').hidden) showTab('map');
  renderSceneObjectTabs();
  fitMap();
}
async function savePendingProject() {
  document.activeElement?.blur();
  if (liveEditState) liveFinish('Edit applied');
  while (projectOperationPending) await projectOperationPending;
  await projectAutosave.flush();
}
/**
 * Saves the open document, then replaces it — and says so when the save is what failed.
 *
 * A project too large to serialize (`JSON.stringify` throws "Invalid string length" at roughly half
 * a gigabyte of text) used to make every document-changing menu item do nothing at all: the save
 * threw, the handler stopped, and the person saw a menu that appeared broken. The failure is now a
 * question with the reason in it, so losing the unsaved edits is a decision rather than an accident,
 * and the document that the menu was asked for is still reachable.
 */
async function replaceDocument(next, message) {
  const generation = documentGeneration;
  try {
    await savePendingProject();
  } catch (error) {
    const proceed = await askConfirm(`The open project could not be saved: ${error.message}\n\n`
      + 'Replace it anyway? Its unsaved edits will be lost.', { danger: true, confirmLabel: 'Replace anyway' });
    if (!proceed) throw error;
  }
  if (generation !== documentGeneration) throw new Error('A different document was opened while saving. Retry opening this project.');
  replace(next, message);
}
/**
 * Stores the document that was just opened as the studio's project, so the next start
 * reopens it instead of whatever was saved before.
 */
async function adoptDocument() {
  try {
    await withProjectOperation(async () => {
      const version = editVersion, generation = documentGeneration, session = documentSession, submitted = project.title;
      // Imports and opened files are stored in the temporary slot, which every later
      // import replaces and which the next start reopens; Save promotes it to a project.
      const result = await api('/api/project/adopt', { method: 'POST', body: JSON.stringify({ project, title: submitted, temporary: true }) });
      bindProject(result, session);
      if (generation !== documentGeneration) throw new Error('The earlier document was stored, but a different document is now open. Save the current document separately.');
      dirty = version !== editVersion;
      persistDraft();
      $('dirty').textContent = badgeText();
      await refreshProjects();
      if (result.warning) status(result.warning, true);
    });
  } catch (error) {
    // Opening the project worked; only storing it for the next start failed (an older
    // server, or a read-only data folder). Saving later retries it.
    status(`Project opened, but it could not be stored for reopening: ${error.message}`, true);
    return;
  }
}
/** Stored projects, newest first, with the open one selected in the file menu. */
async function refreshProjects() {
  const select = $('projects');
  let library;
  try { library = await api('/api/projects'); } catch { return; }
  select.textContent = '';
  if (!library.projects.length) {
    select.append(new Option('No stored projects yet', ''));
    select.disabled = true;
    return;
  }
  select.disabled = false;
  for (const entry of library.projects) {
    const duplicateTitle = library.projects.some(other => other.id !== entry.id && other.title === entry.title);
    const label = `${entry.title || entry.id}${entry.temporary ? ' (temporary)' : duplicateTitle ? ` [${entry.id}]` : ''}`;
    select.append(new Option(label, entry.id, false, entry.id === (projectId ?? library.active)));
  }
}
/**
 * Switch the level being edited.
 *
 * The level being left is written back into the campaign first (`selectGameLevel` stores the
 * current map in its level entry), so uncommitted work in it is kept in the project rather than
 * dropped — switching away and back returns what you had. The copy is shallow in every level but
 * the two involved, because deep-cloning an imported campaign's maps is what made the switch feel
 * frozen.
 */
function switchLevel(id) {
  if (!project.game || id === project.game.active) return;
  const leaving = project.game.active;
  const next = cloneForLevelSwitch(project);
  selectGameLevel(next, id);
  selection = null; scriptScope = '$all'; scenePose = null;
  commit(next, `Editing ${id}; ${leaving} kept with its unsaved edits.`);
  fitMap();
}
/**
 * The level list in the Layouts section: a campaign's levels are its layouts, so they belong
 * where the layout is chosen rather than only in the game settings.
 */
function renderLayoutTree() {
  const host = $('layout-levels');
  const levels = project.game?.levels || [];
  host.hidden = !levels.length;
  $('layout-single').hidden = Boolean(levels.length);
  host.replaceChildren(...levels.map(level => {
    const entry = button('', () => switchLevel(level.id), 'tree-link level-link');
    entry.dataset.levelId = level.id;
    entry.setAttribute('aria-current', level.id === project.game.active ? 'true' : 'false');
    entry.classList.toggle('selected', level.id === project.game.active);
    // The id stays: it is what the campaign routes, saves and rules refer to. The name is the part a
    // person reads and renames, so it is its own span — and an imported level whose name is still
    // its id is not said twice.
    if (level.name !== level.id) entry.append(make('span', level.id, 'level-id'));
    entry.append(make('span', level.name, 'tree-rename-target'));
    entry.title = `${level.id}: click to edit this layout, double-click the name to rename it`;
    entry.setAttribute('aria-label', `${level.id} — ${level.name}`);
    entry.addEventListener('dblclick', event => { event.preventDefault(); renameLayoutInline(entry, level); });
    return entry;
  }));
}
$('new-layout').addEventListener('click', guard(newLayout));
$('game-level').addEventListener('change', guard(() => switchLevel($('game-level').value)));
for (const [id, key] of [['game-next-level', 'next'], ['game-secret-level', 'secretNext'], ['game-entry-level', 'entry']])
  $(id).addEventListener('change', guard(() => {
    const value = $(id).value;
    editGame(next => {
      if (key === 'entry') next.game.entry = value;
      else next.game.levels.find(level => level.id === next.game.active)[key] = value || null;
    }, 'Campaign routing updated.');
  }));
function make(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}
function button(text, fn, className) {
  const element = make('button', text, className);
  element.addEventListener('click', guard(fn));
  return element;
}
/**
 * A facing as the degrees the inspector shows: wrapped into -180…180 and rounded to a tenth.
 *
 * Rounding after the wrap keeps -66.9 from coming back as -66.89999999999998, because the
 * remainder of a negative number is where the floating-point tail creeps in.
 */
function normalizeFacing(value) {
  const wrapped = ((Number(value) % 360) + 360) % 360;
  return Math.round((wrapped > 180 ? wrapped - 360 : wrapped) * 10) / 10;
}
function input(value, type, fn, label, { raw = false } = {}) {
  const element = make('input');
  element.type = type;
  element.value = value;
  if (label) element.setAttribute('aria-label', label);
  // A number field normally reports a number, because `Number('')` is 0 and a cleared field would
  // silently mean zero. A field where blank and zero differ asks for `raw` and gets the text.
  element.addEventListener('change', guard(() => fn(type === 'number' && !raw ? Number(element.value) : element.value)));
  return element;
}
// Option lists are cloned from a template instead of being rebuilt node by node: the
// event sheet creates one Owner select per rule, and cloning a prepared fragment is an
// order of magnitude cheaper than creating thousands of <option> elements.
const optionTemplates = new WeakMap();
function optionTemplate(options) {
  let template = optionTemplates.get(options);
  if (template) return template;
  template = document.createDocumentFragment();
  for (const option of options) {
    const [id, text] = Array.isArray(option) ? option : [option, option];
    const item = make('option', text);
    item.value = id;
    template.append(item);
  }
  optionTemplates.set(options, template);
  return template;
}
function select(options, value, fn, label) {
  const element = make('select');
  element.append(optionTemplate(options).cloneNode(true));
  element.value = value;
  if (label) element.setAttribute('aria-label', label);
  element.addEventListener('change', guard(() => fn(element.value)));
  return element;
}
// PixiEditor takes a texture out of the project and hands it back through the same PNG.
const pixiEditor = createPixiEditor({ request: api, notify: status });

/**
 * A picture field: the asset list plus the button that opens the chosen picture in
 * PixiEditor. Every inspector that picks artwork uses this, so the affordance is in the
 * same place wherever a texture, flat, sprite, sky or weapon image is chosen.
 */
function imageRow(list) {
  const row = make('div', undefined, 'asset-field-row');
  row.append(list, pixiEditor.button(() => (project.assets || []).find(asset => asset.id === list.value) || null));
  return row;
}
function imageAssetField(parent, text, value, fn, kinds = PIXIEDITOR_KINDS) {
  field(parent, text, imageRow(assetSelect(value, fn, kinds)));
}

function field(parent, text, element) {
  const label = make('label', text);
  label.append(element);
  parent.append(label);
}
function checkbox(text, value, fn) {
  const label = make('label');
  const element = make('input');
  element.type = 'checkbox';
  element.checked = value;
  element.addEventListener('change', guard(() => fn(element.checked)));
  label.append(element, document.createTextNode(text));
  return label;
}

// Several objects can be selected together — Ctrl+click adds or removes one — so they can be
// grouped, copied or moved as a set. `selection` stays the primary object, which is what the
// inspector and the 3D gizmo follow; `multiSelection` is the whole set, and any change of primary
// by other code drops the extras on the next render so the two can never disagree.
let multiSelection = [];
let rampProfileSelection = { id: null, kind: 'vertex', index: 0 };
// What the ids in `multiSelection` are: objects or routes. A set is one kind, because the arrows,
// the outline and the delete all mean different things for each.
let multiSelectionKind = null;
let lastPrimarySelection = undefined;
/**
 * What can be selected as a set.
 *
 * Brushes belong here as much as objects do: `Merge brushes` and `Subtract another brush` are
 * set operations and were unreachable, because a Ctrl+click on a brush collapsed the selection to
 * that one brush (`syncMultiSelection` only knew objects and routes) and both tools stayed disabled.
 */
const MULTI_KINDS = new Set(['entity', 'path', 'sector', 'brush', 'brushFace', 'brushVertex', 'brushEdge']);
/** How a selection is keyed in the set: a face is its brush plus one of its planes. */
const selectionKey = value => !value ? null
  : value.kind === 'brushFace' ? `${value.id}:${value.face ?? 0}`
    : ['brushVertex', 'brushEdge'].includes(value.kind) ? `${value.id}:${value.index ?? 0}` : value.id;
function syncMultiSelection() {
  const kind = MULTI_KINDS.has(selection?.kind) ? selection.kind : null;
  const primary = kind ? selectionKey(selection) : null;
  if (primary !== lastPrimarySelection || kind !== multiSelectionKind) {
    multiSelection = primary ? [primary] : [];
    multiSelectionKind = kind;
    lastPrimarySelection = primary;
  }
}
function selectSector(value, additive = false) {
  const sector = (project.map.sectors || []).find(item => item.id === value.id);
  const layer = sector && worldLayers(project).find(item => item.id === (sector.worldLayerId || 'default'));
  if (!sector || layer?.locked || layer?.visible === false) { status('That sector is not editable', true); return; }
  syncMultiSelection();
  const current = additive && multiSelectionKind === 'sector' ? multiSelection : [];
  const ids = current.includes(value.id) ? current.filter(id => id !== value.id) : [...current, value.id];
  if (!ids.length) selection = null;
  else selection = { kind: 'sector', id: ids.includes(value.id) ? value.id : ids.at(-1),
    surface: value.surface || $('sector-surface').value };
  multiSelection = ids;
  multiSelectionKind = ids.length ? 'sector' : null;
  lastPrimarySelection = selection?.id || null;
  if (selection) $('sector-surface').value = selection.surface;
  render();
}
function selectedSectorIds() {
  syncMultiSelection();
  return multiSelectionKind === 'sector' ? [...multiSelection] : [];
}
function selectAllSectors(invert = false) {
  const layers = new Map(worldLayers(project).map(layer => [layer.id, layer]));
  const all = (project.map.sectors || []).filter(sector => {
    const layer = layers.get(sector.worldLayerId || 'default');
    return !layer?.locked && layer?.visible !== false;
  }).map(sector => sector.id);
  if (!all.length) { status('There are no editable sectors to select', true); return; }
  const selected = new Set(selectedSectorIds());
  const ids = invert ? all.filter(id => !selected.has(id)) : all.every(id => selected.has(id)) ? [] : all;
  selection = ids.length ? { kind: 'sector', id: ids[0], surface: $('sector-surface').value } : null;
  multiSelection = ids;
  multiSelectionKind = ids.length ? 'sector' : null;
  lastPrimarySelection = selection?.id || null;
  render();
  status(`${ids.length} / ${all.length} sectors selected`);
}
/**
 * Adds a brush or one of its faces to the selection, or takes it out again with Ctrl+click.
 *
 * The brush under a Ctrl+click joins the set; the face under one joins it as `brush:plane`, so a
 * mapper can select several faces and still merge or subtract the brushes they belong to.
 */
function selectBrushLike(value, additive = false) {
  if (!value?.id) { selection = null; multiSelection = []; multiSelectionKind = null; lastPrimarySelection = null; render(); return; }
  const kind = value.kind;
  const component = index => kind === 'brushFace' ? { face: index } : ['brushVertex', 'brushEdge'].includes(kind) ? { index } : {};
  const next = { kind, id: value.id, ...component(value.face ?? value.index ?? 0) };
  syncMultiSelection();
  const key = selectionKey(next);
  if (additive && multiSelectionKind === kind && multiSelection.length) {
    const componentScope = kind === 'brush' ? null
      : [...new Set([...(selection?.componentScope || selectedBrushIds()), value.id])];
    const set = multiSelection.includes(key) ? multiSelection.filter(item => item !== key) : [...multiSelection, key];
    if (!set.length) { selection = null; multiSelection = []; multiSelectionKind = null; lastPrimarySelection = null; render(); return; }
    const primary = set.includes(key) ? key : set[set.length - 1];
    const [brushId, index] = String(primary).split(':');
    selection = { kind, id: brushId, ...component(Number(index) || 0), ...(componentScope ? { componentScope } : {}) };
    multiSelection = set;
    multiSelectionKind = kind;
    lastPrimarySelection = primary;
    render();
    return;
  }
  selection = next;
  multiSelection = [key];
  multiSelectionKind = kind;
  lastPrimarySelection = key;
  render();
}
/** The brushes the brush tools act on: the whole-brush set, or the brushes of the selected faces. */
function selectedBrushIds() {
  syncMultiSelection();
  const ids = new Set();
  if (multiSelectionKind === 'brush') for (const id of multiSelection) ids.add(id);
  else if (['brushFace', 'brushVertex', 'brushEdge'].includes(multiSelectionKind)) for (const key of multiSelection) ids.add(String(key).split(':')[0]);
  if (selection?.id && ['brush', 'brushFace', 'brushVertex', 'brushEdge'].includes(selection.kind)) ids.add(selection.id);
  const known = new Set((project?.map?.brushes || []).map(brush => brush.id));
  return [...ids].filter(id => known.has(id));
}
function map3dMarqueeCandidates(snapshot) {
  const layers = new Map(worldLayers(project).map(layer => [layer.id, layer]));
  const editable = id => layers.get(id || 'default')?.visible !== false && !layers.get(id || 'default')?.locked;
  if (snapshot.kind === 'sector') return mapSectors.flatMap(sector => {
    if (!editable(sector.worldLayerId)) return [];
    const height = sector[snapshot.selection?.surface || 'floorHeight'];
    return sector.rings.filter(ring => ring.length).map(ring => ({ kind: 'sector', key: sector.id,
      points: ring.map(vertex => [vertex.x, vertex.y, height]) }));
  });
  const candidates = [];
  for (const brush of project.map.brushes || []) {
    if (brush.locked || !editable(brush.layerId) || !brushLayerShown(brush)) continue;
    if (brushMode !== 'object' && !snapshot.scope.includes(brush.id)) continue;
    if (brushMode === 'edge') {
      const geometry = brushGeometry(brush);
      geometry.edges.forEach((points, index) =>
        candidates.push({ kind: 'brushEdge', key: `${brush.id}:${index}`, points }));
    } else if (brushMode === 'vertex') {
      brushVertices(brush).forEach((point, index) =>
        candidates.push({ kind: 'brushVertex', key: `${brush.id}:${index}`, points: [point] }));
    } else if (brushMode === 'face') {
      brushGeometry(brush).faces.forEach(face => {
        if (face.points.length >= 3) candidates.push({ kind: 'brushFace', key: `${brush.id}:${face.index}`, points: face.points });
      });
    } else {
      brushGeometry(brush).faces.forEach(face => {
        if (face.points.length >= 3) candidates.push({ kind: 'brush', key: brush.id, points: face.points });
      });
    }
  }
  if (brushMode === 'object') {
    const locked = new Set(project.worldLockedEntityIds || []);
    for (const entity of project.map.entities) {
      if (locked.has(entity.id) || !editable(entity.worldLayerId)) continue;
      const floor = sectorAt(mapSectors, entity.x, entity.y)?.floorHeight || 0;
      candidates.push({ kind: 'entity', key: entity.id,
        points: [[entity.x, entity.y, entity.z ?? floor + (entity.elevation || 0)]] });
    }
  }
  return candidates;
}
function updateMap3dMarquee(snapshot, hits, additive, final = false) {
  const kind = snapshot.kind === 'sector' ? 'sector'
    : brushMode === 'vertex' ? 'brushVertex' : brushMode === 'edge' ? 'brushEdge' : brushMode === 'face' ? 'brushFace'
      : (additive && snapshot.kind === 'brush') || hits.some(hit => hit.kind === 'brush') ? 'brush' : 'entity';
  const keys = [...new Set(hits.filter(hit => hit.kind === kind).map(hit => hit.key))];
  multiSelection = additive && snapshot.kind === kind ? [...new Set([...snapshot.keys, ...keys])] : keys;
  multiSelectionKind = multiSelection.length ? kind : null;
  const key = multiSelection.includes(snapshot.primary) ? snapshot.primary : multiSelection[0];
  lastPrimarySelection = key || null;
  if (!key) selection = null;
  else if (kind === 'brushFace' || kind === 'brushVertex' || kind === 'brushEdge') {
    const separator = key.lastIndexOf(':');
    selection = { kind, id: key.slice(0, separator), componentScope: snapshot.scope,
      ...(kind === 'brushFace' ? { face: Number(key.slice(separator + 1)) } : { index: Number(key.slice(separator + 1)) }) };
  } else selection = { kind, id: key, ...(kind === 'sector' ? { surface: snapshot.selection?.surface || $('sector-surface').value } : {}) };
  if (final) render();
  else {
    syncTransformModes(); renderInspector(); renderEntities();
    sceneEditor?.select(withSelectionGroup(selection));
  }
  status(`${multiSelection.length} selected`);
}
function selectedBrushFaces() {
  syncMultiSelection();
  if (selection?.kind !== 'brushFace') return [];
  const keys = multiSelectionKind === 'brushFace' ? multiSelection : [selectionKey(selection)];
  return keys.map(key => {
    const separator = key.lastIndexOf(':');
    return { brushId: key.slice(0, separator), faceIndex: Number(key.slice(separator + 1)) };
  });
}
function selectedBrushVertices() {
  syncMultiSelection();
  if (selection?.kind !== 'brushVertex') return [];
  return multiSelection.map(key => {
    const separator = key.lastIndexOf(':');
    return { brushId: key.slice(0, separator), vertexIndex: Number(key.slice(separator + 1)) };
  });
}
function selectedBrushEdges() {
  syncMultiSelection();
  if (selection?.kind !== 'brushEdge') return [];
  return multiSelection.map(key => {
    const separator = key.lastIndexOf(':');
    return { brushId: key.slice(0, separator), edgeIndex: Number(key.slice(separator + 1)) };
  });
}
function restoreBrushEdgeSelection(edges) {
  if (!edges?.length) return;
  const componentScope = selection?.componentScope;
  multiSelection = edges.map(edge => `${edge.brushId}:${edge.edgeIndex}`);
  multiSelectionKind = 'brushEdge';
  selection = { kind: 'brushEdge', id: edges[0].brushId, index: edges[0].edgeIndex,
    ...(componentScope ? { componentScope } : {}) };
  lastPrimarySelection = multiSelection[0];
}
function restoreBrushFaceSelection(faces) {
  if (!faces?.length) return;
  const componentScope = selection?.componentScope;
  multiSelection = faces.map(face => `${face.brushId}:${face.faceIndex}`);
  multiSelectionKind = 'brushFace';
  selection = { kind: 'brushFace', id: faces[0].brushId, face: faces[0].faceIndex,
    ...(componentScope ? { componentScope } : {}) };
  lastPrimarySelection = multiSelection[0];
}
function restoreBrushVertexSelection(vertices) {
  if (!vertices?.length) return;
  const componentScope = selection?.componentScope;
  multiSelection = vertices.map(vertex => `${vertex.brushId}:${vertex.vertexIndex}`);
  multiSelectionKind = 'brushVertex';
  selection = { kind: 'brushVertex', id: vertices[0].brushId, index: vertices[0].vertexIndex,
    ...(componentScope ? { componentScope } : {}) };
  lastPrimarySelection = multiSelection[0];
}
function selectBrushComponents(invert = false) {
  const vertexMode = brushMode === 'vertex';
  const edgeMode = brushMode === 'edge';
  const kind = vertexMode ? 'brushVertex' : edgeMode ? 'brushEdge' : 'brushFace';
  const scope = [...new Set([...(selection?.componentScope || []), ...selectedBrushIds()])];
  const lockedLayers = new Set(worldLayers(project).filter(layer => layer.locked).map(layer => layer.id));
  const brushes = (project.map.brushes || []).filter(brush => scope.includes(brush.id) && !brush.locked
    && !lockedLayers.has(brush.layerId || 'default') && brushLayerShown(brush));
  const all = brushes.flatMap(brush => vertexMode
    ? brushVertices(brush).map((_, index) => `${brush.id}:${index}`)
    : edgeMode ? brushEdgeIndexes(brush).map((_, index) => `${brush.id}:${index}`)
      : brushPolygons(brush).flatMap((polygon, index) => polygon.length >= 3 ? [`${brush.id}:${index}`] : []));
  if (!all.length) { status(`Select an editable brush to select ${vertexMode ? 'corners' : edgeMode ? 'edges' : 'faces'}`, true); return; }
  syncMultiSelection();
  const selected = new Set(multiSelectionKind === kind ? multiSelection : []);
  const next = invert ? all.filter(key => !selected.has(key))
    : all.every(key => selected.has(key)) ? [] : all;
  const ids = brushes.map(brush => brush.id);
  if (next.length) {
    const key = next[0], separator = key.lastIndexOf(':');
    selection = { kind, id: key.slice(0, separator), componentScope: ids,
      ...(vertexMode || edgeMode ? { index: Number(key.slice(separator + 1)) } : { face: Number(key.slice(separator + 1)) }) };
    multiSelection = next;
    multiSelectionKind = kind;
    lastPrimarySelection = key;
  } else {
    selection = { kind: 'brush', id: ids[0] };
    multiSelection = ids;
    multiSelectionKind = 'brush';
    lastPrimarySelection = ids[0];
  }
  render();
  status(`${next.length} / ${all.length} ${vertexMode ? 'corners' : edgeMode ? 'edges' : 'faces'} selected`);
}
function selectAllBrushes(invert = false) {
  const lockedLayers = new Set(worldLayers(project).filter(layer => layer.locked).map(layer => layer.id));
  const all = (project.map.brushes || []).filter(brush => !brush.locked
    && !lockedLayers.has(brush.layerId || 'default') && brushLayerShown(brush)).map(brush => brush.id);
  if (!all.length) { status('There are no editable brushes to select', true); return; }
  const selected = new Set(selectedBrushIds());
  const next = invert ? all.filter(id => !selected.has(id))
    : all.every(id => selected.has(id)) ? [] : all;
  selection = next.length ? { kind: 'brush', id: next[0] } : null;
  multiSelection = next;
  multiSelectionKind = next.length ? 'brush' : null;
  lastPrimarySelection = next[0] || null;
  render();
  status(`${next.length} / ${all.length} brushes selected`);
}
function selectedEntityIds() {
  syncMultiSelection();
  if (multiSelectionKind !== 'entity') return [];
  const ids = multiSelection.length ? multiSelection : (selection?.kind === 'entity' ? [selection.id] : []);
  return layoutEntityIds(project, ids);
}
/** The routes that are selected together, the same idea as `selectedEntityIds`. */
function selectedPathIds() {
  syncMultiSelection();
  if (multiSelectionKind !== 'path') return [];
  const ids = multiSelection.length ? multiSelection : (selection?.kind === 'path' ? [selection.id] : []);
  return ids.filter(id => (project.paths || []).some(path => path.id === id));
}
/**
 * The selection as the view needs it: the primary object plus the rest of the set.
 *
 * A drag starts from this, so the objects that were Ctrl+clicked travel with the one that was
 * grabbed. It is a copy — the app's own selection stays a single primary.
 */
function withSelectionGroup(value) {
  if (value?.kind === 'sector') {
    const group = selectedSectorIds();
    return group.length > 1 ? { ...value, group } : value;
  }
  if (value?.kind === 'entity') {
    const group = selectedEntityIds();
    return layoutSelection(project, group.length > 1 ? { ...value, group } : value);
  }
  if (value?.kind === 'path') {
    const group = selectedPathIds();
    return group.length > 1 ? { ...value, group } : value;
  }
  if (['brush', 'brushFace', 'brushVertex', 'brushEdge'].includes(value?.kind)) {
    const group = selectedBrushIds();
    return { ...value, ...(group.length > 1 ? { group } : {}),
      ...(value.kind === 'brushFace' ? { selectedFaces: selectedBrushFaces() } : {}),
      ...(value.kind === 'brushVertex' ? { selectedVertices: selectedBrushVertices() } : {}),
      ...(value.kind === 'brushEdge' ? { selectedEdges: selectedBrushEdges() } : {}) };
  }
  return value;
}
function selectedEntities() {
  const ids = new Set(selectedEntityIds());
  return project.map.entities.filter(entity => ids.has(entity.id));
}
function selectObject(entity, additive = false, { keepSet = false } = {}) {
  entity = project.map.entities.find(item => item.id === layoutSelection(project, { kind: 'entity', id: entity.id }).id);
  syncMultiSelection();
  if (!additive && keepSet && multiSelection.length > 1 && multiSelection.includes(entity.id)) {
    // Pressing a member of the set keeps the set: collapsing to the object under the pointer is
    // how "start dragging a multi-selection" quietly became "drag one object".
    selection = { kind: 'entity', id: entity.id };
    lastPrimarySelection = entity.id;
    multiSelectionKind = 'entity';
    showTab('map');
    renderInspector();
    sceneEditor?.select(withSelectionGroup(selection));
    render();
    return;
  }
  if (additive && multiSelection.length) {
    // Ctrl+click toggles this object in the set and keeps the first one primary, so the
    // inspector does not jump around while a set is being built.
    const instanceIds = new Set(layoutEntityIds(project, [entity.id]));
    multiSelection = multiSelection.includes(entity.id)
      ? multiSelection.filter(id => !instanceIds.has(id))
      : [...multiSelection, ...instanceIds];
    if (!multiSelection.length) { selection = null; lastPrimarySelection = null; multiSelectionKind = null; render(); return; }
    if (!multiSelection.includes(selection?.id)) selection = { kind: 'entity', id: multiSelection[0] };
  } else {
    multiSelection = [entity.id];
    selection = { kind: 'entity', id: entity.id };
  }
  multiSelectionKind = 'entity';
  lastPrimarySelection = selection?.id ?? null;
  showTab('map');
  renderInspector();
  sceneEditor?.select(withSelectionGroup(selection));
  render();
}
/**
 * Selects a route, optionally adding it to a set of routes.
 *
 * A set is one kind, so Ctrl+clicking a route starts a route set the way Ctrl+clicking an object
 * starts an object set: moving, outlining and deleting a route mean something different from
 * doing it to an object.
 */
function selectPath(pathId, additive = false, { at = .5, keepSet = false } = {}) {
  syncMultiSelection();
  if (!additive && keepSet && multiSelectionKind === 'path' && multiSelection.length > 1 && multiSelection.includes(pathId)) {
    selection = { kind: 'path', id: pathId, at };
    multiSelectionKind = 'path';
    lastPrimarySelection = pathId;
  } else if (additive && multiSelectionKind === 'path' && multiSelection.length) {
    multiSelection = multiSelection.includes(pathId)
      ? multiSelection.filter(id => id !== pathId)
      : [...multiSelection, pathId];
    if (!multiSelection.length) { selection = null; lastPrimarySelection = null; multiSelectionKind = null; render(); return; }
    if (!multiSelection.includes(selection?.id)) selection = { kind: 'path', id: multiSelection[0], at };
    multiSelectionKind = 'path';
    lastPrimarySelection = selection?.id ?? null;
  } else {
    multiSelection = [pathId];
    multiSelectionKind = 'path';
    selection = { kind: 'path', id: pathId, at };
    lastPrimarySelection = pathId;
  }
  showTab('map');
  renderInspector();
  sceneEditor?.select(withSelectionGroup(selection));
  render();
}
function openScript(ownerId = '$all') {
  scriptScope = ownerId;
  if (!['$all', '$scene'].includes(ownerId) && !ownerId.startsWith('$sheet:')) selection = { kind: 'entity', id: ownerId };
  showTab('events');
  render();
}
// Lists are capped: an imported map has thousands of objects and tens of thousands of sectors,
// and building a DOM node for every one of them blocked the page for minutes on load and on every
// level switch. The cap is on *drawing* the list, not on the data — everything is still there to
// be selected, and the project search narrows what is drawn.
const OBJECT_ROW_LIMIT = 600;
const SECTOR_ROW_LIMIT = 300;
const ASSET_TILE_LIMIT = 300;
let entitiesSignature = '';
function renderEntities() {
  // One pass over the rules for all owners: counting per object re-read the whole event
  // list for every entity, which is quadratic on an imported game.
  const signature = `${identityId(project.map.entities)}\u0000${identityId(project.events)}\u0000${scriptScope}`;
  if (signature !== entitiesSignature || !$('entities').childElementCount) {
    entitiesSignature = signature;
    const counts = new Map();
    for (const event of project.events) if (event.ownerId) counts.set(event.ownerId, (counts.get(event.ownerId) || 0) + 1);
    $('entities').replaceChildren();
    $('project-objects').replaceChildren();
    $('object-scripts').replaceChildren();
    const tileFor = entity => {
      const count = counts.get(entity.id) || 0;
      const tile = button('', event => selectObject(entity, event.ctrlKey || event.metaKey), 'object-tile');
      tile.setAttribute('aria-label', `${entity.name}, ${count} attached events`);
      tile.append(make('span', entity.type[0].toUpperCase(), 'object-symbol'), make('span', entity.name, 'object-name'), make('small', `${count} events`));
      tile.dataset.objectId = entity.id;
      tile.addEventListener('dblclick', () => openScript(entity.id));
      return tile;
    };
    const query = $('project-search').value.trim().toLowerCase();
    const matches = entity => !query || `${entity.name} ${entity.type} ${entity.id}`.toLowerCase().includes(query);
    const grouped = new Set();
    for (const group of entityGroups(project)) {
      const members = membersOf(project, group.id);
      if (!members.length) continue;
      // A search narrows the group list too: a group is drawn when its own name matches or when it
      // holds a matching object, and it draws only the members that do.
      const shown = query && !`${group.name}`.toLowerCase().includes(query) ? members.filter(matches) : members;
      if (query && !shown.length && !`${group.name}`.toLowerCase().includes(query)) continue;
      for (const member of members) grouped.add(member.id);
      // The header selects the whole group, which is what makes a group one thing to grab.
      const header = button('', event => {
        if (group.kind === 'scene') {
          selectObject(project.map.entities.find(entity => entity.id === group.rootId), event.ctrlKey || event.metaKey);
          return;
        }
        selection = { kind: 'entity', id: members[0].id };
        multiSelection = members.map(entity => entity.id);
        // The kind is part of the set: `syncMultiSelection` drops the selection when the primary's
        // kind differs from it, so selecting a group after a sector or path (or on a fresh project,
        // where it is null) collapsed the group to its first member and Delete removed only that.
        multiSelectionKind = 'entity';
        lastPrimarySelection = selection.id;
        showTab('map');
        renderInspector();
        render();
      }, 'group-tile');
      header.setAttribute('aria-label', `${group.name}, ${members.length} objects`);
      header.dataset.groupId = group.id;
      if (group.kind === 'scene') header.dataset.objectId = group.rootId;
      header.append(make('span', '\u25BE', 'group-symbol'), make('span', group.name, 'group-name'),
        make('small', `${members.length} objects`));
      header.title = `${group.name}: click to select ${group.kind === 'scene' ? 'the scene instance' : 'the group'}, double-click to rename`;
      header.addEventListener('dblclick', event => { event.preventDefault(); renameGroupInline(group.id); });
      $('entities').append(header);
      for (const member of group.kind === 'scene' ? [] : shown) {
        const tile = tileFor(member);
        tile.classList.add('grouped');
        $('entities').append(tile);
      }
    }
    const listed = project.map.entities.filter(entity => !grouped.has(entity.id));
    for (const entity of listed.slice(0, OBJECT_ROW_LIMIT)) {
      const count = counts.get(entity.id) || 0;
      $('entities').append(tileFor(entity));
      const tree = button(entity.name, event => selectObject(entity, event.ctrlKey || event.metaKey), 'tree-link');
      tree.dataset.objectId = entity.id;
      tree.addEventListener('dblclick', () => openScript(entity.id));
      $('project-objects').append(tree);
      const script = button(`${entity.name} (${count})`, () => openScript(entity.id), 'tree-link');
      script.dataset.scriptScope = entity.id;
      $('object-scripts').append(script);
    }
    for (const group of entityGroups(project).filter(group => group.kind === 'scene')) {
      const root = project.map.entities.find(entity => entity.id === group.rootId);
      const tree = button(group.name, event => selectObject(root, event.ctrlKey || event.metaKey), 'tree-link');
      tree.dataset.objectId = root.id;
      tree.addEventListener('dblclick', () => {
        if (project.scenes?.some(scene => scene.id === group.sceneId)) openSceneObject(group.sceneId);
        else openScript(root.id);
      });
      $('project-objects').append(tree);
    }
    for (const entity of project.map.entities.filter(item => grouped.has(item.id))) {
      const instance = sceneInstanceOf(project, entity.id);
      const count = counts.get(entity.id) || 0;
      if (!instance) {
        const tree = button(entity.name, event => selectObject(entity, event.ctrlKey || event.metaKey), 'tree-link');
        tree.dataset.objectId = entity.id;
        tree.addEventListener('dblclick', () => openScript(entity.id));
        $('project-objects').append(tree);
      }
      const script = button(`${entity.name} (${count})`, () => openScript(entity.id), 'tree-link');
      script.dataset.scriptScope = entity.id;
      $('object-scripts').append(script);
    }
    $('object-scripts').append(button('+ New object script sheet', () => attachObjectScriptSheet(), 'tree-link'));
    if (listed.length > OBJECT_ROW_LIMIT) {
      $('entities').append(make('p', `+ ${listed.length - OBJECT_ROW_LIMIT} more objects — select them on the map, or narrow the list with the project search.`, 'muted list-more'));
    }
  }
  // The highlight follows every click without rebuilding the lists.
  const selected = new Set(selectedEntityIds());
  for (const element of $('entities').children) element.classList.toggle('selected', selected.has(element.dataset.objectId));
  for (const element of $('project-objects').children) element.classList.toggle('selected', selected.has(element.dataset.objectId));
  for (const element of $('object-scripts').children) element.classList.toggle('selected', element.dataset.scriptScope === scriptScope);
  filterProject();
}
function attachObjectScriptSheet() {
  const entity = project.map.entities.find(item => item.id === selection?.id) ||
    project.map.entities.find(item => item.type !== 'player') || project.map.entities[0];
  if (!entity) throw new Error('Add an object before creating an object script sheet');
  edit(next => {
    const used = new Set([...next.eventSheets, ...next.eventGroups, ...next.events].map(item => item.id));
    let id = `object_${entity.id}_${next.eventSheets.length}`;
    while (used.has(id)) id += '_';
    next.eventSheets.push({ id, name: `${entity.name} script`.slice(0, 100), section: 'object', enabled: true, phase: 'afterPhysics' });
    next.eventGroups.push({ id: `${id}_group`, sheetId: id, name: `${entity.name} logic`.slice(0, 100), enabled: true });
    next.events.push({ id: `${id}_start`, name: `${entity.name} / on start`.slice(0, 100), sheetId: id, groupId: `${id}_group`,
      ownerId: entity.id, enabled: true, once: true, condition: { type: 'onStart' }, conditions: [], actions: [] });
    scriptScope = `$sheet:${id}`;
  }, `Created an editable object script sheet for ${entity.name}.`);
}
let projectFilterActive = false;
function filterProject() {
  const query = $('project-search').value.trim().toLowerCase();
  // With no search there is nothing to hide, and reading `textContent` for every object
  // and sheet on every render is what a filter that matches everything costs.
  if (!query && !projectFilterActive) return;
  projectFilterActive = Boolean(query);
  for (const parent of ['project-objects', 'object-scripts', 'engine-sheets', 'game-sheets']) {
    for (const element of $(parent).children) element.hidden = query ? !element.textContent.toLowerCase().includes(query) : false;
  }
}
function renderDoorProperties(parent, sector) {
  const section = make('div', undefined, 'property-section');
  const native = sectorMovers(project).get(sector.id), mover = sectorMover(project, sector);
  const kind = mover?.kind, elevator = kind === 'elevator', key = elevator ? 'elevator' : 'door';
  const settings = sector[key] || { initial: 'native', activation: 'native' };
  section.append(make('strong', `${elevator ? 'Elevator / moving floor' : kind ? 'Door' : 'Sector movement'} / ${sector.id}`));
  const changeMover = patch => edit(next => {
    const target = next.map.sectors.find(item => item.id === sector.id);
    target[key] = { initial: native ? 'native' : elevator ? 'lower' : 'closed',
      activation: native ? 'native' : 'manual', ...target[key], ...patch };
  }, 'Sector movement properties updated');
  if (!kind) {
    field(section, 'Movement', select([['none', 'None'], ['door', 'Create ceiling door'], ['elevator', 'Create elevator']],
      'none', value => {
        if (value === 'none') return;
        edit(next => {
          const target = next.map.sectors.find(item => item.id === sector.id);
          target[value] = value === 'door' ? { initial: 'closed', activation: 'manual' }
            : { initial: 'lower', activation: 'manual', lowerHeight: sector.floorHeight, upperHeight: sector.floorHeight + 64 };
        }, 'Sector movement created');
      }, 'Sector movement'));
    section.append(make('p', 'Existing imported doors and moving floors are detected automatically. Select the moving sector, not the surrounding room.', 'muted'));
    parent.append(section);
    return;
  }
  if (native) section.append(make('p', `Detected from ${native.sources.join('; ')}. Original triggers, locks and return cycles are retained with Imported activation.`, 'muted'));
  const heights = elevator ? elevatorHeights(project, sector) : doorHeights(project, sector);
  const initialOptions = elevator ? [['lower', 'Lowered'], ['upper', 'Raised']] : [['closed', 'Closed'], ['open', 'Open']];
  const nativeState = elevator ? Math.abs(sector.floorHeight - heights.lower) < .5 ? 'lowered'
    : Math.abs(sector.floorHeight - heights.upper) < .5 ? 'raised' : 'between endpoints'
    : sector.ceilingHeight <= heights.closed + .5 ? 'closed' : sector.ceilingHeight >= heights.open - .5 ? 'open' : 'partly open';
  if (native) initialOptions.unshift(['native', `Imported geometry (${nativeState})`]);
  field(section, elevator ? 'Initial elevator state' : 'Initial door state', select(initialOptions, settings.initial,
    value => changeMover({ initial: value }), 'Initial sector state'));
  const activations = [['proximity', 'Player proximity'], ['manual', 'Manual use (E)'], ['event-only', 'Events only']];
  if (native) activations.unshift(['native', 'Imported triggers / locks']);
  field(section, 'Activation', select(activations, settings.activation,
    value => changeMover({ activation: value }), 'Sector activation'));
  field(section, 'Activation distance (map units)', input(heights.radius, 'number', value => changeMover({ radius: value })));
  if (elevator) {
    field(section, 'Lower floor height', input(heights.lower, 'number', value => changeMover({ lowerHeight: value })));
    field(section, 'Upper floor height', input(heights.upper, 'number', value => changeMover({ upperHeight: value })));
    section.append(checkbox('Move ceiling with floor', heights.moveCeiling, value => changeMover({ moveCeiling: value })));
  } else {
    field(section, 'Open ceiling height', input(heights.open, 'number', value => changeMover({ openHeight: value })));
    field(section, 'Closed ceiling height', input(heights.closed, 'number', value => changeMover({ closedHeight: value })));
  }
  field(section, elevator ? 'Elevator speed (units / second)' : 'Door speed (units / second)',
    input(heights.speed, 'number', value => changeMover({ speed: value })));
  section.append(make('p', elevator ? 'Elevator actions raise, lower or toggle this floor. Choosing a custom activation mode replaces imported activation.'
    : 'Door actions open, close or toggle this ceiling. Choosing a custom activation mode replaces imported activation.', 'muted'));
  if (sector[key]) section.append(button(native ? 'Restore imported behavior' : 'Remove sector movement', () => edit(next => {
    delete next.map.sectors.find(item => item.id === sector.id)[key];
  }, native ? 'Imported sector behavior restored' : 'Sector movement removed')));
  parent.append(section);
}

/**
 * What a brush *is*: a solid volume, or a body of water the game swims in.
 *
 * Both are ordinary brushes — the planes, the tools, clipping and CSG do not change — so the type
 * is one switch with the water's own settings under it, not a second kind of object to learn.
 */
function renderBrushTypeControls(brush) {
  const holder = make('div');
  const water = isWaterBrush(brush);
  const row = make('div', undefined, 'field-grid');
  const solidButton = button('Solid', () => setSelectedBrushKind('solid'));
  const waterButton = button('Water body', () => setSelectedBrushKind('water'));
  // The studio's own "this one is on" look, rather than a class of its own.
  solidButton.classList.toggle('primary', !water);
  waterButton.classList.toggle('primary', water);
  row.append(solidButton, waterButton);
  holder.append(row);
  if (!water) {
    holder.append(make('p', 'A solid brush blocks movement, shots and sight. A water body is a volume you swim, float and sink in — nothing collides with it.', 'muted'));
    return holder;
  }
  const settings = waterSettings(brush);
  const change = patch => edit(next => {
    const target = next.map.brushes.find(entry => entry.id === brush.id);
    target.kind = 'water';
    target.water = { ...waterSettings(target), ...patch };
  }, 'Water updated');
  field(holder, 'Preset', select([['', 'Custom'], ...waterPresets().map(preset => [preset.id, preset.name])], '',
    value => {
      if (!value) return;
      edit(next => {
        const target = next.map.brushes.find(entry => entry.id === brush.id);
        target.kind = 'water';
        target.water = waterFromPreset(value);
      }, 'Water preset applied');
    }, 'Water preset'));
  const grid = make('div', undefined, 'field-grid');
  // A colour swatch rather than a text field: this is the same picker the sky tint uses.
  const colour = make('input');
  colour.type = 'color'; colour.value = settings.color;
  colour.setAttribute('aria-label', 'Water colour');
  colour.addEventListener('change', guard(() => change({ color: colour.value })));
  field(grid, 'Colour', colour);
  field(grid, 'Opacity', input(settings.opacity, 'number', value => change({ opacity: Math.max(0, Math.min(1, value)) })));
  field(grid, 'Buoyancy', input(settings.buoyancy, 'number', value => change({ buoyancy: value })));
  field(grid, 'Swim speed', input(settings.swimSpeed, 'number', value => change({ swimSpeed: value })));
  field(grid, 'Sink speed', input(settings.sinkSpeed, 'number', value => change({ sinkSpeed: value })));
  field(grid, 'Water drag', input(settings.drag, 'number', value => change({ drag: value })));
  field(grid, 'Speed in water', input(settings.speedScale, 'number', value => change({ speedScale: Math.max(.05, Math.min(1, value)) })));
  const currentGrid = make('div', undefined, 'field-grid');
  for (const axis of ['x', 'y', 'z']) {
    field(currentGrid, `Current ${axis.toUpperCase()}`, input(settings.current?.[axis] ?? 0, 'number',
      value => change({ current: { ...settings.current, [axis]: value } })));
  }
  holder.append(grid, make('h4', 'Current'), currentGrid);
  holder.append(checkbox('Draw the top surface only', settings.surfaceOnly !== false,
    value => change({ surfaceOnly: value })));
  holder.append(button('Water look…', () => openShaderLook(brush.shaderId || '')));
  holder.append(make('p', 'Buoyancy 1 holds a swimmer at the depth they stopped at; above 1 they rise, below 1 they sink. Objects float where the water they displace matches their weight.', 'muted'));
  return holder;
}

/**
 * Whether the brush is drawn in the game.
 *
 * A checkbox rather than a button because it is a state a mapper comes back to: the brush stays in
 * the world, so the panel has to say which way it currently is. The line under it says what an
 * invisible brush still does, because "invisible" reads like "gone" and losing the collider with it
 * would be the opposite of what a clip volume is for.
 */
function renderBrushVisibilityControls(brush) {
  const holder = make('div');
  const hidden = isInvisibleBrush(brush);
  holder.append(checkbox('Invisible in game', !hidden, value => {
    edit(next => {
      const target = next.map.brushes.find(entry => entry.id === brush.id);
      if (target) target.visible = value;
    }, value ? 'Brush is drawn again' : 'Brush is invisible in game, but still solid');
  }));
  holder.append(make('p', hidden
    ? 'Not drawn in play — and still solid: the player stands on it, shots and sight stop at it. It is drawn as a dashed outline here so it can be selected.'
    : 'Drawn and solid. Turn this off to build a collider the player cannot see — a clip volume, an invisible ceiling, a boundary wall.', 'muted'));
  holder.append(button('Hide every selected brush', () => setSelectedBrushesVisible(false)));
  if (hidden) holder.append(button('Draw every selected brush', () => setSelectedBrushesVisible(true)));
  return holder;
}

/**
 * Copies a library shader into the project and returns the id of the copy.
 *
 * A level keeps the copy rather than a path, so the look it was built with survives the folder
 * changing — and a mapper can edit the copy without editing the engine's library. Called inside an
 * edit, on the project that is already being changed.
 */
function installLibraryShader(next, folder) {
  const entry = libraryShader(folder);
  if (!entry) throw new Error(`The shader library has no "${folder}"`);
  next.shaders ||= [];
  const existing = next.shaders.find(shader => shader.library === entry.folder);
  if (existing) {
    // Applying the same library shader twice must not leave two copies drifting apart.
    if (entry.language === 'glsl') existing.source = entry.source;
    existing.uniforms = { ...entry.uniforms, ...existing.uniforms };
    return existing.id;
  }
  const used = projectIds(next);
  let id = entry.folder.replace(/[^a-z0-9]+/gi, '_').toLowerCase(), suffix = 1;
  while (used.has(id)) id = `${entry.folder.replace(/[^a-z0-9]+/gi, '_').toLowerCase()}_${suffix++}`;
  next.shaders.push(shaderFromLibrary(entry, id));
  return id;
}

/** The library's shaders of one kind, as `[value, label]` pairs for a select. */
function libraryOptions(kind) {
  return libraryShadersOfKind(kind).map(entry => [`library:${entry.folder}`, entry.name]);
}

/** The shader a brush — or one face of it — is drawn with. */
function renderBrushShaderControls(brush) {
  const holder = make('div');
  const shaders = project.shaders || [];
  const value = brush.shaderId || '';
  field(holder, 'Brush shader', select([['', 'No shader'], ...shaders.map(shader => [shader.id, shader.name]),
    ...libraryOptions('surface')], value,
    id => edit(next => {
      const target = next.map.brushes.find(entry => entry.id === brush.id);
      if (id.startsWith('library:')) target.shaderId = installLibraryShader(next, id.slice('library:'.length));
      else if (id) target.shaderId = id;
      else delete target.shaderId;
    }, id ? 'Shader applied to the brush' : 'Brush shader removed'), 'Brush shader'));
  holder.append(button(isWaterBrush(brush) ? 'Water look…' : 'Adjust the look…', () => openShaderLook(brush.shaderId || '')));
  holder.append(make('p', 'Every brush can run a shader — a water body already runs the engine\'s water effect. A face can run one of its own instead.', 'muted'));
  return holder;
}

/**
 * The dials a shader exposes, in a window that does not block the view.
 *
 * A shader is a look, so it can only be judged on the thing it is drawing: a modal dialog would
 * hide the water it is adjusting, and a field in the inspector would be read from a panel that
 * covers the viewport on a narrow window. This is a *non-modal* window — the viewport stays live
 * behind it, so a slider can be dragged while watching the surface answer.
 *
 * A drag writes straight into the compiled effect's uniforms, which is what makes the surface
 * follow the pointer without a recompile, and letting go commits the number to the project once,
 * as one undo step.
 */
let shaderLookDialog = null;
const SHADER_LOOK_RANGES = {
  // name: [min, max, step] — the shipped water dials first, then a sane default for anything else.
  waveHeight: [0, 20, .25], waveSpeed: [0, 4, .05], ripple: [0, 2, .02],
  chop: [0, 2.5, .05], density: [0, 1, .05], fresnel: [.5, 6, .1],
  refraction: [0, 1.5, .02], foam: [0, 2, .02], sun: [0, 2, .02],
  absorption: [0, 2, .02], depth: [0.2, 20, .1],
  exposure: [.1, 2, .01], patch: [16, 600, 1], tileSize: [8, 400, 1],
  // Native water: a yes/no reflection mode and how much the surface is disturbed by what touches
  // it. They are numbers because every shader dial in a project is one, but a 0/1 slider is the
  // toggle the setting means.
  screenSpaceReflections: [0, 1, 1], idleWaves: [0, 1, .05], objectWaves: [0, 1, .05],
};
/** A dial's name is its uniform, so the window says what the number does instead. */
const SHADER_LOOK_LABELS = {
  screenSpaceReflections: 'Screen-space reflections (0 rays, 1 screen)',
  idleWaves: 'Idle waves', objectWaves: 'Waves from objects and the player',
};
function openShaderLook(preferredId = '') {
  const preferred = (project.shaders || []).find(shader => shader.id === preferredId);
  const shaders = (project.shaders || []).filter(shader => Object.keys(shader.uniforms || {}).length);
  if (preferred && !Object.keys(preferred.uniforms || {}).length) {
    status(`${preferred.name} uses its native water simulation and has no adjustable dials`);
    return;
  }
  if (!shaders.length) { status('This project has no shader with adjustable dials yet', true); return; }
  // The brush's own shader, or the water one by name, or whatever has dials: a mapper who asked for
  // a water body's look should not be shown an unrelated effect because their brush lost its link.
  const chosen = shaders.find(shader => shader.id === preferredId)
    || shaders.find(shader => shader.name === WATER_SHADER_NAME) || shaders[0];
  if (!shaderLookDialog) {
    shaderLookDialog = make('dialog');
    shaderLookDialog.className = 'shader-look';
    shaderLookDialog.setAttribute('aria-label', 'Shader look');
    // Non-modal: show(), never showModal(). The point of the window is to watch what it changes.
    // Closing takes the element with it: a closed dialog left in the page is the stale one the next
    // open would find, showing the dials of whatever shader was chosen before.
    shaderLookDialog.addEventListener('close', () => { shaderLookDialog.remove(); shaderLookDialog = null; });
  }
  shaderLookDialog.replaceChildren();
  shaderLookDialog.append(make('h2', 'Shader look'));
  let shaderId = chosen.id;
  const body = make('div', 'shader-look-body');
  const shaderField = select(shaders.map(shader => [shader.id, shader.name]), shaderId, id => {
    shaderId = id; drawDials(); }, 'Shader');
  const head = make('div', undefined, 'shader-look-head');
  field(head, 'Shader', shaderField);
  shaderLookDialog.append(head);
  shaderLookDialog.append(body);
  shaderLookDialog.append(make('p', 'Every dial is stored in the project. The water body reads its height and speed as well, so the surface moves as the numbers do.', 'muted'));
  // A non-modal dialog does not close on Escape by itself, and it has no title bar: without this
  // button there is no way out of the window at all.
  const close = button('Close', () => shaderLookDialog?.close());
  close.className = 'shader-look-close';
  shaderLookDialog.append(close);
  shaderLookDialog.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); shaderLookDialog?.close(); } });

  function drawDials() {
    const shader = (project.shaders || []).find(item => item.id === shaderId);
    body.replaceChildren();
    if (!shader) return;
    const native = shader.language === 'reference-water';
    for (const [name, value] of Object.entries(shader.uniforms || {})) {
      const [low, high, step] = SHADER_LOOK_RANGES[name] || [0, 10, .05];
      const row = make('div', undefined, 'shader-look-row');
      const readout = make('output', String(Math.round(value * 100) / 100));
      const slider = make('input');
      slider.type = 'range';
      slider.min = String(low); slider.max = String(high); slider.step = String(step);
      slider.value = String(value);
      slider.setAttribute('aria-label', name);
      slider.addEventListener('input', guard(() => {
        const next = Number(slider.value);
        readout.textContent = String(Math.round(next * 100) / 100);
        // Live: the compiled effect's own uniform box. Nothing is cloned or recompiled, so the
        // surface answers the slider in the same frame.
        const live = sceneEditor?.shaderUniforms?.(shaderId)?.[name];
        if (live) live.value = next;
        else if (native) {
          // The water reads its dials from the shader it was assigned, so a dragged number has to
          // reach the renderer, not a compiled effect. Both views are the same renderer as play's.
          sceneEditor?.referenceWaterDial?.(shaderId, name, next);
          previewRenderer?.setReferenceWaterDial?.(shaderId, name, next);
        } else if (runtime?.shaderUniforms) runtime.shaderUniforms[name] = next;
        mapNeedsDraw = true;
      }));
      const commit = () => {
        const next = Number(slider.value);
        edit(project_ => {
          const target = (project_.shaders || []).find(item => item.id === shaderId);
          if (target) { target.uniforms ||= {}; target.uniforms[name] = next; }
        }, `${name} set to ${Math.round(next * 100) / 100}`);
        sceneEditor?.commitReferenceWaterDial?.(shaderId, name);
        previewRenderer?.clearReferenceWaterDial?.(shaderId, name);
        drawDials();
      };
      slider.addEventListener('change', guard(commit));
      row.append(make('label', SHADER_LOOK_LABELS[name] || name), slider, readout);
      body.append(row);
    }
    if (native) {
      // The one dial that trades the look for frames, said in words: 0 traces both rays, 1 reads
      // both from the picture of the level. Nothing else on this panel changes what the frame costs
      // by an order of magnitude, so it is worth a sentence.
      body.append(make('p', 'Screen-space reflections 0 traces the reflected and the refracted ray: the reference look. 1 reads both from the level as it was drawn, so no ray pass runs — the fast setting — at the cost of what is off screen and of the caustics the traced refraction carries.', 'muted'));
    } else body.append(button('Reset to the shipped water', () => edit(project_ => {
      const shader = (project_.shaders || []).find(item => item.id === shaderId);
      if (shader) shader.uniforms = { ...waterDefaults() };
    }, 'Water look reset')));
  }
  drawDials();
  if (!shaderLookDialog.isConnected) document.body.append(shaderLookDialog);
  if (!shaderLookDialog.open) shaderLookDialog.show();
}


/**
 * Make one brush the given kind, inside an edit that is already running.
 *
 * A water body brings its own look: the engine's water shader is added to the project the first
 * time one is made, and the brush is pointed at it. Without that a pool would be a flat blue slab
 * until the mapper found the shader list, which is not what "make it water" should mean.
 */
function applyKindToBrush(next, brush, kind) {
  setBrushKind(next, brush.id, kind);
  if (kind !== 'water') return;
  brush.water = { ...waterFromPreset('lake'), ...(brush.water || {}) };
  if (!brush.shaderId) brush.shaderId = waterShaderId(next);
}

/** A water body's settings for a report, or null for a brush that is not one. */
function frameWater(brush) {
  if (!isWaterBrush(brush)) return null;
  const settings = waterSettings(brush);
  return { color: settings.color, opacity: settings.opacity, buoyancy: settings.buoyancy,
    swimSpeed: settings.swimSpeed, sinkSpeed: settings.sinkSpeed, speedScale: settings.speedScale,
    surfaceOnly: settings.surfaceOnly !== false };
}

/** Turn the selected brushes (or the brush of the selected face) into one kind. */
function setSelectedBrushKind(kind) {
  const ids = selectedBrushIds();
  if (!ids.length) { status('Select a brush first', true); return; }
  edit(next => {
    for (const id of ids) {
      const target = next.map.brushes.find(entry => entry.id === id);
      if (target) applyKindToBrush(next, target, kind);
    }
  }, kind === 'water' ? 'Water body: swims, floats and submerges' : 'Brush is solid again');
}

/**
 * Draw the selected brushes in the game, or make them a collider only.
 *
 * An invisible brush is not a deleted one and not a passable one: everything that draws the level
 * skips it and everything that traces the level keeps it, so the player still stands on it, a
 * monster still cannot see through it and a rocket still stops in it. That is what a mapper builds
 * a clip volume for, and the same flag a compiled map's `clip` brushes arrive with.
 */
function setSelectedBrushesVisible(visible) {
  const ids = selectedBrushIds();
  if (!ids.length) { status('Select a brush first', true); return; }
  edit(next => { setBrushesVisible(next, ids, visible); },
    ids.length > 1
      ? `${ids.length} brushes ${visible ? 'drawn' : 'invisible in game, still solid'}`
      : visible ? 'Brush is drawn again' : 'Brush is invisible in game, but still solid');
}

/**
 * A brush's properties. The numbers are its bounding planes, and changing one moves that
 * plane — the same thing as dragging the matching face, so typing and dragging never disagree.
 */
function renderBrushInspector(parent, brush) {
  const bounds = brushBounds(brush);
  // An invisible brush is not drawn, so the panel is the only place that can say it is selected.
  $('selection-kind').textContent = isInvisibleBrush(brush) ? 'Brush (invisible in game)' : 'Brush';
  field(parent, 'Name', input(brush.name || 'Brush', 'text', value => edit(next => {
    next.map.brushes.find(entry => entry.id === brush.id).name = value;
  }, 'Brush renamed')));
  const moveTo = (axis, value) => edit(next => {
    const current = brushBounds(next.map.brushes.find(entry => entry.id === brush.id));
    const delta = { x: 0, y: 0, z: 0 };
    delta[axis] = value - current[axis];
    moveBrush(next, brush.id, delta);
  }, 'Brush moved');
  const extent = (axis, value, side) => edit(next => {
    setBrushFacePosition(next, brush.id, axis, side, value);
  }, 'Brush resized');
  const grid = make('div', undefined, 'field-grid');
  field(grid, 'X', input(bounds.x, 'number', value => moveTo('x', value)));
  field(grid, 'Y', input(bounds.y, 'number', value => moveTo('y', value)));
  field(grid, 'Z', input(bounds.z, 'number', value => moveTo('z', value)));
  field(grid, 'Width', input(bounds.width, 'number', value => extent(0, bounds.x + Math.max(1, value), 1)));
  field(grid, 'Depth', input(bounds.depth, 'number', value => extent(1, bounds.y + Math.max(1, value), 1)));
  field(grid, 'Height', input(bounds.height, 'number', value => extent(2, bounds.z + Math.max(1, value), 1)));
  parent.append(grid);
  parent.append(make('h3', 'Brush type'), renderBrushTypeControls(brush));
  parent.append(make('h3', 'Visibility'), renderBrushVisibilityControls(brush));
  parent.append(make('h3', 'Shader'), renderBrushShaderControls(brush));
  parent.append(make('h3', 'Brush editing'));
  parent.append(
    button('Face mode', () => { setBrushMode('face'); status('Face mode: click a face to select it, drag to move it along its normal.'); }),
    button('Edge mode', () => { setBrushMode('edge'); status('Edge mode: click or drag an edge to reshape the brush.'); }),
    button('Corner mode', () => { setBrushMode('vertex'); status('Corner mode: drag a corner to reshape the brush.'); }),
    button('Object mode', () => setBrushMode('object')));
  parent.append(make('h3', 'Operations'));
  parent.append(
    button('Clip with a line…', () => startClip(brush.id)),
    button('Knife: split with a line…', () => startClip(brush.id, true)),
    button('Hollow…', () => hollowSelectedBrush()),
    button('Merge with another brush', () => mergeSelectedBrushes()),
    button('Subtract another brush', () => subtractSelectedBrush()),
    button('Duplicate', () => duplicateSelectedBrush()),
    button('Delete brush', () => edit(next => { removeBrushes(next, [brush.id]); }, 'Brush deleted')));
  parent.append(make('h3', 'Faces'));
  const faces = brushGeometry(brush).faces;
  for (const face of faces) {
    const plane = face.plane;
    const label = `Face ${face.index + 1} (${plane.normal.map(value => Math.round(value * 100) / 100).join(', ')})`;
    const row = make('div', undefined, 'field-grid');
    const textureName = project.assets?.find(asset => asset.id === facesOf(brush)[face.index]?.texture)?.name || 'White filler';
    row.append(button(`${label} · ${textureName}`, () => {
      selection = { kind: 'brushFace', id: brush.id, face: face.index };
      renderInspector(); mapNeedsDraw = true;
    }));
    parent.append(row);
  }
  parent.append(make('p', brush.mesh
    ? 'This brush is an editable surface mesh. Faces may be open or concave; solid clipping, hollowing and CSG require a convex brush.'
    : 'Brushes are convex plane volumes. Component deletion, inset, loop cut or mesh knife converts them to editable surfaces.', 'muted'));
}

/** One face: its texture, UV axes and the push along its normal. */
function renderBrushFaceInspector(parent, brush) {
  const face = facesOf(brush)[selection.face];
  $('selection-kind').textContent = 'Brush face';
  if (!face) {
    parent.append(make('p', 'That face no longer exists. Re-select the brush.', 'muted'));
    return;
  }
  const plane = facePlane(face);
  parent.append(make('h2', `Face ${selection.face + 1}`),
    make('p', `normal ${plane.normal.map(value => Math.round(value * 1000) / 1000).join(', ')} · offset ${Math.round(plane.distance * 100) / 100}`, 'muted'));
  const change = patch => {
    const faces = selectedBrushFaces();
    edit(next => {
      for (const target of faces) setBrushFaceMaterial(next, target.brushId, target.faceIndex, patch);
    }, faces.length > 1 ? `${faces.length} faces changed` : 'Face changed');
  };
  imageAssetField(parent, 'Texture', face.texture, value => change({ texture: value }), ['texture', 'flat', 'sprite']);
  field(parent, 'Texture X offset', input(face.offsetX ?? 0, 'number', value => change({ offsetX: value })));
  field(parent, 'Texture Y offset', input(face.offsetY ?? 0, 'number', value => change({ offsetY: value })));
  field(parent, 'X scale', input(face.scaleX ?? 1, 'number', value => change({ scaleX: value })));
  field(parent, 'Y scale', input(face.scaleY ?? 1, 'number', value => change({ scaleY: value })));
  field(parent, 'Rotation', input(face.rotation ?? 0, 'number', value => change({ rotation: value })));
  if (face.uvBasis) {
    parent.append(make('p', 'This face keeps the texture basis from the imported .map. Changing an offset, scale or rotation replaces it with the value you type.', 'muted'));
  }
  field(parent, 'Push along normal', input(0, 'number', value => {
    const targets = selectedBrushFaces();
    edit(next => { moveBrushFaces(next, targets, value); }, targets.length > 1 ? 'Faces pushed' : 'Face pushed');
  }));
  parent.append(button('Extrude selected faces…', extrudeSelectedFaces));
  parent.append(button('Inset selected faces', insetSelectedFaces));
  parent.append(button('Invert selected faces', invertSelectedFaces));
  parent.append(button('Mesh knife…', startMeshKnife));
  field(parent, 'Shader', select([['', 'Same as the brush'], ...(project.shaders || []).map(shader => [shader.id, shader.name]),
    ...libraryOptions('surface')],
    face.shaderId || '', id => {
      const targets = selectedBrushFaces();
      edit(next => {
        const shaderId = id.startsWith('library:') ? installLibraryShader(next, id.slice('library:'.length)) : id || undefined;
        for (const target of targets) setBrushFaceMaterial(next, target.brushId, target.faceIndex, { shaderId });
      }, targets.length > 1 ? `${targets.length} face shaders changed` : 'Face shader changed');
    }, 'Face shader'));
  parent.append(button('Back to the brush', () => { selection = { kind: 'brush', id: brush.id }; render(); }));
  parent.append(make('p', brush.mesh
    ? 'A surface face shares its corners with adjacent faces; pushing it moves those corners.'
    : 'A face is a plane and a texture frame. Moving it keeps that frame, so a texture does not slide when a wall is pushed out.', 'muted'));
}

/**
 * Switch the brush tool between whole-brush and component editing.
 *
 * The selection follows the tool, because a face selection in object mode would show a face
 * highlight with no way to edit it. The 3D view rebuilds its pickable meshes so the same tool
 * decides what a click means in both views.
 */
function setBrushMode(mode) {
  if (meshKnifeDraft && !finishMeshKnife()) return;
  closeBrushAmend();
  const ids = selection?.kind?.startsWith('brush')
    ? [...new Set([...(selection.componentScope || []), ...selectedBrushIds()])] : [];
  let converted = null;
  const componentModes = { brushFace: 'face', brushEdge: 'edge', brushVertex: 'vertex' };
  if (componentModes[selection?.kind] && mode !== 'object' && mode !== componentModes[selection.kind]) {
    syncMultiSelection();
    const oldKind = selection.kind, oldKeys = new Set(multiSelection);
    converted = [];
    for (const id of ids) {
      const brush = (project.map.brushes || []).find(item => item.id === id);
      if (!brush) continue;
      const geometry = brushGeometry(brush), edges = brushEdgeIndexes(brush);
      const vertexKey = index => `${id}:${index}`;
      const faceVertices = face => face.points.map(point => geometry.vertices.findIndex(vertex =>
        Math.hypot(...vertex.map((value, axis) => value - point[axis])) < 1e-4));
      const selectedVertices = new Set();
      if (oldKind === 'brushEdge') edges.forEach((edge, index) => {
        if (oldKeys.has(`${id}:${index}`)) edge.forEach(vertex => selectedVertices.add(vertex));
      });
      if (oldKind === 'brushVertex') geometry.vertices.forEach((_, index) => {
        if (oldKeys.has(vertexKey(index))) selectedVertices.add(index);
      });
      if (oldKind === 'brushFace') for (const face of geometry.faces) {
        if (oldKeys.has(`${id}:${face.index}`))
          for (const vertex of faceVertices(face)) if (vertex >= 0) selectedVertices.add(vertex);
      }
      if (mode === 'edge') edges.forEach((edge, index) => {
        const fromFace = oldKind === 'brushFace' && geometry.faces.some(face =>
          oldKeys.has(`${id}:${face.index}`) && edge.every(vertex => faceVertices(face).includes(vertex)));
        if (fromFace || oldKind === 'brushVertex' && edge.every(vertex => selectedVertices.has(vertex)))
          converted.push(`${id}:${index}`);
      });
      else if (mode === 'vertex') for (const vertex of selectedVertices) converted.push(vertexKey(vertex));
      else for (const face of geometry.faces) {
        const vertices = faceVertices(face);
        if (vertices.length >= 3 && vertices.every(vertex => selectedVertices.has(vertex)))
          converted.push(`${id}:${face.index}`);
      }
    }
  }
  brushMode = mode;
  if (converted) {
    const kind = mode === 'edge' ? 'brushEdge' : mode === 'vertex' ? 'brushVertex' : 'brushFace';
    if (converted.length) {
      const separator = converted[0].lastIndexOf(':');
      selection = { kind, id: converted[0].slice(0, separator), componentScope: ids,
        ...(kind === 'brushFace' ? { face: Number(converted[0].slice(separator + 1)) }
          : { index: Number(converted[0].slice(separator + 1)) }) };
      multiSelection = converted; multiSelectionKind = kind; lastPrimarySelection = converted[0];
    } else {
      selection = ids.length ? { kind: 'brush', id: ids[0] } : null;
      multiSelection = ids; multiSelectionKind = ids.length ? 'brush' : null; lastPrimarySelection = ids[0] || null;
    }
  } else if (selection?.kind?.startsWith('brush')) {
    if (mode === 'face') selection = { kind: 'brushFace', id: selection.id, face: selection.face ?? 0, componentScope: ids };
    else if (mode === 'edge') selection = { kind: 'brushEdge', id: selection.id, index: selection.kind === 'brushEdge' ? selection.index : 0, componentScope: ids };
    else if (mode === 'vertex') selection = { kind: 'brushVertex', id: selection.id, index: selection.index ?? 0, componentScope: ids };
    else {
      selection = { kind: 'brush', id: selection.id };
      multiSelection = ids;
      multiSelectionKind = 'brush';
      lastPrimarySelection = selection.id;
    }
  }
  sceneEditor?.refreshBrushes();
  render();
}
function startClip(brushId, knife = false) {
  if (meshKnifeDraft && !finishMeshKnife()) return;
  selection = { kind: 'brush', id: brushId };
  clipDraft = { brushId, points: [], hover: null, knife };
  $('tool').value = 'select';
  status(knife
    ? 'Knife: click two points in a 2D view to place the cutting plane. Enter splits the brush, Escape cancels.'
    : 'Clip: click two points in a 2D view to place the cutting plane. Enter clips, Shift+Enter keeps both halves, Escape cancels.');
  mapNeedsDraw = true;
}
function startMeshKnife() {
  if (meshKnifeDraft) { status('Mesh knife is already active'); return; }
  const targets = selectedBrushFaces();
  if (targets.length !== 1) throw new Error('Select one face for the mesh knife');
  if (isWaterBrush(project.map.brushes.find(brush => brush.id === targets[0].brushId)))
    throw new Error('Water volumes cannot be edited as surface meshes');
  clipDraft = null;
  meshKnifeDraft = { brushId: targets[0].brushId, face: targets[0].faceIndex, points: [], hover: null };
  $('tool').value = 'mesh-knife';
  if (sceneMode !== '3d') setSceneMode('3d');
  status('Mesh knife: click points on the selected brush, including shared edges. Enter applies, Escape cancels.');
}
function cancelMeshKnife() {
  if (!meshKnifeDraft) return;
  meshKnifeDraft = null;
  if ($('tool').value === 'mesh-knife') $('tool').value = 'select';
  status('Mesh knife cancelled');
}
function finishMeshKnife() {
  if (!meshKnifeDraft) return true;
  const draft = meshKnifeDraft;
  if (!draft.points.length) { cancelMeshKnife(); return true; }
  meshKnifeDraft = null;
  try {
    let result;
    const triangulate = (outer, hole) => ShapeUtils.triangulateShape(
      outer.map(point => new Vector2(...point)), hole.length ? [hole.map(point => new Vector2(...point))] : []);
    const paths = [];
    for (let i = 1; i < draft.points.length; i++) {
      const point = draft.points[i], previous = draft.points[i - 1];
      const toArray = value => [value.x, value.y, value.z];
      const last = paths.at(-1);
      if (last?.face === point.segmentFace) last.points.push(toArray(point));
      else paths.push({ face: point.segmentFace, points: [toArray(previous), toArray(point)] });
    }
    if (!paths.length) throw new Error('A knife path needs at least two points');
    edit(next => { result = editBrushMesh(next, draft.brushId, 'knifePaths', paths, triangulate); }, 'Mesh knife cut');
    if ($('tool').value === 'mesh-knife') $('tool').value = 'select';
    brushMode = 'vertex';
    restoreBrushVertexSelection(result.vertices.map(vertexIndex => ({ brushId: draft.brushId, vertexIndex })));
    render();
    return true;
  } catch (error) {
    meshKnifeDraft = draft;
    status(error.message, true);
    return false;
  }
}
function applyClip(keepBoth) {
  if (!clipDraft?.points?.length) return;
  const [a, b] = clipDraft.points;
  if (!a || !b) { status('Clip needs two points', true); return; }
  try {
    const plane = clipPlaneFromView(mapProjection, a, b);
    const split = clipDraft.knife || keepBoth;
    edit(next => { clipBrush(next, clipDraft.brushId, plane, { keepBoth: split }); },
      split ? 'Brush split in two' : 'Brush clipped');
  } catch (error) { status(error.message, true); return; }
  clipDraft = null;
  mapNeedsDraw = true;
}
function hollowSelectedBrush() {
  if (selection?.kind !== 'brush' && selection?.kind !== 'brushFace') { status('Select a brush to hollow', true); return; }
  const thickness = Number($('grid').value) || 16;
  try {
    let walls;
    edit(next => { walls = hollowBrush(next, selection.id, thickness); }, `Brush hollowed with ${thickness}-unit walls`);
    brushMode = 'object';
    selection = { kind: 'brush', id: walls[0].id };
    multiSelection = walls.map(wall => wall.id);
    multiSelectionKind = 'brush';
    lastPrimarySelection = selection.id;
    syncTransformModes();
    render();
  } catch (error) { status(error.message, true); }
}
function closeBrushAmend() {
  if (!brushAmend) return;
  brushAmend = null;
  $('brush-amend').hidden = true;
  $('brush-amend-error').textContent = '';
}
function showBrushAmend(kind) {
  const mesh = kind !== 'extrude';
  $('brush-amend-title').textContent = kind === 'inset' ? 'Inset face' : kind === 'loop' ? 'Loop cut' : 'Extrude faces';
  for (const id of ['brush-amend-distance-label', 'brush-amend-direction-label', 'brush-amend-even-label'])
    $(id).hidden = mesh;
  $('brush-amend-percent-label').hidden = !mesh;
  $('brush-amend-cuts-label').hidden = kind !== 'loop';
  $('brush-amend').hidden = false;
}
function extrusionDirection(source, targets, choice) {
  const axes = { '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0],
    '-y': [0, -1, 0], '+z': [0, 0, 1], '-z': [0, 0, -1] };
  if (choice === 'outward') return null;
  if (choice in axes) return axes[choice];
  if (choice !== 'average') throw new Error('Unknown extrusion direction');
  return targets.reduce((sum, target) => {
    const brush = (source.map.brushes || []).find(item => item.id === target.brushId);
    const face = brush && facesOf(brush)[target.faceIndex];
    if (!face) throw new Error('That face no longer exists');
    return facePlane(face).normal.map((value, index) => sum[index] + value);
  }, [0, 0, 0]);
}
function selectExtrusionCaps(created) {
  multiSelection = created.map(brush => `${brush.id}:1`);
  multiSelectionKind = 'brushFace';
  selection = { kind: 'brushFace', id: created[0].id, face: 1 };
  lastPrimarySelection = multiSelection[0];
  brushMode = 'face';
}
function amendExtrusion() {
  if (!brushAmend) return;
  const state = brushAmend;
  if (project !== state.current) { closeBrushAmend(); status('The project changed; geometry controls were closed', true); return; }
  if (state.operation) {
    try {
      const text = $('brush-amend-percent').value.trim(), percent = Number(text);
      if (!text || !Number.isFinite(percent) || percent <= 0 || percent >= 100)
        throw new Error('Offset must be between 0 and 100 percent');
      const next = cloneProjectForEdit(state.baseline, { shareActors: true });
      const cuts = state.operation === 'loop' ? Number($('brush-amend-cuts').value) : 1;
      const vertices = state.operation === 'inset'
        ? insetMeshTargets(next, state.targets, percent / 100)
        : editBrushMesh(next, state.target.brushId, 'loop', state.index, percent / 100, cuts).vertices
          .map(vertexIndex => ({ brushId: state.target.brushId, vertexIndex }));
      syncRampModels(next);
      validateProject(next, { fast: true });
      project = next;
      state.current = next;
      restoreBrushVertexSelection(vertices);
      dirty = true;
      editVersion++;
      $('brush-amend-error').textContent = '';
      persistDraft();
      render();
      globalThis.__opendleWindows?.commit(project);
      status('Geometry updated');
    } catch (error) {
      $('brush-amend-error').textContent = error.message;
      status(error.message, true);
    }
    return;
  }
  try {
    const text = $('brush-amend-distance').value.trim(), distance = Number(text);
    if (!text || !Number.isFinite(distance) || distance <= 0) throw new Error('Extrusion distance must be a positive number');
    const direction = extrusionDirection(state.baseline, state.targets, $('brush-amend-direction').value);
    const next = cloneProjectForEdit(state.baseline, { shareActors: true });
    const created = state.targets.map(target => extrudeBrushFace(next, target.brushId, target.faceIndex, distance,
      { direction, even: $('brush-amend-even').checked }));
    syncRampModels(next);
    validateProject(next, { fast: true });
    project = next;
    state.current = next;
    selectExtrusionCaps(created);
    dirty = true;
    editVersion++;
    $('brush-amend-error').textContent = '';
    persistDraft();
    render();
    globalThis.__opendleWindows?.commit(project);
    status('Extrusion updated');
  } catch (error) {
    $('brush-amend-error').textContent = error.message;
    status(error.message, true);
  }
}
$('brush-amend').addEventListener('input', amendExtrusion);
$('brush-amend').addEventListener('submit', event => { event.preventDefault(); closeBrushAmend(); });
document.addEventListener('pointerdown', event => {
  if (brushAmend && !$('brush-amend').contains(event.target)) closeBrushAmend();
}, true);
document.addEventListener('keydown', event => {
  if (!brushAmend) return;
  if (event.code === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeBrushAmend();
  } else if (!$('brush-amend').contains(event.target)) closeBrushAmend();
}, true);
async function extrudeSelectedFaces() {
  const targets = selectedBrushFaces();
  if (!targets.length) { status('Select a brush face to extrude', true); return; }
  const baseline = project;
  const answer = await askText('Extrude selected faces outwards by how many units?', String(Number($('grid').value)));
  if (answer === null) return;
  if (project !== baseline) { status('The project changed while extrusion was open; select the faces and try again', true); return; }
  const distance = Number(answer.trim());
  if (!answer.trim() || !Number.isFinite(distance) || distance <= 0) {
    status('Extrusion distance must be a positive number', true); return;
  }
  const created = [];
  try {
    edit(next => {
      for (const target of targets) created.push(extrudeBrushFace(next, target.brushId, target.faceIndex, distance));
    }, targets.length > 1 ? `${targets.length} faces extruded` : 'Face extruded');
  } catch (error) { status(error.message, true); return; }
  selectExtrusionCaps(created);
  brushAmend = { baseline, targets, current: project };
  $('brush-amend-distance').value = String(distance);
  $('brush-amend-direction').value = 'outward';
  $('brush-amend-even').checked = false;
  showBrushAmend('extrude');
  render();
}

function insetMeshTargets(next, targets, offset) {
  const sorted = [...targets].sort((a, b) => a.brushId.localeCompare(b.brushId) || b.faceIndex - a.faceIndex);
  return sorted.flatMap(target => editBrushMesh(next, target.brushId, 'inset', target.faceIndex, offset).vertices
    .map(vertexIndex => ({ brushId: target.brushId, vertexIndex })));
}

function insetSelectedFaces() {
  const targets = selectedBrushFaces();
  if (!targets.length) throw new Error('Select at least one face to inset');
  const baseline = project;
  let vertices;
  edit(next => { vertices = insetMeshTargets(next, targets, .5); }, 'Faces inset');
  brushMode = 'vertex';
  restoreBrushVertexSelection(vertices);
  brushAmend = { baseline, targets, operation: 'inset', current: project };
  $('brush-amend-percent').value = '50';
  showBrushAmend('inset');
  render();
}

function loopCutSelectedEdge() {
  const targets = selectedBrushEdges();
  if (targets.length !== 1) throw new Error('Select one edge to start a loop cut');
  const target = targets[0];
  const baseline = project;
  let result;
  edit(next => { result = editBrushMesh(next, target.brushId, 'loop', target.edgeIndex, .5); }, 'Loop cut created');
  brushMode = 'vertex';
  restoreBrushVertexSelection(result.vertices.map(vertexIndex => ({ brushId: target.brushId, vertexIndex })));
  brushAmend = { baseline, target, operation: 'loop', index: target.edgeIndex, current: project };
  $('brush-amend-percent').value = '50';
  $('brush-amend-cuts').value = '1';
  showBrushAmend('loop');
  render();
}

function knifeSelectedCorners() {
  const targets = selectedBrushVertices();
  if (targets.length !== 2 || targets[0].brushId !== targets[1].brushId)
    throw new Error('Select two corners on the same face to cut');
  const brush = project.map.brushes.find(item => item.id === targets[0].brushId);
  const geometry = brushGeometry(brush), indexes = targets.map(target => target.vertexIndex);
  const face = geometry.faces.find(entry => {
    const corners = entry.points.map(point => geometry.vertices.findIndex(vertex =>
      Math.hypot(...vertex.map((value, axis) => value - point[axis])) < 1e-4));
    const a = corners.indexOf(indexes[0]), b = corners.indexOf(indexes[1]);
    return a >= 0 && b >= 0 && (a + 1) % corners.length !== b && (b + 1) % corners.length !== a;
  });
  if (!face) throw new Error('Select two non-adjacent corners on the same face');
  edit(next => { editBrushMesh(next, brush.id, 'knife', face.index, ...indexes); }, 'Face cut');
  render();
}

function createFaceFromCorners() {
  const targets = selectedBrushVertices();
  if (targets.length < 3 || targets.some(target => target.brushId !== targets[0].brushId))
    throw new Error('Select at least three corners on the same brush');
  const brushId = targets[0].brushId;
  let result;
  edit(next => { result = editBrushMesh(next, brushId, 'create', targets.map(target => target.vertexIndex)); }, 'Face created');
  brushMode = 'face';
  selection = { kind: 'brushFace', id: brushId, face: result.face, componentScope: [brushId] };
  multiSelection = [`${brushId}:${result.face}`];
  multiSelectionKind = 'brushFace';
  lastPrimarySelection = multiSelection[0];
  render();
}

function invertSelectedFaces() {
  const targets = selectedBrushFaces();
  if (!targets.length) throw new Error('Select at least one face to invert');
  const ids = [...new Set(targets.map(target => target.brushId))], faces = [];
  edit(next => {
    for (const brushId of ids) {
      const indexes = targets.filter(target => target.brushId === brushId).map(target => target.faceIndex);
      faces.push(...editBrushMesh(next, brushId, 'invert', indexes).faces.map(faceIndex => ({ brushId, faceIndex })));
    }
  }, 'Faces inverted');
  restoreBrushFaceSelection(faces);
  render();
}

function knifeSelectedEdges() {
  const targets = selectedBrushEdges();
  if (targets.length !== 2 || targets[0].brushId !== targets[1].brushId)
    throw new Error('Select two edges on the same face to cut');
  const brush = project.map.brushes.find(item => item.id === targets[0].brushId);
  const geometry = brushGeometry(brush), edges = brushEdgeIndexes(brush);
  const face = geometry.faces.find(entry => targets.every(target =>
    edges[target.edgeIndex].every(vertex => entry.points.some(point =>
      Math.hypot(...point.map((value, axis) => value - geometry.vertices[vertex][axis])) < 1e-4))));
  if (!face) throw new Error('Select two edges on the same face to cut');
  let result;
  edit(next => { result = editBrushMesh(next, brush.id, 'knifeEdges', face.index,
    targets[0].edgeIndex, targets[1].edgeIndex); }, 'Face cut');
  brushMode = 'vertex';
  restoreBrushVertexSelection(result.vertices.map(vertexIndex => ({ brushId: brush.id, vertexIndex })));
  render();
}

function mergeSelectedBrushes() {
  const ids = selectedBrushIds();
  try {
    edit(next => { mergeBrushes(next, [...new Set(ids)]); }, `${ids.length} brushes merged`);
  } catch (error) { status(error.message, true); }
}
function subtractSelectedBrush(baseId = null) {
  const all = selectedBrushIds();
  if (all.length < 2) { status('Select the brush to keep and the brush to cut away with (Ctrl+click both)', true); return; }
  // The base is the brush the menu was opened on, so "subtract the others from this one" means what
  // it says whatever order the set was built in.
  const ids = baseId && all.includes(baseId) ? [baseId, ...all.filter(id => id !== baseId)] : all;
  try {
    edit(next => { subtractBrush(next, ids[0], ids.slice(1)); }, 'Brush subtracted');
  } catch (error) { status(error.message, true); }
}
function duplicateSelectedBrush() {
  if (!selection?.id) return;
  const grid = Number($('grid').value);
  // A set duplicates as a set, otherwise five selected brushes became one copy and four silent
  // losses — the same rule Delete follows.
  const ids = selectedBrushIds();
  const targets = ids.length ? ids : [selection.id];
  const copies = [];
  try {
    // The message names what was selected: it used to read `copies.length` in the argument list,
    // before the callback had duplicated anything, so five brushes said "Brush duplicated".
    edit(next => {
      for (const id of targets) copies.push(duplicateBrush(next, id, { x: grid, y: grid, z: 0 }));
    }, targets.length > 1 ? `${targets.length} brushes duplicated` : 'Brush duplicated');
  } catch (error) { status(error.message, true); return; }
  if (!copies.length) return;
  selection = { kind: 'brush', id: copies[copies.length - 1].id };
  multiSelection = copies.map(copy => copy.id);
  multiSelectionKind = 'brush';
  lastPrimarySelection = selection.id;
  render();
}

function renderInspector() {
  const parent = $('inspector');
  parent.replaceChildren();
  if (!selection) {
    $('selection-kind').textContent = 'Layout';
    parent.append(make('h2', 'Layout 1'), make('p', `${project.map.entities.length} objects / ${project.map.walls.length} walls`, 'muted'),
      button('Open scene events', () => openScript('$scene')),
      button('Environment & variables', () => showTab('environment')));
    if (project.importSource) parent.append(make('p', `Native UDMF import (${project.importSource.namespace}). Original map properties are retained as source provenance. Script execution and advanced map behavior are still incomplete.`, 'info'));
    return;
  }
  if (selection.kind === 'path' || selection.kind === 'pathPoint') { renderPathInspector(); return; }
  selection = { ...selection, id: layoutSelection(project, selection).id };
  delete selection.group;
  const collection = { entity: 'entities', vertex: 'vertices', wall: 'walls', sector: 'sectors',
    brush: 'brushes', brushFace: 'brushes', brushVertex: 'brushes', brushEdge: 'brushes' }[selection.kind];
  const item = project.map[collection]?.find(value => value.id === selection.id);
  if (!item) { selection = null; renderInspector(); return; }
  const instance = selection.kind === 'entity' ? sceneInstanceOf(project, item.id) : null;
  if (instance) {
    $('selection-kind').textContent = 'Scene instance';
    parent.append(make('h2', instance.name), make('p', 'Scene instance: transforms affect every part. Edit individual nodes in the scene editor.', 'muted'));
    field(parent, 'Name', input(instance.name, 'text', value => edit(next => {
      next.map.entityGroups.find(group => group.id === instance.id).name = value;
    }, 'Scene instance renamed')));
    const move = (axis, value) => edit(next => {
      const delta = { [axis]: value - (axis === 'z' ? entityOrigin(item, sectorAt(mapSectors, item.x, item.y)?.floorHeight || 0)[1] : item[axis]) };
      transformSelection(next, withSelectionGroup(selection), 'move', delta, 1);
    }, 'Scene instance moved');
    field(parent, 'X', input(item.x, 'number', value => move('x', value)));
    field(parent, 'Y', input(item.y, 'number', value => move('y', value)));
    field(parent, 'World height', input(entityOrigin(item, sectorAt(mapSectors, item.x, item.y)?.floorHeight || 0)[1],
      'number', value => move('z', value)));
    field(parent, 'Angle (degrees)', input(item.angle, 'number', value => edit(next => {
      transformSelection(next, withSelectionGroup(selection), 'rotate', { angle: value - item.angle }, 0);
    }, 'Scene instance rotated')));
    if (project.scenes?.some(scene => scene.id === instance.sceneId)) parent.append(button('Open source scene', () => openSceneObject(instance.sceneId)));
    parent.append(button('Capture as editable scene', () => captureSceneFromSelection('object')),
      button('Edit root visual script', () => openScript(item.id)));
    return;
  }
  $('selection-kind').textContent = selection.kind;
  const update = (key, value) => edit(next => {
    const target = next.map[collection].find(value => value.id === item.id);
    target[key] = value;
    if (selection.kind === 'entity' && key === 'elevation') delete target.z;
  });
  parent.append(make('h2', `${selection.kind[0].toUpperCase()}${selection.kind.slice(1)}`), make('p', item.id, 'muted'));
  if (['entity', 'wall', 'sector', 'brush', 'brushFace', 'brushVertex', 'brushEdge'].includes(selection.kind)) {
    const brushTarget = selection.kind.startsWith('brush');
    field(parent, 'World layer', select(worldLayers(project).map(layer => [layer.id, layer.name]),
      (brushTarget ? item.layerId : item.worldLayerId) || 'default', value => edit(next => {
        const target = next.map[collection].find(value => value.id === item.id);
        if (brushTarget) target.layerId = value; else target.worldLayerId = value;
      }, 'Object moved to world layer')));
  }
  if (project.importSource && ['entity', 'vertex', 'wall', 'sector'].includes(selection.kind)) {
    const types = { entity: ['thing', /^thing(\d+)$/], vertex: ['vertex', /^v(\d+)$/],
      wall: ['linedef', /^w(\d+)$/], sector: ['sector', /^sector(\d+)$/] };
    const [type, pattern] = types[selection.kind], match = pattern.exec(item.id);
    const original = match && project.importSource.blocks.filter(block => block.type === type)[Number(match[1])];
    if (original) {
      const details = make('details');
      details.append(make('summary', 'Original UDMF properties (import snapshot)'),
        make('p', 'Read-only provenance, not live behavior. Edit the native properties below; unsupported source fields are retained for compatibility work.', 'muted'),
        make('pre', JSON.stringify(original.properties, null, 2)));
      parent.append(details);
    }
  }
  if (selection.kind === 'brush') {
    renderBrushInspector(parent, item);
  } else if (selection.kind === 'brushFace') {
    renderBrushFaceInspector(parent, item);
  } else if (selection.kind === 'brushEdge') {
    const edge = brushGeometry(item).edges[selection.index];
    $('selection-kind').textContent = 'Brush edge';
    const midpoint = edge?.[0].map((value, axis) => (value + edge[1][axis]) / 2);
    parent.append(make('h2', 'Brush edge'),
      make('p', midpoint ? midpoint.map(value => Math.round(value * 100) / 100).join(', ') : 'This edge no longer exists', 'muted'));
    if (midpoint) for (const [axis, label] of [[0, 'X'], [1, 'Y'], [2, 'Z']]) {
      field(parent, label, input(midpoint[axis], 'number', value => {
        const delta = [0, 0, 0]; delta[axis] = value - midpoint[axis];
        let remapped;
        edit(next => { remapped = moveBrushEdges(next, selectedBrushEdges(), delta); }, 'Brush edges moved');
        restoreBrushEdgeSelection(remapped); render();
      }));
    }
    parent.append(button('Loop cut', loopCutSelectedEdge), button('Knife: cut between edges', knifeSelectedEdges));
  } else if (selection.kind === 'brushVertex') {
    const brush = project.map.brushes.find(entry => entry.id === item.id);
    const vertex = brush && brushVertices(brush)[selection.index];
    $('selection-kind').textContent = 'Brush corner';
    parent.append(make('h2', 'Brush corner'),
      make('p', vertex ? vertex.map(value => Math.round(value * 100) / 100).join(', ') : 'This corner no longer exists', 'muted'));
    if (vertex) for (const [axis, label] of [[0, 'X'], [1, 'Y'], [2, 'Z']]) {
      field(parent, label, input(vertex[axis], 'number', value => {
        const target = [...vertex];
        target[axis] = value;
        const targets = selectedBrushVertices();
        const delta = target.map((value, index) => value - vertex[index]);
        let remapped;
        edit(next => { remapped = moveBrushVertices(next, targets, delta); }, 'Brush corners moved');
        restoreBrushVertexSelection(remapped);
        render();
      }));
    }
    parent.append(button('Create face', createFaceFromCorners), button('Knife: split face between corners', knifeSelectedCorners));
  } else if (selection.kind === 'sector') {
    const sectorIds = selectedSectorIds();
    if (sectorIds.length > 1) parent.append(make('p', `${sectorIds.length} sectors selected. Heights move together; other properties edit the primary sector.`, 'muted'));
    const height = (key, value) => edit(next => {
      const shift = value - item[key];
      for (const id of sectorIds) {
        const sector = next.map.sectors.find(entry => entry.id === id);
        if (!sector) throw new Error('A selected sector no longer exists');
        sector[key] += shift;
      }
    }, 'Sector height updated');
    field(parent, 'Floor height', input(item.floorHeight, 'number', value => height('floorHeight', value)));
    field(parent, 'Ceiling height', input(item.ceilingHeight, 'number', value => height('ceilingHeight', value)));
    renderDoorProperties(parent, item);
    imageAssetField(parent, 'Floor material', item.floorAsset, value => update('floorAsset', value), ['flat', 'texture']);
    imageAssetField(parent, 'Ceiling material', item.ceilingAsset, value => update('ceilingAsset', value), ['flat', 'texture']);
    // Texture scale is pixels-per-unit: 2 draws the artwork twice as large on the
    // floor and ceiling, 0.5 twice as fine, with no separate texture needed.
    field(parent, 'Texture scale (floors/ceilings)', input(item.textureScale ?? 1, 'number', value => update('textureScale', value)));
    parent.append(make('h3', 'Face UV'));
    field(parent, 'X texture offset', input(item.offsetX ?? 0, 'number', value => update('offsetX', value)));
    field(parent, 'Y texture offset', input(item.offsetY ?? 0, 'number', value => update('offsetY', value)));
    field(parent, 'Light level (0-255)', input(item.light, 'number', value => update('light', value)));
    parent.append(checkbox('Sky ceiling', item.sky, value => update('sky', value)),
      make('p', 'Closed or inverted heights are retained for static Doom doors. Movement needs 56 units of clearance; upward steps are limited to 24 units.', 'muted'));
  } else if (selection.kind === 'wall') {
    parent.append(make('h3', 'Face UV'));
    field(parent, 'Color', input(item.color, 'color', value => update('color', value)));
    field(parent, 'Height', input(item.height, 'number', value => update('height', value)));
    parent.append(checkbox('Blocks player', item.solid, value => update('solid', value)));
    if (!item.right && !item.left) imageAssetField(parent, 'Wall material', item.assetId, value => update('assetId', value), ['texture', 'flat']);
    for (const key of ['right', 'left']) {
      if (!item[key]) continue;
      const part = make('div', undefined, 'property-section');
      part.append(make('strong', `${key === 'right' ? 'Front' : 'Back'} side / ${item[key].sectorId}`));
      const sector = project.map.sectors.find(sector => sector.id === item[key].sectorId);
      if (sector) renderDoorProperties(part, sector);
      const changeSide = (property, value) => edit(next => { next.map.walls.find(wall => wall.id === item.id)[key][property] = value; });
      for (const [property, name] of [['middle', 'Middle texture'], ['upper', 'Upper texture'], ['lower', 'Lower texture']]) {
        imageAssetField(part, name, item[key][property], value => changeSide(property, value), ['texture', 'flat']);
      }
      field(part, 'X texture offset', input(item[key].offsetX, 'number', value => changeSide('offsetX', value)));
      field(part, 'Y texture offset', input(item[key].offsetY, 'number', value => changeSide('offsetY', value)));
      field(part, 'Texture scale', input(item[key].textureScale ?? 1, 'number', value => changeSide('textureScale', value)));
      part.append(button('Edit sector', () => { selection = { kind: 'sector', id: item[key].sectorId }; render(); }));
      parent.append(part);
    }
    parent.append(make('p', 'Sector walls use floor/ceiling heights, sidedef materials and portal openings. Blocking is independent of material visibility.', 'muted'));
  } else {
    if (selection.kind === 'entity') field(parent, 'Name', input(item.name, 'text', value => update('name', value)));
    const grid = make('div', undefined, 'field-grid');
    field(grid, 'X', input(item.x, 'number', value => update('x', value)));
    field(grid, 'Y', input(item.y, 'number', value => update('y', value)));
    parent.append(grid);
    if (selection.kind === 'entity') {
      field(parent, 'Angle (degrees)', input(item.angle, 'number', value => update('angle', value)));
      const elevation = item.z === undefined ? item.elevation || 0
        : item.z - (sectorAt(mapSectors, item.x, item.y)?.floorHeight || 0);
      field(parent, 'Elevation above sector floor', input(elevation, 'number', value => update('elevation', value)));
      parent.append(make('h3', 'Object-local variables'));
      renderVariables(parent, item.variables || {}, variables => update('variables', variables));
      field(parent, 'Signals (comma-separated)', input((item.signals || []).join(', '), 'text',
        value => update('signals', value.split(',').map(name => name.trim()).filter(Boolean))));
      if (item.type === 'enemy') field(parent, 'Initial health', input(item.health ?? 20, 'number', value => update('health', value)));
      // A zone has no artwork to assign: its whole identity is the volume further down, so the
      // sprite and model fields would be noise, and anything assigned there is never drawn.
      if (item.type === 'zone') {
        parent.append(make('p', 'A zone is invisible in play and translucent in the editor. Rules can ask "Player: inside a zone" or "Player: entered a zone"; the volume below is what those rules test, so what you see is exactly what fires.', 'info'));
      }
      if (item.type !== 'player') {
        if (item.type === 'zone') { /* no artwork, no collider: the volume below is the object */ }
        else {
        if (item.doomType !== undefined) field(parent, 'Doom thing type', input(item.doomType, 'number', value => update('doomType', value)));
        // A ramp is a shape, so its picture is a material on that shape rather than a sprite —
        // and any picture will do, including the wall textures and flats the asset library is
        // mostly made of, because a surf ramp is usually textured like the room it is in.
        imageAssetField(parent, item.type === 'ramp' ? 'Ramp texture' : 'Sprite image', item.spriteAsset,
          value => update('spriteAsset', value),
          item.type === 'ramp' ? ['sprite', 'texture', 'flat', 'image'] : ['sprite']);
        field(parent, 'Sprite scale', input(item.spriteScale || 1, 'number', value => update('spriteScale', value)));
        if (project.spriteClips?.length) for (const name of ['stand', 'walk', 'attack', 'pain', 'death']) {
          field(parent, `Sprite / ${name}`, select([['', 'No animation'], ...project.spriteClips.map(clip => [clip.id, clip.name])],
            item.spriteStates?.[name] || '', value => {
              const states = { ...item.spriteStates };
              if (value) states[name] = value; else delete states[name];
              update('spriteStates', states);
            }));
        }
        field(parent, '3D model', assetSelect(item.modelAsset, value => edit(next => {
          const entity = next.map.entities.find(entity => entity.id === item.id);
          const floor = sectorAt(sectorGeometry(next), entity.x, entity.y)?.floorHeight || 0;
          const root = entityOrigin(entity, floor);
          entity.modelAsset = value; delete entity.animation;
          const asset = (next.assets || []).find(candidate => candidate.id === value);
          if (asset) placeModelAtBase(next, entity, asset.modelBounds || measureAssetBounds(asset),
            { x: root[0], y: root[2], z: root[1] });
        }, 'Model assigned'), ['model']));
        if (item.modelAsset) {
          const modelAsset = (project.assets || []).find(asset => asset.id === item.modelAsset);
          const setModelScale = value => {
            const nextScale = Number(value), initialScale = item.modelScale ?? 32;
            if (!Number.isFinite(nextScale) || nextScale <= 0) return update('modelScale', value);
            const bounds = modelAsset?.modelBounds || measureAssetBounds(modelAsset);
            const pivot = modelScalePivotOffset(item, bounds, 'base');
            edit(next => {
              const target = next.map.entities.find(entity => entity.id === item.id);
              scaleVisualAtPivot(next, target, target, nextScale / initialScale, pivot);
            }, 'Model scale changed');
          };
          field(parent, 'Model scale (map units / glTF unit)', input(item.modelScale ?? 32, 'number', setModelScale));
          // Which way the file's own forward points. It does not turn the model — the angle does
          // that — it only tells a route what to subtract so the nose follows the path, which is
          // what stops a model drawn facing +Z from driving sideways.
          const facing = item.modelFacing;
          // Blank means "not declared" and zero means "the file already faces east" — the two are
          // different, because a declared facing (even 0) is what makes a route aim the nose.
          const setFacing = value => edit(next => {
            const entity = next.map.entities.find(entity => entity.id === item.id);
            if (String(value).trim() === '') { delete entity.modelFacing; return; }
            const clean = Number(value);
            if (!Number.isFinite(clean)) { delete entity.modelFacing; return; }
            entity.modelFacing = normalizeFacing(clean);
          }, 'Model facing changed');
          field(parent, 'Model facing (degrees)', input(facing ?? '', 'number', value => setFacing(value), null, { raw: true }));
          // The number above is the one place a model disagrees with the engine, and reading it off
          // the screen always leaves a few degrees behind — a truck whose body runs along Z is 90°,
          // and 10° of guess is exactly what showed up in play. The model's own bounding box knows
          // the axis, so it is offered instead of guessed.
          const measured = measureAssetForward(modelAsset);
          // The route is whatever drives the object — its own path setting, an event action or a
          // timesheet cue — because a truck driven by a timeline used to be offered nothing at all.
          const route = routesForEntity(project, item.id)[0]?.path ?? null;
          const alignment = route ? alignModelToRoute(item, route, { forward: measured }) : null;
          if (measured !== null) {
            parent.append(button(`Measure from the model (${measured}°)`, () => {
              edit(next => {
                const entity = next.map.entities.find(entity => entity.id === item.id);
                // Which end is the nose is not in a bounding box. A declared facing, or the pose
                // the author lined up next to the route, says which end leads; with neither there
                // is nothing to go on and the near end of the axis is as good as any.
                const reference = alignment ? alignment.facing
                  : normalizeFacing(((Number(entity.modelFacing) || 0) % 360 + 360) % 360);
                const gap = value => Math.abs(((value - reference + 540) % 360) - 180);
                entity.modelFacing = normalizeFacing(gap(measured) <= gap(measured + 180) ? measured : measured + 180);
              }, `${item.name} now faces its model's own axis (${measured}° or ${measured + 180}°)`);
            }));
            parent.append(make('p', `This model is longer along ${measured === 0 ? 'X' : 'Z'} than across it, so its body runs at ${measured}° (or ${measured + 180}° the other way): that is the facing a route needs to turn its nose onto the path. Add 180 to it if the model drives backwards.`, 'info'));
          }
          parent.append(make('p', facing === undefined
            ? 'Set this when the model file\'s own forward is not east. It never turns the model — Angle does that — it tells a route what to subtract so the nose follows the path. Until it is set, the model keeps the pose you gave it and only turns with the route. The orange arrow (drawn while selected) shows where the artwork points.'
            : `Measured from east, so a file drawn facing north is 90. A route sets Angle to the path\'s heading minus this, which puts the nose on the road; on its own it leaves the model exactly where you posed it. The orange arrow is drawn while this object is selected.`, 'info'));
          // The shortcut that turns a posed model into a faced one: the route's own heading is the
          // reference, and the difference to the current angle is the file's forward.
          if (route) {
            if (alignment) {
              parent.append(button('Line this model up with its route', () => {
                edit(next => {
                  const entity = next.map.entities.find(entity => entity.id === item.id);
                  entity.modelFacing = alignment.facing;
                  entity.angle = alignment.angle;
                  if (entity.path) delete entity.path.yawOffset;
                }, `${item.name} now faces its route (facing ${alignment.facing}°, angle ${alignment.angle}°)`);
              }));
              parent.append(make('p', alignment.measured
                ? `The route "${route.name}" heads ${alignment.heading}°, and the model's own body runs at ${measured}° (or ${measured + 180}°), so a facing of ${alignment.facing}° turns its nose onto the path exactly. This also sets the angle to ${alignment.angle}°, so the model is turned, not moved.`
                : `This turns ${item.name} onto the route without moving it: the route heads ${alignment.heading}° and the model was drawn at ${alignment.was}°, so a facing of ${alignment.facing}° is what makes the two agree.`, 'info'));
            }
          }
          // Yaw is the object's own facing; pitch and roll stand the model up, on its
          // side (roll 90) or on its head (pitch 180) without turning the object.
          const tilt = item.modelTilt || { pitch: 0, roll: 0 };
          const changeTilt = (key, value) => edit(next => {
            const entity = next.map.entities.find(entity => entity.id === item.id);
            const updated = { ...tilt, [key]: value };
            if (!updated.pitch && !updated.roll) delete entity.modelTilt; else entity.modelTilt = updated;
          });
          field(parent, 'Model pitch (deg)', input(tilt.pitch || 0, 'number', value => changeTilt('pitch', value)));
          field(parent, 'Model roll (deg)', input(tilt.roll || 0, 'number', value => changeTilt('roll', value)));
          const clips = project.assets.find(asset => asset.id === item.modelAsset).animations;
          if (clips.length) {
            const animation = item.animation || { clip: clips[0], speed: 1, loop: true, autoPlay: false };
            const changeAnimation = (key, value) => update('animation', { ...animation, [key]: value });
            field(parent, 'Animation clip', select(clips, animation.clip, value => changeAnimation('clip', value)));
            field(parent, 'Playback speed', input(animation.speed, 'number', value => changeAnimation('speed', value)));
            parent.append(checkbox('Auto-play animation', animation.autoPlay, value => changeAnimation('autoPlay', value)),
              checkbox('Loop animation', animation.loop, value => changeAnimation('loop', value)));
          }
          // Godot's Mesh menu: a mesh can become a solid without leaving the inspector. The shape
          // it makes is a node, so it is shown and edited in the node editor, where the wireframe
          // is drawn — this section reports the collider and gets out of the way.
          parent.append(make('h2', 'Collision mesh'));
          const shape = collisionShapeOf(item.id);
          if (shape) {
            const faces = shape.collision.faces;
            parent.append(make('p', `${shape.name} is a ${(COLLISION_MODE_LABELS[shape.collision.mode] || shape.collision.mode).toLowerCase()} collider `
              + `${faces ? `simplified from ${faces.from.toLocaleString()} of this model's faces to ${faces.to.toLocaleString()}` : "measured from this model's own geometry"}`
              + '. It moves, turns and scales with the object, it is never drawn in play, and its wireframe is drawn in the node editor once Show collision mesh is on.', 'info'));
          } else {
            // The detail is picked before generating: it decides the mesh stored with the object,
            // not something re-decided while the level plays.
            field(parent, 'Collision detail', select(COLLISION_DETAILS, collisionDetail,
              value => { collisionDetail = value; renderInspector(); }));
            parent.append(button('Generate collision mesh', guard(() => generateCollisionForObject(item.id))));
            parent.append(make('p', collisionDetail === 'exact'
              ? 'Makes this model solid from its own faces, the way Godot\'s mesh menu does: the object becomes a node scene with a CollisionShape3D under it, and the scene instance takes the model\'s place. Nothing is drawn until you turn on Show collision mesh in the node editor.'
              : 'Simplifies this model to a collider of its own before making it solid, with quadric error metrics — the simplifier the virtual-mesh builder uses inside each cluster — so the surface stays where the model\'s surface is instead of merely having fewer faces. The object keeps drawing the full model; only the body is coarse.', 'info'));
            parent.append(make('p', `A collider of up to ${MODEL_TRIMESH_BUDGET.toLocaleString()} faces is used exactly. Above that the physics world builds it from convex parts, because a trimesh the player stands inside costs the character controller a frame; simplifying under that line keeps the surface exactly as simplified.`, 'info'));
          }
        }
        }
        if (item.type === 'ramp') {
          parent.append(make('h2', 'Ramp'));
          const ramp = { ...RAMP_DEFAULTS, ...item.ramp };
          const height = ramp.height ?? Math.round(ramp.length * Math.tan(ramp.slope * Math.PI / 180));
          const changeRamp = change => edit(next => {
            normalizeRamp(next.map.entities.find(entity => entity.id === item.id), change);
          }, 'Ramp geometry changed');
          field(parent, 'Generate along path', select([['', 'Standalone ramp'], ...(project.paths || []).map(path => [path.id, path.name])],
            ramp.pathId || '', value => edit(next => {
              const entity = next.map.entities.find(entity => entity.id === item.id);
              if (value) bindRampPath(next, entity, value, { profile: entity.ramp.profile || 'ridge' });
              else normalizeRamp(entity, { pathId: null });
            }, 'Ramp path updated')));
          field(parent, 'Surf profile', select([['single', 'Single slope'], ['ridge', 'Double-sided ridge'],
            ...(ramp.vertices ? [['custom', 'Custom cross-section']] : [])],
          ramp.profile || 'single', value => changeRamp({ profile: value })));
          if (ramp.pathId) {
            parent.append(make('p', 'The path is the base spine. Cross-slope run is each surf face\'s horizontal run. Edit the path to reshape the ramp; object position, height and angle offset the whole mesh.', 'muted'),
              button('Edit path / face density', () => selectWholePath(ramp.pathId)),
              button('Bake generated mesh', () => edit(next => bakePathRamp(next.map.entities.find(entity => entity.id === item.id)), 'Ramp baked; path link removed')));
          }
          if (!ramp.pathId) field(parent, 'Width (across)', input(ramp.width, 'number', value => changeRamp({ width: value })));
          if (ramp.profile !== 'custom') {
            field(parent, 'Angle (degrees)', input(ramp.slope, 'number', value => changeRamp({ slope: value })));
            // Surf is not a setting: it is what a surface steeper than `CategorizePosition`'s 45.573
            // degrees does, because the player stops being on ground and loses friction. A ramp
            // shallower than that is a walkable slope, so saying so here is the difference between
            // "surf is broken" and "this ramp is not a surf ramp".
            const surfDegrees = (Math.acos(STANDABLE_NORMAL_Z) * 180 / Math.PI);
            if (ramp.profile !== 'custom' && Number(ramp.slope) <= surfDegrees)
              parent.append(make('p', `Walkable slope: ${Number(ramp.slope).toFixed(1)}° is under the ` +
                `${surfDegrees.toFixed(1)}° surf limit, so the player walks it with friction and it never surfs. ` +
                `Raise the angle above ${(surfDegrees + .5).toFixed(1)}° to surf it.`, 'muted'));
            field(parent, ramp.pathId ? 'Cross-slope run' : 'Length (ground it covers)', input(ramp.length, 'number', value => changeRamp({ length: value })));
            field(parent, 'Height (before edge trimming)', input(height, 'number', value => changeRamp({ height: value })));
            if (ramp.profile !== 'ridge') field(parent, 'Falls towards', select([['right', '+X (right)'], ['left', '-X (left)']], ramp.facing,
              value => changeRamp({ facing: value })));
            field(parent, 'Flat top width', input(ramp.topWidth || 0, 'number', value => changeRamp({ topWidth: value })));
            field(parent, 'Flat foot width', input(ramp.footWidth || 0, 'number', value => changeRamp({ footWidth: value })));
            field(parent, 'Base thickness (below spine)', input(ramp.baseThickness ?? (ramp.footWidth ? 8 : 0), 'number', value => changeRamp({ baseThickness: value })));
            const corners = [['sharp', 'Sharp'], ['bevel', 'Beveled'], ['round', 'Rounded / soft']];
            field(parent, 'Top edges', select(corners, ramp.edgeStyle || 'sharp', value => changeRamp({ edgeStyle: value })));
            if (ramp.edgeStyle && ramp.edgeStyle !== 'sharp')
              field(parent, 'Top edge trim size', input(ramp.edgeSize ?? 8, 'number', value => changeRamp({ edgeSize: value })));
            field(parent, 'Slope to flat foot', select(corners, ramp.toeStyle || 'sharp', value => changeRamp({ toeStyle: value })));
            if (ramp.toeStyle && ramp.toeStyle !== 'sharp')
              field(parent, 'Foot transition trim size', input(ramp.toeSize ?? 8, 'number', value => changeRamp({ toeSize: value })));
          }
          field(parent, 'Rounding subdivisions', input(ramp.roundSegments ?? 6, 'number', value => changeRamp({ roundSegments: value })));
          parent.append(make('h3', 'Vertex / face editing'));
          if (rampProfileSelection.id !== item.id) rampProfileSelection = { id: item.id, kind: 'vertex', index: 0 };
          parent.append(createRampProfileEditor(ramp, { change: changeRamp, selection: rampProfileSelection,
            error: failure => status(failure.message, true) }));
          parent.append(make('p', 'The mesh and collider use the same cross-section. Angle, run and height describe the sharp control cage; trimming its top corners can lower the final peak. Above 45.6 degrees a slope becomes surfable. Angle and length, or angle and height: whichever you change last decides the other.', 'muted'));
        }
        // A model can be told to walk a route: the path is a layout object, so an object only
        // stores which one and how it travels along it.
        parent.append(make('h2', 'Follows a path'));
        const paths = project.paths || [];
        if (!paths.length) {
          parent.append(make('p', 'No paths yet. Right-click the view and choose Create object — Path (waypoints), or pick Draw path in the toolbar.', 'muted'));
        } else {
          const follow = item.path || {};
          const changeFollow = (key, value) => edit(next => {
            const entity = next.map.entities.find(entity => entity.id === item.id);
            const settings = { ...entity.path, [key]: value };
            if (!settings.id) settings.id = paths[0].id;
            entity.path = settings;
          }, 'Path following changed');
          field(parent, 'Path', select([['', 'Not following a path'], ...paths.map(path => [path.id, path.name])], follow.id || '', value => {
            if (!value) { edit(next => { delete next.map.entities.find(entity => entity.id === item.id).path; }, 'Stopped following a path'); return; }
            changeFollow('id', value);
          }));
          if (follow.id) {
            field(parent, 'Speed (units per second)', input(follow.speed ?? 64, 'number', value => changeFollow('speed', value)));
            field(parent, 'At the end', select([['loop', 'Loop round again'], ['pingpong', 'Go back and forth'], ['once', 'Stop at the end']],
              follow.mode || 'loop', value => changeFollow('mode', value)));
            field(parent, 'Start at (0-1 of the route)', input(follow.startAt ?? 0, 'number', value => changeFollow('startAt', value)));
            field(parent, 'Facing offset (degrees)', input(follow.yawOffset ?? 0, 'number', value => changeFollow('yawOffset', value)));
            parent.append(checkbox('Face the way it is going', follow.faceDirection !== false, value => changeFollow('faceDirection', value)));
            if (item.modelFacing !== undefined) parent.append(checkbox('Use the model facing', follow.useModelFacing !== false,
              value => changeFollow('useModelFacing', value)));
            parent.append(
              make('p', 'The model is placed by the route, height included, and turns to follow it. Two objects on one route with different start points will not overlap. The route is edited with Draw path; this object only stores which one it walks.', 'muted'));
            if (item.physics?.body && item.physics.body !== 'none') {
              parent.append(make('p', 'This object also has a Rapier rigid body, and the body decides where it is — the route will not move it. Set the rigid body to none to see the walk.', 'info'));
            }
          }
        }
        const physics = { body: 'none', shape: 'box', width: 24, height: 32, depth: 24, radius: 12, mass: 1, friction: .7, restitution: 0, sensor: false, lockRotation: true, ...item.physics };
        const changePhysics = (key, value) => {
          const config = { ...physics, [key]: value };
          if (config.shape === 'ball') config.height = config.radius * 2;
          update('physics', config);
        };
        parent.append(make('h2', 'Rapier physics'));
        field(parent, 'Rigid body', select(physics.modelCollision === 'trimesh' ? ['fixed'] : ['none', 'fixed', 'dynamic', 'kinematic'], physics.body, value => changePhysics('body', value)));
        if (physics.body !== 'none') {
          // A model collider is the object's own mesh, which is how a ramp is solid.
          const colliderShapes = item.modelAsset ? ['box', 'ball', 'capsule', 'model'] : ['box', 'ball', 'capsule'];
          field(parent, 'Collider', select(physics.modelCollision === 'trimesh' ? ['model'] : colliderShapes, physics.shape, value => changePhysics('shape', value)));
          for (const key of physics.modelCollision === 'trimesh' ? [] : physics.shape === 'box' ? ['width', 'height', 'depth'] : physics.shape === 'ball' ? ['radius'] : ['radius', 'height']) {
            field(parent, physics.shape === 'model' ? `Fallback ${key} (if the mesh cannot be read)` : `Collider ${key}`,
              input(physics[key], 'number', value => changePhysics(key, value)));
          }
          for (const key of ['mass', 'friction', 'restitution']) field(parent, key, input(physics[key], 'number', value => changePhysics(key, value)));
          parent.append(checkbox('Sensor / trigger (no blocking)', physics.sensor, value => changePhysics('sensor', value)),
            checkbox('Lock body rotation', physics.lockRotation, value => changePhysics('lockRotation', value)),
            make('p', physics.shape === 'model'
              ? physics.modelCollision === 'trimesh'
                ? 'Exact static triangle mesh collision follows the curved surf surface, including bends and valleys. Shared internal edges are smoothed for contact.'
                : 'Model collision uses a convex hull. Positions are map units; 64 units = 1 metre.'
              : 'Boxes, balls and capsules are primitives; choose "model" to collide the object\'s own mesh instead. Positions are map units; 64 units = 1 metre.', 'muted'));
        }
        const area = item.area;
        const changeArea = (key, value) => {
          const config = { ...suggestedArea(item), ...area, [key]: value };
          if (config.shape === 'sphere') config.height = config.radius * 2;
          update('area', config);
        };
        // A zone cannot lose its volume: the volume is the object, so the shape picker has no
        // "None" and a zone is never left as an object that can be asked about but not entered.
        const isZone = item.type === 'zone';
        parent.append(make('h2', isZone ? 'Zone volume' : 'Interaction area'));
        field(parent, 'Shape', select(isZone ? [['box', 'Box'], ['sphere', 'Sphere'], ['capsule', 'Capsule']]
          : [['', 'None'], ['box', 'Box'], ['sphere', 'Sphere'], ['capsule', 'Capsule']], area?.shape || '', value => {
          if (!value) { edit(next => { delete next.map.entities.find(entity => entity.id === item.id).area; }, 'Interaction area removed'); return; }
          const next = { ...suggestedArea(item), ...area, shape: value };
          if (value === 'sphere') next.height = next.radius * 2;
          update('area', next);
        }));
        if (area?.shape) {
          const keys = area.shape === 'box' ? ['width', 'height', 'depth'] : area.shape === 'sphere' ? ['radius'] : ['radius', 'height'];
          for (const key of keys) field(parent, `${key[0].toUpperCase()}${key.slice(1)}`, input(area[key], 'number', value => changeArea(key, value)));
          parent.append(make('p', isZone
            ? 'The volume above the floor that "Player: inside a zone" and "Player: entered a zone" test. It is drawn translucently in both views while editing and not at all in play.'
            : 'Volume above the floor, using the collider shapes. A Player: inside this object interaction area condition is true while the player stands in it; Player: entered this object interaction area fires once per entry.', 'muted'));
        }
      } else {
        parent.append(make('p', project.playerControl === 'events'
          ? 'Rapier capsule: radius 12, height 56. Movement and mouse look come from editable Engine / Input rules. Jumping is off in the starter; add a jumpPlayer action to enable it.'
          : 'Rapier capsule: radius 12, height 56; gravity, 24-unit steps. Space jumps. WASD moves; arrows turn.', 'muted'));
      }
      if (item.type === 'light') {
        const light = item.light || { color: '#ffbd72', intensity: 1, radius: 192 };
        const changeLight = (key, value) => update('light', { ...light, [key]: value });
        field(parent, 'Light color', input(light.color, 'color', value => changeLight('color', value)));
        field(parent, 'Light intensity (0-10)', input(light.intensity, 'number', value => changeLight('intensity', value)));
        field(parent, 'Light radius (falloff ends here)', input(light.radius, 'number', value => changeLight('radius', value)));
        // A cone under 180° makes it a spotlight; the attenuation terms are the ones X-Ray uses,
        // and the renderer derives the falloff that brings the light to zero at its radius.
        field(parent, 'Cone (1-180°; 180 is a point light)', input(light.cone ?? 180, 'number',
          value => changeLight('cone', Math.min(180, Math.max(1, Number(value) || 180)))));
        const attenuation = light.attenuation || { constant: 1, linear: 0, quadratic: 1 };
        const changeAttenuation = (key, value) => changeLight('attenuation', { ...attenuation, [key]: value });
        field(parent, 'Attenuation constant (a0)', input(attenuation.constant ?? 1, 'number',
          value => changeAttenuation('constant', Math.max(0, Number(value) || 0))));
        field(parent, 'Attenuation linear (a1)', input(attenuation.linear ?? 0, 'number',
          value => changeAttenuation('linear', Math.max(0, Number(value) || 0))));
        field(parent, 'Attenuation quadratic (a2)', input(attenuation.quadratic ?? 1, 'number',
          value => changeAttenuation('quadratic', Math.max(0, Number(value) || 0))));
        // Shadows are a second depth pass over the level for each lamp that asks for them, so they
        // are opt-in per light and only a spot can cast them (a point light would need six maps).
        parent.append(checkbox('Cast shadows from this cone (one depth pass while it is on screen)',
          Boolean(light.shadows), value => changeLight('shadows', value)));
        parent.append(make('p', 'Lights are drawn by importance: the sixteen that change this view most are shaded, the rest fade out. Intensity is per light; a radius is where the light reaches zero. A cone under 180° can cast shadows, which costs one extra draw of the level while the lamp is on screen.', 'muted'));
        if (!item.light) parent.append(button('Enable point light', () => update('light', light)));
      }
      if (item.type === 'camera') {
        // A camera's whole purpose is the view it gives, so these are its properties rather
        // than a corner of the transform panel.
        const changeCamera = (key, value) => update(key, value);
        parent.append(make('h2', 'Camera view'));
        field(parent, 'Field of view (10-170, horizontal)', input(item.cameraFov ?? CAMERA_DEFAULTS.fov, 'number',
          value => changeCamera('cameraFov', Math.min(170, Math.max(10, Number(value) || CAMERA_DEFAULTS.fov)))));
        field(parent, 'Pitch (-89 to 89)', input(item.cameraPitch ?? CAMERA_DEFAULTS.pitch, 'number',
          value => changeCamera('cameraPitch', Math.min(89, Math.max(-89, Number(value) || 0)))));
        field(parent, 'Eye height above the floor', input(item.cameraHeight ?? CAMERA_DEFAULTS.height, 'number',
          value => changeCamera('cameraHeight', Number(value) || 0)));
        // The rest of a Camera3D: projection, planes, the orthogonal size, how the window's aspect
        // is kept, the camera's own exposure and roll, and which world layers it draws.
        parent.append(make('h2', 'Projection'));
        field(parent, 'Projection', select(CAMERA_PROJECTIONS.map(value => [value, value === 'perspective' ? 'Perspective' : 'Orthogonal']),
          item.cameraProjection || CAMERA_DEFAULTS.projection, value => changeCamera('cameraProjection', value)));
        if ((item.cameraProjection || CAMERA_DEFAULTS.projection) === 'orthogonal') {
          field(parent, 'Orthogonal size (taller axis, map units)', input(item.cameraSize ?? CAMERA_DEFAULTS.size, 'number',
            value => changeCamera('cameraSize', Math.min(CAMERA_LIMITS.size[1], Math.max(CAMERA_LIMITS.size[0], Number(value) || CAMERA_DEFAULTS.size)))));
        }
        field(parent, 'Keep aspect', select(CAMERA_KEEP_ASPECT.map(value => [value, value === 'width' ? 'Width (FOV is horizontal)' : 'Height (FOV is vertical)']),
          item.cameraKeepAspect || CAMERA_DEFAULTS.keepAspect, value => changeCamera('cameraKeepAspect', value)));
        field(parent, 'Near plane', input(item.cameraNear ?? CAMERA_DEFAULTS.near, 'number',
          value => changeCamera('cameraNear', Math.min(CAMERA_LIMITS.near[1], Math.max(CAMERA_LIMITS.near[0], Number(value) || CAMERA_DEFAULTS.near)))));
        field(parent, 'Far plane', input(item.cameraFar ?? CAMERA_DEFAULTS.far, 'number',
          value => changeCamera('cameraFar', Math.min(CAMERA_LIMITS.far[1], Math.max(CAMERA_LIMITS.far[0], Number(value) || CAMERA_DEFAULTS.far)))));
        field(parent, 'Exposure (multiplies the project exposure)', input(item.cameraExposure ?? CAMERA_DEFAULTS.exposure, 'number',
          value => changeCamera('cameraExposure', Math.min(CAMERA_LIMITS.exposure[1], Math.max(CAMERA_LIMITS.exposure[0], Number(value) || 1)))));
        field(parent, 'Roll (degrees)', input(item.cameraRoll ?? CAMERA_DEFAULTS.roll, 'number',
          value => changeCamera('cameraRoll', Math.min(180, Math.max(-180, Number(value) || 0)))));
        const layers = worldLayers(project);
        const cull = new Set(item.cameraCullLayers || []);
        const cullBox = make('div');
        for (const layer of layers) {
          cullBox.append(checkbox(`Draw ${layer.name}`, cull.has(layer.id), value => {
            const nextLayers = new Set(item.cameraCullLayers || []);
            if (value) nextLayers.add(layer.id); else nextLayers.delete(layer.id);
            changeCamera('cameraCullLayers', [...nextLayers]);
          }));
        }
        cullBox.append(make('p', cull.size ? 'This camera draws only the checked world layers.' : 'No filter: this camera draws every world layer.', 'muted'));
        parent.append(make('h2', 'Cull layers'), cullBox);
        parent.append(checkbox('Look through this camera when the level starts', Boolean(item.cameraActive),
          value => changeCamera('cameraActive', value)));
        parent.append(make('p', cameraSummary(item), 'muted'));
        const targets = project.map.entities.filter(entity => entity.id !== item.id);
        field(parent, 'Follow', select([['', 'Nothing (fixed camera)'],
          ['$player', 'The player'],
          ...targets.map(entity => [entity.id, `${entity.name} (${entity.type})`])], item.cameraFollow || '',
        value => edit(next => {
          const entity = next.map.entities.find(candidate => candidate.id === item.id);
          if (value) entity.cameraFollow = value; else delete entity.cameraFollow;
        }, value ? 'Camera follows the target' : 'Camera is fixed')));
        parent.append(make('p', 'Events drive the rest: Camera: switch the view to a camera, set position, angle and field of view, and move over time. A camera is invisible in play.', 'muted'));
      }
      if (item.path?.id && (project.paths || []).some(path => path.id === item.path.id)) {
        parent.append(button('Drive this route on a timesheet (start to end)', () => guard(() => driveRouteOnTimesheet(item))()));
      }
      const scripts = make('div', undefined, 'property-section');
      const count = project.events.filter(event => event.ownerId === item.id).length;
      scripts.append(make('strong', 'Visual script'), make('p', `${count} attached events`, 'muted'),
        button('Edit object script', () => openScript(item.id)),
        make('p', 'Use "This object" in conditions and actions. Scripts belong to this instance, not every object of its type.', 'muted'));
      parent.append(scripts);
      if (item.type !== 'player') {
        field(parent, 'Type', select(ENTITY_TYPES.filter(type => type !== 'player'), item.type, value => edit(next => {
          const entity = next.map.entities.find(entity => entity.id === item.id);
          entity.type = value;
          // An object switched to a ramp has no ramp parameters yet: give it a real one rather
          // than a solid block that happens to be called a ramp.
          if (value === 'ramp' && !entity.ramp) normalizeRamp(entity, RAMP_DEFAULTS);
        }, `Type changed to ${value}`)));
        parent.append(button('Delete object', () => deleteObjects([item.id]), 'danger'));
      }
    }
  }
}
/**
 * Properties of a path and of one of its waypoints.
 *
 * A path is a set of waypoints plus the curve through them, so this panel edits exactly those:
 * the name, whether the route loops, and per waypoint its position and how sharply the curve
 * passes through it. Curvature is offered as a slider because it is a feel, not a number.
 */
/** 0-1 curvature as a slider: a range input reports its value as text, so coerce it. */
function curveSlider(value, onChange) {
  const slider = input(value ?? 1, 'range', text => onChange(Number(text)));
  slider.min = '0'; slider.max = '1'; slider.step = '0.05';
  return slider;
}
function pathDensityInput(value, onChange) {
  const control = input(value, 'number', onChange);
  control.min = '1'; control.max = '256'; control.step = '1';
  return control;
}
/**
 * Selects a whole route, remembering where along it the editor's move arrows should stand: the
 * waypoint the mapper came from, or the middle of the route when there is no such waypoint.
 */
function selectWholePath(pathId, pointId) {
  const path = (project.paths || []).find(item => item.id === pathId);
  const index = path && pointId ? path.points.findIndex(point => point.id === pointId) : -1;
  const at = index >= 0 && path.points.length > 1 ? index / (path.points.length - 1) : .5;
  selectPath(pathId, false, { at });
}

/**
 * The controls that start and stop extending a route.
 *
 * Draw path is a mode: while it is armed every click adds a waypoint, so it needs a button that
 * ends it as plainly as the toolbar starts it. The same pair lets a route that was finished
 * earlier be extended again, which is what a mapper expects from "keep adding to this path".
 */
function pathDraftControls(path) {
  const drawing = activePathId === path.id;
  const row = make('div', undefined, 'path-draft');
  if (drawing) {
    row.append(make('p', `Adding waypoints to ${path.name}: click the map to place the next one (height included in 3D).`, 'path-draft-note'),
      button('Finish path — stop adding waypoints', () => finishPath(), 'primary'));
  } else {
    row.append(button('Continue adding waypoints', () => {
      activePathId = path.id;
      $('tool').value = 'path';
      selection = { kind: 'path', id: path.id, at: .5 };
      render();
      status(`Adding waypoints to ${path.name}: click the map to place the next one. The panel button or Escape finishes.`);
    }));
  }
  return row;
}
function renderPathInspector() {
  const parent = $('inspector');
  parent.replaceChildren();
  const path = (project.paths || []).find(item => item.id === (selection.kind === 'path' ? selection.id : selection.pathId));
  if (!path) { selection = null; renderInspector(); return; }
  const point = selection.kind === 'pathPoint' ? path.points.find(item => item.id === selection.id) : null;
  if (selection.kind === 'pathPoint' && !point) { selection = { kind: 'path', id: path.id }; renderPathInspector(); return; }
  $('selection-kind').textContent = selection.kind;
  const changePath = (fn, message = 'Path changed') => edit(next => {
    const target = next.paths.find(item => item.id === path.id);
    if (!target) throw new Error('That path is no longer part of the map');
    fn(target);
  }, message);
  const changePoint = (fn) => changePath(target => fn(target.points.find(item => item.id === point.id)), 'Waypoint changed');
  if (point) {
    const position = path.points.indexOf(point);
    parent.append(make('h2', `${pathPointLabel(point, position)} of ${path.name}`), make('p', point.id, 'muted'));
    // Naming a waypoint is what lets a route action say "to Depot" instead of "to waypoint 3",
    // and what keeps the name attached when the route grows or loses points before it.
    field(parent, 'Name', input(point.name || '', 'text', value => changePoint(target => {
      const name = value.trim();
      if (name) target.name = name; else delete target.name;
    }), 'Waypoint name'));
    parent.append(make('p', `Waypoint ${position + 1} of ${path.points.length} on this route.`, 'muted'));
    field(parent, 'X', input(Math.round(point.x), 'number', value => changePoint(target => { target.x = value; })));
    field(parent, 'Y', input(Math.round(point.y), 'number', value => changePoint(target => { target.y = value; })));
    field(parent, 'Height (Z)', input(Math.round(point.z || 0), 'number', value => changePoint(target => { target.z = value; })));
    field(parent, 'Curve through this point', curveSlider(point.curve ?? 1, value => changePoint(target => { target.curve = value; })));
    if (path.closed || position < path.points.length - 1) {
      const next = path.points[(position + 1) % path.points.length];
      field(parent, 'Face density to next waypoint', pathDensityInput(point.steps ?? path.steps ?? 12,
        value => changePoint(target => { target.steps = value; })));
      parent.append(make('p', `Span to ${pathPointLabel(next, (position + 1) % path.points.length)}: ${pathSteps(path, undefined, position)} slices, 6 side triangles per slice. ${point.steps === undefined ? 'Using the path default.' : 'This span overrides the path default.'}`, 'muted'),
        button('Use path default density', () => changePoint(target => { delete target.steps; })));
    }
    if (path.mode === 'bezier') {
      parent.append(make('p', 'Bezier handles are offsets from this waypoint, in map units. Missing handles use automatic smooth tangents.', 'muted'));
      for (const [key, label] of [['handleIn', 'Incoming handle'], ['handleOut', 'Outgoing handle']]) {
        const fallback = pathHandle(path, position, key);
        for (const axis of ['x', 'y', 'z']) field(parent, `${label} ${axis.toUpperCase()}`,
          input((point[key] || fallback)[axis], 'number', value => changePoint(target => {
            target[key] = { ...(target[key] || fallback), [axis]: value };
          })));
      }
      parent.append(button('Reset to automatic handles', () => changePoint(target => { delete target.handleIn; delete target.handleOut; })));
    }
    parent.append(make('p', 'Curve 0 makes a corner: the route goes straight in and straight out. Curve 1 sweeps through the waypoint. The segment at each end bends as much as *that* end allows, so a corner never kinks.', 'muted'),
      pathDraftControls(path),
      button('Select the whole path', () => selectWholePath(path.id, point.id)),
      button('Delete waypoint', () => guard(() => deletePathPoint(path.id, point.id))(), 'danger'));
    return;
  }
  parent.append(make('h2', path.name), make('p', `${path.points.length} waypoints · ${Math.round(pathLength(path))} units · ${path.id}`, 'muted'),
    pathDraftControls(path));
  field(parent, 'Name', input(path.name, 'text', value => changePath(target => { target.name = value || 'Path'; })));
  parent.append(checkbox('Closed loop', path.closed, value => changePath(target => { target.closed = value; }, value ? 'Path closed' : 'Path opened')),
    make('p', 'A closed path comes back to its first waypoint and keeps going, which is what a patrol route needs.', 'muted'));
  field(parent, 'Curve mode', select([['smooth', 'Smooth / Catmull-Rom'], ['straight', 'Straight segments'],
    ['bezier', 'Bezier handles'], ['sine', 'Sine wave']], path.mode || 'smooth', value => changePath(target => { target.mode = value; })));
  field(parent, 'Softness', curveSlider(path.softness ?? 1, value => changePath(target => { target.softness = value; })));
  field(parent, 'Default face density between waypoints', pathDensityInput(path.steps ?? 12,
    value => changePath(target => { target.steps = value; })));
  parent.append(make('p', `${samplePath(path).length - 1} longitudinal slices total. Each ramp slice creates 3 profile quads (6 triangles), plus 2 end triangles on an open path. Select a waypoint to override its next span (1–256 slices). Sine curves enforce at least 16 slices per wave.`, 'muted'));
  if (path.mode === 'sine') {
    const sine = { ...PATH_SINE_DEFAULTS, ...path.sine };
    for (const [key, label] of [['amplitude', 'Lateral amplitude'], ['height', 'Vertical amplitude'],
      ['cycles', 'Waves per segment'], ['phase', 'Wave phase (degrees)']]) {
      field(parent, label, input(sine[key], 'number', value => changePath(target => { target.sine = { ...sine, [key]: value }; })));
    }
  }
  parent.append(make('p', 'Softness blends smooth/Bezier curves toward a straight chord; on sine curves it softens wave entry and exit. Waypoint curve strength controls Smooth and automatic Bezier tangents. All views, movement and generated ramps use the same samples.', 'muted'),
    button('Generate surf ramp along path', () => {
      let id;
      edit(next => {
        id = addRamp(next, { pathId: path.id, profile: 'ridge', length: 64, slope: 50, name: `${path.name} ramp`.slice(0, 100) }).id;
      }, 'Path ramp generated');
      selection = { kind: 'entity', id }; render();
    }));
  for (const [index, item] of path.points.entries()) {
    const row = make('div', undefined, 'property-section');
    row.append(make('strong', `${pathPointLabel(item, index)} · ${Math.round(item.x)}, ${Math.round(item.y)} @ ${Math.round(item.z || 0)}`));
    field(row, 'Curve', curveSlider(item.curve ?? 1, value => changePath(target => { target.points[index].curve = value; }, 'Waypoint curvature changed')));
    row.append(button('Select waypoint', () => { selection = { kind: 'pathPoint', id: item.id, pathId: path.id }; render(); }));
    parent.append(row);
  }
  parent.append(button('Add waypoint 64 units on (quick extend)', () => {
    const last = path.points.at(-1);
    changePath(target => target.points.push(createPathPoint({ id: newId('p'),
      x: (last?.x ?? 0) + 64, y: last?.y ?? 0, z: last?.z ?? 0, curve: 1 })), 'Waypoint added');
  }));
  parent.append(button('Delete path', () => guard(() => deletePath(path.id))(), 'danger'));
}

/**
 * Image assets a creator can pick for an action (sprays, decals, artwork): every asset
 * that is a picture, named so the list reads like the asset library.
 */
/**
 * A new scene object of a type, with whatever that type needs to be itself: a light gets its
 * light, a ramp its four numbers and the geometry they imply. Placement and the 3D view both go
 * through here so a ramp dropped in the map is the same object either way.
 */
function newEntityOfType(type, position, extra = {}) {
  const entity = { id: newId('entity'), type, name: `${type[0].toUpperCase()}${type.slice(1)}`,
    ...position, angle: 0, ...extra };
  if (type === 'light') entity.light = { color: '#ffbd72', intensity: 1, radius: 192 };
  if (type === 'ramp') normalizeRamp(entity, { ...RAMP_DEFAULTS, ...(entity.ramp || {}) });
  // A zone is nothing but its volume, so it is given one at birth: an object that can be
  // entered with no volume would be a rule that can never fire.
  if (type === 'zone') entity.area = { ...ZONE_AREA };
  // A camera is a point of view: it is born with the numbers the renderer needs, so a placed
  // camera films something sensible before anyone opens its properties.
  if (type === 'camera') Object.assign(entity, { name: 'Camera', cameraFov: CAMERA_DEFAULTS.fov,
    cameraPitch: CAMERA_DEFAULTS.pitch, cameraHeight: CAMERA_DEFAULTS.height,
    cameraProjection: CAMERA_DEFAULTS.projection, cameraNear: CAMERA_DEFAULTS.near, cameraFar: CAMERA_DEFAULTS.far,
    cameraKeepAspect: CAMERA_DEFAULTS.keepAspect, cameraExposure: CAMERA_DEFAULTS.exposure });
  return entity;
}
function imageAssetOptions() {
  return (project?.assets || []).filter(isImageAsset)
    .map(asset => [asset.id, `${asset.name} (${asset.kind} ${asset.width}x${asset.height})`]);
}
function readEngineTweaks() {
  const stored = localStorage.getItem('opendle-engine-tweaks');
  if (stored === null) return engineTweaks();
  try { return engineTweaks(JSON.parse(stored)); }
  // A value from an older build (or a hand-edited one) must not break every tab that
  // reads a tweak: fall back to the defaults and let the next save rewrite it.
  catch { return engineTweaks(); }
}
function gameSettingsForStorage(settings) {
  const values = Object.fromEntries(Object.keys(GAME_SETTINGS).map(key => [key, settings[key]]));
  if (settings.bindings) values.bindings = settings.bindings;
  return { ...values, version: GAME_SETTINGS_VERSION };
}
function saveEngineTweaks(changes) {
  const tweaks = engineTweaks({ ...readEngineTweaks(), ...changes });
  localStorage.setItem('opendle-engine-tweaks', JSON.stringify(tweaks));
  if (runtime) { Object.assign(runtime.settings, tweaks); runtime.settingsRevision++; }
  sceneEditor?.settings(tweaks);
  $('engine-tweaks-status').textContent = 'Saved for all projects in this browser.';
}
$('engine-jumping').addEventListener('change', guard(() => {
  saveEngineTweaks({ jumping: $('engine-jumping').checked });
}));
/**
 * What a field-of-view setting means on screen, in the words the picture uses.
 *
 * The number is GZDoom's: the horizontal angle of a 4:3 view. A wider window keeps the vertical
 * angle and shows more at the sides, so the readout names both, which is the only way to tell a
 * narrow setting from a wide window.
 */
function fovReadout(value) {
  const horizontal = Number(value) || 90;
  const vertical = verticalFov(horizontal, 4 / 3);
  const wide = amount => 2 * Math.atan(Math.tan(vertical * Math.PI / 360) * amount) * 180 / Math.PI;
  return `${horizontal}° horizontal at 4:3 — ${vertical.toFixed(1)}° vertical, `
    + `${wide(16 / 9).toFixed(0)}° across a 16:9 window and ${wide(21 / 9).toFixed(0)}° across 21:9`;
}

function renderEngineTweaks() {
  const tweaks = readEngineTweaks();
  $('engine-jumping').checked = tweaks.jumping;
  $('engine-virtual-mesh-status').textContent = $('preview').dataset.virtualMeshStatus
    || 'Virtual-mesh renderer status appears when a preview is running.';
  const fields = $('engine-setting-fields'); fields.replaceChildren();
  for (const [key, label] of [['masterVolume', 'Overall sound level (0 = silent, 1 = full)'], ['muted', 'Mute preview audio'],
    ['renderResolution', 'Render resolution'], ['fov', 'Field of view — horizontal degrees of a 4:3 view'],
    ['resolution', 'Render scale'], ['brightness', 'Brightness'],
    // PBR detail by distance: beyond the first, a material is its base colour and nothing else;
    // between the two it keeps the normal map; inside the second it is drawn in full.
    ['materialNormalDistance', 'PBR detail distance — beyond this a material draws its base colour only'],
    ['materialDetailDistance', 'PBR full detail distance — inside this it also draws roughness and metalness'],
    ['virtualMeshEnabled', 'Use WebGPU virtual-mesh LOD for eligible static world geometry'],
    // Baking the level for the virtual mesh costs about a gigabyte while it runs, and editing does
    // not need it; playtests still bake whatever this is set to.
    ['virtualMeshInEditor', 'Also bake the virtual mesh for the 3D view (costs memory while it bakes)'],
    ['virtualMeshErrorThresholdPx', 'Virtual-mesh screen-space error threshold (lower is finer detail)'],
    ['virtualMeshMemoryBudgetMB', 'Virtual-mesh GPU memory budget in MiB'],
    // 0 asks the machine: the budget is otherwise derived from `navigator.deviceMemory` at 64
    // megapixels of model art per reported gigabyte.
    ['modelTextureBudgetMP', 'Model texture budget in megapixels, per level (0 = ask the machine)'],
    ['bunnyhop', 'Simulated bunnyhop (speed gain while chaining jumps)'], ['bunnyhopGain', 'Bunnyhop speed gain per chained jump'],
    // Controllers: an imported game's classic menus have no Controls page, so this is the one
    // place every project can reach. The pad itself needs no layout setting — the browser
    // normalises PS5, PS4, Xbox and Switch pads onto one mapping.
    ['gamepadEnabled', 'Controllers (PS5, PS4, Xbox, Switch and other standard-mapping pads)'],
    ['gamepadDeadzone', 'Stick deadzone (how far a stick must move before it counts)'],
    ['gamepadLookSensitivity', 'Stick look speed (the mouse sensitivity multiplies this too)'],
    ['gamepadInvertY', 'Invert the look stick'], ['gamepadRumble', 'Rumble when a rule asks for it']]) {
    const wrapper = make('label', label), spec = GAME_SETTINGS[key] || VIRTUAL_MESH_SETTINGS[key];
    if (spec.options) {
      const select = document.createElement('select');
      for (const entry of RENDER_RESOLUTIONS) {
        const option = document.createElement('option');
        option.value = entry.value; option.textContent = entry.label;
        select.append(option);
      }
      window.addEventListener('opendle-virtual-mesh-status', event => {
        $('engine-virtual-mesh-status').textContent = event.detail;
      });
      select.value = tweaks[key];
      select.addEventListener('change', guard(() => saveEngineTweaks({ [key]: select.value })));
      wrapper.append(select);
    } else if (key === 'fov') {
      // A slider, because the angle is something you tune by looking at the picture, and a
      // readout, because "90" alone says nothing about what the window shows.
      const input = document.createElement('input');
      input.type = 'range'; input.id = 'engine-fov';
      input.min = spec.min; input.max = spec.max; input.step = spec.step; input.value = tweaks.fov;
      input.setAttribute('aria-label', label);
      const readout = document.createElement('output');
      readout.className = 'setting-readout'; readout.htmlFor = 'engine-fov';
      readout.textContent = fovReadout(tweaks.fov);
      input.addEventListener('input', () => { readout.textContent = fovReadout(input.value); });
      input.addEventListener('change', guard(() => saveEngineTweaks({ fov: Number(input.value) })));
      wrapper.append(input, readout);
    } else {
      const input = document.createElement('input');
      input.type = typeof spec.value === 'boolean' ? 'checkbox' : 'number'; input.setAttribute('aria-label', label);
      if (input.type === 'checkbox') input.checked = tweaks[key];
      else { input.min = spec.min; input.max = spec.max; input.step = spec.step; input.value = tweaks[key]; }
      input.addEventListener('change', guard(() => saveEngineTweaks({ [key]: input.type === 'checkbox' ? input.checked : Number(input.value) })));
      wrapper.append(input);
    }
    fields.append(wrapper);
  }
}
// The engine documentation is built into `public/docs` by `npm run docs`, so it is a page on the
// same server rather than a folder to find. It has a button of its own in the Menu, one in the
// header so it is never hidden, and F1 — the shortcut every editor uses.
const openEngineDocs = () => { window.open('/docs/', '_blank', 'noopener'); };
/**
 * The Agent window is created on demand and destroyed when closed: its transcript, its server
 * conversation and any in-flight request live only as long as the window does.
 */
const agentWindow = createAgentWindow({
  api,
  save: () => savePendingProject(),
  apply: (next, message) => replaceDocument(next, message),
  undo: () => { const button = $('undo'); if (!button.disabled) button.click(); },
  editVersion: () => editVersion,
  revision: () => revision,
  document: () => project,
  status,
});
$('menu-agent').addEventListener('click', () => guard(() => agentWindow.toggle())());
$('engine-docs').addEventListener('click', openEngineDocs);
$('engine-docs-header').addEventListener('click', openEngineDocs);
$('engine-tweaks-reset').addEventListener('click', guard(() => {
  const tweaks = engineTweaks();
  localStorage.setItem('opendle-engine-tweaks', JSON.stringify(tweaks));
  if (runtime) { Object.assign(runtime.settings, tweaks); runtime.settingsRevision++; }
  sceneEditor?.settings(tweaks);
  renderEngineTweaks(); $('engine-tweaks-status').textContent = 'Engine settings reset.';
}));
/** Reads the engine version once and caches it for the About tab and log headers. */
function loadEngineVersion() {
  if (engineVersion) { $('engine-version').textContent = `OpenDLE: Studio version: ${engineVersion}`; return Promise.resolve(engineVersion); }
  return api('/api/health').then(info => {
    engineVersion = String(info.version || '');
    $('engine-version').textContent = `OpenDLE: Studio version: ${engineVersion}`;
    return engineVersion;
  }).catch(error => {
    $('engine-version').textContent = `Version unavailable: ${error.message}`;
    throw error;
  });
}
async function refreshScriptlets() {
  if (scriptletsLoading) return;
  scriptletsLoading = true; scriptletLoadError = '';
  renderScriptlets();
  try {
    const manifest = await api('/api/scriptlets');
    await scriptletLibrary.load(manifest.files);
    scriptletsLoaded = true;
    if (scriptletLibrary.errors.length) status('Some scriptlet files could not be loaded. See Engine scriptlets for details.', true);
  } catch (error) {
    scriptletLoadError = `Could not load scriptlets folder: ${error.message}`;
    status(scriptletLoadError, true);
  } finally {
    scriptletsLoading = false;
    renderScriptlets();
  }
}
$('scriptlet-reload').addEventListener('click', () => void refreshScriptlets());

function renderScriptlets() {
  const list = $('scriptlet-list');
  list.replaceChildren();
  $('scriptlet-reload').disabled = scriptletsLoading;
  $('scriptlet-folder-status').textContent = scriptletsLoading ? 'Loading scriptlets folder...'
    : scriptletLoadError || (scriptletsLoaded ? `${scriptletLibrary.scriptlets.length} scriptlets loaded from scriptlets/.` : 'Open this window or reload the folder to discover scriptlets.');
  const errors = $('scriptlet-errors');
  errors.replaceChildren();
  if (scriptletsLoading || scriptletLoadError) return;
  for (const error of scriptletLibrary.errors) errors.append(make('p', `${error.name}: ${error.message}`));
  for (const scriptlet of scriptletLibrary.scriptlets) {
    let installed, present;
    try {
      installed = scriptlet.installed(project);
      if (!Number.isSafeInteger(installed) || installed < 0) throw new Error('installed(project) must return a nonnegative integer rule count');
      present = scriptlet.present ? scriptlet.present(project) : installed > 0;
      if (typeof present !== 'boolean') throw new Error('present(project) must return a boolean');
      present ||= installed > 0;
    } catch (error) {
      errors.append(make('p', `${scriptlet.name}: ${error.message}`));
      continue;
    }
    const card = make('div', undefined, 'scriptlet-card');
    card.append(make('h2', scriptlet.name),
      make('p', scriptlet.summary),
      make('p', scriptlet.detail, 'muted'),
      make('p', installed ? `Installed: ${installed} rules in their own engine sheet.`
        : present ? 'Installed content remains, but there are no layout rules.' : 'Not installed in this project.', present ? 'scriptlet-state' : 'scriptlet-state muted'));
    const install = button(present ? 'Reinstall (replaces its rules)' : 'Add to project', () => {
      let sheetId;
      edit(next => { sheetId = scriptletLibrary.installScriptlet(next, scriptlet.id); },
        `${scriptlet.name} scriptlet ${present ? 'reinstalled' : 'installed'} — its rules are editable in the event sheets`, { cloneAll: true });
      renderScriptlets();
      openScript(`$sheet:${sheetId}`);
    });
    card.append(install);
    // Some scriptlets can build a whole map to try themselves on — the surf one needs an empty
    // room rather than ramps jammed into an imported WAD.
    if (scriptlet.build) card.append(button(scriptlet.buildLabel || 'Build a new map', async () => {
      if (!await askConfirm(`${scriptlet.buildDetail || 'Replace this project with a new one?'} You can undo this change.`)) return;
      await replaceDocument(scriptlet.build(createProject()), `${scriptlet.name}: new empty map built`);
      renderScriptlets();
    }, 'primary'));
    if (present) card.append(button('Remove its rules', async () => {
      if (!await askConfirm(`Remove the ${scriptlet.name} scriptlet and its ${installed} rules? Undo restores them.`)) return;
      edit(next => scriptletLibrary.removeScriptlet(next, scriptlet.id), `${scriptlet.name} scriptlet removed`, { cloneAll: true });
      renderScriptlets();
    }, 'danger'));
    list.append(card);
  }
  if (scriptletsLoaded && !scriptletLibrary.scriptlets.length) list.append(make('p', 'No valid scriptlets found. Add a scriptlet module to scriptlets/ and reload the folder.', 'muted'));
}

function showTab(tab) {
  // A panel shown in another window is edited there: opening its tab here brings it back rather
  // than giving two windows the same section to write.
  if (globalThis.__opendleWindows?.isMain && globalThis.__opendleWindows.detachedPanels().has(tab)) {
    // The window closes first (it keeps editing until it does), then the tab comes home.
    globalThis.__opendleWindows.dock(tab, () => showTab(tab));
    status(`Bringing ${tab} back from its window.`);
    return;
  }
  if (tab !== 'hud') hudEditor.stopPreview();
  // Eleven tabs do not fit a narrow window: opening one by name has to bring it into view, or
  // "Timesheet" can be selected and still be off the edge of the strip. Marking and scrolling
  // happen before the early returns below, which is how the Asset dock's tab still lights up.
  document.querySelectorAll('[data-tab]').forEach(element => element.classList.toggle('active', element.dataset.tab === tab));
  // Scoped to the strip: the file bar carries `data-tab` links too, and scrolling one of those
  // does nothing because it is not on screen.
  const tabButton = document.querySelector(`.document-tabs [data-tab="${tab}"]`) || document.querySelector(`[data-tab="${tab}"]`);
  tabButton?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (tab === 'assets') {
    terrainPanel.setVisible(false);
    setAssetExpanded(true); $('asset-search').focus(); return;
  }
  // The terrain viewport owns a WebGL2 loop; leaving the tab has to stop it.
  terrainPanel.setVisible(tab === 'terrain');
  // The skybox tab owns a WebGL viewport; it must not draw while the tab is hidden.
  skyboxPanel.setVisible(tab === 'skybox');
  if (tab !== 'skybox') skyboxPanel.stop();
  for (const name of ['map', 'events', 'environment', 'skybox', 'shaders', 'hud', 'terrain', 'actors', 'scripts', 'logs', 'tweaks', 'scriptlets', 'timesheet', 'addons', 'about', 'scene'])
    $(name + '-panel').hidden = tab !== name;
  // Tabs an addon added belong to the same strip and must close with it.
  for (const entry of addonTabs.values()) entry.panel.hidden = tab !== entry.id;
  if (addonTabs.has(tab)) addonTabs.get(tab).render?.($(addonTabs.get(tab).panelId));
  if (tab === 'addons') addonsPanel.render();
  // The designer is only refreshed while its tab is visible, so opening the tab
  // has to build it once.
  if (tab === 'shaders') shaderEnginePanel.render(message => status(message, true));
  if (tab === 'hud') hudEditor.render();
  if (tab === 'terrain') terrainPanel.render();
  if (tab === 'skybox') skyboxPanel.render();
  if (tab === 'scene') { sceneObjectEditor?.render(); /* the scene editor's columns are fitted to the panel, so measure it now that it is visible */ splitters.refresh(); }
  if (tab === 'actors') actorsPanel.render();
  if (tab === 'scripts') scriptsPanel.render();
  if (tab === 'logs') playtestLogPanel.render();
  if (tab === 'scriptlets') void refreshScriptlets();
  if (tab === 'timesheet') timesheetPanel.render();
  if (tab === 'tweaks') {
    try { renderEngineTweaks(); }
    catch (error) { $('engine-tweaks-status').textContent = error.message; status(error.message, true); }
  }
  if (tab === 'about') {
    $('engine-version').textContent = 'Loading OpenDLE: Studio version...';
    void loadEngineVersion().catch(error => status(`Could not read engine version: ${error.message}`, true));
    const cacheStatus = $('import-cache-status');
    const renderCache = async () => {
      try {
        const info = await api('/api/import-cache');
        cacheStatus.textContent = info.enabled
          ? `Decompiled import cache: ${info.entries} saved import(s), ${(info.bytes / 1048576).toFixed(1)} MiB, ${info.hits} cache hit(s). Repeating an import loads the finished native project instead of converting again.`
          : 'Decompiled import cache: disabled for this server.';
      } catch (error) { cacheStatus.textContent = `Decompiled import cache unavailable: ${error.message}`; }
    };
    void renderCache();
    $('import-cache-clear').onclick = guard(async () => {
      await api('/api/import-cache', { method: 'DELETE' });
      $('import-cache-status').textContent = 'Decompiled import cache cleared. The next import of each game will convert again.';
    });
  }
  mapNeedsDraw = true;
}
function setAssetExpanded(expanded) {
  $('asset-dock').classList.toggle('expanded', expanded);
  $('expand-assets').textContent = expanded ? 'Restore' : 'Expand';
  $('expand-assets').setAttribute('aria-expanded', String(expanded));
  mapNeedsDraw = true;
}
$('expand-assets').addEventListener('click', () => setAssetExpanded(!$('asset-dock').classList.contains('expanded')));
$('project-search').addEventListener('input', filterProject);
$('world-layer').addEventListener('click', () => { selection = null; showTab('map'); renderInspector(); mapNeedsDraw = true; });
function closeMenu() {
  $('file-menu').hidden = true; $('menu-toggle').setAttribute('aria-expanded', 'false');
}
/** The editor tab strip scrolls; the arrows make that visible and reachable. */
function scrollTabs(direction) {
  const strip = document.querySelector('.document-tabs');
  if (strip) strip.scrollBy({ left: direction * 180, behavior: 'smooth' });
}
$('tab-back').addEventListener('click', () => scrollTabs(-1));
$('tab-forward').addEventListener('click', () => scrollTabs(1));
$('menu-toggle').addEventListener('click', () => {
  $('file-menu').hidden = !$('file-menu').hidden;
  $('menu-toggle').setAttribute('aria-expanded', String(!$('file-menu').hidden));
});
$('file-menu').addEventListener('click', event => { if (event.target.closest('button')) closeMenu(); });
document.addEventListener('click', event => {
  if (!event.target.closest('#file-menu, #menu-toggle')) closeMenu();
});
document.addEventListener('keydown', event => { if (event.code === 'Escape' && !$('file-menu').hidden) { closeMenu(); $('menu-toggle').focus(); } });
// Escape leaves Draw path, which is how a mapper finishes a route without going back to the
// toolbar. It works even before the first waypoint: the mode itself is what has to end.
document.addEventListener('keydown', event => {
  if (event.code !== 'Escape') return;
  if (activePathId || toolMode() === 'path') finishPath();
});
// Brush tool modes, the way TrenchBroom switches between object, face and vertex editing.
document.addEventListener('keydown', event => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (!['Digit1', 'Digit2', 'Digit3', 'Digit4'].includes(event.code)) return;
  if ($('map-panel').hidden || (runtime && $('play-dialog').open)) return;
  if (event.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  if (!selection?.kind?.startsWith('brush')) return;
  event.preventDefault();
  const mode = event.code === 'Digit2' ? 'face' : event.code === 'Digit3' ? 'vertex' : event.code === 'Digit4' ? 'edge' : 'object';
  setBrushMode(mode);
  status(mode === 'face' ? 'Face mode' : mode === 'vertex' ? 'Corner mode' : mode === 'edge' ? 'Edge mode' : 'Object mode');
});
document.addEventListener('keydown', event => {
  if (event.code !== 'KeyE' || !event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
  if ($('map-panel').hidden || (runtime && $('play-dialog').open) || selection?.kind !== 'brushFace') return;
  if (event.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  event.preventDefault();
  void guard(extrudeSelectedFaces)();
});
document.addEventListener('keydown', event => {
  if (!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
  if ($('map-panel').hidden || (runtime && $('play-dialog').open)) return;
  if (event.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  const action = event.code === 'KeyI' && selection?.kind === 'brushFace' ? insetSelectedFaces
    : event.code === 'KeyR' && selection?.kind === 'brushEdge' ? loopCutSelectedEdge
      : event.code === 'KeyF' && selection?.kind === 'brushVertex' ? createFaceFromCorners : null;
  if (!action) return;
  event.preventDefault();
  guard(action)();
});
// Delete removes whatever is selected, as it does in the 3D view. Walls, sectors and vertices
// have no safe removal yet, so they are left alone rather than half-deleted.
document.addEventListener('keydown', event => {
  if (event.code !== 'Delete' && event.code !== 'Backspace') return;
  if (geometryCutActive()) return;
  // The 3D view listens on its own canvas for this key, so it must not delete twice.
  if (sceneMode === '3d' || (runtime && $('play-dialog').open)) return;
  if (!['entity', 'path', 'pathPoint', 'brush', 'brushFace', 'brushVertex', 'brushEdge'].includes(selection?.kind)) return;
  // The map has to be the tab the user is looking at: Delete in the Events, Actors, Scripts or
  // Timeline tab deleted an object on a layout nobody could see (recoverable with Ctrl+Z, but with
  // no visible reason). Its neighbours — the brush-mode digits and the cut tools — already check.
  if ($('map-panel').hidden) return;
  if (event.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  event.preventDefault();
  guard(() => deleteSelectionObject(selection))();
});

// Rebuilt once per project, not once per rule: the event sheet asks for the object list
// for every card (Owner, target and condition fields), and each rebuild allocated a
// fresh array of pairs for all objects.
let entityOptionCache = { entities: null, all: [], withoutPlayer: [] };
function entityOptionLists() {
  if (entityOptionCache.entities !== project.map.entities) {
    const all = [], withoutPlayer = [];
    for (const entity of project.map.entities) {
      const pair = [entity.id, entity.name];
      all.push(pair);
      if (entity.type !== 'player') withoutPlayer.push(pair);
    }
    entityOptionCache = { entities: project.map.entities, all, withoutPlayer };
  }
  return entityOptionCache;
}
function entityOptions(excludePlayer = false, ownerId) {
  const list = entityOptionLists();
  // A `$self` entry makes the array specific to the owner, so it is built on demand and
  // only for the few cards that need it.
  if (ownerId) {
    const owner = project.map.entities.find(entity => entity.id === ownerId);
    if (owner && (!excludePlayer || owner.type !== 'player')) return [['$self', `This object (${owner.name})`], ...(excludePlayer ? list.withoutPlayer : list.all)];
    if (ownerId.startsWith('$type:')) return [['$self', `Each ${ownerId.slice(6)}`], ...(excludePlayer ? list.withoutPlayer : list.all)];
  }
  return excludePlayer ? list.withoutPlayer : list.all;
}
/** The full owner list, cached so opening a second rule reuses one option template. */
let ownerOptionCache = { entities: null, options: [] };
function ownerOptionList() {
  if (ownerOptionCache.entities !== project.map.entities) {
    ownerOptionCache = { entities: project.map.entities, options: [['$scene', 'System / scene'], ...entityOptions()] };
  }
  return ownerOptionCache.options;
}
/**
 * A rule's owner picker used to clone one option per object into every card. An imported
 * campaign has thousands of objects and hundreds of rules, and every card starts
 * collapsed, so that built millions of options nobody could see and froze the editor for
 * minutes. Only the current owner is rendered up front; the full list is attached the
 * first time the rule's settings are opened.
 */
function ownerPicker(details, ownerId, onchange) {
  const current = ownerId && ownerId !== '$scene' ? project.map.entities.find(entity => entity.id === ownerId) : null;
  const placeholder = ownerId && !current ? [[ownerId, ownerId]] : [];
  const shown = ownerId ? [...placeholder, ...(current ? [[ownerId, `${current.name} (${current.type})`]] : [])] : [['$scene', 'System / scene']];
  const element = select(shown, ownerId || '$scene', onchange, 'Event owner');
  const fill = () => {
    if (element.dataset.allOwners) return;
    element.dataset.allOwners = 'true';
    const chosen = element.value;
    // Rebuilt rather than extended: the placeholder above would otherwise sit next to
    // the same entry in the full list.
    element.replaceChildren(optionTemplate(placeholder.length ? [...placeholder, ...ownerOptionList()] : ownerOptionList()).cloneNode(true));
    element.value = chosen;
  };
  details.addEventListener('toggle', () => { if (details.open) fill(); });
  element.addEventListener('focus', fill, { once: true });
  return element;
}
/** Sheet options for the scope picker and the per-rule Sheet field. */
let sheetOptionCache = { sheets: null, options: [] };
function sheetOptions() {
  if (sheetOptionCache.sheets !== project.eventSheets) {
    sheetOptionCache = { sheets: project.eventSheets,
      options: (project.eventSheets || []).map(sheet => [`$sheet:${sheet.id}`, `${sheet.section} / ${sheet.name}`]) };
  }
  return sheetOptionCache.options;
}
function scriptContext(event) { return event.ownerId || (event.forEachType ? `$type:${event.forEachType}` : undefined); }
function healthTarget(context) {
  if (context?.startsWith('$type:')) return '$self';
  const entity = scriptObject(context, entity => entity.type !== 'player', 'Create a non-player object first');
  return entity.id === context ? '$self' : entity.id;
}
function defaultHUDTarget(command) {
  const definition = engineCommand(command.type, project);
  if (definition.hudElement) {
    command.elementId = project.hud?.elements.find(element => command.type !== 'hudClicked' || element.interactive)?.id;
    if (!command.elementId) throw new Error('Create a suitable HUD element in the HUD designer first');
  }
  if (definition.hudAnimation) {
    command.animationId = project.hud?.animations[0]?.id;
    if (!command.animationId) throw new Error('Create a HUD animation first');
  }
  if (definition.hudScreen) command.screen = MAIN_HUD_SCREEN;
  if (definition.array) {
    const name = Object.keys(project.arrays || {})[0];
    if (!name) throw new Error('Create an array in the Environment tab first');
    command.array = name;
    if (command.row === undefined) command.row = 0;
    if (command.column === undefined) command.column = 0;
    if (command.value === undefined) command.value = project.arrays[name].type === 'string' ? '' : 1;
  }
}
function openHUDScript(elementId) {
  let sheet = project.eventSheets?.find(sheet => sheet.name === 'HUD');
  const element = project.hud?.elements.find(element => element.id === elementId);
  const existing = element && project.events.find(event =>
    eventConditions(event).some(condition => condition.elementId === elementId) || event.actions.some(action => action.elementId === elementId));
  if (existing) { openScript(existing.sheetId ? `$sheet:${existing.sheetId}` : '$scene'); return; }
  if (!sheet || element) edit(next => {
    if (!sheet) {
      sheet = { id: newId('sheet'), name: 'HUD', section: 'game', phase: 'afterPhysics', enabled: true };
      (next.eventSheets ||= []).push(sheet);
    }
    if (element) next.events.push({ id: newId('event'), name: `${element.name} script`, sheetId: sheet.id, enabled: true, once: false,
      condition: element.interactive ? { type: 'hudClicked', elementId } : { type: 'onStart' }, actions: [] });
  }, 'HUD visual script opened');
  openScript(`$sheet:${sheet.id}`);
}
function defaultCondition(type, ownerId) {
  if (engineCommand(type, project)) {
    const command = defaultEngineCommand(type, project);
    defaultHUDTarget(command);
    defaultWorldTarget(command);
    if (engineCommand(type, project).group) {
      command.groupId = project.eventGroups?.[0]?.id;
      if (!command.groupId) throw new Error('Add an event group first');
    }
    if (engineCommand(type, project).target && !['setObjectVariable', 'addObjectVariable', 'objectVariableCompare', 'onSignal', 'emitSignal'].includes(type)) command.entityId = healthTarget(ownerId);
    // A zone rule starts pointed at a zone, or the picker would open showing one and submit none.
    if (engineCommand(type, project).zone) {
      const zone = project.map.entities.find(entity => entity.type === 'zone');
      if (!zone) throw new Error('Create a zone first: right-click the view and choose Create object — Zone');
      command.zoneId = zone.id;
    }
    defaultObjectVariable(command, ownerId);
    defaultSignal(command, ownerId);
    defaultShaderTarget(command);
    if (engineCommand(type, project).variable) {
      command.variable = Object.keys(project.variables)[0];
      if (!command.variable) throw new Error('Create a numeric variable first');
    }
    return command;
  }
  if (type === 'keyPressed') return { type, key: 'KeyE' };
  if (type === 'nearEntity') return { type, entityId: ownerId ? '$self' : project.map.entities[0].id, distance: 48 };
  if (['collisionStarted', 'collisionEnded', 'isTouching'].includes(type)) {
    const entity = project.map.entities.find(entity => entity.id === ownerId && (entity.type === 'player' || entity.physics?.body && entity.physics.body !== 'none'))
      || project.map.entities.find(entity => entity.type === 'player');
    return { type, entityId: entity.id === ownerId ? '$self' : entity.id, otherId: '$world' };
  }
  if (type === 'animationFinished') {
    const entity = scriptObject(ownerId, entity => entity.modelAsset, 'Assign a model to an object first');
    return { type, entityId: entity.id === ownerId ? '$self' : entity.id };
  }
  return { type };
}
function scriptObject(ownerId, predicate, message) {
  const entity = project.map.entities.find(entity => entity.id === ownerId && predicate(entity)) || project.map.entities.find(predicate);
  if (!entity) throw new Error(message);
  return entity;
}
function defaultAction(type, ownerId) {
  if (engineCommand(type, project)) {
    const command = defaultEngineCommand(type, project);
    defaultHUDTarget(command);
    defaultWorldTarget(command);
    if (engineCommand(type, project).group) {
      command.groupId = project.eventGroups?.[0]?.id;
      if (!command.groupId) throw new Error('Add an event group first');
    }
    if (engineCommand(type, project).target && !['setObjectVariable', 'addObjectVariable', 'objectVariableCompare', 'onSignal', 'emitSignal'].includes(type)) command.entityId = healthTarget(ownerId);
    defaultObjectVariable(command, ownerId);
    defaultSignal(command, ownerId);
    defaultShaderTarget(command);
    return command;
  }
  if (type === 'showMessage') return { type, message: 'Hello from OpenDLE!' };
  if (type === 'teleport') return { type, x: 0, y: 0 };
  if (type === 'setEntityPosition') return { type, entityId: ownerId ? '$self' : project.map.entities[0].id, x: 0, y: 0 };
  if (type === 'rotateEntity') return { type, entityId: ownerId ? '$self' : project.map.entities[0].id, angle: 0 };
  if (['applyImpulse', 'applyForce', 'setVelocity'].includes(type)) {
    const entity = scriptObject(ownerId, entity => entity.physics?.body === 'dynamic', 'Enable a dynamic rigid body on an object first');
    return { type, entityId: entity.id === ownerId ? '$self' : entity.id, x: 0, y: 0, z: 1 };
  }
  if (['playAnimation', 'stopAnimation'].includes(type)) {
    const entity = scriptObject(ownerId, entity => entity.modelAsset && (type === 'stopAnimation' || project.assets.find(asset => asset.id === entity.modelAsset).animations.length), 'Import and assign a model with animation clips first');
    const result = { type, entityId: entity.id === ownerId ? '$self' : entity.id };
    if (type === 'playAnimation') Object.assign(result, { clip: project.assets.find(asset => asset.id === entity.modelAsset).animations[0], speed: 1, loop: true });
    return result;
  }
  if (type === 'removeEntity') {
    if (ownerId?.startsWith('$type:')) return { type, entityId: '$self' };
    const owner = project.map.entities.find(entity => entity.id === ownerId);
    if (owner && owner.type !== 'player') return { type, entityId: '$self' };
    const entity = project.map.entities.find(entity => entity.type !== 'player');
    if (!entity) throw new Error('Place a non-player entity before using Remove entity');
    return { type, entityId: entity.id };
  }
  const variable = Object.keys(project.variables).find(name => type !== 'addVariable' || typeof project.variables[name] === 'number');
  if (!variable) throw new Error(type === 'addVariable' ? 'Create a numeric variable first' : 'Create a variable first');
  return { type, variable, value: type === 'addVariable' ? 1 : project.variables[variable] };
}
function defaultWorldTarget(command) {
  const definition = engineCommand(command.type, project);
  if (definition.wall) {
    command.wallId = project.map.walls[0]?.id;
    if (!command.wallId) throw new Error('Add a wall first');
  }
  if (definition.sector) {
    const sectors = (project.map.sectors || []).filter(sector =>
      definition.door ? sectorMover(project, sector)?.kind === 'door' :
        definition.elevator ? sectorMover(project, sector)?.kind === 'elevator' : true);
    command.sectorId = sectors[0]?.id;
    if (!command.sectorId) throw new Error(definition.door ? 'Select an existing door or create a ceiling door in sector Properties first' :
      definition.elevator ? 'Select an existing elevator or create one in sector Properties first' : 'Add a sector first');
  }
  if (definition.spriteClip) {
    command.clipId = project.spriteClips?.[0]?.id;
    if (!command.clipId) throw new Error('Import sprite animation frames first');
  }
}
function defaultSignal(command, context) {
  if (!['onSignal', 'emitSignal'].includes(command.type)) return;
  const owner = project.map.entities.find(entity => entity.id === context);
  const emitter = owner && nodeSignals(owner).length ? owner : project.map.entities.find(entity => nodeSignals(entity).length);
  if (!emitter) throw new Error('Declare a named signal on an object first');
  command.entityId = emitter === owner ? '$self' : emitter.id;
  command.signal = nodeSignals(emitter)[0];
}
function defaultObjectVariable(command, context) {
  if (!['setObjectVariable', 'addObjectVariable', 'objectVariableCompare'].includes(command.type)) return;
  const candidates = context?.startsWith('$type:') ? project.map.entities.filter(e => e.type === context.slice(6))
    : context ? project.map.entities.filter(e => e.id === context) : project.map.entities;
  const entity = candidates.find(e => Object.keys(e.variables || {}).some(name =>
    command.type !== 'addObjectVariable' || typeof e.variables[name] === 'number'));
  if (!entity) throw new Error('Add an object-local variable in Object Properties first');
  const name = Object.keys(entity.variables).find(name => (command.type !== 'addObjectVariable' || typeof entity.variables[name] === 'number') &&
    (!context?.startsWith('$type:') || candidates.every(e => Object.hasOwn(e.variables || {}, name) && typeof e.variables[name] === typeof entity.variables[name])));
  if (!name) throw new Error('Each selected object type needs a matching local variable');
  command.entityId = context ? '$self' : entity.id;
  command.variable = name; command.value = command.type === 'addObjectVariable' ? 1 : entity.variables[name];
}
function defaultShaderTarget(command) {
  if (command.type !== 'setShaderUniform') return;
  const shader = project.shaders?.find(shader => shader.id === project.environment.shaderId);
  command.uniform = Object.keys(shader?.uniforms || {})[0];
  if (!command.uniform) throw new Error('Select a shader with a numeric uniform in Environment first');
  command.value = shader.uniforms[command.uniform];
}
const builtInConditionLabels = [['onStart', 'On start of layout'], ['always', 'Every tick'], ['keyPressed', 'On key pressed'], ['nearEntity', 'Player is near object'],
  ['collisionStarted', 'Physics: contact / trigger entered'], ['collisionEnded', 'Physics: contact / trigger exited'],
  ['isTouching', 'Physics: touching / overlapping'], ['playerGrounded', 'Player is grounded'], ['animationFinished', 'Model: animation finished'],
  ...ENGINE_CONDITIONS.map(command => [command.type, command.label])];
const builtInActionLabels = [['showMessage', 'System: show message'], ['setVariable', 'System: set variable'], ['addVariable', 'System: add to variable'],
  ['teleport', 'Player: teleport'], ['removeEntity', 'Object: destroy'], ['setEntityPosition', 'Object: set position'], ['rotateEntity', 'Object: set angle'],
  ['applyImpulse', 'Physics: apply impulse'], ['applyForce', 'Physics: apply force'], ['setVelocity', 'Physics: set velocity'],
  ['playAnimation', 'Model: play animation'], ['stopAnimation', 'Model: stop animation'],
  ...ENGINE_ACTIONS.map(command => [command.type, command.label])];
// What addons add is offered beside the engine's own commands, in the order they were installed.
// Read through the project, like every other catalogue in the editor, so switching one off takes its
// commands out of the pickers at the same moment it takes them out of the game.
const addonLabels = (kind, builtIn) => [...builtIn, ...addonCommands(project, kind).map(command => [command.type, command.label])];
const conditionLabelsFor = () => addonLabels('conditions', builtInConditionLabels);
const actionLabelsFor = () => addonLabels('actions', builtInActionLabels);
const conditionLabels = builtInConditionLabels, actionLabels = builtInActionLabels;

/**
 * The lists the command dialog needs, in one place: the event sheet and the timesheet panel both
 * open the same action picker, so they must describe the project the same way.
 */
function commandLists(ownerId) {
  const targets = id => {
    const ref = id === '$self' ? ownerId : id;
    return project.map.entities.filter(entity => ref?.startsWith('$type:')
      ? entity.type === ref.slice(6) : entity.id === ref);
  };
  const common = (id, names) => {
    const lists = targets(id).map(names);
    return (lists[0] || []).filter(name => lists.every(list => list.includes(name)));
  };
  return {
    entities: entityOptions(false, ownerId),
    zones: project.map.entities.filter(entity => entity.type === 'zone').map(entity => [entity.id, entity.name]),
    // The object types this level holds, with the local variables each type carries: a picked
    // action names a type, and its variable suggestions follow the type the rule already chose.
    objectTypes: [...new Set(project.map.entities.map(entity => entity.type))].map(type => [type,
      `${type[0].toUpperCase()}${type.slice(1)}`,
      [...new Set(project.map.entities.filter(entity => entity.type === type)
        .flatMap(entity => Object.keys(entity.variables || {})))]]),
    // A camera command names its camera by this list; a camera the level made while playing is
    // not in it, which is what the free-text "name" on createCamera is for.
    cameras: project.map.entities.filter(entity => entity.type === 'camera').map(entity => [entity.id, entity.name]),
    variables: Object.keys(project.variables),
    playerId: project.map.entities.find(entity => entity.type === 'player').id,
    groups: (project.eventGroups || []).map(group => [group.id, group.name]),
    walls: project.map.walls.map(wall => [wall.id, `${wall.id} / special ${wall.special || 0}`]),
    // The whole catalogue the project runs with, so a dialog can describe an addon's fields.
    get commands() {
      const catalogue = engineCommands(project);
      return [...catalogue.conditions, ...catalogue.actions];
    },
    sectors: (project.map.sectors || []).map(sector => [sector.id, sector.id]),
    doorSectors: (project.map.sectors || []).filter(sector => sectorMover(project, sector)?.kind === 'door').map(sector => [sector.id, sector.id]),
    elevatorSectors: (project.map.sectors || []).filter(sector => sectorMover(project, sector)?.kind === 'elevator').map(sector => [sector.id, sector.id]),
    spriteClips: (project.spriteClips || []).map(clip => [clip.id, clip.name]),
    images: imageAssetOptions(),
    hudElements: (project.hud?.elements || []).map(element => [element.id,
      // A screen's own name in front of the element, so two "Dialogue" texts on different screens
      // can be told apart in a picker.
      (project.hud.screens || []).some(screen => screen.id === element.screenId && screen.id !== MAIN_HUD_SCREEN)
        ? `${project.hud.screens.find(screen => screen.id === element.screenId).name} / ${element.name}` : element.name]),
    hudAnimations: (project.hud?.animations || []).map(clip => [clip.id, clip.name]),
    hudScreens: hudScreens(project.hud).map(screen => [screen.id, screen.name]),
    arrays: Object.keys(project.arrays || {}).map(name => [name, name]),
    dictionaries: Object.keys(project.dictionaries || {}).map(name => [name, name]),
    timesheets: (project.timesheets || []).map(sheet => [sheet.id, sheet.name]),
    paths: (project.paths || []).map(path => [path.id, path.name || path.id]),
    // A route action's waypoints are picked by name, so the dialog needs the route itself.
    pathPoints: id => (project.paths || []).find(path => path.id === id) || null,
    waypointName: (pathId, index) => pathPointName(project, pathId, index),
    // "Set / compare local variable" lists the variables of the object the rule acts on, and `$self`
    // means the rule's own object, so the owner is what to look at there.
    entityVariableNames: id => {
      const entities = targets(id);
      return Object.keys(entities[0]?.variables || {}).filter(name => entities.every(entity =>
        Object.hasOwn(entity.variables || {}, name) && typeof entity.variables[name] === typeof entities[0].variables[name]));
    },
    entitySignalNames: id => common(id, nodeSignals),
    sounds: (project.assets || []).filter(asset => asset.kind === 'sound').map(asset => [asset.id, asset.name]),
    clips: id => common(id, entity => project.assets?.find(asset => asset.id === entity.modelAsset)?.animations || []),
  };
}
const timesheetPanel = createTimesheetPanel({ root: $('timesheet-root') }, {
  project: () => project,
  edit,
  status: (message, error = false) => status(message, error),
  get labels() { return actionLabelsFor(); },
  // A cue's own target object is the context its actions are built in, so `$self` and the
  // object lists mean the same thing they mean inside that object's events.
  defaults: (type, ownerId) => {
    try { return defaultAction(type, ownerId); }
    catch (error) { status(error.message, true); throw error; }
  },
  commandContext: ownerId => commandLists(ownerId),
  contextMenu,
});
timesheetPanelBuilt = true;
renderTimesheetTree();
let eventsRendered = '';
function eventsSignature() {
  // The rules and sheets are compared by *content*, not identity: every edit clones the
  // project, and rebuilding several hundred rule cards because a wall moved (or the
  // project was renamed) is what made an imported game feel sluggish. Serialising the
  // rule list costs a couple of milliseconds; rebuilding the cards costs more than a
  // second. Everything else is small enough to compare directly.
  return [scriptScope, project.playerControl, JSON.stringify(project.events),
    JSON.stringify(project.eventSheets || []), JSON.stringify(project.eventGroups || []),
    // The function strip is part of the sheet, so a declaration change has to redraw it.
    JSON.stringify(project.functions || []),
    // The shape of the variables, not only how many: the Event variables box shows each one's
    // type and whether it is a constant, so changing a type from the Environment tab (or the
    // constant flag) has to redraw the sheet's own list — a count is blind to both.
    JSON.stringify(Object.entries(project.variables || {}).map(([name, value]) => [name, typeof value])),
    JSON.stringify(project.constants || []), assetListSignature(),
    JSON.stringify(project.map.entities.map(entity => [entity.id, entity.name, entity.type])),
    project.map.walls.length, (project.map.sectors || []).length,
    JSON.stringify(project.spriteClips || []), JSON.stringify(project.hud?.elements?.map(element => [element.id, element.name]) || []),
    (project.hud?.animations || []).length,
    collapsedEvents.size, collapsedGroups.size, [...collapsedEvents].join(','), [...collapsedGroups].join(',')].join('\u0000');
}
// Grip element for drag-reordering. The row it sits in carries data-drag-*, so the
// installer can tell a rule from a condition without knowing the DOM structure.
function grip() {
  const element = make('span', '⋮⋮', 'drag-grip');
  element.dataset.dragGrip = '';
  element.setAttribute('aria-hidden', 'true');
  element.title = 'Drag to reorder';
  return element;
}

// Per-render lookups for the rule list: sibling order for the Up/Down buttons and the
// option lists for the Sheet and Group fields. Each used to be a full scan of every
// rule for every card, which is quadratic on an imported game.
let ruleRenderCache = null;
function ruleRenderCacheFor() {
  if (ruleRenderCache && ruleRenderCache.events === project.events && ruleRenderCache.groups === project.eventGroups &&
    ruleRenderCache.sheets === project.eventSheets) return ruleRenderCache;
  const siblings = new Map(), groupLists = new Map(), unfiled = [['', 'Unfiled / scene'],
    ...(project.eventSheets || []).map(sheet => [sheet.id, `${sheet.section} / ${sheet.name}`])];
  const lists = new Map();
  for (const sheet of project.eventSheets || []) lists.set(sheet.id, [['', 'Ungrouped']]);
  for (const group of project.eventGroups || []) lists.get(group.sheetId)?.push([group.id, group.name]);
  for (const event of project.events) {
    const key = `${event.parentId || ''}\u0000${event.sheetId || ''}\u0000${event.groupId || ''}`;
    let list = siblings.get(key);
    if (!list) siblings.set(key, list = []);
    list.push(event);
  }
  ruleRenderCache = { events: project.events, groups: project.eventGroups, sheets: project.eventSheets, siblings, lists, unfiled };
  return ruleRenderCache;
}
function siblingRules(event) {
  return ruleRenderCacheFor().siblings.get(`${event.parentId || ''}\u0000${event.sheetId || ''}\u0000${event.groupId || ''}`) || [event];
}
function unfiledSheetOptions() { return ruleRenderCacheFor().unfiled; }
function groupOptions(sheetId) { return ruleRenderCacheFor().lists.get(sheetId) || [['', 'Ungrouped']]; }
/**
 * What an empty sheet says.
 *
 * The Weapons sheet of an imported game is empty until the imported weapons are
 * translated, and "add a condition and an action" there invites a rule that fires a
 * second shot on top of the state machine. So it explains, and offers the translation
 * the importer would have written.
 */
function appendEmptySheetHint(parent, owner, sheet) {
  const imported = (project.actors || []).filter(actor => actor.flags?.WEAPON === true);
  if (owner || !sheet || sheet.name !== 'Weapons' || !imported.length) {
    parent.append(make('p', owner ? 'No script attached yet. Add an event to this object.'
      : 'No events in this sheet. Add a condition and an action.', 'muted'));
    return;
  }
  parent.append(make('p', `${imported.length} imported weapons are still fired by their DECORATE states, `
    + 'not by this sheet. Translating them writes one rule per weapon: the ammo its states spend, the '
    + 'shot they fire, and the cadence their frames add up to. You can edit or delete each rule afterwards.', 'muted'));
  parent.append(button(`Translate ${imported.length} weapon${imported.length === 1 ? '' : 's'} to events`, () => {
    let skipped = [];
    edit(next => {
      const target = next.eventSheets.find(entry => entry.id === sheet.id);
      const group = next.eventGroups?.find(entry => entry.sheetId === sheet.id);
      const translated = weaponScriptRules(next, { sheetId: target.id, groupId: group?.id });
      next.events.push(...translated.events);
      skipped = translated.skipped;
    }, 'Imported weapons translated into editable rules.');
    status(skipped.length
      ? `${skipped.length} weapon(s) keep their DECORATE states: ${skipped.map(item => `${item.name} (${item.reasons[0]})`).join('; ')}.`
      : 'Every imported weapon now fires from a rule in this sheet.', skipped.length > 0);
  }, 'primary'));
}

function renderEvents() {
  const parent = $('event-list');
  // A large imported game carries hundreds of event rules; rebuilding every
  // card for a geometry drag is the slowest part of an edit.
  const signature = eventsSignature();
  if (signature === eventsRendered && parent.childElementCount) return;
  eventsRendered = signature;
  ruleRenderCache = null;
  parent.replaceChildren();
  const owner = project.map.entities.find(entity => entity.id === scriptScope);
  const currentSheet = project.eventSheets?.find(sheet => scriptScope === `$sheet:${sheet.id}`);
  $('sheet-title').textContent = owner ? `${owner.name} - Visual script` : scriptScope === '$scene' ? 'Scene events' : 'Event sheet 1';
  $('events-tab').textContent = owner ? `${owner.name} events` : 'Event sheet 1';
  $('sheet-description').textContent = owner ? `Attached to ${owner.type} instance ${owner.id}. "This object" refers to this instance.` : 'Scene and object rules share one top-to-bottom execution order.';
  if (currentSheet) {
    $('sheet-title').textContent = `${currentSheet.section === 'engine' ? 'Engine' : 'Game'} / ${currentSheet.name}`;
    $('events-tab').textContent = `${currentSheet.name} events`;
    $('sheet-description').textContent = currentSheet.scope === 'game'
      ? 'Editable event rules, not hidden built-in behavior. This sheet is marked to run on every level of the game, so its rules cannot name an object from one map — use $player, $self or another engine handle. Before-physics rules run first.'
      : 'Editable event rules, not hidden built-in behavior. Engine rules run for the whole game; object rules are local to one object instance or object type. Before-physics rules run first.';
  }
  for (const section of ['engine', 'game']) {
    const tree = $(`${section}-sheets`); tree.replaceChildren();
    for (const sheet of project.eventSheets || []) {
      if (sheet.section !== section) continue;
      const count = project.events.filter(event => event.sheetId === sheet.id).length;
      const link = button(`${sheet.name} (${count})${sheet.scope === 'game' ? ' [all levels]' : ''}${sheet.enabled ? '' : ' [disabled]'}`,
        () => openScript(`$sheet:${sheet.id}`), 'tree-link');
      link.classList.toggle('selected', sheet === currentSheet); tree.append(link);
    }
  }
  $('install-engine').hidden = project.playerControl === 'events' || project.eventSheets?.some(sheet => sheet.section === 'engine');
  const properties = $('sheet-properties'); properties.replaceChildren();
  if (currentSheet) {
    const update = (key, value) => edit(next => { next.eventSheets.find(sheet => sheet.id === currentSheet.id)[key] = value; });
    field(properties, 'Name', input(currentSheet.name, 'text', value => update('name', value)));
    field(properties, 'Section', select(['engine', 'game', 'object'], currentSheet.section, value => update('section', value)));
    field(properties, 'Phase', select(['beforePhysics', 'afterPhysics', 'interface'], currentSheet.phase, value => update('phase', value)));
    properties.append(checkbox('Sheet enabled', currentSheet.enabled, value => update('enabled', value)));
    // A sheet is a copy in every level's data, so a rule written on one map only ran there. This
    // switch keeps the sheet once, in the game's own arrays, and runs it on every level. An object
    // sheet is about one instance the map owns, so it is not offered.
    if (currentSheet.section !== 'object') properties.append(
      checkbox('Runs on every level of the game', currentSheet.scope === 'game',
        value => edit(next => {
          const sheet = next.eventSheets.find(entry => entry.id === currentSheet.id);
          if (value) sheet.scope = 'game'; else delete sheet.scope;
        }, value ? `${currentSheet.name} now runs on every level` : `${currentSheet.name} belongs to this level again`)));
    properties.append(
      button('Delete sheet and rules', async () => {
        if (!await askConfirm(`Delete ${currentSheet.name} and its rules? Undo restores them.`)) return;
        edit(next => removeEventSheet(next, currentSheet.id), 'Event sheet deleted');
      }, 'danger'));
  }
  $('script-scope').replaceChildren(...[['$all', 'All events'], ['$scene', 'Scene only'],
    ...sheetOptions(), ...entityOptions()].map(([id, name]) => {
    const option = make('option', name); option.value = id; return option;
  }));
  $('script-scope').value = scriptScope;
  const matchesScope = event => scriptScope === '$all' || (currentSheet ? event.sheetId === currentSheet.id :
    scriptScope === '$scene' ? event.ownerId === undefined && !event.forEachType && !event.sheetId : event.ownerId === scriptScope);
  const count = project.events.filter(matchesScope).length;
  $('script-count').textContent = `${count} events`;
  renderFunctions();
  renderEventVariables();
  renderSecondSheetView();
  if (!count) appendEmptySheetHint(parent, owner, currentSheet);
  project.events.forEach((event, index) => {
    if (!matchesScope(event)) return;
    if (event.includes) {
      // An include row: this sheet runs the named sheet's rules here. It has no conditions or
      // actions of its own, so it is a single line with a way into the sheet it names.
      const sheet = project.eventSheets?.find(entry => entry.id === event.includes);
      const card = make('div', undefined, 'event-card event-include');
      card.dataset.eventId = event.id;
      card.dataset.dragRow = 'event'; card.dataset.dragId = event.id; card.dataset.dragKind = 'event';
      const line = make('div', undefined, 'event-include-row');
      line.append(make('span', '↳  Include', 'event-include-label'),
        make('span', sheet ? `${sheet.name}${sheet.enabled === false ? ' (disabled)' : ''}` : `missing sheet ${event.includes}`, 'event-include-name'),
        button('Open', () => openScript(`$sheet:${event.includes}`), 'tree-link'),
        button('Delete', () => edit(next => removeEventBranch(next, event.id), 'Include removed'), 'danger'));
      if (!sheet) line.classList.add('error');
      card.append(line);
      parent.append(card);
      return;
    }
    const card = make('div', undefined, 'event-card');
    if (event.functionId) {
      const fn = project.functions?.find(item => item.id === event.functionId);
      card.classList.add('event-function-rule');
      card.title = `Runs only when ${fn?.name || 'its function'} is called`;
    }
    card.dataset.eventId = event.id;
    // Dragging a rule moves it (with its sub-events) in execution order.
    card.dataset.dragRow = 'event'; card.dataset.dragId = event.id; card.dataset.dragKind = 'event';
    const modify = fn => edit(next => fn(next.events[index]));
    const context = scriptContext(event);
    const meta = make('details', undefined, 'event-meta');
    const summary = make('summary');
    summary.append(grip());
    summary.append(make('span', `${String(index + 1).padStart(2, '0')}  ${eventScope(event) === 'object' ? 'Object' : 'Game'}${event.once ? ' · Once' : ''}${event.enabled ? '' : ' · Disabled'}`));
    // Deleting a rule used to live only inside the collapsed details, which left a stray rule (an
    // accidental "start this timeline") looking permanent. The × is the same delete, one hover
    // away — pinned to the card's corner because the rule number's own cell is only as wide as the
    // grip, so a button in the flow would sit under the conditions block and never get the click.
    const remove = button('×', () => edit(next => removeEventBranch(next, event.id), 'Rule deleted'), 'event-delete');
    remove.title = 'Delete this rule and its sub-events';
    remove.setAttribute('aria-label', `Delete rule ${index + 1}`);
    meta.append(summary);
    field(meta, 'Rule name', input(event.name || event.id, 'text', value => modify(item => { item.name = value; })));
    field(meta, 'Sheet', select(unfiledSheetOptions(),
      event.sheetId || '', value => edit(next => {
        if (event.parentId) throw new Error('Move the parent event to change a sub-event sheet');
        const ids = eventBranch(next.events, event.id);
        for (const item of next.events.filter(item => ids.has(item.id))) {
          if (value) item.sheetId = value; else delete item.sheetId;
          delete item.groupId;
        }
      })));
    field(meta, 'Group', select(groupOptions(event.sheetId),
      event.groupId || '', value => edit(next => {
        if (event.parentId) throw new Error('Move the parent event to change its group');
        const ids = eventBranch(next.events, event.id);
        for (const item of next.events.filter(item => ids.has(item.id))) {
          if (value) item.groupId = value; else delete item.groupId;
        }
      })));
    field(meta, 'Comment', input(event.comment || '', 'text', value => modify(item => { item.comment = value; })));
    field(meta, 'Comment colour', input(event.commentColor || '#a0a6aa', 'color',
      value => modify(item => { item.commentColor = value; })));
    field(meta, 'Condition logic', select([['and', 'All conditions (AND)'], ['or', 'Any condition (OR)']], event.conditionMode || 'and',
      value => modify(item => { item.conditionMode = value; })));
    field(meta, 'For each', select([['', 'None'], ...INSTANCE_PICKABLE_TYPES], event.forEachType || '', value => edit(next =>
      setEventObjectContext(next, event.id, value ? { forEachType: value } : { ownerId: event.ownerId }))));
    field(meta, 'Owner', ownerPicker(meta, event.ownerId, value => edit(next =>
      setEventObjectContext(next, event.id, value === '$scene' ? { forEachType: event.forEachType } : { ownerId: value }))));
    if (event.ownerId) meta.classList.add('event-owner-object');
    meta.append(
      checkbox('Enabled', event.enabled, value => modify(item => { item.enabled = value; })),
      checkbox('Once', event.once, value => modify(item => { item.once = value; })));
    const controls = make('div', undefined, 'event-controls');
    const siblings = siblingRules(event);
    for (const [label, direction] of [['Up', -1], ['Down', 1]]) {
      const target = siblings[siblings.indexOf(event) + direction];
      const move = button(label, () => edit(next => moveEventBranch(next, event.id, direction)));
      move.disabled = !target;
      controls.append(move);
    }
    controls.append(button('Delete branch', () => edit(next => removeEventBranch(next, event.id)), 'danger'));
    controls.append(button('+ Sub-event', () => addScriptEvent(event)));
    controls.append(button('Collapse children', () => {
      if (collapsedEvents.has(event.id)) collapsedEvents.delete(event.id); else collapsedEvents.add(event.id);
      renderEvents();
    }));
    meta.append(controls);
    const conditions = make('div', undefined, 'event-conditions');
    conditions.dataset.dragList = `${event.id}:condition`;
    eventConditions(event).forEach((condition, conditionIndex) => {
      // The marks beside a row say what the row does while the game runs: a trigger fires on the
      // frame it becomes true, and a row that repeats is either per instance or on a timer.
      const repeating = event.forEachType ? `Repeats for each ${event.forEachType}`
        : condition.type === 'everySeconds' ? 'Repeats on a timer' : '';
      const row = commandRow(condition, conditionLabelsFor(), objectName, () => editCommand('condition', condition, value => modify(item => {
        if (conditionIndex === 0) item.condition = value; else item.conditions[conditionIndex - 1] = value;
      }), eventConditions(event).length > 1 ? () => modify(item => {
        if (conditionIndex === 0) item.condition = item.conditions.shift(); else item.conditions.splice(conditionIndex - 1, 1);
      }) : undefined), { inverted: condition.inverted, or: event.conditionMode === 'or' && conditionIndex > 0,
        trigger: TRIGGER_CONDITIONS.has(condition.type), loop: repeating });
      row.prepend(grip());
      row.dataset.dragRow = 'condition'; row.dataset.dragId = event.id;
      row.dataset.dragKind = 'condition'; row.dataset.dragIndex = String(conditionIndex);
      conditions.append(row);
    });
    conditions.append(button('+ Add condition', () => editCommand('condition', undefined, value => modify(item => {
      item.conditions ||= []; item.conditions.push(value);
    })), 'add-script-command'));
    const actions = make('div', undefined, 'event-actions');
    actions.dataset.dragList = `${event.id}:action`;
    event.actions.forEach((action, actionIndex) => {
      const row = commandRow(action, actionLabelsFor(), objectName, () => editCommand('action', action,
        value => modify(item => { item.actions[actionIndex] = value; }),
        () => modify(item => { item.actions.splice(actionIndex, 1); }), direction => modify(item => {
          const target = actionIndex + direction;
          if (target < 0 || target >= item.actions.length) throw new Error('No adjacent action');
          [item.actions[actionIndex], item.actions[target]] = [item.actions[target], item.actions[actionIndex]];
        })), { waypointName: (pathId, index) => pathPointName(project, pathId, index) });
      // A rule that starts an ACS script is a stand-in for game-language code, so it carries
      // the same warm mark the Scripts tab uses and opens the script's source from here.
      if (action.type === 'runScript' && action.script !== undefined && action.script !== '') {
        row.classList.add('engine-script');
        // The row itself is a button, so this is a span that acts like one: nesting a button in a
        // button is invalid, and the click must not also select the row.
        const open = make('span', 'Open script', 'engine-script-open');
        open.setAttribute('role', 'button');
        open.tabIndex = 0;
        open.title = 'Open the ACS source this rule starts';
        const jump = event => {
          event.stopPropagation();
          if (!scriptsPanel.openScript(action.script)) {
            status(`Script ${action.script} is not in this level's compiled module.`, true);
          }
        };
        open.addEventListener('click', jump);
        open.addEventListener('keydown', event => { if (event.key === 'Enter') jump(event); });
        row.append(open);
      }
      row.prepend(grip());
      row.dataset.dragRow = 'action'; row.dataset.dragId = event.id;
      row.dataset.dragKind = 'action'; row.dataset.dragIndex = String(actionIndex);
      actions.append(row);
    });
    actions.append(button('+ Add action', () => editCommand('action', undefined, value => modify(item => { item.actions.push(value); })), 'add-script-command'));
    function objectName(id) {
      return id === '$self' ? (event.forEachType ? `Each ${event.forEachType}` : project.map.entities.find(entity => entity.id === event.ownerId)?.name || 'This object')
        : id === '$world' ? 'World' : project.map.entities.find(entity => entity.id === id)?.name || id;
    }
    function editCommand(kind, command, submit, remove, move) {
      const version = editVersion;
      openCommandDialog({ kind, command, submit: value => {
        if (version !== editVersion) throw new Error('Project changed while this dialog was open. Cancel and reopen it.');
        submit(value);
      }, remove, move, labels: kind === 'condition' ? conditionLabelsFor() : actionLabelsFor(),
        defaults: type => (kind === 'condition' ? defaultCondition : defaultAction)(type, context),
        ...commandLists(context),
        clips: id => {
          const entity = project.map.entities.find(entity => id === '$self'
            ? event.forEachType ? entity.type === event.forEachType : entity.id === event.ownerId : entity.id === id);
          return project.assets?.find(asset => asset.id === entity?.modelAsset)?.animations || [];
        },
      });
    }
    card.append(meta, conditions, actions, remove);
    const depth = eventDepth(project.events, event);
    card.style.marginLeft = `${depth * 22}px`;
    card.classList.toggle('disabled', !event.enabled);
    let ancestor = event;
    while (ancestor.parentId) {
      if (collapsedEvents.has(ancestor.parentId)) card.hidden = true;
      ancestor = project.events.find(item => item.id === ancestor.parentId);
    }
    if (event.comment || event.name) {
      const comment = make('p', undefined, 'event-comment');
      // The manual's comments take a small BBCode subset; the formatter builds DOM rather than
      // assigning innerHTML, so a pasted tag is text and not markup.
      appendFormattedComment(comment, event.comment || event.name.replaceAll('_', ' '));
      if (event.commentColor) comment.style.color = event.commentColor;
      comment.dataset.eventId = event.id;
      comment.title = 'Click to edit this comment';
      comment.dataset.plain = commentText(event.comment || event.name || '');
      comment.hidden = card.hidden; comment.style.marginLeft = `${depth * 22 + 32}px`;
      comment.addEventListener('click', () => {
        // Start from the text that is on screen: a rule without a comment shows its
        // name, so editing it writes a real comment instead of an empty box.
        const field = editInline(comment, { value: event.comment || event.name?.replaceAll('_', ' ') || '', multiline: true,
          onCommit: text => edit(next => {
            const target = next.events.find(item => item.id === event.id);
            if (text) target.comment = text; else delete target.comment;
          }, 'Rule comment changed'),
          onCancel: () => renderEvents() });
        field.addEventListener('blur', () => { if (!field.isConnected) renderEvents(); }, { once: true });
      });
      parent.append(comment);
    }
    parent.append(card);
  });
  renderEventGroups(parent, currentSheet, matchesScope);
  // Bookmarks and the selection are editor state, applied once the rows they belong to exist.
  eventSheetKeys?.decorateBookmarks();
}
/**
 * The manual's "Add function": a named block of rules that runs only when a `callFunction` action
 * calls it, with parameters the body reads through `parameter("name")`.
 */
function openFunctionDialog(existing = null) {
  const dialog = make('dialog'); dialog.className = 'command-dialog';
  dialog.setAttribute('aria-label', existing ? 'Edit function' : 'Add function');
  dialog.append(make('h2', existing ? 'Edit function' : 'Add function'));
  // The name is what an expression calls, so it has to be one identifier.
  let name = existing?.name || 'MyFunction';
  let returnType = existing?.returnType || 'none';
  let asynchronous = Boolean(existing?.asynchronous);
  let parameters = (existing?.parameters || [{ name: 'amount', type: 'number', initial: 0 }]).map(parameter => ({ ...parameter }));
  const error = make('p', '', 'error'); error.setAttribute('role', 'alert');
  field(dialog, 'Name', input(name, 'text', value => { name = value; }));
  field(dialog, 'Description', input(existing?.description || '', 'text', value => { existing ? existing.description = value : null; }));
  field(dialog, 'Returns', select([['none', 'Nothing'], ['number', 'Number'], ['text', 'Text'], ['any', 'Any value']], returnType,
    value => { returnType = value; }));
  // An asynchronous function continues after a `wait` instead of finishing in the same frame, which
  // is what a cutscene step wants; it therefore returns nothing to its caller.
  field(dialog, 'Asynchronous', select([['no', 'No — finishes in the frame it is called'], ['yes', 'Yes — continues after a wait']],
    asynchronous ? 'yes' : 'no', value => { asynchronous = value === 'yes'; }));
  const rows = make('div', undefined, 'function-parameters');
  const renderRows = () => {
    rows.replaceChildren();
    parameters.forEach((parameter, index) => {
      const row = make('div', undefined, 'function-parameter');
      row.append(input(parameter.name, 'text', value => { parameter.name = value; }),
        select([['number', 'Number'], ['text', 'Text'], ['any', 'Any']], parameter.type || 'any',
          value => { parameter.type = value; }),
        input(String(parameter.initial ?? ''), 'text', value => { parameter.initial = parameter.type === 'number' ? Number(value) || 0 : value; }),
        button('Remove', () => { parameters.splice(index, 1); renderRows(); }));
      rows.append(row);
    });
    rows.append(button('+ Parameter', () => {
      if (parameters.length >= 8) { error.textContent = 'A function takes at most eight parameters'; return; }
      parameters.push({ name: `param${parameters.length + 1}`, type: 'number', initial: 0 });
      renderRows();
    }));
  };
  renderRows();
  dialog.append(make('p', 'Parameters: name, type, initial value.', 'muted'), rows, error);
  const actions = [button('Save', () => {
    try {
      edit(next => {
        next.functions ||= [];
        const copy = { id: existing?.id || newId('function'), name,
          returnType: asynchronous ? 'none' : returnType,
          ...(asynchronous ? { asynchronous: true } : {}),
          parameters: parameters.map(parameter => ({ ...parameter })),
          ...(existing?.description ? { description: existing.description } : {}) };
        if (existing) next.functions[next.functions.findIndex(item => item.id === existing.id)] = copy;
        else next.functions.push(copy);
      }, existing ? 'Function updated' : 'Function added');
      dialog.close();
    } catch (failure) { error.textContent = failure.message; }
  }), button('Cancel', () => dialog.close())];
  if (existing) actions.push(button('Delete function and its rules', () => {
    try {
      edit(next => {
        next.functions = next.functions.filter(item => item.id !== existing.id);
        next.events = next.events.filter(event => event.functionId !== existing.id);
      }, 'Function deleted');
      dialog.close();
    } catch (failure) { error.textContent = failure.message; }
  }, 'danger'));
  dialog.append(...actions);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog); dialog.showModal();
}

/**
 * The manual's "Add variable": project variables, editable from the sheet that reads them.
 *
 * A variable's *type* is its initial value's type — a rule that assigns a different type is refused
 * — so the editor offers one field per variable and derives the type from what is typed.
 */
function renderEventVariables() {
  const list = $('event-variables'); if (!list) return;
  list.replaceChildren();
  const entries = Object.entries(project.variables || {});
  if (!entries.length) list.append(make('p', 'No variables yet.', 'muted'));
  for (const [name, value] of entries) {
    const row = make('div', undefined, 'event-variable');
    const set = (next, message) => edit(project2 => { project2.variables[name] = next; }, message);
    row.append(make('span', `${name}: ${typeof value}`, 'event-variable-name'));
    if (typeof value === 'boolean') {
      row.append(checkbox('Value', value, checked => set(checked, `${name} set`)));
    } else {
      row.append(input(String(value), typeof value === 'number' ? 'number' : 'text', text => {
        const next = typeof value === 'number' ? Number(text) : text;
        if (typeof value === 'number' && !Number.isFinite(next)) { status('A number variable needs a number', true); return; }
        set(next, `${name} set`);
      }));
    }
    // A constant is readable and comparable everywhere and never assigned; the checkbox writes the
    // name into `project.constants`, which validation reads.
    row.append(checkbox('Constant', (project.constants || []).includes(name), constant => edit(next => {
      next.constants = [...(next.constants || [])].filter(entry => entry !== name);
      if (constant) next.constants.push(name);
    }, constant ? `${name} is a constant` : `${name} can change`)));
    row.append(button('Remove', () => edit(next => {
      if (next.events.some(event => [...eventConditions(event), ...event.actions].some(command =>
        command.variable === name || (isExpression(command.value) && command.value.expr.includes(`global("${name}")`)))))
        throw new Error(`${name} is still used by a rule; remove those references first`);
      delete next.variables[name];
      next.constants = (next.constants || []).filter(entry => entry !== name);
    }, `${name} removed`), 'danger'));
    list.append(row);
  }
  let draftName = '', draftValue = '0';
  const add = make('div', undefined, 'event-variable');
  add.append(input('', 'text', text => { draftName = text; }), input(draftValue, 'text', text => { draftValue = text; }),
    button('+ Variable', () => {
      try {
        const name = draftName.trim();
        if (!name) throw new Error('Give the variable a name');
        const numeric = Number(draftValue);
        const value = draftValue === 'true' ? true : draftValue === 'false' ? false : Number.isFinite(numeric) && String(numeric) === draftValue.trim() ? numeric : draftValue;
        edit(next => { if (Object.hasOwn(next.variables, name)) throw new Error(`${name} already exists`); next.variables[name] = value; }, `${name} added`);
      } catch (error) { status(error.message, true); }
    }));
  list.append(add);
}

/** The strip above the sheet: one row per declared function, with a way into its rules. */
function renderFunctions() {
  const list = $('function-list'); if (!list) return;
  list.replaceChildren();
  for (const fn of project.functions || []) {
    const row = make('div', undefined, 'script-function');
    const parameters = (fn.parameters || []).map(parameter => `${parameter.name}: ${parameter.type}`).join(', ');
    row.append(make('span', '↦  Function', 'event-include-label'),
      make('span', `${fn.name}(${parameters})${fn.asynchronous ? ' — asynchronous'
        : fn.returnType && fn.returnType !== 'none' ? ` → ${fn.returnType}` : ''}`, 'event-include-name'),
      button('+ Rule', () => addFunctionRule(fn)), button('Edit', () => openFunctionDialog(fn)));
    list.append(row);
  }
}

/** A rule inside a function block: ordinary rule storage, tagged with the function it belongs to. */
function addFunctionRule(fn) {
  const template = { id: newId('event'), name: `${fn.name} body`, functionId: fn.id, enabled: true, once: false };
  if (scriptScope.startsWith('$sheet:')) template.sheetId = scriptScope.slice(7);
  openCommandDialog({
    kind: 'condition', labels: conditionLabelsFor(), defaults: type => defaultCondition(type, scriptContext(template)),
    ...commandLists(scriptContext(template)), clips: () => [],
    submit: condition => edit(next => { next.events.push({ ...template, condition, conditions: [], actions: [] }); }, 'Function rule added'),
  });
}

/** The manual's "Include event sheet": run another sheet's rules at this point in this one. */
function openIncludeSheet() {
  const current = scriptScope.startsWith('$sheet:') ? scriptScope.slice(7) : project.eventSheets?.[0]?.id;
  if (!current) { status('Open an event sheet first', true); return; }
  const choices = (project.eventSheets || []).filter(sheet => sheet.id !== current);
  if (!choices.length) { status('There is no other sheet to include yet', true); return; }
  const dialog = make('dialog'); dialog.className = 'command-dialog';
  dialog.setAttribute('aria-label', 'Include event sheet');
  dialog.append(make('h2', 'Include event sheet'));
  let chosen = choices[0].id;
  field(dialog, 'Sheet', select(choices.map(sheet => [sheet.id, `${sheet.name}${sheet.section ? ` (${sheet.section})` : ''}`]),
    chosen, value => { chosen = value; }));
  dialog.append(make('p', `${project.eventSheets.find(sheet => sheet.id === current)?.name || 'This sheet'} will run the chosen sheet's rules where the include row sits. The included sheet no longer runs in its own place, so its rules run once.`, 'muted'));
  dialog.append(button('Insert', () => {
    try {
      edit(next => {
        // The row lands at the end of this sheet's rules, which is where a mapper adds one.
        const at = next.events.findLastIndex(event => event.sheetId === current);
        next.events.splice(at + 1, 0, { id: newId('event'), name: 'Include', sheetId: current, enabled: true, once: false,
          includes: chosen, condition: { type: 'always' }, conditions: [], actions: [] });
      }, 'Sheet included');
      dialog.close();
    } catch (error) { status(error.message, true); }
  }), button('Cancel', () => dialog.close()));
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog); dialog.showModal();
}

/** `X` (and the manual's Else): a rule that runs when the rule above it did not. */
function addElseEvent(afterId) {
  edit(next => {
    const after = next.events.find(item => item.id === afterId);
    if (!after) throw new Error('Select a rule first');
    const event = { id: newId('event'), name: 'Else', enabled: true, once: false,
      condition: { type: 'elseEvent' }, conditions: [], actions: [] };
    for (const key of ['sheetId', 'groupId', 'ownerId', 'forEachType', 'parentId']) if (after[key] !== undefined) event[key] = after[key];
    const branch = eventBranch(next.events, afterId);
    next.events.splice(next.events.findLastIndex(item => branch.has(item.id)) + 1, 0, event);
  }, 'Else rule added');
}

/** `I`: invert one condition of a rule, the way the manual's red invert icon does. */
function invertConditionAt(eventId, index) {
  edit(next => {
    const event = next.events.find(item => item.id === eventId);
    if (!event) throw new Error('Select a rule first');
    const condition = index === 0 ? event.condition : event.conditions?.[index - 1];
    if (!condition) throw new Error('Select a condition first');
    condition.inverted = !condition.inverted;
  }, 'Condition inverted');
}

function addScriptEvent(parentEvent) {
  const template = { id: newId('event'), enabled: true, once: false, actions: [] };
  if (parentEvent) {
    for (const key of ['sheetId', 'groupId', 'ownerId', 'forEachType']) if (parentEvent[key] !== undefined) template[key] = parentEvent[key];
    template.parentId = parentEvent.id;
  } else if (scriptScope.startsWith('$sheet:')) template.sheetId = scriptScope.slice(7);
  else if (!['$all', '$scene'].includes(scriptScope)) template.ownerId = scriptScope;
  const context = scriptContext(template), version = editVersion;
  openCommandDialog({
    kind: 'condition', labels: conditionLabelsFor(), defaults: type => defaultCondition(type, context),
    ...commandLists(context), clips: () => [],
    submit: condition => {
      if (version !== editVersion) throw new Error('Project changed. Cancel and reopen the dialog.');
      edit(next => {
        const event = { ...template, condition };
        if (parentEvent) {
          const ids = eventBranch(next.events, parentEvent.id);
          next.events.splice(next.events.findLastIndex(item => ids.has(item.id)) + 1, 0, event);
          collapsedEvents.delete(parentEvent.id);
        } else next.events.push(event);
      }, parentEvent ? 'Sub-event added' : 'Event added');
    },
  });
}
function renderEventGroups(parent, currentSheet, matchesScope) {
  const nodes = [...parent.children], seen = new Set();
  parent.replaceChildren();
  let activeId, content = parent;
  function header(group) {
    seen.add(group.id);
    const section = make('section', undefined, 'script-group');
    const bar = make('div', undefined, 'script-group-heading'), body = make('div', undefined, 'script-group-body');
    const toggle = button(`${collapsedGroups.has(group.id) ? '+' : '-'}  ${group.name}`, () => {
      if (collapsedGroups.has(group.id)) collapsedGroups.delete(group.id); else collapsedGroups.add(group.id);
      renderEvents();
    });
    toggle.setAttribute('aria-expanded', String(!collapsedGroups.has(group.id)));
    body.hidden = collapsedGroups.has(group.id);
    bar.append(toggle, checkbox('Active', group.enabled, value => edit(next => {
      next.eventGroups.find(item => item.id === group.id).enabled = value;
    })), button('Edit group', () => editEventGroup(group)));
    // The manual's group colours: a background and a text colour, chosen per group.
    if (group.color) bar.style.background = group.color;
    if (group.textColor) bar.style.color = group.textColor;
    section.classList.toggle('disabled', !group.enabled);
    section.append(bar);
    if (group.description) {
      const description = make('p', undefined, 'event-comment');
      appendFormattedComment(description, group.description);
      section.append(description);
    }
    section.append(body); parent.append(section);
    return body;
  }
  for (const node of nodes) {
    const eventId = node.dataset.eventId || node.nextElementSibling?.dataset.eventId;
    const event = project.events.find(event => event.id === eventId);
    if (event?.groupId !== activeId) {
      activeId = event?.groupId;
      content = activeId ? header(project.eventGroups.find(group => group.id === activeId)) : parent;
    }
    content.append(node);
  }
  for (const group of project.eventGroups || []) {
    if (seen.has(group.id)) continue;
    if (currentSheet ? group.sheetId === currentSheet.id : scriptScope === '$all' ||
      project.events.some(event => event.groupId === group.id && matchesScope(event))) header(group);
  }
}
function editEventGroup(group) {
  const dialog = make('dialog'); dialog.className = 'command-dialog'; dialog.setAttribute('aria-label', 'Edit event group');
  let name = group.name, description = group.description || '';
  let color = group.color || '#626262', textColor = group.textColor || '#dfe3e6';
  dialog.append(make('h2', 'Edit event group'));
  field(dialog, 'Name', input(name, 'text', value => { name = value; }));
  field(dialog, 'Description', input(description, 'text', value => { description = value; }));
  field(dialog, 'Background', input(color, 'color', value => { color = value; }));
  field(dialog, 'Text colour', input(textColor, 'color', value => { textColor = value; }));
  const error = make('p', '', 'error'); error.setAttribute('role', 'alert');
  const apply = fn => {
    try { fn(); dialog.close(); } catch (failure) { error.textContent = failure.message; }
  };
  dialog.append(error, button('Done', () => apply(() => edit(next => {
    Object.assign(next.eventGroups.find(item => item.id === group.id), { name, description, color, textColor });
  }))), button('Cancel', () => dialog.close()), button('Delete group, keep events', () => apply(() => edit(next => {
    if (next.events.some(event => [...eventConditions(event), ...event.actions].some(command => command.groupId === group.id))) {
      throw new Error('Group is referenced by event commands. Remove those references first.');
    }
    next.eventGroups = next.eventGroups.filter(item => item.id !== group.id);
    for (const event of next.events) if (event.groupId === group.id) delete event.groupId;
  })), 'danger'));
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog); dialog.showModal();
}
// Rebuilding a panel is the expensive part of an edit (hundreds of nodes, asset
// pickers with thousands of options), so panels rebuild only when the data they
// show actually changed.
const panelSignatures = new Map();
function panelUnchanged(name, signature, element) {
  if (panelSignatures.get(name) === signature && element.childElementCount) return true;
  panelSignatures.set(name, signature);
  return false;
}
// Comparing a signature against the last render is how the editor avoids rebuilding
// thousands of DOM nodes for an unrelated edit. Serializing the whole project to do it
// (the events list alone is hundreds of kilobytes in an imported game) cost more than
// the render it was guarding, so signatures use object identity instead: every edit
// clones the project, so a new array or object *is* a change.
const identityIds = new WeakMap();
let identityIdCounter = 0;
function identityId(value) {
  if (value === null || typeof value !== 'object') return String(value);
  let id = identityIds.get(value);
  if (id === undefined) identityIds.set(value, id = ++identityIdCounter);
  return id;
}
let assetSignatureCache = { assets: null, length: -1, signature: '' };
function assetListSignature() {
  const assets = project.assets || [];
  if (assetSignatureCache.assets === assets && assetSignatureCache.length === assets.length) return assetSignatureCache.signature;
  // The payload length belongs in here because a tile draws the payload: importing a sound over an
  // existing name, and undoing that, keep the id, kind and name and change only the bytes, so a
  // signature made of names left the panel showing the old audio after an undo. `.length` is free
  // on a string, so this stays cheap enough for the signature's whole point — not rebuilding 2219
  // tiles on every drag.
  const signature = assets.map(asset => `${asset.id}:${asset.kind}:${asset.name}:${asset.format || ''}` +
    `:${asset.meshes || 0}:${asset.animations?.length || 0}:${asset.generated ? 1 : 0}:${(asset.src || '').length}`).join('|');
  assetSignatureCache = { assets, length: assets.length, signature };
  return signature;
}
/**
 * Writes the flashlight's setting and, with it, the scriptlet's own rules.
 *
 * The beam is drawn by the engine but described by the sheet, so the two have to agree: a key or a
 * colour changed here that the `flashlightSet`/`flashlightToggle` rules never heard would leave the
 * sheet doing something other than what the panel says.
 */
function editFlashlight(next, patch, { key = null } = {}) {
  setFlashlight(next, { enabled: true, ...(key ? { key } : {}), light: patch });
  const sheet = (next.eventSheets || []).find(item => item.scriptletId === 'flashlight');
  if (!sheet) return;
  const config = flashlightConfig(next);
  for (const event of next.events || []) {
    if (event.sheetId !== sheet.id) continue;
    if (key && event.condition?.type === 'keyPressed') event.condition = { ...event.condition, key };
    for (const action of event.actions || []) {
      if (action.type !== 'flashlightSet') continue;
      Object.assign(action, { color: config.light.color, intensity: config.light.intensity,
        radius: config.light.radius, cone: config.light.cone, shadows: config.light.shadows ? 'yes' : 'no' });
    }
  }
}

function renderEnvironment() {
  const parent = $('environment-form');
  // `dictionaries` is in the signature for the same reason `arrays` is: a key added or removed here
  // has to redraw this panel, and nothing else on the tab changes when it does.
  if (panelUnchanged('environment', JSON.stringify([project.environment, project.flashlight, project.worldLayers, project.variables,
    project.arrays, project.dictionaries, project.shaders, assetListSignature()]), parent)) return;
  parent.replaceChildren();
  // ---- Lighting and global illumination.
  const lighting = normalizeLighting(project.environment.lighting);
  const setLighting = (path, value) => edit(next => {
    const current = normalizeLighting(next.environment.lighting);
    const assign = (target, keys, at = 0) => {
      if (at === keys.length - 1) { target[keys[at]] = value; return; }
      target[keys[at]] ||= {};
      assign(target[keys[at]], keys, at + 1);
    };
    next.environment.lighting = current;
    assign(next.environment.lighting, path.split('.'));
  }, 'Lighting updated');
  // How the level is looked at while it plays: the manual's 2D layouts are the same map seen
  // through an orthogonal camera that follows the player.
  parent.append(make('h2', 'Level view'));
  field(parent, 'Play in', select(LEVEL_VIEWS.map(mode => [mode, LEVEL_VIEW_LABELS[mode]]), levelView(project).mode,
    value => edit(next => applyLevelView(next, value, { size: levelView(next).size }), `Level view: ${LEVEL_VIEW_LABELS[value]}`)));
  if (levelView(project).mode !== 'firstPerson') field(parent, 'Orthographic size', input(String(levelView(project).size), 'number', value => {
    const size = Number(value);
    if (!Number.isFinite(size) || size < LEVEL_VIEW_SIZE.min || size > LEVEL_VIEW_SIZE.max) throw new Error(`Orthographic size must be ${LEVEL_VIEW_SIZE.min}-${LEVEL_VIEW_SIZE.max}`);
    edit(next => applyLevelView(next, levelView(next).mode, { size }), 'Orthographic size updated');
  }));
  parent.append(make('p', 'Top-down and side-on place an orthogonal camera that follows the player and switches to it when the level starts. The camera is an ordinary camera object: move it, resize it or switch away from it with the camera actions.', 'muted'),
    make('h2', 'Global illumination'),
    make('p', 'Doom lights each sector with one number, so every surface in a room is equally bright. These settings add what that model cannot express: a sky/ground fill, a bounce of each room\'s own light, and a sun with a real shadow. All of it is off until you turn it on, and the palette stays exact while it is off.', 'muted'),
    // A hand-drawn room has no sectors, so nothing in it has a light level until this one exists;
    // and the editing view stays flat on purpose, which is worth saying here rather than leaving a
    // mapper to wonder why a lamp seems to do nothing while they draw.
    make('p', 'A hand-drawn brush belongs to no sector, so Brush light is the level its surfaces start from: 1 draws each texture exactly as bright as it has always been, and a lower value builds a dark room for a lamp or a flashlight to light. The 3D view draws brushes flat while you edit them; press Play level to see them lit.', 'muted'));
  field(parent, 'Mode', select(LIGHTING_MODES.map(value => [value, value === 'none' ? 'Sector light only'
    : value === 'ambient' ? 'Ambient + sky fill' : 'Ambient + sky fill + bounce']),
  lighting.mode, value => setLighting('mode', value)));
  field(parent, 'Ambient colour', input(lighting.ambient.color, 'color', value => setLighting('ambient.color', value)));
  field(parent, `Ambient intensity (0-${LIGHTING_LIMITS.intensity[1]})`, input(lighting.ambient.intensity, 'number',
    value => setLighting('ambient.intensity', Math.min(LIGHTING_LIMITS.intensity[1], Math.max(0, Number(value) || 0)))));
  field(parent, 'Sky colour (up-facing)', input(lighting.sky.color, 'color', value => setLighting('sky.color', value)));
  field(parent, 'Ground colour (down-facing)', input(lighting.sky.ground, 'color', value => setLighting('sky.ground', value)));
  field(parent, `Sky fill intensity (0-${LIGHTING_LIMITS.intensity[1]})`, input(lighting.sky.intensity, 'number',
    value => setLighting('sky.intensity', Math.min(LIGHTING_LIMITS.intensity[1], Math.max(0, Number(value) || 0)))));
  field(parent, `Indirect bounce (0-${LIGHTING_LIMITS.indirect[1]})`, input(lighting.indirect, 'number',
    value => setLighting('indirect', Math.min(LIGHTING_LIMITS.indirect[1], Math.max(0, Number(value) || 0)))));
  field(parent, `Exposure (${LIGHTING_LIMITS.exposure[0]}-${LIGHTING_LIMITS.exposure[1]})`, input(lighting.exposure, 'number',
    value => setLighting('exposure', Math.min(LIGHTING_LIMITS.exposure[1], Math.max(LIGHTING_LIMITS.exposure[0], Number(value) || 1)))));
  // A brush has no sector light to start from, so this is the level its faces are drawn at before
  // lamps and the sun are added. One draws the texture exactly as bright as it has always been.
  field(parent, `Brush light (${LIGHTING_LIMITS.brush[0]}-${LIGHTING_LIMITS.brush[1]})`, input(lighting.brush, 'number',
    value => setLighting('brush', Math.min(LIGHTING_LIMITS.brush[1], Math.max(LIGHTING_LIMITS.brush[0], Number(value) || 0)))));

  parent.append(make('h2', 'Sun'));
  parent.append(checkbox('Sun light (one directional light, separate from the sky picture)', lighting.sun.enabled,
    value => setLighting('sun.enabled', value)));
  field(parent, 'Azimuth (0-360, same as the sky sun)', input(lighting.sun.azimuth, 'number',
    value => setLighting('sun.azimuth', Number(value) || 0)));
  field(parent, 'Elevation (-90 to 90)', input(lighting.sun.elevation, 'number',
    value => setLighting('sun.elevation', Math.min(90, Math.max(-90, Number(value) || 0)))));
  field(parent, 'Colour', input(lighting.sun.color, 'color', value => setLighting('sun.color', value)));
  field(parent, `Intensity (0-${LIGHTING_LIMITS.intensity[1]})`, input(lighting.sun.intensity, 'number',
    value => setLighting('sun.intensity', Math.min(LIGHTING_LIMITS.intensity[1], Math.max(0, Number(value) || 0)))));
  parent.append(checkbox('Cast shadows (models and PBR surfaces)', Boolean(lighting.sun.shadows),
    value => setLighting('sun.shadows', value)));
  const skySun = project.environment.skybox?.sun;
  parent.append(button('Match the sky picture\'s sun', () => edit(next => {
    const lit = normalizeLighting(next.environment.lighting);
    const picture = next.environment.skybox?.sun || {};
    lit.sun.enabled = true;
    lit.sun.azimuth = Number(picture.azimuth) || lit.sun.azimuth;
    lit.sun.elevation = Number(picture.elevation) || lit.sun.elevation;
    if (picture.color) lit.sun.color = picture.color;
    next.environment.lighting = lit;
  }, 'Sun aligned with the sky picture')));
  parent.append(make('p', `Now: ${lightingSummary(lighting)}`, 'muted'));

  // ---- The player's flashlight. It is the game's own light, not a lamp placed in a level, so it is
  // edited here: the same setting the Flashlight scriptlet installs, in the panel that already owns
  // the level's lighting.
  const torch = flashlightConfig(project);
  parent.append(make('h2', 'Player flashlight'),
    make('p', 'A light the player carries on F. It belongs to the game rather than to this map, so it is still in their hand after a level change, and it is the light a dark brush room is meant to be lit by. It costs the renderer nothing while it is off.', 'muted'),
    checkbox('Give the player a flashlight', Boolean(torch), value => edit(next => {
      if (value) setFlashlight(next, { enabled: true });
      else clearFlashlight(next);
    }, value ? 'Flashlight enabled' : 'Flashlight removed')));
  if (torch) {
    const setTorch = (patch, message) => edit(next => editFlashlight(next, patch), message);
    field(parent, 'Toggle key', select(INPUT_KEYS.map(key => [key, key]), torch.key,
      value => edit(next => editFlashlight(next, {}, { key: value }), 'Flashlight key updated')));
    field(parent, 'Beam colour', input(torch.light.color, 'color', value => setTorch({ color: value }, 'Flashlight colour updated')));
    field(parent, 'Beam intensity (0-10)', input(torch.light.intensity, 'number',
      value => setTorch({ intensity: Math.min(10, Math.max(0, value)) }, 'Flashlight intensity updated')));
    field(parent, 'Beam reach (units)', input(torch.light.radius, 'number',
      value => setTorch({ radius: Math.min(8192, Math.max(1, value)) }, 'Flashlight reach updated')));
    field(parent, 'Cone (degrees: 180 is a bulb)', input(torch.light.cone, 'number',
      value => setTorch({ cone: Math.min(180, Math.max(1, value)) }, 'Flashlight cone updated')));
    parent.append(checkbox('The beam casts shadows', torch.light.shadows,
      value => setTorch({ shadows: value }, value ? 'Flashlight casts shadows' : 'Flashlight stops casting shadows')));
  }

  parent.append(make('h2', 'Renderer and GLSL effects'), make('p',
    'WebGPU is preferred when available; WebGL2 is the explicit fallback. Browsers do not expose native Vulkan. The preview reports its actual API. GLSL effects run on both backends using the portable effect function below.', 'muted'));
  field(parent, 'World shader', select([['', 'No effect'], ...(project.shaders || []).filter(shader => shader.language === 'glsl').map(shader => [shader.id, shader.name])],
    project.environment.shaderId || '', value => edit(next => {
      if (value) next.environment.shaderId = value; else delete next.environment.shaderId;
    })));
  for (const shader of project.shaders || []) {
    if (shader.language === 'reference-water') {
      const details = make('details');
      details.append(make('summary', `${shader.name} / native water`),
        make('p', 'Native multipass water is applied to brush surfaces, not edited as GLSL. Its dials — screen-space reflections and the waves the world raises — are in “Water look…”.', 'muted'),
        button('Delete shader', () => edit(next => { next.shaders = next.shaders.filter(item => item.id !== shader.id); })));
      parent.append(details);
      continue;
    }
    const details = make('details'); details.append(make('summary', `${shader.name} / GLSL`));
    field(details, 'Name', input(shader.name, 'text', value => edit(next => { next.shaders.find(item => item.id === shader.id).name = value; })));
    const source = make('textarea'); source.rows = 10; source.value = shader.source;
    source.setAttribute('aria-label', `${shader.name} GLSL source`);
    field(details, 'GLSL effect source', source);
    details.append(button('Apply GLSL source', () => edit(next => { next.shaders.find(item => item.id === shader.id).source = source.value; })));
    for (const [name, value] of Object.entries(shader.uniforms || {})) {
      field(details, `Uniform ${name}`, input(value, 'number', value => edit(next => {
        next.shaders.find(item => item.id === shader.id).uniforms[name] = value;
      })));
    }
    const uniformName = input('', 'text', () => {}, 'New shader uniform name');
    details.append(uniformName, button('Add numeric uniform', () => edit(next => {
      const item = next.shaders.find(item => item.id === shader.id); item.uniforms ||= {};
      if (Object.hasOwn(item.uniforms, uniformName.value)) throw new Error('That uniform already exists');
      Object.defineProperty(item.uniforms, uniformName.value, { value: 1, enumerable: true, writable: true, configurable: true });
    })), button('Delete shader', () => edit(next => { next.shaders = next.shaders.filter(item => item.id !== shader.id); })));
    parent.append(details);
  }
  parent.append(button('Add GLSL effect', () => edit(next => {
    next.shaders ||= [];
    const id = newId('shader');
    next.shaders.push({ id, name: 'World effect', language: 'glsl', source: effectStarter(), uniforms: { strength: 1 } });
    next.environment.shaderId ||= id;
  })));
  // A shader from the web is somebody else's work, so it is the *mapper* who brings it in: the
  // editor reads the file they downloaded and stores it in their own project. Nothing here ships
  // with the engine, which is the difference between a tool that accepts shaders and a tool that
  // redistributes them.
  const shadertoyFile = make('input');
  shadertoyFile.type = 'file';
  shadertoyFile.accept = '.json,.txt,application/json,text/plain';
  shadertoyFile.id = 'shadertoy-file';
  shadertoyFile.addEventListener('change', guard(async () => {
    const file = shadertoyFile.files?.[0];
    if (!file) return;
    try {
      const shader = readShadertoyJson(await file.text(), file.name);
      edit(next => {
        next.shaders ||= [];
        const used = new Set((next.shaders || []).map(item => item.id));
        let id = `shader_${shader.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'shadertoy'}`;
        let suffix = 1;
        while (used.has(id)) id = `${id}_${suffix++}`;
        next.shaders.push({ id, name: shader.name, language: 'glsl', source: shader.source, uniforms: {} });
      }, `Shader ${shader.name} imported`);
    } catch (error) { status(`That file is not a shader: ${error.message}`, true); }
    shadertoyFile.value = '';
  }));
  field(parent, 'Import a shadertoy.py download (.json)', shadertoyFile);
  parent.append(make('p', 'A Shadertoy shader is its author\'s work, so the engine ships none of them: download one with your own tool, import it here, and it lives in your project. It can then be assigned to a world, an object, or any brush — a water body included.', 'muted'));
  parent.append(button('Add a Shadertoy effect', () => edit(next => {
    next.shaders ||= [];
    const id = newId('shader');
    next.shaders.push({ id, name: 'Shadertoy effect', language: 'glsl', source: shadertoyStarter(), uniforms: {} });
    next.environment.shaderId ||= id;
  })));
  // A Shadertoy link is read by this server, because the studio's content policy only
  // lets the page talk to it; the bot challenge is reported rather than hidden.
  const shadertoyLink = input('', 'text', () => {}, 'https://www.shadertoy.com/view/XXXXXXXX');
  shadertoyLink.setAttribute('aria-label', 'Shadertoy link');
  field(parent, 'Import a Shadertoy link', shadertoyLink);
  parent.append(button('Import from Shadertoy', guard(async () => {
    const link = shadertoyLink.value.trim();
    if (!link) throw new Error('Paste a Shadertoy link first');
    const result = await api(`/api/shadertoy?link=${encodeURIComponent(link)}`);
    edit(next => {
      next.shaders ||= [];
      const id = newId('shader');
      next.shaders.push({ id, name: result.name?.trim() || `Shadertoy ${result.id}`, language: 'glsl', source: result.code, uniforms: {} });
      next.environment.shaderId ||= id;
    }, `Imported ${result.name || result.id} from Shadertoy`);
  })));
  parent.append(make('p', 'Effect signature: vec4 effect(vec4 color, vec2 uv, float time). Shadertoy shaders can be pasted as they are: mainImage, iTime, iResolution, iMouse, if/else, bounded for loops and helper functions all compile, and iChannel0 is what the renderer drew behind the object, so an effect can refract the level instead of only being transparent. Uniform names are numeric parameters declared by the engine, not source declarations. This portable GLSL subset is not an unrestricted vertex/fragment pipeline.', 'muted'));
  for (const key of ['sky', 'floor']) field(parent, key === 'sky' ? 'Sky color' : 'Floor color',
    input(project.environment[key], 'color', value => edit(next => { next.environment[key] = value; })));
  imageAssetField(parent, 'Sky panorama', project.environment.skyAsset, value => edit(next => {
    next.environment.skyAsset = value;
    const asset = next.assets.find(item => item.id === value);
    if (asset && ['exr', 'hdr'].includes(String(asset.format || skyImageFormat(asset)).toLowerCase())) next.environment.skyMode = 'panorama';
    delete next.environment.skybox;
  }), ['sky']);
  field(parent, 'Sky projection', select([['doom', 'Doom sky (90-degree horizontal repeat)'], ['panorama', '360-degree panorama']],
    project.environment.skyMode || 'panorama', value => edit(next => { next.environment.skyMode = value; })));
  imageAssetField(parent, 'Weapon overlay', project.environment.weaponAsset, value => edit(next => { next.environment.weaponAsset = value; }), ['weapon']);
  if (project.environment.weaponAssets) for (const weapon of WEAPONS) {
    imageAssetField(parent, `${weapon} overlay`, project.environment.weaponAssets[weapon], value => edit(next => {
      next.environment.weaponAssets[weapon] = value;
    }), ['weapon']);
  }
  const cube = make('details');
  cube.append(make('summary', 'Six-face skybox'));
  const faces = {}, grid = make('div', undefined, 'skybox-grid');
  for (const face of ['px', 'nx', 'py', 'ny', 'pz', 'nz']) {
    faces[face] = assetSelect(project.environment.skybox?.[face], () => {}, ['sky']);
    field(grid, face, imageRow(faces[face]));
  }
  cube.append(grid, button('Apply six-face skybox', () => edit(next => {
    const skybox = Object.fromEntries(Object.entries(faces).map(([face, element]) => [face, element.value || null]));
    if (Object.values(skybox).some(value => !value)) throw new Error('Choose an image for all six skybox faces');
    next.environment.skybox = skybox;
  })), button('Use panorama / solid sky instead', () => edit(next => { delete next.environment.skybox; })));
  parent.append(cube, make('p', 'Sky is visible through sky-enabled ceilings and outside geometry. Sector lights multiply materials; point lights add colored illumination (maximum 16), and a cone can cast shadows from its own depth map. Weapon images are visual overlays; separate hitscan event actions implement prototype firing and damage.', 'muted'));
  parent.append(make('h2', 'Global variables'));
  renderVariables(parent, project.variables, variables => edit(next => { next.variables = variables; }));
  parent.append(make('h2', 'Arrays'));
  renderArrays(parent);
  parent.append(make('h2', 'Dictionaries'));
  renderDictionaries(parent);
}

/**
 * The dictionaries section of the Environment tab: one row per dictionary, its keys under it.
 *
 * A dictionary is what a project keeps when an array's numeric grid is the wrong shape — story
 * flags, per-door state, anything addressed by name. Keys are added and removed here, values are
 * typed into the box the way an array cell is, and every edit is a normal project edit, so undo,
 * autosave and validation cover it.
 */
function renderDictionaries(parent) {
  const dictionaries = project.dictionaries || {};
  const names = Object.keys(dictionaries);
  if (!names.length) parent.append(make('p', 'No dictionaries yet. A dictionary is a set of named values a rule reads with dictionary("name", "key") and writes with the Dictionary actions.', 'muted'));
  for (const name of names) {
    const entries = dictionaries[name].entries || {};
    const keys = Object.keys(entries);
    const box = make('details', undefined, 'dictionary-box');
    const summary = make('summary', `${name} — ${keys.length} ${keys.length === 1 ? 'key' : 'keys'}`);
    box.append(summary);
    const editDictionary = (change, message) => edit(next => { change(next.dictionaries[name]); },
      message || `Dictionary ${name} updated`);
    const toolbar = make('div', undefined, 'dictionary-toolbar');
    toolbar.append(button('Delete dictionary', async () => {
      // A rule that still names it would be a project that no longer validates, so the delete is
      // refused while anything reads it — the same contract deleting a referenced array has.
      const references = dictionaryReferences(project, name);
      if (references) throw new Error(`${references} rule(s) still use "${name}"; change them first`);
      if (!await askConfirm(`Delete the dictionary "${name}" and its ${keys.length} keys? Undo restores it.`)) return;
      edit(next => { removeDictionary(next, name); }, `Dictionary ${name} deleted`);
    }));
    box.append(toolbar);
    const rows = make('div', undefined, 'dictionary-rows');
    for (const key of keys) {
      const row = make('div', undefined, 'dictionary-row');
      const value = entries[key];
      row.append(
        make('span', key, 'dictionary-key'),
        input(value, typeof value === 'number' ? 'number' : 'text', next => {
          if (typeof value === 'number' && !Number.isFinite(next)) throw new Error('A number value needs a number');
          editDictionary(dictionary => { dictionary.entries[key] = next; }, `Dictionary ${name} key ${key} set`);
        }, `${name} ${key}`),
        button('×', () => editDictionary(dictionary => { delete dictionary.entries[key]; }, `Dictionary ${name} key ${key} removed`)));
      rows.append(row);
    }
    box.append(rows);
    const keyInput = input('', 'text', () => {}, `New key in ${name}`);
    keyInput.placeholder = 'Key';
    const typeSelect = select(['number', 'string'], 'number', () => {}, `New ${name} value type`);
    box.append(make('div', undefined, 'variable-row'), (() => {
      const row = make('div', undefined, 'variable-row');
      row.append(keyInput, typeSelect, button('+ Key', () => {
        const key = keyInput.value.trim();
        if (!isDictionaryKey(key)) throw new Error('Keys are 1-80 characters, without leading or trailing spaces');
        if (Object.hasOwn(entries, key)) throw new Error(`"${key}" is already a key here`);
        if (keys.length >= MAX_DICTIONARY_KEYS) throw new Error(`A dictionary holds at most ${MAX_DICTIONARY_KEYS} keys`);
        editDictionary(dictionary => { dictionary.entries[key] = typeSelect.value === 'number' ? 0 : ''; }, `Dictionary ${name} key ${key} added`);
      }));
      return row;
    })());
    box.append(make('p', `Read a value with =dictionary("${name}", "key"); ask with dictionaryhaskey, count with dictionarykeycount, or list a key with dictionarykeyat. A missing key reads "".`, 'muted'));
    parent.append(box);
    if (names[0] === name) summary.open = names.length === 1;
  }

  const row = make('div', undefined, 'variable-row');
  const nameInput = input('', 'text', () => {}, 'New dictionary name');
  nameInput.placeholder = 'Dictionary name';
  row.append(nameInput, button('+ Dictionary', () => {
    if (Object.keys(project.dictionaries || {}).length >= MAX_DICTIONARIES) throw new Error(`A project holds at most ${MAX_DICTIONARIES} dictionaries`);
    const name = nameInput.value.trim();
    if (!isDictionaryName(name)) throw new Error('Dictionary names are letters, digits, - and _');
    if (Object.hasOwn(project.dictionaries || {}, name)) throw new Error('That dictionary already exists');
    edit(next => { createDictionary(next, name); }, `Dictionary ${name} created`);
  }));
  parent.append(row, make('p', 'Dictionaries reset on Play. Each key holds a number or text, so one dictionary can count in one key and name something in the next. Deleting one that a rule still reads is refused.', 'muted'));
}

/**
 * A second, read-only view of another sheet, beside the one being edited.
 *
 * The manual lets a sheet be open twice; this engine's sheet is one rendered list, so the second
 * view is the *shape* of another sheet rather than a second editor: its rules in order with the
 * number of conditions and actions each carries, and a click that switches the main view to that
 * sheet and selects the rule. It costs one pass over the project's rules, and nothing about the
 * editor's selection or editing model changes.
 */
const SECOND_SHEET_KEY = 'opendle.events.second-sheet';
function renderSecondSheetView() {
  const box = $('second-sheet-view'), select = $('second-sheet-scope'), list = $('second-sheet-list');
  if (!box || !select || !list) return;
  const scopes = [['$scene', 'Scene events'], ...sheetOptions(), ...entityOptions()];
  const stored = localStorage.getItem(SECOND_SHEET_KEY) || '';
  // The scope that is being edited is not a useful second view, so it is named but not offered.
  const options = scopes.filter(([id]) => id !== scriptScope && id !== '$all');
  const chosen = options.some(([id]) => id === stored) ? stored : options[0]?.[0] || '';
  select.replaceChildren(...options.map(([id, name]) => {
    const option = make('option', name); option.value = id; return option;
  }));
  select.value = chosen;
  select.onchange = () => {
    localStorage.setItem(SECOND_SHEET_KEY, select.value);
    renderSecondSheetView();
  };
  if (!chosen) {
    list.replaceChildren(make('p', 'There is no second sheet to show yet.', 'second-sheet-empty'));
    return;
  }
  const scopeSheet = chosen.startsWith('$sheet:') ? project.eventSheets?.find(sheet => sheet.id === chosen.slice('$sheet:'.length)) : null;
  const matches = event => scopeSheet ? event.sheetId === scopeSheet.id
    : chosen === '$scene' ? event.ownerId === undefined && !event.forEachType && !event.sheetId
      : event.ownerId === chosen;
  const rules = (project.events || []).filter(matches);
  list.replaceChildren();
  if (!rules.length) {
    list.append(make('p', 'That sheet has no rules yet.', 'second-sheet-empty'));
    return;
  }
  rules.forEach((rule, index) => {
    const row = make('div', undefined, 'second-sheet-row');
    const jump = button(`${String(index + 1).padStart(2, '0')}  ${rule.name || rule.id}`, () => {
      // Opening the rule's sheet in the main view would leave this pane showing a *different*
      // sheet than the one being watched, which defeats the point of watching it. The two views
      // swap instead: the pane now holds the sheet the author was editing a moment ago.
      const previous = scriptScope;
      if (previous && previous !== '$all') localStorage.setItem(SECOND_SHEET_KEY, previous);
      openScript(chosen);
      // The main list is rebuilt by `openScript`, so the rule is found after that render rather
      // than before it: the card has to exist to be selected.
      requestAnimationFrame(() => {
        const card = [...document.querySelectorAll('#event-list .event-card')]
          .find(item => item.dataset.eventId === rule.id);
        if (!card) return;
        card.querySelector('summary')?.click();
        card.scrollIntoView({ block: 'nearest' });
      });
    }, 'second-sheet-rule');
    jump.title = rule.includes ? 'Includes: a row that runs another sheet here'
      : rule.functionId ? 'A function body' : 'Show this rule in its sheet';
    const conditions = (rule.condition ? 1 : 0) + (rule.conditions || []).length;
    row.append(jump, make('span', `${conditions} / ${(rule.actions || []).length}`, 'second-sheet-count'));
    list.append(row);
  });
  list.append(make('p', 'Read-only: click a rule to open its sheet there. Editing happens in the sheet being shown above.', 'second-sheet-note'));
}

function renderVariables(parent, variables, change) {
  for (const [key, value] of Object.entries(variables)) {
    const row = make('div', undefined, 'variable-row');
    const type = typeof value;
    row.append(make('span', key), select(['number', 'string', 'boolean'], type, type => {
      change({ ...variables, [key]: type === 'number' ? 0 : type === 'boolean' ? false : '' });
    }), type === 'boolean' ? select([['true', 'True'], ['false', 'False']], String(value), value => change({ ...variables, [key]: value === 'true' }))
      : input(value, type === 'number' ? 'number' : 'text', value => change({ ...variables, [key]: value }), `${key} initial value`),
      button('Delete', () => { const next = { ...variables }; delete next[key]; change(next); }));
    parent.append(row);
  }

  const row = make('div', undefined, 'variable-row');
  const name = input('', 'text', () => {}, 'New variable name');
  name.placeholder = 'Variable name';
  row.append(name, button('+ Variable', () => {
    if (Object.hasOwn(variables, name.value)) throw new Error('That variable already exists');
    const next = { ...variables };
    Object.defineProperty(next, name.value, { value: 0, enumerable: true, writable: true, configurable: true });
    change(next);
  }));
  parent.append(row, make('p', 'Number, text and boolean values reset on Play. Object variables are per instance. Expressions use global("name"), local("name") for the event owner, or object("id","name"). Referenced variables cannot be deleted.', 'muted'));
}

/**
 * The arrays section of the Environment tab: one row per array, with the 2D grid designer under it.
 *
 * The designer is a table of the cells themselves, because a two-dimensional array is the one shape
 * a creator has to *see*: typing `cells[2][1]` into a box is how this went wrong before. Every edit
 * is a normal project edit, so undo, autosave and validation cover it.
 */
function renderArrays(parent) {
  const arrays = project.arrays || {};
  const names = Object.keys(arrays);
  if (!names.length) parent.append(make('p', 'No arrays yet. An array is a grid of values a rule can read with array("name", row, column) and write with the Array actions.', 'muted'));
  for (const name of names) {
    const array = arrays[name];
    const rows = array.cells.length, columns = array.cells[0]?.length || 0;
    const box = make('details', undefined, 'array-box');
    const summary = make('summary', `${name} — ${rows} × ${columns} ${array.type}`);
    box.append(summary);
    const toolbar = make('div', undefined, 'array-toolbar');
    const editArray = (change, message) => edit(next => { setArray(next, name, change); }, message || `Array ${name} updated`);
    toolbar.append(
      button('+ Row', () => editArray({ rows: rows + 1 })),
      button('− Row', () => editArray({ rows: Math.max(1, rows - 1) })),
      button('+ Column', () => editArray({ columns: columns + 1 })),
      button('− Column', () => editArray({ columns: Math.max(1, columns - 1) })),
      button(array.type === 'number' ? 'Type: number' : 'Type: text', () => editArray({ type: array.type === 'number' ? 'string' : 'number' })),
      button('Delete array', async () => {
        // A rule that still names it would be a project that no longer validates, so the delete is
        // refused while anything reads it — the same contract deleting a referenced variable has.
        const references = arrayReferences(project, name);
        if (references) throw new Error(`${references} rule(s) still use "${name}"; change them first`);
        if (!await askConfirm(`Delete the array "${name}" and its ${rows * columns} cells? Undo restores it.`)) return;
        edit(next => { removeArray(next, name); }, `Array ${name} deleted`);
      }));
    box.append(toolbar);
    if (rows * columns > MAX_ARRAY_CELLS) box.append(make('p', `An array holds at most ${MAX_ARRAY_CELLS} cells; delete a row or column.`, 'muted'));
    const grid = make('div', undefined, 'array-grid');
    grid.style.gridTemplateColumns = `28px repeat(${columns}, minmax(46px, 1fr))`;
    // The header names the columns; without it a wide grid is a wall of identical boxes.
    grid.append(make('div', '#', 'array-head'));
    for (let column = 0; column < columns; column++) grid.append(make('div', String(column), 'array-head'));
    for (let row = 0; row < rows; row++) {
      grid.append(make('div', String(row), 'array-head'));
      for (let column = 0; column < columns; column++) {
        // `input`'s own change handler is the write: it reports the cell's value, and only that
        // cell is set on the next project, so the grid is not rebuilt under the pointer.
        const cell = input(array.cells[row][column], array.type === 'number' ? 'number' : 'text', value => {
          if (array.type === 'number' && !Number.isFinite(value)) throw new Error('A number cell needs a number');
          edit(next => {
            const target = next.arrays?.[name];
            if (!target) throw new Error(`Array ${name} no longer exists`);
            target.cells[row][column] = value;
          }, `Array ${name} cell ${row},${column} set`);
        }, `${name} row ${row} column ${column}`);
        cell.classList.add('array-cell');
        grid.append(cell);
      }
    }
    box.append(grid);
    box.append(make('p', `Read a cell with =array("${name}", row, column); its size is arrayrows("${name}") by arraycolumns("${name}").`, 'muted'));
    parent.append(box);
    if (names[0] === name) summary.open = names.length === 1;
  }

  const row = make('div', undefined, 'variable-row');
  const nameInput = input('', 'text', () => {}, 'New array name');
  nameInput.placeholder = 'Array name';
  const typeSelect = select(['number', 'string'], 'number', () => {}, 'Array cell type');
  row.append(nameInput, typeSelect, button('+ Array', () => {
    if (Object.keys(project.arrays || {}).length >= MAX_ARRAYS) throw new Error(`A project holds at most ${MAX_ARRAYS} arrays`);
    if (!nameInput.value.trim()) throw new Error('Give the array a name');
    if (Object.hasOwn(project.arrays || {}, nameInput.value)) throw new Error('That array already exists');
    edit(next => { setArray(next, nameInput.value, { rows: 4, columns: 4, type: typeSelect.value }); }, `Array ${nameInput.value} created`);
  }));
  parent.append(row, make('p', 'Arrays reset on Play. Every cell holds one value of the array type, so a number grid cannot be given text. Deleting an array that a rule still reads is refused.', 'muted'));
}

function assetSelect(value, fn, kinds) {
  return select([['', 'None / fallback'], ...(project.assets || []).filter(asset => kinds.includes(asset.kind)).map(asset => [asset.id, asset.name])],
    value || '', value => fn(value || null));
}
let assetsRendered = '';
// Thumbnails for models imported before previews existed: captured once per session.
const modelPreviews = new Map(), modelPreviewPending = new Set();
function scheduleModelPreview(asset) {
  if (!modelPreviewAllowed(asset) || modelPreviewPending.has(asset.id) || modelPreviews.has(asset.id)) return;
  modelPreviewPending.add(asset.id);
  captureModelPreview(asset).then(preview => {
    modelPreviewPending.delete(asset.id);
    if (!preview) return;
    modelPreviews.set(asset.id, preview);
    if ($('asset-list').childElementCount) renderAssets();
  }).catch(() => modelPreviewPending.delete(asset.id));
}
function modelPreview(asset) {
  return asset.preview || modelPreviews.get(asset.id) || null;
}
function assetsSignature() {
  // The Scenes filter draws tiles from `project.scenes`, so a scene added, renamed, deleted or
  // undone has to change the signature or the list keeps a tile for a scene that is not there.
  return `${$('asset-filter').value}\0${$('asset-search').value}\0${assetListSignature()}\0`
    + `${JSON.stringify(project.spriteClips || [])}\0${JSON.stringify((project.scenes || []).map(scene => [scene.id, scene.name]))}`;
}
function renderAssetsIfChanged() {
  // Re-rendering thousands of tiles (with <audio> data URIs) on every geometry
  // drag is what made editing feel slow; rebuild only when the list changed.
  if (assetsSignature() === assetsRendered && $('asset-list').childElementCount) return;
  renderAssets();
}
function renderAssets() {
  const parent = $('asset-list');
  // A different list starts at its top: the tiles scroll in their own column now, so a filter that
  // brings back a hundred tiles would otherwise open at whatever pixel offset the previous, longer
  // list was scrolled to. A re-render of the *same* list (a model thumbnail arriving) keeps its
  // place, so reading the library is not interrupted.
  const listChanged = assetsSignature() !== assetsRendered;
  parent.replaceChildren();
  const filter = $('asset-filter').value, search = $('asset-search').value.toLowerCase();
  $('asset-folders').replaceChildren(...[...$('asset-filter').options].map(option => {
    const count = option.value === 'scene' ? (project.scenes || []).length
      : (project.assets || []).filter(asset => option.value === 'all' || asset.kind === option.value).length;
    const folder = button(`${option.textContent} (${count})`, () => { $('asset-filter').value = option.value; renderAssets(); }, 'asset-folder');
    folder.dataset.filter = option.value;
    folder.classList.toggle('selected', option.value === filter);
    return folder;
  }));
  // Generated collision meshes are bodies, not artwork: they belong to their object, not to the shelf.
  const assets = filter === 'scene' ? [] : (project.assets || []).filter(asset => !asset.collisionOnly && (filter === 'all' || asset.kind === filter) && asset.name.toLowerCase().includes(search));
  if (filter === 'scene') {
    for (const scene of project.scenes || []) {
      const tile = make('div', undefined, 'asset-tile');
      tile.dataset.sceneId = scene.id;
      tile.append(make('strong', 'Scene'), make('strong', scene.name),
        make('small', `${scene.entities.length} objects / ${(scene.events || []).length} events`),
        button('Place at view', () => placeScene(scene.id)),
        button('Delete', () => edit(next => { next.scenes = next.scenes.filter(item => item.id !== scene.id); }, `Scene ${scene.name} deleted`)));
      parent.append(tile);
    }
    if (!(project.scenes || []).length) parent.append(make('p', 'No scenes yet. Select an object or a sector, then capture it as a scene.', 'muted'));
  }
  // An imported game has thousands of assets, and building a tile with a decoded image for each
  // one is a memory spike the page does not survive. Draw a first page of them; the filter and the
  // search narrow the list, so nothing is unreachable.
  const assetPage = assets.slice(0, ASSET_TILE_LIMIT);
  for (const asset of assetPage) {
    const tile = make('div', undefined, 'asset-tile'), image = make('img');
    // The id makes drag and drop and the context menu exact instead of inferring which
    // asset a tile shows from its position in the filtered list.
    tile.dataset.assetId = asset.id;
    if (asset.kind === 'music') {
      tile.append(make('strong', '♪'), make('strong', asset.name), make('small', `${asset.format.toUpperCase()} score / plays as level music`),
        button('Set as level music', () => edit(next => {
          next.environment = { ...next.environment, music: asset.name, musicAsset: asset.id };
        }, `Level music set to ${asset.name}.`)));
    } else if (asset.kind === 'sound') {
      const audio = document.createElement('audio');
      audio.controls = true; audio.preload = 'none'; audio.src = asset.src;
      audio.style.width = '100%';
      audio.addEventListener('error', () => status(`Cannot decode sound ${asset.name}`, true));
      tile.append(make('strong', asset.name), make('small', asset.generated ? 'Generated fallback sound' : 'Imported sound'), audio);
    } else if (asset.kind === 'video') {
      const video = document.createElement('video');
      video.controls = true; video.preload = 'none'; video.playsInline = true; video.muted = true; video.src = asset.src;
      video.style.width = '100%'; video.style.maxHeight = '160px';
      video.addEventListener('error', () => status(`Cannot decode embedded video ${asset.name}`, true));
      tile.append(make('strong', asset.name), make('small', `${asset.format.toUpperCase()} / embedded local video`), video);
    } else if (asset.kind === 'font') {
      tile.append(make('strong', 'Aa'), make('strong', asset.name), make('small', 'Embedded web font / assign in HUD'));
    } else if (asset.kind === 'model') {
      const preview = modelPreview(asset);
      if (preview) { image.src = preview; image.alt = asset.name; image.loading = 'lazy'; tile.append(image); }
      else { tile.append(make('strong', '3D')); scheduleModelPreview(asset); }
      tile.append(make('strong', asset.name), make('small', `${asset.format} / ${asset.meshes} meshes / ${asset.skins} skins / ${asset.animations.length} clips`));
      tile.append(button('Assign to selected object', () => {
        if (selection?.kind !== 'entity') throw new Error('Select an object in the layout first');
        edit(next => {
          const entity = next.map.entities.find(entity => entity.id === selection.id);
          if (entity.type === 'player') throw new Error('Assign world models to a non-player object');
          entity.modelAsset = asset.id; delete entity.animation;
        });
      }));
    } else {
      image.src = asset.src; image.alt = asset.name; image.loading = 'lazy';
      tile.append(image, make('strong', asset.name), make('small', `${asset.kind} / ${asset.width}x${asset.height}`));
    }
    // Pictures get the same pencil the inspectors carry, so the asset browser is a way into
    // PixiEditor and not only a place to look at artwork.
    if (isEditableImage(asset)) {
      const pencil = pixiEditor.button(() => asset);
      pencil.title = `Edit ${asset.name} in PixiEditor`;
      tile.append(pencil);
    }
    if (asset.kind === 'weapon') tile.append(button('Use weapon overlay', () => edit(next => { next.environment.weaponAsset = asset.id; })));
    if (asset.kind === 'sky') tile.append(button('Use sky panorama', () => edit(next => {
      next.environment.skyAsset = asset.id; next.environment.skyMode = 'panorama'; delete next.environment.skybox;
    })));
    parent.append(tile);
  }
  if (!assets.length) parent.append(make('p', 'No matching assets. Import a WAD or ordinary images to get started.', 'muted'));
  else if (assets.length > assetPage.length) {
    parent.append(make('p', `+ ${assets.length - assetPage.length} more assets — use the filter or the search to reach them.`, 'muted list-more'));
  }
  const sectors = project.map.sectors || [];
  const sectorRows = sectors.slice(0, SECTOR_ROW_LIMIT).map(sector => button(`${sector.id} / light ${sector.light}`, () => {
    selection = { kind: 'sector', id: sector.id }; renderInspector(); mapNeedsDraw = true;
  }));
  if (sectors.length > SECTOR_ROW_LIMIT) {
    sectorRows.push(make('p', `+ ${sectors.length - SECTOR_ROW_LIMIT} more sectors — pick them on the map.`, 'muted list-more'));
  }
  $('sector-list').replaceChildren(...sectorRows);
  const animationList = $('sprite-animation-list'); animationList.replaceChildren();
  for (const clip of project.spriteClips || []) {
    const details = make('details'), summary = make('summary', `${clip.name} / ${clip.frames.length} frames`);
    details.append(summary);
    details.open = openSpriteClips.has(clip.id);
    details.addEventListener('toggle', () => {
      if (!details.isConnected) return;
      if (details.open) openSpriteClips.add(clip.id); else openSpriteClips.delete(clip.id);
      if (!details.open || details.dataset.ready) return;
      details.dataset.ready = 'true';
      const change = (key, value) => edit(next => { next.spriteClips.find(item => item.id === clip.id)[key] = value; });
      field(details, 'Name', input(clip.name, 'text', value => change('name', value)));
      field(details, 'Seconds per frame', input(clip.seconds, 'number', value => change('seconds', value)));
      details.append(checkbox('Loop', clip.loop, value => change('loop', value)));
      clip.frames.forEach((id, index) => {
        const row = make('div', undefined, 'field-grid');
        field(row, `Frame ${index + 1}`, imageRow(assetSelect(id, value => {
          if (!value) throw new Error('Each animation frame needs an image');
          const frames = [...clip.frames]; frames[index] = value; change('frames', frames);
        }, ['sprite', 'weapon', 'texture', 'flat'])));
        if (clip.frames.length > 1) row.append(button('Remove frame', () => change('frames', clip.frames.filter((_, i) => i !== index))));
        details.append(row);
      });
      details.append(button('Add frame', () => change('frames', [...clip.frames, clip.frames.at(-1)])));
    });
    animationList.append(details);
  }
  assetsRendered = assetsSignature();
  if (listChanged) parent.parentElement.scrollTop = 0;
}

function resizeMap() {
  const rect = canvas.getBoundingClientRect();
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.round(rect.width * ratio), height = Math.round(rect.height * ratio);
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; mapNeedsDraw = true; }
  return { width: rect.width, height: rect.height, ratio };
}
/** The eight grips of a zone footprint, in the zone's own frame: corners first, then edges. */
function zoneGrips(halfWidth, halfDepth) {
  return [
    [-halfWidth, -halfDepth], [halfWidth, -halfDepth], [halfWidth, halfDepth], [-halfWidth, halfDepth],
    [0, -halfDepth], [halfWidth, 0], [0, halfDepth], [-halfWidth, 0],
  ];
}
/**
 * Which grip of the selected zone the pointer is on, or null.
 *
 * Grips are tested in the zone's own frame, so a turned zone's corners are grabbed where they are
 * drawn rather than where an axis-aligned box would have put them.
 */
function zoneGripAt(point, entity, tolerance) {
  const area = { ...ZONE_AREA, ...entity.area };
  const halfWidth = (area.shape === 'box' ? area.width : area.radius * 2) / 2;
  const halfDepth = (area.shape === 'box' ? area.depth : area.radius * 2) / 2;
  const radians = (Number(entity.angle) || 0) * Math.PI / 180;
  const dx = point.x - entity.x, dy = point.y - entity.y;
  const local = { x: dx * Math.cos(-radians) - dy * Math.sin(-radians), y: dx * Math.sin(-radians) + dy * Math.cos(-radians) };
  const grips = zoneGrips(halfWidth, halfDepth);
  for (let index = 0; index < grips.length; index++) {
    if (Math.hypot(local.x - grips[index][0], local.y - grips[index][1]) <= tolerance) return index;
  }
  return null;
}
/** The sides a grip resizes: 0-3 corners take two, 4-7 edges take one. */
const GRIP_SIDES = [['width', 'depth'], ['width', 'depth'], ['width', 'depth'], ['width', 'depth'],
  ['depth'], ['width'], ['depth'], ['width']];
function viewPoint(x, y, z = 0) {
  if (mapProjection === 'xz') return { x, y: z };
  if (mapProjection === 'yz') return { x: y, y: z };
  return { x, y };
}
function worldPoint(event) {
  const rect = canvas.getBoundingClientRect();
  const u = (event.clientX - rect.left - rect.width / 2) / camera.zoom + camera.x;
  const v = (event.clientY - rect.top - rect.height / 2) / camera.zoom + camera.y;
  if (mapProjection === 'xz') return { x: u, y: 0, z: v };
  if (mapProjection === 'yz') return { x: 0, y: u, z: v };
  return { x: u, y: v, z: sectorAt(mapSectors, u, v)?.floorHeight || 0 };
}
function snap(point, options = {}) {
  const grid = Number($('grid').value);
  const snapped = !(options.bypass || !$('map-snap')?.checked);
  const result = snapped
    ? { x: Math.round(point.x / grid) * grid, y: Math.round(point.y / grid) * grid }
    : { x: Math.round(point.x), y: Math.round(point.y) };
  // The height follows the same switch: with Snap off (or Alt held) the height of the surface that
  // was clicked is the height the object gets, not the nearest grid line above it.
  if (point.z !== undefined) result.z = snapped ? Math.round(point.z / grid) * grid : point.z;
  return result;
}
cutTool = createGeometryCutTool($('cut-tools'), {
  active: geometryCutActive,
  status,
  changed: () => { mapNeedsDraw = true; },
  validateWall: options => validateWallOpening(project, options),
  apply: options => {
    if (options.mode === 'wall-opening' || options.mode === 'wall-extrude') {
      edit(next => {
        if (options.mode === 'wall-opening') createWallOpening(next, options);
        else extrudeWallOpening(next, options);
      }, options.mode === 'wall-opening' ? 'Wall opening created' : 'Wall shape extruded into a tunnel');
      selection = { kind: 'wall', id: options.wallId };
      render();
      return;
    }
    let result;
    edit(next => { result = cutLevelGeometry(next, options); },
      options.mode === 'shape' ? 'Surface shape cut; edit its heights and materials in the inspector'
        : options.mode === 'cut' ? 'Sector cut' : options.mode === 'stairs' ? 'Stair sectors created' : 'Tunnel carved');
    selection = { kind: 'sector', id: result.sectorIds[0], surface: options.surface === 'ceiling' ? 'ceilingHeight' : 'floorHeight' };
    $('sector-surface').value = selection.surface;
    render();
  },
});
document.addEventListener('keydown', event => {
  if (!geometryCutActive() || $('map-panel').hidden || (runtime && $('play-dialog').open) ||
    event.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  if (event.code === 'Enter' && event.target?.closest?.('button')) return;
  if (event.code === 'Enter' || event.code === 'Escape' || event.code === 'Backspace' || event.code === 'Delete') {
    event.preventDefault();
    if (event.code === 'Enter') cutTool.finish(); else if (event.code === 'Escape') cutTool.cancel();
    else if (event.code === 'Delete') cutTool.remove(); else cutTool.back();
  }
});
// The brush clip tool is two clicks and Enter, exactly as TrenchBroom's clip tool is confirmed.
document.addEventListener('keydown', event => {
  if (!clipDraft || $('map-panel').hidden || (runtime && $('play-dialog').open) ||
    event.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  if (event.code === 'Escape') {
    event.preventDefault();
    const knife = clipDraft.knife;
    clipDraft = null; mapNeedsDraw = true;
    status(knife ? 'Knife cancelled' : 'Clip cancelled');
    return;
  }
  if (event.code === 'Backspace' && clipDraft.points.length) {
    event.preventDefault();
    clipDraft.points.pop(); mapNeedsDraw = true;
    return;
  }
  if (event.code === 'Enter') {
    event.preventDefault();
    applyClip(event.shiftKey);
  }
});
/**
 * Adds a waypoint to the path being drawn, starting one if none is open.
 *
 * The click position is snapped to the grid on x/y, and on z when it came from the map view:
 * a waypoint placed on a ledge in 3D keeps the height it was clicked at, which is what makes a
 * route over a staircase possible without typing numbers.
 */
function addPathPoint(point) {
  const grid = Number($('grid').value);
  const position = snap(point);
  const height = point.z !== undefined ? point.z
    : (sectorAt(mapSectors, position.x, position.y)?.floorHeight ?? 0);
  let pathId = null, pointId = null;
  try {
    edit(next => {
      next.paths ||= [];
      let path = activePathId ? next.paths.find(item => item.id === activePathId) : null;
      if (!path) {
        path = createPath({ id: newId('path'), name: `Path ${next.paths.length + 1}` });
        next.paths.push(path);
      }
      path.points.push(createPathPoint({ id: newId('p'), x: position.x, y: position.y,
        z: Math.round(height / grid) * grid, curve: 1 }));
      pathId = path.id; pointId = path.points.at(-1).id;
    }, 'Waypoint added');
  } catch (error) { status(error.message, true); return; }
  activePathId = pathId;
  selection = { kind: 'pathPoint', id: pointId, pathId };
  render();
  const drawn = project.paths.find(path => path.id === pathId);
  const added = drawn?.points.findIndex(point => point.id === pointId) ?? 0;
  status(`${pathPointLabel(drawn?.points[added], Math.max(0, added))} of ${drawn?.name || 'path'} added. Keep clicking to shape the curve; Escape or a right click finishes.`);
}
/** Ends the route being drawn, so the next click starts a new one. */
/**
 * Leaves Draw path: the route being extended is closed and the tool goes back to Select.
 *
 * Draw path is a mode, and a mode the pointer cannot escape is a trap — one left click anywhere
 * kept adding waypoints. Escape and a right click both call this, and `select: false` is for the
 * toolbar, where the tool has already changed to whatever the mapper picked.
 */
function finishPath({ select = true } = {}) {
  const drawing = activePathId || toolMode() === 'path';
  activePathId = null;
  if (select && toolMode() === 'path') $('tool').value = 'select';
  if (!drawing) return;
  // The panel offers "Continue adding waypoints" only while nothing is being drawn, so it has to
  // be rebuilt when the mode ends — otherwise the finish button would stay on screen swapped out
  // for a mode that is already over.
  render();
  status(select
    ? 'Path finished, back to Select. "Continue adding waypoints" in Properties adds to the same route.'
    : 'Path finished.');
}
function fitMap() {
  if (sceneMode === '3d') { sceneEditor?.fit(); return; }
  // An imported brush map has no sector vertices, so the frame comes from the brushes and the
  // objects instead. Without this a brush-only project framed itself on Infinity and the view went
  // blank the moment it opened.
  const points = [];
  for (const vertex of project.map.vertices) points.push([vertex.x, vertex.y]);
  for (const entity of project.map.entities) points.push([entity.x, entity.y]);
  // The vertical extent, which a brush level has and a sector level gets from its floors and
  // ceilings. Without the brushes the Front and Side views had no height to frame and collapsed.
  const heights = (project.map.sectors || []).flatMap(sector => [sector.floorHeight || 0, sector.ceilingHeight || 128]);
  for (const brush of project.map.brushes || []) {
    const box = brushBounds(brush);
    points.push([box.x, box.y], [box.x + box.width, box.y + box.depth]);
    heights.push(box.z, box.z + box.height);
  }
  if (!points.length) { camera.x = 0; camera.y = 0; camera.zoom = 1; mapNeedsDraw = true; return; }
  if (!heights.length) heights.push(0, 128);
  const xs = points.map(point => point[0]), ys = points.map(point => point[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const rect = canvas.getBoundingClientRect();
  if (mapProjection === 'xz') {
    camera.x = (minX + maxX) / 2; camera.y = (Math.min(...heights) + Math.max(...heights)) / 2;
    camera.zoom = Math.max(.02, Math.min(3, (rect.width - 90) / Math.max(64, maxX - minX),
      (rect.height - 90) / Math.max(64, Math.max(...heights) - Math.min(...heights))));
  } else if (mapProjection === 'yz') {
    camera.x = (minY + maxY) / 2; camera.y = (Math.min(...heights) + Math.max(...heights)) / 2;
    camera.zoom = Math.max(.02, Math.min(3, (rect.width - 90) / Math.max(64, maxY - minY),
      (rect.height - 90) / Math.max(64, Math.max(...heights) - Math.min(...heights))));
  } else {
    camera.x = (minX + maxX) / 2; camera.y = (minY + maxY) / 2;
    camera.zoom = Math.max(.02, Math.min(3, (rect.width - 90) / Math.max(64, maxX - minX),
      (rect.height - 90) / Math.max(64, maxY - minY)));
  }
  mapNeedsDraw = true;
}
/** The two world axes the current view uses; the shared module owns the convention. */
function viewAxes() { return sharedViewAxes(mapProjection); }
/** Project a world point into the current 2D view, as `{x, y}` for canvas use. */
function projectWorld(point) {
  const { u, v } = sharedProjectWorld(mapProjection, point);
  return { x: u, y: v };
}
/** The world point a 2D view coordinate stands for, on the view's own plane. */
function unprojectWorld(u, v, along = 0) {
  return sharedUnprojectWorld(mapProjection, u, v, along);
}
/**
 * A world point expressed in the current view's own coordinates, plus the pair used for drags.
 * Working in these coordinates is what makes a drag behave the same in Top, Front and Side —
 * measuring a move from world x/y silently discarded every Side-view drag.
 */
function viewCoordsOf(point) {
  const { u, v } = sharedProjectWorld(mapProjection, point);
  return { x: u, y: v, u, v, z: point.z ?? 0 };
}
function snapView(view, bypass = false) {
  return snapViewPoint(view, Number($('grid').value), !bypass && Boolean($('map-snap')?.checked));
}
/** The world translation a view-space drag stands for. */
function viewDeltaToWorld(du, dv) {
  return sharedViewDelta(mapProjection, du, dv);
}
/**
 * The brush bounds a 2D drag describes.
 *
 * A drag in Top gives a floor outline (height defaults to one wall); a drag in Front or Side
 * already contains the height, so the axis the view looks down gets a default depth instead.
 * This is how TrenchBroom lets the same drag create a brush from any of its three views.
 */
function brushBoundsFromView(a, b) {
  const grid = Number($('grid').value);
  return sharedBrushBoundsFromView(mapProjection, a, b, Math.max(grid, 128));
}
function brushIsSelected(brushId) {
  return ['brush', 'brushFace', 'brushVertex', 'brushEdge'].includes(selection?.kind) && selection?.id === brushId;
}
/**
 * Whether the plan shows a brush, which is a question about its layer and nothing else.
 *
 * `brush.visible === false` is not asked here on purpose: that flag means "not drawn in the game",
 * and a brush nobody can see in either view cannot be selected again — a mapper who turned one
 * invisible lost it for good. The plan draws those brushes as a dashed outline instead, so they
 * stay findable, and every place that could select or drag a brush goes through this same test.
 */
function brushLayerShown(brush, hiddenLayers) {
  if (hiddenLayers?.has(brush.layerId)) return false;
  const layer = worldLayers(project).find(item => item.id === (brush.layerId || 'default'));
  return !layer || layer.visible !== false;
}
function projectedBrushBounds(brush) {
  const vertices = brushVertices(brush).map(projectWorld);
  if (!vertices.length) return null;
  const xs = vertices.map(point => point.x), ys = vertices.map(point => point.y);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}
/** The eight grips of a brush in the current view: corners first, then edge middles. */
function brushGrips(brush) {
  const bounds = projectedBrushBounds(brush);
  if (!bounds) return [];
  const { minX, maxX, minY, maxY } = bounds;
  const midX = (minX + maxX) / 2, midY = (minY + maxY) / 2;
  const [uAxis, vAxis] = viewAxes();
  return [
    { u: minX, v: minY, uAxis, vAxis, uSide: -1, vSide: -1 }, { u: maxX, v: minY, uAxis, vAxis, uSide: 1, vSide: -1 },
    { u: maxX, v: maxY, uAxis, vAxis, uSide: 1, vSide: 1 }, { u: minX, v: maxY, uAxis, vAxis, uSide: -1, vSide: 1 },
    { u: midX, v: minY, uAxis, vAxis, uSide: 0, vSide: -1 }, { u: maxX, v: midY, uAxis, vAxis, uSide: 1, vSide: 0 },
    { u: midX, v: maxY, uAxis, vAxis, uSide: 0, vSide: 1 }, { u: minX, v: midY, uAxis, vAxis, uSide: -1, vSide: 0 },
  ];
}
function gripAt(point) {
  if (selection?.kind !== 'brush') return null;
  const brush = (project.map.brushes || []).find(item => item.id === selection.id);
  if (!brush || brush.locked) return null;
  const tolerance = 9 / camera.zoom;
  const grips = brushGrips(brush);
  for (let index = 0; index < grips.length; index++) {
    if (Math.hypot(point.x - grips[index].u, point.y - grips[index].v) <= tolerance) return { ...grips[index], index };
  }
  return null;
}
function brushVertexAt(point) {
  if (!['brush', 'brushVertex'].includes(selection?.kind)) return null;
  const tolerance = 9 / camera.zoom;
  let best = null;
  const ids = new Set([...(selection.componentScope || []), ...selectedBrushIds()]);
  for (const brush of project.map.brushes || []) {
    if (!ids.has(brush.id) || brush.locked || !brushLayerShown(brush)) continue;
    brushVertices(brush).forEach((vertex, index) => {
      const projected = projectWorld(vertex);
      const distance = Math.hypot(projected.x - point.x, projected.y - point.y);
      if (distance <= tolerance && (!best || distance < best.distance)) best = { brushId: brush.id, index, vertex, distance };
    });
  }
  return best;
}
function nearestBrushEdge(brush, point, face = null) {
  const geometry = brushGeometry(brush);
  let best = null;
  for (const [index, edge] of geometry.edges.entries()) {
    if (face && !edge.every(endpoint => face.points.some(vertex =>
      Math.hypot(...vertex.map((value, axis) => value - endpoint[axis])) < 1e-4))) continue;
    const distance = distanceToSegment(point.x, point.y, projectWorld(edge[0]), projectWorld(edge[1]));
    if (!best || distance < best.distance) best = { brushId: brush.id, index, edge, distance };
  }
  return best;
}
function brushEdgeAt(point) {
  const ids = new Set([...(selection?.componentScope || []), ...selectedBrushIds()]);
  let best = null;
  for (const brush of project.map.brushes || []) {
    if (!ids.has(brush.id) || brush.locked || !brushLayerShown(brush)) continue;
    const edge = nearestBrushEdge(brush, point);
    if (edge && edge.distance <= 9 / camera.zoom && (!best || edge.distance < best.distance)) best = edge;
  }
  return best;
}
function brushFaceAt(point) {
  const tolerance = 0;
  const brushes = (project.map.brushes || []).filter(brush => brushLayerShown(brush) && !brush.locked);
  for (let b = brushes.length - 1; b >= 0; b--) {
    const brush = brushes[b];
    const faces = brushGeometry(brush).faces;
    for (const face of faces) {
      if (face.points.length < 3) continue;
      const polygon = face.points.map(projectWorld);
      if (pointInPolygon2d(point, polygon, tolerance)) return { brush, faceIndex: face.index };
    }
  }
  return null;
}
function pointInPolygon2d(point, polygon, tolerance = 0) {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const a = polygon[index], b = polygon[previous];
    if ((a.y > point.y) !== (b.y > point.y) &&
      point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  if (inside) return true;
  // A brush seen edge-on collapses to a sliver: treat a click near the outline as a hit.
  if (!tolerance) return false;
  return polygon.some((corner, index) => {
    const next = polygon[(index + 1) % polygon.length];
    return distanceToSegment(point.x, point.y, corner, next) <= tolerance;
  });
}
function polygonIntersectsBox2d(polygon, left, top, right, bottom) {
  const inside = point => point.x >= left && point.x <= right && point.y >= top && point.y <= bottom;
  if (polygon.some(inside)) return true;
  if ([{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]
    .some(point => pointInPolygon2d(point, polygon))) return true;
  return polygon.some((a, index) => {
    const b = polygon[(index + 1) % polygon.length];
    let start = 0, end = 1;
    for (const [axis, min, max] of [['x', left, right], ['y', top, bottom]]) {
      const delta = b[axis] - a[axis];
      if (!delta) { if (a[axis] < min || a[axis] > max) return false; continue; }
      const first = (min - a[axis]) / delta, second = (max - a[axis]) / delta;
      start = Math.max(start, Math.min(first, second));
      end = Math.min(end, Math.max(first, second));
      if (start > end) return false;
    }
    return true;
  });
}
/** Where a brush corner is drawn while a drag that has not been committed yet is in progress. */
function brushPointPreview(brush, corner) {
  if (!drag) return corner;
  if (drag.kind === 'move' && drag.selection?.kind === 'brush'
    && (selectedBrushIds().includes(brush.id) || drag.selection.id === brush.id)
    && drag.viewStart && drag.viewEnd) {
    const [uAxis, vAxis] = viewAxes();
    const offset = [0, 0, 0];
    offset[uAxis] = drag.viewEnd.u - drag.viewStart.u;
    offset[vAxis] = drag.viewEnd.v - drag.viewStart.v;
    return [corner[0] + offset[0], corner[1] + offset[1], corner[2] + offset[2]];
  }
  if (['brushVertex', 'brushEdge'].includes(drag.kind) && drag.target && drag.points?.some(item => item.brushId === brush.id
    && Math.hypot(...corner.map((value, index) => value - item.point[index])) < 1e-4)) {
    return corner.map((value, index) => value + drag.target[index] - drag.vertexPoint[index]);
  }
  return corner;
}
function drawBrushes2d(hiddenWorldLayers) {
  const brushes = project.map.brushes || [];
  // The set is built once: asking `selectedBrushIds` per brush is a scan of every brush for every
  // brush, which on a compiled Quake 3 map is thirty million comparisons a frame.
  const selectedSet = new Set(selectedBrushIds());
  const faces = new Set(multiSelectionKind === 'brushFace' ? multiSelection : []);
  const vertices = new Set(multiSelectionKind === 'brushVertex' ? multiSelection : []);
  const selectedEdges = new Set(multiSelectionKind === 'brushEdge' ? multiSelection : []);
  for (const brush of brushes) {
    if (!brushLayerShown(brush, hiddenWorldLayers)) continue;
    const selected = selectedSet.has(brush.id);
    const water = isWaterBrush(brush);
    // A brush the game will not draw is a collider, and the plan has to show it without pretending
    // it is part of the level: no fill, a dashed outline, its own colour. It stays selectable, which
    // is the whole point — the 3D view and the game both leave it out, so this is the only place a
    // mapper can pick it up again.
    const invisible = isInvisibleBrush(brush);
    const previewPoint = corner => brushPointPreview(brush, corner);
    const geometry = brushGeometry(brush);
    // Filled faces read as a solid brush and show the shape a slope actually has; the white
    // filler matches TrenchBroom's default material for a brush that has no texture yet.
    for (const face of geometry.faces) {
      if (face.points.length < 3) continue;
      const faceSelected = faces.has(`${brush.id}:${face.index}`) ||
        (selection?.kind === 'brushFace' && selection.id === brush.id && selection.face === face.index);
      // An invisible brush has no fill, but a selected face of it still lights up: face mode has to
      // show what is about to be textured even when nothing about the brush is drawn in play.
      if (invisible && !faceSelected) continue;
      const polygon = face.points.map(point => projectWorld(previewPoint(point)));
      ctx.beginPath();
      polygon.forEach((corner, index) => index ? ctx.lineTo(corner.x, corner.y) : ctx.moveTo(corner.x, corner.y));
      ctx.closePath();
      // A water body reads as water in the plan too: a mapper looking at the top view should be
      // able to see where the pool is without selecting it.
      ctx.fillStyle = faceSelected ? 'rgba(220,196,124,0.55)'
        : selected ? 'rgba(228,228,228,0.42)'
          : water ? 'rgba(80,180,220,0.30)' : 'rgba(222,222,222,0.24)';
      ctx.fill();
    }
    ctx.strokeStyle = selected ? '#ffe08a' : invisible ? '#8f8f9c' : water ? '#7fd8f5' : '#d8d8d8';
    ctx.lineWidth = (selected ? 2 : 1) / camera.zoom;
    // Dashes are the one thing a filled brush never is, so an invisible one reads as "there is a
    // collider here" at a glance without a legend.
    if (invisible) ctx.setLineDash([5 / camera.zoom, 4 / camera.zoom]);
    ctx.beginPath();
    for (const [a, b] of geometry.edges) {
      const pa = projectWorld(previewPoint(a)), pb = projectWorld(previewPoint(b));
      ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y);
    }
    ctx.stroke();
    if (invisible) ctx.setLineDash([]);
    if (brushMode === 'edge' && selected) {
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3 / camera.zoom;
      ctx.beginPath();
      geometry.edges.forEach(([a, b], index) => {
        if (!selectedEdges.has(`${brush.id}:${index}`)) return;
        const pa = projectWorld(previewPoint(a)), pb = projectWorld(previewPoint(b));
        ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y);
      });
      ctx.stroke();
    }
    if (selected) {
      const size = 7 / camera.zoom;
      for (const [index, vertex] of (brushMode === 'edge' ? [] : geometry.vertices).entries()) {
        ctx.fillStyle = brushMode === 'vertex' && !vertices.has(`${brush.id}:${index}`) ? '#777777' : '#ffffff';
        const projected = projectWorld(previewPoint(vertex));
        ctx.fillRect(projected.x - size / 2, projected.y - size / 2, size, size);
      }
      if (selection.kind === 'brush' && !drag) {
        ctx.fillStyle = '#ffe08a';
        const gripSize = 8 / camera.zoom;
        for (const grip of brushGrips(brush)) {
          ctx.fillRect(grip.u - gripSize / 2, grip.v - gripSize / 2, gripSize, gripSize);
        }
      }
    }
  }
  if (clipDraft) {
    ctx.strokeStyle = '#ff655b';
    ctx.lineWidth = 2 / camera.zoom;
    const points = clipDraft.points;
    if (points.length >= 2) {
      ctx.beginPath();
      ctx.moveTo(points[0].u, points[0].v); ctx.lineTo(points[1].u, points[1].v);
      // The plane extends past the drawn segment so it reads as a cut, not a line.
      ctx.stroke();
    }
    ctx.fillStyle = '#ff655b';
    for (const point of points) {
      ctx.beginPath(); ctx.arc(point.u, point.v, 4 / camera.zoom, 0, Math.PI * 2); ctx.fill();
    }
    if (clipDraft.hover) {
      const { u, v } = clipDraft.hover;
      if (points.length === 1) {
        ctx.setLineDash([6 / camera.zoom, 4 / camera.zoom]);
        ctx.beginPath(); ctx.moveTo(points[0].u, points[0].v); ctx.lineTo(u, v); ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  }
}
function drawMap() {
  const { width, height, ratio } = resizeMap();
  if (!width || !height) return;
  const hiddenWorldLayers = new Set(worldLayers(project).filter(layer => !layer.visible).map(layer => layer.id));
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(camera.zoom, camera.zoom);
  ctx.translate(-camera.x, -camera.y);
  const selectedSectors = new Set(selectedSectorIds());
  for (const sector of mapSectors) {
    if (hiddenWorldLayers.has(sector.worldLayerId)) continue;
    const selected = selectedSectors.has(sector.id);
    if (mapProjection === 'xy') {
      ctx.beginPath();
      for (const ring of sector.rings) {
        ring.forEach((vertex, index) => {
          const p = viewPoint(vertex.x, vertex.y, sector.floorHeight || 0);
          index ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y);
        });
        ctx.closePath();
      }
      ctx.fillStyle = selected ? '#4179aa70' : `rgba(150,170,195,${sector.light / 255 * .07})`;
      ctx.fill('evenodd');
    } else {
      ctx.fillStyle = selected ? '#4179aa55' : `rgba(150,170,195,${sector.light / 255 * .035})`;
      ctx.strokeStyle = selected ? '#d4c28e' : '#707880';
      ctx.lineWidth = 1 / camera.zoom;
      for (const ring of sector.rings) {
        for (let index = 0; index < ring.length; index++) {
          const a = ring[index], b = ring[(index + 1) % ring.length];
          const pa = mapProjection === 'xz' ? { x: a.x, y: sector.floorHeight || 0 } : { x: a.y, y: sector.floorHeight || 0 };
          const pb = mapProjection === 'xz' ? { x: b.x, y: sector.floorHeight || 0 } : { x: b.y, y: sector.floorHeight || 0 };
          const ta = { x: pa.x, y: sector.ceilingHeight || 128 }, tb = { x: pb.x, y: sector.ceilingHeight || 128 };
          ctx.beginPath();
          ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.lineTo(tb.x, tb.y); ctx.lineTo(ta.x, ta.y); ctx.closePath();
          ctx.fill(); ctx.stroke();
        }
      }
    }
  }
  const left = camera.x - width / 2 / camera.zoom, top = camera.y - height / 2 / camera.zoom;
  let grid = Number($('grid').value);
  while (grid * camera.zoom < 16) grid *= 2;
  ctx.strokeStyle = '#656565'; ctx.lineWidth = 1 / camera.zoom; ctx.beginPath();
  for (let x = Math.floor(left / grid) * grid; x < left + width / camera.zoom; x += grid) { ctx.moveTo(x, top); ctx.lineTo(x, top + height / camera.zoom); }
  for (let y = Math.floor(top / grid) * grid; y < top + height / camera.zoom; y += grid) { ctx.moveTo(left, y); ctx.lineTo(left + width / camera.zoom, y); }
  ctx.stroke();
  if (drag?.kind === 'marquee') {
    const left = Math.min(drag.start.x, drag.end.x), right = Math.max(drag.start.x, drag.end.x);
    const top = Math.min(drag.start.y, drag.end.y), bottom = Math.max(drag.start.y, drag.end.y);
    ctx.fillStyle = 'rgba(212,194,142,0.12)';
    ctx.fillRect(left, top, right - left, bottom - top);
    ctx.strokeStyle = '#d4c28e';
    ctx.lineWidth = 1 / camera.zoom;
    ctx.setLineDash([5 / camera.zoom, 4 / camera.zoom]);
    ctx.strokeRect(left, top, right - left, bottom - top);
    ctx.setLineDash([]);
  }
  let display = project;
  if (drag?.kind === 'move') {
    // Display-only overlay during a 2D drag: only the map changes, and a waypoint drag only
    // moves the path it belongs to. A route or a set of objects slides as a whole, so the
    // overlay shows all of them moving and not only the one that was grabbed.
    display = { ...project, map: structuredClone(project.map), paths: structuredClone(project.paths || []) };
    const { kind, id, pathId } = drag.selection;
    const shift = { x: drag.end.x - drag.start.x, y: drag.end.y - drag.start.y };
    if (kind === 'path') {
      const routes = selectedPathIds();
      for (const target of routes.length > 1 && routes.includes(id) ? routes : [id]) {
        const path = display.paths.find(item => item.id === target);
        for (const point of path?.points || []) { point.x += shift.x; point.y += shift.y; }
      }
    } else if (kind === 'pathPoint') {
      const item = display.paths.find(path => path.id === pathId)?.points.find(point => point.id === id);
      if (item) { item.x += shift.x; item.y += shift.y; }
    } else {
      const group = kind === 'entity' ? selectedEntityIds() : [];
      const ids = group.length > 1 && group.includes(id) ? group : [id];
      for (const target of ids) {
        const item = (kind === 'entity' ? display.map.entities : display.map.vertices).find(value => value.id === target);
        if (item) { item.x += shift.x; item.y += shift.y; }
      }
    }
  }
  for (const wall of wallSegments(display)) {
    if (hiddenWorldLayers.has(project.map.walls.find(item => item.id === wall.id)?.worldLayerId)) continue;
    ctx.strokeStyle = selection?.id === wall.id ? '#ffffff' : wall.color;
    ctx.lineWidth = (selection?.id === wall.id ? 4 : 2) / camera.zoom;
    ctx.setLineDash(wall.solid ? [] : [6 / camera.zoom, 5 / camera.zoom]);
    const a = viewPoint(wall.start.x, wall.start.y, 0), b = viewPoint(wall.end.x, wall.end.y, 0);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    if (mapProjection !== 'xy') {
      const height = project.map.walls.find(item => item.id === wall.id)?.height || 128;
      const ta = viewPoint(wall.start.x, wall.start.y, height), tb = viewPoint(wall.end.x, wall.end.y, height);
      ctx.beginPath(); ctx.moveTo(ta.x, ta.y); ctx.lineTo(tb.x, tb.y); ctx.stroke();
    }
  }
  ctx.setLineDash([]);
  // Brushes are authored on top of the imported level, so they are painted after it: a box the
  // mapper just drew must not disappear under the sector fill beneath it.
  drawBrushes2d(hiddenWorldLayers);
  if (geometryCutActive()) {
    const preview = cutTool.preview();
    ctx.strokeStyle = '#ff655b'; ctx.lineWidth = 2 / camera.zoom; ctx.beginPath();
    for (const [a, b] of preview.segments) { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }
    ctx.stroke();
    ctx.fillStyle = '#ff655b';
    for (const point of preview.points || []) {
      ctx.beginPath(); ctx.arc(point.x, point.y, 3 / camera.zoom, 0, Math.PI * 2); ctx.fill();
    }
    if (preview.point) {
      const point = preview.point;
      ctx.strokeStyle = ['vertex', 'close'].includes(point.kind) ? '#78e8f4' : point.kind === 'edge' ? '#ffd34d' : '#ffffff';
      ctx.beginPath(); ctx.arc(point.x, point.y, 6 / camera.zoom, 0, Math.PI * 2); ctx.stroke();
    }
  }
  // Paths are drawn as the curve that will be walked, sampled by the same function the engine
  // uses, so a waypoint's curvature reads the same here as it will in play.
  for (const path of display.paths || []) {
    const isSelected = selection?.kind === 'path' && selection.id === path.id;
    const samples = samplePath(path);
    if (samples.length > 1) {
      ctx.strokeStyle = isSelected ? '#ffffff' : '#b18cff';
      ctx.lineWidth = 2.5 / camera.zoom;
      ctx.beginPath();
      samples.forEach((sample, index) => {
        const p = viewPoint(sample.x, sample.y, sample.z || 0);
        index ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y);
      });
      ctx.stroke();
    }
    for (const point of path.points) {
      const active = selection?.kind === 'pathPoint' && selection.id === point.id && selection.pathId === path.id;
      const size = (active ? 8 : 5) / camera.zoom;
      ctx.fillStyle = active ? '#ffffff' : '#b18cff';
      const p = viewPoint(point.x, point.y, point.z || 0);
      ctx.fillRect(p.x - size / 2, p.y - size / 2, size, size);
      // A closed route shows where it rejoins, which is the whole difference between the two.
      if (path.closed && path.points.length > 2) {
        const first = path.points[0];
        ctx.strokeStyle = '#b18cff'; ctx.lineWidth = 1 / camera.zoom;
        ctx.beginPath(); ctx.arc(first.x, first.y, 10 / camera.zoom, 0, Math.PI * 2); ctx.stroke();
      }
    }
  }
  if (camera.zoom > .18) for (const vertex of display.map.vertices) {
    const size = (selection?.id === vertex.id ? 7 : 4) / camera.zoom;
    ctx.fillStyle = selection?.id === vertex.id ? '#ffffff' : '#95abc0';
    const p = viewPoint(vertex.x, vertex.y, sectorAt(mapSectors, vertex.x, vertex.y)?.floorHeight || 0);
    ctx.fillRect(p.x - size / 2, p.y - size / 2, size, size);
  }
  const marked = new Set(selectedEntityIds());
  for (const entity of display.map.entities) {
    if (hiddenWorldLayers.has(entity.worldLayerId)) continue;
    // A zone is a volume with no artwork, so in the map it is drawn as its footprint — a
    // translucent plate with a dashed edge — rather than as the dot every other object gets.
    if (entity.type === 'zone') {
      const area = { ...ZONE_AREA, ...entity.area };
      const halfWidth = (area.shape === 'box' ? area.width : area.radius * 2) / 2;
      const halfDepth = (area.shape === 'box' ? area.depth : area.radius * 2) / 2;
      const isSelected = marked.has(entity.id);
      // The footprint is drawn in the object's own frame, because that is the frame the rule
      // tests the player against.
      ctx.save();
      const zonePoint = viewPoint(entity.x, entity.y,
        entity.z ?? (sectorAt(mapSectors, entity.x, entity.y)?.floorHeight || 0) + (entity.elevation || 0));
      ctx.translate(zonePoint.x, zonePoint.y);
      ctx.rotate((Number(entity.angle) || 0) * Math.PI / 180);
      ctx.fillStyle = isSelected ? 'rgba(92,225,198,0.42)' : 'rgba(92,225,198,0.20)';
      ctx.fillRect(-halfWidth, -halfDepth, halfWidth * 2, halfDepth * 2);
      ctx.strokeStyle = isSelected ? '#ffffff' : entityColors.zone;
      ctx.lineWidth = 1.5 / camera.zoom;
      ctx.setLineDash([6 / camera.zoom, 4 / camera.zoom]);
      ctx.strokeRect(-halfWidth, -halfDepth, halfWidth * 2, halfDepth * 2);
      ctx.setLineDash([]);
      if (isSelected) {
        // Eight grips: a corner forms both sides, an edge forms one, which is the same "one side
        // at a time" the 3D Form tool does.
        const size = 8 / camera.zoom;
        for (const [gx, gy] of zoneGrips(halfWidth, halfDepth)) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(gx - size / 2, gy - size / 2, size, size);
        }
      }
      if (camera.zoom > .25) {
        ctx.font = `${10 / camera.zoom}px system-ui`;
        ctx.fillStyle = entityColors.zone;
        ctx.fillText(entity.name, -halfWidth, -halfDepth - 4 / camera.zoom);
      }
      ctx.restore();
      continue;
    }
    const isMarked = marked.has(entity.id);
    ctx.fillStyle = entityColors[entity.type];
    ctx.strokeStyle = isMarked ? '#ffffff' : entityColors[entity.type];
    ctx.lineWidth = 2 / camera.zoom;
    const entityPoint = viewPoint(entity.x, entity.y,
      entity.z ?? (sectorAt(mapSectors, entity.x, entity.y)?.floorHeight || 0) + (entity.elevation || 0));
    ctx.beginPath(); ctx.arc(entityPoint.x, entityPoint.y, 7 / camera.zoom, 0, Math.PI * 2); ctx.fill();
    if (isMarked) { ctx.beginPath(); ctx.arc(entityPoint.x, entityPoint.y, 12 / camera.zoom, 0, Math.PI * 2); ctx.stroke(); }
    // Which way the player start looks is part of the map and nothing else says it: the marker is a
    // heading arrow with a head, so a start facing north cannot be mistaken for one facing east.
    // A faced model gets the same arrow *while it is selected*, because the angle is then the
    // direction its nose points and that is the line the author checks the body against — drawing
    // one on every faced object buried the map in arrows nobody asked to see.
    if (entity.type === 'player') drawFacingArrow(ctx, entity, entityColors.player, camera.zoom);
    else if (hasModelFacing(entity) && selection?.kind === 'entity' && selection.id === entity.id)
      drawFacingArrow(ctx, entity, '#ff9d5c', camera.zoom);
    if (camera.zoom > .25) {
      ctx.font = `${10 / camera.zoom}px system-ui`; ctx.fillText(entity.name, entity.x + 12 / camera.zoom, entity.y + 4 / camera.zoom);
    }
  }
  if (drag?.kind === 'room') {
    ctx.strokeStyle = '#70ddba'; ctx.lineWidth = 2 / camera.zoom;
    ctx.strokeRect(drag.start.x, drag.start.y, drag.end.x - drag.start.x, drag.end.y - drag.start.y);
  }
  ctx.restore();
}
/**
 * A heading arrow with a head, in map space.
 *
 * The 2D view draws objects as dots, so which way one faces would otherwise only be visible in 3D —
 * and a heading is exactly what a route depends on. It follows the artwork (`noseAngle`), so a model
 * that declares how far its own forward is turned from east is drawn along its nose rather than
 * along the number in its Angle field.
 */
function drawFacingArrow(ctx, entity, colour, zoom) {
  const angle = noseAngle(entity) * Math.PI / 180;
  const reach = 26 / zoom, head = 9 / zoom, spread = Math.PI * .82;
  const tipX = entity.x + Math.cos(angle) * reach, tipY = entity.y + Math.sin(angle) * reach;
  ctx.strokeStyle = colour; ctx.fillStyle = colour;
  ctx.lineWidth = 2 / zoom;
  ctx.beginPath(); ctx.moveTo(entity.x, entity.y); ctx.lineTo(tipX, tipY); ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(tipX + Math.cos(angle + spread) * head, tipY + Math.sin(angle + spread) * head);
  ctx.lineTo(tipX + Math.cos(angle - spread) * head, tipY + Math.sin(angle - spread) * head);
  ctx.closePath(); ctx.fill();
}
// Ctrl+C / Ctrl+V on the selected objects. The copy is the whole object — properties, texture or
// model, physics, ramp numbers, script variables — and a copied group comes back as a group, so
// pasting reproduces what the mapper built rather than a pile of look-alikes.
let clipboardEntities = null;
let clipboardSceneData = null;
let pointerMapPoint = null;
// The last press in client pixels, which is where a picker opened from a menu should appear.
const pointerClient = { x: 40, y: 40 };
document.addEventListener('pointerdown', event => { pointerClient.x = event.clientX; pointerClient.y = event.clientY; }, true);
function copySelectedEntities() {
  const entities = selectedEntities();
  if (!entities.length) return false;
  if (entities.some(entity => entity.type === 'player')) {
    status('The player start cannot be copied; a level has one', true);
    return false;
  }
  clipboardEntities = entities.map(entity => structuredClone(entity));
  clipboardSceneData = structuredClone({ groups: entityGroups(project), events: project.events, joints: project.map.joints || [] });
  status(entities.length === 1 ? `${entities[0].name} copied` : `${entities.length} objects copied`);
  return true;
}
function pasteEntities() {
  if (!clipboardEntities?.length) return false;
  const point = (sceneMode === '3d' ? sceneEditor?.pointUnderPointer?.() : null) || pointerMapPoint;
  let ids = [];
  try {
    edit(next => {
      const { entities, events, joints } = cloneEntitiesForPaste(next, clipboardEntities, point ? snap(point) : null, clipboardSceneData);
      next.map.entities.push(...entities);
      next.events.push(...events);
      if (joints.length) next.map.joints = [...(next.map.joints || []), ...joints];
      ids = entities.map(entity => entity.id);
    }, clipboardEntities.length === 1 ? `${clipboardEntities[0].name} copy pasted` : `${clipboardEntities.length} objects pasted`);
  } catch (error) { status(error.message, true); return false; }
  if (ids.length) {
    multiSelection = ids;
    selection = { kind: 'entity', id: ids[0] };
    lastPrimarySelection = ids[0];
  }
  render();
  return true;
}
function duplicateSelectedEntities() {
  const entities = selectedEntities();
  if (!entities.length) {
    status('Select objects to duplicate', true);
    return false;
  }
  if (entities.some(entity => entity.type === 'player')) {
    status('The player start cannot be duplicated', true);
    return false;
  }
  const grid = Number($('grid').value);
  let ids = [];
  try {
    edit(next => {
      const sceneData = structuredClone({ groups: entityGroups(project), events: project.events, joints: project.map.joints || [] });
      const source = entities.map(entity => structuredClone(entity));
      const point = snap({ x: entities[0].x + grid, y: entities[0].y + grid });
      const result = cloneEntitiesForPaste(next, source, point, sceneData);
      next.map.entities.push(...result.entities);
      next.events.push(...result.events);
      if (result.joints.length) next.map.joints = [...(next.map.joints || []), ...result.joints];
      ids = result.entities.map(entity => entity.id);
    }, `${entities.length} object${entities.length === 1 ? '' : 's'} duplicated`);
  } catch (error) { status(error.message, true); return false; }
  multiSelection = ids;
  multiSelectionKind = ids.length ? 'entity' : null;
  selection = ids.length ? { kind: 'entity', id: ids[0] } : null;
  lastPrimarySelection = ids.length ? ids[0] : null;
  render();
  return true;
}
/**
 * Puts a material on what the mapper has selected.
 *
 * A brush face is a face; a wall is its front side's middle section, which is the surface a texture
 * is normally painted on. Anything else gets the panel's own message rather than a silent no-op.
 */
function applyMaterialToSelection(materialId) {
  const target = selection?.kind === 'brushFace'
    ? { kind: 'brushFace', brushId: selection.id, faceIndex: selection.face ?? 0 }
    : selection?.kind === 'wall'
      ? { kind: 'wallSide', wallId: selection.id, side: 'right', part: 'middle' }
      : null;
  if (!target) return false;
  const targets = target.kind === 'brushFace'
    ? selectedBrushFaces().map(face => ({ kind: 'brushFace', ...face })) : [target];
  edit(next => {
    for (const item of targets) assignMaterial(next, materialId, item);
  }, 'Material applied');
  return true;
}
function alignSelectedEntities() {
  const entities = selectedEntities();
  if (!entities.length) { status('Select objects to align', true); return; }
  const x = Math.min(...entities.map(entity => entity.x));
  edit(next => {
    const ids = new Set(entities.map(entity => entity.id));
    for (const entity of next.map.entities) if (ids.has(entity.id) && entity.type !== 'player') entity.x = x;
  }, `${entities.length} object${entities.length === 1 ? '' : 's'} aligned left`);
}
function alignMenuItems() {
  const ids = selectedEntityIds();
  if (!ids.length) return [{ label: 'Select objects to align', disabled: true }];
  return [
    ...[
      ['left', 'Align left'], ['right', 'Align right'], ['top', 'Align top'], ['bottom', 'Align bottom'],
      ['centerX', 'Center horizontally'], ['centerY', 'Center vertically'],
    ].map(([mode, label]) => ({ label, run: () => edit(next => { alignWorldSelection(next, ids, mode); }, label) })),
    { separator: true },
    { label: 'Distribute horizontally', run: () => edit(next => { distributeWorldSelection(next, ids, 'x'); }, 'Objects distributed horizontally') },
    { label: 'Distribute vertically', run: () => edit(next => { distributeWorldSelection(next, ids, 'y'); }, 'Objects distributed vertically') },
    { separator: true },
    { label: 'Flip horizontally', run: () => edit(next => { flipWorldSelection(next, ids, 'x'); }, 'Objects flipped horizontally') },
    { label: 'Flip vertically', run: () => edit(next => { flipWorldSelection(next, ids, 'y'); }, 'Objects flipped vertically') },
  ];
}
/** Brush actions, the TrenchBroom way: they live where the brush was right-clicked. */
function brushMenuItems(brush) {
  const others = (project.map.brushes || []).filter(item => item.id !== brush.id);
  return [
    { label: 'Select brush', run: () => { selection = { kind: 'brush', id: brush.id }; brushMode = 'object'; render(); } },
    { label: 'Select faces', hint: 'Edit one face: texture, offsets and push along its normal', run: () => {
      selection = { kind: 'brush', id: brush.id }; setBrushMode('face');
      status('Face mode: click a face to select it, drag to move it along its normal.');
    } },
    { label: 'Select corners', run: () => {
      selection = { kind: 'brush', id: brush.id }; setBrushMode('vertex');
      status('Corner mode: drag a corner to reshape the brush.');
    } },
    { label: 'Select edges', run: () => {
      selection = { kind: 'brush', id: brush.id }; setBrushMode('edge');
      status('Edge mode: click or drag an edge to reshape the brush.');
    } },
    { label: brushMode === 'face' ? 'Select all faces' : brushMode === 'vertex' ? 'Select all corners' : brushMode === 'edge' ? 'Select all edges' : 'Select all brushes', hint: 'Ctrl+A',
      run: () => brushMode === 'object' ? selectAllBrushes() : selectBrushComponents() },
    { label: brushMode === 'face' ? 'Invert face selection' : brushMode === 'vertex' ? 'Invert corner selection' : brushMode === 'edge' ? 'Invert edge selection' : 'Invert brush selection', hint: 'Ctrl+I',
      run: () => brushMode === 'object' ? selectAllBrushes(true) : selectBrushComponents(true) },
    ...(selection?.kind === 'brushFace' ? [{ label: 'Extrude selected faces…', hint: 'Shift+E',
      run: guard(extrudeSelectedFaces) }, { label: 'Inset selected faces', hint: 'Shift+I', run: guard(insetSelectedFaces) },
    { label: 'Invert selected faces', run: guard(invertSelectedFaces) }, { label: 'Mesh knife…', run: guard(startMeshKnife) }] : []),
    ...(selection?.kind === 'brushEdge' ? [{ label: 'Loop cut', hint: 'Shift+R', run: guard(loopCutSelectedEdge) },
      { label: 'Knife: cut between edges', run: guard(knifeSelectedEdges) }] : []),
    ...(selection?.kind === 'brushVertex' ? [{ label: 'Create face', hint: 'Shift+F', run: guard(createFaceFromCorners) },
      { label: 'Knife: split face between corners', run: guard(knifeSelectedCorners) }] : []),
    { separator: true },
    { label: 'Clip\u2026', hint: 'Draw two points in a 2D view; Enter clips, Shift+Enter splits', run: () => startClip(brush.id) },
    { label: 'Knife: split with a line\u2026', hint: 'Draw two points in a 2D view; Enter splits', run: () => startClip(brush.id, true) },
    { label: 'Hollow\u2026', hint: `Keep ${Number($('grid').value)}-unit walls`, run: () => { selection = { kind: 'brush', id: brush.id }; hollowSelectedBrush(); } },
    { label: `Merge ${Math.max(1, selectedBrushIds().length)} brushes`, disabled: selectedBrushIds().length < 2, run: () => {
      mergeSelectedBrushes();
    } },
    { label: 'Subtract another brush', disabled: selectedBrushIds().length < 2, run: () => {
      subtractSelectedBrush(brush.id);
    } },
    { separator: true },
    { label: 'Duplicate', run: () => { duplicateSelectedBrush(); } },
    { label: brush.locked ? 'Unlock brush' : 'Lock brush', run: () => {
      // Locking is a set action too: a mapper who selected ten brushes to protect them meant ten.
      const ids = selectedBrushIds();
      const targets = ids.length ? ids : [brush.id];
      const locked = !brush.locked;
      edit(next => {
        for (const id of targets) {
          const target = next.map.brushes.find(item => item.id === id);
          if (target) target.locked = locked;
        }
      }, targets.length > 1 ? `${targets.length} brushes ${locked ? 'locked' : 'unlocked'}` : `Brush ${locked ? 'locked' : 'unlocked'}`);
    } },
    // A mapper's "passthrough object": the brush stays where it is and is drawn, but nothing is in
    // its way any more — not a step, not a bullet, not a monster's line of sight.
    { label: 'Solid: blocks movement, shots and sight', checked: !brush.passable, run: () => edit(next => {
      const target = next.map.brushes.find(item => item.id === brush.id);
      target.passable = !brush.passable;
    }, brush.passable ? 'Brush is solid again' : 'Brush is passable: walk, shoot and see through it') },
    // The opposite of the line above: nothing is drawn, everything still collides. It is a set
    // action like Lock, so ten selected brushes become ten clip volumes in one click.
    { label: 'Invisible in game: not drawn, still solid', checked: !isInvisibleBrush(brush),
      run: () => setSelectedBrushesVisible(isInvisibleBrush(brush)) },
    // The look of the shader this brush is drawn with, one click from the brush itself. A water
    // body's waves are part of its shape, and hunting the Environment tab for the dials while the
    // water is on screen was the wrong way round.
    ...(brush.shaderId || isWaterBrush(brush) ? [{
      label: isWaterBrush(brush) ? 'Water look\u2026' : 'Shader look\u2026',
      hint: 'Dials for the shader on this brush',
      run: () => openShaderLook(brush.shaderId || ''),
    }] : []),
    // What the brush *is*, and what draws it. Both live here because both are things a mapper
    // decides while looking at the brush, not while hunting through a panel.
    { label: 'Brush type', submenu: [
      { label: 'Solid: blocks movement, shots and sight', checked: !isWaterBrush(brush), run: () => {
        selection = { kind: 'brush', id: brush.id }; setSelectedBrushKind('solid');
      } },
      { label: 'Water body: swim, float and sink in it', checked: isWaterBrush(brush), run: () => {
        selection = { kind: 'brush', id: brush.id }; setSelectedBrushKind('water');
      } },
    ] },
    { label: 'Shader', submenu: [
      { label: 'No shader', checked: !brush.shaderId, run: () => edit(next => {
        delete next.map.brushes.find(item => item.id === brush.id).shaderId;
      }, 'Brush shader removed') },
      ...(project.shaders || []).map(shader => ({ label: shader.name, checked: brush.shaderId === shader.id,
        run: () => edit(next => { next.map.brushes.find(item => item.id === brush.id).shaderId = shader.id; },
          `Shader ${shader.name} applied`) })),
    ] },
    { label: 'Move to layer', submenu: worldLayers(project).map(layer => ({
      label: layer.name, run: () => edit(next => {
        next.map.brushes.find(item => item.id === brush.id).layerId = layer.id;
      }, 'Brush moved to layer'),
    })) },
    { separator: true },
    { label: 'Delete brush', danger: true, run: () => edit(next => { removeBrushes(next, [brush.id]); }, 'Brush deleted') },
  ];
}
/** Brush tools offered on empty space, where a mapper with no selection goes to start one. */
function brushCreateMenuItems() {
  return [
    { label: 'Draw box brush', hint: 'Drag in a 2D view or the 3D view', run: () => {
      $('tool').value = 'room'; $('tool').dispatchEvent(new Event('change'));
      status('Box brush: drag in the 2D or 3D view to create a brush.');
    } },
    { label: 'Draw wedge brush', run: () => {
      $('tool').value = 'wedge'; $('tool').dispatchEvent(new Event('change'));
      status('Wedge brush: drag in the 2D or 3D view to create a triangular brush.');
    } },
    { label: 'Draw water body', hint: 'A box brush that becomes a volume of water', run: () => {
      pendingBrushKind = 'water';
      $('tool').value = 'room'; $('tool').dispatchEvent(new Event('change'));
      status('Water body: drag in the 2D or 3D view. The brush becomes the water volume, top face = water line.');
    } },
    { label: 'Frame the level', run: () => { fitMap(); mapNeedsDraw = true; } },
    { label: 'Bake this level to 3D (GLB)\u2026', run: guard(downloadBakedWorld) },
    { label: 'Layers\u2026', run: guard(renderWorldLayers) },
  ];
}
function groupSelection() {
  const ids = selectedEntityIds();
  if (ids.length === 1) {
    const entity = project.map.entities.find(item => item.id === ids[0]);
    const group = groupOf(project, entity);
    if (group) {
      edit(next => { ungroup(next, group.id); }, 'Objects ungrouped');
      return;
    }
  }
  if (ids.length < 2) { status('Select at least two objects to group, or select a group to ungroup', true); return; }
  edit(next => { groupEntities(next, ids, { name: 'World group' }); }, 'Objects grouped');
}
function toggleLockSelection() {
  const ids = selectedEntityIds();
  if (!ids.length) { status('Select objects before locking', true); return; }
  const locked = new Set(project.worldLockedEntityIds || []);
  edit(next => {
    if (ids.every(id => locked.has(id))) unlockWorldEntities(next, ids);
    else lockWorldEntities(next, ids);
  }, ids.every(id => locked.has(id)) ? 'Objects unlocked' : 'Objects locked');
}
function renderWorldLayers() {
  const browser = $('world-layer-browser'), list = $('world-layer-list');
  browser.hidden = false;
  list.replaceChildren();
  for (const layer of worldLayers(project)) {
    const row = document.createElement('div');
    row.className = 'world-layer-row';
    const name = document.createElement('input');
    name.type = 'text'; name.value = layer.name;
    name.addEventListener('change', () => edit(next => { setWorldLayer(next, layer.id, { name: name.value }); }, 'World layer renamed'));
    // The row is drawn from the project as it was when the browser opened, and `edit` replaces the
    // project with a fresh clone: reading `layer.visible` inside the handler toggled a stale copy,
    // so hiding a layer could never be undone and the label never followed either.
    const live = () => worldLayers(project).find(item => item.id === layer.id) || layer;
    const visible = make('button', layer.visible ? 'Visible' : 'Hidden');
    visible.addEventListener('click', () => {
      edit(next => { setWorldLayer(next, layer.id, { visible: !live().visible }); }, 'World layer visibility changed');
      renderWorldLayers();
    });
    const locked = make('button', layer.locked ? 'Locked' : 'Open');
    locked.addEventListener('click', () => {
      edit(next => { setWorldLayer(next, layer.id, { locked: !live().locked }); }, 'World layer lock changed');
      renderWorldLayers();
    });
    // How the layer is drawn: the manual's parallax pair, its depth, its opacity, and whether it
    // is an interface layer. A number field per property, so a value can be typed exactly.
    const numbers = make('div', undefined, 'world-layer-numbers');
    const numberField = (label, key, step, min, max, fallback) => {
      const input = document.createElement('input');
      input.type = 'number'; input.step = step; input.min = min; input.max = max;
      input.value = String(live()[key] ?? fallback);
      input.title = label;
      input.setAttribute('aria-label', `${label} for ${layer.name}`);
      input.addEventListener('change', () => {
        edit(next => setWorldLayer(next, layer.id, { [key]: Number(input.value) }), `${label} updated`);
        renderWorldLayers();
      });
      return input;
    };
    numbers.append(numberField('Parallax X', 'parallaxX', '0.05', 0, 4, 1),
      numberField('Parallax Y', 'parallaxY', '0.05', 0, 4, 1),
      numberField('Elevation', 'elevation', '8', -32768, 32768, 0),
      numberField('Opacity', 'opacity', '0.05', 0, 1, 1),
      numberField('Scroll X', 'scrollX', '8', -65536, 65536, 0),
      numberField('Scroll Y', 'scrollY', '8', -65536, 65536, 0),
      numberField('Scale', 'scale', '0.05', 0.05, 16, 1));
    const blend = document.createElement('select');
    for (const mode of LAYER_BLEND_MODES) {
      const option = document.createElement('option');
      option.value = mode; option.textContent = mode;
      blend.append(option);
    }
    blend.value = live().blend || 'normal';
    blend.title = 'Blend mode';
    blend.setAttribute('aria-label', `Blend mode for ${layer.name}`);
    blend.addEventListener('change', () => {
      edit(next => setWorldLayer(next, layer.id, { blend: blend.value }), 'Layer blend mode changed');
      renderWorldLayers();
    });
    numbers.append(blend);
    const ui = make('button', live().ui ? 'As interface' : 'In the world');
    ui.addEventListener('click', () => {
      edit(next => setWorldLayer(next, layer.id, { ui: !live().ui }), 'Layer interface mode changed');
      renderWorldLayers();
    });
    row.append(name, visible, locked, ui, numbers);
    list.append(row);
  }
  const create = make('button', '+ Create layer');
  create.addEventListener('click', () => edit(next => { createWorldLayer(next, `Layer ${worldLayers(next).length}`); }, 'World layer created'));
  list.append(create);
  browser.open = true;
}
function downloadBakedWorld() {
  try {
    const bytes = bakeWorldGlb(project);
    const blob = new Blob([bytes], { type: 'model/gltf-binary' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${(project.title || 'level').replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'level'}-baked.glb`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    status('Level baked to standalone GLB. The editable source project remains unchanged.');
  } catch (error) { status(`World bake failed: ${error.message}`, true); }
}
// F1 is the manual, in every editor that has one, and it works wherever the pointer is — a mapper
// looking for the documentation should not have to know where the button lives. `preventDefault`
// keeps Chromium's own help window out of the way.
document.addEventListener('keydown', event => {
  if (event.code !== 'F1' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
  event.preventDefault();
  openEngineDocs();
});
document.addEventListener('keydown', event => {
  if (event.defaultPrevented) return;
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
  const target = event.target;
  // Typing in a field is the browser's clipboard and undo, not the editor's.
  if (target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  if (runtime && $('play-dialog').open) return;
  // Ctrl+Z and Ctrl+Shift+Z (or Ctrl+Y) are the undo and redo every other editor offers, and
  // they go through the toolbar buttons so the history is touched in one place only.
  if (event.code === 'KeyZ' || event.code === 'KeyY') {
    const button = $(event.code === 'KeyY' || event.shiftKey ? 'redo' : 'undo');
    if (button.disabled) return;
    event.preventDefault();
    button.click();
    return;
  }
  const brushSelection = ['brush', 'brushFace', 'brushVertex', 'brushEdge'].includes(selection?.kind)
    || (!selection && brushMode === 'object' && (event.target === canvas || event.target === $('scene-3d'))
      && (project?.map?.brushes || []).length > 0);
  if (!event.shiftKey && ['KeyA', 'KeyI'].includes(event.code) && !$('map-panel').hidden
    && selection?.kind === 'sector' && !document.querySelector('dialog[open], .text-prompt')) {
    event.preventDefault();
    selectAllSectors(event.code === 'KeyI');
    return;
  }
  if (!event.shiftKey && ['KeyA', 'KeyI'].includes(event.code) && !$('map-panel').hidden
    && brushSelection && !document.querySelector('dialog[open], .text-prompt')) {
    event.preventDefault();
    if (brushMode === 'face' || brushMode === 'vertex' || brushMode === 'edge') selectBrushComponents(event.code === 'KeyI');
    else if (brushMode === 'object') selectAllBrushes(event.code === 'KeyI');
    return;
  }
  if (event.shiftKey || !['KeyC', 'KeyV', 'KeyD'].includes(event.code)) return;
  if (!$('timesheet-panel').hidden) {
    timesheetPanel.handleClipboardKey(event);
    return;
  }
  if (event.code === 'KeyD') {
    // Ctrl+D duplicates whatever is selected: a brush set was ignored here, so the shortcut did
    // nothing at all while the menu item next to it duplicated one brush.
    if (['brush', 'brushFace'].includes(selection?.kind)) { duplicateSelectedBrush(); event.preventDefault(); return; }
    if (duplicateSelectedEntities()) event.preventDefault();
    return;
  }
  if (event.code === 'KeyC') { if (copySelectedEntities()) event.preventDefault(); return; }
  if (pasteEntities()) event.preventDefault();
});
function hitTest(point) {
  const tolerance = 12 / camera.zoom;
  const locked = new Set(project.worldLockedEntityIds || []);
  const lockedLayers = new Set(worldLayers(project).filter(layer => layer.locked).map(layer => layer.id));
  const projected = (item, z = 0) => mapProjection === 'xz' ? { x: item.x, y: z }
    : mapProjection === 'yz' ? { x: item.y, y: z }
    : { x: item.x, y: item.y };
  const distanceTo = (item, z) => {
    const pointZ = point.z ?? (sectorAt(mapSectors, point.x, point.y)?.floorHeight || 0);
    const a = projected(item, z), b = projected(point, pointZ);
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  const entityHit = (item) => {
    const sector = sectorAt(mapSectors, item.x, item.y);
    const z = item.z ?? (item.elevation || 0) + (sector?.floorHeight || 0);
    return distanceTo(item, z) < tolerance;
  };
  // A waypoint is small and sits on top of the world, so it is tested before the objects
  // underneath it; otherwise a route through a room could never be selected.
  for (const path of project.paths || []) {
    const hit = path.points.find(item => distanceTo(item, item.z ?? 0) < tolerance * .6);
    if (hit) return { kind: 'pathPoint', id: hit.id, pathId: path.id };
  }
  const entity = project.map.entities.find(item => !locked.has(item.id) && !lockedLayers.has(item.worldLayerId) && entityHit(item));
  if (entity) return { kind: 'entity', id: entity.id };
  const view = viewCoordsOf(point);
  if (brushMode === 'vertex') {
    const corner = brushVertexAt(view);
    if (corner) return { kind: 'brushVertex', id: corner.brushId, index: corner.index };
  }
  if (brushMode === 'edge') {
    const edge = brushEdgeAt(view);
    if (edge) return { kind: 'brushEdge', id: edge.brushId, index: edge.index };
  }
  const vertex = project.map.vertices.find(item => distanceTo(item, sectorAt(mapSectors, item.x, item.y)?.floorHeight || 0) < tolerance * .7);
  if (vertex) return { kind: 'vertex', id: vertex.id };
  // Brushes sit above the old sector geometry: they are the thing the mapper is building, so a
  // click on one must not fall through to the wall or floor underneath it.
  const clickableBrushes = (project.map.brushes || []).filter(brush => brushLayerShown(brush) && !brush.locked);
  for (let index = clickableBrushes.length - 1; index >= 0; index--) {
    const brush = clickableBrushes[index];
    if (brushMode === 'face' || selection?.kind === 'brushFace') {
      const faceHit = brushFaceAt(view);
      if (faceHit?.brush.id === brush.id) return { kind: 'brushFace', id: brush.id, face: faceHit.faceIndex };
    }
    const geometry = brushGeometry(brush);
    const face = geometry.faces.find(face => face.points.length >= 3
      && pointInPolygon2d(view, face.points.map(projectWorld), 2 / camera.zoom));
    if (face) {
      if (brushMode === 'edge') {
        const edge = nearestBrushEdge(brush, view, face);
        if (edge) return { kind: 'brushEdge', id: brush.id, index: edge.index };
      }
      if (brushMode === 'vertex') {
        const nearest = face.points.reduce((best, vertex) => {
          const projected = projectWorld(vertex);
          const distance = Math.hypot(projected.x - view.x, projected.y - view.y);
          return !best || distance < best.distance ? { vertex, distance } : best;
        }, null);
        const corner = geometry.vertices.findIndex(vertex =>
          Math.hypot(...vertex.map((value, axis) => value - nearest.vertex[axis])) < 1e-4);
        if (corner >= 0) return { kind: 'brushVertex', id: brush.id, index: corner };
      }
      return { kind: 'brush', id: brush.id };
    }
  }
  const wall = wallSegments(project).find(item => {
    if (mapProjection === 'xy') return distanceToSegment(point.x, point.y, item.start, item.end) < tolerance * .6;
    const a = projected(item.start, 0), b = projected(item.end, 0);
    return distanceToSegment(point.x, point.z || 0, a, b) < tolerance * .6;
  });
  if (wall) return { kind: 'wall', id: wall.id };
  const sector = sectorAt(mapSectors, point.x, point.y);
  return sector ? { kind: 'sector', id: sector.id } : null;
}
function toggleMapHit(hit) {
  const entity = hit?.kind === 'entity' ? project.map.entities.find(item => item.id === hit.id) : null;
  if (entity) { selectObject(entity, true); return true; }
  if (['brush', 'brushFace', 'brushVertex', 'brushEdge'].includes(hit?.kind)) { selectBrushLike(hit, true); return true; }
  if (hit?.kind === 'sector') { selectSector(hit, true); return true; }
  if (hit?.kind === 'pathPoint') {
    const path = (project.paths || []).find(item => item.id === hit.pathId);
    const index = path ? path.points.findIndex(point => point.id === hit.id) : -1;
    selectPath(hit.pathId, true, { at: index >= 0 && path.points.length > 1 ? index / (path.points.length - 1) : .5 });
    return true;
  }
  return false;
}
canvas.addEventListener('contextmenu', event => event.preventDefault());
canvas.addEventListener('pointerdown', guard(event => {
  if (!project) return;
  canvas.focus();
  capturePointer(canvas, event.pointerId);
  const point = worldPoint(event);
  if (geometryCutActive() && event.button === 0) { cutTool.click(mapCutPoint(point)); return; }
  if ((event.ctrlKey || event.metaKey) && event.button === 0 && toolMode() !== 'select') {
    if (toggleMapHit(hitTest(point))) return;
  }
  if (!clipDraft && event.button === 0 && toolMode() === 'select' && (event.ctrlKey || event.metaKey || event.shiftKey)) {
    const hit = hitTest(point);
    if (event.ctrlKey || event.metaKey || ['brush', 'brushFace', 'brushVertex', 'brushEdge'].includes(hit?.kind)) {
      syncMultiSelection();
      const view = snapView(viewCoordsOf(point), event.altKey);
      drag = { kind: 'pendingMarquee', hit, start: { x: view.u, y: view.v }, end: { x: view.u, y: view.v },
        additive: event.shiftKey, previousKind: multiSelectionKind, previous: [...multiSelection],
        previousSelection: selection ? structuredClone(selection) : null, previousPrimary: lastPrimarySelection,
        clientX: event.clientX, clientY: event.clientY,
        brushScope: [...new Set([...(selection?.componentScope || []), ...selectedBrushIds()])] };
      return;
    }
  }
  if (event.button === 2 || event.button === 1) {
    // A right click is the other way out of Draw path, but only once it turns out to be a click:
    // panning the view to see where the next waypoint goes must not end the route.
    drag = { kind: 'pan', button: event.button, clientX: event.clientX, clientY: event.clientY, x: camera.x, y: camera.y,
      startX: event.clientX, startY: event.clientY, moved: false }; return;
  }
  const marqueeHit = toolMode() === 'select' && event.button === 0 ? hitTest(point) : null;
  if (!clipDraft && toolMode() === 'select' && event.button === 0 && (!marqueeHit || event.shiftKey && marqueeHit.kind === 'sector')) {
    syncMultiSelection();
    const view = snapView(viewCoordsOf(point), event.altKey);
    drag = { kind: 'marquee', start: { x: view.u, y: view.v }, end: { x: view.u, y: view.v },
      additive: event.shiftKey, previousKind: multiSelectionKind, previous: [...multiSelection],
      previousSelection: selection ? structuredClone(selection) : null, previousPrimary: lastPrimarySelection,
      clickSector: event.shiftKey && marqueeHit?.kind === 'sector' ? marqueeHit : null,
      clientX: event.clientX, clientY: event.clientY,
      brushScope: [...new Set([...(selection?.componentScope || []), ...selectedBrushIds()])] };
    mapNeedsDraw = true;
    return;
  }
  if (toolMode() === 'path') { addPathPoint(point); return; }
  if (toolMode() === 'room') { drag = { kind: 'room', start: snap(point), end: snap(point) }; return; }
  if (toolMode() === 'wedge') { drag = { kind: 'wedge', start: snap(point), end: snap(point) }; return; }
  if (toolMode() === 'entity') {
    const position = snap(point), type = $('entity-type').value;
    edit(next => {
      // The same elevation the 3D path computes: how far above the floor the click landed, in
      // grid steps. Using it without computing it threw "elevation is not defined" and the player
      // was never placed at all.
      const floor = sectorAt(mapSectors, position.x, position.y)?.floorHeight || 0;
      const grid = Number($('grid').value);
      const elevation = (point.z === undefined ? 0 : Math.round((point.z - floor) / grid) * grid);
      if (type === 'player') {
        const player = next.map.entities.find(entity => entity.type === 'player');
        Object.assign(player, position, { elevation });
        delete player.z;
      }
      else next.map.entities.push(newEntityOfType(type, position, { elevation }));
    }, `${type} placed`);
    return;
  }
  // Clip: two clicks define the plane; Enter cuts, Shift+Enter keeps both halves.
  if (clipDraft) {
    const view = snapView(viewCoordsOf(point), event.altKey);
    if (!clipDraft.points.length) {
      clipDraft.points.push(view);
      status(clipDraft.knife ? 'Knife: click the second point, then Enter to split.'
        : 'Clip: click the second point of the cutting line, then Enter to clip or Shift+Enter to split.');
    } else {
      clipDraft.points[1] = view;
      status(clipDraft.knife ? 'Knife line ready: Enter splits the brush, Escape cancels.'
        : 'Clip line ready: Enter clips the far side away, Shift+Enter keeps both halves, Escape cancels.');
    }
    mapNeedsDraw = true;
    return;
  }
  // A brush grip resizes one side; a corner of a brush drags that corner; a face drags along its
  // normal. These are the three edits TrenchBroom's brush tools offer.
  if (event.button === 0 && brushMode === 'object') {
    const grip = gripAt(viewCoordsOf(point));
    if (grip) {
      const brush = project.map.brushes.find(item => item.id === selection.id);
      const start = viewCoordsOf(point);
      drag = { kind: 'brushGrip', brushId: brush.id, grip, start, end: start, baseline: project };
      return;
    }
  }
  if (event.button === 0 && brushMode === 'edge') {
    const hit = hitTest(point);
    if (hit?.kind === 'brushEdge') {
      const brush = project.map.brushes.find(item => item.id === hit.id);
      const edge = brush && brushGeometry(brush).edges[hit.index];
      if (edge) {
        const next = { kind: 'brushEdge', id: hit.id, index: hit.index };
        syncMultiSelection();
        const key = selectionKey(next);
        if (multiSelectionKind === 'brushEdge' && multiSelection.includes(key)) {
          if (selection?.componentScope) next.componentScope = selection.componentScope;
          selection = next; lastPrimarySelection = key;
        } else { selection = next; syncMultiSelection(); }
        const edges = selectedBrushEdges();
        const points = edges.flatMap(target => {
          const item = project.map.brushes.find(value => value.id === target.brushId);
          return brushGeometry(item).edges[target.edgeIndex].map(point => ({ brushId: item.id, point }));
        });
        const midpoint = edge[0].map((value, axis) => (value + edge[1][axis]) / 2);
        drag = { kind: 'brushEdge', brushId: hit.id, index: hit.index, vertexPoint: midpoint,
          edges, points, start: viewCoordsOf(point), end: viewCoordsOf(point), baseline: project, fromFace: true };
        renderInspector(); mapNeedsDraw = true; return;
      }
    }
  }
  if (event.button === 0 && brushMode === 'vertex') {
    const hovered = hitTest(point);
    if (hovered?.kind === 'brush' && selection?.id !== hovered.id) {
      selection = { kind: 'brush', id: hovered.id };
    }
    const marker = brushVertexAt(viewCoordsOf(point));
    const brush = hovered?.kind === 'brushVertex' && project.map.brushes.find(item => item.id === hovered.id);
    const corner = marker || (brush && {
      brushId: brush.id, index: hovered.index, vertex: brushVertices(brush)[hovered.index],
    });
    if (corner) {
      const next = { kind: 'brushVertex', id: corner.brushId, index: corner.index };
      syncMultiSelection();
      const key = selectionKey(next);
      if (multiSelectionKind === 'brushVertex' && multiSelection.includes(key)) {
        if (selection?.componentScope) next.componentScope = selection.componentScope;
        selection = next;
        lastPrimarySelection = key;
      } else {
        selection = next;
        syncMultiSelection();
      }
      const vertices = selectedBrushVertices();
      const points = vertices.map(vertex => ({ ...vertex,
        point: brushVertices(project.map.brushes.find(brush => brush.id === vertex.brushId))[vertex.vertexIndex] }));
      drag = { kind: 'brushVertex', brushId: selection.id, index: corner.index, vertexPoint: corner.vertex,
        vertices, points, start: viewCoordsOf(point), end: viewCoordsOf(point), baseline: project,
        fromFace: !marker };
      renderInspector();
      mapNeedsDraw = true;
      return;
    }
  }
  if (event.button === 0 && (brushMode === 'face' || selection?.kind === 'brushFace')) {
    const faceHit = brushFaceAt(viewCoordsOf(point));
    if (faceHit) {
      const entry = brushGeometry(faceHit.brush).faces.find(item => item.index === faceHit.faceIndex);
      const plane = facePlane(entry);
      const next = { kind: 'brushFace', id: faceHit.brush.id, face: faceHit.faceIndex };
      syncMultiSelection();
      const key = selectionKey(next);
      if (multiSelectionKind === 'brushFace' && multiSelection.includes(key)) {
        if (selection?.componentScope) next.componentScope = selection.componentScope;
        selection = next;
        lastPrimarySelection = key;
      } else {
        selection = next;
        syncMultiSelection();
      }
      drag = { kind: 'brushFace', brushId: faceHit.brush.id, face: faceHit.faceIndex, plane,
        faces: selectedBrushFaces(), start: viewCoordsOf(point), end: viewCoordsOf(point), baseline: project, distance: 0 };
      renderInspector();
      mapNeedsDraw = true;
      return;
    }
  }
  // The grips of a selected zone resize it; they are drawn only while it is selected, so a press
  // that lands on one is unambiguous.
  const selectedZone = selection?.kind === 'entity' && !sceneInstanceOf(project, selection.id)
    && project.map.entities.find(entity => entity.id === selection.id && entity.type === 'zone');
  if (selectedZone) {
    const grip = zoneGripAt(point, selectedZone, 10 / camera.zoom);
    if (grip !== null) {
      const area = { ...ZONE_AREA, ...selectedZone.area };
      const round = area.shape !== 'box';
      const halfWidth = (round ? area.radius * 2 : area.width) / 2;
      const halfDepth = (round ? area.radius * 2 : area.depth) / 2;
      const [gx, gy] = zoneGrips(halfWidth, halfDepth)[grip];
      // Which way each side of this grip points, so a drag outwards grows that side whichever
      // grip was taken.
      drag = { kind: 'form', selection: { ...selection }, grip, start: point, end: point, baseline: project,
        origin: { x: selectedZone.x, y: selectedZone.y },
        sides: { width: Math.sign(gx), depth: Math.sign(gy) },
        // A round zone is sized by its radius and drawn from `radius * 2`, so the drag has to start
        // from those numbers: starting from `width`/`depth` measured the grabbed face in the wrong
        // place and wrote back numbers the volume ignores, so the grip did nothing but move the zone.
        startSizes: round ? { width: area.radius * 2, depth: area.radius * 2, radius: area.radius }
          : { width: area.width, depth: area.depth } };
      return;
    }
  }
  const pressed = layoutSelection(project, hitTest(point));
  if (pressed?.kind === 'sector' && multiSelectionKind === 'sector'
    && multiSelection.length > 1 && multiSelection.includes(pressed.id)) {
    selection = { ...pressed, surface: $('sector-surface').value };
    lastPrimarySelection = pressed.id;
    render();
    return;
  }
  if (pressed?.kind === 'pathPoint' && multiSelectionKind === 'path' && multiSelection.length > 1
    && multiSelection.includes(pressed.pathId)) {
    // Dragging any route of the set moves all of them; the press picks the route up whole.
    const path = (project.paths || []).find(item => item.id === pressed.pathId);
    const index = path ? path.points.findIndex(item => item.id === pressed.id) : -1;
    selection = { kind: 'path', id: pressed.pathId, at: index >= 0 && path.points.length > 1 ? index / (path.points.length - 1) : .5 };
    lastPrimarySelection = pressed.pathId;
    drag = { kind: 'move', selection: { ...selection }, start: snap(point), end: snap(point) };
    render();
    return;
  }
  if (pressed?.kind === 'entity' && multiSelection.length > 1 && multiSelection.includes(pressed.id)) {
    // Starting a drag on any member of the set moves the whole set, so the press keeps the set
    // rather than making the object under the pointer the only selection.
    selection = { kind: 'entity', id: pressed.id };
    lastPrimarySelection = pressed.id;
    drag = { kind: 'move', selection: { ...selection }, start: snap(point), end: snap(point) };
    render();
    return;
  }
  if ((pressed?.kind === 'brush' || pressed?.kind === 'brushFace') && multiSelection.length > 1
    && multiSelectionKind === pressed.kind && multiSelection.includes(selectionKey(pressed))) {
    // The press landed on a member of the set: keep the set, so the drag moves all of it.
    selection = pressed.kind === 'brushFace' ? { ...pressed } : { kind: 'brush', id: pressed.id };
    lastPrimarySelection = selectionKey(selection);
    drag = { kind: 'move', selection: { ...selection }, start: snap(point), end: snap(point),
      viewStart: snapView(viewCoordsOf(point)), viewEnd: snapView(viewCoordsOf(point)) };
    render();
    return;
  }
  selection = pressed;
  if (selection?.kind === 'sector') selection.surface = $('sector-surface').value;
  if (selection && ['entity', 'vertex', 'pathPoint', 'path', 'brush'].includes(selection.kind)) {
    const view = snapView(viewCoordsOf(point));
    drag = { kind: 'move', selection: { ...selection }, start: snap(point), end: snap(point),
      viewStart: view, viewEnd: view };
  }
  render();
}));
canvas.addEventListener('pointermove', event => {
  if (!project) return;
  const point = worldPoint(event);
  pointerMapPoint = point;
  $('coordinates').textContent = `X ${Math.round(point.x)} / Y ${Math.round(point.y)}`;
  if (geometryCutActive() && drag?.kind !== 'pan') {
    const snapped = mapCutPoint(point);
    cutTool.hover(snapped);
    $('coordinates').textContent = snapped
      ? `${snapped.kind} snap / X ${snapped.x.toFixed(2)} / Y ${snapped.y.toFixed(2)} / Z ${snapped.z.toFixed(2)}`
      : 'Aim at the starting sector surface';
  }
  if (clipDraft && !drag) {
    clipDraft.hover = snapView(viewCoordsOf(point), event.altKey);
    mapNeedsDraw = true;
  }
  if (!drag) return;
  if (drag.kind === 'pan') {
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) >= 3) drag.moved = true;
    camera.x = drag.x - (event.clientX - drag.clientX) / camera.zoom;
    camera.y = drag.y - (event.clientY - drag.clientY) / camera.zoom;
  } else if (drag.kind === 'pendingMarquee') {
    if (Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) >= 40) {
      drag.kind = 'marquee';
      const view = snapView(viewCoordsOf(point), event.altKey);
      drag.end = { x: view.u, y: view.v };
      previewMapMarquee(event);
    }
  } else if (drag.kind === 'marquee') {
    const view = snapView(viewCoordsOf(point), event.altKey);
    drag.end = { x: view.u, y: view.v };
    if (!drag.clickSector || Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) >= 3)
      previewMapMarquee(event);
  } else if (drag.kind === 'brushGrip') {
    const grip = drag.grip;
    const view = snapView(viewCoordsOf(point), event.altKey);
    drag.end = view;
    drag.targets = [
      ...(grip.uSide ? [{ axis: grip.uAxis, side: grip.uSide, value: view.u }] : []),
      ...(grip.vSide ? [{ axis: grip.vAxis, side: grip.vSide, value: view.v }] : []),
    ];
    const label = drag.targets.map(target => `${['X', 'Y', 'Z'][target.axis]} ${target.value}`).join(', ');
    $('coordinates').textContent = `Brush ${label}`;
  } else if (drag.kind === 'brushVertex' || drag.kind === 'brushEdge') {
    const current = viewCoordsOf(point);
    const view = drag.fromFace
      ? snapView({ u: current.u - drag.start.u, v: current.v - drag.start.v }, event.altKey)
      : snapView(current, event.altKey);
    drag.end = view;
    const fixed = drag.vertexPoint;
    const [uAxis, vAxis] = viewAxes();
    const target = [fixed[0], fixed[1], fixed[2]];
    target[uAxis] = drag.fromFace ? fixed[uAxis] + view.u : view.u;
    target[vAxis] = drag.fromFace ? fixed[vAxis] + view.v : view.v;
    drag.target = target;
    $('coordinates').textContent = `${drag.kind === 'brushEdge' ? 'Edge' : 'Corner'} ${target.map(value => Math.round(value)).join(', ')}`;
  } else if (drag.kind === 'brushFace') {
    const view = viewCoordsOf(point);
    drag.end = view;
    // A face moves along its own normal; the mouse travel projected onto the normal's screen
    // direction gives the distance, so dragging feels the same from any angle.
    const [uAxis, vAxis] = viewAxes();
    const du = drag.plane.normal[uAxis], dv = drag.plane.normal[vAxis];
    const square = du * du + dv * dv;
    drag.distance = square < 1e-6 ? 0
      : ((view.u - drag.start.u) * du + (view.v - drag.start.v) * dv) / square;
    if (event.altKey) drag.distance = Math.round(drag.distance * 100) / 100;
    else {
      const grid = Number($('grid').value);
      if ($('map-snap')?.checked) drag.distance = Math.round(drag.distance / grid) * grid;
    }
    $('coordinates').textContent = `Face ${drag.distance >= 0 ? '+' : ''}${drag.distance.toFixed(1)}`;
  } else if (drag.kind === 'form') {
    // A grip moves its own side, in the zone's own frame: by default only that side moves and the
    // opposite one stays, so the footprint's middle travels half the drag. Shift grows both sides
    // about the middle instead. The grid snaps the new size the way every other measurement does.
    const zone = project.map.entities.find(entity => entity.id === drag.selection.id);
    const radians = (Number(zone?.angle) || 0) * Math.PI / 180;
    const dx = point.x - drag.start.x, dy = point.y - drag.start.y;
    const local = { x: dx * Math.cos(-radians) - dy * Math.sin(-radians), y: dx * Math.sin(-radians) + dy * Math.cos(-radians) };
    const sizing = GRIP_SIDES[drag.grip] || [];
    // The grip snaps the way every other measurement does, which means it obeys the Snap switch:
    // passing the grid unconditionally rounded a resized zone even with snapping off.
    const grid = $('map-snap')?.checked ? Number($('grid').value) : 0;
    const symmetric = event.shiftKey;
    const shift = { x: 0, y: 0 };
    drag.sizes = { ...drag.startSizes };
    for (const key of ['width', 'depth']) {
      const sign = drag.sides?.[key] || 0;
      if (!sizing.includes(key) || !sign) continue;
      // The grip that was grabbed snaps to the grid; the middle is derived so the opposite edge
      // stays exactly where it is.
      const next = formDrag({ centre: 0, size: drag.startSizes[key], amount: key === 'width' ? local.x : local.y,
        side: sign, symmetric, grid });
      drag.sizes[key] = Math.round(next.size);
      if (key === 'width') shift.x = next.shift; else shift.y = next.shift;
    }
    // The travel is in the zone's frame, so it is turned back into map space before it is used.
    drag.offset = { x: shift.x * Math.cos(radians) - shift.y * Math.sin(radians),
      y: shift.x * Math.sin(radians) + shift.y * Math.cos(radians) };
    const label = Object.entries(drag.sizes).map(([key, value]) => `${key} ${value}`).join(', ');
    $('coordinates').textContent = `Zone ${label}${symmetric ? ' (both sides)' : ''}`;
    drag.end = point;
  } else if (drag.kind === 'move') {
    drag.viewEnd = snapView(viewCoordsOf(point));
    drag.end = snap(point);
  } else drag.end = snap(point);
  mapNeedsDraw = true;
});
const previewMapMarquee = guard(event => finishMapDrag(event, true));
function finishMapDrag(event, preview = false) {
  const finished = drag;
  if (!preview) drag = null;
  mapNeedsDraw = true;
  if (!finished) return;
  if (automationMode && !preview) {
    automationLastDrag = { kind: finished.kind, selection: finished.selection || null,
      from: finished.viewStart || null, to: finished.viewEnd || null,
      ...(finished.targets ? { targets: finished.targets } : {}) };
  }
  if (finished.kind === 'pan' && finished.button === 2 && !finished.moved) {
    if (geometryCutActive()) { cutTool.cancel(); return; }
    finishPath(); mapCanvasMenu(event); return;
  }
  if (finished.kind === 'pendingMarquee') {
    toggleMapHit(finished.hit);
    return;
  }
  if (finished.kind === 'marquee') {
    if (finished.clickSector && Math.hypot(event.clientX - finished.clientX, event.clientY - finished.clientY) < 3) {
      selectSector(finished.clickSector, true);
      return;
    }
    const left = Math.min(finished.start.x, finished.end.x), right = Math.max(finished.start.x, finished.end.x);
    const top = Math.min(finished.start.y, finished.end.y), bottom = Math.max(finished.start.y, finished.end.y);
    const inside = (x, y) => x >= left && x <= right && y >= top && y <= bottom;
    if (!finished.candidates) {
      const hidden = new Set(worldLayers(project).filter(layer => !layer.visible).map(layer => layer.id));
      const lockedLayers = new Set(worldLayers(project).filter(layer => layer.locked).map(layer => layer.id));
      const lockedEntities = new Set(project.worldLockedEntityIds || []);
      const scope = new Set(finished.brushScope);
      const candidates = { entities: [], brushes: [], faces: [], vertices: [], edges: [], sectors: [] };
      if (finished.previousKind === 'sector') {
        candidates.sectors = mapSectors.flatMap(sector => {
          if (hidden.has(sector.worldLayerId || 'default') || lockedLayers.has(sector.worldLayerId || 'default')) return [];
          const points = sector.rings.flatMap(ring => ring.map(vertex =>
            projectWorld([vertex.x, vertex.y, sector.floorHeight])));
          return points.length ? [{ id: sector.id, points }] : [];
        });
      } else {
        candidates.entities = project.map.entities.flatMap(entity => {
          if (hidden.has(entity.worldLayerId || 'default') || lockedLayers.has(entity.worldLayerId || 'default')
            || lockedEntities.has(entity.id)) return [];
          const floor = sectorAt(mapSectors, entity.x, entity.y)?.floorHeight || 0;
          return [{ id: entity.id, point: projectWorld([entity.x, entity.y, entity.z ?? floor + (entity.elevation || 0)]) }];
        });
        for (const brush of project.map.brushes || []) {
          if (!brushLayerShown(brush, hidden) || brush.locked || lockedLayers.has(brush.layerId || 'default')
            || (brushMode !== 'object' && !scope.has(brush.id))) continue;
          if (brushMode === 'edge') {
            brushGeometry(brush).edges.forEach((edge, index) => {
              const points = edge.map(projectWorld);
              candidates.edges.push({ id: `${brush.id}:${index}`, points,
                left: Math.min(...points.map(point => point.x)), right: Math.max(...points.map(point => point.x)),
                top: Math.min(...points.map(point => point.y)), bottom: Math.max(...points.map(point => point.y)) });
            });
          } else if (brushMode === 'vertex') {
            brushVertices(brush).forEach((point, index) => candidates.vertices.push({
              id: `${brush.id}:${index}`, point: projectWorld(point) }));
          } else {
            const polygons = brushGeometry(brush).faces.filter(face => face.points.length >= 3)
              .map(face => {
                const points = face.points.map(projectWorld);
                return { id: `${brush.id}:${face.index}`, points,
                  left: Math.min(...points.map(point => point.x)), right: Math.max(...points.map(point => point.x)),
                  top: Math.min(...points.map(point => point.y)), bottom: Math.max(...points.map(point => point.y)) };
              });
            if (brushMode === 'face') candidates.faces.push(...polygons);
            else if (polygons.length) candidates.brushes.push({ id: brush.id, polygons });
          }
        }
      }
      finished.candidates = candidates;
    }
    const candidates = finished.candidates;
    const intersects = polygon => polygon.right >= left && polygon.left <= right && polygon.bottom >= top
      && polygon.top <= bottom && polygonIntersectsBox2d(polygon.points, left, top, right, bottom);
    const entities = candidates.entities.filter(item => inside(item.point.x, item.point.y)).map(item => item.id);
    const brushes = candidates.brushes.filter(item => item.polygons.some(intersects)).map(item => item.id);
    const faces = candidates.faces.filter(intersects).map(item => item.id);
    const vertices = candidates.vertices.filter(item => inside(item.point.x, item.point.y)).map(item => item.id);
    const edges = candidates.edges.filter(intersects).map(item => item.id);
    const extend = (kind, items) => finished.additive && finished.previousKind === kind
      ? [...new Set([...finished.previous, ...items])] : items;
    const refreshSelection = () => {
      if (preview) { renderEntities(); syncTransformModes(); renderInspector(); }
      else render();
    };
    if (finished.previousKind === 'sector') {
      const sectors = candidates.sectors.filter(item => item.points.every(point => inside(point.x, point.y))).map(item => item.id);
      multiSelection = extend('sector', sectors);
      multiSelectionKind = multiSelection.length ? 'sector' : null;
      selection = multiSelection.length ? { kind: 'sector', id: multiSelection[0], surface: $('sector-surface').value } : null;
      lastPrimarySelection = selection?.id || null;
      refreshSelection();
      status(`${multiSelection.length} sector${multiSelection.length === 1 ? '' : 's'} selected`);
      return;
    }
    const selectedFaces = extend('brushFace', faces);
    const selectedVertices = extend('brushVertex', vertices);
    const selectedEdges = extend('brushEdge', edges);
    const selectedBrushes = extend('brush', brushes);
    const selectedObjects = extend('entity', entities);
    if (selectedEdges.length) {
      multiSelection = selectedEdges; multiSelectionKind = 'brushEdge';
      const separator = selectedEdges[0].lastIndexOf(':');
      selection = { kind: 'brushEdge', id: selectedEdges[0].slice(0, separator),
        index: Number(selectedEdges[0].slice(separator + 1)), componentScope: finished.brushScope };
      lastPrimarySelection = selectedEdges[0];
      refreshSelection();
      status(`${selectedEdges.length} edge${selectedEdges.length === 1 ? '' : 's'} selected`);
      return;
    }
    if (selectedVertices.length) {
      multiSelection = selectedVertices;
      multiSelectionKind = 'brushVertex';
      const [brushId, index] = selectedVertices[0].split(':');
      selection = { kind: 'brushVertex', id: brushId, index: Number(index), componentScope: finished.brushScope };
      lastPrimarySelection = selectedVertices[0];
      refreshSelection();
      status(`${selectedVertices.length} corner${selectedVertices.length === 1 ? '' : 's'} selected`);
      return;
    }
    if (selectedFaces.length) {
      multiSelection = selectedFaces;
      multiSelectionKind = 'brushFace';
      const [brushId, face] = selectedFaces[0].split(':');
      selection = { kind: 'brushFace', id: brushId, face: Number(face) || 0, componentScope: finished.brushScope };
      lastPrimarySelection = selectedFaces[0];
      refreshSelection();
      status(`${selectedFaces.length} face${selectedFaces.length === 1 ? '' : 's'} selected`);
      return;
    }
    if (selectedBrushes.length) {
      multiSelection = selectedBrushes;
      multiSelectionKind = 'brush';
      selection = { kind: 'brush', id: selectedBrushes[0] };
      lastPrimarySelection = selectedBrushes[0];
      refreshSelection();
      status(`${selectedBrushes.length} brush${selectedBrushes.length === 1 ? '' : 'es'} selected`);
      return;
    }
    multiSelection = selectedObjects;
    multiSelectionKind = selectedObjects.length ? 'entity' : null;
    selection = selectedObjects.length ? { kind: 'entity', id: selectedObjects[0] } : null;
    lastPrimarySelection = selectedObjects.length ? selectedObjects[0] : null;
    refreshSelection();
    status(selectedObjects.length ? `${selectedObjects.length} object${selectedObjects.length === 1 ? '' : 's'} selected` : 'Nothing selected');
    return;
  }
  if (finished.kind === 'room' || finished.kind === 'wedge') {
    const a = viewCoordsOf(finished.start), b = viewCoordsOf(finished.end);
    if (Math.abs(a.u - b.u) < 1 || Math.abs(a.v - b.v) < 1) { status('Drag a larger area to draw a brush', true); return; }
    const bounds = brushBoundsFromView(a, b);
    const createKind = pendingBrushKind;
    pendingBrushKind = null;
    let created = null;
    try {
      edit(next => {
        created = finished.kind === 'room' ? createBoxBrush(next, bounds) : createWedgeBrush(next, bounds);
        if (createKind) applyKindToBrush(next, created, createKind);
      }, createKind === 'water' ? 'Water body created'
        : finished.kind === 'room' ? 'Box brush created' : 'Wedge brush created');
    } catch (error) { status(error.message, true); return; }
    if (created) {
      selection = { kind: 'brush', id: created.id };
      brushMode = 'object';
      sceneEditor?.refreshBrushes();
      render();
    }
  }
  if (finished.kind === 'brushGrip') {
    if (!finished.targets?.length) return;
    try {
      edit(next => {
        for (const target of finished.targets) setBrushFacePosition(next, finished.brushId, target.axis, target.side, target.value);
      }, 'Brush resized');
    } catch (error) { status(error.message, true); }
    return;
  }
  if (finished.kind === 'brushVertex') {
    if (!finished.target) return;
    try {
      const delta = finished.target.map((value, index) => value - finished.vertexPoint[index]);
      let remapped;
      edit(next => { remapped = moveBrushVertices(next, finished.vertices, delta); }, 'Brush corners moved');
      restoreBrushVertexSelection(remapped);
      render();
    } catch (error) { status(error.message, true); }
    return;
  }
  if (finished.kind === 'brushEdge') {
    if (!finished.target) return;
    try {
      const delta = finished.target.map((value, index) => value - finished.vertexPoint[index]);
      let remapped;
      edit(next => { remapped = moveBrushEdges(next, finished.edges, delta); }, 'Brush edges moved');
      restoreBrushEdgeSelection(remapped); render();
    } catch (error) { status(error.message, true); }
    return;
  }
  if (finished.kind === 'brushFace') {
    if (!finished.distance) return;
    try {
      edit(next => { moveBrushFaces(next, finished.faces, finished.distance); },
        `Brush face moved ${finished.distance > 0 ? '+' : ''}${finished.distance}`);
    } catch (error) { status(error.message, true); }
    return;
  }
  if (finished.kind === 'form') {
    const sides = finished.sizes || {};
    if (!Object.keys(sides).length) return;
    const offset = finished.offset || { x: 0, y: 0 };
    edit(next => {
      const zone = next.map.entities.find(entity => entity.id === finished.selection.id);
      const { radius: _radius, ...boxed } = sides;
      zone.area = { ...zone.area, ...boxed };
      // A round zone keeps its radius as the single size it is drawn and tested by.
      if (sides.radius !== undefined || zone.area.shape !== 'box')
        zone.area.radius = Math.max(1, Math.round((sides.width ?? zone.area.width) / 2));
      // Applied exactly, never snapped: the grip that was dragged snapped to the grid, so rounding
      // the zone's position again would move the edge that is meant to stay put.
      zone.x = Math.round(finished.origin.x + offset.x);
      zone.y = Math.round(finished.origin.y + offset.y);
    }, `Zone formed: ${Object.entries(sides).map(([key, value]) => `${key} ${value}`).join(', ')}`);
    return;
  }
  const viewMoved = finished.viewStart && finished.viewEnd &&
    (finished.viewStart.u !== finished.viewEnd.u || finished.viewStart.v !== finished.viewEnd.v);
  if (finished.kind === 'move' && (viewMoved || finished.start.x !== finished.end.x || finished.start.y !== finished.end.y)) {
    const shift = { x: finished.end.x - finished.start.x, y: finished.end.y - finished.start.y };
    const { kind, id, pathId } = finished.selection;
    // A whole route slides as one, and so does a set of objects: the shift is the same for
    // everything that was selected, so their arrangement is kept.
    const group = kind === 'entity' ? selectedEntityIds() : [];
    edit(next => {
      if (kind === 'path') {
        const path = next.paths?.find(item => item.id === id);
        if (!path) throw new Error('That route is no longer part of the map');
        const routes = selectedPathIds();
        for (const target of routes.length > 1 && routes.includes(id) ? routes : [id]) {
          const route = next.paths?.find(item => item.id === target);
          if (!route) continue;
          for (const point of route.points) { point.x += shift.x; point.y += shift.y; }
        }
        return;
      }
      if (kind === 'pathPoint') {
        const point = next.paths?.find(path => path.id === pathId)?.points.find(value => value.id === id);
        if (!point) throw new Error('That point is no longer part of the map');
        point.x += shift.x; point.y += shift.y;
        return;
      }
      if (kind === 'entity' && [id, ...group].some(target => sceneInstanceOf(next, target))) {
        transformSelection(next, withSelectionGroup(finished.selection), 'move', shift, 1);
        return;
      }
      if (kind === 'brush') {
        const delta = finished.viewStart && finished.viewEnd
          ? viewDeltaToWorld(finished.viewEnd.u - finished.viewStart.u, finished.viewEnd.v - finished.viewStart.v)
          : [shift.x, shift.y, 0];
        // The whole set moves by the same offset, so the arrangement the mapper built is kept.
        for (const target of selectedBrushIds().length ? selectedBrushIds() : [id]) {
          moveBrush(next, target, { x: delta[0], y: delta[1], z: delta[2] });
        }
        return;
      }
      const ids = group.length > 1 && group.includes(id) ? group : [id];
      // Read the anchors before moving anything: a joint that hangs off the moved set has to
      // travel with it, or physics builds the constraint where the object used to be.
      const joints = structuredClone(next.map.joints || []);
      for (const target of ids) {
        const item = (kind === 'entity' ? next.map.entities : next.map.vertices).find(value => value.id === target);
        if (!item) throw new Error('That point is no longer part of the map');
        item.x += shift.x; item.y += shift.y;
      }
      if (kind === 'entity') translateJoints(next.map.joints, joints, ids, shift);
    }, kind === 'pathPoint' ? 'Waypoint moved'
      : kind === 'path' ? `${Math.max(1, selectedPathIds().length)} route${selectedPathIds().length > 1 ? 's' : ''} moved`
      : group.length > 1 ? `${group.length} objects moved` : 'Object moved');
  }
}
canvas.addEventListener('pointerup', guard(event => finishMapDrag(event)));
function cancelMapDrag() {
  if (drag?.kind === 'marquee' || drag?.kind === 'pendingMarquee') {
    selection = drag.previousSelection;
    multiSelection = drag.previous;
    multiSelectionKind = drag.previousKind;
    lastPrimarySelection = drag.previousPrimary;
    render();
  }
  drag = null;
  mapNeedsDraw = true;
}
canvas.addEventListener('pointercancel', () => { cancelMapDrag(); cutTool?.cancel(); });
canvas.addEventListener('keydown', event => {
  if (event.code !== 'Escape' || !drag) return;
  event.preventDefault();
  event.stopPropagation();
  if (drag.kind === 'pan') { camera.x = drag.x; camera.y = drag.y; }
  cancelMapDrag();
  status('Drag cancelled');
});
canvas.addEventListener('dblclick', event => {
  if (toolMode() !== 'select') return;
  const hit = hitTest(worldPoint(event));
  if (hit?.kind === 'entity') openScript(hit.id);
});
canvas.addEventListener('wheel', event => {
  event.preventDefault();
  const before = worldPoint(event);
  camera.zoom = Math.max(.02, Math.min(6, camera.zoom * Math.exp(-event.deltaY * .001)));
  const after = worldPoint(event);
  camera.x += before.x - after.x; camera.y += before.y - after.y;
  mapNeedsDraw = true;
}, { passive: false });

/**
 * Fetches the payload of every asset the document names but does not carry.
 *
 * The server sends a project's document without its asset bytes, because a project holding three
 * large models is 490 MB of base64 — `JSON.stringify` refuses to make a string that long at all, so
 * the editor could not open the project it had just saved. Each payload comes back from its own
 * file (`GET /api/project/asset`), one at a time, and becomes the data URL the engine reads.
 */
async function hydrateProjectAssets(document) {
  const assets = document?.assets || [];
  // Models are the exception: their bytes are fetched only while the open level uses them
  // (`loadModelPayloads`), so a library of unplaced models costs nothing. An HDR sky is fetched by the
  // renderer while it decodes it, rather than held as a 63 MB string (`payloadByFile`).
  const missing = assets.filter(asset => !payloadByFile(asset) && typeof asset.src !== 'string' && typeof asset.file === 'string' && asset.file);
  let done = 0;
  for (const asset of missing) {
    const query = `file=${encodeURIComponent(asset.file)}`;
    let response;
    try { response = await requestWithSession(`/api/project/asset?${query}`, {}, token); }
    catch (error) { throw new Error(`Cannot read ${asset.name || asset.id} from the project folder: ${error.message}`); }
    const { response: answer, token: next } = response;
    token = next;
    if (!answer.ok) throw new Error(`Cannot read ${asset.name || asset.id} from the project folder (HTTP ${answer.status})`);
    const bytes = new Uint8Array(await answer.arrayBuffer());
    asset.src = dataURI(bytes, asset.srcMime || answer.headers.get('content-type') || 'application/octet-stream');
    if (missing.length > 4 && (++done % 8 === 0)) status(`Loading project assets… ${done} of ${missing.length}`);
  }
  return document;
}

/** The bytes of one saved model, streamed from the project folder. */
async function fetchModelBytes(asset) {
  const { response, token: next } = await requestWithSession(`/api/project/asset?file=${encodeURIComponent(asset.file)}`, {}, token);
  token = next;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}
// The renderer reads an HDR sky held by file through the same route.
setPayloadFetcher(fetchModelBytes);

// Models a running playtest uses: the editor keeps their bytes while it releases its own.
let previewModels = [];
let modelLoad = null;
const failedModels = new Set();
const modelsToLoad = target => missingModelPayloads(target, previewModels).filter(asset => !failedModels.has(asset.file));
// The payloads the open 3D scene was built from. An in-place update clones what the scene already
// decoded, so a model in this set needs no bytes until the scene is rebuilt.
let sceneModelKeys = new Set();
/** The edit a model fetch was last started for, so a model that cannot be read is asked for once. */
let payloadRetryVersion = -1;
const sceneModelsMissing = target => modelsToLoad(target).filter(asset => !sceneModelKeys.has(modelPayloadKey(asset)));

/**
 * Lets go of model bytes nothing is about to read. Placement reads the bounds and facing measured
 * while the bytes were here (`shared/model-forward.js`); a rebuild, a collider and a playtest fetch
 * them again. A running playtest keeps its own: its physics can build a collider at any moment.
 */
function releaseIdleModels() {
  if (modelLoad) return;
  for (const asset of referencedModelAssets(project)) {
    if (!modelPayloadReady(asset)) continue;
    measureAssetBounds(asset);
    measureAssetForward(asset);
  }
  releaseModelPayloads(new Set(previewModels.map(modelPayloadKey)));
}

/**
 * Fetches the models `target` uses that are not in memory, and drops held models nothing names.
 * One load at a time; a load that finishes while the open project still lacks a model starts the
 * next, and a model whose file cannot be read is reported once rather than on every edit.
 */
function loadModelPayloads(target = project) {
  if (modelLoad) return modelLoad;
  modelLoad = (async () => {
    const count = modelsToLoad(target).length;
    if (count) status(`Loading ${count} model${count === 1 ? '' : 's'}…`);
    await ensureModelPayloads(target, { fetchBytes: fetchModelBytes, extra: previewModels,
      onError: (error, asset) => {
        failedModels.add(asset.file);
        status(`Model "${asset.name}" could not be read from the project folder (${error.message}). Import it again.`, true);
      } });
    return count;
  })().finally(() => { modelLoad = null; });
  modelLoad.then(count => {
    if (!count) return;
    // Footprints, collision and the 3D view all measured the models as missing until now.
    mapNeedsDraw = true;
    if (sceneMode !== '3d') { releaseIdleModels(); return; }
    if (project && sceneModelsMissing(project).length) loadModelPayloads();
    else if (sceneProject !== project) refreshScene();
  }, () => {});
  return modelLoad;
}

/** Waits until every model `target` uses is in memory or has been reported unreadable. */
async function modelsReady(target) {
  // A load already running may be for an older document, so this loops until `target` is served.
  for (let pass = 0; pass < 4 && modelsToLoad(target).length; pass++) await loadModelPayloads(target).catch(() => {});
}

/**
 * Uploads payloads the server does not already hold, one streamed file each.
 *
 * `pending` is `[index, asset]` pairs captured when the save was asked for, so an edit that lands
 * while the bytes are travelling is not what gets saved. The asset keeps the `file` the upload
 * answers with, which is what a later save names instead of posting the bytes again.
 */
async function uploadPayloads(pending) {
  for (const [, asset] of pending) {
    if (typeof asset.src !== 'string' || !asset.src.startsWith('data:')) continue;
    const mime = asset.src.slice(5, asset.src.indexOf(';'));
    const query = `name=${encodeURIComponent(String(asset.name || asset.id || 'asset'))}&mime=${encodeURIComponent(mime)}`;
    const bytes = decodeDataURI(asset.src);
    const uploaded = await api(`/api/project/assets?${query}`, { method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' }, body: bytes });
    if (!uploaded?.file) throw new Error(`${asset.name || asset.id} was not stored by the local service`);
    asset.file = uploaded.file;
    if (payloadByFile(asset)) {
      // A stored model is held as its bytes rather than as a base64 string a third larger, the same
      // as one opened from disk (`shared/model-payload.js`); an HDR sky is read from its file again.
      if (asset.kind === 'model') holdModelPayload(asset, bytes);
      delete asset.src;
      continue;
    }
    storedPayloadSrc.add(asset.src);
  }
}

/**
 * The save request body: the document as it is right now, with each payload replaced by its file.
 *
 * `src` is removed for the length of one `JSON.stringify` and put straight back; copying the project
 * to strip it would cost another copy of every payload, which is exactly what this avoids. Assets
 * whose bytes are not on the server yet have no file to name, so they come back with the body — the
 * caller fills those in after the upload, and the document stays the one of this moment rather than
 * whatever the project became while the bytes were travelling.
 */
function projectRequestBody(extra = {}) {
  const stripped = [], pending = [], assets = project?.assets || [];
  for (let index = 0; index < assets.length; index++) {
    const asset = assets[index], src = asset.src;
    if (typeof src !== 'string' || !src.startsWith('data:')) continue;
    stripped.push([asset, src]);
    delete asset.src;
    if (!(typeof asset.file === 'string' && asset.file && storedPayloadSrc.has(src))) pending.push([index, asset]);
  }
  let body;
  try {
    body = JSON.stringify({ project, revision, projectId, ...extra });
  } finally {
    for (const [asset, src] of stripped) asset.src = src;
  }
  return { body, pending };
}

/** The body with the files of the payloads that had to be uploaded filled in. */
function withUploadedFiles(body, pending) {
  const document = JSON.parse(body);
  for (const [index, asset] of pending) {
    const saved = document.project?.assets?.[index];
    if (saved && asset.file) saved.file = asset.file;
  }
  return JSON.stringify(document);
}

/** A 409 the editor can answer itself: something else saved this project first. */
const staleSave = error => error?.status === 409 && error?.body?.code === 'stale-revision';

async function saveProject() {
  return withProjectOperation(async () => {
    const submittedVersion = editVersion, generation = documentGeneration, session = documentSession;
    const write = async replaceStale => {
      const { body, pending } = projectRequestBody(replaceStale ? { replaceStale: true } : {});
      if (pending.length) { await uploadPayloads(pending); return api('/api/project', { method: 'PUT', body: withUploadedFiles(body, pending) }); }
      return api('/api/project', { method: 'PUT', body });
    };
    /**
     * Sends the document, uploading whatever payload the server does not hold yet first.
     *
     * A document without a stored project gets its own file, so saving a fresh import no longer
     * overwrites whichever project happened to be open.
     */
    const send = async () => {
      if (!projectId) {
        const { body, pending } = projectRequestBody({ title: project.title });
        if (pending.length) await uploadPayloads(pending);
        return { result: await api('/api/project/adopt', { method: 'POST',
          body: pending.length ? withUploadedFiles(body, pending) : body }), superseded: null };
      }
      try {
        return { result: await write(false), superseded: null };
      } catch (error) {
        // Something else saved this project while this window held edits — a second window, the
        // MCP client, an agent. The edits on screen are the ones the person in front of the studio
        // meant to keep, so they win, and the server writes the copy they replace beside the
        // project instead of dropping it.
        if (staleSave(error)) {
          const result = await write(true);
          return { result, superseded: result.superseded?.file || '' };
        }
        // The document named a file this project folder no longer holds — an undo, or an asset
        // that was removed and re-added. The bytes are still in this window: upload them again.
        if (!(error?.status === 409 && /not in this project folder/.test(error.message || ''))) throw error;
        storedPayloadSrc.clear();
        return { result: await write(false), superseded: null };
      }
    };
    const { result, superseded } = await send();
    bindProject(result, session);
    // Every payload is a file on the server now, which is what the next save names.
    rememberStoredPayloads(project);
    if (generation !== documentGeneration) throw new Error('The earlier document was saved, but a different document is now open. The current document is not saved.');
    dirty = editVersion !== submittedVersion;
    persistDraft();
    render();
    await refreshProjects();
    const folder = result.saved?.file;
    // The replaced copy is named whenever it happened: a save that quietly overwrote
    // someone else's work would be worse than a line of text saying so.
    const replaced = superseded ? ` The copy this replaced was kept at ${superseded.split(/[\\/]/).pop()}.` : '';
    const saved = folder
      ? `Project saved as a folder (${folder} plus ${result.saved.assets} asset file(s)); it reopens next time as "${project.title}"`
      : `Project saved to the local server; it reopens next time as "${project.title}"`;
    status(result.warning || (replaced ? `Kept the edits in this window; another window or client had saved first.${replaced}`
      : dirty ? 'Earlier snapshot saved; newer edits are still unsaved' : saved), Boolean(result.warning));
  });
}
async function reloadProject(initial = false) {
  return withProjectOperation(async () => {
    // The edit version is read before the question, not after it: asking takes a moment, and an
    // edit that lands while the person is reading the question is still an edit the response must
    // not overwrite.
    const version = editVersion;
    const discarding = !initial && dirty;
    if (discarding && !await askConfirm('Discard unsaved edits and load the server project? Discarded edits are removed from the browser backup.')) return;
    const result = await api('/api/project');
    await hydrateProjectAssets(result.project);
    if (version !== editVersion) throw new Error('Project changed while loading. Your current edits were kept; retry loading when ready.');
    cutTool?.cancel();
    project = validateProject(result.project);
    documentGeneration++; documentSession = {}; bindProject(result); dirty = false;
    // Discarding edits is a decision, not a crash: a draft left here would be auto-restored
    // (baseRevision still matches) the next time the studio opens, silently undoing the discard.
    if (discarding) {
      localStorage.removeItem('opendle-draft');
      localStorage.removeItem('opendle-draft-metadata');
    }
    let recovery;
    // Only the window that owns the document offers a draft: a detached panel showing the main
    // window's project has no draft of its own to restore, and asking on every window was noise.
    if (initial && globalThis.__opendleWindows?.isMain !== false) {
      recovery = recoverProject(result, localStorage.getItem('opendle-draft'), localStorage.getItem('opendle-draft-metadata'));
      if (recovery.recovery === 'conflict' && await askConfirm('A different unsaved browser draft exists. Restore it instead of the server project? Choose Cancel to load the server project; the draft remains available in Restore draft.')) {
        project = recovery.draft; dirty = true;
        bindProject({ projectId: null, revision: 0 });
      } else { project = recovery.project; dirty = recovery.dirty; }
    }
    // Drafts and older imports can still carry the narrow pickup reach that made an
    // item on a ledge impossible to take.
    if (upgradePickupReach(project)) { dirty = true; status('Pickup reach widened so items on ledges can be collected; save to keep it.'); }
    // A crush-and-raise piston imported before the height rule was right was baked as a
    // four-unit twitch on this map. Repair it in the project itself, not only in the throwaway
    // play snapshot, so the editor's own numbers are the ones that run.
    if (upgradeCrusherRules(project)) { dirty = true; status('Crush-and-raise pistons now travel to the floor and back; save to keep it.'); }
    // A project set up for surfing before the scriptlet installed the surf-server air acceleration
    // is set up to fail: at Half-Life's single-player 10 there is no steering on a ramp at all.
    if (upgradeSurfAirAccelerate(project)) {
      dirty = true;
      status('Surf movement now uses airaccelerate 100, the surf-server value; save to keep it.');
    }
    if (upgradeSceneInstances(project)) { dirty = true; status('Scene instances restored as single layout objects; save to keep it.'); }
    // Ramps saved before they were meshes get the model their numbers describe, so an old map
    // opens with the ramps drawn and collided the way the tool now builds them.
    const before = project.assets?.length || 0;
    syncRampModels(project);
    if ((project.assets?.length || 0) !== before) { dirty = true; status('Ramp meshes generated for this map; save to keep them.'); }
    history = []; future = []; selection = null; scriptScope = '$all'; editVersion++;
    rememberStoredPayloads(project);
    // The 3D view of a different map starts framed on that map, not on the last one's camera.
    scenePose = null;
    render(); fitMap();
    if (globalThis.__opendleWindows?.isMain !== false) projectAutosave.schedule();
    status(dirty ? 'Unsaved browser draft restored; save to keep it on the server'
      : recovery?.warning || 'Server project loaded', Boolean(recovery?.warning));
  });
}
/**
 * Drains what the runtime collected while playing: stopped ACS scripts, action
 * functions with no equivalent, and anything the renderer flagged. Indexes are kept
 * on the runtime so each failure is logged once, not once per frame.
 */
const reportedScriptErrors = new WeakMap();
let actorAttribution = null;
function reportPlaytestFailures(session) {
  const failures = session.scripts?.errors;
  if (Array.isArray(failures)) {
    // Kept off the runtime object: its own field list is saved with the game and
    // rejects anything it does not recognise.
    const reported = reportedScriptErrors.get(session) || 0;
    for (const message of failures.slice(reported)) playtestLog.error('acs', message);
    reportedScriptErrors.set(session, failures.length);
  }
  if (session.actorUnsupported?.size) {
    // Which actor uses the function comes from the actor table, so the log entry
    // points at the states to edit instead of only naming a function. Walking the
    // whole actor table for it on every frame was a steady cost in any imported game
    // that uses an unsupported action, so it is computed once per preview.
    if (!actorAttribution || actorAttribution.project !== previewProject) {
      actorAttribution = { project: previewProject,
        map: new Map((previewProject ? unsupportedActorActions(previewProject) : []).map(gap => [gap.name, gap.actors])) };
    }
    const attribution = actorAttribution.map;
    for (const name of session.actorUnsupported) {
      const actors = attribution.get(name) || [];
      playtestLog.once(`actor:${name}`, { severity: 'warning', category: 'actor',
        message: `Action function ${name} has no engine equivalent; actor states that call it skip that step`
          + `${actors.length ? ` (used by ${actors.slice(0, 4).join(', ')}${actors.length > 4 ? ', …' : ''})` : ''}.`,
        details: { name, actors } });
    }
  }
  if (session.missileGaps?.size) {
    // A weapon that names a projectile class the project does not contain fires
    // nothing, so the log names the class instead of leaving a silent dud.
    for (const name of session.missileGaps) {
      playtestLog.once(`missile:${name}`, { severity: 'warning', category: 'actor',
        message: `A weapon fired ${name}, which is not in this project's actor table, so the shot was skipped.`,
        details: { missile: name } });
    }
  }
  for (const special of session.scripts?.unsupportedSpecials || []) {
    playtestLog.once(`special:${special}`, { severity: 'warning', category: 'acs',
      message: `Line special ${special} was triggered but this runtime does not perform it.`,
      details: { special } });
  }
  const spriteReport = previewRenderer?.spriteReport?.();
  if (spriteReport?.sprites?.length) {
    // Enemy sprite placement, with the artwork offsets and the anchor, so a report of
    // "the monsters are half in the floor" can be answered from the log alone.
    playtestLog.once('render:sprite-placement', { severity: 'info', category: 'render',
      message: `Enemy sprite placement: ${spriteReport.sprites.map(sprite =>
        `${sprite.asset} anchor ${sprite.anchor} floor ${sprite.floor} bottom ${sprite.drawnBottom}`).join('; ')}.`,
      details: spriteReport });
  }
  if (spriteReport?.hiddenWithoutArtwork) {
    // Objects that carry no artwork are invisible in Doom and are not drawn here either;
    // the log still names them, because a *missing* sprite is an import problem. An enemy among
    // them is worse than a missing picture: it still attacks, so the player is shot by nothing
    // they can see, and the log has to say that rather than list it with the scenery.
    const threats = spriteReport.withoutArtwork.filter(entry => entry.type === 'enemy');
    playtestLog.once('render:without-artwork', { severity: threats.length ? 'warning' : 'info', category: 'render',
      message: `${spriteReport.hiddenWithoutArtwork} object(s) have no artwork and are not drawn: ${spriteReport.withoutArtwork
        .map(entry => `${entry.name} (${entry.doomType ?? entry.type})`).join(', ')}.`
        + (threats.length ? ` ${threats.map(entry => entry.name).join(', ')} ${threats.length === 1 ? 'is an enemy and still attacks' : 'are enemies and still attack'}: the player is being hurt by something invisible. Assign it a sprite or model, or delete it.` : ''),
      details: { count: spriteReport.hiddenWithoutArtwork, objects: spriteReport.withoutArtwork,
        hostileInvisible: threats.map(entry => ({ id: entry.id, name: entry.name })) } });
  }
  if (spriteReport?.missingPictures?.length) {
    // A thing that appeared after the level loaded named a picture the preview never shipped.
    // It is drawn as nothing rather than ending the game, but the gap is real and worth reporting.
    playtestLog.once('render:missing-picture', { severity: 'warning', category: 'render',
      message: `${spriteReport.missingPictures.length} sprite picture(s) were not loaded and their things are invisible: ${spriteReport.missingPictures.join(', ')}.`,
      details: { pictures: spriteReport.missingPictures } });
  }
  if (session.groundCorrections?.first) {
    // An actor below its sector floor is drawn buried in it; the runtime snaps it back
    // up, and the log names which actor and by how much so the cause can be fixed.
    const { name, id, below } = session.groundCorrections.first;
    playtestLog.once('ground:corrections', { severity: 'warning', category: 'actor',
      message: `${session.groundCorrections.count} actor(s) started below their sector floor and were moved back up; `
        + `first was ${name} (${below} units under).`,
      details: { actor: name, id, below, count: session.groundCorrections.count } });
  }
}
/**
 * A frame that took far longer than it should is what a player experiences as a
 * stutter (and as the music stopping). The renderer keeps session-wide counters, so
 * the log names the stall and what was on screen instead of leaving it unexplained.
 */
let reportedStalls = 0;
// The renderer times its own draw call only, so a long pause in the simulation,
// the audio mixer or the HUD never reached the playtest log. The frame budget and
// the long-task observer below cover the rest of the loop.
const frameBudget = createFrameBudget({ slowMs: 120 });
const frameParts = { step: 0, audio: 0, render: 0, hud: 0 };
let reportedSlowFrames = 0, reportedSlowWorst = 0, slowFrameReports = 0;
let longTaskWatch = null, reportedLongTasks = 0;
function reportSlowFrame() {
  const slowest = frameBudget.slowest;
  // Only a new worst frame is worth a log line: an ordinary slow frame repeats.
  if (!slowest || slowest.ms <= reportedSlowWorst || slowFrameReports >= 10) return;
  reportedSlowWorst = slowest.ms;
  reportedSlowFrames = frameBudget.slow;
  slowFrameReports++;
  playtestLog.warn('performance', `Preview frame took ${slowest.ms} ms`, {
    ...slowest, slowFrames: frameBudget.slow, frames: frameBudget.frames, slowMs: frameBudget.slowMs,
    // A step that stalls says nothing on its own: the stages name what it was doing.
    stepStages: runtime?.slowStep ?? null,
    heapBefore: slowest.heapBefore,
    entities: runtime?.entities?.length ?? 0, level: previewProject?.game?.active ?? null,
    // A huge heap means the pause was a collection, and a hidden page means the browser
    // froze the tab mid-frame and charged the frozen time to this frame.
    heapMb: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : undefined,
    hidden: document.hidden,
  });
}
/**
 * Garbage collection, image decodes, layouts and long synchronous handlers run
 * between frames, where nothing in the loop can measure them. The browser reports
 * them as long tasks; attributing them is the only way to name a one-off hitch.
 */
function watchLongTasks() {
  if (longTaskWatch || typeof PerformanceObserver !== 'function') return null;
  if (!PerformanceObserver.supportedEntryTypes?.includes('longtask')) return null;
  const watch = { count: 0, total: 0, worst: 0, observer: null };
  try {
    watch.observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        watch.count++; watch.total += entry.duration;
        if (entry.duration > watch.worst) watch.worst = entry.duration;
        if (entry.duration < 200 || ++reportedLongTasks > 10) continue;
        playtestLog.warn('performance', `Long task blocked the preview for ${Math.round(entry.duration)} ms`, {
          ms: Math.round(entry.duration), tasks: watch.count, worstMs: Math.round(watch.worst),
          attribution: entry.attribution?.map(item => item.containerType || item.name || 'unknown') || [],
          level: previewProject?.game?.active ?? null,
        });
      }
    });
    watch.observer.observe({ entryTypes: ['longtask'] });
  } catch { return null; }
  longTaskWatch = watch;
  return watch;
}
/**
 * A tab the browser suspends or occludes freezes the loop mid-frame and charges the
 * frozen wall time to that frame, which in a report looks exactly like a stall in the
 * code. Recording when the page loses visibility is what tells the two apart.
 */
document.addEventListener('visibilitychange', () => {
  if (!runtime) return;
  playtestLog.info('performance', document.hidden ? 'Preview hidden by the browser' : 'Preview visible again', {
    hidden: document.hidden, playSeconds: Math.round(runtime.time),
    frameWorstMs: Math.round(frameBudget.worst), slowFrames: frameBudget.slow,
  });
});
function stopLongTasks() {
  longTaskWatch?.observer?.disconnect();
  longTaskWatch = null;
  reportedLongTasks = 0;
}
function reportFrameStalls(session) {
  const perf = previewRenderer?.perf?.();
  if (!perf || perf.sessionStalls <= reportedStalls) return;
  reportedStalls = perf.sessionStalls;
  if (reportedStalls > 20) return;
  playtestLog.warn('performance', `Frame stalled for ${Math.round(perf.worst)} ms`, {
    ms: Math.round(perf.worst), stalls: perf.sessionStalls, frames: perf.sessionFrames,
    entities: session.entities?.length ?? 0, projectiles: session.projectiles?.length ?? 0,
    effects: session.impacts?.length ?? 0, level: previewProject?.game?.active ?? null,
    // update vs draw, geometry rebuilds and pipeline/texture counts for the worst frame
    slowFrame: perf.slowFrame ? { ...perf.slowFrame } : null,
  });
}
/**
 * The game view inside the preview, in CSS pixels.
 *
 * The renderer reports its viewport in the canvas's own pixels, which differ from CSS pixels
 * when low detail renders at half size, so the reported rectangle is scaled back. Without a
 * report (before the first frame) the whole canvas is the view.
 */
function acsViewBox() {
  const canvas = $('preview');
  const box = canvas.getBoundingClientRect();
  const scale = canvas.width ? box.width / canvas.width : 1;
  let reported = null;
  try { reported = JSON.parse(canvas.dataset.gameViewport || 'null'); } catch { reported = null; }
  // `deviceScale` is how many framebuffer pixels one CSS pixel covers, which is the unit a
  // one-picture font is drawn in.
  const deviceScale = scale > 0 ? 1 / scale : 1;
  if (!reported) return { x: 0, y: 0, width: box.width, height: box.height, deviceScale };
  return { x: reported.x * scale, y: reported.y * scale, width: reported.width * scale, height: reported.height * scale, deviceScale };
}

function stopPreview() {
  previewGeneration++;
  if (runtime) {
    reportPlaytestFailures(runtime);
    const perf = previewRenderer?.perf?.();
    playtestLog.info('playtest', 'Preview stopped', {
      playSeconds: Math.round(runtime.time), health: runtime.playerStats.health,
      screen: runtime.gameScreen,
      ...(perf ? { frames: perf.sessionFrames, stalls: perf.sessionStalls, worstFrameMs: Math.round(perf.worst) } : {}),
      // Whole-frame worst case and the tasks the browser ran between frames.
      frameWorstMs: Math.round(frameBudget.worst), slowFrames: frameBudget.slow,
      slowestFrame: frameBudget.slowest,
      slowStep: runtime.slowStep,
      stepTotals: runtime.stepTotals,
      ...(longTaskWatch ? { longTasks: longTaskWatch.count, longTaskMs: Math.round(longTaskWatch.total), longTaskWorstMs: Math.round(longTaskWatch.worst) } : {}),
    });
  }
  stopLongTasks();
  playtestLog.flush().catch(() => {});
  audioPlayer?.dispose(); audioPlayer = null;
  lookDrag = null; draggedLook = false; lockWanted = false;
  previewPointerLocked = false; previewUnlockPending = false; previewEscapeDown = false; previewEscapeReleased = false;
  if (document.pointerLockElement === $('preview')) document.exitPointerLock();
  flushPlaceholders('game', true);
  $('play-dialog').close(); runtime = null; previewRenderer?.dispose(); previewRenderer = null; keys.clear(); pressed.clear();
  hudView?.dispose(); hudView = null; acsHud?.dispose(); acsHud = null; acsHost?.remove(); acsHost = null;
  previewProject = null; hudCursorActive = false;
  previewModels = [];
  releaseIdleModels();
  $('hud-cursor').setAttribute('aria-pressed', 'false');
  $('show-statusbar').hidden = true;
  // Stopping while the preview is still loading leaves the start's own `finally` unreached — it
  // is waiting on the renderer, which just went away — so the toolbar is restored here.
  // Without this, Play level and Play game stayed disabled for the rest of the session.
  previewLoading = false;
  $('play').disabled = false; $('play-game').disabled = false; $('play-level').disabled = false;
  // The preview is gone, so its last instruction ("gameplay is paused") would be a lie.
  status('Preview stopped. Back to the editor.');
}
function mouseStatus(message, error = false) {
  $('mouse-status').textContent = message;
  $('mouse-status').classList.toggle('error', error);
  status(message, error);
}
function captureMouse() {
  if (!runtime || runtime.gameScreen !== 'playing') return;
  audioPlayer?.resume();
  lockWanted = true;
  runtime.hudState.cursor = false; syncHUDCursor();
  const session = runtime;
  requestMouseLock(document, $('preview'), (message, error) => {
    if (runtime === session) mouseStatus(message, error);
  });
}
function syncHUDCursor() {
  if (!runtime || hudCursorActive === runtime.hudState.cursor) return;
  hudCursorActive = runtime.hudState.cursor;
  lookDrag = null; keys.clear(); pressed.clear();
  runtime.input.mouseX = 0; runtime.input.mouseY = 0;
  // The intermission is a scoreboard, not a menu: nothing on it is pointed at, and handing the
  // cursor back the moment a level ends is what "completing a level unlocks the mouse" looked like.
  const scoreboard = runtime.gameScreen === 'intermission';
  if (hudCursorActive && !scoreboard && document.pointerLockElement === $('preview')) document.exitPointerLock();
  if (!hudCursorActive && lockWanted) {
    const session = runtime;
    requestMouseLock(document, $('preview'), (_message, error) => {
      if (!error) return;
      setTimeout(() => {
        if (runtime === session && runtime.gameScreen === 'playing' && !runtime.hudState.cursor &&
          lockWanted && document.hasFocus() && document.pointerLockElement !== $('preview'))
          requestMouseLock(document, $('preview'), (message, failed) => { if (failed && runtime === session) mouseStatus(message, true); });
      }, 1500);
    });
  }
  $('hud-cursor').setAttribute('aria-pressed', String(hudCursorActive));
  if (!hudCursorActive) $('preview').focus();
  mouseStatus(runtime.gameScreen !== 'playing' ? 'Game menu active. Gameplay is paused. Use the mouse or Up/Down and Enter; Escape goes back.'
    : hudCursorActive ? 'HUD cursor active. Click controls; Tab or Resume returns to gameplay. Simulation continues.'
    : 'Gameplay input active. Click Capture mouse to lock; Tab opens the HUD cursor.');
}
$('hud-cursor').addEventListener('click', () => {
  if (!runtime || runtime.gameScreen !== 'playing') return;
  runtime.hudState.cursor = !runtime.hudState.cursor; syncHUDCursor(); hudView?.update(runtime);
});
/**
 * Screen size 11 intentionally hides the classic status bar, and any of the imported
 * Options controls can reach it in one click, so the preview keeps a way back on
 * screen instead of relying on the player finding that menu again.
 */
function syncStatusBarButton() {
  const button = $('show-statusbar'), hidden = !runtime || !statusBarHidden(previewProject?.hud, runtime.settings);
  if (button.hidden === hidden) return;
  button.hidden = hidden;
}
$('show-statusbar').addEventListener('click', () => {
  if (!runtime) return;
  changeSetting(runtime, 'viewSize', 10);
  settingsRevision = -1;
  runtime.message = 'Status bar shown again (Screen size 10).';
  runtime.messageTime = 4;
  syncStatusBarButton(); hudView?.update(runtime);
  mouseStatus('Status bar shown again. Screen size is 10.');
});
$('capture-mouse').addEventListener('click', captureMouse);
async function openEditorWindow(buttonId, route, destination) {
  if (dirty) {
    if (!await askConfirm(`Save the current project before opening it in ${destination}? Your unsaved edits must be saved to transfer them.`)) return;
    await savePendingProject();
    if (dirty) throw new Error(`Newer edits remain unsaved. Save again before opening ${destination}.`);
  }
  $(buttonId).disabled = true;
  try {
    const result = await api(route, { method: 'POST', body: '{}' });
    mouseStatus(`Opened ${result.url} in ${destination}. Click Play there, then Capture mouse. This preview is still open.`);
  } catch (error) {
    mouseStatus(`Cannot open ${destination}: ${error.message}. Open ${location.origin} manually in Chrome/Firefox. If you just updated OpenDLE, restart the local service first.`, true);
  } finally { $(buttonId).disabled = false; }
}
$('studio-window').addEventListener('click', guard(() => openEditorWindow('studio-window', '/api/open-window', 'a Studio window')));
$('system-browser').addEventListener('click', guard(() => openEditorWindow('system-browser', '/api/open-browser', 'your system browser')));
async function beginPreview(gameMode = false, resumeSettings, start = false, levelId, progress, savedGame) {
  if (previewLoading) return;
  if (!project.gameMenus) {
    edit(next => installGameMenu(next), 'Editable game menus added. Save to keep them in the project.');
  }
  if (!project.eventSheets.some(sheet => sheet.id === 'intermission_sheet')) {
    edit(next => installIntermission(next), 'Editable level intermission added. Save to keep it in the project.');
  }
  if (!project.hud) {
    edit(next => installDefaultHUD(next), 'This project had no HUD, so an editable default HUD was added. Save to keep it.');
    hudWarningShown = false;
  }
  validateProject(project);
  const gaps = importedGameplayGaps(project);
  if (project.events.length === 0 && gaps.length && !await askConfirm('This is a geometry-only import with no gameplay rules. Weapons, enemies and pickups will not work. Cancel and restore your gameplay draft or reimport the WAD. Continue with a geometry-only preview?')) return;
  previewLoading = true; $('play').disabled = true; $('play-game').disabled = true; $('play-level').disabled = true;
  const version = editVersion;
  const generation = ++previewGeneration;
  let replacingPreview = false;
  try {
    if (saveIdentityVersion !== version || !saveIdentityPromise) {
      saveIdentityVersion = version; saveIdentityPromise = gameSaveIdentity(project);
    }
    const identity = await saveIdentityPromise;
    if (generation !== previewGeneration) throw new Error('Preview was stopped while loading.');
    if (version !== editVersion) throw new Error('Project changed while preview loaded. Play again.');
    // Only the level about to be played is cloned: the other thirty-one maps of an imported
    // campaign are hundreds of megabytes that the clone copied and the lines below then threw
    // away, which the browser had to collect while the level ran.
    // A save names the level it was taken on. The snapshot below keeps only *one* level's data, so
    // restoring a save from another map without switching first validated and built the runtime
    // against the map on screen — and refused the slot as if the save were damaged. Every save taken
    // after walking through a level exit is in that class, because a playtest's level change never
    // moves `project.game.active`.
    const savedLevel = savedGame && typeof savedGame === 'object' ? savedGame.levelId : null;
    const playing = savedLevel || levelId || (gameMode ? project.game?.entry : project.game?.active);
    // The actor table is shared rather than copied: it is the largest part of an imported
    // project (76 MB of objects for Furdoom) and playing never changes it, while the copy was
    // one more thing the collector had to walk on every pause. The editor shares it between
    // undo snapshots for the same reason.
    const playable = stripInactiveLevels(project, playing);
    // The payloads are shared rather than copied, for the same reason as the actor table below:
    // a project holding a 206 MB model is 289 MB of base64, and cloning it for every Play costs
    // most of a gigabyte. That copy is what took the renderer down when Play was pressed on a
    // level with one big model in it — the runtime only ever reads an asset, and the objects are
    // copied so a write could not reach the editor's copy anyway.
    const snapshot = structuredClone({ ...playable, actors: undefined, assets: [] });
    delete snapshot.actors;
    if (project.actors !== undefined) snapshot.actors = project.actors;
    if (project.assets !== undefined) snapshot.assets = project.assets.map(asset => ({ ...asset }));
    else delete snapshot.assets;
    if (snapshot.game) selectGameLevel(snapshot, playing);
    // The level about to be played can place models the map on screen does not; the runtime reads
    // them synchronously (colliders, bounds), so they are here before it is built.
    previewModels = referencedModelAssets(snapshot);
    await modelsReady(snapshot);
    if (generation !== previewGeneration) throw new Error('Preview was stopped while loading.');
    const restored = savedGame ? restoreGameSave(snapshot, savedGame, identity) : null;
    installIntermission(snapshot);
    // A project imported before monsters dropped anything has pickup rules for the items its
    // levels place and nothing else, so the clip a zombieman leaves could not be taken. The
    // snapshot is throwaway, so this only has to happen for the level being played.
    installDroppedPickupRules(snapshot);
    // A crush-and-raise piston imported before the height rule was right was baked as a
    // four-unit twitch; repair it on the snapshot so a playtest sees it without a re-import.
    upgradeCrusherRules(snapshot);
    // A preview only ever plays the active level, and a level change builds a fresh
    // snapshot from the editor project, so the other levels' data is dead weight here:
    // on an imported game it is tens of megabytes of duplicated map data that the
    // browser's collector still has to walk while the level runs.
    for (const level of snapshot.game?.levels || []) {
      if (level.id === snapshot.game.active) continue;
      level.data = {};
      level.assetIds = [];
    }
    replacingPreview = true;
    if (runtime) {
      audioPlayer?.dispose(); audioPlayer = null;
      previewRenderer?.dispose(); previewRenderer = null;
      hudView?.dispose(); hudView = null;
      runtime = null;
    }
    previewCapsLocked = false;
    settingsStorageKey = `opendle-game-settings:${snapshot.title}`;
    let settings = resumeSettings;
    if (!settings) {
      const stored = localStorage.getItem(settingsStorageKey);
      try {
        const saved = stored ? JSON.parse(stored) : {};
        if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
          for (const key of Object.keys(VIRTUAL_MESH_SETTINGS)) delete saved[key];
        }
        settings = gameSettings(migrateGameSettings(saved));
      }
      catch (error) {
        if (!await askConfirm(`Saved game settings are invalid: ${error.message}. Reset them?`)) throw error;
        settings = gameSettings();
        localStorage.setItem(settingsStorageKey, JSON.stringify({ ...settings, version: GAME_SETTINGS_VERSION }));
      }
    }
    const { gameplay: gameplayTweaks, virtualMesh: virtualMeshSettings } = splitEngineTweaks(readEngineTweaks());
    Object.assign(settings, gameplayTweaks);
    audioPlayer = createAudioPlayer(snapshot, message => mouseStatus(message, true), undefined, primeAudio() || undefined);
    status('Loading renderer and embedded images (WebGPU preferred, WebGL fallback)...');
    const nextRuntime = restored?.runtime || createRuntime(snapshot, { settings, gameMode, progress,
      screen: gameMode && !start ? snapshot.gameMenus.entry : 'playing', addons: addonHost.runtime(),
      saveFiles: saveFileHost });
    // A restored runtime was built inside `restoreGameSave`, which has no host: attach it again.
    nextRuntime.saveFileHost = saveFileHost;
    // A restored game is a fresh runtime built inside `restoreGameSave`; the implementations are not
    // part of a save, so they are attached to it the same way they were attached to a new one.
    if (restored?.runtime) setAddonHooks(restored.runtime, addonHost.runtime());
    nextRuntime.gameMode = gameMode;
    nextRuntime.hudState.cursor = nextRuntime.gameScreen !== 'playing';
    if (statusBarHidden(snapshot.hud, nextRuntime.settings)) {
      // Our HUD *is* the status bar, so screen size 11 leaves nothing on screen. It was
      // also one stray click away in the Options menu, so a stored 11 is treated as an
      // accident: the bar comes back and the player can raise the size again on purpose.
      changeSetting(nextRuntime, 'viewSize', 10);
      nextRuntime.message = 'Screen size 11 hides the whole HUD, so it was set back to 10. Raise it in Options if you meant it.';
      nextRuntime.messageTime = 6;
    }
    publishSaveFiles(nextRuntime);
    try { nextRuntime.saveSlots = saveSlotLabels(await gameSaves.list(identity)); }
    catch (error) { nextRuntime.saveStatus = `Saved games unavailable: ${error.message}`; status(nextRuntime.saveStatus, true); }
    if (generation !== previewGeneration) throw new Error('Preview was stopped while loading.');
    await sceneLoadingDone;
    const editorForSharing = sceneEditor;
    await editorForSharing?.modelsReady();
    await editorForSharing?.rendererLease.whenAvailable();
    if (generation !== previewGeneration) throw new Error('Preview was stopped while loading.');
    if (version !== editVersion) throw new Error('Project changed while preview loaded. Play again.');
    const preview = await createPreview($('preview'), snapshot, nextRuntime, {
      virtualMeshSettings,
      engineSettings: readEngineTweaks(),
      sharedRenderer: editorForSharing === sceneEditor ? editorForSharing?.rendererLease : null,
      // A model whose textures had to be drawn smaller is a note that outlives the next status
      // line: the status bar is overwritten the moment the scene finishes loading.
      onMediaError: message => { mouseStatus(message, true); playtestLog.warn('render', message); },
    });
    if (generation !== previewGeneration) { preview.dispose(); throw new Error('Preview was stopped while loading.'); }
    if (version !== editVersion) { preview.dispose(); throw new Error('Project changed while preview loaded. Play again.'); }
    previewRenderer = preview;
    if (restored?.physicsData) nextRuntime.physics.restoreState(restored.physicsData);
    runtime = nextRuntime;
    settingsRevision = -1;
    previewProject = snapshot;
    // Addons that care about a level starting get it with the game already in hand.
    addonHost.emit('levelStart', nextRuntime, snapshot);
    previewSaveIdentity = identity;
    hudView = createHUDView($('hud-overlay'), snapshot, {
      click: id => { if (runtime?.hudState.cursor && !runtime.bindingKey) runtime.hudState.clicked.add(id); },
      error: message => mouseStatus(message, true),
    });
    // ACS HudMessages sit above the HUD and below the menu: a title screen draws its logo
    // with one, and the menu is opened on top of it.
    acsHud?.dispose();
    acsHost?.remove();
    acsHost = document.createElement('div');
    acsHost.id = 'acs-overlay';
    acsHost.setAttribute('aria-live', 'off');
    acsHost.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:8900;overflow:hidden;';
    $('preview-stage').append(acsHost);
    acsHud = createAcsHud(acsHost, snapshot);
    $('preview-title').textContent = `${snapshot.title}${snapshot.game ? ` / ${snapshot.game.active}` : ''}`;
    watchPlaceholders();
    reportedStalls = 0;
    reportedSlowFrames = 0; reportedSlowWorst = 0; slowFrameReports = 0;
    frameBudget.reset();
    watchLongTasks();
    playtestLog.setContext({
      project: snapshot.title,
      level: snapshot.game ? `${snapshot.game.active} — ${(snapshot.game.levels || []).find(level => level.id === snapshot.game.active)?.name || ''}` : snapshot.title,
      difficulty: `difficulty ${runtime.settings.difficulty}`,
      music: runtime.environment?.music || project.environment?.music || 'none',
      renderer: preview.rendererStatus?.backend,
      mode: gameMode ? 'game' : 'level',
      levels: snapshot.game?.levels?.length,
      // A missing status bar is usually a screen-size or import question, so the
      // log records what the HUD actually contains and what the view shows.
      viewSize: runtime.settings.viewSize,
      hudElements: (snapshot.hud?.elements || []).length,
      statusBarElements: (snapshot.hud?.elements || []).filter(element => element.statusbar).length,
      sky: (snapshot.assets || []).find(asset => asset.id === snapshot.environment?.skyAsset)?.name || null,
      url: location.href,
      app: engineVersion ? `OpenDLE: Studio ${engineVersion}` : 'OpenDLE: Studio',
    });
    playtestLog.info('playtest', `${gameMode ? 'Game' : 'Level'} preview ready`, {
      level: snapshot.game?.active, backend: preview.rendererStatus?.backend,
      levels: snapshot.game?.levels?.length,
    });
    $('play-level-label').hidden = !snapshot.game;
    $('play-level').replaceChildren(...(snapshot.game?.levels || []).map(level =>
      new Option(`${level.id} — ${level.name}`, level.id, false, level.id === snapshot.game.active)));
    $('preview-controls').textContent = runtime.scriptedInput
      ? 'Editable Engine controls: WASD / arrows / mouse look. Space: jump (editor Engine Settings). E: use doors and switches. Left mouse: fire selected weapon (pistol/shotgun bullets are instant hitscan, not flying missiles). 1-9: select owned weapons (8=chainsaw, 9=super shotgun). Right-drag: look without capture. Tab: HUD cursor. Escape opens the pause menu.'
      : 'Click: mouse look (or left-drag). Escape opens the pause menu. WASD moves, arrows turn, Space jumps; E / F / Q trigger events.';
    if (!$('play-dialog').open) $('play-dialog').showModal();
    $('preview').focus(); keys.clear(); pressed.clear();
    if (!restored) stepRuntime(snapshot, runtime, 0, keys);
    hudView.update(runtime);
    mouseStatus('Mouse is free. Click the view or Capture mouse. If the browser blocks capture, use drag-look or open this URL in a desktop browser.');
    if (runtime.saveStatus) status(runtime.saveStatus, true);
    else status(`${preview.rendererStatus?.backend || 'GPU'} preview ready${preview.rendererStatus?.fallbackReason ? ` — ${preview.rendererStatus.fallbackReason}` : ''}`);
  } catch (error) {
    // A start the user cancelled is not a failure, and it must not tear down the preview that
    // replaced it: the generation has moved on, so this start no longer owns anything.
    if (generation !== previewGeneration) return;
    if (replacingPreview || !runtime) stopPreview();
    throw error;
  }
  finally {
    if (generation === previewGeneration) {
      previewLoading = false; $('play').disabled = false; $('play-game').disabled = false; $('play-level').disabled = false;
    }
  }
}
function saveSlotLabels(slots) {
  return Array.from({ length: 6 }, (_, index) => {
    const slot = slots.find(slot => slot?.slot === index + 1);
    return slot ? `${slot.levelId || 'Level'} / ${new Date(slot.createdAt).toLocaleString()}` : '';
  });
}
/**
 * Save files: the documents a rule writes and reads, kept in browser storage under their name.
 *
 * The text is exactly the `.json` a player can download and keep, so what the game saves and what
 * the Save files dialog exports are the same bytes — there is no second format to drift.
 */
const SAVE_FILE_PREFIX = 'opendle-save-file:';
function saveFileKeys() {
  const names = [];
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key || !key.startsWith(SAVE_FILE_PREFIX)) continue;
      const name = key.slice(SAVE_FILE_PREFIX.length);
      try { names.push(saveFileName(name)); } catch { /* an entry the engine would not write is ignored */ }
    }
  } catch { /* storage unavailable: the list is empty and a save reports why */ }
  return names.sort((a, b) => a.localeCompare(b));
}
function readSaveFile(name) {
  const key = `${SAVE_FILE_PREFIX}${saveFileName(name)}`;
  try { return localStorage.getItem(key); }
  catch (error) { throw new Error(`Browser storage is unavailable: ${error.message}`); }
}
function writeSaveFile(name, text) {
  const key = `${SAVE_FILE_PREFIX}${saveFileName(name)}`;
  try { localStorage.setItem(key, text); }
  catch (error) { throw new Error(`Could not write the save file: ${error.message}`); }
}
function removeSaveFile(name) {
  try { localStorage.removeItem(`${SAVE_FILE_PREFIX}${saveFileName(name)}`); }
  catch (error) { throw new Error(`Could not remove the save file: ${error.message}`); }
}
/** The store the runtime writes and reads through; `identity` is read lazily, once a preview exists. */
const saveFileHost = {
  read: name => readSaveFile(name),
  write: (name, text) => writeSaveFile(name, text),
  list: () => saveFileKeys(),
  get identity() { return previewSaveIdentity; },
};
/** Tells the running game which save files exist, so a rule can ask before loading one. */
function publishSaveFiles(session) {
  if (session) session.saveFiles = new Set(saveFileKeys());
  return session?.saveFiles || new Set();
}
async function processGameSave(request) {
  if (saveBusy || !runtime || previewLoading) return;
  const session = runtime, identity = previewSaveIdentity;
  saveBusy = true;
  const saving = request.type === 'save' || request.type === 'save-file';
  const label = request.type.endsWith('-file') ? request.file : `slot ${request.slot}`;
  try {
    session.saveStatus = `${saving ? 'Saving' : 'Loading'} ${label}...`;
    session.saveFileError = '';
    if (request.type === 'save') {
      const record = captureGameSave(previewProject, session, identity);
      await gameSaves.save(identity, request.slot, record);
      const slots = await gameSaves.list(identity);
      if (runtime === session) {
        session.saveSlots = saveSlotLabels(slots);
        session.saveStatus = `Game saved in slot ${request.slot}.`;
        setGameScreen(session, 'save');
      }
    } else if (request.type === 'save-file') {
      // A whole-game file: the record needs the game identity and a restore restarts the preview,
      // so it goes through a request. Variable files are written by the rule itself, immediately.
      const document = saveFileDocument({ kind: 'game', name: request.file, identity,
        levelId: previewProject.game?.active ?? null, record: captureGameSave(previewProject, session, identity) });
      writeSaveFile(request.file, serializeSaveFile(document));
      if (runtime === session) {
        publishSaveFiles(session);
        session.saveFileError = '';
        session.saveStatus = `Saved the game to the save file ${request.file}.`;
      }
    } else if (request.type === 'load-file') {
      const text = readSaveFile(request.file);
      if (text === null) throw new Error(`there is no save file named ${request.file}`);
      const document = parseSaveFile(text);
      if (document.kind !== 'game') throw new Error(`${request.file} holds variables, not a whole game`);
      if (runtime === session) {
        // The record is the same shape a save slot holds, so a full-state save file resumes through
        // exactly the path a slot load takes — including the campaign level the record names.
        await beginPreview(session.gameMode, session.settings, true, undefined, undefined, document.record);
      }
    } else {
      const record = await gameSaves.load(identity, request.slot);
      if (runtime === session) await beginPreview(session.gameMode, session.settings, true, undefined, undefined, record);
    }
  } catch (error) {
    if (runtime === session) {
      session.saveStatus = `${saving ? 'Save' : 'Load'} failed: ${error.message}`;
      session.saveFileError = error.message;
    }
    status(`${saving ? 'Save' : 'Load'} failed: ${error.message}`, true);
  } finally { saveBusy = false; }
}
/** The Save files dialog: the same documents the rules write, as files a player can keep. */
function saveFileRow(name) {
  const row = document.createElement('div');
  row.className = 'save-file-row';
  const label = document.createElement('span');
  label.className = 'save-file-name';
  label.textContent = name;
  const detail = document.createElement('span');
  detail.className = 'save-file-detail';
  let kind = '';
  try {
    const document = parseSaveFile(readSaveFile(name) || '');
    kind = document.kind === 'game' ? 'whole game' : `${Object.keys(document.variables).length} variable(s)`;
    detail.textContent = `${kind} · ${new Date(document.createdAt).toLocaleString()}`;
  } catch (error) { detail.textContent = `unreadable: ${error.message}`; }
  const download = button('Download', () => {
    try {
      const text = readSaveFile(name);
      if (text === null) throw new Error('the file is gone');
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url; link.download = `${name}.json`;
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      $('save-files-status').textContent = `Downloaded ${name}.json.`;
    } catch (error) { $('save-files-status').textContent = `Could not download ${name}: ${error.message}`; }
  }, 'save-file-action');
  const remove = button('Delete', () => {
    try {
      removeSaveFile(name);
      publishSaveFiles(runtime);
      renderSaveFiles();
      $('save-files-status').textContent = `Deleted ${name}.`;
    } catch (error) { $('save-files-status').textContent = `Could not delete ${name}: ${error.message}`; }
  }, 'save-file-action');
  row.append(label, detail, download, remove);
  return row;
}
function renderSaveFiles() {
  const host = $('save-files-list');
  const names = saveFileKeys();
  host.replaceChildren(...(names.length ? names.map(saveFileRow)
    : [Object.assign(document.createElement('p'), { className: 'muted', textContent: 'No save file yet. A rule that saves writes the first one.' })]));
}
$('save-files').addEventListener('click', () => {
  renderSaveFiles();
  $('save-files-status').textContent = '';
  $('save-files-dialog').showModal();
});
$('save-files-close').addEventListener('click', () => $('save-files-dialog').close());
$('save-files-import').addEventListener('click', () => $('save-files-input').click());
$('save-files-input').addEventListener('change', async () => {
  const files = [...$('save-files-input').files];
  if (!files.length) return;
  const saved = new Set(), kept = new Set(), refused = [];
  for (const file of files) {
    try {
      const parsed = parseSaveFile(await file.text());
      // Importing a file a player already has would throw their own save away without a word,
      // so it asks first — the same courtesy a rule's save gives before it overwrites a slot.
      if (saveFileKeys().includes(parsed.name) &&
        !await askConfirm(`Replace the save file ${parsed.name} in this browser? The one already there is lost.`)) {
        kept.add(parsed.name); continue;
      }
      writeSaveFile(parsed.name, serializeSaveFile(parsed));
      saved.add(parsed.name);
    } catch (error) { refused.push(`${file.name}: ${error.message}`); }
  }
  $('save-files-input').value = '';
  publishSaveFiles(runtime);
  renderSaveFiles();
  $('save-files-status').textContent = [
    saved.size ? `Imported ${[...saved].join(', ')}.` : '',
    kept.size ? `Kept the save file already here: ${[...kept].join(', ')}.` : '',
    refused.length ? `Refused ${refused.join('; ')}` : '',
  ].filter(Boolean).join(' ');
});
$('play-level').addEventListener('change', guard(async () => {
  if (!runtime || previewLoading) return;
  hudWarningShown = false; musicReported = false;
  await beginPreview(runtime.gameMode, structuredClone(runtime.settings), true, $('play-level').value);
}));
$('play').addEventListener('click', guard(() => { primeAudio(); hudWarningShown = false; musicReported = false; return beginPreview(false); }));
$('play-game').addEventListener('click', guard(() => { primeAudio(); hudWarningShown = false; musicReported = false; return beginPreview(true); }));
// Browsers only allow audio to start inside a user gesture. Creating the
// AudioContext here (not after the asynchronous preview setup) keeps sound and
// music working even when loading takes seconds.
function primeAudio() {
  if (audioContext) { audioContext.resume().catch(() => {}); return audioContext; }
  const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!Context) return null;
  try { audioContext = new Context(); audioContext.resume().catch(() => {}); }
  catch { audioContext = null; }
  return audioContext;
}
function pauseGame() {
  if (!runtime || !runtime.hasGame) return;
  setGameScreen(runtime, runtime.gameScreen === 'playing' ? 'pause' : 'playing');
  runtime.bindingKey = null; keys.clear(); pressed.clear(); syncHUDCursor();
}
$('pause-game').addEventListener('click', pauseGame);
async function togglePreviewFullscreen() {
  // An automation window is hidden on purpose; a fullscreen request would put it on screen.
  if (automationMode) throw new Error('Fullscreen is unavailable in an automation window.');
  if (!document.fullscreenEnabled) throw new Error('Fullscreen is unavailable in this browser or embedded preview. Open in system browser.');
  if (document.fullscreenElement) await document.exitFullscreen();
  else await fullscreenWithEscapeLock($('preview-stage'), navigator.keyboard, message => mouseStatus(message, true));
}
$('preview-fullscreen').addEventListener('click', guard(togglePreviewFullscreen));
$('stop').addEventListener('click', stopPreview);
function backFromGameMenu(event) {
  // The dialog's own `cancel` event, the Escape key and a controller's Circle all land here.
  event?.preventDefault?.();
  if (runtime?.bindingKey) { runtime.bindingKey = null; return; }
  if (!runtime) return;
  if (runtime.gameScreen === 'playing' || runtime.gameScreen === 'pause') pauseGame();
  else {
    setGameScreen(runtime, runtime.gameScreen === 'title' ? 'quit' : 'return');
  }
}
$('play-dialog').addEventListener('cancel', backFromGameMenu);
$('preview').addEventListener('click', () => {
  if (!runtime || runtime.hudState.cursor) return;
  $('preview').focus();
  if (draggedLook) { draggedLook = false; return; }
  captureMouse();
});
// Pointer capture is an enhancement (it keeps drag-look working outside the canvas)
// and the browser throws InvalidStateError when the pointer is already gone, so a
// failed capture must never escape as an uncaught error.
function capturePointer(element, pointerId) {
  try { element.setPointerCapture(pointerId); } catch { /* capture is best effort */ }
}
$('preview').addEventListener('pointerdown', event => {
  if (runtime?.bindingKey) {
    try { bindKey(runtime, `Mouse${event.button}`); } catch (error) { mouseStatus(error.message, true); }
    return;
  }
  if (previewRenderer?.handlePointerDown?.(event)) {
    keys.delete('Mouse0'); pressed.delete('Mouse0');
    return;
  }
  if (!runtime || runtime.hudState.cursor) return;
  if (runtime.scriptedInput && event.button === 2) {
    if (!keys.has('Mouse2')) pressed.add('Mouse2');
    keys.add('Mouse2');
  }
  if (runtime.scriptedInput && event.button === 0) {
    if (!keys.has('Mouse0')) pressed.add('Mouse0');
    keys.add('Mouse0'); $('preview').focus(); capturePointer($('preview'), event.pointerId); return;
  }
  if (event.button !== (runtime.scriptedInput ? 2 : 0) || document.pointerLockElement === $('preview')) return;
  $('preview').focus(); draggedLook = false;
  lookDrag = { id: event.pointerId, x: event.clientX, y: event.clientY };
  capturePointer($('preview'), event.pointerId);
});
$('preview').addEventListener('pointermove', event => {
  if (!runtime || runtime.hudState.cursor || !lookDrag || event.pointerId !== lookDrag.id || document.pointerLockElement === $('preview')) return;
  const dx = event.clientX - lookDrag.x, dy = event.clientY - lookDrag.y;
  if (dx || dy) { lookPlayer(runtime, dx, dy); draggedLook = true; }
  lookDrag.x = event.clientX; lookDrag.y = event.clientY;
});
$('preview').addEventListener('contextmenu', event => event.preventDefault());
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) $('preview').addEventListener(type, () => {
  lookDrag = null; keys.delete('Mouse0'); keys.delete('Mouse2');
});
document.addEventListener('pointerlockchange', () => {
  // Only the buttons: the lock can swallow their release, but the keyboard is not the pointer's
  // business, and clearing it here stopped a running player the first time a click took the lock.
  lookDrag = null;
  for (const code of ['Mouse0', 'Mouse2']) { keys.delete(code); pressed.delete(code); }
  const locked = document.pointerLockElement === $('preview');
  if (locked) { lockWanted = true; previewUnlockPending = false; }
  if (!runtime && locked) { document.exitPointerLock(); return; }
  if (runtime && locked) $('preview').focus();
  if (!locked && (previewPointerLocked || previewEscapeReleased) && document.hasFocus() &&
    runtime?.gameScreen === 'playing' && !runtime.hudState.cursor) {
    previewUnlockPending = true;
    if (previewEscapeReleased) { previewUnlockPending = false; previewEscapeReleased = false; pauseGame(); }
  }
  previewPointerLocked = locked;
  if (runtime) mouseStatus(locked
    ? 'Mouse look active. Escape opens the pause menu.'
    : runtime.gameScreen !== 'playing' ? 'Game menu active. Gameplay is paused.'
    : 'Cursor released. Click the preview to resume mouse look.');
});
document.addEventListener('pointerlockerror', () => {
  const session = runtime;
  setTimeout(() => {
    if (runtime && runtime === session && $('mouse-status').textContent.startsWith('Requesting mouse capture')) {
      mouseStatus(`Browser refused mouse capture. Hold ${runtime.scriptedInput ? 'right' : 'left'} mouse and drag to look. For unrestricted capture, open ${location.origin} in a desktop browser and click Capture mouse.`, true);
    }
  }, 0);
});
document.addEventListener('mousemove', event => {
  if (runtime && !runtime.hudState.cursor && document.pointerLockElement === $('preview')) lookPlayer(runtime, event.movementX, event.movementY);
});
/**
 * One menu key, from the keyboard or from a controller.
 *
 * Menus are driven through the DOM — the focused row is focused and activated by clicking it — so
 * a controller cannot reach them by adding codes to the key set alone: a synthetic keypress would
 * be the other way, and then one press would arrive twice. One function both callers share is
 * what keeps a pad and a keyboard the same thing here too.
 *
 * Answers whether the press was a menu key, so the caller knows not to treat it as gameplay.
 */
function handleMenuKey(code) {
  if (!runtime || runtime.gameScreen === 'playing') return false;
  if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Escape'].includes(code)) return false;
  if (code === 'Escape') { backFromGameMenu(); return true; }
  if (['ArrowLeft', 'ArrowRight'].includes(code)) {
    if (!keys.has(code)) pressed.add(code);
    keys.add(code);
    return true;
  }
  const buttons = [...$('hud-overlay').querySelectorAll('[role="button"]')]
    .filter(node => node.tabIndex === 0 && node.dataset.menuSelectable !== 'false');
  const index = buttons.findIndex(node => node.dataset.hudId === runtime.hudState.focused);
  if (code === 'Enter') buttons[index < 0 ? 0 : index]?.click();
  else buttons[(index < 0 ? code === 'ArrowDown' ? 0 : buttons.length - 1
    : (index + (code === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length)]?.focus();
  return true;
}

document.addEventListener('keydown', event => {
  previewUnlockPending = false;
  if (event.code === 'Escape') { previewEscapeDown = true; previewEscapeReleased = false; }
  if (runtime && $('play-dialog').open) {
    if (event.target === $('play-level')) return;
    if (runtime.bindingKey && event.code !== 'Escape') {
      event.preventDefault();
      try { bindKey(runtime, event.code); } catch (error) { mouseStatus(error.message, true); }
      return;
    }
    if (runtime.gameScreen !== 'playing') {
      if (handleMenuKey(event.code)) { event.preventDefault(); event.stopPropagation(); }
      return;
    }
  }
  if (!runtime || !(document.activeElement === $('preview') || event.code === 'Tab' && $('play-dialog').contains(document.activeElement))) return;
  if (INPUT_KEYS.includes(event.code) || validBinding(event.code)) event.preventDefault();
  // CapsLock is the always-run latch, not a held key: the press toggles it, and the runtime reads it
  // from the held set. Reading the light from its own key event left the player running for ever on
  // browsers that report the state the toggle is leaving.
  if (event.code === 'CapsLock') { syncPreviewCapsLock(event); return; }
  if (!keys.has(event.code)) pressed.add(event.code);
  keys.add(event.code);
  syncPreviewCapsLock(event);
}, true);
document.addEventListener('keyup', event => {
  syncPreviewCapsLock(event);
  if (event.code === 'Escape' && previewUnlockPending && runtime?.gameScreen === 'playing' && !runtime.hudState.cursor)
    pauseGame();
  if (event.code === 'Escape') {
    previewEscapeReleased = !previewEscapeDown && document.pointerLockElement === $('preview');
    previewEscapeDown = false; previewUnlockPending = false;
  }
  if (event.code !== 'CapsLock') keys.delete(event.code);
});

/**
 * Says what is plugged in, in the status line and in the pause menu's own readout, so "the
 * controller does not work" has an answer the player can see.
 */
function setControllerStatus(state, report) {
  state.controllerStatus = report;
  // The menu's binding reads this, so the change has to look like a setting change to redraw.
  if (state.hudState) state.hudState.controller = report;
  state.settingsRevision++;
  status(report ? `Controller connected: ${report}` : 'Controller disconnected');
}

/** What the pads said last frame, for the sticks' hysteresis and the buttons' press edges. */
let padState = { held: new Map(), sticks: new Map(), looks: new Map() };
let padReport = '';
/**
 * Reads the controllers once per frame.
 *
 * Nothing else in the engine knows a pad exists: this answers with the same key codes the
 * keyboard produces plus a look delta for the right stick, so the runtime, the menus and the
 * event sheet need no controller code at all. The only visible side effect is a line saying what
 * is plugged in, which is the difference between "the controller is not working" and "the
 * controller is not connected".
 */
function pollGamepads(state, dt) {
  const empty = { keys: new Set(), pressed: new Set() };
  if (!navigator.getGamepads || !state.settings.gamepadEnabled) {
    if (padReport) setControllerStatus(state, '');
    return empty;
  }
  const pads = [...navigator.getGamepads()].filter(Boolean);
  // On a menu screen the same buttons mean confirm and back rather than jump and use: see
  // PAD_MENU_ACTIONS — a Circle that meant Escape while playing would pause the game on a door.
  const result = readGamepads(pads, state.settings, padState, { menu: state.gameScreen !== 'playing' });
  padState = { held: result.held, sticks: result.sticks, looks: result.looks };
  // What a rule reads: buttons by name and sticks by travel, rather than the key codes the rest of
  // the engine works in. Without this the controller conditions could never be true.
  state.pad = controllerSnapshot(result);
  const report = result.connected.length
    ? result.connected.map(pad => `${pad.name}${pad.standard ? '' : ' (unsupported layout)'}`).join(', ')
    : '';
  // Only a change is announced: a status line every frame is noise, and the pause menu carries
  // the same text for anyone who missed it.
  if (report !== padReport) {
    padReport = report;
    setControllerStatus(state, report);
  }
  // A menu is driven through the DOM, so its presses go through the same menu handler the
  // keyboard uses; in play the codes are merged into the key set and the runtime reads them.
  for (const code of result.pressed) handleMenuKey(code);
  const look = gamepadLook(result, dt);
  if ((look.x || look.y) && !state.hudState.cursor) lookPlayer(state, look.x, look.y);
  return result;
}
/** The play preview's CapsLock latch, kept in the same held set the keys use. */
let previewCapsLocked = false;
function syncPreviewCapsLock(event) {
  previewCapsLocked = capsLockState(previewCapsLocked, event);
  if (previewCapsLocked) keys.add('CapsLock'); else keys.delete('CapsLock');
}
window.addEventListener('blur', () => {
  previewUnlockPending = false; previewEscapeDown = false; previewEscapeReleased = false;
  lookDrag = null; keys.clear(); pressed.clear();
  if (previewCapsLocked) keys.add('CapsLock');
  if (runtime) { runtime.input.mouseX = 0; runtime.input.mouseY = 0; }
  if (document.pointerLockElement === $('preview')) document.exitPointerLock();
});
$('preview').addEventListener('blur', () => {
  keys.clear(); pressed.clear();
  if (previewCapsLocked) keys.add('CapsLock');
});
let lastFrame = performance.now();
function frame(now) {
  const dt = (now - lastFrame) / 1000; lastFrame = now;
  const frameStart = performance.now();
  // The heap a frame starts with: a slow frame that ends with a much smaller one was a
  // garbage collection, not work this code did.
  frameParts.heapBefore = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : 0;
  if (runtime) {
    try {
      const onMenu = runtime.gameScreen !== 'playing';
      previewRenderer?.updateScreenInteraction?.();
      addonHost.emit('beforeStep', runtime, dt);
      // A controller is the same input as the keyboard: its buttons add the key codes its actions
      // are bound to, and its right stick turns the view the way the mouse does. Both are added
      // here, once per frame, so an event, an ACS button bit or a menu row cannot tell them apart.
      const pad = pollGamepads(runtime, dt);
      const heldKeys = pad.keys.size ? new Set([...keys, ...pad.keys]) : keys;
      const pressedKeys = pad.pressed.size ? new Set([...pressed, ...pad.pressed]) : pressed;
      stepRuntime(previewProject, runtime, dt, onMenu ? heldKeys : mappedKeys(heldKeys, runtime.settings),
        onMenu ? pressedKeys : mappedKeys(pressedKeys, runtime.settings)); pressed.clear();
      addonHost.emit('afterStep', runtime, dt);
      addonHost.emit('frame', dt, runtime);
      if (settingsRevision !== runtime.settingsRevision) {
        settingsRevision = runtime.settingsRevision;
        try { localStorage.setItem(settingsStorageKey, JSON.stringify(gameSettingsForStorage(runtime.settings))); }
        catch (error) { mouseStatus(`Settings could not be saved: ${error.message}`, true); }
      }
      const requests = runtime.menuRequests.splice(0);
      // A frame can ask for more than one save: two rules, or a checkpoint and a record of it. Each
      // request is queued rather than only the first, because the work is asynchronous and both
      // writes have to land in the order the rules asked for them.
      for (const request of requests.filter(request => ['save', 'load', 'save-file', 'load-file'].includes(request?.type))) {
        saveQueue = saveQueue.then(() => processGameSave(request)).catch(() => {});
      }
      const levelRequest = requests.find(request => request?.type === 'level');
      if (levelRequest) {
        const settings = structuredClone(runtime.settings), mode = runtime.gameMode;
        // The ACS globals travel with the player (GZDoom clears only map and world variables when a
        // new map is set up); a campaign counter kept in a `global` variable used to reset on every
        // level change, so a hub's tally restarted each time the player came back.
        const progress = levelRequest.carryProgress ? { playerStats: runtime.playerStats, doomRandom: runtime.doomRandom,
          inventory: runtime.inventory, scriptGlobals: runtime.scripts?.globals?.() ?? null,
          // The torch is the player's, so it is still in their hand on the next map: a level change
          // that dropped it was the report this feature was rewritten for.
          flashlight: runtime.flashlight } : null;
        beginPreview(mode, settings, true, levelRequest.levelId, progress)
          .catch(error => { stopPreview(); status(`Level change failed: ${error.message}`, true); });
        requestAnimationFrame(frame); return;
      }
      if (requests.includes('complete')) status('Campaign complete. Choose New game or select another level.');
      if (requests.includes('quit')) { stopPreview(); requestAnimationFrame(frame); return; }
      if (requests.includes('fullscreen')) {
        togglePreviewFullscreen().catch(error => mouseStatus(`Fullscreen failed: ${error.message}`, true));
      }
      const startRequest = requests.find(request => request?.type === 'start');
      if (requests.includes('start') || startRequest) {
        const settings = structuredClone(runtime.settings), mode = runtime.gameMode;
        beginPreview(mode, settings, true, startRequest?.levelId).catch(error => status(`New game failed: ${error.message}`, true));
        requestAnimationFrame(frame); return;
      }
      frameParts.step = performance.now() - frameStart;
      // A rumble a rule asked for is played by whoever holds the controllers, which is this page.
      if (runtime.rumbles?.length) {
        const pads = navigator.getGamepads ? [...navigator.getGamepads()].filter(Boolean) : [];
        for (const request of runtime.rumbles.splice(0)) {
          if (request.stop) stopRumble(pads);
          else playRumble(pads, rumbleEffect(request));
        }
      }
      audioPlayer?.update(runtime);
      frameParts.audio = performance.now() - frameStart - frameParts.step;
      previewRenderer.render(runtime, runtime.gameScreen === 'playing' || runtime.ambientWorld ? dt : 0);
      frameParts.render = performance.now() - frameStart - frameParts.step - frameParts.audio;
      reportPlaytestFailures(runtime);
      reportFrameStalls(runtime);
      recordHUDFrame(runtime, now);
      syncHUDCursor(); syncStatusBarButton(); hudView?.update(runtime);
      acsHud?.update(runtime, acsViewBox());
      if (!musicReported && audioPlayer?.musicInfo) {
        const music = audioPlayer.musicInfo();
        if (music.playing || (music.hasMusicAssets && music.requested) || !music.hasMusicAssets) {
          musicReported = true;
          if (music.playing) {
            status(`Music: ${music.track}${music.volume === 0 ? ' — music volume is 0, raise it in Options' : ''}`, music.volume === 0);
          } else if (music.error) {
            // A track that is present but cannot be decoded must not be reported as
            // missing: the reason the import produced no playback is in the error.
            status(`Music ${music.requested || ''} could not be played: ${music.error}`, true);
          } else if (music.requested && !music.track) {
            status(`Music ${music.requested} is not embedded in this project. Reimport the game to add its MIDI/MUS soundtrack.`, true);
          } else if (!music.hasMusicAssets) {
            status('No music assets in this project. Reimport the game with the current version to add MIDI/MUS soundtracks.', true);
          }
        }
      }
      if (!hudWarningShown && runtime.gameScreen === 'playing' && hudView?.nodes?.size) {
        hudWarningShown = true;
        if (![...hudView.nodes.values()].some(entry => !entry.node.hidden)) {
          const hiddenBySize = statusBarHidden(previewProject.hud, runtime.settings);
          status(hiddenBySize
            ? 'The status bar is hidden because Screen size is 11. Open Options and raise Screen size (- gives a smaller screen, + shows the bar), or reset settings.'
            : 'No HUD elements are visible. Check HUD element visibility and display mode in the HUD designer.', true);
        }
      }
    } catch (error) { stopPreview(); status(`Preview failed: ${error.message}`, true); }
    if (!runtime) { requestAnimationFrame(frame); return; }
    $('game-message').textContent = !previewProject.hud && runtime.messageTime > 0 ? runtime.message : '';
    $('game-variables').textContent = [
      ...(!previewProject.hud && runtime.hud ? [`Health: ${runtime.playerStats.health}`, `Armor: ${runtime.playerStats.armor}`, `Bullets: ${runtime.playerStats.bullets}`] : []),
      ...(!previewProject.hud ? Object.entries(runtime.variables).map(([key, value]) => `${key}: ${value}`) : []),
    ].join('  /  ');
    frameParts.hud = performance.now() - frameStart - frameParts.step - frameParts.audio - frameParts.render;
    if (frameBudget.push(performance.now() - frameStart, frameParts)) reportSlowFrame();
  } else if (project && !$('scene-panel').hidden) {
    // The scene object editor draws its own canvas: redraws keep it in step with
    // window resizes and edits made from anywhere else (undo, inspector, import).
    try { sceneObjectEditor?.frame(dt); } catch (error) { status(`Scene editor failed: ${error.message}`, true); }
  } else if (project && !$('map-panel').hidden) {
    if (sceneMode === '3d') {
      if (sceneEditor && !previewLoading && !sceneEditor.suspended() && sceneProject !== project && !sceneLoading) {
        if (!updateSceneInPlace()) refreshScene();
      }
      try { sceneEditor?.frame(dt); } catch (error) { status(`3D editor failed: ${error.message}`, true); setSceneMode('2d'); }
    } else {
      resizeMap();
      if (mapNeedsDraw) { drawMap(); mapNeedsDraw = false; }
    }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
document.querySelectorAll('[data-tab]').forEach(element => element.addEventListener('click', () => showTab(element.dataset.tab)));
$('title').addEventListener('change', guard(() => edit(next => { next.title = $('title').value; })));
$('fit').addEventListener('click', fitMap);
$('map-projection').addEventListener('change', () => {
  mapProjection = $('map-projection').value;
  camera.x = 0; camera.y = 0;
  mapNeedsDraw = true;
  const label = mapProjection === 'xy' ? 'Top / XY' : mapProjection === 'xz' ? 'Front / XZ' : 'Side / YZ';
  $('scene-hint').textContent = `${label} orthographic viewport · wheel zoom · right-drag pan · Shift snap bypass`;
});
$('grid').addEventListener('change', () => { mapNeedsDraw = true; });
$('save').addEventListener('click', guard(saveProject));
$('reload').addEventListener('click', guard(() => reloadProject()));
$('projects').addEventListener('change', guard(async () => {
  const id = $('projects').value;
  if (!id || id === projectId) return;
  try { await savePendingProject(); }
  catch (error) { await refreshProjects(); throw error; }
  return withProjectOperation(async () => {
    const version = editVersion;
    const result = await api('/api/projects/open', { method: 'POST', body: JSON.stringify({ id }) });
    await hydrateProjectAssets(result.project);
    if (version !== editVersion) throw new Error('Project changed while opening another project. Your current edits were kept; retry opening when ready.');
    cutTool?.cancel();
    project = validateProject(result.project);
    documentGeneration++; documentSession = {}; bindProject(result);
    rememberStoredPayloads(project);
    dirty = Boolean(upgradeSceneInstances(project));
    editVersion++;
    history = []; future = []; selection = null; scriptScope = '$all';
    $('dirty').textContent = badgeText();
    render(); fitMap();
    if (globalThis.__opendleWindows?.isMain !== false) projectAutosave.schedule();
    await refreshProjects();
    status(`Opened stored project "${project.title}"; it reopens next time`);
  });
}));
/**
 * The terrain panel holds the heights and the paint in live fields, so it only sees a snapshot it
 * did not produce when the document is restored or replaced — never during an ordinary edit,
 * where reloading would discard the stroke being painted.
 */
function refreshTerrainPanel() {
  if (!$('terrain-panel').hidden) terrainPanel.render();
}
$('undo').addEventListener('click', () => {
  closeBrushAmend();
  if (meshKnifeDraft) cancelMeshKnife();
  if (!history.length) return;
  // Projects are never mutated in place (see cloneProjectForEdit), so the current
  // value is already a safe snapshot and needs no copy.
  future.push(historySnapshot()); restoreHistory(history.pop()); dirty = true; editVersion++;
  persistDraft(); render(); refreshTerrainPanel(); status('Undone');
  // A detached window edits the same document, so an undo has to reach it like any other change.
  globalThis.__opendleWindows?.commit(project);
});
$('redo').addEventListener('click', () => {
  closeBrushAmend();
  if (meshKnifeDraft) cancelMeshKnife();
  if (!future.length) return;
  history.push(historySnapshot()); restoreHistory(future.pop()); dirty = true; editVersion++;
  persistDraft(); render(); refreshTerrainPanel(); status('Redone');
  globalThis.__opendleWindows?.commit(project);
});
$('new').addEventListener('click', guard(async () => {
  if (await askConfirm('Create a new project? You can undo this change.')) await replaceDocument(installEngineScripts(createProject(), { organizeStarter: true }), 'New project created with editable Engine sheets');
}));
/**
 * Quake-family `.map` import: as a clean project, or as another layout in this one.
 *
 * The two modes exist because they answer different questions. A new project is "open this map";
 * adding a layout is "this map belongs beside the one I am working on", and it is listed in the
 * Layouts section with the rest of the project's levels.
 */
let pendingMapImport = null;
const levelIdFor = uniqueLevelId;

/**
 * A level document for the imported map: the shared starter's shape, with an empty map and no
 * rules — the starter's rules point at an object this map does not have.
 */
function importedLevelData(parsed, textures) {
  // A level's data must not nest the shared fields (title among them): the layout's own name lives
  // in `level.name`, which is what the Layouts list and the level selector read.
  const data = levelData(createProject());
  data.map = { vertices: [], walls: [], sectors: [], entities: [], brushes: [] };
  data.events = [];
  data.timesheets = [];
  data.paths = [];
  data.variables = {};
  applyIdTechMap(data, parsed, { textures });
  return data;
}

function addMapAsLayout(project, parsed, { assets = [], textures } = {}) {
  // The level's own pictures travel with the project, not with the level: `assets` is shared by every
  // layout, so the same texture is one asset however many maps use it.
  const fresh = (assets || []).filter(asset => !(project.assets || []).some(existing => existing.id === asset.id));
  if (fresh.length) project.assets = [...(project.assets || []), ...fresh];
  if (!project.game) {
    // The document that is open becomes the first layout, so the imported one has a neighbour
    // rather than replacing it.
    project.game = { version: 1, levels: [], entry: null, active: null };
    const id = levelIdFor(project, project.title);
    project.game.levels.push({ id, name: project.title, data: levelData(project),
      assetIds: project.assets?.length ? gameLevelAssetIds(project) : [], next: null, secretNext: null });
    project.game.active = id;
    project.game.entry = id;
  }
  const id = levelIdFor(project, parsed.name);
  const title = parsed.entities.find(entity => entity.properties.classname === 'worldspawn')
    ?.properties.message?.trim() || parsed.name.replace(/\.map$/i, '');
  project.game.levels.push({ id, name: title, data: importedLevelData(parsed, textures),
    assetIds: fresh.map(asset => asset.id), next: null, secretNext: null });
  selectGameLevel(project, id);
  return id;
}

/**
 * "+ New layout": an empty map beside the one being edited, opened ready to draw in.
 *
 * A project with a single document becomes a campaign the way an imported map makes it one — the
 * open map is saved as its first layout — so nothing in front of the mapper is lost. The new layout
 * is empty on purpose: an empty level is where a room gets drawn, and filling it with a starter room
 * that then has to be deleted first is not the same thing.
 */
function newLayout() {
  const next = cloneForLevelSwitch(project);
  const id = addEmptyLevel(next);
  selection = null; scriptScope = '$all'; scenePose = null;
  selectGameLevel(next, id);
  const name = next.game.levels.find(level => level.id === id)?.name || id;
  commit(next, `Layout "${name}" added and opened`);
  mapNeedsDraw = true;
  render();
  fitMap();
  status(`Layout "${name}" created. Draw its first room with the brush tools, or place a model.`);
}

function reportMapImport(parsed, summary) {
  const warnings = parsed.warnings || [];
  $('import-report').hidden = false;
  $('import-summary').textContent = `${summary} (${parsed.stats.brushes} brushes, ${parsed.stats.faces} faces, ${parsed.stats.entities} entities)`;
  $('import-warnings').textContent = warnings.length ? warnings.join('\n') : 'No warnings.';
  status(`${summary}${warnings.length ? ` — ${warnings.length} warning${warnings.length === 1 ? '' : 's'}, see the import report` : ''}`);
}

async function importMapFile(file, mode) {
  await importMapText(await file.text(), file.name, mode);
}

/** The import itself, from the text of a `.map`: a picked file and one from the folder are the same. */
async function importMapText(text, name, mode) {
  await importParsedMap(parseIdTechMap(text, { name }), name, mode);
}

/**
 * Import a map that is already parsed — a `.bsp` the server read into brushes is the same shape a
 * `.map` source parses to, so both land here and neither can drift from the other.
 *
 * A compiled map also brings its artwork: `assets` are the pictures its materials name, and
 * `materials` maps each material name to the asset that now holds it, which is what turns a face from
 * "textured `out_pav3`, drawn with the fallback" into a real texture.
 */
async function importParsedMap(parsed, name, mode, { assets = [], materials = {}, warnings = [] } = {}) {
  if (warnings.length) parsed.warnings = [...(parsed.warnings || []), ...warnings];
  const textures = new Map(Object.entries(materials || {}));
  if (mode === 'project') {
    const next = validateProject(projectFromIdTechMap(parsed, { createProject, assets, textures }));
    replace(next, `${name} imported as a new project`);
    reportMapImport(parsed, `${name} imported as a new project`);
    await adoptDocument();
    return;
  }
  let layoutId = null;
  edit(draft => { layoutId = addMapAsLayout(draft, parsed, { assets, textures }); }, `${name} added as a layout`);
  reportMapImport(parsed, `${name} added to this project as layout ${layoutId}`);
}

/**
 * What the map browser's button does with the row it belongs to.
 *
 * A `.map` arrives as text and a `.bsp` as parsed brushes; the content type is how they are told
 * apart, because both answers come from the same URL.
 */
async function importMapEntry(entry, mode) {
  const query = `path=${encodeURIComponent(entry.path)}${entry.entry ? `&entry=${encodeURIComponent(entry.entry)}` : ''}`;
  const { response } = await requestWithSession(`/api/local-maps/source?${query}`, {}, token);
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(detail.error || `HTTP ${response.status}`);
  }
  const name = entry.entry || entry.path.split('/').pop();
  if ((response.headers.get('content-type') || '').includes('application/json')) {
    const body = await response.json();
    await importParsedMap(body.parsed, body.name || name, mode, body);
  } else {
    await importMapText(await response.text(), name, mode);
  }
  $('map-browser-dialog').close();
}

/**
 * The maps in the Projects folder, with what each one is.
 *
 * The file picker shows what the operating system offers it, which is why a folder of Quake and
 * Half-Life maps looked empty: the folder is listed by the server instead, and both a `.map` source
 * and a compiled `.bsp` — either of them inside a `.pk3` or `.zip` — import from the dialog. No file
 * picker, no guesswork about why a file is not offered.
 */
let mapBrowserMode = 'layout';
async function openMapBrowser(mode) {
  mapBrowserMode = mode === 'project' ? 'project' : 'layout';
  $('map-browser-dialog').showModal();
  await renderMapBrowser();
}
async function renderMapBrowser() {
  const status = $('map-browser-status');
  status.textContent = 'Reading the Projects folder…';
  status.classList.remove('error');
  const list = $('map-browser-list');
  list.replaceChildren();
  try {
    const scan = await api('/api/local-maps');
    status.textContent = scan.summary;
    if (!scan.entries.length) {
      list.append(make('p', 'No .map, .bsp, .pk3, .zip or .wad under Projects/. Put a map there and press Refresh.', 'muted'));
      return;
    }
    for (const entry of scan.entries) {
      const row = make('div', undefined, 'save-file-row');
      row.append(make('span', entry.path, 'save-file-name'));
      row.append(make('span', entry.detail, 'save-file-detail'));
      const importable = Boolean(entry.importable);
      const action = button(importable ? (mapBrowserMode === 'project' ? 'Import as project' : 'Add as layout') : 'Not importable',
        () => importMapEntry(entry, mapBrowserMode), 'save-file-action');
      action.disabled = !importable;
      action.title = importable ? `Import ${entry.path} as ${mapBrowserMode === 'project' ? 'a new project' : 'a layout'}` : entry.detail;
      row.append(action, make('span'));
      list.append(row);
    }
  } catch (error) {
    status.textContent = error.message;
    status.classList.add('error');
  }
}
$('map-browser-refresh').addEventListener('click', guard(renderMapBrowser));
$('map-browser-close').addEventListener('click', () => $('map-browser-dialog').close());

$('import-idtech').addEventListener('click', event => {
  contextMenu(event, [
    { label: 'From the Projects folder…', hint: 'Lists what is there and what can be imported',
      submenu: [
        { label: 'As a new project', hint: 'Replaces the open document; undo is available',
          run: guard(async () => { await openMapBrowser('project'); }) },
        { label: 'Add to this project as a layout', hint: 'Listed in Layouts beside the current one',
          run: guard(async () => { await openMapBrowser('layout'); }) },
      ] },
    { label: 'Pick a file…', hint: 'A .map source or a .bsp; an archive opens the folder list',
      submenu: [
        { label: 'As a new project', hint: 'Replaces the open document; undo is available',
          run: () => { pendingMapImport = 'project'; $('map-file').value = ''; $('map-file').click(); } },
        { label: 'Add to this project as a layout', hint: 'Listed in Layouts beside the current one',
          run: () => { pendingMapImport = 'layout'; $('map-file').value = ''; $('map-file').click(); } },
      ] },
  ], { label: 'Import a map' });
});
$('map-file').addEventListener('change', guard(async () => {
  const file = $('map-file').files?.[0];
  const mode = pendingMapImport || 'layout';
  pendingMapImport = null;
  if (!file) return;
  if (/\.bsp$/i.test(file.name)) {
    // A compiled map is read for what it is — brushes — and for the artwork embedded in it, which
    // needs a palette the Projects folder may already have. That is the server's job, so the file goes
    // there rather than being parsed in this page.
    const { response } = await requestWithSession(`/api/local-maps/parse?name=${encodeURIComponent(file.name)}`,
      { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: await file.arrayBuffer() }, token);
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    await importParsedMap(body.parsed, body.name || file.name, mode, body);
    return;
  }
  if (/\.(pk3|zip|pak)$/i.test(file.name)) {
    // An archive has to be unpacked, and the folder browser is what does that: a picked one sends
    // the person to the list of what is in `Projects/`, rather than to "that is not JSON".
    await openMapBrowser(mode);
    return;
  }
  await importMapFile(file, mode);
}));

$('restore').addEventListener('click', guard(async () => {
  const draft = localStorage.getItem('opendle-draft');
  if (!draft) throw new Error('There is no local draft in this browser');
  if (!await askConfirm('Restore your last browser draft? You can undo this change.')) return;
  let parsed;
  try { parsed = draftProject(draft); }
  catch (error) { throw new Error(`The browser draft is not valid JSON (${error.message}). Export or clear it before restoring.`); }
  await replaceDocument(parsed, 'Browser draft restored');
}));
// Export is the project folder, zipped: `project.json` and one file per model, texture, sprite
// and sound. A single JSON held those as base64, which made a document nobody could open, diff or
// repair by hand — and the files are what an author actually wants to keep.
$('export').addEventListener('click', guard(async () => {
  $('export').disabled = true;
  status('Packing the project folder (document plus its asset files)...');
  try {
    const { response } = await requestWithSession('/api/export/project', {
      method: 'POST', body: JSON.stringify({ project }),
    }, token);
    if (!response.ok) await readServiceResponse(response, '/api/export/project');
    const blob = await response.blob();
    const name = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') || '')?.[1]
      || `${project.title.replace(/[^a-zA-Z0-9_-]/g, '_')}.opendle.zip`;
    const url = URL.createObjectURL(blob);
    const link = make('a'); link.href = url; link.download = name; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    const files = Number(response.headers.get('x-opendle-assets') || 0);
    status(`Project exported: ${name} — project.json and ${files} asset file(s), ${(blob.size / 1048576).toFixed(1)} MiB.`);
  } finally { $('export').disabled = false; }
}));
/**
 * Which runtime an export carries.
 *
 * The portable build is small and needs Node.js and a browser on the machine that plays it.
 * The bundled build carries Electron — its own Node.js and Chromium — so a clean computer
 * runs it with nothing installed, at the cost of a much larger download.
 */
function exportPlatform(target = navigator.platform.toLowerCase()) {
  if (target.includes('win')) return 'windows';
  if (target.includes('mac')) return 'macos';
  return 'linux';
}

/** The targets a build that carries its own runtime can be made for. */
const BUNDLED_TARGETS = ['windows', 'linux'];
const TARGET_NAMES = { windows: 'Windows', linux: 'Linux', macos: 'macOS' };

/**
 * The menu entries for a build that carries its own runtime: this machine first, then the
 * other platform it can be made for. Building for another platform is normal — the runtime
 * for it is downloaded once on this machine, so a Linux studio can ship a Windows game.
 */
function bundledTargetItems() {
  const host = exportPlatform();
  const targets = BUNDLED_TARGETS.includes(host) ? [host, ...BUNDLED_TARGETS.filter(target => target !== host)] : BUNDLED_TARGETS;
  return targets.map(target => ({
    label: target === host ? `This computer (${TARGET_NAMES[target]})` : TARGET_NAMES[target],
    hint: target === host ? 'The runtime already installed here' : 'Downloads that runtime once',
    run: guard(async () => { $('export-build').disabled = true; try { await exportBuild('bundled', target); } finally { $('export-build').disabled = false; } }),
  }));
}

async function exportBuild(runtime, platform = exportPlatform()) {
  if (runtime === 'bundled' && !BUNDLED_TARGETS.includes(platform)) {
    throw new Error(`A bundled build can be made for Windows or Linux, not ${TARGET_NAMES[platform] || platform}. macOS needs a signed .app bundle; export the small build instead.`);
  }
  const query = `platform=${encodeURIComponent(platform)}&runtime=${encodeURIComponent(runtime)}`;
  status(runtime === 'bundled'
    ? 'Packaging the game with its own runtime (player, data and Electron — no editor). The first export for a platform downloads that runtime once.'
    : 'Packaging the game (player, engine modules it needs, and the project split into files)...');
  // The service prepares the build and hands back a one-time URL; the browser's download manager
  // then writes the archive to disk as it streams, so a game of several gigabytes never sits in
  // this page's memory the way `response.blob()` would hold it.
  const { response } = await requestWithSession(`/api/export/build/prepare?${query}`, {
    method: 'POST', body: JSON.stringify({ project }),
  }, token);
  if (!response.ok) await readServiceResponse(response, '/api/export/build/prepare');
  const prepared = await response.json();
  const name = prepared.filename || 'opendle-game.zip';
  const link = make('a'); link.href = prepared.url; link.download = name; link.click();
  const size = `${(prepared.bytes / 1048576).toFixed(1)} MiB in ${prepared.files} files before compression`;
  status(runtime === 'bundled'
    ? `Saving ${name} (${size}). Unzip it and run it fullscreen; nothing has to be installed.`
    : `Saving ${name} (${size}). Unzip it and run the launch script; it opens on the main menu and needs Node.js 22+ and a browser.`);
}

/**
 * The game's own release number.
 *
 * It is not the studio's version: an exported game writes both into its `version.ini` — `[engine]
 * e_version` says which studio build made it, `[game] g_version` says which release of the game it
 * is — and a bug report needs both. The value belongs to the project, so it is saved with it.
 */
async function editGameVersion() {
  const current = gameVersionOf(project);
  const answer = await askText(`Game version (SemVer, for example 1.0.0 or 1.2.0-beta.1)\n\n` +
    `Written into the exported game as version.ini: [game] g_version.\nThe studio's own version stays [engine] e_version.`, current);
  if (answer === null) return;
  const next = answer.trim();
  if (!isGameVersion(next)) { status('A game version looks like 1.0.0 — three numbers, digits only.', true); return; }
  edit(draft => { draft.gameVersion = next; }, `Game version set to ${next}`);
  status(`Game version ${next}. The next export carries it in version.ini as [game] g_version.`);
}

$('export-build').addEventListener('click', guard(async event => {
  const menu = contextMenu(event, [
    // The primary choice: a folder that plays on a machine with nothing installed.
    { label: 'Runs on any computer', hint: 'About 150 MB: carries its own browser engine, so nothing is installed.',
      submenu: bundledTargetItems() },
    { label: 'Small build', hint: 'A few MB plus your assets. The computer needs Node.js 22.2+ and a browser.',
      run: guard(async () => { $('export-build').disabled = true; try { await exportBuild('portable'); } finally { $('export-build').disabled = false; } }) },
    { label: `Game version: ${gameVersionOf(project)}`, hint: 'Written into the build as [game] g_version, beside the engine\'s [engine] e_version.',
      run: guard(async () => { await editGameVersion(); }) },
  ], { label: 'Export playable app — the game only, no editor' });
  return menu;
}));
$('open').addEventListener('click', () => $('project-file').click());
/**
 * Opens a project from a file: an exported folder zip, or the older single JSON document.
 *
 * The zip is unpacked by the server, because a folder is exactly what the studio saves and the
 * browser has no business holding a second implementation of that format.
 */
$('project-file').addEventListener('change', guard(async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  if (file.size > ARCHIVE_LIMIT) throw new Error(`Project exceeds the ${ARCHIVE_LIMIT / 1048576} MiB file limit`);
  let next;
  if (/\.zip$/i.test(file.name)) {
    status(`Unpacking ${file.name}...`);
    const { response } = await requestWithSession('/api/project/unpack', {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: await file.arrayBuffer(),
    }, token);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || `The project archive could not be read (HTTP ${response.status})`);
    next = validateProject(payload.project);
  } else next = validateProject(JSON.parse(await file.text()));
  if (!await askConfirm('Open this project? You can undo this change.')) return;
  await replaceDocument(next, 'Project opened');
  await adoptDocument();
}));
$('wad').addEventListener('click', () => $('wad-file').click());
$('wad-file').addEventListener('change', guard(async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  if (file.size > ARCHIVE_LIMIT) throw new Error(`WAD exceeds the ${ARCHIVE_LIMIT / 1048576} MiB file limit`);
  loadedWad = readWad(await file.arrayBuffer());
  $('local-wad-label').hidden = true;
  $('wad-map').replaceChildren(...loadedWad.maps.map(name => { const option = make('option', name); option.value = name; return option; }));
  showWadImport();
}));
function closeWadImport() {
  if (wadImport) { wadImport.abort(); status('WAD import cancelled; project unchanged.'); }
  $('import-dialog').close(); loadedWad = null;
}
function showWadImport() {
  $('wad-scope').value = 'game';
  $('import-status').textContent = 'Ready to import. Your current project stays unchanged until import succeeds.';
  $('import-status').classList.remove('error');
  $('import-report').hidden = true;
  $('import-dialog').showModal();
}
$('cancel-import').addEventListener('click', closeWadImport);
$('import-dialog').addEventListener('cancel', event => { event.preventDefault(); closeWadImport(); });
$('local-wad').addEventListener('click', guard(async () => {
  const result = await api('/api/wads');
  if (!result.files.length) throw new Error('No WAD files in the Projects folder');
  $('local-wad-select').replaceChildren(...result.files.map(name => { const option = make('option', name); option.value = name; return option; }));
  await loadLocalMaps();
  $('local-wad-label').hidden = false;
  showWadImport();
}));
$('reimport-gameplay').addEventListener('click', () => $('local-wad').click());
async function loadLocalMaps() {
  const name = $('local-wad-select').value;
  const result = await api(`/api/wads/${encodeURIComponent(name)}/maps`);
  loadedWad = { localName: name };
  $('wad-map').replaceChildren(...result.maps.map(name => { const option = make('option', name); option.value = name; return option; }));
}
$('local-wad-select').addEventListener('change', guard(loadLocalMaps));
$('import-map').addEventListener('click', async () => {
  if (wadImport || !loadedWad) return;
  const controller = new AbortController(), source = loadedWad, map = $('wad-map').value, scope = $('wad-scope').value;
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 300000);
  wadImport = controller;
  $('import-map').disabled = true;
  $('import-map').textContent = 'Importing...';
  $('import-dialog').setAttribute('aria-busy', 'true');
  $('wad-map').disabled = true; $('local-wad-select').disabled = true; $('wad-scope').disabled = true;
  const version = editVersion;
  try {
    const message = scope === 'game' ? `Importing all WAD levels (starting at ${map}); this may take a few minutes...`
      : `Importing ${map}: decoding sectors, images and editable WAD status bar...`;
    status(message); $('import-status').textContent = message; $('import-status').classList.remove('error');
    const result = source.localName
      ? await api('/api/import/local-wad', { method: 'POST', signal: controller.signal, body: JSON.stringify({ name: source.localName, map, scope }) })
      : await api(`/api/import/wad?map=${encodeURIComponent(map)}&scope=${scope}`, {
        method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/octet-stream' }, body: source.buffer,
      });
    if (controller.signal.aborted) return;
    if (version !== editVersion) throw new Error('Project changed during import. Retry to avoid overwriting new edits.');
    const cacheNote = result.cached ? ` Loaded from the decompiled import cache (${Math.round(result.cached.bytes / 1024)} KiB, imported ${new Date(result.cached.importedAt).toLocaleString()}) in place of a full conversion.` : '';
    const summary = `Imported ${result.project.game?.levels.length || 1} level(s), starting at ${map}: ${result.project.assets.length} shared assets.${cacheNote} Use Editing level to edit another map, Play game for the game entry, or the in-game Level selector to play any imported map.`;
    await replaceDocument(result.project, summary);
    await adoptDocument();
    $('import-summary').textContent = `${summary} Import notes`;
    $('import-warnings').textContent = result.warnings.join('\n');
    $('import-report').hidden = false;
    wadImport = null; closeWadImport();
  } catch (error) {
    if (controller.signal.aborted && !timedOut) { status('WAD import cancelled; project unchanged.'); return; }
    const message = `WAD import failed: ${timedOut ? 'No response within five minutes. Check that the local server is running, then retry.' : error.message}`;
    $('import-status').textContent = message; $('import-status').classList.add('error'); status(message, true);
  } finally {
    clearTimeout(timeout);
    if (wadImport === controller) wadImport = null;
    $('import-map').disabled = false; $('wad-map').disabled = false; $('local-wad-select').disabled = false;
    $('wad-scope').disabled = false;
    $('import-map').textContent = 'Import game & assets'; $('import-dialog').removeAttribute('aria-busy');
  }
});
$('asset-filter').addEventListener('change', renderAssets);
$('package-upload').addEventListener('click', () => $('package-file').click());
async function packageBases() {
  const library = await api('/api/packages');
  $('package-base').replaceChildren(new Option('None (PNG-only or self-contained map)', ''),
    ...library.wads.map(name => new Option(name, name)));
  if (library.wads.includes('freedoom2.wad')) $('package-base').value = 'freedoom2.wad';
  return library;
}
function showPackageImages() {
  const query = $('package-search').value.toLowerCase();
  $('package-images').replaceChildren(...packageInspection.images.filter(path => path.includes(query)).map(path => new Option(path, path)));
  $('package-count').textContent = `${packageInspection.images.length} image resources. Selection is cleared when filtering. Unsupported formats report an error if selected.`;
}
function showPackageInspection(inspection) {
  packageInspection = inspection;
  $('package-scope').value = 'game';
  $('package-map').replaceChildren(new Option('Automatic — game entry level', 'auto'),
    new Option('Extract selected images only', ''),
    ...inspection.maps.map(map => {
      const option = new Option(`${map.name} — ${map.format}${map.supported ? '' : ' (unsupported)'}`, map.id);
      option.disabled = !map.supported; return option;
    }));
  $('package-search').value = ''; showPackageImages();
  $('package-advanced').open = false;
  $('package-kind').value = '';
  const game = inspection.game;
  $('package-game-info').textContent = [game?.title, game?.standalone ? 'Standalone game — no base selected by default.'
    : game?.requiredBase ? `Requires: ${game.requiredBase}` : 'Base game not declared by the mod.',
    game?.entryError || game?.entryReason].filter(Boolean).join(' · ');
  if (game?.standalone) $('package-base').value = '';
  else if (game?.requiredBase) {
    const match = [...$('package-base').options].find(option => option.value.split('/').at(-1).toLowerCase() === game.requiredBase.toLowerCase());
    $('package-base').value = match?.value || '';
  }
  $('package-notes').textContent = inspection.warnings.join('\n');
  $('package-status').textContent = game?.entryError || (game?.standalone
    ? 'Standalone game: Import game directly, or choose a base explicitly if additional resources are needed.'
    : 'Choose the required base game, then Import game.');
}
$('package-library').addEventListener('click', guard(async () => {
  const library = await packageBases();
  if (!library.packages.length) throw new Error('No PK3/IPK3 archives or unpacked resource folders found under Projects');
  $('package-source').replaceChildren(...library.packages.map(item => new Option(`${item.name} (${item.type})`, item.name)));
  $('package-source-label').hidden = false;
  await inspectLocalPackage();
  $('package-dialog').showModal();
}));
// One-click import: choose a local game/mod and convert it immediately with
// automatic entry detection and standalone/declared-base policy.
async function quickImport() {
  const library = await api('/api/packages');
  const wads = (await api('/api/wads')).files;
  if (!library.packages.length && !wads.length) throw new Error('No local games found under Projects. Add a WAD, PK3 or IPK3 there first.');
  const candidates = [...library.packages.map(item => ({ kind: 'package', name: item.name, label: `${item.name} (${item.type})` })),
    ...wads.map(name => ({ kind: 'wad', name, label: `${name} (WAD)` }))];
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-label', 'Quick import game or mod');
  const heading = document.createElement('h2'); heading.textContent = 'Quick import game or mod';
  const note = document.createElement('p'); note.className = 'muted';
  note.textContent = 'Converts the selected local game into native OpenDLE content: geometry, artwork, HUD, menus and visual scripts. Standalone games need no base; mods use their declared base automatically. Resource-only packages such as brightmaps, lights or actor libraries are listed too but are meant to accompany a game, not replace one.';
  const list = document.createElement('div'); list.className = 'button-row'; list.style.flexWrap = 'wrap';
  const state = document.createElement('p'); state.className = 'muted';
  const close = document.createElement('button'); close.type = 'button'; close.textContent = 'Close';
  close.addEventListener('click', () => dialog.close());
  dialog.append(heading, note, list, state, close);
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  for (const candidate of candidates) {
    const item = document.createElement('button'); item.type = 'button'; item.textContent = candidate.label;
    item.addEventListener('click', async () => {
      item.disabled = true;
      const version = editVersion;
      try {
        state.textContent = `Importing ${candidate.label}... this can take a few minutes for a full game.`;
        const result = candidate.kind === 'wad'
          ? await api('/api/import/local-wad', { method: 'POST', body: JSON.stringify({ name: candidate.name, scope: 'game' }) })
          : await (async () => {
            const inspection = await api('/api/packages/inspect', { method: 'POST', body: JSON.stringify({ name: candidate.name }) });
            const wadName = inspection.game?.requiredBase
              ? [...library.wads].find(name => name.split('/').at(-1).toLowerCase() === inspection.game.requiredBase.toLowerCase())
              : null;
            return api('/api/import/local-package', { method: 'POST', body: JSON.stringify({ name: candidate.name, map: 'auto',
              scope: 'game', ...(wadName ? { base: wadName } : {}) }) });
          })();
        if (version !== editVersion) throw new Error('Project changed during import. Retry to avoid overwriting new edits.');
        const levels = result.project.game?.levels.length || 1;
        const summary = `Imported ${result.project.title}: ${levels} level(s), ${result.project.assets.length} shared assets.${result.cached ? ' Served from the decompiled import cache.' : ''}`;
        await replaceDocument(result.project, summary);
        await adoptDocument();
        status(summary);
        dialog.close();
      } catch (error) {
        state.textContent = `Import failed: ${error.message}`;
        status(`Import failed: ${error.message}`, true);
      } finally { item.disabled = false; }
    });
    list.append(item);
  }
  dialog.showModal();
}
$('quick-import').addEventListener('click', guard(quickImport));
async function inspectLocalPackage() {
  packageSource = null;
  const name = $('package-source').value;
  showPackageInspection(await api('/api/packages/inspect', { method: 'POST', body: JSON.stringify({ name }) }));
  packageSource = { name };
}
$('package-source').addEventListener('change', guard(async () => {
  $('package-import').disabled = true; $('package-source').disabled = true;
  try { await inspectLocalPackage(); }
  catch (error) { $('package-status').textContent = `Package inspection failed: ${error.message}`; throw error; }
  finally { $('package-import').disabled = false; $('package-source').disabled = false; }
}));
$('package-file').addEventListener('change', guard(async event => {
  const file = event.target.files[0]; event.target.value = '';
  if (!file) return;
  if (file.size > ARCHIVE_LIMIT) throw new Error(`PK3/IPK3/PK7/PKE exceeds the ${ARCHIVE_LIMIT / 1048576} MiB import limit`);
  packageSource = null;
  await packageBases();
  const buffer = await file.arrayBuffer();
  const inspection = await api('/api/packages/upload/inspect', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: buffer,
  });
  // `name` marks a package found in the library; an upload only carries its file name.
  packageSource = { buffer, fileName: file.name }; showPackageInspection(inspection);
  $('package-source-label').hidden = true; $('package-dialog').showModal();
}));
$('package-search').addEventListener('input', () => { if (packageInspection) showPackageImages(); });
function cancelPackage() {
  packageController?.abort(); packageSource = null;
  $('package-dialog').close();
}
$('package-cancel').addEventListener('click', cancelPackage);
$('package-dialog').addEventListener('cancel', event => { event.preventDefault(); cancelPackage(); });
$('package-import').addEventListener('click', async () => {
  if (!packageSource || packageBusy) return;
  const source = packageSource, map = $('package-map').value, base = $('package-base').value, kind = $('package-kind').value,
    scope = $('package-scope').value;
  const paths = [...$('package-images').selectedOptions].map(option => option.value);
  if (!map && (!paths.length || paths.length > 64)) {
    $('package-status').textContent = 'Select 1–64 images, or choose a supported map.'; return;
  }
  const controller = new AbortController(), version = editVersion;
  packageController = controller; packageBusy = true;
  const timeout = setTimeout(() => controller.abort(new Error('Package import timed out after five minutes')), 300000);
  for (const id of ['package-source', 'package-base', 'package-map', 'package-scope', 'package-kind', 'package-search', 'package-images', 'package-import']) $(id).disabled = true;
  $('package-status').textContent = 'Importing package resources...';
  try {
    // The archive's own name labels the imported project when it declares no game title.
    const query = new URLSearchParams({ map, base, scope, images: paths.map(path => packageInspection.images.indexOf(path)).join(','),
      ...(source.fileName ? { name: source.fileName } : {}) });
    const result = source.name
      ? await api('/api/import/local-package', { method: 'POST', signal: controller.signal, body: JSON.stringify({ name: source.name, map, base, paths, scope }) })
      : await api(`/api/import/package?${query}`, { method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/octet-stream' }, body: source.buffer });
    if (controller.signal.aborted) return;
    if (version !== editVersion) throw new Error('Project changed during import; retry to preserve new edits');
    let summary;
    if (result.project) {
      summary = result.entry
        ? `Imported ${result.project.title}: ${result.project.game?.levels.length || 1} level(s), entry ${result.entry.map}, ${result.project.assets.length} shared assets.${result.cached ? ' Loaded from the decompiled import cache.' : ''}`
        : `Imported package map: ${result.project.assets.length} images, ${result.project.hud.elements.length} HUD elements.`;
      await replaceDocument(result.project, summary);
      await adoptDocument();
    } else {
      const assets = result.assets.map(asset => kind ? { ...asset, kind } : asset);
      const additions = assets.filter(asset => !(project.assets || []).some(existing =>
        existing.name === asset.name && existing.src === asset.src && existing.kind === asset.kind));
      summary = `Imported ${additions.length} package images; ${result.assets.length - additions.length} already present.`;
      if (additions.length) edit(next => { (next.assets ||= []).push(...additions.map(asset => ({ ...asset, id: newId('asset') }))); }, summary);
      else status(summary);
    }
    $('import-summary').textContent = `${summary} Import notes`;
    $('import-warnings').textContent = result.warnings.join('\n'); $('import-report').hidden = false;
    packageSource = null; $('package-dialog').close();
  } catch (error) {
    const message = controller.signal.aborted ? controller.signal.reason?.message || 'Package import cancelled; project unchanged.' : error.message;
    $('package-status').textContent = message; status(message, true);
  } finally {
    clearTimeout(timeout); packageBusy = false; packageController = null;
    for (const id of ['package-source', 'package-base', 'package-map', 'package-scope', 'package-kind', 'package-search', 'package-images', 'package-import']) $(id).disabled = false;
  }
});
$('asset-search').addEventListener('input', renderAssets);
$('import-image').addEventListener('click', () => $('image-file').click());
$('import-model').addEventListener('click', () => $('model-file').click());
$('add-sprite-animation').addEventListener('click', guard(() => edit(next => {
  const image = next.assets?.find(asset => ['sprite', 'weapon', 'texture', 'flat'].includes(asset.kind));
  if (!image) throw new Error('Import an image first');
  next.spriteClips ||= [];
  next.spriteClips.push({ id: newId('sprite_clip'), name: 'New sprite animation', frames: [image.id], seconds: .1, loop: true });
})));
$('import-sound').addEventListener('click', () => $('sound-file').click());
async function importSoundFiles(files) {
  if (!files.length) return;
  if (files.length > 64) throw new Error('Import at most 64 sounds at once');
  const imported = [];
  for (const file of files) {
    if (file.size > 8 * 1024 * 1024) throw new Error(`Sound ${file.name} exceeds 8 MiB`);
    const extension = file.name.split('.').pop().toLowerCase();
    const name = file.name.replace(/\.[^.]+$/, '').toUpperCase();
    if (!name || name.length > 100) throw new Error('Sound names must be 1-100 characters');
    imported.push({ name, kind: 'sound', src: encodeSound(new Uint8Array(await file.arrayBuffer()), extension) });
  }
  edit(next => {
    next.assets ||= [];
    for (const asset of imported) {
      const existing = next.assets.find(item => item.kind === 'sound' && item.name === asset.name);
      // Replacing the entry, not writing through it: the asset table is shared with the previous
      // undo snapshot, so writing through it would change the snapshot too and undo would do nothing.
      if (existing) updateAsset(next, existing.id, copy => { copy.src = asset.src; delete copy.generated; });
      else next.assets.push({ id: newId('sound'), ...asset });
    }
  });
  $('asset-filter').value = 'sound'; renderAssets();
  status(`Imported ${imported.length} sounds. A matching sound name replaces the imported WAD effect it came with; cues and rules play them with "Audio: play imported sound".`);
}
$('sound-file').addEventListener('change', guard(async event => {
  const files = [...event.target.files]; event.target.value = '';
  await importSoundFiles(files);
}));
$('import-video').addEventListener('click', () => $('video-file').click());
async function importVideoFiles(files) {
  if (!files.length) return;
  const version = editVersion;
  if (files.length > 16) throw new Error('Import at most 16 videos at once');
  const imported = [];
  for (const file of files) imported.push(await embedVideoFile(file, newId('video')));
  if (version !== editVersion) throw new Error('Project changed while videos were loading. Import them again.');
  const additions = imported.filter(asset => !(project.assets || []).some(existing =>
    existing.kind === 'video' && existing.name === asset.name && existing.src === asset.src));
  if (!additions.length) { status('Those videos are already embedded in this project.'); return; }
  edit(next => { next.assets ||= []; next.assets.push(...additions); },
    `Imported ${additions.length} embedded video${additions.length === 1 ? '' : 's'}; assign one to a Projector node.`);
  $('asset-filter').value = 'video'; renderAssets();
}
$('video-file').addEventListener('change', guard(async event => {
  const files = [...event.target.files]; event.target.value = '';
  await importVideoFiles(files);
}));
$('import-model-folder').addEventListener('click', () => $('model-directory').click());
async function importModelFiles(files) {
  const version = editVersion;
  const sources = files.filter(file => /\.(glb|gltf|bbmodel)$/i.test(file.name));
  if (!sources.length) throw new Error('Select a GLB, glTF or Blockbench .bbmodel export plus any .bin / texture dependencies');
  if (sources.length > 16 || files.length > 300) throw new Error('Import at most 16 models / 300 files at a time');
  const assets = [], warnings = [];
  for (const file of sources) {
    const result = await bundleModel(file, files, newId('asset'));
    // A thumbnail decodes every embedded texture; large imports remain intact without that extra
    // full-model pass, which can use more memory than the source asset itself.
    const previewAllowed = modelPreviewAllowed(result.asset);
    const preview = previewAllowed ? await captureModelPreview(result.asset).catch(() => null) : null;
    if (!previewAllowed) warnings.push(`${file.name}: imported without an automatic thumbnail to limit extra memory.`);
    assets.push(preview ? { ...result.asset, preview } : result.asset); warnings.push(...result.warnings);
  }
  if (version !== editVersion) throw new Error('Project changed during model import. Retry.');
  $('asset-filter').value = 'model'; renderAssets();
  edit(next => { next.assets ||= []; next.assets.push(...assets); }, `${assets.length} models imported. ${warnings.join(' ')}`);
}
/**
 * Turns a terrain export into a model asset, and puts that model in the level.
 *
 * The terrain runtime is a generator, not a renderer of ours: what it hands back is a GLB, and a
 * GLB is already something this project knows how to hold (`bundleModel`) and draw (an object with
 * a `modelAsset`). So the export path is the ordinary model import with the file the tab produced,
 * and the object lands where the player starts so it is visible the moment the level opens.
 */
async function placeTerrainModel({ bytes, binary, name }) {
  const version = editVersion;
  const file = new File([bytes], `${name || 'Terrain'}.glb`, { type: binary ? 'model/gltf-binary' : 'model/gltf+json' });
  const result = await bundleModel(file, [file], newId('asset'));
  const preview = modelPreviewAllowed(result.asset) ? await captureModelPreview(result.asset).catch(() => null) : null;
  if (version !== editVersion) throw new Error('Project changed during the terrain export. Export again.');
  const asset = { ...result.asset, name: String(name || 'Terrain').slice(0, 100), ...(preview ? { preview } : {}) };
  const player = project.map.entities.find(entity => entity.type === 'player');
  const id = newId('entity');
  // The terrain is solid, and its own triangles are the collider: a decoration with a model and no
  // body is something the player walks through and nothing can stand on.
  const bounds = modelBounds(modelAssetTriangles(asset, new Map()));
  edit(next => {
    next.assets ||= [];
    next.assets.push(asset);
    next.map.entities.push(terrainEntity({
      id, name: asset.name, assetId: asset.id,
      x: Math.round(player?.x ?? 0), y: Math.round(player?.y ?? 0), bounds,
    }));
    // The foliage painted in the tab is stored in the board's own coordinates, so it has to know
    // which object carries that board: this one. Move the terrain and its grass moves with it.
    if (next.terrain?.foliage && next.terrain.foliage.layers?.length) {
      next.terrain = { ...next.terrain,
        foliage: { ...next.terrain.foliage, origin: { entityId: id } } };
    }
  }, `${asset.name} exported to the level: it is solid and walkable`);
  selection = { kind: 'entity', id };
  render();
  return asset.name;
}
$('model-file').addEventListener('change', guard(async event => {
  const files = [...event.target.files]; event.target.value = '';
  await importModelFiles(files);
}));
$('model-directory').addEventListener('change', guard(async event => {
  const files = [...event.target.files]; event.target.value = '';
  await importModelFiles(files);
}));
// Scenes: capture a selection as a reusable group, then place copies of it.
function uniqueSceneName(base) {
  const names = new Set((project.scenes || []).map(scene => scene.name));
  if (!names.has(base)) return base;
  for (let index = 2; ; index++) if (!names.has(`${base} ${index}`)) return `${base} ${index}`;
}
function sceneTargetPoint() {
  if (sceneMode === '3d' && sceneEditor) return sceneEditor.sceneTarget();
  return { x: Math.round(camera.x), y: Math.round(camera.y) };
}
function placeScene(sceneId) {
  const scene = (project.scenes || []).find(item => item.id === sceneId);
  if (!scene) throw new Error('That scene no longer exists');
  if (sceneIsEmpty(scene)) throw new Error(`Scene ${scene.name} has no objects`);
  const target = sceneTargetPoint();
  let placed;
  edit(next => {
    placed = placeSceneInstance(next, scene, { x: target.x, y: target.y });
  }, `Placed ${scene.name} at ${target.x}, ${target.y}`);
  selection = { kind: 'entity', id: placed.group.rootId };
  render();
}
/** The generated collision shape under a layout object, if it has one. */
function collisionShapeOf(id) {
  return (project.map.entities || []).find(entity => entity.collision && entity.parentId === id) || null;
}

/**
 * How much of a model a generated collider keeps: `exact` is every face, a smaller number is the
 * share of faces to simplify it to. Chosen before generating, because it decides the mesh stored
 * with the object rather than something applied while it plays.
 */
let collisionDetail = 'exact';
const COLLISION_DETAILS = [
  ['exact', 'Exact (every face)'],
  ['0.5', 'Half the faces'],
  ['0.2', 'A fifth'],
  ['0.1', 'A tenth'],
  ['0.05', 'A twentieth'],
  ['0.02', 'A fiftieth'],
  ['0.01', 'A hundredth'],
];

/**
 * Godot's Mesh > Create Collision Shape, for an object in the layout.
 *
 * Godot turns the mesh it is given into a CollisionShape3D child and, for a file imported with the
 * `-colonly` suffix, replaces the mesh with the body that shape makes. This does the same thing with
 * the node scene the layout already understands: the model is captured into a scene, a generated
 * shape is added under it, and the scene instance takes the model's place, so the object that is
 * walked into and the object that is drawn are the same node from then on. Every rule that named
 * the old object names the new one, because a duplicate is only a replacement if its scripts follow.
 */
async function generateCollisionForObject(id) {
  // The collider is built from the model's own triangles, which may still be on their way.
  const placed = project.map.entities.find(candidate => candidate.id === id);
  const model = placed?.modelAsset && (project.assets || []).find(candidate => candidate.id === placed.modelAsset);
  if (model && !modelPayloadReady(model)) await modelsReady(project);
  if (model && !modelPayloadReady(model)) throw new Error(`The model of ${placed.name} could not be loaded, so it has no triangles to collide with`);
  // A simplified collider is simplified here, once, and stored: it is the same shape in play
  // wherever the player is, which a distance-based level of detail could not promise.
  const simplified = collisionDetail === 'exact' ? null : await simplifiedColliderFor(model, placed.name);
  const entity = project.map.entities.find(candidate => candidate.id === id);
  if (!entity) throw new Error('That object no longer exists');
  if (entity.collision) throw new Error('A collision shape cannot have a collision shape of its own');
  if (!entity.modelAsset) throw new Error(`Select an object with a 3D model; ${entity.name} has none`);
  if (collisionShapeOf(id)) throw new Error(`${entity.name} already has a collision shape`);
  const asset = (project.assets || []).find(candidate => candidate.id === entity.modelAsset) || null;
  // The whole placed scene, when the object is part of one: replacing half a group would leave
  // the rest pointing at an object that no longer exists.
  const ids = layoutEntityIds(project, [id]);
  let rootId = null, sceneName = '';
  edit(next => {
    const { scene, placed } = replaceObjectsWithScene(next, ids, {
      name: uniqueSceneName(entity.name),
      prepare: captured => {
        const node = captured.entities.find(copy => copy.modelAsset === entity.modelAsset) || captured.entities[0];
        addCollisionNode(captured, node.id, { asset,
          ...(simplified ? { mesh: { id: simplified.asset.id, faces: simplified.faces } } : {}) });
      },
    });
    // The mesh the collider reads is part of the project like any other asset.
    if (simplified) next.assets.push(simplified.asset);
    rootId = placed.group.rootId; sceneName = scene.name;
  }, 'Collision mesh generated as a node scene');
  if (rootId) {
    selection = { kind: 'entity', id: rootId };
    render();
  }
  const faces = simplified ? ` from ${simplified.faces.from.toLocaleString()} faces simplified to ${simplified.faces.to.toLocaleString()}` : '';
  status(`Collision mesh generated${faces}: ${entity.name} is now the node scene "${sceneName}" with a CollisionShape3D under it. Turn on Show collision mesh in the node editor to see the shape.`);
  releaseIdleModels();
}

/**
 * The simplified collider for a model, as a model asset the physics world can read.
 *
 * Simplification is quadric edge collapse — the same algorithm the virtual-mesh builder runs per
 * cluster — because what collision needs is a surface that stays where the model's surface is, not
 * one that merely has fewer triangles. A mesh small enough to collide with anyway is left alone.
 */
async function simplifiedColliderFor(model, name) {
  const triangles = modelAssetTriangles(model, new Map());
  if (!triangles?.positions?.length) throw new Error(`${name}'s model has no readable triangles to simplify`);
  const from = triangles.indices.length / 3;
  const share = Math.min(1, Math.max(.001, Number(collisionDetail) || 1));
  const target = Math.max(4, Math.round(from * share));
  if (target >= from) return null;
  // Seconds, not milliseconds, for a detailed model: the status line says what is happening.
  let lastReport = 0;
  const started = performance.now();
  const simplified = await simplifyTriangles(triangles, target, {
    onProgress: (done, total) => {
      const now = performance.now();
      if (now - lastReport < 250) return;
      lastReport = now;
      status(`Simplifying ${name}'s collision: ${Math.round(done / total * 100)}% ...`);
    },
  });
  if (!simplified.triangles) throw new Error(`${name}'s collision mesh could not be simplified`);
  const glb = meshGLB(simplified);
  const file = new File([glb], `${String(name || 'collision').slice(0, 60)}-collision.glb`, { type: 'model/gltf-binary' });
  const bundled = await bundleModel(file, [], newId('asset'));
  status(`${name}: ${from.toLocaleString()} faces simplified to ${simplified.triangles.toLocaleString()} `
    + `in ${((performance.now() - started) / 1000).toFixed(1)} s.`);
  // `collisionOnly` keeps it out of the assets list: it is a body, not artwork.
  return { asset: { ...bundled.asset, name: `${name || 'Model'} collision mesh`.slice(0, 100),
    collisionOnly: true, ...(bundled.warnings?.length ? { importWarnings: bundled.warnings } : {}) },
    faces: { from, to: simplified.triangles } };
}

function captureSceneFromSelection(scope) {
  const player = project.map.entities.find(entity => entity.type === 'player');
  let ids, name;
  if (scope === 'object') {
    if (selection?.kind !== 'entity') throw new Error('Select an object in the layout or 3D view first');
    if (selection.id === player?.id) throw new Error('The player object cannot be captured into a scene');
    const entity = project.map.entities.find(item => item.id === selection.id);
    if (!entity) throw new Error('That object no longer exists');
    ids = layoutEntityIds(project, [entity.id]);
    name = sceneInstanceOf(project, entity.id)?.name || entity.name;
  } else {
    const sectorId = selection?.kind === 'sector' ? selection.id
      : selection?.kind === 'entity' ? sectorAt(mapSectors, project.map.entities.find(item => item.id === selection.id)?.x, project.map.entities.find(item => item.id === selection.id)?.y)?.id
        : sectorAt(mapSectors, camera.x, camera.y)?.id;
    if (!sectorId) throw new Error('Select a sector, or an object inside one, to capture its objects');
    ids = project.map.entities.filter(entity => entity.type !== 'player' && sectorAt(mapSectors, entity.x, entity.y)?.id === sectorId).map(entity => entity.id);
    if (!ids.length) throw new Error(`Sector ${sectorId} has no objects to capture`);
    name = `${sectorId} props`;
  }
  const scene = captureScene(project, ids, { name: uniqueSceneName(name) });
  edit(next => { next.scenes ||= []; next.scenes.push(scene); },
    `Scene ${scene.name} captured (${scene.entities.length} objects, ${scene.events.length} events). Place copies from the Scenes filter.`);
  $('asset-filter').value = 'scene'; renderAssets();
}
$('scene-from-object').addEventListener('click', guard(() => captureSceneFromSelection('object')));
$('scene-from-sector').addEventListener('click', guard(() => captureSceneFromSelection('sector')));

/* ---------------------------------------------------------------------------
   Scene objects: a scene opens in its own editor (node tree, view, inspector)
   instead of being only a reusable bag of objects.
--------------------------------------------------------------------------- */
function sceneObjectRow(scene) {
  const row = button('', () => openSceneObject(scene.id), 'scene-object-row');
  row.dataset.sceneId = scene.id;
  const parentCount = scene.entities.filter(entity => entity.parentId).length;
  row.append(nodeIcon('scene'), make('span', scene.name, 'node-name tree-rename-target'),
    make('span', `${scene.entities.length}`, 'scene-object-count'));
  row.addEventListener('dblclick', event => { event.preventDefault(); renameSceneInline(row, scene); });
  row.title = `${scene.name}: ${scene.entities.length} object${scene.entities.length === 1 ? '' : 's'}`
    + `${scene.events?.length ? `, ${scene.events.length} event${scene.events.length === 1 ? '' : 's'}` : ''}`
    + `${parentCount ? `, ${parentCount} grouped node${parentCount === 1 ? '' : 's'}` : ''}`
    + ' — double-click the name to rename it';
  row.setAttribute('aria-label', row.title);
  return row;
}
/**
 * The Timesheets section of the Project tree.
 *
 * A timeline used to be reachable only through its own tab, so a project with three of them read
 * as a project with none until you went looking. They are project content like a layout or a scene
 * object, so they are listed beside them: a row opens the timeline, a double click renames it in
 * place, and the button under the list makes a new one — every one of those goes through the
 * timesheet panel, so the tab follows what the tree does.
 */
function renderTimesheetTree() {
  const list = $('project-timesheets');
  // The first render happens while the panel is still being constructed, and reading its binding
  // before that would throw; the panel calls back here once it exists.
  if (!list || !timesheetPanelBuilt) return;
  const sheets = project?.timesheets || [];
  list.replaceChildren();
  if (!sheets.length) {
    list.append(make('p', 'No timesheets yet. A timeline of cues an event starts — press + Timesheet.', 'muted timesheet-empty-note'));
    return;
  }
  // Which row reads as open: the timeline the Timesheet tab is showing, and only while that tab is
  // the one on screen — a highlight on the map would claim something the user cannot act on.
  const current = $('timesheet-panel')?.hidden === false ? timesheetPanel.selectedId() : null;
  for (const sheet of sheets) {
    const row = button('', () => openTimesheet(sheet.id), 'tree-link timesheet-row');
    row.dataset.timesheetId = sheet.id;
    row.setAttribute('aria-current', sheet.id === current ? 'true' : 'false');
    row.classList.toggle('selected', sheet.id === current);
    row.title = `${sheet.name}: ${sheet.cues.length} cue${sheet.cues.length === 1 ? '' : 's'}, ${sheet.duration}s`
      + ' — click to open, double-click to rename';
    row.append(make('span', '\u25b6', 'timesheet-glyph'), make('span', sheet.name, 'timesheet-name'),
      make('span', String(sheet.cues.length), 'timesheet-cue-count'));
    // A second click on a row that is already open renames it, so the name is editable where it is
    // read instead of in a dialog.
    row.addEventListener('dblclick', event => { event.preventDefault(); renameTimesheetInline(row, sheet); });
    list.append(row);
  }
}
/** Opens a timeline in the Timesheet tab and points the panel at it. */
function openTimesheet(id) {
  showTab('timesheet');
  timesheetPanel.select(id);
  const sheet = (project.timesheets || []).find(item => item.id === id);
  if (sheet) status(`Timeline "${sheet.name}": ${sheet.cues.length} cue(s) over ${sheet.duration}s. ${sheet.cues.length ? '' : 'Add a cue, then an action.'}`);
  renderTimesheetTree();
}
/**
 * Swaps the text of one tree row for an input, and puts the row back afterwards.
 *
 * The Project tree names its rows the way a file manager does: read the name, double click it, type
 * a better one. One helper so a layout, a scene object and a timeline all behave the same way —
 * Enter accepts, Escape cancels, clicking elsewhere accepts, and the caller's `apply` is where the
 * project edit actually happens.
 */
function beginInlineRename(row, { label, value, maxLength = 100, apply }) {
  if (!row || row.querySelector('input')) return null;
  const field = make('input', '', 'tree-rename');
  field.type = 'text';
  field.value = value ?? '';
  field.maxLength = maxLength;
  field.setAttribute('aria-label', `Rename ${label ?? value ?? 'row'}`);
  const target = row.querySelector('.timesheet-name, .tree-rename-target') ||
    [...row.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
  if (target && target.nodeType === Node.TEXT_NODE) {
    const span = make('span', target.textContent.trim(), 'tree-rename-target');
    target.replaceWith(span);
    span.hidden = true;
    span.after(field);
  } else if (target) {
    target.hidden = true;
    target.after(field);
  } else row.append(field);
  field.focus();
  field.select();
  let done = false;
  const finish = (accept) => {
    if (done) return;
    done = true;
    const typed = field.value.trim().slice(0, maxLength);
    field.remove();
    const restore = row.querySelector('.tree-rename-target') || target;
    if (restore) restore.hidden = false;
    if (accept && typed) {
      try { apply(typed); } catch (error) { status(error.message, true); }
    }
    render();
  };
  field.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); finish(true); }
    else if (event.key === 'Escape') { event.preventDefault(); finish(false); }
    event.stopPropagation();
  });
  field.addEventListener('blur', () => finish(true));
  return field;
}
/** Renames a timeline from its row in the Project tree. */
function renameTimesheetInline(row, sheet) {
  beginInlineRename(row, {
    label: sheet.name, value: sheet.name, maxLength: 60,
    apply: name => { if (!timesheetPanel.rename(sheet.id, name)) status('That name did not change', true); },
  });
}
/** Renames a layout — a campaign level's name, which the level list and its pickers read. */
function renameLayoutInline(row, level) {
  beginInlineRename(row, {
    label: `${level.id} — ${level.name}`, value: level.name, maxLength: 100,
    // `editGame`, because a plain edit shares the campaign with the project it replaces: writing the
    // level's name through a shared table would change the undo snapshot as well and make the
    // rename impossible to undo.
    apply: name => editGame(next => {
      const target = (next.game?.levels || []).find(item => item.id === level.id);
      if (!target) throw new Error('That layout is no longer in the campaign');
      target.name = name;
    }, `Layout ${level.id} renamed to "${name}"`),
  });
}
/** Renames a scene object from its row in the Project tree. */
function renameSceneInline(row, scene) {
  beginInlineRename(row, {
    label: scene.name, value: scene.name, maxLength: 100,
    apply: name => edit(next => {
      const target = (next.scenes || []).find(item => item.id === scene.id);
      if (!target) throw new Error('That scene object no longer exists');
      target.name = name;
    }, `Scene object renamed to "${name}"`),
  });
}
$('new-timesheet').addEventListener('click', guard(() => {
  const id = timesheetPanel.add();
  showTab('timesheet');
  timesheetPanel.select(id);
  renderTimesheetTree();
  status('Timeline created. Add a cue at the playhead, then an action, and start it from an event.');
}));
/** Keeps the Layouts section list in step with the project and the open scene. */
function renderSceneObjects() {
  const list = $('scene-objects');
  if (!list) return;
  list.replaceChildren();
  const scenes = project?.scenes || [];
  if (!scenes.length) {
    list.append(make('p', 'No scene objects yet. Capture a selection or press + Scene Object.', 'muted scene-empty'));
    return;
  }
  for (const scene of scenes) {
    const row = sceneObjectRow(scene);
    row.classList.toggle('active', scene.id === activeSceneId);
    list.append(row);
  }
}
function ensureSceneObjectEditor() {
  if (sceneObjectEditor) return sceneObjectEditor;
  sceneObjectEditor = createSceneObjectEditor({
    callbacks: {
      loadModel: asset => fetchModelBytes(asset),
      scenes: () => project?.scenes || [],
      openScenes: () => openSceneIds,
      assets: () => project?.assets || [],
      // The editor's 3D view draws a Spectre as a ghost because this is what says so.
      actors: () => project?.actors || [],
      shaders: () => project?.shaders || [],
      spriteClips: () => project?.spriteClips || [],
      eventSheets: () => project?.eventSheets || [],
      eventGroups: () => project?.eventGroups || [],
      entities: () => project?.map?.entities || [],
      layoutScene: id => {
        const instance = sceneInstanceOf(project, id);
        if (!instance) return null;
        const captured = captureScene(project, layoutEntityIds(project, [id]), { name: instance.name });
        captured.origin = { x: 0, y: 0 };
        return captured;
      },
      editScene(id, fn, message) {
        editGame(next => {
          const scene = (next.scenes || []).find(item => item.id === id);
          if (!scene) throw new Error('That scene object no longer exists');
          // The scene first, then the whole project, so a scene edit can also add the
          // shader or asset its nodes need.
          fn(scene, next);
          if (scene.id === activeSceneId && scene.name !== undefined) {
            const tab = document.querySelector(`.scene-tab[data-scene-id="${scene.id}"]`);
            if (tab) tab.querySelector('.scene-tab-name').textContent = scene.name;
          }
        }, message);
        renderSceneObjects();
        sceneObjectEditor?.render();
      },
      openScene: id => openSceneObject(id),
      closeScene(id) {
        openSceneIds = openSceneIds.filter(candidate => candidate !== id);
        sceneObjectEditor?.close(id);
        if (activeSceneId === id) {
          activeSceneId = openSceneIds.at(-1) || null;
          if (activeSceneId) sceneObjectEditor?.open(activeSceneId);
          else showTab('map');
        }
        renderSceneObjects();
        renderSceneObjectTabs();
      },
      chooseScene: async () => {
        const scenes = project?.scenes || [];
        if (!scenes.length) { status('There are no scene objects yet; press + Scene Object to make one.', true); return; }
        const names = scenes.map((scene, index) => `${index + 1}. ${scene.name}`);
        const answer = await askText(`Open which scene object?\n${names.join('\n')}\n\nType a number.`,
          String(scenes.findIndex(scene => scene.id === activeSceneId) + 1 || 1));
        if (!answer) return;
        const index = Number(answer) - 1;
        if (!Number.isInteger(index) || !scenes[index]) { status('That is not a scene object number', true); return; }
        openSceneObject(scenes[index].id);
      },
      placeScene(id) {
        placeScene(id);
        status(`Placed ${(project.scenes || []).find(scene => scene.id === id)?.name || 'the scene'} in the layout; press Layout 1 to see it.`);
      },
      captureInto(id) {
        try {
          captureIntoSceneObject(id);
        } catch (error) { status(error.message, true); }
      },
      async deleteScene(id) {
        const scene = (project.scenes || []).find(item => item.id === id);
        if (!scene) return;
        if (!await askConfirm(`Delete the scene object "${scene.name}"? Objects already placed from it in the layout are kept.`)) return;
        edit(next => { next.scenes = (next.scenes || []).filter(item => item.id !== id); }, `Scene ${scene.name} deleted`);
        openSceneIds = openSceneIds.filter(candidate => candidate !== id);
        sceneObjectEditor?.close(id);
        activeSceneId = openSceneIds.at(-1) || null;
        if (activeSceneId) sceneObjectEditor?.open(activeSceneId); else showTab('map');
        renderSceneObjects();
      },
      importNode: (document, options) => importNodeDocument(document, options),
      openEvents: ownerId => {
        const sceneId = activeSceneId;
        openNodeEventSheet({ ownerId, project,
          getScene: () => project.scenes?.find(scene => scene.id === sceneId),
          edit: (fn, message) => editGame(next => {
            const scene = next.scenes?.find(scene => scene.id === sceneId);
            if (!scene) throw new Error('That scene no longer exists');
            fn(scene);
          }, message),
          lists: commandLists(), conditionLabels: conditionLabelsFor(), actionLabels: actionLabelsFor(), onError: status });
      },
      status: (message, isError) => status(message, isError),
    },
  });
  return sceneObjectEditor;
}
function renderSceneObjectTabs() {
  const strip = $('scene-tabs');
  if (!strip) return;
  strip.replaceChildren();
  for (const id of openSceneIds) {
    const scene = (project?.scenes || []).find(item => item.id === id);
    if (!scene) continue;
    const tab = make('button', null, 'scene-tab');
    tab.dataset.sceneId = id;
    tab.classList.toggle('active', id === activeSceneId);
    tab.append(make('span', null, 'scene-tab-icon'), make('span', scene.name, 'scene-tab-name'));
    const close = make('span', '×', 'scene-tab-close');
    close.title = 'Close this scene object';
    close.addEventListener('click', event => {
      event.stopPropagation();
      openSceneIds = openSceneIds.filter(candidate => candidate !== id);
      if (activeSceneId === id) {
        activeSceneId = openSceneIds.at(-1) || null;
        if (activeSceneId) sceneObjectEditor?.open(activeSceneId);
        else showTab('map');
      }
      renderSceneObjects();
      renderSceneObjectTabs();
    });
    tab.append(close);
    tab.addEventListener('click', () => openSceneObject(id));
    strip.append(tab);
  }
  const add = make('button', '+', 'scene-tab-add');
  add.title = 'Open another scene object';
  add.addEventListener('click', guard(async () => {
    const scenes = project?.scenes || [];
    if (!scenes.length) { createSceneObject(); return; }
    const names = scenes.map((scene, index) => `${index + 1}. ${scene.name}`);
    const answer = await askText(`Open which scene object?\n${names.join('\n')}\n\nType a number.`, '1');
    if (!answer) return;
    const scene = scenes[Number(answer) - 1];
    if (scene) openSceneObject(scene.id);
  }));
  strip.append(add);
}
function openSceneObject(id) {
  const scene = (project?.scenes || []).find(item => item.id === id);
  if (!scene) { status('That scene object no longer exists', true); return; }
  if (!openSceneIds.includes(id)) openSceneIds.push(id);
  activeSceneId = id;
  showTab('scene');
  const editor = ensureSceneObjectEditor();
  editor.open(id);
  renderSceneObjectTabs();
  renderSceneObjects();
  status(`Editing scene object "${scene.name}"`);
}
function createSceneObject() {
  const scene = newScene(uniqueSceneName('Scene Object'));
  edit(next => { next.scenes ||= []; next.scenes.push(scene); }, `Scene object ${scene.name} created`);
  renderSceneObjects();
  openSceneObject(scene.id);
}
/** Adds the layout's selected objects to an open scene, keeping their relative layout. */
function captureIntoSceneObject(id) {
  const scene = (project.scenes || []).find(item => item.id === id);
  if (!scene) throw new Error('That scene object no longer exists');
  const player = project.map.entities.find(entity => entity.type === 'player');
  let ids;
  if (selection?.kind === 'entity') ids = [selection.id];
  else if (selection?.kind === 'sector') {
    ids = project.map.entities.filter(entity => sectorAt(mapSectors, entity.x, entity.y)?.id === selection.id).map(entity => entity.id);
  } else {
    // The layout is not visible while a scene object is open, so say where to select.
    throw new Error('Select an object or a sector in Layout 1 (this scene stays open in its tab), then use Edit > Capture selected layout objects');
  }
  ids = ids.filter(entityId => entityId !== player?.id);
  if (!ids.length) throw new Error('Nothing in the layout is selected to add');
  const captured = captureScene(project, ids, { name: scene.name });
  edit(next => {
    const target = next.scenes.find(item => item.id === id);
    const existing = new Set(target.entities.map(entity => entity.id));
    for (const entity of captured.entities) {
      const copy = { ...entity, id: existing.has(entity.id) ? `${entity.id}_${newId('n').slice(2, 8)}` : entity.id };
      target.entities.push(copy);
    }
    target.events = [...(target.events || []), ...captured.events];
  }, `${captured.entities.length} object(s) added to ${scene.name}`);
  renderSceneObjects();
  sceneObjectEditor?.render();
}
$('new-scene-object').addEventListener('click', guard(createSceneObject));
/** The largest sky file the importer accepts; a float panorama is tens of megabytes. */
const SKY_IMPORT_BYTES = 128 * 1024 * 1024;
async function importImageFiles(files, kind) {
  if (files.length > 64) throw new Error('Import at most 64 images at a time');
  const version = editVersion;
  const assets = [];
  for (const file of files) {
    // A sky keeps the picture it was given, in the format it was given in: an HDR or an EXR is a
    // float image whose values above white are what make a sun bright, and re-encoding it to PNG
    // as 8-bit would clip exactly that. Everything else is normalised to PNG as before.
    const skyFormat = kind === 'sky' ? skyImageFormat({ name: file.name, type: file.type }) : null;
    if (skyFormat && !['png', 'jpeg'].includes(skyFormat)) {
      // A float panorama is big: an 8K OpenEXR nebula is tens of megabytes and is a normal sky,
      // not a mistake. The dimension ceiling in project validation is what actually protects the
      // renderer, so this only keeps out something absurd.
      if (file.size > SKY_IMPORT_BYTES) throw new Error(`${file.name} is larger than ${Math.round(SKY_IMPORT_BYTES / (1024 * 1024))} MiB`);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const mime = { tga: 'image/x-tga', dds: 'image/vnd-ms.dds', hdr: 'image/vnd.radiance',
        exr: 'image/x-exr', tiff: 'image/tiff' }[skyFormat] || 'application/octet-stream';
      let binary = '';
      for (let index = 0; index < bytes.length; index += 0x8000)
        binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
      const src = `data:${mime};base64,${btoa(binary)}`;
      // Decoding here is what gives the project real dimensions, and it catches a file this build
      // cannot read at the moment it is imported rather than the moment its level is played.
      const THREE = await import('three/webgpu');
      const decoded = await decodeSkyImage({ src, format: skyFormat, name: file.name }, { THREE });
      decoded.texture.dispose?.();
      const asset = { id: newId('asset'), name: file.name.slice(0, 100), kind: 'sky', format: skyFormat,
        width: Math.max(1, Math.round(decoded.width || 1)), height: Math.max(1, Math.round(decoded.height || 1)),
        offsetX: 0, offsetY: 0, src };
      // What the decoder actually found — dimensions and any float samples it had to repair. Not
      // part of the document (a save must not carry it), but the tab reports it when the picture is
      // imported, which is the difference between "it looks wrong" and "it is 6 channels of NaN".
      Object.defineProperty(asset, 'skyInfo', { value: {
        format: skyFormat, width: asset.width, height: asset.height,
        repaired: decoded.texture.userData?.repair || null }, enumerable: false });
      assets.push(asset);
      continue;
    }
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 6 * 1024 * 1024) throw new Error('Use PNG, JPEG or WebP images no larger than 6 MiB');
    const bitmap = await createImageBitmap(file);
    try {
      if (bitmap.width > 2048 || bitmap.height > 2048) throw new Error(`${file.name} exceeds 2048x2048`);
      const surface = document.createElement('canvas');
      surface.width = bitmap.width; surface.height = bitmap.height;
      surface.getContext('2d').drawImage(bitmap, 0, 0);
      const asset = { id: newId('asset'), name: file.name.slice(0, 100), kind, width: bitmap.width, height: bitmap.height, src: surface.toDataURL('image/png') };
      if (kind === 'sprite') { asset.offsetX = bitmap.width / 2; asset.offsetY = bitmap.height; }
      assets.push(asset);
    } finally { bitmap.close(); }
  }
  if (version !== editVersion) throw new Error('Project changed during image import. Retry.');
  edit(next => { next.assets ||= []; next.assets.push(...assets); }, `${assets.length} images imported`);
  // The caller may want to point something at what it just imported — the Skybox tab's own
  // "Import sky picture" button does exactly that.
  return assets;
}
// A sky is imported in whatever format a panorama really ships in, so the picker offers those
// formats only while "Import as: Sky" is selected — a .hdr among wall textures is a mistake.
function syncImageAccept() {
  $('image-file').accept = $('image-kind').value === 'sky' ? SKY_IMAGE_ACCEPT : 'image/png,image/jpeg,image/webp';
}
$('image-kind').addEventListener('change', syncImageAccept);
syncImageAccept();
$('image-file').addEventListener('change', guard(async event => {
  const files = [...event.target.files];
  event.target.value = '';
  await importImageFiles(files, $('image-kind').value);
}));
// Dropping on the asset browser imports without opening a file dialog: model
// sources (with their .bin/texture dependencies), images into the selected image
// category, sounds as sound effects. Folders are read recursively.
async function dropAssets(event) {
  const files = await readDroppedFiles(event.dataTransfer);
  const group = groupDroppedFiles(files);
  const section = event.target.closest?.('.asset-folder')?.dataset.filter;
  if (group.nodes.length) return importDroppedNodes(group.nodes);
  if (group.models.length) return importModelFiles(group.models);
  if (group.images.length || group.sounds.length || group.videos.length) {
    if (group.images.length) await importImageFiles(group.images, IMAGE_KINDS.has(section) ? section : $('image-kind').value);
    if (group.sounds.length) await importSoundFiles(group.sounds);
    if (group.videos.length) await importVideoFiles(group.videos);
    return;
  }
  throw new Error('Drop GLB, glTF, .bbmodel, PNG/JPEG/WebP images, WAV/OGG/MP3 sounds or MP4/WebM video');
}
/** A dropped `.node` file is a scene object: import it where the pointer is. */
async function importDroppedNodes(files) {
  for (const file of files) {
    const document = parseNodeFile(await file.text());
    const target = sceneObjectEditor?.viewPoint?.() || { x: 0, y: 0 };
    importNodeDocument(document, target);
  }
}

const assetDropTarget = $('assets-panel');
assetDropTarget.addEventListener('dragover', event => {
  if (![...(event.dataTransfer?.types || [])].includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
  assetDropTarget.classList.add('drop-target');
});
assetDropTarget.addEventListener('dragleave', event => {
  if (!assetDropTarget.contains(event.relatedTarget)) assetDropTarget.classList.remove('drop-target');
});
assetDropTarget.addEventListener('drop', guard(async event => {
  event.preventDefault();
  assetDropTarget.classList.remove('drop-target');
  await dropAssets(event);
}));
$('add-event').addEventListener('click', () => addScriptEvent());
const eventSheetKeys = installEventSheetKeys({
  panel: $('events-panel'), edit, render: renderEvents, addElseEvent, invertConditionAt,
});
$('add-include').addEventListener('click', guard(() => openIncludeSheet()));
$('add-function').addEventListener('click', guard(() => openFunctionDialog()));
$('add-group').addEventListener('click', guard(() => {
  const group = { id: newId('group'), name: 'New group', enabled: true };
  if (scriptScope.startsWith('$sheet:')) group.sheetId = scriptScope.slice(7);
  edit(next => { next.eventGroups ||= []; next.eventGroups.push(group); }, 'Event group added');
  editEventGroup(group);
}));
$('script-scope').addEventListener('change', () => {
  scriptScope = $('script-scope').value;
  if (!['$all', '$scene'].includes(scriptScope) && !scriptScope.startsWith('$sheet:')) selection = { kind: 'entity', id: scriptScope };
  render();
});
$('scene-script').addEventListener('click', () => openScript('$scene'));
$('layout-events').addEventListener('click', () => openScript('$all'));
$('install-engine').addEventListener('click', guard(async () => {
  if (await askConfirm('Install editable FPS starter rules and switch movement to event scripts? This is NOT complete Doom compatibility. Existing rules are preserved.')) {
    edit(installEngineScripts, 'Editable Engine starter installed; existing rules preserved');
    openScript(`$sheet:${project.eventSheets.find(sheet => sheet.section === 'engine').id}`);
  }
}));
$('add-sheet').addEventListener('click', guard(() => {
  const id = newId('sheet');
  edit(next => {
    next.eventSheets ||= [];
    next.eventSheets.push({ id, name: `Event sheet ${next.eventSheets.length + 1}`, section: 'game', enabled: true, phase: 'afterPhysics' });
  }, 'Event sheet created');
  openScript(`$sheet:${id}`);
}));
/* ---------------------------------------------------------------------------
   Context menus

   Every list, tile and view answers a right click with the actions that apply to what is
   under the pointer, so the editor behaves the same way everywhere instead of going
   silent outside the scene tree.
   ------------------------------------------------------------------------- */

function selectionEntity() {
  return project.map.entities.find(entity => entity.id === selection?.id) || null;
}

function assetUseOf(asset) {
  if (asset?.kind === 'model') return 'model';
  return ['sprite', 'weapon', 'flat', 'texture', 'sky', 'image', 'hud'].includes(asset?.kind) ? 'sprite' : null;
}

/** Applies an asset to the object selected in the layout, the way a drop would. */
function assignAssetToSelection(asset) {
  const entity = selectionEntity();
  if (!entity) throw new Error('Select an object in the layout first');
  if (sceneInstanceOf(project, entity.id)) throw new Error('Edit scene artwork in the scene editor, not on an individual layout part');
  const use = assetUseOf(asset);
  if (!use) throw new Error(`${asset.name} is a ${asset.kind} asset; objects take pictures or models`);
  if (use === 'model' && entity.type === 'player') throw new Error('Assign world models to a non-player object');
  edit(next => {
    const target = next.map.entities.find(item => item.id === entity.id);
    if (!target) throw new Error('That object no longer exists');
    if (use === 'model') { target.modelAsset = asset.id; delete target.animation; return; }
    target.spriteAsset = asset.id;
    if (target.modelAsset) { delete target.modelAsset; delete target.animation; }
  }, `${asset.name} assigned to ${entity.name}`);
  render();
}

async function renameAsset(asset) {
  const answer = await askText('Asset name', asset.name);
  if (answer === null) return;
  const clean = answer.trim().slice(0, 100);
  if (!clean || clean === asset.name) return;
  edit(next => updateAsset(next, asset.id, { name: clean }), `Asset renamed to ${clean}`);
}

async function renameSceneObject(id) {
  const scene = (project.scenes || []).find(item => item.id === id);
  if (!scene) throw new Error('That scene object no longer exists');
  const answer = await askText('Scene object name', scene.name);
  if (answer === null) return;
  const clean = answer.trim().slice(0, 100);
  if (!clean || clean === scene.name) return;
  edit(next => {
    const target = (next.scenes || []).find(item => item.id === id);
    if (!target) throw new Error('That scene object no longer exists');
    target.name = clean;
  }, `Scene object renamed to ${clean}`);
  renderSceneObjects();
  renderSceneObjectTabs();
  if (activeSceneId === id) sceneObjectEditor?.render();
}

function duplicateLayoutObject(id) {
  const entity = project.map.entities.find(item => item.id === id);
  if (!entity) throw new Error('That object no longer exists');
  if (entity.type === 'player') throw new Error('The layout keeps exactly one player object');
  let copyId = null;
  edit(next => {
    // One clone path for both "duplicate" and paste, so a duplicate is the same kind of copy:
    // every property, a free name, and a copied group when the object was in one.
    const group = next.map.entityGroups?.find(item => item.id === entity.groupId);
    const source = group ? next.map.entities.filter(item => item.groupId === group.id) : [next.map.entities.find(item => item.id === id)];
    const { entities, events, joints } = cloneEntitiesForPaste(next, source, { x: (source[0].x || 0) + 64, y: (source[0].y || 0) + 64 });
    next.map.entities.push(...entities);
    next.events.push(...events);
    if (joints.length) next.map.joints = [...(next.map.joints || []), ...joints];
    copyId = entities[0].id;
  }, `${entity.name} duplicated`);
  selection = { kind: 'entity', id: copyId };
  render();
}

/**
 * Jumps to the rule a delete dialog pointed at, and marks it so it can be found on screen.
 *
 * A link is only useful if it lands somewhere: an event's sheet is opened by scope, and the card is
 * scrolled to and flashed; a cue is opened on its timeline and selected, because the cue carries
 * the time as well as the name.
 */
function revealReference(reference) {
  if (reference.source === 'cue') {
    showTab('timesheet');
    const choose = document.querySelector('#timesheet-panel select[aria-label="Timesheet"]');
    if (choose && reference.timesheetId && choose.value !== reference.timesheetId) {
      choose.value = reference.timesheetId;
      choose.dispatchEvent(new Event('change', { bubbles: true }));
    }
    requestAnimationFrame(() => {
      const cue = document.querySelector(`[data-cue-id="${reference.id}"]`);
      if (!cue) return;
      cue.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      cue.click();
      flashElement(cue);
    });
    return;
  }
  openScript(reference.sheetId ? `$sheet:${reference.sheetId}` : '$all');
  requestAnimationFrame(() => {
    const card = document.querySelector(`[data-event-id="${reference.id}"]`);
    if (!card) return;
    card.scrollIntoView({ block: 'center' });
    flashElement(card);
  });
}

/** A short highlight, so a link that lands on one card among hundreds is visible. */
function flashElement(element) {
  element.classList.remove('flash-located');
  // Re-adding in a frame restarts the animation when the same rule is opened twice.
  requestAnimationFrame(() => {
    element.classList.add('flash-located');
    setTimeout(() => element.classList.remove('flash-located'), 1400);
  });
}

/**
 * Deletes layout objects, asking first when a script would be left pointing at nothing.
 *
 * Everything the project says about the object is found before anything happens: rules that name
 * it, cues that name it, and the object's own script. The author then either takes those with the
 * object or keeps them and gets an empty stand-in in its place, which is the difference between
 * "I am done with this" and "I am swapping this out".
 */
async function deleteObjects(ids) {
  const targets = layoutEntityIds(project, [].concat(ids));
  if (!targets.length) return;
  const player = targets.find(id => project.map.entities.find(entity => entity.id === id).type === 'player');
  if (player) throw new Error('The layout must keep the player object');
  const names = targets.map(id => project.map.entities.find(entity => entity.id === id).name);
  const references = entityReferences(project, targets);
  const ownedEvents = project.events.filter(event => targets.includes(event.ownerId)).length
    + (project.timesheets || []).reduce((total, sheet) => total + (sheet.cues || []).filter(cue => targets.includes(cue.ownerId)).length, 0);
  const sheetNames = new Map((project.eventSheets || []).map(sheet => [sheet.id, `${sheet.section} / ${sheet.name}`]));
  const outside = references.filter(reference => !reference.owned);
  let keepReferences = false;

  if (!outside.length) {
    const detail = [targets.length > 1 ? `${targets.length} objects` : names[0],
      ownedEvents ? `${ownedEvents} attached event${ownedEvents === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
    if (ownedEvents && !await askConfirm(`Delete ${detail}? You can undo this change.`)) return;
  } else {
    const answer = await askDeleteObject({
      names, references, ownedEvents,
      labelFor: reference => referenceLabel(reference, { sheetName: sheetNames.get(reference.sheetId) || null }),
    });
    if (!answer) return;
    if (answer.open) { revealReference(answer.open); return; }
    keepReferences = answer.mode === 'replace';
  }
  edit(next => removeEntities(next, targets, { keepReferences }),
    keepReferences ? 'Objects replaced; script references kept' : targets.length > 1 ? `${targets.length} objects deleted` : 'Object deleted');
  if (selection?.kind === 'entity' && targets.includes(selection.id)) selection = null;
  multiSelection = multiSelection.filter(id => !targets.includes(id));
  render();
}

function deleteLayoutObject(id) {
  const entity = project.map.entities.find(item => item.id === id);
  if (!entity) throw new Error('That object no longer exists');
  if (entity.type === 'player') throw new Error('The layout must keep the player object');
  return deleteObjects([id]);
}

/**
 * Deletes a route, releasing the objects that walk it and dropping the actions that used it.
 *
 * The references are cleared in the same edit (`removePath`), because a project that names a path
 * it no longer has does not validate — which is why deleting a route anything followed used to do
 * nothing but report an error.
 */
async function deletePath(id) {
  const path = (project.paths || []).find(item => item.id === id);
  if (!path) throw new Error('That path no longer exists');
  const { followers, actions, ramps } = pathReferences(project, id);
  const detail = [ramps.length ? `${ramps.length} ramp${ramps.length === 1 ? '' : 's'} baked into static meshes` : '',
    followers.length ? `${followers.length} object${followers.length === 1 ? '' : 's'} stopped following it` : '',
    actions.length ? `${actions.length} action${actions.length === 1 ? '' : 's'} removed` : ''].filter(Boolean).join(', ');
  if (detail && !await askConfirm(`Delete "${path.name}"? ${detail}. You can undo this change.`)) return;
  edit(next => removePath(next, id), `Path "${path.name}" deleted${detail ? ` (${detail})` : ''}`);
  if (activePathId === id) activePathId = null;
  if (selection?.id === id || selection?.pathId === id) selection = null;
  render();
}
/**
 * Deletes the routes that are selected together, in one edit.
 *
 * Like deleting a set of objects: Ctrl+click is for acting on several things at once, so Delete
 * must mean all of them rather than the one whose arrows happen to be on screen.
 */
async function deleteSelectedPaths(primaryId) {
  const ids = selectedPathIds();
  const targets = ids.includes(primaryId) && ids.length > 1 ? ids : [primaryId];
  const names = targets.map(id => (project.paths || []).find(path => path.id === id)?.name || id);
  const rampCount = targets.reduce((count, id) => count + pathReferences(project, id).ramps.length, 0);
  if ((targets.length > 1 || rampCount) && !await askConfirm(`Delete ${targets.length} routes (${names.join(', ')})?${rampCount ? ` ${rampCount} linked ramps will be baked into static meshes.` : ''} You can undo this change.`)) return;
  let released = 0, dropped = 0;
  edit(next => {
    for (const id of targets) {
      const result = removePath(next, id);
      if (result) { released += result.followers; dropped += result.actions; }
    }
  }, targets.length > 1 ? `${targets.length} routes deleted` : `Path "${names[0]}" deleted`);
  if (activePathId && targets.includes(activePathId)) activePathId = null;
  selection = null; multiSelection = []; multiSelectionKind = null; lastPrimarySelection = null;
  render();
}
/**
 * Builds the whole "drive this route once, from its first waypoint to its last" recipe.
 *
 * A timeline on its own is invisible until you know it exists, and a model driving a route needs
 * three parts that have to agree: a cue at zero carrying a path action, and the event that starts
 * the timeline. Doing it from the object that will drive means the author never has to find the
 * Timesheet tab to begin with — it opens on the new timeline instead.
 */
function driveRouteOnTimesheet(entity) {
  const path = (project.paths || []).find(item => item.id === entity.path?.id);
  if (!path) throw new Error('Pick a path for this object first');
  const { sheet, event, seconds, alignment } = driveRouteTimesheet({ entity, path, nextId: newId, alignToRoute: true });
  edit(next => {
    (next.timesheets ||= []).push(sheet);
    (next.events ||= []).push({ ...event, sheetId: next.eventSheets?.[0]?.id });
    // The object stops walking the route on its own: two things placing it every frame would
    // fight each other, and the timeline is what should decide where it is now.
    const target = next.map.entities.find(candidate => candidate.id === entity.id);
    if (target?.path) delete target.path;
    // How the model looked is kept, and the angle now means where its nose points, so the drive
    // matches the editor instead of dragging the pose sideways.
    if (alignment) { target.modelFacing = alignment.facing; target.angle = alignment.angle; }
  }, alignment
    ? `Timeline "${sheet.name}" created: it drives ${entity.name} along ${path.name} in ${seconds}s, and the model now faces the route (facing ${alignment.facing}°)`
    : `Timeline "${sheet.name}" created: it drives ${entity.name} along ${path.name} in ${seconds}s`);
  showTab('timesheet');
  timesheetPanel.select(sheet.id);
  // Saying what makes the drive match the pose is the point: a model posed by eye used to drive
  // at whatever angle the pose was authored at, and nothing warned.
  const detail = alignment
    ? ` Its facing is now declared as ${alignment.facing}°, so its nose follows the route exactly — how it looks is how it drives.`
    : entity.modelAsset
      ? ' Its facing was already declared, so its nose follows the route exactly.'
      : '';
  status(`Timeline "${sheet.name}": a cue at 0s drives ${entity.name} from the first waypoint to the last in ${seconds}s,`
    + ' and the "Start …" event starts it when the layout starts. The object no longer follows the route on its own — the'
    + ` timeline does that now.${detail}`);
}
/** Deletes one waypoint, keeping the rest of the route. */
function deletePathPoint(pathId, pointId) {
  edit(next => removePathPoint(next, pathId, pointId), 'Waypoint deleted');
  selectWholePath(pathId);
}
/** Delete means whatever is selected: an object (or the whole set), a route, or one waypoint. */
function deleteSelectionObject(value) {
  if (value?.kind === 'path') { deleteSelectedPaths(value.id); return; }
  if (value?.kind === 'pathPoint') { deletePathPoint(value.pathId, value.id); return; }
  if (value?.kind === 'entity') return deleteSelectedEntities(value.id);
  if (value?.kind?.startsWith('brush')) {
    const ids = selectedBrushIds();
    const targets = ids.length ? ids : [value.id];
    if (['brushFace', 'brushVertex', 'brushEdge'].includes(value.kind)) {
      const selected = value.kind === 'brushFace' ? selectedBrushFaces().map(item => ({ id: item.brushId, index: item.faceIndex }))
        : value.kind === 'brushEdge' ? selectedBrushEdges().map(item => ({ id: item.brushId, index: item.edgeIndex }))
          : selectedBrushVertices().map(item => ({ id: item.brushId, index: item.vertexIndex }));
      const key = value.kind === 'brushFace' ? 'faces' : value.kind === 'brushEdge' ? 'edges' : 'vertices';
      let remaining;
      edit(next => {
        for (const id of targets) editBrushMesh(next, id, 'delete', { [key]: selected.filter(item => item.id === id).map(item => item.index) });
        remaining = targets.filter(id => next.map.brushes.some(brush => brush.id === id));
      }, 'Mesh components deleted');
      selection = remaining.length ? { kind: 'brush', id: remaining[0] } : null;
      multiSelection = remaining;
      multiSelectionKind = remaining.length ? 'brush' : null;
      lastPrimarySelection = remaining[0] || null;
      render();
      return;
    }
    edit(next => { removeBrushes(next, targets); },
      targets.length > 1 ? `${targets.length} brushes deleted` : 'Brush deleted');
    selection = null;
    multiSelection = [];
    multiSelectionKind = null;
    lastPrimarySelection = null;
    render();
    return;
  }
  throw new Error(`Nothing to delete for a ${value?.kind || 'empty'} selection`);
}
/**
 * Deletes the objects that are selected together.
 *
 * A set is what Ctrl+click is for, so Delete has to mean the set: deleting only the object whose
 * arrows happened to be on screen left the rest selected and looked like nothing had happened.
 */
function deleteSelectedEntities(primaryId) {
  const ids = selectedEntityIds();
  const targets = ids.includes(primaryId) && ids.length > 1 ? ids : [primaryId];
  const player = targets.find(id => project.map.entities.find(entity => entity.id === id)?.type === 'player');
  if (player) throw new Error('The layout must keep the player object');
  lastPrimarySelection = null;
  return deleteObjects(targets);
}

async function setSectorLight(sector) {
  const answer = await askText(`Light level of ${sector.id} (0-255)`, String(sector.light ?? 160));
  if (answer === null) return;
  const value = Math.round(Number(answer));
  if (!Number.isFinite(value)) { status('A light level is a number between 0 and 255', true); return; }
  const light = Math.max(0, Math.min(255, value));
  edit(next => {
    const target = next.map.sectors.find(item => item.id === sector.id);
    if (!target) throw new Error('That sector no longer exists');
    target.light = light;
  }, `Sector ${sector.id} light ${light}`);
  render();
}

function copyText(text, label) {
  navigator.clipboard?.writeText(text).then(() => status(`Copied ${label}`),
    () => status(`Clipboard access was refused; ${label} is ${text}`, true));
}

function assetTileMenu(tile, event) {
  const sceneId = tile.dataset.sceneId;
  if (sceneId) {
    const scene = (project.scenes || []).find(item => item.id === sceneId);
    if (!scene) return;
    contextMenu(event, [
      { label: 'Open in the scene object editor', run: () => openSceneObject(scene.id) },
      { label: 'Place at the view', run: () => guard(() => placeScene(scene.id))() },
      { label: 'Rename\u2026', run: guard(() => renameSceneObject(scene.id)) },
      { separator: true },
      { label: 'Delete scene object', danger: true, run: guard(async () => {
        if (!await askConfirm(`Delete the scene object "${scene.name}"? Objects already placed from it are kept.`)) return;
        edit(next => { next.scenes = (next.scenes || []).filter(item => item.id !== scene.id); }, `Scene ${scene.name} deleted`);
        openSceneIds = openSceneIds.filter(candidate => candidate !== scene.id);
        if (activeSceneId === scene.id) { activeSceneId = openSceneIds.at(-1) || null; if (activeSceneId) sceneObjectEditor?.open(activeSceneId); }
        renderSceneObjects();
        renderSceneObjectTabs();
        renderAssets();
      }) },
    ], { label: `${scene.name} actions` });
    return;
  }
  const asset = (project.assets || []).find(item => item.id === tile.dataset.assetId);
  if (!asset) return;
  const entity = selectionEntity();
  const use = assetUseOf(asset);
  const items = [{
    label: entity ? `Assign ${asset.name} to ${entity.name}` : 'Assign to the selected object',
    disabled: !entity || !use || (use === 'model' && entity.type === 'player'),
    run: guard(() => assignAssetToSelection(asset)),
  }];
  if (asset.kind === 'music') {
    items.push({ label: 'Set as the level music', run: guard(() => edit(next => {
      next.environment = { ...next.environment, music: asset.name, musicAsset: asset.id };
    }, `Level music set to ${asset.name}`)) });
  }
  if (asset.kind === 'weapon') {
    items.push({ label: 'Use as the weapon overlay', run: guard(() => edit(next => { next.environment.weaponAsset = asset.id; })) });
  }
  if (asset.kind === 'sky') {
    items.push({ label: 'Use as the sky panorama', run: guard(() => edit(next => {
      next.environment.skyAsset = asset.id; next.environment.skyMode = 'panorama'; delete next.environment.skybox;
    })) });
  }
  if (isEditableImage(asset)) items.push(...pixiEditorItems(asset));
  items.push({ separator: true });
  items.push({ label: 'Rename asset\u2026', run: guard(() => renameAsset(asset)) });
  items.push({ label: 'Copy name', run: () => copyText(asset.name, `"${asset.name}"`) });
  items.push({ label: 'Copy id', run: () => copyText(asset.id, asset.id) });
  items.push({ separator: true });
  // Removing an asset has to take every name of it: a dangling id makes the project unsaveable,
  // because the validator refuses a project that points at an asset it does not hold.
  items.push({ label: 'Remove from project\u2026', danger: true, run: guard(async () => {
    const usage = assetUsage(project, asset.id);
    const detail = usage.length
      ? ` It is used in ${usage.length} place${usage.length === 1 ? '' : 's'} (${usage.slice(0, 3).join(', ')}${usage.length > 3 ? `, and ${usage.length - 3} more` : ''}); those references go with it.`
      : ' Nothing in this project uses it.';
    if (!await askConfirm(`Remove "${asset.name}" from the project?${detail} You can undo this change.`,
      { danger: true, confirmLabel: 'Remove' })) return;
    let result = null;
    edit(next => { result = removeAsset(next, asset.id); }, `${asset.name} removed from the project`);
    const extra = [result?.cleared ? `${result.cleared} reference${result.cleared === 1 ? '' : 's'} cleared` : '',
      result?.materials?.length ? `${result.materials.length} material${result.materials.length === 1 ? '' : 's'} without maps removed` : '',
      result?.clips?.length ? `${result.clips.length} empty sprite clip${result.clips.length === 1 ? '' : 's'} removed` : '']
      .filter(Boolean).join(', ');
    if (extra) status(`${asset.name} removed: ${extra}.`);
    renderAssets();
  }) });
  contextMenu(event, items, { label: `${asset.name} actions` });
}

/**
 * The two PixiEditor actions for a picture asset. Opening writes the PNG into the studio's
 * scratch folder and starts the editor on it; reloading reads the file back after the
 * artist exported over it, as one ordinary undoable asset change.
 */
function pixiEditorItems(asset) {
  if (!isEditableImage(asset)) return [];
  return [
    { label: 'Open in PixiEditor', run: guard(() => pixiEditor.open(asset)) },
    { label: 'Reload from PixiEditor', run: guard(async () => {
      const result = await pixiEditor.reload(asset);
      edit(next => {
        const target = (next.assets || []).find(item => item.id === asset.id);
        if (!target) throw new Error('That asset is no longer in the project');
        target.src = result.src; target.width = result.width; target.height = result.height;
      }, `${asset.name} reloaded from PixiEditor`);
    }) },
  ];
}

function objectTileMenu(id, event) {
  const entity = project.map.entities.find(item => item.id === id);
  if (!entity) return;
  contextMenu(event, objectMenuItems(entity), { label: `${entity.name} actions` });
}

function eventCardMenu(id, event) {
  const rule = project.events.find(item => item.id === id);
  if (!rule) return;
  const index = project.events.indexOf(rule);
  const siblings = siblingRules(rule);
  const position = siblings.indexOf(rule);
  contextMenu(event, [
    { label: 'Enabled', checked: rule.enabled, run: guard(() => edit(next => {
      next.events[index].enabled = !next.events[index].enabled;
    }, 'Rule enabled toggled')) },
    { label: 'Run once', checked: rule.once, run: guard(() => edit(next => {
      next.events[index].once = !next.events[index].once;
    }, 'Rule once toggled')) },
    { separator: true },
    { label: 'Move up', disabled: position <= 0, run: guard(() => edit(next => moveEventBranch(next, rule.id, -1), 'Rule moved up')) },
    { label: 'Move down', disabled: position < 0 || position >= siblings.length - 1,
      run: guard(() => edit(next => moveEventBranch(next, rule.id, 1), 'Rule moved down')) },
    { separator: true },
    { label: 'Delete this rule and its sub-events', danger: true,
      run: guard(() => edit(next => removeEventBranch(next, rule.id), 'Rule deleted')) },
  ], { label: 'Rule actions' });
}

/** What an import had to drop, in one clause for the status line. */
function importStripped(added) {
  const stripped = added?.stripped;
  if (!stripped?.commands) return '';
  return `; ${stripped.commands} command(s) dropped (this project has no ${stripped.types.join(', ')} — install the addon that provides them)`;
}

/**
 * Installs a `.node` file's artwork and shaders, then places its nodes in the open scene.
 * It is one edit, so the whole import is a single undo step.
 */
function importNodeDocument(document, options = {}) {
  const sceneId = activeSceneId || project.scenes?.[0]?.id;
  if (!sceneId) throw new Error('Create a scene object before importing a .node file');
  const plan = planNodeFileInstall(document, { assets: project.assets || [], shaders: project.shaders || [],
    spriteClips: project.spriteClips || [], eventSheets: project.eventSheets || [], eventGroups: project.eventGroups || [] });
  let imported = null;
  editGame(next => {
    next.assets ||= [];
    next.shaders ||= [];
    next.assets.push(...plan.addAssets);
    next.shaders.push(...plan.addShaders);
    next.spriteClips = [...(next.spriteClips || []), ...plan.addClips];
    next.eventSheets = [...(next.eventSheets || []), ...plan.addSheets];
    next.eventGroups = [...(next.eventGroups || []), ...plan.addGroups];
    const scene = (next.scenes || []).find(item => item.id === sceneId);
    if (!scene) throw new Error('That scene object no longer exists');
    imported = applyNodeFile(scene, document, { ...options, assetRemap: plan.assetRemap, shaderRemap: plan.shaderRemap,
      clipRemap: plan.clipRemap, sheetRemap: plan.sheetRemap, groupRemap: plan.groupRemap, soundNameRemap: plan.soundNameRemap,
      knownTypes: knownCommandTypes(project) });
  }, `Imported ${document.nodes.length} node(s) from ${document.name}`);
  renderSceneObjects();
  const notes = [...(document.warnings || [])];
  if (plan.addAssets.length) notes.push(`${plan.addAssets.length} asset(s) added`);
  if (plan.addClips.length) notes.push(`${plan.addClips.length} sprite clip(s) added`);
  if (imported?.stripped?.commands) notes.push(`${imported.stripped.commands} command(s) dropped: this project has no ${[...new Set(imported.stripped.types)].join(', ')}`);
  status(`Imported "${document.name}" (${document.nodes.length} node(s)${notes.length ? `; ${notes.join('; ')}` : ''})`);
  return imported;
}

/**
 * A zero-size rect at the pointer, so a picker opens where the click happened.
 *
 * Neither canvas anchors it well: the 2D map is hidden in the 3D view, so the last press is
 * tracked instead of using an element.
 */
function pointerAnchor() {
  return { left: pointerClient.x, top: pointerClient.y, right: pointerClient.x, bottom: pointerClient.y, width: 0, height: 0 };
}

/** Picks artwork for the layout object under the pointer, sprites and models together. */
function pickAssetForEntity(entity) {
  openAssetPicker({
    anchor: pointerAnchor(),
    title: `Artwork for ${entity.name}`,
    assets: project.assets || [],
    kinds: [...PICTURE_KINDS, ...MODEL_KINDS],
    value: entity.spriteAsset || entity.modelAsset || '',
    onEdit: asset => { pixiEditor.open(asset).catch(error => status(error.message, true)); },
    editable: isEditableImage,
    emptyText: 'No pictures or models yet. Import a WAD, images or a model first.',
    onPick: asset => { selection = { kind: 'entity', id: entity.id }; guard(() => assignAssetToSelection(asset))(); },
  });
}

/** Places the entity type chosen in the toolbar at a layout point. */
/**
 * The "Create object" submenu: every kind of thing that can be placed, plus a path.
 *
 * One list, used by both the 2D and the 3D view, so a right click offers the same choices
 * wherever the mapper is looking. A path is not an object in `map.entities` (it is a route in
 * `paths`), but it is placed the same way — click where it should start and keep clicking.
 */
/**
 * The height a newly placed object stands at, relative to what the level measures it from.
 *
 * In a level of sectors that is the sector's own floor, so the answer is zero and the sector does the
 * rest. In a level of brushes there is no sector: the surface under the pointer is the floor, and
 * without it every object landed at height zero — under the world in a Half-Life map, whose floors
 * are at -1600.
 */
function placementElevationAt(x, y, fallback = null) {
  if (sectorAt(mapSectors, x, y)) return 0;
  if (Number.isFinite(fallback)) return Math.round(fallback);
  return brushSurfaceAt(project.map.brushes, x, y) ?? 0;
}

function createObjectMenuItems(position, elevation = 0) {
  const place = type => guard(() => {
    if (position) {
      if (type === 'path') { startPathAt(position); return; }
      $('entity-type').value = type;
      placeLayoutObject(position, elevation);
      return;
    }
    $('entity-type').value = type;
  });
  const items = ENTITY_TYPES.map(type => ({ label: type[0].toUpperCase() + type.slice(1), run: place(type) }));
  items.push({ separator: true }, { label: 'Path (waypoints)', run: place('path') });
  return items;
}
/** Starts a route at a point, so the next clicks extend it. */
function startPathAt(position) {
  $('tool').value = 'path';
  activePathId = null;
  addPathPoint(position);
}
function placeLayoutObject(position, elevation = 0) {
  const type = $('entity-type').value;
  edit(next => {
    if (type === 'player') Object.assign(next.map.entities.find(entity => entity.type === 'player'), position);
    else next.map.entities.push(newEntityOfType(type, { ...position }, { elevation }));
  }, `${type} placed`);
}

function createNamedSelectionGroup(name) {
  const ids = selectedEntityIds();
  if (ids.length < 2) throw new Error('Ctrl+click to select at least two objects, then group them');
  edit(next => { groupEntities(next, ids, { name }); }, `${ids.length} objects grouped`);
}
function renameGroupInline(groupId) {
  const header = [...document.querySelectorAll('#entities .group-tile')].find(row => row.dataset.groupId === groupId);
  const label = header?.querySelector('.group-name');
  if (!label) return;
  const input = make('input');
  input.value = label.textContent;
  input.className = 'group-rename';
  label.replaceWith(input);
  input.focus(); input.select();
  // Escape cancels, and cancelling has to stick: `renderEntities()` early-returns when nothing
  // changed, so the field stayed on screen — an editable box holding the abandoned name, and the
  // group could not be renamed again because `.group-name` was gone. The field is put back to a
  // label here, whatever happened.
  let settled = false;
  const finish = keep => {
    if (settled) return;
    settled = true;
    input.removeEventListener('blur', onBlur);
    const name = keep && input.isConnected ? input.value.trim() : '';
    // Put the label back before rendering: the field replaced it, so a render that decides nothing
    // changed (the usual case for Escape) would leave the input as the group's row for ever.
    if (input.isConnected) input.replaceWith(label);
    if (name && name !== project.map.entityGroups?.find(group => group.id === groupId)?.name) {
      try { edit(next => { const group = next.map.entityGroups.find(item => item.id === groupId); if (group) group.name = name.slice(0, 100); }, 'Group renamed'); }
      catch (error) { status(error.message, true); }
    }
    renderEntities();
  };
  const onBlur = () => finish(true);
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); finish(true); }
    if (event.key === 'Escape') { event.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', onBlur);
}
function groupMenuItems(entity) {
  const chosen = selectedEntityIds();
  const group = entity ? groupOf(project, entity) : null;
  const items = [];
  if (chosen.length >= 2 && !chosen.some(id => sceneInstanceOf(project, id))) {
    // Named "Group" straight away — the name is editable in the list by double-clicking it, which
    // is one step fewer than a dialog and works where prompt() does not exist.
    items.push({ label: `Group ${chosen.length} selected objects`, run: guard(() => createNamedSelectionGroup('Group')) });
  }
  if (group) {
    items.push({ label: `Rename "${group.name}"`, run: () => { renameGroupInline(group.id); } });
    if (group.kind !== 'scene') items.push({ label: `Remove from "${group.name}"`, run: guard(() => {
      edit(next => { leaveGroup(next, entity.id); }, `${entity.name} left ${group.name}`);
    }) });
    items.push({ label: `Ungroup "${group.name}"`, run: guard(() => {
      edit(next => { ungroup(next, group.id); }, `${group.name} ungrouped`);
    }) });
  }
  return items.length ? [...items, { separator: true }] : [];
}

/**
 * Saves one layout object as a file that stands on its own.
 *
 * The author is asked whether the object's visual script travels with it, because a script is only
 * worth carrying when the events make sense where they land — the file reports what it left out.
 */
async function exportLayoutObject(entity) {
  if (!entity) return;
  const instance = sceneInstanceOf(project, entity.id);
  const ids = new Set(layoutEntityIds(project, [entity.id]));
  const events = (project.events || []).filter(event => ids.has(event.ownerId)).length;
  const answer = await askObjectExport({ name: instance?.name || entity.name, kind: instance ? 'Scene instance' : 'Object', events });
  if (!answer) return;
  try {
    const document = exportNodeFile(layoutContainer(project), entity.id, {
      assets: project.assets || [], shaders: project.shaders || [], includeEvents: answer.includeEvents,
      clips: project.spriteClips || [], eventSheets: project.eventSheets || [], eventGroups: project.eventGroups || [],
    });
    const name = nodeFileName(document.name);
    downloadNodeFile(document, name);
    status(`Exported ${name}${document.warnings.length ? ` (${document.warnings.join('; ')})` : ''}`);
  } catch (error) { status(error.message, true); }
}

/**
 * Reads a `.node` file into the current layout.
 *
 * Assets and shaders arrive inside the file; anything the project already has identically is
 * reused, and a clashing id gets a fresh one, so importing the same file twice does not duplicate
 * artwork or silently repoint a texture at someone else's.
 */
async function importLayoutObjectFile() {
  const picker = document.createElement('input');
  picker.type = 'file';
  picker.accept = '.node,application/json';
  picker.addEventListener('change', () => {
    const file = picker.files?.[0];
    if (!file) return;
    void file.text().then(text => {
      const document_ = parseNodeFile(text);
      const install = planNodeFileInstall(document_, { assets: project.assets || [], shaders: project.shaders || [],
        spriteClips: project.spriteClips || [], eventSheets: project.eventSheets || [], eventGroups: project.eventGroups || [] });
      let added = null;
      edit(next => {
        if (install.addAssets.length) next.assets = [...(next.assets || []), ...install.addAssets];
        if (install.addShaders.length) next.shaders = [...(next.shaders || []), ...install.addShaders];
        if (install.addClips.length) next.spriteClips = [...(next.spriteClips || []), ...install.addClips];
        if (install.addSheets.length) next.eventSheets = [...(next.eventSheets || []), ...install.addSheets];
        if (install.addGroups.length) next.eventGroups = [...(next.eventGroups || []), ...install.addGroups];
        const container = layoutContainer(next);
        const at = { x: camera.x, y: camera.y };
        added = applyNodeFile(container, document_, {
          x: Math.round(at.x), y: Math.round(at.y),
          assetRemap: install.assetRemap, shaderRemap: install.shaderRemap,
          clipRemap: install.clipRemap, sheetRemap: install.sheetRemap, groupRemap: install.groupRemap,
          soundNameRemap: install.soundNameRemap,
          knownTypes: knownCommandTypes(project),
          maxEntities: LIMITS.entities, maxEvents: 100000,
        });
      }, `Imported ${document_.name}`);
      if (added?.root) {
        selection = { kind: 'entity', id: added.root };
        render();
      }
      status(`Imported ${file.name} (${added?.ids.length || 0} object${added?.ids.length === 1 ? '' : 's'}${importStripped(added)})`);
    }).catch(error => status(error.message, true));
  });
  picker.click();
}

function objectMenuItems(entity) {
  const instance = sceneInstanceOf(project, entity.id);
  if (instance) {
    const root = project.map.entities.find(item => item.id === instance.rootId);
    return [
      { label: 'Select scene instance', run: () => selectObject(root) },
      ...(project.scenes?.some(scene => scene.id === instance.sceneId)
        ? [{ label: 'Open source scene', run: () => openSceneObject(instance.sceneId) }] : []),
      { label: 'Capture as editable scene', run: guard(() => { selectObject(root); captureSceneFromSelection('object'); }) },
      { label: 'Edit root visual script', run: () => openScript(root.id) },
      { separator: true },
      { label: 'Duplicate scene instance', run: guard(() => duplicateLayoutObject(root.id)) },
      { label: 'Export scene instance as a file\u2026', run: guard(() => exportLayoutObject(root)) },
      { label: 'Ungroup into editable layout objects', run: guard(() => edit(next => { ungroup(next, instance.id); }, 'Scene instance ungrouped')) },
      { separator: true },
      { label: 'Delete scene instance', danger: true, run: guard(() => deleteLayoutObject(root.id)) },
    ];
  }
  const isPlayer = entity.type === 'player';
  return [
    ...groupMenuItems(entity),
    { label: 'Select', run: () => { selection = { kind: 'entity', id: entity.id }; render(); } },
    { label: 'Edit its visual script', run: () => openScript(entity.id) },
    { label: 'Assign sprite or model\u2026', run: guard(() => pickAssetForEntity(entity)) },
    { separator: true },
    { label: 'Duplicate 64 units away', disabled: isPlayer, run: guard(() => duplicateLayoutObject(entity.id)) },
    { label: 'Capture as a scene object', disabled: isPlayer, run: guard(() => {
      selection = { kind: 'entity', id: entity.id };
      render();
      captureSceneFromSelection('object');
    }) },
    { label: 'Export as a file\u2026', disabled: isPlayer, run: guard(() => exportLayoutObject(entity)) },
    { separator: true },
    { label: 'Delete object', danger: !isPlayer, disabled: isPlayer, run: guard(() => deleteLayoutObject(entity.id)) },
  ];
}

function sectorMenuItems(sector) {
  return [
    { label: 'Select', run: () => { selection = { kind: 'sector', id: sector.id }; renderInspector(); mapNeedsDraw = true; } },
    { label: 'Set light level\u2026', run: guard(() => setSectorLight(sector)) },
    { label: 'Capture its objects as a scene', run: guard(() => {
      selection = { kind: 'sector', id: sector.id };
      captureSceneFromSelection('sector');
    }) },
    { label: 'Copy sector id', run: () => copyText(sector.id, sector.id) },
  ];
}

/** Saves a whole scene object as one file, script included or not, at the author's choice. */
async function exportSceneObject(scene) {
  if (!scene?.id) return;
  const events = (scene.events || []).filter(event => event.ownerId).length;
  const answer = await askObjectExport({ name: scene.name, kind: 'Scene', events });
  if (!answer) return;
  try {
    const document = exportNodeFile(scene, scene.id, {
      assets: project.assets || [], shaders: project.shaders || [], includeEvents: answer.includeEvents,
      clips: project.spriteClips || [], eventSheets: project.eventSheets || [], eventGroups: project.eventGroups || [],
    });
    const name = nodeFileName(document.name);
    downloadNodeFile(document, name);
    status(`Exported ${name}${document.warnings.length ? ` (${document.warnings.join('; ')})` : ''}`);
  } catch (error) { status(error.message, true); }
}

/** Right click in the 2D layout: act on whatever is under the pointer. */
function mapCanvasMenu(event) {
  const point = worldPoint(event);
  const hit = hitTest(point);
  const position = snap(point);
  const items = [];
  const brush = hit?.kind?.startsWith('brush') ? (project.map.brushes || []).find(item => item.id === hit.id) : null;
  if (brush) {
    // Right-clicking a brush of the set keeps the set: the menu is where `Merge` and `Subtract`
    // live, and collapsing the selection here threw the other brushes away before the menu opened.
    syncMultiSelection();
    const member = multiSelection.length > 1 &&
      (multiSelection.includes(selectionKey(hit)) || multiSelection.includes(hit.id));
    if (!member) selection = { ...hit, kind: 'brush' };
    items.push(...brushMenuItems(brush), { separator: true });
  } else if (hit?.kind === 'entity') {
    const entity = project.map.entities.find(item => item.id === hit.id);
    if (entity) items.push(...objectMenuItems(entity), { separator: true });
  } else if (hit?.kind === 'sector') {
    const sector = project.map.sectors.find(item => item.id === hit.id);
    if (sector) items.push(...sectorMenuItems(sector), { separator: true });
  } else if (hit) {
    items.push({ label: `Select ${hit.kind} ${hit.id}`, run: () => { selection = { ...hit }; render(); } },
      { label: 'Copy id', run: () => copyText(hit.id, hit.id) }, { separator: true });
  }
  const elevation = placementElevationAt(position.x, position.y);
  items.push(
    { label: 'Brush', submenu: brushCreateMenuItems() },
    { label: 'Create object', submenu: createObjectMenuItems(position, elevation) },
    { label: `Place ${$('entity-type').value} here`, run: guard(() => placeLayoutObject(position, elevation)) },
    { label: 'Import an object file\u2026', run: guard(() => importLayoutObjectFile()) },
    { separator: true },
    { label: 'Align and distribute', submenu: alignMenuItems() },
    { label: 'Group selected objects', run: guard(groupSelection) },
    { label: 'Lock / unlock selected objects', run: guard(toggleLockSelection) },
    { label: 'Duplicate selection', run: guard(duplicateSelectedEntities) },
    { label: 'Fit the map in the view', run: () => { fitMap(); mapNeedsDraw = true; } },
    { separator: true },
    { label: 'Copy coordinates', run: () => copyText(`${position.x}, ${position.y}`, `${position.x}, ${position.y}`) });
  contextMenu(event, items, { label: 'Layout actions' });
}

/**
 * What a right click in the 3D view always offers, whatever the pointer hit.
 *
 * The same list the 2D view appends, and for the same reason: the thing under the pointer decides
 * which actions go *first*, never which actions exist. A level made of brushes used to answer a
 * right click with brush actions alone — no Create object, no Align, no Group, no Duplicate — so
 * every tool a mapper had learned disappeared the moment an imported map was loaded.
 */
function viewActionItems(under) {
  const position = under ? { x: Math.round(under.x), y: Math.round(under.y) } : { x: Math.round(camera.x), y: Math.round(camera.y) };
  const elevation = placementElevationAt(position.x, position.y, under?.floor);
  return [
    { label: 'Brush', submenu: brushCreateMenuItems() },
    { label: 'Create object', submenu: createObjectMenuItems(position, elevation) },
    { label: `Place ${$('entity-type').value} here`, run: guard(() => placeLayoutObject(position, elevation)) },
    { label: 'Import an object file\u2026', run: guard(() => importLayoutObjectFile()) },
    { separator: true },
    { label: 'Align and distribute', submenu: alignMenuItems() },
    { label: 'Group selected objects', run: guard(groupSelection) },
    { label: 'Lock / unlock selected objects', run: guard(toggleLockSelection) },
    { label: 'Duplicate selection', run: guard(duplicateSelectedEntities) },
    { label: 'Frame the room in this view', run: () => { sceneEditor?.fit?.(); } },
    { separator: true },
    { label: 'Copy view coordinates', run: () => copyText(`${position.x}, ${position.y}`, `${position.x}, ${position.y}`) },
  ];
}

/** Right click in the 3D view: what was hit, then everything the view can always do. */
function mapViewMenu(event, picked) {
  const entity = picked?.kind === 'entity' ? project.map.entities.find(item => item.id === picked.id) : null;
  const sector = picked?.kind === 'sector' ? project.map.sectors.find(item => item.id === picked.id) : null;
  const brush = picked?.kind?.startsWith('brush')
    ? (project.map.brushes || []).find(item => item.id === picked.id) : null;
  // Where the pointer is pointing, which is where a placed object should land; the view centre is
  // only the fallback for a click that hit nothing at all.
  const under = sceneEditor?.pointUnderPointer?.() || { x: camera.x, y: camera.y };
  const items = [];
  let label = '3D view actions';
  if (brush) {
    syncMultiSelection();
    if (!(multiSelection.length > 1 &&
      (multiSelection.includes(selectionKey(picked)) || multiSelection.includes(picked.id)))) selection = { ...picked, kind: 'brush' };
    items.push(...brushMenuItems(brush), { separator: true });
    label = `${brush.name} actions`;
  } else if (entity) {
    // Right-clicking one of several selected objects keeps the set, so the menu can group it; only a
    // right-click on something outside the set starts a new selection.
    if (!selectedEntityIds().includes(entity.id)) {
      selection = { kind: 'entity', id: entity.id };
      multiSelection = [entity.id];
      lastPrimarySelection = entity.id;
      render();
    }
    items.push(...objectMenuItems(entity), { separator: true });
    label = `${entity.name} actions`;
  } else if (sector) {
    items.push(...sectorMenuItems(sector), { separator: true });
    label = `${sector.id} actions`;
  }
  items.push(...viewActionItems(under));
  contextMenu(event, items, { label });
}

/**
 * Right-clicking the empty part of a list opens that area's own actions, so a menu is
 * never missing just because the pointer missed a row. Every menu here offers the thing
 * you would otherwise have to hunt for in a toolbar.
 */
function emptyAreaMenus() {
  const menus = [
    [$('scene-tree'), 'Node tree', () => [
      { label: 'Add a node', run: guard(() => { if (activeSceneId) ensureSceneObjectEditor().addNode(); else status('Open a scene object first', true); }) },
      { label: 'Capture the selected layout objects', run: guard(() => { if (activeSceneId) captureIntoSceneObject(activeSceneId); else status('Open a scene object first', true); }) },
      { separator: true },
      { label: 'New scene object', run: guard(() => createSceneObject()) },
      { label: 'Place this scene in the layout', run: guard(() => { if (activeSceneId) placeScene(activeSceneId); }) },
    ]],
    [$('scene-tabs'), 'Scene object tabs', () => [
      { label: 'New scene object', run: guard(() => createSceneObject()) },
      { label: 'Open another scene object\u2026', run: guard(() => ensureSceneObjectEditor().choose()) },
    ]],
    [$('scene-properties'), 'Inspector', () => [
      { label: 'Show every property', run: () => sceneInspectorAction('expand') },
      { label: 'Fold every category', run: () => sceneInspectorAction('collapse') },
      { separator: true },
      { label: 'Clear the property filter', run: () => sceneInspectorAction('clear') },
    ]],
    [$('scene-objects'), 'Scene objects', () => [
      { label: 'New scene object', run: guard(() => createSceneObject()) },
      { label: 'Capture the selected layout objects', run: guard(() => { if (selection) captureSceneFromSelection(selection.kind === 'sector' ? 'sector' : 'object'); else status('Select objects in the layout first', true); }) },
    ]],
    [$('asset-list'), 'Assets', () => [
      { label: 'Show every asset', run: () => { $('asset-filter').value = 'all'; $('asset-search').value = ''; renderAssets(); } },
      { label: 'Show the scene objects', run: () => { $('asset-filter').value = 'scene'; renderAssets(); } },
      { separator: true },
      { label: 'Import a game or an archive\u2026', run: guard(() => showWadImport()) },
      { label: 'New scene object', run: guard(() => createSceneObject()) },
    ]],
    [$('event-list'), 'Event sheet', () => [
      { label: 'Add an event', run: guard(() => addScriptEvent()) },
      { label: 'Open the sheet properties', run: () => { $('sheet-properties').scrollIntoView({ block: 'nearest' }); } },
      { separator: true },
      { label: 'Collapse every rule', run: () => { for (const event of project.events) collapsedEvents.add(event.id); renderEvents(); } },
    ]],
    [$('entities'), 'Objects', () => [
      ...groupMenuItems(project.map.entities.find(entity => entity.id === selection?.id)),
      { label: 'Place the chosen object type at the view centre', run: guard(() => placeLayoutObject({ x: Math.round(camera.x), y: Math.round(camera.y) })) },
      { label: 'New object script sheet', run: guard(() => attachObjectScriptSheet()) },
      { separator: true },
      { label: 'Fit the map in the view', run: () => { fitMap(); mapNeedsDraw = true; } },
    ]],
    [$('sector-list'), 'Sectors', () => [
      { label: 'Fit the map in the view', run: () => { fitMap(); mapNeedsDraw = true; } },
      { label: 'Open the layout', run: () => showTab('map') },
    ]],
    [$('project-objects'), 'Project objects', () => [
      { label: 'New object script sheet', run: guard(() => attachObjectScriptSheet()) },
    ]],
    [$('object-scripts'), 'Object scripts', () => [
      { label: 'New object script sheet', run: guard(() => attachObjectScriptSheet()) },
    ]],
  ];
  for (const [element, label, items] of menus) {
    if (!element) continue;
    element.addEventListener('contextmenu', event => {
      // A row's own menu wins; this only answers the empty space around the rows.
      if (event.defaultPrevented) return;
      const row = event.target.closest('[data-object-id], [data-scene-id], [data-event-id], .node-row, button');
      if (row && element.contains(row)) return;
      event.preventDefault();
      contextMenu(event, items(), { label: `${label} actions` });
    });
  }
}

/** The scene object editor's own toolbar actions, reachable from the inspector menu. */
function sceneInspectorAction(action) {
  const button = $('scene-inspector-menu');
  if (!button) return;
  button.click();
  const menu = $('scene-menu');
  const wanted = action === 'expand' ? 0 : action === 'collapse' ? 1 : 3;
  menu?.querySelectorAll('button')[wanted]?.click();
}

/**
 * Right click anywhere in the Project tree does something.
 *
 * A row used to have a menu only if its list had been wired up, so a layout row or a timeline row
 * answered with nothing — the tree looked broken where it was only unhandled. Each row kind now
 * offers what it can actually do; rows with a richer menu of their own (objects, scene objects) are
 * left to it, and the empty space keeps the section actions.
 */
function projectTreeMenu(event) {
  if (event.defaultPrevented) return;
  const row = event.target.closest('.level-link, .timesheet-row');
  if (!row) return;
  event.preventDefault();
  if (row.dataset.timesheetId) {
    const sheet = (project.timesheets || []).find(item => item.id === row.dataset.timesheetId);
    if (!sheet) return;
    contextMenu(event, [
      { label: 'Open timeline', run: () => openTimesheet(sheet.id) },
      { label: 'Rename\u2026', run: () => renameTimesheetInline(row, sheet) },
      { separator: true },
      { label: `Cue count: ${sheet.cues.length}`, disabled: true },
      { separator: true },
      { label: 'Delete timeline', danger: true, run: guard(() => timesheetPanel.remove(sheet.id)) },
    ], { label: `${sheet.name} actions` });
    return;
  }
  if (row.dataset.levelId) {
    const level = (project.game?.levels || []).find(item => item.id === row.dataset.levelId);
    if (!level) return;
    contextMenu(event, [
      { label: `Edit ${level.id}`, run: () => switchLevel(level.id), disabled: level.id === project.game.active },
      { label: 'Rename\u2026', run: () => renameLayoutInline(row, level) },
      { separator: true },
      { label: 'Copy layout id', run: () => copyText(level.id, level.id) },
    ], { label: `${level.id} actions` });
    return;
  }
}

function installContextMenus() {
  window.addEventListener('contextmenu', dismissUnhandledContextMenu);
  $('asset-list').addEventListener('contextmenu', event => {
    const tile = event.target.closest('.asset-tile');
    if (!tile) return;
    event.preventDefault();
    assetTileMenu(tile, event);
  });
  for (const id of ['entities', 'project-objects']) {
    $(id).addEventListener('contextmenu', event => {
      const tile = event.target.closest('[data-object-id]');
      if (!tile) return;
      event.preventDefault();
      objectTileMenu(tile.dataset.objectId, event);
    });
  }
  $('event-list').addEventListener('contextmenu', event => {
    const card = event.target.closest('.event-card');
    if (!card) return;
    event.preventDefault();
    eventCardMenu(card.dataset.eventId, event);
  });
  $('sector-list').addEventListener('contextmenu', event => {
    const button = event.target.closest('button');
    if (!button) return;
    event.preventDefault();
    const sector = project.map.sectors.find(item => button.textContent.startsWith(`${item.id} /`));
    if (!sector) return;
    contextMenu(event, [
      { label: `Select ${sector.id}`, run: () => {
        selection = { kind: 'sector', id: sector.id }; renderInspector(); mapNeedsDraw = true;
      } },
      { label: 'Set light level\u2026', run: guard(() => setSectorLight(sector)) },
      { label: 'Capture its objects as a scene', run: guard(() => {
        selection = { kind: 'sector', id: sector.id };
        captureSceneFromSelection('sector');
      }) },
      { separator: true },
      { label: 'Copy sector id', run: () => copyText(sector.id, sector.id) },
    ], { label: `${sector.id} actions` });
  });
  emptyAreaMenus();
  document.querySelector('.project-tree')?.addEventListener('contextmenu', projectTreeMenu);
  $('scene-objects').addEventListener('contextmenu', event => {
    const row = event.target.closest('.scene-object-row');
    if (!row?.dataset.sceneId) return;
    event.preventDefault();
    const scene = (project.scenes || []).find(item => item.id === row.dataset.sceneId);
    if (!scene) return;
    contextMenu(event, [
      { label: 'Open in the scene object editor', run: () => openSceneObject(scene.id) },
      { label: 'Place at the view', run: guard(() => placeScene(scene.id)) },
      { label: 'Rename\u2026', run: guard(() => renameSceneObject(scene.id)) },
      { label: 'Capture the selected layout objects', run: guard(() => captureIntoSceneObject(scene.id)) },
      { label: 'Export as a file\u2026', run: guard(() => exportSceneObject(scene)) },
      { separator: true },
      { label: 'Delete scene object', danger: true, run: guard(async () => {
        if (!await askConfirm(`Delete the scene object "${scene.name}"? Objects already placed from it are kept.`)) return;
        edit(next => { next.scenes = (next.scenes || []).filter(item => item.id !== scene.id); }, `Scene ${scene.name} deleted`);
        openSceneIds = openSceneIds.filter(candidate => candidate !== scene.id);
        if (activeSceneId === scene.id) { activeSceneId = openSceneIds.at(-1) || null; if (activeSceneId) sceneObjectEditor?.open(activeSceneId); }
        renderSceneObjects();
        renderSceneObjectTabs();
      }) },
    ], { label: `${scene.name} actions` });
  });
}

function dismissUnhandledContextMenu(event) {
  if (event.defaultPrevented || event.target?.closest?.('input, textarea, [contenteditable]')) return;
  // Empty editor surfaces must not open the host webview's native menu.
  event.preventDefault();
  closeContextMenu();
}

installContextMenus();
/**
 * Whether the edits open in this window also exist somewhere durable.
 *
 * The desktop shell asks this before it offers to close without saving: a campaign too large
 * for browser storage is deliberately not copied into a draft, and a dialog that promised a
 * draft kept it would be lying about work about to be lost.
 */
/**
 * The running game's state, for checking a report about something on screen.
 *
 * A playtest report that says "the tint does not work" needs the numbers, not another guess:
 * `opendlePreviewState().playerStats.invulnerable = 30` or
 * `opendlePreviewState().feedback.damageCount = 40` puts the effect on screen at once.
 */
window.opendlePreviewState = () => runtime;
window.opendleUnsavedEditsAreBackedUp = () => {
  if (!project) return true;
  if (draftTooLarge()) return false;
  try { return Boolean(localStorage.getItem('opendle-draft')); } catch { return false; }
};
/**
 * Saves the document because the window is closing, and answers whether that worked.
 *
 * The answer has a deadline: a save that never settles — a server that stopped answering, a body
 * the service refuses — must not leave the window waiting on it. `false` is what makes the shell
 * offer the honest "close without saving", and the shell has its own, longer deadline in case this
 * function itself cannot answer.
 */
/** How long the editor waits for its own close-save before telling the shell it did not finish. */
const CLOSE_SAVE_DEADLINE_MS = 20000;
window.opendleSaveBeforeClose = async () => {
  if (!project) return true;
  const shell = $('editor-shell'), wasInert = shell.inert;
  document.activeElement?.blur();
  shell.inert = true;
  let deadline = 0;
  try {
    const saved = await Promise.race([
      savePendingProject().then(() => (dirty ? false : true)),
      new Promise(done => { deadline = setTimeout(() => done(false), CLOSE_SAVE_DEADLINE_MS); }),
    ]);
    return saved === true;
  } finally { clearTimeout(deadline); shell.inert = wasInert; }
};
window.addEventListener('beforeunload', event => {
  // The desktop shell sets this when the person chose to close without saving: the shell has
  // already said what closing costs, so asking the same question again from here is noise.
  if (window.opendleCloseWithoutSaving) return;
  if (dirty || projectOperationBusy) { projectAutosave.schedule(); event.preventDefault(); event.returnValue = ''; }
});
document.addEventListener('visibilitychange', () => { if (document.hidden) projectAutosave.schedule(); });

/**
 * A change that arrived from another window.
 *
 * It takes the path a local edit takes once it lands — the project is replaced, the version bumps
 * and everything redraws — so no panel has to know where a change came from. History is left
 * alone: undo undoes the edits this window made.
 */
function applyRemoteProject(next) {
  if (!next) return;
  project = next;
  dirty = true;
  editVersion++;
  render();
  refreshTerrainPanel();
  // Work done in another window is work: it belongs in the local project folder like any edit.
  projectAutosave.schedule();
}

/**
 * Right-click a tab, or the body of a panel, to move that editor into a window of its own.
 *
 * It is the editor's ordinary context menu, offered only when nothing inside the panel claimed
 * the right click first: tiles, rows, trees and lists all have their own.
 */
function installWindowMenus() {
  const items = panel => {
    const detached = studioWindows.detachedPanels().has(panel);
    return [
      { label: 'Open', run: () => showTab(panel) },
      detached
        ? { label: 'Bring back to this window', run: () => { studioWindows.dock(panel); showTab(panel); } }
        : { label: 'Open in a new window', run: () => studioWindows.openPanel(panel) },
    ];
  };
  document.addEventListener('contextmenu', event => {
    if (event.defaultPrevented || !studioWindows?.isMain) return;
    const tab = event.target.closest?.('.document-tabs [data-tab]');
    const section = event.target.closest?.('.panel');
    const panel = tab ? tab.dataset.tab : section ? section.id.replace(/-panel$/, '') : null;
    if (!panel) return;
    event.preventDefault();
    contextMenu(event, items(panel));
  });
  // A drag inside this window is announced to the others; a drop there reads it back, because a
  // data transfer does not cross windows by itself.
  document.addEventListener('dragstart', event => {
    const value = event.dataTransfer?.getData('text/plain');
    if (value) studioWindows.drag.announce(value);
  });
  studioWindows.onPeers(() => {
    const detached = studioWindows.detachedPanels();
    for (const button of document.querySelectorAll('.document-tabs [data-tab]')) {
      const away = detached.has(button.dataset.tab);
      button.classList.toggle('in-other-window', away);
      if (away) button.title = `${button.textContent} is open in another window — click to bring it back`;
      else button.removeAttribute('title');
    }
  });
}

/**
 * Reads the shader library the engine ships.
 *
 * `shaders/<name>/` holds the shaders that go on surfaces and `shaders/on_screen/<name>/` the ones
 * that are drawn over the finished frame. It is fetched before the project is opened, because a
 * project that carries a water body or a plastic curtain is refreshed from it while loading.
 */
async function loadShaderLibrary() {
  try {
    // Through `api()`, like every other service call: the local service wants the session's bearer
    // token, which is why this runs after the session is read.
    const payload = await api('/api/shaders');
    setShaderLibrary(payload.shaders || []);
    const problems = payload.problems || [];
    if (problems.length) {
      status(`${problems.length} shader folder${problems.length === 1 ? '' : 's'} could not be read: ${problems[0].folder} — ${problems[0].error}`, true);
    }
  } catch (error) {
    // A library that failed to load leaves the editor able to open a project but not to create a
    // new water body or curtain, which is the honest state; say so once rather than fail to start.
    status(`The shader library could not be read (${error.message}); surface shaders from it are unavailable.`, true);
  }
}

async function start() {
  const accepted = await requireLicenseAgreement({
    dialog: $('license-dialog'), text: $('license-text'), accept: $('license-accept'),
    decline: $('license-decline'), message: $('license-message'),
  });
  if (!accepted) {
    $('license-accept').hidden = true; $('license-decline').hidden = true;
    $('license-message').textContent = 'License declined. The editor is closed. You can close this tab or reload to review the license again.';
    window.close();
    return;
  }
  // One document, several windows: this page is the hub unless the URL asked for a detached
  // panel, in which case the main window sends the document and takes back what this one edits.
  studioWindows = createStudioWindows({
    getProject: () => project,
    applyProject: applyRemoteProject,
    status: (text, isError) => status(text, isError),
  });
  globalThis.__opendleWindows = studioWindows;
  studioWindows.connect();
  installWindowMenus();
  const response = await fetch('/api/session');
  if (!response.ok) throw new Error(`Local session failed (HTTP ${response.status})`);
  const session = await response.json(); token = session.token;
  // The shader library is read before the project is opened, because a project that carries a water
  // body or a curtain is refreshed from it while loading.
  await loadShaderLibrary();
  if (automationMode) {
    // A blank document keeps a test run small: the stored campaign is ~100 MB of artwork and a
    // scenario only needs geometry. Nothing is saved, so the library is untouched.
    replace(installEngineScripts(createProject(), { organizeStarter: true }), 'Automation project');
  } else if (studioWindows.isMain) {
    await reloadProject(true);
    await refreshProjects();
  } else {
    // A detached window is a view of the hub's document, unsaved edits included. It shows its own
    // chrome at once — a window that waits with nothing on it looks broken — and if the hub does
    // not answer, the saved document is loaded so the panel still works on its own.
    studioWindows.applyChrome();
    status(`Waiting for the main window…`);
    try { await studioWindows.whenReady(4000); status(`${studioWindows.label()} is sharing the main window's document`); }
    catch { await reloadProject(true); status('The main window did not answer; showing the last saved project. Save from the main window to keep them in step.', true); }
  }
  // The version is part of every playtest log header, so read it before any play.
  await loadEngineVersion().catch(() => {});
  $('editor-shell').hidden = false; $('editor-shell').inert = false;
  studioWindows.applyChrome();
  if (studioWindows.view.kind === 'dialog') {
    if (studioWindows.dialog === 'script-editor' && studioWindows.arguments?.key) {
      scriptsPanel.edit(studioWindows.arguments.key);
    } else {
      status('This window does not know which editor to open. Close it and detach again.', true);
    }
  }
  fitMap();
}
/**
 * The automation surface, installed only for `?automation=1`.
 *
 * Everything here delegates to the editor's own functions, so a scenario exercises the same paths
 * a person does — and the answers are numbers, not page dumps.
 */
/** Import `.map` text as the file picker would, for automation and scenario tests. */
async function automationImportMap(text, { name = 'automation.map', mode = 'layout' } = {}) {
  await importMapFile({ name, text: async () => text }, mode);
  return {
    layouts: (project.game?.levels || []).map(level => level.id),
    active: project.game?.active || null,
    counts: { brushes: (project.map.brushes || []).length, walls: project.map.walls.length,
      entities: project.map.entities.length },
  };
}
/** The project's layouts, including each dormant level's size. */
function automationLayouts() {
  return (project.game?.levels || []).map(level => ({
    id: level.id, name: level.name, active: level.id === project.game.active,
    brushes: (level.data?.map?.brushes || []).length,
    entities: (level.data?.map?.entities || []).length,
  }));
}
function installAutomation() {
  if (!automationMode) return;
  const toWorld = point => projectWorld(point);
  installAutomationHooks({
    getProject: () => project,
    getSelection: () => {
      // The set matters to a scenario: "two brushes selected" is what `Merge` needs, and the
      // primary alone cannot say it.
      syncMultiSelection();
      return selection ? { ...selection, count: multiSelection.length, ids: [...multiSelection] } : null;
    },
    getErrorLog: () => automationErrors,
    getLastDrag: () => automationLastDrag,
    getProjection: () => mapProjection,
    getBrushMode: () => brushMode,
    getViewState: () => ({ view: sceneMode, zoom: camera.zoom, sceneReady: Boolean(sceneEditor),
      sceneSuspended: Boolean(sceneEditor?.suspended()), modelsLoading: sceneEditor?.modelsLoading() || 0 }),
    /** What the 3D view is drawing: an empty scene and a lost camera look the same on screen. */
    getSceneStats: () => sceneEditor?.stats?.() || null,
    getModelMaterials: () => sceneEditor?.modelMaterials?.() || null,
    /** Whether a playtest is running, and the same pixel read from *its* canvas rather than the editor's. */
    getPlayInfo: () => {
      if (!previewRenderer) return { playing: false };
      const editor = sceneEditor?.resources(), play = previewRenderer.resources();
      const same = (left, right) => [...left].filter(([key, value]) => right?.get(key) === value).length;
      return { playing: true, lighting: previewRenderer.lightingReport?.() || null,
        perf: previewRenderer.perf?.() || null,
        sharing: { renderer: editor?.renderer === play.renderer,
          models: same(play.models, editor?.models), modelTotal: play.models.size,
          images: same(play.images, editor?.images), imageTotal: play.images.size,
          surfaces: [...play.surfaces].filter(geometry => editor?.surfaces.has(geometry)).length,
          surfaceTotal: play.surfaces.size } };
    },
    playProbe: (x = .5, y = .5) => (previewRenderer ? previewRenderer.probePixel(x, y) : null),
    spritePositions: () => sceneEditor?.spritePositions?.() || previewRenderer?.spritePositions?.() || null,
    brushPositions: () => sceneEditor?.brushPositions?.() || previewRenderer?.brushPositions?.() || null,
    playStats: () => (previewRenderer?.spriteReport ? { sprites: previewRenderer.spriteReport() } : null),
    playSpritePositions: () => previewRenderer?.spritePositions?.() || null,
    playBrushPositions: () => previewRenderer?.brushPositions?.() || null,
    getView: () => sceneMode,
    setView: mode => setSceneMode(mode),
    focus: (point, options) => sceneEditor?.focus?.(point, options) || false,
    getBrushes: () => (project?.map.brushes || []).map(brush => {
      let faceList = [];
      try {
        faceList = brushGeometry(brush).faces.filter(face => face.points.length >= 3).map(face => ({
          index: face.index,
          normal: face.plane.normal.map(value => Math.round(value * 1000) / 1000),
          // An imported Quake 3 face keeps the texture basis from the file.
          basis: Boolean(brush.faces?.[face.index]?.uvBasis),
          centroid: face.points.reduce((sum, point) => [
            sum[0] + point[0] / face.points.length,
            sum[1] + point[1] / face.points.length,
            sum[2] + point[2] / face.points.length], [0, 0, 0]),
        }));
      } catch { faceList = []; }
      return {
        id: brush.id, name: brush.name, faces: facesOf(brush).length,
        // How many faces keep an imported texture basis (`uvBasis`).
        bases: facesOf(brush).filter(face => face?.uvBasis).length,
        locked: Boolean(brush.locked), bounds: brushBounds(brush), faceList,
        // A passthrough brush: still drawn, but nothing collides with it or is hidden by it.
        passable: Boolean(brush.passable),
        // Not drawn in play, and still solid — the opposite of passable, and the pair a scenario
        // needs to tell "gone" from "invisible".
        visible: brush.visible !== false,
        // A water body, with the settings the game will read, so a test can drive the switch and
        // see the volume it made rather than only the button it pressed.
        kind: brush.kind || 'solid',
        water: frameWater(brush),
        shaderId: brush.shaderId || '',
      };
    }),
    isReady: () => Boolean(project && !$('editor-shell').hidden),
    newDocument: () => {
      replace(installEngineScripts(createProject(), { organizeStarter: true }), 'Automation project');
      return true;
    },
    setProject: value => { replace(value, 'Automation project'); return true; },
    /** Import `.map` text the way the file picker does; the picker itself cannot be scripted. */
    importMap: (text, options) => automationImportMap(text, options),
    getLayouts: () => automationLayouts(),
    layouts: () => (project.game?.levels || []).map(level => ({
      id: level.id, name: level.name, active: level.id === project.game.active,
      brushes: (level.data?.map?.brushes || []).length,
      entities: (level.data?.map?.entities || []).length,
    })),
    getTextures: () => {
      const assets = (project?.assets || []).filter(asset => asset.kind === 'texture');
      const ids = new Set(assets.map(asset => asset.id));
      let faces = 0, bound = 0;
      for (const brush of project?.map.brushes || []) {
        for (const face of facesOf(brush)) { faces++; if (face?.texture && ids.has(face.texture)) bound++; }
      }
      return { assets: assets.length, faces, bound, names: assets.map(asset => asset.name).slice(0, 40) };
    },
    setTool: name => {
      $('tool').value = name;
      $('tool').dispatchEvent(new Event('change'));
    },
    setBrushMode: mode => setBrushMode(mode),
    setProjection: mode => {
      $('map-projection').value = mode;
      $('map-projection').dispatchEvent(new Event('change'));
    },
    /** World point to CSS pixels for the view that is on screen. */
    worldToScreen: (x, y, z = 0) => {
      if (sceneMode === '3d') return sceneEditor?.worldToScreen?.(x, y, z) || null;
      const rect = canvas.getBoundingClientRect();
      const point = toWorld([x, y, z]);
      return {
        x: rect.left + rect.width / 2 + (point.x - camera.x) * camera.zoom,
        y: rect.top + rect.height / 2 + (point.y - camera.y) * camera.zoom,
        view: mapProjection,
      };
    },
    screenToWorld: (x, y) => {
      if (sceneMode === '3d') return sceneEditor?.pointUnderPointer?.() || null;
      const rect = canvas.getBoundingClientRect();
      const u = (x - rect.left - rect.width / 2) / camera.zoom + camera.x;
      const v = (y - rect.top - rect.height / 2) / camera.zoom + camera.y;
      return { u, v, ...(mapProjection === 'xz' ? { x: u, z: v } : mapProjection === 'yz' ? { y: u, z: v } : { x: u, y: v }) };
    },
  });
}
installAutomation();

start().catch(error => {
  if ($('license-dialog').open) $('license-message').textContent = `Cannot open editor: ${error.message}. Check browser storage and the local service, then reload.`;
  status(`Cannot start editor: ${error.message}. Check the local service and reload.`, true);
  document.querySelectorAll('button,input,select,textarea').forEach(element => { element.disabled = true; });
});
