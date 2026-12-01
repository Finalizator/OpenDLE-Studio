export async function run({ page }) {
  const steps = [];
  const check = (name, ok, detail) => {
    steps.push({ name, ok: Boolean(ok) });
    if (!ok) throw new Error(`${name}: ${JSON.stringify(detail)}`);
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const state = () => page.evaluate('window.__opendle.state()');
  const selection = () => page.evaluate('window.__opendle.selection()');
  const sectors = () => page.evaluate('window.__opendle.sectors()');
  const screen = (x, y, z = 0) => page.evaluate(`window.__opendle.worldToScreen(${x}, ${y}, ${z})`);
  const click = async (point, modifiers = 0) => {
    for (const [type, buttons] of [['mousePressed', 1], ['mouseReleased', 0]])
      await page.send('Input.dispatchMouseEvent', { type, x: Math.round(point.x), y: Math.round(point.y),
        button: 'left', buttons, clickCount: 1, modifiers });
  };
  const shortcut = async (code, key, keyCode) => {
    for (const type of ['keyDown', 'keyUp'])
      await page.send('Input.dispatchKeyEvent', { type, code, key, windowsVirtualKeyCode: keyCode,
        nativeVirtualKeyCode: keyCode, modifiers: 2 });
  };
  const setHeight = async (label, value) => page.evaluate(`(() => {
    const input = [...document.querySelectorAll('#inspector label')]
      .find(label => label.firstChild?.textContent === ${JSON.stringify(label)}).querySelector('input');
    input.value = ${JSON.stringify(String(value))}; input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate('window.__opendle.projection("xy")');
  await wait(300);
  await page.evaluate('window.__opendle.tool("cut")');
  await click(await screen(0, -256));
  await click(await screen(0, 256));
  await wait(200);
  check('cut creates two Doom-style sectors', (await state()).sectors === 2,
    { state: await state(), status: await page.evaluate('window.__opendle.status()') });
  await page.evaluate('window.__opendle.tool("select")');
  await click(await screen(-240, 100));
  await setHeight('Floor height', 16);
  await click(await screen(240, 100), 2);
  check('Ctrl-click adds a sector', (await selection())?.kind === 'sector' && (await selection()).count === 2, await selection());
  await setHeight('Floor height', 32);
  let heights = (await sectors()).map(sector => sector.floorHeight).sort((a, b) => a - b);
  check('inspector moves both floors preserving their difference', JSON.stringify(heights) === '[32,48]', heights);
  await page.evaluate('document.getElementById("undo").click()');
  heights = (await sectors()).map(sector => sector.floorHeight).sort((a, b) => a - b);
  check('undo restores floor heights and sector selection', JSON.stringify(heights) === '[0,16]'
    && (await selection())?.count === 2, { heights, selection: await selection() });
  await click(await screen(-240, 100), 8);
  check('Shift-click toggles a sector off', (await selection())?.count === 1, await selection());
  await click(await screen(-240, 100), 8);
  check('Shift-click toggles a sector on', (await selection())?.count === 2, await selection());
  await page.evaluate('document.getElementById("map").focus()');
  await shortcut('KeyI', 'i', 73);
  check('invert clears an all-sector selection', (await selection()) === null, await selection());
  await click(await screen(-240, 100));
  await shortcut('KeyA', 'a', 65);
  check('select all picks both sectors', (await selection())?.count === 2, await selection());
  await click(await screen(-240, 100), 8);
  const from = await screen(-400, -272), to = await screen(16, 272);
  for (const [type, point, buttons] of [['mousePressed', from, 1], ['mouseMoved', to, 1], ['mouseReleased', to, 0]])
    await page.send('Input.dispatchMouseEvent', { type, x: Math.round(point.x), y: Math.round(point.y),
      button: 'left', buttons, clickCount: 1, modifiers: 8 });
  check('Shift-marquee adds a sector without losing the previous one', (await selection())?.count === 2, await selection());
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { timeout: 45000, label: '3D editor' });
  await wait(250);
  const outlines = await page.evaluate('document.querySelector("#scene-3d").dataset.sectorGroupOutline');
  check('3D outlines include the other selected sector', Number(outlines) >= 3, outlines);
  await page.evaluate('window.__opendle.focus({x:-192,y:0,z:16},{distance:400,angle:0})');
  await page.waitFor('Boolean(document.querySelector("#scene-3d").dataset.gizmoTips)', { label: 'sector gizmo' });
  await wait(250);
  const gizmo = await page.evaluate(`(() => {
    const canvas = document.querySelector('#scene-3d'), rect = canvas.getBoundingClientRect();
    const origin = canvas.dataset.gizmoOrigin.split(',').map(Number);
    const tip = canvas.dataset.gizmoTips.split(';').find(item => item.startsWith('y:'))?.slice(2).split(',').map(Number);
    return { origin, tip, rect: { x: rect.left, y: rect.top } };
  })()`);
  check('vertical sector gizmo is visible', Boolean(gizmo.tip), gizmo);
  const dx = gizmo.tip[0] - gizmo.origin[0], dy = gizmo.tip[1] - gizmo.origin[1];
  const length = Math.hypot(dx, dy);
  const start = { x: gizmo.rect.x + gizmo.origin[0] + dx * .8, y: gizmo.rect.y + gizmo.origin[1] + dy * .8 };
  const before = await sectors();
  await page.drag(start, { x: start.x + dx / length * 60, y: start.y + dy / length * 60 }, { steps: 8 });
  await wait(250);
  const after = await sectors();
  const shifts = after.map((sector, index) => sector.floorHeight - before[index].floorHeight);
  check('3D gizmo moves both selected floors equally', shifts[0] !== 0 && shifts[0] === shifts[1],
    { shifts, gizmo, status: await page.evaluate('window.__opendle.status()') });
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the group 3D drag', JSON.stringify(await sectors()) === JSON.stringify(before)
    && (await selection())?.count === 2, { sectors: await sectors(), selection: await selection() });
  await page.evaluate('window.__opendle.focus({x:240,y:100,z:0},{distance:75,angle:0})');
  await wait(250);
  const floor = await screen(240, 100, 0);
  await click(floor, 2);
  check('Ctrl-click toggles a 3D sector off', (await selection())?.kind === 'sector'
    && (await selection())?.count === 1, { selection: await selection(), floor });
  const boxStart = { x: floor.x - 25, y: floor.y - 25 }, boxEnd = { x: floor.x + 25, y: floor.y + 25 };
  for (const [type, point, buttons] of [['mousePressed', boxStart, 1], ['mouseMoved', boxEnd, 1], ['mouseReleased', boxEnd, 0]])
    await page.send('Input.dispatchMouseEvent', { type, x: Math.round(point.x), y: Math.round(point.y),
      button: 'left', buttons, clickCount: 1, modifiers: 10 });
  check('3D marquee adds the projected sector surface', (await selection())?.kind === 'sector'
    && (await selection())?.count === 2, { selection: await selection(), floor });
  await click(floor, 2);
  check('3D sector click still toggles after marquee', (await selection())?.count === 1, await selection());
  await click(floor, 8);
  check('Shift-click adds the 3D sector back', (await selection())?.count === 2, await selection());
  const beforeSurfaceDrag = await sectors();
  await page.drag(floor, { x: floor.x, y: floor.y - 60 }, { steps: 8 });
  await wait(250);
  const surfaceShifts = (await sectors()).map((sector, index) => sector.floorHeight - beforeSurfaceDrag[index].floorHeight);
  check('3D surface drag moves both selected floors equally', surfaceShifts[0] !== 0 && surfaceShifts[0] === surfaceShifts[1],
    { surfaceShifts, selection: await selection(), status: await page.evaluate('window.__opendle.status()') });
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the group surface drag', JSON.stringify(await sectors()) === JSON.stringify(beforeSurfaceDrag)
    && (await selection())?.count === 2, { sectors: await sectors(), selection: await selection() });
  const errors = await page.evaluate('window.__opendle.errors()');
  check('no page errors', errors.length === 0, errors);
  return { checks: steps.length };
}
