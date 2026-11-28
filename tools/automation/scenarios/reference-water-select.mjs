const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function run({ page }) {
  await page.evaluate('window.__opendle.newDocument()');
  if (process.env.OPENDLE_REFERENCE_WATER_SMALL === '1') {
    await page.evaluate(`(() => { const canvas = document.querySelector('#scene-3d');
      canvas.style.width = '160px'; canvas.style.height = '90px'; })()`);
  }
  await page.evaluate('window.__opendle.projection("xy")');
  await page.evaluate('window.__opendle.tool("room")');
  await wait(300);
  const start = await page.evaluate('window.__opendle.worldToScreen(-128, -128, 0)');
  const end = await page.evaluate('window.__opendle.worldToScreen(128, 128, 0)');
  await page.drag(start, end, { steps: 10 });
  await wait(300);
  await page.evaluate('window.__opendle.tool("select")');
  await page.evaluate(`window.__opendle.ui.click(window.__opendle.ui.find('Water body', { within: '#inspector' }))`);
  const results = [];
  for (const kind of ['still-water-pool', 'ocean-clearwater']) {
    await page.evaluate(`(() => {
      const row = [...document.querySelectorAll('#inspector label')].find(label => label.textContent.startsWith('Brush shader'));
      const select = row.querySelector('select');
      select.value = ${JSON.stringify('library:')} + ${JSON.stringify(kind)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await wait(400);
    const brushes = await page.evaluate('window.__opendle.brushes()');
    if (!brushes[0]?.shaderId?.startsWith(kind.replaceAll('-', '_'))) {
      throw new Error('Water shader was not assigned: ' + JSON.stringify(brushes));
    }
    await page.evaluate('window.__opendle.view("3d")');
    let status;
    for (let attempt = 0; attempt < 120; attempt++) {
      status = await page.evaluate(`({
        state: window.__opendle.state(), errors: window.__opendle.errors(),
        canvas: { ...document.querySelector('#scene-3d').dataset }, status: window.__opendle.status()
      })`);
      const expected = kind === 'still-water-pool' ? 'still' : 'clearwater';
      if ((status.canvas.referenceWater === '1' && status.canvas.referenceWaterKinds === expected) ||
          status.errors.length || status.state.view !== '3d') break;
      await wait(500);
    }
    if (status.canvas.referenceWater !== '1' ||
        status.canvas.referenceWaterKinds !== (kind === 'still-water-pool' ? 'still' : 'clearwater') ||
        status.errors.length || status.state.view !== '3d') {
      throw new Error('Reference water did not render: ' + JSON.stringify(status));
    }
    results.push({ kind, shader: brushes[0].shaderId, backend: status.canvas.rendererBackend });
    await page.evaluate('window.__opendle.view("2d")');
    await wait(300);
  }
  await page.evaluate(`window.__opendle.ui.click(window.__opendle.ui.find('Solid', { within: '#inspector' }))`);
  await wait(300);
  const solid = (await page.evaluate('window.__opendle.brushes()'))[0];
  if (solid.kind !== 'solid') throw new Error('Could not switch water body to solid brush');
  await page.evaluate('window.__opendle.view("3d")');
  let solidStatus;
  for (let attempt = 0; attempt < 120; attempt++) {
    solidStatus = await page.evaluate(`({
      state: window.__opendle.state(), errors: window.__opendle.errors(),
      canvas: { ...document.querySelector('#scene-3d').dataset }, status: window.__opendle.status()
    })`);
    if (solidStatus.canvas.referenceWater === '6' || solidStatus.errors.length || solidStatus.state.view !== '3d') break;
    await wait(500);
  }
  if (solidStatus.canvas.referenceWater !== '6' || solidStatus.errors.length || solidStatus.state.view !== '3d') {
    throw new Error('Solid brush water did not render: ' + JSON.stringify(solidStatus));
  }
  results.push({ kind: 'solid-brush', faces: 6 });
  return { results };
}
