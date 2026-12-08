import { LIMITS } from './limits.js';
import { validateHUDStyle } from './hud-style.js';
import { HUD_PLAYER_BINDINGS, playerBinding, initialPlayerStats } from './player-state.js';
import { GAME_HUD_BINDINGS, GAME_SETTINGS } from './game-settings.js';
import { isImageAsset } from './media-assets.js';
import { projectIds } from './project-ids.js';

export const HUD_PROPERTIES = ['x', 'y', 'width', 'height', 'opacity', 'scale', 'rotation', 'value', 'frame', 'fontSize'];
export const HUD_STATS = ['health', 'armor', 'bullets'];
export const MAX_HUD_ELEMENTS = 512;
/**
 * The screen every HUD has, always, and the one the game itself draws.
 *
 * A *screen* is a named group of elements sharing this HUD's canvas, fonts and CSS classes — one
 * unified space, switched on and off as a whole. That is what makes a visual-novel overlay, a
 * cutscene letterbox or a shop practical: an event shows the screen and the elements that belong
 * to it appear, instead of one action per element. Elements without a `screenId` are on `main`, so
 * every HUD authored before screens existed keeps drawing exactly as it did.
 */
export const MAIN_HUD_SCREEN = 'main';
export const MAX_HUD_SCREENS = 32;
const HUD_FPS_WINDOW_MS = 500;
const hudFrameRates = new WeakMap();
const limits = {
  x: [-16384, 16384], y: [-16384, 16384], width: [-16384, 16384], height: [-16384, 16384],
  opacity: [0, 1], scale: [.01, 20], rotation: [-3600, 3600], value: [-1e9, 1e9],
  frame: [0, 4095], fontSize: [1, 512],
};

/**
 * Drops every event command that matches, and any rule the drop left with nothing to do.
 *
 * The same shape the route and timeline deletes follow: a rule this delete gutted goes with it,
 * a rule that was already idle is none of its business.
 */
function releaseCommands(project, matches, removed) {
  const drop = list => list.filter(command => {
    if (!matches(command)) return true;
    removed.commands += 1;
    return false;
  });
  for (const holder of [project, ...(project.scenes || [])]) {
    const parents = new Set((holder.events || []).map(event => event.parentId).filter(Boolean));
    const dropped = new Set();
    holder.events = (holder.events || []).filter(event => {
      const conditionsBefore = [event.condition, ...(event.conditions || [])].filter(Boolean);
      const before = (event.actions || []).length;
      event.actions = drop(event.actions || []);
      const keptConditions = drop(conditionsBefore);
      if (dropped.has(event.parentId) || keptConditions.length < conditionsBefore.length ||
        before && !event.actions.length && !parents.has(event.id)) {
        dropped.add(event.id); removed.rules += 1; return false;
      }
      return true;
    });
  }
  for (const sheet of project.timesheets || [])
    for (const cue of sheet.cues || []) cue.actions = drop(cue.actions || []);
}

/**
 * Deletes HUD animations, releasing the rules that start or stop them.
 *
 * A timeline of HUD property keys is named by `playHUDAnimation`/`stopHUDAnimation` commands, and
 * deleting the clip used to leave them naming nothing — which the editor then reported as an
 * invalid project, after the delete.
 */
export function removeHUDAnimations(project, ids) {
  const wanted = new Set([].concat(ids));
  const removed = { clips: 0, commands: 0, rules: 0 };
  project.hud.animations = (project.hud.animations || []).filter(clip => {
    if (!wanted.has(clip.id)) return true;
    removed.clips += 1;
    return false;
  });
  releaseCommands(project, command => wanted.has(command?.animationId), removed);
  return removed;
}

/**
 * Deletes HUD elements, releasing everything that named them.
 *
 * A HUD element is named by more than its own row: a child element sits under it, an animation
 * drives it, a game menu lists it, and a rule can click it, show it or set its text. Deleting one
 * used to leave those names behind, which the editor then reported as "Command references an
 * unknown HUD element" *after* the delete — the element stayed, the error stayed, and there was no
 * way to find the rule that blocked it. Everything is released here, and the counts say what went
 * so the editor can report it.
 */
