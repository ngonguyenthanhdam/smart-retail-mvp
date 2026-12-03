require('./load-ts.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { operationRowMeta, pageCount } = require('../src/lib/row-number.ts');

test('STT continues across pages using the server page size', () => {
  assert.equal(operationRowMeta(1, 20, 0).rowNumber, 1);
  assert.equal(operationRowMeta(1, 20, 19).rowNumber, 20);
  assert.equal(operationRowMeta(2, 20, 0).rowNumber, 21);
  assert.equal(operationRowMeta(3, 10, 2).rowNumber, 23);
  assert.deepEqual(operationRowMeta(2, 25, 4), { index: 4, page: 2, pageSize: 25, rowNumber: 30 });
});

test('STT rejects invalid pagination metadata instead of guessing', () => {
  for (const [page, size, index] of [[0, 20, 0], [1, 0, 0], [1, 20, -1], [1.5, 20, 0]])
    assert.throws(() => operationRowMeta(page, size, index), RangeError);
});

test('page count follows the server page size, not a hard-coded 20', () => {
  assert.equal(pageCount(0, 20), 1);
  assert.equal(pageCount(23, 10), 3);
  assert.equal(pageCount(441, 20), 23);
  assert.equal(pageCount(441, 50), 9);
});
