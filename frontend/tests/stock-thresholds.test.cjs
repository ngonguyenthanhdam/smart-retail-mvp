const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./load-ts.cjs');
const { isValidThresholdPair, newThresholdDefaults } = require('../src/lib/stock-thresholds.ts');

test('Threshold contract: whole units with 0 <= minimum < safety stock', () => {
  for (const [min, safety] of [['0', '1'], ['5', '10'], ['5.0000', '10.0000']]) assert.equal(isValidThresholdPair(min, safety), true);
  for (const [min, safety] of [['0', '0'], ['5', '5'], ['10', '5'], ['2.5', '6'], ['-1', '3'], ['', '3'], [null, '3']])
    assert.equal(isValidThresholdPair(min, safety), false, `${min}/${safety}`);
});
test('New configurations never pre-fill 0/0 or a legacy pair outside the contract', () => {
  assert.deepEqual(newThresholdDefaults('0.0000', '0.0000'), { minStockLevel: '5', safetyStock: '10' });
  assert.deepEqual(newThresholdDefaults('7', '3'), { minStockLevel: '5', safetyStock: '10' });
  assert.deepEqual(newThresholdDefaults(undefined, undefined), { minStockLevel: '5', safetyStock: '10' });
  assert.deepEqual(newThresholdDefaults('2.0000', '6.0000'), { minStockLevel: '2', safetyStock: '6' });
});
