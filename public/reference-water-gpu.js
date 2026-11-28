/*
 * Spectrum and ripple passes adapted from Clearwater and ThreeJS-water.
 * Copyright (c) 2026 Lumaris and (c) 2021 Martin Renou.
 * See Docs/licenses/clearwater.txt and Docs/licenses/threejs-water.txt.
 */
import * as THREE from 'three/webgpu';
import { abs, cos, dFdx, dFdy, dot, float, floor, instanceIndex, ivec2, length, max, min, mix, mod, normalize, refract, sin, smoothstep, sqrt, step, texture, textureLoad, uniform, uv, varying, vec2, vec3, vec4 } from 'three/tsl';
import { CLEARWATER_PATCH, CLEARWATER_SIZE, clearwaterSpectrum } from '/shared/reference-water-simulation.js';
import { sampleWaterFieldLevel } from './reference-water-sampling.js';

const TAU = Math.PI * 2;

function complexMultiply(a, b) {
  return vec2(a.x.mul(b.x).sub(a.y.mul(b.y)), a.x.mul(b.y).add(a.y.mul(b.x)));
}

/**
 * Reference ripple equations as GPU ping-pong passes. A drop uses normalized UV
 * coordinates; for StillWater its centre is in the reference's [-1, 1] space.
 */
