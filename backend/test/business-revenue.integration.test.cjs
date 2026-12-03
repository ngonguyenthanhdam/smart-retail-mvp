const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
require('./test-database.cjs').prepareTestEnvironment();
const { catalogFixture } = require('./catalog-fixture.cjs');

// Audit case (DB thường, 30/11/2026): 1 CASH 15.000 on 20/11 and 2 verified ZaloPay Sandbox
// 7.500 on 29/11 in one store must contribute 30.000 / 3 invoices to the Dashboard.
test('Dashboard counts every valid business invoice once, including verified Sandbox wallet sales', async (t) => {
  const f = await catalogFixture(t);
  const { ADMIN: admin, STORE_MANAGER: manager, STAFF: staff } = f.cookies;
  const { PaymentLedger } = require('../dist/src/payments/payment-ledger');
  const ledger = f.app.get(PaymentLedger);
  const actor = await (await f.request('/auth/me', staff)).json();
  const unit = await f.fixture('unit', { code: f.code(), name: 'Piece', allowFraction: false });
  const product = async (name) => {
    const p = await f.fixture('product', { sku: f.code(), name, baseUnitId: unit.id, purchaseUnitId: unit.id, createdAt: new Date() });
    await f.fixture('storeProduct', { locationId: f.storeA.id, productId: p.id, sellingPrice: 7500, minStockLevel: 5, safetyStock: 10 });
    await f.fixture('inventoryLot', { locationId: f.storeA.id, productId: p.id, lotNumber: f.code(), quantityOnHand: 20,
      unitCost: 3000, receivedDate: new Date('2026-11-01'), createdAt: new Date() });
    return p;
  };
  const a = await product('Revenue A');
  const b = await product('Revenue B');
  const at = (iso) => new Date(iso);
  const dashboard = async (query, cookie = admin) => {
    const r = await f.request(`/reports/dashboard?${new URLSearchParams(query)}`, cookie);
    return { status: r.status, body: await r.json() };
  };
  const report = async (query) => {
    const r = await dashboard({ from: '2026-11-20', to: '2026-11-29', locationId: f.storeA.id, ...query });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  const wallet = async (items = [{ productId: a.id, quantity: '1' }]) => {
    const payment = await ledger.reserve('ZALOPAY', { locationId: f.storeA.id, items, clientRequestId: randomUUID(), expectedTotal: '7500' }, actor);
    return payment;
  };

  // CASH: two lines in one invoice (no money multiplication through joins).
  const cash = await f.create('/sales', 'sale', staff, { locationId: f.storeA.id, clientRequestId: randomUUID(),
    items: [{ productId: a.id, quantity: '1' }, { productId: b.id, quantity: '1' }] });
  assert.equal(cash.status, 201, JSON.stringify(cash.body));
  assert.equal(cash.body.totalAmount, '15000');
  await f.prisma.sale.update({ where: { id: cash.body.id }, data: { soldAt: at('2026-11-20T03:00:00Z') } });

  // Two verified wallet receipts; the second settle of the same receipt is a retry.
  const paidSales = [];
  for (let i = 0; i < 2; i++) {
    const payment = await wallet();
    const receipt = { id: payment.id, provider: 'ZALOPAY', amount: 7500, transId: `QA-${randomUUID()}` };
    const saleId = await ledger.settle(receipt);
    assert.equal(await ledger.settle(receipt), saleId, 'Repeated query/settle must not create another invoice');
    paidSales.push(saleId);
    await f.prisma.sale.update({ where: { id: saleId }, data: { soldAt: at('2026-11-29T05:00:00Z') } });
  }

  // States that must never contribute revenue (one open payment per register at a time).
  const cancelled = await wallet();
  await ledger.release('ZALOPAY', cancelled.id, 'CANCELLED');
  // Receipt evidence without invoice (review) is recorded on another register: one open payment per register.
  const managerUser = await (await f.request('/auth/me', manager)).json();
  await f.prisma.payment.create({ data: { id: randomUUID(), requestId: randomUUID(), requestHash: '1'.repeat(64), provider: 'ZALOPAY',
    locationId: f.storeA.id, userId: managerUser.id, amount: 7500, snapshot: {}, status: 'REVIEW_REQUIRED', transId: `QA-${randomUUID()}`, paidAt: new Date() } });
  const failed = await wallet();
  await ledger.release('ZALOPAY', failed.id, 'FAILED');
  const expired = await wallet();
  await ledger.release('ZALOPAY', expired.id, 'EXPIRED');
  const pending = await wallet();
  const line = (p, quantity, total, cost) => ({ productId: p.id, quantity, unitPrice: total / quantity, discountAmount: 0, lineTotal: total, costOfGoodsSold: cost, promotionFlag: false });
  const sale = (data, items) => f.fixture('sale', { invoiceNumber: `QA-${f.code()}`, subtotal: data.totalAmount, discountAmount: 0,
    createdAt: new Date(), status: 'COMPLETED', ...data, items: { create: items } });
  await sale({ locationId: f.storeA.id, soldAt: at('2026-11-29T06:00:00Z'), totalAmount: 99000, status: 'VOIDED', paymentMethod: 'CASH' }, [line(a, 1, 99000, 1)]);
  await sale({ locationId: f.storeA.id, soldAt: at('2026-11-29T06:00:00Z'), totalAmount: 7500, paymentMethod: 'ZALOPAY', isSandbox: true }, [line(a, 1, 7500, 3000)]);
  const mismatch = await sale({ locationId: f.storeA.id, soldAt: at('2026-11-29T06:00:00Z'), totalAmount: 7500, paymentMethod: 'ZALOPAY', isSandbox: true }, [line(a, 1, 7500, 3000)]);
  await f.prisma.payment.create({ data: { id: randomUUID(), requestId: randomUUID(), requestHash: '0'.repeat(64), provider: 'ZALOPAY',
    locationId: f.storeA.id, userId: actor.id, amount: 7400, snapshot: {}, status: 'PAID', transId: `QA-${randomUUID()}`, paidAt: new Date(), saleId: mismatch.id } });
  // Store B legacy invoices (payment_method NULL) around VN midnight of 29/11.
  await sale({ locationId: f.storeB.id, soldAt: at('2026-11-29T16:59:59.999Z'), totalAmount: 10000 }, [line(a, 2, 10000, 4000)]);
  await sale({ locationId: f.storeB.id, soldAt: at('2026-11-29T17:00:00.000Z'), totalAmount: 5000 }, [line(a, 1, 5000, 2000)]);

  await t.test('All methods: 30.000 / 3 invoices with consistent COGS, quantity, trend and ranking', async () => {
    const r = await report();
    assert.equal(Number(r.metrics.revenue), 30000);
    assert.equal(r.metrics.invoices, 3);
    assert.equal(r.paymentMethod, null);
    assert.equal(Number(r.metrics.quantity), 4);
    assert.equal(Number(r.metrics.cogs), 12000);
    assert.equal(Number(r.metrics.grossProfit), 18000);
    assert.equal(Number(r.metrics.estimatedOperatingProfit), 18000);
    const trend = Object.fromEntries(r.trend.filter((d) => Number(d.revenue)).map((d) => [d.date, Number(d.revenue)]));
    assert.deepEqual(trend, { '2026-11-20': 15000, '2026-11-29': 15000 });
    assert.deepEqual(r.topProducts.map((p) => [p.id, Number(p.quantity)]), [[a.id, 3], [b.id, 1]]);
    // Direct reconciliation against invoice totals and line totals (no join multiplication).
    const [direct] = await f.prisma.$queryRaw`SELECT SUM(s.total_amount)::text AS revenue, COUNT(*)::int AS invoices
      FROM sales s WHERE s.location_id = ${f.storeA.id}::uuid AND s.status = 'COMPLETED' AND s.id IN (${cash.body.id}::uuid, ${paidSales[0]}::uuid, ${paidSales[1]}::uuid)`;
    assert.equal(Number(direct.revenue), Number(r.metrics.revenue));
    assert.equal(direct.invoices, r.metrics.invoices);
  });
  await t.test('Payment method filter: ZALOPAY 15.000 / 2, CASH 15.000 / 1, expenses scope explicit', async () => {
    const zalo = await report({ paymentMethod: 'ZALOPAY' });
    assert.equal(Number(zalo.metrics.revenue), 15000);
    assert.equal(zalo.metrics.invoices, 2);
    assert.equal(Number(zalo.metrics.cogs), 6000);
    assert.equal(zalo.metrics.estimatedOperatingProfit, null);
    assert.equal(zalo.scope.expenses, 'PERIOD_ALL_METHODS');
    assert.deepEqual(zalo.topProducts.map((p) => [p.id, Number(p.quantity)]), [[a.id, 2]]);
    const cashOnly = await report({ paymentMethod: 'CASH' });
    assert.equal(Number(cashOnly.metrics.revenue), 15000);
    assert.equal(cashOnly.metrics.invoices, 1);
    assert.equal((await dashboard({ paymentMethod: 'MOMO' })).status, 400);
  });
  await t.test('Dates follow Asia/Ho_Chi_Minh business days', async () => {
    const day = await report({ from: '2026-11-29', to: '2026-11-29' });
    assert.equal(Number(day.metrics.revenue), 15000);
    assert.equal(day.metrics.invoices, 2);
    assert.equal(Number((await report({ from: '2026-11-21', to: '2026-11-28' })).metrics.revenue), 0);
    const legacy = await dashboard({ from: '2026-11-29', to: '2026-11-29', locationId: f.storeB.id });
    assert.equal(Number(legacy.body.metrics.revenue), 10000, 'Legacy NULL-method invoice at 23:59:59 VN stays on 29/11');
    const next = await dashboard({ from: '2026-11-30', to: '2026-11-30', locationId: f.storeB.id });
    assert.equal(Number(next.body.metrics.revenue), 5000, '00:00 VN belongs to 30/11');
    assert.equal(Number((await dashboard({ from: '2026-11-29', to: '2026-11-29', locationId: f.storeB.id, paymentMethod: 'CASH' })).body.metrics.revenue), 0);
  });
  await t.test('Store comparison uses the same predicate; scope stays enforced', async () => {
    const all = await dashboard({ from: '2026-11-20', to: '2026-11-29' });
    const stores = Object.fromEntries(all.body.storeComparison.map((s) => [s.id, s]));
    assert.equal(Number(stores[f.storeA.id].revenue), 30000);
    assert.equal(Number(stores[f.storeA.id].cogs), 12000);
    assert.equal(Number(stores[f.storeB.id].revenue), 10000);
    const own = await dashboard({ from: '2026-11-20', to: '2026-11-29' }, manager);
    assert.equal(own.body.locationId, f.storeA.id);
    assert.equal(Number(own.body.metrics.revenue), 30000);
    assert.equal(own.body.storeComparison, undefined);
    assert.equal((await dashboard({ locationId: f.storeB.id }, manager)).status, 403);
    assert.equal((await dashboard({}, staff)).status, 403);
  });
  await t.test('Ledger state and ML source are untouched', async () => {
    assert.equal((await f.prisma.payment.findUniqueOrThrow({ where: { id: pending.id } })).saleId, null);
    for (const id of paidSales) assert.equal((await f.prisma.sale.findUniqueOrThrow({ where: { id } })).isSandbox, true);
    const [ml] = await f.prisma.$queryRaw`SELECT COALESCE(SUM(quantity_sold),0)::text AS q FROM v_sales_daily_facts
      WHERE location_id = ${f.storeA.id}::uuid AND business_date = '2026-11-29'::date`;
    assert.equal(Number(ml.q), 0, 'v_sales_daily_facts keeps its training policy (Sandbox excluded)');
    // Holds are not sales: pending payment keeps one unit reserved, physical stock reflects 3 sold A units.
    const lots = await f.prisma.inventoryLot.aggregate({ where: { locationId: f.storeA.id, productId: a.id }, _sum: { quantityOnHand: true } });
    assert.equal(Number(lots._sum.quantityOnHand), 17);
    assert.equal(await f.prisma.paymentReservation.count({ where: { paymentId: pending.id } }), 1);
  });
  await t.test('Cash and verified wallet sales trigger the same stock rule', async () => {
    const rows = await f.prisma.replenishmentRecommendation.findMany({ where: { locationId: f.storeA.id, productId: a.id } });
    // A at 17 > min 5: no actionable threshold need (one evaluation per sale, no duplicate).
    assert.equal(rows.filter((r) => r.decisionStatus === 'PENDING' && r.recommendedQuantity.gt(0)).length, 0);
  });
});