export function removeHUDElements(project, ids) {
  const wanted = new Set([].concat(ids));
  const elements = project?.hud?.elements || [];
  // A child of a deleted element goes with it, however deep the nesting runs.
  for (let changed = true; changed;) {
    changed = false;
    for (const element of elements) {
      if (element.parentId && wanted.has(element.parentId) && !wanted.has(element.id)) { wanted.add(element.id); changed = true; }
    }
  }
  const removed = { elements: 0, tracks: 0, clips: 0, commands: 0, rules: 0 };
  project.hud.elements = elements.filter(element => {
    if (!wanted.has(element.id)) return true;
    removed.elements += 1;
    return false;
  });

  const emptied = [];
  project.hud.animations = (project.hud.animations || []).filter(clip => {
    const before = (clip.tracks || []).length;
    clip.tracks = (clip.tracks || []).filter(track => !wanted.has(track.elementId));
    removed.tracks += before - clip.tracks.length;
    // An animation whose every track drove deleted elements has nothing left to do.
    if (before && !clip.tracks.length) { emptied.push(clip.id); return false; }
    return true;
  });
  if (emptied.length) {
    // The clips are already out of the list; this releases the rules that started them.
    const dropped = removeHUDAnimations(project, emptied);
    removed.commands += dropped.commands;
    removed.rules += dropped.rules;
    removed.clips += emptied.length;
  }
  if (project.gameMenus?.elementIds) project.gameMenus.elementIds = project.gameMenus.elementIds.filter(id => !wanted.has(id));

  releaseCommands(project, command => wanted.has(command?.elementId), removed);
  return removed;
}

/** Deletes owned HUD screens and releases any rules or timeline cues that address them. */
export function removeHUDScreens(project, ids) {
  const wanted = new Set([].concat(ids));
  const removed = { screens: 0, commands: 0, rules: 0 };
  project.hud.screens = (project.hud.screens || []).filter(screen => {
    if (!wanted.has(screen.id)) return true;
    removed.screens++;
    return false;
  });
  releaseCommands(project, command => command?.type === 'showHudScreen' && wanted.has(command.screen), removed);
  return removed;
}

export function validateHUDProperty(property, value, element, assert) {
  assert(HUD_PROPERTIES.includes(property), 'Unknown HUD property');
  const [min, max] = limits[property];
  assert(Number.isFinite(value) && value >= min && value <= max, `HUD ${property} must be between ${min} and ${max}`);
  if (property === 'width' && element.anchors.left === element.anchors.right ||
    property === 'height' && element.anchors.top === element.anchors.bottom) assert(value >= 1, 'Fixed HUD dimensions must be positive');
  if (property === 'frame' && element.sprite) assert(value < element.sprite.columns * element.sprite.rows, 'HUD frame exceeds sprite grid');
}

