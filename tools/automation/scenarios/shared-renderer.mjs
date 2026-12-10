export async function run({ page }) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const webgl = process.argv.includes('--webgl');
  if (webgl) await page.evaluate(`Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true })`);
  await page.evaluate(`(async () => {
    const token = (await fetch('/api/session').then(response => response.json())).token;
    const headers = { Authorization: 'Bearer ' + token };
    const response = await fetch('/api/project', { headers });
    if (!response.ok) throw new Error('Cannot read active project: ' + response.status);
    const project = (await response.json()).project;
    const { payloadByFile } = await import('/shared/model-payload.js');
    const { dataURI } = await import('/shared/gltf.js');
    for (const asset of project.assets || []) {
      if (payloadByFile(asset) || typeof asset.src === 'string' || !asset.file) continue;
      const answer = await fetch('/api/project/asset?file=' + encodeURIComponent(asset.file), { headers });
      if (!answer.ok) throw new Error('Cannot read ' + asset.name + ': ' + answer.status);
      asset.src = dataURI(new Uint8Array(await answer.arrayBuffer()),
        asset.srcMime || answer.headers.get('content-type') || 'application/octet-stream');
    }
    window.__opendle.setProject(project);
  })()`);
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { timeout: 300000, interval: 500, label: 'active project 3D view' });
  await wait(3000);
  const before = await page.evaluate(`({
    backend: document.getElementById('scene-3d').dataset.rendererBackend,
    objects: window.__opendle.sceneStats().objects,
    frames: Number(document.getElementById('scene-3d').dataset.frameRan || 0)
  })`);
  if (before.backend !== (webgl ? 'webgl2' : 'webgpu')) throw new Error('Unexpected renderer: ' + JSON.stringify(before));
  if (process.argv.includes('--pending-model')) {
    const pending = await page.evaluate(`(async () => {
      const current = window.__opendle.project();
      const original = current.map.entities.find(entity => entity.modelAsset);
      const asset = current.assets.find(item => item.id === original.modelAsset);
      const { fetchPayload, holdModelPayload } = await import('/shared/model-payload.js');
      const bytes = await fetchPayload(asset);
      const copy = { ...asset, id: 'automation_shared_pending_model' };
      holdModelPayload(copy, bytes);
      const entity = { ...original, id: 'automation_shared_pending_entity', modelAsset: copy.id, x: original.x + 64 };
      window.__opendle.setProject({ ...current, assets: [...current.assets, copy],
        map: { ...current.map, entities: [...current.map.entities, entity] } });
      const loading = window.__opendle.state().modelsLoading;
      document.getElementById('play').click();
      return loading;
    })()`);
    if (!pending) throw new Error('Model decode finished before the concurrent Play test began');
  } else {
    await page.evaluate('document.getElementById("play").click()');
  }
  await page.waitFor('window.__opendle.play.info().playing', { timeout: 300000, interval: 500, label: 'active project Play' });
  await wait(3000);
  const sharing = await page.evaluate('window.__opendle.play.info().sharing');
  const correctSharing = webgl
    ? !sharing.renderer && sharing.models === 0 && sharing.images === 0 && sharing.surfaces === 0
    : sharing.renderer && sharing.modelTotal > 0 && sharing.models === sharing.modelTotal
      && sharing.images > 0 && sharing.surfaces > 0;
  if (!correctSharing) {
    throw new Error('Play did not borrow the editor resources: ' + JSON.stringify(sharing));
  }
  const play = await page.evaluate(`({
    backend: document.getElementById('preview').dataset.rendererBackend,
    triangles: document.getElementById('preview').dataset.triangles,
    open: document.getElementById('play-dialog').open
  })`);
  if (!play.open || play.backend !== before.backend) throw new Error('Play did not render: ' + JSON.stringify(play));
  if (process.argv.includes('--lifecycle')) {
    const changed = await page.evaluate(`(() => {
      const current = window.__opendle.project();
      const index = current.map.sectors.findIndex(sector => sector.ceilingHeight - sector.floorHeight > 8);
      if (index < 0) return false;
      const sectors = current.map.sectors.slice();
      sectors[index] = { ...sectors[index], floorHeight: sectors[index].floorHeight + 1 };
      window.__opendle.setProject({ ...current, map: { ...current.map, sectors } });
      return true;
    })()`);
    if (!changed) throw new Error('Active level has no sector suitable for an edit');
    const during = await page.evaluate('window.__opendle.play.info().sharing');
    if (during.surfaces !== sharing.surfaces) throw new Error('Editor mutated shared world buffers during Play');
  }
  await page.evaluate('document.getElementById("stop").click()');
  await wait(3000);
  const after = await page.evaluate(`({
    playing: window.__opendle.play.info().playing,
    objects: window.__opendle.sceneStats()?.objects,
    frames: Number(document.getElementById('scene-3d').dataset.frameRan || 0),
    errors: window.__opendle.errors(), worldParts: document.getElementById('scene-3d').dataset.worldParts
  })`);
  const intact = process.argv.includes('--lifecycle') || process.argv.includes('--pending-model')
    ? after.objects > 0 : after.objects === before.objects;
  if (after.playing || !intact || after.frames <= before.frames || after.errors.length) {
    throw new Error('Editor did not survive Play: ' + JSON.stringify({ before, after }));
  }
  if (process.argv.includes('--lifecycle')) {
    if (!(Number(after.worldParts?.split('/')[0]) > 0)) throw new Error('Deferred sector edit was not applied: ' + JSON.stringify(after));
    await page.evaluate('document.getElementById("play").click()');
    await page.waitFor('window.__opendle.state().sceneSuspended && !window.__opendle.play.info().playing',
      { timeout: 120000, interval: 50, label: 'shared renderer during Play startup' });
    await page.evaluate(`(() => {
      document.getElementById('stop').click();
      document.getElementById('play').click();
    })()`);
    await page.waitFor('window.__opendle.play.info().playing',
      { timeout: 300000, interval: 500, label: 'Play after cancellation' });
    const restarted = await page.evaluate('window.__opendle.play.info().sharing');
    if (!restarted.renderer || restarted.models !== restarted.modelTotal) {
      throw new Error('Restart did not wait for the cancelled renderer: ' + JSON.stringify(restarted));
    }
    await page.evaluate('window.__opendle.view("2d")');
    await wait(3000);
    const remaining = await page.evaluate(`({
      playing: window.__opendle.play.info().playing,
      triangles: Number(document.getElementById('preview').dataset.triangles || 0),
      errors: window.__opendle.errors()
    })`);
    if (!remaining.playing || !remaining.triangles || remaining.errors.length) {
      throw new Error('Play did not survive closing the editor: ' + JSON.stringify(remaining));
    }
    await page.evaluate('document.getElementById("stop").click()');
  }
  await wait(10000);
  return { before, sharing, play, after };
}
