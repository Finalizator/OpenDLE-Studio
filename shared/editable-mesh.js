/**
 * Indexed surface geometry for topology edits: deleting faces, edges and corners, creating and
 * inverting faces, inset, loop cut and the mesh knife.
 *
 * A brush is clipped and CSG'd as a convex solid, but an edit that deletes a face, edge or corner
 * turns it into one of these open meshes, whose boundaries stay open in rendering and collision.
 * The limits each operation needs — planar convex faces for inset, triangles and quads for a loop
 * cut — are enforced here rather than in the tool, so the viewport, undo and validation all refuse
 * with the same message.
 */

const EPS = 1e-8;
const edgeKey = (a, b) => a < b ? `${a}:${b}` : `${b}:${a}`;
const copyFace = face => ({ ...face, vertices: [...face.vertices] });

export function requireConvexFace(mesh, face) {
  const points = face.vertices.map(index => mesh.vertices[index]);
  const normal = points.reduce((sum, point, index) => {
    const next = points[(index + 1) % points.length];
    return [sum[0] + (point[1] - next[1]) * (point[2] + next[2]),
      sum[1] + (point[2] - next[2]) * (point[0] + next[0]),
      sum[2] + (point[0] - next[0]) * (point[1] + next[1])];
  }, [0, 0, 0]);
  const length = Math.hypot(...normal);
  if (length < EPS) throw new Error('The face is degenerate');
  const n = normal.map(value => value / length), origin = points[0];
  for (const point of points) {
    const distance = point.reduce((sum, value, axis) => sum + (value - origin[axis]) * n[axis], 0);
    if (Math.abs(distance) > 1e-5) throw new Error('This operation needs a planar face');
  }
  for (let index = 0; index < points.length; index++) {
    const a = points[index], b = points[(index + 1) % points.length], c = points[(index + 2) % points.length];
    const u = b.map((value, axis) => value - a[axis]), v = c.map((value, axis) => value - b[axis]);
    const cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    if (cross.reduce((sum, value, axis) => sum + value * n[axis], 0) < -EPS)
      throw new Error('This operation needs a convex face');
  }
}

export function copyEditableMesh(mesh) {
  return { vertices: mesh.vertices.map(point => [...point]), faces: mesh.faces.map(copyFace) };
}

export function editableMeshEdges(mesh) {
  const edges = new Map();
  mesh.faces.forEach((face, faceIndex) => {
    face.vertices.forEach((a, index) => {
      const b = face.vertices[(index + 1) % face.vertices.length], key = edgeKey(a, b);
      if (!edges.has(key)) edges.set(key, { vertices: [a, b], faces: [] });
      edges.get(key).faces.push(faceIndex);
    });
  });
  return [...edges.values()];
}

/** Remove unused points after a topology edit and return old-to-new indexes. */
function compact(mesh) {
  const used = new Set(mesh.faces.flatMap(face => face.vertices));
  const remap = new Map();
  mesh.vertices = mesh.vertices.filter((_, index) => {
    if (!used.has(index)) return false;
    remap.set(index, remap.size);
    return true;
  });
  for (const face of mesh.faces) face.vertices = face.vertices.map(index => remap.get(index));
  return remap;
}

export function deleteMeshComponents(source, { faces = [], edges = [], vertices = [] } = {}) {
  const mesh = copyEditableMesh(source), edgeList = editableMeshEdges(mesh);
  const deletedFaces = new Set(faces), deletedVertices = new Set(vertices);
  for (const index of faces) if (!mesh.faces[index]) throw new Error('That face no longer exists');
  for (const index of vertices) if (!mesh.vertices[index]) throw new Error('That corner no longer exists');
  for (const index of edges) {
    if (!edgeList[index]) throw new Error('That edge no longer exists');
    for (const face of edgeList[index].faces) deletedFaces.add(face);
  }
  mesh.faces = mesh.faces.flatMap((face, index) => {
    if (deletedFaces.has(index)) return [];
    face.vertices = face.vertices.filter(vertex => !deletedVertices.has(vertex));
    return face.vertices.length >= 3 ? [face] : [];
  });
  compact(mesh);
  return mesh;
}

