export async function run({ page }) {
  let checks = 0;
  const check = (name, condition, detail) => {
    checks++;
    if (!condition) throw new Error(`${name}: ${JSON.stringify(detail)}`);
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const screen = (x, y, z = 0) => page.evaluate(`window.__opendle.worldToScreen(${x},${y},${z})`);
  const selection = () => page.evaluate('window.__opendle.selection()');
  const bounds = async () => (await page.evaluate('window.__opendle.brushes()'))[0].bounds;
  const waitGizmo = () => page.waitFor(`(() => {
    const canvas = document.getElementById('scene-3d'), rect = canvas.getBoundingClientRect();
    const values = ['X','Y','Z'].map(name => Number([...document.querySelectorAll('#inspector label')]
      .find(label => label.firstChild?.textContent === name)?.querySelector('input')?.value));
    const origin = (canvas.dataset.gizmoOrigin || '').split(',').map(Number);
    if (origin.length !== 2 || values.some(value => !Number.isFinite(value))) return false;
    const point = window.__opendle.worldToScreen(...values);
    return Math.hypot(point.x - rect.left - origin[0], point.y - rect.top - origin[1]) < 3;
  })()`, { label: 'gizmo follows selected edge' });
  const click = async (point, modifiers = 0) => {
    for (const [type, buttons] of [['mousePressed', 1], ['mouseReleased', 0]])
      await page.send('Input.dispatchMouseEvent', { type, x: Math.round(point.x), y: Math.round(point.y),
        button: 'left', buttons, clickCount: 1, modifiers });
  };
  const shortcut = async (code, key, keyCode) => {
    for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', {
      type, code, key, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers: 2,
    });
  };
  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate('window.__opendle.projection("xy")');
  await page.evaluate('window.__opendle.tool("room")');
  await page.drag(await screen(-256, -160), await screen(-128, -32));
  await page.evaluate('window.__opendle.tool("select")');
  await page.evaluate('window.__opendle.brushMode("edge")');
  await page.evaluate('document.getElementById("map").focus()');
  await shortcut('KeyA', 'a', 65);
  check('select all selects twelve unique box edges', (await selection())?.kind === 'brushEdge'
    && (await selection())?.count === 12, await selection());
  await shortcut('KeyA', 'a', 65);
  check('select all clears edges while keeping their brush', (await selection())?.kind === 'brush', await selection());
  const side = await screen(-192, -160);
  await click(side);
  check('clicking a 2D outline selects an edge', (await selection())?.kind === 'brushEdge'
    && (await selection())?.count === 1, await selection());
  const before = await bounds();
  await page.evaluate(`(() => { const input = [...document.querySelectorAll('#inspector label')]
    .find(label => label.firstChild?.textContent === 'Y').querySelector('input');
    input.value = String(Number(input.value) - 16); input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  check('numeric edge movement reshapes the brush', Math.abs((await bounds()).y - before.y + 16) < .01, await bounds());
  check('edge remains selected after its indexes change', (await selection())?.kind === 'brushEdge'
    && (await selection())?.count === 1, await selection());
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the edge and geometry', (await selection())?.kind === 'brushEdge'
    && Math.abs((await bounds()).y - before.y) < .01, await selection());
  const originalEdge = (await selection()).ids[0];
  await page.evaluate('window.__opendle.brushMode("vertex")');
  check('edge to corner mode keeps its two endpoints', (await selection())?.kind === 'brushVertex'
    && (await selection())?.count === 2, await selection());
  await page.evaluate('window.__opendle.brushMode("edge")');
  check('corner to edge mode keeps the edge joining both selected corners', (await selection())?.kind === 'brushEdge'
    && (await selection())?.count === 1 && (await selection()).ids[0] === originalEdge, await selection());
  await page.drag(side, await screen(-192, -176), { steps: 6 });
  check('2D edge drag reshapes the selected side', Math.abs((await bounds()).y - before.y + 16) < .01, await bounds());
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the 2D edge drag and selection', Math.abs((await bounds()).y - before.y) < .01
    && (await selection())?.count === 1, await selection());
  const cancelledEnd = await screen(-192, -176);
  for (const [type, point] of [['mousePressed', side], ['mouseMoved', cancelledEnd]])
    await page.send('Input.dispatchMouseEvent', { type, x: Math.round(point.x), y: Math.round(point.y),
      button: 'left', buttons: 1, clickCount: 1 });
  await page.key('Escape');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(cancelledEnd.x), y: Math.round(cancelledEnd.y),
    button: 'left', buttons: 0, clickCount: 1 });
  check('Escape cancels an edge drag without changing geometry', JSON.stringify(await bounds()) === JSON.stringify(before),
    await bounds());
  await page.evaluate('window.__opendle.brushMode("face")');
  check('an incomplete edge selection converts to no faces', (await selection())?.kind === 'brush', await selection());
  await page.evaluate('window.__opendle.brushMode("edge")');
  await click(side);
  await page.evaluate('document.getElementById("map").focus()');
  await page.evaluate('window.__opendle.ui.press("Delete")');
  check('deleting one edge removes its adjacent faces, not the whole brush',
    (await page.evaluate('window.__opendle.state().brushes')) === 1
      && (await page.evaluate('window.__opendle.brushes()[0].faces')) === 4,
    await page.evaluate('window.__opendle.brushes()'));
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the deleted edge and its faces', (await selection())?.kind === 'brushEdge'
    && (await page.evaluate('window.__opendle.brushes()[0].faces')) === 6, await selection());
  await click(await screen(-192, -32), 2);
  check('Ctrl-click adds another edge', (await selection())?.count === 2, await selection());
  await shortcut('KeyI', 'i', 73);
  check('invert selects the other ten edges', (await selection())?.count === 10, await selection());
  const boxStart = await screen(-272, -176), boxEnd = await screen(-112, -16);
  for (const [type, point] of [['mousePressed', boxStart], ['mouseMoved', boxEnd]])
    await page.send('Input.dispatchMouseEvent', { type, x: Math.round(point.x), y: Math.round(point.y),
      button: 'left', buttons: 1, clickCount: 1, modifiers: 2 });
  check('2D marquee previews edges', (await selection())?.kind === 'brushEdge' && (await selection())?.count === 12, await selection());
  await page.key('Escape');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(boxEnd.x), y: Math.round(boxEnd.y),
    button: 'left', buttons: 0, clickCount: 1, modifiers: 2 });
  check('Escape restores the pre-marquee edge set', (await selection())?.count === 10, await selection());
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { label: '3D editor' });
  await page.evaluate('window.__opendle.focus({x:-256,y:-100,z:64},{distance:75,angle:0})');
  await wait(250);
  const face = await screen(-256, -110, 64);
  await click(face);
  check('clicking a 3D face selects its nearest edge', (await selection())?.kind === 'brushEdge'
    && (await selection())?.count === 1, { face, selection: await selection() });
  check('3D draws the selected edge', await page.evaluate('document.getElementById("scene-3d").dataset.brushSelectedEdges') === '1');
  await page.waitFor('document.getElementById("scene-3d").dataset.transformAxes !== undefined', { label: '3D gizmo frame' });
  await page.evaluate(`(() => { const input = [...document.querySelectorAll('#inspector label')]
    .find(label => label.firstChild?.textContent === 'Y').querySelector('input');
    input.value = String(Number(input.value) + 3); input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitGizmo();
  const gizmo = await page.evaluate(`(() => {
    const canvas = document.getElementById('scene-3d'), rect = canvas.getBoundingClientRect();
    const origin = (canvas.dataset.gizmoOrigin || '').split(',').map(Number);
    const tips = Object.fromEntries((canvas.dataset.gizmoTips || '').split(';').filter(Boolean).map(entry => {
      const [axis, point] = entry.split(':'); return [axis, point.split(',').map(Number)];
    }));
    return { axes: canvas.dataset.transformAxes, mode: canvas.dataset.transformMode, handles: canvas.dataset.handles,
      origin, tips, left: rect.left, top: rect.top };
  })()`);
  check('selected edges have three move arrows', gizmo.axes === 'x,y,z', gizmo);
  const origin = gizmo.origin, tip = gizmo.tips.y;
  const grip = { x: gizmo.left + origin[0] + (tip[0] - origin[0]) * .8,
    y: gizmo.top + origin[1] + (tip[1] - origin[1]) * .8 };
  const axisBefore = await bounds();
  const coordinates = () => page.evaluate(`Object.fromEntries([...document.querySelectorAll('#inspector label')]
    .filter(label => ['X','Y','Z'].includes(label.firstChild?.textContent))
    .map(label => [label.firstChild.textContent, Number(label.querySelector('input').value)]))`);
  const coordinatesBefore = await coordinates();
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(grip.x), y: Math.round(grip.y),
    button: 'left', buttons: 1, clickCount: 1 });
  await wait(100);
  const action = await page.evaluate('document.getElementById("scene-3d").dataset.action');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(grip.x), y: Math.round(grip.y - 70),
    button: 'left', buttons: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(grip.x), y: Math.round(grip.y - 70),
    button: 'left', buttons: 0, clickCount: 1 });
  await wait(150);
  const axisAfter = await bounds();
  const coordinatesAfter = await coordinates();
  check('edge arrow moves only the vertical axis', Math.abs(coordinatesBefore.Z - coordinatesAfter.Z) >= 15
    && Math.abs(coordinatesBefore.X - coordinatesAfter.X) < .01 && Math.abs(coordinatesBefore.Y - coordinatesAfter.Y) < .01
    && (await selection())?.kind === 'brushEdge',
  { axisBefore, axisAfter, coordinatesBefore, coordinatesAfter, gizmo, action, selection: await selection(),
    status: await page.evaluate('document.getElementById("status").textContent') });
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the arrow edit and edge selection', JSON.stringify(await bounds()) === JSON.stringify(axisBefore)
    && (await selection())?.kind === 'brushEdge', await selection());
  await page.evaluate('document.getElementById("undo").click()');
  await page.evaluate('window.__opendle.focus({x:-192,y:-96,z:64},{distance:350,angle:0})');
  await wait(250);
  const hiddenEdge = await screen(-128, -55, 128);
  await click(hiddenEdge);
  const hiddenCoordinates = await coordinates();
  check('an edge behind the solid can be selected through its surface', hiddenCoordinates.X === -128
    && hiddenCoordinates.Z === 128, { hiddenEdge, hiddenCoordinates, selection: await selection() });
  await click(face);
  const viewport = await page.evaluate(`(() => { const r = document.getElementById('scene-3d').getBoundingClientRect();
    return { start:{x:r.left+5,y:r.top+5}, end:{x:r.right-5,y:r.bottom-5} }; })()`);
  for (const [type, point] of [['mousePressed', viewport.start], ['mouseMoved', viewport.end]])
    await page.send('Input.dispatchMouseEvent', { type, x: Math.round(point.x), y: Math.round(point.y),
      button: 'left', buttons: 1, clickCount: 1, modifiers: 2 });
  check('3D marquee previews projected edges', (await selection())?.kind === 'brushEdge'
    && (await selection())?.count > 1, await selection());
  await page.key('Escape');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(viewport.end.x), y: Math.round(viewport.end.y),
    button: 'left', buttons: 0, clickCount: 1, modifiers: 2 });
  check('Escape restores the 3D edge selection', (await selection())?.count === 1, await selection());
  const oldBounds = await bounds();
  await page.drag(face, { x: face.x + 80, y: face.y }, { steps: 8 });
  await wait(200);
  check('3D edge drag changes the brush', JSON.stringify(await bounds()) !== JSON.stringify(oldBounds),
    { oldBounds, after: await bounds(), status: await page.evaluate('document.getElementById("status").textContent') });
  check('3D edge remains selected after dragging', (await selection())?.kind === 'brushEdge'
    && (await selection())?.count === 1, await selection());
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the 3D edge drag', JSON.stringify(await bounds()) === JSON.stringify(oldBounds)
    && (await selection())?.kind === 'brushEdge', await selection());
  await page.evaluate('document.getElementById("scene-3d").focus()');
  await shortcut('KeyA', 'a', 65);
  check('select all edges works in 3D', (await selection())?.count === 12, await selection());
  await waitGizmo();
  const allBefore = await bounds();
  const allGizmo = await page.evaluate(`(() => {
    const canvas = document.getElementById('scene-3d'), rect = canvas.getBoundingClientRect();
    const origin = canvas.dataset.gizmoOrigin.split(',').map(Number);
    const tip = canvas.dataset.gizmoTips.split(';').find(entry => entry.startsWith('y:')).slice(2).split(',').map(Number);
    return { start: { x: rect.left + origin[0] + (tip[0]-origin[0])*.8, y: rect.top + origin[1] + (tip[1]-origin[1])*.8 },
      dx: tip[0]-origin[0], dy: tip[1]-origin[1] };
  })()`);
  const allLength = Math.hypot(allGizmo.dx, allGizmo.dy);
  const allEnd = { x: allGizmo.start.x + 80 * allGizmo.dx / allLength,
    y: allGizmo.start.y + 80 * allGizmo.dy / allLength };
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(allGizmo.start.x), y: Math.round(allGizmo.start.y),
    button: 'left', buttons: 1, clickCount: 1 });
  await wait(250);
  const allAction = await page.evaluate('document.getElementById("scene-3d").dataset.action');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(allEnd.x), y: Math.round(allEnd.y),
    button: 'left', buttons: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(allEnd.x), y: Math.round(allEnd.y),
    button: 'left', buttons: 0, clickCount: 1 });
  const allAfter = await bounds();
  check('an edge arrow moves the entire selected edge set', Math.abs(allAfter.z - allBefore.z) >= 15
    && Math.abs(allAfter.height - allBefore.height) < .01 && (await selection())?.count === 12,
  { allBefore, allAfter, allGizmo, allAction, selection: await selection() });
  await page.evaluate('document.getElementById("undo").click()');
  await page.evaluate('window.__opendle.ui.press("Delete")');
  check('deleting every edge deletes its solid', (await page.evaluate('window.__opendle.state().brushes')) === 0,
    await page.evaluate('window.__opendle.state()'));
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the solid and all selected edges', (await page.evaluate('window.__opendle.state().brushes')) === 1
    && (await selection())?.count === 12, await selection());
  const errors = await page.evaluate('window.__opendle.errors()');
  check('no page errors', errors.length === 0, errors);
  return { checks };
}
