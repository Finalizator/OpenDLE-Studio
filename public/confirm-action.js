/**
 * A yes/no question, asked without putting a window on somebody's screen.
 *
 * Chromium draws `confirm()` as a native modal owned by the browser process, so it appears even
 * when the page lives in a hidden automation window — a run that asked "Open this project?" put a
 * Yes/No box on the desktop of whoever was working on the machine. The harness can answer a dialog
 * over CDP, but only after it is already on screen, and only while it is attached.
 *
 * Under `?automation=1` the question is answered here instead and recorded, so a scenario can still
 * see what was asked. Every other page keeps the ordinary prompt. The default answer follows the
 * same rule the harness used when it answered dialogs: a question about throwing work away is
 * answered "no", everything else "yes".
 */
const questions = [];

/** True when this page was opened by an automation run. */
export function automationPage(search = globalThis.location?.search) {
  return new URLSearchParams(String(search ?? '')).get('automation') === '1';
}

export function askConfirm(message, { automationAccept } = {}) {
  const text = String(message ?? '');
  if (automationPage()) {
    const accept = typeof automationAccept === 'boolean'
      ? automationAccept : !/discard|restore|overwrite|replace|unsaved/i.test(text);
    questions.push({ message: text, accept });
    if (questions.length > 100) questions.shift();
    return accept;
  }
  return globalThis.confirm(text);
}

/** What automation answered instead of showing, in order. */
export function answeredQuestions() {
  return questions.map(question => ({ ...question }));
}
