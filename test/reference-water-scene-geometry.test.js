import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import { captureWaterRayScene, refitWaterRayScene } from '../public/reference-water-scene-geometry.js';
import { traceWaterRay } from '../shared/reference-water-ray-scene.js';

test('captures transformed indexed geometry, material groups and visibility', () => {
  const root = new THREE.Group();
  const geometry = new THREE.PlaneGeometry(2, 2);
  geometry.setAttribute('surfaceLight', new THREE.Float32BufferAttribute([0.25, 0.5, 0.75, 1], 1));
  geometry.clearGroups();
  geometry.addGroup(0, 3, 0);
  geometry.addGroup(3, 3, 1);
  const materials = [new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial()];
  const mesh = new THREE.Mesh(geometry, materials);
  mesh.position.set(3, 4, 5);
  root.add(mesh);
  const hidden = new THREE.Mesh(geometry, materials);
  hidden.visible = false;
  root.add(hidden);
  const captured = captureWaterRayScene(root, { leafSize: 1 });
  assert.equal(captured.triangleCount, 2);
  assert.deepEqual(captured.materials, materials);
  for (const origin of [[3.5, 4.5, 9], [2.5, 3.5, 9]]) {
    const direction = [0, 0, -1];
    const hit = traceWaterRay(captured, origin, direction);
    const raycaster = new THREE.Raycaster(new THREE.Vector3(...origin), new THREE.Vector3(...direction));
    const expected = raycaster.intersectObject(mesh)[0];
    assert.ok(expected && hit);
    assert.equal(hit.distance, expected.distance);
    assert.equal(captured.materials[hit.material], materials[expected.face.materialIndex]);
    assert.equal(captured.triangleSources[hit.triangle].object, mesh);
    assert.equal(captured.triangleSources[hit.triangle].offset, expected.faceIndex * 3);
    assert.ok(Math.abs(hit.uv[0] - expected.uv.x) < 1e-6);
    assert.ok(Math.abs(hit.uv[1] - expected.uv.y) < 1e-6);
    const weights = expected.barycoord;
    const attribute = geometry.getAttribute('surfaceLight');
    const expectedLight = attribute.getX(expected.face.a) * weights.x + attribute.getX(expected.face.b) * weights.y +
      attribute.getX(expected.face.c) * weights.z;
    assert.ok(Math.abs(hit.light - expectedLight) < 1e-6);
  }
  geometry.dispose(); materials.forEach(material => material.dispose());
});

test('captures instances, reflected transforms, draw ranges and reports non-mesh drawables', () => {
  const root = new THREE.Group(), geometry = new THREE.PlaneGeometry(2, 2);
  geometry.setDrawRange(0, 3);
  const material = new THREE.MeshBasicMaterial({ side: THREE.FrontSide });
  const mesh = new THREE.InstancedMesh(geometry, material, 2);
  mesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, 2));
  mesh.setMatrixAt(1, new THREE.Matrix4().makeTranslation(5, 0, 2).scale(new THREE.Vector3(-1, 1, 1)));
  root.add(mesh);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial());
  root.add(sprite);
  const captured = captureWaterRayScene(root);
  assert.equal(captured.triangleCount, 2);
  assert.deepEqual(captured.unsupported, [sprite]);
  const first = traceWaterRay(captured, [0.5, 0.5, 4], [0, 0, -1]);
  const second = traceWaterRay(captured, [4.5, 0.5, 4], [0, 0, -1]);
  assert.equal(captured.triangleSources[first.triangle].instanceId, 0);
  assert.equal(captured.triangleSources[second.triangle].instanceId, 1);
  assert.equal(traceWaterRay(captured, [4.5, 0.5, 0], [0, 0, 1]), null);
  assert.equal(captureWaterRayScene(root, { include: object => object !== mesh }).triangleCount, 0);
  geometry.dispose(); material.dispose(); sprite.material.dispose();
});

