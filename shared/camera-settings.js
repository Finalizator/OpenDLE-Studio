/**
 * Camera settings, modelled the way Godot's `Camera3D` presents them.
 *
 * Godot makes the difference between a camera someone placed and the view that is rendered: a
 * `Camera3D` owns *projection* (perspective or orthogonal), a near and far plane, a field of view
 * or an orthographic size, which axis keeps its aspect, a cull mask and its own exposure, and
 * `current` decides which camera the viewport looks through. OpenDLE's camera object grew one
 * field at a time, so this module collects those properties in one place: normalisation, the
 * projection numbers, the cull test and the label the editor shows.
 *
 * Everything here is pure: the renderer, the inspector and the tests read the same functions, so
 * a camera that previews one way cannot render another.
 */

import { CAMERA_DEFAULTS } from './instance-properties.js';

/** The camera fields a project stores, with what an author sees on the camera object. */
export const CAMERA_PROJECTIONS = Object.freeze(['perspective', 'orthogonal']);
/** Which axis the projection keeps when the viewport is not the authored aspect ratio. */
export const CAMERA_KEEP_ASPECT = Object.freeze(['width', 'height']);

export const CAMERA_LIMITS = Object.freeze({
  fov: [10, 170], near: [.01, 4096], far: [1, 262144], size: [1, 262144],
  exposure: [.05, 32], roll: [-180, 180], height: [-32768, 32768],
});

const clamp = (value, [low, high], fallback) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(high, Math.max(low, number));
};

/** The camera settings an entity has, defaults filled in. Works on a plain object too. */
export function cameraSettings(entity = {}) {
  const pick = (value, [low, high], fallback) => (value === undefined || value === null ? fallback : clamp(value, [low, high], fallback));
  const near = pick(entity.cameraNear, CAMERA_LIMITS.near, CAMERA_DEFAULTS.near);
  // A far plane behind the near plane would invert the projection and render nothing at all;
  // Godot clamps the pair, so a project that stores them the wrong way round is corrected here.
  const far = Math.max(near + 1, pick(entity.cameraFar, CAMERA_LIMITS.far, CAMERA_DEFAULTS.far));
  return {
    projection: CAMERA_PROJECTIONS.includes(entity.cameraProjection) ? entity.cameraProjection : CAMERA_DEFAULTS.projection,
    fov: pick(entity.cameraFov, CAMERA_LIMITS.fov, CAMERA_DEFAULTS.fov),
    near,
    far,
    size: pick(entity.cameraSize, CAMERA_LIMITS.size, CAMERA_DEFAULTS.size),
    keepAspect: CAMERA_KEEP_ASPECT.includes(entity.cameraKeepAspect) ? entity.cameraKeepAspect : CAMERA_DEFAULTS.keepAspect,
    exposure: pick(entity.cameraExposure, CAMERA_LIMITS.exposure, CAMERA_DEFAULTS.exposure),
    roll: pick(entity.cameraRoll, CAMERA_LIMITS.roll, CAMERA_DEFAULTS.roll),
    height: pick(entity.cameraHeight, CAMERA_LIMITS.height, CAMERA_DEFAULTS.height),
    // An empty cull list means "every layer", which is the behaviour a map had before the field
    // existed; a camera that names layers only draws those.
    cullLayers: Array.isArray(entity.cameraCullLayers) ? entity.cameraCullLayers.filter(id => typeof id === 'string') : [],
  };
}

/**
 * Vertical field of view for a viewport, the way Godot derives it from `keep_aspect`.
 *
 * Godot stores the horizontal FOV and a `keep_aspect` mode, then hands the projection a vertical
 * angle for the current viewport: keeping the height means the vertical angle is constant and the
 * horizontal one widens, keeping the width is the other way round. OpenDLE's FOV field has always
 * been a vertical angle, so `height` preserves what existing cameras render and `width` opts into
 * the horizontal reading.
 */
export function cameraVerticalFov(settings, aspect) {
  const ratio = Number(aspect) > 0 ? Number(aspect) : 16 / 9;
  if (settings.keepAspect !== 'width') return settings.fov;
  const horizontal = settings.fov * Math.PI / 180;
  return 2 * Math.atan(Math.tan(horizontal / 2) / ratio) * 180 / Math.PI;
}

/** The near/far pair a projection uses, with the orthogonal plane kept behind the eye. */
export function clipPlanes(settings) {
  return { near: settings.near, far: Math.max(settings.near + .001, settings.far) };
}

/**
 * The numbers an orthogonal projection needs, given the viewport aspect.
 *
 * `size` is the taller axis, exactly as Godot's `size` reads: with `keep_aspect: 'height'` the
 * vertical span is `size` and the horizontal is `size * aspect`.
 */
export function orthogonalExtent(settings, aspect) {
  const ratio = Number(aspect) > 0 ? Number(aspect) : 16 / 9;
  if (settings.keepAspect === 'width') return { halfWidth: settings.size / 2, halfHeight: settings.size / 2 / ratio };
  return { halfWidth: settings.size / 2 * ratio, halfHeight: settings.size / 2 };
}

/**
 * Whether this camera draws something on a given world layer.
 *
 * Godot's cull mask is a bitfield; the project's layers are ids, so the test is membership.
 * A camera with no list draws every layer, and an object with no layer belongs to `default`.
 */
export function cameraSeesLayer(settings, layerId = 'default') {
  if (!settings.cullLayers.length) return true;
  return settings.cullLayers.includes(layerId || 'default');
}

/** What the inspector shows under the camera's name. */
export function cameraSummary(entity) {
  const settings = cameraSettings(entity);
  const projection = settings.projection === 'orthogonal'
    ? `orthogonal ${settings.size}`
    : `${settings.fov}° vertical`;
  const layers = settings.cullLayers.length ? ` · layers ${settings.cullLayers.join(', ')}` : '';
  const shadows = entity.cameraActive ? ' · current' : '';
  return `${projection} · near ${settings.near} / far ${settings.far}${layers}${shadows}`;
}