export function validateHUD(hud, { unique, assets, variables, assert }) {
  if (hud === undefined) return;
  const obj = (value, label) => assert(value && typeof value === 'object' && !Array.isArray(value), `${label} must be an object`);
  const num = (value, min, max, label) => assert(Number.isFinite(value) && value >= min && value <= max, `HUD ${label} must be between ${min} and ${max}`);
  const text = (value, max, label) => assert(typeof value === 'string' && value.length <= max, `HUD ${label} must be text up to ${max} characters`);
  const list = (value, max, label) => assert(Array.isArray(value) && value.length <= max, `HUD ${label} must contain at most ${max} items`);
  const image = id => {
    const asset = assets.find(asset => asset.id === id);
    assert(isImageAsset(asset), 'HUD image references an unknown image asset');
    return asset;
  };
  const color = value => assert(/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value), 'HUD color must be #rrggbb or #rrggbbaa');
  obj(hud, 'HUD'); num(hud.width, 64, 4096, 'width'); num(hud.height, 64, 4096, 'height');
  assert(['fit', 'stretch', 'integer'].includes(hud.scaleMode), 'Unknown HUD scaling mode');
  if (hud.reserveBottom !== undefined) num(hud.reserveBottom, 0, hud.height - 1, 'reserved game-view bottom');
  if (hud.pixelated !== undefined) assert(typeof hud.pixelated === 'boolean', 'HUD pixelated must be boolean');
  if (hud.sources !== undefined) {
    list(hud.sources, 64, 'imported sources');
    let size = 0;
    for (const source of hud.sources) {
      obj(source, 'imported source'); text(source.name, 512, 'source name'); text(source.source, 1024 * 1024, 'source');
      size += source.source.length;
    }
    assert(size <= LIMITS.textBytes, `HUD imported sources exceed ${LIMITS.textBytes / 1024 / 1024} MiB`);
  }
  list(hud.fonts, 64, 'fonts'); list(hud.elements, MAX_HUD_ELEMENTS, 'elements'); list(hud.animations, 128, 'animations');
  const screenIds = new Set([MAIN_HUD_SCREEN]), screenNames = new Set(['Main HUD']);
  if (hud.screens !== undefined) {
    list(hud.screens, MAX_HUD_SCREENS, 'screens');
    for (const screen of hud.screens) {
      obj(screen, 'HUD screen');
      assert(typeof screen.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(screen.id),
        'HUD screen id must be 1-80 letters, digits, - or _');
      assert(screen.id !== MAIN_HUD_SCREEN, `"${MAIN_HUD_SCREEN}" is the HUD's own screen and cannot be redeclared`);
      assert(!screenIds.has(screen.id), 'Duplicate HUD screen id'); screenIds.add(screen.id);
      text(screen.name, 100, 'screen name');
      assert(!screenNames.has(screen.name), 'Duplicate HUD screen name'); screenNames.add(screen.name);
      if (screen.visible !== undefined) assert(typeof screen.visible === 'boolean', 'HUD screen visible must be boolean');
    }
  }
  if (hud.styles !== undefined) {
    list(hud.styles, 128, 'CSS classes');
    const names = new Set();
    for (const style of hud.styles) {
      validateHUDStyle(style, assert);
      assert(!names.has(style.name), 'Duplicate HUD CSS class'); names.add(style.name);
    }
  }
  for (const font of hud.fonts) {
    unique(font, 'HUD font'); text(font.name, 100, 'font name');
    assert(['web', 'bitmap'].includes(font.type), 'Unknown HUD font type');
    if (font.type === 'web') assert(assets.some(asset => asset.id === font.assetId && asset.kind === 'font'), 'HUD web font requires an embedded font asset');
    else {
      const asset = image(font.assetId);
      for (const key of ['cellWidth', 'cellHeight', 'columns']) {
        num(font[key], 1, 2048, key); assert(Number.isInteger(font[key]), 'Bitmap font cells and columns must be integers');
      }
      text(font.chars, 4096, 'bitmap character order'); assert(font.chars.length > 0, 'Bitmap font needs characters');
      assert(new Set([...font.chars]).size === [...font.chars].length, 'Bitmap font characters must be unique');
      if (font.spaceWidth !== undefined) num(font.spaceWidth, 1, 512, 'font space width');
      if (font.widths !== undefined) {
        list(font.widths, 4096, 'glyph widths');
        assert(font.widths.length === [...font.chars].length, 'HUD font glyph widths must match character order');
        for (const width of font.widths) num(width, 1, 512, 'glyph width');
      }
      assert(font.columns * font.cellWidth <= asset.width &&
        Math.ceil([...font.chars].length / font.columns) * font.cellHeight <= asset.height, 'Bitmap font cells exceed its atlas');
    }
  }
  const seen = new Set();
  for (const element of hud.elements) {
    unique(element, 'HUD element'); text(element.name, 100, 'element name');
    if (element.screenId !== undefined)
      assert(screenIds.has(element.screenId), `HUD element ${element.name} is on unknown screen "${element.screenId}"`);
    assert(['panel', 'text', 'image', 'bar', 'button'].includes(element.type), 'Unknown HUD element type');
    if (element.parentId !== undefined) assert(seen.has(element.parentId), 'HUD parent must precede its children');
    seen.add(element.id);
    let depth = 0, parent = element;
    while (parent.parentId) {
      assert(++depth <= 16, 'HUD hierarchy is too deep');
      parent = hud.elements.find(item => item.id === parent.parentId);
    }
    obj(element.anchors, 'HUD anchors');
    for (const key of ['left', 'top', 'right', 'bottom']) num(element.anchors[key], 0, 1, `anchor ${key}`);
    assert(element.anchors.left <= element.anchors.right && element.anchors.top <= element.anchors.bottom, 'HUD anchors are inverted');
    for (const key of ['x', 'y', 'width', 'height', 'opacity', 'scale', 'rotation', 'value', 'frame', 'fontSize']) {
      validateHUDProperty(key, element[key], element, (ok, message) => assert(ok, `${element.name}: ${message} (received ${element[key]})`));
    }
    num(element.pivotX, 0, 1, 'pivot X'); num(element.pivotY, 0, 1, 'pivot Y'); num(element.z, -10000, 10000, 'layer');
    num(element.maximum, .001, 1e9, 'bar maximum');
    if (element.fillDirection !== undefined)
      assert(['right', 'left', 'up', 'down'].includes(element.fillDirection), 'Unknown HUD bar fill direction');
    if (element.fillAssetId !== undefined && element.fillAssetId !== '') {
      assert(element.type === 'bar', 'HUD fill image requires a bar element'); image(element.fillAssetId);
    }
    if (element.imageRepeat !== undefined) assert(element.imageRepeat === 'repeat-x', 'Unknown HUD image repeat mode');
    assert(typeof element.visible === 'boolean' && typeof element.interactive === 'boolean', 'HUD visible/interactive must be boolean');
    for (const key of ['statusbar', 'menuSelectable', 'menuSelector']) if (element[key] !== undefined)
      assert(typeof element[key] === 'boolean', `HUD ${key} must be boolean`);
    assert(['always', 'game', 'cursor'].includes(element.display), 'Unknown HUD display mode');
    text(element.text, 2000, 'text'); text(element.binding, 100, 'binding');
    const bindings = [...HUD_PLAYER_BINDINGS, ...GAME_HUD_BINDINGS, 'message', ...Object.keys(variables).map(key => `var:${key}`)];
    assert(['', ...bindings].includes(element.binding), 'HUD binding references an unknown engine value');
    if (element.visibilityBinding !== undefined) assert(['', ...bindings.filter(binding => binding !== 'message')].includes(element.visibilityBinding), 'HUD visibility binding references an unknown engine value');
    if (element.visibilityInverted !== undefined) assert(typeof element.visibilityInverted === 'boolean', 'HUD visibility inversion must be boolean');
    if (element.maxLength !== undefined) {
      num(element.maxLength, 1, 32, 'maximum text length');
      assert(Number.isInteger(element.maxLength), 'HUD maximum text length must be an integer');
    }
    for (const match of element.text.matchAll(/\{([^{}]+)\}/g)) {
      assert(bindings.includes(match[1]), `Unknown HUD text binding: ${match[1]}`);
    }
    color(element.color); color(element.background);
    assert(['left', 'center', 'right'].includes(element.align), 'Unknown HUD text alignment');
    if (element.fontId) assert(hud.fonts.some(font => font.id === element.fontId), 'HUD element references an unknown font');
    // A bitmap font's artwork has its own colours; a MENUDEF `Font` translation asks for a
    // different one, which the view paints by tinting the glyph mask with `color`.
    if (element.fontTint !== undefined) assert(typeof element.fontTint === 'boolean', 'HUD font tint must be boolean');
    if (element.styleClass) assert(hud.styles?.some(style => style.name === element.styleClass), 'Unknown HUD CSS class');
    if (element.assetId) {
      const asset = image(element.assetId);
      if (element.slice) {
        obj(element.slice, 'Nine-patch borders');
        for (const key of ['left', 'top', 'right', 'bottom']) num(element.slice[key], 0, 2048, `nine-patch ${key}`);
        assert(element.slice.left + element.slice.right < asset.width && element.slice.top + element.slice.bottom < asset.height, 'Nine-patch borders must leave a center region');
      }
      if (element.sprite) {
        obj(element.sprite, 'HUD sprite');
        for (const key of ['columns', 'rows']) {
          num(element.sprite[key], 1, 64, `sprite ${key}`);
          assert(Number.isInteger(element.sprite[key]), 'Sprite grid must be integers');
        }
        assert(element.frame < element.sprite.columns * element.sprite.rows, 'HUD sprite frame exceeds its grid');
      }
      assert(!(element.slice && element.sprite), 'Choose nine-patch or sprite frames, not both');
    } else assert(!element.slice && !element.sprite, 'Nine-patch and sprite frames need an image');
  }
  for (const clip of hud.animations) {
    unique(clip, 'HUD animation'); text(clip.name, 100, 'animation name');
    num(clip.duration, .001, 3600, 'animation duration');
    assert(typeof clip.loop === 'boolean' && typeof clip.autoPlay === 'boolean', 'HUD animation loop/autoplay must be boolean');
    if (clip.phase !== undefined) assert(['game', 'interface'].includes(clip.phase), 'Unknown HUD animation phase');
    list(clip.tracks, 64, 'animation tracks');
    const targets = new Set();
    for (const track of clip.tracks) {
      obj(track, 'HUD track');
      const element = hud.elements.find(item => item.id === track.elementId);
      assert(element, 'HUD animation references an unknown element');
      assert(HUD_PROPERTIES.includes(track.property), 'Unknown HUD animation property');
      const key = `${track.elementId}:${track.property}`;
      assert(!targets.has(key), 'Duplicate HUD animation track'); targets.add(key);
      assert(['linear', 'step', 'easeInOut'].includes(track.easing), 'Unknown HUD animation easing');
      list(track.keys, 128, 'keyframes'); assert(track.keys.length >= 2, 'HUD track needs at least two keys');
      let previous = -1;
      for (const key of track.keys) {
        obj(key, 'HUD keyframe'); num(key.time, 0, clip.duration, 'key time');
        assert(key.time > previous, 'HUD keyframes must be strictly time ordered'); previous = key.time;
        num(key.value, ...limits[track.property], 'key value');
        validateHUDProperty(track.property, key.value, element, assert);
        if (track.property === 'frame' && element.sprite) assert(key.value < element.sprite.columns * element.sprite.rows, 'Animation frame exceeds sprite grid');
      }
    }
  }
}

