export function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function containsPoint(rings, x, y) {
  let inside = false;
  for (const ring of rings) if (pointInRing(x, y, ring)) inside = !inside;
  return inside;
}

export function sectorGeometry(project) {
  const vertices = new Map(), canonical = new Map(), aliases = new Map();
  for (const vertex of project.map.vertices) {
    const key = `${vertex.x},${vertex.y}`;
    if (!canonical.has(key)) { canonical.set(key, vertex.id); vertices.set(vertex.id, vertex); }
    aliases.set(vertex.id, canonical.get(key));
  }
  const edges = new Map((project.map.sectors || []).map(sector => [sector.id, []]));
  for (const wall of project.map.walls) {
    if (wall.right?.sectorId === wall.left?.sectorId) continue;
    if (wall.right) edges.get(wall.right.sectorId)?.push({ a: aliases.get(wall.a), b: aliases.get(wall.b) });
    if (wall.left) edges.get(wall.left.sectorId)?.push({ a: aliases.get(wall.b), b: aliases.get(wall.a) });
  }
  return (project.map.sectors || []).map(sector => {
    const distinct = new Map((edges.get(sector.id) || []).map(edge => [`${edge.a}/${edge.b}`, edge]));
    // `wallsOnly` records that the importer found no clean polygon, but the ring builder below
    // closes a gap instead of dropping the sector, so it is asked for the shape either way: the
    // flag must not keep a floor and a ceiling out of a project that was imported before the
    // builder could draw them.
    const pending = new Set(distinct.values());
    const outgoing = new Map();
    for (const edge of pending) {
      if (!outgoing.has(edge.a)) outgoing.set(edge.a, []);
      outgoing.get(edge.a).push(edge);
    }
    const rings = [];
    while (pending.size) {
      // Start at the head of an open chain so a gap in the outline is walked in one pass;
      // starting in the middle would stop at the first dead end and leave a stub instead of
      // the sector's floor and ceiling.
      let first = pending.values().next().value;
      for (const edge of pending) {
        if (![...pending].some(other => other !== edge && other.b === edge.a)) { first = edge; break; }
      }
      let edge = first;
      const ring = [];
      do {
        pending.delete(edge);
        ring.push(vertices.get(edge.a));
        if (edge.b === first.a) break;
        const choices = (outgoing.get(edge.b) || []).filter(candidate => pending.has(candidate));
        // A map can ship a sector whose boundary does not close — one Furdoom monitor niche
        // has an eight-unit gap between two of its lines. Doom still draws that sector's
        // floor and ceiling, because subsectors come from the node builder rather than from a
        // closed loop; dropping the ring instead left a hole in the level that showed
        // whatever was behind it. The ring is closed across the gap and drawn.
        // A dead end keeps the corner it reached: pushing only each edge's start left the far
        // vertex out of the ring, so a sector with one wall missing was drawn as a triangle with
        // half its area, and `sectorAt` could not find the room in the part that was lost.
        if (!choices.length) { ring.push(vertices.get(edge.b)); break; }
        const a = vertices.get(edge.a), b = vertices.get(edge.b);
        const incoming = Math.atan2(b.y - a.y, b.x - a.x);
        // Follow the nearest left turn at touching loops rather than joining islands.
        const turn = candidate => {
          const c = vertices.get(candidate.b);
          return (Math.atan2(c.y - b.y, c.x - b.x) - incoming + Math.PI * 2) % (Math.PI * 2);
        };
        edge = choices.sort((a, b) => turn(a) - turn(b))[0];
      } while (edge !== first);
      // Two points are a line, not a surface: a sector with nothing to draw keeps no ring,
      // which is what marks it unusable for the editor's cut tools as well.
      if (ring.length >= 3) rings.push(ring);
    }
    const xs = rings.flatMap(ring => ring.map(vertex => vertex.x));
    const ys = rings.flatMap(ring => ring.map(vertex => vertex.y));
    return { ...sector, rings, bounds: { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) } };
  });
}

/**
 * Which of a sector's two planes have to be drawn.
 *
 * A sector whose floor and ceiling meet is closed rather than empty: Doom draws it, and drawing
 * nothing leaves a hole you see the rest of the level through. One plane is enough there — the
 * two would be coplanar and fight for depth — and the floor is the one Doom shows from outside.
 * A sky ceiling is drawn by the sky pass instead of as a flat.
 */
export function sectorSurfaces(sector) {
  const closed = (sector.ceilingHeight ?? 0) <= (sector.floorHeight ?? 0);
  return { floor: true, ceiling: !closed && !sector.sky };
}

export function sectorAt(sectors, x, y) {
  return sectorIndex(sectors).at(x, y);
}

const entityCaches = new WeakMap();

/**
 * The sector an object stands in, remembered per object.
 *
 * A running level asks this for every object without a rigid body every frame, and most
 * of those objects never move: an imported map has thousands of decorations, and the
 * point-in-polygon test for each of them was the whole frame on a 13,000-sector level.
 * The answer is only re-tested when the object actually moves, and the sector object is
 * returned live, so a rising floor still reports its current height.
 */
export function entitySector(sectors, entity) {
  const list = sectors || [];
  let cache = entityCaches.get(list);
  if (!cache) { cache = new Map(); entityCaches.set(list, cache); }
  const hit = cache.get(entity.id);
  if (hit && hit.x === entity.x && hit.y === entity.y) return hit.sector;
  const sector = sectorAt(list, entity.x, entity.y);
  // A long session can place far more objects than any one level holds; the cache is
  // dropped wholesale rather than growing with every spawned effect.
  if (cache.size > 20000) cache.clear();
  cache.set(entity.id, { x: entity.x, y: entity.y, sector });
  return sector;
}

