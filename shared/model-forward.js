/**
 * Which way a model file's own geometry points, measured instead of guessed.
 *
 * An imported model does not agree with any other about which way is "forward": one file is
 * drawn along +X, another along +Z, and a truck exported sideways reads as if it were driving
 * crabwise. Asking the author to type that number is a guess they can only check by eye, and the
 * check itself is the thing being guessed — the truck was set to 80° when its own body runs along
 * Z and the right answer was 90°, leaving it visibly skewed in play.
 *
 * A vehicle, a crate, a corridor: almost everything with a front is **longer along it than it is
 * wide**, so the model's own bounding box answers the question. The box is measured from the
 * glTF accessor bounds through the node hierarchy, the way a renderer would place the geometry,
 * so a rotated node does not report the wrong axis.
 */

import { readModel } from './gltf.js';
import { modelPayload, modelPayloadKey } from './model-payload.js';
import { modelBounds } from './model-bounds.js';
export { modelBounds } from './model-bounds.js';

/**
 * The angle, measured from east, that a model file's own length runs along: `0` for a body drawn
 * along X, `90` for one drawn along Z, and `null` when the footprint is too square to say.
 *
 * This is the number the facing field wants when the model is longer than it is wide — which is
 * every vehicle, and most things that get driven along a route. `square` is returned as well so
 * the editor can say *why* nothing was measured instead of leaving the author staring at an
 * unchanged field.
 */
export function modelForwardAngle(json, { tolerance = .05 } = {}) {
  const bounds = modelBounds(json);
  if (!bounds) return null;
  const [sx, , sz] = bounds.size;
  const longest = Math.max(sx, sz);
  if (!(longest > 0)) return null;
  if (Math.abs(sx - sz) <= longest * tolerance) return null;
  return sx > sz ? 0 : 90;
}

/**
 * Measurements already taken, keyed by the asset object itself.
 *
 * The inspector renders on every edit and a model's document is megabytes of JSON, so measuring it
 * again each time would make clicking an object in a game-sized project feel slow. An asset edit
 * replaces the object rather than writing through it (`updateAsset`), so the key changes with the
 * bytes and a stale measurement cannot survive a re-import.
 */
const measured = new WeakMap();
const measuredBounds = new WeakMap();
// The same, by stored file: a file is named after its content, and a model held by reference lets
// its bytes go once drawn, so the object-keyed answer alone would be lost with the next edit.
const measuredByFile = new Map();
const boundsByFile = new Map();
const fileKey = key => (typeof key === 'string' && key.startsWith('file:') ? key : null);

export function measureAssetBounds(asset, { format = null } = {}) {
  if (!asset || asset.kind !== 'model') return null;
  const src = modelPayloadKey(asset);
  if (!format) {
    const cached = measuredBounds.get(asset);
    if (cached?.src === src) return cached.bounds;
    if (boundsByFile.has(fileKey(src))) return boundsByFile.get(src);
  }
  const bytes = modelPayload(asset);
  if (!bytes) return null;
  let bounds = null;
  try {
    const kind = format || asset.format || (asset.name?.toLowerCase().endsWith('.glb') ? 'glb' : 'gltf');
    bounds = modelBounds(readModel(bytes, kind).json);
  } catch {
    bounds = null;
  }
  if (!format) measuredBounds.set(asset, { src, bounds });
  if (!format && fileKey(src)) boundsByFile.set(src, bounds);
  return bounds;
}

/**
 * The same measurement for one project asset: `null` when it is not a model, when its bytes are
 * gone, or when the geometry is too square to have a front.
 *
 * The document is parsed from the asset itself rather than from anything the editor cached, so an
 * asset that was imported but never previewed still measures.
 */
export function measureAssetForward(asset, { format = null } = {}) {
  if (!asset || asset.kind !== 'model') return null;
  const src = modelPayloadKey(asset);
  // The payload is compared as well as the object, so even a write-through edit is measured again.
  if (!format) {
    const cached = measured.get(asset);
    if (cached && cached.src === src) return cached.angle;
    if (measuredByFile.has(fileKey(src))) return measuredByFile.get(src);
  }
  const bytes = modelPayload(asset);
  if (!bytes) return null;
  let angle = null;
  try {
    // An asset carries its format, and a MODELDEF-converted OBJ keeps its `.obj`
    // name while storing GLB bytes; the name is only a fallback for old records.
    const kind = format || asset.format || (asset.name?.toLowerCase().endsWith('.glb') ? 'glb' : 'gltf');
    angle = modelForwardAngle(readModel(bytes, kind).json);
  } catch {
    angle = null;
  }
  if (!format) measured.set(asset, { src, angle });
  if (!format && fileKey(src)) measuredByFile.set(src, angle);
  return angle;
}
