export async function run({ page }) {
  let checks = 0;
  const check = (name, condition, detail) => {
    checks++;
    if (!condition) throw new Error(`${name}: ${JSON.stringify(detail)}`);
  };
  const screen = (x, y) => page.evaluate(`window.__opendle.worldToScreen(${x},${y},0)`);
  const brushes = () => page.evaluate('window.__opendle.brushes()');
  const clickWorld = async (x, y) => {
    const point = await screen(x, y);
    await page.press(point.x, point.y);
    await page.release(point.x, point.y);
  };
  const knife = () => page.evaluate(`window.__opendle.ui.click(
    window.__opendle.ui.find('Knife: split with a line', { within: '#inspector' }))`);

  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate('window.__opendle.projection("xy")');
  await page.evaluate('window.__opendle.tool("room")');
  await page.drag(await screen(-256, -160), await screen(-128, -32));
  await page.evaluate('window.__opendle.tool("select")');
  const original = await brushes();
  check('box is ready to cut', original.length === 1, original);
  await knife();
  await clickWorld(-192, -224);
  await clickWorld(-192, 32);
  await page.key('Escape');
  check('Escape cancels the knife', JSON.stringify(await brushes()) === JSON.stringify(original), await brushes());
  await knife();
  await clickWorld(-192, -224);
  await clickWorld(-192, 32);
  await page.key('Enter');
  const cut = await brushes();
  check('Enter keeps both halves', cut.length === 2, cut);
  const bounds = cut.map(brush => brush.bounds).sort((a, b) => a.x - b.x);
  check('knife follows the snapped line', Math.abs(bounds[0].x + 256) < .01
    && Math.abs(bounds[0].width - 64) < .01 && Math.abs(bounds[1].x + 192) < .01
    && Math.abs(bounds[1].width - 64) < .01, bounds);
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the original brush', JSON.stringify(await brushes()) === JSON.stringify(original), await brushes());
  await page.evaluate('document.getElementById("redo").click()');
  check('redo restores the split', (await brushes()).length === 2, await brushes());
  await page.evaluate('document.getElementById("undo").click()');
  await knife();
  await clickWorld(-192, -224);
  await clickWorld(-192, -224);
  await page.key('Enter');
  check('invalid line is reported without cutting', (await brushes()).length === 1
    && /line at least one unit/i.test(await page.evaluate('document.getElementById("status").textContent')),
    await page.evaluate('document.getElementById("status").textContent'));
  await clickWorld(-192, 32);
  await page.key('Enter');
  check('a failed cut can be corrected without restarting the tool', (await brushes()).length === 2, await brushes());
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { label: '3D editor' });
  check('both split solids remain available in 3D', (await page.evaluate('window.__opendle.state().brushes')) === 2);
  await page.evaluate('document.getElementById("undo").click()');
  await page.evaluate(`window.__opendle.ui.click(window.__opendle.ui.find('Hollow…', { within: '#inspector' }))`);
  const hollow = await page.evaluate('window.__opendle.selection()');
  check('hollow selects its resulting walls together', (await brushes()).length === 6
    && hollow?.kind === 'brush' && hollow.count === 6, { hollow, brushes: await brushes() });
  await page.waitFor('document.getElementById("scene-3d").dataset.transformAxes !== undefined', { label: '3D gizmo frame' });
  check('hollowed selection immediately shows move arrows',
    await page.evaluate('document.getElementById("scene-3d").dataset.transformAxes') === 'x,y,z',
    await page.evaluate('document.getElementById("scene-3d").dataset.transformAxes'));
  const beforeMove = await brushes();
  const gizmo = await page.evaluate(`(() => {
    const canvas = document.getElementById('scene-3d'), rect = canvas.getBoundingClientRect();
    const origin = canvas.dataset.gizmoOrigin.split(',').map(Number);
    const [x,y] = canvas.dataset.gizmoTips.split(';').find(entry => entry.startsWith('z:')).slice(2).split(',').map(Number);
    return { start: { x: rect.left + origin[0] + (x-origin[0])*.8, y: rect.top + origin[1] + (y-origin[1])*.8 },
      dx: x-origin[0], dy: y-origin[1] };
  })()`);
  const length = Math.hypot(gizmo.dx, gizmo.dy);
  await page.drag(gizmo.start, { x: gizmo.start.x + 80 * gizmo.dx / length,
    y: gizmo.start.y + 80 * gizmo.dy / length }, { steps: 8 });
  const afterMove = await brushes();
  const shifts = afterMove.map((brush, index) => brush.bounds.y - beforeMove[index].bounds.y);
  check('moving the hollowed selection carries every wall together', Math.abs(shifts[0]) >= 15
    && shifts.every(shift => Math.abs(shift - shifts[0]) < .01), shifts);
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the selected wall group', (await page.evaluate('window.__opendle.selection()'))?.count === 6,
    await page.evaluate('window.__opendle.selection()'));
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores original solid and selection', (await brushes()).length === 1
    && (await page.evaluate('window.__opendle.selection()'))?.kind === 'brush', await page.evaluate('window.__opendle.selection()'));
  const errors = await page.evaluate('window.__opendle.errors()');
  check('no page errors', errors.length === 0, errors);
  return { checks };
}
