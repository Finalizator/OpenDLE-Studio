/**
 * Shaped apertures cut into a Doom wall's surface.
 *
 * A wall opening is `{ id, points: [{ t, z }] }`: `t` is the fractional distance from the
 * line's `a` vertex to its `b` vertex, and `z` is the map's height axis (the same one sector
 * floor and ceiling heights use). The polygon is simple, stays inside the wall span and inside
 * the vertical span of the sectors the line joins, so it can be subtracted from the wall's
 * rendered faces and from its collision triangles exactly instead of being approximated.
 *
 * The module imports nothing: `geometryDistance` in `combat.js` runs on the hot path of every
 * actor and projectile, and it asks this module whether a trace crosses a hole.
 *
 * Opening polygons must not overlap each other: two holes that cross make the surface between
 * them ambiguous, so project validation rejects that rather than picking a union silently.
 */

export const MAX_WALL_OPENINGS = 16;
export const MAX_WALL_OPENING_POINTS = 64;

/** Tolerances in map units. A wall is at most a few thousand units long. */
const GEOM_EPS = 1e-7;
const SLAB_EPS = 1e-9;

const signedArea = points => {
  let sum = 0;
  for (let index = 0; index < points.length; index++) {
    const a = points[index], b = points[(index + 1) % points.length];
    sum += a.u * b.z - b.u * a.z;
  }
  return sum / 2;
};

function pointInPolygon(point, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j];
    if ((a.z > point.z) !== (b.z > point.z) && point.u < (b.u - a.u) * (point.z - a.z) / (b.z - a.z) + a.u) inside = !inside;
  }
  return inside;
}

function pointInOpening(point, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i], b = points[j];
    if ((a.z > point.z) !== (b.z > point.z) && point.t < (b.t - a.t) * (point.z - a.z) / (b.z - a.z) + a.t) inside = !inside;
  }
  return inside;
}

const orient = (a, b, c) => (b.u - a.u) * (c.z - a.z) - (b.z - a.z) * (c.u - a.u);
const between = (a, b, c) => Math.min(a, b) - GEOM_EPS <= c && c <= Math.max(a, b) + GEOM_EPS;

/** Whether two closed segments share any point, touching included. */
function segmentsTouch(a, b, c, d) {
  const d1 = orient(c, d, a), d2 = orient(c, d, b), d3 = orient(a, b, c), d4 = orient(a, b, d);
  if (((d1 > GEOM_EPS && d2 < -GEOM_EPS) || (d1 < -GEOM_EPS && d2 > GEOM_EPS)) &&
    ((d3 > GEOM_EPS && d4 < -GEOM_EPS) || (d3 < -GEOM_EPS && d4 > GEOM_EPS))) return true;
  if (Math.abs(d1) <= GEOM_EPS && between(c.u, d.u, a.u) && between(c.z, d.z, a.z)) return true;
  if (Math.abs(d2) <= GEOM_EPS && between(c.u, d.u, b.u) && between(c.z, d.z, b.z)) return true;
  if (Math.abs(d3) <= GEOM_EPS && between(a.u, b.u, c.u) && between(a.z, b.z, c.z)) return true;
  if (Math.abs(d4) <= GEOM_EPS && between(a.u, b.u, d.u) && between(a.z, b.z, d.z)) return true;
  return false;
}

/** A simple polygon: no two non-adjacent edges share a point. */
export function isSimplePolygon(points) {
  const count = points.length;
  if (count < 3) return false;
  for (let i = 0; i < count; i++) {
    const a = points[i], b = points[(i + 1) % count];
    for (let j = i + 1; j < count; j++) {
      // Adjacent edges meet at their shared vertex; the first and last edges also share one.
      if (j === i + 1 || (i === 0 && j === count - 1)) continue;
      if (segmentsTouch(a, b, points[j], points[(j + 1) % count])) return false;
    }
  }
  return true;
}

function polygonsOverlap(a, b) {
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      if (segmentsTouch(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return true;
    }
  }
  return pointInPolygon(a[0], b) || pointInPolygon(b[0], a);
}

