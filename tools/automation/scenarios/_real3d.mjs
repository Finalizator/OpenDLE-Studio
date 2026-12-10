// Opens the real campaign in the 3D view, which is the case the memory peak was reported in.
import { readFileSync } from 'node:fs';

export async function run({ page }) {
  const file = process.argv.find(argument => argument.startsWith('--project='))?.slice('--project='.length)
    || 'data/projects/my-first-opendle-world-42/project.json';
  const stored = JSON.parse(readFileSync(file, 'utf8'));
  const project = stored.project || stored;
  // Sounds are the one payload a document must embed. A silent 44-byte WAV satisfies the check and
  // is never played here — this run is about the 3D view's memory, not about audio.
  const silent = 'data:audio/wav;base64,' + Buffer.from([
    0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20,
    16, 0, 0, 0, 1, 0, 1, 0, 0x44, 0xac, 0, 0, 0x88, 0x58, 1, 0, 2, 0, 16, 0,
    0x64, 0x61, 0x74, 0x61, 0, 0, 0, 0,
  ]).toString('base64');
  for (const asset of project.assets || []) {
    if (asset.kind !== 'sound' && asset.kind !== 'music') continue;
    delete asset.file;
    asset.src = silent;
  }
  const tweaks = process.argv.find(argument => argument.startsWith('--tweaks='));
  if (tweaks) {
    await page.evaluate(`localStorage.setItem('opendle-engine-tweaks', ${JSON.stringify(tweaks.slice('--tweaks='.length))})`);
  }
  await page.evaluate('globalThis.__memInstrument = true');
  if (process.argv.includes('--no-vmesh')) await page.evaluate('globalThis.__noVmesh = true');
  await page.evaluate(`window.__opendle.setProject(${JSON.stringify(project)})`);
  const title = await page.evaluate('window.__opendle.project().title');
  const started = Date.now();
  const gcTimer = process.argv.includes('--gc')
    ? setInterval(() => { void page.send('HeapProfiler.collectGarbage', {}).catch(() => {}); }, 1000) : null;
  await page.evaluate('window.__opendle.view("3d")');
  await page.waitFor('window.__opendle.state().sceneReady', { timeout: 300000, interval: 500, label: 'the 3D view' });
  const ready = Date.now();
  if (gcTimer) clearInterval(gcTimer);
  await new Promise(resolve => setTimeout(resolve, 30000));
  const stats = await page.evaluate(`(() => { const stats = window.__opendle.sceneStats();
    return { objects: stats.objects, triangles: stats.triangles, media: stats.mediaError, errors: window.__opendle.errors().length,
      builds: (globalThis.__builds || []).length, buildLog: (globalThis.__builds || []).map(entry => entry.join("/")).join(" ") }; })()`);
  return { title, loadSeconds: Math.round((ready - started) / 100) / 10, stats };
}
