const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Prisma } = require('../dist/generated/prisma/client.js');
const rules = require('../dist/src/replenishment/replenishment-rules.js');

const d = (v) => new Prisma.Decimal(v);
const str = (v) => (v === null ? null : v.toFixed());

test('Monthly rule R=100: S >= R adds 10 units, S < R subtracts 10 with floor 0', () => {
  const expected = { 100: '110', 80: '70', 60: '50', 40: '30', 20: '10', 10: '0', 5: '0', 0: '0' };
  for (const [sold, base] of Object.entries(expected)) {
    const result = rules.monthlyBase(100, sold);
    assert.equal(str(result.base), base, `S=${sold}`);
    assert.equal(result.rule, Number(sold) >= 100 ? 'INCREASE' : 'DECREASE');
  }
  // Opening stock lets S exceed R: still the S + 10 branch; 10 is units, not percent.
  assert.equal(str(rules.monthlyBase(100, 110).base), '120');
  assert.equal(str(rules.monthlyBase(1000, 1000).base), '1010');
  // Base units: 2 cartons x 24 received, 50 sold.
  assert.equal(str(rules.monthlyBase(48, 50).base), '60');
  // Weighed goods keep 4-decimal precision.
  assert.equal(str(rules.monthlyBase('12.5', '12.75').base), '22.75');
  // R = 0 (including sales from opening stock) or an empty month: no monthly basis.
  assert.deepEqual(rules.monthlyBase(0, 30), { rule: 'NO_RECEIPTS', base: null });
  assert.deepEqual(rules.monthlyBase(0, 0), { rule: 'NO_RECEIPTS', base: null });
});

test('Threshold rule 5/10 triggers at C <= min and orders up to safety minus incoming', () => {
  const cases = [[5, 0, '5'], [3, 0, '7'], [0, 0, '10'], [3, 4, '3'], [3, 7, '0'], [6, 0, '0']];
  for (const [c, i, t] of cases) assert.equal(rules.thresholdNeed(5, 10, c, i).toFixed(), t, `C=${c} I=${i}`);
  // min = 0 is valid: 0/1 with C = 0 and no incoming needs 1.
  assert.equal(rules.thresholdNeed(0, 1, 0, 0).toFixed(), '1');
  assert.equal(rules.thresholdNeed(0, 1, 1, 0).toFixed(), '0');
  assert.equal(rules.thresholdNeed(5, 10, '4.5', 0).toFixed(), '5.5');
});

test('Combined need takes the larger basis once and subtracts incoming once', () => {
  const t = rules.thresholdNeed(5, 10, 3, 4);
  assert.equal(t.toFixed(), '3');
  const both = rules.combinedNeed({ monthlyBase: d(70), receivedSincePeriodStart: 0, incoming: 4, threshold: t });
  assert.equal(both.monthlyRemaining.toFixed(), '66');
  assert.equal(both.final.toFixed(), '66');
  // After the 66 is approved (I = 70) and after it is received (R since start = 66, I = 4): no revival.
  assert.equal(rules.combinedNeed({ monthlyBase: d(70), receivedSincePeriodStart: 0, incoming: 70, threshold: 0 }).final.toFixed(), '0');
  assert.equal(rules.combinedNeed({ monthlyBase: d(70), receivedSincePeriodStart: 66, incoming: 4, threshold: 0 }).final.toFixed(), '0');
  // A cancelled approved order reopens only the missing part.
  assert.equal(rules.combinedNeed({ monthlyBase: d(70), receivedSincePeriodStart: 30, incoming: 4, threshold: 0 }).final.toFixed(), '36');
  // Threshold dominates when larger; no monthly basis uses threshold only.
  assert.equal(rules.combinedNeed({ monthlyBase: d(2), receivedSincePeriodStart: 0, incoming: 0, threshold: d(7) }).final.toFixed(), '7');
  assert.equal(rules.combinedNeed({ monthlyBase: null, receivedSincePeriodStart: 0, incoming: 0, threshold: d(7) }).final.toFixed(), '7');
  // Forecast is a reference candidate only; it is never added to the rules.
  assert.equal(rules.combinedNeed({ monthlyBase: null, receivedSincePeriodStart: 0, incoming: 0, threshold: d(7), forecast: d(5) }).final.toFixed(), '7');
});

test('Rounding by unit and threshold validation contract', () => {
  assert.equal(rules.roundForUnit(d('2.1'), false).toFixed(), '3');
  assert.equal(rules.roundForUnit(d('2.12345'), true).toFixed(), '2.1235');
  for (const ok of [[0, 1], [5, 10], ['5', '10'], [0, 10]]) assert.doesNotThrow(() => rules.assertThresholdPair(...ok));
  for (const bad of [[0, 0], [5, 5], [10, 5], ['2.5', 10], [5, '10.5'], [-1, 10], [null, 10]])
    assert.throws(() => rules.assertThresholdPair(...bad), (e) => e.getResponse().code === 'INVALID_STOCK_THRESHOLD');
  for (const bad of ['-1', '1.5', 'abc', '', 1.25, -3, null, undefined, {}])
    assert.throws(() => rules.thresholdValue(bad, 'Minimum stock'), (e) => e.getStatus() === 400);
  assert.equal(rules.thresholdValue('7', 'x').toFixed(), '7');
  assert.equal(rules.thresholdValue(0, 'x').toFixed(), '0');
  assert.deepEqual(Object.fromEntries(Object.entries(rules.effectiveDefaults(0, 0)).map(([k, v]) => [k, v.toFixed()])),
    { minStockLevel: '5', safetyStock: '10' });
  assert.deepEqual(Object.fromEntries(Object.entries(rules.effectiveDefaults(2, 5)).map(([k, v]) => [k, v.toFixed()])),
    { minStockLevel: '2', safetyStock: '5' });
});

test('Closed calendar months use Asia/Ho_Chi_Minh half-open boundaries', () => {
  const last = rules.vnPeriods(new Date('2026-11-30T16:59:59.999Z')); // 30/11 23:59:59.999 VN
  assert.equal(last.current.key, '2026-11-01');
  assert.equal(last.closed.key, '2026-10-01');
  const first = rules.vnPeriods(new Date('2026-11-30T17:00:00.000Z')); // 01/12 00:00 VN
  assert.equal(first.current.key, '2026-12-01');
  assert.equal(first.closed.key, '2026-11-01');
  assert.equal(first.closed.start.toISOString(), '2026-10-31T17:00:00.000Z');
  assert.equal(first.closed.end.toISOString(), '2026-11-30T17:00:00.000Z');
  const january = rules.vnPeriods(new Date('2027-01-10T03:00:00Z'));
  assert.equal(january.closed.key, '2026-12-01');
  assert.equal(january.closed.end.toISOString(), '2026-12-31T17:00:00.000Z');
});
