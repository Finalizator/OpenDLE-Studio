// Choosing Move must not be undone by a Tool box that still names Scale: every project change —
// an undo above all — re-applies the Tool box to the mode, and a stale "Scale object" took Move
// back, so the next drag on the arrows grew the asset instead of moving it.
import { readFileSync } from 'node:fs';

// The shared test box winds its triangles inward, so a raycast — which honours front faces, as it
// does for every imported model — passes straight through it. Turn each triangle round.
const MODEL = (() => {
  const source = readFileSync(new URL('./collision-moves.mjs', import.meta.url), 'utf8').match(/'(data:model[^']+)'/)[1];
  const glb = Buffer.from(source.replace('data:model/gltf-binary;base64,', ''), 'base64');
  const jsonLength = glb.readUInt32LE(12);
  const bin = 20 + jsonLength + 8;
  const json = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8'));
  const view = json.bufferViews[json.accessors[json.meshes[0].primitives[0].indices].bufferView];
  for (let index = 0; index < view.byteLength / 2; index += 3) {
    const at = bin + view.byteOffset + index * 2 + 2;
    const second = glb.readUInt16LE(at), third = glb.readUInt16LE(at + 2);
    glb.writeUInt16LE(third, at); glb.writeUInt16LE(second, at + 2);
  }
  return `data:model/gltf-binary;base64,${glb.toString('base64')}`;
})();

export async function run({ page }) {
  const steps = [];
  const check = (name, ok, detail) => {
    steps.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
    if (!ok) throw new Error(`${name}: ${JSON.stringify(detail)}\n${steps.map(step => `${step.ok ? 'ok  ' : 'FAIL'} ${step.name}`).join('\n')}`);
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const choose = (id, value) => page.evaluate(`(() => { const field = document.getElementById(${JSON.stringify(id)});
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('change', { bubbles: true }));
    return field.value; })()`);
  const mode = () => page.evaluate(`document.getElementById('scene-3d')?.dataset.transformMode || ''`);
  const tool = () => page.evaluate(`document.getElementById('tool').value`);
  const item = () => page.evaluate(`(() => { const e = window.__opendle.project().map.entities.find(i => i.id === 'crate');
    return { x: e.x, y: e.y, elevation: e.elevation || 0, modelScale: e.modelScale }; })()`);
  // A press on the model itself, off the gizmo's arms, selects it: the same click a mapper makes.
  const selectInView = async () => {
    const spot = await item();
    const at = await page.evaluate(`window.__opendle.worldToScreen(${spot.x} - 40, ${spot.y} - 40, 64)`);
    await page.move(at.x, at.y);
    await page.press(at.x, at.y);
    await page.release(at.x, at.y);
    await wait(500);
  };
  /**
   * Drags the X arrow of the gizmo as the view draws it, and answers what the drag did.
   * The gizmo's own screen position is waited for: it is written with a frame, and a rebuilt view
   * has not drawn one yet.
   */
  const dragArrow = async () => {
    const spot = await item();
    await page.evaluate(`window.__opendle.focus({ x: ${spot.x}, y: ${spot.y}, z: 64 }, { distance: 320, angle: 0.9 })`);
    await wait(700);
    if ((await page.evaluate('window.__opendle.selection()'))?.id !== 'crate') await selectInView();
    const gizmo = await page.waitFor(`(() => { const canvas = document.getElementById('scene-3d');
      const origin = canvas.dataset.gizmoOrigin || '';
      return origin && !origin.includes('NaN') && canvas.dataset.gizmoTips ? origin + '|' + canvas.dataset.gizmoTips : null; })()`,
    { timeout: 20000, interval: 200, label: 'the gizmo to be drawn' });
    const before = await item();
    const drag = await page.evaluate(`(() => {
      const canvas = document.getElementById('scene-3d'), rect = canvas.getBoundingClientRect();
      const [ox, oy] = ${JSON.stringify(gizmo)}.split('|')[0].split(',').map(Number);
      const tip = ${JSON.stringify(gizmo)}.split('|')[1].split(';').map(pair => pair.split(':'))
        .find(([axis]) => axis === 'x')[1].split(',').map(Number);
      const from = { x: rect.left + (ox + tip[0]) / 2, y: rect.top + (oy + tip[1]) / 2 };
      const dx = (tip[0] - ox) * .5, dy = (tip[1] - oy) * .5;
      return { from, to: { x: from.x + dx, y: from.y + dy } };
    })()`);
    await page.move(drag.from.x, drag.from.y);
    await page.press(drag.from.x, drag.from.y);
    const pressed = await page.evaluate(`document.getElementById('scene-3d').dataset.transform || ''`);
    await page.drag(drag.from, drag.to, { steps: 12 });
    await wait(700);
    return { pressed, before, after: await item(), drag };
  };

  await page.evaluate('window.__opendle.newDocument()');
  await page.evaluate(`(() => {
    const project = window.__opendle.project();
    project.assets.push({ id: 'model_box', name: 'Box model', kind: 'model', format: 'glb',
      src: '${MODEL}', animations: [], modelBounds: { min: [-16,-16,-16], max: [16,16,16], size: [32,32,32] } });
    const player = project.map.entities.find(entity => entity.type === 'player');
    project.map.entities.push({ id: 'crate', name: 'Crate', type: 'decoration', x: player.x + 128, y: player.y,
      angle: 0, elevation: 0, modelAsset: 'model_box', modelScale: 4 });
    window.__opendle.setProject(project);
  })()`);
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady && window.__opendle.state().view === "3d"',
    { timeout: 120000, interval: 200, label: 'the 3D view' });
  const start = await item();
  await page.evaluate(`window.__opendle.focus({ x: ${start.x}, y: ${start.y}, z: 64 }, { distance: 320, angle: 0.9 })`);
  await wait(700);
  await selectInView();
  check('the crate is selected in the 3D view', (await page.evaluate('window.__opendle.selection()'))?.id === 'crate',
    await page.evaluate('window.__opendle.selection()'));

  // Scale the object the way a mapper does, then switch back to Move.
  check('the Tool box offers the object transforms', (await choose('tool', 'transform:scale')) === 'transform:scale', null);
  await wait(1200);
  check('picking Scale object scales', (await mode()) === 'scale', await mode());
  await choose('transform-mode', 'move');
  await wait(1200);
  check('choosing Move moves', (await mode()) === 'move', { mode: await mode(), tool: await tool() });

  // A move with the arrows, which is also the edit the undo below takes back.
  const first = await dragArrow();
  check('the arrow starts a transform', /^transform:(x|y|z)$/.test(first.pressed), first);
  check('the drag moved the object', first.after.x !== first.before.x || first.after.y !== first.before.y, first);
  check('the drag did not rescale it', first.after.modelScale === first.before.modelScale, first);

  // Undo. Every project change re-applies the Tool box to the mode, and that is where a tool still
  // reading "Scale object" took Move back.
  await page.evaluate(`document.getElementById('undo').click()`);
  await wait(1200);
  check('an undo keeps Move', (await mode()) === 'move', { mode: await mode(), tool: await tool() });

  const second = await dragArrow();
  check('the next drag still moves', second.after.x !== second.before.x || second.after.y !== second.before.y, second);
  check('the next drag does not rescale it', second.after.modelScale === second.before.modelScale, second);
  return steps;
}
