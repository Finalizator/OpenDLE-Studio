/**
 * Geometry cuts on sectors and walls: chord and shaped cuts, stairs, tunnels, and the apertures and
 * passages cut into a Doom wall.
 *
 * A cut is applied by splitting the existing sidedefs at the shape's intersections first, so the new
 * sectors share vertices and lines with their neighbours instead of overlapping the floor polygons,
 * and the replacement map is installed only after the derived loops validate. A wall opening stores
 * only its outline; `extrudeWallOpening` turns one into a tunnel that ends at the requested depth,
 * either against a parallel room wall or as a capped tunnel in unmapped space.
 */
import { containsPoint, sectorAt, sectorGeometry } from './sectors.js';
import { LIMITS } from './limits.js';
import { brushBounds } from './brushes.js';
import { MAX_WALL_OPENING_POINTS, MAX_WALL_OPENINGS, wallOpeningsError } from './wall-openings.js';

const EPS = 1e-6;
const fail = message => { throw new Error(`Geometry cut: ${message}`); };
const cross = (a, b) => a.x * b.y - a.y * b.x;
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const length = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const key = point => `${Math.round(point.x * 1e6)},${Math.round(point.y * 1e6)}`;
const finite = (value, label, min, max) => {
  if (!Number.isFinite(value) || value < min || value > max) fail(`${label} must be between ${min} and ${max}`);
};
const coordinate = point => {
  finite(point?.x, 'X', -65536, 65536); finite(point?.y, 'Y', -65536, 65536);
};
const id = prefix => `${prefix}_${globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
export const MAX_CUT_POINTS = 128;

export function closestEdgePoint(point, a, b) {
  const delta = sub(b, a), squared = delta.x * delta.x + delta.y * delta.y;
  const t = squared ? Math.max(0, Math.min(1, ((point.x - a.x) * delta.x + (point.y - a.y) * delta.y) / squared)) : 0;
  return { ...lerp(a, b, t), t };
}

/** Boundary segments with map-space floor heights, shared by 2D and 3D snapping. */
export function geometryEdges(project, { ceilings = false } = {}) {
  const vertices = new Map(project.map.vertices.map(vertex => [vertex.id, vertex]));
  const sectors = new Map((project.map.sectors || []).map(sector => [sector.id, sector]));
  return project.map.walls.flatMap(wall => {
    const adjacent = [sectors.get(wall.right?.sectorId), sectors.get(wall.left?.sectorId)].filter(Boolean);
    if (!adjacent.length || wall.right?.sectorId === wall.left?.sectorId) return [];
    const heights = new Set(adjacent.flatMap(sector => [sector.floorHeight,
      ...(ceilings ? [sector.ceilingHeight] : []),
      ...(sector.threeDFloors || []).filter(floor => floor.solid).map(floor => floor.top)]));
    const a = vertices.get(wall.a), b = vertices.get(wall.b);
    return [...heights].map(z => {
      const floorOwner = adjacent.find(sector => sector.floorHeight === z ||
        (sector.threeDFloors || []).some(floor => floor.solid && floor.top === z));
      const owner = floorOwner || adjacent.find(sector => sector.ceilingHeight === z);
      return { wallId: wall.id, a: { ...a, z }, b: { ...b, z }, sectorId: owner.id,
        surface: floorOwner ? 'floor' : 'ceiling' };
    });
  });
}

/** Edge projection happens before grid snapping, so diagonal walls remain exactly welded. */
export function snapGeometryPoint(project, point, { tolerance = 8, grid = 16, edges = geometryEdges(project), sectors } = {}) {
  let vertex = null, edge = null;
  for (const candidate of edges) {
    for (const endpoint of [candidate.a, candidate.b]) {
      const distance = length(point, endpoint);
      if (distance <= tolerance && (!vertex || distance < vertex.distance - EPS ||
        Math.abs(distance - vertex.distance) < EPS && endpoint.z > vertex.z))
        vertex = { x: endpoint.x, y: endpoint.y, z: endpoint.z, distance, kind: 'vertex',
          wallId: candidate.wallId, vertexId: endpoint.id, sectorId: candidate.sectorId };
    }
    const closest = closestEdgePoint(point, candidate.a, candidate.b), distance = length(point, closest);
    if (distance <= tolerance && (!edge || distance < edge.distance - EPS ||
      Math.abs(distance - edge.distance) < EPS && candidate.a.z > edge.z))
      edge = { x: closest.x, y: closest.y, z: candidate.a.z, distance, kind: 'edge',
        wallId: candidate.wallId, sectorId: candidate.sectorId };
  }
  if (vertex || edge) return vertex || edge;
  const x = Math.round(point.x / grid) * grid, y = Math.round(point.y / grid) * grid;
  return { x, y, z: sectorAt(sectors || sectorGeometry(project), x, y)?.floorHeight ?? point.z ?? 0, kind: 'grid' };
}

export function geometrySurfaceEdges(sector, surface = 'floor') {
  const z = surface === 'ceiling' ? sector.ceilingHeight : sector.floorHeight;
  return sector.rings.flatMap(ring => ring.map((point, index) => ({ a: { ...point, z },
    b: { ...ring[(index + 1) % ring.length], z }, sectorId: sector.id, surface })));
}

/** Freeform authoring stays on one actual sector plane, including exact hole boundaries. */
export function snapGeometrySurface(sectors, point, { sectorId, surface = 'floor', tolerance = 8, grid = 16 } = {}) {
  let sector = sectorId ? sectors.find(item => item.id === sectorId) : sectorAt(sectors, point.x, point.y);
  if (!sector && !sectorId) {
    let nearest = tolerance + EPS;
    for (const candidate of sectors) {
      const bounds = candidate.bounds;
      if (candidate.wallsOnly || point.x < bounds.minX - tolerance || point.x > bounds.maxX + tolerance ||
        point.y < bounds.minY - tolerance || point.y > bounds.maxY + tolerance) continue;
      for (const edge of geometrySurfaceEdges(candidate, surface)) {
        const distance = length(point, closestEdgePoint(point, edge.a, edge.b));
        if (distance < nearest) { nearest = distance; sector = candidate; }
      }
    }
  }
  if (!sector || sector.wallsOnly) return null;
  const edges = geometrySurfaceEdges(sector, surface);
  const snapped = snapGeometryPoint(null, point, { edges, sectors, tolerance, grid });
  if (snapped.kind === 'grid' && !containsPoint(sector.rings, snapped.x, snapped.y)) return null;
  return { ...snapped, sectorId: sector.id, surface, z: edges[0]?.a.z };
}

/** First two clicks set the width; the third sets perpendicular depth on either side. */
export function geometryBrush({ a, b, end, steps = 8 }) {
  coordinate(a); coordinate(b); coordinate(end);
  finite(steps, 'step count', 1, 64);
  if (!Number.isInteger(steps)) fail('step count must be an integer');
  const width = length(a, b);
  if (width < 1) fail('the starting edge must be at least one map unit wide');
  const normal = { x: -(b.y - a.y) / width, y: (b.x - a.x) / width };
  const depth = (end.x - a.x) * normal.x + (end.y - a.y) * normal.y;
  if (Math.abs(depth) < 1) fail('choose an end point away from the starting edge');
  const at = (point, t) => ({ x: point.x + normal.x * depth * t, y: point.y + normal.y * depth * t });
  const rings = Array.from({ length: steps }, (_, index) =>
    [at(a, index / steps), at(b, index / steps), at(b, (index + 1) / steps), at(a, (index + 1) / steps)]);
  for (const ring of rings) ring.forEach(coordinate);
  return { width, depth: Math.abs(depth), rings, outline: [a, b, at(b, 1), at(a, 1)] };
}

/** Parameters where segments meet, including collinear overlaps and T junctions. */
function intersections(a, b, c, d) {
  const r = sub(b, a), s = sub(d, c), q = sub(c, a), denominator = cross(r, s);
  const rr = r.x * r.x + r.y * r.y, ss = s.x * s.x + s.y * s.y;
  if (Math.abs(denominator) > EPS) {
    const t = cross(q, s) / denominator, u = cross(q, r) / denominator;
    return t >= -EPS && t <= 1 + EPS && u >= -EPS && u <= 1 + EPS
      ? [[Math.max(0, Math.min(1, t)), Math.max(0, Math.min(1, u))]] : [];
  }
  if (Math.abs(cross(q, r)) > EPS * Math.sqrt(rr)) return [];
  const output = [];
  for (const [point, t] of [[a, 0], [b, 1]]) {
    const u = ((point.x - c.x) * s.x + (point.y - c.y) * s.y) / ss;
    if (u >= -EPS && u <= 1 + EPS) output.push([t, Math.max(0, Math.min(1, u))]);
  }
  for (const [point, u] of [[c, 0], [d, 1]]) {
    const t = ((point.x - a.x) * r.x + (point.y - a.y) * r.y) / rr;
    if (t >= -EPS && t <= 1 + EPS) output.push([Math.max(0, Math.min(1, t)), u]);
  }
  return output;
}

function pieces(segment) {
  const values = [...new Set(segment.cuts.map(value => Math.round(value * 1e10) / 1e10))].sort((a, b) => a - b);
  return values.slice(0, -1).flatMap((t, index) => {
    const a = lerp(segment.a, segment.b, t), b = lerp(segment.a, segment.b, values[index + 1]);
    return length(a, b) < EPS ? [] : [{ a, b, t, end: values[index + 1] }];
  });
}

function validateChord(sectors, a, b) {
  coordinate(a); coordinate(b);
  if (length(a, b) < 1) fail('cut endpoints must be at least one map unit apart');
  const mid = lerp(a, b, .5), sector = sectorAt(sectors, mid.x, mid.y);
  if (!sector || sector.wallsOnly) fail('cut through an existing sector floor, from one boundary edge to another');
  const r = sub(b, a), rr = r.x * r.x + r.y * r.y, crossings = [];
  let anchoredA = false, anchoredB = false;
  for (const ring of sector.rings) for (let index = 0; index < ring.length; index++) {
    const c = ring[index], d = ring[(index + 1) % ring.length], s = sub(d, c), denominator = cross(r, s);
    const projectionA = closestEdgePoint(a, c, d), projectionB = closestEdgePoint(b, c, d);
    anchoredA ||= length(a, projectionA) < EPS; anchoredB ||= length(b, projectionB) < EPS;
    if (Math.abs(denominator) < EPS) {
      if (Math.abs(cross(sub(c, a), r)) < EPS) fail('the cut must cross the sector interior, not follow its boundary');
      continue;
    }
    const t = cross(sub(c, a), s) / denominator, u = cross(sub(c, a), r) / denominator;
    if (u >= -EPS && u <= 1 + EPS && !crossings.some(value => Math.abs(value - t) < EPS / Math.sqrt(rr))) crossings.push(t);
  }
  if (!anchoredA || !anchoredB) fail('both cut endpoints must snap to sector edges or vertices');
  if (crossings.length !== 2 || crossings.some(t => t < -EPS || t > 1 + EPS))
    fail('choose a straight boundary-to-boundary cut without crossing a hole or another part of this sector');
  return sector;
}

function outlineSegments(points, closed) {
  return points.slice(0, closed ? points.length : -1).map((a, index) =>
    ({ a, b: points[(index + 1) % points.length] }));
}
const area = ring => ring.reduce((sum, point, index) => sum + cross(point, ring[(index + 1) % ring.length]), 0) / 2;

function shapePartition(sectors, { points, sectorId, closed = true }) {
  if (typeof closed !== 'boolean') fail('closed must be true or false');
  if (!Array.isArray(points) || points.length < (closed ? 3 : 2) || points.length > MAX_CUT_POINTS)
    fail(`a ${closed ? 'closed outline' : 'boundary cut'} needs ${closed ? 3 : 2} to ${MAX_CUT_POINTS} points`);
  points.forEach(coordinate);
  const target = sectors.find(sector => sector.id === sectorId);
  if (!target || target.wallsOnly || !target.rings.length) fail('choose an existing sector surface to cut');
  const segments = outlineSegments(points, closed);
  for (const [index, segment] of segments.entries()) {
    if (length(segment.a, segment.b) < 1) fail('outline points must be at least one map unit apart');
    for (let other = index + 1; other < segments.length; other++) {
      const next = segments[other], adjacent = other === index + 1 || closed && index === 0 && other === segments.length - 1;
      const hits = intersections(segment.a, segment.b, next.a, next.b);
      if (hits.length && (!adjacent || hits.some(([t, u]) =>
        !((t < EPS || t > 1 - EPS) && (u < EPS || u > 1 - EPS)))))
        fail('the outline must not cross, overlap or touch itself');
    }
  }
  if (closed && Math.abs(area(points)) < .01) fail('the outline must enclose a non-zero area');
  const boundaries = target.rings.flatMap(ring => outlineSegments(ring, true));
  const onBoundary = point => boundaries.some(edge => length(point, closestEdgePoint(point, edge.a, edge.b)) < EPS);
  for (const [index, segment] of segments.entries()) {
    const split = { ...segment, cuts: [0, 1] };
    for (const boundary of boundaries) for (const [t] of intersections(segment.a, segment.b, boundary.a, boundary.b)) {
      split.cuts.push(t);
      if (!closed && !(index === 0 && t < EPS || index === segments.length - 1 && t > 1 - EPS))
        fail('keep a boundary cut inside its surface; only its first and last points may touch the boundary');
    }
    for (const part of pieces(split)) {
      const mid = lerp(part.a, part.b, .5);
      if (!containsPoint(target.rings, mid.x, mid.y) && !(closed && onBoundary(mid)))
        fail('keep the outline on its starting sector surface; it cannot cross a hole or another sector');
    }
  }
  if (closed) return { target, ring: points, segments };
  const anchor = (ring, point) => {
    for (let index = 0; index < ring.length; index++) {
      const closest = closestEdgePoint(point, ring[index], ring[(index + 1) % ring.length]);
      if (length(point, closest) < EPS) return (index + closest.t) % ring.length;
    }
    return null;
  };
  for (const boundary of target.rings) {
    const start = anchor(boundary, points[0]), end = anchor(boundary, points.at(-1));
    if (start === null || end === null) continue;
    const arc = (ring, from, to) => {
      const stop = to > from ? to : to + ring.length, vertices = [];
      for (let index = Math.floor(from + EPS) + 1; index < stop - EPS; index++) vertices.push(ring[index % ring.length]);
      return vertices;
    };
    const forward = [...points, ...arc(boundary, end, start)];
    const backward = [...points, ...arc(boundary, start, end).reverse()];
    const ring = Math.abs(area(forward)) <= Math.abs(area(backward)) ? forward : backward;
    if (Math.abs(area(ring)) < .01) fail('the boundary cut must separate a non-zero area');
    return { target, ring, segments };
  }
  fail('an open outline must start and finish on the same boundary loop; close the outline to cut an interior shape');
}

function shiftedSide(side, sectorId, offset) {
  const copy = structuredClone(side); copy.sectorId = sectorId; copy.offsetX += offset;
  for (const slot of Object.values(copy.slots || {})) slot.offsetX += offset;
  return copy;
}

/**
 * The holes on one piece of a split wall, in the piece's own `t`.
 *
 * A hole wholly inside the piece survives at its new position; a hole that a cut would pass
 * through is refused, because splitting an arbitrary aperture into two exact polygons is not
 * implemented yet and silently keeping the old `t` would move it.
 */
function openingsForPiece(openings, from, to, wallId) {
  if (!Array.isArray(openings) || !openings.length) return null;
  const kept = [];
  for (const opening of openings) {
    const points = Array.isArray(opening.points) ? opening.points : [];
    const values = points.map(point => Number(point?.t)).filter(Number.isFinite);
    if (values.length !== points.length || !values.length)
      fail(`an opening on wall ${wallId} has invalid points`);
    const low = Math.min(...values), high = Math.max(...values);
    if (low >= from - EPS && high <= to + EPS) {
      kept.push({ ...opening, points: points.map(point => ({ ...point, t: (point.t - from) / (to - from) })) });
    } else if (high > from + EPS && low < to - EPS) {
      fail(`the cut crosses an existing opening on wall ${wallId}; move the cut or the opening first`);
    }
  }
  return kept.length ? kept : null;
}

/**
 * Overlay a surface outline or brush partition onto existing sidedefs. Splitting every intersection first
 * lets adjacent sectors share the same vertices and linedefs, without overlapping floor polygons.
 * The replacement map is installed only after all derived loops validate.
 */
export function cutLevelGeometry(project, options) {
  const { mode = 'cut', a, b, end, steps = 8, startHeight, endHeight, clearance = 64 } = options;
  if (!['cut', 'shape', 'stairs', 'tunnel'].includes(mode)) fail('choose cut, shape, stairs or tunnel');
  const sectors = sectorGeometry(project);
  const sourceById = new Map(project.map.sectors.map(sector => [sector.id, sector]));
  const vertices = new Map(project.map.vertices.map(vertex => [vertex.id, vertex]));
  let rings = [], target, brush, shape, from, to;
  if (mode === 'cut') target = validateChord(sectors, a, b);
  else if (mode === 'shape') {
    shape = shapePartition(sectors, options); target = shape.target; rings = [shape.ring];
  }
  else {
    brush = geometryBrush({ a, b, end, steps: mode === 'stairs' ? steps : 1 }); rings = brush.rings;
    from = startHeight ?? a.z ?? sectorAt(sectors, a.x, a.y)?.floorHeight ?? 0;
    to = endHeight ?? end.z ?? sectorAt(sectors, end.x, end.y)?.floorHeight ?? 0;
    finite(from, 'starting floor', -32768, 32767); finite(to, 'ending floor', -32768, 32767);
    if (mode === 'stairs' && Math.abs(from - to) < .01) fail('stairs need different start and end floor heights');
    finite(clearance, 'tunnel clearance', 8, 4096);
  }
  const cutters = [], cutterKeys = new Set();
  const addCutter = (a, b) => {
    const edgeKey = [key(a), key(b)].sort().join('/');
    if (cutterKeys.has(edgeKey)) return;
    cutterKeys.add(edgeKey); cutters.push({ a, b, cuts: [0, 1] });
  };
  if (mode === 'cut') addCutter(a, b);
  else if (mode === 'shape') for (const segment of shape.segments) addCutter(segment.a, segment.b);
  else for (const ring of rings) ring.forEach((point, index) => addCutter(point, ring[(index + 1) % ring.length]));
  const wallSegments = project.map.walls.map(wall => ({ wall, a: vertices.get(wall.a), b: vertices.get(wall.b), cuts: [0, 1] }));
  for (const segment of wallSegments) for (const cutter of cutters) {
    if (Math.max(segment.a.x, segment.b.x) < Math.min(cutter.a.x, cutter.b.x) - EPS ||
      Math.min(segment.a.x, segment.b.x) > Math.max(cutter.a.x, cutter.b.x) + EPS ||
      Math.max(segment.a.y, segment.b.y) < Math.min(cutter.a.y, cutter.b.y) - EPS ||
      Math.min(segment.a.y, segment.b.y) > Math.max(cutter.a.y, cutter.b.y) + EPS) continue;
    for (const [t, u] of intersections(segment.a, segment.b, cutter.a, cutter.b)) {
      segment.cuts.push(t); cutter.cuts.push(u);
    }
  }
  const region = (sourceId, point) => {
    if (mode === 'cut') return sourceId === target.id && cross(sub(b, a), sub(point, a)) > 0 ? 0 : -1;
    if (mode === 'shape' && sourceId !== target.id) return -1;
    return rings.findIndex(ring => containsPoint([ring], point.x, point.y));
  };
  const children = new Map(), newSectors = [], affected = new Set();
  function label(sourceId, point) {
    if (!sourceId) return null;
    const index = region(sourceId, point);
    if (index < 0) return sourceId;
    const source = sourceById.get(sourceId);
    if (!source || source.wallsOnly) fail('walls-only control sectors cannot be cut');
    const childKey = JSON.stringify([sourceId, index]);
    if (children.has(childKey)) return children.get(childKey).id;
    const sector = structuredClone(source); sector.id = id('sector'); sector.name = `${mode} ${index + 1}`;
    if (mode === 'stairs') {
      sector.floorHeight = from + (to - from) * (index + 1) / rings.length;
      if (sector.floorHeight >= sector.ceilingHeight) fail('stairs would meet the ceiling; lower their height or raise the ceiling first');
      if ((source.threeDFloors || []).some(floor => floor.solid &&
        floor.bottom < Math.max(from, to) + 56 && floor.top > Math.min(from, to)))
        fail('stairs intersect a solid 3D floor; choose a clear footprint');
    }
    if (mode === 'tunnel') {
      const floor = endHeight ?? to, roof = floor + clearance;
      finite(roof, 'tunnel ceiling', -32768, 32767);
      if ((source.threeDFloors || []).some(entry => entry.solid && entry.bottom < roof - EPS && entry.top > floor + EPS))
        fail('the tunnel intersects an existing solid 3D floor; lower its clearance or move its footprint');
      if (source.floorHeight > floor + EPS && source.floorHeight < roof + .1)
        fail(`tunnel clearance intersects the top of sector ${sourceId}; lower the floor or reduce clearance`);
      sector.floorHeight = floor;
      if (source.floorHeight >= roof + .1) {
        sector.ceilingHeight = Math.max(source.ceilingHeight, source.floorHeight);
        (sector.threeDFloors ||= []).push({ type: 1, solid: true, thin: false, bottom: roof, top: source.floorHeight,
          bottomFlat: source.floorAsset || null, topFlat: source.floorAsset || null, side: null,
          light: source.light, alpha: 255 });
        sector.threeDFloors.sort((a, b) => a.top - b.top);
      } else sector.ceilingHeight = Math.max(source.ceilingHeight, roof);
    }
    children.set(childKey, sector); newSectors.push(sector); affected.add(sourceId);
    return sector.id;
  }
  const outputVertices = [...project.map.vertices], vertexIds = new Map(outputVertices.map(vertex => [key(vertex), vertex.id]));
  const vertexId = point => {
    const coordinateKey = key(point);
    if (!vertexIds.has(coordinateKey)) {
      const vertex = { id: id('v'), x: Math.round(point.x * 1e6) / 1e6, y: Math.round(point.y * 1e6) / 1e6 };
      vertexIds.set(coordinateKey, vertex.id); outputVertices.push(vertex);
    }
    return vertexIds.get(coordinateKey);
  };
  const outputWalls = [], wallKeys = new Set(), changedWalls = [];
  const probes = (a, b) => {
    const mid = lerp(a, b, .5), amount = Math.min(.0001, length(a, b) / 100) / length(a, b);
    return [1, -1].map(sign => ({ x: mid.x - (b.y - a.y) * amount * sign, y: mid.y + (b.x - a.x) * amount * sign }));
  };
  for (const segment of wallSegments) {
    const parts = pieces(segment), originalLength = length(segment.a, segment.b);
    for (const [index, part] of parts.entries()) {
      const [rightPoint, leftPoint] = probes(part.a, part.b), original = segment.wall;
      const rightId = label(original.right?.sectorId, rightPoint), leftId = label(original.left?.sectorId, leftPoint);
      const changed = parts.length > 1 || rightId !== (original.right?.sectorId || null) || leftId !== (original.left?.sectorId || null);
      const wall = changed ? structuredClone(original) : original;
      if (changed) {
        wall.id = index === 0 ? original.id : id('w'); wall.a = vertexId(part.a); wall.b = vertexId(part.b);
        if (rightId) wall.right = shiftedSide(original.right, rightId, part.t * originalLength);
        if (leftId) wall.left = shiftedSide(original.left, leftId, (1 - part.end) * originalLength);
        const kept = openingsForPiece(original.openings, part.t, part.end, original.id);
        if (kept) wall.openings = kept; else delete wall.openings;
        changedWalls.push(wall);
      }
      outputWalls.push(wall); wallKeys.add([key(part.a), key(part.b)].sort().join('/'));
    }
  }
  for (const cutter of cutters) for (const part of pieces(cutter)) {
    const edgeKey = [key(part.a), key(part.b)].sort().join('/');
    if (wallKeys.has(edgeKey)) continue;
    const [rightPoint, leftPoint] = probes(part.a, part.b);
    const rightSource = sectorAt(sectors, rightPoint.x, rightPoint.y), leftSource = sectorAt(sectors, leftPoint.x, leftPoint.y);
    const rightId = label(rightSource?.id, rightPoint), leftId = label(leftSource?.id, leftPoint);
    if (rightId === leftId) continue;
    if (!rightId || !leftId) fail('the brush extends into unmapped space; keep its footprint inside existing sector boundaries');
    const sourceId = rightSource.id;
    const template = project.map.walls.find(wall => wall.right?.sectorId === sourceId || wall.left?.sectorId === sourceId);
    const templateSide = template?.right?.sectorId === sourceId ? template.right : template?.left;
    const material = templateSide?.lower || templateSide?.middle || template?.assetId;
    const side = sectorId => ({ sectorId, offsetX: 0, offsetY: 0, ...(material ? { lower: material, upper: material } : {}) });
    const wall = { id: id('w'), a: vertexId(part.a), b: vertexId(part.b), color: template?.color || '#597b9a',
      height: template?.height || 128, solid: false, flags: 4, right: side(rightId), left: side(leftId) };
    outputWalls.push(wall); changedWalls.push(wall); wallKeys.add(edgeKey);
  }
  if (!newSectors.length) fail('the cut did not create any new sector region');
  const boundaryIds = new Set(outputWalls.filter(wall => wall.right?.sectorId !== wall.left?.sectorId)
    .flatMap(wall => [wall.right?.sectorId, wall.left?.sectorId]).filter(Boolean));
  if (mode === 'shape' && !boundaryIds.has(target.id)) fail('the outline must separate part of the surface, not replace the entire sector');
  const remap = new Map();
  for (const sourceId of affected) if (!boundaryIds.has(sourceId)) {
    const child = Array.from({ length: mode === 'cut' ? 1 : rings.length }, (_, index) =>
      children.get(JSON.stringify([sourceId, index]))).find(Boolean);
    remap.set(child.id, sourceId); child.id = sourceId;
  }
  for (const wall of changedWalls) for (const side of [wall.right, wall.left])
    if (remap.has(side?.sectorId)) side.sectorId = remap.get(side.sectorId);
  const cutIds = new Set(newSectors.map(sector => sector.id));
  if (['stairs', 'tunnel'].includes(mode)) for (const wall of changedWalls) if (wall.right && wall.left &&
    (cutIds.has(wall.right.sectorId) || cutIds.has(wall.left.sectorId))) {
    wall.solid = false;
    if (wall.flags !== undefined) wall.flags = (wall.flags & ~3) | 4;
    // A portal keeps upper/lower materials, but a former solid middle must not cover the opening.
    for (const side of [wall.right, wall.left]) {
      if (side.middle && !side.lower) side.lower = side.middle;
      if (side.middle && !side.upper) side.upper = side.middle;
      delete side.middle;
    }
  }
  const map = { ...project.map, vertices: outputVertices, walls: outputWalls,
    sectors: [...project.map.sectors.filter(sector => !affected.has(sector.id) || boundaryIds.has(sector.id)), ...newSectors] };
  if (map.vertices.length > LIMITS.vertices || map.walls.length > LIMITS.walls || map.sectors.length > LIMITS.sectors)
    fail('the cut exceeds the project geometry budget');
  const geometry = sectorGeometry({ map });
  for (const sector of geometry) if (cutIds.has(sector.id) && !sector.rings.length)
    fail('the brush made an empty region; move its edges away from touching boundaries');
  if (mode === 'tunnel') {
    map.entities = project.map.entities.map(entity => {
      if (entity.z !== undefined) return entity;
      const before = sectorAt(sectors, entity.x, entity.y), after = sectorAt(geometry, entity.x, entity.y);
      if (!before || !cutIds.has(after?.id) || !(after.threeDFloors || []).some(floor =>
        floor.solid && Math.abs(floor.top - before.floorHeight) < EPS && floor.bottom > after.floorHeight)) return entity;
      return { ...entity, z: before.floorHeight + (entity.elevation || 0) };
    });
  }
  project.map = map;
  return { mode, sectorIds: newSectors.map(sector => sector.id), wallIds: changedWalls.map(wall => wall.id),
    ...(brush ? { width: brush.width, depth: brush.depth } : {}) };
}

// ---------------------------------------------------------------------------
// Doom wall openings and shaped tunnels
//
// A wall opening is `{ id, points: [{ t, z }] }`: `t` is the fractional position from the
// line's `a` vertex to its `b` vertex and `z` is a map height, exactly the contract
// `wall-openings.js` renders, collides, traces and bakes. The aperture is authored and
// validated here; the tunnel an aperture extrudes into is ordinary sector topology, so
// imported maps, rendering, collision and the game all read it without special cases.
// ---------------------------------------------------------------------------

/** Every point of an opening in the canonical shape, before the polygon is checked. */
function openingPoints(points) {
  if (!Array.isArray(points) || points.length < 3 || points.length > MAX_WALL_OPENING_POINTS)
    fail(`a wall opening needs 3 to ${MAX_WALL_OPENING_POINTS} points`);
  return points.map((point, index) => {
    if (!Number.isFinite(point?.t) || !Number.isFinite(point?.z))
      fail(`wall opening point ${index + 1} needs a finite t and z`);
    return { t: point.t, z: point.z };
  });
}

/**
 * The same polygon compares equal however it was rotated or wound, but two different polygons
 * that happen to share a vertex set do not: the cyclic order is what makes the shape. The
 * canonical form is the lexicographically first rotation of the order and of its reverse.
 */
const openingSignature = points => {
  if (!Array.isArray(points) || !points.length) return '';
  const rounded = points.map(point => [Math.round(Number(point?.t) * 1e6), Math.round(Number(point?.z) * 1e6)]);
  if (rounded.some(values => !values.every(Number.isFinite))) return '';
  const canonical = list => {
    let best = null;
    for (let start = 0; start < list.length; start++) {
      const key = [...list.slice(start), ...list.slice(0, start)].map(([t, z]) => `${t}:${z}`).join(',');
      if (best === null || key < best) best = key;
    }
    return best;
  };
  const forward = canonical(rounded), backward = canonical([...rounded].reverse());
  return forward < backward ? forward : backward;
};

/** Wall-local frame: `u` runs a→b, `normal` is the left normal the editor reports as positive depth. */
function wallFrame(project, wallId) {
  const map = project?.map;
  if (!map || !Array.isArray(map.walls) || !Array.isArray(map.vertices))
    fail('the project has no wall geometry');
  const wall = map.walls.find(candidate => candidate?.id === wallId);
  if (!wall) fail(`there is no wall with id ${wallId ?? '(missing)'}`);
  const vertices = new Map(map.vertices.map(vertex => [vertex.id, vertex]));
  const a = vertices.get(wall.a), b = vertices.get(wall.b);
  if (!a || !b) fail(`wall ${wall.id} references a missing vertex`);
  const wallLength = Math.hypot(b.x - a.x, b.y - a.y);
  if (wallLength < 1) fail(`wall ${wall.id} is shorter than one map unit`);
  const sectors = new Map((map.sectors || []).map(sector => [sector.id, sector]));
  const front = wall.right ? sectors.get(wall.right.sectorId) : null;
  const back = wall.left ? sectors.get(wall.left.sectorId) : null;
  const adjacent = [front, back].filter(Boolean);
  // The span an aperture may occupy is the one project validation uses: the sector span for a
  // one-sided line and the union of both spans for a portal.
  const bottom = adjacent.length ? Math.min(...adjacent.map(sector => sector.floorHeight)) : 0;
  const top = adjacent.length ? Math.max(...adjacent.map(sector => sector.ceilingHeight)) : Number(wall.height);
  return { wall, a, b, length: wallLength, vertices, sectors, front, back, adjacent, bottom, top,
    u: { x: (b.x - a.x) / wallLength, y: (b.y - a.y) / wallLength },
    normal: { x: -(b.y - a.y) / wallLength, y: (b.x - a.x) / wallLength } };
}

/** The map point at fractional position `t` along the wall, `distance` along its left normal. */
function wallPoint(frame, t, distance) {
  return { x: frame.a.x + frame.u.x * t * frame.length + frame.normal.x * distance,
    y: frame.a.y + frame.u.y * t * frame.length + frame.normal.y * distance };
}

/** A map point in the wall's own `t`/`s` coordinates. */
function wallCoordinate(frame, point) {
  return { t: ((point.x - frame.a.x) * frame.u.x + (point.y - frame.a.y) * frame.u.y) / frame.length,
    s: (point.x - frame.a.x) * frame.normal.x + (point.y - frame.a.y) * frame.normal.y };
}

/**
 * Whether `{ wallId, points }` is a valid opening on its wall, without changing the project.
 *
 * The same checks project validation applies run here first: the polygon is simple, inside the
 * wall and its sector span, and does not touch or cross another opening on that line. Passing
 * an opening that is already stored is valid, so the editor can validate a selected shape.
 */
export function validateWallOpening(project, { wallId, points } = {}) {
  const frame = wallFrame(project, wallId);
  const shape = openingPoints(points);
  const prior = Array.isArray(frame.wall.openings) ? frame.wall.openings : [];
  if (prior.length >= MAX_WALL_OPENINGS) fail(`a wall can carry at most ${MAX_WALL_OPENINGS} openings`);
  const signature = openingSignature(shape);
  const existing = prior.find(opening => openingSignature(opening?.points) === signature);
  const problem = wallOpeningsError({ ...frame.wall,
    openings: existing ? prior : [...prior, { id: id('opening'), points: shape }] },
  { length: frame.length, bottom: frame.bottom, top: frame.top });
  if (problem) fail(problem);
  return { wallId: frame.wall.id, points: shape.map(point => ({ ...point })), length: frame.length,
    bottom: frame.bottom, top: frame.top, ...(existing ? { openingId: existing.id } : {}) };
}

/**
 * Delete a drawn shape out of its wall: store the aperture atomically and report its ids.
 *
 * The polygon is validated against every other hole first, so a rejected shape leaves the wall
 * untouched instead of half-written.
 */
export function createWallOpening(project, { wallId, points } = {}) {
  const validated = validateWallOpening(project, { wallId, points });
  const frame = wallFrame(project, wallId);
  const prior = Array.isArray(frame.wall.openings) ? frame.wall.openings : [];
  const signature = openingSignature(validated.points);
  if (prior.some(opening => openingSignature(opening?.points) === signature))
    fail('this wall already carries that opening');
  const opening = { id: id('opening'), points: validated.points.map(point => ({ ...point })) };
  frame.wall.openings = [...prior, opening];
  return { wallId: frame.wall.id, openingId: opening.id,
    opening: { id: opening.id, points: opening.points.map(point => ({ ...point })) } };
}

/**
 * Split a rectilinear aperture into the vertical strips a sector can hold exactly.
 *
 * Returns null when the shape is not a candidate for the all-sector corridor — a sloped edge,
 * a strip with more than one vertical span, or a section a sector would make ambiguous. The
 * caller then sweeps a surface-mesh tube instead. `t` is fractional and `z` is a map height,
 * so a strip's width is converted to map units first.
 */
function rectilinearStrips(points, wallLength) {
  for (let index = 0; index < points.length; index++) {
    const a = points[index], b = points[(index + 1) % points.length];
    if (Math.abs(a.t - b.t) > EPS && Math.abs(a.z - b.z) > EPS) return null;
  }
  const values = [...new Set(points.map(point => Math.round(point.t * 1e9) / 1e9))].sort((a, b) => a - b);
  const strips = [];
  for (let index = 0; index + 1 < values.length; index++) {
    const from = values[index], to = values[index + 1], middle = (from + to) / 2;
    if ((to - from) * wallLength < 1) return null;
    const crossings = [];
    for (let edge = 0; edge < points.length; edge++) {
      const a = points[edge], b = points[(edge + 1) % points.length];
      if (Math.abs(a.t - b.t) <= EPS) continue;
      if (middle <= Math.min(a.t, b.t) + EPS || middle >= Math.max(a.t, b.t) - EPS) continue;
      crossings.push(a.z + (b.z - a.z) * (middle - a.t) / (b.t - a.t));
    }
    crossings.sort((a, b) => a - b);
    if (crossings.length !== 2) return null;
    if (crossings[1] - crossings[0] < .01) return null;
    const last = strips.at(-1);
    if (last && Math.abs(last.bottom - crossings[0]) <= 1e-6 && Math.abs(last.top - crossings[1]) <= 1e-6)
      last.to = to;
    else strips.push({ from, to, bottom: crossings[0], top: crossings[1] });
  }
  return strips.length ? strips : null;
}

/**
 * A fresh tunnel sector: the starting sector's static look, never its gameplay or mover state.
 *
 * A tag, door, elevator, damage field, gravity zone, secret special, 3D floors or the
 * `moverOrigins` a running door writes belong to the room that carried them; copying them into
 * a tunnel made a door open a corridor nobody authored, or tagged the tunnel for a lift.
 */
function tunnelSector(source, { id: sectorId, name, floorHeight, ceilingHeight }) {
  const sector = { id: sectorId, name, floorHeight, ceilingHeight, light: source.light ?? 208, sky: false };
  for (const field of ['floorAsset', 'ceilingAsset', 'textureScale', 'worldLayerId'])
    if (source[field] !== undefined) sector[field] = structuredClone(source[field]);
  return sector;
}

/** Which side of the plan line `a`→`b` the sector owning `inside` sits on. */
function planSide(a, b, inside) {
  return (b.x - a.x) * (inside.y - a.y) - (b.y - a.y) * (inside.x - a.x) > 0 ? 'right' : 'left';
}

/** Whether a wall segment passes through the open interior of the tunnel's plan region. */
function crossesTunnelPlan(region, c, d) {
  const { frame, t0, t1, far } = region;
  const lowS = Math.min(0, far), highS = Math.max(0, far), margin = 1e-6;
  const from = wallCoordinate(frame, c), to = wallCoordinate(frame, d);
  let enter = 0, exit = 1;
  for (const [low, high, start, end] of [[t0, t1, from.t, to.t], [lowS, highS, from.s, to.s]]) {
    const delta = end - start;
    if (Math.abs(delta) < 1e-12) {
      if (start < low + margin || start > high - margin) return false;
      continue;
    }
    let a = (low - start) / delta, b = (high - start) / delta;
    if (a > b) [a, b] = [b, a];
    enter = Math.max(enter, a); exit = Math.min(exit, b);
    if (enter >= exit) return false;
  }
  const middle = (enter + exit) / 2;
  const t = from.t + (to.t - from.t) * middle, s = from.s + (to.s - from.s) * middle;
  return t > t0 + margin && t < t1 - margin && s > lowS + margin && s < highS - margin;
}

const tunnelWallLabel = wall => {
  const ids = [...new Set([wall.right?.sectorId, wall.left?.sectorId].filter(Boolean))];
  return ids.length ? `the boundary of sector ${ids[0]}` : 'a wall with no sector behind it';
};

/**
 * Extrude a wall opening into a real tunnel through unmapped space.
 *
 * `depth` is signed along the wall's left normal `(-(b.y-a.y), b.x-a.x)/length`, which is the
 * sign the editor's picking reports: the tunnel leaves the picked face, so a viewer on the
 * positive side passes a negative depth. Rectilinear openings use sector strips; other shapes
 * use a swept surface mesh inside a bounding sector. An extrusion ends at the requested depth,
 * either at a matching parallel room wall or at a solid cap in unmapped space.
 */
export function extrudeWallOpening(project, { wallId, points, depth } = {}) {
  const validated = validateWallOpening(project, { wallId, points });
  const frame = wallFrame(project, wallId);
  finite(depth, 'tunnel depth', -65536, 65536);
  if (Math.abs(depth) < 1) fail('tunnel depth must be at least one map unit');
  const shape = validated.points, strips = rectilinearStrips(shape, frame.length);
  return strips ? extrudeSectorTunnel(project, frame, shape, depth, strips)
    : extrudeSweptTunnel(project, frame, shape, depth);
}

/**
 * The sector a tunnel starts from, and the wall-local names of its two sides.
 *
 * Both extrusion paths share this because the direction rule and the "do not tunnel out of a
 * portal" rule are the same whichever corridor is built.
 */
function startSector(project, frame, sign, geometry, zMin, zMax) {
  const nearSideName = sign > 0 ? 'left' : 'right', sweepSideName = sign > 0 ? 'right' : 'left';
  const nearSector = frame.sectors.get(frame.wall[nearSideName]?.sectorId);
  if (!nearSector) fail('the tunnel must start from a sector on the near side of the wall');
  if (frame.wall[sweepSideName]?.sectorId && frame.sectors.has(frame.wall[sweepSideName].sectorId))
    fail('the depth side of the wall already contains a sector; a tunnel needs unmapped space behind the wall, not a portal');
  const nearGeometry = geometry.find(sector => sector.id === nearSector.id);
  if (!nearGeometry?.rings.length) fail('the sector the tunnel starts from has no closed floor');
  if (zMin < nearGeometry.floorHeight - EPS || zMax > nearGeometry.ceilingHeight + EPS)
    fail(`the opening must stay between the sector floor (${nearGeometry.floorHeight}) and ceiling (${nearGeometry.ceilingHeight}) to extrude it`);
  for (const floor of nearGeometry.threeDFloors || [])
    if (floor.solid && floor.bottom < zMax - EPS && floor.top > zMin + EPS)
      fail('a solid 3D floor in the starting sector blocks the tunnel mouth; lower the opening or move the platform');
  return { nearSideName, sweepSideName, nearSector };
}

/** Parallel walls on the sweep side that overlap the aperture's own `t` span. */
function farCandidates(project, frame, tMin, tMax, sign) {
  const candidates = [];
  for (const other of project.map.walls) {
    if (other.id === frame.wall.id) continue;
    const c = frame.vertices.get(other.a), d = frame.vertices.get(other.b);
    if (!c || !d) continue;
    const dx = d.x - c.x, dy = d.y - c.y, otherLength = Math.hypot(dx, dy);
    if (otherLength < 1 || Math.abs((dx * frame.normal.x + dy * frame.normal.y) / otherLength) > 1e-6) continue;
    const start = (c.x - frame.a.x) * frame.normal.x + (c.y - frame.a.y) * frame.normal.y;
    const end = (d.x - frame.a.x) * frame.normal.x + (d.y - frame.a.y) * frame.normal.y;
    if (Math.abs(start - end) > 1e-3) continue;
    const distance = (start + end) / 2;
    if (distance * sign <= EPS) continue;
    const from = Math.min(wallCoordinate(frame, c).t, wallCoordinate(frame, d).t);
    const to = Math.max(wallCoordinate(frame, c).t, wallCoordinate(frame, d).t);
    if (to <= tMin + EPS || from >= tMax - EPS) continue;
    candidates.push({ wall: other, distance, from, to });
  }
  return candidates;
}

/** The single sector directly behind a connected far boundary, checked to contain the aperture. */
function targetBehind(frame, geometry, nearSector, { tMin, tMax, far, sign, zMin, zMax }) {
  const ids = new Set();
  for (let index = 0; index < 9; index++) {
    const point = wallPoint(frame, tMin + (tMax - tMin) * (index + .5) / 9, far + sign);
    const sector = sectorAt(geometry, point.x, point.y);
    if (!sector) fail('the wall the tunnel reaches has no sector directly behind it');
    ids.add(sector.id);
  }
  if (ids.size > 1) fail('the wall behind the tunnel joins more than one sector; narrow the opening to one room');
  const targetId = [...ids][0];
  if (targetId === nearSector.id) fail('the tunnel would loop back into the sector it starts from');
  const target = geometry.find(sector => sector.id === targetId);
  if (!target?.rings.length) fail('the sector behind the tunnel has no closed floor');
  if (target.floorHeight > zMin + EPS || target.ceilingHeight < zMax - EPS)
    fail(`the sector behind spans ${target.floorHeight} to ${target.ceilingHeight}, which cannot contain the opening (${zMin} to ${zMax}) without clipping it`);
  for (const floor of target.threeDFloors || [])
    if (floor.solid && floor.bottom < zMax - EPS && floor.top > zMin + EPS)
      fail('a solid 3D floor in the sector behind blocks the far end of the tunnel');
  return targetId;
}

/**
 * The corridor must run through nothing: no sector may occupy it, no wall may cross it, no
 * wall may already lie on one of its own edges, and no solid brush may fill it.
 */
function assertCorridorClear(project, frame, geometry, { tMin, tMax, planFrom, planTo, far, skipIds = new Set(), zMin, zMax }) {
  for (let index = 0; index < 5; index++) {
    const t = tMin + (tMax - tMin) * (index + .5) / 5;
    for (const fraction of [.15, .5, .85, .98]) {
      const point = wallPoint(frame, t, far * fraction);
      const sector = sectorAt(geometry, point.x, point.y);
      if (sector) fail(`the tunnel would pass through sector ${sector.id}; it must cut through unmapped space`);
    }
  }
  const region = { frame, t0: planFrom, t1: planTo, far };
  const overlapsSpan = (values, low, high) => {
    const from = Math.min(low, high), to = Math.max(low, high);
    return Math.max(...values) > from + EPS && Math.min(...values) < to - EPS;
  };
  for (const other of project.map.walls) {
    if (other.id === frame.wall.id || skipIds.has(other.id)) continue;
    const c = frame.vertices.get(other.a), d = frame.vertices.get(other.b);
    if (!c || !d) continue;
    if (crossesTunnelPlan(region, c, d))
      fail(`the tunnel would cut through ${tunnelWallLabel(other)} before it reaches its end; move the opening or shorten the depth`);
    // A wall lying exactly on one of the corridor's own edges would become an overlapping copy
    // of a wall this cut creates, so it is refused as well.
    const from = wallCoordinate(frame, c), to = wallCoordinate(frame, d);
    const onSide = Math.abs(from.t - planFrom) <= 1e-6 && Math.abs(to.t - planFrom) <= 1e-6 ||
      Math.abs(from.t - planTo) <= 1e-6 && Math.abs(to.t - planTo) <= 1e-6;
    const onEnd = Math.abs(from.s) <= 1e-6 && Math.abs(to.s) <= 1e-6 ||
      Math.abs(from.s - far) <= 1e-6 && Math.abs(to.s - far) <= 1e-6;
    if (onSide && overlapsSpan([from.s, to.s], 0, far) || onEnd && overlapsSpan([from.t, to.t], planFrom, planTo))
      fail('a wall already lies along the edge of the tunnel; move the opening or shorten the depth');
  }
  if (!project.map.brushes?.length) return;
  const corners = [wallPoint(frame, planFrom, 0), wallPoint(frame, planTo, 0),
    wallPoint(frame, planFrom, far), wallPoint(frame, planTo, far)];
  const minX = Math.min(...corners.map(point => point.x)), maxX = Math.max(...corners.map(point => point.x));
  const minY = Math.min(...corners.map(point => point.y)), maxY = Math.max(...corners.map(point => point.y));
  for (const brush of project.map.brushes) {
    if (brush.passable || brush.kind === 'water') continue;
    const box = brushBounds(brush);
    if (box.x < maxX && box.x + box.width > minX && box.y < maxY && box.y + box.depth > minY &&
      box.z < zMax + 1 && box.z + box.height > zMin - 1)
      fail('a brush occupies the space the tunnel would cut');
  }
}

/** Fresh map vertices for the new walls, welded to the existing ones by coordinate. */
function vertexFactory(project) {
  const outputVertices = [...project.map.vertices], vertexIds = new Map();
  for (const vertex of outputVertices) {
    const vertexKey = key(vertex);
    if (!vertexIds.has(vertexKey)) vertexIds.set(vertexKey, vertex.id);
  }
  const vertexId = point => {
    const vertexKey = key(point);
    if (!vertexIds.has(vertexKey)) {
      const vertex = { id: id('v'), x: Math.round(point.x * 1e6) / 1e6, y: Math.round(point.y * 1e6) / 1e6 };
      vertexIds.set(vertexKey, vertex.id); outputVertices.push(vertex);
    }
    return vertexIds.get(vertexKey);
  };
  return { outputVertices, vertexId };
}

/**
 * One piece of a wall divided by a tunnel or a cut, with the mechanics both extrusion paths
 * share: the clone, the welded vertices, the shifted sidedef offsets and the remapped holes.
 */
function splitWallPiece(wall, { a, b, vertexId, shiftFrom, shiftTo, openings, openingFrom, openingTo, first }) {
  const piece = structuredClone(wall);
  if (!first) piece.id = id('w');
  piece.a = vertexId(a); piece.b = vertexId(b);
  if (piece.right) piece.right = shiftedSide(piece.right, piece.right.sectorId, shiftFrom);
  if (piece.left) piece.left = shiftedSide(piece.left, piece.left.sectorId, shiftTo);
  const kept = remapOpenings(openings, openingFrom, openingTo);
  if (kept.length) piece.openings = kept; else delete piece.openings;
  return piece;
}

/** Openings on a split wall piece, in the piece's own `t`. */
function remapOpenings(list, from, to) {
  return list.flatMap(opening => {
    const values = (opening.points || []).map(point => Number(point?.t)).filter(Number.isFinite);
    if (!values.length || Math.min(...values) < from - EPS || Math.max(...values) > to + EPS) return [];
    return [{ ...opening, points: opening.points.map(point => ({ ...point, t: (point.t - from) / (to - from) })) }];
  });
}

/**
 * Where a requested tunnel length ends.
 *
 * Exactly on a parallel sector boundary means a connection and a far mouth; in unmapped space
 * it means a blind tunnel closed by an end wall at the requested depth. A boundary nearer than
 * the request would be cut through, so that is refused rather than quietly shortening the
 * tunnel or punching into the room beyond.
 */
function tunnelEnd(candidates, reach) {
  if (!candidates.length) return { blind: true, far: null, at: null, walls: [] };
  const at = Math.min(...candidates.map(candidate => Math.abs(candidate.distance)));
  if (at < reach - 1e-3)
    fail(`the tunnel would reach a sector boundary ${at.toFixed(3)} units away before the requested depth; shorten the depth to connect there`);
  if (at > reach + 1e-3) return { blind: true, far: null, at, walls: [] };
  const walls = candidates.filter(candidate => Math.abs(Math.abs(candidate.distance) - at) <= 1e-3);
  return { blind: false, far: walls[0].distance, at, walls };
}

/** The all-sector corridor: exact for apertures a stack of vertical strips can hold. */
function extrudeSectorTunnel(project, frame, shape, depth, strips) {
  const sign = Math.sign(depth), reach = Math.abs(depth), t0 = strips[0].from, t1 = strips.at(-1).to;
  const geometry = sectorGeometry(project);
  const low = Math.min(...strips.map(strip => strip.bottom)), high = Math.max(...strips.map(strip => strip.top));
  const { nearSideName, sweepSideName, nearSector } =
    startSector(project, frame, sign, geometry, low, high);
  const candidates = farCandidates(project, frame, t0, t1, sign);
  const end = tunnelEnd(candidates, reach), blind = end.blind;
  const far = blind ? sign * reach : end.far, chosen = end.walls;
  const chosenIds = new Set(chosen.map(candidate => candidate.wall.id));
  let targetId = null;
  if (!blind) {
    const covered = chosen.map(candidate => [Math.max(candidate.from, t0), Math.min(candidate.to, t1)])
      .filter(([from, to]) => to - from > EPS).sort((a, b) => a[0] - b[0]);
    let reached = t0;
    for (const [from, to] of covered) { if (from > reached + 1e-4) break; reached = Math.max(reached, to); }
    if (reached < t1 - 1e-4)
      fail('the wall behind the opening does not span its whole width; move or narrow the opening');

    targetId = targetBehind(frame, geometry, nearSector,
      { tMin: t0, tMax: t1, far, sign, zMin: low, zMax: high });
    for (const candidate of chosen) {
      const side = candidate.wall.right || candidate.wall.left;
      if (!side) fail('the wall behind the tunnel has no sector behind it');
      if (candidate.wall.right && candidate.wall.left)
        fail('the wall behind is a portal between mapped sectors; a tunnel cannot open through it');
      if (side.sectorId !== targetId)
        fail('the wall behind the tunnel belongs to a different sector than the space beyond it');
    }
  }

  assertCorridorClear(project, frame, geometry, { tMin: t0, tMax: t1, planFrom: t0, planTo: t1,
    far, skipIds: chosenIds, zMin: low, zMax: high });

  const sourceSector = project.map.sectors.find(sector => sector.id === nearSector.id);
  const tunnelSectors = strips.map((strip, index) => tunnelSector(sourceSector,
    { id: id('sector'), name: `tunnel ${index + 1}`, floorHeight: strip.bottom, ceilingHeight: strip.top }));
  const material = frame.wall.right?.middle ?? frame.wall.right?.lower ?? frame.wall.right?.upper
    ?? frame.wall.left?.middle ?? frame.wall.left?.lower ?? frame.wall.left?.upper ?? frame.wall.assetId;
  const sidedef = sectorId => ({ sectorId, offsetX: 0, offsetY: 0,
    ...(material ? { lower: material, upper: material } : {}) });
  const { outputVertices, vertexId } = vertexFactory(project);
  // An extruded opening becomes the corridor itself, so its record leaves the line; every other
  // opening on these lines is kept, provided the new walls do not have to split it.
  const prior = Array.isArray(frame.wall.openings) ? frame.wall.openings : [];
  const signature = openingSignature(shape);
  const remaining = prior.filter(opening => openingSignature(opening?.points) !== signature);
  for (const opening of remaining) {
    const values = (opening.points || []).map(point => Number(point?.t)).filter(Number.isFinite);
    if (values.length && Math.max(...values) > t0 + EPS && Math.min(...values) < t1 - EPS)
      fail('another opening on this wall crosses the tunnel span; move it away first');
  }
  const boundaryValues = [0, ...strips.flatMap(strip => [strip.from, strip.to]), 1];
  const values = [];
  for (const value of boundaryValues.sort((a, b) => a - b))
    if (!values.length || value - values.at(-1) > EPS) values.push(value);
  const base = { color: frame.wall.color, height: Math.max(8, Math.min(4096, Number(frame.wall.height) || 128)),
    flags: 4 };
  // Only the pieces across the aperture become two-sided: the line outside it keeps the same
  // one-sided face it had, so a tunnel does not make the rest of its wall disappear.
  const nearPieces = [];
  for (let index = 0; index + 1 < values.length; index++) {
    const from = values[index], to = values[index + 1];
    if (to - from <= EPS) continue;
    const strip = strips.find(item => Math.abs(item.from - from) <= EPS && Math.abs(item.to - to) <= EPS);
    const piece = splitWallPiece(frame.wall, { a: wallPoint(frame, from, 0), b: wallPoint(frame, to, 0),
      vertexId, shiftFrom: from * frame.length, shiftTo: (1 - to) * frame.length,
      openings: remaining, openingFrom: from, openingTo: to, first: nearPieces.length === 0 });
    if (strip) {
      const tunnelId = tunnelSectors[strips.indexOf(strip)].id;
      piece[nearSideName] = piece[nearSideName] || sidedef(nearSector.id);
      piece[sweepSideName] = sidedef(tunnelId);
      // A two-sided line is drawn and collided as bands, and its middle texture is drawn across
      // the open band: the old one-sided face becomes the bands around the mouth, never a
      // surface over it.
      piece.solid = false; piece.flags = ((piece.flags ?? 4) & ~3) | 4;
      for (const item of [piece.right, piece.left]) if (item?.middle) {
        item.lower ??= item.middle; item.upper ??= item.middle; delete item.middle;
      }
    }
    nearPieces.push(piece);
  }

  // The far line is split at every strip boundary too, so each portal piece belongs to one strip.
  const farIds = chosenIds;
  const farPieces = new Map();
  for (const other of project.map.walls) {
    if (!farIds.has(other.id) || farPieces.has(other.id)) continue;
    const c = frame.vertices.get(other.a), d = frame.vertices.get(other.b);
    const otherLength = Math.hypot(d.x - c.x, d.y - c.y);
    const otherU = { x: (d.x - c.x) / otherLength, y: (d.y - c.y) / otherLength };
    const parameter = point => ((point.x - c.x) * otherU.x + (point.y - c.y) * otherU.y) / otherLength;
    const span = [parameter(wallPoint(frame, t0, far)), parameter(wallPoint(frame, t1, far))];
    const lo = Math.max(0, Math.min(...span)), hi = Math.min(1, Math.max(...span));
    const otherOpenings = Array.isArray(other.openings) ? other.openings : [];
    for (const opening of otherOpenings) {
      const points = (opening.points || []).map(point => Number(point?.t)).filter(Number.isFinite);
      if (points.length && Math.max(...points) > lo + EPS && Math.min(...points) < hi - EPS)
        fail('another opening on the wall behind crosses the tunnel span; move it away first');
    }
    const splits = [0, ...strips.flatMap(strip => [strip.from, strip.to])
      .map(t => parameter(wallPoint(frame, t, far))).filter(value => value > EPS && value < 1 - EPS), 1];
    const params = [];
    for (const value of splits.sort((a, b) => a - b))
      if (!params.length || value - params.at(-1) > EPS) params.push(value);
    const sideName = other.right ? 'right' : 'left', tunnelName = sideName === 'right' ? 'left' : 'right';
    const pieces = [];
    for (let index = 0; index + 1 < params.length; index++) {
      const from = params[index], to = params[index + 1];
      if (to - from <= EPS) continue;
      const piece = splitWallPiece(other, {
        a: { x: c.x + otherU.x * from * otherLength, y: c.y + otherU.y * from * otherLength },
        b: { x: c.x + otherU.x * to * otherLength, y: c.y + otherU.y * to * otherLength },
        vertexId, shiftFrom: from * otherLength, shiftTo: (1 - to) * otherLength,
        openings: otherOpenings, openingFrom: from, openingTo: to, first: pieces.length === 0 });
      const middle = (from + to) / 2;
      const point = { x: c.x + otherU.x * middle * otherLength, y: c.y + otherU.y * middle * otherLength };
      if (middle > lo - EPS && middle < hi + EPS) {
        const t = wallCoordinate(frame, point).t;
        const strip = strips.find(item => t >= item.from - EPS && t <= item.to + EPS);
        if (!strip) fail('the wall behind could not be aligned with the opening; narrow the opening');
        piece[tunnelName] = sidedef(tunnelSectors[strips.indexOf(strip)].id);
        // The far line is two-sided only across the mouth, and its middle would cover the hole.
        piece.solid = false; piece.flags = ((piece.flags ?? 4) & ~3) | 4;
        for (const item of [piece.right, piece.left]) if (item?.middle) {
          item.lower ??= item.middle; item.upper ??= item.middle; delete item.middle;
        }
      }
      pieces.push(piece);
    }
    farPieces.set(other.id, pieces);
  }

  const changedWalls = [...nearPieces];
  const outputWalls = [];
  for (const item of project.map.walls) {
    if (item.id === frame.wall.id) outputWalls.push(...nearPieces);
    else if (farPieces.has(item.id)) { const pieces = farPieces.get(item.id); outputWalls.push(...pieces); changedWalls.push(...pieces); }
    else outputWalls.push(item);
  }
  const inside = strip => wallPoint(frame, (strip.from + strip.to) / 2, far / 2);
  // Solid sides enclose the corridor; each internal boundary between strips of different
  // heights is a portal, and its bands draw the step the aperture actually has.
  for (let index = 0; index + 1 < strips.length; index++) {
    const left = strips[index], right = strips[index + 1];
    const a = wallPoint(frame, left.to, 0), b = wallPoint(frame, left.to, far);
    const wall = { id: id('w'), a: vertexId(a), b: vertexId(b), ...base, solid: false };
    const leftName = planSide(a, b, inside(left));
    wall[leftName] = sidedef(tunnelSectors[index].id);
    wall[leftName === 'right' ? 'left' : 'right'] = sidedef(tunnelSectors[index + 1].id);
    outputWalls.push(wall); changedWalls.push(wall);
  }
  for (const [index, strip] of [strips[0], strips.at(-1)].entries()) {
    const t = index === 0 ? strip.from : strip.to;
    const a = wallPoint(frame, t, 0), b = wallPoint(frame, t, far);
    const wall = { id: id('w'), a: vertexId(a), b: vertexId(b), ...base, solid: true };
    wall[planSide(a, b, inside(strip))] = sidedef(tunnelSectors[index === 0 ? 0 : strips.length - 1].id);
    outputWalls.push(wall); changedWalls.push(wall);
  }
  // A blind tunnel ends in a normal one-sided wall at exactly the requested depth. It is a
  // wall like any other, so a later selection can open it or extrude onward from it.
  const capWallIds = [];
  if (blind) for (const [index, strip] of strips.entries()) {
    const a = wallPoint(frame, strip.from, far), b = wallPoint(frame, strip.to, far);
    const wall = { id: id('w'), a: vertexId(a), b: vertexId(b), ...base, solid: true };
    wall[planSide(a, b, inside(strip))] = sidedef(tunnelSectors[index].id);
    outputWalls.push(wall); changedWalls.push(wall); capWallIds.push(wall.id);
  }

  const map = { ...project.map, vertices: outputVertices, walls: outputWalls,
    sectors: [...project.map.sectors, ...tunnelSectors] };
  if (map.vertices.length > LIMITS.vertices || map.walls.length > LIMITS.walls || map.sectors.length > LIMITS.sectors)
    fail('the tunnel exceeds the project geometry budget');
  const result = sectorGeometry({ map });
  for (const [index, strip] of strips.entries()) {
    const sector = result.find(item => item.id === tunnelSectors[index].id);
    if (!sector?.rings.length) fail('the tunnel strips did not close; the opening may be too narrow');
    const point = inside(strip);
    if (sectorAt(result, point.x, point.y)?.id !== tunnelSectors[index].id)
      fail('the tunnel would overlap existing geometry');
  }
  project.map = map;
  return { wallId: frame.wall.id, mode: blind ? 'blind' : 'connected', targetSectorId: targetId,
    depth: far, strips: strips.length, sectorIds: tunnelSectors.map(sector => sector.id), capWallIds,
    wallIds: changedWalls.map(wall => wall.id) };
}

/** A map-space point on the wall face: fractional `t` along a→b and a height `z`. */
function wallFacePoint(frame, point) {
  return { x: frame.a.x + frame.u.x * point.t * frame.length,
    y: frame.a.y + frame.u.y * point.t * frame.length, z: point.z };
}

/** Signed area of an aperture in the wall's own `(t, z)` plane. */
const wallFaceArea = points => points.reduce((sum, point, index) => {
  const next = points[(index + 1) % points.length];
  return sum + point.t * next.z - next.t * point.z;
}, 0) / 2;

/** A sidedef carrying the material in every slot a solid wall can draw from. */
const fullSidedef = (sectorId, material) => ({ sectorId, offsetX: 0, offsetY: 0,
  ...(material ? { middle: material, lower: material, upper: material } : {}) });

/**
 * Extrude any simple aperture as a swept surface-mesh tube inside one bounding sector.
 *
 * The aperture polygon is swept along the wall normal; each edge becomes one planar quad, so
 * slopes, arcs and vertical multi-span shapes keep their exact silhouette. A single sector
 * bounds the corridor for topology, lighting and movement, and its floor, ceiling and sides
 * sit one map unit outside the shape's extrema so they never fight with the tube's own faces.
 * Both mouths are solid two-sided lines at the wall planes, and their `openings` are the
 * polygon remapped into each line's own `t`. A tunnel that ends in unmapped space is closed by
 * a normal one-sided wall at exactly the requested depth, ready to be opened or extruded from
 * later.
 */
function extrudeSweptTunnel(project, frame, shape, depth) {
  const sign = Math.sign(depth), reach = Math.abs(depth);
  const tMin = Math.min(...shape.map(point => point.t)), tMax = Math.max(...shape.map(point => point.t));
  const zMin = Math.min(...shape.map(point => point.z)), zMax = Math.max(...shape.map(point => point.z));
  if ((tMax - tMin) * frame.length < 1) fail('the opening needs a section at least one map unit wide');
  for (let index = 0; index < shape.length; index++) {
    const a = shape[index], b = shape[(index + 1) % shape.length];
    if (Math.hypot((b.t - a.t) * frame.length, b.z - a.z) < .01)
      fail('the opening has two corners too close together to sweep a tunnel wall through');
  }
  const geometry = sectorGeometry(project);
  const { nearSideName, sweepSideName, nearSector } =
    startSector(project, frame, sign, geometry, zMin, zMax);
  const candidates = farCandidates(project, frame, tMin, tMax, sign);
  const end = tunnelEnd(candidates, reach), blind = end.blind;
  const far = blind ? sign * reach : end.far, chosen = end.walls;
  const chosenIds = new Set(chosen.map(candidate => candidate.wall.id));
  const padT = 1 / frame.length;
  const planFrom = Math.max(0, tMin - padT), planTo = Math.min(1, tMax + padT);
  if ((planTo - planFrom) * frame.length < 1) fail('the opening is too narrow to enclose a tunnel');
  let targetId = null, farWall = null, farParameter = null, farFrom = 0, farTo = 0;
  if (!blind) {
    if (chosen.length !== 1)
      fail('the wall behind the opening is split across the shape; a shaped tunnel needs one wall to carry the far aperture');
    farWall = chosen[0].wall;
    if (Math.max(chosen[0].from - tMin, tMax - chosen[0].to) > 1e-3)
      fail('the wall behind the opening does not span its whole width; move or narrow the opening');
    if (Boolean(farWall.right) === Boolean(farWall.left))
      fail('the wall behind must have exactly one sector behind it to carry the far aperture');
    targetId = targetBehind(frame, geometry, nearSector, { tMin, tMax, far, sign, zMin, zMax });
    const farSide = farWall.right || farWall.left;
    if (farSide.sectorId !== targetId)
      fail('the wall behind the tunnel belongs to a different sector than the space beyond it');
    const farA = frame.vertices.get(farWall.a), farB = frame.vertices.get(farWall.b);
    const farLength = Math.hypot(farB.x - farA.x, farB.y - farA.y);
    const farU = { x: (farB.x - farA.x) / farLength, y: (farB.y - farA.y) / farLength };
    farParameter = point => ((point.x - farA.x) * farU.x + (point.y - farA.y) * farU.y) / farLength;
    const first = farParameter(wallPoint(frame, planFrom, far)), second = farParameter(wallPoint(frame, planTo, far));
    farFrom = Math.min(first, second); farTo = Math.max(first, second);
    if (farFrom < -EPS || farTo > 1 + EPS)
      fail('the wall behind does not span the whole opening; move or narrow the opening');
  }

  assertCorridorClear(project, frame, geometry, { tMin, tMax, planFrom, planTo,
    far, skipIds: chosenIds, zMin, zMax });

  const rimNear = shape.map(point => wallFacePoint(frame, point));
  const rimFar = rimNear.map(point => ({ x: point.x + frame.normal.x * far,
    y: point.y + frame.normal.y * far, z: point.z }));

  const sourceSector = project.map.sectors.find(sector => sector.id === nearSector.id);
  // The bounding volume sits just outside the swept shape: its planes and sides are never the
  // visible or collidable tunnel surface, and keeping them off the tube's faces avoids
  // coplanar flicker where the aperture touches its own extrema.
  const bounding = tunnelSector(sourceSector, { id: id('sector'), name: 'tunnel',
    floorHeight: Math.max(-32768, zMin - 1), ceilingHeight: Math.min(32767, zMax + 1) });
  const material = frame.wall.right?.middle ?? frame.wall.right?.lower ?? frame.wall.right?.upper
    ?? frame.wall.left?.middle ?? frame.wall.left?.lower ?? frame.wall.left?.upper ?? frame.wall.assetId;
  const mouthSide = sectorId => fullSidedef(sectorId, material);

  const outputVertices = [...project.map.vertices], vertexIds = new Map();
  for (const vertex of outputVertices) {
    const vertexKey = key(vertex);
    if (!vertexIds.has(vertexKey)) vertexIds.set(vertexKey, vertex.id);
  }
  const vertexId = point => {
    const vertexKey = key(point);
    if (!vertexIds.has(vertexKey)) {
      const vertex = { id: id('v'), x: Math.round(point.x * 1e6) / 1e6, y: Math.round(point.y * 1e6) / 1e6 };
      vertexIds.set(vertexKey, vertex.id); outputVertices.push(vertex);
    }
    return vertexIds.get(vertexKey);
  };
  const prior = Array.isArray(frame.wall.openings) ? frame.wall.openings : [];
  const signature = openingSignature(shape);
  const existing = prior.find(opening => openingSignature(opening?.points) === signature);
  const remaining = prior.filter(opening => opening !== existing);
  for (const opening of remaining) {
    const values = (opening.points || []).map(point => Number(point?.t)).filter(Number.isFinite);
    if (values.length && Math.max(...values) > planFrom + EPS && Math.min(...values) < planTo - EPS)
      fail('another opening on this wall crosses the tunnel span; move it away first');
  }
  const nearOpening = { id: existing?.id ?? id('opening'),
    points: shape.map(point => ({ t: (point.t - planFrom) / (planTo - planFrom), z: point.z })) };
  const base = { color: frame.wall.color, height: Math.max(8, Math.min(4096, Number(frame.wall.height) || 128)),
    flags: 4 };
  const boundaryValues = [0, planFrom, planTo, 1];
  const values = [];
  for (const value of boundaryValues.sort((a, b) => a - b))
    if (!values.length || value - values.at(-1) > EPS) values.push(value);
  // The mouths are solid two-sided lines: physics draws their full band and cuts the aperture
  // out of it, so the hole is the drawn shape and every other part of the wall stays solid.
  const nearPieces = [];
  for (let index = 0; index + 1 < values.length; index++) {
    const from = values[index], to = values[index + 1];
    if (to - from <= EPS) continue;
    const mouth = Math.abs(from - planFrom) <= EPS && Math.abs(to - planTo) <= EPS;
    const piece = splitWallPiece(frame.wall, { a: wallPoint(frame, from, 0), b: wallPoint(frame, to, 0),
      vertexId, shiftFrom: from * frame.length, shiftTo: (1 - to) * frame.length,
      openings: mouth ? [] : remaining, openingFrom: from, openingTo: to, first: nearPieces.length === 0 });
    if (mouth) {
      piece[nearSideName] = piece[nearSideName] || mouthSide(nearSector.id);
      piece[sweepSideName] = mouthSide(bounding.id);
      piece.solid = true;
      piece.openings = [nearOpening];
    }
    nearPieces.push(piece);
  }

  let farOpening = null;
  const farPieces = new Map();
  if (!blind) {
    const farOpenings = Array.isArray(farWall.openings) ? farWall.openings : [];
    for (const opening of farOpenings) {
      const points = (opening.points || []).map(point => Number(point?.t)).filter(Number.isFinite);
      if (points.length && Math.max(...points) > farFrom + EPS && Math.min(...points) < farTo - EPS)
        fail('another opening on the wall behind crosses the tunnel span; move it away first');
    }
    const farAperture = rimFar.map(point => ({ t: farParameter(point), z: point.z }));
    for (const point of farAperture) if (point.t < farFrom - EPS || point.t > farTo + EPS)
      fail('the far aperture would not fit on the wall behind the opening');
    farOpening = { id: id('opening'),
      points: farAperture.map(point => ({ t: (point.t - farFrom) / (farTo - farFrom), z: point.z })) };
    const farA = frame.vertices.get(farWall.a), farB = frame.vertices.get(farWall.b);
    const farLength = Math.hypot(farB.x - farA.x, farB.y - farA.y);
    const farU = { x: (farB.x - farA.x) / farLength, y: (farB.y - farA.y) / farLength };
    const farSideName = farWall.right ? 'right' : 'left';
    const tunnelName = farSideName === 'right' ? 'left' : 'right';
    const farValues = [0, farFrom, farTo, 1];
    const params = [];
    for (const value of farValues.sort((a, b) => a - b))
      if (!params.length || value - params.at(-1) > EPS) params.push(value);
    const pieces = [];
    for (let index = 0; index + 1 < params.length; index++) {
      const from = params[index], to = params[index + 1];
      if (to - from <= EPS) continue;
      const mouth = Math.abs(from - farFrom) <= EPS && Math.abs(to - farTo) <= EPS;
      const piece = splitWallPiece(farWall, {
        a: { x: farA.x + farU.x * from * farLength, y: farA.y + farU.y * from * farLength },
        b: { x: farA.x + farU.x * to * farLength, y: farA.y + farU.y * to * farLength },
        vertexId, shiftFrom: from * farLength, shiftTo: (1 - to) * farLength,
        openings: mouth ? [] : (Array.isArray(farWall.openings) ? farWall.openings : []),
        openingFrom: from, openingTo: to, first: pieces.length === 0 });
      if (mouth) {
        piece[farSideName] = piece[farSideName] || mouthSide(targetId);
        piece[tunnelName] = mouthSide(bounding.id);
        piece.solid = true;
        piece.openings = [farOpening];
      }
      pieces.push(piece);
    }
    farPieces.set(farWall.id, pieces);
  }

  const changedWalls = [...nearPieces];
  const outputWalls = [];
  for (const item of project.map.walls) {
    if (item.id === frame.wall.id) outputWalls.push(...nearPieces);
    else if (farPieces.has(item.id)) { const pieces = farPieces.get(item.id); outputWalls.push(...pieces); changedWalls.push(...pieces); }
    else outputWalls.push(item);
  }
  const inside = wallPoint(frame, (planFrom + planTo) / 2, far / 2);
  for (const t of [planFrom, planTo]) {
    const a = wallPoint(frame, t, 0), b = wallPoint(frame, t, far);
    const wall = { id: id('w'), a: vertexId(a), b: vertexId(b), ...base, solid: true };
    wall[planSide(a, b, inside)] = mouthSide(bounding.id);
    outputWalls.push(wall); changedWalls.push(wall);
  }
  const capWallIds = [];
  if (blind) {
    const a = wallPoint(frame, planFrom, far), b = wallPoint(frame, planTo, far);
    const wall = { id: id('w'), a: vertexId(a), b: vertexId(b), ...base, solid: true };
    wall[planSide(a, b, inside)] = mouthSide(bounding.id);
    outputWalls.push(wall); changedWalls.push(wall); capWallIds.push(wall.id);
  }

  // One quad per aperture edge, swept from the starting plane to the ending plane. The quads
  // are the exact surface of the shape; the brush is open at both rims, where the mouth walls
  // are.
  const tubeVertices = [...rimNear.map(point => [point.x, point.y, point.z]),
    ...rimFar.map(point => [point.x, point.y, point.z])];
  const count = shape.length, ordered = (wallFaceArea(shape) > 0) === (far < 0);
  const polygons = [], faces = [];
  for (let index = 0; index < count; index++) {
    const next = (index + 1) % count;
    // Both aperture winding and extrusion direction determine the outward face normal.
    const polygon = ordered ? [index, next, count + next, count + index]
      : [next, index, count + index, count + next];
    polygons.push(polygon);
    faces.push({ points: [0, 1, 2].map(corner => [...tubeVertices[polygon[corner]]]),
      texture: material ?? null, offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1, rotation: 0 });
  }
  const brush = { id: id('brush'), name: 'Tunnel', layerId: 'default', visible: true, locked: false,
    faces, mesh: { vertices: tubeVertices, polygons } };
  brush.bounds = brushBounds(brush);

  const map = { ...project.map, vertices: outputVertices, walls: outputWalls,
    sectors: [...project.map.sectors, bounding], brushes: [...(project.map.brushes || []), brush] };
  if (map.vertices.length > LIMITS.vertices || map.walls.length > LIMITS.walls || map.sectors.length > LIMITS.sectors)
    fail('the tunnel exceeds the project geometry budget');
  const result = sectorGeometry({ map });
  const section = result.find(sector => sector.id === bounding.id);
  if (!section?.rings.length) fail('the tunnel bounding sector did not close');
  if (sectorAt(result, inside.x, inside.y)?.id !== bounding.id)
    fail('the tunnel would overlap existing geometry');
  project.map = map;
  return { wallId: frame.wall.id, mode: blind ? 'blind' : 'connected', targetSectorId: targetId,
    depth: far, strips: 1, sectorIds: [bounding.id], brushId: brush.id,
    openingIds: [nearOpening.id, ...(farOpening ? [farOpening.id] : [])],
    capWallIds, wallIds: changedWalls.map(wall => wall.id) };
}
