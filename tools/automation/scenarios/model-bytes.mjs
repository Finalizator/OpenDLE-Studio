// A model the scene has never loaded, whose bytes are not in memory: the scene asks for them and
// adds the model when they arrive, instead of the editor rebuilding (and re-decoding) the level.
import { meshGLB } from '../../../shared/gltf.js';

function slab() {
  const positions = new Float32Array([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1, 0, 1, 0]);
  const indices = new Uint32Array([0, 2, 1, 0, 3, 2, 0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4]);
  return { bytes: [...meshGLB({ positions, indices })],
    src: `data:model/gltf-binary;base64,${Buffer.from(meshGLB({ positions, indices })).toString('base64')}` };
}

export async function run({ page }) {
  const steps = [];
  const check = (name, ok, detail) => {
    steps.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
    if (!ok) throw new Error(`${name}: ${JSON.stringify(detail)}\n${steps.map(step => `${step.ok ? 'ok  ' : 'FAIL'} ${step.name}`).join('\n')}`);
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const seen = () => page.evaluate(`(() => { const stats = window.__opendle.sceneStats();
    return { objects: stats.objects, rebuilds: Number(document.getElementById('scene-3d').dataset.rebuilds || 0) }; })()`);
  const model = slab();

  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate(`(() => {
    const project = window.__opendle.project();
    project.assets.push({ id: 'asset_embedded', name: 'Embedded.glb', kind: 'model', format: 'glb',
      src: '${model.src}', animations: [], modelBounds: { min: [-1, 0, -1], max: [1, 1, 1], size: [2, 1, 2] } });
    const player = project.map.entities.find(entity => entity.type === 'player');
    project.map.entities.push({ id: 'embedded', name: 'Embedded', type: 'decoration', x: player.x + 64, y: player.y,
      angle: 0, elevation: 0, modelAsset: 'asset_embedded', modelScale: 64 });
    window.__opendle.setProject(project);
  })()`);
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { timeout: 120000, interval: 200, label: 'the 3D view' });
  await wait(1000);
  const before = await seen();
  check('the scene is drawn', before.objects > 0, before);

  // A model held by file, with no bytes in memory — the state every saved project's models are in.
  await page.evaluate(`(() => {
    const project = window.__opendle.project();
    project.assets.push({ id: 'asset_byfile', name: 'ByFile.glb', kind: 'model', format: 'glb',
      file: 'assets/by-file.glb', animations: [], modelBounds: { min: [-1, 0, -1], max: [1, 1, 1], size: [2, 1, 2] } });
    const player = project.map.entities.find(entity => entity.type === 'player');
    project.map.entities.push({ id: 'byfile', name: 'By file', type: 'decoration', x: player.x + 192, y: player.y,
      angle: 0, elevation: 0, modelAsset: 'asset_byfile', modelScale: 64 });
    window.__opendle.setProject(project);
  })()`);
  await wait(1500);
  const waiting = await seen();
  check('nothing is drawn for it until its bytes arrive', waiting.objects === before.objects, { before, waiting });
  check('and the scene was not rebuilt to find that out', waiting.rebuilds === before.rebuilds, { before, waiting });

  // The bytes arrive — this is what the fetch does — and the model lands in the running scene.
  await page.evaluate(`(async () => {
    const { holdModelPayload } = await import('/shared/model-payload.js');
    const project = window.__opendle.project();
    holdModelPayload(project.assets.find(asset => asset.id === 'asset_byfile'), new Uint8Array(${JSON.stringify(model.bytes)}));
    window.__opendle.setProject(project);
  })()`);
  await page.waitFor(`window.__opendle.sceneStats().objects > ${before.objects}`, { timeout: 30000, interval: 200, label: 'the model whose bytes arrived' });
  await wait(600);
  const after = await seen();
  check('the model is drawn once its bytes are here', after.objects > before.objects, { before, after });
  check('still without a rebuild', after.rebuilds === before.rebuilds, { before, after });
  const errors = await page.evaluate('window.__opendle.errors()');
  check('no errors were logged', !errors?.length, errors);
  return steps;
}
