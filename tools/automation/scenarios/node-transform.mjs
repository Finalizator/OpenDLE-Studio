export async function run({ page }) {
  const check = (name, condition, detail) => {
    if (!condition) throw new Error(`${name}: ${JSON.stringify(detail)}`);
  };
  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate('document.getElementById("new-scene-object").click()');
  await page.waitFor('!document.getElementById("scene-panel").hidden', { label: 'scene editor' });
  await page.evaluate('document.getElementById("scene-view-add").click()');
  await page.waitFor('Boolean(document.querySelector(".scene-node-choice[data-node-kind=box]"))', { label: 'node catalog' });
  await page.evaluate('document.querySelector(".scene-node-choice[data-node-kind=box]").click()');
  await page.waitFor('Boolean(document.getElementById("scene-canvas").dataset.gizmoOrigin)', { label: 'node gizmo' });
  const point = await page.evaluate(`(() => {
    const canvas = document.getElementById('scene-canvas'), rect = canvas.getBoundingClientRect();
    const [x, y] = canvas.dataset.gizmoOrigin.split(',').map(Number);
    return { x: rect.left + x + 12, y: rect.top + y + 12 };
  })()`);
  const origin = await page.evaluate('document.getElementById("scene-canvas").dataset.gizmoOrigin');
  await page.press(point.x, point.y);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(point.x + 70),
    y: Math.round(point.y), button: 'left', buttons: 1 });
  const during = await page.evaluate(`(() => {
    const readout = document.getElementById('scene-transform-readout');
    return { hidden: readout.hidden, text: readout.textContent };
  })()`);
  check('node move displays live position', !during.hidden && during.text.startsWith('Position '), during);
  await page.key('Escape');
  await page.release(point.x + 70, point.y);
  const after = await page.evaluate('document.getElementById("scene-transform-readout").hidden');
  check('cancelling hides the readout', after, after);
  const restored = await page.evaluate('document.getElementById("scene-canvas").dataset.gizmoOrigin');
  check('cancelling restores the node position', restored === origin, { origin, restored });
  await page.evaluate('document.getElementById("scene-view-add").click()');
  await page.waitFor('Boolean(document.querySelector(".scene-node-choice[data-node-kind=box]"))', { label: 'second node catalog' });
  await page.evaluate('document.querySelector(".scene-node-choice[data-node-kind=box]").click()');
  const treeRows = await page.evaluate(`Array.from(document.querySelectorAll('#scene-tree .node-row:not(.node-row-root)'),
    row => { const r = row.getBoundingClientRect(); return { x:r.left+r.width/2, y:r.top+r.height/2 }; })`);
  check('two independent nodes exist', treeRows.length === 2, treeRows);
  for (const [type, buttons] of [['mousePressed', 1], ['mouseReleased', 0]])
    await page.send('Input.dispatchMouseEvent', { type, x: Math.round(treeRows[0].x), y: Math.round(treeRows[0].y),
      button: 'left', buttons, clickCount: 1, modifiers: 2 });
  const selectedCount = () => page.evaluate("document.querySelectorAll('#scene-tree .node-row:not(.node-row-root)[aria-selected=true]').length");
  check('Ctrl-click selects both nodes', await selectedCount() === 2, await selectedCount());
  await page.evaluate('document.getElementById("scene-tree").focus()');
  for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', {
    type, code: 'KeyA', key: 'a', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2,
  });
  check('Ctrl+A clears an entire node set', await selectedCount() === 0, await selectedCount());
  for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', {
    type, code: 'KeyA', key: 'a', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2,
  });
  check('Ctrl+A selects every node again', await selectedCount() === 2, await selectedCount());
  const originalX = await page.evaluate('Number(document.getElementById("scene-property-position-x").value)');
  await page.evaluate(`(() => { const input = document.getElementById('scene-property-position-x');
    input.value = String(Number(input.value) + 32); input.dispatchEvent(new Event('change', {bubbles:true})); })()`);
  await page.evaluate('document.getElementById("undo").click()');
  check('undo retains both selected nodes', await selectedCount() === 2, await selectedCount());
  check('undo restores the primary node position',
    await page.evaluate('Number(document.getElementById("scene-property-position-x").value)') === originalX);
  await page.evaluate('document.getElementById("redo").click()');
  const groupPoint = await page.evaluate(`(() => {
    const canvas = document.getElementById('scene-canvas'), rect = canvas.getBoundingClientRect();
    const [x, y] = canvas.dataset.gizmoOrigin.split(',').map(Number);
    return { x: rect.left + x + 12, y: rect.top + y + 12 };
  })()`);
  await page.drag(groupPoint, { x: groupPoint.x + 70, y: groupPoint.y }, { steps: 8 });
  const finalX = await page.evaluate('Number(document.getElementById("scene-property-position-x").value)');
  check('dragging a node moves the set', finalX > originalX + 32, { originalX, finalX });
  check('dragging keeps the node set selected', await selectedCount() === 2, await selectedCount());
  await page.evaluate(`document.querySelector('[data-scene-view="3d"]').click()`);
  await page.waitFor('document.getElementById("scene-3d-canvas").dataset.selectionCount === "2"', { label: '3D node selection' });
  check('the 3D view highlights the node set',
    await page.evaluate('document.getElementById("scene-3d-canvas").dataset.selectionCount') === '2');
  for (const row of treeRows) {
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(row.x), y: Math.round(row.y),
      button: 'left', buttons: 1, clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(row.x), y: Math.round(row.y),
      button: 'left', buttons: 0, clickCount: 1 });
    check('numeric group transform moved each node',
      await page.evaluate('Number(document.getElementById("scene-property-position-x").value)') === finalX);
  }
  await page.evaluate(`(() => { const input = document.getElementById('scene-property-position-x');
    input.value = '48'; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await page.evaluate(`document.querySelector('[data-scene-view="2d"]').click()`);
  await page.press(treeRows[0].x, treeRows[0].y);
  await page.release(treeRows[0].x, treeRows[0].y);
  await page.evaluate(`(() => { const input = document.getElementById('scene-property-position-x');
    input.value = '-48'; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await page.evaluate('document.getElementById("scene-view-center").click()');
  const firstOrigin = await page.evaluate(`(() => {
    const canvas = document.getElementById('scene-canvas'), r = canvas.getBoundingClientRect();
    const [x, y] = canvas.dataset.gizmoOrigin.split(',').map(Number);
    return { x: r.left + x, y: r.top + y };
  })()`);
  await page.press(treeRows[1].x, treeRows[1].y);
  await page.release(treeRows[1].x, treeRows[1].y);
  const secondOrigin = await page.evaluate(`(() => {
    const canvas = document.getElementById('scene-canvas'), r = canvas.getBoundingClientRect();
    const [x, y] = canvas.dataset.gizmoOrigin.split(',').map(Number);
    return { x: r.left + x, y: r.top + y };
  })()`);
  const boxEvent = (type, point, modifiers, buttons) => page.send('Input.dispatchMouseEvent', {
    type, x: Math.round(point.x), y: Math.round(point.y), button: 'left', buttons, clickCount: 1, modifiers,
  });
  const beginBox = async (centre, modifiers) => {
    await boxEvent('mousePressed', { x: centre.x - 25, y: centre.y - 25 }, modifiers, 1);
    await boxEvent('mouseMoved', { x: centre.x + 25, y: centre.y + 25 }, modifiers, 1);
  };
  const halfWidth = Math.abs(secondOrigin.x - firstOrigin.x) / 3;
  const edgeBox = { start: { x: firstOrigin.x - halfWidth - 45, y: firstOrigin.y - 25 },
    end: { x: firstOrigin.x - halfWidth / 2, y: firstOrigin.y + 25 } };
  await boxEvent('mousePressed', edgeBox.start, 2, 1);
  await boxEvent('mouseMoved', edgeBox.end, 2, 1);
  await boxEvent('mouseReleased', edgeBox.end, 2, 0);
  check('2D marquee selects a node by its bounds without enclosing its origin',
    await selectedCount() === 1 && await page.evaluate(`document.querySelector(
      '#scene-tree .node-row:not(.node-row-root)').getAttribute('aria-selected') === 'true'`),
    { count: await selectedCount(), firstOrigin, secondOrigin, edgeBox });
  await beginBox(firstOrigin, 2);
  check('node marquee previews the selection while dragging', await selectedCount() === 1, await selectedCount());
  await boxEvent('mouseReleased', { x: firstOrigin.x + 25, y: firstOrigin.y + 25 }, 2, 0);
  check('Ctrl-drag selects nodes in the 2D viewport', await selectedCount() === 1, await selectedCount());
  await beginBox(secondOrigin, 10);
  check('Shift-marquee previews adding nodes', await selectedCount() === 2,
    { selected: await selectedCount(), firstOrigin, secondOrigin,
      canvas: await page.evaluate(`(() => { const r = document.getElementById('scene-canvas').getBoundingClientRect();
        return {left:r.left,right:r.right,top:r.top,bottom:r.bottom}; })()`) });
  await page.key('Escape');
  await boxEvent('mouseReleased', { x: secondOrigin.x + 25, y: secondOrigin.y + 25 }, 10, 0);
  check('Escape restores the selection before a marquee', await selectedCount() === 1, await selectedCount());
  await beginBox(secondOrigin, 10);
  await boxEvent('mouseReleased', { x: secondOrigin.x + 25, y: secondOrigin.y + 25 }, 10, 0);
  check('Ctrl+Shift-drag adds nodes', await selectedCount() === 2, await selectedCount());
  for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', {
    type, code: 'KeyI', key: 'i', windowsVirtualKeyCode: 73, nativeVirtualKeyCode: 73, modifiers: 2,
  });
  check('Ctrl+I inverts node selection in the viewport', await selectedCount() === 0, await selectedCount());
  await page.evaluate(`document.querySelector('[data-scene-view="3d"]').click()`);
  await page.evaluate('document.getElementById("scene-view-center").click()');
  await page.waitFor('document.getElementById("scene-3d-canvas").dataset.selectionCount === "0"', { label: '3D node view' });
  const box3d = await page.evaluate(`(() => { const r = document.getElementById('scene-3d-canvas').getBoundingClientRect();
    return { start: { x:r.left+5, y:r.top+5 }, end: { x:r.right-5, y:r.bottom-5 } }; })()`);
  await boxEvent('mousePressed', box3d.start, 2, 1);
  await boxEvent('mouseMoved', box3d.end, 2, 1);
  check('3D marquee previews visible nodes', await selectedCount() === 2, { count: await selectedCount(), box3d });
  check('3D marquee displays its rectangle', !(await page.evaluate('document.getElementById("scene-marquee").hidden')));
  await boxEvent('mouseReleased', box3d.end, 2, 0);
  check('3D marquee keeps the selection and hides its rectangle', await selectedCount() === 2
    && await page.evaluate('document.getElementById("scene-marquee").hidden'));
  const empty3d = { x: box3d.start.x + 45, y: box3d.start.y + 45 };
  await boxEvent('mousePressed', box3d.start, 2, 1);
  await boxEvent('mouseMoved', empty3d, 2, 1);
  await page.key('Escape');
  await boxEvent('mouseReleased', empty3d, 2, 0);
  check('Escape restores the pre-marquee selection in 3D', await selectedCount() === 2
    && await page.evaluate('document.getElementById("scene-marquee").hidden'));
  for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', {
    type, code: 'KeyA', key: 'a', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2,
  });
  check('Ctrl+A toggles node selection in 3D', await selectedCount() === 0, await selectedCount());
  const errors = await page.evaluate('window.__opendle.errors()');
  check('no page errors', errors.length === 0, errors);
  return { checks: 27 };
}
