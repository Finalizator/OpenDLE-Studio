import { referenceWaterFrame } from './reference-water-frame.js';

/**
 * Subdivide a convex brush face on a rectangular chart. StillWater's source
 * uses a 200-by-200 grid; clipping each cell keeps arbitrary face boundaries
 * while retaining the same samples and shared vertices on an ordinary quad.
 * Points and normals use renderer coordinates, not map coordinates.
 */
export function referenceWaterMesh(points, normal, { uvAt, segments = 200 } = {}) {
  if (typeof uvAt !== 'function' || !Number.isInteger(segments) || segments < 1 || segments > 1024) {
    throw new RangeError('Water mesh needs a UV function and 1-1024 grid segments');
  }
  const frame = referenceWaterFrame(points, normal);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const polygon = points.map(point => {
    const delta = point.map((value, i) => value - frame.center[i]);
    return [dot(delta, frame.tangentU), dot(delta, frame.tangentV)];
  });
  let sign = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length], c = polygon[(i + 2) % polygon.length];
    const turn = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(turn) <= 1e-10) continue;
    if (sign && Math.sign(turn) !== sign) throw new RangeError('Water mesh needs a convex brush face');
    sign = Math.sign(turn);
  }
  const [width, height] = frame.extent;
  const clip = (input, axis, bound, greater) => {
    const output = [];
    for (let i = 0; i < input.length; i++) {
      const a = input[i], b = input[(i + 1) % input.length];
      const insideA = greater ? a[axis] >= bound : a[axis] <= bound;
      const insideB = greater ? b[axis] >= bound : b[axis] <= bound;
      if (insideA) output.push(a);
      if (insideA !== insideB) {
        const t = (bound - a[axis]) / (b[axis] - a[axis]);
        output.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    return output;
  };
  const positions = [], uvs = [], index = [], vertices = new Map();
  const toleranceX = width * 1e-10, toleranceY = height * 1e-10;
  const vertex = point => {
    const key = `${Math.round(point[0] / toleranceX)},${Math.round(point[1] / toleranceY)}`;
    if (vertices.has(key)) return vertices.get(key);
    const world = frame.center.map((value, axis) => value +
      frame.tangentU[axis] * point[0] + frame.tangentV[axis] * point[1]);
    const uv = uvAt(world);
    if (!Array.isArray(uv) || uv.length !== 2 || !uv.every(Number.isFinite)) {
      throw new RangeError('Water mesh UV function must return two finite numbers');
    }
    const id = positions.length / 3;
    positions.push(...world); uvs.push(...uv); vertices.set(key, id);
    return id;
  };
  for (let y = 0; y < segments; y++) {
    const minY = -height / 2 + height * y / segments;
    const maxY = -height / 2 + height * (y + 1) / segments;
    for (let x = 0; x < segments; x++) {
      const minX = -width / 2 + width * x / segments;
      const maxX = -width / 2 + width * (x + 1) / segments;
      let cell = clip(polygon, 0, minX, true);
      cell = clip(cell, 0, maxX, false);
      cell = clip(cell, 1, minY, true);
      cell = clip(cell, 1, maxY, false);
      if (cell.length < 3) continue;
      for (let i = 1; i < cell.length - 1; i++) {
        const a = cell[0], b = cell[i], c = cell[i + 1];
        const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        if (Math.abs(area) <= toleranceX * toleranceY) continue;
        const ids = [vertex(a), vertex(b), vertex(c)];
        if (new Set(ids).size === 3) index.push(...ids);
      }
    }
  }
  if (!index.length) throw new RangeError('Water mesh has no triangles');
  return { frame, positions, uvs, index };
}
