export async function run({ page }) {
  let checks = 0;
  const check = (name, condition, detail) => {
    checks++;
    if (!condition) throw new Error(`${name}: ${JSON.stringify(detail)}`);
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const screen = (x, y, z) => page.evaluate(`window.__opendle.worldToScreen(${x},${y},${z})`);
  const click = async (x, y, z) => {
    const point = await screen(x, y, z);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
    await page.press(point.x, point.y);
    await page.release(point.x, point.y);
  };
  const openings = () => page.evaluate('window.__opendle.wallOpenings()');
  const status = () => page.evaluate(`({ state: window.__opendle.status(), text: document.getElementById('status').textContent })`);
  const draw = async () => {
    for (const [y, z] of [[-64, 32], [64, 32], [64, 96], [0, 80], [-64, 96]]) await click(-384, y, z);
    await page.key('Enter');
  };
  await page.evaluate('window.__opendle.newDocument(); window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { timeout: 45000, label: '3D editor' });
  await page.evaluate('window.__opendle.focus({x:-384,y:0,z:64},{distance:170,angle:Math.PI})');
  await wait(300);
  await page.evaluate(`(() => { window.__opendle.tool('cut');
    const mode = document.querySelector('[aria-label="Cut operation"]');
    mode.value = 'wall-shape'; mode.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await draw();
  check('wall outline is selected without changing geometry', (await openings()).length === 0
    && await page.evaluate(`![...document.querySelectorAll('#cut-tools button')]
      .find(button => button.textContent === 'Delete selected wall shape').disabled`), await status());
  await page.key('Delete');
  const cut = await openings();
  check('Delete creates the exact five-corner opening', cut.length === 1 && cut[0].openings[0].points.length === 5,
    { cut, status: await status() });
  await page.evaluate('window.__opendle.tool("select")');
  await click(-384, 150, 64);
  check('the surrounding wall remains pickable', (await page.evaluate('window.__opendle.selection()'))?.kind === 'wall',
    await status());
  await click(-384, 0, 48);
  check('the opening is not picked as solid wall', (await page.evaluate('window.__opendle.selection()'))?.kind !== 'wall',
    await status());
  await page.evaluate('document.getElementById("undo").click()');
  check('undo restores the wall', (await openings()).length === 0, await openings());
  await page.evaluate(`(async () => {
    const { createProject, addRoom } = await import('/shared/project.js');
    const project = createProject();
    addRoom(project, { x: -384, y: -656, width: 768, depth: 200 });
    window.__opendle.view('2d');
    window.__opendle.setProject(project);
    window.__opendle.view('3d');
  })()`);
  await page.waitFor('window.__opendle.state().sceneReady', { timeout: 45000, label: 'two-room 3D editor' });
  await page.evaluate('window.__opendle.focus({x:0,y:-256,z:64},{distance:170,angle:-Math.PI/2})');
  await wait(300);
  await page.evaluate(`(() => { window.__opendle.tool('cut');
    const mode = document.querySelector('[aria-label="Cut operation"]');
    mode.value = 'wall-shape'; mode.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('[aria-label="Wall extrusion depth"]').value = '200'; })()`);
  for (const [x, z] of [[64, 64], [0, 96], [-64, 64], [-64, 0], [64, 0]]) await click(x, -256, z);
  await page.key('Enter');
  check('sloped tunnel outline is selected', await page.evaluate(`![...document.querySelectorAll('#cut-tools button')]
    .find(button => button.textContent === 'Extrude selected wall shape').disabled`), await status());
  await page.evaluate(`([...document.querySelectorAll('#cut-tools button')]
    .find(button => button.textContent === 'Extrude selected wall shape')).click()`);
  const tunnel = await page.evaluate('window.__opendle.state()');
  check('extrusion connects the rooms with a shaped tunnel', tunnel.sectors === 3 && tunnel.brushes > 0,
    { tunnel, status: await status() });
  await page.evaluate('window.__opendle.tool("select")');
  await click(0, -256, 112);
  const surrounding = await page.evaluate('window.__opendle.selection()');
  check('wall above the shaped tunnel remains visible and pickable', surrounding?.kind === 'wall',
    { surrounding, status: await status() });
  await click(0, -256, 48);
  const through = await page.evaluate('window.__opendle.selection()');
  check('the tunnel mouth is not blocked by its wall', through?.id !== surrounding.id,
    { surrounding, through, status: await status() });
  await page.evaluate('document.getElementById("undo").click()');
  const undone = await page.evaluate('window.__opendle.state()');
  check('undo removes the tunnel as one edit', undone.sectors === 2 && undone.brushes === 0, undone);
  await page.evaluate(`(async () => {
    const { createProject, addRoom } = await import('/shared/project.js');
    const { extrudeWallOpening } = await import('/shared/geometry-cut.js');
    const project = createProject();
    addRoom(project, { x: -384, y: -656, width: 768, depth: 200 });
    extrudeWallOpening(project, { wallId: 'w1', depth: -200, points: [
      {t: 5/12, z: 0}, {t: 7/12, z: 0}, {t: 7/12, z: 64}, {t: 5/12, z: 64}] });
    window.__opendle.view('2d'); window.__opendle.setProject(project); window.__opendle.view('3d');
  })()`);
  await page.waitFor('window.__opendle.state().sceneReady', { timeout: 45000, label: 'rectangular tunnel' });
  await page.evaluate('window.__opendle.focus({x:0,y:-256,z:64},{distance:170,angle:-Math.PI/2}); window.__opendle.tool("select")');
  await wait(300);
  await click(0, -256, 96);
  await page.waitFor(`document.getElementById('scene-3d').dataset.outlineBox`, { timeout: 10000, label: 'wall selection outline' });
  const portal = await page.evaluate(`(() => {
    const canvas = document.getElementById('scene-3d'), rect = canvas.getBoundingClientRect();
    const expected = window.__opendle.worldToScreen(0, -256, 96);
    const origin = canvas.dataset.gizmoOrigin.split(',').map(Number);
    return { selection: window.__opendle.selection(), outline: canvas.dataset.outlineBox, handles: canvas.dataset.handles,
      gizmo: canvas.dataset.gizmoOrigin,
      distance: Math.hypot(origin[0] + rect.left - expected.x, origin[1] + rect.top - expected.y) };
  })()`);
  check('selection and gizmo stay on the upper wall, not the rectangular tunnel opening',
    portal.selection?.part === 'upper' && portal.outline === '128x64x0' && portal.distance < 3, portal);
  await page.evaluate(`(async () => {
    const { createProject } = await import('/shared/project.js');
    const { createWallOpening } = await import('/shared/geometry-cut.js');
    const project = createProject();
    createWallOpening(project, { wallId: 'w1', points: [
      {t: 0, z: 0}, {t: 1, z: 0}, {t: 1, z: 64}, {t: 0, z: 64}] });
    window.__opendle.view('2d'); window.__opendle.setProject(project); window.__opendle.view('3d');
  })()`);
  await page.waitFor('window.__opendle.state().sceneReady', { timeout: 45000, label: 'wall with doorway' });
  await page.evaluate('window.__opendle.focus({x:0,y:-256,z:64},{distance:170,angle:-Math.PI/2}); window.__opendle.tool("select")');
  await wait(300);
  await click(0, -256, 96);
  await page.waitFor(`document.getElementById('scene-3d').dataset.outlineBox === '768x64x0'`,
    { timeout: 10000, label: 'outline above wall opening' });
  const hole = await page.evaluate(`(() => {
    const canvas = document.getElementById('scene-3d'), rect = canvas.getBoundingClientRect();
    const expected = window.__opendle.worldToScreen(0, -256, 96);
    const origin = canvas.dataset.gizmoOrigin.split(',').map(Number);
    return { selection: window.__opendle.selection(), outline: canvas.dataset.outlineBox,
      distance: Math.hypot(origin[0] + rect.left - expected.x, origin[1] + rect.top - expected.y) };
  })()`);
  check('selection and gizmo stay above a full-width cut opening', hole.selection?.kind === 'wall' && hole.distance < 3, hole);
  const errors = await page.evaluate('window.__opendle.errors()');
  check('no page errors', errors.length === 0, errors);
  return { checks };
}
