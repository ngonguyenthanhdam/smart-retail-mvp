const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
require('./test-database.cjs').prepareTestEnvironment();
const { catalogFixture } = require('./catalog-fixture.cjs');
const { templates, readImportFile } = require('../dist/src/imports/import-file.js');

test('Downloadable headers match all seven API templates', () => {
  const names = { PRODUCT: 'products', STORE: 'stores', STORE_PRODUCT: 'store_products', SALE: 'historical_sales', PURCHASE: 'purchase_orders', EXPENSE: 'costs', INVENTORY: 'opening_inventory' };
  for (const [type, template] of Object.entries(templates)) {
    const header = fs.readFileSync(path.join(__dirname, '../../docs/csv-templates', names[type] + '.csv'), 'utf8').trim();
    assert.equal(header, template.columns.join(','));
  }
});

test('CSV limits, UTF-8, delimiters and mapping validation', async () => {
  const file = Buffer.from('\ufeffMã;Tên\nA;"Cửa hàng, Quận 1"');
  const src = await readImportFile('a.csv', file, 'STORE', ['store_code', 'name']);
  assert.equal(src.rows[0].values.name, 'Cửa hàng, Quận 1');
  for (const mapping of [['store_code'], ['store_code', 'store_code'], ['store_code', 'bogus']])
    await assert.rejects(readImportFile('a.csv', file, 'STORE', mapping));
  await assert.rejects(readImportFile('a.csv', Buffer.from([255, 254, 65]), 'STORE'));
  await assert.rejects(readImportFile('a.csv', Buffer.from('store_code,name\n' + ','.repeat(50000)), 'STORE'));
});

