import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFormattedComment, commentText } from '../public/comment-format.js';

/**
 * The formatter only needs four DOM calls, so the test brings its own tiny document rather than a
 * browser: what matters is which elements a comment turns into, and that no text becomes markup.
 */
function fakeDocument() {
  const make = (tag, text) => ({
    tag, text: text ?? '', children: [], style: {},
    append(...nodes) { for (const node of nodes) this.children.push(node); },
    get innerHTML() {
      return this.children.map(child => child.tag === '#text' ? child.text
        : `<${child.tag}>${child.innerHTML}</${child.tag}>`).join('');
    },
  });
  return {
    createElement: tag => make(tag),
    createTextNode: text => make('#text', text),
  };
}

function render(source) {
  const previous = globalThis.document;
  globalThis.document = fakeDocument();
  try {
    const root = globalThis.document.createElement('div');
    appendFormattedComment(root, source);
    return root.innerHTML;
  } finally { globalThis.document = previous; }
}

test('the manual\'s comment tags become elements', () => {
  assert.equal(render('[b]bold[/b]'), '<strong>bold</strong>');
  assert.equal(render('[i]a[/i] [u]b[/u] [s]c[/s]'), '<em>a</em> <u>b</u> <s>c</s>');
  assert.equal(render('[code]x = 1[/code]'), '<code>x = 1</code>');
  assert.equal(render('[h2]Title[/h2]'), '<h2>Title</h2>');
  assert.equal(render('[small]a[/small][mark]b[/mark]'), '<small>a</small><mark>b</mark>');
  assert.equal(render('H[sub]2[/sub]O'), 'H<sub>2</sub>O');
  assert.equal(render('n[sup]2[/sup]'), 'n<sup>2</sup>');
});

test('an item list is one list with one item per tag', () => {
  assert.equal(render('[item]one[item]two'), '<ul><li>one</li><li>two</li></ul>');
});

test('a comment is text, never markup', () => {
  // The formatter builds nodes, so a pasted tag stays a tag in the text and nothing executes.
  assert.equal(render('<img src=x onerror=alert(1)>'), '<img src=x onerror=alert(1)>');
  assert.equal(render('[script]alert(1)[/script]'), '[script]alert(1)[/script]');
});

test('a stray closing tag stays as written, and nested tags close by name', () => {
  assert.equal(render('[/b] text'), '[/b] text');
  assert.equal(render('[b]a[i]b[/i]c[/b]'), '<strong>a<em>b</em>c</strong>');
});

test('the plain text of a comment has no tags in it', () => {
  assert.equal(commentText('[b]bold[/b] and [i]italic[/i]'), 'bold and italic');
});