const indexCache = new WeakMap();

// Sector lookups run per entity, per light and for the camera every frame, so a
// uniform grid keeps them independent of the sector count. The index only stores
// bounds and references, so moving floors/ceilings stay live.
export function sectorIndex(sectors) {
  const list = sectors || [];
  const cached = indexCache.get(list);
  if (cached && cached.count === list.length && cached.first === list[0] && cached.last === list[list.length - 1]) return cached;
  const index = createSectorIndex(list);
  indexCache.set(list, index);
  return index;
}

export function createSectorIndex(sectors) {
  const list = sectors || [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const sector of list) {
    const b = sector.bounds;
    if (!b) continue;
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  const gridded = list.length > 1 && Number.isFinite(minX) && Number.isFinite(maxX) && maxX > minX && maxY > minY;
  const columns = gridded ? Math.max(1, Math.min(32, Math.round(Math.sqrt(list.length)))) : 1;
  const rows = columns;
  const cellWidth = gridded ? (maxX - minX) / columns : 1;
  const cellHeight = gridded ? (maxY - minY) / rows : 1;
  const cells = gridded ? Array.from({ length: columns * rows }, () => []) : null;
  const oversized = [];
  if (cells) for (let index = 0; index < list.length; index++) {
    const b = list[index].bounds;
    if (!b) continue;
    const column0 = clampCell((b.minX - minX) / cellWidth, columns), column1 = clampCell((b.maxX - minX) / cellWidth, columns);
    const row0 = clampCell((b.minY - minY) / cellHeight, rows), row1 = clampCell((b.maxY - minY) / cellHeight, rows);
    if ((column1 - column0 + 1) * (row1 - row0 + 1) > 64) { oversized.push(index); continue; }
    for (let row = row0; row <= row1; row++) for (let column = column0; column <= column1; column++) cells[row * columns + column].push(index);
  }
  function matches(sector, x, y) {
    const b = sector.bounds;
    return x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY && containsPoint(sector.rings, x, y);
  }
  function at(x, y) {
    if (!gridded) return list.find(sector => matches(sector, x, y));
    if (!(x >= minX && x <= maxX && y >= minY && y <= maxY)) return undefined;
    const column = clampCell((x - minX) / cellWidth, columns), row = clampCell((y - minY) / cellHeight, rows);
    let best = -1;
    const bucket = cells[row * columns + column];
    for (let index = 0; index < bucket.length; index++) {
      if (best >= 0 && bucket[index] > best) continue;
      if (matches(list[bucket[index]], x, y)) best = bucket[index];
    }
    for (let index = 0; index < oversized.length; index++) {
      if (best >= 0 && oversized[index] > best) continue;
      if (matches(list[oversized[index]], x, y)) best = oversized[index];
    }
    return best < 0 ? undefined : list[best];
  }
  return {
    at, sectors: list, count: list.length, first: list[0], last: list[list.length - 1],
    cells, columns, rows, oversized,
  };
}

function clampCell(value, length) {
  const cell = Math.floor(value);
  return cell < 0 ? 0 : cell >= length ? length - 1 : cell;
}

export function sectorShapes(rings) {
  const depths = rings.map(ring => rings.filter(other => other !== ring && pointInRing(ring[0].x, ring[0].y, other)).length);
  return rings.flatMap((outer, index) => {
    if (depths[index] % 2) return [];
    return [{ outer, holes: rings.filter((ring, hole) => depths[hole] === depths[index] + 1 && pointInRing(ring[0].x, ring[0].y, outer)) }];
  });
}

// Every surface material the world can show, including the upper/lower/middle faces
// that only exist once a door or lift moves. The preview compiles these up front so
// opening a door does not trigger a shader compile mid-game.
//
// The `masked` flag is part of the cache key, so it has to be the flag the renderer
// draws with: every wall texture is alpha-tested (`public/render.js`'s `wallQuad`
// passes `true` for the solid, upper, lower and middle faces), and only flats are
// not. Answering the wall bands unmasked compiled a material the renderer never
// asks for, which left the real one to compile on the frame the door opened — the
// hitch this function exists to prevent.
export function surfaceMaterials(sectors, walls, environment = {}) {
  const list = [], seen = new Set();
  const sectorById = new Map((sectors || []).map(sector => [sector.id, sector]));
  function add(assetId, level, color, masked) {
    const key = `${assetId}/${level}/${color}/${masked}`;
    if (seen.has(key)) return;
    seen.add(key);
    list.push({ assetId, level, color, masked });
  }
  for (const sector of sectors || []) {
    add(sector.floorAsset, sector.light, environment.floor, false);
    add(sector.ceilingAsset, sector.light, '#6d7680', false);
  }
  for (const wall of walls || []) {
    if (!wall.right && !wall.left) {
      if (wall.solid) add(wall.assetId, 255, wall.color, true);
      continue;
    }
    for (const side of [wall.right, wall.left]) {
      if (!side) continue;
      const light = sectorById.get(side.sectorId)?.light ?? 255;
      add(side.middle, light, wall.color, true);
      add(side.upper, light, wall.color, true);
      add(side.lower, light, wall.color, true);
    }
  }
  return list;
}
