import * as THREE from 'three/webgpu';
import { and, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, float, length, max, modelWorldMatrix,
  modelWorldMatrixInverse, positionLocal, positionWorld, select, screenUV, texture, uniform, vec2, vec3, vec4 } from 'three/tsl';
import { traceWaterRadianceNode } from './reference-water-radiance.js';
import { stillWaterDisplacedPosition, stillWaterSceneRays, stillWaterSceneComposite,
  clearwaterDisplacedPosition, clearwaterSceneOptics, clearwaterSceneComposite } from './reference-water-surface.js';

/**
 * How far along the refracted ray the screen is read, as a fraction of the distance used for the
 * reflected ray. A refracted ray is nearly perpendicular to the surface, so at the reflection's
 * distance the sample lands far below the level's floor; a short stretch keeps the picture under
 * the water where the eye expects it and still bends with the ripples.
 */
const SCREEN_REFRACTION_STRETCH = 0.18;

/**
 * Independent ray passes for one world-space brush face. The caller owns the
 * simulation, captured scene and geometry, and must update them before drawing.
 * The mesh using `material` must have the same transform as the mesh passed to
 * `renderRays`; both passes must use the same camera and viewport as the final draw.
 *
 * `screenSpaceReflections` replaces *both* rays with samples of `screen`, a picture of the level
 * with this surface hidden, so the water still shows what is under it and no ray pass is drawn at
 * all — that is what a machine short of frames needs, and `rayPasses` reports which mode the last
 * frame used. The screen holds the previous frame, so callers must draw it every frame and must not
 * include the water surfaces in it: the surface must never reflect itself.
 */