/** Create a surface from selected corners, following an existing boundary when possible. */
export function createMeshFace(source, indexes) {
  const mesh = copyEditableMesh(source);
  if (!Array.isArray(indexes) || indexes.length < 3 || new Set(indexes).size !== indexes.length
    || indexes.some(index => !Number.isInteger(index) || !mesh.vertices[index]))
    throw new Error('Select at least three distinct corners on the same brush');
  if (mesh.faces.some(face => face.vertices.length === indexes.length && face.vertices.every(index => indexes.includes(index))))
    throw new Error('A face already uses those corners');
  const existing = mesh.faces.findIndex(face => indexes.every(index => face.vertices.includes(index)));
  if (existing >= 0) {
    const face = mesh.faces[existing];
    if (face.vertices.length === 4 && indexes.length === 3) {
      const missing = face.vertices.findIndex(index => !indexes.includes(index));
      const result = knifeMeshFace(mesh, existing, face.vertices[(missing + 1) % 4], face.vertices[(missing + 3) % 4]);
      return { mesh: result.mesh, face: result.faces.find(index =>
        result.mesh.faces[index].vertices.every(vertex => indexes.includes(vertex))) };
    }
    throw new Error('Those corners already lie on a face; use the knife to split it');
  }
  const selected = new Set(indexes), boundary = editableMeshEdges(mesh)
    .filter(edge => edge.faces.length === 1 && edge.vertices.every(index => selected.has(index)));
  const neighbors = new Map(indexes.map(index => [index, []]));
  for (const edge of boundary) {
    const [a, b] = edge.vertices;
    neighbors.get(a).push(b); neighbors.get(b).push(a);
  }
  let ordered = [];
  if (indexes.every(index => neighbors.get(index).length === 2)) {
    let previous = null, current = indexes[0];
    do {
      ordered.push(current);
      const next = neighbors.get(current).find(index => index !== previous);
      previous = current; current = next;
    } while (current !== indexes[0] && !ordered.includes(current) && ordered.length <= indexes.length);
    if (current !== indexes[0] || ordered.length !== indexes.length) ordered = [];
  }
  const origin = mesh.vertices[indexes[0]], v = mesh.vertices[indexes[1]].map((value, axis) => value - origin[axis]);
  let normal = null;
  for (const index of indexes.slice(2)) {
    const w = mesh.vertices[index].map((value, axis) => value - origin[axis]);
    const candidate = [v[1] * w[2] - v[2] * w[1], v[2] * w[0] - v[0] * w[2], v[0] * w[1] - v[1] * w[0]];
    if (Math.hypot(...candidate) > EPS) { normal = candidate; break; }
  }
  if (!normal) throw new Error('The selected corners are collinear');
  const length = Math.hypot(...normal), unit = normal.map(value => value / length);
  if (indexes.some(index => Math.abs(mesh.vertices[index].reduce((sum, value, axis) =>
    sum + (value - origin[axis]) * unit[axis], 0)) > 1e-5))
    throw new Error('The selected corners must be planar');
  if (!ordered.length) {
    const drop = normal.map(Math.abs).indexOf(Math.max(...normal.map(Math.abs)));
    const axes = [0, 1, 2].filter(axis => axis !== drop);
    const center = axes.map(axis => indexes.reduce((sum, index) => sum + mesh.vertices[index][axis], 0) / indexes.length);
    ordered = [...indexes].sort((a, b) => Math.atan2(mesh.vertices[a][axes[1]] - center[1], mesh.vertices[a][axes[0]] - center[0])
      - Math.atan2(mesh.vertices[b][axes[1]] - center[1], mesh.vertices[b][axes[0]] - center[0]));
  }
  let orientation = 0, material = null;
  for (let i = 0; i < ordered.length; i++) {
    const a = ordered[i], b = ordered[(i + 1) % ordered.length];
    const edge = boundary.find(item => item.vertices.includes(a) && item.vertices.includes(b));
    if (!edge) continue;
    material ||= mesh.faces[edge.faces[0]];
    orientation += edge.vertices[0] === a ? -1 : 1;
  }
  if (orientation < 0) ordered.reverse();
  mesh.faces.push({ ...(material || mesh.faces[0]), vertices: ordered });
  return { mesh, face: mesh.faces.length - 1 };
}

