import { max, vec2, vec3, vec4, float, mix, texture, select } from 'three/tsl';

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

/**
 * The shadow term of one light, as the multiplier its contribution is scaled by.
 *
 * X-Ray's spot lights keep a depth map drawn from the lamp: `X-Ray` projects a fragment into that
 * map, compares its own depth with the nearest surface recorded there, and shades nothing that is
 * behind it. The same test here, for every map a light owns (`light.shadows` says which maps are
 * this light's, so one shared texture per lamp serves all sixteen slots).
 *
 * A fragment outside a map's frustum is treated as shadowed. The map always covers the lamp's whole
 * cone (a cone wider than 85 degrees — never a spot worth shadowing — gets no map at all), so
 * anything outside it was not covered by the map and shadowed is the answer that cannot leak light
 * through a wall. Treating it as lit left a bright rim where the map's frustum ended.
 */
export function lightShadowNode(light, position, normal = null) {
  if (!light.shadows?.length) return float(1);
  // A Doom wall is a plane with no thickness, and its neighbour is the same plane seen from the
  // other side: without an offset every wall blocks nothing, because the surface being shaded is
  // exactly as deep in the map as the surface doing the shading. Moving the sample a metre and a
  // half along the surface's own normal fixes both cases at once — a face turned towards the lamp
  // is sampled slightly nearer than the map records (lit), and the back of a wall is sampled
  // slightly farther (shadowed), which is what "solid" means for geometry that has no volume.
  const sample = normal ? position.add(normal.mul(light.shadowOffset)) : position;
  let factor = float(1);
  for (let index = 0; index < light.shadows.length; index++) {
    const enabled = light.shadows[index];
    const clip = light.shadowMatrices[index].mul(vec4(sample.x, sample.y, sample.z, 1));
    const inverseW = float(1).div(max(clip.w, 1e-6));
    const ndc = clip.xy.mul(inverseW);
    const screen = vec2(ndc.x.mul(.5).add(.5), ndc.y.mul(.5).add(.5));
    const depth = clip.z.mul(inverseW).mul(.5).add(.5);
    const inside = clip.w.greaterThan(0)
      .and(screen.x.greaterThan(0)).and(screen.x.lessThan(1))
      .and(screen.y.greaterThan(0)).and(screen.y.lessThan(1));
    const stored = texture(light.shadowMaps[index], screen).x;
    const lit = stored.add(light.shadowBias).greaterThan(depth);
    factor = factor.mul(mix(float(1), select(lit.and(inside), float(1), float(0)), enabled));
  }
  return factor;
}

/**
 * What one light adds to a surface: its colour, the attenuation curve, the cone and its shadows.
 *
 * Every lit surface goes through this one function, so a wall, a pool and a hand-drawn brush cannot
 * disagree about whether a lamp reaches them.
 */
export function lightContributionNode(light, position, normal = null) {
  return light.color.mul(lightAttenuationNode(light, position)).mul(lightShadowNode(light, position, normal));
}

export function waterWorldLightNode(vertexLight, position, lightBoost, lights = []) {
  let illumination = max(max(vertexLight, lightBoost), 0.03);
  for (const light of lights) illumination = illumination.add(lightContributionNode(light, position));
  return illumination.max(0.03).pow(2.2).min(vec3(2));
}
