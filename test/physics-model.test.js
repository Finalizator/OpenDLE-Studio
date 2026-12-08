import test from 'node:test';
import assert from 'node:assert/strict';
import R from '@dimforge/rapier3d-compat';
import { ShapeUtils, Vector2, AnimationMixer, LoopOnce } from 'three';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { colliderRotation, createPhysics, pairKey } from '../shared/physics.js';
import { bundleModel, readModel, decodeDataURI, dataURI, encodeGLB, validateModelDocument } from '../shared/gltf.js';
import { createProject, validateProject, removeEntity } from '../shared/project.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { applyTool } from '../server/tools.js';
import { modelFixture } from './fixtures/model.js';
import { existsSync, readFileSync } from 'node:fs';
import { importWad } from '../server/import.js';
import { sectorAt } from '../shared/sectors.js';
import { proposeChanges } from '../server/deepseek.js';
import { installEngineScripts } from '../shared/engine-script.js';
import { modelOrientation } from '../shared/entity-visuals.js';
import { createPath } from '../shared/paths.js';
import { startPathTween } from '../shared/timesheet.js';
import { readInstanceProperty } from '../shared/instance-properties.js';
import { ACTIONS } from '../shared/actor-runtime.js';
import { damagePlayer } from '../shared/combat.js';
import { DOOM_FRICTION } from '../shared/player-motion.js';
import { registerSpecularGlossinessExtension, roughnessPixels } from '../public/specular-glossiness.js';

await R.init();
const triangulate = (outer, holes) => ShapeUtils.triangulateShape(outer.map(point => new Vector2(point.x, point.y)),
  holes.map(ring => ring.map(point => new Vector2(point.x, point.y))));
const config = { body: 'dynamic', shape: 'box', width: 24, height: 32, depth: 24, radius: 12, mass: 1, friction: .7, restitution: 0, sensor: false, lockRotation: true };
function scene(t, configure = () => {}) {
  const project = createProject(); project.events = []; configure(project); validateProject(project);
  const state = createRuntime(project); state.physics = createPhysics(project, state, R, triangulate);
  t.after(() => state.physics.dispose());
  const tick = (count = 1, keys = new Set(), pressed = new Set()) => {
    for (let i = 0; i < count; i++) stepRuntime(project, state, 1 / 60, keys, i === 0 ? pressed : new Set());
  };
  return { project, state, tick };
}

test('picked transforms synchronize real Rapier bodies and property velocities use map axes and units', t => {
  const { project, state, tick } = scene(t, project => {
    project.map.entities[1].physics = config;
    project.events = [{ id: 'picked_body', enabled: true, once: false, condition: { type: 'onStart' }, actions: [
      { type: 'setPickedPosition', objectType: 'pickup', x: 200, y: 0, z: 32 },
      { type: 'movePicked', objectType: 'pickup', dx: 8, dy: 16, dz: 4 },
      { type: 'setPickedAngle', objectType: 'pickup', angle: 90 },
    ] }];
  });
  tick();
  const entity = state.entities[1], body = state.physics.bodies.get(entity.id);
  assert.ok(Math.abs(entity.x - 208) < 1e-4);
  assert.ok(Math.abs(entity.y - 16) < 1e-4);
  assert.ok(Math.abs(entity.z - 36) < 1e-4);
  assert.ok(Math.abs(body.translation().x * 64 - entity.x) < 1e-4);
  assert.ok(Math.abs(body.translation().z * 64 - entity.y) < 1e-4);
  assert.ok(Math.abs(entity.angle - 90) < 1e-3);
  state.physics.velocity(entity.id, { x: 1, y: 2, z: 3 });
  assert.deepEqual(['vx', 'vy', 'vz'].map(name => readInstanceProperty(project, state, entity, name)), [64, 128, 192]);
  assert.equal(state.physics.getVelocity('missing'), null);
});

test('Rapier gravity rests bodies on sector floors; capsule grounds, jumps and stops at walls/ceiling', t => {
  const { state, tick } = scene(t, project => {
    Object.assign(project.map.entities[1], { physics: config, elevation: 64 });
  });
  tick(120);
  assert.ok(Math.abs(state.entities[1].z) < 1, `body bottom=${state.entities[1].z}`);
  assert.equal(state.physics.grounded, true);
  const groundedZ = state.player.z;
  tick(12, new Set(), new Set(['Space']));
  assert.ok(state.player.z > groundedZ + 12);
  assert.ok(state.player.z + 56 < 129, 'capsule respects ceiling');
  tick(120);
  state.physics.remove('pickup'); state.entities = state.entities.filter(entity => entity.id !== 'pickup');
  tick(240, new Set(['KeyW']));
  assert.ok(state.player.x <= 372.1 && state.player.x > 340, `wall x=${state.player.x}`);
  assert.ok(Math.abs(state.player.z) < 1);
});

