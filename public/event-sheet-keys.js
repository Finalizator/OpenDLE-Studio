/**
 * The event sheet's keyboard layer: row selection, the editing shortcuts, find, bookmarks and text
 * size — the behaviours the manual describes for Construct's sheet, on this card-based one.
 *
 * The shortcuts drive the controls the sheet already shows rather than re-implementing them: `C`
 * presses the rule's own "Add condition", `D` its Enabled checkbox, `Y` its condition-logic select.
 * That keeps one implementation of each edit, and a shortcut that misbehaves is reproducible by
 * clicking the control it pressed.
 *
 * Everything here is editor state, never project data: the selection, the bookmarks and the text
 * size live in this module and in `localStorage`, so opening a project on another machine does not
 * carry a stranger's bookmarks with it.
 */

import { eventBranch } from '/shared/events.js';

const BOOKMARKS_KEY = 'opendle.events.bookmarks';
const SCALE_KEY = 'opendle.events.scale';
const MIN_SCALE = 0.75, MAX_SCALE = 1.8;

const readBookmarks = () => {
  try { return new Set(JSON.parse(localStorage.getItem(BOOKMARKS_KEY) || '[]')); }
  catch { return new Set(); }
};
const readScale = () => {
  const stored = Number(localStorage.getItem(SCALE_KEY));
  return Number.isFinite(stored) && stored >= MIN_SCALE && stored <= MAX_SCALE ? stored : 1;
};

