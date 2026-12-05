// The Agent window, driven the way a person uses it: open it from the Menu, send a message, undo
// the turn, stop a turn, and close it again.
//
// No provider key is required. The stub sits at the network edge, so the window's own code — the
// transcript, the change bar, undo, stop, and the destroy-on-close promise — is what is tested;
// the server's tool loop is covered by `test/agent.test.js`.

const wait = ms => new Promise(done => setTimeout(done, ms));

export async function run({ page }) {
  const steps = [];
  const check = (name, ok, detail) => {
    steps.push({ name, ok, ...(detail === undefined ? {} : { detail }) });
    if (!ok) {
      const trail = steps.map(step => `${step.ok ? 'ok  ' : 'FAIL'} ${step.name}${step.detail === undefined ? '' : ` ${JSON.stringify(step.detail)}`}`);
      throw new Error(`${name}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}\n${trail.join('\n')}`);
    }
  };
  const text = selector => page.evaluate(`(() => { const element = document.querySelector(${JSON.stringify(selector)});
    return element ? element.textContent : null; })()`);

  /** Opens the window from the Menu, exactly as the menu entry does. */
  const openFromMenu = async () => {
    await page.evaluate(`(() => { document.getElementById('menu-toggle').click();
      document.getElementById('menu-agent').click(); })()`);
    await page.waitFor('Boolean(document.querySelector(".agent-window"))', { timeout: 20000, label: 'the Agent window' });
  };
  const send = message => page.evaluate(`(() => {
    const panel = document.querySelector('.agent-window');
    panel.querySelector('.agent-input').value = ${JSON.stringify(message)};
    panel.querySelector('.agent-compose').requestSubmit();
  })()`);

  check('the Menu offers the Agent', await page.evaluate(`Boolean(document.querySelector('#file-menu #menu-agent'))`));
  const surfaces = await page.evaluate(`(() => ({
    dock: Boolean(document.querySelector('.assistant-dock')),
    draftButton: Boolean(document.getElementById('ask-ai')),
    prompt: Boolean(document.getElementById('prompt')),
  }))()`);
  check('there is exactly one AI surface: the old sidebar draft panel is gone',
    !surfaces.dock && !surfaces.draftButton && !surfaces.prompt, surfaces);
  check('no window exists before it is opened', await page.evaluate(`!document.querySelector('.agent-window')`));

  await openFromMenu();
  const opened = await page.evaluate(`(() => {
    const panel = document.querySelector('.agent-window');
    return { mcp: panel.querySelector('.agent-mcp-text')?.textContent,
      notice: panel.querySelector('.agent-notice')?.textContent,
      state: panel.dataset.state, composer: Boolean(panel.querySelector('.agent-input')) };
  })()`);
  check('it names the MCP endpoint and the tools it shares with Copilot',
    /\/mcp · \d+ tools shared with Copilot/.test(opened.mcp || ''), opened.mcp);
  check('it opens idle with a composer and an explanation', opened.state === 'idle' && opened.composer
    && /undoable step|no \.env edit or restart/.test(opened.notice || ''), opened);

  // 0a. Minimising keeps the conversation: the window hides, a pill reports the state, and the
  // pill brings it back. The menu entry minimises too instead of destroying the chat.
  await page.evaluate(`document.querySelector('.agent-window .agent-collapse').click()`);
  await page.waitFor(`document.querySelector('.agent-window').hidden`, { timeout: 10000, label: 'the minimised window' });
  const minimised = await page.evaluate(`(() => {
    const pill = document.querySelector('.agent-pill');
    return { pillVisible: !pill.hidden, text: pill.querySelector('.agent-pill-text').textContent,
      state: pill.dataset.state, rows: document.querySelectorAll('.agent-window .agent-row').length };
  })()`);
  check('minimising hides the window into a visible pill', minimised.pillVisible && minimised.state === 'idle', minimised);
  check('the pill names the Agent', /Agent/.test(minimised.text), minimised);

  await page.evaluate(`document.querySelector('.agent-pill').click()`);
  await page.waitFor(`!document.querySelector('.agent-window').hidden`, { timeout: 10000, label: 'the restored window' });
  check('clicking the pill restores the same conversation',
    await page.evaluate(`document.querySelector('.agent-pill').hidden === true`));

  await page.evaluate(`(() => { document.getElementById('menu-toggle').click(); document.getElementById('menu-agent').click(); })()`);
  await page.waitFor(`document.querySelector('.agent-window').hidden`, { timeout: 10000, label: 'the menu to minimise' });
  check('the menu entry minimises an open Agent instead of discarding it',
    await page.evaluate(`document.querySelectorAll('.agent-pill').length === 1 && !document.querySelector('.agent-pill').hidden`));
  await page.evaluate(`document.querySelector('.agent-pill').click()`);
  await page.waitFor(`!document.querySelector('.agent-window').hidden`, { timeout: 10000, label: 'the restored window again' });

  // 0. Settings are reachable from the window itself, visibly: a labelled button, not a glyph.
  const entry = await page.evaluate(`(() => {
    const button = document.querySelector('.agent-window .agent-gear');
    const rect = button.getBoundingClientRect();
    return { text: button.textContent, width: Math.round(rect.width), height: Math.round(rect.height),
      border: getComputedStyle(button).borderTopWidth, setup: document.querySelector('.agent-setup')?.textContent };
  })()`);
  check('the header has a labelled Settings button, not a bare icon',
    /Settings/.test(entry.text) && entry.width >= 50 && entry.height >= 14 && entry.border === '1px', entry);
  check('an unconfigured window offers a way to set the key up', entry.setup === 'Set up DeepSeek', entry);

  await page.evaluate(`document.querySelector('.agent-window .agent-setup').click()`);
  await page.waitFor(`!document.querySelector('.agent-settings').hidden`, { timeout: 10000, label: 'the settings panel' });
  check('that button opens the settings panel',
    await page.evaluate(`document.querySelector('.agent-gear').getAttribute('aria-expanded') === 'true'`));
  const panel = await page.evaluate(`(() => {
    const box = document.querySelector('.agent-settings');
    return { model: box.querySelector('.agent-model-input').value, suggestions: [...box.querySelectorAll('#agent-models option')].map(o => o.value),
      status: box.querySelector('.agent-settings-status').textContent,
      keyType: box.querySelector('.agent-key').type, keyValue: box.querySelector('.agent-key').value,
      clearHidden: box.querySelector('.agent-clear').hidden };
  })()`);
  check('the gear opens a key and model panel', panel.keyType === 'password' && panel.keyValue === '', panel);
  check('the model panel suggests the provider models', panel.suggestions.includes('deepseek-chat') && panel.suggestions.includes('deepseek-reasoner'), panel);
  check('it says whether a key is configured without showing one', /No key|Saved in this studio|environment/.test(panel.status), panel.status);

  // Saving is stubbed at the network edge: this run must not write a key into the author's studio.
  await page.evaluate(`(() => {
    const real = window.fetch;
    window.__settingsCalls = [];
    window.fetch = async (url, options = {}) => {
      if (url === '/api/ai/settings' && options.method === 'PUT') {
        const body = JSON.parse(options.body);
        window.__settingsCalls.push(body);
        const configured = !body.clearKey;
        return new Response(JSON.stringify({ configured, model: body.model || 'deepseek-reasoner',
          source: configured ? 'saved' : 'none', keyHint: configured ? '…f456' : '',
          models: ['deepseek-chat', 'deepseek-reasoner'], file: configured }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url === '/api/ai/settings/test') {
        return new Response(JSON.stringify({ ok: true, model: 'deepseek-reasoner' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return real(url, options);
    };
  })()`);
  await page.evaluate(`(() => {
    const box = document.querySelector('.agent-settings');
    box.querySelector('.agent-key').value = 'sk-test-key-0123456789';
    box.querySelector('.agent-model-input').value = 'deepseek-reasoner';
    box.querySelector('.primary').click();
  })()`);
  await page.waitFor(`/saved|Saved/.test(document.querySelector('.agent-settings-status')?.textContent || '')`,
    { timeout: 10000, label: 'the saved status' });
  const savedSettings = await page.evaluate(`(() => {
    const box = document.querySelector('.agent-settings');
    return { calls: window.__settingsCalls, status: box.querySelector('.agent-settings-status').textContent,
      header: document.querySelector('.agent-model').textContent, clearHidden: box.querySelector('.agent-clear').hidden,
      keyValue: box.querySelector('.agent-key').value };
  })()`);
  check('saving sends the key and model once', savedSettings.calls.length === 1
    && savedSettings.calls[0].apiKey === 'sk-test-key-0123456789' && savedSettings.calls[0].model === 'deepseek-reasoner', savedSettings.calls);
  check('the saved model reaches the header', savedSettings.header === 'deepseek-reasoner', savedSettings);
  check('the key field is cleared after saving and can be forgotten', savedSettings.keyValue === '' && savedSettings.clearHidden === false, savedSettings);

  await page.evaluate(`document.querySelector('.agent-settings .agent-clear').click()`);
  await page.waitFor(`window.__settingsCalls.length === 2`, { timeout: 10000, label: 'the forget call' });
  check('forgetting the key asks the server to clear it',
    await page.evaluate(`window.__settingsCalls[1].clearKey === true`));

  await page.evaluate(`document.querySelector('.agent-settings .agent-test').click()`);
  await page.waitFor(`/Works/.test(document.querySelector('.agent-settings-status')?.textContent || '')`,
    { timeout: 10000, label: 'the test result' });
  check('the test button reports which model answered',
    /Works: deepseek-reasoner/.test(await page.evaluate(`document.querySelector('.agent-settings-status').textContent`)));
  await page.evaluate(`document.querySelector('.agent-gear').click()`);
  await page.evaluate(`document.querySelector('.agent-window .agent-gear').click()`);

  // 1. A failed turn: no provider key is configured on this machine.
  await send('add a room');
  await page.waitFor(`Boolean(document.querySelector('.agent-window .agent-error'))`, { timeout: 25000, label: 'the failure notice' });
  const failed = await page.evaluate(`(() => {
    const panel = document.querySelector('.agent-window');
    return { error: panel.querySelector('.agent-error').textContent, state: panel.dataset.state,
      disabled: panel.querySelector('.agent-input').disabled, rows: panel.querySelectorAll('.agent-row').length };
  })()`);
  check('a failed turn is explained in the transcript and the composer returns',
    /DEEPSEEK_API_KEY|not configured/i.test(failed.error) && failed.state === 'idle' && !failed.disabled && failed.rows === 1, failed);

  // 2. A successful turn, stubbed at the network edge: the window must apply it and offer undo.
  await page.evaluate(`(() => {
    const snapshot = fetch('/api/session').then(response => response.json()).then(session =>
      fetch('/api/project', { headers: { Authorization: 'Bearer ' + session.token } })).then(response => response.json());
    const real = window.fetch;
    window.fetch = async (url, options = {}) => {
      if (typeof url === 'string' && /^\\/api\\/agent\\/[a-f0-9]+$/.test(url) && options.method === 'POST') {
        const { project, revision } = await snapshot;
        const next = structuredClone(project);
        next.title = 'Agent made this';
        return new Response(JSON.stringify({ reply: 'Renamed the project.',
          tools: [{ name: 'project_set_title', ok: true, changed: true, detail: '' }],
          changed: true, project: next, revision,
          usage: { requests: 1, promptTokens: 9350, completionTokens: 42, cachedPromptTokens: 9000, sentChars: 52100 },
          budget: { systemChars: 17031, toolSchemaChars: 32220, contextChars: 610, tools: 52 } }),
          { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return real(url, options);
    };
  })()`);
  await send('Rename the project');
  await page.waitFor(`Boolean(document.querySelector('.agent-window .agent-changes'))`, { timeout: 30000, label: 'the change bar' });
  const applied = await page.evaluate(`(() => {
    const panel = document.querySelector('.agent-window');
    return { user: [...panel.querySelectorAll('.agent-user .agent-bubble')].at(-1)?.textContent,
      reply: [...panel.querySelectorAll('.agent-assistant .agent-bubble')].at(-1)?.textContent,
      chip: panel.querySelector('.agent-chip')?.textContent,
      bar: panel.querySelector('.agent-changes-text')?.textContent,
      title: document.getElementById('title').value, state: panel.dataset.state };
  })()`);
  check('the question, the answer and the tool used are all shown',
    applied.user === 'Rename the project' && applied.reply === 'Renamed the project.' && applied.chip === 'project_set_title', applied);
  check('the turn is applied to the open document', applied.title === 'Agent made this', applied);
  check('the change bar names the tool', /1 change: project_set_title/.test(applied.bar || ''), applied.bar);
  const cost = await text('.agent-cost');
  check('the turn reports what it really cost', /1 request · 9\.3k prompt \(9\.0k cached\) · 42 completion · context 610 chars/.test(cost || ''), cost);
  check('the composer is usable again', applied.state === 'idle', applied);

  await page.evaluate(`document.querySelector('.agent-window .agent-undo').click()`);
  await wait(400);
  const undone = await page.evaluate(`({ title: document.getElementById('title').value,
    bar: document.querySelector('.agent-changes span')?.textContent })`);
  check('Undo returns the document to how it was', undone.title !== 'Agent made this', undone);
  check('and the bar says so', /Undone/.test(undone.bar || ''), undone.bar);

  // 2b. A turn that finishes while minimised has to say so on the pill, or the author waits for nothing.
  await page.evaluate(`document.querySelector('.agent-window .agent-collapse').click()`);
  await page.waitFor(`document.querySelector('.agent-window').hidden`, { timeout: 10000, label: 'the minimised window' });
  await page.evaluate(`(() => {
    const real = window.fetch;
    window.fetch = async (url, options = {}) => {
      if (typeof url === 'string' && /^\\/api\\/agent\\/[a-f0-9]+$/.test(url) && options.method === 'POST') {
        await new Promise(done => setTimeout(done, 400));
        return new Response(JSON.stringify({ reply: 'Nothing to change.', tools: [], changed: false,
          usage: { requests: 1, promptTokens: 9000, completionTokens: 8, cachedPromptTokens: 8800, sentChars: 51000 },
          budget: { systemChars: 17031, toolSchemaChars: 32220, contextChars: 610, tools: 52 } }),
          { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return real(url, options);
    };
  })()`);
  await page.evaluate(`(() => {
    const panel = document.querySelector('.agent-window');
    panel.querySelector('.agent-input').value = 'Is anything out of date?';
    panel.querySelector('.agent-compose').requestSubmit();
  })()`);
  await page.waitFor(`document.querySelector('.agent-pill')?.dataset.state === 'busy'`, { timeout: 10000, label: 'the working pill' });
  check('a running turn says so on the pill',
    /working/.test(await page.evaluate(`document.querySelector('.agent-pill-text').textContent`)));
  await page.waitFor(`document.querySelector('.agent-pill')?.dataset.state === 'done'`, { timeout: 20000, label: 'the finished pill' });
  const finished = await page.evaluate(`(() => {
    const pill = document.querySelector('.agent-pill');
    return { text: pill.querySelector('.agent-pill-text').textContent, state: pill.dataset.state,
      alert: pill.querySelector('.agent-pill-dot').classList.contains('agent-pill-alert'),
      panelHidden: document.querySelector('.agent-window').hidden };
  })()`);
  check('a turn that ends while minimised is announced on the pill',
    /finished/i.test(finished.text) && finished.state === 'done' && finished.alert && finished.panelHidden, finished);
  await page.evaluate(`document.querySelector('.agent-pill').click()`);
  await page.waitFor(`!document.querySelector('.agent-window').hidden`, { timeout: 10000, label: 'the restored window' });
  check('the finished turn still shows its cost line',
    await page.evaluate(`document.querySelectorAll('.agent-window .agent-cost').length >= 1`));
  check('restoring clears the finished marker',
    await page.evaluate(`document.querySelector('.agent-pill').dataset.state === 'idle'`));

  // 3. Stop: a turn that never answers must be cancellable, and must apply nothing.
  await page.evaluate(`(() => {
    const real = window.fetch;
    window.fetch = (url, options = {}) => {
      if (typeof url === 'string' && /^\\/api\\/agent\\/[a-f0-9]+$/.test(url) && options.method === 'POST') {
        return new Promise((resolve, reject) => options.signal
          ?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
      }
      return real(url, options);
    };
  })()`);
  await send('Do something slow');
  await page.waitFor(`document.querySelector('.agent-window').dataset.state === 'busy'`, { timeout: 15000, label: 'the busy state' });
  check('a running turn offers Stop and disables Send',
    await page.evaluate(`(() => { const panel = document.querySelector('.agent-window');
      return !panel.querySelector('.agent-stop').hidden && panel.querySelector('.agent-compose .primary').disabled; })()`));
  await page.evaluate(`document.querySelector('.agent-window .agent-stop').click()`);
  await page.waitFor(`document.querySelector('.agent-window').dataset.state === 'idle'`, { timeout: 15000, label: 'the idle state' });
  const stopped = await page.evaluate(`(() => {
    const panel = document.querySelector('.agent-window');
    return { notice: [...panel.querySelectorAll('.agent-notice')].map(notice => notice.textContent).find(text => /Stopped/.test(text)),
      changes: Boolean(panel.querySelector('.agent-changes:last-child')), stopHidden: panel.querySelector('.agent-stop').hidden };
  })()`);
  check('Stop says the turn was not applied', /Nothing from that turn was applied/.test(stopped.notice || ''), stopped);
  check('Stop leaves the composer idle', stopped.stopHidden === true, stopped);

  // 4. Destroy on close, and a fresh conversation on the next open.
  await page.evaluate(`document.querySelector('.agent-window .agent-close').click()`);
  await page.waitFor(`!document.querySelector('.agent-window')`, { timeout: 10000, label: 'the window to be destroyed' });
  check('closing destroys the window', true);
  await openFromMenu();
  check('a reopened Agent starts empty', await page.evaluate(`document.querySelectorAll('.agent-window .agent-row').length`) === 0);
  await page.evaluate(`document.querySelector('.agent-window .agent-close').click()`);
  await page.waitFor(`!document.querySelector('.agent-window')`, { timeout: 10000, label: 'the window to close again' });

  const errors = await page.evaluate('window.__opendle.errors()');
  check('no page error was produced along the way', errors.length === 0, errors);
  return { steps, checks: steps.length };
}
