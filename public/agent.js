/**
 * The Agent window: a chat beside the editor that can use every engine tool.
 *
 * It is created when the menu opens it and destroyed when it is closed — the transcript, the
 * server-side conversation and the in-flight request all go with the window, so an agent is never
 * running in the background of a studio that forgot about it. Each turn's edits reach the open
 * document as one undoable change, so the Keep/Undo bar is the same choice Copilot's chat offers.
 */

const CSS_CLASS = 'agent-window';
const MAX_MESSAGE = 8000;
/**
 * A document up to this size travels with the message, so the chat works on unsaved edits instead
 * of demanding a save first. It is not what the model sees — the server turns it into a few
 * kilobytes of counts and names, and the chat reads records with paged tools — but it is the
 * document every tool runs against. A campaign too large to send falls back to the saved project.
 */
const MAX_UPLOAD = 8000000;

const node = (tag, className, text) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
};

export function createAgentWindow({ api, save, apply, undo, editVersion, revision, document: currentDocument, status = () => {} }) {
  let panel = null, session = null, controller = null, busy = false, drag = null;
  let log = null, composer = null, input = null, sendButton = null, stopButton = null, badge = null;
  let settingsBox = null, settingsModel = null, settingsKey = null, settingsStatus = null, settingsTest = null, headerModel = null;
  // Minimising keeps the conversation and its request alive: only the surface changes, so a turn
  // that finishes while the window is a pill can still report it there.
  let minimized = false, pill = null, unseen = false;
  let settingsSave = null, settingsClear = null;

  const scrollToEnd = () => { log.scrollTop = log.scrollHeight; };

  const append = (element) => {
    log.append(element);
    scrollToEnd();
    return element;
  };

  const bubble = (role, text) => {
    const row = node('div', `agent-row agent-${role}`);
    row.append(node('div', 'agent-bubble', text));
    return append(row);
  };

  const notice = (text, kind = 'info') => {
    const row = append(node('div', `agent-notice agent-${kind}`, text));
    if (kind === 'error' && minimized) { unseen = true; paintPill(); }
    return row;
  };

  const chipRow = runs => {
    if (!runs?.length) return null;
    const row = node('div', 'agent-tools');
    for (const run of runs) {
      const chip = node('span', `agent-chip${run.ok ? '' : ' agent-chip-error'}`,
        `${run.name}${run.ok ? '' : ' failed'}`);
      chip.title = run.ok ? (run.changed ? 'changed the project' : 'read only') : run.detail;
      row.append(chip);
    }
    return append(row);
  };

  /** What the turn cost, from the provider's own counts rather than an estimate. */
  const costLine = (usage, budget) => {
    if (!usage) return null;
    const round = value => value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value);
    const cached = usage.cachedPromptTokens ? ` (${round(usage.cachedPromptTokens)} cached)` : '';
    const parts = [
      `${usage.requests} request${usage.requests === 1 ? '' : 's'}`,
      `${round(usage.promptTokens)} prompt${cached}`,
      `${round(usage.completionTokens)} completion`,
      `context ${round(budget?.contextChars ?? 0)} chars`,
    ];
    if (usage.payloadSaved) parts.push(`${round(usage.payloadSaved)} chars compacted`);
    const row = node('div', 'agent-cost', parts.join(' · '));
    row.title = `Sent ${usage.sentChars.toLocaleString()} characters including ${budget?.tools ?? 0} tool schemas; `
      + 'the project itself is never sent — the engine tools read it.'
      + (usage.payloadSaved ? ` Tool answers were compacted by ${usage.payloadSaved.toLocaleString()} characters; payload_get still returns the originals.` : '');
    return append(row);
  };

  /** The changes a turn made are already in the document; this is the way back out of them. */
  const changeBar = (changed, label) => {
    const row = node('div', 'agent-changes');
    row.append(node('span', 'agent-changes-text', `${changed} change${changed === 1 ? '' : 's'}: ${label}`));
    const keep = node('button', 'agent-keep', 'Keep');
    keep.addEventListener('click', () => { row.replaceChildren(node('span', 'muted', 'Kept.')); });
    const back = node('button', 'agent-undo', 'Undo');
    back.addEventListener('click', () => {
      undo();
      row.replaceChildren(node('span', 'muted', 'Undone.'));
      status('Agent change undone');
    });
    row.append(keep, back);
    return append(row);
  };

  /**
   * The minimised surface: one small pill that says what the Agent is doing.
   *
   * It is the same conversation, not a second one — the window is hidden, so a running turn keeps
   * running and its result is announced on the pill instead of interrupting the map.
   */
  const paintPill = () => {
    if (!pill) return;
    const state = busy ? 'busy' : unseen ? 'done' : 'idle';
    pill.dataset.state = state;
    pill.querySelector('.agent-pill-text').textContent = busy ? 'Agent working…'
      : unseen ? 'Agent finished' : 'Agent';
    pill.querySelector('.agent-pill-dot').classList.toggle('agent-pill-alert', unseen && !busy);
    pill.setAttribute('aria-label', busy ? 'Agent is working; open the window'
      : unseen ? 'Agent finished; open the window' : 'Open the Agent');
  };

  const minimize = () => {
    if (!panel || minimized) return;
    minimized = true;
    panel.hidden = true;
    pill.hidden = false;
    paintPill();
    status(busy ? 'Agent minimised; it is still working' : 'Agent minimised');
  };

  const restore = () => {
    if (!panel) return;
    minimized = false;
    unseen = false;
    panel.hidden = false;
    pill.hidden = true;
    paintPill();
    (busy ? input : input)?.focus();
  };

  const setBusy = value => {
    busy = value;
    panel.dataset.state = value ? 'busy' : 'idle';
    sendButton.disabled = value;
    input.disabled = value;
    stopButton.hidden = !value;
    badge.textContent = value ? 'Working' : 'Ready';
    badge.classList.toggle('busy', value);
    // A turn that ends while the window is a pill has to say so there; otherwise the author would
    // watch a silent icon and not know the answer had arrived.
    if (!value && minimized) unseen = true;
    paintPill();
  };

  const describeError = error => error?.message || String(error);

  /**
   * What to send for this message: the document the tools should run against, or nothing when it is
   * too large to send and the saved project must be used instead. The model never receives it — the
   * server reduces it to a compact context — so upload size is a transport question, not a token one.
   */
  const turnBody = async prompt => {
    const doc = currentDocument();
    const assetBytes = (doc.assets || []).reduce((total, asset) =>
      total + (typeof asset.src === 'string' ? asset.src.length : 0), 0);
    if (assetBytes <= MAX_UPLOAD) {
      const withProject = JSON.stringify({ prompt, project: doc });
      if (withProject.length <= MAX_UPLOAD) return withProject;
    }
    await save();
    return JSON.stringify({ prompt, revision: revision() });
  };

  const send = async () => {
    const prompt = input.value.trim();
    if (!prompt) return;
    if (prompt.length > MAX_MESSAGE) { notice(`That message is longer than ${MAX_MESSAGE} characters.`, 'error'); return; }
    if (busy || !session) return;
    bubble('user', prompt);
    input.value = '';
    setBusy(true);
    const before = editVersion();
    controller = new AbortController();
    try {
      const result = await api(`/api/agent/${session.sessionId}`, {
        method: 'POST', body: await turnBody(prompt), signal: controller.signal,
      });
      bubble('assistant', result.reply || '(no reply)');
      chipRow(result.tools);
      costLine(result.usage, result.budget);
      if (result.changed && result.project) {
        if (editVersion() !== before) {
          notice('You edited the project while the Agent was working, so its changes were not applied. Ask again to build on the current document.', 'error');
        } else {
          await apply(result.project, 'Agent turn applied');
          changeBar(result.tools.filter(run => run.changed).length,
            result.tools.filter(run => run.changed).map(run => run.name).join(', ') || 'document updated');
        }
      }
    } catch (error) {
      if (error.name === 'AbortError') notice('Stopped. Nothing from that turn was applied.', 'info');
      else notice(describeError(error), 'error');
    } finally {
      controller = null;
      setBusy(false);
      input.focus();
    }
  };

  const stop = () => controller?.abort();

  /** Answers "how do I use this from Copilot?" with a snippet that needs no editing. */
  const copyMcpConfig = async () => {
    const config = {
      servers: {
        opendle: {
          type: 'http',
          url: session.mcp.url,
          headers: { Authorization: `Bearer ${session.mcp.token}` },
        },
      },
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(config, null, 2));
      status('Copilot MCP configuration copied; paste it into your MCP host settings');
    } catch {
      notice('The clipboard is unavailable, so the configuration could not be copied.', 'error');
    }
  };

  /**
   * The gear's panel: the two settings an AI provider needs, checkable before they are saved.
   *
   * The key is never read back from the server, so the field starts empty and a blank field keeps
   * the configured key. Nothing here restarts the studio: saving is enough for the next turn.
   */
  const renderSettings = settings => {
    if (!settingsBox) return;
    const configured = settings.configured;
    settingsModel.value = settings.model;
    settingsKey.value = '';
    settingsKey.placeholder = configured ? `Configured ${settings.keyHint} — leave blank to keep` : 'sk-…';
    settingsClear.hidden = settings.source !== 'saved';
    if (headerModel) headerModel.textContent = settings.model;
    settingsStatus.textContent = configured
      ? `${settings.source === 'saved' ? 'Saved in this studio' : 'From the environment (.env)'} · ${settings.model}`
      : 'No key: the Agent will answer with a reminder to set one.';
    settingsStatus.classList.toggle('error', !configured);
  };

  const showSettings = async open => {
    if (!settingsBox) return;
    settingsBox.hidden = !open;
    panel?.querySelector('.agent-gear')?.setAttribute('aria-expanded', String(open));
    if (!open) return;
    try { renderSettings(await api('/api/ai/settings')); }
    catch (error) { settingsStatus.textContent = describeError(error); }
    settingsKey.focus();
  };
  const openSettings = () => showSettings(settingsBox ? settingsBox.hidden : false);

  const saveSettings = async () => {
    settingsSave.disabled = true;
    try {
      const settings = await api('/api/ai/settings', { method: 'PUT', body: JSON.stringify({
        apiKey: settingsKey.value.trim() || undefined,
        model: settingsModel.value.trim() || undefined,
      }) });
      renderSettings(settings);
      badge.textContent = 'Ready';
      status(settings.configured ? `Agent using DeepSeek ${settings.model}` : 'DeepSeek key cleared');
      if (settings.configured) notice(`DeepSeek is ready (${settings.model}). Ask for a change and it is applied as one undoable step.`, 'info');
    } catch (error) {
      settingsStatus.textContent = describeError(error);
      settingsStatus.classList.add('error');
    } finally { settingsSave.disabled = false; }
  };

  const clearKey = async () => {
    try {
      const settings = await api('/api/ai/settings', { method: 'PUT', body: JSON.stringify({ clearKey: true }) });
      renderSettings(settings);
      status('Saved DeepSeek key removed');
    } catch (error) { settingsStatus.textContent = describeError(error); }
  };

  const testSettings = async () => {
    settingsTest.disabled = true;
    settingsStatus.classList.remove('error');
    settingsStatus.textContent = 'Asking DeepSeek…';
    try {
      const result = await api('/api/ai/settings/test', { method: 'POST', body: JSON.stringify({
        apiKey: settingsKey.value.trim() || undefined,
        model: settingsModel.value.trim() || undefined,
      }) });
      settingsStatus.textContent = `Works: ${result.model} answered.`;
    } catch (error) {
      settingsStatus.textContent = describeError(error);
      settingsStatus.classList.add('error');
    } finally { settingsTest.disabled = false; }
  };

  const buildSettings = info => {
    settingsBox = node('div', 'agent-settings');
    settingsBox.hidden = true;
    const keyLabel = node('label', 'agent-field', 'DeepSeek API key');
    settingsKey = node('input', 'agent-key');
    settingsKey.type = 'password';
    settingsKey.autocomplete = 'off';
    settingsKey.spellcheck = false;
    keyLabel.append(settingsKey);
    const modelLabel = node('label', 'agent-field', 'Model');
    settingsModel = node('input', 'agent-model-input');
    settingsModel.setAttribute('list', 'agent-models');
    const models = node('datalist');
    models.id = 'agent-models';
    for (const name of info.settings?.models || []) {
      const option = node('option');
      option.value = name;
      models.append(option);
    }
    modelLabel.append(settingsModel, models);
    settingsStatus = node('p', 'agent-settings-status');
    const row = node('div', 'agent-settings-actions');
    settingsTest = node('button', 'agent-test', 'Test');
    settingsTest.type = 'button';
    settingsTest.addEventListener('click', () => { testSettings(); });
    settingsSave = node('button', 'primary', 'Save');
    settingsSave.type = 'button';
    settingsSave.addEventListener('click', () => { saveSettings(); });
    settingsClear = node('button', 'agent-clear', 'Forget saved key');
    settingsClear.type = 'button';
    settingsClear.hidden = true;
    settingsClear.addEventListener('click', () => { clearKey(); });
    row.append(settingsTest, settingsSave, settingsClear);
    settingsBox.append(keyLabel, modelLabel, row, settingsStatus,
      node('p', 'agent-settings-note', 'Stored on this computer only, in data/ai-settings.json. The key is never shown again.'));
    renderSettings(info.settings || {});
    return settingsBox;
  };

  const build = (info) => {
    panel = node('section', CSS_CLASS);
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Agent');
    panel.dataset.state = 'idle';

    const head = node('header', 'agent-head');
    const dot = node('span', 'agent-dot');
    badge = node('span', 'agent-badge', 'Ready');
    // A labelled button, not a bare glyph: an icon the author does not recognise is a setting
    // nobody finds. It sits next to the title so a narrow window cannot push it out of reach.
    const gear = node('button', 'agent-gear', '⚙ Settings');
    gear.type = 'button';
    gear.title = 'DeepSeek API key and model';
    gear.setAttribute('aria-expanded', 'false');
    gear.addEventListener('click', () => { openSettings(); });
    const collapse = node('button', 'agent-collapse', '–');
    collapse.type = 'button';
    collapse.title = 'Minimise to an icon (the conversation and any running turn continue)';
    collapse.setAttribute('aria-label', 'Minimise the Agent');
    collapse.addEventListener('click', () => { minimize(); });
    const close = node('button', 'agent-close', '×');
    close.type = 'button';
    close.title = 'Close the Agent and discard this conversation';
    close.setAttribute('aria-label', 'Close the Agent');
    close.addEventListener('click', () => destroy());
    headerModel = node('span', 'agent-model', `${info.model}`);
    head.append(dot, node('strong', 'agent-title', 'Agent'), gear, headerModel, badge, collapse, close);
    head.addEventListener('pointerdown', event => {
      if (event.target.closest('button')) return;
      const rect = panel.getBoundingClientRect();
      drag = { x: event.clientX - rect.left, y: event.clientY - rect.top, width: rect.width, height: rect.height };
      head.setPointerCapture(event.pointerId);
    });
    head.addEventListener('pointermove', event => {
      if (!drag) return;
      const left = Math.min(window.innerWidth - 120, Math.max(0, event.clientX - drag.x));
      const top = Math.min(window.innerHeight - 80, Math.max(0, event.clientY - drag.y));
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
      panel.style.width = `${drag.width}px`;
      panel.style.height = `${drag.height}px`;
    });
    head.addEventListener('pointerup', () => { drag = null; });

    const mcp = node('div', 'agent-mcp');
    const copy = node('button', 'agent-copy', 'Copy Copilot config');
    copy.type = 'button';
    copy.title = 'VS Code / Copilot MCP settings for this studio, using the same tools the Agent has';
    copy.addEventListener('click', () => { copyMcpConfig().catch(error => notice(describeError(error), 'error')); });
    mcp.append(node('span', 'agent-mcp-text',
      `MCP ${info.mcp.url} · ${info.tools.length} tools shared with Copilot`), copy);

    log = node('div', 'agent-log');
    log.setAttribute('role', 'log');
    log.setAttribute('aria-live', 'polite');

    composer = node('form', 'agent-compose');
    input = node('textarea', 'agent-input');
    input.rows = 2;
    input.maxLength = MAX_MESSAGE;
    input.placeholder = 'Ask the Agent to build, inspect or fix something';
    input.setAttribute('aria-label', 'Message the Agent');
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send(); }
    });
    sendButton = node('button', 'primary', 'Send');
    sendButton.type = 'submit';
    stopButton = node('button', 'agent-stop', 'Stop');
    stopButton.type = 'button';
    stopButton.hidden = true;
    stopButton.addEventListener('click', stop);
    const actions = node('div', 'agent-actions');
    actions.append(sendButton, stopButton, node('span', 'agent-hint', 'Enter sends · Shift+Enter adds a line'));
    composer.append(input, actions);
    composer.addEventListener('submit', event => { event.preventDefault(); send(); });

    panel.append(head, buildSettings(info), mcp, log, composer);
    document.body.append(panel);

    pill = node('button', 'agent-pill');
    pill.type = 'button';
    pill.hidden = true;
    const pillDot = node('span', 'agent-pill-dot');
    const pillText = node('span', 'agent-pill-text', 'Agent');
    pill.append(pillDot, pillText);
    pill.addEventListener('click', () => { restore(); });
    document.body.append(pill);
  };

  const greet = info => {
    if (!info.configured && info.settings) renderSettings(info.settings);
    const line = info.configured
      ? `DeepSeek is configured (${info.model}). Ask for a change and it is applied as one undoable step.`
      : 'No DeepSeek key yet. Set one up in this window — no .env edit or restart.';
    const reading = 'It reads the project in pages with the engine tools instead of sending the document.';
    const row = notice(`${line} ${reading} All ${info.tools.length} tools are also published over MCP, so Copilot can drive this studio.`, 'info');
    if (!info.configured) {
      const setup = node('button', 'primary agent-setup', 'Set up DeepSeek');
      setup.type = 'button';
      setup.addEventListener('click', () => { showSettings(true); });
      row.append(setup);
    }
  };

  const open = async () => {
    if (panel) { restore(); return panel; }
    const info = await api('/api/agent', { method: 'POST' });
    session = info;
    build(info);
    greet(info);
    input.focus();
    status('Agent opened; closing the window discards the conversation');
    return panel;
  };

  const destroy = () => {
    controller?.abort();
    const closing = session?.sessionId;
    session = null;
    panel?.remove();
    pill?.remove();
    panel = null;
    pill = null;
    minimized = false;
    unseen = false;
    log = null;
    composer = null;
    input = null;
    if (closing) api(`/api/agent/${closing}`, { method: 'DELETE' }).catch(() => {});
    status('Agent closed');
  };

  // The menu entry opens or focuses, and a second press while open minimises rather than throwing
  // the conversation away — closing is the × in the header, on purpose.
  const toggle = () => {
    if (!panel) return open();
    if (minimized) { restore(); return panel; }
    minimize();
    return panel;
  };

  return { open, destroy, toggle, minimize, restore, isOpen: () => Boolean(panel) && !minimized,
    isMinimized: () => minimized };
}
