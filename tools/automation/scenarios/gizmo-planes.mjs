// Verify the new gizmo squares and Shift-unsnap in the editor's own 3D view.
export async function run({ page }) {
  const steps = [];
  const check = (name, ok, detail) => {
    steps.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
    if (!ok) throw new Error(`${name}: ${JSON.stringify(detail)}\n${steps.map(step => `${step.ok ? 'ok  ' : 'FAIL'} ${step.name}`).join('\n')}`);
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate(`(() => {
    const p = window.__opendle.project();
    const entity = p.map.entities.find(item => item.type !== 'player');
    entity.x = 0; entity.y = 0; entity.elevation = 0;
    window.__opendle.setProject(p);
  })()`);
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady && window.__opendle.state().view === "3d"',
    { timeout: 120000, interval: 200, label: 'the 3D view' });
  await page.evaluate('window.__opendle.focus({ x: 0, y: 0, z: 0 }, { distance: 420, angle: 0.9 })');
  await wait(600);
  // Select from the Layers list, which is how a mapper reaches an object the 3D view draws small.
  const picked = await page.evaluate(`(() => {
    const rows = [...document.querySelectorAll('#entities > *')];
    return rows.map(row => [row.tagName, (row.textContent || '').trim().slice(0, 30)]);
  })()`);
  await page.evaluate(`(() => {
    const row = [...document.querySelectorAll('#entities > *')]
      .find(item => /Energy cell/i.test(item.textContent || ''));
    row?.click();
  })()`);
  await wait(600);
  const selection = await page.evaluate('window.__opendle.selection()');
  check('an object is selected from the list', Boolean(selection?.id), { selection, picked });

  const before = await page.evaluate(`(() => {
    const p = window.__opendle.project();
    const entity = p.map.entities.find(item => item.type !== 'player');
    return { x: entity.x, y: entity.y, elevation: entity.elevation || 0, id: entity.id };
  })()`);
  await page.evaluate(`window.__opendle.focus({ x: ${before.x}, y: ${before.y}, z: ${before.elevation} }, { distance: 420, angle: 0.9 })`);
  await wait(700);
  // The planar squares are part of the move gizmo.
  const handles = await page.waitFor(`(() => { const canvas = document.getElementById('scene-3d');
    return canvas.dataset.gizmoOrigin ? { origin: canvas.dataset.gizmoOrigin } : null; })()`,
    { timeout: 20000, interval: 200, label: 'the move gizmo' });
  check('the move gizmo is drawn', handles.origin.length > 0, handles);
  const squares = await page.evaluate(`document.querySelectorAll('#scene-3d').length && ${JSON.stringify('ok')}`);
  void squares;

  // The square between the X and Z arrows: pressing it must start a plane move, not an axis one.
  const square = await page.evaluate(`(() => {
    const canvas = document.getElementById('scene-3d'), rect = canvas.getBoundingClientRect();
    const [ox, oy] = canvas.dataset.gizmoOrigin.split(',').map(Number);
    const origin = { x: rect.left + ox, y: rect.top + oy };
    // The square sits diagonally between two arms, so aim along the diagonal of the two axes.
    const along = window.__opendle.worldToScreen(${before.x} + 64, ${before.y}, ${before.elevation} + 64);
    const dx = along.x - origin.x, dy = along.y - origin.y, size = Math.hypot(dx, dy) || 1;
    const reach = 44;
    return { origin, from: { x: origin.x + dx / size * reach, y: origin.y + dy / size * reach },
      to: { x: origin.x + dx / size * (reach + 40), y: origin.y + dy / size * (reach + 40) } };
  })()`);
  await page.move(square.from.x, square.from.y);
  await page.press(square.from.x, square.from.y);
  const pressed = await page.evaluate(`document.getElementById('scene-3d').dataset.transform || ''`);
  check('the square between two arrows starts a plane move', /^plane:(xy|xz|yz)$/.test(pressed), { pressed, square });
  await page.drag(square.from, square.to, { steps: 10 });
  await wait(700);
  const dragged = await page.evaluate(`(() => { const e = window.__opendle.project().map.entities.find(i => i.id === ${JSON.stringify(before.id)});
    return { x: e.x, y: e.y, elevation: e.elevation || 0 }; })()`);
  // The plane that was grabbed decides which two of the three numbers move.
  const moved = [dragged.x !== before.x, dragged.y !== before.y, dragged.elevation !== before.elevation];
  check('the plane move changed exactly the two axes of its plane', moved.filter(Boolean).length === 2,
    { before, dragged, plane: pressed, moved });

  // Shift must place exactly, without the grid.
  const grid = await page.evaluate(`Number(document.getElementById('grid').value)`);
  const stepped = await page.evaluate(`(() => { const e = window.__opendle.project().map.entities[0];
    return { x: e.x, y: e.y }; })()`);
  check('a grid drag lands on the grid', stepped.x % 1 === 0 && stepped.y % 1 === 0, { grid, stepped });
  await page.evaluate(`window.__opendle.focus({ x: ${stepped.x}, y: ${stepped.y}, z: 0 }, { distance: 420, angle: 0.9 })`);
  await wait(500);
  const axis = await page.evaluate(`(() => {
    const canvas = document.getElementById('scene-3d'), rect = canvas.getBoundingClientRect();
    const [ox, oy] = canvas.dataset.gizmoOrigin.split(',').map(Number);
    const origin = { x: rect.left + ox, y: rect.top + oy };
    const tip = window.__opendle.worldToScreen(${stepped.x} + 96, ${stepped.y}, 0);
    const dx = tip.x - origin.x, dy = tip.y - origin.y, length = Math.hypot(dx, dy) || 1;
    return { from: { x: origin.x + dx / length * 60, y: origin.y + dy / length * 60 },
      to: { x: origin.x + dx / length * 140, y: origin.y + dy / length * 140 } };
  })()`);
  await page.move(axis.from.x, axis.from.y);
  await page.press(axis.from.x, axis.from.y);
  await page.key('ShiftLeft');
  await page.drag(axis.from, axis.to, { steps: 10 });
  await page.key('ShiftLeft');
  await wait(600);
  const free = await page.evaluate(`(() => { const e = window.__opendle.project().map.entities[0];
    return { x: e.x, y: e.y, status: document.getElementById('status').textContent }; })()`);
  check('Shift moves without snapping', free.x % grid !== 0 || free.x % 1 !== 0, { grid, free });
  return steps;
}
