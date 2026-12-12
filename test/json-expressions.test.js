import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject } from '../shared/project.js';
import { evaluateExpression, expressionContext, validateExpression } from '../shared/expressions.js';
import { MAX_JSON_TEXT, isValidJson, jsonPathCount, jsonPathGet, jsonPathHas, jsonPathKeys, parseJsonDocument } from '../shared/json.js';

/**
 * JSON reads, the way a rule uses them: one path at a time, from text the project already holds.
 */
const DOC = '{"shop":{"open":true,"stock":[{"name":"potion","price":5},{"name":"rope","price":12}],"owner":null}}';

test('a path walks objects and array indexes, and reads numbers, text and booleans', () => {
  const document = parseJsonDocument(DOC);
  assert.equal(jsonPathGet(document, 'shop.stock.0.name'), 'potion');
  assert.equal(jsonPathGet(document, 'shop.stock.1.price'), 12);
  assert.equal(jsonPathGet(document, 'shop.open'), 'true');
  assert.equal(jsonPathGet(document, 'shop.owner'), '', 'null reads as empty text, not "null"');
  assert.equal(jsonPathGet(document, ''), '', 'the whole document is not a scalar');
});

test('collections are counted and their keys listed; a missing path answers nothing', () => {
  const document = parseJsonDocument(DOC);
  assert.equal(jsonPathCount(document, 'shop.stock'), 2);
  assert.equal(jsonPathCount(document, 'shop'), 3);
  assert.equal(jsonPathCount(document, 'shop.missing'), 0);
  assert.equal(jsonPathKeys(document, 'shop'), 'open\nstock\nowner');
  assert.equal(jsonPathKeys(document, 'shop.stock'), '', 'an array has no keys');
  assert.equal(jsonPathHas(document, 'shop.stock.1'), true);
  assert.equal(jsonPathHas(document, 'shop.stock.2'), false);
});

test('text that is not JSON is refused with the parser agreeing, and a huge document is refused', () => {
  assert.equal(isValidJson('{"a":1}'), true);
  assert.equal(isValidJson('{oops'), false);
  assert.throws(() => parseJsonDocument('{oops'), /Invalid JSON/);
  assert.throws(() => parseJsonDocument('{'.padEnd(MAX_JSON_TEXT + 1, ' ')), /at most/i);
  assert.throws(() => parseJsonDocument(42), /text of a document/i);
});

test('the expressions read a document held in a variable, and a literal document is checked while editing', () => {
  const project = createProject();
  project.variables.doc = DOC;
  const context = expressionContext(project, {}, { variables: { doc: DOC }, entities: [], projectiles: [] });
  assert.equal(evaluateExpression({ expr: 'jsonget(global("doc"), "shop.stock.0.price")' }, context), 5);
  assert.equal(evaluateExpression({ expr: 'jsoncount(global("doc"), "shop.stock")' }, context), 2);
  assert.equal(evaluateExpression({ expr: 'jsonhas(global("doc"), "shop.open")' }, context), true);
  assert.equal(evaluateExpression({ expr: 'jsonvalid(global("doc"))' }, context), true);
  assert.equal(evaluateExpression({ expr: 'jsonget(global("doc"), "shop.missing")' }, context), '');
  // A literal document is parsed when the rule is written, so a typo is reported in the editor.
  validateExpression({ expr: 'jsonget("{\\"a\\": 1}", "a")' }, context);
  assert.throws(() => validateExpression({ expr: 'jsonget("{a: }", "a")' }, context), /Invalid JSON/);
  assert.throws(() => validateExpression({ expr: 'jsonget(doc_text, "a")' }, { ...context, reference: () => 'no' }),
    (error) => !/literal/i.test(error.message), 'a computed document is allowed');
});