test('disabled rigid bodies create no collider or invalid coordinates, even with no shape settings', t => {
  for (const physics of [{ body: 'none' }, { ...config, body: 'none' }]) {
    const { state, tick } = scene(t, project => { project.map.entities[1].physics = physics; });
    assert.equal(state.physics.bodies.has('pickup'), false);
    tick(3);
    assert.ok(Number.isFinite(state.entities[1].z));
    assert.equal(state.entities[1].z, 0);
  }
});

test('a route follower with its rigid body disabled moves along the route in the real physics runtime', t => {
  const { state, tick } = scene(t, project => {
    project.map.sectors[0].ceilingHeight = 512;
    project.paths = [createPath({ id: 'route', points: [
      { id: 'a', x: 160, y: 0, z: 64, curve: 0 }, { id: 'b', x: 260, y: 0, z: 96, curve: 0 },
    ] })];
    Object.assign(project.map.entities[1], { physics: { body: 'none' }, path: { id: 'route', speed: 100, mode: 'once' } });
  });
  tick(60);
  assert.equal(state.physics.bodies.has('pickup'), false);
  assert.ok(state.entities[1].x > 250, `follower x=${state.entities[1].x}`);
  assert.ok(state.entities[1].z > 90, `follower z=${state.entities[1].z}`);
});

test('cue moves preserve floor-relative authored heights through the final physics frame', t => {
  const { state, tick } = scene(t, project => {
    Object.assign(project.map.sectors[0], { floorHeight: 64, ceilingHeight: 512 });
    project.paths = [createPath({ id: 'route', points: [
      { id: 'a', x: 160, y: 0, z: 64, curve: 0 }, { id: 'b', x: 260, y: 0, z: 96, curve: 0 },
    ] })];
    Object.assign(project.map.entities[1], { physics: { body: 'none' }, elevation: 48 });
  });
  startPathTween(state, { entityId: 'pickup', pathId: 'route', seconds: .5 });
  tick(60);
  assert.ok(Math.abs(state.entities[1].x - 260) < .001);
  assert.ok(Math.abs(state.entities[1].z - 144) < .001, `cue endpoint z=${state.entities[1].z}`);
  assert.equal(state.pathTweens.length, 0);
});

test('authored world Z agrees with play-mode spawn positions and unbodied moving-floor offsets', t => {
  const { state, tick } = scene(t, project => {
    project.map.sectors[0].ceilingHeight = 512;
    project.map.entities[0].z = 96;
    Object.assign(project.map.entities[1], { z: 112, elevation: 7 });
    project.map.entities.push({ ...project.map.entities[1], id: 'body', x: 200, z: 144,
      physics: { ...config, body: 'fixed' } });
  });
  assert.ok(Math.abs(state.player.z - 96) < 1);
  assert.equal(state.entities[1].z, 112);
  assert.ok(Math.abs(state.entities[2].z - 144) < .001);
  state.sectors[0].floorHeight = 16; state.worldRevision++;
  tick();
  assert.equal(state.entities[1].z, 128, 'unbodied objects retain their authored floor-relative offset');
});

test('teleport uses a ramps base rather than the centre of its physics height', async t => {
  const { asset } = await bundleModel(new File([modelFixture().glb], 'model.glb'), [], 'model');
  for (const shape of ['wedge', 'model', 'box']) {
    const { state } = scene(t, project => {
      project.map.sectors[0].ceilingHeight = 512;
      project.assets = [asset];
      project.map.entities[1].modelAsset = asset.id;
      project.map.entities[1].physics = { ...config, body: 'fixed', shape, wedge: { slope: 45, facing: 'left' } };
    });
    state.physics.teleport('pickup', 64, 32, 96);
    const entity = state.entities[1];
    assert.ok(Math.abs(entity.z - 96) < .001, `${shape} feet should be exactly at 96, got ${entity.z}`);
    assert.equal(entity.x, 64); assert.equal(entity.y, 32);
  }
});

