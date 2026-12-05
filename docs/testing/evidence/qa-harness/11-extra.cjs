// Gap coverage (continuation 05/12 chiều): legacy unit conversion, received-purchase adjustments,
// optimistic locking, concurrent edits of one record.
const { req, login, record, save, sql, sleep } = require('./lib.cjs');
const { randomUUID } = require('node:crypto');
const PW = process.env.QA_PASSWORD;
(async () => {
  const A = sql("select id from locations where code='FC-ST01'");
  const admin = await login('qa.admin', process.env.QA_ADMIN_PASSWORD), mgrA = await login('qa_mgr_a', PW);
  const staff = await login('qa_staff_a4', PW), c1 = await login('qa.customer1@retailsense.test', PW);
  const base = sql("select id from units where code='QA-HOP'");
  let r = await req('POST', '/units', { cookie: admin.cookie, body: { code: 'QA-THUNG', name: 'Thùng QA', symbol: 'thùng', allowFraction: false } });
  const thung = r.body.id || sql("select id from units where code='QA-THUNG'");
  // ---- Legacy product: created normally, then given a 24:1 purchase conversion directly in the TEST DB
  const L = (await req('POST', '/products', { cookie: admin.cookie, body: { name: 'QA Sữa thùng 24 (legacy)', baseUnitId: base, defaultSellingPrice: '12000', defaultCost: '10000', storeIds: [A] } })).body.id;
  sql(`update products set purchase_unit_id='${thung}', purchase_to_base_ratio=24 where id='${L}'`);
  const q = () => Number(sql(`select coalesce(sum(quantity_on_hand),0) from inventory_lots where location_id='${A}' and product_id='${L}'`));
  const po = (await req('POST', '/purchases', { cookie: mgrA.cookie, body: { locationId: A, orderedAt: new Date().toISOString(), items: [{ productId: L, purchaseQuantity: '2', unitCost: '240000' }] } })).body;
  const line = sql(`select purchase_quantity::int, base_quantity::int, unit_cost::int from purchase_order_items where purchase_order_id='${po.id}'`);
  await req('POST', `/purchases/${po.id}/receive`, { cookie: mgrA.cookie, body: {} });
  const lotCost = sql(`select unit_cost::numeric(12,2) from inventory_lots where location_id='${A}' and product_id='${L}' limit 1`);
  record('LEG-01', 'Units', 'Legacy product 1 thùng = 24 hộp: purchase in purchase units converts to base units once', 'STORE_MANAGER', 'Business rule', 'buy 2 thùng × 240.000', 'base 48, stock +48, base cost 10.000', `line(purchase,base,cost)=${line} stock=${q()} lotCost=${lotCost}`, line === '2\t48\t240000' && q() === 48 && Number(lotCost) === 10000);
  r = await req('PATCH', `/products/${L}`, { cookie: admin.cookie, body: { name: 'QA Sữa thùng 24 (legacy, sửa tên)', defaultSellingPrice: '12500' } });
  record('LEG-02', 'Units', 'Editing a legacy product keeps its conversion ratio', 'ADMIN', 'Business rule', 'PATCH name + default price', 'ratio still 24, purchase unit THUNG', `${r.status} ratio=${sql(`select purchase_to_base_ratio::int from products where id='${L}'`)} unit=${sql(`select code from units where id=(select purchase_unit_id from products where id='${L}')`)}`, r.status === 200 && sql(`select purchase_to_base_ratio::int from products where id='${L}'`) === '24');
  r = await req('PATCH', `/products/${L}`, { cookie: admin.cookie, body: { purchaseToBaseRatio: '1' } });
  record('LEG-03', 'Units', 'Conversion ratio locked once history exists', 'ADMIN', 'Data protection', 'PATCH ratio 1 after receipt', '409 CONVERSION_LOCKED (or 400 for new-product rule)', `${r.status} ${r.body.code ?? r.body.message}`, r.status === 409 || r.status === 400);
  r = await req('POST', '/sales', { cookie: staff.cookie, body: { clientRequestId: randomUUID(), items: [{ productId: L, quantity: '5' }] } });
  record('LEG-04', 'Units', 'POS sells legacy product in base units; COGS uses base cost', 'STAFF', 'Business rule', 'sell 5 hộp', 'stock 43, COGS 50.000', `${r.status} stock=${q()} cogs=${sql(`select sum(cost_of_goods_sold)::int from sale_items where sale_id='${r.body.id}'`)}`, r.status === 201 && q() === 43 && sql(`select sum(cost_of_goods_sold)::int from sale_items where sale_id='${r.body.id}'`) === '50000');
  const rev = () => Number(sql(`select revision from purchase_orders where id='${po.id}'`));
  const itemId = sql(`select id from purchase_order_items where purchase_order_id='${po.id}'`);
  r = await req('POST', `/purchases/${po.id}/adjust`, { cookie: mgrA.cookie, body: { reason: 'Nhận thiếu 1 thùng', idempotencyKey: 'qa-adj-' + randomUUID().slice(0, 8), expectedRevision: rev(), items: [{ id: itemId, productId: L, purchaseQuantity: '1', unitCost: '240000' }] } });
  record('LEG-05', 'Purchases', 'Adjust received legacy line 2→1 thùng removes exactly 24 base units (locked ratio)', 'STORE_MANAGER', 'Business rule', 'POST /purchases/:id/adjust', 'stock 43→19, line base 24', `${r.status} ${r.body.code ?? ''} stock=${q()} base=${sql(`select base_quantity::int from purchase_order_items where purchase_order_id='${po.id}' and reversed_at is null`)}`, r.status < 300 && q() === 19);
  // ---- Adjustment guard rails on an ordinary product
  const P = (await req('POST', '/products', { cookie: admin.cookie, body: { name: 'QA Điều chỉnh phiếu', baseUnitId: base, defaultSellingPrice: '9000', defaultCost: '6000', storeIds: [A] } })).body.id;
  const po2 = (await req('POST', '/purchases', { cookie: mgrA.cookie, body: { locationId: A, orderedAt: new Date().toISOString(), items: [{ productId: P, purchaseQuantity: '10', unitCost: '6000' }] } })).body;
  await req('POST', `/purchases/${po2.id}/receive`, { cookie: mgrA.cookie, body: {} });
  const item2 = sql(`select id from purchase_order_items where purchase_order_id='${po2.id}'`);
  const rev2 = () => Number(sql(`select revision from purchase_orders where id='${po2.id}'`));
  const k1 = 'qa-adj-' + randomUUID().slice(0, 8);
  r = await req('POST', `/purchases/${po2.id}/adjust`, { cookie: mgrA.cookie, body: { reason: 'Sai giá nhập', idempotencyKey: k1, expectedRevision: rev2(), items: [{ id: item2, productId: P, purchaseQuantity: '10', unitCost: '5500' }] } });
  record('ADJ-01', 'Purchases', 'Correct unit cost of a received line before any sale', 'STORE_MANAGER', 'Functional', 'adjust cost 6000→5500', '2xx, lot cost 5500, total 55000', `${r.status} lotCost=${sql(`select unit_cost::int from inventory_lots where product_id='${P}' and location_id='${A}' limit 1`)} total=${sql(`select total_cost::int from purchase_orders where id='${po2.id}'`)}`, r.status < 300 && sql(`select unit_cost::int from inventory_lots where product_id='${P}' and location_id='${A}' limit 1`) === '5500');
  r = await req('POST', `/purchases/${po2.id}/adjust`, { cookie: mgrA.cookie, body: { reason: 'Khác', idempotencyKey: k1, expectedRevision: rev2(), items: [{ id: item2, productId: P, purchaseQuantity: '9', unitCost: '5500' }] } });
  record('ADJ-02', 'Purchases', 'Re-using an idempotency key for a different change is refused', 'STORE_MANAGER', 'Idempotency', 'same key, other body', '409 IDEMPOTENCY_KEY_REUSED', `${r.status} ${r.body.code}`, r.status === 409 && r.body.code === 'IDEMPOTENCY_KEY_REUSED');
  r = await req('POST', `/purchases/${po2.id}/adjust`, { cookie: mgrA.cookie, body: { reason: 'Cũ', idempotencyKey: 'qa-adj-' + randomUUID().slice(0, 8), expectedRevision: 0, items: [{ id: item2, productId: P, purchaseQuantity: '9', unitCost: '5500' }] } });
  record('ADJ-03', 'Purchases', 'Stale revision (someone else changed the purchase) is refused', 'STORE_MANAGER', 'Optimistic locking', 'expectedRevision 0', '409 REVISION_CONFLICT', `${r.status} ${r.body.code}`, r.status === 409 && r.body.code === 'REVISION_CONFLICT');
  await req('POST', '/sales', { cookie: staff.cookie, body: { clientRequestId: randomUUID(), items: [{ productId: P, quantity: '8' }] } });
  const before = Number(sql(`select sum(quantity_on_hand) from inventory_lots where product_id='${P}' and location_id='${A}'`));
  r = await req('POST', `/purchases/${po2.id}/adjust`, { cookie: mgrA.cookie, body: { reason: 'Giảm', idempotencyKey: 'qa-adj-' + randomUUID().slice(0, 8), expectedRevision: rev2(), items: [{ id: item2, productId: P, purchaseQuantity: '5', unitCost: '5500' }] } });
  record('ADJ-04', 'Purchases', 'Cannot reduce a received line below what is still free (8 of 10 sold)', 'STORE_MANAGER', 'Data integrity', 'adjust 10→5 when 2 left', '409 with DECREASE_EXCEEDS_FREE_STOCK, stock unchanged', `${r.status} ${r.body.code} ${JSON.stringify(r.body.problems ?? r.body.details ?? '').slice(0, 80)} stock ${before}→${sql(`select sum(quantity_on_hand)::int from inventory_lots where product_id='${P}' and location_id='${A}'`)}`, r.status === 409 && Number(sql(`select sum(quantity_on_hand) from inventory_lots where product_id='${P}' and location_id='${A}'`)) === before);
  r = await req('POST', `/purchases/${po2.id}/adjust`, { cookie: mgrA.cookie, body: { reason: 'Giá sau bán', idempotencyKey: 'qa-adj-' + randomUUID().slice(0, 8), expectedRevision: rev2(), items: [{ id: item2, productId: P, purchaseQuantity: '10', unitCost: '5000' }] } });
  record('ADJ-05', 'Purchases', 'Unit cost cannot be rewritten after goods were sold (historical COGS protected)', 'STORE_MANAGER', 'Data integrity', 'adjust cost after 8 sold', '409 COST_CHANGE_AFTER_SALE', `${r.status} ${r.body.code} ${JSON.stringify(r.body.problems ?? '').slice(0, 80)}`, r.status === 409);
  // ---- Optimistic locking on customer orders
  const o = (await req('POST', '/orders', { cookie: c1.cookie, body: { requestId: randomUUID(), storeId: A, fulfillmentMethod: 'PICKUP', paymentMethod: 'CASH', items: [{ productId: P, quantity: '1' }] } })).body;
  const v0 = o.version;
  const noteR = await req('PATCH', `/orders/${o.id}/status`, { cookie: staff.cookie, body: { action: 'NOTE', expectedVersion: v0, reason: 'Ghi chú 1' } });
  const confirmR = await req('PATCH', `/orders/${o.id}/status`, { cookie: staff.cookie, body: { action: 'CONFIRM', expectedVersion: v0 } });
  record('LOCK-01', 'Customer orders', 'A note does not change the order version (no false conflict for the next step)', 'STAFF', 'Optimistic locking', 'NOTE then CONFIRM with the same version', '200 / 200, version +1 only after CONFIRM', `${noteR.status} ${confirmR.status} v ${v0}→${confirmR.body.version}`, noteR.status === 200 && confirmR.status === 200 && confirmR.body.version === v0 + 1);
  r = await req('PATCH', `/orders/${o.id}/status`, { cookie: staff.cookie, body: { action: 'READY', expectedVersion: v0 } });
  record('LOCK-01b', 'Customer orders', 'Stale order version (another user already moved it) is refused for a new step', 'STAFF', 'Optimistic locking', 'READY with the pre-CONFIRM version', '409 VERSION_CONFLICT', `${r.status} ${r.body.code}`, r.status === 409 && r.body.code === 'VERSION_CONFLICT');
  r = await req('PATCH', `/orders/${o.id}/status`, { cookie: staff.cookie, body: { action: 'CANCEL', expectedVersion: v0 + 1, reason: 'Dọn dữ liệu QA' } });
  // ---- Two people edit the same store price at the same time
  const sp = sql(`select id from store_products where product_id='${P}' and location_id='${A}'`);
  const both = await Promise.all([req('PATCH', `/store-products/${sp}`, { cookie: admin.cookie, body: { sellingPrice: '9500' } }), req('PATCH', `/store-products/${sp}`, { cookie: mgrA.cookie, body: { sellingPrice: '9900' } })]);
  const fin = sql(`select selling_price::int from store_products where id='${sp}'`);
  record('LOCK-02', 'Store products', 'Concurrent price edits (ADMIN + MANAGER) end in one consistent value, no 5xx', 'ADMIN/STORE_MANAGER', 'Concurrency', 'parallel PATCH 9500 / 9900', 'both 2xx or one 409; final ∈ {9500, 9900}', `statuses=${both.map((x) => x.status)} final=${fin}`, both.every((x) => x.status < 500) && ['9500', '9900'].includes(fin));
  save();
})().catch((e) => { console.error(e); save(); process.exit(1); });