test('captures and refits camera-facing sprites like Three raycasting', () => {
  const root = new THREE.Group(), group = new THREE.Group();
  const material = new THREE.SpriteMaterial({ rotation: 0.3, sizeAttenuation: false });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(2, 1.5, 1); sprite.center.set(0.3, 0.4);
  group.position.set(1, 0.5, -4); group.add(sprite); root.add(group);
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.set(2, 3, 5); camera.lookAt(1, 0, -4);
  root.updateMatrixWorld(true); camera.updateMatrixWorld(true);
  const captured = captureWaterRayScene(root, { camera, leafSize: 1 });
  assert.equal(captured.triangleCount, 2);
  const verify = () => {
    root.updateMatrixWorld(true); camera.updateMatrixWorld(true);
    const origin = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    let hits = 0;
    for (let x = -1; x <= 1; x += 0.2) for (let y = -1; y <= 1; y += 0.2) {
      const direction = new THREE.Vector3(x, y, -1).unproject(camera).sub(origin).normalize();
      const raycaster = new THREE.Raycaster(origin, direction); raycaster.camera = camera;
      const expected = raycaster.intersectObject(sprite)[0];
      const actual = traceWaterRay(captured, origin.toArray(), direction.toArray());
      assert.equal(Boolean(actual), Boolean(expected));
      if (expected) {
        hits++;
        assert.ok(Math.abs(actual.distance - expected.distance) < 1e-5);
        assert.ok(Math.abs(actual.uv[0] - expected.uv.x) < 1e-5);
        assert.ok(Math.abs(actual.uv[1] - expected.uv.y) < 1e-5);
      }
    }
    assert.ok(hits > 0);
  };
  verify();
  camera.position.set(-1, 2, 4); camera.lookAt(1, 0, -4);
  material.rotation = -0.5; sprite.center.set(0.6, 0.7);
  group.position.x = -1; refitWaterRayScene(captured);
  verify();
  material.dispose();
});

test('upright sprite capture follows camera yaw without following pitch', () => {
  class Upright extends THREE.SpriteNodeMaterial {
    get isUprightSpriteMaterial() { return true; }
  }
  const root = new THREE.Group(), material = new Upright();
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(4, 6, 1); sprite.position.set(1, 2, 3); root.add(sprite);
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(8, 9, 10); camera.lookAt(sprite.position);
  const captured = captureWaterRayScene(root, { camera });
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).setY(0).normalize();
  const front = new THREE.Vector3(-right.z, 0, right.x);
  const origin = sprite.position.clone().addScaledVector(right, 1).add(new THREE.Vector3(0, 1, 0)).addScaledVector(front, 10);
  const hit = traceWaterRay(captured, origin.toArray(), front.clone().negate().toArray());
  assert.ok(hit);
  assert.ok(Math.abs(hit.uv[0] - 0.75) < 1e-6);
  assert.ok(Math.abs(hit.uv[1] - (0.5 + 1 / 6)) < 1e-6);
  material.dispose();
});

test('unsupported sprite materials and instance counts fail explicitly', () => {
  class UnknownSprite extends THREE.SpriteNodeMaterial {}
  const root = new THREE.Group(), camera = new THREE.PerspectiveCamera(), material = new UnknownSprite();
  const sprite = new THREE.Sprite(material); root.add(sprite);
  assert.throws(() => captureWaterRayScene(root, { camera }), /supported non-instanced/);
  const standard = new THREE.SpriteMaterial(); sprite.material = standard; sprite.count = 2;
  assert.throws(() => captureWaterRayScene(root, { camera }), /supported non-instanced/);
  material.dispose(); standard.dispose();
});

test('reports malformed visible geometry instead of silently omitting it', () => {
  const root = new THREE.Group();
  const geometry = new THREE.PlaneGeometry();
  geometry.deleteAttribute('uv');
  const material = new THREE.MeshBasicMaterial({ map: new THREE.Texture() });
  root.add(new THREE.Mesh(geometry, material));
  assert.throws(() => captureWaterRayScene(root), /no UV coordinates/);
  geometry.dispose(); material.map.dispose(); material.dispose();
});

