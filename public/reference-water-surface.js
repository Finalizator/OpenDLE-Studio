import { abs, dot, float, length, max, normalize, reflect, refract, select, vec2, vec3, vec4 } from 'three/tsl';
import {
  clearwaterColor, clearwaterFresnel, clearwaterHeight, clearwaterSurfaceNormal, clearwaterVolume,
  stillWaterColor, stillWaterHeight, stillWaterRays,
} from './reference-water-optics.js';
import { traceWaterRadianceNode } from './reference-water-radiance.js';

/** Displace a world-space point using the same surface chart used by StillWater shading. */
export function stillWaterDisplacedPosition({ ripple, position, center, tangentU, normal, tangentV, extent, heightScale }) {
  if (!ripple?.isTexture || !Number.isFinite(heightScale) || heightScale <= 0) {
    throw new RangeError('StillWater displacement requires a ripple texture and positive height scale');
  }
  const delta = position.sub(center);
  const coordinate = vec2(dot(delta, tangentU).div(extent.x), dot(delta, tangentV).div(extent.y)).add(0.5);
  return position.add(normal.mul(stillWaterHeight(ripple, coordinate)).mul(heightScale));
}

/** Displace a world-space point by Clearwater's spectrum and ripples in metres. */
export function clearwaterDisplacedPosition({
  spectrum, ripple, position, center, tangentU, normal, tangentV, rippleCenter,
  metresPerUnit = 0.0254, patch = 4.6, rippleExtent = 7,
}) {
  if (!spectrum?.isTexture || !ripple?.isTexture ||
      ![metresPerUnit, patch, rippleExtent].every(value => Number.isFinite(value) && value > 0)) {
    throw new RangeError('Clearwater displacement requires textures and positive scales');
  }
  const delta = position.sub(center);
  const xz = vec2(dot(delta, tangentU), dot(delta, tangentV)).mul(metresPerUnit);
  const { height } = clearwaterHeight(spectrum, ripple, xz, rippleCenter, { patch, rippleExtent, level: true });
  return position.add(normal.mul(height.div(metresPerUnit)));
}

/** Build the optical directions separately so each ray can be rendered in its own pass. */
export function stillWaterSceneRays({ ripple, position, camera, center, tangentU, normal, tangentV, extent }) {
  if (!ripple?.isTexture) throw new TypeError('StillWater requires a ripple texture');
  const delta = position.sub(center);
  const coordinate = vec2(dot(delta, tangentU).div(extent.x), dot(delta, tangentV).div(extent.y)).add(0.5);
  const worldIncoming = normalize(position.sub(camera));
  const incoming = vec3(dot(worldIncoming, tangentU), dot(worldIncoming, normal), dot(worldIncoming, tangentV));
  const underwater = dot(camera.sub(position), normal).lessThan(0);
  const rays = stillWaterRays(ripple, coordinate, incoming, underwater);
  const toWorld = ray => tangentU.mul(ray.x).add(normal.mul(ray.y)).add(tangentV.mul(ray.z));
  return { rays, underwater, reflectionRay: toWorld(rays.reflected), refractionRay: toWorld(rays.refracted) };
}

/** Combine independently traced radiance passes, including their transmittance. */
export function stillWaterSceneComposite({ optical, reflection, refraction, sky }) {
  if (typeof sky !== 'function') throw new TypeError('StillWater requires a directional sky');
  const { rays, underwater, reflectionRay, refractionRay } = optical;
  const resolve = (traced, direction) => select(traced.a.lessThan(0), vec3(1, 0, 1),
    traced.rgb.add(sky(direction).mul(abs(traced.a))));
  const reflected = resolve(reflection, reflectionRay);
  const refracted = select(length(rays.refracted).greaterThan(0), resolve(refraction, refractionRay), vec3(0));
  return vec4(stillWaterColor(reflected, refracted, rays, underwater), 1);
}

/**
 * Compose StillWaterPool's optical rays against a captured scene and a
 * caller-provided directional sky. Basis vectors form an orthonormal surface
 * frame: tangentU, normal, tangentV. `extent` is the world-space size of the
 * reference pool square and `center` is its world-space centre.
 *
 * A magenta result marks a ray whose transparent-layer limit was exhausted;
 * it must not be mistaken for an accurate scene hit.
 */
export function stillWaterSceneColor({
  ripple, scene, materials, position, camera, center, tangentU, normal, tangentV, extent,
  sky, shade, near = 0.001, far = 100000, maxLayers = 8,
}) {
  if (!ripple?.isTexture || !scene || !materials || typeof sky !== 'function') {
    throw new TypeError('StillWater requires a ripple texture, ray scene, materials and sky');
  }
  if (typeof shade !== 'function' || !Number.isFinite(near) || !Number.isFinite(far) ||
      near <= 0 || far <= near) throw new RangeError('Invalid StillWater scene shading or ray interval');
  const optical = stillWaterSceneRays({ ripple, position, camera, center, tangentU, normal, tangentV, extent });
  const cast = ray => traceWaterRadianceNode(scene, materials, position, ray, float(near), float(far), { maxLayers, shade });
  const reflection = cast(optical.reflectionRay), refraction = cast(optical.refractionRay);
  return stillWaterSceneComposite({ optical, reflection, refraction, sky });
}

