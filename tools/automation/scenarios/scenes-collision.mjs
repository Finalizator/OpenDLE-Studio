// Godot's Mesh > Create Collision Shape, both places this editor offers it: the node editor's
// inspector builds a CollisionShape3D child, and the layout turns a bare model into the node scene
// that carries one. The shape must stay invisible until it is switched on, and the object that is
// walked into must be the one that is drawn.
import { bundleModel } from '../../../shared/gltf.js';
import { createProject, validateProject } from '../../../shared/project.js';
import { modelFixture } from '../../../test/fixtures/model.js';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function run({ page }) {
  const steps = [];
  const check = (name, ok, detail) => {
    steps.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
    if (!ok) {
      const trail = steps.map(step => `${step.ok ? 'ok  ' : 'FAIL'} ${step.name}${step.detail === undefined ? '' : ` ${JSON.stringify(step.detail)}`}`);
      throw new Error(`${name}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}\n${trail.join('\n')}`);
    }
  };
  const scenes = () => page.evaluate('window.__opendle.project().scenes || []');
  const entities = () => page.evaluate('window.__opendle.project().map.entities');

  /* ---------------------------------------------------------- node editor */

  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate('document.getElementById("new-scene-object").click()');
  await page.waitFor('!document.getElementById("scene-panel").hidden', { label: 'scene editor' });
  await page.evaluate('document.getElementById("scene-view-add").click()');
  await page.waitFor('Boolean(document.querySelector(".scene-node-choice[data-node-kind=box]"))', { label: 'node catalog' });
  await page.evaluate('document.querySelector(".scene-node-choice[data-node-kind=box]").click()');
  await page.waitFor('Boolean(document.getElementById("scene-property-position-x"))', { label: 'box selected' });

  const button = await page.evaluate('window.__opendle.ui.find("Generate collision mesh")');
  check('a mesh node offers Generate collision mesh', Boolean(button), button);
  await page.evaluate(`window.__opendle.ui.click(${JSON.stringify(button)})`);
  await wait(200);

  const [firstScene] = await scenes();
  const shape = firstScene?.entities.find(entity => entity.collision);
  const box = firstScene?.entities.find(entity => entity.mesh);
  check('the generated shape is a child node of the mesh', shape && box && shape.parentId === box.id, firstScene);
  check('the shape carries the mode, the body and the size it measured',
    shape?.collision.mode === 'box' && shape?.collision.body === 'fixed' && shape?.collision.width >= 32, shape?.collision);
  check('nothing is drawn before it is switched on', shape?.collision.show === false, shape?.collision);
  const treeLabel = await page.evaluate(`(() => Array.from(document.querySelectorAll('#scene-tree .node-row .node-name'),
    node => node.textContent).join('|'))()`);
  check('the tree shows the CollisionShape3D under its parent', treeLabel.includes('CollisionShape3D'), treeLabel);
  const inspector = await page.evaluate(`(() => Array.from(document.querySelectorAll('#scene-inspector .property-category-name, #scene-panel .property-category-name'),
    node => node.textContent).join('|'))()`);
  check('the inspector opens a Collision category for the shape', inspector.includes('Collision'), inspector);

  const showBox = await page.evaluate('window.__opendle.ui.find("Show collision mesh", { selector: "input[type=checkbox]" })');
  check('the Collision category has a Show collision mesh switch', Boolean(showBox), showBox);
  await page.evaluate(`window.__opendle.ui.check(${JSON.stringify(showBox)}, true)`);
  await wait(200);
  const shown = (await scenes())[0].entities.find(entity => entity.collision);
  check('Show collision mesh is stored on the shape', shown.collision.show === true, shown.collision);

  // The 3D view draws the generated hull, and nothing throws while it does.
  await page.evaluate('document.querySelector(\'[data-scene-view="3d"]\').click()');
  await wait(800);
  const errors = await page.evaluate('window.__opendle.errors()');
  check('drawing the shape in 3D raises no errors', !errors.length, errors);
  await page.evaluate('document.querySelector(\'[data-scene-view="2d"]\').click()');

  // Undoing the generation leaves nothing behind: the selection falls back to the scene instead
  // of pointing at a node that no longer exists. The switch was an edit of its own, so the shape
  // goes on the second step.
  for (let step = 0; step < 2; step++) { await page.evaluate('document.getElementById("undo").click()'); await wait(200); }
  const undone = await scenes();
  check('undo removes the generated shape', !undone[0]?.entities.some(entity => entity.collision), undone[0]?.entities.map(entity => entity.name));
  const staleRows = await page.evaluate("document.querySelectorAll('#scene-tree .node-row:not(.node-row-root)[aria-selected=true]').length");
  check('the tree falls back to the scene after its node is undone', staleRows === 0, staleRows);
  for (let step = 0; step < 2; step++) { await page.evaluate('document.getElementById("redo").click()'); await wait(200); }

  /* --------------------------------------------------------------- layout */

  const file = new File([JSON.stringify(modelFixture().gltf)], 'crate.gltf');
  const { asset } = await bundleModel(file, [file], 'model_crate');
  const project = createProject();
  project.assets = [asset];
  const model = project.map.entities.find(entity => entity.id === 'pickup');
  Object.assign(model, { modelAsset: asset.id, modelScale: 32, x: 0, y: 0, elevation: 0 });
  validateProject(project);
  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate(`window.__opendle.setProject(${JSON.stringify(project)})`);
  await page.evaluate('window.__opendle.view("3d")');
  for (let attempt = 0; attempt < 80; attempt++) {
    const state = await page.evaluate('window.__opendle.state()');
    if (state.sceneReady && state.view === '3d') break;
    await wait(100);
  }
  await page.evaluate(`window.__opendle.focus(${JSON.stringify({ x: 0, y: 0, z: 24 })}, { distance: 400 })`);
  await wait(250);
  const point = await page.evaluate('window.__opendle.worldToScreen(0, 0, 24)');
  check('the model is on screen', point?.visible, point);
  await page.press(point.x, point.y);
  await page.release(point.x, point.y);
  await wait(250);
  const selected = await page.evaluate('window.__opendle.selection()');
  check('the model object is selected', selected?.kind === 'entity' && selected.id === model.id, selected);

  const layoutButton = await page.evaluate('window.__opendle.ui.find("Generate collision mesh")');
  check('a model object offers Generate collision mesh in the layout', Boolean(layoutButton), layoutButton);
  await page.evaluate(`window.__opendle.ui.click(${JSON.stringify(layoutButton)})`);
  await wait(400);

  const after = await entities();
  const placedModel = after.find(entity => entity.modelAsset === asset.id);
  const placedShape = after.find(entity => entity.collision);
  check('the bare model became a node scene holding the model and its shape', Boolean(placedModel && placedShape), after.map(entity => entity.name));
  check('the shape is a child of the model and keeps its position',
    placedShape.parentId === placedModel.id && placedModel.x === 0 && placedModel.y === 0, { model: placedModel, shape: placedShape });
  const createdScenes = await scenes();
  check('one scene now holds the model and the generated shape',
    createdScenes.length === 1 && createdScenes[0].entities.filter(entity => entity.collision).length === 1, createdScenes.map(scene => scene.name));
  const replaced = await page.evaluate('window.__opendle.selection()');
  check('the scene instance takes the model\'s place as the selection', replaced?.kind === 'entity' && replaced.id === placedModel.id, replaced);
  // The object is a scene instance now, so the layout inspector edits the whole assembly and the
  // shape is inspected in the scene editor — which is the point of putting it in a node scene.
  const layoutHeading = await page.evaluate(`(() => ({
    heading: document.querySelector('#inspector h2')?.textContent || '',
    kind: document.getElementById('selection-kind')?.textContent || '',
  }))()`);
  check('the layout selection is the placed scene instance', layoutHeading.heading === createdScenes[0].name
    && layoutHeading.kind === 'Scene instance', layoutHeading);
  const layoutErrors = await page.evaluate('window.__opendle.errors()');
  check('the replacement raises no errors', !layoutErrors.length, layoutErrors);

  return { steps };
}
