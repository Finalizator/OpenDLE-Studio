/**
 * Reduces a mesh to a target number of triangles, for collision rather than for drawing.
 *
 * This is the simplifier the virtual-mesh builder uses inside each cluster
 * (`tools/vgm-builder/cluster_dag.hpp`, `simplifyGroupBoundaryLocked`): quadric error metrics with
 * edge collapse, and a penalty on every open edge so a border keeps its shape. The virtual mesh
 * runs it to build a *rendering* hierarchy, where a cluster is swapped by distance. Collision
 * cannot work that way — what a player stands on, a rocket hits and a monster paths over has to be
 * the same shape everywhere in the level, whether or not the camera is looking — so the same
 * algorithm is run once, when a collider is generated, and the result is stored with the object.
 *
 * It is not a decimator that drops small triangles. QEM measures how far the surface moves when an
 * edge is collapsed and always takes the cheapest one, so a flat panel loses its interior long
 * before a wheel loses its rim, and a collapse that would turn a face inside out is refused.
 */

/** A quadric is 10 numbers of the symmetric 4×4 matrix: a², ab, ac, ad, b², bc, bd, c², cd, d². */
const QUADRIC_STRIDE = 10;
/** How much an open edge resists moving, relative to one face: a border is a silhouette. */
export const BOUNDARY_WEIGHT = 1000;
/** Below this dot product a face has turned over, and the collapse is refused. */
const FLIP_LIMIT = .1;

/**
 * `{ positions, indices }` reduced to at most `targetTriangles`.
 *
 * Answers `{ positions, indices, triangles, collapsed }`, with the surviving triangles re-indexed
 * from zero. A mesh already at or under the target comes back unchanged, and a mesh that cannot be
 * simplified any further comes back as far as it got rather than as an empty mesh.
 *
 * Asynchronous because a detailed model takes seconds — the village in this workspace is 962,642
 * faces and 11 s to 1% — and a blocked editor window during that is worse than a progress line.
 * `onProgress(done, total)` is called every few thousand collapses.
 */
