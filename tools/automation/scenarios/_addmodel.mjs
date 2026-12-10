// Adds models to the real campaign in the 3D view — the case that used to recompile the scene and
// take the editor down. Every placement must add exactly one object and leave the build count alone.
import { readFileSync } from 'node:fs';

export async function run({ page }) {
  const file = process.argv.find(argument => argument.startsWith('--project='))?.slice('--project='.length)
    || 'data/projects/my-first-opendle-world-42/project.json';
  const stored = JSON.parse(readFileSync(file, 'utf8'));
  const project = stored.project || stored;
  const silent = 'data:audio/wav;base64,' + Buffer.from([
    0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20,
    16, 0, 0, 0, 1, 0, 1, 0, 0x44, 0xac, 0, 0, 0x88, 0x58, 1, 0, 2, 0, 16, 0,
    0x64, 0x61, 0x74, 0x61, 0, 0, 0, 0,
  ]).toString('base64');
  for (const asset of project.assets || []) {
    if (asset.kind !== 'sound' && asset.kind !== 'music') continue;
    delete asset.file;
    asset.src = silent;
  }
  await page.evaluate(`window.__opendle.setProject(${JSON.stringify(project)})`);
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { timeout: 300000, interval: 500, label: 'the 3D view' });

  const read = () => page.evaluate(`(() => { const stats = window.__opendle.sceneStats();
    return { objects: stats.objects, triangles: stats.triangles,
      rebuilds: Number(document.getElementById('scene-3d').dataset.rebuilds || 0),
      errors: window.__opendle.errors().length,
      placeholders: window.__opendle.sceneStats().placeholders ?? null }; })()`);
  const seen = [];
  const before = await read();
  seen.push(['start', before]);
  const added = [];
  for (let copy = 0; copy < 8; copy++) {
    await page.evaluate(`(() => { const project = window.__opendle.project();
      const source = project.map.entities.find(entity => entity.modelAsset);
      project.map.entities.push({ ...source, id: 'added_' + ${copy}, name: source.name + ' copy',
        x: source.x + 700 * (${copy} + 1) });
      window.__opendle.setProject(project); })()`);
    await new Promise(resolve => setTimeout(resolve, 1500));
    const after = await read();
    added.push(after);
    seen.push([`copy ${copy + 1}`, after]);
  }
  // Removing them must give the level back: same objects, same triangles, no rebuild.
  await page.evaluate(`(() => { const project = window.__opendle.project();
    project.map.entities = project.map.entities.filter(entity => !String(entity.id).startsWith('added_'));
    window.__opendle.setProject(project); })()`);
  await new Promise(resolve => setTimeout(resolve, 2500));
  const removed = await read();

  const problems = [];
  if (removed.objects !== before.objects) problems.push('deleting them left objects behind');
  if (removed.triangles !== before.triangles) problems.push('deleting them changed the level');
  if (removed.rebuilds !== before.rebuilds) problems.push('deleting them rebuilt the scene');
  if (added.some(after => after.rebuilds !== before.rebuilds)) problems.push('the scene was rebuilt');
  if (added.some(after => after.errors > before.errors)) problems.push('an error was logged');
  const grown = added[added.length - 1].objects - before.objects;
  return { before, grown, removed, problems, seen };
}
