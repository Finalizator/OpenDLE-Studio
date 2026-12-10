// Repeated edits and repeated placements: does the renderer's memory come back?
import { meshGLB } from '../../../shared/gltf.js';

function model(n = 40) {
  const positions = [], indices = [];
  for (let row = 0; row <= n; row++) for (let column = 0; column <= n; column++) {
    positions.push(column / n, (row % 2) * .05, row / n);
  }
  for (let row = 0; row < n; row++) for (let column = 0; column < n; column++) {
    const at = row * (n + 1) + column;
    indices.push(at, at + n + 1, at + 1, at + 1, at + n + 1, at + n + 2);
  }
  return `data:model/gltf-binary;base64,${Buffer.from(meshGLB({ positions, indices })).toString('base64')}`;
}

export async function run({ page }) {
  const src = model();
  const rounds = Number(process.env.LEAK_ROUNDS || 25);
  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate(`(() => {
    const project = window.__opendle.project();
    project.assets.push({ id: 'asset_a', name: 'A.glb', kind: 'model', format: 'glb', src: '${src}',
      animations: [], modelBounds: { min: [0, 0, 0], max: [1, 1, 1], size: [1, 1, 1] } });
    const player = project.map.entities.find(entity => entity.type === 'player');
    project.map.entities.push({ id: 'a', name: 'A', type: 'decoration', x: player.x + 64, y: player.y,
      angle: 0, elevation: 0, modelAsset: 'asset_a', modelScale: 64 });
    window.__opendle.setProject(project);
  })()`);
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { timeout: 120000, interval: 200, label: 'the 3D view' });
  await new Promise(resolve => setTimeout(resolve, 2000));
  const mark = async label => ({ label, ...(await page.evaluate(`(() => { const stats = window.__opendle.sceneStats();
    return { objects: stats.objects, rebuilds: Number(document.getElementById('scene-3d').dataset.rebuilds || 0) }; })()`)) });
  const marks = [await mark('start')];
  // Moves: the scene is updated in place every time.
  for (let round = 0; round < rounds; round++) {
    await page.evaluate(`(() => { const project = window.__opendle.project();
      project.map.entities.find(entity => entity.id === 'a').x += 8; window.__opendle.setProject(project); })()`);
    await new Promise(resolve => setTimeout(resolve, 120));
  }
  marks.push(await mark('moves'));
  // Placements: the same model added and removed again.
  const placements = Number(process.env.LEAK_PLACEMENTS || 6);
  for (let round = 0; round < placements; round++) {
    await page.evaluate(`(() => { const project = window.__opendle.project();
      const player = project.map.entities.find(entity => entity.type === 'player');
      project.map.entities.push({ id: 'copy${round}', name: 'Copy', type: 'decoration', x: player.x + 96,
        y: player.y + 64, angle: 0, elevation: 0, modelAsset: 'asset_a', modelScale: 64 });
      window.__opendle.setProject(project); })()`);
    await new Promise(resolve => setTimeout(resolve, 700));
    await page.evaluate(`(() => { const project = window.__opendle.project();
      project.map.entities = project.map.entities.filter(entity => !entity.id.startsWith('copy'));
      window.__opendle.setProject(project); })()`);
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  marks.push(await mark('placements'));
  await new Promise(resolve => setTimeout(resolve, 4000));
  marks.push(await mark('settled'));
  return marks;
}
