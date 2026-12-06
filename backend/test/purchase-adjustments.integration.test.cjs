const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
require('./test-database.cjs').prepareTestEnvironment();
const { catalogFixture } = require('./catalog-fixture.cjs');

test('Received purchases change only by provable deltas on their own lots', async (t) => {
  const f = await catalogFixture(t);
  const { ADMIN: admin, STORE_MANAGER: manager, STAFF: staff } = f.cookies;
  const { receivedSince } = require('../dist/src/replenishment/evaluate-stock.js');
  const piece = await f.fixture('unit', { code: f.code(), name: 'Piece', allowFraction: false });
  const carton = await f.fixture('unit', { code: f.code(), name: 'Carton', allowFraction: false });
  const kg = await f.fixture('unit', { code: f.code(), name: 'Kg', allowFraction: true });
  const make = async (name, unit = piece, ratio = 1, purchaseUnit = unit) => {
    const p = await f.fixture('product', { sku: f.code(), name, baseUnitId: unit.id, purchaseUnitId: purchaseUnit.id,
      purchaseToBaseRatio: ratio, createdAt: new Date() });
    await f.fixture('storeProduct', { locationId: f.storeA.id, productId: p.id, sellingPrice: 50, minStockLevel: 0, safetyStock: 1 });
    return p;
  };
  const p1 = await make('Water');
  const p2 = await make('Juice');
  const cans = await make('Cans (legacy carton of 24)', piece, 24, carton);
  const rice = await make('Rice', kg);
  const call = async (path, body, cookie = manager, method = 'POST') => {
    const r = await f.request(path, cookie, method, body);
    return { status: r.status, body: await r.json() };
  };
  const purchase = async (items) => {
    const r = await f.create('/purchases', 'purchaseOrder', manager, { locationId: f.storeA.id, orderedAt: new Date().toISOString(),
      items: items.map(([product, purchaseQuantity, unitCost = 10]) => ({ productId: product.id, purchaseQuantity, unitCost })) });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };
  const receive = async (items) => {
    const order = await purchase(items);
    const r = await call(`/purchases/${order.id}/receive`, {});
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };
  const sell = async (product, quantity) => {
    const r = await f.create('/sales', 'sale', staff, { locationId: f.storeA.id, clientRequestId: randomUUID(),
      items: [{ productId: product.id, quantity: String(quantity) }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };
  const lotOf = (item) => f.prisma.inventoryLot.findFirstOrThrow({ where: { purchaseOrderItemId: item.id } });
  const qty = async (item) => (await lotOf(item)).quantityOnHand.toFixed();
  const adjust = (order, items, extra = {}) => call(`/purchases/${order.id}/adjust`, {
    reason: 'Supplier counted again', idempotencyKey: randomUUID(), expectedRevision: order.revision,
    items: items.map(([item, purchaseQuantity, unitCost, productId]) => ({ id: item?.id, productId: productId ?? item.productId,
      purchaseQuantity, unitCost: unitCost ?? item.unitCost })), ...extra });
  const detail = async (order) => (await call(`/purchases/${order.id}`, undefined, manager, 'GET')).body;

  await t.test('Draft: revisioned edit, cancel and delete never change on-hand stock', async () => {
    const before = await f.prisma.inventoryLot.count({ where: { productId: p1.id } });
    const draft = await purchase([[p1, 5]]);
    assert.equal(draft.revision, 0);
    const body = { locationId: f.storeA.id, orderedAt: new Date().toISOString(), note: 'Edited',
      items: [{ productId: p1.id, purchaseQuantity: 7, unitCost: 11 }] };
    const edited = await call(`/purchases/${draft.id}`, { ...body, expectedRevision: 0 }, manager, 'PATCH');
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(edited.body.revision, 1);
    const stale = await call(`/purchases/${draft.id}`, { ...body, expectedRevision: 0 }, manager, 'PATCH');
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'REVISION_CONFLICT');
    // A draft cannot be deleted directly: cancel it first, then the cancelled draft is hard deleted.
    const early = await call(`/purchases/${draft.id}`, undefined, manager, 'DELETE');
    assert.equal(early.status, 409);
    assert.equal(early.body.code, 'PURCHASE_CANCEL_FIRST');
    assert.equal((await call(`/purchases/${draft.id}/cancel`, {})).status, 201);
    assert.equal(await f.prisma.inventoryLot.count({ where: { productId: p1.id } }), before);
    assert.equal((await call(`/purchases/${draft.id}`, undefined, staff, 'DELETE')).status, 403);
    const gone = await call(`/purchases/${draft.id}`, undefined, manager, 'DELETE');
    assert.equal(gone.status, 200);
    assert.equal(gone.body.mode, 'HARD');
    assert.equal(await f.prisma.purchaseOrder.count({ where: { id: draft.id } }), 0);
    assert.equal(await f.prisma.aiAuditEvent.count({ where: { action: 'PURCHASE_DRAFT_DELETED', recordId: draft.id } }), 1);
  });

  await t.test('Deleting a received or received-then-cancelled purchase only hides it', async () => {
    const order = await receive([[p1, 4]]);
    const lots = await f.prisma.inventoryLot.findMany({ where: { purchaseOrderItemId: order.items[0].id } });
    assert.equal(lots.length, 1);
    const hidden = await call(`/purchases/${order.id}`, undefined, manager, 'DELETE');
    assert.equal(hidden.status, 200, JSON.stringify(hidden.body));
    assert.equal(hidden.body.mode, 'SOFT');
    // Data is kept: the order, its lines and its lot are unchanged.
    assert.equal(await f.prisma.purchaseOrder.count({ where: { id: order.id, status: 'RECEIVED' } }), 1);
    const after = await f.prisma.inventoryLot.findMany({ where: { purchaseOrderItemId: order.items[0].id } });
    assert.equal(after[0].quantityOnHand.toFixed(), lots[0].quantityOnHand.toFixed());
    assert.equal(await f.prisma.aiAuditEvent.count({ where: { action: 'PURCHASE_HIDDEN', recordId: order.id } }), 1);
    // Hidden from the purchase screens and from further changes.
    assert.equal((await call(`/purchases/${order.id}`, undefined, manager, 'GET')).status, 404);
    const list = await call(`/purchases?pageSize=100`, undefined, manager, 'GET');
    assert.ok(!list.body.items.some((p) => p.id === order.id));
    assert.equal((await call(`/purchases/${order.id}`, undefined, manager, 'DELETE')).status, 404);
    assert.equal((await call(`/purchases/${order.id}/cancel`, { reason: 'x', idempotencyKey: randomUUID(), expectedRevision: 1 }, manager, 'POST')).status, 404);

    const reversed = await receive([[p1, 2]]);
    const cancel = await call(`/purchases/${reversed.id}/cancel`, { reason: 'Wrong supplier', idempotencyKey: randomUUID(), expectedRevision: reversed.revision }, manager, 'POST');
    assert.equal(cancel.status, 201, JSON.stringify(cancel.body));
    const soft = await call(`/purchases/${reversed.id}`, undefined, manager, 'DELETE');
    assert.equal(soft.body.mode, 'SOFT');
    assert.equal(await f.prisma.purchaseAdjustment.count({ where: { purchaseOrderId: reversed.id } }), 1);
  });

  await t.test('100 -> 80 with enough free stock; 80 -> 100; COGS of earlier sales never changes', async () => {
    let order = await receive([[p1, 100]]);
    const item = order.items[0];
    const sale = await sell(p1, 50);
    const cogsBefore = (await f.prisma.saleItem.findFirstOrThrow({ where: { saleId: sale.id } })).costOfGoodsSold.toFixed();
    const down = await adjust(order, [[item, 80]]);
    assert.equal(down.status, 201, JSON.stringify(down.body));
    assert.equal(await qty(item), '30');
    assert.equal(down.body.totalCost, '800');
    assert.equal(down.body.items[0].baseQuantity, '80');
    order = down.body;
    const up = await adjust(order, [[item, 100]]);
    assert.equal(up.status, 201);
    assert.equal(await qty(item), '50');
    order = up.body;
    assert.equal((await f.prisma.saleItem.findFirstOrThrow({ where: { saleId: sale.id } })).costOfGoodsSold.toFixed(), cogsBefore);
    // Only 15 left: a -20 decrease changes nothing at all.
    await sell(p1, 35);
    const refused = await adjust(order, [[item, 80]]);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'PURCHASE_ADJUSTMENT_UNSAFE');
    assert.deepEqual(refused.body.lines, [{ itemId: item.id, code: 'DECREASE_EXCEEDS_FREE_STOCK', maxDecrease: '15' }]);
    assert.equal(await qty(item), '15');
    const now = await detail(order);
    assert.equal(now.items[0].baseQuantity, '100');
    assert.equal(now.totalCost, '1000');
    assert.equal(now.revision, order.revision);
    assert.deepEqual(now.adjustability[0], { itemId: item.id, productId: p1.id, lotId: (await lotOf(item)).id,
      receivedBaseQuantity: '100', onHand: '15', held: '0', sold: '85', maxDecrease: '15', canReverse: false,
      canChangeCost: false, blockers: ['PARTLY_SOLD'] });
    assert.equal(now.adjustments.length, 2);
    assert.deepEqual(now.adjustments.map((a) => a.delta[0].baseDelta), ['-20', '20']);
    assert.equal(now.adjustments[0].before.lines[0].baseQuantity, '100');
    assert.equal(now.adjustments[0].after.lines[0].baseQuantity, '80');
    // Cost cannot be rewritten once part of the line was sold.
    const cost = await adjust(now, [[item, 100, '12']]);
    assert.equal(cost.status, 409);
    assert.equal(cost.body.lines[0].code, 'COST_CHANGE_AFTER_SALE');
  });

  await t.test('A payment hold protects reserved stock from a decrease', async () => {
    const order = await receive([[p2, 100]]);
    const { PaymentLedger } = require('../dist/src/payments/payment-ledger');
    const ledger = f.app.get(PaymentLedger);
    const actor = await (await f.request('/auth/me', staff)).json();
    const payment = await ledger.reserve('ZALOPAY', { locationId: f.storeA.id, items: [{ productId: p2.id, quantity: '85' }],
      clientRequestId: randomUUID(), expectedTotal: '4250' }, actor);
    const held = await adjust(order, [[order.items[0], 80]]);
    assert.equal(held.status, 409);
    assert.equal(held.body.lines[0].maxDecrease, '15');
    assert.equal(await qty(order.items[0]), '100');
    await ledger.release('ZALOPAY', payment.id, 'CANCELLED');
    assert.equal((await adjust(order, [[order.items[0], 80]])).status, 201);
    assert.equal(await qty(order.items[0]), '80');
  });

  await t.test('Untouched line: cost change updates its lot; product swap reverses the old line atomically', async () => {
    let order = await receive([[p1, 10, 10], [p2, 5, 10]]);
    const [a, b] = order.items;
    const priced = await adjust(order, [[a, 10, '8'], [b, 5]]);
    assert.equal(priced.status, 201, JSON.stringify(priced.body));
    assert.equal((await lotOf(a)).unitCost.toFixed(), '8');
    order = priced.body;
    const swapped = await adjust(order, [[a, 10, '8'], [b, 4, '10', rice.id]]);
    assert.equal(swapped.status, 201, JSON.stringify(swapped.body));
    assert.equal(await qty(b), '0');
    assert.ok((await f.prisma.purchaseOrderItem.findUniqueOrThrow({ where: { id: b.id } })).reversedAt);
    const added = swapped.body.items.find((i) => i.productId === rice.id && !i.reversedAt);
    assert.equal(await qty(added), '4');
    assert.equal(swapped.body.totalCost, '120');
  });

  await t.test('Cancel reverses all lines only when every line is provable; idempotent retries', async () => {
    // A fresh product so the sale can only come from this purchase's own lot.
    const fresh = await make('Fresh only');
    const partly = await receive([[p1, 10], [fresh, 10]]);
    await sell(fresh, 1);
    const cancel = (order, key = randomUUID()) => call(`/purchases/${order.id}/cancel`,
      { reason: 'Wrong delivery', idempotencyKey: key, expectedRevision: order.revision });
    const refused = await cancel(partly);
    assert.equal(refused.status, 409);
    const line = (product) => partly.items.find((i) => i.productId === product.id);
    assert.deepEqual(refused.body.lines, [{ itemId: line(fresh).id, code: 'LINE_NOT_FULLY_REVERSIBLE' }]);
    assert.equal(await qty(line(p1)), '10');
    assert.equal(await qty(line(fresh)), '9');
    assert.equal((await detail(partly)).status, 'RECEIVED');
    const clean = await receive([[p1, 6], [cans, 2]]);
    const cansLine = clean.items.find((i) => i.productId === cans.id);
    assert.equal(await qty(cansLine), '48', 'legacy carton line received in base units');
    const key = randomUUID();
    const results = await Promise.all([cancel(clean, key), cancel(clean, key)]);
    assert.deepEqual(results.map((r) => r.status), [201, 201]);
    assert.equal(results[0].body.status, 'CANCELLED');
    assert.ok(results[0].body.cancelledAt);
    assert.equal(await f.prisma.purchaseAdjustment.count({ where: { purchaseOrderId: clean.id } }), 1);
    for (const item of clean.items) assert.equal(await qty(item), '0');
    assert.equal((await receivedSince(f.prisma, f.storeA.id, cans.id, new Date(Date.now() - 86400000))).toFixed(), '0');
    const reused = await call(`/purchases/${clean.id}/cancel`, { reason: 'Different', idempotencyKey: key, expectedRevision: 0 });
    assert.equal(reused.status, 409);
    assert.equal(reused.body.code, 'IDEMPOTENCY_KEY_REUSED');
  });

  await t.test('Two people with the same revision: one change wins; carton line keeps its locked ratio', async () => {
    const order = await receive([[cans, 2]]);
    const [first, second] = await Promise.all([adjust(order, [[order.items[0], 3]]), adjust(order, [[order.items[0], 1]])]);
    assert.deepEqual([first.status, second.status].sort(), [201, 409]);
    const won = [first, second].find((r) => r.status === 201).body;
    assert.equal(await qty(order.items[0]), won.items[0].baseQuantity);
    assert.ok(['72', '24'].includes(won.items[0].baseQuantity));
    // Changing the product ratio later does not re-interpret received lines.
    await f.prisma.product.update({ where: { id: cans.id }, data: { purchaseToBaseRatio: 12 } });
    const again = await adjust(won, [[won.items[0], 2]]);
    assert.equal(again.status, 201, JSON.stringify(again.body));
    assert.equal(await qty(order.items[0]), '48');
    await f.prisma.product.update({ where: { id: cans.id }, data: { purchaseToBaseRatio: 24 } });
  });

  await t.test('A historical line without its own lot is never rebalanced from another lot', async () => {
    const legacy = await f.fixture('purchaseOrder', { orderNumber: `QA-${f.code()}`, locationId: f.storeA.id, status: 'RECEIVED',
      orderedAt: new Date(), receivedAt: new Date(), createdAt: new Date(),
      items: { create: [{ productId: p1.id, purchaseQuantity: 5, baseQuantity: 5, unitCost: 10, lineTotal: 50 }] } });
    const loaded = await detail(legacy);
    assert.deepEqual(loaded.adjustability[0].blockers, ['LINE_WITHOUT_LOT']);
    const refused = await adjust(loaded, [[loaded.items[0], 4]]);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.lines[0].code, 'LINE_WITHOUT_LOT');
    const noteOnly = await adjust(loaded, [[loaded.items[0], 5]], { note: 'Checked against paper receipt' });
    assert.equal(noteOnly.status, 201, JSON.stringify(noteOnly.body));
    assert.equal(noteOnly.body.note, 'Checked against paper receipt');
  });

  await t.test('Validation: whole counted units, fractional kg, reason, key and revision required, scope', async () => {
    assert.equal((await call('/purchases', { locationId: f.storeA.id, orderedAt: new Date().toISOString(),
      items: [{ productId: p1.id, purchaseQuantity: '1.5', unitCost: 10 }] })).status, 400);
    const kgOrder = await receive([[rice, '1.25']]);
    assert.equal(await qty(kgOrder.items[0]), '1.25');
    for (const body of [{}, { reason: ' ', idempotencyKey: randomUUID(), expectedRevision: 1 },
      { reason: 'x', idempotencyKey: 'short', expectedRevision: 1 }, { reason: 'x', idempotencyKey: randomUUID() }])
      assert.equal((await call(`/purchases/${kgOrder.id}/adjust`, { ...body, items: [] })).status, 400, JSON.stringify(body));
    const valid = { reason: 'x', idempotencyKey: randomUUID(), expectedRevision: kgOrder.revision,
      items: [{ id: kgOrder.items[0].id, productId: rice.id, purchaseQuantity: '1', unitCost: 10 }] };
    assert.equal((await call(`/purchases/${kgOrder.id}/adjust`, valid, staff)).status, 403);
    const foreign = await f.fixture('purchaseOrder', { orderNumber: `QA-${f.code()}`, locationId: f.storeB.id, status: 'RECEIVED',
      orderedAt: new Date(), receivedAt: new Date(), createdAt: new Date() });
    assert.equal((await call(`/purchases/${foreign.id}/adjust`, valid)).status, 404);
    assert.equal((await call(`/purchases/${kgOrder.id}/adjust`, valid, admin)).status, 201);
  });
});
