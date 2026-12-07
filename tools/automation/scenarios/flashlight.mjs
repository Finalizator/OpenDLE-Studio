// The flashlight scriptlet, installed the way a person installs it: from the Engine scriptlets tab.
//
// The beam itself is covered by `test/flashlight.test.js`, which steps the runtime and reads the
// beam the renderer would draw; this scenario proves the discovery and install path a user takes,
// that what it installs is the game-wide setting rather than a lamp in this map, and that pressing
// F in the running game actually brightens the wall in front of the player.

export async function run({ page }) {
  const steps = [];
  const check = (name, ok, detail) => {
    steps.push({ name, ok, ...(detail === undefined ? {} : { detail }) });
    if (!ok) {
      const trail = steps.map(step => `${step.ok ? 'ok  ' : 'FAIL'} ${step.name}${step.detail === undefined ? '' : ` ${JSON.stringify(step.detail)}`}`);
      throw new Error(`${name}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}\n${trail.join('\n')}`);
    }
  };
  const wait = ms => new Promise(done => setTimeout(done, ms));

  await page.evaluate(`document.querySelector('[data-tab="scriptlets"]').click()`);
  await wait(900);
  const listed = await page.evaluate(`(() => {
    const panel = document.getElementById('scriptlets-panel');
    return { flash: /Flashlight/.test(panel.textContent), spray: /Spray/.test(panel.textContent),
      wall: /Wall walking/.test(panel.textContent) };
  })()`);
  check('the Engine scriptlets tab lists the shipped scriptlets, including Flashlight',
    listed.flash && listed.spray && listed.wall, listed);

  const clicked = await page.evaluate(`(() => {
    const card = [...document.querySelectorAll('#scriptlets-panel *')]
      .find(node => /Flashlight/.test(node.textContent || '') && node.querySelector('button'));
    const button = card?.querySelector('button');
    button?.click();
    return button?.textContent?.trim() || null;
  })()`);
  check('the Flashlight card offers an install button', clicked === 'Add to project', clicked);
  await wait(1200);

  const installed = await page.evaluate(`(() => { const project = window.__opendle.project();
    const sheet = (project.eventSheets || []).find(item => item.name === 'Flashlight');
    return { sheets: (project.eventSheets || []).map(item => item.name),
      scope: sheet?.scope || null,
      rules: sheet ? project.events.filter(event => event.sheetId === sheet.id).map(event => event.name) : [],
      actions: sheet ? project.events.filter(event => event.sheetId === sheet.id)
        .flatMap(event => (event.actions || []).map(action => action.type)) : [],
      lamps: project.map.entities.filter(entity => entity.type === 'light').map(entity => entity.name),
      variable: project.variables?.flashlight,
      flashlight: project.flashlight };
  })()`);
  check('installing it gives the game a flashlight setting, not a lamp in this map',
    installed.flashlight?.enabled === true && installed.lamps.length === 0, installed);
  check('with the shipped beam: a narrow cone, off until the player presses the key',
    installed.flashlight?.light?.cone < 180 && installed.flashlight?.key === 'KeyF', installed.flashlight);
  check('and the scripts: a hint, the beam and the key that switches it',
    installed.sheets.includes('Flashlight') && installed.rules.length === 3 &&
      installed.actions.includes('flashlightSet') && installed.actions.includes('flashlightToggle'), installed.rules);
  check('on a sheet that runs on every level of the game, so the torch is scripted on the next map too',
    installed.scope === 'game', installed.scope);
  check('and no toggle variable left behind for the engine to disagree with', installed.variable === undefined, installed.variable);

  // ---- The sheet, as the author sees it: the scripts are there to read and edit, and the sheet
  // says it runs on every level.
  await page.evaluate(`document.querySelector('[data-tab="events"]').click()`);
  await wait(700);
  const shown = await page.evaluate(`(() => {
    const link = [...document.querySelectorAll('#engine-sheets .tree-link')].find(node => node.textContent.startsWith('Flashlight ('));
    link?.click();
    return { listed: Boolean(link), label: link?.textContent || null };
  })()`);
  check('the Engine sheet list shows the flashlight with its three rules and the all-levels mark',
    shown.listed && shown.label.startsWith('Flashlight (3)') && shown.label.includes('[all levels]'), shown);
  await wait(700);
  const header = await page.evaluate(`(() => {
    const box = [...document.querySelectorAll('#sheet-properties label')]
      .find(node => /Runs on every level/.test(node.textContent));
    const input = box?.querySelector('input');
    return { present: Boolean(box), checked: Boolean(input?.checked),
      title: document.getElementById('sheet-title').textContent,
      rules: [...document.querySelectorAll('#event-list .event-card')].length };
  })()`);
  check('and opening it shows the all-levels switch on, with the three scripts in the sheet',
    header.present && header.checked && header.title === 'Engine / Flashlight' && header.rules === 3, header);

  // ---- The beam in the game's own renderer: play the level and read the framebuffer.
  //
  // This is the part a person sees and a unit test cannot: the wall in front of the player has to
  // get brighter when F is pressed, which needs the runtime rule, the light selection, the brush
  // and sector shading and the WebGL readback all to agree.
  await page.evaluate(`document.getElementById('play').click()`);
  await page.waitFor(`window.__opendle.play.info().playing === true`, { timeout: 180000, label: 'the playtest renderer' });
  await wait(3000);
  const brightness = pixel => (Array.isArray(pixel) ? pixel[0] + pixel[1] + pixel[2] : -1);
  // A 3x3 grid, because where the beam lands on screen depends on what the player is facing: the
  // point of the check is that the beam brightens *something*, and nothing brightens if the
  // shading is not reaching the surface.
  const GRID = [[0.35, 0.6], [0.5, 0.6], [0.65, 0.6], [0.35, 0.5], [0.5, 0.5], [0.65, 0.5],
    [0.35, 0.4], [0.5, 0.4], [0.65, 0.4]];
  const readPlay = () => page.evaluate(`({ info: window.__opendle.play.info(),
    pixels: ${JSON.stringify(GRID)}.map(([x, y]) => window.__opendle.play.probe(x, y)) })`);
  const dark = await readPlay();
  check('the playtest renderer is readable',
    dark.pixels?.length === 9 && dark.pixels.every(pixel => Array.isArray(pixel) && pixel.length === 4), dark.pixels);
  await page.evaluate(`document.getElementById('preview').focus()`);
  await page.evaluate(`window.__opendle.ui.press('KeyF')`);
  await wait(1200);
  const lit = await readPlay();
  check('pressing F in the running game puts the lamp into the light slot',
    lit.info.lighting?.lights?.drawn >= 1, lit.info.lighting?.lights);
  const deltas = (lit.pixels || []).map((pixel, at) => brightness(pixel) - brightness(dark.pixels?.[at]));
  check('and the beam brightens what it is pointed at',
    deltas.some(delta => delta > 8), { before: dark.pixels, after: lit.pixels, deltas,
      slot: lit.info.lighting?.lights?.slot0 });

  // Removal is covered by `test/flashlight.test.js`: the editor asks for confirmation, and the
  // automation dialog policy answers a prompt that mentions undoing with "no".
  const errors = await page.evaluate('window.__opendle.errors()');
  check('no page error was produced along the way', errors.length === 0, errors);
  return { steps, checks: steps.length };
}