test('capsule steps and jumps onto ledges but rejects excessive heights, low ceilings and closed sectors', t => {
  // A ledge just above the 24-unit step limit is deliberately absent: Doom's jump reaches
  // 32 units at its apex and lets a player steer with only 1/256 of the ground thrust, so
  // whether a running jump clears such a ledge depends on how far from it the jump is
  // taken. That is a property of Doom's physics, not of the capsule, and the jump's own
  // limits are covered by the test below it.
  for (const [step, ceiling, pass, jump] of [[16, 128, true], [24, 128, true], [25, 128, false],
    [96, 224, false, true], [0, 55, false], [0, 0, false], [16, 0, false]]) {
    const { state, tick } = scene(t, project => {
      project.map.vertices = [['a', -128, -128], ['b', 0, -128], ['c', 0, 128], ['d', -128, 128], ['e', 128, -128], ['f', 128, 128]]
        .map(([id, x, y]) => ({ id, x, y }));
      const side = sectorId => ({ sectorId, offsetX: 0, offsetY: 0 });
      project.map.walls = [['a', 'b', 's0'], ['b', 'c', 's0', 's1'], ['c', 'd', 's0'], ['d', 'a', 's0'],
        ['b', 'e', 's1'], ['e', 'f', 's1'], ['f', 'c', 's1']].map(([a, b, front, back], i) => ({
        id: `wall${i}`, a, b, height: 128, color: '#888888', solid: !back, right: side(front), ...(back ? { left: side(back) } : {}),
      }));
      project.map.sectors = [
        { id: 's0', floorHeight: 0, ceilingHeight: 128, light: 255, sky: false },
        { id: 's1', floorHeight: step, ceilingHeight: ceiling, light: 128, sky: false },
      ];
      project.map.entities = [{ ...project.map.entities[0], x: -40 }];
    });

    test('editable engine jump works independently of packages and respects the jump toggle and airborne limit', t => {
      const { project, state, tick } = scene(t, p => {
        installEngineScripts(p);
        p.map.entities = [p.map.entities[0]];
      });
      assert.ok(project.events.some(event => event.condition.type === 'keyPressed' && event.condition.key === 'Space' &&
        event.actions.some(action => action.type === 'jumpPlayer')));
      tick(60);
      const start = state.player.z;
      state.settings.jumping = false;
      tick(12, new Set(), new Set(['Space']));
      assert.ok(Math.abs(state.player.z - start) < 1);
      state.settings.jumping = true;
      tick(12, new Set(), new Set(['Space']));
      assert.ok(state.player.z > start + 12);
      let maximum = state.player.z;
      for (let i = 0; i < 60; i++) {
        tick(1, new Set(), new Set(['Space']));
        maximum = Math.max(maximum, state.player.z);
      }
      assert.ok(maximum < start + 82, `no midair boost: ${maximum}`);
      state.settings.jumping = false;
      tick(120);
      assert.ok(Math.abs(state.player.z - start) < 1);
    });
    // A jump keeps the momentum it starts with (Doom's air control is 1/256 of the ground
    // thrust), so the run has to build speed before it leaves the ground.
    tick(50, new Set(['KeyW']));
    tick(90, new Set(['KeyW']), new Set(jump ? ['Space'] : []));
    assert.equal(state.player.x > 0, pass, `step ${step} ceiling ${ceiling}: x=${state.player.x}, z=${state.player.z}`);
    if (pass) assert.ok(Math.abs(state.player.z - step) < 1);
  }
});

test('real sensor enter/stay/exit fire object scripts without blocking the capsule', t => {
  const { state, tick } = scene(t, project => {
    Object.assign(project.map.entities[1], { x: -100, physics: { ...config, body: 'fixed', sensor: true, height: 80, width: 64 } });
    project.variables = { entered: 0, touching: 0, exited: 0 };
    project.events = ['collisionStarted', 'isTouching', 'collisionEnded'].map((type, index) => ({
      id: `event${index}`, ownerId: 'pickup', enabled: true, once: false,
      condition: { type, entityId: '$self', otherId: 'player' },
      actions: [{ type: 'addVariable', variable: ['entered', 'touching', 'exited'][index], value: 1 }],
    }));
  });
  tick(100, new Set(['KeyW']));
  assert.equal(state.variables.entered, 1); assert.equal(state.variables.exited, 1);
  assert.ok(state.variables.touching > 5); assert.ok(state.player.x > 30);
});

test('impulse/velocity/force scripts, teleport, rotation and deletion synchronize real bodies', t => {
  const { project, state, tick } = scene(t, project => {
    Object.assign(project.map.entities[1], { physics: config, elevation: 40 });
    project.events = [{ id: 'impulse', ownerId: 'pickup', enabled: true, once: true, condition: { type: 'onStart' },
      actions: [{ type: 'applyImpulse', entityId: '$self', x: 1, y: 0, z: 2 }] }];
  });
  tick(2); assert.ok(state.entities[1].x > 160);
  const id = 'pickup';
  state.physics.velocity(id, { x: 0, y: 0, z: 0 });
  state.physics.force(id, { x: 60, y: 0, z: 0 });
  tick(); assert.ok(state.physics.bodies.get(id).linvel().x > .9);
  tick(); assert.ok(state.physics.bodies.get(id).linvel().x < 1.1, 'force must not accumulate persistently');
  project.events = [{ id: 'move', enabled: true, once: true, condition: { type: 'always' }, actions: [
    { type: 'setEntityPosition', entityId: id, x: 40, y: 60, z: 20 }, { type: 'rotateEntity', entityId: id, angle: 90 },
  ] }];
  validateProject(project); tick();
  assert.ok(Math.abs(state.entities[1].x - 40) < .01); assert.ok(Math.abs(state.entities[1].z - 20) < 1);
  assert.ok(Math.abs(state.entities[1].rotation.y + Math.SQRT1_2) < .001);
  project.events = [{ id: 'destroy', enabled: true, once: true, condition: { type: 'always' }, actions: [{ type: 'removeEntity', entityId: id }] }];
  tick(); assert.equal(state.physics.bodies.has(id), false); assert.equal(state.entities.length, 1);
  assert.equal(state.physics.contacts.has(pairKey(id, 'player')), false);
});

