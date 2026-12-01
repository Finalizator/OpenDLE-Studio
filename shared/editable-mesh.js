// Indexed surface geometry used for topology edits. Faces retain their material fields.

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