/**
 * The reason a wall's `openings` field cannot be used, or null when it is valid.
 *
 * `length` is the wall's length in map units, and `bottom`/`top` are the vertical span the
 * opening is allowed to occupy (the sector span for a one-sided line, the union of the two
 * sectors' spans for a two-sided one). Called by project validation, so a hand-edited or
 * imported project is rejected rather than rendered with a guessed surface.
 */
export function wallOpeningsError(wall, { length, bottom, top }) {
  const openings = wall?.openings;
  if (openings === undefined) return null;
  if (!Array.isArray(openings)) return 'Wall openings must be an array';
  if (openings.length > MAX_WALL_OPENINGS) return `A wall can carry at most ${MAX_WALL_OPENINGS} openings`;
  if (!(length > 0)) return 'Wall openings need a wall of non-zero length';
  const seen = new Set(), polygons = [];
  for (const opening of openings) {
    if (!opening || typeof opening !== 'object' || Array.isArray(opening)) return 'A wall opening must be an object';
    if (typeof opening.id !== 'string' || !opening.id.length || opening.id.length > 80) {
      return 'A wall opening needs an id of 1-80 characters';
    }
    if (seen.has(opening.id)) return `Duplicate wall opening id ${opening.id}`;
    seen.add(opening.id);
    const points = opening.points;
    if (!Array.isArray(points) || points.length < 3) return `Wall opening ${opening.id} needs at least three points`;
    if (points.length > MAX_WALL_OPENING_POINTS) {
      return `Wall opening ${opening.id} has more than ${MAX_WALL_OPENING_POINTS} points`;
    }
    const local = [];
    for (const point of points) {
      if (!point || typeof point !== 'object' || Array.isArray(point)) return `Wall opening ${opening.id} has an invalid point`;
      if (!Number.isFinite(point.t) || !Number.isFinite(point.z)) return `Wall opening ${opening.id} needs a finite t and z`;
      if (point.t < 0 || point.t > 1) {
        return `Wall opening ${opening.id} must lie within the wall span (t between 0 and 1)`;
      }
      if (point.z < bottom || point.z > top) {
        return `Wall opening ${opening.id} must lie within the sector height span (${bottom} to ${top})`;
      }
      local.push({ u: point.t * length, z: point.z });
    }
    for (let index = 0; index < local.length; index++) {
      const a = local[index], b = local[(index + 1) % local.length];
      if (Math.abs(a.u - b.u) <= GEOM_EPS && Math.abs(a.z - b.z) <= GEOM_EPS) {
        return `Wall opening ${opening.id} repeats a point`;
      }
    }
    if (Math.abs(signedArea(local)) <= GEOM_EPS) return `Wall opening ${opening.id} has no area`;
    if (!isSimplePolygon(local)) return `Wall opening ${opening.id} must be a simple polygon`;
    for (const [otherId, other] of polygons) {
      if (polygonsOverlap(local, other)) return `Wall openings ${otherId} and ${opening.id} overlap`;
    }
    polygons.push([opening.id, local]);
  }
  return null;
}

/** Whether a point on the wall plane, at `t` along the line and height `z`, is inside a hole. */
export function wallOpeningContains(openings, t, z) {
  if (!Array.isArray(openings)) return false;
  for (const opening of openings) {
    const points = opening?.points;
    if (!Array.isArray(points) || points.length < 3) continue;
    let minT = Infinity, maxT = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const point of points) {
      if (point.t < minT) minT = point.t;
      if (point.t > maxT) maxT = point.t;
      if (point.z < minZ) minZ = point.z;
      if (point.z > maxZ) maxZ = point.z;
    }
    if (t < minT || t > maxT || z < minZ || z > maxZ) continue;
    if (pointInOpening({ t, z }, points)) return true;
  }
  return false;
}

/**
 * Whether the holes leave the whole vertical span `[z0, z1]` open at `t`.
 *
 * Unlike `wallOpeningContains`, which answers for one point, this is the question a mover asks
 * when its body reaches a wall: an aperture that covers the body's height is a doorway, and one
 * that only covers part of it is not. Intervals are found with the same half-open crossing rule
 * `pointInPolygon` uses, so a vertex lying exactly on the line is counted once.
 */