export function invertMeshFaces(source, indexes) {
  const mesh = copyEditableMesh(source);
  if (!Array.isArray(indexes) || !indexes.length || new Set(indexes).size !== indexes.length
    || indexes.some(index => !mesh.faces[index])) throw new Error('Select existing faces to invert');
  for (const index of indexes) mesh.faces[index].vertices.reverse();
  return { mesh, faces: [...indexes] };
}

/** Inset one polygon, retaining its material on the cap and surrounding ring. */
export function insetMeshFace(source, faceIndex, offset) {
  const mesh = copyEditableMesh(source), face = mesh.faces[faceIndex];
  if (!face) throw new Error('That face no longer exists');
  requireConvexFace(mesh, face);
  if (!Number.isFinite(offset) || offset <= 0 || offset >= 1)
    throw new Error('Inset offset must be between 0 and 100 percent');
  const centre = [0, 0, 0];
  for (const vertex of face.vertices) for (let axis = 0; axis < 3; axis++)
    centre[axis] += mesh.vertices[vertex][axis] / face.vertices.length;
  const inner = face.vertices.map(vertex => {
    const point = mesh.vertices[vertex];
    mesh.vertices.push(point.map((value, axis) => value + (centre[axis] - value) * offset));
    return mesh.vertices.length - 1;
  });
  const ring = face.vertices.map((vertex, index) => ({ ...face, vertices: [
    vertex, face.vertices[(index + 1) % face.vertices.length], inner[(index + 1) % inner.length], inner[index],
  ] }));
  mesh.faces.splice(faceIndex, 1, { ...face, vertices: inner }, ...ring);
  return { mesh, vertices: inner, face: faceIndex };
}

/** Split a strip across faces, stopping at borders. */
export function loopCutMesh(source, edgeIndex, ratio = 0.5, count = 1) {
  if (!Number.isFinite(ratio) || ratio <= EPS || ratio >= 1 - EPS)
    throw new Error('Loop cut must be inside the edge');
  if (!Number.isInteger(count) || count < 1 || count > 16) throw new Error('Loop cut count must be between 1 and 16');
  const mesh = copyEditableMesh(source), edges = editableMeshEdges(mesh), start = edges[edgeIndex];
  if (!start) throw new Error('That edge no longer exists');
  const pending = [{ a: start.vertices[0], b: start.vertices[1], ratio }], visited = new Set();
  const points = new Map(), cuts = new Map();
  const pointOn = (a, b, amount) => {
    const key = edgeKey(a, b);
    if (points.has(key)) {
      const previous = points.get(key);
      return previous.a === a ? previous.vertices : [...previous.vertices].reverse();
    }
    const vertices = Array.from({ length: count }, (_, index) => {
      const fraction = (index + amount) / count;
      const point = mesh.vertices[a].map((value, axis) => value + (mesh.vertices[b][axis] - value) * fraction);
      mesh.vertices.push(point);
      return mesh.vertices.length - 1;
    });
    points.set(key, { a, vertices });
    return vertices;
  };
  while (pending.length) {
    const { a, b, ratio: amount } = pending.pop(), key = edgeKey(a, b);
    if (visited.has(key)) continue;
    visited.add(key);
    const incident = edges.find(edge => edgeKey(...edge.vertices) === key);
    if (!incident) throw new Error('The loop reached an unknown edge');
    if (incident.faces.length > 2) throw new Error('A loop cut cannot cross a non-manifold edge');
    const edgePoints = pointOn(a, b, amount);
    for (const faceIndex of incident.faces) {
      if (cuts.has(faceIndex)) {
        if (!cuts.get(faceIndex).edges.has(key)) throw new Error('The loop intersects itself on a face');
        continue;
      }
      const face = mesh.faces[faceIndex], list = face.vertices;
      if (list.length !== 3 && list.length !== 4) throw new Error('Loop cuts require triangular or quadrilateral faces');
      let index = list.findIndex((value, i) => value === a && list[(i + 1) % list.length] === b);
      const forward = index >= 0;
      if (!forward) index = list.findIndex((value, i) => value === b && list[(i + 1) % list.length] === a);
      const [v0, v1, v2, v3] = list.map((_, offset) => list[(index + offset) % list.length]);
      const first = forward ? edgePoints : [...edgePoints].reverse();
      const nextRatio = forward ? amount : 1 - amount;
      const opposite = list.length === 4 ? [v3, v2] : [v0, v2];
      const second = pointOn(...opposite, nextRatio);
      const pieces = [];
      pieces.push(list.length === 4 ? [v0, first[0], second[0], v3] : [v0, first[0], second[0]]);
      for (let cut = 0; cut < count - 1; cut++)
        pieces.push([first[cut], first[cut + 1], second[cut + 1], second[cut]]);
      pieces.push([first.at(-1), v1, v2, second.at(-1)]);
      cuts.set(faceIndex, { faces: pieces.map(vertices => ({ ...face, vertices })),
        edges: new Set([key, edgeKey(...opposite)]) });
      pending.push({ a: opposite[0], b: opposite[1], ratio: nextRatio });
    }
  }
  mesh.faces = mesh.faces.flatMap((face, index) => cuts.get(index)?.faces || [face]);
  return { mesh, vertices: [...points.values()].flatMap(entry => entry.vertices) };
}

