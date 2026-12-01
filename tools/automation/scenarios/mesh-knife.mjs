export async function run({ page }) {
  let checks = 0;
  const check = (name, condition, detail) => {
    checks++;
    if (!condition) throw new Error(`${name}: ${JSON.stringify(detail)}`);
  };
  const screen = (x, y, z) => page.evaluate(`window.__opendle.worldToScreen(${x},${y},${z})`);
  const click = async (x, y, z) => {
    const point = await screen(x, y, z);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
    await page.press(point.x, point.y);
    await page.release(point.x, point.y);
  };
  const selection = () => page.evaluate('window.__opendle.selection()');
  const faces = () => page.evaluate('window.__opendle.brushes()[0].faces');
  const status = () => page.evaluate('document.getElementById("status").textContent');
  const start = () => page.evaluate(`window.__opendle.ui.click(window.__opendle.ui.find('Mesh knife', {within:'#inspector'}))`);

  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate('window.__opendle.tool("room")');
  await page.drag(await screen(-256, -160, 0), await screen(-128, -32, 0));
  await page.evaluate('window.__opendle.tool("select")');
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { label: '3D editor' });
  await page.evaluate('window.__opendle.focus({x:-256,y:-96,z:64},{distance:170,angle:0})');
  await new Promise(resolve => setTimeout(resolve, 300));
  await page.evaluate('window.__opendle.brushMode("face")');
  await click(-256, -72, 48);
  check('a visible face is selected', (await selection())?.kind === 'brushFace', await selection());
  await start();
  check('mesh knife activates', await page.evaluate('document.getElementById("tool").value') === 'mesh-knife', await status());
  await click(-256, -130, 32);
  await click(-256, -62, 32);
  await click(-256, -62, 96);
  await click(-256, -130, 96);
  await click(-256, -130, 32);
  await page.key('Enter');
  check('closed free-point path creates an inner face and ring', await faces() === 14,
    { faces: await faces(), status: await status(), selection: await selection() });
  check('knife selects its new points', (await selection())?.kind === 'brushVertex' && (await selection())?.count === 4,
    await selection());
  await page.evaluate('window.__opendle.brushMode("face")');
  check('the inner face is selected from its corners', (await selection())?.kind === 'brushFace'
    && (await selection())?.count === 1, await selection());
  await page.evaluate('document.getElementById("scene-3d").focus()');
  await page.key('Delete');
  check('deleting the inner face opens the window', await faces() === 13, await faces());
  await page.evaluate('window.__opendle.view("2d"); window.__opendle.projection("yz"); window.__opendle.brushMode("vertex")');
  await click(-256, -130, 32);
  for (const [y, z] of [[-62, 32], [-62, 96], [-130, 96]]) {
    const point = await screen(-256, y, z);
    for (const [type, buttons] of [['mousePressed', 1], ['mouseReleased', 0]])
      await page.send('Input.dispatchMouseEvent', { type, x: point.x, y: point.y,
        button: 'left', buttons, clickCount: 1, modifiers: 2 });
  }
  check('the window boundary corners can be selected', (await selection())?.kind === 'brushVertex'
    && (await selection())?.count === 4, await selection());
  await page.evaluate('document.getElementById("map").focus()');
  for (const type of ['keyDown', 'keyUp'])
    await page.send('Input.dispatchKeyEvent', { type, code: 'KeyF', key: 'F', windowsVirtualKeyCode: 70,
      nativeVirtualKeyCode: 70, modifiers: 8 });
  check('Shift+F closes the window and selects the new surface', await faces() === 14
    && (await selection())?.kind === 'brushFace', { faces: await faces(), selection: await selection(), status: await status() });
  const normal = () => page.evaluate(`window.__opendle.brushes()[0].faceList.find(face =>
    face.index === window.__opendle.selection().face).normal`);
  const beforeInvert = await normal();
  await page.evaluate(`window.__opendle.ui.click(window.__opendle.ui.find('Invert selected faces', {within:'#inspector'}))`);
  const afterInvert = await normal();
  check('invert flips the created face normal', beforeInvert.every((value, index) => Math.abs(value + afterInvert[index]) < .001),
    { beforeInvert, afterInvert });
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the face orientation', JSON.stringify(await normal()) === JSON.stringify(beforeInvert), await normal());
  await page.evaluate('document.getElementById("undo").click()');
  check('undo reopens the window and restores its corners', await faces() === 13
    && (await selection())?.kind === 'brushVertex' && (await selection())?.count === 4, await selection());
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the inner face', await faces() === 14, await faces());
  await page.evaluate('document.getElementById("undo").click()');
  check('one undo restores the face and its selection', await faces() === 6 && (await selection())?.kind === 'brushFace',
    { faces: await faces(), selection: await selection() });
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { label: '3D editor after window' });
  await page.evaluate('window.__opendle.focus({x:-256,y:-96,z:64},{distance:170,angle:0})');
  await new Promise(resolve => setTimeout(resolve, 300));
  await start();
  await click(-256, -130, 32);
  await click(-256, -62, 32);
  await page.key('Escape');
  check('Escape cancels the draft without changing geometry', await faces() === 6
    && await page.evaluate('document.getElementById("tool").value') === 'select', await status());
  await start();
  await click(-256, -130, 32);
  await click(-256, -62, 32);
  await page.key('Enter');
  check('an incomplete open cut is refused and remains editable', await faces() === 6
    && /boundary/i.test(await status()) && await page.evaluate('document.getElementById("tool").value') === 'mesh-knife',
  await status());
  await page.key('Escape');
  await start();
  await click(-256, -160, 64);
  await click(-256, -96, 48);
  await click(-256, -32, 64);
  await page.key('Enter');
  check('an open path cuts between boundary edges through a free point', await faces() === 7
    && (await selection())?.count === 3, { faces: await faces(), status: await status(), selection: await selection() });
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the original boundary-to-boundary cut', await faces() === 6, await faces());
  await start();
  await click(-256, -130, 32);
  await click(-256, -62, 32);
  await page.evaluate('window.__opendle.tool("select")');
  check('switching tools keeps an invalid draft active and reports why',
    await page.evaluate('document.getElementById("tool").value') === 'mesh-knife' && /boundary/i.test(await status()),
    await status());
  await page.key('Escape');
  await start();
  await click(-256, -160, 64);
  await click(-256, -96, 48);
  await click(-256, -32, 64);
  await page.evaluate('window.__opendle.tool("select")');
  check('switching tools applies a valid knife path', await faces() === 7
    && await page.evaluate('document.getElementById("tool").value') === 'select', await status());
  await page.evaluate('document.getElementById("undo").click()');
  await start();
  await click(-256, -32, 64);
  await click(-256, -100, 64);
  await page.evaluate('window.__opendle.focus({x:-192,y:-160,z:64},{distance:80,angle:Math.PI/2})');
  await new Promise(resolve => setTimeout(resolve, 300));
  await click(-192, -160, 64);
  check('a jump across faces is rejected without discarding the path', /shared edge or corner/i.test(await status()),
    { status: await status(), point: await screen(-192, -160, 64), selection: await selection() });
  await page.evaluate('window.__opendle.focus({x:-256,y:-96,z:64},{distance:170,angle:0})');
  await new Promise(resolve => setTimeout(resolve, 300));
  await click(-256, -160, 64);
  await page.evaluate('window.__opendle.focus({x:-192,y:-160,z:64},{distance:80,angle:Math.PI/2})');
  await new Promise(resolve => setTimeout(resolve, 300));
  await click(-192, -160, 64);
  await page.evaluate('window.__opendle.focus({x:-144,y:-160,z:64},{distance:80,angle:Math.PI/2})');
  await new Promise(resolve => setTimeout(resolve, 300));
  await click(-128, -160, 64);
  await page.key('Enter');
  check('a path crossing a shared edge cuts both faces', await faces() === 8 && (await selection())?.count === 5,
    { faces: await faces(), selection: await selection(), status: await status() });
  await page.evaluate('document.getElementById("undo").click()');
  check('one undo restores both faces after a multi-face cut', await faces() === 6 && (await selection())?.kind === 'brushFace',
    { faces: await faces(), selection: await selection() });
  await page.evaluate('window.__opendle.focus({x:-256,y:-96,z:64},{distance:170,angle:0})');
  await new Promise(resolve => setTimeout(resolve, 300));
  await start();
  const pixelPoint = await screen(-256, -101, 44);
  const controlClick = async point => {
    for (const [type, buttons] of [['mouseMoved', 0], ['mousePressed', 1], ['mouseReleased', 0]])
      await page.send('Input.dispatchMouseEvent', { type, x: point.x, y: point.y,
        button: type === 'mouseMoved' ? 'none' : 'left', buttons, clickCount: 1, modifiers: 2 });
  };
  await controlClick(pixelPoint);
  check('pixel snapping explains when no texture is assigned', /texture with known dimensions/i.test(await status()), await status());
  await page.key('Escape');
  await page.evaluate(`(async () => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 8;
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    const data = new DataTransfer(); data.items.add(new File([blob], 'pixel-test.png', {type:'image/png'}));
    const kind = document.getElementById('image-kind'); kind.value = 'texture';
    const input = document.getElementById('image-file'); input.files = data.files;
    input.dispatchEvent(new Event('change', {bubbles:true}));
  })()`);
  await page.waitFor(`Array.from(document.querySelectorAll('#inspector select option')).some(option => option.textContent === 'pixel-test.png')`,
    { label: 'imported pixel texture' });
  await page.evaluate(`(() => {
    const label = [...document.querySelectorAll('#inspector label')].find(item => item.firstChild?.textContent === 'Texture');
    const select = label.querySelector('select');
    select.value = [...select.options].find(option => option.textContent === 'pixel-test.png').value;
    select.dispatchEvent(new Event('change', {bubbles:true}));
  })()`);
  await start();
  await controlClick(pixelPoint);
  await new Promise(resolve => setTimeout(resolve, 100));
  const snap = await page.evaluate(`({ kind: document.getElementById('scene-3d').dataset.cutSnap,
    point: document.getElementById('scene-3d').dataset.cutSnapAt })`);
  const snapped = snap.point.split(',').map(Number);
  check('Ctrl snaps a free point to the assigned texture pixels', snap.kind === 'pixel'
    && Math.abs(snapped[1] / 8 - Math.round(snapped[1] / 8)) < 1e-6
    && Math.abs(snapped[2] / 8 - Math.round(snapped[2] / 8)) < 1e-6, snap);
  await page.key('Escape');
  const errors = await page.evaluate('window.__opendle.errors()');
  check('no page errors', errors.length === 0, errors);
  return { checks };
}