export function wallOpeningCovers(openings, t, z0, z1) {
  if (!Array.isArray(openings) || !(z1 > z0)) return false;
  const intervals = [];
  for (const opening of openings) {
    const points = opening?.points;
    if (!Array.isArray(points) || points.length < 3) continue;
    // A line exactly through a corner counts that corner once, which is ambiguous: step just
    // inside the hole's own span so the edge that bounds it is a proper crossing. The step is
    // far below one map unit, so it cannot change what a body fits through.
    let minT = Infinity, maxT = -Infinity;
    for (const point of points) {
      if (point.t < minT) minT = point.t;
      if (point.t > maxT) maxT = point.t;
    }
    if (maxT - minT <= GEOM_EPS * 2) continue;
    const query = t < minT - GEOM_EPS || t > maxT + GEOM_EPS ? t
      : t <= minT + GEOM_EPS ? minT + GEOM_EPS : t >= maxT - GEOM_EPS ? maxT - GEOM_EPS : t;
    const crossings = [];
    for (let index = 0, previous = points.length - 1; index < points.length; previous = index++) {
      const a = points[index], b = points[previous];
      if ((a.t > query) === (b.t > query)) continue;
      crossings.push((b.z - a.z) * (query - a.t) / (b.t - a.t) + a.z);
    }
    crossings.sort((a, b) => a - b);
    for (let index = 0; index + 1 < crossings.length; index += 2) intervals.push([crossings[index], crossings[index + 1]]);
  }
  if (!intervals.length) return false;
  intervals.sort((a, b) => a[0] - b[0]);
  let reached = z0;
  for (const [start, end] of intervals) {
    if (start > reached + GEOM_EPS) return false;
    if (end > reached) reached = end;
    if (reached >= z1 - GEOM_EPS) return true;
  }
  return reached >= z1 - GEOM_EPS;
}

/** Whether the whole wall-plane rectangle swept by a body fits through the opening. */
export function wallOpeningCoversBody(openings, t, halfWidth, z0, z1) {
  const left = Math.max(0, t - halfWidth), right = Math.min(1, t + halfWidth);
  const breaks = [left, right];
  for (const opening of openings || []) for (const point of opening.points || []) {
    if (point.t > left && point.t < right) breaks.push(point.t);
  }
  breaks.sort((a, b) => a - b);
  for (let index = 0; index < breaks.length; index++) {
    if (!wallOpeningCovers(openings, breaks[index], z0, z1)) return false;
    if (index && !wallOpeningCovers(openings, (breaks[index - 1] + breaks[index]) / 2, z0, z1)) return false;
  }
  return true;
}

/** Sutherland-Hodgman against one half-plane of the wall face rectangle. */
function clipEdge(points, inside, intersect) {
  if (!points.length) return points;
  const output = [];
  let previous = points[points.length - 1], previousInside = inside(previous);
  for (const current of points) {
    const currentInside = inside(current);
    if (currentInside) {
      if (!previousInside) output.push(intersect(previous, current));
      output.push(current);
    } else if (previousInside) output.push(intersect(previous, current));
    previous = current;
    previousInside = currentInside;
  }
  return output;
}

function verticalHit(a, b, u) {
  if (Math.abs(b.u - a.u) <= 1e-12) return { u, z: a.z };
  const t = (u - a.u) / (b.u - a.u);
  return { u, z: a.z + t * (b.z - a.z) };
}

function horizontalHit(a, b, z) {
  if (Math.abs(b.z - a.z) <= 1e-12) return { u: a.u, z };
  const t = (z - a.z) / (b.z - a.z);
  return { u: a.u + t * (b.u - a.u), z };
}

function cleanRing(points) {
  const output = [];
  for (const point of points) {
    const last = output[output.length - 1];
    if (last && Math.abs(last.u - point.u) <= GEOM_EPS && Math.abs(last.z - point.z) <= GEOM_EPS) continue;
    output.push(point);
  }
  while (output.length > 1) {
    const first = output[0], last = output[output.length - 1];
    if (Math.abs(first.u - last.u) > GEOM_EPS || Math.abs(first.z - last.z) > GEOM_EPS) break;
    output.pop();
  }
  return output;
}

/**
 * A polygon clipped to the band `[bottom, top]` of a wall face `[0, length]`.
 *
 * A moving sector can shrink the band under a fixed aperture, so the hole is clipped rather
 * than assumed to fit; the clipped part is still exact.
 */
