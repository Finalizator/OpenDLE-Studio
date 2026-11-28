import * as THREE from 'three/webgpu';
import { cameraPosition, float, modelWorldMatrix, modelWorldMatrixInverse, positionLocal, positionWorld,
  screenUV, texture, uniform, vec2, vec3, vec4 } from 'three/tsl';
import { traceWaterRadianceNode } from './reference-water-radiance.js';
import { stillWaterDisplacedPosition, stillWaterSceneRays, stillWaterSceneComposite,
  clearwaterDisplacedPosition, clearwaterSceneOptics, clearwaterSceneComposite } from './reference-water-surface.js';

/**
 * Independent ray passes for one world-space brush face. The caller owns the
 * simulation, captured scene and geometry, and must update them before drawing.
 * The mesh using `material` must have the same transform as the mesh passed to
 * `renderRays`; both passes must use the same camera and viewport as the final draw.
 */
export function createReferenceWaterPasses(renderer, {
  kind, runtime, scene, frame, sky, shade, near = 0.001, far = 100000,
  maxLayers = 8, heightScale = 1, sun = new THREE.Vector3(0, 1, 0), metresPerUnit = 0.0254,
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
    !sun?.isVector3 || !Number.isFinite(sun.lengthSq()) || Math.abs(sun.lengthSq() - 1) > 0.0001) {
    throw new RangeError('Invalid water surface frame or optical settings');
  }
  const center = vec3(...frame.center), tangentU = vec3(...frame.tangentU), normal = vec3(...frame.normal);
  const tangentV = vec3(...frame.tangentV), extent = vec2(...frame.extent);
  const sunNode = uniform(sun), rippleCenter = uniform(new THREE.Vector2());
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
    const inputs = { optical: optics(), reflection: texture(targets[0].texture, screenUV),
      refraction: texture(targets[1].texture, screenUV), sky };
    material.outputNode = kind === 'still' ? stillWaterSceneComposite(inputs) : clearwaterSceneComposite({ ...inputs, far });
  } catch (error) {
    reflection.dispose(); refraction.dispose(); material.dispose();
    for (const target of targets) target.dispose();
    throw error;
  }
  const passScene = new THREE.Scene();
  const proxyGeometry = new THREE.BufferGeometry();
  const proxy = new THREE.Mesh(proxyGeometry, reflection);
  proxy.matrixAutoUpdate = false;
  proxy.frustumCulled = false;
  passScene.add(proxy);
  let disposed = false;
  return {
    material,
    setSun(value) {
      if (!value?.isVector3 || !Number.isFinite(value.lengthSq()) || Math.abs(value.lengthSq() - 1) > 0.0001) {
        throw new RangeError('Water sun direction must be normalized');
      }
      sunNode.value.copy(value);
    },
    renderRays(mesh, camera) {
      if (disposed) throw new Error('Water passes have been disposed');
      if (!mesh?.isMesh || !camera?.isCamera || !mesh.geometry) throw new TypeError('Water passes require a mesh and camera');
      const size = renderer.getDrawingBufferSize(new THREE.Vector2());
      const viewport = renderer.getViewport(new THREE.Vector4()), scissor = renderer.getScissor(new THREE.Vector4());
      const pixelRatio = renderer.getPixelRatio();
      const scissorTest = renderer.getScissorTest(), previousTarget = renderer.getRenderTarget();
      const previousColor = renderer.getClearColor(new THREE.Color()), previousAlpha = renderer.getClearAlpha();
      const autoClear = renderer.autoClear;
      const centerValue = runtime.rippleCenter;
      rippleCenter.value.set(centerValue[0], centerValue[1]);
      mesh.updateWorldMatrix(true, false);
      proxy.geometry = mesh.geometry;
      proxy.matrix.copy(mesh.matrixWorld);
      proxy.matrixWorldNeedsUpdate = true;
      try {
        renderer.autoClear = true;
        renderer.setClearColor(0, 0);
        for (const [index, pass] of [reflection, refraction].entries()) {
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