test('GLB repacking preserves binary, skin/hierarchy and normalized animation names', async () => {
  const fixture = modelFixture({ unnamed: true });
  const result = await bundleModel(new File([fixture.glb], 'export.glb'), [], 'model');
  const parsed = readModel(decodeDataURI(result.asset.src), 'glb');
  assert.deepEqual(result.asset.animations, ['animation_0']);
  assert.equal(parsed.json.animations[0].name, 'animation_0');
  assert.deepEqual([...parsed.binary], [...fixture.buffer]);
  assert.equal(result.asset.skins, 1); assert.equal(result.asset.meshes, 1); assert.equal(result.asset.nodes, 3);
  const project = createProject(); project.assets = [result.asset]; project.map.entities[1].modelAsset = 'model';
  validateProject(project);
  project.assets[0].animations = ['mismatch'];
  assert.throws(() => validateProject(project), /metadata/);
});

test('GLB models larger than the previous byte budgets import and validate as project assets', async () => {
  const binary = new Uint8Array(34 * 1024 * 1024);
  const glb = encodeGLB({ asset: { version: '2.0' }, buffers: [{ byteLength: binary.length }] }, binary);
  const { asset } = await bundleModel(new File([glb], 'large.glb'), [], 'large_model');
  assert.ok(decodeDataURI(asset.src).length > 16 * 1024 * 1024);

  const project = createProject();
  project.assets = [asset];
  validateProject(project);
});

test('glTF dependencies larger than 16 MiB are embedded', async () => {
  const size = 17 * 1024 * 1024;
  const json = { asset: { version: '2.0' }, buffers: [{ byteLength: size, uri: 'mesh.bin' }] };
  const source = new File([JSON.stringify(json)], 'large.gltf');
  const dependency = new File([new Uint8Array(size)], 'mesh.bin');
  const { asset } = await bundleModel(source, [source, dependency], 'large_gltf');
  assert.ok(decodeDataURI(asset.src).length > size);

  const project = createProject();
  project.assets = [asset];
  validateProject(project);
});

test('glTF bundles selected dependencies; rejects missing resources, remote URLs, malformed buffers and unsupported required extensions', async () => {
  const { json, buffer } = modelFixture();
  json.buffers[0].uri = 'geometry.bin';
  const file = new File([JSON.stringify(json)], 'export.gltf'), bin = new File([buffer], 'geometry.bin');
  const { asset } = await bundleModel(file, [file, bin], 'model');
  assert.match(readModel(decodeDataURI(asset.src), 'gltf').json.buffers[0].uri, /^data:/);
  await assert.rejects(bundleModel(file, [file], 'missing'), /dependency/);
  json.buffers[0].uri = 'https://example.com/file.bin';
  await assert.rejects(bundleModel(new File([JSON.stringify(json)], 'bad.gltf'), [], 'bad'), /network/);
  const valid = modelFixture().gltf;
  for (const mutate of [
    value => { value.extensionsRequired = ['UNKNOWN_required']; },
    value => { value.accessors[0].count = 900; },
    value => { value.nodes[2].children = [0]; },
    value => { value.buffers[0].uri = dataURI(new Uint8Array(1), 'application/octet-stream'); },
  ]) { const value = structuredClone(valid); mutate(value); assert.throws(() => validateModelDocument(value)); }
});

test('model folder imports resolve dot paths relative to each glTF rather than an ambiguous sibling export', async () => {
  const { json, buffer } = modelFixture(); json.buffers[0].uri = './data/geometry.bin';
  const file = (parts, name, path) => {
    const result = new File(parts, name); Object.defineProperty(result, 'webkitRelativePath', { value: path }); return result;
  };
  const source = file([JSON.stringify(json)], 'scene.gltf', 'export/first/scene.gltf');
  const ownBuffer = file([buffer], 'geometry.bin', 'export/first/data/geometry.bin');
  const sibling = file([new Uint8Array(1)], 'geometry.bin', 'export/second/data/geometry.bin');
  const result = await bundleModel(source, [source, ownBuffer, sibling], 'model');
  validateModelDocument(readModel(decodeDataURI(result.asset.src), 'gltf').json);
});