function clipToFace(points, length, bottom, top) {
  let clipped = clipEdge(points, point => point.u >= -GEOM_EPS, (a, b) => verticalHit(a, b, 0));
  clipped = clipEdge(clipped, point => point.u <= length + GEOM_EPS, (a, b) => verticalHit(a, b, length));
  clipped = clipEdge(clipped, point => point.z >= bottom - GEOM_EPS, (a, b) => horizontalHit(a, b, bottom));
  clipped = clipEdge(clipped, point => point.z <= top + GEOM_EPS, (a, b) => horizontalHit(a, b, top));
  return cleanRing(clipped);
}

const edgeZ = (a, b, x) => {
  if (Math.abs(b.u - a.u) <= 1e-12) return (a.z + b.z) / 2;
  const t = Math.min(1, Math.max(0, (x - a.u) / (b.u - a.u)));
  return a.z + t * (b.z - a.z);
};

/**
 * Triangles covering a wall face `[0, length] × [bottom, top]` with the openings cut out.
 *
 * Each triangle is three `{ u, z }` points in wall-local coordinates, wound like the plain
 * wall quad (increasing u, then bottom to top), so a sidedef drawn back-to-front with `flip`
 * keeps the same world winding. The free region is split into vertical slabs at every opening
 * vertex; inside one slab no edge crosses another, so each strip between consecutive opening
 * boundaries is either entirely wall or entirely hole and becomes two exact triangles.
 *
 * `flip` reverses which end of the segment `t` is measured from, which is what the back side of
 * a two-sided line draws with.
 */
export function wallFaceTriangles(length, bottom, top, openings, { flip = false } = {}) {
  const triangles = [];
  if (!(length > 0) || !(top > bottom)) return triangles;
  // A doorway's edge that meets a corner of the face leaves a strip that is a real triangle and
  // a second one collapsed onto that corner. The collapsed triangle has no area, and a collision
  // trimesh should not be handed one, so no triangle is emitted unless it has extent.
  const pushTriangle = (a, b, c) => {
    if ((b.u - a.u) * (c.z - a.z) - (b.z - a.z) * (c.u - a.u) <= GEOM_EPS) return;
    triangles.push([a, b, c]);
  };
  const pushQuad = (lowerLeft, lowerRight, upperRight, upperLeft) => {
    pushTriangle(lowerLeft, lowerRight, upperRight);
    pushTriangle(lowerLeft, upperRight, upperLeft);
  };
  const holes = [];
  for (const opening of openings || []) {
    const points = opening?.points;
    if (!Array.isArray(points) || points.length < 3) continue;
    const local = cleanRing(points.map(point => ({ u: (flip ? 1 - point.t : point.t) * length, z: point.z })));
    const clipped = clipToFace(local, length, bottom, top);
    if (clipped.length >= 3 && Math.abs(signedArea(clipped)) > GEOM_EPS) holes.push(clipped);
  }
  if (!holes.length) {
    pushQuad({ u: 0, z: bottom }, { u: length, z: bottom }, { u: length, z: top }, { u: 0, z: top });
    return triangles;
  }
  const breaks = [0, length];
  for (const hole of holes) for (const point of hole) breaks.push(Math.min(length, Math.max(0, point.u)));
  breaks.sort((a, b) => a - b);
  const slabs = [];
  for (const value of breaks) if (!slabs.length || value - slabs[slabs.length - 1] > SLAB_EPS) slabs.push(value);
  for (let index = 0; index + 1 < slabs.length; index++) {
    const left = slabs[index], right = slabs[index + 1];
    if (right - left <= SLAB_EPS) continue;
    const middle = (left + right) / 2;
    const crossings = [{ zl: bottom, zr: bottom, zm: bottom }];
    for (const hole of holes) {
      for (let edge = 0; edge < hole.length; edge++) {
        const a = hole[edge], b = hole[(edge + 1) % hole.length];
        const low = Math.min(a.u, b.u), high = Math.max(a.u, b.u);
        if (middle < low - GEOM_EPS || middle > high + GEOM_EPS) continue;
        crossings.push({ zl: edgeZ(a, b, left), zr: edgeZ(a, b, right), zm: edgeZ(a, b, middle) });
      }
    }
    crossings.push({ zl: top, zr: top, zm: top });
    crossings.sort((a, b) => a.zm - b.zm || a.zl - b.zl || a.zr - b.zr);
    for (let index = 0; index + 1 < crossings.length; index++) {
      const low = crossings[index], high = crossings[index + 1];
      if (high.zm - low.zm <= SLAB_EPS) continue;
      const probe = { u: middle, z: (low.zm + high.zm) / 2 };
      let cut = false;
      for (const hole of holes) if (pointInPolygon(probe, hole)) { cut = true; break; }
      if (cut) continue;
      pushQuad({ u: left, z: low.zl }, { u: right, z: low.zr }, { u: right, z: high.zr }, { u: left, z: high.zl });
    }
  }
  return triangles;
}

