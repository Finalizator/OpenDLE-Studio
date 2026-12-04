// Hunt 1861: material authoring and the texture paths a compiled map asks for.
//
// Two roots, each proven against the unfixed implementation first:
//
//   * a compiled map asked its archives for the tool shaders a compiler gives the surfaces it does
//     not draw (`caulk`, `clip`, `nodraw`) and for the faces of brushes the parser had already
//     hidden, so a correctly installed Quake 2/3 map still reported missing textures;
//   * deleting a material dropped the record and its assignments but left the preview images it
//     generated in the project for ever — there is no asset-delete action to remove them with.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { createMaterial, removeMaterial } from '../shared/materials.js';
import { compiledMapAssets } from '../server/bsp-textures.js';

const png = 'data:image/png;base64,iVBORw0KGgo=';

/** A solid-colour 24-bit TGA, which is all a texture-path test needs. */
function tga(width, height, [r, g, b]) {
  const header = Buffer.alloc(18);
  header[2] = 2;
  header.writeUInt16LE(width, 12);
  header.writeUInt16LE(height, 14);
  header[16] = 24;
  const data = Buffer.alloc(width * height * 3);
  for (let index = 0; index < width * height; index++) {
    data[index * 3] = b; data[index * 3 + 1] = g; data[index * 3 + 2] = r;
  }
  return Buffer.concat([header, data]);
}

function projectWithAssets(...names) {
  const project = createProject();
  project.events = [];
  project.assets = [];
  for (const name of names) {
    project.assets.push({ id: `asset_${name}`, name, kind: 'texture', width: 2, height: 2, src: png });
  }
  return project;
}

test('hunt 1861/1: a compiled map does not ask an archive for the tool shaders it never draws', async () => {
  const images = new Map([['textures/base/wall.tga', tga(1, 1, [9, 8, 7])]]);
  const archive = { list: async () => [...images.keys()], read: async name => images.get(name) || null };
  const parsed = {
    name: 'q3map.bsp',
    entities: [{ properties: { classname: 'worldspawn' }, brushes: [
      // A wall brush the mapper sees: one drawn face, one caulk back the compiler added.
      { faces: [{ texture: 'textures/base/wall' }, { texture: 'textures/common/caulk' }] },
      // A collision hull the parser has already hidden: no artwork is ever drawn for it.
      { visible: false, faces: [{ texture: 'caulk' }, { texture: 'clip' }, { texture: 'nodraw' }] },
    ] }],
  };
  const result = await compiledMapAssets({ bytes: Buffer.alloc(16), info: { version: 46, lumps: [] }, parsed, archive });
  assert.equal(result.assets.length, 1, 'the one picture a drawn face names');
  const report = result.warnings.join('\n');
  assert.doesNotMatch(report, /could not be found/,
    `a fully textured map must not report missing textures, got: ${report}`);
  assert.match(report, /1 texture from the map's own archive/);
});

test('hunt 1861/1: a drawn face whose picture is genuinely absent is still reported', async () => {
  const images = new Map([['textures/base/wall.tga', tga(1, 1, [9, 8, 7])]]);
  const archive = { list: async () => [...images.keys()], read: async name => images.get(name) || null };
  const parsed = {
    name: 'q3map.bsp',
    entities: [{ properties: { classname: 'worldspawn' }, brushes: [
      { faces: [{ texture: 'textures/base/wall' }, { texture: 'textures/base/missing' }] },
    ] }],
  };
  const result = await compiledMapAssets({ bytes: Buffer.alloc(16), info: { version: 46, lumps: [] }, parsed, archive });
  assert.equal(result.assets.length, 1);
  assert.match(result.warnings.join('\n'), /1 of its 2 textures could not be found/,
    'the negative neighbour: skipping tool shaders must not silence a real miss');
});

test('hunt 1861/2: deleting a material takes the preview images it generated with it', () => {
  const project = projectWithAssets('brick');
  const material = createMaterial(project, { name: 'Brick', channels: { baseColor: 'asset_brick' } });
  project.assets.push(
    { id: 'asset_brick_prev', name: 'Brick Base colour preview', kind: 'texture', width: 64, height: 64, src: png },
    { id: 'asset_brick_normal_prev', name: 'Brick Normal preview', kind: 'texture', width: 64, height: 64, src: png },
  );
  material.preview = { size: 64, channels: { baseColor: 'asset_brick_prev', normal: 'asset_brick_normal_prev' } };
  validateProject(project);

  removeMaterial(project, material.id);

  assert.deepEqual(project.assets.map(asset => asset.id), ['asset_brick'],
    'the maps the project draws with stay; the material\'s own editor copies go');
  validateProject(project);
});

test('hunt 1861/2: a preview image another surface still draws is not taken away', () => {
  const project = projectWithAssets('brick');
  const material = createMaterial(project, { name: 'Brick', channels: { baseColor: 'asset_brick' } });
  project.assets.push({ id: 'asset_brick_prev', name: 'Brick preview', kind: 'texture', width: 64, height: 64, src: png });
  material.preview = { size: 64, channels: { baseColor: 'asset_brick_prev' } };
  // The creator applied the preview copy to a wall, which is allowed: preview images are assets.
  project.map.walls[0].right.middle = 'asset_brick_prev';
  validateProject(project);

  removeMaterial(project, material.id);

  assert.deepEqual(project.assets.map(asset => asset.id).sort(), ['asset_brick', 'asset_brick_prev'],
    'an image the level still draws is not the deleted material\'s to take away');
  validateProject(project);
});

test('hunt 1861/2: a preview image a second material still names is not taken away', () => {
  const project = projectWithAssets('brick');
  const first = createMaterial(project, { name: 'Brick', channels: { baseColor: 'asset_brick' } });
  project.assets.push({ id: 'asset_brick_prev', name: 'Brick preview', kind: 'texture', width: 64, height: 64, src: png });
  first.preview = { size: 64, channels: { baseColor: 'asset_brick_prev' } };
  const second = createMaterial(project, { name: 'Reuse', channels: { baseColor: 'asset_brick_prev' } });
  validateProject(project);

  removeMaterial(project, first.id);

  assert.deepEqual(project.assets.map(asset => asset.id).sort(), ['asset_brick', 'asset_brick_prev'],
    'the second material draws that image as its base colour');
  validateProject(project);
  assert.equal(second.channels.baseColor, 'asset_brick_prev');
});

test('hunt 1861/2: a preview image a campaign level still lists is not taken away', () => {
  // A campaign's dormant levels are not re-validated on every interactive edit, so an image a level
  // still lists has to be recognised by the cleanup itself rather than by the validator afterwards.
  const project = projectWithAssets('brick');
  const material = createMaterial(project, { name: 'Brick', channels: { baseColor: 'asset_brick' } });
  project.assets.push({ id: 'asset_brick_prev', name: 'Brick preview', kind: 'texture', width: 64, height: 64, src: png });
  material.preview = { size: 64, channels: { baseColor: 'asset_brick_prev' } };
  project.game = { version: 1, entry: 'level1', active: 'level1',
    levels: [{ id: 'level1', name: 'Level 1', assetIds: ['asset_brick', 'asset_brick_prev'], data: {} }] };

  removeMaterial(project, material.id);

  assert.deepEqual(project.assets.map(asset => asset.id).sort(), ['asset_brick', 'asset_brick_prev'],
    'the level lists the preview image as one of its own');
});
