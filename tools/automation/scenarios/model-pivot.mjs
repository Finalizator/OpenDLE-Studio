// A model with geometry offset from its glTF root should get its move gizmo at the visible bounds.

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

  const gltf = structuredClone(modelFixture().gltf);
  gltf.nodes[0].translation = [4, 0, 0];
  const file = new File([JSON.stringify(gltf)], 'offset-model.gltf');
  const { asset } = await bundleModel(file, [file], 'offset_model');
  const project = createProject();
  project.assets = [asset];
  const entity = project.map.entities.find(item => item.id === 'pickup');
  Object.assign(entity, { modelAsset: asset.id, modelScale: 32, x: 0, y: 0, elevation: 0 });
  validateProject(project);

  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate(`window.__opendle.setProject(${JSON.stringify(project)})`);
  await page.evaluate('window.__opendle.view("3d")');
  for (let attempt = 0; attempt < 80; attempt++) {
    const state = await page.evaluate('window.__opendle.state()');
    if (state.sceneReady && state.view === '3d') break;
    await wait(100);
  }
  const diagnostics = await page.evaluate(`(() => ({
    state: window.__opendle.state(),
    status: document.getElementById('status')?.textContent,
    backend: document.getElementById('scene-3d')?.dataset.rendererBackend,
    fallback: document.getElementById('scene-3d')?.dataset.rendererFallback,
  }))()`);
  check('the model is loaded in the 3D editor', diagnostics.state.sceneReady && diagnostics.state.view === '3d', diagnostics);

  const target = { x: 128, y: 0, z: 24 };
  await page.evaluate(`window.__opendle.focus(${JSON.stringify(target)}, { distance: 500 })`);
  await wait(250);
  const point = await page.evaluate(`window.__opendle.worldToScreen(${target.x}, ${target.y}, ${target.z})`);
  check('the offset model center is on screen', point.visible, point);
  await page.press(point.x, point.y);
  await page.release(point.x, point.y);
  await wait(250);

  const result = await page.evaluate(`(() => {
    const canvas = document.getElementById('scene-3d'), rect = canvas.getBoundingClientRect();
    const [x, y] = canvas.dataset.gizmoOrigin.split(',').map(Number);
    const expected = window.__opendle.worldToScreen(${target.x}, ${target.y}, ${target.z});
    return { selection: window.__opendle.selection(), distance: Math.hypot(rect.left + x - expected.x, rect.top + y - expected.y) };
  })()`);
  check('the move gizmo stays on the offset model, not its distant root origin',
    result.selection?.kind === 'entity' && result.selection.id === entity.id && result.distance < 3, result);

  await page.evaluate(`(() => {
    const tool = document.getElementById('tool');
    tool.value = 'transform:scale';
    tool.dispatchEvent(new Event('change', { bubbles: true }));
    const mode = document.getElementById('transform-mode');
    mode.value = 'scale';
    mode.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  for (let attempt = 0; attempt < 40; attempt++) {
    if (await page.evaluate(`document.getElementById('scene-3d').dataset.transformMode`) === 'scale') break;
    await wait(50);
  }
  const scalePivot = await page.evaluate(`(() => {
    const canvas = document.getElementById('scene-3d'), rect = canvas.getBoundingClientRect();
    const [x, y] = canvas.dataset.gizmoOrigin.split(',').map(Number);
    const expected = window.__opendle.worldToScreen(128, 0, 0);
    return { mode: canvas.dataset.transformMode,
      distance: Math.hypot(rect.left + x - expected.x, rect.top + y - expected.y) };
  })()`);
  check('the scale gizmo anchors at the visible model base', scalePivot.mode === 'scale' && scalePivot.distance < 3, scalePivot);

  await page.evaluate(`(() => {
    const label = [...document.querySelectorAll('#inspector label')].find(item => item.textContent.startsWith('Model scale'));
    const input = label?.querySelector('input');
    if (!input) throw new Error('Model scale inspector field is missing');
    input.value = '64';
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  for (let attempt = 0; attempt < 20; attempt++) {
    const scale = await page.evaluate(`window.__opendle.project().map.entities.find(item => item.id === ${JSON.stringify(entity.id)})?.modelScale`);
    if (scale === 64) break;
    await wait(50);
  }
  const scaled = await page.evaluate(`(() => {
    const entity = window.__opendle.project().map.entities.find(item => item.id === ${JSON.stringify(entity.id)});
    const canvas = document.getElementById('scene-3d'), rect = canvas.getBoundingClientRect();
    const [x, y] = canvas.dataset.gizmoOrigin.split(',').map(Number);
    const expected = window.__opendle.worldToScreen(128, 0, 0);
    return { modelScale: entity.modelScale, x: entity.x,
      distance: Math.hypot(rect.left + x - expected.x, rect.top + y - expected.y) };
  })()`);
  check('numeric scaling keeps the visible base fixed', scaled.modelScale === 64 && scaled.x === -128 && scaled.distance < 3, scaled);
  return steps;
}