/** Split one face between two existing, non-adjacent boundary corners. */
export function knifeMeshFace(source, faceIndex, a, b) {
  const mesh = copyEditableMesh(source), face = mesh.faces[faceIndex];
  if (!face) throw new Error('That face no longer exists');
  const start = face.vertices.indexOf(a), end = face.vertices.indexOf(b), count = face.vertices.length;
  if (start < 0 || end < 0 || start === end || (start + 1) % count === end || (end + 1) % count === start)
    throw new Error('Knife points must be non-adjacent corners on the same face');
  const points = face.vertices.map(index => mesh.vertices[index]);
  const normal = points.reduce((sum, point, index) => {
    const next = points[(index + 1) % points.length];
    return [sum[0] + (point[1] - next[1]) * (point[2] + next[2]),
      sum[1] + (point[2] - next[2]) * (point[0] + next[0]),
      sum[2] + (point[0] - next[0]) * (point[1] + next[1])];
  }, [0, 0, 0]);
  const drop = normal.map(Math.abs).indexOf(Math.max(...normal.map(Math.abs)));
  const axes = [0, 1, 2].filter(axis => axis !== drop);
  const polygon = points.map(point => axes.map(axis => point[axis]));
  const p = polygon[start], q = polygon[end], mid = p.map((value, axis) => (value + q[axis]) / 2);
  let inside = false;
  for (let i = 0, j = count - 1; i < count; j = i++) {
    const u = polygon[i], v = polygon[j];
    if ((u[1] > mid[1]) !== (v[1] > mid[1])
      && mid[0] < (v[0] - u[0]) * (mid[1] - u[1]) / (v[1] - u[1]) + u[0]) inside = !inside;
  }
  const orient = (x, y, z) => (y[0] - x[0]) * (z[1] - x[1]) - (y[1] - x[1]) * (z[0] - x[0]);
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    if (i === start || j === start || i === end || j === end) continue;
    const u = polygon[i], v = polygon[j], s1 = orient(p, q, u), s2 = orient(p, q, v);
    const t1 = orient(u, v, p), t2 = orient(u, v, q);
    if (s1 * s2 <= EPS && t1 * t2 <= EPS) throw new Error('The knife line must stay inside the face');
  }
  if (!inside) throw new Error('The knife line must stay inside the face');
  const path = (from, to) => {
    const result = [];
    for (let index = from; ; index = (index + 1) % count) {
      result.push(face.vertices[index]);
      if (index === to) break;
    }
    return result;
  };
  mesh.faces.splice(faceIndex, 1, { ...face, vertices: path(start, end) }, { ...face, vertices: path(end, start) });
  return { mesh, faces: [faceIndex, faceIndex + 1] };
}

