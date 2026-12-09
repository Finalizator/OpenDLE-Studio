// Does a generated collision shape stay on its model when the object is moved in the layout?
// A real 32-unit box model: the generated collider is measured from its triangles.
const MODEL = 'data:model/gltf-binary;base64,Z2xURgIAAADEAgAAAAIAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmUiOjAsInNjZW5lcyI6W3sibm9kZXMiOlswXX1dLCJub2RlcyI6W3sibWVzaCI6MCwibmFtZSI6IkJveCJ9XSwibWVzaGVzIjpbeyJwcmltaXRpdmVzIjpbeyJhdHRyaWJ1dGVzIjp7IlBPU0lUSU9OIjowfSwiaW5kaWNlcyI6MX1dfV0sImJ1ZmZlcnMiOlt7ImJ5dGVMZW5ndGgiOjE2OH1dLCJidWZmZXJWaWV3cyI6W3siYnVmZmVyIjowLCJieXRlT2Zmc2V0IjowLCJieXRlTGVuZ3RoIjo5NiwidGFyZ2V0IjozNDk2Mn0seyJidWZmZXIiOjAsImJ5dGVPZmZzZXQiOjk2LCJieXRlTGVuZ3RoIjo3MiwidGFyZ2V0IjozNDk2M31dLCJhY2Nlc3NvcnMiOlt7ImJ1ZmZlclZpZXciOjAsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50Ijo4LCJ0eXBlIjoiVkVDMyIsIm1pbiI6Wy0xNiwtMTYsLTE2XSwibWF4IjpbMTYsMTYsMTZdfSx7ImJ1ZmZlclZpZXciOjEsImNvbXBvbmVudFR5cGUiOjUxMjMsImNvdW50IjozNiwidHlwZSI6IlNDQUxBUiJ9XX0gIKgAAABCSU4AAACAwQAAgMEAAIDBAACAQQAAgMEAAIDBAACAQQAAgEEAAIDBAACAwQAAgEEAAIDBAACAwQAAgMEAAIBBAACAQQAAgMEAAIBBAACAQQAAgEEAAIBBAACAwQAAgEEAAIBBAAABAAIAAAACAAMABAAGAAUABAAHAAYAAAAEAAUAAAAFAAEAAwACAAYAAwAGAAcAAAADAAcAAAAHAAQAAQAFAAYAAQAGAAIA';

