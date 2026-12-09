import { entityColors } from './render.js';
import { noseAngle } from '/shared/entity-visuals.js';
import { askText } from './text-prompt.js';
import { askConfirm } from './confirm-action.js';
import {
  sceneChildren, sceneDepths, sceneSubtree, sceneDescendants, sceneBounds, sceneOrigin,
  addSceneObject, removeSceneObjects, duplicateSceneObject, reparentSceneObject, placeSceneObject, moveSceneObject,
  renameSceneObject, MAX_SCENE_ENTITIES,
  sceneArtwork, sceneAssetUse, setSceneObjectAsset, addSceneObjectFromAsset, addSceneObjectFromEntity, nestScene, sceneEntityId,
} from '/shared/scenes.js';
import { ENTITY_TYPES, standInFor } from '/shared/project.js';
import { assetField, openAssetPicker, MODEL_KINDS, PICTURE_KINDS } from './asset-picker.js';
import { consumeDragPayload } from './windows.js';
import { contextMenu } from './context-menu.js';
import { JOINT_TYPES, JOINT_LABELS, AXIS_JOINTS, newJoint, jointAnchorBetween, jointsOf } from '/shared/joints.js';
import { PANEL_LIMITS, curtainStrips, newPanel, panelPhysics } from '/shared/panel.js';
import { curtainShaderId } from '/shared/shaders.js';
import { NODE_FILE_EXTENSION, exportNodeFile, nodeFileName, parseNodeFile } from '/shared/node-file.js';
import { createScene3dView } from './scene-3d-view.js';
import { nodeIcon } from './node-icons.js';
import { askObjectExport, downloadNodeFile } from './export-object.js';
import { askDeleteObject } from './delete-object.js';
import { entityReferences, stripEntityReferences, rewriteEntityReferences, referenceLabel } from '/shared/references.js';
import { SCENE_NODE_TYPES, COLLISION_NODE_TYPE, createSceneNode, addCollisionNode, collisionParent, collisionPhysics, resizeCollisionNode, sceneNodeLabel, sceneNodeDimensions, sceneNodeSupportsTilt, transformSceneNodes } from '/shared/scene-nodes.js';
import { COLLISION_MODES, COLLISION_MODE_LABELS } from '/shared/model-collision.js';
import { rotationDetent } from '/shared/gizmo-math.js';

// A scene object editor laid out like Godot's scene dock and inspector: the node tree
// on the left with the node toolbar above it, the view in the middle, and the inspector
// on the right with folded property categories. The scene is the node tree root, so the
// tree always starts on the scene itself, exactly as a Godot scene does.

/** Icons are text glyphs, one per object type, so the tree needs no image assets. */
const TYPE_LABELS = { scene: 'Scene', enemy: 'Enemy', pickup: 'Pickup', light: 'Light', decoration: 'Decoration', ramp: 'Ramp', zone: 'Zone', camera: 'Camera' };
const GRID = 32;
/** The colour of a generated collision mesh, so it never reads as artwork. */
const COLLISION_COLOR = '#f2a65a';
/** Godot's inspector groups; a row is only shown when the object has that data. */
const CATEGORIES = ['Transform', 'Node', 'Visual', 'Mesh', 'Sprite plane', 'Sound', 'Projector', 'Terminal', 'Panel', 'Model', 'Collision', 'Physics', 'Joints', 'Light', 'Camera', 'Interaction area', 'Script'];

