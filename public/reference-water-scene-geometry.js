import * as THREE from 'three/webgpu';
import { buildWaterRayScene } from '../shared/reference-water-ray-scene.js';

function spritePositions(sprite, camera) {
  const material = sprite.material;
  if (!camera?.isCamera || !material || sprite.count !== 1 ||
      material.positionNode || material.rotationNode || material.scaleNode ||
      (material.isNodeMaterial && material.constructor.name !== 'SpriteNodeMaterial' && !material.isUprightSpriteMaterial)) {
    throw new Error('Water ray sprite needs a camera and a supported non-instanced sprite material');
  }
  camera.updateWorldMatrix(true, false);
  camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
  const origin = new THREE.Vector3().setFromMatrixPosition(sprite.matrixWorld);
  const scale = new THREE.Vector3().setFromMatrixScale(sprite.matrixWorld);
  if (camera.isPerspectiveCamera && material.sizeAttenuation === false) {
    scale.multiplyScalar(-origin.clone().applyMatrix4(camera.matrixWorldInverse).z);
  }
  const elements = camera.matrixWorld.elements;
  const right = new THREE.Vector3(elements[0], material.isUprightSpriteMaterial ? 0 : elements[1], elements[2]);
  if (right.lengthSq() < 1e-12) throw new RangeError('Water ray sprite camera has no horizontal right vector');
  right.normalize();
  const up = material.isUprightSpriteMaterial
    ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(elements[4], elements[5], elements[6]).normalize();
  const rotation = Number(material.rotation);
  if (![rotation, scale.x, scale.y, sprite.center.x, sprite.center.y].every(Number.isFinite)) {
    throw new RangeError('Water ray sprite contains invalid rotation, scale or center');
  }
  const cos = Math.cos(rotation), sin = Math.sin(rotation);
  return [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => {
    const x = (u - sprite.center.x) * scale.x, y = (v - sprite.center.y) * scale.y;
    return origin.clone().addScaledVector(right, cos * x - sin * y).addScaledVector(up, sin * x + cos * y).toArray();
  });
}

/**
 * Capture the current world-space triangles and their material identities.
 * The caller must rebuild after geometry, visibility, transforms or animation
 * changes. Non-mesh drawables are returned in `unsupported` for the caller to
 * handle; they are never silently represented as triangles.
 */
