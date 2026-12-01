export async function run({ page }) {
  const check = (name, condition, detail) => {
    if (!condition) throw new Error(`${name}: ${JSON.stringify(detail)}`);
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const screen = (x, y) => page.evaluate(`window.__opendle.worldToScreen(${x}, ${y}, 0)`);
  const selection = () => page.evaluate('window.__opendle.selection()');
  const ctrlClick = async point => {
    const x = Math.round(point.x), y = Math.round(point.y);
    for (const [type, buttons] of [['mousePressed', 1], ['mouseReleased', 0]])
      await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1, modifiers: 2 });
  };
  const shortcut = async (code, key, keyCode) => {
    for (const type of ['keyDown', 'keyUp'])
      await page.send('Input.dispatchKeyEvent', { type, code, key, windowsVirtualKeyCode: keyCode,
        nativeVirtualKeyCode: keyCode, modifiers: 2 });
  };
  const offset = () => page.evaluate(`(() => [...document.querySelectorAll('#inspector label')]
    .find(label => label.firstChild?.textContent === 'Texture X offset')?.querySelector('input')?.value)()`);
  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate('window.__opendle.projection("xy")');
  for (const x of [-320, -128]) {
    await page.evaluate('window.__opendle.tool("room")');
    await page.drag(await screen(x, -192), await screen(x + 96, -96));
    await wait(100);
  }
  await page.evaluate('window.__opendle.tool("select")');
  await page.evaluate('window.__opendle.brushMode("face")');
  const boxStart = await screen(-312, -184), boxEnd = await screen(-232, -104);
  for (const [type, point, buttons] of [['mousePressed', boxStart, 1], ['mouseMoved', boxEnd, 1], ['mouseReleased', boxEnd, 0]])
    await page.send('Input.dispatchMouseEvent', { type, x: Math.round(point.x), y: Math.round(point.y),
      button: 'left', buttons, clickCount: 1, modifiers: 2 });
  check('face marquee does not select faces on an unselected brush', (await selection()) === null, await selection());
  await page.evaluate('window.__opendle.brushMode("object")');
  await page.evaluate('document.getElementById("map").focus()');
  await shortcut('KeyA', 'a', 65);
  check('select all picks both brushes', (await selection())?.count === 2, await selection());
  await shortcut('KeyA', 'a', 65);
  check('select all toggles the brush selection off', (await selection()) === null, await selection());
  const insideStart = await screen(-304, -176), insideEnd = await screen(-240, -112);
  for (const [type, point, buttons] of [['mousePressed', insideStart, 1], ['mouseMoved', insideEnd, 1], ['mouseReleased', insideEnd, 0]])
    await page.send('Input.dispatchMouseEvent', { type, x: Math.round(point.x), y: Math.round(point.y),
      button: 'left', buttons, clickCount: 1, modifiers: 2 });
  check('2D marquee selects a brush intersecting the box even when its corners are outside',
    (await selection())?.kind === 'brush' && (await selection())?.count === 1, await selection());
  const acrossStart = await screen(-352, -160), acrossEnd = await screen(-192, -128);
  for (const [type, point, buttons] of [['mousePressed', acrossStart, 1], ['mouseMoved', acrossEnd, 1], ['mouseReleased', acrossEnd, 0]])
    await page.send('Input.dispatchMouseEvent', { type, x: Math.round(point.x), y: Math.round(point.y),
      button: 'left', buttons, clickCount: 1, modifiers: 2 });
  check('2D marquee detects crossing face edges without enclosing any corners',
    (await selection())?.kind === 'brush' && (await selection())?.count === 1, await selection());
  await shortcut('KeyA', 'a', 65);
  check('select all works again with no selection', (await selection())?.count === 2, await selection());
  await shortcut('KeyA', 'a', 65);
  await page.evaluate('window.__opendle.brushMode("face")');
  const first = await screen(-272, -144), second = await screen(-80, -144);
  await page.press(first.x, first.y);
  await page.release(first.x, first.y);
  await ctrlClick(second);
  let selected = await selection();
  check('two faces selected', selected?.kind === 'brushFace' && selected.count === 2, selected);
  await page.evaluate('window.__opendle.brushMode("vertex")');
  check('faces on both brushes convert directly to their corners', (await selection())?.kind === 'brushVertex'
    && (await selection())?.count === 8, await selection());
  await page.evaluate('window.__opendle.brushMode("face")');
  check('corners on both brushes convert directly back to fully selected faces', (await selection())?.kind === 'brushFace'
    && (await selection())?.count === 2, await selection());
  await page.evaluate('window.__opendle.brushMode("edge")');
  check('faces on both brushes convert to their boundary edges', (await selection())?.kind === 'brushEdge'
    && (await selection())?.count === 8, await selection());
  await page.evaluate('window.__opendle.brushMode("vertex")');
  check('edges on both brushes convert to their corners', (await selection())?.kind === 'brushVertex'
    && (await selection())?.count === 8, await selection());
  await page.evaluate('window.__opendle.brushMode("edge")');
  check('corners on both brushes convert back to edges', (await selection())?.kind === 'brushEdge'
    && (await selection())?.count === 8, await selection());
  await page.evaluate('window.__opendle.brushMode("face")');
  check('edges on both brushes convert back to the fully selected faces', (await selection())?.kind === 'brushFace'
    && (await selection())?.count === 2, await selection());
  await page.evaluate(`window.__opendle.ui.click(window.__opendle.ui.find('Inset selected faces', { within: '#inspector' }))`);
  check('inset operates on selected faces across brushes', (await selection())?.kind === 'brushVertex'
    && (await selection())?.count === 8 && (await page.evaluate('window.__opendle.brushes().every(brush => brush.faces === 10)')),
  await selection());
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the multi-face selection after inset', (await selection())?.kind === 'brushFace'
    && (await selection())?.count === 2, await selection());
  for (const [type, point, buttons] of [['mousePressed', insideStart, 1], ['mouseMoved', insideEnd, 1], ['mouseReleased', insideEnd, 0]])
    await page.send('Input.dispatchMouseEvent', { type, x: Math.round(point.x), y: Math.round(point.y),
      button: 'left', buttons, clickCount: 1, modifiers: 2 });
  const boxed = await selection();
  check('face marquee selects faces only in the boxed brush', boxed?.count === 2
    && boxed.ids.every(id => id.startsWith(`${boxed.id}:`)), boxed);
  await shortcut('KeyI', 'i', 73);
  check('face marquee retains the original brush scope for inversion', (await selection())?.count === 10, await selection());
  await page.press(first.x, first.y);
  await page.release(first.x, first.y);
  await ctrlClick(second);
  selected = await selection();
  check('face selection can be rebuilt after marquee inversion', selected?.count === 2, selected);
  await shortcut('KeyI', 'i', 73);
  check('invert selects the other faces on both brushes', (await selection())?.count === 10, await selection());
  await shortcut('KeyI', 'i', 73);
  check('inverting again restores both faces', (await selection())?.count === 2, await selection());
  await shortcut('KeyA', 'a', 65);
  check('select all picks every face on both brushes', (await selection())?.count === 12, await selection());
  await ctrlClick(first);
  await shortcut('KeyI', 'i', 73);
  check('invert can leave one brush with no selected faces', (await selection())?.count === 1, await selection());
  await shortcut('KeyI', 'i', 73);
  check('invert retains the whole brush scope', (await selection())?.count === 11, await selection());
  await shortcut('KeyA', 'a', 65);
  check('select all fills the missing face', (await selection())?.count === 12, await selection());
  await shortcut('KeyA', 'a', 65);
  check('select all clears faces but keeps their brushes', (await selection())?.kind === 'brush'
    && (await selection())?.count === 2, await selection());
  await page.press(first.x, first.y);
  await page.release(first.x, first.y);
  await ctrlClick(second);
  selected = await selection();
  check('two faces can be selected again', selected?.count === 2, selected);
  const beforePush = await page.evaluate('window.__opendle.brushes().map(brush => brush.bounds.height)');
  await page.evaluate(`(() => {
    const input = [...document.querySelectorAll('#inspector label')]
      .find(label => label.firstChild?.textContent === 'Push along normal').querySelector('input');
    input.value = '16'; input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const afterPush = await page.evaluate('window.__opendle.brushes().map(brush => brush.bounds.height)');
  check('pushing selected faces changes both brushes', afterPush.every((height, index) => height === beforePush[index] + 16),
    { beforePush, afterPush });
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the selected faces after pushing', (await selection())?.count === 2, await selection());
  const beforeRefusal = await page.evaluate('window.__opendle.brushes().map(brush => brush.bounds)');
  await page.evaluate(`(() => {
    const input = [...document.querySelectorAll('#inspector label')]
      .find(label => label.firstChild?.textContent === 'Push along normal').querySelector('input');
    input.value = '-10000'; input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await wait(100);
  check('invalid group push is reported and leaves both brushes intact',
    /flatten/i.test(await page.evaluate('document.getElementById("status").textContent'))
      && JSON.stringify(beforeRefusal) === JSON.stringify(await page.evaluate('window.__opendle.brushes().map(brush => brush.bounds)')),
    await page.evaluate('document.getElementById("status").textContent'));
  await page.evaluate(`(() => {
    const input = [...document.querySelectorAll('#inspector label')]
      .find(label => label.firstChild?.textContent === 'Texture X offset').querySelector('input');
    input.value = '32'; input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await wait(100);
  await ctrlClick(second);
  check('first selected face receives the edit', await offset() === '32', await offset());
  await ctrlClick(first);
  await ctrlClick(second);
  check('second selected face receives the edit', await offset() === '32', await offset());
  await page.evaluate('document.getElementById("undo").click()');
  await wait(100);
  const restored = await selection();
  check('undo restores the pre-edit face selection', restored?.count === 2
    && restored.ids.every(id => selected.ids.includes(id)), restored);
  check('undo restores the face material', await offset() === '0', await offset());
  await ctrlClick(second);
  check('undo restores the other face material', await offset() === '0', await offset());
  await ctrlClick(second);
  const beforeExtrude = await selection();
  await page.evaluate(`window.__opendle.ui.click(window.__opendle.ui.find('Extrude selected faces', { within: '#inspector' }))`);
  await page.waitFor('Boolean(document.querySelector(".text-prompt-input"))', { label: 'extrusion distance' });
  await page.evaluate(`(() => {
    const input = document.querySelector('.text-prompt-input');
    input.value = '24';
    input.closest('form').requestSubmit();
  })()`);
  await wait(200);
  let extruded = await selection();
  check('extrusion creates and selects both new caps', (await page.evaluate('window.__opendle.state().brushes')) === 4
    && extruded?.kind === 'brushFace' && extruded.count === 2, extruded);
  check('extrusion opens its amend controls', await page.evaluate('!document.getElementById("brush-amend").hidden'));
  await page.evaluate(`(() => {
    const input = document.getElementById('brush-amend-distance');
    input.value = '40'; input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const amended = await page.evaluate('window.__opendle.brushes().slice(2).map(brush => brush.bounds.height)');
  check('amending re-runs both extrusions from the original faces', amended.every(height => Math.abs(height - 40) < .01),
    amended);
  const beforeInvalid = await page.evaluate('window.__opendle.brushes().slice(2).map(brush => brush.bounds)');
  const normal = await page.evaluate('window.__opendle.brushes()[2].faceList.find(face => face.index === 1).normal[2]');
  const inward = normal < 0 ? '+z' : '-z', outward = normal < 0 ? '-z' : '+z';
  await page.evaluate(`(() => {
    const input = document.getElementById('brush-amend-direction');
    input.value = ${JSON.stringify(inward)}; input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  check('invalid amend direction reports an error without changing the last result',
    /outward/i.test(await page.evaluate('document.getElementById("brush-amend-error").textContent'))
      && JSON.stringify(beforeInvalid) === JSON.stringify(await page.evaluate('window.__opendle.brushes().slice(2).map(brush => brush.bounds)')),
    await page.evaluate('document.getElementById("brush-amend-error").textContent'));
  await page.evaluate(`(() => {
    const input = document.getElementById('brush-amend-direction');
    input.value = 'average'; input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  check('average direction works for compatible selected faces',
    (await page.evaluate('document.getElementById("brush-amend-error").textContent')) === '');
  await page.evaluate(`(() => {
    const input = document.getElementById('brush-amend-direction');
    input.value = ${JSON.stringify(outward)}; input.dispatchEvent(new Event('input', { bubbles: true }));
    const even = document.getElementById('brush-amend-even'); even.checked = true;
    even.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  check('valid direction and even extend recover the amend panel',
    (await page.evaluate('document.getElementById("brush-amend-error").textContent')) === '');
  extruded = await selection();
  await page.evaluate('document.getElementById("brush-amend").requestSubmit()');
  check('closing amend keeps its result', await page.evaluate('document.getElementById("brush-amend").hidden')
    && (await selection())?.count === 2, await selection());
  await page.evaluate('document.getElementById("undo").click()');
  await wait(100);
  const afterExtrudeUndo = await selection();
  check('undo extrusion restores the original faces', (await page.evaluate('window.__opendle.state().brushes')) === 2
    && afterExtrudeUndo?.ids.every(id => beforeExtrude.ids.includes(id))
    && afterExtrudeUndo?.count === 2, afterExtrudeUndo);
  await page.evaluate('document.getElementById("redo").click()');
  await wait(100);
  check('redo restores the extruded caps', (await page.evaluate('window.__opendle.state().brushes')) === 4
    && (await selection())?.ids.every(id => extruded.ids.includes(id)), await selection());
  await page.evaluate('document.getElementById("undo").click()');
  await page.evaluate('window.__opendle.brushMode("object")');
  await page.evaluate('document.getElementById("map").focus()');
  check('object mode retains both brushes for 3D movement', (await selection())?.count === 2, await selection());
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { label: '3D editor' });
  await page.evaluate('window.__opendle.focus({x:-320,y:-144,z:64},{distance:60,angle:0})');
  await wait(250);
  const beforeGroupMove = await page.evaluate('window.__opendle.brushes().map(brush => brush.bounds)');
  const facePoint = await page.evaluate('window.__opendle.worldToScreen(-320,-132,56)');
  const boxStart3d = { x: facePoint.x - 25, y: facePoint.y - 25 };
  const boxEnd3d = { x: facePoint.x + 25, y: facePoint.y + 25 };
  for (const [type, point] of [['mousePressed', boxStart3d], ['mouseMoved', boxEnd3d]])
    await page.send('Input.dispatchMouseEvent', { type, x: Math.round(point.x), y: Math.round(point.y),
      button: 'left', buttons: 1, clickCount: 1, modifiers: 2 });
  check('3D marquee previews a brush intersecting the box', (await selection())?.kind === 'brush'
    && (await selection())?.count === 1, await selection());
  await page.key('Escape');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(boxEnd3d.x), y: Math.round(boxEnd3d.y),
    button: 'left', buttons: 0, clickCount: 1, modifiers: 2 });
  check('cancelling the 3D brush marquee restores the group', (await selection())?.count === 2, await selection());
  await page.drag(facePoint, { x: facePoint.x + 240, y: facePoint.y }, { steps: 8 });
  await wait(300);
  const afterGroupMove = await page.evaluate('window.__opendle.brushes().map(brush => brush.bounds)');
  const shifts = afterGroupMove.map((bounds, index) => bounds.y - beforeGroupMove[index].y);
  check('3D dragging moves both selected brushes equally', Math.abs(shifts[0]) > 1
    && Math.abs(shifts[0] - shifts[1]) < 0.01, { beforeGroupMove, afterGroupMove, facePoint,
      selection: await selection(), status: await page.evaluate('window.__opendle.status()'),
      transform: await page.evaluate('document.querySelector("#scene-3d").dataset.transform') });
  await page.evaluate('document.getElementById("undo").click()');
  await wait(100);
  check('undo keeps the 3D brush set selected', (await selection())?.count === 2, await selection());
  await page.evaluate('document.getElementById("scene-3d").focus()');
  await page.evaluate('window.__opendle.ui.press("Delete")');
  await wait(150);
  check('Delete in 3D removes the selected brush set', (await page.evaluate('window.__opendle.state().brushes')) === 0,
    await page.evaluate('window.__opendle.state()'));
  await page.evaluate('document.getElementById("undo").click()');
  await page.evaluate('window.__opendle.brushMode("face")');
  await page.evaluate(`window.__opendle.ui.click(window.__opendle.ui.find('Extrude selected faces', { within: '#inspector' }))`);
  await page.waitFor('Boolean(document.querySelector(".text-prompt-input"))', { label: '3D extrusion distance' });
  await page.evaluate(`(() => {
    const input = document.querySelector('.text-prompt-input');
    input.value = '16'; input.closest('form').requestSubmit();
  })()`);
  await wait(250);
  await page.evaluate(`(() => {
    const input = document.getElementById('brush-amend-distance');
    input.value = '32'; input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await page.waitFor('window.__opendle.state().sceneReady', { label: 'amended 3D scene' });
  check('3D extrusion can be amended', (await page.evaluate('window.__opendle.state().brushes')) === 3
    && (await page.evaluate('window.__opendle.sceneStats()')).brushTriangles > 0,
    await page.evaluate('window.__opendle.status()'));
  await page.evaluate('document.getElementById("brush-amend-distance").focus()');
  await page.evaluate('window.__opendle.ui.press("Escape")');
  check('Escape closes extrusion controls without reverting', await page.evaluate('document.getElementById("brush-amend").hidden')
    && (await page.evaluate('window.__opendle.state().brushes')) === 3);
  await page.evaluate('document.getElementById("undo").click()');
  check('undo reverts the entire amended 3D extrusion', (await page.evaluate('window.__opendle.state().brushes')) === 2);
  await page.evaluate('window.__opendle.brushMode("object")');
  await page.evaluate('document.getElementById("scene-3d").focus()');
  await shortcut('KeyA', 'a', 65);
  await page.press(facePoint.x, facePoint.y);
  await page.release(facePoint.x, facePoint.y);
  await page.evaluate('window.__opendle.brushMode("face")');
  const scope = (await selection()).id;
  await page.evaluate('window.__opendle.focus({x:-200,y:-144,z:64},{distance:500,angle:0})');
  await wait(250);
  const viewport = await page.evaluate(`(() => { const r = document.getElementById('scene-3d').getBoundingClientRect();
    return { start:{x:r.left+5,y:r.top+5}, end:{x:r.right-5,y:r.bottom-5} }; })()`);
  for (const [type, point] of [['mousePressed', viewport.start], ['mouseMoved', viewport.end]])
    await page.send('Input.dispatchMouseEvent', { type, x: Math.round(point.x), y: Math.round(point.y),
      button: 'left', buttons: 1, clickCount: 1, modifiers: 2 });
  const facesInBox = await selection();
  check('3D face marquee is restricted to the selected brush', facesInBox?.kind === 'brushFace'
    && facesInBox.count > 1 && facesInBox.ids.every(id => id.startsWith(`${scope}:`)), { scope, facesInBox });
  await page.key('Escape');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(viewport.end.x), y: Math.round(viewport.end.y),
    button: 'left', buttons: 0, clickCount: 1, modifiers: 2 });
  check('cancelling the face marquee restores the face', (await selection())?.id === scope
    && (await selection())?.count === 1, await selection());
  await page.evaluate('document.getElementById("scene-3d").focus()');
  await page.evaluate('window.__opendle.ui.press("Delete")');
  check('deleting one 3D face opens the brush',
    (await page.evaluate('window.__opendle.state().brushes')) === 2
      && (await page.evaluate(`window.__opendle.brushes().find(brush => brush.id === ${JSON.stringify(scope)}).faces`)) === 5,
    await page.evaluate('window.__opendle.brushes()'));
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the deleted face and selection', (await selection())?.kind === 'brushFace'
    && (await selection())?.id === scope, await selection());
  const errors = await page.evaluate('window.__opendle.errors()');
  check('no page errors', errors.length === 0, errors);
  return { checks: 57 };
}
