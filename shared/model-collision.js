// Collision generated from a node's own geometry, the way Godot's mesh menu does it.
//
// Godot builds a CollisionShape3D out of a MeshInstance3D's mesh — its faces as a trimesh, one
// convex hull, or the bounding box — and adds the shape as a child node, so the shape follows the
// mesh it was made from and is only drawn when collision shapes are switched on in the editor.
// The same three shapes are what Rapier can collide with here, so a generated node stores the
// choice and the size it was measured at, and the engine rebuilds the collision from the parent's
// model each time the level is loaded. Keeping the triangles out of the project is what makes a
// generated shape as small as the node that names it, and it means the shape can never drift from
// the mesh: the parent's model is the only geometry either of them has.
import { modelAssetTriangles } from './model-geometry.js';

export const COLLISION_MODES = ['trimesh', 'convex', 'box'];
export const COLLISION_MODE_LABELS = { trimesh: 'Trimesh', convex: 'Convex hull', box: 'Bounding box' };
export const COLLISION_BODIES = ['fixed', 'dynamic', 'kinematic'];

/** The model's triangles, in model units, or null when the asset is not a readable model. */
function collisionGeometry(asset, cache) {
  if (!asset || asset.kind !== 'model') return null;
  const triangles = modelAssetTriangles(asset, cache);
  return triangles?.positions?.length ? triangles : null;
}

/** The size of a point set: the box a bounding-box collider would be. */
function geometryBounds(positions) {
  if (!positions?.length) return null;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index + 2 < positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], positions[index + axis]);
      max[axis] = Math.max(max[axis], positions[index + axis]);
    }
  }
  if (!Number.isFinite(min[0])) return null;
  return { min, max, size: max.map((value, axis) => value - min[axis]) };
}

/** The size a generated shape reports, from a model's own bounds, in model units. */
export function collisionSize(asset, cache) {
  const bounds = asset?.modelBounds;
  if (bounds?.size?.every(value => Number.isFinite(value)) && bounds.size.some(value => value > 0)) {
    return { width: bounds.size[0], height: bounds.size[1], depth: bounds.size[2] };
  }
  const measured = geometryBounds(collisionGeometry(asset, cache)?.positions);
  return measured ? { width: measured.size[0], height: measured.size[1], depth: measured.size[2] } : null;
}

/**
 * Whether a trimesh is the right shape for this body.
 *
 * Rapier collides a triangle mesh as a static shape only; Godot refuses the same combination, so
 * a moving body is given the convex hull of the faces instead of silently falling back to a box.
 */
export function effectiveCollisionMode(mode, body) {
  if (!COLLISION_MODES.includes(mode)) return 'convex';
  return body !== 'fixed' && mode === 'trimesh' ? 'convex' : mode;
}
