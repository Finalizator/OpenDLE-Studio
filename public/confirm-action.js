/**
 * A yes/no question, asked inside the page.
 *
 * Chromium draws `confirm()` as a native modal owned by the browser process. That put a Yes/No box
 * on the desktop during a hidden automation run, it stays on screen until somebody clicks it, and in
 * the desktop window it can end up behind the editor — a menu that asks a question the person
 * cannot see reads as a menu that does nothing. The question is drawn in the page instead: the same
 * document, the same window, and the answer comes back as a promise.
 *
 * Under `?automation=1` the question is answered without drawing anything and recorded, so a
 * scenario can still see what was asked. The default answer follows the same rule the harness used
 * when it answered dialogs: a question about throwing work away is answered "no", everything else
 * "yes".
 */
const questions = [];

/** True when this page was opened by an automation run. */
export function automationPage(search = globalThis.location?.search) {
  return new URLSearchParams(String(search ?? '')).get('automation') === '1';
}

/**
 * Asks a yes/no question and resolves with the answer.
 *
 * `danger` marks the action that loses something: the confirm button is styled as the destructive
 * choice, so "Continue" is never the button a person clicks by reflex.
 */
export function askConfirm(message, { automationAccept, confirmLabel = 'Continue', cancelLabel = 'Cancel', danger = false } = {}) {
  const text = String(message ?? '');
  if (automationPage()) {
    const accept = typeof automationAccept === 'boolean'
      ? automationAccept : !/discard|restore|overwrite|replace|unsaved/i.test(text);
    questions.push({ message: text, accept });
    if (questions.length > 100) questions.shift();
    return Promise.resolve(accept);
  }
  if (typeof document === 'undefined' || !document.body) return Promise.resolve(false);
  return askInPage(text, { confirmLabel, cancelLabel, danger });
}

function askInPage(text, { confirmLabel, cancelLabel, danger }) {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'confirm-dialog';
    dialog.setAttribute('aria-label', confirmLabel);
    const body = document.createElement('p');
    body.textContent = text;
    const row = document.createElement('div');
    row.className = 'button-row';
    const cancel = document.createElement('button');
    cancel.textContent = cancelLabel;
    cancel.value = 'cancel';
    const accept = document.createElement('button');
    accept.textContent = confirmLabel;
    accept.value = 'ok';
    accept.className = danger ? 'primary danger' : 'primary';
    row.append(cancel, accept);
    dialog.append(body, row);
    // The answer is read from `close`, which fires for a button, Escape, and a programmatic close
    // alike: a dialog closed by the browser must not leave the caller waiting for ever.
    dialog.addEventListener('close', () => {
      const answer = dialog.returnValue === 'ok';
      dialog.remove();
      resolve(answer);
    });
    row.addEventListener('click', event => {
      const choice = event.target.closest('button');
      if (!choice) return;
      dialog.close(choice.value);
    });
    dialog.addEventListener('cancel', event => { event.preventDefault(); dialog.close('cancel'); });
    document.body.append(dialog);
    accept.focus();
    dialog.showModal();
  });
}

/** What automation answered instead of showing, in order. */
export function answeredQuestions() {
  return questions.map(question => ({ ...question }));
}