export async function simplifyTriangles({ positions, indices }, targetTriangles,
  { boundaryWeight = BOUNDARY_WEIGHT, onProgress = null, yieldEvery = 4000 } = {}) {
  const vertexCount = Math.floor((positions?.length || 0) / 3);
  const faceCount = Math.floor((indices?.length || 0) / 3);
  if (vertexCount < 3 || faceCount < 2) return copyMesh(positions, indices, 0);
  if (faceCount <= targetTriangles) return copyMesh(positions, indices, 0);

  const xyz = new Float64Array(vertexCount * 3);
  xyz.set(positions.subarray(0, vertexCount * 3));
  const faces = new Int32Array(faceCount * 3);
  for (let at = 0; at < faceCount * 3; at++) faces[at] = indices[at];
  const quadrics = new Float64Array(vertexCount * QUADRIC_STRIDE);
  const vertexFaces = new Array(vertexCount);
  for (let vertex = 0; vertex < vertexCount; vertex++) vertexFaces[vertex] = new Set();
  for (let face = 0; face < faceCount; face++) {
    for (let corner = 0; corner < 3; corner++) vertexFaces[faces[face * 3 + corner]].add(face);
    accumulateFaceQuadric(quadrics, xyz, faces, face);
  }
  if (boundaryWeight > 0) accumulateBoundaryQuadrics(quadrics, xyz, faces, faceCount, boundaryWeight);

  const dead = new Uint8Array(vertexCount);
  const versions = new Uint32Array(vertexCount);
  const heap = new EdgeHeap();
  const pushEdge = (a, b) => {
    if (a === b || dead[a] || dead[b]) return;
    const low = a < b ? a : b, high = a < b ? b : a;
    heap.push(costOfEdge(xyz, quadrics, low, high), low, high, versions[low], versions[high]);
  };
  for (let face = 0; face < faceCount; face++) {
    for (let corner = 0; corner < 3; corner++) pushEdge(faces[face * 3 + corner], faces[face * 3 + (corner + 1) % 3]);
  }

  let liveFaces = faceCount, collapsed = 0;
  const total = faceCount - targetTriangles;
  while (liveFaces > targetTriangles) {
    const entry = heap.pop();
    if (!entry) break;
    const { a, b, versionA, versionB } = entry;
    if (dead[a] || dead[b] || versions[a] !== versionA || versions[b] !== versionB) continue;
    const killed = collapse(xyz, faces, vertexFaces, quadrics, a, b);
    if (killed <= 0) continue;
    liveFaces -= killed;
    dead[b] = 1;
    versions[a] += 1;
    for (const neighbour of neighboursOf(faces, vertexFaces, a)) pushEdge(a, neighbour);
    collapsed += 1;
    if (collapsed % yieldEvery === 0) {
      onProgress?.(faceCount - liveFaces, total);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }
  return compact(xyz, faces, dead, vertexCount, faceCount, collapsed);
}

function copyMesh(positions, indices, collapsed) {
  return {
    positions: new Float32Array(positions || []), indices: new Uint32Array(indices || []),
    triangles: Math.floor((indices?.length || 0) / 3), collapsed,
  };
}

function accumulateFaceQuadric(quadrics, xyz, faces, face) {
  const plane = facePlane(xyz, faces, face);
  if (!plane) return;
  const [nx, ny, nz, d, area] = plane;
  for (let corner = 0; corner < 3; corner++) addQuadric(quadrics, faces[face * 3 + corner], nx, ny, nz, d, area);
}

/** `[nx, ny, nz, d, area]` of a triangle, or null when it is too thin to have a direction. */
function facePlane(xyz, faces, face) {
  const a = faces[face * 3] * 3, b = faces[face * 3 + 1] * 3, c = faces[face * 3 + 2] * 3;
  const ux = xyz[b] - xyz[a], uy = xyz[b + 1] - xyz[a + 1], uz = xyz[b + 2] - xyz[a + 2];
  const vx = xyz[c] - xyz[a], vy = xyz[c + 1] - xyz[a + 1], vz = xyz[c + 2] - xyz[a + 2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const length = Math.hypot(nx, ny, nz);
  if (!(length > 1e-12)) return null;
  // Weighted by area, so a large face weighs more than a sliver: that is what keeps big flat
  // surfaces flat while the detail goes.
  const area = length / 2;
  nx /= length; ny /= length; nz /= length;
  return [nx, ny, nz, -(nx * xyz[a] + ny * xyz[a + 1] + nz * xyz[a + 2]), area];
}

function addQuadric(quadrics, vertex, nx, ny, nz, d, weight) {
  const at = vertex * QUADRIC_STRIDE;
  quadrics[at] += weight * nx * nx; quadrics[at + 1] += weight * nx * ny; quadrics[at + 2] += weight * nx * nz;
  quadrics[at + 3] += weight * nx * d; quadrics[at + 4] += weight * ny * ny; quadrics[at + 5] += weight * ny * nz;
  quadrics[at + 6] += weight * ny * d; quadrics[at + 7] += weight * nz * nz; quadrics[at + 8] += weight * nz * d;
  quadrics[at + 9] += weight * d * d;
}

/**
 * A plane for every open edge, facing out of the surface it borders.
 *
 * Without this a border slides inwards, and an open sheet — most exported meshes are patches, not
 * closed volumes — loses its outline. It is the same job `globalVertexLocked` does for a cluster
 * boundary in the virtual-mesh builder, expressed as a cost rather than a lock so a border can
 * still be simplified along itself.
 */
function accumulateBoundaryQuadrics(quadrics, xyz, faces, faceCount, weight) {
  const owner = new Map();
  const key = (a, b) => (a < b ? a * 4294967296 + b : b * 4294967296 + a);
  // Closed manifolds have no open edge, so this pass is a no-op for them.
  const counts = new Map();
  for (let face = 0; face < faceCount; face++) {
    for (let corner = 0; corner < 3; corner++) {
      const a = faces[face * 3 + corner], b = faces[face * 3 + (corner + 1) % 3];
      const edge = key(a, b);
      counts.set(edge, (counts.get(edge) || 0) + 1);
      if (!owner.has(edge)) owner.set(edge, face);
    }
  }
  for (const [edge, count] of counts) {
    if (count !== 1) continue;
    const face = owner.get(edge);
    const plane = facePlane(xyz, faces, face);
    if (!plane) continue;
    const a = faces[face * 3], b = faces[face * 3 + 1], c = faces[face * 3 + 2];
    // The open edge of this face is the one repeated once in `counts`.
    const corners = [[a, b], [b, c], [c, a]];
    const pair = corners.find(([x, y]) => key(x, y) === edge);
    if (!pair) continue;
    const [from, to] = pair;
    const ex = xyz[to * 3] - xyz[from * 3], ey = xyz[to * 3 + 1] - xyz[from * 3 + 1],
      ez = xyz[to * 3 + 2] - xyz[from * 3 + 2];
    // Perpendicular to the edge and to the face: moving along the border is free, leaving it is not.
    let nx = ey * plane[2] - ez * plane[1], ny = ez * plane[0] - ex * plane[2], nz = ex * plane[1] - ey * plane[0];
    const length = Math.hypot(nx, ny, nz);
    if (!(length > 1e-12)) continue;
    nx /= length; ny /= length; nz /= length;
    const d = -(nx * xyz[from * 3] + ny * xyz[from * 3 + 1] + nz * xyz[from * 3 + 2]);
    addQuadric(quadrics, from, nx, ny, nz, d, weight);
    addQuadric(quadrics, to, nx, ny, nz, d, weight);
  }
}

/** The error a quadric gives a point, `vᵀQv` for `v = (x, y, z, 1)`. */
function quadricError(quadrics, vertex, x, y, z) {
  const at = vertex * QUADRIC_STRIDE;
  return quadrics[at] * x * x + 2 * quadrics[at + 1] * x * y + 2 * quadrics[at + 2] * x * z + 2 * quadrics[at + 3] * x
    + quadrics[at + 4] * y * y + 2 * quadrics[at + 5] * y * z + 2 * quadrics[at + 6] * y
    + quadrics[at + 7] * z * z + 2 * quadrics[at + 8] * z + quadrics[at + 9];
}

/**
 * Where a collapse of `a` and `b` would put the surviving vertex, and what it would cost.
 *
 * The minimum of the summed quadric is the answer when the 3×3 block can be solved; when it
 * cannot (a flat or a straight edge has no single minimum) the endpoints and the midpoint are
 * tried and the cheapest is taken, which is what keeps a collapse from flying off to infinity.
 */
function collapseTarget(xyz, quadrics, a, b) {
  const ax = xyz[a * 3], ay = xyz[a * 3 + 1], az = xyz[a * 3 + 2];
  const bx = xyz[b * 3], by = xyz[b * 3 + 1], bz = xyz[b * 3 + 2];
  const at = a * QUADRIC_STRIDE, bt = b * QUADRIC_STRIDE;
  const q = new Float64Array(QUADRIC_STRIDE);
  for (let index = 0; index < QUADRIC_STRIDE; index++) q[index] = quadrics[at + index] + quadrics[bt + index];
  // Solve [[q0,q1,q2],[q1,q4,q5],[q2,q5,q7]] · p = -[q3,q6,q8].
  const m = [q[0], q[1], q[2], q[1], q[4], q[5], q[2], q[5], q[7]];
  const det = m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6])
    + m[2] * (m[3] * m[7] - m[4] * m[6]);
  const candidates = [];
  if (Math.abs(det) > 1e-9) {
    const rx = -q[3], ry = -q[6], rz = -q[8];
    const inverse = [
      (m[4] * m[8] - m[5] * m[7]), -(m[1] * m[8] - m[2] * m[7]), (m[1] * m[5] - m[2] * m[4]),
      -(m[3] * m[8] - m[5] * m[6]), (m[0] * m[8] - m[2] * m[6]), -(m[0] * m[5] - m[2] * m[3]),
      (m[3] * m[7] - m[4] * m[6]), -(m[0] * m[7] - m[1] * m[6]), (m[0] * m[4] - m[1] * m[3]),
    ];
    const x = (inverse[0] * rx + inverse[1] * ry + inverse[2] * rz) / det;
    const y = (inverse[3] * rx + inverse[4] * ry + inverse[5] * rz) / det;
    const z = (inverse[6] * rx + inverse[7] * ry + inverse[8] * rz) / det;
    // A nearly flat quadric — two faces almost parallel, which is most of a smooth surface — makes
    // the solve blow up: the minimum is a valley, not a point, and the answer lands kilometres
    // away. Only a point near the edge itself is a candidate; a far one is no better than the
    // endpoints, and taking it tore meshes apart (the Honda grew to ten times its own size).
    const reach = 2 * Math.hypot(bx - ax, by - ay, bz - az) + 1e-6;
    if (Math.hypot(x - (ax + bx) / 2, y - (ay + by) / 2, z - (az + bz) / 2) <= reach) candidates.push([x, y, z]);
  }
  candidates.push([ax, ay, az], [bx, by, bz], [(ax + bx) / 2, (ay + by) / 2, (az + bz) / 2]);
  let best = null;
  for (const [x, y, z] of candidates) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    const error = quadricError(quadrics, a, x, y, z) + quadricError(quadrics, b, x, y, z);
    if (!Number.isFinite(error)) continue;
    if (!best || error < best.error) best = { x, y, z, error };
  }
  return best || { x: (ax + bx) / 2, y: (ay + by) / 2, z: (az + bz) / 2, error: Infinity };
}

