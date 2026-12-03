const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
require('./test-database.cjs').prepareTestEnvironment();
const { catalogFixture } = require('./catalog-fixture.cjs');
test('Global products, precision and legacy category compatibility', async (t) => {
  const f = await catalogFixture(t);
  const admin = f.cookies.ADMIN;
  const category = await f.fixture('category', {
    code: f.code(),
    name: 'Beverages',
    createdAt: new Date(),
  });
  const unit = await f.fixture('unit', { code: f.code(), name: 'Can' });
  const otherUnit = await f.fixture('unit', { code: f.code(), name: 'Carton' });
  // Simplified create contract: name, one unit, prices, thresholds, stores. SKU is generated.
  const values = (extra = {}) => ({
    name: 'Sparkling water',
    baseUnitId: unit.id,
    defaultCost: '1.25',
    defaultSellingPrice: '2.50',
    ...extra,
  });
  let product;
  await t.test('Admin creates and reads product, quantities are absent', async () => {
    const r = await f.create(
      '/products',
      'product',
      admin,
      values({ barcode: f.code() }),
    );
    assert.equal(r.status, 201, JSON.stringify(r.body));
    product = r.body;
    assert.match(product.sku, /^SP\d{6,}$/);
    assert.equal(product.categoryId, null);
    assert.equal(product.purchaseToBaseRatio, '1');
    assert.equal(product.purchaseUnitId, unit.id);
    assert.equal(product.trackExpiry, false);
    assert.equal(product.isActive, true);
    assert.equal(product.defaultMinStockLevel, '5');
    assert.equal(product.defaultSafetyStock, '10');
    assert.equal(product.defaultCost, '1.25');
    assert.equal(product.baseUnit.id, unit.id);
    assert.equal('quantity' in product, false);
    const detail = await (await f.request(`/products/${product.id}`, admin)).json();
    assert.equal(detail.barcode, product.barcode);
    const result = await (
      await f.request(`/products?search=${product.sku}`, admin)
    ).json();
    assert.equal(result.total, 1);
    // Legacy carton product (24 cans per carton) kept as it was for the following checks.
    await f.prisma.product.update({ where: { id: product.id }, data: { purchaseUnitId: otherUnit.id, purchaseToBaseRatio: 24 } });
  });
  await t.test('Purchase options suggest a cost per purchase unit for admins and managers', async () => {
    for (const role of ['ADMIN', 'STORE_MANAGER']) {
      const response = await f.request(`/products?available=true&search=${product.sku}`, f.cookies[role]);
      assert.equal(response.status, 200);
      const { items } = await response.json();
      assert.equal(items[0].suggestedUnitCost, '30');
      assert.equal('defaultCost' in items[0], role === 'ADMIN');
    }
    const regular = await (await f.request(`/products?search=${product.sku}`, admin)).json();
    assert.equal('suggestedUnitCost' in regular.items[0], false);
    for (const [defaultCost, purchaseToBaseRatio, expected] of [
      ['0.01', '1.5', '0.02'],
      ['0', '24', '0'],
      [null, '1', null],
      ['999999999999.99', '24', null],
    ]) {
      const row = await f.fixture('product', {
        sku: f.code(), name: 'Purchase cost suggestion',
        baseUnitId: unit.id, purchaseUnitId: unit.id, defaultCost, purchaseToBaseRatio,
        createdAt: new Date(),
      });
      const result = await (await f.request(`/products?available=true&search=${row.sku}`, admin)).json();
      assert.equal(result.items[0].suggestedUnitCost, expected);
    }
  });
  await t.test(
    'SKU and non-null barcode must be unique; multiple null barcodes allowed',
    async () => {
      assert.equal(
        (await f.create('/products', 'product', admin, values({ sku: product.sku }))).status,
        409,
      );
      assert.equal(
        (await f.create('/products', 'product', admin, values({ barcode: product.barcode })))
          .status,
        409,
      );
      for (let i = 0; i < 2; i++)
        assert.equal(
          (
            await f.create(
              '/products',
              'product',
              admin,
              values({ barcode: null }),
            )
          ).status,
          201,
        );
    },
  );
  await t.test(
    'Invalid precision, negative values, overflow and unknown fields rejected',
    async () => {
      for (const invalid of [
        { purchaseToBaseRatio: 0 },
        { purchaseToBaseRatio: -1 },
        { purchaseToBaseRatio: '1.00001' },
        { purchaseToBaseRatio: '10000000000' },
        { defaultCost: -1 },
        { defaultCost: '0.001' },
        { defaultCost: '1000000000000' },
        { shelfLifeDays: -1 },
        { shelfLifeDays: 1.2 },
        // Retired on create: second unit, ratio other than 1, expiry tracking, inactive start.
        { purchaseToBaseRatio: '24' },
        { purchaseUnitId: otherUnit.id },
        { trackExpiry: true },
        { shelfLifeDays: 30 },
        { isActive: false },
        { defaultMinStockLevel: '10', defaultSafetyStock: '10' },
        { quantity: 5 },
        { categoryId: randomUUID() },
        { baseUnitId: randomUUID() },
      ]) {
        assert.equal(
          (await f.create('/products', 'product', admin, values(invalid))).status,
          400,
          JSON.stringify(invalid),
        );
      }
    },
  );
  await t.test('Manager and staff cannot create or edit global products', async () => {
    for (const cookie of [f.cookies.STORE_MANAGER, f.cookies.STAFF]) {
      assert.equal((await f.request('/products', cookie, 'POST', values())).status, 403);
      assert.equal(
        (await f.request(`/products/${product.id}`, cookie, 'PATCH', { name: 'Denied' })).status,
        403,
      );
    }
    assert.equal((await f.request('/products')).status, 401);
    assert.equal((await f.request(`/products/${product.id}`, f.cookies.STORE_MANAGER, 'DELETE')).status, 403);
  });
  await t.test('Editing products preserves existing category links and supports ungrouped products', async () => {
    const legacy = await f.create('/products', 'product', admin, values({ categoryId: category.id }));
    assert.equal(legacy.status, 201);
    for (const [id, categoryId] of [[legacy.body.id, category.id], [product.id, null]]) {
      const edited = await f.request(`/products/${id}`, admin, 'PATCH', { name: 'Updated product' });
      assert.equal(edited.status, 200);
      assert.equal((await f.prisma.product.findUniqueOrThrow({ where: { id } })).categoryId, categoryId);
    }
    assert.equal((await f.request('/categories', admin)).status, 404);
  });
  await t.test('Database constraints reject invalid direct writes', async () => {
    for (const data of [{ purchaseToBaseRatio: 0 }, { defaultCost: -1 }, { shelfLifeDays: -1 }])
      await assert.rejects(f.prisma.product.update({ where: { id: product.id }, data }));
  });
});
