// #32 – the safe formula language (unit tests; no server needed).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const F = require('../public/formula.js');

test('#32 arithmetic and precedence match JavaScript', () => {
  const v = { Qty: 3, Price: 250, Tax: 0.18 };
  for (const [f, want] of [['Qty * Price', 750], ['Qty * Price * (1 + Tax)', 885], ['2 + 3 * 4', 14], ['(2 + 3) * 4', 20], ['2 ** 3 ** 2', 512], ['-Qty + 10', 7], ['10 % 4', 2], ['Price / 0', '#ERR']])
    assert.equal(F.evaluate(f, v), want, f);
});
test('#32 old JavaScript-style formulas keep working', () => {
  assert.equal(F.evaluate('Math.round(Total / 3)', { Total: 400 }), 133);
  assert.equal(F.evaluate('Math.max(A, B, 7)', { A: 2, B: 9 }), 9);
  assert.equal(F.evaluate('Qty > 10 ? "bulk" : "single"', { Qty: 12 }), 'bulk');
  assert.equal(F.evaluate('Name + " (" + Code + ")"', { Name: 'Asha', Code: 'A1' }), 'Asha (A1)');
});
test('#32 helper functions', () => {
  assert.equal(F.evaluate('ROUND(Total * 1.18, 2)', { Total: 99.99 }), 117.99);
  assert.equal(F.evaluate('IF(Paid, "done", "due")', { Paid: false }), 'due');
  assert.equal(F.evaluate('DAYS(Start, End)', { Start: '2026-01-01', End: '2026-03-01' }), 59);
  assert.equal(F.evaluate('UPPER(LEFT(Name, 3))', { Name: 'asha' }), 'ASH');
  assert.equal(F.evaluate('SUM(A, B, C)', { A: 1, B: '2', C: '' }), 3);
  assert.equal(F.evaluate('ISBLANK(X)', { X: '' }), true);
});
test('#32 empty values behave like 0 in maths, like the old engine', () => {
  assert.equal(F.evaluate('Qty * Price', { Qty: '', Price: 5 }), 0);
});
test('#32 code cannot run: everything outside the language is rejected', () => {
  for (const evil of ['constructor.constructor("return process")()', 'this', 'globalThis.process', 'Qty.constructor', 'require("fs")', 'eval("1")',
    'Math.constructor', '(()=>1)()', 'function(){}', 'a = 1', 'x; y', '`t`', '[1,2]', '{a:1}', 'new Date()', 'process.exit()', 'Math["round"](1)', '__proto__.x'])
    assert.equal(F.evaluate(evil, { Qty: 1, a: 1, x: 1, y: 1 }), '#ERR', evil);
});
test('#32 field values are never looked up on prototypes', () => {
  assert.equal(F.evaluate('toString', {}), '');
  assert.equal(F.evaluate('constructor', {}), '');
});
test('#32 the builder gets readable errors and unknown-field warnings', () => {
  assert.equal(F.check('Qty * Price', ['Qty', 'Price']), null);
  assert.match(F.check('Qty * Prise', ['Qty', 'Price']), /Unknown field: Prise/);
  assert.match(F.check('Qty *', ['Qty']), /ends too early/);
  assert.match(F.check('Math.evil(1)', []), /not available/);
  assert.deepEqual(F.variables('ROUND(Qty * Price, 2)').sort(), ['Price', 'Qty']);
});
