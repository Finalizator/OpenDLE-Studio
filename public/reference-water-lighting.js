import { max, vec3, float, mix } from 'three/tsl';

/**
 * The level surface's Doom light calculation, evaluated at an arbitrary ray
 * hit. Uses the same interpolated surfaceLight, light-amp boost and point
 * light uniforms as the regular forward material.
 */
/**
 * The attenuation every lit surface evaluates, in TSL.
 *
 * `light.shape` holds the four numbers `1/(a0 + a1·d + a2·d²) − d·falloff`, with the distance in
 * metres (`shared/dynamic-lights.js` explains why the unit conversion is there). `light.cone`
 * packs the spot's direction and its outer cosine, so a lamp that was narrowed to a cone lights
 * only what it points at. One function for the world and the water means a pool cannot be lit by
 * a different rule from the wall beside it.
 */
export function lightAttenuationNode(light, position) {
  const delta = position.sub(light.position);
  const metres = delta.length().div(64).max(1e-4);
  const curve = float(1).div(light.shape.x.add(light.shape.y.mul(metres)).add(light.shape.z.mul(metres).mul(metres)))
    .sub(metres.mul(light.shape.w)).max(0);
  // The cosine between the lamp's own axis and the direction *to* the shaded point. It used to be
  // the negated direction, which put every spot light's cone behind its own lamp: a flashlight lit
  // the room it was turned away from and left the wall in front of it black.
  const towardPoint = delta.normalize();
  const cosAngle = towardPoint.dot(light.cone.xyz);
  const inner = light.edge.x, outer = light.cone.w, isSpot = light.edge.y;
  const t = cosAngle.sub(outer).div(inner.sub(outer).max(1e-4)).clamp(0, 1);
  const spot = mix(float(1), t.mul(t).mul(float(3).sub(t.mul(2))), isSpot);
  return curve.mul(spot);
}

export function waterWorldLightNode(vertexLight, position, lightBoost, lights = []) {
  let illumination = max(max(vertexLight, lightBoost), 0.03);
  for (const light of lights) illumination = illumination.add(light.color.mul(lightAttenuationNode(light, position)));
  return illumination.max(0.03).pow(2.2).min(vec3(2));
}
