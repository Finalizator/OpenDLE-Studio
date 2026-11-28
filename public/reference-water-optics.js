/*
 * Water optics adapted from Clearwater and ThreeJS-water.
 * Copyright (c) 2026 Lumaris and (c) 2021 Martin Renou.
 * See Docs/licenses/clearwater.txt and Docs/licenses/threejs-water.txt.
 */
import { clamp, dot, exp, float, floor, length, max, min, mix, normalize, pow, reflect, refract, select, sqrt, vec2, vec3 } from 'three/tsl';
import { sampleWaterField, sampleWaterFieldLevel } from './reference-water-sampling.js';

const PI = Math.PI;

/** Clearwater's exact unpolarized dielectric Fresnel formula. */
export function clearwaterFresnel(cosIncident, index = 1.3335) {
  const ci = clamp(cosIncident, 0, 1);
  const st2 = float(1).sub(ci.mul(ci)).div(index * index);
  const ct = sqrt(max(float(0), float(1).sub(st2)));
  const rs = ci.sub(ct.mul(index)).div(ci.add(ct.mul(index)));
  const rp = ci.mul(index).sub(ct).div(ci.mul(index).add(ct));
  return select(st2.greaterThanEqual(1), float(1), rs.mul(rs).add(rp.mul(rp)).mul(0.5));
}

/**
 * StillWaterPool's five peak samples and its above- and below-water optical
 * rays. The caller must trace those rays through the actual level and sky.
 */
export function stillWaterRays(waterTexture, coordinate, incoming, underwater) {
  let info = sampleWaterField(waterTexture, coordinate);
  let peaked = coordinate;
  for (let iteration = 0; iteration < 5; iteration++) {
    peaked = peaked.add(info.ba.mul(0.005));
    info = sampleWaterField(waterTexture, peaked);
  }
  const slope = info.ba;
  const topNormal = vec3(slope.x, sqrt(max(float(0), float(1).sub(dot(slope, slope)))), slope.y);
  const normal = select(underwater, topNormal.negate(), topNormal);
  const reflected = reflect(incoming, normal);
  const refracted = refract(incoming, normal, select(underwater, float(1.333), float(1 / 1.333)));
  const grazing = pow(float(1).sub(dot(normal, incoming.negate())), 3);
  const fresnel = mix(select(underwater, float(0.5), float(0.25)), float(1), grazing);
  return { normal, reflected, refracted, fresnel };
}

/** StillWaterPool's original composition once both surface rays have been traced. */
export function stillWaterColor(reflectedColor, refractedColor, rays, underwater) {
  const above = mix(refractedColor, reflectedColor, rays.fresnel);
  const below = mix(reflectedColor, refractedColor.mul(vec3(0.8, 1, 1.1)),
    float(1).sub(rays.fresnel).mul(length(rays.refracted)));
  return select(underwater, below, above);
}

/** Clearwater's four-tap cubic B-spline filter for its periodic spectrum texture. */
export function clearwaterCubicSample(surface, coordinate, size = 256) {
  const p = coordinate.mul(size).sub(0.5);
  const f = p.sub(floor(p));
  const base = floor(p);
  const f2 = f.mul(f), f3 = f2.mul(f);
  const w0 = f3.negate().add(f2.mul(3)).sub(f.mul(3)).add(1).div(6);
  const w1 = f3.mul(3).sub(f2.mul(6)).add(4).div(6);
  const w2 = f3.mul(-3).add(f2.mul(3)).add(f.mul(3)).add(1).div(6);
  const w3 = f3.div(6);
  const g0 = w0.add(w1), g1 = w2.add(w3);
  const h0 = w1.div(g0).sub(0.5).add(base).div(size);
  const h1 = w3.div(g1).add(1.5).add(base).div(size);
  const a = sampleWaterField(surface, vec2(h0.x, h0.y)).mul(g0.x)
    .add(sampleWaterField(surface, vec2(h1.x, h0.y)).mul(g1.x)).mul(g0.y);
  const b = sampleWaterField(surface, vec2(h0.x, h1.y)).mul(g0.x)
    .add(sampleWaterField(surface, vec2(h1.x, h1.y)).mul(g1.x)).mul(g1.y);
  return a.add(b);
}

/** StillWaterPool's vertex displacement, with coordinates in the pool's [0, 1] square. */
export function stillWaterHeight(waterTexture, coordinate) {
  return sampleWaterFieldLevel(waterTexture, coordinate, 0).r;
}

/** Clearwater's two height octaves and local ripples, in reference metres. */
export function clearwaterHeight(surface, ripples, xz, rippleCenter, { patch = 4.6, rippleExtent = 7, level = false } = {}) {
  const sample = level ? (source, coordinate) => sampleWaterFieldLevel(source, coordinate, 0) : sampleWaterField;
  const rotated = vec2(xz.x.mul(0.8).add(xz.y.mul(0.6)), xz.x.mul(-0.6).add(xz.y.mul(0.8)));
  const first = sample(surface, xz.div(patch));
  const second = sample(surface, rotated.div(patch * 0.41).add(0.37));
  const ripple = sample(ripples, xz.sub(rippleCenter).div(rippleExtent).add(0.5));
  return { height: first.x.add(second.x.mul(0.10 * 0.41)).add(ripple.x), ripple };
}