export async function run({ page }) {
  const steps = [];
  const check = (name, ok, detail) => {
    steps.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
    if (!ok) throw new Error(`${name}: ${JSON.stringify(detail)}\n${steps.map(step => `${step.ok ? 'ok  ' : 'FAIL'} ${step.name}`).join('\n')}`);
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  await page.evaluate('window.__opendle.newDocument()');
  // A model object, placed the way a drop places one.
  await page.evaluate(`(() => {
    const project = window.__opendle.project();
    project.assets.push({ id: 'model_probe', name: 'Probe model', kind: 'model', format: 'glb',
      src: '${MODEL}', animations: [], modelBounds: { min: [-16,-16,-16], max: [16,16,16], size: [32,32,32] } });
    const player = project.map.entities.find(entity => entity.type === 'player');
    project.map.entities.push({ id: 'probe', name: 'Probe', type: 'decoration', x: player.x, y: player.y + 128,
      angle: 0, elevation: 0, modelAsset: 'model_probe', modelScale: 32 });
    window.__opendle.setProject(project);
    return { entities: window.__opendle.project().map.entities.map(e => e.name), assets: window.__opendle.project().assets.length };
  })()`).then(result => console.log('project after edit', JSON.stringify(result)));
  // Select it in the top view, where picking is exact, then use the inspector.
  const probe = await page.evaluate(`(() => { const e = window.__opendle.project().map.entities.find(i => i.id === 'probe');
    return { x: e.x, y: e.y }; })()`);
  await page.evaluate(`window.__opendle.focus({ x: ${probe.x}, y: ${probe.y} }, { distance: 600 })`);
  await wait(400);
  const at = await page.evaluate(`window.__opendle.worldToScreen(${probe.x}, ${probe.y}, 0)`);
  await page.press(at.x, at.y); await page.release(at.x, at.y);
  await wait(500);
  const selected = await page.evaluate('window.__opendle.selection()');
  check('the model object is selected', selected?.id === 'probe', selected);
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { timeout: 120000, interval: 200, label: 'the 3D view' });
  await wait(400);

  // Generate the collision mesh through the inspector button.
  const clicked = await page.evaluate(`(() => {
    const button = [...document.querySelectorAll('#inspector button')].find(item => item.textContent === 'Generate collision mesh');
    if (!button) return 'no button';
    button.click();
    return 'clicked';
  })()`);
  await wait(1200);
  const generated = await page.evaluate(`(() => {
    const p = window.__opendle.project();
    const shape = p.map.entities.find(entity => entity.collision);
    const model = p.map.entities.find(entity => !entity.collision && entity.modelAsset);
    return shape ? { clicked: true, shape: { id: shape.id, x: shape.x, y: shape.y, elevation: shape.elevation || 0,
      parentId: shape.parentId, group: shape.groupId }, model: { id: model.id, x: model.x, y: model.y, elevation: model.elevation || 0 } } : null;
  })()`);
  check('a collision shape was generated under the model', Boolean(generated), { clicked, generated });

  // Move the object with the numeric X field, which is the layout's own transform path.
  const moved = await page.evaluate(`(() => {
    const p = window.__opendle.project();
    const root = p.map.entities.find(entity => entity.id === ${JSON.stringify(generated.shape.parentId)});
    const inputs = [...document.querySelectorAll('#inspector input[type=number]')];
    const field = inputs[0];
    if (!field) return { error: 'no numeric field', value: null };
    const before = root.x;
    field.value = String(Number(field.value) + 128);
    field.dispatchEvent(new Event('change', { bubbles: true }));
    return { before, wrote: field.value };
  })()`);
  await wait(900);
  const after = await page.evaluate(`(() => {
    const p = window.__opendle.project();
    const shape = p.map.entities.find(entity => entity.collision);
    const model = p.map.entities.find(entity => entity.id === ${JSON.stringify(generated.shape.parentId)});
    return { shape: { x: shape.x, y: shape.y }, model: { x: model.x, y: model.y } };
  })()`);
  check('the model moved', after.model.x !== generated.model.x, { moved, before: generated.model, after });
  check('the generated collision shape moved with it',
    after.shape.x === after.model.x && after.shape.y === after.model.y,
    { shape: generated.shape, model: generated.model, after });
  // Dragging the model in the 3D view must place it on the surface under the pointer, and the
  // generated collider must land with it — the same way dropping an asset places an object.
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { timeout: 120000, interval: 200, label: 'the 3D view' });
  const spot = await page.evaluate(`(() => {
    const p = window.__opendle.project();
    const model = p.map.entities.find(entity => !entity.collision && entity.modelAsset);
    window.__opendle.focus({ x: model.x, y: model.y, z: 0 }, { distance: 460, angle: 0.9 });
    return { x: model.x, y: model.y };
  })()`);
  await wait(900);
  const from = await page.evaluate(`window.__opendle.worldToScreen(${spot.x}, ${spot.y}, 16)`);
  await page.move(from.x, from.y);
  await page.press(from.x, from.y);
  await page.drag({ x: from.x, y: from.y }, { x: from.x + 90, y: from.y + 30 }, { steps: 12 });
  await wait(800);
  const dropped = await page.evaluate(`(() => {
    const p = window.__opendle.project();
    const shape = p.map.entities.find(entity => entity.collision);
    const model = p.map.entities.find(entity => !entity.collision && entity.modelAsset);
    return { model: { x: model.x, y: model.y, elevation: model.elevation ?? 0 },
      shape: { x: shape.x, y: shape.y, elevation: shape.elevation ?? 0 } };
  })()`);
  check('a mouse drag moves the model', dropped.model.x !== after.model.x || dropped.model.y !== after.model.y,
    { before: after.model, dropped });
  check('the generated collider landed with it',
    dropped.shape.x === dropped.model.x && dropped.shape.y === dropped.model.y &&
    Math.abs(dropped.shape.elevation - dropped.model.elevation) < 0.01,
    { model: dropped.model, shape: dropped.shape });
  return steps;
}
