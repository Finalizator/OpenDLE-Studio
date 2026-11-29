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
    // The reflection mode is the performance switch, and it has to reach the renderer live: a
    // mapper judges it by watching the surface change, not by reloading the level.
    const dials = async () => {
      for (let attempt = 0; attempt < 40; attempt++) {
        const labels = await page.evaluate(`[...document.querySelectorAll('dialog.shader-look input[type=range]')]
          .map(input => input.getAttribute('aria-label'))`);
        if (labels.length) return labels;
        await wait(100);
      }
      return [];
    };
    const toggle = async value => {
      await page.evaluate(`(() => {
        const ui = window.__opendle.ui;
        if (!document.querySelector('dialog.shader-look')) ui.click(ui.find('Water look', { within: '#inspector' }));
        return true;
      })()`);
      const labels = await dials();
      if (!labels.includes('screenSpaceReflections')) {
        throw new Error('The look window does not offer a reflection dial: ' + JSON.stringify({ labels,
          status: await page.evaluate(`document.getElementById('status').textContent`),
          dialogs: await page.evaluate('window.__opendle.ui.dialogs()'),
          shaders: await page.evaluate('window.__opendle.shaders()') }));
      }
      await page.evaluate(`(() => {
        const slider = [...document.querySelectorAll('dialog.shader-look input[type=range]')]
          .find(input => input.getAttribute('aria-label') === 'screenSpaceReflections');
        slider.value = ${JSON.stringify(String(value))};
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        slider.dispatchEvent(new Event('change', { bubbles: true }));
        return slider.value;
      })()`);
      let seen = null;
      for (let attempt = 0; attempt < 80; attempt++) {
        seen = await page.evaluate(`({ ...document.querySelector('#scene-3d').dataset, errors: window.__opendle.errors() })`);
        if (!seen.errors.length && seen.referenceWaterReflections === (value ? 'screen' : 'rays')) break;
        await wait(150);
      }
      return { ...seen, labels };
    };
    const screen = await toggle(1);
    if (screen.referenceWaterReflections !== 'screen' || screen.errors.length) {
      throw new Error('Screen-space reflections did not reach the view: '
        + JSON.stringify({ reflections: screen.referenceWaterReflections, errors: screen.errors,
          dials: screen.labels, seen: { shader: screen.referenceWaterShader, dials: screen.referenceWaterDials },
          shaders: await page.evaluate('window.__opendle.shaders()') }));
    }
    // The switch has to stop the work, not only change a label: a water look that keeps tracing
    // both rays while it says "screen" saves nothing, and this is the number that says so.
    if (Number(screen.referenceWaterRayPasses) !== 0) {
      throw new Error('Screen-space reflections still traced ray passes: '
        + JSON.stringify({ passes: screen.referenceWaterRayPasses }));
    }
    const shaders = await page.evaluate('window.__opendle.shaders()');
    const dialled = shaders.find(shader => shader.id === brushes[0].shaderId);
    if (dialled?.uniforms?.screenSpaceReflections !== 1) {
      throw new Error('The reflection setting was not stored in the project: ' + JSON.stringify(dialled));
    }
    const traced = await toggle(0);
    if (traced.referenceWaterReflections !== 'rays' || traced.errors.length) {
      throw new Error('Turning screen-space reflections off did not restore the ray pass: ' + JSON.stringify(traced));
    }
    if (Number(traced.referenceWaterRayPasses) !== 2) {
      throw new Error('The traced look drew ' + traced.referenceWaterRayPasses + ' ray passes instead of 2');
    }
    await page.evaluate(`document.querySelector('dialog.shader-look')?.close()`);
    results.push({ kind, shader: brushes[0].shaderId, backend: status.canvas.rendererBackend, reflections: 'toggled' });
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
