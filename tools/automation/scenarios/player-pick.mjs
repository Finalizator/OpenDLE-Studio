// Can the player start be clicked in 3D, even with its sprite hidden inside a model standing on it?
import { readFileSync } from 'node:fs';

const MODEL = readFileSync(new URL('./collision-moves.mjs', import.meta.url), 'utf8').match(/'(data:model[^']+)'/)[1];

export async function run({ page }) {
  const steps = [];
  const check = (name, ok, detail) => {
    steps.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
    if (!ok) throw new Error(`${name}: ${JSON.stringify(detail)}\n${steps.map(step => `${step.ok ? 'ok  ' : 'FAIL'} ${step.name}`).join('\n')}`);
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const player = () => page.evaluate(`(() => { const e = window.__opendle.project().map.entities.find(i => i.type === 'player');
    return { id: e.id, x: e.x, y: e.y }; })()`);

  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate(`(() => {
    const project = window.__opendle.project();
    project.assets.push({ id: 'model_box', name: 'Box model', kind: 'model', format: 'glb',
      src: '${MODEL}', animations: [], modelBounds: { min: [-16,-16,-16], max: [16,16,16], size: [32,32,32] } });
    const player = project.map.entities.find(entity => entity.type === 'player');
    project.map.entities.push({ id: 'shell', name: 'Shell', type: 'decoration', x: player.x, y: player.y,
      angle: 0, elevation: 32, modelAsset: 'model_box', modelScale: 2 });
    window.__opendle.setProject(project);
  })()`);
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { timeout: 120000, interval: 200, label: 'the 3D view' });
  const start = await player();
  await page.evaluate(`window.__opendle.focus({ x: ${start.x}, y: ${start.y}, z: 0 }, { distance: 520, angle: 0.6, pitch: -0.5 })`);
  await wait(900);

  const before = await page.evaluate('window.__opendle.selection()');
  check('nothing is selected to begin with', before?.id !== start.id, before);
  const foot = await page.evaluate(`window.__opendle.worldToScreen(${start.x}, ${start.y}, 0)`);
  const on = { x: foot.x, y: foot.y - 14 };
  await page.move(on.x, on.y);
  await page.press(on.x, on.y);
  await page.release(on.x, on.y);
  await wait(500);
  const picked = await page.evaluate('window.__opendle.selection()');
  check('clicking the player start icon selects the player start', picked?.kind === 'entity' && picked?.id === start.id, { picked, foot });

  // Clicking somewhere empty and back again: the icon still wins over the model drawn around it.
  const away = await page.evaluate(`window.__opendle.worldToScreen(${start.x + 400}, ${start.y - 400}, 0)`);
  await page.move(away.x, away.y); await page.press(away.x, away.y); await page.release(away.x, away.y);
  await wait(400);
  await page.move(on.x, on.y); await page.press(on.x, on.y); await page.release(on.x, on.y);
  await wait(400);
  const again = await page.evaluate('window.__opendle.selection()');
  check('the icon is picked again after selecting something else', again?.id === start.id, again);

  const errors = await page.evaluate('window.__opendle.errors()');
  check('no errors were logged', !errors?.length, errors);
  return { steps };
}