export function installEventSheetKeys(deps) {
  const { panel, edit, render, addElseEvent, invertConditionAt } = deps;
  if (!panel) return null;
  const bookmarks = readBookmarks();
  let selected = null, findHits = [], findIndex = 0;
  // What the selection was, so it can be put back on the row the next render builds: every edit
  // rebuilds the sheet, and a keyboard user should not have to find their place again.
  let lastSelection = null;
  let scale = readScale();

  const sheet = () => panel.querySelector('#event-list') || panel;
  // The list takes focus so the arrow keys reach it after a click on a row that is not a button.
  const list = sheet();
  if (list) list.tabIndex = 0;
  const rows = () => [...sheet().querySelectorAll('.event-card, .script-command, .script-group-heading, .event-comment')]
    .filter(row => row.offsetParent !== null);
  const cardOf = node => node?.closest?.('.event-card') || (node?.dataset?.eventId ? node : null);
  const eventIdOf = node => cardOf(node)?.dataset.eventId || null;
  const labelInput = (card, text) => [...card.querySelectorAll('label')]
    .find(label => label.textContent.trim().startsWith(text))?.querySelector('input');
  const logicSelect = card => [...card.querySelectorAll('select')]
    .find(select => [...select.options].some(option => option.textContent.includes('AND')));

  /** Marks the selection, and scrolls it into view without taking the scrollbar's focus. */
  function select(node) {
    if (!node) return;
    selected?.classList.remove('row-selected');
    selected = node;
    lastSelection = { eventId: eventIdOf(node), kind: node.dataset.dragKind || 'event',
      index: node.dataset.dragIndex, text: node.textContent.slice(0, 60) };
    node.classList.add('row-selected');
    node.scrollIntoView({ block: 'nearest' });
    list?.focus({ preventScroll: true });
  }
  const selectedCard = () => cardOf(selected);
  const step = direction => {
    const list = rows();
    if (!list.length) return;
    const at = selected ? list.indexOf(selected) : -1;
    const next = at < 0 ? (direction > 0 ? 0 : list.length - 1) : Math.min(list.length - 1, Math.max(0, at + direction));
    select(list[next]);
  };

  function applyScale() {
    sheet().style.setProperty('--event-scale', String(scale));
  }
  function changeScale(delta) {
    scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round((scale + delta) * 100) / 100));
    localStorage.setItem(SCALE_KEY, String(scale));
    applyScale();
  }

  /** Bookmarks are per event id and survive a reload; the class is what marks a rule in the sheet. */
  function decorateBookmarks() {
    for (const card of sheet().querySelectorAll('.event-card'))
      card.classList.toggle('bookmarked', bookmarks.has(card.dataset.eventId));
    renderBookmarks();
    restoreSelection();
  }

  /**
   * The list of bookmarks, kept in the sheet's chrome.
   *
   * `F2` marks a rule and `Ctrl+F2` walks the marks, but a flat walk has no overview, so the list
   * names every bookmarked rule of the sheet being shown and jumps to one on a click. It is built
   * from the cards the sheet has just rendered, which means a bookmark of a rule in another sheet
   * stays stored — the ids are per project, and a rule is only listed where it is drawn.
   */
  function renderBookmarks() {
    const box = panel.querySelector('#event-bookmarks');
    if (!box) return;
    const showing = [...sheet().querySelectorAll('.event-card')].filter(card => bookmarks.has(card.dataset.eventId));
    box.querySelector('summary').textContent = `Bookmarks (${showing.length})`;
    const list = box.querySelector('.bookmark-list');
    list.textContent = '';
    if (!showing.length) {
      const empty = document.createElement('p');
      empty.className = 'bookmark-empty';
      empty.textContent = 'Nothing bookmarked here — select a rule and press F2.';
      list.append(empty);
      return;
    }
    for (const card of showing) {
      const row = document.createElement('div');
      row.className = 'bookmark-row';
      const jump = document.createElement('button');
      jump.type = 'button';
      jump.className = 'bookmark-jump';
      // The rule's own name is in its options, which may be collapsed; the input still exists.
      const name = [...card.querySelectorAll('label')]
        .find(label => label.textContent.trim().startsWith('Rule name'))?.querySelector('input')?.value;
      // The summary's first span is the drag grip, so the rule's number and scope is the last one.
      const label = [...card.querySelectorAll('summary span')].at(-1)?.textContent.trim() || 'Rule';
      jump.textContent = `${label}${name ? ` · ${name}` : ''}`;
      jump.addEventListener('click', () => { select(card); card.open = false; });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'bookmark-remove';
      remove.textContent = '×';
      remove.title = 'Remove this bookmark';
      remove.setAttribute('aria-label', 'Remove this bookmark');
      remove.addEventListener('click', () => {
        bookmarks.delete(card.dataset.eventId);
        localStorage.setItem(BOOKMARKS_KEY, JSON.stringify([...bookmarks]));
        decorateBookmarks();
        status('Bookmark removed');
      });
      row.append(jump, remove);
      list.append(row);
    }
  }
  /** Puts the selection back on the row a re-render replaced. */
  function restoreSelection() {
    if (!lastSelection) return;
    const cards = [...sheet().querySelectorAll('.event-card')];
    const card = lastSelection.eventId ? cards.find(item => item.dataset.eventId === lastSelection.eventId) : null;
    let node = card || null;
    if (card && lastSelection.kind === 'condition')
      node = card.querySelector(`.event-conditions .script-command[data-drag-index="${lastSelection.index}"]`) || card;
    if (card && lastSelection.kind === 'action')
      node = [...card.querySelectorAll('.event-actions .script-command')][Number(lastSelection.index) || 0] || card;
    if (!node) return;
    selected = node;
    node.classList.add('row-selected');
  }
  function toggleBookmark() {
    const id = eventIdOf(selected);
    if (!id) return;
    if (bookmarks.has(id)) bookmarks.delete(id); else bookmarks.add(id);
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify([...bookmarks]));
    decorateBookmarks();
    status(bookmarks.has(id) ? 'Bookmarked' : 'Bookmark removed');
  }
  function jumpBookmark(direction) {
    const cards = [...sheet().querySelectorAll('.event-card')].filter(card => bookmarks.has(card.dataset.eventId));
    if (!cards.length) { status('No bookmarks in this sheet'); return; }
    const at = cards.indexOf(selectedCard());
    const next = at < 0 ? (direction > 0 ? 0 : cards.length - 1) : (at + direction + cards.length) % cards.length;
    select(cards[next]);
  }

  /** Find: highlights every match in the sheet and walks through them with Enter. */
  function find(query) {
    findHits = [];
    findIndex = 0;
    for (const row of sheet().querySelectorAll('.event-card, .script-command, .event-comment')) {
      const hit = Boolean(query) && row.textContent.toLowerCase().includes(query.toLowerCase());
      row.classList.toggle('find-hit', hit);
      if (hit && row.matches('.event-card, .event-comment')) findHits.push(row);
    }
    if (!findHits.length) return;
    select(findHits[0]);
    status(`${findHits.length} match${findHits.length === 1 ? '' : 'es'} for "${query}"`);
  }
  function nextHit() {
    if (!findHits.length) return;
    findIndex = (findIndex + 1) % findHits.length;
    select(findHits[findIndex]);
  }

  function status(message) {
    const target = panel.querySelector('#sheet-status');
    if (target) target.textContent = message;
  }

  /**
   * `Ctrl+Right` makes a rule a sub-event of the one above it; `Ctrl+Left` lifts it back out.
   *
   * A rule's branch has to stay contiguous and parent-first, which is how the storage is read, so
   * the branch is removed from the list and re-inserted after its new parent's own branch rather
   * than left where it was.
   */
  function indent(direction) {
    const id = eventIdOf(selected);
    if (!id) return;
    edit(next => {
      const event = next.events.find(item => item.id === id);
      if (!event) throw new Error('Select a rule first');
      const branch = eventBranch(next.events, id);
      const branchOrder = next.events.filter(item => branch.has(item.id));
      const rest = next.events.filter(item => !branch.has(item.id));
      const sameChain = item => item.sheetId === event.sheetId && (item.groupId || null) === (event.groupId || null)
        && (item.parentId || null) === (event.parentId || null);
      let anchor = null;
      if (direction > 0) {
        // The previous rule of the same chain, read backwards from this one's place in the list.
        for (let index = next.events.indexOf(event) - 1; index >= 0; index--)
          if (sameChain(next.events[index])) { anchor = next.events[index]; break; }
        if (!anchor) throw new Error('There is no rule above this one to nest it under');
        event.parentId = anchor.id;
      } else {
        if (!event.parentId) throw new Error('This rule is already at the top level');
        anchor = next.events.find(item => item.id === event.parentId);
        delete event.parentId;
      }
      // Re-insert after the anchor's whole branch: a nested rule lives inside its parent's span.
      const anchorBranch = eventBranch(next.events, anchor.id);
      const insertAt = rest.findLastIndex(item => anchorBranch.has(item.id)) + 1;
      next.events = [...rest.slice(0, insertAt), ...branchOrder, ...rest.slice(insertAt)];
    }, direction > 0 ? 'Rule indented' : 'Rule outdented');
  }

  panel.addEventListener('click', event => {
    const row = event.target.closest?.('.event-card, .script-command, .event-comment, .script-group-heading');
    if (row && panel.contains(row)) select(row);
  }, true);

  panel.addEventListener('keydown', event => {
    const target = event.target;
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable;
    const command = event.ctrlKey || event.metaKey;
    // Ctrl+F and Ctrl+wheel work while typing too; everything else is for the sheet itself.
    if (command && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      const field = panel.querySelector('#event-find');
      if (field) field.hidden = false;
      field?.focus();
      field?.select();
      return;
    }
    if (typing) return;
    const card = selectedCard();
    if (command && ['ArrowRight', 'ArrowLeft'].includes(event.key)) {
      event.preventDefault();
      try { indent(event.key === 'ArrowRight' ? 1 : -1); } catch (error) { status(error.message); }
      return;
    }
    switch (event.key) {
      case 'ArrowDown': event.preventDefault(); step(1); return;
      case 'ArrowUp': event.preventDefault(); step(-1); return;
      case 'ArrowLeft': event.preventDefault(); select(card || rows()[0]); return;
      case 'ArrowRight': {
        event.preventDefault();
        const first = card?.querySelector('.script-command');
        if (first) select(first);
        else step(1);
        return;
      }
      case 'Enter':
        event.preventDefault();
        if (selected?.classList.contains('script-command')) selected.click();
        else if (card) card.open = !card.open;
        return;
      case 'F2':
        event.preventDefault();
        if (command) jumpBookmark(event.shiftKey ? -1 : 1); else toggleBookmark();
        return;
      case 'Delete':
      case 'Backspace':
        if (!card) return;
        event.preventDefault();
        card.querySelector('.event-delete')?.click();
        return;
      case 'Escape':
        find('');
        panel.querySelector('#event-find')?.setAttribute('hidden', '');
        return;
      default: break;
    }
    if (command) return;
    const press = (label, scope = card) => {
      if (!scope) return false;
      const control = [...scope.querySelectorAll('button')].find(button => button.textContent.trim() === label);
      control?.click();
      return Boolean(control);
    };
    switch (event.key.toLowerCase()) {
      // The dialogue that adds a condition or an action is the one the rule's own buttons open.
      case 'c': {
        const add = card?.querySelectorAll('.add-script-command')[0];
        if (add) { event.preventDefault(); add.click(); }
        return;
      }
      case 'a': {
        const add = card?.querySelectorAll('.add-script-command')[1];
        if (add) { event.preventDefault(); add.click(); }
        return;
      }
      case 's': if (press('+ Sub-event')) event.preventDefault(); return;
      case 'e': document.getElementById('add-event')?.click(); return;
      case 'g': document.getElementById('add-group')?.click(); return;
      case 'x': {
        const id = eventIdOf(selected);
        if (!id) return;
        event.preventDefault();
        try { addElseEvent(id); } catch (error) { status(error.message); }
        return;
      }
      case 'd': {
        if (!card) return;
        event.preventDefault();
        labelInput(card, 'Enabled')?.click();
        return;
      }
      case 'i': {
        if (!selected?.classList.contains('script-command') || selected.dataset.dragKind !== 'condition') return;
        const id = eventIdOf(selected);
        if (!id) return;
        event.preventDefault();
        try { invertConditionAt(id, Number(selected.dataset.dragIndex || 0)); } catch (error) { status(error.message); }
        return;
      }
      case 'y': {
        if (!card) return;
        const select = logicSelect(card);
        if (!select) return;
        event.preventDefault();
        select.value = select.value === 'or' ? 'and' : 'or';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return;
      }
      case 'v': {
        // The manual's "Add variable": open the project's variable list and put the cursor in its
        // name field, which is where an author who pressed V wants to type.
        const box = document.getElementById('event-variables-box');
        if (!box) return;
        event.preventDefault();
        box.open = true;
        box.querySelector('#event-variables input')?.focus();
        return;
      }
      case 'q': {
        if (!card) return;
        event.preventDefault();
        // The comment lives in the rule's options, which have to be open for a field to take focus.
        const options = card.querySelector('details');
        if (options) options.open = true;
        labelInput(card, 'Comment')?.focus();
        return;
      }
      default: break;
    }
  });

  panel.addEventListener('wheel', event => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    changeScale(event.deltaY < 0 ? .1 : -.1);
  }, { passive: false });

  // The find field is part of the sheet's chrome, so it is created here rather than in index.html.
  const findField = document.createElement('input');
  findField.type = 'search';
  findField.id = 'event-find';
  findField.placeholder = 'Find in events (Ctrl+F, Enter for the next match)';
  findField.setAttribute('aria-label', 'Find in events');
  findField.hidden = true;
  findField.addEventListener('input', () => find(findField.value.trim()));
  findField.addEventListener('keydown', key => {
    if (key.key === 'Enter') { key.preventDefault(); nextHit(); }
    if (key.key === 'Escape') { key.preventDefault(); find(''); findField.hidden = true; }
  });
  panel.prepend(findField);
  const bookmarkBox = document.createElement('details');
  bookmarkBox.id = 'event-bookmarks';
  bookmarkBox.open = true;
  const bookmarkSummary = document.createElement('summary');
  bookmarkSummary.textContent = 'Bookmarks (0)';
  const bookmarkList = document.createElement('div');
  bookmarkList.className = 'bookmark-list';
  bookmarkBox.append(bookmarkSummary, bookmarkList);
  findField.after(bookmarkBox);

  applyScale();
  return { decorateBookmarks, renderBookmarks, select, rows };
}
