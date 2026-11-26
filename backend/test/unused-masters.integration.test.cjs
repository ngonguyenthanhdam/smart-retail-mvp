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
    assert.deepEqual(await deletionOptions(tx, 'locations', stores), [{ ...stores[0], canDelete: false }]);
  });
  assert.deepEqual(await deletionOptions(f.prisma, 'locations', stores), [{ ...stores[0], canDelete: true }]);
});

test('A scoped import job keeps its store in history after the manager is reassigned', async t => {
  const f = await catalogFixture(t);
  const upload = await f.upload('EXPENSE', 'expense_type,amount,expense_date,location_code\nOTHER,1,2025-01-01,' + f.storeA.code,
    'scoped.csv', f.cookies.STORE_MANAGER);
  assert.equal(upload.status, 201);
  assert.equal((await f.request('/imports/' + upload.body.id + '/cancel', f.cookies.STORE_MANAGER, 'POST', {})).status, 201);
  await f.prisma.user.updateMany({ where: { id: { in: f.ids.user }, locationId: f.storeA.id }, data: { locationId: f.storeB.id } });
  const stores = await (await f.request('/locations?search=' + encodeURIComponent(f.storeA.code), f.cookies.ADMIN)).json();
  assert.equal(stores.items.find(s => s.id === f.storeA.id).canDelete, false);
  assert.equal((await f.request('/locations/' + f.storeA.id, f.cookies.ADMIN, 'DELETE')).status, 409);
  const job = await f.prisma.importJob.findUniqueOrThrow({ where: { id: upload.body.id } });
  assert.equal(job.scopeLocationId, f.storeA.id);
});

test('Only ADMIN deletes unused master data and linked history remains intact', async t => {
  const f = await catalogFixture(t);
  const { ADMIN: admin, STORE_MANAGER: manager, STAFF: staff } = f.cookies;
  const [adminId, managerId, staffId] = f.ids.user;
  const unit = await f.fixture('unit', { name: 'Unit', code: f.code() });
  const product = await f.fixture('product', { sku: f.code(), name: 'Item', baseUnitId: unit.id, createdAt: new Date() });
  const sale = await f.fixture('sale', { invoiceNumber: f.code(), status: 'COMPLETED', locationId: f.storeA.id,
    createdBy: staffId, soldAt: new Date(), createdAt: new Date(), subtotal: 1, discountAmount: 0, totalAmount: 1 });
  await f.fixture('saleItem', { saleId: sale.id, productId: product.id, quantity: 1, unitPrice: 1, lineTotal: 1, costOfGoodsSold: 0 });
  const remove = (path, cookie) => f.request(path, cookie, 'DELETE');
  for (const [table, id] of [['products', product.id], ['locations', f.storeA.id], ['users', staffId], ['units', unit.id]]) {
    const items = (await (await f.request(`/${table}?pageSize=100`, admin)).json()).items;
    assert.equal(items.find(row => row.id === id).canDelete, false);
    const path = `/${table}/${id}`;
    assert.equal((await remove(path, admin)).status, 409);
    for (const cookie of [manager, staff]) assert.equal((await remove(path, cookie)).status, 403);
  }
  assert.equal((await remove('/users/' + adminId, admin)).status, 409);
  assert.equal(await f.prisma.saleItem.count({ where: { saleId: sale.id, productId: product.id } }), 1);
  const unused = await f.fixture('product', { sku: f.code(), name: 'Unused', createdAt: new Date() });
  for (const [table, id] of [['products', unused.id], ['locations', f.storeB.id], ['users', managerId]]) {
    const path = `/${table}/${id}`;
    assert.equal((await remove(path, admin)).status, 200);
    assert.equal((await remove(path, admin)).status, 404);
    assert.equal(await f.prisma.aiAuditEvent.count({ where: { actorId: adminId, action: 'MASTER_DELETED', recordId: id } }), 1);
  }
});
