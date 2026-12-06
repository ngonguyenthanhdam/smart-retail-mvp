const assert = require('node:assert/strict');
const { test } = require('node:test');
require('./test-database.cjs').prepareTestEnvironment();
const { catalogFixture } = require('./catalog-fixture.cjs');
const { businessDate, addDays } = require('../dist/src/inventory/expiry.js');
test('Inventory aggregation, retired expiry, lot ordering and scope', async (t) => {
  const f = await catalogFixture(t);
  const { ADMIN: admin, STORE_MANAGER: manager, STAFF: staff } = f.cookies;
  const today = businessDate();
  const category = await f.fixture('category', {
    code: f.code(),
    name: 'Food',
    createdAt: new Date(),
  });
  const unit = await f.fixture('unit', { code: f.code(), name: 'Piece' });
  const anotherUnit = await f.fixture('unit', { code: f.code(), name: 'Box' });
  const warehouse = await f.fixture('location', {
    code: f.code(),
    name: 'Warehouse',
    locationType: 'CENTRAL_WAREHOUSE',
    createdAt: new Date(),
  });
  const product = (trackExpiry) =>
    f.fixture('product', {
      sku: f.code(),
      name: trackExpiry ? 'Milk' : 'Rice',
      categoryId: category.id,
      baseUnitId: unit.id,
      purchaseUnitId: unit.id,
      trackExpiry,
      createdAt: new Date(),
    });
  const milk = await product(true);
  const rice = await product(false);
  const empty = await product(false);
  for (const productId of [milk.id, rice.id, empty.id])
    await f.fixture('storeProduct', {
      locationId: f.storeA.id,
      productId,
      sellingPrice: 12,
      safetyStock: 4,
      minStockLevel: 2,
    });
  const lot = (locationId, productId, name, quantity, receivedOffset, expiryOffset) =>
    f.fixture('inventoryLot', {
      locationId,
      productId,
      lotNumber: name,
      quantityOnHand: quantity,
      unitCost: '3.50',
      receivedDate: new Date(addDays(today, receivedOffset)),
      expiryDate: expiryOffset === null ? null : new Date(addDays(today, expiryOffset)),
      purchaseOrderItemId: null,
      createdAt: new Date(),
    });
  await lot(f.storeA.id, milk.id, 'LATER', '4.125', -5, 20);
  await lot(f.storeA.id, milk.id, 'SOON', '2.375', -4, 3);
  await lot(f.storeA.id, milk.id, 'EXPIRED', '1', -8, -1);
  await lot(f.storeA.id, milk.id, 'DEPLETED', '0', -10, -5);
  await lot(f.storeA.id, rice.id, 'NEW', '1', -1, null);
  await lot(f.storeA.id, rice.id, 'OLD', '1', -6, null);
  await lot(f.storeB.id, milk.id, 'OTHER', '50', -5, 12);
  await lot(warehouse.id, milk.id, 'WAREHOUSE', '100', -3, 15);
  const get = async (path, cookie = admin) => {
    const response = await f.request(path, cookie);
    assert.equal(response.status, 200);
    return response.json();
  };
  await t.test(
    'Aggregation uses view sum, shows blocked legacy stock separately, and configured zero stock',
    async () => {
      const rows = await get(`/inventory?locationId=${f.storeA.id}`);
      assert.equal(rows.total, 3);
      const m = rows.items.find((r) => r.productId === milk.id);
      assert.equal(Number(m.currentQuantity), 7.5);
      // Physical stock still includes the expired legacy lot; it is reported as blocked, not sellable.
      assert.equal(Number(m.blockedQuantity), 1);
      assert.equal(Number(m.sellableQuantity), 6.5);
      assert.equal('expiryStatus' in m, false);
      assert.equal(Number(rows.items.find((r) => r.productId === empty.id).currentQuantity), 0);
      const view = await f.prisma
        .$queryRaw`SELECT current_quantity FROM v_inventory_balance WHERE location_id = ${f.storeA.id}::uuid AND product_id = ${milk.id}::uuid`;
      assert.equal(view[0].current_quantity.toString(), '7.5');
    },
  );
  await t.test(
    'Low stock is inclusive; location/product filters and pagination work',
    async () => {
      const rows = await get(`/inventory?locationId=${f.storeA.id}&lowStock=true`);
      assert.equal(rows.total, 2);
      assert.ok(rows.items.some((r) => r.productId === rice.id));
      const filtered = await get(
        `/inventory?productId=${milk.id}&pageSize=1`,
      );
      assert.equal(filtered.total, 3);
      assert.equal(filtered.items.length, 1);
      assert.equal((await f.request('/inventory?lowStock=bad', admin)).status, 400);
    },
  );
  await t.test(
    'Legacy dated lots are consumed first, then FIFO by receipt; old dates stay readable',
    async () => {
      const m = await get(`/inventory/${f.storeA.id}/${milk.id}/lots`, manager);
      assert.equal(m.ordering, 'LEGACY_FEFO');
      assert.deepEqual(
        m.items.map((r) => r.lotNumber),
        ['DEPLETED', 'EXPIRED', 'SOON', 'LATER'],
      );
      assert.deepEqual(Object.fromEntries(m.items.map((r) => [r.lotNumber, r.status])),
        { DEPLETED: 'EMPTY', EXPIRED: 'LEGACY_EXPIRED', SOON: 'SELLABLE', LATER: 'SELLABLE' });
      assert.equal(m.items.find((r) => r.lotNumber === 'SOON').expiryDate, addDays(today, 3));
      assert.equal(m.items[0].unitCost, '3.5');
      const r = await get(`/inventory/${f.storeA.id}/${rice.id}/lots`, manager);
      assert.equal(r.ordering, 'FIFO');
      assert.deepEqual(
        r.items.map((r) => r.lotNumber),
        ['OLD', 'NEW'],
      );
      assert.equal(r.items[0].expiryDate, null);
      const zero = await get(`/inventory/${f.storeA.id}/${empty.id}/lots`);
      assert.equal(zero.items.length, 0);
    },
  );
  await t.test(
    'Admin sees all locations; manager/staff cannot access another store or warehouse',
    async () => {
      const all = await get('/inventory');
      assert.ok(all.items.some((r) => r.locationId === warehouse.id));
      for (const cookie of [manager, staff]) {
        const own = await get('/inventory', cookie);
        assert.ok(own.items.every((r) => r.locationId === f.storeA.id));
        for (const location of [f.storeB, warehouse]) {
          assert.equal(
            (await f.request(`/inventory?locationId=${location.id}`, cookie)).status,
            403,
          );
          assert.equal(
            (await f.request(`/inventory/${location.id}/${milk.id}/lots`, cookie)).status,
            403,
          );
        }
      }
      const visible = await get(`/inventory/${f.storeA.id}/${milk.id}/lots`, staff);
      assert.ok(visible.items.every((r) => !('unitCost' in r)));
      assert.equal(JSON.stringify(visible).includes('defaultCost'), false);
    },
  );
  await t.test(
    'No manual stock mutation APIs; nullable legacy lot sources and Phase 3 FK',
    async () => {
      for (const [path, method] of [
        ['/inventory', 'POST'],
        ['/inventory/lots', 'POST'],
        [`/inventory/${f.storeA.id}/${milk.id}/lots`, 'POST'],
      ])
        assert.equal((await f.request(path, admin, method, { quantity: 5 })).status, 404);
      assert.equal(
        await f.prisma.inventoryLot.count({
          where: { id: { in: f.ids.inventoryLot }, purchaseOrderItemId: { not: null } },
        }),
        0,
      );
      const tables = await f.prisma
        .$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`;
      assert.deepEqual(tables.map((r) => r.tablename).sort(), [
        '_prisma_migrations',
        'ai_audit_events',
        'ai_chat_messages',
        'ai_chat_sessions',
        'ai_dataset_files',
        'ai_datasets',
        'ai_deployments',
        'ai_training_jobs',
        'categories',
        'customer_order_events',
        'customer_order_holds',
        'customer_order_items',
        'customer_orders',
        'demand_forecasts',
        'expenses',
        'forecast_runs',
        'import_jobs',
        'inventory_alerts',
        'inventory_lots',
        'locations',
        'payment_refunds',
        'payment_reservations',
        'payments',
        'products',
        'purchase_adjustments',
        'purchase_order_items',
        'purchase_orders',
        'replenishment_monthly_bases',
        'replenishment_recommendations',
        'roles',
        'sale_items',
        'sales',
        'sales_history_coverage',
        'store_products',
        'store_promotions',
        'units',
        'users',
      ]);
      const columns = await f.prisma
        .$queryRaw`SELECT is_nullable, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'inventory_lots' AND column_name = 'purchase_order_item_id'`;
      assert.deepEqual(columns, [{ is_nullable: 'YES', data_type: 'uuid' }]);
      const foreignKeys = await f.prisma
        .$queryRaw`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = 'inventory_lots'::regclass AND contype = 'f'`;
      assert.equal(foreignKeys.length, 3);
      assert.ok(
        foreignKeys.some(
          (r) =>
            r.definition.includes('purchase_order_item_id') &&
            r.definition.includes('purchase_order_items'),
        ),
      );
      await assert.rejects(
        f.prisma.inventoryLot.update({
          where: { id: f.ids.inventoryLot[0] },
          data: { purchaseOrderItemId: require('node:crypto').randomUUID() },
        }),
      );
    },
  );
  await t.test(
    'Stock cannot be reinterpreted by changing base units; expiry tracking cannot be re-enabled',
    async () => {
      assert.equal(
        (await f.request(`/products/${milk.id}`, admin, 'PATCH', { baseUnitId: anotherUnit.id }))
          .status,
        409,
      );
      // Expiry tracking was retired: it can no longer be enabled.
      const expiry = await f.request(`/products/${rice.id}`, admin, 'PATCH', { trackExpiry: true });
      assert.equal(expiry.status, 400);
      assert.equal((await expiry.json()).code, 'EXPIRY_TRACKING_RETIRED');
      for (const data of [{ quantityOnHand: -1 }, { unitCost: -1 }])
        await assert.rejects(
          f.prisma.inventoryLot.update({ where: { id: f.ids.inventoryLot[0] }, data }),
        );
    },
  );
});