test('Mapped catalogs, modes, manager scope and reconciliation', async t => {
  const f = await catalogFixture(t);
  const confirm = async (job, cookie = f.cookies.ADMIN) => {
    const res = await f.request('/imports/' + job.id + '/confirm', cookie, 'POST', { previewToken: job.previewToken });
    const body = await res.json();
    assert.equal(res.status, 201, JSON.stringify(body));
    return body;
  };
  const upload = async (type, csv, options = {}) => {
    const r = await f.upload(type, csv, 'data.csv', f.cookies.ADMIN, options);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };
  const code = f.code();
  const csv = 'Store Code;Title;address\n' + code + ';Cửa hàng thử;Đường 1';
  const info = await f.upload('STORE', csv, 'file.csv', f.cookies.ADMIN, {}, 'inspect');
  assert.deepEqual(info.body.mapping, ['store_code', '', 'address']);
  assert.equal(info.body.totalRows, 1);
  const options = { mapping: ['store_code', 'name', 'address'] };
  const preview = await upload('STORE', csv, options);
  assert.equal(await f.prisma.location.count({ where: { code } }), 0);
  assert.equal((await confirm(preview)).resultCounts.created, 1);
  const store = await f.prisma.location.findUniqueOrThrow({ where: { code } });
  f.ids.location.push(store.id);
  assert.equal(store.locationType, 'STORE');
  const changed = csv.replace('Cửa hàng thử', 'Tên mới');
  assert.equal((await upload('STORE', changed, options)).duplicateRows, 1);
  assert.equal((await confirm(await upload('STORE', changed, { ...options, duplicateMode: 'SKIP' }))).resultCounts.skipped, 1);
  assert.equal((await f.prisma.location.findUniqueOrThrow({ where: { code } })).name, 'Cửa hàng thử');
  const update = await upload('STORE', 'store_code,name\n' + code + ',Tên mới', { duplicateMode: 'UPDATE' });
  assert.equal((await confirm(update)).resultCounts.updated, 1);
  assert.equal((await f.prisma.location.findUniqueOrThrow({ where: { code } })).address, 'Đường 1');
  const unit = await f.fixture('unit', { code: f.code(), name: 'Piece', allowFraction: false });
  const sku = f.code();
  const products = 'sku,name,base_unit_code,purchase_unit_code,default_selling_price,default_min_stock_level\n' +
    [sku, 'Product', unit.code, unit.code, '25', '4'].join(',');
  await confirm(await upload('PRODUCT', products));
  const product = await f.prisma.product.findUniqueOrThrow({ where: { sku } });
  assert.equal(product.defaultSellingPrice.toString(), '25');
  assert.equal(product.defaultCost, null);
  const assignment = 'store_code,product_sku,selling_price\n' + [code, sku, '26'].join(',');
  await confirm(await upload('STORE_PRODUCT', assignment));
  const where = { locationId: store.id, productId: product.id };
  assert.equal((await f.prisma.storeProduct.findFirstOrThrow({ where })).minStockLevel.toString(), '4');
  assert.equal(await f.prisma.storeProduct.count({ where: { productId: product.id } }), 1);
  assert.equal((await upload('STORE_PRODUCT', assignment.replace(code, 'missing-store'))).conflictRows, 1);
  const inventory = 'store_code,product_sku,lot_number,quantity_on_hand,unit_cost,received_date,unit_code,balance_at\n' +
    [code, sku, 'opening', 4, 3, '2025-01-01', unit.code, '2025-01-02T00:00:00+07:00'].join(',');
  assert.equal((await upload('INVENTORY', inventory + '\n' + [code, sku, 'other', '0.5', 3, '2025-01-01', unit.code, '2025-01-02T00:00:00+07:00'].join(','))).validRows, 0);
  assert.equal((await upload('INVENTORY', inventory.replace(unit.code, 'unknown'))).validRows, 0);
  await confirm(await upload('INVENTORY', inventory));
  // Confirmed cut-off is enforced in both load orders.
  const ref = f.code();
  const history = 'sale_reference,store_code,sale_date,product_sku,quantity,unit_price,cost_of_goods_sold,total_amount,payment_method\n' +
    [ref, code, '2025-01-01', sku, 1, 25, 3, 25, 'CASH'].join(',');
  assert.equal((await upload('SALE', history.replace(',3,25,CASH', ',3,26,CASH'))).validRows, 0);
  assert.equal((await upload('SALE', history.replace('2025-01-01', '2025-01-03'))).conflictRows, 1);
  await confirm(await upload('SALE', history));
  const report = await (await f.request('/reports/dashboard?from=2025-01-01&to=2025-01-01&locationId=' + store.id, f.cookies.ADMIN)).json();
  assert.equal(Number(report.metrics.revenue), 25);
  assert.equal(Number(report.metrics.cogs), 3);
  const { ForecastHistory, seriesAt } = require('../dist/src/forecasts/forecast-history.js');
  const snapshot = await f.app.get(ForecastHistory).snapshot(store.id);
  assert.equal(Number(snapshot.daily.find(r => r.productId === product.id).quantity), 1);
  assert.equal(seriesAt(snapshot).eligible.length, 0);
  const laterHistory = history.replace(ref + ',' + code + ',2025-01-01', f.code() + ',' + f.storeB.code + ',2025-01-03');
  await confirm(await upload('SALE', laterHistory));
  const earlierOpening = inventory.replace('\n' + code + ',', '\n' + f.storeB.code + ',');
  assert.equal((await upload('INVENTORY', earlierOpening)).conflictRows, 1);
  assert.equal(await f.prisma.inventoryLot.count({ where: { locationId: f.storeB.id, productId: product.id } }), 0);
  assert.equal((await f.prisma.sale.findUniqueOrThrow({ where: { invoiceNumber: ref } })).paymentMethod, 'CASH');
  const paidRef = f.code();
  const settled = history.replace(ref + ',', paidRef + ',').replace(',CASH', ',MOMO');
  await confirm(await upload('SALE', settled));
  const importedPayment = await f.prisma.sale.findUniqueOrThrow({ where: { invoiceNumber: paidRef }, include: { momoPayment: true } });
  assert.equal(importedPayment.paymentMethod, 'MOMO');
  assert.equal(importedPayment.momoPayment, null);
  assert.equal((await f.prisma.inventoryLot.findFirstOrThrow({ where })).quantityOnHand.toString(), '4');
  const today = require('../dist/src/inventory/expiry.js').businessDate();
  const order = f.code();
  const po = 'purchase_reference,location_code,product_sku,purchase_quantity,unit_cost,ordered_at,status\n' +
    [order, code, sku, 2, 3, today, 'DRAFT'].join(',');
  assert.equal((await upload('PURCHASE', po)).validRows, 0);
  const draft = await upload('PURCHASE', po, { purchaseMode: 'CURRENT_DRAFT' });
  assert.equal(draft.validRows, 1);
  const saved = await confirm(draft);
  assert.deepEqual(saved.resultCounts.draftReferences, [order]);
  const current = await f.prisma.purchaseOrder.findUniqueOrThrow({ where: { orderNumber: order } });
  f.ids.purchaseOrder.push(current.id);
  assert.equal(current.status, 'DRAFT');
  const onHand = async () => (await f.prisma.inventoryLot.aggregate({ where, _sum: { quantityOnHand: true } }))._sum.quantityOnHand.toString();
  assert.equal(await onHand(), '4');
  assert.equal((await f.request('/purchases/' + current.id + '/receive', f.cookies.ADMIN, 'POST', {})).status, 201);
  assert.equal(await onHand(), '6');
  assert.equal((await f.request('/purchases/' + current.id + '/receive', f.cookies.ADMIN, 'POST', {})).status, 409);
  const manager = f.cookies.STORE_MANAGER;
  const expenseRef = f.code();
  const costs = 'expense_reference,location_code,expense_type,amount,expense_date\n' +
    [expenseRef, f.storeA.code, 'OTHER', 17, '2025-02-03'].join(',');
  const m = await f.upload('EXPENSE', costs, 'costs.csv', manager);
  assert.equal(m.status, 201);
  for (const other of [f.storeB.code, '']) {
    assert.equal((await f.upload('EXPENSE', costs.replace(',' + f.storeA.code + ',', ',' + other + ','), 'costs.csv', manager)).status, 403);
  }
  const account = await f.prisma.user.findFirstOrThrow({ where: { id: { in: f.ids.user }, role: { code: 'STORE_MANAGER' } } });
  await f.prisma.user.update({ where: { id: account.id }, data: { locationId: f.storeB.id } });
  assert.equal((await f.request('/imports/' + m.body.id + '/confirm', manager, 'POST', { previewToken: m.body.previewToken })).status, 404);
  await f.prisma.user.update({ where: { id: account.id }, data: { locationId: f.storeA.id } });
  await confirm(m.body, manager);
  assert.equal((await upload('EXPENSE', costs.replace(',17,', ',18,'))).duplicateRows, 1);
  const historyList = await (await f.request('/imports', manager)).json();
  assert.deepEqual(historyList.items.map(j => j.id), [m.body.id]);
});

test('A full 1,000-row store file is validated with a bounded preview and no store writes', async t => {
  const f = await catalogFixture(t);
  const codes = Array.from({ length: 1000 }, () => f.code());
  const csv = ['store_code,name', ...codes.map(code => code + ',Cửa hàng')].join('\n');
  const r = await f.upload('STORE', csv);
  assert.equal(r.status, 201);
  assert.equal(r.body.validRows, 1000);
  assert.equal(r.body.sampleRows.length, 20);
  assert.equal(await f.prisma.location.count({ where: { code: { in: codes } } }), 0);
});
