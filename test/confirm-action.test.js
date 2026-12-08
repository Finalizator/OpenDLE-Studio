import test from 'node:test';
import assert from 'node:assert/strict';
import { askConfirm, automationPage, answeredQuestions } from '../public/confirm-action.js';

test('an automation page answers instead of showing a dialog', async () => {
  // Chromium draws confirm() as a native window owned by the browser process, so it appeared on the
  // desktop of whoever was using the machine even though the page itself was hidden. The question is
  // asked in the page now, and an automation page answers it without drawing anything at all.
  const asked = [];
  const restore = globalThis.confirm;
  globalThis.confirm = message => { asked.push(message); return true; };
  try {
    globalThis.location = { search: '?automation=1' };
    assert.equal(automationPage(), true);
    assert.equal(await askConfirm('Open this project? You can undo this change.'), true);
    assert.equal(await askConfirm('Discard unsaved edits and load the server project?'), false,
      'throwing work away is still answered no');
    assert.equal(asked.length, 0, 'and nothing reached the browser at all');
    const questions = answeredQuestions();
    assert.equal(questions.length, 2);
    assert.deepEqual(questions.map(question => question.accept), [true, false]);

    // An ordinary page asks in the page: the dialog is a document element, not a browser window.
    globalThis.location = { search: '' };
    assert.equal(automationPage(), false);
    assert.equal(await askConfirm('Open this project?'), false,
      'with no document to draw in (a test process) the answer is no rather than a native modal');
    assert.deepEqual(asked, [], 'and no native confirm is ever called');
    assert.equal(await askConfirm('Delete the barrel?', { automationAccept: false }), false);
  } finally {
    globalThis.confirm = restore;
    delete globalThis.location;
  }
});

test('no page module asks with the native confirm(), which would draw a window', async () => {
  // One leftover `confirm()` puts a native Yes/No box on somebody's desktop during a hidden run, and
  // nothing in the page can take it back. The scan is the cheapest way to keep it from coming back.
  const { readFileSync, readdirSync } = await import('node:fs');
  const directory = new URL('../public/', import.meta.url);
  const offenders = [];
  for (const name of readdirSync(directory).filter(file => file.endsWith('.js'))) {
    const source = readFileSync(new URL(name, directory), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    if (/(^|[^.\w])confirm\s*\(/.test(source)) offenders.push(name);
  }
  assert.deepEqual(offenders, [], 'use askConfirm from public/confirm-action.js instead');
});
