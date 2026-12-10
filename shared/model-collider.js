/**
 * How a model's own triangles become colliders the physics world can afford.
 *
 * A trimesh is the exact shape, and for a floor or a ramp it is also the cheap one: the player
 * walks *on* it, so Rapier's character controller casts against it from outside and its BVH
 * prunes almost everything. A detailed object is the opposite. The player climbs onto a car and
 * their capsule overlaps its bodywork, and the character controller then resolves that overlap by
 * looping shape casts — measured on the 184,570-triangle Honda in `Projects/AssetLib`:
 *
 *   - outside the mesh:                    0.00 ms per move
 *   - overlapping it, as one trimesh:  1,100 ms per move   (about 6 µs per triangle)
 *   - overlapping it, as 16 convex hulls: 0.95 ms per move
 *
 * The per-triangle cost is what makes it a crash: a 60 fps frame has 16 ms, so a car the player
 * stands inside ran at single-digit frames. A 962,642-face model as one trimesh would be 385 ms a
 * move even when the capsule only touches part of it, because the cost is the collider's whole
 * triangle count rather than the triangles it actually meets.
 *
 * So a model is collided three ways, by what it is:
 *   - under the budget, or level geometry the player walks on (exported terrain, ramps): the exact
 *     triangles, which is both correct and cheap when the capsule stays outside them;
 *   - a prop (nothing bigger than a car) over the budget: convex parts, clusters of its own
 *     triangles, one hull each — solid, so the capsule cannot end up inside the bodywork;
 *   - scenery over the budget: the exact triangles, split into chunks, so one move pays for a
 *     chunk rather than for the whole village.
 */

/** A trimesh under this many triangles is affordable; above it the cost is a measured cliff. */
export const TRIMESH_TRIANGLE_BUDGET = 4096;
/** Upper bound on the convex parts one model may become, so a detailed mesh stays affordable. */
export const MAX_CONVEX_PARTS = 48;
/**
 * A model wider than this (physics metres; the scale is 52.49 map units a metre, so this is about
 * 525 units — ten times the player) is scenery rather than a prop. Scenery keeps its exact
 * triangles, split into chunks: a car made of convex parts is more correct as a solid, and a
 * village made of them would be a few blobs you float over.
 */
export const PROP_MAX_EXTENT = 10;
/** How many triangles one chunk of a big surface may hold, which bounds one character move. */
export const CHUNK_TRIANGLES = 20000;
/** A cluster with fewer points than this has no volume to hull; its triangles ride with a neighbour. */
const MIN_PART_POINTS = 8;

/**
 * The colliders one model needs.
 *
 * Answers `{ shapes, exact, parts }`: `shapes` are `{ kind: 'trimesh', points, indices }` or
 * `{ kind: 'hull', points }` with positions already in physics space (metres); `exact` says the
 * model's own triangles were kept; `parts` is how many the model became, which is what a caller
 * reports when it had to approximate.
 */
export function modelColliderShapes(triangles, {
  scale = 1, mode = 'convex', walkable = false,
  budget = TRIMESH_TRIANGLE_BUDGET, maxParts = MAX_CONVEX_PARTS,
} = {}) {
  const positions = triangles?.positions, indices = triangles?.indices;
  if (!positions?.length) return { shapes: [], exact: false, parts: 0 };
  const scaled = new Float32Array(positions.length);
  for (let at = 0; at < positions.length; at++) scaled[at] = positions[at] * scale;
  const count = Math.round((indices?.length || 0) / 3);
  // An unindexed mesh has no index buffer; every three vertices are a triangle.
  const order = indices?.length ? indices : null;
  const triangleVertices = (triangle, corner) => (order ? order[triangle * 3 + corner] : triangle * 3 + corner);
  if (mode === 'trimesh' && (walkable || count <= budget)) {
    return { shapes: [{ kind: 'trimesh', points: scaled, indices: order || sequential(count * 3) }],
      exact: true, parts: 1 };
  }
  if (mode !== 'trimesh') return { shapes: [{ kind: 'hull', points: scaled }], exact: false, parts: 1 };
  const extent = Math.max(...boundsOf(scaled));
  // Scenery stays exact. It is walked on and around rather than climbed into, and its shape is the
  // level: the exact triangles are split into chunks so one move only pays for the chunk it touches,
  // and the surface is the one the player can see.
  if (extent > PROP_MAX_EXTENT) return { shapes: chunkTriangles(scaled, triangleVertices, count),
    exact: true, parts: Math.ceil(count / CHUNK_TRIANGLES) };
  // A prop over the budget becomes convex parts: a car the player climbs into is the case that
  // costs a second a frame as one trimesh, and a solid made of its own clusters is also what stops
  // the capsule from ending up inside its bodywork.
  const clusters = clusterTriangles(scaled, triangleVertices, count, maxParts);
  if (clusters.length <= 1) return { shapes: [{ kind: 'hull', points: scaled }], exact: false, parts: 1 };
  const shapes = [];
  for (const cluster of clusters) {
    if (cluster.size < MIN_PART_POINTS) continue;
    const points = new Float32Array(cluster.size * 3);
    let at = 0;
    for (const vertex of cluster) {
      points[at++] = scaled[vertex * 3]; points[at++] = scaled[vertex * 3 + 1]; points[at++] = scaled[vertex * 3 + 2];
    }
    shapes.push({ kind: 'hull', points });
  }
  if (!shapes.length) return { shapes: [{ kind: 'hull', points: scaled }], exact: false, parts: 1 };
  return { shapes, exact: false, parts: shapes.length };
}

