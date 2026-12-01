export async function run({ page }) {
  const check = (name, condition, detail) => { if (!condition) throw new Error(`${name}: ${JSON.stringify(detail)}`); };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const screen = (x, y, z = 0) => page.evaluate(`window.__opendle.worldToScreen(${x},${y},${z})`);
  const selection = () => page.evaluate('window.__opendle.selection()');
  const bounds = async () => (await page.evaluate('window.__opendle.brushes()'))[0].bounds;
  const shortcut = async (code, key, keyCode) => {
    for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', {
      type, code, key, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers: 2,
    });
  };
  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate('window.__opendle.projection("xy")');
  await page.evaluate('window.__opendle.tool("room")');
  await page.drag(await screen(-256, -160), await screen(-128, -32));
  await wait(100);
  await page.evaluate('window.__opendle.tool("select")');
  await page.evaluate('window.__opendle.brushMode("vertex")');
  await page.evaluate('document.getElementById("map").focus()');
  await shortcut('KeyA', 'a', 65);
  check('select all selects every corner', (await selection())?.count === 8, await selection());
  const before = await bounds();
  await page.evaluate(`(() => {
    const input = [...document.querySelectorAll('#inspector label')]
      .find(label => label.firstChild?.textContent === 'X').querySelector('input');
    input.value = String(Number(input.value) + 16);
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await wait(100);
  const translated = await bounds();
  check('numeric movement translates all selected corners',
    Math.abs(translated.x - before.x - 16) < 0.01 && Math.abs(translated.width - before.width) < 0.01,
    { before, translated });
  check('selection survives corner movement', (await selection())?.count === 8, await selection());
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the corner selection and original position', (await selection())?.count === 8
    && Math.abs((await bounds()).x - before.x) < 0.01, await selection());
  await shortcut('KeyA', 'a', 65);
  check('select all clears corners but retains the brush', (await selection())?.kind === 'brush', await selection());
  const start = await screen(-288, -192), end = await screen(-240, 0);
  for (const [type, point, buttons] of [['mousePressed', start, 1], ['mouseMoved', end, 1], ['mouseReleased', end, 0]])
    await page.send('Input.dispatchMouseEvent', { type, x: Math.round(point.x), y: Math.round(point.y),
      button: 'left', buttons, clickCount: 1, modifiers: 8 });
  await wait(100);
  check('marquee selects the four corners on one side', (await selection())?.count === 4, await selection());
  const leftCorner = await screen(-256, -160), movedCorner = await screen(-272, -160);
  await page.drag(leftCorner, movedCorner, { steps: 6 });
  await wait(100);
  const stretched = await bounds();
  check('2D dragging the selected corners moves the entire side',
    Math.abs(stretched.x - before.x + 16) < 0.01 && Math.abs(stretched.width - before.width - 16) < 0.01,
    { before, stretched, selection: await selection() });
  check('2D drag keeps all four corners selected', (await selection())?.count === 4, await selection());
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the pre-drag corner set', (await selection())?.count === 4, await selection());
  await shortcut('KeyI', 'i', 73);
  check('invert selects the opposite corners', (await selection())?.count === 4, await selection());
  await shortcut('KeyA', 'a', 65);
  check('select all fills the remaining corners', (await selection())?.count === 8, await selection());
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { label: '3D editor' });
  await page.evaluate('window.__opendle.focus({x:-256,y:-160,z:128},{distance:60,angle:0})');
  await wait(250);
  const corner = await screen(-256, -160, 128);
  check('3D highlights all selected corners',
    await page.evaluate('document.querySelector("#scene-3d").dataset.brushSelectedVertices') === '8');
  for (const [type, buttons] of [['mousePressed', 1], ['mouseReleased', 0]])
    await page.send('Input.dispatchMouseEvent', { type, x: Math.round(corner.x), y: Math.round(corner.y),
      button: 'left', buttons, clickCount: 1, modifiers: 2 });
  check('Ctrl-click toggles a 3D corner off', (await selection())?.count === 7, await selection());
  const boxStart = { x: corner.x - 25, y: corner.y - 25 }, boxEnd = { x: corner.x + 25, y: corner.y + 25 };
  for (const [type, point] of [['mousePressed', boxStart], ['mouseMoved', boxEnd]])
    await page.send('Input.dispatchMouseEvent', { type, x: Math.round(point.x), y: Math.round(point.y),
      button: 'left', buttons: 1, clickCount: 1, modifiers: 2 });
  check('3D marquee previews projected brush corners', (await selection())?.kind === 'brushVertex'
    && (await selection())?.count >= 1 && (await selection())?.count < 7
    && !(await page.evaluate('document.getElementById("map-3d-marquee").hidden')), await selection());
  await page.key('Escape');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(boxEnd.x), y: Math.round(boxEnd.y),
    button: 'left', buttons: 0, clickCount: 1, modifiers: 2 });
  check('Escape restores the pre-marquee 3D corner selection', (await selection())?.count === 7
    && await page.evaluate('document.getElementById("map-3d-marquee").hidden'), await selection());
  for (const [type, point, buttons] of [['mousePressed', boxStart, 1], ['mouseMoved', boxEnd, 1], ['mouseReleased', boxEnd, 0]])
    await page.send('Input.dispatchMouseEvent', { type, x: Math.round(point.x), y: Math.round(point.y),
      button: 'left', buttons, clickCount: 1, modifiers: 10 });
  check('Ctrl+Shift marquee adds a 3D corner on release', (await selection())?.count === 8
    && await page.evaluate('document.getElementById("map-3d-marquee").hidden'), await selection());
  for (const [type, buttons] of [['mousePressed', 1], ['mouseReleased', 0]])
    await page.send('Input.dispatchMouseEvent', { type, x: Math.round(corner.x), y: Math.round(corner.y),
      button: 'left', buttons, clickCount: 1, modifiers: 2 });
  check('Ctrl-click still toggles a corner after the marquee', (await selection())?.count === 7, await selection());
  for (const [type, buttons] of [['mousePressed', 1], ['mouseReleased', 0]])
    await page.send('Input.dispatchMouseEvent', { type, x: Math.round(corner.x), y: Math.round(corner.y),
      button: 'left', buttons, clickCount: 1, modifiers: 8 });
  check('Shift-click adds the 3D corner back', (await selection())?.count === 8, await selection());
  const beforeDrag = await bounds();
  await page.drag(corner, { x: corner.x + 180, y: corner.y + 40 }, { steps: 8 });
  await wait(250);
  const afterDrag = await bounds();
  check('3D dragging all corners translates the brush',
    Math.abs(afterDrag.width - beforeDrag.width) < 0.01 && Math.abs(afterDrag.height - beforeDrag.height) < 0.01
      && Math.abs(afterDrag.depth - beforeDrag.depth) < 0.01
      && ['x', 'y', 'z'].some(axis => Math.abs(afterDrag[axis] - beforeDrag[axis]) > 1),
    { corner, beforeDrag, afterDrag, selection: await selection() });
  check('3D drag remaps all selected corners', (await selection())?.count === 8, await selection());
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the original corner selection', (await selection())?.count === 8
    && Math.abs((await bounds()).x - beforeDrag.x) < 0.01, await selection());
  await page.evaluate('document.getElementById("scene-3d").focus()');
  await shortcut('KeyA', 'a', 65);
  await page.evaluate('window.__opendle.focus({x:-230,y:-140,z:128},{distance:75,angle:0})');
  await wait(250);
  const facePoint = await screen(-230, -140, 128);
  await page.press(facePoint.x, facePoint.y);
  await page.release(facePoint.x, facePoint.y);
  const fromFace = await selection();
  check('clicking a 3D face selects a corner', fromFace?.kind === 'brushVertex' && fromFace.count === 1,
    { selection: fromFace, facePoint });
  const closest = await screen(-256, -160, 128);
  await page.press(closest.x, closest.y);
  await page.release(closest.x, closest.y);
  check('face picking chooses the nearest face corner', (await selection())?.index === fromFace.index,
    { fromFace, corner: await selection() });
  const coordinates = () => page.evaluate(`['X','Y','Z'].map(name => Number([...document.querySelectorAll('#inspector label')]
    .find(label => label.firstChild?.textContent === name)?.querySelector('input')?.value))`);
  const oldCorner = await coordinates();
  for (const [type, x, buttons] of [['mousePressed', facePoint.x, 1], ['mouseMoved', facePoint.x + 25, 1],
    ['mouseReleased', facePoint.x + 25, 0]])
    await page.send('Input.dispatchMouseEvent', { type, x: Math.round(x), y: Math.round(facePoint.y),
      button: 'left', buttons, clickCount: 1, modifiers: 1 });
  await wait(250);
  const newCorner = await coordinates();
  const travel = Math.hypot(...newCorner.map((value, index) => value - oldCorner[index]));
  check('dragging a face-picked corner does not jump to the pointer', travel > .1 && travel < 20,
    { oldCorner, newCorner, status: await page.evaluate('window.__opendle.status()') });
  await page.evaluate('window.__opendle.view("2d")');
  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate('window.__opendle.projection("xy")');
  await page.evaluate('window.__opendle.tool("room")');
  await page.drag(await screen(-256, -160), await screen(-128, -32));
  await page.evaluate('window.__opendle.tool("select")');
  await page.evaluate('window.__opendle.brushMode("vertex")');
  const boxDrag = async (from, to, modifiers) => {
    for (const [type, point, buttons] of [['mousePressed', from, 1], ['mouseMoved', to, 1], ['mouseReleased', to, 0]])
      await page.send('Input.dispatchMouseEvent', { type, x: Math.round(point.x), y: Math.round(point.y),
        button: 'left', buttons, clickCount: 1, modifiers });
  };
  await boxDrag(await screen(-230, -140), await screen(-100, -10), 2);
  check('Ctrl-drag from a brush face replaces the corner selection', (await selection())?.count === 2, await selection());
  const previewStart = await screen(-230, -140), previewEnd = await screen(-280, -200);
  for (const [type, point] of [['mousePressed', previewStart], ['mouseMoved', previewEnd]])
    await page.send('Input.dispatchMouseEvent', { type, x: Math.round(point.x), y: Math.round(point.y),
      button: 'left', buttons: 1, clickCount: 1, modifiers: 10 });
  check('marquee previews added corners before release', (await selection())?.count === 4, await selection());
  await page.key('Escape');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(previewEnd.x), y: Math.round(previewEnd.y),
    button: 'left', buttons: 0, clickCount: 1, modifiers: 10 });
  check('cancelling a marquee restores the previous corners', (await selection())?.count === 2, await selection());
  await boxDrag(await screen(-230, -140), await screen(-280, -200), 10);
  check('Ctrl+Shift-drag adds corners to the previous selection', (await selection())?.count === 4, await selection());
  await page.evaluate('window.__opendle.brushMode("object")');
  await page.evaluate('window.__opendle.brushMode("vertex")');
  const topFace = await screen(-230, -140);
  await page.press(topFace.x, topFace.y);
  await page.release(topFace.x, topFace.y);
  const topCorner = await selection();
  check('clicking a 2D face selects its nearest corner', topCorner?.kind === 'brushVertex' && topCorner.index === 0,
    topCorner);
  await page.drag(topFace, await screen(-214, -140), { steps: 6 });
  check('2D face-picked corner follows the drag without jumping', Math.abs((await coordinates())[0] + 240) < .01,
    { coordinates: await coordinates(), status: await page.evaluate('window.__opendle.status()') });
  await page.evaluate('document.getElementById("undo").click()');
  await page.evaluate('window.__opendle.projection("xz")');
  const frontFace = await screen(-230, 0, 20);
  await page.press(frontFace.x, frontFace.y);
  await page.release(frontFace.x, frontFace.y);
  check('front-view face picking uses projected coordinates', (await selection())?.kind === 'brushVertex'
    && (await selection())?.index === 0, await selection());
  await page.evaluate('document.getElementById("map").focus()');
  await page.evaluate('window.__opendle.ui.press("Delete")');
  check('deleting one corner closes the remaining solid',
    (await page.evaluate('window.__opendle.state().brushes')) === 1
      && (await page.evaluate('window.__opendle.brushes()[0].faces')) === 7,
    await page.evaluate('window.__opendle.brushes()'));
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the deleted corner and its selection',
    (await page.evaluate('window.__opendle.brushes()[0].faces')) === 6
      && (await selection())?.kind === 'brushVertex' && (await selection())?.count === 1, await selection());
  await shortcut('KeyA', 'a', 65);
  await page.evaluate('window.__opendle.ui.press("Delete")');
  check('deleting all selected corners removes the brush', (await page.evaluate('window.__opendle.state().brushes')) === 0);
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the brush and its corner selection', (await page.evaluate('window.__opendle.state().brushes')) === 1
    && (await selection())?.count === 8, await selection());
  const errors = await page.evaluate('window.__opendle.errors()');
  check('no page errors', errors.length === 0, errors);
  return { checks: 36 };
}
