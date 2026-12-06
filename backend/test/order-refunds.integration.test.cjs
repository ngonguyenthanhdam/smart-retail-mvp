const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { test } = require('node:test');
require('./test-database.cjs').prepareTestEnvironment();
const { catalogFixture } = require('./catalog-fixture.cjs');
const { businessDate, addDays } = require('../dist/src/inventory/expiry.js');

// Online-order cancellation and ZaloPay Sandbox refunds (2026-12-06):
// - after the customer asks to cancel, staff and manager have one action: CONFIRM_CANCEL; fulfilment steps are refused;
// - staff cannot cancel an order the customer did not ask to cancel; the manager can; ADMIN only reads;
// - a verified ZaloPay payment of a cancelled order is refunded automatically, exactly once per attempt,
//   retried on refusal and closable by the manager after MAX attempts; counter (POS) sales are never refunded;
// - a normal wallet payment no longer shows a transient "needs review" step.
test('Online order cancellation with ZaloPay refunds', async (t) => {
  const f = await catalogFixture(t);
  const { ADMIN: admin, STORE_MANAGER: manager, STAFF: staff } = f.cookies;
  const { ZaloPayGateway } = require('../dist/src/payments/zalopay-gateway');
  const { ZaloPayService } = require('../dist/src/payments/zalopay.service');
  const { MAX_REFUND_ATTEMPTS } = require('../dist/src/payments/order-refunds');
  const gateway = f.app.get(ZaloPayGateway);
  const wallet = f.app.get(ZaloPayService);
  const today = businessDate();
  const unit = await f.fixture('unit', { code: f.code(), name: 'Hộp', allowFraction: false });
  const product = async (price) => {
    const row = await f.fixture('product', { sku: f.code(), name: f.code(), baseUnitId: unit.id, purchaseUnitId: unit.id, createdAt: new Date() });
    await f.fixture('storeProduct', { locationId: f.storeA.id, productId: row.id, sellingPrice: price });
    await f.fixture('inventoryLot', { locationId: f.storeA.id, productId: row.id, lotNumber: f.code(), quantityOnHand: 20, unitCost: '10000',
      receivedDate: new Date(addDays(today, -1)), createdAt: new Date() });
    return row;
  };
  const json = async (r) => ({ status: r.status, body: await r.json().catch(() => null) });
  const call = async (path, cookie, method = 'GET', body) => json(await f.request(path, cookie, method, body));
  const password = randomBytes(12).toString('hex');
  const reg = await f.request('/auth/register', null, 'POST', { fullName: 'Khách Hoàn Tiền', email: `refund.${f.code()}@example.test`,
    phone: '0912345678', password, confirmPassword: password });
  const customer = (await reg.json()).id;
  f.ids.user.push(customer);
  const alice = reg.headers.get('set-cookie').split(';')[0];
  const act = (id, cookie, action, version, extra = {}) => call(`/orders/${id}/status`, cookie, 'PATCH', { action, expectedVersion: version, ...extra });

  // ZaloPay Sandbox double: payments succeed; refunds follow `refundMode`.
  t.mock.getter(gateway, 'enabled', () => true);
  t.mock.getter(gateway, 'appId', () => 'mock');
  t.mock.method(gateway, 'create', async () => ({ return_code: 1, sub_return_code: 1, order_url: 'https://sbgateway.zalopay.vn/openinapp?order=1' }));
  let reply;
  t.mock.method(gateway, 'status', async (action) => (action === 'cancel' ? { return_code: 1, sub_return_code: 0 } : reply));
  const sent = [];
  const queried = [];
  let refundMode = 'processing';
  let queryMode = 'success';
  t.mock.method(gateway, 'refund', async (input) => {
    sent.push(input);
    if (refundMode === 'lost') throw new TypeError('fetch failed (reply lost)');
    if (refundMode === 'refused') return { return_code: 2, sub_return_code: -14, return_message: 'REFUND_AMOUNT_INVALID' };
    return { return_code: 3, sub_return_code: 1, refund_id: '880000000001' };
  });
  t.mock.method(gateway, 'queryRefund', async (mRefundId) => {
    queried.push(mRefundId);
    if (queryMode === 'notfound') return { return_code: 2, sub_return_code: -101 };
    if (queryMode === 'processing') return { return_code: 3, sub_return_code: -1 };
    return { return_code: 1, sub_return_code: 1, refund_id: '880000000001' };
  });
  /** One background loop pass with everything due now. */
  const tick = async () => {
    await f.prisma.$executeRawUnsafe("UPDATE payment_refunds SET next_check = 'epoch' WHERE status IN ('PENDING','PROCESSING')");
    await wallet.tick();
  };
  const refunds = (orderId) => f.prisma.$queryRawUnsafe('SELECT * FROM payment_refunds WHERE customer_order_id = $1::uuid', orderId);
  const events = async (orderId) => (await f.prisma.customerOrderEvent.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } })).map((e) => e.action);
  let receipt = 990000000000001;
  /** A ZaloPay order placed and paid by the customer (verified by the background loop). */
  async function paidOrder(extra = {}) {
    const p = await product('39500');
    const placed = await call('/orders', alice, 'POST', { requestId: randomUUID(), storeId: f.storeA.id, fulfillmentMethod: 'PICKUP',
      paymentMethod: 'ZALOPAY', items: [{ productId: p.id, quantity: '1' }], ...extra });
    assert.equal(placed.status, 201, JSON.stringify(placed.body));
    const paying = await call(`/orders/${placed.body.id}/payments`, alice, 'POST', { requestId: randomUUID() });
    reply = { return_code: 1, sub_return_code: 1, amount: 39500, zp_trans_id: String(receipt++) };
    await f.prisma.payment.update({ where: { id: paying.body.payment.id }, data: { nextCheck: new Date(0) } });
    await wallet.tick();
    const order = (await call(`/orders/${placed.body.id}`, manager)).body;
    assert.equal(order.paymentStatus, 'PAID');
    return order;
  }

  await t.test('A normal wallet payment goes straight to PAID (no transient review step)', async () => {
    const order = await paidOrder();
    const actions = await events(order.id);
    assert.ok(actions.includes('PAYMENT_PAID'), actions.join());
    assert.equal(actions.includes('PAYMENT_REVIEW_REQUIRED'), false, actions.join());
  });

  await t.test('Staff cannot cancel on their own; the manager can; ADMIN has no actions', async () => {
    const order = await paidOrder();
    assert.equal((await call(`/orders/${order.id}`, staff)).body.actions.includes('CANCEL'), false);
    assert.ok((await call(`/orders/${order.id}`, manager)).body.actions.includes('CANCEL'));
    assert.deepEqual((await call(`/orders/${order.id}`, admin)).body.actions, []);
    assert.equal((await act(order.id, staff, 'CANCEL', order.version, { reason: 'Hết hàng' })).body.code, 'MANAGER_REQUIRED');
    assert.equal((await act(order.id, admin, 'CANCEL', order.version, { reason: 'Hết hàng' })).body.code, 'ADMIN_READ_ONLY');
    assert.equal((await act(order.id, staff, 'CONFIRM_CANCEL', order.version)).body.code, 'NO_CANCEL_REQUEST');
  });

  await t.test('Customer request: fulfilment is refused, one confirmation refunds the wallet exactly once', async () => {
    let order = await paidOrder();
    order = (await act(order.id, staff, 'CONFIRM', order.version)).body;
    assert.equal(order.fulfillmentStatus, 'CONFIRMED');
    // Still cancellable after the store confirmed (until delivery starts / handover).
    const requested = await call(`/orders/${order.id}/cancel`, alice, 'POST', { reason: 'Đặt nhầm' });
    assert.ok(requested.body.cancelRequestedAt);
    for (const cookie of [staff, manager]) {
      order = (await call(`/orders/${order.id}`, cookie)).body;
      assert.deepEqual(order.actions, ['CONFIRM_CANCEL', 'NOTE']);
      for (const step of ['READY', 'HANDOVER'])
        assert.equal((await act(order.id, cookie, step, order.version)).body.code, 'CANCEL_REQUESTED', step);
    }
    const done = await act(order.id, staff, 'CONFIRM_CANCEL', order.version);
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.deepEqual([done.body.status, done.body.paymentStatus], ['CANCELLED', 'REFUNDING']);
    assert.equal(done.body.cancelReason, 'CUSTOMER: Đặt nhầm');
    assert.equal((await act(order.id, staff, 'CONFIRM_CANCEL', order.version)).status, 200, 'a repeated click is a no-op');
    assert.equal(await f.prisma.customerOrderHold.count({ where: { orderId: order.id } }), 0, 'goods back in stock');
    const before = sent.length;
    await tick();
    const [row] = await refunds(order.id);
    assert.equal(sent.length, before + 1);
    const call1 = sent[sent.length - 1];
    assert.equal(call1.amount, 39500);
    assert.match(call1.mRefundId, /^\d{6}_mock_[0-9a-f]{16}1$/);
    assert.equal(call1.zpTransId, (await f.prisma.payment.findFirstOrThrow({ where: { customerOrderId: order.id, status: 'PAID' } })).transId);
    assert.equal(row.status, 'PROCESSING');
    await tick();
    const mine = (await call(`/orders/${order.id}`, alice)).body;
    assert.equal(mine.paymentStatus, 'REFUNDED');
    assert.equal(mine.refund.status, 'SUCCEEDED');
    assert.equal(mine.refund.amount, 39500);
    assert.equal(mine.refund.lastError, null);
    assert.equal(sent.length, before + 1, 'never sent twice');
    const actions = await events(order.id);
    assert.ok(['CANCEL_REQUESTED', 'CANCEL_CONFIRMED', 'PAYMENT_REFUNDING', 'PAYMENT_REFUNDED'].every((a) => actions.includes(a)), actions.join());
    await tick();
    assert.equal(sent.length, before + 1);
  });

  await t.test('Delivery: no customer cancel once delivery started; a manager cancel refunds automatically', async () => {
    let order = await paidOrder({ fulfillmentMethod: 'DELIVERY', contactName: 'Lê Văn B', contactPhone: '0912345678',
      deliveryAddress: '12 Nguyễn Huệ, Quận 1, TP.HCM' });
    order = (await act(order.id, staff, 'CONFIRM', order.version)).body;
    order = (await act(order.id, staff, 'DISPATCH', order.version)).body;
    assert.equal((await call(`/orders/${order.id}/cancel`, alice, 'POST', {})).body.code, 'ORDER_IN_DELIVERY');
    const cancelled = await act(order.id, manager, 'CANCEL', order.version, { reason: 'Không giao được' });
    assert.deepEqual([cancelled.body.status, cancelled.body.paymentStatus], ['CANCELLED', 'REFUNDING']);
    await tick();
    await tick();
    assert.equal((await call(`/orders/${order.id}`, alice)).body.paymentStatus, 'REFUNDED');
  });

  await t.test('A lost reply is resolved by query_refund; a never-received refund is sent again', async () => {
    let order = await paidOrder();
    await call(`/orders/${order.id}/cancel`, alice, 'POST', {});
    order = (await call(`/orders/${order.id}`, staff)).body;
    await act(order.id, staff, 'CONFIRM_CANCEL', order.version);
    const before = sent.length;
    refundMode = 'lost';
    await tick();
    assert.equal((await refunds(order.id))[0].status, 'PROCESSING', 'm_refund_id kept before the call');
    refundMode = 'processing';
    await tick();
    assert.equal(sent.length, before + 1, 'resolved by query, not resent');
    assert.equal((await call(`/orders/${order.id}`, staff)).body.paymentStatus, 'REFUNDED');

    let other = await paidOrder();
    await call(`/orders/${other.id}/cancel`, alice, 'POST', {});
    other = (await call(`/orders/${other.id}`, staff)).body;
    await act(other.id, staff, 'CONFIRM_CANCEL', other.version);
    refundMode = 'lost';
    await tick();
    queryMode = 'notfound';
    refundMode = 'processing';
    await tick(); // query: ZaloPay never got it -> PENDING
    await tick(); // second attempt with a new m_refund_id
    queryMode = 'success';
    await tick();
    const [row] = await refunds(other.id);
    assert.equal(row.status, 'SUCCEEDED');
    assert.equal(row.attempts, 2);
    assert.notEqual(sent.at(-1).mRefundId, sent.at(-2).mRefundId);
  });

  await t.test('Refused refunds stop after the attempt limit; only the manager retries', async () => {
    let order = await paidOrder();
    order = (await act(order.id, manager, 'CANCEL', order.version, { reason: 'Hết hàng' })).body;
    refundMode = 'refused';
    for (let i = 0; i < MAX_REFUND_ATTEMPTS; i++) await tick();
    const [row] = await refunds(order.id);
    assert.equal(row.status, 'FAILED');
    assert.match(row.last_error, /-14/);
    order = (await call(`/orders/${order.id}`, manager)).body;
    assert.equal(order.paymentStatus, 'REFUND_FAILED');
    assert.deepEqual(order.actions, ['RETRY_REFUND', 'NOTE']);
    assert.equal((await call(`/orders/${order.id}`, alice)).body.refund.lastError, null, 'provider detail stays internal');
    assert.ok((await call('/orders?view=attention', manager)).body.items.some((o) => o.id === order.id));
    assert.equal((await act(order.id, staff, 'RETRY_REFUND', order.version)).body.code, 'MANAGER_REQUIRED');
    refundMode = 'processing';
    const retried = await act(order.id, manager, 'RETRY_REFUND', order.version);
    assert.equal(retried.body.paymentStatus, 'REFUNDING');
    await tick();
    await tick();
    assert.equal((await call(`/orders/${order.id}`, alice)).body.paymentStatus, 'REFUNDED');
    assert.ok((await events(order.id)).includes('REFUND_RETRY'));
  });

  await t.test('Counter (POS) ZaloPay sales are never refunded by this flow', async () => {
    const count = Number((await f.prisma.$queryRawUnsafe('SELECT count(*)::int AS n FROM payment_refunds r JOIN payments p ON p.id = r.payment_id WHERE p.customer_order_id IS NULL'))[0].n);
    assert.equal(count, 0);
  });
});
