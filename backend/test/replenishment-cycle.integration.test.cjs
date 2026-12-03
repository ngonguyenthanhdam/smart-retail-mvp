const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
require('./test-database.cjs').prepareTestEnvironment();
const { catalogFixture } = require('./catalog-fixture.cjs');
const { vnPeriods } = require('../dist/src/replenishment/replenishment-rules.js');
const { evaluateStock } = require('../dist/src/replenishment/evaluate-stock.js');

test('Monthly and threshold replenishment: idempotent cycles, one actionable row, one purchase', async (t) => {
  const f = await catalogFixture(t);
  const { STORE_MANAGER: manager, STAFF: staff } = f.cookies;
  const { ReplenishmentCycleService } = require('../dist/src/replenishment/replenishment-cycle.service.js');
  const cycle = f.app.get(ReplenishmentCycleService);
  const periods = vnPeriods();
  const inClosed = new Date(periods.closed.start.getTime() + 5 * 86400000);
  const piece = await f.fixture('unit', { code: f.code(), name: 'Piece', allowFraction: false });
  const carton = await f.fixture('unit', { code: f.code(), name: 'Carton', allowFraction: false });
  const request = async (path, body, cookie = manager, method = 'POST') => {
    const r = await f.request(path, cookie, method, body);
    return { status: r.status, body: await r.json() };
  };
  const make = async ({ stock = 0, min = 5, safety = 10, ratio = 1, store = f.storeA.id } = {}) => {
    const p = await f.fixture('product', { sku: f.code(), name: f.code(), baseUnitId: piece.id,
      purchaseUnitId: ratio === 1 ? piece.id : carton.id, purchaseToBaseRatio: ratio, createdAt: new Date() });
    await f.fixture('storeProduct', { locationId: store, productId: p.id, sellingPrice: 10000, minStockLevel: min, safetyStock: safety });
    if (stock) await f.fixture('inventoryLot', { locationId: store, productId: p.id, lotNumber: f.code(), quantityOnHand: stock,
      unitCost: 5000, receivedDate: new Date(periods.closed.start), createdAt: new Date() });
    return p;
  };
  const receivedInClosed = (p, base, store = f.storeA.id) => f.fixture('purchaseOrder', { orderNumber: `QA-${f.code()}`, locationId: store,
    status: 'RECEIVED', orderedAt: inClosed, receivedAt: inClosed, createdAt: inClosed,
    items: { create: [{ productId: p.id, purchaseQuantity: base, baseQuantity: base, unitCost: 5000, lineTotal: 5000 * base }] } });
  const soldInClosed = (p, quantity, store = f.storeA.id, at = inClosed) => f.fixture('sale', { invoiceNumber: `QA-${f.code()}`, locationId: store,
    soldAt: at, subtotal: 10000 * quantity, discountAmount: 0, totalAmount: 10000 * quantity, status: 'COMPLETED', createdAt: at,
    items: { create: [{ productId: p.id, quantity, unitPrice: 10000, discountAmount: 0, lineTotal: 10000 * quantity, costOfGoodsSold: 5000 * quantity }] } });
  const rows = (p, store = f.storeA.id) => f.prisma.replenishmentRecommendation.findMany({ where: { locationId: store, productId: p.id }, orderBy: { createdAt: 'asc' } });
  const actionable = async (p) => (await request(`/replenishment?search=${p.sku}`, undefined, manager, 'GET')).body.items;
  const basis = (p, store = f.storeA.id) => f.prisma.replenishmentMonthlyBasis.findMany({ where: { locationId: store, productId: p.id } });
  const sell = async (p, quantity) => {
    const r = await f.create('/sales', 'sale', staff, { locationId: f.storeA.id, clientRequestId: randomUUID(), items: [{ productId: p.id, quantity: String(quantity) }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  };

  const p1 = await make({ stock: 3 });
  await receivedInClosed(p1, 100);
  await soldInClosed(p1, 50);
  await soldInClosed(p1, 30);
  // Committed incoming 4: an open draft created from an approved recommendation.
  const legacyRec = await f.prisma.replenishmentRecommendation.create({ data: { locationId: f.storeA.id, productId: p1.id,
    source: 'STOCK_THRESHOLD', currentStockSnapshot: 3, recommendedQuantity: 4, decisionStatus: 'ACCEPTED',
    decidedBy: (await (await f.request('/auth/me', manager)).json()).id, decidedAt: new Date(), createdAt: new Date(Date.now() - 60000) } });
  await f.fixture('purchaseOrder', { orderNumber: `QA-${f.code()}`, locationId: f.storeA.id, status: 'DRAFT', orderedAt: new Date(),
    createdAt: new Date(), replenishmentRecommendationId: legacyRec.id,
    items: { create: [{ productId: p1.id, purchaseQuantity: 4, baseQuantity: 4, unitCost: 5000, lineTotal: 20000 }] } });
  // A manual (typed) draft is not committed incoming.
  await f.fixture('purchaseOrder', { orderNumber: `QA-${f.code()}`, locationId: f.storeA.id, status: 'DRAFT', orderedAt: new Date(),
    createdAt: new Date(), items: { create: [{ productId: p1.id, purchaseQuantity: 500, baseQuantity: 500, unitCost: 5000, lineTotal: 2500000 }] } });
  await f.fixture('storeProduct', { locationId: f.storeB.id, productId: p1.id, sellingPrice: 10000, minStockLevel: 5, safetyStock: 10 });
  await f.fixture('inventoryLot', { locationId: f.storeB.id, productId: p1.id, lotNumber: f.code(), quantityOnHand: 50,
    unitCost: 5000, receivedDate: new Date(periods.closed.start), createdAt: new Date() });
  const p2 = await make({ ratio: 24 });
  await receivedInClosed(p2, 48);
  await soldInClosed(p2, 50);
  const p3 = await make({ stock: 3 });
  await soldInClosed(p3, 30);
  const p4 = await make({ stock: 20 });
  // Sales on the VN month boundary: 23:59:59.999 of the last closed day counts, 00:00 of the current month does not.
  await soldInClosed(p4, 2, f.storeA.id, new Date(periods.closed.end.getTime() - 1));
  await soldInClosed(p4, 7, f.storeA.id, periods.closed.end);

  let approvedOrder;
  await t.test('Closed month: B = 70 from R=100/S=80; combined with T=3, I=4 -> 66; parallel workers create one result', async () => {
    const [first, second] = await Promise.all([cycle.closeMonth(new Date(), f.storeA.id), cycle.closeMonth(new Date(), f.storeA.id)]);
    assert.equal(first.period, periods.closed.key);
    assert.equal(first.created + second.created, 4, 'one basis per active pair in store A (p1-p4)');
    const [b] = await basis(p1);
    assert.equal(b.receivedQuantity.toFixed(), '100');
    assert.equal(b.soldQuantity.toFixed(), '80');
    assert.equal(b.baseQuantity.toFixed(), '70');
    assert.equal(b.rule, 'DECREASE');
    const pending = (await rows(p1)).filter((r) => r.decisionStatus === 'PENDING');
    assert.equal(pending.length, 1);
    assert.equal(pending[0].recommendedQuantity.toFixed(), '66');
    assert.equal(pending[0].thresholdQuantity.toFixed(), '3');
    assert.equal(pending[0].monthlyRemainingQuantity.toFixed(), '66');
    assert.equal(pending[0].incomingStockSnapshot.toFixed(), '4', 'manual draft excluded, linked draft counted');
    assert.equal(pending[0].currentStockSnapshot.toFixed(), '3');
    const [shown] = await actionable(p1);
    assert.equal(shown.basis, 'MONTHLY');
    assert.equal(shown.incomingPolicy, 'COMMITTED_LINKED_DRAFTS');
    assert.equal(shown.monthlyBasis.baseQuantity, '70');
    // Restart / repeated run: no new basis and no new recommendation.
    await cycle.run(new Date(), f.storeA.id);
    assert.equal((await basis(p1)).length, 1);
    assert.equal((await rows(p1)).length, 2);
  });
  await t.test('Store B keeps its own basis for the same product', async () => {
    await cycle.closeMonth(new Date(), f.storeB.id);
    const [b] = await basis(p1, f.storeB.id);
    assert.equal(b.rule, 'NO_RECEIPTS');
    assert.equal(b.baseQuantity, null);
    assert.equal((await rows(p1, f.storeB.id)).length, 0);
  });
  await t.test('Approval twice in parallel creates one purchase; receipt does not revive the 70', async () => {
    const [shown] = await actionable(p1);
    const body = { decision: 'ACCEPTED', expectedQuantity: '66', unitCost: '5000' };
    const [a, b] = await Promise.all([request(`/replenishment/${shown.id}/decision`, body), request(`/replenishment/${shown.id}/decision`, body)]);
    assert.equal(a.status, 201, JSON.stringify(a.body));
    assert.equal(b.status, 201, JSON.stringify(b.body));
    assert.equal(a.body.purchaseOrder.id, b.body.purchaseOrder.id);
    approvedOrder = a.body.purchaseOrder;
    assert.equal(await f.prisma.purchaseOrder.count({ where: { replenishmentRecommendationId: shown.id } }), 1);
    const items = await f.prisma.purchaseOrderItem.findMany({ where: { purchaseOrderId: approvedOrder.id } });
    assert.equal(items[0].baseQuantity.toFixed(), '66');
    await cycle.sweep(f.storeA.id);
    assert.equal((await actionable(p1)).length, 0, 'I = 70 covers the monthly need');
    const received = await request(`/purchases/${approvedOrder.id}/receive`, {});
    assert.equal(received.status, 201, JSON.stringify(received.body));
    await cycle.run(new Date(), f.storeA.id);
    assert.equal((await actionable(p1)).length, 0, 'received 66 + incoming 4 still cover B = 70');
    assert.equal((await rows(p1)).length, 2);
  });
  await t.test('Late document after a decision is recorded as a revision, not a new decision', async () => {
    await soldInClosed(p1, 10);
    const summary = await cycle.closeMonth(new Date(), f.storeA.id);
    assert.equal(summary.revised, 1);
    const [b] = await basis(p1);
    assert.equal(b.baseQuantity.toFixed(), '70');
    assert.equal(b.revisedSoldQuantity.toFixed(), '90');
    assert.equal(b.revisedBaseQuantity.toFixed(), '80');
    assert.ok(b.revisedAt);
    assert.equal((await actionable(p1)).length, 0);
  });
  await t.test('Carton ratio 24: B = 60 base units, purchase rounds to 3 cartons = 72', async () => {
    const [b] = await basis(p2);
    assert.equal(b.baseQuantity.toFixed(), '60');
    const [shown] = await actionable(p2);
    assert.equal(shown.recommendedQuantity, '60');
    assert.equal(shown.expectedPurchaseQuantity, '3');
    const r = await request(`/replenishment/${shown.id}/decision`, { decision: 'ACCEPTED', expectedQuantity: '60', unitCost: '120000' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const [item] = await f.prisma.purchaseOrderItem.findMany({ where: { purchaseOrderId: r.body.purchaseOrder.id } });
    assert.equal(item.purchaseQuantity.toFixed(), '3');
    assert.equal(item.baseQuantity.toFixed(), '72');
    await cycle.sweep(f.storeA.id);
    assert.equal((await actionable(p2)).length, 0);
  });
  await t.test('R = 0 uses only the threshold; an empty month creates nothing; VN month boundary', async () => {
    const [b3] = await basis(p3);
    assert.equal(b3.rule, 'NO_RECEIPTS');
    assert.equal(b3.soldQuantity.toFixed(), '30');
    const [shown] = await actionable(p3);
    assert.equal(shown.recommendedQuantity, '7');
    assert.equal(shown.basis, 'THRESHOLD');
    const [b4] = await basis(p4);
    assert.equal(b4.soldQuantity.toFixed(), '2');
    assert.equal((await rows(p4)).length, 0);
  });
  await t.test('Catch-up evaluates a pair with no event; reject is not reopened by reload/restart, a new sale reopens', async () => {
    const p5 = await make({ stock: 2 });
    assert.equal((await rows(p5)).length, 0, 'stock created without any stock event');
    await Promise.all([cycle.sweep(f.storeA.id), cycle.sweep(f.storeA.id)]);
    let list = await actionable(p5);
    assert.equal(list.length, 1);
    assert.equal(list[0].recommendedQuantity, '8');
    assert.equal(list[0].basis, 'THRESHOLD');
    assert.equal((await request(`/replenishment/${list[0].id}/decision`, { decision: 'REJECTED', reason: 'Not now' })).status, 201);
    await actionable(p5); await actionable(p5);
    await cycle.run(new Date(), f.storeA.id);
    await cycle.sweep(f.storeA.id);
    assert.equal((await actionable(p5)).length, 0);
    assert.equal((await rows(p5)).length, 1);
    await sell(p5, 1);
    list = await actionable(p5);
    assert.equal(list.length, 1);
    assert.equal(list[0].recommendedQuantity, '9');
    assert.equal((await rows(p5)).length, 2, 'history kept');
  });
  await t.test('Cancelled approved purchase reopens only the missing quantity', async () => {
    const p8 = await make({ stock: 20 });
    await receivedInClosed(p8, 100);
    await soldInClosed(p8, 80);
    await cycle.closeMonth(new Date(), f.storeA.id);
    const [shown] = await actionable(p8);
    assert.equal(shown.recommendedQuantity, '70');
    assert.equal(shown.basis, 'MONTHLY');
    const stale = await request(`/replenishment/${shown.id}/decision`, { decision: 'ACCEPTED', expectedQuantity: '69', unitCost: '5000' });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'RECOMMENDATION_CHANGED');
    const accepted = await request(`/replenishment/${shown.id}/decision`, { decision: 'ACCEPTED', expectedQuantity: '70', unitCost: '5000' });
    assert.equal(accepted.status, 201);
    assert.equal((await actionable(p8)).length, 0);
    assert.equal((await request(`/purchases/${accepted.body.purchaseOrder.id}/cancel`, {})).status, 201);
    const [reopened] = await actionable(p8);
    assert.equal(reopened.recommendedQuantity, '70');
    assert.notEqual(reopened.id, shown.id);
  });
  await t.test('Threshold contract min = 0 and validation after merge; changes re-evaluate at once', async () => {
    const p6 = await make({ min: 0, safety: 1 });
    await cycle.sweep(f.storeA.id);
    let [shown] = await actionable(p6);
    assert.equal(shown.recommendedQuantity, '1');
    const config = await f.prisma.storeProduct.findFirst({ where: { locationId: f.storeA.id, productId: p6.id } });
    for (const invalid of [{ minStockLevel: 1 }, { safetyStock: 0 }, { minStockLevel: '2.5', safetyStock: 5 }, { minStockLevel: -1 }])
      assert.equal((await request(`/store-products/${config.id}`, invalid, manager, 'PATCH')).status, 400, JSON.stringify(invalid));
    // A legacy configuration outside the contract can still have its price edited when the
    // form resends the unchanged thresholds; only a changed threshold must satisfy the rule.
    const legacy = await make({ stock: 50 });
    const legacyConfig = await f.prisma.storeProduct.findFirst({ where: { locationId: f.storeA.id, productId: legacy.id } });
    await f.prisma.storeProduct.update({ where: { id: legacyConfig.id }, data: { minStockLevel: '2.5', safetyStock: '6.25' } });
    await f.prisma.product.update({ where: { id: legacy.id }, data: { defaultMinStockLevel: 7, defaultSafetyStock: 3 } });
    assert.equal((await request(`/store-products/${legacyConfig.id}`, { sellingPrice: 11000, minStockLevel: '2.5', safetyStock: '6.25' }, manager, 'PATCH')).status, 200);
    assert.equal((await request(`/store-products/${legacyConfig.id}`, { minStockLevel: '2.5', safetyStock: '6' }, manager, 'PATCH')).status, 400);
    assert.equal((await request(`/products/${legacy.id}`, { name: 'Renamed legacy', defaultMinStockLevel: '7', defaultSafetyStock: '3' }, f.cookies.ADMIN, 'PATCH')).status, 200);
    assert.equal((await request(`/products/${legacy.id}`, { defaultMinStockLevel: '8' }, f.cookies.ADMIN, 'PATCH')).status, 400);
    const unchanged = await f.prisma.storeProduct.findUnique({ where: { id: legacyConfig.id } });
    assert.equal(unchanged.minStockLevel.toFixed(), '2.5');
    assert.equal(unchanged.safetyStock.toFixed(), '6.25');
    const changed = await request(`/store-products/${config.id}`, { safetyStock: 3 }, manager, 'PATCH');
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    [shown] = await actionable(p6);
    assert.equal(shown.recommendedQuantity, '3');
    assert.equal((await rows(p6)).length, 1, 'pending row refreshed, not duplicated');
  });
  await t.test('Wallet hold does not trigger; verified capture triggers the same rule once', async () => {
    const { PaymentLedger } = require('../dist/src/payments/payment-ledger');
    const ledger = f.app.get(PaymentLedger);
    const actor = await (await f.request('/auth/me', staff)).json();
    const p7 = await make({ stock: 6 });
    const payment = await ledger.reserve('ZALOPAY', { locationId: f.storeA.id, items: [{ productId: p7.id, quantity: '1' }], clientRequestId: randomUUID(), expectedTotal: '10000' }, actor);
    await cycle.sweep(f.storeA.id);
    assert.equal((await rows(p7)).length, 0, 'a hold is not a sale; usable stock before holds is still 6');
    const receipt = { id: payment.id, provider: 'ZALOPAY', amount: 10000, transId: `QA-${randomUUID()}` };
    await Promise.all([ledger.settle(receipt), ledger.settle(receipt)]);
    const after = await rows(p7);
    assert.equal(after.length, 1);
    assert.equal(after[0].recommendedQuantity.toFixed(), '5');
    assert.equal(after[0].currentStockSnapshot.toFixed(), '5');
  });
  await t.test('A rolled-back stock write publishes no recommendation', async () => {
    const p9 = await make({ stock: 1 });
    await assert.rejects(f.prisma.$transaction(async (tx) => {
      await evaluateStock(tx, f.storeA.id, [p9.id], `sale:${randomUUID()}`);
      throw new Error('rollback');
    }), /rollback/);
    assert.equal((await rows(p9)).length, 0);
  });
});
