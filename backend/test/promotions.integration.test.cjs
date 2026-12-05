const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { test } = require('node:test');
require('./test-database.cjs').prepareTestEnvironment();
const bcrypt = require('bcrypt');
const { catalogFixture } = require('./catalog-fixture.cjs');
const { businessDate, addDays } = require('../dist/src/inventory/expiry');

// Task 02: store promotions (STORE_MANAGER only), one effective price everywhere, best sellers, categories.
test('Store promotions, effective prices, best sellers and shop categories', async (t) => {
  const f = await catalogFixture(t);
  const { ADMIN: admin, STORE_MANAGER: manager, STAFF: staff } = f.cookies;
  const today = businessDate();
  const json = async (r) => ({ status: r.status, body: await r.json().catch(() => null) });
  const call = async (path, cookie, method = 'GET', body) => json(await f.request(path, cookie, method, body));
  const iso = (ms) => new Date(Date.now() + ms).toISOString();
  const H = 3600_000;
  const unit = await f.fixture('unit', { code: f.code(), name: 'Hộp', allowFraction: false });
  async function product(price = '20000', { locationId = f.storeA.id, cost = '12000', name = f.code(), categoryId = null } = {}) {
    const row = await f.fixture('product', { sku: f.code(), name, baseUnitId: unit.id, purchaseUnitId: unit.id, isActive: true,
      defaultCost: cost, categoryId, createdAt: new Date() });
    await f.fixture('storeProduct', { locationId, productId: row.id, sellingPrice: price });
    return row;
  }
  const lot = (p, qty, cost = '12000', locationId = f.storeA.id) => f.fixture('inventoryLot', {
    locationId, productId: p.id, lotNumber: f.code(), quantityOnHand: qty, unitCost: cost,
    receivedDate: new Date(addDays(today, -1)), createdAt: new Date(),
  });
  const shopItem = async (p, storeId = f.storeA.id) => (await call(`/shop/products?storeId=${storeId}&pageSize=100&search=${encodeURIComponent(p.name)}`, null)).body.items[0];
  // A second store with its own manager.
  const managerRole = await f.prisma.role.findUniqueOrThrow({ where: { code: 'STORE_MANAGER' } });
  const password = randomBytes(12).toString('hex');
  const other = await f.fixture('user', { username: f.code(), email: `${f.code()}@example.test`, fullName: 'Manager B',
    roleId: managerRole.id, locationId: f.storeB.id, passwordHash: await bcrypt.hash(password, 10), createdAt: new Date() });
  const managerB = (await f.request('/auth/login', null, 'POST', { identifier: other.username, password })).headers.get('set-cookie').split(';')[0];
  // A customer account.
  const tag = f.code().replace(/_/g, '-');
  const reg = await f.request('/auth/register', null, 'POST', { fullName: 'Khách KM', email: `promo.${tag}@example.test`, phone: '0912345678', password });
  const customerBody = await reg.json();
  f.ids.user.push(customerBody.id);
  const customer = reg.headers.get('set-cookie').split(';')[0];

  const milk = await product('20000', { cost: '12000' });
  await f.fixture('storeProduct', { locationId: f.storeB.id, productId: milk.id, sellingPrice: '21000' });
  await lot(milk, 50);
  await lot(milk, 50, '12000', f.storeB.id);
  let promo;

  await t.test('Only the STORE_MANAGER of the store manages promotions (ADMIN, STAFF, CUSTOMER, anonymous refused)', async () => {
    const body = { productId: milk.id, promoPrice: '15000', startsAt: iso(-60_000), endsAt: iso(24 * H) };
    for (const [cookie, expected] of [[admin, 403], [staff, 403], [customer, 403], [null, 401]]) {
      assert.equal((await call('/promotions', cookie)).status, expected);
      assert.equal((await call('/promotions/options', cookie)).status, expected);
      assert.equal((await call('/promotions', cookie, 'POST', body)).status, expected);
    }
    const created = await call('/promotions', manager, 'POST', body);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    promo = created.body;
    assert.equal(promo.status, 'ACTIVE');
    assert.equal(promo.regularPrice, '20000');
    assert.equal(promo.percentOff, 25);
    for (const [cookie, expected] of [[admin, 403], [staff, 403], [customer, 403]]) {
      assert.equal((await call(`/promotions/${promo.id}`, cookie, 'PATCH', { promoPrice: '1000' })).status, expected);
      assert.equal((await call(`/promotions/${promo.id}/end`, cookie, 'POST', {})).status, expected);
      assert.equal((await call(`/promotions/${promo.id}`, cookie, 'DELETE')).status, expected);
    }
    // Manager of store B neither sees nor changes store A's promotion.
    assert.equal((await call('/promotions?view=all', managerB)).body.items.some((p) => p.id === promo.id), false);
    for (const [path, method, body2] of [[`/promotions/${promo.id}`, 'PATCH', { promoPrice: '1000' }], [`/promotions/${promo.id}/end`, 'POST', {}], [`/promotions/${promo.id}`, 'DELETE']])
      assert.equal((await call(path, managerB, method, body2)).status, 404, method + path);
    const opts = await call('/promotions/options', manager);
    assert.ok(opts.body.items.some((o) => o.productId === milk.id && o.sellingPrice === '20000'));
    assert.equal((await call('/promotions?view=active', manager)).body.items[0].id, promo.id);
  });

  await t.test('Validation: whole positive VND below the current price, valid window, no overlap, loss confirmation', async () => {
    const base = { productId: milk.id, startsAt: iso(48 * H), endsAt: iso(72 * H) };
    for (const promoPrice of ['-1', '0', '1000.5', 'abc', '', null, '20000', '25000'])
      assert.equal((await call('/promotions', manager, 'POST', { ...base, promoPrice })).status, 400, String(promoPrice));
    assert.equal((await call('/promotions', manager, 'POST', { ...base, promoPrice: '19000', endsAt: base.startsAt })).body.code, 'INVALID_PROMO_TIME');
    assert.equal((await call('/promotions', manager, 'POST', { ...base, promoPrice: '19000', startsAt: iso(-48 * H) })).body.code, 'INVALID_PROMO_TIME');
    assert.equal((await call('/promotions', manager, 'POST', { ...base, promoPrice: '19000', startsAt: 'tomorrow' })).body.code, 'INVALID_PROMO_TIME');
    assert.equal((await call('/promotions', manager, 'POST', { ...base, promoPrice: '19000', role: 'ADMIN' })).status, 400);
    // Overlapping window on the same product and store is refused.
    assert.equal((await call('/promotions', manager, 'POST', { ...base, promoPrice: '19000', startsAt: iso(H), endsAt: iso(30 * H) })).body.code, 'PROMOTION_OVERLAP');
    // Another store's product cannot be discounted by this manager.
    const onlyB = await product('9000', { locationId: f.storeB.id });
    assert.equal((await call('/promotions', manager, 'POST', { ...base, productId: onlyB.id, promoPrice: '5000' })).body.code, 'PRODUCT_NOT_AVAILABLE_AT_STORE');
    // Below the cost reference: existing loss rule asks for confirmation first.
    const loss = await call('/promotions', manager, 'POST', { ...base, promoPrice: '11000' });
    assert.equal(loss.status, 409);
    assert.equal(loss.body.code, 'LOSS_CONFIRMATION_REQUIRED');
    const upcoming = await call('/promotions', manager, 'POST', { ...base, promoPrice: '11000', confirmLoss: true });
    assert.equal(upcoming.status, 201);
    assert.equal(upcoming.body.status, 'UPCOMING');
    // Upcoming: editable and deletable, cannot be "ended".
    assert.equal((await call(`/promotions/${upcoming.body.id}`, manager, 'PATCH', { promoPrice: '18000' })).body.promoPrice, '18000');
    assert.equal((await call(`/promotions/${upcoming.body.id}/end`, manager, 'POST', {})).body.code, 'PROMOTION_NOT_STARTED');
    assert.equal((await call(`/promotions/${upcoming.body.id}`, manager, 'DELETE')).status, 200);
    // Running: start time is locked, cannot be deleted before ending.
    assert.equal((await call(`/promotions/${promo.id}`, manager, 'PATCH', { startsAt: iso(H) })).body.code, 'PROMOTION_STARTED');
    assert.equal((await call(`/promotions/${promo.id}`, manager, 'DELETE')).body.code, 'PROMOTION_ACTIVE');
    assert.equal((await f.prisma.storeProduct.findFirstOrThrow({ where: { locationId: f.storeA.id, productId: milk.id } })).sellingPrice.toString(), '20000',
      'the regular price is never overwritten');
  });

  let posSale;
  await t.test('Effective price: shop, POS, invoice, revenue and cost use the promotion of this store only', async () => {
    const itemA = await shopItem(milk);
    assert.equal(itemA.price, '15000');
    assert.deepEqual({ ...itemA.promotion, endsAt: undefined }, { regularPrice: '20000', percentOff: 25, endsAt: undefined });
    const itemB = await shopItem(milk, f.storeB.id);
    assert.equal(itemB.price, '21000');
    assert.equal(itemB.promotion, null);
    const pos = (await call(`/store-products?status=active&locationId=${f.storeA.id}&search=${encodeURIComponent(milk.name)}`, staff)).body.items[0];
    assert.equal(pos.sellingPrice, '20000');
    assert.equal(pos.effectivePrice, '15000');
    // POS with the old (regular) total is refused; the promotion total is charged.
    const sale = (expectedTotal) => ({ locationId: f.storeA.id, discountAmount: '0', items: [{ productId: milk.id, quantity: '2' }], expectedTotal });
    assert.equal((await call('/sales', staff, 'POST', sale('40000'))).body.code, 'PRICE_CHANGED');
    const before = (await call('/reports/dashboard?locationId=' + f.storeA.id, admin)).body.metrics;
    const created = await f.create('/sales', 'sale', staff, sale('30000'));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    posSale = created.body;
    assert.equal(Number(posSale.totalAmount), 30000);
    const line = await f.prisma.saleItem.findFirstOrThrow({ where: { saleId: posSale.id } });
    assert.equal(line.unitPrice.toString(), '15000');
    assert.equal(line.lineTotal.toString(), '30000');
    assert.equal(line.discountAmount.toString(), '0', 'no second discount on top of the promotion');
    assert.equal(line.promotionFlag, true);
    assert.equal(line.costOfGoodsSold.toString(), '24000');
    const after = (await call('/reports/dashboard?locationId=' + f.storeA.id, admin)).body.metrics;
    assert.equal(Number(after.revenue) - Number(before.revenue), 30000);
    assert.equal(Number(after.cogs) - Number(before.cogs), 24000);
  });

  await t.test('POS ZaloPay Sandbox QR amount is the promotion total and stays locked if the promotion changes', async (t2) => {
    const { ZaloPayGateway } = require('../dist/src/payments/zalopay-gateway');
    const { ZaloPayService } = require('../dist/src/payments/zalopay.service');
    const gateway = f.app.get(ZaloPayGateway);
    const service = f.app.get(ZaloPayService);
    t2.mock.getter(gateway, 'enabled', () => true);
    t2.mock.getter(gateway, 'appId', () => 'mock');
    t2.mock.method(gateway, 'create', async () => ({ return_code: 1, sub_return_code: 1, order_url: 'https://sbgateway.zalopay.vn/openinapp?promo=1' }));
    let result = { return_code: 3, sub_return_code: 0, is_processing: true };
    t2.mock.method(gateway, 'status', async (action) => action === 'cancel' ? { return_code: 1, sub_return_code: 0 } : result);
    const body = { locationId: f.storeA.id, discountAmount: '0', items: [{ productId: milk.id, quantity: '2' }], expectedTotal: '30000', clientRequestId: randomUUID() };
    const created = await call('/payments/zalopay', staff, 'POST', body);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const payment = await f.prisma.payment.findUniqueOrThrow({ where: { id: created.body.id } });
    assert.equal(payment.amount, 30000);
    assert.equal(payment.snapshot.lines[0].unitPrice, '15000');
    assert.equal(payment.snapshot.lines[0].promotionFlag, true);
    // The manager changes the running promotion: the open QR keeps its locked amount.
    assert.equal((await call(`/promotions/${promo.id}`, manager, 'PATCH', { promoPrice: '14000' })).body.promoPrice, '14000');
    assert.equal((await shopItem(milk)).price, '14000');
    result = { return_code: 1, sub_return_code: 1, amount: 30000, zp_trans_id: '902612040000000001' };
    for (let i = 0; i < 3 && (await f.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status !== 'PAID'; i++) {
      await f.prisma.payment.update({ where: { id: payment.id }, data: { nextCheck: new Date(0) } });
      await service.tick();
    }
    const paid = await f.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    assert.equal(paid.status, 'PAID');
    f.ids.sale.push(paid.saleId);
    const line = await f.prisma.saleItem.findFirstOrThrow({ where: { saleId: paid.saleId } });
    assert.equal(line.unitPrice.toString(), '15000');
    assert.equal(line.promotionFlag, true);
    assert.equal((await f.prisma.sale.findUniqueOrThrow({ where: { id: paid.saleId } })).totalAmount.toString(), '30000');
    assert.equal((await call(`/promotions/${promo.id}`, manager, 'PATCH', { promoPrice: '15000' })).body.promoPrice, '15000');
  });

  await t.test('Online order and wallet keep their locked price; ending a promotion restores the regular price only for new sales', async () => {
    const body = (total, method = 'CASH') => ({ requestId: randomUUID(), storeId: f.storeA.id, fulfillmentMethod: 'PICKUP', paymentMethod: method,
      items: [{ productId: milk.id, quantity: '1' }], expectedTotal: total });
    assert.equal((await call('/orders', customer, 'POST', body('20000'))).body.code, 'PRICE_CHANGED');
    const order = await call('/orders', customer, 'POST', body('15000'));
    assert.equal(order.status, 201, JSON.stringify(order.body));
    assert.equal(order.body.totalAmount, '15000');
    assert.equal(order.body.items[0].promotionFlag, true);
    const wallet = await call('/orders', customer, 'POST', body('15000', 'ZALOPAY'));
    assert.equal(wallet.body.totalAmount, '15000', 'the wallet amount is the promotion total');
    // End now: new prices return to normal, existing order and invoice stay unchanged.
    const ended = await call(`/promotions/${promo.id}/end`, manager, 'POST', {});
    assert.equal(ended.status, 200);
    assert.equal(ended.body.status, 'ENDED');
    assert.equal((await shopItem(milk)).price, '20000');
    assert.equal((await shopItem(milk)).promotion, null);
    assert.equal((await call(`/promotions/${promo.id}`, manager, 'PATCH', { promoPrice: '14000' })).body.code, 'PROMOTION_ENDED');
    const act = async (action, extra = {}) => {
      const current = (await call(`/orders/${order.body.id}`, staff)).body;
      return call(`/orders/${order.body.id}/status`, staff, 'PATCH', { action, expectedVersion: current.version, ...extra });
    };
    assert.equal((await act('CONFIRM')).status, 200);
    assert.equal((await act('READY')).status, 200);
    const handed = await act('HANDOVER', { cashReceived: '15000' });
    assert.equal(handed.status, 200, JSON.stringify(handed.body));
    const done = await f.prisma.customerOrder.findUniqueOrThrow({ where: { id: order.body.id } });
    const invoiceLine = await f.prisma.saleItem.findFirstOrThrow({ where: { saleId: done.saleId } });
    assert.equal(invoiceLine.unitPrice.toString(), '15000');
    assert.equal(invoiceLine.promotionFlag, true);
    assert.equal((await f.prisma.sale.findUniqueOrThrow({ where: { id: posSale.id } })).totalAmount.toString(), '30000', 'old invoice unchanged');
    // An ended promotion can be deleted; invoices keep their prices.
    assert.equal((await call(`/promotions/${promo.id}`, manager, 'DELETE')).status, 200);
    assert.equal((await f.prisma.saleItem.findFirstOrThrow({ where: { saleId: posSale.id } })).unitPrice.toString(), '15000');
    // A new POS sale is charged the regular price again.
    const regular = await f.create('/sales', 'sale', staff, { locationId: f.storeA.id, discountAmount: '0', items: [{ productId: milk.id, quantity: '1' }], expectedTotal: '20000' });
    assert.equal(regular.status, 201);
    assert.equal((await f.prisma.saleItem.findFirstOrThrow({ where: { saleId: regular.body.id } })).promotionFlag, false);
  });

  await t.test('A promotion expires by time and the shop shows the "On sale" view of the selected store', async () => {
    const tea = await product('30000', { cost: '10000' });
    await lot(tea, 5);
    const p2 = await call('/promotions', manager, 'POST', { productId: tea.id, promoPrice: '27000', startsAt: iso(-60_000), endsAt: iso(H) });
    assert.equal(p2.status, 201);
    const sale = (await call(`/shop/products?storeId=${f.storeA.id}&view=sale&pageSize=100`, null)).body;
    assert.ok(sale.items.some((i) => i.productId === tea.id && i.price === '27000'));
    assert.ok(sale.items.every((i) => i.promotion !== null));
    assert.equal((await call(`/shop/products?storeId=${f.storeB.id}&view=sale&pageSize=100`, null)).body.items.some((i) => i.productId === tea.id), false);
    await f.prisma.storePromotion.update({ where: { id: p2.body.id }, data: { startsAt: new Date(Date.now() - 3 * H), endsAt: new Date(Date.now() - H) } });
    assert.equal((await shopItem(tea)).price, '30000');
    assert.equal((await call('/promotions?view=ended', manager)).body.items.some((p) => p.id === p2.body.id), true);
  });

  await t.test('Best sellers: up to 6 per store by distinct valid invoices in 30 days, never by quantity', async () => {
    const store = await f.fixture('location', { code: f.code(), name: 'Store best', locationType: 'STORE', createdAt: new Date() });
    const goods = [];
    for (let i = 0; i < 8; i++) goods.push(await product('10000', { locationId: store.id, name: `${tag}-best-${i}` }));
    let n = 0;
    async function invoice(items, { soldAt = new Date(Date.now() - H), status = 'COMPLETED', sandbox = false, locationId = store.id } = {}) {
      const total = items.reduce((s, [, q]) => s + 10000 * q, 0);
      const sale = await f.prisma.sale.create({ data: {
        invoiceNumber: `T02-${tag}-${++n}`, locationId, soldAt, subtotal: total, discountAmount: 0, totalAmount: total, status,
        paymentMethod: sandbox ? 'ZALOPAY' : 'CASH', isSandbox: sandbox, createdAt: new Date(),
        items: { create: items.map(([p, q]) => ({ productId: p.id, quantity: q, unitPrice: 10000, lineTotal: 10000 * q, costOfGoodsSold: 5000 * q })) },
      } });
      f.ids.sale.push(sale.id);
    }
    // goods[0]..goods[6] appear in 7,6,5,4,3,2,1 invoices; goods[7] sells 50 units in a single invoice.
    for (let i = 0; i < 7; i++) for (let k = 0; k < 7 - i; k++) await invoice([[goods[i], 1]]);
    await invoice([[goods[7], 50]]);
    // Never counted: older than 30 days, voided, unverified wallet, another store.
    for (let k = 0; k < 9; k++) {
      await invoice([[goods[6], 1]], { soldAt: new Date(Date.now() - 31 * 24 * H) });
      await invoice([[goods[6], 1]], { status: 'VOIDED' });
      await invoice([[goods[6], 1]], { sandbox: true });
    }
    const best = (await call(`/shop/products?storeId=${store.id}&view=best`, null)).body;
    assert.deepEqual(best.items.map((i) => i.name), goods.slice(0, 6).map((g) => g.name));
    assert.deepEqual(best.items.map((i) => i.bestSellerRank), [1, 2, 3, 4, 5, 6]);
    const all = (await call(`/shop/products?storeId=${store.id}&pageSize=100`, null)).body.items;
    assert.equal(all.filter((i) => i.bestSellerRank).length, 6);
    assert.equal(all.find((i) => i.productId === goods[7].id).bestSellerRank, null, 'quantity does not rank');
    // Fewer qualifying products: only those are shown; none: empty list.
    const quiet = await f.fixture('location', { code: f.code(), name: 'Store quiet', locationType: 'STORE', createdAt: new Date() });
    const q = await product('10000', { locationId: quiet.id });
    assert.equal((await call(`/shop/products?storeId=${quiet.id}&view=best`, null)).body.items.length, 0);
    await invoice([[q, 1]], { locationId: quiet.id });
    assert.deepEqual((await call(`/shop/products?storeId=${quiet.id}&view=best`, null)).body.items.map((i) => i.productId), [q.id]);
    // A product counts once per invoice even with an online order behind it: the POS sale above counted once.
    const { bestSellers } = require('../dist/src/orders/best-sellers');
    const ranked = await bestSellers(f.prisma, f.storeA.id);
    const milkRow = ranked.find((r) => r.productId === milk.id);
    const milkInvoices = await f.prisma.saleItem.count({ where: { productId: milk.id, sale: { locationId: f.storeA.id, status: 'COMPLETED' } } }); // cash + verified ZaloPay
    assert.equal(milkRow.invoices, milkInvoices);
  });

  await t.test('Categories: two-level menu, filter includes subcategories, only products listed at the store', async () => {
    const meat = await f.fixture('category', { code: f.code(), name: `Thịt ${tag}`, createdAt: new Date() });
    const chicken = await f.fixture('category', { code: f.code(), name: `Gà ${tag}`, parentId: meat.id, createdAt: new Date() });
    const beef = await f.fixture('category', { code: f.code(), name: `Bò ${tag}`, parentId: meat.id, createdAt: new Date() });
    const wing = await product('50000', { categoryId: chicken.id, name: `${tag}-wing` });
    const steak = await product('90000', { categoryId: beef.id, name: `${tag}-steak` });
    await product('80000', { categoryId: beef.id, name: `${tag}-elsewhere`, locationId: f.storeB.id });
    const menu = (await call(`/shop/categories?storeId=${f.storeA.id}`, null)).body.items;
    const top = menu.find((c) => c.id === meat.id);
    assert.equal(top.count, 2);
    assert.deepEqual(top.children.map((c) => [c.name, c.count]).sort(), [[`Bò ${tag}`, 1], [`Gà ${tag}`, 1]]);
    const ids = async (categoryId, storeId = f.storeA.id) => (await call(`/shop/products?storeId=${storeId}&categoryId=${categoryId}&pageSize=100`, null)).body.items.map((i) => i.productId).sort();
    assert.deepEqual(await ids(meat.id), [wing.id, steak.id].sort());
    assert.deepEqual(await ids(chicken.id), [wing.id]);
    assert.deepEqual(await ids(beef.id), [steak.id]);
    assert.equal((await ids(beef.id, f.storeB.id)).includes(steak.id), false);
    assert.equal((await call(`/shop/products?storeId=${f.storeA.id}&categoryId=bad`, null)).status, 400);
    assert.equal((await call(`/shop/products?storeId=${f.storeA.id}&view=cheap`, null)).status, 400);
    // Admin form: read-only list, and a product category can be set and cleared.
    assert.ok((await call('/products/category-options', admin)).body.items.some((c) => c.id === chicken.id && c.parentId === meat.id));
    assert.equal((await call('/products/category-options', customer)).status, 403);
    // The retired category management API stays retired.
    for (const method of ['GET', 'POST']) assert.equal((await call('/categories', admin, method, method === 'POST' ? { name: 'x' } : undefined)).status, 404);
    assert.equal((await call(`/products/${steak.id}`, admin, 'PATCH', { categoryId: chicken.id })).status, 200);
    assert.equal((await f.prisma.product.findUniqueOrThrow({ where: { id: steak.id } })).categoryId, chicken.id);
    assert.equal((await call(`/products/${steak.id}`, admin, 'PATCH', { categoryId: null })).status, 200);
    assert.equal((await f.prisma.product.findUniqueOrThrow({ where: { id: steak.id } })).categoryId, null);
  });

  await t.test('Category classification rules (script) are word-based and conservative', async () => {
    const { classify } = require('../dist/prisma/catalog-categories');
    const expected = {
      'Nước khoáng có ga 330 ml': 'DM02-01', 'Nước cam có ga 330 ml': 'DM02-01', 'Sữa tươi 250 ml': 'DM02-02', 'Sữa chua hộp': 'DM02-02',
      'Gạo túi 1 kg': 'DM05', 'Mì ăn liền': 'DM05', 'Bánh mì': 'DM09', 'Chuối': 'DM04', 'Táo': 'DM04', 'Cà chua': 'DM03',
      'Cà rốt': 'DM03', 'Khoai tây': 'DM03', 'Trứng đóng hộp': 'DM08', 'Đậu đóng hộp': 'DM05', 'Cá phi lê': 'DM07',
      'Thịt gà': 'DM01-01', 'Dầu ăn 1 lít': 'DM05', 'Nước rửa chén 750 ml': 'DM06', 'Cà phê gói 250 g': 'DM02',
      'Khăn giấy hộp': 'DM06', 'SECGW': null, 'aaa': null,
    };
    for (const [name, code] of Object.entries(expected)) assert.equal(classify(name), code, name);
  });
});
