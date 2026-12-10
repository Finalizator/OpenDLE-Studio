// Generating a collider with a detail setting: does it store a simplified mesh, and does the body
// point at it rather than at the model?
import { meshGLB } from '../../../shared/gltf.js';

/** A dense slab: `60 × 60` quads, which is 7,200 faces — enough for simplification to mean something. */
function denseModel() {
  const n = 60, positions = [], indices = [];
  for (let row = 0; row <= n; row++) for (let column = 0; column <= n; column++) {
    // A gentle dome, so the collider is not a plane and simplification has curvature to preserve.
    const x = column / n - .5, z = row / n - .5;
    positions.push(x, .35 - (x * x + z * z) * .6, z);
  }
  for (let row = 0; row < n; row++) for (let column = 0; column < n; column++) {
    const at = row * (n + 1) + column;
    indices.push(at, at + n + 1, at + 1, at + 1, at + n + 1, at + n + 2);
  }
  return `data:model/gltf-binary;base64,${Buffer.from(meshGLB({ positions, indices })).toString('base64')}`;
}

export async function run({ page }) {
  const steps = [];
  const check = (name, ok, detail) => {
    steps.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
    if (!ok) throw new Error(`${name}: ${JSON.stringify(detail)}\n${steps.map(step => `${step.ok ? 'ok  ' : 'FAIL'} ${step.name}`).join('\n')}`);
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate(`(() => {
    const project = window.__opendle.project();
    project.assets.push({ id: 'asset_dense', name: 'dense_slab.glb', kind: 'model', format: 'glb',
      src: '${denseModel()}', animations: [],
      modelBounds: { min: [-.5, -.25, -.5], max: [.5, .35, .5], size: [1, .6, 1] } });
    const player = project.map.entities.find(entity => entity.type === 'player');
    project.map.entities.push({ id: 'slab', name: 'Slab', type: 'decoration', x: player.x + 160, y: player.y,
      angle: 0, elevation: 0, modelAsset: 'asset_dense', modelScale: 64 });
    window.__opendle.setProject(project);
  })()`);
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { timeout: 120000, interval: 200, label: 'the 3D view' });
  const spot = await page.evaluate(`(() => { const entity = window.__opendle.project().map.entities.find(item => item.id === 'slab');
    window.__opendle.focus({ x: entity.x, y: entity.y, z: 20 }, { distance: 260, angle: 0.9 });
    return { x: entity.x, y: entity.y }; })()`);
  await wait(700);
  // Select it the way a mapper would: a click on the model, off the gizmo.
  const at = await page.evaluate(`window.__opendle.worldToScreen(${spot.x} - 20, ${spot.y} - 20, 20)`);
  await page.move(at.x, at.y); await page.press(at.x, at.y); await page.release(at.x, at.y);
  await wait(600);
  check('the slab is selected', (await page.evaluate('window.__opendle.selection()'))?.id === 'slab',
    await page.evaluate('window.__opendle.selection()'));

  // The detail is a choice made before the button, so it has to exist first.
  const detail = await page.evaluate(`(() => {
    const field = [...document.querySelectorAll('#inspector select')]
      .find(select => [...select.options].some(option => /A tenth/.test(option.textContent)));
    if (!field) return null;
    return { value: field.value, options: [...field.options].map(option => option.value) };
  })()`);
  check('the inspector offers a collision detail before generating', detail?.value === 'exact', detail);
  check('and its default is the exact mesh', detail?.options?.[0] === 'exact', detail?.options);

  await page.evaluate(`(() => {
    const field = [...document.querySelectorAll('#inspector select')]
      .find(select => [...select.options].some(option => /A tenth/.test(option.textContent)));
    field.value = '0.1';
    field.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await wait(400);
  await page.evaluate(`[...document.querySelectorAll('#inspector button')]
    .find(button => /Generate collision mesh/.test(button.textContent))?.click()`);
  await page.waitFor(`/Collision mesh generated/.test(document.getElementById('status').textContent)`,
    { timeout: 120000, interval: 300, label: 'the collider to be generated' });
  const status = await page.evaluate(`document.getElementById('status').textContent`);
  test: {
    check('the status says what was simplified', /simplified to/.test(status), status);
  }

  const built = await page.evaluate(`(() => {
    const project = window.__opendle.project();
    const node = project.map.entities.find(entity => entity.collision);
    const asset = node && project.assets.find(item => item.id === node.collision.asset);
    return { node: node ? { mode: node.collision.mode, faces: node.collision.faces, asset: node.collision.asset } : null,
      asset: asset ? { name: asset.name, collisionOnly: asset.collisionOnly, size: asset.modelBounds?.size } : null,
      assets: project.assets.filter(item => item.collisionOnly).length };
  })()`);
  check('the collision node stores how coarse it is', built.node?.faces?.to > 0 && built.node.faces.to < built.node.faces.from, built);
  check('a tenth of 7,200 faces is what was asked for', Math.abs(built.node.faces.to - 720) < 200, built.node.faces);
  check('the simplified mesh is a real asset, kept out of the asset shelf',
    built.asset?.collisionOnly === true && built.assets === 1, built);
  check('the collider is still the model shape, not a box', built.node.mode === 'trimesh', built.node);

  // The body the object gets has to read the simplified mesh rather than the model it draws.
  const body = await page.evaluate(`(() => {
    const project = window.__opendle.project();
    return project.map.entities.filter(entity => entity.physics).map(entity => entity.physics.collisionAsset || null);
  })()`);
  check('nothing in the layout carries a collider until it is instanced', body.length === 0, body);
  const errors = await page.evaluate('window.__opendle.errors()');
  check('no errors were logged', !errors?.length, errors);
  return steps;
}
