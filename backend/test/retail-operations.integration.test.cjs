const assert = require('node:assert/strict');
const { test } = require('node:test');
require('./test-database.cjs').prepareTestEnvironment();
const { catalogFixture } = require('./catalog-fixture.cjs');
const { businessDate } = require('../dist/src/inventory/expiry.js');

test('Purchase to receipt to sale to expense uses the same inventory and respects reassignment', async (t) => {
  const f = await catalogFixture(t);
  const { STORE_MANAGER: manager, STAFF: staff } = f.cookies;
  const unit = await f.fixture('unit', { code: f.code(), name: 'Piece' });
  const products = [];
  for (const [name, ratio, expiry, price] of [
    ['Milk', 12, true, '10.50'],
    ['Rice', 1, false, '5'],
  ]) {
    // Simplified create (generated SKU, one unit, ratio 1). Milk is then turned into a legacy
    // 12-per-pack product, as older catalog rows still are.
    const created = await f.create('/products', 'product', f.cookies.ADMIN, {
      name,
      baseUnitId: unit.id,
      defaultSellingPrice: price,
      storeIds: [f.storeA.id],
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.categoryId, null);
    if (ratio !== 1 || expiry)
      await f.prisma.product.update({ where: { id: created.body.id }, data: { purchaseToBaseRatio: ratio, trackExpiry: expiry } });
    products.push(created.body);
  }
  const [milk, rice] = products;
  const purchase = await f.create('/purchases', 'purchaseOrder', manager, {
    orderedAt: new Date().toISOString(),
    items: [
      {
        productId: milk.id,
        purchaseQuantity: '2',
        unitCost: '25',
        lotNumber: 'LOOP-MILK',
      },
      { productId: rice.id, purchaseQuantity: '3', unitCost: '4' },
    ],
  });
  assert.equal(purchase.status, 201);
  assert.equal(purchase.body.totalCost, '62');
  const response = await f.request(`/purchases/${purchase.body.id}/receive`, manager, 'POST', {});
  assert.equal(response.status, 201);
  const received = await response.json();
  assert.equal(received.status, 'RECEIVED');
  const lots = await f.prisma.inventoryLot.findMany({
    where: { purchaseOrderItem: { purchaseOrderId: received.id } },
  });
  assert.equal(lots.length, 2);
  assert.equal(lots.find((l) => l.productId === milk.id).quantityOnHand.toString(), '24');
  assert.ok(lots.every((l) => received.items.some((i) => i.id === l.purchaseOrderItemId)));

  const sale = await f.create('/sales', 'sale', staff, {
    discountAmount: '0',
    items: [
      { productId: milk.id, quantity: '3' },
      { productId: rice.id, quantity: '2' },
    ],
  });
  assert.equal(sale.status, 201);
  assert.equal(sale.body.subtotal, '41.5');
  assert.equal(sale.body.totalAmount, '41.5');
  assert.ok(sale.body.items.every((i) => !('costOfGoodsSold' in i)));
  const detail = await (await f.request(`/sales/${sale.body.id}`, manager)).json();
  assert.equal(detail.items.find((i) => i.productId === milk.id).costOfGoodsSold, '6.24');
  assert.equal(detail.items.find((i) => i.productId === rice.id).costOfGoodsSold, '8');
  const stock = await (await f.request('/inventory', manager)).json();
  assert.equal(Number(stock.items.find((i) => i.productId === milk.id).currentQuantity), 21);
  assert.equal(Number(stock.items.find((i) => i.productId === rice.id).currentQuantity), 1);

  const expense = await f.create('/expenses', 'expense', manager, {
    expenseType: 'TRANSPORT',
    amount: '12.50',
    expenseDate: businessDate(),
    description: 'Purchase delivery',
  });
  assert.equal(expense.status, 201);
  assert.equal(expense.body.locationId, f.storeA.id);
  const creator = await f.prisma.purchaseOrder.findUniqueOrThrow({ where: { id: received.id } });
  await f.prisma.user.update({
    where: { id: creator.createdBy },
    data: { locationId: f.storeB.id },
  });

  for (const route of [
    `/purchases/${received.id}`,
    `/sales/${sale.body.id}`,
    `/expenses/${expense.body.id}`,
  ])
    assert.equal((await f.request(route, manager)).status, 404);
  for (const route of ['/purchases', '/sales', '/expenses'])
    assert.equal((await (await f.request(route, manager)).json()).total, 0);
});