export function createReferenceRippleGPU(renderer, { kind, size = 256, extent = 7 } = {}) {
  if (!['still', 'clearwater'].includes(kind)) throw new Error(`Unknown ripple simulation: ${kind}`);
  if (!Number.isInteger(size) || size < 2 || !Number.isFinite(extent) || extent <= 0) {
    throw new RangeError('Ripples need a grid of at least two cells and positive extent');
  }

  const half = !floatTargetsAvailable(renderer) || !floatFilteringAvailable(renderer);
  const buffers = [target(size, false, half), target(size, false, half)], normalTarget = target(size, false, half);
  for (const buffer of buffers) {
    buffer.texture.wrapS = buffer.texture.wrapT = THREE.ClampToEdgeWrapping;
    buffer.texture.minFilter = buffer.texture.magFilter = THREE.LinearFilter;
  }
  normalTarget.texture.wrapS = normalTarget.texture.wrapT = THREE.ClampToEdgeWrapping;
  normalTarget.texture.minFilter = normalTarget.texture.magFilter = THREE.LinearFilter;
  const shift = uniform(new THREE.Vector2()), drop = uniform(new THREE.Vector4());
  const point = uv(), pixel = 1 / size;
  const read = (buffer, position) => texture(buffer.texture, vec2(position.x, float(1).sub(position.y)));
  const updateMaterials = [], normalMaterials = [], dropMaterials = [];
  for (const buffer of buffers) {
    const position = kind === 'clearwater' ? point.add(shift) : point;
    const current = read(buffer, position);
    const left = read(buffer, position.sub(vec2(pixel, 0))).r;
    const right = read(buffer, position.add(vec2(pixel, 0))).r;
    const down = read(buffer, position.sub(vec2(0, pixel))).r;
    const up = read(buffer, position.add(vec2(0, pixel))).r;
    const average = left.add(right).add(down).add(up).mul(0.25);
    const velocity = current.g.add(average.sub(current.r).mul(kind === 'still' ? 2 : 0.9))
      .mul(kind === 'still' ? 0.995 : 0.9955);
    let height = current.r.add(velocity);
    let nextVelocity = velocity;
    if (kind === 'clearwater') {
      const distance = length(point.sub(drop.xy));
      const dropAmount = float(0.5).add(cos(distance.div(drop.z).mul(3.14159)).mul(0.5))
        .mul(step(distance, drop.z)).mul(drop.w);
      height = height.mul(0.9985).sub(dropAmount);
      const edge = min(min(point.x, float(1).sub(point.x)), min(point.y, float(1).sub(point.y)));
      const attenuation = mix(float(0.9), float(1), smoothstep(0, 0.06, edge));
      const inside = step(0, position.x).mul(step(position.x, 1)).mul(step(0, position.y)).mul(step(position.y, 1));
      height = height.mul(attenuation).mul(inside);
      nextVelocity = nextVelocity.mul(attenuation).mul(inside);
    }
    updateMaterials.push(material(vec4(height, nextVelocity, 0, 1)));
    const c = read(buffer, point);
    const hx = read(buffer, point.add(vec2(pixel, 0))).r.sub(c.r);
    const hz = read(buffer, point.add(vec2(0, pixel))).r.sub(c.r);
    if (kind === 'still') {
      const normal = normalize(vec3(hx.negate(), pixel, hz.negate()));
      normalMaterials.push(material(vec4(c.rg, normal.x, normal.z)));
      const d = max(float(0), float(1).sub(length(point.sub(drop.xy.mul(0.5).add(0.5))).div(drop.z)));
      const amount = float(0.5).sub(cos(d.mul(Math.PI)).mul(0.5)).mul(drop.w);
      dropMaterials.push(material(vec4(c.r.add(amount), c.gba)));
    } else {
      const left = read(buffer, point.sub(vec2(pixel, 0))).r;
      const down = read(buffer, point.sub(vec2(0, pixel))).r;
      const texel = extent / size;
      normalMaterials.push(material(vec4(c.r, hx.add(c.r.sub(left)).div(2 * texel),
        hz.add(c.r.sub(down)).div(2 * texel), left.add(down).add(hx).add(hz).sub(c.r.mul(2)).div(texel * texel))));
    }
  }
  const zero = material(vec4(0));
  const geometry = new THREE.PlaneGeometry(2, 2), scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  const quad = new THREE.Mesh(geometry, zero);
  quad.frustumCulled = false;
  scene.add(quad);
  const viewport = new THREE.Vector4(), scissor = new THREE.Vector4();
  let source = 0, initialized = false, disposed = false;

  function draw(pass, destination) {
    quad.material = pass;
    renderer.setRenderTarget(destination);
    renderer.render(scene, camera);
  }
  function withState(operation) {
    if (disposed) throw new Error('The ripple simulation has been disposed');
    const previousTarget = renderer.getRenderTarget(), autoClear = renderer.autoClear;
    const scissorTest = renderer.getScissorTest();
    renderer.getViewport(viewport);
    renderer.getScissor(scissor);
    try {
      renderer.autoClear = false;
      renderer.setScissorTest(false);
      if (!initialized) {
        draw(zero, buffers[0]);
        draw(zero, buffers[1]);
        draw(zero, normalTarget);
        initialized = true;
      }
      operation();
    } finally {
      renderer.setRenderTarget(previousTarget);
      renderer.setViewport(viewport);
      renderer.setScissor(scissor);
      renderer.setScissorTest(scissorTest);
      renderer.autoClear = autoClear;
    }
  }
  function swap(pass) {
    draw(pass[source], buffers[1 - source]);
    source = 1 - source;
  }
  return {
    texture: normalTarget.texture,
    target: normalTarget,
    addDrop(x, y, radius, strength) {
      if (kind !== 'still') throw new Error('Clearwater drops are applied during step');
      if (![x, y, radius, strength].every(Number.isFinite) || radius <= 0) throw new RangeError('Invalid ripple drop');
      withState(() => { drop.value.set(x, y, radius, strength); swap(dropMaterials); });
    },
    step({ offset = [0, 0], disturbance = null } = {}) {
      if (!Array.isArray(offset) || offset.length !== 2 || !offset.every(Number.isFinite) ||
          (disturbance !== null && (!Array.isArray(disturbance) || disturbance.length !== 4 ||
            !disturbance.every(Number.isFinite) || disturbance[2] <= 0))) throw new RangeError('Invalid ripple shift or drop');
      if (kind === 'still' && (disturbance || offset.some(value => value !== 0))) {
        throw new Error('StillWater does not support a shifted ripple field');
      }
      withState(() => {
        shift.value.set(...offset);
        drop.value.set(...(disturbance || [0, 0, 1, 0]));
        swap(updateMaterials);
        draw(normalMaterials[source], normalTarget);
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const buffer of buffers) buffer.dispose();
      normalTarget.dispose();
      for (const pass of [...updateMaterials, ...normalMaterials, ...dropMaterials, zero]) pass.dispose();
      geometry.dispose();
    },
  };
}

function floatTargetsAvailable(renderer) {
  if (renderer.backend.isWebGPUBackend) return true;
  if (renderer.backend.isWebGLBackend) {
    const gl = renderer.backend.getContext();
    if (gl.getExtension('EXT_color_buffer_float')) return true;
    if (gl.getExtension('EXT_color_buffer_half_float')) return false;
    throw new Error('Reference water requires floating-point render targets (EXT_color_buffer_float or EXT_color_buffer_half_float)');
  }
  throw new Error('The water simulation needs a WebGPU or WebGL 2 renderer');
}

function floatFilteringAvailable(renderer) {
  if (renderer.backend.isWebGPUBackend) return renderer.hasFeature('float32-filterable');
  if (renderer.backend.isWebGLBackend) return Boolean(renderer.backend.getContext().getExtension('OES_texture_float_linear'));
  throw new Error('The water simulation needs a WebGPU or WebGL 2 renderer');
}

function target(size, filtered = false, half = filtered) {
  const result = new THREE.RenderTarget(size, size, {
    type: half ? THREE.HalfFloatType : THREE.FloatType,
    format: THREE.RGBAFormat,
    minFilter: filtered ? THREE.LinearMipmapLinearFilter : THREE.NearestFilter,
    magFilter: filtered ? THREE.LinearFilter : THREE.NearestFilter,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: filtered,
  });
  result.texture.generateMipmaps = filtered;
  return result;
}

function material(output) {
  const result = new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, toneMapped: false });
  result.outputNode = output;
  return result;
}