test('non-body position heights persist and kinematic transforms stay synchronized after stepping', t => {
  const { state, tick } = scene(t, project => {
    project.map.entities.push({ id: 'platform', name: 'Platform', type: 'decoration', x: 0, y: 100, angle: 0, physics: { ...config, body: 'kinematic' } });
    project.events = [{ id: 'move', enabled: true, once: true, condition: { type: 'onStart' }, actions: [
      { type: 'setEntityPosition', entityId: 'pickup', x: 80, y: 80, z: 40 },
      { type: 'setEntityPosition', entityId: 'platform', x: -20, y: 100, z: 20 },
      { type: 'rotateEntity', entityId: 'platform', angle: 90 },
    ] }];
  });
  tick(10);
  assert.equal(state.entities.find(entity => entity.id === 'pickup').z, 40);
  const platform = state.entities.find(entity => entity.id === 'platform');
  assert.ok(Math.abs(platform.x + 20) < .01); assert.ok(Math.abs(platform.z - 20) < 1);
  assert.ok(Math.abs(platform.rotation.y + Math.SQRT1_2) < .001);
});

test('actual Three glTF loader retains PBR, UVs, hierarchy, skin, morphs and independent animated instances', async () => {
  globalThis.ProgressEvent ||= class extends Event { constructor(type, properties) { super(type); Object.assign(this, properties); } };
  const loader = new GLTFLoader();
  registerSpecularGlossinessExtension(loader, THREE);
  const loaded = await loader.parseAsync(JSON.stringify(modelFixture().gltf), '');
  const mesh = loaded.scene.getObjectByName('Mesh');
  assert.equal(mesh.isSkinnedMesh, true); assert.equal(mesh.skeleton.bones.length, 1);
  assert.equal(mesh.geometry.getAttribute('uv').count, 3);
  assert.equal(mesh.material.isMeshStandardMaterial, true); assert.equal(mesh.material.roughness, .6);
  const first = clone(loaded.scene), second = clone(loaded.scene);
  const mixer = new AnimationMixer(first);
  let finished = false; mixer.addEventListener('finished', () => { finished = true; });
  const action = mixer.clipAction(loaded.animations[0]); action.setLoop(LoopOnce, 1); action.clampWhenFinished = true; action.play();
  mixer.update(.5);
  assert.ok(Math.abs(first.getObjectByName('Joint').position.y - .25) < .001);
  assert.ok(Math.abs(first.getObjectByName('Mesh').morphTargetInfluences[0] - .5) < .001);
  assert.equal(second.getObjectByName('Joint').position.y, 0);
  assert.equal(second.getObjectByName('Mesh').morphTargetInfluences[0], 0);
  mixer.update(.6); assert.equal(finished, true);
  mixer.stopAllAction();
});

test('required specular-glossiness models import and load as Three physical materials', async () => {
  globalThis.ProgressEvent ||= class extends Event { constructor(type, properties) { super(type); Object.assign(this, properties); } };
  const document = structuredClone(modelFixture().gltf);
  const extensionName = 'KHR_materials_pbrSpecularGlossiness';
  document.extensionsUsed = [extensionName];
  document.extensionsRequired = [extensionName];
  document.materials[0].extensions = {
    [extensionName]: {
      diffuseFactor: [.6, .5, .4, 1],
      specularFactor: [.2, .3, .4],
      glossinessFactor: .75,
    },
  };
  delete document.materials[0].pbrMetallicRoughness;
  const source = new File([JSON.stringify(document)], 'specular-glossiness.gltf');
  const { asset } = await bundleModel(source, [source], 'specular_glossiness');
  const imported = readModel(decodeDataURI(asset.src), asset.format).json;
  const loader = new GLTFLoader();
  registerSpecularGlossinessExtension(loader, THREE);
  const loaded = await loader.parseAsync(JSON.stringify(imported), '');
  const material = loaded.scene.getObjectByName('Mesh').material;

  assert.ok(material instanceof THREE.MeshPhysicalMaterial);
  assert.equal(material.metalness, 0);
  assert.equal(material.roughness, .25);
  assert.deepEqual([material.color.r, material.color.g, material.color.b], [.6, .5, .4]);
  assert.deepEqual([material.specularColor.r, material.specularColor.g, material.specularColor.b], [.2, .3, .4]);
});

test('specular-glossiness alpha and glossiness factor produce roughness channel values', () => {
  const glossiness = new Uint8Array([
    0, 0, 0, 0,
    0, 0, 0, 255,
    0, 0, 0, 128,
  ]);
  const roughness = roughnessPixels(glossiness, .75);
  assert.deepEqual([...roughness], [
    255, 255, 255, 255,
    64, 64, 64, 255,
    159, 159, 159, 255,
  ]);
});

