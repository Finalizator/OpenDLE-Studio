import { Break, Fn, If, Loop, float, vec3, vec4 } from 'three/tsl';
import { traceWaterRayNode, waterRayTriangleNode } from './reference-water-ray-scene.js';

/**
 * Front-to-back radiance and remaining transmittance for at most `maxLayers`
 * ray hits. The caller supplies hit shading and resolves the remaining
 * transmittance against the sky only once a miss is known; alpha below zero
 * signals that the layer limit was reached before resolving the ray.
 */
export function traceWaterRadianceNode(scene, materials, origin, direction, near, far, {
  maxLayers = 8, epsilon = 0.0001, shade = colour => colour.rgb,
} = {}) {
  if (!Number.isInteger(maxLayers) || maxLayers < 1 || maxLayers > 64 ||
      !Number.isFinite(epsilon) || epsilon <= 0 || typeof shade !== 'function') {
    throw new RangeError('Invalid water radiance tracing settings');
  }
  const trace = Fn(() => {
    const distance = float(near).toVar(), remaining = float(1).toVar();
    const result = vec3(0).toVar(), resolved = float(0).toVar();
    Loop(maxLayers, () => {
      const hit = traceWaterRayNode(scene, origin, direction, distance, far,
        { acceptHit: materials.acceptHit, outputTriangleIndex: true, outputBarycentric: true });
      If(hit.w.lessThan(0), () => { resolved.assign(1); Break(); });
      const triangle = waterRayTriangleNode(scene, hit.w, hit.yz);
      const sample = materials.sample(triangle.material, triangle.uv);
      const alpha = materials.coverage(triangle.material, sample.a);
      result.addAssign(shade(sample, hit, origin.add(direction.mul(hit.x)), triangle).mul(remaining).mul(alpha));
      remaining.mulAssign(float(1).sub(alpha));
      If(remaining.lessThanEqual(0), () => { resolved.assign(1); Break(); });
      distance.assign(hit.x.add(epsilon));
    });
    return vec4(result, resolved.equal(1).select(remaining, remaining.negate()));
  });
  return trace();
}
