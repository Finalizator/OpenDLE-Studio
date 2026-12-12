/**
 * How a level is looked at: the manual's 2D layout, or this engine's own first person.
 *
 * A 2D level here is the same map seen through a camera that cannot move in depth: an orthogonal
 * projection looking straight down (top-down, the manual's default layout) or straight ahead
 * (side-on, a platformer), following the player. The map's own geometry gives the depth, and the
 * author's sprites and planes are the objects, so a 2D level needs no second renderer — only a
 * camera, its projection and a rule that switches to it when the level starts.
 *
 * The camera is an ordinary camera object with a ordinary `switchCamera`/`followCamera` rule, so
 * everything already written for cameras keeps working: a cutscene that switches away and back, a
 * rule that changes the orthographic size, an author who deletes the preset camera and places
 * their own.
 */

import { newId } from './project.js';

export const LEVEL_VIEWS = Object.freeze(['firstPerson', 'top', 'side']);
export const LEVEL_VIEW_LABELS = Object.freeze({
  firstPerson: 'First person (3D)',
  top: 'Top-down 2D',
  side: 'Side-on 2D',
});
/** The orthographic window the preset camera uses, in map units. */
export const LEVEL_VIEW_SIZE = Object.freeze({ min: 64, max: 8192, value: 640 });
const PRESET_CAMERA = 'level_view_camera';
const PRESET_RULE = 'level_view_rule';

/** The view a project plays in, with a default for a project that never chose one. */
export function levelView(project) {
  const mode = LEVEL_VIEWS.includes(project?.levelView?.mode) ? project.levelView.mode : 'firstPerson';
  const size = Number(project?.levelView?.size);
  return { mode, size: Number.isFinite(size) ? Math.min(LEVEL_VIEW_SIZE.max, Math.max(LEVEL_VIEW_SIZE.min, size)) : LEVEL_VIEW_SIZE.value };
}

/**
 * Set how the level is viewed, creating, moving or removing the preset camera and its start rule.
 *
 * Choosing first person removes them again, so the project is back to the plain player view —
 * switching views is a setting, not an accumulating pile of cameras.
 */
export function applyLevelView(project, mode, { size = LEVEL_VIEW_SIZE.value } = {}) {
  if (!LEVEL_VIEWS.includes(mode)) throw new Error(`Unknown level view: ${mode}`);
  const wanted = Math.min(LEVEL_VIEW_SIZE.max, Math.max(LEVEL_VIEW_SIZE.min, Math.round(Number(size) || LEVEL_VIEW_SIZE.value)));
  project.map.entities = project.map.entities || [];
  project.events = project.events || [];
  // The preset owns one camera and one rule, found by id rather than by name so an author's
  // camera called "Level view" is never confused with it.
  project.map.entities = project.map.entities.filter(entity => entity.id !== PRESET_CAMERA);
  project.events = project.events.filter(event => event.id !== PRESET_RULE);
  if (mode === 'firstPerson') {
    project.levelView = { mode };
    return null;
  }
  const camera = {
    id: PRESET_CAMERA, name: mode === 'top' ? 'Top-down view' : 'Side-on view', type: 'camera',
    x: 0, y: 0, angle: mode === 'top' ? 90 : 90, cameraPitch: mode === 'top' ? -89 : 0,
    cameraProjection: 'orthogonal', cameraSize: wanted, cameraActive: true, cameraFollow: 'player',
    // A top-down camera sits above the level; a side-on one sits at about eye height, so sprites
    // standing on the floor are seen from the front rather than from above.
    z: mode === 'top' ? 2048 : 96,
  };
  project.map.entities.push(camera);
  project.events.push({
    id: PRESET_RULE, name: `Use the ${mode === 'top' ? 'top-down' : 'side-on'} view`, enabled: true, once: true,
    condition: { type: 'onStart' }, conditions: [],
    actions: [
      { type: 'switchCamera', camera: PRESET_CAMERA },
      // The camera keeps its own angle: a top-down view that copied the player's facing would
      // spin the whole level whenever they turned.
      { type: 'followCamera', camera: PRESET_CAMERA, target: '$player', copyAngle: 'no' },
    ],
  });
  project.levelView = { mode, size: wanted };
  return camera;
}
