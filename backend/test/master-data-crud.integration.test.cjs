const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
require('./test-database.cjs').prepareTestEnvironment();
const { catalogFixture } = require('./catalog-fixture.cjs');

test('Master data CRUD, simplified products and retired expiry tracking', async (t) => {
  const f = await catalogFixture(t);
  const { ADMIN: admin, STORE_MANAGER: manager, STAFF: staff } = f.cookies;
  const [, managerId, staffId] = f.ids.user;
  const call = async (path, body, cookie = admin, method = 'POST') => {
    const r = await f.request(path, cookie, method, body);
    return { status: r.status, body: await r.json() };
  };
  const piece = await f.fixture('unit', { code: f.code(), name: 'Can', allowFraction: false });
  const carton = await f.fixture('unit', { code: f.code(), name: 'Carton', allowFraction: false });
  const create = (extra = {}) => f.create('/products', 'product', admin, {
    name: 'Mineral water', baseUnitId: piece.id, defaultSellingPrice: '12000', defaultCost: '8000', ...extra });
  const deletion = async (table, id) =>
    (await call(`/${table}?pageSize=100&search=`, undefined, admin, 'GET')).body.items.find((r) => r.id === id)?.deletion;

  await t.test('Concurrent creation: two generated SKUs, one unit, ratio 1, active, thresholds 5/10', async () => {
    const [a, b] = await Promise.all([create(), create()]);
    assert.equal(a.status, 201, JSON.stringify(a.body));
    assert.equal(b.status, 201, JSON.stringify(b.body));
    assert.notEqual(a.body.sku, b.body.sku);
    for (const p of [a.body, b.body]) {
      assert.match(p.sku, /^SP\d{6,}$/);
      assert.equal(p.barcode, null);
      assert.equal(p.purchaseUnitId, piece.id);
      assert.equal(p.purchaseToBaseRatio, '1');
      assert.equal(p.trackExpiry, false);
      assert.equal(p.isActive, true);
      assert.equal(p.defaultMinStockLevel, '5');
      assert.equal(p.defaultSafetyStock, '10');
    }
    for (const [min, safety] of [['0', '1'], ['5', '10'], ['20', '30']])
      assert.equal((await create({ defaultMinStockLevel: min, defaultSafetyStock: safety })).status, 201, `${min}/${safety}`);
    for (const [min, safety] of [['10', '5'], ['10', '10'], ['-5', '10'], ['2.5', '10']])
      assert.equal((await create({ defaultMinStockLevel: min, defaultSafetyStock: safety })).status, 400, `${min}/${safety}`);
    assert.equal((await create({ defaultCost: '0' })).status, 201, 'cost 0 is valid');
    for (const bad of [{ defaultSellingPrice: 'abc' }, { defaultSellingPrice: 'NaN' }, { defaultSellingPrice: 'Infinity' },
      { defaultSellingPrice: '-1' }, { defaultSellingPrice: '1e3' }, { name: '   ' }])
      assert.equal((await create(bad)).status, 400, JSON.stringify(bad));
  });

  await t.test('Legacy carton product: +24 per carton, sale -2, edits keep barcode/ratio/history, ratio locked', async () => {
    const legacy = await f.fixture('product', { sku: f.code(), barcode: f.code(), name: 'Cans 24', baseUnitId: piece.id,
      purchaseUnitId: carton.id, purchaseToBaseRatio: 24, defaultSellingPrice: 10000, createdAt: new Date() });
    await f.fixture('storeProduct', { locationId: f.storeA.id, productId: legacy.id, sellingPrice: 10000, minStockLevel: 5, safetyStock: 10 });
    const order = await f.create('/purchases', 'purchaseOrder', manager, { locationId: f.storeA.id, orderedAt: new Date().toISOString(),
      items: [{ productId: legacy.id, purchaseQuantity: 1, unitCost: 120000 }] });
    assert.equal(order.status, 201, JSON.stringify(order.body));
    assert.equal((await call(`/purchases/${order.body.id}/receive`, {}, manager)).status, 201);
    const sale = await f.create('/sales', 'sale', staff, { locationId: f.storeA.id, clientRequestId: randomUUID(),
      items: [{ productId: legacy.id, quantity: '2' }] });
    assert.equal(sale.status, 201);
    const stock = await f.prisma.inventoryLot.aggregate({ where: { productId: legacy.id }, _sum: { quantityOnHand: true } });
    assert.equal(stock._sum.quantityOnHand.toFixed(), '22');
    const renamed = await call(`/products/${legacy.id}`, { name: 'Cans 24 (renamed)', defaultSellingPrice: '11000' }, admin, 'PATCH');
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.equal(renamed.body.barcode, legacy.barcode);
    assert.equal(renamed.body.purchaseToBaseRatio, '24');
    assert.equal(renamed.body.purchaseUnitId, carton.id);
    const locked = await call(`/products/${legacy.id}`, { purchaseToBaseRatio: '12' }, admin, 'PATCH');
    assert.equal(locked.status, 409);
    assert.equal(locked.body.code, 'CONVERSION_LOCKED');
    assert.equal(await f.prisma.saleItem.count({ where: { saleId: sale.body.id } }), 1);
  });

  await t.test('All Stores products are assigned to a store opened later', async () => {
    const global = await create({ isGlobalAllStores: true });
    assert.equal(global.status, 201, JSON.stringify(global.body));
    const store = await f.create('/locations', 'location', admin, { code: f.code(), name: 'New store' });
    assert.equal(store.status, 201, JSON.stringify(store.body));
    const config = await f.prisma.storeProduct.findUnique({ where: { locationId_productId: { locationId: store.body.id, productId: global.body.id } } });
    assert.ok(config?.isActive);
    assert.equal(config.minStockLevel.toFixed(), '5');
    assert.equal(config.safetyStock.toFixed(), '10');
  });

  await t.test('External key without history is soft-deleted so ML/restore mappings keep it', async () => {
    const external = await f.fixture('product', { sku: f.code(), name: 'External', externalSource: 'M5', externalId: f.code(), createdAt: new Date() });
    assert.deepEqual(await deletion('products', external.id), { mode: 'SOFT', reasons: ['EXTERNAL_KEY'] });
    const removed = await call(`/products/${external.id}`, undefined, admin, 'DELETE');
    assert.equal(removed.body.mode, 'SOFT');
    const kept = await f.prisma.product.findUniqueOrThrow({ where: { id: external.id } });
    assert.ok(kept.deletedAt);
    assert.equal(kept.externalId, external.externalId);
  });

  await t.test('Stock requires explicit confirmation; open purchases and payment holds block deletion', async () => {
    const stocked = (await create({ storeIds: [f.storeA.id] })).body;
    await f.fixture('inventoryLot', { locationId: f.storeA.id, productId: stocked.id, quantityOnHand: 3, unitCost: 1,
      receivedDate: new Date(), createdAt: new Date() });
    const capability = await deletion('products', stocked.id);
    assert.equal(capability.mode, 'SOFT');
    assert.equal(capability.confirm, 'STOCK_ON_HAND');
    const unconfirmed = await call(`/products/${stocked.id}`, undefined, admin, 'DELETE');
    assert.equal(unconfirmed.status, 409);
    assert.equal(unconfirmed.body.code, 'STOCK_REMAINS_CONFIRMATION_REQUIRED');
    assert.equal((await call(`/products/${stocked.id}`, { confirmDiscontinue: true }, admin, 'DELETE')).status, 200);
    assert.equal((await f.prisma.inventoryLot.aggregate({ where: { productId: stocked.id }, _sum: { quantityOnHand: true } }))._sum.quantityOnHand.toFixed(), '3');
    assert.equal(await f.prisma.storeProduct.count({ where: { productId: stocked.id, isActive: true } }), 0);

    const drafted = (await create({ storeIds: [f.storeA.id] })).body;
    const draft = await f.create('/purchases', 'purchaseOrder', manager, { locationId: f.storeA.id, orderedAt: new Date().toISOString(),
      items: [{ productId: drafted.id, purchaseQuantity: 1, unitCost: 1 }] });
    assert.deepEqual(await deletion('products', drafted.id), { mode: 'BLOCKED', reasons: ['OPEN_PURCHASE', 'HAS_HISTORY'] });
    assert.equal((await call(`/products/${drafted.id}`, undefined, admin, 'DELETE')).status, 409);
    // The store with a draft purchase cannot be deactivated until it is received, cancelled or deleted.
    const deactivate = await call(`/locations/${f.storeA.id}`, { isActive: false }, admin, 'PATCH');
    assert.equal(deactivate.status, 409);
    assert.equal(deactivate.body.code, 'OPEN_PURCHASE');
    // A draft is cancelled first; only then can it be deleted.
    assert.equal((await call(`/purchases/${draft.body.id}`, undefined, manager, 'DELETE')).status, 409);
    assert.equal((await call(`/purchases/${draft.body.id}/cancel`, {}, manager, 'POST')).status, 201);
    assert.equal((await call(`/purchases/${draft.body.id}`, undefined, manager, 'DELETE')).status, 200);

    const sold = (await create({ storeIds: [f.storeA.id] })).body;
    await f.fixture('inventoryLot', { locationId: f.storeA.id, productId: sold.id, quantityOnHand: 5, unitCost: 1,
      receivedDate: new Date(), createdAt: new Date() });
    const { PaymentLedger } = require('../dist/src/payments/payment-ledger');
    const ledger = f.app.get(PaymentLedger);
    const actor = await (await f.request('/auth/me', staff)).json();
    const payment = await ledger.reserve('ZALOPAY', { locationId: f.storeA.id, items: [{ productId: sold.id, quantity: '1' }],
      clientRequestId: randomUUID(), expectedTotal: '12000' }, actor);
    assert.equal((await deletion('products', sold.id)).reasons[0], 'OPEN_PAYMENT');
    assert.equal((await deletion('users', staffId)).reasons[0], 'OPEN_PAYMENT');
    assert.equal((await deletion('locations', f.storeA.id)).mode, 'BLOCKED');
    const move = await call(`/users/${staffId}`, { isActive: false }, admin, 'PATCH');
    assert.equal(move.status, 409);
    assert.equal(move.body.code, 'OPEN_PAYMENT_RESPONSIBILITY');
    assert.equal((await call(`/users/${staffId}`, { locationId: f.storeB.id }, admin, 'PATCH')).status, 409);
    assert.equal((await call(`/locations/${f.storeA.id}`, { isActive: false }, admin, 'PATCH')).body.code, 'OPEN_PAYMENT');
    await ledger.release('ZALOPAY', payment.id, 'CANCELLED');
    assert.equal((await call(`/users/${managerId}`, { fullName: 'Renamed manager' }, admin, 'PATCH')).status, 200);
  });

  await t.test('A pure store configuration can be deleted by ADMIN; history means discontinue instead', async () => {
    const plain = (await create()).body;
    const config = await f.fixture('storeProduct', { locationId: f.storeB.id, productId: plain.id, sellingPrice: 1, minStockLevel: 5, safetyStock: 10 });
    const list = (await call(`/store-products?locationId=${f.storeB.id}&pageSize=100`, undefined, admin, 'GET')).body.items;
    assert.deepEqual(list.find((r) => r.id === config.id).deletion, { mode: 'HARD', reasons: [] });
    assert.equal((await call(`/store-products/${config.id}`, undefined, manager, 'DELETE')).status, 403);
    assert.equal((await call(`/store-products/${config.id}`, undefined, admin, 'DELETE')).status, 200);
    assert.equal(await f.prisma.storeProduct.count({ where: { id: config.id } }), 0);
    f.ids.storeProduct = f.ids.storeProduct.filter((id) => id !== config.id);
  });

  await t.test('Expiry retired: quarantined legacy lots never sell; new undated lots sell; holds go to review', async () => {
    const tracked = await f.fixture('product', { sku: f.code(), name: 'Legacy milk', baseUnitId: piece.id, purchaseUnitId: piece.id,
      purchaseToBaseRatio: 1, trackExpiry: true, createdAt: new Date() });
    await f.fixture('storeProduct', { locationId: f.storeA.id, productId: tracked.id, sellingPrice: 10000, minStockLevel: 0, safetyStock: 1 });
    await f.fixture('inventoryLot', { locationId: f.storeA.id, productId: tracked.id, quantityOnHand: 50, unitCost: 1,
      receivedDate: new Date('2026-01-01'), createdAt: new Date(), quarantinedAt: new Date(), quarantineReason: 'MISSING_EXPIRY' });
    const sell = (quantity, clientRequestId = randomUUID()) => f.create('/sales', 'sale', staff, { locationId: f.storeA.id, clientRequestId,
      items: [{ productId: tracked.id, quantity: String(quantity) }] });
    const refused = await sell(1);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'INSUFFICIENT_STOCK');
    const fresh = await f.fixture('inventoryLot', { locationId: f.storeA.id, productId: tracked.id, quantityOnHand: 4, unitCost: 2,
      receivedDate: new Date(), createdAt: new Date() });
    const inventory = (await call(`/inventory?productId=${tracked.id}&locationId=${f.storeA.id}`, undefined, manager, 'GET')).body.items[0];
    assert.equal(Number(inventory.sellableQuantity), 4);
    assert.equal(Number(inventory.blockedQuantity), 50);
    assert.equal((await sell(1)).status, 201);
    const { PaymentLedger } = require('../dist/src/payments/payment-ledger');
    const ledger = f.app.get(PaymentLedger);
    const actor = await (await f.request('/auth/me', staff)).json();
    const payment = await ledger.reserve('ZALOPAY', { locationId: f.storeA.id, items: [{ productId: tracked.id, quantity: '2' }],
      clientRequestId: randomUUID(), expectedTotal: '20000' }, actor);
    await assert.rejects(ledger.reserve('ZALOPAY', { locationId: f.storeA.id, items: [{ productId: tracked.id, quantity: '2' }],
      clientRequestId: randomUUID(), expectedTotal: '20000' }, actor));
    // The held lot is quarantined while the customer pays: capture goes to review, nothing is sold twice.
    await f.prisma.inventoryLot.update({ where: { id: fresh.id }, data: { quarantinedAt: new Date(), quarantineReason: 'EXPIRED' } });
    await assert.rejects(ledger.settle({ id: payment.id, provider: 'ZALOPAY', amount: 20000, transId: `QA-${randomUUID()}` }), /review/i);
    const row = await f.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    assert.equal(row.status, 'REVIEW_REQUIRED');
    assert.equal(row.saleId, null);
    assert.equal((await f.prisma.inventoryLot.findUniqueOrThrow({ where: { id: fresh.id } })).quantityOnHand.toFixed(), '3');
    await f.prisma.payment.update({ where: { id: payment.id }, data: { status: 'CANCELLED' } });
  });
});