/** The canvas a HUD starts with when a project had none: 16:9, fitted, no pixel grid. */
export function emptyHUD() {
  return { width: 800, height: 450, scaleMode: 'fit', fonts: [], elements: [], animations: [] };
}

export function hudElement(id, type = 'text', name = type) {
  return { id, name, type, anchors: { left: 0, top: 0, right: 0, bottom: 0 }, pivotX: 0, pivotY: 0,
    x: 20, y: 20, width: 180, height: 40, opacity: 1, scale: 1, rotation: 0, z: 0,
    visible: true, interactive: type === 'button', display: 'always', text: type === 'text' || type === 'button' ? 'Text' : '',
    binding: '', value: 100, maximum: 100, frame: 0, fontSize: 24, align: 'center', color: '#f7d9a0',
    background: type === 'panel' || type === 'button' ? '#252a30ee' : '#00000000' };
}

/**
 * Every screen of a HUD, `main` first.
 *
 * `main` is implicit rather than stored: it is what a HUD's own elements are, and writing it into
 * the project would make every hand-written `{ width, height, elements }` invalid.
 */
export function hudScreens(hud) {
  return [{ id: MAIN_HUD_SCREEN, name: 'Main HUD', visible: true }, ...(hud?.screens || []).map(screen => ({ ...screen }))];
}