/** Build Clearwater directions and per-hit volume shading for independent ray passes. */
export function clearwaterSceneOptics({
  spectrum, ripple, position, camera, center, tangentU, normal, tangentV,
  rippleCenter, sun, metresPerUnit = 0.0254, patch = 4.6, rippleExtent = 7, size = 256,
}) {
  if (!spectrum?.isTexture || !ripple?.isTexture) throw new TypeError('Clearwater requires spectrum and ripple textures');
  if (![metresPerUnit, patch, rippleExtent].every(Number.isFinite) ||
      metresPerUnit <= 0 || patch <= 0 || rippleExtent <= 0 ||
      !Number.isInteger(size) || size < 2) throw new RangeError('Invalid Clearwater scene settings');
  const toLocal = value => vec3(dot(value, tangentU), dot(value, normal), dot(value, tangentV));
  const toWorld = value => tangentU.mul(value.x).add(normal.mul(value.y)).add(tangentV.mul(value.z));
  const localPosition = toLocal(position.sub(center)).mul(metresPerUnit);
  const incoming = normalize(toLocal(position.sub(camera)));
  const view = incoming.negate(), localSun = normalize(toLocal(sun));
  const distance = length(position.sub(camera)).mul(metresPerUnit);
  const surface = clearwaterSurfaceNormal(spectrum, ripple, localPosition, rippleCenter, distance,
    { patch, rippleExtent, size });
  const facing = dot(surface.normal, view);
  const adjusted = normalize(surface.normal.add(view.mul(max(float(0), float(0.02).sub(facing)))));
  const reflected = reflect(incoming, adjusted);
  const reflectionRay = toWorld(vec3(reflected.x, abs(reflected.y), reflected.z));
  const refracted = refract(incoming, adjusted, float(1 / 1.3335));
  const refractionRay = toWorld(refracted);
  const sunWater = refract(localSun.negate(), vec3(0, 1, 0), float(1 / 1.3335));
  const sunTransmission = float(1).sub(clearwaterFresnel(localSun.y));
  const volume = (color, hitDistance) => {
    const metres = hitDistance.mul(metresPerUnit);
    const depth = max(refracted.y.negate().mul(metres), 0);
    return clearwaterVolume(color, metres, depth, sunWater, refracted, sunTransmission);
  };
  return { reflectionRay, refractionRay, surface, view, localSun, volume,
    unsupportedView: dot(camera.sub(position), normal).lessThanEqual(0).or(localSun.y.lessThanEqual(0)) };
}

/** Combine independently traced Clearwater radiance and their transmittance. */
export function clearwaterSceneComposite({ optical, reflection, refraction, sky, far }) {
  if (typeof sky !== 'function' || !Number.isFinite(far) || far <= 0) {
    throw new RangeError('Clearwater requires a directional sky and positive far distance');
  }
  const { reflectionRay, refractionRay, surface, view, localSun, volume, unsupportedView } = optical;
  const reflectedColor = reflection.rgb.add(sky(reflectionRay).mul(abs(reflection.a))).mul(1.25);
  const underwaterColor = refraction.rgb.add(volume(sky(refractionRay), float(far)).mul(abs(refraction.a)));
  const color = clearwaterColor(reflectedColor, underwaterColor, surface.normal, view, localSun, surface.variance);
  const unresolved = reflection.a.lessThan(0).or(refraction.a.lessThan(0)).or(unsupportedView);
  return vec4(select(unresolved, vec3(1, 0, 1), color), 1);
}

/**
 * Clearwater optics against the actual scene. The surface must already be
 * displaced with clearwaterHeight. World distances are converted to metres
 * with metresPerUnit; the reference has no below-surface camera model.
 * Magenta marks unsupported underwater views or exhausted transparent rays.
 */
export function clearwaterSceneColor({
  spectrum, ripple, scene, materials, position, camera, center, tangentU, normal, tangentV,
  rippleCenter, sun, sky, shade, metresPerUnit = 0.0254, patch = 4.6, rippleExtent = 7,
  size = 256, near = 0.001, far = 100000, maxLayers = 8,
}) {
  if (!spectrum?.isTexture || !ripple?.isTexture || !scene || !materials ||
      typeof sky !== 'function' || typeof shade !== 'function') {
    throw new TypeError('Clearwater requires spectrum, ripple, ray scene, materials, sky and shading');
  }
  if (!Number.isFinite(near) || !Number.isFinite(far) || near <= 0 || far <= near) {
    throw new RangeError('Invalid Clearwater scene settings');
  }
  const optical = clearwaterSceneOptics({ spectrum, ripple, position, camera, center, tangentU, normal, tangentV,
    rippleCenter, sun, metresPerUnit, patch, rippleExtent, size });
  const reflection = traceWaterRadianceNode(scene, materials, position, optical.reflectionRay, float(near), float(far),
    { maxLayers, shade });
  const refraction = traceWaterRadianceNode(scene, materials, position, optical.refractionRay, float(near), float(far), {
    maxLayers, shade: (sample, hit, point, triangle) => optical.volume(shade(sample, hit, point, triangle), hit.x),
  });
  return clearwaterSceneComposite({ optical, reflection, refraction, sky, far });
}
