const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { test } = require('node:test');
require('./test-database.cjs').prepareTestEnvironment();
const bcrypt = require('bcrypt');
const { catalogFixture } = require('./catalog-fixture.cjs');
const { businessDate, addDays } = require('../dist/src/inventory/expiry.js');

test('Customer accounts, store orders (pickup/delivery x cash/ZaloPay), holds and ownership', async (t) => {
  const f = await catalogFixture(t);
  const { ADMIN: admin, STORE_MANAGER: manager, STAFF: staff } = f.cookies;
  const { ZaloPayGateway } = require('../dist/src/payments/zalopay-gateway');
  const { ZaloPayService } = require('../dist/src/payments/zalopay.service');
  const { OrdersService } = require('../dist/src/orders/orders.service');
  const gateway = f.app.get(ZaloPayGateway);
  const wallet = f.app.get(ZaloPayService);
  const orders = f.app.get(OrdersService);
  const today = businessDate();
  const unit = await f.fixture('unit', { code: f.code(), name: 'Hộp', allowFraction: false });
  const kg = await f.fixture('unit', { code: f.code(), name: 'Kg', allowFraction: true });
  async function product(price = '20000', { locationId = f.storeA.id, u = unit, active = true } = {}) {
    const row = await f.fixture('product', {
      sku: f.code(), name: f.code(), baseUnitId: u.id, purchaseUnitId: u.id, isActive: active, createdAt: new Date(),
    });
    await f.fixture('storeProduct', { locationId, productId: row.id, sellingPrice: price });
    return row;
  }
  const lot = (p, qty, cost = '12000', locationId = f.storeA.id) => f.fixture('inventoryLot', {
    locationId, productId: p.id, lotNumber: f.code(), quantityOnHand: qty, unitCost: cost,
    receivedDate: new Date(addDays(today, -1)), createdAt: new Date(),
  });
  const qty = async (l) => Number((await f.prisma.inventoryLot.findUniqueOrThrow({ where: { id: l.id } })).quantityOnHand);
  const holds = (orderId) => f.prisma.customerOrderHold.count({ where: { orderId } });
  const sellable = async (p) => Number((await (await f.request(`/inventory?productId=${p.id}&locationId=${f.storeA.id}`, manager)).json()).items[0].sellableQuantity);
  const salesOf = (p) => f.prisma.saleItem.count({ where: { productId: p.id, sale: { status: 'COMPLETED' } } });
  const metrics = async () => (await (await f.request('/reports/dashboard?locationId=' + f.storeA.id, admin)).json()).metrics;
  const json = async (r) => ({ status: r.status, body: await r.json().catch(() => null) });
  const call = async (path, cookie, method = 'GET', body) => {
    const result = await json(await f.request(path, cookie, method, body));
    if (path === '/sales' && method === 'POST' && result.status === 201) f.ids.sale.push(result.body.id);
    return result;
  };

  async function register(email, fullName = 'Nguyễn Văn A', phone = '0912 345 678') {
    const password = randomBytes(12).toString('hex');
    const r = await f.request('/auth/register', null, 'POST', { fullName, email, phone, password, confirmPassword: password });
    const body = await r.json();
    if (r.status === 201) f.ids.user.push(body.id);
    return { status: r.status, body, cookie: r.headers.get('set-cookie')?.split(';')[0], password };
  }
  const tag = f.code().replace(/_/g, '-');
  const alice = await register(`Alice.${tag}@Example.test`, '  Trần   Thị Alice ');
  const bob = await register(`bob.${tag}@example.test`);

  await t.test('Registration: normalized identity, server-assigned role, duplicate email blocked', async () => {
    assert.equal(alice.status, 201);
    assert.equal(alice.body.role, 'CUSTOMER');
    assert.equal(alice.body.locationId, null);
    assert.equal(alice.body.email, `alice.${tag}@example.test`);
    assert.equal(alice.body.fullName, 'Trần Thị Alice');
    assert.match(alice.body.username, /^alice\.[a-z0-9._-]+$/);
    assert.equal((await register(`ALICE.${tag}@example.TEST`)).body.code, 'EMAIL_TAKEN');
    const smuggled = await f.request('/auth/register', null, 'POST', { fullName: 'X Y', email: `x.${tag}@example.test`, phone: '0912345678', password: 'abcdefgh1', role: 'ADMIN' });
    assert.equal(smuggled.status, 400);
    assert.equal((await f.request('/auth/register', null, 'POST', { fullName: 'X Y', email: 'bad', phone: '0912345678', password: 'abcdefgh1' })).status, 400);
    assert.equal((await f.request('/auth/register', null, 'POST', { fullName: 'X Y', email: `y.${tag}@example.test`, phone: '0912345678', password: 'short' })).status, 400);
    // Phone is required and validated; the confirmation must match and is never stored.
    const bad = async (extra) => (await json(await f.request('/auth/register', null, 'POST',
      { fullName: 'X Y', email: `z.${tag}@example.test`, password: 'abcdefgh1', ...extra }))).body.code;
    assert.equal(await bad({}), 'INVALID_PHONE');
    assert.equal(await bad({ phone: '12345' }), 'INVALID_PHONE');
    assert.equal(await bad({ phone: '0912345678', confirmPassword: 'abcdefgh2' }), 'PASSWORD_MISMATCH');
    assert.equal(await f.prisma.user.count({ where: { email: `z.${tag}@example.test` } }), 0);
    assert.equal(alice.body.phone, '0912345678');
    const login = await f.request('/auth/login', null, 'POST', { identifier: `ALICE.${tag}@EXAMPLE.TEST`, password: alice.password });
    assert.equal(login.status, 200);
    assert.equal((await call('/auth/me', alice.cookie)).body.role, 'CUSTOMER');
    const row = await f.prisma.user.findUniqueOrThrow({ where: { id: alice.body.id }, include: { role: true } });
    assert.equal(row.role.code, 'CUSTOMER');
    assert.equal(row.locationId, null);
    assert.notEqual(row.passwordHash, alice.password);
    assert.equal(row.phone, '0912345678');
    assert.equal('confirmPassword' in row, false);
  });

  await t.test('Customer profile: own name and phone only; legacy accounts without phone still sign in', async () => {
    const updated = await call('/auth/me', bob.cookie, 'PATCH', { fullName: '  Phạm   Bob ', phone: '+84 987 654 321' });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.fullName, 'Phạm Bob');
    assert.equal(updated.body.phone, '0987654321');
    assert.equal((await call('/auth/me', bob.cookie)).body.fullName, 'Phạm Bob');
    assert.equal((await call('/auth/me', alice.cookie)).body.fullName, 'Trần Thị Alice', 'another customer is untouched');
    assert.equal((await call('/auth/me', bob.cookie, 'PATCH', { fullName: 'B', phone: '' })).body.code, 'INVALID_NAME');
    assert.equal((await call('/auth/me', bob.cookie, 'PATCH', { fullName: 'Phạm Bob', phone: '123' })).body.code, 'INVALID_PHONE');
    for (const extra of [{ role: 'ADMIN' }, { email: 'x@example.test' }, { locationId: f.storeA.id }, { id: alice.body.id }])
      assert.equal((await call('/auth/me', bob.cookie, 'PATCH', { fullName: 'Phạm Bob', phone: '', ...extra })).status, 400, JSON.stringify(extra));
    assert.equal((await f.prisma.user.findUniqueOrThrow({ where: { id: bob.body.id }, include: { role: true } })).role.code, 'CUSTOMER');
    for (const cookie of [admin, manager, staff])
      assert.equal((await call('/auth/me', cookie, 'PATCH', { fullName: 'Hacker', phone: '' })).status, 403);
    assert.equal((await call('/auth/me', null, 'PATCH', { fullName: 'Nobody', phone: '' })).status, 401);
    // A customer created before phones existed (phone NULL) signs in and adds a phone later.
    const role = await f.prisma.role.findUniqueOrThrow({ where: { code: 'CUSTOMER' } });
    const password = randomBytes(12).toString('hex');
    const legacy = await f.fixture('user', { username: 'legacy-' + tag, email: `legacy.${tag}@example.test`, fullName: 'Khách Cũ',
      roleId: role.id, passwordHash: await bcrypt.hash(password, 10), createdAt: new Date() });
    const login = await f.request('/auth/login', null, 'POST', { identifier: legacy.email, password });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    assert.equal((await call('/auth/me', cookie)).body.phone, null);
    const added = await call('/auth/me', cookie, 'PATCH', { fullName: 'Khách Cũ', phone: '0356789012' });
    assert.equal(added.body.phone, '0356789012');
    assert.equal((await call('/auth/me', cookie, 'PATCH', { fullName: 'Khách Cũ', phone: '' })).body.phone, null);
  });

  await t.test('CUSTOMER is denied every internal API; staff roles keep their routes', async () => {
    for (const path of ['/reports/dashboard', '/users', '/products', '/inventory', '/sales', '/store-products',
      '/purchases', '/expenses', '/alerts', '/replenishment', '/forecasts/runs', '/forecasts/data', '/locations', '/units',
      '/ai-center/config', '/ai-center/datasets', '/ai-center/chat/sessions', '/ai-center/models', '/ai-center/audit',
      '/payments/zalopay/register', '/payments/zalopay/history', '/forecasts/data/export'])
      assert.equal((await f.request(path, alice.cookie)).status, 403, path);
    for (const [path, method] of [['/sales', 'POST'], ['/payments/zalopay', 'POST'], ['/ai-center/chat/sessions', 'POST'],
      ['/ai-center/datasets', 'POST'], ['/products', 'POST'], ['/users', 'POST']])
      assert.equal((await f.request(path, alice.cookie, method, {})).status, 403, method + path);
    assert.equal((await f.request('/products/images/' + randomUUID() + '.png', alice.cookie)).status, 403);
    assert.equal((await f.request('/orders', null)).status, 401);
    assert.equal((await f.request('/orders', null, 'POST', {})).status, 401);
    assert.equal((await f.request('/shop/stores', null)).status, 200);
    const users = await call('/users?search=' + tag, admin);
    assert.equal(users.body.items.some((u) => u.role === 'CUSTOMER'), false);
    assert.equal((await f.request('/users/' + alice.body.id, admin)).status, 404);
    assert.equal((await f.request('/users/' + alice.body.id, admin, 'PATCH', { isActive: false })).status, 404);
    assert.equal((await f.request('/users', admin, 'POST', { username: 'c' + tag, email: `c.${tag}@example.test`,
      fullName: 'C', role: 'CUSTOMER', password: 'abcdefgh1' })).status, 400);
    for (const cookie of [manager, staff]) assert.equal((await f.request('/inventory', cookie)).status, 200);
    assert.equal((await f.request('/orders', staff, 'POST', {})).status, 403);
  });

  await t.test('Shop projection shows price/availability only and hides inactive products', async () => {
    const p = await product('15000');
    await lot(p, 3);
    const off = await product('9000', { active: false });
    await lot(off, 5);
    const shop = await call(`/shop/products?storeId=${f.storeA.id}&pageSize=100`, null);
    assert.equal(shop.status, 200);
    const item = shop.body.items.find((i) => i.productId === p.id);
    assert.deepEqual(Object.keys(item).sort(), ['available', 'bestSellerRank', 'category', 'categoryId', 'imageKey', 'imagePath', 'maxQuantity', 'name', 'price', 'productId', 'promotion', 'unit']);
    assert.equal(item.price, '15000');
    assert.equal(item.available, true);
    assert.equal(item.maxQuantity, '3');
    assert.equal(shop.body.items.some((i) => i.productId === off.id), false);
    assert.equal(JSON.stringify(shop.body).includes('unitCost'), false);
    assert.equal((await f.request('/shop/products', null)).status, 400);
    assert.equal((await f.request('/shop/images/' + randomUUID() + '.png', null)).status, 404);
  });

  // ---- order helpers
  const place = (cookie, p, extra = {}, quantity = '1') => call('/orders', cookie, 'POST', {
    requestId: randomUUID(), storeId: f.storeA.id, fulfillmentMethod: 'PICKUP', paymentMethod: 'CASH',
    items: [{ productId: p.id, quantity }], ...extra,
  });
  const delivery = { fulfillmentMethod: 'DELIVERY', contactName: 'Lê Văn B', contactPhone: '+84 912 345 678', deliveryAddress: '12 Nguyễn Huệ, Quận 1, TP.HCM' };
  const act = (id, cookie, action, version, extra = {}) => call(`/orders/${id}/status`, cookie, 'PATCH', { action, expectedVersion: version, ...extra });
  async function advance(order, cookie, actions, extra = {}) {
    let current = order;
    for (const action of actions) {
      const r = await act(current.id, cookie, action, current.version, action === 'HANDOVER' ? extra : {});
      assert.equal(r.status, 200, action + ' ' + JSON.stringify(r.body));
      current = r.body;
    }
    return current;
  }

  t.mock.getter(gateway, 'enabled', () => true);
  t.mock.getter(gateway, 'appId', () => 'mock');
  t.mock.method(gateway, 'create', async () => ({ return_code: 1, sub_return_code: 1, order_url: 'https://sbgateway.zalopay.vn/openinapp?order=1' }));
  let reply = { return_code: 3, sub_return_code: 0, is_processing: true };
  let canCancel = true;
  t.mock.method(gateway, 'status', async (action) => action === 'cancel'
    ? { return_code: canCancel ? 1 : 2, sub_return_code: canCancel ? 0 : -403 } : reply);
  // Refunds of cancelled orders are acknowledged but never completed in this file (order-refunds tests cover them).
  t.mock.method(gateway, 'refund', async () => ({ return_code: 3, sub_return_code: 1, refund_id: '1' }));
  t.mock.method(gateway, 'queryRefund', async () => ({ return_code: 3, sub_return_code: -1 }));
  const due = async (paymentId) => {
    await f.prisma.payment.update({ where: { id: paymentId }, data: { nextCheck: new Date(0) } });
    await wallet.tick();
  };
  let receipt = 777000000000001;
  const pay = async (order, cookie = alice.cookie) => {
    const r = await call(`/orders/${order.id}/payments`, cookie, 'POST', { requestId: randomUUID() });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  const verify = async (order) => {
    reply = { return_code: 1, sub_return_code: 1, amount: Number(order.totalAmount), zp_trans_id: String(receipt++) };
    await due(order.payment.id);
    return (await call(`/orders/${order.id}`, alice.cookie)).body;
  };

  await t.test('2x2 matrix: holds until handover, one sale and revenue only at handover', async () => {
    for (const [fulfillment, method] of [['PICKUP', 'CASH'], ['DELIVERY', 'CASH'], ['PICKUP', 'ZALOPAY'], ['DELIVERY', 'ZALOPAY']]) {
      const p = await product('25000');
      const stock = await lot(p, 5);
      const before = await metrics();
      const body = { requestId: randomUUID(), storeId: f.storeA.id, paymentMethod: method, items: [{ productId: p.id, quantity: '2' }],
        expectedTotal: '50000', ...(fulfillment === 'DELIVERY' ? delivery : { fulfillmentMethod: 'PICKUP' }) };
      const placed = await call('/orders', alice.cookie, 'POST', body);
      assert.equal(placed.status, 201, JSON.stringify(placed.body));
      const again = await call('/orders', alice.cookie, 'POST', body);
      assert.equal(again.body.id, placed.body.id, 'retried submit returns the same order');
      assert.equal(await f.prisma.customerOrder.count({ where: { requestId: body.requestId } }), 1);
      let order = placed.body;
      assert.deepEqual([order.status, order.fulfillmentStatus, order.paymentStatus], ['OPEN', 'PLACED', 'UNPAID']);
      if (fulfillment === 'DELIVERY') assert.deepEqual(order.contact, { name: 'Lê Văn B', phone: '0912345678', address: '12 Nguyễn Huệ, Quận 1, TP.HCM' });
      else assert.equal(order.contact, null);
      const me = (await call('/auth/me', alice.cookie)).body;
      assert.deepEqual([me.fullName, me.phone], ['Trần Thị Alice', '0912345678'], 'order contact never rewrites the profile');
      assert.equal(await qty(stock), 5);
      assert.equal(await sellable(p), 3);
      assert.equal(await holds(order.id), 1);
      assert.equal(await salesOf(p), 0);
      if (method === 'ZALOPAY') {
        assert.equal((await act(order.id, staff, 'CONFIRM', order.version)).body.code, 'PAYMENT_REQUIRED');
        order = await pay(order);
        assert.equal(order.paymentStatus, 'PENDING');
        assert.ok(order.payment.qr);
        order = await verify(order);
        assert.equal(order.paymentStatus, 'PAID');
        assert.equal(order.payment.status, 'PAID');
        assert.match(order.payment.transaction, /^••••\d{4}$/);
        assert.equal(order.holdExpiresAt, null);
        assert.equal(await salesOf(p), 0);
        assert.equal(await qty(stock), 5);
        assert.equal(Number((await metrics()).revenue) - Number(before.revenue), 0);
      }
      order = (await call(`/orders/${order.id}`, staff)).body;
      order = await advance(order, staff, fulfillment === 'PICKUP' ? ['CONFIRM', 'READY'] : ['CONFIRM', 'DISPATCH']);
      assert.equal(order.fulfillmentStatus, fulfillment === 'PICKUP' ? 'READY' : 'OUT_FOR_DELIVERY');
      assert.equal(await salesOf(p), 0);
      if (method === 'CASH') {
        assert.equal((await act(order.id, staff, 'HANDOVER', order.version, { cashReceived: '49000' })).body.code, 'CASH_AMOUNT_MISMATCH');
        assert.equal((await act(order.id, staff, 'HANDOVER', order.version)).body.code, 'CASH_AMOUNT_MISMATCH');
      }
      assert.equal((await f.request(`/orders/${order.id}/status`, alice.cookie, 'PATCH', { action: 'HANDOVER', expectedVersion: order.version })).status, 403);
      const handover = { action: 'HANDOVER', expectedVersion: order.version, ...(method === 'CASH' ? { cashReceived: '50000' } : {}) };
      const [first, second] = await Promise.all([
        call(`/orders/${order.id}/status`, staff, 'PATCH', handover),
        call(`/orders/${order.id}/status`, staff, 'PATCH', handover),
      ]);
      assert.equal(first.status, 200, JSON.stringify(first.body));
      assert.equal(second.status, 200, JSON.stringify(second.body));
      const done = (await call(`/orders/${order.id}`, staff)).body;
      assert.deepEqual([done.status, done.fulfillmentStatus, done.paymentStatus], ['COMPLETED', 'HANDED_OVER', 'PAID']);
      assert.ok(done.receipt.invoiceNumber);
      assert.equal(await f.prisma.sale.count({ where: { customerOrder: { id: order.id } } }), 1);
      assert.equal(await salesOf(p), 1);
      assert.equal(await qty(stock), 3);
      assert.equal(await holds(order.id), 0);
      assert.equal(await sellable(p), 3);
      const sale = await f.prisma.sale.findUniqueOrThrow({ where: { id: done.receipt.saleId }, include: { items: true, payment: true } });
      assert.equal(sale.paymentMethod, method);
      assert.equal(sale.totalAmount.toString(), '50000');
      assert.equal(sale.items[0].costOfGoodsSold.toString(), '24000');
      assert.equal(sale.createdBy, (await call('/auth/me', staff)).body.id, 'the handover staff owns the invoice');
      if (method === 'ZALOPAY') assert.equal(sale.payment.customerOrderId, order.id);
      else assert.equal(done.cashCollectedBy, 'STAFF');
      const after = await metrics();
      assert.equal(Number(after.revenue) - Number(before.revenue), 50000);
      assert.equal(after.invoices - before.invoices, 1);
      const late = await call(`/orders/${order.id}/status`, staff, 'PATCH', handover);
      assert.equal(late.status, 200);
      assert.equal(await salesOf(p), 1);
      assert.equal(Number((await metrics()).revenue) - Number(before.revenue), 50000);
      const mine = (await call(`/orders/${order.id}`, alice.cookie)).body;
      assert.equal(mine.receipt.invoiceNumber, done.receipt.invoiceNumber);
      assert.equal('saleId' in mine.receipt, false);
      assert.equal(mine.timeline.some((e) => 'actor' in e), false);
      assert.equal('customer' in mine, false);
    }
  });

  await t.test('Ownership: other customers, other stores and anonymous users are isolated', async () => {
    const p = await product('10000');
    await lot(p, 5);
    const mine = (await place(alice.cookie, p)).body;
    assert.equal((await f.request(`/orders/${mine.id}`, bob.cookie)).status, 404);
    assert.equal((await f.request(`/orders/${mine.id}/cancel`, bob.cookie, 'POST', {})).status, 404);
    assert.equal((await f.request(`/orders/${mine.id}/payments`, bob.cookie, 'POST', { requestId: randomUUID() })).status, 404);
    assert.equal((await f.request(`/orders/${mine.id}`, null)).status, 401);
    assert.equal((await call('/orders', bob.cookie)).body.items.some((o) => o.id === mine.id), false);
    assert.equal((await call('/orders', alice.cookie)).body.items.some((o) => o.id === mine.id), true);
    const roleRow = await f.prisma.role.findUniqueOrThrow({ where: { code: 'STAFF' } });
    const password = randomBytes(12).toString('hex');
    const name = f.code();
    await f.fixture('user', { username: name, email: `${name}@example.test`, fullName: 'Staff B', roleId: roleRow.id,
      locationId: f.storeB.id, passwordHash: await bcrypt.hash(password, 10), createdAt: new Date() });
    const other = (await f.request('/auth/login', null, 'POST', { identifier: name, password })).headers.get('set-cookie').split(';')[0];
    assert.equal((await f.request(`/orders/${mine.id}`, other)).status, 404);
    assert.equal((await act(mine.id, other, 'CONFIRM', mine.version)).status, 404);
    assert.equal((await call('/orders', other)).body.items.some((o) => o.id === mine.id), false);
    assert.equal((await f.request(`/orders?locationId=${f.storeA.id}`, other)).status, 403);
    assert.equal((await f.request(`/orders/${mine.id}`, admin)).status, 200);
    // Rule (2026-12-06): ADMIN reads customer orders only; every store action, NOTE included, is refused.
    assert.equal((await act(mine.id, admin, 'CONFIRM', mine.version)).body.code, 'ADMIN_READ_ONLY');
    assert.equal((await act(mine.id, admin, 'NOTE', mine.version, { reason: 'Ghi chú' })).body.code, 'ADMIN_READ_ONLY');
    assert.deepEqual((await call(`/orders/${mine.id}`, admin)).body.actions, []);
    assert.equal((await f.request('/sales', alice.cookie)).status, 403);
  });

  await t.test('Validation leaves no partial order', async () => {
    const p = await product('8000');
    await lot(p, 2);
    const offline = await product('8000', { active: false });
    await lot(offline, 2);
    const count = () => f.prisma.customerOrder.count({ where: { customerId: alice.body.id } });
    const start = await count();
    const cases = [
      [{ ...delivery, contactPhone: '12345' }, 'INVALID_PHONE'],
      [{ ...delivery, deliveryAddress: 'ngắn' }, 'INVALID_ADDRESS'],
      [{ fulfillmentMethod: 'DELIVERY', contactName: 'Lê B', contactPhone: '0912345678' }, null],
      [{ fulfillmentMethod: 'COURIER' }, null],
      [{ paymentMethod: 'MOMO' }, null],
      [{ items: [] }, null],
      [{ items: [{ productId: p.id, quantity: '0' }] }, null],
      [{ items: [{ productId: p.id, quantity: '1.5' }] }, 'WHOLE_QUANTITY_REQUIRED'],
      [{ items: [{ productId: p.id, quantity: '3' }] }, 'INSUFFICIENT_STOCK'],
      [{ items: [{ productId: offline.id, quantity: '1' }] }, 'PRODUCT_NOT_AVAILABLE_AT_STORE'],
      [{ items: [{ productId: p.id, quantity: '1' }], storeId: f.storeB.id }, 'PRODUCT_NOT_AVAILABLE_AT_STORE'],
      [{ items: [{ productId: p.id, quantity: '1' }, { productId: p.id, quantity: '1' }] }, null],
      [{ items: [{ productId: p.id, quantity: '1' }], expectedTotal: '7000' }, 'PRICE_CHANGED'],
      [{ items: [{ productId: p.id, quantity: '1' }, { productId: offline.id, quantity: '1' }] }, 'PRODUCT_NOT_AVAILABLE_AT_STORE'],
      [{ items: [{ productId: p.id, quantity: '1' }], totalAmount: '1', paymentStatus: 'PAID' }, null],
    ];
    for (const [extra, code] of cases) {
      const r = await place(alice.cookie, p, extra);
      assert.ok(r.status >= 400 && r.status < 500, JSON.stringify(extra) + ' ' + r.status);
      if (code) assert.equal(r.body.code, code, JSON.stringify(extra));
    }
    assert.equal(await count(), start);
    assert.equal(await f.prisma.customerOrderHold.count({ where: { lot: { productId: p.id } } }), 0);
    const kgProduct = await product('30000.50', { u: kg });
    await lot(kgProduct, 2);
    assert.equal((await place(alice.cookie, kgProduct, { paymentMethod: 'ZALOPAY' }, '1.25')).body.code, 'WALLET_AMOUNT_INVALID');
    const ok = await place(alice.cookie, kgProduct, {}, '1.25');
    assert.equal(ok.status, 201);
    assert.equal(ok.body.totalAmount, '37500.63');
  });

  await t.test('Last unit: two customers and a POS sale race, one wins, cancel returns the lot', async () => {
    const p = await product('12000');
    const stock = await lot(p, 1);
    const sale = () => call('/sales', staff, 'POST', { locationId: f.storeA.id, discountAmount: '0', items: [{ productId: p.id, quantity: '1' }] });
    const results = await Promise.all([place(alice.cookie, p), place(bob.cookie, p), sale()]);
    const winners = results.filter((r) => r.status === 201);
    assert.equal(winners.length, 1, JSON.stringify(results.map((r) => [r.status, r.body?.code])));
    for (const loser of results.filter((r) => r.status !== 201)) assert.equal(loser.body.code, 'INSUFFICIENT_STOCK');
    const won = winners[0].body;
    if (won.orderNumber) {
      const owner = (await f.prisma.customerOrder.findUniqueOrThrow({ where: { id: won.id } })).customerId === alice.body.id ? alice : bob;
      assert.equal(await qty(stock), 1);
      assert.equal((await sale()).body.code, 'INSUFFICIENT_STOCK');
      const cancelled = await call(`/orders/${won.id}/cancel`, owner.cookie, 'POST', { reason: 'Đổi ý' });
      assert.equal(cancelled.body.status, 'CANCELLED');
      assert.equal((await call(`/orders/${won.id}/cancel`, owner.cookie, 'POST', {})).body.status, 'CANCELLED');
      assert.equal(await holds(won.id), 0);
      assert.equal(await f.prisma.customerOrderEvent.count({ where: { orderId: won.id, action: 'CANCELLED' } }), 1);
      assert.equal((await sale()).status, 201);
    }
    assert.equal(await qty(stock), 0);
  });

  await t.test('Wallet exceptions: open payment, review, late success, failure, refund-required cancel', async () => {
    const p = await product('40000');
    const stock = await lot(p, 10);
    const wOrder = async (extra = {}) => (await place(alice.cookie, p, { paymentMethod: 'ZALOPAY', ...extra })).body;
    let order = await pay(await wOrder());
    assert.equal((await call(`/orders/${order.id}/cancel`, alice.cookie, 'POST', {})).body.code, 'PAYMENT_IN_PROGRESS');
    // Rule (2026-12-06): only the store manager cancels an order the customer did not ask to cancel.
    assert.equal((await act(order.id, staff, 'CANCEL', order.version, { reason: 'Hết hàng' })).body.code, 'MANAGER_REQUIRED');
    assert.equal((await act(order.id, manager, 'CANCEL', order.version, { reason: 'Hết hàng' })).body.code, 'PAYMENT_IN_PROGRESS');
    assert.equal((await call('/payments/zalopay/register', staff)).body.active, null);
    assert.equal((await call('/sales', staff, 'POST', { locationId: f.storeA.id, discountAmount: '0', items: [{ productId: p.id, quantity: '1' }] })).status, 201);
    assert.equal((await pay(order)).payment.id, order.payment.id, 'one open wallet request per order');
    reply = { return_code: 3, sub_return_code: 0, is_processing: true };
    await call(`/orders/${order.id}/payments/${order.payment.id}/cancel`, alice.cookie, 'POST', {});
    await due(order.payment.id);
    order = (await call(`/orders/${order.id}`, alice.cookie)).body;
    assert.equal(order.payment.status, 'CANCELLED');
    assert.equal(order.paymentStatus, 'UNPAID');
    assert.equal(await holds(order.id), 1, 'the order keeps its hold after a cancelled QR');
    assert.ok(order.actions.includes('PAY'));
    order = await pay(order);
    reply = { return_code: 1, sub_return_code: 1, amount: 39999, zp_trans_id: String(receipt++) };
    await due(order.payment.id);
    order = (await call(`/orders/${order.id}`, staff)).body;
    assert.equal(order.paymentStatus, 'REVIEW_REQUIRED');
    assert.equal((await act(order.id, manager, 'CANCEL', order.version, { reason: 'Khách hủy' })).body.code, 'PAYMENT_UNDER_REVIEW');
    assert.equal((await call(`/orders/${order.id}/cancel`, alice.cookie, 'POST', {})).body.code, 'PAYMENT_UNDER_REVIEW');
    assert.equal((await call('/orders?view=attention', staff)).body.items.some((o) => o.id === order.id), true);
    reply = { return_code: 1, sub_return_code: 1, amount: 40000, zp_trans_id: String(receipt++) };
    await due(order.payment.id);
    order = (await call(`/orders/${order.id}`, staff)).body;
    assert.equal(order.paymentStatus, 'PAID');
    assert.equal(await holds(order.id), 1);
    const requested = await call(`/orders/${order.id}/cancel`, alice.cookie, 'POST', { reason: 'Mua nhầm' });
    assert.equal(requested.body.status, 'OPEN');
    assert.ok(requested.body.cancelRequestedAt);
    order = (await call(`/orders/${order.id}`, staff)).body;
    // Rule (2026-12-06): after the customer's request the only store action is CONFIRM_CANCEL (staff or manager),
    // and the verified ZaloPay payment is refunded automatically.
    assert.deepEqual(order.actions, ['CONFIRM_CANCEL', 'NOTE']);
    const salesBefore = await salesOf(p);
    const cancelled = await act(order.id, staff, 'CONFIRM_CANCEL', order.version);
    assert.equal(cancelled.body.status, 'CANCELLED');
    assert.equal(cancelled.body.paymentStatus, 'REFUNDING');
    assert.equal(cancelled.body.cancelReason, 'CUSTOMER: Mua nhầm');
    assert.equal(await holds(order.id), 0);
    assert.equal(await salesOf(p), salesBefore);
    const refundEvent = await f.prisma.customerOrderEvent.findFirstOrThrow({ where: { orderId: order.id, action: 'CANCEL_CONFIRMED' } });
    assert.match(refundEvent.detail.reference, /^••••\d{4}$/);
    assert.equal((await f.prisma.payment.findUniqueOrThrow({ where: { id: order.payment.id } })).status, 'PAID', 'the receipt itself is kept');
    assert.equal((await act(order.id, staff, 'NOTE', cancelled.body.version, { reason: 'Đã liên hệ khách để hoàn tiền' })).status, 200);
    // A QR whose local window passed still wins if the provider later reports success.
    order = await pay(await wOrder(delivery));
    await f.prisma.payment.update({ where: { id: order.payment.id }, data: { createdAt: new Date(Date.now() - 301000) } });
    reply = { return_code: 3, sub_return_code: 0, is_processing: true };
    canCancel = false;
    await due(order.payment.id);
    assert.equal((await call(`/orders/${order.id}`, staff)).body.paymentStatus, 'PENDING');
    order = await verify(order);
    canCancel = true;
    assert.equal(order.paymentStatus, 'PAID');
    // A failed QR frees nothing by itself; the hold window decides.
    order = await pay(await wOrder());
    reply = { return_code: 2, sub_return_code: 0, is_processing: false };
    await due(order.payment.id);
    order = (await call(`/orders/${order.id}`, alice.cookie)).body;
    assert.equal(order.payment.status, 'FAILED');
    assert.equal(order.paymentStatus, 'UNPAID');
    assert.equal(await holds(order.id), 1);
    await f.prisma.customerOrder.update({ where: { id: order.id }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    assert.ok(await orders.expireStale() >= 1);
    assert.equal(await orders.expireStale(), 0);
    order = (await call(`/orders/${order.id}`, alice.cookie)).body;
    assert.equal(order.status, 'CANCELLED');
    assert.equal(order.cancelReason, 'HOLD_EXPIRED');
    assert.equal(await holds(order.id), 0);
    assert.equal((await call(`/orders/${order.id}/payments`, alice.cookie, 'POST', { requestId: randomUUID() })).body.code, 'ORDER_NOT_PAYABLE');
    assert.equal(await qty(stock), 9, 'only the POS sale consumed physical stock');
  });

  await t.test('Settlement crash after paidAt recovers; delivery failure; cash order expiry', async (t) => {
    const p = await product('30000');
    const stock = await lot(p, 6);
    let order = await pay((await place(alice.cookie, p, { paymentMethod: 'ZALOPAY' })).body);
    const { PaymentLedger } = require('../dist/src/payments/payment-ledger');
    const ledger = f.app.get(PaymentLedger);
    const original = ledger.settle.bind(ledger);
    let fail = true;
    t.mock.method(ledger, 'settle', async (r) => {
      if (!fail) return original(r);
      // First settlement transaction committed (receipt stored), then the process died.
      await f.prisma.payment.update({ where: { id: r.id }, data: { transId: r.transId, paidAt: new Date(), status: 'REVIEW_REQUIRED', qrData: null } });
      throw new Error('database lost after paidAt');
    });
    reply = { return_code: 1, sub_return_code: 1, amount: 30000, zp_trans_id: String(receipt++) };
    await due(order.payment.id);
    const stored = await f.prisma.payment.findUniqueOrThrow({ where: { id: order.payment.id } });
    assert.ok(stored.paidAt);
    assert.equal(stored.saleId, null);
    fail = false;
    await due(order.payment.id);
    order = (await call(`/orders/${order.id}`, staff)).body;
    assert.equal(order.paymentStatus, 'PAID');
    assert.equal(await salesOf(p), 0);
    assert.equal((await advance(order, staff, ['CONFIRM', 'READY'])).fulfillmentStatus, 'READY');
    let cod = (await place(bob.cookie, p, delivery)).body;
    cod = await advance(cod, manager, ['CONFIRM', 'DISPATCH']);
    assert.equal((await act(cod.id, manager, 'READY', cod.version)).body.code, 'INVALID_TRANSITION');
    assert.equal((await act(cod.id, manager, 'DELIVERY_FAILED', cod.version)).status, 400, 'reason required');
    cod = (await act(cod.id, manager, 'DELIVERY_FAILED', cod.version, { reason: 'Không liên lạc được' })).body;
    assert.equal(cod.fulfillmentStatus, 'DELIVERY_FAILED');
    assert.equal((await call(`/orders/${cod.id}/cancel`, bob.cookie, 'POST', {})).body.code, 'ORDER_IN_DELIVERY');
    assert.equal((await act(cod.id, manager, 'CONFIRM', cod.version - 1)).body.code, 'VERSION_CONFLICT');
    cod = (await act(cod.id, manager, 'CANCEL', cod.version, { reason: 'Giao không thành công' })).body;
    assert.equal(cod.status, 'CANCELLED');
    assert.equal(await holds(cod.id), 0);
    const stale = (await place(bob.cookie, p)).body;
    let kept = (await place(bob.cookie, p)).body;
    kept = await advance(kept, staff, ['CONFIRM']);
    await f.prisma.customerOrder.updateMany({ where: { id: { in: [stale.id, kept.id] } }, data: { holdExpiresAt: new Date(Date.now() - 1) } });
    await orders.expireStale();
    assert.equal((await f.prisma.customerOrder.findUniqueOrThrow({ where: { id: stale.id } })).status, 'CANCELLED');
    assert.equal((await f.prisma.customerOrder.findUniqueOrThrow({ where: { id: kept.id } })).status, 'OPEN');
    assert.equal(await qty(stock), 6);
    assert.equal((await f.prisma.customerOrderEvent.findFirstOrThrow({ where: { orderId: stale.id, action: 'EXPIRED' } })).actorId, null);
  });
});