/** Boundary segments of the remaining wall, in the same local coordinates as its triangles. */
export function wallFaceOutline(length, bottom, top, openings) {
  if (!(length > 0) || !(top > bottom)) return [];
  const holes = (openings || []).map(opening =>
    clipToFace(opening.points.map(point => ({ u: point.t * length, z: point.z })), length, bottom, top))
    .filter(ring => ring.length >= 3 && Math.abs(signedArea(ring)) > GEOM_EPS);
  const corners = [{ u: 0, z: bottom }, { u: length, z: bottom },
    { u: length, z: top }, { u: 0, z: top }];
  const segments = [];
  const onEdge = (point, a, b) => Math.abs(orient(a, b, point)) <= GEOM_EPS &&
    between(a.u, b.u, point.u) && between(a.z, b.z, point.z);
  for (let index = 0; index < corners.length; index++) {
    const a = corners[index], b = corners[(index + 1) % corners.length];
    const horizontal = a.z === b.z, span = horizontal ? b.u - a.u : b.z - a.z;
    const breaks = [0, 1];
    for (const hole of holes) for (const point of hole) {
      if (onEdge(point, a, b)) breaks.push((horizontal ? point.u - a.u : point.z - a.z) / span);
    }
    breaks.sort((x, y) => x - y);
    for (let n = 1; n < breaks.length; n++) {
      const from = breaks[n - 1], to = breaks[n];
      if (to - from <= SLAB_EPS) continue;
      const at = t => ({ u: a.u + (b.u - a.u) * t, z: a.z + (b.z - a.z) * t });
      const middle = at((from + to) / 2);
      // Test just inside the face: points on a hole's edge have ambiguous containment.
      const probe = { u: middle.u + (horizontal ? 0 : (a.u === 0 ? 1 : -1) * Math.min(length / 1e6, 1e-5)),
        z: middle.z + (horizontal ? (a.z === bottom ? 1 : -1) * Math.min((top - bottom) / 1e6, 1e-5) : 0) };
      if (!holes.some(hole => pointInPolygon(probe, hole))) segments.push([at(from), at(to)]);
    }
  }
  for (const hole of holes) for (let index = 0; index < hole.length; index++) {
    const a = hole[index], b = hole[(index + 1) % hole.length];
    if (Math.hypot(a.u - b.u, a.z - b.z) <= GEOM_EPS) continue;
    if (corners.some((corner, n) => onEdge(a, corner, corners[(n + 1) % corners.length]) &&
      onEdge(b, corner, corners[(n + 1) % corners.length]))) continue;
    segments.push([a, b]);
  }
  return segments;
}

/** A point on surviving wall geometry for its selection gizmo. */
export function wallFaceAnchor(length, bottom, top, openings) {
  const triangles = wallFaceTriangles(length, bottom, top, openings);
  let total = 0, u = 0, z = 0, largest = null, largestArea = 0;
  for (const triangle of triangles) {
    const area = Math.abs(orient(...triangle));
    const centre = { u: (triangle[0].u + triangle[1].u + triangle[2].u) / 3,
      z: (triangle[0].z + triangle[1].z + triangle[2].z) / 3 };
    total += area; u += centre.u * area; z += centre.z * area;
    if (area > largestArea) { largest = centre; largestArea = area; }
  }
  if (!total) return null;
  const centre = { u: u / total, z: z / total };
  return wallOpeningContains(openings, centre.u / length, centre.z) ? largest : centre;
}
