/**
 * Stackless triangle BVH for tracing water rays through level geometry.
 *
 * Nodes and triangles use four floats per texel so the same arrays can be
 * uploaded to a floating-point texture on either renderer backend.
 */
const NODE_FLOATS = 12;
const TRIANGLE_FLOATS = 20;

function finiteArray(value, length, label) {
  if (!Array.isArray(value) || value.length !== length || !value.every(Number.isFinite)) {
    throw new TypeError(`${label} must contain ${length} finite numbers`);
  }
}

/**
 * Each triangle has three world-space positions, three UV pairs, a material
 * index, an optional side (1 front, -1 back, 0 double), and an optional array
 * of three vertex light values. The returned triangle order differs from the
 * input; `triangleIds` maps it back to the original.
 */
export function buildWaterRayScene(triangles, { leafSize = 4 } = {}) {
  if (!Array.isArray(triangles)) throw new TypeError('Triangles must be an array');
  if (!Number.isInteger(leafSize) || leafSize < 1) throw new RangeError('leafSize must be a positive integer');
  const records = triangles.map((triangle, id) => {
    if (!triangle || !Array.isArray(triangle.positions) || triangle.positions.length !== 3 ||
        !Array.isArray(triangle.uvs) || triangle.uvs.length !== 3) {
      throw new TypeError(`Triangle ${id} needs three positions and UVs`);
    }
    triangle.positions.forEach(position => finiteArray(position, 3, `Triangle ${id} position`));
    triangle.uvs.forEach(uv => finiteArray(uv, 2, `Triangle ${id} UV`));
    if (!Number.isInteger(triangle.material) || triangle.material < 0 || triangle.material > 16777215) {
      throw new RangeError(`Triangle ${id} material must be an exactly representable nonnegative integer`);
    }
    const side = triangle.side ?? 0;
    if (![0, 1, -1].includes(side)) throw new RangeError(`Triangle ${id} side must be -1, 0, or 1`);
    const positions = triangle.positions.map(position => position.map(Math.fround));
    const uvs = triangle.uvs.map(uv => uv.map(Math.fround));
    const light = (triangle.light ?? [1, 1, 1]);
    finiteArray(light, 3, `Triangle ${id} light`);
    const lights = light.map(Math.fround);
    if (![...positions.flat(), ...uvs.flat(), ...lights].every(Number.isFinite)) {
      throw new RangeError(`Triangle ${id} is outside float texture range`);
    }
    const min = [0, 1, 2].map(axis => Math.min(...positions.map(p => p[axis])));
    const max = [0, 1, 2].map(axis => Math.max(...positions.map(p => p[axis])));
    return { positions, uvs, lights, material: triangle.material, side, id, min, max,
      center: min.map((v, axis) => (v + max[axis]) / 2) };
  });
  if (records.length > 16777215) throw new RangeError('Too many triangles for float texture indices');
  const nodes = [], ordered = [];
  function build(items) {
    const index = nodes.length;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const item of items) {
      for (let axis = 0; axis < 3; axis++) {
        min[axis] = Math.min(min[axis], item.min[axis]);
        max[axis] = Math.max(max[axis], item.max[axis]);
      }
    }
    const node = { min, max, start: 0, count: 0, escape: 0 };
    nodes.push(node);
    if (items.length <= leafSize) {
      node.start = ordered.length;
      node.count = items.length;
      ordered.push(...items);
    } else {
      const axis = [0, 1, 2].reduce((best, candidate) =>
        max[candidate] - min[candidate] > max[best] - min[best] ? candidate : best, 0);
      items.sort((a, b) => a.center[axis] - b.center[axis] || a.id - b.id);
      const middle = Math.floor(items.length / 2);
      build(items.slice(0, middle));
      build(items.slice(middle));
    }
    node.escape = nodes.length;
    return index;
  }
  if (records.length) build(records);
  if (nodes.length > 16777215) throw new RangeError('Too many BVH nodes for float texture indices');
  const nodeData = new Float32Array(nodes.length * NODE_FLOATS);
  nodes.forEach((node, i) => {
    nodeData.set([...node.min, node.start, ...node.max, node.count, node.escape, 0, 0, 0], i * NODE_FLOATS);
  });
  const triangleData = new Float32Array(ordered.length * TRIANGLE_FLOATS);
  const triangleIds = new Uint32Array(ordered.length);
  ordered.forEach((triangle, i) => {
    const [a, b, c] = triangle.positions, [ua, ub, uc] = triangle.uvs;
    triangleData.set([...a, ua[0], ...b, ua[1], ...c, triangle.material,
      ub[0], ub[1], uc[0], uc[1], triangle.side, ...triangle.lights], i * TRIANGLE_FLOATS);
    triangleIds[i] = triangle.id;
  });
  return { nodeData, triangleData, triangleIds, nodeCount: nodes.length, triangleCount: ordered.length,
    leafSize: Math.min(leafSize, ordered.length) };
}

