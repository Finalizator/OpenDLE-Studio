import { createWaterMaterialAtlas } from './reference-water-atlas.js';
import { createWaterRayTextures } from './reference-water-ray-scene.js';
import { captureWaterRayScene, refitWaterRayScene } from './reference-water-scene-geometry.js';
import { LinearFilter } from 'three/webgpu';

function validateSceneMaterialComplexity(materials, opticalPasses) {
  const linear = materials.some(material => [material.map, material.alphaMap].some(map => map?.minFilter === LinearFilter));
  if (opticalPasses === 'combined' && linear && materials.some(material => material.alphaTest > 0 || material.alphaMap)) {
    throw new Error('Water ray scene cannot yet combine linear filtering with alpha-tested or alpha-mapped materials');
  }
}

function sceneStructure(root, include) {
  const result = [];
  root.traverseVisible(object => {
    if (!include(object) || !(object.isMesh || object.isSprite || object.isPoints || object.isLine)) return;
    result.push(object);
    if (object.isSprite) result.push(object.material, object.material?.visible, object.material?.map,
      object.material?.alphaMap, object.material?.transparent, object.count);
    if (!object.isMesh) return;
    const geometry = object.geometry, material = object.material;
    result.push(geometry, geometry?.getAttribute('position')?.count, geometry?.getIndex()?.count,
      geometry?.drawRange.start, geometry?.drawRange.count, object.isInstancedMesh ? object.count : 1);
    const materials = Array.isArray(material) ? material : [material];
    result.push(materials.length);
    for (const entry of materials) result.push(entry, entry?.visible, entry?.map, entry?.alphaMap, entry?.transparent);
    result.push(geometry?.groups.length);
    for (const group of geometry?.groups ?? []) result.push(group.start, group.count, group.materialIndex);
  });
  return result;
}

/**
 * Capture a render scene for water rays. Call update after transforms,
 * animation, texture or material values change. Recreate it and rebuild
 * dependent material graphs if the topology, visibility or material layout
 * changes. The include predicate must exclude editor helpers and water meshes.
 * Use opticalPasses: 'separate' only when reflection and refraction are
 * compiled as independent material graphs, not together in one shader.
 */
export function createReferenceWaterScene(root, {
  include, leafSize = 4, maxTextureSize = 4096, camera = null, opticalPasses = 'combined',
} = {}) {
  if (!['combined', 'separate'].includes(opticalPasses)) throw new RangeError('Invalid water optical pass mode');
  const capture = captureWaterRayScene(root, { include, leafSize, camera });
  if (capture.unsupported.length) {
    const kinds = [...new Set(capture.unsupported.map(object => object.type))].join(', ');
    throw new Error(`Water rays cannot yet represent scene objects: ${kinds}`);
  }
  validateSceneMaterialComplexity(capture.materials, opticalPasses);
  const rays = createWaterRayTextures(capture, { width: Math.min(1024, maxTextureSize), maxTextureSize });
  let materials;
  try { materials = createWaterMaterialAtlas(capture.materials, { maxSize: maxTextureSize }); }
  catch (error) { rays.dispose(); throw error; }
  const predicate = include ?? (() => true), structure = sceneStructure(root, predicate);
  let disposed = false;
  return {
    capture, rays, materials,
    structureChanged() {
      if (disposed) throw new Error('The reference water scene has been disposed');
      const current = sceneStructure(root, predicate);
      return current.length !== structure.length || current.some((value, index) => value !== structure[index]);
    },
    update() {
      if (disposed) throw new Error('The reference water scene has been disposed');
      if (this.structureChanged()) {
        throw new Error('Water ray scene structure changed; rebuild the capture');
      }
      validateSceneMaterialComplexity(capture.materials, opticalPasses);
      refitWaterRayScene(capture);
      materials.update();
      rays.update(capture);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      rays.dispose();
      materials.dispose();
    },
  };
}
