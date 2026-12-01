/**
 * The ray test a brush trace uses.
 *
 * This module deliberately imports nothing: `geometryDistance` is on the path every actor and
 * every weapon takes, and the modules it lives among already form an import cycle through
 * `project.js`. `brushVolumes`, which needs the brush geometry, lives in `shared/brushes.js` and
 * is called once by `createRuntime`.
 */

/**
 * How far along a ray a volume begins, or `Infinity` when the ray misses it.
 *
 * This is the ray clipped against every half-space at once: each plane either bounds where the ray
 * goes in or where it comes out, and a brush is hit when the way in is still before the way out.
 * A trace that starts inside a brush answers `Infinity` rather than zero — the same choice the wall
 * trace makes, because a thing standing in a wall must still be able to see, shoot and step out of
 * it, and answering zero would freeze it there.
 */
export function volumeDistance(volume, origin, direction, limit) {
  if (volume.triangles) return surfaceDistance(volume.triangles, origin, direction, limit);
  const { planes } = volume;
  // A caller that only knows the horizontal direction (the monster step search builds its eight
  // from cos/sin alone) leaves `z` undefined, and a plane with a vertical normal would then make
  // every comparison NaN and the brush unhittable.
  const dx = direction.x, dy = direction.y, dz = direction.z || 0;
  const ox = origin.x, oy = origin.y, oz = origin.z;
  let enter = 0, exit = limit;
  for (let index = 0; index < planes.length; index += 4) {
    const nx = planes[index], ny = planes[index + 1], nz = planes[index + 2], distance = planes[index + 3];
    const denominator = nx * dx + ny * dy + nz * dz;
    const offset = distance - (nx * ox + ny * oy + nz * oz);
    if (Math.abs(denominator) < 1e-9) {
      // Parallel to the plane: either the whole ray is inside that half-space or none of it is.
      if (offset < 0) return Infinity;
      continue;
    }

    const crossing = offset / denominator;
    if (denominator < 0) { if (crossing > enter) enter = crossing; }
    else if (crossing < exit) exit = crossing;
    if (enter > exit) return Infinity;
  }
  return enter > 1e-5 && enter < exit ? enter : Infinity;
}

function surfaceDistance(triangles, origin, direction, limit) {
  const d = [direction.x, direction.y, direction.z || 0], o = [origin.x, origin.y, origin.z];
  let nearest = limit;
  for (const t of triangles) {
    const e1 = [t[3] - t[0], t[4] - t[1], t[5] - t[2]];
    const e2 = [t[6] - t[0], t[7] - t[1], t[8] - t[2]];
    const p = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]];
    const determinant = e1[0] * p[0] + e1[1] * p[1] + e1[2] * p[2];
    if (Math.abs(determinant) < 1e-9) continue;
    const inverse = 1 / determinant, s = [o[0] - t[0], o[1] - t[1], o[2] - t[2]];
    const u = (s[0] * p[0] + s[1] * p[1] + s[2] * p[2]) * inverse;
    if (u < -1e-8 || u > 1 + 1e-8) continue;
    const q = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]];
    const v = (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]) * inverse;
    if (v < -1e-8 || u + v > 1 + 1e-8) continue;
    const distance = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) * inverse;
    if (distance > 1e-5 && distance < nearest) nearest = distance;
  }
  return nearest < limit ? nearest : Infinity;
}