test('physics/model tools and event validation retain owner semantics and reject incompatible references', async () => {
  let project = createProject(); project.events = [];
  project = applyTool(project, 'entity_set_physics', { id: 'pickup', body: 'dynamic' }).project;
  assert.equal(project.map.entities[1].physics.mass, 1);
  const { asset } = await bundleModel(new File([modelFixture().glb], 'export.glb'), [], 'model');
  project.assets = [asset];
  project = applyTool(project, 'entity_set_visual', { id: 'pickup', modelAsset: 'model', modelScale: 32 }).project;
  project = applyTool(project, 'events_add_rule', { ownerId: 'pickup', condition: { type: 'animationFinished', entityId: '$self' },
    actions: [{ type: 'playAnimation', entityId: '$self', clip: 'Move', speed: 1, loop: false }] }).project;
  const state = createRuntime(project); state.animationFinished.add('pickup');
  stepRuntime(project, state, 0, new Set());
  assert.equal(state.animations.get('pickup').clip, 'Move'); assert.equal(state.animationFinished.size, 0);
  const invalid = structuredClone(project); invalid.environment.weaponAsset = 'model';
  assert.throws(() => validateProject(invalid), /requires an image/);
  assert.throws(() => applyTool(project, 'entity_set_physics', { id: 'player', body: 'dynamic' }), /built-in/);
  project.events = [{ id: 'reference', enabled: true, once: false, condition: { type: 'isTouching', entityId: 'player', otherId: 'pickup' }, actions: [{ type: 'showMessage', message: 'contact' }] }];
  assert.throws(() => removeEntity(project, 'pickup'), /used by reference/);
});

test('DeepSeek model drafts exclude base64 and restore exported source on replacement', async () => {
  const project = createProject();
  project.assets = [(await bundleModel(new File([modelFixture().glb], 'model.glb'), [], 'model')).asset];
  let round = 0;
  const result = await proposeChanges({ project, prompt: 'Rename', apiKey: 'test', fetchImpl: async (url, options) => {
    const payload = JSON.parse(options.body);
    assert.equal(options.body.includes('data:model/'), false);
    const draft = JSON.parse(payload.messages[1].content).project; draft.title = 'Model draft';
    return { ok: true, json: async () => ({ choices: [{ message: round++ === 0
      ? { role: 'assistant', tool_calls: [{ id: 'replace', type: 'function', function: { name: 'project_replace', arguments: JSON.stringify({ project: draft }) } }] }
      : { role: 'assistant', content: 'Renamed.' } }] }) };
  } });
  assert.equal(result.project.assets[0].src, project.assets[0].src);
  assert.equal(result.project.title, 'Model draft');
});

const wad = new URL('../Projects/freedoom2.wad', import.meta.url);
test('real Freedoom MAP01 has a grounded Rapier spawn and playable static collision', { skip: !existsSync(wad) }, t => {
  const project = importWad(readFileSync(wad), 'MAP01').project;
  assert.equal(project.playerControl, 'events');
  const state = createRuntime(project);
  state.physics = createPhysics(project, state, R, triangulate);
  t.after(() => state.physics.dispose());
  for (let i = 0; i < 60; i++) stepRuntime(project, state, 1 / 60, new Set());
  const floor = sectorAt(state.sectors, state.player.x, state.player.y).floorHeight;
  assert.ok(Math.abs(state.player.z - floor) < 1, `spawn bottom=${state.player.z}, floor=${floor}`);
  assert.equal(state.physics.grounded, true);
  const start = { ...state.player };
  for (let i = 0; i < 120; i++) stepRuntime(project, state, 1 / 60, new Set(['KeyW']));
  assert.ok(Math.hypot(state.player.x - start.x, state.player.y - start.y) > 10);
  assert.ok(state.player.z > -10000 && Number.isFinite(state.player.z));
});

