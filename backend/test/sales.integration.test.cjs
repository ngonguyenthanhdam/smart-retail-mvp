const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
require('./test-database.cjs').prepareTestEnvironment();
const { catalogFixture } = require('./catalog-fixture.cjs');
const { businessDate, addDays } = require('../dist/src/inventory/expiry.js');

test('Atomic sales, FEFO/FIFO and historical pricing', async (t) => {
  const f = await catalogFixture(t);
  const { ADMIN: admin, STORE_MANAGER: manager, STAFF: staff } = f.cookies;
  const category = await f.fixture('category', {
    code: f.code(),
    name: 'Sales goods',
    createdAt: new Date(),
  });
  const unit = await f.fixture('unit', { code: f.code(), name: 'Piece' });
  const today = businessDate();
  async function product(trackExpiry = false, sellingPrice = '10', locationId = f.storeA.id) {
    const row = await f.fixture('product', {
      sku: f.code(),
      name: f.code(),
      categoryId: category.id,
      baseUnitId: unit.id,
      purchaseUnitId: unit.id,
      trackExpiry,
      createdAt: new Date(),
    });
    await f.fixture('storeProduct', { locationId, productId: row.id, sellingPrice });
    return row;
  }
  const lot = (p, qty, cost = '3', received = -1, expiry = null, locationId = f.storeA.id) =>
    f.fixture('inventoryLot', {
      locationId,
      productId: p.id,
      lotNumber: f.code(),
      quantityOnHand: qty,
      unitCost: cost,
      receivedDate: new Date(addDays(today, received)),
      expiryDate: expiry === null ? null : new Date(addDays(today, expiry)),
      createdAt: new Date(),
    });
  const payload = (p, quantity = '1', discountAmount = '0', locationId = f.storeA.id) => ({
    locationId,
    discountAmount,
    items: [{ productId: p.id, quantity }],
  });
  const sell = async (body, cookie = staff) => f.create('/sales', 'sale', cookie, body);
  const remaining = async (l) =>
    Number((await f.prisma.inventoryLot.findUnique({ where: { id: l.id } })).quantityOnHand);

  await t.test(
    'Staff sale consumes legacy FEFO lots, excludes expired and quarantined lots and stores rounded COGS',
    async () => {
      const p = await product(true, '12.50');
      const later = await lot(p, '5', '5', -10, 10);
      const sooner = await lot(p, '2', '3', -1, 0);
      const expired = await lot(p, '100', '1', -20, -1);
      const undated = await lot(p, '100', '1', -30);
      // State after the expiry retirement migration: an undated lot of a tracked product is quarantined.
      await f.prisma.inventoryLot.update({ where: { id: undated.id }, data: { quarantinedAt: new Date(), quarantineReason: 'MISSING_EXPIRY' } });
      const r = await sell(payload(p, '3'));
      assert.equal(r.status, 201);
      assert.equal(r.body.status, 'COMPLETED');
      assert.equal(r.body.subtotal, '37.5');
      assert.equal(r.body.discountAmount, '0');
      assert.equal(r.body.totalAmount, '37.5');
      assert.equal(r.body.items[0].discountAmount, '0');
      assert.equal('costOfGoodsSold' in r.body.items[0], false);
      assert.equal(JSON.stringify(r.body).includes('unitCost'), false);
      assert.equal(await remaining(sooner), 0);
      assert.equal(await remaining(later), 4);
      assert.equal(await remaining(expired), 100);
      assert.equal(await remaining(undated), 100);
      const detail = await (await f.request(`/sales/${r.body.id}`, manager)).json();
      assert.equal(detail.items[0].costOfGoodsSold, '11');
      const inventory = await (await f.request(`/inventory?productId=${p.id}`, manager)).json();
      assert.equal(Number(inventory.items[0].currentQuantity), 204);
      assert.equal(Number(inventory.items[0].sellableQuantity), 4);
    },
  );
  await t.test(
    'FIFO uses received date, excludes expired lots even on untracked products',
    async () => {
      const p = await product();
      const newest = await lot(p, 5, 8, -1, 1);
      const oldest = await lot(p, 2, 2, -5, 20);
      const expired = await lot(p, 100, 1, -10, -1);
      const r = await sell(payload(p, '3'));
      assert.equal(r.status, 201);
      assert.equal((await (await f.request(`/sales/${r.body.id}`, manager)).json()).items[0].costOfGoodsSold, '12');
      assert.equal(await remaining(oldest), 0);
      assert.equal(await remaining(newest), 4);
      assert.equal(await remaining(expired), 100);
    },
  );
  await t.test(
    'Staff fractional quantities and line rounding preserve COGS',
    async () => {
      const p = await product(false, '1.01');
      await lot(p, '2', '0.99');
      const r = await sell(payload(p, '0.5'));
      assert.equal(r.status, 201);
      assert.equal(r.body.subtotal, '0.51');
      assert.equal(r.body.totalAmount, '0.51');
      assert.equal((await (await f.request(`/sales/${r.body.id}`, manager)).json()).items[0].costOfGoodsSold, '0.5');
    },
  );
  await t.test(
    'Historical sale price/COGS stay fixed after store prices and lot costs change',
    async () => {
      const p = await product();
      const l = await lot(p, 5, 3);
      const r = await sell(payload(p));
      assert.equal(r.status, 201);
      await f.prisma.storeProduct.updateMany({
        where: { productId: p.id },
        data: { sellingPrice: 99 },
      });
      await f.prisma.inventoryLot.update({ where: { id: l.id }, data: { unitCost: 88 } });
      const saved = await (await f.request(`/sales/${r.body.id}`, manager)).json();
      assert.equal(saved.items[0].unitPrice, '10');
      assert.equal(saved.items[0].costOfGoodsSold, '3');
    },
  );
  await t.test(
    'Insufficient later product rolls back earlier consumption and creates no invoice',
    async () => {
      const p1 = await product();
      const p2 = await product();
      const ordered = [p1, p2].sort((a, b) => a.id.localeCompare(b.id));
      const first = await lot(ordered[0], 2);
      await lot(ordered[1], 1);
      const count = await f.prisma.sale.count();
      const r = await sell({
        ...payload(p1),
        items: ordered.map((p) => ({ productId: p.id, quantity: '2' })),
      });
      assert.equal(r.status, 409);
      assert.equal(r.body.code, 'INSUFFICIENT_STOCK');
      assert.equal(await remaining(first), 2);
      assert.equal(await f.prisma.sale.count(), count);
    },
  );
  await t.test('Only expired stock or no stock cannot be sold', async () => {
    const p = await product(true);
    const expired = await lot(p, 10, 3, -5, -1);
    const r = await sell(payload(p));
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'INSUFFICIENT_STOCK');
    assert.equal(await remaining(expired), 10);
    assert.equal((await sell(payload(await product()))).status, 409);
  });
  await t.test(
    'Concurrent last-stock sales complete once, never oversell or leave partial invoices',
    async () => {
      const p = await product();
      const l = await lot(p, 1);
      const count = await f.prisma.sale.count();
      const results = await Promise.all([sell(payload(p)), sell(payload(p))]);
      assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
      assert.equal(await remaining(l), 0);
      assert.equal(await f.prisma.sale.count(), count + 1);
      assert.equal(await f.prisma.saleItem.count({ where: { productId: p.id } }), 1);
    },
  );
  await t.test(
    'Admin and manager cannot create sales; staff cannot choose another store',
    async () => {
      const p = await product(false, '10', f.storeB.id);
      const l = await lot(p, 5, 3, -1, null, f.storeB.id);
      for (const cookie of [manager, staff])
        assert.equal((await sell(payload(p, '1', '0', f.storeB.id), cookie)).status, 403);
      assert.equal((await sell(payload(p, '1', '0', f.storeB.id), admin)).status, 403);
      assert.equal(await remaining(l), 5);
      assert.equal(
        (await sell({ items: [{ productId: p.id, quantity: '1' }] }, admin)).status,
        403,
      );
      const warehouse = await f.fixture('location', {
        code: f.code(),
        name: 'Warehouse',
        locationType: 'CENTRAL_WAREHOUSE',
        createdAt: new Date(),
      });
      assert.equal((await sell(payload(p, '1', '0', warehouse.id), admin)).status, 403);
    },
  );
  await t.test(
    'Unconfigured/inactive products, inactive settings and inactive stores are rejected',
    async () => {
      const p = await product();
      await lot(p, 10);
      await f.prisma.storeProduct.updateMany({
        where: { productId: p.id },
        data: { isActive: false },
      });
      assert.equal((await sell(payload(p))).body.code, 'PRODUCT_NOT_AVAILABLE_AT_STORE');
      await f.prisma.storeProduct.updateMany({
        where: { productId: p.id },
        data: { isActive: true },
      });
      await f.prisma.product.update({ where: { id: p.id }, data: { isActive: false } });
      assert.equal((await sell(payload(p))).body.code, 'PRODUCT_NOT_AVAILABLE_AT_STORE');
      assert.equal(
        (await sell(payload({ id: randomUUID() }))).body.code,
        'PRODUCT_NOT_AVAILABLE_AT_STORE',
      );
      await f.prisma.location.update({ where: { id: f.storeB.id }, data: { isActive: false } });
      assert.equal((await sell(payload(p, '1', '0', f.storeB.id), admin)).status, 403);
    },
  );
  await t.test(
    'Reject client prices, item discounts, duplicate lines, invalid quantities and excessive invoice discounts',
    async () => {
      const p = await product();
      const l = await lot(p, 10);
      const base = payload(p);
      const invalid = [
        { ...base, status: 'VOIDED' },
        { ...base, subtotal: '1' },
        { ...base, items: [] },
        { ...base, discountAmount: '10.01' },
        { ...base, discountAmount: '-1' },
        { ...base, items: [...base.items, ...base.items] },
      ];
      for (const change of [
        { quantity: '0' },
        { quantity: '-1' },
        { quantity: '1.00001' },
        { unitPrice: '1' },
        { discountAmount: '1' },
        { costOfGoodsSold: '1' },
      ])
        invalid.push({ ...base, items: [{ ...base.items[0], ...change }] });
      for (const body of invalid) assert.equal((await sell(body)).status, 400);
      assert.equal(await remaining(l), 10);
    },
  );
  await t.test(
    'Manual discounts remain unavailable to staff; managers cannot bypass POS restrictions',
    async () => {
      const p = await product();
      const l = await lot(p, 3);
      const rejected = await sell(payload(p, '1', '5'));
      assert.equal(rejected.status, 403);
      assert.equal(rejected.body.code, 'DISCOUNT_REQUIRES_MANAGER');
      assert.equal(await remaining(l), 3);
      assert.equal((await sell(payload(p, '1', '5'), manager)).status, 403);
    },
  );
  await t.test(
    'Counted units reject fractions while weighed units retain decimal quantities',
    async () => {
      const counted = await f.fixture('unit', { code: f.code(), name: 'Bó', allowFraction: false });
      const p = await product();
      await f.prisma.product.update({ where: { id: p.id }, data: { baseUnitId: counted.id } });
      const l = await lot(p, 3);
      const rejected = await sell(payload(p, '0.5'));
      assert.equal(rejected.status, 400);
      assert.equal(rejected.body.code, 'WHOLE_QUANTITY_REQUIRED');
      assert.equal(await remaining(l), 3);
      assert.equal((await sell(payload(p, '1'))).status, 201);
    },
  );
  await t.test(
    'Retrying the same checkout returns its saved invoice without deducting again',
    async () => {
      const p = await product();
      const l = await lot(p, 10);
      const body = { ...payload(p, '2'), clientRequestId: randomUUID(), expectedTotal: '20' };
      const first = await sell(body);
      const replay = await sell(body);
      assert.equal(first.status, 201);
      assert.equal(replay.status, 201);
      assert.equal(first.body.id, replay.body.id);
      assert.equal(await remaining(l), 8);
      const changed = await sell({ ...body, items: [{ productId: p.id, quantity: '3' }] });
      assert.equal(changed.status, 409);
      assert.equal(changed.body.code, 'SALE_REQUEST_CONFLICT');
      const anotherActor = await sell(body, manager);
      assert.equal(anotherActor.status, 403);
      assert.equal(await remaining(l), 8);
    },
  );
  await t.test(
    'Concurrent copies of one checkout create one invoice even when enough stock exists for both',
    async () => {
      const p = await product();
      const l = await lot(p, 10);
      const count = await f.prisma.sale.count();
      const body = { ...payload(p, '2'), clientRequestId: randomUUID(), expectedTotal: '20' };
      const results = await Promise.all([sell(body), sell(body)]);
      const completed = results.filter((result) => result.status === 201);
      assert.ok(completed.length >= 1);
      assert.ok(results.every((result) => result.status === 201 || result.status === 409));
      assert.equal(new Set(completed.map((result) => result.body.id)).size, 1);
      const replay = await sell(body);
      assert.equal(replay.status, 201);
      assert.equal(replay.body.id, completed[0].body.id);
      assert.equal(await remaining(l), 8);
      assert.equal(await f.prisma.sale.count(), count + 1);
      assert.equal(
        await f.prisma.sale.count({ where: { clientRequestId: body.clientRequestId } }),
        1,
      );
      assert.equal(await f.prisma.saleItem.count({ where: { productId: p.id } }), 1);
    },
  );
  await t.test('Changed prices require a new confirmation before stock is consumed', async () => {
    const p = await product();
    const l = await lot(p, 3);
    const result = await sell({ ...payload(p), expectedTotal: '9' });
    assert.equal(result.status, 409);
    assert.equal(result.body.code, 'PRICE_CHANGED');
    assert.equal(await remaining(l), 3);
  });
  await t.test('Payment reservations, receipt retries and cash use the same inventory ledger', async t => {
    const { PaymentLedger } = require('../dist/src/payments/payment-ledger');
    const ledger = f.app.get(PaymentLedger);
    const actor = await (await f.request('/auth/me', staff)).json();
    const p = await product();
    const held = await lot(p, 3);
    const body = { ...payload(p, '2'), clientRequestId: randomUUID(), expectedTotal: '20' };
    const [payment, replay] = await Promise.all([
      ledger.reserve('ZALOPAY', body, actor), ledger.reserve('ZALOPAY', body, actor),
    ]);
    assert.equal(replay.id, payment.id);
    assert.equal(await remaining(held), 3);
    assert.equal(await f.prisma.paymentReservation.count({ where: { paymentId: payment.id } }), 1);
    assert.equal((await sell(body)).body.code, 'SALE_REQUEST_CONFLICT');
    const earlier = await lot(p, 8, '4', -10);
    const receipt = { id: payment.id, provider: 'ZALOPAY', amount: 20, transId: randomUUID() };
    await assert.rejects(ledger.settle({ ...receipt, amount: 19 }));
    const invoices = await Promise.all([ledger.settle(receipt), ledger.settle(receipt)]);
    assert.equal(invoices[0], invoices[1]);
    assert.equal(await remaining(held), 1);
    assert.equal(await remaining(earlier), 8);
    assert.equal(await f.prisma.paymentReservation.count({ where: { paymentId: payment.id } }), 0);
    await assert.rejects(ledger.release('ZALOPAY', payment.id, 'FAILED'));

    const cancelled = await ledger.reserve('ZALOPAY', { ...body, clientRequestId: randomUUID() }, actor);
    t.after(() => f.prisma.payment.delete({ where: { id: cancelled.id } }));
    await ledger.release('ZALOPAY', cancelled.id, 'CANCELLED');
    assert.equal(await f.prisma.paymentReservation.count({ where: { paymentId: cancelled.id } }), 0);
    assert.equal((await sell(payload(p))).body.paymentMethod, 'CASH');
    assert.equal(await remaining(earlier), 7);
    await assert.rejects(ledger.settle({ ...receipt, id: cancelled.id, transId: randomUUID() }));
    const review = await f.prisma.payment.findUniqueOrThrow({ where: { id: cancelled.id } });
    assert.ok(review.paidAt);
    assert.equal(review.status, 'REVIEW_REQUIRED');
    assert.equal(review.saleId, null);
  });
  await t.test('Sandbox orders hold stock, query verified receipts, and count each verified sale once', async t => {
    const { ZaloPayGateway } = require('../dist/src/payments/zalopay-gateway');
    const { ZaloPayService } = require('../dist/src/payments/zalopay.service');
    const gateway = f.app.get(ZaloPayGateway);
    const service = f.app.get(ZaloPayService);
    t.mock.getter(gateway, 'enabled', () => true);
    t.mock.getter(gateway, 'appId', () => 'mock');
    const created = t.mock.method(gateway, 'create', async () => ({
      return_code: 1, sub_return_code: 1, order_url: 'https://sbgateway.zalopay.vn/openinapp?test=1',
    }));
    let result;
    let canCancel = true;
    t.mock.method(gateway, 'status', async action => action === 'cancel' ?
      { return_code: canCancel ? 1 : 2, sub_return_code: canCancel ? 0 : -403 } : result);
    const p = await product(false, '7500');
    const stock = await lot(p, 4);
    const endpoint = '/payments/zalopay';
    const submit = async body => {
      const r = await f.request(endpoint, staff, 'POST', body);
      assert.equal(r.status, 201);
      return r.json();
    };
    const make = () => ({ ...payload(p), expectedTotal:'7500',clientRequestId:randomUUID() });
    const due = async id => {
      await f.prisma.payment.update({where:{id},data:{nextCheck:new Date(0)}});
      await service.tick();
    };
    const body = make(), pending = await submit(body);
    assert.ok(pending.qr);
    assert.equal((await submit(body)).id,pending.id);
    assert.equal(created.mock.callCount(),1);
    assert.equal((await f.request(endpoint, manager, 'POST', body)).status,403);
    assert.equal((await f.request(endpoint+'/'+pending.id, manager)).status,403);
    assert.equal(await remaining(stock),4);
    const report = async () => (await (await f.request('/reports/dashboard?locationId='+f.storeA.id,admin)).json()).metrics;
    const baseline=await report();
    // Contract 01: a verified PAID Sandbox payment linked to a COMPLETED sale is business
    // revenue for the project, counted once. Pending/failed/cancelled/expired/review are not.
    const expectPaid = async (paidSales) => {
      const now = await report();
      assert.equal(Number(now.revenue) - Number(baseline.revenue), 7500 * paidSales);
      assert.equal(now.invoices - baseline.invoices, paidSales);
      assert.equal(Number(now.quantity) - Number(baseline.quantity), paidSales);
    };
    result={return_code:1,sub_return_code:1,amount:7499,zp_trans_id:'901234567890123456'};
    await due(pending.id);
    assert.equal((await f.prisma.payment.findUniqueOrThrow({where:{id:pending.id}})).status,'REVIEW_REQUIRED');
    await expectPaid(0);
    result.amount=7500;
    await due(pending.id);
    await due(pending.id);
    const paid=await (await f.request(endpoint+'/'+pending.id,staff)).json();
    assert.equal(paid.status,'PAID');
    assert.equal(paid.transId,result.zp_trans_id);
    assert.equal(await remaining(stock),3);
    assert.equal((await f.prisma.sale.findUniqueOrThrow({where:{id:paid.saleId}})).isSandbox,true);
    await expectPaid(1);
    assert.equal((await f.prisma.$queryRaw`SELECT COUNT(*)::int n FROM v_sales_daily_facts WHERE product_id = ${p.id}::uuid`)[0].n,0);
    for (const expected of ['CANCELLED','EXPIRED','FAILED']) {
      const order=await submit(make());
      result={return_code:3,sub_return_code:0,is_processing:true};
      if(expected==='CANCELLED') await f.request(endpoint+'/'+order.id+'/cancel',staff,'POST',{});
      if(expected==='EXPIRED') await f.prisma.payment.update({where:{id:order.id},data:{createdAt:new Date(Date.now()-301000)}});
      if(expected==='FAILED') result={return_code:2,sub_return_code:0,is_processing:false};
      await due(order.id);
      assert.equal((await f.prisma.payment.findUniqueOrThrow({where:{id:order.id}})).status,expected);
      assert.equal(await f.prisma.paymentReservation.count({where:{paymentId:order.id}}),0);
    }
    // A timeout can hide an otherwise payable order. Query the same ID before
    // cancelling that inaccessible QR and releasing the reservation.
    created.mock.mockImplementationOnce(async () => { throw new Error('response lost'); });
    const lost = await submit(make());
    assert.equal(lost.status, 'VERIFYING');
    assert.equal(lost.qr, null);
    result = { return_code: 3, sub_return_code: 0, is_processing: true };
    await due(lost.id);
    assert.equal((await f.prisma.payment.findUniqueOrThrow({where:{id:lost.id}})).status, 'FAILED');
    assert.equal(await f.prisma.paymentReservation.count({where:{paymentId:lost.id}}), 0);
    const race=await submit(make());
    canCancel=false;result={return_code:3,sub_return_code:0,is_processing:true};
    await f.request(endpoint+'/'+race.id+'/cancel',staff,'POST',{});
    await due(race.id);
    assert.equal(await f.prisma.paymentReservation.count({where:{paymentId:race.id}}),1);
    result={return_code:1,sub_return_code:1,amount:7500,zp_trans_id:'901234567890123457'};
    await due(race.id);
    assert.equal((await f.prisma.payment.findUniqueOrThrow({where:{id:race.id}})).status,'PAID');
    assert.equal(await remaining(stock),2);
    await expectPaid(2);
    // The next query runs after the local deadline. A verified wallet payment still wins.
    const late = await submit(make());
    await f.prisma.payment.update({ where: { id: late.id }, data: { createdAt: new Date(Date.now()-301000) } });
    result = { return_code: 1, sub_return_code: 1, amount: 7500, zp_trans_id: '901234567890123458' };
    await due(late.id);
    await due(late.id);
    assert.equal((await f.prisma.payment.findUniqueOrThrow({ where: { id: late.id } })).status, 'PAID');
    assert.equal(await remaining(stock), 1);
    await expectPaid(3);
  });
  await t.test('Retired checkout routes are absent and historical holds protect only reserved stock', async t => {
    for (const [path, method] of [['register', 'GET'], ['ipn', 'POST'], ['', 'POST']]) {
      assert.equal((await f.request('/payments/momo/' + path, staff, method)).status, 404);
    }
    const actor = await (await f.request('/auth/me', staff)).json();
    const p = await product();
    const stock = await lot(p, 3);
    const id = randomUUID();
    await f.prisma.payment.create({ data: { id, provider: 'MOMO', requestId: randomUUID(),
      requestHash: '0'.repeat(64), userId: actor.id, locationId: f.storeA.id, amount: 10,
      snapshot: {}, status: 'PENDING', reservations: { create: { lotId: stock.id, quantity: 2 } } } });
    t.after(() => f.prisma.payment.delete({ where: { id } }));
    const sale = await sell(payload(p));
    assert.equal(sale.status, 201);
    assert.equal(sale.body.paymentMethod, 'CASH');
    assert.equal(await remaining(stock), 2);
    assert.equal((await sell(payload(p))).body.code, 'INSUFFICIENT_STOCK');
    assert.equal((await sell({ ...payload(p), clientRequestId: id })).body.code, 'SALE_REQUEST_CONFLICT');
  });

});