export function captureWaterRayScene(root, { include = () => true, leafSize = 4, camera = null } = {}) {
  if (!root?.isObject3D) throw new TypeError('Water ray scene root must be a Three object');
  if (typeof include !== 'function') throw new TypeError('Water ray scene include must be a function');
  root.updateWorldMatrix(true, true);
  const triangles = [], triangleSources = [], materials = [], materialIndices = new Map(), unsupported = [];
  const world = new THREE.Matrix4(), instance = new THREE.Matrix4(), point = new THREE.Vector3();
  function materialId(material) {
    if (!materialIndices.has(material)) {
      materialIndices.set(material, materials.length);
      materials.push(material);
    }
    return materialIndices.get(material);
  }
  root.traverseVisible(object => {
    if (!include(object)) return;
    if (object.isSprite && camera) {
      if (!object.material?.visible) return;
      const positions = spritePositions(object, camera), id = materialId(object.material);
      const uv = [[0, 0], [1, 0], [1, 1], [0, 1]];
      for (const vertices of [[0, 1, 2], [0, 2, 3]]) {
        triangles.push({ positions: vertices.map(index => positions[index]), uvs: vertices.map(index => uv[index]),
          material: id, side: object.material.side === THREE.FrontSide ? 1 : object.material.side === THREE.BackSide ? -1 : 0 });
        triangleSources.push({ object, geometry: object.geometry, material: object.material, vertices, sprite: true });
      }
      return;
    }
    if (object.isSprite || object.isPoints || object.isLine || object.isBatchedMesh) {
      unsupported.push(object);
      return;
    }
    if (!object.isMesh) return;
    const geometry = object.geometry, positions = geometry?.getAttribute('position');
    if (!positions || !object.material) throw new Error(`Mesh ${object.name || object.uuid} has no positions or material`);
    const index = geometry.getIndex(), uv = geometry.getAttribute('uv'), light = geometry.getAttribute('surfaceLight');
    const count = index?.count ?? positions.count;
    const drawStart = Math.max(0, geometry.drawRange.start);
    const drawEnd = Math.min(count, geometry.drawRange.start + geometry.drawRange.count);
    const groups = Array.isArray(object.material)
      ? geometry.groups.map(group => ({ start: Math.max(drawStart, group.start),
        end: Math.min(drawEnd, group.start + group.count), material: object.material[group.materialIndex] }))
      : [{ start: drawStart, end: drawEnd, material: object.material }];
    if (object.isSkinnedMesh) object.skeleton.update();
    const instances = object.isInstancedMesh ? object.count : 1;
    for (let instanceId = 0; instanceId < instances; instanceId++) {
      if (object.isInstancedMesh) {
        object.getMatrixAt(instanceId, instance);
        world.multiplyMatrices(object.matrixWorld, instance);
      } else world.copy(object.matrixWorld);
      const reversed = world.determinant() < 0;
      for (const group of groups) {
        const material = group.material;
        if (!material) throw new Error(`Mesh ${object.name || object.uuid} has a missing group material`);
        if (!material.visible) continue;
        if (material.map && !uv) throw new Error(`Textured mesh ${object.name || object.uuid} has no UV coordinates`);
        let side = material.side === THREE.FrontSide ? 1 : material.side === THREE.BackSide ? -1 : 0;
        if (reversed) side = -side;
        const id = materialId(material);
        for (let offset = group.start; offset + 2 < group.end; offset += 3) {
          const vertices = [0, 1, 2].map(n => index ? index.getX(offset + n) : offset + n);
          if (vertices.some(vertex => !Number.isInteger(vertex) || vertex < 0 || vertex >= positions.count)) {
            throw new RangeError(`Mesh ${object.name || object.uuid} has an invalid triangle index`);
          }
          triangles.push({
            positions: vertices.map(vertex => object.getVertexPosition(vertex, point).applyMatrix4(world).toArray()),
            uvs: vertices.map(vertex => uv ? [uv.getX(vertex), uv.getY(vertex)] : [0, 0]),
            light: vertices.map(vertex => light ? light.getX(vertex) : 1),
            material: id, side,
          });
          triangleSources.push({ object, geometry, material, vertices,
            instanceId: object.isInstancedMesh ? instanceId : null, offset });
        }
      }
    }
  });
  return { ...buildWaterRayScene(triangles, { leafSize }), root, camera, triangleSources, materials, unsupported };
}

/**
 * Update vertex positions and BVH bounds without re-sorting the tree. Rebuild
 * the capture when mesh topology, draw ranges, groups, visibility or material
 * assignments change; this operation is for transforms and vertex animation.
 */