test('the player cannot walk through a monster, and a corpse stops blocking', { skip: !existsSync(wad) }, t => {
  const { project, state } = scene(t, project => {
    // The imported actor table, with one of its solid actors standing in a plain room: the
    // point is the collision with it, not the map it came from.
    project.actors = importWad(readFileSync(wad), 'MAP01').project.actors;
    const actor = project.actors.find(entry => entry.flags?.SOLID !== false && entry.radius > 0 && entry.height > 0);
    project.map.entities = [
      { id: 'player', type: 'player', name: 'Player', x: -180, y: 0, angle: 0 },
      { id: 'monster', type: 'enemy', name: actor.name, actorName: actor.name, x: 0, y: 0, angle: 0, health: actor.health },
    ];
  });
  const player = state.player, monster = state.entities.find(entity => entity.id === 'monster');
  const playerId = state.entities.find(entity => entity.type === 'player').id;
  const actor = project.actors.find(entry => entry.name === monster.actorName);
  const reach = 12 + actor.radius;
  const start = { x: player.x, y: player.y, z: player.z ?? 0 };
  // Walk straight at the monster and record how close the capsule ever got to its centre.
  const walk = () => {
    let closest = Infinity;
    for (let i = 0; i < 120; i++) {
      state.physics.step(1 / 35, { x: 291.6, y: 0, z: 0, up: [0, 0, 1] });
      closest = Math.min(closest, Math.hypot(player.x - monster.x, player.y - monster.y));
    }
    return closest;
  };
  // Doom stops the player at the monster's edge and lets them slide around it; what must
  // never happen is walking through it, which is what an actor without a collider allowed.
  const closest = walk();
  assert.ok(player.x > start.x + 10, 'the player advanced toward the monster');
  assert.ok(closest > reach - 2, `came within ${closest.toFixed(1)} units, the radii sum to ${reach}`);
  monster.health = 0;
  state.physics.teleport(playerId, start.x, start.y, start.z);
  assert.ok(walk() > reach - 2, 'dying alone must not clear solidity before the death-state action');
  ACTIONS.A_NoBlocking({ state, entity: monster });
  state.physics.teleport(playerId, start.x, start.y, start.z);
  assert.ok(walk() < reach, 'the corpse still blocked the player');
});

test('Doom damage thrust moves before friction on complete player tics at different frame rates', t => {
  for (const fps of [35, 70, 140]) {
    const { project, state } = scene(t);
    const start = state.player.x;
    damagePlayer(state, 32, 'front', { x: 1, y: 0 });
    for (let frame = 0; frame < 4 * fps / 35; frame++) stepRuntime(project, state, 1 / fps, new Set());
    const distance = 4 * (1 + DOOM_FRICTION + DOOM_FRICTION ** 2 + DOOM_FRICTION ** 3);
    assert.ok(Math.abs(state.player.x - start - distance) < .001, `${fps} fps moved ${state.player.x - start}, expected ${distance}`);
    assert.ok(Math.abs(state.momentum.x - 4 * DOOM_FRICTION ** 4) < 1e-9);
  }
});

// A collider stands for what is drawn. A declared facing is a note about the artwork's own forward,
// not a pose, so it turns neither the mesh nor the box: the two agree at the object's angle alone.
test('a collider turns with the object angle, and a declared facing moves neither mesh nor box', t => {
  // Rapier keeps a rotation as float32, so a body's own numbers carry a little less precision
  // than the arithmetic that made them.
  const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-6, `${what}: ${a} vs ${b}`);
  const same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z && a.w === b.w;
  assert.ok(same(colliderRotation({ angle: 0, modelFacing: 90 }), colliderRotation({ angle: 0 })),
    'declaring a facing does not turn the collider');
  assert.ok(same(colliderRotation({ angle: 30, modelFacing: 20, modelTilt: { pitch: 45, roll: 0 } }),
    colliderRotation({ angle: 30, modelTilt: { pitch: 45, roll: 0 } })), 'and composes with a tilt');

  // A body's rotation is copied back onto the entity, and the renderer draws from there: the two
  // must be the same quaternion or the body would be drawn somewhere its collider is not.
  const { state, tick } = scene(t, project => {
    Object.assign(project.map.entities[1], { physics: config, angle: 0, modelFacing: 90 });
  });
  tick(2);
  const entity = state.entities.find(item => item.id === 'pickup');
  assert.ok(entity.rotation, 'the body reports its rotation');
  const collider = colliderRotation({ angle: 0 });
  for (const key of ['x', 'y', 'z', 'w']) near(entity.rotation[key], collider[key], `body ${key}`);
  const drawn = modelOrientation(entity);
  for (const [index, key] of ['x', 'y', 'z', 'w'].entries()) near(drawn[index], collider[key], `drawn ${key}`);
  // Turning a body keeps its facing: a script that turns a faced model must not undo the offset.
  state.physics.rotate('pickup', 45);
  const turned = state.entities.find(item => item.id === 'pickup').rotation;
  const expected = colliderRotation({ angle: 45 });
  for (const key of ['x', 'y', 'z', 'w']) near(turned[key], expected[key], `turned ${key}`);
});