/** The screen an element belongs to; an element that names none is on the game's own HUD. */
export function hudScreenOf(element) {
  return element?.screenId || MAIN_HUD_SCREEN;
}

/** Whether a screen is switched on in a running game. Unknown screens are off, not an error. */
export function hudScreenShown(state, screenId) {
  const id = screenId || MAIN_HUD_SCREEN;
  const screens = state?.hudState?.screens;
  if (!screens) return id === MAIN_HUD_SCREEN;
  return screens instanceof Map ? screens.get(id) === true : Boolean(screens[id]);
}

export function hudViewport(hud, width, height) {
  let sx = width / hud.width, sy = height / hud.height;
  if (hud.scaleMode !== 'stretch') {
    let scale = Math.min(sx, sy);
    if (hud.scaleMode === 'integer' && scale >= 1) scale = Math.floor(scale);
    sx = sy = scale;
  }
  return { width: width / sx, height: height / sy, sx, sy };
}

export function hudRect(element, width, height) {
  const w = Math.max(1, element.width + (element.anchors.right - element.anchors.left) * width);
  const h = Math.max(1, element.height + (element.anchors.bottom - element.anchors.top) * height);
  return { x: element.anchors.left * width + element.x - element.pivotX * w,
    y: element.anchors.top * height + element.y - element.pivotY * h, width: w, height: h };
}