export function refitWaterRayScene(scene) {
  if (!scene?.root?.isObject3D || !Array.isArray(scene.triangleSources)) throw new TypeError('Expected a captured water ray scene');
  scene.root.updateWorldMatrix(true, true);
  const instance = new THREE.Matrix4(), world = new THREE.Matrix4(), point = new THREE.Vector3();
  const prepared = new Map(), updated = new Float32Array(scene.triangleData);
  for (let i = 0; i < scene.triangleCount; i++) {
    const source = scene.triangleSources[scene.triangleIds[i]], object = source.object;
    if (!prepared.has(object)) {
      let parent = object;
      while (parent && parent !== scene.root) {
        if (!parent.visible) throw new Error('Water ray scene visibility changed; rebuild the capture');
        parent = parent.parent;
      }
      if (parent !== scene.root || !scene.root.visible || object.geometry !== source.geometry ||
          (source.instanceId !== null && source.instanceId >= object.count)) {
        throw new Error('Water ray scene topology or visibility changed; rebuild the capture');
      }
      if (object.isSkinnedMesh) object.skeleton.update();
      prepared.set(object, source.sprite ? spritePositions(object, scene.camera) : true);
    }
    if (source.sprite) {
      if (object.material !== source.material || !source.material.visible) {
        throw new Error('Water ray sprite material changed; rebuild the capture');
      }
      const positions = prepared.get(object), offset = i * 20;
      for (let vertex = 0; vertex < 3; vertex++) {
        const values = positions[source.vertices[vertex]];
        if (!values.every(value => Number.isFinite(Math.fround(value)))) throw new RangeError('Water ray vertex is outside float texture range');
        updated.set(values, offset + vertex * 4);
      }
      updated[offset + 16] = source.material.side === THREE.FrontSide ? 1 : source.material.side === THREE.BackSide ? -1 : 0;
      continue;
    }
    const geometry = source.geometry, index = geometry.getIndex(), uv = geometry.getAttribute('uv');
    const range = geometry.drawRange;
    const inGroup = Array.isArray(object.material)
      ? geometry.groups.some(group => object.material[group.materialIndex] === source.material &&
        source.offset >= group.start && source.offset + 3 <= group.start + group.count)
      : object.material === source.material;
    if (!source.material.visible || !inGroup || source.offset < range.start ||
        source.offset + 3 > range.start + range.count ||
        source.vertices.some((vertex, at) => (index ? index.getX(source.offset + at) : source.offset + at) !== vertex)) {
      throw new Error('Water ray scene topology or material changed; rebuild the capture');
    }
    if (source.material.map && !uv) throw new Error('Textured water ray mesh has no UV coordinates');
    if (source.instanceId !== null) {
      object.getMatrixAt(source.instanceId, instance);
      world.multiplyMatrices(object.matrixWorld, instance);
    } else world.copy(object.matrixWorld);
    let side = source.material.side === THREE.FrontSide ? 1 : source.material.side === THREE.BackSide ? -1 : 0;
    if (world.determinant() < 0) side = -side;
    const offset = i * 20, light = source.geometry.getAttribute('surfaceLight');
    for (let vertex = 0; vertex < 3; vertex++) {
      object.getVertexPosition(source.vertices[vertex], point).applyMatrix4(world);
      if (![point.x, point.y, point.z].every(value => Number.isFinite(Math.fround(value)))) {
        throw new RangeError('Water ray vertex is outside float texture range');
      }
      updated.set([point.x, point.y, point.z], offset + vertex * 4);
      const u = uv ? uv.getX(source.vertices[vertex]) : 0, v = uv ? uv.getY(source.vertices[vertex]) : 0;
      if (![u, v].every(value => Number.isFinite(Math.fround(value)))) throw new RangeError('Water ray UV is outside float texture range');
      if (vertex === 0) { updated[offset + 3] = u; updated[offset + 7] = v; }
      else if (vertex === 1) { updated[offset + 12] = u; updated[offset + 13] = v; }
      else { updated[offset + 14] = u; updated[offset + 15] = v; }
      const illumination = light ? light.getX(source.vertices[vertex]) : 1;
      if (!Number.isFinite(Math.fround(illumination))) throw new RangeError('Water ray light is outside float texture range');
      updated[offset + 17 + vertex] = illumination;
    }
    updated[offset + 16] = side;
  }
  const nodes = new Float32Array(scene.nodeData);
  for (let node = scene.nodeCount - 1; node >= 0; node--) {
    const offset = node * 12, count = nodes[offset + 7];
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    if (count) {
      for (let i = nodes[offset + 3]; i < nodes[offset + 3] + count; i++) {
        for (let vertex = 0; vertex < 3; vertex++) for (let axis = 0; axis < 3; axis++) {
          const value = updated[i * 20 + vertex * 4 + axis];
          min[axis] = Math.min(min[axis], value);
          max[axis] = Math.max(max[axis], value);
        }
      }
    } else {
      const left = node + 1, right = nodes[left * 12 + 8];
      for (const child of [left, right]) for (let axis = 0; axis < 3; axis++) {
        min[axis] = Math.min(min[axis], nodes[child * 12 + axis]);
        max[axis] = Math.max(max[axis], nodes[child * 12 + 4 + axis]);
      }
    }
    nodes.set(min, offset);
    nodes.set(max, offset + 4);
  }
  scene.triangleData.set(updated);
  scene.nodeData.set(nodes);
  return scene;
}