/** CPU reference query against the packed data, returning the closest two-sided hit. */
export function traceWaterRay(scene, origin, direction, { near = 0.0001, far = Infinity, acceptHit = null } = {}) {
  finiteArray(origin, 3, 'Ray origin');
  finiteArray(direction, 3, 'Ray direction');
  if (!direction.some(value => value !== 0)) throw new RangeError('Ray direction must be nonzero');
  if (!Number.isFinite(near) || near < 0 || !(far > near)) throw new RangeError('Invalid ray interval');
  if (acceptHit !== null && typeof acceptHit !== 'function') throw new TypeError('acceptHit must be a function');
  let nodeIndex = 0, best = far, hit = null;
  while (nodeIndex < scene.nodeCount) {
    const n = nodeIndex * NODE_FLOATS, data = scene.nodeData;
    let enter = near, exit = best;
    for (let axis = 0; axis < 3; axis++) {
      if (direction[axis] === 0) {
        if (origin[axis] < data[n + axis] || origin[axis] > data[n + 4 + axis]) { exit = -Infinity; break; }
      } else {
        const a = (data[n + axis] - origin[axis]) / direction[axis];
        const b = (data[n + 4 + axis] - origin[axis]) / direction[axis];
        enter = Math.max(enter, Math.min(a, b));
        exit = Math.min(exit, Math.max(a, b));
      }
    }
    if (exit < enter) { nodeIndex = data[n + 8]; continue; }
    const start = data[n + 3], count = data[n + 7];
    for (let i = start; i < start + count; i++) {
      const t = i * TRIANGLE_FLOATS, d = scene.triangleData;
      const a = [d[t], d[t + 1], d[t + 2]], b = [d[t + 4], d[t + 5], d[t + 6]];
      const c = [d[t + 8], d[t + 9], d[t + 10]];
      const sub = (x, y) => x.map((v, axis) => v - y[axis]);
      const cross = (x, y) => [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
      const dot = (x, y) => x.reduce((sum, v, axis) => sum + v * y[axis], 0);
      const edge1 = sub(b, a), edge2 = sub(c, a), p = cross(direction, edge2);
      const det = dot(edge1, p);
      if (det === 0) continue;
      if ((d[t + 16] === 1 && det < 0) || (d[t + 16] === -1 && det > 0)) continue;
      const inverse = 1 / det, s = sub(origin, a), u = dot(s, p) * inverse;
      if (u < 0 || u > 1) continue;
      const q = cross(s, edge1), v = dot(direction, q) * inverse;
      if (v < 0 || u + v > 1) continue;
      const distance = dot(edge2, q) * inverse;
      if (distance < near || distance >= best) continue;
      const w = 1 - u - v;
      const candidate = { distance, triangle: scene.triangleIds[i], material: d[t + 11],
        uv: [d[t + 3] * w + d[t + 12] * u + d[t + 14] * v,
          d[t + 7] * w + d[t + 13] * u + d[t + 15] * v],
        light: d[t + 17] * w + d[t + 18] * u + d[t + 19] * v };
      if (acceptHit && !acceptHit(candidate)) continue;
      best = distance;
      hit = candidate;
    }
    nodeIndex++;
  }
  return hit;
}