export function hudBinding(binding, state) {
  if (binding.startsWith('setting:')) return state.settings?.[binding.slice(8)] ?? GAME_SETTINGS[binding.slice(8)]?.value;
  if (binding.startsWith('key:') && state.settings?.bindings?.[binding.slice(4)]) return state.settings.bindings[binding.slice(4)];
  if (binding === 'game:screen') return state.gameScreen || 'playing';
  if (binding === 'game:binding') return state.bindingKey ? `Press a key or mouse button for ${state.bindingKey}; Escape cancels` : 'Select a binding to change it';
  if (/^game:save[1-6]$/.test(binding)) return state.saveSlots?.[Number(binding.at(-1)) - 1] || 'Empty slot';
  if (binding === 'game:saveStatus') return state.saveStatus || '';
  // Which controller is plugged in, or the words for the fact that none is: a player looking for
  // a reason their pad does nothing should not have to open the editor to find it.
  // The exported game writes what a pad is doing to `state.pad` (the runtime's own snapshot); only
  // the editor ever wrote `hudState.controller`, so every player was told there was no controller —
  // the exact question this line exists to answer.
  if (binding === 'game:controller') {
    const pad = state.pad;
    const connected = pad?.connected ? `${pad.name || 'Controller'}${pad.standard ? ' (standard mapping)' : ''}` : '';
    return connected || state.hudState?.controller || state.controllerStatus
      || (state.settings?.gamepadEnabled === false ? 'Controllers are off' : 'No controller connected');
  }
  if (binding === 'fps') return hudFrameRates.get(state)?.fps ?? 0;
  if (binding === 'message') return state.settings?.messages === false ? '' : state.messageTime > 0 ? state.message : '';
  if (binding.startsWith('var:')) return state.variables[binding.slice(4)];
  return playerBinding(binding, state);
}

/** Record a display-frame timestamp for the runtime's lightweight FPS HUD binding. */
export function recordHUDFrame(state, now) {
  if (!state || !Number.isFinite(now)) return;
  let sample = hudFrameRates.get(state);
  if (!sample) {
    hudFrameRates.set(state, { startedAt: now, frames: 0, fps: 0 });
    return;
  }
  sample.frames++;
  const elapsed = now - sample.startedAt;
  if (elapsed < HUD_FPS_WINDOW_MS) return;
  sample.fps = Math.round(sample.frames * 1000 / elapsed);
  sample.startedAt = now;
  sample.frames = 0;
}

export function hudText(element, state) {
  // A setting that is on or off is drawn with the words for it: stringifying the boolean printed
  // the JavaScript `true`/`false` on every imported Controls page ("Invert mouse Y value: false").
  const shown = value => typeof value === 'boolean' ? (value ? 'On' : 'Off') : String(value);
  const value = element.binding ? hudBinding(element.binding, state)
    : element.text.replace(/\{([^{}]+)\}/g, (_, key) => shown(hudBinding(key, state)));
  const text = value === null || value === undefined ? '' : shown(value);
  if (!element.maxLength) return text;
  // A digit field clamps the *number* it draws, as GZDoom's `drawnumber` caps it at `10^length - 1`
  // before formatting. Keeping the last characters threw the most significant digits away instead:
  // 1000 health in a three-digit field read "000", and 200 armour in two read "00".
  // The clamp applies to a number read from a binding, never to text the author typed: a field
  // with the literal text "007" was drawn as "7", which is a rename, not a clamp.
  const number = element.binding ? Number(text) : NaN;
  if (text.trim() && Number.isFinite(number)) {
    // The sign is a glyph like any other, and the field is one glyph per cell: "-1234" in three
    // cells is "-99", not four glyphs spilling over the neighbouring patch.
    const limit = Math.pow(10, element.maxLength - (number < 0 ? 1 : 0)) - 1;
    return String(Math.max(-limit, Math.min(limit, Math.trunc(number))));
  }
  return text.slice(0, element.maxLength);
}

