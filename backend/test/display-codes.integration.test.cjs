const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
require('./test-database.cjs').prepareTestEnvironment();
const { catalogFixture } = require('./catalog-fixture.cjs');
const { businessDate, addDays } = require('../dist/src/inventory/expiry.js');

test('Display codes HD/PN: assigned by the database on every insert path, unique, immutable, searchable; pagination metadata', async (t) => {
  const f = await catalogFixture(t);
  const { ADMIN: admin, STORE_MANAGER: manager, STAFF: staff } = f.cookies;
  const today = businessDate();
  const unit = await f.fixture('unit', { code: f.code(), name: 'Cái', allowFraction: false });
  const product = await f.fixture('product', { sku: f.code(), name: f.code(), baseUnitId: unit.id, purchaseUnitId: unit.id, createdAt: new Date() });
  await f.fixture('storeProduct', { locationId: f.storeA.id, productId: product.id, sellingPrice: 10000 });
  await f.fixture('inventoryLot', { locationId: f.storeA.id, productId: product.id, lotNumber: f.code(), quantityOnHand: 100, unitCost: 4000,
    receivedDate: new Date(addDays(today, -2)), createdAt: new Date() });
  const sell = () => f.create('/sales', 'sale', staff, { locationId: f.storeA.id, discountAmount: '0', items: [{ productId: product.id, quantity: '1' }] });
  const json = async (path, cookie = admin) => (await f.request(path, cookie)).json();
  const HD = /^HD\d{4,}$/;

  await t.test('POS sales get distinct HD codes, also when created concurrently; codes never change', async () => {
    const results = await Promise.all([sell(), sell(), sell(), sell()]);
    assert.ok(results.every((r) => r.status === 201), JSON.stringify(results.map((r) => r.status)));
    const codes = results.map((r) => r.body.displayCode);
    assert.ok(codes.every((c) => HD.test(c)), codes.join());
    assert.equal(new Set(codes).size, 4);
    assert.ok(results.every((r) => /^INV-/.test(r.body.invoiceNumber)), 'the original invoice number is kept');
    for (const r of results) assert.equal((await json(`/sales/${r.body.id}`)).displayCode, r.body.displayCode);
    // An update of other columns (void) does not touch the code.
    const s = results[0].body;
    await f.prisma.sale.update({ where: { id: s.id }, data: { status: 'VOIDED' } });
    assert.equal((await f.prisma.sale.findUniqueOrThrow({ where: { id: s.id } })).displayCode, s.displayCode);
    await f.prisma.sale.update({ where: { id: s.id }, data: { status: 'COMPLETED' } });
  });

  await t.test('Seed/restore-style inserts get codes from the database; invalid codes are rejected', async () => {
    const seeded = await f.fixture('sale', { invoiceNumber: `LEGACY-${f.code()}`, locationId: f.storeA.id, soldAt: new Date(), subtotal: 1, totalAmount: 1,
      status: 'COMPLETED', createdAt: new Date() });
    assert.match(seeded.displayCode, HD);
    const raw = randomUUID();
    await f.prisma.$executeRaw`INSERT INTO sales (id, invoice_number, location_id, sold_at, subtotal, total_amount, status, created_at)
      VALUES (${raw}::uuid, ${'RAW-' + f.code()}, ${f.storeA.id}::uuid, now(), 1, 1, 'COMPLETED', now())`;
    f.ids.sale.push(raw);
    assert.match((await f.prisma.sale.findUniqueOrThrow({ where: { id: raw } })).displayCode, HD);
    await assert.rejects(f.prisma.$executeRaw`UPDATE sales SET display_code = 'X1' WHERE id = ${raw}::uuid`, /sales_display_code_format/);
    await assert.rejects(f.prisma.$executeRaw`UPDATE sales SET display_code = ${seeded.displayCode} WHERE id = ${raw}::uuid`, /sales_display_code_key|unique/i);
  });

  await t.test('Search: an exact HD/PN code finds exactly one row; legacy numbers and transaction ids still work', async () => {
    const one = (await sell()).body;
    let list = await json(`/sales?search=${one.displayCode.toLowerCase()}`);
    assert.deepEqual(list.items.map((s) => s.id), [one.id]);
    list = await json(`/sales?search=${one.invoiceNumber.slice(4, 16)}`);
    assert.ok(list.items.some((s) => s.id === one.id));
    const wallet = await f.fixture('sale', { invoiceNumber: `INV-${randomUUID()}`, locationId: f.storeA.id, soldAt: new Date(), subtotal: 5000, totalAmount: 5000,
      status: 'COMPLETED', paymentMethod: 'ZALOPAY', isSandbox: true, createdBy: f.ids.user[0], createdAt: new Date() });
    const transId = `9${Date.now()}`;
    await f.prisma.payment.create({ data: { id: randomUUID(), requestId: randomUUID(), requestHash: '0'.repeat(64), provider: 'ZALOPAY', locationId: f.storeA.id,
      userId: f.ids.user[0], amount: 5000, snapshot: {}, status: 'PAID', transId, paidAt: new Date(), saleId: wallet.id } });
    assert.deepEqual((await json(`/sales?search=${transId}`)).items.map((s) => s.id), [wallet.id]);
    assert.equal((await json(`/sales?search=HD999999`)).total, 0);
    // A manager never finds another store's row through a code.
    const other = await f.fixture('sale', { invoiceNumber: `B-${f.code()}`, locationId: f.storeB.id, soldAt: new Date(), subtotal: 1, totalAmount: 1, status: 'COMPLETED', createdAt: new Date() });
    assert.equal((await json(`/sales?search=${other.displayCode}`, manager)).total, 0);
  });

  await t.test('Purchase orders get PN codes kept through cancel; search by code or original number', async () => {
    const body = { locationId: f.storeA.id, orderedAt: new Date().toISOString(), items: [{ productId: product.id, purchaseQuantity: '2', unitCost: '4000' }] };
    // Concurrent drafts may get an honest 409 "changed while saving" (serializable retry exhausted); never a duplicate code.
    let [a, b] = await Promise.all([f.create('/purchases', 'purchaseOrder', manager, body), f.create('/purchases', 'purchaseOrder', manager, body)]);
    assert.ok([a, b].every((r) => r.status === 201 || r.status === 409), JSON.stringify([a.status, b.status]));
    if (a.status !== 201) a = await f.create('/purchases', 'purchaseOrder', manager, body);
    if (b.status !== 201) b = await f.create('/purchases', 'purchaseOrder', manager, body);
    assert.equal(a.status, 201);
    assert.match(a.body.displayCode, /^PN\d{4,}$/);
    assert.notEqual(a.body.displayCode, b.body.displayCode);
    const cancelled = await (await f.request(`/purchases/${a.body.id}/cancel`, manager, 'POST', {})).json();
    assert.equal(cancelled.status, 'CANCELLED');
    assert.equal(cancelled.displayCode, a.body.displayCode);
    assert.deepEqual((await json(`/purchases?search=${a.body.displayCode}`, manager)).items.map((p) => p.id), [a.body.id]);
    assert.ok((await json(`/purchases?search=${a.body.orderNumber}`, manager)).items.some((p) => p.id === a.body.id));
  });

  await t.test('Pagination metadata: 23 rows, pageSize 10 -> 10/10/3 in a stable order without overlap', async () => {
    const product2 = await f.fixture('product', { sku: f.code(), name: f.code(), baseUnitId: unit.id, purchaseUnitId: unit.id, createdAt: new Date() });
    const at = new Date(`${addDays(today, -400)}T05:00:00Z`);
    for (let i = 0; i < 23; i++)
      await f.fixture('sale', { invoiceNumber: `PG-${f.code()}`, locationId: f.storeB.id, soldAt: at, subtotal: 1, totalAmount: 1, status: 'COMPLETED', createdAt: at,
        items: { create: { productId: product2.id, quantity: 1, unitPrice: 1, lineTotal: 1, costOfGoodsSold: 0 } } });
    const day = addDays(today, -400);
    const pages = [];
    for (const page of [1, 2, 3]) pages.push(await json(`/sales?locationId=${f.storeB.id}&from=${day}&to=${day}&pageSize=10&page=${page}`));
    assert.deepEqual(pages.map((p) => [p.page, p.pageSize, p.items.length, p.total]), [[1, 10, 10, 23], [2, 10, 10, 23], [3, 10, 3, 23]]);
    assert.equal(new Set(pages.flatMap((p) => p.items.map((s) => s.id))).size, 23, 'same timestamp: id tie-breaker keeps pages disjoint');
    assert.equal((await json(`/sales?locationId=${f.storeB.id}&from=${day}&to=${day}&pageSize=10&page=4`)).items.length, 0);
    assert.equal((await f.request('/sales?pageSize=101', admin)).status, 400);
    assert.equal((await f.request('/sales?page=0', admin)).status, 400);
  });

  await t.test('A customer order handover sale gets an HD code and the receipt shows it', async () => {
    const roleRow = await f.prisma.role.findUniqueOrThrow({ where: { code: 'CUSTOMER' } });
    const customer = await f.fixture('user', { username: f.code(), email: `${f.code()}@example.test`, fullName: 'Khách', roleId: roleRow.id, passwordHash: 'x', createdAt: new Date() });
    const { OrdersService } = require('../dist/src/orders/orders.service.js');
    const { AuthService } = require('../dist/src/auth/auth.service.js');
    const orders = f.app.get(OrdersService);
    const cust = await f.app.get(AuthService).currentUser(customer.id);
    const staffUser = await f.app.get(AuthService).currentUser(f.ids.user[2]);
    let order = await orders.place({ requestId: randomUUID(), storeId: f.storeA.id, fulfillmentMethod: 'PICKUP', paymentMethod: 'CASH',
      items: [{ productId: product.id, quantity: '1' }] }, cust);
    for (const action of ['CONFIRM', 'READY']) order = await orders.staffAction(order.id, { action, expectedVersion: order.version }, staffUser);
    order = await orders.staffAction(order.id, { action: 'HANDOVER', expectedVersion: order.version, cashReceived: '10000' }, staffUser);
    assert.match(order.receipt.displayCode, HD);
    const sale = await f.prisma.sale.findUniqueOrThrow({ where: { id: order.receipt.saleId } });
    assert.equal(sale.displayCode, order.receipt.displayCode);
    assert.equal((await f.prisma.customerOrder.findUniqueOrThrow({ where: { id: order.id } })).saleId, sale.id);
  });
});
