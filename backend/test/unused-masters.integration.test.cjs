const assert = require('node:assert/strict');
const { test } = require('node:test');
require('./test-database.cjs').prepareTestEnvironment();
const { catalogFixture } = require('./catalog-fixture.cjs');

test('Store list keeps rows readable and deletion disabled before the import scope migration', async t => {
  const f = await catalogFixture(t);
  const { deletionOptions } = require('../dist/src/common/unused-master.js');
  const stores = [{ id: f.storeB.id }];
  await f.prisma.$transaction(async tx => {
    // The session-local table shadows only this connection's import_jobs until commit.
    await tx.$executeRaw`CREATE TEMP TABLE import_jobs (id uuid) ON COMMIT DROP`;
    assert.deepEqual(await deletionOptions(tx, 'locations', stores),
      [{ ...stores[0], canDelete: false, deletion: { mode: 'BLOCKED', reasons: ['SCHEMA_NOT_READY'] } }]);
  });
  assert.deepEqual(await deletionOptions(f.prisma, 'locations', stores),
    [{ ...stores[0], canDelete: true, deletion: { mode: 'HARD', reasons: [] } }]);
});

test('A scoped import job keeps its store in history: the store is soft-deleted, not removed', async t => {
  const f = await catalogFixture(t);
  // Historical provenance (Data Import itself was retired): a job scoped to store A.
  const job = await f.fixture('importJob', { importType: 'EXPENSE', fileName: 'scoped.csv', fileHash: 'a'.repeat(64),
    status: 'FAILED', scopeLocationId: f.storeA.id, createdBy: f.ids.user[1], createdAt: new Date() });
  await f.prisma.user.updateMany({ where: { id: { in: f.ids.user }, locationId: f.storeA.id }, data: { locationId: f.storeB.id } });
  const stores = await (await f.request('/locations?search=' + encodeURIComponent(f.storeA.code), f.cookies.ADMIN)).json();
  assert.deepEqual(stores.items.find(s => s.id === f.storeA.id).deletion, { mode: 'SOFT', reasons: ['HAS_HISTORY'] });
  const removed = await f.request('/locations/' + f.storeA.id, f.cookies.ADMIN, 'DELETE');
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).mode, 'SOFT');
  assert.equal((await f.prisma.importJob.findUniqueOrThrow({ where: { id: job.id } })).scopeLocationId, f.storeA.id);
  const kept = await f.prisma.location.findUniqueOrThrow({ where: { id: f.storeA.id } });
  assert.ok(kept.deletedAt);
  assert.equal(kept.isActive, false);
});

test('Only ADMIN deletes: empty records are removed, history is kept by soft delete, open duties block', async t => {
  const f = await catalogFixture(t);
  const { ADMIN: admin, STORE_MANAGER: manager, STAFF: staff } = f.cookies;
  const [adminId, managerId, staffId] = f.ids.user;
  const unit = await f.fixture('unit', { name: 'Unit', code: f.code() });
  const product = await f.fixture('product', { sku: f.code(), name: 'Item', baseUnitId: unit.id, createdAt: new Date() });
  const sale = await f.fixture('sale', { invoiceNumber: f.code(), status: 'COMPLETED', locationId: f.storeA.id,
    createdBy: staffId, soldAt: new Date(), createdAt: new Date(), subtotal: 1, discountAmount: 0, totalAmount: 1 });
  await f.fixture('saleItem', { saleId: sale.id, productId: product.id, quantity: 1, unitPrice: 1, lineTotal: 1, costOfGoodsSold: 0 });
  const remove = (path, cookie) => f.request(path, cookie, 'DELETE');
  const expected = {
    products: [product.id, 'SOFT', ['HAS_HISTORY']],
    locations: [f.storeA.id, 'BLOCKED', ['ACTIVE_USERS', 'HAS_HISTORY']],
    users: [staffId, 'SOFT', ['HAS_HISTORY']],
    units: [unit.id, 'BLOCKED', ['UNIT_IN_USE']],
  };
  for (const [table, [id, mode, reasons]] of Object.entries(expected)) {
    const items = (await (await f.request(`/${table}?pageSize=100`, admin)).json()).items;
    assert.deepEqual(items.find(row => row.id === id).deletion, { mode, reasons }, table);
    for (const cookie of [manager, staff]) assert.equal((await remove(`/${table}/${id}`, cookie)).status, 403);
  }
  const self = (await (await f.request('/users?pageSize=100', admin)).json()).items.find((u) => u.id === adminId).deletion;
  assert.equal(self.mode, 'BLOCKED');
  assert.ok(self.reasons.includes('SELF'));
  assert.equal((await remove('/users/' + adminId, admin)).status, 409);
  for (const [table, [id, mode]] of Object.entries(expected)) {
    const response = await remove(`/${table}/${id}`, admin);
    assert.equal(response.status, mode === 'BLOCKED' ? 409 : 200, table);
  }
  // Soft-deleted product and user: invoice and its line still read back intact.
  assert.equal(await f.prisma.saleItem.count({ where: { saleId: sale.id, productId: product.id } }), 1);
  assert.ok((await f.prisma.product.findUniqueOrThrow({ where: { id: product.id } })).deletedAt);
  assert.equal((await f.prisma.sale.findUniqueOrThrow({ where: { id: sale.id } })).createdBy, staffId);
  const invoice = await f.request(`/sales/${sale.id}`, admin);
  assert.equal(invoice.status, 200);
  assert.equal((await invoice.json()).items[0].product.id, product.id);
  assert.equal((await (await f.request('/products?pageSize=100', admin)).json()).items.some((p) => p.id === product.id), false);
  const unused = await f.fixture('product', { sku: f.code(), name: 'Unused', createdAt: new Date() });
  for (const [table, id] of [['products', unused.id], ['locations', f.storeB.id], ['users', managerId]]) {
    const path = `/${table}/${id}`;
    const response = await remove(path, admin);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).mode, 'HARD');
    assert.equal((await remove(path, admin)).status, 404);
    assert.equal(await f.prisma.aiAuditEvent.count({ where: { actorId: adminId, action: 'MASTER_DELETED', recordId: id } }), 1);
  }
});
