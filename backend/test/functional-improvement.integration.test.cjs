const { prepareTestEnvironment } = require('./test-database.cjs');
prepareTestEnvironment();
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { catalogFixture } = require('./catalog-fixture.cjs');
const { businessDate, addDays } = require('../dist/src/inventory/expiry.js');
const { Prisma } = require('../dist/generated/prisma/client.js');
const { checkPriceRisk } = require('../dist/src/common/price-risk.js');
const { thresholdQuantity } = require('../dist/src/replenishment/evaluate-stock.js');

test('Functional improvement: recommendation cycles, prices, retention and scope', async (t) => {
  const f = await catalogFixture(t);
  const { ADMIN: admin, STORE_MANAGER: manager, STAFF: staff } = f.cookies;
  const request = async (path, body, cookie = admin, method = 'POST') => {
    const r = await f.request(path, cookie, method, body);
    return { status: r.status, body: await r.json() };
  };
  const get = async (path, cookie = manager) => {
    const r = await request(path, undefined, cookie, 'GET'); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body;
  };
  const unit = await f.fixture('unit', { code: f.code(), name: 'kg', allowFraction: true });
  const box = await f.fixture('unit', { code: f.code(), name: 'box' });
  const product = await f.fixture('product', { sku: f.code(), name: 'Tomato', baseUnitId: unit.id,
    purchaseUnitId: box.id, purchaseToBaseRatio: 10, defaultSellingPrice: 19500, defaultCost: 10000, createdAt: new Date() });
  const unassigned = await f.fixture('product', { sku: f.code(), name: 'Unassigned', baseUnitId: unit.id,
    purchaseUnitId: unit.id, purchaseToBaseRatio: 1, defaultSellingPrice: 19500, createdAt: new Date() });
  // Valid contract pair 0 <= min < safety (the previous fixture used min 10 > safety 5).
  const setting = await f.fixture('storeProduct', { locationId: f.storeA.id, productId: product.id, sellingPrice: 19500, minStockLevel: 5, safetyStock: 10 });
  await f.fixture('inventoryLot', { locationId: f.storeA.id, productId: product.id, quantityOnHand: 20,
    unitCost: 10000, receivedDate: new Date('2026-01-01'), createdAt: new Date() });
  await f.fixture('inventoryLot', { locationId: f.storeB.id, productId: product.id, quantityOnHand: 20,
    unitCost: 22000, receivedDate: new Date('2026-02-01'), createdAt: new Date() });
  const today = businessDate();
  const run = await f.fixture('forecastRun', { modelVersion: 'test-saved-model', algorithm: 'test', horizonMonths: 1,
    status: 'COMPLETED', requestedBy: f.ids.user[0], startedAt: new Date(), completedAt: new Date(),
    dailyPredictions: [product, unassigned].map((p) => ({ locationId: f.storeA.id, productId: p.id, dataSource: 'SYNTHETIC',
      daily: Array.from({ length: 30 }, (_, i) => ({ date: addDays(today, i), quantity: 1 })) })) });
  for (const p of [product, unassigned]) await f.prisma.demandForecast.create({ data: {
    forecastRunId: run.id, locationId: f.storeA.id, productId: p.id, periodStart: new Date(today), periodEnd: new Date(addDays(today, 29)),
    predictedQuantity: 30, estimatedUnitPrice: 19500, predictedRevenue: 585000, createdAt: new Date(),
  } });
  let rec, order;
  const stock = async () => String((await f.prisma.inventoryLot.aggregate({ where: { locationId: f.storeA.id, productId: product.id }, _sum: { quantityOnHand: true } }))._sum.quantityOnHand);
  const sell = async (quantity) => {
    const result = await f.create('/sales', 'sale', staff, { locationId: f.storeA.id, clientRequestId: randomUUID(), items: [{ productId: product.id, quantity }] });
    assert.equal(result.status, 201, JSON.stringify(result.body)); return result.body;
  };
  await t.test('Unassigned products excluded; concurrent generation and refresh create one pending row', async () => {
    const results = await Promise.all(Array.from({ length: 3 }, () => request('/replenishment/generate', { forecastRunId: run.id }, manager)));
    for (const r of results) assert.equal(r.status, 201, JSON.stringify(r.body));
    const page = await get('/replenishment'); assert.equal(page.items.length, 1);
    rec = page.items[0]; assert.equal(rec.productId, product.id); assert.equal(rec.recommendedQuantity, '20');
    assert.equal(rec.suggestedUnitCost, '100000'); assert.equal(rec.sellingPrice, '19500');
    assert.equal(rec.priceSource.scope, 'STORE'); assert.equal(rec.priceSource.location.id, f.storeA.id);
    await get('/replenishment'); await get('/replenishment');
    assert.equal(await f.prisma.replenishmentRecommendation.count({ where: { locationId: f.storeA.id } }), 1);
  });
  await t.test('Acceptance creates one draft, no stock mutation, moves to history and supports safe retries', async () => {
    const result = await request(`/replenishment/${rec.id}/decision`, { decision: 'ACCEPTED' }, manager);
    assert.equal(result.status, 201, JSON.stringify(result.body)); order = result.body.purchaseOrder;
    assert.equal(order.status, 'DRAFT'); assert.equal(await stock(), '20');
    const retry = await request(`/replenishment/${rec.id}/decision`, { decision: 'ACCEPTED' }, manager);
    assert.equal(retry.body.purchaseOrder.id, order.id);
    assert.equal((await get('/replenishment')).total, 0);
    assert.equal((await get('/replenishment?view=history')).items[0].decisionStatus, 'ACCEPTED');
  });
  await t.test('Incoming draft covers low stock; same-day receiving and resale create a fresh cycle', async () => {
    await sell(15); assert.equal(await stock(), '5');
    assert.equal((await get('/replenishment')).total, 0);
    const received = await request(`/purchases/${order.id}/receive`, {}, manager);
    assert.equal(received.status, 201, JSON.stringify(received.body)); assert.equal(await stock(), '25');
    await sell(20); assert.equal(await stock(), '5');
    const rows = (await get('/replenishment')).items; assert.equal(rows.length, 1);
    // C=5 <= min 5, I=0: T = safety 10 - 5 - 0 = 5 (the min+safety rule was replaced).
    assert.notEqual(rows[0].id, rec.id); assert.equal(rows[0].source, 'STOCK_THRESHOLD'); assert.equal(rows[0].recommendedQuantity, '5');
    assert.equal(rows[0].thresholdQuantity, '5'); assert.equal(rows[0].basis, 'THRESHOLD');
    const rejected = await request(`/replenishment/${rows[0].id}/decision`, { decision: 'REJECTED' }, manager);
    assert.equal(rejected.status, 201);
    assert.equal((await get('/replenishment?view=history')).total, 2);
    await get('/replenishment'); assert.equal((await get('/replenishment')).total, 0);
  });
  await t.test('Hide selected/all history retains orders, sale history, stock and decisions', async () => {
    assert.equal((await request('/replenishment/history/hide', { ids: [rec.id] }, staff)).status, 403);
    const hidden = await request('/replenishment/history/hide', { ids: [rec.id] }, manager);
    assert.equal(hidden.status, 201); assert.equal(hidden.body.count, 1);
    assert.equal((await get('/replenishment?view=history')).total, 1);
    assert.equal(await f.prisma.purchaseOrder.count({ where: { id: order.id } }), 1);
    assert.equal((await f.prisma.replenishmentRecommendation.findUnique({ where: { id: rec.id } })).decisionStatus, 'ACCEPTED');
    assert.equal(await stock(), '5');
    assert.equal((await request('/replenishment/history/hide', { all: true, expectedCount: 999 }, manager)).status, 409);
    assert.equal((await request('/replenishment/history/hide', { all: true, expectedCount: 1 }, manager)).body.count, 1);
    assert.equal((await get('/replenishment?view=history')).total, 0);
  });
  await t.test('Price comparison converts cartons to kg; loss requires explicit confirmation on save and receive', async () => {
    const d = (v) => new Prisma.Decimal(v);
    assert.doesNotThrow(() => checkPriceRisk(d(19500), d(10000), false));
    assert.throws(() => checkPriceRisk(d(19500), d(22000), false), (e) => e.getResponse().grossDifference === '-2500');
    assert.doesNotThrow(() => checkPriceRisk(d(19500), null, false));
    // The one-purchase-unit fallback at the floor was removed; T = max(0, safety - C - I).
    assert.equal(thresholdQuantity(d(10), d(0), d(10), d(0)).toString(), '0');
    assert.equal(thresholdQuantity(d(5), d(10), d(5), d(0)).toString(), '5');
    assert.equal(thresholdQuantity(d(0), d(1), d(0), d(0)).toString(), '1');
    const body = { locationId: f.storeA.id, orderedAt: new Date().toISOString(), items: [{ productId: product.id, purchaseQuantity: 1, unitCost: 220000 }] };
    const rejected = await request('/purchases', body, manager);
    assert.equal(rejected.status, 409); assert.equal(rejected.body.baseCost, '22000');
    const saved = await f.create('/purchases', 'purchaseOrder', manager, { ...body, confirmLoss: true });
    assert.equal(saved.status, 201);
    assert.equal((await request(`/purchases/${saved.body.id}/receive`, {}, manager)).status, 409);
    assert.equal((await request(`/purchases/${saved.body.id}/receive`, { confirmLoss: true }, manager)).status, 201);
    const price = await request(`/store-products/${setting.id}`, { sellingPrice: 15000 }, manager, 'PATCH');
    assert.equal(price.status, 409);
    assert.equal((await request(`/store-products/${setting.id}`, { sellingPrice: 15000, confirmLoss: true }, manager, 'PATCH')).status, 200);
  });
  await t.test('No receipt history leaves an explicit unknown-cost draft; receiving is blocked until priced', async () => {
    await f.fixture('storeProduct', { locationId: f.storeA.id, productId: unassigned.id, sellingPrice: 19500, minStockLevel: 10 });
    assert.equal((await request('/replenishment/generate', { forecastRunId: run.id }, manager)).status, 201);
    const row = (await get('/replenishment')).items.find((r) => r.productId === unassigned.id);
    assert.equal(row.suggestedUnitCost, null);
    const accepted = await request(`/replenishment/${row.id}/decision`, { decision: 'ACCEPTED' }, manager);
    assert.equal(accepted.status, 201);
    const draft = await get(`/purchases/${accepted.body.purchaseOrder.id}`);
    assert.equal(draft.totalCost, null); assert.equal(draft.items[0].costPending, true);
    assert.equal((await request(`/purchases/${draft.id}/receive`, {}, manager)).status, 400);
  });
  await t.test('Reference falls back to system receipts without using selling price', async () => {
    await f.fixture('inventoryLot', { locationId: f.storeB.id, productId: unassigned.id, quantityOnHand: 1,
      unitCost: 12345, receivedDate: new Date(today), createdAt: new Date() });
    const ref = await get(`/products/${unassigned.id}/price-reference?locationId=${f.storeA.id}`);
    assert.equal(ref.suggestedUnitCost, '12345'); assert.equal(ref.priceSource.scope, 'SYSTEM');
    assert.equal(ref.priceSource.location.id, f.storeB.id);
  });
  await t.test('Safe unit deletion and expense voiding enforce role/store and retain accounting', async () => {
    assert.equal((await request(`/units/${unit.id}`, undefined, staff, 'DELETE')).status, 403);
    assert.equal((await request(`/units/${unit.id}`, undefined, admin, 'DELETE')).status, 409);
    const unused = await f.fixture('unit', { code: f.code(), name: 'Unused' });
    assert.equal((await request(`/units/${unused.id}`, undefined, admin, 'DELETE')).status, 200);
    for (const location of [f.storeA, f.storeB]) {
      const expense = await f.fixture('expense', { locationId: location.id, expenseType: 'OTHER', amount: 100, expenseDate: new Date(today), createdAt: new Date() });
      // Archive retired: no endpoint for any role; voiding stays scoped (staff 403, other store 404).
      assert.equal((await request(`/expenses/${expense.id}/archive`, {}, manager)).status, 404);
      assert.equal((await request(`/expenses/${expense.id}`, undefined, staff, 'DELETE')).status, 403);
      assert.equal((await request(`/expenses/${expense.id}`, undefined, manager, 'DELETE')).status, location.id === f.storeA.id ? 200 : 404);
      assert.equal((await f.prisma.expense.findUnique({ where: { id: expense.id } })).amount.toString(), '100');
    }
    assert.equal((await get('/expenses')).total, 0);
  });
  await t.test('Manager/staff accept zero or one store, reject arrays, and unassigned users cannot access stores', async () => {
    const name = f.code();
    const account = { username: name, email: `${name}@example.test`, fullName: 'Unassigned', password: 'Test-only-password-123', role: 'STAFF' };
    const created = await f.create('/users', 'user', admin, account); assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.locationId, null);
    assert.equal((await request(`/users/${created.body.id}`, { locationId: [f.storeA.id, f.storeB.id] }, admin, 'PATCH')).status, 400);
    assert.equal((await request(`/users/${created.body.id}`, { locationIds: [f.storeA.id, f.storeB.id] }, admin, 'PATCH')).status, 400);
    const login = await f.request('/auth/login', null, 'POST', { identifier: name, password: account.password });
    // Existing authentication intentionally denies unassigned non-admin accounts.
    assert.equal(login.status, 401);
    assert.equal(login.headers.get('set-cookie'), null);
    const { resolveLocationScope } = require('../dist/src/auth/location-scope.js');
    assert.throws(() => resolveLocationScope({ role: 'STAFF', locationId: null }), (e) => e.getStatus() === 403);
    assert.equal((await request('/inventory?locationId='+f.storeB.id, undefined, manager, 'GET')).status, 403);
  });
  await t.test('Legacy duplicate pending records stay intact but only the newest cycle is actionable', async () => {
    const legacyProduct = await f.fixture('product', { sku: f.code(), name: 'Legacy duplicate', baseUnitId: unit.id,
      purchaseUnitId: unit.id, purchaseToBaseRatio: 1, defaultSellingPrice: 19500, createdAt: new Date() });
    await f.fixture('storeProduct', { locationId: f.storeA.id, productId: legacyProduct.id, sellingPrice: 19500, minStockLevel: 10, safetyStock: 15 });
    const migratedAt = new Date('2026-01-03');
    const legacy = [];
    for (const day of [1, 2]) {
      const forecast = await f.prisma.demandForecast.create({ data: { forecastRunId: run.id, locationId: f.storeA.id,
        productId: legacyProduct.id, periodStart: new Date(`2026-01-0${day}`), periodEnd: new Date('2026-01-31'),
        predictedQuantity: 15, estimatedUnitPrice: 19500, predictedRevenue: 292500, createdAt: new Date(`2026-01-0${day}`) } });
      legacy.push(await f.prisma.replenishmentRecommendation.create({ data: { demandForecastId: forecast.id,
        locationId: f.storeA.id, productId: legacyProduct.id, currentStockSnapshot: 0, incomingStockSnapshot: 0,
        safetyStockSnapshot: 0, recommendedQuantity: 15, decisionStatus: 'PENDING', createdAt: migratedAt } }));
    }
    const pending = () => get(`/replenishment?search=${legacyProduct.sku}`);
    assert.deepEqual((await pending()).items.map((r) => r.id), [legacy[1].id]);
    assert.equal((await request(`/replenishment/${legacy[0].id}/decision`, { decision: 'ACCEPTED' }, manager)).status, 409);
    const accepted = await request(`/replenishment/${legacy[1].id}/decision`, { decision: 'ACCEPTED', unitCost: 10000 }, manager);
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
    assert.equal((await pending()).total, 0);
    await request('/replenishment/history/hide', { ids: [legacy[1].id] }, manager);
    assert.equal((await pending()).total, 0, 'Hiding processed history must not resurrect an older pending row');
    assert.equal((await request(`/purchases/${accepted.body.purchaseOrder.id}/cancel`, {}, manager)).status, 201);
    const next = (await pending()).items;
    assert.equal(next.length, 1); assert.equal(next[0].source, 'STOCK_THRESHOLD');
    assert.ok(legacy.every((row) => row.id !== next[0].id));
    assert.equal((await f.prisma.replenishmentRecommendation.findUnique({ where: { id: legacy[0].id } })).decisionStatus, 'PENDING');
    assert.equal(await f.prisma.replenishmentRecommendation.count({ where: { productId: legacyProduct.id } }), 3);
  });
});
