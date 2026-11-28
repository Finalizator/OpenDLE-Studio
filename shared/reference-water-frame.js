/**
 * An orthonormal chart over a brush face, in renderer coordinates (Y up).
 * The reference water square spans the face's tangent-space bounding box.
 */
export function referenceWaterFrame(points, normal) {
  if (!Array.isArray(points) || points.length < 3 || !Array.isArray(normal) || normal.length !== 3 ||
      !normal.every(Number.isFinite) || points.some(point => !Array.isArray(point) ||
        point.length !== 3 || !point.every(Number.isFinite))) {
    throw new TypeError('Water surface needs a polygon and a finite normal');
  }
  const magnitude = Math.hypot(...normal);
  if (magnitude < 1e-12) throw new RangeError('Water surface normal must be nonzero');
  const n = normal.map(value => value / magnitude);
  const reference = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const projection = dot(reference, n);
  let u = reference.map((value, i) => value - projection * n[i]);
  const uLength = Math.hypot(...u);
  u = u.map(value => value / uLength);
  const v = [u[1] * n[2] - u[2] * n[1], u[2] * n[0] - u[0] * n[2], u[0] * n[1] - u[1] * n[0]];
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  const plane = dot(points[0], n);
  for (const point of points) {
    if (Math.abs(dot(point, n) - plane) > 1e-4 * Math.max(1, Math.abs(plane))) {
      throw new RangeError('Water surface polygon is not planar');
    }
    const x = dot(point, u), y = dot(point, v);
    minU = Math.min(minU, x); maxU = Math.max(maxU, x);
    minV = Math.min(minV, y); maxV = Math.max(maxV, y);
  }
  const extent = [maxU - minU, maxV - minV];
  if (extent.some(value => value < 1e-9)) throw new RangeError('Water surface has zero area');
  let twiceArea = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    twiceArea += dot(a, u) * dot(b, v) - dot(b, u) * dot(a, v);
  }
  if (Math.abs(twiceArea) < 1e-9) throw new RangeError('Water surface has zero area');
  const middleU = (minU + maxU) * 0.5, middleV = (minV + maxV) * 0.5;
  const center = n.map((value, axis) => value * plane + u[axis] * middleU + v[axis] * middleV);
  return { center, tangentU: u, normal: n, tangentV: v, extent };
}
