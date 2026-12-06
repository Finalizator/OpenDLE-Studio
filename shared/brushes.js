// Plane brushes, the way TrenchBroom thinks of them.
//
// A brush is a convex volume bounded by faces. Each face is a plane plus its texture axes,
// and the form the mapper edits — vertices, edges, the polygon of a face — is *derived* from
// the planes rather than stored. That is what makes TrenchBroom's editing behave the way it
// does: dragging a vertex keeps every face through that vertex planar, and clipping a brush
// is just adding one more half-space rather than rebuilding a mesh.
//
// A face stores the three points its plane goes through, so a brush survives a JSON round
// trip and remains editable by any tool.

import { MAX_BRUSHES, newId } from './project.js';
import { createMeshFace, deleteMeshComponents, editableMeshEdges, insetMeshFace, invertMeshFaces, knifeMeshFace, knifeMeshEdges, knifeMeshPath, knifeMeshPaths, loopCutMesh,
  requireConvexFace } from './editable-mesh.js';
import { triangulateProfile } from './ramp-profile.js';
import { brushFaceUv } from './uv.js';

const EPS = 1e-5;
/** How many brushes a single subtraction may produce before it is refused as absurd. */
export const MAX_CSG_PIECES = 64;

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const magnitude = a => Math.hypot(a[0], a[1], a[2]);
const normalize = a => { const l = magnitude(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const samePoint = (a, b) => Math.abs(a[0] - b[0]) < EPS && Math.abs(a[1] - b[1]) < EPS && Math.abs(a[2] - b[2]) < EPS;

/** The plane a face lies in, normalised so `distance` is a world offset along `normal`. */
export function facePlane(face) {
  const points = face?.points;
  if (!Array.isArray(points) || points.length < 3) throw new Error('A brush face needs three points');
  const [a, b, c] = points;
  const normal = normalize(cross(sub(b, a), sub(c, a)));
  return { normal, distance: dot(normal, a) };
}

/** A face whose plane is given directly: three points on the plane, ordered to yield `normal`. */
export function faceFromPlane(normal, distance, patch = {}) {
  const n = normalize(normal);
  const basis = Math.abs(n[0]) < .9 ? cross(n, [1, 0, 0]) : cross(n, [0, 1, 0]);
  const u = normalize(basis), v = normalize(cross(n, u));
  const origin = mul(n, distance);
  return {
    points: [origin, add(origin, u), add(origin, v)],
    texture: null, offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1, rotation: 0,
    ...patch,
  };
}

/** The faces of a brush, accepting brushes written before faces were stored. */
export function facesOf(brush) {
  if (Array.isArray(brush?.faces) && brush.faces.length) return brush.faces;
  if (Array.isArray(brush?.planes)) {
    return brush.planes.map(plane => faceFromPlane(plane.normal, plane.distance,
      { texture: plane.material ?? null, offsetX: plane.offsetX || 0, offsetY: plane.offsetY || 0,
        scaleX: plane.scale ?? 1, scaleY: plane.scale ?? 1, rotation: plane.rotation || 0 }));
  }
  return [];
}

/**
 * True when a brush is a body of water rather than something solid.
 *
 * The kind is the one question every reader asks — collision, traces, surfaces, the renderer —
 * so it lives beside the geometry those readers already import.
 */
export function isWaterBrush(brush) {
  return brush?.kind === 'water';
}

/**
 * True when a brush is not drawn but is still there.
 *
 * An invisible brush is solid in every sense the game cares about — the player walks into it, a
 * monster cannot see through it, a bullet stops in it, because `collisionMesh` and `brushVolumes`
 * ask what a brush *is* and never whether it is drawn. Only the two things that draw a level skip
 * it: `batchBrushes` (the 3D view and the preview) and the world bake the exported game renders
 * from. A compiled map already arrives with brushes like this — a `clip` brush is invisible to the
 * eye and solid to the player (`shared/bsp.js`) — which is why the flag and its readers exist.
 */
export function isInvisibleBrush(brush) {
  return brush?.visible === false;
}

/**
 * Hide brushes from the game, or draw them again.
 *
 * The whole selection, because a mapper who selected ten brushes to make a collider meant ten: the
 * same reason locking is a set action.
 */
export function setBrushesVisible(project, ids, visible) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter(id => id !== undefined && id !== null);
  if (!list.length) throw new Error('No brush is selected');
  for (const id of list) findBrush(project, id).visible = Boolean(visible);
  project.map.worldRevision = (project.map.worldRevision || 0) + 1;
  return list.length;
}

/** Signed distance from a point to a face's plane: positive outside the brush. */
export function faceDistance(face, point) {
  const plane = facePlane(face);
  return dot(plane.normal, point) - plane.distance;
}

function newBrush(faces, extra = {}) {
  return {
    id: newId('brush'), name: 'Brush', layerId: 'default', visible: true, locked: false,
    faces, ...extra,
  };
}

function boxFaces(x0, y0, z0, x1, y1, z1) {
  return [
    faceFromPlane([-1, 0, 0], -x0), faceFromPlane([1, 0, 0], x1),
    faceFromPlane([0, -1, 0], -y0), faceFromPlane([0, 1, 0], y1),
    faceFromPlane([0, 0, -1], -z0), faceFromPlane([0, 0, 1], z1),
  ];
}

export function createBoxBrush(project, bounds) {
  const x0 = Number(bounds.x), y0 = Number(bounds.y), z0 = Number(bounds.z ?? 0);
  const width = Number(bounds.width), depth = Number(bounds.depth), height = Number(bounds.height ?? 128);
  if (![x0, y0, z0, width, depth, height].every(Number.isFinite)) throw new Error('Box brush bounds must be finite');
  if (width <= 0 || depth <= 0 || height <= 0) throw new Error('Box brush width, depth and height must be positive');
  const brush = newBrush(boxFaces(x0, y0, z0, x0 + width, y0 + depth, z0 + height), { name: 'Box brush' });
  project.map.brushes ||= [];
  project.map.brushes.push(brush);
  return brush;
}

/**
 * A wedge is a box cut by one slanted plane, which is exactly how a mapper draws one in
 * TrenchBroom: the same six-faced brush with the top face replaced by the slope.
 */
export function createWedgeBrush(project, bounds) {
  const x = Number(bounds.x), y = Number(bounds.y), z = Number(bounds.z ?? 0);
  const width = Number(bounds.width), depth = Number(bounds.depth), height = Number(bounds.height ?? 128);
  if (![x, y, z, width, depth, height].every(Number.isFinite) || width <= 0 || depth <= 0 || height <= 0)
    throw new Error('Wedge brush bounds must be finite and positive');
  // The slope rises from the low edge at `y` to full height at `y + depth`.
  const slopeNormal = normalize([0, height, depth]);
  const faces = [
    faceFromPlane([-1, 0, 0], -x), faceFromPlane([1, 0, 0], x + width),
    faceFromPlane([0, -1, 0], -y), faceFromPlane([0, 0, -1], -z),
    faceFromPlane(slopeNormal, dot(slopeNormal, [x, y, z + height])),
  ];
  const brush = newBrush(faces, { name: 'Wedge brush' });
  project.map.brushes ||= [];
  project.map.brushes.push(brush);
  return brush;
}

/** A prism over a closed 2D outline — TrenchBroom's "create brush" from a drawn polygon. */
export function createPrismBrush(project, ring, { z = 0, height = 128 } = {}) {
  if (!Array.isArray(ring) || ring.length < 3) throw new Error('A brush needs at least three points');
  if (ring.length > 32) throw new Error('A brush can have at most 32 sides');
  const points = ring.map(point => [Number(point.x), Number(point.y)]);
  if (points.some(point => !Number.isFinite(point[0]) || !Number.isFinite(point[1]))) throw new Error('Brush points must be finite');
  if (!(height > 0)) throw new Error('Brush height must be positive');
  const faces = [faceFromPlane([0, 0, -1], -z), faceFromPlane([0, 0, 1], z + height)];
  // Outline order decides which way each wall faces; normalise it once so every wall looks out.
  let area = 0;
  for (let index = 0; index < points.length; index++) {
    const a = points[index], b = points[(index + 1) % points.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  const ordered = area < 0 ? [...points].reverse() : points;
  for (let index = 0; index < ordered.length; index++) {
    const a = ordered[index], b = ordered[(index + 1) % ordered.length];
    const direction = normalize([b[0] - a[0], b[1] - a[1], 0]);
    const outward = normalize([direction[1], -direction[0], 0]);
    faces.push(faceFromPlane(outward, dot(outward, [a[0], a[1], z])));
  }
  const brush = newBrush(faces, { name: 'Prism brush' });
  project.map.brushes ||= [];
  project.map.brushes.push(brush);
  return brush;
}

/** Intersection of three planes, or null when they are parallel or nearly so. */
function planeIntersection(a, b, c) {
  const determinant = dot(a.normal, cross(b.normal, c.normal));
  if (Math.abs(determinant) < 1e-8) return null;
  const p1 = mul(cross(b.normal, c.normal), a.distance);
  const p2 = mul(cross(c.normal, a.normal), b.distance);
  const p3 = mul(cross(a.normal, b.normal), c.distance);
  return mul(add(add(p1, p2), p3), 1 / determinant);
}

/**
 * The corners of a brush: every triple of planes that meets at a point inside all the other
 * half-spaces. A vertex is not stored, so a brush can never hold a point its faces disagree
 * with — which is what keeps every later edit exact.
 */
export function brushVertices(brush) {
  if (brush.mesh) return brush.mesh.vertices.map(point => [...point]);
  const planes = facesOf(brush).map(facePlane);
  const vertices = [];
  for (let a = 0; a < planes.length - 2; a++) {
    for (let b = a + 1; b < planes.length - 1; b++) {
      for (let c = b + 1; c < planes.length; c++) {
        const point = planeIntersection(planes[a], planes[b], planes[c]);
        if (!point) continue;
        if (!planes.every(plane => dot(plane.normal, point) - plane.distance <= EPS)) continue;
        if (!vertices.some(other => samePoint(other, point))) vertices.push(point);
      }
    }
  }
  return vertices;
}

/** A face's outline, ordered anticlockwise as seen from outside the brush. */
function orderOnPlane(plane, vertices) {
  const points = vertices.filter(point => Math.abs(dot(plane.normal, point) - plane.distance) <= EPS);
  if (points.length < 3) return points;
  const centre = mul(points.reduce((sum, point) => add(sum, point), [0, 0, 0]), 1 / points.length);
  const basis = Math.abs(plane.normal[0]) < .9 ? cross(plane.normal, [1, 0, 0]) : cross(plane.normal, [0, 1, 0]);
  const u = normalize(basis), v = normalize(cross(plane.normal, u));
  return points
    .map(point => ({ point, angle: Math.atan2(dot(sub(point, centre), v), dot(sub(point, centre), u)) }))
    .sort((a, b) => a.angle - b.angle)
    .map(entry => entry.point);
}

export function facePolygon(brush, faceIndex) {
  if (brush.mesh) return (brush.mesh.polygons[faceIndex] || []).map(index => [...brush.mesh.vertices[index]]);
  const faces = facesOf(brush);
  const face = faces[faceIndex];
  if (!face) return [];
  return orderOnPlane(facePlane(face), brushVertices(brush));
}

/**
 * Every face's outline in one pass, for callers that want all of them.
 *
 * `facePolygon` re-derives the brush's vertices on every call, which is fine for the one face the
 * editor is dragging and ruinous for a level of a thousand brushes built from a compiled map: the
 * corner search is cubic in the number of planes.
 */
export function brushPolygons(brush) {
  if (brush.mesh) return brush.mesh.polygons.map(polygon => polygon.map(index => [...brush.mesh.vertices[index]]));
  const planes = facesOf(brush).map(facePlane);
  const vertices = brushVertices(brush);
  return planes.map(plane => orderOnPlane(plane, vertices));
}

function adjacentOnPolygon(points, a, b) {
  for (let index = 0; index < points.length; index++) {
    const current = points[index], next = points[(index + 1) % points.length];
    if (samePoint(current, a) && samePoint(next, b)) return true;
    if (samePoint(current, b) && samePoint(next, a)) return true;
  }
  return false;
}

/** Everything the editor needs to draw a brush: corners, edges, and each face's outline. */
export function brushGeometry(brush) {
  const faces = facesOf(brush);
  const vertices = brushVertices(brush);
  if (brush.mesh) {
    const polygons = brushPolygons(brush).map((points, index) => ({ index, plane: facePlane(faces[index]), points }));
    const edges = editableMeshEdges({ vertices, faces: brush.mesh.polygons.map(indices => ({ vertices: indices })) })
      .map(edge => edge.vertices.map(index => vertices[index]));
    return { vertices, edges, faces: polygons };
  }
  const polygons = faces.map((face, index) => {
    const plane = facePlane(face);
    return { index, plane, points: orderOnPlane(plane, vertices) };
  });
  const edges = [];
  for (let a = 0; a < vertices.length; a++) {
    for (let b = a + 1; b < vertices.length; b++) {
      const shared = polygons.filter(polygon => polygon.points.some(point => samePoint(point, vertices[a]))
        && polygon.points.some(point => samePoint(point, vertices[b]))
        && adjacentOnPolygon(polygon.points, vertices[a], vertices[b]));
      if (shared.length >= 2) edges.push([vertices[a], vertices[b]]);
    }
  }
  return { vertices, edges, faces: polygons };
}

/** Polygon triangles share the same triangulation in rendering, collision and traces. */
export function brushPolygonTriangles(polygon) {
  if (polygon.length < 3) return [];
  if (polygon.length === 3) {
    if (magnitude(cross(sub(polygon[1], polygon[0]), sub(polygon[2], polygon[0]))) < EPS)
      throw new Error('A mesh face cannot be degenerate');
    return [[0, 1, 2]];
  }
  const normal = polygon.reduce((sum, point, index) => {
    const next = polygon[(index + 1) % polygon.length];
    return [sum[0] + (point[1] - next[1]) * (point[2] + next[2]),
      sum[1] + (point[2] - next[2]) * (point[0] + next[0]),
      sum[2] + (point[0] - next[0]) * (point[1] + next[1])];
  }, [0, 0, 0]);
  const axis = normal.map(Math.abs).indexOf(Math.max(...normal.map(Math.abs)));
  const axes = [0, 1, 2].filter(index => index !== axis);
  const points = polygon.map(point => ({ x: point[axes[0]], z: point[axes[1]] }));
  const orient = (a, b, c) => (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
  const between = (a, b, c) => c.x >= Math.min(a.x, b.x) - EPS && c.x <= Math.max(a.x, b.x) + EPS
    && c.z >= Math.min(a.z, b.z) - EPS && c.z <= Math.max(a.z, b.z) + EPS;
  for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) {
    const nextI = (i + 1) % points.length, nextJ = (j + 1) % points.length;
    if (i === nextJ || j === nextI) continue;
    const a = points[i], b = points[nextI], c = points[j], d = points[nextJ];
    const p = orient(a, b, c), q = orient(a, b, d), r = orient(c, d, a), s = orient(c, d, b);
    if ((p * q < -EPS && r * s < -EPS)
      || (Math.abs(p) < EPS && between(a, b, c)) || (Math.abs(q) < EPS && between(a, b, d))
      || (Math.abs(r) < EPS && between(c, d, a)) || (Math.abs(s) < EPS && between(c, d, b)))
      throw new Error('A mesh face cannot cross or touch itself');
  }
  return triangulateProfile(points);
}

function editableBrushMesh(brush) {
  if (isWaterBrush(brush)) throw new Error('Water volumes cannot be edited as surface meshes');
  const geometry = brushGeometry(brush);
  return { vertices: geometry.vertices.map(point => [...point]), faces: geometry.faces.filter(face => face.points.length >= 3).map(face => {
    const { points: _points, ...material } = facesOf(brush)[face.index];
    return { ...material, vertices: brush.mesh ? [...brush.mesh.polygons[face.index]]
      : face.points.map(point => geometry.vertices.findIndex(vertex => samePoint(vertex, point))) };
  }) };
}

function putEditableBrushMesh(project, brush, mesh) {
  if (mesh.faces.length > 4096 || mesh.vertices.length > 4096) throw new Error('A mesh can have at most 4096 faces and corners');
  const faces = mesh.faces.map(face => {
    const { vertices, ...material } = face;
    const polygon = vertices.map(index => mesh.vertices[index]);
    const triangle = brushPolygonTriangles(polygon)[0];
    if (!triangle) throw new Error('A mesh face needs three corners');
    return { ...material, points: triangle.map(index => [...polygon[index]]) };
  });
  brush.mesh = { vertices: mesh.vertices.map(point => [...point]), polygons: mesh.faces.map(face => [...face.vertices]) };
  brush.faces = faces;
  delete brush.planes;
  brush.bounds = brushBounds(brush);
  project.map.worldRevision = (project.map.worldRevision || 0) + 1;
}

export function editBrushMesh(project, brushId, operation, ...args) {
  const brush = findBrush(project, brushId), mesh = editableBrushMesh(brush);
  const sourceFaces = brushGeometry(brush).faces.filter(face => face.points.length >= 3).map(face => face.index);
  const mapFace = index => {
    const mapped = sourceFaces.indexOf(index);
    if (mapped < 0) throw new Error('That face no longer exists');
    return mapped;
  };
  const sourceEdges = brushEdgeIndexes(brush), meshEdges = editableMeshEdges(mesh);
  const mapEdge = index => {
    const edge = sourceEdges[index];
    if (!edge) throw new Error('That edge no longer exists');
    const mapped = meshEdges.findIndex(item => item.vertices.includes(edge[0]) && item.vertices.includes(edge[1]));
    if (mapped < 0) throw new Error('That edge no longer exists');
    return mapped;
  };
  if (operation === 'loop') args[0] = mapEdge(args[0]);
  if (operation === 'inset' || operation === 'knife' || operation === 'knifeEdges' || operation === 'knifePath') args[0] = mapFace(args[0]);
  if (operation === 'knifePaths') {
    if (!Array.isArray(args[0])) throw new Error('A knife path needs face segments');
    args[0] = args[0].map(path => ({ ...path, face: mapFace(path.face) }));
  }
  if (operation === 'knifeEdges') { args[1] = mapEdge(args[1]); args[2] = mapEdge(args[2]); }
  if (operation === 'invert') {
    if (!Array.isArray(args[0])) throw new Error('Select existing faces to invert');
    const indexes = args[0].map(mapFace);
    indexes.forEach((index, i) => {
      const sourceFace = facesOf(brush)[args[0][i]], normal = facePlane(sourceFace).normal;
      if (mesh.faces[index].uvBasis) return;
      const origin = brushFaceUv(sourceFace, normal, [0, 0, 0]);
      const axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(point => brushFaceUv(sourceFace, normal, point));
      mesh.faces[index].uvBasis = {
        u: [...axes.map(value => value[0] - origin[0]), origin[0]],
        v: [...axes.map(value => value[1] - origin[1]), origin[1]],
      };
    });
    args[0] = indexes;
  }
  if (operation === 'delete' && args[0]?.edges)
    args[0] = { ...args[0], edges: args[0].edges.map(mapEdge) };
  if (operation === 'delete' && args[0]?.faces)
    args[0] = { ...args[0], faces: args[0].faces.map(mapFace) };
  const result = operation === 'delete' ? { mesh: deleteMeshComponents(mesh, ...args) }
    : operation === 'create' ? createMeshFace(mesh, ...args)
      : operation === 'invert' ? invertMeshFaces(mesh, ...args)
      : operation === 'inset' ? insetMeshFace(mesh, ...args)
      : operation === 'loop' ? loopCutMesh(mesh, ...args)
        : operation === 'knife' ? knifeMeshFace(mesh, ...args)
          : operation === 'knifeEdges' ? knifeMeshEdges(mesh, ...args)
            : operation === 'knifePath' ? knifeMeshPath(mesh, ...args)
              : operation === 'knifePaths' ? knifeMeshPaths(mesh, ...args) : null;
  if (!result) throw new Error('Unknown mesh operation');
  if (!result.mesh.faces.length) { removeBrushes(project, [brushId]); return result; }
  putEditableBrushMesh(project, brush, result.mesh);
  return result;
}

/** Unique brush edges, expressed as indexes into the brush's derived corner list. */
export function brushEdgeIndexes(brush) {
  if (brush.mesh) return editableMeshEdges({ vertices: brush.mesh.vertices,
    faces: brush.mesh.polygons.map(vertices => ({ vertices })) }).map(edge => edge.vertices);
  const { vertices, edges } = brushGeometry(brush);
  return edges.map(edge => edge.map(point => vertices.findIndex(vertex => samePoint(vertex, point))));
}

export function brushBounds(brush) {
  const vertices = brushVertices(brush);
  if (!vertices.length) return { x: 0, y: 0, z: 0, width: 0, depth: 0, height: 0 };
  const xs = vertices.map(point => point[0]), ys = vertices.map(point => point[1]), zs = vertices.map(point => point[2]);
  const minX = Math.min(...xs), minY = Math.min(...ys), minZ = Math.min(...zs);
  return {
    x: minX, y: minY, z: minZ,
    width: Math.max(...xs) - minX, depth: Math.max(...ys) - minY, height: Math.max(...zs) - minZ,
  };
}

/**
 * The highest brush surface above a floor point, or null when no brush covers it.
 *
 * A level made of brushes has no sectors, so "the floor here" has to come from the geometry: the top
 * of the brush the point stands over. That is what an object placed at a click should stand on —
 * in a Half-Life map the floors are at -1600, and placing at height zero put it under the world.
 */
export function brushSurfaceAt(brushes, x, y) {
  let best = null;
  for (const brush of brushes || []) {
    if (brush.visible === false || isWaterBrush(brush)) continue;
    const box = brushBounds(brush);
    if (!Number.isFinite(box.x) || x < box.x || x > box.x + box.width || y < box.y || y > box.y + box.depth) continue;
    if (brush.mesh) {
      for (const polygon of brushPolygons(brush)) for (const indexes of brushPolygonTriangles(polygon)) {
        const [a, b, c] = indexes.map(index => polygon[index]);
        const denominator = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        if (denominator <= EPS) continue;
        const u = ((x - a[0]) * (c[1] - a[1]) - (y - a[1]) * (c[0] - a[0])) / denominator;
        const v = ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / denominator;
        if (u < -EPS || v < -EPS || u + v > 1 + EPS) continue;
        const height = a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]);
        if (best === null || height > best) best = height;
      }
      continue;
    }
    // The *surface* over the point, not the top of its bounding box: on a wedge or a ramp the two
    // are different, and an object placed on the box top floated above the slope.
    let top = null;
    for (const face of facesOf(brush)) {
      const plane = facePlane(face), [nx, ny, nz] = plane.normal;
      // Only a face that points upwards can be stood on; a side face says nothing about the height.
      if (!(nz > .05)) continue;
      const z = (plane.distance - nx * x - ny * y) / nz;
      if (z < box.z - .01 || z > box.z + box.height + .01) continue;
      if (top === null || z > top) top = z;
    }
    // A box test is not a coverage test: a wedge or a prism is smaller than its bounding box, so a
    // point beside the slope passed the box test and was told to stand on the brush top — an
    // object placed there floated in the air. The candidate height only counts when the point is
    // actually inside the solid at that height.
    if (top !== null && !brushContains(brush, [x, y, top], .01)) top = null;
    const height = top ?? (brushContains(brush, [x, y, box.z + box.height / 2], .01) ? box.z + box.height : null);
    if (height === null) continue;
    if (best === null || height > best) best = height;
  }
  return best;
}

/**
 * A brush as the game's traces see it: outward half-spaces plus a bounding box.
 *
 * Everything the *game* decides — whether a monster sees the player, whether it can take a step,
 * where a rocket stops, where a bullet lands — asks `geometryDistance`, which knew only about
 * sector walls, floors and ceilings. A level with brushes in it therefore had monsters looking,
 * walking and shooting straight through them. The volumes are what a trace tests, and
 * `shared/brush-trace.js` is the ray test itself.
 *
 * The planes keep the winding the brush was built with, the same convention `faceDistance` and
 * `brushPolygons` already rely on: a face's normal points out, so `normal . point <= distance` is
 * inside. A `passable` brush — the mapper's "passthrough object" — is left out, which is what makes
 * it walkable, shootable and see-through; `passable` is set from the brush menu and skipped by
 * `collisionMesh` too. A water body is left out for the same reason and one more: it has to be
 * transparent to a trace so a swimmer can be shot at *through* the water, and so a monster can
 * see into a pool instead of being blind at its edge.
 */
export function brushVolumes(brushes) {
  const volumes = [];
  for (const brush of brushes || []) {
    if (!brush || brush.passable || isWaterBrush(brush)) continue;
    const faces = facesOf(brush);
    if (!brush.mesh && faces.length < 4) continue;
    const box = brushBounds(brush);
    if (![box.x, box.y, box.z, box.width, box.depth, box.height].every(Number.isFinite)) continue;
    if (brush.mesh) {
      const triangles = brushPolygons(brush).flatMap(polygon =>
        brushPolygonTriangles(polygon).map(indexes => indexes.flatMap(index => polygon[index])));
      volumes.push({ id: brush.id, triangles,
        minX: box.x, minY: box.y, minZ: box.z,
        maxX: box.x + box.width, maxY: box.y + box.depth, maxZ: box.z + box.height });
      continue;
    }
    const planes = [];
    for (const face of faces) {
      const plane = facePlane(face);
      planes.push(plane.normal[0], plane.normal[1], plane.normal[2], plane.distance);
    }
    volumes.push({
      id: brush.id,
      planes,
      minX: box.x, minY: box.y, minZ: box.z,
      maxX: box.x + box.width, maxY: box.y + box.depth, maxZ: box.z + box.height,
    });
  }
  return volumes;
}

/** Whether a point is inside the brush, with an optional margin. */
export function brushContains(brush, point, margin = 0) {
  if (brush.mesh) throw new Error('Surface meshes do not define a convex volume');
  return facesOf(brush).every(face => faceDistance(face, point) <= margin);
}

function findBrush(project, id) {
  const brush = (project.map.brushes || []).find(item => item.id === id);
  if (!brush) throw new Error('That brush no longer exists');
  return brush;
}

function commit(project, brush, faces) {
  // Every geometry edit lands here, so this is the one place that can refuse a brush with no
  // volume left: a grip dragged past the opposite edge, a scale factor of zero or a face pushed
  // through the far side used to be stored as a brush with no corners at all — invisible,
  // unselectable, saved into the map and unsalvageable without undo.
  if (!brush.mesh && !brushVertices({ faces }).length) throw new Error('That edit would flatten the brush to nothing');
  brush.faces = faces;
  delete brush.planes;
  brush.bounds = brushBounds(brush);
  project.map.worldRevision = (project.map.worldRevision || 0) + 1;
  return brush;
}

/** Move a brush: every plane slides along its own normal by the projection of the shift. */
export function moveBrush(project, brushId, shift) {
  const brush = findBrush(project, brushId);
  const delta = [shift.x || 0, shift.y || 0, shift.z || 0];
  if (brush.mesh) {
    const mesh = editableBrushMesh(brush);
    mesh.vertices = mesh.vertices.map(point => add(point, delta));
    putEditableBrushMesh(project, brush, mesh);
    return brush;
  }
  const faces = facesOf(brush).map(face => ({ ...face, points: face.points.map(point => add(point, delta)) }));
  return commit(project, brush, faces);
}

/**
 * Drag a brush face along its own normal — the core TrenchBroom face edit.
 * The face keeps its orientation and texture; only its plane moves.
 */
export function moveBrushFace(project, brushId, faceIndex, distance) {
  const brush = findBrush(project, brushId);
  if (brush.mesh) return moveBrushFaces(project, [{ brushId, faceIndex }], distance)[0];
  const faces = facesOf(brush);
  const face = faces[faceIndex];
  if (!face) throw new Error('That face no longer exists');
  const plane = facePlane(face);
  // A new array, not an edit of `brush.faces`: `commit` refuses an edit that would flatten the
  // brush, and a refusal has to leave the brush it refused untouched. Passing the live array here
  // meant the failed move had already been written into the brush.
  const next = faces.map((entry, index) => index === faceIndex
    ? { ...entry, points: entry.points.map(point => add(point, mul(plane.normal, distance))) }
    : entry);
  return commit(project, brush, next);
}

/** Push several brush planes by the same signed distance along each face normal. */
export function moveBrushFaces(project, targets, distance, { baseline = project } = {}) {
  if (!Array.isArray(targets) || !targets.length) throw new Error('Select at least one brush face');
  if (!Number.isFinite(distance)) throw new Error('Face distance must be finite');
  const grouped = new Map();
  for (const { brushId, faceIndex } of targets) {
    if (!grouped.has(brushId)) grouped.set(brushId, new Set());
    grouped.get(brushId).add(faceIndex);
  }
  const staged = [];
  for (const [id, indexes] of grouped) {
    const base = findBrush(baseline, id), target = findBrush(project, id), original = facesOf(base);
    if ([...indexes].some(index => !Number.isInteger(index) || !original[index]))
      throw new Error('That face no longer exists');
    if (base.mesh) {
      const mesh = editableBrushMesh(base), sums = new Map();
      for (const index of indexes) {
        const normal = facePlane(original[index]).normal;
        for (const vertex of mesh.faces[index].vertices) {
          const entry = sums.get(vertex) || { sum: [0, 0, 0], count: 0 };
          entry.sum = add(entry.sum, normal); entry.count++;
          sums.set(vertex, entry);
        }
      }
      // A corner where several selected faces meet belongs to each of their planes, so it moves
      // along the sum of their normals — that is where the two pushed planes cross. Averaging the
      // normals moved a shared corner half as far as the faces it sits on, which sheared both of
      // them instead of moving them: the same command on the same brush stored as planes gives the
      // box, and this is the mesh-side version of that answer.
      for (const [vertex, entry] of sums)
        mesh.vertices[vertex] = add(mesh.vertices[vertex], mul(entry.sum, distance));
      const stagedBrush = copyBrush(base);
      putEditableBrushMesh({ map: {} }, stagedBrush, mesh);
      staged.push({ target, mesh, faces: null });
      continue;
    }
    const faces = original.map((face, index) => {
      if (!indexes.has(index)) return copyFace(face);
      const plane = facePlane(face);
      return { ...copyFace(face), points: face.points.map(point => add(point, mul(plane.normal, distance))) };
    });
    if (!brushVertices({ faces }).length) throw new Error('That edit would flatten the brush to nothing');
    staged.push({ target, faces });
  }
  for (const { target, faces, mesh } of staged) {
    if (mesh) putEditableBrushMesh(project, target, mesh);
    else commit(project, target, faces);
  }
  return staged.map(entry => entry.target);
}

/**
 * Move one corner, re-fitting every face through it.
 *
 * TrenchBroom keeps the faces meeting at a dragged vertex planar by re-fitting them through
 * the moved point and their two neighbouring corners. Doing the same here means a vertex drag
 * shapes the brush instead of tearing a hole in it.
 */
export function moveBrushVertex(project, brushId, vertexIndex, target) {
  const brush = findBrush(project, brushId);
  return commit(project, brush, refitVertexFaces(brush, vertexIndex, target));
}

function convexFacesFromVertices(brush, vertices, points) {
  if (vertices.length > 40) throw new Error('Partial corner editing supports brushes with at most 40 corners');
  const original = facesOf(brush), polygons = brushPolygons(brush), planes = [];
  for (let a = 0; a < points.length - 2; a++) for (let b = a + 1; b < points.length - 1; b++)
    for (let c = b + 1; c < points.length; c++) {
      let normal = cross(sub(points[b], points[a]), sub(points[c], points[a]));
      if (magnitude(normal) < EPS) continue;
      normal = normalize(normal);
      let distance = dot(normal, points[a]);
      const offsets = points.map(point => dot(normal, point) - distance);
      if (offsets.some(value => value > EPS) && offsets.some(value => value < -EPS)) continue;
      if (offsets.some(value => value > EPS)) { normal = mul(normal, -1); distance = -distance; }
      if (planes.some(plane => magnitude(sub(plane.normal, normal)) < EPS && Math.abs(plane.distance - distance) < EPS)) continue;
      planes.push({ normal, distance });
    }
  if (planes.length < 4 || planes.length > 64) throw new Error('That edit cannot form a valid convex brush');
  return planes.map(plane => {
    let best = -1, score = -Infinity;
    for (let index = 0; index < original.length; index++) {
      const shared = polygons[index].filter(point => {
        const vertexIndex = vertices.findIndex(vertex => samePoint(vertex, point));
        return vertexIndex >= 0 && Math.abs(dot(plane.normal, points[vertexIndex]) - plane.distance) < EPS;
      }).length;
      const candidate = shared * 2 + dot(facePlane(original[index]).normal, plane.normal);
      if (candidate > score) { score = candidate; best = index; }
    }
    const { points: _points, ...material } = original[best];
    return faceFromPlane(plane.normal, plane.distance, material);
  });
}

/**
 * Translate selected corners, rebuilding the convex hull where a formerly planar face bends.
 * The returned indexes identify the moved corners in the resulting plane-derived geometry.
 */
export function moveBrushVertices(project, targets, delta, { baseline = project } = {}) {
  if (!Array.isArray(targets) || !targets.length) throw new Error('Select at least one brush corner');
  if (!Array.isArray(delta) || delta.length !== 3 || !delta.every(Number.isFinite))
    throw new Error('Corner movement must be finite');
  const grouped = new Map();
  for (const { brushId, vertexIndex } of targets) {
    if (!grouped.has(brushId)) grouped.set(brushId, new Set());
    grouped.get(brushId).add(vertexIndex);
  }
  const staged = [];
  for (const [id, indexes] of grouped) {
    const base = findBrush(baseline, id), target = findBrush(project, id);
    const vertices = brushVertices(base);
    if ([...indexes].some(index => !Number.isInteger(index) || !vertices[index]))
      throw new Error('That corner no longer exists');
    if (base.mesh) {
      const mesh = editableBrushMesh(base);
      mesh.vertices = mesh.vertices.map((point, index) => indexes.has(index) ? add(point, delta) : point);
      const stagedBrush = copyBrush(base);
      putEditableBrushMesh({ map: {} }, stagedBrush, mesh);
      staged.push({ target, mesh, remapped: [...indexes] });
      continue;
    }
    const points = vertices.map((point, index) => indexes.has(index) ? add(point, delta) : point);
    if (points.some((point, index) => points.slice(0, index).some(other => samePoint(point, other))))
      throw new Error('That edit would merge brush corners');
    let faces;
    if (indexes.size === vertices.length || delta.every(value => value === 0)) {
      faces = transformFaces(base, point => add(point, delta));
    } else {
      faces = convexFacesFromVertices(base, vertices, points);
    }
    const resultVertices = brushVertices({ faces });
    if (points.some(point => !resultVertices.some(vertex => samePoint(vertex, point))))
      throw new Error('That edit would put a corner inside the brush');
    const remapped = [...indexes].map(index => resultVertices.findIndex(point => samePoint(point, points[index])));
    staged.push({ target, faces, remapped });
  }
  for (const entry of staged) {
    if (entry.mesh) putEditableBrushMesh(project, entry.target, entry.mesh);
    else commit(project, entry.target, entry.faces);
  }
  return staged.flatMap(entry => entry.remapped.map(vertexIndex => ({ brushId: entry.target.id, vertexIndex })));
}

/** Delete corners by closing the convex hull of those that remain. */
export function deleteBrushVertices(project, targets) {
  if (!Array.isArray(targets) || !targets.length) throw new Error('Select at least one brush corner');
  const grouped = new Map(), staged = [], removed = [];
  for (const { brushId, vertexIndex } of targets) {
    if (!grouped.has(brushId)) grouped.set(brushId, new Set());
    grouped.get(brushId).add(vertexIndex);
  }
  for (const [id, indexes] of grouped) {
    const brush = findBrush(project, id), vertices = brushVertices(brush);
    if ([...indexes].some(index => !Number.isInteger(index) || !vertices[index]))
      throw new Error('That corner no longer exists');
    if (indexes.size === vertices.length) { removed.push(id); continue; }
    const remaining = vertices.filter((_, index) => !indexes.has(index));
    const faces = convexFacesFromVertices(brush, remaining, remaining);
    if (brushVertices({ faces }).length < 4) throw new Error('Deleting those corners would flatten the brush');
    staged.push({ brush, faces });
  }
  for (const { brush, faces } of staged) commit(project, brush, faces);
  if (removed.length) removeBrushes(project, removed);
  return staged.map(({ brush }) => brush.id);
}

/** Move selected edges together, refusing edits that would remove a selected edge from the hull. */
export function moveBrushEdges(project, targets, delta, { baseline = project } = {}) {
  if (!Array.isArray(targets) || !targets.length) throw new Error('Select at least one brush edge');
  const source = new Map(), grouped = new Map();
  for (const { brushId, edgeIndex } of targets) {
    if (!source.has(brushId)) source.set(brushId, brushEdgeIndexes(findBrush(baseline, brushId)));
    const edge = source.get(brushId)[edgeIndex];
    if (!edge || edge.some(index => index < 0)) throw new Error('That edge no longer exists');
    if (!grouped.has(brushId)) grouped.set(brushId, new Set());
    for (const vertexIndex of edge) grouped.get(brushId).add(vertexIndex);
  }
  const vertexTargets = [...grouped].flatMap(([brushId, indexes]) =>
    [...indexes].map(vertexIndex => ({ brushId, vertexIndex })));
  const staged = { map: { brushes: [...source.keys()].map(id => copyBrush(findBrush(project, id))) } };
  const remapped = moveBrushVertices(staged, vertexTargets, delta, { baseline });
  const indexMap = new Map(vertexTargets.map((vertex, index) =>
    [`${vertex.brushId}:${vertex.vertexIndex}`, remapped[index].vertexIndex]));
  const output = targets.map(({ brushId, edgeIndex }) => {
    const edge = source.get(brushId)[edgeIndex].map(index => indexMap.get(`${brushId}:${index}`));
    const edges = brushEdgeIndexes(findBrush(staged, brushId));
    const next = edges.findIndex(pair => pair.includes(edge[0]) && pair.includes(edge[1]));
    if (next < 0) throw new Error('That edit would remove a selected edge from the convex brush');
    return { brushId, edgeIndex: next };
  });
  for (const brush of staged.map.brushes) {
    const target = findBrush(project, brush.id);
    if (brush.mesh) putEditableBrushMesh(project, target, editableBrushMesh(brush));
    else commit(project, target, facesOf(brush));
  }
  return output;
}

/** The faces of `brush` after dragging one corner to `target`. Pure, for live drags. */
export function refitVertexFaces(brush, vertexIndex, target) {
  const faces = facesOf(brush).map(copyFace);
  const vertices = brushVertices(brush);
  const point = vertices[vertexIndex];
  if (!point) throw new Error('That corner no longer exists');
  const geometry = brushGeometry(brush);
  let changed = 0;
  for (const entry of geometry.faces) {
    const polygon = entry.points;
    const index = polygon.findIndex(corner => samePoint(corner, point));
    if (index < 0) continue;
    const previous = polygon[(index - 1 + polygon.length) % polygon.length];
    const next = polygon[(index + 1) % polygon.length];
    const oldNormal = facePlane(faces[entry.index]).normal;
    const refitNormal = cross(sub(previous, target), sub(next, target));
    if (magnitude(refitNormal) < 1e-6) {
      // The corner collapsed onto its neighbours: slide the old plane instead of making one
      // that cannot be normalised.
      const shift = dot(oldNormal, sub(target, point));
      faces[entry.index] = { ...faces[entry.index], points: faces[entry.index].points.map(value => add(value, mul(oldNormal, shift))) };
    } else {
      // Keep the face pointing the same way: a flipped winding would turn the plane inward and
      // the brush would collapse to the few corners every half-space still agrees on.
      const flip = dot(normalize(refitNormal), oldNormal) < 0;
      faces[entry.index] = { ...faces[entry.index], points: flip ? [target, next, previous] : [target, previous, next] };
    }
    changed++;
  }
  if (!changed) throw new Error('That corner does not belong to a face');
  return faces;
}

function transformFaces(brush, transform) {
  const faces = facesOf(brush).map(face => ({ ...face, points: face.points.map(transform) }));
  return faces;
}

export function scaleBrush(project, brushId, centre, factors) {
  const brush = findBrush(project, brushId);
  const scale = point => [
    centre[0] + (point[0] - centre[0]) * factors[0],
    centre[1] + (point[1] - centre[1]) * factors[1],
    centre[2] + (point[2] - centre[2]) * factors[2],
  ];
  if (brush.mesh) {
    const mesh = editableBrushMesh(brush); mesh.vertices = mesh.vertices.map(scale);
    putEditableBrushMesh(project, brush, mesh); return brush;
  }
  return commit(project, brush, transformFaces(brush, scale));
}

/** Rotate about an axis through `centre`; used by the 3D transform gizmo. */
export function rotateBrush(project, brushId, centre, axis, radians) {
  const brush = findBrush(project, brushId);
  const n = normalize(axis);
  const cos = Math.cos(radians), sin = Math.sin(radians);
  const rotate = point => {
    const offset = sub(point, centre);
    const parallel = mul(n, dot(offset, n));
    const perpendicular = sub(offset, parallel);
    const turned = add(mul(perpendicular, cos), mul(cross(n, perpendicular), sin));
    return add(add(centre, parallel), turned);
  };
  if (brush.mesh) {
    const mesh = editableBrushMesh(brush); mesh.vertices = mesh.vertices.map(rotate);
    putEditableBrushMesh(project, brush, mesh); return brush;
  }
  return commit(project, brush, transformFaces(brush, rotate));
}

function copyFace(face) { return { ...face, points: face.points.map(point => [...point]) }; }
function copyBrush(brush) { return { ...brush, faces: facesOf(brush).map(copyFace) }; }
function freshBrush(brush, faces, id = newId('brush')) {
  const result = { ...brush, id, faces };
  delete result.planes;
  delete result.mesh;
  result.bounds = brushBounds(result);
  return result;
}

/** Extrude a face outwards as a new convex brush with the same footprint and material. */
export function extrudeBrushFace(project, brushId, faceIndex, distance, { direction = null, even = false } = {}) {
  const brush = findBrush(project, brushId);
  const face = facesOf(brush)[faceIndex];
  if (!face) throw new Error('That face no longer exists');
  if (brush.mesh) {
    const mesh = editableBrushMesh(brush);
    requireConvexFace(mesh, mesh.faces[faceIndex]);
  }
  if (!Number.isFinite(distance) || distance <= EPS) throw new Error('Extrusion distance must be positive');
  if ((project.map.brushes || []).length >= MAX_BRUSHES) throw new Error(`A level can contain at most ${MAX_BRUSHES} brushes`);
  const polygon = facePolygon(brush, faceIndex);
  if (polygon.length < 3 || polygon.length > 62) throw new Error('That face cannot be extruded as a brush');
  const plane = facePlane(face);
  if (direction !== null && (!Array.isArray(direction) || direction.length !== 3
    || !direction.every(Number.isFinite) || magnitude(direction) < EPS))
    throw new Error('Extrusion direction must be a nonzero vector');
  const axis = direction === null ? plane.normal : normalize(direction);
  const outward = dot(plane.normal, axis);
  if (outward <= EPS) throw new Error('Extrusion direction must point outward from every selected face');
  const shift = mul(axis, distance / (even ? outward : 1));
  const { points: _points, uvBasis: _uvBasis, ...sideMaterial } = face;
  const base = faceFromPlane(mul(plane.normal, -1), -plane.distance, sideMaterial);
  const cap = { ...copyFace(face), points: face.points.map(point => add(point, shift)) };
  const sides = polygon.map((point, index) => {
    const edge = sub(polygon[(index + 1) % polygon.length], point);
    const normal = normalize(cross(edge, axis));
    return faceFromPlane(normal, dot(normal, point), sideMaterial);
  });
  const result = freshBrush(brush, [base, cap, ...sides]);
  result.name = `${brush.name.slice(0, 90)} extrusion`;
  result.locked = false;
  if (brushVertices(result).length < 4) throw new Error('That face cannot form a closed extrusion');
  project.map.brushes.push(result);
  project.map.worldRevision = (project.map.worldRevision || 0) + 1;
  return result;
}

/**
 * Split a brush by a plane. Clipping in TrenchBroom *is* this operation: the cut is exact
 * because adding a half-space leaves the other faces where the mapper put them.
 */
export function splitBrush(brush, plane) {
  if (brush.mesh) throw new Error('Solid splitting is not available for surface meshes');
  const vertices = brushVertices(brush);
  if (!vertices.length) return { front: null, back: null, untouched: true };
  const distances = vertices.map(point => dot(plane.normal, point) - plane.distance);
  const maxDistance = Math.max(...distances), minDistance = Math.min(...distances);
  // `front` is the half the normal points at, which is what the general case below builds. These
  // two early answers used to name the halves the other way round, and `subtractBrush` reads them
  // as they are named: a cutter that shaved a face off a brush therefore put the whole brush on the
  // "outside" pile and subtract appeared to do nothing at all.
  if (minDistance >= -EPS) return { front: brush, back: null, untouched: true };
  if (maxDistance <= EPS) return { front: null, back: brush, untouched: true };
  const normal = normalize(plane.normal);
  const front = freshBrush(brush, [...facesOf(brush).map(copyFace), faceFromPlane(mul(normal, -1), -plane.distance)]);
  const back = freshBrush(brush, [...facesOf(brush).map(copyFace), faceFromPlane(normal, plane.distance)]);
  return { front, back, untouched: false };
}

/** Replace a brush with the requested halves of a clipping plane. */
export function clipBrush(project, brushId, plane, { keepBoth = false } = {}) {
  const brush = findBrush(project, brushId);
  if (brush.mesh) throw new Error('Solid clipping is not available for surface meshes');
  if (keepBoth && (project.map.brushes || []).length >= MAX_BRUSHES)
    throw new Error(`A level can contain at most ${MAX_BRUSHES} brushes`);
  if (facesOf(brush).length >= 64) throw new Error('A clipped brush cannot have more than 64 faces');
  const { front, back, untouched } = splitBrush(brush, plane);
  if (untouched) throw new Error('The clipping plane does not cross that brush');
  const index = project.map.brushes.findIndex(item => item.id === brushId);
  const replacements = [];
  if (back) replacements.push({ ...back, id: brushId, name: brush.name, layerId: brush.layerId });
  if (keepBoth && front) replacements.push({ ...front, name: `${brush.name} 2`, layerId: brush.layerId });
  if (!replacements.length) replacements.push({ ...(back || front), id: brushId });
  project.map.brushes.splice(index, 1, ...replacements);
  project.map.worldRevision = (project.map.worldRevision || 0) + 1;
  return replacements;
}

/**
 * CSG subtract: A minus B, as the set of convex pieces of A that lie outside B.
 * Each plane of B cuts the parts still inside it — the standard BSP subdivision.
 */
export function subtractBrush(project, brushId, cutterIds) {
  const target = findBrush(project, brushId);
  const cutters = (project.map.brushes || []).filter(brush => cutterIds.includes(brush.id) && brush.id !== brushId);
  if (target.mesh || cutters.some(brush => brush.mesh)) throw new Error('Solid subtraction is not available for surface meshes');
  if (!cutters.length) throw new Error('Select a second brush to subtract');
  // A piece in front of one of a cutter's planes is outside *that* cutter for good, but not
  // outside the next one: subtracting several cutters has to carve what survived each of them, or
  // the result is A − (B ∩ C) and the hole is only as big as the cutters' overlap.
  let pieces = [copyBrush(target)];
  for (const cutter of cutters) {
    const survivors = [];
    for (const face of facesOf(cutter)) {
      if (!pieces.length) break;
      const plane = facePlane(face);
      const nextInside = [];
      for (const piece of pieces) {
        const { front, back } = splitBrush(piece, plane);
        if (front) survivors.push(front);
        if (back) nextInside.push(back);
      }
      pieces = nextInside;
    }
    pieces = survivors;
  }
  const outside = pieces;
  if (outside.length > MAX_CSG_PIECES) throw new Error(`Subtracting would create ${outside.length} brushes; simplify the selection`);
  const index = project.map.brushes.findIndex(brush => brush.id === brushId);
  const results = outside.map((piece, order) => ({
    ...piece, id: order === 0 ? brushId : newId('brush'),
    name: order === 0 ? target.name : `${target.name} ${order + 1}`,
    layerId: target.layerId, bounds: brushBounds(piece),
  }));
  project.map.brushes.splice(index, 1, ...results);
  project.map.worldRevision = (project.map.worldRevision || 0) + 1;
  return results;
}

/**
 * CSG merge. TrenchBroom only merges brushes whose union is still a convex volume; if the
 * combined planes leave a corner outside, the merge is refused instead of producing a brush
 * that cannot be clipped or textured properly.
 */
export function mergeBrushes(project, brushIds) {
  const brushes = (project.map.brushes || []).filter(brush => brushIds.includes(brush.id));
  if (brushes.some(brush => brush.mesh)) throw new Error('Solid merging is not available for surface meshes');
  if (brushes.length < 2) throw new Error('Select at least two brushes to merge');
  const others = id => brushes.filter(brush => brush.id !== id);
  const faces = [];
  // A convex solid has one face per plane, so two faces on the same plane are the same wall seen
  // twice: two boxes side by side keep their coplanar outer faces and the merged brush then draws
  // that wall twice, which texturing one of them does not fix.
  const seenPlanes = new Set();
  const planeKey = plane => `${plane.normal.map(value => value.toFixed(4)).join(',')}|${plane.distance.toFixed(3)}`;
  for (const brush of brushes) {
    facesOf(brush).forEach((face, index) => {
      const plane = facePlane(face);
      const polygon = facePolygon(brush, index);
      const hidden = others(brush.id).some(other => {
        // A face shared with another brush is an internal wall: the two brushes meet there and
        // the merged volume continues past it. Its centroid sits exactly on the other brush's
        // boundary, which is why the strict "inside" test alone never removes it.
        const mirrored = facesOf(other).some(otherFace => {
          const otherPlane = facePlane(otherFace);
          return dot(plane.normal, otherPlane.normal) < -1 + 1e-6
            && Math.abs(plane.distance + otherPlane.distance) < 1e-4;
        });
        if (mirrored) return true;
        return polygon.length >= 3 && polygon.every(point => brushContains(other, point, -EPS));
      });
      if (hidden) return;
      const key = planeKey(plane);
      if (seenPlanes.has(key)) return;
      seenPlanes.add(key);
      faces.push(copyFace(face));
    });
  }
  const candidate = { faces };
  const vertices = brushVertices(candidate);
  if (faces.length < 4 || vertices.length < 4) throw new Error('Merged brushes do not form a closed volume');
  // A convex union means two things, and testing only `vertices` tested nothing: those points are
  // the candidate's own corners, so every one of them lies inside every candidate plane by
  // construction. The real conditions are that no input corner sticks out of the candidate, and
  // that the candidate adds no corner the inputs do not hold — the second one is what refuses two
  // boxes that touch along an edge, whose enclosing block is 4 million units of wall where the
  // mapper drew 2.
  const outsiders = brushes.some(brush => brushVertices(brush)
    .some(point => faces.some(face => faceDistance(face, point) > EPS)));
  if (outsiders) throw new Error('Brushes cannot be merged: their union is not convex');
  const invented = vertices.some(point => !brushes.some(brush => brushContains(brush, point, EPS)));
  if (invented) throw new Error('Brushes cannot be merged: their union is not convex');
  for (let index = 0; index < faces.length; index++) {
    if (facePolygon(candidate, index).length < 3) throw new Error('Brushes cannot be merged: a face would be lost');
  }
  const merged = {
    id: newId('brush'), name: brushes[0].name, layerId: brushes[0].layerId, locked: false,
    // Merging invisible brushes must not make the result appear: the polygon they make is the
    // collider the mapper built, and its visibility came from the parts.
    visible: brushes.every(brush => brush.visible === false) ? false : true,
    // The same rule for the two traits that decide what the brush *is*: merging water into water,
    // or a passthrough object into a passthrough object, must not turn the union into a solid wall
    // the player suddenly collides with. A merge of mixed kinds stays solid, which is what the
    // mapper asked for by merging a wall with a pool.
    ...(brushes.every(brush => brush.passable) ? { passable: true } : {}),
    ...(brushes.every(isWaterBrush) ? { kind: 'water', water: structuredClone(brushes[0].water || {}) } : {}),
    faces, bounds: brushBounds(candidate),
  };
  const firstIndex = project.map.brushes.findIndex(brush => brush.id === brushes[0].id);
  project.map.brushes = project.map.brushes.filter(brush => !brushIds.includes(brush.id));
  project.map.brushes.splice(Math.max(0, firstIndex), 0, merged);
  project.map.worldRevision = (project.map.worldRevision || 0) + 1;
  return merged;
}

/**
 * Hollow: keep a wall of `thickness` under every face and remove the middle.
 * Each wall is the original brush cut by a plane parallel to that face, moved inwards.
 */
export function hollowBrush(project, brushId, thickness) {
  const brush = findBrush(project, brushId);
  if (brush.mesh) throw new Error('Hollowing is not available for surface meshes');
  if (!(thickness > 0)) throw new Error('Wall thickness must be positive');
  const walls = [];
  const faces = facesOf(brush);
  const vertices = brushVertices(brush);
  for (let index = 0; index < faces.length; index++) {
    const plane = facePlane(faces[index]);
    const inner = faceFromPlane(mul(plane.normal, -1), -(plane.distance - thickness));
    // The inner plane has to cut the brush. A thickness as wide as the brush puts that plane on — or
    // past — the far side, and the "wall" it makes is the whole brush again: hollowing a 64 unit box
    // 200 units deep used to replace it with six solid copies stacked on top of each other instead
    // of refusing, so the level silently grew five overlapping walls nobody could see.
    if (!vertices.some(vertex => faceDistance(inner, vertex) > EPS)) continue;
    const slab = freshBrush(brush, [...facesOf(brush).map(copyFace), inner]);
    if (brushVertices(slab).length >= 4) walls.push({ ...slab, name: `${brush.name} wall ${index + 1}` });
  }
  if (!walls.length) throw new Error('The brush is too thin to hollow at that thickness');
  const at = project.map.brushes.findIndex(item => item.id === brushId);
  project.map.brushes.splice(at, 1, ...walls);
  project.map.worldRevision = (project.map.worldRevision || 0) + 1;
  return walls;
}

/** Apply a texture (or the editor's white filler) and its UV settings to one face. */
/** UV fields an imported face keeps a basis instead of. Editing one replaces the basis with it. */
const PARAXIAL_KEYS = ['offsetX', 'offsetY', 'scaleX', 'scaleY', 'rotation'];

/**
 * Give a brush a kind: an ordinary solid one, or a body of water.
 *
 * `water` is the record `shared/water.js` reads. Converting keeps it, so a mapper who tries a
 * water body and turns it solid again gets the settings back when they turn it wet again; only
 * `kind` decides what the brush *is*, and every reader asks that one question.
 */
export function setBrushKind(project, brushId, kind, water) {
  const brush = findBrush(project, brushId);
  if (brush.mesh && kind === 'water') throw new Error('A surface mesh cannot be a water volume');
  if (kind === 'solid' || kind === undefined || kind === null) delete brush.kind;
  else if (kind === 'water') brush.kind = 'water';
  else throw new Error(`Unknown brush kind: ${kind}`);
  if (kind === 'water' && water) brush.water = { ...(brush.water || {}), ...water, current: { ...(brush.water?.current || {}), ...(water.current || {}) } };
  else if (kind === 'water' && !brush.water) brush.water = {};
  project.map.worldRevision = (project.map.worldRevision || 0) + 1;
  return brush;
}

export function setBrushFaceMaterial(project, brushId, faceIndex, patch) {
  const brush = findBrush(project, brushId);
  const faces = facesOf(brush);
  if (!faces[faceIndex]) throw new Error('That face no longer exists');
  const changed = { ...faces[faceIndex], ...patch };
  // A Quake 3 brush primitive's basis cannot always be written as offset + rotation + scale, so it
  // is kept as a basis. Asking for a specific offset or scale means the mapper wants the paraxial
  // form, and leaving the basis in place would make their edit do nothing.
  if (changed.uvBasis && PARAXIAL_KEYS.some(key => key in patch)) delete changed.uvBasis;
  faces[faceIndex] = changed;
  return commit(project, brush, faces);
}

/** Copies one brush, keeping nothing shared with the original. */
export function duplicateBrush(project, brushId, shift = { x: 0, y: 0, z: 0 }) {
  const brush = findBrush(project, brushId);
  const copy = copyBrush(brush);
  copy.id = newId('brush');
  copy.name = `${brush.name} copy`;
  if (brush.mesh) {
    const mesh = editableBrushMesh(brush), delta = [shift.x || 0, shift.y || 0, shift.z || 0];
    mesh.vertices = mesh.vertices.map(point => add(point, delta));
    putEditableBrushMesh(project, copy, mesh);
    project.map.brushes.push(copy);
    return copy;
  }
  copy.faces = copy.faces.map(face => ({ ...face, points: face.points.map(point => add(point, [shift.x || 0, shift.y || 0, shift.z || 0])) }));
  copy.bounds = brushBounds(copy);
  project.map.brushes.push(copy);
  return copy;
}

/**
 * A clipping plane from a line drawn in an orthographic view.
 *
 * TrenchBroom's clip tool works in the 2D views: a line drawn on the screen is swept along the
 * axis the view looks down, so the plane stands vertically through that line.
 */
export function clipPlaneFromView(projection, a, b) {
  const du = Number(b.u ?? b.x) - Number(a.u ?? a.x);
  const dv = Number(b.v ?? b.y) - Number(a.v ?? a.y);
  if (!Number.isFinite(du) || !Number.isFinite(dv) || Math.hypot(du, dv) < 1) {
    throw new Error('Drag a line at least one unit long to clip');
  }
  // The plane runs along the drawn line; its normal is the perpendicular in the view.
  let normal, point;
  if (projection === 'xz') {
    normal = normalize([dv, 0, -du]);
    point = [Number(a.u ?? a.x), 0, Number(a.v ?? a.y)];
  } else if (projection === 'yz') {
    normal = normalize([0, dv, -du]);
    point = [0, Number(a.u ?? a.x), Number(a.v ?? a.y)];
  } else {
    normal = normalize([dv, -du, 0]);
    point = [Number(a.u ?? a.x), Number(a.v ?? a.y), 0];
  }
  return { normal, distance: dot(normal, point) };
}

/**
 * Move the face whose plane is most parallel to an axis until that plane sits at `value`.
 * This is what dragging a brush's edge grip does in a 2D view.
 */
export function setBrushFacePosition(project, brushId, axisIndex, side, value) {
  const brush = findBrush(project, brushId);
  const faces = facesOf(brush);
  const wanted = [0, 0, 0];
  wanted[axisIndex] = side;
  let best = -1, bestAlignment = .5;
  faces.forEach((face, index) => {
    const alignment = dot(facePlane(face).normal, wanted);
    if (alignment > bestAlignment) { bestAlignment = alignment; best = index; }
  });
  if (best < 0) throw new Error('That brush has no face along this axis');
  const plane = facePlane(faces[best]);
  // A grip stops one unit short of the opposite edge instead of collapsing the brush, the same
  // limit the inspector's width/depth/height fields use. Dragging is continuous, so refusing the
  // whole drag with an error would make the brush stop following the pointer.
  const [min, max] = brushExtent(brush, axisIndex);
  const limit = side > 0 ? min + 1 : max - 1;
  value = side > 0 ? Math.max(value, limit) : Math.min(value, limit);
  const anchor = [0, 0, 0];
  anchor[axisIndex] = value;
  // Slide the plane along its own normal until it passes through the anchor: that keeps a
  // slanted face parallel, exactly as dragging it in TrenchBroom does.
  return moveBrushFace(project, brushId, best, dot(plane.normal, anchor) - plane.distance);
}

/**
 * The extent of a brush along one world axis, as `[min, max]`. Used by the 2D grips.
 */
export function brushExtent(brush, axisIndex) {
  const vertices = brushVertices(brush);
  if (!vertices.length) return [0, 0];
  const values = vertices.map(point => point[axisIndex]);
  return [Math.min(...values), Math.max(...values)];
}

/**
 * Apply a live 3D drag to a brush, measured from the project the drag started on.
 *
 * The caller re-runs this on the same working copy for every pointer move, so it has to treat
 * `baseline` as the source of truth — the same rule `dragSelection` follows for entities.
 */
export function brushDragSelection(project, baseline, selection, mode, delta = {}, grid = 0) {
  if (selection.kind === 'brushEdge' && selection.selectedEdges?.length && selection.target) {
    const edge = brushGeometry(findBrush(baseline, selection.id)).edges[selection.index];
    if (!edge) throw new Error('That edge no longer exists');
    const midpoint = edge[0].map((value, axis) => (value + edge[1][axis]) / 2);
    return moveBrushEdges(project, selection.selectedEdges, sub(selection.target, midpoint), { baseline });
  }
  if (selection.kind === 'brushFace' && selection.selectedFaces?.length) {
    return moveBrushFaces(project, selection.selectedFaces, Number(selection.distance ?? delta.distance ?? 0), { baseline });
  }
  if (selection.kind === 'brushVertex' && selection.selectedVertices?.length && selection.target) {
    const point = brushVertices(findBrush(baseline, selection.id))[selection.index];
    if (!point) throw new Error('That corner no longer exists');
    return moveBrushVertices(project, selection.selectedVertices, sub(selection.target, point), { baseline });
  }
  if (selection.kind === 'brush' && selection.group?.length > 1) {
    const snap = value => grid ? Math.round(value / grid) * grid : value;
    const shift = [snap(delta.x || 0), snap(delta.y || 0), snap(delta.z || 0)];
    const staged = [...new Set(selection.group)].map(id => {
      const base = findBrush(baseline, id), target = findBrush(project, id);
      if (base.mesh) {
        const mesh = editableBrushMesh(base);
        mesh.vertices = mesh.vertices.map(point => add(point, shift));
        putEditableBrushMesh({ map: {} }, copyBrush(base), mesh);
        return { target, mesh };
      }
      return { target, faces: facesOf(base).map(face => ({
        ...copyFace(face), points: face.points.map(point => add(point, shift)),
      })),
      };
    });
    for (const { target, faces, mesh } of staged) {
      if (mesh) putEditableBrushMesh(project, target, mesh);
      else commit(project, target, faces);
    }
    return staged[0].target;
  }
  const base = (baseline.map?.brushes || []).find(brush => brush.id === selection.id);
  const target = (project.map?.brushes || []).find(brush => brush.id === selection.id);
  if (!base || !target) throw new Error('That brush no longer exists');
  const snap = value => grid ? Math.round(value / grid) * grid : value;
  if (base.mesh && selection.kind === 'brush') {
    const mesh = editableBrushMesh(base), shift = [snap(delta.x || 0), snap(delta.y || 0), snap(delta.z || 0)];
    mesh.vertices = mesh.vertices.map(point => add(point, shift));
    putEditableBrushMesh(project, target, mesh);
    return target;
  }
  let faces;
  if (selection.kind === 'brushVertex') {
    const baseVertices = brushVertices(base);
    const point = baseVertices[selection.index];
    if (!point) throw new Error('That corner no longer exists');
    const moved = selection.target
      ? [...selection.target]
      : [point[0] + (delta.x || 0), point[1] + (delta.y || 0), point[2] + (delta.z || 0)];
    if (grid) for (let axis = 0; axis < 3; axis++) moved[axis] = snap(moved[axis]);
    faces = refitVertexFaces(base, selection.index, moved);
  } else if (selection.kind === 'brushFace') {
    const baseFaces = facesOf(base);
    const plane = facePlane(baseFaces[selection.face]);
    const distance = Number(selection.distance ?? delta.distance ?? 0);
    faces = baseFaces.map((face, index) => index === selection.face
      ? { ...copyFace(face), points: face.points.map(point => add(point, mul(plane.normal, distance))) }
      : copyFace(face));
  } else {
    const shift = [snap(delta.x || 0), snap(delta.y || 0), snap(delta.z || 0)];
    faces = facesOf(base).map(face => ({ ...copyFace(face), points: face.points.map(point => add(point, shift)) }));
  }
  // A live drag re-runs on every pointer move, so a shape that lost its volume leaves the brush
  // where it was rather than throwing — the same reason `setBrushFacePosition` clamps instead of
  // refusing. Writing the faces straight through used to skip `commit`'s flatten guard, so a face
  // dragged through its opposite, or a corner dropped onto another, stored a brush with no corners
  // at all: invisible, unselectable, and saved into the map.
  if (brushVertices({ faces }).length < 4) return target;
  target.faces = faces;
  delete target.planes;
  target.bounds = brushBounds(target);
  project.map.worldRevision = (project.map.worldRevision || 0) + 1;
  return target;
}

export function removeBrushes(project, brushIds) {
  const wanted = new Set(brushIds);
  project.map.brushes = (project.map.brushes || []).filter(brush => !wanted.has(brush.id));
  project.map.worldRevision = (project.map.worldRevision || 0) + 1;
}