export function createReferenceWaterPasses(renderer, {
  kind, runtime, scene, frame, sky, shade, near = 0.001, far = 100000,
  maxLayers = 8, heightScale = 1, sun = new THREE.Vector3(0, 1, 0), metresPerUnit = 0.0254,
  screenSpaceReflections = false, screen = null,
} = {}) {
  if (!renderer?.isRenderer || !['still', 'clearwater'].includes(kind) || runtime?.kind !== kind ||
      !runtime.ripple?.isTexture || (kind === 'clearwater' && !runtime.spectrum?.isTexture) ||
      !scene?.rays || !scene?.materials || typeof sky !== 'function' || typeof shade !== 'function') {
    throw new TypeError('Water passes require a renderer, matching runtime, captured scene, sky and shading');
  }
  if (!frame || !['center', 'tangentU', 'normal', 'tangentV'].every(key =>
    Array.isArray(frame[key]) && frame[key].length === 3 && frame[key].every(Number.isFinite)) ||
    !Array.isArray(frame.extent) || frame.extent.length !== 2 ||
    frame.extent.some(value => !Number.isFinite(value) || value <= 0) ||
    !Number.isFinite(heightScale) || heightScale <= 0 || !Number.isFinite(metresPerUnit) || metresPerUnit <= 0 ||
    !Number.isFinite(near) || !Number.isFinite(far) || near <= 0 || far <= near ||
    !Number.isInteger(maxLayers) || maxLayers < 1 || maxLayers > 64 ||
    !Number.isInteger(runtime.size) || runtime.size < 2 ||
    !sun?.isVector3 || !Number.isFinite(sun.lengthSq()) || Math.abs(sun.lengthSq() - 1) > 0.0001 ||
    typeof screenSpaceReflections !== 'boolean') {
    throw new RangeError('Invalid water surface frame or optical settings');
  }
  if (screenSpaceReflections && !screen?.isTexture) {
    throw new TypeError('Screen-space reflections need a picture of the level without the water');
  }
  const center = vec3(...frame.center), tangentU = vec3(...frame.tangentU), normal = vec3(...frame.normal);
  const tangentV = vec3(...frame.tangentV), extent = vec2(...frame.extent);
  const sunNode = uniform(sun), rippleCenter = uniform(new THREE.Vector2()), ssrEnabled = uniform(screenSpaceReflections ? 1 : 0);
  const screenReady = uniform(0);
  const point = modelWorldMatrix.mul(vec4(positionLocal, 1)).xyz;
  const basis = { center, tangentU, normal, tangentV };
  const displaced = kind === 'still'
    ? stillWaterDisplacedPosition({ ...basis, position: point, extent, ripple: runtime.ripple, heightScale })
    : clearwaterDisplacedPosition({ ...basis, position: point, spectrum: runtime.spectrum, ripple: runtime.ripple,
      rippleCenter, metresPerUnit });
  const positionNode = modelWorldMatrixInverse.mul(vec4(displaced, 1)).xyz;
  const optics = () => kind === 'still'
    ? stillWaterSceneRays({ ...basis, extent, ripple: runtime.ripple, position: positionWorld, camera: cameraPosition })
    : clearwaterSceneOptics({ ...basis, spectrum: runtime.spectrum, ripple: runtime.ripple,
      position: positionWorld, camera: cameraPosition, rippleCenter, sun: sunNode, metresPerUnit, size: runtime.size });
  const targets = [0, 1].map(() => new THREE.RenderTarget(1, 1, {
    type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true,
  }));
  const makeMaterial = () => {
    const material = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, toneMapped: false });
    material.positionNode = positionNode;
    return material;
  };
  const reflection = makeMaterial(), refraction = makeMaterial(), material = makeMaterial();
  try {
    const reflected = optics(), refracted = optics();
    reflection.outputNode = traceWaterRadianceNode(scene.rays, scene.materials, positionWorld,
      reflected.reflectionRay, float(near), float(far), { maxLayers, shade });
    refraction.outputNode = traceWaterRadianceNode(scene.rays, scene.materials, positionWorld,
      refracted.refractionRay, float(near), float(far), {
        maxLayers, shade: kind === 'still' ? shade
          : (sample, hit, hitPoint, triangle) => refracted.volume(shade(sample, hit, hitPoint, triangle), hit.x),
      });
    const rayReflection = texture(targets[0].texture, screenUV);
    /**
     * Where a ray would land on screen, read as the level that was drawn there.
     *
     * The ray is sampled at a point `distance` along it rather than at its hit: the picture holds
     * the level from this camera, so the only pixel that can stand for "what that ray sees" is the
     * one the ray points at. Off screen (or before the first capture) the sample is transparent and
     * the composite falls back to the sky, exactly as a ray that hit nothing does.
     */
    const screenSample = (ray, distance) => {
      const projected = cameraProjectionMatrix.mul(cameraViewMatrix)
        .mul(vec4(positionWorld.add(ray.mul(distance)), 1));
      const uv = projected.xy.div(max(projected.w, float(0.0001))).mul(0.5).add(0.5);
      const visible = and(and(uv.x.greaterThanEqual(0), uv.x.lessThanEqual(1)),
        and(and(uv.y.greaterThanEqual(0), uv.y.lessThanEqual(1)),
          and(projected.w.greaterThan(0), screenReady.greaterThan(0.5))));
      const sampled = texture(screen, uv);
      // The composite adds the sky against this alpha, exactly as a traced ray adds it against its
      // remaining transmittance: a sample taken from the screen is a hit, so it leaves nothing over.
      return vec4(select(visible, sampled.rgb, vec3(0)), select(visible, float(0), float(1)));
    };
    const cameraDistance = max(length(cameraPosition.sub(positionWorld)), float(2));
    const screenReflection = screen?.isTexture ? screenSample(reflected.reflectionRay, cameraDistance.mul(0.5)) : null;
    // The refracted ray leaves the surface downwards and the level behind it is drawn where that
    // short stretch of it points, so the sample is taken much closer in than the reflection's: at
    // the reflection's distance a bent ray lands past the floor it should be reading, and the water
    // shows the far wall instead of the tiles under it.
    const screenRefraction = screen?.isTexture
      ? screenSample(refracted.refractionRay, cameraDistance.mul(SCREEN_REFRACTION_STRETCH)) : null;
    const useScreen = ssrEnabled.greaterThan(0.5);
    const inputs = { optical: optics(),
      reflection: screenReflection ? select(useScreen, screenReflection, rayReflection) : rayReflection,
      refraction: screenRefraction ? select(useScreen, screenRefraction, texture(targets[1].texture, screenUV))
        : texture(targets[1].texture, screenUV), sky };
    material.outputNode = kind === 'still' ? stillWaterSceneComposite(inputs) : clearwaterSceneComposite({ ...inputs, far });
  } catch (error) {
    reflection.dispose(); refraction.dispose(); material.dispose();
    for (const target of targets) target.dispose();
    throw error;
  }
  // How many ray passes the last frame drew, which is what a report needs to tell a frame that
  // traced both rays from one that read both from the screen.
  let lastRayPasses = 0;
  const scratchSize = new THREE.Vector2(), scratchViewport = new THREE.Vector4();
  const scratchScissor = new THREE.Vector4(), scratchColor = new THREE.Color();
  const passScene = new THREE.Scene();
  const proxyGeometry = new THREE.BufferGeometry();
  const proxy = new THREE.Mesh(proxyGeometry, reflection);
  proxy.matrixAutoUpdate = false;
  proxy.frustumCulled = false;
  passScene.add(proxy);
  let disposed = false;
  return {
    material,
    /** Turns the screen-space reflection on or off without rebuilding the graph. */
    setScreenSpaceReflections(value) {
      if (disposed) throw new Error('Water passes have been disposed');
      if (typeof value !== 'boolean') throw new TypeError('Screen-space reflections is a yes or no');
      if (value && !screen?.isTexture) {
        throw new TypeError('Screen-space reflections need a picture of the level without the water');
      }
      ssrEnabled.value = value ? 1 : 0;
    },
    /** False until the screen picture holds a drawn frame; before that the sky is reflected. */
    setScreenReady(value) {
      if (disposed) throw new Error('Water passes have been disposed');
      screenReady.value = value ? 1 : 0;
    },
    setSun(value) {
      if (disposed) throw new Error('Water passes have been disposed');
      if (!value?.isVector3 || !Number.isFinite(value.lengthSq()) || Math.abs(value.lengthSq() - 1) > 0.0001) {
        throw new RangeError('Water sun direction must be normalized');
      }
      sunNode.value.copy(value);
    },
    /** How many ray passes the last `renderRays` drew: 2 traced, 0 from the screen. */
    get rayPasses() {
      return lastRayPasses;
    },
    renderRays(mesh, camera) {
      if (disposed) throw new Error('Water passes have been disposed');
      if (!mesh?.isMesh || !camera?.isCamera || !mesh.geometry) throw new TypeError('Water passes require a mesh and camera');
      lastRayPasses = 0;
      // These are read and written every frame for every surface; allocating them here was a few
      // hundred short-lived objects a second on a map with a pool in view.
      const size = scratchSize, viewport = scratchViewport, scissor = scratchScissor;
      renderer.getDrawingBufferSize(size);
      renderer.getViewport(viewport); renderer.getScissor(scissor);
      const pixelRatio = renderer.getPixelRatio();
      const scissorTest = renderer.getScissorTest(), previousTarget = renderer.getRenderTarget();
      const previousColor = renderer.getClearColor(scratchColor), previousAlpha = renderer.getClearAlpha();
      const autoClear = renderer.autoClear;
      const centerValue = runtime.rippleCenter;
      rippleCenter.value.set(centerValue[0], centerValue[1]);
      // Both rays come from the screen in this mode, so there is nothing to trace and no pass to
      // draw: the whole point of the switch is that this frame costs one world pass instead of two
      // full-screen ray passes.
      if (ssrEnabled.value > 0.5) return lastRayPasses;
      mesh.updateWorldMatrix(true, false);
      proxy.geometry = mesh.geometry;
      proxy.matrix.copy(mesh.matrixWorld);
      proxy.matrixWorldNeedsUpdate = true;
      try {
        renderer.autoClear = true;
        renderer.setClearColor(0, 0);
        for (const [index, pass] of [reflection, refraction].entries()) {
          lastRayPasses++;
          const target = targets[index];
          if (target.width !== size.x || target.height !== size.y) target.setSize(size.x, size.y);
          target.viewport.copy(viewport).multiplyScalar(pixelRatio);
          target.scissor.copy(scissor).multiplyScalar(pixelRatio);
          target.scissorTest = scissorTest;
          proxy.material = pass;
          renderer.setRenderTarget(target);
          renderer.render(passScene, camera);
        }
      } finally {
        renderer.setRenderTarget(previousTarget);
        renderer.setClearColor(previousColor, previousAlpha);
        renderer.autoClear = autoClear;
      }
      return lastRayPasses;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      reflection.dispose(); refraction.dispose(); material.dispose();
      proxyGeometry.dispose();
      for (const target of targets) target.dispose();
    },
  };
}