function costOfEdge(xyz, quadrics, a, b) {
  return collapseTarget(xyz, quadrics, a, b).error;
}

/**
 * Collapses `b` into `a`, answering how many faces that removed, or -1 when it must not happen.
 *
 * A collapse is refused when it would turn any surviving face over (`FLIP_LIMIT`) — that is what
 * stops a simplified car from folding through itself — and when the two vertices share no face at
 * all, which means they only meet at a point and merging them would weld two sheets together.
 */
function collapse(xyz, faces, vertexFaces, quadrics, a, b) {
  const shared = [];
  for (const face of vertexFaces[b]) if (vertexFaces[a].has(face)) shared.push(face);
  if (!shared.length) return -1;
  const target = collapseTarget(xyz, quadrics, a, b);
  // Every face that keeps a vertex has to survive the move without turning over.
  const vanishing = new Set(shared);
  for (const face of [...vertexFaces[a], ...vertexFaces[b]]) {
    if (vanishing.has(face)) continue;
    const before = facePlane(xyz, faces, face);
    if (!before) continue;
    const moved = [faces[face * 3], faces[face * 3 + 1], faces[face * 3 + 2]].map(vertex => {
      if (vertex === a || vertex === b) return [target.x, target.y, target.z];
      return [xyz[vertex * 3], xyz[vertex * 3 + 1], xyz[vertex * 3 + 2]];
    });
    const after = planeOfPoints(moved);
    if (!after) return -1;
    const dot = before[0] * after[0] + before[1] * after[1] + before[2] * after[2];
    if (dot < FLIP_LIMIT) return -1;
  }
  xyz[a * 3] = target.x; xyz[a * 3 + 1] = target.y; xyz[a * 3 + 2] = target.z;
  // Faces on both vertices disappear; the rest of b's faces now name a.
  for (const face of shared) {
    vertexFaces[a].delete(face);
    vertexFaces[b].delete(face);
    faces[face * 3] = faces[face * 3 + 1] = faces[face * 3 + 2] = -1;
  }
  for (const face of [...vertexFaces[b]]) {
    for (let corner = 0; corner < 3; corner++) if (faces[face * 3 + corner] === b) faces[face * 3 + corner] = a;
    vertexFaces[a].add(face);
    vertexFaces[b].delete(face);
  }
  for (let index = 0; index < QUADRIC_STRIDE; index++) quadrics[a * QUADRIC_STRIDE + index] += quadrics[b * QUADRIC_STRIDE + index];
  return shared.length;
}

