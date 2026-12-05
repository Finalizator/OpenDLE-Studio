// The flashlight scriptlet, installed the way a person installs it: from the Engine scriptlets tab.
//
// The rule behaviour itself is covered by `test/flashlight.test.js`, which steps the runtime; this
// scenario proves the discovery and install path a user actually takes, and that the lamp it adds
// is a real object in the project.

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
      rules: sheet ? project.events.filter(event => event.sheetId === sheet.id).map(event => event.name) : [],
      lamps: project.map.entities.filter(entity => entity.type === 'light').map(entity => entity.name),
      variable: project.variables?.flashlight,
      intensity: project.map.entities.find(entity => entity.name === 'Flashlight')?.light?.intensity,
      cone: project.map.entities.find(entity => entity.name === 'Flashlight')?.light?.cone };
  })()`);
  check('installing it adds the sheet with its three rules',
    installed.sheets.includes('Flashlight') && installed.rules.length === 3, installed.rules);
  check('it adds the lamp it drives, off, as a narrow cone',
    installed.lamps.includes('Flashlight') && installed.intensity === 0 && installed.cone < 180, installed);
  check('and the variable the toggle writes', installed.variable === 0, installed.variable);

  // Removal is covered by `test/flashlight.test.js`: the editor asks for confirmation, and the
  // automation dialog policy answers a prompt that mentions undoing with "no".
  const errors = await page.evaluate('window.__opendle.errors()');
  check('no page error was produced along the way', errors.length === 0, errors);
  return { steps, checks: steps.length };
}
