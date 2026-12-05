const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
require('./test-database.cjs').prepareTestEnvironment();
const { catalogFixture } = require('./catalog-fixture.cjs');

// BUG-PAY-01 (QA 2026-12-05): a counter payment stuck in REVIEW_REQUIRED without an invoice kept its
// stock reserved and blocked the register, and nobody could close it. Rows are inserted directly;
// no Sandbox request is made.
test('Store manager or admin closes a reviewed counter payment and returns its goods to stock', async (t) => {
  const f = await catalogFixture(t);
  const { ADMIN: admin, STORE_MANAGER: manager, STAFF: staff } = f.cookies;
  const [adminId, managerId, staffId] = f.ids.user;
  const unit = await f.fixture('unit', { code: f.code(), name: 'Piece', allowFraction: false });
  const product = await f.fixture('product', { sku: f.code(), name: `Review ${f.code()}`, baseUnitId: unit.id, purchaseUnitId: unit.id, createdAt: new Date() });
  const lot = await f.fixture('inventoryLot', { locationId: f.storeA.id, productId: product.id, lotNumber: f.code(), quantityOnHand: 10,
    unitCost: 3000, receivedDate: new Date('2026-11-01'), createdAt: new Date() });
  const pay = async (data) => {
    const row = await f.prisma.payment.create({ data: {
      id: randomUUID(), requestId: randomUUID(), requestHash: '0'.repeat(64), provider: 'ZALOPAY', amount: 15000,
      snapshot: { lines: [] }, status: 'REVIEW_REQUIRED', locationId: f.storeA.id, userId: staffId, ...data } });
    await f.prisma.paymentReservation.create({ data: { paymentId: row.id, lotId: lot.id, quantity: 2 } });
    return row;
  };
  const resolve = (id, body, cookie = manager) => f.request(`/payments/zalopay/${id}/resolve`, cookie, 'POST', body);
  const reason = 'Khách đổi ý, đã hoàn tiền tại quầy';

  await t.test('staff cannot close it; a reason is required', async () => {
    const row = await pay({});
    assert.equal((await resolve(row.id, { reason }, staff)).status, 403);
    assert.equal((await resolve(row.id, {})).status, 400);
    assert.equal((await resolve(row.id, { reason: 'abc' })).status, 400);
    assert.equal((await f.prisma.payment.findUnique({ where: { id: row.id } })).status, 'REVIEW_REQUIRED');
  });

  await t.test('closing releases the reservation and records reason and actor', async () => {
    const row = await pay({ paidAt: new Date(), transId: '79' + String(Date.now()).slice(-10) });
    const response = await resolve(row.id, { reason });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.status, 'CANCELLED');
    assert.equal(body.paid, true);
    assert.equal(body.resolution.reason, reason);
    assert.equal(await f.prisma.paymentReservation.count({ where: { paymentId: row.id } }), 0);
    const stored = await f.prisma.payment.findUnique({ where: { id: row.id } });
    assert.equal(stored.status, 'CANCELLED');
    assert.ok(stored.paidAt, 'payment evidence is kept');
    assert.equal(stored.snapshot.resolution.reason, reason);
    // It shows in the ledger and cannot be closed twice.
    const ledger = await (await f.request(`/payments/zalopay/history?locationId=${f.storeA.id}`, admin)).json();
    assert.equal(ledger.items.find((r) => r.id === row.id).resolution.reason, reason);
    assert.equal((await resolve(row.id, { reason })).status, 409);
  });

  await t.test('only payments under review without an invoice, inside the manager store', async () => {
    const pending = await pay({ status: 'PENDING', userId: managerId });
    assert.equal((await resolve(pending.id, { reason })).status, 409);
    assert.equal(await f.prisma.paymentReservation.count({ where: { paymentId: pending.id } }), 1);
    const other = await pay({ locationId: f.storeB.id, userId: adminId });
    assert.equal((await resolve(other.id, { reason })).status, 404);
    assert.equal((await resolve(other.id, { reason }, admin)).status, 201);
  });
});
