import { createTrack, removeTimesheet, TIMESHEET_LIMITS, TIMESHEET_TRACK_COLORS } from '/shared/timesheet.js';
import { newId } from '/shared/project.js';
import { askConfirm } from './confirm-action.js';
import { commandRow, openCommandDialog } from './event-sheet.js';

/**
 * The Timesheet editor: tracks over one clock, cues that carry visual-script actions.
 *
 * A cue is not a special kind of rule — it compiles into one (`shared/timesheet.js`) — so this
 * panel's job is only to place them on a timeline and let the same action dialog the event sheet
 * uses fill them in. Nothing here starts a timeline: a cue runs when a rule started it.
 *
 * The panel deliberately does not write that rule. A button that silently added an event somewhere
 * else in the project was easy to press twice and impossible to find again; starting a timeline is
 * the event sheet's job, and the editor's "drive this route on a timesheet" recipe writes the rule
 * where the author can see it.
 */

const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const seconds = value => `${Math.round(value * 10) / 10}s`;
const clock = value => {
  const whole = Math.floor(value), tenths = Math.round((value - whole) * 10);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}.${tenths}`;
};

export function createTimesheetPanel(nodes, {
  project, edit, status = () => {}, commandContext = () => ({}), defaults = null, labels = [], contextMenu = null,
} = {}) {
  if (!nodes?.root) throw new Error('The timesheet panel needs a root node');
  let selectedId = null, selectedCue = null, pixelsPerSecond = 60, playhead = 0;
  let selectedCues = new Set(), selectionSheet = null, rangeAnchor = null, suppressClick = false;
  let cueClipboard = null;
  nodes.root.tabIndex = 0;
  nodes.root.addEventListener('keydown', handleClipboardKey);
  nodes.root.addEventListener('pointerdown', () => { suppressClick = false; }, true);
  nodes.root.addEventListener('click', event => {
    if (!suppressClick || event.detail === 0) return;
    suppressClick = false;
    event.preventDefault(); event.stopPropagation();
  }, true);

  const timesheets = () => project()?.timesheets || [];
  const current = () => timesheets().find(sheet => sheet.id === selectedId) || timesheets()[0] || null;

  const newId = (prefix, reserved = new Set()) => {
    const used = new Set([...timesheets().map(sheet => sheet.id),
      ...timesheets().flatMap(sheet => [...(sheet.tracks || []).map(track => track.id), ...(sheet.cues || []).map(cue => cue.id)])]);
    let index = 1;
    while (used.has(`${prefix}_${index}`) || reserved.has(`${prefix}_${index}`)) index++;
    const id = `${prefix}_${index}`;
    reserved.add(id);
    return id;
  };

  const orderedCues = sheet => [...sheet.cues].sort((a, b) => a.time - b.time);
  const chosenCues = sheet => orderedCues(sheet).filter(cue => selectedCues.has(cue.id));

  function setSelection(ids, primary = ids.at(-1) || null) {
    selectedCues = new Set(ids);
    selectedCue = primary;
  }

  function selectCue(sheet, cue, event = {}) {
    if (event.shiftKey && rangeAnchor && sheet.cues.some(item => item.id === rangeAnchor)) {
      const cues = orderedCues(sheet);
      const from = cues.findIndex(item => item.id === rangeAnchor), to = cues.findIndex(item => item.id === cue.id);
      const ids = cues.slice(Math.min(from, to), Math.max(from, to) + 1).map(item => item.id);
      setSelection(event.ctrlKey || event.metaKey ? [...selectedCues, ...ids] : ids, cue.id);
    } else if (event.ctrlKey || event.metaKey) {
      const ids = new Set(selectedCues);
      if (ids.has(cue.id)) ids.delete(cue.id); else ids.add(cue.id);
      setSelection([...ids], ids.has(cue.id) ? cue.id : [...ids].at(-1) || null);
      rangeAnchor = cue.id;
    } else {
      setSelection([cue.id]); rangeAnchor = cue.id;
    }
    playhead = cue.time;
  }

  /** Every mutation goes through the app's `edit`, so a timeline edit is one undo step. */
  function change(mutate, message) {
    // `edit` validates and throws, and the throw used to escape the click handler: a refused
    // change looked like a button that did nothing. Say why, then redraw from the real project.
    try { edit(next => { mutate(next); }, message); }
    catch (error) { status(error.message, true); }
    render();
  }

  function addTimesheet() {
    const sheet = { id: newId('timesheet'), name: `Timesheet ${timesheets().length + 1}`,
      duration: 30, loop: false, tracks: [createTrack(0)], cues: [] };
    selectedId = sheet.id; selectedCue = null;
    change(next => { (next.timesheets ||= []).push(sheet); }, `Timesheet "${sheet.name}" added`);
  }

  async function deleteTimesheet(sheet) {
    if (!await askConfirm(`Delete the timeline "${sheet.name}" and its ${sheet.cues.length} cue(s)? You can undo this change.`)) return;
    selectedId = null; selectedCue = null;
    let released = 0, rules = 0;
    change(next => {
      const result = removeTimesheet(next, sheet.id);
      released = result?.actions || 0;
      rules = result?.rules || 0;
    }, 'Timesheet deleted');
    // `change` renders and sets its own message first; the counts only exist once the edit ran.
    if (released) status(`Timeline "${sheet.name}" deleted · ${released} action(s) that named it removed${rules ? `, and ${rules} rule(s) that only started it` : ''}`);
  }

  function addCue(sheet, time = playhead, trackId = sheet.tracks[0]?.id) {
    const cue = { id: newId('cue'), name: `Cue ${sheet.cues.length + 1}`, trackId,
      time: Math.max(0, Math.min(sheet.duration, Math.round(time * 10) / 10)), ownerId: null, actions: [] };
    setSelection([cue.id]); rangeAnchor = cue.id;
    change(next => {
      const target = next.timesheets.find(item => item.id === sheet.id);
      target.cues = [...target.cues, cue];
    }, `Cue added at ${seconds(cue.time)}`);
  }

  function removeCues(sheet) {
    const ids = new Set(selectedCues);
    if (!ids.size) { status('Select a cue to delete', true); return; }
    change(next => {
      const target = next.timesheets.find(item => item.id === sheet.id);
      target.cues = target.cues.filter(item => !ids.has(item.id));
    }, ids.size === 1 ? 'Cue deleted' : `${ids.size} cues deleted`);
  }

  function copyCues(sheet) {
    const cues = chosenCues(sheet);
    if (!cues.length) { status('Select a cue to copy', true); return; }
    cueClipboard = { sheetId: sheet.id, cues: structuredClone(cues), groups: [cues.map(cue => cue.id)] };
    status(cues.length === 1 ? `Copied cue "${cues[0].name}"` : `Copied ${cues.length} cues`);
    render();
    nodes.root.focus({ preventScroll: true });
  }

  function measureCues(cues) {
    const container = element('div');
    container.style.visibility = 'hidden';
    const blocks = cues.map(cue => cueCard(cue));
    container.append(...blocks);
    nodes.root.append(container);
    const measured = cues.map((cue, index) => ({ ...cue, width: blocks[index].getBoundingClientRect().width }));
    container.remove();
    return measured;
  }

  function insertCues(sheet, cues, afterIds, message) {
    let copies;
    try {
      if (!cues.length) throw new Error('Select at least one cue to duplicate');
      if (sheet.cues.length + cues.length > TIMESHEET_LIMITS.cues) throw new Error(`A timesheet can have at most ${TIMESHEET_LIMITS.cues} cues`);
      const after = afterIds.map(id => sheet.cues.find(cue => cue.id === id)).filter(Boolean);
      const measured = measureCues(sheet.cues);
      const source = after.length ? measured.filter(cue => afterIds.includes(cue.id)) : measureCues(cues);
      const sourceEnd = Math.max(...source.map(cue => cue.time * pixelsPerSecond + cue.width));
      const firstTime = Math.min(...cues.map(cue => cue.time)), reserved = new Set();
      copies = cues.map(cue => {
        const trackId = cues.length === 1 && after.length === 1 ? after[0].trackId : cue.trackId;
        return { ...structuredClone(cue), id: newId('cue', reserved),
          name: `${cue.name.slice(0, TIMESHEET_LIMITS.name - 5)} copy`,
          trackId: sheet.tracks.some(track => track.id === trackId) ? trackId : sheet.tracks[0].id };
      });
      const widths = measureCues(copies).map(cue => cue.width);
      const snapForward = time => Math.ceil((time - 1e-9) * 20) / 20;
      let offset = snapForward((sourceEnd + 8) / pixelsPerSecond - firstTime);
      // Move the entire group together until every destination card has horizontal clearance.
      for (;;) {
        let nextOffset = offset;
        copies.forEach((cue, index) => {
          const left = (cue.time + offset) * pixelsPerSecond, right = left + widths[index];
          for (const other of measured) {
            if (other.trackId !== cue.trackId) continue;
            const otherLeft = other.time * pixelsPerSecond, otherRight = otherLeft + other.width;
            if (left < otherRight + 8 - 1e-6 && right + 8 > otherLeft + 1e-6)
              nextOffset = Math.max(nextOffset, snapForward((otherRight + 8) / pixelsPerSecond - cue.time));
          }
        });
        if (nextOffset <= offset) break;
        offset = nextOffset;
      }
      copies.forEach(cue => { cue.time = Math.round((cue.time + offset) * 1e9) / 1e9; });
      const end = Math.max(...copies.map(cue => cue.time));
      if (end > TIMESHEET_LIMITS.duration[1]) throw new Error('No time remains for these cues. Move the source earlier or zoom in before pasting.');
      edit(next => {
        const target = next.timesheets.find(item => item.id === sheet.id);
        const index = Math.max(-1, ...afterIds.map(id => target.cues.findIndex(item => item.id === id)));
        target.cues.splice(index < 0 ? target.cues.length : index + 1, 0, ...copies);
        target.duration = Math.max(target.duration, end);
      }, message);
    } catch (error) {
      status(`Cue could not be pasted: ${error.message}`, true);
      return null;
    }
    setSelection(copies.map(cue => cue.id), copies[0].id);
    rangeAnchor = selectedCue; playhead = copies[0].time;
    render();
    nodes.root.focus({ preventScroll: true });
    nodes.root.querySelector('.timesheet-cue.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return copies.map(cue => cue.id);
  }

  function pasteCue(sheet) {
    if (!cueClipboard) return;
    const sameSheet = sheet.id === cueClipboard.sheetId;
    const afterIds = sameSheet ? cueClipboard.groups.findLast(ids => ids.some(id => sheet.cues.some(cue => cue.id === id))) || [] : [];
    const ids = insertCues(sheet, cueClipboard.cues, afterIds, 'Cues pasted beside source');
    if (ids) {
      cueClipboard.groups = [...(sameSheet ? cueClipboard.groups : []), ids];
      cueClipboard.sheetId = sheet.id;
    }
  }

  function handleClipboardKey(event) {
    if (event.defaultPrevented || event.altKey || event.shiftKey ||
      event.target?.closest?.('input, textarea, select, [contenteditable]')) return;
    const sheet = current();
    if (!sheet) return;
    if (!(event.ctrlKey || event.metaKey)) {
      if ((event.code === 'Delete' || event.code === 'Backspace') && selectedCues.size) {
        event.preventDefault(); event.stopPropagation(); removeCues(sheet);
      }
      return;
    }
    if (event.code === 'KeyA') {
      event.preventDefault(); event.stopPropagation();
      setSelection(orderedCues(sheet).map(cue => cue.id)); rangeAnchor = selectedCue;
      render(); nodes.root.focus({ preventScroll: true });
      return;
    }
    const key = event.code || (event.key?.toLowerCase() === 'c' ? 'KeyC' : event.key?.toLowerCase() === 'v' ? 'KeyV' : '');
    if (key !== 'KeyC' && key !== 'KeyV') return;
    event.preventDefault(); event.stopPropagation();
    if (key === 'KeyC') {
      if (selectedCues.size) copyCues(sheet);
      else status('Select a cue to copy', true);
    } else if (cueClipboard) pasteCue(sheet);
    else status('Copy a timesheet cue first', true);
  }

  function patchCue(sheet, cueId, patch, message) {
    change(next => {
      const target = next.timesheets.find(item => item.id === sheet.id);
      Object.assign(target.cues.find(item => item.id === cueId), patch);
    }, message);
  }

  function patchSheet(sheet, patch, message) {
    change(next => Object.assign(next.timesheets.find(item => item.id === sheet.id), patch), message);
  }

  /** Opens the shared action dialog for one cue action. */
  function editAction(sheet, cue, action, index) {
    const version = project();
    const context = commandContext(cue.ownerId);
    openCommandDialog({
      kind: 'action', labels, command: action || undefined,
      // The dialog asks `defaults(type)` when a command is picked from the catalogue; the panel
      // passes the editor's own default builder so a cue action starts out the same way an event
      // action does (targets filled in, groups and shader uniforms pre-selected).
      defaults: defaults ? type => defaults(type, cue.ownerId) : type => ({ type }),
      ...context,
      submit: value => {
        if (version !== project()) throw new Error('Project changed while the dialog was open. Reopen it.');
        change(next => {
          const target = next.timesheets.find(item => item.id === sheet.id);
          const line = target.cues.find(item => item.id === cue.id);
          if (index === null) line.actions = [...line.actions, value];
          else line.actions = line.actions.map((item, at) => at === index ? value : item);
        }, action ? 'Cue action updated' : 'Cue action added');
      },
      remove: index === null ? undefined : () => change(next => {
        const target = next.timesheets.find(item => item.id === sheet.id);
        const line = target.cues.find(item => item.id === cue.id);
        line.actions = line.actions.filter((item, at) => at !== index);
      }, 'Cue action removed'),
      move: index === null ? undefined : direction => change(next => {
        const target = next.timesheets.find(item => item.id === sheet.id);
        const line = target.cues.find(item => item.id === cue.id);
        const at = index + direction;
        if (at < 0 || at >= line.actions.length) return;
        const copy = [...line.actions];
        [copy[index], copy[at]] = [copy[at], copy[index]];
        line.actions = copy;
      }, 'Cue action moved'),
    });
  }

  function render() {
    const root = nodes.root;
    const sheet = current();
    if (selectionSheet !== sheet?.id) {
      selectionSheet = sheet?.id;
      setSelection([]); rangeAnchor = null;
    }
    if (sheet) {
      selectedCues = new Set([...selectedCues].filter(id => sheet.cues.some(cue => cue.id === id)));
      if (!selectedCues.has(selectedCue)) selectedCue = [...selectedCues].at(-1) || null;
    }
    root.replaceChildren();
    if (!sheet && !timesheets().length) {
      const empty = element('div', 'timesheet-empty');
      empty.append(
        element('p', 'muted', 'A timesheet is a timeline: tracks over one clock, with cues that run ordinary '
          + 'visual-script actions at the moment the clock reaches them. Nothing plays until an event starts it, and '
          + 'that rule belongs to the Events tab (On start of layout → Timesheet: start) where you can see and delete it.'),
        element('p', 'muted', 'Quickest way to make one: select an object that has a route in the 3D view and press '
          + '"Drive this route on a timesheet (start to end)" in its Properties — that writes the timeline, the cue '
          + 'and the start event for you.'),
        (() => { const button = element('button', 'primary', 'New timesheet'); button.type = 'button';
          button.addEventListener('click', addTimesheet); return button; })(),
      );
      root.append(empty);
      return;
    }
    root.append(toolbar(sheet), timeline(sheet), inspector(sheet));
    // Keep nearby instant cues readable without changing their authored track or time.
    for (const lane of root.querySelectorAll('.timesheet-lane')) {
      const ends = [];
      const blocks = [...lane.children].map(block => ({ block, left: parseFloat(block.style.left), width: block.getBoundingClientRect().width }))
        .sort((a, b) => a.left - b.left);
      for (const { block, left, width } of blocks) {
        let row = ends.findIndex(end => end + 4 <= left);
        if (row < 0) row = ends.length;
        ends[row] = left + width;
        block.style.top = `${2 + row * 44}px`;
        block.style.bottom = 'auto';
        block.style.height = '40px';
      }
      lane.style.height = `${Math.max(1, ends.length) * 44}px`;
    }
  }

  function toolbar(sheet) {
    const bar = element('div', 'timesheet-toolbar');
    const picker = document.createElement('select');
    picker.setAttribute('aria-label', 'Timesheet');
    for (const item of timesheets()) {
      const option = document.createElement('option');
      option.value = item.id; option.textContent = `${item.name} (${item.cues.length} cues)`; option.selected = item.id === sheet.id;
      picker.append(option);
    }
    picker.addEventListener('change', () => { selectedId = picker.value; setSelection([]); render(); });
    const add = element('button', '', 'New');
    add.type = 'button'; add.addEventListener('click', addTimesheet);
    const remove = element('button', '', 'Delete');
    remove.type = 'button'; remove.addEventListener('click', () => deleteTimesheet(sheet));
    const name = document.createElement('input');
    name.type = 'text'; name.value = sheet.name; name.setAttribute('aria-label', 'Timesheet name');
    name.addEventListener('change', () => patchSheet(sheet, { name: name.value.trim() || sheet.name }, 'Timesheet renamed'));
    const duration = document.createElement('input');
    duration.type = 'number'; duration.min = TIMESHEET_LIMITS.duration[0]; duration.max = TIMESHEET_LIMITS.duration[1];
    duration.step = '.5'; duration.value = sheet.duration; duration.setAttribute('aria-label', 'Duration in seconds');
    duration.addEventListener('change', () => {
      const value = Math.min(TIMESHEET_LIMITS.duration[1], Math.max(TIMESHEET_LIMITS.duration[0], Number(duration.value) || 30));
      patchSheet(sheet, { duration: value }, `Timeline set to ${value} seconds`);
    });
    const loopLabel = element('label', 'timesheet-loop');
    const loop = document.createElement('input');
    loop.type = 'checkbox'; loop.checked = Boolean(sheet.loop);
    loop.addEventListener('change', () => patchSheet(sheet, { loop: loop.checked }, loop.checked ? 'Timeline loops' : 'Timeline plays once'));
    loopLabel.append(loop, document.createTextNode(' Loop'));
    const cue = element('button', 'primary', 'Cue at playhead');
    cue.type = 'button'; cue.addEventListener('click', () => addCue(sheet, playhead));
    const copy = element('button', '', selectedCues.size > 1 ? 'Copy cues' : 'Copy cue');
    copy.type = 'button'; copy.title = 'Copy selected cues (Ctrl/Cmd+C)';
    copy.disabled = !selectedCues.size;
    copy.addEventListener('click', () => copyCues(sheet));
    const paste = element('button', '', 'Paste cue');
    paste.type = 'button'; paste.title = 'Paste visually beside the source, without overlapping existing cue cards (Ctrl/Cmd+V)';
    paste.disabled = !cueClipboard || sheet.cues.length + cueClipboard.cues.length > TIMESHEET_LIMITS.cues;
    paste.addEventListener('click', () => pasteCue(sheet));
    const zoomOut = element('button', '', '\u2212');
    zoomOut.type = 'button'; zoomOut.title = 'Zoom out';
    zoomOut.addEventListener('click', () => { pixelsPerSecond = Math.max(12, Math.round(pixelsPerSecond * .75)); render(); });
    const zoomIn = element('button', '', '+');
    zoomIn.type = 'button'; zoomIn.title = 'Zoom in';
    zoomIn.addEventListener('click', () => { pixelsPerSecond = Math.min(400, Math.round(pixelsPerSecond * 1.33)); render(); });
    bar.append(element('label', 'timesheet-field', 'Timesheet'), picker, add, remove,
      (() => { const label = element('label', 'timesheet-field', 'Name'); label.append(name); return label; })(),
      (() => { const label = element('label', 'timesheet-field', 'Duration (s)'); label.append(duration); return label; })(),
      loopLabel, cue, copy, paste,
      (() => { const group = element('span', 'timesheet-zoom'); group.append(element('span', 'muted', 'Zoom'), zoomOut, zoomIn); return group; })());
    return bar;
  }

  function timeline(sheet) {
    const wrap = element('div', 'timesheet');
    const width = Math.max(240, sheet.duration * pixelsPerSecond);
    const ruler = element('div', 'timesheet-ruler');
    ruler.style.width = `${width}px`;
    // One tick per second, a label every five, so a long timeline stays readable when zoomed out.
    const step = pixelsPerSecond >= 40 ? 1 : pixelsPerSecond >= 20 ? 2 : 5;
    for (let time = 0; time <= sheet.duration + 1e-9; time += step) {
      const tick = element('span', 'timesheet-tick', time % 5 === 0 ? `${time}s` : '');
      tick.style.left = `${time * pixelsPerSecond}px`;
      tick.dataset.time = String(time);
      ruler.append(tick);
    }
    ruler.addEventListener('pointerdown', event => {
      const box = ruler.getBoundingClientRect();
      playhead = Math.max(0, Math.min(sheet.duration, (event.clientX - box.left) / pixelsPerSecond));
      render();
    });
    ruler.addEventListener('dblclick', event => {
      const box = ruler.getBoundingClientRect();
      addCue(sheet, (event.clientX - box.left) / pixelsPerSecond);
    });

    const rulerHighlight = element('span', 'timesheet-playhead');
    rulerHighlight.style.left = `${playhead * pixelsPerSecond}px`;
    ruler.append(rulerHighlight);

    const body = element('div', 'timesheet-body');
    const rows = element('div', 'timesheet-rows');
    sheet.tracks.forEach((track, index) => {
      const row = element('div', 'timesheet-track');
      row.dataset.trackId = track.id;
      const head = element('div', 'timesheet-track-head');
      const name = document.createElement('input');
      name.type = 'text'; name.value = track.name; name.setAttribute('aria-label', `Track ${index + 1} name`);
      name.addEventListener('change', () => change(next => {
        const target = next.timesheets.find(item => item.id === sheet.id);
        target.tracks.find(item => item.id === track.id).name = name.value.trim() || track.name;
      }, 'Track renamed'));
      head.style.borderLeftColor = TIMESHEET_TRACK_COLORS[index % TIMESHEET_TRACK_COLORS.length];
      head.append(element('span', 'timesheet-track-number', String(index + 1)), name);
      if (sheet.tracks.length > 1) {
        const drop = element('button', 'timesheet-track-remove', '\u00d7');
        drop.type = 'button'; drop.title = 'Remove this track';
        drop.addEventListener('click', () => {
          if (sheet.cues.some(cue => cue.trackId === track.id)) {
            status('Move or delete this track\'s cues first', true);
            return;
          }
          change(next => {
            const target = next.timesheets.find(item => item.id === sheet.id);
            target.tracks = target.tracks.filter(item => item.id !== track.id);
          }, 'Track removed');
        });
        head.append(drop);
      }
      const lane = element('div', 'timesheet-lane');
      lane.style.width = `${width}px`;
      lane.dataset.trackId = track.id;
      lane.addEventListener('click', event => {
        if (event.target !== lane) return;
        setSelection([]); rangeAnchor = null;
        render(); nodes.root.focus({ preventScroll: true });
      });
      for (const cue of sheet.cues.filter(item => item.trackId === track.id)) lane.append(cueBlock(sheet, cue));
      row.append(head, lane);
      rows.append(row);
    });
    const addTrack = element('button', 'timesheet-add-track', '+ Track');
    addTrack.type = 'button';
    addTrack.disabled = sheet.tracks.length >= TIMESHEET_LIMITS.tracks;
    addTrack.addEventListener('click', () => change(next => {
      const target = next.timesheets.find(item => item.id === sheet.id);
      // The id was `track_<index>_<cue count>`, so after removing a middle track the next one
      // reused an index that was still in the sheet and the save was refused (silently). Ids are
      // unique, not positional.
      const index = target.tracks.length;
      target.tracks.push({ id: newId('track'), name: `Track ${index + 1}` });
    }, 'Track added'));
    body.append(rows, addTrack);
    wrap.append(ruler, body);
    wrap.style.setProperty('--timesheet-width', `${width}px`);
    // The lanes draw their five-second gridlines from the same scale the cues use.
    wrap.style.setProperty('--timesheet-zoom', String(pixelsPerSecond));
    return wrap;
  }

  function cueCard(cue) {
    const block = element('button', 'timesheet-cue');
    block.type = 'button';
    block.dataset.cueId = cue.id;
    block.style.left = `${cue.time * pixelsPerSecond}px`;
    block.append(element('span', 'timesheet-cue-name', cue.name),
      element('span', 'timesheet-cue-time', clock(cue.time)),
      element('span', 'timesheet-cue-actions', `${cue.actions.length} action${cue.actions.length === 1 ? '' : 's'}`));
    return block;
  }

  function cueBlock(sheet, cue) {
    const block = cueCard(cue);
    block.style.borderColor = TIMESHEET_TRACK_COLORS[Math.max(0, sheet.tracks.findIndex(track => track.id === cue.trackId)) % TIMESHEET_TRACK_COLORS.length];
    block.classList.toggle('selected', selectedCues.has(cue.id));
    block.setAttribute('aria-pressed', String(selectedCues.has(cue.id)));
    block.title = `${cue.name} at ${seconds(cue.time)} — double-click to edit its actions, drag to move`;
    block.addEventListener('click', event => {
      event.stopPropagation();
      selectCue(sheet, cue, event); render();
      nodes.root.focus({ preventScroll: true });
    });
    block.addEventListener('dblclick', event => { event.stopPropagation(); editAction(sheet, cue, null, null); });
    block.addEventListener('contextmenu', event => {
      event.preventDefault(); event.stopPropagation();
      if (!selectedCues.has(cue.id)) selectCue(sheet, cue);
      selectedCue = cue.id; render();
      const multiple = selectedCues.size > 1;
      const items = [
        { label: 'Edit actions', disabled: multiple, run: () => editAction(sheet, cue, null, null) },
        { label: 'Move to playhead', disabled: multiple, run: () => patchCue(sheet, cue.id, { time: Math.round(playhead * 10) / 10 }, 'Cue moved') },
        { label: multiple ? 'Copy cues' : 'Copy cue', hint: 'Ctrl/Cmd+C', run: () => copyCues(sheet) },
        { label: 'Paste cue', hint: 'Ctrl/Cmd+V', disabled: !cueClipboard, run: () => pasteCue(sheet) },
        { label: 'Duplicate', run: () => insertCues(sheet, chosenCues(sheet), [...selectedCues], 'Cues duplicated beside source') },
        { separator: true },
        { label: multiple ? 'Delete cues' : 'Delete cue', danger: true, run: () => removeCues(sheet) },
      ];
      if (contextMenu) contextMenu(event, items);
      else items.forEach(() => {});
    });
    // A group shares one clamped time/track delta, so its spacing survives a drag.
    block.addEventListener('pointerdown', event => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      if (!selectedCues.has(cue.id)) selectCue(sheet, cue);
      const moving = chosenCues(sheet);
      const blocks = [...nodes.root.querySelectorAll('.timesheet-cue')].filter(item => selectedCues.has(item.dataset.cueId));
      const startX = event.clientX, startY = event.clientY;
      const indices = moving.map(item => sheet.tracks.findIndex(track => track.id === item.trackId));
      let delta = 0, trackDelta = 0, moved = false;
      block.setPointerCapture(event.pointerId);
      const move = moveEvent => {
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;
        if (!moved && Math.abs(dx) <= 3 && Math.abs(dy) <= 3) return;
        moved = true;
        delta = Math.max(-Math.min(...moving.map(item => item.time)),
          Math.min(sheet.duration - Math.max(...moving.map(item => item.time)), Math.round(dx / pixelsPerSecond * 20) / 20));
        if (Math.abs(dy) > 12) {
          const row = document.elementsFromPoint(moveEvent.clientX, moveEvent.clientY)
            .find(node => node.classList?.contains('timesheet-lane'));
          if (row?.dataset.trackId) {
            const requested = sheet.tracks.findIndex(track => track.id === row.dataset.trackId) -
              sheet.tracks.findIndex(track => track.id === cue.trackId);
            trackDelta = Math.max(-Math.min(...indices), Math.min(sheet.tracks.length - 1 - Math.max(...indices), requested));
          }
        }
        for (const item of blocks) {
          const source = moving.find(cue2 => cue2.id === item.dataset.cueId);
          const time = Math.round((source.time + delta) * 1e9) / 1e9;
          item.style.left = `${time * pixelsPerSecond}px`;
          item.querySelector('.timesheet-cue-time').textContent = clock(time);
          item.classList.toggle('dragging', true);
        }
      };
      const finish = cancelled => {
        block.removeEventListener('pointermove', move);
        block.removeEventListener('pointerup', up);
        block.removeEventListener('pointercancel', cancel);
        if (!moved) return;
        suppressClick = true;
        if (cancelled) { render(); return; }
        try {
          change(next => {
            const target = next.timesheets.find(item => item.id === sheet.id);
            moving.forEach((source, index) => {
              const item = target.cues.find(cue2 => cue2.id === source.id);
              item.time = Math.round((source.time + delta) * 1e9) / 1e9;
              item.trackId = target.tracks[indices[index] + trackDelta].id;
            });
          }, moving.length === 1 ? 'Cue moved' : `${moving.length} cues moved`);
        } catch (error) {
          status(`Cues could not be moved: ${error.message}`, true);
          render();
        }
      };
      const up = () => finish(false), cancel = () => finish(true);
      block.addEventListener('pointermove', move);
      block.addEventListener('pointerup', up);
      block.addEventListener('pointercancel', cancel);
    });
    return block;
  }

  function inspector(sheet) {
    const cue = sheet.cues.find(item => item.id === selectedCue);
    const panel = element('div', 'timesheet-inspector');
    if (selectedCues.size > 1) {
      const remove = element('button', 'danger', 'Delete cues');
      remove.type = 'button'; remove.addEventListener('click', () => removeCues(sheet));
      panel.append(element('h3', '', `${selectedCues.size} cues selected`),
        element('p', 'muted', 'Drag any selected cue to move the group. Copy, paste, duplicate and delete act on the whole selection.'),
        remove);
      return panel;
    }
    if (!cue) {
      panel.append(element('p', 'muted', 'Select a cue to edit it; Ctrl/Cmd-click toggles cues, Shift-click selects a range, Ctrl/Cmd+A selects all. Double-click the ruler to add a cue. '
        + 'Cue actions are ordinary visual-script actions: set a variable, move an object, play a sound, start another timeline.'));
      return panel;
    }
    const heading = element('h3', '', `Cue: ${cue.name}`);
    const fields = element('div', 'timesheet-cue-fields');
    const name = document.createElement('input');
    name.type = 'text'; name.value = cue.name; name.setAttribute('aria-label', 'Cue name');
    name.addEventListener('change', () => patchCue(sheet, cue.id, { name: name.value.trim() || cue.name }, 'Cue renamed'));
    const time = document.createElement('input');
    time.type = 'number'; time.min = 0; time.max = sheet.duration; time.step = '.1'; time.value = cue.time;
    time.setAttribute('aria-label', 'Cue time in seconds');
    time.addEventListener('change', () => patchCue(sheet, cue.id,
      { time: Math.max(0, Math.min(sheet.duration, Number(time.value) || 0)) }, 'Cue time changed'));
    const track = document.createElement('select');
    track.setAttribute('aria-label', 'Cue track');
    for (const item of sheet.tracks) {
      const option = document.createElement('option');
      option.value = item.id; option.textContent = item.name; option.selected = item.id === cue.trackId;
      track.append(option);
    }
    track.addEventListener('change', () => patchCue(sheet, cue.id, { trackId: track.value }, 'Cue moved to another track'));
    const owner = document.createElement('select');
    owner.setAttribute('aria-label', 'Cue target object');
    const none = document.createElement('option');
    none.value = ''; none.textContent = 'No object (This object is unavailable)'; none.selected = !cue.ownerId;
    owner.append(none);
    const objects = commandContext(cue.ownerId).entities || [];
    for (const [id, label] of objects) {
      const option = document.createElement('option');
      option.value = id; option.textContent = label; option.selected = id === cue.ownerId;
      owner.append(option);
    }
    // A cue can name an object the map no longer has; without an option for it the select would
    // fall back to its first entry and quietly claim the cue targets nothing.
    if (cue.ownerId && !objects.some(([id]) => id === cue.ownerId)) {
      const missing = document.createElement('option');
      missing.value = cue.ownerId; missing.textContent = `${cue.ownerId} (not in this layout)`; missing.selected = true;
      owner.append(missing);
    }
    owner.addEventListener('change', () => patchCue(sheet, cue.id, { ownerId: owner.value || null },
      owner.value ? 'Cue target set' : 'Cue target cleared'));
    const field = (label, node) => { const wrapper = element('label', 'timesheet-field', label); wrapper.append(node); return wrapper; };
    fields.append(field('Name', name), field('At (s)', time), field('Track', track), field('Object', owner));

    const list = element('div', 'timesheet-actions');
    if (!cue.actions.length) list.append(element('p', 'muted', 'No actions yet. Add one to say what happens at this moment.'));
    cue.actions.forEach((action, index) => {
      const row = commandRow(action, labels, id => (commandContext(cue.ownerId).entities || []).find(([value]) => value === id)?.[1] || id,
        () => editAction(sheet, cue, action, index),
        { waypointName: commandContext(cue.ownerId).waypointName });
      const removeButton = element('button', 'timesheet-action-remove', '\u00d7');
      removeButton.type = 'button'; removeButton.title = 'Remove this action';
      removeButton.addEventListener('click', () => change(next => {
        const target = next.timesheets.find(item => item.id === sheet.id);
        const line = target.cues.find(item => item.id === cue.id);
        line.actions = line.actions.filter((item, at) => at !== index);
      }, 'Cue action removed'));
      const wrapper = element('div', 'timesheet-action-row');
      wrapper.append(row, removeButton);
      list.append(wrapper);
    });
    const add = element('button', 'primary', '+ Action at this cue');
    add.type = 'button'; add.addEventListener('click', () => editAction(sheet, cue, null, null));
    const remove = element('button', 'danger', 'Delete cue');
    remove.type = 'button'; remove.addEventListener('click', () => removeCues(sheet));
    panel.append(heading, fields, list, (() => {
      const row = element('div', 'button-row'); row.append(add, remove); return row;
    })());
    return panel;
  }

  return {
    render,
    handleClipboardKey,
    /** The panel is rebuilt from the project, so `refresh` is the same thing said plainly. */
    refresh: render,
    select(id) { selectedId = id; setSelection([]); rangeAnchor = null; render(); },
    /** Which timeline the panel is showing, so an outside list can mark it. */
    selectedId: () => current()?.id ?? null,
    /** Creates a timeline and opens it. The Project tree makes its own rows with this. */
    add(name) {
      const sheet = { id: newId('timesheet'), name: name || `Timesheet ${timesheets().length + 1}`,
        duration: 30, loop: false, tracks: [createTrack(0)], cues: [] };
      selectedId = sheet.id; selectedCue = null;
      change(next => { (next.timesheets ||= []).push(sheet); }, `Timesheet "${sheet.name}" added`);
      return sheet.id;
    },
    /** Deletes a timeline, asking first: the panel's own Delete button goes through here too. */
    remove(id) {
      const sheet = timesheets().find(item => item.id === id);
      if (sheet) deleteTimesheet(sheet);
    },
    rename(id, name) {
      const sheet = timesheets().find(item => item.id === id);
      const clean = String(name ?? '').trim();
      if (!sheet || !clean || clean === sheet.name) return false;
      patchSheet(sheet, { name: clean.slice(0, TIMESHEET_LIMITS.name) }, `Timeline renamed to "${clean}"`);
      return true;
    },
  };
}