/**
 * Clearwater's 256x256 spectrum, 16 Stockham passes and slope-moment resolve,
 * expressed as node materials so the same passes run on WebGPU and WebGL 2.
 */
export function createClearwaterGPU(renderer, { size = CLEARWATER_SIZE, patch = CLEARWATER_PATCH } = {}) {
  const initial = new THREE.DataTexture(clearwaterSpectrum(size, patch), size, size, THREE.RGBAFormat, THREE.FloatType);
  initial.minFilter = initial.magFilter = THREE.NearestFilter;
  initial.needsUpdate = true;
  const half = !floatTargetsAvailable(renderer);
  const buffers = [target(size, false, half), target(size, false, half)], surface = target(size, true);
  // The graph uses bottom-up UVs; render-target loads need the opposite row on both
  // backends (WebGL's TextureNode adds its own flip; WebGPU uses top-down texels).
  const loadBuffer = (buffer, index) => textureLoad(buffer.texture,
    ivec2(index.x, float(size - 1).sub(index.y)));
  const time = uniform(0);
  const coordinate = floor(uv().mul(size));
  const waveIndex = coordinate.sub(step(size / 2, coordinate).mul(size));
  const wave = waveIndex.mul(TAU / patch);
  const magnitude = length(wave);
  const frequency = floor(sqrt(magnitude.mul(9.81).add(magnitude.mul(magnitude).mul(magnitude).mul(7.4e-5)))
    .div(TAU / 60)).mul(TAU / 60);
  const phase = frequency.mul(time);
  const seed = textureLoad(initial, ivec2(coordinate));
  const height = complexMultiply(seed.xy, vec2(cos(phase), sin(phase)))
    .add(complexMultiply(seed.zw, vec2(cos(phase), sin(phase).negate())));
  const spectrum = material(vec4(height.mul(float(1).sub(wave.x)), wave.y.mul(height.y).negate(), wave.y.mul(height.x)));
  const passes = [];
  let source = 0;
  for (const horizontal of [true, false]) for (let stride = 1; stride < size; stride *= 2) {
    const axis = horizontal ? coordinate.x : coordinate.y;
    const k = mod(axis, stride);
    const index = floor(axis.div(2 * stride)).mul(stride).add(k);
    const a = horizontal ? ivec2(index, coordinate.y) : ivec2(coordinate.x, index);
    const b = horizontal ? ivec2(index.add(size / 2), coordinate.y) : ivec2(coordinate.x, index.add(size / 2));
    const first = loadBuffer(buffers[source], a);
    const second = loadBuffer(buffers[source], b);
    const angle = k.mul(Math.PI / stride);
    const rotation = vec2(cos(angle), sin(angle));
    const rotated = vec4(complexMultiply(rotation, second.xy), complexMultiply(rotation, second.zw));
    const signed = mix(float(1), float(-1), step(stride, mod(axis, 2 * stride)));
    passes.push({ material: material(first.add(rotated.mul(signed))), destination: buffers[1 - source] });
    source = 1 - source;
  }
  const resolved = loadBuffer(buffers[source], ivec2(coordinate));
  const slopes = resolved.yz;
  const resolve = material(vec4(resolved.x, slopes, dot(slopes, slopes)));
  const geometry = new THREE.PlaneGeometry(2, 2);
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  const quad = new THREE.Mesh(geometry, spectrum);
  quad.frustumCulled = false;
  scene.add(quad);
  const viewport = new THREE.Vector4(), scissor = new THREE.Vector4();
  let disposed = false;

  function draw(passMaterial, destination) {
    quad.material = passMaterial;
    renderer.setRenderTarget(destination);
    renderer.render(scene, camera);
  }

  return {
    texture: surface.texture,
    target: surface,
    update(seconds, { stages = passes.length, resolveSurface = true } = {}) {
      if (disposed) throw new Error('The Clearwater simulation has been disposed');
      if (!Number.isFinite(seconds)) throw new RangeError('Ocean time must be finite');
      if (!Number.isInteger(stages) || stages < 0 || stages > passes.length) throw new RangeError('Invalid FFT stage count');
      if (resolveSurface && stages !== passes.length) throw new RangeError('A partial FFT cannot be resolved');
      const previousTarget = renderer.getRenderTarget();
      const autoClear = renderer.autoClear;
      const scissorTest = renderer.getScissorTest();
      renderer.getViewport(viewport);
      renderer.getScissor(scissor);
      try {
        time.value = seconds;
        renderer.autoClear = false;
        renderer.setScissorTest(false);
        draw(spectrum, buffers[0]);
        for (let index = 0; index < stages; index++) draw(passes[index].material, passes[index].destination);
        if (resolveSurface) draw(resolve, surface);
        return resolveSurface ? surface : buffers[stages % 2];
      } finally {
        renderer.setRenderTarget(previousTarget);
        renderer.setViewport(viewport);
        renderer.setScissor(scissor);
        renderer.setScissorTest(scissorTest);
        renderer.autoClear = autoClear;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      initial.dispose();
      for (const buffer of buffers) buffer.dispose();
      surface.dispose();
      spectrum.dispose();
      resolve.dispose();
      for (const pass of passes) pass.material.dispose();
      geometry.dispose();
    },
  };
}

/** Clearwater's refracted 3x3 grid and per-channel dispersive caustics. */
export function createClearwaterCausticsGPU(renderer, surfaceTexture, { size = 1024, grid = 256, patch = CLEARWATER_PATCH, depth = 1.6 } = {}) {
  if (!surfaceTexture?.isTexture || !Number.isInteger(size) || size < 2 || !Number.isInteger(grid) || grid < 1 ||
      !Number.isFinite(patch) || patch <= 0 || !Number.isFinite(depth) || depth <= 0) {
    throw new RangeError('Caustics need a texture, positive grid, resolution, patch and depth');
  }
  floatTargetsAvailable(renderer);
  const destination = target(size, true);
  const sun = uniform(new THREE.Vector3(0, 1, 0));
  const shift = uniform(new THREE.Vector2());
  const sourceUV = uv(), wave = sampleWaterFieldLevel(surfaceTexture, sourceUV, 0);
  const normal = normalize(vec3(wave.y.negate(), 1, wave.z.negate()));
  const start = vec3(sourceUV.x.mul(patch), wave.x, sourceUV.y.mul(patch));
  const index = float(instanceIndex);
  const offset = vec2(mod(index, 3).sub(1), floor(index.div(3)).sub(1));
  const source = varying(sourceUV.mul(patch));
  const dx = dFdx(source), dy = dFdy(source);
  const intensity = min(abs(dx.x.mul(dy.y).sub(dx.y.mul(dy.x))).mul((size / patch) ** 2), 40);
  const materials = [1.3315, 1.3335, 1.3365].map((ior, channel) => {
    const ray = refract(sun.negate(), normal, 1 / ior);
    const point = start.add(ray.mul(float(-depth).sub(wave.x).div(ray.y)));
    const projected = point.xz.sub(shift).div(patch).add(offset);
    const mask = channel === 0 ? vec3(1, 0, 0) : channel === 1 ? vec3(0, 1, 0) : vec3(0, 0, 1);
    const result = material(vec4(mask.mul(intensity), 0));
    result.vertexNode = vec4(projected.mul(2).sub(1), 0, 1);
    result.transparent = true;
    result.blending = THREE.CustomBlending;
    result.blendSrc = THREE.OneFactor;
    result.blendDst = THREE.OneFactor;
    result.side = THREE.DoubleSide;
    return result;
  });
  const geometry = new THREE.PlaneGeometry(1, 1, grid, grid), scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  const mesh = new THREE.InstancedMesh(geometry, materials[0], 9);
  mesh.frustumCulled = false;
  scene.add(mesh);
  const viewport = new THREE.Vector4(), scissor = new THREE.Vector4(), clearColor = new THREE.Color();
  let disposed = false;
  return {
    texture: destination.texture,
    target: destination,
    shift,
    update(direction) {
      if (disposed) throw new Error('The Clearwater caustics have been disposed');
      if (!Array.isArray(direction) || direction.length !== 3 || !direction.every(Number.isFinite) ||
          Math.abs(Math.hypot(...direction) - 1) > 1e-4 || direction[1] <= 0) {
        throw new RangeError('Caustics need a normalized sun direction above the horizon');
      }
      sun.value.set(...direction);
      const sinIncident = Math.sqrt(Math.max(0, 1 - direction[1] ** 2));
      const sinTransmitted = sinIncident / 1.3335;
      const tangent = sinTransmitted / Math.sqrt(1 - sinTransmitted ** 2);
      const horizontal = Math.hypot(direction[0], direction[2]) || 1;
      shift.value.set(-direction[0] / horizontal * depth * tangent, -direction[2] / horizontal * depth * tangent);
      const previousTarget = renderer.getRenderTarget(), autoClear = renderer.autoClear;
      const scissorTest = renderer.getScissorTest(), alpha = renderer.getClearAlpha();
      renderer.getViewport(viewport);
      renderer.getScissor(scissor);
      renderer.getClearColor(clearColor);
      try {
        renderer.setScissorTest(false);
        renderer.setRenderTarget(destination);
        renderer.setClearColor(0x000000, 0);
        renderer.clear();
        renderer.autoClear = false;
        for (const pass of materials) {
          mesh.material = pass;
          renderer.render(scene, camera);
        }
      } finally {
        renderer.setRenderTarget(previousTarget);
        renderer.setViewport(viewport);
        renderer.setScissor(scissor);
        renderer.setScissorTest(scissorTest);
        renderer.setClearColor(clearColor, alpha);
        renderer.autoClear = autoClear;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      destination.dispose();
      geometry.dispose();
      for (const pass of materials) pass.dispose();
      mesh.dispose();
    },
  };
}
