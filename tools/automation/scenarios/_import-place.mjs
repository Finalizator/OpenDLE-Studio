// The user's flow: a model imported while the level is open (its bytes are a data URL until the
// next save), then placed. Measured in pixels.
import { readFileSync } from 'node:fs';

const FILE = 'data/projects/my-first-opendle-world-42/assets/after-the-rain-vr-sound2-glb-9002fe21.glb';
const CHUNK = 24 * 1024 * 1024;

export async function run({ page }) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const base64 = readFileSync(FILE).toString('base64');
  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate(`Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true })`);
  await page.evaluate(`localStorage.setItem('opendle-engine-tweaks', ${JSON.stringify(JSON.stringify({ modelTextureBudgetMP: 64 }))})`);
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { timeout: 300000, interval: 300, label: 'the 3D view' });
  await wait(1500);
  await page.evaluate('window.__b64 = []');
  for (let at = 0; at < base64.length; at += CHUNK) {
    await page.evaluate(`window.__b64.push(${JSON.stringify(base64.slice(at, at + CHUNK))})`);
  }
  // The import: the asset carries its bytes as a data URL, exactly as the file picker leaves it.
  await page.evaluate(`(() => {
    const url = 'data:model/gltf-binary;base64,' + window.__b64.join('');
    window.__b64 = null;
    const project = window.__opendle.project();
    project.assets.push({ id: 'asset_imported', name: 'imported.glb', kind: 'model', format: 'glb', src: url,
      animations: [], modelBounds: { min: [-1, 0, -1], max: [1, 2, 1], size: [2, 2, 2] } });
    const player = project.map.entities.find(entity => entity.type === 'player');
    project.map.entities.push({ id: 'imported', name: 'Imported', type: 'decoration', x: player.x + 200,
      y: player.y, angle: 0, elevation: 0, modelAsset: 'asset_imported', modelScale: 8 });
    window.__opendle.setProject(project);
  })()`);
  await wait(9000);

  const measure = () => page.evaluate(`(() => { const entity = window.__opendle.project().map.entities.find(entry => entry.id === 'imported');
    window.__opendle.focus([entity.x, entity.elevation + 60, entity.y], { distance: 900 }); return null; })()`)
    .then(() => wait(1200))
    .then(() => page.evaluate(`(() => {
      const probe = window.__opendle.sceneStats().probe;
      let lit = 0, strongly = 0, total = 0;
      for (const x of [.35, .42, .5, .58, .65]) for (const y of [.35, .42, .5, .58, .65]) {
        const pixel = probe(x, y);
        if (!pixel || pixel.error) return { error: pixel?.error || 'no pixel' };
        const [r, g, b] = pixel.map(value => value * 255);
        const high = Math.max(r, g, b), low = Math.min(r, g, b);
        total++;
        if (high > 70) lit++;
        if (high > 60 && high - low > 25) strongly++;
      }
      const stats = window.__opendle.sceneStats();
      return { lit: Math.round(lit / total * 100), colourful: Math.round(strongly / total * 100),
        objects: stats.objects, rebuilds: Number(document.getElementById('scene-3d').dataset.rebuilds || 0),
        materials: (window.__opendle.modelMaterials() || []).slice(0, 2).map(entry => JSON.stringify(entry)),
        raw: (() => { const scene = document.getElementById('scene-3d'); return null; })() }; })()`));

  const steps = [['the imported model placed', await measure()]];
  await page.evaluate(`(() => { const project = window.__opendle.project();
    project.map.entities.find(entry => entry.type === 'player').x += 16;
    window.__opendle.setProject(project); })()`);
  await wait(2000);
  steps.push(['after one more edit', await measure()]);
  const errors = await page.evaluate('window.__opendle.errors().slice(0, 3)');
  for (const [step, result] of steps) {
    if (result.error || result.lit < 20 || result.colourful < 20 || result.rebuilds !== 1) {
      throw new Error(`${step}: ${JSON.stringify(result)}`);
    }
  }
  if (errors.length) throw new Error(`Editor errors: ${JSON.stringify(errors)}`);
  return { steps, errors };
}
