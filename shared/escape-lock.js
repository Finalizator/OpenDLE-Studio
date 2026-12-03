/** Enter document fullscreen and keep Escape available to the game's menu. */
export async function fullscreenWithEscapeLock(element, keyboard, report, options) {
  await element.requestFullscreen(options);
  if (keyboard?.lock) {
    try { await keyboard.lock(['Escape']); }
    catch (error) { report(`Escape capture is unavailable: ${error.message}`); }
  }
}
