const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
require('./test-database.cjs').prepareTestEnvironment();
const { catalogFixture } = require('./catalog-fixture.cjs');

// Prompt 02: read-only filters on GET /payments/zalopay/history. Rows are inserted directly,
// so no Sandbox order, query, IPN or finalization path is exercised or changed here.
test('ZaloPay Sandbox ledger filters keep store scope, cursor paging and the unfiltered contract', async (t) => {
  const f = await catalogFixture(t);
  const { ADMIN: admin, STORE_MANAGER: manager, STAFF: staff } = f.cookies;
  const [, managerId, staffId] = f.ids.user;
  const get = async (query, cookie = admin) => {
    const r = await f.request('/payments/zalopay/history' + (query ? '?' + new URLSearchParams(query) : ''), cookie);
    return { status: r.status, body: r.status === 200 ? await r.json() : null };
  };
  const pay = (data) => f.prisma.payment.create({ data: {
    id: randomUUID(), requestId: randomUUID(), requestHash: '0'.repeat(64), provider: 'ZALOPAY', amount: 1000,
    snapshot: {}, status: 'PENDING', locationId: f.storeA.id, userId: staffId, ...data } });
  // 2026-11-30 VN = [2026-11-29T17:00Z, 2026-11-30T17:00Z).
  const at = (iso) => new Date(iso);
  const sale = await f.fixture('sale', { invoiceNumber: `ZP-${f.code()}`, locationId: f.storeA.id, soldAt: at('2026-11-30T03:00:00Z'),
    subtotal: 1000, totalAmount: 1000, status: 'COMPLETED', paymentMethod: 'ZALOPAY', isSandbox: true, createdBy: staffId, createdAt: new Date() });
  const transId = '77' + String(Date.now()).slice(-10);
  const paid = await pay({ status: 'PAID', transId, paidAt: at('2026-11-30T03:00:00Z'), saleId: sale.id, createdAt: at('2026-11-30T02:59:00Z') });
  const failedEarly = await pay({ status: 'FAILED', createdAt: at('2026-11-29T16:59:59.999Z') }); // 29/11 23:59:59 VN
  const pendingLate = await pay({ status: 'PENDING', createdAt: at('2026-11-30T16:59:59.999Z') }); // 30/11 23:59:59 VN
  const nextDay = await pay({ status: 'EXPIRED', createdAt: at('2026-11-30T17:00:00Z') }); // 01/12 00:00 VN
  const managerOwn = await pay({ status: 'REVIEW_REQUIRED', userId: managerId, createdAt: at('2026-11-30T05:00:00Z') });
  // A PAID row must reference its invoice (payments_check), exactly like a real settled payment.
  const saleB = await f.fixture('sale', { invoiceNumber: `ZP-${f.code()}`, locationId: f.storeB.id, soldAt: at('2026-11-30T06:00:00Z'),
    subtotal: 1000, totalAmount: 1000, status: 'COMPLETED', paymentMethod: 'ZALOPAY', isSandbox: true, createdBy: f.ids.user[0], createdAt: new Date() });
  const storeB = await pay({ status: 'PAID', locationId: f.storeB.id, userId: f.ids.user[0], transId: '78' + String(Date.now()).slice(-10),
    paidAt: new Date(), saleId: saleB.id, createdAt: at('2026-11-30T06:00:00Z') });
  const ids = (body) => body.items.map((row) => row.id);
  const reference = (row) => {
    const d = new Date(row.createdAt.getTime() + 7 * 3600_000).toISOString().slice(2, 10).replaceAll('-', '');
    return d + '_' + row.requestId.replaceAll('-', '');
  };

  await t.test('no filter keeps the existing response shape and scope', async () => {
    const all = await get({ locationId: f.storeA.id });
    assert.equal(all.status, 200);
    assert.deepEqual(Object.keys(all.body).sort(), ['items', 'next']);
    const row = all.body.items.find((r) => r.id === paid.id);
    for (const key of ['id', 'reference', 'amount', 'status', 'createdAt', 'transId', 'saleId', 'locationName', 'saleCode'])
      assert.ok(key in row, key);
    assert.equal(row.saleCode, sale.displayCode);
    // Without any query string the endpoint still answers exactly as before.
    const bare = await get(null, staff);
    assert.equal(bare.status, 200);
    assert.ok(ids(bare.body).includes(paid.id));
  });

  await t.test('status, Vietnam-day range and combined filters run on the server', async () => {
    const day = { locationId: f.storeA.id, from: '2026-11-30', to: '2026-11-30' };
    assert.deepEqual(ids((await get(day)).body).sort(), [paid.id, pendingLate.id, managerOwn.id].sort());
    assert.ok(!ids((await get(day)).body).includes(failedEarly.id));
    assert.ok(!ids((await get(day)).body).includes(nextDay.id));
    assert.deepEqual(ids((await get({ ...day, status: 'PENDING' })).body), [pendingLate.id]);
    assert.deepEqual(ids((await get({ locationId: f.storeA.id, status: 'FAILED' })).body), [failedEarly.id]);
    assert.deepEqual(ids((await get({ locationId: f.storeA.id, from: '2026-12-01' })).body), [nextDay.id]);
    assert.deepEqual(ids((await get({ locationId: f.storeA.id, to: '2026-11-29' })).body), [failedEarly.id]);
  });

  await t.test('search matches request reference, transaction id and invoice code only', async () => {
    const scope = { locationId: f.storeA.id };
    assert.deepEqual(ids((await get({ ...scope, search: reference(paid) })).body), [paid.id]);
    assert.deepEqual(ids((await get({ ...scope, search: paid.requestId })).body), [paid.id]);
    assert.deepEqual(ids((await get({ ...scope, search: transId })).body), [paid.id]);
    assert.deepEqual(ids((await get({ ...scope, search: sale.displayCode.toLowerCase() })).body), [paid.id]);
    assert.deepEqual(ids((await get({ ...scope, search: 'no-such-reference' })).body), []);
  });

  await t.test('store scope and role scope are unchanged', async () => {
    assert.deepEqual(ids((await get({ locationId: f.storeB.id })).body), [storeB.id]);
    assert.equal((await get({ locationId: f.storeB.id }, manager)).status, 403);
    assert.equal((await get({ locationId: f.storeB.id }, staff)).status, 403);
    assert.ok(!ids((await get({ search: storeB.transId }, manager)).body).includes(storeB.id));
    const staffRows = ids((await get({ from: '2026-11-30', to: '2026-11-30' }, staff)).body);
    assert.ok(!staffRows.includes(managerOwn.id), 'staff only see their own requests');
    assert.ok(ids((await get({ from: '2026-11-30', to: '2026-11-30' }, manager)).body).includes(managerOwn.id));
    assert.equal((await f.request('/payments/zalopay/history', null)).status, 401);
  });

  await t.test('invalid filters are rejected', async () => {
    for (const query of [{ status: 'DONE' }, { from: '2026-12-02', to: '2026-12-01' }, { from: '30/11/2026' },
      { cursor: 'not-a-uuid' }, { locationId: 'x' }, { unknown: '1' }])
      assert.equal((await get(query)).status, 400, JSON.stringify(query));
  });

  await t.test('cursor paging over a filtered set returns every row once', async () => {
    const many = [];
    for (let i = 0; i < 30; i++)
      many.push((await pay({ status: 'CANCELLED', createdAt: new Date(Date.UTC(2026, 9, 10, 3, i)) })).id);
    const query = { locationId: f.storeA.id, status: 'CANCELLED' };
    const first = await get(query);
    assert.equal(first.body.items.length, 25);
    assert.ok(first.body.next);
    const second = await get({ ...query, cursor: first.body.next });
    assert.equal(second.body.next, null);
    const seen = [...ids(first.body), ...ids(second.body)];
    assert.equal(new Set(seen).size, seen.length);
    assert.deepEqual(seen.sort(), many.sort());
  });
});