/** Split both edges on every adjacent face before connecting their midpoints. */
export function knifeMeshEdges(source, faceIndex, firstEdge, secondEdge) {
  const mesh = copyEditableMesh(source), edges = editableMeshEdges(mesh);
  const first = edges[firstEdge], second = edges[secondEdge];
  if (!first || !second || firstEdge === secondEdge || !first.faces.includes(faceIndex) || !second.faces.includes(faceIndex))
    throw new Error('Select two different edges on the same face');
  const split = edge => {
    const [a, b] = edge.vertices;
    mesh.vertices.push(mesh.vertices[a].map((value, axis) => (value + mesh.vertices[b][axis]) / 2));
    const added = mesh.vertices.length - 1;
    for (const index of edge.faces) {
      const face = mesh.faces[index], list = face.vertices;
      const at = list.findIndex((value, position) => edgeKey(value, list[(position + 1) % list.length]) === edgeKey(a, b));
      if (at < 0) throw new Error('The knife edge no longer exists');
      list.splice(at + 1, 0, added);
    }
    return added;
  };
  const a = split(first), b = split(second);
  const result = knifeMeshFace(mesh, faceIndex, a, b);
  return { ...result, vertices: [a, b] };
}

/** Cut a planar face with an open or closed path. */
export function knifeMeshPath(source, faceIndex, points, triangulateHole) {
  const mesh = copyEditableMesh(source), face = mesh.faces[faceIndex];
  if (!face) throw new Error('That face no longer exists');
  if (!Array.isArray(points) || points.length < 2 || points.length > 64
    || points.some(point => !Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite)))
    throw new Error('A knife path needs 2 to 64 valid points');
  const originalIndexes = [...face.vertices], original = originalIndexes.map(index => mesh.vertices[index]);
  const normal = original.reduce((sum, point, index) => {
    const next = original[(index + 1) % original.length];
    return [sum[0] + (point[1] - next[1]) * (point[2] + next[2]),
      sum[1] + (point[2] - next[2]) * (point[0] + next[0]),
      sum[2] + (point[0] - next[0]) * (point[1] + next[1])];
  }, [0, 0, 0]);
  const length = Math.hypot(...normal);
  if (length < EPS) throw new Error('The face is degenerate');
  const unit = normal.map(value => value / length);
  if (original.some(point => Math.abs(point.reduce((sum, value, axis) =>
    sum + (value - original[0][axis]) * unit[axis], 0)) > 1e-5))
    throw new Error('The knife needs a planar face');
  const drop = normal.map(Math.abs).indexOf(Math.max(...normal.map(Math.abs)));
  const axes = [0, 1, 2].filter(axis => axis !== drop);
  const uv = point => axes.map(axis => point[axis]);
  const cross2 = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const area = ring => ring.reduce((sum, p, i) => sum + p[0] * ring[(i + 1) % ring.length][1]
    - p[1] * ring[(i + 1) % ring.length][0], 0);
  const outer = original.map(uv), sign = Math.sign(area(outer));
  const close = (a, b) => Math.hypot(...a.map((value, i) => value - b[i])) < 1e-5;
  const inside = point => {
    let result = false;
    for (let i = 0, j = outer.length - 1; i < outer.length; j = i++) {
      const a = outer[i], b = outer[j];
      if ((a[1] > point[1]) !== (b[1] > point[1])
        && point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) result = !result;
    }
    return result;
  };
  const closed = points.length >= 4 && close(points[0], points.at(-1));
  const path = (closed ? points.slice(0, -1) : points).map(point => [...point]);
  if (closed && path.length < 3) throw new Error('A closed knife path needs three points');
  const boundary = [];
  for (const point of path) {
    if (Math.abs(point.reduce((sum, value, axis) => sum + (value - original[0][axis]) * unit[axis], 0)) > 1e-4)
      throw new Error('Knife points must lie on the selected face');
    const p = uv(point);
    let found = null;
    for (let i = 0; i < original.length; i++) {
      const a = original[i], b = original[(i + 1) % original.length];
      const edge = b.map((value, axis) => value - a[axis]), len2 = edge.reduce((sum, value) => sum + value * value, 0);
      const t = point.reduce((sum, value, axis) => sum + (value - a[axis]) * edge[axis], 0) / len2;
      const nearest = a.map((value, axis) => value + Math.max(0, Math.min(1, t)) * edge[axis]);
      if (close(point, nearest)) found = { edge: i, t: Math.max(0, Math.min(1, t)) };
    }
    if (!found && !inside(p)) throw new Error('Knife points must stay inside the selected face');
    boundary.push(found);
  }
  if (closed ? boundary.some(Boolean) : boundary.slice(1, -1).some(Boolean))
    throw new Error(closed ? 'A closed knife path must be inside the face'
      : 'An open knife path can only touch the boundary at its endpoints');
  const path2 = path.map(uv), segmentCount = closed ? path.length : path.length - 1;
  for (let i = 0; i < segmentCount; i++) {
    const a = path2[i], b = path2[(i + 1) % path.length];
    if (close(path[i], path[(i + 1) % path.length])) throw new Error('Knife points must be distinct');
    if (!inside([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]))
      throw new Error('Knife segments must stay inside the selected face');
    for (let edge = 0; edge < outer.length; edge++) {
      const c = outer[edge], d = outer[(edge + 1) % outer.length];
      const p = cross2(a, b, c), q = cross2(a, b, d), r = cross2(c, d, a), s = cross2(c, d, b);
      if (p * q < -EPS && r * s < -EPS) throw new Error('Knife segments must stay inside the selected face');
      const onSegment = point => point[0] >= Math.min(a[0], b[0]) - EPS && point[0] <= Math.max(a[0], b[0]) + EPS
        && point[1] >= Math.min(a[1], b[1]) - EPS && point[1] <= Math.max(a[1], b[1]) + EPS
        && !close(point, a) && !close(point, b);
      if (Math.abs(p) < EPS && onSegment(c) || Math.abs(q) < EPS && onSegment(d))
        throw new Error('Knife segments cannot touch another boundary corner');
    }
    for (let j = i + 1; j < segmentCount; j++) {
      if (j === i + 1 || closed && i === 0 && j === segmentCount - 1) continue;
      const c = path2[j], d = path2[(j + 1) % path.length];
      const p = cross2(a, b, c), q = cross2(a, b, d), r = cross2(c, d, a), s = cross2(c, d, b);
      const overlap = Math.max(Math.min(a[0], b[0]), Math.min(c[0], d[0])) <= Math.min(Math.max(a[0], b[0]), Math.max(c[0], d[0])) + EPS
        && Math.max(Math.min(a[1], b[1]), Math.min(c[1], d[1])) <= Math.min(Math.max(a[1], b[1]), Math.max(c[1], d[1])) + EPS;
      if (overlap && p * q <= EPS && r * s <= EPS) throw new Error('The knife path cannot cross itself');
    }
  }
  const vertices = path.map((point, index) => {
    const endpoint = boundary[index];
    if (endpoint && endpoint.t < 1e-5) return face.vertices[endpoint.edge];
    if (endpoint && endpoint.t > 1 - 1e-5) return face.vertices[(endpoint.edge + 1) % face.vertices.length];
    mesh.vertices.push(point);
    return mesh.vertices.length - 1;
  });
  if (new Set(vertices).size !== vertices.length) throw new Error('Knife points must be distinct');
  for (let edge = 0; edge < original.length; edge++) {
    const additions = boundary.map((entry, index) => entry?.edge === edge && entry.t > 1e-5 && entry.t < 1 - 1e-5
      ? { index: vertices[index], t: entry.t } : null).filter(Boolean).sort((a, b) => a.t - b.t);
    if (!additions.length) continue;
    const a = originalIndexes[edge], b = originalIndexes[(edge + 1) % originalIndexes.length];
    for (const other of mesh.faces) {
      const at = other.vertices.findIndex((value, index) => value === a && other.vertices[(index + 1) % other.vertices.length] === b
        || value === b && other.vertices[(index + 1) % other.vertices.length] === a);
      if (at < 0) continue;
      const ordered = other.vertices[at] === a ? additions : [...additions].reverse();
      other.vertices.splice(at + 1, 0, ...ordered.map(item => item.index));
    }
  }
  let replacement;
  if (closed) {
    if (typeof triangulateHole !== 'function') throw new Error('Closed knife paths need a hole triangulator');
    const ring = face.vertices, all = [...ring, ...vertices], projected = all.map(index => uv(mesh.vertices[index]));
    const triangles = triangulateHole(projected.slice(0, ring.length), projected.slice(ring.length));
    if (!Array.isArray(triangles) || triangles.length !== ring.length + vertices.length)
      throw new Error('Cannot triangulate the closed knife path');
    const cap = area(path2) * sign > 0 ? vertices : [...vertices].reverse();
    replacement = triangles.map(triangle => {
      if (triangle.length !== 3 || triangle.some(index => !Number.isInteger(index) || !all[index] && all[index] !== 0))
        throw new Error('Cannot triangulate the closed knife path');
      const ordered = cross2(...triangle.map(index => projected[index])) * sign > 0 ? triangle : [...triangle].reverse();
      return { ...face, vertices: ordered.map(index => all[index]) };
    });
    replacement.push({ ...face, vertices: cap });
  } else if (boundary[0] && boundary.at(-1)) {
    const ring = face.vertices, start = ring.indexOf(vertices[0]), end = ring.indexOf(vertices.at(-1));
    const around = (from, to) => {
      const result = [];
      for (let i = from; ; i = (i + 1) % ring.length) {
        result.push(ring[i]);
        if (i === to) return result;
      }
    };
    if (start === end) throw new Error('Knife endpoints must be different');
    replacement = [
      { ...face, vertices: [...around(start, end), ...vertices.slice(1, -1).reverse()] },
      { ...face, vertices: [...around(end, start), ...vertices.slice(1, -1)] },
    ];
  } else {
    if (typeof triangulateHole !== 'function') throw new Error('Open interior knife paths need a triangulator');
    const ring = face.vertices;
    const cut = boundary.at(-1) ? [...vertices].reverse() : [...vertices];
    let anchor = boundary[0] || boundary.at(-1) ? ring.indexOf(cut[0]) : -1;
    if (anchor < 0) {
      const start = uv(mesh.vertices[cut[0]]);
      const intersects = (a, b, c, d) => {
        const p = cross2(a, b, c), q = cross2(a, b, d), r = cross2(c, d, a), s = cross2(c, d, b);
        const overlap = Math.max(Math.min(a[0], b[0]), Math.min(c[0], d[0])) <= Math.min(Math.max(a[0], b[0]), Math.max(c[0], d[0])) + EPS
          && Math.max(Math.min(a[1], b[1]), Math.min(c[1], d[1])) <= Math.min(Math.max(a[1], b[1]), Math.max(c[1], d[1])) + EPS;
        return overlap && p * q <= EPS && r * s <= EPS;
      };
      anchor = ring.findIndex((index, i) => {
        const point = uv(mesh.vertices[index]);
        if (!inside([(point[0] + start[0]) / 2, (point[1] + start[1]) / 2])) return false;
        if (ring.some((other, j) => j !== i && (j + 1) % ring.length !== i
          && intersects(point, start, uv(mesh.vertices[other]), uv(mesh.vertices[ring[(j + 1) % ring.length]])))) return false;
        return cut.slice(1).every((other, j) => j === 0
          || !intersects(point, start, uv(mesh.vertices[cut[j]]), uv(mesh.vertices[other])));
      });
      if (anchor < 0) throw new Error('Cannot connect the knife path to the face boundary');
    }
    const anchored = ring[anchor] === cut[0];
    const contour = [ring[anchor], ...cut.slice(anchored ? 1 : 0), ...cut.slice(0, -1).reverse(),
      ...(anchored ? [] : [ring[anchor]]), ...ring.slice(anchor + 1), ...ring.slice(0, anchor)];
    const projected = contour.map(index => uv(mesh.vertices[index]));
    const triangles = triangulateHole(projected, []);
    if (!Array.isArray(triangles)) throw new Error('Cannot triangulate the open knife path');
    const counts = new Map();
    let triangleArea = 0;
    replacement = triangles.map(triangle => {
      if (triangle.length !== 3 || triangle.some(index => !Number.isInteger(index) || index < 0 || index >= contour.length))
        throw new Error('Cannot triangulate the open knife path');
      const signed = cross2(...triangle.map(index => projected[index]));
      if (Math.abs(signed) < EPS) throw new Error('Cannot triangulate the open knife path');
      triangleArea += Math.abs(signed);
      const ordered = signed * sign > 0 ? triangle : [...triangle].reverse();
      const indexes = ordered.map(index => contour[index]);
      for (let i = 0; i < 3; i++) {
        const key = edgeKey(indexes[i], indexes[(i + 1) % 3]);
        counts.set(key, (counts.get(key) || 0) + 1);
      }
      return { ...face, vertices: indexes };
    });
    const border = new Set(ring.map((index, i) => edgeKey(index, ring[(i + 1) % ring.length])));
    if (Math.abs(triangleArea - Math.abs(area(ring.map(index => uv(mesh.vertices[index]))))) > 1e-5 * Math.abs(area(outer))
      || [...border].some(key => counts.get(key) !== 1)
      || cut.slice(1).some((index, i) => counts.get(edgeKey(cut[i], index)) !== 2)
      || [...counts].some(([key, count]) => count !== (border.has(key) ? 1 : 2)))
      throw new Error('Cannot triangulate the open knife path');
  }
  mesh.faces.splice(faceIndex, 1, ...replacement);
  return { mesh, vertices };
}

