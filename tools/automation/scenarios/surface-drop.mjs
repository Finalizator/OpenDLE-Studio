// Do objects land on the model under the pointer, not on the floor beneath it?
// Two real 32-unit box models (the GLB spans -16..16): a 64-unit platform and a crate beside it.
import { readFileSync } from 'node:fs';

// The shared test box winds its triangles inward, so a raycast (which honours front faces, as
// it does for every imported model) would pass straight through it. Turn each triangle round.
const MODEL = (() => {
  const source = readFileSync(new URL('./collision-moves.mjs', import.meta.url), 'utf8').match(/'data:model[^,]+,([^']+)'/)[1];
  const glb = Buffer.from(source, 'base64');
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
  const entity = id => page.evaluate(`(() => { const e = window.__opendle.project().map.entities.find(i => i.id === ${JSON.stringify(id)});
    return e ? { x: e.x, y: e.y, elevation: e.elevation ?? 0 } : null; })()`);

  await page.evaluate('window.__opendle.newDocument()');
  const spot = await page.evaluate(`(() => {
    const project = window.__opendle.project();
    project.assets.push({ id: 'model_box', name: 'Box model', kind: 'model', format: 'glb',
      src: '${MODEL}', animations: [], modelBounds: { min: [-16,-16,-16], max: [16,16,16], size: [32,32,32] } });
    const player = project.map.entities.find(entity => entity.type === 'player');
    // The platform is centred on the floor, so its top is 32 above it.
    project.map.entities.push({ id: 'platform', name: 'Platform', type: 'decoration', x: player.x, y: player.y + 192,
      angle: 0, elevation: 0, modelAsset: 'model_box', modelScale: 2 });
    project.map.entities.push({ id: 'crate', name: 'Crate', type: 'decoration', x: player.x + 128, y: player.y + 192,
      angle: 0, elevation: 16, modelAsset: 'model_box', modelScale: 1 });
    window.__opendle.setProject(project);
    return { x: player.x, y: player.y + 192 };
  })()`);
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { timeout: 120000, interval: 200, label: 'the 3D view' });
  await page.evaluate(`window.__opendle.focus({ x: ${spot.x + 64}, y: ${spot.y}, z: 0 }, { distance: 420, angle: 0.9, pitch: -0.9 })`);
  await wait(900);

  // Carry the crate (pressed on its side, nothing selected, so no gizmo is in the way) onto the platform's top.
  const crate = await entity('crate');
  const from = await page.evaluate(`window.__opendle.worldToScreen(${crate.x}, ${crate.y}, 22)`);
  const onTop = await page.evaluate(`window.__opendle.worldToScreen(${spot.x}, ${spot.y}, 32)`);
  await page.drag(from, onTop, { steps: 16 });
  await wait(700);
  const carried = await entity('crate');
  const hit = await page.evaluate('document.querySelector("canvas#scene-3d")?.dataset.surfaceHit || ""');
  check('the carried crate moved over the platform',
    Math.abs(carried.x - spot.x) <= 24 && Math.abs(carried.y - spot.y) <= 24, { carried, spot, hit });
  // The crate's base (16 below its centre) stands on the platform's top: its centre is at 48.
  check('the carried crate stands on the platform, not the floor', Math.abs(carried.elevation - 48) <= 2, { carried, hit });

  // Drop the model from the asset browser onto the platform: the new object stands on top too.
  const before = await page.evaluate('window.__opendle.project().map.entities.length');
  const tile = await page.evaluate(`(() => { const tile = document.querySelector('#asset-list .asset-tile[data-asset-id="model_box"]');
    if (!tile) return null; tile.scrollIntoView({ block: 'center' }); const r = tile.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  check('the model has a tile in the asset browser', Boolean(tile), tile);
  // Off the crate now standing in the middle, on the platform's corner.
  const corner = await page.evaluate(`window.__opendle.worldToScreen(${spot.x - 20}, ${spot.y - 20}, 32)`);
  await page.drag(tile, corner, { steps: 20 });
  await wait(900);
  const added = await page.evaluate(`(() => { const list = window.__opendle.project().map.entities;
    const e = list[list.length - 1]; return { count: list.length, id: e.id, x: e.x, y: e.y, elevation: e.elevation ?? 0, scale: e.modelScale ?? 32, model: e.modelAsset }; })()`);
  check('the dropped model became a new object', added.count === before + 1 && added.model === 'model_box', { before, added });
  // Its base is 16 model units below its centre, whatever scale a new object is given.
  check('the dropped model stands on the platform', Math.abs(added.elevation - 16 * added.scale - 32) <= 2, added);
  check('no errors were logged', (await page.evaluate('window.__opendle.errors().length')) === 0,
    await page.evaluate('window.__opendle.errors()'));
  return steps;
}
