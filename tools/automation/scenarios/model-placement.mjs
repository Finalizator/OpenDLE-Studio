// Placing a model into a running 3D view must add it there, not decode the whole level again.
import { meshGLB } from '../../../shared/gltf.js';

function slabModel(name) {
  const positions = new Float32Array([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1, 0, 1, 0]);
  const indices = new Uint32Array([0, 2, 1, 0, 3, 2, 0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4]);
  return { name, src: `data:model/gltf-binary;base64,${Buffer.from(meshGLB({ positions, indices })).toString('base64')}` };
}

export async function run({ page }) {
  const steps = [];
  const check = (name, ok, detail) => {
    steps.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
    if (!ok) throw new Error(`${name}: ${JSON.stringify(detail)}\n${steps.map(step => `${step.ok ? 'ok  ' : 'FAIL'} ${step.name}`).join('\n')}`);
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const first = slabModel('First.glb'), second = slabModel('Second.glb');

  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate(`(() => {
    const project = window.__opendle.project();
    project.assets.push({ id: 'asset_first', name: ${JSON.stringify(first.name)}, kind: 'model', format: 'glb',
      src: '${first.src}', animations: [], modelBounds: { min: [-1, 0, -1], max: [1, 1, 1], size: [2, 1, 2] } });
    const player = project.map.entities.find(entity => entity.type === 'player');
    project.map.entities.push({ id: 'first', name: 'First', type: 'decoration', x: player.x + 64, y: player.y,
      angle: 0, elevation: 0, modelAsset: 'asset_first', modelScale: 64 });
    window.__opendle.setProject(project);
  })()`);
  const seen = () => page.evaluate(`(() => { const stats = window.__opendle.sceneStats();
    return { objects: stats.objects, rebuilds: Number(document.getElementById('scene-3d').dataset.rebuilds || 0) }; })()`);
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { timeout: 120000, interval: 200, label: 'the 3D view' });
  await wait(1200);
  const before = await seen();
  check('the first model is drawn', before.objects > 0, before);
  check('the view was built once', before.rebuilds === 1, before);

  // A second model, placed into the running view.
  const assets = await page.evaluate(`(() => {
    const project = window.__opendle.project();
    project.assets.push({ id: 'asset_second', name: ${JSON.stringify(second.name)}, kind: 'model', format: 'glb',
      src: '${second.src}', animations: [], modelBounds: { min: [-1, 0, -1], max: [1, 1, 1], size: [2, 1, 2] } });
    const player = project.map.entities.find(entity => entity.type === 'player');
    project.map.entities.push({ id: 'second', name: 'Second', type: 'decoration', x: player.x + 192, y: player.y,
      angle: 0, elevation: 0, modelAsset: 'asset_second', modelScale: 64 });
    window.__opendle.setProject(project);
    return project.map.entities.length;
  })()`);
  // The model arrives in the running scene; a full rebuild would show up as a second build.
  await page.waitFor(`window.__opendle.sceneStats().objects > ${before.objects}`, { timeout: 60000, interval: 200, label: 'the placed model' });
  await wait(600);
  const after = await seen();
  check('the placed model is drawn', after.objects > before.objects, { before, after, assets });
  check('and the scene was not rebuilt for it', after.rebuilds === before.rebuilds, { before, after });

  // Editing the object it created still works: the scene keeps its identity.
  await page.evaluate(`(() => { const project = window.__opendle.project();
    project.map.entities.find(entity => entity.id === 'second').x += 32;
    window.__opendle.setProject(project); })()`);
  await wait(600);
  const moved = await seen();
  check('moving it afterwards does not rebuild either', moved.rebuilds === before.rebuilds, moved);

  // Deleting it takes its meshes with it. An object that left the document used to stay in the
  // scene graph — drawn, and never freed — which is what made an editing session climb.
  await page.evaluate(`(() => { const project = window.__opendle.project();
    project.map.entities = project.map.entities.filter(entity => entity.id !== 'second');
    window.__opendle.setProject(project); })()`);
  await wait(800);
  const deleted = await seen();
  check('deleting it leaves nothing behind', deleted.objects === before.objects, { before, deleted });
  check('and does not rebuild the scene', deleted.rebuilds === before.rebuilds, deleted);
  const errors = await page.evaluate('window.__opendle.errors()');
  check('no errors were logged', !errors?.length, errors);
  return steps;
}