export function createSceneObjectEditor({ callbacks }) {
  const state = {
    sceneId: null,
    selection: null,
    selectedIds: new Set(),
    filter: '',
    propertyFilter: '',
    collapsed: new Set(),
    zoom: 1,
    panX: 0,
    panY: 0,
    grid: true,
    snap: true,
    tool: 'move',
    view3d: false,
    // Two 3D cameras, both offered in the toolbar. `fly` is the default because it is how
    // the layout's 3D view moves: right-drag looks around, WASD walks, Q/E change height.
    // `orbit` is the original camera that stays outside the scene and circles its origin.
    camera: 'fly',
    fly: { x: 0, y: -300, z: 260, yaw: 0, pitch: -0.35, speed: 320 },
    orbitYaw: -0.7,
    orbitPitch: 0.55,
    orbitDistance: 420,
    keys: new Set(),
    drag: null,
    treeDrag: null,
    // Dragging an asset, a scene or a layout object onto the view or the tree.
    drop: null,
  };
  /** Whichever canvas is on screen: the 2D blueprint or the 3D viewport. */
  const activeCanvas = () => (state.view3d ? dom.canvas3d : dom.canvas) || dom.canvas;
  const dom = {};
  // Created on the first visit to the 3D tab: the renderer costs a GPU context and a
  // shader warm-up, so the 2D view never pays for it.
  let view3d = null, view3dPending = null;
  let previewScene = null;
  const scene = () => previewScene || callbacks.scenes().find(item => item.id === state.sceneId) || null;
  const selectedObject = () => {
    const current = scene();
    return current && state.selection && state.selection !== current.id
      ? current.entities.find(entity => entity.id === state.selection) || null : null;
  };

  /* ---------------------------------------------------------------- helpers */

  // Godot draws a pictogram per node type and leaves the type name to the tooltip.
  const glyph = nodeIcon;

  function el(tag, text, className) {
    const element = document.createElement(tag);
    if (text !== undefined && text !== null) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function iconButton(label, title, onClick) {
    const element = el('button', label);
    element.title = title;
    element.setAttribute('aria-label', title);
    element.addEventListener('click', event => { event.preventDefault(); onClick(); });
    return element;
  }

  /** Every edit goes through the app so it is undoable and validated. */
  function editScene(fn, message) {
    const id = state.sceneId;
    if (!id) return;
    callbacks.editScene(id, fn, message);
  }

  /**
   * Selects a node.
   *
   * `rebuildTree: false` is what a pointer-down in the tree asks for: the rows are rebuilt from
   * scratch on every render, so replacing them under a pressed button cancels the drag the press
   * was starting — a node could only be dragged if it had already been selected first. Selecting
   * in place keeps the highlight instant and the drag alive, and the rest of the editor (inspector,
   * 3D view, canvas) still follows.
   */
  function select(id, { rebuildTree = true, additive = false, keepSet = false } = {}) {
    if (state.drag?.kind === 'transform') cancelTransform();
    if (additive && id && id !== state.sceneId) {
      if (state.selectedIds.has(id)) state.selectedIds.delete(id); else state.selectedIds.add(id);
      state.selection = state.selectedIds.has(id) ? id : [...state.selectedIds].at(-1) || state.sceneId;
    } else {
      state.selection = id;
      if (!keepSet || !state.selectedIds.has(id)) state.selectedIds = new Set(id && id !== state.sceneId ? [id] : []);
    }
    if (state.selection && state.selection !== state.sceneId) revealInTree(state.selection);
    if (rebuildTree) renderTree();
    else markSelectedRows();
    renderInspector();
    syncNodeFileButtons();
    view3d?.select(state.selection, [...state.selectedIds]);
    draw();
  }
  function setNodeSelection(ids, primary = null) {
    const current = scene();
    state.selectedIds = new Set(ids);
    state.selection = primary && state.selectedIds.has(primary) ? primary : ids[0] || current?.id || null;
    renderTree();
    renderInspector();
    syncNodeFileButtons();
    view3d?.select(state.selection, [...state.selectedIds]);
    draw();
  }
  function selectNodeSet(invert = false) {
    const current = scene();
    if (!current) return;
    const all = current.entities.map(entity => entity.id);
    const selected = state.selectedIds;
    const ids = invert ? all.filter(id => !selected.has(id))
      : all.every(id => selected.has(id)) ? [] : all;
    setNodeSelection(ids, state.selection);
  }

  /** The selection classes of the rows already on screen, without replacing them. */
  function markSelectedRows() {
    for (const row of dom.tree?.querySelectorAll('.node-row') || []) {
      const on = row.dataset.nodeId === state.selection || state.selectedIds.has(row.dataset.nodeId);
      row.classList.toggle('selected', on);
      row.setAttribute('aria-selected', String(on));
    }
  }

  /** Saving a `.node` file needs a node; importing only needs an open scene. */
  function syncNodeFileButtons() {
    const current = scene();
    const hasNode = Boolean(current && state.selection && state.selectedIds.size <= 1);
    if (dom.saveNode) { dom.saveNode.disabled = !hasNode; dom.saveNode.title = hasNode
      ? state.selection === current.id
        ? 'Save the whole scene, wrapped in one group, as a .node file you can import elsewhere'
        : 'Save the selected node, and the group under it, as a .node file you can import into another scene'
      : 'Select a node to save it as a .node file'; }
    if (dom.importNode) dom.importNode.disabled = !current;
  }

  function revealInTree(id) {
    const current = scene();
    if (!current) return;
    let parent = current.entities.find(entity => entity.id === id)?.parentId;
    for (let depth = 0; parent && depth < 24; depth++) {
      state.collapsed.delete(parent);
      parent = current.entities.find(entity => entity.id === parent)?.parentId;
    }
  }

  /* ------------------------------------------------------------------- tabs */

  function renderTabs() {
    if (!dom.tabs) return;
    dom.tabs.replaceChildren();
    const open = callbacks.openScenes();
    for (const id of open) {
      const item = callbacks.scenes().find(candidate => candidate.id === id);
      if (!item) continue;
      const tab = el('button', null, 'scene-tab');
      tab.classList.toggle('active', id === state.sceneId);
      tab.append(el('span', null, 'scene-tab-icon'), el('span', item.name, 'scene-tab-name'));
      const close = el('span', null, 'scene-tab-close');
      close.textContent = '\u00d7';
      close.title = 'Close this scene';
      close.addEventListener('click', event => { event.stopPropagation(); callbacks.closeScene(id); });
      tab.append(close);
      tab.addEventListener('click', () => callbacks.openScene(id));
      tab.addEventListener('contextmenu', menuEvent => {
        menuEvent.preventDefault();
        contextMenu(menuEvent, [
          { label: 'Open', run: () => callbacks.openScene(id) },
          { label: 'Close', run: () => callbacks.closeScene(id) },
          { label: 'Close other scene objects', disabled: open.length < 2, run: () => {
            for (const other of open) if (other !== id) callbacks.closeScene(other);
          } },
          { separator: true },
          { label: 'Place in layout', run: () => callbacks.placeScene(id) },
          { label: 'Delete scene', danger: true, run: () => callbacks.deleteScene(id) },
        ], { label: `${item.name} tab` });
      });
      dom.tabs.append(tab);
    }
    const add = el('button', '+', 'scene-tab-add');
    add.title = 'Open another scene object';
    add.addEventListener('click', () => callbacks.chooseScene());
    dom.tabs.append(add);
  }

  /* ------------------------------------------------------------------- tree */

  function matchesFilter(entity) {
    if (!state.filter) return true;
    const needle = state.filter.toLowerCase();
    return entity.name.toLowerCase().includes(needle) || TYPE_LABELS[entity.type]?.toLowerCase().includes(needle)
      || entity.id.toLowerCase().includes(needle);
  }

  /** Keeps a node visible when any of its children matches the filter (Godot does too). */
  function branchMatches(entity, children) {
    if (matchesFilter(entity)) return true;
    return (children.get(entity.id) || []).some(child => branchMatches(child, children));
  }

  function renderTree() {
    if (!dom.tree) return;
    dom.tree.replaceChildren();
    const current = scene();
    if (!current) {
      dom.tree.append(el('p', 'No scene object is open.', 'muted scene-empty'));
      return;
    }
    const children = sceneChildren(current), depths = sceneDepths(current);
    const root = el('div', null, 'node-row node-row-root');
    root.dataset.nodeId = current.id;
    root.setAttribute('role', 'treeitem');
    root.setAttribute('aria-level', '1');
    root.setAttribute('aria-selected', String(state.selection === current.id));
    root.classList.toggle('selected', state.selection === current.id);
    root.tabIndex = 0;
    root.append(el('span', null, 'node-twisty node-twisty-empty'), glyph('scene'));
    root.append(el('span', current.name, 'node-name'));
    root.title = `${current.name} — Scene`;
    const count = current.entities.length;
    root.append(el('span', `${count} node${count === 1 ? '' : 's'}`, 'node-badge'));
    root.addEventListener('mousedown', event => {
      if (event.button !== 0) return;
      event.stopPropagation();
      select(current.id, { rebuildTree: false });
    });
    root.addEventListener('dblclick', () => beginRename(current.id, root));
    root.addEventListener('contextmenu', menuEvent => {
      menuEvent.preventDefault();
      select(current.id);
      contextMenu(menuEvent, [
        { label: 'Add node', run: () => addNode(null) },
        { label: 'Add a plastic strip curtain', run: () => addCurtain() },
        { label: 'Import a .node file\u2026', run: () => importNodeFile() },
        { label: 'Expand all', run: () => runTool('expand') },
        { label: 'Collapse all', run: () => runTool('collapse') },
        { separator: true },
        { label: 'Place in layout', run: () => callbacks.placeScene(current.id) },
        { label: 'Capture selected layout objects', run: () => callbacks.captureInto(current.id) },
        { separator: true },
        { label: 'Delete scene', danger: true, run: () => callbacks.deleteScene(current.id) },
      ], { label: `${current.name} actions` });
    });
    makeTreeDropTarget(root, null);
    dom.tree.append(root);

    const rows = [];
    const walk = (parent, depth) => {
      for (const entity of children.get(parent) || []) {
        const childRows = children.get(entity.id) || [];
        const visible = !state.filter || branchMatches(entity, children) || matchesFilter(entity);
        if (!visible) continue;
        const collapsed = state.collapsed.has(entity.id);
        const row = el('div', null, 'node-row');
        row.dataset.nodeId = entity.id;
        row.dataset.depth = String(depth);
        row.setAttribute('role', 'treeitem');
        row.setAttribute('aria-level', String(depth + 2));
        row.setAttribute('aria-selected', String(state.selectedIds.has(entity.id)));
        row.setAttribute('aria-expanded', String(!collapsed));
        row.classList.toggle('selected', state.selectedIds.has(entity.id));
        row.classList.toggle('dimmed', Boolean(state.filter) && !matchesFilter(entity));
        row.classList.add(`node-depth-${Math.min(depth, 8)}`);
        row.tabIndex = -1;

        const twisty = el('span', null, `node-twisty${childRows.length ? '' : ' node-twisty-empty'}`);
        twisty.textContent = childRows.length ? (collapsed ? '\u25b8' : '\u25be') : '';
        if (childRows.length) {
          twisty.addEventListener('mousedown', event => {
            event.stopPropagation();
            if (collapsed) state.collapsed.delete(entity.id); else state.collapsed.add(entity.id);
            renderTree();
          });
        }
        row.append(twisty, glyph(entity.nodeKind || entity.type), el('span', entity.name, 'node-name'));
        const label = sceneNodeLabel(entity);
        row.title = `${entity.name} — ${label}`;
        // A node with a visual script wears the same mark Godot puts on nodes with a script.
        const events = (current.events || []).filter(event => event.ownerId === entity.id).length;
        if (events) {
          const script = el('span', 'script', 'node-script');
          script.title = `${events} attached event${events === 1 ? '' : 's'}`;
          row.append(script);
        }
        row.draggable = true;
        row.addEventListener('mousedown', event => {
          if (event.button !== 0) return;
          event.stopPropagation();
          select(entity.id, { rebuildTree: false, additive: event.ctrlKey || event.metaKey || event.shiftKey });
        });
        row.addEventListener('dragstart', dragEvent => {
          if (state.selectedIds.size > 1) {
            dragEvent.preventDefault();
            callbacks.status('Select one node to reparent or reorder it', true);
            return;
          }
          state.treeDrag = entity.id;
          dragEvent.dataTransfer?.setData('text/plain', entity.id);
          if (dragEvent.dataTransfer) dragEvent.dataTransfer.effectAllowed = 'move';
          row.classList.add('dragging');
        });
        row.addEventListener('dragend', () => {
          state.treeDrag = null;
          row.classList.remove('dragging');
          dom.tree.querySelectorAll('.drop-into').forEach(element => element.classList.remove('drop-into'));
        });
        row.addEventListener('dblclick', () => beginRename(entity.id, row));
        // Right-click acts on the row under the pointer, like Godot's node context menu.
        row.addEventListener('contextmenu', menuEvent => {
          menuEvent.preventDefault();
          select(entity.id);
          contextMenu(menuEvent, [
            ...nodeMenuItems(entity),
            { separator: true },
            { label: 'Move up', run: () => { select(entity.id); runTool('up'); } },
            { label: 'Move down', run: () => { select(entity.id); runTool('down'); } },
          ], { label: `${entity.name} actions` });
        });
        makeTreeDropTarget(row, entity);
        dom.tree.append(row);
        rows.push(row);
        if (!collapsed) walk(entity.id, depth + 1);
      }
    };
    walk('', 0);
    if (!rows.length && !state.filter) {
      dom.tree.append(el('p', 'Use + to add a node, or capture objects from the layout.', 'muted scene-empty'));
    } else if (!rows.length) {
      dom.tree.append(el('p', `No node matches "${state.filter}".`, 'muted scene-empty'));
    }
  }

  /**
   * Where a dragged node lands, decided the way Godot's scene tree decides it.
   *
   * The middle of a row takes the node *into* that node (reparenting), the top and bottom edges put
   * it *beside* that node among its siblings (reordering), and the edge shows as a line across the
   * row so the two are never confused. The old drop target only ever reparented, so a tree could
   * not be reordered by dragging at all — the arrows were the only way.
   */
  const DROP_EDGE = .3;
  function makeTreeDropTarget(row, entity) {
    const clear = () => {
      row.classList.remove('drop-into', 'drop-before', 'drop-after');
    };
    row.addEventListener('dragover', event => {
      const moving = state.treeDrag;
      if (!moving) return;
      if (moving === entity?.id) { clear(); return; }
      event.preventDefault();
      // The root has no siblings to sit between, so the whole row takes the node.
      const rect = row.getBoundingClientRect();
      const ratio = rect.height ? (event.clientY - rect.top) / rect.height : .5;
      // The root has no siblings, so it only ever takes the node; every other row splits into a
      // thin edge (beside it) and a wide middle (into it).
      const zone = !entity ? 'into' : ratio < DROP_EDGE ? 'before' : ratio > 1 - DROP_EDGE ? 'after' : 'into';
      row.classList.toggle('drop-into', zone === 'into');
      row.classList.toggle('drop-before', zone === 'before');
      row.classList.toggle('drop-after', zone === 'after');
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    });
    row.addEventListener('dragleave', clear);
    row.addEventListener('drop', event => {
      // A drag that started in another window is announced over the editor's channel, because a
      // data transfer does not cross windows; the first `text/plain` id is this window's own drag.
      const moving = state.treeDrag || consumeDragPayload();
      if (!moving) return;
      event.preventDefault(); event.stopPropagation();
      const before = row.classList.contains('drop-before'), after = row.classList.contains('drop-after');
      clear();
      state.treeDrag = null;
      if (!moving || moving === entity?.id) return;
      try {
        if (!entity) {
          editScene(next => placeSceneObject(next, moving, null), 'Node moved to the scene root');
          return;
        }
        if (!before && !after) {
          editScene(next => placeSceneObject(next, moving, entity.id), 'Node grouped under its new parent');
          return;
        }
        editScene(next => placeSceneObject(next, moving, entity.parentId || null,
          before ? { before: entity.id } : { after: entity.id }), 'Node reordered');
      } catch (error) { callbacks.status(error.message, true); }
    });
  }

  function beginRename(id, row) {
    const current = scene();
    const entity = id === current?.id ? current : current?.entities.find(item => item.id === id);
    if (!entity) return;
    const name = el('input', null, 'node-rename');
    name.value = entity.name;
    name.setAttribute('aria-label', 'Node name');
    const label = row.querySelector('.node-name');
    label.replaceWith(name);
    name.focus(); name.select();
    const finish = commit => {
      const value = name.value.trim();
      if (commit && value && value !== entity.name) {
        try {
          editScene(next => {
            if (id === next.id) next.name = value.slice(0, 100);
            else renameSceneObject(next, id, value);
          }, `Renamed to ${value}`);
        } catch (error) { callbacks.status(error.message, true); }
      }
      renderAll();
    };
    name.addEventListener('keydown', keyEvent => {
      if (keyEvent.key === 'Enter') { keyEvent.preventDefault(); finish(true); }
      else if (keyEvent.key === 'Escape') { keyEvent.preventDefault(); finish(false); }
    });
    name.addEventListener('blur', () => finish(true));
  }

  /* ---------------------------------------------------------------- toolbar */

  function addNode(parentId = null, point = null) {
    const current = scene();
    if (!current) return;
    if (current.entities.length >= MAX_SCENE_ENTITIES) {
      callbacks.status(`A scene holds at most ${MAX_SCENE_ENTITIES} nodes`, true);
      return;
    }
    // New nodes land in front of the view centre, or at the point the caller dropped on.
    const centre = point || (state.view3d ? { x: 0, y: 0 }
      : worldToScene({ x: activeCanvas().clientWidth / 2, y: activeCanvas().clientHeight / 2 }));
    const dialog = el('dialog', null, 'scene-node-dialog');
    dialog.setAttribute('aria-label', 'Create new node');
    const heading = el('h2', 'Create new node');
    const search = el('input');
    search.type = 'search'; search.placeholder = 'Search node types';
    search.setAttribute('aria-label', 'Search node types');
    const list = el('div', null, 'scene-node-catalog');
    const close = el('button', 'Cancel');
    close.addEventListener('click', () => dialog.close());
    const create = kind => {
      if (state.sceneId !== current.id) { dialog.close(); return; }
      const snap = value => state.snap ? Math.round(value / GRID) * GRID : Math.round(value);
      let created;
      try {
        editScene(next => { created = createSceneNode(next, kind,
          { x: snap(centre.x), y: snap(centre.y), parentId }); }, 'Node added');
      } catch (error) { callbacks.status(error.message, true); return; }
      dialog.close();
      select(created.id);
    };
    const render = () => {
      list.replaceChildren();
      const query = search.value.toLowerCase().trim();
      let category = '';
      for (const type of SCENE_NODE_TYPES.toSorted((a, b) => a.category.localeCompare(b.category))) {
        if (query && !`${type.name} ${type.category} ${type.description}`.toLowerCase().includes(query)) continue;
        if (category !== type.category) { list.append(el('h3', type.category)); category = type.category; }
        const row = el('button', null, 'scene-node-choice');
        row.dataset.nodeKind = type.id;
        row.append(nodeIcon(type.defaults.nodeKind || type.defaults.type), el('strong', type.name), el('small', type.description));
        row.addEventListener('click', () => create(type.id));
        list.append(row);
      }
      if (!list.childElementCount) list.append(el('p', 'No node types match this search.', 'muted'));
    };
    search.addEventListener('input', render);
    search.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); list.querySelector('button')?.click(); }
      if (event.key === 'ArrowDown') { event.preventDefault(); list.querySelector('button')?.focus(); }
    });
    dialog.addEventListener('close', () => { dialog.remove(); activeCanvas()?.focus(); }, { once: true });
    dialog.append(heading, search, list, close);
    document.body.append(dialog);
    render(); dialog.showModal(); search.focus();
  }

  /**
   * Deletes a node, asking first when another node's rule still names it.
   *
   * A scene keeps its own rule list, so the same question the layout asks applies here: the rule
   * that names this node either goes with it or keeps a blank stand-in to point at. Deleting the
   * node alone used to leave the rule pointing at nothing, and a scene's rules are not checked
   * against their own targets, so nothing complained until play time.
   */
  async function deleteNodeWithScript(current, id) {
    const entity = selectedObject();
    if (!entity) return;
    const subtree = sceneSubtree(current, id);
    const ids = new Set(subtree.map(node => node.id));
    const references = entityReferences({ events: [] }, ids, { scene: current });
    const outside = references.filter(reference => !reference.owned);
    const owned = (current.events || []).filter(event => event.ownerId && ids.has(event.ownerId)).length;
    const label = subtree.length > 1 ? `${entity.name} and ${subtree.length - 1} grouped node(s)` : entity.name;
    if (!outside.length) {
      if (owned && !await askConfirm(`Delete ${label}? Its ${owned} event(s) go with it. You can undo this change.`)) return;
      editScene(next => removeSceneObjects(next, id), 'Node deleted');
      select(current.id);
      return;
    }
    const answer = await askDeleteObject({
      names: subtree.map(node => node.name), references, ownedEvents: owned,
      labelFor: reference => referenceLabel(reference, { sheetName: 'Scene events' }),
    });
    if (!answer) return;
    if (answer.open) {
      // A scene's rules live in the scene editor itself, so the "link" is a selection: opening the
      // event sheet would show the layout's rules, not these.
      const owner = (current.events || []).find(event => event.id === answer.open.id)?.ownerId;
      if (owner) select(owner);
      callbacks.status(`"${answer.open.name}" is one of this scene's rules`);
      return;
    }
    if (answer.mode === 'replace') {
      editScene(next => {
        const mapping = new Map();
        for (const node of sceneSubtree(next, id)) {
          const stand = { ...standInFor(node, sceneEntityId(next, `${node.id}_empty`)), parentId: node.parentId || null };
          next.entities.push(stand);
          mapping.set(node.id, stand.id);
        }
        rewriteEntityReferences({ events: [] }, mapping, { scene: next });
      }, `Replaced ${entity.name} with an empty node`);
    } else {
      editScene(next => stripEntityReferences({ events: [] }, ids, { scene: next }), 'Rules that named the node removed');
    }
    editScene(next => removeSceneObjects(next, id), 'Node deleted');
    select(current.id);
  }

  function runTool(tool) {
    const current = scene();
    if (!current) return;
    const id = state.selection;
    const isRoot = !id || id === current.id;
    if (state.selectedIds.size > 1 && ['add', 'save-node', 'duplicate', 'up', 'down', 'rename', 'delete'].includes(tool)) {
      callbacks.status('Select one node for this action', true);
      return;
    }
    const title = name => (name || '').trim() || 'Node';
    try {
      switch (tool) {
        case 'add': addNode(isRoot ? null : id); return;
        case 'save-node': saveNodeFile(isRoot ? current.id : id); return;
        case 'import-node': importNodeFile(); return;
        case 'duplicate': {
          if (isRoot) { callbacks.status('Select a node to duplicate', true); return; }
          let result = null;
          editScene(next => { result = duplicateSceneObject(next, id); }, 'Node duplicated');
          if (result) select(result.root);
          return;
        }
        case 'up': case 'down': {
          if (isRoot) { callbacks.status('Select a node to reorder', true); return; }
          editScene(next => moveSceneObject(next, id, tool === 'up' ? -1 : 1), 'Node reordered');
          return;
        }
        case 'expand': {
          state.collapsed.clear(); renderTree(); return;
        }
        case 'collapse': {
          for (const entity of current.entities) if ((sceneChildren(current).get(entity.id) || []).length) state.collapsed.add(entity.id);
          renderTree(); return;
        }
        case 'rename': {
          if (isRoot) { beginRename(current.id, dom.tree.querySelector('.node-row-root')); return; }
          const row = dom.tree.querySelector(`.node-row[data-node-id="${id}"]`);
          if (row) beginRename(id, row);
          return;
        }
        case 'delete': {
          if (isRoot) { callbacks.status('The scene root cannot be deleted; remove the scene instead', true); return; }
          const entity = selectedObject();
          if (!entity) return;
          void deleteNodeWithScript(current, id);
          return;
        }
        default: return;
      }
    } catch (error) { callbacks.status(error.message, true); }
  }

  /* -------------------------------------------------------------- inspector */

  let propertyHost = null;

  function propertyRow(container, { label, value, editor, reset }) {
    container = propertyHost || container;
    const row = el('div', null, 'property-row');
    const name = el('label', label, 'property-name');
    name.title = label;
    const control = editor.matches('input,select,button,textarea') ? editor : editor.querySelector('input,select,button,textarea');
    if (control) {
      control.id ||= `scene-property-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
      name.htmlFor = control.id;
      control.setAttribute('aria-label', label);
    }
    const valueCell = el('div', null, 'property-value');
    valueCell.append(editor);
    row.append(name, valueCell);
    if (reset) {
      const revert = el('button', '\u21ba', 'property-revert');
      revert.title = `Reset ${label}`;
      revert.setAttribute('aria-label', `Reset ${label}`);
      revert.addEventListener('click', event => { event.preventDefault(); reset(); });
      row.append(revert);
    } else row.append(el('span', null, 'property-revert-empty'));
    container.append(row);
    return row;
  }

  function numberEditor(value, { min, max, step = 1, onChange }) {
    const wrap = el('div', null, 'number-editor');
    const input = el('input');
    input.type = 'number'; input.value = String(value); input.step = String(step);
    if (min !== undefined) input.min = String(min);
    if (max !== undefined) input.max = String(max);
    input.addEventListener('change', () => {
      const parsed = Number(input.value);
      if (!Number.isFinite(parsed)) { callbacks.status('Enter a finite number', true); input.value = String(value); return; }
      const clamped = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, parsed));
      if (clamped !== parsed) input.value = String(clamped);
      onChange(clamped);
    });
    wrap.append(input);
    return wrap;
  }

  function textEditor(value, onChange, { maxLength = 100 } = {}) {
    const input = el('input');
    input.type = 'text'; input.value = value ?? ''; input.maxLength = maxLength;
    input.addEventListener('change', () => onChange(input.value.slice(0, maxLength)));
    return input;
  }

  function selectEditor(options, value, onChange) {
    const select = el('select');
    for (const [optionValue, label] of options) {
      const option = el('option', label);
      option.value = optionValue;
      select.append(option);
    }
    select.value = value ?? '';
    select.addEventListener('change', () => onChange(select.value));
    return select;
  }

  function checkEditor(value, onChange, label) {
    const input = el('input');
    input.type = 'checkbox'; input.checked = Boolean(value);
    input.setAttribute('aria-label', label || 'Enabled');
    input.addEventListener('change', () => onChange(input.checked));
    return input;
  }

  /* ------------------------------------------------------------- collision */

  const collisionChildOf = id => (scene()?.entities || []).find(entity => entity.collision && entity.parentId === id) || null;

  /** Godot offers its mesh menu on a mesh; a node needs geometry before it can be made solid. */
  function canGenerateCollision(entity) {
    return Boolean(entity && !entity.collision && (entity.modelAsset || entity.mesh) && !collisionChildOf(entity.id));
  }

  function generateCollision(entity) {
    const asset = (callbacks.assets() || []).find(candidate => candidate.id === entity.modelAsset) || null;
    let created = null;
    try {
      editScene(next => { created = addCollisionNode(next, entity.id, { asset }); },
        `Collision shape generated for ${entity.name}`);
    } catch (error) { callbacks.status(error.message, true); return; }
    if (!created) return;
    select(created.id);
    callbacks.status(`${created.name} generated from ${entity.name}; nothing is drawn until Show collision mesh is on`, false);
  }

  function generateButton(entity) {
    const button = el('button', 'Generate collision mesh');
    button.className = 'scene-collision-generate';
    button.title = 'Build a CollisionShape3D child from this node\'s own geometry, the way Godot\'s mesh menu does';
    button.addEventListener('click', () => generateCollision(entity));
    return button;
  }

  /**
   * A sprite or model slot. An imported game has thousands of sprites, so the row shows
   * the current asset and opens the searchable picker instead of a list of every asset.
   */
  function assetEditor(kind, value, onChange, onClear) {
    const assets = callbacks.assets() || [];
    const asset = value ? assets.find(candidate => candidate.id === value) || null : null;
    const kinds = kind === 'model' ? MODEL_KINDS : kind === 'sound' ? ['sound']
      : kind === 'projector' ? [...PICTURE_KINDS, 'video'] : PICTURE_KINDS;
    const missing = value && !asset;
    return assetField(missing ? { name: `${value} (missing)`, kind } : asset, {
      placeholder: kind === 'model' ? 'Choose a 3D model' : kind === 'sound' ? 'Choose a sound'
        : kind === 'projector' ? 'Choose an image or video' : 'Choose a sprite or texture',
      title: missing ? `${value} is not part of this project any more` : undefined,
      onOpen: button => openAssetPicker({
        anchor: button,
        title: kind === 'model' ? 'Choose a 3D model' : kind === 'sound' ? 'Choose a sound'
          : kind === 'projector' ? 'Choose an image or video' : 'Choose a sprite or image',
        assets, kinds, value,
        noneLabel: kind === 'model' ? '(no model)' : kind === 'sound' ? '(no sound)'
          : kind === 'projector' ? '(no projection source)' : '(no sprite)',
        emptyText: kind === 'model'
          ? 'No 3D models yet. Import a glTF, glb, obj or bbmodel from the Assets tab.'
          : kind === 'sound' || kind === 'projector' ? 'Import media from the Assets tab first.'
            : 'No pictures yet. Import a WAD or images to get sprites.',
        onPick: chosen => onChange(chosen.id),
        ...(onClear ? { onClear } : {}),
      }),
      ...(onClear ? { onClear, clearLabel: kind === 'model' ? 'Remove the model' : kind === 'sound' ? 'Remove the sound'
        : kind === 'projector' ? 'Remove the projection source' : 'Remove the sprite' } : {}),
    });
  }

  function categoryHeader(container, title) {
    const row = el('div', null, 'property-category');
    const twisty = el('span', null, 'property-twisty');
    twisty.textContent = state.collapsed.has(`cat:${title}`) ? '\u25b8' : '\u25be';
    row.append(twisty, el('span', title, 'property-category-name'));
    row.addEventListener('click', () => {
      const key = `cat:${title}`;
      if (state.collapsed.has(key)) state.collapsed.delete(key); else state.collapsed.add(key);
      renderInspector();
    });
    container.append(row);
    return !state.collapsed.has(`cat:${title}`);
  }

  function renderInspector() {
    if (!dom.properties) return;
    dom.properties.replaceChildren();
    const current = scene();
    if (!current) {
      dom.head?.replaceChildren(el('p', 'No scene object is open.', 'muted'));
      return;
    }
    const entity = selectedObject();
    const isRoot = !entity;
    const target = entity || current;
    const propertiesOf = (id, patch, message) => {
      try {
        editScene(next => {
          if (id === next.id) Object.assign(next, patch);
          else Object.assign(next.entities.find(item => item.id === id), patch);
        }, message);
      } catch (error) { callbacks.status(error.message, true); }
    };
    const set = (key, value, message) => propertiesOf(target.id, { [key]: value }, message || 'Node updated');
    // Assigning artwork goes through the shared helper so a sprite replaces a model and
    // the other way round, exactly like dropping an asset on the layout.
    const assignAsset = assetId => {
      if (isRoot) { callbacks.status('Pick a node, not the scene, to assign artwork', true); return; }
      assignNodeAsset(target.id, assetId);
    };
    const setPath = (path, value, message) => {
      try {
        editScene(next => {
          const record = id => (id === next.id ? next : next.entities.find(item => item.id === id));
          const item = record(target.id);
          const keys = path.split('.');
          let cursor = item;
          for (const key of keys.slice(0, -1)) cursor = cursor[key] ||= {};
          cursor[keys.at(-1)] = value;
        }, message || 'Node updated');
      } catch (error) { callbacks.status(error.message, true); }
    };
    const clear = (path, message) => {
      try {
        editScene(next => {
          const item = target.id === next.id ? next : next.entities.find(candidate => candidate.id === target.id);
          const keys = path.split('.');
          let cursor = item;
          for (const key of keys.slice(0, -1)) { cursor = cursor?.[key]; if (!cursor) return; }
          delete cursor[keys.at(-1)];
        }, message || 'Property cleared');
      } catch (error) { callbacks.status(error.message, true); }
    };

    // Header: icon, editable name, type — Godot's inspector node header.
    if (dom.head) {
      dom.head.replaceChildren();
      dom.head.append(glyph(isRoot ? 'scene' : target.nodeKind || target.type));
      const name = textEditor(target.name, value => {
        const clean = value.trim();
        if (!clean) { callbacks.status('An object name cannot be empty', true); renderInspector(); return; }
        propertiesOf(target.id, { name: clean.slice(0, 100) }, 'Node renamed');
      });
      name.className = 'scene-inspector-name';
      name.setAttribute('aria-label', 'Node name');
      dom.head.append(name);
      dom.head.append(el('span', isRoot ? 'Scene' : sceneNodeLabel(target), 'scene-inspector-type'));
      if (state.selectedIds.size > 1) dom.head.append(el('p',
        `${state.selectedIds.size} nodes selected. Transforms affect the set; other properties edit the primary node.`, 'muted'));
      const events = isRoot ? (current.events || []).length
        : (current.events || []).filter(event => event.ownerId === target.id).length;
      const link = el('button', `${events} event${events === 1 ? '' : 's'}`, 'scene-inspector-events');
      link.title = isRoot ? 'Open the scene event sheet' : 'Open this node\'s event sheet';
      link.addEventListener('click', () => callbacks.openEvents(isRoot ? '$all' : target.id));
      dom.head.append(link);
    }

    const filter = state.propertyFilter.toLowerCase();
    const visible = rowLabel => !filter || rowLabel.toLowerCase().includes(filter);
    let shown = 0;
    // A category is only drawn when it has something to show, which is what keeps the
    // inspector short for a light or a decoration, exactly like Godot's folded groups.
    const rows = (title, build) => {
      const body = el('div', null, 'property-group');
      propertyHost = body;
      try { build(); } finally { propertyHost = null; }
      if (!body.childElementCount) return;
      if (state.collapsed.has(`cat:${title}`)) {
        categoryHeader(dom.properties, title);
        return;
      }
      categoryHeader(dom.properties, title);
      dom.properties.append(body);
    };

    // The scene root has an origin instead of a position, so its transform edits that.
    const positionX = isRoot ? current.origin?.x ?? 0 : target.x;
    const positionY = isRoot ? current.origin?.y ?? 0 : target.y;
    const transform = (mode, delta) => {
      try { editScene(next => transformSceneNodes(next, current, target.id, mode, delta, 0, [...state.selectedIds]), 'Node transform updated'); }
      catch (error) { callbacks.status(error.message, true); }
    };
    const setPosition = (axis, value) => isRoot
      ? setPath(`origin.${axis}`, value, 'Scene origin moved')
      : transform('move', { [axis]: value - (axis === 'z' ? target.z ?? target.elevation ?? 0 : target[axis]) });
    rows('Transform', () => {
      if (visible('Position X')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Position X', value: positionX,
          editor: numberEditor(positionX, { step: GRID, onChange: value => setPosition('x', value) }),
          reset: positionX ? () => setPosition('x', 0) : null,
        });
      }
      if (visible('Position Y')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Position Y', value: positionY,
          editor: numberEditor(positionY, { step: GRID, onChange: value => setPosition('y', value) }),
          reset: positionY ? () => setPosition('y', 0) : null,
        });
      }
      if (!isRoot && visible('Elevation')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Elevation', value: target.z ?? target.elevation ?? 0,
          editor: numberEditor(target.z ?? target.elevation ?? 0, { min: -32768, max: 32767, onChange: value => setPosition('z', value) }),
          reset: target.z || target.elevation ? () => setPosition('z', 0) : null,
        });
      }
      if (!isRoot && visible('Rotation')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Rotation', value: target.angle ?? 0,
          editor: numberEditor(target.angle ?? 0, { min: -3600, max: 3600, step: 15, onChange: value => transform('rotate', { angle: value - (target.angle || 0) }) }),
          reset: target.angle ? () => transform('rotate', { angle: -target.angle }) : null,
        });
      }
      if (!isRoot && sceneNodeSupportsTilt(target)) for (const [axis, field, label] of [['x', 'pitch', 'Pitch'], ['y', 'roll', 'Roll']]) {
        if (!visible(label)) continue;
        shown++;
        propertyRow(dom.properties, { label, value: target.modelTilt?.[field] || 0,
          editor: numberEditor(target.modelTilt?.[field] || 0, { min: -3600, max: 3600, step: 15,
            onChange: value => transform('rotate', { axis, angle: value - (target.modelTilt?.[field] || 0), local: true }) }),
          reset: target.modelTilt?.[field] ? () => transform('rotate', { axis, angle: -target.modelTilt[field], local: true }) : null });
      }
      if (!isRoot && visible('Parent')) {
        shown++;
        const options = [['', '(scene root)']];
        for (const candidate of current.entities) {
          if (candidate.id === target.id) continue;
          if (sceneDescendants(current, target.id).includes(candidate.id)) continue;
          options.push([candidate.id, candidate.name]);
        }
        propertyRow(dom.properties, {
          label: 'Parent', value: target.parentId ?? '',
          editor: selectEditor(options, target.parentId ?? '', value => {
            try {
              editScene(next => reparentSceneObject(next, target.id, value || null), value ? 'Node grouped' : 'Node ungrouped');
            } catch (error) { callbacks.status(error.message, true); }
          }),
          reset: target.parentId ? () => {
            try { editScene(next => reparentSceneObject(next, target.id, null), 'Node ungrouped'); }
            catch (error) { callbacks.status(error.message, true); }
          } : null,
        });
      }
    });

    rows('Node', () => {
      if (visible('Name')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Name', value: target.name,
          editor: textEditor(target.name, value => {
            const clean = value.trim();
            if (!clean) { callbacks.status('An object name cannot be empty', true); return; }
            set('name', clean.slice(0, 100), 'Node renamed');
          }),
        });
      }
      if (visible('Type') && !isRoot) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Type', value: target.type,
          editor: selectEditor(ENTITY_TYPES.filter(type => type !== 'player').map(type => [type, TYPE_LABELS[type] || type]),
            target.type, value => set('type', value, 'Node type changed')),
        });
      }
      if (visible('ID')) {
        shown++;
        const id = el('input');
        id.type = 'text'; id.value = target.id; id.readOnly = true; id.className = 'property-readonly';
        id.setAttribute('aria-label', 'Node ID');
        propertyRow(dom.properties, { label: 'ID', value: target.id, editor: id });
      }
      if (!isRoot && visible('Skill mask')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Skill mask', value: target.skillMask ?? '',
          editor: numberEditor(target.skillMask ?? 0, { min: 0, max: 7, onChange: value => set('skillMask', value, 'Skill mask updated') }),
          reset: target.skillMask ? () => clear('skillMask', 'Skill mask cleared') : null,
        });
      }
      if (!isRoot && visible('Health')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Health', value: target.health ?? 0,
          editor: numberEditor(target.health ?? 0, { min: 0, max: 1000000, onChange: value => set('health', value, 'Health updated') }),
          reset: target.health !== undefined ? () => clear('health', 'Health cleared') : null,
        });
      }
    });

    rows('Visual', () => {
      if (!isRoot && visible('Sprite')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Sprite', value: target.spriteAsset ?? '',
          editor: assetEditor('sprite', target.spriteAsset,
            value => assignAsset(value),
            target.spriteAsset ? () => clear('spriteAsset', 'Sprite cleared') : null),
        });
      }
      if (!isRoot && visible('Shader')) {
        shown++;
        const shaders = (callbacks.shaders?.() || []).filter(shader => shader.language === 'glsl');
        propertyRow(dom.properties, {
          label: 'Shader', value: target.shaderId ?? '',
          editor: selectEditor([['', '(use the level shader)'], ...shaders.map(shader => [shader.id, shader.name])],
            target.shaderId ?? '', value => value
              ? set('shaderId', value, `Shader ${shaders.find(shader => shader.id === value)?.name || value} applied`)
              : clear('shaderId', 'The level shader applies again')),
          reset: target.shaderId ? () => clear('shaderId', 'Shader removed') : null,
        });
      }
      if (!isRoot && visible('Sprite scale')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Sprite scale', value: target.spriteScale ?? 1,
          editor: numberEditor(target.spriteScale ?? 1, { min: .05, max: 16, step: .05, onChange: value => set('spriteScale', value, 'Sprite scale updated') }),
          reset: target.spriteScale !== undefined ? () => clear('spriteScale', 'Sprite scale reset') : null,
        });
      }
    });

    if (!isRoot) for (const [component, title] of [['mesh', 'Mesh'], ['spritePlane', 'Sprite plane'],
      ['sound', 'Sound'], ['projector', 'Projector'], ['terminal', 'Terminal']]) {
      if (!target[component]) continue;
      rows(title, () => {
        const config = target[component];
        const numeric = (key, label, min, max, step = 1) => {
          if (!visible(label)) return;
          shown++;
          propertyRow(dom.properties, { label, value: config[key],
            editor: numberEditor(config[key], { min, max, step, onChange: value => {
              if (['width', 'height', 'depth'].includes(key)) {
                transform('scale', { axis: key === 'width' ? 'x' : key === 'height' ? 'z' : 'y', scale: value / config[key] });
              } else setPath(`${component}.${key}`, value, `${title} updated`);
            } }) });
        };
        const text = (key, label, maxLength = 100) => {
          if (!visible(label)) return;
          shown++;
          propertyRow(dom.properties, { label, value: config[key],
            editor: textEditor(config[key], value => setPath(`${component}.${key}`, value, `${title} updated`), { maxLength }) });
        };
        for (const key of ['width', 'height', 'depth']) if (config[key] !== undefined) numeric(key, `${title} ${key}`, 1, 4096);
        for (const key of ['opacity', 'volume']) if (config[key] !== undefined) numeric(key, `${title} ${key}`, 0, 1, .05);
        if (component === 'mesh') {
          shown++;
          propertyRow(dom.properties, { label: 'Mesh shape', value: config.shape,
            editor: selectEditor(['box', 'sphere', 'cylinder', 'cone', 'capsule', 'plane'].map(value => [value, value]),
              config.shape, value => setPath('mesh.shape', value, 'Mesh shape updated')) });
          text('color', 'Mesh color', 7);
        }
        if (component === 'sound' || component === 'projector') {
          const label = component === 'sound' ? 'Audio stream' : 'Projection image/video';
          if (visible(label)) {
            shown++;
            propertyRow(dom.properties, { label, value: config.assetId,
              editor: assetEditor(component, config.assetId,
                value => setPath(`${component}.assetId`, value, `${title} asset assigned`),
                () => setPath(`${component}.assetId`, null, `${title} asset cleared`)) });
          }
        }
        if (component === 'sound') numeric('radius', 'Sound radius', 1, 8192);
        for (const key of ['billboard', 'doubleSided', 'autoplay', 'loop', 'muted']) if (config[key] !== undefined) {
          const label = `${title} ${key}`;
          if (!visible(label)) continue;
          shown++;
          propertyRow(dom.properties, { label, value: config[key],
            editor: checkEditor(config[key], value => setPath(`${component}.${key}`, value, `${title} updated`), label) });
        }
        if (component === 'terminal') {
          const editTerminal = (fn, message) => {
            try { editScene(next => fn(next.entities.find(entity => entity.id === target.id)), message); }
            catch (error) { callbacks.status(error.message, true); }
          };
          shown++;
          propertyRow(dom.properties, { label: 'Screen mode', value: config.mode,
            editor: selectEditor([['terminal', 'Computer / tablet'], ['keypad', 'Code lock']], config.mode,
              value => setPath('terminal.mode', value, 'Screen mode updated')) });
          text('title', 'Screen title'); text('code', 'Access code (digits)', 64);
          propertyRow(dom.properties, { label: 'Legacy global output (optional)', value: config.variable || '',
            editor: textEditor(config.variable || '', value => setPath('terminal.variable', value || null, 'Terminal output updated'), { maxLength: 80 }) });
          propertyRow(dom.properties, { label: 'Digits local variable', value: config.inputVariable || '',
            editor: textEditor(config.inputVariable || '', value => editTerminal(node => {
              if (!value) { delete node.terminal.inputVariable; return; }
              node.variables = { ...node.variables };
              if (!Object.hasOwn(node.variables, value)) node.variables[value] = '';
              node.terminal.inputVariable = value;
            }, 'Terminal local digits updated'), { maxLength: 80 }) });
          propertyRow(dom.properties, { label: 'Submit signal', value: config.submitSignal || '',
            editor: textEditor(config.submitSignal || '', value => editTerminal(node => {
              if (value) {
                node.terminal.submitSignal = value;
                node.signals = [...new Set([...(node.signals || []), value])];
              } else delete node.terminal.submitSignal;
            }, 'Terminal signal updated'), { maxLength: 80 }) });
          text('background', 'Screen background', 7); text('foreground', 'Screen foreground', 7);
          numeric('range', 'Interaction range', 1, 8192);
          numeric('resolutionWidth', 'Screen resolution width', 64, 2048);
          numeric('resolutionHeight', 'Screen resolution height', 64, 2048);
          if (visible('Screen controls')) {
            shown++;
            const controls = el('div', null, 'scene-terminal-controls');
            const buttons = config.buttons || [];
            const update = (index, patch) => setPath('terminal.buttons',
              buttons.map((button, at) => at === index ? { ...button, ...patch } : button), 'Screen control updated');
            buttons.forEach((button, index) => {
              const row = el('div', null, 'scene-terminal-control');
              const label = textEditor(button.label, value => update(index, { label: value }), { maxLength: 32 });
              label.setAttribute('aria-label', `Control ${index + 1} label`);
              const type = typeof button.value;
              const valueType = selectEditor([['number', 'Number'], ['string', 'Text'], ['boolean', 'Boolean']], type,
                value => update(index, { value: value === 'number' ? 0 : value === 'boolean' ? false : '' }));
              valueType.setAttribute('aria-label', `Control ${index + 1} value type`);
              const value = type === 'boolean' ? checkEditor(button.value, next => update(index, { value: next }))
                : type === 'number' ? numberEditor(button.value, { onChange: next => update(index, { value: next }) })
                  : textEditor(button.value, next => update(index, { value: next }), { maxLength: 1000 });
              (value.querySelector('input') || value).setAttribute('aria-label', `Control ${index + 1} value`);
              const remove = iconButton('x', `Remove control ${index + 1}`,
                () => setPath('terminal.buttons', buttons.filter((_, at) => at !== index), 'Screen control removed'));
              row.append(label, valueType, value, remove);
              controls.append(row);
            });
            const add = el('button', 'Add screen control');
            add.disabled = buttons.length >= 12;
            add.addEventListener('click', () => setPath('terminal.buttons',
              [...buttons, { label: `Action ${buttons.length + 1}`, value: 1 }], 'Screen control added'));
            controls.append(add);
            propertyRow(dom.properties, { label: 'Screen controls', editor: controls });
          }
        }
      });
    }

    rows('Panel', () => {
      if (visible('Panel')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Panel', value: Boolean(target.panel),
          editor: checkEditor(target.panel, value => value
            ? set('panel', newPanel({}), 'Panel added')
            : clear('panel', 'Panel removed'), 'Panel'),
        });
      }
      if (target.panel) {
        for (const [key, label, step] of [['width', 'Panel width', 1], ['height', 'Panel height', 1], ['thickness', 'Thickness', .5],
          ['opacity', 'Opacity', .05], ['roughness', 'Roughness', .05], ['metalness', 'Metalness', .05]]) {
          if (!visible(label)) continue;
          shown++;
          const limits = PANEL_LIMITS[key];
          propertyRow(dom.properties, {
            label, value: target.panel[key] ?? 0,
            editor: numberEditor(target.panel[key] ?? 0, { min: limits[0], max: limits[1], step,
              onChange: value => setPath(`panel.${key}`, value, `${label} updated`) }),
          });
        }
        if (visible('Panel color')) {
          shown++;
          propertyRow(dom.properties, {
            label: 'Panel color', value: target.panel.color,
            editor: (() => {
              const input = el('input');
              input.type = 'color'; input.value = target.panel.color;
              input.addEventListener('change', () => setPath('panel.color', input.value, 'Panel color updated'));
              return input;
            })(),
          });
        }
      }
    });

    rows('Model', () => {
      if (!isRoot && visible('Model')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Model', value: target.modelAsset ?? '',
          editor: assetEditor('model', target.modelAsset,
            value => assignAsset(value),
            target.modelAsset ? () => clear('modelAsset', 'Model cleared') : null),
        });
      }
      if (!isRoot && target.modelAsset && visible('Model scale')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Model scale', value: target.modelScale ?? 32,
          editor: numberEditor(target.modelScale ?? 32, { min: .001, max: 4096, step: 1, onChange: value => set('modelScale', value, 'Model scale updated') }),
        });
      }
      if (!isRoot && canGenerateCollision(target) && visible('Collision mesh')) {
        shown++;
        propertyRow(dom.properties, { label: 'Collision mesh', value: '', editor: generateButton(target) });
      }
    });

    // Godot's CollisionShape3D: a generated shape is a node of its own, with the mode that
    // decides what the parent collides as and the switch that draws it in the editor.
    if (!isRoot && target.collision) rows('Collision', () => {
      const shape = target.collision;
      const parent = collisionParent(current.entities, target);
      if (visible('Shape')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Shape', value: shape.mode,
          editor: selectEditor(COLLISION_MODES.map(mode => [mode, COLLISION_MODE_LABELS[mode]]), shape.mode,
            value => {
              if (value === 'trimesh' && shape.body !== 'fixed') { callbacks.status('A moving body cannot be a trimesh; use the convex hull', true); renderInspector(); return; }
              setPath('collision.mode', value, `Collision shape is now ${COLLISION_MODE_LABELS[value].toLowerCase()}`);
            }),
        });
      }
      if (visible('Body')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Body', value: shape.body,
          editor: selectEditor([['fixed', 'Static (fixed)'], ['dynamic', 'Rigid (dynamic)'], ['kinematic', 'Kinematic']], shape.body,
            value => {
              // A triangle mesh can only be a static body, so a moving body takes the hull of the
              // same faces with it. Leaving the pair as it was wrote a shape the project rejects
              // and the edit came back as a validation error with nothing to point at.
              if (value !== 'fixed' && shape.mode === 'trimesh') {
                try {
                  editScene(next => {
                    const node = next.entities.find(item => item.id === target.id);
                    node.collision.body = value;
                    node.collision.mode = 'convex';
                  }, 'Collision body updated; a moving shape uses the convex hull');
                } catch (error) { callbacks.status(error.message, true); }
                callbacks.status('A moving collision shape cannot be a trimesh, so the hull of the same faces is used', false);
                return;
              }
              setPath('collision.body', value, 'Collision body updated');
            }),
        });
      }
      for (const [key, label] of [['width', 'Size width'], ['height', 'Size height'], ['depth', 'Size depth']]) {
        if (!visible(label)) continue;
        shown++;
        propertyRow(dom.properties, {
          label, value: shape[key],
          editor: numberEditor(shape[key], { min: .1, max: 65536, step: 1,
            onChange: value => setPath(`collision.${key}`, value, 'Collision size updated') }),
        });
      }
      if (visible('Show collision mesh')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Show collision mesh', value: shape.show,
          editor: checkEditor(shape.show, value => {
            setPath('collision.show', value, value ? 'Collision mesh shown' : 'Collision mesh hidden');
          }, 'Show collision mesh'),
        });
      }
      if (visible('Regenerate')) {
        shown++;
        const asset = (callbacks.assets() || []).find(candidate => candidate.id === parent?.modelAsset) || null;
        propertyRow(dom.properties, {
          label: 'Regenerate', value: '',
          editor: (() => {
            const wrap = el('div', null, 'scene-collision-actions');
            const again = el('button', 'Re-measure');
            again.title = 'Measure the parent again, after its model or scale changed';
            again.addEventListener('click', () => {
              try {
                editScene(next => { resizeCollisionNode(next, target.id, { asset }); }, 'Collision shape re-measured');
              } catch (error) { callbacks.status(error.message, true); }
            });
            const remove = el('button', 'Remove');
            remove.title = 'Delete this collision shape; the parent stops being solid';
            remove.addEventListener('click', () => {
              const parentId = target.parentId;
              try {
                editScene(next => {
                  const index = next.entities.findIndex(item => item.id === target.id);
                  if (index >= 0) next.entities.splice(index, 1);
                }, 'Collision shape removed');
              } catch (error) { callbacks.status(error.message, true); return; }
              if (parentId) select(parentId);
            });
            wrap.append(again, remove);
            return wrap;
          })(),
        });
      }
      const physics = collisionPhysics(current.entities, target);
      if (physics && visible('Collides as')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Collides as', value: '',
          editor: el('span', physics.shape === 'model'
            ? `The parent's ${physics.modelCollision === 'trimesh' ? 'faces' : 'convex hull'}, ${physics.body}`
            : `A ${Math.round(physics.width)} × ${Math.round(physics.height)} × ${Math.round(physics.depth)} box, ${physics.body}`, 'muted'),
        });
      }
    });

    if (!isRoot) rows('Physics', () => {
      const config = target.physics;
      const generated = collisionChildOf(target.id);
      if (generated && visible('Collision shape')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Collision shape', value: '',
          editor: (() => {
            const link = el('button', `${generated.name} (${COLLISION_MODE_LABELS[generated.collision.mode] || generated.collision.mode})`);
            link.title = 'Select the generated shape in the tree';
            link.addEventListener('click', () => select(generated.id));
            return link;
          })(),
        });
      }
      if (visible('Body')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Body', value: config?.body ?? 'none',
          editor: selectEditor([['none', 'None (static visual)'], ['fixed', 'Fixed'], ['dynamic', 'Dynamic'], ['kinematic', 'Kinematic']],
            config?.body ?? 'none', value => {
              if (value === 'none') clear('physics', 'Physics removed');
              else set('physics', {
                body: value, shape: config?.shape ?? 'box', width: config?.width ?? 32, height: config?.height ?? 32,
                depth: config?.depth ?? 32, radius: config?.radius ?? 16, mass: config?.mass ?? 1,
                friction: config?.friction ?? .7, restitution: config?.restitution ?? 0,
                sensor: config?.sensor ?? false, lockRotation: config?.lockRotation ?? false,
              }, 'Rigid body added');
            }),
          reset: config ? () => clear('physics', 'Physics removed') : null,
        });
      }
      if (config && config.body !== 'none' && visible('Shape')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Shape', value: config.shape,
          editor: selectEditor([['box', 'Box'], ['ball', 'Ball'], ['capsule', 'Capsule'],
            ['cylinder', 'Cylinder'], ['cone', 'Cone']], config.shape,
          value => setPath('physics.shape', value, 'Collider shape updated')),
        });
      }
      if (config && config.body !== 'none') {
        for (const [key, label, min] of [['width', 'Width', .1], ['height', 'Height', .1], ['depth', 'Depth', .1], ['radius', 'Radius', .1],
          ['mass', 'Mass', .01], ['friction', 'Friction', 0], ['restitution', 'Restitution', 0]]) {
          if (!visible(label)) continue;
          shown++;
          propertyRow(dom.properties, {
            label, value: config[key] ?? 0,
            editor: numberEditor(config[key] ?? 0, { min, max: 100000, step: key === 'friction' || key === 'restitution' ? .05 : 1,
              onChange: value => setPath(`physics.${key}`, value, `Collider ${label.toLowerCase()} updated`) }),
          });
        }
        for (const [key, label] of [['sensor', 'Sensor'], ['lockRotation', 'Lock rotation']]) {
          if (!visible(label)) continue;
          shown++;
          propertyRow(dom.properties, {
            label, value: config[key],
            editor: checkEditor(config[key], value => setPath(`physics.${key}`, value, `${label} updated`), label),
          });
        }
      }
    });

    if (!isRoot) rows('Joints', () => {
      const current = scene();
      const links = jointsOf(current?.joints, target.id);
      const others = (current?.entities || []).filter(entity => entity.id !== target.id);
      if (visible('Connect to')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Connect to', value: '',
          editor: selectEditor([['', others.length ? 'Add a joint\u2026' : 'No other node'], ...others.map(entity => [entity.id, entity.name])],
            '', value => { if (value) connectNode(target.id, value); }),
        });
      }
      for (const joint of links) {
        const other = joint.a === target.id ? joint.b : joint.a;
        const otherName = other ? current?.entities.find(entity => entity.id === other)?.name || other : 'the world';
        const head = el('div', null, 'joint-head');
        head.append(el('span', `\u2194 ${otherName}`, 'joint-peer'),
          el('span', JOINT_LABELS[joint.type] || joint.type, 'joint-kind'),
          iconButton('\u00d7', 'Remove this joint', () => removeJoint(joint.id)));
        propertyHost.append(head);
        propertyRow(propertyHost, {
          label: 'Type', value: joint.type,
          editor: selectEditor(JOINT_TYPES.map(type => [type, JOINT_LABELS[type]]), joint.type,
            value => editJoint(joint.id, next => {
              const anchor = next.anchor;
              Object.assign(next, newJoint({ id: next.id, name: next.name, type: value, a: next.a, b: next.b, anchor }));
            }, `Joint type ${JOINT_LABELS[value]}`)),
        });
        if (AXIS_JOINTS.has(joint.type)) {
          propertyRow(propertyHost, {
            label: 'Axis', value: 'z',
            editor: selectEditor([['z', 'Up'], ['y', 'Along Y'], ['x', 'Along X']],
              joint.axis?.z === 1 ? 'z' : joint.axis?.y === 1 ? 'y' : joint.axis?.x === 1 ? 'x' : 'z',
              value => editJoint(joint.id, next => {
                next.axis = value === 'z' ? { x: 0, y: 0, z: 1 } : value === 'y' ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
              }, 'Joint axis updated')),
          });
          for (const [key, label] of [['min', 'Limit min'], ['max', 'Limit max']]) {
            propertyRow(propertyHost, {
              label, value: joint.limits?.[key] ?? 0,
              editor: numberEditor(joint.limits?.[key] ?? 0, { min: -3600, max: 3600, step: 1,
                onChange: value => editJoint(joint.id, next => {
                  next.limits = { min: joint.limits?.min ?? 0, max: joint.limits?.max ?? 0, [key]: value };
                }, `Joint ${label.toLowerCase()} updated`) }),
            });
          }
        }
        if (joint.type === 'rope' || joint.type === 'spring') {
          propertyRow(propertyHost, {
            label: 'Length', value: joint.length ?? 64,
            editor: numberEditor(joint.length ?? 64, { min: 1, max: 4096, step: 1,
              onChange: value => editJoint(joint.id, next => { next.length = value; }, 'Joint length updated') }),
          });
        }
        if (joint.type === 'revolute' || joint.type === 'prismatic') {
          propertyRow(propertyHost, {
            label: 'Motor target', value: joint.motor?.target ?? 0,
            editor: numberEditor(joint.motor?.target ?? 0, { min: -1000, max: 1000, step: 1,
              onChange: value => editJoint(joint.id, next => {
                // Zero turns the motor off, which keeps a plain hinge a plain hinge.
                if (value) next.motor = { target: value, stiffness: next.motor?.stiffness ?? 100 };
                else delete next.motor;
              }, value ? 'Joint motor set' : 'Joint motor removed') }),
          });
        }
        if (joint.type === 'spring') {
          for (const [key, label] of [['stiffness', 'Stiffness'], ['damping', 'Damping']]) {
            propertyRow(propertyHost, {
              label, value: joint[key] ?? 0,
              editor: numberEditor(joint[key] ?? 0, { min: 0, max: 1e6, step: 1,
                onChange: value => editJoint(joint.id, next => { next[key] = value; }, `Joint ${label.toLowerCase()} updated`) }),
            });
          }
        }
      }
      if (!links.length && !others.length) propertyHost.append(el('p', 'Add another node to connect this one to.', 'muted joint-note'));
    });

    if (!isRoot) rows('Camera', () => {
      // A camera node is a point of view, so its inspector is its view: the numbers a rule can
      // then change at play time.
      if (visible('Field of view')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Field of view', value: target.cameraFov ?? 90,
          editor: numberEditor(target.cameraFov ?? 90, { min: 10, max: 170, step: 1,
            onChange: value => set('cameraFov', value, 'Camera field of view updated') }),
        });
      }
      if (visible('Pitch')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Pitch', value: target.cameraPitch ?? 0,
          editor: numberEditor(target.cameraPitch ?? 0, { min: -89, max: 89, step: 1,
            onChange: value => set('cameraPitch', value, 'Camera pitch updated') }),
        });
      }
      if (visible('Eye height')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Eye height', value: target.cameraHeight ?? 48,
          editor: numberEditor(target.cameraHeight ?? 48, { min: -32768, max: 32768, step: 1,
            onChange: value => set('cameraHeight', value, 'Camera eye height updated') }),
        });
      }
      if (visible('Active at start')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Active at start', value: Boolean(target.cameraActive),
          editor: checkEditor(Boolean(target.cameraActive),
            value => set('cameraActive', value, value ? 'Level opens on this camera' : 'Level opens on the player')),
        });
      }
    });

    if (!isRoot) rows('Light', () => {
      const light = target.light;
      if (visible('Light')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Light', value: Boolean(light),
          editor: checkEditor(light, value => value
            ? set('light', light || { color: '#ffbd72', intensity: 1, radius: 192 }, 'Light added')
            : clear('light', 'Light removed'), 'Light'),
        });
      }
      if (light) {
        if (visible('Color')) {
          shown++;
          const color = el('input');
          color.type = 'color'; color.value = light.color;
          color.setAttribute('aria-label', 'Light color');
          color.addEventListener('change', () => setPath('light.color', color.value, 'Light colour updated'));
          propertyRow(dom.properties, { label: 'Color', value: light.color, editor: color });
        }
        for (const [key, label, max, step] of [['intensity', 'Intensity', 10, .05], ['radius', 'Radius', 8192, 8]]) {
          if (!visible(label)) continue;
          shown++;
          propertyRow(dom.properties, {
            label, value: light[key],
            editor: numberEditor(light[key], { min: key === 'intensity' ? 0 : 1, max, step,
              onChange: value => setPath(`light.${key}`, value, `Light ${label.toLowerCase()} updated`) }),
          });
        }
      }
    });

    if (!isRoot) rows('Interaction area', () => {
      const area = target.area;
      if (visible('Interaction area')) {
        shown++;
        propertyRow(dom.properties, {
          label: 'Interaction area', value: Boolean(area),
          editor: checkEditor(area, value => value
            ? set('area', area || { shape: 'box', width: 64, height: 64, depth: 64, radius: 32 }, 'Interaction area added')
            : clear('area', 'Interaction area removed'), 'Interaction area'),
        });
      }
      if (area) {
        if (visible('Area shape')) {
          shown++;
          propertyRow(dom.properties, {
            label: 'Area shape', value: area.shape,
            editor: selectEditor([['box', 'Box'], ['ball', 'Ball'], ['capsule', 'Capsule']], area.shape,
              value => setPath('area.shape', value, 'Area shape updated')),
          });
        }
        for (const [key, label] of [['width', 'Area width'], ['height', 'Area height'], ['depth', 'Area depth'], ['radius', 'Area radius']]) {
          if (!visible(label)) continue;
          shown++;
          propertyRow(dom.properties, {
            label, value: area[key] ?? 0,
            editor: numberEditor(area[key] ?? 0, { min: 1, max: 65536, step: 8,
              onChange: value => setPath(`area.${key}`, value, `Area ${label.split(' ')[1]} updated`) }),
          });
        }
      }
    });

    rows('Script', () => {
      if (!isRoot && visible('Signals')) {
        shown++;
        propertyRow(dom.properties, { label: 'Signals (comma-separated)', value: (target.signals || []).join(', '),
          editor: textEditor((target.signals || []).join(', '), value => set('signals',
            value.split(',').map(name => name.trim()).filter(Boolean), 'Node signals updated'), { maxLength: 2590 }) });
      }
      if (!isRoot && visible('Local variables')) {
        shown++;
        const values = target.variables || {};
        for (const [name, value] of Object.entries(values)) {
          const holder = el('div', null, 'scene-terminal-control');
          const type = typeof value;
          const update = value => set('variables', { ...values, [name]: value }, 'Local variable updated');
          holder.append(selectEditor([['string', 'Text'], ['number', 'Number'], ['boolean', 'Boolean']], type,
            next => update(next === 'number' ? 0 : next === 'boolean' ? false : '')));
          const valueEditor = type === 'boolean' ? checkEditor(value, update, name) : type === 'number'
            ? numberEditor(value, { min: -1e12, max: 1e12, onChange: update })
            : textEditor(value, update, { maxLength: 4096 });
          valueEditor.setAttribute('aria-label', `Local ${name} value`);
          holder.append(valueEditor);
          const remove = el('button', 'Remove');
          remove.addEventListener('click', () => {
            const next = { ...values }; delete next[name];
            set('variables', next, 'Local variable removed');
          });
          holder.append(remove);
          propertyRow(dom.properties, { label: `Local variable: ${name}`, value, editor: holder });
        }
        const holder = el('div', null, 'scene-terminal-control'), name = el('input');
        name.placeholder = 'New local variable'; name.maxLength = 80;
        const add = el('button', 'Add text variable');
        add.addEventListener('click', () => {
          if (!name.value || Object.hasOwn(values, name.value)) {
            callbacks.status('Enter a new, unique local variable name', true); return;
          }
          set('variables', { ...values, [name.value]: '' }, 'Local variable added');
        });
        holder.append(name, add);
        propertyRow(dom.properties, { label: 'Local variables', value: '', editor: holder });
      }
      if (!visible('Events')) return;
      shown++;
      const events = isRoot ? (current.events || []).length
        : (current.events || []).filter(event => event.ownerId === target.id).length;
      const holder = el('div', null, 'property-events');
      holder.append(el('span', `${events} attached`, 'property-events-count'));
      const open = el('button', 'Open event sheet', 'property-events-open');
      open.addEventListener('click', () => callbacks.openEvents(isRoot ? '$all' : target.id));
      holder.append(open);
      propertyRow(dom.properties, { label: 'Events', value: events, editor: holder });
    });

    if (!shown && filter) dom.properties.append(el('p', `No property matches "${state.propertyFilter}".`, 'muted scene-empty'));
  }

  /* -------------------------------------------------------------------- view */

  const view = () => ({
    zoom: state.zoom, panX: state.panX, panY: state.panY,
  });

  function sceneToScreen(point) {
    const canvas = dom.canvas;
    const { zoom, panX, panY } = view();
    return { x: canvas.clientWidth / 2 + (point.x - panX) * zoom, y: canvas.clientHeight / 2 + (point.y - panY) * zoom };
  }

  function worldToScene(point) {
    const canvas = dom.canvas;
    const { zoom, panX, panY } = view();
    return { x: (point.x - canvas.clientWidth / 2) / zoom + panX, y: (point.y - canvas.clientHeight / 2) / zoom + panY };
  }

  /* ------------------------------------------------------------- 3D camera */

  // The 3D view is a real renderer (public/scene-3d-view.js); this editor only owns the
  // camera model, so both 3D modes and the 2D view share one set of state.
  function orbitEye() {
    const distance = state.orbitDistance;
    const pitch = state.orbitPitch;
    return {
      x: Math.cos(state.orbitYaw) * Math.cos(pitch) * distance,
      y: Math.sin(state.orbitYaw) * Math.cos(pitch) * distance,
      z: Math.sin(pitch) * distance,
    };
  }

  /** The fly camera's forward vector: the same yaw/pitch convention as the layout view. */
  function flyDirection() {
    const { yaw, pitch } = state.fly;
    return { x: Math.cos(pitch) * Math.cos(yaw), y: Math.cos(pitch) * Math.sin(yaw), z: Math.sin(pitch) };
  }

  /** Places the fly camera where the orbit camera sits, looking back at the scene origin. */
  function frameFlyFromOrbit() {
    const eye = orbitEye();
    state.fly.x = eye.x; state.fly.y = eye.y; state.fly.z = eye.z;
    // forward = -eye, so the yaw turns half a circle and the pitch flips.
    state.fly.yaw = state.orbitYaw + Math.PI;
    state.fly.pitch = Math.max(-1.48, Math.min(1.48, -state.orbitPitch));
  }

  /** Points the orbit camera back at the origin from wherever the fly camera is. */
  function orbitFromFly() {
    const { x, y, z } = state.fly;
    const distance = Math.hypot(x, y, z) || 1;
    state.orbitDistance = Math.max(60, Math.min(4000, distance));
    state.orbitYaw = Math.atan2(y, x);
    state.orbitPitch = Math.max(-1.45, Math.min(1.45, Math.asin(Math.max(-1, Math.min(1, z / distance)))));
  }

  function setCameraMode(mode) {
    const next = mode === 'orbit' ? 'orbit' : 'fly';
    if (next === state.camera) return;
    if (next === 'orbit') orbitFromFly(); else frameFlyFromOrbit();
    cancelTransform();
    state.camera = next;
    state.drag = null;
    state.keys.clear();
    syncCameraButtons();
    updateZoomLabel();
    draw();
  }

  function syncCameraButtons() {
    for (const button of document.querySelectorAll('[data-scene-camera]')) {
      const active = button.dataset.sceneCamera === state.camera;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
      // The camera buttons only apply to the 3D view.
      button.hidden = !state.view3d;
    }
  }

  /** Aims the real 3D camera at the state the toolbar and the mouse controls. */
  function aimViewport() {
    if (!view3d) return;
    if (state.camera === 'fly') {
      view3d.aimCamera({ x: state.fly.x, y: state.fly.y, z: state.fly.z }, flyDirection());
      return;
    }
    const eye = orbitEye();
    view3d.aimCamera(eye, { x: -eye.x, y: -eye.y, z: -eye.z });
  }

  /** Creates the renderer on the first 3D visit; later visits reuse it. */
  async function ensure3d() {
    if (view3d) return view3d;
    if (view3dPending) return view3dPending;
    view3dPending = (async () => {
      try {
        view3d = await createScene3dView(dom.canvas3d, { loadModel: callbacks.loadModel });
        view3dSignature = '';
        sync3d(true);
        return view3d;
      } catch (error) {
        view3dPending = null;
        callbacks.status(`The 3D view could not start: ${error.message}`, true);
        throw error;
      }
    })();
    return view3dPending;
  }

  /** Only one canvas is visible at a time; the 3D one starts its renderer on demand. */
  function showViewport() {
    if (dom.canvas) dom.canvas.hidden = state.view3d;
    if (dom.canvas3d) dom.canvas3d.hidden = !state.view3d;
    view3d?.setActive(state.view3d && !dom.panel?.hidden);
    if (!state.view3d) return;
    ensure3d().then(() => { sync3d(true); render3d(); }).catch(() => {});
  }

  function render3d(dt = 0) {
    if (!view3d || dom.canvas3d?.hidden) return;
    aimViewport();
    view3d.render(dt);
  }

  /** Rebuilds the drawn scene when the data changed; a plain camera move only redraws. */
  let view3dSignature = '';
  function sync3d(force = false) {
    const current = scene();
    if (!view3d || !current) return;
    const signature = `${current.id}\u0000${JSON.stringify(current.entities)}\u0000${JSON.stringify(current.joints || [])}`
      + `\u0000${JSON.stringify(callbacks.shaders?.() || [])}`;
    if (!force && signature === view3dSignature) return;
    view3dSignature = signature;
    view3d.setScene(current.entities, callbacks.assets() || [], current.joints || [],
      callbacks.shaders?.() || [], callbacks.actors?.() || []);
    view3d.select(state.selection, [...state.selectedIds]);
    view3d.setTool(state.tool);
    render3d();
  }

  /* --------------------------------------------------------------- artwork */

  // Sprite pictures and model previews are decoded once per asset; both views draw them,
  // which is what makes assigning an asset visibly change the node.
  const artworkImages = new Map();

  function artworkImage(src) {
    if (!src) return null;
    let record = artworkImages.get(src);
    if (!record) {
      record = { image: new Image(), ready: false };
      record.image.addEventListener('load', () => {
        record.ready = true;
        if (!dom.panel?.hidden) draw();
      });
      record.image.src = src;
      artworkImages.set(src, record);
    }
    return record.ready ? record.image : null;
  }

  function artworkOf(entity) {
    return sceneArtwork(entity, callbacks.assets?.() || []);
  }

  function centerView() {
    const current = scene();
    if (!current) return;
    // Frame the whole scene from outside: the orbit camera sits back from the largest
    // extent, so opening a scene never starts inside a node.
    const spread = Math.max(...current.entities.map(entity => Math.max(Math.abs(entity.x), Math.abs(entity.y))), 128);
    state.orbitDistance = Math.max(240, Math.min(4000, spread * 2.6));
    frameFlyFromOrbit();
    updateZoomLabel();
    const origin = sceneOrigin(current);
    state.panX = origin.x; state.panY = origin.y;
    const bounds = sceneBounds(current);
    const width = Math.max(GRID * 8, bounds.maxX - bounds.minX + GRID * 4);
    const height = Math.max(GRID * 8, bounds.maxY - bounds.minY + GRID * 4);
    const canvas = dom.canvas;
    if (canvas?.clientWidth) state.zoom = Math.min(2, Math.max(.15, Math.min(canvas.clientWidth / width, canvas.clientHeight / height)));
    updateZoomLabel();
  }

  function updateZoomLabel() {
    if (!dom.zoom) return;
    dom.zoom.textContent = !state.view3d ? `${Math.round(state.zoom * 100)}%`
      : state.camera === 'fly' ? `3D fly ${Math.round(state.fly.speed)}u/s`
        : `3D orbit ${Math.round(state.orbitDistance)}u`;
  }

  function draw() {
    const canvas = dom.canvas;
    if (!canvas) return;
    const overlay = document.getElementById('scene-marquee');
    const marquee = state.view3d && state.drag?.kind === 'marquee' ? state.drag : null;
    overlay.hidden = !marquee;
    if (marquee) {
      overlay.style.left = `${Math.min(marquee.start.x, marquee.end.x)}px`;
      overlay.style.top = `${Math.min(marquee.start.y, marquee.end.y)}px`;
      overlay.style.width = `${Math.abs(marquee.end.x - marquee.start.x)}px`;
      overlay.style.height = `${Math.abs(marquee.end.y - marquee.start.y)}px`;
    }
    const ratio = Math.min(2, globalThis.devicePixelRatio || 1);
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const sceneNow = scene();
    if (state.view3d) {
      // The 3D tab is a real renderer on its own canvas; this one only clears.
      empty(!sceneNow?.entities.length);
      render3d();
      return;
    }
    // Godot's 2D view: a dot grid on a dark background, grid lines strengthening.
    ctx.fillStyle = '#1f2024';
    ctx.fillRect(0, 0, width, height);
    const { zoom } = view();
    if (state.grid) {
      const step = GRID * zoom;
      if (step > 3) {
        const offset = sceneToScreen({ x: 0, y: 0 });
        ctx.strokeStyle = '#2b2d33';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = offset.x % step; x < width; x += step) { ctx.moveTo(Math.round(x) + .5, 0); ctx.lineTo(Math.round(x) + .5, height); }
        for (let y = offset.y % step; y < height; y += step) { ctx.moveTo(0, Math.round(y) + .5); ctx.lineTo(width, Math.round(y) + .5); }
        ctx.stroke();
        ctx.strokeStyle = '#3b3f48';
        ctx.beginPath();
        const big = step * 4;
        for (let x = offset.x % big; x < width; x += big) { ctx.moveTo(Math.round(x) + .5, 0); ctx.lineTo(Math.round(x) + .5, height); }
        for (let y = offset.y % big; y < height; y += big) { ctx.moveTo(0, Math.round(y) + .5); ctx.lineTo(width, Math.round(y) + .5); }
        ctx.stroke();
      }
    }
    const current = scene();
    if (!current) {
      empty(true);
      return;
    }
    empty(!current.entities.length);
    // Scene origin marker, so absolute coordinates stay readable.
    const origin = sceneToScreen({ x: 0, y: 0 });
    ctx.strokeStyle = '#4a4f5a'; ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(origin.x - 8, origin.y); ctx.lineTo(origin.x + 8, origin.y);
    ctx.moveTo(origin.x, origin.y - 8); ctx.lineTo(origin.x, origin.y + 8);
    ctx.stroke();

    const bounds = sceneBounds(current);
    const min = sceneToScreen({ x: bounds.minX - GRID, y: bounds.minY - GRID });
    const max = sceneToScreen({ x: bounds.maxX + GRID, y: bounds.maxY + GRID });
    if (current.entities.length) {
      ctx.strokeStyle = '#3d4250'; ctx.setLineDash([4, 4]);
      ctx.strokeRect(min.x, min.y, max.x - min.x, max.y - min.y);
      ctx.setLineDash([]);
    }

    const size = Math.max(12, GRID * zoom * .8);
    for (const entity of current.entities) {
      const point = sceneToScreen(entity);
      const parent = entity.parentId ? current.entities.find(item => item.id === entity.parentId) : null;
      if (parent) {
        const from = sceneToScreen(parent);
        ctx.strokeStyle = 'rgba(212,194,142,.35)';
        ctx.beginPath(); ctx.moveTo(from.x, from.y); ctx.lineTo(point.x, point.y); ctx.stroke();
      }
    }
    // Joints are drawn as a dashed link through their anchor, so a hinge is visible.
    for (const joint of current.joints || []) {
      const first = current.entities.find(entity => entity.id === joint.a);
      const second = current.entities.find(entity => entity.id === joint.b);
      const anchor = sceneToScreen({ x: joint.anchor?.x ?? 0, y: joint.anchor?.y ?? 0 });
      ctx.strokeStyle = 'rgba(120,214,255,.85)';
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      if (first) { const from = sceneToScreen(first); ctx.moveTo(from.x, from.y); ctx.lineTo(anchor.x, anchor.y); }
      if (second) { const to = sceneToScreen(second); ctx.moveTo(anchor.x, anchor.y); ctx.lineTo(to.x, to.y); }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#78d6ff';
      ctx.beginPath(); ctx.arc(anchor.x, anchor.y, 3, 0, Math.PI * 2); ctx.fill();
    }
    for (const entity of current.entities) {
      const selected = state.selectedIds.has(entity.id);
      const point = sceneToScreen(entity);
      if (point.x < -size || point.y < -size || point.x > width + size || point.y > height + size) continue;
      const picture = artworkImage(artworkOf(entity)?.src);
      if (entity.collision) {
        // A generated shape is drawn only when its own switch is on, which is what Godot's
        // "Visible Collision Shapes" debug option does for every shape at once.
        if (entity.collision.show) {
          const width = Math.max(4, entity.collision.width * zoom), depth = Math.max(4, entity.collision.depth * zoom);
          ctx.save();
          ctx.translate(point.x, point.y);
          ctx.rotate((entity.angle || 0) * Math.PI / 180);
          ctx.strokeStyle = COLLISION_COLOR;
          ctx.lineWidth = selected ? 2 : 1;
          ctx.setLineDash([6, 4]);
          ctx.strokeRect(-width / 2, -depth / 2, width, depth);
          ctx.setLineDash([]);
          ctx.restore();
        }
        ctx.strokeStyle = selected ? '#ffffff' : COLLISION_COLOR;
        ctx.lineWidth = selected ? 2 : 1;
        const half = Math.max(3, size / 4);
        ctx.strokeRect(point.x - half, point.y - half, half * 2, half * 2);
      } else if (entity.panel) {
        // Top-down a panel reads as a translucent strip as wide as the slab.
        const panelWidth = Math.max(4, entity.panel.width * zoom);
        const panelDepth = Math.max(3, (entity.panel.thickness || 2) * zoom);
        const radians = (Number(entity.angle) || 0) * Math.PI / 180;
        ctx.save();
        ctx.translate(point.x, point.y);
        ctx.rotate(radians);
        ctx.globalAlpha = Math.max(.15, Math.min(1, entity.panel.opacity ?? .35));
        ctx.fillStyle = entity.panel.color || '#d7e8f2';
        ctx.fillRect(-panelWidth / 2, -panelDepth / 2, panelWidth, panelDepth);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = selected ? '#ffffff' : 'rgba(215,232,242,.7)';
        ctx.lineWidth = selected ? 2 : 1;
        ctx.strokeRect(-panelWidth / 2, -panelDepth / 2, panelWidth, panelDepth);
        ctx.restore();
      } else if (entity.mesh || entity.spritePlane || entity.projector || entity.terminal) {
        const volume = sceneNodeDimensions(entity);
        const width = Math.max(6, volume.width * zoom), depth = Math.max(6, volume.depth * zoom);
        ctx.save(); ctx.translate(point.x, point.y); ctx.rotate((entity.angle || 0) * Math.PI / 180);
        ctx.fillStyle = entity.mesh?.color || entity.terminal?.background || '#567ba2';
        ctx.fillRect(-width / 2, -depth / 2, width, depth);
        ctx.strokeStyle = selected ? '#fff' : '#a9c5e0';
        ctx.lineWidth = selected ? 2 : 1;
        ctx.strokeRect(-width / 2, -depth / 2, width, depth);
        ctx.restore();
      } else if (picture) {
        // A sprite or model preview drawn at its real world size in the top-down view.
        const art = artworkOf(entity);
        const drawnWidth = Math.max(6, art.width * zoom), drawnHeight = Math.max(6, art.height * zoom);
        ctx.globalAlpha = .95;
        ctx.drawImage(picture, point.x - drawnWidth / 2, point.y - drawnHeight / 2, drawnWidth, drawnHeight);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = selected ? '#ffffff' : 'rgba(20,20,20,.65)';
        ctx.lineWidth = selected ? 2 : 1;
        ctx.strokeRect(point.x - drawnWidth / 2, point.y - drawnHeight / 2, drawnWidth, drawnHeight);
      } else {
        ctx.fillStyle = `${entityColors[entity.type] || '#a6a4bc'}cc`;
        ctx.strokeStyle = selected ? '#ffffff' : '#1b1c20';
        ctx.lineWidth = selected ? 2 : 1;
        ctx.beginPath();
        if (entity.type === 'light') {
          ctx.arc(point.x, point.y, size / 2, 0, Math.PI * 2);
        } else {
          ctx.rect(point.x - size / 2, point.y - size / 2, size, size);
        }
        ctx.fill(); ctx.stroke();
      }
      // Facing tick, so rotation is visible without opening the inspector.
      const angle = noseAngle(entity) * Math.PI / 180;
      ctx.strokeStyle = 'rgba(20,20,20,.9)';
      ctx.beginPath();
      ctx.moveTo(point.x, point.y);
      ctx.lineTo(point.x + Math.cos(angle) * size, point.y + Math.sin(angle) * size);
      ctx.stroke();
      if (zoom > .55 || selected) {
        ctx.fillStyle = selected ? '#ffffff' : '#c9ccd4';
        ctx.font = '11px "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(entity.name, point.x, point.y - size / 2 - 4, Math.max(60, 140 * zoom));
      }
      if (entity.area) {
        const radius = Math.max(entity.area.width || 0, entity.area.radius * 2 || 0) / 2 * zoom;
        ctx.strokeStyle = 'rgba(255,193,116,.6)';
        ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.arc(point.x, point.y, Math.max(4, radius), 0, Math.PI * 2); ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    drawTransformHandles();
    if (state.drag?.kind === 'marquee') {
      const { start, end } = state.drag;
      ctx.fillStyle = 'rgba(126, 181, 222, .18)';
      ctx.strokeStyle = '#7fe6ff';
      ctx.lineWidth = 1;
      ctx.fillRect(start.x, start.y, end.x - start.x, end.y - start.y);
      ctx.strokeRect(start.x, start.y, end.x - start.x, end.y - start.y);
    }
  }

  function empty(show) {
    if (dom.empty) dom.empty.hidden = !show;
  }

  function pickAt(event) {
    const current = scene();
    if (!current) return null;
    const rect = activeCanvas().getBoundingClientRect();
    const local = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    if (state.view3d) {
      // The renderer answers with the node its ray hit, so what is picked is what is drawn.
      const hit = view3d?.pickNode(event.clientX, event.clientY);
      return hit ? current.entities.find(entity => entity.id === hit.id) || null : null;
    }
    const point = worldToScene(local);
    const reach = Math.max(GRID * .6, 10 / state.zoom);
    let best = null, bestDistance = Infinity;
    for (const entity of current.entities) {
      const distance = Math.hypot(entity.x - point.x, entity.y - point.y);
      const size = sceneNodeDimensions(entity), art = artworkOf(entity);
      const angle = -(entity.angle || 0) * Math.PI / 180;
      const dx = point.x - entity.x, dy = point.y - entity.y;
      const localX = dx * Math.cos(angle) - dy * Math.sin(angle), localY = dx * Math.sin(angle) + dy * Math.cos(angle);
      const within = Math.abs(localX) <= Math.max(reach, (size?.width || art?.width || 0) / 2)
        && Math.abs(localY) <= Math.max(reach, (size?.depth || art?.height || 0) / 2);
      if (within && distance <= bestDistance) { best = entity; bestDistance = distance; }
    }
    return best;
  }

  function blueprintHandles() {
    const node = selectedObject();
    if (!node || state.tool === 'select') return [];
    const origin = sceneToScreen(node), volume = sceneNodeDimensions(node);
    if (state.tool === 'form' && !volume) return [];
    const handles = state.tool === 'form'
      ? [['x', 1, (volume.width / 2) * state.zoom + 16, 0],
        ['x', -1, -volume.width / 2 * state.zoom - 16, 0],
        ['y', 1, 0, volume.depth / 2 * state.zoom + 16],
        ['y', -1, 0, -volume.depth / 2 * state.zoom - 16]]
      : [['x', 1, 70, 0], ['y', 1, 0, 70]];
    const angle = state.tool === 'form' ? (node.angle || 0) * Math.PI / 180 : 0;
    return handles.map(([axis, side, x, y]) => ({ axis, side,
      x: origin.x + x * Math.cos(angle) - y * Math.sin(angle),
      y: origin.y + x * Math.sin(angle) + y * Math.cos(angle) }));
  }

  function drawTransformHandles() {
    const node = selectedObject(), ctx = dom.canvas?.getContext('2d');
    if (!node || !ctx || state.view3d || state.tool === 'select') return;
    const origin = sceneToScreen(node), handles = blueprintHandles();
    ctx.save(); ctx.lineWidth = 2;
    if (state.tool === 'rotate') {
      ctx.strokeStyle = '#5a8cf0'; ctx.beginPath(); ctx.arc(origin.x, origin.y, 56, 0, Math.PI * 2); ctx.stroke();
    } else for (const handle of handles) {
      ctx.strokeStyle = handle.axis === 'x' ? '#f55252' : '#8fdc7c';
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath(); ctx.moveTo(origin.x, origin.y); ctx.lineTo(handle.x, handle.y); ctx.stroke();
      ctx.fillRect(handle.x - 5, handle.y - 5, 10, 10);
      ctx.fillText(handle.axis.toUpperCase(), handle.x + 8, handle.y - 8);
    }
    ctx.restore();
    dom.canvas.dataset.transformMode = state.tool;
    dom.canvas.dataset.gizmoOrigin = `${Math.round(origin.x)},${Math.round(origin.y)}`;
    dom.canvas.dataset.gizmoTips = handles.map(handle => `${handle.axis}:${Math.round(handle.x)},${Math.round(handle.y)}`).join(';');
  }

  function blueprintHandle(event) {
    const node = selectedObject();
    if (!node || state.tool === 'select') return null;
    const point = localPoint(event), centre = sceneToScreen(node);
    if (state.tool === 'rotate' && Math.abs(Math.hypot(point.x - centre.x, point.y - centre.y) - 56) < 10) return { axis: 'z' };
    return blueprintHandles().find(handle => Math.hypot(point.x - handle.x, point.y - handle.y) < 12) || null;
  }

  function setTransformTool(tool) {
    cancelTransform();
    state.tool = tool;
    for (const button of document.querySelectorAll('[data-scene-transform]')) {
      const on = button.dataset.sceneTransform === tool;
      button.classList.toggle('active', on); button.setAttribute('aria-pressed', String(on));
    }
    view3d?.setTool(tool);
    draw();
  }

  function cancelTransform() {
    if (state.drag?.kind !== 'transform') return;
    state.drag = null; previewScene = null;
    if (dom.transformReadout) dom.transformReadout.hidden = true;
    sync3d(true); renderInspector(); draw();
  }
  function cancelMarquee() {
    if (!['pendingMarquee', 'marquee'].includes(state.drag?.kind)) return;
    const { previous, primary } = state.drag;
    state.drag = null;
    setNodeSelection(previous, primary);
  }

  function nodeBounds2d(entity) {
    const point = sceneToScreen(entity), { zoom } = view();
    let width, depth, angle = 0;
    if (entity.panel) {
      width = Math.max(4, entity.panel.width * zoom);
      depth = Math.max(3, (entity.panel.thickness || 2) * zoom);
      angle = (Number(entity.angle) || 0) * Math.PI / 180;
    } else if (entity.mesh || entity.spritePlane || entity.projector || entity.terminal) {
      const volume = sceneNodeDimensions(entity);
      width = Math.max(6, volume.width * zoom);
      depth = Math.max(6, volume.depth * zoom);
      angle = (Number(entity.angle) || 0) * Math.PI / 180;
    } else if (artworkImage(artworkOf(entity)?.src)) {
      const art = artworkOf(entity);
      width = Math.max(6, art.width * zoom);
      depth = Math.max(6, art.height * zoom);
    } else {
      width = depth = Math.max(12, GRID * zoom * .8);
    }
    const halfWidth = (Math.abs(Math.cos(angle)) * width + Math.abs(Math.sin(angle)) * depth) / 2;
    const halfDepth = (Math.abs(Math.sin(angle)) * width + Math.abs(Math.cos(angle)) * depth) / 2;
    return { id: entity.id, left: point.x - halfWidth, right: point.x + halfWidth,
      top: point.y - halfDepth, bottom: point.y + halfDepth };
  }

  function beginNodeTransform(event, id, handle) {
    const baseline = structuredClone(scene()), node = baseline.entities.find(item => item.id === id);
    const centre = sceneToScreen(node);
    state.drag = { kind: 'transform', id, ids: [...state.selectedIds], mode: state.tool, baseline, handle,
      moved: false, startX: event.clientX, startY: event.clientY,
      centre: { x: centre.x + activeCanvas().getBoundingClientRect().left,
        y: centre.y + activeCanvas().getBoundingClientRect().top },
      ground: state.view3d && !handle ? view3d?.groundPoint(event.clientX, event.clientY) : null,
      spatial: state.view3d && handle ? view3d?.beginTransform(event.clientX, event.clientY, handle) : null };
  }

  function previewTransform(event, drag) {
    const dx = event.clientX - drag.startX, dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    let delta;
    if (drag.spatial) delta = view3d.transformDelta(drag.spatial, event.clientX, event.clientY);
    else {
      const from = Math.atan2(drag.startY - drag.centre.y, drag.startX - drag.centre.x);
      const to = Math.atan2(event.clientY - drag.centre.y, event.clientX - drag.centre.x);
      const axis = drag.handle?.axis;
      const yaw = drag.mode === 'form' ? (drag.baseline.entities.find(node => node.id === drag.id)?.angle || 0) * Math.PI / 180 : 0;
      const localX = dx * Math.cos(yaw) + dy * Math.sin(yaw), localY = -dx * Math.sin(yaw) + dy * Math.cos(yaw);
      const amount = (axis === 'y' ? localY : localX) / state.zoom;
      delta = { x: axis === 'y' ? 0 : dx / state.zoom, y: axis === 'x' ? 0 : dy / state.zoom,
        angle: Math.atan2(Math.sin(to - from), Math.cos(to - from)) * 180 / Math.PI,
        scale: Math.max(.02, 1 + (axis === 'y' ? dy : dx) / 70),
        axis: axis || (drag.mode === 'form' ? 'x' : undefined), side: drag.handle?.side ?? 1, amount };
      if (state.view3d && drag.ground) {
        const point = view3d.groundPoint(event.clientX, event.clientY);
        if (!point) return;
        delta.x = point.x - drag.ground.x; delta.y = point.y - drag.ground.y;
      }
    }
    delta.symmetric = event.shiftKey;
    if (drag.mode === 'rotate' && !event.ctrlKey) {
      const root = drag.baseline.entities.find(node => node.id === drag.id);
      const axis = delta.axis || 'z';
      delta.angle = rotationDetent(delta.angle, axis === 'z' ? root.angle || 0
        : root.modelTilt?.[axis === 'x' ? 'pitch' : 'roll'] || 0);
    }
    const draft = structuredClone(drag.baseline);
    try { transformSceneNodes(draft, drag.baseline, drag.id, drag.mode, delta,
      state.snap && !event.ctrlKey && !(drag.mode === 'move' && event.altKey) ? GRID : 0, drag.ids); }
    catch (error) { cancelTransform(); callbacks.status(error.message, true); return; }
    previewScene = draft;
    const node = draft.entities.find(item => item.id === drag.id);
    if (node && dom.transformReadout) {
      const number = value => Math.round(value * 100) / 100;
      const dimensions = sceneNodeDimensions(node);
      dom.transformReadout.textContent = drag.mode === 'rotate'
        ? `Rotate ${number(delta.angle || 0)}°`
        : drag.mode === 'move'
          ? `Position ${number(node.x)}, ${number(node.y)}, ${number(node.z ?? node.elevation ?? 0)}`
          : dimensions
            ? `Size ${number(dimensions.width)} × ${number(dimensions.depth)} × ${number(dimensions.height)}`
            : `Scale ${number((delta.scale ?? 1) * 100)}%`;
      dom.transformReadout.hidden = false;
    }
    sync3d(); draw();
  }

  function localPoint(event) {
    const rect = activeCanvas().getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  /** The scene point a drop lands on: the floor the ray hit in 3D, the grid in 2D. */
  function dropPointAt(event) {
    const point = state.view3d ? view3d?.groundPoint(event.clientX, event.clientY) : worldToScene(localPoint(event));
    if (!point) return null;
    const snap = value => state.snap ? Math.round(value / GRID) * GRID : Math.round(value);
    return { x: snap(point.x), y: snap(point.y) };
  }

  function bindCanvas() {
    if (dom.canvas) bindCanvasElement(dom.canvas);
    if (dom.canvas3d) bindCanvasElement(dom.canvas3d);
  }

  function bindCanvasElement(canvas) {
    canvas.addEventListener('pointerdown', event => {
      const current = scene();
      if (!current) return;
      canvas.focus();
      if (event.button === 0 && (event.ctrlKey || event.metaKey)) {
        if (state.view3d && !view3d) { callbacks.status('The 3D scene is still loading', true); return; }
        const point = localPoint(event);
        state.drag = { kind: 'pendingMarquee', start: point, end: point, hit: pickAt(event)?.id || null,
          additive: event.shiftKey, previous: [...state.selectedIds], primary: state.selection, bounds: null };
        canvas.setPointerCapture(event.pointerId);
        return;
      }
      if (event.button === 0 && (!event.altKey || state.view3d && state.tool === 'move')) {
        const handle = state.view3d ? view3d?.hitHandle(event.clientX, event.clientY) : blueprintHandle(event);
        if (handle && selectedObject()) {
          beginNodeTransform(event, selectedObject().id, handle);
          canvas.setPointerCapture(event.pointerId);
          return;
        }
      }
      if (state.view3d) {
        if (event.button === 1 || event.button === 0 && event.altKey && !(state.tool === 'move' && pickAt(event))) {
          setCameraMode('orbit');
          state.drag = { kind: 'orbit', startX: event.clientX, startY: event.clientY,
            yaw: state.orbitYaw, pitch: state.orbitPitch, distance: state.orbitDistance, moved: false };
          canvas.setPointerCapture(event.pointerId);
          return;
        }
        // Hit a node and drag it along the ground, otherwise move the camera. The fly
        // camera looks around on a right drag; the orbit camera dollies on one. Either
        // way a right click that does not move opens the node menu.
        const hit = event.button === 2 ? null : pickAt(event);
        const right = event.button === 2;
        state.drag = hit
          ? null
          : state.camera === 'fly'
            ? { kind: right ? 'look' : 'none', startX: event.clientX, startY: event.clientY,
              yaw: state.fly.yaw, pitch: state.fly.pitch, moved: false }
            : { kind: right ? 'dolly' : 'orbit', startX: event.clientX, startY: event.clientY,
              yaw: state.orbitYaw, pitch: state.orbitPitch, distance: state.orbitDistance, moved: false };
        canvas.setPointerCapture(event.pointerId);
        if (hit) {
          const additive = event.ctrlKey || event.metaKey || event.shiftKey;
          select(hit.id, { additive, keepSet: true });
          if (additive) return;
          if (state.tool !== 'select') beginNodeTransform(event, hit.id, null);
        }
        return;
      }
      if (event.button === 2) {
        state.drag = { kind: 'menu', startX: event.clientX, startY: event.clientY, moved: false };
        canvas.setPointerCapture(event.pointerId);
        return;
      }
      if (event.button === 1 || (event.button === 0 && event.altKey)) {
        state.drag = { kind: 'pan', startX: event.clientX, startY: event.clientY, panX: state.panX, panY: state.panY };
        canvas.setPointerCapture(event.pointerId);
        return;
      }
      const hit = pickAt(event);
      if (!hit) { select(current.id); return; }
      const additive = event.ctrlKey || event.metaKey || event.shiftKey;
      select(hit.id, { additive, keepSet: true });
      if (additive) return;
      if (state.tool === 'select') return;
      beginNodeTransform(event, hit.id, null);
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', event => {
      const drag = state.drag;
      if (!drag) { if (state.view3d) view3d?.hitHandle(event.clientX, event.clientY); return; }
      if (drag.kind === 'pendingMarquee' || drag.kind === 'marquee') {
        const point = localPoint(event);
        if (drag.kind === 'pendingMarquee' && Math.hypot(point.x - drag.start.x, point.y - drag.start.y) < 40) return;
        drag.kind = 'marquee';
        drag.end = point;
        if (!drag.bounds) drag.bounds = state.view3d ? view3d.nodeScreenBounds() : scene().entities.map(nodeBounds2d);
        const left = Math.min(drag.start.x, point.x), right = Math.max(drag.start.x, point.x);
        const top = Math.min(drag.start.y, point.y), bottom = Math.max(drag.start.y, point.y);
        const hits = drag.bounds.filter(box => box.right >= left && box.left <= right
          && box.bottom >= top && box.top <= bottom).map(box => box.id);
        state.selectedIds = new Set(drag.additive ? [...drag.previous, ...hits] : hits);
        state.selection = state.selectedIds.has(drag.primary) ? drag.primary : [...state.selectedIds][0] || scene().id;
        markSelectedRows();
        view3d?.select(state.selection, [...state.selectedIds]);
        draw();
        return;
      }
      if (drag.kind === 'transform') { previewTransform(event, drag); return; }
      if (drag.kind === 'menu') {
        if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) >= 3) drag.moved = true;
        return;
      }
      if (drag.kind === 'look') {
        const dx = event.clientX - drag.startX, dy = event.clientY - drag.startY;
        if (!drag.moved && Math.hypot(dx, dy) < 3) return;
        drag.moved = true;
        state.fly.yaw = drag.yaw + dx * .003;
        state.fly.pitch = Math.max(-1.48, Math.min(1.48, drag.pitch - dy * .003));
        draw();
        return;
      }
      if (drag.kind === 'orbit' || drag.kind === 'dolly') {
        const dx = event.clientX - drag.startX, dy = event.clientY - drag.startY;
        if (!drag.moved && Math.hypot(dx, dy) < 3) return;
        drag.moved = true;
        if (drag.kind === 'orbit') {
          state.orbitYaw = drag.yaw - dx * .01;
          state.orbitPitch = Math.max(-1.45, Math.min(1.45, drag.pitch + dy * .008));
        } else state.orbitDistance = Math.max(60, Math.min(4000, drag.distance * Math.exp(dy * .006)));
        draw();
        return;
      }
      if (drag.kind === 'pan') {
        state.panX = drag.panX - (event.clientX - drag.startX) / state.zoom;
        state.panY = drag.panY - (event.clientY - drag.startY) / state.zoom;
        draw();
        return;
      }
    });
    const finish = event => {
      const drag = state.drag;
      state.drag = null;
      state.keys.clear();
      if (dom.transformReadout) dom.transformReadout.hidden = true;
      if (!drag) return;
      if (drag.kind === 'pendingMarquee') {
        if (drag.hit) select(drag.hit, { additive: true });
        return;
      }
      if (drag.kind === 'marquee') {
        setNodeSelection([...state.selectedIds], state.selection);
        return;
      }
      if ((drag.kind === 'menu' || drag.kind === 'dolly' || drag.kind === 'look') && !drag.moved) { canvasMenu(event); return; }
      if ((drag.kind === 'none' || drag.kind === 'orbit') && !drag.moved) { select(scene()?.id); return; }
      if (drag.kind !== 'transform') return;
      const draft = previewScene;
      previewScene = null;
      if (!drag.moved || !draft || JSON.stringify(draft.entities) === JSON.stringify(drag.baseline.entities)) { sync3d(true); draw(); return; }
      try {
        editScene(next => {
          const ids = new Set(drag.ids.flatMap(id => sceneSubtree(next, id).map(node => node.id)));
          next.entities = next.entities.map(node => ids.has(node.id) ? structuredClone(draft.entities.find(item => item.id === node.id)) : node);
          next.joints = structuredClone(draft.joints || []);
        }, `Node ${drag.mode} updated`);
      } catch (error) { callbacks.status(error.message, true); sync3d(true); draw(); }
    };
    canvas.addEventListener('pointerup', finish);
    canvas.addEventListener('pointercancel', () => { cancelTransform(); cancelMarquee(); state.drag = null; });
    canvas.addEventListener('contextmenu', event => event.preventDefault());
    canvas.addEventListener('wheel', event => {
      event.preventDefault();
      if (state.view3d) {
        if (state.camera === 'fly') {
          state.fly.speed = Math.max(16, Math.min(8192, state.fly.speed * Math.exp(-event.deltaY * .001)));
        } else state.orbitDistance = Math.max(60, Math.min(4000, state.orbitDistance * Math.exp(event.deltaY * .0015)));
        updateZoomLabel();
        draw();
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const before = worldToScene({ x: event.clientX - rect.left, y: event.clientY - rect.top });
      state.zoom = Math.min(4, Math.max(.1, state.zoom * Math.exp(-event.deltaY * .0015)));
      const after = worldToScene({ x: event.clientX - rect.left, y: event.clientY - rect.top });
      state.panX += before.x - after.x;
      state.panY += before.y - after.y;
      updateZoomLabel();
      draw();
    }, { passive: false });
  }

  /** WASD/QE walking for the fly camera, with the same speeds the layout view uses. */
  function moveFly(dt) {
    const keys = state.keys;
    const walk = Number(keys.has('KeyW')) - Number(keys.has('KeyS'));
    const strafe = Number(keys.has('KeyD')) - Number(keys.has('KeyA'));
    const lift = Number(keys.has('KeyE')) - Number(keys.has('KeyQ'));
    if (!walk && !strafe && !lift) return false;
    const forward = flyDirection();
    // Screen right in map space is (-forward.y, forward.x), so strafing never tilts and
    // D walks right on screen instead of left.
    const right = { x: -forward.y, y: forward.x, z: 0 };
    const rightLength = Math.hypot(right.x, right.y) || 1;
    const motion = {
      x: forward.x * walk + right.x / rightLength * strafe,
      y: forward.y * walk + right.y / rightLength * strafe,
      z: forward.z * walk + lift,
    };
    const length = Math.hypot(motion.x, motion.y, motion.z);
    if (!length) return false;
    // Q/E lift along world up, and Shift is the same four-times boost the layout view has.
    const speed = state.fly.speed * Math.min(dt, .05)
      * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 4 : 1);
    state.fly.x += motion.x / length * speed;
    state.fly.y += motion.y / length * speed;
    state.fly.z += motion.z / length * speed;
    return true;
  }

  function bindCameraKeys() {
    const moving = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ShiftLeft', 'ShiftRight'];
    // Both canvases take the keys, because either one can be the visible viewport.
    for (const canvas of [dom.canvas, dom.canvas3d]) {
      if (!canvas) continue;
      canvas.addEventListener('keydown', keyEvent => {
        if ((keyEvent.key === 'Escape' || (keyEvent.ctrlKey || keyEvent.metaKey) && keyEvent.key.toLowerCase() === 'z')
          && ['pendingMarquee', 'marquee'].includes(state.drag?.kind)) {
          keyEvent.preventDefault(); keyEvent.stopPropagation(); cancelMarquee(); return;
        }
        if ((keyEvent.ctrlKey || keyEvent.metaKey) && !keyEvent.shiftKey
          && ['a', 'i'].includes(keyEvent.key.toLowerCase())) {
          keyEvent.preventDefault(); keyEvent.stopPropagation();
          selectNodeSet(keyEvent.key.toLowerCase() === 'i');
          return;
        }
        if (keyEvent.key === 'Escape' || ((keyEvent.ctrlKey || keyEvent.metaKey) && keyEvent.key.toLowerCase() === 'z' && state.drag?.kind === 'transform')) {
          keyEvent.preventDefault(); keyEvent.stopPropagation(); cancelTransform(); return;
        }
        const tool = { KeyQ: 'select', KeyW: 'move', KeyE: 'rotate', KeyR: 'scale', KeyT: 'form' }[keyEvent.code];
        if (tool && !keyEvent.ctrlKey && !keyEvent.metaKey && !['look', 'dolly'].includes(state.drag?.kind)) {
          keyEvent.preventDefault(); setTransformTool(tool); return;
        }
        if (!['look', 'dolly'].includes(state.drag?.kind)) return;
        if (!moving.includes(keyEvent.code)) return;
        keyEvent.preventDefault();
        state.keys.add(keyEvent.code);
      });
      canvas.addEventListener('keyup', keyEvent => state.keys.delete(keyEvent.code));
      canvas.addEventListener('blur', () => { state.keys.clear(); cancelTransform(); cancelMarquee(); });
    }
    window.addEventListener('blur', () => { state.keys.clear(); cancelTransform(); cancelMarquee(); });
  }

  /* --------------------------------------------------------------- artwork */

  /** Visually points a node at an asset; the shared helper drops the other artwork kind. */
  function assignNodeAsset(nodeId, assetId) {
    const asset = (callbacks.assets() || []).find(candidate => candidate.id === assetId);
    if (!asset) { callbacks.status('That asset is no longer part of this project', true); return; }
    try {
      let message = 'Asset assigned';
      editScene(next => { message = setSceneObjectAsset(next, nodeId, asset); }, `Asset ${asset.name} assigned`);
      callbacks.status(message);
    } catch (error) { callbacks.status(error.message, true); }
  }

  /** The collider a node gets when physics is switched on for it. */
  function defaultBody(body) {
    return { body, shape: 'box', width: 32, height: 32, depth: 32, radius: 16, mass: 1,
      friction: .7, restitution: 0, sensor: false, lockRotation: false };
  }

  /** Gives an object a rigid body, which a joint needs on both of its sides. */
  function ensureBody(entity, body) {
    if (entity.physics && entity.physics.body !== 'none') return;
    entity.physics = defaultBody(body);
  }

  function editJoint(id, fn, message) {
    try {
      editScene(next => {
        const joint = (next.joints || []).find(candidate => candidate.id === id);
        if (!joint) throw new Error('That joint no longer exists');
        fn(joint, next);
      }, message || 'Joint updated');
    } catch (error) { callbacks.status(error.message, true); }
  }

  function removeJoint(id) {
    try {
      editScene(next => { next.joints = (next.joints || []).filter(joint => joint.id !== id); }, 'Joint removed');
    } catch (error) { callbacks.status(error.message, true); }
  }

  /**
   * Joins two nodes: the node being edited becomes the moving part and the other one the
   * mount, so a hinge or a slider swings the thing the user picked.
   */
  function connectNode(firstId, secondId, type = 'revolute') {
    const current = scene();
    if (!current) return;
    if (keyEvent.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    const first = current.entities.find(entity => entity.id === firstId);
    const second = current.entities.find(entity => entity.id === secondId);
    if (!first || !second) { callbacks.status('Pick two nodes to connect', true); return; }
    try {
      editScene(next => {
        const mover = next.entities.find(entity => entity.id === firstId);
        const mount = next.entities.find(entity => entity.id === secondId);
        ensureBody(mount, 'fixed');
        ensureBody(mover, 'dynamic');
        next.joints ||= [];
        next.joints.push(newJoint({ type, a: firstId, b: secondId, anchor: jointAnchorBetween(mover, mount) }));
      }, `Joint between ${first.name} and ${second.name}`);
      callbacks.status(`Joint added: ${first.name} ↔ ${second.name}`);
    } catch (error) { callbacks.status(error.message, true); }
  }

  /**
   * A plastic strip curtain: one thin, translucent, rigid slab per strip, each hanging
   * from a ball socket at its top edge, so walking into it pushes the strips aside.
   */
  function addCurtain(point = null) {
    const current = scene();
    if (!current) return;
    const at = point || (state.view3d
      ? { x: Math.round(state.fly.x), y: Math.round(state.fly.y) }
      : worldToScene({ x: activeCanvas().clientWidth / 2, y: activeCanvas().clientHeight / 2 }));
    const strips = curtainStrips({
      x: state.snap ? Math.round(at.x / GRID) * GRID : Math.round(at.x),
      y: state.snap ? Math.round(at.y / GRID) * GRID : Math.round(at.y),
      width: 320, height: 192, stripWidth: 30, gap: 6,
    });
    if (current.entities.length + strips.length > MAX_SCENE_ENTITIES) {
      callbacks.status(`A curtain needs ${strips.length} nodes and the scene is almost full`, true);
      return;
    }
    let created = [];
    try {
      editScene((next, project) => {
        next.joints ||= [];
        // Every strip carries the built-in glass effect: the sheet is what bends the
        // picture behind it, and the effect travels with the node in its `.node` file.
        const shaderId = curtainShaderId(project);
        for (const strip of strips) {
          const node = addSceneObject(next, {
            type: 'decoration', name: strip.name, x: strip.x, y: strip.y, elevation: strip.elevation,
            panel: strip.panel, physics: panelPhysics(strip.panel),
          });
          node.shaderId = shaderId;

          node.angle = strip.angle;
          // Hanging from its top edge: a ball socket lets the strip swing whichever way
          // it is pushed, which is what makes a curtain feel like a curtain.
          next.joints.push(newJoint({
            type: 'spherical', a: null, b: node.id,
            anchor: { x: strip.x, y: strip.y, z: strip.elevation + strip.panel.height },
            name: `${strip.name} hinge`,
          }));
          created.push(node.id);
        }
      }, `Plastic curtain (${strips.length} strips)`);
      callbacks.status(`Plastic curtain added: ${strips.length} rigid strips hanging from their top edge, refracting what is behind them`);
      if (created.length) select(created[0]);
    } catch (error) { callbacks.status(error.message, true); }
  }

  /** Downloads one node (with its group) as a `.node` file. */
  /**
   * Saves a node, or the whole scene when the root is selected, as a file that stands alone.
   *
   * The author is asked whether the visual script travels with it, the same question a layout
   * object's export asks, so both kinds of object leave the project the same way.
   */
  async function saveNodeFile(nodeId) {
    const current = scene();
    if (!current) return;
    const wholeScene = nodeId === current.id;
    const ids = new Set(wholeScene ? (current.entities || []).map(node => node.id) : sceneSubtree(current, nodeId).map(node => node.id));
    const events = (current.events || []).filter(event => event.ownerId && ids.has(event.ownerId)).length;
    const name = wholeScene ? current.name : current.entities.find(node => node.id === nodeId)?.name;
    const answer = await askObjectExport({ name: name || 'Node', kind: wholeScene ? 'Scene' : 'Node', events });
    if (!answer) return;
    try {
      const document = exportNodeFile(current, nodeId, {
        assets: callbacks.assets() || [], shaders: callbacks.shaders?.() || [],
        clips: callbacks.spriteClips?.() || [], eventSheets: callbacks.eventSheets?.() || [],
        eventGroups: callbacks.eventGroups?.() || [],
        includeEvents: answer.includeEvents,
      });
      const fileName = nodeFileName(document.name);
      downloadNodeFile(document, fileName);
      callbacks.status(`Saved ${fileName}${document.warnings.length ? ` (${document.warnings.join('; ')})` : ''}`);
    } catch (error) { callbacks.status(error.message, true); }
  }

  /** Asks for a `.node` file and imports it at the pointer, or at the view centre. */
  function importNodeFile(point = null) {
    const current = scene();
    if (!current) { callbacks.status('Open a scene object to import a node into', true); return; }
    const picker = el('input');
    picker.type = 'file';
    picker.accept = NODE_FILE_EXTENSION;
    picker.addEventListener('change', () => {
      const file = picker.files?.[0];
      if (!file) return;
      void file.text().then(text => {
        const document = parseNodeFile(text);
        const at = point || (state.view3d
          ? { x: state.fly.x + flyDirection().x * 128, y: state.fly.y + flyDirection().y * 128 }
          : worldToScene({ x: activeCanvas().clientWidth / 2, y: activeCanvas().clientHeight / 2 }));
        const result = callbacks.importNode(document, { x: Math.round(at.x), y: Math.round(at.y) });
        if (result?.ids?.length) select(result.root || result.ids[0]);
      }).catch(error => callbacks.status(error.message, true));
    });
    picker.click();
  }

  /** Asks which node to connect this one to, the way the scene picker asks for a number. */
  async function connectNodePrompt(entity) {
    const current = scene();
    const others = (current?.entities || []).filter(candidate => candidate.id !== entity.id);
    if (!others.length) { callbacks.status('A joint needs a second node; add one first', true); return; }
    const answer = await askText(`Connect ${entity.name} to which node?\n${others.map((item, index) => `${index + 1}. ${item.name}`).join('\n')}\n\nType a number.`, '1');
    if (!answer) return;
    const target = others[Number(answer) - 1];
    if (!target) { callbacks.status('That is not a node number', true); return; }
    connectNode(entity.id, target.id);
  }

  /** Opens the asset picker for a node, anchored at the pointer or the inspector row. */
  function pickArtworkFor(nodeId, kind, anchor) {
    const assets = callbacks.assets() || [];
    openAssetPicker({
      anchor: anchor || (() => {
        const rect = activeCanvas().getBoundingClientRect();
        return { left: rect.left + 40, top: rect.top + 40 };
      })(),
      title: kind === 'model' ? 'Choose a 3D model' : 'Choose a sprite or image',
      assets, kinds: kind === 'model' ? MODEL_KINDS : PICTURE_KINDS,
      emptyText: kind === 'model'
        ? 'No 3D models yet. Import a glTF, glb, obj or bbmodel from the Assets tab.'
        : 'No pictures yet. Import a WAD or images to get sprites.',
      onPick: asset => assignNodeAsset(nodeId, asset.id),
    });
  }

  /* -------------------------------------------------------------- dropping */

  // Assets, scene objects and layout objects are dragged into a scene with pointer
  // events, the same way the layout view takes them: a tile that contains an <img>
  // would otherwise start the browser's own image drag and lose the drop target.
  function sourceFrom(target) {
    if (!target?.closest || dom.panel?.hidden) return null;
    const tile = target.closest('#asset-list .asset-tile');
    if (tile) {
      // Buttons inside a tile are actions, not drag handles.
      if (target.closest('button, audio, input')) return null;
      if (tile.dataset.sceneId) {
        const source = (callbacks.scenes() || []).find(item => item.id === tile.dataset.sceneId);
        return source ? { kind: 'scene', id: source.id, label: `${source.name} (scene)` } : null;
      }
      const asset = (callbacks.assets() || []).find(item => item.id === tile.dataset.assetId);
      return asset ? { kind: 'asset', id: asset.id, label: `${asset.name} (${asset.kind})` } : null;
    }
    const sceneRow = target.closest('#scene-objects .scene-object-row');
    if (sceneRow?.dataset.sceneId) {
      const source = (callbacks.scenes() || []).find(item => item.id === sceneRow.dataset.sceneId);
      return source ? { kind: 'scene', id: source.id, label: `${source.name} (scene)` } : null;
    }
    const objectTile = target.closest('[data-object-id]');
    if (objectTile?.dataset.objectId) {
      const entity = (callbacks.entities?.() || []).find(item => item.id === objectTile.dataset.objectId);
      return entity ? { kind: 'object', id: entity.id, label: `${entity.name} (layout object)` } : null;
    }
    return null;
  }

  function dropTargets(event) {
    const current = scene();
    if (!current) return null;
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest('.node-row[data-node-id]');
    if (row) {
      const entity = current.entities.find(item => item.id === row.dataset.nodeId);
      if (entity) return { node: entity };
    }
    const rect = activeCanvas().getBoundingClientRect();
    const inside = event.clientX >= rect.left && event.clientX <= rect.right
      && event.clientY >= rect.top && event.clientY <= rect.bottom;
    if (!inside) return null;
    return { point: dropPointAt(event), hit: pickAt(event) };
  }

  function planDrop(target, source) {
    const current = scene();
    if (!current || !target) return { error: 'Drop it inside the scene view or on a node' };
    const node = target.node || target.hit || null;
    if (!node && !target.point) return { error: 'Aim at the floor to place it, or drop it on a node' };
    const point = target.point || { x: node.x, y: node.y };
    if (source.kind === 'asset') {
      const asset = (callbacks.assets() || []).find(item => item.id === source.id);
      if (!asset) return { error: 'That asset is no longer part of this project' };
      const use = sceneAssetUse(asset);
      if (!use) return { error: `${asset.name} is a ${asset.kind} asset; drop a picture, model, sound or video on a node` };
      if (node) return { label: `Set ${use === 'model' ? 'model' : 'sprite'} ${asset.name} on ${node.name}`, asset, nodeId: node.id };
      return { label: `Place ${asset.name} at ${point.x}, ${point.y}`, asset, point };
    }
    if (source.kind === 'scene') {
      const other = (callbacks.scenes() || []).find(item => item.id === source.id);
      if (!other) return { error: 'That scene object no longer exists' };
      if (other.id === current.id) return { error: 'A scene cannot be placed inside itself' };
      if (!other.entities.length) return { error: `${other.name} has no objects to place` };
      return { label: node ? `Nest ${other.name} under ${node.name}` : `Nest ${other.name} at ${point.x}, ${point.y}`,
        scene: other, parentId: node?.id ?? null, point };
    }
    const entity = (callbacks.entities?.() || []).find(item => item.id === source.id);
    if (!entity) return { error: 'That layout object no longer exists' };
    if (entity.type === 'player') return { error: 'A scene cannot contain the player object' };
    const instance = callbacks.layoutScene?.(entity.id);
    if (instance) return { label: `Nest ${instance.name}`, scene: instance, parentId: node?.id ?? null, point };
    return { label: node ? `Add ${entity.name} under ${node.name}` : `Add ${entity.name} at ${point.x}, ${point.y}`,
      entity, parentId: node?.id ?? null, point };
  }

  function applyDrop(plan) {
    if (plan.nodeId) { assignNodeAsset(plan.nodeId, plan.asset.id); return; }
    let created = null;
    try {
      editScene(next => {
        if (plan.asset) created = addSceneObjectFromAsset(next, plan.asset, { x: plan.point.x, y: plan.point.y });
        else if (plan.scene) created = nestScene(next, plan.scene, { x: plan.point.x, y: plan.point.y, parentId: plan.parentId }).group;
        else if (plan.entity) created = addSceneObjectFromEntity(next, plan.entity, { x: plan.point.x, y: plan.point.y, parentId: plan.parentId });
      }, plan.label);
    } catch (error) { callbacks.status(error.message, true); return; }
    if (created) select(created.id);
    callbacks.status(plan.label);
  }

  let ghost = null;
  function ghostElement() {
    if (!ghost) {
      ghost = el('div', '', 'scene-drag-ghost');
      ghost.hidden = true;
      document.body.append(ghost);
    }
    return ghost;
  }

  function showDropHint(text, isError) {
    if (!dom.hint) return;
    dom.hint.textContent = text || '';
    dom.hint.hidden = !text;
    dom.hint.classList.toggle('error', Boolean(isError));
  }

  function endDropVisuals() {
    const element = ghostElement();
    element.hidden = true;
    element.textContent = '';
    document.body.classList.remove('scene-dragging');
    showDropHint('');
    activeCanvas()?.classList.remove('scene-drop-target');
  }

  /** The click that follows a drop is the drag's, not the user's. */
  function suppressNextClick() {
    const stop = event => { event.stopPropagation(); event.preventDefault(); };
    document.addEventListener('click', stop, true);
    setTimeout(() => document.removeEventListener('click', stop, true), 0);
  }

  function bindDropping() {
    document.addEventListener('pointerdown', event => {
      if (event.button !== 0 || dom.panel?.hidden) return;
      const source = sourceFrom(event.target);
      if (!source) return;
      state.drop = { pointerId: event.pointerId, source, startX: event.clientX, startY: event.clientY, active: false };
    });
    document.addEventListener('pointermove', event => {
      const drop = state.drop;
      if (!drop || drop.pointerId !== event.pointerId) return;
      if (!drop.active) {
        if (Math.hypot(event.clientX - drop.startX, event.clientY - drop.startY) < 5) return;
        drop.active = true;
        ghostElement().hidden = false;
        document.body.classList.add('scene-dragging');
      }
      event.preventDefault();
      const element = ghostElement();
      element.textContent = drop.source.label;
      element.style.transform = `translate(${event.clientX + 14}px, ${event.clientY + 12}px)`;
      const plan = planDrop(dropTargets(event), drop.source);
      showDropHint(plan.error || plan.label, Boolean(plan.error));
      activeCanvas()?.classList.toggle('scene-drop-target', !plan.error);
    });
    document.addEventListener('pointerup', event => {
      const drop = state.drop;
      if (!drop || drop.pointerId !== event.pointerId) return;
      state.drop = null;
      endDropVisuals();
      if (!drop.active) return;
      suppressNextClick();
      const plan = planDrop(dropTargets(event), drop.source);
      if (plan.error) { callbacks.status(plan.error, true); return; }
      applyDrop(plan);
    });
    document.addEventListener('pointercancel', () => {
      if (!state.drop) return;
      state.drop = null;
      endDropVisuals();
    });
  }

  /* ------------------------------------------------------------------ menus */

  function closeMenu() {
    for (const button of document.querySelectorAll('.dock-menu')) button.setAttribute('aria-expanded', 'false');
    if (dom.menu) dom.menu.hidden = true;
  }

  function openMenu(anchor, items) {
    const menu = dom.menu;
    if (!menu) return;
    menu.replaceChildren();
    for (const item of items) {
      if (item.separator) { menu.append(el('div', null, 'dock-popup-separator')); continue; }
      const entry = el('button', item.label, item.disabled ? 'disabled' : undefined);
      entry.setAttribute('role', 'menuitem');
      entry.addEventListener('click', () => { closeMenu(); item.run(); });
      menu.append(entry);
    }
    menu.hidden = false;
    anchor.setAttribute('aria-expanded', 'true');
    dom.menu.dataset.anchor = anchor.id;
  }

  /** The actions for one node, shared by the tree, the node menu and the view menu. */
  function nodeMenuItems(entity) {
    return [
      { label: 'Add child node', run: () => addNode(entity.id) },
      { label: 'Duplicate', run: () => { select(entity.id); runTool('duplicate'); } },
      { label: 'Rename', run: () => beginRename(entity.id, dom.tree.querySelector(`.node-row[data-node-id="${entity.id}"]`) || dom.tree) },
      { separator: true },
      { label: 'Assign sprite\u2026', run: () => pickArtworkFor(entity.id, 'sprite') },
      { label: 'Assign 3D model\u2026', run: () => pickArtworkFor(entity.id, 'model') },
      { label: entity.panel ? 'Remove the panel' : 'Add a translucent panel', run: () => {
        try {
          editScene(next => {
            const node = next.entities.find(item => item.id === entity.id);
            if (!node) throw new Error('That object no longer exists');
            if (node.panel) delete node.panel;
            else node.panel = newPanel({});
          }, entity.panel ? `Panel removed from ${entity.name}` : `Panel added to ${entity.name}`);
        } catch (error) { callbacks.status(error.message, true); }
      } },
      { label: 'Remove artwork', disabled: !entity.spriteAsset && !entity.modelAsset, run: () => {
        try {
          editScene(next => {
            const node = next.entities.find(item => item.id === entity.id);
            if (!node) throw new Error('That object no longer exists');
            delete node.spriteAsset; delete node.modelAsset; delete node.animation;
          }, `Artwork removed from ${entity.name}`);
        } catch (error) { callbacks.status(error.message, true); }
      } },
      { separator: true },
      {
        label: 'Add a physics body',
        disabled: Boolean(entity.physics && entity.physics.body !== 'none'),
        run: () => {
          try { editScene(next => { const node = next.entities.find(item => item.id === entity.id); ensureBody(node, 'dynamic'); }, `Physics added to ${entity.name}`); }
          catch (error) { callbacks.status(error.message, true); }
        },
      },
      { label: 'Connect to another node\u2026', run: () => connectNodePrompt(entity) },
      { label: 'Add a plastic strip curtain', run: () => addCurtain({ x: entity.x, y: entity.y }) },
      { separator: true },
      { label: 'Save as a .node file', run: () => saveNodeFile(entity.id) },
      { label: 'Import a .node file\u2026', run: () => importNodeFile({ x: entity.x, y: entity.y }) },
      { separator: true },
      { label: 'Open event sheet', run: () => callbacks.openEvents(entity.id) },
      { label: 'Move to scene root', disabled: !entity.parentId, run: () => {
        try { editScene(next => reparentSceneObject(next, entity.id, null), 'Node moved to the scene root'); }
        catch (error) { callbacks.status(error.message, true); }
      } },
      { separator: true },
      { label: 'Delete node', danger: true, run: () => { select(entity.id); runTool('delete'); } },
    ];
  }

  /** Right-clicking the view: node actions when a node is under the pointer. */
  function canvasMenu(event) {
    const current = scene();
    if (!current) return;
    const hit = pickAt(event);
    if (hit) select(hit.id);
    const point = dropPointAt(event);
    const viewItems = [
      { label: 'Add node here', disabled: !point, run: () => addNode(null, point) },
      { label: 'Add a plastic strip curtain here', run: () => addCurtain(point) },
      { label: 'Import a .node file here\u2026', run: () => importNodeFile(point) },
      { label: 'Add node at the view centre', run: () => addNode(null) },
      { separator: true },
      { label: state.view3d ? 'Switch to the 2D view' : 'Switch to the 3D view', run: () => {
        state.view3d = !state.view3d;
        for (const button of document.querySelectorAll('[data-scene-view]')) {
          button.classList.toggle('active', (button.dataset.sceneView === '3d') === state.view3d);
        }
        state.keys.clear();
        syncCameraButtons();
        updateZoomLabel();
        draw();
      } },
      { label: 'WASD fly camera', checked: state.camera === 'fly', run: () => setCameraMode('fly') },
      { label: 'Orbit camera', checked: state.camera === 'orbit', run: () => setCameraMode('orbit') },
      { label: 'Center the view', run: () => { centerView(); draw(); } },
      { label: 'Show the grid', checked: state.grid, run: () => {
        state.grid = !state.grid;
        document.getElementById('scene-view-grid')?.setAttribute('aria-pressed', String(state.grid));
        draw();
      } },
      { label: 'Snap to the grid', checked: state.snap, run: () => {
        state.snap = !state.snap;
        document.getElementById('scene-view-snap')?.setAttribute('aria-pressed', String(state.snap));
      } },
    ];
    if (!hit) { contextMenu(event, viewItems, { label: 'Scene view' }); return; }
    contextMenu(event, [
      ...nodeMenuItems(hit),
      { separator: true },
      ...viewItems,
    ], { label: `${hit.name} actions` });
  }

  /* ------------------------------------------------------------------- bind */

  function cacheDom() {
    dom.tabs = document.getElementById('scene-tabs');
    dom.tree = document.getElementById('scene-tree');
    dom.filter = document.getElementById('scene-filter');
    dom.filterClear = document.getElementById('scene-filter-clear');
    dom.canvas = document.getElementById('scene-canvas');
    dom.canvas3d = document.getElementById('scene-3d-canvas');
    dom.transformReadout = document.getElementById('scene-transform-readout');
    dom.stage = dom.canvas?.parentElement || null;
    dom.empty = document.getElementById('scene-view-empty');
    dom.properties = document.getElementById('scene-properties');
    dom.head = document.getElementById('scene-inspector-head');
    dom.inspectorFilter = document.getElementById('scene-inspector-filter');
    dom.zoom = document.getElementById('scene-view-zoom');
    dom.menu = document.getElementById('scene-menu');
    dom.dockMenu = document.getElementById('scene-dock-menu');
    dom.inspectorMenu = document.getElementById('scene-inspector-menu');
    dom.saveNode = document.getElementById('scene-save-node');
    dom.importNode = document.getElementById('scene-import-node');
    dom.panel = document.getElementById('scene-panel');
  }

  function bind() {
    cacheDom();
    if (dom.panel) new MutationObserver(() => view3d?.setActive(state.view3d && !dom.panel.hidden))
      .observe(dom.panel, { attributes: true, attributeFilter: ['hidden'] });
    bindCanvas();
    bindDropping();
    if (dom.panel && !dom.hint) {
      // The drop hint sits over the viewport and says what the drop would do.
      dom.hint = el('div', '', 'scene-drop-hint');
      dom.hint.hidden = true;
      dom.canvas?.parentElement?.append(dom.hint);
    }
    dom.filter?.addEventListener('input', () => { state.filter = dom.filter.value.trim(); renderTree(); });
    dom.filterClear?.addEventListener('click', () => {
      state.filter = ''; if (dom.filter) dom.filter.value = ''; renderTree(); dom.filter?.focus();
    });
    dom.inspectorFilter?.addEventListener('input', () => {
      state.propertyFilter = dom.inspectorFilter.value.trim(); renderInspector();
    });
    dom.tree?.addEventListener('keydown', keyEvent => {
      const current = scene();
      if (!current) return;
      // Godot's tree keys: F2 renames, Delete removes, Ctrl+D duplicates, Ctrl+Up/Down reorders
      // and the arrows walk or fold the tree.
      const modifier = keyEvent.ctrlKey || keyEvent.metaKey;
      if (modifier && ['a', 'i'].includes(keyEvent.key.toLowerCase())) {
        keyEvent.preventDefault();
        selectNodeSet(keyEvent.key.toLowerCase() === 'i');
        return;
      }
      if (modifier && keyEvent.key.toLowerCase() === 'd' && state.selection) {
        keyEvent.preventDefault(); runTool('duplicate'); return;
      }
      if (modifier && (keyEvent.key === 'ArrowUp' || keyEvent.key === 'ArrowDown') && state.selection) {
        keyEvent.preventDefault(); runTool(keyEvent.key === 'ArrowUp' ? 'up' : 'down'); return;
      }
      if (keyEvent.key === 'Delete' && state.selection) { keyEvent.preventDefault(); runTool('delete'); }
      else if (keyEvent.key === 'F2' && state.selection) { keyEvent.preventDefault(); runTool('rename'); }
      else if (keyEvent.key === 'Home' || keyEvent.key === 'End') {
        const ids = [...dom.tree.querySelectorAll('.node-row[data-node-id]')].map(row => row.dataset.nodeId);
        const next = ids[keyEvent.key === 'Home' ? 0 : ids.length - 1];
        if (next) {
          keyEvent.preventDefault();
          select(next);
          dom.tree.querySelector(`.node-row[data-node-id="${next}"]`)?.scrollIntoView({ block: 'nearest' });
        }
      }
      else if (keyEvent.key === 'ArrowDown' || keyEvent.key === 'ArrowUp') {
        // Godot walks the visible tree with the arrow keys, so this does too.
        const ids = [current.id, ...[...dom.tree.querySelectorAll('.node-row[data-node-id]')]
          .map(row => row.dataset.nodeId).filter(id => id !== current.id)];
        const index = Math.max(0, ids.indexOf(state.selection));
        const next = ids[Math.min(ids.length - 1, Math.max(0, index + (keyEvent.key === 'ArrowDown' ? 1 : -1)))];
        keyEvent.preventDefault();
        select(next);
        dom.tree.querySelector(`.node-row[data-node-id="${next}"]`)?.scrollIntoView({ block: 'nearest' });
      } else if (keyEvent.key === 'ArrowRight' || keyEvent.key === 'ArrowLeft') {
        const entity = selectedObject();
        if (!entity) return;
        const hasChildren = (sceneChildren(current).get(entity.id) || []).length > 0;
        if (keyEvent.key === 'ArrowRight') {
          if (hasChildren && state.collapsed.has(entity.id)) { state.collapsed.delete(entity.id); renderTree(); }
          else { const first = sceneChildren(current).get(entity.id)?.[0]; if (first) select(first.id); }
        } else if (hasChildren && !state.collapsed.has(entity.id)) {
          state.collapsed.add(entity.id); renderTree();
        } else if (entity.parentId) select(entity.parentId);
        keyEvent.preventDefault();
      }
    });
    for (const button of document.querySelectorAll('[data-scene-tool]')) {
      button.addEventListener('click', () => runTool(button.dataset.sceneTool));
    }
    for (const button of document.querySelectorAll('[data-scene-transform]')) {
      button.addEventListener('click', () => setTransformTool(button.dataset.sceneTransform));
    }
    document.getElementById('scene-view-grid')?.addEventListener('click', event => {
      state.grid = !state.grid;
      event.currentTarget.setAttribute('aria-pressed', String(state.grid));
      draw();
    });
    document.getElementById('scene-view-snap')?.addEventListener('click', event => {
      state.snap = !state.snap;
      event.currentTarget.setAttribute('aria-pressed', String(state.snap));
    });
    document.getElementById('scene-view-center')?.addEventListener('click', () => { centerView(); draw(); });
    document.getElementById('scene-place')?.addEventListener('click', () => {
      if (state.sceneId) callbacks.placeScene(state.sceneId);
    });
    dom.saveNode?.addEventListener('click', () => runTool('save-node'));
    dom.importNode?.addEventListener('click', () => runTool('import-node'));
    document.getElementById('scene-view-add')?.addEventListener('click', () => addNode(null));
    syncCameraButtons();
    bindCameraKeys();
    for (const button of document.querySelectorAll('[data-scene-camera]')) {
      button.addEventListener('click', () => setCameraMode(button.dataset.sceneCamera));
    }
    for (const button of document.querySelectorAll('[data-scene-view]')) {
      button.addEventListener('click', () => {
        cancelTransform();
        cancelMarquee();
        for (const peer of document.querySelectorAll('[data-scene-view]')) peer.classList.toggle('active', peer === button);
        state.view3d = button.dataset.sceneView === '3d';
        state.drag = null;
        state.keys.clear();
        showViewport();
        syncCameraButtons();
        updateZoomLabel();
        draw();
      });
    }
    dom.dockMenu?.addEventListener('click', () => {
      const current = scene();
      if (!current) return;
      openMenu(dom.dockMenu, [
        { label: 'Add child node', run: () => runTool('add') },
        { label: 'Duplicate', run: () => runTool('duplicate') },
        { label: 'Rename', run: () => runTool('rename') },
        { separator: true },
        { label: 'Move up', run: () => runTool('up') },
        { label: 'Move down', run: () => runTool('down') },
        { separator: true },
        { label: 'Move to scene root', run: () => {
          if (!state.selection || state.selection === current.id) return;
          try { editScene(next => reparentSceneObject(next, state.selection, null), 'Node moved to the scene root'); }
          catch (error) { callbacks.status(error.message, true); }
        } },
        { label: 'Expand all', run: () => runTool('expand') },
        { label: 'Collapse all', run: () => runTool('collapse') },
        { separator: true },
        { label: 'Place in layout', run: () => callbacks.placeScene(current.id) },
        { label: 'Capture selected layout objects', run: () => callbacks.captureInto(current.id) },
        { label: 'Delete scene', run: () => callbacks.deleteScene(current.id) },
      ]);
    });
    dom.inspectorMenu?.addEventListener('click', () => {
      openMenu(dom.inspectorMenu, [
        { label: 'Expand all categories', run: () => { state.collapsed.clear(); renderInspector(); } },
        { label: 'Collapse all categories', run: () => {
          for (const title of CATEGORIES) state.collapsed.add(`cat:${title}`);
          renderInspector();
        } },
        { separator: true },
        { label: 'Clear property filter', run: () => {
          state.propertyFilter = ''; if (dom.inspectorFilter) dom.inspectorFilter.value = ''; renderInspector();
        } },
      ]);
    });
    document.addEventListener('pointerdown', event => {
      if (dom.menu && !dom.menu.hidden && !dom.menu.contains(event.target) && !event.target.closest('.dock-menu')) closeMenu();
    });
    document.addEventListener('keydown', event => { if (event.key === 'Escape') closeMenu(); });
  }

  bind();

  return {
    /** Show the scene with this id; null closes the editor's view. */
    open(id) {
      cancelTransform();
      state.sceneId = id;
      state.selection = id;
      state.selectedIds.clear();
      state.filter = '';
      if (dom.filter) dom.filter.value = '';
      renderAll();
      centerView();
      view3dSignature = '';
      sync3d(true);
      draw();
    },
    /** Closes the editor; `null` clears it whatever scene was open. */
    close(id) {
      if (id !== null && state.sceneId !== id) return;
      cancelTransform();
      state.sceneId = null;
      state.selection = null;
      state.selectedIds.clear();
      view3d?.setActive(false);
      view3d?.setScene([], []);
      renderAll();
    },
    selection: () => state.selection,
    select,
    /** Adds a node at the view centre, the same action as the node toolbar's +. */
    addNode: () => addNode(null),
    /** Asks which scene object to open, like the + tab button. */
    choose: () => callbacks.chooseScene(),
    /** The scene point a drop lands on in the visible view, for import-at-pointer. */
    viewPoint() {
      if (state.view3d) return { x: Math.round(state.fly.x), y: Math.round(state.fly.y) };
      return worldToScene({ x: activeCanvas().clientWidth / 2, y: activeCanvas().clientHeight / 2 });
    },
    /** Re-render after any project change (undo, imported scene, rename elsewhere). */
    render() {
      cancelTransform();
      renderAll();
      sync3d();
      draw();
    },
    /** Called from the app frame loop while the panel is visible. */
    frame(dt = 0) {
      if (dom.panel?.hidden) return;
      if (state.view3d) {
        // Holding WASD/QE walks the fly camera, exactly like the layout's 3D view.
        if (state.camera === 'fly' && state.keys.size) moveFly(dt);
        render3d(dt);
        return;
      }
      draw();
    },
    center: () => { centerView(); draw(); },
  };

  /**
   * Drops a selection the scene no longer holds.
   *
   * Undo and a delete made anywhere in the app replace the project, and a selected id that is gone
   * would keep the inspector reading the scene root while the tree showed nothing — and the next
   * drag would fail with "Selected scene node no longer exists" instead of doing nothing.
   */
  function reconcileSelection() {
    const current = scene();
    if (!current) return;
    const ids = new Set((current.entities || []).map(entity => entity.id));
    for (const id of [...state.selectedIds]) if (id !== current.id && !ids.has(id)) state.selectedIds.delete(id);
    if (state.selection && state.selection !== current.id && !ids.has(state.selection)) {
      state.selection = [...state.selectedIds].at(-1) || current.id;
    }
  }

  function renderAll() {
    reconcileSelection();
    renderTabs();
    renderTree();
    renderInspector();
    syncNodeFileButtons();
  }
}
