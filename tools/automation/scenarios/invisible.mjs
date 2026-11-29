// A brush that is invisible in game and still solid, driven through the real window.
//
// The promise is threefold, and each part failed the others before:
//   1. the Brush inspector and the brush menu both toggle it;
//   2. the 3D view — which previews what the game draws — stops drawing it while the brush stays;
//   3. the plan still shows it and can still select it, because that is the only place it exists.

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
  const state = () => page.evaluate('window.__opendle.state()');
  const brushes = () => page.evaluate('window.__opendle.brushes()');
  const screen = (x, y, z = 0) => page.evaluate(`window.__opendle.worldToScreen(${x}, ${y}, ${z})`);
  /** The checkbox the inspector builds for a brush, found by its own label. */
  const visibilityBox = () => page.evaluate(`(() => {
    const box = [...document.querySelectorAll('#inspector input[type=checkbox]')]
      .find(input => input.parentElement.textContent.includes('Invisible in game'));
    return box ? { checked: box.checked } : null;
  })()`);
  const setVisibility = checked => page.evaluate(`(() => {
    const box = [...document.querySelectorAll('#inspector input[type=checkbox]')]
      .find(input => input.parentElement.textContent.includes('Invisible in game'));
    if (!box) return false;
    box.checked = ${checked};
    box.dispatchEvent(new Event('change'));
    return true;
  })()`);
  const stableCanvas = async () => {
    let previous = null;
    for (let attempt = 0; attempt < 60; attempt++) {
      const rect = await page.evaluate(`(() => { const r = document.getElementById("map").getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.left), y: Math.round(r.top) }; })()`);
      if (rect.w > 300 && rect.h > 200 && previous && rect.w === previous.w && rect.h === previous.h && rect.x === previous.x) return rect;
      previous = rect;
      await wait(80);
    }
    throw new Error('the map canvas never settled at a usable size');
  };
  const clickWorld = async (x, y) => {
    const point = await screen(x, y);
    await page.drag(point, point, { steps: 1 });
    await wait(250);
  };

  await page.evaluate('window.__opendle.newDocument()');
  await stableCanvas();
  await page.evaluate('window.__opendle.projection("xy")');
  await page.evaluate('window.__opendle.tool("room")');
  await wait(150);
  await page.drag(await screen(-160, -96), await screen(96, 96), { steps: 10 });
  await wait(350);
  await page.evaluate('window.__opendle.tool("select")');
  await wait(120);

  let doc = await state();
  check('the drag made one brush and selected it', doc.brushes === 1 && doc.selection?.kind === 'brush', doc);
  let list = await brushes();
  check('a new brush is drawn in game', list[0].visible === true, list[0]);
  const bounds = list[0].bounds;
  const centre = { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.depth / 2) };

  // ---------- The inspector is a switch a mapper comes back to, so it has to show its state.
  check('the inspector offers the toggle', (await visibilityBox())?.checked === true);

  check('unchecking the toggle reaches the document', await setVisibility(false));
  await wait(250);
  list = await brushes();
  check('the brush is invisible in game', list[0].visible === false, list[0]);
  check('and the panel says so', (await page.evaluate('document.getElementById("selection-kind").textContent')) === 'Brush (invisible in game)');
  doc = await state();
  check('the brush itself is still in the level', doc.brushes === 1, doc.brushes);

  // ---------- 3D previews the game: nothing of it may be drawn there.
  if (process.env.OPENDLE_SKIP_3D !== '1') {
    await page.evaluate('window.__opendle.view("3d")');
    for (let attempt = 0; attempt < 80 && !(await state()).sceneReady; attempt++) await wait(250);
    check('the 3D view came up', (await state()).sceneReady, (await state()).sceneReady);
    await wait(600);
    const stats = await page.evaluate('window.__opendle.sceneStats()');
    check('the 3D view draws none of it', stats.brushMeshes === 0 && stats.brushTriangles === 0,
      { meshes: stats.brushMeshes, triangles: stats.brushTriangles });
    await page.evaluate('window.__opendle.view("2d")');
    await wait(400);
  }

  // ---------- The plan is the only place it exists, so it has to stay findable and pickable.
  await clickWorld(400, 300);
  check('clicking empty space clears the selection', (await state()).selection === null, (await state()).selection);
  await clickWorld(centre.x, centre.y);
  doc = await state();
  check('the invisible brush is still selectable in the plan', doc.selection?.id === list[0].id, doc.selection);

  // ---------- The brush menu carries the same switch, because that is where a mapper looks.
  const point = await screen(centre.x, centre.y);
  await page.rightClick(point.x ?? point[0], point.y ?? point[1]);
  await wait(250);
  const menu = await page.evaluate(`window.__opendle.ui.menu()`);
  const entry = (menu.items || menu).find(item => /Invisible in game/.test(item.text || ''));
  check('the brush menu has the toggle, ticked off', entry && entry.checked === false, entry);
  await page.evaluate(`window.__opendle.ui.click(${JSON.stringify(entry.ref)})`);
  await wait(300);
  list = await brushes();
  check('the menu brings the brush back', list[0].visible === true, list[0]);

  return { steps: steps.length, brush: list[0].id, bounds };
}
