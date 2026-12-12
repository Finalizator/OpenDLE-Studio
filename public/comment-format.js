/**
 * Comments in the event sheet, formatted the way the manual's sheet formats them.
 *
 * The manual's comments accept a small BBCode subset — bold, italic, underline, strike, code,
 * headings, small, mark, subscript, superscript and item lists. It is rendered here as DOM nodes
 * rather than HTML: a comment is text a person types, and a formatter that assigns `innerHTML`
 * would turn a pasted `<img onerror=…>` into something the editor runs.
 */

const TAGS = {
  b: 'strong', i: 'em', u: 'u', s: 's', code: 'code', small: 'small', mark: 'mark',
  sub: 'sub', sup: 'sup', h1: 'h1', h2: 'h2', h3: 'h3', h4: 'h4',
};
const ITEM = 'item';

/** Appends `text` to `parent`, turning the manual's tags into elements and leaving the rest alone. */
export function appendFormattedComment(parent, text) {
  const source = String(text ?? '');
  const stack = [], lists = new Map();
  let cursor = 0;
  // Where the next node goes: inside the innermost open tag, or at the root.
  const current = () => stack.at(-1)?.element || parent;
  const appendText = value => {
    if (!value) return;
    current().append(document.createTextNode(value));
  };
  while (cursor < source.length) {
    const open = source.indexOf('[', cursor);
    if (open < 0) { appendText(source.slice(cursor)); break; }
    appendText(source.slice(cursor, open));
    const close = source.indexOf(']', open);
    if (close < 0) { appendText(source.slice(open)); break; }
    const token = source.slice(open + 1, close).trim().toLowerCase();
    if (token.startsWith('/')) {
      // A closing tag pops only what it opened: a stray [/b] in prose stays as written.
      const name = token.slice(1);
      const index = stack.findLastIndex(entry => entry.name === name);
      if (index < 0) appendText(source.slice(open, close + 1));
      else { stack.length = index; }
    } else if (TAGS[token]) {
      const element = document.createElement(TAGS[token]);
      current().append(element);
      stack.push({ name: token, element });
    } else if (token === ITEM) {
      // `[item]` starts a bullet; the next one starts another. A list is created once per depth,
      // so consecutive items share it and a nested list gets its own.
      while (stack.at(-1)?.name === 'li') stack.pop();
      let list = lists.get(stack.length);
      if (!list) {
        list = document.createElement('ul');
        current().append(list);
        lists.set(stack.length, list);
      }
      const item = document.createElement('li');
      list.append(item);
      stack.push({ name: 'li', element: item });
    } else {
      appendText(source.slice(open, close + 1));
    }
    cursor = close + 1;
  }
  return parent;
}

/** The plain text of a comment, for a tooltip or a search: the tags are not part of the words. */
export function commentText(text) {
  return String(text ?? '').replace(/\[(\/?)(b|i|u|s|code|small|mark|sub|sup|h[1-4]|item)\]/gi, '');
}