test('captures morphed positions and matches Three on oblique rays through transformed meshes', () => {
  const root = new THREE.Group(), geometry = new THREE.BoxGeometry(2, 2, 2);
  const position = geometry.getAttribute('position');
  const morph = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) {
    morph[i * 3] = position.getX(i) * 2;
    morph[i * 3 + 1] = position.getY(i);
    morph[i * 3 + 2] = position.getZ(i);
  }
  geometry.morphAttributes.position = [new THREE.Float32BufferAttribute(morph, 3)];
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.morphTargetInfluences[0] = 0.5;
  mesh.position.set(1, -2, 3);
  mesh.rotation.set(0.3, 0.5, 0.2);
  mesh.scale.set(-1.3, 0.8, 1.1);
  root.add(mesh);
  const captured = captureWaterRayScene(root);
  let hits = 0;
  for (let x = -4; x <= 6; x += 0.5) {
    for (let y = -6; y <= 2; y += 0.5) {
      const origin = new THREE.Vector3(x, y, 10), direction = new THREE.Vector3(0.1, 0.07, -1).normalize();
      const expected = new THREE.Raycaster(origin, direction).intersectObject(mesh)[0];
      const actual = traceWaterRay(captured, origin.toArray(), direction.toArray());
      assert.equal(Boolean(actual), Boolean(expected));
      if (expected) {
        hits++;
        assert.ok(Math.abs(actual.distance - expected.distance) < 1e-5);
        assert.ok(Math.abs(actual.uv[0] - expected.uv.x) < 1e-5);
        assert.ok(Math.abs(actual.uv[1] - expected.uv.y) < 1e-5);
      }
    }
  }
  assert.ok(hits > 0);
  geometry.dispose(); material.dispose();
});

test('refits animated and reflected instances without changing triangle identities', () => {
  const root = new THREE.Group(), geometry = new THREE.PlaneGeometry(2, 2);
  const material = new THREE.MeshBasicMaterial({ side: THREE.FrontSide });
  const mesh = new THREE.InstancedMesh(geometry, material, 2);
  mesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, 2));
  mesh.setMatrixAt(1, new THREE.Matrix4().makeTranslation(4, 0, 2));
  root.add(mesh);
  const captured = captureWaterRayScene(root, { leafSize: 1 });
  const before = traceWaterRay(captured, [0.5, 0.5, 8], [0, 0, -1]);
  root.position.z = 3;
  mesh.setMatrixAt(0, new THREE.Matrix4().makeScale(-1, 1, 1));
  refitWaterRayScene(captured);
  const after = traceWaterRay(captured, [-0.5, 0.5, 8], [0, 0, -1]);
  assert.equal(after.triangle, before.triangle);
  assert.equal(after.distance, 5);
  assert.equal(traceWaterRay(captured, [4.5, 0.5, 8], [0, 0, -1]).distance, 3);
  assert.equal(traceWaterRay(captured, [-0.5, 0.5, 0], [0, 0, 1]), null);
  mesh.visible = false;
  const nodes = captured.nodeData.slice();
  assert.throws(() => refitWaterRayScene(captured), /rebuild/);
  assert.deepEqual(captured.nodeData, nodes);
  geometry.dispose(); material.dispose();
});

test('refits changed UV and light attributes and rejects hidden ancestors or replaced materials', () => {
  const root = new THREE.Group(), group = new THREE.Group(), geometry = new THREE.PlaneGeometry(2, 2);
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geometry, material);
  root.add(group); group.add(mesh);
  const captured = captureWaterRayScene(root);
  const uv = geometry.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.3, 0.7);
  geometry.setAttribute('surfaceLight', new THREE.Float32BufferAttribute([0.4, 0.4, 0.4, 0.4], 1));
  refitWaterRayScene(captured);
  const hit = traceWaterRay(captured, [0.2, 0.1, 2], [0, 0, -1]);
  assert.ok(Math.abs(hit.uv[0] - 0.3) < 1e-6);
  assert.ok(Math.abs(hit.uv[1] - 0.7) < 1e-6);
  assert.ok(Math.abs(hit.light - 0.4) < 1e-6);
  group.visible = false;
  assert.throws(() => refitWaterRayScene(captured), /visibility/);
  group.visible = true;
  const replacement = new THREE.MeshBasicMaterial();
  mesh.material = replacement;
  assert.throws(() => refitWaterRayScene(captured), /material changed/);
  geometry.dispose(); material.dispose(); replacement.dispose();
});
