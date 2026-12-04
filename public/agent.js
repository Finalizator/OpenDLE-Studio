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
 * of demanding a save first. A big campaign is not stringified at all: its asset bytes decide that
 * up front, and the studio's own save/revision rule takes over.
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

  const setBusy = value => {
    busy = value;
    panel.dataset.state = value ? 'busy' : 'idle';
    sendButton.disabled = value;
    input.disabled = value;
    stopButton.hidden = !value;
    badge.textContent = value ? 'Working' : 'Ready';
    badge.classList.toggle('busy', value);
  };

  const describeError = error => error?.message || String(error);

  /**
   * What to send for this message.
   *
   * The open document is the subject of the conversation, so it travels with the message whenever
   * it can; otherwise the saved project is used and must be up to date. Asset sources are most of a
   * campaign's bytes, so they decide before anything is serialized.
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

  const build = (info) => {
    panel = node('section', CSS_CLASS);
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Agent');
    panel.dataset.state = 'idle';

    const head = node('header', 'agent-head');
    const dot = node('span', 'agent-dot');
    badge = node('span', 'agent-badge', 'Ready');
    const close = node('button', 'agent-close', '×');
    close.type = 'button';
    close.title = 'Close the Agent and discard this conversation';
    close.setAttribute('aria-label', 'Close the Agent');
    close.addEventListener('click', () => destroy());
    head.append(dot, node('strong', 'agent-title', 'Agent'),
      node('span', 'agent-model', `${info.model}`), badge, close);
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

    panel.append(head, mcp, log, composer);
    document.body.append(panel);
  };

  const greet = info => {
    const how = info.configured
      ? `DeepSeek is configured (${info.model}). `
      : 'DeepSeek is not configured: set DEEPSEEK_API_KEY in the local .env and restart the server. ';
    notice(`${how}Ask for a change and it is applied as one undoable step. The same ${info.tools.length} tools are published over MCP, so Copilot can drive this studio too.`, 'info');
  };

  const open = async () => {
    if (panel) { input?.focus(); return panel; }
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
    panel = null;
    log = null;
    composer = null;
    input = null;
    if (closing) api(`/api/agent/${closing}`, { method: 'DELETE' }).catch(() => {});
    status('Agent closed');
  };

  const toggle = () => (panel ? destroy() : open());

  return { open, destroy, toggle, isOpen: () => Boolean(panel) };
}
