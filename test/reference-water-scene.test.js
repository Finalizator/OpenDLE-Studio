import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import { createReferenceWaterScene } from '../public/reference-water-scene.js';
import { traceWaterRay } from '../shared/reference-water-ray-scene.js';

test('scene lifecycle refits moving geometry and rejects structural changes', () => {
  const root = new THREE.Group();
  const geometry = new THREE.PlaneGeometry(2, 2);
  const material = new THREE.MeshBasicMaterial();
  const mesh = new THREE.Mesh(geometry, material);
  root.add(mesh);
  const scene = createReferenceWaterScene(root, { maxTextureSize: 64 });
  assert.ok(traceWaterRay(scene.capture, [0, 0, 2], [0, 0, -1]));
  mesh.position.x = 5;
  scene.update();
  assert.equal(traceWaterRay(scene.capture, [0, 0, 2], [0, 0, -1]), null);
  assert.ok(traceWaterRay(scene.capture, [5, 0, 2], [0, 0, -1]));
  mesh.visible = false;
  assert.throws(() => scene.update(), /rebuild/i);
  scene.dispose();
  scene.dispose();
  assert.throws(() => scene.update(), /disposed/);
  geometry.dispose(); material.dispose();
});

test('scene requires an explicit filter for unsupported drawables', () => {
  const root = new THREE.Group(), sprite = new THREE.Sprite(new THREE.SpriteMaterial());
  root.add(sprite);
  assert.throws(() => createReferenceWaterScene(root), /Sprite/);
  const scene = createReferenceWaterScene(root, { include: object => object !== sprite });
  assert.equal(scene.capture.triangleCount, 0);
  scene.update(); scene.dispose(); sprite.material.dispose();
});

test('scene detects additions and newly visible geometry before refitting', () => {
  const root = new THREE.Group(), geometry = new THREE.PlaneGeometry();
  const material = new THREE.MeshBasicMaterial(), hidden = new THREE.Mesh(geometry, material);
  hidden.visible = false; root.add(hidden);
  const scene = createReferenceWaterScene(root);
  hidden.visible = true;
  assert.throws(() => scene.update(), /rebuild/);
  hidden.visible = false;
  const added = new THREE.Mesh(geometry, material); root.add(added);
  assert.throws(() => scene.update(), /rebuild/);
  root.remove(added);
  scene.update(); scene.dispose(); geometry.dispose(); material.dispose();
});

test('scene refuses filtered and alpha-tested materials before compiling ray shaders', () => {
  const root = new THREE.Group(), geometry = new THREE.PlaneGeometry();
  const map = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  map.minFilter = map.magFilter = THREE.LinearFilter;
  const material = new THREE.MeshBasicMaterial({ map, alphaTest: 0.1 });
  root.add(new THREE.Mesh(geometry, material));
  assert.throws(() => createReferenceWaterScene(root), /cannot yet combine linear filtering/);
  material.alphaTest = 0;
  const scene = createReferenceWaterScene(root);
  material.alphaTest = 0.1;
  assert.throws(() => scene.update(), /cannot yet combine linear filtering/);
  scene.dispose(); map.dispose(); geometry.dispose(); material.dispose();
});

test('separate ray passes can capture and update filtered alpha-tested materials', () => {
  const root = new THREE.Group(), geometry = new THREE.PlaneGeometry();
  const map = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  map.minFilter = map.magFilter = THREE.LinearFilter;
  const material = new THREE.MeshBasicMaterial({ map, alphaMap: map, alphaTest: 0.1 });
  root.add(new THREE.Mesh(geometry, material));
  assert.throws(() => createReferenceWaterScene(root, { opticalPasses: 'unknown' }), /pass mode/);
  const scene = createReferenceWaterScene(root, { opticalPasses: 'separate' });
  material.alphaTest = 0.5;
  assert.doesNotThrow(() => scene.update());
  scene.dispose(); map.dispose(); geometry.dispose(); material.dispose();
});
