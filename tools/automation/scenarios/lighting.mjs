// Lighting settings and the Godot-style camera, driven through the editor's own controls.
//
// The scene is built twice — room only, then with bounce, a sun and shadows — so a shader that
// stopped compiling because of a lighting term fails here instead of in front of a person.

export async function run({ page }) {
  const steps = [];
  const check = (name, ok, detail) => {
    steps.push({ name, ok, ...(detail === undefined ? {} : { detail }) });
    if (!ok) {
      const trail = steps.map(step => `${step.ok ? 'ok  ' : 'FAIL'} ${step.name}${step.detail === undefined ? '' : ` ${JSON.stringify(step.detail)}`}`);
      throw new Error(`${name}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}\n${trail.join('\n')}`);
    }
  };
  const wait = ms => new Promise(done => setTimeout(done, ms));

  // The Environment tab builds the lighting panel.
  await page.evaluate(`document.querySelector('[data-tab="environment"]').click()`);
  await page.waitFor(`Boolean([...document.querySelectorAll('#environment-form h2')].find(h => /Global illumination/.test(h.textContent)))`,
    { timeout: 15000, label: 'the lighting panel' });
  const panel = await page.evaluate(`(() => {
    const labels = [...document.querySelectorAll('#environment-form label')].map(label => ({
      text: label.textContent.trim().slice(0, 48), tag: label.querySelector('select,input')?.type || label.querySelector('select') ? 'control' : null }));
    return { labels: labels.filter(entry => entry.tag).map(entry => entry.text),
      sun: [...document.querySelectorAll('#environment-form h2')].map(h => h.textContent),
      mode: [...document.querySelectorAll('#environment-form label')].find(l => l.textContent.startsWith('Mode'))?.querySelector('select')?.value };
  })()`);
  check('the Environment tab has a Global illumination and a Sun section',
    panel.sun.some(text => /Global illumination/.test(text)) && panel.sun.some(text => /^Sun$/.test(text)), panel.sun);
  check('the mode starts at sector light only', panel.mode === 'none', panel.mode);
  for (const wanted of ['Ambient intensity', 'Sky fill intensity', 'Indirect bounce', 'Exposure', 'Azimuth', 'Elevation', 'Intensity'])
    check(`it offers ${wanted}`, panel.labels.some(text => text.startsWith(wanted)), panel.labels);

  // Changing the mode stores it, clamped, in the project.
  const applied = await page.evaluate(`(() => {
    const label = [...document.querySelectorAll('#environment-form label')].find(l => l.textContent.startsWith('Mode'));
    const select = label.querySelector('select');
    select.value = 'bounce';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return window.__opendle.project().environment.lighting;
  })()`);
  check('choosing bounce writes a full, valid lighting record',
    applied.mode === 'bounce' && applied.ambient && applied.sun && applied.exposure === 1, applied);

  // Turn the sun on and give it shadows, then check the 3D view still builds and reports ready.
  await page.evaluate(`(() => {
    const box = [...document.querySelectorAll('#environment-form input[type=checkbox]')]
      .find(input => /Sun light/.test(input.closest('label').textContent));
    box.checked = true; box.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await wait(300);
  await page.evaluate(`(() => {
    const box = [...document.querySelectorAll('#environment-form input[type=checkbox]')]
      .find(input => /Cast shadows/.test(input.closest('label').textContent));
    box.checked = true; box.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await wait(600);
  const lighting = await page.evaluate(`window.__opendle.project().environment.lighting`);
  check('the sun can be enabled with shadows', lighting.sun.enabled === true && lighting.sun.shadows === true, lighting.sun);

  // A room in 3D with the sun on: the scene must still build.
  await page.evaluate(`window.__opendle.tool('room')`);
  await page.evaluate(`window.__opendle.projection('xy')`);
  await wait(200);
  const from = await page.evaluate('window.__opendle.worldToScreen(-160, -96)');
  const to = await page.evaluate('window.__opendle.worldToScreen(96, 96)');
  await page.drag(from, to, { steps: 8 });
  await wait(300);
  await page.evaluate(`window.__opendle.view('3d')`);
  await page.waitFor(`window.__opendle.state().sceneReady === true`, { timeout: 60000, label: 'the 3D scene with lighting on' });
  const status = await page.evaluate(`document.getElementById('status').textContent`);
  check('the 3D scene still builds with bounce, sun and shadows', /ready/i.test(status), status);

  // Changing a lighting value with the 3D view open must update it live, not fail.
  await page.evaluate(`(() => {
    const label = [...document.querySelectorAll('#environment-form label')].find(l => l.textContent.startsWith('Exposure'));
    const input = label.querySelector('input');
    input.value = '1.6'; input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await wait(800);
  const live = await page.evaluate(`({ exposure: window.__opendle.project().environment.lighting.exposure,
    ready: window.__opendle.state().sceneReady, status: document.getElementById('status').textContent })`);
  check('a lighting change reaches the open 3D view without a rebuild failure',
    live.exposure === 1.6 && live.ready === true && !/failed/i.test(live.status), live);

  // The shader and the light rig, not the panel: this is what the renderer is actually holding.
  const drawn = await page.evaluate('window.__opendle.sceneStats().lighting');
  check('the renderer holds the bounce, the sun direction and the exposure',
    drawn && drawn.mode === 'bounce' && drawn.exposure === 1.6 && drawn.sun.enabled === true
      && Math.abs(drawn.sun.direction[1] - Math.sin(40 * Math.PI / 180)) < .01
      && drawn.shadowLights === 1, drawn);

  // A camera object: the inspector exposes the Camera3D fields. The camera is added to the open
  // document (the same shape the entity tool builds), then selected from the entity bar.
  await page.evaluate(`(() => {
    const project = structuredClone(window.__opendle.project());
    project.map.entities.push({ id: 'cam_check', name: 'Intro camera', type: 'camera', x: 0, y: 0, angle: 0,
      cameraFov: 90, cameraPitch: 0, cameraHeight: 48, cameraProjection: 'perspective',
      cameraNear: 4, cameraFar: 32768, cameraKeepAspect: 'height', cameraExposure: 1 });
    window.__opendle.setProject(project);
  })()`);
  await wait(700);
  const clicked = await page.evaluate(`(() => {
    const row = [...document.querySelectorAll('#entities [data-entity-id], #entities button, #entities [role=button]')]
      .find(element => /Intro camera/.test(element.textContent));
    if (!row) return false;
    row.click();
    return true;
  })()`);
  await wait(500);
  const camFields = await page.evaluate(`(() => {
    const text = document.getElementById('inspector').textContent;
    return { hasProjection: /Projection/.test(text), hasNear: /Near plane/.test(text),
      hasCull: /Cull layers/.test(text), hasRoll: /Roll/.test(text), hasSummary: text.includes('near 4 / far 32768') };
  })()`);
  check('a selected camera shows the Camera3D fields',
    camFields.hasProjection && camFields.hasNear && camFields.hasCull && camFields.hasRoll, camFields);
  check('the camera panel summarises the projection it will draw', camFields.hasSummary === true, camFields);
  // Dynamic lights: more lamps than the shader has slots for, and the renderer keeps the sixteen
  // that matter instead of the first sixteen authored.
  await page.evaluate(`(() => {
    const project = structuredClone(window.__opendle.project());
    for (let index = 0; index < 24; index++) {
      project.map.entities.push({ id: 'lamp_' + index, name: 'Lamp ' + index, type: 'light',
        x: -200 + index * 20, y: 40, angle: 90, elevation: 40,
        light: { color: '#ffddaa', intensity: 1 + index / 10, radius: 260, cone: index % 3 === 0 ? 45 : 180 } });
    }
    window.__opendle.setProject(project);
  })()`);
  await page.evaluate(`window.__opendle.view('3d')`);
  await page.waitFor(`window.__opendle.state().sceneReady === true`, { timeout: 60000, label: 'the scene with 24 lamps' });
  await wait(1200);
  const budget = await page.evaluate('window.__opendle.sceneStats().lighting.lights');
  check('twenty-four lamps are authored but only sixteen are shaded', budget.authored === 24 && budget.drawn === 16, budget);
  check('the lights that are drawn are fading in rather than popping', budget.fading > 0, budget);

  const errors = await page.evaluate('window.__opendle.errors()');
  check('no page error was produced along the way', errors.length === 0, errors);
  return { steps, checks: steps.length };
}
