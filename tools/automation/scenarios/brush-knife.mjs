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
  const errors = await page.evaluate('window.__opendle.errors()');
  check('no page errors', errors.length === 0, errors);
  return { checks };
}
