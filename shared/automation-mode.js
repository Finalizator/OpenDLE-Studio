/**
 * Whether a page was opened by an automation run.
 *
 * The desktop shells add `automation=1` when they are started with `--automation-port`, and an
 * automation window is never shown. Nothing on that page may ask the compositor to map it, and a
 * fullscreen request is exactly that: on a Wayland desktop a fullscreen window — or one created
 * fullscreen — can be put on the screen of whoever is using the machine, which is how an
 * automation pass ended up showing engine windows on somebody's desktop.
 */
export function isAutomationSearch(search) {
  if (search === undefined || search === null) return false;
  return new URLSearchParams(String(search)).get('automation') === '1';
}
