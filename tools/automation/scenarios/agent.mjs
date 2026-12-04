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
    && /undoable step/.test(opened.notice || ''), opened);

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
          changed: true, project: next, revision }), { status: 200, headers: { 'content-type': 'application/json' } });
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
  check('the composer is usable again', applied.state === 'idle', applied);

  await page.evaluate(`document.querySelector('.agent-window .agent-undo').click()`);
  await wait(400);
  const undone = await page.evaluate(`({ title: document.getElementById('title').value,
    bar: document.querySelector('.agent-changes span')?.textContent })`);
  check('Undo returns the document to how it was', undone.title !== 'Agent made this', undone);
  check('and the bar says so', /Undone/.test(undone.bar || ''), undone.bar);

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
      return !panel.querySelector('.agent-stop').hidden && panel.querySelector('.primary').disabled; })()`));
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
