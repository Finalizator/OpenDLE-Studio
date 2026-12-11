// Exporting a playable app saves the archive through the browser's download manager.
//
// The page used to `fetch().blob()` the whole ZIP, so a game of a gigabyte sat in the renderer
// before it was saved. Now the service prepares the build and the page follows a one-time URL;
// this clicks the real export menu and proves the file lands on disk as a valid archive.

import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import yauzl from 'yauzl';

const wait = ms => new Promise(done => setTimeout(done, ms));

function entryNames(file) {
  return new Promise((resolveNames, reject) => {
    yauzl.open(file, { lazyEntries: true }, (error, zip) => {
      if (error) { reject(error); return; }
      const names = [];
      zip.on('entry', entry => { names.push(entry.fileName); zip.readEntry(); });
      zip.on('end', () => resolveNames(names));
      zip.on('error', reject);
      zip.readEntry();
    });
  });
}

export async function run({ page }) {
  const steps = [];
  const check = (name, ok, detail) => {
    steps.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
    if (!ok) {
      const trail = steps.map(step => `${step.ok ? 'ok  ' : 'FAIL'} ${step.name}${step.detail === undefined ? '' : ` ${JSON.stringify(step.detail)}`}`);
      throw new Error(`${name}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}\n${trail.join('\n')}`);
    }
  };
  const directory = mkdtempSync(join(tmpdir(), 'opendle-export-download-'));
  try {
    await page.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: directory });
    await page.evaluate(`document.getElementById('export-build').click()`);
    await wait(250);
    const clicked = await page.evaluate(`(() => {
      const item = [...document.querySelectorAll('.context-menu .context-menu-item')].find(node => node.textContent.includes('Small build'));
      if (!item) return false;
      item.click();
      return true;
    })()`);
    check('the export menu offers the small build', clicked);

    let saved = null;
    for (let attempt = 0; attempt < 240 && !saved; attempt++) {
      await wait(250);
      const done = readdirSync(directory).filter(name => name.endsWith('.zip'));
      if (done.length) saved = join(directory, done[0]);
    }
    const status = await page.evaluate(`document.getElementById('status')?.textContent || ''`);
    check('the archive is saved by the download manager', saved, { files: readdirSync(directory), status });
    // The download manager renames the file when it finishes, so it is complete once it is named .zip.
    const names = await entryNames(saved);
    check('the saved archive is a readable game build', names.some(name => name.endsWith('/build.json'))
      && names.some(name => name.endsWith('/data/project.json')), { entries: names.length, bytes: statSync(saved).size });
    check('the status names what is being saved', /Saving .+\.zip/.test(status), status);
    const errors = await page.evaluate('window.__opendle.errors()');
    check('the export raised no page errors', !errors?.length, errors);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  return { steps };
}
