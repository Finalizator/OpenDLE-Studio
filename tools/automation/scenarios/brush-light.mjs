// Dynamic lights on hand-drawn brush surfaces, in the game's own renderer.
//
// A brush belongs to no sector, so it has no Doom light level to start from; the brush material was
// drawn unlit, which meant a lamp pointed at a hand-drawn wall did nothing and a flashlight had
// nothing to cut through. The editor's 3D view still draws brushes flat (they are being edited),
// so the evidence has to come from the playtest renderer: draw a box, darken the brush level, play
// the level and read the framebuffer before and after pressing F.

const wait = ms => new Promise(done => setTimeout(done, ms));

export async function run({ page }) {
  const steps = [];
  const check = (name, ok, detail) => {
    steps.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
    if (!ok) {
      const trail = steps.map(step => `${step.ok ? 'ok  ' : 'FAIL'} ${step.name}${step.detail === undefined ? '' : ` ${JSON.stringify(step.detail)}`}`);
      throw new Error(`${name}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}\n${trail.join('\n')}`);
    }
  };

  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate('window.__opendle.projection("xy")');
  await page.evaluate('window.__opendle.tool("room")');
  await wait(300);
  // A solid box east of the player start (-180, 0), facing the way the player looks.
  const from = await page.evaluate('window.__opendle.worldToScreen(-140, -80)');
  const to = await page.evaluate('window.__opendle.worldToScreen(-20, 80)');
  await page.drag(from, to, { steps: 10 });
  await wait(400);
  const brushes = await page.evaluate('window.__opendle.state().brushes');
  check('a brush box stands in front of the player', brushes === 1, brushes);

  // The flashlights the beam; the brush level is what gives it something to light.
  await page.evaluate(`(() => {
    const project = structuredClone(window.__opendle.project());
    project.environment.lighting = { ...(project.environment.lighting || {}), brush: 0.2 };
    window.__opendle.setProject(project);
  })()`);
  await wait(400);
  check('the brush light level is stored',
    (await page.evaluate('window.__opendle.project().environment.lighting.brush')) === 0.2);

  await page.evaluate(`(() => { document.querySelector('[data-tab="scriptlets"]').click(); })()`);
  await wait(900);
  const clicked = await page.evaluate(`(() => {
    const card = [...document.querySelectorAll('#scriptlets-panel *')]
      .find(node => /Flashlight/.test(node.textContent || '') && node.querySelector('button'));
    const button = card?.querySelector('button');
    button?.click();
    return button?.textContent?.trim() || null;
  })()`);
  check('the flashlight installs into the project', clicked === 'Add to project', clicked);
  await wait(1000);

  await page.evaluate(`document.getElementById('play').click()`);
  await page.waitFor(`window.__opendle.play.info().playing === true`, { timeout: 180000, label: 'the playtest renderer' });
  await wait(3000);
  const brightness = pixel => (Array.isArray(pixel) ? pixel[0] + pixel[1] + pixel[2] : -1);
  const GRID = [[0.35, 0.6], [0.5, 0.6], [0.65, 0.6], [0.35, 0.5], [0.5, 0.5], [0.65, 0.5],
    [0.35, 0.4], [0.5, 0.4], [0.65, 0.4]];
  const read = () => page.evaluate(`({ info: window.__opendle.play.info(),
    pixels: ${JSON.stringify(GRID)}.map(([x, y]) => window.__opendle.play.probe(x, y)) })`);

  const dark = await read();
  check('the renderer holds the darkened brush level', dark.info.lighting?.brush === .2, dark.info.lighting?.brush);
  check('the playtest renderer is readable',
    dark.pixels?.length === 9 && dark.pixels.every(pixel => Array.isArray(pixel) && pixel.length === 4), dark.pixels);

  await page.evaluate(`document.getElementById('preview').focus()`);
  await page.evaluate(`window.__opendle.ui.press('KeyF')`);
  await wait(1200);
  const lit = await read();
  const deltas = (lit.pixels || []).map((pixel, at) => brightness(pixel) - brightness(dark.pixels?.[at]));
  check('the brush wall in the beam gets brighter once the lamp is on',
    deltas.some(delta => delta > 8), { before: dark.pixels, after: lit.pixels, deltas });
  // The darkened level has to be visible too, or "the lamp lights it" could be a brush that is
  // already white. At a fifth of its texture a dark surface stays well under full white.
  check('and the brush level really darkened it',
    Math.max(...dark.pixels.map(brightness)) < 720, dark.pixels.map(brightness));

  const errors = await page.evaluate('window.__opendle.errors()');
  check('no page error was produced along the way', errors.length === 0, errors);
  return { steps, checks: steps.length };
}