/** Bounding-box size of a position array, in its own units. */
function boundsOf(positions) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let at = 0; at < positions.length; at += 3) {
    minX = Math.min(minX, positions[at]); maxX = Math.max(maxX, positions[at]);
    minY = Math.min(minY, positions[at + 1]); maxY = Math.max(maxY, positions[at + 1]);
    minZ = Math.min(minZ, positions[at + 2]); maxZ = Math.max(maxZ, positions[at + 2]);
  }
  return [maxX - minX, maxY - minY, maxZ - minZ];
}

/**
 * The same triangles, in chunks of at most `CHUNK_TRIANGLES`.
 *
 * They are kept whole and un-rearranged — a chunk is a run of the index buffer, since an exporter
 * writes a mesh's surfaces in runs — because the cost of one character move is the triangle count
 * of the collider it overlaps, not of the triangles it actually touches: a 962,642-face village as
 * one collider costs 385 ms a move, and the same village in runs of 20,000 costs 8 ms.
 */
function chunkTriangles(positions, triangleVertices, count) {
  const shapes = [];
  for (let start = 0; start < count; start += CHUNK_TRIANGLES) {
    const end = Math.min(count, start + CHUNK_TRIANGLES);
    const indices = new Uint32Array((end - start) * 3);
    for (let triangle = start; triangle < end; triangle++) {
      indices[(triangle - start) * 3] = triangleVertices(triangle, 0);
      indices[(triangle - start) * 3 + 1] = triangleVertices(triangle, 1);
      indices[(triangle - start) * 3 + 2] = triangleVertices(triangle, 2);
    }
    shapes.push({ kind: 'trimesh', points: positions, indices });
  }
  return shapes;
}

function sequential(count) {
  const indices = new Uint32Array(count);
  for (let at = 0; at < count; at++) indices[at] = at;
  return indices;
}

/**
 * The model's vertices split into cells of a grid over its bounds.
 *
 * A cell size is picked so the grid holds at most `maxParts` occupied cells, and every cell that
 * is not empty becomes one part. Triangles are assigned by their centroid, so a part near a seam
 * can spill a little into its neighbour — a hull is an approximation either way, and a strict
 * split leaves holes a capsule falls through.
 */
function clusterTriangles(positions, triangleVertices, count, maxParts) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let at = 0; at < positions.length; at += 3) {
    minX = Math.min(minX, positions[at]); maxX = Math.max(maxX, positions[at]);
    minY = Math.min(minY, positions[at + 1]); maxY = Math.max(maxY, positions[at + 1]);
    minZ = Math.min(minZ, positions[at + 2]); maxZ = Math.max(maxZ, positions[at + 2]);
  }
  const size = [Math.max(maxX - minX, 1e-3), Math.max(maxY - minY, 1e-3), Math.max(maxZ - minZ, 1e-3)];
  const longest = Math.max(...size);
  let cell = longest / 4;
  // Grow the cells until the occupied count fits. Measuring first is cheaper than hulling a mesh
  // into hundreds of parts and then throwing most of them away.
  for (let attempt = 0; attempt < 24; attempt++) {
    const { cells, columns } = assign(positions, triangleVertices, count, minX, minY, minZ, cell, [size[0], size[1], size[2]]);
    if (cells.size <= maxParts) return [...cells.values()];
    cell *= 1.4;
    if (attempt === 23) return [...cells.values()].sort((a, b) => b.size - a.size).slice(0, maxParts);
    void columns;
  }
  return [];
}

function assign(positions, triangleVertices, count, minX, minY, minZ, cell, size) {
  const columns = Math.max(1, Math.ceil(size[0] / cell)), rows = Math.max(1, Math.ceil(size[1] / cell));
  const cells = new Map();
  for (let triangle = 0; triangle < count; triangle++) {
    const a = triangleVertices(triangle, 0), b = triangleVertices(triangle, 1), c = triangleVertices(triangle, 2);
    if (a === undefined || b === undefined || c === undefined) continue;
    const x = (positions[a * 3] + positions[b * 3] + positions[c * 3]) / 3;
    const y = (positions[a * 3 + 1] + positions[b * 3 + 1] + positions[c * 3 + 1]) / 3;
    const z = (positions[a * 3 + 2] + positions[b * 3 + 2] + positions[c * 3 + 2]) / 3;
    const column = clamp(Math.floor((x - minX) / cell), columns), row = clamp(Math.floor((y - minY) / cell), rows);
    const layer = clamp(Math.floor((z - minZ) / cell), Math.max(1, Math.ceil(size[2] / cell)));
    const key = `${layer},${row},${column}`;
    let set = cells.get(key);
    if (!set) cells.set(key, set = new Set());
    set.add(a); set.add(b); set.add(c);
  }
  return { cells, columns };
}

const clamp = (value, limit) => Math.max(0, Math.min(limit - 1, value));