export function bitmapGlyph(font, char) {
  const chars = [...font.chars], exact = chars.indexOf(char), index = exact >= 0 ? exact : chars.indexOf(char.toUpperCase());
  const advance = char === ' ' && font.spaceWidth !== undefined ? font.spaceWidth
    : index >= 0 ? font.widths?.[index] ?? font.cellWidth : font.cellWidth;
  return { index, advance };
}

export function createHUDState(project, initialStats = initialPlayerStats()) {
  const hud = { elements: new Map((project.hud?.elements || []).map(element => [element.id, structuredClone(element)])),
    // Which screens are on. `main` is on from the start — it is the game's own HUD — and an authored
    // screen starts off unless it says `visible: true`, so a visual-novel overlay waits for the
    // event that shows it rather than covering the game from the first frame.
    screens: new Map(hudScreens(project.hud).map(screen => [screen.id, screen.visible === true])),
    playing: new Map(),
    finished: new Set(), clicked: new Set(), cursor: false, initialStats: { ...initialStats }, statSamples: new Map() };
  for (const clip of project.hud?.animations || []) if (clip.autoPlay) playHUDAnimation(project, hud, clip.id);
  return hud;
}

function applyHUDPose(clip, hud, time) {
  for (const track of clip.tracks) {
    const keys = track.keys;
    let a = keys[0], b = keys.at(-1);
    for (let i = 1; i < keys.length; i++) if (time < keys[i].time) { a = keys[i - 1]; b = keys[i]; break; } else a = keys[i];
    let t = a === b ? 0 : Math.max(0, Math.min(1, (time - a.time) / (b.time - a.time)));
    if (track.easing === 'step') t = 0;
    if (track.easing === 'easeInOut') t = t * t * (3 - 2 * t);
    hud.elements.get(track.elementId)[track.property] = a.value + (b.value - a.value) * t;
  }
}

export function playHUDAnimation(project, hud, id) {
  const clip = project.hud.animations.find(clip => clip.id === id);
  hud.playing.delete(id); hud.playing.set(id, { time: 0 });
  applyHUDPose(clip, hud, 0);
}

/**
 * Consumes finished markers for clips of `phase` once their observers have run.
 *
 * A completion is a one-frame event: game-phase rules see it the frame it finishes, and interface
 * rules see it the next frame (the interface advance runs before the game advance). Clearing it
 * from the game advance alone breaks while paused, where that advance is skipped, so the caller
 * clears the game phase after the interface rules that just observed it.
 */
export function clearFinishedHUD(project, hud, phase) {
  for (const id of hud.finished) {
    const clip = project.hud.animations.find(clip => clip.id === id);
    if (!clip || (clip.phase || 'game') === phase) hud.finished.delete(id);
  }
}

export function advanceHUD(project, hud, dt, phase = 'game') {
  clearFinishedHUD(project, hud, phase);
  for (const [id, playback] of hud.playing) {
    const clip = project.hud.animations.find(clip => clip.id === id);
    if ((clip.phase || 'game') !== phase) continue;
    playback.time += dt;
    const done = playback.time + 1e-9 >= clip.duration;
    const time = clip.loop ? playback.time % clip.duration : Math.min(playback.time, clip.duration);
    applyHUDPose(clip, hud, time);
    if (done && !clip.loop) { hud.playing.delete(id); hud.finished.add(id); }
  }
}

