import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { assetUsage, removeAsset } from '../shared/asset-removal.js';
import { PNG } from 'pngjs';

const picture = id => ({ id, name: `${id}.png`, kind: 'texture', width: 1, height: 1,
  src: `data:image/png;base64,${PNG.sync.write(new PNG({ width: 1, height: 1 })).toString('base64')}` });

test('removing an asset clears the objects, the sky, the materials and the clips that named it', () => {
  const project = createProject();
  const texture = picture('tex_wall'), kept = picture('tex_floor');
  project.assets = [texture, kept];
  const entity = project.map.entities.find(item => item.id === 'pickup');
  entity.spriteAsset = texture.id;
  project.environment.skyAsset = texture.id;
  project.environment.skyMode = 'panorama';
  project.materials = [
    { id: 'material_panels', name: 'Panels', channels: { baseColor: texture.id } },
    { id: 'material_floor', name: 'Floor', channels: { baseColor: kept.id } },
  ];
  project.spriteClips = [
    { id: 'clip_walk', name: 'Walk', seconds: .1, loop: true, frames: [texture.id] },
    { id: 'clip_stand', name: 'Stand', seconds: .1, loop: true, frames: [texture.id, kept.id] },
  ];
  const sceneEntity = { id: 'node_prop', type: 'decoration', name: 'Prop', x: 0, y: 0, angle: 0, spriteAsset: texture.id };
  project.scenes = [{ id: 'scene_one', name: 'One', origin: { x: 0, y: 0 }, entities: [sceneEntity], events: [], joints: [] }];
  project.events = [{ id: 'rule', name: 'Set the picture', ownerId: entity.id, enabled: true, once: false,
    condition: { type: 'onStart' }, conditions: [],
    actions: [{ type: 'setSkyTexture', assetId: texture.id, layer: 1, entityId: entity.id }] }];
  validateProject(project);

  const usage = assetUsage(project, texture.id);
  assert.ok(usage.some(place => place.includes('Energy cell')), `the object that draws it is named (${usage.join(', ')})`);
  assert.ok(usage.some(path => path.includes('skyAsset')), 'so is the sky');
  assert.ok(usage.some(place => place.includes('Walk')), `and the sprite clip (${usage.join(', ')})`);
  assert.ok(!usage.some(path => path.includes('assets')), 'the asset list itself is not a use');

  const result = removeAsset(project, texture.id);
  assert.equal(result.cleared, usage.length, 'the report and the edit agree');
  assert.deepEqual(project.assets.map(asset => asset.id), [kept.id], 'only the removed asset goes');
  assert.equal(entity.spriteAsset, undefined, 'the object stops naming it');
  assert.equal(project.environment.skyAsset, undefined);
  assert.deepEqual(project.materials.map(material => material.id), ['material_floor'], 'a material without maps goes too');
  assert.deepEqual(project.spriteClips.map(clip => clip.id), ['clip_stand'], 'and a clip with no frames');
  assert.deepEqual(project.spriteClips[0].frames, [kept.id], 'a clip that still has a frame keeps it');
  assert.equal(sceneEntity.spriteAsset, undefined, 'and a scene node is cleared like a layout object');
  assert.equal(project.events[0].actions[0].assetId, '', 'a rule stops naming it, and an empty image choice is how');
  validateProject(project);
});

test('removing an asset nobody uses is a no-op that still validates', () => {
  const project = createProject();
  const spare = picture('tex_spare');
  project.assets = [spare];
  validateProject(project);
  assert.deepEqual(assetUsage(project, spare.id), []);
  const result = removeAsset(project, spare.id);
  assert.equal(result.cleared, 0);
  assert.deepEqual(project.assets, []);
  // A second removal of the same id is what a stale tile does: nothing.
  assert.doesNotThrow(() => removeAsset(project, spare.id));
  validateProject(project);
});