function planeOfPoints([p0, p1, p2]) {
  const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
  const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const length = Math.hypot(nx, ny, nz);
  if (!(length > 1e-12)) return null;
  return [nx / length, ny / length, nz / length, length / 2];
}

/** The vertices `vertex` now shares an edge with. */
function neighboursOf(faces, vertexFaces, vertex) {
  const out = new Set();
  for (const face of vertexFaces[vertex]) {
    for (let corner = 0; corner < 3; corner++) {
      const other = faces[face * 3 + corner];
      if (other !== vertex && other >= 0) out.add(other);
    }
  }
  return out;
}

function compact(xyz, faces, dead, vertexCount, faceCount, collapsed) {
  const remap = new Int32Array(vertexCount).fill(-1);
  const positions = [];
  const indices = [];
  for (let face = 0; face < faceCount; face++) if (faces[face * 3] >= 0) {
    for (let corner = 0; corner < 3; corner++) {
      const vertex = faces[face * 3 + corner];
      if (remap[vertex] < 0) {
        remap[vertex] = positions.length / 3;
        positions.push(xyz[vertex * 3], xyz[vertex * 3 + 1], xyz[vertex * 3 + 2]);
      }
      indices.push(remap[vertex]);
    }
  }
  void dead; void vertexCount;
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices),
    triangles: indices.length / 3, collapsed };
}

/** A binary heap of edges keyed by their collapse cost, with lazy removal through versions. */
class EdgeHeap {
  constructor() { this.items = []; }
  push(cost, a, b, versionA, versionB) {
    const items = this.items;
    items.push({ cost, a, b, versionA, versionB });
    let at = items.length - 1;
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if (items[parent].cost <= items[at].cost) break;
      const swap = items[parent]; items[parent] = items[at]; items[at] = swap;
      at = parent;
    }
  }
  pop() {
    const items = this.items;
    if (!items.length) return null;
    const top = items[0], last = items.pop();
    if (items.length) {
      items[0] = last;
      let at = 0;
      for (;;) {
        const left = at * 2 + 1, right = left + 1;
        let smallest = at;
        if (left < items.length && items[left].cost < items[smallest].cost) smallest = left;
        if (right < items.length && items[right].cost < items[smallest].cost) smallest = right;
        if (smallest === at) break;
        const swap = items[at]; items[at] = items[smallest]; items[smallest] = swap;
        at = smallest;
      }
    }
    return top;
  }
}