/** Apply connected per-face paths in descending face order so original indexes remain stable. */
export function knifeMeshPaths(source, paths, triangulateHole) {
  if (!Array.isArray(paths) || !paths.length || paths.some(path => !Number.isInteger(path.face))
    || new Set(paths.map(path => path.face)).size !== paths.length)
    throw new Error('A knife path may visit each face only once');
  const edges = editableMeshEdges(source);
  for (let i = 1; i < paths.length; i++) {
    const previous = paths[i - 1], current = paths[i];
    const a = previous.points?.at(-1), b = current.points?.[0];
    const same = (p, q) => Array.isArray(p) && Array.isArray(q) && p.length === 3 && q.length === 3
      && Math.hypot(...p.map((value, axis) => value - q[axis])) < 1e-5;
    if (!same(a, b) || !source.faces[previous.face] || !source.faces[current.face])
      throw new Error('Knife face segments must meet at a shared edge or corner');
    const sharedVertex = source.faces[previous.face].vertices.some(index =>
      source.faces[current.face].vertices.includes(index) && same(a, source.vertices[index]));
    const sharedEdge = edges.some(edge => {
      if (!edge.faces.includes(previous.face) || !edge.faces.includes(current.face)) return false;
      const start = source.vertices[edge.vertices[0]], end = source.vertices[edge.vertices[1]];
      const delta = end.map((value, axis) => value - start[axis]);
      const length = delta.reduce((sum, value) => sum + value * value, 0);
      const t = a.reduce((sum, value, axis) => sum + (value - start[axis]) * delta[axis], 0) / length;
      return t >= 0 && t <= 1 && same(a, start.map((value, axis) => value + t * delta[axis]));
    });
    if (!sharedVertex && !sharedEdge) throw new Error('Knife face segments must meet at a shared edge or corner');
  }
  let mesh = copyEditableMesh(source);
  const vertices = [];
  for (const path of [...paths].sort((a, b) => b.face - a.face)) {
    const result = knifeMeshPath(mesh, path.face, path.points, triangulateHole);
    mesh = result.mesh;
    vertices.push(...result.vertices);
  }
  return { mesh, vertices: [...new Set(vertices)] };
}
