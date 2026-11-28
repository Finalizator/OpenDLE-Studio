/*
 * Caustic projection adapted from ThreeJS-water.
 * Copyright (c) 2021 Martin Renou. See Docs/licenses/threejs-water.txt.
 */
import * as THREE from 'three/webgpu';
import { dFdx, dFdy, exp, float, length, max, min, refract, sqrt, uniform, uv, varying, vec2, vec3, vec4 } from 'three/tsl';
import { sampleWaterFieldLevel } from './reference-water-sampling.js';

function cubeFar(origin, ray) {
  const first = vec3(-1, -1, -1).sub(origin).div(ray);
  const second = vec3(1, 2, 1).sub(origin).div(ray);
  const near = min(first, second), far = max(first, second);
  return vec2(max(max(near.x, near.y), near.z), min(min(far.x, far.y), far.z));
}

function project(origin, ray, flatRay) {
  const hit = origin.add(ray.mul(cubeFar(origin, ray).y));
  return hit.add(flatRay.mul(hit.y.negate().sub(1).div(flatRay.y)));
}

export function createStillWaterCausticsGPU(renderer, water, { size = 1024, grid = 200 } = {}) {
  if (!water?.isTexture || !Number.isInteger(size) || size < 2 || !Number.isInteger(grid) || grid < 1) {
    throw new RangeError('Caustics need a texture and positive grid and resolution');
  }
  const target = new THREE.RenderTarget(size, size, { type: THREE.HalfFloatType, depthBuffer: false });
  const light = uniform(new THREE.Vector3(0, 1, 0));
  const coord = uv(), info = sampleWaterFieldLevel(water, coord, 0);
  const slope = info.ba.mul(0.5);
  const normal = vec3(slope.x, sqrt(float(1).sub(slope.dot(slope))), slope.y);
  const flatRay = refract(light.negate(), vec3(0, 1, 0), 1 / 1.333);
  const ray = refract(light.negate(), normal, 1 / 1.333);
  const position = vec3(coord.x.mul(2).sub(1), 0, coord.y.mul(2).sub(1));
  const oldPosition = project(position, flatRay, flatRay);
  const newPosition = project(position.add(vec3(0, info.r, 0)), ray, flatRay);
  const oldVarying = varying(oldPosition), newVarying = varying(newPosition);
  const oldArea = length(dFdx(oldVarying)).mul(length(dFdy(oldVarying)));
  const newArea = length(dFdx(newVarying)).mul(length(dFdy(newVarying)));
  const intersection = cubeFar(newVarying, flatRay.negate());
  const shadow = float(1).div(float(1).add(exp(float(-200).div(float(1).add(intersection.y.sub(intersection.x).mul(10)))
    .mul(newVarying.y.sub(flatRay.y.mul(intersection.y)).sub(2 / 12)))));
  const caustic = oldArea.div(newArea).mul(0.2).mul(shadow);
  const material = new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
  material.vertexNode = vec4(newPosition.xz.add(flatRay.xz.div(flatRay.y)).mul(0.75), 0, 1);
  material.outputNode = vec4(caustic, 1, 0, 0);
  const geometry = new THREE.PlaneGeometry(1, 1, grid, grid), scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  scene.add(mesh);
  const viewport = new THREE.Vector4(), scissor = new THREE.Vector4(), clearColor = new THREE.Color();
  let disposed = false;
  return {
    texture: target.texture,
    target,
    update(direction) {
      if (disposed) throw new Error('The StillWater caustics have been disposed');
      if (!Array.isArray(direction) || direction.length !== 3 || !direction.every(Number.isFinite) ||
          Math.abs(Math.hypot(...direction) - 1) > 1e-4 || direction[1] <= 0) {
        throw new RangeError('Caustics need a normalized light direction above the horizon');
      }
      light.value.set(...direction);
      const previousTarget = renderer.getRenderTarget(), autoClear = renderer.autoClear;
      const scissorTest = renderer.getScissorTest(), alpha = renderer.getClearAlpha();
      renderer.getViewport(viewport); renderer.getScissor(scissor); renderer.getClearColor(clearColor);
      try {
        renderer.setScissorTest(false);
        renderer.setRenderTarget(target);
        renderer.setClearColor(0, 0);
        renderer.clear();
        renderer.autoClear = false;
        renderer.render(scene, camera);
      } finally {
        renderer.setRenderTarget(previousTarget);
        renderer.setViewport(viewport); renderer.setScissor(scissor);
        renderer.setScissorTest(scissorTest); renderer.setClearColor(clearColor, alpha);
        renderer.autoClear = autoClear;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      target.dispose(); geometry.dispose(); material.dispose();
    },
  };
}