/** Clearwater's three fixed-point iterations intersect the ray with its two-octave water field. */
export function clearwaterIntersection(surface, ripples, camera, viewRay, rippleCenter,
  { patch = 4.6, rippleExtent = 7 } = {}) {
  const ray = normalize(vec3(viewRay.x, min(viewRay.y, -0.0015), viewRay.z));
  let distance = camera.y.negate().div(ray.y);
  let ripple;
  for (let iteration = 0; iteration < 3; iteration++) {
    const xz = camera.xz.add(ray.xz.mul(distance));
    const result = clearwaterHeight(surface, ripples, xz, rippleCenter, { patch, rippleExtent });
    ripple = result.ripple;
    const height = result.height;
    distance = height.sub(camera.y).div(ray.y);
  }
  return { point: camera.add(ray.mul(distance)), ray, distance, ripple };
}

/** Clearwater's two spectrum octaves, fine octave, ripple slopes and LEAN variance. */
export function clearwaterSurfaceNormal(surface, ripples, point, rippleCenter, distance,
  { patch = 4.6, rippleExtent = 7, size = 256, rippleValue = null } = {}) {
  const xz = point.xz;
  const rotated = vec2(xz.x.mul(0.8).add(xz.y.mul(0.6)), xz.x.mul(-0.6).add(xz.y.mul(0.8)));
  const a = clearwaterCubicSample(surface, xz.div(patch), size);
  const b = clearwaterCubicSample(surface, rotated.div(patch * 0.41).add(0.37), size);
  const ripple = rippleValue || sampleWaterField(ripples, xz.sub(rippleCenter).div(rippleExtent).add(0.5));
  const rotatedSlope = vec2(b.y.mul(0.8).sub(b.z.mul(0.6)), b.y.mul(0.6).add(b.z.mul(0.8)));
  const fineCoord = vec2(xz.x.mul(0.28).sub(xz.y.mul(0.96)), xz.x.mul(0.96).add(xz.y.mul(0.28)));
  const fine = sampleWaterField(surface, fineCoord.div(patch * 0.13).add(0.71));
  const fineSlope = vec2(fine.y.mul(0.28).add(fine.z.mul(0.96)), fine.y.mul(-0.96).add(fine.z.mul(0.28)));
  const slope = a.yz.add(rotatedSlope.mul(0.10)).add(ripple.yz)
    .add(fineSlope.mul(exp(distance.mul(-0.18))).mul(0.13));
  const variance = max(a.w.sub(dot(a.yz, a.yz)), 0)
    .add(max(b.w.sub(dot(b.yz, b.yz)), 0).mul(0.01));
  return { normal: normalize(vec3(slope.x.negate(), 1, slope.y.negate())), variance };
}

/** Clearwater's Beckmann sun glitter, widened by the filtered slope variance. */
export function clearwaterSunGlint(normal, view, sun, variance) {
  const nv = dot(normal, view);
  const a2 = variance.mul(1.2).add(0.00012);
  const half = normalize(view.add(sun));
  const nh = max(dot(normal, half), 0), nl = max(dot(normal, sun), 0);
  const c2 = max(nh.mul(nh), 0.0001);
  const tan2 = float(1).sub(c2).div(c2);
  const distribution = exp(tan2.negate().div(a2)).div(a2.mul(PI).mul(c2).mul(c2));
  const visibilityDenominator = nl.mul(sqrt(nv.mul(nv).mul(float(1).sub(a2)).add(a2)))
    .add(nv.mul(sqrt(nl.mul(nl).mul(float(1).sub(a2)).add(a2)))).add(0.00001);
  const visibility = float(0.5).div(visibilityDenominator);
  const fresnel = clearwaterFresnel(max(dot(half, view), 0));
  return vec3(6, 5.4, 4.44).mul(min(distribution.mul(visibility).mul(fresnel).mul(nl), 12000));
}

/** Clearwater's angle-dependent attenuation and in-scattering through the water column. */
export function clearwaterVolume(floorRadiance, distance, depth, refractedSun, refractedView, sunTransmittance) {
  const absorption = vec3(0.40, 0.074, 0.088);
  const scattering = vec3(0.028, 0.052, 0.068);
  const extinction = absorption.add(scattering);
  const solar = vec3(6, 5.4, 4.44);
  const skyIrradiance = vec3(0.62, 0.70, 0.78).mul(PI * 0.22);
  const transmission = exp(extinction.negate().mul(distance));
  const cosScatter = dot(refractedSun, refractedView.negate());
  const phase = float(1 - 0.8 * 0.8)
    .div(pow(float(1 + 0.8 * 0.8).sub(cosScatter.mul(1.6)), 1.5).mul(4 * PI));
  const mid = solar.mul(sunTransmittance)
    .mul(exp(extinction.negate().mul(depth).mul(0.5).div(refractedSun.y.negate())))
    .mul(phase.add(0.02))
    .add(skyIrradiance.mul(exp(absorption.negate().mul(depth).mul(0.6))).div(4 * PI));
  const inscattering = scattering.div(extinction).mul(mid).mul(float(1).sub(transmission)).mul(3.2);
  return floorRadiance.mul(transmission).add(inscattering);
}

/** Compose Clearwater's traced reflection, submerged light and sun glints. */
export function clearwaterColor(reflectedColor, underwaterColor, normal, view, sun, variance) {
  const facing = dot(normal, view);
  const adjusted = normalize(normal.add(view.mul(max(float(0), float(0.02).sub(facing)))));
  const fresnel = clearwaterFresnel(dot(adjusted, view));
  return reflectedColor.mul(fresnel).add(underwaterColor.mul(float(1).sub(fresnel)))
    .add(clearwaterSunGlint(adjusted, view, sun, variance));
}
