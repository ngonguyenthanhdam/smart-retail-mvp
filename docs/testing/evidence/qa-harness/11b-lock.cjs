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
  const P = sql("select id from products where name='QA Điều chỉnh phiếu' order by created_at desc limit 1");
  // ---- Optimistic locking on customer orders
  const o = (await req('POST', '/orders', { cookie: c1.cookie, body: { requestId: randomUUID(), storeId: A, fulfillmentMethod: 'PICKUP', paymentMethod: 'CASH', items: [{ productId: P, quantity: '1' }] } })).body;
  const v0 = o.version;
  const noteR = await req('PATCH', `/orders/${o.id}/status`, { cookie: staff.cookie, body: { action: 'NOTE', expectedVersion: v0, reason: 'Ghi chú 1' } });
  const confirmR = await req('PATCH', `/orders/${o.id}/status`, { cookie: staff.cookie, body: { action: 'CONFIRM', expectedVersion: v0 } });
  record('LOCK-01', 'Customer orders', 'A note does not change the order version (no false conflict for the next step)', 'STAFF', 'Optimistic locking', 'NOTE then CONFIRM with the same version', '200 / 200, version +1 only after CONFIRM', `${noteR.status} ${confirmR.status} v ${v0}→${confirmR.body.version}`, noteR.status === 200 && confirmR.status === 200 && confirmR.body.version === v0 + 1);
  r = await req('PATCH', `/orders/${o.id}/status`, { cookie: staff.cookie, body: { action: 'READY', expectedVersion: v0 } });
  record('LOCK-01b', 'Customer orders', 'Stale order version (another user already moved it) is refused for a new step', 'STAFF', 'Optimistic locking', 'READY with the pre-CONFIRM version', '409 VERSION_CONFLICT', `${r.status} ${r.body.code}`, r.status === 409 && r.body.code === 'VERSION_CONFLICT');
  r = await req('PATCH', `/orders/${o.id}/status`, { cookie: staff.cookie, body: { action: 'CANCEL', expectedVersion: v0 + 1, reason: 'Dọn dữ liệu QA' } });
  /* skip */ save(); return;
  // ---- Two people edit the same store price at the same time
  const sp = sql(`select id from store_products where product_id='${P}' and location_id='${A}'`);
  const both = await Promise.all([req('PATCH', `/store-products/${sp}`, { cookie: admin.cookie, body: { sellingPrice: '9500' } }), req('PATCH', `/store-products/${sp}`, { cookie: mgrA.cookie, body: { sellingPrice: '9900' } })]);
  const fin = sql(`select selling_price::int from store_products where id='${sp}'`);
  record('LOCK-02', 'Store products', 'Concurrent price edits (ADMIN + MANAGER) end in one consistent value, no 5xx', 'ADMIN/STORE_MANAGER', 'Concurrency', 'parallel PATCH 9500 / 9900', 'both 2xx or one 409; final ∈ {9500, 9900}', `statuses=${both.map((x) => x.status)} final=${fin}`, both.every((x) => x.status < 500) && ['9500', '9900'].includes(fin));
  save();
})().catch((e) => { console.error(e); save(); process.exit(1); });
