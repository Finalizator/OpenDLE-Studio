import { max, vec3 } from 'three/tsl';

/**
 * The level surface's Doom light calculation, evaluated at an arbitrary ray
 * hit. Uses the same interpolated surfaceLight, light-amp boost and point
 * light uniforms as the regular forward material.
 */
export function waterWorldLightNode(vertexLight, position, lightBoost, lights = []) {
  let illumination = max(max(vertexLight, lightBoost), 0.03);
  for (const light of lights) {
    const falloff = position.distance(light.position).div(light.radius.max(1)).oneMinus().max(0);
    illumination = illumination.add(light.color.mul(falloff.mul(falloff)));
  }
  return illumination.max(0.03).pow(2.2).min(vec3(2));
}
