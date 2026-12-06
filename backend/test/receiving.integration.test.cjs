const assert = require('node:assert/strict');
const { test } = require('node:test');
require('./test-database.cjs').prepareTestEnvironment();
const { catalogFixture } = require('./catalog-fixture.cjs');
const { businessDate, addDays } = require('../dist/src/inventory/expiry.js');

test('Atomic purchase receiving and source linkage', async (t) => {
  const f = await catalogFixture(t);
  const { ADMIN: admin, STORE_MANAGER: manager, STAFF: staff } = f.cookies;
  const category = await f.fixture('category', {
    code: f.code(),
    name: 'Food',
    createdAt: new Date(),
  });
  const unit = await f.fixture('unit', { code: f.code(), name: 'Piece' });
  const product = await f.fixture('product', {
    sku: f.code(),
    name: 'Received milk',
    categoryId: category.id,
    baseUnitId: unit.id,
    purchaseUnitId: unit.id,
    purchaseToBaseRatio: 12,
    trackExpiry: true,
    createdAt: new Date(),
  });
  const today = businessDate();
  // Expiry tracking retired: purchase lines carry no expiry date, even for a legacy tracked product.
  const payload = (locationId = f.storeA.id, extra = {}) => ({
    locationId,
    orderedAt: new Date().toISOString(),
    items: [{ productId: product.id, purchaseQuantity: '2', unitCost: '25', ...extra }],
  });
  async function draft(data = payload(), cookie = manager) {
    const r = await f.create('/purchases', 'purchaseOrder', cookie, data);
    assert.equal(r.status, 201);
    return r.body;
  }
  const receive = (id, cookie = manager) =>
    f.request(`/purchases/${id}/receive`, cookie, 'POST', {});
  let received;
  await t.test(
    'Receipt converts purchase cost to base cost, rounds, generates lot and updates inventory view',
    async () => {
      const order = await draft();
      received = order;
      await f.prisma.product.update({
        where: { id: product.id },
        data: { purchaseToBaseRatio: 6 },
      });
      const r = await receive(order.id);
      assert.equal(r.status, 201);
      const body = await r.json();
      assert.equal(body.status, 'RECEIVED');
      assert.ok(body.receivedAt);
      const lots = await f.prisma.inventoryLot.findMany({
        where: { purchaseOrderItemId: order.items[0].id },
      });
      assert.equal(lots.length, 1);
      assert.equal(lots[0].quantityOnHand.toString(), '24');
      assert.equal(lots[0].unitCost.toString(), '2.08');
      assert.equal(lots[0].expiryDate, null);
      assert.equal(lots[0].quarantinedAt, null);
      assert.equal(lots[0].lotNumber, body.items[0].lotNumber);
      assert.ok(lots[0].lotNumber.startsWith('LOT-'));
      const rows = await (await f.request(`/inventory?locationId=${f.storeA.id}`, manager)).json();
      assert.equal(Number(rows.items.find((r) => r.productId === product.id).currentQuantity), 24);
    },
  );
  await t.test('Received orders cannot be received twice, edited or cancelled', async () => {
    const r = await receive(received.id);
    assert.equal(r.status, 409);
    assert.equal((await r.json()).code, 'PURCHASE_ALREADY_RECEIVED');
    assert.equal(
      (await f.request(`/purchases/${received.id}`, manager, 'PATCH', payload())).status,
      409,
    );
    // A received purchase is only cancelled with a reason, request key and revision (adjustment document).
    const cancel = await f.request(`/purchases/${received.id}/cancel`, manager, 'POST', {});
    assert.equal(cancel.status, 400);
    assert.equal((await cancel.json()).code, 'REASON_REQUIRED');
    // Deleting a received purchase only hides it; its lines and lots stay.
    const hidden = await f.request(`/purchases/${received.id}`, manager, 'DELETE');
    assert.equal(hidden.status, 200);
    assert.equal((await hidden.json()).mode, 'SOFT');
    assert.equal(await f.prisma.purchaseOrderItem.count({ where: { purchaseOrderId: received.id } }), received.items.length);
    await assert.rejects(
      f.prisma.purchaseOrderItem.delete({ where: { id: received.items[0].id } }),
    );
  });
  await t.test('Expiry dates are rejected on drafts; a failing second line rolls back every lot write', async () => {
    for (const date of [addDays(today, 20), addDays(today, -1)]) {
      const r = await f.request('/purchases', manager, 'POST', payload(f.storeA.id, { expiryDate: date }));
      assert.equal(r.status, 400);
      assert.equal((await r.json()).code, 'EXPIRY_TRACKING_RETIRED');
    }

    const order = await draft();
    const first = order.items[0];
    await f.prisma.purchaseOrderItem.update({
      where: { id: first.id },
      data: { id: '00000000-0000-4000-8000-000000000001' },
    });
    await f.prisma.purchaseOrderItem.create({
      data: {
        id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        purchaseOrderId: order.id,
        productId: product.id,
        purchaseQuantity: 1,
        baseQuantity: 6,
        unitCost: 0,
        costPending: true,
        lineTotal: 0,
      },
    });
    assert.equal((await receive(order.id)).status, 400);
    assert.equal(
      await f.prisma.inventoryLot.count({
        where: { purchaseOrderItem: { purchaseOrderId: order.id } },
      }),
      0,
    );
    assert.equal(
      (await f.prisma.purchaseOrder.findUnique({ where: { id: order.id } })).status,
      'DRAFT',
    );
  });
  await t.test('Concurrent receipts accept exactly one and never duplicate lots', async () => {
    const order = await draft();
    const results = await Promise.all([receive(order.id), receive(order.id)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
    assert.equal(
      await f.prisma.inventoryLot.count({ where: { purchaseOrderItemId: order.items[0].id } }),
      1,
    );
  });
  await t.test(
    'Staff and foreign stores cannot receive; discontinued products preserve outstanding orders',
    async () => {
      const other = await draft(payload(f.storeB.id), admin);
      assert.equal((await receive(other.id)).status, 404);
      assert.equal((await receive(other.id, staff)).status, 403);
      const cancelled = await draft();
      await f.request(`/purchases/${cancelled.id}/cancel`, manager, 'POST', {});
      assert.equal((await receive(cancelled.id)).status, 409);
      await f.prisma.product.update({ where: { id: product.id }, data: { isActive: false } });
      assert.equal((await receive(other.id, admin)).status, 201);
      assert.equal(await f.prisma.inventoryLot.count({ where: { purchaseOrderItemId: other.items[0].id } }), 1);
    },
  );
});
