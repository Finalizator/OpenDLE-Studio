/**
 * CapsLock as the engine needs it: a latch, not a held key.
 *
 * The runtime runs while `CapsLock` is in the held set, and the light is a *toggle* — the browser
 * does not keep the key "down". Reading the modifier state from the CapsLock key's own event is not
 * reliable: some browsers report the state the toggle is about to leave, so pressing it off still
 * reads "on" and the player can never walk again. The press itself is therefore the toggle, and any
 * other key event — where the modifier state is stable — corrects a latch that drifted (a press
 * delivered while the window was unfocused, say).
 *
 * `event` is anything with `type`, `code` and optionally `getModifierState`.
 */
export function capsLockState(previous, event) {
  if (typeof previous !== 'boolean') throw new TypeError('CapsLock state must be true or false');
  const code = String(event?.code ?? '');
  const reading = typeof event?.getModifierState === 'function' ? event.getModifierState('CapsLock') : null;
  // A repeat arrives while the key is held down; the OS has already toggled once.
  if (code === 'CapsLock') return event?.type === 'keydown' && !event.repeat ? !previous : previous;
  return typeof reading === 'boolean' ? reading : previous;
}