test('a model can be tilted or stood on its head without changing its facing', () => {
  const plain = modelOrientation({ angle: 0 });
  assert.deepEqual(plain.map(value => Math.round(value) + 0), [0, 0, 0, 1], 'an untilted model is unchanged');
  const yaw = modelOrientation({ angle: 90 });
  assert.ok(Math.abs(yaw[1] + Math.SQRT1_2) < 1e-9, 'yaw still turns the model like before');
  // Pitch 180 about the model's own X flips it upside down.
  const upsideDown = modelOrientation({ angle: 0, modelTilt: { pitch: 180 } });
  assert.ok(Math.abs(upsideDown[0] - 1) < 1e-9 && Math.abs(upsideDown[3]) < 1e-9);
  // Roll 90 lays it on its side, and yaw composes on top of the tilt.
  const rolled = modelOrientation({ angle: 0, modelTilt: { roll: 90 } });
  assert.ok(Math.abs(Math.abs(rolled[2]) - Math.SQRT1_2) < 1e-9);
  const both = modelOrientation({ angle: 90, modelTilt: { pitch: 180 } });
  assert.notDeepEqual(both, upsideDown, 'yaw and tilt compose');
  // The renderer and the selection box must both use the composed orientation.
  const render = readFileSync(new URL('../public/render.js', import.meta.url), 'utf8');
  assert.ok(render.includes('entry.root.quaternion.fromArray(modelOrientation(entity))'),
    'models are drawn with the tilt');
  assert.ok(render.includes('quaternion: modelOrientation(entity)'),
    'the selection box follows the tilt');
});

// --- Round-two hunt: the Rapier path has to behave like the model it is standing in for ---

/** A flat room, optionally with one dynamic crate, driven straight through the physics API. */
function flatRoom(t, withCrate) {
  return scene(t, built => {
    if (withCrate) {
      Object.assign(built.map.entities[1], { physics: config, x: 800, y: 800, z: 0 });
    }
  });
}

test('a jump rises 36 units with a physics body in the level, as Doom does', t => {
  // The Rapier path took its move from the already-decremented speed, so every jump reached 28
  // units instead of Doom's 8+7+…+1 = 36, and a 32-unit ledge became unreachable in any level
  // that happened to contain a physics object.
  for (const withCrate of [false, true]) {
    const { state } = flatRoom(t, withCrate);
    const body = state.physics.bodies.get('player');
    const tic = options => state.physics.step(1 / 35, { x: 0, y: 0, z: 0, tic: true, up: [0, 0, 1], ...options });
    for (let settle = 0; settle < 10; settle++) tic({});
    const floor = body.translation().y * 64;
    let apex = 0;
    tic({ jump: true });
    for (let step = 0; step < 12; step++) {
      apex = Math.max(apex, body.translation().y * 64 - floor);
      tic({});
    }
    assert.ok(apex > 35 && apex < 37,
      `a Doom jump peaks at 36 units with${withCrate ? '' : 'out'} a physics body, peaked at ${apex}`);
  }
});

test('applyForce reaches the solver under the Half-Life movement model too', t => {
  // The force pass only ran in `step`, so under Half-Life movement every `applyForce` rule and
  // every water volume's buoyancy silently did nothing.
  const { state, tick } = scene(t, project => {
    Object.assign(project.map.entities[1], { physics: config, x: 0, y: 0, z: 8 });
  });
  state.motionModel = 'source';
  tick(6);
  const crate = state.entities[1], body = state.physics.bodies.get(crate.id);
  const before = body.translation().y * 64;
  for (let frame = 0; frame < 35; frame++) {
    // Forces are authored in map axes: z is up.
    state.physics.force(crate.id, { x: 0, y: 0, z: 320 });
    tick(1);
  }
  const lifted = body.translation().y * 64 - before;
  assert.ok(lifted > 8, `the crate was pushed up, ${before} -> ${body.translation().y * 64}`);
});

test('a hinge keeps to the degrees its editor limit names', t => {
  // Rapier's descriptor carries limits for a slider only, and its unit-joint limits are metres
  // (or radians) from the first anchor, so an authored ±45 degree hinge swung freely.
  const { project, state } = scene(t, built => {
    Object.assign(built.map.entities[1], { physics: { ...config, lockRotation: false }, x: 0, y: 0, z: 8 });
  });
  project.map.joints = [{ id: 'hinge', type: 'revolute', a: null, b: project.map.entities[1].id,
    anchor: { x: 0, y: 0, z: 8 }, axis: { x: 0, y: 0, z: 1 }, limits: { min: -45, max: 45 } }];
  state.physics.dispose();
  state.physics = createPhysics(project, state, R, triangulate);
  state.physics.velocity(project.map.entities[1].id, { x: 0, y: 600, z: 0 });
  for (let step = 0; step < 120; step++) state.physics.step(1 / 60, { worldOnly: true });
  const body = state.physics.bodies.get(project.map.entities[1].id);
  const turn = Math.abs(body.rotation().y) * 2 * 180 / Math.PI;
  assert.ok(turn <= 50, `the hinge stays within its 45 degree limit, turned ${turn.toFixed(1)}`);
});
