export async function run({ page }) {
  let checks = 0;
  const check = (name, condition, detail) => {
    checks++;
    if (!condition) throw new Error(`${name}: ${JSON.stringify(detail)}`);
  };
  const screen = (x, y) => page.evaluate(`window.__opendle.worldToScreen(${x},${y},0)`);
  const selection = () => page.evaluate('window.__opendle.selection()');
  const brushes = () => page.evaluate('window.__opendle.brushes()');
  const click = async (x, y, modifiers = 0) => {
    const point = await screen(x, y);
    for (const [type, buttons] of [['mousePressed', 1], ['mouseReleased', 0]])
      await page.send('Input.dispatchMouseEvent', { type, x: Math.round(point.x), y: Math.round(point.y),
        button: 'left', buttons, clickCount: 1, modifiers });
  };
  const pressButton = text => page.evaluate(`window.__opendle.ui.click(
    window.__opendle.ui.find(${JSON.stringify(text)}, { within: '#inspector' }))`);
  const undo = () => page.evaluate('document.getElementById("undo").click()');

  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate('window.__opendle.projection("xy")');
  await page.evaluate('window.__opendle.tool("room")');
  await page.drag(await screen(-256, -160), await screen(-128, -32));
  await page.evaluate('window.__opendle.tool("select")');
  await page.evaluate('window.__opendle.brushMode("face")');
  await click(-192, -96);
  check('a face is selected for inset', (await selection())?.kind === 'brushFace', await selection());
  await pressButton('Inset selected faces');
  check('inset creates four border faces and selects the inner corners', (await brushes())[0].faces === 10
    && (await selection())?.kind === 'brushVertex' && (await selection())?.count === 4,
  { brushes: await brushes(), selection: await selection() });
  const cornerX = () => page.evaluate(`(() => [...document.querySelectorAll('#inspector label')]
    .find(label => label.firstChild?.textContent === 'X').querySelector('input').value)()`);
  const insetX = await cornerX();
  await page.evaluate(`(() => { const input = document.getElementById('brush-amend-percent');
    input.value = '25'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  check('inset offset updates the existing operation live', await cornerX() !== insetX
    && (await brushes())[0].faces === 10, { before: insetX, after: await cornerX() });
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { label: '3D editor' });
  check('3D highlights the inset corners', await page.evaluate('document.getElementById("scene-3d").dataset.brushSelectedVertices') === '4');
  await page.evaluate('window.__opendle.view("2d")');
  await undo();
  check('undo restores the original face', (await brushes())[0].faces === 6 && (await selection())?.kind === 'brushFace',
    await selection());
  await page.evaluate('window.__opendle.brushMode("edge")');
  await click(-192, -160);
  check('one edge is selected for loop cut', (await selection())?.kind === 'brushEdge' && (await selection())?.count === 1,
    await selection());
  await pressButton('Loop cut');
  check('loop cut splits the quad strip and selects its new corners', (await brushes())[0].faces === 10
    && (await selection())?.kind === 'brushVertex' && (await selection())?.count === 4,
  { brushes: await brushes(), selection: await selection() });
  const coordinates = () => page.evaluate(`(() => ['X','Y','Z'].map(name =>
    [...document.querySelectorAll('#inspector label')].find(label => label.firstChild?.textContent === name)
      .querySelector('input').value))()`);
  const cutPosition = await coordinates();
  await page.evaluate(`(() => { const input = document.getElementById('brush-amend-percent');
    input.value = '25'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  check('loop offset updates without making extra faces', JSON.stringify(await coordinates()) !== JSON.stringify(cutPosition)
    && (await brushes())[0].faces === 10, { before: cutPosition, after: await coordinates() });
  await page.evaluate(`(() => { const input = document.getElementById('brush-amend-cuts');
    input.value = '2'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  check('loop count adds a second continuous cut', (await brushes())[0].faces === 14
    && (await selection())?.count === 8, { brushes: await brushes(), selection: await selection() });
  await undo();
  check('undo restores the loop start edge', (await brushes())[0].faces === 6 && (await selection())?.kind === 'brushEdge',
    await selection());
  await page.evaluate('window.__opendle.brushMode("vertex")');
  await page.evaluate('document.getElementById("map").focus()');
  for (let count = 0; count < 2; count++) for (const type of ['keyDown', 'keyUp'])
    await page.send('Input.dispatchKeyEvent', { type, code: 'KeyA', key: 'a', windowsVirtualKeyCode: 65,
      nativeVirtualKeyCode: 65, modifiers: 2 });
  await click(-256, -160);
  await click(-128, -32, 2);
  check('two corners are selected for the face knife', (await selection())?.count === 2, await selection());
  await pressButton('Knife: split face between corners');
  check('knife splits the selected face', (await brushes())[0].faces === 7, await brushes());
  await undo();
  check('undo restores the uncut face', (await brushes())[0].faces === 6 && (await selection())?.count === 2,
    await selection());
  await page.evaluate('window.__opendle.brushMode("edge")');
  await click(-192, -160);
  await click(-192, -32, 2);
  check('two edges are selected for the knife', (await selection())?.kind === 'brushEdge'
    && (await selection())?.count === 2, await selection());
  await pressButton('Knife: cut between edges');
  check('knife cuts the face between edge midpoints', (await brushes())[0].faces === 7
    && (await selection())?.kind === 'brushVertex' && (await selection())?.count === 2,
  { brushes: await brushes(), selection: await selection() });
  const beforeMove = await cornerX();
  await page.evaluate(`(() => { const input = [...document.querySelectorAll('#inspector label')]
    .find(label => label.firstChild?.textContent === 'X').querySelector('input');
    input.value = String(Number(input.value) + 8); input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  check('mesh knife corners can be moved together', Math.abs(Number(await cornerX()) - Number(beforeMove) - 8) < .01,
    { beforeMove, after: await cornerX() });
  await undo();
  check('undo restores the mesh corners', await cornerX() === beforeMove, await cornerX());
  await undo();
  check('undo restores the selected edges', (await brushes())[0].faces === 6 && (await selection())?.kind === 'brushEdge'
    && (await selection())?.count === 2, await selection());
  const errors = await page.evaluate('window.__opendle.errors()');
  check('no page errors', errors.length === 0, errors);
  return { checks };
}
