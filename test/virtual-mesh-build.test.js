import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildVirtualMeshRuntime } from '../tools/build-virtual-mesh.mjs';
import { gameVendorFiles, resolveGameImport } from '../server/game-build.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('virtual-mesh runtime bundles its worker under the served vendor path', async () => {
  await buildVirtualMeshRuntime();
  const engine = await readFile(resolve(root, 'public/vendor/virtual-mesh/engine.js'), 'utf8');
  const workerUrl = engine.match(/["'](\/vendor\/virtual-mesh\/assets\/decode-worker-[^"']+\.js)["']/)?.[1];

  assert.ok(workerUrl, 'engine bundle should reference its worker under /vendor/virtual-mesh/');
  const worker = resolve(root, 'public', workerUrl.slice(1));
  assert.ok((await stat(worker)).size > 0);

  assert.deepEqual(resolveGameImport('public/render.js', '/vendor/virtual-mesh/engine.js'), {
    skip: 'virtual-mesh runtime',
  });
  const packaged = gameVendorFiles(root, { virtualMesh: true }).map(file => file.path);
  assert.ok(packaged.includes('vendor/virtual-mesh/engine.js'));
  assert.ok(packaged.includes(`vendor/virtual-mesh/${workerUrl.slice('/vendor/virtual-mesh/'.length)}`));
});
