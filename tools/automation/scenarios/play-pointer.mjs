import { visibleWindows } from '../studio.mjs';

export async function run({ page, log }) {
  let checks = 0;
  const check = (name, condition, detail) => {
    checks++;
    if (!condition) throw new Error(`${name}: ${JSON.stringify(detail)}`);
  };
  if (!visibleWindows()) check('hidden playtest is muted', log().includes('audio muted: true'), log().slice(-300));
  const click = async selector => {
    const rect = await page.evaluate(`(() => {
      const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    await page.press(rect.x, rect.y);
    await page.release(rect.x, rect.y);
  };
  const state = () => page.evaluate(`({
    locked: document.pointerLockElement === document.getElementById('preview'),
    cursor: document.getElementById('hud-cursor').getAttribute('aria-pressed'),
    status: document.getElementById('mouse-status').textContent,
    open: document.getElementById('play-dialog').open, focus: document.hasFocus(),
    active: document.activeElement?.id, connected: document.getElementById('preview').isConnected,
    visibility: document.visibilityState, pointerLockEnabled: document.pointerLockEnabled
  })`);
  await page.send('Page.bringToFront');
  await page.evaluate('window.__opendle.newDocument()');
  await click('#play');
  await page.waitFor(`document.getElementById('play-dialog').open && !document.getElementById('play').disabled`,
    { timeout: 60000, label: 'playtest to start' });
  await click('#capture-mouse');
  await page.waitFor(`document.pointerLockElement === document.getElementById('preview')`,
    { timeout: 10000, label: 'playtest mouse capture' })
    .catch(async error => { throw new Error(`${error.message}: ${JSON.stringify(await state())}`); });
  await page.evaluate(`import('/shared/escape-lock.js').then(({ fullscreenWithEscapeLock }) =>
    fullscreenWithEscapeLock(document.getElementById('preview-stage'), navigator.keyboard, message => { throw new Error(message); }))`);
  await new Promise(resolve => setTimeout(resolve, 6000));
  await page.key('Escape');
  await new Promise(resolve => setTimeout(resolve, 300));
  const observe = async () => (await page.send('Runtime.evaluate', { expression: `({
    locked: document.pointerLockElement === document.getElementById('preview'),
    cursor: document.getElementById('hud-cursor').getAttribute('aria-pressed'),
    status: document.getElementById('mouse-status').textContent
  })`, returnByValue: true })).result.value;
  const paused = await observe();
  check('one Escape opens the pause menu and releases the cursor', !paused.locked && /menu/i.test(paused.status), paused);
  await new Promise(resolve => setTimeout(resolve, 6000));
  await page.key('Escape');
  await new Promise(resolve => setTimeout(resolve, 2000));
  const resumed = await observe();
  check('closing pause restores gameplay capture without an extra gesture', resumed.locked && resumed.cursor === 'false', resumed);
  await page.evaluate('document.getElementById("pause-game").click()');
  await page.waitFor(`document.getElementById('hud-cursor').getAttribute('aria-pressed') === 'true' &&
    document.pointerLockElement !== document.getElementById('preview')`,
  { timeout: 5000, label: 'cursor when the pause button opens a menu' });
  check('opening the menu by button also releases the cursor', !(await state()).locked, await state());
  await page.key('Escape');
  await page.waitFor(`document.pointerLockElement === document.getElementById('preview')`,
    { timeout: 7000, label: 'capture after the button-opened menu' });
  await page.evaluate('document.exitPointerLock()');
  await page.waitFor(`document.pointerLockElement !== document.getElementById('preview')`,
    { timeout: 5000, label: 'a non-Escape unlock' });
  await page.key('KeyW');
  check('a non-Escape unlock does not open the pause menu', (await state()).cursor === 'false', await state());
  await page.evaluate('document.getElementById("stop").click()');
  return { checks };
}
