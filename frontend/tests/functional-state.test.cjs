const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./load-ts.cjs');
const { grossDifference } = require('../src/lib/price-risk.ts');
const storage = require('../src/lib/session-storage.ts');
test('Gross price comparisons require compatible units and real values', () => {
  assert.equal(grossDifference(19500, 10000).difference, 9500);
  assert.equal(grossDifference(19500, 220000, 10).difference, -2500);
  for (const value of [null, undefined, '', 'abc']) assert.equal(grossDifference(19500, value), null);
  assert.equal(grossDifference(19500, 22000, 0), null);
});
test('Session state isolates accounts/routes/store, clears on logout, tolerates corrupt storage', () => {
  const entries = new Map();
  global.sessionStorage = { getItem: (k) => entries.get(k) ?? null, setItem: (k,v) => entries.set(k,v), removeItem: (k) => entries.delete(k),
    key: (i) => [...entries.keys()][i] ?? null, get length() { return entries.size; } };
  const a = storage.uiSessionKey('a','ADMIN','','/dashboard','filters');
  const b = storage.uiSessionKey('b','STAFF','store1','/dashboard','filters');
  storage.writeUiSession(a, { locationId: 'store1' });
  assert.deepEqual(storage.readUiSession(a, {}), { locationId: 'store1' });
  assert.deepEqual(storage.readUiSession(b, {}), {});
  entries.set(b, 'invalid'); assert.deepEqual(storage.readUiSession(b, {}), {});
  entries.set('unrelated','keep'); storage.clearUiSession();
  assert.equal(entries.size, 1); assert.equal(entries.get('unrelated'), 'keep');
  delete global.sessionStorage; assert.deepEqual(storage.readUiSession(a, {}), {});
});
