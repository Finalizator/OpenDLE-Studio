// "+ New layout": does it add an empty level beside the open one and open it, and does the map
// really start empty?
export async function run({ page }) {
  const steps = [];
  const check = (name, ok, detail) => {
    steps.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
    if (!ok) throw new Error(`${name}: ${JSON.stringify(detail)}\n${steps.map(step => `${step.ok ? 'ok  ' : 'FAIL'} ${step.name}`).join('\n')}`);
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const layouts = () => page.evaluate('window.__opendle.layouts()');
  const map = () => page.evaluate(`(() => { const project = window.__opendle.project();
    return { vertices: project.map.vertices.length, walls: project.map.walls.length,
      sectors: project.map.sectors.length, brushes: (project.map.brushes || []).length,
      entities: project.map.entities.map(entity => entity.type).sort() }; })()`);

  await page.evaluate('window.__opendle.newDocument()');
  await wait(300);
  const before = await layouts();
  const first = await map();
  // A single-document project is "Layout 1" rather than a campaign level; the first new layout is
  // what turns it into one.
  const single = await page.evaluate(`(() => { const single = document.getElementById('layout-single');
    return { hidden: single.hidden, text: single.textContent }; })()`);
  check('a single-document project shows one layout, not a campaign list', before.length === 0 && !single.hidden, { before, single });
  check('and it has its starter room', first.sectors === 1 && first.entities.includes('player'), first);

  await page.evaluate(`document.getElementById('new-layout').click()`);
  await page.waitFor(`window.__opendle.layouts().length === 2`, { timeout: 20000, interval: 200, label: 'the new layout' });
  await wait(400);
  const after = await layouts();
  const active = await page.evaluate(`(() => { const project = window.__opendle.project();
    return project.game.levels.find(level => level.id === project.game.active); })()`);
  const activeId = after.find(level => level.active)?.id;
  check('a second layout exists and is the one being edited', activeId === active?.id, { after, active });
  check('it is named for its place', /^Layout 2$/.test(active?.name || ''), active?.name);
  const created = await map();
  check('it starts empty: no geometry at all', created.vertices === 0 && created.walls === 0
    && created.sectors === 0 && created.brushes === 0, created);
  check('and one player start, which every map needs', created.entities.filter(type => type === 'player').length === 1, created);

  // The layout it was created from keeps the room it had.
  check('the layout it came from kept its room', after[0].entities === 2 && after[0].brushes === 0, after[0]);
  const listed = await page.evaluate(`[...document.querySelectorAll('#layout-levels .level-link')].map(row => row.textContent)`);
  check('the Layouts list shows both', listed.length === 2 && listed.some(text => /Layout 2/.test(text)), listed);

  // Drawing in the new layout works, which is the point of an empty one.
  await page.evaluate(`window.__opendle.tool('room')`);
  await page.drag({ x: 900, y: 500 }, { x: 1060, y: 620 }, { steps: 10 });
  await wait(600);
  const drawn = await map();
  check('a room drawn in it becomes its geometry', drawn.brushes === 1 || drawn.sectors === 1, drawn);

  // Undo takes the layout away with the rest of the edit history.
  await page.evaluate(`document.getElementById('undo').click()`);
  await wait(500);
  const undone = await map();
  check('undo removes the drawn room', undone.brushes === 0 && undone.sectors === 0, undone);
  const errors = await page.evaluate('window.__opendle.errors()');
  check('no errors were logged', !errors?.length, errors);
  return steps;
}