export function installDefaultHUD(project) {
  if (project.hud) throw new Error('HUD already exists; edit it rather than replacing authored content');
  const used = projectIds(project);
  const id = name => {
    name = name.replace(/[^a-zA-Z0-9_-]/g, '_');
    let value = name, suffix = 1;
    while (used.has(value)) value = `${name}_${suffix++}`;
    used.add(value); return value;
  };
  const elements = [];
  const add = (name, type, props) => {
    const element = { ...hudElement(id(`hud_${name}`), type, name), ...props };
    elements.push(element); return element;
  };
  const bottom = { left: 0, right: 1, top: 1, bottom: 1 };
  add('Status bar', 'panel', { anchors: bottom, x: 0, y: -68, width: 0, height: 68, background: '#20262df5', z: 10 });
  // The ammo field counts what the weapon in hand fires, not the bullet reserve: `{bullets}` left it
  // reading 50 while a shotgun was selected and frozen while that shotgun fired. `ammo` is the
  // engine's own binding for the selected weapon, and it draws nothing for fist and chainsaw.
  for (const [value, x, label] of [['{ammo}', .18, 'AMMO'], ['{health}%', .4, 'HEALTH'], ['{armor}%', .62, 'ARMOR']]) {
    const anchors = { left: x, right: x, top: 1, bottom: 1 };
    add(`${label} label`, 'text', { anchors, x: -65, y: -23, width: 130, height: 18, text: label, fontSize: 12, z: 11, color: '#b5bdc7' });
    add(`${label} value`, 'text', { anchors, x: -65, y: -63, width: 130, height: 38, text: value, fontSize: 32, z: 11, color: '#ee7755' });
  }
  add('Health meter', 'bar', { anchors: bottom, x: 0, y: -71, width: 0, height: 3, binding: 'health', color: '#dc6549', background: '#101216', z: 11 });
  add('Engine label', 'text', { anchors: { left: .84, right: .84, top: 1, bottom: 1 }, x: -60, y: -56,
    width: 120, height: 42, text: 'OpenDLE', fontSize: 19, z: 11 });
  const crosshair = add('Crosshair', 'text', { anchors: { left: .5, right: .5, top: .5, bottom: .5 },
    x: -12, y: -12, width: 24, height: 24, text: '+', color: '#e0e7d6', fontSize: 24, display: 'game', z: 5, pivotX: 0, pivotY: 0 });
  add('Messages', 'text', { anchors: { left: 0, right: 1, top: 0, bottom: 0 }, x: 16, y: 16, width: -32, height: 44,
    binding: 'message', fontSize: 15, align: 'left', z: 20 });
  const flash = add('Damage flash', 'panel', { anchors: { left: 0, right: 1, top: 0, bottom: 1 },
    x: 0, y: 0, width: 0, height: 0, background: '#d72d1e', opacity: 0, z: 2 });
  const resume = add('Resume', 'button', { anchors: { left: .5, right: .5, top: .5, bottom: .5 },
    x: -100, y: 45, width: 200, height: 48, text: 'RESUME', display: 'cursor', z: 30 });
  const damage = { id: id('hud_damage'), name: 'Damage flash', duration: .35, loop: false, autoPlay: false,
    tracks: [{ elementId: flash.id, property: 'opacity', easing: 'linear', keys: [{ time: 0, value: .45 }, { time: .35, value: 0 }] }] };
  const shot = { id: id('hud_shot'), name: 'Crosshair shot pulse', duration: .14, loop: false, autoPlay: false,
    tracks: [{ elementId: crosshair.id, property: 'opacity', easing: 'linear', keys: [{ time: 0, value: .25 }, { time: .14, value: 1 }] }] };
  project.hud = { width: 800, height: 450, scaleMode: 'fit', fonts: [], elements, animations: [damage, shot] };
  let sheet = project.eventSheets?.find(sheet => sheet.section === 'engine' && sheet.name === 'HUD');
  if (!sheet) {
    sheet = { id: id('hud_sheet'), name: 'HUD', section: 'game', phase: 'afterPhysics', enabled: true };
    (project.eventSheets ||= []).push(sheet);
  }
  const rules = [];
  const rule = (name, condition, actions) => rules.push({ id: id(`hud_rule_${name}`), name, sheetId: sheet.id,
    enabled: true, once: false, condition, actions });
  rule('damage_feedback', { type: 'hudStatChanged', stat: 'health', direction: 'decreased' }, [{ type: 'playHUDAnimation', animationId: damage.id }]);
  // Every ammo kind the weapons spend, not only bullets: the shotgun, rocket launcher, plasma gun
  // and BFG fired without a crosshair pulse because the feedback watched `bullets` alone.
  for (const ammo of ['bullets', 'shells', 'rockets', 'cells'])
    rule(`shot_feedback_${ammo}`, { type: 'hudStatChanged', stat: ammo, direction: 'decreased' },
      [{ type: 'playHUDAnimation', animationId: shot.id }]);
  rule('cursor', { type: 'keyPressed', key: 'Tab' }, [{ type: 'setHUDCursor', mode: 'toggle' }]);
  rule('resume', { type: 'hudClicked', elementId: resume.id }, [{ type: 'setHUDCursor', mode: 'game' }]);
  project.events.unshift(...rules);
  return project;
}
