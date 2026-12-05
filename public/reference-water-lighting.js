import { max, vec2, vec3, vec4, float, mix, texture, select, dFdx, dFdy, cross, cameraPosition } from 'three/tsl';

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
 * The surface's own plane normal, per pixel, turned towards the viewer.
 *
 * X-Ray lights every pixel with `saturate(dot(N, L))`. The normal comes from the screen-space
 * derivatives of the world position rather than from a vertex attribute: imported Doom walls are
 * one quad seen from either side and their winding says nothing reliable about which side that is,
 * and a brush's attribute is in object space. The derivative normal is exact for a flat triangle,
 * and turning it to face the camera picks the side the viewer actually sees — the side a lamp on
 * the far side of the wall must not light.
 */
export function viewFacingNormalNode(position) {
  const plane = cross(dFdx(position), dFdy(position)).normalize();
  return select(plane.dot(cameraPosition.sub(position)).lessThan(0), plane.negate(), plane);
}

/**
 * The shadow term of one light, as the multiplier its contribution is scaled by.
 *
 * X-Ray R2's spot lights, piece by piece:
 * - one depth map per shadowed lamp, drawn from the lamp with the rasterizer's slope-scaled depth
 *   bias (`ps_r2_ls_depth_bias`/`_slope`) — the occluder material's polygon offset here — so a lit
 *   face never shadows itself, whatever angle it meets the lamp at;
 * - the projection *and* the texture adjustment (`m_TexelAdjust`: NDC to 0..1, y down, depth to
 *   0..1 for the active backend) baked into one matrix on the CPU, so the fragment does one
 *   multiply and one divide;
 * - `shadow_hw`: four hardware depth-compare taps around the sample, each already a bilinear 2×2
 *   PCF, which is sixteen comparisons for four fetches and a soft, stable edge.
 *
 * The sample point is pushed along the surface normal by about one shadow-map texel at its
 * distance, which removes the remaining acne on surfaces almost parallel to the beam without the
 * view-dependent slope term that used to move the shadow edges with the camera's pitch.
 *
 * A fragment the map does not cover — outside its frustum, or past its planes — is lit: the frustum
 * is wider than the cone, so the uncovered band is where the cone has already faded to nothing.
 */
export function lightShadowNode(light, position, normal = null) {
  if (!light.shadows?.length) return float(1);
  const distance = position.sub(light.position).length();
  let factor = float(1);
  for (let index = 0; index < light.shadows.length; index++) {
    const enabled = light.shadows[index];
    const texel = light.shadowTexels[index];
    const sample = normal ? position.add(normal.mul(distance.mul(texel).mul(light.shadowOffset))) : position;
    const clip = light.shadowMatrices[index].mul(vec4(sample.x, sample.y, sample.z, 1));
    const coord = clip.xyz.div(clip.w.max(1e-6));
    const covered = clip.w.greaterThan(0)
      .and(coord.x.greaterThan(0)).and(coord.x.lessThan(1))
      .and(coord.y.greaterThan(0)).and(coord.y.lessThan(1))
      .and(coord.z.greaterThan(0)).and(coord.z.lessThan(1));
    const reference = coord.z.sub(light.shadowBias);
    const step = light.shadowStep;
    const tap = (x, y) => texture(light.shadowMaps[index], coord.xy.add(vec2(x, y).mul(step))).compare(reference);
    const lit = tap(-.5, -.5).add(tap(.5, -.5)).add(tap(-.5, .5)).add(tap(.5, .5)).mul(.25);
    factor = factor.mul(mix(float(1), select(covered, lit, float(1)), enabled));
  }
  return factor;
}

/**
 * What one light adds to a surface: its colour, the attenuation curve, the cone, `N·L` and its
 * shadows.
 *
 * Every lit surface goes through this one function, so a wall, a pool and a hand-drawn brush cannot
 * disagree about whether a lamp reaches them. `normal` is the view-facing plane normal; without one
 * (the water's ray-marched hits) the light is applied without the `N·L` term or the normal offset.
 */
export function lightContributionNode(light, position, normal = null) {
  let term = lightAttenuationNode(light, position);
  if (normal) term = term.mul(normal.dot(light.position.sub(position).normalize()).max(0));
  return light.color.mul(term).mul(lightShadowNode(light, position, normal));
}

export function waterWorldLightNode(vertexLight, position, lightBoost, lights = []) {
  let illumination = max(max(vertexLight, lightBoost), 0.03);
  for (const light of lights) illumination = illumination.add(lightContributionNode(light, position));
  return illumination.max(0.03).pow(2.2).min(vec3(2));
}
